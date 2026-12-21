import { inTransaction, type Queryable, type Transactable } from "../core/db.js";
import { translate } from "../core/errors.js";
import { recordAudit } from "../core/audit.js";
import { validateConditionInput, type ConditionInput, type EconomicsPatch } from "../conditions/write-service.js";
import { spreadsheetIdOf, type SheetValuesReader } from "./google-sheets.js";
import { ymd } from "./sale-ledger.js";

/**
 * 企画向けの発注書の作成ツール（GAS「業務委託 発注書 作成ツール」）の台帳を、発注台帳と条件明細に取り込む。
 *
 * 発注書の作成・採番・PDF・送付は GAS。アプリは台帳を読むだけ（docs/v3-po-ledger.md）。
 * 読むシートは 3 枚：
 *   「台帳」  … 1 行が発注 1 件（発注番号で 1 行。訂正すると同じ行の「版」が上がる）
 *   「明細」  … 発注番号 × 版 ごとの品目の行（版ごとに積む。いまの版の行だけ使う）
 *   「取引先」… 発注先コード → 名称・メール・登録番号・LegalBridge の取引先ID
 * 入れる先：
 *   発注台帳（orders）       … 発注番号は GAS の番号のまま。出どころ（source_system）を付け、アプリからは発行しない
 *   条件明細（conditions）   … 品目 1 つが委託料の条件 1 本（請負・固定額・成果物は発注者に帰属）。明細の行として台帳に付ける
 * 作品の台帳には当てない（2026-12-21 の決定）。作品の台帳は、当社が許諾を受けている作品と当社の作品を管理するもので、
 * 企画の発注は成果物を買い取るだけなので、作品での制御は要らない。条件の作品は空のまま。
 *
 * 訂正（版が上がった）は、明細の鍵で品目を突き合わせる：金額・納期・支払期日・仕様が変われば条件を直し、
 * 増えた品目は条件を足し、無くなった品目は条件を無効にして明細から外す。版が同じなら入れ直さない（アプリで直した値を守る）。
 * 取消は、台帳と条件を無効にする。業務完了は、経過に完了日を残す（台帳は進行中のまま。支払はアプリの支払で締める）。
 * 取引先は作らない。取引先ID（無ければ登録番号・名前・メール）で 1 社に決まらなければ、その発注は飛ばして理由を返す。
 */

export const PO_LEDGER_KEY = "po_ledger";
export const PO_SOURCE = "gas_po_ledger";
const LEDGER_SHEET = "台帳", LINES_SHEET = "明細", VENDORS_SHEET = "取引先";
/** 取引先のシートに足す列（LegalBridge の取引先の一覧の ID）。 */
export const PARTY_ID_COLUMN = "LegalBridge取引先ID";

export interface PoLedgerSettings { enabled: boolean; spreadsheetId: string }
export const DEFAULT_PO_LEDGER: PoLedgerSettings = { enabled: false, spreadsheetId: "" };

export function parsePoLedgerSettings(input: unknown): { value: PoLedgerSettings; errors: string[] } {
  const src = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const sheet = spreadsheetIdOf(src.spreadsheetId);
  const errors: string[] = sheet.error ? [sheet.error] : [];
  const enabled = typeof src.enabled === "boolean" ? src.enabled : DEFAULT_PO_LEDGER.enabled;
  if (enabled && !sheet.id) errors.push("取り込むならスプレッドシートの ID（または URL）を入れてください");
  return { value: { enabled, spreadsheetId: sheet.id }, errors };
}

// ---------------------------------------------------------------------------
// 読む
// ---------------------------------------------------------------------------

type Row = Record<string, any>;
const text = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
/** ¥30,000・30,000・30000 → 30000。読めなければ null。 */
export const yen = (v: unknown): number | null => {
  const s = text(v).normalize("NFKC").replace(/[¥￥,\s円]/g, "");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n) : null;
};

