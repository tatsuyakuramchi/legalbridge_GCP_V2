import test from "node:test";
import assert from "node:assert/strict";
import { renewText, renewUnitText } from "./WorkMatrixEditor.js";

test("まとめて直す：自動更新の欄の書き方（更新の単位は月数を年に直す。空は 1 年）", () => {
  assert.equal(renewUnitText(null), "1年");
  assert.equal(renewUnitText(12), "1年");
  assert.equal(renewUnitText(36), "3年");
  assert.equal(renewUnitText(18), "1年6か月");
  assert.equal(renewUnitText(6), "6か月");
  assert.equal(renewText(true, 36), "自動更新：する（3年ごと）");
  assert.equal(renewText(true, null), "自動更新：する（1年ごと）");
  assert.equal(renewText(false, 36), "自動更新：しない");
});

test("まとめて直す：版元からの再許諾の欄の書き方", async () => {
  const { viaText } = await import("./WorkMatrixEditor.js");
  assert.equal(viaText(true, "○○出版"), "版元から再許諾：○○出版");
  assert.equal(viaText(true, "  "), "版元から再許諾：あり");
  assert.equal(viaText(false, "○○出版"), "版元から再許諾：なし");
});

test("まとめて直す：電子書籍の集計のしかたの欄の書き方", async () => {
  const { cycleText } = await import("./WorkMatrixEditor.js");
  assert.equal(cycleText("毎年7月1日〜翌年6月30日を集計期間とし、10月末日までに支払う。"), "集計：年 1 回（7〜6月分は翌年10月末日）");
  assert.match(cycleText("毎年1月1日〜3月31日、4月1日〜6月30日、7月1日〜9月30日及び10月1日〜12月31日を集計期間とし、各集計期間の末日の翌々月末日までに支払う。"),
    /^集計：年 4 回（四半期ごと）（1〜3月分は5月末日、4〜6月分は8月末日、7〜9月分は11月末日、10〜12月分は翌年2月末日）$/);
  assert.equal(cycleText("別途協議"), "集計：読めない支払条件「別途協議」");
  assert.equal(cycleText(null), "集計：支払条件なし");
});

test("まとめて直す：地域・言語の欄の書き方（空は指定なし）", async () => {
  const { scopeText } = await import("./WorkMatrixEditor.js");
  assert.equal(scopeText(["全世界"], ["日本語"]), "地域：全世界／言語：日本語");
  assert.equal(scopeText(["日本", "台湾"], []), "地域：日本、台湾／言語：指定なし");
  assert.equal(scopeText(undefined, undefined), "地域：指定なし／言語：指定なし");
});
