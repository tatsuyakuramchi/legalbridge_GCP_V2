import test from "node:test";
import assert from "node:assert/strict";
import { FakeDatabase } from "../core/fake-db.js";
import { coauthorDraftFor, coauthorsOf, createCoauthorDrafts, listWorkCoauthors, repaperClause, repaperable, type CoauthorShareRow } from "./coauthor-set.js";

/**
 * 作品X（#100）：紙（条件 1）・電子（条件 2）。相手先＝作家A（#11）。取り分 A 50%・D 30%・E 20%。
 *   作家E は電子に E 宛ての契約書（#900）がある。
 * 作品Y（#101）：同じ 3 人の組（シリーズ）。紙（条件 3）。
 */
const row = (conditionId: number, workId: number, usageType: string, partyId: number, sharePpm: number,
             terms: CoauthorShareRow["terms"] = []): CoauthorShareRow => ({
  conditionId, conditionNo: `CL-${conditionId}`, workId, workTitle: workId === 100 ? "作品X" : "作品Y", usageType,
  counterpartyId: 11, partyId, partyName: ({ 11: "作家A", 21: "作家D", 14: "作家E" } as Record<number, string>)[partyId]!, sharePpm, terms
});
const X = [
  row(1, 100, "pub_print", 11, 500000), row(1, 100, "pub_print", 21, 300000), row(1, 100, "pub_print", 14, 200000),
  row(2, 100, "pub_digital", 11, 500000), row(2, 100, "pub_digital", 21, 300000),
  row(2, 100, "pub_digital", 14, 200000, [{ id: 900, documentNo: "PUBL-1", status: "issued", templateKey: "pub_coauthor_license" }])
];
const Y = [row(3, 101, "pub_print", 11, 400000), row(3, 101, "pub_print", 21, 400000), row(3, 101, "pub_print", 14, 200000)];
const dbRow = (r: CoauthorShareRow) => ({ id: r.conditionId, condition_no: r.conditionNo, work_id: r.workId, work_title: r.workTitle,
  usage_type: r.usageType, counterparty_id: r.counterpartyId, party_id: r.partyId, party_name: r.partyName, share_ppm: r.sharePpm, terms: r.terms });

test("共著者：相手先を先に。条件書の無い条件だけが作る対象。取り分 1 人だけの条件は共著にしない", () => {
  const list = coauthorsOf([...X, row(9, 100, "pub_sub_print", 11, 1000000)]);
  assert.deepEqual(list.map((p) => [p.partyName, p.isCounterparty, p.sharePpm, p.conditionIds, p.missingConditionIds]), [
    ["作家A", true, 500000, [1, 2], [1, 2]], ["作家D", false, 300000, [1, 2], [1, 2]], ["作家E", false, 200000, [1, 2], [1]]
  ]);
  assert.deepEqual(list[2].terms.map((d) => d.id), [900]);
});

test("下書きの形：相手先は宛名そのまま、ほかの人は受取人宛て。合意は付けない。全部あれば作らない", () => {
  assert.deepEqual(coauthorDraftFor(X, 11), { templateKey: "pub_coauthor_license", conditionIds: [1, 2], manualInputs: {}, agreementId: null, works: 1, replaced: [] });
  assert.deepEqual(coauthorDraftFor(X, 21)?.manualInputs, { _payeePartyId: 21 });
  assert.deepEqual(coauthorDraftFor(X, 14)?.conditionIds, [1]);
  assert.equal(coauthorDraftFor(X.filter((r) => r.partyId !== 14 || r.conditionId === 2), 14), null);
  assert.deepEqual(coauthorDraftFor([...X, ...Y], 21)?.works, 2, "シリーズを一緒に載せれば 1 通に 2 作品");
});

const fake = (ready = true) => new FakeDatabase((text, params) => {
  if (text.includes("FROM works WHERE id = $1")) return params[0] === 100 ? [{ id: 100, title: "作品X" }] : [];
  if (text.includes("AS rep")) return [{ rep: false }];
  if (text.includes("FROM document_templates WHERE template_key")) return [{ ok: ready }];
  if (text.includes("SELECT DISTINCT w.id, w.title")) return [{ id: 101, title: "作品Y" }];
  if (text.includes("AS terms")) {
    const ids = params[0] as number[];
    return [...X, ...Y].filter((r) => ids.includes(r.workId)).map(dbRow);
  }
  return undefined;
});

test("一覧：共著者・同じ組の作品・ひな形の有無", async () => {
  const db = fake();
  const list = await listWorkCoauthors(db, 100);
  assert.deepEqual(list?.coauthors.map((p) => p.partyId), [11, 21, 14]);
  assert.deepEqual(list?.siblings, [{ id: 101, title: "作品Y" }]);
  assert.equal(list?.templateReady, true);
  const sibling = db.find("SELECT DISTINCT w.id, w.title")!;
  assert.deepEqual(sibling.params[2], [11, 14, 21], "共著者の組（並べた id）で探す");
  assert.equal(await listWorkCoauthors(db, 999), null);
});

