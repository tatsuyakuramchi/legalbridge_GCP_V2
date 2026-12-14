/**
 * 未払金の清算の組み立て（第3段階 3a）。docs/document-roles.md
 *
 * 覚書で「溜まった未払をこう払う」と決めたものを、支払の作り直しに落とす。ここは純粋な計算で、
 * 書くのは role-apply.ts（PaymentService の cancel・createWithAllocations・markPaid・amend）。
 *
 *   払う     … 支払はそのまま（期日だけ揃える）。実績だけの行は支払を立てる
 *   減額     … 元の支払を取り消し、払う額で立て直す。税・源泉・割当は元の比で按分
 *   免除     … 元の支払を取り消す（実績は取り消さない。払うと決めた額だけが変わる）
 *   まとめる … 相手先・通貨・向きごとに 1 本に
 *   相殺     … 相手先・通貨ごとに、受取と支払の小さいほうを相殺する。
 *              割当に負の額を入れると条件ごとの支払済み額（conditions/settlement.ts）が狂うので、
 *              両方とも総額で残す：小さい側は全額を「相殺で決済」（清算日で支払済み）、
 *              大きい側は 相殺ぶん（支払済み）と 差額（振り込む・未払）の 2 本に分ける。
 *
 * 合計（振り込む・受け取る差額）が覚書の金額と合わなければ、確定させない。
 */

import { splitToTotal } from "../payments/service.js";

export type Direction = "in" | "out";
export type ArrearsAction = "pay" | "reduce" | "waive";

export interface Allocation { conditionId: number; eventId: number | null; amount: number }

/** 未払 1 件（立っている未払の支払か、支払の無い実績）。額は「全額払うなら」の値。 */
export interface ArrearsItem {
  key: string;
  kind: "payment" | "event";
  paymentId: number | null;
  paymentNo: string | null;
  eventId: number | null;
  label: string;
  partyId: number;
  partyName: string;
  direction: Direction;
  currency: string;
  net: number;
  tax: number;
  withholding: number;
  basis: string | null;
  dueOn: string | null;
  allocations: Allocation[];
  /** 減額・免除・まとめ・相殺ができない理由（「払う」だけ選べる）。 */
  locked?: string | null;
  /** 選べない理由（実績から支払を立てられないなど）。免除しか選べない。 */
  problem?: string | null;
}

export interface ArrearsChoice { paymentId?: number | null; eventId?: number | null; action: ArrearsAction; amount?: number | null }

export interface ArrearsOptions {
  merge: boolean;
  offset: boolean;
  /** 清算金の期日。空なら元の期日（まとめるなら最も遅い期日）。 */
  dueOn: string | null;
  /** 清算日（役割の日付）。相殺で決済した支払の支払日。 */
  settleOn: string;
  /** 覚書の金額（当社から見て、払う＝正、受け取る＝負）。空なら照合しない。 */
  expected: { signed: number; basis: "net" | "gross" } | null;
  /** 文書番号と件名（支払の備考・取消の理由）。 */
  source: string;
}

export interface PaymentDraft {
  direction: Direction;
  partyId: number;
  partyName: string;
  currency: string;
  net: number;
  tax: number;
  withholding: number;
  basis: string | null;
  dueOn: string | null;
  allocations: Allocation[];
  note: string;
  /** 相殺で決済した支払（清算日で支払済みにする）。null は振り込む・受け取る支払。 */
  paidOn: string | null;
  /** 何から作ったか（画面）。 */
  from: string[];
}

export interface ArrearsRow {
  key: string; kind: "payment" | "event"; label: string; paymentNo: string | null;
  partyName: string; direction: Direction; currency: string;
  net: number; tax: number; withholding: number; dueOn: string | null;
  action: ArrearsAction; payNet: number;
  locked: string | null; problem: string | null;
}

