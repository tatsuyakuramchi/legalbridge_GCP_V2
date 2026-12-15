import test from "node:test";
import assert from "node:assert/strict";
import { addOutcome, filterWorks, isShareOnly, pubConditionsToAdd } from "./PubWorksPanel.js";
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

test("作品をまとめて載せる：載せる条件・載せ済み・別の許諾者・出版の条件なし", () => {
  const conds = [c(1, {}), c(2, { usageType: "pub_digital" })];
  assert.deepEqual(addOutcome(conds, 5, new Set()), { kind: "added", conds });
  assert.deepEqual(addOutcome(conds, 5, new Set([1])), { kind: "added", conds: [conds[1]] });
  assert.deepEqual(addOutcome(conds, 5, new Set([1, 2])), { kind: "already" });
  assert.deepEqual(addOutcome(conds, 9, new Set()), { kind: "other_party", names: ["甲"] });
  assert.deepEqual(addOutcome([c(3, { usageType: "sublicense" })], 5, new Set()), { kind: "none" });
});

test("作品一覧の絞り込み：作品名・版元・No.、追加／欠番", () => {
  const numbering = { fixed: true, titles: [
    { no: 1, title: "クトゥルフと帝国", publisher: "", conditionIds: [1], prevNo: 1, isNew: false },
    { no: 3, title: "るるいえはいすくーる", publisher: "株式会社ＫＡＤＯＫＡＷＡ", conditionIds: [2], prevNo: null, isNew: true }
  ], dropped: [{ no: 2, title: "幻夢境", publisher: "" }] };
  const titles = (q: string, tab: "all" | "new" | "gap") => {
    const r = filterWorks(numbering, q, tab);
    return [...r.titles.map((t) => t.no), ...r.dropped.map((d) => `欠${d.no}`)];
  };
  assert.deepEqual(titles("", "all"), [1, 3, "欠2"]);
  assert.deepEqual(titles("るるいえ", "all"), [3]);
  assert.deepEqual(titles("KADOKAWA", "all"), [3], "全角半角を見ない");
  assert.deepEqual(titles("1", "all"), [1], "No. で");
  assert.deepEqual(titles("", "new"), [3]);
  assert.deepEqual(titles("", "gap"), ["欠2"]);
  assert.deepEqual(filterWorks(null, "", "all"), { titles: [], dropped: [] });
});

test("一覧の行：条件を削除・外した作品の行は外す（手で足した行・改訂で id が変わった行は残す）", async () => {
  const { isStalePubTitleRow } = await import("./DocumentsWorkspace.js");
  const seeds = [{ title: "乙の本", print_condition_id: 9, condition_ids: [9], publisher: "" }];
  assert.equal(isStalePubTitleRow({ title: "甲の本", print_condition_id: 1 }, seeds), true);
  assert.equal(isStalePubTitleRow({ title: "乙の本", print_condition_id: 9 }, seeds), false);
  assert.equal(isStalePubTitleRow({ title: "乙の本", print_condition_id: 2 }, seeds), false, "改訂で id が変わった");
  assert.equal(isStalePubTitleRow({ title: "手で足した本", print_rate: "8%" }, seeds), false);
});

test("作品名で足す：共著の作品は、条件の相手先（代表）が別でも、この文書の相手が取り分に入っていれば載せる", () => {
  // 条件 1：甲（5）単独。条件 2・3：代表は乙（9）で、甲と乙の取り分。条件 4：代表は丙（11）で、甲は取り分に入っていない。
  const conds = [c(1, {}), c(2, { counterparty: { id: 9, name: "乙" } }), c(3, { counterparty: { id: 9, name: "乙" }, usageType: "pub_digital" }),
                 c(4, { counterparty: { id: 11, name: "丙" } })];
  const holders = new Map([[2, [5, 9]], [3, [5, 9]], [4, [9, 11]]]);
  assert.deepEqual(pubConditionsToAdd(conds, 5, holders).map((x) => x.id), [1, 2, 3]);
  assert.deepEqual(pubConditionsToAdd(conds, 5).map((x) => x.id), [1], "取り分を見なければ相手先だけ（これまでどおり）");
  assert.equal(isShareOnly(conds[1]!, 5, holders), true);
  assert.equal(isShareOnly(conds[0]!, 5, holders), false, "相手先その人の条件は取り分で載せたことにしない");
  assert.equal(isShareOnly(conds[1]!, 9, holders), false, "代表から見れば相手先の条件");

  // 共著の作品だけを載せる：受取人宛てにする印（coauthor）が付く。
  assert.deepEqual(addOutcome([conds[1]!, conds[2]!], 5, new Set(), holders), { kind: "added", conds: [conds[1], conds[2]], coauthor: true });
  // 代表その人が足すときは、ふつうに載る（受取人宛てにしない）。
  assert.deepEqual(addOutcome([conds[1]!], 9, new Set(), holders), { kind: "added", conds: [conds[1]] });
  // 取り分に入っていない作品は「別の許諾者」のまま。
  assert.deepEqual(addOutcome([conds[3]!], 5, new Set(), holders), { kind: "other_party", names: ["丙"] });
});

test("出版の条件書・契約書の判定：共著用の出版許諾契約書も入る（受取人がプレビュー・保存・決定で落ちない）", async () => {
  const { isPubTermsKey } = await import("./DocumentsWorkspace.js");
  for (const k of ["pub_license_terms_v5", "pub_license_terms_v5_annex", "pub_collected_terms_v5", "pub_collected_license", "pub_coauthor_license"]) {
    assert.equal(isPubTermsKey(k), true, k);
  }
  for (const k of ["license_master_v5", "individual_license_terms_v5", "royalty_statement", "purchase_order"]) {
    assert.equal(isPubTermsKey(k), false, k);
  }
});
