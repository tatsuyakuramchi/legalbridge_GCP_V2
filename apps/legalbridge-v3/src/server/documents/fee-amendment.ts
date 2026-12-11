import type { TemplateVariable } from "./binding.js";
import type { Warning } from "./preflight.js";
import { taxRatePercentFor } from "./legacy-totals.js";
import { DEFAULT_TAX_ROUNDING, taxWithRounding } from "../core/rounding.js";
import { str, type Queryable } from "../core/db.js";
import { DomainError, translate } from "../core/errors.js";
import type { DraftMaker } from "./sublicense-notice.js";

/**
 * 変更合意書（報酬額の変更）。検収・支払が済んだ条件の報酬を、後から増やす／減らすときの書面。
 *
 *   上段 … 変更合意書（原契約・変更の内容・合意事項・甲乙の署名欄）
 *   下段 … 増額なら 支払通知書（兼 仕入明細書）、減額なら 請求書（既に払った報酬の返還の請求）
 *
 * 減額は返還だけで、ほかの支払と相殺しない（取適法。下請代金の減額を相殺で済ませると
 * 支払うべき代金を払っていないのと同じに見える）。返還は入金待ちとして別に追う。
 * 文書番号は原契約（発注書）の番号に枝番 -A1, -A2 … を付ける（issue-service の採番）。
 * 決定すると、条件の金額を「変更後」に直し、差額の調整を実績に立て、増額は支払、減額は返還の入金待ちを起こす。
 *
 * 明細（どの条件をいくらからいくらへ）は下書きの手入力 _amend に持つ。下書きを作るときに
 * 変更前の額・原契約・検収と支払を控えておく（決定までに条件が動いても、合意した変更前は変わらない）。
 * 本文は infra/v3/templates/fee_amendment.html（登録は infra/v3/264）。項目はコードが持つ。
 */
export const FEE_AMENDMENT_KEY = "fee_amendment";
export const isFeeAmendmentTemplate = (templateKey: string): boolean => templateKey === FEE_AMENDMENT_KEY;

/** 原契約に番号が無いとき（発注書の無い条件）に使う採番の頭。 */
export const FEE_AMENDMENT_PREFIX = "AMD";

export const FEE_AMENDMENT_VARIABLES: TemplateVariable[] = [
  { name: "効力発生日", label: "効力発生日", type: "date", group: "I. 基本情報", noGuess: true,
    helpText: "空なら発行日" },
  { name: "支払期日", label: "支払予定日（増額）／お支払期限（減額）", type: "date", group: "I. 基本情報", noGuess: true,
    helpText: "増額は当社が払う日、減額は相手が返還する期限" },
  { name: "特記事項", label: "合意事項に足す一文", type: "textarea", group: "I. 基本情報", noGuess: true,
    helpText: "空なら足しません" }
];

export interface AmendLine {
  conditionId: number;
  name: string;
  beforeMinor: number;
  afterMinor: number;
  reason: string;
  /** 条件の税区分（taxable / reduced / exempt …）。 */
  taxCategory?: string | null;
  /** 計算方式。fixed（定額）か unit_rate（単価×数量。「仕様が決まっている」台帳の品目に多い）。 */
  pricingModel?: "fixed" | "unit_rate";
  /** 単価×数量の条件：変更前・変更後の単価（円）と数量。合計（beforeMinor / afterMinor）はこの積。 */
  beforeUnitMinor?: number | null;
  beforeQuantity?: number | null;
  afterUnitMinor?: number | null;
  afterQuantity?: number | null;
  /** 定額の条件で、単価・数量の控え（flat_amount と別に持っている）を変更後に合わせ直すか。 */
  keepsFlat?: boolean;
  /**
   * 回ごとの変更（月額などの定期払い・レベニューシェア）：支払済みの 1 回の実績。条件の月額・料率は変えず、
   * その回の報酬だけを増減する（以後の回は変わらない。以後を変えるのは支払前の変更の書面）。
   */
  eventId?: number | null;
  /** その回の名前（実績の期間。「2026年11月分」）。調整の実績の期間にも写す。 */
  roundLabel?: string | null;
  /** 回ごとの変更の元の計算方式（subscription / revenue_rate）。 */
  roundModel?: "subscription" | "revenue_rate" | null;
}

/** 下書きの _amend。 */
export interface AmendInput {
  lines: AmendLine[];
  /** 原契約（発注書）の番号（枝番なし）。採番の土台。 */
  baseNo?: string | null;
  origin?: { poNo?: string | null; poDate?: string | null; masterTitle?: string | null; masterNo?: string | null } | null;
  settled?: { inspectionNo?: string | null; inspectedOn?: string | null; paidMinor?: number | null; paidOn?: string | null } | null;
}