/** 1 行目を見出しにして、行を 見出し → 値 にする。要る見出しが無ければ投げる。 */
function objects(values: unknown[][], sheet: string, required: string[]): Array<Row & { _row: number }> {
  const head = (values[0] ?? []).map(text);
  const missing = required.filter((h) => !head.includes(h));
  if (missing.length) throw new Error(`シート「${sheet}」に見出し「${missing.join("」「")}」がありません`);
  return values.slice(1).map((row, i) => {
    const o: Row & { _row: number } = { _row: i + 2 };
    head.forEach((h, j) => { if (h) o[h] = row[j]; });
    return o;
  });
}

export interface PoLine {
  key: string; lineNo: number; itemNo: string; itemName: string; artist: string;
  amount: number | null; rough: string | null; due: string | null; closing: string | null; payDue: string | null;
  spec: Array<{ label: string; value: string }>;
}
export interface PoVendor { code: string; name: string; tradeName: string; email: string; invoiceNo: string; partyId: number | null }
export interface PoOrder {
  rowNumber: number; orderNo: string; revision: number; status: string; titleCode: string; subject: string;
  issuedOn: string | null; vendorCode: string; vendorName: string; pdfUrl: string | null; docUrl: string | null;
  specialTerms: string; doneOn: string | null; createdBy: string; total: number | null;
  vendor: PoVendor | null; lines: PoLine[];
}

function specOf(v: unknown): Array<{ label: string; value: string }> {
  try {
    const a = JSON.parse(text(v) || "[]");
    return Array.isArray(a) ? a.map((x) => ({ label: text(x?.label), value: text(x?.value) })).filter((x) => x.label && x.value) : [];
  } catch { return []; }
}

