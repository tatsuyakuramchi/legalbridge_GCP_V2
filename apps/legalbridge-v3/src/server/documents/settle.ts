/**
 * 中間清算・最終清算の組み立て（第3段階 3b）。docs/document-roles.md
 *
 * 覚書で「基準日までの分を○円で確定する」と決めたものを台帳に落とす。ここは純粋な計算で、
 * 書くのは role-apply.ts（調整の実績・PaymentService.createFromEvents・condition_settlements・close）。
 *
 * 基準日までの実績を 3 つに分ける：
 *   支払済み     … もう払った（受け取った）。触らない
 *   未払（別に払う）… 支払は立っているが未払。清算金に含めず、そのまま払う（決めたこと 1）
 *   支払の無い実績 … まだ請求していない分。清算金はこれの代わり
 * 清算金と「支払の無い実績」の差を、基準日付けの調整の実績で埋め、両方をまとめて清算金の支払にする。
 * 清算金 0（債権債務なし）なら支払は立てず、差額の調整だけ入れて清算済みにする。
 * 実績の無い予定（基準日まで）は、清算済みの線で畳む（支払文書処理で催促しない）。
 */

import { splitToTotal } from "../payments/service.js";

export type SettleMode = "interim" | "final";

export interface SettleCondition {
  id: number;
  conditionNo: string | null;
  name: string;
  /** 条件の向き（out＝許諾＝当社が受け取る、in＝取得＝当社が払う）。 */
  direction: "in" | "out";
  currency: string;
  partyId: number | null;
  partyName: string;
  termEnd: string | null;
  status: string;
  closed: boolean;
  /** いまの清算済みの線（あれば）。 */
  settledThrough: string | null;
}

export interface SettleEvent {
  id: number;
  conditionId: number;
  occurredOn: string;
  amount: number;
  /** 割り当てた支払（取り消し以外）の状態。無ければ null。 */
  paymentStatus: "planned" | "approved" | "paid" | null;
  paymentNo: string | null;
  /** 清算済みの線より前の日付で後から入れた実績（「清算後の追加」の印）。 */
  late?: boolean;
}

export interface SettleSchedule { id: number; conditionId: number; dueOn: string | null; plannedAmount: number; hasEvent: boolean }

export interface SettleInput {
  mode: SettleMode;
  throughOn: string | null;
  /** 覚書の清算金（税抜）。0 は債権債務なし。 */
  amount: number | null;
  amountBasis: "net" | "gross";
  /** 役割の向き（out＝当社が払う、in＝当社が受け取る）。空なら条件から。 */
  direction: "in" | "out" | null;
  currency: string | null;
  conditions: SettleCondition[];
  events: SettleEvent[];
  schedules: SettleSchedule[];
}

export interface SettleLine {
  conditionId: number;
  label: string;
  recorded: number;
  paid: number;
  /** 未払（別に払う）。 */
  unpaid: number;
  unpaidCount: number;
  /** 支払の無い実績。清算金はこれの代わり。 */
  unbilled: number;
  unbilledEventIds: number[];
  /** 実績の無い予定（基準日まで）。清算済みで畳む。 */
  openSchedules: number;
  openScheduleAmount: number;
  /** 基準日より後の実績（従来どおり）。 */
  laterEvents: number;
  /** この条件の清算金（按分）。 */
  share: number;
  /** 調整の実績の額（share − unbilled）。0 なら入れない。 */
  adjustment: number;
}

export interface SettlePlan {
  mode: SettleMode;
  throughOn: string | null;
  amount: number | null;
  /** 清算金の支払の向き（当社から見て。out＝払う）。 */
  paymentDirection: "in" | "out" | null;
  currency: string | null;
  lines: SettleLine[];
  totals: { recorded: number; paid: number; unpaid: number; unbilled: number; openSchedules: number; adjustment: number };
  warnings: string[];
  refused: string | null;
}

/** 条件の向きから支払の向き（許諾＝out の条件は受け取る＝入金）。PaymentService と同じ。 */
export const paymentDirectionOf = (conditionDirection: "in" | "out"): "in" | "out" => (conditionDirection === "out" ? "in" : "out");

const yen = (n: number) => n.toLocaleString("ja-JP");

