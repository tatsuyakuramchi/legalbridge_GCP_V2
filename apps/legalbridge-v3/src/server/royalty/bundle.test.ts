import test from "node:test";
import assert from "node:assert/strict";
import { DomainError } from "../core/errors.js";
import { basisAmountOf, basisNoteOf, bundleLineFrom, bundleTotals, eventBundleLines, methodLabelOf } from "./bundle.js";
import { isLumpLine, LUMP_METHOD_LABEL } from "../documents/royalty-patch.js";
import type { CalculationPreview } from "./statement-service.js";

/** 試算の結果。必要な欄だけ埋める。 */
function preview(over: Record<string, any> = {}): CalculationPreview {
  const condition = {
    id: 5, conditionNo: "CL-2026-00042", currency: "JPY", pricingModel: "revenue_rate",
    name: "配信許諾（自社販売）", kind: "license", direction: "out", counterpartyId: 11,
    agreementTitle: "配信許諾基本契約", agreementNo: "AG-2026-0001",
    ratePct: 12.5, unitAmount: 0, mgAmount: 0, agAmount: 0, taxRatePct: 10,
    ...(over.condition ?? {})
  };
  const fee = {
    gross_ex_tax: 612000, after_acceptance: 612000,
    mg_topup_this_time: 0, mg_floor_applied: false,
    mg_consumed_this_time: 0, mg_remaining_after: 0, mg_fully_consumed: false,
    ag_offset_this_time: 0, ag_remaining_after: 0, ag_fully_consumed: false,
    actual_ex_tax: 612000, tax_rate: 10, tax_amount: 61200, total_inc_tax: 673200,
    formula_breakdown: "", ...(over.fee ?? {})
  };
  return {
    condition, fee,
    payment: { subtotalExTax: fee.actual_ex_tax, taxAmount: fee.tax_amount,
               totalIncTax: fee.total_inc_tax, withholdingTax: 0,
               netTransfer: fee.total_inc_tax, withholdingEnabled: false,
               ...(over.payment ?? {}) } as any,
    amounts: { grossMinor: fee.gross_ex_tax, netMinor: fee.actual_ex_tax,
               taxMinor: fee.tax_amount, agOffsetMinor: 0, mgTopupMinor: 0,
               ...(over.amounts ?? {}) },
    agConsumedBefore: 0, appliedVersion: null,
    reported: over.reported ?? { salesInput: 4896000 },
    period: over.period ?? "2026上期", occurredOn: null,
    events: over.events ?? [],
    payee: over.payee ?? null
  } as CalculationPreview;
}

test("束ねの行：契約名・契約番号・条件名が出る", () => {
  const line = bundleLineFrom(preview());
  assert.equal(line.conditionId, 5);
  assert.equal(line.contractTitle, "配信許諾基本契約");
  assert.equal(line.contractNumber, "AG-2026-0001");
  assert.equal(line.conditionName, "配信許諾（自社販売）");
  assert.equal(line.paymentJpy, 612000);
  assert.equal(line.ratePct, 12.5);
});

test("束ねの行：契約が無ければ条件番号を番号欄に置く", () => {
  // 何の分の行かが読めない紙は出さない。
  const line = bundleLineFrom(preview({ condition: { agreementTitle: null, agreementNo: null } }));
  assert.equal(line.contractNumber, "CL-2026-00042");
});

test("根拠額：料率は報告売上、数量ベースは有償数量×基準価格", () => {
  assert.equal(basisAmountOf(preview()), 4896000);
  assert.equal(
    basisAmountOf(preview({
      condition: { pricingModel: "unit_rate", unitAmount: 1200 },
      reported: { quantity: 500, sampleQuantity: 20 }
    })), 480 * 1200);
});

test("根拠額：料率でも数量ベースでもなければ総額を置く", () => {
  assert.equal(basisAmountOf(preview({ condition: { pricingModel: "fixed" } })), 612000);
});

test("計算の見出しは実績の種類で決まる", () => {
  assert.equal(methodLabelOf(preview()), "売上報告ベース");
  assert.equal(methodLabelOf(preview({ events: [{ eventType: "sublicense_receipt" }] })),
               "サブライセンス受領ベース");
  assert.equal(methodLabelOf(preview({ condition: { pricingModel: "unit_rate" } })), "製造数量ベース");
});

test("但し書きに算定期間・MG・AG が出る", () => {
  const note = basisNoteOf(preview({
    fee: { mg_floor_applied: true, mg_topup_this_time: 50000, ag_offset_this_time: 30000 },
    events: [{ eventType: "sales" }, { eventType: "sales" }]
  }));
  assert.match(note, /算定期間 2026上期/);
  assert.match(note, /MG適用 \+50,000/);
  assert.match(note, /AG充当 −30,000/);
  assert.match(note, /実績 2 件/);
});

test("数量ベースの但し書きに、基準価格の額が出る", () => {
  const note = basisNoteOf(preview({
    condition: { pricingModel: "unit_rate", unitAmount: 4000, currency: "JPY" },
    reported: { quantity: 4002, sampleQuantity: 0 }
  }));
  assert.match(note, /4,002個 × 基準価格 ¥4,000/);
});

test("合計：消費税は条件ごとの税額を足す（税区分が違いうる）", () => {
  const totals = bundleTotals([
    preview(),
    preview({
      condition: { id: 9, taxRatePct: 8 },
      fee: { actual_ex_tax: 100000, tax_amount: 8000, total_inc_tax: 108000 },
      amounts: { netMinor: 100000 }, reported: { salesInput: 800000 }
    })
  ]);
  assert.equal(totals.netExTax, 712000);
  assert.equal(totals.tax, 69200, "10% と 8% を総額に一律で掛けない");
  assert.equal(totals.basis, 5696000);
  assert.equal(totals.netMinor, 712000);
});

