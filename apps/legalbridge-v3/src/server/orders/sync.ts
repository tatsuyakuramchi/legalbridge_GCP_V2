/**
 * 発注台帳・条件明細・発注書（訂正版）の値をそろえる（2026-12-24。docs/v3-outsourcing-orders.md 末尾）。
 *
 * 同じ事項（単価・数量・納期・契約形態・権利の帰属・仕様）を 3 か所から直せる。どこで直しても、DB の 3 か所が同じ値になるようにする。
 *
 *   発注台帳で直す    → 台帳の欄（order_fields）と、条件明細（conditions）            … ledgerToCondition
 *   条件明細で直す    → 条件明細と、台帳の欄（上書きを外して条件の値に戻す）           … conditionToLedger
 *   発注書の訂正版    → 台帳の欄・条件明細と、その版の写し（order_snapshot）           … correctionToLedger
 *
 * 条件明細に書けないもの（実績・支払のある条件の金額、予定の回のある条件の納期・回数、日付でない納期）は
 * 書かずに理由を返す（画面に出す）。台帳の欄には残るので、紙と台帳は合う。
 */
import type { Queryable } from "../core/db.js";
import { recordAudit } from "../core/audit.js";
import { toMajor } from "../documents/context-repository.js";
import { LINE_FIELDS, ORDER_FIELDS, lineText, type LineKey, type OrderSnapshot } from "./ledger.js";

type Row = Record<string, any>;
const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v).trim());
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);
const numOrNull = (v: unknown): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const dayOf = (v: unknown): string | null => {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) return new Date(v.getTime() - v.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  return String(v).slice(0, 10);
};

export interface SyncNote { conditionId: number; label: string; reason: string }
export interface SyncResult {
  applied: Array<{ conditionId: number; column: string; from: unknown; to: unknown }>;
  skipped: SyncNote[];
}
export const emptySync = (): SyncResult => ({ applied: [], skipped: [] });
const labelOf = (key: string) => LINE_FIELDS.find((f) => f.key === key)?.label ?? key;

/** 表示の単位（1,200 ユーロ）→ 最小通貨単位（120000 セント）の倍率。円などは 1。 */
export const minorFactor = (currency: string): number => Math.round(100 / (toMajor(100, currency) ?? 100));

async function guarded<T>(client: Queryable, run: () => Promise<T>): Promise<T | "failed"> {
  await client.query("SAVEPOINT ledger_sync");
  try {
    const out = await run();
    await client.query("RELEASE SAVEPOINT ledger_sync");
    return out;
  } catch {
    await client.query("ROLLBACK TO SAVEPOINT ledger_sync");
    return "failed";
  }
}

/** 条件明細の、台帳の欄と対になる列。 */
const SYNC_COLUMNS = ["unit_amount", "flat_amount", "quantity", "unit_label", "delivery_due", "term_start", "term_end",
                      "contract_form", "deliverable_ownership", "spec"] as const;
type SyncColumn = typeof SYNC_COLUMNS[number];
export type ConditionColumns = Record<SyncColumn, string | null>;

/** 条件明細の列が変わると、台帳のどの欄の値が変わるか。 */
const KEYS_OF_COLUMN: Record<SyncColumn, LineKey[]> = {
  unit_amount: ["price"], flat_amount: ["price"], quantity: ["price", "qty"], unit_label: ["qty"],
  delivery_due: ["due"], term_start: ["due"], term_end: ["due"],
  contract_form: ["form"], deliverable_ownership: ["rights"], spec: ["spec"]
};

/** 条件明細の対になる列を読む（直す前に控えておき、直したあと conditionToLedger に渡す）。 */
export async function conditionColumns(db: Queryable, conditionId: number): Promise<ConditionColumns | null> {
  const r = await db.query(
    `SELECT unit_amount, flat_amount, quantity, unit_label, delivery_due, term_start, term_end,
            contract_form, deliverable_ownership, spec FROM conditions WHERE id = $1`, [conditionId]);
  const row = r.rows[0] as Row | undefined;
  if (!row) return null;
  const out = {} as ConditionColumns;
  for (const c of SYNC_COLUMNS) {
    out[c] = c === "delivery_due" || c === "term_start" || c === "term_end" ? dayOf(row[c])
      : c === "unit_amount" || c === "flat_amount" || c === "quantity" ? (numOrNull(row[c]) === null ? null : String(Number(row[c])))
      : str(row[c]) || null;
  }
  return out;
}

