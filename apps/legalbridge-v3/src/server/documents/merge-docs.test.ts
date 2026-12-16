import { test } from "node:test";
import assert from "node:assert/strict";
import { crossMergeDocs, isMergeableTemplate, mergeGroups, planMerge, type MergeSource } from "./merge-docs.js";

const K = "pub_coauthor_license";
const src = (id: number, over: Partial<MergeSource> = {}): MergeSource => ({
  id, documentNo: `PCL-${id}`, status: "issued", templateKey: K, templateLabel: "共著用", supersedesId: null, issuedAt: `2026-12-0${id}`,
  agreementId: 100 + id, matterId: null, conditionIds: [id * 10], manualInputs: { _payeePartyId: 7, 特記事項: `メモ${id}` }, ...over });

test("まとめられるのは出版の条件書・共著用の契約書（作品ごとに番号を持つ条件書・画集・ほかの文書は入れない）", () => {
  assert.equal(isMergeableTemplate(K), true);
  assert.equal(isMergeableTemplate("pub_license_terms_v5_annex"), true);
  assert.equal(isMergeableTemplate("pub_license_terms_multi"), false);
  assert.equal(isMergeableTemplate("pub_collected_license"), false);
  assert.equal(isMergeableTemplate("purchase_order"), false);
  assert.equal(isMergeableTemplate(null), false);
});

test("組：同じひな形が 2 通以上。訂正版の下書き・訂正版が開いている文書・送れない状態は外す。古い決定済みが先", () => {
  const groups = mergeGroups([
    src(3, { status: "draft", issuedAt: null }), src(2), src(1),
    src(4, { status: "draft", supersedesId: 1 }), src(5), src(6, { status: "superseded" }),
    src(8, { templateKey: "pub_license_terms_v5" }), src(9, { templateKey: "royalty_statement" }), src(10, { templateKey: "royalty_statement" })
  ], [5]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].docs.map((d) => d.id), [1, 2, 3]);
  assert.equal(groups[0].templateKey, K);
});

test("まとめ方：条件は全部、番号はいちばん古い決定済み、ほかの決定済みは一緒に退かせ、下書きは捨てる", () => {
  const plan = planMerge([src(3, { status: "draft", issuedAt: null }), src(2), src(1)]);
  assert.equal(plan.primaryId, 1);
  assert.deepEqual(plan.extraIds, [2]);
  assert.deepEqual(plan.draftIds, [3]);
  assert.deepEqual(plan.conditionIds, [10, 20, 30]);
  assert.equal(plan.agreementId, 101);
  // 手入力は番号を引き継ぐ元のもの。受取人は残り、元ごとの控えは写さない。
  assert.deepEqual(plan.manualInputs, { _payeePartyId: 7, 特記事項: "メモ1", _supersedesExtra: [2] });
  assert.equal(plan.rowsRebuilt, false);
});

test("下書きだけをまとめるときは、訂正版にしない（番号は決定のときに新しく振る）", () => {
  const plan = planMerge([src(1, { status: "draft", issuedAt: null }), src(2, { status: "draft", issuedAt: null })]);
  assert.equal(plan.primaryId, null);
  assert.deepEqual(plan.extraIds, []);
  assert.deepEqual(plan.draftIds, [1, 2]);
  assert.equal("_supersedesExtra" in plan.manualInputs, false);
});

test("作品の一覧の行：どの文書にも手で直した行があれば繋げる。無い文書が混じれば写さず組み直す", () => {
  const row = (t: string) => ({ title: t });
  const all = planMerge([src(1, { manualInputs: { pub_titles: [row("A")] } }), src(2, { manualInputs: { pub_titles: [row("B"), row("C")] } })]);
  assert.deepEqual(all.manualInputs.pub_titles, [row("A"), row("B"), row("C")]);
  assert.equal(all.rowsRebuilt, false);
  const some = planMerge([src(1, { manualInputs: { pub_titles: [row("A")] } }), src(2, { manualInputs: {} })]);
  assert.equal("pub_titles" in some.manualInputs, false);
  assert.equal(some.rowsRebuilt, true);
});

