import test from "node:test";
import assert from "node:assert/strict";
import { publisherOptions } from "./PublisherSelect.js";

test("版元の候補：いまの版元・作品の版元・よく使う版元の順に、重ねずに並べる", () => {
  const base = [{ id: 1, name: "KADOKAWA" }, { id: 2, name: "新紀元社" }, { id: 3, name: "SBクリエイティブ" }];
  assert.deepEqual(publisherOptions(base, [], null).map((p) => p.id), [1, 2, 3]);
  assert.deepEqual(publisherOptions(base, [{ id: 2, name: "新紀元社" }], { id: 9, name: "ほかの版元" }).map((p) => p.id), [9, 2, 1, 3]);
  assert.deepEqual(publisherOptions(base, [], { id: 1, name: "KADOKAWA" }).map((p) => p.id), [1, 2, 3]);
});
