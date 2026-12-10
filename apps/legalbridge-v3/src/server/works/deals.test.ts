import test from "node:test";
import assert from "node:assert/strict";
import { dealTaskLabel, dealTaskSteps, isContractDoc, workDeals } from "./deals.js";
import { boardTasks } from "./board.js";
import type { DocumentSummary } from "../documents/repository.js";

const TODAY = "2026-12-09";
const term = (termStart: string | null, termEnd: string | null, autoRenew: boolean | null = null) =>
  ({ termStart, termEnd, autoRenew, renewMonths: null, renewStoppedOn: null });
const inC = (id: number, usageType: string, extra: Record<string, unknown> = {}) => ({
  id, partyId: 1, partyName: "作者A", usageType, pricingModel: "revenue_rate", ratePct: 5, unitAmount: null,
  consent: null, status: "active", term: term("2026-01-01", null), agreementNo: null, ...extra
}) as any;
const outC = (id: number, usageType: string, covers: number[], extra: Record<string, unknown> = {}) => ({
  id, partyId: 2, partyName: "販売社", usageType, covers, status: "active", term: term("2026-04-01", null), agreementNo: "AG-1", ...extra
}) as any;
const route = (key: string, ins: number[], outs: number[]) =>
  ({ key, label: "", note: "", needsOut: outs.length > 0, ins, outs, statementTemplate: "royalty_statement" as const });
const doc = (id: number, templateKey: string, phase: DocumentSummary["phase"], conditionId: number, extra: Partial<DocumentSummary> = {}): DocumentSummary => ({
  id, documentNo: phase === "draft" ? null : `DOC-${id}`, templateKey, templateLabel: templateKey, phase,
  status: phase === "draft" ? "draft" : "issued", conditions: [{ id: conditionId, conditionNo: null }],
  sentAt: phase === "sent" ? "2026-12-01T00:00:00Z" : null, sentVia: phase === "sent" ? "gmail" : null, receivedAt: null,
  inbound: false, past: false, imported: false, counterparty: "作者A", ...extra
}) as DocumentSummary;

test("自社製造：作者の条件をまとめて 1 取引。実績が無ければ作業、あれば済み", () => {
  const flow = { ins: [inC(1, "in_house"), inC(2, "in_house", { partyName: "作者B", ratePct: 3 })], outs: [], routes: [route("in_house", [1, 2], [])] };
  const none = workDeals({ flow, noticeDocs: [], sales: new Map([[1, { last: null, recent: 0 }]]), today: TODAY });
  assert.equal(none.length, 1);
  assert.equal(none[0].label, "自社製造・自社販売");
  assert.deepEqual(none[0].authors.map((a) => `${a.partyName} ${a.rate}`), ["作者A 5%", "作者B 3%"]);
  const sales = none[0].steps.find((s) => s.key === "sales-in_house")!;
  assert.equal(sales.state, "todo");
  assert.match(dealTaskLabel(none[0], sales), /自社製造・自社販売｜実績：販売・製造の実績がまだありません/);

  const seen = workDeals({ flow, noticeDocs: [], sales: new Map([[1, { last: "2026-11-30", recent: 3 }]]), today: TODAY });
  assert.equal(seen[0].steps.find((s) => s.key === "sales-in_house")!.state, "ok");
  // 実績を渡さなければ実績の手順は出さない。
  assert.equal(workDeals({ flow, noticeDocs: [], today: TODAY })[0].steps.some((s) => s.key.startsWith("sales")), false);
});

test("開始前の取引は scheduled。実績は問わない", () => {
  const flow = { ins: [inC(1, "in_house", { status: "scheduled", term: term("2027-01-01", "2029-12-31") })], outs: [], routes: [route("in_house", [1], [])] };
  const [d] = workDeals({ flow, noticeDocs: [], sales: new Map(), today: TODAY });
  assert.equal(d.state, "scheduled");
  assert.equal(d.steps.find((s) => s.key === "term-1")!.text, "2027-01-01 から開始");
  assert.equal(d.steps.some((s) => s.key.startsWith("sales")), false);
});

test("期間：満了が 90 日以内（自動更新なし）は確かめる。自動更新なら済み", () => {
  const ending = { ins: [inC(1, "in_house", { term: term("2024-03-01", "2027-02-28") })], outs: [], routes: [route("in_house", [1], [])] };
  const [d] = workDeals({ flow: ending, noticeDocs: [], today: TODAY });
  const t = d.steps.find((s) => s.key === "term-1")!;
  assert.equal(t.state, "warn");
  assert.match(t.text, /2027-02-28 で満了します/);
  const renewing = { ...ending, ins: [inC(1, "in_house", { term: term("2024-03-01", "2027-02-28", true) })] };
  assert.equal(workDeals({ flow: renewing, noticeDocs: [], today: TODAY })[0].steps.find((s) => s.key === "term-1")!.state, "ok");
});

test("他社販売：相手先ごとに 1 取引。承諾書が無ければ止まっている（blocked）。作者の期間が短ければ知らせる", () => {
  const flow = {
    ins: [inC(1, "oem", { term: term("2026-01-01", "2027-12-31") })],
    outs: [outC(9, "oem", [1], { term: term("2026-04-01", "2028-03-31") }), outC(10, "oem", [1], { partyName: "別の販売社", partyId: 3 })],
    routes: [route("oem", [1], [9, 10])]
  };
  const deals = workDeals({ flow, noticeDocs: [], today: TODAY });
  assert.deepEqual(deals.map((d) => `${d.label}/${d.partner}`), ["他社販売（OEM）/販売社", "他社販売（OEM）/別の販売社"]);
  assert.equal(deals[0].blocked, true);
  assert.ok(deals[0].steps.some((s) => s.key === "term-gap-1-9" && s.state === "warn"));
  // 相手先が期間の定めなしでも、作者の許諾が先に切れる。
  assert.ok(deals[1].steps.some((s) => s.key === "term-gap-1-10"));
  const consent = deals[0].steps.find((s) => s.key === "sl-1-9")!;
  assert.equal(consent.label, "承諾書（作者 作者A）");
  assert.match(dealTaskLabel(deals[0], consent), /販売社（他社販売）：作者A への承諾書がまだありません/);
});

