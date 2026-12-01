import type { Queryable } from "../core/db.js";
import { NotificationService } from "../notifications/service.js";
import type { InboundMail, MailReading } from "../integrations/email-intake.js";

/**
 * メールの CC から、発注台帳への「提出の候補」を拾う（docs/v3-outsourcing-orders.md §8.2、228）。
 *
 * 発注書の固定文言で「提出・確定・校了の連絡は、発注番号を件名に入れ、CC を入れてください」と頼んでいる。
 * 取り込んだメールの件名・本文に台帳の発注番号（版の枝番 -v2 は読み飛ばす）があり、社外から（社員でない）、
 * 添付かリンクのあるものを候補にする。候補は台帳の経過タブに出し、人が確かめて提出にする（自動では提出・受領にしない）。
 * 拾ったら法務にアプリの通知を出す。
 */

/** 本文のリンク（提出物の置き場。ギガファイル・Drive など）。同じものは 1 つに、10 個まで。 */
export function extractLinks(body: string): string[] {
  const out: string[] = [];
  for (const m of String(body ?? "").matchAll(/https?:\/\/[^\s<>"'）)」』、。]+/g)) {
    const url = m[0].replace(/[.,;:!?]+$/, "");
    // 事業部の入力ページ（こちらが送ったリンク）は提出物ではない。
    if (/\/internal\/orders\?t=/.test(url)) continue;
    if (!out.includes(url)) out.push(url);
    if (out.length >= 10) break;
  }
  return out;
}

/** 件名・本文に品目名が 1 つだけ出てくれば、その品目（当て推量）。2 つ以上・0 なら null。 */
export function guessLine(text: string, lines: Array<{ conditionId: number; name: string }>): number | null {
  const norm = (s: string) => s.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
  const hay = norm(text);
  // 「カード絵柄（12点）」のような括弧書きは外して当てる。
  const hits = lines.filter((l) => {
    const name = norm(l.name.replace(/[（(][^）)]*[）)]/g, ""));
    return name.length >= 2 && hay.includes(name);
  });
  return hits.length === 1 ? hits[0].conditionId : null;
}

export interface CandidateNote { orderId: number; candidateId: number }

/**
 * 候補を書く（取り込みと同じトランザクション）。当てはまらなければ null。
 * 228 を当てる前の環境では何もしない（メールの取り込みは止めない）。
 */
export async function noteOrderMail(client: Queryable, mail: InboundMail, reading: MailReading): Promise<CandidateNote | null> {
  const orderNo = reading.documentNo;
  if (!orderNo) return null;
  const links = extractLinks(mail.body);
  if (!mail.attachments.length && !links.length) return null;
  const sender = reading.sender.email.toLowerCase();
  if (!sender) return null;

  const exists = await client.query("SELECT to_regclass('v3.order_mail_candidates') AS t", []);
  if (!(exists.rows[0] as { t?: unknown } | undefined)?.t) return null;

  const o = await client.query("SELECT id, order_no, title, state FROM orders WHERE order_no = $1", [orderNo]);
  const order = o.rows[0] as { id: number; order_no: string; title: string; state: string } | undefined;
  // 発行前・完了・無効の台帳には提出は来ない（来ても記録できない）。
  if (!order || order.state !== "active") return null;
  // 社内（事業部の担当者・法務）から送ったものは提出ではない（転送・確定の連絡）。
  const staff = await client.query("SELECT 1 FROM staff WHERE lower(email) = $1 LIMIT 1", [sender]);
  if (staff.rows[0]) return null;

  const lines = await client.query(
    `SELECT l.condition_id, c.name FROM order_lines l JOIN conditions c ON c.id = l.condition_id
      WHERE l.order_id = $1 ORDER BY l.line_no`, [order.id]);
  const guess = guessLine(`${mail.subject}\n${mail.body}`,
    (lines.rows as Array<{ condition_id: number; name: string }>).map((x) => ({ conditionId: Number(x.condition_id), name: String(x.name ?? "") })));

  const r = await client.query(
    `INSERT INTO order_mail_candidates
       (order_id, mail_message_id, thread_id, from_email, from_name, subject, excerpt, received_at, attachments, links, guess_condition_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11)
     ON CONFLICT (mail_message_id) DO NOTHING RETURNING id`,
    [order.id, mail.messageId, mail.threadId || null, sender, reading.sender.name, mail.subject ?? "",
     String(mail.body ?? "").trim().slice(0, 1200), mail.receivedAt,
     JSON.stringify(mail.attachments.map((a) => ({ filename: a.filename, mimeType: a.mimeType }))), JSON.stringify(links), guess]);
  const row = r.rows[0] as { id: number } | undefined;
  if (!row) return null;

  const what = [mail.attachments.length ? `添付 ${mail.attachments.length}` : "", links.length ? `リンク ${links.length}` : ""].filter(Boolean).join("・");
  await new NotificationService(client).create({
    audience: "legal", kind: "order_mail_candidate",
    title: `【発注台帳】${order.order_no} 提出の候補がメールで届きました`,
    body: [`${reading.sender.name ? `${reading.sender.name} <${sender}>` : sender}：${mail.subject}（${what}）`,
           "台帳の経過タブで確かめて、提出として記録するか見送ってください。", "", `件名：${order.title}`].join("\n"),
    link: { view: "orders", id: Number(order.id) },
    idempotencyKey: `order-mail-candidate:${mail.messageId}`
  });
  return { orderId: Number(order.id), candidateId: Number(row.id) };
}
