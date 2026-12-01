import { inTransaction, type Queryable, type Transactable } from "../core/db.js";
import { translate } from "../core/errors.js";
import { recordAudit } from "../core/audit.js";
import { allocateNumber } from "../core/numbering.js";
import { describeMail, readMail, type InboundMail, type MailReading } from "./email-intake.js";
import { recordCommunication } from "../matters/communication-service.js";
import { noteOrderMail, type CandidateNote } from "../orders/mail-candidates.js";

/** 受け取ったメールを案件のやり取りとして残す。本文と添付の一覧が証憑。 */
async function keepMail(client: Queryable, matterId: number, mail: InboundMail, reading: MailReading) {
  await recordCommunication(client, {
    matterId, channel: "email", direction: "in",
    occurredAt: mail.receivedAt,
    actor: reading.sender.email || mail.from || "mail",
    counterpart: mail.to.join(", "),
    subject: mail.subject, body: mail.body,
    externalRef: mail.messageId,
    evidence: { threadId: mail.threadId, rfcMessageId: mail.rfcMessageId,
                from: mail.from, to: mail.to, attachments: mail.attachments }
  });
}

/** 受付箱に写すメールの原票。受付で案件に繋ぐとき、やり取りの記録に書き戻す。 */
export function mailPayload(mail: InboundMail) {
  return {
    messageId: mail.messageId, threadId: mail.threadId, rfcMessageId: mail.rfcMessageId,
    from: mail.from, fromName: mail.fromName, to: mail.to, subject: mail.subject,
    body: String(mail.body ?? "").slice(0, 20000), receivedAt: mail.receivedAt,
    attachments: mail.attachments
  };
}

/**
 * 受信メールを取り込む。
 *
 * 既にある案件のやり取り（同じスレッド・本文の案件番号・こちらが出した文書番号）は
 * 案件に紐づける。どの案件にも当たらない新しいメールは、案件を立てずに受付箱へ入れる
 * （docs/v3-request-inbox.md）。法務が受け付けたときに案件になる。
 *
 * 規則は Slack の受付と揃える。
 *   - 取引先は「はっきり1件に決まる」ときだけ紐づける。新しく作らない。
 *   - 決まらなかったことは課題として残す。放置されないように。
 * メール特有の事情は2つ。
 *   - 同じやり取りが何通も届く。スレッドで寄せて案件を二重に立てない。
 *   - 自動返信・不達通知が混じる。これらは案件にしない。
 *
 * 取り込みの冪等キーはメッセージID。同じメールを二度読んでも案件は増えない。
 */

/**
 * queued   … 受付箱に入れた（新しいメール）
 * appended … 受付前の依頼と同じスレッドの続き。同じ依頼に書き足した
 */
export type IntakeAction = "queued" | "appended" | "linked" | "duplicate" | "skipped";

export interface MailIntakeResult {
  action: IntakeAction;
  messageId: string;
  matterId: number | null;
  matterNo: string | null;
  counterpartyId: number | null;
  requestId?: number | null;
  requestNo?: string | null;
  reason?: string;
  /** 発注台帳への提出の候補にしたとき（docs/v3-outsourcing-orders.md §8.2）。 */
  orderCandidate?: CandidateNote | null;
}

export class EmailIntakeService {
  constructor(private readonly database: Transactable) {}

