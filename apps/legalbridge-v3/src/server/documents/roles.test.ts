import test from "node:test";
import assert from "node:assert/strict";
import { FakeDatabase } from "../core/fake-db.js";
import { normalizeRoles, roleBadge } from "./roles.js";
import { insertRoles, replaceRoles, rolesOf, sameRole } from "./role-store.js";

test("役割は空でも通る（付けない文書がほとんど）", () => {
  assert.deepEqual(normalizeRoles(undefined), []);
  assert.deepEqual(normalizeRoles(""), []);
  assert.deepEqual(normalizeRoles([]), []);
});

test("1 通に複数の役割（合意解約及び清算に関する覚書）", () => {
  const r = normalizeRoles([
    { role: "termination", effectiveOn: "2026-12-31", params: { scope: "whole" } },
    { role: "settlement", effectiveOn: "2026-12-31", params: { settlement: { mode: "final", amount: 120000, direction: "out" } } }
  ]);
  assert.deepEqual(r.map((x) => x.role), ["termination", "settlement"]);
  assert.equal(r[1].params?.settlement?.mode, "final");
  assert.equal(r[1].params?.settlement?.amount, 120000);
});

test("クエリで渡す JSON 文字列も読む（取込はファイルを生で受けるので、付随する値はクエリ）", () => {
  const r = normalizeRoles(JSON.stringify([{ role: "non_renewal", effectiveOn: "2026-10-01" }]));
  assert.equal(r[0].role, "non_renewal");
  assert.equal(r[0].effectiveOn, "2026-10-01");
});

test("知らない役割・重複・崩れた日付は断る", () => {
  assert.throws(() => normalizeRoles([{ role: "bogus" }]), /扱えません/);
  assert.throws(() => normalizeRoles([{ role: "other" }, { role: "other" }]), /重なっています/);
  assert.throws(() => normalizeRoles([{ role: "termination", effectiveOn: "2026/12/31" }]), /YYYY-MM-DD/);
  assert.throws(() => normalizeRoles("{"), /読めません/);
});

test("清算は型（最終・中間・未払金）が要る", () => {
  assert.throws(() => normalizeRoles([{ role: "settlement" }]), /清算の型/);
  assert.throws(() => normalizeRoles([{ role: "settlement", params: { settlement: { mode: "later" } } }]), /清算の型/);
});

test("中間清算：契約は続くので、基準日と清算金だけ持つ（未払はそのまま別に払う）", () => {
  const [r] = normalizeRoles([{ role: "settlement", effectiveOn: "2026-09-30",
    params: { conditionIds: [5, 5, 6], settlement: { mode: "interim", throughOn: "2026-09-30", amount: 0, currency: "jpy" } } }]);
  assert.equal(r.params?.settlement?.mode, "interim");
  assert.equal(r.params?.settlement?.throughOn, "2026-09-30");
  assert.equal(r.params?.settlement?.amount, 0, "0 は「債権債務なし」。空（未定）と区別する");
  assert.equal(r.params?.settlement?.currency, "JPY");
  assert.deepEqual(r.params?.conditionIds, [5, 6]);
  assert.equal(r.params?.settlement?.items, undefined, "未払の扱いは未払金の清算だけが持つ");
});

test("未払金の清算：1件ずつ 払う／減額／免除。減額は払う額が要る", () => {
  const [r] = normalizeRoles([{ role: "settlement", params: { settlement: {
    mode: "arrears", merge: true,
    items: [{ paymentId: 55, action: "pay" }, { paymentId: 56, action: "reduce", amount: 80000 }, { eventId: 901, action: "waive" }]
  } } }]);
  assert.equal(r.params?.settlement?.items?.length, 3);
  assert.equal(r.params?.settlement?.merge, true);
  assert.throws(() => normalizeRoles([{ role: "settlement", params: { settlement: {
    mode: "arrears", items: [{ paymentId: 56, action: "reduce" }] } } }]), /払う額/);
  assert.throws(() => normalizeRoles([{ role: "settlement", params: { settlement: {
    mode: "arrears", items: [{ action: "pay" }] } } }]), /支払か実績/);
  assert.throws(() => normalizeRoles([{ role: "settlement", params: { settlement: {
    mode: "final", amount: -1 } } }]), /0 以上/);
});

