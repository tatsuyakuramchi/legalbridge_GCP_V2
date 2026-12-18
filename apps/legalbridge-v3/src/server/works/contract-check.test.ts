import { test } from "node:test";
import assert from "node:assert/strict";
import { countStages, docStage, eventStage, foldCheck, payOf, type CheckDocRaw, type CheckRow } from "./contract-check.js";

const doc = (id: number, over: Partial<CheckDocRaw> = {}): CheckDocRaw => ({
  id, documentNo: `ARC-PUBT-${id}`, status: "issued", templateKey: "pub_license_terms_v3", templateLabel: "条件書",
  sentAt: null, receivedAt: null, past: false, inbound: false, ...over });
const row = (conditionId: number, partyId: number, over: Partial<CheckRow> = {}): CheckRow => ({
  conditionId, conditionNo: `CL-${conditionId}`, usageType: "pub_print", workId: 1, workTitle: "作品A",
  counterpartyId: 10, counterpartyName: "代表", partyId, partyName: partyId === 10 ? "代表" : `共著${partyId}`,
  role: partyId === 10 ? "own" : "share", sharePpm: 500000, docs: [], ...over });

test("紙の段階：下書き → 決定済み → 送付済み → 締結済み（受領・過去分・取り込んだ紙）", () => {
  assert.equal(docStage(doc(1, { status: "draft" })), "draft");
  assert.equal(docStage(doc(1)), "decided");
  assert.equal(docStage(doc(1, { sentAt: "2026-12-01" })), "sent");
  assert.equal(docStage(doc(1, { sentAt: "2026-12-01", receivedAt: "2026-12-05" })), "signed");
  assert.equal(docStage(doc(1, { past: true })), "signed");
  assert.equal(docStage(doc(1, { inbound: true })), "signed");
});

test("共著：代表は締結済みでも、共著者の紙が無ければ作品は未作成。人ごとに無い条件を出す", () => {
  const signed = doc(1, { sentAt: "x", receivedAt: "y" });
  const works = foldCheck([
    row(1, 10, { docs: [signed] }), row(2, 10, { usageType: "pub_digital", docs: [signed] }),
    row(1, 20), row(2, 20, { usageType: "pub_digital" }),
    row(1, 30, { docs: [doc(2, { status: "draft" })] }), row(2, 30, { usageType: "pub_digital" })
  ]);
  assert.equal(works.length, 1);
  const w = works[0]!;
  assert.equal(w.stage, "none");
  assert.equal(w.coauthored, true);
  assert.equal(w.representative, false);
  assert.deepEqual(w.people.map((p) => [p.partyId, p.role, p.stage]), [[10, "own", "signed"], [20, "share", "none"], [30, "share", "none"]]);
  assert.deepEqual(w.people[1]!.missingConditionIds, [1, 2]);
  assert.deepEqual(w.people[2]!.missingConditionIds, [2], "紙は紙・電子の条件ごとに見る（下書きに載っていない電子は未作成）");
  assert.deepEqual(w.people[1]!.representatives, ["代表"]);
  assert.equal(w.people[0]!.docs.length, 1, "同じ紙は 1 回だけ");
});

test("条件の段階は、いちばん進んだ紙（旧い下書きが残っていても締結済みの紙があれば締結済み）。並びは遅れている作品が先", () => {
  const works = foldCheck([
    row(1, 10, { sharePpm: null, docs: [doc(1, { status: "draft" }), doc(2, { receivedAt: "y" })] }),
    row(5, 10, { workId: 2, workTitle: "作品B", sharePpm: null, docs: [doc(3, { sentAt: "x" })] }),
    row(6, 10, { workId: 3, workTitle: "作品C", sharePpm: null })
  ]);
  assert.deepEqual(works.map((w) => [w.workTitle, w.stage]), [["作品C", "none"], ["作品B", "sent"], ["作品A", "signed"]]);
  assert.equal(works[2]!.coauthored, false);
  assert.equal(works[2]!.people[0]!.coauthored, false);
  assert.deepEqual(countStages(works), { none: 1, draft: 0, decided: 0, sent: 1, signed: 1 });
});

