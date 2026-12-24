import test from "node:test";
import assert from "node:assert/strict";
import { dueStatus, matchesOrderReview, receiptsOf, historyEvents } from "./OrderReview.js";
import type { OrderEvent, OrderSummary } from "../server/orders/service.js";

const day = "2026-12-27";
const summary: OrderSummary = {
  id: 1, orderNo: "PO-1", title: "発注", style: "evolving", state: "active",
  counterparty: null, matterId: null, lineCount: 2, openCount: 1, nextDue: "2026-12-26",
  revisions: 1, updatedAt: "2026-12-27", intl: false
};

test("確定予定日の表示は年月をまたぐ7暦日、当日、未設定を区別する", () => {
  assert.equal(dueStatus(null, day), "missing");
  assert.equal(dueStatus("2026-12-26", day), "overdue");
  assert.equal(dueStatus(day, day), "soon");
  assert.equal(dueStatus("2027-01-03", day), "soon");
  assert.equal(dueStatus("2027-01-04", day), "later");
});

test("点検対象は取得済みで進行中の台帳だけ、未定のない行や完了・無効を除く", () => {
  assert.equal(matchesOrderReview(summary, "all", day), true);
  assert.equal(matchesOrderReview(summary, "overdue", day), true);
  assert.equal(matchesOrderReview(summary, "open", day), true);
  assert.equal(matchesOrderReview(summary, "drafting", day), false);
  assert.equal(matchesOrderReview({...summary, state: "drafting"}, "drafting", day), true);
  for (const state of ["closed", "void"] as const) {
    assert.equal(matchesOrderReview({...summary, state}, "overdue", day), false);
    assert.equal(matchesOrderReview({...summary, state}, "open", day), false);
  }
  assert.equal(matchesOrderReview({...summary, openCount: 0}, "overdue", day), false);
  assert.equal(matchesOrderReview({...summary, nextDue: null}, "missing", day), true);
  assert.equal(matchesOrderReview({...summary, nextDue: null}, "overdue", day), false);
  assert.equal(matchesOrderReview({...summary, nextDue: day}, "soon", day), true);
});

const evt = (id: number, type: OrderEvent["type"], status: OrderEvent["status"] = "active", conditionId: number | null = 8): OrderEvent => ({
  id, type, status, conditionId, label: type, occurredOn: day, actor: null, via: "manual", detail: { receiptOn: day, payOn: "2027-01-31" }
});
const events = [
  evt(8, "final_notice", "void"), evt(7, "deemed_receipt"), evt(6, "final_notice"),
  evt(5, "submission", "active", 9), evt(4, "final_notice", "active", null), evt(3, "extend"),
  evt(2, "issue"), evt(1, "consult_request"), evt(0, "note")
];

test("受領記録は元の並びの最初の有効記録のみ、提出・無効は受領としない。支払期日は既存値", () => {
  const map = receiptsOf(events);
  assert.equal(map.size, 1);
  assert.equal(map.get(8), events[1]);
  assert.equal(map.get(8)?.detail.payOn, "2027-01-31");
  assert.equal(map.has(9), false);
});

test("経過の既定は全件、絞り込み後も順序と無効の証跡を保つ", () => {
  assert.equal(historyEvents(events, "all"), events);
  assert.deepEqual(historyEvents(events, "receipt").map(e => e.id), [8,7,6,5,4]);
  assert.deepEqual(historyEvents(events, "confirm").map(e => e.id), [3]);
  assert.deepEqual(historyEvents(events, "issue").map(e => e.id), [2]);
  assert.deepEqual(historyEvents(events, "consult").map(e => e.id), [1]);
  assert.deepEqual(historyEvents(events, "void").map(e => e.id), [8]);
});
