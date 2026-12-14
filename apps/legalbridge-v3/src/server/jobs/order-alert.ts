import { dateStr, int, str, type Transactable } from "../core/db.js";
import { translate } from "../core/errors.js";
import { recordAudit } from "../core/audit.js";
import { lineFieldOf, orderFieldOf, type OrderSnapshot } from "../orders/ledger.js";
import {
  describeDay, ORDER_ALERT_KEY, ORDER_ALERT_RULES, readOrderAlertSettings, whenToAlert,
  type AlertAudience, type OrderAlertRule, type OrderAlertSettings
} from "../ops/order-alert-settings.js";

/**
 * 発注台帳のアラート（docs/v3-outsourcing-orders.md §9。設定は ops/order-alert-settings.ts）。
 *
 * 「期日が来たら、出すべき書面を出す」ための知らせ。ルールごとに基準日と、知らせる日・繰り返し・宛先を設定で変える。
 *   未確定事項（定める予定期日）→ 補充・変更の書面／納品（納期）→ 校了の通知の記録／検収書（受領日）→ 検収書・役務提供完了通知書／
 *   変更の書面（変更の求めの日）→ 変更の書面／延長（延長のたびに 1 回）→ 変更合意を書面にしてメールで通知
 * 書面を出す（記録する）と対象から外れるので、知らせも止まる。
 *
 * 宛先は 台帳の発注者の担当者（contact）と 法務（legal）。届け方は アプリの通知（画面の鈴）。
 * メールは自動では送らない。法務宛ての通知に送るメールの下書き（宛先・件名・本文）を付け、法務が通知から「送信」を押して送る
 * （notifications/service.ts の sendMail）。担当者宛ての下書きには事業部の入力ページのリンクを付ける。
 * Slack（指定チャンネル・担当者への DM）は設定の slack.enabled を true にするまで送らない。
 * 担当者への DM（slack.dmContact）が届いたら、担当者には DM だけで知らせる（入力ページのリンクを DM に付ける）。
 * 担当者は LegalBridge に入れないので、担当者宛ての鈴とメールの下書きはそのときは作らない（二重に届かないように）。
 * 担当者に Slack ID が無い・DM が送れなかったときは、これまでどおり法務の通知に担当者宛ての下書きを付ける。
 * 同じ知らせは 1 日 1 回（知らせ 1 件ごとの鍵。監査記録の冪等キー）。流す前にみなし受領を確かめる。
 */

export const ACTOR = "system:order-alert";

/** 通知に付けるメールの下書き。送るのは人（通知の「送信」）。 */
export interface AlertMailDraft { to: string[]; cc: string[]; subject: string; body: string; orderId: number }

export interface OrderAlertDelivery {
  app(input: { audience: "user" | "legal"; email: string | null; kind: string; title: string; body: string;
               orderId: number; key: string; mail?: AlertMailDraft | null }): Promise<boolean>;
  /** Slack（入り口）。recipient はチャンネル ID か Slack のユーザー ID。 */
  slack(input: { orderId: number; recipient: string; body: string }): Promise<boolean>;
}

export interface OrderAlertDeps {
  database: Transactable;
  delivery: OrderAlertDelivery;
  /** みなし受領を確かめる（orders/service.ts の deemReceipts）。 */
  deem?: (today: string) => Promise<{ deemed: unknown[] }>;
  today?: () => string;
  /** メールの本文に付ける画面の URL（PUBLIC_BASE_URL）。 */
  baseUrl?: string;
  /** 担当者宛てのメールの下書きに付ける、事業部の入力ページのリンク（orders/biz-page.ts）。 */
  contactLink?: (orderId: number) => string | null;
}

