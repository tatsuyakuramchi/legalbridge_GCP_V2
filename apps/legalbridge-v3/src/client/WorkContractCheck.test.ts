import { test } from "node:test";
import assert from "node:assert/strict";
import { canRepaper, canReplace, draftPlans, filterCheck, hasTodo, repaperPlans } from "./WorkContractCheck.js";
import type { CheckPerson, CheckWork } from "../server/works/contract-check.js";

const person = (partyId: number, over: Partial<CheckPerson> = {}): CheckPerson => ({
  partyId, partyName: `人${partyId}`, category: "pub", covered: [], role: "share", representatives: ["代表"], sharePpm: 300000, stage: "none",
  conditions: [{ id: partyId * 10, conditionNo: null, usageType: "pub_print", role: "share", sharePpm: 300000, stage: "none" }],
  missingConditionIds: [partyId * 10], coauthored: true, repaperConditionIds: [], docs: [],
  pay: { stage: "noEvents", events: 0, unstated: [], drafts: [], unpaid: [], statements: [], payments: [] }, ...over });
const work = (workId: number, people: CheckPerson[]): CheckWork => ({
  workId, workTitle: `作品${workId}`, stage: "none", coauthored: people.length >= 2, representative: false, people });

test("絞り込み：人の段階で見る。当てはまる人だけを並べ、誰もいない作品は出さない", () => {
  const works = [work(1, [person(1, { stage: "signed", missingConditionIds: [] }), person(2)]), work(2, [person(3, { stage: "signed", missingConditionIds: [] })])];
  assert.deepEqual(filterCheck(works, "open", "", false).map((w) => [w.workId, w.people.map((p) => p.partyId)]), [[1, [2]]]);
  assert.equal(filterCheck(works, "all", "", false).length, 2);
  assert.equal(filterCheck(works, "all", "", true).length, 1, "共著の作品だけ");
  assert.deepEqual(filterCheck(works, "all", "人 3", false).map((w) => w.workId), [2]);
});

test("下書き：同じ人の作品は 1 通にまとめる。相手先の単独の条件が混じれば共著だけではない", () => {
  const own = person(2, { role: "own", coauthored: false, conditions: [{ id: 99, conditionNo: null, usageType: "pub_print", role: "own", sharePpm: null, stage: "none" }], missingConditionIds: [99] });
  const works = [work(1, [person(2), person(5)]), work(2, [own])];
  const plans = draftPlans(works, new Set(["1:2:pub", "2:2:pub", "1:5:pub"]));
  assert.deepEqual(plans.map((p) => [p.partyId, p.conditionIds, p.works, p.coauthored]), [[2, [20, 99], 2, false], [5, [50], 1, true]]);
  assert.deepEqual(draftPlans(works, new Set(["1:5:pub"])).map((p) => p.partyId), [5]);
  // 業務委託（発注書）はここでは作らない。種類が違えば別の 1 通。
  const mixed = [work(3, [person(7, { category: "order" }), person(7, { category: "license" }), person(7)])];
  assert.deepEqual(draftPlans(mixed, new Set(["3:7:order", "3:7:license", "3:7:pub"])).map((p) => p.category), ["license", "pub"]);
  assert.deepEqual(filterCheck(mixed, "all", "", false, "all", "order").map((w) => w.people.length), [1]);
});

test("やることがある：契約が締結まで行っていないか、計算書・支払の立っていない実績がある", () => {
  const signed = person(1, { stage: "signed", missingConditionIds: [] });
  const pay = (stage: CheckPerson["pay"]["stage"]) => ({ ...signed, pay: { ...signed.pay, stage, events: 1 } });
  assert.equal(hasTodo(signed), false);
  assert.equal(hasTodo(pay("statement")), true);
  assert.equal(hasTodo(pay("unpaid")), true);
  assert.equal(hasTodo(pay("planned")), false);
  assert.equal(hasTodo(person(2)), true);
  const works = [work(1, [pay("unpaid"), pay("paid")])];
  assert.deepEqual(filterCheck(works, "todo", "", false).map((w) => w.people.length), [1]);
  assert.deepEqual(filterCheck(works, "all", "", false, "paid").map((w) => w.people.length), [1]);
});

