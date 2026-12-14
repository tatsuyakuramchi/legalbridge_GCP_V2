/**
 * 発注台帳のアラートの設定（settings の order_alert。docs/v3-outsourcing-orders.md §9）。
 *
 * アラートは「期日が来たら、出すべき書面を出す」ための知らせ。知らせる条件はルールごとに設定で変える：
 *
 *   未確定事項 … 定める予定期日 を基準に → 定まれば補充の書面、延ばすなら延長（補充）、内容を変えるなら変更の書面
 *   納品       … 納期（校了予定日）を基準に → 校了の通知を記録して受領（受領すると検収書の段へ）
 *   検収書     … 受領日 を基準に → 検収書（準委任は役務提供完了通知書）を作って送る
 *   変更の書面 … 変更の求めの日 を基準に → 変更の書面（費用・納期は協議中でもよい）を出す
 *   支払       … 支払期日 を基準に → 支払が立っていなければ立てる（アプリの通知だけ。メール・Slack には出さない）
 *   延長 … 延長を記録するたびに 1 回 → 定める予定期日の変更の合意を、書面（署名なし）にして受注者へメールで通知する
 *
 * 各ルールは「基準日から何日目に知らせるか（前は −）」「その後、済むまで繰り返すか（毎日・平日）・何日目から」
 * 「最初の知らせの宛先」「繰り返しの宛先」を持つ。書面を出す（または記録する）と、そのルールの知らせは止まる。
 *
 * 画面（設定タブ）とジョブ（jobs/order-alert.ts）の両方がここを読む。ブラウザでも読むので、サーバ専用のものは import しない。
 * 送り方は メール とアプリの通知（画面の鈴）と Slack（指定チャンネル・担当者への個別 DM。slack.enabled で送る）。
 */

export const ORDER_ALERT_KEY = "order_alert";

export type OrderAlertRule = "open_item" | "delivery" | "inspection" | "change" | "payment" | "extension";
/** 誰に知らせるか。contact＝台帳の発注者の担当者、legal＝法務。 */
export type AlertAudience = "contact" | "legal";
export type RepeatCadence = "none" | "daily" | "weekdays";

export interface AlertRuleSettings {
  on: boolean;
  /** 基準日から何日目に知らせるか（前は −、当日は 0）。その日ちょうどに 1 回。 */
  offsets: number[];
  /** その後、済むまで繰り返すか。 */
  repeat: RepeatCadence;
  /** 繰り返しを始める日（基準日から何日目）。 */
  repeatFrom: number;
  /** 最初の知らせ（offsets の日）の宛先。 */
  to: AlertAudience[];
  /** 繰り返しの宛先（超過したら法務にも、など）。 */
  repeatTo: AlertAudience[];
}

export interface RuleMeta {
  label: string;
  /** 基準日の名前（画面の説明）。 */
  base: string;
  /** 出す書面・すること（知らせの文面にも出す）。 */
  action: string;
  /** 何をしたら止まるか（画面の説明）。 */
  stops: string;
  /** 期日の無いルール（起きたときに 1 回）。 */
  eventOnly?: boolean;
  /** アプリの通知だけで知らせる（メール・Slack には出さない）。 */
  appOnly?: boolean;
}

export const ORDER_ALERT_RULES: Record<OrderAlertRule, RuleMeta> = {
  open_item: {
    label: "未確定事項", base: "定める予定期日",
    action: "定まったら補充の書面を出す（延ばすなら延長を入れて補充、内容を変えるなら変更の書面）",
    stops: "確定・延長（予定期日が変わる）"
  },
  delivery: {
    label: "納品", base: "納期（校了予定日）",
    action: "納品・校了を確かめて、経過に校了の通知を記録する（受領すると検収書の段へ）",
    stops: "校了の通知・みなし受領を記録"
  },
  inspection: {
    label: "検収書", base: "受領日",
    action: "検収書（準委任は役務提供完了通知書）を作って送る",
    stops: "検収書・役務提供完了通知書を決定（実績に結び付く）"
  },
  change: {
    label: "変更の書面", base: "変更の求めの日",
    action: "変更の書面を出す（費用・納期の変更は協議中でもよい。約款第3条第2項）",
    stops: "変更の書面を発行"
  },
  payment: {
    label: "支払", base: "支払期日",
    action: "支払が立っていなければ立てる（検収書から支払を立てる。取引管理の検収・支払タブ）",
    stops: "支払を立てる（取り消した支払は数えない）", appOnly: true
  },
  // 延長は何回でもよいが、そのたびに変更合意を受注者へ通知する（2026-12-01 の決定。署名は取らず、legal@ からメールで送る）。
  extension: {
    label: "延長（変更合意の通知）", base: "（延長したとき）",
    action: "定める予定期日の変更（合意）を書面にして、受注者へメールで送る（補充を発行すると送付の下書きが通知に付く）",
    stops: "（延長 1 回ごとに 1 回知らせる）", eventOnly: true
  }
};

