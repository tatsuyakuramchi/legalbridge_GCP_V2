import type { Queryable } from "../core/db.js";
import { DomainError, translate } from "../core/errors.js";

/**
 * アプリの中の通知（画面の鈴。infra/v3/227_notifications.sql）。
 *
 * 宛先は 人（recipient_email）か 法務の全員（audience = legal）。既読は人ごとに持つ。
 * 同じ知らせを二度書かない（idempotency_key）。通知は消さない。
 *
 * メールは自動では送らない。通知に送るメールの下書き（mail）を付けておき、法務が通知から「送信」を押して送る（sendMail）。
 * 送ったら mail_sent_at・mail_sent_by を残し、二度は送らない。
 */

/** 通知に付けるメールの下書き。 */
export interface NotificationMail {
  to: string[]; cc: string[]; subject: string; body: string; orderId?: number | null;
  /** 添付する文書（補充の書面など）。送るときにその文書の PDF を付ける。 */
  documentId?: number | null;
}

export interface NotificationInput {
  audience: "user" | "legal";
  recipientEmail?: string | null;
  kind: string;
  title: string;
  body: string;
  link?: { view: string; id?: number | null } | null;
  idempotencyKey: string;
  mail?: NotificationMail | null;
}

export interface NotificationRow {
  id: number;
  kind: string;
  title: string;
  body: string;
  link: { view: string; id?: number | null } | null;
  createdAt: string;
  read: boolean;
  mail: NotificationMail | null;
  mailSentAt: string | null;
  mailSentBy: string | null;
}

/** 送る手段（routes.ts で dispatch の gmail に渡す）。送れたら true。 */
export type MailSender = (mail: NotificationMail, actor: string) => Promise<{ sent: boolean; reason?: string | null }>;

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));
/** 日時を東京の「2027-01-08 10:00」で。 */
const tokyoStamp = (v: unknown) => {
  const d = v instanceof Date ? v : new Date(String(v ?? ""));
  return Number.isNaN(d.getTime()) ? "" : new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo", dateStyle: "short", timeStyle: "short" }).format(d);
};

export class NotificationService {
  constructor(private readonly database: Queryable) {}

