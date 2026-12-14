import { test } from "node:test";
import assert from "node:assert/strict";
import { matrixSuggestedName, roundToMillion, shareProblem, sharePpmFromEffective } from "./matrix.js";

test("取引モデル名：書き方の違いを規則の名前（作品名｜取引モデル）に寄せる", () => {
  assert.equal(matrixSuggestedName("星降る夜のはなし｜電子版", "星降る夜のはなし", "pub_digital", null, null), "星降る夜のはなし｜電子出版");
  assert.equal(matrixSuggestedName("月の裏側の図書館(電子書籍)", "月の裏側の図書館", "pub_digital", null, null), "月の裏側の図書館｜電子出版");
  assert.equal(matrixSuggestedName("星降る夜のはなし2 電子", "星降る夜のはなし 2", "pub_digital", null, null), "星降る夜のはなし 2｜電子出版");
  assert.equal(matrixSuggestedName("星降る夜のはなし 紙", "星降る夜のはなし", "pub_print", null, null), "星降る夜のはなし｜紙出版");
  assert.equal(matrixSuggestedName("星降る夜のはなし｜再許諾（紙）", "星降る夜のはなし", "pub_sub_print", null, "translation"),
    "星降る夜のはなし｜翻訳版再許諾（紙）");
});

test("取引モデル名：もう規則どおり・目的を書いた名前・取引モデルが無い条件は勧めない", () => {
  assert.equal(matrixSuggestedName("星降る夜のはなし｜電子出版", "星降る夜のはなし", "pub_digital", null, null), null);
  assert.equal(matrixSuggestedName("星降る夜のはなし｜商品化", "星降る夜のはなし", "in_house", null, null), null);
  assert.equal(matrixSuggestedName("電子工作入門｜紙", "電子工作入門", "pub_digital", null, null), null);
  assert.equal(matrixSuggestedName("何か", "何か", null, null, null), null);
});

test("取引モデル名：相手と目的の（ ）は残す", () => {
  assert.equal(matrixSuggestedName("ゲームA 再許諾(B社／英語版)", "ゲームA", "sublicense", null, null), "ゲームA｜再許諾（B社／英語版）");
});

test("取り分：合計 100%・重なり・0 を確かめる", () => {
  assert.equal(shareProblem([]), null);
  assert.equal(shareProblem([{ partyId: 1, sharePpm: 700000 }, { partyId: 2, sharePpm: 300000 }]), null);
  assert.match(shareProblem([{ partyId: 1, sharePpm: 700000 }, { partyId: 2, sharePpm: 200000 }]) ?? "", /90%/);
  assert.match(shareProblem([{ partyId: 1, sharePpm: 500000 }, { partyId: 1, sharePpm: 500000 }]) ?? "", /2 回/);
});

test("取り分：実質料率から 100 分率を出し、端数のずれは合計 100% にそろえる", () => {
  // 料率 11% を 10% と 1% に分ける
  assert.deepEqual(sharePpmFromEffective([100000, 10000], 110000), [909091, 90909]);
  // 料率 7% を 3 人で均等（割り切れない）
  const three = sharePpmFromEffective([23333, 23333, 23334], 70000);
  assert.equal(three.reduce((a, b) => a + b, 0), 1_000_000);
  // 合計が料率と違う（入力違い）ならそろえない
  assert.deepEqual(sharePpmFromEffective([50000, 10000], 110000), [454545, 90909]);
  assert.deepEqual(roundToMillion([333333.4, 333333.3, 333333.3]).reduce((a, b) => a + b, 0), 1_000_000);
});

