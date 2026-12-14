import test from "node:test";
import assert from "node:assert/strict";
import { appliedSummary, arrearsChoices, blankRole, canApplyNow, canCancel, draftOf, rolesPayload, type StoredRole } from "./DocumentRoles.js";
import { settledThroughLabel } from "./labels.js";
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

test("期間変更は範囲（契約の終了日／条件の終了日だけ）を持つ", () => {
  const [p] = rolesPayload([{ ...blankRole("term_change"), scope: "conditions", newEnd: "2028-03-31", effectiveOn: "2026-12-15" }]);
  const [n] = normalizeRoles([p]);
  assert.equal(n.params?.scope, "conditions");
  assert.equal(n.params?.newEnd, "2028-03-31");
  assert.equal(normalizeRoles([{ role: "term_change", params: { newEnd: "2028-03-31" } }])[0].params?.scope, "whole");
});

test("反映済みの要約：何を作り、どこに当てたか", () => {
  const base = { effectiveOn: "2026-12-31", note: null, appliedAt: "2026-12-11T01:00:00Z", params: {} } as const;
  assert.equal(appliedSummary({ ...base, role: "termination",
    appliedRef: { agreementNo: "ARC-SVC-2025-0001", on: "2026-12-31", scope: "whole", terminationNo: "ARC-SVC-2025-0001-T01" } }, "終了"),
    "終了：2026-12-11 に反映。ARC-SVC-2025-0001 を 2026-12-31 で解除（解除合意 ARC-SVC-2025-0001-T01）");
  assert.match(appliedSummary({ ...base, role: "term_change",
    appliedRef: { scope: "conditions", newEnd: "2028-03-31", conditions: [{}, {}] } }, "期間変更"), /条件 2 本の終了日を 2028-03-31 に/);
});

test("未払金の清算：税込の書き方と、反映の画面で残した扱いを保存し直しても消さない", () => {
  const stored: StoredRole = {
    role: "settlement", effectiveOn: "2026-12-01", note: null, appliedAt: null,
    params: { settlement: { mode: "arrears", amount: 1100, amountBasis: "gross", direction: "out",
                            items: [{ paymentId: 3, action: "waive" }], offset: true } }
  };
  const [p] = rolesPayload([{ ...draftOf(stored), note: "直した" }]);
  const [n] = normalizeRoles([p]);
  assert.equal(n.params?.settlement?.amountBasis, "gross");
  assert.deepEqual(n.params?.settlement?.items, [{ paymentId: 3, eventId: null, action: "waive" }]);
  assert.equal(n.params?.settlement?.offset, true);
  assert.equal(canApplyNow(stored), true);
  assert.equal(canApplyNow({ ...stored, params: { settlement: { mode: "interim" } } }), true);
  assert.equal(canApplyNow({ role: "amendment", params: {} }), false);
});

test("未払の扱いを API の形に（減額は額を添える）", () => {
  const rows = [
    { key: "p:3", action: "pay", payNet: 1000 }, { key: "e:9", action: "pay", payNet: 500 }
  ] as Parameters<typeof arrearsChoices>[0];
  assert.deepEqual(arrearsChoices(rows, { "p:3": { action: "reduce", amount: "1,000" }, "e:9": { action: "waive", amount: "" } }),
    [{ paymentId: 3, action: "reduce", amount: 1000 }, { eventId: 9, action: "waive" }]);
});

test("未払金の清算の反映済み 1 行", () => {
  const s = appliedSummary({
    role: "settlement", effectiveOn: "2026-12-01", note: null, params: {}, appliedAt: "2026-12-01T03:00:00Z",
    appliedRef: { mode: "arrears", canceled: ["PAY-1", "PAY-2"], created: [{ offsetPaidOn: "2026-12-01" }, { offsetPaidOn: "2026-12-01" }, {}],
                  totals: [{ currency: "JPY", net: 700 }] }
  }, "清算（未払金）");
  assert.match(s, /支払 2 本を取り消し、3 本を立てた（うち相殺で決済 2 本）。差額 JPY 当社が払う 700/);
});

test("中間・最終清算の反映済み 1 行", () => {
  const base = { role: "settlement" as const, effectiveOn: "2026-09-30", note: null, params: {}, appliedAt: "2026-12-11T03:00:00Z" };
  assert.match(appliedSummary({ ...base, appliedRef: { mode: "interim", throughOn: "2026-09-30", amount: 500000, paymentNo: "PAY-2026-00010", conditions: [{}, {}] } }, "清算（中間）"),
    /条件 2 本を 2026-09-30 まで清算済みに。清算金 500,000（PAY-2026-00010）$/);
  assert.match(appliedSummary({ ...base, appliedRef: { mode: "final", throughOn: "2026-12-31", amount: 0, paymentNo: null, conditions: [{}] } }, "清算（最終）"),
    /清算金 0（支払なし）。条件を完了扱いに$/);
});

test("取り消せるのは反映済みの中間・最終清算だけ", () => {
  const base: StoredRole = { role: "settlement", effectiveOn: null, note: null, params: {}, appliedAt: "2026-12-11T00:00:00Z", appliedRef: { mode: "interim" } };
  assert.equal(canCancel(base), true);
  assert.equal(canCancel({ ...base, appliedRef: { mode: "final" } }), true);
  assert.equal(canCancel({ ...base, appliedRef: { mode: "arrears" } }), false);
  assert.equal(canCancel({ ...base, appliedAt: null }), false);
  assert.equal(canCancel({ ...base, role: "termination" }), false);
});

test("進み具合の札に添える清算済みの線", () => {
  assert.equal(settledThroughLabel("2026-09-30", false, 2026), "・9/30まで清算済み");
  assert.equal(settledThroughLabel("2025-03-31", true, 2026), "・〜2025/3/31清算済");
  assert.equal(settledThroughLabel("", false, 2026), "");
});
