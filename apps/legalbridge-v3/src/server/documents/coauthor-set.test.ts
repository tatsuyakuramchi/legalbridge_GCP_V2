import test from "node:test";
import assert from "node:assert/strict";
import { FakeDatabase } from "../core/fake-db.js";
import { coauthorDraftFor, coauthorsOf, createCoauthorDrafts, listWorkCoauthors, type CoauthorShareRow } from "./coauthor-set.js";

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
  assert.deepEqual(coauthorDraftFor(X, 11), { templateKey: "pub_coauthor_license", conditionIds: [1, 2], manualInputs: {}, agreementId: null, works: 1 });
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
