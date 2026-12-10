/**
 * 海外翻訳出版のライセンス契約（intl-license.ts）を台帳に入れる・台帳から引く。
 *
 *   ライセンス契約書（intl_license_master）を決定したとき
 *     ・文書に基本契約が無ければ、紙の番号で OUT の基本契約を立てて文書に繋ぐ（相手先は文書の相手先）
 *     ・基本契約の適用日・自動更新・不更新の通知期限を入れる（空のときだけ。人が直した値は触らない）
 *     ・取引条件を v3.intl_license_terms に 1 行（基本契約ごと。決定し直したら上書き）
 *     ・既存契約の承継（別表1）の行から、OUT の条件（翻訳版再許諾（紙／電子））を作り、基本契約に載せる
 *   作品追加覚書（intl_license_addendum）を決定したとき
 *     ・作品の行ごとに OUT の条件（紙・電子）を作る。印税率・前払（初刷定額）・期間・地域・言語は覚書の値
 *     ・作った条件は文書に繋ぎ、行に condition_id を書き戻す（作り直し・訂正版で二重に作らない）。
 *       個別契約（基本契約の下）は決定の処理が立てて寄せる（agreements/auto.ts の TERMS_TEMPLATE_KEYS）
 *     ・作品を v3.intl_license_works に 1 行ずつ（請求書の品目の種）。訂正版は前の版の行を void にする
 *   請求書（intl_license_invoice）を決定したとき
 *     ・品目の条件（作品追加覚書の紙版の条件）を文書に繋ぐ（支払・入金をその条件で追える）
 *
 *   文脈（プレビュー・決定の両方）：withIntlLicenseData が context.intlTerms（基本契約の取引条件）と
 *   context.intlWorks（請求書の対象の作品）を足す。265 を流していない環境では何も足さない（紙は項目の値で出る）。
 */

import type { Queryable } from "../core/db.js";
import { int, str } from "../core/db.js";
import { DomainError } from "../core/errors.js";
import { recordAudit } from "../core/audit.js";
import { allocateNumber } from "../core/numbering.js";
import { parseLanguages, parseRegions } from "../core/rights-scope.js";
import { toMinor } from "../royalty/economics.js";
import type { ConditionWriteService } from "../conditions/write-service.js";
import { baseDocumentNumber } from "./numbering.js";
import {
  F, ILA_WORKS_FIELD, ILI_ITEMS_FIELD, ILM_LEGACY_FIELD, INTL_LICENSE_ADDENDUM_KEY, INTL_LICENSE_INVOICE_KEY,
  INTL_LICENSE_MASTER_KEY, INTL_LICENSE_MASTER_TITLE, BLANK, addDays, addendumSettings, addendumWorks, addMonths,
  intlMasterTerms, isIntlLicenseTemplate, isoDay, legacyAgreements, numberOf, text,
  type IntlTermsRecord, type IntlWorkRecord
} from "./intl-license.js";

type Data = Record<string, any>;

export interface IntlLicenseSource {
  documentId: number;
  templateKey: string;
  matterId: number | null;
  /** 文書に付いた契約。 */
  agreementId: number | null;
  manual: Data;
  /** 決定の日（遡及の決定ならその日）。覚書の追加日の既定。 */
  issuedOn: string | null;
  /** いま文書に繋がっている条件。 */
  conditionIds: number[];
}

export interface IntlLicenseMaterialized {
  manual: Data;
  /** 作った条件と、繋いだ既存の条件（請求書の品目）。決定の処理が conditionIds に足す。 */
  conditionIds: number[];
  created: Array<{ id: number; conditionNo: string | null; name: string }>;
}

/** 265 を流した環境か（流す前のプレビューを落とさない）。 */
async function hasTables(client: Queryable): Promise<boolean> {
  const r = await client.query("SELECT to_regclass('v3.intl_license_terms') IS NOT NULL AND to_regclass('v3.intl_license_works') IS NOT NULL AS ok");
  return Boolean((r.rows[0] as { ok?: boolean } | undefined)?.ok);
}

/** 決定の前に、空欄（[●]）のまま台帳に入れてはいけない値を確かめる。 */
function assertResolved(values: { currency: string; languageJa: string; countryJa?: string }) {
  const lacks = [!/^[A-Z]{3}$/.test(values.currency) ? "通貨" : "", !values.languageJa || values.languageJa === BLANK ? "許諾言語" : "",
                 values.countryJa === BLANK ? "ライセンシーの所在国" : ""].filter(Boolean);
  if (lacks.length) throw new DomainError("VALIDATION", `${lacks.join("・")}が決まっていません。欄で選んでから決定してください`);
}

