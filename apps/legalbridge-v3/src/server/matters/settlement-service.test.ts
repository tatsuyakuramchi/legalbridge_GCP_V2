import test from "node:test";
import assert from "node:assert/strict";
import { combine, conditionOutcome, isContinuing, isFinished, termEnded } from "./settlement-service.js";

test("回が続く支払：決済の型が 期間で決まる・回数無制限。型が空なら料率・定期課金・額の決まらない単価", () => {
  assert.equal(isContinuing({ settlementMode: "term_bound", pricingModel: "fixed", flatAmount: 100000 }), true,
    "月額の顧問料（定額でも期間で決まる）は継続");
  assert.equal(isContinuing({ settlementMode: "open", pricingModel: "revenue_rate" }), true);
  assert.equal(isContinuing({ settlementMode: "once", pricingModel: "revenue_rate" }), false, "型を人が決めていればそれに従う");
  assert.equal(isContinuing({ settlementMode: "fixed_count", pricingModel: "fixed", flatAmount: 300000 }), false);
  assert.equal(isContinuing({ settlementMode: null, pricingModel: "revenue_rate" }), true);
  assert.equal(isContinuing({ settlementMode: null, pricingModel: "subscription" }), true);
  assert.equal(isContinuing({ settlementMode: null, pricingModel: "unit_rate", flatAmount: null }), true);
  assert.equal(isContinuing({ settlementMode: null, pricingModel: "unit_rate", flatAmount: 50000 }), false,
    "単価×数量で額が決まっていれば払い切る");
  assert.equal(isContinuing({ settlementMode: null, pricingModel: "fixed", flatAmount: 50000 }), false);
});

test("条件 1 本：払い切り（完了扱い）は支払完了、回が続く支払は締結済みなら継続、それ以外は未了", () => {
  assert.equal(conditionOutcome({ settled: true, continuing: false, contracted: false }), "paid");
  assert.equal(conditionOutcome({ settled: true, continuing: true, contracted: true }), "paid", "閉じた継続は支払完了");
  assert.equal(conditionOutcome({ settled: false, continuing: true, contracted: true }), "continuing");
  assert.equal(conditionOutcome({ settled: false, continuing: true, contracted: false }), "open", "締結前の継続は未了");
  assert.equal(conditionOutcome({ settled: false, continuing: false, contracted: true }), "open", "払い切る支払は締結だけでは済まない");
  assert.equal(conditionOutcome({ settled: false, continuing: true, contracted: true, ended: true }), "ended",
    "継続は契約期間が終われば期間終了");
  assert.equal(conditionOutcome({ settled: false, continuing: true, contracted: true, ended: true, owed: true }), "continuing",
    "期間が終わっても未払・検収済み未払が残れば継続のまま");
});

test("契約期間の終わり：条件の期間（自動更新を数える）、無ければ合意の満了・解除", () => {
  const base = { termEnd: null, autoRenew: false, renewMonths: null, renewStoppedOn: null,
                 agreementStatus: "executed", agreementExpiresOn: null, agreementAutoRenewal: false };
  assert.equal(termEnded({ ...base, termEnd: "2026-11-30" }, "2026-12-13"), true);
  assert.equal(termEnded({ ...base, termEnd: "2026-12-31" }, "2026-12-13"), false);
  assert.equal(termEnded({ ...base, termEnd: "2025-12-31", autoRenew: true, renewMonths: 12 }, "2026-12-13"), false,
    "自動更新する条件は更新後の期間の満了まで続く");
  assert.equal(termEnded(base, "2026-12-13"), false, "期間の無い継続は合意が生きている限り続く");
  assert.equal(termEnded({ ...base, agreementStatus: "terminated" }, "2026-12-13"), true);
  assert.equal(termEnded({ ...base, agreementExpiresOn: "2026-10-31" }, "2026-12-13"), true);
  assert.equal(termEnded({ ...base, agreementExpiresOn: "2026-10-31", agreementAutoRenewal: true }, "2026-12-13"), false);
});

test("台帳・案件：未了が 1 本でもあれば進行中、継続が混じれば継続、全部払い切りなら支払完了、条件が無ければ判定しない", () => {
  assert.equal(combine([]), "none");
  assert.equal(combine(["paid", "paid"]), "paid");
  assert.equal(combine(["paid", "continuing"]), "continuing");
  assert.equal(combine(["continuing", "open"]), "open");
  assert.equal(combine(["paid", "ended"]), "ended");
  assert.equal(combine(["ended", "continuing"]), "continuing");
  assert.equal(isFinished("paid"), true);
  assert.equal(isFinished("ended"), true);
  assert.equal(isFinished("continuing"), false, "継続は完了にしない（取引中）");
});
