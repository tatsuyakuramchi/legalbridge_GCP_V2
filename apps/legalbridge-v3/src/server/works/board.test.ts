import test from "node:test";
import assert from "node:assert/strict";
import { boardParties, boardTasks } from "./board.js";
import type { DocumentSummary } from "../documents/repository.js";

const inC = (id: number, consent: "covered" | "required" | null, partyName = "作者A") =>
  ({ id, partyId: 1, partyName, consent }) as any;
const outC = (id: number, covers: number[], partyName = "販売社") => ({ id, partyId: 2, partyName, covers }) as any;
const doc = (id: number, templateKey: string, phase: DocumentSummary["phase"], extra: Partial<DocumentSummary> = {}): DocumentSummary => ({
  id, documentNo: phase === "draft" ? null : `DOC-${id}`, templateKey, templateLabel: templateKey, phase,
  status: phase === "draft" ? "draft" : phase === "void" ? "void" : phase === "superseded" ? "superseded" : "issued",
  conditions: [], sentAt: phase === "sent" ? "2026-12-01T00:00:00Z" : null, receivedAt: null,
  inbound: false, past: false, counterparty: "作者A", ...extra
}) as DocumentSummary;
const flow = (ins: any[], outs: any[], key = "oem") => ({
  ins, outs, warnings: [], routes: [{ key, label: "", note: "", needsOut: true, ins: ins.map((c) => c.id), outs: outs.map((o) => o.id), statementTemplate: "royalty_statement" as const }]
});

test("事前承諾が要で承諾書が無い：確かめる（承諾を得るまで始めない）", () => {
  const t = boardTasks({ flow: flow([inC(1, "required")], [outC(9, [1])]), documents: [], noticeDocs: [], pay: null });
  assert.equal(t.length, 1);
  assert.equal(t[0].tone, "warn");
  assert.match(t[0].label, /販売社（他社販売）：作者A への承諾書がまだありません/);
  assert.deepEqual(t[0].open, { tab: "rights", conditionIds: [1, 9] });
});

test("不要は通知書。未送付なら文書を開く、送れば作業は消える", () => {
  const n = doc(5, "sublicense_notice", "decided", { conditions: [{ id: 1, conditionNo: null }] });
  const f = flow([inC(1, "covered")], [outC(9, [1])]);
  const t = boardTasks({ flow: f, documents: [n], noticeDocs: [{ doc: n, outConditionId: 9 }], pay: null });
  assert.equal(t.length, 1);
  assert.match(t[0].label, /通知書 DOC-5 が未送付です/);
  assert.deepEqual(t[0].open, { documentId: 5 });
  const sent = { ...n, phase: "sent" as const };
  assert.equal(boardTasks({ flow: f, documents: [sent], noticeDocs: [{ doc: sent, outConditionId: 9 }], pay: null }).length, 0);
});

test("承諾書は送っても署名（受領）まで待ち。署名が来たら消える", () => {
  const c = doc(6, "sublicense_consent", "sent", { conditions: [{ id: 1, conditionNo: null }] });
  const f = flow([inC(1, null)], [outC(9, [1])], "sublicense");
  const t = boardTasks({ flow: f, documents: [c], noticeDocs: [{ doc: c, outConditionId: 9 }], pay: null });
  assert.equal(t[0].tone, "wait");
  assert.match(t[0].label, /販売社（再許諾）：作者A の承諾書 DOC-6 の署名待ちです/);
  const signed = { ...c, receivedAt: "2026-12-05T00:00:00Z" };
  assert.equal(boardTasks({ flow: f, documents: [signed], noticeDocs: [{ doc: signed, outConditionId: 9 }], pay: null }).length, 0);
});

test("事前承諾が要なのに通知書しかない：食い違いを知らせる", () => {
  const n = doc(5, "sublicense_notice", "sent", { conditions: [{ id: 1, conditionNo: null }] });
  const t = boardTasks({ flow: flow([inC(1, "required")], [outC(9, [1])]), documents: [n], noticeDocs: [{ doc: n, outConditionId: 9 }], pay: null });
  assert.equal(t[0].tone, "warn");
  assert.match(t[0].label, /事前承諾が「要」ですが、通知書しかありません/);
});

test("相手先の決まっていない通知書の下書き・ほかの文書の下書き／未送付を出し、支払文書の分は数だけ", () => {
  const loose = doc(7, "sublicense_notice", "draft", { conditions: [{ id: 1, conditionNo: null }] });
  const terms = doc(8, "individual_license_terms_v5", "decided");
  const statement = doc(10, "royalty_statement", "decided");
  const t = boardTasks({
    flow: { ins: [], outs: [], routes: [], warnings: [{ kind: "uncovered", message: "払いの出る作者がいません", conditionIds: [3] }] },
    documents: [terms, statement], noticeDocs: [{ doc: loose, outConditionId: null }],
    pay: { make: 2, unsent: 1, await: 1, overdue: 1, wait: 0, rounds: 5 }
  });
  assert.deepEqual(t.map((x) => x.tone), ["alert", "warn", "todo", "todo", "todo", "todo", "wait"]);
  assert.ok(t.some((x) => x.open.documentId === 7 && /下書きのまま/.test(x.label)));
  assert.ok(t.some((x) => x.open.documentId === 8 && /未送付/.test(x.label)));
  assert.ok(!t.some((x) => x.open.documentId === 10), "計算書は支払文書の行で数える");
  assert.ok(t.some((x) => x.key === "pay-overdue" && x.open.tab === "paydocs"));
});

test("帯：作者・許諾先は取引先ごとに 1 回", () => {
  const p = boardParties({ ins: [inC(1, null, "作者A"), { ...inC(2, null, "作者A") }], outs: [outC(9, [], "X社"), { ...outC(10, [], "X社"), partyId: 2 }] });
  assert.deepEqual(p.authors, [{ partyId: 1, name: "作者A" }]);
  assert.deepEqual(p.licensees, [{ partyId: 2, name: "X社" }]);
});

test("共著者の計算書がまだの回：受取人ごとの作業。出版は出版の台帳を受取人つきで開く", () => {
  const t = boardTasks({ flow: { ins: [], outs: [], routes: [], warnings: [] }, documents: [], noticeDocs: [],
    pay: { make: 0, unsent: 0, await: 0, overdue: 0, wait: 0, rounds: 1,
           payees: [{ partyId: 7, name: "夏本久美子", conditionId: 33, usageType: "pub_digital", round: "電子出版 第1回 2025年7月〜2026年6月" }] } });
  assert.equal(t.length, 1);
  assert.match(t[0].label, /共著者 夏本久美子 の計算書がまだありません/);
  assert.deepEqual(t[0].open, { tab: "pubLedger", payee: { partyId: 7, conditionId: 33 } });
});