/** 知らせる候補 1 件（その日に知らせるかはルールの設定で決める）。 */
export interface AlertTarget {
  rule: OrderAlertRule;
  orderId: number;
  /** 対象を一意に表す鍵（品目・欄・実績など）。 */
  ref: string;
  /** 基準日（期日の無いルールは null）。 */
  base: string | null;
  /** 何についてか（「キービジュアル の仕様」など）。 */
  what: string;
  /** 本文の詳しいところ。 */
  detail: string;
}

export interface OrderAlertReport {
  ran: boolean;
  reason?: string;
  date: string;
  preview: boolean;
  alerts: Array<{ key: string; rule: OrderAlertRule; phase: "first" | "repeat"; orderNo: string; title: string;
                  to: AlertAudience[]; delivered: Delivered; body?: string; mail?: AlertMailDraft | null;
                  /** 担当者へ Slack の DM で知らせる予定か（試算）。送れなければ下書きに戻る。 */
                  dmContact?: boolean }>;
  alreadySent: number;
  deemed: number;
  failures: Array<{ key: string; error: string }>;
}

export function tokyoToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(now);
}
const isWeekday = (ymd: string) => { const d = new Date(`${ymd}T00:00:00Z`).getUTCDay(); return d !== 0 && d !== 6; };
/** to − from の日数。 */
export const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const jaDate = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return y && m && d ? `${y}年${m}月${d}日` : ymd;
};
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

type Row = Record<string, any>;
/** 届けた数。draft はメールの下書きを付けた通知の数（送ってはいない）。 */
export interface Delivered { app: number; slack: number; draft: number }
interface Head { orderNo: string; title: string; contactEmail: string | null; contactSlack: string | null }