export interface ArrearsPlan {
  rows: ArrearsRow[];
  /** 取り消す支払。 */
  cancel: Array<{ paymentId: number; paymentNo: string | null; why: string }>;
  /** そのまま残す支払（期日を揃えるなら amendDue）。 */
  keep: Array<{ paymentId: number; paymentNo: string | null; direction: Direction; net: number; tax: number; withholding: number;
                dueOn: string | null; amendDue: string | null; partyName: string; currency: string }>;
  /** 立てる支払。 */
  create: PaymentDraft[];
  /** 振り込む・受け取る差額（当社から見て、払う＝正）。通貨ごと。 */
  totals: Array<{ currency: string; net: number; gross: number }>;
  warnings: string[];
  refused: string | null;
}

const sign = (d: Direction) => (d === "out" ? 1 : -1);
const choiceKey = (c: ArrearsChoice) => (c.paymentId ? `p:${c.paymentId}` : `e:${c.eventId}`);

/** 額を払う額に縮める。税・源泉は比で、割当は合計が払う額になるように按分する。 */
export function scaleItem(it: Pick<ArrearsItem, "net" | "tax" | "withholding" | "allocations">, pay: number)
  : { net: number; tax: number; withholding: number; allocations: Allocation[] } {
  if (pay === it.net) return { net: it.net, tax: it.tax, withholding: it.withholding, allocations: it.allocations.map((a) => ({ ...a })) };
  const f = it.net > 0 ? pay / it.net : 0;
  const parts = splitToTotal(pay, it.allocations.map((a) => a.amount));
  return {
    net: pay, tax: Math.round(it.tax * f), withholding: Math.round(it.withholding * f),
    allocations: it.allocations.map((a, i) => ({ ...a, amount: parts[i] })).filter((a) => a.amount !== 0)
  };
}

/** 同じ条件・実績への割当を 1 本に。 */
function mergeAllocations(list: Allocation[]): Allocation[] {
  const m = new Map<string, Allocation>();
  for (const a of list) {
    const k = `${a.conditionId}:${a.eventId ?? ""}`;
    const cur = m.get(k);
    if (cur) cur.amount += a.amount; else m.set(k, { ...a });
  }
  return [...m.values()].filter((a) => a.amount !== 0);
}

const latest = (list: Array<string | null>): string | null =>
  list.filter((d): d is string => Boolean(d)).sort().pop() ?? null;

function combine(drafts: PaymentDraft[], dueOn: string | null, note: string): PaymentDraft {
  const head = drafts[0];
  return {
    direction: head.direction, partyId: head.partyId, partyName: head.partyName, currency: head.currency,
    net: drafts.reduce((a, d) => a + d.net, 0), tax: drafts.reduce((a, d) => a + d.tax, 0),
    withholding: drafts.reduce((a, d) => a + d.withholding, 0),
    basis: latest(drafts.map((d) => d.basis)), dueOn: dueOn ?? latest(drafts.map((d) => d.dueOn)),
    allocations: mergeAllocations(drafts.flatMap((d) => d.allocations)), note, paidOn: null,
    from: drafts.flatMap((d) => d.from)
  };
}

/** 支払 1 本を、相殺ぶん（off）と残り（振り込む）に分ける。 */
export function splitDraft(d: PaymentDraft, off: number): { offset: PaymentDraft; rest: PaymentDraft | null } {
  const offAlloc = splitToTotal(off, d.allocations.map((a) => a.amount));
  const offTax = Math.round(d.tax * off / d.net);
  const offWh = Math.round(d.withholding * off / d.net);
  const offset: PaymentDraft = { ...d, net: off, tax: offTax, withholding: offWh,
    allocations: d.allocations.map((a, i) => ({ ...a, amount: offAlloc[i] })).filter((a) => a.amount !== 0) };
  if (off === d.net) return { offset, rest: null };
  const rest: PaymentDraft = { ...d, net: d.net - off, tax: d.tax - offTax, withholding: d.withholding - offWh,
    allocations: d.allocations.map((a, i) => ({ ...a, amount: a.amount - offAlloc[i] })).filter((a) => a.amount !== 0) };
  return { offset, rest };
}

