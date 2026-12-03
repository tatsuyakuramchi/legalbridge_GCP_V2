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
