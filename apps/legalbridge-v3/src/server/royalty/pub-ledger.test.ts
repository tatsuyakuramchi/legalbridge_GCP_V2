import test from "node:test";
import assert from "node:assert/strict";
import { endOfNextMonth, lumpPayOn, rowPayees, rowState } from "./pub-ledger.js";
import { lumpLineLabel } from "./statement-service.js";

test("翌月末：月末・うるう年・年をまたぐ月", () => {
  assert.equal(endOfNextMonth("2026-12-10"), "2027-01-31");
  assert.equal(endOfNextMonth("2028-01-31"), "2028-02-29");
  assert.equal(endOfNextMonth("2027-01-01"), "2027-02-28");
  assert.equal(endOfNextMonth("2027-03-15T00:00:00Z"), "2027-04-30");
});

test("一括の回の支払日：期日指定はその日、刊行日の翌月末は刊行日から。刊行日が無ければ決まらない", () => {
  assert.equal(lumpPayOn({ payRule: "on_date", payOn: "2027-01-31" }, null), "2027-01-31");
  assert.equal(lumpPayOn({ payRule: "on_date", payOn: null }, "2026-12-10"), null);
  assert.equal(lumpPayOn({ payRule: "after_release", payOn: null }, "2026-12-10"), "2027-01-31");
  assert.equal(lumpPayOn({ payRule: "after_release", payOn: null }, null), null);
});

test("行の状態：実績が無ければ元の状態、実績 → 計算書 → 支払済み", () => {
  assert.equal(rowState({ eventId: null, documentId: null, paymentStatus: null }, "planned"), "planned");
  assert.equal(rowState({ eventId: null, documentId: null, paymentStatus: null }, "date_wait"), "date_wait");
  assert.equal(rowState({ eventId: 3, documentId: null, paymentStatus: null }, "planned"), "recorded");
  assert.equal(rowState({ eventId: 3, documentId: 9, paymentStatus: "planned" }, "planned"), "issued");
  assert.equal(rowState({ eventId: 3, documentId: 9, paymentStatus: "paid" }, "planned"), "paid");
});

test("一括の回の見出し：媒体と回", () => {
  assert.equal(lumpLineLabel("紙", 1), "一括許諾料（紙・1回目）");
  assert.equal(lumpLineLabel("電子", 2), "一括許諾料（電子・2回目）");
});

test("共著の取り分：受取人の計算書がそろうまでは「実績あり」のまま（1 人目で計算書にしない）", () => {
  assert.equal(rowState({ eventId: 3, documentId: 9, paymentStatus: "planned", payeesDone: false }, "planned"), "recorded");
  assert.equal(rowState({ eventId: 3, documentId: 9, paymentStatus: "paid", payeesDone: false }, "planned"), "recorded");
  assert.equal(rowState({ eventId: 3, documentId: 9, paymentStatus: null, payeesDone: true }, "planned"), "issued");
  assert.equal(rowState({ eventId: null, documentId: null, paymentStatus: null, payeesDone: false }, "planned"), "planned");
  assert.deepEqual(rowPayees(undefined), []);
  assert.deepEqual(rowPayees({ required: [{ partyId: 1, name: "土屋" }, { partyId: 2, name: "神保" }], issued: [1], documentIds: [9] }),
    [{ partyId: 1, name: "土屋", issued: true }, { partyId: 2, name: "神保", issued: false }]);
});
