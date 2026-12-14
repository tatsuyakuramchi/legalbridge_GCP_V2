import type { Queryable } from "../core/db.js";
import { settlementsOf, tokyoToday, type MatterSettlement } from "./settlement-service.js";
import { emptyMoney, moneyOf, type MoneyWatch } from "./money-watch.js";

/**
 * 案件の段階（docs/v3-matter-task-unification.md §13）。保存しない。記録から導く。
 *
 *   受付     … 受けたばかり（状態が未着手）で、締結に向けた動きがまだ
 *   準備中   … 担当が動いている。条件・文書を作っている
 *   締結待ち … 締結していない条件があり、文書を決定した（送った）か、合意が交渉中
 *   取引中   … 条件がすべて締結済み（または支払完了）。支払の札で見張る
 *   完了     … 状態が完了（台帳から決まるか、人が完了にした）
 *   中止     … 状態が取消
 *
 * 待ち・停滞は段階ではなく印（状態 waiting・blocked）。
 * 軽微な案件は締結が無いので 受付 → 準備中 → 完了。
 */

export type MatterPhase = "intake" | "preparing" | "signing" | "trading" | "done" | "canceled";

export const PHASE_LABEL: Record<MatterPhase, string> = {
  intake: "受付", preparing: "準備中", signing: "締結待ち", trading: "取引中", done: "完了", canceled: "中止"
};

export interface PhaseFacts {
  status: string;
  scale: "light" | "full";
  /** 判定する条件の数と、締結していない条件の数。 */
  conditions: number;
  uncontracted: number;
  /** 締結に向けて動いている（決定した文書がある・合意が交渉中）。 */
  signing: boolean;
}

export function phaseOf(f: PhaseFacts): MatterPhase {
  if (f.status === "canceled") return "canceled";
  if (f.status === "done") return "done";
  if (f.scale === "light") return f.status === "todo" ? "intake" : "preparing";
  if (f.conditions > 0 && f.uncontracted === 0) return "trading";
  if (f.signing) return "signing";
  return f.status === "todo" ? "intake" : "preparing";
}

/** 要対応か：開いている案件で、取引中でないもの、取引中でも要対応の札（期日超過・検収済み・未払）か停滞があるもの。 */
export function needsAttention(phase: MatterPhase, status: string, money: MoneyWatch | null | undefined): boolean {
  if (phase === "done" || phase === "canceled") return false;
  if (phase !== "trading") return true;
  return Boolean(money?.alert) || status === "blocked";
}

export interface PhaseInfo {
  phase: MatterPhase;
  /** 待ち・停滞の印。 */
  mark: "waiting" | "blocked" | null;
  attention: boolean;
  money: MoneyWatch;
  settlement: MatterSettlement | null;
}

/**
 * 案件の段階と札をまとめて引く。開いている通常の案件だけ台帳を見る（完了・中止・軽微は状態だけで決まる）。
 */
export async function phasesOf(db: Queryable, heads: Array<{ id: number; status: string; scale: "light" | "full" }>,
                               opts: { today?: string; withPayments?: boolean } = {}): Promise<Map<number, PhaseInfo>> {
  const today = opts.today ?? tokyoToday();
  const out = new Map<number, PhaseInfo>();
  const live = heads.filter((h) => h.scale === "full" && h.status !== "done" && h.status !== "canceled").map((h) => h.id);
  const full = heads.filter((h) => h.scale === "full").map((h) => h.id);
  // 並べて投げない（接続プールを独り占めしない）。1 本ずつ順に読む。
  const settled = await settlementsOf(db, full, today);
  const money = await moneyOf(db, live, { today, withPayments: opts.withPayments });
  const signing = await signingOf(db, live);
  for (const h of heads) {
    const s = settled.get(h.id) ?? null;
    const phase = phaseOf({
      status: h.status, scale: h.scale, conditions: s?.conditions.total ?? 0, uncontracted: s?.uncontracted ?? 0,
      signing: Boolean(s?.negotiating) || signing.has(h.id)
    });
    const m = money.get(h.id) ?? emptyMoney();
    out.set(h.id, {
      phase, mark: h.status === "waiting" || h.status === "blocked" ? h.status : null,
      attention: needsAttention(phase, h.status, m), money: m, settlement: s
    });
  }
  return out;
}

/** 決定した文書がある案件（案件の文書か、案件の依頼に繋いだ文書）。締結待ちの目安。 */
async function signingOf(db: Queryable, ids: number[]): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const r = await db.query(
    `SELECT DISTINCT m.id FROM matters m
      WHERE m.id = ANY($1::bigint[])
        AND (EXISTS (SELECT 1 FROM documents d WHERE d.matter_id = m.id AND d.status = 'issued')
          OR EXISTS (SELECT 1 FROM intake_request_links l JOIN intake_requests rq ON rq.id = l.request_id
                      JOIN documents d ON d.id = l.target_id
                     WHERE rq.matter_id = m.id AND l.target_type = 'document' AND d.status = 'issued'))`, [ids]);
  return new Set((r.rows as any[]).map((x) => Number(x.id)));
}

/**
 * 今日やることに使う、開いている通常の案件の見張り。
 *   inspectedUnpaid … 取引中の案件の「検収済み・未払」（支払の期日超過は支払の期限として出ている）
 *   trading         … 取引中の案件。案件の期日（法務の作業の期日）は締結で役目を終えたので、期限切れに出さない
 */
export async function openMatterWatch(db: Queryable): Promise<{
  inspectedUnpaid: Array<{ matterId: number; matterNo: string | null; title: string; amount: number; latestOn: string | null }>;
  trading: number[];
}> {
  const r = await db.query(
    `SELECT m.id, m.matter_no, m.title, m.status FROM matters m
      WHERE m.scale = 'full' AND m.merged_into_id IS NULL AND m.status NOT IN ('done', 'canceled')
      ORDER BY m.id LIMIT 3000`, []);
  const heads = (r.rows as any[]).map((x) => ({ id: Number(x.id), status: String(x.status), scale: "full" as const }));
  const info = await phasesOf(db, heads);
  const out: Array<{ matterId: number; matterNo: string | null; title: string; amount: number; latestOn: string | null }> = [];
  const trading: number[] = [];
  for (const x of r.rows as any[]) {
    const i = info.get(Number(x.id));
    if (!i || i.phase !== "trading") continue;
    trading.push(Number(x.id));
    if (!i.money.inspectedUnpaid.count) continue;
    out.push({ matterId: Number(x.id), matterNo: x.matter_no ? String(x.matter_no) : null, title: String(x.title ?? ""),
               amount: i.money.inspectedUnpaid.amount, latestOn: i.money.inspectedUnpaid.latestOn });
  }
  return { inspectedUnpaid: out, trading };
}
