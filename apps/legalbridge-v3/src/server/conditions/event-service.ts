import { behindLine, LATE_MARK, lateEventWarning, settledLines } from "./settled-line.js";
import { seriesOptionsFor } from "./series-options.js";
import { inTransaction, type Queryable, type Transactable } from "../core/db.js";
import { blockingPayments } from "../payments/blocking.js";
import { dateStr, int, num, str } from "../core/db.js";
import { DomainError, translate } from "../core/errors.js";
import { isWorldExJp } from "../core/rights-scope.js";
import { recordAudit } from "../core/audit.js";
import { claimSchedule } from "./schedule-service.js";
import { readContractForm } from "./contract-form.js";
import {
  assertUsageInput, basisOf, paymentStageLabel, usageTypeLabel,
  type PaymentStage, type UsageType
} from "../royalty/usage-type.js";
import { ppmToPct } from "../royalty/economics.js";
import { roundRoyalty } from "../royalty/rounding.js";

/**
 * 条件の実績（明細の数値）。
 *
 * これまで condition_events を書けるのは計算書の作成だけだった。製造数も
 * 検収も納品も、画面から記録できず、間違って入った数値を直す手段も無かった。
 *
 * 記録は消さない。取り消しは status を void にして残す。実績は「何がいくつ
 * あったか」の記録なので、消すと後から突き合わせられなくなる。
 *
 * 計算書から作られた実績（document_id を持つもの）はここでは触らない。
 * 触ると計算書の中身と実績が食い違う。直すなら計算書ごと差し替える。
 */

export type EventType =
  | "manufacturing" | "sales" | "sublicense_receipt"
  | "inspection" | "delivery" | "service_period" | "adjustment";

export const EVENT_TYPES: Array<{ value: EventType; label: string }> = [
  { value: "manufacturing", label: "製造" },
  { value: "sales", label: "売上" },
  { value: "sublicense_receipt", label: "再許諾の受領" },
  { value: "inspection", label: "検収" },
  { value: "delivery", label: "納品" },
  { value: "service_period", label: "役務の期間" },
  { value: "adjustment", label: "調整" }
];

export interface EventInput {
  eventType: EventType;
  occurredOn: string;
  period?: string | null;
  quantity?: number | null;
  sampleQuantity?: number | null;
  grossAmount?: number | null;
  deductions?: number | null;
  amount: number;
  note?: string | null;
  /** どの予定の回か。分納の支払日は予定から引くので、ここが繋がっていないと空になる。 */
  scheduleId?: number | null;
  /** 検収書がそのまま使う項目。ここに入れておけば文書を作るとき人が入れずに済む。 */
  deliverable?: string | null;
  inspectedOn?: string | null;
  inspectorDept?: string | null;
  inspectorName?: string | null;
  /** 契約形式（請負・委任など）。空なら予定・条件のものを継ぐ。 */
  contractForm?: string | null;
  /** 役務提供期間。定期払いの回で使う。 */
  serviceFrom?: string | null;
  serviceTo?: string | null;
  /** 時間精算の回（A-073）。実績時間と、月次業務報告書の受領日。役務提供完了通知書に出る。 */
  hours?: number | null;
  reportReceivedOn?: string | null;
  /** 権利の使い方。利用許諾料計算書はこれで算定の形が決まる。 */
  usageType?: UsageType | null;
  /** 相手へ許諾したアウト条件。再許諾・他社販売で要る。 */
  outConditionId?: number | null;
  /**
   * この報告の言語・地域（A-061）。1本の許諾で英語・フランス語を出していて、
   * 報告が言語ごとに来るときに入れる。空は指定なし。値は表示名。
   */
  languages?: string[] | null;
  regions?: string[] | null;
  /** どの当社作品の売上か（A-027）。自社製造・自社販売の計算書の製品名になる。 */
  workId?: number | null;
  /** 基準価格（自社販売）／受領価格1個あたり（他社販売）。 */
  unitAmount?: number | null;
  /** その回の料率（百万分率）。既定はイン条件の料率。 */
  ratePpm?: number | null;
  /** 入金区分。前金・後金に分かれる契約で、どちらの入金かを持つ。 */
  paymentStage?: PaymentStage | null;
  /** 受領額・受領価格が税込か。海外からの受領は税込で来る。 */
  taxIncluded?: boolean | null;
  /** 記録時点の予定（条件または予定の回）。差分の記録が条件の改訂で変わらないように写して持つ（A-030）。 */
  expectedQuantity?: number | null;
  expectedAmount?: number | null;
  /** 予定との差分の理由。 */
  varianceNote?: string | null;
  /** 差分への次のアクション。wait=不足分を待つ / settle_short=不足のまま終了（減額） / as_is=意図どおり。 */
  followUp?: "wait" | "settle_short" | "as_is" | null;
  followUpDueOn?: string | null;
  /**
   * この報告の元になった取引先からの入金（192。payments.id）。入金から作者ごとの報告を起こしたとき
   * （royalty/receipts.ts）だけ入る。入れたときだけ列に書くので、192 を当てる前の DB でも他の記録は通る。
   */
  sourcePaymentId?: number | null;
}

/**
 * 改訂の系列に属する条件の id。実績は登録した版の id に付いたまま残るので、
 * 新しい版を開いても実績が見えない・結べない、が起きていた（「条件を差し替えたら
 * 実績がついてこない」）。一覧も結びつけも、同じ系列の全版を対象にする。
 */
const SERIES_IDS_SQL = (param: string) =>
  `(SELECT x.id FROM conditions x
     WHERE x.id = ${param}
        OR x.series_id = (SELECT COALESCE(y.series_id, y.id) FROM conditions y WHERE y.id = ${param}))`;

export interface EventRow {
  id: number;
  /** 出どころの発注番号（系列の決定済み発注書。無ければ条件に控えた番号）。 */
  orderNo?: string | null;
  /** この実績が付いている版。改訂前の版なら番号が違う。 */
  conditionId: number;
  conditionNo: string | null;
  eventType: string;
  occurredOn: string | null;
  period: string | null;
  quantity: number | null;
  sampleQuantity: number | null;
  grossAmount: number | null;
  deductions: number;
  amount: number;
  status: string;
  note: string | null;
  scheduleId: number | null;
  /** 予定の回の呼び名（第1回・2026年4月分など）。画面で回を見分ける。 */
  scheduleLabel: string | null;
  deliverable: string | null;
  inspectedOn: string | null;
  inspectorDept: string | null;
  inspectorName: string | null;
  contractForm: string | null;
  serviceFrom: string | null;
  serviceTo: string | null;
  /** 時間精算の回（A-073）。 */
  hours: number | null;
  reportReceivedOn: string | null;
  usageType: string | null;
  usageLabel: string | null;
  outConditionId: number | null;
  outConditionNo: string | null;
  outConditionName: string | null;
  /** 実績の言語・地域（A-061）。 */
  languages: string[];
  regions: string[];
  unitAmount: number | null;
  ratePpm: number | null;
  paymentStage: string | null;
  paymentStageLabel: string | null;
  taxIncluded: boolean | null;
  /** 計算書から作られた実績。画面からは直せない。 */
  documentId: number | null;
  documentNo: string | null;
  /** 結びついている文書の状態。void なら空いている扱い（作り直せる）。 */
  documentStatus: string | null;
  /** この実績に割り当てた支払（取り消していないもの）。無ければ「支払なし」。 */
  paymentId: number | null; paymentNo: string | null; paymentStatus: string | null;
  /** 予定との差分（A-030）。 */
  expectedQuantity: number | null;
  expectedAmount: number | null;
  varianceNote: string | null;
  followUp: string | null;
  followUpDueOn: string | null;
  createdAt: string;
  createdBy: string;
}

