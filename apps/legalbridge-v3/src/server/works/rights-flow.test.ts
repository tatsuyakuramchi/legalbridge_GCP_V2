import test from "node:test";
import assert from "node:assert/strict";
import { coversOf, flowRoutes, flowWarnings, type FlowIn, type FlowOut } from "./rights-flow.js";

const inC = (id: number, partyId: number, usageType: string, over: Partial<FlowIn> = {}): FlowIn => ({
  id, conditionNo: `CI-${id}`, name: "", partyId, partyName: partyId === 1 ? "作者A" : "イラストB", workId: 1, workTitle: "ito",
  usageType, usageLabel: usageType === "oem" ? "自社製造・他社販売" : "再許諾", pricingModel: "revenue_rate",
  ratePct: 5, unitAmount: null, timing: "periodic", targetPartyId: null, targetPartyName: null, inStatement: true, consent: null, ...over
});
const outC = (id: number, partyId: number, usageType: string, workId: number): FlowOut => ({
  id, conditionNo: `CO-${id}`, name: "", partyId, partyName: partyId === 3 ? "Asmodee" : "Hobby Japan", workId, workTitle: null,
  usageType, usageLabel: usageType === "oem" ? "自社製造・他社販売" : "再許諾", languages: [], regions: [], agreementNo: null, covers: [], usageMissing: false
});
// 作品 1（ito）→ 2（英語版）
const lineageOf = (id: number) => id === 2 ? [2, 1] : [id];

test("許諾先に効く作者：同じ利用形態・作品かその元の作品・許諾先専用の条件が勝つ", () => {
  const ins = [inC(10, 1, "sublicense"), inC(11, 2, "sublicense"), inC(12, 1, "sublicense", { targetPartyId: 3 }), inC(13, 1, "oem")];
  assert.deepEqual(coversOf(outC(20, 3, "sublicense", 2), ins, lineageOf), [11, 12], "Asmodee には作者A の専用の条件、イラストB は一律");
  assert.deepEqual(coversOf(outC(21, 4, "sublicense", 2), ins, lineageOf), [10, 11], "ほかの許諾先には一律");
  assert.deepEqual(coversOf(outC(22, 4, "oem", 1), ins, lineageOf), [13]);
  assert.deepEqual(coversOf(outC(23, 4, "sublicense", 9), ins, lineageOf), [], "関係の無い作品");
});

test("確かめてほしいこと：作者のいない許諾先・払いが出ない作者・重複", () => {
  const ins = [inC(10, 1, "sublicense"), inC(11, 2, "sublicense"), inC(13, 1, "oem"), inC(14, 1, "oem")];
  const outs = [outC(20, 3, "sublicense", 2), outC(22, 4, "oem", 1), outC(24, 4, "sublicense", 9)];
  for (const o of outs) o.covers = coversOf(o, ins, lineageOf);
  const w = flowWarnings(ins, outs);
  assert.deepEqual(w.map((x) => x.kind).sort(), ["duplicate", "missing_author", "uncovered"]);
  assert.match(w.find((x) => x.kind === "missing_author")!.message, /Hobby Japan.*イラストB に払いが出ません/);
  assert.match(w.find((x) => x.kind === "duplicate")!.message, /作者A × ito × 自社製造・他社販売 の条件が 2 本/);
});

test("マッピングの行：作者の条件の利用区分ごと。許諾先は払いが出る作者の行、利用区分が空なら「利用区分なし」", () => {
  const ins = [inC(1, 1, "in_house"), inC(2, 1, "sublicense"), inC(3, 1, "oem"), inC(4, 1, "", { usageType: null })];
  const outs = [
    { ...outC(10, 3, "sublicense", 1), covers: [2] },
    { ...outC(11, 4, "oem", 1), covers: [] },
    { ...outC(12, 3, "", 1), usageType: null, usageMissing: true }
  ];
  const routes = flowRoutes(ins, outs);
  assert.deepEqual(routes.map((r) => [r.key, r.ins, r.outs, r.needsOut]), [
    ["in_house", [1], [], false],
    ["oem", [3], [11], true],
    ["sublicense", [2], [10], true],
    ["none", [4], [12], false]
  ]);
  // 自社製造・他社販売の行に販売先が無ければ、行はあるが許諾先は空（画面で「足す」）。
  assert.deepEqual(flowRoutes([inC(3, 1, "oem")], []).map((r) => [r.key, r.outs]), [["oem", []]]);
});

test("警告：利用区分が空の許諾先・料率でない作者の条件は払いの計算に入れない", () => {
  const ins = [inC(1, 1, "sublicense"), inC(2, 2, "in_house", { inStatement: false, pricingModel: "fixed" })];
  const outs = [{ ...outC(12, 3, "", 1), usageType: null, usageMissing: true, conditionNo: "CL-733" }];
  const w = flowWarnings(ins, outs);
  assert.equal(w.length, 1);
  assert.match(w[0]!.message, /CL-733）は利用区分が空です/);
});
