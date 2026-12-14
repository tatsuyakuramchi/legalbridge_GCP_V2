import { dateStr, int, str, type Queryable } from "../core/db.js";

/**
 * 遅延損害金。支払が支払期日に遅れた分を、検収書（支払通知）の行として足して清算する。
 *
 *   遅延損害金 = 元本 × 年率 × 遅れた日数 ÷ 365（円未満切り捨て）
 *   元本       … 遅れた支払の額（税抜。消費税は含めない）
 *   遅れた日数 … 支払期日の翌日から、実際に払った日（未払いなら払う予定の日）まで
 *   年率       … 取適法・フリーランス法の取引は 14.6%、それ以外は 3%（法定利率）。基本契約 v5 の条文と同じ
 *
 * 行は検収書の手入力 late_fees に持つ（どの検収書にも任意に足せる。訂正版でも引き継ぐ）。
 * 決定すると、行が遅延損害金（kind = late_interest）の条件明細になり、実績と支払が立つ（経費と同じ流れ。
 * settlement-conditions.ts）。消費税はかけず（tax_category = exempt）、源泉徴収もしない。
 * 額は行の元本・日付・年率から毎回計算し直す（手で額を打たせない）。
 */

/** 検収書の手入力の欄の名前。 */
export const LATE_FEES_FIELD = "late_fees";

/** 取適法・フリーランス法の取引の年率（%）。 */
export const LATE_RATE_ACT = 14.6;
/** それ以外の取引の年率（%。民法の法定利率）。 */
export const LATE_RATE_CIVIL = 3;
export const LATE_RATES = [LATE_RATE_ACT, LATE_RATE_CIVIL] as const;

type Row = Record<string, unknown>;
const DAY = 24 * 60 * 60 * 1000;
const iso = (v: unknown): string | null => {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v ?? "").trim());
  return m ? m[1]! : null;
};
const toUtc = (d: string): number => Date.parse(`${d}T00:00:00Z`);
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const n = Number(String(v).replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) ? n : null;
};

/** 遅れた日数（支払期日の翌日から終わりの日まで。遅れていなければ 0）。 */
export function lateDays(dueOn: unknown, endOn: unknown): number {
  const due = iso(dueOn); const end = iso(endOn);
  if (!due || !end) return 0;
  return Math.max(0, Math.round((toUtc(end) - toUtc(due)) / DAY));
}

/** 遅延損害金の額（円未満切り捨て）。年率は 0.001% 刻みで扱う（14.6 を浮動小数で掛けない）。 */
export function lateInterestAmount(principal: number, ratePct: number, days: number): number {
  if (!(principal > 0) || !(ratePct > 0) || !(days > 0)) return 0;
  const milli = Math.round(ratePct * 1000); // 14.6% → 14600
  return Math.floor((Math.round(principal) * milli * days) / (365 * 100 * 1000));
}

export interface LateFeeRow {
  condition_id?: number | null;
  late_name: string;
  payment_id: number | null;
  payment_no: string | null;
  /** 元の支払の発注番号（相手に分かる番号。紙・条件名・経理の支払内容はこれで出す。支払番号は社内の番号なので出さない）。 */
  order_no: string | null;
  principal: number;
  due_on: string | null;
  end_on: string | null;
  /** 終わりの日が実際の支払日でない（未払いで、払う予定の日まで数えた）。 */
  unpaid: boolean;
  days: number;
  rate_pct: number;
  amount: number;
  /** 紙の品目の下に出す根拠。 */
  basis: string;
  remarks: string | null;
}

const yen = (n: number) => Math.round(n).toLocaleString("ja-JP");
const jp = (d: string | null) => {
  const m = d ? /^(\d{4})-(\d{2})-(\d{2})/.exec(d) : null;
  return m ? `${Number(m[1])}/${Number(m[2])}/${Number(m[3])}` : "—";
};
const rateStr = (r: number) => `${Number(r.toFixed(3))}%`;