test("バッジは清算の型まで出す", () => {
  assert.equal(roleBadge({ role: "settlement", params: { settlement: { mode: "interim" } } }), "清算（中間）");
  assert.equal(roleBadge({ role: "settlement", params: { settlement: { mode: "arrears" } } }), "清算（未払金）");
  assert.equal(roleBadge({ role: "termination", params: {} }), "終了");
});

// ---- 台帳 ----

const withTable = (rows: Array<Record<string, unknown>> = [], doc: Record<string, unknown> = { id: 7, document_no: "ARC-MOU-2026-0001", status: "issued" }) =>
  new FakeDatabase((t) => {
    if (t.includes("to_regclass('v3.document_roles')")) return [{ ok: true }];
    if (t.includes("FROM documents WHERE id")) return [doc];
    if (t.includes("FROM document_roles")) return rows;
    return [];
  });

test("269 が無い環境：読むと空、付けると断る", async () => {
  const db = new FakeDatabase((t) => (t.includes("to_regclass") ? [{ ok: false }] : []));
  assert.deepEqual(await rolesOf(db, 7), []);
  await assert.rejects(() => insertRoles(db, 7, [{ role: "other" }], "a"), /269_document_roles\.sql/);
  await insertRoles(db, 7, [], "a"); // 付けないなら何もしない
});

test("入れ替え：未反映の役割だけ消して入れ直す", async () => {
  const db = withTable();
  await replaceRoles(db, 7, normalizeRoles([{ role: "termination", effectiveOn: "2026-12-31" }]), "legal@x");
  const del = db.find("DELETE FROM document_roles")!;
  assert.match(del.text, /applied_at IS NULL/);
  const ins = db.find("INSERT INTO document_roles")!;
  assert.deepEqual(ins.params.slice(0, 3), [7, "termination", "2026-12-31"]);
  assert.ok(db.find("INSERT INTO audit_events"));
});

const appliedTermination = {
  document_id: 7, role: "termination", effective_on: "2026-12-31", params: { scope: "whole" }, note: null,
  applied_at: new Date("2026-12-01T00:00:00Z"), applied_by: "legal@x", applied_ref: { terminationNo: "ARC-SVC-2026-0001-T01" }
};

test("反映済みの役割は外せない・中身を変えられない（解除合意の番号と食い違う）", async () => {
  await assert.rejects(() => replaceRoles(withTable([appliedTermination]), 7, [], "a"), /反映済みなので外せません/);
  await assert.rejects(() => replaceRoles(withTable([appliedTermination]), 7,
    normalizeRoles([{ role: "termination", effectiveOn: "2027-01-31", params: { scope: "whole" } }]), "a"), /直せません/);
});

test("反映済みの役割は同じ中身なら残し、備考だけ書き足せる。ほかの役割は足せる", async () => {
  const db = withTable([appliedTermination]);
  await replaceRoles(db, 7, normalizeRoles([
    { role: "termination", effectiveOn: "2026-12-31", params: { scope: "whole" }, note: "先方押印済み" },
    { role: "settlement", params: { settlement: { mode: "final" } } }
  ]), "a");
  const ins = db.all("INSERT INTO document_roles");
  assert.deepEqual(ins.map((q) => q.params[1]), ["settlement"], "反映済みの終了は入れ直さない");
  assert.deepEqual(db.find("UPDATE document_roles SET note")!.params, [7, "termination", "先方押印済み"]);
});

test("無効にした文書の役割は直せない", async () => {
  await assert.rejects(() => replaceRoles(withTable([], { id: 7, document_no: null, status: "void" }), 7, [], "a"), /無効/);
});

test("同じ中身かは、空の値と並び順を無視して比べる", () => {
  assert.ok(sameRole({ effectiveOn: "2026-12-31", params: { scope: "whole", conditionIds: undefined } as any },
    { role: "termination", effectiveOn: "2026-12-31", params: { scope: "whole" } }));
  assert.ok(!sameRole({ effectiveOn: null, params: {} }, { role: "termination", effectiveOn: "2026-12-31", params: {} }));
});