export function planArrears(items: ArrearsItem[], choices: ArrearsChoice[], o: ArrearsOptions): ArrearsPlan {
  const plan: ArrearsPlan = { rows: [], cancel: [], keep: [], create: [], totals: [], warnings: [], refused: null };
  const refuse = (why: string) => { plan.refused = plan.refused ?? why; };
  const chosen = new Map(choices.map((c) => [choiceKey(c), c]));
  for (const k of chosen.keys()) {
    if (!items.some((i) => i.key === k)) refuse(`選んだ未払（${k.startsWith("p:") ? "支払" : "実績"} #${k.slice(2)}）は、いまの未払にありません。下見し直してください`);
  }
  if (!items.length) refuse("清算する未払がありません（対象の条件に、未払の支払も支払の無い実績もありません）");

  const pool: PaymentDraft[] = [];
  const reshape = o.merge || o.offset;
  for (const it of items) {
    const c = chosen.get(it.key);
    const action: ArrearsAction = c?.action ?? (it.problem ? "waive" : "pay");
    let payNet = action === "pay" ? it.net : action === "waive" ? 0 : Math.trunc(c?.amount ?? it.net);
    if (action === "reduce" && (payNet < 0 || payNet > it.net)) {
      refuse(`${it.label}：減額後の額は 0〜${it.net} の間にしてください`);
      payNet = Math.min(Math.max(payNet, 0), it.net);
    }
    if (it.problem && action !== "waive") refuse(`${it.label}：${it.problem}`);
    if (it.locked && (action !== "pay" || reshape)) {
      refuse(`${it.label}：${it.locked}。「払う」のまま、まとめる・相殺も外してください`);
    }
    plan.rows.push({ key: it.key, kind: it.kind, label: it.label, paymentNo: it.paymentNo, partyName: it.partyName,
      direction: it.direction, currency: it.currency, net: it.net, tax: it.tax, withholding: it.withholding, dueOn: it.dueOn,
      action, payNet, locked: it.locked ?? null, problem: it.problem ?? null });

    const what = action === "reduce" ? "減額" : action === "waive" ? "免除" : o.offset ? "相殺" : "まとめ";
    if (it.kind === "payment" && it.paymentId) {
      if (action === "pay" && !reshape) {
        const amendDue = o.dueOn && o.dueOn !== it.dueOn ? o.dueOn : null;
        plan.keep.push({ paymentId: it.paymentId, paymentNo: it.paymentNo, direction: it.direction, net: it.net, tax: it.tax,
          withholding: it.withholding, dueOn: amendDue ?? it.dueOn, amendDue, partyName: it.partyName, currency: it.currency });
        continue;
      }
      plan.cancel.push({ paymentId: it.paymentId, paymentNo: it.paymentNo, why: `${o.source}による清算（${what}）` });
    }
    if (payNet <= 0) continue;
    const s = scaleItem(it, payNet);
    pool.push({ direction: it.direction, partyId: it.partyId, partyName: it.partyName, currency: it.currency,
      ...s, basis: it.basis, dueOn: o.dueOn ?? it.dueOn,
      note: `${o.source}による清算${action === "reduce" ? `（減額 ${it.net} → ${payNet}）` : ""}`,
      paidOn: null, from: [it.paymentNo ?? it.label] });
  }

  // まとめる・相殺：相手先・通貨（・向き）ごと
  const groupKey = (d: PaymentDraft, withDir: boolean) => `${d.partyId}|${d.currency}${withDir ? `|${d.direction}` : ""}`;
  if (o.offset) {
    const groups = new Map<string, PaymentDraft[]>();
    for (const d of pool) groups.set(groupKey(d, false), [...(groups.get(groupKey(d, false)) ?? []), d]);
    for (const list of groups.values()) {
      const outs = list.filter((d) => d.direction === "out");
      const ins = list.filter((d) => d.direction === "in");
      const out = outs.length ? combine(outs, o.dueOn, `${o.source}による清算`) : null;
      const inn = ins.length ? combine(ins, o.dueOn, `${o.source}による清算`) : null;
      if (!out || !inn) {
        plan.warnings.push(`${list[0].partyName}：受取と支払の片方しか無いので相殺はしません（まとめて 1 本にします）`);
        plan.create.push(...[out, inn].filter((d): d is PaymentDraft => d !== null));
        continue;
      }
      const off = Math.min(out.net, inn.net);
      const [big, small] = out.net >= inn.net ? [out, inn] : [inn, out];
      const note = `${o.source}による相殺（受取 ${inn.net} と支払 ${out.net} を ${off} で相殺）`;
      const parts = splitDraft(big, off);
      plan.create.push({ ...small, note, paidOn: o.settleOn });
      plan.create.push({ ...parts.offset, note, paidOn: o.settleOn });
      if (parts.rest) plan.create.push({ ...parts.rest, note: `${note}の差額` });
      if (small.withholding > 0 || parts.offset.withholding > 0) {
        plan.warnings.push(`${list[0].partyName}：相殺で決済した当社の支払にも源泉 ${small.direction === "out" ? small.withholding : parts.offset.withholding} が入っています。納付は経理で確認してください`);
      }
    }
  } else if (o.merge) {
    const groups = new Map<string, PaymentDraft[]>();
    for (const d of pool) groups.set(groupKey(d, true), [...(groups.get(groupKey(d, true)) ?? []), d]);
    for (const list of groups.values()) plan.create.push(combine(list, o.dueOn, `${o.source}による清算（${list.length} 件をまとめる）`));
  } else {
    plan.create.push(...pool);
  }

  // 振り込む・受け取る差額（相殺で決済したものは数えない）
  const totals = new Map<string, { net: number; gross: number }>();
  const add = (currency: string, d: Direction, net: number, tax: number) => {
    const t = totals.get(currency) ?? { net: 0, gross: 0 };
    t.net += sign(d) * net; t.gross += sign(d) * (net + tax);
    totals.set(currency, t);
  };
  for (const k of plan.keep) add(k.currency, k.direction, k.net, k.tax);
  for (const c of plan.create) if (!c.paidOn) add(c.currency, c.direction, c.net, c.tax);
  plan.totals = [...totals.entries()].map(([currency, t]) => ({ currency, ...t }));

  if (o.offset && o.settleOn > todayTokyo()) refuse(`相殺は清算日（${o.settleOn}）以降に反映してください（相殺した支払を清算日で支払済みにするため）`);
  if (o.expected) {
    if (plan.totals.length > 1) refuse("通貨が混ざっているので覚書の金額と照合できません。条件を通貨ごとに分けてください");
    const got = plan.totals[0]?.[o.expected.basis] ?? 0;
    if (got !== o.expected.signed) {
      const say = (n: number) => (n === 0 ? "差額なし" : n > 0 ? `当社が払う ${n.toLocaleString("ja-JP")}` : `当社が受け取る ${(-n).toLocaleString("ja-JP")}`);
      refuse(`清算の合計が覚書の金額と合いません（${o.expected.basis === "gross" ? "税込" : "税抜"}。台帳：${say(got)}／覚書：${say(o.expected.signed)}）。未払の扱いを直すか、役割の清算金を直してください`);
    }
  } else {
    plan.warnings.push("役割に清算金が入っていないので、覚書の金額とは照合していません");
  }
  const waived = plan.rows.filter((r) => r.action === "waive");
  if (waived.some((r) => r.kind === "event")) {
    plan.warnings.push("免除した実績は、支払の無いまま残ります（実績は取り消しません）。条件を閉じるなら最終清算で");
  }
  return plan;
}

export function todayTokyo(now = new Date()): string {
  return new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
}
