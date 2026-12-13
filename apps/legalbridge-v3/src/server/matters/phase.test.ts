import test from "node:test";
import assert from "node:assert/strict";
import { needsAttention, phaseOf } from "./phase.js";
import { emptyMoney, monthEnd, watchOf, type PaymentLine } from "./money-watch.js";

const full = (o: Partial<Parameters<typeof phaseOf>[0]> = {}) =>
  phaseOf({ status: "open", scale: "full", conditions: 0, uncontracted: 0, signing: false, ...o });

test("段階：受付・準備中・締結待ち・取引中・完了・中止（§13）", () => {
  assert.equal(full({ status: "todo" }), "intake");
  assert.equal(full(), "preparing");
  assert.equal(full({ status: "waiting" }), "preparing", "待ちは段階ではなく印");
  assert.equal(full({ conditions: 2, uncontracted: 1, signing: true }), "signing");
  assert.equal(full({ status: "todo", conditions: 2, uncontracted: 2, signing: true }), "signing");
  assert.equal(full({ conditions: 2, uncontracted: 1 }), "preparing", "送っていなければ準備中");
  assert.equal(full({ conditions: 2, uncontracted: 0 }), "trading", "条件がすべて締結済みなら取引中");
  assert.equal(full({ status: "blocked", conditions: 1, uncontracted: 0 }), "trading");
  assert.equal(full({ status: "done", conditions: 1 }), "done");
  assert.equal(full({ status: "canceled" }), "canceled");
  assert.equal(phaseOf({ status: "todo", scale: "light", conditions: 0, uncontracted: 0, signing: false }), "intake");
  assert.equal(phaseOf({ status: "open", scale: "light", conditions: 3, uncontracted: 0, signing: true }), "preparing",
    "軽微な案件に締結は無い");
});

test("要対応：取引中でない開いた案件と、取引中で期日超過・検収済み・未払・停滞のあるもの", () => {
  const quiet = emptyMoney();
  const alert = { ...emptyMoney(), alert: true };
  assert.equal(needsAttention("preparing", "open", quiet), true);
  assert.equal(needsAttention("trading", "open", quiet), false, "札の無い取引中は要対応に出ない");
  assert.equal(needsAttention("trading", "open", alert), true);
  assert.equal(needsAttention("trading", "blocked", quiet), true);
  assert.equal(needsAttention("done", "done", alert), false);
});

const pay = (o: Partial<PaymentLine>): PaymentLine => ({
  paymentId: 1, paymentNo: "EPO-1", status: "planned", dueOn: null, paidOn: null, amount: 100, conditions: "", overdue: false, ...o
});

test("支払の札：期日超過・検収済み・未払は要対応、今月の支払・次の回は札だけ", () => {
  assert.equal(monthEnd("2026-12-13"), "2026-12-31");
  assert.equal(monthEnd("2027-02-01"), "2027-02-28");
  const w = watchOf([
    pay({ paymentId: 1, status: "paid", dueOn: "2026-10-31", paidOn: "2026-10-30", amount: 220000 }),
    pay({ paymentId: 2, dueOn: "2026-12-10", amount: 220000 }),
    pay({ paymentId: 3, status: "approved", dueOn: "2026-12-25", amount: 50000 }),
    pay({ paymentId: 4, dueOn: "2027-01-31", amount: 30000 })
  ], [{ conditionId: 9, conditionNo: "C-9", name: "翻訳", amount: 80000, latestOn: "2026-12-05" },
      { conditionId: 8, conditionNo: "C-8", name: "済み", amount: -10, latestOn: null }],
  "2026-12-13", { paidAmount: 220000, targetAmount: 880000 });
  assert.equal(w.overdue.count, 1);
  assert.equal(w.overdue.first?.paymentId, 2);
  assert.equal(w.thisMonth.count, 1, "期日が今日から月末までの未払");
  assert.equal(w.thisMonth.amount, 50000);
  assert.deepEqual(w.nextDue, { dueOn: "2026-12-25", amount: 50000 });
  assert.equal(w.inspectedUnpaid.count, 1, "割り当て済みの額を超えた実績だけ数える");
  assert.equal(w.inspectedUnpaid.latestOn, "2026-12-05");
  assert.equal(w.alert, true);
  const calm = watchOf([pay({ dueOn: "2027-01-31" })], [], "2026-12-13", { paidAmount: 0, targetAmount: null });
  assert.equal(calm.alert, false);
  assert.equal(calm.nextDue?.dueOn, "2027-01-31");
});
