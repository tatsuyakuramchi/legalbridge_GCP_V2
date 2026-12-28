import { dateStr, inTransaction, type Queryable, type Transactable } from "../core/db.js";
import { blockingPayments } from "../payments/blocking.js";
import { DomainError, translate } from "../core/errors.js";
import { ConditionScheduleService, type ScheduleLine } from "./schedule-service.js";
import { CONDITION_KINDS_BY_MATTER } from "../matters/link-service.js";
import { recordAudit } from "../core/audit.js";
import { ConditionRepository } from "./repository.js";
import { allocateNumber } from "../core/numbering.js";
import { roundAmount } from "../core/rounding.js";
import { readContractForm } from "./contract-form.js";
import type { ConditionScope, LicenseFeeBasis } from "../core/model.js";
import { PUB_MEDIA_LABEL, pubMediaOf, type PubMedia } from "../core/pub-media.js";
import { conditionNameFor, serviceConditionNameFor, withSerial } from "./naming.js";
import { autoRenewBlocksTermRewrite } from "./renewal.js";
import { conditionUsageLabel, isSublicensingUsage, pubMediaOfUsage, usageOfPubMedia,
         type ConditionUsageType } from "../core/condition-usage.js";
import { hasViaColumn, validateShareInput } from "../royalty/shares.js";
import { normalizeSettlementRule, type SettlementCycle, type SettlementMode } from "./settlement-mode.js";
import { normalizeTimeSettlement } from "./time-settlement.js";
import { IN_LIEU_REWARD_LABEL, firstEditionBasisText, firstEditionFee, withinSixtyDays, type PriceBasis, type SublicenseMode } from "./royalty-in-lieu.js";
import { partRoleOf, type PartRole } from "../core/part-role.js";
import { DIGITAL_CYCLE_DEFAULTS, digitalPaymentTerms, readDigitalCycle, settlementCycleOf, type DigitalCycle, type PayDay } from "./pub-digital-cycle.js";

/**
 * 出版（紙・電子）の作者の条件（取得・利用許諾）は独占区分が要る（純粋関数）。条件書の一覧の紙・電子の欄に「—」で出てしまうため、
 * 画面からの登録・編集・まとめて直すで、空のままでは保存しない（CSV の取込・台帳の内部の書き換えは止めない）。
 * 翻訳版・グッズ等の再許諾（出版の再許諾）は別の条件明細で、一覧の欄には出ないので要らない。問題が無ければ null。
 */
export function pubExclusivityProblem(c: { direction?: unknown; kind?: unknown; usageType?: unknown; exclusivity?: unknown }): string | null {
  const pub = ["pub_print", "pub_digital"].includes(String(c.usageType ?? ""));
  if (!pub || c.direction !== "in" || c.kind !== "license") return null;
  return c.exclusivity === "exclusive" || c.exclusivity === "non_exclusive" ? null
    : "出版の条件は独占・非独占を選んでください（条件書の一覧に「—」で出てしまいます）";
}

/** 出版の条件（作品1点＝紙・電子）。createPublishingSet の入力。 */
export interface PublishingTerms {
  /** 料率（%）。11 は 11%。 */
  ratePct: number;
  exclusivity?: "exclusive" | "non_exclusive" | null;
  /** この媒体だけの支払条件。共通の paymentTerms より優先する（紙と電子で払い方が違うとき）。 */
  paymentTerms?: string | null;
  /**
   * 電子の集計のしかた（年 1 回・年 2 回・年 4 回）。pub-digital-cycle.ts。
   * 入っていれば支払条件の文と決済の型（期間で決まる・周期）をここから作る。
   */
  cycle?: DigitalCycle | null;
  /** 最初の集計期間が始まる月（1〜12）。 */
  startMonth?: number | null;
  /** 最初の集計期間の支払月（1〜12）。 */
  payMonth?: number | null;
  /** 支払日。"end" は末日。 */
  payDay?: PayDay | null;
  /**
   * 電子の算定の基礎。list＝配信価格（税抜）× ダウンロード数 × 料率／receipts＝受領額（税抜）× 料率。
   * 条件書V5 の第4条の電子の式と、一覧の電子の欄がここから決まる。
   */
  priceBasis?: "list" | "receipts" | null;
  /**
   * 版元（対象の許諾先）。国内の版元ごとに作者の料率が違うとき、その版元の分だけに効く条件にする。
   * 空なら一律（どの版元の分にも効く）。名前が条件名に入る（作品名｜紙出版（版元））。
   */
  targetPartyId?: number | null;
  /** 版元からの再許諾の印と再許諾先（241）。 */
  publisherSublicense?: boolean | null;
  publisherSublicensee?: string | null;
}
/**
 * 翻訳版の再許諾（A-033）。乙が第三者に出させ、受領額から甲へ払う。
 * 相手が決まる前に作るので、再許諾先は無くてよい（決まっていれば条件名に入る）。
 */
export interface PublishingTranslationTerms extends PublishingTerms {
  /** 再許諾ごとの別途合意。covered=不要（本条件書で許諾済み）/ required=要。 */
  consent?: "covered" | "required" | null;
  sublicensee?: string | null;
  /** 再許諾先（取引先）。選べば対象の許諾先になり、名前が条件名に入る。 */
  targetPartyId?: number | null;
  purpose?: string | null;
  /** 再許諾の種類（翻訳版／その他）。 */
  kind?: "translation" | "other" | null;
}
export interface PublishingSetInput {
  matterId?: number | null;
  /**
   * 条件名の手入力。空なら規則（作品名｜紙出版 など）で付ける。作品が無い
   * ときだけ必須。
   */
  title?: string | null;
  counterpartyId: number;
  agreementId?: number | null;
  workId?: number | null;
  termStart?: string | null;
  termEnd?: string | null;
  /** 自動更新（A-039）。期間は紙・電子で 1 つなので、更新も束で決める。 */
  autoRenew?: boolean | null;
  renewMonths?: number | null;
  currency?: string;
  taxCategory?: "taxable" | "reduced" | "exempt" | "included";
  paymentTerms?: string | null;
  notes?: string | null;
  /** 地域・言語。媒体はここではなく print / digital で決まる。 */
  scopes?: ConditionScope[];
  print?: PublishingTerms | null;
  digital?: PublishingTerms | null;
  /** 翻訳版の再許諾（A-033）。紙・電子で率が違うので別々に持つ。 */
  translationPrint?: PublishingTranslationTerms | null;
  translationDigital?: PublishingTranslationTerms | null;
  /** 出版の再許諾（翻訳出版など）。再許諾先と目的が条件名に入る。 */
  sublicense?: (PublishingTerms & { sublicensee?: string | null; purpose?: string | null; targetPartyId?: number | null }) | null;
}
export type PublishingSetResult = Record<PubMedia, { id: number; conditionNo: string | null } | null>
  & { sublicense?: { id: number; conditionNo: string | null } | null;
      translationPrint?: { id: number; conditionNo: string | null } | null;
      translationDigital?: { id: number; conditionNo: string | null } | null; };

/** 許諾セットの1行。利用形態ごとの料率と独占性。 */
export interface LicenseSetRow {
  usageType: ConditionUsageType;
  /** 計算方式。省略は売上料率。定額なら flatAmount が要る。 */
  pricingModel?: "revenue_rate" | "fixed" | null;
  /** 定額（最小通貨単位）。計算方式が定額のとき。 */
  flatAmount?: number | null;
  /** 料率（%）。 */
  ratePct: number;
  exclusivity?: "exclusive" | "non_exclusive" | null;
  mgAmount?: number | null;
  agAmount?: number | null;
  /** 再許諾先の名称（条件名に入る）。対象の許諾先を選べばその名前が入る。 */
  sublicensee?: string | null;
  /** 対象の許諾先（A-063）。この許諾先だけに効く料率のとき。空なら一律。 */
  targetPartyId?: number | null;
  /** 版元からの再許諾の印と再許諾先（241）。出版（紙・電子）の行だけ。 */
  publisherSublicense?: boolean | null;
  publisherSublicensee?: string | null;
  /** 再許諾の目的。条件名に入る。 */
  purpose?: string | null;
  /** 再許諾の別途合意（A-033）。翻訳版の条文と一覧の印が出し分かれる。 */
  sublicenseConsent?: "covered" | "required" | null;
  /** 再許諾の種類（翻訳版／その他）。出版の再許諾の行だけ。 */
  sublicenseKind?: "translation" | "other" | null;
  /** 許諾料の扱い（A-048）。included / free のときは率が無くてもよい。 */
  licenseFeeBasis?: LicenseFeeBasis | null;
  /**
   * 算定の基礎。再許諾・他社販売は 受領額 × 料率（receipts）と 単価 × 数量 × 料率（list）の
   * どちらの契約もある。取引モデルは分けず、条件に持たせる（条件書の式・実績入力の初期値）。空なら形態の既定。
   */
  priceBasis?: "list" | "receipts" | null;
  /** この行だけの支払条件。空ならセット共通の支払条件。 */
  paymentTerms?: string | null;
  /** この行だけの決済の型（A-071）。空ならセット共通。電子の年 2 回・年 4 回で使う。 */
  settlementMode?: SettlementMode | null;
  settlementCycle?: SettlementCycle | null;
}

/**
 * 出版の支払条件の既定（紙・電子で違う）。条件を作るときに支払条件が空ならこれが入る。
 * 紙は刷部数が決まるたびに、電子は年 1 回の集計で払う契約がふつう。
 */
export const PUB_PRINT_PAYMENT_TERMS = "都度払い（刊行日を含む月の翌月末日払い）";
export const PUB_DIGITAL_PAYMENT_TERMS = "毎年7月1日〜翌年6月30日を集計期間とし、10月末日までに支払う。";

export interface LicenseSetInput {
  matterId?: number | null;
  /**
   * 条件名の手入力。空なら規則（作品名｜取引モデル）で行ごとに付ける。
   * 作品が無いときだけ必須（作品名が無いと規則で付けられない）。
   */
  title?: string | null;
  counterpartyId: number;
  agreementId?: number | null;
  workId?: number | null;
  workPartId?: number | null;
  termStart?: string | null;
  termEnd?: string | null;
  /** 自動更新（A-039）。期間は束で1つなので、更新も束で決める。 */
  autoRenew?: boolean | null;
  renewMonths?: number | null;
  renewStoppedOn?: string | null;
  currency?: string;
  taxCategory?: "taxable" | "reduced" | "exempt" | "included";
  paymentTerms?: string | null;
  /** 再許諾の可否（束で 1 つ）。条件書の再許諾条項がここから決まる。 */
  sublicensable?: boolean | null;
  /** 再許諾の承諾の要否の既定（行に無いときに使う）。 */
  sublicenseConsentDefault?: "covered" | "required" | null;
  /** 計算書の出し方（periodic=締めごと / event=製造ごと）。束で 1 つ。 */
  statementTiming?: "periodic" | "event" | null;
  /** 決済の型（A-071）。束で 1 つ。出し方はここから決まる。 */
  settlementMode?: SettlementMode | null;
  settlementCycle?: SettlementCycle | null;
  notes?: string | null;
  scopes?: ConditionScope[];
  rows: LicenseSetRow[];
}
export interface LicenseSetResult {
  conditions: Array<{ usageType: ConditionUsageType; id: number; conditionNo: string | null }>;
}

/** 業務セット（業務委託）の1行。委託料・実費・手数料。1 行＝条件明細 1 本。 */
export interface ServiceSetRow {
  kind: "service" | "expense" | "fee";
  /** 空なら業務名から付ける（「◯◯ 実費」）。委託料の行が複数なら必須（品目名）。 */
  name?: string | null;
  /**
   * subscription は定期払いの委託料（flatAmount が 1 回あたり）。
   * revenue_rate はレベニューシェアの委託料：flatAmount がイニシャル（固定額。取適法があるので必ず立てる）、ratePct が料率。
   * 業績連動の額は実績の売上（または 基準価格 × 個数）に料率を掛けて出る（event-service の revenueShareAmount）。
   */
  pricingModel?: "fixed" | "unit_rate" | "subscription" | "revenue_rate";
  /** ロイヤリティ型の料率（%）。 */
  ratePct?: number | null;
  flatAmount?: number | null;
  unitAmount?: number | null;
  quantity?: number | null;
  /** 数量の単位（式・P・個）。A-066 */
  unitLabel?: string | null;
  spec?: string | null;
  notes?: string | null;
  /** 行ごとの上書き。空なら束の既定。 */
  deliveryDue?: string | null;
  contractForm?: string | null;
  deliverableOwnership?: "orderer" | "contractor" | null;
  taxCategory?: "taxable" | "reduced" | "exempt" | "included" | null;
  /** 報酬名の上書き（初版利用許諾料 など。A-075）。空なら計算方式と帰属先から導く。 */
  rewardLabel?: string | null;
  /**
   * 行の構成要素（作品のパート。A-078）。受注者帰属の行の利用許諾条件は 作品 × パート で立つ。
   * workPartId は既存のパート、newPartRole は「この行の品目名で新しく作る」（core=コアロジック／sub=サブコンポーネント）。
   * どちらも無ければ作品全体。
   */
  workPartId?: number | null;
  newPartRole?: PartRole | null;
  /** 準委任の時間精算（A-073）。行ごとの上書き。空なら束の既定。 */
  timeSettlement?: boolean | null;
  hoursIncluded?: number | null;
  overageUnitAmount?: number | null;
  shortfallUnitAmount?: number | null;
  /**
   * 行の作品。未指定（undefined）なら束の作品、null なら作品なし。
   * 1つの発注で複数作品の素材を頼むことがあるので、行ごとに持てる。
   */
  workId?: number | null;
}

/**
 * 帰属先が受注者の行があるときの利用許諾条件（当社が成果物を使うための IN 条件）。
 * mode=none なら立てない（例外用。発注書に許諾条項が出ず、台帳からも見えない）。
 */
export interface ServiceLicenseInput {
  /**
   * in_lieu は初版の利用許諾料を委託報酬として払う発注（A-077）。見込みの本体価格・初版部数・
   * 料率で仮計算した額が受注者帰属の委託料の行の金額になり、納品後 60 日以内に確定して検収書で払う。
   * 2 版目以降・電子は利用許諾条件（出版基本契約の個別契約）の料率で計算書に載り、初版は対象外。
   */
  mode: "separate" | "included" | "free" | "in_lieu" | "none";
  workId?: number | null;
  /**
   * 利用許諾条件を載せる契約（出版基本契約など）。業務委託の基本契約とは別に選べる：
   * 成果物を出版・再許諾するときの利用許諾は、出版基本契約の個別契約として扱う。
   * 未指定（undefined）なら束の基本契約、null なら契約に載せない。
   */
  agreementId?: number | null;
  usageType?: ConditionUsageType | null;
  ratePct?: number | null;
  flatAmount?: number | null;
  termStart?: string | null;
  termEnd?: string | null;
  scopes?: ConditionScope[];
  /** in_lieu：2 版目以降・電子の料率（紙 10%・電子 15% など）。利用形態ごとに許諾条件が 1 本立つ。 */
  rates?: Array<{ usageType: ConditionUsageType; ratePct: number; exclusivity?: "exclusive" | "non_exclusive" | null }> | null;
  /** 独占／非独占（A-098）。作る利用許諾条件すべての既定。in_lieu の料率の行で利用形態ごとに上書きできる。 */
  exclusivity?: "exclusive" | "non_exclusive" | null;
  /** 利用許諾料の支払条件（A-106）。in_lieu なら 2 版目以降の分（初版は発注書の制作報酬に含む）。 */
  paymentTerms?: string | null;
  /**
   * in_lieu：初版の算定の基礎（見込み）。本体価格（円）・初版部数・料率（%）・非加算部数（既定 0）。
   * 仮計算額 ＝ 本体価格 ×（部数 − 非加算）× 率 が、受注者帰属の委託料の行の合計と同じでなければならない
   * （表面・明細・特約で同じ額が出るように）。
   */
  firstEdition?: { price: number; copies: number; ratePct: number; exemptCopies?: number | null;
                   /** 価格の基準（A-091）。卸価格なら式が「卸価格（再許諾先への供給価格）」になる。 */
                   priceBasis?: PriceBasis | null } | null;
  /** in_lieu：受領から何日以内に本体価格・部数を確定するか（1〜60）。空なら 45。 */
  confirmWithinDays?: number | null;
  /** in_lieu：支払期日。受領（納期）から 60 日以内。各行の予定明細の支払日になる。 */
  payOn?: string | null;
  /** in_lieu：2 版目以降の非加算（献本等。発行部数の %）。空なら非加算なし。 */
  exemptLaterPct?: number | null;
  /**
   * クレジット表記（A-076）。成果物を使うときの表示。creditFromWork なら作品のクレジット表記
   * （work_credits）を引用し、文書を作る日時点の表記が差さる（creditNotice は控え）。
   */
  creditNotice?: string | null;
  creditFromWork?: boolean | null;
  /** 再許諾の可否（A-079）。no=不可 / consent=可（都度の同意） / covered=可（包括同意）。利用許諾条件の sublicensable・sublicense_consent に入る。 */
  sublicense?: SublicenseMode | null;
}

/** 支払方法。定期払いは委託料の各条件に期ごとの予定明細を立てる。 */
export interface ServicePaymentInput {
  mode: "per_delivery" | "periodic" | "lump";
  periodicFrom?: string | null;
  periodicTo?: string | null;
  everyMonths?: number | null;
  /**
   * 契約期間内の回数（単位が月のとき。2026-12-02）。入れたら「何か月ごと」より先に効き、期間をその回数に分ける：
   * 期間がちょうど何か月かで回数で割り切れれば月の区切り（12 か月を 4 回 → 3 か月ごと）、そうでなければ暦の日数で等分する。
   * 行の金額は 1 回あたりのまま。
   */
  count?: number | null;
  /**
   * 定期払いの単位（2026-12-01）。month=何か月ごと（既定）／half_year=半期（6 か月ごと）／
   * day=日額（行の金額が 1 日あたり。月ごとの回に分け、回の額は 日額 × 暦の日数）／
   * range=任意の区間（ranges の区間ごとに 1 回。行の金額が 1 回あたり）。
   */
  periodUnit?: PeriodUnit | null;
  /** 任意の区間（periodUnit=range）。 */
  ranges?: Array<{ from: string; to: string }> | null;
  /**
   * 単位の呼び名（週・四半期・1開催 など。自由な言葉）。回の立て方は periodUnit のまま（区間ごとなら range、
   * 何か月ごとなら month）。紙の根拠の行に「1週あたり ¥50,000（期間）」と出る。
   */
  periodUnitLabel?: string | null;
}
export type PeriodUnit = "month" | "half_year" | "day" | "range";
export const PERIOD_UNITS: PeriodUnit[] = ["month", "half_year", "day", "range"];

