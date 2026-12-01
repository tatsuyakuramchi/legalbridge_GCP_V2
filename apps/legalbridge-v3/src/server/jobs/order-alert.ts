import { dateStr, int, str, type Transactable } from "../core/db.js";
import { translate } from "../core/errors.js";
import { recordAudit } from "../core/audit.js";
import { lineFieldOf, orderFieldOf } from "../orders/ledger.js";
import {
  ORDER_ALERT_KEY, ORDER_ALERT_LABEL, readOrderAlertSettings,
  type AlertAudience, type OrderAlertKind, type OrderAlertSettings
} from "../ops/order-alert-settings.js";

/**
 * 発注台帳のアラート（docs/v3-outsourcing-orders.md §9）。納期アラート（jobs/delivery-alert.ts）と同じ作り。
 *
 *   未定の事項の予定期日の n 日前／過ぎた（平日）／延長が 2 回目／変更の求めから変更の書面が出ていない／
 *   みなし受領を記録した／校了予定日に提出がない
 *
 * 宛先は 台帳の発注者の担当者（contact）と 法務（legal）。送り方は メール と アプリの通知（画面の鈴）。
 * Slack（指定チャンネル・担当者への DM）は入り口だけで、設定の slack.enabled を true にするまで送らない。
 * 同じ日に二度流しても二度は送らない（知らせ 1 件ごとの鍵 order-alert:<種類>:<対象>…。監査記録の冪等キー）。
 * 流す前にみなし受領を確かめる（受領を記録してから、記録したことを知らせる）。
 */

export const ACTOR = "system:order-alert";

export interface AlertRecipient {
  audience: AlertAudience;
  email: string | null;
  slackUserId: string | null;
}

export interface PlannedOrderAlert {
  key: string;
  kind: OrderAlertKind;
  orderId: number;
  orderNo: string;
  title: string;
  body: string;
  to: AlertAudience[];
}

/** 送る手段。メール・アプリの通知・Slack。返り値は届けた件数。 */
export interface OrderAlertDelivery {
  email(input: { orderId: number; to: string; subject: string; body: string }): Promise<boolean>;
  app(input: { audience: "user" | "legal"; email: string | null; kind: string; title: string; body: string;
               orderId: number; key: string }): Promise<boolean>;
  /** Slack（入り口）。recipient はチャンネル ID か Slack のユーザー ID。 */
  slack(input: { orderId: number; recipient: string; body: string }): Promise<boolean>;
}

export interface OrderAlertDeps {
  database: Transactable;
  delivery: OrderAlertDelivery;
  /** みなし受領を確かめる（orders/service.ts の deemReceipts）。提出の無い品目もここから。 */
  deem?: (today: string) => Promise<{
    deemed: Array<{ orderId: number; conditionId: number; name: string; receiptOn: string; payOn: string | null; amount: number }>;
    missing: Array<{ orderId: number; conditionId: number; due: string; name: string }>;
  }>;
  today?: () => string;
  /** メールの本文に付ける画面の URL（PUBLIC_BASE_URL）。 */
  baseUrl?: string;
}

export interface OrderAlertReport {
  ran: boolean;
  reason?: string;
  date: string;
  preview: boolean;
  alerts: Array<{ key: string; kind: OrderAlertKind; orderNo: string; title: string; to: AlertAudience[];
                  delivered: { email: number; app: number; slack: number }; body?: string }>;
  alreadySent: number;
  deemed: number;
  failures: Array<{ key: string; error: string }>;
}

export function tokyoToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(now);
}
const isWeekday = (ymd: string) => { const d = new Date(`${ymd}T00:00:00Z`).getUTCDay(); return d !== 0 && d !== 6; };
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const jaDate = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return y && m && d ? `${y}年${m}月${d}日` : ymd;
};

type Row = Record<string, any>;

export class OrderAlertJob {
  constructor(private readonly deps: OrderAlertDeps) {}