export interface OrderAlertSettings {
  enabled: boolean;
  rules: Record<OrderAlertRule, AlertRuleSettings>;
  /** 法務のメールの宛先（空ならメールは担当者だけ。アプリの通知は法務の全員に出る）。 */
  legalEmails: string[];
  /**
   * 発注書（発注台帳から出す紙）に書く、提出・確定・校了の連絡の CC 先（メール取込で読む受信箱のアドレス）。
   * 空なら「件名に発注番号を入れてください」だけを書く。docs/v3-outsourcing-orders.md §8.2
   */
  mailCc: string;
  email: boolean;
  app: boolean;
  /** Slack（enabled を true にするまで送らない。dmContact で担当者へ DM。DM が届いた担当者には下書きを作らない）。 */
  slack: { enabled: boolean; channelId: string; dmContact: boolean };
}

export const DEFAULT_ORDER_ALERT: OrderAlertSettings = {
  enabled: true,
  rules: {
    open_item: { on: true, offsets: [-7, -1, 0], repeat: "weekdays", repeatFrom: 1, to: ["contact"], repeatTo: ["contact", "legal"] },
    delivery: { on: true, offsets: [-3, 0], repeat: "weekdays", repeatFrom: 1, to: ["contact"], repeatTo: ["contact", "legal"] },
    inspection: { on: true, offsets: [0], repeat: "weekdays", repeatFrom: 7, to: ["legal"], repeatTo: ["legal", "contact"] },
    change: { on: true, offsets: [3], repeat: "weekdays", repeatFrom: 7, to: ["legal"], repeatTo: ["legal", "contact"] },
    payment: { on: true, offsets: [-7], repeat: "none", repeatFrom: 0, to: ["legal"], repeatTo: [] },
    extension: { on: true, offsets: [0], repeat: "none", repeatFrom: 0, to: ["legal"], repeatTo: [] }
  },
  legalEmails: [],
  mailCc: "",
  email: true,
  app: true,
  slack: { enabled: false, channelId: "", dmContact: false }
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SLACK_CHANNEL = /^[CG][A-Z0-9]{6,}$/;
export const RULE_KEYS = Object.keys(DEFAULT_ORDER_ALERT.rules) as OrderAlertRule[];
const audiences = (v: unknown, fallback: AlertAudience[]): AlertAudience[] =>
  Array.isArray(v) ? [...new Set(v.filter((x): x is AlertAudience => x === "contact" || x === "legal"))] : fallback;

/** 保存する値を確かめて整える。直せない誤りは理由の一覧を返す（保存しない）。 */
export function parseOrderAlertSettings(input: unknown): { value: OrderAlertSettings; errors: string[] } {
  const src = (input && typeof input === "object" ? input : {}) as Record<string, any>;
  const d = DEFAULT_ORDER_ALERT;
  const errors: string[] = [];
  const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);
  const rules = {} as OrderAlertSettings["rules"];
  for (const k of RULE_KEYS) {
    const v = (src.rules?.[k] && typeof src.rules[k] === "object" ? src.rules[k] : {}) as Record<string, any>;
    const base = d.rules[k];
    const offsetsRaw = Array.isArray(v.offsets) ? v.offsets : base.offsets;
    const offsets = [...new Set<number>(offsetsRaw.map(Number))].sort((a, b) => a - b);
    if (offsets.some((n) => !Number.isInteger(n) || n < -60 || n > 60)) {
      errors.push(`${ORDER_ALERT_RULES[k].label}：知らせる日は −60〜60 の整数で（前は −）`);
    }
    const repeat: RepeatCadence = ["none", "daily", "weekdays"].includes(v.repeat) ? v.repeat : base.repeat;
    const repeatFrom = Number(v.repeatFrom ?? base.repeatFrom);
    if (!Number.isInteger(repeatFrom) || repeatFrom < -60 || repeatFrom > 120) {
      errors.push(`${ORDER_ALERT_RULES[k].label}：繰り返しを始める日は −60〜120 の整数で`);
    }
    rules[k] = {
      on: bool(v.on, base.on),
      offsets: offsets.filter((n) => Number.isInteger(n)),
      repeat: ORDER_ALERT_RULES[k].eventOnly ? "none" : repeat,
      repeatFrom: Number.isInteger(repeatFrom) ? repeatFrom : base.repeatFrom,
      to: audiences(v.to, base.to),
      repeatTo: audiences(v.repeatTo, base.repeatTo)
    };
    if (rules[k].on && !rules[k].to.length && !(rules[k].repeat !== "none" && rules[k].repeatTo.length)) {
      errors.push(`${ORDER_ALERT_RULES[k].label}：宛先（担当者・法務）を 1 つ以上選んでください`);
    }
  }
  const legalEmails = (Array.isArray(src.legalEmails) ? src.legalEmails : d.legalEmails)
    .map((x: unknown) => String(x ?? "").trim()).filter(Boolean);
  for (const e of legalEmails) if (!EMAIL.test(e)) errors.push(`法務のメールの宛先が読めません（${e}）`);
  const mailCc = String(src.mailCc ?? d.mailCc).trim();
  if (mailCc && !EMAIL.test(mailCc)) errors.push(`発注書に書く連絡の CC 先が読めません（${mailCc}）`);
  const slackSrc = (src.slack && typeof src.slack === "object" ? src.slack : {}) as Record<string, unknown>;
  const channelId = String(slackSrc.channelId ?? "").trim();
  if (channelId && !SLACK_CHANNEL.test(channelId)) errors.push(`Slack のチャンネル ID が読めません（${channelId}。C から始まる ID）`);
  return {
    value: {
      enabled: bool(src.enabled, d.enabled), rules, legalEmails, mailCc,
      email: bool(src.email, d.email), app: bool(src.app, d.app),
      slack: { enabled: bool(slackSrc.enabled, false), channelId, dmContact: bool(slackSrc.dmContact, false) }
    },
    errors
  };
}