/**
 * 管理者が直せる実績の欄（A-041）。money は「金額に関わる」印で、支払が
 * 立っているときは触れない。条件・文書・状態は入れない（繋ぎ直しと取り消しの
 * 操作が持っているもので、ここで書き換えると記録の筋が通らなくなる）。
 */
const AMENDABLE = {
  amount: { column: "amount", kind: "int", money: true },
  grossAmount: { column: "gross_amount", kind: "int", money: true },
  deductions: { column: "deductions", kind: "int", money: true },
  unitAmount: { column: "unit_amount", kind: "int", money: true },
  quantity: { column: "quantity", kind: "num", money: true },
  sampleQuantity: { column: "sample_quantity", kind: "num", money: false },
  occurredOn: { column: "occurred_on", kind: "date", money: false },
  inspectedOn: { column: "inspected_on", kind: "date", money: false },
  serviceFrom: { column: "service_from", kind: "date", money: false },
  serviceTo: { column: "service_to", kind: "date", money: false },
  // 時間精算の回（A-073）。実績時間は精算額の根拠なので金額の欄と同じ扱い。
  hours: { column: "hours", kind: "num", money: true },
  reportReceivedOn: { column: "report_received_on", kind: "date", money: false },
  period: { column: "period", kind: "text", money: false },
  deliverable: { column: "deliverable", kind: "text", money: false },
  inspectorDept: { column: "inspector_dept", kind: "text", money: false },
  inspectorName: { column: "inspector_name", kind: "text", money: false },
  varianceNote: { column: "variance_note", kind: "text", money: false },
  followUp: { column: "follow_up", kind: "text", money: false },
  // 報告の言語・地域（A-061）。計算書の製品名の「（フランス語）」と許諾範囲の欄はここから出る。
  languages: { column: "scope_languages", kind: "list", money: false },
  regions: { column: "scope_regions", kind: "list", money: false },
  followUpDueOn: { column: "follow_up_due_on", kind: "date", money: false },
  // 受領額が税込か（割り戻すか）。許諾料が変わるので金額の欄と同じ扱い。
  taxIncluded: { column: "tax_included", kind: "bool", money: true },
  // 前金・後金（入金区分）。計算書の方式名と備考の説明が変わる。
  paymentStage: { column: "payment_stage", kind: "text", money: false },
  note: { column: "note", kind: "text", money: false }
} as const satisfies Record<string, { column: string; kind: "int" | "num" | "date" | "text" | "list" | "bool"; money: boolean }>;

/** 言語・地域の並び。空・重複を落とし、無ければ null（指定なし）。 */
export function scopeList(v: unknown): string[] | null {
  const list = [...new Set((Array.isArray(v) ? v : String(v ?? "").split(/[、,／/・]/))
    .map((x) => String(x ?? "").trim()).filter(Boolean))];
  return list.length ? list : null;
}

/**
 * 実績の言語・地域が、許諾先（OUT 条件）の許諾範囲に入っているか（A-061）。
 * 許諾先が範囲を持たない、全言語・全世界なら見ない。英語・フランス語を許諾した
 * 相手から「ドイツ語版」の報告を入れようとしたら止める（許諾の外の売上になる）。
 */
async function assertEventScope(client: Queryable, outConditionId: number | null,
                                languages: unknown, regions: unknown): Promise<void> {
  if (!outConditionId) return;
  const langs = scopeList(languages) ?? [];
  const regs = scopeList(regions) ?? [];
  if (!langs.length && !regs.length) return;
  const r = await client.query(
    `SELECT scope_type, label FROM condition_scopes WHERE condition_id = $1`, [outConditionId]);
  const of = (type: string) => (r.rows as any[]).filter((x) => x.scope_type === type).map((x) => String(x.label));
  const check = (given: string[], allowed: string[], universal: string, what: string) => {
    if (!allowed.length || allowed.includes(universal)) return;
    // 日本を除く全世界で許諾した相手：日本のほかはどの国の報告も範囲内。
    const exJp = what === "地域" && allowed.some((a) => isWorldExJp({ name: a }));
    const outside = given.filter((g) => !allowed.includes(g) && !(exJp && g !== "日本"));
    if (outside.length) {
      throw new DomainError("VALIDATION",
        `${outside.join("・")} は許諾先の許諾${what}（${allowed.join("・")}）に入っていません`);
    }
  };
  check(langs, of("language"), "全言語", "言語");
  check(regs, of("region"), "全世界", "地域");
}

/** 直す値を列の型に寄せる。空文字は「空にする」。 */
function readAmend(kind: "int" | "num" | "date" | "text" | "list" | "bool", value: unknown): unknown {
  if (value === null) return null;
  if (kind === "bool") return value === true || value === "true" || value === 1 || value === "1";
  if (kind === "list") {
    const list = scopeList(value) ?? [];
    return list.length ? list : null;
  }
  const text = String(value ?? "").trim();
  if (text === "") return null;
  if (kind === "text") return text;
  if (kind === "date") {
    const day = text.slice(0, 10);
    // 年の打ち間違い（「6」→ 0006 年）をそのまま持つと、検収書に「0006/09/28」と刷られる。
    const year = Number(day.slice(0, 4));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || year < 1900 || year > 2100) {
      throw new DomainError("VALIDATION", `日付が読めません：${text}（西暦 4 桁で 1900〜2100 年）`);
    }
    return day;
  }
  const n = Number(text.replace(/[^0-9.-]/g, ""));
  if (!Number.isFinite(n)) return null;
  return kind === "int" ? Math.round(n) : n;
}

export class ConditionEventService {
  constructor(private readonly database: Transactable) {}

