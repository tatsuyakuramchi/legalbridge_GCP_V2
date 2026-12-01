import test from "node:test";
import assert from "node:assert/strict";
import { calendarDays, periodicLinesFor } from "./write-service.js";

test("暦の日数は両端を含む", () => {
  assert.equal(calendarDays("2026-12-01", "2026-12-20"), 20);
  assert.equal(calendarDays("2026-12-01", "2026-12-01"), 1);
  assert.equal(calendarDays("2027-02-01", "2027-02-28"), 28);
  assert.equal(calendarDays("2026-12-02", "2026-12-01"), 0);
});

test("定期払いの単位：月（何か月ごと）・半期・日（日額 × 暦の日数。端の月は日割り）・任意の区間", () => {
  const base = { mode: "periodic" as const, periodicFrom: "2026-12-11", periodicTo: "2027-02-10" };
  assert.equal(periodicLinesFor({ ...base, everyMonths: 1 }, 35000, "保守").length, 2, "指定なしは月（今までどおり）");
  const half = periodicLinesFor({ mode: "periodic", periodicFrom: "2026-04-01", periodicTo: "2027-03-31", periodUnit: "half_year" }, 900000, "顧問");
  assert.deepEqual(half.map((l) => [l.serviceFrom, l.serviceTo, l.plannedAmount]),
    [["2026-04-01", "2026-09-30", 900000], ["2026-10-01", "2027-03-31", 900000]]);
  const day = periodicLinesFor({ ...base, periodUnit: "day" }, 30000, "現場");
  assert.deepEqual(day.map((l) => [l.serviceFrom, l.serviceTo, l.plannedAmount]),
    [["2026-12-11", "2027-01-10", 31 * 30000], ["2027-01-11", "2027-02-10", 31 * 30000]]);
  const range = periodicLinesFor({ mode: "periodic", periodUnit: "range",
    ranges: [{ from: "2026-12-01", to: "2027-01-15" }, { from: "2027-02-01", to: "2027-02-10" }, { from: "2027-03-02", to: "2027-03-01" }] }, 200000, "イベント");
  assert.deepEqual(range.map((l) => [l.seq, l.serviceFrom, l.serviceTo, l.plannedAmount, l.dueOn]),
    [[1, "2026-12-01", "2027-01-15", 200000, "2027-01-15"], [2, "2027-02-01", "2027-02-10", 200000, "2027-02-10"]], "終了が開始より前の区間は捨てる");
});
