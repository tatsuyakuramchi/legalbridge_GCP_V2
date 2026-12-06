/**
 * 利用許諾料計算書のテンプレート変数。
 *
 * V1 の royalty-statement.ts の移植。本文（移行したひな形）が差す名前は
 * V1 のままなので、名前も 0=空文字の約束もそのままにしてある。
 * grossRoyaltyStr・agConsumedThisTimeStr・lineGroups … を作らないと、
 * 計算書は金額の入っていない紙になる。
 *
 * V1 との違いは計算のやり直しをしないこと。単票は V3 の試算（royalty）を、
 * 束ね（rs_bundle_lines）は条件ごとの試算をそのまま印字する。書類と
 * データベースの金額は同じ計算から出さないと合わない。
 * 多明細（rs_receipts）と V1 形式の束ね（rs_bundle）は V3 に相当する仕組みが
 * まだ無いので、V1 と同じく入力から計算する。
 */

import { calculateFee, type FeeResult } from "../royalty/calc.js";
import { computeStatementLine, convertToJpy } from "../royalty/fx.js";

/**
 * 税率（%）。未入力だけ 10% にする。0%（非課税・税込の海外）を 10% にしない。
 * 以前は `Number(x) || 10` で、0 も未入力とみなして 10% の消費税を足していた。
 */
export function taxRateOrDefault(value: unknown): number {
  if (value === null || value === undefined || String(value).trim() === "") return 10;
  const n = Number(value);
  return Number.isFinite(n) ? n : 10;
}
import { taxOf } from "../royalty/rounding.js";
import { modelSummary, statementModelPatch } from "../royalty/statement-model.js";

type Data = Record<string, unknown>;

const fmtYen = (value: unknown) =>
  new Intl.NumberFormat("ja-JP").format(Math.round(Number(value) || 0));

/** 0 は空文字にする。本文の {{#if}} を偽にするための V1 の約束。 */
const nonZeroStr = (value: unknown) => (Number(value) > 0 ? fmtYen(value) : "");

const records = (value: unknown): Data[] =>
  Array.isArray(value)
    ? value.filter((x): x is Data => Boolean(x) && typeof x === "object" && !Array.isArray(x))
    : [];

const pick = (source: Data, ...keys: string[]): unknown => {
  for (const key of keys) {
    const value = source[key];
    if (value !== undefined && value !== null && String(value).trim() !== "") return value;
  }
  return "";
};

const num = (value: unknown, fallback = 0): number => {
  const parsed = Number.parseFloat(String(value ?? "").replace(/[^0-9.-]/g, ""));
  return Number.isFinite(parsed) ? parsed : fallback;
};

// ---------------------------------------------------------------------------
// 単票
// ---------------------------------------------------------------------------

export interface SingleStatementNumbers {
  calcType: "manufacturing" | "sales" | "sublicense";
  /** 製造時は基準価格（税抜）、時限式は報告売上・受領額。 */
  msrp: number;
  quantity: number;
  sampleQuantity: number;
  ratePct: number;
  mgAmount: number;
  agAmount: number;
  agConsumedBefore: number;
  taxRatePct: number;
  grossExTax: number;
  mgTopupThisTime: number;
  mgFloorApplied: boolean;
  agOffsetThisTime: number;
  agRemainingAfter: number;
  agFullyConsumed: boolean;
  actualExTax: number;
  taxAmount: number;
  totalIncTax: number;
}

/** V1 の buildSingleStatementPatch と同じ形・同じ約束で組む。 */
export function singleStatementPatch(n: SingleStatementNumbers): Data {
  const agConsumedAfter = n.agConsumedBefore + n.agOffsetThisTime;
  return {
    statementMode: "single",
    calcType: n.calcType,
    msrpStr: fmtYen(n.msrp),
    quantity: n.quantity ? String(n.quantity) : "",
    // 数量の欄は製造時等だけ。時限式（売上・受領額）で "0" を渡すと本文の
    // {{#if}} が真になり、意味の無い「0個」が出る。
    sampleQuantity: n.calcType === "manufacturing" ? String(n.sampleQuantity) : "",
    billableQuantity: n.calcType === "manufacturing"
      ? String(Math.max(0, n.quantity - n.sampleQuantity)) : "",
    royaltyRatePct: String(n.ratePct || 0),
    taxRate: String(n.taxRatePct),
    grossRoyaltyStr: fmtYen(n.grossExTax),
    mgAmount: nonZeroStr(n.mgAmount),
    mgAmountStr: nonZeroStr(n.mgAmount),
    mgTopupApplied: n.mgFloorApplied,
    mgTopupThisTime: n.mgTopupThisTime,
    mgTopupThisTimeStr: nonZeroStr(n.mgTopupThisTime),
    // MG は floor なので消化の概念が無い。V1 も空で出す。
    mgRemaining: "", mgConsumedBefore: "", mgConsumedThisTime: "", mgConsumedAfter: "",
    mgFullyConsumed: false,
    agAmount: nonZeroStr(n.agAmount),
    agAmountStr: nonZeroStr(n.agAmount),
    // 条件の AG 総額が読めなくても、充当が起きていれば AG の欄は出す。
    agApplied: n.agAmount > 0 || n.agOffsetThisTime > 0 || n.agConsumedBefore > 0,
    agConsumedBefore: nonZeroStr(n.agConsumedBefore),
    agConsumedBeforeStr: nonZeroStr(n.agConsumedBefore),
    agConsumedThisTime: nonZeroStr(n.agOffsetThisTime),
    agConsumedThisTimeStr: nonZeroStr(n.agOffsetThisTime),
    agConsumedAfter: nonZeroStr(agConsumedAfter),
    agConsumedAfterStr: nonZeroStr(agConsumedAfter),
    agRemaining: nonZeroStr(n.agRemainingAfter),
    agRemainingStr: nonZeroStr(n.agRemainingAfter),
    agFullyConsumed: n.agFullyConsumed,
    agProgressPct: n.agAmount > 0
      ? Math.min(100, Math.round((agConsumedAfter / (n.agAmount || 1)) * 100))
      : 0,
    actualRoyalty: n.actualExTax,
    actualRoyaltyStr: fmtYen(n.actualExTax),
    taxAmount: fmtYen(n.taxAmount),
    totalPaymentStr: fmtYen(n.totalIncTax)
  };
}

// ---------------------------------------------------------------------------
// 多明細（サブライセンシーごとの入金行）
// ---------------------------------------------------------------------------

export interface ReceiptRow {
  sublicensee: string;
  receivedOn?: string;
  currency: string;
  amount: number;
  /** pre = 交換前（外貨入金・入金日レートで円換算）／post = 交換後（円転済み）。 */
  fxMode: "pre" | "post";
  fxRate?: number;
  productName?: string;
}

export function receiptJpyBase(row: ReceiptRow): number {
  const amount = Number(row.amount) || 0;
  if (row.fxMode === "pre") {
    return convertToJpy(amount, row.currency || "JPY", Number(row.fxRate) || 0);
  }
  return Math.round(amount);
}

export function receiptConversionLabel(row: ReceiptRow): string {
  const currency = String(row.currency || "JPY").toUpperCase();
  if (row.fxMode === "pre") {
    if (currency === "JPY") return "JPY 入金（レート不要）";
    return `交換前 → 入金日レート ${row.fxRate ?? "未入力"}`;
  }
  return row.fxRate ? `交換後（円転済み）・適用レート ${row.fxRate}` : "交換後（円転済み）";
}

