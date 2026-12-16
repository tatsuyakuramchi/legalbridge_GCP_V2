import test from "node:test";
import assert from "node:assert/strict";
import { overlapGroups, retireBlockers, type OverlapDoc } from "./overlap.js";

const doc = (id: number, partyId: number, series: number[], issuedAt: string): OverlapDoc => ({
  id, documentNo: `D-${id}`, templateKey: "pub_license_terms_v5", label: "条件書", issuedAt, sentAt: null,
  partyId, partyName: `P${partyId}`, series,
  conditions: series.map((s) => ({ id: s, conditionNo: `C-${s}`, name: `条件${s}`, workTitle: `作品${s}`, series: s }))
});

test("同じ宛先・同じ条件に 2 通以上ある文書を組にする。宛先が違えば重なりではない", () => {
  const groups = overlapGroups([
    doc(1, 10, [100], "2026-01-01"), doc(2, 10, [100, 101], "2026-06-01"), doc(3, 20, [100], "2026-06-01"),
    doc(4, 10, [102], "2026-06-01")
  ]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0]!.documents.map((d) => d.id), [2, 1], "新しい順");
  assert.deepEqual(groups[0]!.shared.map((c) => c.id), [100]);
});

test("同じ 2 通が複数の条件で重なっても組は 1 つ", () => {
  const groups = overlapGroups([doc(1, 10, [100, 101], "2026-01-01"), doc(2, 10, [100, 101], "2026-06-01")]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0]!.shared.map((c) => c.id).sort(), [100, 101]);
});

test("退かせられるのは、条件がすべて残す文書に載っている文書だけ", () => {
  const big = doc(2, 10, [100, 101], "2026-06-01"), small = doc(1, 10, [100], "2026-01-01");
  assert.deepEqual(retireBlockers(big, small), []);
  assert.match(retireBlockers(small, big).join(), /載っていない条件があります/);
  assert.match(retireBlockers(big, doc(3, 20, [100], "2026-01-01")).join(), /宛先が違う/);
  assert.match(retireBlockers(big, doc(4, 10, [102], "2026-01-01")).join(), /同じ条件が載っていません/);
  assert.match(retireBlockers(big, big).join(), /同じ文書/);
});