/** 3 枚のシートの値を、発注（いまの版の明細つき）にする。発注番号の無い行は飛ばす。 */
export function parsePoLedger(ledger: unknown[][], lines: unknown[][], vendors: unknown[][]): PoOrder[] {
  const L = objects(ledger, LEDGER_SHEET, ["発注番号", "版", "状態", "発注先コード", "発注先", "件名"]);
  const N = lines.length ? objects(lines, LINES_SHEET, ["発注番号", "版", "鍵", "品目の名前", "報酬（税抜）", "納期"]) : [];
  const V = vendors.length ? objects(vendors, VENDORS_SHEET, ["取引先コード"]) : [];
  const vendorBy = new Map<string, PoVendor>();
  for (const v of V) {
    const code = text(v["取引先コード"]);
    if (!code) continue;
    const id = Number(text(v[PARTY_ID_COLUMN]));
    vendorBy.set(code, {
      code, name: text(v["名称（紙に書く名前）"]), tradeName: text(v["屋号"]), email: text(v["メール"]).toLowerCase(),
      invoiceNo: text(v["インボイス登録番号"]).normalize("NFKC").toUpperCase().replace(/[^T0-9]/g, ""),
      partyId: Number.isInteger(id) && id > 0 ? id : null
    });
  }
  return L.filter((o) => text(o["発注番号"])).map((o) => {
    const orderNo = text(o["発注番号"]), revision = Number(text(o["版"])) || 1;
    const mine = N.filter((n) => text(n["発注番号"]) === orderNo && (Number(text(n["版"])) || 1) === revision)
      .sort((a, b) => (Number(text(a["行"])) || 0) - (Number(text(b["行"])) || 0));
    const url = (v: unknown) => (/^https:\/\//.test(text(v)) ? text(v) : null);
    return {
      rowNumber: o._row, orderNo, revision, status: text(o["状態"]), titleCode: text(o["タイトル"]), subject: text(o["件名"]),
      issuedOn: ymd(o["発注日"]), vendorCode: text(o["発注先コード"]), vendorName: text(o["発注先"]),
      pdfUrl: url(o["PDF URL"]), docUrl: url(o["GoogleドキュメントURL"]), specialTerms: text(o["特約"]),
      doneOn: ymd(o["業務完了日"]), createdBy: text(o["作成者"]), total: yen(o["報酬（税抜）"]),
      vendor: vendorBy.get(text(o["発注先コード"])) ?? null,
      lines: mine.map((n, i) => ({
        key: text(n["鍵"]), lineNo: Number(text(n["行"])) || i + 1, itemNo: text(n["品目の番号"]), itemName: text(n["品目の名前"]),
        artist: text(n["作家"]), amount: yen(n["報酬（税抜）"]), rough: ymd(n["ラフの期日"]), due: ymd(n["納期"]),
        closing: ymd(n["締め日"]), payDue: ymd(n["支払期日"]), spec: specOf(n["仕様（JSON）"])
      }))
    };
  });
}

/** GAS の状態 → 台帳の扱い。 */
export function stateOf(status: string): "active" | "void" | null {
  if (/取消/.test(status)) return "void";
  if (/発行済|業務完了/.test(status)) return "active";
  return null;
}

/** 明細の値のうち、条件に写すもの（訂正の突き合わせにも使う）。 */
export function lineValues(l: PoLine) {
  const paymentTerms = l.payDue ? `支払期日 ${l.payDue}${l.closing ? `（締め日 ${l.closing}）` : ""}` : null;
  const spec = [...l.spec.map((s) => `${s.label}：${s.value}`), l.artist && `作家：${l.artist}`, l.rough && `ラフの期日：${l.rough}`]
    .filter(Boolean).join("\n") || null;
  return { flatAmount: l.amount, deliveryDue: l.due, paymentTerms, spec };
}

/** 品目 1 つ → 委託料の条件。作品は付けない。成果物は発注者（当社）に帰属。 */
export function conditionInputOf(o: PoOrder, l: PoLine, partyId: number): { input?: ConditionInput; errors: string[] } {
  const errors: string[] = [];
  if (!l.key) errors.push("鍵がありません");
  if (!l.itemName && !l.itemNo) errors.push("品目の名前がありません");
  if (l.amount === null || l.amount < 0) errors.push("報酬が読めません");
  if (!l.due) errors.push("納期が読めません");
  if (errors.length) return { errors };
  const v = lineValues(l);
  return { errors, input: {
    name: [o.titleCode, l.itemNo, l.itemName].filter(Boolean).join(" "), direction: "in", kind: "service", counterpartyId: partyId,
    workId: null, termStart: o.issuedOn, deliveryDue: v.deliveryDue, pricingModel: "fixed", flatAmount: v.flatAmount,
    taxCategory: "taxable", paymentTerms: v.paymentTerms, contractForm: "請負", settlementMode: "once",
    spec: v.spec, deliverableOwnership: "orderer", orderNo: o.orderNo,
    notes: [`発注書ツール（GAS）の発注 ${o.orderNo} から取り込み`, o.specialTerms && `特約：${o.specialTerms}`].filter(Boolean).join("\n")
  } };
}

// ---------------------------------------------------------------------------
// 取り込む
// ---------------------------------------------------------------------------

export interface PoConditionWriter {
  createWithin(client: Queryable, input: ConditionInput, actor: string): Promise<{ id: number; conditionNo: string | null }>;
  updateEconomics(id: number, patch: EconomicsPatch, actor: string, effectiveFrom?: string | null): Promise<unknown>;
  void(id: number, reason: string, actor: string): Promise<unknown>;
}

export interface PoLedgerReport {
  ran: boolean;
  reason?: string;
  preview: boolean;
  rows: number;
  created: Array<{ orderNo: string; party: string; lines: number; total: number }>;
  updated: Array<{ orderNo: string; changes: string[] }>;
  unchanged: number;
  skipped: Array<{ orderNo: string; row: number; reason: string }>;
}

class Skip extends Error {}
const dateOf = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ? String(v).slice(0, 10) : null);

export class PoLedgerSync {
  constructor(private readonly database: Transactable, private readonly reader: SheetValuesReader,
              private readonly conditions: PoConditionWriter) {}

