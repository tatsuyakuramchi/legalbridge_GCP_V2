import test from "node:test";
import assert from "node:assert/strict";
import { mapBlocks, msrpEntryOf, rowKey, type MapIn, type MapOut, type MapUsage } from "./map-service.js";
import { statementProductName, versionedProductName } from "./product-name.js";

const inC = (id: number, partyId: number, usageType: MapUsage, over: Partial<MapIn> = {}): MapIn & { usageType: MapUsage } => ({
  id, seriesId: id, conditionNo: `CL-${id}`, partyId, partyName: partyId === 1 ? "今野隼史" : "共著B",
  ratePct: 50, unitAmount: null, timing: usageType === "oem" ? "event" : "periodic", targetPartyId: null, usageType, ...over
});
const outC = (id: number, partyId: number, usageType: MapUsage, languages: string[] = []): MapOut & { usageType: MapUsage } => ({
  id, seriesId: id, conditionNo: `CO-${id}`, partyId, partyName: partyId === 9 ? "Don't Panic Games" : "卸先", languages, regions: [],
  unitAmount: null, usageType
});

test("かたまり：再許諾は許諾先ごと、他社販売は卸先が無ければ空のかたまり、自社販売は 1 つ", () => {
  const ins = [inC(1, 1, "in_house"), inC(2, 1, "oem"), inC(3, 1, "sublicense"), inC(4, 2, "sublicense")];
  const outs = [outC(10, 9, "sublicense", ["フランス語", "英語"])];
  const b = mapBlocks(ins, outs);
  assert.deepEqual(b.map((x) => [x.key, x.ins.map((c) => c.id), x.out?.id ?? null, x.timing, x.languages]), [
    ["sublicense:10", [3, 4], 10, "periodic", ["フランス語", "英語"]],
    ["oem:none", [2], null, "event", []],
    ["in_house", [1], null, "periodic", []]
  ]);
});

test("かたまり：許諾先専用の作者の条件はその許諾先だけ。その作者の一律の条件は外す", () => {
  const ins = [inC(3, 1, "sublicense"), inC(5, 1, "sublicense", { targetPartyId: 9, ratePct: 40 }), inC(4, 2, "sublicense")];
  const outs = [outC(10, 9, "sublicense"), outC(11, 8, "sublicense")];
  const b = mapBlocks(ins, outs);
  assert.deepEqual(b.map((x) => [x.out?.id, x.ins.map((c) => c.id)]), [[10, [5, 4]], [11, [3, 4]]]);
});

test("行の見分け：作者が違っても同じ報告は 1 行（言語・地域・版名・数字で分ける）", () => {
  const a = { occurredOn: "2026-09-30", period: "2026年7〜9月", languages: ["英語"], regions: ["北米"], edition: null, quantity: null, unitAmount: null, grossAmount: 13591 };
  assert.equal(rowKey(a), rowKey({ ...a }));
  assert.notEqual(rowKey(a), rowKey({ ...a, regions: ["欧州"] }));
  assert.notEqual(rowKey(a), rowKey({ ...a, edition: "FF版" }));
});

test("製品名：再許諾は 作品名 言語版（許諾地域）、他社販売は 作品名 版名。版の無い実績はこれまでどおり", () => {
  assert.equal(versionedProductName({ usageType: "sublicense", eventWorkTitle: "のびのびTRPG ソード", outConditionName: "ソード｜再許諾",
    eventLanguages: ["英語"], eventRegions: ["北米", "欧州"] }), "のびのびTRPG ソード 英語版（北米・欧州）");
  assert.equal(versionedProductName({ usageType: null, inUsageType: "sublicense", eventWorkTitle: "のびのびTRPG ソード",
    eventLanguages: ["フランス語"], eventRegions: [] }), "のびのびTRPG ソード フランス語版");
  assert.equal(versionedProductName({ usageType: "oem", eventWorkTitle: "のびのびTRPG ソード", eventEdition: "FF版" }), "のびのびTRPG ソード FF版");
  assert.equal(versionedProductName({ usageType: "oem", eventWorkTitle: "X", eventEdition: "FF版", eventLanguages: ["英語"] }), "X FF版 英語版");
  assert.equal(versionedProductName({ usageType: "in_house", eventWorkTitle: "X", eventLanguages: ["英語"] }), "");
  assert.equal(statementProductName({ usageType: "sublicense", outConditionName: "ソード｜再許諾", eventScope: null }), "ソード｜再許諾");
});

