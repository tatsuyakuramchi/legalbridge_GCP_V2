import test from "node:test";
import assert from "node:assert/strict";
import { FakeDatabase } from "../core/fake-db.js";
import { ConditionEventService } from "../conditions/event-service.js";
import { deemedCandidates, payRuleOf, recordReceipt } from "./receipt.js";
import { chosenRefs } from "../documents/issue-service.js";
import type { OrderSnapshot } from "./ledger.js";

test("支払日を支払条件の書き方にする（受領月の翌月）", () => {
  assert.equal(payRuleOf("末日"), "翌月末払い");
  assert.equal(payRuleOf("20日"), "翌月20日払い");
  assert.equal(payRuleOf("15"), "翌月15日払い");
});

const snap = (lines: Array<[number, string, string | null]>): OrderSnapshot => ({
  order: {},
  lines: lines.map(([conditionId, name, due]) => ({
    conditionId, name, fields: due === null ? {} : { due: { state: "set", text: due } }
  }))
});

test("みなし受領の候補：校了予定日が来ていて、提出があり、受領がまだの品目。提出が無ければ「未提出のまま過ぎた」", () => {
  const s = snap([[1, "KV", "2027-01-31"], [2, "カード", "2027-02-28"], [3, "ロゴ", "2027-01-10"], [4, "ラフ", null], [5, "期間", null]]);
  s.lines[4].fields.due = { state: "set", text: "2026年12月1日〜12月25日" };
  const r = deemedCandidates(s, "2027-02-01", new Set([1, 3]), new Set([3]));
  assert.deepEqual(r.deem, [{ conditionId: 1, due: "2027-01-31", name: "KV" }]);
  assert.deepEqual(r.missing, [], "2 は予定日前、3 は受領済み、4・5 は日付の納期が無い");
  assert.deepEqual(deemedCandidates(s, "2027-03-01", new Set([1]), new Set()).missing.map((m) => m.conditionId), [2, 3]);
  assert.deepEqual(deemedCandidates(null, "2027-03-01", new Set(), new Set()), { deem: [], missing: [] });
});

const db = (over: Partial<Record<string, Array<Record<string, unknown>>>> = {}) => new FakeDatabase((t) => {
  const pick = (k: string, d: Array<Record<string, unknown>>) => over[k] ?? d;
  if (t.includes("FROM order_lines WHERE order_id")) return pick("line", [{ x: 1 }]);
  if (t.includes("event_type IN ('final_notice', 'deemed_receipt')")) return pick("received", []);
  if (t.includes("FROM order_fields")) return pick("fields", [
    { condition_id: null, field_key: "PAYMENT_DAY", state: "set", value: "20日" },
    { condition_id: 8, field_key: "qty", state: "set", value: { quantity: 12, unit: "点" } }]);
  if (t.includes("FROM conditions c LEFT JOIN parties p")) return pick("cond", [{ id: 8, name: "カード絵柄", contract_form: "請負",
    quantity: 10, unit_amount: 30000, flat_amount: null, party_kind: "corporate" }]);
  if (t.includes("WHERE s.id = $1 AND s.condition_id = $2")) {
    return [{ id: 55, seq: 1, label: "受領", trigger_kind: "on_delivery", planned_amount: 360000, due_on: "2027-02-28",
              contract_form: null, service_from: null, service_to: null }];
  }
  if (t.includes("FROM condition_schedules s")) return pick("free", []);
  if (t.includes("INSERT INTO condition_schedules")) return [{ id: 55 }];
  if (t.includes("SELECT id, status, direction, rate_ppm, currency, kind, pricing_model, flat_amount FROM conditions")) {
    return [{ id: 8, status: "active", direction: "in", rate_ppm: null, currency: "JPY", kind: "service" }];
  }
  if (t.includes("INSERT INTO condition_events")) return [{ id: 901 }];
  return undefined;
});

