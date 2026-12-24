import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { renderDocumentHtml } from "./render.js";
import { buildTemplateContext } from "./template-context.js";
import { buildIntlPoSheet } from "./intl-po-sheet.js";
import { classify, overlayLines, revisionPaper, snapshotOf, withMarks, type FieldRow } from "../orders/ledger.js";

/**
 * 海外向け（英文）の発注書を発注台帳から出す（orders.intl。ひな形 intl_purchase_order の r7。infra/v3/290）。
 * 値は ipo として差す。台帳を通さない海外発注書（ipo なし）は r6 と同じに出る。
 */
const T = "../../../../../infra/v3/templates/";
const read = (name: string) => readFileSync(new URL(T + name, import.meta.url), "utf8");
const r7 = read("intl_purchase_order_r7_body.html");
const r6 = read("intl_purchase_order_v3_body.html");
const terms = read("terms_spot_intl_2026.html");
const TERMS = "{{#unless HAS_BASE_CONTRACT}}{{> terms_spot_intl_2026}}{{/unless}}";

const seeds = [
  { condition_id: 1, item_name: "Key visual illustration", quantity: 1, unit: "pc", unit_price: 1200, amount_ex_tax: 1200,
    payment_terms: "請負", deliverable_ownership: "発注者", delivery_date: "2027-02-28", payment_date: "2027-03-31", calc_method: "FIXED", spec: "A3, 350dpi" },
  { condition_id: 2, item_name: "Card illustrations", quantity: 10, unit: "pcs", unit_price: 300, amount_ex_tax: 3000,
    payment_terms: "請負", deliverable_ownership: "発注者", delivery_date: "2027-03-15", payment_date: "2027-04-30", calc_method: "FIXED" }
];
const field = (conditionId: number | null, key: string, over: Partial<FieldRow>): FieldRow =>
  ({ conditionId, key, state: "set", value: null, reason: null, dueOn: null, ...over });
const before = [field(2, "qty", { state: "open", reason: "Depends on the final game design", dueOn: "2027-01-31" }),
                field(1, "insp", { value: "Within 5 business days" })];
const after = [field(2, "qty", { value: { quantity: 12, unit: "pcs" } }), before[1], field(1, "price", { value: 1500 })];
const overallOpen = (due: string) => [{ key: "OVERALL_DUE", reason: "Release date not fixed", due }];

const context = { condition: { currency: "USD", counterparty: { name: "Noa Vassalli" } }, company: { name: "Arclight, Inc." } };
function render(body: string, manual: Record<string, unknown>) {
  const ctx = buildTemplateContext("intl_purchase_order", context, manual);
  return renderDocumentHtml(body.replace("__TERMS_BLOCK__", TERMS),
    { ORDER_NO: "ARC-PO-2027-0001", VENDOR_NAME: "Noa Vassalli", PROJECT_TITLE: "Game X artwork", SHOW_SIGN_SECTION: true, ...manual, ...ctx },
    { terms_spot_intl_2026: terms });
}
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

test("当初の発注：未定の事項があれば PROVISIONAL。未定は理由と予定期日つきで品目の下と一覧に出し、額は確定分だけを数える", () => {
  const items = overlayLines(seeds, before);
  const out = text(render(r7, { _orderLedger: true, items, _orderOpen: overallOpen("2027-02-10"), _orderMailCc: "po@example.com",
                                INSPECTION_RULE: "Within ten (10) business days after receipt" }));
  assert.match(out, /PURCHASE ORDER PROVISIONAL/);
  assert.match(out, /This is an initial Purchase Order\. The matters marked “To be determined”/);
  assert.match(out, /USD 1,200 \+ amounts to be determined/, "数量が未定の品目は小計に入れない");
  assert.match(out, /Quantity To be determined \(Depends on the final game design; by January 31, 2027\)/);
  assert.match(out, /MATTERS TO BE DETERMINED .*Order as a whole — Overall final approval \(target\) Release date not fixed February 10, 2027/);
  assert.match(out, /No\.2 — Quantity Depends on the final game design January 31, 2027/);
  assert.match(out, /Inspection Within 5 business days/, "原則と違う検査は品目の下に");
  assert.match(out, /GENERAL CONDITIONS .*Inspection Within ten \(10\) business days after receipt/);
  assert.match(out, /state the PO No\. in the subject line of your e-mail and copy \(CC\) po@example\.com/);
  assert.match(out, /Contract type: Contract for Work/, "契約形態は紙では英語");
  assert.match(out, /STANDARD TERMS AND CONDITIONS/, "基本契約なしの第 1 版には約款が付く");
  assert.match(out, /ACCEPTANCE Please confirm your acceptance of this Purchase Order/);
});

