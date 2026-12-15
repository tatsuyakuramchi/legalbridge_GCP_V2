import test from "node:test";
import assert from "node:assert/strict";
import { allCoauthored, COAUTHOR_KEY, defaultTermsTemplate, filterTermsRows, groupByWork, termsState } from "./PartyTermsCompose.js";
import type { PartyTermsCondition } from "../server/agreements/party-terms.js";

const cond = (id: number, over: Partial<PartyTermsCondition>): PartyTermsCondition => ({
  id, conditionNo: `CL-${id}`, name: "x", workId: id, workTitle: `作品${id}`, usageType: "pub_print", status: "active",
  pricingModel: "revenue_rate", ratePpm: 100000, role: "own", counterpartyId: 1, counterpartyName: "甲", sharePpm: null,
  agreementId: null, agreementNo: null, terms: [], ...over
});

test("条件から条件書を作る：条件書の印・絞り込み・作品ごとのまとめ", () => {
  const issued = { id: 1, documentNo: "ARC-PUBT-1", status: "issued" as const, templateKey: null };
  const draft = { id: 2, documentNo: null, status: "draft" as const, templateKey: null };
  const rows = [
    cond(1, { workTitle: "クトゥルフと帝国", terms: [issued] }),
    cond(2, { workId: 1, workTitle: "クトゥルフと帝国", usageType: "pub_digital", terms: [draft] }),
    cond(3, { workTitle: "共著の本", role: "share", counterpartyName: "共著代表" })
  ];
  assert.equal(termsState(rows[0]!), "issued");
  assert.equal(termsState(rows[1]!), "draft");
  assert.equal(termsState(rows[2]!), "none");
  assert.deepEqual(filterTermsRows(rows, "", "missing").map((c) => c.id), [2, 3], "下書きだけの条件は「条件書なし」に残す");
  assert.deepEqual(filterTermsRows(rows, "", "share").map((c) => c.id), [3]);
  assert.deepEqual(filterTermsRows(rows, "共著 代表", "all").map((c) => c.id), [3], "代表の名前でも探せる（空白は無視）");
  assert.deepEqual(groupByWork(rows).map((g) => [g.title, g.conditions.map((c) => c.id)]),
    [["クトゥルフと帝国", [1, 2]], ["共著の本", [3]]]);
});

test("既定のひな形：基本契約が V5 なら V5、作品が 12 を超えれば別紙形式。無ければ先頭", () => {
  const keys = ["pub_license_terms_v3", "pub_license_terms_v3_annex", "pub_license_terms_v5", "pub_license_terms_v5_annex"];
  assert.equal(defaultTermsTemplate(keys, false, 3), "pub_license_terms_v3");
  assert.equal(defaultTermsTemplate(keys, true, 3), "pub_license_terms_v5");
  assert.equal(defaultTermsTemplate(keys, true, 13), "pub_license_terms_v5_annex");
  assert.equal(defaultTermsTemplate(["pub_license_terms_multi"], false, 1), "pub_license_terms_multi");
});

test("共著だけ・基本契約なし・作品が目安以内なら共著用の契約書を既定にする", () => {
  const keys = ["pub_license_terms_v3", "pub_license_terms_v5", "pub_license_terms_v5_annex", COAUTHOR_KEY];
  assert.equal(defaultTermsTemplate(keys, false, 3, { hasMaster: false, coauthored: true }), COAUTHOR_KEY);
  // 基本契約があれば従来の条件書
  assert.equal(defaultTermsTemplate(keys, true, 3, { hasMaster: true, coauthored: true }), "pub_license_terms_v5");
  // 単独の作品が入れば従来の条件書
  assert.equal(defaultTermsTemplate(keys, false, 3, { hasMaster: false, coauthored: false }), "pub_license_terms_v3");
  // 13 作品なら別紙形式
  assert.equal(defaultTermsTemplate(keys, false, 13, { hasMaster: false, coauthored: true }), "pub_license_terms_v3");
  // ひな形が未登録なら従来どおり
  assert.equal(defaultTermsTemplate(keys.slice(0, 3), false, 3, { hasMaster: false, coauthored: true }), "pub_license_terms_v3");
});

test("共著の判定：取り分の条件か、相手先でも取り分のある条件", () => {
  assert.equal(allCoauthored([cond(1, { role: "share", sharePpm: 500000 }), cond(2, { role: "own", sharePpm: 500000 })]), true);
  assert.equal(allCoauthored([cond(1, { role: "share", sharePpm: 500000 }), cond(2, { role: "own", sharePpm: null })]), false);
  assert.equal(allCoauthored([]), false);
});