export function planSettlement(input: SettleInput): SettlePlan {
  const warnings: string[] = [];
  let refused: string | null = null;
  const refuse = (why: string) => { refused = refused ?? why; };
  const through = input.throughOn;
  const label = (c: SettleCondition) => `${c.conditionNo ?? `#${c.id}`} ${c.name}`.trim();

  if (!through) refuse(`${input.mode === "final" ? "清算日" : "基準日"}が入っていません。役割を直して日付を入れてください`);
  if (input.amount === null) refuse("清算金が入っていません。役割を直して清算金を入れてください（0 は「債権債務なし」）");
  if (input.amountBasis === "gross") refuse("中間清算・最終清算の清算金は税抜で入れてください（税は条件の税区分で計算します）");
  if (!input.conditions.length) refuse("清算する条件がありません。文書に条件を繋ぐか、当てる契約を選んでください");

  for (const c of input.conditions) {
    if (c.status !== "active") refuse(`${label(c)}：有効な条件ではありません（${c.status}）`);
    if (c.closed) refuse(`${label(c)}：もう閉じた条件です。清算するなら閉じたのを取り消してから`);
    if (through && c.settledThrough && c.settledThrough >= through) {
      refuse(`${label(c)}：もう ${c.settledThrough} まで清算済みです。基準日はそれより後にしてください`);
    }
  }
  const currencies = [...new Set(input.conditions.map((c) => c.currency))];
  const directions = [...new Set(input.conditions.map((c) => paymentDirectionOf(c.direction)))];
  const parties = [...new Set(input.conditions.map((c) => c.partyId))];
  const amount = input.amount ?? 0;
  if (amount > 0) {
    if (currencies.length > 1) refuse("通貨の違う条件が混ざっています。清算金の支払は 1 本なので、通貨ごとに覚書（役割）を分けてください");
    if (directions.length > 1) refuse("払う条件と受け取る条件が混ざっています。清算金の支払は 1 本なので、向きごとに分けるか、未払金の清算（相殺）を使ってください");
    if (parties.length > 1) refuse("相手先の違う条件が混ざっています。清算金の支払は 1 本なので、相手先ごとに分けてください");
  }
  const paymentDirection = directions.length === 1 ? directions[0] : null;
  const currency = currencies.length === 1 ? currencies[0] : null;
  if (input.currency && currency && input.currency !== currency) refuse(`清算金の通貨 ${input.currency} が条件の通貨 ${currency} と違います`);
  if (amount > 0 && input.direction && paymentDirection && input.direction !== paymentDirection) {
    refuse(`清算金の向き（${input.direction === "out" ? "当社が払う" : "当社が受け取る"}）が条件と逆です。役割の向きを直してください`);
  }

  const lines: SettleLine[] = input.conditions.map((c) => {
    const mine = input.events.filter((e) => e.conditionId === c.id);
    const before = through ? mine.filter((e) => e.occurredOn <= through) : [];
    const later = through ? mine.filter((e) => e.occurredOn > through) : [];
    const paid = before.filter((e) => e.paymentStatus === "paid");
    const unpaid = before.filter((e) => e.paymentStatus === "planned" || e.paymentStatus === "approved");
    const unbilled = before.filter((e) => e.paymentStatus === null);
    // 前の清算で畳んだ予定（線より前）は数え直さない。
    const sched = input.schedules.filter((s) => s.conditionId === c.id && !s.hasEvent && s.dueOn && through && s.dueOn <= through
      && !(c.settledThrough && s.dueOn <= c.settledThrough));
    const sum = (list: SettleEvent[]) => list.reduce((a, e) => a + e.amount, 0);
    return {
      conditionId: c.id, label: label(c),
      recorded: sum(before), paid: sum(paid), unpaid: sum(unpaid), unpaidCount: unpaid.length,
      unbilled: sum(unbilled), unbilledEventIds: unbilled.map((e) => e.id),
      openSchedules: sched.length, openScheduleAmount: sched.reduce((a, s) => a + s.plannedAmount, 0),
      laterEvents: later.length, share: 0, adjustment: 0
    };
  });

  // 清算金を「支払の無い実績」の比で按分（どの条件にも無ければ最初の条件に）。
  const weights = lines.map((l) => Math.max(l.unbilled, 0));
  const shares = lines.length ? splitToTotal(amount, weights) : [];
  lines.forEach((l, i) => { l.share = shares[i]; l.adjustment = l.share - l.unbilled; });

  const totals = {
    recorded: lines.reduce((a, l) => a + l.recorded, 0), paid: lines.reduce((a, l) => a + l.paid, 0),
    unpaid: lines.reduce((a, l) => a + l.unpaid, 0), unbilled: lines.reduce((a, l) => a + l.unbilled, 0),
    openSchedules: lines.reduce((a, l) => a + l.openSchedules, 0), adjustment: lines.reduce((a, l) => a + l.adjustment, 0)
  };

  const unpaidCount = lines.reduce((a, l) => a + l.unpaidCount, 0);
  if (unpaidCount) warnings.push(`基準日までの未払 ${unpaidCount} 件（計 ${yen(totals.unpaid)}）は清算金に含めず、別に払います（支払はそのまま）`);
  if (totals.openSchedules) warnings.push(`実績の無い予定 ${totals.openSchedules} 回（予定額 計 ${yen(lines.reduce((a, l) => a + l.openScheduleAmount, 0))}）は清算済みとして畳みます（支払文書処理で催促しません）`);
  if (totals.adjustment !== 0) {
    warnings.push(`清算金 ${yen(amount)} と支払の無い実績 ${yen(totals.unbilled)} の差 ${totals.adjustment > 0 ? "+" : ""}${yen(totals.adjustment)} を、${through ?? "基準日"}付けの調整の実績で入れます`);
  }
  if (input.amount === 0) {
    warnings.push(totals.unbilled ? `清算金 0（債権債務なし）：支払の無い実績 ${yen(totals.unbilled)} は支払を立てずに清算済みにします` : "清算金 0（債権債務なし）：支払は立てません");
  }
  const lateAdds = input.events.filter((e) => e.late && e.paymentStatus === null && through && e.occurredOn <= through);
  if (lateAdds.length) {
    warnings.push(`前の清算の後に足した実績（清算後の追加）${lateAdds.length} 件（計 ${yen(lateAdds.reduce((a, e) => a + e.amount, 0))}）も支払の無い実績に含めています。覚書の清算金に入っているか確かめてください`);
  }
  const later = lines.reduce((a, l) => a + l.laterEvents, 0);
  if (input.mode === "interim") {
    warnings.push("条件はそのまま（有効・期間・料率）。基準日より後は従来どおりです");
  } else {
    warnings.push("条件を完了扱いにします（閉じた条件は一覧・候補から畳まれます。取り消しは条件の画面から）");
    if (later) warnings.push(`清算日より後の実績 ${later} 件があります。閉じても残ります`);
    for (const c of input.conditions) {
      if (through && c.termEnd && c.termEnd > through) {
        warnings.push(`${label(c)}：終了日 ${c.termEnd} が清算日より後です。期間を終えるなら「終了」の役割で`);
      }
    }
  }
  return { mode: input.mode, throughOn: through, amount: input.amount, paymentDirection, currency, lines, totals, warnings, refused };
}