  async run(options: { preview?: boolean; actor?: string } = {}): Promise<PoLedgerReport> {
    const preview = Boolean(options.preview);
    const actor = options.actor ?? "job:po-ledger-sync";
    const report: PoLedgerReport = { ran: true, preview, rows: 0, created: [], updated: [], unchanged: 0, skipped: [] };
    const stored = await this.database.query("SELECT value FROM settings WHERE key = $1", [PO_LEDGER_KEY]);
    const settings = parsePoLedgerSettings((stored.rows[0] as Row | undefined)?.value ?? {}).value;
    if (!settings.spreadsheetId) return { ...report, ran: false, reason: "台帳のスプレッドシートが設定されていません（設定の「企画の発注書の台帳」）" };
    if (!settings.enabled && !preview) return { ...report, ran: false, reason: "取り込みは止めてあります（設定の「企画の発注書の台帳」）" };
    let rows: PoOrder[];
    try {
      const id = settings.spreadsheetId;
      const optional = (sheet: string) => this.reader.values(id, sheet).catch((e: Error) => {
        if (new RegExp(`シート「${sheet}」がありません`).test(e.message)) return [] as unknown[][];
        throw e;
      });
      rows = parsePoLedger(await this.reader.values(id, LEDGER_SHEET), await optional(LINES_SHEET), await optional(VENDORS_SHEET));
    } catch (error) { return { ...report, ran: false, reason: (error as Error).message }; }
    report.rows = rows.length;
    const seen = new Set<string>();
    for (const r of rows) {
      try {
        if (seen.has(r.orderNo)) throw new Skip("同じ発注番号の行が台帳に 2 つあります");
        seen.add(r.orderNo);
        await this.one(r, report, preview, actor);
      } catch (error) {
        report.skipped.push({ orderNo: r.orderNo, row: r.rowNumber,
                              reason: error instanceof Skip ? error.message : (translate(error) as Error).message });
      }
    }
    return report;
  }

  private async one(r: PoOrder, report: PoLedgerReport, preview: boolean, actor: string): Promise<void> {
    const state = stateOf(r.status);
    const existing = (await this.database.query(
      `SELECT o.id, o.state, o.counterparty_id, to_jsonb(o) ->> 'source_system' AS source_system, to_jsonb(o) ->> 'source_url' AS source_url,
              (to_jsonb(o) ->> 'source_revision')::int AS source_revision, to_jsonb(o) ->> 'source_state' AS source_state
         FROM orders o WHERE o.order_no = $1 LIMIT 1`, [r.orderNo])).rows[0] as Row | undefined;

    if (!existing) {
      if (!state) throw new Skip(`台帳で「${r.status}」なので取り込まない`);
      if (state === "void") { report.unchanged += 1; return; }   // 取り込む前に取り消された発注は入れない
      const party = await this.partyOf(r);
      const inputs = this.inputsOf(r, party.id);
      if (!preview) {
        await inTransaction(this.database, async (client) => {
          const ins = await client.query(
            `INSERT INTO orders (order_no, title, style, state, counterparty_id, created_by, source_system, source_url, source_revision, source_state)
             VALUES ($1, $2, 'fixed', 'active', $3, $4, $5, $6, $7, $8) RETURNING id`,
            [r.orderNo, r.subject || `${r.titleCode} 発注（${party.name}）`, party.id, r.createdBy || actor, PO_SOURCE, r.pdfUrl ?? r.docUrl, r.revision, r.status]);
          const orderId = Number((ins.rows[0] as Row).id);
          const ids = await this.addLines(client, orderId, inputs, 0, actor);
          await this.note(client, orderId, r.issuedOn, actor,
            `発注書ツール（GAS）で発行した発注を取り込みました（第 ${r.revision} 版・${inputs.length} 品目）${r.pdfUrl ? `\n発注書：${r.pdfUrl}` : ""}`);
          if (r.doneOn) await this.note(client, orderId, r.doneOn, actor, `業務完了（発注書ツールの記録。完了日 ${r.doneOn}）`);
          await recordAudit(client, { actor, action: "order.po_ledger_import", targetType: "order", targetId: orderId,
                                      detail: { orderNo: r.orderNo, row: r.rowNumber, revision: r.revision, party: party.name, conditions: ids } });
        });
      }
      report.created.push({ orderNo: r.orderNo, party: party.name, lines: inputs.length, total: inputs.reduce((n, x) => n + (x.input.flatAmount ?? 0), 0) });
      return;
    }

    if (existing.source_system !== PO_SOURCE) throw new Skip("同じ番号の発注台帳がアプリにあります（発注書ツールから来たものではないので触らない）");
    if (!state) throw new Skip(`台帳では「${r.status}」です。アプリの発注台帳は手で確かめてください`);
    const orderId = Number(existing.id);

    if (state === "void") {
      if (existing.state === "void") { report.unchanged += 1; return; }
      if (!preview) await this.cancel(orderId, r, actor);
      report.updated.push({ orderNo: r.orderNo, changes: ["取消（台帳と条件を無効にする）"] });
      return;
    }
    if (existing.state === "void") throw new Skip("アプリでは無効の台帳です（発注書ツールでは発行済）。手で確かめてください");

    const changes: string[] = [];
    if (r.revision > Number(existing.source_revision ?? 0)) {
      const party = await this.partyOf(r);
      if (Number(existing.counterparty_id) !== party.id) throw new Skip("発注先が変わっています。アプリの発注台帳の名義を手で確かめてください");
      changes.push(...await this.revise(orderId, r, party.id, preview, actor));
      if (!changes.length) changes.push(`第 ${r.revision} 版（明細は同じ）`);
    }
    const url = r.pdfUrl ?? r.docUrl;
    if (url && url !== (existing.source_url ?? null) && !changes.length) changes.push("発注書のリンク");
    const done = /業務完了/.test(r.status) && !/業務完了/.test(String(existing.source_state ?? ""));
    if (done) changes.push(`業務完了${r.doneOn ? `（${r.doneOn}）` : ""}`);
    if (!changes.length) { report.unchanged += 1; return; }
    if (!preview) {
      await inTransaction(this.database, async (client) => {
        await client.query(
          `UPDATE orders SET source_url = COALESCE($2, source_url), source_revision = $3, source_state = $4,
                  title = COALESCE(NULLIF($5, ''), title), updated_at = now() WHERE id = $1`,
          [orderId, url, r.revision, r.status, r.subject]);
        if (r.revision > Number(existing.source_revision ?? 0)) {
          await this.note(client, orderId, null, actor, `発注書ツール（GAS）の訂正を取り込みました（第 ${r.revision} 版）\n${changes.join("\n")}${r.pdfUrl ? `\n発注書：${r.pdfUrl}` : ""}`);
        }
        if (done) await this.note(client, orderId, r.doneOn, actor, `業務完了（発注書ツールの記録${r.doneOn ? `。完了日 ${r.doneOn}` : ""}）`);
        await recordAudit(client, { actor, action: "order.po_ledger_update", targetType: "order", targetId: orderId,
                                    detail: { orderNo: r.orderNo, row: r.rowNumber, revision: r.revision, changes } });
      });
    }
    report.updated.push({ orderNo: r.orderNo, changes });
  }

