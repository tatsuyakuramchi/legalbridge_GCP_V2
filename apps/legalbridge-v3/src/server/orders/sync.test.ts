import { test } from "node:test";
import assert from "node:assert/strict";
import { correctionChanges, minorFactor, patchSnapshot } from "./sync.js";
import type { OrderSnapshot } from "./ledger.js";

const row = (over: Record<string, unknown> = {}) => ({
  condition_id: 7, item_name: "イラスト", payment_terms: "請負", deliverable_ownership: "orderer",
  unit_price: 1200, quantity: 2, unit: "点", delivery_date: "2027-03-31", spec: "カラー", ...over
});

test("最小通貨単位の倍率：円は 1、ユーロは 100", () => {
  assert.equal(minorFactor("JPY"), 1);
  assert.equal(minorFactor("EUR"), 100);
});

test("訂正版で直した明細の欄だけを拾う。未定のままの欄は見ない", () => {
  const before = { _orderLedger: true, items: [row({ open: { due: { reason: "調整中", due: "2027-02-01" } } })] };
  const after = { _orderLedger: true, items: [row({ unit_price: 1500, quantity: 3, spec: "カラー（訂正）", delivery_date: "2027-04-30",
                                                    open: { due: { reason: "調整中", due: "2027-02-01" } } })] };
  const got = correctionChanges(before, after);
  assert.deepEqual(got.map((c) => [c.conditionId, c.key, c.to]), [[7, "price", "1500"], [7, "qty", "3 点"], [7, "spec", "カラー（訂正）"]]);
  assert.equal(got[0].value, 1500);
  assert.deepEqual(got[1].value, { quantity: 3, unit: "点" });
});

test("同じ値（1200 と \"1200\"、英文の契約形態）は直したことにしない", () => {
  const before = { items: [row({ payment_terms: "請負" })] };
  const after = { items: [row({ unit_price: "1200", payment_terms: "Contract for Work" })] };
  assert.deepEqual(correctionChanges(before, after), []);
});

test("発注全体の欄：文字の値の違いを拾う。発注日・特約・未定の欄・フォームが持たない値は見ない", () => {
  const before = { PAYMENT_DAY: "末日", ORDER_DATE: "2026-12-01", REMARKS: "旧", OVERALL_DUE: "x", _orderOpen: [{ key: "OVERALL_DUE" }] };
  const after = { PAYMENT_DAY: "20日", ORDER_DATE: "2026-12-02", SPECIAL_TERMS: "t", OVERALL_DUE: "y", _orderOpen: [{ key: "OVERALL_DUE" }] };
  const got = correctionChanges(before, after);
  // 備考は任意の欄なので、空にしたら「空のまま出す」。
  assert.deepEqual(got.map((c) => [c.key, c.to, c.blank]), [["PAYMENT_DAY", "20日", false], ["REMARKS", "", true]]);
});

test("写しに、直した値を当てる（次の発行で差分にならない）", () => {
  const snap: OrderSnapshot = {
    lines: [{ conditionId: 7, name: "イラスト", fields: { price: { state: "set", text: "1200" }, recv: { state: "set", text: "別途" } } }],
    order: { PAYMENT_DAY: "末日", REMARKS: "旧" }
  };
  const next = patchSnapshot(snap, [
    { conditionId: 7, key: "price", label: "単価", from: "1200", to: "1500", value: 1500, blank: false },
    { conditionId: 7, key: "recv", label: "受領", from: "別途", to: "", value: null, blank: true },
    { conditionId: null, key: "PAYMENT_DAY", label: "支払日", from: "末日", to: "20日", value: "20日", blank: false },
    { conditionId: null, key: "REMARKS", label: "備考", from: "旧", to: "", value: null, blank: true }
  ])!;
  assert.deepEqual(next.lines[0].fields, { price: { state: "set", text: "1500" } });
  assert.deepEqual(next.order, { PAYMENT_DAY: "20日" });
  // 元の写しは変えない。
  assert.equal(snap.lines[0].fields.price?.text, "1200");
});
