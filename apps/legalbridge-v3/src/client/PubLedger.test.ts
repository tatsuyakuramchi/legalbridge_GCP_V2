import { test } from "node:test";
import assert from "node:assert/strict";
import { entriesFor, focusRows, needsPayee, payOnOf, pendingPayees, royaltyOf, selectable, selectionProblem } from "./PubLedger.js";

const pick = (kind: "lump" | "report", conditionId: number, partyId = 800) =>
  ({ row: { kind, conditionId }, group: { partyId } }) as Parameters<typeof selectionProblem>[0][number];

test("計算書にできるのは実績ありの行だけ", () => {
  assert.equal(selectable({ state: "recorded" }), true);
  for (const s of ["planned", "date_wait", "waiting", "issued", "paid"] as const) assert.equal(selectable({ state: s }), false);
});

test("選んだ行：作者が違う・同じ条件で一括の回と報告が混ざるときは理由を返す", () => {
  assert.equal(selectionProblem([]), null);
  assert.equal(selectionProblem([pick("lump", 1), pick("lump", 1), pick("report", 2)]), null);
  assert.match(String(selectionProblem([pick("lump", 1), pick("lump", 2, 801)])), /作者の違う行/);
  assert.match(String(selectionProblem([pick("lump", 1), pick("report", 1)])), /別々の計算書/);
});

test("紙の支払予定日はいちばん遅い日。日付が無い行は見ない", () => {
  assert.equal(payOnOf([{ payOn: "2027-01-31" }, { payOn: null }, { payOn: "2027-06-30" }]), "2027-06-30");
  assert.equal(payOnOf([{ payOn: null }]), null);
});

test("報告の目安：報告額 × 料率（円未満切り捨て）。料率が無ければ出さない", () => {
  assert.equal(royaltyOf(600000, 15), 90000);
  assert.equal(royaltyOf(1999, 15), 299);
  assert.equal(royaltyOf(null, 15), null);
  assert.equal(royaltyOf(1000, null), null);
});

const tsuchiya = (issued = false) => ({ partyId: 1, name: "土屋", issued });
const jimbo = (issued = false) => ({ partyId: 2, name: "神保", issued });

test("共著の取り分：まだ計算書の無い受取人を出てきた順に。取り分のある行と無い行は混ぜない", () => {
  assert.equal(needsPayee({ payees: [] }), false);
  assert.equal(needsPayee({}), false);
  assert.equal(needsPayee({ payees: [tsuchiya(true), jimbo()] }), true);
  assert.equal(needsPayee({ payees: [tsuchiya(true), jimbo(true)] }), false);
  assert.deepEqual(pendingPayees([{ payees: [tsuchiya(), jimbo()] }, { payees: [tsuchiya(true), jimbo()] }]),
    [{ partyId: 1, name: "土屋", rows: 1 }, { partyId: 2, name: "神保", rows: 2 }]);
  const row = (conditionId: number, payees: ReturnType<typeof jimbo>[]) =>
    ({ row: { kind: "report" as const, conditionId, payees }, group: { partyId: 800 } });
  assert.equal(selectionProblem([row(1, [jimbo()]), row(2, [jimbo()])]), null);
  assert.match(String(selectionProblem([row(1, [jimbo()]), row(2, [])])), /取り分のある行と無い行/);
});

test("共著の取り分：受取人を選んだら、その人の分がまだの行だけを受取人つきで束ねる", () => {
  const rows = [
    { conditionId: 5, eventId: 11, payees: [tsuchiya(true), jimbo()] },
    { conditionId: 5, eventId: 12, payees: [tsuchiya(), jimbo()] },
    { conditionId: 6, eventId: 13, payees: [tsuchiya(true), jimbo(true)] }
  ];
  assert.deepEqual(entriesFor(rows, 1), [{ conditionId: 5, eventIds: [12], payeePartyId: 1 }]);
  assert.deepEqual(entriesFor(rows, 2), [{ conditionId: 5, eventIds: [11, 12], payeePartyId: 2 }]);
  assert.deepEqual(entriesFor([{ conditionId: 7, eventId: 1 }, { conditionId: 7, eventId: 2 }], null), [{ conditionId: 7, eventIds: [1, 2] }]);
});

test("受取人を選んで来たとき：同じ条件のまだの行だけを選ぶ。無ければその人のまだの行すべて", () => {
  const row = (key: string, conditionId: number, issued: boolean, state: "recorded" | "issued" = "recorded") =>
    ({ key, conditionId, state, payees: [{ partyId: 7, name: "夏本久美子", issued }, { partyId: 8, name: "代表", issued: true }] });
  const rows = [row("a", 1, false), row("b", 1, true), row("c", 2, false), row("d", 1, false, "issued")];
  assert.deepEqual(focusRows(rows, { conditionId: 1, payeePartyId: 7 }), ["a"]);
  assert.deepEqual(focusRows(rows, { conditionId: 99, payeePartyId: 7 }), ["a", "c"]);
  assert.deepEqual(focusRows(rows, { conditionId: null, payeePartyId: 8 }), []);
});
