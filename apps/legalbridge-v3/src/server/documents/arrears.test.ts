import test from "node:test";
import assert from "node:assert/strict";
import { planArrears, scaleItem, splitDraft, type ArrearsItem, type ArrearsOptions } from "./arrears.js";

const pay = (id: number, direction: "in" | "out", net: number, extra: Partial<ArrearsItem> = {}): ArrearsItem => ({
  key: `p:${id}`, kind: "payment", paymentId: id, paymentNo: `PAY-${id}`, eventId: null, label: `条件${id}`,
  partyId: 1, partyName: "相手", direction, currency: "JPY", net, tax: Math.round(net / 10), withholding: 0,
  basis: "2026-10-31", dueOn: "2026-11-30", allocations: [{ conditionId: id, eventId: null, amount: net }], ...extra
});
const ev = (id: number, direction: "in" | "out", net: number, extra: Partial<ArrearsItem> = {}): ArrearsItem => ({
  ...pay(id, direction, net), key: `e:${id}`, kind: "event", paymentId: null, paymentNo: null, eventId: id,
  allocations: [{ conditionId: 50, eventId: id, amount: net }], ...extra
});
const opts = (o: Partial<ArrearsOptions> = {}): ArrearsOptions => ({
  merge: false, offset: false, dueOn: null, settleOn: "2026-12-01", expected: null, source: "ARC-MOU-2026-0001", ...o
});

test("払うだけなら支払はそのまま（期日を指定すれば揃える）。実績は支払を立てる", () => {
  const plan = planArrears([pay(1, "out", 1000), ev(2, "out", 500)], [], opts({ dueOn: "2026-12-31" }));
  assert.equal(plan.refused, null);
  assert.equal(plan.cancel.length, 0);
  assert.deepEqual(plan.keep.map((k) => [k.paymentId, k.amendDue]), [[1, "2026-12-31"]]);
  assert.equal(plan.create.length, 1);
  assert.equal(plan.create[0].net, 500);
  assert.equal(plan.create[0].dueOn, "2026-12-31");
  assert.deepEqual(plan.totals, [{ currency: "JPY", net: 1500, gross: 1650 }]);
});

test("減額は取り消して立て直す（税・割当は比で）。免除は取り消すだけ", () => {
  const items = [pay(1, "out", 1000), pay(2, "out", 300)];
  const plan = planArrears(items, [{ paymentId: 1, action: "reduce", amount: 600 }, { paymentId: 2, action: "waive" }], opts());
  assert.equal(plan.refused, null);
  assert.deepEqual(plan.cancel.map((c) => c.paymentId), [1, 2]);
  assert.equal(plan.create.length, 1);
  assert.deepEqual([plan.create[0].net, plan.create[0].tax], [600, 60]);
  assert.equal(plan.create[0].allocations.reduce((a, b) => a + b.amount, 0), 600);
  assert.match(plan.create[0].note, /減額 1000 → 600/);
  const bad = planArrears(items, [{ paymentId: 1, action: "reduce", amount: 2000 }], opts());
  assert.match(bad.refused ?? "", /0〜1000/);
});

test("まとめる：相手先・通貨・向きごとに 1 本、期日は最も遅いもの", () => {
  const plan = planArrears([pay(1, "out", 1000, { dueOn: "2026-10-31" }), pay(2, "out", 200), pay(3, "in", 50)], [], opts({ merge: true }));
  assert.equal(plan.cancel.length, 3);
  assert.equal(plan.create.length, 2);
  const out = plan.create.find((d) => d.direction === "out")!;
  assert.deepEqual([out.net, out.tax, out.dueOn], [1200, 120, "2026-11-30"]);
  assert.equal(out.allocations.length, 2);
});