export function receiptAmountLabel(row: ReceiptRow): string {
  const currency = String(row.currency || "JPY").toUpperCase();
  const amount = Number(row.amount) || 0;
  if (row.fxMode === "pre" && currency !== "JPY") {
    return `${currency} ${new Intl.NumberFormat("en-US").format(amount)}`;
  }
  return `¥${fmtYen(amount)}`;
}

export interface MultiStatementInput {
  receipts: ReceiptRow[];
  ratePct: number;
  taxRatePct?: number;
  contractTitle?: string;
  contractNumber?: string;
  methodLabel?: string;
}

export function multiStatementPatch(input: MultiStatementInput): Data {
  const taxRate = taxRateOrDefault(input.taxRatePct);
  const ratePct = Number(input.ratePct) || 0;
  const lines = input.receipts.map((row) => {
    // 換算は行ごと。pre は fx の convertToJpy（round）、支払は ceil。
    const line = row.fxMode === "pre"
      ? computeStatementLine({
          method: "revenue", salesInput: Number(row.amount) || 0,
          intakeCurrency: row.currency || "JPY", fxRate: Number(row.fxRate) || 0, ratePct
        })
      : computeStatementLine({
          method: "revenue", salesInput: receiptJpyBase(row), intakeCurrency: "JPY", ratePct
        });
    return {
      productName: row.productName?.trim() || row.sublicensee,
      salesJpy: line.salesJpy,
      salesJpyStr: fmtYen(line.salesJpy),
      ratePctResolved: String(ratePct),
      paymentJpy: line.paymentJpy,
      paymentJpyStr: fmtYen(line.paymentJpy),
      basisNote: receiptConversionLabel(row)
    };
  });
  const totalSalesJpy = lines.reduce((sum, l) => sum + l.salesJpy, 0);
  const totalPaymentJpy = lines.reduce((sum, l) => sum + l.paymentJpy, 0);
  const tax = taxOf(totalPaymentJpy, taxRate);
  return {
    statementMode: "multi",
    lineGroups: [{
      contractTitle: input.contractTitle ?? "",
      contractNumber: input.contractNumber ?? "",
      methodLabel: input.methodLabel ?? "サブライセンス受領ベース",
      lines,
      subtotalSales: totalSalesJpy,
      subtotalSalesStr: fmtYen(totalSalesJpy),
      subtotalPayment: totalPaymentJpy,
      subtotalPaymentStr: fmtYen(totalPaymentJpy)
    }],
    receiptRows: input.receipts.map((row) => ({
      sublicensee: row.sublicensee,
      receivedOn: row.receivedOn ?? "",
      amountStr: receiptAmountLabel(row),
      conversionStr: receiptConversionLabel(row),
      jpyBaseStr: fmtYen(receiptJpyBase(row))
    })),
    taxRate: String(taxRate),
    linesTotalSalesJpy: totalSalesJpy,
    linesTotalSalesStr: fmtYen(totalSalesJpy),
    linesTotalPaymentJpy: totalPaymentJpy,
    linesTotalPaymentStr: fmtYen(totalPaymentJpy),
    linesTaxStr: fmtYen(tax),
    linesTotalIncTaxStr: fmtYen(totalPaymentJpy + tax)
  };
}

// ---------------------------------------------------------------------------
// 束ね（複数の条件を1枚に）
// ---------------------------------------------------------------------------

export interface BundleEntry {
  conditionId: number | null;
  contractTitle: string;
  contractNumber: string;
  conditionName: string;
  /** period=時限式（売上／受領額）・event=製造時等（数量×基準価格）。 */
  calcType: "period" | "event";
  basisKind: "sales" | "sublicense";
  msrp: number;
  quantity: number;
  sampleQuantity: number;
  ratePct: number;
  mgAmount: number;
  agAmount: number;
  agConsumedBefore: number;
  periodFrom: string;
  periodTo: string;
}

export function bundleEntriesFrom(source: Data): BundleEntry[] {
  return records(source.rs_bundle).map((row) => ({
    conditionId: Math.trunc(num(pick(row, "conditionId", "conditionLineId"))) || null,
    contractTitle: String(row.contractTitle ?? ""),
    contractNumber: String(row.contractNumber ?? ""),
    conditionName: String(row.conditionName ?? ""),
    calcType: String(row.calcType) === "event" ? "event" : "period",
    basisKind: String(row.basisKind) === "sublicense" ? "sublicense" : "sales",
    msrp: num(row.msrp),
    quantity: num(row.quantity),
    sampleQuantity: num(row.sampleQuantity),
    ratePct: num(row.ratePct),
    mgAmount: num(row.mgAmount),
    agAmount: num(row.agAmount),
    agConsumedBefore: num(row.agConsumedBefore),
    periodFrom: String(row.periodFrom ?? ""),
    periodTo: String(row.periodTo ?? "")
  }));
}

/** 束ねの1件が計算できる状態か（基準額が入っている）。 */
export const bundleEntryActive = (entry: BundleEntry): boolean => entry.msrp > 0;

function feeFor(entry: BundleEntry, taxRatePct: number): FeeResult {
  const quantity = entry.quantity;
  return calculateFee(
    entry.calcType === "event"
      ? { type: "performance", base_price: entry.msrp, rate_pct: entry.ratePct, quantity }
      : { type: "revenue", base_amount: entry.msrp, rate_pct: entry.ratePct },
    {
      sample_quantity: entry.calcType === "event" ? entry.sampleQuantity : 0,
      mg_amount: entry.mgAmount,
      ag_amount: entry.agAmount,
      ag_consumed_before: entry.agConsumedBefore
    },
    taxRatePct
  );
}

