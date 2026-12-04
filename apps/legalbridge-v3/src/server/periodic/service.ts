import { type Queryable, int, str } from "../core/db.js";
import { DomainError, translate } from "../core/errors.js";
import { recordAudit } from "../core/audit.js";
import { settlementDocFor } from "../documents/settlement-docs.js";
import { renderItemName } from "./item-name.js";

/**
 * 定期払い（月次）の画面（取引管理 › 定期払い。2026-12-04）。
 *
 * 毎月決まった額を払う業務委託（定期払いの回を持つ条件）を、相手先 × 契約（条件）× 月 のマス目で一覧する。
 * 条件ごとに検収書・通知書を作っていくと、同じ相手先に定期払いが何本もあるとき、どの月のどの条件が済んだのかが
 * 見えにくかった。ここでは相手先ごとに条件を並べ、月の列で 予定 → 実績 → 決済文書 → 支払 の進み具合を見る。
 *
 * 回・実績は条件の版をまたいで読む（改訂すると、実績の付いた回は旧版に残る）。条件の名前・契約形式はいまの版。
 * 月の締め（実績 → 文書 → 支払）は「まとめて締める」の道（/closing/run、相手先ごとに 1 通）をそのまま使う。
 * 紙の品目名の型と行の並びは、条件の系列ごとに periodic_line_settings に持つ（242）。
 */

export interface PeriodicCell {
  scheduleId: number; month: string; seq: number | null; label: string | null;
  plannedAmount: number | null; serviceFrom: string | null; serviceTo: string | null; dueOn: string | null;
  eventId: number | null; eventAmount: number | null; deliverable: string | null;
  documentId: number | null; documentNo: string | null; documentStatus: string | null;
  paymentId: number | null; paymentNo: string | null; paymentStatus: string | null; paidOn: string | null;
  skipped: boolean;
  /** この回の紙に出る品目名（実績に書いた名前。無ければ型から組んだ名前）。 */
  itemName: string;
}
export interface PeriodicLine {
  conditionId: number; seriesId: number; conditionNo: string | null; name: string;
  contractForm: string | null; timeSettlement: boolean; currency: string;
  termStart: string | null; termEnd: string | null; flatAmount: number | null;
  templateKey: string; documentLabel: string;
  itemTemplate: string | null; sortOrder: number | null;
  order: { id: number; orderNo: string } | null;
  cells: PeriodicCell[];
}
export interface PeriodicParty {
  party: { id: number; name: string } | null;
  lines: PeriodicLine[];
}
export interface PeriodicBoard { months: string[]; parties: PeriodicParty[]; today: string }

type Row = Record<string, any>;
const dateOnly = (v: unknown): string | null => {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
};

export class PeriodicService {
  constructor(private readonly database: Queryable) {}

