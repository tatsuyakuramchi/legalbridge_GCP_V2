/**
 * ひな形ごとの計算ブロック。
 *
 * 移行したひな形の本文は V1 のものそのままで、合計を自分では計算しない。
 * 「消費税」「税込合計」「明細表」はサーバが組んだ値を差すだけなので、
 * それを作る側が無いと消費税が空欄のまま書類が出る（実際に出た）。
 *
 * V1 は form_data の配列から組んでいた（template-context-adapters.ts）。
 * V3 は同じ形を **条件・予定・実績から** 組む。人が明細を打ち直さずに済む、
 * というのが V3 の建て付けなので、供給元はドメインでなければならない。
 *
 * 出す名前は V1 と同じにしてある。名前を変えると本文が差せなくなる。
 */

import { type LateFeeRow, LATE_FEES_FIELD, lateFeeLinesFrom, lateRowsOf, normalizeLateRow } from "./late-interest.js";
import {
  aggregateItemDates, computeInspectionTotals, inspectionTaxBreakdown,
  num, purchaseOrderTotals, rows, taxRatePercentFor, yen, type Row, pickRow } from "./legacy-totals.js";
import { foldPeriodicLines } from "./periodic-fold.js";
import { editionPatch, royaltyStatementPatch } from "./royalty-patch.js";
import { STATEMENT_DETAIL_LINES, detailSeedRows, statementDetailOn, statementDetailPatch } from "./statement-detail.js";
import { isLicenseMasterV5Template, licenseMasterV5Patch } from "./license-master-v5.js";
import { isServiceMasterTemplate, serviceMasterPatch } from "./service-master.js";
import {
  badTermMonths, isLicenseMasterTemplate, licenseMasterTermOf, termMonthsOf, licenseMasterTermPatch, licenseMasterTermProblems, licenseMasterTermSuggestions
} from "./license-master-term.js";
import { SUT_USES_FIELD, isSecondaryUseTemplate, secondaryUsePatch, secondaryUseWarnings } from "./secondary-use.js";
import { CW_WORKS_FIELD, collectedPatch, collectedWarnings, isPubCollectedTemplate } from "./pub-collected.js";
import { coauthorContext, coauthorPatch, coauthorWarnings, isPubCoauthorTemplate } from "./coauthor-license.js";
import { buildIntlPoSheet, withRecurringPayText } from "./intl-po-sheet.js";
import { intlLicenseLineFields, intlLicensePatch, intlLicenseSeeds, intlLicenseWarnings, isIntlLicenseTemplate } from "./intl-license.js";
import { isSublicenseNoticeTemplate, sublicenseNoticePatch, sublicenseNoticeWarnings } from "./sublicense-notice.js";
import { feeAmendmentPatch, feeAmendmentWarnings, isFeeAmendmentTemplate } from "./fee-amendment.js";
import { isLicenseTermsTemplate, licenseTermsPatch, licenseTermsSeeds,
         licenseTermsSuggestions } from "./license-terms.js";
import { PUB_TITLES_FIELD, isPubTermsMulti, isPubTermsTemplate, isPubTermsV5, pubTermsMultiWarnings, pubTermsPatch, pubTermsSuggestions,
         pubTermsWarnings, pubTitleSeeds, withPubRateDigits } from "./pub-terms.js";
import type { Warning } from "./preflight.js";
import { expenseLinesFrom, feeLinesFrom, isSettlementKind } from "./settlement-conditions.js";
import { baseDocumentNumber } from "./numbering.js";
import { calcMethodFor, ownershipLabelOf, rewardLabelFor } from "../core/reward.js";
import { contractFormEn, contractFormFor } from "../conditions/contract-form.js";
import { IN_LIEU_REWARD_LABEL, priceBasisOf, priceBasisText, SUBLICENSE_LABEL, companionOfTemplate, inLieuShortNote, inLieuSpecialTerms, sublicenseModeOf } from "../conditions/royalty-in-lieu.js";
import { PART_ROLE_LABEL, type PartRole } from "../core/part-role.js";
import { payDateFromDelivery } from "../conditions/payment-terms.js";
import { CONDITION_USAGE_TYPES, conditionUsageLabel } from "../core/condition-usage.js";
import { formatDateEn } from "./rendering.js";
import { deliveryKindFor, orderPeriodSummary, withPeriodText } from "./order-period.js";
import { contextMasterAgreement, resolveLegacyVariable } from "./legacy-variables.js";
import { contractRefText } from "../conditions/contracts.js";
import { toInternationalPhone } from "../core/phone.js";
import { isRoyaltyStatementKey, SERVICE_COMPLETION_KEY } from "./settlement-docs.js";
import { withCalcBasis } from "./calc-basis.js";
import { hoursText, isTimeSettled, settleHours, timeSettlementLabel, type TimeSettlementTerms } from "../conditions/time-settlement.js";
import { addBusinessDays } from "../core/business-days.js";
import { TAX_ROUNDING_INPUT, taxRoundingOf, taxWithRounding, type TaxRounding } from "../core/rounding.js";
import { buildPoSheet, defaultPayDay, LAW_FREELANCE, LAW_TORITEKI } from "./po-sheet.js";
import { timingOf } from "../royalty/ledger-service.js";

type Ctx = Record<string, any>;

const INSPECTION_KEYS = new Set(["inspection_certificate", "intl_inspection_certificate", "delivery_note", "acceptance_certificate",
                                 SERVICE_COMPLETION_KEY]);
/**
 * 海外用の検収書（Acceptance Certificate）。英文で、金額は消費税・VAT 等を含む総額として出す
 * （海外発注書の約款 6.5 条）。税を上乗せも内訳もしないので、税率は条件によらず 0 で組む。
 */
export const INTL_INSPECTION_KEY = "intl_inspection_certificate";
/**
 * 「発注番号」欄を「基本契約番号 / 発注書番号」で出す検収書（国内）。
 * 英文の検収書は本文が「Purchase Order No. {{parent_po_number}}」と書くので発注書番号のまま。
 */
const CONTRACT_REF_INSPECTION_KEYS = new Set(["inspection_certificate", "acceptance_certificate", SERVICE_COMPLETION_KEY]);

/**
 * 検収書の「発注番号」欄。計算書の「契約番号」と同じく「基本契約番号 / 個別契約番号」で出す。
 * 検収書の個別契約は発注書。基本契約が無ければ（単体契約に載った条件も）発注書番号だけ。
 * 人が欄に打った値があればそちらを使う（ここでは作らない）。
 */
export function inspectionContractRef(context: Ctx, manual: Record<string, unknown>): string | undefined {
  if (String(manual.parent_po_number ?? "").trim()) return undefined;
  const poNo = spanningOrderNos(context) ?? resolveLegacyVariable("parent_po_number", context);
  const masterNo = contextMasterAgreement(context)?.no;
  return contractRefText(masterNo, poNo == null ? null : String(poNo)) || undefined;
}
/**
 * 見出しの「発注番号」に旧発注番号を添える（検収書・役務提供完了通知書。2026-12-02）。
 * 過去の発注を整理して取り込んだ台帳は、もとの発注書の番号を引用している（文脈の legacyOrderNos）。
 * 紙の上で過去の文書と繋がるよう「新しい番号（旧発注番号 もとの番号）」と出す。新しい番号が無ければ旧番号だけ。
 * 人が欄に打った値があれば触らない。もう入っている番号は重ねない。
 */
export function withLegacyOrderNo(ref: string | undefined, context: Ctx, manual: Record<string, unknown>): string | undefined {
  if (String(manual.parent_po_number ?? "").trim()) return ref;
  // 文書のフォームで番号を選んだ・打った（新しい番号だけ／旧番号だけ）なら、そのとおりに出す。併記は「自動」のときだけ。
  if (String((context as { parentPoNo?: unknown }).parentPoNo ?? "").trim()) return ref;
  const base = ref ?? (() => { const v = resolveLegacyVariable("parent_po_number", context); return v == null ? "" : String(v); })();
  const legacy = (((context as { legacyOrderNos?: unknown }).legacyOrderNos ?? []) as unknown[])
    .map((n) => String(n ?? "").trim()).filter((n) => n && !base.includes(n));
  if (!legacy.length) return ref;
  return base ? `${base}（旧発注番号 ${legacy.join("・")}）` : legacy.join("・");
}
const PURCHASE_ORDER_KEYS = new Set(["purchase_order", "intl_purchase_order"]);
/**
 * 計算書のひな形。本文の金額は手入力ではなく、条件と実績からの試算で決まる。
 * 画面もここを見て入力の枠を出し分ける（別々に書くと片方だけ増えて食い違う）。
 */
export const isStatementTemplate = (templateKey: string): boolean =>
  isRoyaltyStatementKey(templateKey);

/**
 * ひな形ごとの明細の欄。画面はここに挙がった名前の分だけ行の編集欄を出す。
 * 発注書は items / 手数料 / 経費、検収書は納品明細 / 手数料 / 経費。
 */
export function lineFieldsFor(templateKey: string): string[] {
  if (PURCHASE_ORDER_KEYS.has(templateKey)) return ["items", "other_fees", "expenses"];
  // 国内の検収書（支払通知）は遅延損害金の行も持つ（どの検収書にも任意に足せる。late-interest.ts）。
  if (INSPECTION_KEYS.has(templateKey)) {
    return templateKey === INTL_INSPECTION_KEY
      ? ["delivery_line_items", "other_fees", "expenses"]
      : ["delivery_line_items", "other_fees", "expenses", LATE_FEES_FIELD];
  }
  // 条件書は「明細」ではなく2つの表（取引形態・構成要素）。画面は名前で
  // 専用の編集欄に振り分ける。
  if (isLicenseTermsTemplate(templateKey)) {
    return ["v3_conds", "v3_lcs", "v3_sublicensees", "v3_calc_base_rows", "v3_special_extras"];
  }
  // 出版の条件書は「対象著作物の一覧」1つ。作品1点が1行で、紙・電子の条件が畳まれる。
  // 画集（対象著作物明細方式）は、書目の一覧に加えて別紙の対象著作物の表。
  if (isPubCollectedTemplate(templateKey)) return [PUB_TITLES_FIELD, CW_WORKS_FIELD];
  if (isPubTermsTemplate(templateKey)) return [PUB_TITLES_FIELD];
  // 二次利用追加条件書は「許諾する二次利用」の表 1 つ。1 行が 1 つの利用で、決定のときに条件明細になる。
  if (isSecondaryUseTemplate(templateKey)) return [SUT_USES_FIELD];
  // 海外翻訳出版のライセンス契約：覚書の作品／請求書の品目（intl-license.ts）。
  if (isIntlLicenseTemplate(templateKey)) return intlLicenseLineFields(templateKey);
  // 計算書は金額を計算から出すので明細を人が打つことはない。ただし紙に出る
  // 文字（製品名・対象契約）は直せないと困る。作品名やアウト条件の名前が
  // そのまま出るので、相手に見せる呼び方と食い違うことがある。
  // 詳細書類の明細（初回製造予定数・販売価格・発売予定日）。画面は「詳細書類」を「付ける」にしたときだけ出す。
  if (isStatementTemplate(templateKey)) return ["rs_line_labels", STATEMENT_DETAIL_LINES];
  return [];
}

/** 条件・予定・実績から組んだ「種」の行。画面の編集欄の初期値。 */
export function seedLines(templateKey: string, context: Ctx): Record<string, Row[]> {
  if (isLicenseTermsTemplate(templateKey)) return licenseTermsSeeds(context) as Record<string, Row[]>;
  if (isIntlLicenseTemplate(templateKey)) return intlLicenseSeeds(templateKey, context);
  if (isPubTermsTemplate(templateKey)) {
    const titles = withPubRateDigits(isPubTermsV5(templateKey), () => pubTitleSeeds(context)) as Row[];
    // 画集：対象著作物の表は種が無い（空の表から入れる・貼り付ける）。
    return isPubCollectedTemplate(templateKey) ? { [PUB_TITLES_FIELD]: titles, [CW_WORKS_FIELD]: [] } : { [PUB_TITLES_FIELD]: titles };
  }
  const out: Record<string, Row[]> = {};
  // 海外版の発注書は行の契約種別も英語で持たせる（編集欄にも英語で出る）。
  const intl = templateKey === "intl_purchase_order";
  const itemsOf = () => intl
    ? orderLinesFrom(context).map((r) => (r.payment_terms ? { ...r, payment_terms: contractFormEn(r.payment_terms) } : r))
    : orderLinesFrom(context);
  for (const name of lineFieldsFor(templateKey)) {
    out[name] = name === "items" ? itemsOf()
      : name === "delivery_line_items" ? deliveryLinesFrom(context)
      : name === "rs_line_labels" ? statementLabelRows(context)
      : name === STATEMENT_DETAIL_LINES ? detailSeedRows(context)
      // 手数料・経費は繋がっている fee / expense の条件から。決定のときに行から
      // 作った条件が、作り直しでも同じ行として戻る。
      : name === "other_fees" ? feeLinesFrom((context.conditions ?? []) as Ctx[])
      : name === "expenses" ? expenseLinesFrom((context.conditions ?? []) as Ctx[])
      : name === LATE_FEES_FIELD ? lateFeeLinesFrom((context.conditions ?? []) as Ctx[]).map((r) => ({ ...r, ...normalizeLateRow(r) }))
      : [];
  }
  return out;
}

export { OWNERSHIP_LABEL } from "../core/reward.js";
const ownershipOf = (condition: Ctx) => ownershipLabelOf(condition?.deliverableOwnership);
/** 明細の支払方法。FIXED / ROYALTY / SUBSCRIPTION。判定は画面と共通。 */
export const calcMethodOf = (condition: Ctx): string => calcMethodFor(condition?.pricingModel);
/**
 * 業績連動のときの報酬の名前（利用許諾料・インセンティブ報酬）。判定は画面と共通。
 * 条件に報酬名の上書き（reward_label。保証利用許諾料 など。A-075）があればそれが勝つ。
 */
export const rewardLabelOf = (condition: Ctx): string | null =>
  String(condition?.rewardLabel ?? "").trim()
    || rewardLabelFor(condition?.pricingModel, condition?.deliverableOwnership);

/**
 * 計算書の行の見出し（人が直せるぶん）。実績1件が1行。
 *
 * 金額と料率は計算から出すのでここには置かない。置くと、人が打った金額と
 * 計算した金額のどちらが紙に出るのか読めなくなる。
 */
/**
 * 実績（または予定の回）の条件。id で探し、無ければ同じ系列（改訂の版をまたいだ同じ条件）の条件で当てる。
 * 改訂すると実績の付いた回は旧版に残り、文書の条件は新しい版なので id では見つからない。以前はここで
 * 先頭の条件（context.condition）に落ちていたので、検収書の明細の仕様が全行で先頭の条件の仕様になっていた（2026-12-07）。
 * 条件が 1 本だけのときに限り、その条件に落とす。
 */
export function conditionOfEvent(context: Ctx, event: Ctx): Ctx {
  const conditions = (context.conditions ?? []) as Ctx[];
  const byId = conditions.find((c) => c.id === event.conditionId);
  if (byId) return byId;
  const series = event.seriesId;
  const bySeries = series !== undefined && series !== null
    ? conditions.find((c) => (c.seriesId ?? c.id) === series || c.id === series) : undefined;
  if (bySeries) return bySeries;
  return conditions.length <= 1 ? (context.condition ?? conditions[0] ?? {}) : {};
}

export function statementLabelRows(context: Ctx): Row[] {
  // 出版（利用形態の無い報告）も含める。以前は利用形態の付いた報告だけで、出版の計算書は
  // 対象契約・製品名を直す欄が 1 行も出なかった。
  return ((context.events ?? []) as Ctx[])
    .filter((event) => event.id)
    .map((event) => {
      const condition = conditionOfEvent(context, event);
      const out = event.outCondition ?? {};
      return {
        eventId: event.id,
        // 利用形態で決まる（自社販売＝当社作品名、再許諾・他社販売＝条件名）。
        productName: event.productName ?? out.workTitle ?? condition.work?.title ?? "",
        // 対象契約・契約番号は空で出す。空のままならイン側（作者との）基本契約・個別契約が
        // 入る（royalty/in-contract.ts）。ここにアウト側の値を入れておくと、そのまま
        // 保存されて作者の知らない契約が紙に出る。
        contractTitle: "",
        contractNumber: ""
      };
    });
}

/** 仕様・成果物。専用の欄があればそれ、無ければ備考（以前はこれが仕様代わりだった）。 */
const specOf = (condition: Ctx) => condition?.spec ?? condition?.notes ?? "";

