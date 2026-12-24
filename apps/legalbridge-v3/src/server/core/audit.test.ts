import test from "node:test";
import assert from "node:assert/strict";
import { FakeDatabase } from "./fake-db.js";
import { recordAudit } from "./audit.js";

test("監査記録は actor・action・対象・詳細を1件の INSERT として残す", async () => {
  const db = new FakeDatabase();
  await recordAudit(db, {
    actor: "user@example.test",
    action: "document.issue",
    targetType: "document",
    targetId: 42,
    idempotencyKey: "document.issue:42:v1",
    detail: { documentNo: "DOC-0042", channel: "manual" },
    occurredAt: "2026-12-24T03:00:00.000Z"
  });

  assert.equal(db.queries.length, 1);
  const q = db.queries[0]!;
  assert.match(q.text, /^\s*INSERT INTO audit_events/);
  assert.match(q.text, /ON CONFLICT \(idempotency_key\) DO NOTHING/);
  assert.deepEqual(q.params, [
    "user@example.test",
    "document.issue",
    "document",
    42,
    "document.issue:42:v1",
    JSON.stringify({ documentNo: "DOC-0042", channel: "manual" }),
    "2026-12-24T03:00:00.000Z"
  ]);
});

test("省略可能な対象ID・冪等キー・詳細・発生日時は安全な既定値で渡す", async () => {
  const db = new FakeDatabase();
  await recordAudit(db, {
    actor: "system",
    action: "quality.scan",
    targetType: "data_quality_scan"
  });

  const q = db.queries[0]!;
  assert.deepEqual(q.params, ["system", "quality.scan", "data_quality_scan", null, null, "{}", null]);
  assert.match(q.text, /COALESCE\(\$7::timestamptz, now\(\)\)/);
});

test("監査記録関数は追記のみで、更新・削除を発行しない", async () => {
  const db = new FakeDatabase();
  await recordAudit(db, {
    actor: "user@example.test",
    action: "payment.allocate",
    targetType: "payment",
    targetId: 7
  });

  assert.equal(db.queries.length, 1);
  assert.match(db.queries[0]!.text, /^\s*INSERT\s/i);
  assert.doesNotMatch(db.queries[0]!.text, /\b(?:UPDATE|DELETE)\b/i);
  assert.match(db.queries[0]!.text, /ON CONFLICT \(idempotency_key\) DO NOTHING/);
});