  async run(options: { preview?: boolean } = {}): Promise<OrderAlertReport> {
    const { database } = this.deps;
    const today = (this.deps.today ?? (() => tokyoToday()))();
    const preview = Boolean(options.preview);
    const report: OrderAlertReport = { ran: true, date: today, preview, alerts: [], alreadySent: 0, deemed: 0, failures: [] };
    try {
      const stored = await database.query("SELECT value FROM settings WHERE key = $1", [ORDER_ALERT_KEY]);
      const settings = readOrderAlertSettings((stored.rows[0] as Row | undefined)?.value);
      if (!settings.enabled && !preview) return { ...report, ran: false, reason: "発注台帳のアラートは止めてあります（設定の「発注台帳のアラート」）" };

      // 先にみなし受領を確かめる（試算では書かない）。
      const deem = !preview && this.deps.deem ? await this.deps.deem(today) : { deemed: [], missing: [] };
      report.deemed = deem.deemed.length;

      const planned = [
        ...await this.openAlerts(today, settings),
        ...await this.changePending(today, settings),
        ...await this.deemedAlerts(today),
        ...deem.missing.map((m): PlannedOrderAlert => ({
          key: `order-alert:missing_submission:${m.orderId}:${m.conditionId}:${m.due}`, kind: "missing_submission",
          orderId: m.orderId, orderNo: "", title: "", body: "", to: []
        }))
      ].filter((a) => settings.kinds[a.kind]?.on);
      const heads = await this.heads([...new Set(planned.map((a) => a.orderId))]);
      for (const a of planned) {
        const head = heads.get(a.orderId);
        if (!head) continue;
        a.orderNo = head.orderNo;
        if (a.kind === "missing_submission") {
          const m = deem.missing.find((x) => a.key.endsWith(`:${x.orderId}:${x.conditionId}:${x.due}`))!;
          a.title = `【発注台帳】${head.orderNo} 校了予定日に提出がありません`;
          a.body = `${m.name} の校了予定日（${jaDate(m.due)}）を過ぎましたが、提出の記録がありません。\n`
            + "原因が発注者の側なら、予定期日の延長（補充）か変更の書面が要ります。提出を受けていれば、経過に提出を記録してください。";
        }
        a.to = settings.kinds[a.kind].to;
        a.body = `${a.body}\n\n発注番号：${head.orderNo}\n件名：${head.title}${this.deps.baseUrl ? `\n${this.deps.baseUrl.replace(/\/$/, "")}/#/orders/${a.orderId}` : ""}`;
      }

      for (const a of planned) {
        if (!a.orderNo) continue;
        const already = await database.query("SELECT 1 FROM audit_events WHERE idempotency_key = $1", [a.key]);
        if (already.rows[0]) { report.alreadySent += 1; continue; }
        const head = heads.get(a.orderId)!;
        const recipients = this.recipientsOf(a.to, head, settings);
        const delivered = { email: 0, app: 0, slack: 0 };
        if (!preview) {
          try {
            if (settings.email) {
              for (const email of [...new Set(recipients.map((r) => r.email).filter((x): x is string => Boolean(x)))]) {
                if (await this.deps.delivery.email({ orderId: a.orderId, to: email, subject: a.title, body: a.body })) delivered.email += 1;
              }
            }
            if (settings.app) {
              if (a.to.includes("legal") || !head.contactEmail) {
                if (await this.deps.delivery.app({ audience: "legal", email: null, kind: a.kind, title: a.title, body: a.body,
                                                   orderId: a.orderId, key: `${a.key}:legal` })) delivered.app += 1;
              }
              if (a.to.includes("contact") && head.contactEmail) {
                if (await this.deps.delivery.app({ audience: "user", email: head.contactEmail, kind: a.kind, title: a.title,
                                                   body: a.body, orderId: a.orderId, key: `${a.key}:contact` })) delivered.app += 1;
              }
            }
            if (settings.slack.enabled) {
              if (settings.slack.channelId) {
                if (await this.deps.delivery.slack({ orderId: a.orderId, recipient: settings.slack.channelId, body: `${a.title}\n${a.body}` })) delivered.slack += 1;
              }
              if (settings.slack.dmContact && a.to.includes("contact") && head.contactSlack) {
                if (await this.deps.delivery.slack({ orderId: a.orderId, recipient: head.contactSlack, body: `${a.title}\n${a.body}` })) delivered.slack += 1;
              }
            }
            // 1 つでも届けたら、今日はもう送らない（届かなかったものは次の実行でもう一度）。
            if (delivered.email + delivered.app + delivered.slack > 0) {
              await recordAudit(database, { actor: ACTOR, action: "order.alert", targetType: "order", targetId: a.orderId,
                idempotencyKey: a.key, detail: { kind: a.kind, to: a.to, delivered } });
            }
          } catch (error) {
            report.failures.push({ key: a.key, error: (translate(error) as Error).message });
          }
        }
        report.alerts.push({ key: a.key, kind: a.kind, orderNo: a.orderNo, title: a.title, to: a.to, delivered,
                             ...(preview ? { body: a.body } : {}) });
      }
      return report;
    } catch (error) { throw translate(error); }
  }

