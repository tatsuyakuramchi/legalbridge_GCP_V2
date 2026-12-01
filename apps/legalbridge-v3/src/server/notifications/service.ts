import type { Queryable } from "../core/db.js";
import { translate } from "../core/errors.js";

/**
 * アプリの中の通知（画面の鈴。infra/v3/227_notifications.sql）。
 *
 * 宛先は 人（recipient_email）か 法務の全員（audience = legal）。既読は人ごとに持つ。
 * 同じ知らせを二度書かない（idempotency_key）。通知は消さない。
 */

export interface NotificationInput {
  audience: "user" | "legal";
  recipientEmail?: string | null;
  kind: string;
  title: string;
  body: string;
  link?: { view: string; id?: number | null } | null;
  idempotencyKey: string;
}

export interface NotificationRow {
  id: number;
  kind: string;
  title: string;
  body: string;
  link: { view: string; id?: number | null } | null;
  createdAt: string;
  read: boolean;
}

export class NotificationService {
  constructor(private readonly database: Queryable) {}

  /** 書いたら true。同じ鍵が既にあれば false（二度は書かない）。 */
  async create(input: NotificationInput): Promise<boolean> {
    try {
      const r = await this.database.query(
        `INSERT INTO notifications (audience, recipient_email, kind, title, body, link, idempotency_key)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
         ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
        [input.audience, input.audience === "user" ? String(input.recipientEmail ?? "").toLowerCase() : null,
         input.kind, input.title, input.body, input.link ? JSON.stringify(input.link) : null, input.idempotencyKey]);
      return Boolean(r.rows[0]);
    } catch (error) { throw translate(error); }
  }

  /**
   * 自分宛て（と、法務なら法務の全員宛て）の通知。新しい順。
   * 担当者宛てと法務宛ての同じ知らせ（担当者が法務の人のとき）は 1 件にまとめる（種類・件名・本文が同じもの）。
   */
  async list(email: string, isLegal: boolean, limit = 50): Promise<{ items: NotificationRow[]; unread: number }> {
    const me = email.toLowerCase();
    const r = await this.database.query(
      `SELECT * FROM (
         SELECT DISTINCT ON (n.kind, n.title, n.body) n.id, n.kind, n.title, n.body, n.link, n.created_at,
                EXISTS (SELECT 1 FROM notification_reads x WHERE x.notification_id = n.id AND x.reader_email = $1) AS read
           FROM notifications n
          WHERE lower(n.recipient_email) = $1 OR ($2::boolean AND n.audience = 'legal')
          ORDER BY n.kind, n.title, n.body, n.id DESC) d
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
                 read: Boolean(x.read) };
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
}