  /** 明細 → 条件の入力。1 行でも読めなければ発注ごと飛ばす（半分だけ入った台帳を作らない）。 */
  private inputsOf(r: PoOrder, partyId: number, only?: (l: PoLine) => boolean): Array<{ line: PoLine; input: ConditionInput }> {
    if (!r.lines.length) throw new Skip(`明細のシートに、この発注の第 ${r.revision} 版の行がありません`);
    const keys = new Set<string>();
    for (const l of r.lines) {
      if (keys.has(l.key)) throw new Skip(`明細 ${l.lineNo} 行目：同じ鍵の品目が 2 つあります`);
      keys.add(l.key);
    }
    const made = r.lines.map((line) => ({ line, ...conditionInputOf(r, line, partyId) }));
    const bad = made.filter((x) => x.errors.length);
    if (bad.length) throw new Skip(bad.map((x) => `明細 ${x.line.lineNo} 行目：${x.errors.join("・")}`).join(" ／ "));
    const out = made.filter((x) => !only || only(x.line)).map((x) => ({ line: x.line, input: x.input! }));
    for (const x of out) {
      try { validateConditionInput(x.input); }
      catch (error) { throw new Skip(`明細 ${x.line.lineNo} 行目：${(error as Error).message}`); }
    }
    return out;
  }

