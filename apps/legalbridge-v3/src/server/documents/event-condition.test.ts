import test from "node:test";
import assert from "node:assert/strict";
import { conditionOfEvent, deliveryLinesFrom } from "./template-context.js";

test("改訂前の版に付いた実績は、同じ系列の条件の仕様で明細を出す（先頭の条件に落とさない）", () => {
  const conditions = [1, 2, 3].map((id) => ({ id, seriesId: id, name: `品目${id}`, spec: `仕様${id}`, kind: "service", contractForm: "請負" }));
  // 実績は旧版（101〜103）に付いている。系列は新しい版と同じ。
  const events = [1, 2, 3].map((id) => ({ id: 10 + id, conditionId: 100 + id, seriesId: id, deliveredOn: "2026-11-30",
                                          actualAmount: id * 1000, deliverable: "" }));
  const lines = deliveryLinesFrom({ conditions, condition: conditions[0], events });
  assert.deepEqual(lines.map((l) => l.spec), ["仕様1", "仕様2", "仕様3"]);
  assert.deepEqual(lines.map((l) => l.item_name), ["品目1", "品目2", "品目3"]);
});

test("条件が複数あって当てられない実績は、先頭の条件の中身を使わない", () => {
  const conditions = [{ id: 1, seriesId: 1, spec: "A" }, { id: 2, seriesId: 2, spec: "B" }];
  assert.deepEqual(conditionOfEvent({ conditions, condition: conditions[0] }, { conditionId: 9, seriesId: 9 }), {});
  assert.equal(conditionOfEvent({ conditions: [conditions[0]], condition: conditions[0] }, { conditionId: 9 }).spec, "A");
});
