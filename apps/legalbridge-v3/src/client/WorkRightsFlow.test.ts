import { test } from "node:test";
import assert from "node:assert/strict";
import { noticeKindOf } from "./WorkRightsFlow.js";

test("作品の画面のボタン：事前承諾が不要なら通知書、要・空なら承諾書", () => {
  assert.deepEqual(noticeKindOf({ consent: "covered" }), { kind: "notice", label: "通知書" });
  assert.deepEqual(noticeKindOf({ consent: "required" }), { kind: "consent", label: "承諾書" });
  assert.deepEqual(noticeKindOf({ consent: null }), { kind: "consent", label: "承諾書" });
});
