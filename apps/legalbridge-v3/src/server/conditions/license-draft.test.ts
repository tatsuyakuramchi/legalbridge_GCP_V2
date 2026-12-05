import test from "node:test";
import assert from "node:assert/strict";
import { inLieuCheck, licenseFeeMissing, licensePayload, newLicenseDraft, defaultLicenseUsage } from "./license-draft.js";

const one = (amount: number, deliveryDue = "2026-11-30") => [{ label: "原稿制作", name: "原稿制作", amount, deliveryDue }];

test("A-120：初版の利用許諾料で払う — 仮計算額と制作報酬が合い、期日がそろえば登録できる", () => {
  const d = { ...newLicenseDraft("in_lieu"), fePrice: "2500", feCopies: "4000", feRate: "8", feExempt: "100", payOn: "2027-01-15" };
  const ok = inLieuCheck(d, one(780000));
  assert.equal(ok.provisional, 780000);
  assert.deepEqual(ok.missing, []);
  const off = inLieuCheck(d, one(700000));
  assert.ok(off.missing.some((m) => m.includes("仮計算額 ¥780,000")), "金額が合わなければ理由に出る");
});

test("A-120：支払期日が納期から 60 日を超えると、その制作報酬の名前で理由に出る", () => {
  const d = { ...newLicenseDraft("in_lieu"), fePrice: "1000", feCopies: "3000", feRate: "10", payOn: "2027-03-31" };
  const r = inLieuCheck(d, one(300000, "2026-11-30"));
  assert.ok(r.missing.some((m) => m.includes("60 日") && m.includes("原稿制作")));
  assert.ok(inLieuCheck({ ...d, payOn: "" }, one(300000)).missing.includes("支払期日"));
});

test("A-120：送る形 — 別途は料率、初版利用許諾料は算定の基礎と料率の行、許諾開始は空なら業務の開始日", () => {
  const sep = licensePayload({ ...newLicenseDraft("separate"), fee: "royalty", rate: "8", exclusivity: "exclusive" }, { workId: "12", termStart: "2026-10-01" });
  assert.equal(sep.ratePct, 8);
  assert.equal(sep.workId, 12);
  assert.equal(sep.exclusivity, "exclusive");
  assert.equal(sep.termStart, "2026-10-01");
  assert.equal((sep as Record<string, unknown>).firstEdition, undefined);
  const lieu = licensePayload({ ...newLicenseDraft("in_lieu"), fePrice: "2500", feCopies: "4000", feRate: "8", feExempt: "100", payOn: "2027-01-15" },
                              { workId: "12", termStart: "" }) as Record<string, any>;
  assert.deepEqual(lieu.firstEdition, { price: 2500, copies: 4000, ratePct: 8, exemptCopies: 100, priceBasis: null });
  assert.deepEqual(lieu.rates.map((r: { usageType: string }) => r.usageType), ["pub_print", "pub_digital"]);
  assert.equal(lieu.payOn, "2027-01-15");
  assert.equal(lieu.agreementId, undefined, "空なら送らない（業務委託の基本契約と同じ）");
});

test("許諾の欄の利用形態の既定：出版物でない・作品が分からないときは自社製造・自社販売", () => {
  assert.equal(defaultLicenseUsage(null), "in_house");
  assert.equal(defaultLicenseUsage({ category: "game", editionMedia: { print: 0, digital: 3 } }), "in_house");
  assert.equal(defaultLicenseUsage({ category: "other" }), "in_house");
});

test("許諾の欄の利用形態の既定：出版物なら紙（刊行物が無い・紙がある）、刊行物が電子だけなら電子", () => {
  assert.equal(defaultLicenseUsage({ category: "publishing", editionMedia: { print: 0, digital: 0 } }), "pub_print");
  assert.equal(defaultLicenseUsage({ category: "publishing", editionMedia: { print: 1, digital: 2 } }), "pub_print");
  assert.equal(defaultLicenseUsage({ category: "publishing" }), "pub_print");
  assert.equal(defaultLicenseUsage({ category: "publishing", editionMedia: { print: 0, digital: 1 } }), "pub_digital");
});

test("許諾料の計算方法（4 択）：一括は額だけ、ロイヤリティは料率だけ、一括＋ロイヤリティは両方を送る", () => {
  const d = { ...newLicenseDraft("separate"), rate: "8", flat: "300,000" };
  const opts = { workId: "12", termStart: "" };
  const lump = licensePayload({ ...d, fee: "lump" }, opts);
  assert.equal(lump.flatAmount, 300000); assert.equal(lump.ratePct, null);
  const royalty = licensePayload({ ...d, fee: "royalty" }, opts);
  assert.equal(royalty.flatAmount, null); assert.equal(royalty.ratePct, 8);
  const both = licensePayload({ ...d, fee: "lump_royalty" }, opts);
  assert.equal(both.flatAmount, 300000); assert.equal(both.ratePct, 8);
  const included = licensePayload({ ...d, mode: "included" }, opts);
  assert.equal(included.flatAmount, null); assert.equal(included.ratePct, null);
});

test("許諾料の計算方法（4 択）：足りない値と、選べなくなった無償・条件を立てない", () => {
  const d = { ...newLicenseDraft("separate"), rate: "", flat: "" };
  assert.deepEqual(licenseFeeMissing({ ...d, fee: "lump" }), ["利用許諾の一括の額"]);
  assert.equal(licenseFeeMissing({ ...d, fee: "royalty" }).length, 1);
  assert.equal(licenseFeeMissing({ ...d, fee: "lump_royalty" }).length, 2);
  assert.deepEqual(licenseFeeMissing({ ...d, fee: "lump_royalty", rate: "8", flat: "1000" }), []);
  assert.deepEqual(licenseFeeMissing({ ...d, fee: "royalty", rate: "120" }).length, 1, "100% を超える料率");
  assert.deepEqual(licenseFeeMissing(newLicenseDraft("included")), []);
  assert.equal(licenseFeeMissing(newLicenseDraft("free")).length, 1);
  assert.equal(licenseFeeMissing(newLicenseDraft("none")).length, 1);
});

test("利用許諾条件の計算方法の呼び名：別途は値の持ち方で 一括／一括＋ロイヤリティ／ロイヤリティ", async () => {
  const { licenseFeeKindLabel } = await import("./license-draft.js");
  assert.equal(licenseFeeKindLabel({ licenseFeeBasis: "separate", ratePct: 10, flatAmount: 100000 }), "一括＋ロイヤリティ（10%＋一括）");
  assert.equal(licenseFeeKindLabel({ licenseFeeBasis: "separate", ratePct: null, flatAmount: 100000 }), "一括");
  assert.equal(licenseFeeKindLabel({ licenseFeeBasis: "separate", ratePct: 8, flatAmount: null }), "ロイヤリティ（8%）");
  assert.equal(licenseFeeKindLabel({ licenseFeeBasis: "included", ratePct: null, flatAmount: null }), "業務委託料に含む（実質無償）");
  assert.equal(licenseFeeKindLabel({ licenseFeeBasis: null, ratePct: null, flatAmount: null }), null);
});
