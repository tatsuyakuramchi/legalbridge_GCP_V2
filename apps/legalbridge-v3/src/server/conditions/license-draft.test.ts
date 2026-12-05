import test from "node:test";
import assert from "node:assert/strict";
import { inLieuCheck, licensePayload, newLicenseDraft, defaultLicenseUsage } from "./license-draft.js";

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
  const sep = licensePayload({ ...newLicenseDraft("separate"), rate: "8", exclusivity: "exclusive" }, { workId: "12", termStart: "2026-10-01" });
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
