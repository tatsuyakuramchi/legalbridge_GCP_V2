import test from "node:test";
import assert from "node:assert/strict";
import { defaultPrintEntry, printReportForm } from "./print-form.js";

test("紙出版の報告の形：基準価格と部数があれば部数建て、部数が無ければ受領額建て。条件の基礎は既定を決めるだけ", () => {
  // 定価基準（空を含む）の条件。
  assert.equal(printReportForm(null, { quantity: 3000, unitAmount: 2800, grossAmount: 8_400_000 }), "copies");
  assert.equal(printReportForm("list", { quantity: 3000, unitAmount: 2800, grossAmount: null }), "copies");
  assert.equal(printReportForm(null, { quantity: 3000, unitAmount: null, grossAmount: 8_400_000 }), "legacy", "基準価格の無い古い報告");
  assert.equal(printReportForm(null, { quantity: null, unitAmount: null, grossAmount: 500_000 }), "receipts", "受領額だけの報告");
  // 受領額基準の条件。部数建てで入れた報告（報告額＝部数 × 基準価格）は部数建て。
  assert.equal(printReportForm("receipts", { quantity: 3000, unitAmount: 2800, grossAmount: 8_400_000 }), "copies");
  assert.equal(printReportForm("receipts", { quantity: 3000, unitAmount: 2800, grossAmount: 1_200_000 }), "receipts", "報告額が別に入っていればそれ");
  assert.equal(printReportForm("receipts", { quantity: 3000, unitAmount: null, grossAmount: 1_200_000 }), "receipts");
  assert.equal(printReportForm("receipts", { quantity: "", unitAmount: "", grossAmount: "1200000" }), "receipts");
  assert.equal(defaultPrintEntry("receipts"), "lump");
  assert.equal(defaultPrintEntry(null), "per_unit");
  assert.equal(defaultPrintEntry("list"), "per_unit");
});