test("未定の事項が無ければ種別の印も当初の発注である旨も出さない。差し替え元があれば「supersedes」の旨を書く", () => {
  const out = text(render(r7, { _orderLedger: true, items: seeds, _supersedes: { documentNo: "ARC-PO-2026-0091", issuedOn: "2026-03-05" } }));
  assert.doesNotMatch(out, /PROVISIONAL|To be determined|MATTERS TO BE DETERMINED/);
  assert.match(out, /restates and supersedes Purchase Order No\. ARC-PO-2026-0091 dated March 5, 2026/);
  assert.match(out, /Fixed Fee Subtotal USD 4,200/);
});

const revised = (kind: "supplement" | "change") => {
  const l1 = overlayLines(seeds, before);
  const l2 = overlayLines(seeds, after);
  const s1 = snapshotOf(l1, { VENDOR_EMAIL: "a@example.com" }, overallOpen("2027-02-10"));
  const s2 = snapshotOf(l2, { VENDOR_EMAIL: "b@example.com" }, overallOpen("2027-03-10"));
  const cls = classify(s1, s2);
  const paper = revisionPaper(s1, s2, cls, { kind, revisionNo: 2, baseNo: "ARC-PO-2027-0001", baseDate: "2027-01-05",
    changeCategory: "spec_change", changeReason: "Larger format requested", costText: "Unit price raised", lang: "en", currency: "USD" });
  return { paper, manual: { _orderLedger: true, items: withMarks(l2, cls.marks, (_k, t) => t), _revision: paper, _orderOpen: overallOpen("2027-03-10") } };
};

