import { DomainError } from "../core/errors.js";
import { LUMP_METHOD_LABEL, usageBundleLines, type BundleLine } from "../documents/royalty-patch.js";
import { SHARE_TOTAL_PPM, viaText } from "./shares.js";
import { toMajor, toMinor } from "./economics.js";
import { unitPriceLabel } from "./usage-type.js";
import type { CalculationPreview } from "./statement-service.js";
import { withholdingFor } from "./tax.js";

/**
 * 束ねた計算書の1枚ぶん。
 *
 * 作品ひとつに取引モデルが何本もある（自社製造・自社販売、再許諾…）とき、
 * 相手先に出す計算書は1枚で、中は条件ごとの内訳になる。V1・V2 は
 * rs_bundle という手入力の表でこれをやっていて、印字のたびに計算し直して
 * いた。V3 は条件ごとの試算（＝データベースに入る金額）をそのまま印字する。
 *
 * ここは印字用の行に直すだけ。計算は statement-service が持つ。
 */

const fmtYen = (value: number) => new Intl.NumberFormat("ja-JP").format(Math.round(value));

/** 何を根拠に計算したかの見出し。V1 の methodLabel と同じ言い回し。 */
export function methodLabelOf(preview: CalculationPreview): string {
  const model = preview.condition.pricingModel;
  if (model === "unit_rate") return "製造数量ベース";
  if (model === "fixed") return "定額";
  if (model === "subscription") return "定期課金";
  return preview.events.some((e) => e.eventType === "sublicense_receipt")
    ? "サブライセンス受領ベース" : "売上報告ベース";
}

/**
 * 根拠額（税抜・主単位）。料率なら報告売上、数量ベースなら 有償数量×基準価格。
 * どちらでもない条件は、根拠と実額が同じものとして総額を置く。
 */
export function basisAmountOf(preview: CalculationPreview): number {
  const { currency, pricingModel, unitAmount } = preview.condition;
  if (pricingModel === "revenue_rate") {
    return toMajor(preview.reported.salesInput ?? 0,
                   preview.reported.intakeCurrency ?? currency);
  }
  if (pricingModel === "unit_rate") {
    const quantity = Number(preview.reported.quantity ?? 0);
    const sample = Number(preview.reported.sampleQuantity ?? 0);
    return Math.max(0, quantity - sample) * unitAmount;
  }
  return preview.fee.gross_ex_tax;
}

/** その行がどう出たのかの但し書き。金額だけ並んでいても検算できない。 */
export function basisNoteOf(preview: CalculationPreview): string {
  const notes: string[] = [];
  if (preview.period) notes.push(`算定期間 ${preview.period}`);
  if (preview.condition.pricingModel === "unit_rate") {
    const quantity = Number(preview.reported.quantity ?? 0);
    const sample = Number(preview.reported.sampleQuantity ?? 0);
    // 単価（条件の基準価格。主単位で持っている）も出す。「基準価格」だけでは紙から検算できない。
    const price = preview.condition.unitAmount
      ? unitPriceLabel(toMinor(preview.condition.unitAmount, preview.condition.currency), preview.condition.currency) : "";
    notes.push(`${Math.max(0, quantity - sample).toLocaleString("ja-JP")}個 × 基準価格${price ? ` ${price}` : ""}`);
  }
  if (preview.fee.mg_floor_applied) notes.push(`MG適用 +${fmtYen(preview.fee.mg_topup_this_time)}`);
  if ((preview.fee.fee_credit_offset_this_time ?? 0) > 0) {
    notes.push(`制作報酬充当 −${fmtYen(preview.fee.fee_credit_offset_this_time ?? 0)}`);
  }
  if (preview.fee.ag_offset_this_time > 0) {
    notes.push(`AG充当 −${fmtYen(preview.fee.ag_offset_this_time)}`);
  }
  if (preview.events.length) notes.push(`実績 ${preview.events.length} 件`);
  return notes.join("・");
}

/**
 * 1枚の計算書に載せる行。
 *
 * 利用形態の付いた実績は、実績1件が1行になる（前金と後金、再許諾と自社販売で
 * 料率も相手も違うので、条件で1行にまとめると内訳が消える）。
 * 利用形態の無い実績は、これまでどおり条件1本で1行。
 *
 * 入口が2つある（条件の画面から直接／文書作成フォームから）。ここを通さないと
 * 片方の入口だけ明細の作りが変わり、同じ実績から違う紙が出る。
 */
export function bundleLinesFor(preview: CalculationPreview): BundleLine[] {
  const usage = preview.events.filter((e) => e.usageType);
  if (usage.length) return usageBundleLines(usage);
  // 出版の実績（行ごとに切り捨て）は、実績 1 件が 1 行（報告月 × 書店 × 作品）。
  if (preview.events.length && preview.events.every((e) => e.amount !== null && e.amount !== undefined)) {
    return eventBundleLines(preview);
  }
  return [bundleLineFrom(preview)];
}