test("通貨や相手先の違う条件は1枚にまとめない", () => {
  assert.throws(
    () => bundleTotals([preview(), preview({ condition: { id: 9, currency: "USD" } })]),
    (e: unknown) => e instanceof DomainError && /通貨の違う条件/.test(e.message));
  assert.throws(
    () => bundleTotals([preview(), preview({ condition: { id: 9, counterpartyId: 22 } })]),
    (e: unknown) => e instanceof DomainError && /相手先の違う条件/.test(e.message));
});

test("共著の受取人宛ては宛先で見る：自分の条件と共著者の条件に取り分を持つ受取人は 1 枚にまとめる", () => {
  const takazawa = { partyId: 31, name: "高沢良太", sharePpm: 500000 };
  const totals = bundleTotals([
    preview({ payee: takazawa }),                                              // 自分が相手先の条件
    preview({ condition: { id: 9, counterpartyId: 22 }, payee: takazawa })     // 共著者（八木）が相手先の条件
  ]);
  assert.equal(totals.netExTax, 612000 * 2);
  assert.throws(
    () => bundleTotals([preview({ payee: takazawa }), preview({ condition: { id: 9 }, payee: { ...takazawa, partyId: 32 } })]),
    (e: unknown) => e instanceof DomainError && /相手先の違う条件/.test(e.message), "受取人が違えば 1 枚にしない");
});

test("1件も無ければ断る", () => {
  assert.throws(() => bundleTotals([]), (e: unknown) => e instanceof DomainError);
});

test("源泉は 1 枚の税込合計に 1 回掛ける（条件ごとに切り捨ててから足さない。支払と同じ額）", () => {
  const p = (net: number, tax: number, wh: number) => ({
    condition: { currency: "JPY", counterpartyId: 2534 }, payee: null, events: [], reported: {},
    fee: { actual_ex_tax: net, tax_amount: tax, total_inc_tax: net + tax },
    payment: { withholdingTax: wh, netTransfer: net + tax - wh, withholdingEnabled: true, withholdingParty: null },
    amounts: { netMinor: net }
  }) as any;
  // 295,926 → 税 29,592 → 源泉 33,235 ／ 2,928 → 税 292 → 源泉 328。別々なら 33,563、1 回なら 33,564。
  const t = bundleTotals([p(295926, 29592, 33235), p(2928, 292, 328)]);
  assert.equal(t.withholdingTax, 33564);
  assert.equal(t.netTransfer, 295926 + 29592 + 2928 + 292 - 33564);
});

test("束ねの行：出版（紙・電子）の条件は、条件 1 本にまとめた行にも媒体と作品名を持たせる", () => {
  // 単価 × 部数の紙出版は実績ごとの行にならない。媒体が無いと、出版の計算書の本文が空になる。
  const pub = bundleLineFrom(preview({
    condition: { pricingModel: "unit_rate", unitAmount: 3000, ratePct: 10 },
    reported: { quantity: 1000 }, period: "2026-09-30〜2026-09-30",
    events: [{ eventId: 1, conditionUsageType: "pub_print", workTitle: "ケダモノオペラ" }]
  }));
  assert.equal(pub.media, "紙");
  assert.equal(pub.workTitle, "ケダモノオペラ");
  assert.equal(pub.unitPrice, 3000);
  // 実績が 1 日だけのときの「X〜X」は 1 つにする。
  assert.equal(pub.period, "2026-09-30");

  const digital = bundleLineFrom(preview({ events: [{ eventId: 2, conditionUsageType: "pub_digital", workTitle: "作品" }] }));
  assert.equal(digital.media, "電子");
  assert.equal(digital.unitPrice, null);

  // 出版でない条件・実績の無い試算には足さない（ふつうの計算書の行は変わらない）。
  assert.equal(bundleLineFrom(preview({ events: [{ eventId: 3, conditionUsageType: "in_house" }] })).media, undefined);
  assert.equal(bundleLineFrom(preview()).media, undefined);
});

test("一括の回の行：計算は「一括（定額）」、率は 100%、期間と同じ見出しなら「対象期間」を付けない", () => {
  const label = "一括許諾料（紙・1回目）";
  const lines = eventBundleLines(preview({
    condition: { pricingModel: "revenue_rate", ratePct: 10 },
    reported: { grossOverrideMinor: 100000, lumpFee: true },
    events: [{ eventId: 21, basis: 100000, amount: 100000, period: label, basisNote: label,
               conditionUsageType: "pub_print", workTitle: "本" }]
  }));
  assert.equal(lines.length, 1);
  assert.equal(lines[0]!.methodLabel, LUMP_METHOD_LABEL);
  assert.equal(isLumpLine(lines[0]!), true);
  assert.equal(lines[0]!.ratePct, 100);
  assert.equal(lines[0]!.paymentJpy, 100000);
  assert.equal(lines[0]!.basisNote, label);
  assert.equal(lines[0]!.media, "紙");
});

test("出版で計算方式が定額の条件の行は一括（定額）。出版でない定額は「定額」のまま", () => {
  const ev = { eventId: 40, basis: 200000, amount: 200000, period: "2026年12月分", conditionUsageType: "pub_digital", workTitle: "本" };
  const pub = eventBundleLines(preview({ condition: { pricingModel: "fixed", ratePct: 0 }, reported: {}, events: [ev] }));
  assert.equal(pub[0]!.methodLabel, LUMP_METHOD_LABEL);
  assert.equal(pub[0]!.ratePct, 100);
  const game = eventBundleLines(preview({ condition: { pricingModel: "fixed", ratePct: 0 }, reported: {},
                                          events: [{ ...ev, conditionUsageType: "sublicense" }] }));
  assert.equal(game[0]!.methodLabel, "定額");
});
