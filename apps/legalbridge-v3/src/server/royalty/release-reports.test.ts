import test from "node:test";
import assert from "node:assert/strict";
import { detailRowsOf, royaltyTermsText, type OutForDetail, type ReleaseReport } from "./release-reports.js";
import { STATEMENT_DETAIL_FIELD, statementDetailPatch, withStatementDetail } from "../documents/statement-detail.js";

const out = (patch: Partial<OutForDetail> = {}): OutForDetail => ({
  id: 7, conditionNo: "CL-2026-00900", name: "翻訳版（韓国語）", partyName: "Seoul Books", workTitle: "神我狩",
  currency: "USD", pricingModel: "revenue_rate", ratePpm: 80000, unitAmount: null, flatAmount: null,
  mgAmount: 100000, agAmount: null, priceBasis: "list", royaltyBase: null, regions: ["韓国"], languages: ["韓国語"], ...patch
});
const report = (patch: Partial<ReleaseReport> = {}): ReleaseReport => ({
  id: 1, conditionId: 7, editionLabel: "初版", brandName: "Dragon Label", territory: null, firstPrintQty: 3000,
  retailPrice: 18000, priceCurrency: "KRW", releaseOn: "2027-03-01", reportedOn: "2026-12-01", note: null, ...patch
});

test("印税率および算定条件：料率・算定の基礎・最低保証（外貨は最小単位から）", () => {
  assert.equal(royaltyTermsText(out()), "8%（現地の販売価格（定価・税抜） × 販売数量）／最低保証 USD 1,000");
  assert.equal(royaltyTermsText(out({ priceBasis: "receipts", mgAmount: null })), "8%（現地出版社の受領額）");
  assert.equal(royaltyTermsText(out({ royaltyBase: "純売上高", mgAmount: null })), "8%（純売上高）");
  assert.equal(royaltyTermsText(out({ pricingModel: "fixed", flatAmount: 500000, mgAmount: null })), "定額 USD 5,000");
  assert.equal(royaltyTermsText(out({ pricingModel: "none", mgAmount: null })), "—");
});

test("詳細書類の行：報告は版ごとに 1 行。地域は報告 → 条件。報告の無い OUT 条件は「未報告」で 1 行", () => {
  const rows = detailRowsOf([out(), out({ id: 8, conditionNo: "CL-2026-00901", partyName: "Taipei Press", regions: [] })],
    [report(), report({ id: 2, editionLabel: "新装版", territory: "韓国・北米", retailPrice: 19.5, priceCurrency: null })]);
  assert.equal(rows.length, 3);
  assert.deepEqual([rows[0]!.publisher, rows[0]!.territory, rows[0]!.firstPrintQty, rows[0]!.retailPrice, rows[0]!.releaseOn],
    ["Seoul Books／Dragon Label", "韓国", "3,000 部", "KRW 18,000", "2027-03-01"]);
  assert.equal(rows[1]!.territory, "韓国・北米");
  assert.equal(rows[1]!.retailPrice, "USD 19.50", "通貨が空なら OUT 条件の通貨");
  assert.deepEqual([rows[2]!.publisher, rows[2]!.territory, rows[2]!.firstPrintQty, rows[2]!.releaseOn],
    ["Taipei Press", "—", "未報告", "未報告"]);
});

test("詳細書類の欄：既定は付けない。付けるで別紙、許諾先が無ければ別紙を出さずに印を立てる", () => {
  const ctx = { releaseDetails: detailRowsOf([out()], []) };
  assert.equal(statementDetailPatch(ctx, {}).hasDetailAnnex, false);
  assert.equal(statementDetailPatch(ctx, { [STATEMENT_DETAIL_FIELD]: "付けない" }).hasDetailAnnex, false);
  const on = statementDetailPatch(ctx, { [STATEMENT_DETAIL_FIELD]: "付ける" });
  assert.equal(on.hasDetailAnnex, true);
  assert.equal((on.detailAnnex as unknown[]).length, 1);
  assert.deepEqual(statementDetailPatch({}, { [STATEMENT_DETAIL_FIELD]: "付ける" }),
    { hasDetailAnnex: false, detailAnnex: [], detailAnnexEmpty: true });
  // 欄はひな形の宣言に足す（同じ名前の宣言があればそちら）。
  assert.equal(withStatementDetail([]).at(-1)!.name, STATEMENT_DETAIL_FIELD);
  assert.equal(withStatementDetail([]).at(-1)!.default, "付けない");
  assert.equal(withStatementDetail([{ name: STATEMENT_DETAIL_FIELD, label: "x" }]).length, 1);
});
