/**
 * 清算済みの線（中間清算・最終清算。270）。docs/document-roles.md
 *
 * 文書の役割「清算」（中間・最終）を台帳に反映すると、条件に「この日までは清算済み」の線が引かれる。
 * 線は改訂の全版（series）で 1 本：取り消していない行の最も新しい through_on。
 * 線より前の回・実績は、覚書で金額を決めて片付けたもの。支払文書処理で催促せず「清算済み」に畳み、
 * 後から線より前の日付の実績を入れたら警告する（止めない。後から届く売上報告があるため）。
 *
 * 270 を流していない DB では線は無い（どこも従来どおり）。
 */

import type { ConditionSettlement } from "./settlement.js";
import type { Queryable } from "../core/db.js";
import { dateStr } from "../core/db.js";

export interface SettledLine {
  throughOn: string;
  mode: "interim" | "final";
  documentId: number | null;
  documentNo: string | null;
  /** 清算金の支払（その系列の清算すべて）。この支払に入った回は清算済みに畳む。 */
  paymentIds?: number[];
}

let tableSeen = false;

/** 270 の表があるか。一度あると分かれば聞き直さない（後から流されることはあっても、消えることは無い）。 */
export async function hasSettlementTable(client: Queryable): Promise<boolean> {
  if (tableSeen) return true;
  const r = await client.query("SELECT to_regclass('v3.condition_settlements') IS NOT NULL AS ok");
  tableSeen = Boolean((r.rows[0] as { ok?: boolean } | undefined)?.ok);
  return tableSeen;
}

/**
 * 条件の一覧の行に線を足す（進み具合の札に「<日付>まで清算済み」を出す）。
 * 線は別表にあり、270 の無い DB でも一覧の SQL を落とさないよう、引いた後で足す。
 */
export async function withSettledLines<T extends { settlement?: ConditionSettlement | null }>(
  client: Queryable, rows: T[], idOf: (row: T) => number
): Promise<T[]> {
  if (!rows.length) return rows;
  const lines = await settledLines(client, rows.map(idOf));
  if (!lines.size) return rows;
  for (const row of rows) {
    const line = lines.get(idOf(row));
    if (line && row.settlement) {
      row.settlement.settledThrough = { throughOn: line.throughOn, mode: line.mode, documentNo: line.documentNo };
    }
  }
  return rows;
}