  private async addLines(client: Queryable, orderId: number, inputs: Array<{ line: PoLine; input: ConditionInput }>,
                         after: number, actor: string): Promise<number[]> {
    const ids: number[] = [];
    for (const [i, x] of inputs.entries()) {
      const c = await this.conditions.createWithin(client, x.input, actor);
      await client.query(
        "INSERT INTO order_lines (order_id, condition_id, line_no, added_by, source_key) VALUES ($1, $2, $3, $4, $5)",
        [orderId, c.id, after + i + 1, actor, x.line.key]);
      ids.push(c.id);
    }
    return ids;
  }

  private async note(client: Queryable, orderId: number, on: string | null, actor: string, textOf: string): Promise<void> {
    await client.query(
      `INSERT INTO order_events (order_id, event_type, occurred_on, actor_email, via, detail)
       VALUES ($1, 'note', COALESCE($2::date, CURRENT_DATE), $3, 'job', $4::jsonb)`, [orderId, on, actor, JSON.stringify({ text: textOf })]);
  }

  /** 台帳の明細と、その条件のいまの版（改訂されていれば系列の生きている版）。 */
  private async currentLines(orderId: number): Promise<Row[]> {
    return (await this.database.query(
      `SELECT l.source_key, l.line_no, x.id, x.condition_no, x.flat_amount, x.delivery_due, x.payment_terms, x.spec
         FROM order_lines l JOIN conditions c ON c.id = l.condition_id
         LEFT JOIN LATERAL (
           SELECT y.* FROM conditions y
            WHERE COALESCE(y.series_id, y.id) = COALESCE(c.series_id, c.id) AND y.status IN ('active', 'scheduled', 'draft')
            ORDER BY y.id DESC LIMIT 1) x ON true
        WHERE l.order_id = $1 ORDER BY l.line_no`, [orderId])).rows as Row[];
  }

  /** 訂正：鍵で突き合わせて、変わった条件を直し、増えた品目を足し、無くなった品目を無効にして外す。 */
  private async revise(orderId: number, r: PoOrder, partyId: number, preview: boolean, actor: string): Promise<string[]> {
    this.inputsOf(r, partyId);   // 先に全部の行を確かめる
    const now = await this.currentLines(orderId);
    const byKey = new Map(now.filter((x) => x.source_key).map((x) => [String(x.source_key), x]));
    const changes: string[] = [];
    const title = (l: PoLine) => [l.itemNo, l.itemName].filter(Boolean).join(" ");
    for (const l of r.lines) {
      const cur = byKey.get(l.key);
      if (!cur) continue;
      if (!cur.id) throw new Skip(`「${title(l)}」の条件がアプリで無効になっています。手で確かめてください`);
      const v = lineValues(l), patch: EconomicsPatch = {}, what: string[] = [];
      if (Number(cur.flat_amount ?? 0) !== v.flatAmount) { patch.flatAmount = v.flatAmount; what.push(`報酬 ${Number(cur.flat_amount ?? 0)} → ${v.flatAmount}`); }
      if (dateOf(cur.delivery_due) !== v.deliveryDue) { patch.deliveryDue = v.deliveryDue; what.push(`納期 ${dateOf(cur.delivery_due) ?? "なし"} → ${v.deliveryDue}`); }
      if ((cur.payment_terms ?? null) !== v.paymentTerms) { patch.paymentTerms = v.paymentTerms; what.push("支払期日"); }
      if ((cur.spec ?? null) !== v.spec) { patch.spec = v.spec; what.push("仕様"); }
      if (!what.length) continue;
      if (!preview) await this.conditions.updateEconomics(Number(cur.id), patch, actor);
      changes.push(`${title(l)}：${what.join("・")}`);
    }
    const keys = new Set(r.lines.map((l) => l.key));
    for (const cur of now) {
      if (cur.source_key && keys.has(String(cur.source_key))) continue;
      if (!cur.source_key) continue;   // アプリで足した行は触らない
      if (!preview) {
        if (cur.id) await this.conditions.void(Number(cur.id), `発注書ツール（GAS）の訂正で品目が無くなった（${r.orderNo} 第 ${r.revision} 版）`, actor);
        await this.database.query("DELETE FROM order_lines WHERE order_id = $1 AND source_key = $2", [orderId, cur.source_key]);
      }
      changes.push(`品目を取りやめ：${cur.condition_no ?? cur.source_key}`);
    }
    const added = this.inputsOf(r, partyId, (l) => !byKey.has(l.key));
    if (added.length) {
      if (!preview) {
        await inTransaction(this.database, async (client) => {
          const max = Number(((await client.query("SELECT COALESCE(max(line_no), 0) AS n FROM order_lines WHERE order_id = $1", [orderId])).rows[0] as Row).n);
          await this.addLines(client, orderId, added, max, actor);
        });
      }
      changes.push(...added.map((x) => `品目を追加：${title(x.line)}`));
    }
    return changes;
  }