  async board(scope: { partyId?: number | null; q?: string | null } = {}): Promise<PeriodicBoard> {
    try {
      const like = scope.q && scope.q.trim() ? `%${scope.q.trim()}%` : null;
      // いま生きている版の条件のうち、定期払いの回を（どの版にでも）持つもの。
      const conds = await this.database.query(
        `SELECT c.id, COALESCE(c.series_id, c.id) AS series_id, c.condition_no, c.name, c.kind, c.contract_form,
                COALESCE(c.time_settlement, false) AS time_settlement, c.currency, c.term_start, c.term_end, c.flat_amount,
                p.id AS party_id, p.name AS party_name,
                pls.item_template, pls.sort_order,
                (SELECT o.id FROM order_lines ol JOIN orders o ON o.id = ol.order_id JOIN conditions y ON y.id = ol.condition_id
                  WHERE COALESCE(y.series_id, y.id) = COALESCE(c.series_id, c.id) AND o.state <> 'void' ORDER BY o.id DESC LIMIT 1) AS order_id,
                (SELECT o.order_no FROM order_lines ol JOIN orders o ON o.id = ol.order_id JOIN conditions y ON y.id = ol.condition_id
                  WHERE COALESCE(y.series_id, y.id) = COALESCE(c.series_id, c.id) AND o.state <> 'void' ORDER BY o.id DESC LIMIT 1) AS order_no
           FROM conditions c
           LEFT JOIN v_party_resolved pr ON pr.party_id = c.counterparty_id
           LEFT JOIN parties p ON p.id = COALESCE(pr.resolved_id, c.counterparty_id)
           LEFT JOIN periodic_line_settings pls ON pls.series_id = COALESCE(c.series_id, c.id)
          WHERE c.status IN ('active', 'scheduled') AND c.kind = 'service'
            AND EXISTS (SELECT 1 FROM condition_schedules s JOIN conditions x ON x.id = s.condition_id
                         WHERE COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id) AND x.status <> 'void'
                           AND (s.trigger_kind = 'periodic' OR c.pricing_model = 'subscription'))
            AND ($1::bigint IS NULL OR p.id = (SELECT resolved_id FROM v_party_resolved WHERE party_id = $1))
            AND ($2::text IS NULL OR c.name ILIKE $2 OR COALESCE(c.condition_no, '') ILIKE $2 OR COALESCE(p.name, '') ILIKE $2)
          ORDER BY p.name NULLS LAST, pls.sort_order NULLS LAST, c.id
          LIMIT 500`, [scope.partyId ?? null, like]);
      const list = conds.rows as Row[];
      if (!list.length) return { months: [], parties: [], today: today() };
      const seriesIds = [...new Set(list.map((c) => Number(c.series_id)))];
      const cells = await this.database.query(
        `SELECT COALESCE(x.series_id, x.id) AS series_id, s.id AS schedule_id, s.seq, s.label, s.planned_amount,
                s.service_from, s.service_to, s.due_on,
                to_char(COALESCE(s.service_from, s.due_on), 'YYYY-MM') AS month,
                e.id AS event_id, e.amount AS event_amount, e.deliverable,
                d.id AS document_id, d.document_no, d.status AS document_status,
                y.id AS payment_id, y.payment_no, y.status AS payment_status, y.paid_on,
                EXISTS (SELECT 1 FROM royalty_round_skips k WHERE k.schedule_id = s.id) AS skipped
           FROM condition_schedules s
           JOIN conditions x ON x.id = s.condition_id AND x.status <> 'void'
           LEFT JOIN LATERAL (
             SELECT ev.id, ev.amount, ev.deliverable, ev.document_id FROM condition_events ev
              WHERE ev.schedule_id = s.id AND ev.status = 'active' ORDER BY ev.id LIMIT 1
           ) e ON true
           LEFT JOIN documents d ON d.id = e.document_id AND d.status <> 'void'
           LEFT JOIN LATERAL (
             SELECT py.id, py.payment_no, py.status, py.paid_on FROM payment_allocations a
               JOIN payments py ON py.id = a.payment_id
              WHERE a.event_id = e.id AND py.status <> 'canceled' ORDER BY py.id DESC LIMIT 1
           ) y ON true
          WHERE COALESCE(x.series_id, x.id) = ANY($1::bigint[])
          ORDER BY COALESCE(s.service_from, s.due_on) NULLS LAST, s.id`, [seriesIds]);
      const bySeries = new Map<number, Row[]>();
      for (const r of cells.rows as Row[]) {
        const k = Number(r.series_id);
        bySeries.set(k, [...(bySeries.get(k) ?? []), r]);
      }
      const months = new Set<string>();
      const parties = new Map<string, PeriodicParty>();
      for (const c of list) {
        const seriesId = Number(c.series_id);
        const doc = settlementDocFor({ kind: c.kind, contractForm: c.contract_form, timeSettlement: c.time_settlement === true });
        const name = String(c.name ?? "");
        const line: PeriodicLine = {
          conditionId: Number(c.id), seriesId, conditionNo: str(c.condition_no), name,
          contractForm: str(c.contract_form), timeSettlement: c.time_settlement === true, currency: String(c.currency ?? "JPY"),
          termStart: dateOnly(c.term_start), termEnd: dateOnly(c.term_end), flatAmount: int(c.flat_amount),
          templateKey: doc.templateKey, documentLabel: doc.label,
          itemTemplate: str(c.item_template), sortOrder: c.sort_order === null || c.sort_order === undefined ? null : Number(c.sort_order),
          order: c.order_id ? { id: Number(c.order_id), orderNo: String(c.order_no ?? "") } : null,
          cells: (bySeries.get(seriesId) ?? []).map((s) => {
            const month = String(s.month ?? "");
            if (month) months.add(month);
            const from = dateOnly(s.service_from), to = dateOnly(s.service_to), dueOn = dateOnly(s.due_on);
            return {
              scheduleId: Number(s.schedule_id), month, seq: s.seq === null ? null : Number(s.seq), label: str(s.label),
              plannedAmount: int(s.planned_amount), serviceFrom: from, serviceTo: to, dueOn,
              eventId: int(s.event_id), eventAmount: int(s.event_amount), deliverable: str(s.deliverable),
              documentId: int(s.document_id), documentNo: str(s.document_no), documentStatus: str(s.document_status),
              paymentId: int(s.payment_id), paymentNo: str(s.payment_no), paymentStatus: str(s.payment_status), paidOn: dateOnly(s.paid_on),
              skipped: s.skipped === true,
              itemName: str(s.deliverable) ?? renderItemName(str(c.item_template), { name, from, to, dueOn })
            };
          })
        };
        const key = c.party_id ? `p${c.party_id}` : `c${c.id}`;
        const group = parties.get(key) ?? { party: c.party_id ? { id: Number(c.party_id), name: String(c.party_name ?? "") } : null, lines: [] };
        group.lines.push(line);
        parties.set(key, group);
      }
      return { months: [...months].sort(), parties: [...parties.values()], today: today() };
    } catch (error) { throw translate(error); }
  }

