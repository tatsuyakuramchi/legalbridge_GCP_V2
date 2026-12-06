import type { Queryable } from "../core/db.js";

/**
 * 条件の系列ごとの選択（248 の condition_series_options）。改訂しても同じ系列なので引き継がれる。
 *   revenueInitialOffset … レベニューシェアで、初回の算定からイニシャル（固定額）を差し引くか（既定は差し引く）。
 * 表がまだ無い環境（248 の前）では、既定のまま読む（書くときは断る）。
 */
export interface SeriesOptions { revenueInitialOffset: boolean }
export const DEFAULT_SERIES_OPTIONS: SeriesOptions = { revenueInitialOffset: true };

/** 条件（どの版の id でも）→ 系列の選択。 */
export async function seriesOptionsFor(db: Queryable, conditionIds: number[]): Promise<Map<number, SeriesOptions>> {
  const out = new Map<number, SeriesOptions>();
  const ids = [...new Set(conditionIds.map(Number).filter((n) => n > 0))];
  if (!ids.length) return out;
  try {
    const r = await db.query(
      `SELECT c.id, o.revenue_initial_offset
         FROM conditions c JOIN condition_series_options o ON o.series_id = COALESCE(c.series_id, c.id)
        WHERE c.id = ANY($1::bigint[])`, [ids]);
    for (const row of r.rows as Array<{ id: number; revenue_initial_offset: boolean }>) {
      out.set(Number(row.id), { revenueInitialOffset: row.revenue_initial_offset !== false });
    }
  } catch { /* 表が無い：既定のまま */ }
  return out;
}

export async function setRevenueInitialOffset(db: Queryable, conditionId: number, value: boolean, actor: string): Promise<void> {
  await db.query(
    `INSERT INTO condition_series_options (series_id, revenue_initial_offset, updated_at, updated_by)
     SELECT COALESCE(c.series_id, c.id), $2, now(), $3 FROM conditions c WHERE c.id = $1
     ON CONFLICT (series_id) DO UPDATE SET revenue_initial_offset = EXCLUDED.revenue_initial_offset,
       updated_at = now(), updated_by = EXCLUDED.updated_by`, [conditionId, value, actor]);
}