test("まとめられないもの：1 通だけ・ひな形が違う・宛先が違う・訂正版の下書き・送れない状態", () => {
  assert.throws(() => planMerge([src(1)]), /2 通以上/);
  assert.throws(() => planMerge([src(1), src(2, { templateKey: "pub_license_terms_v5" })]), /まとめ先のひな形を選んで/);
  assert.throws(() => planMerge([src(1), src(2, { templateKey: "pub_license_terms_v5" })], "pub_license_terms_v3"), /選んだ文書のひな形から/);
  assert.throws(() => planMerge([src(1), src(2, { templateKey: "purchase_order" })], "purchase_order"), /出版の条件書・契約書だけ/);
  assert.throws(() => planMerge([src(1), src(2, { manualInputs: { _payeePartyId: 8 } })]), /宛先/);
  assert.throws(() => planMerge([src(1), src(2, { manualInputs: {} })]), /宛先/);
  assert.throws(() => planMerge([src(1), src(2, { status: "draft", supersedesId: 1 })]), /訂正版/);
  assert.throws(() => planMerge([src(1), src(2, { status: "superseded" })]), /送っていない/);
});

test("ひな形の違う文書：まとめ先のひな形の文書から番号・手入力・合意を引き継ぎ、ほかの決定済みは一緒に退かせる", () => {
  const T = "pub_license_terms_v3";
  const terms = src(1, { templateKey: T, documentNo: "PUBT-1", manualInputs: { _payeePartyId: 7, 特約: "条件書の特約", pub_titles: [{ title: "A" }] } });
  const co = src(2, { manualInputs: { _payeePartyId: 7, 特記事項: "共著", pub_titles: [{ title: "B" }] } });
  const draft = src(3, { status: "draft", issuedAt: null });
  const plan = planMerge([terms, co, draft], K);
  assert.equal(plan.templateKey, K);
  assert.equal(plan.primaryId, 2);              // 古い PUBT-1 ではなく、まとめ先のひな形の決定済み
  assert.deepEqual(plan.extraIds, [1]);
  assert.deepEqual(plan.draftIds, [3]);
  assert.equal(plan.agreementId, 102);
  assert.deepEqual(plan.conditionIds, [10, 20, 30]);
  assert.equal(plan.manualInputs.特記事項, "共著");
  assert.equal(plan.manualInputs.特約, undefined);
  assert.equal(plan.manualInputs.pub_titles, undefined);   // 行の項目が違うので条件から組み直す
  assert.equal(plan.rowsRebuilt, true);
  assert.deepEqual(plan.manualInputs._supersedesExtra, [1]);

  // まとめ先のひな形が下書きだけ：番号は引き継がず（新しく取る）、決定済みは全部一緒に退かせる。
  const onlyDraft = planMerge([terms, draft], K);
  assert.equal(onlyDraft.primaryId, null);
  assert.deepEqual(onlyDraft.extraIds, [1]);
  assert.equal(onlyDraft.agreementId, 103);
  // 逆向き（条件書へまとめる）。
  assert.equal(planMerge([terms, co], T).primaryId, 1);
});

test("宛先：受取人の指定が無い文書は条件明細の相手先で比べ、まとめた紙には受取人を入れる", () => {
  const a = src(1, { manualInputs: {}, payeePartyId: 7 });
  const b = src(2, { payeePartyId: 7 });
  const plan = planMerge([a, b]);
  assert.equal(plan.primaryId, 1);
  assert.equal(plan.manualInputs._payeePartyId, 7);
  assert.throws(() => planMerge([a, src(2, { payeePartyId: 8 })]), /宛先/);
});

test("ひな形をまたぐ候補：まとめられるひな形が 2 種類以上あるときだけ", () => {
  assert.deepEqual(crossMergeDocs([src(1), src(2)]), []);
  assert.deepEqual(crossMergeDocs([src(2), src(1, { templateKey: "pub_license_terms_v3" }), src(3, { status: "draft", supersedesId: 1 }),
    src(4, { templateKey: "royalty_statement" }), src(5, { templateKey: "pub_license_terms_v5" })], [5]).map((d) => d.id), [1, 2]);
});
