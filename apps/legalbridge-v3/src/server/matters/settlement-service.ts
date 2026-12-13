import { inTransaction, type Queryable, type Transactable } from "../core/db.js";
import { translate } from "../core/errors.js";
import { recordAudit } from "../core/audit.js";
import { SETTLEMENT_COLUMNS, SETTLEMENT_LATERAL_SQL, settlementOf } from "../conditions/settlement.js";

/**
 * 案件の完了を台帳から導く（docs/v3-matter-task-unification.md §12）。
 *
 * 案件は人が「完了」を押すものではなく、関係する台帳（発注台帳・作品台帳）の
 * 支払と契約から決まる。見るのは案件に繋いだ条件だけ（作品に付いたほかの案件の
 * 条件は見ない。ほかの取引が終わるまで完了しなくなるため）。
 *
 *   条件 1 本
 *     支払完了 … 払い切った・完了扱い・過去分（conditions/settlement.ts の isSettled）
 *     継続     … 回が続く支払（決済の型が「期間で決まる」「回数無制限」。型が空なら
 *                料率・定期課金・額の決まらない単価）で、契約を締結済み。
 *                締結は、合意（agreements）が締結済みか、条件が載った発注台帳を発行済み
 *                （基本契約なし＝発注書の約款で取引する発注も含む）
 *     未了     … それ以外
 *   台帳（発注台帳・作品台帳）
 *     案件の条件がすべて支払完了 → 支払完了、継続が混じる → 継続、未了が 1 本でも → 進行中
 *   案件
 *     条件が 1 本以上あり、台帳がすべて支払完了か継続 → 完了（継続が混じれば「完了・継続」）
 *
 * 軽微な案件は依頼の工程（intake/progress-notice.ts）で完了するので、ここでは扱わない。
 * 台帳を持たない案件（その他の案件）は人が完了にする。
 */

export type ConditionOutcome = "paid" | "continuing" | "open";
/** 案件の決着。none は判定する条件が無い（人が完了にする）。 */
export type MatterOutcome = ConditionOutcome | "none";

export const OUTCOME_LABEL: Record<MatterOutcome, string> = {
  paid: "支払完了", continuing: "継続", open: "進行中", none: "条件なし"
};

export interface LedgerOutcome {
  type: "order" | "work";
  id: number;
  outcome: ConditionOutcome;
  total: number;
  /** 未了の条件の数。 */
  open: number;
}

export interface MatterSettlement {
  matterId: number;
  outcome: MatterOutcome;
  conditions: { total: number; paid: number; continuing: number; open: number };
  ledgers: LedgerOutcome[];
  /** 未了の条件（最大 5 件）。なぜ完了しないかを画面に出す。 */
  pending: Array<{ conditionId: number; conditionNo: string | null; name: string; reason: string }>;
}

/** 回が続く支払か。決済の型を優先し、型が空なら計算方式から推す。 */
export function isContinuing(c: { settlementMode?: string | null; pricingModel?: string | null; flatAmount?: number | null }): boolean {
  if (c.settlementMode === "term_bound" || c.settlementMode === "open") return true;
  if (c.settlementMode === "once" || c.settlementMode === "fixed_count") return false;
  const model = c.pricingModel ?? "none";
  if (model === "revenue_rate" || model === "subscription") return true;
  return model === "unit_rate" && !(Number(c.flatAmount ?? 0) > 0);
}

/** 条件 1 本の決着。 */
export function conditionOutcome(c: {
  settled: boolean; continuing: boolean; contracted: boolean;
}): ConditionOutcome {
  if (c.settled) return "paid";
  if (c.continuing && c.contracted) return "continuing";
  return "open";
}

/** 条件の束から決着をまとめる（台帳 1 つ・案件 1 件で同じ規則）。 */
export function combine(outcomes: ConditionOutcome[]): MatterOutcome {
  if (!outcomes.length) return "none";
  if (outcomes.includes("open")) return "open";
  return outcomes.includes("continuing") ? "continuing" : "paid";
}

/** 未了の理由。 */
function pendingReason(c: { continuing: boolean; contracted: boolean; state: string }): string {
  if (c.continuing) return c.contracted ? "" : "回が続く支払。契約の締結（または発注書の発行）が済めば継続になる";
  switch (c.state) {
    case "partly_paid": return "一部だけ支払済み。払い切れば支払完了";
    case "payment_planned": return "支払を立てた（未払）";
    case "inspected": return "検収済み・未払";
    default: return "支払がまだ。払い切るか、完了扱いにすると支払完了";
  }
}

