import { test } from "node:test";
import assert from "node:assert/strict";
import { allocationRole, buildAllocation, ppmText, type AllocationCondition } from "./allocation.js";

const cond = (over: Partial<AllocationCondition>): AllocationCondition => ({
  id: 1, conditionNo: null, name: "画集", direction: "in", kind: "license", usageType: "pub_print", pricingModel: "revenue_rate",
  ratePpm: 30_000, flatAmount: null, unitAmount: null, priceBasis: "list", currency: "JPY", status: "active", effectiveFrom: null,
  counterpartyId: 1, counterpartyName: "A社", distribution: null, shares: [], ...over
});

test("分配：画集（テーマ 3%・収録イラスト 7% を相手ごとの条件明細で）。紙・電子の列と合計", () => {
  const t = buildAllocation([
    cond({ id: 1, conditionNo: "CL-1", name: "画集｜紙出版（テーマ）", ratePpm: 30_000 }),
    cond({ id: 2, conditionNo: "CL-2", name: "画集｜電子出版（テーマ）", usageType: "pub_digital", ratePpm: 30_000 }),
    cond({ id: 3, conditionNo: "CL-3", name: "画集｜紙出版（収録イラスト）", ratePpm: 70_000, counterpartyId: 2, counterpartyName: "B" }),
    cond({ id: 4, conditionNo: "CL-4", name: "画集｜電子出版（収録イラスト）", usageType: "pub_digital", ratePpm: 70_000, counterpartyId: 2, counterpartyName: "B" }),
    // OUT・無効の条件は載せない。
    cond({ id: 5, direction: "out", counterpartyName: "版元" }),
    cond({ id: 6, status: "void", counterpartyName: "古い" })
  ]);
  assert.deepEqual(t.columns.map((c) => c.label), ["紙", "電子"]);
  assert.deepEqual(t.rows.map((r) => [r.role, r.partyName, r.cells.pub_print?.text, r.cells.pub_digital?.text]),
    [["テーマ", "A社", "3%", "3%"], ["収録イラスト", "B", "7%", "7%"]]);
  assert.equal(ppmText(t.totals.pub_print.ratePpm), "10%");
  assert.equal(ppmText(t.totals.pub_digital.ratePpm), "10%");
  assert.deepEqual(t.warnings, []);
});

test("分配：共著の取り分は実質料率の内訳。予約は予約後の合計。紙と電子の合計が違えば知らせる", () => {
  const t = buildAllocation([
    cond({ id: 1, ratePpm: 30_000 }),
    cond({ id: 2, ratePpm: 70_000, counterpartyId: 2, counterpartyName: "B", distribution: "direct",
      shares: [{ partyId: 2, partyName: "B", sharePpm: 600_000 }, { partyId: 3, partyName: "C", sharePpm: 400_000, viaCounterparty: true }] }),
    cond({ id: 3, ratePpm: 80_000, counterpartyId: 2, counterpartyName: "B", status: "scheduled", effectiveFrom: "2027-04-01" }),
    cond({ id: 4, usageType: "pub_digital", ratePpm: 30_000 })
  ]);
  const b = t.rows.find((r) => r.partyName === "B")!.cells.pub_print!;
  assert.equal(b.distribution, "当社から直接分配");
  assert.deepEqual(b.shares.map((s) => [s.partyName, ppmText(s.effectivePpm), s.via]), [["B", "4.2%", false], ["C", "2.8%", true]]);
  assert.deepEqual(b.scheduled, { conditionId: 3, text: "8%", effectiveFrom: "2027-04-01" });
  assert.equal(ppmText(t.totals.pub_print.ratePpm), "10%");
  assert.equal(ppmText(t.totals.pub_print.scheduledPpm), "11%");
  assert.ok(t.warnings.some((w) => /紙と電子で合計の料率が違います（紙 10%・電子 3%）/.test(w)));
});

test("分配：同じ相手・同じ取引モデルが 2 本、算定の基礎の違い、定額は合計に入れない", () => {
  const t = buildAllocation([
    cond({ id: 1, conditionNo: "CL-1" }),
    cond({ id: 2, conditionNo: "CL-2", priceBasis: "receipts" }),
    cond({ id: 3, counterpartyId: 9, counterpartyName: "D", pricingModel: "fixed", ratePpm: null, flatAmount: 50_000 })
  ]);
  assert.ok(t.warnings.some((w) => /A社の紙の条件明細が 2 本あります（CL-1・CL-2）/.test(w)));
  assert.ok(t.warnings.some((w) => /算定の基礎が違います（定価・本体価格・受領額）/.test(w)));
  assert.equal(t.totals.pub_print.ratePpm, 30_000);
  assert.equal(t.totals.pub_print.others, 1);
  assert.equal(t.rows.find((r) => r.partyName === "D")!.cells.pub_print!.text, "定額 ¥50,000");
});

test("分配：役割は作品の部分、無ければ条件名の最後の（ ）（版元の名前・紙／電子は役割にしない）", () => {
  assert.equal(allocationRole({ name: "画集｜紙出版", partName: "テーマ" }), "テーマ");
  assert.equal(allocationRole({ name: "画集｜紙出版（収録イラスト）" }), "収録イラスト");
  assert.equal(allocationRole({ name: "画集｜紙出版（株式会社KADOKAWA）", targetPartyName: "株式会社KADOKAWA" }), null);
  assert.equal(allocationRole({ name: "画集｜再許諾（紙）" }), null);
  assert.equal(allocationRole({ name: "画集｜紙出版" }), null);
});