  /** 紙に出す品目名の型と行の並びを、条件の系列に持たせる（空の型は名前のまま）。 */
  async saveSetting(conditionId: number, input: { itemTemplate?: string | null; sortOrder?: number | null }, actor: string) {
    try {
      const c = (await this.database.query("SELECT COALESCE(series_id, id) AS series_id FROM conditions WHERE id = $1", [conditionId])).rows[0] as Row | undefined;
      if (!c) throw new DomainError("NOT_FOUND", `条件 ${conditionId} が見つかりません`);
      const seriesId = Number(c.series_id);
      await this.database.query(
        `INSERT INTO periodic_line_settings (series_id, item_template, sort_order, updated_at, updated_by)
         VALUES ($1, $2, $3, now(), $4)
         ON CONFLICT (series_id) DO UPDATE SET
           item_template = CASE WHEN $5::boolean THEN EXCLUDED.item_template ELSE periodic_line_settings.item_template END,
           sort_order    = CASE WHEN $6::boolean THEN EXCLUDED.sort_order ELSE periodic_line_settings.sort_order END,
           updated_at = now(), updated_by = EXCLUDED.updated_by`,
        [seriesId, str(input.itemTemplate), input.sortOrder ?? null, actor,
         input.itemTemplate !== undefined, input.sortOrder !== undefined]);
      await recordAudit(this.database, { actor, action: "periodic.setting", targetType: "condition", targetId: conditionId,
        detail: { seriesId, ...input } });
      return { seriesId };
    } catch (error) { throw translate(error); }
  }

  /** 締める回の品目名（型から組む）。実績を立てるとき（closing/close-service.ts）に使う。型が無い回は返さない。 */
  async itemNamesFor(scheduleIds: number[]): Promise<Map<number, string>> {
    const out = new Map<number, string>();
    if (!scheduleIds.length) return out;
    try {
      const r = await this.database.query(
        `SELECT s.id, s.service_from, s.service_to, s.due_on, cur.name, pls.item_template
           FROM condition_schedules s
           JOIN conditions x ON x.id = s.condition_id
           JOIN periodic_line_settings pls ON pls.series_id = COALESCE(x.series_id, x.id)
           JOIN LATERAL (
             SELECT y.name FROM conditions y
              WHERE COALESCE(y.series_id, y.id) = COALESCE(x.series_id, x.id) AND y.status IN ('active', 'scheduled', 'superseded')
              ORDER BY (y.status = 'active') DESC, y.id DESC LIMIT 1
           ) cur ON true
          WHERE s.id = ANY($1::bigint[]) AND COALESCE(btrim(pls.item_template), '') <> ''`, [scheduleIds]);
      for (const row of r.rows as Row[]) {
        out.set(Number(row.id), renderItemName(str(row.item_template), {
          name: String(row.name ?? ""), from: dateOnly(row.service_from), to: dateOnly(row.service_to), dueOn: dateOnly(row.due_on) }));
      }
    } catch { /* 表が無い環境（242 の前）でも締められるように、型なしで続ける */ }
    return out;
  }
}

function today(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