/** 実績の備考「…｜版元 ○○」から版元（電子書籍売上の取込が付ける）。無ければ null。 */
const publisherOfEventNote = (note: string | null | undefined): string | null => {
  const m = String(note ?? "").match(/｜版元 ([^｜]+)/);
  return m ? m[1]!.trim() : null;
};

/** 実績ごとに額の出ている計算（出版の印税）を、実績 1 件 1 行にする。 */
export function eventBundleLines(preview: CalculationPreview): BundleLine[] {
  const c = preview.condition;
  const currency = c.currency;
  // 出版の一括払いの回（248）。料率の条件でも、回の金額をそのまま払う（算定基礎額 × 100%）。
  // 出版（紙・電子）で計算方式が「定額」の条件も一括（244 の「一括」は計算方式を定額にする）。
  const lump = Boolean(preview.reported?.lumpFee)
    || (c.pricingModel === "fixed" && preview.events.some((e) => mediaLabel(e.conditionUsageType) !== null));
  return preview.events.map((e) => ({
    conditionId: c.id,
    eventId: e.eventId,
    contractTitle: c.agreementTitle ?? "",
    contractNumber: c.agreementNo ?? c.conditionNo ?? "",
    conditionName: e.productName ?? c.name,
    methodLabel: lump ? LUMP_METHOD_LABEL : methodLabelOf(preview),
    salesJpy: toMajor(e.basis, currency),
    // 一括の利用料（定額）は料率を掛けない。算定基礎額 × 100% ＝ 支払額 として出す（0% と出さない）。
    ratePct: lump || c.pricingModel === "fixed" ? 100 : e.ratePct ?? c.ratePct,
    paymentJpy: toMajor(e.amount ?? 0, currency),
    ...shareOf(preview),
    // 一括の回は期間を持たない（期間の欄に回の名前が入っている）ので「対象期間」を付けない。
    basisNote: [e.period && e.period !== e.basisNote ? `対象期間 ${e.period}` : "", storeOfNote(e.note), e.basisNote ?? ""].filter(Boolean).join("・"),
    occurredOn: e.occurredOn ?? null,
    quantity: Number(e.quantity ?? 0) > 0
      ? Math.max(0, Number(e.quantity ?? 0) - Number(e.sampleQuantity ?? 0)) : null,
    // 出版の計算書（royalty_statement_pub）の要約・別紙に使う。
    workTitle: e.workTitle ?? null,
    media: mediaLabel(e.conditionUsageType),
    unitPrice: e.unitAmount === null || e.unitAmount === undefined ? null : toMajor(e.unitAmount, currency),
    store: storeOfNote(e.note) || null,
    // 版元：取込の備考（電子書籍の売上）→ 条件の対象の許諾先 → 刊行物の版元が 1 社ならそれ。
    publisher: publisherOfEventNote(e.note) ?? c.publisher ?? null,
    period: e.period ?? null
  }));
}

/** 受取人宛て（共著の取り分）の試算なら、行に取り分を持たせる（額は取り分を掛けたもの）。 */
function shareOf(preview: CalculationPreview): { sharePct?: number; payeeName?: string; viaNote?: string } {
  const p = preview.payee;
  if (!p || !p.sharePpm) return {};
  const viaNote = p.via?.length ? viaText(p.via) : undefined;
  // 許諾者経由で全員分を預かる（100%）なら、取り分は掛けない（「16%×100%」と出さない）。
  if (p.sharePpm >= SHARE_TOTAL_PPM) return viaNote ? { viaNote } : {};
  return { sharePct: p.sharePpm / 10000, payeeName: p.name ?? "", ...(viaNote ? { viaNote } : {}) };
}

/** 出版の利用形態 → 紙に出す媒体名。出版でなければ空。 */
export function mediaLabel(usageType: string | null | undefined): string | null {
  if (usageType === "pub_digital") return "電子";
  if (usageType === "pub_print") return "紙";
  return null;
}

/** 取込の備考「電子書籍売上取込 2026-03｜BOOKWALKER（PC）｜…」から書店名。 */
function storeOfNote(note: string | null | undefined): string {
  const m = String(note ?? "").match(/^電子書籍売上取込 [^｜\s]+｜([^｜]*)/);
  return m ? m[1].trim() : "";
}

