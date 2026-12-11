import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderDocumentHtml } from "./render.js";
import {
  amendmentBaseNo, amendOf, amendSummary, applyFeeAmendment, feeAmendmentErrors, feeAmendmentPatch, feeAmendmentWarnings,
  nextAmendmentNo, type FeeAmendmentDeps
} from "./fee-amendment.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const BODY = readFileSync(path.resolve(here, "../../../../../infra/v3/templates/fee_amendment.html"), "utf8");

const corp = {
  document: { number: "ARC-PO-2026-1142-A1", issuedOn: "2026-12-20" },
  company: { name: "株式会社アークライト", address: "東京都千代田区神田小川町1-2", rep: "代表取締役 青柳 昌行", bankInfo: "三菱UFJ銀行 神田支店 普通 0000000" },
  condition: { counterparty: { name: "タンサン株式会社", kind: "corporation", address: "東京都渋谷区神宮前0-0-0",
                               representativeTitle: "代表取締役", representativeName: "炭酸 太郎" } },
  bank: { bankName: "PayPay銀行", branchName: "ビジネス営業部", accountType: "ordinary", accountNumber: "1186869", holderKana: "タンサン（カ" },
  masterAgreement: { title: "業務委託基本契約", no: "ARC-SVC-2026-0014" }
};
const manualOf = (after: number, extra: Record<string, unknown> = {}) => ({
  _amend: {
    lines: [{ conditionId: 7, name: "パッケージデザイン_DTP制作業務", beforeMinor: 200000, afterMinor: after, reason: "仕様の追加", taxCategory: "taxable" }],
    baseNo: "ARC-PO-2026-1142",
    origin: { poNo: "ARC-PO-2026-1142", poDate: "2026-10-08" },
    settled: { inspectionNo: "ARC-INS-2026-0388", inspectedOn: "2026-12-10", paidMinor: 220000, paidOn: "2027-01-31" }
  },
  支払期日: "2027-02-28",
  ...extra
});

test("増額は兼支払通知書：差額に税をかけ、源泉徴収税計算前の額と仕入明細書の文言を出す", () => {
  const v = feeAmendmentPatch(corp, manualOf(260000));
  assert.equal(v.faIsIncrease, true);
  assert.equal(v.faKen, "兼 支払通知書");
  assert.equal(v.faTotalStr, "66,000円");
  assert.equal(v.faBank, "PayPay銀行 ビジネス営業部 普通 1186869 タンサン（カ");
  assert.equal(v.faPartyBRep, "代表取締役　炭酸 太郎");
  assert.match(v.faOriginHtml, /2026年10月8日付 発注書 <b class="mono">ARC-PO-2026-1142<\/b>（業務委託基本契約 ARC-SVC-2026-0014 に基づく個別契約）/);
  const html = renderDocumentHtml(BODY, { ...v, DOC_NO: "ARC-PO-2026-1142-A1", documentDate: "2026-12-20" });
  assert.match(html, /お支払い額（税込・源泉徴収税計算前）/);
  assert.match(html, /源泉徴収税を計算し控除した後の額/);
  assert.match(html, /仕入明細書を兼ねます/);
  assert.match(html, /＋60,000/);
  assert.doesNotMatch(html, /相殺/);
});

test("減額は兼請求書：返還だけ（相殺しない）、振込先は自社（アプリ設定）", () => {
  const v = feeAmendmentPatch(corp, manualOf(170000));
  assert.equal(v.faIsIncrease, false);
  assert.equal(v.faKen, "兼 請求書");
  assert.equal(v.faTotalStr, "33,000円");
  assert.equal(v.faBank, "三菱UFJ銀行 神田支店 普通 0000000");
  const html = renderDocumentHtml(BODY, { ...v, DOC_NO: "X", documentDate: "2027-01-15" });
  assert.match(html, /甲に返還する/);
  assert.match(html, /−30,000/);
  assert.doesNotMatch(html, /仕入明細書/);
  assert.doesNotMatch(html, /相殺/);
});

test("個人は 住所・氏名 で、代表者の行を出さない", () => {
  const person = { ...corp, condition: { counterparty: { name: "山田 花子", kind: "individual", address: "東京都" } } };
  const v = feeAmendmentPatch(person, manualOf(260000));
  assert.equal(v.faPartyBAddressLabel, "住所");
  assert.equal(v.faPartyBNameLabel, "氏名");
  assert.equal(v.faPartyBRep, "");
  assert.equal(v.faPartyBRows, 2);
  assert.equal(v.faHonorific, "様");
});

