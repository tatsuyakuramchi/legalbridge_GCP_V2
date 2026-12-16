import test from "node:test";
import assert from "node:assert/strict";
import { remakePayments } from "./remake-payment.js";

/** 問い合わせに決まった行を返すだけの偽の DB。 */
const db = (unpaid: Array<Record<string, unknown>>, printedDue: string | null) => ({
  async query(sql: string) {
    if (sql.includes("FROM statements s")) return { rows: unpaid };
    if (sql.includes("rendered_values")) return { rows: [{ due_on: printedDue }] };
    return { rows: [] };
  }
}) as never;

test("元の計算書に未払の支払が無ければ、何もしない", async () => {
  const calls: string[] = [];
  const r = await remakePayments(db([], null), {
    cancel: async () => { calls.push("cancel"); }, createFromStatementDocument: async () => { calls.push("create"); return {}; }
  }, { oldDocumentIds: [1], newDocumentId: 2, newDocumentNo: "ARC-ROY-2026-0001-R2" }, "t");
  assert.equal(r, null);
  assert.deepEqual(calls, []);
});

test("未払の支払を取り消して、新しい版で立て直す。紙に期日が無ければ元の期日を引き継ぐ", async () => {
  const calls: unknown[] = [];
  const pay = {
    cancel: async (id: number, reason: string) => { calls.push(["cancel", id, reason]); },
    createFromStatementDocument: async (id: number, _a: string, o?: { dueOn?: string | null }) => {
      calls.push(["create", id, o]); return { paymentNo: "PAY-2", amount: 17600, dueOn: o?.dueOn ?? "2027-01-31" };
    }
  };
  const unpaid = [{ id: 7, payment_no: "PAY-1", amount: 8000, status: "planned", due_on: "2026-12-20" },
                  { id: 8, payment_no: "PAY-3", amount: 500, status: "approved", due_on: "2026-12-10" }];
  const r = await remakePayments(db(unpaid, null), pay, { oldDocumentIds: [1], newDocumentId: 2, newDocumentNo: "X-R2" }, "t");
  assert.deepEqual(calls.map((c) => (c as unknown[]).slice(0, 2)), [["cancel", 7], ["cancel", 8], ["create", 2]]);
  assert.deepEqual((calls[2] as unknown[])[2], { dueOn: "2026-12-10" });
  assert.deepEqual(r?.canceled.map((p) => p.paymentNo), ["PAY-1", "PAY-3"]);
  assert.deepEqual(r?.created, { paymentNo: "PAY-2", amount: 17600, dueOn: "2026-12-10" });
  assert.equal(r?.error, null);

  // 新しい紙に期日が印字してあれば、それに任せる（期日を渡さない）。
  calls.length = 0;
  await remakePayments(db(unpaid, "2027-01-15"), pay, { oldDocumentIds: [1], newDocumentId: 2, newDocumentNo: "X-R2" }, "t");
  assert.deepEqual((calls[2] as unknown[])[2], {});
});

test("立て直しに失敗したら、取り消した支払と理由を返す（決定は成り立っている）", async () => {
  const r = await remakePayments(db([{ id: 7, payment_no: "PAY-1", amount: 8000, status: "planned", due_on: null }], null), {
    cancel: async () => undefined,
    createFromStatementDocument: async () => { throw new Error("相手先が1件に決まりません"); }
  }, { oldDocumentIds: [1], newDocumentId: 2, newDocumentNo: null }, "t");
  assert.equal(r?.canceled.length, 1);
  assert.equal(r?.created, null);
  assert.equal(r?.error, "相手先が1件に決まりません");
});
