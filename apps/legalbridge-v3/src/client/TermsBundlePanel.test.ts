import { test } from "node:test";
import assert from "node:assert/strict";
import { bundleConfirmText } from "./TermsBundlePanel.js";

test("すべて 1 通にまとめる確認の文：載せる数、退く文書、捨てる下書きを出す", () => {
  const text = bundleConfirmText("条件書", { conditions: 5, works: 4, shared: 2, replaced: ["PUBT-1", "PUBL-2"], drafts: [9] });
  assert.match(text, /条件明細 5 本（4 作品。うち共著の取り分 2 本）を、「条件書」の下書き 1 通/);
  assert.match(text, /退く文書：PUBT-1、PUBL-2/);
  assert.match(text, /捨てる下書き：#9/);
  assert.doesNotMatch(bundleConfirmText("条件書", { conditions: 1, works: 1, shared: 0, replaced: [], drafts: [] }), /捨てる下書き|共著/);
});
