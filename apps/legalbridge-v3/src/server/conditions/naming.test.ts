import test from "node:test";
import assert from "node:assert/strict";
import { conditionNameFor, outConditionNameFor, parseUsageType, serviceConditionNameFor, withSerial } from "./naming.js";

test("条件名は 作品名｜取引モデル。出版は「紙出版」「電子出版」", () => {
  assert.equal(conditionNameFor({ workTitle: "ito", usageType: "in_house" }), "ito｜自社製造・自社販売");
  assert.equal(conditionNameFor({ workTitle: "ito", usageType: "oem" }), "ito｜自社製造・他社販売");
  assert.equal(conditionNameFor({ workTitle: "星降る夜のはなし", usageType: "pub_print" }), "星降る夜のはなし｜紙出版");
  assert.equal(conditionNameFor({ workTitle: "星降る夜のはなし", usageType: "pub_digital" }), "星降る夜のはなし｜電子出版");
});

test("再許諾は 再許諾先／目的 を名前に含める。再許諾先が無ければ 作品名｜再許諾（一律。A-063）", () => {
  assert.equal(conditionNameFor({ workTitle: "ito", usageType: "sublicense", sublicensee: "Alpha Games", purpose: "英語版の製造販売" }),
    "ito｜再許諾（Alpha Games／英語版の製造販売）");
  assert.equal(conditionNameFor({ workTitle: "ito", usageType: "sublicense", sublicensee: "Alpha Games" }),
    "ito｜再許諾（Alpha Games）");
  assert.equal(conditionNameFor({ workTitle: "ito", usageType: "sublicense" }), "ito｜再許諾");
  assert.equal(conditionNameFor({ workTitle: " ", usageType: "in_house" }), null);
});

test("取引モデルの文字列は表記ゆれごと利用形態に戻す", () => {
  assert.equal(parseUsageType("自社製造・自社販売"), "in_house");
  assert.equal(parseUsageType("自社製造 ・ 他社販売"), "oem");
  assert.equal(parseUsageType("再許諾"), "sublicense");
  assert.equal(parseUsageType("紙出版"), "pub_print");
  assert.equal(parseUsageType("出版（紙）"), "pub_print");
  assert.equal(parseUsageType("電子"), "pub_digital");
  assert.equal(parseUsageType("pub_digital"), "pub_digital");
  assert.equal(parseUsageType("配信"), null);
  assert.equal(parseUsageType(""), null);
});

test("OUT の条件名は 作品名｜許諾言語｜許諾地域｜相手先名。空は飛ばし、複数は・で繋ぐ", () => {
  assert.equal(outConditionNameFor({ workTitle: "ito", languages: "英語", regions: "アメリカ合衆国、カナダ", partyName: "Alpha Games" }),
    "ito｜英語｜アメリカ合衆国・カナダ｜Alpha Games");
  assert.equal(outConditionNameFor({ workTitle: "ito", languages: ["英語", "フランス語"], partyName: "Alpha Games" }),
    "ito｜英語・フランス語｜Alpha Games");
  assert.equal(outConditionNameFor({ workTitle: "ito", partyName: " " }), "ito");
  assert.equal(outConditionNameFor({ workTitle: "" }), "");
});

test("出版の再許諾：種類が翻訳版なら 作品名｜翻訳版再許諾（紙）。翻訳以外・未設定は 作品名｜再許諾（紙）", () => {
  assert.equal(conditionNameFor({ workTitle: "本A", usageType: "pub_sub_print", sublicenseKind: "translation" }), "本A｜翻訳版再許諾（紙）");
  assert.equal(conditionNameFor({ workTitle: "本A", usageType: "pub_sub_digital", sublicenseKind: "translation" }), "本A｜翻訳版再許諾（電子）");
  assert.equal(conditionNameFor({ workTitle: "本A", usageType: "pub_sub_print", sublicenseKind: "other" }), "本A｜再許諾（紙）");
  assert.equal(conditionNameFor({ workTitle: "本A", usageType: "pub_sub_print" }), "本A｜再許諾（紙）");
  // 出版の再許諾でなければ、種類は名前に効かない。
  assert.equal(conditionNameFor({ workTitle: "本A", usageType: "pub_print", sublicenseKind: "translation" }), "本A｜紙出版");
  // 付けた名前は、利用形態として読み戻せる。
  assert.equal(parseUsageType("翻訳版再許諾（紙）"), "pub_sub_print");
});

test("業務委託の条件名：作品名_業務名、重なれば _2, _3", () => {
  assert.equal(serviceConditionNameFor("ito", "キャラクターデザイン"), "ito_キャラクターデザイン");
  assert.equal(serviceConditionNameFor(null, "キャラクターデザイン"), "キャラクターデザイン");
  assert.equal(serviceConditionNameFor("ito", "ito_キャラクターデザイン"), "ito_キャラクターデザイン");
  assert.equal(serviceConditionNameFor("ito", "ito テスト社"), "ito_テスト社");
  assert.equal(serviceConditionNameFor("ito", "itoの続編の制作"), "ito_itoの続編の制作");
  assert.equal(serviceConditionNameFor("ito", "ito"), "ito");
  assert.equal(withSerial("ito_絵", []), "ito_絵");
  assert.equal(withSerial("ito_絵", ["ito_絵"]), "ito_絵_2");
  assert.equal(withSerial("ito_絵", ["ito_絵", "ito_絵_2", "ito_絵_4"]), "ito_絵_3");
});

test("業務委託の条件名：選んだ作品に原作名があれば 作品名（原作名）_業務名", () => {
  assert.equal(serviceConditionNameFor("SS大富豪 デラックス", "パッケージデザイン", "SS大富豪"), "SS大富豪 デラックス（SS大富豪）_パッケージデザイン");
  assert.equal(serviceConditionNameFor("SS大富豪", "パッケージデザイン", "SS大富豪"), "SS大富豪_パッケージデザイン", "原作名が作品名と同じなら括弧なし");
  assert.equal(serviceConditionNameFor("SS大富豪", "パッケージデザイン", ""), "SS大富豪_パッケージデザイン");
  assert.equal(serviceConditionNameFor("DX", "DX（原）_ロゴ", "原"), "DX（原）_ロゴ", "作り直しで重ねない");
});
