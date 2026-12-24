import { type Queryable, dateStr, int, str } from "../core/db.js";
import { toMajor } from "../documents/context-repository.js";
import { DomainError } from "../core/errors.js";
import { recordAudit } from "../core/audit.js";
import { ConditionEventService } from "../conditions/event-service.js";
import { payDateFromTerms } from "../conditions/payment-terms.js";
import { defaultPayDay } from "../documents/po-sheet.js";
import { lineFieldOf, overlayLines, type FieldRow, type OrderSnapshot } from "./ledger.js";

/**
 * 台帳の受領を、条件の実績と支払期日にする（docs/v3-outsourcing-orders.md §7）。
 *
 *   ・受領日：校了の通知の日。校了予定日に提出があって通知が来ていなければ、校了予定日（みなし受領）
 *   ・実績：その品目の条件に「納品」を 1 件（台帳の値を重ねた金額・契約形態）。検収書・支払の既存の流れはここから先をそのまま使う
 *   ・支払期日：台帳の支払日（受領月の翌月{20日|末日}。空なら個人 20 日・法人 末日）。予定の回（condition_schedules）の
 *     pay_on に入れる。実績の付いていない回があればそれに、無ければ回を 1 つ足して付ける
 *
 * 未定の欄が残る品目は受領にしない（仕様・数量が決まっていなければ検収の基準が無い）。
 */

type Row = Record<string, any>;

export interface ReceiptResult {
  conditionId: number;
  receiptOn: string;
  payOn: string | null;
  payRule: string;
  scheduleId: number;
  conditionEventId: number;
  amount: number;
  /** 受領日から 60 日を超える支払期日（月単位の締めでは 2 か月の運用。人に確かめてもらう）。 */
  over60: boolean;
}

const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** 支払日（20日・末日）を支払条件の書き方にする（「翌月20日払い」「翌月末払い」）。 */
export function payRuleOf(payDay: string): string {
  const day = payDay.trim().replace(/日$/, "");
  return /^末/.test(day) ? "翌月末払い" : `翌月${day}日払い`;
}

/** その品目がもう受領になっているか（校了の通知・みなし受領で実績まで立てたもの）。 */
export async function receivedAlready(client: Queryable, orderId: number, conditionId: number): Promise<boolean> {
  const r = await client.query(
    `SELECT 1 FROM order_events
      WHERE order_id = $1 AND condition_id = $2 AND status = 'active'
        AND event_type IN ('final_notice', 'deemed_receipt') AND detail ? 'conditionEventId'
      LIMIT 1`, [orderId, conditionId]);
  return Boolean(r.rows[0]);
}