type Data = Record<string, any>;
const text = (v: unknown): string => (v == null ? "" : String(v).trim());
const yen = (n: number): string => Math.round(n).toLocaleString("ja-JP");
const signed = (n: number): string => (n > 0 ? `＋${yen(n)}` : n < 0 ? `−${yen(-n)}` : "0");
const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const jpDate = (iso: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${Number(m[1])}年${Number(m[2])}月${Number(m[3])}日` : iso;
};

const numOrNull = (v: unknown): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const qtyStr = (n: number | null | undefined): string => (n == null ? "" : Number(n).toLocaleString("ja-JP", { maximumFractionDigits: 4 }));

/** 単価×数量の行の内訳（紙の品目の下に出す）。「30,000円 × 12 → 32,000円 × 12」。 */
export function unitDetail(l: AmendLine): string {
  if (l.pricingModel !== "unit_rate") return "";
  return `単価×数量　${yen(l.beforeUnitMinor ?? 0)}円 × ${qtyStr(l.beforeQuantity ?? 1)} → ${yen(l.afterUnitMinor ?? 0)}円 × ${qtyStr(l.afterQuantity ?? 1)}`;
}

/** 回ごとの変更の内訳（紙の品目の下に出す）。 */
export function roundDetail(l: AmendLine): string {
  if (!l.eventId) return "";
  const what = l.roundModel === "revenue_rate" ? "レベニューシェア" : "定期払い";
  return `${what}のうち${l.roundLabel ? `「${l.roundLabel}」` : "この回"}の分だけの変更（以後の回の${l.roundModel === "revenue_rate" ? "料率" : "金額"}は変わりません）`;
}

/** 単価×数量の合計（円未満は四捨五入）。 */
export const unitTotal = (unit: number | null | undefined, qty: number | null | undefined): number =>
  Math.round(Number(unit ?? 0) * Number(qty ?? 1));

/** 手入力から _amend を読む（壊れていても落ちない）。 */
export function amendOf(manual: Data | null | undefined): AmendInput {
  const raw = (manual?._amend ?? {}) as Data;
  const lines = Array.isArray(raw.lines) ? raw.lines : [];
  return {
    lines: lines.map((l: Data) => ({
      conditionId: Number(l.conditionId),
      name: text(l.name),
      beforeMinor: Math.round(Number(l.beforeMinor) || 0),
      afterMinor: Math.round(Number(l.afterMinor) || 0),
      reason: text(l.reason),
      taxCategory: l.taxCategory == null ? null : String(l.taxCategory),
      pricingModel: l.pricingModel === "unit_rate" ? "unit_rate" as const : "fixed" as const,
      beforeUnitMinor: numOrNull(l.beforeUnitMinor), beforeQuantity: numOrNull(l.beforeQuantity),
      afterUnitMinor: numOrNull(l.afterUnitMinor), afterQuantity: numOrNull(l.afterQuantity),
      keepsFlat: l.keepsFlat === true,
      eventId: numOrNull(l.eventId),
      roundLabel: l.roundLabel == null ? null : text(l.roundLabel) || null,
      roundModel: l.roundModel === "subscription" || l.roundModel === "revenue_rate" ? l.roundModel : null
    })).filter((l: AmendLine) => Number.isInteger(l.conditionId) && l.conditionId > 0),
    baseNo: text(raw.baseNo) || null,
    origin: raw.origin ?? null,
    settled: raw.settled ?? null
  };
}

export interface AmendSummary {
  direction: "increase" | "decrease" | "none" | "mixed";
  diffMinor: number;
  taxMinor: number;
  totalMinor: number;
  taxRate: number;
}

/** 差額・消費税・合計。税は差額にかける（端数は既定の丸め）。 */
export function amendSummary(amend: AmendInput): AmendSummary {
  const diffs = amend.lines.map((l) => l.afterMinor - l.beforeMinor);
  const up = diffs.some((d) => d > 0);
  const down = diffs.some((d) => d < 0);
  const direction = up && down ? "mixed" : up ? "increase" : down ? "decrease" : "none";
  const diffMinor = diffs.reduce((s, d) => s + d, 0);
  // 税区分ごとに丸める（検収書と同じ扱い）。
  const byCategory = new Map<string, number>();
  for (const l of amend.lines) {
    const key = l.taxCategory ?? "taxable";
    byCategory.set(key, (byCategory.get(key) ?? 0) + Math.abs(l.afterMinor - l.beforeMinor));
  }
  let tax = 0;
  for (const [category, minor] of byCategory) tax += taxWithRounding(minor, taxRatePercentFor(category), DEFAULT_TAX_ROUNDING);
  const taxRate = amend.lines.length ? Math.max(...amend.lines.map((l) => taxRatePercentFor(l.taxCategory ?? "taxable"))) : 10;
  const abs = Math.abs(diffMinor);
  return { direction, diffMinor, taxMinor: tax, totalMinor: abs + tax, taxRate };
}

/** 本文に渡す値。 */
export function feeAmendmentPatch(context: Data, manual: Data = {}): Data {
  const amend = amendOf(manual);
  const sum = amendSummary(amend);
  const isIncrease = sum.direction !== "decrease";
  const party = context.condition?.counterparty ?? {};
  const company = context.company ?? {};
  const individual = text(party.kind) === "individual";
  const repLine = [text(party.representativeTitle), text(party.representativeName)].filter(Boolean).join("　");
  const companyRep = text(company.rep ?? company.representative);
  const origin = amend.origin ?? {};
  const originParts: string[] = [];
  if (origin.poNo) {
    originParts.push(`${origin.poDate ? `${jpDate(text(origin.poDate))}付 ` : ""}発注書 <b class="mono">${esc(text(origin.poNo))}</b>`);
  }
  const masterTitle = text(origin.masterTitle) || text(context.masterAgreement?.title);
  const masterNo = text(origin.masterNo) || text(context.masterAgreement?.no);
  if (masterTitle || masterNo) {
    const master = `${esc(masterTitle || "基本契約")}${masterNo ? ` ${esc(masterNo)}` : ""}`;
    originParts.push(origin.poNo ? `（${master} に基づく個別契約）` : master);
  }
  const settled = amend.settled ?? {};
  const settledParts: string[] = [];
  if (settled.inspectedOn || settled.inspectionNo) {
    settledParts.push(`検収 ${settled.inspectedOn ? jpDate(text(settled.inspectedOn)) : ""}${settled.inspectionNo ? `（${text(settled.inspectionNo)}）` : ""}`.trim());
  }
  if (settled.paidMinor) {
    settledParts.push(`支払済 ${yen(Number(settled.paidMinor))}円（税込${settled.paidOn ? `・${jpDate(text(settled.paidOn))}` : ""}）`);
  }
  const lines = amend.lines.map((l, i) => ({
    no: i + 1, name: l.name, reason: l.reason, detail: unitDetail(l) || roundDetail(l),
    beforeStr: yen(l.beforeMinor), afterStr: yen(l.afterMinor), diffStr: signed(l.afterMinor - l.beforeMinor)
  }));
  const range = lines.length > 1 ? `No.1〜${lines.length}` : "No.1";
  const docNo = text(context.document?.number);
  const effectiveOn = text(manual["効力発生日"]) || text(context.document?.issuedOn);
  const bank = isIncrease ? bankLine(context.bank) : text(company.bankInfo);
  return {
    faIsIncrease: isIncrease,
    faTerm1: amend.lines.length && amend.lines.every((l) => l.eventId)
      ? "原契約に定める上記の回の報酬額を、上記「変更後」の額に変更する。以後の回の報酬（金額・料率）は変更しない。"
      : amend.lines.some((l) => l.eventId)
      ? "原契約に定める上記業務の報酬額（回の記載があるものは、その回の報酬額に限る）を、上記「変更後」の額に変更する。"
      : "原契約に定める上記業務の報酬額を、上記「変更後」の額に変更する。",
    faKen: isIncrease ? "兼 支払通知書" : "兼 請求書",
    faHeadNote: isIncrease ? "報酬額の変更（追加報酬）" : "報酬額の変更（減額）",
    faLowerTitle: isIncrease ? "支払通知書" : "請求書",
    faLowerNote: isIncrease ? "追加報酬のお支払い" : "報酬の返還のご請求",
    faLowerItem: `${isIncrease ? "追加報酬" : "報酬の減額分"}（上記「変更の内容」${range} のとおり${docNo ? `・${docNo}` : ""}）`,
    faAmountLabel: isIncrease ? "お支払い額（税込・源泉徴収税計算前）" : "ご請求額（税込）",
    faTotalLabel: isIncrease ? "源泉徴収税計算前お支払い額" : "ご請求額",
    faDueLabel: isIncrease ? "支払予定日" : "お支払期限",
    faMethod: isIncrease ? "銀行振込（振込手数料は当社負担）" : "銀行振込（振込手数料はご負担ください）",
    faBank: bank,
    faDueOn: text(manual["支払期日"]),
    faEffectiveOn: effectiveOn,
    faNote: text(manual["特記事項"]),
    faDiffClass: isIncrease ? "plus" : "minus",
    faUnit: "円",
    faLines: lines,
    faOriginHtml: originParts.join("") || "—",
    faSettledText: settledParts.join("／"),
    faDiffAbsStr: yen(Math.abs(sum.diffMinor)),
    faTaxStr: yen(sum.taxMinor),
    faTotalStr: `${yen(sum.totalMinor)}円`,
    faTaxRateLabel: `${sum.taxRate}%`,
    faHonorific: individual ? "様" : "御中",
    faPartyAName: text(company.name),
    faPartyAAddress: text(company.address),
    faPartyARep: companyRep,
    faPartyARows: companyRep ? 3 : 2,
    faPartyBName: text(party.name),
    faPartyBAddress: text(party.address),
    faPartyBAddressLabel: individual ? "住所" : "所在地",
    faPartyBNameLabel: individual ? "氏名" : "名称",
    // 個人は代表者の行を出さない（氏名＝本人）。
    faPartyBRep: individual ? "" : repLine,
    faPartyBRows: !individual && repLine ? 3 : 2
  };
}

function bankLine(bank: Data | null | undefined): string {
  if (!bank) return "";
  const type = bank.accountType === "checking" ? "当座" : bank.accountType === "savings" || bank.accountType === "ordinary" || !bank.accountType ? "普通" : String(bank.accountType);
  return [bank.bankName, bank.branchName, [type, bank.accountNumber].filter(Boolean).join(" "), bank.holderKana]
    .filter((v) => v != null && String(v).trim() !== "").join(" ");
}

/** 決定を止める誤り（決定の前に確かめる）。 */
export function feeAmendmentErrors(manual: Data = {}): string[] {
  const amend = amendOf(manual);
  const sum = amendSummary(amend);
  const out: string[] = [];
  if (!amend.lines.length) out.push("変更する条件がありません");
  if (sum.direction === "none") out.push("変更前と変更後が同じです。変更後の金額を入れてください");
  if (sum.direction === "mixed") out.push("増額と減額が混じっています。相殺しないため、増額と減額は別々の変更合意書にしてください");
  if (amend.lines.some((l) => l.afterMinor < 0)) out.push("変更後の金額が負になっています");
  if (amend.lines.some((l) => !l.reason)) out.push("理由が空の行があります");
  return out;
}

/** 決定の前に見せる。 */
export function feeAmendmentWarnings(context: Data, manual: Data = {}): Warning[] {
  const out = feeAmendmentErrors(manual);
  const v = feeAmendmentPatch(context, manual);
  if (!v.faDueOn) out.push(`${v.faDueLabel}が空です`);
  if (!v.faBank) out.push(v.faIsIncrease ? "相手先の振込先が登録されていません" : "自社の振込先（アプリ設定の会社情報）が空です");
  if (!v.faPartyBAddress) out.push("相手先の住所が空です（署名欄に出ます）");
  return out.map((message) => ({ kind: "other" as const, message }));
}

// ---------------------------------------------------------------------------
// 下書き・採番・決定のあと（DB を触る部分）
// ---------------------------------------------------------------------------

const SERIES = (param: string) =>
  `(SELECT x.id FROM conditions x
     WHERE x.id = ${param}
        OR x.series_id = (SELECT COALESCE(y.series_id, y.id) FROM conditions y WHERE y.id = ${param}))`;

const LIVE_DOC = "NOT IN ('draft', 'void', 'superseded')";
const INSPECTION_TEMPLATES = "('inspection_certificate', 'intl_inspection_certificate', 'service_completion_notice', 'acceptance_certificate', 'delivery_note')";

/** 発注書の番号から枝番（-v2・-R2）を外す。変更合意書の番号の土台。 */
export function amendmentBaseNo(poNo: string | null | undefined): string | null {
  const s = text(poNo);
  return s ? s.replace(/-(?:v|R)\d+$/, "") : null;
}

/** 土台の番号と、すでにある変更合意書の番号から、次の番号（-A1, -A2 …）。 */
export function nextAmendmentNo(baseNo: string, existing: Array<string | null | undefined>): string {
  const re = new RegExp(`^${baseNo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-A(\\d+)(?:-R\\d+)?$`);
  const used = existing.map((no) => re.exec(text(no))).filter((m): m is RegExpExecArray => !!m).map((m) => Number(m[1]));
  return `${baseNo}-A${(used.length ? Math.max(...used) : 0) + 1}`;
}

/** 採番（issue-service から）。土台が無ければ null（呼び手が AMD の連番を振る）。 */
export async function feeAmendmentNumber(q: Queryable, manual: Data | null | undefined): Promise<string | null> {
  const base = amendOf(manual ?? {}).baseNo;
  if (!base) return null;
  const r = await q.query("SELECT document_no FROM documents WHERE document_no LIKE $1", [`${base}-A%`]);
  return nextAmendmentNo(base, (r.rows as Array<{ document_no: string | null }>).map((x) => x.document_no));
}

/** 系列のいま有効な版。 */
async function currentVersion(q: Queryable, conditionId: number): Promise<Data | undefined> {
  return (await q.query(
    `SELECT c.id, c.name, c.status, c.direction, c.pricing_model, c.flat_amount, c.unit_amount, c.quantity, c.currency, c.tax_category,
            c.counterparty_id, c.order_no
       FROM conditions c
      WHERE c.id IN ${SERIES("$1")} AND c.status IN ('active', 'draft')
      ORDER BY (c.status = 'active') DESC, c.id DESC LIMIT 1`, [conditionId])).rows[0] as Data | undefined;
}

export interface AmendLineInput {
  conditionId: number; afterMinor: number; reason: string;
  /** 単価×数量の条件は、変更後の単価と数量で渡す（合計はその積）。 */
  afterUnitMinor?: number | null; afterQuantity?: number | null;
  /** 定期払い・レベニューシェアの条件は、支払済みの回（実績）を選ぶ。その回だけを変える。 */
  eventId?: number | null;
}

const ROUND_MODELS = ["subscription", "revenue_rate"];
const isRoundModel = (c: Data): boolean => ROUND_MODELS.includes(String(c.pricing_model));

/**
 * 回のいまの額：選んだ実績と、同じ系列・同じ期間の生きている調整（前の変更合意書）の合計。
 * 期間の無い実績はその実績の額だけ。
 */
async function roundOf(q: Queryable, conditionId: number, eventId: number): Promise<{ total: number; label: string | null; occurredOn: string | null; eventType: string; eventId: number } | null> {
  const ev = (await q.query(
    `SELECT e.id, e.event_type, e.period, e.amount, e.status, to_char(e.occurred_on, 'YYYY-MM-DD') AS occurred_on
       FROM condition_events e
      WHERE e.id = $2 AND e.condition_id IN ${SERIES("$1")}`, [conditionId, eventId])).rows[0] as Data | undefined;
  if (!ev || ev.status !== "active") return null;
  // 前の変更合意書の調整の行を選んだときは、元の回（同じ期間の調整でない実績）に戻す。
  if (String(ev.event_type) === "adjustment") {
    const base = (await q.query(
      `SELECT e.id, e.period, to_char(e.occurred_on, 'YYYY-MM-DD') AS occurred_on
         FROM condition_events e
        WHERE e.condition_id IN ${SERIES("$1")} AND e.status = 'active' AND e.event_type <> 'adjustment'
          AND (e.period = $2 OR e.period IS NULL)
        ORDER BY e.id`, [conditionId, str(ev.period) ?? ""])).rows as Data[];
    const hit = base.find((b) => (str(b.period) ?? (str(b.occurred_on) ? `${jpDate(String(b.occurred_on))}の回` : null)) === str(ev.period));
    return hit ? roundOf(q, conditionId, Number(hit.id)) : null;
  }
  // 期間の無い実績（売上の報告など）は「2026年12月10日の回」。調整の実績にも同じ名前を写すので、次の変更で足し合わせられる。
  const label = str(ev.period) ?? (str(ev.occurred_on) ? `${jpDate(String(ev.occurred_on))}の回` : null);
  if (!label) return { total: Math.round(Number(ev.amount ?? 0)), label, occurredOn: str(ev.occurred_on) ?? null, eventType: String(ev.event_type), eventId: Number(ev.id) };
  const sum = (await q.query(
    `SELECT COALESCE(sum(e.amount), 0) AS total
       FROM condition_events e
      WHERE e.condition_id IN ${SERIES("$1")} AND e.status = 'active'
        AND (e.id = $2 OR (e.event_type = 'adjustment' AND e.period = $3))`, [conditionId, eventId, label])).rows[0] as Data | undefined;
  return { total: Math.round(Number(sum?.total ?? 0)), label, occurredOn: str(ev.occurred_on) ?? null, eventType: String(ev.event_type), eventId: Number(ev.id) };
}

/** いまの条件の金額（定額は flat_amount、単価×数量は単価×数量）。 */
export function currentTotal(c: Data): number {
  return String(c.pricing_model) === "unit_rate"
    ? unitTotal(Number(c.unit_amount ?? 0), c.quantity == null ? 1 : Number(c.quantity))
    : Math.round(Number(c.flat_amount ?? 0));
}

/** 入力の行を、条件の計算方式に合わせて組む（単価×数量は合計を積で出す）。 */
function lineFor(c: Data, l: AmendLineInput): AmendLine {
  const unitRate = String(c.pricing_model) === "unit_rate";
  const beforeUnit = unitRate ? Math.round(Number(c.unit_amount ?? 0)) : null;
  const beforeQty = unitRate ? (c.quantity == null ? 1 : Number(c.quantity)) : null;
  const afterUnit = unitRate ? Math.round(Number(l.afterUnitMinor ?? beforeUnit ?? 0)) : null;
  const afterQty = unitRate ? Number(l.afterQuantity ?? beforeQty ?? 1) : null;
  return {
    conditionId: Number(c.id), name: String(c.name ?? ""), beforeMinor: currentTotal(c),
    afterMinor: unitRate ? unitTotal(afterUnit, afterQty) : Math.round(Number(l.afterMinor)),
    reason: text(l.reason), taxCategory: str(c.tax_category),
    pricingModel: unitRate ? "unit_rate" : "fixed",
    ...(unitRate ? { beforeUnitMinor: beforeUnit, beforeQuantity: beforeQty, afterUnitMinor: afterUnit, afterQuantity: afterQty,
                     keepsFlat: c.flat_amount !== null && c.flat_amount !== undefined } : {})
  };
}
export interface AmendDraftInput {
  lines: AmendLineInput[];
  effectiveOn?: string | null;
  dueOn?: string | null;
  note?: string | null;
}

/** 条件を確かめて、明細（変更前を控えたもの）と原契約・検収と支払を組む。 */
async function buildAmend(q: Queryable, input: AmendDraftInput): Promise<{ amend: AmendInput; conditionIds: number[] }> {
  if (!input.lines.length) throw new DomainError("VALIDATION", "変更する条件を選んでください");
  const lines: AmendLine[] = [];
  const ids: number[] = [];
  let partyId: number | null = null;
  for (const l of input.lines) {
    const c = await currentVersion(q, l.conditionId);
    if (!c) throw new DomainError("NOT_FOUND", `条件 ${l.conditionId} の有効な版が見つかりません`);
    if (String(c.direction) !== "in") throw new DomainError("VALIDATION", `「${c.name}」は当社が払う条件ではありません`);
    const round = isRoundModel(c);
    if (String(c.pricing_model) !== "fixed" && String(c.pricing_model) !== "unit_rate" && !round) {
      throw new DomainError("VALIDATION", `「${c.name}」は変更合意書で扱えない計算方式です（定額・単価×数量・定期払い・レベニューシェアを扱えます）`);
    }
    if (round && !l.eventId) {
      throw new DomainError("VALIDATION", `「${c.name}」は${String(c.pricing_model) === "revenue_rate" ? "レベニューシェア" : "定期払い"}の条件です。変える回（支払済みの実績）を選んでください`);
    }
    if (String(c.currency ?? "JPY") !== "JPY") throw new DomainError("VALIDATION", `「${c.name}」は円建てではありません`);
    const party = Number(c.counterparty_id);
    if (partyId !== null && partyId !== party) throw new DomainError("VALIDATION", "相手先の違う条件は 1 枚にできません");
    partyId = party;
    if (round) {
      const r = await roundOf(q, Number(c.id), Number(l.eventId));
      if (!r) throw new DomainError("NOT_FOUND", `「${c.name}」の選んだ回（実績 ${l.eventId}）が見つかりません（取り消した実績は選べません）`);
      if (lines.some((x) => x.conditionId === Number(c.id) && x.eventId === r.eventId)) continue;
      if (!ids.includes(Number(c.id))) ids.push(Number(c.id));
      const label = r.label;
      // 紙の品目名：条件名（回）。回の名前が条件名で始まっていれば（「保守 2026-11」）条件名を外す。
      const cname = String(c.name ?? "");
      const shown = label && cname && label.startsWith(cname) ? label.slice(cname.length).trim() || label : label;
      lines.push({
        conditionId: Number(c.id), name: `${cname}${shown ? `（${shown}）` : ""}`,
        beforeMinor: r.total, afterMinor: Math.round(Number(l.afterMinor)), reason: text(l.reason), taxCategory: str(c.tax_category),
        pricingModel: "fixed", eventId: r.eventId, roundLabel: label,
        roundModel: String(c.pricing_model) as "subscription" | "revenue_rate"
      });
      continue;
    }
    if (lines.some((x) => x.conditionId === Number(c.id) && !x.eventId)) continue;
    if (!ids.includes(Number(c.id))) ids.push(Number(c.id));
    lines.push(lineFor(c, l));
  }
  // 原契約：系列に繋いだ決定済みの発注書のうち最新。無ければ条件に控えた発注番号。
  const po = (await q.query(
    `SELECT pd.document_no, to_char(pd.issued_at AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD') AS issued_on
       FROM document_conditions dc
       JOIN documents pd ON pd.id = dc.document_id
       JOIN document_template_versions ptv ON ptv.id = pd.template_version_id
       JOIN document_templates pt ON pt.id = ptv.template_id
      WHERE dc.condition_id IN ${SERIES("$1")}
        AND pt.template_key IN ('purchase_order', 'intl_purchase_order') AND pd.status ${LIVE_DOC}
      ORDER BY pd.issued_at DESC NULLS LAST, pd.id DESC LIMIT 1`, [ids[0]])).rows[0] as Data | undefined;
  const first = await currentVersion(q, ids[0]!);
  const poNo = str(po?.document_no) ?? str(first?.order_no);
  // 検収：系列の実績を結んだ決済文書のうち最新。支払：系列に割り当てた支払済みの合計。
  // 回ごとの変更だけの紙は、選んだ回の実績に絞る（ほかの月の検収・支払を載せない）。
  const roundEvents = lines.every((l) => l.eventId) ? lines.map((l) => Number(l.eventId)) : null;
  const insp = (await q.query(
    `SELECT d.document_no, to_char(d.issued_at AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD') AS issued_on
       FROM condition_events e
       JOIN documents d ON d.id = e.document_id
       JOIN document_template_versions tv ON tv.id = d.template_version_id
       JOIN document_templates t ON t.id = tv.template_id
      WHERE e.condition_id IN (SELECT x.id FROM conditions x WHERE x.id = ANY($1::bigint[])
                                  OR x.series_id IN (SELECT COALESCE(y.series_id, y.id) FROM conditions y WHERE y.id = ANY($1::bigint[])))
        AND e.status = 'active' AND d.status ${LIVE_DOC} AND t.template_key IN ${INSPECTION_TEMPLATES}
        AND ($2::bigint[] IS NULL OR e.id = ANY($2::bigint[]))
      ORDER BY d.issued_at DESC NULLS LAST, d.id DESC LIMIT 1`, [ids, roundEvents])).rows[0] as Data | undefined;
  const paid = (await q.query(
    `SELECT COALESCE(sum(p.amount + p.tax_amount), 0) AS total, to_char(max(p.paid_on), 'YYYY-MM-DD') AS paid_on
       FROM payments p
      WHERE p.status = 'paid' AND p.direction = 'out'
        AND p.id IN (SELECT al.payment_id FROM payment_allocations al
                      WHERE al.condition_id IN (SELECT x.id FROM conditions x WHERE x.id = ANY($1::bigint[])
                                  OR x.series_id IN (SELECT COALESCE(y.series_id, y.id) FROM conditions y WHERE y.id = ANY($1::bigint[])))
                        AND ($2::bigint[] IS NULL OR al.event_id = ANY($2::bigint[])))`,
    [ids, roundEvents])).rows[0] as Data | undefined;
  return {
    conditionIds: ids,
    amend: {
      lines,
      baseNo: amendmentBaseNo(poNo),
      origin: { poNo: poNo ?? null, poDate: str(po?.issued_on) ?? null },
      settled: {
        inspectionNo: str(insp?.document_no) ?? null, inspectedOn: str(insp?.issued_on) ?? null,
        paidMinor: Number(paid?.total ?? 0) || null, paidOn: str(paid?.paid_on) ?? null
      }
    }
  };
}

function manualFor(amend: AmendInput, input: AmendDraftInput): Data {
  return {
    _amend: amend,
    効力発生日: text(input.effectiveOn),
    支払期日: text(input.dueOn),
    特記事項: text(input.note)
  };
}

/** 下書きを作る。 */
export async function draftFeeAmendment(
  q: Queryable, maker: DraftMaker, input: AmendDraftInput, actor: string
): Promise<{ id: number; templateKey: string }> {
  let built: Awaited<ReturnType<typeof buildAmend>>;
  try { built = await buildAmend(q, input); } catch (error) { throw translate(error); }
  const errors = feeAmendmentErrors(manualFor(built.amend, input));
  if (errors.length) throw new DomainError("VALIDATION", errors.join("。"));
  const made = await maker.createDraft({ templateKey: FEE_AMENDMENT_KEY, conditionIds: built.conditionIds,
                                         manualInputs: manualFor(built.amend, input) }, actor);
  return { id: made.id, templateKey: FEE_AMENDMENT_KEY };
}

/** 下書きの明細を直す（変更後の額・理由・日付）。変更前と原契約は作ったときの控えのまま。 */
export async function updateFeeAmendmentDraft(
  q: Queryable, documentId: number,
  input: { lines: AmendLineInput[]; effectiveOn?: string | null; dueOn?: string | null; note?: string | null }
): Promise<{ id: number }> {
  try {
    const row = (await q.query(
      `SELECT d.status, d.manual_inputs, t.template_key
         FROM documents d
         JOIN document_template_versions tv ON tv.id = d.template_version_id
         JOIN document_templates t ON t.id = tv.template_id
        WHERE d.id = $1`, [documentId])).rows[0] as Data | undefined;
    if (!row) throw new DomainError("NOT_FOUND", `文書 ${documentId} が見つかりません`);
    if (row.template_key !== FEE_AMENDMENT_KEY) throw new DomainError("VALIDATION", "変更合意書ではありません");
    if (row.status !== "draft") throw new DomainError("CONFLICT", "決定した変更合意書は直せません。訂正版を作ってください");
    const manual = (row.manual_inputs ?? {}) as Data;
    const amend = amendOf(manual);
    const keyOf = (conditionId: number, eventId: number | null | undefined) => `${conditionId}:${eventId ?? ""}`;
    const byId = new Map(input.lines.map((l) => [keyOf(Number(l.conditionId), l.eventId), l]));
    // 明細の行（条件・回）は作ったときのまま。足す・外すなら作り直す（変更前・原契約の控えが行ごとにあるため）。
    const missing = amend.lines.filter((l) => !byId.has(keyOf(l.conditionId, l.eventId)));
    const extra = input.lines.filter((l) => !amend.lines.some((a) => keyOf(a.conditionId, a.eventId) === keyOf(Number(l.conditionId), l.eventId)));
    if (missing.length || extra.length) {
      throw new DomainError("VALIDATION", "明細の条件が下書きと違います。条件を足す・外すときは変更合意書を作り直してください");
    }
    amend.lines = amend.lines
      .filter((l) => byId.has(keyOf(l.conditionId, l.eventId)))
      .map((l) => {
        const v = byId.get(keyOf(l.conditionId, l.eventId))!;
        if (l.pricingModel === "unit_rate") {
          const unit = Math.round(Number(v.afterUnitMinor ?? l.afterUnitMinor ?? 0));
          const qty = Number(v.afterQuantity ?? l.afterQuantity ?? 1);
          return { ...l, afterUnitMinor: unit, afterQuantity: qty, afterMinor: unitTotal(unit, qty), reason: text(v.reason) };
        }
        return { ...l, afterMinor: Math.round(Number(v.afterMinor)), reason: text(v.reason) };
      });
    const next = { ...manual, _amend: { ...(manual._amend ?? {}), lines: amend.lines },
                   ...(input.effectiveOn !== undefined ? { 効力発生日: text(input.effectiveOn) } : {}),
                   ...(input.dueOn !== undefined ? { 支払期日: text(input.dueOn) } : {}),
                   ...(input.note !== undefined ? { 特記事項: text(input.note) } : {}) };
    const errors = feeAmendmentErrors(next);
    if (errors.length) throw new DomainError("VALIDATION", errors.join("。"));
    await q.query("UPDATE documents SET manual_inputs = $2::jsonb WHERE id = $1",
                  [documentId, JSON.stringify(next)]);
    return { id: documentId };
  } catch (error) { throw translate(error); }
}

/**
 * 決定の前に確かめる（issue の手前）。条件が動いていないか（変更前の額がいまの額と同じか）。
 * 決定したあとの反映（条件の改定・実績・支払）は取引を分けて走るので、ここで落ちる理由を先に潰す。
 */
export async function assertFeeAmendmentApplicable(q: Queryable, manual: Data | null | undefined): Promise<void> {
  const errors = feeAmendmentErrors(manual ?? {});
  if (errors.length) throw new DomainError("VALIDATION", errors.join("。"));
  for (const l of amendOf(manual ?? {}).lines) {
    const c = await currentVersion(q, l.conditionId);
    if (!c) throw new DomainError("CONFLICT", `「${l.name}」の有効な版がありません`);
    if (l.eventId) {
      const r = await roundOf(q, Number(c.id), l.eventId);
      if (!r) throw new DomainError("CONFLICT", `「${l.name}」の回の実績が取り消されています。変更合意書を作り直してください`);
      if (r.total !== l.beforeMinor) {
        throw new DomainError("CONFLICT",
          `「${l.name}」の回の金額が下書きを作ったあとに変わっています（変更前 ${yen(l.beforeMinor)}円 → いま ${yen(r.total)}円）。変更合意書を作り直してください`);
      }
      continue;
    }
    if (currentTotal(c) !== l.beforeMinor) {
      throw new DomainError("CONFLICT",
        `「${l.name}」の金額が下書きを作ったあとに変わっています（変更前 ${yen(l.beforeMinor)}円 → いま ${yen(currentTotal(c))}円）。変更合意書を作り直してください`);
    }
  }
}

export interface FeeAmendmentDeps {
  updateEconomics(id: number, patch: { flatAmount?: number; unitAmount?: number; quantity?: number }, actor: string): Promise<{ revisedTo?: number }>;
  addEvent(conditionId: number, input: { eventType: "adjustment"; occurredOn: string; amount: number; note: string; period?: string | null }, actor: string): Promise<{ id: number }>;
  linkDocument(conditionId: number, eventIds: number[], documentId: number, actor: string): Promise<unknown>;
  paymentFromEvents(eventIds: number[], actor: string, options: { dueOn?: string | null }): Promise<unknown>;
  refund(input: { direction: "in"; conditionId: number; eventId: number; amount: number; taxAmount: number; dueOn: string | null; note: string }, actor: string): Promise<unknown>;
}

/**
 * 決定のあと：条件の金額を変更後に直し（実績があるので新しい版になる）、差額の調整を実績に立てて
 * この文書に結ぶ。増額は実績から支払を起こす（税・源泉は支払の計算どおり）。減額は返還の入金待ち
 * （direction = in）を起こす。ほかの支払とは相殺しない。
 */
export async function applyFeeAmendment(
  q: Queryable, deps: FeeAmendmentDeps, documentId: number, actor: string
): Promise<{ eventIds: number[]; direction: AmendSummary["direction"] }> {
  const row = (await q.query(
    `SELECT document_no, manual_inputs, to_char(issued_at AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD') AS issued_on
       FROM documents WHERE id = $1`, [documentId])).rows[0] as Data | undefined;
  if (!row) throw new DomainError("NOT_FOUND", `文書 ${documentId} が見つかりません`);
  const manual = (row.manual_inputs ?? {}) as Data;
  const amend = amendOf(manual);
  const sum = amendSummary(amend);
  const no = text(row.document_no);
  const effectiveOn = text(manual["効力発生日"]) || text(row.issued_on);
  const dueOn = text(manual["支払期日"]) || null;
  const eventIds: number[] = [];
  const refunds: Array<{ conditionId: number; eventId: number; amount: number; taxAmount: number; name: string }> = [];
  for (const l of amend.lines) {
    const current = await currentVersion(q, l.conditionId);
    if (!current) throw new DomainError("CONFLICT", `「${l.name}」の有効な版がありません`);
    // 定額は金額、単価×数量は単価と数量を直す（合計の控え flat_amount を持っている条件は合わせ直す）。
    // 回ごとの変更（定期払い・レベニューシェア）は条件を直さない（以後の回の月額・料率はそのまま）。
    let conditionId = Number(current.id);
    if (!l.eventId) {
      const patch = l.pricingModel === "unit_rate"
        ? { unitAmount: l.afterUnitMinor ?? 0, quantity: l.afterQuantity ?? 1, ...(l.keepsFlat ? { flatAmount: l.afterMinor } : {}) }
        : { flatAmount: l.afterMinor };
      const revised = await deps.updateEconomics(Number(current.id), patch, actor);
      conditionId = revised.revisedTo ?? Number(current.id);
    }
    const diff = l.afterMinor - l.beforeMinor;
    // 回ごとの変更は、調整の実績にその回の期間を写す（回の一覧で同じ回に並び、次の変更の「変更前」に足される）。
    // 予定の回（schedule）には結ばない：その回はもう実績で埋まっている。
    const ev = await deps.addEvent(conditionId, {
      eventType: "adjustment", occurredOn: effectiveOn, amount: diff,
      note: `変更合意書 ${no}：${l.reason}`,
      ...(l.eventId && l.roundLabel ? { period: l.roundLabel } : {})
    }, actor);
    await deps.linkDocument(conditionId, [ev.id], documentId, actor);
    eventIds.push(ev.id);
    if (diff < 0) {
      refunds.push({ conditionId, eventId: ev.id, amount: -diff, name: l.name,
                     taxAmount: taxWithRounding(-diff, taxRatePercentFor(l.taxCategory ?? "taxable"), DEFAULT_TAX_ROUNDING) });
    }
  }
  if (sum.direction === "increase") {
    await deps.paymentFromEvents(eventIds, actor, { dueOn });
  } else if (sum.direction === "decrease") {
    for (const r of refunds) {
      await deps.refund({ direction: "in", conditionId: r.conditionId, eventId: r.eventId, amount: r.amount, taxAmount: r.taxAmount,
                          dueOn, note: `返還（変更合意書 ${no}・${r.name}）。相殺しない` }, actor);
    }
  }
  return { eventIds, direction: sum.direction };
}

/** フォームの下ごしらえ：選んだ条件のいまの額・原契約・検収と支払（変更後は変更前と同じで返す）。 */
export async function previewFeeAmendment(
  q: Queryable, conditionIds: number[], eventIds: Array<number | null> = []
): Promise<AmendInput & { partyName: string | null }> {
  try {
    const built = await buildAmend(q, { lines: conditionIds.map((id, i) => ({ conditionId: id, afterMinor: 0, reason: "", eventId: eventIds[i] ?? null })) });
    for (const l of built.amend.lines) {
      l.afterMinor = l.beforeMinor;
      if (l.pricingModel === "unit_rate") { l.afterUnitMinor = l.beforeUnitMinor; l.afterQuantity = l.beforeQuantity; }
    }
    const party = (await q.query(
      "SELECT p.name FROM conditions c JOIN parties p ON p.id = c.counterparty_id WHERE c.id = $1", [built.conditionIds[0]])).rows[0] as Data | undefined;
    return { ...built.amend, partyName: str(party?.name) ?? null };
  } catch (error) { throw translate(error); }
}
