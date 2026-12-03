import test from "node:test";
import assert from "node:assert/strict";
import { pubConditionsToAdd } from "./PubWorksPanel.js";
import { missingPubRows } from "./DocumentsWorkspace.js";
import type { ConditionSummary } from "../server/core/model.js";

const c = (id: number, over: Partial<ConditionSummary>): ConditionSummary => ({
  id, conditionNo: `CL-${id}`, direction: "in", kind: "license", name: "x", counterparty: { id: 5, name: "甲" }, work: null, agreement: null,
  currency: "JPY", pricingModel: "revenue_rate", ratePpm: 100000, flatAmount: null, unitAmount: null, quantity: null, mgAmount: null, agAmount: null,
  termStart: null, termEnd: null, deliveryDue: null, status: "active", effectiveFrom: null, usageType: "pub_print",
  settlement: { state: "open" } as ConditionSummary["settlement"], ...over
});

test("作品名で足す：その作品の出版の条件明細（取得・今の版）だけ。相手先が決まっていればその相手先だけ", () => {
  const conds = [
    c(1, {}), c(2, { usageType: "pub_digital" }), c(3, { usageType: "pub_sub_print" }),
    c(4, { usageType: "sublicense" }),                 // ゲームの再許諾は載せない
    c(5, { direction: "out" }),                        // 許諾先との条件は載せない
    c(6, { status: "superseded" }), c(7, { status: "void" }),
    c(8, { counterparty: { id: 9, name: "乙" } })        // 別の許諾者
  ];
  assert.deepEqual(pubConditionsToAdd(conds, 5).map((x) => x.id), [1, 2, 3]);
  assert.deepEqual(pubConditionsToAdd(conds, null).map((x) => x.id), [1, 2, 3, 8]);
});

test("訂正版の手入力の一覧に、足した作品の行だけを足す（載っている作品・改訂で id の替わった作品は足さない）", () => {
  const rows = [
    { title: "甲の本", condition_ids: [1, 2] },
    { title: "乙の本", condition_ids: [3] },                       // 改訂で今は 30
    { title: "丙の本", publisher: "KADOKAWA", condition_ids: [4] }
  ];
  const seeds = [
    { title: "甲の本", condition_ids: [1, 2] },
    { title: "乙の本", condition_ids: [30] },
    { title: "丙の本", publisher: "KADOKAWA", condition_ids: [40] },
    { title: "丙の本", publisher: "新紀元社", condition_ids: [41] },  // 同じ題名の別の版元は足す
    { title: "丁の本", condition_ids: [50] }                       // 足した作品
  ];
  assert.deepEqual(missingPubRows(rows, seeds).map((r) => [r.title, r.publisher ?? ""]), [["丙の本", "新紀元社"], ["丁の本", ""]]);
  assert.deepEqual(missingPubRows(rows, [{ title: "手の行" }]), [], "条件の無い種は足さない");
});