const str = (v: unknown): string | null => (v === null || v === undefined || v === "" ? null : String(v));

/**
 * 案件ごとの決着。案件に繋いだ条件（案件の繋ぎ・依頼の繋ぎ・案件の発注台帳の行）を、
 * 改訂の系列の今の版（有効なもの）で見る。
 */
export async function settlementsOf(db: Queryable, matterIds: number[]): Promise<Map<number, MatterSettlement>> {
  const map = new Map<number, MatterSettlement>();
  const ids = [...new Set(matterIds.filter((x) => Number.isInteger(x) && x > 0))];
  for (const id of ids) {
    map.set(id, { matterId: id, outcome: "none", conditions: { total: 0, paid: 0, continuing: 0, open: 0 }, ledgers: [], pending: [] });
  }
  if (!ids.length) return map;
  const r = await db.query(
    `WITH linked AS (
       SELECT ml.matter_id AS mid, ml.target_ref::bigint AS cid FROM matter_links ml
        WHERE ml.matter_id = ANY($1::bigint[]) AND ml.target_type = 'condition' AND ml.target_ref ~ '^[0-9]+$'
       UNION
       SELECT rq.matter_id, l.target_id FROM intake_request_links l JOIN intake_requests rq ON rq.id = l.request_id
        WHERE rq.matter_id = ANY($1::bigint[]) AND l.target_type = 'condition'
       UNION
       SELECT o.matter_id, ol.condition_id FROM orders o JOIN order_lines ol ON ol.order_id = o.id
        WHERE o.matter_id = ANY($1::bigint[]) AND o.state <> 'void'
     ), mc AS (
       -- 繋いだ版が改訂で差し替わっていても、系列の今の版（有効なもの）で見る。
       SELECT DISTINCT linked.mid, x.id AS cid
         FROM linked JOIN conditions y ON y.id = linked.cid
         JOIN conditions x ON COALESCE(x.series_id, x.id) = COALESCE(y.series_id, y.id) AND x.status = 'active'
     )
     SELECT mc.mid, c.id, c.condition_no, c.name, c.work_id, c.pricing_model, c.flat_amount, c.term_end,
            c.settlement_mode,
            ${SETTLEMENT_COLUMNS},
            (a.status = 'executed') AS agreement_executed,
            ARRAY(SELECT DISTINCT o.id FROM order_lines ol JOIN orders o ON o.id = ol.order_id
                   WHERE o.state <> 'void'
                     AND ol.condition_id IN (SELECT z.id FROM conditions z
                                              WHERE COALESCE(z.series_id, z.id) = COALESCE(c.series_id, c.id))
                   ORDER BY o.id) AS order_ids,
            EXISTS (SELECT 1 FROM order_lines ol JOIN orders o ON o.id = ol.order_id
                     WHERE o.state IN ('active', 'closed')
                       AND ol.condition_id IN (SELECT z.id FROM conditions z
                                                WHERE COALESCE(z.series_id, z.id) = COALESCE(c.series_id, c.id))) AS order_issued
       FROM mc JOIN conditions c ON c.id = mc.cid
       LEFT JOIN agreements a ON a.id = c.agreement_id
       ${SETTLEMENT_LATERAL_SQL}
      WHERE c.pricing_model IS DISTINCT FROM 'none'
      ORDER BY mc.mid, c.id`, [ids]);

  const per = new Map<number, Array<{ outcome: ConditionOutcome; workId: number | null; orderIds: number[] }>>();
  for (const x of r.rows as any[]) {
    const mid = Number(x.mid);
    const s = settlementOf(x);
    const continuing = isContinuing({
      settlementMode: str(x.settlement_mode), pricingModel: str(x.pricing_model),
      flatAmount: x.flat_amount === null ? null : Number(x.flat_amount)
    });
    const contracted = x.agreement_executed === true || x.order_issued === true;
    const outcome = conditionOutcome({ settled: s.done, continuing, contracted });
    const m = map.get(mid)!;
    m.conditions.total += 1;
    m.conditions[outcome] += 1;
    if (outcome === "open" && m.pending.length < 5) {
      m.pending.push({ conditionId: Number(x.id), conditionNo: str(x.condition_no), name: String(x.name ?? ""),
                       reason: pendingReason({ continuing, contracted, state: s.state }) });
    }
    if (!per.has(mid)) per.set(mid, []);
    per.get(mid)!.push({
      outcome, workId: x.work_id === null || x.work_id === undefined ? null : Number(x.work_id),
      orderIds: (x.order_ids ?? []).map(Number)
    });
  }

  for (const [mid, rows] of per) {
    const m = map.get(mid)!;
    m.outcome = combine(rows.map((x) => x.outcome));
    const group = (type: "order" | "work", keyOf: (x: typeof rows[number]) => number[]) => {
      const by = new Map<number, ConditionOutcome[]>();
      for (const x of rows) for (const k of keyOf(x)) {
        if (!by.has(k)) by.set(k, []);
        by.get(k)!.push(x.outcome);
      }
      for (const [id, list] of by) {
        m.ledgers.push({ type, id, outcome: combine(list) as ConditionOutcome, total: list.length,
                         open: list.filter((o) => o === "open").length });
      }
    };
    group("order", (x) => x.orderIds);
    group("work", (x) => (x.workId ? [x.workId] : []));
  }
  return map;
}