export function bundleStatementPatch(
  input: { entries: BundleEntry[]; taxRatePct?: number }
): Data {
  const taxRate = taxRateOrDefault(input.taxRatePct);
  const computed = input.entries.filter(bundleEntryActive).map((entry) => {
    const fee = feeFor(entry, taxRate);
    const salesJpy = entry.calcType === "event"
      ? Math.max(0, entry.quantity - entry.sampleQuantity) * entry.msrp
      : entry.msrp;
    return { entry, fee, salesJpy };
  });
  const lineGroups = computed.map(({ entry, fee, salesJpy }) => {
    const notes: string[] = [];
    if (entry.calcType === "period" && (entry.periodFrom || entry.periodTo)) {
      notes.push(`算定期間 ${entry.periodFrom || "—"}〜${entry.periodTo || "—"}`);
    }
    if (entry.calcType === "event") {
      notes.push(`${Math.max(0, entry.quantity - entry.sampleQuantity)}個 × 基準価格`);
    }
    if (fee.mg_floor_applied) notes.push(`MG適用 +${fmtYen(fee.mg_topup_this_time)}`);
    if ((fee.fee_credit_offset_this_time ?? 0) > 0) notes.push(`制作報酬充当 −${fmtYen(fee.fee_credit_offset_this_time ?? 0)}`);
    if (fee.ag_offset_this_time > 0) notes.push(`AG充当 −${fmtYen(fee.ag_offset_this_time)}`);
    return {
      contractTitle: entry.contractTitle,
      contractNumber: entry.contractNumber,
      methodLabel: entry.calcType === "event" ? "製造数量ベース"
        : entry.basisKind === "sublicense" ? "サブライセンス受領ベース" : "売上報告ベース",
      conditionId: entry.conditionId ?? "",
      lines: [{
        productName: entry.conditionName || entry.contractTitle || entry.contractNumber,
        salesJpy,
        salesJpyStr: fmtYen(salesJpy),
        ratePctResolved: String(entry.ratePct),
        paymentJpy: fee.actual_ex_tax,
        paymentJpyStr: fmtYen(fee.actual_ex_tax),
        basisNote: notes.join("・")
      }],
      subtotalSales: salesJpy,
      subtotalSalesStr: fmtYen(salesJpy),
      subtotalPayment: fee.actual_ex_tax,
      subtotalPaymentStr: fmtYen(fee.actual_ex_tax)
    };
  });
  const totalSalesJpy = computed.reduce((sum, e) => sum + e.salesJpy, 0);
  const totalPaymentJpy = computed.reduce((sum, e) => sum + e.fee.actual_ex_tax, 0);
  const tax = taxOf(totalPaymentJpy, taxRate);
  return {
    // 本文は多明細と同じ形で描く。保存側の statementMode は bundle のまま。
    statementMode: "multi",
    lineGroups,
    taxRate: String(taxRate),
    linesTotalSalesJpy: totalSalesJpy,
    linesTotalSalesStr: fmtYen(totalSalesJpy),
    linesTotalPaymentJpy: totalPaymentJpy,
    linesTotalPaymentStr: fmtYen(totalPaymentJpy),
    linesTaxStr: fmtYen(tax),
    linesTotalIncTaxStr: fmtYen(totalPaymentJpy + tax)
  };
}

// ---------------------------------------------------------------------------
// 束ね（V3・計算済みの行を印字する）
// ---------------------------------------------------------------------------

/**
 * 束ねの1行。V1 の rs_bundle は入力値を持ち、印字のたびに計算し直していた。
 * V3 は条件ごとに試算した結果（＝データベースに入る金額）をそのまま印字する。
 * 同じ計算から出さないと、書類の金額と計算書の金額が合わない。
 */
/** 出版の一括払いの回（248）の行の方式名。行が一括の回かどうかもこれで見分ける。 */
export const LUMP_METHOD_LABEL = "一括（定額）";
/**
 * 一括（定額）の行か。台帳で実績にした一括の回（248）と、出版（紙・電子）で計算方式が「定額」の条件の行。
 * 出版の定額は一括払い（244 の「一括」は計算方式を定額にする）。焼き付け済みの行（計算「定額」）も一括として読む。
 */
export const isLumpLine = (l: { methodLabel?: string | null; media?: string | null }): boolean =>
  l.methodLabel === LUMP_METHOD_LABEL || ((l.media === "紙" || l.media === "電子") && l.methodLabel === "定額");

export interface BundleLine {
  conditionId: number | null;
  /** どの実績から出た行か。フォームで直した見出しを突き合わせるのに使う。 */
  eventId?: number | null;
  contractTitle: string;
  contractNumber: string;
  conditionName: string;
  methodLabel: string;
  /** 根拠額（税抜）。売上報告ならその額、数量ベースなら 数量×基準価格。 */
  salesJpy: number;
  ratePct: number;
  /** 実額（税抜）。MG の上乗せ・AG の充当を反映済み。 */
  paymentJpy: number;
  basisNote: string;
  /** 払ってきた相手（許諾＝アウトの取引先）。紙の「入金企業」に出す。 */
  payerName?: string | null;
  /** 相手から入ってきた通貨（アウト条件の通貨）。紙の「入金通貨」に出す。 */
  intakeCurrency?: string | null;
  /** その報告の言語。経理提出用の支払内容（入金企業・言語）に出す。紙には出さない。 */
  languageLabel?: string | null;
  /** その実績の発生日。経理提出用の「納品日」になる。 */
  occurredOn?: string | null;
  /**
   * 有償の個数（見本を引いたあと）。経理提出用の「数量」になる。
   *
   * 個数建ての行だけが持つ。受領額 × 料率の行は個数を持たないので、
   * 経理の側で 1 を置く（単価 × 数量 = 金額 を崩さないため）。
   */
  quantity?: number | null;
  /** 行の利用形態（取引モデル）。計算書の出し分け（statement-model.ts）に使う。紙には出さない。 */
  usageType?: string | null;
  /**
   * 出版の計算書（royalty_statement_pub）の要約と別紙に使う値。出版の実績の行だけが持つ。
   *   workTitle … 作品名（要約と別紙で作品ごとに束ねる）
   *   media     … 「紙」か「電子」
   *   unitPrice … 配信価格（電子）／定価（紙）。主単位
   *   store     … 書店（電子の取込の備考から）
   *   period    … 販売月（「2026年3月分」）。紙は刷了・刊行の月
   */
  workTitle?: string | null;
  /** 基本契約の番号（出版の計算書の見出し）。条件書の番号は contractNumber。 */
  masterNumber?: string | null;
  media?: string | null;
  unitPrice?: number | null;
  store?: string | null;
  period?: string | null;
  /**
   * 計算書の対象期間（締めの回の期間。「2025年7月〜2026年6月」）。まとめて締めるなど回から出したときだけ持つ。
   * 出版の計算書の対象期間はこれを出す（無ければ載った実績の月の範囲）。period は行ごとの販売月のまま。
   */
  statementPeriod?: string | null;
  /**
   * 共著の取り分（A-068）。受取人宛ての計算書の行だけが持つ（20 = 20%）。paymentJpy は
   * 報告売上 × 料率 にこれを掛けた額。紙の料率の欄に「15%×20%」と出し、備考に説明を足す。
   */
  sharePct?: number | null;
  /** 受取人の名前（取り分の説明に出す）。 */
  payeeName?: string | null;
  /** 版元（出版の計算書の作品欄・別紙に出す）。どの版元の本・電子書籍の分か。 */
  publisher?: string | null;
  /**
   * 受取人（許諾者）が預かって分配する分（221 許諾者経由）。「合同会社ハーベストバレー 6.25%」。
   * sharePct にはこの分も入っている。備考に「うち … は許諾者から分配」と出す。
   */
  viaNote?: string | null;
}

export function bundleLinesFrom(source: Data): BundleLine[] {
  return records(source.rs_bundle_lines).map((row) => ({
    conditionId: Math.trunc(num(row.conditionId)) || null,
    eventId: Math.trunc(num(row.eventId)) || null,
    contractTitle: String(row.contractTitle ?? ""),
    contractNumber: String(row.contractNumber ?? ""),
    conditionName: String(row.conditionName ?? ""),
    methodLabel: String(row.methodLabel ?? ""),
    salesJpy: num(row.salesJpy),
    ratePct: num(row.ratePct),
    sharePct: row.sharePct === undefined || row.sharePct === null || row.sharePct === "" ? null : num(row.sharePct),
    payeeName: row.payeeName === undefined || row.payeeName === null ? null : String(row.payeeName),
    viaNote: row.viaNote === undefined || row.viaNote === null || row.viaNote === "" ? null : String(row.viaNote),
    publisher: row.publisher === undefined || row.publisher === null || row.publisher === "" ? null : String(row.publisher),
    paymentJpy: num(row.paymentJpy),
    basisNote: String(row.basisNote ?? ""),
    payerName: String(row.payerName ?? ""),
    intakeCurrency: String(row.intakeCurrency ?? ""),
    languageLabel: String(row.languageLabel ?? ""),
    occurredOn: String(row.occurredOn ?? ""),
    quantity: num(row.quantity) || null,
    usageType: String(row.usageType ?? "") || null,
    workTitle: String(row.workTitle ?? "") || null,
    masterNumber: String(row.masterNumber ?? "") || null,
    media: String(row.media ?? "") || null,
    unitPrice: row.unitPrice === null || row.unitPrice === undefined || row.unitPrice === "" ? null : num(row.unitPrice),
    store: String(row.store ?? "") || null,
    period: String(row.period ?? "") || null,
    statementPeriod: String(row.statementPeriod ?? "") || null
  }));
}