test("受領：台帳の数量で金額を出し、台帳の支払日で支払期日を立て、回を足して実績（納品）を付ける", async () => {
  const d = db();
  const r = await recordReceipt(d, new ConditionEventService(d), { orderId: 1, conditionId: 8, receiptOn: "2027-02-28", actor: "a" });
  assert.equal(r.amount, 360000, "12 点 × ¥30,000（条件の 10 点ではなく台帳の確定した数量）");
  assert.equal(r.payRule, "翌月20日払い");
  assert.equal(r.payOn, "2027-03-20");
  assert.equal(r.scheduleId, 55);
  assert.equal(r.conditionEventId, 901);
  const sch = d.find("INSERT INTO condition_schedules")!;
  assert.deepEqual(sch.params, [8, 360000, "2027-02-28", "2027-03-20", "受領 2027-02-28"]);
  const ev = d.find("INSERT INTO condition_events")!;
  assert.ok(ev.params.includes("delivery") && ev.params.includes(55));
});

test("受領：実績の付いていない納品・検収の回があればそれを使い、受領日と支払期日を入れる", async () => {
  const d = db({ free: [{ id: 21 }] });
  const r = await recordReceipt(d, new ConditionEventService(d), { orderId: 1, conditionId: 8, receiptOn: "2027-02-28", actor: "a" });
  assert.equal(r.scheduleId, 21);
  assert.equal(d.all("INSERT INTO condition_schedules").length, 0);
  assert.deepEqual(d.find("UPDATE condition_schedules SET due_on")!.params, [21, "2027-02-28", "2027-03-20"]);
  assert.match(d.find("FROM condition_schedules s")!.text, /trigger_kind IN \('on_delivery', 'on_inspection'\)/, "着手金・定期の回は使わない");
});

test("受領にできない：明細に無い・受領済み・未定の欄が残る", async () => {
  const run = (over: Parameters<typeof db>[0]) => { const d = db(over); return recordReceipt(d, new ConditionEventService(d),
    { orderId: 1, conditionId: 8, receiptOn: "2027-02-28", actor: "a" }); };
  await assert.rejects(run({ line: [] }), /明細に条件 8 はありません/);
  await assert.rejects(run({ received: [{ x: 1 }] }), /もう受領になっています/);
  await assert.rejects(run({ fields: [{ condition_id: 8, field_key: "spec", state: "open", reason: "x", due_on: "2027-01-01" }] }),
    /未定の事項（仕様）が残る品目は受領にできません/);
});

test("発注台帳の文書は予定の回から明細を組まない（受領の回に化けない）", () => {
  assert.equal(chosenRefs({ _orderLedger: true }).orderLedger, true);
  assert.equal("orderLedger" in chosenRefs({}), false);
});

test("受領（外貨）：条件の額は最小通貨単位、台帳の単価は表示の単位。そろえて計算し、予定・実績には最小通貨単位で書く", async () => {
  const eur = { id: 8, name: "Card illustrations", contract_form: "請負", quantity: 10, unit_amount: 30000, flat_amount: null,
                currency: "EUR", party_kind: "corporate" };
  // 台帳は数量だけ（12 点）：EUR 300.00 × 12 ＝ EUR 3,600.00 ＝ 360000 セント。
  const seedPrice = db({ cond: [eur] });
  assert.equal((await recordReceipt(seedPrice, new ConditionEventService(seedPrice),
    { orderId: 1, conditionId: 8, receiptOn: "2027-02-28", actor: "a" })).amount, 360000);
  // 台帳で単価を EUR 350 に直した：350 × 12 ＝ EUR 4,200.00 ＝ 420000 セント（以前は 4200 と書いていた）。
  const ledgerPrice = db({ cond: [eur], fields: [
    { condition_id: 8, field_key: "qty", state: "set", value: { quantity: 12, unit: "pcs" } },
    { condition_id: 8, field_key: "price", state: "set", value: 350 }] });
  const r = await recordReceipt(ledgerPrice, new ConditionEventService(ledgerPrice),
    { orderId: 1, conditionId: 8, receiptOn: "2027-02-28", actor: "a" });
  assert.equal(r.amount, 420000);
  assert.equal(ledgerPrice.find("INSERT INTO condition_schedules")!.params[1], 420000);
});
