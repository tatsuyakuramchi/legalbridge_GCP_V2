import test from "node:test";
import assert from "node:assert/strict";
import { FakeDatabase } from "../core/fake-db.js";
import { bundleTermsPlan, listPartyTerms, repaperTermsPlan, termsDraftFor, type PartyTermsCondition } from "./party-terms.js";

const cond = (id: number, over: Partial<PartyTermsCondition>): PartyTermsCondition => ({
  id, conditionNo: `CL-${id}`, name: "x", workId: id, workTitle: `作品${id}`, usageType: "pub_print", status: "active",
  pricingModel: "revenue_rate", ratePpm: 100000, role: "own", counterpartyId: 1, counterpartyName: "甲", sharePpm: null,
  agreementId: null, agreementNo: null, terms: [], ...over
});
const party = { id: 1, name: "甲", kind: "individual" };
const master = { id: 40, agreementNo: "ARC-PUBM-0001", title: "基本契約", isV5: false };

test("条件書の下書き：単独の作品だけなら相手先宛て。共著の条件が入れば受取人（その人）宛て", () => {
  const conditions = [cond(1, {}), cond(2, {}), cond(3, { role: "share", counterpartyId: 9, sharePpm: 500000, workId: 2 })];
  const own = termsDraftFor({ party, master, conditions }, [1, 2]);
  assert.deepEqual(own.manualInputs, {});
  assert.equal(own.payee, false);
  assert.equal(own.agreementId, 40, "契約に載っていない条件なら、その人の基本契約の下で出す");
  assert.equal(own.works, 2);

  const mixed = termsDraftFor({ party, master, conditions }, [1, 3, 99]);
  assert.deepEqual(mixed.conditionIds, [1, 3], "一覧に無い条件は入れない");
  assert.deepEqual(mixed.manualInputs, { _payeePartyId: 1 });
  assert.equal(mixed.agreementId, 40, "受取人宛ては受取人の基本契約が親");
});

test("条件書の下書き：相手先宛てで条件が契約に載っていれば、基本契約は渡さない（条件の契約から決める）", () => {
  const conditions = [cond(1, { agreementId: 77 }), cond(2, {})];
  assert.equal(termsDraftFor({ party, master, conditions }, [1, 2]).agreementId, null);
  assert.equal(termsDraftFor({ party, master: null, conditions }, [2]).agreementId, null, "基本契約が無ければ null");
  // 共著（受取人宛て）なら、条件が代表の契約に載っていても受取人の基本契約。
  const share = [cond(3, { role: "share", agreementId: 88 })];
  assert.equal(termsDraftFor({ party, master, conditions: share }, [3]).agreementId, 40);
});

