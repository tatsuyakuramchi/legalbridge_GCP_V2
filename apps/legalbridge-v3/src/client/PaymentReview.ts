import type { PaymentRow } from "../server/payments/service.js";

export type PaymentFilter = "all" | "unpaid" | "paid" | "canceled" | "unallocated" | "overdue" | "noDue" | "overLimit";
type ReviewRow = Pick<PaymentRow, "status" | "dueOn" | "due" | "allocations" | "direction" | "amount" | "taxAmount" | "withholdingAmount" | "currency">;
/** Only recorded pending statuses; canceled and unexpected statuses are not outstanding cash. */
export const pendingPayment = (p: Pick<ReviewRow, "status">) => p.status === "planned" || p.status === "approved";
export const paymentNet = (p: Pick<ReviewRow, "amount" | "taxAmount" | "withholdingAmount">) =>
  p.amount + p.taxAmount - p.withholdingAmount; // same arithmetic as exports/payment-report.ts
export const paymentToday = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);

export function paymentMatches(p: ReviewRow, filter: PaymentFilter, today: string): boolean {
  switch (filter) {
    case "all": return true;
    case "unpaid": return pendingPayment(p);
    case "paid": return p.status === "paid";
    case "canceled": return p.status === "canceled";
    case "unallocated": return p.status !== "canceled" && p.allocations.length === 0;
    case "overdue": return pendingPayment(p) && !!p.dueOn && p.dueOn < today;
    case "noDue": return pendingPayment(p) && !p.dueOn;
    case "overLimit": return p.status !== "canceled" && p.due.verdict === "over_limit";
  }
}

/** Never sum different currencies or net incoming against outgoing. Totals are of the fetched display range. */
export function paymentTotals(rows: ReviewRow[]) {
  const map = new Map<string, { currency: string; direction: "in" | "out"; pending: number; paid: number }>();
  for (const p of rows) {
    if (!pendingPayment(p) && p.status !== "paid") continue;
    const key = p.currency + ":" + p.direction;
    const value = map.get(key) ?? { currency: p.currency, direction: p.direction, pending: 0, paid: 0 };
    if (p.status === "paid") value.paid += paymentNet(p);
    else value.pending += paymentNet(p);
    map.set(key, value);
  }
  return [...map.values()].sort((a,b) => a.currency.localeCompare(b.currency) || a.direction.localeCompare(b.direction));
}
