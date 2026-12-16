import { test } from "node:test";
import assert from "node:assert/strict";
import type { GridRow } from "../matters/grid.js";
import { missingFromGrid, missingPubTerms, unbilledEventIds } from "./doc-todo.js";

let seq = 0;
const row = (over: Record<string, unknown> = {}): GridRow => ({
  conditionId: ++seq, conditionNo: `C-${seq}`, name: `条件${seq}`, kind: "service", direction: "in",
  pricingModel: "fixed", currency: "JPY", flatAmount: 1000, unitAmount: null, ratePpm: null, status: "active",
  settlement: { done: false }, workId: null, usageType: null, workTitle: null, deliverableOwnership: null, licenseCount: 0,
  schedules: { total: 0, done: 0, dueOn: null, payOn: null, dueVaries: false, payVaries: false },
  order: null, terms: null, individual: null, rounds: [],
  events: { count: 0, latestOn: null, latestId: null, latestInspectedOn: null },
  settlementDoc: null, payment: null, ...over
} as unknown as GridRow);
const doc = { id: 9, documentNo: "PO-1", phase: "decided" };
const round = (eventId: number | null, hasDoc: boolean) => ({ scheduleId: null, seq: null, label: null, plannedAmount: null, dueOn: null,
  eventId, occurredOn: null, inspectedOn: null, quantity: null, amount: null, doc: hasDoc ? { id: 1, documentNo: "I-1", status: "issued", phase: "decided" } : null, payment: null });

test("発注書がまだの委託の条件は 1 件にまとめ、発注台帳を作る口にする", () => {
  const a = row(), b = row();
  const items = missingFromGrid([a, b, row({ order: doc })]);
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, "order");
  assert.deepEqual(items[0].conditionIds, [a.conditionId, b.conditionId]);
  assert.deepEqual(items[0].make, { type: "newOrderLedger" });
});

test("未発行の発注台帳の明細は、その台帳を開く口にする（台帳ごと）", () => {
  const items = missingFromGrid([row({ ledger: { orderId: 7, orderNo: "OL-7", state: "drafting" } }),
                                 row({ ledger: { orderId: 7, orderNo: "OL-7", state: "drafting" } })]);
  assert.equal(items.length, 1);
  assert.deepEqual(items[0].make, { type: "openOrderLedger", orderId: 7 });
  assert.equal(items[0].conditionIds.length, 2);
});

test("外部の発注番号・単体契約に載った条件・払い切りは、発注書がまだに数えない", () => {
  assert.deepEqual(missingFromGrid([row({ orderRef: "旧-1" }), row({ onStandalone: true }), row({ settlement: { done: true } })]), []);
});

test("実績があるのに検収書が無い回をまとめて、検収書の下書きにする（載った回は除く）", () => {
  const a = row({ order: doc, rounds: [round(11, true), round(12, false), round(null, false)] });
  const b = row({ order: doc, events: { count: 1, latestOn: null, latestId: 21, latestInspectedOn: null } });
  assert.deepEqual(unbilledEventIds(a), [12]);
  const items = missingFromGrid([a, b]);
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, "settlement");
  assert.deepEqual(items[0].eventIds, [12, 21]);
  assert.deepEqual(items[0].make, { type: "draft", templateKey: "inspection_certificate" });
});

test("利用許諾：条件書も個別契約も無ければ条件書の下書き（向きでひな形が違う）。出版はここでは拾わない", () => {
  const items = missingFromGrid([
    row({ kind: "license", direction: "in" }), row({ kind: "license", direction: "out" }),
    row({ kind: "license", direction: "in", usageType: "pub_print" }),
    row({ kind: "license", direction: "in", individual: { id: 1, agreementNo: "A-1", title: null } }),
    row({ kind: "license", direction: "in", terms: doc })
  ]);
  assert.deepEqual(items.map((i) => [i.kind, i.make]), [
    ["terms", { type: "draft", templateKey: "individual_license_terms_v5" }],
    ["terms", { type: "draft", templateKey: "pub_license_terms_v3" }]
  ]);
});