  private recipientsOf(to: AlertAudience[], head: Head, settings: OrderAlertSettings): AlertRecipient[] {
    const out: AlertRecipient[] = [];
    // 担当者が決まっていない台帳は、担当者宛ての知らせを法務へ回す。
    if (to.includes("contact") && head.contactEmail) out.push({ audience: "contact", email: head.contactEmail, slackUserId: head.contactSlack });
    if (to.includes("legal") || (to.includes("contact") && !head.contactEmail)) {
      for (const e of settings.legalEmails) out.push({ audience: "legal", email: e, slackUserId: null });
    }
    return out;
  }

  private async heads(ids: number[]): Promise<Map<number, Head>> {
    if (!ids.length) return new Map();
    const r = await this.deps.database.query(
      `SELECT o.id, o.order_no, o.title, s.email AS contact_email, s.slack_user_id
         FROM orders o LEFT JOIN staff s ON s.id = o.contact_staff_id
        WHERE o.id = ANY($1::bigint[])`, [ids]);
    return new Map((r.rows as Row[]).map((x) => [Number(x.id), {
      orderNo: String(x.order_no), title: String(x.title ?? ""), contactEmail: str(x.contact_email), contactSlack: str(x.slack_user_id)
    }]));
  }

  /** 未定の事項：予定期日の n 日前・過ぎた・延長が 2 回目。 */
  private async openAlerts(today: string, s: OrderAlertSettings): Promise<PlannedOrderAlert[]> {
    const r = await this.deps.database.query(
      `SELECT f.order_id, f.condition_id, f.field_key, f.reason, f.due_on, f.extended_count, c.name AS item
         FROM order_fields f
         JOIN orders o ON o.id = f.order_id AND o.state IN ('drafting', 'active')
         LEFT JOIN conditions c ON c.id = f.condition_id
        WHERE f.state = 'open' AND f.due_on IS NOT NULL`, []);
    const out: PlannedOrderAlert[] = [];
    for (const x of r.rows as Row[]) {
      const due = dateStr(x.due_on)!;
      const days = daysBetween(today, due);
      const cid = int(x.condition_id) ?? 0;
      const label = (cid ? lineFieldOf(String(x.field_key))?.label : orderFieldOf(String(x.field_key))?.label) ?? String(x.field_key);
      const what = `${x.item ? `${x.item} の` : ""}${label.replace(/（.*?）$/, "")}`;
      const base = `${x.order_id}:${cid}:${x.field_key}`;
      if (s.daysBefore.includes(days)) {
        out.push({ key: `order-alert:open_due_soon:${base}:${due}:${days}`, kind: "open_due_soon", orderId: Number(x.order_id),
          orderNo: "", to: [], title: `【発注台帳】未定の事項の予定期日まであと ${days} 日`,
          body: `${what} は未定です（理由：${x.reason ?? ""}）。定める予定期日は ${jaDate(due)} です。\n`
            + "定まったら台帳に入れて補充の書面を出してください。延ばすときは延長（理由と新しい予定期日）を入れてください。" });
      } else if (days < 0 && (!s.overdueWeekdaysOnly || isWeekday(today))) {
        out.push({ key: `order-alert:open_overdue:${base}:${today}`, kind: "open_overdue", orderId: Number(x.order_id),
          orderNo: "", to: [], title: `【発注台帳】未定の事項の予定期日を ${-days} 日過ぎています`,
          body: `${what} は未定のまま、定める予定期日（${jaDate(due)}）を過ぎています（理由：${x.reason ?? ""}）。\n`
            + "取適法 4 条により、定まったら直ちに補充の書面で明示します。確定か延長を入れてください。" });
      }
      if (Number(x.extended_count ?? 0) >= 2) {
        out.push({ key: `order-alert:second_extension:${base}:${x.extended_count}`, kind: "second_extension", orderId: Number(x.order_id),
          orderNo: "", to: [], title: `【発注台帳】延長が ${x.extended_count} 回目です`,
          body: `${what} の予定期日の延長が ${x.extended_count} 回目です（いまの予定期日 ${jaDate(due)}）。\n`
            + "延長は 1 回までの運用です。品目を外して別に発注するかを判断してください。" });
      }
    }
    return out;
  }