/**
 * 仕様の本文を「1行のまとめ」と「残りの全文」に分ける。
 *
 * 検収書の「成果物・業務内容」の列は幅が 33% しかなく、●審判業務…のような
 * 長文をそのまま刷ると 1 行が 20 行分の高さになっていた。改訂したひな形は
 * 行に spec_head（先頭の行。イベント名・日時など）だけを出し、その直下に
 * 表の幅いっぱいの行を足して spec_body（残り）を刷る。古いひな形は spec を
 * そのまま読むので、spec は変えない。
 */
/** 仕様を分けずに全文を灰色の行へ（白い欄は品目名だけ）。 */
export function wholeSpec(text: unknown): { spec_head: string; spec_body: string; has_spec_body: boolean } {
  const all = String(text ?? "").replace(/\r\n?/g, "\n").split("\n").map((l) => l.trim()).filter(Boolean).join("\n");
  return { spec_head: "", spec_body: all, has_spec_body: all !== "" };
}

export function splitSpec(text: unknown): { spec_head: string; spec_body: string; has_spec_body: boolean } {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n").map((l) => l.trim());
  const first = lines.findIndex((l) => l !== "");
  if (first < 0) return { spec_head: "", spec_body: "", has_spec_body: false };
  const head = lines[first];
  const body = lines.slice(first + 1).filter((l) => l !== "").join("\n");
  // 先頭が●の箇条書きなら、まとめにせず全文を下の行へ（見出しに箇条書きが来ると読みにくい）。
  if (/^[●・■◆]/.test(head)) {
    const all = lines.filter((l) => l !== "").join("\n");
    return { spec_head: "", spec_body: all, has_spec_body: all !== "" };
  }
  return { spec_head: head, spec_body: body, has_spec_body: body !== "" };
}

/**
 * その条件から出ている発注書の番号。検収書の行に「発注番号」として出す。
 * 条件をまたぐ検収書では行ごとに違う番号になる。
 */
function orderNoFor(context: Ctx, conditionId: unknown): string | null {
  // 人が入れた番号が先。文書の画面で選んだ・打った番号（見出しの発注番号と同じもの）。
  // ただし台帳（発注書）をまたいで条件をまとめた検収書では、選んだ番号はその番号の発注の行だけに出す。
  // 全部の行に出すと、別の発注書の行まで同じ発注番号になる（2026-12-10）。
  const chosen = String((context as { parentPoNo?: unknown }).parentPoNo ?? "").trim();
  if (chosen) {
    if (!spansOrders(context)) return chosen;
    const own = autoOrderNoFor(context, conditionId);
    if (!own || own === chosen || own.split("・").includes(chosen) || legacyNosFor(context, conditionId).includes(chosen)) return chosen;
    return own;
  }
  return autoOrderNoFor(context, conditionId);
}

/** 条件（id）の旧発注番号（その条件が載っている台帳が引用しているもとの発注書）。 */
function legacyNosFor(context: Ctx, conditionId: unknown): string[] {
  const map = ((context as { legacyOrderNosByCondition?: Record<string, string[]> }).legacyOrderNosByCondition ?? {});
  return map[String(conditionId)] ?? [];
}

/** 載っている条件の発注番号（人が選んだ番号を除く自動の番号）が 2 つ以上＝発注書をまたいだ検収書。 */
function spansOrders(context: Ctx): boolean {
  const ids = ((context.conditions ?? []) as Ctx[]).map((c) => c.id);
  return new Set(ids.map((id) => autoOrderNoFor(context, id)).filter(Boolean)).size > 1;
}

/**
 * 発注書をまたいだ検収書の見出しの発注番号：行ごとの番号（選んだ番号はその発注の行だけ）を重複なく並べる。
 * またいでいなければ undefined（いままでどおり）。
 */
export function spanningOrderNos(context: Ctx): string | undefined {
  if (!String((context as { parentPoNo?: unknown }).parentPoNo ?? "").trim() || !spansOrders(context)) return undefined;
  const ids = ((context.conditions ?? []) as Ctx[]).map((c) => c.id);
  const nos = [...new Set(ids.map((id) => orderNoFor(context, id)).filter((x): x is string => Boolean(x)))];
  return nos.length ? nos.join("・") : undefined;
}

/** 人が選んだ番号を見ない、条件の自動の発注番号（条件の控え → 作った発注書 → 単体契約）。 */
function autoOrderNoFor(context: Ctx, conditionId: unknown): string | null {
  // 次に、条件に控えた外部の発注番号。相手の発注書の番号をここに控える。
  // 移行した条件は発注書が V1・V2 側にあるので、ここが埋まっていないと空欄になる。
  const condition = (context.conditions ?? []).find((c: Ctx) => c.id === conditionId);
  const external = String(condition?.orderNo ?? "").trim();
  if (external) return external;
  // 同じ条件から出ている発注書（V3 で作ったもの）。
  const related = (context.related ?? []) as Ctx[];
  const mine = related.filter((d) => Number(d.conditionId) === Number(conditionId)
    && (d.templateKey === "purchase_order" || d.templateKey === "intl_purchase_order"));
  // 訂正版の枝番（-R2）は社内の番号。紙には本体の番号で出す。
  const nos = [...new Set(mine.map((d) => baseDocumentNumber(String(d.documentNo ?? ""))).filter(Boolean))];
  if (nos.length) return nos.join("・");
  // 取り込んだ発注書は単体契約として登録されていることがある。その契約番号。
  const standalone = String(condition?.standaloneNo ?? "").trim();
  return standalone || null;
}

/**
 * 明細の行の支払日。
 *
 * 実績入力・検収書作成で入れた納品日が起点。個人は納品月の翌月 20 日、法人は
 * 翌月末日（`payDateFromDelivery`）。条件の納期や予定の回の支払日からは出さない：
 * 納期より早く納品されても遅れても、納品した日から数える。納品日が無い行だけ
 * 予定の回の支払日で代える。
 */
function payOnFor(event: Ctx, condition: Ctx): string | null {
  // 支払が先に立っていれば、その期日が正（作る順番は 実績 → 支払 → 検収書）。
  // 無ければ納品日から計算し、それも無ければ予定の回の支払日。
  return (event.paymentDueOn as string | null | undefined)
    ?? payDateFromDelivery(event.occurredOn ?? null, condition.counterparty?.kind ?? null)
    ?? ((event.schedule?.payOn as string | null | undefined) ?? null);
}

/** 予定（発注時）の額と実額が違うか。どちらかが無ければ「違わない」。 */
function hasAmountChange(ordered: unknown, actual: unknown): boolean {
  const o = num(ordered, Number.NaN); const a = num(actual, Number.NaN);
  return Number.isFinite(o) && Number.isFinite(a) && o !== a;
}

/** 相手先が「1件の条件」に決まるときだけ、条件から明細を組める。 */
const singleCondition = (c: Ctx) => (c.conditions?.length === 1 ? c.conditions[0] : null);

/**
 * 業績連動の内訳。検収書の行の下に「利用許諾料（料率 8% ／ 基準 …）／ 算定根拠」を出す。
 *
 * 料率は条件が持っていて、算定の根拠は実績のメモに書いてある。どちらも
 * すでに入っているのに紙まで届いておらず、人が明細へ同じことを打ち直していた。
 *
 * 仕様の欄がメモを使っているときは根拠を入れない。同じ文が2行続いて出る。
 * 明細で人が入れた値のほうが強い（rows(manual.items) がこの結果を置き換える）。
 */
/**
 * 明細の単価。条件が単価を持っていればそれを使い、無ければ 金額 ÷ 数量。
 *
 * 割り切れないときは置かない。丸めた単価は 単価×数量≠金額 になり、
 * 書類でも経理の表でも二つの数が食い違う。
 */
function unitPriceOf(held: unknown, amount: unknown, quantity: unknown): number | null {
  // 条件の単価が 0 で金額が付いている行（料率から定額に直した条件など）は、単価を持っていないものとして扱う。
  // 「単価 ¥0 × 1 ＝ ¥568,000」と刷られるのは変で、経理の表でも単価と金額が食い違う。
  const heldN = held === null || held === undefined || String(held) === "" ? null : num(held);
  const total = num(amount, Number.NaN);
  const count = num(quantity, Number.NaN);
  // 条件の単価 × 数量 が実績の金額と合わない行（初版の利用許諾料を仮計算額に直した条件で、古い単価が残っている
  // など）は、金額が正。「単価 ¥140,000 × 1 ＝ ¥780,000」と刷られていた。合っているときだけ条件の単価を使う。
  const consistent = heldN === null || !Number.isFinite(total) || !Number.isFinite(count) || count === 0
    || Math.round(heldN * count) === Math.round(total);
  if (heldN !== null && consistent && (heldN !== 0 || !(num(amount, 0) > 0))) return heldN;
  if (!Number.isFinite(total) || !Number.isFinite(count) || count === 0) return null;
  const unit = Math.round((total / count) * 100) / 100;
  return unit * count === total ? unit : null;
}

function rewardBreakdown(condition: Ctx, event: Ctx, spec: unknown): Row {
  if (calcMethodOf(condition) !== "ROYALTY") return {};
  const note = String(event?.note ?? "").trim();
  // 料率はその回のものが先（回ごとに違う料率を入れられる）。無ければ条件の料率。
  const rate = event?.ratePct ?? condition?.ratePct;
  const has = (v: unknown) => v !== null && v !== undefined && v !== "";
  return {
    ...(rate === null || rate === undefined ? {} : { rate_pct: rate }),
    // 算定の基礎（基準価格 × 個数、または売上。控除）。根拠の行を数字で出す（calc-basis.ts）。
    ...(has(event?.unitAmount) ? { royalty_base_price: event.unitAmount } : {}),
    ...(has(event?.quantity) ? { royalty_quantity: event.quantity } : {}),
    ...(has(event?.grossAmount) ? { royalty_gross: event.grossAmount } : {}),
    ...(num(event?.deductions, 0) > 0 ? { royalty_deductions: event.deductions } : {}),
    ...(note && note !== String(spec ?? "").trim() ? { formula_text: note } : {})
  };
}

/**
 * 準委任の時間精算（A-073）の回は、1 件の実績を 包括枠 ／ 超過 ／ 未消化の控除 の行に分ける。
 *
 * 役務提供完了通知書は「枠までは定額、超過は単価 × 時間」を紙に出す書類なので、
 * 実績の総額を 1 行にすると根拠が読めない。時間精算でない条件や、実績時間の無い回は
 * そのまま 1 行。定期の回でも畳まない（月ごとに時間が違う）。
 */
function timeSettledLines(condition: Ctx, event: Ctx, row: Row): Row[] {
  if (!isTimeSettled(condition) || event.hours === null || event.hours === undefined) return [row];
  const terms: TimeSettlementTerms = {
    timeSettlement: true, hoursIncluded: num(condition.hoursIncluded),
    overageUnitAmount: condition.overageUnitAmount ?? null, shortfallUnitAmount: condition.shortfallUnitAmount ?? null
  };
  // 基本委託料は予定の回の額（無ければ条件の定額）。実績の総額は 基本＋超過−控除 なので、ここから逆算しない。
  const base = num(event.plannedAmount ?? event.expectedAmount ?? condition.flatAmount, 0);
  const s = settleHours(terms, base, num(event.hours));
  const unit = String(condition.currency ?? "JPY") === "JPY" ? "円" : String(condition.currency);
  const money = (n: number) => `${yen(n)} ${unit}`;
  const common = { ...row, trigger_kind: null, hasChange: false, changeNote: "" };
  // その月の案件別の実績（実績のメモ。月次業務報告書から写したもの）は包括枠の行の下に出す。
  const detail = String(event.note ?? "").trim();
  // spec / description も書き換える（inspectionBlock は spec から灰色の行を出し直す）。
  // 品目名は白い欄に出ているので、灰色の行はメモだけ。
  const baseSpec = detail ? { spec: detail, description: detail, ...wholeSpec(detail) } : {};
  const out: Row[] = [{
    ...common,
    ...baseSpec,
    sc_role: "base",
    sc_hours: s.hoursApplied, sc_hours_text: hoursText(s.hoursApplied),
    sc_unit_text: `${money(base)}／月`,
    item_spec: `実績 ${hoursText(s.hoursActual)} のうち月間包括枠 ${hoursText(s.hoursIncluded)} への充当分`,
    quantity: s.hoursApplied, inspected_quantity: s.hoursApplied, unit_price: base,
    amount_ex_tax: base, inspected_amount_ex_tax: base, ordered_amount_ex_tax: base
  }];
  if (s.overageHours > 0) {
    out.push({
      ...common, sc_role: "overage",
      item_name: "月間包括枠 超過分の追加委託料",
      spec: "", description: "", ...splitSpec(""),
      sc_hours: s.overageHours, sc_hours_text: hoursText(s.overageHours),
      sc_unit_text: `${money(Number(terms.overageUnitAmount ?? 0))}／h`,
      item_spec: `実績 ${hoursText(s.hoursActual)} − 包括枠 ${hoursText(s.hoursIncluded)}`,
      quantity: s.overageHours, inspected_quantity: s.overageHours, unit_price: terms.overageUnitAmount,
      amount_ex_tax: s.overageAmount, inspected_amount_ex_tax: s.overageAmount, ordered_amount_ex_tax: null
    });
  }
  if (s.shortfallAmount > 0) {
    out.push({
      ...common, sc_role: "shortfall",
      item_name: "月間包括枠 未消化分の控除",
      spec: "", description: "", ...splitSpec(""),
      sc_hours: s.shortfallHours, sc_hours_text: hoursText(s.shortfallHours),
      sc_unit_text: `−${money(Number(terms.shortfallUnitAmount ?? 0))}／h`,
      item_spec: `包括枠 ${hoursText(s.hoursIncluded)} − 実績 ${hoursText(s.hoursActual)}`,
      quantity: s.shortfallHours, inspected_quantity: s.shortfallHours, unit_price: -Number(terms.shortfallUnitAmount ?? 0),
      amount_ex_tax: -s.shortfallAmount, inspected_amount_ex_tax: -s.shortfallAmount, ordered_amount_ex_tax: null
    });
  }
  return out;
}

/**
 * 役務提供完了通知書（A-073）だけが使う値。
 * 対象月・役務提供期間・実績時間と枠・報告書の受領日・確認期限（送付日から 10 営業日。
 * 下書きの間は発行日で仮置き）・登録番号の有無（副題「兼 仕入明細書」）。
 * 署名欄は、金額が発注時の合意と違うとき（超過・未消化の精算か、予定と違う額）だけ出す。
 */
