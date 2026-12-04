import { test } from "node:test";
import assert from "node:assert/strict";
import { payOnOf, royaltyOf, selectable, selectionProblem } from "./PubLedger.js";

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
