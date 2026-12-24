import test from "node:test";
import assert from "node:assert/strict";
import type { PaymentRow } from "../server/payments/service.js";
import { paymentMatches, paymentNet, paymentTotals } from "./PaymentReview.js";
const row = (over: Partial<PaymentRow> = {}): PaymentRow => ({
  id: 1, paymentNo: "P1", direction: "out", party: null, currency: "JPY", amount: 100,
  taxAmount: 10, withholdingAmount: 5, basisReceivedOn: null, dueOn: "2026-12-23",
  paidOn: null, status: "planned", allocations: [], note: null,
  due: { verdict: "not_applicable", days: null, limitDate: null, overBy: null }, ...over
});
const today = "2026-12-24";
test("期限点検: 当日・期日なし・取消・完了・不明状態を期限超過と混同しない", () => {
  assert.equal(paymentMatches(row(), "overdue", today), true);
  for (const p of [row({ dueOn: today }), row({ dueOn: null }), row({ status: "paid" }), row({ status: "canceled" }), row({ status: "unknown" })])
    assert.equal(paymentMatches(p, "overdue", today), false);
  assert.equal(paymentMatches(row({dueOn:null}), "noDue", today), true);
  assert.equal(paymentMatches(row({status:"canceled"}), "unpaid", today), false);
});
test("期日の検査と実際の期限超過を区別する", () => {
  const p = row({dueOn:"2027-02-01", due: {verdict:"over_limit", days:61, limitDate:"2027-01-31", overBy:1}});
  assert.equal(paymentMatches(p, "overLimit", today), true);
  assert.equal(paymentMatches(p, "overdue", today), false);
});
test("通貨／入出金／実績と予定を分別し、取消を合算しない", () => {
  assert.equal(paymentNet(row()), 105);
  assert.deepEqual(paymentTotals([row(), row({status:"paid"}),row({status:"canceled"}),row({direction:"in"}),row({currency:"USD"})]),[
    {currency:"JPY",direction:"in",pending:105,paid:0},
    {currency:"JPY",direction:"out",pending:105,paid:105},
    {currency:"USD",direction:"out",pending:105,paid:0}
  ]);
});
