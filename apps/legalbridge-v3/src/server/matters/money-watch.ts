import type { Queryable } from "../core/db.js";
import { isContinuing, MATTER_CONDITIONS_CTE, tokyoToday } from "./settlement-service.js";

/**
 * 支払の札（docs/v3-matter-task-unification.md §13）。取引中の案件の、お金の見張り。
 *
 * 案件に繋いだ条件（系列の全版）に割り当てた支払と、条件の実績（検収）から導く。保存しない。
 *
 *   支払の期日超過 … 立てた・承認済みの支払で、期日が今日より前          → 要対応に戻す
 *   検収済み・未払 … 条件の実績の額が、支払に割り当てた額（取消を除く）を上回る → 要対応に戻す
 *   今月の支払     … 未払の支払で、期日が今日から月末まで                  → 札だけ
 *   次の回         … 未払の支払で、いちばん近い期日（今日以降）            → 札だけ
 *
 * 支払を済みにするのはお金の画面。案件台帳は見るだけで、札の理由を示す。
 */

export interface PaymentLine {
  paymentId: number;
  paymentNo: string | null;
  status: string;
  dueOn: string | null;
  paidOn: string | null;
  amount: number;
  /** 割り当てた条件の名前（複数なら「・」でつなぐ）。 */
  conditions: string;
  overdue: boolean;
}

export interface MoneyWatch {
  overdue: { count: number; amount: number; first: PaymentLine | null };
  inspectedUnpaid: {
    count: number; amount: number; latestOn: string | null;
    first: { conditionId: number; conditionNo: string | null; name: string; amount: number } | null;
  };
  thisMonth: { count: number; amount: number };
  nextDue: { dueOn: string; amount: number } | null;
  /** 払った額（支払済み）。 */
  paidAmount: number;
  /** 回数の決まった支払（定額・額の決まった単価で、継続でないもの）の総額と、そのうち払った額。無ければ null。 */
  targetAmount: number | null;
  finitePaidAmount: number;
  /** 要対応に戻す札があるか（期日超過・検収済み・未払）。 */
  alert: boolean;
  /** 支払の一覧（期日の順。detail のときだけ）。 */
  payments?: PaymentLine[];
}

export const emptyMoney = (): MoneyWatch => ({
  overdue: { count: 0, amount: 0, first: null },
  inspectedUnpaid: { count: 0, amount: 0, latestOn: null, first: null },
  thisMonth: { count: 0, amount: 0 }, nextDue: null, paidAmount: 0, targetAmount: null, finitePaidAmount: 0, alert: false
});

const day = (v: unknown): string | null =>
  v ? String(v instanceof Date ? v.toISOString().slice(0, 10) : v).slice(0, 10) : null;
const str = (v: unknown): string | null => (v === null || v === undefined || v === "" ? null : String(v));

/** 月末（YYYY-MM-DD）。 */
export function monthEnd(today: string): string {
  const [y, m] = today.split("-").map(Number);
  const d = new Date(Date.UTC(y, m, 0));
  return d.toISOString().slice(0, 10);
}

/** 支払の行から札を組む（純粋関数。テストで使う）。 */
export function watchOf(payments: PaymentLine[], gaps: Array<{ conditionId: number; conditionNo: string | null; name: string;
                                                               amount: number; latestOn: string | null }>,
                        today: string,
                        totals: { paidAmount: number; targetAmount: number | null; finitePaidAmount?: number }): MoneyWatch {
  const w = emptyMoney();
  const end = monthEnd(today);
  const unpaid = payments.filter((p) => p.status === "planned" || p.status === "approved");
  for (const p of unpaid) {
    if (p.dueOn && p.dueOn < today) {
      p.overdue = true;
      w.overdue.count += 1;
      w.overdue.amount += p.amount;
      if (!w.overdue.first || (p.dueOn < (w.overdue.first.dueOn ?? ""))) w.overdue.first = p;
    } else if (p.dueOn) {
      if (p.dueOn <= end) { w.thisMonth.count += 1; w.thisMonth.amount += p.amount; }
      if (!w.nextDue || p.dueOn < w.nextDue.dueOn) w.nextDue = { dueOn: p.dueOn, amount: p.amount };
      else if (p.dueOn === w.nextDue.dueOn) w.nextDue.amount += p.amount;
    }
  }
  for (const g of gaps) {
    if (g.amount <= 0) continue;
    w.inspectedUnpaid.count += 1;
    w.inspectedUnpaid.amount += g.amount;
    if (g.latestOn && (!w.inspectedUnpaid.latestOn || g.latestOn > w.inspectedUnpaid.latestOn)) w.inspectedUnpaid.latestOn = g.latestOn;
    if (!w.inspectedUnpaid.first) {
      w.inspectedUnpaid.first = { conditionId: g.conditionId, conditionNo: g.conditionNo, name: g.name, amount: g.amount };
    }
  }
  w.paidAmount = totals.paidAmount;
  w.targetAmount = totals.targetAmount;
  w.finitePaidAmount = totals.finitePaidAmount ?? 0;
  w.alert = w.overdue.count > 0 || w.inspectedUnpaid.count > 0;
  return w;
}