export interface SettleReport {
  completed: Array<{ matterId: number; outcome: "paid" | "continuing" }>;
  reopened: number[];
  ordersClosed: number[];
  ordersReopened: number[];
}

export const SETTLE_ACTOR = "system:matter-settlement";

/**
 * 台帳から決まった案件を完了にする（日次の点検と、支払を済みにしたとき）。
 *
 *   - 通常の案件で、開いている（完了・中止・止まっている でない）、子の案件が開いていない、決着が 支払完了／継続
 *     （済んでいても開けておきたい案件は、理由を書いて「止まっている」にする）
 *     → 完了。完了した日時・根拠（matters.settlement）・操作記録を残す
 *   - この仕組みが完了にした案件が、条件を足すなどで未了に戻った → 作業中に戻す（人が完了にした案件は触らない）
 *   - 案件の発注台帳は、案件の条件がすべて支払完了なら「支払まで済み（closed）」、未了に戻れば発行済みに戻す
 *     （継続の台帳は発行済みのまま。回は支払文書処理で回す）
 *   - 継続で完了した案件は、継続が支払完了に変わったら根拠だけ支払完了に直す
 *
 * matterIds を渡せばその案件だけ、渡さなければ通常の案件すべて。
 */
export async function applySettlement(client: Queryable, matterIds?: number[]): Promise<SettleReport> {
  const report: SettleReport = { completed: [], reopened: [], ordersClosed: [], ordersReopened: [] };
  const target = await client.query(
    `SELECT m.id, m.status, m.settlement, m.done_by,
            EXISTS (SELECT 1 FROM matters k WHERE k.parent_id = m.id AND k.status NOT IN ('done', 'canceled')) AS open_children
       FROM matters m
      WHERE m.scale = 'full' AND m.merged_into_id IS NULL AND m.status NOT IN ('canceled', 'blocked')
        AND ($1::bigint[] IS NULL OR m.id = ANY($1::bigint[]))
        AND (m.status <> 'done' OR m.done_by = $2)
      ORDER BY m.id`, [matterIds ?? null, SETTLE_ACTOR]);
  const heads = target.rows as Array<{ id: number | string; status: string; settlement: string | null;
                                       done_by: string | null; open_children: boolean }>;
  if (!heads.length) return report;
  const settled = await settlementsOf(client, heads.map((h) => Number(h.id)));

  for (const h of heads) {
    const id = Number(h.id);
    const s = settled.get(id)!;
    const done = s.outcome === "paid" || s.outcome === "continuing";
    if (h.status !== "done" && done && !h.open_children) {
      await client.query(
        `UPDATE matters SET status = 'done', blocked_reason = NULL, settlement = $2,
                closed_at = now(), done_at = COALESCE(done_at, now()), done_by = $3, updated_at = now()
          WHERE id = $1`, [id, s.outcome, SETTLE_ACTOR]);
      await recordAudit(client, {
        actor: SETTLE_ACTOR, action: "matter.settle", targetType: "matter", targetId: id,
        detail: { from: h.status, outcome: s.outcome, conditions: s.conditions,
                  ledgers: s.ledgers.map((l) => ({ type: l.type, id: l.id, outcome: l.outcome })) }
      });
      report.completed.push({ matterId: id, outcome: s.outcome as "paid" | "continuing" });
    } else if (h.status === "done" && h.done_by === SETTLE_ACTOR && !done) {
      await client.query(
        `UPDATE matters SET status = 'open', settlement = NULL, closed_at = NULL, done_at = NULL, done_by = NULL,
                updated_at = now()
          WHERE id = $1`, [id]);
      await recordAudit(client, {
        actor: SETTLE_ACTOR, action: "matter.unsettle", targetType: "matter", targetId: id,
        detail: { outcome: s.outcome, pending: s.pending }
      });
      report.reopened.push(id);
    } else if (h.status === "done" && done && h.settlement !== s.outcome) {
      await client.query("UPDATE matters SET settlement = $2, updated_at = now() WHERE id = $1", [id, s.outcome]);
    }

    // 案件の発注台帳（案件に付いたもの）の支払まで済み。
    const own = s.ledgers.filter((l) => l.type === "order");
    if (own.length) {
      const closed = await client.query(
        `UPDATE orders SET state = 'closed', updated_at = now()
          WHERE id = ANY($1::bigint[]) AND matter_id = $2 AND state = 'active' RETURNING id`,
        [own.filter((l) => l.outcome === "paid").map((l) => l.id), id]);
      const reopened = await client.query(
        `UPDATE orders SET state = 'active', updated_at = now()
          WHERE id = ANY($1::bigint[]) AND matter_id = $2 AND state = 'closed' RETURNING id`,
        [own.filter((l) => l.outcome !== "paid").map((l) => l.id), id]);
      for (const o of closed.rows as any[]) {
        report.ordersClosed.push(Number(o.id));
        await recordAudit(client, { actor: SETTLE_ACTOR, action: "order.settle", targetType: "order", targetId: Number(o.id),
                                    detail: { matterId: id } });
      }
      for (const o of reopened.rows as any[]) {
        report.ordersReopened.push(Number(o.id));
        await recordAudit(client, { actor: SETTLE_ACTOR, action: "order.unsettle", targetType: "order", targetId: Number(o.id),
                                    detail: { matterId: id } });
      }
    }
  }
  return report;
}