test("支払まで：実績ごとに 計算書なし → 下書き → 支払なし → 予定 → 支払済み。人の段階はいちばん遅れている実績", () => {
  const st = (id: number, status: "issued" | "draft") => ({ id, documentNo: `ROY-${id}`, status });
  const ev = (id: number, statement: ReturnType<typeof st> | null, pay: string | null) =>
    ({ id, occurredOn: null, period: null, statement, payment: pay ? { id: id + 100, paymentNo: `P-${id}`, status: pay } : null });
  assert.equal(eventStage(ev(1, null, null)), "statement");
  assert.equal(eventStage(ev(1, st(1, "draft"), null)), "draft");
  assert.equal(eventStage(ev(1, st(1, "issued"), null)), "unpaid");
  assert.equal(eventStage(ev(1, st(1, "issued"), "planned")), "planned");
  assert.equal(eventStage(ev(1, st(1, "issued"), "paid")), "paid");

  const pay = payOf([
    { conditionId: 1, shared: true, sharePpm: 300000, events: [ev(1, st(9, "issued"), "paid"), ev(2, st(8, "issued"), null), ev(3, null, null)] },
    { conditionId: 2, shared: true, sharePpm: 300000, events: [ev(4, null, null)] }
  ], 20);
  assert.equal(pay.stage, "statement");
  assert.equal(pay.events, 4);
  assert.deepEqual(pay.unstated, [{ conditionId: 1, eventIds: [3], payeePartyId: 20 }, { conditionId: 2, eventIds: [4], payeePartyId: 20 }]);
  assert.deepEqual(pay.unpaid.map((d) => d.id), [8]);
  assert.deepEqual(pay.payments.map((p) => p.status), ["paid"]);
  // 取り分の無い条件は受取人を渡さない。実績が無ければ noEvents。
  assert.deepEqual(payOf([{ conditionId: 3, shared: false, sharePpm: null, events: [ev(5, null, null)] }], 10).unstated, [{ conditionId: 3, eventIds: [5] }]);
  assert.equal(payOf([{ conditionId: 3, shared: false, sharePpm: null, events: [] }], 10).stage, "noEvents");
  // 取り分を直接払う条件で、取り分に入っていない相手先には計算書・支払は無い。
  assert.equal(payOf([{ conditionId: 3, shared: true, sharePpm: null, events: [ev(6, null, null)] }], 10).stage, "noEvents");
});

test("作品全域：同じ人でも種類（出版・利用許諾・業務委託）ごとに 1 行。紙が無くても契約の根拠があれば締結済み扱い", () => {
  const works = foldCheck([
    row(1, 10, { category: "pub", sharePpm: null }),
    row(2, 10, { category: "order", usageType: null, sharePpm: null, covered: "発注番号の控え PO-1" }),
    row(3, 10, { category: "license", usageType: "in_house", sharePpm: null, docs: [doc(9, { status: "draft" })] })
  ]);
  const people = works[0]!.people;
  assert.deepEqual(people.map((p) => [p.category, p.stage]), [["license", "draft"], ["order", "signed"], ["pub", "none"]]);
  assert.deepEqual(people[1]!.covered, ["発注番号の控え PO-1"]);
  assert.deepEqual(people[1]!.missingConditionIds, []);
  assert.equal(works[0]!.coauthored, false, "同じ人の種類違いは共著ではない");
});

test("まき直せる条件：出版の共著で、決定済みの旧い条件書・契約書だけが載っている条件", () => {
  const works = foldCheck([
    row(1, 20, { docs: [doc(1)] }), row(2, 20, { usageType: "pub_digital", docs: [doc(1)] }),
    row(1, 30, { docs: [doc(2, { templateKey: "pub_coauthor_license" })] }),
    row(1, 40, { docs: [doc(3), doc(4, { status: "draft", templateKey: "pub_coauthor_license" })] }),
    row(1, 50),
    row(1, 10, { sharePpm: null, docs: [doc(5)] }),
    row(9, 60, { workId: 2, workTitle: "作品B", representative: true, docs: [doc(6)] })
  ]);
  const by = new Map(works.flatMap((w) => w.people).map((p) => [p.partyId, p.repaperConditionIds]));
  assert.deepEqual(by.get(20), [1, 2]);
  assert.deepEqual(by.get(30), [], "もう共著用の契約書がある");
  assert.deepEqual(by.get(40), [], "共著用の契約書の下書きが開いている");
  assert.deepEqual(by.get(50), [], "紙が無い（下書きを作る側）");
  assert.deepEqual(by.get(10), [], "取り分の無い相手先は共著ではない");
  assert.deepEqual(by.get(60), [], "代表が分配する条件");
});

test("まき直せる条件：差し替えで作った旧いひな形の下書きが開いていても、まき直せる（その下書きは捨てる）", () => {
  const works = foldCheck([row(1, 20, { docs: [doc(1), doc(2, { status: "draft" })] }), row(2, 30, { docs: [doc(3, { status: "draft" })] })]);
  const by = new Map(works.flatMap((w) => w.people).map((p) => [p.partyId, p.repaperConditionIds]));
  assert.deepEqual(by.get(20), [1]);
  assert.deepEqual(by.get(30), [], "決定済みの旧い文書が無い（ただの下書き）");
});