/**
 * 条件明細を直したあと：その条件を明細に持つ台帳で、変わった列にあたる欄の上書き（値あり）を外す。
 * 外すと台帳は条件の値をそのまま出す（値の無い「値あり」は条件の値に戻したもの。ledger.ts の overlayLines）。
 * 未定の欄・空のまま出す欄は触らない。発行済みの台帳では、次の版の差分（変更）として出る。
 */
export async function conditionToLedger(db: Queryable, input: {
  before: ConditionColumns | null; afterId: number; actor: string;
}): Promise<{ orders: Array<{ orderId: number; keys: string[] }> }> {
  const after = await conditionColumns(db, input.afterId);
  if (!input.before || !after) return { orders: [] };
  const keys = new Set<string>();
  for (const c of SYNC_COLUMNS) if (input.before[c] !== after[c]) for (const k of KEYS_OF_COLUMN[c]) keys.add(k);
  return resetLedgerOverrides(db, input.afterId, [...keys], input.actor);
}

/**
 * 予定の回（定期払いの回の額・回数）を条件明細で直したあと：台帳の単価・数量の上書きを外す
 * （定期払いの明細は、回の額と回数から 1 回あたり × 回数 を組む）。
 */
export const schedulesToLedger = (db: Queryable, conditionId: number, actor: string) =>
  resetLedgerOverrides(db, conditionId, ["price", "qty"], actor);

async function resetLedgerOverrides(db: Queryable, conditionId: number, keys: string[], actor: string):
  Promise<{ orders: Array<{ orderId: number; keys: string[] }> }> {
  if (!keys.length) return { orders: [] };
  const input = { afterId: conditionId, actor };
  const r = await db.query(
    `UPDATE order_fields f SET value = NULL, updated_at = now(), updated_by = $3
       FROM orders o
      WHERE o.id = f.order_id AND o.state <> 'void' AND f.state = 'set' AND f.value IS NOT NULL
        AND f.field_key = ANY($2::text[])
        AND f.condition_id IN (SELECT x.id FROM conditions x
                                WHERE COALESCE(x.series_id, x.id) = (SELECT COALESCE(c.series_id, c.id) FROM conditions c WHERE c.id = $1))
      RETURNING f.order_id, f.field_key`, [input.afterId, keys, input.actor]);
  const byOrder = new Map<number, string[]>();
  for (const x of r.rows as Row[]) byOrder.set(Number(x.order_id), [...(byOrder.get(Number(x.order_id)) ?? []), String(x.field_key)]);
  const orders = [...byOrder].map(([orderId, ks]) => ({ orderId, keys: ks }));
  for (const o of orders) {
    await db.query("UPDATE orders SET updated_at = now() WHERE id = $1", [o.orderId]);
    await recordAudit(db, { actor: input.actor, action: "order.field_reset", targetType: "order", targetId: o.orderId,
      detail: { conditionId: input.afterId, keys: o.keys, reason: "条件明細で直した値に合わせて、台帳の上書きを外した" } });
  }
  return { orders };
}

/**
 * 台帳の明細の欄に入れた値を、条件明細にも書く。取引の中で呼ぶ（書けない決まりに当たったら、その列だけ戻す）。
 *   単価 … 単価（単価の無い定額の条件は 定額 = 単価 × 数量）。定期払いの回が立っている条件は、実績の無い回の予定額と 1 回あたりの額
 *   数量 … 数量・単位（定額は 単価 × 数量 に直す）。定期払いの回数は条件明細の予定の回で直す
 *   納期 … 日付なら納期。日付でない書き方（「2027年1月〜3月」）は台帳だけが持つ
 *   契約形態・権利の帰属・仕様 … そのまま
 */