/** 案件ごとの札。withPayments なら支払の一覧も返す（詳細の画面）。 */
export async function moneyOf(db: Queryable, matterIds: number[],
                              opts: { today?: string; withPayments?: boolean } = {}): Promise<Map<number, MoneyWatch>> {
  const today = opts.today ?? tokyoToday();
  const map = new Map<number, MoneyWatch>();
  const ids = [...new Set(matterIds.filter((x) => Number.isInteger(x) && x > 0))];
  for (const id of ids) map.set(id, emptyMoney());
  if (!ids.length) return map;
  const pays = await db.query(
    `WITH ${MATTER_CONDITIONS_CTE}, ms AS (
       SELECT DISTINCT mc.mid, z.id AS cid
         FROM mc JOIN conditions c ON c.id = mc.cid
         JOIN conditions z ON COALESCE(z.series_id, z.id) = COALESCE(c.series_id, c.id)
     )
     SELECT ms.mid, y.id, y.payment_no, y.status, y.due_on, y.paid_on, sum(al.amount)::bigint AS amount,
            string_agg(DISTINCT c.name, '・') AS names
       FROM ms JOIN payment_allocations al ON al.condition_id = ms.cid
       JOIN payments y ON y.id = al.payment_id
       JOIN conditions c ON c.id = al.condition_id
      WHERE y.status <> 'canceled'
      GROUP BY ms.mid, y.id
      ORDER BY ms.mid, y.due_on NULLS LAST, y.id`, [ids]);
  const gaps = await db.query(
    `WITH ${MATTER_CONDITIONS_CTE}
     SELECT mc.mid, c.id, c.condition_no, c.name, c.pricing_model, c.flat_amount, c.settlement_mode,
            CASE WHEN c.pricing_model IN ('fixed', 'unit_rate') AND COALESCE(c.flat_amount, 0) > 0
                 THEN c.flat_amount END AS target,
            x.delivered, x.allocated, x.paid, x.latest_on
       FROM mc JOIN conditions c ON c.id = mc.cid
       LEFT JOIN LATERAL (
         WITH series AS (SELECT z.id FROM conditions z WHERE COALESCE(z.series_id, z.id) = COALESCE(c.series_id, c.id))
         SELECT
           (SELECT COALESCE(sum(e.amount), 0)::bigint FROM condition_events e
             WHERE e.condition_id IN (SELECT id FROM series) AND e.status = 'active') AS delivered,
           (SELECT max(COALESCE(e.inspected_on, e.occurred_on)) FROM condition_events e
             WHERE e.condition_id IN (SELECT id FROM series) AND e.status = 'active') AS latest_on,
           (SELECT COALESCE(sum(a.amount), 0)::bigint FROM payment_allocations a JOIN payments y ON y.id = a.payment_id
             WHERE a.condition_id IN (SELECT id FROM series) AND y.status <> 'canceled') AS allocated,
           (SELECT COALESCE(sum(a.amount), 0)::bigint FROM payment_allocations a JOIN payments y ON y.id = a.payment_id
             WHERE a.condition_id IN (SELECT id FROM series) AND y.status = 'paid') AS paid
       ) x ON true
      WHERE c.pricing_model IS DISTINCT FROM 'none' AND c.closed_at IS NULL
      ORDER BY mc.mid, c.id`, [ids]);

  const lines = new Map<number, PaymentLine[]>();
  for (const x of pays.rows as any[]) {
    const mid = Number(x.mid);
    if (!lines.has(mid)) lines.set(mid, []);
    lines.get(mid)!.push({
      paymentId: Number(x.id), paymentNo: str(x.payment_no), status: String(x.status), dueOn: day(x.due_on),
      paidOn: day(x.paid_on), amount: Number(x.amount ?? 0), conditions: String(x.names ?? ""), overdue: false
    });
  }
  const per = new Map<number, { gaps: Parameters<typeof watchOf>[1]; paid: number; target: number | null; finitePaid: number }>();
  for (const x of gaps.rows as any[]) {
    const mid = Number(x.mid);
    if (!per.has(mid)) per.set(mid, { gaps: [], paid: 0, target: null, finitePaid: 0 });
    const g = per.get(mid)!;
    g.gaps.push({ conditionId: Number(x.id), conditionNo: str(x.condition_no), name: String(x.name ?? ""),
                  amount: Number(x.delivered ?? 0) - Number(x.allocated ?? 0), latestOn: day(x.latest_on) });
    g.paid += Number(x.paid ?? 0);
    // 継続の支払の定額は 1 回分の額なので、総額に足さない。
    const continuing = isContinuing({ settlementMode: str(x.settlement_mode), pricingModel: str(x.pricing_model),
                                      flatAmount: x.flat_amount === null ? null : Number(x.flat_amount) });
    if (!continuing && x.target !== null && x.target !== undefined) {
      g.target = (g.target ?? 0) + Number(x.target);
      g.finitePaid += Number(x.paid ?? 0);
    }
  }
  for (const id of ids) {
    const p = lines.get(id) ?? [];
    const g = per.get(id) ?? { gaps: [], paid: 0, target: null, finitePaid: 0 };
    const w = watchOf(p, g.gaps, today, { paidAmount: g.paid, targetAmount: g.target, finitePaidAmount: g.finitePaid });
    if (opts.withPayments) w.payments = p.slice(0, 50);
    map.set(id, w);
  }
  return map;
}