  /** 変更の求めから n 日、変更の書面が出ていない。 */
  private async changePending(today: string, s: OrderAlertSettings): Promise<PlannedOrderAlert[]> {
    const r = await this.deps.database.query(
      `SELECT e.id, e.order_id, e.occurred_on, e.detail, c.name AS item
         FROM order_events e
         JOIN orders o ON o.id = e.order_id AND o.state = 'active'
         LEFT JOIN conditions c ON c.id = e.condition_id
        WHERE e.event_type = 'change_request' AND e.status = 'active'
          AND e.occurred_on <= ($1::date - $2::int)
          AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.order_id = e.order_id AND d.status = 'issued'
                           AND d.revision_kind = 'change' AND d.issued_at::date >= e.occurred_on)`, [today, s.changePendingDays]);
    return (r.rows as Row[]).map((x) => {
      const on = dateStr(x.occurred_on)!;
      const note = str((x.detail as Row | null)?.note);
      return {
        key: `order-alert:change_pending:${x.id}`, kind: "change_pending" as const, orderId: Number(x.order_id), orderNo: "", to: [],
        title: `【発注台帳】変更の求めから ${daysBetween(on, today)} 日、変更の書面が出ていません`,
        body: `${jaDate(on)} に${x.item ? ` ${x.item} について` : ""}変更の求めを記録しました${note ? `（${note}）` : ""}。\n`
          + "約款第3条第2項の変更等は、費用の額と納期の変更を協議して定め、書面で明示します。協議中でも変更の書面（費用は協議中）を出してください。"
      };
    });
  }

  /** みなし受領を記録したこと（受領日と支払期日）。記録から 14 日以内のもの。 */
  private async deemedAlerts(today: string): Promise<PlannedOrderAlert[]> {
    const r = await this.deps.database.query(
      `SELECT e.id, e.order_id, e.occurred_on, e.detail, c.name AS item
         FROM order_events e LEFT JOIN conditions c ON c.id = e.condition_id
        WHERE e.event_type = 'deemed_receipt' AND e.status = 'active' AND e.created_at >= ($1::date - 14)`, [today]);
    return (r.rows as Row[]).map((x) => {
      const d = (x.detail ?? {}) as Row;
      return {
        key: `order-alert:deemed_receipt:${x.id}`, kind: "deemed_receipt" as const, orderId: Number(x.order_id), orderNo: "", to: [],
        title: `【発注台帳】みなし受領を記録しました（${x.item ?? ""}）`,
        body: `${x.item ?? "品目"} は校了予定日（${jaDate(dateStr(x.occurred_on)!)}）に提出があり、校了の通知が無かったため、`
          + `その日を受領日としました。\n支払期日：${d.payOn ? jaDate(String(d.payOn)) : "未定"}　金額：¥ ${Number(d.amount ?? 0).toLocaleString("ja-JP")}\n`
          + "検収書（役務提供完了通知書）は取引管理（台帳の検収・支払タブ）から作れます。受領に誤りがあれば経過で無効にしてください。"
      };
    });
  }
}

interface Head { orderNo: string; title: string; contactEmail: string | null; contactSlack: string | null }

export { ORDER_ALERT_LABEL };
