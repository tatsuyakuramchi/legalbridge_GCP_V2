import { test } from "node:test";
import assert from "node:assert/strict";
import { docGroupOf, needsAction } from "./WorkBoard.js";

test("書類のまとまり：条件書 → 通知書・承諾書 → 計算書 → 発注書・検収書 → そのほか", () => {
  assert.equal(docGroupOf("individual_license_terms_v5").label, "契約書・条件書");
  assert.equal(docGroupOf("license_master_v5").label, "契約書・条件書");
  assert.equal(docGroupOf("sublicense_consent").label, "通知書・承諾書");
  assert.equal(docGroupOf("royalty_statement_pub").label, "許諾料の計算書");
  assert.equal(docGroupOf("inspection_certificate").label, "発注書・検収書");
  assert.equal(docGroupOf(null).label, "そのほか");
});

test("要対応：下書き・未送付・署名待ちの承諾書", () => {
  assert.ok(needsAction({ phase: "draft", templateKey: "x", receivedAt: null }));
  assert.ok(needsAction({ phase: "decided", templateKey: "x", receivedAt: null }));
  assert.ok(needsAction({ phase: "sent", templateKey: "sublicense_consent", receivedAt: null }));
  assert.ok(!needsAction({ phase: "sent", templateKey: "sublicense_consent", receivedAt: "2026-12-05" }));
  assert.ok(!needsAction({ phase: "sent", templateKey: "sublicense_notice", receivedAt: null }));
});
