import type { Queryable } from "../core/db.js";
import { str } from "../core/db.js";
import { translate } from "../core/errors.js";

/**
 * 作品台帳の「経過」：この作品で起きたことを時系列に（監査記録 audit_events から）。
 *
 * 作品そのもの・作品に付いた条件（無効にしたものも）・その条件を載せた文書・その条件に立った支払・計算書の記録を拾う。
 * 画面の描き直しや保存（document.html・store など）は経過にしないので、ここに名前のある操作だけを出す。
 */
export type TimelineKind = "work" | "condition" | "document" | "payment" | "statement";
export interface TimelineItem {
  id: number;
  at: string;
  actor: string;
  action: string;
  kind: TimelineKind;
  label: string;
  /** 何についての記録か（条件番号・文書番号・支払番号）。 */
  refId: number | null;
  refNo: string | null;
  refName: string | null;
  note: string | null;
}

const LABELS: Record<string, string> = {
  "work.create": "作品を登録", "work.update": "作品を直した", "work.rename": "題名を変えた", "work.title": "題名を変えた",
  "work.credit": "クレジット表記を登録", "work.credit_remove": "クレジット表記を外した",
  "work.add_part": "パートを足した", "work.remove_part": "パートを外した", "work.set_sources": "原作の繋がりを直した",
  "work.merge": "別の作品に統合", "work.merge_in": "別の作品をこの作品に統合", "work.unmerge": "統合を取り消した",
  "work.archive": "作品を終了にした",
  "condition.create": "条件を登録", "condition.update": "条件を直した", "condition.rename": "条件の名前を変えた",
  "condition.void": "条件を無効にした", "condition.unvoid": "条件の無効を取り消した", "condition.close": "条件を終えた",
  "condition.archive": "条件を片付けた", "condition.assign_work": "条件をこの作品に付けた",
  "condition.replace_shares": "取り分を変えた", "condition.apply_revision": "条件を改訂した",
  "condition.event_add": "実績を登録", "condition.event_amend": "実績を直した", "condition.event.discard": "実績を取り消した",
  "condition.link_document": "文書を繋いだ", "condition.unlink_document": "文書を外した",
  "document.draft": "下書きを作った", "document.issue": "決定した", "document.reissue": "訂正版を決定した",
  "document.supersede": "訂正版に差し替えた", "document.void": "無効にした", "document.unvoid": "無効を取り消した",
  "document.import": "外で作った文書を登録した", "document.discard": "下書きを破棄した",
  "gmail.review": "担当者確認のメールを送った", "gmail.party_check": "相手方に内容確認のメールを送った",
  "document.confirmed": "相手方の確認を記録した",
  "gmail.send": "メールで送付した", "cloudsign.send": "CloudSign で署名を依頼した",
  "document.sent_manual": "送付を記録した", "document.send_cleared": "送付の記録を取り消した",
  "document.received": "受領を記録した", "document.receipt_cleared": "受領の記録を取り消した",
  "document.step_skipped": "送付の工程を飛ばした",
  "payment.create": "支払を立てた", "payment.amend": "支払を直した", "payment.paid": "支払った",
  "payment.cancel": "支払を取り消した", "payment.due_on": "支払期日を変えた",
  "royalty.finalize": "許諾料の計算書を確定した"
};
export const TIMELINE_ACTIONS = [...Object.keys(LABELS), "cloudsign.applied"];

const SENT_VIA: Record<string, string> = { post: "郵送", hand: "手渡し", email_other: "別のメール", past: "過去分", other: "その他", gmail: "メール", cloudsign: "CloudSign" };

/** 経過の行の言葉。出さない記録は null。 */
export function timelineLabel(action: string, detail: Record<string, unknown> = {}): { label: string; note: string | null } | null {
  if (action === "cloudsign.applied") {
    const status = String(detail.status ?? "");
    if (status === "executed") return { label: "CloudSign で締結した（署名がそろった）", note: null };
    if (status === "sent") return { label: "CloudSign で送付された", note: null };
    if (status === "unsent") return { label: "CloudSign の送付が取り消された", note: null };
    return null;
  }
  const label = LABELS[action];
  if (!label) return null;
  const reason = typeof detail.reason === "string" && detail.reason.trim() ? detail.reason.trim() : null;
  const via = typeof detail.via === "string" ? SENT_VIA[detail.via] ?? null : null;
  const step = action === "document.step_skipped" && typeof detail.step === "string" ? detail.step : null;
  return { label, note: reason ?? (action === "document.sent_manual" || action === "document.received" ? via : step) };
}

