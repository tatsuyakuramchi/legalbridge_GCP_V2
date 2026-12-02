import type { ConditionSettlement } from "../conditions/settlement.js";
import { hasDrift } from "./drift.js";
import type { SignState } from "../documents/sign-state.js";

/**
 * 工程表の1行（条件1本）。
 *
 * 条件・予定・発注書・実績・検収書・支払は別々の画面に散っている。1本ずつは
 * 追えても、取引先が20社を超える案件では「どの社のどれが止まっているか」を
 * 目で拾うしかなかった。1本を1行に畳んで、段ごとの状態を横に並べる。
 *
 * ここは読む側の組み立てだけを持つ（段の判定と絞り込み）。行に出す値は
 * grid-service.ts が引く。
 */

/** 工程の段。並び順がそのまま画面の列の順になる。 */
export type Stage = "condition" | "schedule" | "order" | "event" | "settlementDoc" | "payment";

export interface GridDocument {
  id: number;
  documentNo: string | null;
  /** 画面に出す段階（下書き／決定済み／送信済み／訂正版あり）。 */
  phase: string;
  /** CloudSign の状態（未送信／送信済／締結済／取下げ）。手で直せる。 */
  sign: SignState;
  /**
   * 決定したときに焼き付いた税抜額。下書きは持たない（決定時に条件から引く）。
   * 条件の金額とのずれを見るのはこの値（drift.ts）。
   */
  amountExTax: number | null;
  /** その文書に載っている条件の本数。2本以上は1本ぶんと比べられない。 */
  conditionCount: number;
  /** 取り込んだ文書（外で作って登録したもの。ひな形が無い）。 */
  imported?: boolean;
  /**
   * 同じ条件の系列に、その段の文書が何枚あるか。
   *
   * 追加発注のように何枚にも分かれていると、1枚の総額が条件の総額と合わなくて
   * 当たり前になる。金額はそのとき比べない（日付は足し算でないので比べる）。
   */
  siblingCount: number;
  /**
   * 焼き付いた日付。発注書は納品予定日と支払期日、検収書は実納品日と検収日。
   *
   * 回ごとに日付が違う発注書は「2026-10-31 〜 2026-11-30 (明細参照)」のような
   * まとめ書きが入る。素のまま持って、日付として読めるかは drift.ts が判じる
   * （ここで落とすと「まとめ書きだから比べない」と言えなくなる）。
   */
  deliveryOn: string | null;
  inspectionOn: string | null;
  paymentOn: string | null;
}

/**
 * 発注台帳での進み具合（docs/v3-outsourcing-orders.md §15 の 4）。仕様を固めながら進める発注は、
 * 工程表の行（条件）だけでは「仕様の確定 → 制作 → 校了・受領」が見えない。台帳の明細になっている条件には、
 * 台帳の番号・版・未定の事項・提出・受領を添える。受領（校了の通知・みなし受領）で実績が立つので、
 * 台帳の行は実績を手で足さず、台帳から入れる。
 */
export interface GridLedger {
  orderId: number;
  orderNo: string;
  /** drafting 未発行／active 進行中／closed 完了。 */
  state: string;
  /** 発行した版の番号（最新）。未発行なら null。 */
  revisionNo: number | null;
  /** この品目の未定の事項の数と、いちばん近い定める予定期日。 */
  open: number;
  nextDue: string | null;
  /** 延長を使った事項がある（2 回目は判断）。 */
  extended: number;
  /** 提出の数。 */
  submissions: number;
  /** 受領日（校了の通知・みなし受領）。まだなら null。 */
  receivedOn: string | null;
  deemed: boolean;
  /** 変更の求め（この品目か発注全体）で、まだ変更の書面を出していないもの。 */
  changeRequests: number;
}

