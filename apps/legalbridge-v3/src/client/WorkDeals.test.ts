import test from "node:test";
import assert from "node:assert/strict";
import { dealCounts, STEP_STATE } from "./WorkDeals.js";

test("取引の数え：有効・開始前・承諾待ち・済んでいない手順（済み・参考は数えない）", () => {
  const step = (state: keyof typeof STEP_STATE) => ({ key: state, label: "", state, text: "", open: {} });
  const c = dealCounts([
    { state: "active", blocked: true, steps: [step("warn"), step("ok"), step("info")] },
    { state: "active", blocked: false, steps: [step("todo"), step("wait")] },
    { state: "scheduled", blocked: false, steps: [step("info")] }
  ]);
  assert.deepEqual(c, { active: 2, scheduled: 1, blocked: 1, open: 3 });
});