/**
 * 但し書きの頭に出す名目（240。純粋関数）。名目の無い実績は空（これまでどおり「対象期間 …」）。
 *   ロイヤリティ … 「ロイヤリティ（2026年7〜9月分）」（期間が無ければ「ロイヤリティ」）
 *   アドバンス   … 期間名そのまま（「初回アドバンス」）。「アドバンス」を含まない名前なら「アドバンス（名前）」
 */
export function feeHeadOf(feeKind: string | null | undefined, period: string | null | undefined): string {
  const p = String(period ?? "").trim();
  if (feeKind === "royalty") return p ? `ロイヤリティ（${p.replace(/分$/, "")}分）` : "ロイヤリティ";
  if (feeKind === "advance") return !p ? "アドバンス" : p.includes("アドバンス") ? p : `アドバンス（${p}）`;
  return "";
}

/**
 * 利用形態の付いた実績を、本文の行にする。
 *
 * 紙に出るのは「何を・どう使って・いくらの基礎に・何%を掛けたか」。
 * 製品名は作品名、方式は利用形態、許諾地域などは従前に決めたアウト条件の
 * 内容をそのまま添える（相手はそれを見て自分の契約だと分かる）。
 *
 * 行の額は計算済み。ここでは組み替えるだけで計算し直さない。
 */
export function usageBundleLines(
  events: Array<{
    eventId?: number | null;
    productName?: string | null; methodLabel?: string | null; basisNote?: string | null;
    outConditionNo?: string | null; outAgreementNo?: string | null; outConditionName?: string | null;
    outPartyName?: string | null; outScopes?: string | null;
    outCurrency?: string | null; outLanguages?: string | null;
    basis: number; ratePct?: number | null; amount?: number | null;
    period?: string | null; occurredOn?: string | null;
    quantity?: number | null; sampleQuantity?: number | null;
    usageType?: string | null;
    feeKind?: string | null;
  }>
): BundleLine[] {
  return events.map((e) => ({
    conditionId: null,
    eventId: e.eventId ?? null,
    contractTitle: outContractTitle(e),
    // 合意があれば合意番号。無ければ従来どおり条件番号。
    contractNumber: e.outAgreementNo ?? e.outConditionNo ?? "",
    conditionName: e.productName ?? "",
    methodLabel: usageMethodLabel(e),
    salesJpy: e.basis,
    ratePct: Number(e.ratePct ?? 0),
    paymentJpy: Number(e.amount ?? 0),
    basisNote: [feeHeadOf(e.feeKind, e.period), e.basisNote, e.outScopes, !feeHeadOf(e.feeKind, e.period) && e.period ? `対象期間 ${e.period}` : ""]
      .map((x) => String(x ?? "").trim()).filter(Boolean).join("・"),
    payerName: e.outPartyName ?? "",
    intakeCurrency: e.outCurrency ?? "",
    languageLabel: e.outLanguages ?? "",
    occurredOn: e.occurredOn ?? "",
    // 見本は作者に払わない分なので引く。紙の但し書きと同じ数にする。
    quantity: Number(e.quantity ?? 0) > 0
      ? Math.max(0, Number(e.quantity ?? 0) - Number(e.sampleQuantity ?? 0)) : null,
    usageType: e.usageType ?? null
  }));
}

/**
 * 紙の「対象契約」。誰に許諾した分かが読めないと意味が無い。
 * 取引先名と条件名を並べる。自社製造・自社販売は相手がいないので空。
 */
export function outContractTitle(
  e: { outPartyName?: string | null; outConditionName?: string | null }
): string {
  return [e.outPartyName, e.outConditionName]
    .map((x) => String(x ?? "").trim()).filter(Boolean).join("　");
}

/**
 * 方式名。条件名が既に利用形態を言っているなら、そこは繰り返さない。
 *
 * アウト条件に「自社製造・他社販売」と名前を付けている運用があり、
 * そのまま出すと見出しに同じ語が2回並ぶ。残すのは括弧の中（前金・受領価格 ×
 * 製造個数）で、そこが行ごとに違う情報。
 */
export function usageMethodLabel(
  e: { methodLabel?: string | null; outConditionName?: string | null }
): string {
  const label = String(e.methodLabel ?? "").trim();
  const name = String(e.outConditionName ?? "").trim();
  if (!name || !label.startsWith(name)) return label;
  const rest = label.slice(name.length).replace(/^[（(]|[）)]$/g, "").trim();
  return rest || label;
}

/**
 * 人が文書作成フォームで直した見出しを、計算済みの行に重ねる。
 *
 * 直せるのは紙の文字（製品名・対象契約・契約番号）だけ。金額と料率は計算から
 * 出すので触らせない。行の突き合わせは実績の id でする（並べ替えても崩れない）。
 */
export function applyLineLabels(lines: BundleLine[], source: Data): BundleLine[] {
  const edits = new Map<number, Data>();
  for (const row of records(source.rs_line_labels)) {
    const id = Math.trunc(num(row.eventId));
    if (id) edits.set(id, row);
  }
  if (!edits.size) return lines;
  return lines.map((line) => {
    const edit = line.eventId ? edits.get(line.eventId) : undefined;
    if (!edit) return line;
    const text = (value: unknown, fallback: string) => {
      const typed = String(value ?? "").trim();
      return typed || fallback;
    };
    return {
      ...line,
      conditionName: text(edit.productName, line.conditionName),
      contractTitle: text(edit.contractTitle, line.contractTitle),
      contractNumber: text(edit.contractNumber, line.contractNumber)
    };
  });
}

/** 方式名から入金区分（前金・後金）を外す。「自社製造・他社販売（前金・受領価格）」→「自社製造・他社販売（受領価格）」 */
export function withoutStage(label: string): string {
  return String(label ?? "").replace(/（(前金|後金)・/, "（").replace(/（(前金|後金)）/, "");
}
const stageOrder = (label: string) => /（前金/.test(label) ? 0 : /（後金/.test(label) ? 1 : 2;

/**
 * 計算済みの行から束ねの本文変数を組む。描画は多明細（lineGroups）と同じ形。
 * 消費税は行ごとの税区分が違いうるので、合計を渡せるようにしてある。
 * 渡されなければ従来どおり合計に税率を掛ける。
 */