  async list(conditionId: number): Promise<EventRow[]> {
    try {
      const r = await this.database.query(
        `SELECT e.id, e.event_type, e.occurred_on, e.period, e.quantity, e.sample_quantity,
                e.gross_amount, e.deductions, e.amount, e.status, e.note,
                e.schedule_id, s.label AS schedule_label, s.seq AS schedule_seq,
                e.deliverable, e.inspected_on, e.inspector_dept, e.inspector_name,
                e.contract_form, e.service_from, e.service_to, e.hours, e.report_received_on,
                e.usage_type, e.out_condition_id, e.unit_amount, e.rate_ppm, e.payment_stage,
                e.tax_included, e.scope_languages, e.scope_regions,
                oc.condition_no AS out_condition_no, oc.name AS out_condition_name,
                e.document_id, d.document_no, d.status AS document_status, e.created_at, e.created_by,
                CASE WHEN d.manual_inputs->>'_payeePartyId' ~ '^[0-9]+$' THEN (d.manual_inputs->>'_payeePartyId')::bigint END AS document_payee_id,
                pay.payment_id, pay.payment_no, pay.payment_status,
                e.condition_id, ec.condition_no AS own_condition_no,
                e.expected_quantity, e.expected_amount, e.variance_note, e.follow_up, e.follow_up_due_on,
                COALESCE(po.document_no, ec.order_no) AS order_no
           FROM condition_events e
           LEFT JOIN documents d ON d.id = e.document_id
           LEFT JOIN condition_schedules s ON s.id = e.schedule_id
           LEFT JOIN conditions oc ON oc.id = e.out_condition_id
           LEFT JOIN conditions ec ON ec.id = e.condition_id
           -- この実績に割り当てた支払（取り消していないもの）。計算書・検収書を出したのに
           -- 支払が立っていないことに、一覧で気づけるようにする。
           LEFT JOIN LATERAL (
             SELECT p.id AS payment_id, p.payment_no, p.status AS payment_status
               FROM payment_allocations al JOIN payments p ON p.id = al.payment_id
              WHERE al.event_id = e.id AND p.status <> 'canceled'
              ORDER BY p.id DESC LIMIT 1
           ) pay ON true
           -- 出どころの発注書。条件の系列（改訂の全版）に繋いだ決定済みの発注書のうち最新。
           -- 無ければ条件に控えた外部の発注番号（移行した条件は発注書が V1・V2 側にある）。
           LEFT JOIN LATERAL (
             SELECT pd.document_no
               FROM document_conditions dc
               JOIN documents pd ON pd.id = dc.document_id
               JOIN document_template_versions ptv ON ptv.id = pd.template_version_id
               JOIN document_templates pt ON pt.id = ptv.template_id
              WHERE dc.condition_id IN ${SERIES_IDS_SQL("e.condition_id")}
                AND pt.template_key IN ('purchase_order', 'intl_purchase_order')
                AND pd.status IN ('issued', 'sent')
              ORDER BY pd.issued_at DESC NULLS LAST, pd.id DESC LIMIT 1
           ) po ON true
          WHERE e.condition_id IN ${SERIES_IDS_SQL("$1")}
          ORDER BY e.occurred_on DESC, e.id DESC`, [conditionId]);
      return (r.rows as any[]).map((row) => ({
        id: Number(row.id),
        conditionId: Number(row.condition_id),
        conditionNo: str(row.own_condition_no),
        orderNo: str(row.order_no),
        eventType: String(row.event_type),
        occurredOn: dateStr(row.occurred_on),
        period: str(row.period),
        quantity: num(row.quantity),
        sampleQuantity: num(row.sample_quantity),
        grossAmount: int(row.gross_amount),
        deductions: Number(row.deductions ?? 0),
        amount: Number(row.amount ?? 0),
        status: String(row.status),
        note: str(row.note),
        scheduleId: int(row.schedule_id),
        scheduleLabel: str(row.schedule_label)
          ?? (row.schedule_seq ? `第${Number(row.schedule_seq)}回` : null),
        deliverable: str(row.deliverable),
        inspectedOn: dateStr(row.inspected_on),
        inspectorDept: str(row.inspector_dept),
        inspectorName: str(row.inspector_name),
        contractForm: str(row.contract_form),
        serviceFrom: dateStr(row.service_from),
        serviceTo: dateStr(row.service_to),
        hours: num(row.hours),
        reportReceivedOn: dateStr(row.report_received_on),
        usageType: str(row.usage_type),
        usageLabel: row.usage_type ? usageTypeLabel(row.usage_type) : null,
        outConditionId: int(row.out_condition_id),
        outConditionNo: str(row.out_condition_no),
        outConditionName: str(row.out_condition_name),
        languages: Array.isArray(row.scope_languages) ? row.scope_languages.map(String) : [],
        regions: Array.isArray(row.scope_regions) ? row.scope_regions.map(String) : [],
        unitAmount: int(row.unit_amount),
        ratePpm: int(row.rate_ppm),
        paymentStage: str(row.payment_stage),
        paymentStageLabel: paymentStageLabel(row.payment_stage) || null,
        taxIncluded: row.tax_included === null || row.tax_included === undefined
          ? null : Boolean(row.tax_included),
        documentId: int(row.document_id),
        documentNo: str(row.document_no),
        documentStatus: str(row.document_status),
        documentPayeePartyId: int(row.document_payee_id),
        paymentId: int(row.payment_id), paymentNo: str(row.payment_no), paymentStatus: str(row.payment_status),
        expectedQuantity: num(row.expected_quantity),
        expectedAmount: int(row.expected_amount),
        varianceNote: str(row.variance_note),
        followUp: str(row.follow_up),
        followUpDueOn: dateStr(row.follow_up_due_on),
        createdAt: new Date(String(row.created_at)).toISOString(),
        createdBy: String(row.created_by)
      }));
    } catch (error) { throw translate(error); }
  }

  async add(conditionId: number, input: EventInput, actor: string): Promise<{ id: number; warning?: string }> {
    try {
      return await inTransaction(this.database, (client) => this.addWithin(client, conditionId, input, actor));
    } catch (error) { throw translate(error); }
  }

