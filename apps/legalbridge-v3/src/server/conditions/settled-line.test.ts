import test from "node:test";
import assert from "node:assert/strict";
import { behindLine, foldSettled, lateEventWarning, settledEventWarnings, settledLines, type SettledLine } from "./settled-line.js";
import { FakeDatabase } from "../core/fake-db.js";

const line: SettledLine = { throughOn: "2026-09-30", mode: "interim", documentId: 5, documentNo: "ARC-MOU-2026-0001" };

test("線の内側か（その日を含む）", () => {
  assert.equal(behindLine(line, "2026-09-30"), true);
  assert.equal(behindLine(line, "2026-10-01"), false);
  assert.equal(behindLine(undefined, "2026-01-01"), false);
  assert.match(lateEventWarning(line, "2026-09-15"), /2026-09-30 までは ARC-MOU-2026-0001 で清算済み.*中間清算/);
});

test("支払文書処理の回：線より前で済んでいない回だけ清算済みに畳む", () => {
  const row = (conditionId: number, closingOn: string | null, step: string, eventOn: string | null = null) =>
    ({ conditionId, closingOn, eventOn, step, state: "実績待ち", lateDays: 30 });
  const rows = foldSettled([row(1, "2026-09-30", "event"), row(1, "2026-10-31", "event"), row(1, "2026-08-31", "done"),
                            row(2, "2026-09-30", "event"), row(1, null, "document", "2026-09-01")], new Map([[1, line]]));
  assert.deepEqual(rows.map((r) => [r.step, r.lateDays]), [["done", 0], ["event", 30], ["done", 30], ["event", 30], ["done", 0]]);
  assert.match(rows[0].state, /清算済み（ARC-MOU-2026-0001・2026-09-30まで）/);
  // 支払の立った回は畳まない（別に払う）。清算金の支払に入った回は畳む
  const paid = foldSettled([{ ...row(1, "2026-08-31", "document"), paymentId: 3 }, { ...row(1, null, "document", "2026-09-15"), paymentId: 9 }],
    new Map([[1, { ...line, paymentIds: [9] }]]));
  assert.deepEqual(paid.map((r) => r.step), ["document", "done"]);
  assert.equal(rows[2].state, "実績待ち");
});

test("270 が無い DB では線は無い", async () => {
  const db = new FakeDatabase(() => [{ ok: false }]);
  assert.equal((await settledLines(db, [1])).size, 0);
  assert.equal(db.all("condition_settlements s").length, 0);
});

test("発行の警告：線より前の実績と、清算後の追加を分けて言う", async () => {
  const db = new FakeDatabase((t) => {
    if (t.includes("to_regclass")) return [{ ok: true }];
    if (t.includes("FROM condition_events e WHERE e.id = ANY")) {
      return [{ id: 1, condition_id: 7, occurred_on: "2026-09-15", late: false },
              { id: 2, condition_id: 7, occurred_on: "2026-09-20", late: true },
              { id: 3, condition_id: 7, occurred_on: "2026-10-15", late: false },
              { id: 4, condition_id: 7, occurred_on: "2026-08-31", late: false, payment_id: 40 },
              { id: 5, condition_id: 7, occurred_on: "2026-09-01", late: false, payment_id: 90 }];
    }
    if (t.includes("JOIN LATERAL")) return [{ id: 7, through_on: "2026-09-30", mode: "interim", document_id: 5, document_no: "ARC-MOU-2026-0001", payment_ids: [90] }];
    return [];
  });
  const w = await settledEventWarnings(db, [1, 2, 3, 4, 5]);
  assert.equal(w.length, 2);
  // 4 は清算の前から自分の支払がある（別に払う）ので言わない。5 は清算金の支払に入っている
  assert.match(w[0], /実績 2 件（2026-09-01・2026-09-15）は ARC-MOU-2026-0001 で 2026-09-30 まで清算済み.*二重/);
  assert.match(w[1], /清算後の追加の実績 1 件（2026-09-20）/);
  assert.deepEqual(await settledEventWarnings(db, []), []);
});
