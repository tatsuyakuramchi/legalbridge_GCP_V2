import test from "node:test";
import assert from "node:assert/strict";
import { calcBasisText, calcKindOf, withCalcBasis } from "./calc-basis.js";

test("算定方式：時間精算で分けた行 → 料率 → 定期（計算方式・定期の回・畳んだ行）→ 固定", () => {
  assert.equal(calcKindOf({ sc_role: "base", calc_method: "FIXED" }), "time");
  assert.equal(calcKindOf({ calc_method: "ROYALTY" }), "royalty");
  assert.equal(calcKindOf({ calc_method: "SUBSCRIPTION" }), "periodic");
  assert.equal(calcKindOf({ calc_method: "FIXED", trigger_kind: "periodic" }), "periodic", "単価×数量で登録した委託料の定期払い");
  assert.equal(calcKindOf({ calc_method: "FIXED", folded: true }), "periodic");
  assert.equal(calcKindOf({ calc_method: "FIXED" }), "fixed");
  assert.equal(calcKindOf({}), "fixed", "未選択は固定");
});

test("根拠の行：固定は 単価 × 数量。定額だけの行は名前だけ", () => {
  assert.equal(calcBasisText({ calc_method: "FIXED", unit_price: 30000, quantity: 12 }), "単価 ¥30,000 × 数量 12");
  assert.equal(calcBasisText({ calc_method: "FIXED", unit_price: 30000, quantity: 12, inspected_quantity: 5 }), "単価 ¥30,000 × 数量 5", "検収した数量");
  assert.equal(calcBasisText({ calc_method: "FIXED", amount_ex_tax: 180000 }), "");
  assert.equal(calcBasisText({ calc_method: "FIXED", unit_price: 150000, quantity: 1 }), "", "数量 1 は式にしない");
  assert.deepEqual(withCalcBasis({ calc_method: "FIXED", amount_ex_tax: 180000, item_name: "検討作業" }),
    { calc_method: "FIXED", amount_ex_tax: 180000, item_name: "検討作業", calc_kind: "fixed", calc_label: "固定", basis_text: "" });
});

test("根拠の行：定期払いは畳んだ行なら 1回あたり × 全n回、1 回分なら定額", () => {
  assert.equal(calcBasisText({ calc_method: "SUBSCRIPTION", folded: true, period_count: 12, period_amount_each: 35000, period_interval: "毎月" }),
    "1回あたり ¥35,000 × 全12回（毎月）");
  assert.equal(calcBasisText({ calc_method: "SUBSCRIPTION", amount_ex_tax: 35000 }), "定額 ¥35,000（1回分）");
});

test("根拠の行：ロイヤリティは報酬の名称・料率・式。時間積算は行の役割ごと", () => {
  assert.equal(calcBasisText({ calc_method: "ROYALTY", reward_label: "インセンティブ報酬", rate_pct: 5, formula_text: "¥1,200 × 3,500個 × 5%" }),
    "インセンティブ報酬　料率 5%　¥1,200 × 3,500個 × 5%");
  assert.equal(calcBasisText({ sc_role: "base", sc_hours_text: "40 時間", sc_unit_text: "200,000 円／月" }), "基本委託料 200,000 円／月　包括枠への充当 40 時間");
  assert.equal(calcBasisText({ sc_role: "overage", sc_hours_text: "6 時間", sc_unit_text: "6,000 円／h" }), "超過単価 6,000 円／h × 6 時間");
  assert.equal(calcBasisText({ sc_role: "shortfall", sc_hours_text: "3 時間", sc_unit_text: "−5,000 円／h" }), "控除単価 5,000 円／h × 3 時間");
});

test("根拠の行：ロイヤリティは 基準価格 × 個数 × 料率。基準価格が無ければ売上。控除は引いてから料率", () => {
  const base = { calc_method: "ROYALTY", reward_label: "インセンティブ報酬", rate_pct: 5 };
  assert.equal(calcBasisText({ ...base, royalty_base_price: 1200, royalty_quantity: 3500, royalty_gross: 4200000 }),
    "インセンティブ報酬　基準価格 ¥1,200 × 個数 3,500 × 料率 5%");
  assert.equal(calcBasisText({ ...base, royalty_gross: 4200000 }), "インセンティブ報酬　売上 ¥4,200,000 × 料率 5%");
  assert.equal(calcBasisText({ ...base, royalty_gross: 4200000, royalty_deductions: 200000 }),
    "インセンティブ報酬　（売上 ¥4,200,000 − 控除 ¥200,000）× 料率 5%");
  assert.equal(calcBasisText({ calc_method: "ROYALTY", rate_pct: 5 }), "料率 5%", "数字が無ければ料率だけ");
});

