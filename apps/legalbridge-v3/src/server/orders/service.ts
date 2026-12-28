import { seriesOptionsFor } from "../conditions/series-options.js";
import { isAutoInLieuTerms } from "../conditions/royalty-in-lieu.js";
import { type Queryable, type Transactable, inTransaction, int, str } from "../core/db.js";
import { DomainError, translate } from "../core/errors.js";
import { recordAudit } from "../core/audit.js";
import { blockingPayments } from "../payments/blocking.js";
import { currentYearInTokyo, formatDocumentNumber, nextSequence, normalizePrefix } from "../documents/numbering.js";
import type { DocumentIssueService, DraftInput, IssuedDocument } from "../documents/issue-service.js";
import { ConditionEventService } from "../conditions/event-service.js";
import { contractFormJa } from "../conditions/contract-form.js";
import { toMajor } from "../documents/context-repository.js";
import { NotificationService } from "../notifications/service.js";
import { ORDER_ALERT_KEY, readOrderAlertSettings } from "../ops/order-alert-settings.js";
import { deemedCandidates, recordReceipt, type ReceiptResult } from "./receipt.js";
import { ledgerToCondition } from "./sync.js";
import { NoPageFit, pageFitMessage, type PageFit, type PageFitChecker } from "../documents/page-fit-core.js";
import { dailyTaskSql } from "../matters/light.js";
import {
  blockersOf, classify, KIND_LABEL, ORDER_FIELDS, supplementOnlyItems, supplementsOnly, lineFieldOf, orderFieldOf, orderInputs, orderOpenOf, orderSnapshotValues, overlayLines, revisionPaper,
  snapshotOf, withMarks, CHANGE_CATEGORIES, type RevisionPaper,
  type Blocker, type Classification, type FieldRow, type FieldState, type OrderSnapshot, dateEn
} from "./ledger.js";

/**
 * 発注台帳（docs/v3-outsourcing-orders.md）。
 *
 * 台帳が正本で、発注書はその時点の写し。欄の値と未定事項を積み上げ、どの段階でも
 * 「いま発行すると」を出せる。発行は文書の作成・発行（documents/issue-service.ts）をそのまま使い、
 * 明細の行に台帳の欄（値・未定・印）を重ねて渡す。
 *
 * いまの段階（§15 の 2）で出せるのは第 1 版（暫定版・発注書）だけ。補充・変更は判定まで出し、
 * 書面は次の段階で開く（判定の結果は「いま発行すると」に出る）。
 */

/** 海外向け（英文）の発注書のひな形。台帳の intl が立っているときに使う（289）。 */
const INTL_ORDER_TEMPLATE = "intl_purchase_order";

export type OrderStyle = "evolving" | "fixed";
export type OrderState = "drafting" | "active" | "closed" | "void";
export type OrderEventType =
  | "submission" | "confirm" | "extend" | "change_request" | "consult_request" | "final_notice" | "deemed_receipt" | "issue" | "note";

/** 法務が手で入れる経過（発行・みなし受領はシステムが入れる）。 */
export const MANUAL_EVENT_TYPES: OrderEventType[] =
  ["submission", "change_request", "consult_request", "final_notice", "note"];

export const EVENT_LABEL: Record<OrderEventType, string> = {
  submission: "提出", confirm: "確定", extend: "延長", change_request: "変更の求め",
  consult_request: "協議の申出", final_notice: "校了の通知", deemed_receipt: "みなし受領", issue: "発行", note: "記録"
};

export interface OrderSummary {
  id: number;
  orderNo: string;
  title: string;
  style: OrderStyle;
  state: OrderState;
  counterparty: { id: number; name: string } | null;
  matterId: number | null;
  lineCount: number;
  openCount: number;
  /** 未定の欄でいちばん近い予定日。 */
  nextDue: string | null;
  revisions: number;
  updatedAt: string;
  /**
   * 海外向け（289）。紙は英文の発注書（ひな形 intl_purchase_order）で出る。台帳の欄・未定の事項・補充と変更の判定は国内と同じ。
   * 289 を当てる前の環境では false。
   */
  intl: boolean;
}

export interface OrderLine {
  conditionId: number;
  lineNo: number;
  conditionNo: string | null;
  name: string;
  kind: string | null;
  status: string | null;
  /** 条件の通貨。受領の額（最小通貨単位）を画面に出すときに使う。 */
  currency: string;
  /** 品目（条件）に結び付いた作品。台帳の明細の表で付け替えられる。 */
  work: { id: number; title: string; code: string | null } | null;
}

export interface OrderEvent {
  id: number;
  conditionId: number | null;
  type: OrderEventType;
  label: string;
  occurredOn: string;
  actor: string | null;
  via: string;
  detail: Record<string, unknown>;
  status: "active" | "void";
}

export interface OrderRevision {
  documentId: number;
  documentNo: string | null;
  revisionNo: number;
  revisionKind: string;
  status: string;
  issuedAt: string | null;
}

/** 発注の種類（230）。 */
export type OrderKind = "standard" | "director";

export interface OrderDetail extends OrderSummary {
  agreementId: number | null;
  contactEmail: string | null;
  matter: { id: number; title: string; matterNo: string | null } | null;
  /** 発注者の担当者（社員）。紙の発注者欄の担当。 */
  contactStaff: { id: number; name: string; email: string | null; department: string | null } | null;
  directorRule: string | null;
  createdAt: string;
  createdBy: string | null;
  lines: OrderLine[];
  fields: Array<FieldRow & { source: string; extendedCount: number; updatedAt: string | null; updatedBy: string | null }>;
  events: OrderEvent[];
  revisionList: OrderRevision[];
  /** メールの CC から拾った提出の候補（確かめ待ち。228）。 */
  mailCandidates: MailCandidate[];
  /** 発注の種類：standard 通常／director 外部ディレクターへの発注（230。前の環境では standard）。 */
  kind: OrderKind;
  /** 差し替え元の発注書（既存の発注書から起こした台帳。230）。第 1 版に「改めて明示し、これに代わる」旨を書く。 */
  /** もとの発注書。documentId が null なら番号だけの引用（システムに文書が無い・文書の中身は読まない）。 */
  supersedes: { documentId: number | null; documentNo: string | null; issuedOn: string | null } | null;
  /** 外の道具（GAS の発注書ツール）から取り込んだ台帳（285）。紙は外で出しているので、アプリからは発行しない。 */
  source: { system: string; url: string | null; revision: number | null; state: string | null } | null;
}

/** メールから拾った提出の候補（orders/mail-candidates.ts）。 */
export interface MailCandidate {
  id: number;
  fromEmail: string | null;
  fromName: string | null;
  subject: string;
  excerpt: string;
  receivedAt: string | null;
  attachments: Array<{ filename: string; mimeType: string }>;
  links: string[];
  guessConditionId: number | null;
}

export interface OrderOutlook {
  kind: Classification["kind"];
  kindLabel: string;
  /** 差分から自動で決まる書面の種類（人が選ぶ前）。kind は選んだ後のもの。 */
  autoKind: Classification["kind"];
  /** 選んだ書面の出し方（auto＝差分のとおり）。 */
  paperKind: PaperKind;
  /** 選べる出し方。変更（受注者の承諾が要る事項）を含むときは補充だけにはできない。 */
  paperChoices: Array<{ key: PaperKind; label: string; note: string }>;
  /** 発行を止めている欄（空欄にできない欄・未定の書き方）。 */
  blockers: Blocker[];
  /** テンプレートの必須の未入力（文書の束縛が見つけたもの）。 */
  missing: string[];
  /** 紙に出る未定の欄の数・印（確定・延長・変更）。 */
  openCount: number;
  marks: Classification["marks"];
  changes: Classification["changes"];
  /** 発行できるか（止める欄が無い。変更は区分と理由を入れれば）。 */
  canIssue: boolean;
  /** 変更の書面になる（変更・補充と変更が混ざる）。発行のときに変更の区分・理由・費用の扱いを入れる。 */
  needsChangeInput: boolean;
  changeCategories: Array<{ key: string; label: string }>;
  /** 補充・変更の書面の 1 ページ目に出す中身。 */
  paper: RevisionPaper | null;
  /** 発行できない理由（段階・差分なし・止める欄）。 */
  reason: string | null;
  /** 明細の行（台帳を重ねたもの）。画面の「明細」タブが紙と同じ値を出すのに使う。 */
  lines: Array<Record<string, unknown>>;
  /** 明細の額の通貨（先頭の条件の通貨。紙の通貨コードと同じ）。 */
  currency: string;
  html: string | null;
  /** 紙に自動で入る特約（初版の利用許諾料の発注）。台帳の「本件業務の特約」はこの後に続く。無ければ空。 */
  autoSpecialTerms: string;
  /** 1 ページ目の高さ（r7。署名欄が下端に収まるか）。測れなければ null。 */
  pageFit: PageFit | null;
  nextRevisionNo: number;
  nextDocumentNo: string;
}

type Row = Record<string, any>;
const dateOnly = (v: unknown): string | null => {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
};
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v ?? ""));
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

/** 版の書類番号。第 1 版は発注番号そのもの、第 2 版から枝番（ARC-PO-2026-0091-v2）。訂正版の -R2 とは別。 */
export const revisionDocumentNo = (orderNo: string, revisionNo: number): string =>
  revisionNo <= 1 ? orderNo : `${orderNo}-v${revisionNo}`;

export class OrdersService {
  private readonly events: ConditionEventService;
  constructor(private readonly database: Transactable, private readonly documents: DocumentIssueService,
              /** 1 ページ目が収まるかを測る（documents/page-fit.ts）。PDF を描かない環境では測らない。 */
              private readonly pageFit: PageFitChecker = new NoPageFit()) {
    this.events = new ConditionEventService(database);
  }

  /** 1 ページ目の高さ。測れなければ null（発行は止めない）。 */
  /**
   * 紙のプレビューと 1 ページ目の収まり。収まらなければ、1 ページ目を詰めて（_compact）組み直す（2026-12-04）。
   * 詰めて収まれば、draft の手入力に _compact を残す（発行する本文も詰めたものになる）。
   */
  private async fittedPreview(draft: DraftInput) {
    let preview = await this.documents.preview(draft);
    let fit = await this.fitOf(preview.html);
    if (fit?.overflow) {
      const tight: DraftInput = { ...draft, manualInputs: { ...(draft.manualInputs ?? {}), _compact: true } };
      const p2 = await this.documents.preview(tight);
      const f2 = await this.fitOf(p2.html);
      if (f2 && !f2.overflow) {
        draft.manualInputs = tight.manualInputs;
        preview = p2;
      }
      fit = f2 ?? fit;
    }
    return { preview, fit };
  }

  private async fitOf(html: string | null | undefined): Promise<PageFit | null> {
    if (!html) return null;
    try { return await this.pageFit.firstPage(html); } catch { return null; }
  }

  async list(filter: { state?: OrderState | "open" | null; q?: string | null; partyId?: number | null; includeMerged?: boolean } = {}): Promise<OrderSummary[]> {
    const r = await this.database.query(
      `SELECT o.id, o.order_no, o.title, o.style, o.state, o.matter_id, o.updated_at, to_jsonb(o) ->> 'intl' AS intl,
              p.id AS party_id, p.name AS party_name,
              (SELECT count(*) FROM order_lines l WHERE l.order_id = o.id)::int AS line_count,
              (SELECT count(*) FROM order_fields f WHERE f.order_id = o.id AND f.state = 'open')::int AS open_count,
              (SELECT min(f.due_on) FROM order_fields f WHERE f.order_id = o.id AND f.state = 'open') AS next_due,
              -- 版の数。訂正版（差し替え済みの元の版と同じ版の番号）は 1 版に数える。
              (SELECT count(DISTINCT d.revision_no) FROM documents d WHERE d.order_id = o.id AND d.status <> 'void')::int AS revisions
         FROM orders o
         LEFT JOIN parties p ON p.id = o.counterparty_id
        WHERE ($1::text IS NULL OR ($1 = 'open' AND o.state IN ('drafting', 'active')) OR o.state = $1)
          AND ($2::text IS NULL OR o.order_no ILIKE '%' || $2 || '%' OR o.title ILIKE '%' || $2 || '%'
               OR p.name ILIKE '%' || $2 || '%')
          AND ($3::bigint IS NULL OR o.counterparty_id = $3${filter.includeMerged ? " OR o.counterparty_id IN (SELECT party_id FROM v_party_resolved WHERE resolved_id = $3)" : ""})
        ORDER BY o.updated_at DESC, o.id DESC
        LIMIT 300`, [filter.state ?? null, str(filter.q), filter.partyId ?? null]);
    return r.rows.map((row) => this.summary(row as Row));
  }

  private summary(row: Row): OrderSummary {
    return {
      id: Number(row.id), orderNo: String(row.order_no), title: String(row.title ?? ""),
      style: row.style as OrderStyle, state: row.state as OrderState,
      counterparty: row.party_id ? { id: Number(row.party_id), name: String(row.party_name ?? "") } : null,
      matterId: int(row.matter_id),
      lineCount: Number(row.line_count ?? 0), openCount: Number(row.open_count ?? 0),
      nextDue: dateOnly(row.next_due), revisions: Number(row.revisions ?? 0), updatedAt: iso(row.updated_at),
      intl: row.intl === true || row.intl === "true"
    };
  }