test("承諾書の署名がそろえば blocked が外れ、手順は済み", () => {
  const flow = { ins: [inC(1, "sublicense")], outs: [outC(9, "sublicense", [1])], routes: [route("sublicense", [1], [9])] };
  const signed = doc(6, "sublicense_consent", "sent", 1, { receivedAt: "2026-12-05T00:00:00Z", sentVia: "cloudsign" });
  const [d] = workDeals({ flow, noticeDocs: [{ doc: signed, outConditionId: 9 }], today: TODAY });
  assert.equal(d.blocked, false);
  assert.equal(d.steps.find((s) => s.key === "sl-1-9")!.state, "ok");
  assert.equal(dealTaskSteps(d).length, 0);
});

test("契約・条件書：下書き・未送付・署名待ち・取り交わし済み・契約番号だけ・無い", () => {
  const flow = { ins: [inC(1, "in_house")], outs: [], routes: [route("in_house", [1], [])] };
  const step = (docs: DocumentSummary[], agreementNo: string | null = null) => workDeals({
    flow: { ...flow, ins: [inC(1, "in_house", { agreementNo })] }, noticeDocs: [], contractDocs: docs, today: TODAY
  })[0].steps.find((s) => s.key === "contract-1")!;
  assert.equal(step([doc(3, "individual_license_terms_v5", "draft", 1)]).state, "todo");
  assert.match(step([doc(3, "individual_license_terms_v5", "decided", 1)]).text, /DOC-3 が未送付/);
  assert.equal(step([doc(3, "individual_license_terms_v5", "sent", 1, { sentVia: "cloudsign" })]).state, "wait");
  assert.equal(step([doc(3, "individual_license_terms_v5", "sent", 1, { sentVia: "cloudsign", receivedAt: "2026-12-02T00:00:00Z" })]).state, "ok");
  assert.equal(step([doc(3, "", "decided", 1, { templateKey: null, imported: true })]).state, "ok");
  assert.equal(step([], "AG-9").text, "契約 AG-9");
  assert.equal(step([]).state, "warn");
  // 渡さなければ契約の手順を出さない。
  assert.equal(workDeals({ flow, noticeDocs: [], today: TODAY })[0].steps.some((s) => s.key.startsWith("contract")), false);
});

test("契約・条件書かどうか：通知書・計算書は外す", () => {
  assert.equal(isContractDoc({ templateKey: "individual_license_terms_v5", imported: false }), true);
  assert.equal(isContractDoc({ templateKey: "sublicense_notice", imported: false }), false);
  assert.equal(isContractDoc({ templateKey: "royalty_statement", imported: false }), false);
  assert.equal(isContractDoc({ templateKey: null, imported: true }), true);
});

test("入金：作者への報告が済んでいない入金は作業。無ければ参考", () => {
  const flow = {
    ins: [inC(1, "sublicense", { consent: "covered" })], outs: [outC(9, "sublicense", [1])], routes: [route("sublicense", [1], [9])],
    money: [{ outId: 9, received: 120000, byAuthor: {}, open: 2 }]
  };
  const notice = doc(5, "sublicense_notice", "sent", 1);
  const [d] = workDeals({ flow, noticeDocs: [{ doc: notice, outConditionId: 9 }], today: TODAY });
  assert.equal(d.blocked, false);
  const r = d.steps.find((s) => s.key === "receipt-9")!;
  assert.equal(r.state, "todo");
  assert.match(r.text, /2 件/);
  const quiet = workDeals({ flow: { ...flow, money: [{ outId: 9, received: 0, byAuthor: {}, open: 0 }] }, noticeDocs: [], today: TODAY })[0];
  assert.equal(quiet.steps.find((s) => s.key === "receipt-9")!.state, "info");
});

test("作品の作業：取引の手順が当てた条件書は、そのほかの文書の行に二重に出さない", () => {
  const flow = { ins: [inC(1, "in_house")], outs: [], routes: [route("in_house", [1], [])], warnings: [] };
  const terms = doc(3, "individual_license_terms_v5", "decided", 1);
  const deals = workDeals({ flow, noticeDocs: [], contractDocs: [terms], today: TODAY });
  const tasks = boardTasks({ flow, documents: [terms], noticeDocs: [], pay: null, deals });
  assert.equal(tasks.filter((t) => t.open.documentId === 3).length, 1);
  assert.match(tasks[0].label, /自社製造・自社販売｜契約・条件書（作者 作者A）：DOC-3 が未送付/);
});

test("同じ作者の条件が 2 本当たるときは条件番号で見分ける", () => {
  const flow = {
    ins: [inC(1, "oem", { conditionNo: "CL-1", consent: "covered" }), inC(2, "oem", { conditionNo: "CL-2" })],
    outs: [outC(9, "oem", [1, 2])], routes: [route("oem", [1, 2], [9])]
  };
  const [d] = workDeals({ flow, noticeDocs: [], today: TODAY });
  assert.deepEqual(d.steps.filter((s) => s.key.startsWith("sl-")).map((s) => s.label), ["通知書（作者 作者A CL-1）", "承諾書（作者 作者A CL-2）"]);
});
