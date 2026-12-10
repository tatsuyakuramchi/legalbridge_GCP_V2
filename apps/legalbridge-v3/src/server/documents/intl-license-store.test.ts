import test from "node:test";
import assert from "node:assert/strict";
import type { Queryable } from "../core/db.js";
import type { ConditionWriteService, ConditionInput } from "../conditions/write-service.js";
import { materializeIntlLicenseRows, recordIntlLicense, withIntlLicenseData } from "./intl-license-store.js";
import { F, ILA_WORKS_FIELD, ILI_ITEMS_FIELD, INTL_LICENSE_ADDENDUM_KEY, INTL_LICENSE_INVOICE_KEY, INTL_LICENSE_MASTER_KEY } from "./intl-license.js";

/**
 * 海外翻訳出版のライセンス契約の台帳（intl-license-store.ts）。DB は偽物（SQL の頭で答えを返す）。
 * 見張るのは：覚書の作品から OUT の条件を作る値（料率 ppm・前払＝初刷定額の最小通貨単位・期間・税込）、
 * 書き戻しで二重に作らないこと、基本契約を立てて取引条件を残すこと、請求書が品目の条件を繋ぐこと。
 */

interface Call { sql: string; params: unknown[] }

function fakeClient(answers: Array<[RegExp, (params: unknown[]) => Array<Record<string, unknown>>]>) {
  const calls: Call[] = [];
  const client = {
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      for (const [re, rows] of answers) if (re.test(sql)) return { rows: rows(params), rowCount: rows(params).length };
      return { rows: [], rowCount: 0 };
    }
  } as unknown as Queryable;
  return { client, calls };
}

function fakeWrites() {
  const made: ConditionInput[] = [];
  const writes = {
    async createWithin(_client: Queryable, input: ConditionInput) {
      made.push(input);
      return { id: 100 + made.length, conditionNo: `CL-${made.length}` };
    }
  } as unknown as ConditionWriteService;
  return { writes, made };
}

const MASTER_ROW = { id: 7, agreement_no: "ARC-LIC-2026-0001", counterparty_id: 3, direction: "out", kind: "master", parent_id: null,
                     executed_on: "2026-07-31", effective_on: "2026-07-31" };
const TERMS_ROW = { agreement_id: 7, language_en: "Korean", language_ja: "韓国語", territory_en: "Worldwide", territory_ja: "全世界（韓国語版に限る）",
                    currency: "KRW", print_rate_pct: "7", digital_rate_pct: "7", mg_copies: 1000, term_years: 3, renew_years: 1, notice_months: 3,
                    first_fee_days: 30, withholding_pct: "10", includes_digital: true, remit: "local_to_jpy", bank_en: "BANK", bank_ja: null, executed_on: "2026-07-31" };

test("作品追加覚書：作品ごとに紙・電子の OUT 条件を作り、初刷定額を前払（最小通貨単位）に入れて行に書き戻す", async () => {
  const { client, calls } = fakeClient([
    [/FROM agreements WHERE id = \$1/, () => [MASTER_ROW]],
    [/to_regclass/, () => [{ ok: true }]],
    [/FROM intl_license_terms WHERE agreement_id/, () => [TERMS_ROW]],
    [/max\(line_no\)/, () => [{ n: 0 }]]
  ]);
  const { writes, made } = fakeWrites();
  const manual = {
    [F.issueDate]: "2026-09-01",
    [ILA_WORKS_FIELD]: [{ work_id: 11, work_title: "Book One", authors: "A", copyright: "©A", print_price: "25000", digital_price: "18000" }]
  };
  const r = await materializeIntlLicenseRows(client, writes, {
    documentId: 50, templateKey: INTL_LICENSE_ADDENDUM_KEY, matterId: null, agreementId: 7, manual, issuedOn: null, conditionIds: []
  }, "tester");
  assert.equal(made.length, 2);
  const [print, digital] = made;
  assert.equal(print!.direction, "out");
  assert.equal(print!.usageType, "pub_sub_print");
  assert.equal(print!.sublicenseKind, "translation");
  assert.equal(print!.ratePpm, 70000);
  assert.equal(print!.agAmount, 1750000);
  assert.equal(print!.currency, "KRW");
  assert.equal(print!.taxCategory, "included");
  assert.equal(print!.agreementId, 7);
  assert.equal(print!.counterpartyId, 3);
  assert.equal(print!.termStart, "2026-09-01");
  assert.equal(print!.termEnd, "2029-08-31");
  assert.equal(print!.renewMonths, 12);
  assert.equal(digital!.usageType, "pub_sub_digital");
  assert.equal(digital!.agAmount, undefined);
  assert.deepEqual(r.conditionIds, [101, 102]);
  const row = (r.manual[ILA_WORKS_FIELD] as Array<Record<string, unknown>>)[0]!;
  assert.equal(row.print_condition_id, 101);
  assert.equal(row.digital_condition_id, 102);
  assert.equal(calls.filter((c) => /INSERT INTO document_conditions/.test(c.sql)).length, 2);

  // もう一度決定しても（訂正版・作り直し）、書き戻した行からは作らない。
  const again = fakeWrites();
  const r2 = await materializeIntlLicenseRows(client, again.writes, {
    documentId: 51, templateKey: INTL_LICENSE_ADDENDUM_KEY, matterId: null, agreementId: 7, manual: r.manual, issuedOn: null, conditionIds: []
  }, "tester");
  assert.equal(again.made.length, 0);
  assert.deepEqual(r2.conditionIds, [101, 102]);
});

