import test from "node:test";
import assert from "node:assert/strict";
import { FakeDatabase } from "../core/fake-db.js";
import { MatterGridService } from "./grid-service.js";

test("発注台帳での進み具合：品目ごとの未定・提出・受領。無効の台帳は除き、2 つに載っていれば新しいほう", async () => {
  const db = new FakeDatabase((t) => t.includes("FROM order_lines l JOIN orders o") ? [{
    condition_id: 7, order_id: 6, order_no: "ARC-PO-2026-0005", state: "active", revision_no: 2, open_count: 2,
    next_due: "2026-12-08", extended: 1, submissions: 1, received_on: null, deemed: false, change_requests: 0
  }] : undefined);
  const got = await new MatterGridService(db).ledgers([7, 8]);
  assert.deepEqual(got.get(7), { orderId: 6, orderNo: "ARC-PO-2026-0005", state: "active", revisionNo: 2, open: 2,
    nextDue: "2026-12-08", extended: 1, submissions: 1, receivedOn: null, deemed: false, changeRequests: 0 });
  assert.equal(got.has(8), false);
  const q = db.find("FROM order_lines l JOIN orders o")!.text;
  assert.match(q, /o\.state <> 'void'/);
  assert.match(q, /ORDER BY l\.condition_id, o\.id DESC/);
});

test("台帳の表がまだ無い環境（226 の前）では、工程表は台帳なしで動く", async () => {
  const db = new FakeDatabase((t) => {
    if (t.includes("FROM order_lines l JOIN orders o")) throw Object.assign(new Error("relation does not exist"), { code: "42P01" });
    return undefined;
  });
  assert.equal((await new MatterGridService(db).ledgers([7])).size, 0);
  assert.equal((await new MatterGridService(db).ledgers([])).size, 0);
});