/** 取引先の居住国・条約税率（所在国を欄で選んでいないときの既定）。条件の無い基本契約書の決定で使う。 */
async function partyContext(client: Queryable, partyId: number | null): Promise<Data> {
  if (!partyId) return {};
  const r = await client.query(
    `SELECT to_jsonb(p) ->> 'residence_country' AS residence_country, to_jsonb(p) ->> 'treaty_rate_pct' AS treaty_rate_pct,
            to_jsonb(p) ->> 'kind' AS kind
       FROM parties p WHERE p.id = $1`, [partyId]);
  const p = r.rows[0] as Data | undefined;
  if (!p) return {};
  return { condition: { counterparty: { residenceCountry: str(p.residence_country), kind: str(p.kind),
    treatyRatePct: p.treaty_rate_pct === null || p.treaty_rate_pct === undefined ? null : Number(p.treaty_rate_pct) } } };
}

const isLegacyOn = (manual: Data): boolean => String(manual[F.legacy] ?? "").trim() === "含める";

const pctToPpm = (pct: number | null): number | null => (pct === null ? null : Math.round(pct * 10000));
const yearsLater = (day: string, years: number): string => addDays(addMonths(day, years * 12), -1);

interface AgreementRow { id: number; agreement_no: string | null; counterparty_id: number; direction: string; kind: string; parent_id: number | null; executed_on: string | null; effective_on: string | null }

async function agreementOf(client: Queryable, id: number | null): Promise<AgreementRow | null> {
  if (!id) return null;
  const r = await client.query(
    `SELECT id, agreement_no, counterparty_id, direction, COALESCE(kind, 'master') AS kind, parent_id,
            executed_on::text AS executed_on, effective_on::text AS effective_on
       FROM agreements WHERE id = $1`, [id]);
  const a = r.rows[0] as Data | undefined;
  return a ? { id: Number(a.id), agreement_no: str(a.agreement_no), counterparty_id: Number(a.counterparty_id), direction: String(a.direction),
               kind: String(a.kind), parent_id: int(a.parent_id), executed_on: str(a.executed_on), effective_on: str(a.effective_on) } : null;
}

/** 文書の契約から基本契約を辿る（個別契約なら親）。無ければ番号で引く。 */
async function masterAgreementFor(client: Queryable, agreementId: number | null, masterNo: string): Promise<AgreementRow | null> {
  const a = await agreementOf(client, agreementId);
  if (a?.kind === "master") return a;
  if (a?.parent_id) {
    const p = await agreementOf(client, a.parent_id);
    if (p?.kind === "master") return p;
  }
  if (masterNo) {
    const r = await client.query("SELECT id FROM agreements WHERE agreement_no = $1 AND COALESCE(kind, 'master') = 'master'", [masterNo]);
    return agreementOf(client, int((r.rows[0] as Data | undefined)?.id));
  }
  return null;
}

function rowToTerms(r: Data, agreement: AgreementRow | null): IntlTermsRecord {
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return {
    agreementId: agreement?.id ?? int(r.agreement_id), agreementNo: agreement?.agreement_no ?? null,
    executedOn: str(r.executed_on) ?? agreement?.executed_on ?? agreement?.effective_on ?? null,
    languageEn: str(r.language_en), languageJa: str(r.language_ja), territoryEn: str(r.territory_en), territoryJa: str(r.territory_ja),
    currency: str(r.currency)?.trim() ?? null, printRatePct: num(r.print_rate_pct), digitalRatePct: num(r.digital_rate_pct),
    mgCopies: num(r.mg_copies), termYears: num(r.term_years), renewYears: num(r.renew_years), noticeMonths: num(r.notice_months),
    firstFeeDays: num(r.first_fee_days), withholdingPct: num(r.withholding_pct),
    includesDigital: r.includes_digital === null || r.includes_digital === undefined ? null : Boolean(r.includes_digital),
    payCurrency: str(r.pay_currency)?.trim() ?? null,
    interestPct: r.options?.interestPct == null ? null : Number(r.options.interestPct),
    fxSourceEn: str(r.options?.fxSourceEn), fxSourceJa: str(r.options?.fxSourceJa), bankEn: str(r.bank_en), bankJa: str(r.bank_ja)
  };
}

