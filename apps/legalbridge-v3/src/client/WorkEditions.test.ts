import test from "node:test";
import assert from "node:assert/strict";
import { parseCids } from "./WorkEditions.js";

test("CID の入力：1 行に 1 つ。「書店：CID」か CID だけ", () => {
  assert.deepEqual(parseCids("Kindle：B0ABCDEF12\nBOOK☆WALKER: 100123456\n\n  777 888 \n"), [
    { cid: "B0ABCDEF12", store: "Kindle" }, { cid: "100123456", store: "BOOK☆WALKER" }, { cid: "777888", store: null }
  ]);
});

import { addPayload } from "./WorkMatrixEditor.js";

test("足す条件 → 送る形：OUT の出版の許諾は再許諾＋媒体、料率は百万分率、定額・卸単価は円", () => {
  const base = { key: "n1", workId: 7, counterpartyId: 9, counterpartyName: "KADOKAWA", basis: "" as const, termStart: "", termEnd: "",
                 autoRenew: false, exclusivity: "" as const };
  const out = addPayload({ ...base, direction: "out", kind: "out_pub_digital", amountKind: "rate", amount: "8.5%" });
  assert.equal(out.usageType, "sublicense");
  assert.equal(out.media, "digital");
  assert.equal(out.ratePpm, 85000);
  assert.equal(out.flatAmount, null);
  const inn = addPayload({ ...base, direction: "in", kind: "pub_print", amountKind: "flat", amount: "100,000円", basis: "receipts" as never });
  assert.deepEqual([inn.usageType, inn.media, inn.ratePpm, inn.flatAmount, inn.priceBasis], ["pub_print", null, null, 100000, "receipts"]);
});