/** 保存されている値を読む（壊れていても既定で動く）。 */
export function readOrderAlertSettings(stored: unknown): OrderAlertSettings {
  return parseOrderAlertSettings(stored ?? {}).value;
}

/**
 * その日に知らせるか（基準日から days 日目）。知らせる日（offsets）なら first、繰り返しの日なら repeat、どちらでもなければ null。
 * 同じ日が両方に当たるときは first（最初の知らせの宛先）。
 */
export function whenToAlert(rule: AlertRuleSettings, days: number, weekday: boolean): "first" | "repeat" | null {
  if (rule.offsets.includes(days)) return "first";
  if (rule.repeat === "none" || days < rule.repeatFrom) return null;
  if (rule.repeat === "weekdays" && !weekday) return null;
  return "repeat";
}

/** 日数の書き方（画面と本文）。 */
export function describeDay(days: number): string {
  return days === 0 ? "当日" : days < 0 ? `${-days} 日前` : `${days} 日後`;
}

/**
 * 法務の CC を足す（文書を相手先へ送るとき。2026-12-01 の決定）。宛先・CC に既にあるアドレスは足さない（大文字小文字は見ない）。
 */
export function withLegalCcList(to: string[], cc: string[], legal: string[]): string[] {
  const have = new Set([...to, ...cc].map((e) => e.toLowerCase()));
  const add: string[] = [];
  for (const e of legal) {
    if (have.has(e.toLowerCase())) continue;
    have.add(e.toLowerCase());
    add.push(e);
  }
  return [...cc, ...add];
}