export function bundleLinesPatch(
  input: { lines: BundleLine[]; taxRatePct?: number; taxTotal?: number | null }
): Data {
  const taxRate = taxRateOrDefault(input.taxRatePct);
  // 同じ契約・同じ製品（許諾先 × 言語）の行は 1 つの組にまとめ、小計を合算する。
  // 前金と後金は同じ製造回の 1 つの取引なので、別々の小計にすると意味を成さない。
  // 方式名の「前金・」「後金・」は組の見出しから外し、行の但し書き（前金／後金…）で分ける。
  const groups: Array<{ key: string; first: BundleLine; lines: BundleLine[] }> = [];
  for (const line of input.lines) {
    const key = [line.contractTitle, line.contractNumber, line.conditionName, withoutStage(line.methodLabel)].join("\u0001");
    const hit = groups.find((g) => g.key === key);
    if (hit) hit.lines.push(line); else groups.push({ key, first: line, lines: [line] });
  }
  const lineGroups = groups.map(({ first, lines }) => {
    // 前金 → 後金 → 区分なし の順に並べる。
    const sorted = [...lines].sort((a, b) => stageOrder(a.methodLabel) - stageOrder(b.methodLabel));
    const sales = sorted.reduce((sum, l) => sum + l.salesJpy, 0);
    const payment = sorted.reduce((sum, l) => sum + l.paymentJpy, 0);
    const product = first.conditionName || first.contractTitle || first.contractNumber;
    return {
      contractTitle: first.contractTitle,
      contractNumber: first.contractNumber,
      methodLabel: sorted.length > 1 ? withoutStage(first.methodLabel) : first.methodLabel,
      conditionId: first.conditionId ?? "",
      // 経理提出用の支払内容（小計 1 つ＝1 行）。紙には出さない。
      payerName: first.payerName ?? "",
      languageLabel: first.languageLabel ?? "",
      lines: sorted.map((line, i) => ({
        // 2 行目からは製品名を繰り返さない（同じ製品の前金・後金）。
        productName: i === 0 ? product : "同上",
        salesJpy: line.salesJpy,
        salesJpyStr: fmtYen(line.salesJpy),
        ratePctResolved: String(line.ratePct),
        paymentJpy: line.paymentJpy,
        paymentJpyStr: fmtYen(line.paymentJpy),
        basisNote: line.basisNote,
        // 経理提出用の「納品日」「数量」。紙には出さないが、焼き付けた値から
        // 経理が拾う。
        occurredOn: line.occurredOn ?? "",
        quantity: line.quantity ?? ""
      })),
      subtotalSales: sales,
      subtotalSalesStr: fmtYen(sales),
      subtotalPayment: payment,
      subtotalPaymentStr: fmtYen(payment)
    };
  });
  const totalSalesJpy = input.lines.reduce((sum, l) => sum + l.salesJpy, 0);
  const totalPaymentJpy = input.lines.reduce((sum, l) => sum + l.paymentJpy, 0);
  const tax = input.taxTotal === null || input.taxTotal === undefined
    ? taxOf(totalPaymentJpy, taxRate)
    : Math.round(input.taxTotal);
  return {
    statementMode: "multi",
    lineGroups,
    taxRate: String(taxRate),
    linesTotalSalesJpy: totalSalesJpy,
    linesTotalSalesStr: fmtYen(totalSalesJpy),
    linesTotalPaymentJpy: totalPaymentJpy,
    linesTotalPaymentStr: fmtYen(totalPaymentJpy),
    linesTaxStr: fmtYen(tax),
    linesTotalIncTaxStr: fmtYen(totalPaymentJpy + tax)
  };
}

// ---------------------------------------------------------------------------
// 版（第●版）
// ---------------------------------------------------------------------------

/**
 * 製品名の横に版を付ける（「トーネードスプラッシュ　第02版」）。
 *
 * 計算書のフォームには「版」（IV. 製造内容）があるが、ひな形の本文はどの版もそれを
 * 印字していなかった（出版利用許諾条件書だけが作品名の下に版を出す）。本文には触らず、
 * 製品名の値に付けて出す。版は計算書に 1 つなので、明細のどの行にも同じ版が付く。
 * 「同上」（2 行目以降）と、もう版が入っている製品名には付けない。
 */
export function withEdition(name: unknown, edition: unknown): string {
  const n = String(name ?? "");
  const e = String(edition ?? "").trim();
  if (!e || !n.trim() || n === "同上" || n.includes(e)) return n;
  return `${n}　${e}`;
}