test("版元・再許諾先を替えたときの条件名：規則どおりの名前だけ（相手）を付け替える", async () => {
  const { nameWithTarget } = await import("./matrix.js");
  // 付ける・替える・外す。
  assert.equal(nameWithTarget("カルト・ナウ｜紙出版", "pub_print", null, "株式会社KADOKAWA"), "カルト・ナウ｜紙出版（株式会社KADOKAWA）");
  assert.equal(nameWithTarget("カルト・ナウ｜紙出版（株式会社KADOKAWA）", "pub_print", "株式会社KADOKAWA", "株式会社新紀元社"), "カルト・ナウ｜紙出版（株式会社新紀元社）");
  assert.equal(nameWithTarget("カルト・ナウ｜電子出版（SBクリエイティブ株式会社）", "pub_digital", "SBクリエイティブ株式会社", null), "カルト・ナウ｜電子出版");
  // 翻訳版の再許諾（label は「再許諾（紙）」。名前は「翻訳版再許諾（紙）」）。
  assert.equal(nameWithTarget("カルト・ナウ｜翻訳版再許諾（紙）", "pub_sub_print", null, "Editions X"), "カルト・ナウ｜翻訳版再許諾（紙）（Editions X）");
  // 人が目的を書いた名前・規則でない名前・利用形態の無い条件は変えない。
  assert.equal(nameWithTarget("カルト・ナウ｜再許諾（Asmodee／英語版）", "sublicense", null, "Asmodee"), "カルト・ナウ｜再許諾（Asmodee／英語版）");
  assert.equal(nameWithTarget("カルト紙出版（初版）", "pub_print", null, "株式会社KADOKAWA"), "カルト紙出版（初版）");
  assert.equal(nameWithTarget("なにか", null, null, "X"), "なにか");
});

test("まとめて直す：電子書籍の集計のしかた（支払条件の文と決済の型を一緒に。読めない文は断る）", async () => {
  const { matrixPaymentTermsPatch } = await import("./matrix.js");
  const { digitalPaymentTerms, DIGITAL_CYCLE_DEFAULTS } = await import("../conditions/pub-digital-cycle.js");
  const year = digitalPaymentTerms(DIGITAL_CYCLE_DEFAULTS.year);
  const quarter = digitalPaymentTerms(DIGITAL_CYCLE_DEFAULTS.quarter);
  assert.equal(year, "毎年7月1日〜翌年6月30日を集計期間とし、10月末日までに支払う。");
  // 年 1 回 → 年 4 回：文と決済の型（期間で決まる・四半期）。
  assert.deepEqual(matrixPaymentTermsPatch("pub_digital", year, quarter),
    { paymentTerms: quarter, settlementMode: "term_bound", settlementCycle: "quarter" });
  assert.deepEqual(matrixPaymentTermsPatch("pub_digital", quarter, year),
    { paymentTerms: year, settlementMode: "term_bound", settlementCycle: "year" });
  // 今と同じなら何もしない。
  assert.deepEqual(matrixPaymentTermsPatch("pub_digital", year, ` ${year} `), {});
  // 電子書籍で集計のしかたとして読めない文・空は断る。
  assert.throws(() => matrixPaymentTermsPatch("pub_digital", year, "別途協議"), /集計のしかた/);
  assert.throws(() => matrixPaymentTermsPatch("pub_digital", year, null), /集計のしかた/);
  // ほかの取引モデルは文だけ（決済の型は触らない）。
  assert.deepEqual(matrixPaymentTermsPatch("pub_print", null, "都度払い（刊行日を含む月の翌月末日払い）"),
    { paymentTerms: "都度払い（刊行日を含む月の翌月末日払い）" });
});

test("まとめて直す：許諾地域・許諾言語（名前からコードを引き当てる。送らなかったほうは今のまま。同じなら変えない）", async () => {
  const { matrixScopePlan } = await import("./matrix.js");
  const before = { regions: ["日本"], languages: ["日本語"] };
  const wide = matrixScopePlan(before, { regions: ["全世界"] });
  assert.equal(wide.changed, true);
  assert.deepEqual(wide.after, { regions: ["全世界"], languages: ["日本語"] });
  assert.equal(wide.next.languages, null, "言語は送っていないので触らない");
  assert.equal(wide.next.regions?.[0].code, "WORLD");
  const two = matrixScopePlan(before, { regions: ["日本", "台湾"], languages: ["日本語", "英語"] });
  assert.deepEqual(two.next.regions?.map((x) => x.code), ["JP", "TW"]);
  assert.deepEqual(two.next.languages?.map((x) => x.code), ["ja", "en"]);
  // 引き当てられない語はコード無しで残す（移行してきた表記を捨てない）。空は指定なし。
  const free = matrixScopePlan(before, { regions: ["東アジア"], languages: [] });
  assert.deepEqual(free.next.regions, [{ code: "", name: "東アジア" }]);
  assert.deepEqual(free.after.languages, []);
  assert.equal(matrixScopePlan(before, { regions: ["日本"], languages: ["日本語"] }).changed, false);
});