test("まき直し：まき直せる行だけを、人ごとの 1 通（作品をまとめる）にする。差し替えは決定済みの紙だけ・発注書は出さない", () => {
  const d = (id: number) => ({ id, documentNo: `PUBT-${id}`, stage: "decided" as const, templateKey: "pub_license_terms_v3", templateLabel: null });
  const old = (partyId: number, docId: number) => person(partyId, { stage: "decided", missingConditionIds: [], repaperConditionIds: [partyId * 10], docs: [d(docId)] });
  const works = [work(1, [old(2, 1), person(5)]), work(2, [old(2, 1), old(6, 3)])];
  const plans = repaperPlans(works, new Set(["1:2:pub", "2:2:pub", "1:5:pub", "2:6:pub"]));
  assert.deepEqual(plans.map((p) => [p.partyId, p.workIds, p.docs]), [[2, [1, 2], ["PUBT-1"]], [6, [2], ["PUBT-3"]]]);
  const open = old(8, 4); open.docs.push({ ...d(9), documentNo: null, stage: "draft" });
  assert.deepEqual(repaperPlans([work(3, [open])], new Set(["3:8:pub"])).map((p) => [p.docs, p.drafts]), [[["PUBT-4"], [9]]], "開いている旧い下書きは捨てる側");
  assert.deepEqual(repaperPlans(works, new Set(["1:5:pub"])), []);
  assert.equal(canReplace(d(1)), true);
  assert.equal(canReplace({ ...d(1), stage: "draft" }), false);
  assert.equal(canReplace({ ...d(1), stage: "signed", templateKey: "intl_purchase_order" }), false);
});

test("まき直し先のひな形：条件書のひな形へは、違うひな形の決定済みの紙がある出版の行。同じひな形の紙は数えない", () => {
  const d = (id: number, templateKey: string, stage: "decided" | "draft" = "decided") => ({ id, documentNo: `D-${id}`, stage, templateKey, templateLabel: null });
  const publ = person(2, { stage: "decided", missingConditionIds: [], docs: [d(1, "pub_coauthor_license")] });
  const pubt = person(3, { role: "own", stage: "decided", missingConditionIds: [], docs: [d(2, "pub_license_terms_v3"), d(3, "pub_license_terms_multi", "draft")] });
  assert.equal(canRepaper(publ), false, "共著用の契約書へは、サーバの判定（もう共著用がある）");
  assert.equal(canRepaper(publ, "pub_license_terms_v3"), true);
  assert.equal(canRepaper(pubt, "pub_license_terms_v3"), false, "同じひな形は差し替えで直す");
  assert.equal(canRepaper(pubt, "pub_license_terms_v3_annex"), true);
  // 下書きしか無い行：下書きのひな形を替える（その下書きは捨てる側）。
  const draftOnly = person(9, { stage: "draft", missingConditionIds: [], docs: [d(8, "pub_license_terms_v3", "draft")] });
  assert.equal(canRepaper(draftOnly), true);
  assert.equal(canRepaper(draftOnly, "pub_license_terms_v3_annex"), true);
  assert.equal(canRepaper(draftOnly, "pub_license_terms_v3"), false);
  assert.deepEqual(repaperPlans([work(5, [draftOnly])], new Set(["5:9:pub"])).map((p) => [p.docs, p.drafts]), [[[], [8]]]);
  assert.equal(canRepaper(person(4, { category: "license", docs: [d(5, "individual_license_terms_v5")] }), "pub_license_terms_v3"), false);
  const plans = repaperPlans([work(1, [publ, pubt])], new Set(["1:2:pub", "1:3:pub"]), "pub_license_terms_v3_annex");
  assert.deepEqual(plans.map((p) => [p.partyId, p.docs, p.drafts]), [[2, ["D-1"], []], [3, ["D-2"], [3]]], "違うひな形の下書きは捨てる側");
  assert.equal(canRepaper({ ...pubt, docs: [d(2, "pub_license_terms_v3"), d(3, "pub_license_terms_v3_annex", "draft")] }, "pub_license_terms_v3_annex"), false, "もうまき直し先のひな形の下書きがある");
});