export interface GridRow {
  conditionId: number;
  /** 発注台帳の明細なら、台帳での進み具合。 */
  ledger?: GridLedger | null;
  /**
   * 条件に控えた外部の発注番号（旧システム・紙で出した発注書）。発注書の文書が
   * 無くても、これがあれば発注は済んでいる（文書を取り込めば文書に変わる）。
   */
  orderRef?: string | null;
  conditionNo: string | null;
  name: string;
  kind: string;
  counterparty: { id: number; name: string } | null;
  /** 条件が紐づく契約（基本契約・単体契約・補助文書）。作業台で契約ごとに絞るのに使う。 */
  agreementId?: number | null;
  /** in＝当社が払う（発注・取得）、out＝当社が受け取る（許諾）。 */
  direction?: "in" | "out";
  /**
   * 条件が載っている契約の根。基本契約（master）か単体契約（standalone）。
   * 個別契約・補助文書・発注書の器に載っていれば、その親（基本契約）。無ければ null。
   */
  contract?: { id: number; agreementNo: string | null; title: string | null; kind: string; status: string } | null;
  /** 条件が単体契約（業務委託契約書に条件が直接付いたもの）に載っている。発注書の代わりになる。 */
  onStandalone?: boolean;
  /**
   * 個別契約：条件が基本契約の下の契約（個別利用許諾条件書・覚書）に載っていれば、その契約。
   * 条件書の文書がまだ無くても、個別契約そのものは「発注書・利用許諾条件書」の段に出す。
   */
  individual?: { id: number; agreementNo: string | null; title: string | null } | null;
  /** 利用許諾の条件書（個別利用許諾条件書・出版利用許諾条件書）。利用許諾の行の「発注書」の段。 */
  terms?: GridDocument | null;
  /**
   * 金額の材料。見出しの作り方（定額／単価／料率）は画面の
   * conditionAmountLabel と同じものを使うので、ここでは素の値を渡す。
   */
  pricingModel: string;
  currency: string;
  flatAmount: number | null;
  unitAmount: number | null;
  ratePpm: number | null;
  /** 条件の版（有効・適用待ちなど）。決着とは別の軸。 */
  status: string;
  settlement: ConditionSettlement;
  /** 作品。許諾条件を足すときの軸（作品 × 受注者）。 */
  workId: number | null;
  /** 利用区分。ボードゲームの許諾料の計算書は作品のページで作る（画面が入口を振り分ける）。 */
  usageType?: string | null;
  /** 作品の題名。作品別の一覧の束の見出し。 */
  workTitle?: string | null;
  /** 発注数量と単位（単価 × 数量の条件）。 */
  quantity?: number | null;
  unitLabel?: string | null;
  /** 成果物の帰属先。orderer=発注者 / contractor=受注者。 */
  deliverableOwnership: "orderer" | "contractor" | null;
  /**
   * 同じ作品 × 同じ受注者に付いている利用許諾条件の本数（A-048）。
   * 受注者帰属なのに 0 なら、発注書の利用許諾条件が「別途定める」になる。
   */
  licenseCount: number;
  /**
   * 予定の回と、日付。
   *
   * 発注書の納品予定日・支払期日はここから出る（orderLinesFrom）。回ごとに
   * 違えば発注書はまとめ書きになるので、そのときは比べない。
   */
  schedules: {
    total: number; done: number;
    dueOn: string | null; payOn: string | null;
    dueVaries: boolean; payVaries: boolean;
  };
  order: GridDocument | null;
  /**
   * 回ごとの 実績 → 検収書・計算書 → 支払（複数回の条件）。
   *
   * 行の settlementDoc・payment は「直近の1枚」しか持たない。回が分かれていると
   * 第1回の支払は払った、第2回はまだ、が1行に畳まれて見えなくなる。ここで回ごとに持つ。
   * 予定の回で実績がまだのものは eventId が null。
   */
  rounds?: GridRound[];
  /**
   * latestId は「まとめて直す」の下敷き。直すのは直近の1件だけ。
   * latestOn は納品日、latestInspectedOn は検収日（無ければ納品日）。
   * 検収書の実納品日・検収日はこの2つから出る。
   */
  events: {
    count: number; latestOn: string | null; latestId: number | null;
    latestInspectedOn: string | null;
    /** 実績の数量・金額の合計（系列ぜんぶ、無効を除く）。 */
    quantity?: number | null;
    amount?: number;
  };
  settlementDoc: GridDocument | null;
  payment: {
    id: number; paymentNo: string | null; status: string;
    /** まとめて直す欄の初期値。 */
    dueOn: string | null; note: string | null;
    /** 束の見出しの合計に使う。 */
    amount: number | null; paidOn: string | null;
  } | null;
}