test("相殺：小さい側は全額、大きい側は相殺ぶんを清算日で支払済み。差額だけ振り込む。割当は負にしない", () => {
  const plan = planArrears([pay(1, "out", 1000), pay(2, "in", 300)], [], opts({ offset: true, expected: { signed: 700, basis: "net" } }));
  assert.equal(plan.refused, null);
  const paid = plan.create.filter((d) => d.paidOn);
  const open = plan.create.filter((d) => !d.paidOn);
  assert.deepEqual(paid.map((d) => [d.direction, d.net, d.paidOn]).sort(), [["in", 300, "2026-12-01"], ["out", 300, "2026-12-01"]]);
  assert.deepEqual(open.map((d) => [d.direction, d.net, d.tax]), [["out", 700, 70]]);
  assert.ok(plan.create.every((d) => d.allocations.every((a) => a.amount > 0)));
  assert.deepEqual(plan.totals, [{ currency: "JPY", net: 700, gross: 770 }]);
});

test("相殺：片方しか無ければ相殺しない（警告）。清算日が先なら断る", () => {
  const one = planArrears([pay(1, "out", 1000)], [], opts({ offset: true }));
  assert.ok(one.warnings.some((w) => /片方しか/.test(w)));
  const future = planArrears([pay(1, "out", 1000), pay(2, "in", 300)], [], opts({ offset: true, settleOn: "2999-01-01" }));
  assert.match(future.refused ?? "", /清算日/);
});

test("覚書の金額と照合する（税抜・税込、受け取るなら負）", () => {
  const items = [pay(1, "in", 1000)];
  assert.equal(planArrears(items, [], opts({ expected: { signed: -1000, basis: "net" } })).refused, null);
  assert.equal(planArrears(items, [], opts({ expected: { signed: -1100, basis: "gross" } })).refused, null);
  assert.match(planArrears(items, [], opts({ expected: { signed: 1000, basis: "net" } })).refused ?? "", /当社が受け取る 1,000.*当社が払う 1,000/);
  assert.ok(planArrears(items, [], opts()).warnings.some((w) => /照合していません/.test(w)));
});

test("承認済みなど触れない支払は「払う」だけ。立てられない実績は免除だけ。無い未払を選べば断る", () => {
  const locked = pay(1, "out", 1000, { locked: "承認済みの支払" });
  assert.match(planArrears([locked], [{ paymentId: 1, action: "waive" }], opts()).refused ?? "", /承認済み/);
  assert.match(planArrears([locked], [], opts({ merge: true })).refused ?? "", /承認済み/);
  const broken = ev(5, "out", 100, { problem: "支払を立てられない実績" });
  const p = planArrears([broken], [], opts());
  assert.equal(p.refused, null);
  assert.equal(p.rows[0].action, "waive");
  assert.match(planArrears([broken], [{ eventId: 5, action: "pay" }], opts()).refused ?? "", /立てられない/);
  assert.match(planArrears([pay(1, "out", 10)], [{ paymentId: 9, action: "pay" }], opts()).refused ?? "", /#9/);
  assert.match(planArrears([], [], opts()).refused ?? "", /未払がありません/);
});

test("按分は合計を崩さない", () => {
  const s = scaleItem({ net: 1000, tax: 100, withholding: 102, allocations: [
    { conditionId: 1, eventId: null, amount: 333 }, { conditionId: 2, eventId: null, amount: 667 }] }, 500);
  assert.equal(s.allocations.reduce((a, b) => a + b.amount, 0), 500);
  assert.deepEqual([s.tax, s.withholding], [50, 51]);
  const d = { direction: "out" as const, partyId: 1, partyName: "x", currency: "JPY", net: 1000, tax: 100, withholding: 0,
    basis: null, dueOn: null, allocations: s.allocations.map((a) => ({ ...a, amount: a.amount * 2 })), note: "", paidOn: null, from: [] };
  const parts = splitDraft(d, 333);
  assert.equal(parts.offset.net + parts.rest!.net, 1000);
  assert.equal(parts.offset.tax + parts.rest!.tax, 100);
  assert.equal(parts.rest!.allocations.reduce((a, b) => a + b.amount, 0), 667);
});