async function termsFor(client: Queryable, master: AgreementRow | null): Promise<IntlTermsRecord | null> {
  if (!master) return null;
  const r = await client.query(
    `SELECT agreement_id, language_en, language_ja, territory_en, territory_ja, currency, print_rate_pct, digital_rate_pct,
            mg_copies, term_years, renew_years, notice_months, first_fee_days, withholding_pct, includes_digital, pay_currency,
            bank_en, bank_ja, options, executed_on::text AS executed_on
       FROM intl_license_terms WHERE agreement_id = $1`, [master.id]);
  const row = r.rows[0] as Data | undefined;
  return row ? rowToTerms(row, master) : null;
}

// ------------------------------------------------------------------ 文脈

/**
 * 文脈に基本契約の取引条件（intlTerms）と、請求書の対象の作品（intlWorks）を足す。
 * 台帳に無ければ足さない（紙は項目の値と既定で出る）。
 */
export async function withIntlLicenseData(
  client: Queryable, templateKey: string, context: Data, manual: Data
): Promise<Data> {
  if (!isIntlLicenseTemplate(templateKey) || templateKey === INTL_LICENSE_MASTER_KEY) return context;
  if (!(await hasTables(client))) return context;
  const agreementId = int(context.agreement?.id) ?? int(context.masterAgreement?.id);
  const master = await masterAgreementFor(client, agreementId, text(manual[F.masterNo]));
  const terms = await termsFor(client, master);
  const out: Data = { ...context };
  if (terms) out.intlTerms = terms;
  if (templateKey === INTL_LICENSE_INVOICE_KEY) out.intlWorks = await invoiceWorks(client, manual, agreementId, master?.id ?? null);
  return out;
}

/** 請求書の対象の作品。覚書の番号を入れていればその覚書、無ければ文書の契約（個別契約）の覚書。 */
async function invoiceWorks(client: Queryable, manual: Data, agreementId: number | null, masterId: number | null): Promise<IntlWorkRecord[]> {
  const addendumNo = text(manual[F.invoiceAddendumNo]);
  const select = `SELECT w.title, w.language_en, w.language_ja, w.currency, w.mg_copies, w.print_price, w.print_rate_pct,
                         w.first_print_fee, w.print_condition_id, d.document_no, w.addition_date::text AS addition_date
                    FROM intl_license_works w JOIN documents d ON d.id = w.addendum_document_id
                   WHERE w.status = 'active'`;
  let rows: Data[] = [];
  if (addendumNo) {
    rows = (await client.query(`${select} AND d.document_no = $1 ORDER BY w.line_no`, [addendumNo])).rows as Data[];
  } else if (agreementId && agreementId !== masterId) {
    rows = (await client.query(`${select} AND w.agreement_id = $1 ORDER BY w.addendum_document_id DESC, w.line_no`, [agreementId])).rows as Data[];
  } else if (masterId) {
    // 基本契約から作った請求書：いちばん新しい覚書の作品。
    rows = (await client.query(
      `${select} AND w.addendum_document_id = (SELECT max(addendum_document_id) FROM intl_license_works
                                                 WHERE master_agreement_id = $1 AND status = 'active')
        ORDER BY w.line_no`, [masterId])).rows as Data[];
  }
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return rows.map((r) => ({
    title: String(r.title ?? ""), languageEn: str(r.language_en), languageJa: str(r.language_ja), currency: String(r.currency ?? "").trim(),
    mgCopies: num(r.mg_copies), printPrice: num(r.print_price), printRatePct: num(r.print_rate_pct), firstPrintFee: num(r.first_print_fee),
    printConditionId: int(r.print_condition_id), addendumNo: str(r.document_no), additionDate: str(r.addition_date)
  }));
}

// ------------------------------------------------------------------ 決定：条件を作る（採番の前）

async function nextLine(client: Queryable, documentId: number): Promise<number> {
  const r = await client.query("SELECT COALESCE(max(line_no), 0) AS n FROM document_conditions WHERE document_id = $1", [documentId]);
  return Number((r.rows[0] as { n: number } | undefined)?.n ?? 0);
}

async function link(client: Queryable, documentId: number, conditionId: number, lineNo: number) {
  await client.query(
    `INSERT INTO document_conditions (document_id, condition_id, line_no)
     VALUES ($1, $2, $3) ON CONFLICT (document_id, condition_id) DO NOTHING`, [documentId, conditionId, lineNo]);
}

function scopesFor(language: { ja: string }, territory: { ja: string; en: string }, worldwide: boolean) {
  const regions = worldwide ? parseRegions("WORLD") : parseRegions(territory.ja);
  return [
    ...regions.map((s) => ({ scopeType: "region" as const, label: s.name, code: s.code || null })),
    ...parseLanguages(language.ja).map((s) => ({ scopeType: "language" as const, label: s.name, code: s.code || null }))
  ];
}