/** 暦の日数（両端を含む）。from > to なら 0。 */
export function calendarDays(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`), b = Date.parse(`${to}T00:00:00Z`);
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? Math.round((b - a) / 86400000) + 1 : 0;
}

/**
 * 定期払いの予定明細を単位ごとに組む。
 *   month／half_year … periodicLines（every か月ごと。半期は 6）
 *   day              … 月ごとの回に分け、回の額は 日額 × その回の暦の日数（端の月は日割り）
 *   range            … 区間ごとに 1 回。額は行の金額そのまま
 */
export function periodicLinesFor(payment: ServicePaymentInput, amount: number, label: string): ScheduleLine[] {
  const unit = payment.periodUnit ?? "month";
  if (unit === "range") {
    return (payment.ranges ?? []).filter((r) => calendarDays(r.from, r.to) > 0).slice(0, 120).map((r, i) => ({
      seq: i + 1, label: `${label} ${r.from}〜${r.to}`, triggerKind: "periodic" as const, plannedAmount: amount,
      dueOn: r.to, payOn: null, serviceFrom: r.from, serviceTo: r.to
    }));
  }
  if (!payment.periodicFrom || !payment.periodicTo) return [];
  if (unit === "day") {
    return periodicLines(payment.periodicFrom, payment.periodicTo, 1, amount, label)
      .map((l) => ({ ...l, plannedAmount: amount * calendarDays(String(l.serviceFrom), String(l.serviceTo)) }));
  }
  const count = Math.trunc(Number(payment.count ?? 0) || 0);
  if (unit === "month" && count >= 1) return periodicLinesByCount(payment.periodicFrom, payment.periodicTo, count, amount, label);
  const every = unit === "half_year" ? 6 : Math.max(1, Math.trunc(Number(payment.everyMonths ?? 1) || 1));
  return periodicLines(payment.periodicFrom, payment.periodicTo, every, amount, label);
}

/** 期間がちょうど何か月か（4/1〜翌 3/31 → 12）。月の区切りに合っていなければ null。 */
export function wholeMonths(from: string, to: string): number | null {
  const a = new Date(`${from}T00:00:00Z`), b = new Date(`${to}T00:00:00Z`);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime()) || b < a) return null;
  const next = new Date(b); next.setUTCDate(next.getUTCDate() + 1);
  if (next.getUTCDate() !== a.getUTCDate()) return null;
  const m = (next.getUTCFullYear() - a.getUTCFullYear()) * 12 + next.getUTCMonth() - a.getUTCMonth();
  return m > 0 ? m : null;
}

/** 契約期間を、入れた回数に分けて予定明細を組む。月で割り切れれば月の区切り、そうでなければ暦の日数で等分。 */
export function periodicLinesByCount(from: string, to: string, count: number, amount: number, label: string): ScheduleLine[] {
  const days = calendarDays(from, to);
  const n = Math.min(120, Math.trunc(count));
  if (days <= 0 || n < 1) return [];
  const months = wholeMonths(from, to);
  if (months !== null && months % n === 0) return periodicLines(from, to, months / n, amount, label);
  const start = Date.parse(`${from}T00:00:00Z`);
  const iso = (offset: number) => new Date(start + offset * 86400000).toISOString().slice(0, 10);
  const rounds = Math.min(n, days);   // 日数より多い回数は立てられない（1 回は 1 日以上）
  return Array.from({ length: rounds }, (_, i) => {
    const a = Math.round((i * days) / rounds), b = Math.round(((i + 1) * days) / rounds) - 1;
    return { seq: i + 1, label: `${label} 第${i + 1}回`, triggerKind: "periodic" as const, plannedAmount: amount,
             dueOn: iso(b), payOn: null, serviceFrom: iso(a), serviceTo: iso(b) };
  });
}
export interface ServiceSetInput {
  matterId?: number | null;
  /** 業務名。委託料の条件名。 */
  title: string;
  counterpartyId: number;
  agreementId?: number | null;
  workId?: number | null;
  termStart?: string | null;
  termEnd?: string | null;
  currency?: string;
  taxCategory?: "taxable" | "reduced" | "exempt" | "included";
  paymentTerms?: string | null;
  contractForm?: string | null;
  deliverableOwnership?: "orderer" | "contractor" | null;
  /** 準委任の時間精算（A-073）。束の既定。委託料の行に効く（実費・手数料には付かない）。 */
  timeSettlement?: boolean | null;
  hoursIncluded?: number | null;
  overageUnitAmount?: number | null;
  shortfallUnitAmount?: number | null;
  rows: ServiceSetRow[];
  license?: ServiceLicenseInput | null;
  payment?: ServicePaymentInput | null;
}
export interface ServiceSetResult extends LicenseSetResult {
  /** 帰属先＝受注者の行のために立てた（または既にあった）利用許諾条件。 */
  licenseConditions: Array<{ id: number; conditionNo: string | null; existed: boolean }>;
  /** 定期払いで立てた予定明細の数。 */
  scheduled: number;
}

/**
 * 単価と個数を入れてあれば、定額は掛けて出す。入れた額があればそちらが勝つ
 * （端数の調整や「一式で値引き」を潰さない）。文書の明細の金額欄と同じ扱い。
 */
const flatAmountOf = (input: ConditionInput): number | null =>
  input.flatAmount ?? (
    input.unitAmount !== undefined && input.unitAmount !== null
      && input.quantity !== undefined && input.quantity !== null
      ? roundAmount(input.unitAmount * input.quantity) : null);

/** 登録の入力の検証。トランザクションに入る前に済ませる。 */
export function validateConditionInput(input: ConditionInput): void {
  const name = String(input.name ?? "").trim();
  if (!name) throw new DomainError("VALIDATION", "条件名は必須です");
  const pricing = input.pricingModel ?? "none";
  const flatAmount = flatAmountOf(input);
  // 定期課金も金額が要る。flat_amount を「1回あたり」として読むので、
  // 空のまま作ると毎月の額を持たない条件になる（計算も 0 になる）。
  const required: Record<string, unknown> = {
    unit_rate: input.unitAmount, revenue_rate: input.ratePpm,
    fixed: flatAmount, subscription: flatAmount
  };
  if (pricing in required && (required[pricing] === undefined || required[pricing] === null)) {
    const label = { unit_rate: "単価", revenue_rate: "料率", fixed: "定額",
                    subscription: "1回あたりの金額" }[pricing as string];
    throw new DomainError("VALIDATION", `${label}を入れてください。値の無い計算方式は選べません`);
  }
  if (input.ratePpm !== undefined && input.ratePpm !== null
      && (input.ratePpm < 0 || input.ratePpm > 1_000_000)) {
    throw new DomainError("VALIDATION", "料率は 0〜100%（0〜1000000 ppm）の範囲です");
  }
  if (input.termStart && input.termEnd && input.termEnd < input.termStart) {
    throw new DomainError("VALIDATION", "終了日が開始日より前です");
  }
  if (input.workPartId && !input.workId) {
    throw new DomainError("VALIDATION", "パートを指定するなら作品も指定してください");
  }
}

/**
 * 書込サービス。V2 で「編集が一部にしか効かない」原因だった列単位APIをやめ、
 * 業務事実の単位で1トランザクションにまとめる。
 * V3 では事実の保存先が1箇所なので、書くのは常に1行。
 * 代わりに「参照で追随するもの」を数えて返し、利用者が影響範囲を確認できるようにする。
 */
export interface WriteResult {
  /** 実際に書き換えた保存先。 */
  changed: Array<{ target: string; rows: number }>;
  /** 書き換えていないが、参照によって表示が変わるもの。 */
  resolvesThrough: Array<{ target: string; rows: number }>;
  /** 改訂になった場合の新しい条件ID。 */
  revisedTo?: number;
}

export interface ConditionInput {
  /** 作った条件をこの案件に繋ぐ。案件から作ったときに渡す。 */
  matterId?: number | null;
  name: string;
  /** in＝取得（費用側）、out＝許諾（収入側）。 */
  direction: "in" | "out";
  kind: "license" | "product" | "service" | "expense" | "fee" | "late_interest";
  counterpartyId: number;
  agreementId?: number | null;
  workId?: number | null;
  workPartId?: number | null;
  exclusivity?: "exclusive" | "non_exclusive" | null;
  sublicensable?: boolean | null;
  /** 再許諾の別途合意（A-033）。covered=不要 / required=要。空は「要」扱い。 */
  sublicenseConsent?: "covered" | "required" | null;
  /** 再許諾の種類（翻訳版／その他）。出版の再許諾の条件だけ。 */
  sublicenseKind?: "translation" | "other" | null;
  /** 許諾料の扱い（A-048）。空は separate（別途）。 */
  licenseFeeBasis?: LicenseFeeBasis | null;
  /** 自動更新（A-039）。許諾期間の更新を条件ごとに持つ。更新した回数は導く。 */
  autoRenew?: boolean | null;
  /** 更新の単位（月）。12 = 1年。空は 12 として扱う。 */
  renewMonths?: number | null;
  /** 更新を止めた日。以後は更新しない（その期間は満了まで有効）。 */
  renewStoppedOn?: string | null;
  termStart?: string | null;
  termEnd?: string | null;
  /** 納期。いつまでに納めるか。契約期間の終了日とは別。 */
  deliveryDue?: string | null;
  currency?: string;
  pricingModel?: "fixed" | "unit_rate" | "revenue_rate" | "subscription" | "none";
  ratePpm?: number | null;
  unitAmount?: number | null;
  /** 個数。単価と組で持つ。単価×個数が定額の既定値になる。 */
  quantity?: number | null;
  /** 数量の単位（式・P・個）。発注書の明細に出す（A-066）。 */
  unitLabel?: string | null;
  flatAmount?: number | null;
  mgAmount?: number | null;
  agAmount?: number | null;
  taxCategory?: "taxable" | "reduced" | "exempt" | "included";
  paymentTerms?: string | null;
  /** 計算書の出し方（periodic=締めごと / event=製造ごと）。許諾料の条件だけが持つ。 */
  statementTiming?: "periodic" | "event" | null;
  /** 契約形式（請負・委任など）。支払条件とは別のもの。 */
  contractForm?: string | null;
  /** 準委任の時間精算（A-073）。time-settlement.ts。時間精算でなければ 3 つの値は捨てる。 */
  timeSettlement?: boolean | null;
  hoursIncluded?: number | null;
  overageUnitAmount?: number | null;
  shortfallUnitAmount?: number | null;
  cycle?: string | null;
  /** 決済の型（A-071）。settlement-mode.ts。型に要る値だけ保存する。 */
  settlementMode?: SettlementMode | null;
  settlementCount?: number | null;
  settlementCycle?: SettlementCycle | null;
  settlementGraceDays?: number | null;
  notes?: string | null;
  /** 仕様・成果物。発注書・検収書の明細の「仕様・成果物」に出る。 */
  spec?: string | null;
  /** 成果物の帰属先。orderer=発注者（譲渡型）/ contractor=受注者（利用許諾型）。 */
  deliverableOwnership?: "orderer" | "contractor" | null;
  /** 報酬名の上書き（保証利用許諾料 など。A-075）。空なら計算方式と帰属先から導く。 */
  rewardLabel?: string | null;
  /** 印税対象外（献本等。A-075）。初版の部数と 2 版目以降の割合（%）。許諾条件だけが持つ。 */
  royaltyExemptFirstCopies?: number | null;
  royaltyExemptLaterPct?: number | null;
  /** クレジット表記（A-076）。許諾条件だけが持つ。creditFromWork なら文書は作品の今の表記を差す。 */
  creditNotice?: string | null;
  creditFromWork?: boolean | null;
  /** 初版の算定の基礎（A-077）。本体価格（最小通貨単位）・部数・料率（ppm）・確定の期限（日）。in_lieu の許諾条件が持つ。 */
  firstEditionPrice?: number | null;
  firstEditionCopies?: number | null;
  firstEditionRatePpm?: number | null;
  confirmWithinDays?: number | null;
  /** 利用許諾料の価格の基準（A-091）。 */
  priceBasis?: PriceBasis | null;
  /** 外部で出した発注書の番号。V3 で出した発注書があればそちらを優先する。 */
  orderNo?: string | null;
  conditionNo?: string | null;
  scopes?: ConditionScope[];
  /** 利用形態（A-027）。出版なら媒体の範囲も同時に入る。 */
  usageType?: ConditionUsageType | null;
  /** 再許諾先の名称・目的。名前が空のとき、規則の条件名に入れる（保存先は名前）。 */
  sublicensee?: string | null;
  purpose?: string | null;
  /** 対象の許諾先（A-063）。この許諾先だけに効く料率のとき。空なら一律。 */
  targetPartyId?: number | null;
  /** 版元（対象の許諾先）がさらに第三者へ再許諾している（241）。出版（紙・電子）の作者の条件だけ。 */
  publisherSublicense?: boolean | null;
  /** 版元からの再許諾先（手入力。241）。 */
  publisherSublicensee?: string | null;
}

export interface EconomicsPatch {
  name?: string;
  /** 通貨（ISO 4217）。実績・支払が付く前だけ変えられる（金額の意味が変わるため）。 */
  currency?: string;
  ratePpm?: number | null;
  unitLabel?: string | null;
  flatAmount?: number | null;
  unitAmount?: number | null;
  quantity?: number | null;
  mgAmount?: number | null;
  agAmount?: number | null;
  termStart?: string | null;
  termEnd?: string | null;
  /** 納期。いつまでに納めるか。契約期間の終了日とは別。 */
  deliveryDue?: string | null;
  paymentTerms?: string | null;
  contractForm?: string | null;
  /** 準委任の時間精算（A-073）。timeSettlement を送るときは 3 つの値も一緒に送る。 */
  timeSettlement?: boolean | null;
  hoursIncluded?: number | null;
  overageUnitAmount?: number | null;
  shortfallUnitAmount?: number | null;
  taxCategory?: "taxable" | "reduced" | "exempt" | "included";
  notes?: string | null;
  /** 作品と独占性。登録のときに入れられるのに、編集で直せなかった。 */
  workId?: number | null;
  exclusivity?: "exclusive" | "non_exclusive" | null;
  /** 再許諾の別途合意（A-033）。 */
  sublicenseConsent?: "covered" | "required" | null;
  /** 再許諾の種類（翻訳版／その他）。 */
  sublicenseKind?: "translation" | "other" | null;
  /** 版元からの再許諾の印と再許諾先（241）。 */
  publisherSublicense?: boolean | null;
  publisherSublicensee?: string | null;
  /** 許諾料の扱い（A-048）。 */
  licenseFeeBasis?: LicenseFeeBasis | null;
  /** 自動更新（A-039）。期間そのものは termStart / termEnd。 */
  autoRenew?: boolean | null;
  renewMonths?: number | null;
  renewStoppedOn?: string | null;
  spec?: string | null;
  deliverableOwnership?: "orderer" | "contractor" | null;
  /** 報酬名の上書き（A-075）。 */
  rewardLabel?: string | null;
  /** 印税対象外（献本等。A-075）。 */
  royaltyExemptFirstCopies?: number | null;
  royaltyExemptLaterPct?: number | null;
  /** クレジット表記（A-076）。 */
  creditNotice?: string | null;
  creditFromWork?: boolean | null;
  /** 初版の算定の基礎（A-077）。確定のときに本体価格・部数を確定値に直す。 */
  firstEditionPrice?: number | null;
  firstEditionCopies?: number | null;
  firstEditionRatePpm?: number | null;
  confirmWithinDays?: number | null;
  priceBasis?: PriceBasis | null;
  orderNo?: string | null;
  usageType?: ConditionUsageType | null;
  /** 直接編集のときだけ変えられる。種類は案件で使える範囲、計算方式は金額の欄と一緒に。 */
  kind?: "license" | "product" | "service" | "expense" | "fee" | "late_interest";
  pricingModel?: "fixed" | "unit_rate" | "revenue_rate" | "subscription" | "none";
  /** 対象の許諾先（A-063）。 */
  targetPartyId?: number | null;
  /** 決済の型（A-071）。型を送るときは要る値（回数・周期）も一緒に送る。 */
  settlementMode?: SettlementMode | null;
  settlementCount?: number | null;
  settlementCycle?: SettlementCycle | null;
  settlementGraceDays?: number | null;
  /** 締めから報告期限までの日数（A-074）。空なら 30 日。 */
  reportDueDays?: number | null;
}

export const ECONOMICS_COLUMNS: Record<keyof EconomicsPatch, string> = {
  kind: "kind", pricingModel: "pricing_model",
  name: "name", currency: "currency", ratePpm: "rate_ppm", flatAmount: "flat_amount", unitAmount: "unit_amount",
  mgAmount: "mg_amount", agAmount: "ag_amount", termStart: "term_start", termEnd: "term_end",
  deliveryDue: "delivery_due",
  paymentTerms: "payment_terms", taxCategory: "tax_category", notes: "notes",
  quantity: "quantity", unitLabel: "unit_label", contractForm: "contract_form",
  workId: "work_id", exclusivity: "exclusivity", sublicenseConsent: "sublicense_consent", sublicenseKind: "sublicense_kind",
  licenseFeeBasis: "license_fee_basis",
  autoRenew: "auto_renew", renewMonths: "renew_months", renewStoppedOn: "renew_stopped_on",
  spec: "spec", deliverableOwnership: "deliverable_ownership", orderNo: "order_no",
  rewardLabel: "reward_label",
  royaltyExemptFirstCopies: "royalty_exempt_first_copies", royaltyExemptLaterPct: "royalty_exempt_later_pct",
  creditNotice: "credit_notice", creditFromWork: "credit_from_work",
  firstEditionPrice: "first_edition_price", firstEditionCopies: "first_edition_copies",
  firstEditionRatePpm: "first_edition_rate_ppm", confirmWithinDays: "confirm_within_days",
  priceBasis: "price_basis",
  usageType: "usage_type",
  targetPartyId: "target_party_id",
  publisherSublicense: "publisher_sublicense", publisherSublicensee: "publisher_sublicensee",
  settlementMode: "settlement_mode", settlementCount: "settlement_count",
  settlementCycle: "settlement_cycle", settlementGraceDays: "settlement_grace_days",
  timeSettlement: "time_settlement", hoursIncluded: "hours_included",
  overageUnitAmount: "overage_unit_amount", shortfallUnitAmount: "shortfall_unit_amount",
  reportDueDays: "report_due_days"
};

// 改訂で引き継ぐ列（id・状態・監査列を除く条件の中身すべて）。
// ここに無い列は、改訂（-R2 …）で空に戻る。編集できる列（ECONOMICS_COLUMNS）がここに無いと、改訂になった編集では
// 直した値まで黙って落ちる（新しい版はこの一覧の列だけで作るため）。列を足したら、ここにも足すこと。
export const COPY_COLUMNS = [
  "condition_no", "agreement_id", "parent_id", "direction", "kind", "name", "counterparty_id",
  "work_id", "work_part_id", "exclusivity", "sublicensable", "sublicense_consent", "sublicense_kind", "license_fee_basis", "term_start", "term_end", "delivery_due",
  "currency", "pricing_model", "rate_ppm", "unit_amount", "flat_amount", "mg_amount", "ag_amount",
  "royalty_base", "deductible_costs", "tax_category", "withholding_note", "payment_terms",
  "cycle", "notes", "series_id", "effective_from", "spec", "deliverable_ownership", "order_no",
  "quantity", "unit_label", "contract_form", "auto_renew", "renew_months", "renew_stopped_on",
  // 報酬名の上書き・印税対象外（A-075）。改訂しても紙の言い方と献本の定めは変わらない。
  "reward_label", "royalty_exempt_first_copies", "royalty_exempt_later_pct",
  // クレジット表記（A-076）。初版の算定の基礎（A-077）。
  "credit_notice", "credit_from_work",
  "first_edition_price", "first_edition_copies", "first_edition_rate_ppm", "confirm_within_days",
  // 利用形態も版をまたいで引き継ぐ（落とすと改訂した許諾条件が形態なしになる）。
  "usage_type",
  // 計算書の出し方（A-059）。改訂しても時限式・イベント式は変わらない。
  "statement_timing",
  // 対象の許諾先（A-063）。版元からの再許諾の印と再許諾先（241）。
  "target_party_id", "publisher_sublicense", "publisher_sublicensee",
  // 決済の型（A-071）。回数を増やす・期間を延ばすのは改訂で行うので、版をまたいで引き継ぐ。
  "settlement_mode", "settlement_count", "settlement_cycle", "settlement_grace_days",
  // 準委任の時間精算（A-073）。
  "time_settlement", "hours_included", "overage_unit_amount", "shortfall_unit_amount",
  // 報告期限（A-074）。
  "report_due_days",
  // 算定の基礎（電子の 配信価格／受領額、再許諾・他社販売の基礎）。写していなかったので、改訂すると「未設定」に戻り、
  // 改訂になった編集で選んだ基礎も保存されなかった。
  "price_basis",
  // 共著の分配を誰がするか（A-070）。取り分は系列のいちばん新しい版から読むが、この列は版ごとに読むので写す。
  "distribution"
];

/**
 * 定期払いの予定明細。from から to まで every か月ごとに 1 回。回ごとの役務提供期間を持ち、
 * 発生日はその期の末日。支払期日は支払条件から（schedule-service が導く）。
 */
export function periodicLines(from: string, to: string, everyMonths: number, amount: number, label: string): ScheduleLine[] {
  const start = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) return [];
  const lines: ScheduleLine[] = [];
  let seq = 1;
  let cursor = new Date(start);
  while (cursor <= end && lines.length < 120) {
    const next = new Date(cursor); next.setUTCMonth(next.getUTCMonth() + everyMonths);
    const periodEnd = new Date(next); periodEnd.setUTCDate(periodEnd.getUTCDate() - 1);
    const serviceTo = periodEnd > end ? end : periodEnd;
    const iso = (d: Date) => d.toISOString().slice(0, 10);
    lines.push({
      seq, label: `${label} ${iso(cursor).slice(0, 7)}`, triggerKind: "periodic", plannedAmount: amount,
      dueOn: iso(serviceTo), payOn: null, serviceFrom: iso(cursor), serviceTo: iso(serviceTo)
    });
    seq += 1; cursor = next;
  }
  return lines;
}

export class ConditionWriteService {
  private readonly repository: ConditionRepository;
  constructor(private readonly database: Transactable) {
    this.repository = new ConditionRepository(database);
  }

  /**
   * 条件の登録。
   *
   * 価格方式に必要な値が無い状態を作らせない。V3 のスキーマは
   * 「unit_rate なら unit_amount がある」を CHECK で要求しており、移行では
   * V1 の宣言と実データの食い違いを101件直している。同じ穴を入口で塞ぐ。
   */
  async create(input: ConditionInput, actor: string): Promise<{ id: number; conditionNo: string | null }> {
    try {
      return await inTransaction(this.database, async (client) => {
        // 作品に紐づく許諾（IN）の条件名は規則で付ける（作品名｜取引モデル）。
        // 画面は名前を打たせず利用形態を選ばせる。名前が来ていればそれを尊重する。
        if (!String(input.name ?? "").trim() && input.kind === "license" && input.direction === "in"
            && input.workId && input.usageType) {
          const w = await client.query("SELECT title FROM works WHERE id = $1", [input.workId]);
          // 対象の許諾先を選んでいれば、その名前を条件名に入れる（許諾先専用と分かる）。
          let sublicensee = input.sublicensee ?? null;
          if (!String(sublicensee ?? "").trim() && input.targetPartyId) {
            const tp = await client.query("SELECT name FROM parties WHERE id = $1", [input.targetPartyId]);
            if (!tp.rows[0]) throw new DomainError("NOT_FOUND", `対象の許諾先 ${input.targetPartyId} が見つかりません`);
            sublicensee = String((tp.rows[0] as { name: string }).name);
          }
          const made = conditionNameFor({ workTitle: (w.rows[0] as { title?: string } | undefined)?.title ?? "",
                                          usageType: input.usageType,
                                          sublicensee, purpose: input.purpose, sublicenseKind: input.sublicenseKind });
          if (!made) throw new DomainError("VALIDATION", `作品 ${input.workId} が見つかりません`);
          input = { ...input, name: made };
        }
        validateConditionInput(input);
        return this.createWithin(client, input, actor);
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 同じ条件を複数の作品へ 1 度で登録する（1 本のライセンスアウト契約書に作品がまとめて載っているとき）。
   * 条件は共通で、作品と条件名だけが違う。作品ごとに 1 本ずつ作る。全部入るか、1 本も入らないか。
   */
  async createForWorks(input: ConditionInput, works: Array<{ workId: number; name: string }>, actor: string):
    Promise<{ conditions: Array<{ id: number; conditionNo: string | null; workId: number }> }> {
    if (!works.length) throw new DomainError("VALIDATION", "作品を 1 つ以上選んでください");
    if (new Set(works.map((w) => w.workId)).size !== works.length) throw new DomainError("VALIDATION", "同じ作品が 2 回選ばれています");
    const inputs = works.map((w) => ({ ...input, workId: w.workId, name: String(w.name ?? "").trim() }));
    for (const one of inputs) {
      if (!one.name) throw new DomainError("VALIDATION", `作品 ${one.workId} の製品名（条件名）がありません`);
      validateConditionInput(one);
    }
    try {
      return await inTransaction(this.database, async (client) => {
        const conditions: Array<{ id: number; conditionNo: string | null; workId: number }> = [];
        for (const one of inputs) conditions.push({ ...(await this.createWithin(client, one, actor)), workId: one.workId! });
        return { conditions };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 許諾の条件を作品1点ぶんまとめて登録する。利用形態ごとに1本。
   *
   * 条件は利用形態ごとに1本（料率1つ）で持つ。実績・計算・支払・改訂が
   * 条件1本を軸に回るので、まとめて1本にはしない。代わりに登録を1回で
   * 済ませ、同じトランザクションで N 本作る（1本だけできて残りが落ちない）。
   * 条件書は一組（契約×作品）を1行に畳んで出す。
   *
   * 同じ作品・同じ相手先に同じ利用形態の生きた条件が既にあれば止める。
   * 2本あると条件書のどちらの料率を載せるか決められない（改定は既存の
   * 条件を直す・改訂する）。
   */
  async createLicenseSet(input: LicenseSetInput, actor: string): Promise<LicenseSetResult> {
    const title = String(input.title ?? "").trim();
    if (!title && !input.workId) {
      throw new DomainError("VALIDATION", "作品を選んでください（条件名は 作品名｜取引モデル で自動で付きます）。作品に紐づかない条件なら条件名を入れてください");
    }
    const rows = (input.rows ?? []).filter((r) => r && r.usageType);
    if (!rows.length) throw new DomainError("VALIDATION", "利用形態を1つ以上選び、料率を入れてください");
    for (const row of rows) {
      // 許諾料の扱い（A-048）が「含む」「無償」なら率は無くてよい（0 として持つ）。
      if (row.licenseFeeBasis && row.licenseFeeBasis !== "separate") {
        row.ratePct = Number(row.ratePct) || 0;
        row.mgAmount = null; row.agAmount = null;
      }
      if (row.pricingModel === "fixed") {
        if (row.flatAmount == null || !Number.isFinite(Number(row.flatAmount)) || Number(row.flatAmount) < 0) {
          throw new DomainError("VALIDATION", `${conditionUsageLabel(row.usageType)}は定額なので、定額の金額を入れてください`);
        }
        row.ratePct = 0;
        continue;
      }
      const rate = Number(row.ratePct);
      if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
        throw new DomainError("VALIDATION", `${conditionUsageLabel(row.usageType)}の料率は 0〜100（%）で入れてください`);
      }
    }
    // 対象の許諾先の名前を条件名に入れる（A-063）。
    const targetNames = new Map<number, string>();
    for (const row of rows) {
      if (row.targetPartyId && !String(row.sublicensee ?? "").trim() && !targetNames.has(row.targetPartyId)) {
        const tp = await this.database.query("SELECT name FROM parties WHERE id = $1", [row.targetPartyId]);
        if (!tp.rows[0]) throw new DomainError("NOT_FOUND", `対象の許諾先 ${row.targetPartyId} が見つかりません`);
        targetNames.set(row.targetPartyId, String((tp.rows[0] as { name: string }).name));
      }
    }
    for (const row of rows) {
      if (row.targetPartyId && !String(row.sublicensee ?? "").trim()) row.sublicensee = targetNames.get(row.targetPartyId) ?? null;
    }
    const scopes = (input.scopes ?? []).filter((s) => s.scopeType !== "media");
    // 作品名は取引の中で取る（規則で名前を付けるため）。手入力の名前があればそれが勝つ。
    const nameOf = (row: LicenseSetRow, workTitle: string | null): string => {
      if (title) return title;
      const made = conditionNameFor({ workTitle: workTitle ?? "", usageType: row.usageType,
                                      sublicensee: row.sublicensee, purpose: row.purpose, sublicenseKind: row.sublicenseKind });
      if (!made) throw new DomainError("VALIDATION", `条件名を付けられません（作品名が空）`);
      return made;
    };
    // 同じ利用形態が2回：再許諾は相手・目的が違えば別の条件なので、名前で比べる。
    const seen = new Set<string>();
    // 再許諾・他社販売は、対象の許諾先（無ければ一律）が違えば別の条件。
    const dupKey = (row: LicenseSetRow) => (row.usageType === "sublicense" || row.usageType === "oem")
      ? `${row.usageType}:${row.targetPartyId ?? String(row.sublicensee ?? "").trim()}:${String(row.purpose ?? "").trim()}` : row.usageType;
    for (const row of rows) {
      const key = dupKey(row);
      if (seen.has(key)) {
        throw new DomainError("VALIDATION", `${conditionUsageLabel(row.usageType)}${row.usageType === "sublicense" ? "（同じ再許諾先・目的）" : ""}が2回入っています`);
      }
      seen.add(key);
    }
    const inputs = rows.map((row): ConditionInput => ({
      matterId: input.matterId ?? null,
      name: title || "（作品名から付ける）",
      direction: "in",
      kind: "license",
      counterpartyId: input.counterpartyId,
      agreementId: input.agreementId ?? null,
      workId: input.workId ?? null,
      workPartId: input.workPartId ?? null,
      exclusivity: row.exclusivity ?? null,
      termStart: input.termStart ?? null,
      termEnd: input.termEnd ?? null,
      autoRenew: input.autoRenew ?? null,
      renewMonths: input.renewMonths ?? null,
      renewStoppedOn: input.renewStoppedOn ?? null,
      currency: input.currency ?? "JPY",
      pricingModel: row.pricingModel === "fixed" ? "fixed" : "revenue_rate",
      // 画面は % で受け、保存は ppm（百万分率）。11% → 110000
      ratePpm: row.pricingModel === "fixed" ? null : Math.round(Number(row.ratePct) * 10000),
      flatAmount: row.pricingModel === "fixed" ? Math.round(Number(row.flatAmount)) : null,
      mgAmount: row.mgAmount ?? null,
      agAmount: row.agAmount ?? null,
      taxCategory: input.taxCategory ?? "taxable",
      paymentTerms: row.paymentTerms ?? input.paymentTerms ?? null,
      sublicensable: input.sublicensable ?? null,
      statementTiming: input.statementTiming ?? null,
      settlementMode: row.settlementMode ?? input.settlementMode ?? null,
      settlementCycle: (row.settlementMode ?? input.settlementMode) === "term_bound"
        ? (row.settlementCycle ?? input.settlementCycle ?? "quarter") : null,
      notes: input.notes ?? null,
      scopes,
      usageType: row.usageType,
      targetPartyId: row.targetPartyId ?? null,
      publisherSublicense: row.publisherSublicense ?? null, publisherSublicensee: row.publisherSublicensee ?? null,
      sublicenseConsent: row.sublicenseConsent ?? input.sublicenseConsentDefault ?? null,
      sublicenseKind: isSublicensingUsage(row.usageType) ? row.sublicenseKind ?? null : null,
      licenseFeeBasis: row.licenseFeeBasis ?? null,
      priceBasis: row.priceBasis ?? null
    }));
    for (const one of inputs) validateConditionInput(one);

    try {
      return await inTransaction(this.database, async (client) => {
        let workTitle: string | null = null;
        if (input.workId) {
          const w = await client.query("SELECT title FROM works WHERE id = $1", [input.workId]);
          workTitle = (w.rows[0] as { title?: string } | undefined)?.title ?? null;
          if (!title && !workTitle) throw new DomainError("NOT_FOUND", `作品 ${input.workId} が見つかりません`);
        }
        for (const [index, one] of inputs.entries()) one.name = nameOf(rows[index], workTitle);
        if (input.workId) {
          // 同じ作品・相手先の生きた条件の利用形態。列が空の古い条件は媒体の範囲から読む。
          // 再許諾は相手・目的ごとに別の条件なので、名前が同じときだけ重複とみなす。
          const existing = await client.query(
            `SELECT c.condition_no, c.usage_type, c.name, c.target_party_id,
                    (SELECT array_agg(coalesce(s.code, s.label)) FROM condition_scopes s
                      WHERE s.condition_id = c.id AND s.scope_type = 'media') AS media
               FROM conditions c
              WHERE c.work_id = $1 AND c.counterparty_id = $2 AND c.direction = 'in'
                AND c.status IN ('active', 'scheduled')`,
            [input.workId, input.counterpartyId]);
          for (const row of existing.rows as Array<{ condition_no: string | null; usage_type: string | null; name?: string | null; target_party_id?: number | string | null; media: string[] | null }>) {
            const held: string | null = row.usage_type
              ?? (() => { const m = pubMediaOf((row.media ?? [])[0]); return m ? usageOfPubMedia(m) : null; })();
            const clash = held
              ? rows.find((r, i) => r.usageType === held
                  && (held !== "sublicense" || String(row.name ?? "").trim() === inputs[i].name)
                  // 出版・出版の再許諾は、版元／再許諾先（対象の許諾先）が違えば別の条件。
                  && (held === "sublicense" || held === "oem"
                      || Number(row.target_party_id ?? 0) === Number(r.targetPartyId ?? 0)))
              : undefined;
            if (clash) {
              throw new DomainError("CONFLICT",
                `この作品には同じ相手先の${conditionUsageLabel(clash.usageType)}の条件（${row.condition_no ?? "番号なし"}）が既にあります。`
                + "料率を変えるならその条件を直してください");
            }
          }
        }
        const out: LicenseSetResult = { conditions: [] };
        for (const [index, one] of inputs.entries()) {
          const created = await this.createWithin(client, one, actor);
          out.conditions.push({ usageType: rows[index].usageType, ...created });
        }
        return out;
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 出版の条件を作品1点ぶんまとめて登録する。紙と電子で条件2本（どちらか
   * 1本でもよい）。許諾セットの特例で、同じ実装を通る。
   */
  async createPublishingSet(input: PublishingSetInput, actor: string): Promise<PublishingSetResult> {
    if (!input.print && !input.digital && !input.sublicense
        && !input.translationPrint && !input.translationDigital) {
      throw new DomainError("VALIDATION", "紙・電子・翻訳版・再許諾のどれかの料率を入れてください");
    }
    const rows: LicenseSetRow[] = [];
    // 支払条件が空なら媒体ごとの既定（紙は刷部数確定の都度、電子は年 1 回の集計）。
    const terms = String(input.paymentTerms ?? "").trim();
    if (input.print) {
      // 決済の型：紙は刷部数の確定ごと＝イベント式（open）。
      // 空のままだと推測（timingOf）で同じ出し方になるが、条件の点検に「決済の型が空」で残り続ける。
      rows.push({ usageType: "pub_print", ratePct: input.print.ratePct, exclusivity: input.print.exclusivity ?? null,
                  targetPartyId: input.print.targetPartyId ?? null,
                  publisherSublicense: input.print.publisherSublicense ?? null, publisherSublicensee: input.print.publisherSublicensee ?? null,
                  paymentTerms: String(input.print.paymentTerms ?? "").trim() || terms || PUB_PRINT_PAYMENT_TERMS,
                  settlementMode: "open" as const });
    }
    if (input.digital) {
      // 集計のしかた（年 1 回・年 2 回・年 4 回）を選んでいれば、支払条件の文と決済の型をそこから作る。
      const cycle = input.digital.cycle ?? null;
      const spec = cycle ? {
        cycle,
        startMonth: input.digital.startMonth ?? DIGITAL_CYCLE_DEFAULTS[cycle].startMonth,
        payMonth: input.digital.payMonth ?? DIGITAL_CYCLE_DEFAULTS[cycle].payMonth,
        payDay: input.digital.payDay ?? DIGITAL_CYCLE_DEFAULTS[cycle].payDay
      } : null;
      const digitalTerms = String(input.digital.paymentTerms ?? "").trim() || terms
        || (spec ? digitalPaymentTerms(spec) : PUB_DIGITAL_PAYMENT_TERMS);
      // 集計のしかたを選んでいなくても、支払条件の文が読めれば（CSV の「電子支払条件」）そこから周期を取る。
      // 文だけ年 4 回で周期が年 1 回のままだと、紙面と計算書の回が食い違う。
      const cycleOfTerms = spec?.cycle ?? readDigitalCycle(digitalTerms)?.cycle ?? "year";
      rows.push({ usageType: "pub_digital", ratePct: input.digital.ratePct, exclusivity: input.digital.exclusivity ?? null,
                  targetPartyId: input.digital.targetPartyId ?? null,
                  publisherSublicense: input.digital.publisherSublicense ?? null, publisherSublicensee: input.digital.publisherSublicensee ?? null,
                  paymentTerms: digitalTerms, priceBasis: input.digital.priceBasis ?? null,
                  // 電子は集計期間ごと＝時限式（term_bound）。集計のしかたが無ければ支払条件の文、それも無ければ年 1 回。
                  settlementMode: "term_bound" as const, settlementCycle: settlementCycleOf(cycleOfTerms) });
    }
    if (input.sublicense) {
      rows.push({ usageType: "sublicense", ratePct: input.sublicense.ratePct, exclusivity: input.sublicense.exclusivity ?? null,
                  sublicensee: input.sublicense.sublicensee ?? null, purpose: input.sublicense.purpose ?? null,
                  targetPartyId: input.sublicense.targetPartyId ?? null });
    }
    // 翻訳版の再許諾（A-033）。紙・電子で1本ずつ。
    for (const [usage, terms] of [["pub_sub_print", input.translationPrint],
                                  ["pub_sub_digital", input.translationDigital]] as const) {
      if (!terms) continue;
      rows.push({ usageType: usage, ratePct: terms.ratePct, exclusivity: terms.exclusivity ?? null,
                  sublicensee: terms.sublicensee ?? null, purpose: terms.purpose ?? null,
                  targetPartyId: terms.targetPartyId ?? null,
                  sublicenseConsent: terms.consent ?? null, sublicenseKind: terms.kind ?? null });
    }
    const { print: _p, digital: _d, sublicense: _s,
            translationPrint: _tp, translationDigital: _td, ...rest } = input;
    const made = await this.createLicenseSet({ ...rest, rows }, actor);
    const pick = (usage: ConditionUsageType) => {
      const found = made.conditions.find((c) => c.usageType === usage);
      return found ? { id: found.id, conditionNo: found.conditionNo } : null;
    };
    return { print: pick("pub_print"), digital: pick("pub_digital"), sublicense: pick("sublicense"),
             translationPrint: pick("pub_sub_print"), translationDigital: pick("pub_sub_digital") };
  }

  /**
   * 業務委託の条件を業務1つぶんまとめて登録する。委託料（定額／単価×数量）に
   * 実費・手数料を足して N 本。同じトランザクションで作り、案件にも繋ぐ。
   * 発注書はこの組を1枚に載せる。
   */
  async createServiceSet(input: ServiceSetInput, actor: string): Promise<ServiceSetResult> {
    const title = String(input.title ?? "").trim();
    if (!title) throw new DomainError("VALIDATION", "業務名（委託料の条件名）は必須です");
    const rows = (input.rows ?? []).filter((r) => r && r.kind);
    const serviceRows = rows.filter((r) => r.kind === "service");
    if (!serviceRows.length) {
      throw new DomainError("VALIDATION", "委託料の行を1つ入れてください（実費・手数料だけの業務は作れません）");
    }
    // 委託料の行が複数なら、行ごとに品目名が要る（全部が業務名だと見分けられない）。
    if (serviceRows.length > 1 && serviceRows.some((r) => !String(r.name ?? "").trim())) {
      throw new DomainError("VALIDATION", "委託料の行が複数あるときは、行ごとに品目名を入れてください");
    }
    const workOf = (row: ServiceSetRow): number | null =>
      row.workId !== undefined ? row.workId : (input.workId ?? null);
    const ownershipOf = (row: ServiceSetRow) =>
      row.kind === "service" ? (row.deliverableOwnership ?? input.deliverableOwnership ?? null) : null;
    // 制作対価を利用許諾料で払う発注（A-075）。受注者帰属の委託料の行の金額が保証利用許諾料。
    const inLieu = input.license?.mode === "in_lieu";
    const rowAmount = (row: ServiceSetRow) =>
      Number(row.flatAmount ?? (Number(row.unitAmount ?? 0) * Number(row.quantity ?? 1))) || 0;
    const inputs = rows.map((row): ConditionInput => {
      const pricing = row.pricingModel ?? "fixed";
      return {
        matterId: input.matterId ?? null,
        name: String(row.name ?? "").trim() || (row.kind === "service" ? title
          : row.kind === "expense" ? `${title} 実費` : `${title} 手数料`),
        direction: "in",
        kind: row.kind,
        counterpartyId: input.counterpartyId,
        agreementId: input.agreementId ?? null,
        workId: workOf(row),
        termStart: input.termStart ?? null,
        termEnd: input.termEnd ?? null,
        // 納期は行ごと。無ければ束の終了日。
        deliveryDue: row.deliveryDue ?? input.termEnd ?? null,
        currency: input.currency ?? "JPY",
        pricingModel: pricing,
        ...(pricing === "revenue_rate" ? { ratePpm: Math.round(Number(row.ratePct ?? 0) * 10000) } : {}),
        flatAmount: row.flatAmount ?? null,
        unitAmount: row.unitAmount ?? null,
        quantity: row.quantity ?? null,
        unitLabel: row.unitLabel ?? null,
        // 経費は税込の実費で受けるので消費税を重ねない。
        taxCategory: row.kind === "expense" ? "exempt" : (row.taxCategory ?? input.taxCategory ?? "taxable"),
        paymentTerms: input.paymentTerms ?? null,
        contractForm: row.kind === "service" ? (row.contractForm ?? input.contractForm ?? null) : null,
        // 準委任の時間精算（A-073）。委託料の行だけ。行に無ければ束の既定。
        ...(row.kind === "service" && (row.timeSettlement ?? input.timeSettlement)
          ? { timeSettlement: true,
              hoursIncluded: row.hoursIncluded ?? input.hoursIncluded ?? null,
              overageUnitAmount: row.overageUnitAmount ?? input.overageUnitAmount ?? null,
              shortfallUnitAmount: row.shortfallUnitAmount ?? input.shortfallUnitAmount ?? null }
          : {}),
        spec: row.spec ?? null,
        deliverableOwnership: ownershipOf(row),
        // 報酬名。利用許諾料で払う発注の受注者帰属の行は「保証利用許諾料」（紙の金額欄の小さな行）。
        rewardLabel: row.rewardLabel
          ?? (inLieu && ownershipOf(row) === "contractor" ? IN_LIEU_REWARD_LABEL : null),
        notes: row.notes ?? null
      };
    });
    for (const one of inputs) validateConditionInput(one);

    // 帰属先＝受注者の行があれば、当社が使うための利用許諾条件（IN）を作品×受注者に立てる。
    // 行ごとに作品が違えば作品ごとに1本（作品の無い行は許諾の作品で補う）。
    const contractorRows = rows.filter((r) => ownershipOf(r) === "contractor");
    const license = input.license ?? null;
    const licenseInputs: ConditionInput[] = [];
    // 初版の利用許諾料を委託報酬として払う発注（A-077）の検証。仮計算額（本体価格 × 部数 × 率）
    // が受注者帰属の行の金額の合計と同じこと、0 円でないこと（0 円の委託料は買いたたき・一方的
    // 決定の外観になる）、支払期日が受領後 60 日以内にあること。
    const inLieuRates = inLieu ? (license?.rates ?? []).filter((r) => r && r.usageType) : [];
    const fe = inLieu ? license?.firstEdition ?? null : null;
    const provisional = fe ? firstEditionFee(fe) : 0;
    if (inLieu && license) {
      if (!contractorRows.length) {
        throw new DomainError("VALIDATION", "初版の利用許諾料を報酬として払う発注には、帰属先が受注者の委託料の行が要ります");
      }
      if (!fe || !(fe.price > 0) || !(fe.copies > 0) || !(fe.ratePct > 0) || fe.ratePct > 100) {
        throw new DomainError("VALIDATION", "初版の算定の基礎（見込みの本体価格・初版部数・料率）を入れてください");
      }
      if ((fe.exemptCopies ?? 0) < 0 || (fe.exemptCopies ?? 0) >= fe.copies) {
        throw new DomainError("VALIDATION", "初版の非加算部数は 0 以上、初版部数より少なく入れてください");
      }
      if (!inLieuRates.length) throw new DomainError("VALIDATION", "2 版目以降・電子の料率（紙・電子 など）を 1 つ以上入れてください");
      if (new Set(inLieuRates.map((r) => r.usageType)).size !== inLieuRates.length) {
        throw new DomainError("VALIDATION", "同じ利用形態の料率が 2 回入っています");
      }
      for (const r of inLieuRates) {
        if (!Number.isFinite(r.ratePct) || r.ratePct <= 0 || r.ratePct > 100) {
          throw new DomainError("VALIDATION", `${conditionUsageLabel(r.usageType)}の料率は 0 より大きく 100% 以下で入れてください`);
        }
        if (license.sublicense === "no" && isSublicensingUsage(r.usageType)) {
          throw new DomainError("VALIDATION", `再許諾を「不可」にしているので、${conditionUsageLabel(r.usageType)}の料率は入れられません`);
        }
      }
      const total = contractorRows.reduce((sum, r) => sum + rowAmount(r), 0);
      if (provisional <= 0) {
        throw new DomainError("VALIDATION", "仮計算額が 0 円になります。見込みの本体価格・初版部数・料率を見直してください");
      }
      if (total !== provisional) {
        throw new DomainError("VALIDATION",
          `受注者帰属の行の金額の合計（${total.toLocaleString("ja-JP")}）が仮計算額（${provisional.toLocaleString("ja-JP")}＝本体価格 × （初版部数 − 非加算）× 率）と合いません。行の金額を配分し直してください`);
      }
      if (license.confirmWithinDays !== undefined && license.confirmWithinDays !== null
          && (license.confirmWithinDays < 1 || license.confirmWithinDays > 60)) {
        throw new DomainError("VALIDATION", "確定の期限は受領後 1〜60 日で入れてください（60 日以内に支払うため）");
      }
      if (!license.payOn) throw new DomainError("VALIDATION", "支払期日を入れてください（成果物の受領から 60 日以内）");
      for (const row of contractorRows) {
        const due = row.deliveryDue ?? input.termEnd ?? null;
        if (withinSixtyDays(due, license.payOn) === false) {
          throw new DomainError("VALIDATION",
            `支払期日 ${license.payOn} が「${String(row.name ?? "").trim() || title}」の納期 ${due} から 60 日を超えています（取適法・フリーランス法）`);
        }
      }
      if (license.exemptLaterPct !== undefined && license.exemptLaterPct !== null
          && (license.exemptLaterPct < 0 || license.exemptLaterPct > 100)) {
        throw new DomainError("VALIDATION", "2 版目以降の非加算の割合は 0〜100% で入れてください");
      }
      if (input.payment?.mode === "periodic") {
        throw new DomainError("VALIDATION", "初版の利用許諾料を報酬として払う発注は定期払いにできません（受領後に 1 回で払う）");
      }
      // 明細の仕様に算定の基礎（見込み）を足す。発注書の明細に出て、確定のときの比較の起点になる。
      const basisLine = firstEditionBasisText(fe, "見込み");
      for (const [index, row] of rows.entries()) {
        if (ownershipOf(row) !== "contractor") continue;
        const spec = String(inputs[index].spec ?? "").trim();
        inputs[index].spec = spec.includes(basisLine) ? spec : [spec, basisLine].filter(Boolean).join("\n");
        // 委託料の行にも算定の基礎を持たせる（編集画面で直すのはこちら。価格の基準も同じ）。A-091
        inputs[index].firstEditionPrice = Math.round(fe.price); inputs[index].firstEditionCopies = Math.floor(fe.copies);
        inputs[index].firstEditionRatePpm = Math.round(fe.ratePct * 10000);
        inputs[index].royaltyExemptFirstCopies = fe.exemptCopies ? Math.floor(fe.exemptCopies) : null;
        inputs[index].confirmWithinDays = license.confirmWithinDays ?? 45;
        inputs[index].priceBasis = fe.priceBasis ?? null;
      }
    }
    // 利用許諾条件は 作品 × 構成要素（パート）で立てる（A-078）。原稿がコア、イラスト等がサブ。
    // 行ごとに既存のパートを選ぶか、新しく作る（コア／サブ）。パートの無い行は作品全体。
    // 権利の上限はパートの取得条件で決まるので、パートが違えば別の条件になる。
    type Target = { workId: number; partId: number | null; newPartRole: PartRole | null; newPartName: string | null;
                    rowIndexes: number[]; role: PartRole | null };
    const targets: Target[] = [];
    // 利用許諾条件を載せる契約。出版基本契約を選んでいればそれ（個別契約として扱う）。
    // 未指定なら業務委託の基本契約、null（明示）なら契約に載せない。
    const licenseAgreementId: number | null =
      license?.agreementId === undefined ? (input.agreementId ?? null) : (license?.agreementId ?? null);
    /** 利用許諾条件 1 本の入力と、それがどの対象（作品 × パート）のものか。名前とパートは取引の中で決まる。 */
    const licensePlan: Array<{ target: Target; input: ConditionInput; head: boolean }> = [];
    if (contractorRows.length && license && license.mode !== "none") {
      const fallback = license.workId ?? input.workId ?? null;
      for (const [index, row] of rows.entries()) {
        if (ownershipOf(row) !== "contractor") continue;
        const w = workOf(row) ?? fallback;
        if (!w) throw new DomainError("VALIDATION", "受注者帰属の成果物の利用許諾条件には作品が要ります（行に作品を入れるか、作品を登録してください）");
        const partId = row.workPartId ?? null;
        const newRole = partId ? null : (row.newPartRole ?? null);
        // 新しく作るパートは行ごとに 1 つ。既存のパート（または作品全体）は同じものなら 1 つにまとめる。
        const found = newRole ? undefined : targets.find((t) => t.workId === w && t.partId === partId && !t.newPartRole);
        if (found) found.rowIndexes.push(index);
        else targets.push({ workId: w, partId, newPartRole: newRole, newPartName: newRole ? (String(row.name ?? "").trim() || title) : null,
                            rowIndexes: [index], role: newRole });
      }
      const usageType: ConditionUsageType = license.usageType ?? "in_house";
      const basis: LicenseFeeBasis = license.mode;
      const { ratePct, flat, feeNote } = licenseFeeOf({ mode: basis, ratePct: license.ratePct, flatAmount: license.flatAmount });
      // 初版の算定の基礎（A-077）はコアのパート（無ければ先頭）の先頭の利用形態 1 本だけが持つ。
      // 既存のパートの役割は取引の中で読むので、ここでは「新しく作るコア」だけを優先して決める。
      const headTarget = targets.find((t) => t.newPartRole === "core") ?? targets[0] ?? null;
      for (const target of targets) {
        if (inLieu && fe) {
          // 利用形態ごとに 1 本（2 版目以降・電子の料率）。初版分は委託料の行で払うので AG・MG は
          // 持たない（計算書の対象は 2 版目以降）。
          for (const [index, rate] of inLieuRates.entries()) {
            const head = target === headTarget && index === 0;
            const one: ConditionInput = {
              matterId: input.matterId ?? null, name: "（作品名から付ける）", direction: "in", kind: "license",
              counterpartyId: input.counterpartyId, agreementId: licenseAgreementId, workId: target.workId,
              workPartId: target.partId,
              usageType: rate.usageType, licenseFeeBasis: "in_lieu",
              pricingModel: "revenue_rate", ratePpm: Math.round(rate.ratePct * 10000),
              ...(head ? {
                firstEditionPrice: Math.round(fe.price), firstEditionCopies: Math.floor(fe.copies),
                firstEditionRatePpm: Math.round(fe.ratePct * 10000),
                royaltyExemptFirstCopies: fe.exemptCopies ? Math.floor(fe.exemptCopies) : null,
                confirmWithinDays: license.confirmWithinDays ?? 45
              } : {}),
              priceBasis: fe?.priceBasis ?? null,
              royaltyExemptLaterPct: license.exemptLaterPct ?? null,
              creditNotice: license.creditNotice ?? null, creditFromWork: license.creditFromWork ?? false,
              paymentTerms: String(license.paymentTerms ?? "").trim() || null,
              sublicensable: license.sublicense ? license.sublicense !== "no" : null,
              sublicenseConsent: license.sublicense === "covered" ? "covered" : license.sublicense === "consent" ? "required" : null,
              currency: input.currency ?? "JPY",
              termStart: license.termStart ?? input.termStart ?? null, termEnd: license.termEnd ?? null,
              // 独占／非独占（A-098）。料率の行の指定 → 共通の設定 → 既定は非独占。
              exclusivity: rate.exclusivity ?? license.exclusivity ?? "non_exclusive",
              scopes: license.scopes?.length ? license.scopes : undefined,
              notes: `業務委託（${title}）の成果物の利用許諾。初版の利用許諾料（仮計算 金${provisional.toLocaleString("ja-JP")}円）は委託料として支払い、受領後${license.confirmWithinDays ?? 45}日以内に確定。支払期日 ${license.payOn}。計算書の対象は 2 版目以降`
            };
            validateConditionInput(one);
            licensePlan.push({ target, input: one, head });
          }
          continue;
        }
        const one: ConditionInput = {
          matterId: input.matterId ?? null, name: "（作品名から付ける）", direction: "in", kind: "license",
          counterpartyId: input.counterpartyId, agreementId: licenseAgreementId, workId: target.workId,
          workPartId: target.partId,
          usageType, licenseFeeBasis: basis,
          creditNotice: license.creditNotice ?? null, creditFromWork: license.creditFromWork ?? false,
          paymentTerms: String(license.paymentTerms ?? "").trim() || null,
          sublicensable: license.sublicense ? license.sublicense !== "no" : null,
          sublicenseConsent: license.sublicense === "covered" ? "covered" : license.sublicense === "consent" ? "required" : null,
          pricingModel: ratePct != null ? "revenue_rate" : flat != null ? "fixed" : "none",
          ratePpm: ratePct != null ? Math.round(ratePct * 10000) : null,
          flatAmount: flat, currency: input.currency ?? "JPY",
          termStart: license.termStart ?? input.termStart ?? null, termEnd: license.termEnd ?? null,
          exclusivity: license.exclusivity ?? "non_exclusive",
          scopes: license.scopes?.length ? license.scopes : undefined,
          notes: `業務委託（${title}）の成果物の利用許諾。許諾料の扱い：${feeNote}`
        };
        validateConditionInput(one);
        licensePlan.push({ target, input: one, head: false });
      }
    }

    let result: ServiceSetResult;
    try {
      result = await inTransaction(this.database, async (client) => {
        const out: ServiceSetResult = { conditions: [], licenseConditions: [], scheduled: 0 };
        // 1) 構成要素（パート）。新しく作る行はここで作品に足す。既存のパートは名前と役割を読む。
        //    委託料の行にも同じパートを付ける（検収・台帳でどの要素の対価か分かる）。
        for (const target of targets) {
          if (target.newPartRole) {
            const made = await client.query(
              `INSERT INTO work_parts (work_id, part_no, name, part_type, part_role)
               VALUES ($1, (SELECT COALESCE(max(part_no), 0) + 1 FROM work_parts WHERE work_id = $1), $2, 'unspecified', $3)
               RETURNING id`, [target.workId, target.newPartName, target.newPartRole]);
            target.partId = Number((made.rows[0] as { id: number }).id);
            await recordAudit(client, { actor, action: "work.add_part", targetType: "work", targetId: target.workId,
              detail: { partId: target.partId, name: target.newPartName, role: target.newPartRole, from: "service-set" } });
          } else if (target.partId) {
            const part = (await client.query("SELECT name, part_type, part_role FROM work_parts WHERE id = $1 AND work_id = $2",
                                             [target.partId, target.workId])).rows[0] as { name: string; part_type: string; part_role: string | null } | undefined;
            if (!part) throw new DomainError("VALIDATION", "行の構成要素（パート）がその作品のものではありません");
            target.newPartName = part.name;
            target.role = partRoleOf(part.part_type, part.part_role);
          }
          for (const index of target.rowIndexes) inputs[index].workPartId = target.partId;
        }
        // 2) 委託料・実費・手数料の行
        for (const [index, one] of inputs.entries()) {
          const made = await this.createWithin(client, one, actor);
          out.conditions.push({ usageType: rows[index].kind as unknown as ConditionUsageType, ...made });
        }
        // 3) 利用許諾条件（作品 × パート × 利用形態）
        const titles = new Map<number, string>();
        for (const plan of licensePlan) {
          const licenseInput = plan.input;
          if (!titles.has(plan.target.workId)) {
            const w = await client.query("SELECT title FROM works WHERE id = $1", [plan.target.workId]);
            const workTitle = (w.rows[0] as { title?: string } | undefined)?.title ?? null;
            if (!workTitle) throw new DomainError("NOT_FOUND", `作品 ${plan.target.workId} が見つかりません`);
            titles.set(plan.target.workId, workTitle);
          }
          const workTitle = titles.get(plan.target.workId)!;
          licenseInput.workPartId = plan.target.partId;
          licenseInput.name = conditionNameFor({ workTitle, usageType: licenseInput.usageType!, partName: plan.target.newPartName })
            ?? `${workTitle}｜利用許諾`;
          // 同じ作品 × パート × 受注者 × 利用形態の生きた条件があれば作らず、それを返す。
          const existing = await client.query(
            `SELECT id, condition_no FROM conditions
              WHERE work_id = $1 AND counterparty_id = $2 AND direction = 'in' AND kind = 'license'
                AND usage_type = $3 AND work_part_id IS NOT DISTINCT FROM $4
                AND status IN ('active', 'scheduled') LIMIT 1`,
            [plan.target.workId, input.counterpartyId, licenseInput.usageType, plan.target.partId]);
          const found = existing.rows[0] as { id: number; condition_no: string | null } | undefined;
          const made = found
            ? { id: Number(found.id), conditionNo: found.condition_no, existed: true }
            : { ...(await this.createWithin(client, licenseInput, actor)), existed: false };
          out.licenseConditions.push(made);
          if (!found) await attachPubLump(client, made.id, licenseInput, actor);
          // 4) 利用許諾料で払う発注（A-077）：利用許諾条件 × 対価を兼ねる委託料の行（同じパートの行）。
          //    発注書の「■ 利用許諾条件」が対象の行番号を出し、台帳からも「この印税は何の対価か」が追える。
          if (inLieu) {
            for (const index of plan.target.rowIndexes) {
              await client.query(
                `INSERT INTO condition_fee_covers (license_condition_id, service_condition_id)
                 VALUES ($1, $2) ON CONFLICT DO NOTHING`, [made.id, out.conditions[index].id]);
            }
          }
        }
        return out;
      });
    } catch (error) { throw translate(error); }

    // 利用許諾料で払う発注（A-075）：委託料の各行に 1 回の予定明細（納期・支払期日）を立てる。
    // 発注書の明細は予定から組むので、支払日が「本発注書記載の支払期日」として紙に出る。
    // 受注者帰属でない行にも回を立てる（予定のある行と無い行が混ざると、無い行が紙から落ちる）。
    if (inLieu && license?.payOn) {
      const schedules = new ConditionScheduleService(this.database);
      for (const [index, row] of rows.entries()) {
        if (row.kind !== "service" || rowAmount(row) <= 0) continue;
        const covered = ownershipOf(row) === "contractor";
        await schedules.replace(result.conditions[index].id, [{
          seq: 1, label: inputs[index].name, triggerKind: "on_delivery", plannedAmount: rowAmount(row),
          dueOn: row.deliveryDue ?? input.termEnd ?? null, payOn: covered ? license.payOn : null
        }], actor);
        result.scheduled += 1;
      }
      return result;
    }

    // 定期払い：委託料の各条件に期ごとの予定明細。条件はもうあるので、別のトランザクションでよい。
    const payment = input.payment ?? null;
    if (payment?.mode === "periodic" && ((payment.periodicFrom && payment.periodicTo) || payment.periodUnit === "range")) {
      const schedules = new ConditionScheduleService(this.database);
      for (const [index, row] of rows.entries()) {
        if (row.kind !== "service") continue;
        const made = result.conditions[index];
        const amount = Number(row.flatAmount ?? (Number(row.unitAmount ?? 0) * Number(row.quantity ?? 1))) || 0;
        const lines = periodicLinesFor(payment, amount, inputs[index].name);
        if (!lines.length) continue;
        await schedules.replace(made.id, lines, actor);
        // 単位は条件に持つ（紙の根拠の行「日額 × 日数」「◯〜◯ の分」がこれを読む）。列が無い（237 を流す前）なら持たない。
        const unitLabel = String(payment.periodUnitLabel ?? "").trim().slice(0, 20) || null;
        if ((payment.periodUnit && payment.periodUnit !== "month") || unitLabel) {
          // 列が無い（237・238 を流す前）なら持たない。
          const cols = new Set(((await this.database.query(
            `SELECT column_name FROM information_schema.columns
              WHERE table_schema = current_schema() AND table_name = 'conditions'
                AND column_name IN ('period_unit', 'period_unit_label')`, [])).rows as Array<{ column_name: string }>).map((c) => c.column_name));
          if (cols.has("period_unit") && payment.periodUnit && payment.periodUnit !== "month") {
            await this.database.query("UPDATE conditions SET period_unit = $2 WHERE id = $1", [made.id, payment.periodUnit]);
          }
          if (cols.has("period_unit_label") && unitLabel) {
            await this.database.query("UPDATE conditions SET period_unit_label = $2 WHERE id = $1", [made.id, unitLabel]);
          }
        }
        result.scheduled += lines.length;
      }
    }
    return result;
  }

  /**
   * すでにある委託料の条件（受注者帰属）から、利用許諾条件（IN）を 1 本立てる（2026-12-05。発注台帳の明細の
   * 「＋ 利用許諾条件を作る」）。計算方法は 4 択：一括・一括＋ロイヤリティ・ロイヤリティ（mode=separate）と
   * 業務委託料に含む（included）。初版の利用許諾料を報酬として払う形は createInLieuLicenses（条件の編集画面）。
   *
   * 重複のガード：同じ 作品 × パート × 受注者 × 利用形態 の生きた条件（active／scheduled／draft）があれば作らず、
   * それを existed=true で返す。名前は「作品名｜（パート｜）取引モデル」。案件は委託料の条件と同じ。
   */
  async createServiceLicense(serviceConditionId: number, license: ServiceLicenseInput, actor: string)
    : Promise<{ id: number; conditionNo: string | null; existed: boolean }> {
    if (license.mode !== "separate" && license.mode !== "included") {
      throw new DomainError("VALIDATION", "計算方法は 一括・一括＋ロイヤリティ・ロイヤリティ・業務委託料に含む から選んでください");
    }
    const basis: LicenseFeeBasis = license.mode;
    const { ratePct, flat, feeNote } = licenseFeeOf(license);
    try {
      return await inTransaction(this.database, async (client) => {
        const found = await client.query(
          `SELECT c.id, c.kind, c.direction, c.status, c.name, c.work_id, c.work_part_id, c.counterparty_id, c.agreement_id,
                  c.currency, c.deliverable_ownership, c.term_start, w.title AS work_title, wp.name AS part_name,
                  (SELECT ml.matter_id FROM matter_links ml WHERE ml.target_type = 'condition' AND ml.target_ref = c.id::text
                    ORDER BY ml.id LIMIT 1) AS matter_id
             FROM conditions c LEFT JOIN works w ON w.id = c.work_id LEFT JOIN work_parts wp ON wp.id = c.work_part_id
            WHERE c.id = $1 FOR UPDATE OF c`, [serviceConditionId]);
        const c = found.rows[0] as Record<string, any> | undefined;
        if (!c) throw new DomainError("NOT_FOUND", `条件 ${serviceConditionId} が見つかりません`);
        if (String(c.kind) !== "service" || String(c.direction) !== "in") {
          throw new DomainError("VALIDATION", "利用許諾条件を立てられるのは、取得側（IN）の業務委託の条件だけです");
        }
        if (String(c.status) === "void") throw new DomainError("CONFLICT", "無効にした条件からは作れません");
        if (String(c.deliverable_ownership ?? "") !== "contractor") {
          throw new DomainError("VALIDATION", "条件明細の権利の帰属が「受注者」ではありません。先に「条件明細を直す」で受注者にしてください");
        }
        if (!c.work_id) throw new DomainError("VALIDATION", "作品が付いていません。先に発注台帳の明細の「＋ 作品を紐づける」で作品を付けてください");
        if (!c.counterparty_id) throw new DomainError("VALIDATION", "相手先（受注者）がありません");
        const workId = Number(c.work_id), partId = c.work_part_id ? Number(c.work_part_id) : null;
        const counterpartyId = Number(c.counterparty_id);
        const usageType: ConditionUsageType = license.usageType ?? "in_house";
        const existing = await client.query(
          `SELECT id, condition_no FROM conditions
            WHERE work_id = $1 AND counterparty_id = $2 AND direction = 'in' AND kind = 'license'
              AND usage_type = $3 AND work_part_id IS NOT DISTINCT FROM $4
              AND status IN ('active', 'scheduled', 'draft') LIMIT 1`,
          [workId, counterpartyId, usageType, partId]);
        const hit = existing.rows[0] as { id: number; condition_no: string | null } | undefined;
        if (hit) return { id: Number(hit.id), conditionNo: hit.condition_no, existed: true };
        const workTitle = String(c.work_title ?? "");
        const one: ConditionInput = {
          matterId: c.matter_id ? Number(c.matter_id) : null,
          name: conditionNameFor({ workTitle, usageType, partName: c.part_name ? String(c.part_name) : null }) ?? `${workTitle}｜利用許諾`,
          direction: "in", kind: "license", counterpartyId,
          agreementId: license.agreementId === undefined ? (c.agreement_id ? Number(c.agreement_id) : null) : license.agreementId,
          workId, workPartId: partId, usageType, licenseFeeBasis: basis,
          creditNotice: license.creditNotice ?? null, creditFromWork: license.creditFromWork ?? false,
          paymentTerms: String(license.paymentTerms ?? "").trim() || null,
          sublicensable: license.sublicense ? license.sublicense !== "no" : null,
          sublicenseConsent: license.sublicense === "covered" ? "covered" : license.sublicense === "consent" ? "required" : null,
          pricingModel: ratePct != null ? "revenue_rate" : flat != null ? "fixed" : "none",
          ratePpm: ratePct != null ? Math.round(ratePct * 10000) : null,
          flatAmount: flat, currency: String(c.currency ?? "JPY"),
          termStart: license.termStart ?? dateStr(c.term_start) ?? null, termEnd: license.termEnd ?? null,
          exclusivity: license.exclusivity ?? "non_exclusive",
          scopes: license.scopes?.length ? license.scopes : undefined,
          notes: `業務委託（${String(c.name ?? "")}）の成果物の利用許諾。許諾料の扱い：${feeNote}`
        };
        validateConditionInput(one);
        const made = await this.createWithin(client, one, actor);
        await attachPubLump(client, made.id, one, actor);
        await recordAudit(client, {
          actor, action: "condition.service_license", targetType: "condition", targetId: serviceConditionId,
          detail: { licenseConditionId: made.id, conditionNo: made.conditionNo, mode: license.mode, usageType, ratePct, flatAmount: flat }
        });
        return { ...made, existed: false };
      });
    } catch (error) { throw translate(error); }
  }

  /** 条件1本の INSERT。トランザクションは呼ぶ側が持つ（セット登録・文書の決定から使う）。 */
  /**
   * すでにある委託料の条件（初版の利用許諾料を報酬として払う形。A-077）から、利用許諾条件（紙・電子）を立てる。
   *
   * 条件の登録（1 本）や『業務委託（発注）』では委託料と利用許諾条件を 1 回で作るが、編集画面で既存の委託料を
   * in_lieu に直したときは利用許諾条件が無いままだった。ここで同じ形（licenseFeeBasis=in_lieu、初版の算定の
   * 基礎は紙の 1 本、2 版目以降の非加算、対価を兼ねる対応 condition_fee_covers）で足す。
   *
   * 重複のガード：同じ 作品 × パート × 受注者 × 利用形態 の生きた条件（active／scheduled／draft）があれば作らず、
   * それを existed=true で返す（二重に立てない）。初版の算定の基礎は、既にある紙の条件が持っていれば新しい本には入れない。
   */
  async createInLieuLicenses(
    serviceConditionId: number,
    input: {
      rates: Array<{ usageType: ConditionUsageType; ratePct: number; exclusivity?: "exclusive" | "non_exclusive" | null }>;
      exclusivity?: "exclusive" | "non_exclusive" | null;
      exemptLaterPct?: number | null;
      paymentTerms?: string | null;
      /** 電子（pub_digital）だけの支払条件（集計期間の文。読めれば周期も入る）。 */
      digitalPaymentTerms?: string | null;
      termStart?: string | null; termEnd?: string | null;
      autoRenew?: boolean | null; renewMonths?: number | null;
      agreementId?: number | null;
      sublicense?: SublicenseMode | null;
      creditFromWork?: boolean | null; creditNotice?: string | null;
      scopes?: ConditionScope[];
    },
    actor: string
  ): Promise<{ licenseConditions: Array<{ usageType: ConditionUsageType; id: number; conditionNo: string | null; existed: boolean }> }> {
    const rates = (input.rates ?? []).filter((r) => r && r.usageType);
    if (!rates.length) throw new DomainError("VALIDATION", "2 版目以降・電子の料率（紙・電子 など）を 1 つ以上入れてください");
    if (new Set(rates.map((r) => r.usageType)).size !== rates.length) {
      throw new DomainError("VALIDATION", "同じ利用形態の料率が 2 回入っています");
    }
    for (const r of rates) {
      if (!Number.isFinite(r.ratePct) || r.ratePct <= 0 || r.ratePct > 100) {
        throw new DomainError("VALIDATION", `${conditionUsageLabel(r.usageType)}の料率は 0 より大きく 100% 以下で入れてください`);
      }
      if (input.sublicense === "no" && isSublicensingUsage(r.usageType)) {
        throw new DomainError("VALIDATION", `再許諾を「不可」にしているので、${conditionUsageLabel(r.usageType)}の料率は入れられません`);
      }
    }
    if (input.exemptLaterPct !== undefined && input.exemptLaterPct !== null && (input.exemptLaterPct < 0 || input.exemptLaterPct > 100)) {
      throw new DomainError("VALIDATION", "2 版目以降の非加算の割合は 0〜100% で入れてください");
    }
    try {
      return await inTransaction(this.database, async (client) => {
        const found = await client.query(
          `SELECT c.id, c.kind, c.direction, c.status, c.name, c.work_id, c.work_part_id, c.counterparty_id, c.agreement_id, c.currency,
                  c.deliverable_ownership, c.reward_label, c.first_edition_price, c.first_edition_copies, c.first_edition_rate_ppm,
                  c.royalty_exempt_first_copies, c.confirm_within_days, c.price_basis, c.term_start, c.delivery_due,
                  w.title AS work_title,
                  (SELECT ml.matter_id FROM matter_links ml WHERE ml.target_type = 'condition' AND ml.target_ref = c.id::text
                    ORDER BY ml.id LIMIT 1) AS matter_id,
                  (SELECT s.pay_on FROM condition_schedules s WHERE s.condition_id = c.id ORDER BY s.seq LIMIT 1) AS pay_on
             FROM conditions c LEFT JOIN works w ON w.id = c.work_id
            WHERE c.id = $1 FOR UPDATE OF c`, [serviceConditionId]);
        const c = found.rows[0] as Record<string, any> | undefined;
        if (!c) throw new DomainError("NOT_FOUND", `条件 ${serviceConditionId} が見つかりません`);
        if (String(c.kind) !== "service" || String(c.direction) !== "in") {
          throw new DomainError("VALIDATION", "利用許諾条件を立てられるのは、取得側（IN）の委託料の条件だけです");
        }
        if (String(c.status) === "void") throw new DomainError("CONFLICT", "無効にした条件からは作れません");
        if (!c.work_id) throw new DomainError("VALIDATION", "作品が付いていません。先に委託料の条件に作品を付けてください");
        if (!c.counterparty_id) throw new DomainError("VALIDATION", "相手先（受注者）がありません");
        if (String(c.deliverable_ownership ?? "") !== "contractor") {
          throw new DomainError("VALIDATION", "成果物の帰属先が「受注者」ではありません。先に委託料の条件を直して保存してください");
        }
        if (String(c.reward_label ?? "") !== IN_LIEU_REWARD_LABEL) {
          throw new DomainError("VALIDATION", "支払の形が「初版の利用許諾料を報酬として払う」ではありません。先に委託料の条件を直して保存してください");
        }
        const fe = { price: Number(c.first_edition_price ?? 0), copies: Number(c.first_edition_copies ?? 0),
                     ratePct: Number(c.first_edition_rate_ppm ?? 0) / 10000, exemptCopies: Number(c.royalty_exempt_first_copies ?? 0) || null,
                     priceBasis: (c.price_basis === "supply" || c.price_basis === "receipts" ? c.price_basis : null) as PriceBasis | null };
        const receipts = fe.priceBasis === "receipts";
        if (!(fe.price > 0) || !(receipts || fe.copies > 0) || !(fe.ratePct > 0)) {
          throw new DomainError("VALIDATION", "初版の算定の基礎（見込みの本体価格・初版部数・料率）を委託料の条件に入れて保存してから作ってください");
        }
        const provisional = firstEditionFee({ ...fe, copies: receipts ? 1 : fe.copies, exemptCopies: receipts ? 0 : fe.exemptCopies ?? 0 });
        const workId = Number(c.work_id), partId = c.work_part_id ? Number(c.work_part_id) : null;
        const counterpartyId = Number(c.counterparty_id);
        const workTitle = String(c.work_title ?? "");
        const partName = partId
          ? String(((await client.query("SELECT name FROM work_parts WHERE id = $1", [partId])).rows[0] as { name?: string } | undefined)?.name ?? "") || null
          : null;
        // 初版の算定の基礎を持つ紙の 1 本が既にあるか（あれば新しい本には入れない）。
        const headExists = await client.query(
          `SELECT 1 FROM conditions WHERE work_id = $1 AND counterparty_id = $2 AND direction = 'in' AND kind = 'license'
             AND license_fee_basis = 'in_lieu' AND first_edition_price IS NOT NULL AND status IN ('active', 'scheduled', 'draft') LIMIT 1`,
          [workId, counterpartyId]);
        let headGiven = (headExists.rows.length ?? 0) > 0;
        const out: Array<{ usageType: ConditionUsageType; id: number; conditionNo: string | null; existed: boolean }> = [];
        const agreementId = input.agreementId === undefined ? (c.agreement_id ? Number(c.agreement_id) : null) : input.agreementId;
        for (const rate of rates) {
          // 重複のガード：同じ 作品 × パート × 受注者 × 利用形態 の生きた条件は作らない。
          const existing = await client.query(
            `SELECT id, condition_no FROM conditions
              WHERE work_id = $1 AND counterparty_id = $2 AND direction = 'in' AND kind = 'license'
                AND usage_type = $3 AND work_part_id IS NOT DISTINCT FROM $4
                AND status IN ('active', 'scheduled', 'draft') LIMIT 1`,
            [workId, counterpartyId, rate.usageType, partId]);
          const hit = existing.rows[0] as { id: number; condition_no: string | null } | undefined;
          if (hit) { out.push({ usageType: rate.usageType, id: Number(hit.id), conditionNo: hit.condition_no, existed: true }); continue; }
          const head = !headGiven;
          const one: ConditionInput = {
            matterId: c.matter_id ? Number(c.matter_id) : null,
            name: conditionNameFor({ workTitle, usageType: rate.usageType, partName }) ?? `${workTitle}｜利用許諾`,
            direction: "in", kind: "license", counterpartyId, agreementId, workId, workPartId: partId,
            usageType: rate.usageType, licenseFeeBasis: "in_lieu",
            pricingModel: "revenue_rate", ratePpm: Math.round(rate.ratePct * 10000),
            ...(head ? {
              firstEditionPrice: Math.round(fe.price), firstEditionCopies: receipts ? 1 : Math.floor(fe.copies),
              firstEditionRatePpm: Math.round(fe.ratePct * 10000),
              royaltyExemptFirstCopies: fe.exemptCopies ? Math.floor(fe.exemptCopies) : null,
              confirmWithinDays: c.confirm_within_days ? Number(c.confirm_within_days) : 45
            } : {}),
            priceBasis: fe.priceBasis,
            royaltyExemptLaterPct: input.exemptLaterPct ?? null,
            creditNotice: input.creditNotice ?? null, creditFromWork: input.creditFromWork ?? false,
            paymentTerms: (rate.usageType === "pub_digital" ? String(input.digitalPaymentTerms ?? "").trim() : "") || String(input.paymentTerms ?? "").trim() || null,
            // 電子の集計期間の文が読めれば、計算書の回の周期も入れる（時限式）。
            ...(rate.usageType === "pub_digital" && readDigitalCycle(input.digitalPaymentTerms)
              ? { settlementMode: "term_bound" as const, settlementCycle: settlementCycleOf(readDigitalCycle(input.digitalPaymentTerms)!.cycle) } : {}),
            sublicensable: input.sublicense ? input.sublicense !== "no" : null,
            sublicenseConsent: input.sublicense === "covered" ? "covered" : input.sublicense === "consent" ? "required" : null,
            currency: String(c.currency ?? "JPY"),
            termStart: input.termStart ?? dateStr(c.term_start) ?? null, termEnd: input.termEnd ?? null,
            autoRenew: input.autoRenew ?? null, renewMonths: input.renewMonths ?? null,
            exclusivity: rate.exclusivity ?? input.exclusivity ?? "non_exclusive",
            scopes: input.scopes?.length ? input.scopes : undefined,
            notes: `業務委託（${String(c.name ?? "")}）の成果物の利用許諾。初版の利用許諾料（仮計算 金${provisional.toLocaleString("ja-JP")}円）は委託料として支払い、受領後${c.confirm_within_days ? Number(c.confirm_within_days) : 45}日以内に確定。${c.pay_on ? `支払期日 ${dateStr(c.pay_on)}。` : ""}計算書の対象は 2 版目以降`
          };
          validateConditionInput(one);
          const made = await this.createWithin(client, one, actor);
          headGiven = headGiven || head;
          out.push({ usageType: rate.usageType, ...made, existed: false });
          await client.query(
            `INSERT INTO condition_fee_covers (license_condition_id, service_condition_id)
             VALUES ($1, $2) ON CONFLICT DO NOTHING`, [made.id, serviceConditionId]);
        }
        await recordAudit(client, {
          actor, action: "condition.in_lieu_licenses", targetType: "condition", targetId: serviceConditionId,
          detail: { created: out.filter((o) => !o.existed).map((o) => o.id), existed: out.filter((o) => o.existed).map((o) => o.id) }
        });
        return { licenseConditions: out };
      });
    } catch (error) { throw translate(error); }
  }

  async createWithin(client: Queryable, input: ConditionInput, actor: string)
    : Promise<{ id: number; conditionNo: string | null }> {
    let name = String(input.name ?? "").trim();
    // 業務委託（委託料）の条件名は 作品名（原作名）_業務名。同じ名前があれば _2, _3 …（naming.ts）。
    if (input.kind === "service" && name) {
      const work = input.workId
        ? (await client.query("SELECT title, to_jsonb(w) ->> 'source_title' AS source_title FROM works w WHERE w.id = $1",
                              [input.workId])).rows[0] as { title?: string; source_title?: string | null } | undefined
        : undefined;
      name = serviceConditionNameFor(work?.title ?? null, name, work?.source_title ?? null);
      const same = await client.query(
        "SELECT name FROM conditions WHERE status <> 'void' AND (name = $1 OR left(name, length($1) + 1) = $1 || '_')", [name]);
      name = withSerial(name, (same.rows as Array<{ name: string }>).map((r) => r.name));
    }
    const pricing = input.pricingModel ?? "none";
    const flatAmount = flatAmountOf(input);
    // 決済の型（A-071）。型に要る値だけ保存する。空なら未設定（004 の移行規則で埋まる）。
    const settlement = normalizeSettlementRule(input);
    // 準委任の時間精算（A-073）。委託料だけが持つ。
    if (input.timeSettlement && input.kind !== "service") {
      throw new DomainError("VALIDATION", "時間精算は委託料の条件だけに付けられます");
    }
    const time = normalizeTimeSettlement(input);
    {
        const party = await client.query(
          "SELECT id, name FROM parties WHERE id = $1", [input.counterpartyId]);
        if (!party.rows[0]) {
          throw new DomainError("NOT_FOUND", `取引先 ${input.counterpartyId} が見つかりません`);
        }
        if (input.workId) {
          const w = await client.query("SELECT id FROM works WHERE id = $1", [input.workId]);
          if (!w.rows[0]) throw new DomainError("NOT_FOUND", `作品 ${input.workId} が見つかりません`);
        }
        if (input.workPartId) {
          const wp = await client.query(
            "SELECT id FROM work_parts WHERE id = $1 AND work_id = $2",
            [input.workPartId, input.workId]);
          if (!wp.rows[0]) {
            throw new DomainError("VALIDATION", "指定したパートはその作品のものではありません");
          }
        }

        const no = String(input.conditionNo ?? "").trim()
          || await allocateNumber(client, { prefix: "CL", table: "conditions", column: "condition_no" });

        const inserted = await client.query(
          `INSERT INTO conditions (condition_no, agreement_id, direction, kind, name, counterparty_id,
                                   work_id, work_part_id, exclusivity, sublicensable, sublicense_consent,
                                   term_start, term_end, delivery_due, currency, pricing_model,
                                   rate_ppm, unit_amount, flat_amount, mg_amount, ag_amount,
                                   tax_category, payment_terms, cycle, status, notes,
                                   spec, deliverable_ownership, order_no,
                                   quantity, contract_form, usage_type,
                                   auto_renew, renew_months, renew_stopped_on, license_fee_basis,
                                   target_party_id, statement_timing, unit_label,
                                   settlement_mode, settlement_count, settlement_cycle, settlement_grace_days,
                                   time_settlement, hours_included, overage_unit_amount, shortfall_unit_amount,
                                   reward_label, royalty_exempt_first_copies, royalty_exempt_later_pct,
                                   credit_notice, credit_from_work,
                                   first_edition_price, first_edition_copies, first_edition_rate_ppm, confirm_within_days, price_basis)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
                   $16, $17, $18, $19, $20, $21, $22, $23, $24, 'active', $25, $26, $27, $28,
                   $29, $30, $31, $32, $33, $34, $35, $36, $37, $38, $39, $40, $41, $42,
                   $43, $44, $45, $46, $47, $48, $49, $50, $51, $52, $53, $54, $55, $56)
           RETURNING id, condition_no`,
          [no, input.agreementId ?? null, input.direction, input.kind, name, input.counterpartyId,
           input.workId ?? null, input.workPartId ?? null,
           input.exclusivity ?? null, input.sublicensable ?? null, input.sublicenseConsent ?? null,
           input.termStart ?? null, input.termEnd ?? null, input.deliveryDue ?? null,
           input.currency ?? "JPY", pricing,
           input.ratePpm ?? null, input.unitAmount ?? null, flatAmount,
           input.mgAmount ?? null, input.agAmount ?? null,
           input.taxCategory ?? "taxable", input.paymentTerms ?? null, input.cycle ?? null,
           input.notes ?? null, input.spec ?? null, input.deliverableOwnership ?? null,
           input.orderNo ?? null,
           input.quantity ?? null, readContractForm(input.contractForm), input.usageType ?? null,
           input.autoRenew ?? null, input.renewMonths ?? null, input.renewStoppedOn ?? null,
           input.licenseFeeBasis ?? "separate",
           input.targetPartyId ?? null, input.statementTiming ?? null,
           String(input.unitLabel ?? "").trim() || null,
           settlement.mode, settlement.count, settlement.cycle, settlement.graceDays,
           time.timeSettlement, time.hoursIncluded, time.overageUnitAmount, time.shortfallUnitAmount,
           String(input.rewardLabel ?? "").trim() || null,
           input.royaltyExemptFirstCopies ?? null, input.royaltyExemptLaterPct ?? null,
           String(input.creditNotice ?? "").trim() || null, input.creditFromWork === true,
           input.firstEditionPrice ?? null, input.firstEditionCopies ?? null,
           input.firstEditionRatePpm ?? null, input.confirmWithinDays ?? null, input.priceBasis ?? null]);
        const row = inserted.rows[0] as { id: number; condition_no: string | null };
        const id = Number(row.id);
        // 再許諾の種類（翻訳版／その他）。選んだときだけ書く。
        if (input.sublicenseKind) {
          await client.query("UPDATE conditions SET sublicense_kind = $2 WHERE id = $1", [id, input.sublicenseKind]);
        }
        // 版元からの再許諾（241）。印を付けたときだけ書く（241 の前の DB で、印なしの登録を止めない）。
        if (input.publisherSublicense) {
          await client.query("UPDATE conditions SET publisher_sublicense = true, publisher_sublicensee = $2 WHERE id = $1",
            [id, String(input.publisherSublicensee ?? "").trim() || null]);
        }

        // 許諾範囲。1件も入れなければ、その次元は無制限として扱われる。
        // 出版の利用形態は媒体の範囲も一緒に入れる（古い読み手は範囲を見る）。
        const scopes: ConditionScope[] = [...(input.scopes ?? [])];
        const media = pubMediaOfUsage(input.usageType);
        if (media && !scopes.some((s) => s.scopeType === "media")) {
          scopes.push({ scopeType: "media", label: PUB_MEDIA_LABEL[media], code: media });
        }
        for (const [index, scope] of scopes.entries()) {
          const label = String(scope.label ?? "").trim();
          if (!label) continue;
          await client.query(
            `INSERT INTO condition_scopes (condition_id, scope_type, label, code, sort_order)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (condition_id, scope_type, label) DO NOTHING`,
            [id, scope.scopeType, label, scope.code ?? null, index]);
        }

        await recordAudit(client, {
          actor, action: "condition.create", targetType: "condition", targetId: id,
          detail: { name, direction: input.direction, kind: input.kind,
                    conditionNo: row.condition_no, counterparty: party.rows[0].name,
                    pricingModel: pricing }
        });
        // 案件から作られたなら、その場で繋ぐ。あとから繋ぐ導線を通らせると
        // 「作ったのに案件に出てこない」が起きる。
        if (input.matterId) {
          const m = await client.query(
            "SELECT id FROM matters WHERE id = $1", [input.matterId]);
          if (!m.rows[0]) {
            throw new DomainError("NOT_FOUND", `案件 ${input.matterId} が見つかりません`);
          }
          await client.query(
            `INSERT INTO matter_links (matter_id, target_type, target_ref, relation, snapshot)
             VALUES ($1, 'condition', $2, 'covers', $3::jsonb)
             ON CONFLICT (matter_id, target_type, target_ref) DO NOTHING`,
            [input.matterId, String(id),
             JSON.stringify({ conditionNo: row.condition_no, kind: input.kind })]);
        }

        return { id, conditionNo: row.condition_no };
    }
  }

  /**
   * 相手先の変更。書くのは conditions.counterparty_id の1行だけ。
   * 文書・支払・案件は参照で追随するので書き換えない。
   */
  async changeCounterparty(id: number, partyId: number, actor: string): Promise<WriteResult> {
    try {
      return await inTransaction(this.database, async (client) => {
        const before = await this.repository.requireExisting(client, id);
        const party = await client.query("SELECT id, name FROM parties WHERE id = $1", [partyId]);
        if (!party.rows[0]) throw new DomainError("NOT_FOUND", `取引先 ${partyId} が見つかりません`);

        const updated = await client.query(
          "UPDATE conditions SET counterparty_id = $2, updated_at = now() WHERE id = $1 RETURNING id",
          [id, partyId]
        );
        const resolvesThrough = await this.countReferences(client, id);
        await recordAudit(client, {
          actor, action: "condition.change_counterparty", targetType: "condition", targetId: id,
          detail: { from: before.counterparty_id, to: partyId, name: party.rows[0].name }
        });
        return {
          changed: [{ target: "conditions.counterparty_id", rows: updated.rowCount ?? 0 }],
          resolvesThrough
        };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 金額・期間などの変更。V2 には存在しなかった経路。
   * 実績（condition_events）を持つ条件は履歴を壊さないため改訂（新しい行）にする。
   */
  /**
   * 契約期間の更新。終了日を新しい日付に伸ばす。
   *
   * 実績・支払が無ければその場で書き換え、支払が立っていれば改訂（新版）にする。
   * 料率・締めは変えない。台帳の条件の一覧から、1本ずつでもまとめてでも押せる。
   */
  async renewTerm(id: number, newEnd: string, actor: string, reason?: string | null):
    Promise<{ id: number; conditionNo: string | null; mode: "in_place" | "revised"; from: string | null; to: string }> {
    try {
      const before = await this.database.query(
        `SELECT id, condition_no, status, term_start, term_end, auto_renew, renew_months, renew_stopped_on
           FROM conditions WHERE id = $1`, [id]);
      const row = before.rows[0] as { condition_no: string | null; status: string; term_start: unknown; term_end: unknown;
                                      auto_renew: unknown; renew_months: unknown; renew_stopped_on: unknown } | undefined;
      if (!row) throw new DomainError("NOT_FOUND", `条件 ${id} が見つかりません`);
      const from = dateStr(row.term_end);
      // 自動更新の条件は、終了日（当初の満了日）を書き換えない。更新した回数といまの期間は、当初の満了日と
      // 更新の単位から数えて出す（conditions/renewal.ts）ので、書き換えると「更新 0回」に戻る。
      const blocked = autoRenewBlocksTermRewrite({
        termStart: dateStr(row.term_start), termEnd: from, autoRenew: row.auto_renew === true,
        renewMonths: row.renew_months == null ? null : Number(row.renew_months), renewStoppedOn: dateStr(row.renew_stopped_on)
      });
      if (blocked) throw new DomainError("VALIDATION", blocked);
      if (from && newEnd <= from) {
        throw new DomainError("VALIDATION", `新しい終了日 ${newEnd} は、いまの終了日 ${from} より後にしてください`);
      }
      const why = String(reason ?? "").trim() || `契約期間の更新（${from ?? "期限なし"} → ${newEnd}）`;
      let mode: "in_place" | "revised" = "in_place";
      try {
        await this.updateEconomics(id, { termEnd: newEnd }, actor, null, { inPlace: true });
      } catch (error) {
        // 支払が立っている条件は直接書き換えられない。改訂（新版）で伸ばす。
        if (!(error instanceof DomainError && error.code === "CONFLICT" && /支払が立っている/.test(error.message))) throw error;
        await this.updateEconomics(id, { termEnd: newEnd }, actor, null);
        mode = "revised";
      }
      await recordAudit(this.database, {
        actor, action: "condition.renew_term", targetType: "condition", targetId: id,
        detail: { from, to: newEnd, mode, reason: why }
      });
      return { id, conditionNo: row.condition_no, mode, from, to: newEnd };
    } catch (error) { throw translate(error); }
  }

  async updateEconomics(
    id: number, patch: EconomicsPatch, actor: string, effectiveFrom?: string | null,
    /**
     * inPlace：実績や文書があっても改訂にせず、その場で書き換える（台帳の整理用）。
     * allowPaid：支払が立っている条件も通す（2026-12-02 の決定：過去の発注を台帳に整理するときは、そのまま上書きする。
     * 払った支払・決定済みの文書は変えないので、過去の書類と数字が合わなくなることがある。監査に残す）。
     */
    options: { inPlace?: boolean; allowPaid?: boolean } = {}
  ): Promise<WriteResult> {
    // 決済の型（A-071）は 4 列で 1 組。型が来たら要る値だけに整えて 4 列とも書く。
    if (patch.settlementMode !== undefined) {
      const rule = normalizeSettlementRule(patch);
      patch = { ...patch, settlementMode: rule.mode, settlementCount: rule.count,
                settlementCycle: rule.cycle, settlementGraceDays: rule.graceDays };
    }
    // 準委任の時間精算（A-073）も 4 列で 1 組。
    if (patch.timeSettlement !== undefined) {
      const time = normalizeTimeSettlement(patch);
      patch = { ...patch, ...time };
    }
    const entries = (Object.keys(patch) as Array<keyof EconomicsPatch>)
      .filter((key) => patch[key] !== undefined)
      .map((key) => ({ column: ECONOMICS_COLUMNS[key], value: patch[key] as unknown }));
    if (!entries.length) throw new DomainError("VALIDATION", "変更する項目がありません");
    // 種類と計算方式は直接編集のときだけ。改訂で変えると、過去の計算根拠が別物になる。
    if ((patch.kind !== undefined || patch.pricingModel !== undefined) && !options.inPlace) {
      throw new DomainError("VALIDATION", "種類と計算方式は「直接編集」のときだけ変えられます");
    }

    try {
      return await inTransaction(this.database, async (client) => {
        const before = await this.repository.requireExisting(client, id);
        if (before.status === "void") {
          throw new DomainError("CONFLICT", "無効化された条件は編集できません");
        }
        if (before.status === "superseded") {
          throw new DomainError("CONFLICT", "旧版の条件は編集できません。最新版を編集してください");
        }
        if (patch.workId) {
          const w = await client.query("SELECT id FROM works WHERE id = $1", [patch.workId]);
          if (!w.rows[0]) throw new DomainError("NOT_FOUND", `作品 ${patch.workId} が見つかりません`);
        }
        // 通貨は、その条件（版をまたいで）に実績や支払が付いていない間だけ変えられる。
        // 付いたあとに変えると、記録済みの金額が別の通貨として読まれる。
        if (patch.currency !== undefined && patch.currency !== before.currency) {
          await this.assertCurrencyChangeable(client, id, before.series_id ?? null);
        }

        // 直接編集：実績や文書があっても改訂にせず、その場で書き換える。
        // 台帳の整理（移行データの直し）のための口。支払が立っている条件は断る
        // （払った額の根拠が書き換わる）。決定済みの文書は焼き付いた値のまま残る。
        if (options.inPlace) {
          const paid = await client.query(
            `SELECT string_agg(DISTINCT COALESCE(y.payment_no, '#' || y.id::text), '・') AS nos, count(DISTINCT y.id)::int AS n
               FROM payment_allocations al
               JOIN payments y ON y.id = al.payment_id
              WHERE y.status <> 'canceled'
                AND al.condition_id IN (SELECT x.id FROM conditions x
                                         WHERE COALESCE(x.series_id, x.id) = COALESCE($2::bigint, $1::bigint))`,
            [id, before.series_id ?? null]);
          const row = paid.rows[0] as { nos: string | null; n: number } | undefined;
          if (row && Number(row.n) > 0 && !options.allowPaid) {
            throw new DomainError("CONFLICT",
              `支払が立っているので直接編集できません（${row.nos ?? ""}）。支払を取り消すか、改訂で直してください`,
              { blockingPayments: await blockingPayments(client, { conditionSeriesOf: id }) });
          }
          if (patch.kind !== undefined) await this.assertKindAllowed(client, id, patch.kind);
          const result = await this.updateInPlace(client, id, entries, actor,
            effectiveFrom ? { effective_from: effectiveFrom } : {});
          await recordAudit(client, {
            actor, action: "condition.update", targetType: "condition", targetId: id,
            detail: { patch, mode: options.allowPaid ? "in_place_reorg" : "in_place_forced",
                      ...(row && Number(row.n) > 0 ? { paidPayments: row.nos } : {}) }
          });
          return result;
        }

        // 未来の日付を指定されたら「予約」にする。契約変更を締結した日に
        // 記録できないと、その日まで人が覚えているしかない。
        const startsLater = effectiveFrom !== null && effectiveFrom !== undefined
          && effectiveFrom > await this.today(client);

        if (startsLater) {
          if (before.status === "scheduled") {
            // 予約そのものを直しているだけ。まだ効いていないので上書きでよい。
            return await this.updateInPlace(client, id, entries, actor,
              { effective_from: effectiveFrom });
          }
          const pending = await client.query(
            `SELECT id, condition_no, effective_from FROM conditions
              WHERE series_id = $1 AND status = 'scheduled' AND id <> $2
              ORDER BY effective_from LIMIT 1`,
            [before.series_id ?? id, id]);
          const already = pending.rows[0] as
            { condition_no: string | null; effective_from: unknown } | undefined;
          if (already) {
            throw new DomainError("CONFLICT",
              `すでに ${dateStr(already.effective_from) ?? "?"} 適用の改訂が予定されています。` +
              "先にそれを直すか取り消してください");
          }
          const revisedTo = await this.revise(client, id, entries, effectiveFrom, "scheduled");
          await recordAudit(client, {
            actor, action: "condition.schedule_revision", targetType: "condition", targetId: id,
            detail: { patch, revisedTo, effectiveFrom }
          });
          return {
            changed: [{ target: `conditions（${effectiveFrom} 適用の改訂を予約）`, rows: 1 }],
            resolvesThrough: await this.countReferences(client, id),
            revisedTo
          };
        }

        const consumed = await client.query(
          "SELECT count(*)::int AS n FROM condition_events WHERE condition_id = $1 AND status = 'active'",
          [id]
        );
        const hasHistory = Number((consumed.rows[0] as { n: number }).n) > 0;

        if (!hasHistory) {
          const sets = entries.map((e, i) => `${e.column} = $${i + 2}`).join(", ");
          const updated = await client.query(
            `UPDATE conditions SET ${sets}, updated_at = now() WHERE id = $1 RETURNING id`,
            [id, ...entries.map((e) => e.value)]
          );
          await this.syncFirstEditionToCovers(client, id);
          await recordAudit(client, {
            actor, action: "condition.update", targetType: "condition", targetId: id,
            detail: { patch, mode: "in_place" }
          });
          return {
            changed: [{ target: "conditions", rows: updated.rowCount ?? 0 }],
            resolvesThrough: await this.countReferences(client, id)
          };
        }

        // 実績があるので改訂する。旧版は残し、新版へ superseded_by_id で繋ぐ。
        // 適用日の指定が無ければ今日から。JS の時計ではなく SQL の current_date に
        // 任せる（時差で1日ずれる）。
        const revisedTo = await this.revise(client, id, entries, effectiveFrom ?? null, "active");
        await recordAudit(client, {
          actor, action: "condition.revise", targetType: "condition", targetId: id,
          detail: { patch, revisedTo, reason: "実績があるため改訂" }
        });
        return {
          changed: [
            { target: "conditions（新版を作成）", rows: 1 },
            { target: "conditions（旧版を superseded に）", rows: 1 }
          ],
          resolvesThrough: await this.countReferences(client, id),
          revisedTo
        };
      });
    } catch (error) { throw translate(error); }
  }

  /** 許諾範囲の置き換え。地域・言語・媒体をまとめて差し替える。 */
  async replaceScopes(id: number, scopes: ConditionScope[], actor: string): Promise<WriteResult> {
    try {
      return await inTransaction(this.database, async (client) => {
        await this.repository.requireExisting(client, id);
        const removed = await client.query("DELETE FROM condition_scopes WHERE condition_id = $1", [id]);
        let written = 0;
        for (const [index, scope] of scopes.entries()) {
          const label = String(scope.label ?? "").trim();
          if (!label) continue;
          const r = await client.query(
            `INSERT INTO condition_scopes (condition_id, scope_type, label, code, sort_order)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (condition_id, scope_type, label) DO NOTHING`,
            [id, scope.scopeType, label, scope.code ?? null, index]
          );
          written += r.rowCount ?? 0;
        }
        await recordAudit(client, {
          actor, action: "condition.replace_scopes", targetType: "condition", targetId: id,
          detail: { removed: removed.rowCount ?? 0, written }
        });
        return {
          changed: [{ target: "condition_scopes", rows: written }],
          resolvesThrough: await this.countReferences(client, id)
        };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 共著の取り分の置き換え（A-068。docs/royalty-shares.md）。
   *
   * 取り分は「条件の全体率を、当社から直接払う権利者ごとに何 % に分けるか」。
   * 代表 1 者が受け取って自分で分配する契約は、ここでは何も持たない（空にする）。
   *
   * 取得（IN）の料率の許諾条件にだけ付けられる。MG・AG のある条件には付けない。
   * 受取人ごとの計算書で前払保証の消化を分けて数える道がまだ無く、二重に相殺
   * されるおそれがあるため。付けたいときは MG・AG を外してから。
   */
  async replaceShares(
    id: number, shares: Array<{ partyId: number; sharePpm: number; note?: string | null; viaCounterparty?: boolean | null }>, actor: string,
    /** 分配を誰がするか（A-070）。空は direct。取り分が空なら意味を持たない（null にする）。 */
    distribution: "direct" | "representative" | null = null,
    /**
     * 同じ作品の他の料率の許諾条件（紙・電子）にも同じ按分を入れる。
     * 紙と電子で按分は同じ契約がふつうで、二度打ちすると片方だけ直し忘れる。
     */
    options: { applyToWork?: boolean } = {}
  ): Promise<WriteResult> {
    try {
      return await inTransaction(this.database, async (client) => {
        const rows = shares.map((s) => ({ partyId: Number(s.partyId), sharePpm: Number(s.sharePpm),
                                          note: String(s.note ?? "").trim() || null,
                                          // 許諾者経由（221）は当社から各人に払う条件でだけ意味を持つ。許諾者から分配なら持たない。
                                          viaCounterparty: distribution !== "representative" && s.viaCounterparty === true }));
        const cp = (await client.query("SELECT counterparty_id FROM conditions WHERE id = $1", [id])).rows[0] as { counterparty_id?: number } | undefined;
        validateShareInput(rows, cp?.counterparty_id ?? null);
        if (rows.length) {
          const found = await client.query(
            "SELECT id FROM parties WHERE id = ANY($1::bigint[])", [rows.map((r) => r.partyId)]);
          if ((found.rows as Array<{ id: number }>).length !== rows.length) {
            throw new DomainError("NOT_FOUND", "取り分の権利者に、登録の無い取引先が混ざっています");
          }
        }
        const first = await this.writeSharesOf(client, id, rows, distribution, actor);
        const changed: WriteResult["changed"] = [{ target: "condition_shares", rows: first.written }];
        if (options.applyToWork && first.workId) {
          // 同じ作品の、生きている取得・許諾・料率の条件（改訂の系列は 1 本と数える）。
          const siblings = (await client.query(
            `SELECT c.id, c.condition_no FROM conditions c
              WHERE c.work_id = $2 AND c.id <> $1 AND c.direction = 'in' AND c.kind = 'license'
                AND c.pricing_model = 'revenue_rate' AND c.status IN ('active', 'scheduled')
                AND COALESCE(c.series_id, c.id) <> (SELECT COALESCE(x.series_id, x.id) FROM conditions x WHERE x.id = $1)
              ORDER BY c.id`, [id, first.workId])).rows as Array<{ id: number; condition_no: string | null }>;
          for (const sib of siblings) {
            const r = await this.writeSharesOf(client, Number(sib.id), rows, distribution, actor);
            changed.push({ target: `condition_shares:${sib.condition_no ?? `#${sib.id}`}`, rows: r.written });
          }
        }
        return { changed, resolvesThrough: await this.countReferences(client, id) };
      });
    } catch (error) { throw translate(error); }
  }

  /** 条件 1 本の取り分を入れ直す。検証もここ。 */
  private async writeSharesOf(
    client: Queryable, id: number,
    rows: Array<{ partyId: number; sharePpm: number; note: string | null; viaCounterparty?: boolean }>,
    distribution: "direct" | "representative" | null, actor: string
  ): Promise<{ written: number; workId: number | null }> {
    const existing = await this.repository.requireExisting(client, id);
    const head = (await client.query(
      "SELECT condition_no, direction, kind, pricing_model, mg_amount, ag_amount, work_id FROM conditions WHERE id = $1", [id]
    )).rows[0] as Record<string, any> | undefined;
    if (!head) throw new DomainError("NOT_FOUND", `条件 ${id} が見つかりません`);
    const tag = head.condition_no ? `${head.condition_no}：` : "";
    if (rows.length) {
      if (head.direction !== "in" || head.kind !== "license") {
        throw new DomainError("VALIDATION", `${tag}取り分を付けられるのは、取得（IN）の許諾条件だけです`);
      }
      if (head.pricing_model !== "revenue_rate") {
        throw new DomainError("VALIDATION", `${tag}取り分を付けられるのは料率の条件だけです（買い切りは定額の条件 1 本で持ちます）`);
      }
      // 代表が分配する契約は、計算書も支払も相手先 1 件のまま。前払保証の消化も分けないので MG・AG があってよい。
      if (distribution !== "representative" && (Number(head.mg_amount ?? 0) > 0 || Number(head.ag_amount ?? 0) > 0)) {
        throw new DomainError("VALIDATION", `${tag}MG・AG のある条件には取り分を付けられません。先に MG・AG を外してください`);
      }
      // 代表（条件の相手先）が取り分に入っていなくてよい：代表は全額を受け取り、全額を共著者等に分配する
      // （例：許諾者 1% をそのまま編集者に払う）。条件書には代表の取り分を書かない（pub-terms.ts licensorShareNote）。
    }
    const removed = await client.query("DELETE FROM condition_shares WHERE condition_id = $1", [id]);
    const mode = rows.length ? (distribution === "representative" ? "representative" : "direct") : null;
    await client.query("UPDATE conditions SET distribution = $2, updated_at = now() WHERE id = $1", [id, mode]);
    // 許諾者経由（221）の印。列が無い DB（221 を当てる前）では、印を付けようとしたときだけ断る。
    const via = mode === "direct" && rows.some((r) => r.viaCounterparty);
    if (via && !(await hasViaColumn(client))) {
      throw new DomainError("VALIDATION", "「許諾者経由」はまだ使えません（データベースの更新 221 が当たっていません）");
    }
    if (via) {
      const cp = (await client.query("SELECT counterparty_id FROM conditions WHERE id = $1", [id])).rows[0] as { counterparty_id?: number | null } | undefined;
      if (!cp?.counterparty_id) throw new DomainError("VALIDATION", `${tag}相手先（許諾者）の無い条件に「許諾者経由」は付けられません`);
      if (rows.some((r) => r.viaCounterparty && Number(r.partyId) === Number(cp.counterparty_id))) {
        throw new DomainError("VALIDATION", `${tag}許諾者その人の取り分には「許諾者経由」を付けられません`);
      }
    }
    let written = 0;
    for (const [index, row] of rows.entries()) {
      const r = await client.query(
        via
          ? `INSERT INTO condition_shares (condition_id, party_id, share_ppm, sort_order, note, via_counterparty)
             VALUES ($1, $2, $3, $4, $5, $6)`
          : `INSERT INTO condition_shares (condition_id, party_id, share_ppm, sort_order, note)
             VALUES ($1, $2, $3, $4, $5)`,
        via ? [id, row.partyId, row.sharePpm, index, row.note, row.viaCounterparty === true]
            : [id, row.partyId, row.sharePpm, index, row.note]);
      written += r.rowCount ?? 0;
    }
    await recordAudit(client, {
      actor, action: "condition.replace_shares", targetType: "condition", targetId: id,
      detail: { removed: removed.rowCount ?? 0, written, distribution: mode,
                shares: rows.map((r) => ({ partyId: r.partyId, sharePpm: r.sharePpm, ...(via && r.viaCounterparty ? { via: true } : {}) })) }
    });
    return { written, workId: head.work_id === null || head.work_id === undefined ? null : Number(head.work_id) };
  }

  /**
   * 改訂版を作る。
   *
   * status='active' なら即座に効かせて旧版を superseded にする。
   * status='scheduled' なら旧版は生きたまま置く。active のまま2行あると、
   * conditions を status='active' で絞っている8箇所が同じ条件を二重に数える。
   */
  /** データベースの今日。アプリの時計と食い違わせない（時差で1日ずれる）。 */
  /**
   * 条件の無効化。削除の1段目。
   *
   * 行は消さない。状態を void にして理由を残す。無効化した条件は一覧・
   * アウト条件の候補・文書作成から消え、編集も実績の追加もできなくなる。
   * 発行済みの文書や支払は、この条件を今までどおり指し続ける（紙に出た
   * 事実は変わらない）。
   *
   * 消してよいかどうかは、この段階では問わない。参照があっても無効化は
   * できる。参照の無いものだけが、次の段（remove）で本当に消える。
   */
  /**
   * 完了扱いにする（A-028）。
   *
   * 支払済みは事実（割当）から導くのが本筋で、これは V1・V2 で払い終えて V3 に
   * 支払の記録が無い条件などを、理由つきで閉じる口。状態は変えない（active の
   * まま）。実績や文書は今までどおり作れるが、一覧と候補では「完了」に畳まれる。
   */
  async close(id: number, reason: string, actor: string): Promise<WriteResult> {
    const why = String(reason ?? "").trim();
    if (!why) throw new DomainError("VALIDATION", "完了扱いにする理由は必須です（V2 で支払済み など）");
    try {
      return await inTransaction(this.database, async (client) => {
        const before = await this.repository.requireExisting(client, id);
        if (before.status === "void" || before.status === "superseded") {
          throw new DomainError("CONFLICT", "無効化または改訂済みの条件は完了扱いにできません");
        }
        const r = await client.query(
          `UPDATE conditions SET closed_at = now(), closed_reason = $2, closed_by = $3, updated_at = now()
            WHERE id = $1 AND closed_at IS NULL RETURNING id`, [id, why, actor]);
        if (!r.rows[0]) throw new DomainError("CONFLICT", "すでに完了扱いです");
        await recordAudit(client, {
          actor, action: "condition.close", targetType: "condition", targetId: id,
          detail: { reason: why, conditionNo: before.condition_no }
        });
        return { changed: [{ target: "conditions（完了扱い）", rows: 1 }], resolvesThrough: [] };
      });
    } catch (error) { throw translate(error); }
  }

  /** 閉じた種類の列（closed_kind。199）があるか。無い DB でも完了扱いと取り消しは動かす。 */
  private closedKindReady: boolean | null = null;
  private async hasClosedKind(client: Queryable): Promise<boolean> {
    if (this.closedKindReady !== null) return this.closedKindReady;
    const r = await client.query(
      `SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'conditions' AND column_name = 'closed_kind'`);
    this.closedKindReady = r.rows.length > 0;
    return this.closedKindReady;
  }

  /**
   * 過去分として完了（マップの「過去分として完了」。199）。
   *
   * 過去の検収・支払を V3 で追いきれない条件を、まとめて閉じる。完了扱い（払い終えたことを確かめて
   * 閉じる）とは種類を分ける（closed_kind = 'archived'）。閉じた条件は一覧・候補・止まりから畳まれる。
   * 無効・改訂済み・もう閉じている条件は飛ばして、理由を返す。取り消しは reopen（完了扱いと同じ口）。
   */
  async archive(ids: number[], reason: string, actor: string): Promise<{ archived: number[]; skipped: Array<{ conditionId: number; reason: string }> }> {
    const why = String(reason ?? "").trim() || "過去分のため検収・支払を追跡しない";
    const list = [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (!list.length) throw new DomainError("VALIDATION", "条件を選んでください");
    try {
      return await inTransaction(this.database, async (client) => {
        if (!(await this.hasClosedKind(client))) {
          throw new DomainError("VALIDATION", "過去分として閉じる列がまだありません。infra/v3/199_condition_archived.sql を先に流してください");
        }
        const rows = (await client.query(
          `SELECT id, condition_no, status, closed_at FROM conditions WHERE id = ANY($1::bigint[]) FOR UPDATE`, [list])).rows as Array<Record<string, any>>;
        const found = new Map(rows.map((r) => [Number(r.id), r]));
        const archived: number[] = [];
        const skipped: Array<{ conditionId: number; reason: string }> = [];
        for (const id of list) {
          const r = found.get(id);
          if (!r) { skipped.push({ conditionId: id, reason: "条件が見つかりません" }); continue; }
          if (r.status === "void" || r.status === "superseded") { skipped.push({ conditionId: id, reason: "無効・改訂済みの条件" }); continue; }
          if (r.closed_at) { skipped.push({ conditionId: id, reason: "もう閉じています" }); continue; }
          archived.push(id);
        }
        if (archived.length) {
          await client.query(
            `UPDATE conditions SET closed_at = now(), closed_reason = $2, closed_by = $3, closed_kind = 'archived', updated_at = now()
              WHERE id = ANY($1::bigint[]) AND closed_at IS NULL`, [archived, why, actor]);
          for (const id of archived) {
            await recordAudit(client, {
              actor, action: "condition.archive", targetType: "condition", targetId: id,
              detail: { reason: why, conditionNo: found.get(id)?.condition_no ?? null }
            });
          }
        }
        return { archived, skipped };
      });
    } catch (error) { throw translate(error); }
  }

  /** 完了扱い・過去分の完了を取り消す。閉じた理由は監査に残る。 */
  async reopen(id: number, actor: string): Promise<WriteResult> {
    try {
      return await inTransaction(this.database, async (client) => {
        const before = await this.repository.requireExisting(client, id);
        const kind = (await this.hasClosedKind(client)) ? ", closed_kind = NULL" : "";
        const r = await client.query(
          `UPDATE conditions SET closed_at = NULL, closed_reason = NULL, closed_by = NULL${kind}, updated_at = now()
            WHERE id = $1 AND closed_at IS NOT NULL RETURNING id`, [id]);
        if (!r.rows[0]) throw new DomainError("CONFLICT", "完了扱いになっていません");
        await recordAudit(client, {
          actor, action: "condition.reopen", targetType: "condition", targetId: id,
          detail: { conditionNo: before.condition_no }
        });
        return { changed: [{ target: "conditions（完了扱いの取り消し）", rows: 1 }], resolvesThrough: [] };
      });
    } catch (error) { throw translate(error); }
  }

  async void(id: number, reason: string, actor: string): Promise<WriteResult> {
    const why = String(reason ?? "").trim();
    if (!why) throw new DomainError("VALIDATION", "無効化の理由は必須です");
    try {
      return await inTransaction(this.database, async (client) => {
        const before = await this.repository.requireExisting(client, id);
        if (before.status === "void") throw new DomainError("CONFLICT", "すでに無効化されています");
        if (before.status === "superseded") {
          throw new DomainError("CONFLICT",
            "旧版の条件は無効化できません。最新版を無効化してください");
        }
        await client.query(
          `UPDATE conditions
              SET status = 'void',
                  notes = concat_ws(E'\n', NULLIF(notes, ''), $2::text),
                  updated_at = now()
            WHERE id = $1`,
          [id, `無効化：${why}`]);
        await recordAudit(client, {
          actor, action: "condition.void", targetType: "condition", targetId: id,
          detail: { reason: why, conditionNo: before.condition_no, was: before.status }
        });
        return {
          changed: [{ target: "conditions（無効化）", rows: 1 }],
          resolvesThrough: await this.countReferences(client, id)
        };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 無効化の取り消し。無効にした条件を有効（適用開始が未来なら予約）に戻す。
   *
   * 無効化は行を残すので戻せる。戻せないのは、同じ系列に生きた版がある（改訂で退いた旧版を
   * 戻すと版が二重になる）ときと、同じ 作品 × 受注者 × 向き × 種別 × 利用形態 × パート の生きた
   * 条件がもうある（重複整理で畳んだ側を戻すと二重になる）とき。理由は備考に残し、監査にも残す。
   */
  async unvoid(id: number, reason: string, actor: string): Promise<WriteResult> {
    const why = String(reason ?? "").trim();
    if (!why) throw new DomainError("VALIDATION", "無効化を取り消す理由は必須です");
    try {
      return await inTransaction(this.database, async (client) => {
        const before = await this.repository.requireExisting(client, id);
        if (before.status !== "void") throw new DomainError("CONFLICT", "無効化していない条件です");
        const live = await client.query(
          `SELECT id, condition_no FROM conditions
            WHERE id <> $1 AND COALESCE(series_id, id) = COALESCE($2::bigint, $1) AND status IN ('active', 'scheduled') LIMIT 1`,
          [id, before.series_id]);
        const l = live.rows[0] as { id: number; condition_no: string | null } | undefined;
        if (l) {
          throw new DomainError("CONFLICT",
            `同じ条件の新しい版 ${l.condition_no ?? `#${l.id}`} が生きています。旧版は戻せません（直すならその版を直してください）`);
        }
        const dup = await client.query(
          `SELECT d.id, d.condition_no FROM conditions c
             JOIN conditions d ON d.id <> c.id AND d.status IN ('active', 'scheduled')
              AND d.counterparty_id = c.counterparty_id AND d.direction = c.direction AND d.kind = c.kind
              AND d.work_id IS NOT DISTINCT FROM c.work_id AND d.usage_type IS NOT DISTINCT FROM c.usage_type
              AND d.work_part_id IS NOT DISTINCT FROM c.work_part_id
            WHERE c.id = $1 AND c.work_id IS NOT NULL LIMIT 1`, [id]);
        const d = dup.rows[0] as { id: number; condition_no: string | null } | undefined;
        if (d) {
          throw new DomainError("CONFLICT",
            `同じ作品・相手先・利用形態の条件 ${d.condition_no ?? `#${d.id}`} が有効です。戻すと二重になります（そちらを無効にしてから）`);
        }
        const ef = dateStr(before.effective_from);
        const next = ef && ef > new Date().toISOString().slice(0, 10) ? "scheduled" : "active";
        await client.query(
          `UPDATE conditions
              SET status = $2,
                  notes = concat_ws(E'\n', NULLIF(notes, ''), $3::text),
                  updated_at = now()
            WHERE id = $1`,
          [id, next, `無効化の取り消し：${why}`]);
        await recordAudit(client, {
          actor, action: "condition.unvoid", targetType: "condition", targetId: id,
          detail: { reason: why, conditionNo: before.condition_no, to: next }
        });
        return { changed: [{ target: "conditions（無効化の取り消し）", rows: 1 }], resolvesThrough: [] };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 条件の削除。削除の2段目。
   *
   * 無効化してあるものだけを消す（無効化 → 削除の2段階）。いきなり消せる
   * 作りにすると、押し間違いが取り返せない。
   *
   * 何かがこの条件を指していれば消さない。文書・支払・計算書・実績・案件・
   * 派生条件・他の実績のアウト条件・改訂の系譜。どれも、消すと指す先を
   * 失う。何が指しているかを返し、人が判断できるようにする。
   * 予定明細と許諾範囲は条件の一部なので一緒に消える（ON DELETE CASCADE）。
   */
  async remove(id: number, actor: string, reason?: string): Promise<{ deleted: true; conditionNo: string | null }> {
    try {
      return await inTransaction(this.database, async (client) => {
        const before = await this.repository.requireExisting(client, id);
        if (before.status !== "void") {
          throw new DomainError("VALIDATION",
            "先に無効化してください（無効化 → 削除の2段階）。無効化すると一覧から消え、" +
            "何も指していなければ削除できます");
        }
        const blockers = await this.countDeleteBlockers(client, id);
        if (blockers.length) {
          throw new DomainError("CONFLICT",
            "この条件を指しているものがあるので削除できません：" +
            blockers.map((b) => `${b.target} ${b.rows} 件`).join("、") +
            "。無効化のままにしておいてください");
        }
        await client.query("DELETE FROM conditions WHERE id = $1", [id]);
        // 理由は任意（条件画面の削除は無効化のときに理由を取っている）。
        // 片づけの画面からはまとめて消すので、そのときの理由を残す。
        const why = String(reason ?? "").trim();
        await recordAudit(client, {
          actor, action: "condition.delete", targetType: "condition", targetId: id,
          detail: { conditionNo: before.condition_no, ...(why ? { reason: why } : {}) }
        });
        return { deleted: true, conditionNo: before.condition_no };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 削除を止めるもの。countReferences より広い。
   * あちらは「表示が追随するもの」を数える。こちらは「消すと指す先を失うもの」。
   * 取り消した実績も数える。取り消しの記録がこの条件を指しているため。
   */
  private async countDeleteBlockers(client: Queryable, id: number) {
    const r = await client.query(
      `SELECT
         (SELECT count(*)::int FROM condition_events WHERE condition_id = $1)                   AS events,
         (SELECT count(*)::int FROM condition_events WHERE out_condition_id = $1)               AS out_refs,
         (SELECT count(*)::int FROM document_conditions WHERE condition_id = $1)                AS documents,
         (SELECT count(*)::int FROM payment_allocations WHERE condition_id = $1)                AS payments,
         (SELECT count(*)::int FROM statements WHERE condition_id = $1)                         AS statements,
         (SELECT count(*)::int FROM statement_lines WHERE condition_id = $1)                    AS statement_lines,
         (SELECT count(*)::int FROM matter_links
           WHERE target_type = 'condition' AND target_ref = $1::text)                           AS matters,
         (SELECT count(*)::int FROM conditions WHERE parent_id = $1)                            AS children,
         (SELECT count(*)::int FROM conditions WHERE superseded_by_id = $1)                     AS older_versions`,
      [id]);
    const row = r.rows[0] as Record<string, number>;
    return [
      { target: "実績", rows: Number(row.events ?? 0) },
      { target: "この条件をアウト条件にした実績", rows: Number(row.out_refs ?? 0) },
      { target: "文書", rows: Number(row.documents ?? 0) },
      { target: "支払の割当", rows: Number(row.payments ?? 0) },
      { target: "計算書", rows: Number(row.statements ?? 0) + Number(row.statement_lines ?? 0) },
      { target: "案件", rows: Number(row.matters ?? 0) },
      { target: "派生した条件", rows: Number(row.children ?? 0) },
      { target: "この版に改訂された旧版", rows: Number(row.older_versions ?? 0) }
    ].filter((entry) => entry.rows > 0);
  }

  /**
   * 適用日からの改訂を予約する（契約の巻き直しで、適用日が先のときの引き継ぎ）。
   *
   * 呼び出し側のトランザクションで動く。いまの版は生きたまま残り、適用日が来たら日次ジョブが切り替える
   * （applyScheduledRevisions）。画面の「改訂を予約」と同じ道（revise）を通るので、範囲・案件の紐づけ・
   * 適用日以降の予定明細は新しい版へ移る。
   * 同じ系列にもう予約があれば作らない（CONFLICT）。呼び出し側が先に除いておく。
   */
  async scheduleRevisionIn(
    client: Queryable, id: number,
    patch: { termStart?: string | null; termEnd?: string | null; agreementId?: number | null },
    effectiveFrom: string, actor: string, why: string
  ): Promise<{ id: number; conditionNo: string | null }> {
    const cur = (await client.query(
      "SELECT id, condition_no, status, series_id FROM conditions WHERE id = $1 FOR UPDATE", [id])).rows[0] as
      { condition_no: string | null; status: string; series_id: number | null } | undefined;
    if (!cur) throw new DomainError("NOT_FOUND", `条件明細 ${id} が見つかりません`);
    if (cur.status !== "active") {
      throw new DomainError("CONFLICT", `${cur.condition_no ?? `#${id}`} は有効な版ではないので、改訂を予約できません`);
    }
    const pending = (await client.query(
      `SELECT condition_no, effective_from FROM conditions
        WHERE series_id = $1 AND status = 'scheduled' AND id <> $2 ORDER BY effective_from LIMIT 1`,
      [cur.series_id ?? id, id])).rows[0] as { condition_no: string | null; effective_from: unknown } | undefined;
    if (pending) {
      throw new DomainError("CONFLICT",
        `${cur.condition_no ?? `#${id}`} には、すでに ${dateStr(pending.effective_from) ?? "?"} 適用の改訂が予定されています`);
    }
    const entries: Array<{ column: string; value: unknown }> = [];
    if (patch.termStart !== undefined) entries.push({ column: "term_start", value: patch.termStart });
    if (patch.termEnd !== undefined) entries.push({ column: "term_end", value: patch.termEnd });
    if (patch.agreementId !== undefined) entries.push({ column: "agreement_id", value: patch.agreementId });
    const revisedTo = await this.revise(client, id, entries, effectiveFrom, "scheduled");
    await recordAudit(client, {
      actor, action: "condition.schedule_revision", targetType: "condition", targetId: id,
      detail: { patch, revisedTo, effectiveFrom, why }
    });
    const made = (await client.query("SELECT condition_no FROM conditions WHERE id = $1", [revisedTo])).rows[0] as
      { condition_no: string | null } | undefined;
    return { id: revisedTo, conditionNo: made?.condition_no ?? null };
  }

  private async today(client: Queryable): Promise<string> {
    const r = await client.query("SELECT current_date AS d");
    return String(dateStr((r.rows[0] as { d: unknown }).d));
  }

  /** その場で書き換える。実績が無い版と、まだ効いていない予約の版に使う。 */
  /** 種類の変更は、その条件が載っている案件で使える種類の範囲だけ。 */
  private async assertKindAllowed(client: Queryable, id: number, kind: string) {
    const r = await client.query(
      `SELECT m.id, m.matter_no, m.kind FROM matter_links ml
         JOIN matters m ON m.id = ml.matter_id
        WHERE ml.target_type = 'condition' AND ml.target_ref = $1::text`, [String(id)]);
    for (const m of r.rows as Array<{ matter_no: string | null; kind: string }>) {
      const allowed = (CONDITION_KINDS_BY_MATTER as Record<string, Array<{ value: string; label: string }>>)[m.kind] ?? [];
      if (allowed.length && !allowed.some((k) => k.value === kind)) {
        throw new DomainError("VALIDATION",
          `案件 ${m.matter_no ?? ""} では ${kind} の条件は使えません（使えるのは ${allowed.map((k) => k.label).join("・")}）`);
      }
    }
  }

  /** 通貨を変えてよいか。版をまたいで実績（有効）か支払（取消以外）があれば断る。 */
  private async assertCurrencyChangeable(client: Queryable, id: number, seriesId: number | null): Promise<void> {
    const r = await client.query(
      `WITH versions AS (
         SELECT x.id FROM conditions x WHERE COALESCE(x.series_id, x.id) = COALESCE($2::bigint, $1::bigint)
       )
       SELECT (SELECT count(*)::int FROM condition_events e
                WHERE e.condition_id IN (SELECT id FROM versions) AND e.status = 'active') AS events,
              (SELECT count(DISTINCT y.id)::int FROM payment_allocations al
                 JOIN payments y ON y.id = al.payment_id
                WHERE y.status <> 'canceled' AND al.condition_id IN (SELECT id FROM versions)) AS payments`,
      [id, seriesId]);
    const row = (r.rows[0] ?? { events: 0, payments: 0 }) as { events: number; payments: number };
    if (Number(row.events) > 0 || Number(row.payments) > 0) {
      throw new DomainError("CONFLICT",
        `実績 ${row.events} 件・支払 ${row.payments} 件が付いているので通貨は変えられません。` +
        "通貨が違う取引は、この条件を無効化して新しい条件を登録してください");
    }
  }

  /**
   * 委託料の行（初版の利用許諾料で払う行）の算定の基礎を、その行を対象にしている in_lieu の
   * 利用許諾条件へ写す（A-108）。編集画面で直すのは委託料の行だが、条件書の備考・発注書の表・
   * 特約の起点は利用許諾条件も読む。片方だけ変わって食い違わないよう、保存のたびに揃える。
   * 委託料の行が算定の基礎を持っていなければ何もしない。
   */
  private async syncFirstEditionToCovers(client: Queryable, serviceId: number): Promise<void> {
    await client.query(
      `UPDATE conditions AS l
          SET first_edition_price = s.first_edition_price, first_edition_copies = s.first_edition_copies,
              first_edition_rate_ppm = s.first_edition_rate_ppm, royalty_exempt_first_copies = s.royalty_exempt_first_copies,
              confirm_within_days = COALESCE(s.confirm_within_days, l.confirm_within_days),
              price_basis = s.price_basis, updated_at = now()
         FROM conditions AS s
         JOIN condition_fee_covers f ON f.service_condition_id = s.id
        WHERE s.id = $1 AND s.kind = 'service'
          AND s.first_edition_price IS NOT NULL AND s.first_edition_copies IS NOT NULL AND s.first_edition_rate_ppm IS NOT NULL
          AND l.id = f.license_condition_id AND l.license_fee_basis = 'in_lieu'
          AND (l.first_edition_price IS DISTINCT FROM s.first_edition_price
               OR l.first_edition_copies IS DISTINCT FROM s.first_edition_copies
               OR l.first_edition_rate_ppm IS DISTINCT FROM s.first_edition_rate_ppm
               OR l.royalty_exempt_first_copies IS DISTINCT FROM s.royalty_exempt_first_copies
               OR l.price_basis IS DISTINCT FROM s.price_basis)`,
      [serviceId]);
  }

  private async updateInPlace(
    client: Queryable, id: number, entries: Array<{ column: string; value: unknown }>,
    actor: string, extra: Record<string, unknown> = {}
  ): Promise<WriteResult> {
    const all = [...entries, ...Object.entries(extra).map(([column, value]) => ({ column, value }))];
    const sets = all.map((e, i) => `${e.column} = $${i + 2}`).join(", ");
    const updated = await client.query(
      `UPDATE conditions SET ${sets}, updated_at = now() WHERE id = $1 RETURNING id`,
      [id, ...all.map((e) => e.value)]);
    await this.syncFirstEditionToCovers(client, id);
    await recordAudit(client, {
      actor, action: "condition.update", targetType: "condition", targetId: id,
      detail: { patch: Object.fromEntries(all.map((e) => [e.column, e.value])), mode: "in_place" }
    });
    return {
      changed: [{ target: "conditions", rows: updated.rowCount ?? 0 }],
      resolvesThrough: await this.countReferences(client, id)
    };
  }

  private async revise(
    client: Queryable, id: number, entries: Array<{ column: string; value: unknown }>,
    effectiveFrom: string | null, status: "active" | "scheduled"
  ) {
    const overrides = new Map(entries.map((e) => [e.column, e.value]));
    // 条件番号は一意なので改訂版には採り直す。基底番号に -R2, -R3 と重ねて系列を辿れるようにする。
    overrides.set("condition_no", await this.nextRevisionNo(client, id));
    // null は「今日から」。パラメータではなく SQL の current_date を置く。
    const RAW_TODAY = Symbol("current_date");
    overrides.set("effective_from", effectiveFrom ?? (RAW_TODAY as unknown as string));
    const params: unknown[] = [id];
    const selected = COPY_COLUMNS.map((column) => {
      if (!overrides.has(column)) return `c.${column}`;
      const value = overrides.get(column);
      if (typeof value === "symbol") return "current_date";
      params.push(value);
      return `$${params.length}`;
    });
    params.push(status);
    const inserted = await client.query(
      `INSERT INTO conditions (${COPY_COLUMNS.join(", ")}, status)
       SELECT ${selected.join(", ")}, $${params.length} FROM conditions c WHERE c.id = $1
       RETURNING id`,
      params
    );
    const newId = Number((inserted.rows[0] as { id: number }).id);
    if (status === "active") {
      await client.query(
        "UPDATE conditions SET status = 'superseded', superseded_by_id = $2, updated_at = now() WHERE id = $1",
        [id, newId]
      );
    }
    // 範囲も引き継ぐ
    await client.query(
      `INSERT INTO condition_scopes (condition_id, scope_type, label, code, sort_order)
       SELECT $2, scope_type, label, code, sort_order FROM condition_scopes WHERE condition_id = $1
       ON CONFLICT DO NOTHING`,
      [id, newId]
    );
    // 共著の取り分も引き継ぐ。引き継がないと、新しい版の計算書・支払が相手先 1 件の全額になる。
    // 許諾者経由（221）の印も一緒に（列が無い DB では取り分だけ）。
    const via = await hasViaColumn(client);
    await client.query(
      `INSERT INTO condition_shares (condition_id, party_id, share_ppm, sort_order, note${via ? ", via_counterparty" : ""})
       SELECT $2, party_id, share_ppm, sort_order, note${via ? ", via_counterparty" : ""} FROM condition_shares WHERE condition_id = $1
       ON CONFLICT (condition_id, party_id) DO NOTHING`,
      [id, newId]
    );
    // 案件の紐づけは新しい版へ移す。旧版に付いたままだと、案件から見える条件が
    // 古い版のまま止まり、案件の工程（実績・支払の数）も旧版だけを数えていた。
    await client.query(
      `INSERT INTO matter_links (matter_id, target_type, target_ref, relation, snapshot)
       SELECT matter_id, target_type, $2::text, relation, snapshot
         FROM matter_links WHERE target_type = 'condition' AND target_ref = $1::text
       ON CONFLICT (matter_id, target_type, target_ref) DO NOTHING`,
      [String(id), String(newId)]);
    await client.query(
      "DELETE FROM matter_links WHERE target_type = 'condition' AND target_ref = $1::text",
      [String(id)]);
    await this.carrySchedules(client, id, newId, effectiveFrom);
    return newId;
  }

  /** 改訂版の条件番号。CL-2026-00042 → CL-2026-00042-R2 → -R3。 */
  /**
   * 適用日以降の予定明細を新版へ移す。
   *
   * 移すのであって写さない。両方の版に同じ月の行が残ると、予定の合計が
   * 二重になる。実績が付いた行は動かさない（実績はそれが起きた版のもの）。
   * 金額は予定のまま持っていく。改訂で単価が変わっていれば、新版の明細を
   * 開いて直す（勝手に書き換えると、いくらの予定だったのかが消える）。
   */
  private async carrySchedules(
    client: Queryable, fromId: number, toId: number, effectiveFrom: string | null
  ) {
    const moved = await client.query(
      `UPDATE condition_schedules s
          SET condition_id = $2
        WHERE s.condition_id = $1
          AND ($3::date IS NULL OR s.due_on IS NULL OR s.due_on >= $3::date)
          AND NOT EXISTS (SELECT 1 FROM condition_events e
                           WHERE e.schedule_id = s.id AND e.status = 'active')
        RETURNING s.id`,
      [fromId, toId, effectiveFrom]);
    // 番号は版ごとに 1 から振り直す。第7回から始まる明細は読みにくい。
    const rows = (moved.rows as Array<{ id: number }>).map((r) => Number(r.id));
    if (!rows.length) return 0;
    await client.query(
      `UPDATE condition_schedules t SET seq = r.rn
         FROM (SELECT id, row_number() OVER (ORDER BY due_on NULLS LAST, seq, id) AS rn
                 FROM condition_schedules WHERE condition_id = $1) r
        WHERE t.id = r.id AND t.seq IS DISTINCT FROM r.rn`, [toId]);
    return rows.length;
  }

  private async nextRevisionNo(client: Queryable, id: number): Promise<string | null> {
    const r = await client.query(
      `SELECT split_part(condition_no, '-R', 1) AS base FROM conditions WHERE id = $1`, [id]);
    const base = (r.rows[0] as { base: string | null } | undefined)?.base ?? null;
    if (!base) return null;                       // 番号が無い条件はそのまま番号なしで作る
    // 使われている版番号のいちばん大きいものの次。数（count+1）で決めると、
    // 途中の版を削除した系列（R2 を消して R3 が残る）で番号がぶつかり、
    // 一意制約で落ちて「サーバ内部でエラー」になっていた。
    const used = await client.query(
      `SELECT condition_no FROM conditions
        WHERE condition_no = $1 OR condition_no LIKE $1 || '-R%'`, [base]);
    let max = 1;
    for (const row of used.rows as Array<{ condition_no: string }>) {
      const m = /-R(\d+)$/.exec(String(row.condition_no ?? ""));
      if (m) max = Math.max(max, Number(m[1]));
    }
    return `${base}-R${max + 1}`;
  }

  /** 書き換えないが参照で追随するものを数える。UI に「反映先」として出す。 */
  private async countReferences(client: Queryable, id: number) {
    const r = await client.query(
      `SELECT
         (SELECT count(*)::int FROM document_conditions WHERE condition_id = $1)                AS documents,
         (SELECT count(*)::int FROM payment_allocations WHERE condition_id = $1)                AS payments,
         (SELECT count(*)::int FROM matter_links
           WHERE target_type = 'condition' AND target_ref = $1::text)                           AS matters,
         (SELECT count(*)::int FROM conditions WHERE parent_id = $1)                            AS children`,
      [id]
    );
    const row = r.rows[0] as Record<string, number>;
    return [
      { target: "この条件を出力した文書", rows: Number(row.documents ?? 0) },
      { target: "この条件に割り当てた支払", rows: Number(row.payments ?? 0) },
      { target: "この条件を参照する案件", rows: Number(row.matters ?? 0) },
      { target: "この条件から派生した条件", rows: Number(row.children ?? 0) }
    ].filter((entry) => entry.rows > 0);
  }
}

/**
 * 受注者帰属の利用許諾の計算方法（2026-12-05）：一括＝定額だけ、ロイヤリティ＝料率だけ、一括＋ロイヤリティ＝両方
 * （別建て。両方払う）、業務委託料に含む（included）。両方あるときは計算方式を料率にし、一括の額は定額の列に持つ
 * （料率の計算は定額を読まない）。値を確かめ、条件の備考に書く「許諾料の扱い」の文も返す。
 */
export function licenseFeeOf(license: { mode: string; ratePct?: number | null; flatAmount?: number | null }):
  { ratePct: number | null; flat: number | null; feeNote: string } {
  const separate = license.mode === "separate";
  const ratePct = separate ? license.ratePct ?? null : null;
  const flat = separate ? license.flatAmount ?? null : null;
  if (separate && ratePct == null && flat == null) {
    throw new DomainError("VALIDATION", "許諾料を別途にするなら、一括の額か料率（または両方）を入れてください");
  }
  if (separate && ratePct != null && !(ratePct > 0 && ratePct <= 100)) {
    throw new DomainError("VALIDATION", "ロイヤリティの料率は 0 より大きく 100 以下にしてください");
  }
  if (separate && flat != null && !(flat > 0)) {
    throw new DomainError("VALIDATION", "一括の許諾料は 0 より大きくしてください");
  }
  const feeNote = separate
    ? (ratePct != null && flat != null
      ? `一括＋ロイヤリティ（一括 金${flat.toLocaleString("ja-JP")}円とは別に、料率 ${ratePct}% のロイヤリティを支払う）`
      : flat != null ? `一括（金${flat.toLocaleString("ja-JP")}円）` : `ロイヤリティ（料率 ${ratePct}%）`)
    : license.mode === "included" ? "業務委託料に含む（実質無償）" : "無償";
  return { ratePct, flat, feeNote };
}

/**
 * 出版（紙・電子）の一括は、出版の一括払いの形（244）でも持つ：出版の台帳に「一括 1回目」が出て、
 * 条件書の料率の欄が「10%＋一括 …円」になる。表が無い DB（244 前）では定額の列だけ。
 */
async function attachPubLump(client: Queryable, conditionId: number, input: ConditionInput, actor: string): Promise<void> {
  if (input.flatAmount == null || input.licenseFeeBasis !== "separate"
      || (input.usageType !== "pub_print" && input.usageType !== "pub_digital")) return;
  if (!await hasPubLumpTables(client)) return;
  const mode = input.ratePpm != null ? "lump_separate" : "lump";
  await client.query("UPDATE conditions SET pub_fee_mode = $2 WHERE id = $1", [conditionId, mode]);
  await client.query(
    `INSERT INTO pub_lump_installments (condition_id, seq, amount, pay_rule, pay_on, created_by)
     VALUES ($1, 1, $2, 'after_release', NULL, $3)`, [conditionId, input.flatAmount, actor]);
}

/** 出版の一括払いの列と表（infra/v3/244）があるか。トランザクションを壊さないよう、カタログで確かめる。 */
async function hasPubLumpTables(client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }): Promise<boolean> {
  const r = await client.query(
    `SELECT to_regclass('pub_lump_installments') IS NOT NULL AS t,
            EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_schema = current_schema() AND table_name = 'conditions' AND column_name = 'pub_fee_mode') AS c`, []);
  const row = r.rows[0] as { t?: boolean; c?: boolean } | undefined;
  return Boolean(row?.t && row?.c);
}
