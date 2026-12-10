import test from "node:test";
import assert from "node:assert/strict";
import { coauthorPending } from "./service.js";
import { missingPayeeParties } from "../royalty/payee-coverage.js";

const row = (key: string, state: string, missing: Array<{ partyId: number; name: string }>, past = false) => ({
  key, past, roundNo: 1, label: "2025年7月〜2026年6月",
  condition: { id: 33, usageType: "pub_digital", name: "神我狩｜電子出版" },
  doc: { state, missingPayeeParties: missing }
}) as any;

test("共著者の計算書がまだの回：作れる回だけ、受取人ごとに。下書き・過去分は外す", () => {
  const p = [{ partyId: 7, name: "夏本久美子" }, { partyId: 9, name: "高澤良太" }];
  const out = coauthorPending([row("a", "make", p), row("b", "draft", p), row("c", "make", p, true), row("d", "done", [])]);
  assert.deepEqual(out.map((x) => `${x.rowKey}:${x.name}`), ["a:夏本久美子", "a:高澤良太"]);
  assert.equal(out[0].round, "出版（電子） 第1回 2025年7月〜2026年6月");
});

test("まだの受取人（id つき）", () => {
  const cov = { required: [{ partyId: 1, name: "代表" }, { partyId: 7, name: "夏本久美子" }], issued: [1], documentIds: [5] };
  assert.deepEqual(missingPayeeParties(cov), [{ partyId: 7, name: "夏本久美子" }]);
  assert.deepEqual(missingPayeeParties(undefined), []);
});