export interface GridRound {
  /** 予定の回（無ければ null）。 */
  scheduleId: number | null;
  seq: number | null;
  label: string | null;
  plannedAmount: number | null;
  dueOn: string | null;
  /** 実績（まだなら null）。 */
  eventId: number | null;
  occurredOn: string | null;
  inspectedOn: string | null;
  quantity: number | null;
  amount: number | null;
  /** その実績を載せた検収書・計算書。 */
  doc: { id: number; documentNo: string | null; status: string; phase: string } | null;
  /** その実績に割り当てた支払（取り消したものは除く）。 */
  payment: GridPayment | null;
}

export interface GridPayment {
  id: number; paymentNo: string | null; status: string; amount: number;
  dueOn: string | null; paidOn: string | null; note: string | null;
}

/** 束の見出しに出す取引先。契約の有無をここで引く（契約なしは赤で出す）。 */
export interface GridParty {
  id: number;
  name: string;
  partyCode: string | null;
  /** 締結済みで解除されていない基本契約か単体契約。無ければ null。domain は service／license／空（移行分）。 */
  agreement: { id: number; agreementNo: string | null; kind: string; domain: string | null } | null;
  /**
   * 契約の状態。
   *   agreement … 登録された契約がある
   *   spot      … 契約は無いが、発注書を「基本契約なし（約款）」で出している。正常
   *   claimed   … 発注書は基本契約ありと言っているのに、契約が登録されていない。要登録
   *   none      … 契約も発注書も無い。要登録（または発注書を出す）
   */
  contract: "agreement" | "spot" | "claimed" | "none";
  /** 決定済みの発注書の枚数。 */
  orders: number;
}

/**
 * まだ手が付いていない段。段で絞るときの判定に使う。
 *
 * 「まだ」の意味は段で違う。発注書は下書きでも「ある」（作り直すのは訂正版の
 * 話で、この画面の仕事ではない）。支払は取り消したものを持っていても「無い」。
 */
export function isPending(row: GridRow, stage: Stage): boolean {
  switch (stage) {
    case "condition": return false;
    case "schedule": return row.schedules.total === 0 || row.schedules.done < row.schedules.total;
    // 単体契約に直接載った条件は、その契約が発注書の役目をする。
    case "order": return row.order === null && !row.orderRef && !row.onStandalone;
    case "event": return row.events.count === 0;
    case "settlementDoc": return row.settlementDoc === null;
    case "payment": return row.payment === null;
  }
}

export type GridFilter =
  | "all" | "order" | "openItems" | "event" | "settlementDoc" | "payment" | "settled" | "drift";

export const GRID_FILTER_LABEL: Record<GridFilter, string> = {
  all: "すべて",
  order: "発注書がまだ",
  openItems: "仕様が未定",
  event: "実績がまだ",
  settlementDoc: "検収書がまだ",
  payment: "支払がまだ",
  settled: "払い切り",
  drift: "金額・日付が食い違い"
};

/** 段で絞る。払い切り（完了扱いを含む）だけは「済んだもの」を集める。 */
export function applyFilter(rows: GridRow[], filter: GridFilter): GridRow[] {
  if (filter === "all") return rows;
  if (filter === "settled") return rows.filter((r) => r.settlement.done);
  // 食い違いは段の進み具合と別の軸。払い切った条件でも、焼き付いた額と
  // 今の条件が違えば出す（むしろ払ったあとに気づくほうが困る）。
  if (filter === "drift") return rows.filter(hasDrift);
  // 発注台帳で未定の事項が残る品目（仕様の確定を待っている）。
  if (filter === "openItems") return rows.filter((r) => !r.settlement.done && (r.ledger?.open ?? 0) > 0);
  // 払い切った条件は、どの段が空でも「まだ」には数えない（もう作らない）。
  return rows.filter((r) => !r.settlement.done && isPending(r, filter));
}