test("作品追加覚書：作品（台帳）・販売定価が無い行は決定させない", async () => {
  const { client } = fakeClient([[/FROM agreements WHERE id = \$1/, () => [MASTER_ROW]], [/to_regclass/, () => [{ ok: false }]]]);
  const { writes } = fakeWrites();
  await assert.rejects(materializeIntlLicenseRows(client, writes, {
    documentId: 50, templateKey: INTL_LICENSE_ADDENDUM_KEY, matterId: null, agreementId: 7,
    manual: { [ILA_WORKS_FIELD]: [{ original_title: "No Work" }] }, issuedOn: null, conditionIds: []
  }, "tester"), /作品（台帳）・紙版の販売定価/);
});

test("ライセンス契約書：基本契約が無ければ紙の番号で OUT の基本契約を立て、取引条件を残す", async () => {
  let inserted: unknown[] | null = null;
  const { client, calls } = fakeClient([
    [/SELECT agreement_id FROM documents/, () => [{ agreement_id: null }]],
    [/to_regclass/, () => [{ ok: true }]],
    [/SELECT id FROM agreements WHERE agreement_no/, () => []],
    [/INSERT INTO agreements/, (p) => { inserted = p; return [{ id: 9 }]; }],
    [/FROM agreements WHERE id = \$1/, (p) => (p[0] === 9 ? [{ ...MASTER_ROW, id: 9, agreement_no: "ARC-LIC-2026-0005" }] : [])]
  ]);
  const manual = { _partyId: 3, [F.signDate]: "2026-07-31", [F.language]: "韓国語", [F.leeCountry]: "大韓民国", [F.bankEn]: "BANK" };
  const r = await recordIntlLicense(client, {
    documentId: 60, documentNo: "ARC-LIC-2026-0005", templateKey: INTL_LICENSE_MASTER_KEY, manual, issuedOn: null, conditionIds: [], supersedesId: null
  }, "tester");
  assert.deepEqual(r, { masterAgreementId: 9, masterCreated: true, termsSaved: true });
  assert.deepEqual(inserted!.slice(0, 1), ["ARC-LIC-2026-0005"]);
  assert.ok(calls.some((c) => /UPDATE documents SET agreement_id/.test(c.sql) && c.params[1] === 9));
  const terms = calls.find((c) => /INSERT INTO intl_license_terms/.test(c.sql))!;
  assert.equal(terms.params[0], 9);
  assert.equal(terms.params[8], "KRW");
  assert.equal(terms.params[21], 10);   // 源泉税率（大韓民国の既定）
});

test("請求書：品目の条件を文書に繋ぎ、文脈には覚書の作品を足す", async () => {
  const { client, calls } = fakeClient([
    [/SELECT id FROM conditions WHERE id = ANY/, () => [{ id: 101 }]],
    [/max\(line_no\)/, () => [{ n: 0 }]],
    [/to_regclass/, () => [{ ok: true }]],
    [/FROM agreements WHERE id = \$1/, (p) => (p[0] === 8 ? [{ ...MASTER_ROW, id: 8, kind: "supplement", parent_id: 7 }] : [MASTER_ROW])],
    [/FROM intl_license_terms WHERE agreement_id/, () => [TERMS_ROW]],
    [/FROM intl_license_works w JOIN documents/, () => [{ title: "Book One", language_en: "Korean", language_ja: "韓国語", currency: "KRW",
      mg_copies: 1000, print_price: "25000", print_rate_pct: "7", first_print_fee: "1750000", print_condition_id: 101,
      document_no: "ARC-LWA-2026-0001", addition_date: "2026-09-01" }]]
  ]);
  const { writes } = fakeWrites();
  const r = await materializeIntlLicenseRows(client, writes, {
    documentId: 70, templateKey: INTL_LICENSE_INVOICE_KEY, matterId: null, agreementId: 8,
    manual: { [ILI_ITEMS_FIELD]: [{ description_en: "x", amount: 1750000, condition_id: 101 }] }, issuedOn: null, conditionIds: []
  }, "tester");
  assert.deepEqual(r.conditionIds, [101]);
  assert.ok(calls.some((c) => /INSERT INTO document_conditions/.test(c.sql)));
  const ctx = await withIntlLicenseData(client, INTL_LICENSE_INVOICE_KEY, { agreement: { id: 8 } }, {});
  assert.equal(ctx.intlTerms.withholdingPct, 10);
  assert.equal(ctx.intlTerms.agreementNo, "ARC-LIC-2026-0001");
  assert.equal(ctx.intlWorks[0].firstPrintFee, 1750000);
  assert.equal(ctx.intlWorks[0].addendumNo, "ARC-LWA-2026-0001");
});

test("作品追加覚書：基本契約の条件が無く通貨・言語が決まらないときは決定させない（韓国を既定にしない）", async () => {
  const { client } = fakeClient([[/FROM agreements WHERE id = \$1/, () => [MASTER_ROW]], [/to_regclass/, () => [{ ok: false }]]]);
  const { writes } = fakeWrites();
  await assert.rejects(materializeIntlLicenseRows(client, writes, {
    documentId: 50, templateKey: INTL_LICENSE_ADDENDUM_KEY, matterId: null, agreementId: 7,
    manual: { [ILA_WORKS_FIELD]: [{ work_id: 11, work_title: "Book One", print_price: "25000" }] }, issuedOn: null, conditionIds: []
  }, "tester"), /通貨・許諾言語が決まっていません/);
});
