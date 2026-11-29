import type { Queryable } from "../core/db.js";
import { int, str } from "../core/db.js";
import { DomainError } from "../core/errors.js";

/**
 * 共著の取り分（A-068。docs/royalty-shares.md）。
 *
 * 作品に対する許諾料率は条件明細 1 本（全体率）が持つ。当社から複数の権利者へ
 * 直接払う作品だけ、条件に「誰に何 %」の取り分明細が付く。計算は条件 1 本で
 * 全体額を出し、ここで受取人ごとの額に割る。
 */

export const SHARE_TOTAL_PPM = 1_000_000;

export interface ConditionShareRow {
  partyId: number;
  partyName: string;
  partyKind: string | null;
  sharePpm: number;
  sortOrder: number;
  note: string | null;
  /**
   * 許諾者経由で払う（221）。当社からこの人に計算書・支払を出さず、条件の相手先（許諾者）の分に乗せる。
   * 当社から各人に払う条件（direct）でだけ意味を持つ。
   */
  viaCounterparty: boolean;
}

/** 当社が払う先ごとの取り分。許諾者経由の行は相手先の分に足し、内訳を via に持つ。 */
export interface PayeeShareRow {
  partyId: number;
  partyName: string;
  partyKind: string | null;
  /** 当社が払う割合（自分の分 ＋ 許諾者経由で預かる分）。 */
  sharePpm: number;
  /** 預かって分配する分（許諾者のときだけ）。 */
  via: Array<{ partyId: number; partyName: string; sharePpm: number }>;
}

/**
 * 当社が払う先の取り分（純粋関数）。許諾者経由（viaCounterparty）の行は相手先の行に足す。
 * 相手先が取り分に入っていなければ、許諾者経由の分だけで相手先の行を作る（最初の経由の行の位置に置く）。
 * 相手先が分からなければ、経由の印は無いものとして扱う（その人に直接払う）。
 */
export function payeeShares(
  shares: ConditionShareRow[], counterparty: { id: number; name: string; kind?: string | null } | null
): PayeeShareRow[] {
  const cpId = counterparty ? Number(counterparty.id) : null;
  const out: PayeeShareRow[] = [];
  let cp: PayeeShareRow | null = null;
  const cpRow = (): PayeeShareRow => {
    if (cp) return cp;
    const own = shares.find((s) => s.partyId === cpId);
    cp = { partyId: cpId!, partyName: own?.partyName ?? counterparty!.name, partyKind: own?.partyKind ?? counterparty!.kind ?? null,
           sharePpm: 0, via: [] };
    out.push(cp);
    return cp;
  };
  for (const s of shares) {
    if (cpId && s.partyId === cpId) { cpRow().sharePpm += s.sharePpm; continue; }
    if (cpId && s.viaCounterparty) {
      const row = cpRow();
      row.sharePpm += s.sharePpm;
      row.via.push({ partyId: s.partyId, partyName: s.partyName, sharePpm: s.sharePpm });
      continue;
    }
    out.push({ partyId: s.partyId, partyName: s.partyName, partyKind: s.partyKind, sharePpm: s.sharePpm, via: [] });
  }
  return out;
}

/** 「合同会社ハーベストバレー 6.25%」。許諾者経由で預かる分の言い方。 */
export const viaText = (via: PayeeShareRow["via"]): string =>
  via.map((v) => `${v.partyName} ${Number((v.sharePpm / 10000).toFixed(4))}%`).join("・");

/** condition_shares に via_counterparty の列があるか（221 を当てる前の DB でも落ちないように）。 */
const viaColumnCache = new WeakMap<object, Promise<boolean>>();
export async function hasViaColumn(client: Queryable): Promise<boolean> {
  const key = client as unknown as object;
  let found = viaColumnCache.get(key);
  if (!found) {
    found = client.query(
      `SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'v3' AND table_name = 'condition_shares' AND column_name = 'via_counterparty'`)
      .then((r) => r.rows.length > 0).catch(() => false);
    viaColumnCache.set(key, found);
  }
  return found;
}

/**
 * 全体額を取り分で割る。
 *
 * 決まり（事業部と合意）：
 *   1. 受取人ごとに 全体額 × 取り分 を四捨五入する。
 *   2. 四捨五入の合計が全体額を超えたら、繰り上げ幅（四捨五入で増えた端数）が
 *      大きい行から順に 1 円ずつ引いて全体額に収める。同点なら後ろの行から引く。
 *   3. 合計が全体額を下回るぶんはそのまま（全体率を超えないことだけを守る）。
 *
 * 例：9,045 を 50/50 → 4,522.5 と 4,522.5 → 四捨五入で 4,523 × 2 = 9,046 は
 * 超過なので、後ろの行を 4,522 にして 4,523 + 4,522 = 9,045。
 */
export function allocateShares(total: number, sharesPpm: number[]): number[] {
  if (!sharesPpm.length) return [];
  const whole = Math.round(Number(total) || 0);
  const exact = sharesPpm.map((ppm) => (whole * (Number(ppm) || 0)) / SHARE_TOTAL_PPM);
  const out = exact.map((v) => Math.round(v));
  let over = out.reduce((a, b) => a + b, 0) - whole;
  if (over <= 0) return out;
  // 繰り上げ幅の大きい順。同点なら後ろ（index の大きい方）を先に引く。
  const order = out.map((v, i) => ({ i, up: v - exact[i] }))
    .sort((a, b) => (b.up - a.up) || (b.i - a.i))
    .map((x) => x.i);
  for (const i of order) {
    if (over <= 0) break;
    if (out[i] > 0) { out[i] -= 1; over -= 1; }
  }
  return out;
}