  async accept(mail: InboundMail): Promise<MailIntakeResult> {
    const reading = readMail(mail);
    const base = { messageId: mail.messageId, matterId: null, matterNo: null, counterpartyId: null };

    if (!mail.messageId) {
      return { ...base, action: "skipped", reason: "メッセージIDが無い" };
    }
    if (reading.machine) {
      // 不在通知のたびに案件が増えるのを防ぐ。監査にも残さない（毎日届く）。
      return { ...base, action: "skipped", reason: "自動返信・不達通知のため取り込まない" };
    }

    try {
      return await inTransaction(this.database, async (client) => {
        const seen = await client.query(
          `SELECT 1 FROM audit_events
            WHERE action IN ('mail.intake', 'mail.link', 'mail.queue', 'mail.append')
              AND detail->>'messageId' = $1
            LIMIT 1`, [mail.messageId]);
        if (seen.rows[0]) {
          return { ...base, action: "duplicate" as const, reason: "取り込み済み" };
        }

        const existing = await this.findMatter(client, mail, reading);
        const result = existing ? await this.link(client, mail, reading, existing) : await this.queue(client, mail, reading);
        // 発注台帳の発注番号があり、社外から添付・リンクの付いたメールは、台帳の提出の候補にもする。
        const orderCandidate = await noteOrderMail(client, mail, reading);
        return orderCandidate ? { ...result, orderCandidate } : result;
      });
    } catch (error) { throw translate(error); }
  }

  /** 既にある案件を探す。スレッド → 案件番号 → 文書番号 → 発注台帳の発注番号 の順に確かめる。 */
  private async findMatter(
    client: Queryable, mail: InboundMail, reading: MailReading
  ): Promise<{ id: number; matter_no: string | null } | null> {
    if (mail.threadId) {
      const byThread = await client.query(
        `SELECT m.id, m.matter_no FROM matter_links l JOIN matters m ON m.id = l.matter_id
          WHERE l.target_type = 'email_thread' AND l.target_ref = $1 LIMIT 1`, [mail.threadId]);
      if (byThread.rows[0]) return byThread.rows[0] as any;
    }
    if (reading.matterNo) {
      const byNo = await client.query(
        "SELECT id, matter_no FROM matters WHERE matter_no = $1", [reading.matterNo]);
      if (byNo.rows[0]) return byNo.rows[0] as any;
    }
    if (reading.documentNo) {
      const byDoc = await client.query(
        `SELECT m.id, m.matter_no FROM documents d JOIN matters m ON m.id = d.matter_id
          WHERE d.document_no = $1 LIMIT 1`, [reading.documentNo]);
      if (byDoc.rows[0]) return byDoc.rows[0] as any;
      // 発注台帳の発注番号（版の枝番 -v2 は読み飛ばしている）。台帳に付けた案件へ。
      // 226 を当てる前の環境では表が無い（失敗するとトランザクションごと止まるので、先に確かめる）。
      const ledger = await client.query("SELECT to_regclass('v3.orders') AS t", []);
      const byOrder = (ledger.rows[0] as any)?.t ? await client.query(
        `SELECT m.id, m.matter_no FROM orders o JOIN matters m ON m.id = o.matter_id
          WHERE o.order_no = $1 LIMIT 1`, [reading.documentNo]) : { rows: [] as any[] };
      if (byOrder.rows[0]) return byOrder.rows[0] as any;
    }
    return null;
  }

  /** 既にある案件へ紐づける。案件の状態も本文も書き換えない。 */
  private async link(
    client: Queryable, mail: InboundMail, reading: MailReading,
    matter: { id: number; matter_no: string | null }
  ): Promise<MailIntakeResult> {
    const matterId = Number(matter.id);
    if (mail.threadId) {
      await client.query(
        `INSERT INTO matter_links (matter_id, target_type, target_ref, relation, snapshot)
         VALUES ($1, 'email_thread', $2, 'correspondence', $3::jsonb)
         ON CONFLICT (matter_id, target_type, target_ref) DO UPDATE SET
           snapshot = matter_links.snapshot || EXCLUDED.snapshot`,
        [matterId, mail.threadId, JSON.stringify({
          lastSubject: mail.subject, lastFrom: reading.sender.email,
          lastReceivedAt: mail.receivedAt,
          attachments: mail.attachments.map((a) => a.filename)
        })]);
    }
    await keepMail(client, matterId, mail, reading);
    await recordAudit(client, {
      actor: reading.sender.email || "mail",
      action: "mail.link", targetType: "matter", targetId: matterId,
      detail: { messageId: mail.messageId, threadId: mail.threadId,
                subject: mail.subject, matterNo: matter.matter_no,
                attachments: mail.attachments.map((a) => a.filename) }
    });
    return {
      action: "linked", messageId: mail.messageId, matterId,
      matterNo: matter.matter_no ?? null, counterpartyId: null
    };
  }