/** 行を計算し直す（元本・日付・年率から日数と額。根拠の文字も）。紙・合計・決定は必ずこれを通す。 */
export function normalizeLateRow(row: Row): LateFeeRow {
  const principal = Math.max(0, Math.round(num(row.principal) ?? 0));
  const rate = num(row.rate_pct) ?? LATE_RATE_ACT;
  const due = iso(row.due_on);
  const end = iso(row.end_on);
  const days = lateDays(due, end);
  const amount = lateInterestAmount(principal, rate, days);
  const unpaid = row.unpaid === true || row.unpaid === "true";
  const no = str(row.payment_no) ?? null;
  const orderNo = str(row.order_no) ?? null;
  return {
    condition_id: int(row.condition_id) ?? null,
    late_name: String(row.late_name ?? "").trim() || "遅延損害金",
    payment_id: int(row.payment_id) ?? null,
    payment_no: no, order_no: orderNo,
    principal, due_on: due, end_on: end, unpaid, days, rate_pct: rate, amount,
    basis: `${orderNo ? `発注番号 ${orderNo}　` : ""}元本 ${yen(principal)}円 × 年${rateStr(rate)} × ${days}日 ÷ 365`
      + `（支払期日 ${jp(due)} → ${unpaid ? "支払予定日" : "支払日"} ${jp(end)}）`,
    remarks: str(row.remarks) ?? null
  };
}

export const lateRowsOf = (v: unknown): LateFeeRow[] =>
  (Array.isArray(v) ? v : []).filter((x): x is Row => Boolean(x) && typeof x === "object").map(normalizeLateRow)
    .filter((r) => r.amount > 0 || r.condition_id);

/** 遅延損害金の合計（紙の合計・お支払額に足す。税はかけない）。 */
export const lateFeesTotal = (v: unknown): number => lateRowsOf(v).reduce((s, r) => s + r.amount, 0);

/** 繋がっている遅延損害金の条件 → 行の種（訂正版・作り直しで同じ行として戻す）。元本と日付は条件の控えから。 */
export function lateFeeLinesFrom(conditions: Array<Record<string, any>>): Row[] {
  return conditions.filter((c) => c.kind === "late_interest").map((c) => {
    const memo = parseLateMemo(c.notes);
    return { condition_id: c.id, late_name: c.name ?? "遅延損害金", ...memo, remarks: "" };
  });
}

/** 条件の備考に控える計算の元（次に開いたときに行を組み直せるように）。 */
export function lateMemo(r: LateFeeRow): string {
  return `遅延損害金｜payment=${r.payment_id ?? ""}｜no=${r.payment_no ?? ""}｜order=${r.order_no ?? ""}｜principal=${r.principal}｜due=${r.due_on ?? ""}`
    + `｜end=${r.end_on ?? ""}｜rate=${r.rate_pct}｜unpaid=${r.unpaid ? 1 : 0}`;
}
export function parseLateMemo(notes: unknown): Row {
  const out: Row = {};
  for (const part of String(notes ?? "").split("｜")) {
    const m = /^(\w+)=(.*)$/.exec(part.trim());
    if (!m) continue;
    const [, k, v] = m;
    if (k === "payment") out.payment_id = int(v) ?? null;
    else if (k === "no") out.payment_no = v || null;
    else if (k === "order") out.order_no = v || null;
    else if (k === "principal") out.principal = Number(v) || 0;
    else if (k === "due") out.due_on = v || null;
    else if (k === "end") out.end_on = v || null;
    else if (k === "rate") out.rate_pct = Number(v) || LATE_RATE_ACT;
    else if (k === "unpaid") out.unpaid = v === "1";
  }
  return out;
}

export interface LateCandidate {
  paymentId: number; paymentNo: string | null; status: string;
  /** 発注番号（条件に控えた番号 → その条件から出した発注書の番号）。分からなければ null。 */
  orderNo: string | null;
  dueOn: string; paidOn: string | null;
  /** 元本（税抜）。 */
  principal: number;
  /** 終わりの日（支払日。未払いなら asOf）。 */
  endOn: string; unpaid: boolean; days: number;
  /** 年率の初期値と、そのわけ。 */
  ratePct: number; rateReason: string;
  amount: number;
  conditions: string[];
  /** この支払の遅延損害金をすでに載せた決定済みの文書。 */
  claimedIn: string[];
}

/**
 * 相手先の遅れた支払（当社が払う側）。払った日が期日より後のもの、または未払いのまま期日を過ぎたもの。
 * 未払いは asOf（検収書のお支払予定日。無ければ今日）まで数える。
 */