/**
 * 決定の処理から（採番の前・条件の確認の後）。作った条件・繋いだ条件を返す。トランザクションは呼ぶ側。
 */
export async function materializeIntlLicenseRows(
  client: Queryable, writes: ConditionWriteService, source: IntlLicenseSource, actor: string
): Promise<IntlLicenseMaterialized> {
  const none: IntlLicenseMaterialized = { manual: source.manual, conditionIds: [], created: [] };
  if (!isIntlLicenseTemplate(source.templateKey)) return none;
  if (source.templateKey === INTL_LICENSE_MASTER_KEY) return materializeLegacy(client, writes, source, actor);
  if (source.templateKey === INTL_LICENSE_ADDENDUM_KEY) return materializeAddendum(client, writes, source, actor);
  return linkInvoiceItems(client, source);
}

async function partyFor(client: Queryable, source: IntlLicenseSource, agreement: AgreementRow | null): Promise<number | null> {
  if (agreement) return agreement.counterparty_id;
  const fromManual = int(source.manual._partyId);
  if (fromManual) return fromManual;
  if (source.conditionIds.length) {
    const r = await client.query("SELECT DISTINCT counterparty_id FROM conditions WHERE id = ANY($1::bigint[])", [source.conditionIds]);
    if (r.rows.length === 1) return int((r.rows[0] as Data).counterparty_id);
  }
  return null;
}

async function materializeLegacy(
  client: Queryable, writes: ConditionWriteService, source: IntlLicenseSource, actor: string
): Promise<IntlLicenseMaterialized> {
  const legacyRows = isLegacyOn(source.manual) ? legacyAgreements(source.manual).filter((r) => !r.conditionId && r.workId) : [];
  if (!legacyRows.length) return { manual: source.manual, conditionIds: [], created: [] };
  const agreement = await agreementOf(client, source.agreementId);
  const t = intlMasterTerms(await partyContext(client, agreement?.counterparty_id ?? int(source.manual._partyId)), source.manual);
  assertResolved({ currency: t.currency, languageJa: t.languageJa });
  const rows = legacyRows;
  if (agreement && agreement.direction !== "out") {
    throw new DomainError("VALIDATION", "この文書に付いた基本契約は取得（IN）の契約です。ライセンス契約書（海外翻訳出版）は許諾（OUT）の基本契約に付けてください");
  }
  const partyId = await partyFor(client, source, agreement);
  if (!partyId) throw new DomainError("VALIDATION", "相手先が決まりません。文書の相手先（ライセンシー）を選んでから決定してください");
  const effective = isoDay(source.manual[F.signDate]) ?? source.issuedOn ?? new Date().toISOString().slice(0, 10);
  const created: IntlLicenseMaterialized["created"] = [];
  let lineNo = await nextLine(client, source.documentId);
  const scopes = scopesFor({ ja: t.languageJa }, { ja: t.territoryJa, en: t.territoryEn }, !source.manual[F.territory] || String(source.manual[F.territory]).startsWith("全世界"));
  for (const r of rows) {
    const digital = r.media === "digital";
    const name = `${r.workTitle}｜${t.languageJa}版（${digital ? "電子" : "紙"}・既存契約の承継）`;
    const made = await writes.createWithin(client, {
      matterId: source.matterId, name, direction: "out", kind: "license", counterpartyId: partyId,
      agreementId: agreement?.id ?? null, workId: r.workId,
      usageType: digital ? "pub_sub_digital" : "pub_sub_print", sublicenseKind: "translation",
      pricingModel: "revenue_rate", ratePpm: pctToPpm(r.ratePct ?? (digital ? t.digitalRatePct : t.printRatePct)),
      agAmount: !digital && r.advance ? toMinor(r.advance, t.currency) : null,
      currency: t.currency, taxCategory: "included", exclusivity: t.exclusive ? "exclusive" : "non_exclusive",
      autoRenew: t.renewYears > 0, renewMonths: t.renewYears > 0 ? t.renewYears * 12 : null,
      termStart: effective, termEnd: yearsLater(effective, t.termYears),
      scopes: scopes.length ? scopes : undefined,
      notes: [`ライセンス契約書（海外翻訳出版）別表1 の既存契約の承継`, r.agreementJa, r.executedOn ? `締結 ${r.executedOn}` : "",
              r.advance ? `前払金 ${r.advance}（初刷定額に充当）` : "", r.soldCopies !== null ? `累計販売 ${r.soldCopies} 部` : ""].filter(Boolean).join("／")
    }, actor);
    lineNo += 1;
    await link(client, source.documentId, made.id, lineNo);
    r.row.condition_id = made.id;
    created.push({ id: made.id, conditionNo: made.conditionNo, name });
  }
  return { manual: { ...source.manual, [ILM_LEGACY_FIELD]: source.manual[ILM_LEGACY_FIELD] }, conditionIds: created.map((c) => c.id), created };
}