test("支払予定日：実績に立つ支払の期日 → 実績マップの支払期日 → 締めの支払日 → 発生日から", async () => {
  const { resolveLegacyVariable } = await import("../documents/legacy-variables.js");
  const base = { condition: { counterparty: { kind: "individual" } } };
  const ev = (over: Record<string, unknown>) => ({ occurredOn: "2026-09-30", schedule: { payOn: "2027-03-31" }, ...over });
  assert.equal(resolveLegacyVariable("PAYMENT_DATE", { ...base, events: [ev({ payDueOn: "2026-12-18" })] }), "2026-12-18");
  assert.equal(resolveLegacyVariable("PAYMENT_DATE", { ...base, events: [ev({ payDueOn: "2026-12-18", paymentDueOn: "2026-12-25" })] }), "2026-12-25");
  assert.equal(resolveLegacyVariable("PAYMENT_DATE", { ...base, events: [ev({})] }), "2027-03-31");
  assert.equal(resolveLegacyVariable("PAYMENT_DATE", { ...base, events: [ev({ schedule: null })] }), "2026-10-20");
  // 1 枚にまとめた行の支払期日が分かれていれば遅い方。
  assert.equal(resolveLegacyVariable("PAYMENT_DATE", { ...base, events: [ev({ payDueOn: "2026-12-18" }), ev({ payDueOn: "2026-12-25" })] }), "2026-12-25");
});

test("名目：但し書きの頭（ロイヤリティ（期間分）／アドバンス）。名目の無い実績はこれまでどおり対象期間", async () => {
  const { feeHeadOf, usageBundleLines } = await import("../documents/royalty-patch.js");
  assert.equal(feeHeadOf("royalty", "2026年7〜9月"), "ロイヤリティ（2026年7〜9月分）");
  assert.equal(feeHeadOf("royalty", "2026年3月分"), "ロイヤリティ（2026年3月分）");
  assert.equal(feeHeadOf("royalty", null), "ロイヤリティ");
  assert.equal(feeHeadOf("advance", "初回アドバンス"), "初回アドバンス");
  assert.equal(feeHeadOf("advance", "契約時"), "アドバンス（契約時）");
  assert.equal(feeHeadOf("advance", ""), "アドバンス");
  assert.equal(feeHeadOf(null, "2026年7〜9月"), "");
  const base = { basis: 22150, ratePct: 50, amount: 11075, basisNote: "受領価格", usageType: "sublicense", productName: "X フランス語版" };
  const [r, a, plain] = usageBundleLines([
    { ...base, feeKind: "royalty", period: "2026年7〜9月" },
    { ...base, feeKind: "advance", period: "初回アドバンス" },
    { ...base, period: "2026年7〜9月" }
  ]);
  assert.equal(r!.basisNote, "ロイヤリティ（2026年7〜9月分）・受領価格");
  assert.equal(a!.basisNote, "初回アドバンス・受領価格");
  assert.equal(plain!.basisNote, "受領価格・対象期間 2026年7〜9月");
});

test("行の見分け：同じ日・同じ期間名でも、アドバンスとロイヤリティは別の行", () => {
  const a = { occurredOn: "2026-09-30", period: "2026年7〜9月", languages: ["英語"], regions: [], edition: null, quantity: null, unitAmount: null, grossAmount: 100 };
  assert.notEqual(rowKey({ ...a, feeKind: "royalty" }), rowKey({ ...a, feeKind: "advance" }));
});

test("再許諾の MSRP × 料率 × 個数：受領額を出す（四捨五入・非加算を引く）。その形でなければ null", () => {
  assert.deepEqual(msrpEntryOf({ usageType: "sublicense", outRatePct: 15, quantity: 1000, unitAmount: 4980, sampleQuantity: 10 }),
                   { gross: 739_530, quantity: 1000, sampleQuantity: 10, msrp: 4980, outRatePpm: 150_000 });
  assert.equal(msrpEntryOf({ usageType: "sublicense", outRatePct: null, quantity: 1000, unitAmount: 4980 }), null);
  assert.equal(msrpEntryOf({ usageType: "oem", outRatePct: 15, quantity: 1000, unitAmount: 4980 }), null);
  assert.throws(() => msrpEntryOf({ usageType: "sublicense", outRatePct: 15, quantity: 0, unitAmount: 4980 }), /個数/);
  assert.throws(() => msrpEntryOf({ usageType: "sublicense", outRatePct: 15, quantity: 10, unitAmount: null }), /MSRP/);
  assert.throws(() => msrpEntryOf({ usageType: "sublicense", outRatePct: 15, quantity: 10, unitAmount: 100, feeKind: "advance" }), /アドバンス/);
});