test("増額と減額の混在・変更なし・理由なしは止める", () => {
  const mixed = { _amend: { lines: [
    { conditionId: 1, name: "a", beforeMinor: 100, afterMinor: 200, reason: "x" },
    { conditionId: 2, name: "b", beforeMinor: 100, afterMinor: 50, reason: "y" }] } };
  assert.match(feeAmendmentErrors(mixed).join(), /別々の変更合意書/);
  assert.match(feeAmendmentErrors(manualOf(200000)).join(), /同じです/);
  assert.match(feeAmendmentErrors(manualOf(260000, { _amend: { lines: [{ conditionId: 1, name: "a", beforeMinor: 1, afterMinor: 2, reason: "" }] } })).join(), /理由/);
  assert.deepEqual(feeAmendmentErrors(manualOf(260000)), []);
  assert.ok(feeAmendmentWarnings({ ...corp, bank: null }, manualOf(260000)).some((w) => /振込先/.test(w.message)));
});

test("税は差額に税区分ごと（軽減は 8%）", () => {
  const s = amendSummary(amendOf({ _amend: { lines: [
    { conditionId: 1, name: "a", beforeMinor: 0, afterMinor: 1000, reason: "x", taxCategory: "taxable" },
    { conditionId: 2, name: "b", beforeMinor: 0, afterMinor: 1000, reason: "x", taxCategory: "reduced" }] } }));
  assert.equal(s.direction, "increase");
  assert.equal(s.taxMinor, 180);
  assert.equal(s.totalMinor, 2180);
});

test("番号は原契約の番号（枝番を外す）に -A1, -A2 …", () => {
  assert.equal(amendmentBaseNo("ARC-PO-2026-0027-v4"), "ARC-PO-2026-0027");
  assert.equal(amendmentBaseNo("ARC-PO-2026-0031-R2"), "ARC-PO-2026-0031");
  assert.equal(amendmentBaseNo(null), null);
  assert.equal(nextAmendmentNo("ARC-PO-2026-0027", []), "ARC-PO-2026-0027-A1");
  assert.equal(nextAmendmentNo("ARC-PO-2026-0027", ["ARC-PO-2026-0027-A1", "ARC-PO-2026-0027-A2-R2", "ARC-PO-2026-00270-A9"]),
               "ARC-PO-2026-0027-A3");
});

function fakeDb(manual: Record<string, unknown>) {
  return {
    query: async (sql: string) => {
      if (/FROM documents WHERE id/.test(sql)) return { rows: [{ document_no: "ARC-PO-2026-1142-A1", manual_inputs: manual, issued_on: "2026-12-20" }] };
      return { rows: [{ id: 7, name: "x", status: "active", flat_amount: 200000 }] };
    }
  } as any;
}
function recorder() {
  const calls: string[] = [];
  const deps: FeeAmendmentDeps = {
    updateEconomics: async (id, patch) => { calls.push(`econ ${id} ${patch.flatAmount}`); return { revisedTo: 70 }; },
    addEvent: async (id, ev) => { calls.push(`event ${id} ${ev.amount} ${ev.occurredOn}`); return { id: 900 }; },
    linkDocument: async (id, ids, doc) => { calls.push(`link ${id} ${ids} ${doc}`); return {}; },
    paymentFromEvents: async (ids, _a, o) => { calls.push(`pay ${ids} ${o.dueOn}`); return {}; },
    refund: async (r) => { calls.push(`refund ${r.direction} ${r.conditionId} ${r.amount} ${r.taxAmount} ${r.dueOn}`); return {}; }
  };
  return { calls, deps };
}

test("決定のあと（増額）：条件を改定し、新しい版に調整の実績を立てて結び、実績から支払を起こす", async () => {
  const { calls, deps } = recorder();
  await applyFeeAmendment(fakeDb(manualOf(260000)), deps, 55, "u");
  assert.deepEqual(calls, ["econ 7 260000", "event 70 60000 2026-12-20", "link 70 900 55", "pay 900 2027-02-28"]);
});

test("決定のあと（減額）：調整は負の額、返還は入金待ち（相殺しない）", async () => {
  const { calls, deps } = recorder();
  await applyFeeAmendment(fakeDb(manualOf(170000, { 効力発生日: "2027-01-15" })), deps, 56, "u");
  assert.deepEqual(calls, ["econ 7 170000", "event 70 -30000 2027-01-15", "link 70 900 56", "refund in 70 30000 3000 2027-02-28"]);
});