async function materializeAddendum(
  client: Queryable, writes: ConditionWriteService, source: IntlLicenseSource, actor: string
): Promise<IntlLicenseMaterialized> {
  const master = await masterAgreementFor(client, source.agreementId, text(source.manual[F.masterNo]));
  if (master && master.direction !== "out") {
    throw new DomainError("VALIDATION", "この文書に付いた基本契約は取得（IN）の契約です。作品追加覚書は許諾（OUT）のライセンス契約に付けてください");
  }
  const terms = (await hasTables(client)) ? await termsFor(client, master) : null;
  const ctx: Data = { ...(terms ? { intlTerms: terms } : {}), ...(master ? { masterAgreement: { id: master.id, no: master.agreement_no, executedOn: master.executed_on, effectiveOn: master.effective_on } } : {}) };
  const s = addendumSettings(ctx, source.manual);
  const works = addendumWorks(source.manual, s);
  if (!works.length) throw new DomainError("VALIDATION", "許諾作品がありません。作品の行を 1 行以上入れてから決定してください");
  const lacks = works.filter((w) => !w.workId || w.printPrice === null)
    .map((w) => `${w.index + 1}. ${w.title || "（作品名なし）"}：${[!w.workId ? "作品（台帳）" : "", w.printPrice === null ? "紙版の販売定価" : ""].filter(Boolean).join("・")}`);
  if (lacks.length) throw new DomainError("VALIDATION", `条件を作れない行があります。${lacks.join("／")}を入れてください`);
  assertResolved({ currency: s.currency, languageJa: s.language.ja });
  const partyId = await partyFor(client, source, master);
  if (!partyId) throw new DomainError("VALIDATION", "相手先が決まりません。ライセンス契約（基本契約）から作品追加覚書を作ってください");

  const addition = isoDay(source.manual[F.issueDate]) ?? source.issuedOn ?? new Date().toISOString().slice(0, 10);
  const worldwide = !source.manual[F.territory] ? !text(terms?.territoryJa) || text(terms?.territoryJa).startsWith("全世界") : String(source.manual[F.territory]).startsWith("全世界");
  const scopes = scopesFor(s.language, s.territory, worldwide);
  const created: IntlLicenseMaterialized["created"] = [];
  let lineNo = await nextLine(client, source.documentId);
  const base = {
    matterId: source.matterId, direction: "out" as const, kind: "license" as const, counterpartyId: partyId,
    agreementId: master?.id ?? null, sublicenseKind: "translation" as const, pricingModel: "revenue_rate" as const,
    currency: s.currency, taxCategory: "included" as const,
    autoRenew: s.renewYears > 0, renewMonths: s.renewYears > 0 ? s.renewYears * 12 : null,
    termStart: addition, termEnd: yearsLater(addition, s.termYears), scopes: scopes.length ? scopes : undefined
  };
  for (const w of works) {
    if (!w.printConditionId) {
      const name = `${w.title}｜${s.language.ja}版（紙）`;
      const made = await writes.createWithin(client, {
        ...base, name, workId: w.workId, usageType: "pub_sub_print", ratePpm: pctToPpm(w.printRatePct),
        agAmount: w.firstPrintFee !== null ? toMinor(w.firstPrintFee, s.currency) : null,
        notes: [`作品追加覚書（海外翻訳出版）`, `販売定価 ${w.printPrice}`, `最低保証部数 ${w.mgCopies}`,
                w.firstPrintFee !== null ? `初刷定額 ${w.firstPrintFee}（追加日から ${s.firstFeeDays} 日以内に前払い）` : "", w.noteJa].filter(Boolean).join("／")
      }, actor);
      lineNo += 1;
      await link(client, source.documentId, made.id, lineNo);
      w.row.print_condition_id = made.id;
      w.printConditionId = made.id;
      created.push({ id: made.id, conditionNo: made.conditionNo, name });
    }
    if (w.digital && !w.digitalConditionId) {
      const name = `${w.title}｜${s.language.ja}版（電子）`;
      const made = await writes.createWithin(client, {
        ...base, name, workId: w.workId, usageType: "pub_sub_digital", ratePpm: pctToPpm(w.digitalRatePct),
        notes: [`作品追加覚書（海外翻訳出版）`, w.digitalPrice !== null ? `販売定価 ${w.digitalPrice}` : "", w.noteJa].filter(Boolean).join("／")
      }, actor);
      lineNo += 1;
      await link(client, source.documentId, made.id, lineNo);
      w.row.digital_condition_id = made.id;
      w.digitalConditionId = made.id;
      created.push({ id: made.id, conditionNo: made.conditionNo, name });
    }
  }
  // 行に書き戻した condition_id も、もう繋がっている条件も、決定の処理が conditionIds に入れる。
  const linkedNow = works.flatMap((w) => [w.printConditionId, w.digitalConditionId]).filter((n): n is number => n !== null);
  for (const id of linkedNow.filter((id) => !source.conditionIds.includes(id) && !created.some((c) => c.id === id))) {
    lineNo += 1;
    await link(client, source.documentId, id, lineNo);
  }
  return {
    manual: { ...source.manual, [ILA_WORKS_FIELD]: source.manual[ILA_WORKS_FIELD] },
    conditionIds: linkedNow.filter((id) => !source.conditionIds.includes(id)), created
  };
}