  /**
   * 受付箱に入れる。受付前の依頼と同じスレッドの続きなら、その依頼に書き足す
   * （返信のたびに依頼が増えないように）。
   */
  private async queue(
    client: Queryable, mail: InboundMail, reading: MailReading
  ): Promise<MailIntakeResult> {
    const email = reading.sender.email;
    const base = { messageId: mail.messageId, matterId: null, matterNo: null };

    if (mail.threadId) {
      const prior = await client.query(
        `SELECT id, request_no, counterparty_id FROM intake_requests
          WHERE email_thread_id = $1 ORDER BY id LIMIT 1 FOR UPDATE`, [mail.threadId]);
      const row = prior.rows[0] as any;
      if (row) {
        await client.query(
          `UPDATE intake_requests
              SET source_payload = jsonb_set(source_payload, '{followUps}',
                    COALESCE(source_payload->'followUps', '[]'::jsonb) || $2::jsonb),
                  updated_at = now()
            WHERE id = $1`, [row.id, JSON.stringify([mailPayload(mail)])]);
        await recordAudit(client, {
          actor: email || "mail", action: "mail.append", targetType: "intake_request",
          targetId: Number(row.id),
          detail: { messageId: mail.messageId, threadId: mail.threadId, subject: mail.subject }
        });
        return { ...base, action: "appended", counterpartyId: row.counterparty_id ?? null,
                 requestId: Number(row.id), requestNo: row.request_no ?? null };
      }
    }

    // 社内からの転送なら依頼者。社外なら相手先の候補として見る。
    const staff = email
      ? await client.query(
          "SELECT id, name, slack_user_id FROM staff WHERE lower(email) = $1 LIMIT 2", [email])
      : { rows: [] as any[] };
    const internal = staff.rows.length === 1;
    const staffRow = internal ? staff.rows[0] as any : null;

    let counterpartyId: number | null = null;
    if (!internal && email) {
      // 連絡先のメールが一致する取引先。2件当たったら決めない。
      const found = await client.query(
        `SELECT DISTINCT pr.resolved_id AS id
           FROM party_contacts pc
           JOIN parties p ON p.id = pc.party_id
           JOIN v_party_resolved pr ON pr.party_id = p.id
          WHERE lower(pc.email) = $1 AND p.status <> 'merged'
          LIMIT 2`, [email]);
      if (found.rows.length === 1) counterpartyId = Number((found.rows[0] as any).id);
    }

    const requestNo = await allocateNumber(
      client, { prefix: "REQ", table: "intake_requests", column: "request_no" });
    const inserted = await client.query(
      `INSERT INTO intake_requests
         (request_no, source, state, kind, title, detail, counterparty_name, counterparty_id,
          requester_email, requester_name, requester_slack_id,
          email_thread_id, email_message_id, source_payload, created_by)
       VALUES ($1, 'email', 'new', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13)
       RETURNING id`,
      [requestNo, reading.kind, reading.title, describeMail(mail, reading),
       internal ? null : (reading.sender.name ?? email ?? null), counterpartyId,
       email || null, internal ? String(staffRow.name) : reading.sender.name,
       internal ? staffRow.slack_user_id ?? null : null,
       mail.threadId || null, mail.messageId, JSON.stringify(mailPayload(mail)), email || "mail"]);
    const requestId = Number((inserted.rows[0] as any).id);

    await recordAudit(client, {
      actor: email || "mail",
      action: "mail.queue", targetType: "intake_request", targetId: requestId,
      detail: { messageId: mail.messageId, threadId: mail.threadId, subject: mail.subject,
                requestNo, kind: reading.kind, internal, counterpartyId,
                attachments: mail.attachments.map((a) => a.filename) }
    });

    return { ...base, action: "queued", counterpartyId, requestId, requestNo };
  }
}
