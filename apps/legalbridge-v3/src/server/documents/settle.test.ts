import test from "node:test";
import assert from "node:assert/strict";
import { planSettlement, type SettleCondition, type SettleEvent, type SettleInput } from "./settle.js";

const cond = (id: number, extra: Partial<SettleCondition> = {}): SettleCondition => ({
  id, conditionNo: `C-${id}`, name: `条件${id}`, direction: "in", currency: "JPY", partyId: 1, partyName: "甲社",
  termEnd: "2027-03-31", status: "active", closed: false, settledThrough: null, ...extra
});
const ev = (id: number, conditionId: number, occurredOn: string, amount: number, paymentStatus: SettleEvent["paymentStatus"] = null): SettleEvent =>
  ({ id, conditionId, occurredOn, amount, paymentStatus, paymentNo: paymentStatus ? `PAY-${id}` : null });
const input = (o: Partial<SettleInput> = {}): SettleInput => ({
  mode: "interim", throughOn: "2026-09-30", amount: 500, amountBasis: "net", direction: null, currency: null,
  conditions: [cond(1)], events: [], schedules: [], ...o
});

test("基準日までを 支払済み・未払（別に払う）・支払なし に分け、清算金との差を調整にする", () => {
  const plan = planSettlement(input({
    events: [ev(1, 1, "2026-06-30", 100, "paid"), ev(2, 1, "2026-07-31", 200, "planned"), ev(3, 1, "2026-08-31", 300),
             ev(4, 1, "2026-10-31", 999)],
    schedules: [{ id: 9, conditionId: 1, dueOn: "2026-09-30", plannedAmount: 300, hasEvent: false },
                { id: 10, conditionId: 1, dueOn: "2026-10-31", plannedAmount: 300, hasEvent: false }]
  }));
  assert.equal(plan.refused, null);
  const [l] = plan.lines;
  assert.deepEqual([l.recorded, l.paid, l.unpaid, l.unbilled, l.laterEvents], [600, 100, 200, 300, 1]);
  assert.deepEqual(l.unbilledEventIds, [3]);
  assert.deepEqual([l.share, l.adjustment, l.openSchedules], [500, 200, 1]);
  assert.equal(plan.paymentDirection, "out");
  assert.ok(plan.warnings.some((w) => /未払 1 件.*別に払います/.test(w)));
  assert.ok(plan.warnings.some((w) => /予定 1 回/.test(w)));
  assert.ok(plan.warnings.some((w) => /条件はそのまま/.test(w)));
});

test("清算金 0（債権債務なし）：支払なしの実績を調整で打ち消す", () => {
  const plan = planSettlement(input({ amount: 0, events: [ev(3, 1, "2026-08-31", 300)] }));
  assert.equal(plan.refused, null);
  assert.deepEqual([plan.lines[0].share, plan.lines[0].adjustment], [0, -300]);
  assert.ok(plan.warnings.some((w) => /債権債務なし/.test(w)));
});

test("複数の条件は支払なしの比で按分（無ければ最初の条件に）", () => {
  const plan = planSettlement(input({ amount: 1000, conditions: [cond(1), cond(2)],
    events: [ev(1, 1, "2026-08-31", 300), ev(2, 2, "2026-08-31", 100)] }));
  assert.deepEqual(plan.lines.map((l) => [l.share, l.adjustment]), [[750, 450], [250, 150]]);
  const none = planSettlement(input({ amount: 1000, conditions: [cond(1), cond(2)] }));
  assert.deepEqual(none.lines.map((l) => l.share), [1000, 0]);
});

test("断る：日付・金額・税込・閉じた条件・もう清算済み・向きや相手先が混ざる", () => {
  assert.match(planSettlement(input({ throughOn: null })).refused ?? "", /基準日/);
  assert.match(planSettlement(input({ mode: "final", throughOn: null })).refused ?? "", /清算日/);
  assert.match(planSettlement(input({ amount: null })).refused ?? "", /清算金が入っていません/);
  assert.match(planSettlement(input({ amountBasis: "gross" })).refused ?? "", /税抜/);
  assert.match(planSettlement(input({ conditions: [cond(1, { closed: true })] })).refused ?? "", /閉じた/);
  assert.match(planSettlement(input({ conditions: [cond(1, { settledThrough: "2026-09-30" })] })).refused ?? "", /清算済み/);
  assert.match(planSettlement(input({ conditions: [cond(1), cond(2, { direction: "out" })] })).refused ?? "", /払う条件と受け取る条件/);
  assert.match(planSettlement(input({ conditions: [cond(1), cond(2, { partyId: 2 })] })).refused ?? "", /相手先/);
  assert.match(planSettlement(input({ direction: "in" })).refused ?? "", /逆/);
  // 清算金 0 なら混ざっていても支払を立てないので断らない
  assert.equal(planSettlement(input({ amount: 0, conditions: [cond(1), cond(2, { direction: "out" })] })).refused, null);
});

test("最終清算：条件を閉じる旨と、清算日より後の終了日・実績を警告", () => {
  const plan = planSettlement(input({ mode: "final", events: [ev(4, 1, "2026-10-31", 10)] }));
  assert.equal(plan.refused, null);
  assert.ok(plan.warnings.some((w) => /完了扱い/.test(w)));
  assert.ok(plan.warnings.some((w) => /終了日 2027-03-31/.test(w)));
  assert.ok(plan.warnings.some((w) => /後の実績 1 件/.test(w)));
});
