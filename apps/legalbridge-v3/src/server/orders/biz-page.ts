import express, { Router } from "express";
import { createHmac, timingSafeEqual } from "node:crypto";
import { dateStr, int, str, type Queryable, type Transactable } from "../core/db.js";
import { DomainError, statusFor } from "../core/errors.js";
import { lineFieldOf, orderFieldOf } from "./ledger.js";
import type { OrdersService } from "./service.js";

/**
 * 事業部の入力ページ（docs/v3-outsourcing-orders.md §8.1）。/internal/orders に置く。
 *
 * 発注者の担当者（事業部）は LegalBridge のアカウントを持たないので、ユーザー認証の外に置き、
 * 台帳ごとの署名付きリンク（?t=。30 日）で守る（資料アップロードと同じ作り。intake/upload-page.ts）。
 * リンクは台帳の画面からコピーでき、担当者宛てのアラートのメールにも毎回新しいものが付く（期限切れの前に届き直す）。
 *
 * できること（どれも発注台帳の同じ処理を通り、経過には via = biz_page で残る）：
 *   未定事項を確定する（値と根拠）／予定期日を延ばす（理由と新しい予定期日。何回でもよいが、そのたびに法務が変更合意を通知する）／提出を受けた／
 *   変更を求める（約款第3条第2項のどれか・内容・納期への影響）／校了を通知する（受領日。実績と支払期日が立つ）／
 *   補充の書面を出す（いま出すと補充になるときだけ。D9）
 */

export const BIZ_LINK_TTL_SECONDS = 30 * 24 * 60 * 60;

const sign = (secret: string, id: number, exp: number) =>
  // 資料アップロードの鍵と取り違えないよう、用途を鍵の中身に入れる。
  createHmac("sha256", secret).update(`order-biz:${id}:${exp}`).digest("base64url");

export function makeBizToken(secret: string, orderId: number, now = Date.now()): string {
  const exp = Math.floor(now / 1000) + BIZ_LINK_TTL_SECONDS;
  return `o.${orderId}.${exp}.${sign(secret, orderId, exp)}`;
}

export function verifyBizToken(secret: string, token: string, now = Date.now()): number {
  if (!secret) throw new DomainError("FORBIDDEN", "入力ページは使えません（設定がありません）");
  const m = /^o\.(\d{1,12})\.(\d{9,11})\.([A-Za-z0-9_-]{20,})$/.exec(String(token ?? "").trim());
  const bad = "リンクが正しくありません。法務・アラートのメールから届いたリンクをそのまま開いてください";
  if (!m) throw new DomainError("FORBIDDEN", bad);
  const [, idText, expText, sig] = m;
  const expected = Buffer.from(sign(secret, Number(idText), Number(expText)));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) throw new DomainError("FORBIDDEN", bad);
  if (Number(expText) * 1000 < now) {
    throw new DomainError("FORBIDDEN", "リンクの有効期限（30 日）が切れています。最新のアラートのメールのリンクか、法務に新しいリンクを頼んでください");
  }
  return Number(idText);
}

/** 台帳の入力ページのリンク。設定が無ければ理由つきで null。 */
export function bizLink(opts: { secret: string; publicBaseUrl: string }, orderId: number): { url: string | null; reason?: string; expiresInDays: number } {
  if (!opts.secret) return { url: null, reason: "UPLOAD_SIGNING_SECRET が未設定です", expiresInDays: 30 };
  if (!opts.publicBaseUrl) return { url: null, reason: "PUBLIC_BASE_URL が未設定です", expiresInDays: 30 };
  return { url: `${opts.publicBaseUrl.replace(/\/+$/, "")}/internal/orders?t=${makeBizToken(opts.secret, orderId)}`, expiresInDays: 30 };
}

/** 約款第3条第2項の変更等（変更を求めるときの区分）。 */
export const BIZ_CHANGE_KINDS = [
  { key: "spec_change", label: "仕様の変更（発注者の都合）" },
  { key: "redo", label: "提出物の作り直し" },
  { key: "addition", label: "品目・案の追加" }
];

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const jaDate = (ymd: string | null) => {
  if (!ymd) return "";
  const [y, m, d] = ymd.split("-").map(Number);
  return y && m && d ? `${y}年${m}月${d}日` : ymd;
};

