import test from "node:test";
import assert from "node:assert/strict";
import { revenueShareAmount } from "./event-service.js";

const base = { unitAmount: null, quantity: null, grossAmount: null, deductions: 0, ratePpm: 50000 };

test("レベニューシェア：報酬 ＝（売上 − 控除）× 料率。売上は入れた額か 基準価格 × 個数", () => {
  assert.deepEqual(revenueShareAmount({ ...base, grossAmount: 4200000 }), { gross: 4200000, amount: 210000 });
  assert.deepEqual(revenueShareAmount({ ...base, unitAmount: 1200, quantity: 3500 }), { gross: 4200000, amount: 210000 });
  assert.deepEqual(revenueShareAmount({ ...base, grossAmount: 4200000, deductions: 200000 }), { gross: 4200000, amount: 200000 });
  assert.deepEqual(revenueShareAmount({ ...base, grossAmount: 333, ratePpm: 33300 }), { gross: 333, amount: 11 }, "四捨五入（11.0889）");
});

test("レベニューシェア：料率・売上が無い、基準価格 × 個数 と売上が合わない、報酬の額が式と合わない、は断る", () => {
  assert.throws(() => revenueShareAmount({ ...base, grossAmount: 1000, ratePpm: null }), /料率がありません/);
  assert.throws(() => revenueShareAmount({ ...base }), /売上か、基準価格と個数/);
  assert.throws(() => revenueShareAmount({ ...base, unitAmount: 1200, quantity: 3500, grossAmount: 4000000 }), /売上 4000000 と合いません/);
  assert.throws(() => revenueShareAmount({ ...base, grossAmount: 1000, deductions: 2000 }), /控除は 0 以上、売上以下/);
  assert.throws(() => revenueShareAmount({ ...base, grossAmount: 4200000, amount: 4200000 }), /報酬の額 4200000 が/);
  assert.deepEqual(revenueShareAmount({ ...base, grossAmount: 4200000, amount: 210000 }), { gross: 4200000, amount: 210000 }, "合っていれば通す");
});

test("レベニューシェア：初回の算定はイニシャル（固定額）を引いた残額。マイナスなら 0。2 回目以降は引かない", () => {
  assert.deepEqual(revenueShareAmount({ ...base, grossAmount: 6000000, initialOffset: 200000 }), { gross: 6000000, amount: 100000 });
  assert.deepEqual(revenueShareAmount({ ...base, grossAmount: 1000000, initialOffset: 200000 }), { gross: 1000000, amount: 0 }, "算定 50,000 < イニシャル");
  assert.deepEqual(revenueShareAmount({ ...base, grossAmount: 6000000, initialOffset: 0 }), { gross: 6000000, amount: 300000 });
});