async function linkInvoiceItems(client: Queryable, source: IntlLicenseSource): Promise<IntlLicenseMaterialized> {
  const rows = Array.isArray(source.manual[ILI_ITEMS_FIELD]) ? source.manual[ILI_ITEMS_FIELD] as Data[] : [];
  const ids = [...new Set(rows.map((r) => numberOf(r?.condition_id)).filter((n): n is number => n !== null && Number.isInteger(n)))]
    .filter((id) => !source.conditionIds.includes(id));
  if (!ids.length) return { manual: source.manual, conditionIds: [], created: [] };
  const found = (await client.query("SELECT id FROM conditions WHERE id = ANY($1::bigint[])", [ids])).rows.map((r) => Number((r as Data).id));
  let lineNo = await nextLine(client, source.documentId);
  for (const id of found) { lineNo += 1; await link(client, source.documentId, id, lineNo); }
  return { manual: source.manual, conditionIds: found, created: [] };
}

// ------------------------------------------------------------------ 決定：台帳に残す（採番・合意の後）

export interface IntlLicenseRecordInput {
  documentId: number;
  documentNo: string;
  templateKey: string;
  manual: Data;
  issuedOn: string | null;
  conditionIds: number[];
  supersedesId: number | null;
}

export interface IntlLicenseRecordResult {
  masterAgreementId?: number;
  masterCreated?: boolean;
  termsSaved?: boolean;
  worksSaved?: number;
}

export async function recordIntlLicense(
  client: Queryable, input: IntlLicenseRecordInput, actor: string
): Promise<IntlLicenseRecordResult | null> {
  if (input.templateKey !== INTL_LICENSE_MASTER_KEY && input.templateKey !== INTL_LICENSE_ADDENDUM_KEY) return null;
  const doc = (await client.query("SELECT agreement_id FROM documents WHERE id = $1", [input.documentId])).rows[0] as Data | undefined;
  const docAgreementId = int(doc?.agreement_id);
  const tables = await hasTables(client);
  if (input.templateKey === INTL_LICENSE_MASTER_KEY) return recordMaster(client, input, docAgreementId, tables, actor);
  return tables ? recordAddendum(client, input, docAgreementId, actor) : null;
}