export interface BizLine {
  conditionId: number; no: number; name: string;
  /** その品目の未定の事項。 */
  open: Array<{ key: string; label: string; reason: string; due: string; extended: number; input: string }>;
  /** 納期（最後に発行した版の、日付のもの）。 */
  due: string | null;
  submissions: number; lastSubmission: string | null;
  received: string | null; deemed: boolean;
  /** 検収書（役務提供完了通知書）。決定済みなら番号。 */
  settlement: { label: string; documentNo: string | null } | null;
  /** 支払（支払期日・状態）。 */
  payment: { payOn: string | null; status: string | null; paymentNo: string | null } | null;
}

export interface BizView {
  orderNo: string; title: string; state: string; counterparty: string | null; contact: string | null;
  lines: BizLine[];
  /** 発注全体の未定の事項（明細の行に付かないもの）。 */
  orderOpen: Array<{ key: string; label: string; reason: string; due: string; extended: number; input: string }>;
  events: Array<{ on: string; label: string; item: string; note: string }>;
}

type Row = Record<string, any>;

/** ページに出すもの（台帳と、検収書・支払の状態）。 */
export async function bizView(orders: OrdersService, orderId: number, database?: Queryable): Promise<BizView> {
  const o = await orders.get(orderId);
  const name = (cid: number | null) => {
    const i = o.lines.findIndex((l) => l.conditionId === cid);
    return i >= 0 ? `No.${i + 1} ${o.lines[i].name}` : "発注全体";
  };
  const openOf = (cid: number | null) => o.fields.filter((f) => f.state === "open" && (f.conditionId ?? null) === cid).map((f) => {
    // 品目の事項は明細の欄、発注全体の事項（全体の校了予定・別紙仕様書）は台帳の欄から名前を引く。
    const def = cid === null ? orderFieldOf(f.key) : lineFieldOf(f.key);
    return { key: f.key, label: (def?.label ?? f.key).replace(/（.*?）$/, ""), reason: f.reason ?? "", due: f.dueOn ?? "",
             extended: f.extendedCount, input: def?.input ?? "text" };
  });
  // 検収書・支払の状態（受領で立てた実績から）。納期は最後に発行した版の写しから。
  const settle = new Map<number, Row>();
  const dues = new Map<number, string>();
  if (database) {
    const r = await database.query(
      `SELECT e.condition_id, d.document_no, d.status AS doc_status, t.template_key, s.pay_on,
              (SELECT p.status FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id
                WHERE pa.event_id = ce.id AND p.status <> 'canceled' ORDER BY p.id DESC LIMIT 1) AS pay_status,
              (SELECT p.payment_no FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id
                WHERE pa.event_id = ce.id AND p.status <> 'canceled' ORDER BY p.id DESC LIMIT 1) AS payment_no
         FROM order_events e
         JOIN condition_events ce ON ce.id = (e.detail ->> 'conditionEventId')::bigint AND ce.status = 'active'
         LEFT JOIN documents d ON d.id = ce.document_id
         LEFT JOIN document_template_versions tv ON tv.id = d.template_version_id
         LEFT JOIN document_templates t ON t.id = tv.template_id
         LEFT JOIN condition_schedules s ON s.id = ce.schedule_id
        WHERE e.order_id = $1 AND e.status = 'active' AND e.event_type IN ('final_notice', 'deemed_receipt')`, [orderId]);
    for (const x of r.rows as Row[]) settle.set(Number(x.condition_id), x);
    const snap = await database.query(
      `SELECT order_snapshot FROM documents WHERE order_id = $1 AND status = 'issued' ORDER BY revision_no DESC LIMIT 1`, [orderId]);
    const s = (snap.rows[0] as Row | undefined)?.order_snapshot as { lines?: Array<{ conditionId: number; fields: Row }> } | undefined;
    for (const l of s?.lines ?? []) {
      const d = l.fields?.due;
      if (d?.state === "set" && /^\d{4}-\d{2}-\d{2}$/.test(String(d.text))) dues.set(Number(l.conditionId), String(d.text));
    }
  }
  return {
    orderNo: o.orderNo, title: o.title, state: o.state, counterparty: o.counterparty?.name ?? null,
    contact: o.contactStaff ? [o.contactStaff.department, o.contactStaff.name].filter(Boolean).join("　") : null,
    lines: o.lines.map((l, i) => {
      const mine = o.events.filter((e) => e.status === "active" && e.conditionId === l.conditionId);
      const subs = mine.filter((e) => e.type === "submission").sort((a, b) => b.occurredOn.localeCompare(a.occurredOn));
      const rec = mine.find((e) => e.type === "final_notice" || e.type === "deemed_receipt") ?? null;
      const st = settle.get(l.conditionId);
      const recDetail = (rec?.detail ?? {}) as Row;
      return {
        conditionId: l.conditionId, no: i + 1, name: l.name, open: openOf(l.conditionId), due: dues.get(l.conditionId) ?? null,
        submissions: subs.length, lastSubmission: subs[0]?.occurredOn ?? null,
        received: rec?.occurredOn ?? null, deemed: rec?.type === "deemed_receipt",
        settlement: rec ? { label: String(st?.template_key ?? "") === "service_completion_notice" ? "役務提供完了通知書" : "検収書",
                            documentNo: st?.doc_status === "issued" ? String(st.document_no) : null } : null,
        payment: rec ? { payOn: st?.pay_on ? dateStr(st.pay_on) : (recDetail.payOn ? String(recDetail.payOn) : null),
                         status: st?.pay_status ? String(st.pay_status) : null, paymentNo: st?.payment_no ? String(st.payment_no) : null } : null
      };
    }),
    orderOpen: openOf(null),
    events: o.events.filter((e) => e.status === "active").slice(0, 8).map((e) => ({
      on: e.occurredOn, label: e.label, item: e.conditionId ? name(e.conditionId) : "",
      note: String((e.detail as Row).note ?? (e.detail as Row).basis ?? "")
    }))
  };
}