test("根拠の行：定期払いの単位。日額 × 暦の日数、任意の区間、半期", () => {
  const p = { calc_method: "SUBSCRIPTION", period_from: "2026-12-01", period_to: "2026-12-20" };
  assert.equal(calcBasisText({ ...p, period_unit: "day", amount_ex_tax: 600000 }), "日額 ¥30,000 × 20日（2026/12/1〜12/20）");
  assert.equal(calcBasisText({ ...p, period_unit: "day", amount_ex_tax: 600001 }), "20日分 ¥600,001（2026/12/1〜12/20）", "手で直した額は日額にしない");
  assert.equal(calcBasisText({ calc_method: "FIXED", trigger_kind: "periodic", period_unit: "range", period_from: "2026-12-01", period_to: "2027-01-15", amount_ex_tax: 200000 }),
    "定額 ¥200,000（2026/12/1〜2027/1/15 の分）");
  assert.equal(calcBasisText({ ...p, period_unit: "half_year", period_to: "2027-05-31", amount_ex_tax: 900000 }), "定額 ¥900,000（半期 1回分・2026/12/1〜2027/5/31）");
  assert.equal(calcBasisText({ ...p, amount_ex_tax: 35000 }), "定額 ¥35,000（1回分）", "単位が無ければ今までどおり");
});

test("根拠の行：レベニューシェアの初回はイニシャルを引いた残額と書く。イニシャルの行は固定として出す", () => {
  assert.equal(calcBasisText({ calc_method: "ROYALTY", reward_label: "インセンティブ報酬", rate_pct: 5, royalty_gross: 6000000, amount_ex_tax: 100000 }),
    "インセンティブ報酬　売上 ¥6,000,000 × 料率 5%　＝ ¥300,000、イニシャル ¥200,000 を差し引いた残額");
  assert.equal(calcBasisText({ calc_method: "ROYALTY", reward_label: "インセンティブ報酬", rate_pct: 5, royalty_gross: 6000000, amount_ex_tax: 300000 }),
    "インセンティブ報酬　売上 ¥6,000,000 × 料率 5%", "2 回目以降");
  assert.equal(calcKindOf({ calc_method: "ROYALTY", amount_ex_tax: 200000 }), "fixed");
  assert.equal(calcBasisText({ calc_method: "ROYALTY", amount_ex_tax: 200000 }), "イニシャル（固定額）");
});

test("単位は自由な言葉：数量の単位（個・点）、定期払いの単位の呼び名（週）。行で直した期間・根拠が先", () => {
  assert.equal(calcBasisText({ calc_method: "FIXED", unit_price: 30000, quantity: 12, unit: "点" }), "単価 ¥30,000 × 数量 12 点");
  assert.equal(calcBasisText({ calc_method: "ROYALTY", rate_pct: 5, royalty_base_price: 1200, royalty_quantity: 3500, royalty_gross: 4200000, unit: "本" }),
    "基準価格 ¥1,200 × 個数 3,500 本 × 料率 5%");
  assert.equal(calcBasisText({ calc_method: "SUBSCRIPTION", period_unit: "range", period_unit_label: "週", period_from: "2026-12-01", period_to: "2026-12-07", amount_ex_tax: 50000 }),
    "1週あたり ¥50,000（2026/12/1〜12/7）");
  // 役務提供期間を行で直したら、その期間で数える（日額 × 日数）。
  assert.equal(calcBasisText({ calc_method: "SUBSCRIPTION", period_unit: "day", period_from: "2026-12-01", period_to: "2026-12-20",
    term_start: "2026-12-01", term_end: "2026-12-10", amount_ex_tax: 300000 }), "日額 ¥30,000 × 10日（2026/12/1〜12/10）");
  const shown: Record<string, unknown> = withCalcBasis({ calc_method: "FIXED", unit_price: 30000, quantity: 12, unit: "点" });
  assert.equal(shown.sc_hours_text, "12 点", "数量の欄に単位を添える");
  const bare: Record<string, unknown> = withCalcBasis({ calc_method: "FIXED", unit_price: 30000, quantity: 12 });
  assert.equal(bare.sc_hours_text, undefined);
  assert.equal(withCalcBasis({ sc_role: "base", sc_hours_text: "40 h", unit: "式" }).sc_hours_text, "40 h", "時間精算の行はそのまま");
  assert.equal(withCalcBasis({ calc_method: "FIXED", unit_price: 30000, quantity: 12, basis_override: "見積書 No.12 のとおり" }).basis_text, "見積書 No.12 のとおり");
});
