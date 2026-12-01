/**
 * 発注台帳のアラートの設定（settings の order_alert。docs/v3-outsourcing-orders.md §9）。
 *
 * 画面（設定タブ）とジョブ（jobs/order-alert.ts）の両方がここを読む。ブラウザでも読むので、サーバ専用のものは import しない。
 *
 * 送り方は メール とアプリの通知（画面の鈴）。Slack（指定チャンネル・個別 DM）は入り口だけ用意してあり、
 * slack.enabled を true にするまで送らない（チャンネル ID と DM の要否はここに持つ）。
 */

export const ORDER_ALERT_KEY = "order_alert";

export type OrderAlertKind =
  | "open_due_soon"        // 未定の事項の予定期日が近い
  | "open_overdue"         // 未定の事項の予定期日を過ぎた
  | "second_extension"     // 延長が 2 回目（品目を外して別に発注するかの判断）
  | "change_pending"       // 変更の求めから変更の書面が出ていない
  | "deemed_receipt"       // みなし受領を記録した（受領日と支払期日）
  | "missing_submission";  // 校了予定日に提出がない

export const ORDER_ALERT_LABEL: Record<OrderAlertKind, string> = {
  open_due_soon: "未定の事項の予定期日が近い",
  open_overdue: "未定の事項の予定期日を過ぎた",
  second_extension: "延長が 2 回目",
  change_pending: "変更の求めから変更の書面が出ていない",
  deemed_receipt: "みなし受領を記録した",
  missing_submission: "校了予定日に提出がない"
};

/** 誰に知らせるか。contact＝台帳の発注者の担当者、legal＝法務。 */
export type AlertAudience = "contact" | "legal";

export interface OrderAlertSettings {
  enabled: boolean;
  /** 未定の事項の予定期日の何日前に知らせるか（その日ちょうどに 1 回）。 */
  daysBefore: number[];
  /** 予定期日の超過は平日だけ知らせる。 */
  overdueWeekdaysOnly: boolean;
  /** 変更の求めから何日で知らせるか。 */
  changePendingDays: number;
  /** 知らせる種類と宛先。 */
  kinds: Record<OrderAlertKind, { on: boolean; to: AlertAudience[] }>;
  /** 法務のメールの宛先（空ならメールは担当者だけ。アプリの通知は法務の全員に出る）。 */
  legalEmails: string[];
  /** 送り方。 */
  email: boolean;
  app: boolean;
  /** Slack（入り口だけ。enabled を true にするまで送らない）。 */
  slack: { enabled: boolean; channelId: string; dmContact: boolean };
}

export const DEFAULT_ORDER_ALERT: OrderAlertSettings = {
  enabled: true,
  daysBefore: [7, 1],
  overdueWeekdaysOnly: true,
  changePendingDays: 7,
  kinds: {
    open_due_soon: { on: true, to: ["contact"] },
    open_overdue: { on: true, to: ["contact", "legal"] },
    second_extension: { on: true, to: ["legal"] },
    change_pending: { on: true, to: ["legal", "contact"] },
    deemed_receipt: { on: true, to: ["contact", "legal"] },
    missing_submission: { on: true, to: ["legal"] }
  },
  legalEmails: [],
  email: true,
  app: true,
  slack: { enabled: false, channelId: "", dmContact: false }
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SLACK_CHANNEL = /^[CG][A-Z0-9]{6,}$/;
const KINDS = Object.keys(DEFAULT_ORDER_ALERT.kinds) as OrderAlertKind[];

/** 保存する値を確かめて整える。直せない誤りは理由の一覧を返す（保存しない）。 */
export function parseOrderAlertSettings(input: unknown): { value: OrderAlertSettings; errors: string[] } {
  const src = (input && typeof input === "object" ? input : {}) as Record<string, any>;
  const d = DEFAULT_ORDER_ALERT;
  const errors: string[] = [];
  const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);
  const days = (Array.isArray(src.daysBefore) ? src.daysBefore : d.daysBefore)
    .map(Number).filter((n: number) => Number.isInteger(n) && n >= 0 && n <= 60);
  const pending = Number(src.changePendingDays ?? d.changePendingDays);
  if (!Number.isInteger(pending) || pending < 1 || pending > 60) errors.push("変更の求めから知らせるまでの日数は 1〜60 日で");
  const legalEmails = (Array.isArray(src.legalEmails) ? src.legalEmails : d.legalEmails)
    .map((x: unknown) => String(x ?? "").trim()).filter(Boolean);
  for (const e of legalEmails) if (!EMAIL.test(e)) errors.push(`法務のメールの宛先が読めません（${e}）`);
  const kinds = { ...d.kinds };
  for (const k of KINDS) {
    const v = src.kinds?.[k];
    if (!v || typeof v !== "object") continue;
    const to = (Array.isArray(v.to) ? v.to : kinds[k].to).filter((x: unknown) => x === "contact" || x === "legal");
    kinds[k] = { on: bool(v.on, kinds[k].on), to };
  }
  const slackSrc = (src.slack && typeof src.slack === "object" ? src.slack : {}) as Record<string, unknown>;
  const channelId = String(slackSrc.channelId ?? "").trim();
  if (channelId && !SLACK_CHANNEL.test(channelId)) errors.push(`Slack のチャンネル ID が読めません（${channelId}。C から始まる ID）`);
  return {
    value: {
      enabled: bool(src.enabled, d.enabled),
      daysBefore: [...new Set<number>(days)].sort((a, b) => b - a),
      overdueWeekdaysOnly: bool(src.overdueWeekdaysOnly, d.overdueWeekdaysOnly),
      changePendingDays: Number.isInteger(pending) ? pending : d.changePendingDays,
      kinds, legalEmails,
      email: bool(src.email, d.email),
      app: bool(src.app, d.app),
      slack: { enabled: bool(slackSrc.enabled, false), channelId, dmContact: bool(slackSrc.dmContact, false) }
    },
    errors
  };
}

/** 保存されている値を読む（壊れていても既定で動く）。 */
export function readOrderAlertSettings(stored: unknown): OrderAlertSettings {
  return parseOrderAlertSettings(stored ?? {}).value;
}
