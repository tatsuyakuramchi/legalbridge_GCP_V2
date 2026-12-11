import test from "node:test";
import assert from "node:assert/strict";
import { FakeDatabase } from "../core/fake-db.js";
import { DocumentRoleApplyService, pickTarget, reasonOf } from "./role-apply.js";

const A = { id: 1, agreementNo: "ARC-SVC-2025-0001", title: "基本契約" };
const B = { id: 2, agreementNo: "ARC-SVC-2025-0002", title: "基本契約" };

test("当てる契約：選び直し → 文書の契約 → 条件の契約（1 本なら）", () => {
  assert.equal(pickTarget(B, A, [A]).target, B);
  assert.equal(pickTarget(null, A, [B]).target, A, "文書を契約に繋いだのは人の判断なので、条件より先に見る");
  assert.equal(pickTarget(null, null, [A]).target, A);
  const two = pickTarget(null, null, [A, B]);
  assert.equal(two.target, null, "2 本に分かれたら勝手に選ばない");
  assert.equal(two.candidates.length, 2);
});

test("理由に文書番号と件名を入れる（契約の更新履歴から文書を辿れる）", () => {
  assert.equal(reasonOf({ id: 7, documentNo: "ARC-MOU-2026-0001", title: "合意解約書" }, { role: "termination", note: null }),
    "ARC-MOU-2026-0001「合意解約書」（終了）に基づく");
  assert.equal(reasonOf({ id: 7, documentNo: null, title: null }, { role: "non_renewal", note: "先方から通知" }),
    "#7（不更新）に基づく：先方から通知");
});

const db = (doc: Record<string, unknown>, role: Record<string, unknown> | null, table = true) =>
  new FakeDatabase((t) => {
    if (t.includes("to_regclass('v3.document_roles')")) return [{ ok: table }];
    if (t.includes("FROM documents WHERE id")) return [doc];
    if (t.includes("FROM document_roles")) return role ? [role] : [];
    return [];
  });
const issued = { id: 7, document_no: "ARC-MOU-2026-0001", status: "issued", agreement_id: null, storage_url: null, title: "覚書" };

test("下見は断る理由を返し、確定は同じ理由で投げる。どちらも書かずに戻す", async () => {
  const database = db({ ...issued, status: "draft" }, { role: "termination", effective_on: "2026-12-31", params: {}, note: null, applied_at: null });
  const svc = new DocumentRoleApplyService(database);
  const p = await svc.preview(7, "termination", {}, "a");
  assert.match(p.refused ?? "", /決定済みの文書だけ/);
  await assert.rejects(() => svc.apply(7, "termination", {}, "a"), /決定済みの文書だけ/);
  assert.equal(database.find("COMMIT"), undefined);
  assert.ok(database.all("ROLLBACK").length >= 2);
  assert.equal(database.find("UPDATE document_roles"), undefined);
});

test("反映済み・記録だけの役割は断る。中間清算は 270 が要る", async () => {
  const applied = await new DocumentRoleApplyService(db(issued,
    { role: "termination", effective_on: "2026-12-31", params: {}, note: null, applied_at: new Date("2026-12-01T00:00:00Z") }))
    .preview(7, "termination", {}, "a");
  assert.match(applied.refused ?? "", /反映済み/);
  // 中間清算は 270（清算済みの線の台帳）が無ければ流すよう言う（偽の DB には表が無い）
  await assert.rejects(() => new DocumentRoleApplyService(db(issued,
    { role: "settlement", effective_on: "2026-09-30", params: { settlement: { mode: "interim", amount: 0 } }, note: null, applied_at: null }))
    .preview(7, "settlement", {}, "a"), /270_condition_settlements/);
  const amend = await new DocumentRoleApplyService(db(issued,
    { role: "amendment", effective_on: null, params: {}, note: null, applied_at: null }))
    .preview(7, "amendment", {}, "a");
  assert.match(amend.refused ?? "", /記録だけ/);
});

test("当てる契約が見つからなければ断る（文書にも条件にも契約が無い）", async () => {
  const p = await new DocumentRoleApplyService(db(issued,
    { role: "non_renewal", effective_on: "2026-12-01", params: {}, note: null, applied_at: null }))
    .preview(7, "non_renewal", {}, "a");
  assert.match(p.refused ?? "", /当てる契約が見つかりません/);
});

test("文書に無い役割・269 の無い環境は投げる", async () => {
  await assert.rejects(() => new DocumentRoleApplyService(db(issued, null)).preview(7, "termination", {}, "a"), /役割「終了」はありません/);
  await assert.rejects(() => new DocumentRoleApplyService(db(issued, null, false)).preview(7, "termination", {}, "a"), /269/);
});