  /** 取消：条件を無効にし、台帳を無効にする。 */
  private async cancel(orderId: number, r: PoOrder, actor: string): Promise<void> {
    for (const cur of await this.currentLines(orderId)) {
      if (cur.id) await this.conditions.void(Number(cur.id), `発注書ツール（GAS）で発注を取り消した（${r.orderNo}）`, actor);
    }
    await inTransaction(this.database, async (client) => {
      await client.query("UPDATE orders SET state = 'void', source_state = $2, updated_at = now() WHERE id = $1", [orderId, r.status]);
      await this.note(client, orderId, null, actor, "発注書ツール（GAS）で取り消されたので、台帳と条件を無効にしました");
      await recordAudit(client, { actor, action: "order.po_ledger_cancel", targetType: "order", targetId: orderId,
                                  detail: { orderNo: r.orderNo, row: r.rowNumber } });
    });
  }

  /** 発注先：取引先ID → 登録番号 → 名前（屋号も）→ メール の順。1 社に決まらなければ理由を投げる。 */
  private async partyOf(r: PoOrder): Promise<{ id: number; name: string }> {
    const v = r.vendor;
    if (v?.partyId) {
      const hit = (await this.database.query("SELECT id, name, status FROM parties WHERE id = $1", [v.partyId])).rows[0] as Row | undefined;
      if (!hit) throw new Skip(`取引先ID ${v.partyId} が取引先にありません（発注先 ${r.vendorCode}）`);
      if (hit.status === "merged") throw new Skip(`取引先ID ${v.partyId} は統合済みです。取引先のシートの ID を直してください`);
      return { id: Number(hit.id), name: String(hit.name) };
    }
    const one = (rows: Row[]) => (rows.length === 1 ? { id: Number(rows[0].id), name: String(rows[0].name) } : null);
    if (v?.invoiceNo && /^T\d{13}$/.test(v.invoiceNo)) {
      const hit = one((await this.database.query(
        `SELECT id, name FROM parties WHERE status <> 'merged'
            AND regexp_replace(upper(normalize(COALESCE(invoice_no, ''), NFKC)), '[^T0-9]', '', 'g') = $1 LIMIT 2`, [v.invoiceNo])).rows as Row[]);
      if (hit) return hit;
    }
    const norm = (s: string) => s.normalize("NFKC").replace(/\s+/g, "");
    const names = [...new Set([v?.name, v?.tradeName, r.vendorName].map((s) => norm(s ?? "")).filter(Boolean))];
    const byName = names.length ? (await this.database.query(
      `SELECT id, name FROM parties WHERE status <> 'merged'
          AND regexp_replace(normalize(name, NFKC), '\\s+', '', 'g') = ANY($1::text[]) LIMIT 2`, [names])).rows as Row[] : [];
    if (one(byName)) return one(byName)!;
    if (v?.email) {
      const hit = one((await this.database.query(
        `SELECT DISTINCT p.id, p.name FROM party_contacts c JOIN parties p ON p.id = c.party_id
          WHERE lower(c.email) = $1 AND p.status <> 'merged' LIMIT 2`, [v.email])).rows as Row[]);
      if (hit) return hit;
    }
    const who = r.vendorName || v?.name || r.vendorCode;
    throw new Skip(byName.length > 1
      ? `発注先「${who}」が取引先に複数あって決まりません（取引先のシートの「${PARTY_ID_COLUMN}」に ID を入れてください）`
      : `発注先「${who}」が取引先にありません（取引先を登録するか、取引先のシートの「${PARTY_ID_COLUMN}」に ID を入れてください）`);
  }
}