test("補充の書面：1 ページ目は定めた事項・予定期日の延長・なお未定の事項。署名欄は置かず交付の記録。約款は付けない", () => {
  const { manual } = revised("supplement");
  const out = text(render(r7, manual));
  assert.match(out, /PURCHASE ORDER SUPPLEMENT · Rev\. 2/);
  assert.match(out, /This notice supplements Purchase Order No\. ARC-PO-2027-0001 dated January 5, 2027/);
  assert.match(out, /MATTERS NOW SPECIFIED .*No\.2 Card illustrations Quantity 12 pcs/);
  assert.match(out, /EXTENDED \(AS AGREED\) .*February 10, 2027 → March 10, 2027/);
  assert.match(out, /MATTERS STILL TO BE DETERMINED/);
  assert.match(out, /Contractor's contact a@example\.com → b@example\.com Changed/);
  assert.match(out, /RECORD OF DELIVERY/);
  assert.match(out, /does not require the Contractor's signature/);
  assert.doesNotMatch(out, /ORDER SUMMARY|■ ACCEPTANCE|STANDARD TERMS AND CONDITIONS|We hereby place the following order/);
  assert.match(out, /Quantity 12 pcs Now fixed/, "明細の確定の印");
});

test("変更の書面：変更の区分・理由・費用、変更前 → 変更後。明細は変わる品目だけ。受注者の承諾の署名", () => {
  const { manual, paper } = revised("change");
  assert.equal(paper.change_category, "Change of specifications requested by the Purchaser");
  assert.deepEqual(paper.changes, [{ item: "No.1 Key visual illustration", label: "Unit price", old: "USD 1,200", now: "USD 1,500" }]);
  const out = text(render(r7, manual));
  assert.match(out, /PURCHASE ORDER AMENDMENT · Rev\. 2/);
  assert.match(out, /MATTERS AMENDED .*Unit price USD 1,200 USD 1,500/);
  assert.match(out, /ACCEPTANCE OF AMENDMENT .*This amendment takes effect when signed by the Contractor/);
  assert.match(out, /Unit price USD 1,200 → USD 1,500 Changed/);
  assert.match(out, /Fixed Fee Subtotal \(whole order, as supplemented or amended\) USD 5,100/, "小計は発注全体（1,500 + 300 × 12）");
  assert.doesNotMatch(out, /STANDARD TERMS AND CONDITIONS/);
});

test("変更の書面の明細は affected の品目だけ（番号は発注全体の並びのまま）", () => {
  const sheet = buildIntlPoSheet(seeds, { currency: "USD", revision: { kind: "change", revision_no: 3, affected: [2] } });
  assert.deepEqual(sheet.items.map((r) => [r.line_no, r.item_name]), [["2", "Card illustrations"]]);
  assert.equal(sheet.subtotal, 4200);
});

test("台帳を通さない海外発注書（一括作成・文書作成の画面）は r6 と同じに出る", () => {
  const manual = { items: seeds, SPECIAL_TERMS: "None." };
  const norm = (html: string) => html.replace(/ipo-v3-2026-1[02]r[67]/, "").replace(/\s+/g, " ").replace(/> </g, "><");
  assert.equal(norm(render(r7, manual)), norm(render(r6, manual)));
  assert.equal(buildTemplateContext("intl_purchase_order", context, manual).ipo, undefined);
});

const monthly = { condition_id: 9, item_name: "Monthly advisory services", quantity: 6, unit: "month", unit_price: 500, amount_ex_tax: 3000,
  payment_terms: "準委任", deliverable_ownership: "発注者", calc_method: "SUBSCRIPTION", term_start: "2027-01-01", term_end: "2027-06-30" };
const withTerms = (paymentTerms: string | null, item: Record<string, unknown>, ledger = true) => {
  const manual = { ...(ledger ? { _orderLedger: true } : {}), items: [item] };
  const ctx = buildTemplateContext("intl_purchase_order", { ...context, conditions: [{ id: 9, kind: "service", paymentTerms }] }, manual);
  return text(renderDocumentHtml(r7.replace("__TERMS_BLOCK__", ""), { ORDER_NO: "ARC-PO-2026-0001", ...manual, ...ctx }, { terms_spot_intl_2026: terms }));
};

test("定期払いの Payment date：台帳の支払期日 → 条件の支払条件 → 60 日以内。not set は出さない", () => {
  const invoice = "Payment by the last day of the month in which the Purchaser receives the invoice";
  for (const ledger of [true, false]) {
    const out = withTerms(invoice, monthly, ledger);
    assert.match(out, /Payment date: by the last day of the month in which the Purchaser receives the invoice/);
    assert.match(out, /Contract type: Quasi-mandate/);
    assert.doesNotMatch(out, /not set/);
  }
  const ruled = withTerms(invoice, { ...monthly, payment_rule: "end of the following month" });
  assert.match(ruled, /Payment date: end of the following month/);
  assert.equal(ruled.match(/end of the following month/g)!.length, 1, "同じ文を品目の下に重ねない");
  assert.match(withTerms(null, monthly), /Payment date: within sixty \(60\) days after receipt/);
  assert.match(withTerms(invoice, { ...monthly, billing_day: 31, billing_timing: "NEXT_MONTH", cycle: "MONTHLY" }),
    /Payment date: end of the following month/, "支払日の入っている行はそのまま");
});