/** 支払に割り当てた条件（系列）が繋がっている通常の案件。支払を済みにしたあとに見直す先。 */
export async function mattersOfPayment(db: Queryable, paymentId: number): Promise<number[]> {
  const r = await db.query(
    `WITH cs AS (
       SELECT x.id FROM conditions x
        WHERE COALESCE(x.series_id, x.id) IN (
          SELECT COALESCE(c.series_id, c.id) FROM payment_allocations al JOIN conditions c ON c.id = al.condition_id
           WHERE al.payment_id = $1)
     )
     SELECT ml.matter_id AS id FROM matter_links ml
      WHERE ml.target_type = 'condition' AND ml.target_ref ~ '^[0-9]+$' AND ml.target_ref::bigint IN (SELECT id FROM cs)
     UNION
     SELECT rq.matter_id FROM intake_request_links l JOIN intake_requests rq ON rq.id = l.request_id
      WHERE l.target_type = 'condition' AND l.target_id IN (SELECT id FROM cs) AND rq.matter_id IS NOT NULL
     UNION
     SELECT o.matter_id FROM order_lines ol JOIN orders o ON o.id = ol.order_id
      WHERE ol.condition_id IN (SELECT id FROM cs) AND o.matter_id IS NOT NULL`, [paymentId]);
  return (r.rows as any[]).map((x) => Number(x.id));
}

export class MatterSettlementService {
  constructor(private readonly database: Transactable) {}

  async of(matterId: number): Promise<MatterSettlement> {
    try {
      return (await settlementsOf(this.database, [matterId])).get(matterId)!;
    } catch (error) { throw translate(error); }
  }

  async apply(matterIds?: number[]): Promise<SettleReport> {
    try {
      return await inTransaction(this.database, (client) => applySettlement(client, matterIds));
    } catch (error) { throw translate(error); }
  }
}