export async function ledgerToCondition(client: Queryable, input: {
  conditionId: number; key: string; value: unknown; actor: string; why: string;
}): Promise<SyncResult> {
  const out = emptySync();
  const key = input.key as LineKey;
  if (!["price", "qty", "due", "form", "rights", "spec"].includes(key)) return out;
  const label = labelOf(key);
  const skip = (reason: string) => { out.skipped.push({ conditionId: input.conditionId, label, reason }); return out; };
  const c = (await client.query(
    `SELECT c.id, c.kind, c.status, COALESCE(c.currency, 'JPY') AS currency, c.unit_amount, c.flat_amount, c.quantity, c.unit_label,
            c.delivery_due, c.contract_form, c.deliverable_ownership, c.spec,
            EXISTS (SELECT 1 FROM condition_events e JOIN conditions x ON x.id = e.condition_id
                     WHERE COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id) AND e.status = 'active') AS has_events,
            EXISTS (SELECT 1 FROM payment_allocations al JOIN payments p ON p.id = al.payment_id
                      JOIN conditions x ON x.id = al.condition_id
                     WHERE COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id) AND p.status <> 'canceled') AS has_payments,
            (SELECT count(*) FROM condition_schedules s JOIN conditions x ON x.id = s.condition_id
              WHERE COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id) AND x.status <> 'void' AND s.trigger_kind = 'periodic')::int AS periodic,
            (SELECT count(*) FROM condition_schedules s JOIN conditions x ON x.id = s.condition_id
              WHERE COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id) AND x.status <> 'void'
                AND s.trigger_kind IS DISTINCT FROM 'periodic')::int AS other_rounds
       FROM conditions c WHERE c.id = $1 FOR UPDATE OF c`, [input.conditionId])).rows[0] as Row | undefined;
  if (!c) return out;
  if (!["active", "draft"].includes(String(c.status))) return skip("有効でない条件明細には書いていません");
  const factor = minorFactor(String(c.currency));
  const settled = Boolean(c.has_events) || Boolean(c.has_payments);
  const sets: Array<[string, unknown, unknown]> = [];   // [列, いまの値, 入れる値]
  const unit = numOrNull(c.unit_amount), flat = numOrNull(c.flat_amount);
  const qtyNow = numOrNull(c.quantity);

  if (key === "price") {
    const p = numOrNull(input.value);
    if (p === null) return out;
    const minor = Math.round(p * factor);
    if (Number(c.periodic) > 0) {
      // 定期払い：台帳の単価は 1 回あたりの額。実績の無い回の予定額を直す。
      const r = await guarded(client, () => client.query(
        `UPDATE condition_schedules s SET planned_amount = $2
           FROM conditions x, conditions c
          WHERE c.id = $1 AND COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id) AND x.status <> 'void'
            AND s.condition_id = x.id AND s.trigger_kind = 'periodic' AND s.planned_amount IS DISTINCT FROM $2
            AND NOT EXISTS (SELECT 1 FROM condition_events e WHERE e.schedule_id = s.id AND e.status = 'active')
          RETURNING s.id`, [input.conditionId, minor]));
      if (r === "failed") return skip("条件明細の決まりに合わないので、予定の回の額は直していません");
      if (r.rows.length) {
        out.applied.push({ conditionId: input.conditionId, column: "planned_amount", from: null, to: minor });
        await recordAudit(client, { actor: input.actor, action: "condition.schedule_field", targetType: "condition", targetId: input.conditionId,
          detail: { field: "planned_amount", to: minor, scheduleIds: (r.rows as Row[]).map((x) => Number(x.id)), reason: input.why } });
      }
      if (settled) {
        if ((unit ?? flat) !== minor) out.skipped.push({ conditionId: input.conditionId, label,
          reason: "実績・支払のある回の額と条件明細の 1 回あたりの額は直していません（条件明細で改訂してください）" });
        return out;
      }
      // 条件明細は 1 回あたりの額を持つ（単価、または定額。両方あれば両方）。
      const wantFlat = Math.round(minor * (qtyNow ?? 1));
      if (unit !== null && unit > 0 && unit !== minor) sets.push(["unit_amount", unit, minor]);
      if (flat !== null && flat !== wantFlat) sets.push(["flat_amount", flat, wantFlat]);
    } else {
      if (Number(c.other_rounds) > 0) return skip("予定の回がある条件の金額は、条件明細の予定の回で直してください");
      const q = qtyNow ?? 1;
      const wantFlat = Math.round(minor * q);
      const changes = unit !== null && unit > 0
        ? [["unit_amount", unit, minor], ...(flat !== null ? [["flat_amount", flat, wantFlat]] : [])]
        : [["flat_amount", flat, wantFlat]];
      const real = changes.filter(([, from, to]) => from !== to) as Array<[string, unknown, unknown]>;
      if (real.length && settled) return skip("実績・支払がある条件の金額は、条件明細で改訂してください");
      sets.push(...real);
    }
  } else if (key === "qty") {
    const v = (input.value && typeof input.value === "object" ? input.value : { quantity: input.value }) as Row;
    const n = numOrNull(v.quantity);
    const unitLabel = str(v.unit);
    if (unitLabel && unitLabel !== str(c.unit_label) && Number(c.periodic) === 0) sets.push(["unit_label", str(c.unit_label) || null, unitLabel]);
    if (n !== null) {
      if (Number(c.periodic) > 0) {
        if (n !== Number(c.periodic)) out.skipped.push({ conditionId: input.conditionId, label,
          reason: `定期払いの回数（いま ${c.periodic} 回）は、条件明細の予定の回で直してください` });
      } else if (Number(c.other_rounds) > 0) {
        if (n !== (qtyNow ?? 1)) out.skipped.push({ conditionId: input.conditionId, label, reason: "予定の回がある条件の数量は、条件明細で直してください" });
      } else if (n !== (qtyNow ?? 1)) {
        if (settled) out.skipped.push({ conditionId: input.conditionId, label, reason: "実績・支払がある条件の数量は、条件明細で改訂してください" });
        else {
          sets.push(["quantity", qtyNow, n]);
          // 定額は 単価 × 数量 に直す（単価は変えない）。
          const per = unit !== null && unit > 0 ? unit : flat !== null ? flat / (qtyNow ?? 1) : null;
          if (flat !== null && per !== null && Math.round(per * n) !== flat) sets.push(["flat_amount", flat, Math.round(per * n)]);
        }
      }
    }
  } else if (key === "due") {
    const text = str(input.value);
    if (!isDate(text)) return out;   // 日付でない書き方は台帳だけが持つ
    if (dayOf(c.delivery_due) === text) return out;
    if (Number(c.periodic) + Number(c.other_rounds) > 0) return skip("予定の回がある条件の納期は、条件明細の予定の回で直してください");
    sets.push(["delivery_due", dayOf(c.delivery_due), text]);
  } else if (key === "rights") {
    const text = str(input.value);
    const code = text === "発注者" || text === "orderer" ? "orderer" : text === "受注者" || text === "contractor" ? "contractor" : null;
    if (code && code !== str(c.deliverable_ownership)) sets.push(["deliverable_ownership", str(c.deliverable_ownership) || null, code]);
  } else if (key === "form") {
    const text = str(input.value);
    if (text && text !== str(c.contract_form)) sets.push(["contract_form", str(c.contract_form) || null, text]);
  } else if (key === "spec") {
    const text = str(input.value);
    if (text && text !== str(c.spec)) sets.push(["spec", str(c.spec) || null, text]);
  }

  for (const [column, from, to] of sets) {
    const cast = column === "delivery_due" ? "::date" : "";
    const r = await guarded(client, () => client.query(
      `UPDATE conditions SET ${column} = $2${cast}, updated_at = now() WHERE id = $1 RETURNING id`, [input.conditionId, to]));
    if (r === "failed") {
      out.skipped.push({ conditionId: input.conditionId, label, reason: "条件明細の決まり（期間の前後など）に合わないので、条件明細には書いていません" });
      continue;
    }
    out.applied.push({ conditionId: input.conditionId, column, from, to });
    await recordAudit(client, { actor: input.actor, action: "condition.field", targetType: "condition", targetId: input.conditionId,
      detail: { field: column, from, to, reason: input.why } });
  }
  return out;
}

