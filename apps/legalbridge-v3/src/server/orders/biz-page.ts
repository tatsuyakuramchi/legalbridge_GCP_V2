import express, { Router } from "express";
import { createHmac, timingSafeEqual } from "node:crypto";
import { int, str, type Transactable } from "../core/db.js";
import { DomainError, statusFor } from "../core/errors.js";
import { lineFieldOf } from "./ledger.js";
import type { OrdersService } from "./service.js";

/**
 * 事業部の入力ページ（docs/v3-outsourcing-orders.md §8.1）。/internal/orders に置く。
 *
 * 発注者の担当者（事業部）は LegalBridge のアカウントを持たないので、ユーザー認証の外に置き、
 * 台帳ごとの署名付きリンク（?t=。30 日）で守る（資料アップロードと同じ作り。intake/upload-page.ts）。
 * リンクは台帳の画面からコピーでき、担当者宛てのアラートのメールにも毎回新しいものが付く（期限切れの前に届き直す）。
 *
 * できること（どれも発注台帳の同じ処理を通り、経過には via = biz_page で残る）：
 *   未定事項を確定する（値と根拠）／予定期日を延ばす（理由と新しい予定期日。1 回まで）／提出を受けた／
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

export interface BizView {
  orderNo: string; title: string; state: string; counterparty: string | null; contact: string | null;
  lines: Array<{ conditionId: number; no: number; name: string; received: string | null; submitted: boolean }>;
  open: Array<{ conditionId: number | null; key: string; label: string; item: string; reason: string; due: string; extended: number; input: string }>;
  events: Array<{ on: string; label: string; item: string; note: string }>;
}

/** ページに出すもの（台帳から）。 */
export async function bizView(orders: OrdersService, orderId: number): Promise<BizView> {
  const o = await orders.get(orderId);
  const name = (cid: number | null) => {
    const i = o.lines.findIndex((l) => l.conditionId === cid);
    return i >= 0 ? `No.${i + 1} ${o.lines[i].name}` : "発注全体";
  };
  const received = new Map<number, string>();
  const submitted = new Set<number>();
  for (const e of o.events) {
    if (e.status !== "active" || !e.conditionId) continue;
    if ((e.type === "final_notice" || e.type === "deemed_receipt") && !received.has(e.conditionId)) received.set(e.conditionId, e.occurredOn);
    if (e.type === "submission") submitted.add(e.conditionId);
  }
  return {
    orderNo: o.orderNo, title: o.title, state: o.state, counterparty: o.counterparty?.name ?? null,
    contact: o.contactStaff ? [o.contactStaff.department, o.contactStaff.name].filter(Boolean).join("　") : null,
    lines: o.lines.map((l, i) => ({ conditionId: l.conditionId, no: i + 1, name: l.name, received: received.get(l.conditionId) ?? null,
                                    submitted: submitted.has(l.conditionId) })),
    open: o.fields.filter((f) => f.state === "open").map((f) => {
      const def = lineFieldOf(f.key);
      return { conditionId: f.conditionId, key: f.key, label: (def?.label ?? f.key).replace(/（.*?）$/, ""), item: name(f.conditionId),
               reason: f.reason ?? "", due: f.dueOn ?? "", extended: f.extendedCount, input: def?.input ?? "text" };
    }).sort((a, b) => a.due.localeCompare(b.due)),
    events: o.events.filter((e) => e.status === "active").slice(0, 8).map((e) => ({
      on: e.occurredOn, label: e.label, item: e.conditionId ? name(e.conditionId) : "",
      note: String((e.detail as Record<string, unknown>).note ?? (e.detail as Record<string, unknown>).basis ?? "")
    }))
  };
}

