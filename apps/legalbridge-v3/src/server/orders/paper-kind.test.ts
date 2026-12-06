import test from "node:test";
import assert from "node:assert/strict";
import { paperChoicesFor, validPaperKind } from "./service.js";

test("補充・変更の書面の出し方：差分ごとに選べるもの", () => {
  assert.deepEqual(paperChoicesFor("supplement").map((c) => c.key), ["supplement", "change"]);
  assert.deepEqual(paperChoicesFor("split").map((c) => c.key), ["auto", "change", "supplement"]);
  // 変更だけ（受注者の承諾が要る）は補充にできない。
  assert.deepEqual(paperChoicesFor("change").map((c) => c.key), ["change"]);
  assert.deepEqual(paperChoicesFor("initial"), []);
});

test("選んだ出し方が差分に合わなければ自動に戻す", () => {
  assert.equal(validPaperKind("supplement", "change"), "change");
  assert.equal(validPaperKind("supplement", "supplement"), "auto");
  assert.equal(validPaperKind("split", "change"), "change");
  assert.equal(validPaperKind("split", "supplement"), "supplement");
  assert.equal(validPaperKind("change", "supplement"), "auto");
  assert.equal(validPaperKind("initial", "change"), "auto");
  assert.equal(validPaperKind("split", undefined), "auto");
});