/** 紙の契約形態（英文のひな形は英語）を、台帳の語（請負・準委任）にする。 */
const formJa = (text: string): string =>
  /quasi|mandate|service/i.test(text) ? "準委任" : /work/i.test(text) ? "請負" : text;

export interface CorrectionChange { conditionId: number | null; key: string; label: string; from: string; to: string }

/**
 * 訂正版で直したところ（純粋関数）。元の版の手入力と訂正版の手入力を比べる。
 *   明細 … 同じ条件の行どうしで、台帳の欄（契約形態 〜 仕様）の値が違うもの。未定のままの欄は見ない
 *   発注全体 … 台帳の欄（文字の値）で違うもの。発注日・本件業務の特約・通知先の表は見ない（文書のフォームが持たない）
 */
export function correctionChanges(oldManual: Row, newManual: Row): Array<CorrectionChange & { value: unknown; blank: boolean }> {
  const out: Array<CorrectionChange & { value: unknown; blank: boolean }> = [];
  const oldRows = Array.isArray(oldManual.items) ? oldManual.items as Row[] : [];
  const newRows = Array.isArray(newManual.items) ? newManual.items as Row[] : [];
  for (const row of newRows) {
    const conditionId = Number(row?.condition_id);
    if (!conditionId) continue;
    const was = oldRows.find((r) => Number(r?.condition_id) === conditionId);
    if (!was) continue;
    for (const def of LINE_FIELDS) {
      if (row.open?.[def.key] || was.open?.[def.key]) continue;
      let to = lineText(row, def.key), from = lineText(was, def.key);
      if (def.key === "form") { to = formJa(to); from = formJa(from); }
      if (def.key === "price" && numOrNull(to) !== null && numOrNull(from) !== null && Number(to) === Number(from)) continue;
      if (to === from) continue;
      // 空にしたもの：任意の欄は「空のまま出す」。空にできない欄・未定にできる欄は台帳を変えない。
      if (!to) { if (def.cls === "optional") out.push({ conditionId, key: def.key, label: def.label, from, to, value: null, blank: true }); continue; }
      const value = def.key === "price" ? numOrNull(row.unit_price)
        : def.key === "qty" ? { quantity: numOrNull(row.quantity), ...(str(row.unit) ? { unit: str(row.unit) } : {}) }
        : to;
      if (value === null) continue;
      out.push({ conditionId, key: def.key, label: def.label, from, to, value, blank: false });
    }
  }
  const openKeys = new Set((Array.isArray(newManual._orderOpen) ? newManual._orderOpen as Row[] : []).map((o) => str(o?.key)));
  for (const def of ORDER_FIELDS) {
    if (def.key === "ORDER_DATE" || def.key === "SPECIAL_TERMS" || def.input === "contacts" || openKeys.has(def.key)) continue;
    const a = oldManual[def.key], b = newManual[def.key];
    if ((a !== undefined && a !== null && typeof a !== "string") || (b !== undefined && b !== null && typeof b !== "string")) continue;
    const from = str(a), to = str(b);
    if (from === to) continue;
    if (!to && def.cls !== "optional") continue;
    out.push({ conditionId: null, key: def.key, label: def.label, from, to, value: to || null, blank: !to });
  }
  return out;
}

