import test from "node:test";
import assert from "node:assert/strict";
import { FakeDatabase } from "../core/fake-db.js";
import { DocumentRepository } from "./repository.js";

test("一緒に添える文書：相手先か、この文書が載っている基本契約（発注書の親・発注台帳で選んだもの）のどちらかで当てる", async () => {
  const db = new FakeDatabase(() => []);
  await new DocumentRepository(db).list({ relatedTo: 5, partyId: 7, status: "issued" });
  const q = db.find("FROM documents d")!;
  assert.match(q.text, /d\.agreement_id IN \(\s*SELECT a\.parent_id FROM documents x JOIN agreements a/);
  assert.match(q.text, /SELECT o\.agreement_id FROM documents x JOIN orders o ON o\.id = x\.order_id/);
  assert.match(q.text, /\(d\.agreement_id IN [\s\S]* OR \(COALESCE\(pp\.id, v\.counterparty_id\)/, "相手先とは「または」");
  assert.deepEqual(q.params.slice(0, 3), ["issued", 5, 7]);
  // 相手先だけでも今までどおり。
  const only = new FakeDatabase(() => []);
  await new DocumentRepository(only).list({ partyId: 7 });
  assert.doesNotMatch(only.find("FROM documents d")!.text, /JOIN orders o/);
});