  /** 実績を 1 件足す（呼び手の取引の中で）。入金から作者ごとの報告をまとめて起こすときに使う。 */
  async addWithin(client: Queryable, conditionId: number, input: EventInput, actor: string): Promise<{ id: number; warning?: string }> {
    const head = await client.query(
      "SELECT id, status, direction, rate_ppm, currency, kind, pricing_model, flat_amount FROM conditions WHERE id = $1",
      [conditionId]);
    const condition = head.rows[0] as {
      id: number; status: string; direction: string;
      rate_ppm: number | null; currency: string; kind?: string; pricing_model?: string | null; flat_amount?: number | string | null;
    } | undefined;
    if (!condition) throw new DomainError("NOT_FOUND", `条件 ${conditionId} が見つかりません`);
    if (condition.status !== "active" && condition.status !== "draft") {
      // 差し替え済み・無効の版に実績を足すと、どの版の実績か分からなくなる。
      // 適用待ちの版はまだ効いていないので、実績はいまの版に付ける。
      throw new DomainError("CONFLICT",
        condition.status === "superseded"
          ? "旧版には実績を足せません。最新版に記録してください"
          : condition.status === "scheduled"
          ? "この版はまだ適用前です。実績はいま有効な版に記録してください"
          : "無効にした条件には実績を足せません");
    }

    // 回を選んでいれば、規則も既定値も予定側に合わせる。
    // 予定の行から作った実績と、ここから作った実績を同じものにする。
    let scheduleId: number | null = null;
    let occurredOn = input.occurredOn;
    let period = str(input.period);
    // 契約形式と役務提供期間は、書いていなければ予定の回から継ぐ。
    // 回ごとに決めたものを、実績を入れるたびに人が写し直すのは無駄で、
    // 写し忘れれば紙が空欄で出る。
    let contractForm = readContractForm(input.contractForm);
    let serviceFrom = input.serviceFrom || null;
    let serviceTo = input.serviceTo || null;
    if (input.scheduleId) {
      // 許諾料の締めには、許諾先 × 言語 × 地域 ごとの報告が何件も付く。
      const line = await claimSchedule(client, conditionId, input.scheduleId,
        { allowMany: condition.kind === "license" });
      scheduleId = input.scheduleId;
      occurredOn = occurredOn || (dateStr(line.due_on) ?? occurredOn);
      // 予定の名前を実績の期間に写す。「2026年4月分」がそのまま計算書に出る。
      period = period ?? str(line.label);
      contractForm = contractForm ?? readContractForm(line.contract_form);
      serviceFrom = serviceFrom ?? dateStr(line.service_from);
      serviceTo = serviceTo ?? dateStr(line.service_to);
    }
    if (serviceFrom && serviceTo && serviceTo < serviceFrom) {
      throw new DomainError("VALIDATION", "役務提供期間の終了が開始より前です");
    }

    // 権利の使い方。入れてあれば、その形に要る数字が揃っているかを先に見る。
    // 足りないまま実績を作ると、計算書を出す段になって初めて気づく。
    const usageType = (input.usageType ?? null) as UsageType | null;
    const unitAmount = input.unitAmount === null || input.unitAmount === undefined
      ? null : Math.round(input.unitAmount);
    // 業務委託（委託料）のロイヤリティ型＝レベニューシェア（請負でも準委任でも）。利用形態は持たない。
    // 売上（または 基準価格 × 個数）から控除を引いて料率を掛けた額が報酬（下で出す）。
    // 売上の報告（sales）の実績だけ。イニシャル（固定額）の納品・役務の実績は、ふつうの実績として額をそのまま記録する。
    const revenueShare = !usageType && condition.kind === "service" && condition.pricing_model === "revenue_rate"
      && input.eventType === "sales";
    // 初回の算定は、算定した報酬からイニシャル（条件の固定額）を引いた残額を払う（2026-12-01 の決定。発注書の支払期日の定め）。
    // 2 回目以降は算定した報酬そのまま。初回かどうかは、この条件に生きている売上の報告がまだ無いかで見る。
    // 系列の選択で「差し引かない」にした条件（過去の発注書で固定額と業績連動を別々に払う約束。251）は差し引かない。
    const offsetOn = revenueShare
      ? ((await seriesOptionsFor(client, [conditionId])).get(conditionId)?.revenueInitialOffset ?? true) : true;
    const initialOffset = revenueShare && offsetOn && Number(condition.flat_amount ?? 0) > 0
      && !(await client.query(
        "SELECT 1 FROM condition_events WHERE condition_id = $1 AND event_type = 'sales' AND status = 'active' LIMIT 1", [conditionId])).rows[0]
      ? Math.round(Number(condition.flat_amount)) : 0;
    // 料率はイン条件から引く。その回だけ違う料率があれば入力が勝つ。
    const ratePpm = input.ratePpm === null || input.ratePpm === undefined
      ? (usageType || revenueShare ? int(condition.rate_ppm) : null)
      : Math.round(input.ratePpm);
    if (usageType) {
      if (condition.direction !== "in") {
        throw new DomainError("VALIDATION",
          "利用形態を付けられるのは取得（IN）の条件の実績だけです。" +
          "許諾料は作者から取った権利に対して払うものなので、実績はイン条件に載せます");
      }
      await this.assertOutCondition(client, conditionId, input.outConditionId ?? null, usageType);
      await assertEventScope(client, input.outConditionId ?? null, input.languages, input.regions);
      if (input.workId) {
        const w = await client.query("SELECT id FROM works WHERE id = $1", [input.workId]);
        if (!w.rows[0]) throw new DomainError("NOT_FOUND", `作品 ${input.workId} が見つかりません`);
      }
      assertUsageInput({
        usageType,
        unitAmount, quantity: input.quantity ?? null,
        sampleQuantity: input.sampleQuantity ?? null,
        grossAmount: input.grossAmount ?? null,
        paymentStage: input.paymentStage ?? null,
        taxIncluded: input.taxIncluded ?? null,
        outConditionId: input.outConditionId ?? null
      }, "この実績");
    }

    const deductions = Math.round(input.deductions ?? 0);
    const share = revenueShare
      ? revenueShareAmount({ unitAmount, quantity: input.quantity ?? null, grossAmount: input.grossAmount ?? null,
                             deductions, ratePpm, amount: input.amount, initialOffset })
      : null;
    const gross = share ? share.gross
      : input.grossAmount === null || input.grossAmount === undefined ? null : Math.round(input.grossAmount);

    // 利用形態のある実績は、実額を人が入れるものではない。
    // 算定の基礎（基準価格×個数／受領価格）に料率を掛けた額がそのまま
    // 作者に払う額なので、ここで出す。人に入れさせると、紙の数字と
    // 実績の数字が食い違ったまま残る。
    //
    // 「総額 − 控除 = 実額」の決まりは、報告売上をそのまま実額にしていた
    // 古い形のもの。受領価格に料率を掛ける形では成り立たないので見ない。
    const amount = usageType
      ? roundRoyalty((basisOf({
          usageType, unitAmount, quantity: input.quantity ?? null,
          sampleQuantity: input.sampleQuantity ?? null, grossAmount: gross,
          paymentStage: input.paymentStage ?? null,
          taxIncluded: input.taxIncluded ?? null
        }, "この実績") * ppmToPct(ratePpm)) / 100)
      : share ? share.amount : Math.round(input.amount);
    if (!usageType && !share && gross !== null && gross - deductions !== amount) {
      // 総額・控除・実額が合わない記録を残すと、あとで検算できない。
      throw new DomainError("VALIDATION",
        `総額 ${gross} − 控除 ${deductions} = ${gross - deductions} が実額 ${amount} と合いません`);
    }
    if (usageType && !(amount > 0)) {
      throw new DomainError("VALIDATION",
        "算定の結果が0になります。基準価格・個数・受領価格・料率を確かめてください");
    }

    const inserted = await client.query(
      `INSERT INTO condition_events
         (condition_id, schedule_id, event_type, occurred_on, period,
          quantity, sample_quantity, gross_amount, deductions, amount, note, created_by,
          deliverable, inspected_on, inspector_dept, inspector_name,
          contract_form, service_from, service_to,
          usage_type, out_condition_id, unit_amount, rate_ppm, payment_stage,
          tax_included, work_id,
          expected_quantity, expected_amount, variance_note, follow_up, follow_up_due_on,
          scope_languages, scope_regions, hours, report_received_on)
       VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, $9, $10, $11, $12,
               $13, $14::date, $15, $16, $17, $18::date, $19::date,
               $20, $21, $22, $23, $24, $25, $26,
               $27, $28, $29, $30, $31::date, $32::text[], $33::text[], $34, $35::date)
       RETURNING id`,
      [conditionId, scheduleId, input.eventType, occurredOn, period,
       input.quantity ?? null, input.sampleQuantity ?? null,
       gross, deductions, amount, str(input.note), actor,
       str(input.deliverable), str(input.inspectedOn),
       str(input.inspectorDept), str(input.inspectorName),
       contractForm, serviceFrom, serviceTo,
       usageType, input.outConditionId ?? null, unitAmount, ratePpm,
       input.paymentStage ?? null, input.taxIncluded ?? null, input.workId ?? null,
       input.expectedQuantity ?? null,
       input.expectedAmount === null || input.expectedAmount === undefined ? null : Math.round(input.expectedAmount),
       str(input.varianceNote), input.followUp ?? null, input.followUpDueOn || null,
       scopeList(input.languages), scopeList(input.regions),
       input.hours === null || input.hours === undefined ? null : Number(input.hours),
       input.reportReceivedOn || null]);
    const id = Number((inserted.rows[0] as { id: number }).id);
    if (input.sourcePaymentId) {
      await client.query("UPDATE condition_events SET source_payment_id = $2 WHERE id = $1", [id, input.sourcePaymentId]);
    }

    // 清算済みの線（中間・最終清算。270）より前の日付：止めずに印を付けて警告する（後から届く売上報告があるため）。
    const line = (await settledLines(client, [conditionId])).get(conditionId);
    const late = behindLine(line, occurredOn) ? line! : null;
    if (late) {
      await client.query(
        "UPDATE condition_events SET note = $2 || COALESCE(note, '') WHERE id = $1", [id, LATE_MARK]);
    }

    await recordAudit(client, {
      actor, action: "condition.event_add", targetType: "condition", targetId: conditionId,
      detail: { eventId: id, eventType: input.eventType, occurredOn, amount, scheduleId,
                ...(late ? { afterSettlement: { throughOn: late.throughOn, documentNo: late.documentNo } } : {}),
                usageType, outConditionId: input.outConditionId ?? null,
                ...(input.sourcePaymentId ? { sourcePaymentId: input.sourcePaymentId } : {}),
                ...(input.varianceNote || input.followUp
                  ? { expectedQuantity: input.expectedQuantity ?? null, expectedAmount: input.expectedAmount ?? null,
                      varianceNote: str(input.varianceNote), followUp: input.followUp ?? null,
                      followUpDueOn: input.followUpDueOn || null } : {}) }
    });
    return late ? { id, warning: lateEventWarning(late, occurredOn) } : { id };
  }

