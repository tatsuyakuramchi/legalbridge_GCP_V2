import test from "node:test";
import assert from "node:assert/strict";
import { FakeDatabase } from "../core/fake-db.js";
import { DailyTaskRepository } from "./repository.js";
import type { IntakeRepository } from "../intake/repository.js";

const intake = (conditionIds: number[]) => ({
  find: async () => ({ request: { id: 3 }, conditions: conditionIds.map((id) => ({ id })) })
}) as unknown as IntakeRepository;
const taskRow = { id: 9, title: "発注", status: "todo", request_id: 3, request_no: "REQ-1", source: "manual", source_payload: {} };

test("デイリータスク：作業の条件が載っている発注台帳と、まだ台帳に載っていない条件を返す", async () => {
  const db = new FakeDatabase((t) => {
    if (t.includes("FROM tasks t")) return [taskRow];
    if (t.includes("to_regclass('v3.orders')")) return [{ t: "v3.orders" }];
    if (t.includes("FROM orders o LEFT JOIN parties")) return [{ id: 5, order_no: "ARC-PO-2026-0100", title: "背景美術", state: "drafting", party: "みなと工房", lines: 1, open_count: 2 }];
    if (t.includes("SELECT l.condition_id FROM order_lines")) return [{ condition_id: 11 }];
    return undefined;
  });
  const r = await new DailyTaskRepository(db, intake([11, 12])).find(9);
  assert.deepEqual(r.orders, [{ id: 5, orderNo: "ARC-PO-2026-0100", title: "背景美術", state: "drafting", counterparty: "みなと工房", lines: 1, openCount: 2 }]);
  assert.deepEqual(r.freeConditionIds, [12], "台帳に載っている条件 11 は除く");
  assert.deepEqual(db.find("FROM orders o LEFT JOIN parties")!.params, [[11, 12]]);
});

test("デイリータスク：発注台帳の表がまだ無い（移行前）なら台帳は空で、条件はそのまま。条件が無ければ問い合わせない", async () => {
  const db = new FakeDatabase((t) => {
    if (t.includes("FROM tasks t")) return [taskRow];
    if (t.includes("to_regclass('v3.orders')")) return [{ t: null }];
    return undefined;
  });
  const r = await new DailyTaskRepository(db, intake([11])).find(9);
  assert.deepEqual([r.orders, r.freeConditionIds], [[], [11]]);
  const none = new FakeDatabase((t) => (t.includes("FROM tasks t") ? [taskRow] : undefined));
  const e = await new DailyTaskRepository(none, intake([])).find(9);
  assert.deepEqual([e.orders, e.freeConditionIds], [[], []]);
  assert.equal(none.find("to_regclass"), undefined);
});