  /**
   * 台帳を作る。発注番号は作った時点で振る（未発行でもメールの件名に書けるように。§4.1）。
   * 番号は発注書と同じ系列（ARC-PO-YYYY-NNNN）。第 1 版の発注書はこの番号で出る。
   */
  async create(input: {
    title: string; style?: OrderStyle; counterpartyId?: number | null; matterId?: number | null;
    agreementId?: number | null; contactEmail?: string | null; contactStaffId?: number | null; conditionIds?: number[];
    /** 海外向け（英文の発注書で出す。289）。 */
    intl?: boolean;
  }, actor: string): Promise<{ id: number; orderNo: string }> {
    const title = str(input.title);
    if (!title) throw new DomainError("VALIDATION", "件名を入れてください");
    try {
      return await inTransaction(this.database, async (client) => {
        const prefix = await this.poPrefix(client);
        const year = currentYearInTokyo();
        const orderNo = formatDocumentNumber(prefix, year, await nextSequence(client, prefix, year));
        const inserted = await client.query(
          `INSERT INTO orders (order_no, title, style, counterparty_id, matter_id, agreement_id, contact_email, contact_staff_id, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
          [orderNo, title, input.style ?? "evolving", input.counterpartyId ?? null, input.matterId ?? null,
           input.agreementId ?? null, str(input.contactEmail), input.contactStaffId ?? null, actor]);
        const id = Number((inserted.rows[0] as { id: number }).id);
        // 海外向けは別の文で立てる（289 を当てる前の環境でも、国内の台帳は作れるように）。
        if (input.intl) await client.query("UPDATE orders SET intl = true WHERE id = $1", [id]);
        if (input.conditionIds?.length) await this.insertLines(client, id, input.conditionIds, actor);
        await recordAudit(client, { actor, action: "order.create", targetType: "order", targetId: id,
                                    detail: { orderNo, title, conditions: input.conditionIds ?? [], ...(input.intl ? { intl: true } : {}) } });
        return { id, orderNo };
      });
    } catch (error) { throw translate(error); }
  }

  /** 発注書の採番の接頭辞（ひな形の設定。無ければ PO）。 */
  private async poPrefix(client: Queryable): Promise<string> {
    const r = await client.query(
      "SELECT number_prefix FROM document_templates WHERE template_key = 'purchase_order'", []);
    return normalizePrefix(str((r.rows[0] as Row | undefined)?.number_prefix)) ?? "PO";
  }

  /**
   * 台帳の明細を、条件明細の最新の版へ付け替える（2026-12-02）。
   *
   * 実績や文書のある条件明細を直すと「改訂」になり、新しい版（別の id）ができて、もとの版は旧版（superseded）になる。
   * 台帳の明細・欄・経過はもとの版の id を指したままだったので、台帳には旧版が出て、新しい版は「足した行」、
   * 旧版は「外した行」と数えられ（変更の書面が要るように見える）、台帳で入れた欄も当たらなくなっていた。
   * 台帳を読むたびに、旧版を指している行を、版の連鎖（superseded_by_id）の先の生きている版へ付け替える。
   * 先が無効（void）なら触らない。読むだけの環境などで書けなければ、そのまま読む。
   */
  private async followRevisions(id: number): Promise<void> {
    try {
      const r = await this.database.query(
        `WITH RECURSIVE chain AS (
           SELECT l.condition_id AS start_id, c.id, c.status, c.superseded_by_id, 1 AS depth
             FROM order_lines l JOIN conditions c ON c.id = l.condition_id
            WHERE l.order_id = $1 AND c.status = 'superseded'
           UNION ALL
           SELECT ch.start_id, n.id, n.status, n.superseded_by_id, ch.depth + 1
             FROM chain ch JOIN conditions n ON n.id = ch.superseded_by_id
            WHERE ch.status = 'superseded' AND ch.depth < 50
         )
         SELECT start_id, id FROM chain WHERE status IN ('active', 'draft', 'scheduled')`, [id]);
      for (const x of r.rows as Row[]) {
        const from = Number(x.start_id), to = Number(x.id);
        if (!from || !to || from === to) continue;
        await this.database.query(
          `UPDATE order_lines SET condition_id = $3
            WHERE order_id = $1 AND condition_id = $2
              AND NOT EXISTS (SELECT 1 FROM order_lines y WHERE y.order_id = $1 AND y.condition_id = $3)`, [id, from, to]);
      }
      // 台帳で入れた欄と経過も、同じ条件（系列）のいまの行へ寄せる。行だけ先に付け替わっている台帳もここで揃う。
      const stale = `FROM order_lines l JOIN conditions c ON c.id = l.condition_id
                     JOIN conditions x ON COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id) AND x.id <> l.condition_id
                    WHERE l.order_id = $1`;
      await this.database.query(
        `UPDATE order_fields f SET condition_id = l.condition_id ${stale} AND f.order_id = $1 AND f.condition_id = x.id
            AND NOT EXISTS (SELECT 1 FROM order_fields y WHERE y.order_id = $1 AND y.condition_id = l.condition_id AND y.field_key = f.field_key)`, [id]);
      await this.database.query(
        `UPDATE order_events e SET condition_id = l.condition_id ${stale} AND e.order_id = $1 AND e.condition_id = x.id`, [id]);
    } catch { /* 付け替えられなくても、台帳は読めるようにする */ }
  }

  async get(id: number): Promise<OrderDetail> {
    await this.followRevisions(id);
    const head = await this.database.query(
      `SELECT o.*, p.id AS party_id, p.name AS party_name,
              s.name AS staff_name, s.email AS staff_email, s.department AS staff_department,
              m.title AS matter_title, m.matter_no,
              (SELECT count(*) FROM order_lines l WHERE l.order_id = o.id)::int AS line_count,
              (SELECT count(*) FROM order_fields f WHERE f.order_id = o.id AND f.state = 'open')::int AS open_count,
              (SELECT min(f.due_on) FROM order_fields f WHERE f.order_id = o.id AND f.state = 'open') AS next_due,
              -- 版の数。訂正版（差し替え済みの元の版と同じ版の番号）は 1 版に数える。
              (SELECT count(DISTINCT d.revision_no) FROM documents d WHERE d.order_id = o.id AND d.status <> 'void')::int AS revisions
         FROM orders o LEFT JOIN parties p ON p.id = o.counterparty_id
         LEFT JOIN staff s ON s.id = o.contact_staff_id
         LEFT JOIN matters m ON m.id = o.matter_id
        WHERE o.id = $1`, [id]);
    const row = head.rows[0] as Row | undefined;
    if (!row) throw new DomainError("NOT_FOUND", `発注台帳 ${id} が見つかりません`);
    const [lines, fields, events, revisions] = await Promise.all([
      this.database.query(
        `SELECT l.condition_id, l.line_no, c.condition_no, c.name, c.kind, c.status, c.currency,
                w.id AS work_id, w.title AS work_title, w.work_code
           FROM order_lines l JOIN conditions c ON c.id = l.condition_id
           LEFT JOIN works w ON w.id = c.work_id
          WHERE l.order_id = $1 ORDER BY l.line_no, l.condition_id`, [id]),
      this.fieldRows(this.database, id),
      this.database.query(
        `SELECT id, condition_id, event_type, occurred_on, actor_email, via, detail, status
           FROM order_events WHERE order_id = $1 ORDER BY occurred_on DESC, id DESC`, [id]),
      this.database.query(
        `SELECT id, document_no, revision_no, revision_kind, status, issued_at
           FROM documents WHERE order_id = $1 ORDER BY revision_no, id`, [id])
    ]);
    return {
      ...this.summary(row),
      agreementId: int(row.agreement_id), contactEmail: str(row.contact_email), directorRule: str(row.director_rule),
      contactStaff: row.contact_staff_id ? { id: Number(row.contact_staff_id), name: String(row.staff_name ?? ""),
                                             email: str(row.staff_email), department: str(row.staff_department) } : null,
      matter: row.matter_id ? { id: Number(row.matter_id), title: String(row.matter_title ?? ""), matterNo: str(row.matter_no) } : null,
      createdAt: iso(row.created_at), createdBy: str(row.created_by),
      lines: lines.rows.map((l) => ({
        conditionId: Number((l as Row).condition_id), lineNo: Number((l as Row).line_no),
        conditionNo: str((l as Row).condition_no), name: String((l as Row).name ?? ""),
        kind: str((l as Row).kind), status: str((l as Row).status), currency: String((l as Row).currency ?? "JPY"),
        work: (l as Row).work_id ? { id: Number((l as Row).work_id), title: String((l as Row).work_title ?? ""),
                                     code: str((l as Row).work_code) } : null
      })),
      fields,
      events: events.rows.map((e) => {
        const x = e as Row;
        const type = x.event_type as OrderEventType;
        return { id: Number(x.id), conditionId: int(x.condition_id), type, label: EVENT_LABEL[type] ?? type,
                 occurredOn: dateOnly(x.occurred_on) ?? "", actor: str(x.actor_email), via: String(x.via ?? "legal"),
                 detail: (x.detail ?? {}) as Record<string, unknown>, status: x.status === "void" ? "void" : "active" };
      }),
      mailCandidates: await this.mailCandidates(id),
      supersedes: await this.supersedesOf(row.supersedes_document_id, row.supersedes_document_no, row.supersedes_issued_on),
      kind: row.kind === "director" ? "director" : "standard",
      source: str(row.source_system)
        ? { system: String(row.source_system), url: str(row.source_url), revision: int(row.source_revision), state: str(row.source_state) } : null,
      revisionList: revisions.rows.map((d) => {
        const x = d as Row;
        return { documentId: Number(x.id), documentNo: str(x.document_no), revisionNo: Number(x.revision_no ?? 0),
                 revisionKind: String(x.revision_kind ?? ""), status: String(x.status), issuedAt: x.issued_at ? iso(x.issued_at) : null };
      })
    };
  }

  /** 差し替え元の発注書（230 の前の環境・差し替えでない台帳は null）。 */
  private async supersedesOf(documentId: unknown, documentNo?: unknown, issuedOn?: unknown): Promise<OrderDetail["supersedes"]> {
    const id = int(documentId);
    // 番号だけの引用（239）。台帳に書いた番号・日付が先（文書の番号を引き直さない：引用は台帳に書いたとおり）。
    const no = str(documentNo);
    if (!id) return no ? { documentId: null, documentNo: no, issuedOn: dateOnly(issuedOn) } : null;
    const r = await this.database.query("SELECT id, document_no, issued_at FROM documents WHERE id = $1", [id]);
    const x = r.rows[0] as Row | undefined;
    if (!x) return no ? { documentId: null, documentNo: no, issuedOn: dateOnly(issuedOn) } : null;
    return { documentId: Number(x.id), documentNo: no ?? str(x.document_no), issuedOn: dateOnly(issuedOn) ?? dateOnly(x.issued_at) };
  }

  /**
   * 台帳に旧文書（引き継ぐ過去の文書）を付ける・付け替える・外す（2026-12-02）。発行済みの台帳でもできる
   * （紙の「これに代わる」旨は第 1 版にしか出ない。あとから付けた分は、文書の紐づけと検収書・通知書の番号に効く）。
   * 番号の文書がシステムにあれば id も結ぶ。無ければ番号だけの引用。
   */
  async setLegacyDocument(id: number, input: { documentNo: string | null; issuedOn?: string | null }, actor: string): Promise<void> {
    const no = str(input.documentNo);
    await this.get(id);
    const found = no ? (await this.database.query(
      `SELECT id, (issued_at AT TIME ZONE 'Asia/Tokyo')::date::text AS issued_on FROM documents
        WHERE document_no = $1 AND status <> 'void' AND COALESCE(order_id, 0) <> $2 ORDER BY id LIMIT 1`, [no, id])).rows[0] as Row | undefined : undefined;
    await this.database.query(
      "UPDATE orders SET supersedes_document_id = $2, supersedes_document_no = $3, supersedes_issued_on = $4::date, updated_at = now() WHERE id = $1",
      [id, found ? Number(found.id) : null, no, no ? (str(input.issuedOn) ?? str(found?.issued_on)) : null]);
    await this.database.query(
      `INSERT INTO order_events (order_id, event_type, occurred_on, actor_email, via, detail)
       VALUES ($1, 'note', CURRENT_DATE, $2, 'legal', $3::jsonb)`,
      [id, actor, JSON.stringify({ text: no ? `旧文書（引き継ぐ過去の文書）を ${no} にしました` : "旧文書（引き継ぐ過去の文書）を外しました" })]).catch(() => undefined);
  }

  /** 旧文書の候補：台帳の相手先の文書（無効以外。この台帳から出た文書は除く）を、番号・件名で探す。 */
  async legacyCandidates(id: number, q: string): Promise<Array<{ id: number; documentNo: string; title: string | null; label: string | null; issuedOn: string | null }>> {
    const like = `%${q.trim()}%`;
    const r = await this.database.query(
      `SELECT d.id, d.document_no, v.title, COALESCE(v.template_label, d.manual_inputs ->> 'documentKind') AS label,
              (d.issued_at AT TIME ZONE 'Asia/Tokyo')::date::text AS issued_on
         FROM documents d JOIN v_document_display v ON v.document_id = d.id
        WHERE d.status <> 'void' AND d.document_no IS NOT NULL AND COALESCE(d.order_id, 0) <> $1
          AND (v.counterparty_id IN (SELECT party_id FROM v_party_resolved WHERE resolved_id =
                 (SELECT r.resolved_id FROM orders o JOIN v_party_resolved r ON r.party_id = o.counterparty_id WHERE o.id = $1))
               OR v.counterparty_id = (SELECT counterparty_id FROM orders WHERE id = $1)
               OR ($2 <> '%%' AND d.document_no ILIKE $2))
          AND ($2 = '%%' OR d.document_no ILIKE $2 OR v.title ILIKE $2)
        ORDER BY d.issued_at DESC NULLS LAST, d.id DESC LIMIT 40`, [id, like]);
    return (r.rows as Row[]).map((x) => ({ id: Number(x.id), documentNo: String(x.document_no), title: str(x.title), label: str(x.label), issuedOn: str(x.issued_on) }));
  }

  /**
   * 文書管理のための、過去文書との紐づけ（2026-12-02）。
   *   predecessors … この文書が引き継いでいる過去の文書（この文書の台帳、または条件が載っている台帳が引用しているもとの発注書）
   *   successors   … この文書を引き継いだ台帳と、その台帳・条件から出ている文書（この文書が「もとの発注書」のとき）
   * もとの発注書がシステムに無ければ documentId は null（番号だけの引用）。
   */
  async legacyLinks(documentId: number): Promise<{
    predecessors: Array<{ documentId: number | null; documentNo: string; issuedOn: string | null; order: { id: number; orderNo: string } }>;
    successors: Array<{ order: { id: number; orderNo: string; title: string };
                        documents: Array<{ id: number; documentNo: string | null; title: string | null; templateLabel: string | null; status: string }> }>;
  }> {
    const pre = await this.database.query(
      `SELECT DISTINCT o.id AS order_id, o.order_no, o.supersedes_document_id,
              COALESCE(o.supersedes_document_no, pd.document_no) AS legacy_no,
              COALESCE(o.supersedes_issued_on::text, (pd.issued_at AT TIME ZONE 'Asia/Tokyo')::date::text) AS issued_on
         FROM orders o
         LEFT JOIN documents pd ON pd.id = o.supersedes_document_id
        WHERE o.state <> 'void' AND COALESCE(o.supersedes_document_no, pd.document_no) IS NOT NULL
          AND COALESCE(o.supersedes_document_id, 0) <> $1
          AND (o.id = (SELECT d.order_id FROM documents d WHERE d.id = $1)
               OR EXISTS (SELECT 1 FROM document_conditions dc
                            JOIN conditions x ON x.id = dc.condition_id
                            JOIN conditions y ON COALESCE(y.series_id, y.id) = COALESCE(x.series_id, x.id)
                            JOIN order_lines ol ON ol.condition_id = y.id
                           WHERE dc.document_id = $1 AND ol.order_id = o.id))
        ORDER BY o.id`, [documentId]);
    const suc = await this.database.query(
      `SELECT o.id AS order_id, o.order_no, o.title
         FROM orders o
        WHERE o.state <> 'void'
          AND (o.supersedes_document_id = $1
               OR (o.supersedes_document_id IS NULL
                   AND o.supersedes_document_no = (SELECT d.document_no FROM documents d WHERE d.id = $1)))
        ORDER BY o.id`, [documentId]);
    const successors = [];
    for (const o of suc.rows as Row[]) {
      const docs = await this.database.query(
        `SELECT d.id, d.document_no, d.status, v.title, v.template_label
           FROM documents d
           LEFT JOIN v_document_display v ON v.document_id = d.id
          WHERE d.status IN ('issued', 'draft', 'superseded') AND d.id <> $2
            AND (d.order_id = $1
                 OR EXISTS (SELECT 1 FROM document_conditions dc
                              JOIN conditions x ON x.id = dc.condition_id
                              JOIN conditions y ON COALESCE(y.series_id, y.id) = COALESCE(x.series_id, x.id)
                              JOIN order_lines ol ON ol.condition_id = y.id
                             WHERE dc.document_id = d.id AND ol.order_id = $1))
          ORDER BY d.id LIMIT 100`, [Number(o.order_id), documentId]);
      successors.push({
        order: { id: Number(o.order_id), orderNo: String(o.order_no ?? ""), title: String(o.title ?? "") },
        documents: (docs.rows as Row[]).map((d) => ({ id: Number(d.id), documentNo: str(d.document_no), title: str(d.title),
          templateLabel: str(d.template_label), status: String(d.status ?? "") }))
      });
    }
    return {
      predecessors: (pre.rows as Row[]).map((x) => ({
        documentId: x.supersedes_document_id == null ? null : Number(x.supersedes_document_id),
        documentNo: String(x.legacy_no ?? ""), issuedOn: str(x.issued_on),
        order: { id: Number(x.order_id), orderNo: String(x.order_no ?? "") } })),
      successors
    };
  }

  /**
   * 過去の発注を整理して取り込むときに、既存の発注書から探す（番号・件名・相手先）。
   * システムで作った発注書（国内・海外）と、取り込んで登録した発注書（ひな形なし・文書の種類が「発注書」）。無効は出さない。
   * 選んだ発注書は「結び付いている条件明細を表に出す」ためと「番号を引用する」ためだけに使う（中身は読まない）。
   */
  async reorgDocuments(q: string): Promise<Array<{ id: number; documentNo: string | null; title: string | null;
                                                   counterparty: string | null; counterpartyId: number | null;
                                                   issuedOn: string | null; conditions: number }>> {
    const like = `%${q.trim()}%`;
    const r = await this.database.query(
      `SELECT d.id, d.document_no, v.title, v.counterparty, v.counterparty_id, (d.issued_at AT TIME ZONE 'Asia/Tokyo')::date::text AS issued_on,
              (SELECT count(*) FROM document_conditions dc WHERE dc.document_id = d.id)::int AS conditions
         FROM documents d
         LEFT JOIN v_document_display v ON v.document_id = d.id
         LEFT JOIN document_template_versions tv ON tv.id = d.template_version_id
         LEFT JOIN document_templates t ON t.id = tv.template_id
        WHERE d.status <> 'void'
          AND (t.template_key IN ('purchase_order', 'intl_purchase_order')
               OR (t.template_key IS NULL AND d.manual_inputs ->> 'documentKind' = '発注書'))
          AND ($1 = '%%' OR d.document_no ILIKE $1 OR v.title ILIKE $1 OR v.counterparty ILIKE $1)
        ORDER BY d.issued_at DESC NULLS LAST, d.id DESC LIMIT 30`, [like]);
    return (r.rows as Row[]).map((x) => ({ id: Number(x.id), documentNo: str(x.document_no), title: str(x.title),
      counterparty: str(x.counterparty), counterpartyId: x.counterparty_id == null ? null : Number(x.counterparty_id),
      issuedOn: str(x.issued_on), conditions: Number(x.conditions ?? 0) }));
  }

  /**
   * 過去の発注を整理して台帳に取り込むための、条件明細の一覧（2026-12-02）。
   *
   * 既存の発注書（文書）には頼らない：文書に条件が結び付いていない、古い版の条件に結び付いている、文書の上で直した値が
   * 落ちる、で取り込めないことがあった。条件明細を直接読み、文書は番号だけ引用する。
   *   ・業務委託（委託料）の条件。改訂の系列ごとに最新の版だけ（旧版・無効は出さない）
   *   ・過去分（閉じた条件）も出す。もう台帳に載っている条件は、その台帳の番号を返す（選ばせない）
   *   ・実績・支払の数（値を直すと過去の書類と数字が合わなくなる、の目印）、結び付いている発注書の番号（引用の候補）
   */
  async reorgConditions(filter: { partyId?: number | null; matterId?: number | null;
                                  documentId?: number | null; agreementId?: number | null;
                                  orderId?: number | null }): Promise<ReorgCondition[]> {
    if (!filter.partyId && !filter.matterId && !filter.documentId && !filter.agreementId && !filter.orderId) {
      throw new DomainError("VALIDATION", "相手先・案件・発注書・単体契約のどれかを選んでください");
    }
    const r = await this.database.query(
      `SELECT c.id, c.condition_no, c.name, c.status, c.closed_at, c.contract_form, c.pricing_model,
              c.rate_ppm, c.unit_amount, c.quantity, c.unit_label, c.flat_amount, c.currency,
              c.delivery_due, c.term_start, c.term_end, c.deliverable_ownership, c.spec,
              to_jsonb(c) ->> 'period_unit_label' AS period_unit_label,
              p.id AS party_id, p.name AS party_name,
              -- 回・実績・支払は、条件の版をまたいで数える（改訂前の版に付いたものも、この条件のもの）。
              (SELECT count(*) FROM condition_schedules s JOIN conditions x ON x.id = s.condition_id
                WHERE COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id) AND x.status <> 'void' AND s.trigger_kind = 'periodic')::int AS rounds,
              (SELECT count(*) FROM conditions x WHERE COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id) AND x.id <> c.id AND x.status <> 'void')::int AS older_versions,
              (SELECT count(*) FROM condition_events e JOIN conditions x ON x.id = e.condition_id
                WHERE COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id) AND e.status = 'active')::int AS events,
              (SELECT count(DISTINCT y.id) FROM payment_allocations al JOIN payments y ON y.id = al.payment_id
                 JOIN conditions x ON x.id = al.condition_id
                WHERE COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id) AND y.status <> 'canceled')::int AS payments,
              (SELECT o.order_no FROM order_lines l JOIN orders o ON o.id = l.order_id
                WHERE l.condition_id = c.id AND o.state <> 'void' ORDER BY o.id LIMIT 1) AS order_no,
              (SELECT o.id FROM order_lines l JOIN orders o ON o.id = l.order_id
                WHERE l.condition_id = c.id AND o.state <> 'void' ORDER BY o.id LIMIT 1) AS order_id,
              (SELECT array_agg(DISTINCT d.document_no ORDER BY d.document_no)
                 FROM document_conditions dc JOIN documents d ON d.id = dc.document_id
                 LEFT JOIN document_template_versions v ON v.id = d.template_version_id
                 LEFT JOIN document_templates t ON t.id = v.template_id
                WHERE dc.condition_id IN (SELECT x.id FROM conditions x WHERE COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id))
                  AND d.status <> 'void' AND d.document_no IS NOT NULL
                  AND (t.template_key IN ('purchase_order', 'intl_purchase_order')
                       OR (t.template_key IS NULL AND d.manual_inputs ->> 'documentKind' = '発注書'))) AS order_documents
         FROM conditions c
         LEFT JOIN parties p ON p.id = c.counterparty_id
        WHERE c.kind = 'service' AND c.status IN ('active', 'draft', 'scheduled')
          -- 相手先は名寄せを辿る（統合した相手先の条件は、統合元を指したまま。統合先で探しても出す）。
          AND ($1::bigint IS NULL OR c.counterparty_id = $1 OR c.counterparty_id IN (
                SELECT party_id FROM v_party_resolved
                 WHERE resolved_id = (SELECT resolved_id FROM v_party_resolved WHERE party_id = $1)))
          AND ($2::bigint IS NULL OR EXISTS (SELECT 1 FROM matter_links ml
                WHERE ml.matter_id = $2 AND ml.target_type = 'condition' AND ml.target_ref = c.id::text))
          -- 既存の発注書から：その発注書に結び付いている条件（どの版に結び付いていても、いまの最新の版を出す）
          AND ($3::bigint IS NULL OR EXISTS (SELECT 1 FROM document_conditions dc JOIN conditions x ON x.id = dc.condition_id
                WHERE dc.document_id = $3 AND COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id)))
          -- 業務委託の単体契約から：その契約に直接載っている条件
          AND ($4::bigint IS NULL OR c.agreement_id = $4)
          -- 発注台帳の明細から：その台帳に載っている条件（台帳の画面で条件明細を直す）
          AND ($5::bigint IS NULL OR EXISTS (SELECT 1 FROM order_lines ol WHERE ol.order_id = $5 AND ol.condition_id = c.id))
        ORDER BY p.name NULLS LAST, c.closed_at NULLS FIRST, c.condition_no NULLS LAST, c.id
        LIMIT 500`, [filter.partyId ?? null, filter.matterId ?? null, filter.documentId ?? null, filter.agreementId ?? null,
                      filter.orderId ?? null]);
    const options = await seriesOptionsFor(this.database, (r.rows as Row[]).map((x) => Number(x.id)));
    return (r.rows as Row[]).map((x) => ({
      id: Number(x.id), conditionNo: str(x.condition_no), name: String(x.name ?? ""), status: String(x.status ?? ""),
      initialOffset: options.get(Number(x.id))?.revenueInitialOffset ?? true,
      closed: Boolean(x.closed_at),
      counterparty: x.party_id ? { id: Number(x.party_id), name: String(x.party_name ?? "") } : null,
      contractForm: str(x.contract_form), pricingModel: String(x.pricing_model ?? "none"),
      ratePct: x.rate_ppm === null || x.rate_ppm === undefined ? null : Number(x.rate_ppm) / 10000,
      unitAmount: int(x.unit_amount), quantity: x.quantity === null || x.quantity === undefined ? null : Number(x.quantity),
      unitLabel: str(x.unit_label), flatAmount: int(x.flat_amount), currency: String(x.currency ?? "JPY"),
      deliveryDue: dateOnly(x.delivery_due), termStart: dateOnly(x.term_start), termEnd: dateOnly(x.term_end),
      deliverableOwnership: str(x.deliverable_ownership), spec: str(x.spec), periodUnitLabel: str(x.period_unit_label),
      rounds: Number(x.rounds ?? 0), olderVersions: Number(x.older_versions ?? 0), events: Number(x.events ?? 0), payments: Number(x.payments ?? 0),
      order: x.order_id ? { id: Number(x.order_id), orderNo: String(x.order_no ?? "") } : null,
      orderDocuments: Array.isArray(x.order_documents) ? (x.order_documents as unknown[]).map(String) : []
    }));
  }

  /**
   * 既存の発注書から台帳を起こす（是正して新しい書式で出し直す。2026-12-01 の決定。ARC-PO-2026-0091 など）。
   * 文書の条件・相手先・案件・契約・件名・当社担当者と、手入力のうち台帳の発注全体の事項と同じ名前のもの（特約・備考・
   * 受注者の担当者・通知特約・支払日など）を引き継ぐ。仕様が決まっている発注（fixed）として作り、差し替え元を持つ。
   * 新しい台帳には新しい発注番号が付く。第 1 版の紙に「◯年◯月◯日付け発注書（発注番号 ◯◯）に代わる」旨を書く。
   */
  async createFromDocument(documentId: number, actor: string): Promise<{ id: number; orderNo: string; carried: string[] }> {
    const d = await this.database.query(
      `SELECT d.id, d.document_no, d.status, d.matter_id, d.agreement_id, d.order_id, d.manual_inputs, t.template_key
         FROM documents d LEFT JOIN document_template_versions v ON v.id = d.template_version_id
         LEFT JOIN document_templates t ON t.id = v.template_id WHERE d.id = $1`, [documentId]);
    const doc = d.rows[0] as Row | undefined;
    if (!doc) throw new DomainError("NOT_FOUND", `文書 ${documentId} が見つかりません`);
    // システムで作った発注書（ひな形 purchase_order・海外向けの intl_purchase_order）か、取り込んで登録した発注書
    // （ひな形なし・文書の種類が「発注書」）。海外向けの発注書から起こした台帳は海外向け（英文の紙で出し直す）。
    const imported = !doc.template_key && str(((doc.manual_inputs ?? {}) as Record<string, unknown>).documentKind) === "発注書";
    const fromIntl = String(doc.template_key) === INTL_ORDER_TEMPLATE;
    if (String(doc.template_key) !== "purchase_order" && !fromIntl && !imported) throw new DomainError("VALIDATION", "発注書の文書から起こしてください");
    if (doc.order_id) throw new DomainError("VALIDATION", "この発注書はもう発注台帳から出したものです（台帳で補充・変更を出してください）");
    if (String(doc.status) === "void") throw new DomainError("VALIDATION", "無効にした発注書からは起こせません");
    const already = await this.database.query(
      "SELECT order_no FROM orders WHERE supersedes_document_id = $1 AND state <> 'void' LIMIT 1", [documentId]);
    if (already.rows[0]) throw new DomainError("CONFLICT", `この発注書からは台帳 ${(already.rows[0] as Row).order_no} を起こしています`);
    const c = await this.database.query(
      `SELECT dc.condition_id, c.counterparty_id, c.status, c.kind FROM document_conditions dc JOIN conditions c ON c.id = dc.condition_id
        WHERE dc.document_id = $1 ORDER BY dc.line_no NULLS LAST, dc.condition_id`, [documentId]);
    // 利用許諾条件（受注者帰属の品目に付くもの）は明細にしない。発注書の「利用許諾条件」の表に作品 × 受注者で出る。
    const lines = (c.rows as Row[]).filter((x) => String(x.status) !== "void" && String(x.kind) === "service");
    if (!lines.length) throw new DomainError("VALIDATION", "この発注書には生きている条件が載っていません");
    const parties = [...new Set(lines.map((x) => int(x.counterparty_id)).filter((x): x is number => x !== null))];
    const inputs = (doc.manual_inputs ?? {}) as Record<string, unknown>;
    const title = str(inputs.PROJECT_TITLE) ?? str(inputs.title) ?? `${String(doc.document_no ?? "発注書")} の出し直し`;
    const created = await this.create({
      title, style: "fixed", counterpartyId: parties.length === 1 ? parties[0] : null,
      matterId: int(doc.matter_id), agreementId: int(doc.agreement_id), contactStaffId: int(inputs._ownerStaffId),
      conditionIds: lines.map((x) => Number(x.condition_id)), intl: fromIntl
    }, actor);
    // 手入力のうち、台帳の発注全体の事項と同じ名前の文字だけを引き継ぐ（未定にできる事項も値として）。
    // 台帳から出した紙は、台帳の特約を _orderSpecialTerms に持つ（自動の特約は引き継がない：条件から組み直る）。
    const source: Record<string, unknown> = { ...inputs,
      ...(!str(inputs.SPECIAL_TERMS) && str(inputs._orderSpecialTerms) ? { SPECIAL_TERMS: inputs._orderSpecialTerms } : {}) };
    if (isAutoInLieuTerms(source.SPECIAL_TERMS)) delete source.SPECIAL_TERMS;
    const carried = ORDER_FIELDS.filter((f) => f.input !== "contacts" && typeof source[f.key] === "string" && str(source[f.key]))
      .map((f) => f.key);
    if (carried.length) {
      await this.setFields(created.id, carried.map((key) => ({ conditionId: null, key, state: "set" as const, value: str(source[key]) })),
        null, actor);
    }
    await this.database.query("UPDATE orders SET supersedes_document_id = $2 WHERE id = $1", [created.id, documentId]);
    await recordAudit(this.database, { actor, action: "order.from_document", targetType: "order", targetId: created.id,
      detail: { documentId, documentNo: doc.document_no, carried, parties } });
    return { ...created, carried };
  }

  /**
   * 条件から台帳を作る（「発注書を作る」の入口。新しい発注書は全部台帳から＝2026-12-01 の決定）。
   * 相手先ごとに 1 冊、仕様が決まっている発注（fixed）として作る。未定の事項がある発注は、台帳で「仕様を固めながら進める」に変える。
   * 件名は案件の件名（無ければ最初の条件の名前）。相手先が複数なら相手先の名前を添える。
   */
  /**
   * 案件の発注台帳（案件で作った台帳と、案件の条件が明細に載っている台帳。取り消したものは除く）と、
   * 台帳を作るときに使う案件の条件。案件の画面の「台帳でタスクを進める」に出す。
   */
  async forMatter(matterId: number): Promise<{ orders: LinkedOrder[]; conditionIds: number[]; freeConditionIds: number[] }> {
    const r = await this.database.query(
      `SELECT o.id, o.order_no, o.title, o.state, p.name AS party,
              (SELECT count(*) FROM order_lines x WHERE x.order_id = o.id)::int AS lines,
              (SELECT count(*) FROM order_fields f WHERE f.order_id = o.id AND f.state = 'open')::int AS open_count
         FROM orders o LEFT JOIN parties p ON p.id = o.counterparty_id
        WHERE o.state <> 'void'
          AND (o.matter_id = $1 OR EXISTS (
                SELECT 1 FROM order_lines l
                  JOIN matter_links ml ON ml.target_type = 'condition' AND ml.target_ref = l.condition_id::text
                 WHERE l.order_id = o.id AND ml.matter_id = $1))
        ORDER BY o.id`, [matterId]);
    const c = await this.database.query(
      `SELECT c.id,
              EXISTS (SELECT 1 FROM order_lines l JOIN orders o ON o.id = l.order_id
                       WHERE l.condition_id = c.id AND o.state <> 'void') AS used
         FROM matter_links ml
         JOIN conditions c ON ml.target_type = 'condition' AND c.id::text = ml.target_ref
        WHERE ml.matter_id = $1 AND c.status NOT IN ('void', 'superseded')
          -- 台帳の明細は業務委託の条件だけ。受注者帰属で一緒に作る利用許諾条件は、明細ではなく「利用許諾条件」の表に出る。
          AND c.kind = 'service' ORDER BY c.id`, [matterId]);
    return {
      orders: (r.rows as Row[]).map((x) => ({ id: Number(x.id), orderNo: String(x.order_no), title: String(x.title ?? ""),
        state: String(x.state), counterparty: (x.party as string | null) ?? null, lines: Number(x.lines ?? 0),
        openCount: Number(x.open_count ?? 0) })),
      conditionIds: (c.rows as Row[]).map((x) => Number(x.id)),
      // まだどの台帳にも載っていない条件。台帳を作るときはこれだけを使う。
      freeConditionIds: (c.rows as Row[]).filter((x) => !x.used).map((x) => Number(x.id))
    };
  }

  /**
   * 台帳から元の作業へ戻る（逆向きの動線）。台帳の案件と、明細の条件が繋がっている案件（開いているタスクの数）、
   * 明細の条件を繋いだデイリータスク（案件に移していないもの）、明細の条件の作品。
   */
  async origins(orderId: number): Promise<OrderOrigins> {
    const m = await this.database.query(
      `SELECT m.id, m.matter_no, m.title, m.status,
              (SELECT count(*) FROM tasks t WHERE t.matter_id = m.id AND t.status <> 'done')::int AS open_tasks
         FROM matters m
        WHERE m.id = (SELECT matter_id FROM orders WHERE id = $1)
           OR m.id IN (SELECT ml.matter_id FROM order_lines l
                         JOIN matter_links ml ON ml.target_type = 'condition' AND ml.target_ref = l.condition_id::text
                        WHERE l.order_id = $1)
        ORDER BY m.id`, [orderId]);
    const t = await this.database.query(
      `SELECT DISTINCT t.id, t.title, t.status, to_char(t.due_at AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD') AS due_on
         FROM tasks t
         JOIN matters om ON om.id = t.matter_id
         JOIN intake_request_links rl ON rl.request_id = om.origin_request_id AND rl.target_type = 'condition'
         JOIN order_lines l ON l.condition_id = rl.target_id AND l.order_id = $1
        WHERE ${dailyTaskSql("t")}
        ORDER BY t.id`, [orderId]);
    const w = await this.database.query(
      `SELECT DISTINCT w.id, w.title, w.work_code
         FROM order_lines l JOIN conditions c ON c.id = l.condition_id JOIN works w ON w.id = c.work_id
        WHERE l.order_id = $1
        ORDER BY w.id`, [orderId]);
    return {
      matters: (m.rows as Row[]).map((x) => ({ id: Number(x.id), matterNo: (x.matter_no as string | null) ?? null,
        title: String(x.title ?? ""), status: String(x.status ?? ""), openTasks: Number(x.open_tasks ?? 0) })),
      tasks: (t.rows as Row[]).map((x) => ({ id: Number(x.id), title: String(x.title ?? ""), status: String(x.status ?? ""),
        dueOn: (x.due_on as string | null) ?? null })),
      works: (w.rows as Row[]).map((x) => ({ id: Number(x.id), title: String(x.title ?? ""), code: (x.work_code as string | null) ?? null }))
    };
  }

  async createFromConditions(conditionIds: number[], matterId: number | null, actor: string,
      options: { title?: string | null; supersedesDocumentNo?: string | null; supersedesIssuedOn?: string | null;
                 /** 海外向けにするか。指定しなければ相手先の居住区分で決める（非居住者なら海外向け）。 */
                 intl?: boolean | null } = {}):
      Promise<Array<{ id: number; orderNo: string; counterparty: string | null; conditionIds: number[] }>> {
    const ids = [...new Set(conditionIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (!ids.length) throw new DomainError("VALIDATION", "条件を選んでください");
    const r = await this.database.query(
      `SELECT c.id, c.name, c.status, c.kind, c.counterparty_id, p.name AS party_name, to_jsonb(p) ->> 'residency' AS residency
         FROM conditions c LEFT JOIN parties p ON p.id = c.counterparty_id
        WHERE c.id = ANY($1::bigint[]) ORDER BY array_position($1::bigint[], c.id)`, [ids]);
    // 明細は業務委託の条件だけ（利用許諾条件は「利用許諾条件」の表に出る。明細に入れると ¥0 の品目になっていた）。
    const rows = (r.rows as Row[]).filter((x) => String(x.status) !== "void" && String(x.kind) === "service");
    if (!rows.length) throw new DomainError("VALIDATION", "生きている業務委託の条件がありません");
    const matter = matterId ? (await this.database.query("SELECT title FROM matters WHERE id = $1", [matterId])).rows[0] as Row | undefined : undefined;
    const groups = new Map<string, Row[]>();
    for (const x of rows) {
      const k = String(int(x.counterparty_id) ?? "none");
      groups.set(k, [...(groups.get(k) ?? []), x]);
    }
    const out: Array<{ id: number; orderNo: string; counterparty: string | null; conditionIds: number[] }> = [];
    for (const g of groups.values()) {
      const base = str(options.title) ?? str(matter?.title) ?? String(g[0].name ?? "発注");
      const party = str(g[0].party_name);
      const created = await this.create({
        title: groups.size > 1 && party ? `${base}（${party}）` : base, style: "fixed",
        counterpartyId: int(g[0].counterparty_id), matterId, conditionIds: g.map((x) => Number(x.id)),
        // 相手先が非居住者なら海外向け（英文の発注書）として作る。発行の前なら台帳の内容タブで国内に変えられる。
        intl: options.intl ?? String(g[0].residency ?? "") === "non_resident"
      }, actor);
      out.push({ ...created, counterparty: party, conditionIds: g.map((x) => Number(x.id)) });
    }
    // もとの発注書を番号だけ引用する（文書の中身は読まない）。番号がシステムの文書に当たれば、その id と日付も入れる。
    const citeNo = str(options.supersedesDocumentNo);
    if (citeNo) {
      const d = (await this.database.query(
        "SELECT id, issued_at FROM documents WHERE upper(document_no) = upper($1) AND status <> 'void' ORDER BY id DESC LIMIT 1", [citeNo])).rows[0] as Row | undefined;
      const on = str(options.supersedesIssuedOn) ?? (d ? dateOnly(d.issued_at) : null);
      for (const o of out) {
        await this.database.query(
          "UPDATE orders SET supersedes_document_id = $2, supersedes_document_no = $3, supersedes_issued_on = $4::date WHERE id = $1",
          [o.id, d ? Number(d.id) : null, citeNo, on]);
        await recordAudit(this.database, { actor, action: "order.cite_document", targetType: "order", targetId: o.id,
          detail: { documentNo: citeNo, issuedOn: on, documentId: d ? Number(d.id) : null } });
      }
    }
    return out;
  }

  /**
   * 文書のセット（基本契約＋発注書をまとめて作って決定する作業テーブルの流れ）の発注書の段：条件から台帳を作り、
   * 基本契約と手入力の事項（台帳の発注全体の事項と同じ名前の文字）を入れて、第 1 版を発行する。相手先は 1 社の前提。
   */
  async issueForSet(input: { conditionIds: number[]; matterId: number | null; agreementId: number | null;
                             manualInputs: Record<string, unknown> }, actor: string): Promise<{ id: number; documentNo: string | null; orderId: number }> {
    const made = await this.createFromConditions(input.conditionIds, input.matterId, actor);
    if (made.length !== 1) throw new DomainError("VALIDATION", "文書のセットの発注書は相手先が 1 社のときだけ作れます");
    const orderId = made[0].id;
    const title = str(input.manualInputs.PROJECT_TITLE) ?? str(input.manualInputs.title);
    if (input.agreementId || title) await this.update(orderId, { ...(input.agreementId ? { agreementId: input.agreementId } : {}), ...(title ? { title } : {}) }, actor);
    const carried = ORDER_FIELDS.filter((f) => f.input !== "contacts" && typeof input.manualInputs[f.key] === "string" && str(input.manualInputs[f.key]))
      .map((f) => ({ conditionId: null, key: f.key, state: "set" as const, value: str(input.manualInputs[f.key]) }));
    if (carried.length) await this.setFields(orderId, carried, null, actor);
    const issued = await this.issue(orderId, actor);
    return { id: issued.id, documentNo: issued.documentNo ?? null, orderId };
  }

  /** 確かめ待ちの候補（228 を当てる前の環境では空）。 */
  private async mailCandidates(orderId: number): Promise<MailCandidate[]> {
    const t = await this.database.query("SELECT to_regclass('v3.order_mail_candidates') AS t", []);
    if (!(t.rows[0] as Row | undefined)?.t) return [];
    const r = await this.database.query(
      `SELECT id, from_email, from_name, subject, excerpt, received_at, attachments, links, guess_condition_id
         FROM order_mail_candidates WHERE order_id = $1 AND state = 'pending'
        ORDER BY received_at DESC NULLS LAST, id DESC`, [orderId]);
    return r.rows.map((c) => {
      const x = c as Row;
      return { id: Number(x.id), fromEmail: str(x.from_email), fromName: str(x.from_name), subject: String(x.subject ?? ""),
               excerpt: String(x.excerpt ?? ""), receivedAt: x.received_at ? iso(x.received_at) : null,
               attachments: Array.isArray(x.attachments) ? x.attachments : [], links: Array.isArray(x.links) ? x.links : [],
               guessConditionId: int(x.guess_condition_id) };
    });
  }

  /**
   * メールの候補を提出として記録する（経過の submission、via = mail、元のメールを mail_message_id で持つ）。
   * 品目は人が選ぶ（当て推量はあくまで既定値）。提出は受領ではない（校了の通知は別に記録する）。
   */
  async acceptMailCandidate(id: number, candidateId: number,
                            input: { conditionId: number; occurredOn: string; stage?: "review" | "final_candidate"; note?: string | null },
                            actor: string) {
    if (!isDate(str(input.occurredOn) ?? "")) throw new DomainError("VALIDATION", "日付は 2027-01-31 の形で入れてください");
    try {
      return await inTransaction(this.database, async (client) => {
        const order = await this.lockOrder(client, id);
        if (order.state !== "active") throw new DomainError("VALIDATION", "発行前の台帳には提出を記録できません");
        const c = await client.query(
          `SELECT * FROM order_mail_candidates WHERE id = $1 AND order_id = $2 FOR UPDATE`, [candidateId, id]);
        const cand = c.rows[0] as Row | undefined;
        if (!cand) throw new DomainError("NOT_FOUND", "この台帳にその候補はありません");
        if (cand.state !== "pending") throw new DomainError("CONFLICT", "この候補はもう確かめ済みです");
        const line = await client.query("SELECT 1 FROM order_lines WHERE order_id = $1 AND condition_id = $2", [id, input.conditionId]);
        if (!line.rows[0]) throw new DomainError("VALIDATION", "品目を選んでください（台帳の明細の品目）");
        const detail = {
          note: str(input.note) ?? String(cand.subject ?? ""),
          stage: input.stage === "final_candidate" ? "校了の候補" : "検討用",
          from: cand.from_name ? `${cand.from_name} <${cand.from_email}>` : cand.from_email,
          subject: cand.subject, attachments: (cand.attachments ?? []).map((a: Row) => a.filename), links: cand.links ?? [],
          candidateId
        };
        const e = await client.query(
          `INSERT INTO order_events (order_id, condition_id, event_type, occurred_on, actor_email, via, mail_message_id, detail)
           VALUES ($1, $2, 'submission', $3::date, $4, 'mail', $5, $6::jsonb) RETURNING id`,
          [id, input.conditionId, input.occurredOn, actor, cand.mail_message_id, JSON.stringify(detail)]);
        const eventId = Number((e.rows[0] as Row).id);
        await client.query(
          `UPDATE order_mail_candidates SET state = 'accepted', event_id = $2, decided_by = $3, decided_at = now() WHERE id = $1`,
          [candidateId, eventId, actor]);
        await client.query("UPDATE orders SET updated_at = now() WHERE id = $1", [id]);
        await recordAudit(client, { actor, action: "order.mail_candidate_accept", targetType: "order", targetId: id,
                                    detail: { candidateId, eventId, conditionId: input.conditionId } });
        return { id: eventId };
      });
    } catch (error) { throw translate(error); }
  }

  /** 候補を見送る（提出ではなかった）。見送った理由を残す。 */
  async dismissMailCandidate(id: number, candidateId: number, reason: string | null, actor: string) {
    try {
      return await inTransaction(this.database, async (client) => {
        await this.lockOrder(client, id);
        const r = await client.query(
          `UPDATE order_mail_candidates SET state = 'dismissed', decided_by = $3, decided_at = now(), decided_note = $4
            WHERE id = $1 AND order_id = $2 AND state = 'pending' RETURNING id`, [candidateId, id, actor, str(reason)]);
        if (!r.rows[0]) throw new DomainError("NOT_FOUND", "確かめ待ちの候補が見つかりません");
        await recordAudit(client, { actor, action: "order.mail_candidate_dismiss", targetType: "order", targetId: id,
                                    detail: { candidateId, reason: str(reason) } });
        return { dismissed: candidateId };
      });
    } catch (error) { throw translate(error); }
  }

  private async fieldRows(client: Queryable, orderId: number): Promise<OrderDetail["fields"]> {
    const r = await client.query(
      `SELECT condition_id, field_key, state, value, source, reason, due_on, extended_count, updated_at, updated_by
         FROM order_fields WHERE order_id = $1 ORDER BY condition_id NULLS FIRST, field_key`, [orderId]);
    return r.rows.map((f) => {
      const x = f as Row;
      return { conditionId: int(x.condition_id), key: String(x.field_key), state: x.state as FieldState,
               value: x.value ?? null, reason: str(x.reason), dueOn: dateOnly(x.due_on), source: String(x.source ?? "manual"),
               extendedCount: Number(x.extended_count ?? 0), updatedAt: x.updated_at ? iso(x.updated_at) : null,
               updatedBy: str(x.updated_by) };
    });
  }

  private async lockOrder(client: Queryable, id: number): Promise<Row> {
    const r = await client.query(`SELECT id, order_no, style, state, (to_jsonb(orders) ->> 'intl') = 'true' AS intl, to_jsonb(orders) ->> 'kind' AS kind
         FROM orders WHERE id = $1 FOR UPDATE`, [id]);
    const row = r.rows[0] as Row | undefined;
    if (!row) throw new DomainError("NOT_FOUND", `発注台帳 ${id} が見つかりません`);
    if (row.state === "void" || row.state === "closed") {
      throw new DomainError("CONFLICT", `この台帳は${row.state === "void" ? "無効" : "完了"}です。変えられません`);
    }
    return row;
  }

  async update(id: number, input: { title?: string; style?: OrderStyle; contactEmail?: string | null; contactStaffId?: number | null;
                                     directorRule?: string | null; counterpartyId?: number | null;
                                     matterId?: number | null; agreementId?: number | null; kind?: OrderKind;
                                     intl?: boolean }, actor: string) {
    try {
      return await inTransaction(this.database, async (client) => {
        const order = await this.lockOrder(client, id);
        if (input.style === "fixed" && order.style !== "fixed") {
          const open = await client.query("SELECT count(*)::int AS n FROM order_fields WHERE order_id = $1 AND state = 'open'", [id]);
          if (Number((open.rows[0] as Row).n) > 0) {
            throw new DomainError("VALIDATION", "未定の事項があるうちは「仕様が決まっている発注」にできません");
          }
        }
        if (input.title !== undefined && !str(input.title)) throw new DomainError("VALIDATION", "件名を空にはできません");
        await client.query(
          `UPDATE orders SET
              title = COALESCE($2, title), style = COALESCE($3, style),
              contact_email = CASE WHEN $4::boolean THEN $5 ELSE contact_email END,
              director_rule = CASE WHEN $6::boolean THEN $7 ELSE director_rule END,
              counterparty_id = CASE WHEN $8::boolean THEN $9 ELSE counterparty_id END,
              matter_id = CASE WHEN $10::boolean THEN $11 ELSE matter_id END,
              agreement_id = CASE WHEN $12::boolean THEN $13 ELSE agreement_id END,
              contact_staff_id = CASE WHEN $14::boolean THEN $15 ELSE contact_staff_id END,
              updated_at = now()
            WHERE id = $1`,
          [id, str(input.title), input.style ?? null,
           input.contactEmail !== undefined, str(input.contactEmail),
           input.directorRule !== undefined, str(input.directorRule),
           input.counterpartyId !== undefined, input.counterpartyId ?? null,
           input.matterId !== undefined, input.matterId ?? null,
           input.agreementId !== undefined, input.agreementId ?? null,
           input.contactStaffId !== undefined, input.contactStaffId ?? null]);
        // 海外向け（289）。紙のことばとひな形が変わるので、生きている版があるうちは変えられない（補充・変更の書面が
        // 当初の発注書と違うことばになる）。外部ディレクターへの発注の紙（国内の固定の文言）は英文に無い。
        const nextIntl = input.intl ?? (order.intl === true);
        const nextKind = input.kind ?? (order.kind === "director" ? "director" : "standard");
        if (nextIntl && nextKind === "director" && (input.intl !== undefined || input.kind !== undefined)) {
          throw new DomainError("VALIDATION", "外部ディレクターへの発注は海外向け（英文）の発注書にできません（外部ディレクター業務の文言は国内の発注書だけにあります）");
        }
        if (input.intl !== undefined && input.intl !== (order.intl === true)) {
          const live = await client.query(
            "SELECT count(*)::int AS n FROM documents WHERE order_id = $1 AND status = 'issued'", [id]);
          if (Number((live.rows[0] as Row).n) > 0) {
            throw new DomainError("VALIDATION", "発行済みの版があるうちは、国内・海外向けを変えられません（版を無効にしてから変えてください）");
          }
          await client.query("UPDATE orders SET intl = $2, updated_at = now() WHERE id = $1", [id, input.intl]);
        }
        // 発注の種類（230）。発行後に変えると次の版の紙の題が変わる（変更として扱われる差分は出ないので、法務が判断する）。
        if (input.kind) await client.query("UPDATE orders SET kind = $2 WHERE id = $1", [id, input.kind]);
        if (input.matterId) await this.linkLinesToMatter(client, id);
        await recordAudit(client, { actor, action: "order.update", targetType: "order", targetId: id, detail: input });
        return { id };
      });
    } catch (error) { throw translate(error); }
  }

  private async insertLines(client: Queryable, orderId: number, conditionIds: number[], actor: string): Promise<number[]> {
    const ids = [...new Set(conditionIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (!ids.length) return [];
    const found = await client.query(
      "SELECT id, status, kind, condition_no FROM conditions WHERE id = ANY($1::bigint[])", [ids]);
    const byId = new Map(found.rows.map((r) => [Number((r as Row).id), String((r as Row).status ?? "")]));
    const missing = ids.filter((i) => !byId.has(i));
    if (missing.length) throw new DomainError("NOT_FOUND", `条件が見つかりません（${missing.join("、")}）`);
    const dead = ids.filter((i) => byId.get(i) === "void");
    if (dead.length) throw new DomainError("VALIDATION", `無効の条件は明細にできません（${dead.join("、")}）`);
    // 明細は業務委託の条件だけ。利用許諾条件は、受注者帰属の品目の「利用許諾条件」の表に作品 × 受注者で出る。
    const other = (found.rows as Row[]).filter((r) => String(r.kind) !== "service");
    if (other.length) {
      throw new DomainError("VALIDATION", `業務委託でない条件は明細にできません（${other.map((r) => str(r.condition_no) ?? String(r.id)).join("、")}）。`
        + "利用許諾条件は、権利を受注者に留保する品目の「利用許諾条件」の表に出ます");
    }
    await client.query(
      `INSERT INTO order_lines (order_id, condition_id, line_no, added_by)
       SELECT $1, x.id, (SELECT COALESCE(max(line_no), 0) FROM order_lines WHERE order_id = $1) + x.ord, $3
         FROM unnest($2::bigint[]) WITH ORDINALITY AS x(id, ord)
       ON CONFLICT (order_id, condition_id) DO NOTHING`, [orderId, ids, actor]);
    await this.linkLinesToMatter(client, orderId);
    return ids;
  }

  /**
   * 台帳の案件に、明細の条件を繋ぐ（案件の工程表に台帳の品目が出るように）。繋がっていれば何もしない。
   * 案件を変えたときは新しい案件にも繋ぐ（前の案件の繋がりは外さない。他の画面で繋いだものと区別できないため）。
   */
  private async linkLinesToMatter(client: Queryable, orderId: number) {
    await client.query(
      `INSERT INTO matter_links (matter_id, target_type, target_ref, relation, snapshot)
       SELECT o.matter_id, 'condition', l.condition_id::text, 'covers', jsonb_build_object('orderNo', o.order_no)
         FROM orders o JOIN order_lines l ON l.order_id = o.id
        WHERE o.id = $1 AND o.matter_id IS NOT NULL
       ON CONFLICT (matter_id, target_type, target_ref) DO NOTHING`, [orderId]);
  }

  async addLines(id: number, conditionIds: number[], actor: string) {
    try {
      return await inTransaction(this.database, async (client) => {
        await this.lockOrder(client, id);
        const added = await this.insertLines(client, id, conditionIds, actor);
        await client.query("UPDATE orders SET updated_at = now() WHERE id = $1", [id]);
        await recordAudit(client, { actor, action: "order.lines_add", targetType: "order", targetId: id, detail: { added } });
        return { added };
      });
    } catch (error) { throw translate(error); }
  }

  /** 明細の行を外す。発行済みの版にある行を外すと、次の発行は変更になる（判定に出る）。 */
  async removeLine(id: number, conditionId: number, actor: string) {
    try {
      return await inTransaction(this.database, async (client) => {
        await this.lockOrder(client, id);
        const r = await client.query("DELETE FROM order_lines WHERE order_id = $1 AND condition_id = $2 RETURNING condition_id",
          [id, conditionId]);
        if (!r.rows[0]) throw new DomainError("NOT_FOUND", `この台帳に条件 ${conditionId} の行はありません`);
        await client.query("UPDATE orders SET updated_at = now() WHERE id = $1", [id]);
        await recordAudit(client, { actor, action: "order.line_remove", targetType: "order", targetId: id, detail: { conditionId } });
        return { removed: conditionId };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 欄の値・状態を入れる（D4・D5）。
   *   ・set：値を入れる。値を空にすると条件の値に戻す（明細の欄）
   *   ・open：未定にする。未定にできる欄だけ、理由と予定日が必須。仕様が決まっている発注では置けない
   *   ・blank：任意の欄を空のまま出す
   * 発行済みの台帳では、未定 → 値ありを「確定」、未定の予定日の変更を「延長」として経過にも残す。
   */
  async setField(id: number, input: FieldInput, actor: string) {
    checkField(input);
    try {
      return await inTransaction(this.database, async (client) => {
        const order = await this.lockOrder(client, id);
        const r = await this.applyField(client, id, order, input, actor);
        await client.query("UPDATE orders SET updated_at = now() WHERE id = $1", [id]);
        return r;
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 表（明細のマトリックス）で直した欄をまとめて入れる。1 つのトランザクションで当て、どれかが通らなければ何も変えない。
   * 確定の根拠（basis）は、確定にあたる欄にだけ使う。
   */
  async setFields(id: number, inputs: FieldInput[], basis: string | null, actor: string) {
    if (!inputs.length) throw new DomainError("VALIDATION", "直した事項がありません");
    inputs.forEach((input, i) => {
      try { checkField(input); }
      catch (error) { throw new DomainError("VALIDATION", `${i + 1} 件目：${(error as Error).message}`); }
    });
    try {
      return await inTransaction(this.database, async (client) => {
        const order = await this.lockOrder(client, id);
        const results = [];
        for (const input of inputs) {
          results.push(await this.applyField(client, id, order, { ...input, basis: input.basis ?? basis }, actor));
        }
        await client.query("UPDATE orders SET updated_at = now() WHERE id = $1", [id]);
        const warnings = results.map((r) => r.warning).filter((w): w is string => Boolean(w));
        return {
          count: results.length,
          extended: results.filter((r) => r.extended).length,
          confirmed: results.filter((r) => r.confirmed).length,
          warning: warnings.length ? warnings.join("。") : null
        };
      });
    } catch (error) { throw translate(error); }
  }

  private async applyField(client: Queryable, id: number, order: Row, input: FieldInput, actor: string) {
    const conditionId = input.conditionId ?? null;
    const def = (conditionId === null ? orderFieldOf(input.key) : lineFieldOf(input.key))!;
    const reason = str(input.reason);
    const dueOn = str(input.dueOn);
    if (input.state === "open" && order.style === "fixed") {
      throw new DomainError("VALIDATION", "仕様が決まっている発注には未定の事項を置けません。台帳の種類を変えてから");
    }
    if (conditionId !== null) {
      const on = await client.query("SELECT 1 FROM order_lines WHERE order_id = $1 AND condition_id = $2", [id, conditionId]);
      if (!on.rows[0]) throw new DomainError("VALIDATION", `この台帳の明細に条件 ${conditionId} はありません`);
    }
    const prevR = await client.query(
      `SELECT state, due_on, reason, extended_count FROM order_fields
        WHERE order_id = $1 AND COALESCE(condition_id, 0) = COALESCE($2::bigint, 0) AND field_key = $3`,
      [id, conditionId, input.key]);
    const prev = prevR.rows[0] as Row | undefined;
    const issued = order.state === "active";
    const prevDue = dateOnly(prev?.due_on);
    const extending = issued && prev?.state === "open" && input.state === "open" && prevDue !== dueOn;
    const confirming = issued && prev?.state === "open" && input.state === "set";
    const value = input.state === "set" ? normalizeValue(input.value) : null;
    await client.query(
      `INSERT INTO order_fields (order_id, condition_id, field_key, state, value, source, reason, due_on,
                                 extended_count, extension_log, confirm_basis, updated_at, updated_by)
       VALUES ($1, $2, $3, $4, $5::jsonb, 'manual', $6, $7::date, $8, $9::jsonb, $10::jsonb, now(), $11)
       ON CONFLICT (order_id, (COALESCE(condition_id, 0)), field_key) DO UPDATE SET
         state = EXCLUDED.state, value = EXCLUDED.value, source = 'manual',
         reason = EXCLUDED.reason, due_on = EXCLUDED.due_on,
         extended_count = order_fields.extended_count + $12,
         extension_log = order_fields.extension_log || EXCLUDED.extension_log,
         confirm_basis = COALESCE(EXCLUDED.confirm_basis, order_fields.confirm_basis),
         updated_at = now(), updated_by = EXCLUDED.updated_by`,
      [id, conditionId, input.key, input.state, value === null ? null : JSON.stringify(value),
       input.state === "open" ? reason : null, input.state === "open" ? dueOn : null,
       extending ? 1 : 0,
       JSON.stringify(extending ? [{ from: prevDue, to: dueOn, reason, at: new Date().toISOString(), by: actor }] : []),
       confirming && str(input.basis) ? JSON.stringify({ basis: str(input.basis), at: new Date().toISOString() }) : null,
       actor, extending ? 1 : 0]);
    if (extending || confirming) {
      await client.query(
        `INSERT INTO order_events (order_id, condition_id, event_type, occurred_on, actor_email, via, detail)
         VALUES ($1, $2, $3, (now() AT TIME ZONE 'Asia/Tokyo')::date, $4, $6, $5::jsonb)`,
        [id, conditionId, extending ? "extend" : "confirm", actor,
         JSON.stringify(extending ? { key: input.key, from: prevDue, to: dueOn, reason }
                                  : { key: input.key, value, basis: str(input.basis) }), input.via ?? "legal"]);
    }
    await recordAudit(client, { actor, action: "order.field", targetType: "order", targetId: id,
      detail: { conditionId, key: input.key, state: input.state, ...(extending ? { extend: { from: prevDue, to: dueOn } } : {}),
                ...(confirming ? { confirm: true } : {}) } });
    const extendedCount = Number(prev?.extended_count ?? 0) + (extending ? 1 : 0);
    // 明細の欄に値を入れたら、条件明細にも同じ値を書く（台帳・条件明細・発注書の値をそろえる。orders/sync.ts）。
    // 書けなかったもの（実績・支払のある条件の金額など）は理由を返して画面に出す。
    const synced = conditionId !== null && input.state === "set" && value !== null && value !== ""
      ? await ledgerToCondition(client, { conditionId, key: input.key, value, actor, why: `発注台帳 ${order.order_no ?? id} で直した値を反映` })
      : null;
    const syncNote = synced?.skipped.length ? synced.skipped.map((x) => `${x.label}：${x.reason}`).join("。") : null;
    return { key: input.key, conditionId, state: input.state, extended: extending, confirmed: confirming,
             conditionSynced: synced?.applied.length ?? 0,
             // 延長は何回でもよい（2026-12-01 の決定）。そのたびに変更合意を書面にして受注者へメールで通知する。
             warning: syncNote ?? (extending
               ? `${def.label}の予定期日を延ばしました（${extendedCount} 回目）。変更合意を書面にして受注者へ通知してください（「いま発行すると」から補充を出すと、送付の下書きが通知に付きます）` : null) };
  }

  /** 経過を手で入れる（提出・変更の求め・協議の申出・校了の通知・記録）。 */
  async addEvent(id: number, input: { type: OrderEventType; conditionId?: number | null; occurredOn: string;
                                      detail?: Record<string, unknown>; via?: EventVia }, actor: string) {
    if (!MANUAL_EVENT_TYPES.includes(input.type)) {
      throw new DomainError("VALIDATION", `${EVENT_LABEL[input.type] ?? input.type}は手で入れられません`);
    }
    if (!isDate(str(input.occurredOn) ?? "")) throw new DomainError("VALIDATION", "日付は 2027-01-31 の形で入れてください");
    try {
      return await inTransaction(this.database, async (client) => {
        const order = await this.lockOrder(client, id);
        // 校了の通知は、その品目の受領日。条件の実績（納品）と支払期日を同じ取引で立てる（§7）。
        let receipt: ReceiptResult | null = null;
        if (input.type === "final_notice") {
          if (!input.conditionId) throw new DomainError("VALIDATION", "校了の通知は品目を選んで記録してください（品目ごとの受領日になります）");
          if (order.state === "drafting") throw new DomainError("VALIDATION", "発行前の台帳には校了の通知を記録できません。先に発注書を出してください");
          receipt = await recordReceipt(client, this.events, { orderId: id, conditionId: input.conditionId, receiptOn: input.occurredOn, actor });
        }
        const r = await client.query(
          `INSERT INTO order_events (order_id, condition_id, event_type, occurred_on, actor_email, via, detail)
           VALUES ($1, $2, $3, $4::date, $5, $7, $6::jsonb) RETURNING id`,
          [id, input.conditionId ?? null, input.type, input.occurredOn, actor,
           JSON.stringify({ ...(input.detail ?? {}), ...(receipt ?? {}) }), input.via ?? "legal"]);
        await client.query("UPDATE orders SET updated_at = now() WHERE id = $1", [id]);
        const eventId = Number((r.rows[0] as Row).id);
        await recordAudit(client, { actor, action: "order.event", targetType: "order", targetId: id,
                                    detail: { eventId, type: input.type, conditionId: input.conditionId ?? null } });
        return { id: eventId, receipt,
                 warning: receipt?.over60 ? `支払期日 ${receipt.payOn} は受領日から 60 日を超えます（月単位の締めの運用か確かめてください）` : null };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * みなし受領（§7・D11）。最後に発行した版の校了予定日が来ていて、その品目に提出があり、校了の通知がまだの品目を、
   * 校了予定日で受領にする（実績・支払期日まで）。提出の無い品目は「未提出のまま過ぎた」で返す（書かない）。
   * orderId を渡せばその台帳だけ、渡さなければ進行中の台帳すべて（ジョブ）。
   */
  async deemReceipts(orderId: number | null, actor: string, today = tokyoToday()) {
    const ids = orderId ? [orderId] : (await this.database.query(
      "SELECT id FROM orders WHERE state = 'active' ORDER BY id")).rows.map((r) => Number((r as Row).id));
    const deemed: Array<ReceiptResult & { orderId: number; name: string }> = [];
    const missing: Array<{ orderId: number; conditionId: number; due: string; name: string }> = [];
    const failed: Array<{ orderId: number; conditionId: number; message: string }> = [];
    for (const oid of ids) {
      const snapR = await this.database.query(
        `SELECT order_snapshot FROM documents WHERE order_id = $1 AND status = 'issued'
          ORDER BY revision_no DESC LIMIT 1`, [oid]);
      const snapshot = ((snapR.rows[0] as Row | undefined)?.order_snapshot ?? null) as OrderSnapshot | null;
      if (!snapshot) continue;
      const evR = await this.database.query(
        `SELECT condition_id, event_type FROM order_events
          WHERE order_id = $1 AND status = 'active' AND condition_id IS NOT NULL
            AND event_type IN ('submission', 'final_notice', 'deemed_receipt')`, [oid]);
      const submitted = new Set<number>();
      const received = new Set<number>();
      for (const e of evR.rows as Row[]) {
        (e.event_type === "submission" ? submitted : received).add(Number(e.condition_id));
      }
      const c = deemedCandidates(snapshot, today, submitted, received);
      missing.push(...c.missing.map((m) => ({ orderId: oid, ...m })));
      for (const d of c.deem) {
        try {
          const r = await inTransaction(this.database, async (client) => {
            await this.lockOrder(client, oid);
            const receipt = await recordReceipt(client, this.events,
              { orderId: oid, conditionId: d.conditionId, receiptOn: d.due, actor, deemed: true });
            await client.query(
              `INSERT INTO order_events (order_id, condition_id, event_type, occurred_on, actor_email, via, detail)
               VALUES ($1, $2, 'deemed_receipt', $3::date, $4, 'job', $5::jsonb)`,
              [oid, d.conditionId, d.due, actor, JSON.stringify({ ...receipt, note: "校了予定日に提出があり、校了の通知が無かったため" })]);
            return receipt;
          });
          deemed.push({ ...r, orderId: oid, name: d.name });
        } catch (error) {
          failed.push({ orderId: oid, conditionId: d.conditionId, message: (translate(error) as Error).message });
        }
      }
    }
    return { deemed, missing, failed };
  }

  /** 誤記録の経過を無効にする（消さない）。 */
  async voidEvent(id: number, eventId: number, reason: string, actor: string) {
    if (!str(reason)) throw new DomainError("VALIDATION", "無効にする理由を入れてください");
    try {
      // 受領（校了の通知・みなし受領）なら、立てた実績（納品）も取り消す。検収書・支払に繋がっていれば
      // 実績の取り消しが断る（先に検収書・支払を直す）。
      const ev = (await this.database.query(
        "SELECT event_type, condition_id, detail FROM order_events WHERE id = $1 AND order_id = $2 AND status = 'active'",
        [eventId, id])).rows[0] as Row | undefined;
      const conditionEventId = int((ev?.detail as Row | undefined)?.conditionEventId);
      if (ev && conditionEventId && (ev.event_type === "final_notice" || ev.event_type === "deemed_receipt")) {
        await this.events.void(Number(ev.condition_id), conditionEventId, `発注台帳の受領を無効にした：${reason}`, actor);
      }
      return await inTransaction(this.database, async (client) => {
        const r = await client.query(
          `UPDATE order_events SET status = 'void', detail = detail || jsonb_build_object('void_reason', $3::text, 'void_by', $4::text)
            WHERE id = $2 AND order_id = $1 AND status = 'active' RETURNING id`, [id, eventId, reason, actor]);
        if (!r.rows[0]) throw new DomainError("NOT_FOUND", `経過 ${eventId} は無いか、すでに無効です`);
        await recordAudit(client, { actor, action: "order.event_void", targetType: "order", targetId: id, detail: { eventId, reason } });
        return { id: eventId };
      });
    } catch (error) { throw translate(error); }
  }

  /** 台帳を無効にする（発行した版が無いときだけ。発行後は版ごとに文書の無効で扱う）。 */
  async voidOrder(id: number, reason: string, actor: string) {
    if (!str(reason)) throw new DomainError("VALIDATION", "無効にする理由を入れてください");
    try {
      return await inTransaction(this.database, async (client) => {
        await this.lockOrder(client, id);
        const docs = await client.query("SELECT count(*)::int AS n FROM documents WHERE order_id = $1 AND status = 'issued'", [id]);
        if (Number((docs.rows[0] as Row).n) > 0) {
          throw new DomainError("CONFLICT", "発行した版がある台帳は無効にできません。版の文書を先に無効にしてください");
        }
        await client.query("UPDATE orders SET state = 'void', updated_at = now() WHERE id = $1", [id]);
        await recordAudit(client, { actor, action: "order.void", targetType: "order", targetId: id, detail: { reason } });
        return { id };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 発注書の名義（受注者）を変える。締結の前だけ（2026-12-10）。
   *
   * 発行した版がまだ締結されていなければ、受注者を取り違えた紙として扱い、全文の発注書を出し直す：
   *   1. 明細の条件の相手先・台帳の相手先・発注書の器（個別契約）の相手先を新しい名義にする
   *   2. 受注者の担当者（通知先）を新しい名義の主担当にする（いなければ空にする。前の名義の人を残さない）
   *   3. 生きている版をすべて無効にする（理由に名義の変更を残す）
   *   4. 次の発行は当初の発注（全文）になり、紙に「…付け発注書（発注番号 …）の内容を改めて明示し、これに代わるもの」と書く
   * 発行は人が台帳のプレビューを確かめてから押す（敬称・源泉徴収・登録番号が名義に合わせて変わるため）。
   * 締結済みの版があれば断る（受注者が承諾した契約の当事者は、台帳からは変えない）。
   */
  async rename(id: number, input: { partyId: number; reason: string }, actor: string): Promise<{
    id: number; from: string | null; to: string; voided: Array<{ id: number; documentNo: string | null }>; conditions: number;
    masterReleased: string | null;
  }> {
    const reason = String(input.reason ?? "").trim();
    if (!reason) throw new DomainError("VALIDATION", "名義を変える理由を入れてください（例：受注者からの申出により個人名義に変更）");
    const order = await this.get(id);
    if (order.state === "void" || order.state === "closed") throw new DomainError("CONFLICT", "この台帳は名義を変えられません");
    const party = (await this.database.query(
      "SELECT id, name, kind, email, phone FROM parties WHERE id = $1", [input.partyId])).rows[0] as Row | undefined;
    if (!party) throw new DomainError("NOT_FOUND", `取引先 ${input.partyId} が見つかりません`);
    const live = (await this.database.query(
      `SELECT d.id, d.document_no, d.revision_no, (d.issued_at AT TIME ZONE 'Asia/Tokyo')::date::text AS issued_on,
              a.status AS agreement_status
         FROM documents d LEFT JOIN agreements a ON a.id = d.agreement_id
        WHERE d.order_id = $1 AND d.status = 'issued'
        ORDER BY d.revision_no, d.id`, [id])).rows as Row[];
    const executed = live.filter((d) => String(d.agreement_status ?? "") === "executed");
    if (executed.length) {
      throw new DomainError("CONFLICT", `${executed.map((d) => str(d.document_no) ?? `#${d.id}`).join("・")} は締結済みです。`
        + "締結した発注の受注者は台帳からは変えられません（受注者との合意で解約し、新しい名義で発注し直してください）");
    }
    const lineIds = order.lines.map((l) => l.conditionId);
    const others = lineIds.length ? Number(((await this.database.query(
      "SELECT count(*)::int AS n FROM conditions WHERE id = ANY($1::bigint[]) AND counterparty_id IS DISTINCT FROM $2",
      [lineIds, Number(party.id)])).rows[0] as Row).n) : 0;
    if (order.counterparty?.id === Number(party.id) && !others) {
      throw new DomainError("VALIDATION", `この台帳はもう ${str(party.name) ?? ""} の名義です`);
    }
    // 版に支払が立っていれば、無効にする前に止める（途中まで無効にして止まらないように）。
    for (const d of live) {
      const onDoc = await this.database.query(
        "SELECT id FROM condition_events WHERE document_id = $1 AND status = 'active'", [Number(d.id)]);
      const eventIds = (onDoc.rows as Row[]).map((e) => Number(e.id));
      const blocking = eventIds.length ? await blockingPayments(this.database, { eventIds }) : [];
      if (blocking.length) {
        throw new DomainError("CONFLICT", `${str(d.document_no) ?? `#${d.id}`} の実績には支払 ${blocking.map((x) => x.paymentNo ?? `#${x.id}`).join("・")} が立っています。`
          + "名義を変えるなら、先にその支払を取り消してください");
      }
    }
    const fromName = order.counterparty?.name ?? null;
    const toName = String(party.name ?? "");
    const contact = (await this.database.query(
      `SELECT name, email, phone FROM party_contacts
        WHERE party_id = $1 AND (role = 'primary' OR 'primary' = ANY(COALESCE(roles, ARRAY[]::text[])))
        ORDER BY id LIMIT 1`, [Number(party.id)]).catch(() => ({ rows: [] as Row[] }))).rows[0] as Row | undefined;
    const isIndividual = String(party.kind ?? "") === "individual";
    const vendorContact = contact
      ? { name: str(contact.name) ?? "", email: str(contact.email) ?? "", phone: str(contact.phone) ?? "" }
      : isIndividual ? { name: toName, email: str(party.email) ?? "", phone: str(party.phone) ?? "" }
      : { name: "", email: "", phone: "" };
    // 新しい紙に引く「代わる」元。いちばん前の生きている版（補充・変更はそれと一体）。
    const base = live[0] ? { documentId: Number(live[0].id), documentNo: str(live[0].document_no), issuedOn: str(live[0].issued_on) } : null;
    let masterReleased: string | null = null;
    try {
      await inTransaction(this.database, async (client) => {
        const locked = await this.lockOrder(client, id);
        if (lineIds.length) {
          const changed = await client.query(
            `UPDATE conditions SET counterparty_id = $2, updated_at = now()
              WHERE id = ANY($1::bigint[]) AND counterparty_id IS DISTINCT FROM $2
              RETURNING id, condition_no`, [lineIds, Number(party.id)]);
          for (const c of changed.rows as Row[]) {
            await recordAudit(client, { actor, action: "condition.change_counterparty", targetType: "condition", targetId: Number(c.id),
              detail: { to: Number(party.id), name: toName, via: "order.rename", orderId: id } });
          }
        }
        await client.query("UPDATE orders SET counterparty_id = $2, updated_at = now() WHERE id = $1", [id, Number(party.id)]);
        // 前の名義と結んだ基本契約は新しい名義には効かない。台帳の基本契約と、条件明細が直接指す基本契約を外す
        // （新しい名義の基本契約は台帳の内容タブで選び直す。外さないと発行で「基本契約と条件明細の相手先が違います」になる）。
        const masterOff = (await client.query(
          `UPDATE orders o SET agreement_id = NULL, updated_at = now()
             FROM agreements a
            WHERE o.id = $1 AND a.id = o.agreement_id
              AND (SELECT resolved_id FROM v_party_resolved WHERE party_id = a.counterparty_id)
                  IS DISTINCT FROM (SELECT resolved_id FROM v_party_resolved WHERE party_id = $2)
            RETURNING a.agreement_no`, [id, Number(party.id)])).rows[0] as Row | undefined;
        if (lineIds.length) {
          await client.query(
            `UPDATE conditions c SET agreement_id = NULL, updated_at = now()
               FROM agreements a
              WHERE c.id = ANY($1::bigint[]) AND a.id = c.agreement_id AND COALESCE(a.kind, 'master') = 'master'
                AND a.order_document_id IS NULL
                AND (SELECT resolved_id FROM v_party_resolved WHERE party_id = a.counterparty_id)
                    IS DISTINCT FROM (SELECT resolved_id FROM v_party_resolved WHERE party_id = $2)`,
            [lineIds, Number(party.id)]);
        }
        masterReleased = masterOff ? str(masterOff.agreement_no) ?? "（番号なし）" : null;
        // 発注書の器（個別契約）の相手先も新しい名義に（文書の相手先・送る相手が器から引かれるため）。
        await client.query(
          `UPDATE agreements a SET counterparty_id = $2, updated_at = now()
             FROM documents d
            WHERE d.order_id = $1 AND a.order_document_id = d.id AND a.counterparty_id IS DISTINCT FROM $2`,
          [id, Number(party.id)]);
        // 受注者の担当者（通知先）は新しい名義の人に。前の名義の人を紙と通知に残さない。
        for (const [key, value] of [["VENDOR_CONTACT_NAME", vendorContact.name], ["VENDOR_EMAIL", vendorContact.email],
                                    ["VENDOR_CONTACT_PHONE", vendorContact.phone]] as const) {
          await this.applyField(client, id, locked, { conditionId: null, key, state: value ? "set" : "blank", value: value || null,
                                                       basis: "名義の変更" }, actor);
        }
        await client.query(
          `INSERT INTO order_events (order_id, event_type, occurred_on, actor_email, via, detail)
           VALUES ($1, 'note', (now() AT TIME ZONE 'Asia/Tokyo')::date, $2, 'legal', $3::jsonb)`,
          [id, actor, JSON.stringify({ kind: "rename", text: `名義を ${fromName ?? "（未設定）"} から ${toName} に変更（${reason}）`,
                                       fromPartyId: order.counterparty?.id ?? null, toPartyId: Number(party.id), reason,
                                       ...(base ? { replaces: base } : {}) })]);
        await recordAudit(client, { actor, action: "order.rename", targetType: "order", targetId: id,
          detail: { from: order.counterparty?.id ?? null, to: Number(party.id), name: toName, reason,
                    documents: live.map((d) => Number(d.id)) } });
      });
    } catch (error) { throw translate(error); }
    // 版を無効にする（新しいものから）。名義を直したあとなので、途中で止まっても台帳は新しい名義のまま出し直せる。
    const voided: Array<{ id: number; documentNo: string | null }> = [];
    for (const d of [...live].reverse()) {
      await this.documents.void(Number(d.id), `名義変更のため出し直し（${fromName ?? "（未設定）"} → ${toName}）：${reason}`, actor);
      voided.push({ id: Number(d.id), documentNo: str(d.document_no) });
    }
    return { id, from: fromName, to: toName, voided, conditions: lineIds.length, masterReleased };
  }

  /**
   * 名義を変えたときの「代わる」元（rename が台帳の記録に残したもの）。そのあとに発行していなければ、次の当初の発注に引く。
   */
  private async renameReplaces(id: number): Promise<OrderDetail["supersedes"]> {
    const r = await this.database.query(
      `SELECT e.detail -> 'replaces' AS replaces
         FROM order_events e
        WHERE e.order_id = $1 AND e.status = 'active' AND e.event_type = 'note' AND e.detail ->> 'kind' = 'rename'
          AND e.detail ? 'replaces'
          AND NOT EXISTS (SELECT 1 FROM order_events i WHERE i.order_id = e.order_id AND i.event_type = 'issue'
                           AND i.status = 'active' AND i.id > e.id)
        ORDER BY e.id DESC LIMIT 1`, [id]);
    const x = (r.rows[0] as Row | undefined)?.replaces as Row | undefined;
    if (!x || !str(x.documentNo)) return null;
    return { documentId: x.documentId == null ? null : Number(x.documentId), documentNo: str(x.documentNo), issuedOn: str(x.issuedOn) };
  }

  /** 台帳のいまから文書の下書きの入力を組む（明細は条件の種に台帳を重ね、前回の版と比べた印を付ける）。 */
  private async compose(id: number, change: ChangeInput = {}, opts: { supplementOnly?: boolean; paperKind?: PaperKind } = {}) {
    const order = await this.get(id);
    const fields: FieldRow[] = order.fields;
    const conditionIds = order.lines.map((l) => l.conditionId);
    const prev = await this.database.query(
      `SELECT revision_no, order_snapshot FROM documents
        WHERE order_id = $1 AND status = 'issued' ORDER BY revision_no DESC LIMIT 1`, [id]);
    const prevRow = prev.rows[0] as Row | undefined;
    let prevSnapshot = (prevRow?.order_snapshot ?? null) as OrderSnapshot | null;
    // 前の版の写しは、発行したときの条件の id を持つ。そのあと条件明細が改訂されていれば、いまの版の id に読み替える
    // （同じ品目を「外した行」「足した行」と数えない）。
    if (prevSnapshot && conditionIds.length) {
      const versions = await this.database.query(
        `SELECT x.id AS old_id, l.condition_id AS cur_id
           FROM order_lines l JOIN conditions c ON c.id = l.condition_id
           JOIN conditions x ON COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id)
          WHERE l.order_id = $1 AND x.id <> l.condition_id`, [id]);
      const current = new Map((versions.rows as Row[]).map((x) => [Number(x.old_id), Number(x.cur_id)]));
      if (current.size && Array.isArray(prevSnapshot.lines)) {
        prevSnapshot = { ...prevSnapshot, lines: prevSnapshot.lines.map((l) => (
          current.has(Number(l.conditionId)) ? { ...l, conditionId: current.get(Number(l.conditionId))! } : l)) };
      }
    }
    const maxR = await this.database.query(
      // 版の番号は、無効にした版も数えて進める（無効にした第 2 版の番号 -v2 は文書に残る。次は -v3）。
      // 無効を除いて数えると、次の版が同じ番号（-v2）になって、発行で番号が重なって失敗していた（2026-12-03）。
      "SELECT COALESCE(max(revision_no), 0)::int AS n FROM documents WHERE order_id = $1", [id]);
    // 当初の発注（生きている発行済みの版がまだ無い）か。第 1 版を無効にして出し直すときも当初の発注。
    const isFirstIssue = !prevRow;
    // 名義を変えて出し直すとき（rename）は、無効にした前の名義の版に「代わる」と書く。既存の発注書から起こした台帳の引用より先。
    const replaces = isFirstIssue ? await this.renameReplaces(id) : null;
    const nextRevisionNo = Number((maxR.rows[0] as Row | undefined)?.n ?? 0) + 1;
    // _orderLedger：明細を条件そのもので組む（受領で立てた予定の回から組まない。documents/issue-service.ts の chosenRefs）。
    // 発注者の担当者（社員）は _ownerStaffId で渡す（文書の担当者の選び方と同じ。STAFF_* に出る）。
    const ledgerInputs = { ...orderInputs(fields), ...(order.contactStaff ? { _ownerStaffId: order.contactStaff.id } : {}) };
    // 台帳の「本件業務の特約」は SPECIAL_TERMS ではなく _orderSpecialTerms で渡す（2026-12-05）。手入力の SPECIAL_TERMS は
    // 自動の特約（初版の利用許諾料の発注）を丸ごと置き換えるので、台帳に書くと自動の特約が紙から消えていた。
    // 文書の文脈（template-context.ts の orderSpecialTerms）が 自動 → 台帳 の順に並べる。写し（比べる値）は台帳の値のまま。
    const { SPECIAL_TERMS: ledgerSpecialTerms, ...paperInputs } = ledgerInputs as Record<string, unknown>;
    // 写しには担当者の名前も残す（補充の書面で 変更前 → 変更後 を名前で出す）。
    const staffLabel = order.contactStaff ? [order.contactStaff.department, order.contactStaff.name].filter(Boolean).join("　") : "";
    // 発注全体の未定の欄は紙の「発注の内容」と未定の一覧に出す（documents/po-sheet.ts の orderOpen）。
    const orderOpen = orderOpenOf(fields);
    const alertSettings = await this.database.query("SELECT value FROM settings WHERE key = $1", [ORDER_ALERT_KEY]);
    const mailCc = readOrderAlertSettings((alertSettings.rows[0] as Row | undefined)?.value).mailCc;
    const inputs: Record<string, unknown> = { PROJECT_TITLE: order.title, title: order.title, _orderLedger: true, ...paperInputs,
                                              ...(typeof ledgerSpecialTerms === "string" && ledgerSpecialTerms.trim()
                                                ? { _orderSpecialTerms: ledgerSpecialTerms } : {}),
                                              ...(mailCc ? { _orderMailCc: mailCc } : {}),
                                              ...(orderOpen.length ? { _orderOpen: orderOpen } : {}),
                                              // 外部ディレクターへの発注（紙の題と業務の範囲の節）。
                                              ...(order.kind === "director" && !order.intl ? { _director: true } : {}),
                                              // 差し替え元（既存の発注書から起こした台帳の第 1 版だけ）。
                                              ...(replaces ? { _supersedes: replaces }
                                                : order.supersedes && isFirstIssue ? { _supersedes: order.supersedes } : {}) };
    // 海外向け（289）は英文の発注書のひな形で出す。台帳の欄・写し・判定は国内と同じ。
    const base: DraftInput = {
      templateKey: order.intl ? INTL_ORDER_TEMPLATE : "purchase_order", conditionIds,
      matterId: order.matterId, agreementId: order.agreementId, manualInputs: inputs
    };
    // 種（条件から組んだ明細）を引く。手入力の items を渡さないと、文書は条件から行を組む。
    const seeded = conditionIds.length ? await this.documents.preview(base) : null;
    const seeds = (seeded?.lines.find((l) => l.name === "items")?.rows ?? []) as Row[];
    // 海外向けのひな形は、明細の種の契約形態を英語（Contract for Work など）で返す。台帳の値と写しは国内と同じ語
    // （請負・準委任）で持つ（英語にするのは紙に出すときだけ。同じ品目を「契約形態が変わった」と数えない）。
    if (order.intl) for (const seed of seeds) if (seed.payment_terms) seed.payment_terms = contractFormJa(seed.payment_terms);
    // 英文の補充・変更の書面は単価に通貨コードを付ける（USD 1,200）。明細の条件の通貨（先頭の条件。紙の通貨コードと同じ決め方）。
    // 画面の明細の表も、この通貨で額を出す（国内の台帳でも外貨の条件はありうる）。
    const currency = conditionIds.length
      ? str(((await this.database.query(
          "SELECT to_jsonb(c) ->> 'currency' AS currency FROM conditions c WHERE c.id = $1", [conditionIds[0]])).rows[0] as Row | undefined)?.currency) ?? "JPY"
      : "JPY";
    // 定期払いの回（予定の定期の回）が立っている条件は、回数を数量に出す：1 回あたり × 回数（紙は「1月あたり ¥250,000 × 12回」）。
    // 条件そのものは 1 回分の額しか持たないので、そのままだと「× 1回」・小計 1 回分になる。回の額が揃っているときだけ
    // （回ごとに額が違う条件はそのまま）。日額の定期払いは 日額 × 日数 で出すので触らない（template-context.ts の orderCalcExtras）。
    if (conditionIds.length) {
      const rounds = await this.database.query(
        // 回は条件の版をまたいで数える（改訂すると、実績の付いた回は旧版に、残りの回は新しい版に分かれる）。
        `SELECT c.id AS condition_id, max(c.currency) AS currency, count(*)::int AS n, min(s.planned_amount) AS lo, max(s.planned_amount) AS hi, sum(s.planned_amount) AS total
           FROM conditions c
           JOIN conditions x ON COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id) AND x.status <> 'void'
           JOIN condition_schedules s ON s.condition_id = x.id AND s.trigger_kind = 'periodic'
          WHERE c.id = ANY($1::bigint[])
          GROUP BY c.id`, [conditionIds]);
      const byCondition = new Map((rounds.rows as Row[]).map((x) => [Number(x.condition_id), x]));
      for (const seed of seeds) {
        const x = byCondition.get(Number(seed.condition_id));
        if (!x || Number(x.n) < 1 || Number(x.lo) !== Number(x.hi) || !(Number(x.lo) > 0)) continue;
        if (String(seed.period_unit ?? "") === "day") continue;
        // _rounds：数量は回数（予定の回から数えたもの）。発行のときに条件明細の数量・金額へ書き戻さない（documents/write-back.ts）。
        // 回の額は最小通貨単位（EUR なら セント）。明細のほかの額と同じ、表示の単位に戻す（外貨で 100 倍に出ていた）。
        const cur = String(x.currency ?? "JPY");
        Object.assign(seed, { calc_method: "SUBSCRIPTION", unit_price: toMajor(Number(x.lo), cur), quantity: Number(x.n),
                              amount_ex_tax: toMajor(Number(x.total), cur), _rounds: true });
      }
    }
    const lines = overlayLines(seeds, fields);
    // 発注日は写しに入れない（紙の日付であって、取引の条件ではない。変えても変更の書面にしない）。
    const { ORDER_DATE: orderDate, ...snapshotInputs } = ledgerInputs as Record<string, unknown>;
    // 第 1 版だけ、発注日を発行の日付にする（文書の決定日と紙の「発注日」。プレビューにも効く）。
    if (isFirstIssue && typeof orderDate === "string" && orderDate) inputs._issuedOn = orderDate;
    let cur = snapshotOf(lines, orderSnapshotValues({ ...snapshotInputs, ...(staffLabel ? { _ownerStaff: staffLabel } : {}) }), orderOpen);
    let cls = classify(prevSnapshot, cur);
    // 補充と変更が混ざったら分けて出す（先に補充）。補充の版は、補充にあたるところだけを当てた写しで組む。
    let onlyItems: number[] | null = null;
    if (opts.supplementOnly && prevSnapshot && cls.kind === "split") {
      onlyItems = supplementOnlyItems(cls);
      cur = supplementsOnly(prevSnapshot, cur, cls);
      cls = classify(prevSnapshot, cur);
    }
    // 人が「変更の書面にする」と選んだら、補充にあたる確定・延長・担当者の変更も変更の書面 1 通に載せる（受注者の承諾の署名を取る）。
    const autoKind = cls.kind;
    if (opts.paperKind === "change" && prevSnapshot && (cls.kind === "supplement" || cls.kind === "split")) cls = { ...cls, kind: "change" };
    // 海外向けは印の「前の値」を素のまま渡す（英語の書き方にするのは紙の組み立て。documents/intl-po-sheet.ts）。
    const marked = order.intl ? withMarks(lines, cls.marks, (_key, text) => text) : withMarks(lines, cls.marks);
    // 補充・変更の書面（前回の版があって差分があるとき）。補充と変更が混ざれば変更として出す（承諾で確定もまとめて受ける）。
    let paper: RevisionPaper | null = null;
    if (prevSnapshot && (cls.kind === "supplement" || cls.kind === "change" || cls.kind === "split")) {
      const first = await this.database.query(
        `SELECT document_no, issued_at FROM documents WHERE order_id = $1 AND status = 'issued' ORDER BY revision_no LIMIT 1`, [id]);
      const f = first.rows[0] as Row | undefined;
      const basis = new Map<string, string>();
      for (const fr of (await this.database.query(
        `SELECT condition_id, field_key, confirm_basis FROM order_fields WHERE order_id = $1 AND confirm_basis IS NOT NULL`, [id])).rows as Row[]) {
        basis.set(`${fr.condition_id}:${fr.field_key}`, String((fr.confirm_basis as Row)?.basis ?? ""));
      }
      paper = revisionPaper(prevSnapshot, cur, cls, {
        kind: cls.kind === "supplement" ? "supplement" : "change", revisionNo: nextRevisionNo,
        baseNo: String(f?.document_no ?? order.orderNo), baseDate: dateOnly(f?.issued_at) ?? "",
        basis, changeCategory: change.category ?? null, changeReason: change.reason ?? null, costText: change.cost ?? null,
        ...(order.intl ? { lang: "en" as const, currency } : {})
      });
      if (onlyItems) { paper.affected = onlyItems; paper.only_affected = true; }
      inputs._revision = paper;
      inputs.ORDER_KIND = order.intl ? (paper.kind === "supplement" ? "Supplement" : "Amendment")
        : paper.kind === "supplement" ? "補充" : "変更";
    }
    const draft: DraftInput = { ...base, manualInputs: { ...inputs, items: marked } };
    return { order, fields, lines: marked, cur, cls, draft, nextRevisionNo, paper, autoKind, currency };
  }

  /** いま発行すると（§5 の右の欄）。種別・止めている欄・紙のプレビュー。 */
  async outlook(id: number, paperKind: PaperKind = "auto"): Promise<OrderOutlook> {
    try {
      const first = await this.compose(id);
      const auto = first.cls.kind;
      const chosen = validPaperKind(auto, paperKind);
      // 自動のままなら組み直さない（明細の種を引くので重い）。
      const { order, fields, lines, cls, draft, nextRevisionNo, paper, currency } = chosen === "auto" ? first : await this.compose(id, {},
        chosen === "supplement" && auto === "split" ? { supplementOnly: true } : { paperKind: chosen });
      const blockers = blockersOf(order.style, lines, fields);
      // 1 ページ目が収まらなければ、詰めて組み直す（行間・余白だけ。字の大きさと署名欄は変えない）。
      // それでも収まらなければ止める（署名欄が押し出され、クラウドサインの入力枠の位置がずれる）。
      const { preview, fit: pageFit } = order.lines.length ? await this.fittedPreview(draft) : { preview: null, fit: null };
      if (pageFit?.overflow) blockers.push({ conditionId: null, key: "page1", label: "1ページ目", message: pageFitMessage(pageFit) });
      const missing = (preview?.binding.missing ?? []).map((m: unknown) =>
        typeof m === "string" ? m : String((m as { label?: string; name?: string }).label ?? (m as { name?: string }).name ?? ""));
      // 変更の区分・理由は発行のときに入れるので、ここでは止めない（画面が入力欄を出す）。
      const reason = gateReason(cls.kind, blockers, missing, null);
      return {
        kind: cls.kind, kindLabel: chosen === "supplement" && auto === "split" ? "補充（変更にあたる事項は今回は出さない）" : KIND_LABEL[cls.kind],
        autoKind: auto, paperKind: chosen, paperChoices: paperChoicesFor(auto), blockers, missing,
        openCount: cls.openCount, marks: cls.marks, changes: cls.changes,
        canIssue: reason === null, reason, lines, currency,
        needsChangeInput: cls.kind === "change" || cls.kind === "split", changeCategories: CHANGE_CATEGORIES, paper,
        html: preview?.html ?? null,
        autoSpecialTerms: autoSpecialTermsOf(preview?.binding.values?.SPECIAL_TERMS, draft.manualInputs?._orderSpecialTerms),
        pageFit,
        nextRevisionNo, nextDocumentNo: revisionDocumentNo(order.orderNo, nextRevisionNo)
      };
    } catch (error) { throw translate(error); }
  }

  /**
   * 発行する。第 1 版（暫定版・発注書）、補充（受注者の承諾を要しない明示。署名なし）、変更（変更の区分・理由・費用の扱いを
   * 入れ、受注者の承諾の署名）。補充と変更が混ざれば変更として出す。文書の下書きを作って決定し、台帳の写しを文書に残す。
   * 決定に失敗したら下書きは捨てる。
   */
  async issue(id: number, actor: string, change: ChangeInput = {}, via: EventVia = "legal",
              opts: { supplementOnly?: boolean; paperKind?: PaperKind } = {}): Promise<IssuedDocument & { revisionNo: number; kind: string; supplement?: { documentNo: string | null; revisionNo: number } }> {
    // 外の道具（GAS の発注書ツール）から取り込んだ台帳は、紙を外で出している。アプリから出すと同じ番号の発注書が 2 通になる。
    const src = await this.database.query("SELECT to_jsonb(o) ->> 'source_system' AS source_system FROM orders o WHERE o.id = $1", [id]);
    if (str((src.rows[0] as Row | undefined)?.source_system)) {
      throw new DomainError("CONFLICT", "この発注は発注書の作成ツール（GAS）で発行しています。訂正・取消は作成ツールで行ってください（取り込みで台帳に反映されます）");
    }
    // 補充と変更が混ざっていれば分けて出す：先に補充（署名なし）、続けて変更（受注者の承諾）。
    // supplementOnly なら補充だけ出して止める（事業部の入力ページの「補充の書面を出す」）。
    // 人が出し方を選べる（paperKind）：変更＝補充にあたる事項も変更の書面 1 通にまとめる。補充＝補充にあたる事項だけを出す
    // （変更にあたる事項は台帳に残り、次の発行で変更の書面になる）。変更だけのときは補充にできない（受注者の承諾が要る）。
    const first = await this.compose(id, change);
    const paperKind = opts.paperKind && opts.paperKind !== "auto" ? opts.paperKind : null;
    if (paperKind) {
      if (validPaperKind(first.cls.kind, paperKind) !== paperKind) {
        throw new DomainError("VALIDATION", paperKind === "supplement"
          ? "受注者の承諾が要る変更があるので、補充の書面にはできません（変更の書面で出してください）"
          : "この差分は変更の書面にできません");
      }
      if (paperKind === "change") return this.issueOne(id, actor, change, via, { paperKind: "change" });
      if (first.cls.kind === "split") return this.issueOne(id, actor, {}, via, { supplementOnly: true });
    }
    if (first.cls.kind === "split") {
      if (!opts.supplementOnly) {
        // 変更の区分・理由・費用の扱いが無ければ、補充も出さずに止める（片方だけ出て止まらないように）。
        const reason = gateReason("change", blockersOf(first.order.style, first.lines, first.fields), [], change);
        if (reason) throw new DomainError("VALIDATION", reason);
      }
      const sup = await this.issueOne(id, actor, {}, via, { supplementOnly: true });
      if (opts.supplementOnly) return sup;
      const chg = await this.issueOne(id, actor, change, via);
      return { ...chg, supplement: { documentNo: sup.documentNo ?? null, revisionNo: sup.revisionNo } };
    }
    return this.issueOne(id, actor, change, via);
  }

  private async issueOne(id: number, actor: string, change: ChangeInput, via: EventVia,
                         opts: { supplementOnly?: boolean; paperKind?: PaperKind } = {}): Promise<IssuedDocument & { revisionNo: number; kind: string }> {
    const { order, fields, lines, cur, cls, draft, nextRevisionNo, paper } = await this.compose(id, change, opts);
    if (order.state === "void" || order.state === "closed") throw new DomainError("CONFLICT", "この台帳は発行できません");
    const blockers = blockersOf(order.style, lines, fields);
    const reason = gateReason(cls.kind, blockers, [], change);
    if (reason) throw new DomainError("VALIDATION", reason);
    // 1 ページ目が収まるか（発行する本文そのもので測る）。収まらなければ詰めて組み直し、詰めた本文で発行する。
    const { fit } = await this.fittedPreview(draft);
    if (fit?.overflow) throw new DomainError("VALIDATION", `発行できません：${pageFitMessage(fit)}`);
    const revisionKind = paper ? paper.kind : "initial";
    const created = await this.documents.createDraft(draft, actor);
    let issued: IssuedDocument;
    try {
      const issuedOn = typeof draft.manualInputs?._issuedOn === "string" ? String(draft.manualInputs._issuedOn) : null;
      issued = await this.documents.issue(created.id, actor, {
        ...(issuedOn ? { issuedOn } : {}),
        orderLink: { orderId: id, documentNo: revisionDocumentNo(order.orderNo, nextRevisionNo),
                     revisionNo: nextRevisionNo, revisionKind, snapshot: cur }
      });
    } catch (error) {
      await this.documents.discardDraft(created.id, "発注台帳からの発行に失敗したため捨てる", actor).catch(() => undefined);
      throw error;
    }
    try {
      await inTransaction(this.database, async (client) => {
        await client.query("UPDATE orders SET state = 'active', updated_at = now() WHERE id = $1 AND state = 'drafting'", [id]);
        await client.query(
          `INSERT INTO order_events (order_id, event_type, occurred_on, actor_email, via, detail)
           VALUES ($1, 'issue', (now() AT TIME ZONE 'Asia/Tokyo')::date, $2, $4, $3::jsonb)`,
          [id, actor, JSON.stringify({ documentId: issued.id, documentNo: issued.documentNo, revisionNo: nextRevisionNo,
                                       kind: cls.kind, revisionKind, openCount: cls.openCount,
                                       ...(paper?.kind === "change" ? { changeCategory: change.category ?? null, changeReason: change.reason ?? null } : {}) }), via]);
        await recordAudit(client, { actor, action: "order.issue", targetType: "order", targetId: id,
          detail: { documentId: issued.id, documentNo: issued.documentNo, revisionNo: nextRevisionNo, kind: cls.kind } });
      });
    } catch (error) { throw translate(error); }
    // 補充の書面は署名が要らないので、メールで交付する。送るメールの下書きを法務の通知に付ける（送るのは法務。§15 の 7）。
    // 下書きを作れなくても発行は済んでいるので止めない（通知に理由を出す）。
    if (revisionKind === "supplement") {
      await this.noteSupplementMail({ orderId: id, order, fields, paper, documentId: issued.id,
                                      documentNo: issued.documentNo ?? revisionDocumentNo(order.orderNo, nextRevisionNo),
                                      revisionNo: nextRevisionNo }).catch(() => undefined);
    }
    return { ...issued, revisionNo: nextRevisionNo, kind: cls.kind };
  }

  /**
   * 補充の書面を送るメールの下書き（法務の通知に付ける。notifications/service.ts の sendMail で送る）。
   * 宛先は受注者の担当者のメール（台帳の VENDOR_EMAIL）。CC は発注者の担当者と、法務のメールの宛先（発注台帳のアラートの設定）。
   * 受注者のメールが無ければ、下書きを付けずに「メールを入れてから送ってください」と知らせる。
   */
  private async noteSupplementMail(x: { orderId: number; order: OrderDetail; fields: FieldRow[]; paper: RevisionPaper | null;
                                        documentId: number; documentNo: string; revisionNo: number }) {
    const inputs = orderInputs(x.fields);
    const vendorEmail = typeof inputs.VENDOR_EMAIL === "string" ? inputs.VENDOR_EMAIL.trim() : "";
    const vendorName = typeof inputs.VENDOR_CONTACT_NAME === "string" ? inputs.VENDOR_CONTACT_NAME.trim() : "";
    const stored = await this.database.query("SELECT value FROM settings WHERE key = $1", [ORDER_ALERT_KEY]);
    const legal = readOrderAlertSettings((stored.rows[0] as Row | undefined)?.value).legalEmails;
    const staffEmail = x.order.contactStaff?.email?.trim() || null;
    const cc = [...new Set([...(staffEmail ? [staffEmail] : []), ...legal].map((e) => e.toLowerCase()))]
      .filter((e) => e !== vendorEmail.toLowerCase());
    const p = x.paper;
    const subject = x.order.intl ? `Supplement to Purchase Order ${x.order.orderNo} (${x.order.title})`
      : `【補充】発注書 ${x.documentNo} のご送付（${x.order.title}）`;
    const body = x.order.intl ? [
      `Dear ${vendorName || x.order.counterparty?.name || "Sir or Madam"},`, "",
      `Please find attached a notice supplementing Purchase Order No. ${x.order.orderNo}, which specifies matters that were left to be determined.`, "",
      `Document No.: ${x.documentNo} (Rev. ${x.revisionNo})`,
      ...(p?.defined.length ? ["", "Matters now specified:", ...p.defined.map((d) => `- ${d.item} / ${d.label}: ${d.value}`)] : []),
      ...(p?.extended.length ? ["", "Dates for specifying open matters (extended as agreed):",
        ...p.extended.map((d) => `- ${d.item} / ${d.label}: ${dateEn(d.from)} -> ${dateEn(d.to)}${d.reason ? ` (${d.reason})` : ""}`)] : []),
      ...(p?.contacts_changed ? ["", "Contacts for notices have changed as stated in the notice."] : []),
      ...(p?.still_open.length ? ["", `${p.still_open.length} matter(s) remain to be determined, as stated in the notice.`] : []),
      "",
      "This notice does not require your signature.",
      "If you object to its content, please let us know so that we can discuss it.",
      "", "Best regards,"
    ].join("\n") : [
      x.order.counterparty?.name ?? "", vendorName ? `${vendorName} 様` : "ご担当者様", "",
      "いつもお世話になっております。",
      `発注書（発注番号 ${x.order.orderNo}）で内容が定められなかった事項を補充する書面をお送りします。`, "",
      `書類番号：${x.documentNo}（第${x.revisionNo}版）`,
      ...(p?.defined.length ? ["", "■ 定めた事項", ...p.defined.map((d) => `・${d.item} の${d.label}：${d.value}`)] : []),
      ...(p?.extended.length ? ["", "■ 定める予定期日の変更（合意）", ...p.extended.map((d) => `・${d.item} の${d.label}：${d.from} → ${d.to}${d.reason ? `（${d.reason}）` : ""}`)] : []),
      ...(p?.contacts_changed ? ["", "■ 担当者・通知先の変更（書面のとおり）"] : []),
      ...(p?.still_open.length ? ["", `なお、内容が定められない事項が ${p.still_open.length} 件あります（書面のとおり）。`] : []),
      "",
      "本書面は補充の明示であり、ご署名は不要です。",
      "内容に異議があるときは、約款第3条第3項により協議を求めることができます。",
      "", "よろしくお願いいたします。"
    ].join("\n");
    const mail = vendorEmail
      ? { to: [vendorEmail], cc, subject, body, orderId: x.orderId, documentId: x.documentId } : null;
    await new NotificationService(this.database).create({
      audience: "legal", kind: "order_supplement_mail",
      title: `【発注台帳】${x.documentNo} 補充の書面を受注者へ送ってください`,
      body: vendorEmail
        ? `補充の書面（第${x.revisionNo}版）を発行しました。下書きを確かめて送ってください（宛先 ${vendorEmail}${cc.length ? `、CC ${cc.join("、")}` : ""}）。`
        : `補充の書面（第${x.revisionNo}版）を発行しました。台帳に受注者の担当者のメールが無いので、下書きを作れませんでした。文書の送付から送ってください。`,
      link: { view: "orders", id: x.orderId },
      idempotencyKey: `order-supplement-mail:${x.documentId}`,
      mail
    });
  }
}

/** 補充・変更の書面の出し方。auto＝差分のとおり（補充と変更が混ざれば 2 通）。 */
export type PaperKind = "auto" | "supplement" | "change";

/** 差分の種類ごとに選べる出し方。 */
export function paperChoicesFor(auto: Classification["kind"]): Array<{ key: PaperKind; label: string; note: string }> {
  if (auto === "supplement") return [
    { key: "supplement", label: "補充の書面", note: "署名なし。メールで交付" },
    { key: "change", label: "変更の書面", note: "受注者の承諾の署名を取る（変更の区分・理由を入れる）" }
  ];
  if (auto === "split") return [
    { key: "auto", label: "補充と変更を分けて 2 通", note: "先に補充（署名なし）、続けて変更（承諾の署名）" },
    { key: "change", label: "変更の書面 1 通にまとめる", note: "確定・延長も変更の書面に載せて承諾の署名を取る" },
    { key: "supplement", label: "補充だけ出す", note: "変更にあたる事項は今回は出さない（次の発行で変更の書面）" }
  ];
  if (auto === "change") return [
    { key: "change", label: "変更の書面", note: "受注者の承諾が要る事項があるので、補充にはできません" }
  ];
  return [];
}

/** 選んだ出し方が差分に合うか。合わなければ auto に戻す。 */
export function validPaperKind(auto: Classification["kind"], kind: PaperKind | null | undefined): PaperKind {
  if (!kind || kind === "auto") return "auto";
  const keys = paperChoicesFor(auto).map((c) => c.key);
  if (!keys.includes(kind)) return "auto";
  // 補充だけ・変更だけのときに同じ種類を選ぶのは自動と同じ。
  if ((auto === "supplement" && kind === "supplement") || (auto === "change" && kind === "change")) return "auto";
  return kind;
}

/** 変更の書面に入れるもの（発行のとき）。 */
export interface ChangeInput { category?: string | null; reason?: string | null; cost?: string | null }

/**
 * 発行を止める理由。止めなければ null。
 * change に null を渡すと変更の区分・理由を見ない（「いま発行すると」。画面が発行のときに聞く）。
 */
export function gateReason(kind: Classification["kind"], blockers: Blocker[], missing: string[],
                           change: ChangeInput | null = {}): string | null {
  if (kind === "none") return "前回の版から変わったところがありません";
  if (blockers.length) return `発行できません：${blockers.map((b) => b.message).join("。")}`;
  if (missing.length) return `発行できません：必須の事項が空です（${missing.join("、")}）`;
  if ((kind === "change" || kind === "split") && change) {
    if (!CHANGE_CATEGORIES.some((c) => c.key === change.category)) return "変更の区分を選んでください（約款第3条）";
    if (!str(change.reason)) return "変更の理由を入れてください";
    // 約款第3条第2項の変更等は、費用の額と納期の変更を協議して定め、書面で明示する。
    if (change.category !== "other" && !str(change.cost)) {
      return "費用の扱いを入れてください（額。協議中なら「協議中（◯月◯日までに定める）」）";
    }
  }
  return null;
}

/** 欄の値をそろえる。文字は前後の空白を落とし、空は null（条件の値に戻す）。 */
function normalizeValue(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") return value.trim() === "" ? null : value.trim();
  return value;
}

export interface FieldInput {
  conditionId?: number | null; key: string; state: FieldState; value?: unknown;
  reason?: string | null; dueOn?: string | null; basis?: string | null;
  /** どこから入れたか（法務の画面・事業部の入力ページ）。経過の via に残る。 */
  via?: EventVia;
}

/** 経過をどこから入れたか（order_events.via）。 */
export type EventVia = "legal" | "biz_page" | "mail" | "job";

/** 欄の入力の検め（DB を見ないぶん）。 */
function checkField(input: FieldInput): void {
  const conditionId = input.conditionId ?? null;
  const def = conditionId === null ? orderFieldOf(input.key) : lineFieldOf(input.key);
  if (!def) throw new DomainError("VALIDATION", `事項 ${input.key} はありません`);
  const reason = str(input.reason);
  const dueOn = str(input.dueOn);
  if (input.state === "open") {
    if (def.cls !== "deferrable") throw new DomainError("VALIDATION", `${def.label}は未定にできません`);
    if (!reason || !dueOn) throw new DomainError("VALIDATION", "未定にするときは理由と予定日を入れてください（取適法 4 条）");
    if (!isDate(dueOn)) throw new DomainError("VALIDATION", `予定日は 2027-01-31 の形で入れてください（${dueOn}）`);
  }
  if (input.state === "blank" && def.cls !== "optional") {
    throw new DomainError("VALIDATION", `${def.label}は空のままにできません`);
  }
  if ("input" in def && def.input === "date" && input.state === "set" && str(input.value)) {
    const v = str(input.value)!;
    if (!isDate(v)) throw new DomainError("VALIDATION", `${def.label}は 2026-12-01 の形で入れてください（${v}）`);
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    if (v > today) throw new DomainError("VALIDATION", `${def.label}に先の日付は置けません（${v}）。発行する日か、それより前の日付にしてください`);
  }
  if ("input" in def && def.input === "contacts" && input.state === "set"
      && input.value !== null && input.value !== undefined && !Array.isArray(input.value)) {
    throw new DomainError("VALIDATION", `${def.label}は行（役割・氏名・連絡先）の並びで入れてください`);
  }
}

const tokyoToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(new Date());

/** 案件・デイリータスクから見た発注台帳（台帳へ飛ぶための要約）。 */
export interface LinkedOrder {
  id: number; orderNo: string; title: string; state: string; counterparty: string | null; lines: number;
  /** 未定の事項の数。 */
  openCount?: number;
}

/** 台帳から元の作業へ戻る先（案件・デイリータスク・作品台帳）。 */
export interface OrderOrigins {
  matters: Array<{ id: number; matterNo: string | null; title: string; status: string; openTasks: number }>;
  tasks: Array<{ id: number; title: string; status: string; dueOn: string | null }>;
  works: Array<{ id: number; title: string; code: string | null }>;
}

/** 過去の発注を整理して取り込むときの、条件明細の 1 行（表で直す値と、目印）。 */
export interface ReorgCondition {
  id: number; conditionNo: string | null; name: string; status: string;
  /** 過去分として閉じた条件。 */
  closed: boolean;
  counterparty: { id: number; name: string } | null;
  contractForm: string | null; pricingModel: string; ratePct: number | null;
  unitAmount: number | null; quantity: number | null; unitLabel: string | null; flatAmount: number | null; currency: string;
  deliveryDue: string | null; termStart: string | null; termEnd: string | null;
  deliverableOwnership: string | null; spec: string | null; periodUnitLabel: string | null;
  /** 生きている実績・取り消していない支払の数。あれば、値を直すと過去の書類と数字が合わなくなる。 */
  /** 定期払いの予定の回の数（条件の版をまたいで）。 */
  rounds: number;
  /** レベニューシェアで、初回の算定からイニシャルを差し引くか（系列の選択。251）。 */
  initialOffset: boolean;
  /** 改訂前の版の数。あれば、回は版に分かれているので、ここでは回数を組み直せない。 */
  olderVersions: number;
  events: number; payments: number;
  /** もう載っている発注台帳（あれば選べない）。 */
  order: { id: number; orderNo: string } | null;
  /** 結び付いている発注書の番号（引用の候補）。 */
  orderDocuments: string[];
}

/**
 * 紙の特約のうち自動で入った分（初版の利用許諾料の発注の特約）。紙の特約は 自動 → 台帳の特約 の順に並ぶので、
 * 自動の見出しで始まるときだけ、後ろの台帳の分を外して返す。無ければ空。
 */
export function autoSpecialTermsOf(paper: unknown, ledger: unknown): string {
  const text = String(paper ?? "");
  if (!isAutoInLieuTerms(text)) return "";
  const tail = String(ledger ?? "").trim();
  return (tail && text.trimEnd().endsWith(tail) ? text.trimEnd().slice(0, text.trimEnd().length - tail.length) : text).trim();
}