const PAY_STATUS: Record<string, string> = { planned: "支払予定", approved: "承認済み", paid: "支払済み" };

/**
 * 入力ページ（案件の工程表と同じ、品目 × 段の表）。行＝品目、列＝未定の事項 → 提出 → 校了・受領 → 検収書 → 支払。
 * セルに状態を出し、担当者ができること（確定・延長・提出・校了・変更の求め）はセルのボタンから小窓で入れる。
 * 検収書・支払は法務・経理が進めるので見るだけ。
 */
export function bizPageHtml(token: string, v: BizView, today: string): string {
  const active = v.state === "active";
  const btn = (dialog: string, attrs: Record<string, string | number | null>, label: string, primary = false) =>
    active ? `<button type="button" class="b${primary ? " p" : ""}" data-open="${dialog}" ${Object.entries(attrs)
      .map(([k, val]) => `data-${k}="${esc(val ?? "")}"`).join(" ")}>${esc(label)}</button>` : "";
  const openCell = (cid: number | null, items: BizLine["open"]) => items.length ? items.map((f) => `
      <div class="st warn">${esc(f.label)}：未定<span class="sub">${esc(f.reason)}／${esc(jaDate(f.due))}まで${f.extended ? `・延長 ${f.extended} 回` : ""}</span></div>
      <div class="acts">${btn("dlg-confirm", { cid, key: f.key, label: f.label, input: f.input }, "確定する", true)}${btn("dlg-extend", { cid, key: f.key, label: f.label, reason: f.reason }, "延ばす")}${f.extended >= 1
        ? `<span class="sub">延長 ${f.extended} 回</span>` : ""}</div>`).join("")
    : `<div class="st ok">定まっています</div>`;
  const rows = v.lines.map((l) => {
    const sub = l.submissions ? `<div class="st">${l.submissions} 回<span class="sub">最後 ${esc(jaDate(l.lastSubmission))}</span></div>` : `<div class="st muted">まだ</div>`;
    const rec = l.received
      ? `<div class="st ok">受領 ${esc(jaDate(l.received))}<span class="sub">${l.deemed ? "みなし受領（校了予定日）" : "校了の通知"}</span></div>`
      : `<div class="st${l.due && l.due < today ? " bad" : " muted"}">まだ${l.due ? `<span class="sub">納期 ${esc(jaDate(l.due))}</span>` : ""}</div>`
        + (l.open.length ? `<div class="sub muted">未定の事項を先に確定</div>` : `<div class="acts">${btn("dlg-final", { cid: l.conditionId, name: `No.${l.no} ${l.name}` }, "校了を通知", true)}</div>`);
    const settle = !l.settlement ? `<div class="st muted">—</div>`
      : l.settlement.documentNo ? `<div class="st ok">${esc(l.settlement.label)}<span class="sub code">${esc(l.settlement.documentNo)}</span></div>`
      : `<div class="st warn">${esc(l.settlement.label)}：作成待ち<span class="sub">法務が作って送ります</span></div>`;
    const pay = !l.payment ? `<div class="st muted">—</div>`
      : l.payment.status ? `<div class="st${l.payment.status === "paid" ? " ok" : ""}">${esc(PAY_STATUS[l.payment.status] ?? l.payment.status)}<span class="sub">${l.payment.payOn ? `期日 ${esc(jaDate(l.payment.payOn))}` : ""}</span></div>`
      : `<div class="st muted">まだ<span class="sub">${l.payment.payOn ? `期日 ${esc(jaDate(l.payment.payOn))}` : ""}</span></div>`;
    return `<tr>
      <td class="item"><b>No.${l.no}</b> ${esc(l.name)}<div class="acts">${btn("dlg-change", { cid: l.conditionId, name: `No.${l.no} ${l.name}` }, "変更を求める")}</div></td>
      <td>${openCell(l.conditionId, l.open)}</td>
      <td>${sub}<div class="acts">${l.received ? "" : btn("dlg-submission", { cid: l.conditionId, name: `No.${l.no} ${l.name}` }, "提出を受けた")}</div></td>
      <td>${rec}</td><td>${settle}</td><td>${pay}</td></tr>`;
  }).join("");
  const orderOpen = v.orderOpen.length ? `<tr><td class="item"><b>発注全体</b></td><td colspan="5">${openCell(null, v.orderOpen)}</td></tr>` : "";
  const kinds = BIZ_CHANGE_KINDS.map((k) => `<option value="${k.key}">${esc(k.label)}</option>`).join("");
  const events = v.events.map((e) => `<li>${esc(jaDate(e.on))}　${esc(e.label)}${e.item ? `　${esc(e.item)}` : ""}${e.note ? `<span class="muted">　${esc(e.note)}</span>` : ""}</li>`).join("");
  const anyOpen = v.lines.some((l) => l.open.length) || v.orderOpen.length > 0;
  return `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>発注の入力｜${esc(v.orderNo)}</title>
<style>
:root{color-scheme:light dark;--bg:#f4f3ef;--card:#fff;--ink:#1d1d1b;--muted:#6b6a64;--line:#dcdad2;--head:#efeee9;--accent:#2f5d50;--accent-soft:#e3eee9;--bad:#a33;--bad-soft:#f6e3e1;--warn:#f4e3c0}
@media (prefers-color-scheme:dark){:root{--bg:#171715;--card:#20201d;--ink:#ecebe6;--muted:#a5a39b;--line:#3a3935;--head:#2a2a26;--accent:#7fb8a4;--accent-soft:#24362f;--bad:#e88;--bad-soft:#3a2524;--warn:#5a4a2a}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.6 "Hiragino Sans","Noto Sans JP",system-ui,sans-serif}
main{max-width:1180px;margin:0 auto;padding:20px 16px}
h1{font-size:19px;margin:0}.muted{color:var(--muted)}.code{font-family:ui-monospace,monospace}
.head{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:baseline;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px 16px;margin-top:12px}
.bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:12px 0}
.wrap{overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:8px}
table{border-collapse:collapse;width:100%;min-width:900px}
th{background:var(--head);text-align:left;font-size:12px;font-weight:600;color:var(--muted);padding:8px 10px;border-bottom:1px solid var(--line);white-space:nowrap}
th .step{display:block;font-size:10.5px;font-weight:400}
td{vertical-align:top;padding:8px 10px;border-bottom:1px solid var(--line);border-left:1px solid var(--line)}
td.item{border-left:0;min-width:170px}
.st{font-weight:600}.st .sub,.sub{display:block;font-weight:400;font-size:11.5px;color:var(--muted)}
.st.ok{color:var(--accent)}.st.bad,.bad{color:var(--bad)}.st.warn{background:var(--warn);border-radius:4px;padding:2px 6px}
.acts{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}
.b{border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:5px;padding:2px 8px;font:inherit;font-size:12px;cursor:pointer}
.b.p{background:var(--accent);border-color:var(--accent);color:#fff}
dialog{border:1px solid var(--line);border-radius:10px;padding:18px;max-width:460px;width:calc(100% - 32px);background:var(--card);color:var(--ink)}
dialog::backdrop{background:rgba(0,0,0,.35)}
dialog h2{font-size:15px;margin:0 0 4px}
label{display:block;margin-top:10px;font-weight:600;font-size:12.5px}
select,input,textarea{width:100%;padding:7px;border:1px solid var(--line);border-radius:6px;background:transparent;color:inherit;font:inherit}
.row{display:flex;gap:8px;justify-content:flex-end;margin-top:14px;align-items:center}
.msg{font-size:12.5px;margin-right:auto}.msg.ok{color:var(--accent)}
ul{padding-left:18px;margin:6px 0}.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px 16px;margin-top:12px}
</style></head>
<body><main>
<h1>発注の入力</h1>
<div class="head">
  <span class="code">${esc(v.orderNo)}</span><b>${esc(v.title)}</b>
  <span class="muted">受注者：${esc(v.counterparty ?? "")}</span><span class="muted">発注者の担当者：${esc(v.contact ?? "（未設定）")}</span>
</div>
${active ? "" : `<div class="card bad">この発注はまだ発行されていないか、終わっています。入力は法務に相談してください。</div>`}
<div class="bar">
  <span class="muted">セルのボタンから入れます。入れた内容は法務の台帳に入り、補充・変更の書面と検収書のもとになります。</span>
  <span style="flex:1"></span>
  ${btn("dlg-change", { cid: "", name: "発注全体" }, "変更を求める（発注全体）")}
  ${active ? `<button type="button" class="b p" data-open="dlg-supplement">補充の書面を出す</button>` : ""}
</div>
<div class="wrap"><table>
  <thead><tr><th>品目</th>
    <th>未定の事項<span class="step">確定・延長 → 補充の書面</span></th>
    <th>提出<span class="step">受注者からの提出</span></th>
    <th>校了・受領<span class="step">校了の通知＝受領日</span></th>
    <th>検収書<span class="step">法務が作って送る</span></th>
    <th>支払<span class="step">支払期日</span></th></tr></thead>
  <tbody>${rows}${orderOpen}</tbody>
</table></div>
${anyOpen ? `<p class="muted">未定の事項が残る品目は、校了（受領）にできません。先に確定して補充の書面を出してください。</p>` : ""}
<div class="card"><b>最近の経過</b><ul>${events || '<li class="muted">まだありません</li>'}</ul></div>
<p class="muted">リンクの有効期限は 30 日です。アラートのメールにはいつも新しいリンクが付きます。</p>

<dialog id="dlg-confirm"><form data-action="confirm"><h2>確定する</h2><div class="muted" data-show="label"></div>
  <label>確定した内容</label>
  <textarea name="value" rows="3" data-for="longtext"></textarea>
  <input name="value" data-for="line">
  <span class="sub" data-hint></span>
  <label>確定の根拠（いつ・何で決まったか）</label><input name="basis" required placeholder="1/20 のメールで確定 など">
  <div class="row"><span class="msg"></span><button type="button" class="b" data-close>やめる</button><button class="b p">確定する</button></div></form></dialog>
<dialog id="dlg-extend"><form data-action="extend"><h2>予定期日を延ばす</h2><div class="muted" data-show="label"></div>
  <label>新しい予定期日</label><input type="date" name="dueOn" required min="${esc(today)}">
  <label>延ばす理由</label><input name="reason" required>
  <div class="row"><span class="msg"></span><button type="button" class="b" data-close>やめる</button><button class="b p">延ばす</button></div></form></dialog>
<dialog id="dlg-submission"><form data-action="submission"><h2>提出を受けた</h2><div class="muted" data-show="name"></div>
  <label>提出を受けた日</label><input type="date" name="occurredOn" value="${esc(today)}" required max="${esc(today)}">
  <label>提出の内容</label><select name="stage"><option value="review">検討用（ラフ・初校など）</option><option value="final_candidate">校了の候補</option></select>
  <label>ひとこと（任意）</label><input name="note" placeholder="初校、第2稿 など">
  <div class="row"><span class="msg"></span><button type="button" class="b" data-close>やめる</button><button class="b p">記録する</button></div></form></dialog>
<dialog id="dlg-final"><form data-action="final_notice"><h2>校了を通知する（受領）</h2><div class="muted" data-show="name"></div>
  <p class="muted">校了（確認）を通知した日が受領日になり、支払期日が決まります。</p>
  <label>校了を通知した日</label><input type="date" name="occurredOn" value="${esc(today)}" required max="${esc(today)}">
  <div class="row"><span class="msg"></span><button type="button" class="b" data-close>やめる</button><button class="b p">校了を通知する</button></div></form></dialog>
<dialog id="dlg-change"><form data-action="change_request"><h2>変更を求める</h2><div class="muted" data-show="name"></div>
  <p class="muted">確定した仕様の変更・作り直し・品目の追加は、報酬に含む修正ではありません（約款第3条）。法務が変更の書面（費用・納期）を用意します。</p>
  <label>区分</label><select name="category">${kinds}</select>
  <label>内容</label><textarea name="note" rows="3" required></textarea>
  <label>納期への影響（わかれば）</label><input name="impact" placeholder="校了を 1 週間延ばしたい など">
  <div class="row"><span class="msg"></span><button type="button" class="b" data-close>やめる</button><button class="b p">変更を求める</button></div></form></dialog>
<dialog id="dlg-supplement"><form data-action="issue_supplement"><h2>補充の書面を出す</h2>
  <p class="muted">未定の事項を確定・延長したあとに出します（受注者の承諾は要りません）。変更にあたる内容が含まれるときは出せません（法務が変更の書面を出します）。</p>
  <div class="row"><span class="msg"></span><button type="button" class="b" data-close>やめる</button><button class="b p">補充の書面を出す</button></div></form></dialog>
</main>
<script>
(function(){
  var token=${JSON.stringify(token)};
  document.querySelectorAll("[data-open]").forEach(function(b){
    b.addEventListener("click", function(){
      var d=document.getElementById(b.dataset.open), f=d.querySelector("form");
      f.reset(); f.dataset.cid=b.dataset.cid||""; f.dataset.key=b.dataset.key||"";
      d.querySelectorAll("[data-show]").forEach(function(x){ x.textContent=b.dataset[x.dataset.show]||""; });
      if(b.dataset.reason && f.reason) f.reason.value=b.dataset.reason;
      // 確定の入力欄は欄の種類に合わせる（仕様など＝複数行、納期＝日付か期間、数量・単価＝数）。
      var kind=b.dataset.input||"";
      d.querySelectorAll("[data-for]").forEach(function(x){
        var on=(x.dataset.for==="longtext")===(kind==="longtext"); x.style.display=on?"":"none"; x.disabled=!on; x.required=on;
        if(x.tagName==="INPUT"){ x.inputMode=(kind==="number"||kind==="qty")?"decimal":"text";
          x.placeholder=kind==="date_or_text"?"2027-01-31（期間なら「2027年1月〜3月」）":(kind==="qty"?"12":(kind==="number"?"30000":"")); }
      });
      var hint=d.querySelector("[data-hint]"); if(hint) hint.textContent=kind==="date_or_text"?"日付は 2027-01-31 の形で":(kind==="qty"||kind==="number"?"数で入れてください":"");
      var m=f.querySelector(".msg"); if(m){ m.textContent=""; m.className="msg"; }
      var btn=f.querySelector("button:not([data-close])"); if(btn) btn.disabled=false;
      d.showModal();
    });
  });
  document.querySelectorAll("[data-close]").forEach(function(b){ b.addEventListener("click", function(){ b.closest("dialog").close(); }); });
  document.querySelectorAll("form[data-action]").forEach(function(f){
    f.addEventListener("submit", async function(e){
      e.preventDefault();
      var btn=f.querySelector("button:not([data-close])"), msg=f.querySelector(".msg"); btn.disabled=true; msg.className="msg"; msg.textContent="送っています…";
      var body={action:f.dataset.action, conditionId:f.dataset.cid||null}; if(f.dataset.key) body.key=f.dataset.key;
      new FormData(f).forEach(function(v,k){ body[k]=v; });
      try{
        var r=await fetch(location.pathname.replace(/[/]+$/,"")+"/action?t="+encodeURIComponent(token),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
        var j=await r.json().catch(function(){return {};});
        if(!r.ok) throw new Error(j.error||("送れませんでした（"+r.status+"）"));
        msg.className="msg ok"; msg.textContent="✓ "+(j.message||"記録しました"); setTimeout(function(){ location.reload(); }, 1100);
      }catch(err){ msg.className="msg bad"; msg.textContent=err.message; btn.disabled=false; }
    });
  });
})();
</script>
</body></html>`;
}

