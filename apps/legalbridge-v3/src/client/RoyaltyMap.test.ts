import test from "node:test";
import assert from "node:assert/strict";
import { defaultMethod, draftBasis, pickedRegions, toggled, versionText, waitingPeriods } from "./RoyaltyMap.js";
import { gameRoyalty } from "./DealsWorkspace.js";
import { formatHash, isGameUsage } from "./route.js";

test("待ちの期間：版ごとの待ちの行を締め日でまとめ、古い順", () => {
  const rows = [
    { status: "waiting", occurredOn: "2026-12-31", period: "2026年10〜12月", languages: ["フランス語"] },
    { status: "waiting", occurredOn: "2026-12-31", period: "2026年10〜12月", languages: ["英語"] },
    { status: "waiting", occurredOn: "2026-09-30", period: "2026年7〜9月", languages: ["英語"] },
    { status: "entered", occurredOn: "2026-09-30", period: "2026年7〜9月", languages: ["フランス語"] }
  ];
  assert.deepEqual(waitingPeriods(rows), [
    { due: "2026-09-30", label: "2026年7〜9月", languages: ["英語"] },
    { due: "2026-12-31", label: "2026年10〜12月", languages: ["フランス語", "英語"] }
  ]);
});

test("試算の基礎と版の表示", () => {
  assert.equal(draftBasis("sublicense", { gross: "22,150", quantity: "", unit: "", sample: "", method: "amount" }), 22150);
  assert.equal(draftBasis("oem", { gross: "", quantity: "500", unit: "2400", sample: "20", method: "unit" }), 1152000);
  assert.equal(draftBasis("oem", { gross: "1200000", quantity: "500", unit: "2400", sample: "", method: "amount" }), 1200000);
  assert.equal(versionText({ languages: ["英語"], regions: ["北米", "欧州"], edition: null }), "英語版（北米・欧州）");
  assert.equal(versionText({ languages: [], regions: [], edition: "FF版" }), "FF版");
});

test("入口の振り分け：ボードゲームの作者への許諾料だけ作品のページへ（出版・業務委託・OUT はこれまでどおり）", () => {
  const work = { id: 5, title: "X" };
  assert.equal(gameRoyalty({ direction: "in", kind: "license", usageType: "sublicense", work }), true);
  assert.equal(gameRoyalty({ direction: "in", kind: "license", usageType: "pub_print", work }), false);
  assert.equal(gameRoyalty({ direction: "out", kind: "license", usageType: "sublicense", work }), false);
  assert.equal(gameRoyalty({ direction: "in", kind: "service", usageType: null, work }), false);
  assert.equal(gameRoyalty({ direction: "in", kind: "license", usageType: "oem", work: null }), false);
  assert.equal(isGameUsage("in_house"), true);
  assert.equal(formatHash({ view: "works", id: 5, params: { tab: "royalty" } }), "#/works/5?tab=royalty");
});

test("版・地域の複数選択：候補の順にそろえ、ほかの地域を足す（重複は 1 つ）", () => {
  const langs = ["繁体中国語", "簡体中国語", "英語"];
  assert.deepEqual(toggled(langs, ["英語"], "繁体中国語", true), ["繁体中国語", "英語"]);
  assert.deepEqual(toggled(langs, ["繁体中国語", "英語"], "英語", false), ["繁体中国語"]);
  const regions = ["日本", "中国", "香港", "台湾"];
  assert.deepEqual(pickedRegions(regions, ["台湾", "日本"], "マカオ・台湾"), ["日本", "台湾", "マカオ"]);
  assert.deepEqual(pickedRegions([], [], "北米、欧州"), ["北米", "欧州"]);
  assert.deepEqual(pickedRegions(regions, [], ""), []);
  assert.equal(versionText({ languages: ["繁体中国語", "簡体中国語"], regions: ["日本", "中国", "香港", "台湾"], edition: null }),
    "繁体中国語版・簡体中国語版（日本・中国・香港・台湾）");
});

test("再許諾の受領額：MSRP × 料率 × 個数（非加算を引く・四捨五入）と 基準価格 × 個数", () => {
  // 1,000 個 − 非加算 10 個 = 990 個 × MSRP ¥4,980 × 15% = 739,530
  assert.equal(draftBasis("sublicense", { gross: "", quantity: "1,000", unit: "4980", sample: "10", method: "msrp", outRate: "15" }), 739530);
  // 端数は四捨五入：3 個 × ¥999 × 2.5% = 74.925 → 75
  assert.equal(draftBasis("sublicense", { gross: "", quantity: "3", unit: "999", sample: "", method: "msrp", outRate: "2.5" }), 75);
  // 料率が空なら出さない
  assert.equal(draftBasis("sublicense", { gross: "", quantity: "3", unit: "999", sample: "", method: "msrp", outRate: "" }), null);
  // 基準価格 × 個数
  assert.equal(draftBasis("sublicense", { gross: "", quantity: "1000", unit: "300", sample: "0", method: "unit" }), 300000);
});

test("入れ方の既定：アドバンスは受領額、再許諾は許諾先の計算方式、OEM・自社販売は個数 × 単価", () => {
  assert.equal(defaultMethod({ usageType: "sublicense", out: { pricingModel: "revenue_rate" } }, "royalty"), "msrp");
  assert.equal(defaultMethod({ usageType: "sublicense", out: { pricingModel: "unit_rate" } }, "royalty"), "unit");
  assert.equal(defaultMethod({ usageType: "sublicense", out: { pricingModel: null } }, "royalty"), "msrp");
  assert.equal(defaultMethod({ usageType: "oem", out: { pricingModel: "unit_rate" } }, "royalty"), "unit");
  assert.equal(defaultMethod({ usageType: "oem", out: null }, "advance"), "amount");
  assert.equal(defaultMethod({ usageType: "sublicense", out: null }, "advance"), "amount");
  assert.equal(defaultMethod({ usageType: "in_house", out: null }, "advance"), "unit");
});