export async function recordReceipt(client: Queryable, events: ConditionEventService, input: {
  orderId: number; conditionId: number; receiptOn: string; actor: string; deemed?: boolean;
}): Promise<ReceiptResult> {
  const { orderId, conditionId, receiptOn, actor } = input;
  const on = await client.query("SELECT 1 FROM order_lines WHERE order_id = $1 AND condition_id = $2", [orderId, conditionId]);
  if (!on.rows[0]) throw new DomainError("VALIDATION", `この台帳の明細に条件 ${conditionId} はありません`);
  if (await receivedAlready(client, orderId, conditionId)) {
    throw new DomainError("CONFLICT", "この品目はもう受領になっています。直すなら経過の受領を無効にしてから");
  }
  const fieldsR = await client.query(
    `SELECT condition_id, field_key, state, value, reason, due_on FROM order_fields
      WHERE order_id = $1 AND (condition_id = $2 OR condition_id IS NULL)`, [orderId, conditionId]);
  const fields: FieldRow[] = fieldsR.rows.map((f) => ({
    conditionId: int((f as Row).condition_id), key: String((f as Row).field_key), state: (f as Row).state,
    value: (f as Row).value ?? null, reason: str((f as Row).reason), dueOn: dateStr((f as Row).due_on)
  }));
  const open = fields.filter((f) => f.conditionId === conditionId && f.state === "open");
  if (open.length) {
    throw new DomainError("VALIDATION",
      `未定の事項（${open.map((f) => lineFieldOf(f.key)?.label ?? f.key).join("・")}）が残る品目は受領にできません。先に確定してください（補充）`);
  }
  const cR = await client.query(
    `SELECT c.id, c.name, c.contract_form, c.quantity, c.unit_amount, c.flat_amount, c.currency, p.kind AS party_kind
       FROM conditions c LEFT JOIN parties p ON p.id = c.counterparty_id WHERE c.id = $1`, [conditionId]);
  const c = cR.rows[0] as Row | undefined;
  if (!c) throw new DomainError("NOT_FOUND", `条件 ${conditionId} が見つかりません`);
  const qty = Number(c.quantity ?? 1) || 1;
  // 条件の額は最小通貨単位（EUR なら セント）、台帳の単価は表示の単位（EUR 1,200）。表示の単位にそろえて重ね、
  // 予定・実績に書く額は最小通貨単位に戻す（外貨で、台帳の単価を入れた品目の受領が 1/100 の額になっていた）。
  const perMajor = Math.round(1 / (toMajor(1, String(c.currency ?? "JPY")) ?? 1));
  const unit = c.unit_amount !== null && c.unit_amount !== undefined ? Number(c.unit_amount) / perMajor : null;
  const flat = c.flat_amount !== null && c.flat_amount !== undefined ? Number(c.flat_amount) / perMajor : null;
  const [line] = overlayLines([{
    condition_id: conditionId, item_name: c.name, quantity: qty,
    unit_price: unit ?? (flat !== null ? flat / qty : 0),
    amount_ex_tax: flat ?? (unit ?? 0) * qty,
    payment_terms: str(c.contract_form) ?? ""
  }], fields);
  const amount = Math.round((Number(line.amount_ex_tax) || 0) * perMajor);
  const payDayField = fields.find((f) => f.conditionId === null && f.key === "PAYMENT_DAY" && f.state === "set");
  const payDay = str(payDayField?.value) ?? defaultPayDay(c.party_kind);
  const payRule = payRuleOf(payDay);
  const payOn = payDateFromTerms(receiptOn, payRule);

  // 実績の付いていない納品・検収の回があればそれに、無ければ回を足す。着手金（契約時）・定期の回は使わない
  // （分けて払う約束の回を、受領の回で上書きしない）。
  const free = await client.query(
    `SELECT s.id FROM condition_schedules s
      WHERE s.condition_id = $1 AND s.trigger_kind IN ('on_delivery', 'on_inspection')
        AND NOT EXISTS (SELECT 1 FROM condition_events e WHERE e.schedule_id = s.id AND e.status = 'active')
      ORDER BY s.seq LIMIT 1`, [conditionId]);
  let scheduleId = int((free.rows[0] as Row | undefined)?.id);
  if (scheduleId) {
    await client.query("UPDATE condition_schedules SET due_on = $2::date, pay_on = $3::date WHERE id = $1",
      [scheduleId, receiptOn, payOn]);
  } else {
    const ins = await client.query(
      `INSERT INTO condition_schedules (condition_id, seq, trigger_kind, planned_amount, due_on, pay_on, label)
       VALUES ($1, (SELECT COALESCE(max(seq), 0) + 1 FROM condition_schedules WHERE condition_id = $1),
               'on_delivery', $2, $3::date, $4::date, $5)
       RETURNING id`, [conditionId, amount, receiptOn, payOn, `受領 ${receiptOn}`]);
    scheduleId = Number((ins.rows[0] as Row).id);
  }
  const ev = await events.addWithin(client, conditionId, {
    eventType: "delivery", occurredOn: receiptOn, amount, quantity: Number(line.quantity) || null,
    scheduleId, contractForm: str(line.payment_terms),
    deliverable: str(c.name),
    note: input.deemed ? "発注台帳：校了予定日のみなし受領" : "発注台帳：校了の通知による受領"
  }, actor);
  await recordAudit(client, { actor, action: "order.receipt", targetType: "order", targetId: orderId,
    detail: { conditionId, receiptOn, payOn, scheduleId, conditionEventId: ev.id, amount, deemed: Boolean(input.deemed) } });
  return { conditionId, receiptOn, payOn, payRule, scheduleId, conditionEventId: ev.id, amount,
           over60: payOn !== null && payOn > addDays(receiptOn, 60) };
}

/**
 * みなし受領の候補（§7）。最後に発行した版の写しで、校了予定日（納期の欄が日付のもの）が来ていて、
 * その品目に提出があり、校了の通知・みなし受領がまだのもの。提出が無いものは「未提出のまま過ぎた」で返す。
 */
export function deemedCandidates(snapshot: OrderSnapshot | null, today: string,
  submitted: Set<number>, received: Set<number>): { deem: Array<{ conditionId: number; due: string; name: string }>;
                                                     missing: Array<{ conditionId: number; due: string; name: string }> } {
  const deem: Array<{ conditionId: number; due: string; name: string }> = [];
  const missing: Array<{ conditionId: number; due: string; name: string }> = [];
  for (const l of snapshot?.lines ?? []) {
    const due = l.fields.due;
    if (!due || due.state !== "set" || !/^\d{4}-\d{2}-\d{2}$/.test(due.text) || due.text > today) continue;
    if (received.has(l.conditionId)) continue;
    (submitted.has(l.conditionId) ? deem : missing).push({ conditionId: l.conditionId, due: due.text, name: l.name });
  }
  return { deem, missing };
}