  /**
   * 指したアウト条件が使えるものか確かめる。
   *
   * 向きが OUT であること、生きている版であること、自分自身でないこと。
   * ここを見ないと、取得の条件や無効な版を「許諾先」として指した実績が
   * できてしまい、紙に出す許諾地域が別の契約のものになる。
   *
   * OUT 条件が取引形態（再許諾／自社製造・他社販売）を持っていれば、実績の
   * 使い方と合っていることも見る。再許諾の実績に他社販売の許諾を選ぶと、
   * 計算書の製品名・算定の形が別の取引のものになる。形態を持たない旧い
   * OUT 条件は見ない（移行データは持っていない）。
   */
  private async assertOutCondition(
    client: Queryable, conditionId: number, outConditionId: number | null,
    usageType: UsageType | null = null
  ): Promise<void> {
    if (!outConditionId) return;
    if (outConditionId === conditionId) {
      throw new DomainError("VALIDATION", "自分自身をアウト条件には指せません");
    }
    const found = await client.query(
      "SELECT id, direction, status, condition_no, usage_type FROM conditions WHERE id = $1",
      [outConditionId]);
    const row = found.rows[0] as
      { direction: string; status: string; condition_no: string | null; usage_type?: string | null } | undefined;
    if (!row) throw new DomainError("NOT_FOUND", `条件 ${outConditionId} が見つかりません`);
    const tag = row.condition_no ?? `#${outConditionId}`;
    if (row.direction !== "out") {
      throw new DomainError("VALIDATION", `${tag} は許諾（OUT）の条件ではありません`);
    }
    if (row.status !== "active" && row.status !== "draft" && row.status !== "scheduled") {
      throw new DomainError("VALIDATION", `${tag} は使える状態ではありません（${row.status}）`);
    }
    const held = row.usage_type ?? null;
    if (usageType && (held === "sublicense" || held === "oem") && held !== usageType) {
      throw new DomainError("VALIDATION",
        `${tag} は${usageTypeLabel(held)}の許諾です。${usageTypeLabel(usageType)}の実績には使えません`);
    }
  }