export function bundleLineFrom(preview: CalculationPreview): BundleLine {
  const c = preview.condition;
  return {
    conditionId: c.id,
    contractTitle: c.agreementTitle ?? "",
    contractNumber: c.agreementNo ?? c.conditionNo ?? "",
    conditionName: c.name,
    methodLabel: methodLabelOf(preview),
    salesJpy: basisAmountOf(preview),
    ratePct: c.ratePct,
    paymentJpy: preview.fee.actual_ex_tax,
    ...shareOf(preview),
    basisNote: basisNoteOf(preview),
    occurredOn: preview.occurredOn ?? null,
    quantity: Number(preview.reported.quantity ?? 0) > 0
      ? Math.max(0, Number(preview.reported.quantity ?? 0)
                  - Number(preview.reported.sampleQuantity ?? 0)) : null,
    publisher: c.publisher ?? null,
    // 出版の計算書（royalty_statement_pub）の要約・別紙に使う。条件 1 本で 1 行にまとめた行にも持たせる
    // （単価 × 部数の紙出版など、実績ごとの行にならない条件。持たせないと出版の計算書の本文が空になる）。
    ...pubFieldsOf(preview)
  };
}

/**
 * 条件 1 本で 1 行にまとめた行の、出版の欄（作品名・媒体・単価・期間）。出版（紙・電子）の条件でなければ何も足さない。
 * 媒体と作品名は、載せた実績が持っている条件の利用形態・作品から引く（実績の無い試算では分からないので足さない）。
 */
function pubFieldsOf(preview: CalculationPreview): Partial<BundleLine> {
  const media = mediaLabel(preview.events.map((e) => e.conditionUsageType).find(Boolean));
  if (!media) return {};
  const titles = [...new Set(preview.events.map((e) => String(e.workTitle ?? "").trim()).filter(Boolean))];
  const c = preview.condition;
  return {
    media,
    workTitle: titles.length === 1 ? titles[0]! : null,
    unitPrice: c.pricingModel === "unit_rate" && c.unitAmount ? c.unitAmount : null,
    // 実績が 1 日だけのときの「2026-09-30〜2026-09-30」は 1 つにする。
    period: String(preview.period ?? "").replace(/^(.+)〜\1$/, "$1") || null
  };
}

export interface BundleTotals {
  currency: string;
  /** 主単位。印字用。 */
  basis: number;
  netExTax: number;
  tax: number;
  totalIncTax: number;
  withholdingTax: number;
  netTransfer: number;
  /** 最小通貨単位。支払を立てるときはこちら。 */
  netMinor: number;
}

/**
 * 束ねの合計。
 *
 * 通貨と相手先が混ざったものは束ねない。1枚の計算書は1社に出す1通貨の紙で、
 * 混ぜると合計が意味を持たなくなる。消費税は条件ごとの税区分が違いうるので、
 * 総額に税率を掛けず、条件ごとの税額を足す。
 */
export function bundleTotals(previews: CalculationPreview[]): BundleTotals {
  if (!previews.length) throw new DomainError("VALIDATION", "条件を1件以上選んでください");
  const currencies = [...new Set(previews.map((p) => p.condition.currency))];
  if (currencies.length > 1) {
    throw new DomainError("VALIDATION",
      `通貨の違う条件は1枚にまとめられません（${currencies.join("・")}）`);
  }
  // 宛先で見る。共著の取り分の計算書は受取人宛てで、受取人が自分の条件（相手先＝自分）と
  // 共著者の条件（相手先＝共著者）の両方に取り分を持つと、条件の相手先は混ざるが宛先は 1 人。
  // 相手先で見ていたので、互いに受取人になっている共著者 2 人の計算書が出なかった（2026-10）。
  const parties = [...new Set(previews.map((p) => p.payee?.partyId ?? p.condition.counterpartyId).filter((x) => x !== null))];
  if (parties.length > 1) {
    throw new DomainError("VALIDATION", "相手先の違う条件は1枚にまとめられません");
  }
  const sum = (pick: (p: CalculationPreview) => number) =>
    previews.reduce((total, p) => total + pick(p), 0);
  // 源泉は支払 1 回（＝紙 1 枚）の税込合計に掛ける（支払の側 createFromStatementDocument と同じ）。
  // 条件ごとに切り捨ててから足すと、条件が多いほど紙が支払より数円少なくなった（2026-10）。
  const perCondition = sum((p) => p.payment.withholdingTax);
  const withheld = previews.find((p) => p.payment.withholdingEnabled);
  const withholdingTax = withheld
    ? withholdingFor(sum((p) => p.fee.actual_ex_tax) + sum((p) => p.fee.tax_amount), true,
                     withheld.payment.withholdingParty ?? null).amount
    : perCondition;
  return {
    currency: currencies[0],
    basis: sum(basisAmountOf),
    netExTax: sum((p) => p.fee.actual_ex_tax),
    tax: sum((p) => p.fee.tax_amount),
    totalIncTax: sum((p) => p.fee.total_inc_tax),
    withholdingTax,
    netTransfer: sum((p) => p.payment.netTransfer) + perCondition - withholdingTax,
    netMinor: sum((p) => p.amounts.netMinor)
  };
}
