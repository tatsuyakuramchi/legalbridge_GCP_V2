import test from "node:test";
import assert from "node:assert/strict";
import { blankRole, draftOf, rolesPayload, type StoredRole } from "./DocumentRoles.js";
import { normalizeRoles } from "../server/documents/roles.js";
import { sameRole } from "../server/documents/role-store.js";

test("画面の行をサーバが読める形にする（中間清算は基準日＝清算済みの線）", () => {
  const [p] = rolesPayload([{ ...blankRole("settlement"), mode: "interim", effectiveOn: "2026-09-30", amount: "1,200,000", direction: "out" }]);
  const [n] = normalizeRoles([p]);
  assert.equal(n.params?.settlement?.mode, "interim");
  assert.equal(n.params?.settlement?.throughOn, "2026-09-30");
  assert.equal(n.params?.settlement?.amount, 1200000);
});

test("金額が空なら未定のまま（0 と区別する）", () => {
  const [p] = rolesPayload([{ ...blankRole("settlement"), mode: "final" }]);
  assert.equal(normalizeRoles([p])[0].params?.settlement?.amount, undefined);
  const [z] = rolesPayload([{ ...blankRole("settlement"), mode: "final", amount: "0" }]);
  assert.equal(normalizeRoles([z])[0].params?.settlement?.amount, 0);
});

test("未払金の清算は基準日（清算済みの線）を持たない", () => {
  const [p] = rolesPayload([{ ...blankRole("settlement"), mode: "arrears", effectiveOn: "2026-12-15" }]);
  const [n] = normalizeRoles([p]);
  assert.equal(n.params?.settlement?.throughOn, undefined);
  assert.equal(n.effectiveOn, "2026-12-15");
});

test("反映済みの役割は読んだまま返す（サーバの『同じ中身か』に通る）", () => {
  const stored: StoredRole = {
    role: "termination", effectiveOn: "2026-12-31", note: null,
    params: { scope: "conditions", conditionIds: [5, 6] }, appliedAt: "2026-12-01T00:00:00Z"
  };
  const [p] = rolesPayload([{ ...draftOf(stored), note: "書き足し" }]);
  const [n] = normalizeRoles([p]);
  assert.ok(sameRole({ effectiveOn: stored.effectiveOn, params: stored.params }, n));
  assert.equal(n.note, "書き足し");
});

test("未反映の役割を読み直して保存しても中身は変わらない", () => {
  const stored: StoredRole = {
    role: "settlement", effectiveOn: "2026-09-30", note: null, appliedAt: null,
    params: { settlement: { mode: "interim", throughOn: "2026-09-30", amount: 0, direction: "in" } }
  };
  const [n] = normalizeRoles(rolesPayload([draftOf(stored)]));
  assert.ok(sameRole({ effectiveOn: stored.effectiveOn, params: stored.params }, n));
});