  /** 取り消し。行は残す。理由を必ず添える。 */
  /**
   * 管理者が実績を直す（A-041）。
   *
   * 実績は入れたあと「取り消してもう一度」しかできなかった。日付を1日
   * 間違えた・数量を打ち間違えた、のたびに取り消すと、計算書や支払に
   * 繋がっているものは取り消せず（下の検査で止まる）、直す手が無くなる。
   *
   * 直せるのは中身（金額・日付・数量・備考など）だけ。どの条件のものか、
   * どの文書から来たか、生きているかどうか（status）は動かさない。それらは
   * 繋ぎ直し・取り消しの操作が持っている。
   *
   * 金額に関わる欄は、支払が立っていると直せない。支払の金額は割当を通じて
   * この実績の金額から来ているので、ここだけ変えると経理提出用の合計と
   * 支払の金額が合わなくなる。先に支払を取り消してもらう。
   *
   * 直した内容は監査に残す（前後の値と理由）。理由は必須。
   */
  async amend(
    conditionId: number, eventId: number,
    patch: Record<string, unknown>, reason: string, actor: string
  ) {
    const why = String(reason ?? "").trim();
    if (!why) throw new DomainError("VALIDATION", "修正の理由は必須です");
    const keys = (Object.keys(AMENDABLE) as Array<keyof typeof AMENDABLE>)
      .filter((k) => patch[k] !== undefined);
    if (!keys.length) throw new DomainError("VALIDATION", "直す欄がありません");
    try {
      return await inTransaction(this.database, async (client) => {
        const found = await client.query(
          `SELECT ${Object.values(AMENDABLE).map((c) => `e.${c.column}`).join(", ")},
                  e.id, e.status, e.document_id, e.out_condition_id, d.document_no
             FROM condition_events e
             LEFT JOIN documents d ON d.id = e.document_id
            WHERE e.id = $1 AND e.condition_id IN (SELECT x.id FROM conditions x, conditions c WHERE c.id = $2 AND COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id))
              FOR UPDATE OF e`, [eventId, conditionId]);
        const row = found.rows[0] as Record<string, any> | undefined;
        if (!row) throw new DomainError("NOT_FOUND", `実績 ${eventId} が見つかりません`);
        if (String(row.status) === "void") {
          throw new DomainError("CONFLICT", "取り消した実績は直せません");
        }

        const before: Record<string, unknown> = {};
        const after: Record<string, unknown> = {};
        const sets: string[] = [];
        const params: unknown[] = [eventId];
        for (const key of keys) {
          const { column, kind } = AMENDABLE[key];
          const next = readAmend(kind, patch[key]);
          const now = kind === "date" ? dateStr(row[column])
            : kind === "bool" ? (row[column] === null || row[column] === undefined ? null : Boolean(row[column]))
            : kind === "text" ? str(row[column])
            : kind === "list" ? (Array.isArray(row[column]) && row[column].length ? row[column].map(String) : null)
              : num(row[column]);
          if (JSON.stringify(next) === JSON.stringify(now)) continue;
          before[key] = now;
          after[key] = next;
          params.push(next);
          sets.push(`${column} = $${params.length}${kind === "date" ? "::date" : kind === "list" ? "::text[]" : kind === "bool" ? "::boolean" : ""}`);
        }
        if (!sets.length) return { eventId, changed: [] as string[] };
        // 言語・地域を直すなら、許諾先の許諾範囲の中であること（記録のときと同じ検査）。
        if ("languages" in after || "regions" in after) {
          await assertEventScope(client, int(row.out_condition_id),
            "languages" in after ? after.languages : row.scope_languages,
            "regions" in after ? after.regions : row.scope_regions);
        }

        // 金額に関わる欄を直すなら、支払が立っていないこと。
        if (Object.keys(after).some((k) => AMENDABLE[k as keyof typeof AMENDABLE].money)) {
          const paid = await client.query(
            `SELECT p.id, p.payment_no FROM payment_allocations a
               JOIN payments p ON p.id = a.payment_id
              WHERE a.event_id = $1 AND p.status <> 'canceled' LIMIT 1`, [eventId]);
          const p = paid.rows[0] as { id: number; payment_no: string | null } | undefined;
          if (p) {
            throw new DomainError("CONFLICT",
              `この実績には支払 ${p.payment_no ?? `#${p.id}`} が立っています。`
              + "金額を直すには、先にその支払を取り消してください（日付・備考はそのまま直せます）",
              { blockingPayments: await blockingPayments(client, { eventIds: [eventId] }) });
          }
        }

        await client.query(
          `UPDATE condition_events SET ${sets.join(", ")} WHERE id = $1`, params);
        await recordAudit(client, {
          actor, action: "condition.event_amend", targetType: "condition", targetId: conditionId,
          detail: {
            eventId, reason: why, before, after,
            documentNo: str(row.document_no) ?? (row.document_id ? `#${row.document_id}` : null)
          }
        });
        return { eventId, changed: Object.keys(after) };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 無効にした実績を捨てる。取り消しの2段目。
   *
   * 打ち間違えて記録し直した実績は、無効にしても行としては残る。条件を
   * 消そうとすると「実績があるので消せません」で止まる引き止め役にもなる
   * （削除の判定は取り消した実績も数える）。
   *
   * 捨てるのは**無効にしたものだけ**。生きている実績は納品の記録そのもので、
   * 消すと検収書と支払の根拠が無くなる。支払の割当と計算書の行が付いている
   * ものも捨てない。取り消したあとに割当が残っているのは、支払の側がまだ
   * その実績を指しているということ。
   */
  async discardVoided(conditionId: number, eventId: number, reason: string, actor: string)
    : Promise<{ deleted: true; eventId: number }> {
    const why = String(reason ?? "").trim();
    if (!why) throw new DomainError("VALIDATION", "捨てる理由を書いてください");
    try {
      return await inTransaction(this.database, async (client) => {
        const found = await client.query(
          `SELECT e.id, e.status, e.occurred_on,
                  (SELECT count(*)::int FROM payment_allocations a WHERE a.event_id = e.id) AS allocations,
                  (SELECT count(*)::int FROM statement_lines l WHERE l.event_id = e.id) AS statement_lines
             FROM condition_events e
            WHERE e.id = $1 AND e.condition_id IN (SELECT x.id FROM conditions x, conditions c WHERE c.id = $2 AND COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id)) FOR UPDATE OF e`, [eventId, conditionId]);
        const row = found.rows[0] as
          { status: string; occurred_on: unknown; allocations: number; statement_lines: number } | undefined;
        if (!row) throw new DomainError("NOT_FOUND", `実績 ${eventId} が見つかりません`);
        if (row.status !== "void") {
          throw new DomainError("VALIDATION",
            "先に取り消してください（取り消し → 削除の2段階）。生きている実績は納品の記録なので消せません");
        }
        const held = [
          ["支払の割当", Number(row.allocations ?? 0)],
          ["計算書の行", Number(row.statement_lines ?? 0)]
        ].filter(([, n]) => Number(n) > 0);
        if (held.length) {
          throw new DomainError("CONFLICT",
            "この実績を指しているものがあるので捨てられません："
            + held.map(([t, n]) => `${t} ${n} 件`).join("、") + "。取り消したままにしておいてください");
        }
        await client.query("DELETE FROM condition_events WHERE id = $1", [eventId]);
        await recordAudit(client, {
          actor, action: "condition.event.discard", targetType: "condition", targetId: conditionId,
          detail: { eventId, occurredOn: dateStr(row.occurred_on), reason: why }
        });
        return { deleted: true, eventId };
      });
    } catch (error) { throw translate(error); }
  }

  async void(conditionId: number, eventId: number, reason: string, actor: string) {
    const why = String(reason ?? "").trim();
    if (!why) throw new DomainError("VALIDATION", "取り消しの理由は必須です");
    try {
      return await inTransaction(this.database, async (client) => {
        const found = await client.query(
          `SELECT e.id, e.status, e.amount, e.document_id, d.document_no
             FROM condition_events e
             LEFT JOIN documents d ON d.id = e.document_id
            WHERE e.id = $1 AND e.condition_id IN (SELECT x.id FROM conditions x, conditions c WHERE c.id = $2 AND COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id))`, [eventId, conditionId]);
        const row = found.rows[0] as any;
        if (!row) throw new DomainError("NOT_FOUND", `実績 ${eventId} が見つかりません`);
        if (row.status === "void") {
          throw new DomainError("CONFLICT", "すでに取り消されています");
        }
        if (row.document_id) {
          // 計算書の金額はこの実績から出ている。片方だけ消すと食い違う。
          throw new DomainError("CONFLICT",
            `この実績は計算書 ${row.document_no ?? `#${row.document_id}`} から作られています。` +
            "取り消すなら計算書ごと無効にしてください");
        }
        // 支払が割り当たっている実績を消すと、支払が宙に浮く。先に支払を取り消す（画面はその場で取り消して続けられる）。
        const blocking = await blockingPayments(client, { eventIds: [eventId] });
        if (blocking.length) {
          throw new DomainError("CONFLICT",
            `この実績には支払 ${blocking.map((p) => p.paymentNo ?? `#${p.id}`).join("・")} が立っています。取り消すなら先にその支払を取り消してください`,
            { blockingPayments: blocking });
        }

        await client.query(
          "UPDATE condition_events SET status = 'void', note = $2 WHERE id = $1",
          [eventId, `取消：${why}`]);
        await recordAudit(client, {
          actor, action: "condition.event_void", targetType: "condition", targetId: conditionId,
          detail: { eventId, amount: Number(row.amount), reason: why }
        });
        return { voided: eventId };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 結びつけられるかだけ確かめる。書かない。
   *
   * 文書を発行してから紐づけに失敗すると、番号の振られた文書だけが残り、
   * 人は同じものをもう一度作ることになる。発行の前に弾く。
   *
   * heldBy を渡すと、その文書が持っている実績は「空いている」ものとして扱う。
   * 訂正版は前の版から実績を引き取るので、ここを塞ぐと差し替えのたびに
   * 元の文書を無効にする手間が要る（それが二重作業の原因だった）。
   */
  async assertLinkable(
    conditionId: number, eventIds: number[], heldBy?: number | Array<number | null> | null
  ): Promise<void> {
    const ids = [...new Set(eventIds.map((n) => Math.trunc(n)))].filter((n) => n > 0);
    if (!ids.length) return;
    // 訂正版は、元の文書（まとめて訂正する文書を含む）に結び付いた実績をそのまま受け取れる。
    const held = new Set((Array.isArray(heldBy) ? heldBy : [heldBy]).filter((n): n is number => n != null).map(Number));
    const rows = await this.database.query(
      `SELECT e.id, e.status,
              -- 無効にした文書に結びついたままの実績は、空いているものとして扱う。
              CASE WHEN d.status = 'void' THEN NULL ELSE e.document_id END AS document_id
         FROM condition_events e LEFT JOIN documents d ON d.id = e.document_id
        WHERE e.id = ANY($1::bigint[]) AND e.condition_id IN ${SERIES_IDS_SQL("$2")}`, [ids, conditionId]);
    const found = rows.rows as Array<{ id: number; status: string; document_id: number | null }>;
    if (found.length !== ids.length) {
      throw new DomainError("NOT_FOUND", "この条件に無い実績が混ざっています");
    }
    const voided = found.filter((r) => r.status !== "active");
    if (voided.length) {
      throw new DomainError("CONFLICT",
        `取り消し済みの実績は結びつけられません（#${voided.map((r) => r.id).join("・")}）`);
    }
    const taken = found.filter((r) => r.document_id !== null && !held.has(Number(r.document_id)));
    if (taken.length) {
      throw new DomainError("CONFLICT",
        `すでに別の文書に結びついている実績があります（#${taken.map((r) => r.id).join("・")}）。` +
        "その文書を訂正するか、無効にしてから結び直してください");
    }
  }

  /**
   * 結びつけを外す。
   *
   * 移行してきた文書を実績に結び直す作業では必ず取り違える。外せないと、
   * 間違えた瞬間にその実績は二度と正しい文書に結べなくなる（別の文書に
   * 取られている扱いになる）。直せる道を用意しておく。
   *
   * 外しても文書は変わらない。発行した紙の内容ではなく、
   * 「どの実績を指しているか」の索引を直すだけ。
   */
  async unlinkDocument(
    conditionId: number, eventIds: number[], documentId: number, actor: string
  ): Promise<{ unlinked: number }> {
    const ids = [...new Set(eventIds.map((n) => Math.trunc(n)))].filter((n) => n > 0);
    if (!ids.length) throw new DomainError("VALIDATION", "外す実績がありません");
    try {
      return await inTransaction(this.database, async (client) => {
        // 支払が立っている実績は外させない。
        //
        // 外すと、その検収書は実績ゼロの決定済み文書になり、支払は裏付けを
        // 失って宙に浮く。どちらも画面のどこにも出ないので、経理の段になって
        // 初めて気づく（実データで ¥88,000 の未払が1件そうなっていた。
        // 支払を立てた 14 分後に外されていた）。
        const held = await client.query(
          `SELECT DISTINCT COALESCE(y.payment_no, '#' || y.id::text) AS name, y.status
             FROM payment_allocations a
             JOIN payments y ON y.id = a.payment_id AND y.status <> 'canceled'
            WHERE a.event_id = ANY($1::bigint[])`, [ids]);
        const blockers = held.rows as Array<{ name: string; status: string }>;
        if (blockers.length) {
          throw new DomainError("CONFLICT",
            `この実績には支払（${blockers.map((b) => b.name).join("・")}）が立っています。`
            + "外すと検収書は実績ゼロになり、支払は裏付けを失います。"
            + "先にその支払を取り消してください",
            { blockingPayments: await blockingPayments(client, { eventIds: ids }) });
        }

        // いま見ている文書に結びついているものだけ外す。番号を取り違えたまま
        // 押しても、別の文書の紐づけには手が届かない。
        const updated = await client.query(
          `UPDATE condition_events SET document_id = NULL
            WHERE id = ANY($1::bigint[]) AND condition_id IN ${SERIES_IDS_SQL("$2")} AND document_id = $3`,
          [ids, conditionId, documentId]);
        const unlinked = updated.rowCount ?? 0;
        if (!unlinked) {
          throw new DomainError("CONFLICT",
            "その文書に結びついている実績がありません。画面を読み直してください");
        }
        await recordAudit(client, {
          actor, action: "condition.unlink_document", targetType: "condition",
          targetId: conditionId, detail: { documentId, eventIds: ids, unlinked }
        });
        return { unlinked };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 実績を条件ごとに分ける。1枚の検収書に、委託料と実費のように条件をまたいだ
   * 実績を載せるときの入口。結びつけは条件ごとに行うので、先に束を分ける。
   * 見つからない実績があれば止める（黙って落とすと、その回だけ検収書に載らない）。
   */
  /**
   * 条件 id → 系列（改訂の全版に共通の id）。
   * 文書に繋いだ条件は今の版、実績は旧版に付いたまま、ということが改訂のあとに
   * 起きる。id で突き合わせると「その条件はこの文書に繋がっていません」と
   * 弾いてしまうので、系列で比べる。
   */
  async seriesOf(conditionIds: number[]): Promise<Map<number, number>> {
    const ids = [...new Set(conditionIds.map((n) => Math.trunc(Number(n))))].filter((n) => n > 0);
    const out = new Map<number, number>();
    if (!ids.length) return out;
    const r = await this.database.query(
      "SELECT id, COALESCE(series_id, id) AS series FROM conditions WHERE id = ANY($1::bigint[])", [ids]);
    for (const row of r.rows as Array<{ id: number; series: number }>) out.set(Number(row.id), Number(row.series));
    return out;
  }

  async groupByCondition(eventIds: number[]): Promise<Map<number, number[]>> {
    const ids = [...new Set(eventIds.map((n) => Math.trunc(Number(n))))].filter((n) => n > 0);
    const out = new Map<number, number[]>();
    if (!ids.length) return out;
    const r = await this.database.query(
      "SELECT id, condition_id FROM condition_events WHERE id = ANY($1::bigint[])", [ids]);
    const rows = r.rows as Array<{ id: number; condition_id: number }>;
    if (rows.length !== ids.length) {
      const known = new Set(rows.map((x) => Number(x.id)));
      throw new DomainError("NOT_FOUND",
        `実績が見つかりません：${ids.filter((i) => !known.has(i)).join(", ")}`);
    }
    for (const row of rows) {
      const cid = Number(row.condition_id);
      out.set(cid, [...(out.get(cid) ?? []), Number(row.id)]);
    }
    return out;
  }

  /**
   * 実績を発行済み文書に結びつける。検収書・計算書がどの実績から出たかは
   * この列（condition_events.document_id）にしか無く、書く処理が無かったため
   * 「この検収書は何回目の分か」が追えなかった。
   *
   * 文書は発行済みのものだけを受ける。下書きに結ぶと、下書きを捨てたときに
   * 実績だけが宙に浮く。
   */
  async linkDocument(
    conditionId: number, eventIds: number[], documentId: number, actor: string
  ): Promise<{ linked: number; documentNo: string | null }> {
    const ids = [...new Set(eventIds.map((n) => Math.trunc(n)))].filter((n) => n > 0);
    if (!ids.length) throw new DomainError("VALIDATION", "結びつける実績がありません");
    try {
      return await inTransaction(this.database, async (client) => {
        const doc = await client.query(
          "SELECT id, document_no, status FROM documents WHERE id = $1", [documentId]);
        const document = doc.rows[0] as
          { document_no: string | null; status: string } | undefined;
        if (!document) throw new DomainError("NOT_FOUND", `文書 ${documentId} が見つかりません`);
        if (document.status !== "issued") {
          throw new DomainError("CONFLICT", "発行済みの文書にだけ実績を結びつけられます");
        }

        const rows = await client.query(
          `SELECT e.id, e.status,
              -- 無効にした文書に結びついたままの実績は、空いているものとして扱う。
              CASE WHEN d.status = 'void' THEN NULL ELSE e.document_id END AS document_id
         FROM condition_events e LEFT JOIN documents d ON d.id = e.document_id
        WHERE e.id = ANY($1::bigint[]) AND e.condition_id IN ${SERIES_IDS_SQL("$2")}`, [ids, conditionId]);
        const found = rows.rows as Array<{ id: number; status: string; document_id: number | null }>;
        if (found.length !== ids.length) {
          throw new DomainError("NOT_FOUND", "この条件に無い実績が混ざっています");
        }
        const voided = found.filter((r) => r.status !== "active");
        if (voided.length) {
          throw new DomainError("CONFLICT",
            `取り消し済みの実績は結びつけられません（#${voided.map((r) => r.id).join("・")}）`);
        }
        // bigint は文字列で返る。数に揃えないと "7" !== 7 で、この文書自身が
        // 結んだ実績まで「別の文書のもの」と読んでしまう
        // （訂正版の発行で実績を移したあと、ここで必ず弾かれていた）。
        const taken = found.filter((r) =>
          r.document_id !== null && Number(r.document_id) !== Number(documentId));
        if (taken.length) {
          throw new DomainError("CONFLICT",
            `すでに別の文書に結びついている実績があります（#${taken.map((r) => r.id).join("・")}）。` +
            "作り直すなら、先にその文書を無効にしてください");
        }

        const updated = await client.query(
          `UPDATE condition_events SET document_id = $3
            WHERE id = ANY($1::bigint[]) AND condition_id IN ${SERIES_IDS_SQL("$2")}
              AND (document_id IS NULL
                   OR document_id IN (SELECT x.id FROM documents x WHERE x.status = 'void'))`,
          [ids, conditionId, documentId]);

        const linked = updated.rowCount ?? 0;
        // 何も動いていないなら記録しない。すでに全部この文書を指している
        // （訂正版の発行で移ってきた）ときに linked:0 の行が積もると、
        // 履歴を読む側が「結びつけに失敗した」と誤読する。
        if (linked) {
          await recordAudit(client, {
            actor, action: "condition.link_document", targetType: "condition",
            targetId: conditionId,
            detail: { documentId, documentNo: document.document_no, eventIds: ids, linked }
          });
        }
        return { linked, documentNo: document.document_no };
      });
    } catch (error) { throw translate(error); }
  }
}

/**
 * 業務委託のロイヤリティ型（レベニューシェア）の 1 回分。純粋関数（画面の試算・検収書の根拠の行と同じ式）。
 *
 *   売上   ＝ 入れた売上。無ければ 基準価格 × 個数（両方入れたら合っていること）
 *   報酬   ＝（売上 − 控除）× 料率　　四捨五入（利用許諾料と同じ丸め）
 *   初回の算定だけ、そこからイニシャル（固定額）を引いた残額（マイナスなら 0）
 *
 * 報酬の額は人に入れさせない（紙の式と実績の数字が食い違う）。入れてきたら、式の結果と合っているときだけ通す。
 */
export function revenueShareAmount(input: {
  unitAmount: number | null; quantity: number | null; grossAmount: number | null;
  deductions: number; ratePpm: number | null; amount?: number | null;
  /** 初回の算定で差し引くイニシャル（固定額）。2 回目以降は 0。残額がマイナスなら 0（払い戻しはしない）。 */
  initialOffset?: number | null;
}): { gross: number; amount: number } {
  if (input.ratePpm === null || input.ratePpm === undefined) {
    throw new DomainError("VALIDATION", "料率がありません。条件明細に料率を入れるか、この回の料率を入れてください");
  }
  const byUnit = input.unitAmount !== null && input.quantity !== null
    ? Math.round(input.unitAmount * input.quantity) : null;
  const given = input.grossAmount === null || input.grossAmount === undefined ? null : Math.round(input.grossAmount);
  if (given !== null && byUnit !== null && given !== byUnit) {
    throw new DomainError("VALIDATION", `基準価格 ${input.unitAmount} × 個数 ${input.quantity} = ${byUnit} が売上 ${given} と合いません`);
  }
  const gross = given ?? byUnit;
  if (gross === null) throw new DomainError("VALIDATION", "売上か、基準価格と個数を入れてください");
  if (input.deductions < 0 || input.deductions > gross) throw new DomainError("VALIDATION", "控除は 0 以上、売上以下で入れてください");
  const share = roundRoyalty(((gross - input.deductions) * ppmToPct(input.ratePpm)) / 100);
  const amount = Math.max(0, share - Math.max(0, Math.round(input.initialOffset ?? 0)));
  if (input.amount && Math.round(input.amount) !== amount) {
    throw new DomainError("VALIDATION",
      `報酬の額 ${Math.round(input.amount)} が（売上 ${gross} − 控除 ${input.deductions}）× 料率${input.initialOffset ? ` − イニシャル ${input.initialOffset}` : ""} = ${amount} と合いません`);
  }
  return { gross, amount };
}