test("下書き：1 人ずつ作る。既にある人は飛ばす。選んだ同じ組の作品も載せる。組の違う作品は断る", async () => {
  const made: Array<Record<string, any>> = [];
  const make = async (x: Record<string, any>) => { made.push(x); return { id: 700 + made.length }; };
  const r = await createCoauthorDrafts(fake(), make, { workId: 100, extraWorkIds: [101] });
  assert.equal(r.created, 3);
  assert.deepEqual(made.map((x) => [x.conditionIds, x.manualInputs._payeePartyId ?? null, x.agreementId]),
    [[[1, 2, 3], null, null], [[1, 2, 3], 21, null], [[1, 3], 14, null]]);
  assert.deepEqual(r.outcomes.map((o) => [o.partyName, o.status, o.works]), [["作家A", "created", 2], ["作家D", "created", 2], ["作家E", "created", 2]]);

  const only = await createCoauthorDrafts(fake(), make, { workId: 100, partyIds: [21] });
  assert.deepEqual(only.outcomes.map((o) => o.partyId), [21]);

  await assert.rejects(() => createCoauthorDrafts(fake(), make, { workId: 100, extraWorkIds: [555] }), /組が違う/);
  await assert.rejects(() => createCoauthorDrafts(fake(false), make, { workId: 100 }), /ひな形が未登録/);
});


// ---- まき直し：決定済みの旧い条件書がある人も、共著用の契約書に作り直す ----
const OLD = { id: 700, documentNo: "ARC-PUBT-2025-0007", status: "issued" as const, templateKey: "pub_license_terms_v5" };
const OLD2 = { id: 701, documentNo: "ARC-PUBT-2025-0008", status: "issued" as const, templateKey: "pub_license_terms_v5" };
/** 作家D は紙・電子とも旧い条件書（#700・#701）。作家A は紙に下書きが開いている。作家E は電子が共著用の契約書（#900）。 */
const R = [
  row(1, 100, "pub_print", 11, 500000, [{ id: 800, documentNo: null, status: "draft", templateKey: "pub_license_terms_v5" }]),
  row(1, 100, "pub_print", 21, 300000, [OLD]), row(1, 100, "pub_print", 14, 200000),
  row(2, 100, "pub_digital", 11, 500000), row(2, 100, "pub_digital", 21, 300000, [OLD, OLD2]),
  row(2, 100, "pub_digital", 14, 200000, [{ id: 900, documentNo: "PUBL-1", status: "issued", templateKey: "pub_coauthor_license" }])
];

test("まき直せる条件：載っている文書がどれも決定済みで共著用でない。下書きが開いている・共著用の契約書がある条件は対象外", () => {
  assert.equal(repaperable([OLD]), true);
  assert.equal(repaperable([]), false);
  assert.equal(repaperable([OLD, { id: 1, documentNo: null, status: "draft", templateKey: "pub_license_terms_v5" }]), false);
  assert.equal(repaperable([{ id: 900, documentNo: "PUBL-1", status: "issued", templateKey: "pub_coauthor_license" }]), false);
  const list = coauthorsOf(R);
  assert.deepEqual(list.map((p) => [p.partyName, p.missingConditionIds, p.repaperConditionIds]),
    [["作家A", [2], []], ["作家D", [], [1, 2]], ["作家E", [1], []]]);
});

test("まき直しの下書き：旧い文書の id を控え、特記事項に従前の合意を切り替える 1 行。指定しなければ従来どおり作らない", () => {
  assert.equal(coauthorDraftFor(R, 21), null, "まき直しを指定しなければ、条件書がある人は作らない");
  const plan = coauthorDraftFor(R, 21, { repaper: true })!;
  assert.deepEqual(plan.conditionIds, [1, 2]);
  assert.deepEqual(plan.replaced.map((d) => d.id), [700, 701]);
  assert.deepEqual(plan.manualInputs._repapers, [700, 701]);
  assert.equal(plan.manualInputs._payeePartyId, 21);
  assert.equal(plan.manualInputs["特記事項"], repaperClause(["ARC-PUBT-2025-0007", "ARC-PUBT-2025-0008"]));
  assert.match(String(plan.manualInputs["特記事項"]), /従前の合意（ARC-PUBT-2025-0007、ARC-PUBT-2025-0008）のうち対象出版物に係る部分に代わるものとし、.*本契約に切り替える。既に発生した債権債務は影響を受けない。/);
  // 下書きが開いている条件（作家A の紙）は載せない。条件書の無い条件だけ。控えも特記事項も付かない。
  const a = coauthorDraftFor(R, 11, { repaper: true })!;
  assert.deepEqual(a.conditionIds, [2]);
  assert.deepEqual(a.manualInputs, {});
  // 共著用の契約書がもうある条件（作家E の電子）は作り直さない。
  assert.deepEqual(coauthorDraftFor(R, 14, { repaper: true })?.conditionIds, [1]);
});

test("まき直しで作る：旧い文書を控えた下書きができ、決定時に差し替える旨を返す", async () => {
  const db = new FakeDatabase((text, params) => {
    if (text.includes("FROM works WHERE id = $1")) return [{ id: 100, title: "作品X" }];
    if (text.includes("AS rep")) return [{ rep: false }];
    if (text.includes("FROM document_templates WHERE template_key")) return [{ ok: true }];
    if (text.includes("SELECT DISTINCT w.id, w.title")) return [];
    if (text.includes("AS terms")) return R.map(dbRow);
    return undefined;
  });
  const made: Array<Record<string, unknown>> = [];
  const r = await createCoauthorDrafts(db, async (x) => { made.push(x.manualInputs); return { id: 5000 + made.length }; },
    { workId: 100, partyIds: [21], repaper: true });
  assert.equal(r.created, 1);
  assert.deepEqual(made[0]._repapers, [700, 701]);
  assert.match(r.outcomes[0].message ?? "", /決定すると ARC-PUBT-2025-0007・ARC-PUBT-2025-0008 を差し替えます/);
  // 指定しなければ従来どおり「あります」で飛ばす。
  const plain = await createCoauthorDrafts(db, async () => ({ id: 1 }), { workId: 100, partyIds: [21] });
  assert.deepEqual([plain.created, plain.outcomes[0].status], [0, "exists"]);
});
