import { test } from "node:test";
import assert from "node:assert/strict";
import { docStatusRows, jstParts, moneySummary } from "./WorkOverview.js";

test("書類の状況：まとまりごとに 下書き・未送付・署名待ち・済み。退いた版・無効は数えない", () => {
  const rows = docStatusRows([
    { templateKey: "individual_license_terms_v5", phase: "sent", receivedAt: null },
    { templateKey: "sublicense_consent", phase: "sent", receivedAt: null },
    { templateKey: "sublicense_consent", phase: "sent", receivedAt: "2026-12-05" },
    { templateKey: "sublicense_notice", phase: "draft", receivedAt: null },
    { templateKey: "royalty_statement", phase: "decided", receivedAt: null },
    { templateKey: "royalty_statement", phase: "void", receivedAt: null }
  ]);
  assert.deepEqual(rows.map((r) => [r.label, r.draft, r.decided, r.awaiting, r.done]), [
    ["契約書・条件書", 0, 0, 0, 1], ["通知書・承諾書", 1, 0, 1, 1], ["許諾料の計算書", 0, 1, 0, 0]
  ]);
});

test("お金：入金・作者への許諾料・当社に残る、作者への未払・期日超過・直近 12 か月の支払済み", () => {
  const m = moneySummary({ money: [
    { outId: 1, received: 100000, byAuthor: { 5: 30000, 6: 10000 }, open: 1 },
    { outId: 2, received: 50000, byAuthor: { 5: 5000 }, open: 0 }
  ] }, [
    { direction: "out", status: "planned", amount: 30000, dueOn: "2026-11-30", paidOn: null },
    { direction: "out", status: "approved", amount: 5000, dueOn: "2027-01-31", paidOn: null },
    { direction: "out", status: "paid", amount: 7000, dueOn: null, paidOn: "2026-06-01" },
    { direction: "out", status: "paid", amount: 9000, dueOn: null, paidOn: "2025-06-01" },
    { direction: "out", status: "canceled", amount: 1, dueOn: "2026-01-01", paidOn: null },
    { direction: "in", status: "planned", amount: 99, dueOn: "2026-01-01", paidOn: null }
  ], "2026-12-09");
  assert.deepEqual([m.received, m.royalty, m.remain, m.open], [150000, 45000, 105000, 1]);
  assert.deepEqual(m.unpaid, { count: 2, amount: 35000 });
  assert.deepEqual(m.overdue, { count: 1, amount: 30000 });
  assert.deepEqual(m.paid, { count: 1, amount: 7000 });
});

test("経過の日時は日本時間", () => {
  assert.deepEqual(jstParts("2026-12-08T16:30:00Z"), { day: "2026-12-09", time: "01:30" });
});