function serviceCompletionExtras(context: Ctx, block: Record<string, unknown>, manual: Record<string, unknown>): Record<string, unknown> {
  const events = ((context.events ?? []) as Ctx[]).filter(Boolean);
  // 通知書の頭書き（精算方法・役務提供期間・実績時間）は、委託料の実績から出す。実費（交通費など）の実績を
  // 一緒に載せると、先頭がその実績になることがあり、時間精算の条件なのに「固定額」と出ていた（2026-12-02）。
  // 時間精算の条件の実績 → 委託料の条件の実績 → 先頭、の順で選ぶ。
  const conditionOf = (e: Ctx | null) => (e ? (conditionOfEvent(context, e).id !== undefined ? conditionOfEvent(context, e) : null) : null);
  const first = events.find((e) => isTimeSettled(conditionOf(e) ?? {}))
    ?? events.find((e) => !isSettlementKind(conditionOf(e)?.kind))
    ?? events[0] ?? context.event ?? null;
  const condition = conditionOf(first) ?? context.condition ?? {};
  const terms: TimeSettlementTerms = {
    timeSettlement: isTimeSettled(condition), hoursIncluded: num(condition.hoursIncluded),
    overageUnitAmount: condition.overageUnitAmount ?? null, shortfallUnitAmount: condition.shortfallUnitAmount ?? null
  };
  const base = num(first?.plannedAmount ?? first?.expectedAmount ?? condition.flatAmount, 0);
  const hours = first?.hours === null || first?.hours === undefined ? null : num(first.hours);
  const s = terms.timeSettlement ? settleHours(terms, base, hours) : null;
  const from = String(first?.serviceFrom ?? "").slice(0, 10);
  const to = String(first?.serviceTo ?? first?.occurredOn ?? "").slice(0, 10);
  const monthLabel = (() => {
    if (from && to && from.slice(0, 7) === to.slice(0, 7)) return `${Number(from.slice(0, 4))}年${Number(from.slice(5, 7))}月分`;
    if (first?.period) return String(first.period);
    return to ? `${Number(to.slice(0, 4))}年${Number(to.slice(5, 7))}月分` : "";
  })();
  const latest = (pick: (e: Ctx) => unknown) =>
    events.map(pick).filter((d): d is string => typeof d === "string" && d !== "").sort().at(-1) ?? null;
  const issuedOn = String(context.document?.issuedOn ?? "").slice(0, 10) || null;
  const typedDeadline = String(manual.confirm_deadline ?? "").slice(0, 10);
  const invoiceNo = String(condition?.counterparty?.invoiceNo ?? "").replace(/[^0-9]/g, "");
  const hasOverage = Boolean(s && s.overageAmount > 0);
  const hasShortfall = Boolean(s && s.shortfallAmount > 0);
  return {
    sc_month_label: monthLabel,
    sc_service_from: from || null, sc_service_to: to || null,
    // 業務概要の役務提供期間。条件の契約期間が両端そろっていればそれ、そうでなければ実績の期間
    // （条件の終了日が空だと「10月17日 〜」で止まっていた）。
    sc_term_start: condition.termStart && condition.termEnd ? condition.termStart : (from || condition.termStart || null),
    sc_term_end: condition.termStart && condition.termEnd ? condition.termEnd : (to || condition.termEnd || null),
    sc_contract_form: contractFormFor(first?.contractForm, condition.contractForm) ?? "準委任",
    sc_time_settlement: terms.timeSettlement,
    sc_time_settlement_label: timeSettlementLabel(terms, base),
    sc_hours_included_text: hoursText(terms.hoursIncluded),
    sc_hours_actual_text: hours === null ? "" : hoursText(hours),
    sc_overage_hours_text: s ? hoursText(s.overageHours) : "",
    sc_shortfall_hours_text: s ? hoursText(s.shortfallHours) : "",
    sc_overage_unit_str: yen(Number(terms.overageUnitAmount ?? 0)),
    sc_shortfall_unit_str: terms.shortfallUnitAmount === null ? "" : yen(Number(terms.shortfallUnitAmount)),
    sc_overage_amount_str: s ? yen(s.overageAmount) : "",
    sc_shortfall_amount_str: s ? yen(s.shortfallAmount) : "",
    sc_base_amount_str: yen(base),
    hasOverage, hasShortfall,
    sc_report_received_on: latest((e) => e.reportReceivedOn),
    // お支払予定日：回の支払期日。無ければ完了日と相手先の区分から（検収書の行の支払日と同じ規則）。
    // 支払が先に立っていればその期日が正（実績 → 支払 → 検収書）。無ければ回の支払期日、それも無ければ完了日から。
    sc_payment_date: latest((e) => e.paymentDueOn) ?? latest((e) => e.schedule?.payOn) ?? (first ? payOnFor(first, condition) : null),
    // 確認期限：送付日から 10 営業日。送付日は決まっていないので発行日で仮置きし、人が直せる。
    sc_confirm_deadline: typedDeadline || addBusinessDays(issuedOn, 10),
    sc_is_invoice_statement: invoiceNo.length >= 13,
    needsSignature: Boolean(block.needsSignature) || hasOverage || hasShortfall
  };
}

/**
 * 検収・納品の明細を実績から組む。
 *
 * 実績（condition_events）1件が明細1行。検収書は「どの回の分か」を書く
 * 書類なので、行の出どころは実績以外にありえない。実績を選ばずに作った
 * ときだけ、条件そのものを1行として置く（単発の業務委託）。
 */
export function deliveryLinesFrom(context: Ctx): Row[] {
  const events = (context.events ?? []) as Ctx[];
  if (events.length) {
    // 定期課金の回が続くところは1行に畳む（同じ内容の行が縦に並ばないように）。
    // 実費・手数料の条件の実績は明細の行にしない（経費・その他手数料の表に条件から出る）。
    // 同じ額が納品明細にも経費にも出て、消費税まで掛かっていた。
    const settlementIds = new Set(((context.conditions ?? []) as Ctx[]).filter((c) => isSettlementKind(c.kind)).map((c) => c.id));
    const lineEvents = events.filter((e) => !settlementIds.has(e.conditionId));
    return foldPeriodicLines((lineEvents.length ? lineEvents : events).flatMap((event) => {
      const condition = conditionOfEvent(context, event);
      const spec = condition.spec ?? condition.notes ?? event.note ?? "";
      let itemName = String(event.deliverable ?? condition.name ?? condition.work?.title ?? "");
      let split = splitSpec(spec);
      // 実績の成果物名が仕様の先頭行そのもの（実績入力の既定）か空なら、白い欄は条件の件名だけにし、
      // 仕様は先頭行から全文を灰色の行に出す。同じ文を太字と灰色で 2 回並べない。
      // 成果物名を手で別の文字にした実績（分納の成果物など）は、その名前＋仕様の見出し＋本文のまま。
      const typedDeliverable = String(event.deliverable ?? "").trim();
      if (!typedDeliverable || (split.spec_head && split.spec_head === typedDeliverable)) {
        const fallback = String(condition.name ?? condition.work?.title ?? "").trim();
        if (fallback) itemName = fallback;
        split = wholeSpec(spec);
      }
      // 成果物納品（請負・売買）の行は期間を持たせない。役務提供（準委任）と契約形式が読めない行は従来どおり期間を出す。
      const serviceRow = deliveryKindFor(contractFormFor(event.contractForm, condition.contractForm)) !== "DELIVERABLE";
      const row: Row = {
        // 分納は回ごとに成果物が違う。実績に書いてあればそれを使う。
        item_name: itemName,
        // 業務内容の本文。仕様の欄が無い条件は備考で代える。
        spec,
        description: spec,
        ...split,
        ...rewardBreakdown(condition, event, spec),
        deliverable_ownership: ownershipOf(condition),
        // この行の元になった発注書。条件をまたぐ検収書で行ごとに違う。
        order_no: orderNoFor(context, condition.id),
        condition_no: condition.conditionNo ?? null,
        // 畳むときのまとまりの単位と、まとめの品目名。紙には出ない。
        condition_id: condition.id ?? null,
        condition_name: condition.name ?? null,
        /** 元の実績。下書きの行に無い実績を足すときの照合に使う（A-117）。紙には出ない。 */
        event_id: event.id ?? null,
        // 元の予定が定期の回なら、同じ額の回は 1 行に畳む（発注書と同じ）。
        trigger_kind: event.triggerKind ?? null,
        // 名前は本番のひな形が差しているものに合わせる。inspected_quantity と
        // paid_date は検収書の本文が直接読む列で、別名では出ない。
        quantity: event.quantity ?? null,
        inspected_quantity: event.quantity ?? null,
        // 単価。条件が持っていればそれ、無ければ 金額 ÷ 数量。検収書の本文は
        // 単価を刷らないが、経理提出用の帳票がこの値を読む。空のままだと
        // 経理の単価の列が全部空欄になる。
        unit_price: unitPriceOf(condition.unitAmount, event.amount, event.quantity),
        // 契約種別・支払条件の欄には契約形式（請負・委任）を出す。実績 →
        // 予定 → 条件 の順に、書いてあるものを使う。
        payment_terms: contractFormFor(event.contractForm, condition.contractForm),
        // 役務提供期間。本文の「役務提供期間」がここを読む。実績に無ければ条件の契約期間（両端あるとき）。
        // ただし成果物納品の行（請負など）は期間ではなく納品日を出す（A-114）。契約期間を持つ請負の行が
        // 「2026/05/15〜2031/05/14」と期間で刷られ、納品日が読めなかった。
        term_start: serviceRow ? (event.serviceFrom ?? (condition.termStart && condition.termEnd ? condition.termStart : null)) : null,
        term_end: serviceRow ? (event.serviceTo ?? (condition.termStart && condition.termEnd ? condition.termEnd : null)) : null,
        // 定期払いの単位と、その回の区間（根拠の行「日額 × 日数」「◯〜◯ の分」に出す：calc-basis.ts）。
        // term_start は成果物の行では出さない（納品日を出す）ので、区間は別に持つ。
        period_unit: condition.periodUnit ?? null,
        period_unit_label: condition.periodUnitLabel ?? null,
        // 数量の単位（個・点・本・時間 など。条件明細の単位。行で直せる）。紙の数量の欄と根拠の行に出す。
        unit: condition.unitLabel ?? null,
        period_from: event.serviceFrom ?? null,
        period_to: event.serviceTo ?? null,
        delivery_date: event.occurredOn ?? null,
        inspection_date: event.inspectedOn ?? event.occurredOn ?? null,
        // 行を作ったときの実績の日付（A-119）。保存した行の日付がこれと同じなら人は触っていないので、
        // 実績を直したときに追従させる。違えば人が直した値なので残す。
        delivery_date_auto: event.occurredOn ?? null,
        inspection_date_auto: event.inspectedOn ?? event.occurredOn ?? null,
        payment_date: payOnFor(event, condition) ?? event.schedule?.dueOn ?? null,
        payment_date_auto: payOnFor(event, condition) ?? event.schedule?.dueOn ?? null,
        // 実績に支払が立っていれば、その期日が正（支払の期日を直せば検収書も追従する。作る順番は 実績 → 支払 → 検収書）。
        payment_date_from_payment: Boolean(event.paymentDueOn),
        paid_date: payOnFor(event, condition),
        amount_ex_tax: event.amount ?? 0,
        inspected_amount_ex_tax: event.amount ?? 0,
        // 予定額。ここと違えば「金額変更」として本文の変更履歴に出る。予定明細が
        // 無ければ、記録のときに確かめた条件どおりの額（A-030 の expected）で代える。
        ordered_amount_ex_tax: event.plannedAmount ?? event.expectedAmount ?? null,
        // 差分の記録。変更履歴の「理由」になる。
        changeNote: event.varianceNote ?? "",
        // 予定と額が違う行。画面の明細で「金額変更の理由」の欄を出す目印（本文は inspectionBlock が出し直す）。
        hasChange: hasAmountChange(event.plannedAmount ?? event.expectedAmount ?? null, event.amount ?? 0),
        tax_category: condition.taxCategory ?? "taxable",
        inspection_status: "now",
        calc_method: calcMethodOf(condition),
        reward_label: rewardLabelOf(condition)
      };
      return timeSettledLines(condition, event, row);
    // 畳んだ行は仕様に「全12回（毎月）…」が足されるので、まとめと本文を割り直す。
    })).map((line) => (line.folded ? { ...line, ...wholeSpec(line.spec) } : line));
  }
  // 実績を選んでいなければ、載せた条件を1本1行にする（手数料・経費は別の表）。
  // 以前は条件が1本のときしか行を作らず、委託料と実費の2本を載せると行が
  // 0 になってひな形の単票の枝（列の数が見出しと合わない古い行）に落ちていた。
  return ((context.conditions ?? []) as Ctx[])
    .filter((c) => !isSettlementKind(c.kind) && num(c.flatAmount) > 0)
    .map((condition) => ({
    item_name: condition.name ?? "",
    spec: specOf(condition),
    description: specOf(condition),
    // 白い欄は件名だけ。仕様は全文を灰色の行へ（実績から出す行と同じ形）。
    ...wholeSpec(specOf(condition)),
    ...rewardBreakdown(condition, {}, specOf(condition)),
    deliverable_ownership: ownershipOf(condition),
    order_no: orderNoFor(context, condition.id),
    condition_no: condition.conditionNo ?? null,
    quantity: null,
    inspected_quantity: null,
    // 単発の1行は数量を持たない。総額がそのまま単価にあたる（単価 0 で定額が付いていれば定額）。
    unit_price: unitPriceOf(condition.unitAmount, condition.flatAmount, 1) ?? condition.flatAmount,
    payment_terms: contractFormFor(condition.contractForm),
    // 納期。条件が持っていればそれ。無ければ契約期間の終了日に落ちる
    // （納期の置き場が無かったころの紙は、そこに入れてあった）。
    delivery_date: condition.deliveryDue ?? condition.termEnd ?? null,
    payment_date: null,
    paid_date: null,
    amount_ex_tax: condition.flatAmount,
    inspected_amount_ex_tax: condition.flatAmount,
    ordered_amount_ex_tax: condition.flatAmount,
    tax_category: condition.taxCategory ?? "taxable",
    inspection_status: "now",
    calc_method: calcMethodOf(condition),
    reward_label: rewardLabelOf(condition)
  }));
}

/**
 * 発注の明細を予定から組む。
 *
 * 発注書は「これから何回いくら払うか」を書く書類なので、行は予定明細
 * （condition_schedules）。予定を持たない条件は総額を1行にする。
 */
export function orderLinesFrom(context: Ctx): Row[] {
  const settlementIds = new Set(((context.conditions ?? []) as Ctx[])
    .filter((c) => isSettlementKind(c.kind)).map((c) => c.id));
  const schedules = ((context.schedules ?? []) as Ctx[]).filter((s) => !settlementIds.has(s.conditionId));
  if (schedules.length) {
    // 定期課金の回が続くところは1行に畳む（同じ内容の行が縦に並ばないように）。
    return foldPeriodicLines(schedules.map((s) => {
      const condition = (context.conditions ?? []).find((c: Ctx) => c.id === s.conditionId)
        ?? context.condition ?? {};
      return {
        item_name: s.label ?? condition.name ?? "",
        spec: specOf(condition),
        // 畳むときのまとまりの単位と、まとめの品目名。紙には出ない。
        condition_id: condition.id ?? null,
        condition_name: condition.name ?? null,
        // どの予定の回の行か。文書で直した支払日をその回へ書き戻す（documents/write-back.ts）。紙には出ない。
        schedule_id: s.id ?? null,
        // 定期の回（業務委託の「定期払い」）か。計算方式が単価×数量でも、定期の回は 1 行に畳む。
        trigger_kind: s.triggerKind ?? null,
        deliverable_ownership: ownershipOf(condition),
        // 本文は 数量×単価 を印字する。空だと「¥0」が出るので、1 × 金額 で置く。
        quantity: 1,
        unit_price: s.plannedAmount ?? 0,
        payment_terms: contractFormFor(s.contractForm, condition.contractForm),
        // 役務提供か成果物納品か。契約形式から既定を入れ、画面で選び直せる。
        delivery_kind: deliveryKindFor(contractFormFor(s.contractForm, condition.contractForm)),
        // 定期払いの回は、受け持つ役務提供期間を持つ。本文がそのまま差す。
        term_start: s.serviceFrom ?? null,
        term_end: s.serviceTo ?? null,
        delivery_date: s.dueOn ?? null,
        payment_date: s.payOn ?? null,
        amount_ex_tax: s.plannedAmount ?? 0,
        tax_category: condition.taxCategory ?? "taxable",
        calc_method: calcMethodOf(condition),
        reward_label: rewardLabelOf(condition),
        ...orderCalcExtras(condition, s.serviceFrom ?? null, s.serviceTo ?? null, s.plannedAmount ?? null)
      };
    }));
  }
  // 選んだ条件は、金額が決まっていなくても1行にする。
  //
  // 以前は「定額のある条件」だけを拾っていた。料率型・定期課金・単価型の条件は
  // 定額を持たないので1行も出ず、品目名も仕様も空のまま、金額 ¥0 の行だけが
  // 残る発注書になっていた。人がその条件を選んでいる以上、何を頼んだのかは
  // 紙に出さないといけない。金額が無いのは、フォームが「未入力」として出す。
  // 手数料・経費の条件は別の表（その他手数料・経費）に出す。品目に混ぜると
  // 同じ額が2回載る。
  return ((context.conditions ?? []) as Ctx[])
    .filter((c) => !isSettlementKind(c.kind))
    .map((c: Ctx) => ({
      item_name: c.name ?? "",
      spec: specOf(c),
      // 条件の id。利用許諾条件の表が「対象：No.1 原稿」と行番号で指すのに使う（A-075）。紙には出ない。
      condition_id: c.id ?? null,
      deliverable_ownership: ownershipOf(c),
      // 条件に個数があればそれを使う。無ければ「一式1」として出す。
      quantity: c.quantity ?? 1,
      unit: c.unitLabel ?? null,
      // 単価。条件の単価が 0 や空で定額が付いていれば 定額 ÷ 個数（割り切れなければ個数 1 として定額）。
      unit_price: unitPriceOf(c.unitAmount, c.flatAmount, c.quantity ?? 1)
        ?? (c.flatAmount !== null && c.flatAmount !== undefined ? c.flatAmount : 0),
      payment_terms: contractFormFor(c.contractForm),
      delivery_kind: deliveryKindFor(c.contractForm),
      term_start: c.termStart ?? null,
      term_end: c.termEnd ?? null,
      delivery_date: c.deliveryDue ?? c.termEnd ?? null,
      payment_date: null,
      // 定額があればそれ。単価建ての条件は 単価 × 個数。どちらも無ければ 0。
      amount_ex_tax: c.flatAmount
        ?? (c.unitAmount === null || c.unitAmount === undefined
              ? 0 : Number(c.unitAmount) * Number(c.quantity ?? 1)),
      tax_category: c.taxCategory ?? "taxable",
      calc_method: calcMethodOf(c),
      reward_label: rewardLabelOf(c),
      // 料率（発注書の対価の計算に「料率 5%」と出す。po-sheet.ts）。
      ...(c.ratePct === null || c.ratePct === undefined ? {} : { rate_pct: c.ratePct }),
      // レベニューシェアで初回にイニシャルを差し引かない約束（系列の選択。251）。発注書の支払期日の文言が変わる。
      ...(c.revenueInitialOffset === false ? { initial_offset: false } : {}),
      ...orderCalcExtras(c, c.termStart ?? null, c.termEnd ?? null, null)
    }));
}

