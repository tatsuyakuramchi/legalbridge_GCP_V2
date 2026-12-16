import { test } from "node:test";
import assert from "node:assert/strict";
import { depthOf } from "./route.js";
import { clearKept, keptValue } from "./kept.js";

test("depthOf：履歴の state から、アプリの中で進んだ歩数を読む（無ければ 0）", () => {
  assert.equal(depthOf(null), 0);
  assert.equal(depthOf(undefined), 0);
  assert.equal(depthOf({}), 0);
  assert.equal(depthOf({ lbDepth: 3 }), 3);
  // 壊れた値・負の値は 0（戻るボタンを出さない側に倒す）。
  assert.equal(depthOf({ lbDepth: -1 }), 0);
  assert.equal(depthOf({ lbDepth: "x" }), 0);
  assert.equal(depthOf({ lbDepth: 1.5 }), 0);
});

test("kept：覚えていない鍵は undefined、消せる", () => {
  clearKept();
  assert.equal(keptValue("works.keyword"), undefined);
});