/** 写しに、訂正版で直した値を当てる（純粋関数）。 */
export function patchSnapshot(snapshot: OrderSnapshot | null, changes: ReturnType<typeof correctionChanges>): OrderSnapshot | null {
  if (!snapshot) return snapshot;
  const next: OrderSnapshot = { ...snapshot, lines: snapshot.lines.map((l) => ({ ...l, fields: { ...l.fields } })), order: { ...snapshot.order } };
  for (const ch of changes) {
    if (ch.conditionId === null) {
      if (ch.blank) delete next.order[ch.key]; else next.order[ch.key] = ch.to;
      continue;
    }
    const line = next.lines.find((l) => Number(l.conditionId) === ch.conditionId);
    if (!line) continue;
    if (ch.blank) delete line.fields[ch.key as LineKey];
    else line.fields[ch.key as LineKey] = { state: "set", text: ch.to };
  }
  return next;
}

/**
 * 台帳から出した発注書の訂正版を決定したとき：直したところを台帳の欄と条件明細に書き、訂正版の写しにも当てる。
 * 取引の中で呼ぶ。訂正版はすでに台帳の版（order_id・写し）を引き継いでいること。
 */
export async function correctionToLedger(client: Queryable, input: {
  orderId: number; oldDocumentId: number; newDocumentId: number; newDocumentNo: string; actor: string;
}): Promise<{ changes: CorrectionChange[]; skipped: SyncNote[] }> {
  const docs = await client.query(
    "SELECT id, manual_inputs, order_snapshot FROM documents WHERE id = ANY($1::bigint[])", [[input.oldDocumentId, input.newDocumentId]]);
  const oldDoc = (docs.rows as Row[]).find((d) => Number(d.id) === input.oldDocumentId);
  const newDoc = (docs.rows as Row[]).find((d) => Number(d.id) === input.newDocumentId);
  if (!oldDoc || !newDoc) return { changes: [], skipped: [] };
  const oldManual = (oldDoc.manual_inputs ?? {}) as Row, newManual = (newDoc.manual_inputs ?? {}) as Row;
  const lineIds = new Set(((await client.query("SELECT condition_id FROM order_lines WHERE order_id = $1", [input.orderId])).rows as Row[])
    .map((x) => Number(x.condition_id)));
  const changes = correctionChanges(oldManual, newManual).filter((ch) => ch.conditionId === null || lineIds.has(ch.conditionId));
  const why = `発注書の訂正版 ${input.newDocumentNo} で直した値を反映`;
  const skipped: SyncNote[] = [];
  for (const ch of changes) {
    await client.query(
      `INSERT INTO order_fields (order_id, condition_id, field_key, state, value, source, updated_at, updated_by)
       VALUES ($1, $2, $3, $4, $5::jsonb, 'manual', now(), $6)
       ON CONFLICT (order_id, (COALESCE(condition_id, 0)), field_key) DO UPDATE SET
         state = EXCLUDED.state, value = EXCLUDED.value, source = 'manual', reason = NULL, due_on = NULL,
         updated_at = now(), updated_by = EXCLUDED.updated_by`,
      [input.orderId, ch.conditionId, ch.key, ch.blank ? "blank" : "set", ch.blank ? null : JSON.stringify(ch.value), input.actor]);
    if (ch.conditionId !== null && !ch.blank) {
      const r = await ledgerToCondition(client, { conditionId: ch.conditionId, key: ch.key, value: ch.value, actor: input.actor, why });
      skipped.push(...r.skipped);
    }
  }
  // 件名（台帳の名前）。
  const title = str(newManual.PROJECT_TITLE);
  const titled = Boolean(title) && title !== str(oldManual.PROJECT_TITLE);
  if (titled) await client.query("UPDATE orders SET title = $2 WHERE id = $1", [input.orderId, title]);
  if (changes.length || titled) {
    await client.query("UPDATE documents SET order_snapshot = $2::jsonb WHERE id = $1",
      [input.newDocumentId, JSON.stringify(patchSnapshot((newDoc.order_snapshot ?? null) as OrderSnapshot | null, changes))]);
    await client.query("UPDATE orders SET updated_at = now() WHERE id = $1", [input.orderId]);
    await recordAudit(client, { actor: input.actor, action: "order.correction", targetType: "order", targetId: input.orderId,
      detail: { documentId: input.newDocumentId, documentNo: input.newDocumentNo, ...(titled ? { title } : {}),
                changes: changes.map((ch) => ({ conditionId: ch.conditionId, key: ch.key, from: ch.from, to: ch.to })) } });
  }
  return { changes: changes.map(({ conditionId, key, label, from, to }) => ({ conditionId, key, label, from, to })), skipped };
}