export async function lateCandidates(
  q: Queryable, partyId: number, asOf: string, excludeDocumentId: number | null = null
): Promise<LateCandidate[]> {
  const party = (await q.query("SELECT kind FROM parties WHERE id = $1", [partyId])).rows[0] as { kind?: string } | undefined;
  const rows = (await q.query(
    `SELECT p.id, p.payment_no, p.status, p.amount, p.tax_amount,
            to_char(p.due_on, 'YYYY-MM-DD') AS due_on, to_char(p.paid_on, 'YYYY-MM-DD') AS paid_on,
            (SELECT array_agg(DISTINCT c.name ORDER BY c.name) FROM payment_allocations al JOIN conditions c ON c.id = al.condition_id
              WHERE al.payment_id = p.id AND c.kind <> 'late_interest') AS names,
            (SELECT string_agg(DISTINCT btrim(c.order_no), '・') FROM payment_allocations al JOIN conditions c ON c.id = al.condition_id
              WHERE al.payment_id = p.id AND c.kind <> 'late_interest' AND btrim(COALESCE(c.order_no, '')) <> '') AS cond_order_no,
            (SELECT string_agg(DISTINCT regexp_replace(d.document_no, '-R[0-9]+$', ''), '・')
               FROM payment_allocations al
               JOIN document_conditions dc ON dc.condition_id = al.condition_id
               JOIN documents d ON d.id = dc.document_id
               JOIN document_template_versions tv ON tv.id = d.template_version_id
               JOIN document_templates t ON t.id = tv.template_id
              WHERE al.payment_id = p.id AND t.template_key IN ('purchase_order', 'intl_purchase_order')
                AND d.status NOT IN ('draft', 'void', 'superseded') AND d.document_no IS NOT NULL) AS doc_order_no,
            (SELECT bool_or(c.kind = 'late_interest') FROM payment_allocations al JOIN conditions c ON c.id = al.condition_id
              WHERE al.payment_id = p.id) AS is_late_fee
       FROM payments p
      WHERE p.party_id = $1 AND p.direction = 'out' AND p.status <> 'canceled' AND p.due_on IS NOT NULL
        AND ((p.status = 'paid' AND p.paid_on > p.due_on) OR (p.status <> 'paid' AND p.due_on < $2::date))
      ORDER BY p.due_on, p.id`, [partyId, asOf])).rows as Array<Record<string, unknown>>;
  // 決定済みの文書（無効・差し替え済みを除く）に載った遅延損害金の行。
  const claimed = (await q.query(
    `SELECT d.id, d.document_no, x.value AS row
       FROM documents d CROSS JOIN LATERAL jsonb_array_elements(
              CASE WHEN jsonb_typeof(d.manual_inputs -> 'late_fees') = 'array' THEN d.manual_inputs -> 'late_fees' ELSE '[]'::jsonb END) x
      WHERE d.status NOT IN ('draft', 'void', 'superseded')
        -- この下書きと、訂正版なら訂正元（同じ行を引き継いでいる）は除く。
        AND ($1::bigint IS NULL OR (d.id <> $1
             AND d.id IS DISTINCT FROM (SELECT s.supersedes_id FROM documents s WHERE s.id = $1)))`,
    [excludeDocumentId])).rows as Array<{ document_no: string | null; row: Row }>;
  // 取適法・フリーランス法：個人はフリーランス法、法人は取適法を既定にする（発注書の「適用される法令」と同じ仮置き）。
  // 相手が大企業などで、どちらも適用されない取引は 3% に直す。
  const rateReason = String(party?.kind ?? "") === "individual" ? "フリーランス法（個人）" : "取適法（法人。適用されない取引なら 3% に）";
  return rows.filter((r) => r.is_late_fee !== true).map((r) => {
    const paidOn = dateStr(r.paid_on) ?? null;
    const unpaid = String(r.status) !== "paid";
    const endOn = unpaid ? asOf : paidOn!;
    const principal = Number(r.amount ?? 0); // 税抜（消費税 tax_amount は含めない）
    const days = lateDays(r.due_on, endOn);
    const id = Number(r.id);
    return {
      paymentId: id, paymentNo: str(r.payment_no) ?? null, status: String(r.status),
      // 相手の発注書の番号（条件に控えたもの）が先。無ければ当社が出した発注書の番号。
      orderNo: str(r.cond_order_no) ?? str(r.doc_order_no) ?? null,
      dueOn: String(r.due_on), paidOn, principal, endOn, unpaid, days,
      ratePct: LATE_RATE_ACT, rateReason,
      amount: lateInterestAmount(principal, LATE_RATE_ACT, days),
      conditions: Array.isArray(r.names) ? (r.names as string[]) : [],
      claimedIn: claimed.filter((c) => int((c.row ?? {}).payment_id) === id).map((c) => c.document_no ?? "（番号なし）")
    };
  }).filter((c) => c.days > 0);
}