async function recordMaster(
  client: Queryable, input: IntlLicenseRecordInput, docAgreementId: number | null, tables: boolean, actor: string
): Promise<IntlLicenseRecordResult> {
  const existing = await agreementOf(client, docAgreementId);
  const t = intlMasterTerms(await partyContext(client, existing?.counterparty_id ?? int(input.manual._partyId)), input.manual);
  assertResolved({ currency: t.currency, languageJa: t.languageJa });
  const effective = isoDay(input.manual[F.signDate]) ?? input.issuedOn ?? new Date().toISOString().slice(0, 10);
  let agreement = existing;
  let created = false;
  if (!agreement || agreement.kind !== "master") {
    const partyId = await partyFor(client, { ...input, matterId: null, agreementId: null, conditionIds: input.conditionIds }, null);
    if (!partyId) throw new DomainError("VALIDATION", "相手先が決まりません。文書の相手先（ライセンシー）を選んでから決定してください");
    const no = baseDocumentNumber(input.documentNo);
    const taken = (await client.query("SELECT id FROM agreements WHERE agreement_no = $1", [no])).rows.length > 0;
    const agreementNo = taken ? await allocateNumber(client, { prefix: "ARC-LIC", table: "agreements", column: "agreement_no", width: 4 }) : no;
    const r = await client.query(
      `INSERT INTO agreements (agreement_no, title, counterparty_id, direction, status, kind, domain, effective_on)
       VALUES ($1, $2, $3, 'out', 'negotiating', 'master', 'license', $4::date) RETURNING id`,
      [agreementNo, `${INTL_LICENSE_MASTER_TITLE}（${t.languageJa}版）`, partyId, effective]);
    const id = Number((r.rows[0] as { id: number }).id);
    await client.query("UPDATE documents SET agreement_id = $2 WHERE id = $1", [input.documentId, id]);
    await recordAudit(client, {
      actor, action: "agreement.auto_create", targetType: "agreement", targetId: id,
      detail: { documentId: input.documentId, documentNo: input.documentNo, kind: "master", direction: "out", reason: "ライセンス契約書（海外翻訳出版）の決定" }
    });
    agreement = await agreementOf(client, id);
    created = true;
  } else if (agreement.direction !== "out") {
    throw new DomainError("VALIDATION", "この文書に付いた基本契約は取得（IN）の契約です。ライセンス契約書（海外翻訳出版）は許諾（OUT）の基本契約に付けてください");
  }
  const masterId = agreement!.id;
  // 期間・更新は空のときだけ入れる（人が契約の画面で直した値を上書きしない）。
  await client.query(
    `UPDATE agreements SET effective_on = COALESCE(effective_on, $2::date),
            auto_renewal = CASE WHEN renewal_notice_months IS NULL THEN $3 ELSE auto_renewal END,
            renewal_notice_months = COALESCE(renewal_notice_months, $4), updated_at = now()
      WHERE id = $1`, [masterId, effective, t.renewYears > 0, t.renewYears > 0 ? t.noticeMonths : null]);
  // 別表1 から作った条件で、契約の無いものはこの基本契約に載せる。
  if (input.conditionIds.length) {
    await client.query(
      "UPDATE conditions SET agreement_id = $2, updated_at = now() WHERE id = ANY($1::bigint[]) AND agreement_id IS NULL AND direction = 'out'",
      [input.conditionIds, masterId]);
  }
  if (!tables) return { masterAgreementId: masterId, masterCreated: created, termsSaved: false };
  const m = input.manual;
  const options = {
    promo: t.promo, crowdfunding: t.crowdfunding, legacy: t.legacy, quarterly: t.quarterly,
    sellOffMonths: t.sellOffMonths, reportDeadlineMonths: t.reportDeadlineMonths,
    interestPct: numberOf(m[F.interestPct]), auditPct: numberOf(m[F.auditPct]), freeCopies: numberOf(m[F.freeCopies]),
    leeKind: text(m[F.leeKind]) || null, leeTrade: text(m[F.leeTrade]) || null, leeRegNo: text(m[F.leeRegNo]) || null,
    output: text(m[F.output]) || null,
    fxSourceEn: text(m[F.fxSourceEn]) || null, fxSourceJa: text(m[F.fxSourceJa]) || null
  };
  await client.query(
    `INSERT INTO intl_license_terms (agreement_id, document_id, language_en, language_ja, territory_en, territory_ja, country_en, country_ja,
                                     currency, exclusive, includes_digital, print_rate_pct, digital_rate_pct, mg_copies, term_years,
                                     renew_years, notice_months, publish_years, first_fee_days, report_cycle, pay_days, withholding_pct,
                                     pay_currency, dispute, bank_en, bank_ja, options, executed_on, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26,
             $27::jsonb, $28::date, $29)
     ON CONFLICT (agreement_id) DO UPDATE SET
       document_id = EXCLUDED.document_id, language_en = EXCLUDED.language_en, language_ja = EXCLUDED.language_ja,
       territory_en = EXCLUDED.territory_en, territory_ja = EXCLUDED.territory_ja, country_en = EXCLUDED.country_en,
       country_ja = EXCLUDED.country_ja, currency = EXCLUDED.currency, exclusive = EXCLUDED.exclusive,
       includes_digital = EXCLUDED.includes_digital, print_rate_pct = EXCLUDED.print_rate_pct, digital_rate_pct = EXCLUDED.digital_rate_pct,
       mg_copies = EXCLUDED.mg_copies, term_years = EXCLUDED.term_years, renew_years = EXCLUDED.renew_years,
       notice_months = EXCLUDED.notice_months, publish_years = EXCLUDED.publish_years, first_fee_days = EXCLUDED.first_fee_days,
       report_cycle = EXCLUDED.report_cycle, pay_days = EXCLUDED.pay_days, withholding_pct = EXCLUDED.withholding_pct,
       pay_currency = EXCLUDED.pay_currency, dispute = EXCLUDED.dispute, bank_en = EXCLUDED.bank_en, bank_ja = EXCLUDED.bank_ja,
       options = EXCLUDED.options, executed_on = EXCLUDED.executed_on, updated_at = now()`,
    [masterId, input.documentId, t.languageEn, t.languageJa, t.territoryEn, t.territoryJa,
     text(m[F.leeCountryEn]) || null, text(m[F.leeCountry]) || text(m[F.leeCountryJa]) || null,
     t.currency, t.exclusive, t.digital, t.printRatePct, t.digital ? t.digitalRatePct : null, t.mgCopies, t.termYears,
     t.renewYears, t.noticeMonths, t.publishYears, t.firstFeeDays, t.quarterly ? "quarter" : "half", t.payDays, t.withholdingPct,
     t.payCurrency, t.dispute, text(m[F.bankEn]) || null, text(m[F.bankJa]) || null, JSON.stringify(options), effective, actor]);
  return { masterAgreementId: masterId, masterCreated: created, termsSaved: true };
}

