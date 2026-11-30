import test from "node:test";
import assert from "node:assert/strict";
import { parseCids } from "./WorkEditions.js";

test("CID の入力：1 行に 1 つ。「書店：CID」か CID だけ", () => {
  assert.deepEqual(parseCids("Kindle：B0ABCDEF12\nBOOK☆WALKER: 100123456\n\n  777 888 \n"), [
    { cid: "B0ABCDEF12", store: "Kindle" }, { cid: "100123456", store: "BOOK☆WALKER" }, { cid: "777888", store: null }
  ]);
});