/** 絞り込みの札に出す件数。押す前にどこに何件あるかを見せる。 */
export function filterCounts(rows: GridRow[]): Record<GridFilter, number> {
  return {
    all: rows.length,
    order: applyFilter(rows, "order").length,
    openItems: applyFilter(rows, "openItems").length,
    event: applyFilter(rows, "event").length,
    settlementDoc: applyFilter(rows, "settlementDoc").length,
    payment: applyFilter(rows, "payment").length,
    settled: applyFilter(rows, "settled").length,
    drift: applyFilter(rows, "drift").length
  };
}

export interface WorkGroup {
  id: number | null;
  title: string;
  rows: GridRow[];
  /** 見出しに出す数。止まっている＝実績・検収書・支払のどこかが空、未払い＝支払が立っていて払っていない。 */
  tally: { conditions: number; stuck: number; unpaid: number; amount: number };
}

/** 未払いの支払（回ごと。回の情報が無ければ行の支払）。重ねない。 */
export function unpaidPayments(row: GridRow): GridPayment[] {
  const fromRounds = (row.rounds ?? []).flatMap((r) => (r.payment ? [r.payment] : []));
  const list: GridPayment[] = fromRounds.length ? fromRounds : row.payment ? [{ ...row.payment, amount: row.payment.amount ?? 0 }] : [];
  const seen = new Set<number>();
  return list.filter((p) => {
    if (p.status === "paid" || p.status === "canceled" || seen.has(p.id)) return false;
    seen.add(p.id); return true;
  });
}

/** 止まっているか（払い切りは除く）。発注書・実績・検収書・支払のどこかがまだ。 */
export function isStuck(row: GridRow): boolean {
  if (row.settlement.done) return false;
  return isPending(row, "order") || isPending(row, "event") || isPending(row, "settlementDoc") || isPending(row, "payment")
    || (row.rounds ?? []).some((r) => r.eventId !== null && (!r.doc || !r.payment));
}

/** 作品でまとめる。作品なしは最後。並びは元のまま。 */
export function groupByWork(rows: GridRow[]): WorkGroup[] {
  const groups = new Map<string, WorkGroup>();
  for (const row of rows) {
    const key = String(row.workId ?? "none");
    const got = groups.get(key) ?? {
      id: row.workId, title: row.workTitle ?? (row.workId ? `作品 #${row.workId}` : "（作品なし）"), rows: [],
      tally: { conditions: 0, stuck: 0, unpaid: 0, amount: 0 }
    };
    got.rows.push(row);
    got.tally.conditions += 1;
    if (isStuck(row)) got.tally.stuck += 1;
    if (unpaidPayments(row).length) got.tally.unpaid += 1;
    if (row.pricingModel === "unit_rate" && row.unitAmount !== null && row.quantity != null) got.tally.amount += Math.round(row.unitAmount * row.quantity);
    else if (row.flatAmount !== null) got.tally.amount += row.flatAmount;
    groups.set(key, got);
  }
  const out = [...groups.values()];
  return [...out.filter((g) => g.id !== null), ...out.filter((g) => g.id === null)];
}

export interface PartyGroup {
  id: number | null;
  name: string;
  rows: GridRow[];
  /** 社ごとの小計。見出しだけで「この社はどこまで」が読めるように。 */
  tally: { conditions: number; orders: number; settlementDocs: number; payments: number };
}

/**
 * 取引先でまとめる。並びは元のまま（先に来た社が先）なので、
 * 並び替えを変えても塊の順が予想できる。
 */
export function groupByParty(rows: GridRow[]): PartyGroup[] {
  const groups = new Map<string, PartyGroup>();
  for (const row of rows) {
    const id = row.counterparty?.id ?? null;
    const key = String(id ?? "none");
    const got = groups.get(key) ?? {
      id, name: row.counterparty?.name ?? "（相手先なし）", rows: [],
      tally: { conditions: 0, orders: 0, settlementDocs: 0, payments: 0 }
    };
    got.rows.push(row);
    got.tally.conditions += 1;
    if (row.order) got.tally.orders += 1;
    if (row.settlementDoc) got.tally.settlementDocs += 1;
    if (row.payment) got.tally.payments += 1;
    groups.set(key, got);
  }
  return [...groups.values()];
}