async function recordAddendum(
  client: Queryable, input: IntlLicenseRecordInput, docAgreementId: number | null, actor: string
): Promise<IntlLicenseRecordResult> {
  const master = await masterAgreementFor(client, docAgreementId, text(input.manual[F.masterNo]));
  const terms = await termsFor(client, master);
  const ctx: Data = { ...(terms ? { intlTerms: terms } : {}), ...(master ? { masterAgreement: { id: master.id, no: master.agreement_no, executedOn: master.executed_on, effectiveOn: master.effective_on } } : {}) };
  const s = addendumSettings(ctx, input.manual);
  const works = addendumWorks(input.manual, s);
  const addition = isoDay(input.manual[F.issueDate]) ?? input.issuedOn ?? new Date().toISOString().slice(0, 10);
  const termEnd = yearsLater(addition, s.termYears);
  if (input.supersedesId) {
    await client.query("UPDATE intl_license_works SET status = 'void', updated_at = now() WHERE addendum_document_id = $1 AND status = 'active'", [input.supersedesId]);
  }
  for (const w of works) {
    await client.query(
      `INSERT INTO intl_license_works (addendum_document_id, line_no, master_agreement_id, agreement_id, work_id, title, authors,
                                       copyright_notice, language_en, language_ja, currency, print_condition_id, digital_condition_id,
                                       print_price, digital_price, print_rate_pct, digital_rate_pct, mg_copies, first_print_fee,
                                       addition_date, term_end, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20::date, $21::date, $22)
       ON CONFLICT (addendum_document_id, line_no) DO UPDATE SET
         master_agreement_id = EXCLUDED.master_agreement_id, agreement_id = EXCLUDED.agreement_id, work_id = EXCLUDED.work_id,
         title = EXCLUDED.title, authors = EXCLUDED.authors, copyright_notice = EXCLUDED.copyright_notice,
         language_en = EXCLUDED.language_en, language_ja = EXCLUDED.language_ja, currency = EXCLUDED.currency,
         print_condition_id = EXCLUDED.print_condition_id, digital_condition_id = EXCLUDED.digital_condition_id,
         print_price = EXCLUDED.print_price, digital_price = EXCLUDED.digital_price, print_rate_pct = EXCLUDED.print_rate_pct,
         digital_rate_pct = EXCLUDED.digital_rate_pct, mg_copies = EXCLUDED.mg_copies, first_print_fee = EXCLUDED.first_print_fee,
         addition_date = EXCLUDED.addition_date, term_end = EXCLUDED.term_end, status = 'active', updated_at = now()`,
      [input.documentId, w.index + 1, master?.id ?? null, docAgreementId, w.workId, w.title || "(untitled)", w.authors || null,
       w.copyright || null, s.language.en, s.language.ja, s.currency, w.printConditionId, w.digital ? w.digitalConditionId : null,
       w.printPrice, w.digital ? w.digitalPrice : null, w.printRatePct, w.digital ? w.digitalRatePct : null,
       w.mgCopies, w.firstPrintFee, addition, termEnd, actor]);
  }
  // 行を減らして決定し直したときの残り。
  await client.query("DELETE FROM intl_license_works WHERE addendum_document_id = $1 AND line_no > $2", [input.documentId, works.length]);
  return { ...(master ? { masterAgreementId: master.id } : {}), worksSaved: works.length };
}