/** 暦の日数（両端を含む）。読めなければ 0。 */
function calendarDaysOf(from: unknown, to: unknown): number {
  const a = Date.parse(`${String(from ?? "").slice(0, 10)}T00:00:00Z`), b = Date.parse(`${String(to ?? "").slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? Math.round((b - a) / 86400000) + 1 : 0;
}

/**
 * 発注書の行に足す、算定方式ごとの値（2026-12-01）。
 *   日額の定期払い（period_unit = day）… 数量を暦の日数、単位を「日」、単価を日額にする。発注書は「1日 ¥30,000 × 20日」と
 *     単価 × 数量 の形で出る（月額 × 回 ではない。po-sheet.ts の priceTypeOf）。金額は 日額 × 日数。
 *   時間精算 … 月間包括枠・超過単価・控除単価（対価の計算の欄に足す）。
 * planned は予定の回の額（日額 × 日数 になっているはず。割り切れないなら回の額を直してあるので、日額にしない）。
 */
function orderCalcExtras(condition: Ctx, from: unknown, to: unknown, planned: unknown): Row {
  const out: Row = { period_unit: condition.periodUnit ?? null, period_unit_label: condition.periodUnitLabel ?? null };
  if (condition.periodUnit === "day") {
    const days = calendarDaysOf(from, to);
    const total = planned === null || planned === undefined ? null : Number(planned);
    const daily = total !== null && days > 0 ? total / days : Number(condition.flatAmount);
    if (days > 0 && Number.isFinite(daily) && Number.isInteger(daily) && daily > 0) {
      Object.assign(out, { quantity: days, unit: "日", unit_price: daily, amount_ex_tax: daily * days });
    }
  }
  if (isTimeSettled(condition)) {
    Object.assign(out, { time_hours_included: condition.hoursIncluded ?? null,
      time_overage_unit: condition.overageUnitAmount ?? null, time_shortfall_unit: condition.shortfallUnitAmount ?? null });
  }
  return out;
}

/**
 * 税率（%）。条件の税区分から引く。
 * 手入力があればそれを優先する（軽減税率の例外を人が指定する場合）。
 */
export function taxRateFor(context: Ctx, manual: Record<string, unknown>): number {
  const typed = manual.taxRate ?? manual.tax_rate;
  if (typed !== undefined && typed !== null && String(typed).trim() !== "") {
    return Math.max(0, num(typed, 10));
  }
  const conditions = (context.conditions ?? []) as Ctx[];
  if (!conditions.length) return taxRatePercentFor(context.condition?.taxCategory);
  // 区分が混在するときは、いちばん高い率を全体の表示率にする。内訳は
  // taxBreakdown 側に区分ごとで出る（本文の「消費税(x%)」は1つしか出せない）。
  return Math.max(...conditions.map((c) => taxRatePercentFor(c.taxCategory)));
}

/** 振込先の1行表記。V1 の buildPurchaseOrderContext と同じ並び。 */
export function bankInfoLine(bank: Ctx | null | undefined): string {
  if (!bank) return "";
  const type = accountTypeLabel(bank.accountType);
  return [
    bank.bankName,
    bank.branchName,
    [type, bank.accountNumber].filter(Boolean).join(" "),
    bank.holderKana
  ].filter((v) => v !== null && v !== undefined && String(v).trim() !== "").join(" / ");
}

/**
 * 海外送金の振込先（A-051）。海外版の発注書の Bank Account 欄が使う。
 * 受取人名（BENEFICIARY_NAME）は英字の account_holder_name を優先し、無ければ名義カナ。
 * ACCOUNT_HOLDER は国内の書類で名義カナの別名として使われているので触らない。
 * 国内の口座では SWIFT などが空なので、本文の {{#if}} で出ない。
 */
export function overseasBankVars(bank: Ctx | null | undefined): Record<string, string> {
  const v = (x: unknown) => (x === null || x === undefined ? "" : String(x).trim());
  return {
    ACCOUNT_SCOPE: v(bank?.scope) || (bank ? "domestic" : ""),
    BENEFICIARY_NAME: v(bank?.holderName) || v(bank?.holderKana),
    ACCOUNT_HOLDER_NAME: v(bank?.holderName),
    SWIFT_BIC: v(bank?.swiftBic),
    SWIFT_CODE: v(bank?.swiftBic),
    IBAN: v(bank?.iban),
    ROUTING_NUMBER: v(bank?.routingNumber),
    BANK_COUNTRY: v(bank?.country),
    BANK_ADDRESS: v(bank?.address),
    BANK_CURRENCY: v(bank?.currency),
    INTERMEDIARY_BANK_NAME: v(bank?.intermediaryName),
    INTERMEDIARY_BANK_SWIFT: v(bank?.intermediarySwift)
  };
}

/** 通貨記号。本文は {{moneyUnit}}{{金額}} の形で差す。 */
export function moneyUnitFor(currency: string): string {
  return ({ JPY: "¥", USD: "$", EUR: "€", GBP: "£", CNY: "¥", TWD: "NT$", KRW: "₩" } as
    Record<string, string>)[String(currency).toUpperCase()] ?? `${currency} `;
}

/** 口座種別。DB は英字で持つが、書類に出すのは日本語。 */
export function accountTypeLabel(value: unknown): string {
  const key = String(value ?? "").trim().toLowerCase();
  if (!key) return "";
  return ({
    ordinary: "普通", futsu: "普通", "普通": "普通", "普通預金": "普通",
    checking: "当座", touza: "当座", "当座": "当座", "当座預金": "当座",
    savings: "貯蓄", "貯蓄": "貯蓄", "貯蓄預金": "貯蓄"
  } as Record<string, string>)[key] ?? String(value);
}

/**
 * ひな形ごとの計算ブロックを組む。
 *
 * 手入力が明細を持っているならそちらが正（人が直した明細を計算で消さない）。
 * 明細が1行でもあれば、金額は明細から計算して手入力より優先する。V1 と同じ
 * 規則：行があるのに手入力が勝つと、本文の表と合計がずれる。
 */
export function buildTemplateContext(
  templateKey: string, context: Ctx, manual: Record<string, unknown> = {},
  /**
   * 束縛の結果（項目に実際に入った値）。条件書のように「項目の値をそのまま
   * 本文の見出しに出す」ひな形は、手入力だけでは足りない（自動で埋まった
   * 契約書番号・発行日・許諾者名が本文で空になる）。渡さなければ手入力だけ見る。
   */
  bound: Record<string, unknown> = {}
): Record<string, unknown> {
  const bank = context.bank ?? null;
  const currency = String(context.condition?.currency ?? context.totals?.currency ?? "JPY");
  const common: Record<string, unknown> = {
    // 海外用の検収書は税を上乗せしない（金額は税込・内税）。条件の税区分によらず 0。
    taxRate: templateKey === INTL_INSPECTION_KEY ? 0 : taxRateFor(context, manual),
    /**
     * 本文だけが使う変数。field_schema に宣言が無いので束縛の経路に乗らず、
     * ここで入れないと本文が空になる。計算書は moneyUnit を31か所で差している。
     */
    moneyUnit: moneyUnitFor(currency),
    DOC_NO: context.document?.number ?? "",
    documentDate: context.document?.issuedOn ?? "",
    // 軽減税率の対象か。本文は識別マーク（※）の有無に使う。
    isReducedTax: String(context.condition?.taxCategory ?? "") === "reduced",
    BANK_INFO: bankInfoLine(bank),
    BANK_NAME: bank?.bankName ?? "",
    BRANCH_NAME: bank?.branchName ?? "",
    ACCOUNT_TYPE: accountTypeLabel(bank?.accountType),
    ACCOUNT_NUMBER: bank?.accountNumber ?? "",
    ACCOUNT_HOLDER_KANA: bank?.holderKana ?? "",
    ...overseasBankVars(bank)
  };

  if (INSPECTION_KEYS.has(templateKey)) {
    const block = inspectionBlock(context, manual, Number(common.taxRate));
    if (templateKey === INTL_INSPECTION_KEY) {
      const spanning = String(manual.parent_po_number ?? "").trim() ? undefined : spanningOrderNos(context);
      return { ...common, ...block, ...intlInspectionExtras(context, block), ...(spanning ? { parent_po_number: spanning } : {}) };
    }
    const ref = CONTRACT_REF_INSPECTION_KEYS.has(templateKey)
      ? withLegacyOrderNo(inspectionContractRef(context, manual), context, manual) : undefined;
    if (templateKey === SERVICE_COMPLETION_KEY) {
      const extras = serviceCompletionExtras(context, block, manual);
      const payOn = latePayOn(block, String(extras.sc_payment_date ?? ""));
      return { ...common, ...block, ...(ref ? { parent_po_number: ref } : {}), ...extras,
        ...(payOn ? { sc_payment_date: payOn, PAYMENT_DATE: payOn } : {}) };
    }
    const payOn = latePayOn(block, String(resolveLegacyVariable("PAYMENT_DATE", context) ?? ""));
    return { ...common, ...block, ...(ref ? { parent_po_number: ref } : {}),
      ...(payOn ? { PAYMENT_DATE: payOn, summaryPaymentDate: payOn } : {}) };
  }
  if (PURCHASE_ORDER_KEYS.has(templateKey)) {
    return { ...common, ...orderBlock(templateKey, context, manual) };
  }
  // 束縛の結果（bound）が手入力より先。束縛は変数ごとに「データ側を優先するか、
  // 手入力を優先するか」を決め終えている（基本契約名のように from のある変数は
  // データ側が勝つ）。ここで手入力を上に重ねると、その判断が覆り、前回の文書で
  // 覚えた手入力（「ライセンス基本契約書」）が選んだ基本契約を押しのけて紙に出る。
  // 束縛に無い名前（明細の配列・内部の _ 付き）は手入力のまま通す。
  if (isLicenseTermsTemplate(templateKey)) {
    return { ...common, ...licenseTermsPatch(context, { ...manual, ...bound }) };
  }
  // 出版許諾契約書（共著用）：料率は甲（共著者）の取り分で。相手先が自分も共著者なら相手先を受取人として組む。
  if (isPubCoauthorTemplate(templateKey)) {
    const pub = pubTermsPatch(coauthorContext(context), { ...manual, ...bound }, { v5: true });
    return { ...common, ...pub, ...coauthorPatch({ ...manual, ...bound }, pub) };
  }
  if (isPubTermsTemplate(templateKey)) {
    const pub = pubTermsPatch(context, { ...manual, ...bound }, { v5: isPubTermsV5(templateKey), keepOrder: isPubTermsMulti(templateKey) });
    // 画集（対象著作物明細方式）：欄（第三者権利・監修・送信時期・特約の箇条）と別紙の Rev.0 を足す。
    if (isPubCollectedTemplate(templateKey)) return { ...common, ...pub, ...collectedPatch(templateKey, { ...manual, ...bound }, pub) };
    return { ...common, ...pub };
  }
  if (isLicenseMasterV5Template(templateKey)) {
    return { ...common, ...licenseMasterV5Patch(context, { ...manual, ...bound }) };
  }
  // 業務委託基本契約書 r2：値は camelCase の新しい名前だけ足す（旧版の本文が使う名前は上書きしない）。
  if (isServiceMasterTemplate(templateKey)) {
    return { ...common, ...serviceMasterPatch(context, { ...manual, ...bound }) };
  }
  // ライセンス利用許諾基本契約書：契約期間（第8条）の文言。開始日・終了期日・予告期間・更新後の期間から組む。
  if (isLicenseMasterTemplate(templateKey)) {
    return { ...common, ...licenseMasterTermPatch({ ...manual, ...bound }) };
  }
  if (isSecondaryUseTemplate(templateKey)) {
    return { ...common, ...secondaryUsePatch(context, { ...manual, ...bound }) };
  }
  if (isIntlLicenseTemplate(templateKey)) {
    return { ...common, ...intlLicensePatch(templateKey, context, { ...manual, ...bound }) };
  }
  if (isSublicenseNoticeTemplate(templateKey)) {
    return { ...common, ...sublicenseNoticePatch(templateKey, context, { ...manual, ...bound }) };
  }
  // 変更合意書（報酬額の変更）。fee-amendment.ts
  if (isFeeAmendmentTemplate(templateKey)) {
    return { ...common, ...feeAmendmentPatch(context, { ...manual, ...bound }) };
  }
  if (isStatementTemplate(templateKey)) {
    const patch = royaltyStatementPatch(context, manual, Number(common.taxRate));
    // 詳細書類（別紙。現地の出版社・発売予定・印税率）。欄が「付ける」のときだけ出る。
    const values = { ...(patch ? { ...common, ...patch } : common), ...statementDetailPatch(context as Record<string, unknown>, manual) };
    // 「版」（第●版）を製品名の横に出す。本文は版を印字しないので値の側で付ける。
    return { ...values, ...editionPatch(values, manual.edition ?? common.edition) };
  }
  return common;
}

/**
 * 実績が載っている条件の定額の合計。予定明細が無い分割納品の「発注総額」に使う。
 * 実績を選んでいなければ、選んだ条件すべての定額。
 */
function conditionTotalFor(context: Ctx): number {
  const conditions = (context.conditions ?? []) as Ctx[];
  const events = (context.events ?? []) as Ctx[];
  const referenced = new Set(events.map((e) => Number(e.conditionId)));
  const target = referenced.size
    ? conditions.filter((c) => referenced.has(Number(c.id))) : conditions;
  return target.reduce((sum, c) => sum + num(c.flatAmount), 0);
}

/**
 * 検収書の明細の行（保存した行といまの実績を突き合わせたあとの形）。
 * 頭書きの納品日・検収日もこの行から出すので（A-119）、束縛の前にも同じ行が要る。
 */
export function inspectionLines(context: Ctx, manual: Record<string, unknown>): Row[] {
  const saved = rows(manual.delivery_line_items);
  const lines = saved.length ? saved : deliveryLinesFrom(context);
  // 下書きに保存した行は、作ったときの日付のまま。条件に繋がる行の納品日・検収日は、空のとき、または
  // 行を作ったときの実績の日付のまま（人が触っていない）なら、いまの実績から出し直す（A-119）。
  // 人が行で直した日付は残す（実績の日付で押しのけない）。役務提供期間も人が手で入れた値を残す。
  if (saved.length && (context.events ?? []).length) {
    const fresh = deliveryLinesFrom(context);
    const used = new Set<number>();
    for (const line of lines) {
      if (line.condition_id === null || line.condition_id === undefined) continue;
      const idx = fresh.findIndex((f, i) => !used.has(i) && Number(f.condition_id) === Number(line.condition_id));
      if (idx < 0) continue;
      used.add(idx);
      for (const k of ["delivery_date", "inspection_date", "payment_date"] as const) {
        const untouched = line[k] === null || line[k] === undefined || line[k] === ""
          || (line[`${k}_auto`] && line[k] === line[`${k}_auto`]);
        // 支払日は、実績に支払が立っていればその期日が正。行に古い日付が残っていても（支払を直す前に作った
        // 下書き。2029/07/31 のまま刷られていた）、支払の期日で出し直す。支払が無い行は納品日・検収日と同じ扱い。
        // 支払日は台帳が正：支払の期日 → 納品日からの既定 → 予定の支払日。行の日付が _auto と違うとき（人が行で
        // 打ち直した）だけ残す。_auto の無い古い下書きの行は、作ったときの値のまま＝人は触っていないので出し直す。
        const follow = k === "payment_date"
          && (fresh[idx].payment_date_from_payment === true || !line.payment_date_auto);
        if ((untouched || follow) && fresh[idx][k]) { line[k] = fresh[idx][k]; line[`${k}_auto`] = fresh[idx][`${k}_auto`]; }
      }
      // 役務提供期間は条件（契約形式・契約期間）と実績から引き直す（A-115）。行を直していても、請負の行に
      // 古い期間が残ったままだと納品日が出ない。人が期間を手で入れた行（実績に無い値）はそのまま。
      for (const k of ["term_start", "term_end"] as const) {
        // 人が行で直した期間（_typed。文書の画面の明細で入れた）は、実績・条件と違っていてもそのまま出す。
        if (line[`${k}_typed`]) continue;
        if (!fresh[idx][k] && line[k]) line[k] = null;
        else if (fresh[idx][k] && !line[k]) line[k] = fresh[idx][k];
      }
    }
    // 下書きの行を保存したあとに選んだ実績は、行が無いので紙に出なかった（A-117）。保存した行に
    // 対応しない実績の行を後ろに足す。載せたくない実績は「実績を選ぶ」で外す。
    // 手で組んだ明細（条件に繋がらない行がある）は触らない。
    const ledgerOnly = lines.every((l) => Number(l.condition_id) > 0);
    for (const [i, f] of fresh.entries()) {
      if (!ledgerOnly || used.has(i)) continue;
      const already = f.event_id !== null && f.event_id !== undefined
        && lines.some((l) => Number(l.event_id) === Number(f.event_id));
      if (!already) lines.push(f);
    }
  }
  return lines;
}

/**
 * 検収書なら、頭書きの納品日・検収日の元になる「今回検収する行」を文脈に添える（A-119）。
 * 頭書きは実績のいちばん遅い日付から出していて、明細の行の日付を見ていなかった。
 */
export function withInspectionLines(templateKey: string, context: Ctx, manual: Record<string, unknown>): Ctx {
  if (!INSPECTION_KEYS.has(templateKey)) return context;
  const now = inspectionLines(context, manual).filter((l) => String(l.inspection_status ?? "now") === "now");
  return now.length ? { ...context, inspectionLines: now } : context;
}

/**
 * 未払いの支払の遅延損害金を載せた検収書のお支払予定日。
 * 未払いの行は「この書面で払う日」まで数えるので、紙のお支払予定日もその日にする（支払期日のままだと、
 * 期日より後まで数えた遅延損害金と、期日に払うと書いた予定日が食い違う）。行の日付と、行の支払日（支払の期日）
 * のうち遅いほう。未払いの行が無ければ null（いままでどおり）。
 * 書いた値は計算した値なので、支払の期日（payments.due_on）へは書き戻さない（write-back は人が入れた値だけ）。
 */
function latePayOn(block: { late_fees?: LateFeeRow[]; delivery_line_items?: Row[] }, current: string): string | null {
  const ends = (block.late_fees ?? []).filter((r) => r.unpaid && r.end_on).map((r) => r.end_on!) ;
  if (!ends.length) return null;
  const own = (block.delivery_line_items ?? []).map((l) => String(l.payment_date ?? "").slice(0, 10))
    .concat(String(current).slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
  return [...ends, ...own].sort().at(-1) ?? null;
}

function inspectionBlock(context: Ctx, manual: Record<string, unknown>, taxRate: number) {
  const lines = inspectionLines(context, manual);
  // 手数料・経費は画面が条件から種を作って手入力として送ってくる。欄そのものが無い
  // （画面を通らない API や試算）ときだけ、条件から組む。空の配列は「消した」なので尊重する。
  const otherFees = manual.other_fees === undefined
    ? feeLinesFrom((context.conditions ?? []) as Ctx[]) : rows(manual.other_fees);
  const expenses = manual.expenses === undefined
    ? expenseLinesFrom((context.conditions ?? []) as Ctx[]) : rows(manual.expenses);
  // 遅延損害金：元本・日付・年率から計算し直した行。消費税はかけず、お支払額に足す（late-interest.ts）。
  const lateFees = lateRowsOf(manual[LATE_FEES_FIELD] === undefined
    ? lateFeeLinesFrom((context.conditions ?? []) as Ctx[]) : manual[LATE_FEES_FIELD]);
  const lateTotal = lateFees.reduce((s, r) => s + r.amount, 0);
  // 消費税の端数処理（書類ごとに人が選ぶ。既定は切り上げ）。発注書と 1 円ずれるときに合わせる。
  const rounding = taxRoundingOf(manual[TAX_ROUNDING_INPUT]);
  const source: Row = { delivery_line_items: lines, other_fees: otherFees, expenses, taxRate, taxRounding: rounding };
  const totals = computeInspectionTotals(source);
  const breakdown = inspectionTaxBreakdown(source);

  // 仕様は、いま入っている spec から出し直す（種の行を画面で直したとき、種に付いていた
  // spec_head が古いままにならないように）。白い欄は品目名だけ、仕様は全文を灰色の行へ。
  for (const line of lines) {
    if (line.spec !== undefined || line.description !== undefined) {
      Object.assign(line, wholeSpec(line.spec ?? line.description ?? ""));
    }
  }
  // 行の「発注番号」は画面で直せない自動の欄。画面で明細を直した行（手入力）は
  // 種を作った時点の番号のままなので、いまの文脈で出し直す。見出しの発注番号に
  // 人が打った番号（parent_po_number）があればそれ、無ければ 選んだ番号 → 条件の控え →
  // 作った発注書 → 単体契約 の順（orderNoFor）。手で足した行（条件の無い行）は触らない。
  const typedPoNo = String(manual.parent_po_number ?? manual.PARENT_PO_NUMBER ?? "").trim();
  for (const line of lines) {
    const auto = typedPoNo
      || (line.condition_id !== undefined && line.condition_id !== null ? orderNoFor(context, line.condition_id) : null);
    if (auto) line.order_no = auto;
  }
  const visible = lines.filter((l) => String(l.inspection_status ?? "now") !== "skip");
  const paid = visible.filter((l) => String(l.inspection_status ?? "") === "paid");
  const now = visible.filter((l) => String(l.inspection_status ?? "now") === "now");
  // 頭書きの契約種別：今回検収する行の契約形式を重複なく並べる（請負・準委任）。先頭の行だけ見ていた（A-118）。
  const contractFormSummary = distinctJoin(now.map((l) => l.payment_terms));

  // 進捗（検収率・検収済額・発注総額・未検収額）。予定額を持つ行から出す。
  //
  // 予定明細を作らずに分割で実績を入れていくと、行に予定額が無い。そのとき
  // 行の額を足すと発注総額＝検収済額になり、未検収額が常に 0 と出てしまう。
  // 予定額を1行も持たないなら、実績が載っている条件の定額の合計を発注総額にする。
  const lineAmount = (l: Row) => num(l.inspected_amount_ex_tax ?? l.amount_ex_tax ?? l.amount);
  const hasOrdered = visible.some((l) => Number.isFinite(num(l.ordered_amount_ex_tax, Number.NaN)));
  const orderedTotal = hasOrdered
    ? visible.reduce((sum, l) => {
        const ordered = num(l.ordered_amount_ex_tax, Number.NaN);
        return sum + (Number.isFinite(ordered) ? ordered : lineAmount(l));
      }, 0)
    : conditionTotalFor(context) || visible.reduce((sum, l) => sum + lineAmount(l), 0);
  const inspectedSoFar = [...paid, ...now].reduce((sum, l) => sum + lineAmount(l), 0);
  const progress = visible.length && orderedTotal > 0 ? {
    totalOrderAmountStr: yen(orderedTotal),
    inspectedAmountStr: yen(inspectedSoFar),
    pendingAmountStr: yen(Math.max(0, orderedTotal - inspectedSoFar)),
    inspectedPct: Math.min(100, Math.round((inspectedSoFar / orderedTotal) * 100))
  } : {};

  // 金額変更（予定との差）は本文の変更履歴に出す。理由は書けないので
  // 「（理由未記入）」のまま出す。黙って消すより残すほうがよい。
  // 変更の注記は行にも付ける。支払日ごとの表示は行の直下に出すため。
  for (const line of visible) {
    const ordered = num(line.ordered_amount_ex_tax, Number.NaN);
    const actual = lineAmount(line);
    const changed = Number.isFinite(ordered) && ordered !== actual;
    line.hasChange = changed;
    line.changeLabel = changed ? `支払対価 ¥${yen(ordered)} → ¥${yen(actual)}` : "";
    line.changeNote = changed ? String(line.changeNote ?? "") : "";
  }

  const changeLogs = now.flatMap((l) => {
    const ordered = num(l.ordered_amount_ex_tax, Number.NaN);
    const actual = lineAmount(l);
    if (!Number.isFinite(ordered) || ordered === actual) return [];
    return [{
      changedAt: String(context.document?.issuedOn ?? ""),
      fieldLabel: `${String(l.item_name ?? "明細")} 支払対価`,
      beforeValue: `¥${yen(ordered)}`,
      afterValue: `¥${yen(actual)}`,
      reason: String(l.changeNote ?? "").trim() || "（理由未記入）"
    }];
  });

  const taxableSubtotal = totals.deliveredExTax + totals.otherFeesExTax;
  const combinedTax = taxWithRounding(taxableSubtotal, taxRate, rounding);
  const taxableTotal = taxableSubtotal + combinedTax;

  // 明細が1行も無いときは、金額は手入力に任せる（単票フォールバック）。
  const lineTotals = lines.length ? {
    deliveredAmountStr: yen(totals.deliveredExTax),
    taxAmountStr: yen(totals.tax),
    totalAmountStr: yen(totals.totalIncTax),
    // 数値で欲しい本文もあるので両方出す。
    deliveredAmountExTax: totals.deliveredExTax,
    taxAmount: totals.tax,
    totalAmountIncTax: totals.totalIncTax
  } : {};

  return {
    ...lineTotals,
    ...progress,
    // 行ごとの算定方式と根拠の行（calc_label・basis_text）。検収書と役務提供完了通知書が同じ欄を読む（calc-basis.ts）。
    delivery_line_items: now.map(withCalcBasis),
    contract_form_summary: contractFormSummary,
    items: now.map(withCalcBasis),
    expenses,
    other_fees: otherFees,
    changeLogs,
    hasChangeLogs: changeLogs.length > 0,
    // 金額が当初から変わった検収書は、相手の確認（署名）欄を出す。変更履歴と同じ
    // 条件にしてあるので、履歴が出るのに署名欄が無い／その逆は起きない。
    needsSignature: changeLogs.length > 0,
    useGroupedInspection: paid.length > 0,
    paymentGroups: paid.length ? paymentGroups(paid, now, taxRate, context, rounding) : [],
    otherFeesTaxable: totals.otherFeesExTax > 0,
    hasSettlement: totals.hasSettlement,
    otherFeesTotalStr: yen(totals.otherFeesExTax),
    expensesTotalIncTaxStr: yen(totals.expensesIncTax),
    late_fees: lateFees,
    lateFeesTotal: lateTotal,
    lateFeesTotalStr: yen(lateTotal),
    taxableSubtotalExTaxStr: yen(taxableSubtotal),
    combinedTaxStr: yen(combinedTax),
    taxableTotalIncTaxStr: yen(taxableTotal),
    grandTotalPayableStr: yen(taxableTotal + totals.expensesIncTax + lateTotal),
    // 数でも出す（海外用は通貨コード付きで formatMoney に渡す）。
    grandTotalPayable: taxableTotal + totals.expensesIncTax + lateTotal,
    // 経理提出用の税区分内訳。列がある本文だけが使う。
    taxBreakdown: breakdown
  };
}

/**
 * 海外の書類の源泉の欄に出す税率の文（A-057）。約款 6.2・6.4 条と同じ規則で書く。
 *   非居住者で源泉あり … 「20.42% (Japanese domestic rate)」。条約の税率があれば、
 *                         書類を支払日までに受け取っていれば条約の税率、まだなら「受け取れば条約の税率」
 *   それ以外           … 空（本文は従来の案内を出す）
 */
export function withholdingRateTextEn(counterparty: Ctx | null | undefined, payOn?: string | null): string {
  if (counterparty?.withholding !== true || counterparty?.residency !== "non_resident") return "";
  const treaty = counterparty.treatyRatePct;
  const country = String(counterparty.residenceCountry ?? "").trim();
  const treatyName = country ? `the Japan–${country} tax treaty` : "the applicable tax treaty";
  if (treaty === null || treaty === undefined || !Number.isFinite(Number(treaty))) {
    return "20.42% (Japanese domestic rate for non-residents)";
  }
  const docsOn = String(counterparty.treatyDocsReceivedOn ?? "").slice(0, 10);
  const by = String(payOn ?? "").slice(0, 10);
  if (docsOn && (!by || docsOn <= by)) {
    return `${Number(treaty)}% under ${treatyName} (treaty application form and certificate of residence received)`;
  }
  return `20.42% (Japanese domestic rate); ${Number(treaty)}% under ${treatyName} if the treaty application form `
    + "and a certificate of residence are received before the payment date";
}

/**
 * 海外用の検収書（Acceptance Certificate）だけが使う値。
 * 通貨コード・源泉徴収の英語・自社と担当の英語表記・支払予定日・受入日。
 * 金額は inspectionBlock の値（税率 0 で組んであるので、そのまま税込の総額）。
 */
function intlInspectionExtras(context: Ctx, block: Record<string, unknown>) {
  const currency = String(context.condition?.currency ?? context.totals?.currency ?? "JPY");
  const withholding = context.condition?.counterparty?.withholding;
  const lines = rows(block.delivery_line_items);
  const paymentDate = aggregateItemDates(lines, "payment_date", true)
    || String(context.schedule?.payOn ?? "");
  const acceptedOn = aggregateItemDates(lines, "inspection_date", true)
    || String(context.document?.issuedOn ?? "");
  return {
    currency_code: currency,
    withholding_label: withholding === true ? "Applicable" : withholding === false ? "Not applicable" : "",
    withholding_rate_text: withholdingRateTextEn(context.condition?.counterparty, paymentDate),
    summaryPaymentDate: paymentDate,
    acceptanceDate: acceptedOn,
    ...companyEn(context.company ?? {}),
    ...staffEn(context.owner)
  };
}

/** 支払日ごとのまとまり。区切りごとに端数処理する（課税仕入れの時期が違う）。 */
function paymentGroups(paid: Row[], now: Row[], taxRate: number, context: Ctx, rounding: TaxRounding) {
  const build = (date: string, isPaid: boolean, lines: Row[]) => {
    const subtotal = lines.reduce((sum, l) =>
      sum + num(l.inspected_amount_ex_tax ?? l.amount_ex_tax ?? l.amount), 0);
    const tax = taxWithRounding(subtotal, taxRate, rounding);
    return {
      date, isPaid, taxRate,
      lines: lines.map((l) => ({
        item_name: l.item_name ?? "",
        spec: l.spec ?? "",
        delivery_date: l.delivery_date ?? "",
        amount_ex_tax: num(l.inspected_amount_ex_tax ?? l.amount_ex_tax ?? l.amount),
        hasChange: l.hasChange === true,
        changeLabel: l.changeLabel ?? "",
        changeNote: l.changeNote ?? "",
        // 業績連動のぶん。報酬計算書を別に作らず、この行の下に内訳を書く。
        // ここで拾わないと、人が明細に入れても本文まで届かない。
        deliverable_ownership: l.deliverable_ownership ?? "",
        calc_method: l.calc_method ?? "",
        reward_label: l.reward_label ?? "",
        rate_pct: l.rate_pct ?? "",
        base_price_label: l.base_price_label ?? "",
        formula_text: l.formula_text ?? ""
      })),
      subtotalStr: yen(subtotal),
      taxAmountStr: yen(tax),
      totalIncTaxStr: yen(subtotal + tax)
    };
  };
  const byDate = new Map<string, Row[]>();
  for (const line of paid) {
    const date = String(line.payment_date ?? line.paid_date ?? "").trim() || "（支払日未入力）";
    byDate.set(date, [...(byDate.get(date) ?? []), line]);
  }
  return [
    ...[...byDate.entries()].sort(([a], [b]) => a.localeCompare(b))
      .map(([date, lines]) => build(date, true, lines)),
    ...(now.length
      ? [build(String(now[0]?.payment_date ?? context.schedule?.payOn ?? ""), false, now)]
      : [])
  ];
}

/** 発注書の「利用許諾条件」の 1 行。台帳の許諾条件を紙の語に直す。 */
export interface LicenseTermRow {
  usage: string;
  fee: string;
  guarantee: string;
  term: string;
  scope: string;
  condition_no: string;
  /** この利用許諾料が対価を兼ねる明細（「対象：No.1 原稿、No.2 イラスト」。A-075）。無ければ空。 */
  covers: string;
  /** 印税対象外の短い言い方（「対象外：初版100部／2版以降1%」）。無ければ空。 */
  note: string;
  /** 載っている契約（「出版基本契約 AGR-… の個別契約」）。契約に載っていなければ空。 */
  contract: string;
  /** クレジット表記（A-076）。作品の表記を引用する条件は文書の日付時点の作品の表記。無ければ空。 */
  credit: string;
  /** この利用許諾料が対象とする明細の条件 id（covers の元）。r7 の明細が利用許諾条件の番号を指すのに使う。 */
  cover_ids?: number[];
  /** 許諾料の扱い（separate / included / free / in_lieu）。r7 の明細の「権利の帰属」に「報酬に利用許諾の対価を含む」を添える。 */
  fee_basis?: string;
  /** 別途のときの計算方法（lump／lump_royalty／royalty）。r7 の「計算の契機と支払」を書き分ける。 */
  fee_kind?: string;
}

/** 別途の利用許諾料の計算方法。料率と一括の額（定額の列）の両方があれば一括＋ロイヤリティ。 */
function feeKindOf(t: Ctx): "lump" | "lump_royalty" | "royalty" {
  const rate = t.ratePct !== null && t.ratePct !== undefined && Number(t.ratePct) > 0 && String(t.pricingModel) === "revenue_rate";
  const lump = t.flatAmount !== null && t.flatAmount !== undefined && Number(t.flatAmount) > 0;
  return rate && lump ? "lump_royalty" : lump && !rate ? "lump" : "royalty";
}

const compactDate = (value: unknown): string => {
  const m = String(value ?? "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}/${m[2]}/${m[3]}` : String(value ?? "");
};

/** 「2026-10-31」→「2026年10月31日」。日付でなければそのまま。 */
const jaDate = (value: unknown): string => {
  const m = String(value ?? "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}年${Number(m[2])}月${Number(m[3])}日` : String(value ?? "");
};

/**
 * 明細の日付のまとめ（aggregateItemDates の「A 〜 B (明細参照)」）を、1 ページ目の
 * 表に置く日本語にする。1 日なら「2026年10月31日」、幅があれば
 * 「2026年10月31日 〜 2026年11月30日（明細参照）」。
 * 海外版（en）は「October 31, 2026 – November 30, 2026 (see details)」。
 */
export function summarizeDates(aggregate: string, lang: "ja" | "en" = "ja"): string {
  const s = String(aggregate ?? "").trim();
  if (!s) return "";
  const m = s.match(/^(\S+)\s*[〜–]\s*(\S+)/);
  if (lang === "en") {
    return m ? `${formatDateEn(m[1])} – ${formatDateEn(m[2])} (see details)` : formatDateEn(s);
  }
  return m ? `${jaDate(m[1])} 〜 ${jaDate(m[2])}（明細参照）` : jaDate(s);
}

/** 海外版の書類に出す利用形態の英語。 */
export const USAGE_LABEL_EN: Record<string, string> = {
  in_house: "In-house manufacture & sale",
  sublicense: "Sublicense",
  oem: "Manufacture for third-party sale",
  pub_print: "Print publishing",
  pub_digital: "Digital publishing",
  pub_sub_print: "Translation sublicense (print)",
  pub_sub_digital: "Translation sublicense (digital)"
};


const moneyOf = (amount: unknown, currency: string, lang: "ja" | "en" = "ja"): string => {
  const n = Number(amount);
  if (!Number.isFinite(n)) return "";
  if (lang === "en") {
    const hasFraction = Math.abs(n % 1) > 1e-9;
    return `${currency || "JPY"} ${n.toLocaleString("en-US", { minimumFractionDigits: hasFraction ? 2 : 0, maximumFractionDigits: 2 })}`;
  }
  return currency === "JPY" || !currency ? `¥ ${yen(n)}` : `${currency} ${n.toLocaleString("ja-JP")}`;
};

/**
 * 利用許諾条件（成果物を受注者に留保する品目に付くもの）を、発注書の表の行にする。
 *
 * 料率・額は許諾料の扱い（A-048）で出し分ける。「業務委託報酬に含む」は
 * 追加の許諾料が 0 円という意味なので、率や額の代わりにその旨を書く。
 */
/** 利用許諾条件が対象とする明細の条件 id。無ければ項目ごと出さない（行の形を変えない）。 */
const coverIdsOf = (t: Ctx): { cover_ids?: number[] } => {
  const ids = ((t.covers ?? []) as unknown[]).map(Number).filter((n) => Number.isFinite(n) && n > 0);
  return ids.length ? { cover_ids: ids } : {};
};

export function licenseTermRows(context: Ctx, lang: "ja" | "en" = "ja", items: Row[] = []): LicenseTermRow[] {
  const en = lang === "en";
  // 並びは利用形態の定義順（自社製造・自社販売 → 再許諾 → … → 出版）。
  const order = (t: Ctx) => {
    const i = CONDITION_USAGE_TYPES.findIndex((u) => u.value === t.usageType);
    return i < 0 ? CONDITION_USAGE_TYPES.length : i;
  };
  const terms = [...((context.licenseTerms ?? []) as Ctx[])]
    .sort((a, b) => order(a) - order(b) || Number(a.id ?? 0) - Number(b.id ?? 0));
  // 対価を兼ねる明細（A-075）を「No.1 原稿」と行番号で指す。明細の行に条件 id があれば
  // その並びの番号、無ければ条件の名前だけ。
  const coversText = (t: Ctx): string => {
    const ids = ((t.covers ?? []) as unknown[]).map(Number).filter((n) => Number.isFinite(n) && n > 0);
    const names = ((t.coverNames ?? []) as unknown[]).map(String);
    if (!ids.length) return "";
    const labels = ids.map((id, i) => {
      const at = items.findIndex((r) => Number(r.condition_id) === id);
      const name = at >= 0 ? String(items[at].condition_name ?? items[at].item_name ?? names[i] ?? "") : (names[i] ?? "");
      return at >= 0 ? `No.${items[at].line_no ?? at + 1} ${name}`.trim() : name;
    }).filter(Boolean);
    if (!labels.length) return "";
    return en ? `Covers: ${labels.join(", ")}` : `対象：${labels.join("、")}`;
  };
  return terms.map((t) => {
    const currency = String(t.currency ?? "JPY");
    const basis = String(t.licenseFeeBasis ?? "separate");
    let fee: string;
    if (basis === "included") fee = en ? "License fee included in the service fee" : "利用許諾料は業務委託報酬に含む";
    else if (basis === "free") fee = en ? "Royalty-free" : "無償";
    else if (basis === "in_lieu" && t.ratePct !== null && t.ratePct !== undefined) {
      // 初版の利用許諾料は委託報酬として支払済み（A-077）。この料率は 2 版目以降・電子のもの。
      // 価格の基準（A-091）。卸価格なら「卸価格（KADOKAWA への供給価格）基準」と添える。
      const basisTag = priceBasisOf(t.priceBasis) === "supply"
        ? (en ? `, on the supply price${String(t.targetPartyName ?? "").trim() ? ` to ${String(t.targetPartyName).trim()}` : ""}`
              : `・${priceBasisText("supply", t.targetPartyName).replace("・税抜", "")}基準`)
        : "";
      // 初版分は制作報酬に充当し、上回った差額を初版の計算書で払う（2 版目以降はこの料率のとおり）。
      fee = en ? `${t.ratePct} % (first printing credited against the production fee${basisTag})` : `${t.ratePct} %（初版は制作報酬に充当${basisTag}）`;
    } else if (t.ratePct !== null && t.ratePct !== undefined && String(t.pricingModel) === "revenue_rate"
               && basis === "separate" && t.flatAmount !== null && t.flatAmount !== undefined && Number(t.flatAmount) > 0) {
      // 一括＋ロイヤリティ（別建て。両方払う）。料率の条件に一括の額を定額の列で持たせてある。
      fee = en ? `${t.ratePct} % + lump sum ${moneyOf(t.flatAmount, currency, "en")}` : `${t.ratePct} %＋一括 ${moneyOf(t.flatAmount, currency)}`;
    } else if (t.ratePct !== null && t.ratePct !== undefined && String(t.pricingModel) === "revenue_rate") {
      fee = `${t.ratePct} %`;
    } else if (String(t.pricingModel) === "unit_rate" && t.unitAmount !== null && t.unitAmount !== undefined) {
      fee = en ? `${moneyOf(t.unitAmount, currency, "en")} per unit` : `${moneyOf(t.unitAmount, currency)}／単位`;
    } else if (t.flatAmount !== null && t.flatAmount !== undefined && Number(t.flatAmount) > 0) {
      fee = moneyOf(t.flatAmount, currency, lang);
    } else if (t.ratePct !== null && t.ratePct !== undefined) {
      fee = `${t.ratePct} %`;
    } else fee = en ? "To be agreed separately" : "別途定める";
    const guarantee = basis === "separate"
      ? [t.mgAmount ? `MG ${moneyOf(t.mgAmount, currency, lang)}` : "",
         t.agAmount ? `AG ${moneyOf(t.agAmount, currency, lang)}` : ""].filter(Boolean).join(en ? " / " : "／") || "—"
      : "—";
    // 初版は明細の初版利用許諾料で支払済み（A-077）。紙の行（初版の算定の基礎を持つ 1 本）にだけ注記を出す。
    const baseNote = basis === "in_lieu" && !en && (t.firstEditionCopies || t.usageType === "pub_print")
      ? inLieuShortNote(t.royaltyExemptFirstCopies ?? null, t.royaltyExemptLaterPct ?? null,
                        ((t.coverNames ?? []) as unknown[]).length === 1 ? String((t.coverNames as unknown[])[0]) : null)
      : basis === "in_lieu" && !en && t.usageType === "pub_digital" ? "配信開始から適用" : "";
    // 再許諾の可否（A-079）。決めてある条件だけ出す（空なら書かない）。
    const subMode = sublicenseModeOf(t.sublicensable as boolean | null, t.sublicenseConsent as string | null);
    const subText = subMode
      ? (en ? `Sublicensing: ${subMode === "no" ? "not permitted" : subMode === "covered" ? "permitted (consent given)" : "permitted with prior consent"}`
            : `再許諾：${SUBLICENSE_LABEL[subMode]}`)
      : "";
    const note = [baseNote, subText].filter(Boolean).join(en ? " / " : "／");
    const term = t.termStart || t.termEnd
      ? (en
        ? `${t.termStart ? compactDate(t.termStart) : ""} – ${t.termEnd ? compactDate(t.termEnd) : "(no end date)"}`
        : `${t.termStart ? compactDate(t.termStart) : ""} 〜 ${t.termEnd ? compactDate(t.termEnd) : "（定めなし）"}`)
      : (en ? "No fixed term" : "期間の定めなし");
    const regions = ((t.regions ?? []) as string[]).filter(Boolean);
    const languages = ((t.languages ?? []) as string[]).filter(Boolean);
    const scope = en
      ? `${regions.length ? regions.join(", ") : "Worldwide"} / ${languages.length ? languages.join(", ") : "All languages"}`
      : `${regions.length ? regions.join("・") : "全世界"} ／ ${languages.length ? languages.join("・") : "全言語"}`;
    // 構成要素（パート。A-078）があれば「原稿（コアロジック）｜出版（紙）」。作品全体なら利用形態だけ。
    const partPrefix = t.partName
      ? (en ? `${t.partName} (${t.partRole === "core" ? "core" : "sub-component"}) | ` : `${t.partName}（${PART_ROLE_LABEL[(t.partRole as PartRole) ?? "sub"]}）｜`)
      : "";
    // 独占／非独占は常に出す（A-098）。空なら「独占性 未設定」と出して、条件で決めてもらう。
    const exclusivityText = en
      ? (t.exclusivity === "exclusive" ? " (exclusive)" : t.exclusivity === "non_exclusive" ? " (non-exclusive)" : " (exclusivity not set)")
      : (t.exclusivity === "exclusive" ? "（独占）" : t.exclusivity === "non_exclusive" ? "（非独占）" : "（独占性 未設定）");
    const usage = partPrefix + (en
      ? [USAGE_LABEL_EN[String(t.usageType)] ?? conditionUsageLabel(t.usageType) ?? String(t.name ?? ""), exclusivityText].join("")
      : [conditionUsageLabel(t.usageType) || (t.name ?? ""), exclusivityText].join(""));
    // 載っている契約。出版・再許諾の利用許諾は出版基本契約の個別契約として扱う（業務委託の基本契約とは別）。
    const agreementRef = [String(t.agreementNo ?? "").trim(), String(t.agreementTitle ?? "").trim()].filter(Boolean).join(" ");
    const contract = agreementRef
      ? (en ? `Individual contract under ${agreementRef}` : `${agreementRef} の個別契約`)
      : "";
    return { usage, fee, guarantee, term, scope, condition_no: String(t.conditionNo ?? ""),
             covers: coversText(t), note, contract, credit: String(t.creditNotice ?? "").trim(),
             ...coverIdsOf(t), fee_basis: basis, ...(basis === "separate" ? { fee_kind: feeKindOf(t) } : {}) };
  });
}

/**
 * 発注書の利用許諾条件の下に出すクレジット表記（A-076）。全部同じなら 1 行、利用形態ごとに
 * 違えば「出版（紙）：…／出版（電子）：…」。無ければ空（段落を出さない）。
 */
export function licenseCreditNotice(rows: LicenseTermRow[]): string {
  const withCredit = rows.filter((r) => r.credit);
  if (!withCredit.length) return "";
  const distinct = [...new Set(withCredit.map((r) => r.credit))];
  if (distinct.length === 1) return distinct[0];
  return withCredit.map((r) => `${r.usage}：${r.credit}`).join("／");
}

/**
 * 初版の利用許諾料を報酬として払う発注（A-077）の特約の文。発注書の SPECIAL_TERMS の既定値。
 *
 * 台帳の値（対価を兼ねる明細・初版の算定の基礎・2 版目以降の料率・支払期日・非加算・契約・
 * クレジット）から組む。in_lieu の利用許諾条件が無ければ空（特約を立てない）。人が欄で直したらそちらが勝つ。
 */
/**
 * 発注書の「対象」（初版の利用許諾料が対価を兼ねる明細）を、文書の手入力で選び直す（A-085）。
 *
 * 台帳の対応（condition_fee_covers）は条件の登録時に決まるが、発注書を組む段で
 * 「この行は対象、この行は別途の報酬」を人が切り替えたい。manual._inLieuCovers に
 * 条件 id の配列があれば、初版…支払済みの利用許諾条件すべての対象をそれに置き換える。
 * 文書に載っていない条件は落とす。無ければ台帳どおり。
 */
export function withManualCovers(context: Ctx, manual: Record<string, unknown>): Ctx {
  const raw = manual?._inLieuCovers;
  if (!Array.isArray(raw)) return context;
  const conditions = ((context.conditions ?? []) as Ctx[]);
  const ids = raw.map(Number).filter((n) => Number.isInteger(n) && n > 0 && conditions.some((c) => Number(c.id) === n));
  const names = ids.map((id) => String(conditions.find((c) => Number(c.id) === id)?.name ?? ""));
  const terms = ((context.licenseTerms ?? []) as Ctx[]).map((t) =>
    String(t.licenseFeeBasis) === "in_lieu" ? { ...t, covers: ids, coverNames: names } : t);
  return { ...context, licenseTerms: terms };
}

/**
 * 発注書の特約（発注台帳から出す紙）。自動で組む特約（初版の利用許諾料の発注）を先に、台帳の「本件業務の特約」を後に
 * 並べる。どちらか片方ならそれだけ。両方空なら空（紙に特約の枠を出さない）。
 */
export function orderSpecialTerms(auto: string, ledger: unknown): string {
  return [String(auto ?? "").trim(), String(ledger ?? "").trim()].filter(Boolean).join("\n\n");
}

export function inLieuSpecialTermsFor(context: Ctx): string {
  const terms = ((context.licenseTerms ?? []) as Ctx[]).filter((t) => String(t.licenseFeeBasis) === "in_lieu");
  if (!terms.length) return "";
  // 初版の算定の基礎を持つ 1 本（紙）。無ければ組めない。
  const head = terms.find((t) => t.firstEditionCopies && t.firstEditionPrice !== null && t.firstEditionPrice !== undefined
                                 && t.firstEditionRatePct !== null && t.firstEditionRatePct !== undefined) ?? null;
  if (!head) return "";
  const coveredIds = new Set(terms.flatMap((t) => ((t.covers ?? []) as unknown[]).map(Number)));
  const conditions = ((context.conditions ?? []) as Ctx[]);
  const covered = conditions.filter((c) => coveredIds.has(Number(c.id)));
  // 対象の明細が読めない（古い登録）なら、受注者帰属の委託料の行を対象とみなす。
  const deliverableRows = covered.length ? covered
    : conditions.filter((c) => c.kind === "service" && c.deliverableOwnership === "contractor");
  const amountOf = (c: Ctx) => Number(c.flatAmount
    ?? (c.unitAmount === null || c.unitAmount === undefined ? 0 : Number(c.unitAmount) * Number(c.quantity ?? 1))) || 0;
  const deliverables = deliverableRows.map((c) => ({ name: String(c.name ?? ""), amount: amountOf(c) }));
  // 算定の基礎は、対象の委託料の行が持っていればそちら（編集画面で直すのはこの行）。無ければ紙の利用許諾条件。A-091
  const basisRow = deliverableRows.find((c) => c.firstEditionCopies && c.firstEditionPrice !== null && c.firstEditionPrice !== undefined
                                               && c.firstEditionRatePct !== null && c.firstEditionRatePct !== undefined) ?? null;
  const src = basisRow ?? head;
  const priceBasis = priceBasisOf(src.priceBasis) ?? priceBasisOf(head.priceBasis);
  const partyName = String(head.targetPartyName ?? src.targetPartyName ?? "").trim() || null;
  // 支払期日は対象の行の予定明細（1 回・支払日）から。
  const payOn = ((context.schedules ?? []) as Ctx[])
    .find((s) => deliverableRows.some((c) => Number(c.id) === Number(s.conditionId)) && s.payOn)?.payOn ?? null;
  return inLieuSpecialTerms({
    deliverables,
    firstEdition: { price: Number(src.firstEditionPrice), copies: Number(src.firstEditionCopies),
                    ratePct: Number(src.firstEditionRatePct), exemptCopies: src.royaltyExemptFirstCopies ?? null,
                    priceBasis, partyName },
    provisionalAmount: deliverables.reduce((sum, d) => sum + d.amount, 0) || null,
    confirmWithinDays: head.confirmWithinDays ?? null,
    payOn: payOn ? String(payOn) : null,
    // 2 版目以降の式。パートごとに条件があっても、同じ利用形態・同じ率は 1 つにまとめる。
    laterRates: terms.filter((t) => t.ratePct !== null && t.ratePct !== undefined)
      .map((t) => ({ usageType: String(t.usageType ?? ""), ratePct: Number(t.ratePct),
                     priceBasis: priceBasisOf(t.priceBasis), partyName: String(t.targetPartyName ?? "").trim() || null }))
      .filter((r, i, all) => all.findIndex((x) => x.usageType === r.usageType && x.ratePct === r.ratePct) === i),
    laterExemptPct: head.royaltyExemptLaterPct ?? null,
    masterAgreement: head.agreementNo || head.agreementTitle
      ? { no: head.agreementNo ? String(head.agreementNo) : null, title: head.agreementTitle ? String(head.agreementTitle) : null }
      : null,
    creditNotice: terms.map((t) => String(t.creditNotice ?? "").trim()).find(Boolean) ?? null,
    // 再許諾の可否（A-079）。
    sublicense: sublicenseModeOf(head.sublicensable as boolean | null, head.sublicenseConsent as string | null),
    // 併せて締結する条件書（A-080）。どれかの許諾条件を載せた条件書があればそれ。
    companionDocument: terms.map((t) => companionOfTemplate(t.companionTemplateKey)).find(Boolean) ?? null,
    // 業務期間（対象の行の開始〜納期）と利用許諾の期間（紙の利用許諾条件の期間）。A-089
    servicePeriod: {
      start: deliverableRows.map((c) => String(c.termStart ?? "")).filter(Boolean).sort()[0] ?? null,
      end: deliverableRows.map((c) => String(c.deliveryDue ?? c.termEnd ?? "")).filter(Boolean).sort().at(-1) ?? null
    },
    licensePeriod: { start: head.termStart ? String(head.termStart) : null, end: head.termEnd ? String(head.termEnd) : null }
  });
}

/**
 * 海外版の発注書の From（Purchaser）。設定の英語表記（nameEn / addressEn / repEn /
 * telIntl）があればそれで PARTY_A_* を置き換える。空なら日本語の値をそのまま
 * 使う（何も返さない＝束縛の値が残る）。
 */
export function companyEn(company: Record<string, unknown>): Record<string, string> {
  const pick = (key: string) => String(company[key] ?? "").trim();
  const out: Record<string, string> = {};
  if (pick("nameEn")) { out.PARTY_A_NAME = pick("nameEn"); out.COMPANY_NAME = pick("nameEn"); }
  if (pick("addressEn")) { out.PARTY_A_ADDRESS = pick("addressEn"); out.COMPANY_ADDRESS = pick("addressEn"); }
  if (pick("repEn")) { out.PARTY_A_REP = pick("repEn"); out.COMPANY_REP = pick("repEn"); }
  // 国際表記の欄が空でも、国内の電話番号を +81 に直して出す。
  if (pick("telIntl")) out.COMPANY_TEL = pick("telIntl");
  else if (pick("tel")) out.COMPANY_TEL = toInternationalPhone(pick("tel"));
  return out;
}

/**
 * 海外版の From の担当（部署・氏名・電話）。担当者マスタの英語表記があればそれ
 * （A-049）。電話は国内表記のまま登録してあるので、紙にするときだけ国際表記
 * （+81-3-…）に直す。すでに + で始まっていればそのまま。
 */
export function staffEn(owner: Record<string, unknown> | null | undefined): Record<string, string> {
  const pick = (key: string) => String(owner?.[key] ?? "").trim();
  const out: Record<string, string> = {};
  if (pick("nameEn")) out.STAFF_NAME = pick("nameEn");
  if (pick("departmentEn")) out.STAFF_DEPARTMENT = pick("departmentEn");
  if (pick("phone")) out.STAFF_PHONE = toInternationalPhone(pick("phone"));
  return out;
}

/** 明細の値の重複を除いて「／」で繋ぐ。1 ページ目の発注概要の 1 行に使う。 */
const distinctJoin = (values: unknown[]): string =>
  [...new Set(values.map((v) => String(v ?? "").trim()).filter(Boolean))].join("／");

function orderBlock(templateKey: string, context0: Ctx, manual: Record<string, unknown>) {
  const intl = templateKey === "intl_purchase_order";
  // 対象の選び直し（A-085）。利用許諾条件の表の「対象」と仮計算の印に効く。
  const context = withManualCovers(context0, manual);
  // 海外版は行の契約種別（請負 など）も英語で刷る。英語で書いてあればそのまま。
  const rawItems = rows(manual.items).length ? rows(manual.items) : orderLinesFrom(context);
  const lang: "ja" | "en" = intl ? "en" : "ja";
  // 役務提供の行には提供期間の文（period_text）を足す。本文の明細がそれを差す。
  const items = withPeriodText(intl
    ? withRecurringPayText(
        rawItems.map((r) => (r.payment_terms ? { ...r, payment_terms: contractFormEn(r.payment_terms) } : r)),
        new Map(((context.conditions ?? []) as Ctx[]).map((c) => [Number(c.id), String(c.paymentTerms ?? "")])))
    : rawItems, lang);
  const period = orderPeriodSummary(items, lang);
  const otherFees = rows(manual.other_fees);
  const expenses = rows(manual.expenses);
  const totals = purchaseOrderTotals({ items, other_fees: otherFees });
  const deliveryDate = aggregateItemDates(items, "delivery_date", intl);
  const paymentDate = aggregateItemDates(items, "payment_date", intl);
  // 空文字は「無い」として次の列を見る（?? だと "" が拾われて 0 になる。画面の
  // 行は欄を空文字で持つので、amount にだけ額がある行の合計が 0 と出ていた）。
  const expensesTotalIncTax = expenses.reduce((sum, e) =>
    sum + num(pickRow(e, "amount_inc_tax", "amount")), 0);
  // 1 ページ目の発注概要（行数が決まった表）。明細は 2 ページ目からなので、
  // 件数・契約種別・帰属先・支払条件はここで 1 行にまとめる。
  const ownerships = [...new Set(items.map((r) => String(r.deliverable_ownership ?? "").trim()).filter(Boolean))];
  const hasContractorOwned = ownerships.includes("受注者") || ownerships.includes("contractor");
  // 明細の並びを渡す（利用許諾条件の表が対象の行を「No.1 原稿」と指す。A-075）。
  const licenseTerms = licenseTermRows(context, lang, items);
  // 初版の利用許諾料を報酬として払う発注（A-077）：対象の行は仮計算額なので、本文が報酬名の後ろに
  // 「（仮計算。確定は特約第3項）」と書けるよう行に印を付け、表面の確定額にも注記を出す。
  const provisionalIds = new Set(((context.licenseTerms ?? []) as Ctx[])
    .filter((t) => String(t.licenseFeeBasis) === "in_lieu")
    .flatMap((t) => ((t.covers ?? []) as unknown[]).map(Number)));
  for (const r of items) if (provisionalIds.has(Number(r.condition_id))) r.provisional = true;
  const provisionalNote = items.some((r) => r.provisional)
    ? (intl ? "Rows marked “provisional” are production fees fixed at the estimated amount and will not be reduced. If the first-printing license fee turns out higher, the difference is paid as a license fee on the first-printing royalty statement. "
            : "「仮計算額」と記した行の制作報酬は、見込みの額で確定し、減額しません。初版の利用許諾料が上回ったときは、その差額を利用許諾料として初版の計算書で支払います。")
    : "";
  const paymentTermsSummary = distinctJoin(((context.conditions ?? []) as Ctx[])
    .filter((c) => !isSettlementKind(c.kind)).map((c) => c.paymentTerms));
  const ownershipEn = (v: string) => (v === "受注者" || v === "contractor" ? "Contractor"
    : v === "発注者" || v === "orderer" ? "Purchaser" : v);
  const withholding = context.condition?.counterparty?.withholding;
  const currency = String(context.condition?.currency ?? context.totals?.currency ?? "JPY");
  return {
    items,
    other_fees: otherFees,
    expenses,
    items_count: items.length,
    other_fees_count: otherFees.length,
    expenses_count: expenses.length,
    contract_form_summary: intl
      ? contractFormEn(distinctJoin(items.map((r) => r.payment_terms)))
      : distinctJoin(items.map((r) => r.payment_terms)),
    ownership_summary: intl
      ? (ownerships.length > 1 ? "Purchaser / Contractor (see details)" : ownershipEn(ownerships[0] ?? ""))
      : ownerships.length > 1 ? "発注者・受注者（明細参照）"
      : ownershipLabelOf(ownerships[0]) ?? ownerships[0] ?? "",
    has_contractor_owned: hasContractorOwned,
    payment_terms_summary: paymentTermsSummary,
    // 役務提供の行があれば提供期間で書く（「October 20 – 25, 2026」）。無ければ納期のまとめ。
    delivery_summary: period?.summary ?? summarizeDates(deliveryDate, lang),
    // 1 ページ目の見出し。空なら本文の既定（納期（または役務提供期間））。
    delivery_heading: period?.heading ?? "",
    payment_summary: summarizeDates(paymentDate, lang),
    // 海外版だけが使う値。通貨コード（JPY 246,000 と書く）と源泉徴収の英語、
    // 自社の英語表記（設定の 会社名（英語）など。空なら日本語のまま）。
    ...(intl ? {
      currency_code: currency,
      withholding_label: withholding === true ? "Applicable" : withholding === false ? "Not applicable" : "",
      withholding_rate_text: withholdingRateTextEn(context.condition?.counterparty,
        /^\d{4}-\d{2}-\d{2}$/.test(paymentDate) ? paymentDate : null),
      ...companyEn(context.company ?? {}),
      ...staffEn(context.owner)
    } : {}),
    // 利用許諾条件（A-048）。受注者帰属の品目があるのに台帳に無ければ、本文は
    // 「利用許諾の条件は別途定める」と 1 行で出す（黙って空にしない）。
    license_terms: licenseTerms,
    license_terms_missing: hasContractorOwned && !licenseTerms.length,
    // クレジット表記（A-076）。表の下の段落。無ければ空で段落が出ない。
    license_credit_notice: licenseCreditNotice(licenseTerms),
    provisional_note: provisionalNote,
    itemsSubtotalExTax: totals.itemsSubtotalExTax,
    otherFeesTotal: totals.otherFeesTotal,
    // 明細も手数料も無い発注書は総額を手入力する運用が残っている。
    // 行があるときだけ計算値で上書きする。
    ...(items.length || otherFees.length ? { grandTotalExTax: totals.grandTotalExTax } : {}),
    // r7 の紙の組み立て（明細＝品目×欄、共通の条件、未定の欄の要約。docs/v3-outsourcing-orders.md §6.1）。
    // 国内版だけ。r6 以前の本文は使わない（差しても害はない）。
    ...(intl ? {} : { po7: po7For(items, context, manual, licenseTerms) }),
    // 海外向けの発注書を発注台帳から出すとき（orders.intl）：未定の事項・確定や変更の印・補充と変更の書面（intl-po-sheet.ts）。
    // 台帳を通さない海外発注書には付けない（ひな形は ipo が無ければこれまでどおりに描く）。
    ...(intl && manual._orderLedger ? { ipo: ipoFor(items, currency, manual) } : {}),
    expensesTotalIncTax,
    expensesTotalIncTaxStr: yen(expensesTotalIncTax),
    itemsSubtotalExTaxStr: yen(totals.itemsSubtotalExTax),
    otherFeesTotalStr: yen(totals.otherFeesTotal),
    grandTotalExTaxStr: yen(totals.grandTotalExTax),
    summaryDeliveryDate: deliveryDate,
    summaryPaymentDate: paymentDate,
    ...(intl ? { summaryCompletionDate: deliveryDate } : {}),
    DELIVERY_DATE: deliveryDate,
    PAYMENT_DATE: paymentDate
  };
}

/**
 * 発注書 r7 の po7。支払日は手入力（PAYMENT_DAY）が先、無ければ相手先の法人・個人で既定
 * （個人は翌月20日、法人は翌月末日）。適用される法令も手入力が先で、無ければ個人はフリーランス法、
 * 法人は中小受託取引適正化法を仮に置く（相手の資本金・従業員数は台帳に無いので、法務が確かめて直す）。
 */
function ipoFor(items: Row[], currency: string, manual: Record<string, unknown>) {
  const text = (v: unknown) => String(v ?? "").trim();
  const opens = Array.isArray(manual._orderOpen) ? manual._orderOpen as Row[] : [];
  return buildIntlPoSheet(items, {
    currency,
    revision: manual._revision && typeof manual._revision === "object" ? manual._revision as Row : null,
    overall: OVERALL_KEYS.map(({ key }) => {
      const open = opens.find((o) => o.key === key);
      return { key, value: text(manual[key]), open: open ? { reason: text(open.reason), due: text(open.due) } : null };
    }),
    supersedes: manual._supersedes && typeof manual._supersedes === "object"
      ? { documentNo: text((manual._supersedes as Row).documentNo) || null, issuedOn: text((manual._supersedes as Row).issuedOn) || null } : null,
    mailRule: { cc: text(manual._orderMailCc) },
    inspectionRule: text(manual.INSPECTION_RULE), receiptPlace: text(manual.RECEIPT_PLACE), aiPolicy: text(manual.AI_POLICY),
    revisionCount: text(manual.REVISION_COUNT_INCLUDED),
    noticeNote: text(manual.NOTICE_TERMS), noticeContacts: rows(manual.notice_contacts)
  });
}

/** 発注書の 1 ページ目「発注の内容」に出す発注全体の欄（発注台帳の ORDER_FIELDS の未定にできる欄と同じキー）。 */
const OVERALL_KEYS = [{ key: "OVERALL_DUE", label: "全体の校了予定" }, { key: "SPEC_ANNEX", label: "別紙仕様書" }];

function po7For(items: Row[], context: Ctx, manual: Record<string, unknown>, licenses: LicenseTermRow[] = []) {
  const kind = context.condition?.counterparty?.kind;
  const text = (v: unknown) => String(v ?? "").trim();
  return buildPoSheet(items, {
    payDay: text(manual.PAYMENT_DAY) || defaultPayDay(kind),
    receiptPlace: text(manual.RECEIPT_PLACE),
    inspectionRule: text(manual.INSPECTION_RULE),
    aiPolicy: text(manual.AI_POLICY),
    applicableLaw: text(manual.APPLICABLE_LAW) || (text(kind) === "individual" ? LAW_FREELANCE : LAW_TORITEKI),
    noticeNote: text(manual.NOTICE_TERMS),
    noticeContacts: rows(manual.notice_contacts),
    kind: text(manual.ORDER_KIND),
    licenses: withTriggers(licenses, (context.licenseTerms ?? []) as Ctx[]),
    revision: manual._revision && typeof manual._revision === "object" ? manual._revision as Row : null,
    // 連絡の方法（発注台帳から出す紙だけ。CC 先は発注台帳のアラートの設定の mailCc。orders/service.ts が _orderMailCc で渡す）。
    mailRule: manual._orderLedger ? { cc: text(manual._orderMailCc) } : null,
    // 外部ディレクターへの発注（発注台帳の orders.kind = director。orders/service.ts が _director で渡す）。
    director: manual._director ? { scope: text(manual.DIRECTOR_SCOPE) } : null,
    // 差し替え元（既存の発注書から起こした台帳の第 1 版。orders/service.ts が _supersedes で渡す）。
    supersedes: manual._supersedes && typeof manual._supersedes === "object"
      ? { documentNo: text((manual._supersedes as Row).documentNo) || null, issuedOn: text((manual._supersedes as Row).issuedOn) || null } : null,
    // 1 ページ目を詰めて組む（発注台帳。収まらないときだけ orders/service.ts が _compact で渡す）。
    compact: manual._compact === true,
    // 発注全体の欄（発注台帳。未定は _orderOpen に理由と予定日）。
    overall: OVERALL_KEYS.map(({ key, label }) => {
      const open = (Array.isArray(manual._orderOpen) ? manual._orderOpen as Row[] : []).find((o) => o.key === key);
      return { label, value: text(manual[key]), open: open ? { reason: text(open.reason), due: text(open.due) } : null };
    })
  });
}

/**
 * 利用許諾条件の行に、計算の契機（イベント式・時限式）と周期・利用形態・支払条件を添える。
 * 判定は計算書の台帳と同じ（royalty/ledger-service.ts の timingOf：決済の型 → statement_timing → 利用形態）。
 * 行と元の条件は条件番号で当てる（番号が無ければ対象の明細で当てる）。
 */
function withTriggers(rows: LicenseTermRow[], terms: Ctx[]) {
  return rows.map((row) => {
    const t = terms.find((x) => row.condition_no && String(x.conditionNo ?? "") === row.condition_no)
      ?? terms.find((x) => (row.cover_ids ?? []).length
        && JSON.stringify(((x.covers ?? []) as unknown[]).map(Number)) === JSON.stringify(row.cover_ids));
    if (!t) return row;
    return {
      ...row,
      trigger: timingOf(t.statementTiming, t.usageType, t.settlementMode),
      cycle: String(t.settlementCycle ?? "").trim(),
      usage_type: String(t.usageType ?? "").trim(),
      payment_terms: String(t.paymentTerms ?? "").trim()
    };
  });
}

/**
 * ひな形ごとの文案。長文の欄を、条件から組み立てた文で先に埋めておく。
 *
 * 計算（buildTemplateContext）と違って、人が直したらそちらが勝つ。台帳の値
 * ではなく下書きなので、いつもと違うことを書く余地を残す。
 */
export function suggestionsFor(
  templateKey: string, context: Ctx, bound: Record<string, unknown> = {}
): Record<string, unknown> {
  if (isLicenseTermsTemplate(templateKey)) return licenseTermsSuggestions(context, bound);
  if (isPubTermsTemplate(templateKey)) return pubTermsSuggestions(context, bound, { v5: isPubTermsV5(templateKey) });
  // ライセンス利用許諾基本契約書の契約期間：契約の記録（開始日・満了日・予告・更新の単位）→ 締結日から 5 年。
  if (isLicenseMasterTemplate(templateKey)) return licenseMasterTermSuggestions(context, bound);
  // 発注書・検収書の本文は、明細の外（見出しのあたり）でも料率と帰属先を差している。
  // 条件が1件に決まるときは台帳から引ける。ここを空のまま出すと「料率 ％」だけが
  // 残った紙になる。ひな形が from を持っていればそちらが勝つ。
  if (INSPECTION_KEYS.has(templateKey) || PURCHASE_ORDER_KEYS.has(templateKey)) {
    // 発注書の署名欄。承諾署名欄（受注者だけが署名）を出し、発注署名欄（発注者
    // も署名）は出さないのが普通の形。V2 のひな形は両方の既定が「あり」で、
    // CSV で欄を空にしたまま作ると両方の署名欄が刷られた。人が欄で決めれば
    // そちらが勝つ（手入力が先）。
    const signDefaults = PURCHASE_ORDER_KEYS.has(templateKey)
      ? { SHOW_SIGN_SECTION: true, SHOW_ORDER_SIGN_SECTION: false } : {};
    // 利用許諾料で払う発注（A-075）の特約。台帳から組んだ文を既定にする。人が欄に書いていればそちら。
    // 発注台帳から出す紙（2026-12-05）：台帳の「本件業務の特約」は _orderSpecialTerms で来る。自動の特約の後ろに続けて
    // 両方を載せる（台帳に書くと自動の特約が消えていた）。
    const specialTerms = PURCHASE_ORDER_KEYS.has(templateKey) && !String(bound.SPECIAL_TERMS ?? "").trim()
      ? orderSpecialTerms(inLieuSpecialTermsFor(withManualCovers(context, bound)), bound._orderSpecialTerms) : "";
    const inLieuDefaults = specialTerms ? { SPECIAL_TERMS: specialTerms } : {};
    const condition = singleCondition(context) ?? context.condition;
    if (!condition) return { ...signDefaults, ...inLieuDefaults };
    const reward = rewardLabelOf(condition);
    return {
      ...signDefaults,
      ...inLieuDefaults,
      calc_method: calcMethodOf(condition),
      ...(ownershipOf(condition) ? { deliverable_ownership: ownershipOf(condition) } : {}),
      ...(reward ? { reward_label: reward } : {}),
      ...(condition.ratePct === null || condition.ratePct === undefined
        ? {} : { rate_pct: condition.ratePct })
    };
  }
  return {};
}

/**
 * ひな形ごとの警告。決定する前に画面に出す。
 *
 * 出版の条件書は、載せられない条件明細（料率でない・媒体が無い）を黙って
 * 落とさず名指しする。差し込みの空欄（documentWarnings）とは別の種類なので、
 * ここで足す。発行は止めない。
 */
export function templateWarnings(templateKey: string, context: Ctx, manual: Record<string, unknown> = {}): Warning[] {
  const base = templateWarningsBase(templateKey, context, manual);
  // 計算書の詳細書類を「付ける」にしたのに、実績に許諾先（OUT 条件）が無い：別紙は出ない。
  if (isStatementTemplate(templateKey) && statementDetailOn(manual)
      && !(Array.isArray(context.releaseDetails) && context.releaseDetails.length)) {
    return [...base, { kind: "other", message: "詳細書類を「付ける」にしていますが、この計算書の実績に許諾先（OUT 条件）がありません。"
      + "別紙は出ません。実績で許諾したアウト条件を選ぶか、詳細書類を「付けない」にしてください" }];
  }
  return base;
}

function templateWarningsBase(templateKey: string, context: Ctx, manual: Record<string, unknown> = {}): Warning[] {
  if (isLicenseMasterTemplate(templateKey)) {
    const filled = Object.fromEntries(Object.entries(manual).filter(([, v]) => String(v ?? "").trim() !== ""));
    const values = { ...licenseMasterTermSuggestions(context, filled), ...filled };
    const bad = badTermMonths(manual.TERM_MONTHS)
      ? [`契約期間（か月）は 1 以上の整数の月数で入れてください（"${String(manual.TERM_MONTHS)}"）。年なら 12 を掛けた月数（5年 → 60）`] : [];
    // 終了期日を直接入れたときは、月数はその終了期日に使われない。食い違っていれば知らせる。
    const typedMonths = termMonthsOf(manual.TERM_MONTHS);
    const term = licenseMasterTermOf(values);
    const ignored = typedMonths && String(manual.CONTRACT_END ?? "").trim() && term.lengthMonths !== typedMonths
      ? [`終了期日を直接入れているので、契約期間（${typedMonths}か月）は使っていません。月数から計算するなら終了期日を空にしてください`] : [];
    return [...bad, ...ignored, ...licenseMasterTermProblems(term)].map((message) => ({ kind: "other" as const, message }));
  }
  const version = termsVersionWarnings(templateKey, context);
  if (isSecondaryUseTemplate(templateKey)) return secondaryUseWarnings(context, manual);
  if (isIntlLicenseTemplate(templateKey)) return intlLicenseWarnings(templateKey, context, manual);
  if (isSublicenseNoticeTemplate(templateKey)) return sublicenseNoticeWarnings(templateKey, context, manual);
  if (isFeeAmendmentTemplate(templateKey)) return feeAmendmentWarnings(context, manual);
  if (isPubCoauthorTemplate(templateKey)) {
    const values = pubTermsPatch(coauthorContext(context), manual, { v5: true });
    return [...version, ...pubTermsWarnings(context, templateKey), ...coauthorWarnings(context, values)];
  }
  if (isPubCollectedTemplate(templateKey)) {
    const values = pubTermsPatch(context, manual, { v5: true });
    return [...version, ...pubTermsWarnings(context, templateKey), ...collectedWarnings(templateKey, manual, values)];
  }
  if (isPubTermsTemplate(templateKey)) {
    return isPubTermsMulti(templateKey)
      ? [...version, ...pubTermsWarnings(context, templateKey), ...pubTermsMultiWarnings(context, manual)]
      : [...version, ...pubTermsWarnings(context, templateKey)];
  }
  if (version.length) return version;
  // 出版の計算書（本文に要約／別紙に明細）は、出版（紙・電子）の条件の実績だけを載せる。
  // それ以外の条件を載せると本文が空のまま出るので、ひな形を選び直してもらう。
  if (templateKey === "royalty_statement_pub") {
    const lines = Array.isArray(manual.rs_bundle_lines) ? manual.rs_bundle_lines as Array<Record<string, unknown>> : [];
    const isPub = (l: Record<string, unknown>) => l.media === "紙" || l.media === "電子";
    if (lines.length && !lines.some(isPub)) {
      return [{ kind: "other", message: "このひな形（出版・本文に要約／別紙に明細）は、出版（紙・電子）の条件の計算書です。"
        + "載せた条件は出版の利用形態ではないので、本文が空のまま出ます。ひな形を「利用許諾料計算書」に替えるか、条件明細の利用形態を出版（紙／電子）にしてください" }];
    }
    const others = lines.filter((l) => !isPub(l));
    if (others.length) {
      return [{ kind: "other", message: `出版でない条件の行が ${others.length} 行あります（${[...new Set(others.map((l) => String(l.conditionName ?? "")).filter(Boolean))].slice(0, 3).join("・")}）。`
        + "このひな形の本文と合計には出版（紙・電子）の行だけが出ます。別の計算書に分けてください" }];
    }
    return [];
  }
  if (templateKey === "intl_purchase_order") return intlCompanyWarnings(context);
  if (INSPECTION_KEYS.has(templateKey)) {
    return inLieuInspectionViolations(context, manual).map((v) => ({
      kind: "other" as const,
      message: `${v.name}：検収金額 ¥${v.inspected.toLocaleString("ja-JP")} が発注書の仮計算額 ¥${v.ordered.toLocaleString("ja-JP")} を下回っています。初版の利用許諾料で払う行は仮計算額が下限（特約第3項。減額しない）。金額を直すか、発注書の訂正版を先に起こしてください`
    }));
  }
  return [];
}

/** V5 の個別条件書（著作物利用許諾基本契約書V5 の条を指す）。 */
const V5_TERMS_KEYS = new Set(["individual_license_terms_v5", "pub_license_terms_v5", "pub_license_terms_v5_annex", "pub_collected_terms_v5"]);
/** V5 より前の個別条件書（旧基本契約の下で使うもの）。 */
const LEGACY_TERMS_KEYS = new Set(["individual_license_terms_v3", "individual_license_terms_v4",
  "pub_license_terms_v3", "pub_license_terms_v3_annex", "pub_license_terms_multi"]);

/**
 * 個別条件書と基本契約の版の組み合わせ。V5 の条件書は基本契約V5 の条（第3条第5項の事業別条項など）を指すので、
 * 旧基本契約の下や基本契約なしでは条文の参照先が無い。逆に基本契約V5 の下で旧版の条件書を出すと事業別条項が抜ける。
 * 発行は止めない（人が選び直す）。
 */
export function termsVersionWarnings(templateKey: string, context: Ctx): Warning[] {
  const master = contextMasterAgreement(context) as Ctx | null;
  if (V5_TERMS_KEYS.has(templateKey)) {
    if (!master) {
      return [{ kind: "other", message: "基本契約が選ばれていません。V5 の個別条件書は著作物利用許諾基本契約書V5 の下で使います。"
        + "先に基本契約V5 を作るか、契約を選んでください" }];
    }
    if (master.isV5Master !== true) {
      return [{ kind: "other", message: `基本契約「${String(master.title ?? master.no ?? "")}」は基本契約V5（著作物利用許諾基本契約書V5）ではありません。`
        + "V5 の個別条件書は基本契約V5 の条を指すので、旧基本契約の相手先には従来の条件書（出版はV3、ボードゲームはV4）を使ってください" }];
    }
  }
  if (LEGACY_TERMS_KEYS.has(templateKey) && master?.isV5Master === true) {
    return [{ kind: "other", message: "基本契約が著作物利用許諾基本契約書V5 です。事業別条項の入った V5 の個別条件書"
      + "（出版：個別利用許諾条件書V5（出版）、ボードゲーム：個別利用許諾条件書V5（ボードゲーム））を使ってください" }];
  }
  return [];
}

/**
 * 検収書の減額ガード（A-100）。初版の利用許諾料で払う行（報酬名が初版利用許諾料、または in_lieu の
 * 利用許諾条件の対象の行）は、発注書の仮計算額が下限（特約第3項）。検収金額がそれを下回る行を返す。
 * 発注額は検収の行の ordered（予定の額）、無ければ条件の定額。どちらも無ければ確かめない。
 */
export function inLieuInspectionViolations(context: Ctx, manual: Record<string, unknown> = {}):
  Array<{ conditionId: number; name: string; ordered: number; inspected: number }> {
  const conditions = ((context.conditions ?? []) as Ctx[]);
  const covered = new Set(((context.licenseTerms ?? []) as Ctx[])
    .filter((t) => String(t.licenseFeeBasis) === "in_lieu")
    .flatMap((t) => ((t.covers ?? []) as unknown[]).map(Number)));
  const inLieu = (c: Ctx) => String(c.rewardLabel ?? "").trim() === IN_LIEU_REWARD_LABEL || covered.has(Number(c.id));
  const saved = rows(manual.delivery_line_items);
  const lines = saved.length ? saved : deliveryLinesFrom(context);
  const out: Array<{ conditionId: number; name: string; ordered: number; inspected: number }> = [];
  for (const l of lines) {
    if (String(l.inspection_status ?? "now") !== "now") continue;
    const id = Number(l.condition_id);
    if (!Number.isFinite(id) || id <= 0) continue;
    const c = conditions.find((x) => Number(x.id) === id);
    if (!c || !inLieu(c)) continue;
    const ordered = num(l.ordered_amount_ex_tax, Number.NaN);
    const floor = Number.isFinite(ordered) ? ordered : num(c.flatAmount, Number.NaN);
    const inspected = num(l.inspected_amount_ex_tax ?? l.amount_ex_tax ?? l.amount, Number.NaN);
    if (!Number.isFinite(floor) || !Number.isFinite(inspected)) continue;
    if (inspected < floor) out.push({ conditionId: id, name: String(l.item_name ?? c.name ?? ""), ordered: floor, inspected });
  }
  return out;
}

/**
 * 海外版の発注書で、自社と担当者の英語表記が無いところ。設定と担当者マスタに
 * 一度入れれば、以後の海外版はすべて英語で出る。入れていないと日本語のまま
 * 紙に出るので、決める前に気づけるように出す。
 */
export function intlCompanyWarnings(context: Ctx): Warning[] {
  const company = (context.company ?? {}) as Record<string, unknown>;
  const owner = (context.owner ?? null) as Record<string, unknown> | null;
  const blank = (v: unknown) => !String(v ?? "").trim();
  const out: Warning[] = [];
  const missing = [
    blank(company.nameEn) ? "会社名（英語）" : "",
    blank(company.addressEn) ? "住所（英語）" : "",
    blank(company.repEn) ? "代表者（英語）" : ""
  ].filter(Boolean);
  if (missing.length) {
    out.push({ kind: "company",
      message: `自社の ${missing.join("・")} が未設定です。海外版の From（Purchaser）が日本語のまま出ます。`
        + "運用 › 設定 › 自社情報 に一度入れれば、以後の海外版はすべて英語で出ます" });
  }
  if (owner) {
    const staffMissing = [
      blank(owner.nameEn) && /[぀-ヿ一-鿿]/.test(String(owner.name ?? "")) ? "氏名（英語）" : "",
      blank(owner.departmentEn) && /[぀-ヿ一-鿿]/.test(String(owner.department ?? "")) ? "部門（英語）" : ""
    ].filter(Boolean);
    if (staffMissing.length) {
      out.push({ kind: "staff",
        message: `担当者「${String(owner.name ?? "")}」の ${staffMissing.join("・")} が未設定です。`
          + "取引先・担当 › 担当者 の「直す」で入れれば、以後の海外版は英語で出ます" });
    }
  }
  return out;
}