/** 条件の取り分明細。無ければ空（＝条件の相手先 1 者に 100%）。 */
export async function loadShares(client: Queryable, conditionId: number): Promise<ConditionShareRow[]> {
  // 取り分は改訂の系列で 1 組。どの版から引いても、いちばん新しい版に付いた組を返す。
  const r = await client.query(
    `WITH series AS (
       SELECT x.id FROM conditions x
        WHERE COALESCE(x.series_id, x.id) = (SELECT COALESCE(y.series_id, y.id) FROM conditions y WHERE y.id = $1)
     ), latest AS (
       SELECT max(s.condition_id) AS condition_id FROM condition_shares s WHERE s.condition_id IN (SELECT id FROM series)
     )
     SELECT s.party_id, p.name AS party_name, p.kind AS party_kind, s.share_ppm, s.sort_order, s.note,
            -- 許諾者経由（221）。列が無い DB でも落ちないよう、行ごと JSON で読む。
            COALESCE((to_jsonb(s) ->> 'via_counterparty')::boolean, false) AS via_counterparty
       FROM condition_shares s
       JOIN parties p ON p.id = s.party_id
      WHERE s.condition_id = (SELECT condition_id FROM latest)
      ORDER BY s.sort_order, s.id`, [conditionId]);
  return (r.rows as Array<Record<string, any>>).map((row) => ({
    partyId: Number(row.party_id),
    partyName: String(row.party_name ?? ""),
    partyKind: str(row.party_kind),
    sharePpm: Number(row.share_ppm),
    sortOrder: int(row.sort_order) ?? 0,
    note: str(row.note),
    viaCounterparty: row.via_counterparty === true
  }));
}

/**
 * 分配を誰がするか（A-070）。representative なら取り分は記録だけで、計算書は相手先 1 枚。
 * 列が無い（当てていない）データベースでも落ちないよう、行ごと JSON で読む。
 */
export async function loadDistribution(client: Queryable, conditionId: number): Promise<"direct" | "representative"> {
  const r = await client.query(
    "SELECT to_jsonb(c) ->> 'distribution' AS distribution FROM conditions c WHERE c.id = $1", [conditionId]);
  const v = (r.rows[0] as { distribution?: string | null } | undefined)?.distribution;
  return v === "representative" ? "representative" : "direct";
}

/** 取り分のある条件で受取人を選んでいるか確かめ、その行を返す。 */
export function pickShare<T extends { partyId: number; partyName: string; sharePpm: number }>(
  shares: T[], payeePartyId: number | null | undefined, viaOf: Array<{ partyId: number; partyName: string }> = []
): T | null {
  if (!shares.length) {
    if (payeePartyId) {
      throw new DomainError("VALIDATION", "この条件には取り分がありません。受取人は条件の相手先です");
    }
    return null;
  }
  if (!payeePartyId) {
    throw new DomainError("VALIDATION",
      `取り分のある条件です。受取人を選んでください（${shares.map((s) => `${s.partyName} ${s.sharePpm / 10000}%`).join("・")}）`);
  }
  const found = shares.find((s) => s.partyId === Number(payeePartyId));
  const via = viaOf.find((v) => v.partyId === Number(payeePartyId));
  if (!found && via) {
    throw new DomainError("VALIDATION",
      `${via.partyName} の分は許諾者経由で払います（許諾者の計算書に入ります）。受取人には許諾者を選んでください`);
  }
  if (!found) {
    throw new DomainError("VALIDATION", "選んだ受取人はこの条件の取り分にありません");
  }
  return found;
}

/** 取り分の入力の検証。合計 100%、同じ権利者は 1 回、2 者以上（1 者なら取り分は要らない）。 */
export function validateShareInput(
  rows: Array<{ partyId: number; sharePpm: number; viaCounterparty?: boolean }>,
  /**
   * 条件の相手先。分かっていれば、相手先以外の 1 者だけ（100%）を認める：相手先の取り分は無く、全額がその人に
   * 渡る（例：許諾者 1% を編集者に。許諾者から分配なら許諾者が全額を払う、当社から直接なら当社がその人に払う）。
   */
  counterpartyId?: number | null
): void {
  if (!rows.length) return;
  if (rows.length < 2 && !(counterpartyId && Number(rows[0]!.partyId) !== Number(counterpartyId))) {
    throw new DomainError("VALIDATION", "取り分は 2 者以上で入れてください（1 者なら条件の相手先だけで足ります）");
  }
  const seen = new Set<number>();
  let sum = 0;
  for (const row of rows) {
    const id = Number(row.partyId);
    if (!(id > 0)) throw new DomainError("VALIDATION", "権利者を選んでください");
    if (seen.has(id)) throw new DomainError("VALIDATION", "同じ権利者が 2 回入っています");
    seen.add(id);
    const ppm = Number(row.sharePpm);
    if (!Number.isInteger(ppm) || ppm <= 0 || ppm > SHARE_TOTAL_PPM) {
      throw new DomainError("VALIDATION", "取り分は 0% より大きく 100% 以下で入れてください");
    }
    sum += ppm;
    if (row.viaCounterparty && counterpartyId && id === Number(counterpartyId)) {
      throw new DomainError("VALIDATION", "許諾者その人の取り分には「許諾者経由」を付けられません");
    }
  }
  if (sum !== SHARE_TOTAL_PPM) {
    throw new DomainError("VALIDATION", `取り分の合計を 100% にしてください（いまは ${sum / 10000}%）`);
  }
}
