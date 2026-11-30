import test from "node:test";
import assert from "node:assert/strict";
import { buildFlow, inPubLabel, inSources, type FlowCondition, type FlowEdition } from "./pub-flow.js";

const ed = (over: Partial<FlowEdition>): FlowEdition => ({
  id: 1, media: "print", relation: "sublicense", publisherPartyId: null, publisherName: null, isbn: null, cids: [],
  editionTitle: null, publishedOn: null, outConditionId: null, notes: null, ...over
});
const cond = (over: Partial<FlowCondition>): FlowCondition => ({
  id: 1, direction: "in", usageType: "pub_print", counterpartyId: 9, counterpartyName: "作者", ...over
});

test("作者との条件の呼び名：版元の刊行物だけなら「出版の許諾」、自社刊行があれば「自社出版／自社配信」、無ければ元のまま", () => {
  const sub = [ed({ media: "print", publisherName: "新紀元社" }), ed({ id: 2, media: "digital", publisherName: "SBクリエイティブ" })];
  assert.equal(inPubLabel("pub_print", sub), "出版の許諾（紙）");
  assert.equal(inPubLabel("pub_digital", sub), "出版の許諾（電子）");
  assert.equal(inPubLabel("pub_digital", [ed({ media: "digital", relation: "own" })]), "自社配信（電子）");
  assert.equal(inPubLabel("pub_print", [ed({ media: "print", relation: "own" })]), "自社出版（紙）");
  assert.equal(inPubLabel("pub_digital", [ed({ media: "print" })]), null, "その媒体の刊行物が無ければ元の呼び名");
  assert.equal(inPubLabel("pub_sub_digital", sub), null, "再許諾はそのまま");
});

test("どこから入る分か：その媒体の版元（自社を除く）と、出版の再許諾の相手", () => {
  const eds = [ed({ media: "print", publisherName: "新紀元社" }), ed({ id: 2, media: "print", publisherName: "KADOKAWA" }),
               ed({ id: 3, media: "print", relation: "own" })];
  const conds = [cond({ id: 10, direction: "out", usageType: "sublicense", counterpartyName: "KADOKAWA", pubMedia: "print" }),
                 cond({ id: 11, direction: "out", usageType: "sublicense", counterpartyName: "海外社", pubMedia: "digital" })];
  assert.deepEqual(inSources("pub_print", eds, conds), ["新紀元社", "KADOKAWA"]);
  assert.deepEqual(inSources("pub_digital", eds, conds), ["海外社"]);
  assert.deepEqual(inSources("pub_sub_print", eds, conds), []);
});

test("流れ：媒体ごとに刊行物 → 許諾先との条件 → 作者との条件。条件の無い再許諾の刊行物は「条件なし」", () => {
  const eds = [
    ed({ id: 1, media: "print", publisherPartyId: 50, publisherName: "KADOKAWA", outConditionId: 10 }),
    ed({ id: 2, media: "print", publisherPartyId: 51, publisherName: "新紀元社", relation: "group" }),
    ed({ id: 3, media: "digital", publisherPartyId: 52, publisherName: "SB", cids: [{ cid: "C1", store: "Kindle" }] })
  ];
  const conds = [
    cond({ id: 10, direction: "out", usageType: "sublicense", counterpartyId: 50, pubMedia: "print" }),
    cond({ id: 12, direction: "out", usageType: "sublicense", counterpartyId: 60, pubMedia: "print" }),
    cond({ id: 20, usageType: "pub_print" }), cond({ id: 21, usageType: "pub_digital" }), cond({ id: 22, usageType: "pub_sub_print" })
  ];
  const lanes = buildFlow(eds, conds);
  assert.deepEqual(lanes.map((l) => l.media), ["print", "digital"]);
  const print = lanes[0]!;
  assert.deepEqual(print.editions.map((x) => [x.edition.id, x.outId, x.missingOut]), [[1, 10, false], [2, null, false]],
    "グループ会社は条件を持たないのが正しい");
  assert.deepEqual(print.looseOuts, [12]);
  assert.deepEqual(print.ins, [20, 22]);
  const digital = lanes[1]!;
  assert.deepEqual(digital.editions.map((x) => [x.edition.id, x.outId, x.missingOut]), [[3, null, true]]);
  assert.deepEqual(digital.ins, [21]);
  assert.deepEqual(buildFlow([], [cond({ usageType: "in_house" })]), [], "出版でなければ出さない");
});

test("対象の許諾先が決まっている作者の条件は、その相手からだけ入る", () => {
  const eds = [ed({ media: "digital", publisherName: "KADOKAWA" }), ed({ id: 2, media: "digital", publisherName: "SB" })];
  assert.deepEqual(inSources("pub_digital", eds, [], "SB"), ["SB"]);
  assert.deepEqual(inSources("pub_digital", eds, []), ["KADOKAWA", "SB"]);
});
