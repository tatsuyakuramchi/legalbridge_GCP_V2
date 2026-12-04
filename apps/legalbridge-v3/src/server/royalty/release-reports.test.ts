import test from "node:test";
import assert from "node:assert/strict";
import { detailRowsOf, royaltyTermsText, type OutForDetail, type ReleaseReport } from "./release-reports.js";
import {
  STATEMENT_DETAIL_FIELD, STATEMENT_DETAIL_LINES, detailSeedRows, statementDetailPatch, withStatementDetail
} from "../documents/statement-detail.js";
import { lineFieldsFor } from "../documents/template-context.js";

const out = (patch: Partial<OutForDetail> = {}): OutForDetail => ({
  id: 7, conditionNo: "CL-2026-00900", name: "翻訳版（韓国語）", partyName: "Seoul Books", workTitle: "神我狩",
  currency: "USD", pricingModel: "revenue_rate", ratePpm: 80000, unitAmount: null, flatAmount: null,
  mgAmount: 100000, agAmount: null, priceBasis: "list", royaltyBase: null, regions: ["韓国"], languages: ["韓国語"], ...patch
});
const report = (patch: Partial<ReleaseReport> = {}): ReleaseReport => ({
  id: 1, conditionId: 7, editionLabel: "初版", brandName: "Dragon Label", territory: null,
  reportedOn: "2026-12-01", note: null, ...patch
});

test("印税率および算定条件：料率・算定の基礎・最低保証（外貨は最小単位から）", () => {
  assert.equal(royaltyTermsText(out()), "8%（現地の販売価格（定価・税抜） × 販売数量）／最低保証 USD 1,000");
  assert.equal(royaltyTermsText(out({ priceBasis: "receipts", mgAmount: null })), "8%（現地出版社の受領額）");
  assert.equal(royaltyTermsText(out({ royaltyBase: "純売上高", mgAmount: null })), "8%（純売上高）");
  assert.equal(royaltyTermsText(out({ pricingModel: "fixed", flatAmount: 500000, mgAmount: null })), "定額 USD 5,000");
  assert.equal(royaltyTermsText(out({ pricingModel: "none", mgAmount: null })), "—");
});

test("詳細書類の行：報告は版ごとに 1 行。地域は報告 → 条件。報告の無い OUT 条件も 1 行。3 項目はここでは空", () => {
  const rows = detailRowsOf([out(), out({ id: 8, conditionNo: "CL-2026-00901", partyName: "Taipei Press", regions: [] })],
    [report(), report({ id: 2, editionLabel: "新装版", territory: "韓国・北米" })]);
  assert.deepEqual(rows.map((r) => r.key), ["7:1", "7:2", "8:0"]);
  assert.deepEqual([rows[0]!.publisher, rows[0]!.territory, rows[0]!.currency, rows[0]!.firstPrintQty],
    ["Seoul Books／Dragon Label", "韓国", "USD", ""]);
  assert.equal(rows[1]!.territory, "韓国・北米");
  assert.deepEqual([rows[2]!.publisher, rows[2]!.territory], ["Taipei Press", "—"]);
});

test("詳細書類の明細：計算書の文書で 3 項目を入れる。空は「未報告」、外した行は出ない", () => {
  const ctx = { releaseDetails: detailRowsOf([out(), out({ id: 8, partyName: "Taipei Press" })], [report()]) };
  assert.deepEqual(lineFieldsFor("royalty_statement_pub"), ["rs_line_labels", STATEMENT_DETAIL_LINES]);
  const seeds = detailSeedRows(ctx);
  assert.deepEqual(seeds.map((r) => [r.key, r.title, r.priceCurrency]), [["7:1", "Seoul Books／Dragon Label", "USD"], ["8:0", "Taipei Press", "USD"]]);
  const on = { [STATEMENT_DETAIL_FIELD]: "付ける" };
  // 明細を直していない：全行、3 項目は未報告。
  const plain = statementDetailPatch(ctx, on).detailAnnex as Array<Record<string, string>>;
  assert.deepEqual(plain.map((r) => [r.firstPrintQty, r.retailPrice, r.releaseOn]), [["未報告", "未報告", "未報告"], ["未報告", "未報告", "未報告"]]);
  // 1 行目だけ入れて 2 行目は外した。
  const typed = statementDetailPatch(ctx, { ...on, [STATEMENT_DETAIL_LINES]: [
    { ...seeds[0], firstPrintQty: "3000", retailPrice: "18,000", priceCurrency: "krw", releaseOn: "2027-03-01" }
  ] }).detailAnnex as Array<Record<string, string>>;
  assert.equal(typed.length, 1);
  assert.deepEqual([typed[0]!.firstPrintQty, typed[0]!.retailPrice, typed[0]!.releaseOn], ["3,000 部", "KRW 18,000", "2027-03-01"]);
  // 通貨が空なら OUT 条件の通貨。価格の小数。
  const usd = statementDetailPatch(ctx, { ...on, [STATEMENT_DETAIL_LINES]: [{ key: "8:0", retailPrice: "19.5", priceCurrency: "" }] })
    .detailAnnex as Array<Record<string, string>>;
  assert.deepEqual([usd[0]!.retailPrice, usd[0]!.firstPrintQty], ["USD 19.50", "未報告"]);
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