test("計算書：定額は下書き、ボードゲームは作品のページ、出版は出版の台帳、ほかは作家の台帳。許諾する側（OUT）は拾わない", () => {
  const ev = { rounds: [round(31, false)], terms: doc, kind: "license" };
  const items = missingFromGrid([
    row({ ...ev, pricingModel: "fixed" }),
    row({ ...ev, pricingModel: "rate", usageType: "in_house", workId: 5 }),
    row({ ...ev, pricingModel: "rate", usageType: "pub_print", workId: 6 }),
    row({ ...ev, pricingModel: "rate", workId: 8 }),
    row({ ...ev, pricingModel: "rate", direction: "out" })
  ]);
  assert.deepEqual(items.map((i) => i.make), [
    { type: "draft", templateKey: "royalty_statement" },
    { type: "workRoyalty", workId: 5 },
    { type: "workPubLedger", workId: 6 },
    { type: "authorLedger", workId: 8 }
  ]);
});

test("出版の条件書：その人宛ての条件書が 1 通も無い条件を 1 件にまとめる（下書きがある条件は除く）", () => {
  const c = (id: number, over: Record<string, unknown> = {}) => ({ id, conditionNo: null, name: `n${id}`, workId: id, workTitle: `作品${id}`, usageType: "pub_print",
    status: "active", pricingModel: "rate", ratePpm: null, role: "share", counterpartyId: 1, counterpartyName: "代表", sharePpm: 100000,
    agreementId: null, agreementNo: null, terms: [], ...over });
  assert.deepEqual(missingPubTerms(null), []);
  assert.deepEqual(missingPubTerms({ master: null, conditions: [c(1, { terms: [{ id: 1, documentNo: null, status: "draft", templateKey: null }] })] as never }), []);
  const [item] = missingPubTerms({ master: null, conditions: [c(1), c(2), c(3, { terms: [{ id: 2, documentNo: "T", status: "issued", templateKey: null }] })] as never });
  assert.deepEqual(item.conditionIds, [1, 2]);
  assert.deepEqual(item.make, { type: "pubDraft", works: 2, hasMaster: false, isV5: false, coauthored: true });
  // 自分が相手先の条件（取り分なし）が混じれば、共著だけではない。
  const [mixed] = missingPubTerms({ master: { id: 1, agreementNo: null, title: "", isV5: true },
                                    conditions: [c(1), c(2, { role: "own", sharePpm: null })] as never });
  assert.deepEqual(mixed.make, { type: "pubDraft", works: 2, hasMaster: true, isV5: true, coauthored: false });
});

test("古い版のひな形の文書：版の番号と訂正版の下書きを返し、発注書はここでは作り直せない", async () => {
  const { outdatedOf, outdatedTemplates } = await import("./doc-todo.js");
  assert.deepEqual(outdatedOf({ id: "5", template_key: "pub_coauthor_license", version_no: 2, current_no: 4, revise_draft_id: null }),
    { documentId: 5, templateKey: "pub_coauthor_license", versionNo: 2, currentVersionNo: 4, reviseDraftId: null, blocked: null });
  assert.equal(outdatedOf({ id: 6, template_key: "purchase_order", version_no: 1, current_no: 2, revise_draft_id: 9 }).blocked, "発注書は発注台帳から出し直します");
  assert.equal(outdatedOf({ id: 6, template_key: "x", version_no: 1, current_no: 2, revise_draft_id: "9" }).reviseDraftId, 9);
  // 文書が無ければ問い合わせない。
  let called = 0;
  assert.deepEqual(await outdatedTemplates({ query: async () => { called += 1; return { rows: [] }; } }, []), []);
  assert.equal(called, 0);
  const seen: unknown[][] = [];
  const got = await outdatedTemplates({ query: async (sql, params) => {
    seen.push(params ?? []);
    assert.match(sql, /d\.status = 'issued'/);
    assert.match(sql, /t\.current_version_id <> d\.template_version_id/);
    return { rows: [{ id: 3, template_key: "k", version_no: 1, current_no: 3, revise_draft_id: null }] };
  } }, [3, 4]);
  assert.deepEqual(seen, [[[3, 4]]]);
  assert.equal(got[0].documentId, 3);
});