/** 本文の変数に版を付ける：明細の行（lineGroups[].lines[].productName）と単票の製品名。 */
export function editionPatch(values: Data, edition: unknown): Data {
  const e = String(edition ?? "").trim();
  if (!e) return {};
  const out: Data = {};
  if (Array.isArray(values.lineGroups)) {
    out.lineGroups = (values.lineGroups as Data[]).map((g) => ({
      ...g,
      lines: Array.isArray(g.lines)
        ? (g.lines as Data[]).map((l) => ({ ...l, productName: withEdition(l.productName, e) }))
        : g.lines
    }));
  }
  if (typeof values.productName === "string" && values.productName.trim()) {
    out.productName = withEdition(values.productName, e);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

/**
 * 受領情報（サブライセンス入金）の見出し。
 *
 * 紙には1組しか書けない。だから「行ごとに違いうるもの」を出すときは、
 * 全部の行で同じときだけ出し、混ざっていれば空にする。1社ぶんだけを
 * 選んで出すと、載っていない相手の入金を、載っている相手のものとして
 * 読ませることになる。混ざったときは明細の「対象契約」が行ごとに出す。
 */
/** 入金企業の要約。1 社ならその名前、複数なら「最初の社 ほか N 社」（明細の並び順で最初の社）。 */
export function payerSummary(names: Array<string | null | undefined>): string {
  const found = [...new Set(names.map((v) => String(v ?? "").trim()).filter(Boolean))];
  if (found.length <= 1) return found[0] ?? "";
  return `${found[0]} ほか${found.length - 1}社`;
}

function receiptHeader(context: Data, lines: BundleLine[], manual: Data = {}): Data {
  // 「取引モデル概要」を人が書いていればそれ（文書作成の画面の計算書の枠。rs_model_summary）。
  const typedSummary = String(manual.rs_model_summary ?? "").trim();
  const same = (values: Array<string | null | undefined>) => {
    const found = [...new Set(values.map((v) => String(v ?? "").trim()).filter(Boolean))];
    return found.length === 1 ? found[0] : "";
  };
  const condition = (context.condition ?? {}) as Data;
  const counterparty = (condition.counterparty ?? {}) as Data;
  return {
    // 入金企業は「払ってきた相手」＝許諾（アウト）の取引先。
    // payerCompany は自社名の別名として登録されていて、当社の名前が出ていた。
    // 計算書のときだけ、ここで上書きする（他のひな形の自社名は動かさない）。
    // 複数社をまとめた計算書は「最初の社 ほか N 社」（明細の行に各社名が出る）。
    //
    // 利用形態の付いた行は「■ 取引モデル」の「取引モデル概要」として、
    // 取引モデルごとの書き方（アークライト版／◯◯再許諾分／◯◯版）で出す（statement-model.ts）。
    payerCompany: typedSummary || (lines.some((l) => l.usageType)
      ? modelSummary(lines, (context.company as Data | undefined)?.name)
      : payerSummary(lines.map((l) => l.payerName))),
    // デザイナー／権利者は作者。＝取得（イン）条件の取引先。
    designerName: String(counterparty.name ?? ""),
    // 入金通貨はアウト条件の通貨。契約が何建てかは、その契約が持っている。
    intakeCurrency: same(lines.map((l) => l.intakeCurrency)),
    // カテゴリーの欄は使わない（本文からも消す。infra/v3/107）。
    royaltyCategory: ""
  };
}

export function statementModeOf(source: Data): "single" | "multi" | "bundle" {
  const mode = String(source.statementMode ?? "");
  return mode === "multi" || mode === "bundle" ? mode : "single";
}

/** 単票の数値を V3 の試算（context.royalty）と条件から組む。 */
export function singleNumbersFrom(context: Data, taxRatePct: number): SingleStatementNumbers | null {
  const royalty = context.royalty as Data | null | undefined;
  if (!royalty) return null;
  const condition = (context.condition ?? {}) as Data;
  const pricing = String(condition.pricingModel ?? "");
  // 数量を報告しているものは製造時等（数量×基準価格）。
  const quantity = num(royalty.quantity);
  const calcType: SingleStatementNumbers["calcType"] =
    pricing === "per_unit" || quantity > 0
      ? "manufacturing"
      : String(condition.kind) === "license" && String(condition.direction) === "in"
        ? "sublicense" : "sales";
  return {
    calcType,
    msrp: num(royalty.salesInput) || num(condition.unitAmount),
    quantity,
    sampleQuantity: num(royalty.sampleQuantity),
    ratePct: num(condition.ratePct),
    mgAmount: num(condition.mgAmount),
    agAmount: num(condition.agAmount),
    agConsumedBefore: num(royalty.agConsumedBefore),
    taxRatePct,
    grossExTax: num(royalty.grossExTax),
    mgTopupThisTime: num(royalty.mgTopup),
    mgFloorApplied: num(royalty.mgTopup) > 0,
    agOffsetThisTime: num(royalty.agOffset),
    agRemainingAfter: num(royalty.agRemaining),
    agFullyConsumed: num(royalty.agRemaining) <= 0 && num(condition.agAmount) > 0,
    actualExTax: num(royalty.netExTax),
    taxAmount: num(royalty.taxAmount),
    totalIncTax: num(royalty.totalIncTax)
  };
}

/**
 * 前金・後金の説明を計算書の備考にする。報告の備考（前金・後金を選んだ報告に
 * 人が書いた説明）を入金区分ごとにまとめ、重複を落として並べる。
 *
 * 一時期、まとめて入れた報告の備考に「依頼文 1：英語 / Asmodee」という控えを
 * 残していた。相手に見せるものではないので備考には出さない。
 */
export function stageNotesOf(events: Array<{ paymentStage?: string | null; note?: string | null }>): string {
  const out: string[] = [];
  for (const [stage, label] of [["advance", "前金"], ["balance", "後金"]] as const) {
    // 「入金 PAY-… から」は入金から起こした報告の控え（royalty/receipts.ts の既定の備考）。相手に見せるものではない。
    const notes = [...new Set(events.filter((e) => e.paymentStage === stage)
      .map((e) => String(e.note ?? "").trim())
      .filter((n) => n && !/^依頼文\s*\d+[：:]/.test(n) && !/^入金\s+\S+\s+から$/.test(n)))];
    for (const n of notes) out.push(n.startsWith(label) ? n : `${label}：${n}`);
  }
  return out.join("\n");
}

// ---------------------------------------------------------------------------
// 出版専用の計算書（royalty_statement_pub）
//
// 本文は作品ごとの要約 1 行（集計期間・数量・報告売上・料率・許諾料・別紙の行数）で 1 ページに
// 閉じ、販売月・書店（紙は刷了・刊行の月）ごとの明細は別紙1 に出す。明細を先に並べると、
// 作品の多い著者では合計と支払の欄が何ページも後ろになる。金額は焼き付けた行のまま
// （Excel の行＝販売月・報告月・書店ごとに切り捨て。事業部の Excel と 1 円まで合う）。
// ---------------------------------------------------------------------------

/** 「2026年3月分」→ 202603。並べ替えと期間の端に使う。読めなければ発生日の年月。 */
/**
 * 行の期間（年×100＋月の初めと終わり）。「2025年4月分」は 1 か月、「2027年1〜3月」「2025年11月〜2026年1月」は幅で読む
 * （予定明細の四半期・半期の見出し）。期間の文字で読めなければ発生日の月。
 */
export function monthSpanOf(line: Pick<BundleLine, "period" | "occurredOn">): [number, number] {
  const text = String(line.period ?? "").normalize("NFKC");
  const r = text.match(/(\d{4})年(\d{1,2})月?分?\s*[〜~～\-–—]\s*(?:(\d{4})年)?(\d{1,2})月/);
  if (r) {
    const from = Number(r[1]) * 100 + Number(r[2]);
    const to = Number(r[3] ?? r[1]) * 100 + Number(r[4]);
    if (to >= from) return [from, to];
  }
  const m = text.match(/(\d{4})年(\d{1,2})月/);
  if (m) { const k = Number(m[1]) * 100 + Number(m[2]); return [k, k]; }
  const d = String(line.occurredOn ?? "").match(/^(\d{4})-(\d{2})/);
  const k = d ? Number(d[1]) * 100 + Number(d[2]) : 0;
  return [k, k];
}
const monthKey = (line: BundleLine): number => monthSpanOf(line)[0];
const monthLabelOf = (key: number) => key ? `${Math.floor(key / 100)}年${key % 100}月分` : "";
function spanLabel(keys: number[]): string {
  const ks = keys.filter(Boolean).sort((a, b) => a - b);
  if (!ks.length) return "";
  const from = monthLabelOf(ks[0]), to = monthLabelOf(ks[ks.length - 1]);
  return from === to ? from : `${from}〜${to}`;
}
// 取り分は百万分率で持つので、第4位まで出せば切れない（53.125%・6.25%）。
const pctText = (value: number) => `${Math.round(value * 10000) / 10000}%`;
/** 料率の欄。共著の取り分を掛けた行は「15%×20%」（報告売上 × 料率 × 取り分 ＝ 許諾料）。 */
const rateText = (l: BundleLine) => {
  // 単価 × 部数の条件は料率を掛けない（0% とは出さない）。
  const rate = l.ratePct ? pctText(l.ratePct) : "—";
  return l.sharePct ? `${rate}×${pctText(l.sharePct)}` : rate;
};

/**
 * 共著の取り分の説明（備考の先頭に足す）。取り分を掛けた行が無ければ空。
 * 「※ 許諾料は、報告売上 × 料率 に共著の取り分（脇屋 彰太 様 20%）を掛けた額です。」
 */
export function shareNoteOf(lines: BundleLine[]): string {
  const shared = lines.filter((l) => l.sharePct);
  if (!shared.length && !lines.some((l) => l.viaNote)) return "";
  const pcts = [...new Set(shared.map((l) => pctText(Number(l.sharePct))))];
  const who = [...new Set(shared.map((l) => String(l.payeeName ?? "").trim()).filter(Boolean))];
  const label = `${who.length === 1 ? `${who[0]} 様 ` : ""}${pcts.join("・")}`;
  const vias = [...new Set(lines.map((l) => String(l.viaNote ?? "").trim()).filter(Boolean))];
  const head = shared.length
    ? `※ 許諾料は、報告売上 × 料率 に共著の取り分（${label}）を掛けた額です（料率の欄の「×${pcts.join("・×")}」が取り分）。`
    : "";
  // 許諾者経由（221）：許諾者が預かって分配する分を含むことを書く。
  const via = vias.length ? `※ 許諾料には、許諾者から分配いただく分（許諾料全体のうち ${vias.join("／")}）を含みます。` : "";
  return [head, via].filter(Boolean).join("\n");
}

/**
 * 対象期間の見出し。回の期間（statementPeriod）が全部の行で 1 つに揃っていればそれ、揃わなければ
 * 載った実績の月の範囲。実績の月の範囲は、売上の無い月が端にあると回ごと・作品ごとにずれる。
 */
function periodOfLines(lines: BundleLine[]): string {
  const rounds = new Set(lines.map((l) => l.statementPeriod ?? ""));
  const [only] = [...rounds];
  return rounds.size === 1 && only ? only : spanLabel(lines.flatMap(monthSpanOf));
}

export function publishingStatementPatch(
  lines: BundleLine[], totals: { tax: number; withholding: number; netTransfer: number | null; netExTax?: number | null },
  /** 計算書 1 枚の対象期間（まとめて締めるの回の期間）。無ければ行から導く。 */
  periodLabel?: string | null
): Data {
  const pub = lines.filter((l) => l.media === "紙" || l.media === "電子");
  if (!pub.length) return {};

  // 作品 × 媒体で束ねる（同じ作品の紙と電子は料率も計算も違うので別の行）。
  const groups: Array<{ key: string; title: string; media: string; lines: BundleLine[] }> = [];
  for (const line of pub) {
    const title = line.workTitle || line.conditionName || "（作品名なし）";
    const key = `${title}\u0001${line.media}`;
    const hit = groups.find((g) => g.key === key);
    if (hit) hit.lines.push(line); else groups.push({ key, title, media: String(line.media), lines: [line] });
  }
  groups.sort((a, b) => a.title.localeCompare(b.title, "ja") || (a.media === "電子" ? -1 : 1));

  const sum = (ls: BundleLine[], pick: (l: BundleLine) => number) => ls.reduce((a, l) => a + pick(l), 0);
  // 一括の行は部数・報告売上・料率を持たない（回の金額をそのまま払う）。数量・売上の合計に入れず、料率の欄は「一括」。
  const qty = (l: BundleLine) => isLumpLine(l) ? 0 : Number(l.quantity ?? 0);
  const sales = (l: BundleLine) => isLumpLine(l) ? 0 : l.salesJpy;
  const rateOf = (l: BundleLine) => isLumpLine(l) ? "一括" : rateText(l);
  const rates = (ls: BundleLine[]) => [...new Set(ls.map(rateOf))].join("・");
  const allLump = (ls: BundleLine[]) => ls.every(isLumpLine);
  const blankIfLump = (ls: BundleLine[], text: string) => allLump(ls) ? "—" : text;
  const numbersOf = (ls: BundleLine[]) => [...new Set(ls.map((l) => String(l.contractNumber ?? "").trim()).filter(Boolean))];

  // 版元（どの版元の本・電子書籍の分か）。作品欄に「（○○ 版）」。版元が 2 社以上の作品は、別紙の行にも版元を出す。
  const publishersOf = (ls: BundleLine[]) => [...new Set(ls.map((l) => String(l.publisher ?? "").trim()).filter(Boolean))];
  const titleOf = (g: { title: string; lines: BundleLine[] }) => {
    const pubs = publishersOf(g.lines);
    return pubs.length ? `${g.title}（${pubs.join("・")} 版）` : g.title;
  };
  const works = groups.map((g, i) => ({
    no: i + 1, title: titleOf(g), media: g.media,
    period: allLump(g.lines) ? "一括払い" : periodOfLines(g.lines.filter((l) => !isLumpLine(l))),
    contractNumber: numbersOf(g.lines).join("・"),
    quantityStr: blankIfLump(g.lines, fmtYen(sum(g.lines, qty))),
    salesStr: blankIfLump(g.lines, fmtYen(sum(g.lines, sales))),
    salesNoYen: allLump(g.lines),
    rate: rates(g.lines),
    feeStr: fmtYen(sum(g.lines, (l) => l.paymentJpy)),
    rowCount: g.lines.length
  }));

  const annex = groups.map((g) => {
    const rows = [...g.lines].sort((a, b) => monthKey(a) - monthKey(b)
      || String(a.store ?? "").localeCompare(String(b.store ?? ""), "ja"));
    const manyPublishers = publishersOf(g.lines).length > 1;
    return {
      title: titleOf(g), media: g.media,
      contractNumber: numbersOf(g.lines).join("・"),
      rows: rows.map((l, i) => ({
        first: i === 0,
        // 一括の行は回の名前（台帳の「一括許諾料（電子・1回目）」）。予定明細から入れた一括は「一括払い」。
        period: isLumpLine(l)
          ? (/^一括/.test(String(l.period ?? "")) ? String(l.period) : "一括払い")
          : String(l.period ?? "") || (l.occurredOn ? String(l.occurredOn).slice(0, 10) : ""),
        // 電子は書店、紙は但し書き（刷・版など）。
        detail: [manyPublishers ? String(l.publisher ?? "").trim() : "",
                 String(l.store ?? "") || (l.media === "紙" ? String(l.basisNote ?? "").replace(/^対象期間 [^・]*・?/, "") : "")]
          .filter(Boolean).join("／"),
        unitPriceStr: l.unitPrice === null || l.unitPrice === undefined ? "" : fmtYen(l.unitPrice),
        quantityStr: qty(l) ? fmtYen(qty(l)) : "",
        salesStr: isLumpLine(l) ? "—" : fmtYen(l.salesJpy),
        salesNoYen: isLumpLine(l),
        rate: rateOf(l),
        feeStr: fmtYen(l.paymentJpy)
      })),
      subtotalQuantityStr: blankIfLump(g.lines, fmtYen(sum(g.lines, qty))),
      subtotalSalesStr: blankIfLump(g.lines, fmtYen(sum(g.lines, sales))),
      subtotalSalesNoYen: allLump(g.lines),
      subtotalFeeStr: fmtYen(sum(g.lines, (l) => l.paymentJpy))
    };
  });

  const fee = sum(pub, (l) => l.paymentJpy);
  const media = [...new Set(pub.map((l) => l.media))];
  // 本文の計算方法・内訳の説明（定価 × 部数 × 料率など）は、料率で出した行のある媒体だけ。一括の回（248）の行は回の金額そのまま。
  const rated = [...new Set(pub.filter((l) => !isLumpLine(l)).map((l) => l.media))];
  const masters = [...new Set(pub.map((l) => String(l.masterNumber ?? "").trim()).filter(Boolean))];
  const terms = numbersOf(pub);
  const withholding = Math.max(0, Math.round(totals.withholding || 0));
  // 前払い（一括を前払いにする条件の前払保証）を差し引いた対価の額。行の許諾料の合計より小さいときだけ差し引きの行を出す。
  const net = totals.netExTax === null || totals.netExTax === undefined ? fee : Math.round(totals.netExTax);
  const advanceCut = Math.max(0, fee - net);
  const incTax = (advanceCut > 0 ? net : fee) + totals.tax;
  const netTransfer = totals.netTransfer === null ? incTax - withholding : Math.round(totals.netTransfer);
  return {
    pubStatement: true,
    pubWorks: works,
    pubAnnex: annex,
    pubRowCount: pub.length,
    pubWorkCount: works.length,
    pubPeriodLabel: String(periodLabel ?? "").trim() || periodOfLines(allLump(pub) ? pub : pub.filter((l) => !isLumpLine(l))),
    pubMediaLabel: media.length > 1 ? "紙媒体出版・電子書籍配信" : media[0] === "紙" ? "紙媒体出版" : "電子書籍配信",
    pubHasDigital: rated.includes("電子"),
    pubHasPrint: rated.includes("紙"),
    // 一括の行がある（本文の計算方法に「一括」の説明、内訳に「一括の回別」。250 のひな形）。
    pubHasLump: pub.some(isLumpLine),
    pubHasRated: rated.length > 0,
    pubMasterNo: masters.join("・"),
    pubTermsNo: terms.length > 3 ? `${terms[0]} ほか ${terms.length - 1} 件（作品ごとは下表）` : terms.join("・"),
    pubTotalQuantityStr: blankIfLump(pub, fmtYen(sum(pub, qty))),
    pubTotalSalesStr: blankIfLump(pub, fmtYen(sum(pub, sales))),
    pubTotalSalesNoYen: allLump(pub),
    pubTotalFeeStr: fmtYen(fee),
    pubHasAdvance: advanceCut > 0,
    pubAdvanceStr: fmtYen(advanceCut),
    pubNetFeeStr: fmtYen(advanceCut > 0 ? net : fee),
    pubTaxStr: fmtYen(totals.tax),
    pubTotalIncTaxStr: fmtYen(incTax),
    pubHasWithholding: withholding > 0,
    pubWithholdingStr: fmtYen(withholding),
    pubNetTransferStr: fmtYen(netTransfer)
  };
}

/** 備考に前金・後金の説明を足す。人が備考に同じ文を入れていれば重ねない。 */
export function notesWithStages(manualNotes: unknown, stageNotes: unknown): string {
  const notes = String(manualNotes ?? "").trim();
  const stages = String(stageNotes ?? "").trim();
  if (!stages) return notes;
  const missing = stages.split("\n").filter((l) => l && !notes.includes(l));
  return [missing.join("\n"), notes].filter(Boolean).join("\n");
}

/**
 * 計算書のテンプレート変数を組む。
 *
 * 束ね（rs_bundle）→ 多明細（rs_receipts）→ 単票（V3 の試算）の順に見る。
 * どれも無ければ null。手入力の下書きはそのまま通す（V1 と同じ）。
 */
export function royaltyStatementPatch(
  context: Data, manual: Data = {}, taxRatePct = 10
): Data | null {
  const mode = statementModeOf(manual);
  const rate = num(pick(manual, "taxRate", "tax_rate"), taxRatePct);

  // V3 が組んだ束ね。条件ごとに試算した結果がそのまま入っているので計算しない。
  const computedLines = bundleLinesFrom(manual);
  if (computedLines.length) {
    const total = manual.rs_bundle_tax;
    const notes = notesWithStages(manual.notes,
      [shareNoteOf(computedLines), String(manual.rs_stage_notes ?? "").trim()].filter(Boolean).join("\n"));
    const base = bundleLinesPatch({
      lines: computedLines, taxRatePct: rate,
      taxTotal: total === undefined || total === null ? null : num(total)
    });
    return {
      ...base,
      // 出版専用の計算書（royalty_statement_pub）の本文。出版の行が無ければ空。
      ...publishingStatementPatch(computedLines, {
        // 消費税は bundleLinesPatch と同じ（焼き付けた合計があればそれ、無ければ税率を掛ける）。
        tax: total === undefined || total === null
          ? taxOf(computedLines.reduce((a, l) => a + l.paymentJpy, 0), taxRateOrDefault(rate))
          : Math.round(num(total)),
        withholding: num(manual.rs_bundle_withholding),
        netTransfer: manual.rs_bundle_net_transfer === undefined || manual.rs_bundle_net_transfer === null
          ? null : num(manual.rs_bundle_net_transfer),
        netExTax: manual.rs_bundle_net_ex_tax === undefined || manual.rs_bundle_net_ex_tax === null
          ? null : num(manual.rs_bundle_net_ex_tax)
      }, manual.rs_period_label === undefined || manual.rs_period_label === null ? null : String(manual.rs_period_label)),
      ...receiptHeader(context, computedLines, manual),
      // 取引モデル（利用形態）で、そのモデルに要らない欄を空にする。
      ...statementModelPatch(computedLines.map((l) => l.usageType)),
      ...(notes ? { notes } : {})
    };
  }

  if (mode === "bundle") {
    const entries = bundleEntriesFrom(manual).filter(bundleEntryActive);
    return entries.length ? bundleStatementPatch({ entries, taxRatePct: rate }) : null;
  }

  const receipts = records(manual.rs_receipts)
    .filter((row) => String(pick(row, "sublicensee", "productName")).trim() !== "" || num(row.amount) > 0);
  // 印字済みの文字列だけを持つ旧下書きは計算し直さない（receiptRows をそのまま通す）。
  const legacyOnly = receipts.length > 0 &&
    receipts.every((row) => row.amount == null && (row.amountStr != null || row.jpyBaseStr != null));
  if (receipts.length && !legacyOnly) {
    const condition = (context.condition ?? {}) as Data;
    const agreement = (context.agreement ?? {}) as Data;
    return multiStatementPatch({
      receipts: receipts.map((row) => ({
        sublicensee: String(pick(row, "sublicensee", "productName")),
        receivedOn: String(row.receivedOn ?? ""),
        currency: String(row.currency ?? "JPY"),
        amount: num(row.amount),
        fxMode: String(row.fxMode) === "post" ? "post" : "pre",
        fxRate: num(row.fxRate) || undefined,
        productName: row.productName == null ? undefined : String(row.productName)
      })),
      ratePct: num(pick(manual, "rsInRatePct", "rsRatePct", "royaltyRatePct"), num(condition.ratePct)),
      taxRatePct: rate,
      contractTitle: String(pick(manual, "contractTitle", "CONTRACT_TITLE")
        || agreement.title || condition.name || ""),
      contractNumber: String(pick(manual, "linked_contract_number", "CONTRACT_NO")
        || agreement.no || condition.conditionNo || ""),
      methodLabel: String(pick(manual, "methodLabel", "royaltyCategory")) || "サブライセンス受領ベース"
    });
  }

  const numbers = singleNumbersFrom(context, rate);
  if (!numbers) return null;
  const patch = singleStatementPatch(numbers);
  // 算定期間は本文に専用の枠が無いので、備考の先頭に載せる（V1 と同じ）。
  const period = String(pick(manual, "rsPeriodFrom") || "").trim();
  const to = String(pick(manual, "rsPeriodTo") || "").trim();
  if (numbers.calcType !== "manufacturing" && (period || to)) {
    const note = `算定期間: ${period || "—"} 〜 ${to || "—"}`;
    const notes = String(manual.notes ?? "").trim();
    patch.notes = notes.startsWith("算定期間:") ? notes : [note, notes].filter(Boolean).join("\n");
  }
  return patch;
}
