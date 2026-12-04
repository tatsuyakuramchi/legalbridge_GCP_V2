import test from "node:test";
import assert from "node:assert/strict";
import { renderItemName } from "./item-name.js";

test("定期払いの品目名の型：品目名・年・月・期間を埋める。型が空なら名前のまま", () => {
  const v = { name: "デザイン作成基本料金", from: "2026-11-01", to: "2026-11-30" };
  assert.equal(renderItemName("{品目名}(2026年11月ご依頼分)", v), "デザイン作成基本料金(2026年11月ご依頼分)");
  assert.equal(renderItemName("{品目名}（{年}年{月}月ご依頼分）", v), "デザイン作成基本料金（2026年11月ご依頼分）");
  assert.equal(renderItemName("{品目名} {期間}", v), "デザイン作成基本料金 2026/11/1〜11/30");
  assert.equal(renderItemName("", v), "デザイン作成基本料金");
  assert.equal(renderItemName(null, v), "デザイン作成基本料金");
  assert.equal(renderItemName("{品目名}（{年}年{月}月分）", { name: "保守", dueOn: "2027-01-31" }), "保守（2027年1月分）", "期間が無ければ予定日の月");
});