test("単価×数量の条件：合計は単価×数量、紙に内訳、決定で単価と数量（と合計の控え）を直す", async () => {
  const manual = { _amend: { lines: [{ conditionId: 7, name: "カード絵柄", pricingModel: "unit_rate", beforeMinor: 360000, afterMinor: 384000,
    beforeUnitMinor: 30000, beforeQuantity: 12, afterUnitMinor: 32000, afterQuantity: 12, keepsFlat: true, reason: "仕様の追加", taxCategory: "taxable" }] },
    支払期日: "2027-02-28" };
  const v = feeAmendmentPatch(corp, manual);
  assert.equal(v.faLines[0].detail, "単価×数量　30,000円 × 12 → 32,000円 × 12");
  assert.equal(v.faTotalStr, "26,400円");
  assert.match(renderDocumentHtml(BODY, { ...v, DOC_NO: "X", documentDate: "2026-12-20" }), /30,000円 × 12 → 32,000円 × 12/);
  const calls: string[] = [];
  const deps: FeeAmendmentDeps = {
    updateEconomics: async (id, patch) => { calls.push(`econ ${id} ${JSON.stringify(patch)}`); return {}; },
    addEvent: async (id, ev) => { calls.push(`event ${id} ${ev.amount}`); return { id: 1 }; },
    linkDocument: async () => ({}), paymentFromEvents: async () => ({}), refund: async () => ({})
  };
  const db = { query: async (sql: string) => /FROM documents WHERE id/.test(sql)
    ? { rows: [{ document_no: "A", manual_inputs: manual, issued_on: "2026-12-20" }] }
    : { rows: [{ id: 7, status: "active", pricing_model: "unit_rate", unit_amount: 30000, quantity: "12.0000", flat_amount: 360000 }] } } as any;
  await applyFeeAmendment(db, deps, 1, "u");
  assert.deepEqual(calls, ['econ 7 {"unitAmount":32000,"quantity":12,"flatAmount":384000}', "event 7 24000"]);
});

test("定期払い・レベニューシェア：その回だけを変える（条件は直さず、調整の実績にその回の期間を写す）", async () => {
  const manual = { _amend: { lines: [{ conditionId: 11, name: "保守（2026年11月分）", beforeMinor: 50000, afterMinor: 65000,
    eventId: 301, roundLabel: "2026年11月分", roundModel: "subscription", reason: "作業量の増加", taxCategory: "taxable" }] },
    支払期日: "2027-01-31" };
  const v = feeAmendmentPatch(corp, manual);
  assert.match(v.faLines[0].detail, /定期払いのうち「2026年11月分」の分だけ/);
  assert.match(v.faTerm1, /以後の回の報酬（金額・料率）は変更しない/);
  assert.equal(v.faTotalStr, "16,500円");
  assert.match(renderDocumentHtml(BODY, { ...v, DOC_NO: "X", documentDate: "2026-12-20" }), /以後の回の報酬/);
  assert.equal(amendOf(manual).lines[0]!.eventId, 301);
  const calls: string[] = [];
  const deps: FeeAmendmentDeps = {
    updateEconomics: async (id) => { calls.push(`econ ${id}`); return {}; },
    addEvent: async (id, ev) => { calls.push(`event ${id} ${ev.amount} ${ev.period}`); return { id: 90 }; },
    linkDocument: async (id, ids, doc) => { calls.push(`link ${id} ${ids.join(",")} ${doc}`); return {}; },
    paymentFromEvents: async (ids) => { calls.push(`pay ${ids.join(",")}`); return {}; },
    refund: async () => ({})
  };
  const db = { query: async (sql: string) => /FROM documents WHERE id/.test(sql)
    ? { rows: [{ document_no: "A", manual_inputs: manual, issued_on: "2026-12-20" }] }
    : { rows: [{ id: 11, status: "active", pricing_model: "subscription", flat_amount: 50000 }] } } as any;
  await applyFeeAmendment(db, deps, 5, "u");
  assert.deepEqual(calls, ["event 11 15000 2026年11月分", "link 11 90 5", "pay 90"]);
});

test("ふつうの条件の紙の合意事項 1 は従来どおり", () => {
  assert.equal(feeAmendmentPatch(corp, manualOf(260000)).faTerm1, "原契約に定める上記業務の報酬額を、上記「変更後」の額に変更する。");
});