const errorHtml = (message: string) => `<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>発注の入力｜法務</title>
<style>body{font:15px/1.7 system-ui,sans-serif;max-width:560px;margin:40px auto;padding:0 16px}</style></head>
<body><h1>発注の入力</h1><p>${esc(message)}</p></body></html>`;

const tokyoToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(new Date());
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

/**
 * ページからの操作 1 件。台帳の処理を通す（確かめはそちらでもう一度される）。
 * 入れた人は台帳の発注者の担当者として残す（リンクは担当者に届くもの）。
 */
export async function bizAction(orders: OrdersService, orderId: number, body: Record<string, unknown>): Promise<{ message: string }> {
  const o = await orders.get(orderId);
  if (o.state !== "active") throw new DomainError("CONFLICT", "この発注はまだ発行されていないか、終わっています。法務に相談してください");
  const actor = `biz:${o.contactStaff?.email ?? "contact"}`;
  const action = String(body.action ?? "");
  const cid = body.conditionId === null || body.conditionId === undefined || body.conditionId === "" ? null : int(body.conditionId);
  const text = (k: string) => str(body[k]) ?? "";
  const findOpen = () => {
    const f = o.fields.find((x) => x.state === "open" && (x.conditionId ?? null) === cid && x.key === text("key"));
    if (!f) throw new DomainError("NOT_FOUND", "その未定の事項は見つかりません（もう確定・変更されたかもしれません）。ページを読み直してください");
    return f;
  };
  switch (action) {
    case "confirm": {
      findOpen();
      const raw = text("value");
      if (!raw) throw new DomainError("VALIDATION", "確定した内容を入れてください");
      if (!text("basis")) throw new DomainError("VALIDATION", "確定の根拠（いつ・何で決まったか）を入れてください");
      const key = text("key");
      const num = Number(raw.replace(/[,，¥円\s]/g, ""));
      const value = key === "qty" ? { quantity: Number.isFinite(num) ? num : raw } : key === "price" ? (Number.isFinite(num) ? num : raw) : raw;
      if ((key === "qty" || key === "price") && !Number.isFinite(num)) throw new DomainError("VALIDATION", "数で入れてください");
      // 納期は日付（2027-01-31）か期間の文。2027/1/31 の形は日付にそろえる（アラートと受領が日付で読む）。
      const slash = /^(\d{4})[/.](\d{1,2})[/.](\d{1,2})$/.exec(raw);
      const dueValue = key === "due" && slash ? `${slash[1]}-${slash[2].padStart(2, "0")}-${slash[3].padStart(2, "0")}` : null;
      await orders.setField(orderId, { conditionId: cid, key, state: "set", value: dueValue ?? value, basis: text("basis"), via: "biz_page" }, actor);
      return { message: "確定しました。補充の書面を出してください" };
    }
    case "extend": {
      const f = findOpen();
      if (!isDate(text("dueOn")) || text("dueOn") < tokyoToday()) throw new DomainError("VALIDATION", "新しい予定期日は今日以降の日付で入れてください");
      if (!text("reason")) throw new DomainError("VALIDATION", "延ばす理由を入れてください");
      await orders.setField(orderId, { conditionId: cid, key: f.key, state: "open", reason: text("reason"), dueOn: text("dueOn"), via: "biz_page" }, actor);
      return { message: "延ばしました。補充の書面を出してください" };
    }
    case "submission":
    case "final_notice": {
      if (!cid) throw new DomainError("VALIDATION", "品目を選んでください");
      if (!isDate(text("occurredOn")) || text("occurredOn") > tokyoToday()) throw new DomainError("VALIDATION", "日付は今日までの日付で入れてください");
      const detail = action === "submission"
        ? { note: text("note"), stage: text("stage") === "final_candidate" ? "校了の候補" : "検討用" } : {};
      await orders.addEvent(orderId, { type: action, conditionId: cid, occurredOn: text("occurredOn"), detail, via: "biz_page" }, actor);
      return { message: action === "submission" ? "提出を記録しました" : "校了の通知を記録しました（受領日と支払期日が決まりました）" };
    }
    case "change_request": {
      const kind = BIZ_CHANGE_KINDS.find((k) => k.key === text("category"));
      if (!kind) throw new DomainError("VALIDATION", "区分を選んでください");
      if (!text("note")) throw new DomainError("VALIDATION", "変更の内容を入れてください");
      await orders.addEvent(orderId, {
        type: "change_request", conditionId: cid, occurredOn: tokyoToday(), via: "biz_page",
        detail: { category: kind.key, categoryLabel: kind.label, note: text("note"), impact: text("impact") }
      }, actor);
      return { message: "変更の求めを記録しました。法務が変更の書面を用意します" };
    }
    case "issue_supplement": {
      const out = await orders.outlook(orderId);
      // 変更が混ざっていても（split）、補充にあたるところだけを先に出せる。変更は法務が変更の書面で出す。
      if (out.kind !== "supplement" && out.kind !== "split") {
        throw new DomainError("VALIDATION", out.kind === "none" ? "前回の書面から変わったところがありません"
          : "変更にあたる内容だけなので、補充の書面はありません。法務が変更の書面を出します");
      }
      if (out.blockers.length) throw new DomainError("VALIDATION", out.reason ?? "いまは出せません");
      const r = await orders.issue(orderId, actor, {}, "biz_page", { supplementOnly: true });
      return { message: out.kind === "split"
        ? `補充の書面（${r.documentNo}）を出しました。変更にあたる内容は、法務が変更の書面で出します`
        : `補充の書面（${r.documentNo}）を出しました` };
    }
    default:
      throw new DomainError("VALIDATION", "この操作はできません");
  }
}

