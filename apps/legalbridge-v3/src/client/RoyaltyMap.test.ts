import test from "node:test";
import assert from "node:assert/strict";
import { draftBasis, versionText, waitingPeriods } from "./RoyaltyMap.js";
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
  assert.equal(draftBasis("sublicense", { gross: "22,150", quantity: "", unit: "", sample: "", method: "unit" }), 22150);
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