const KINDS: TimelineKind[] = ["work", "condition", "document", "payment", "statement"];

export class WorkTimelineService {
  constructor(private readonly database: Queryable) {}

  async forWork(workId: number, opts: { before?: number | null; limit?: number; kind?: TimelineKind | null } = {}): Promise<{ items: TimelineItem[]; more: boolean; nextBefore: number | null }> {
    const limit = Math.min(Math.max(opts.limit ?? 100, 1), 300);
    try {
      const r = await this.database.query(
        `WITH wc AS (SELECT id FROM conditions WHERE work_id = $1),
              wd AS (SELECT DISTINCT dc.document_id AS id FROM document_conditions dc JOIN wc ON wc.id = dc.condition_id),
              wp AS (SELECT DISTINCT a.payment_id AS id FROM payment_allocations a JOIN wc ON wc.id = a.condition_id),
              ws AS (SELECT s.id FROM statements s JOIN wc ON wc.id = s.condition_id)
         SELECT a.id, a.occurred_at, a.actor, a.action, a.target_type, a.target_id, a.detail,
                CASE a.target_type WHEN 'condition' THEN c.condition_no WHEN 'document' THEN d.document_no
                                   WHEN 'payment' THEN p.payment_no WHEN 'statement' THEN sd.document_no END AS ref_no,
                CASE a.target_type WHEN 'condition' THEN concat_ws(' ', c.name, cp.name)
                                   WHEN 'document' THEN COALESCE(t.label, t.template_key)
                                   WHEN 'payment' THEN pp.name WHEN 'statement' THEN '許諾料の計算書' END AS ref_name,
                CASE a.target_type WHEN 'statement' THEN st.document_id END AS statement_document_id
           FROM audit_events a
           LEFT JOIN conditions c ON a.target_type = 'condition' AND c.id = a.target_id
           LEFT JOIN parties cp ON cp.id = c.counterparty_id
           LEFT JOIN documents d ON a.target_type = 'document' AND d.id = a.target_id
           LEFT JOIN document_template_versions v ON v.id = d.template_version_id
           LEFT JOIN document_templates t ON t.id = v.template_id
           LEFT JOIN payments p ON a.target_type = 'payment' AND p.id = a.target_id
           LEFT JOIN parties pp ON pp.id = p.party_id
           LEFT JOIN statements st ON a.target_type = 'statement' AND st.id = a.target_id
           LEFT JOIN documents sd ON sd.id = st.document_id
          WHERE a.action = ANY($2::text[])
            AND ((a.target_type = 'work' AND a.target_id = $1)
              OR (a.target_type = 'condition' AND a.target_id IN (SELECT id FROM wc))
              OR (a.target_type = 'document' AND a.target_id IN (SELECT id FROM wd))
              OR (a.target_type = 'payment' AND a.target_id IN (SELECT id FROM wp))
              OR (a.target_type = 'statement' AND a.target_id IN (SELECT id FROM ws)))
            AND ($3::bigint IS NULL OR a.id < $3)
            AND ($4::text IS NULL OR a.target_type = $4)
          ORDER BY a.id DESC
          LIMIT $5`,
        [workId, TIMELINE_ACTIONS, opts.before ?? null, opts.kind ?? null, limit + 1]);
      const rows = r.rows as Array<Record<string, any>>;
      const items: TimelineItem[] = [];
      for (const row of rows.slice(0, limit)) {
        const kind = String(row.target_type) as TimelineKind;
        if (!KINDS.includes(kind)) continue;
        const text = timelineLabel(String(row.action), (row.detail ?? {}) as Record<string, unknown>);
        if (!text) continue;
        items.push({
          id: Number(row.id), at: new Date(String(row.occurred_at)).toISOString(), actor: String(row.actor ?? ""),
          action: String(row.action), kind, label: text.label, note: text.note,
          // 計算書は文書（計算書の PDF）を開く。
          refId: kind === "statement" ? (row.statement_document_id === null ? null : Number(row.statement_document_id))
            : row.target_id === null ? null : Number(row.target_id),
          refNo: str(row.ref_no), refName: str(row.ref_name)
        });
      }
      const last = rows.slice(0, limit).at(-1);
      return { items, more: rows.length > limit, nextBefore: last ? Number(last.id) : null };
    } catch (error) { throw translate(error); }
  }
}
