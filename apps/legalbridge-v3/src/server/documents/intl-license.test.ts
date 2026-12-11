import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderDocumentHtml } from "./render.js";
import {
  F, ILA_WORKS_FIELD, ILI_ITEMS_FIELD, INTL_LICENSE_ADDENDUM_KEY, INTL_LICENSE_INVOICE_KEY,
  INTL_LICENSE_MASTER_KEY, OUTPUT_EN, OUTPUT_JA, DISPUTE_COURT, DISPUTE_JCAA, addendumWorks, dateEn, feeLetters,
  BANK_ACCOUNTS, bankFor, intlLicenseFieldShown, intlLicensePatch, intlLicenseSeeds, intlLicenseVariables, intlLicenseWarnings, intlMasterTerms,
  invoiceItems, periodEndAfter
} from "./intl-license.js";

/**
 * 海外翻訳出版のライセンス契約（基本契約・作品追加覚書・請求書）。本文は infra/v3/templates/intl_license_*.html、
 * 本番へは infra/v3/265 が運ぶ。見張るのは：SQL が本文と同じこと、オプションの出し分け（号の記号・項番号の詰め）、
 * 言語の出し分け、初刷定額と源泉税の計算、差し込みの穴（{{ や [●] の残り）。
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const infra = (p: string) => readFileSync(path.resolve(here, "../../../../../infra/v3/", p), "utf8");
const MASTER = infra("templates/intl_license_master.html");
const ADDENDUM = infra("templates/intl_license_addendum.html");
const INVOICE = infra("templates/intl_license_invoice.html");

const context = {
  document: { number: "ARC-LIC-2026-0001", issuedOn: "2026-08-01" },
  company: { name: "株式会社サンプル", nameEn: "SAMPLE INC.", address: "東京都千代田区1-1", addressEn: "1-1 Chiyoda-ku, Tokyo, Japan",
    rep: "代表取締役 山田太郎", repEn: "Taro Yamada, Representative Director", tel: "03-0000-0000", corporateNo: "1234567890123" },
  owner: { name: "担当者", nameEn: "Staff Member", department: "出版部", departmentEn: "Publishing Dept.", email: "staff@example.com" },
  condition: { counterparty: { name: "Kim Minsu", kind: "individual", address: "1 Mapo-gu, Seoul, Republic of Korea", email: "kim@example.kr" } },
  contacts: []
};

const baseManual = {
  [F.leeKind]: "個人事業者", [F.leeTrade]: "Dice Club", [F.leeRegNo]: "110-00-00000", [F.leeCountry]: "大韓民国",
  [F.language]: "韓国語", [F.signDate]: "2026-07-31", [F.bankEn]: "SAMPLE BANK, SWIFT XXXXJPJT, A/C 000-0000000",
  [F.withholdingPct]: "10"
};

const strip = (html: string) => html.replace(/<!--[\s\S]*?-->/g, "").replace(/<style>[\s\S]*?<\/style>/g, "");

test("265 の SQL は templates の本文 3 本をそのまま運ぶ", () => {
  const sql = infra("265_intl_license_templates.sql");
  for (const [key, body] of [[INTL_LICENSE_MASTER_KEY, MASTER], [INTL_LICENSE_ADDENDUM_KEY, ADDENDUM], [INTL_LICENSE_INVOICE_KEY, INVOICE]] as const) {
    assert.ok(sql.includes(`$tpl$${body.trimEnd()}\n$tpl$`), `${key} の本文が SQL と同じ`);
    assert.ok(sql.includes(`VALUES ('${key}',`), `${key} を登録する`);
  }
});

test("基本契約：オプションをすべてオフにすると、号の記号と項番号が詰まり、穴が残らない", () => {
  const manual = { ...baseManual, [F.digital]: "含めない", [F.promo]: "含めない", [F.crowdfunding]: "含めない" };
  const values = intlLicensePatch(INTL_LICENSE_MASTER_KEY, context, manual);
  assert.deepEqual(values.fee, { print: "A" });
  assert.equal(values.p12Suspend, 6);
  const html = strip(renderDocumentHtml(MASTER, values));
  assert.ok(!html.includes("{{"));
  assert.ok(!html.includes("[●]"), html.match(/.{80}\[●\].{40}/)?.[0]);
  assert.ok(!html.includes("Crowdfunding"));
  assert.ok(!html.includes("Schedule 1") && !html.includes("Existing Agreement"));
  assert.ok(!html.includes("Promotional Goods"));
  assert.ok(html.includes("Kim Minsu d/b/a Dice Club"));
  assert.ok(html.includes("Dice Club こと Kim Minsu"));
  assert.ok(html.includes("Korean-Language Editions"));
  assert.ok(html.includes("currently ten percent (10%)"));
});

test("基本契約：オプションをすべてオンにすると、費目が A〜E、第12条は第7項で停止を定める", () => {
  const manual = {
    ...baseManual, [F.digital]: "含める", [F.promo]: "含める", [F.crowdfunding]: "含める"
  };
  const t = intlMasterTerms(context, manual);
  assert.deepEqual(feeLetters(t), { print: "A", digital: "B", promo: "C", cfContrib: "D", cfNoPub: "E" });
  const values = intlLicensePatch(INTL_LICENSE_MASTER_KEY, context, manual);
  assert.equal(values.p12Suspend, 7);
  const html = strip(renderDocumentHtml(MASTER, values));
  assert.ok(!html.includes("{{"));
  assert.ok(html.includes("Article 16 (Prior Dealings)") && html.includes("第 16 条（締結前の経緯）"));
  assert.ok(!html.includes("Schedule 1") && !html.includes("Existing Agreement"));
  assert.ok(html.includes("Fee E (crowdfunding without publication)"));
  assert.equal(dateEn("2026-07-01"), "1 July 2026");
});

test("基本契約：出力する言語で英文・和文を出し分け、紛争解決を切り替える", () => {
  const en = strip(renderDocumentHtml(MASTER, intlLicensePatch(INTL_LICENSE_MASTER_KEY, context, { ...baseManual, [F.output]: OUTPUT_EN })));
  assert.ok(en.includes("LICENSE AGREEMENT") && !en.includes("ライセンス契約書"));
  const ja = strip(renderDocumentHtml(MASTER, intlLicensePatch(INTL_LICENSE_MASTER_KEY, context, { ...baseManual, [F.output]: OUTPUT_JA })));
  assert.ok(!ja.includes("LICENSE AGREEMENT") && ja.includes("ライセンス契約書") && !ja.includes("参考訳）"));
  const court = strip(renderDocumentHtml(MASTER, intlLicensePatch(INTL_LICENSE_MASTER_KEY, context, { ...baseManual, [F.dispute]: DISPUTE_COURT })));
  assert.ok(court.includes("Tokyo District Court shall have exclusive jurisdiction") && !court.includes("sole arbitrator."));
  const jcaa = strip(renderDocumentHtml(MASTER, intlLicensePatch(INTL_LICENSE_MASTER_KEY, context, { ...baseManual, [F.dispute]: DISPUTE_JCAA })));
  assert.ok(jcaa.includes("Japan Commercial Arbitration Association") && !jcaa.includes("commenced by Licensor"));
  const cross = strip(renderDocumentHtml(MASTER, intlLicensePatch(INTL_LICENSE_MASTER_KEY, context, baseManual)));
  assert.ok(cross.includes("Korean Commercial Arbitration Board"));
});

test("基本契約：源泉なしの条文、警告", () => {
  const values = intlLicensePatch(INTL_LICENSE_MASTER_KEY, context, { ...baseManual, [F.withholdingPct]: "0" });
  const html = strip(renderDocumentHtml(MASTER, values));
  assert.ok(html.includes("exempt from withholding tax"));
  // 受取口座の欄が空でも支払通貨の口座が入るので、警告は出さない。
  const w = intlLicenseWarnings(INTL_LICENSE_MASTER_KEY, context, { ...baseManual, [F.bankEn]: "" }).map((x) => x.message);
  assert.ok(!w.some((m) => m.includes("受取口座")));
});

test("受取口座：支払通貨（JPY／USD／EUR）で口座を選ぶ。欄に入れた文が優先", () => {
  const acct = (remit: string, extra: Record<string, unknown> = {}) =>
    strip(renderDocumentHtml(MASTER, intlLicensePatch(INTL_LICENSE_MASTER_KEY, context, { ...baseManual, [F.bankEn]: "", [F.bankJa]: "", [F.remit]: remit, ...extra })));
  const usd = acct("米ドル（USD）");
  assert.match(usd, /013-7000025/); assert.match(usd, /TOMIJPJT/); assert.doesNotMatch(usd, /013-7000267|010-2245929/);
  const eur = acct("ユーロ（EUR）");
  assert.match(eur, /013-7000267/); assert.doesNotMatch(eur, /013-7000025|010-2245929/);
  const jpy = acct("日本円（JPY）");
  assert.match(jpy, /010-2245929/); assert.match(jpy, /BOTKJPJT/); assert.doesNotMatch(jpy, /TOMIJPJT/);
  assert.equal(intlMasterTerms(context, { ...baseManual, [F.remit]: "ユーロ（EUR）" }).payCurrency, "EUR");
  assert.equal(bankFor("EUR", "", "").bankEn, BANK_ACCOUNTS.EUR.en);
  assert.deepEqual(bankFor("USD", "MY BANK", ""), { bankEn: "MY BANK", bankJa: "MY BANK" });
  // EUR 払い・KRW 算定は円を介したクロスレート。
  assert.match(eur, /cross rate/);
});

test("作品追加覚書：初刷定額＝販売定価×紙版印税率×最低保証部数、複数作品", () => {
  const manual = {
    ...baseManual, [F.issueDate]: "2026-09-01", [F.masterNo]: "ARC-LIC-2026-0001", [F.masterDate]: "2026-07-31",
    [ILA_WORKS_FIELD]: [
      { work_id: "1", original_title: "Book One", authors: "Author A", copyright: "©Author A", print_price: "25000", digital_price: "18000" },
      { work_id: "2", original_title: "Book Two", authors: "Author B", copyright: "©Author B", print_price: "33333", digital_price: "20000", print_rate: "8", mg_copies: "500" }
    ]
  };
  const works = addendumWorks(manual, { printRatePct: 7, digitalRatePct: 7, mgCopies: 1000, currency: "KRW" });
  assert.equal(works[0]!.firstPrintFee, 1750000);
  assert.equal(works[1]!.firstPrintFee, 1333320);
  const values = intlLicensePatch(INTL_LICENSE_ADDENDUM_KEY, context, manual);
  const html = strip(renderDocumentHtml(ADDENDUM, values));
  assert.ok(!html.includes("{{") && !html.includes("[●]"), html.match(/.{80}\[●\].{40}/)?.[0]);
  assert.ok(html.includes("KRW 1,750,000") && html.includes("KRW 1,333,320"));
  assert.ok(html.includes("Licensed Works") && html.includes("Work Addendum"));
  assert.ok(html.includes("2026 年 9 月 1 日"));
});

test("請求書：台帳の作品から品目の種を作り、源泉税を控除した振込額を出す", () => {
  const ctx = { ...context, intlWorks: [{ title: "Book One", languageEn: "Korean", languageJa: "韓国語", currency: "KRW", mgCopies: 1000, printPrice: 25000, printRatePct: 7, firstPrintFee: 1750000, printConditionId: 9, addendumNo: "ARC-LWA-2026-0001", additionDate: "2026-09-01" }],
    intlTerms: { withholdingPct: 10, firstFeeDays: 30, bankEn: "SAMPLE BANK", currency: "KRW", agreementNo: "ARC-LIC-2026-0001" } };
  const seeds = intlLicenseSeeds(INTL_LICENSE_INVOICE_KEY, ctx)[ILI_ITEMS_FIELD]!;
  assert.equal(seeds.length, 1);
  assert.equal(seeds[0]!.unit_price, 1750);
  assert.equal(seeds[0]!.condition_id, 9);
  const manual = { [ILI_ITEMS_FIELD]: seeds };
  assert.equal(invoiceItems(manual, "KRW")[0]!.amount, 1750000);
  const values = intlLicensePatch(INTL_LICENSE_INVOICE_KEY, ctx, manual);
  assert.equal(values.netAmount, "KRW 1,575,000");
  assert.equal(values.dueEn, "1 October 2026");
  // 品目の表を触っていない（行が無い）ときは、種の行で紙と点検を組む（合計 0 にしない）。
  assert.equal(intlLicensePatch(INTL_LICENSE_INVOICE_KEY, ctx, {}).netAmount, "KRW 1,575,000");
  assert.ok(!intlLicenseWarnings(INTL_LICENSE_INVOICE_KEY, ctx, {}).some((w) => w.message.includes("品目がありません")));
  const html = strip(renderDocumentHtml(INVOICE, values));
  assert.ok(!html.includes("{{"));
  assert.ok(html.includes("Please remit KRW 1,575,000, after deducting the KRW 175,000 in withholding tax (10%)"));
  // 書式（別紙 A-1）：品目の表は 7 行（1 品目＋空き 6 行）。
  assert.equal((values.blankRows as unknown[]).length, 6);
  assert.ok(html.includes("Work Addendum No. ARC-LWA-2026-0001"));
});

test("入力欄：オフの条項の欄を隠し、各書類の項目は名前が重ならない", () => {
  assert.equal(intlLicenseFieldShown(INTL_LICENSE_MASTER_KEY, F.cfRate, { [F.crowdfunding]: "含めない" }), false);
  assert.equal(intlLicenseFieldShown(INTL_LICENSE_MASTER_KEY, F.leeTrade, { [F.leeKind]: "法人" }), false);
  for (const key of [INTL_LICENSE_MASTER_KEY, INTL_LICENSE_ADDENDUM_KEY, INTL_LICENSE_INVOICE_KEY]) {
    const names = intlLicenseVariables(key).map((v) => v.name);
    assert.equal(new Set(names).size, names.length, key);
  }
  assert.equal(periodEndAfter("2026-07-31", false), "2026-12-31");
  assert.equal(periodEndAfter("2026-07-31", true), "2026-09-30");
});

test("国・言語・通貨・仲裁機関を決めていないときは韓国に寄せず [●] にし、警告を出す", () => {
  const ctx = { ...context, condition: { counterparty: { name: "Example Publishing", kind: "corporation" } } };
  const manual = { [F.signDate]: "2026-07-31" };
  const t = intlMasterTerms(ctx, manual);
  assert.equal(t.currency, "");
  assert.equal(t.languageJa, "[●]");
  const p = intlLicensePatch(INTL_LICENSE_MASTER_KEY, ctx, manual);
  assert.equal(p.countryEn, "[●]");
  const html = strip(renderDocumentHtml(MASTER, { ...ctx, ...p }));
  assert.doesNotMatch(html, /Korea|韓国|KCAB|dice|サイコロ|local income tax|地方所得税|Business Registration/);
  const kinds = intlLicenseWarnings(INTL_LICENSE_MASTER_KEY, ctx, manual).map((w) => w.message).join("\n");
  assert.match(kinds, /国/);
  assert.match(kinds, /言語/);
  assert.match(kinds, /通貨/);
});

test("支払通貨は JPY／USD のみ。算定通貨と違えば報告期間の末日（初刷定額は請求日）の公表レートで換算して確定する", () => {
  const usd = intlLicensePatch(INTL_LICENSE_MASTER_KEY, context, { ...baseManual, [F.remit]: "米ドル（USD）" });
  assert.equal(usd.payCode, "USD");
  assert.equal(usd.convert, true);
  const html = strip(renderDocumentHtml(MASTER, { ...context, ...usd }));
  assert.match(html, /shall be paid in United States Dollars \(USD\)/);
  assert.match(html, /from KRW into USD at the telegraphic transfer middle rate \(TTM\) published by MUFG Bank, Ltd\. \(calculated as a cross rate through Japanese Yen\)/);
  assert.match(html, /the last day of the Reporting Period concerned/);
  assert.match(html, /no adjustment shall be made for any change in exchange rates/);
  assert.match(html, /株式会社三菱UFJ銀行が公表する対顧客電信売買相場の仲値（TTM）（日本円を介したクロスレートにより算出する。）により、KRWからUSDに換算/);
  assert.doesNotMatch(html, /remitting bank|without converting/);
  // 円払いはクロスレートの断りを出さない。
  const jpyPay = strip(renderDocumentHtml(MASTER, { ...context, ...intlLicensePatch(INTL_LICENSE_MASTER_KEY, context, baseManual) }));
  assert.match(jpyPay, /from KRW into JPY at the telegraphic transfer middle rate/);
  assert.doesNotMatch(jpyPay, /cross rate/);
  // EUR も選べる。欄が空・想定外の値は JPY。算定通貨も JPY なら両替の定めは出さない。
  assert.equal(intlMasterTerms(context, { ...baseManual, [F.remit]: "EUR" }).payCurrency, "EUR");
  assert.equal(intlMasterTerms(context, { ...baseManual, [F.remit]: "GBP" }).payCurrency, "JPY");
  const jpy = intlLicensePatch(INTL_LICENSE_MASTER_KEY, context, { ...baseManual, [F.currency]: "JPY（日本円）" });
  assert.equal(jpy.convert, false);
  assert.doesNotMatch(strip(renderDocumentHtml(MASTER, { ...context, ...jpy })), /remitting bank on the date of remittance/);
});

test("請求書：換算レートを入れると支払通貨での請求額・源泉控除後の額を出す", () => {
  const ctx = { ...context, document: { number: "ARC-LIV-2026-0001" },
    intlTerms: { withholdingPct: 10, firstFeeDays: 30, bankEn: "SAMPLE BANK", currency: "KRW", payCurrency: "JPY", agreementNo: "ARC-LIC-2026-0001" } };
  const manual = { [F.issueDate]: "2026-09-01", [F.fxRate]: "0.1068",
    [ILI_ITEMS_FIELD]: [{ description_en: "First Print Fee", quantity: "1000", unit_price: "1750" }] };
  const p = intlLicensePatch(INTL_LICENSE_INVOICE_KEY, ctx, manual);
  assert.equal(p.fxFixed, true);
  assert.equal(p.totalPay, "JPY 186,900");
  assert.equal(p.withholdingPay, "JPY 18,690");
  assert.equal(p.netPay, "JPY 168,210");
  const html = strip(renderDocumentHtml(INVOICE, { ...ctx, ...p }));
  assert.match(html, /1 KRW = 0\.1068 JPY/);
  assert.match(html, /Please remit JPY 168,210/);
  // レートが空なら請求日の公表レートで換算するよう案内する。
  const open = intlLicensePatch(INTL_LICENSE_INVOICE_KEY, ctx, { ...manual, [F.fxRate]: "" });
  assert.equal(open.fxFixed, false);
  assert.match(strip(renderDocumentHtml(INVOICE, { ...ctx, ...open })), /on the invoice date \(1 September 2026\)/);
});

test("許諾地域が全世界でないときだけ地域外の積極的販売を禁じる（消極的販売の越境 EC は除外）", () => {
  const world = strip(renderDocumentHtml(MASTER, { ...context, ...intlLicensePatch(INTL_LICENSE_MASTER_KEY, context, baseManual) }));
  assert.doesNotMatch(world, /passive sales|消極的販売/);
  const local = intlLicensePatch(INTL_LICENSE_MASTER_KEY, context, { ...baseManual, [F.territory]: "相手方の所在国" });
  assert.equal(local.territoryLimited, true);
  const html = strip(renderDocumentHtml(MASTER, { ...context, ...local }));
  assert.match(html, /shall not actively sell, market or distribute the Localized Edition outside the Territory/);
  assert.match(html, /\(passive sales\), are not a breach of this paragraph/);
  assert.match(html, /（消極的販売）は、ライセンシーが当該販売を積極的に促進せず/);
  // 定義の項番号：効力発生日を独立させて 11 項まで。
  assert.match(html, /8&nbsp;&nbsp;"Effective Date" means/);
  assert.match(html, /11&nbsp;A reference to "Article X\.Y"/);
  assert.match(html, /the training of artificial intelligence/);
  assert.doesNotMatch(html, /\(including PDF\)|electronic\/PDF/);
});

test("第6条〜第9条：最低保証部数超の累計販売に印税、間接税、監査年1回、電子版配信義務・絶版解除、電子版の表示", () => {
  const html = strip(renderDocumentHtml(MASTER, { ...context, ...intlLicensePatch(INTL_LICENSE_MASTER_KEY, context, baseManual) }));
  assert.match(html, /sold in excess of the Minimum Guarantee Copies, counted cumulatively from the first sale/);
  assert.match(html, /累計販売部数（最初の販売から通算し、初刷か増刷かを問わない。）のうち最低保証部数を超える部分/);
  assert.doesNotMatch(html, /deemed to be reprint copies|増刷分とみなす/);
  assert.match(html, /exclusive of value-added tax, goods and services tax/);
  assert.match(html, /リバースチャージ方式/);
  assert.match(html, /no more than once in any calendar year/);
  assert.match(html, /暦年ごとに 1 回を限度として/);
  // クラウドファンディング無し・電子版あり：第8条は 1 項＋電子版 2 項＋絶版 3 項。
  assert.match(html, /2&nbsp;&nbsp;Licensee shall make the electronic Localized Edition/);
  assert.match(html, /3&nbsp;&nbsp;If, after publication, neither the print nor the electronic/);
  assert.match(html, /3&nbsp;&nbsp;電子版については、ライセンシーは、各配信プラットフォームの商品ページ/);
  const off = intlLicensePatch(INTL_LICENSE_MASTER_KEY, context, { ...baseManual, [F.digital]: "含めない", [F.crowdfunding]: "含める" });
  assert.equal(off.p8Oop, 6);
  const offHtml = strip(renderDocumentHtml(MASTER, { ...context, ...off }));
  assert.match(offHtml, /6&nbsp;&nbsp;If, after publication, neither the print Localized Edition/);
  assert.doesNotMatch(offHtml, /make the electronic Localized Edition|商品ページ及びメタデータ/);
});

test("第10条〜第14条：責任制限の例外、支払不能、相手国の裁判所での金銭請求（オプション）", () => {
  const p = intlLicensePatch(INTL_LICENSE_MASTER_KEY, context, baseManual);
  assert.equal(p.localCourt, true);
  const html = strip(renderDocumentHtml(MASTER, { ...context, ...p }));
  assert.match(html, /wilful misconduct or gross negligence of either Party/);
  assert.match(html, /故意若しくは重過失による責任を制限しない/);
  assert.match(html, /becomes unable to pay its debts as they fall due/);
  assert.match(html, /支払不能若しくは支払停止となったとき/);
  // 支配権の変動は第 19 条第 3 項に一本化（第 12 条には置かない）。
  assert.doesNotMatch(html, /any change of control of Licensee/);
  assert.match(html, /change of the person controlling Licensee/);
  assert.match(html, /9&nbsp;&nbsp;Notwithstanding Article 14\.3, for any claim for payment/);
  assert.match(html, /courts of the Republic of Korea at the place where Licensee has its principal place of business or residence/);
  assert.match(html, /大韓民国の裁判所に訴えを提起することができる/);
  const off = strip(renderDocumentHtml(MASTER, { ...context, ...intlLicensePatch(INTL_LICENSE_MASTER_KEY, context, { ...baseManual, [F.localCourt]: "含めない" }) }));
  assert.doesNotMatch(off, /Notwithstanding Article 14\.3/);
  const court = intlLicensePatch(INTL_LICENSE_MASTER_KEY, context, { ...baseManual, [F.dispute]: DISPUTE_COURT });
  assert.equal(court.localCourt, false);
});

test("第15条〜第21条：電子署名が原則（PDF 交換は当社承認時）、制裁対象の取引先、株式の移転、不可抗力", () => {
  const html = strip(renderDocumentHtml(MASTER, { ...context, ...intlLicensePatch(INTL_LICENSE_MASTER_KEY, context, baseManual) }));
  assert.match(html, /6&nbsp;&nbsp;Each Work Addendum shall be executed by electronic signature/);
  assert.match(html, /署名済み PDF の交換による締結は、ライセンサーが当該作品追加覚書について書面で認めた場合に限り/);
  assert.match(html, /has become subject to such sanctions, Licensee shall immediately cease dealings/);
  assert.match(html, /transfer of a majority of its shares or voting rights/);
  assert.match(html, /株式若しくは議決権の過半数の移転/);
  assert.match(html, /7&nbsp;&nbsp;Force Majeure\. Neither Party is liable .*other than obligations to pay money/);
  assert.match(html, /金銭の支払義務を除く。/);
  const ctx = { ...context, intlTerms: { currency: "KRW", languageEn: "Korean", languageJa: "韓国語" } };
  const e = strip(renderDocumentHtml(ADDENDUM, { ...ctx, ...intlLicensePatch(INTL_LICENSE_ADDENDUM_KEY, ctx, {}) }));
  assert.match(e, /by electronic signature through an electronic contract service under Article 15\.6/);
  assert.doesNotMatch(e, /paper form|書面で締結する場合/);
  const pdf = strip(renderDocumentHtml(ADDENDUM, { ...ctx, ...intlLicensePatch(INTL_LICENSE_ADDENDUM_KEY, ctx, { [F.pdfExchange]: "含める" }) }));
  assert.match(pdf, /by exchange of signed PDF copies, as approved by Licensor/);
});

test("覚書・請求書：作品ごとの電子版、支払期限は追加日と締結完了日の遅い日から、消費税免税・遅延損害金の表示", () => {
  const ctx = { ...context, intlTerms: { currency: "KRW", languageEn: "Korean", languageJa: "韓国語", includesDigital: true } };
  const manual = { [ILA_WORKS_FIELD]: [
    { work_id: 1, original_title: "Book A", print_price: "20000", digital_price: "15000" },
    { work_id: 2, original_title: "Book B", print_price: "20000", digital: "含めない" }] };
  const works = addendumWorks(manual, { printRatePct: 7, digitalRatePct: 7, mgCopies: 1000, currency: "KRW", includesDigital: true });
  assert.deepEqual(works.map((w) => w.digital), [true, false]);
  const p = intlLicensePatch(INTL_LICENSE_ADDENDUM_KEY, ctx, manual);
  assert.equal(p.printOnly, true);
  const html = strip(renderDocumentHtml(ADDENDUM, { ...ctx, ...p }));
  assert.match(html, /Electronic \(Fee B\): not licensed/);
  assert.match(html, /電子版（許諾料 B）：許諾しない/);
  assert.match(html, /only the print Localized Edition is licensed/);
  assert.match(html, /the later of the Addition Date and the date on which both Parties complete the execution/);
  const master = strip(renderDocumentHtml(MASTER, { ...context, ...intlLicensePatch(INTL_LICENSE_MASTER_KEY, context, baseManual) }));
  assert.match(master, /いずれか遅い日から 30 日以内に前払い/);

  const ictx = { ...context, intlTerms: { currency: "KRW", payCurrency: "JPY", firstFeeDays: 30, interestPct: 6 },
    intlWorks: [{ title: "x", currency: "KRW", additionDate: "2026-09-01", mgCopies: 1000, printPrice: 25000, printRatePct: 7, firstPrintFee: 1750000 }] };
  const late = intlLicensePatch(INTL_LICENSE_INVOICE_KEY, ictx, { [F.issueDate]: "2026-09-01", [F.signedOn]: "2026-09-10" });
  assert.equal(late.dueEn, dateEn("2026-10-10"));
  const early = intlLicensePatch(INTL_LICENSE_INVOICE_KEY, ictx, { [F.issueDate]: "2026-09-01" });
  assert.equal(early.dueEn, dateEn("2026-10-01"));
  const inv = strip(renderDocumentHtml(INVOICE, { ...ictx, ...late }));
  assert.match(inv, /consumption tax: exempt \(export transaction/);
  assert.match(inv, /消費税：免税/);
  assert.match(inv, /late payment interest at 6% per annum/);
});

test("請求書：基本契約と同じ支払通貨なら基本契約の口座、違えばその通貨の口座", () => {
  const ctx = { ...context, document: { number: "ARC-LIV-2026-0002" },
    intlTerms: { withholdingPct: 10, firstFeeDays: 30, bankEn: "SAMPLE BANK", currency: "KRW", payCurrency: "JPY", agreementNo: "ARC-LIC-2026-0001" } };
  const manual = { [F.issueDate]: "2026-09-01", [F.fxRate]: "0.1068",
    [ILI_ITEMS_FIELD]: [{ description_en: "First Print Fee", quantity: "1000", unit_price: "1750" }] };
  assert.equal(intlLicensePatch(INTL_LICENSE_INVOICE_KEY, ctx, manual).bankEn, "SAMPLE BANK");
  assert.equal(intlLicensePatch(INTL_LICENSE_INVOICE_KEY, ctx, { ...manual, [F.remit]: "米ドル（USD）" }).bankEn, BANK_ACCOUNTS.USD.en);
  assert.equal(intlLicensePatch(INTL_LICENSE_INVOICE_KEY, ctx, { ...manual, [F.remit]: "ユーロ（EUR）" }).bankEn, BANK_ACCOUNTS.EUR.en);
  assert.equal(intlLicensePatch(INTL_LICENSE_INVOICE_KEY, ctx, { ...manual, [F.remit]: "ユーロ（EUR）", [F.bankEn]: "X" }).bankEn, "X");
});