test("一覧：単独の条件と共著の取り分の条件を、条件書の印つきで返す", async () => {
  const db = new FakeDatabase((t) => {
    if (t.includes("FROM parties WHERE id = $1")) return [{ id: 1, name: "甲", kind: "individual" }];
    if (t.includes("FROM agreements a")) return [{ id: 40, agreement_no: "ARC-PUBM-0001", title: "基本契約", v5: true }];
    if (t.includes("WITH cand AS")) return [
      { id: 5, condition_no: "CL-5", name: "単独", work_id: 10, work_title: "単独の本", usage_type: "pub_print", status: "active",
        pricing_model: "revenue_rate", rate_ppm: 100000, counterparty_id: 1, counterparty_name: "甲", role: "own", share_ppm: null,
        agreement_id: null, agreement_no: null, terms: [{ id: 3, documentNo: "ARC-PUBT-2026-0003", status: "issued", templateKey: "pub_license_terms_v3" }] },
      { id: 6, condition_no: "CL-6", name: "共著", work_id: 11, work_title: "共著の本", usage_type: "pub_digital", status: "scheduled",
        pricing_model: "revenue_rate", rate_ppm: 150000, counterparty_id: 9, counterparty_name: "乙", role: "share", share_ppm: 500000,
        agreement_id: 70, agreement_no: "ARC-X", terms: [] }
    ];
    return [];
  });
  const r = await listPartyTerms(db, 1);
  assert.equal(r?.master?.isV5, true);
  assert.deepEqual(r?.conditions.map((c) => [c.id, c.role, c.sharePpm, c.terms.map((d) => d.documentNo)]),
    [[5, "own", null, ["ARC-PUBT-2026-0003"]], [6, "share", 500000, []]]);
  const q = db.find("WITH cand AS")!;
  assert.match(q.text, /distribution', 'direct'\) <> 'representative'/, "代表が分配する条件の取り分の人は出さない");
  assert.match(q.text, /_payeePartyId/, "条件書は宛名（受取人。無ければ相手先）で数える");
  assert.match(q.text, /NOT COALESCE\(\(to_jsonb\(s\) ->> 'via_counterparty'\)::boolean, false\)/, "許諾者経由の取り分の人は出さない（許諾者の条件書に入る）");
  assert.equal(await listPartyTerms(new FakeDatabase(() => []), 1), null, "取引先が無ければ null");
});

test("まき直し（条件書のひな形へ）：違うひな形の決定済みの紙を退かせ、紙の無い条件も載せる。同じひな形の紙・下書きのある条件は載せない", () => {
  const doc = (id: number, templateKey: string, status: "issued" | "draft" = "issued") => ({ id, documentNo: `D-${id}`, status, templateKey });
  const conditions = [
    cond(1, { terms: [doc(10, "pub_coauthor_license")] }),
    cond(2, { terms: [] }),
    cond(3, { terms: [doc(11, "pub_license_terms_v3")] }),
    cond(4, { terms: [doc(12, "pub_coauthor_license"), doc(13, "pub_coauthor_license", "draft")] }),
    cond(5, { terms: [doc(14, "pub_license_terms_v3", "draft")] }),
    cond(6, { terms: [doc(15, "pub_coauthor_license")] }),
    cond(7, { terms: [doc(16, "pub_coauthor_license", "draft")] })
  ];
  const plan = repaperTermsPlan({ conditions }, [1, 2, 3, 4, 5, 7], "pub_license_terms_v3");
  assert.deepEqual(plan.conditionIds, [1, 2]);
  assert.deepEqual(plan.replaced.map((d) => d.id), [10]);
  assert.deepEqual(plan.blockers.map((d) => d.id), [13, 16], "違うひな形の下書きは先に捨てる（下書きだけの条件も）");
});

test("すべて 1 通にまとめる：共著の取り分もそれ以外も載せ、今ある決定済みの紙はひな形を問わず退かせる。下書きは先に捨てる", () => {
  const doc = (id: number, templateKey: string, status: "issued" | "draft" = "issued") => ({ id, documentNo: `D-${id}`, status, templateKey });
  const conditions = [
    cond(1, { terms: [doc(10, "pub_license_terms_v3"), doc(13, "pub_license_terms_v3", "draft")] }),
    cond(2, { workId: 1, terms: [doc(10, "pub_license_terms_v3")] }),
    cond(3, { role: "share", sharePpm: 400000, terms: [doc(11, "pub_coauthor_license")] }),
    cond(4, { terms: [] })
  ];
  const plan = bundleTermsPlan({ conditions }, "pub_license_terms_v3");
  assert.deepEqual(plan.conditionIds, [2, 3, 4], "下書きの開いている条件は、捨ててから載せる");
  assert.deepEqual(plan.replaced.map((d) => d.id), [10, 11]);
  assert.deepEqual(plan.blockers.map((d) => d.id), [13]);
  assert.deepEqual([plan.conditions, plan.works, plan.shared, plan.coauthored, plan.already], [4, 3, 1, false, false]);
  // 条件を選んだときは、選んだ条件だけ（選ばなかった条件の紙は退かせない）。
  const some = bundleTermsPlan({ conditions }, "pub_license_terms_v3", [2, 4]);
  assert.deepEqual([some.conditionIds, some.replaced.map((d) => d.id), some.blockers.length], [[2, 4], [10], 0]);
  // もう 1 通に全部載っていれば、することが無い。
  const one = [cond(1, { terms: [doc(20, "pub_license_terms_v3")] }), cond(2, { terms: [doc(20, "pub_license_terms_v3")] })];
  assert.equal(bundleTermsPlan({ conditions: one }, "pub_license_terms_v3").already, true);
  assert.equal(bundleTermsPlan({ conditions: one }, "pub_license_terms_v3_annex").already, false, "ひな形を替えるならまとめ直せる");
});