/** 知らせの件名（基準日から何日目か）。 */
export function alertTitle(rule: OrderAlertRule, orderNo: string, days: number | null): string {
  const label = ORDER_ALERT_RULES[rule].label;
  const when = days === null ? "" : days < 0 ? `（${ORDER_ALERT_RULES[rule].base}まで あと ${-days} 日）`
    : days === 0 ? `（${ORDER_ALERT_RULES[rule].base}が今日）` : `（${ORDER_ALERT_RULES[rule].base}から ${days} 日）`;
  return `【発注台帳】${orderNo} ${label}${when}`;
}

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

      // 先にみなし受領を確かめる（受領になった品目は、納品の知らせから検収書の知らせへ移る）。試算では書かない。
      if (!preview && this.deps.deem) report.deemed = (await this.deps.deem(today)).deemed.length;

      const targets = [
        ...await this.openItems(), ...await this.deliveries(), ...await this.inspections(), ...await this.changes(),
        ...await this.payments(), ...await this.extensions()
      ].filter((t) => settings.rules[t.rule]?.on);
      const heads = await this.heads([...new Set(targets.map((t) => t.orderId))]);
      const weekday = isWeekday(today);

      for (const t of targets) {
        const head = heads.get(t.orderId);
        if (!head) continue;
        const rule = settings.rules[t.rule];
        const days = t.base ? daysBetween(t.base, today) : null;
        const phase = days === null ? "first" : whenToAlert(rule, days, weekday);
        if (!phase) continue;
        const key = days === null ? `order-alert:${t.rule}:${t.ref}` : `order-alert:${t.rule}:${t.ref}:${t.base}:${today}`;
        const to = phase === "first" ? rule.to : rule.repeatTo;
        if (!to.length) continue;
        const title = alertTitle(t.rule, head.orderNo, days);
        const body = [
          `${t.what}${t.base ? `：${ORDER_ALERT_RULES[t.rule].base} ${jaDate(t.base)}（${describeDay(days!)}）` : ""}`,
          t.detail,
          `すること：${ORDER_ALERT_RULES[t.rule].action}`,
          "",
          `発注番号：${head.orderNo}`, `件名：${head.title}`,
          ...(this.deps.baseUrl ? [`${this.deps.baseUrl.replace(/\/$/, "")}/#/orders/${t.orderId}`] : [])
        ].filter((x) => x !== undefined && x !== null).join("\n");

        const already = await database.query("SELECT 1 FROM audit_events WHERE idempotency_key = $1", [key]);
        if (already.rows[0]) { report.alreadySent += 1; continue; }
        const delivered: Delivered = { app: 0, slack: 0, draft: 0 };
        const mail = this.draftOf({ t, head, to, title, body, settings });
        const dmPlanned = OrderAlertJob.dmPlanned(t, to, head, settings);
        if (!preview) {
          try {
            await this.deliver({ t, head, to, title, body, key, settings, delivered, mail, dmPlanned });
            // 1 つでも届けたら、今日はもう送らない（届かなかったものは次の実行でもう一度）。
            if (delivered.app + delivered.slack > 0) {
              await recordAudit(database, { actor: ACTOR, action: "order.alert", targetType: "order", targetId: t.orderId,
                idempotencyKey: key, detail: { rule: t.rule, phase, to, delivered } });
            }
          } catch (error) {
            report.failures.push({ key, error: (translate(error) as Error).message });
          }
        }
        report.alerts.push({ key, rule: t.rule, phase, orderNo: head.orderNo, title, to, delivered,
          ...(preview ? { body, dmContact: dmPlanned, mail: dmPlanned ? this.draftOf({ t, head, to, title, body, settings, skipContact: true }) : mail } : {}) });
      }
      return report;
    } catch (error) { throw translate(error); }
  }

  /** 宛て先の振り分け。担当者が決まっていない台帳は、担当者宛ての知らせを法務へ回す。 */
  private static route(to: AlertAudience[], head: Head) {
    const toContact = to.includes("contact") && Boolean(head.contactEmail);
    const toLegal = to.includes("legal") || (to.includes("contact") && !head.contactEmail);
    return { toContact, toLegal };
  }

  /** 担当者へ Slack の DM で知らせるか（Slack・個別 DM が有効で、担当者宛てで、担当者に Slack ID がある。支払は除く）。 */
  private static dmPlanned(t: AlertTarget, to: AlertAudience[], head: Head, settings: OrderAlertSettings): boolean {
    return settings.slack.enabled && settings.slack.dmContact && !ORDER_ALERT_RULES[t.rule].appOnly
      && OrderAlertJob.route(to, head).toContact && Boolean(head.contactSlack);
  }

  /** 担当者に添える事業部の入力ページの案内（リンクを作れなければ空）。 */
  private contactNote(orderId: number): string {
    const link = this.deps.contactLink ? this.deps.contactLink(orderId) : null;
    return link ? `\n\n確定・延長・提出・校了・変更の求めは、こちらから入れられます（30 日有効）：\n${link}` : "";
  }

  /**
   * 送るメールの下書き（送らない）。担当者宛てなら 宛先＝担当者・CC＝法務のメールの宛先、本文に入力ページのリンク。
   * 法務だけなら 法務のメールの宛先へ。アプリの通知だけのルール（支払）・メールを切った設定・宛先が無いときは作らない。
   */
  private draftOf(x: { t: AlertTarget; head: Head; to: AlertAudience[]; title: string; body: string; settings: OrderAlertSettings;
                        /** 担当者には DM で届けたので、担当者宛ての下書きは作らない。 */
                        skipContact?: boolean }): AlertMailDraft | null {
    const { t, head, to, title, body, settings } = x;
    if (!settings.email || ORDER_ALERT_RULES[t.rule].appOnly) return null;
    const { toContact, toLegal } = OrderAlertJob.route(to, head);
    if (toContact && x.skipContact) return null;
    if (toContact) {
      // 担当者（事業部）は LegalBridge に入れないので、入力ページのリンクを添える。
      return { to: [head.contactEmail!], cc: toLegal ? settings.legalEmails.filter((e) => e !== head.contactEmail) : [],
               subject: title, orderId: t.orderId, body: `${body}${this.contactNote(t.orderId)}` };
    }
    if (toLegal && settings.legalEmails.length) {
      return { to: [settings.legalEmails[0]], cc: settings.legalEmails.slice(1), subject: title, body, orderId: t.orderId };
    }
    return null;
  }

  private async deliver(x: { t: AlertTarget; head: Head; to: AlertAudience[]; title: string; body: string; key: string;
                             settings: OrderAlertSettings; delivered: Delivered; mail: AlertMailDraft | null; dmPlanned: boolean }) {
    const { t, head, to, title, body, key, settings, delivered, dmPlanned } = x;
    const { toContact, toLegal } = OrderAlertJob.route(to, head);
    // アプリの通知だけのルール（支払）は、Slack には出さない（メールの下書きも作らない）。
    const appOnly = Boolean(ORDER_ALERT_RULES[t.rule].appOnly);
    const app = settings.app || appOnly;
    // 担当者へは先に DM。届いたら担当者宛ての鈴と下書きは作らない（届かなければこれまでどおり下書きで）。
    let dmSent = false;
    if (dmPlanned) {
      try {
        dmSent = await this.deps.delivery.slack({ orderId: t.orderId, recipient: head.contactSlack!,
                                                  body: `${title}\n${body}${this.contactNote(t.orderId)}` });
      } catch { dmSent = false; }   // 送れなければ下書きに戻す（鈴と下書きは下で作る）
    }
    if (dmSent) delivered.slack += 1;
    const mail = dmSent ? this.draftOf({ t, head, to, title, body, settings, skipContact: true }) : x.mail;
    // 下書きは法務宛ての通知に付ける（送信を押すのは法務）。担当者だけ宛ての知らせでも、下書きがあれば法務に出す。
    if ((app && toLegal) || mail) {
      if (await this.deps.delivery.app({ audience: "legal", email: null, kind: t.rule, title, body, orderId: t.orderId,
                                         key: `${key}:legal`, mail })) {
        delivered.app += 1;
        if (mail) delivered.draft += 1;
      }
    }
    if (app && toContact && !dmSent && await this.deps.delivery.app({ audience: "user", email: head.contactEmail, kind: t.rule, title, body, orderId: t.orderId, key: `${key}:contact` })) delivered.app += 1;
    if (settings.slack.enabled && !appOnly) {
      if (settings.slack.channelId && await this.deps.delivery.slack({ orderId: t.orderId, recipient: settings.slack.channelId, body: `${title}\n${body}` })) delivered.slack += 1;
    }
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

  /** 未確定事項：未定の欄（定める予定期日）。確定・延長すると外れる（延長は基準日が変わる）。 */
  private async openItems(): Promise<AlertTarget[]> {
    const r = await this.deps.database.query(
      `SELECT f.order_id, f.condition_id, f.field_key, f.reason, f.due_on, c.name AS item
         FROM order_fields f
         JOIN orders o ON o.id = f.order_id AND o.state IN ('drafting', 'active')
         LEFT JOIN conditions c ON c.id = f.condition_id
        WHERE f.state = 'open' AND f.due_on IS NOT NULL`, []);
    return (r.rows as Row[]).map((x) => {
      const cid = int(x.condition_id) ?? 0;
      const label = ((cid ? lineFieldOf(String(x.field_key))?.label : orderFieldOf(String(x.field_key))?.label) ?? String(x.field_key))
        .replace(/（.*?）$/, "");
      return {
        rule: "open_item" as const, orderId: Number(x.order_id), ref: `${x.order_id}:${cid}:${x.field_key}`, base: dateStr(x.due_on),
        what: `${x.item ? `${x.item} の` : cid ? "" : "発注全体の"}${label}（未定）`, detail: `定められない理由：${x.reason ?? ""}`
      };
    });
  }

  /** 納品：最後に発行した版の納期（日付のもの）。校了の通知・みなし受領を記録すると外れる。 */
  private async deliveries(): Promise<AlertTarget[]> {
    const r = await this.deps.database.query(
      `SELECT DISTINCT ON (d.order_id) d.order_id, d.order_snapshot
         FROM documents d JOIN orders o ON o.id = d.order_id AND o.state = 'active'
        WHERE d.status = 'issued' AND d.order_snapshot IS NOT NULL
        ORDER BY d.order_id, d.revision_no DESC`, []);
    const ev = await this.deps.database.query(
      `SELECT order_id, condition_id, event_type FROM order_events
        WHERE status = 'active' AND condition_id IS NOT NULL AND event_type IN ('submission', 'final_notice', 'deemed_receipt')`, []);
    const has = (orderId: number, cid: number, types: string[]) =>
      (ev.rows as Row[]).some((e) => Number(e.order_id) === orderId && Number(e.condition_id) === cid && types.includes(String(e.event_type)));
    const out: AlertTarget[] = [];
    for (const row of r.rows as Row[]) {
      const orderId = Number(row.order_id);
      for (const l of ((row.order_snapshot ?? {}) as OrderSnapshot).lines ?? []) {
        const due = l.fields?.due;
        if (!due || due.state !== "set" || !isDate(due.text)) continue;
        if (has(orderId, l.conditionId, ["final_notice", "deemed_receipt"])) continue;
        const submitted = has(orderId, l.conditionId, ["submission"]);
        out.push({
          rule: "delivery", orderId, ref: `${orderId}:${l.conditionId}`, base: due.text, what: `${l.name} の納品`,
          detail: submitted ? "提出は記録されています。校了したら経過に校了の通知を記録してください（校了予定日を過ぎるとみなし受領になります）"
            : "提出の記録がありません。原因が発注者の側なら、予定期日の延長（補充）か変更の書面が要ります"
        });
      }
    }
    return out;
  }

  /** 検収書：受領した品目で、実績がまだ検収書（役務提供完了通知書）に結び付いていないもの。決定すると外れる。 */
  private async inspections(): Promise<AlertTarget[]> {
    const r = await this.deps.database.query(
      `SELECT e.id, e.order_id, e.condition_id, e.event_type, e.occurred_on, e.detail, c.name AS item, c.contract_form
         FROM order_events e
         JOIN orders o ON o.id = e.order_id AND o.state = 'active'
         LEFT JOIN conditions c ON c.id = e.condition_id
         JOIN condition_events ce ON ce.id = (e.detail ->> 'conditionEventId')::bigint
        WHERE e.status = 'active' AND e.event_type IN ('final_notice', 'deemed_receipt')
          AND ce.status = 'active' AND ce.document_id IS NULL`, []);
    return (r.rows as Row[]).map((x) => {
      const d = (x.detail ?? {}) as Row;
      const doc = String(x.contract_form ?? "") === "準委任" ? "役務提供完了通知書" : "検収書";
      return {
        rule: "inspection" as const, orderId: Number(x.order_id), ref: `${x.order_id}:${x.id}`, base: dateStr(x.occurred_on),
        what: `${x.item ?? "品目"} の${doc}`,
        detail: `${x.event_type === "deemed_receipt" ? "校了予定日に提出があり校了の通知が無かったため、みなし受領としました。" : "校了の通知により受領しました。"}`
          + `支払期日：${d.payOn ? jaDate(String(d.payOn)) : "未定"}　金額：¥ ${Number(d.amount ?? 0).toLocaleString("ja-JP")}。`
          + "取引管理（台帳の検収・支払タブ）から作れます（同じ相手先の実績はまとめて 1 通にできます）"
      };
    });
  }

  /** 変更の書面：変更の求めのあと、変更の書面が出ていないもの。出すと外れる。 */
  private async changes(): Promise<AlertTarget[]> {
    const r = await this.deps.database.query(
      `SELECT e.id, e.order_id, e.occurred_on, e.detail, c.name AS item
         FROM order_events e
         JOIN orders o ON o.id = e.order_id AND o.state = 'active'
         LEFT JOIN conditions c ON c.id = e.condition_id
        WHERE e.event_type = 'change_request' AND e.status = 'active'
          AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.order_id = e.order_id AND d.status = 'issued'
                           AND d.revision_kind = 'change' AND d.issued_at::date >= e.occurred_on)`, []);
    return (r.rows as Row[]).map((x) => {
      const note = str((x.detail as Row | null)?.note);
      return {
        rule: "change" as const, orderId: Number(x.order_id), ref: `${x.order_id}:${x.id}`, base: dateStr(x.occurred_on),
        what: `${x.item ? `${x.item} の` : ""}変更の求め`, detail: note ? `内容：${note}` : ""
      };
    });
  }

  /**
   * 支払：受領した品目の実績で、支払期日（予定の回の pay_on）があり、支払が立っていないもの。
   * 立っている＝取り消していない支払がその実績に割り当てられている。
   */
  private async payments(): Promise<AlertTarget[]> {
    const r = await this.deps.database.query(
      `SELECT e.id, e.order_id, c.name AS item, s.pay_on, ce.amount, ce.document_id
         FROM order_events e
         JOIN orders o ON o.id = e.order_id AND o.state = 'active'
         LEFT JOIN conditions c ON c.id = e.condition_id
         JOIN condition_events ce ON ce.id = (e.detail ->> 'conditionEventId')::bigint AND ce.status = 'active'
         JOIN condition_schedules s ON s.id = ce.schedule_id AND s.pay_on IS NOT NULL
        WHERE e.status = 'active' AND e.event_type IN ('final_notice', 'deemed_receipt')
          AND NOT EXISTS (SELECT 1 FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id
                           WHERE pa.event_id = ce.id AND p.status <> 'canceled')`, []);
    return (r.rows as Row[]).map((x) => ({
      rule: "payment" as const, orderId: Number(x.order_id), ref: `${x.order_id}:${x.id}`, base: dateStr(x.pay_on),
      what: `${x.item ?? "品目"} の支払`,
      detail: `金額：¥ ${Number(x.amount ?? 0).toLocaleString("ja-JP")}。支払が立っていません`
        + (x.document_id ? "（検収書は決定済み）" : "（検収書もまだです）")
    }));
  }

  /** 延長（延長を記録するたびに 1 回。回数を鍵に入れる）。延長は何回でもよいが、そのたびに変更合意を通知する。 */
  private async extensions(): Promise<AlertTarget[]> {
    const r = await this.deps.database.query(
      `SELECT f.order_id, f.condition_id, f.field_key, f.due_on, f.extended_count, c.name AS item
         FROM order_fields f
         JOIN orders o ON o.id = f.order_id AND o.state IN ('drafting', 'active')
         LEFT JOIN conditions c ON c.id = f.condition_id
        WHERE f.state = 'open' AND f.extended_count >= 1`, []);
    return (r.rows as Row[]).map((x) => {
      const cid = int(x.condition_id) ?? 0;
      const label = ((cid ? lineFieldOf(String(x.field_key))?.label : orderFieldOf(String(x.field_key))?.label) ?? String(x.field_key))
        .replace(/（.*?）$/, "");
      return {
        rule: "extension" as const, orderId: Number(x.order_id), ref: `${x.order_id}:${cid}:${x.field_key}:${x.extended_count}`, base: null,
        what: `${x.item ? `${x.item} の` : cid ? "" : "発注全体の"}${label}`,
        detail: `定める予定期日を延ばしました（${x.extended_count} 回目。いまの予定期日 ${dateStr(x.due_on) ? jaDate(dateStr(x.due_on)!) : ""}）。`
          + "変更合意を書面（補充）にして、受注者へメールで送ってください"
      };
    });
  }
}