/** 条件ごとの線（改訂の全版から）。線の無い条件は入らない。 */
export async function settledLines(client: Queryable, conditionIds: number[]): Promise<Map<number, SettledLine>> {
  const ids = [...new Set(conditionIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  const out = new Map<number, SettledLine>();
  if (!ids.length || !(await hasSettlementTable(client))) return out;
  const r = await client.query(
    `SELECT c.id, l.through_on, l.mode, l.document_id, l.document_no,
            (SELECT array_agg(s.payment_id) FROM condition_settlements s JOIN conditions x ON x.id = s.condition_id
              WHERE COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id) AND s.canceled_at IS NULL
                AND s.payment_id IS NOT NULL) AS payment_ids
       FROM conditions c
       JOIN LATERAL (
         SELECT s.through_on, s.mode, s.document_id, s.document_no
           FROM condition_settlements s JOIN conditions x ON x.id = s.condition_id
          WHERE COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id) AND s.canceled_at IS NULL
          ORDER BY s.through_on DESC, s.id DESC LIMIT 1) l ON true
      WHERE c.id = ANY($1::bigint[])`, [ids]);
  for (const row of r.rows as any[]) {
    out.set(Number(row.id), {
      throughOn: dateStr(row.through_on) ?? "", mode: row.mode === "final" ? "final" : "interim",
      documentId: row.document_id == null ? null : Number(row.document_id),
      documentNo: row.document_no ? String(row.document_no) : null,
      paymentIds: Array.isArray(row.payment_ids) ? row.payment_ids.map(Number) : []
    });
  }
  return out;
}

/** 「清算後の追加」の印の付いた実績（線より前の日付で後から入れたもの）。清算済みに畳まない。 */
export async function lateEventIds(client: Queryable, eventIds: Array<number | null>): Promise<Set<number>> {
  const ids = [...new Set(eventIds.filter((n): n is number => typeof n === "number" && n > 0))];
  if (!ids.length) return new Set();
  const r = await client.query(
    "SELECT id FROM condition_events WHERE id = ANY($1::bigint[]) AND starts_with(COALESCE(note, ''), $2)", [ids, LATE_MARK]);
  return new Set((r.rows as any[]).map((x) => Number(x.id)));
}

/**
 * 計算書・検収書などを出すときの警告（止めない）。載せる実績が清算済みの線より前で、清算金で片付けた分
 * （支払の無かった実績・清算金の支払に入った実績）なら、二重に請求・支払しないか確かめてもらう。
 * 清算の前から自分の支払が立っていた実績（別に払う分）は言わない。「清算後の追加」の実績は別の言葉で。
 */
export async function settledEventWarnings(client: Queryable, eventIds: number[] | null | undefined): Promise<string[]> {
  const ids = [...new Set((eventIds ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length || !(await hasSettlementTable(client))) return [];
  const events = (await client.query(
    `SELECT e.id, e.condition_id, e.occurred_on, starts_with(COALESCE(e.note, ''), $2) AS late,
            (SELECT a.payment_id FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
              WHERE a.event_id = e.id AND p.status <> 'canceled' ORDER BY p.id DESC LIMIT 1) AS payment_id
       FROM condition_events e WHERE e.id = ANY($1::bigint[])`, [ids, LATE_MARK])).rows as any[];
  const lines = await settledLines(client, events.map((e) => Number(e.condition_id)));
  const behind = new Map<string, { line: SettledLine; days: string[] }>();
  const late: string[] = [];
  for (const e of events) {
    const line = lines.get(Number(e.condition_id));
    const day = dateStr(e.occurred_on);
    if (!line || !behindLine(line, day)) continue;
    if (e.late === true) { late.push(day!); continue; }
    // 清算の前から自分の支払が立っていた実績は「別に払う」分。清算金とは重ならない。
    const paymentId = e.payment_id == null ? null : Number(e.payment_id);
    if (paymentId && !line.paymentIds?.includes(paymentId)) continue;
    const key = `${line.documentNo ?? ""}|${line.throughOn}`;
    const cur = behind.get(key) ?? { line, days: [] };
    cur.days.push(day!);
    behind.set(key, cur);
  }
  const out: string[] = [];
  for (const { line, days } of behind.values()) {
    out.push(`載せる実績 ${days.length} 件（${[...new Set(days)].sort().join("・")}）は ${line.documentNo ?? "清算の覚書"} で ` +
      `${line.throughOn} まで清算済みです（${line.mode === "final" ? "最終清算" : "中間清算"}）。清算金と二重に請求・支払しないか確かめてください`);
  }
  if (late.length) {
    out.push(`清算後の追加の実績 ${late.length} 件（${[...new Set(late)].sort().join("・")}）を載せています。清算金に入っていないことを確かめてから出してください`);
  }
  return out;
}

/** その日付が線の内側（清算済み）か。 */
export const behindLine = (line: SettledLine | undefined | null, day: string | null | undefined): boolean =>
  Boolean(line && day && line.throughOn && day <= line.throughOn);

export const settledLabel = (line: SettledLine): string =>
  `清算済み（${line.documentNo ?? "清算の覚書"}・${line.throughOn}まで）`;

/** 線より前の日付の実績を入れたときの警告。 */
export const lateEventWarning = (line: SettledLine, day: string): string =>
  `${line.throughOn} までは ${line.documentNo ?? "清算の覚書"} で清算済みです（${line.mode === "final" ? "最終清算" : "中間清算"}）。` +
  `${day} の実績は清算後の追加として記録しました。清算金に含まれていないか確かめてください`;

/** 線より前の日付の実績の備考に付ける印。 */
export const LATE_MARK = "［清算後の追加］";

/**
 * 支払文書処理の回を畳む。線より前（締め日、無ければ実績日）で、まだ支払の立っていない回は
 * 「清算済み」にして催促しない。支払の立った回はそのまま（未払でも清算金に含めず別に払うため）。
 * ただし清算金の支払に入った回（支払の無かった実績・調整）は清算済み。
 * 「清算後の追加」の印の付いた実績（late）は畳まない（清算金に入っていない追加かもしれないので、人が片付ける）。
 */
export function foldSettled<T extends {
  conditionId: number; closingOn: string | null; eventOn: string | null; step: string; state: string; lateDays: number;
  paymentId?: number | null; eventId?: number | null; settledBy?: SettledLine | null;
}>(rows: T[], lines: Map<number, SettledLine>, late: Set<number> = new Set()): T[] {
  if (!lines.size) return rows;
  return rows.map((r) => {
    const line = lines.get(r.conditionId);
    const bySettlement = Boolean(r.paymentId && line?.paymentIds?.includes(r.paymentId));
    if (!line || r.step === "done" || (r.paymentId && !bySettlement) || (r.eventId && late.has(r.eventId))
        || !behindLine(line, r.closingOn ?? r.eventOn)) return r;
    return { ...r, step: "done", state: settledLabel(line), lateDays: 0, settledBy: line };
  });
}