export function bizPageHtml(token: string, v: BizView, today: string): string {
  const lineOpts = v.lines.map((l) => `<option value="${l.conditionId}">No.${l.no} ${esc(l.name)}</option>`).join("");
  const openRows = v.open.length ? v.open.map((f, i) => `
    <div class="item">
      <div><b>${esc(f.item)} の${esc(f.label)}</b>　<span class="tag">未定</span></div>
      <div class="muted">理由：${esc(f.reason)}／定める予定期日：${esc(jaDate(f.due))}${f.extended ? `（延長 ${f.extended} 回）` : ""}</div>
      <details><summary>確定する</summary>
        <form data-action="confirm" data-cid="${f.conditionId ?? ""}" data-key="${esc(f.key)}">
          <label>確定した${esc(f.label)}</label>
          ${f.input === "longtext" ? `<textarea name="value" rows="3" required></textarea>` : `<input name="value" ${f.input === "number" || f.input === "qty" ? 'inputmode="decimal"' : ""} required>`}
          <label>確定の根拠（いつ・何で決まったか）</label><input name="basis" required placeholder="1/20 のメールで確定 など">
          <button>確定する</button><span class="msg" id="m-c${i}"></span>
        </form></details>
      <details><summary>予定期日を延ばす</summary>
        ${f.extended >= 1 ? `<p class="bad">延長は 1 回までです。品目を外して別に発注するかを法務と相談してください。</p>` : `
        <form data-action="extend" data-cid="${f.conditionId ?? ""}" data-key="${esc(f.key)}">
          <label>新しい予定期日</label><input type="date" name="dueOn" required min="${esc(today)}">
          <label>延ばす理由</label><input name="reason" required value="${esc(f.reason)}">
          <button>延ばす</button><span class="msg"></span>
        </form>`}
      </details>
    </div>`).join("") : `<p class="muted">未定の事項はありません。</p>`;
  const lineRows = v.lines.map((l) => `<li>No.${l.no} ${esc(l.name)}　${l.received ? `<span class="ok">受領 ${esc(jaDate(l.received))}</span>` : l.submitted ? `<span class="muted">提出あり・校了待ち</span>` : `<span class="muted">まだ</span>`}</li>`).join("");
  const events = v.events.map((e) => `<li>${esc(jaDate(e.on))}　${esc(e.label)}${e.item ? `　${esc(e.item)}` : ""}${e.note ? `<span class="muted">　${esc(e.note)}</span>` : ""}</li>`).join("");
  const kinds = BIZ_CHANGE_KINDS.map((k) => `<option value="${k.key}">${esc(k.label)}</option>`).join("");
  const active = v.state === "active";
  return `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>発注の入力｜${esc(v.orderNo)}</title>
<style>
:root{color-scheme:light dark;--bg:#f7f6f2;--card:#fff;--ink:#1d1d1b;--muted:#6b6a64;--line:#dcdad2;--accent:#2f5d50;--bad:#a33;--warn:#f4e3c0}
@media (prefers-color-scheme:dark){:root{--bg:#171715;--card:#20201d;--ink:#ecebe6;--muted:#a5a39b;--line:#3a3935;--accent:#7fb8a4;--bad:#e88;--warn:#5a4a2a}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.7 "Hiragino Sans","Noto Sans JP",system-ui,sans-serif}
main{max-width:720px;margin:0 auto;padding:24px 16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:18px;margin-top:14px}
h1{font-size:20px;margin:0}h2{font-size:15px;margin:0 0 8px}.muted{color:var(--muted);font-size:13px}.code{font-family:ui-monospace,monospace}
.item{border-top:1px solid var(--line);padding:10px 0}.item:first-of-type{border-top:0}
.tag{background:var(--warn);border-radius:4px;padding:0 6px;font-size:12px}
label{display:block;margin-top:10px;font-weight:600;font-size:13px}
select,input,textarea{width:100%;padding:8px;border:1px solid var(--line);border-radius:6px;background:transparent;color:inherit;font:inherit}
button{margin-top:12px;padding:8px 16px;border:0;border-radius:6px;background:var(--accent);color:#fff;font:inherit;font-weight:600;cursor:pointer}
button:disabled{opacity:.5}summary{cursor:pointer;color:var(--accent);font-size:14px;margin-top:6px}
.ok{color:var(--accent)}.bad{color:var(--bad)}.msg{margin-left:10px;font-size:13px}ul{padding-left:18px;margin:6px 0}
</style></head>
<body><main>
<h1>発注の入力</h1>
<p class="muted">発注者の担当者が、仕様の確定・提出・変更の求め・校了を法務の台帳に入れるページです。入れた内容は法務に届き、補充・変更の書面と検収書のもとになります。</p>
<div class="card">
  <div><span class="code">${esc(v.orderNo)}</span>　<b>${esc(v.title)}</b></div>
  <div class="muted">受注者：${esc(v.counterparty ?? "")}　発注者の担当者：${esc(v.contact ?? "（未設定）")}</div>
</div>
${active ? "" : `<div class="card bad">この発注はまだ発行されていないか、終わっています。入力は法務に相談してください。</div>`}
<div class="card"><h2>未定の事項</h2>${openRows}</div>
<div class="card"><h2>提出・校了</h2>
  <ul>${lineRows}</ul>
  <details><summary>提出を受けた</summary>
    <form data-action="submission">
      <label>品目</label><select name="conditionId">${lineOpts}</select>
      <label>提出を受けた日</label><input type="date" name="occurredOn" value="${esc(today)}" required max="${esc(today)}">
      <label>提出の内容</label><select name="stage"><option value="review">検討用（ラフ・初校など）</option><option value="final_candidate">校了の候補</option></select>
      <label>ひとこと（任意）</label><input name="note" placeholder="初校、第2稿 など">
      <button>記録する</button><span class="msg"></span>
    </form></details>
  <details><summary>校了を通知する（受領）</summary>
    <form data-action="final_notice">
      <p class="muted">校了（確認）を通知した日が受領日になり、支払期日が決まります。未定の事項が残る品目は校了にできません。</p>
      <label>品目</label><select name="conditionId">${lineOpts}</select>
      <label>校了を通知した日</label><input type="date" name="occurredOn" value="${esc(today)}" required max="${esc(today)}">
      <button>校了を通知する</button><span class="msg"></span>
    </form></details>
</div>
<div class="card"><h2>変更を求める</h2>
  <p class="muted">確定した仕様の変更・作り直し・品目の追加は、報酬に含む修正ではありません（約款第3条）。求めると法務が変更の書面（費用・納期）を用意します。</p>
  <details><summary>変更を求める</summary>
    <form data-action="change_request">
      <label>品目</label><select name="conditionId"><option value="">（発注全体）</option>${lineOpts}</select>
      <label>区分</label><select name="category">${kinds}</select>
      <label>内容</label><textarea name="note" rows="3" required></textarea>
      <label>納期への影響（わかれば）</label><input name="impact" placeholder="校了を 1 週間延ばしたい など">
      <button>変更を求める</button><span class="msg"></span>
    </form></details>
</div>
<div class="card"><h2>補充の書面を出す</h2>
  <p class="muted">未定の事項を確定・延長したあと、補充の書面を出します（受注者の承諾は要りません）。変更にあたる内容が含まれるときは出せません（法務が変更の書面を出します）。</p>
  <form data-action="issue_supplement"><button>補充の書面を出す</button><span class="msg"></span></form>
</div>
<div class="card"><h2>最近の経過</h2><ul>${events || '<li class="muted">まだありません</li>'}</ul></div>
<p class="muted">リンクの有効期限は 30 日です。アラートのメールにはいつも新しいリンクが付きます。</p>
</main>
<script>
(function(){
  var token=${JSON.stringify(token)};
  document.querySelectorAll("form[data-action]").forEach(function(f){
    f.addEventListener("submit", async function(e){
      e.preventDefault();
      var btn=f.querySelector("button"), msg=f.querySelector(".msg"); btn.disabled=true; msg.className="msg"; msg.textContent="送っています…";
      var body={action:f.dataset.action}; if(f.dataset.cid!==undefined) body.conditionId=f.dataset.cid||null; if(f.dataset.key) body.key=f.dataset.key;
      new FormData(f).forEach(function(v,k){ body[k]=v; });
      try{
        var r=await fetch(location.pathname.replace(/[/]+$/,"")+"/action?t="+encodeURIComponent(token),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
        var j=await r.json().catch(function(){return {};});
        if(!r.ok) throw new Error(j.error||("送れませんでした（"+r.status+"）"));
        msg.className="msg ok"; msg.textContent="✓ "+(j.message||"記録しました"); setTimeout(function(){ location.reload(); }, 1200);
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
      await orders.setField(orderId, { conditionId: cid, key, state: "set", value, basis: text("basis"), via: "biz_page" }, actor);
      return { message: "確定しました。補充の書面を出してください" };
    }
    case "extend": {
      const f = findOpen();
      if (f.extendedCount >= 1) throw new DomainError("VALIDATION", "延長は 1 回までです。法務に相談してください");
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
      if (out.kind !== "supplement") {
        throw new DomainError("VALIDATION", out.kind === "none" ? "前回の書面から変わったところがありません"
          : "変更にあたる内容が含まれるので、補充の書面は出せません。法務が変更の書面を出します");
      }
      if (!out.canIssue) throw new DomainError("VALIDATION", out.reason ?? "いまは出せません");
      const r = await orders.issue(orderId, actor, {}, "biz_page");
      return { message: `補充の書面（${r.documentNo}）を出しました` };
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
      res.type("html").send(bizPageHtml(token, await bizView(orders, id), tokyoToday()));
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