  /** 書いたら true。同じ鍵が既にあれば false（二度は書かない）。 */
  async create(input: NotificationInput): Promise<boolean> {
    try {
      const r = await this.database.query(
        `INSERT INTO notifications (audience, recipient_email, kind, title, body, link, idempotency_key, mail)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8::jsonb)
         ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
        [input.audience, input.audience === "user" ? String(input.recipientEmail ?? "").toLowerCase() : null,
         input.kind, input.title, input.body, input.link ? JSON.stringify(input.link) : null, input.idempotencyKey,
         input.mail ? JSON.stringify(input.mail) : null]);
      return Boolean(r.rows[0]);
    } catch (error) { throw translate(error); }
  }

  /**
   * 自分宛て（と、法務なら法務の全員宛て）の通知。新しい順。
   * 担当者宛てと法務宛ての同じ知らせ（担当者が法務の人のとき）は 1 件にまとめる（種類・件名・本文が同じもの）。
   * まとめるときはメールの下書きの付いたほうを見せる（法務だけが見る。担当者には下書きを見せない）。
   */
  async list(email: string, isLegal: boolean, limit = 50): Promise<{ items: NotificationRow[]; unread: number }> {
    const me = email.toLowerCase();
    const r = await this.database.query(
      `SELECT * FROM (
         SELECT DISTINCT ON (n.kind, n.title, n.body) n.id, n.kind, n.title, n.body, n.link, n.created_at,
                CASE WHEN $2::boolean THEN n.mail END AS mail, n.mail_sent_at, n.mail_sent_by,
                EXISTS (SELECT 1 FROM notification_reads x WHERE x.notification_id = n.id AND x.reader_email = $1) AS read
           FROM notifications n
          WHERE lower(n.recipient_email) = $1 OR ($2::boolean AND n.audience = 'legal')
          ORDER BY n.kind, n.title, n.body, ($2::boolean AND n.mail IS NOT NULL) DESC, n.id DESC) d
        ORDER BY d.created_at DESC, d.id DESC
        LIMIT $3`, [me, isLegal, Math.min(Math.max(limit, 1), 200)]);
    const c = await this.database.query(
      `SELECT count(DISTINCT (n.kind, n.title, n.body))::int AS n FROM notifications n
        WHERE (lower(n.recipient_email) = $1 OR ($2::boolean AND n.audience = 'legal'))
          AND NOT EXISTS (SELECT 1 FROM notification_reads x WHERE x.notification_id = n.id AND x.reader_email = $1)`,
      [me, isLegal]);
    return {
      items: r.rows.map((row) => {
        const x = row as Record<string, any>;
        return { id: Number(x.id), kind: String(x.kind), title: String(x.title), body: String(x.body ?? ""),
                 link: (x.link ?? null) as NotificationRow["link"],
                 createdAt: x.created_at instanceof Date ? x.created_at.toISOString() : String(x.created_at),
                 read: Boolean(x.read),
                 mail: (x.mail ?? null) as NotificationMail | null,
                 mailSentAt: x.mail ? iso(x.mail_sent_at) : null, mailSentBy: x.mail ? (x.mail_sent_by ?? null) : null };
      }),
      unread: Number((c.rows[0] as { n?: number } | undefined)?.n ?? 0)
    };
  }

  /** 既読にする（ids が空なら、見えている通知をすべて）。 */
  async markRead(email: string, isLegal: boolean, ids: number[] | null): Promise<{ marked: number }> {
    const me = email.toLowerCase();
    const r = await this.database.query(
      `INSERT INTO notification_reads (notification_id, reader_email)
       SELECT n.id, $1 FROM notifications n
        WHERE (lower(n.recipient_email) = $1 OR ($2::boolean AND n.audience = 'legal'))
          -- まとめて見せている同じ知らせ（種類・件名・本文が同じ）も一緒に既読にする。
          AND ($3::bigint[] IS NULL OR EXISTS (SELECT 1 FROM notifications m WHERE m.id = ANY($3::bigint[])
                                                 AND m.kind = n.kind AND m.title = n.title AND m.body = n.body))
       ON CONFLICT DO NOTHING RETURNING notification_id`, [me, isLegal, ids && ids.length ? ids : null]);
    return { marked: r.rows.length };
  }

  /**
   * 通知に付いた下書きのメールを送る（法務が「送信」を押したとき）。件名・本文は送る前に直せる（宛先は直さない）。
   * 先に送信済みの印を付けてから送り（二重に押しても 1 回だけ）、送れなかったら印を戻す。
   */
  async sendMail(id: number, actor: string, edit: { subject?: string | null; body?: string | null }, send: MailSender):
      Promise<{ sent: true; mailSentAt: string; to: string[]; cc: string[] }> {
    const claimed = await this.database.query(
      `UPDATE notifications SET mail_sent_at = now(), mail_sent_by = $2
        WHERE id = $1 AND audience = 'legal' AND mail IS NOT NULL AND mail_sent_at IS NULL
        RETURNING mail, mail_sent_at`, [id, actor]);
    const row = claimed.rows[0] as Record<string, any> | undefined;
    if (!row) {
      const r = await this.database.query("SELECT mail, mail_sent_at, mail_sent_by FROM notifications WHERE id = $1 AND audience = 'legal'", [id]);
      const x = r.rows[0] as Record<string, any> | undefined;
      if (!x || !x.mail) throw new DomainError("NOT_FOUND", "この通知には送るメールがありません");
      throw new DomainError("CONFLICT", `このメールは送信済みです（${tokyoStamp(x.mail_sent_at)}・${x.mail_sent_by ?? ""}）`);
    }
    const draft = row.mail as NotificationMail;
    const mail: NotificationMail = {
      ...draft,
      subject: edit.subject?.trim() || draft.subject,
      body: edit.body?.trim() ? edit.body : draft.body
    };
    let result: { sent: boolean; reason?: string | null };
    try { result = await send(mail, actor); }
    catch (error) { result = { sent: false, reason: (translate(error) as Error).message }; }
    if (!result.sent) {
      await this.database.query("UPDATE notifications SET mail_sent_at = NULL, mail_sent_by = NULL WHERE id = $1", [id]);
      throw new DomainError("VALIDATION", `メールを送れませんでした${result.reason ? `（${result.reason}）` : ""}`);
    }
    // 直して送ったなら、送った中身を残す。
    if (mail.subject !== draft.subject || mail.body !== draft.body) {
      await this.database.query("UPDATE notifications SET mail = $2::jsonb WHERE id = $1", [id, JSON.stringify(mail)]);
    }
    return { sent: true, mailSentAt: iso(row.mail_sent_at) ?? new Date().toISOString(), to: mail.to, cc: mail.cc };
  }
}