/** /internal/orders。app.ts で /internal の手前に置く（JSON の本文を受ける）。 */
export function createOrderBizRouter(_database: Transactable, orders: OrdersService, secret: string) {
  const router = Router();
  const send = (res: express.Response, error: unknown, html: boolean) => {
    const e = error as DomainError;
    const status = e instanceof DomainError ? statusFor(e.code) : 500;
    const message = e instanceof DomainError ? e.message : "うまくいきませんでした。法務に相談してください";
    if (!(e instanceof DomainError)) console.error("order biz page failed", (error as Error)?.message);
    if (html) res.status(status).type("html").send(errorHtml(message));
    else res.status(status).json({ error: message });
  };
  router.get("/", async (req, res) => {
    try {
      const token = String(req.query.t ?? "");
      const id = verifyBizToken(secret, token);
      res.setHeader("cache-control", "no-store");
      res.setHeader("referrer-policy", "no-referrer");
      res.type("html").send(bizPageHtml(token, await bizView(orders, id, _database), tokyoToday()));
    } catch (error) { send(res, error, true); }
  });
  router.post("/action", express.json({ limit: "64kb" }), async (req, res) => {
    try {
      const id = verifyBizToken(secret, String(req.query.t ?? ""));
      res.json(await bizAction(orders, id, (req.body ?? {}) as Record<string, unknown>));
    } catch (error) { send(res, error, false); }
  });
  return router;
}

