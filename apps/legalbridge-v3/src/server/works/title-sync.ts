import type { Queryable } from "../core/db.js";
import { recordAudit } from "../core/audit.js";
import { NAME_SEPARATOR } from "../conditions/naming.js";

/**
 * 作品名を変えたときに、作品名を写して持っているものを揃える（docs/navigation.md §14）。
 *
 * 条件名は「作品名｜取引モデル」を作るときに文字で焼き付けるので、作品名を直しても古いまま残っていた
 * （CL-2026-00470：「ＴＲＰＧルールブック　ケダモノオペラ｜紙出版」）。条件書の一覧は、条件名が
 * 「作品名｜…」で始まらないと条件名を対象出版物名に出すので、古い名前が紙にも出た。
 *
 *   - 条件名：規則どおりの名前（旧作品名だけ／旧作品名｜…）を新しい作品名に。人が付けた別の名前は触らない。
 *     版は立てない（名前は金額に関わらない。支払済みでも直す）。改訂前の版も揃える。監査 condition.rename。
 *   - 下書きの条件書の一覧（manual_inputs.pub_titles）：この作品の条件に繋がった行の原著作物名が旧作品名なら
 *     新しい名前に、対象出版物名が直す前の条件名なら空に。決定済みの文書は紙のまま（直すなら訂正版）。
 *     条件に繋がった行の原著作物名は、本文ではいつも今の作品名を使う（pub-terms.ts）ので、これは画面の表示を揃えるため。
 */

/** 規則どおりの条件名なら、作品名の部分を新しい作品名にした名前。当たらなければ null（純粋関数）。 */
export function renamedConditionName(name: string, oldTitle: string, newTitle: string): string | null {
  const cur = String(name ?? "").trim();
  const from = String(oldTitle ?? "").trim();
  const to = String(newTitle ?? "").trim();
  if (!from || !to || from === to) return null;
  if (cur === from) return to;
  if (cur.startsWith(`${from}${NAME_SEPARATOR}`)) return `${to}${cur.slice(from.length)}`;
  return null;
}

const LEDGER_KEYS = ["print_condition_id", "digital_condition_id", "trans_print_condition_id", "trans_digital_condition_id"];

/** 一覧の行を新しい作品名に揃える（純粋関数）。変えた行が無ければ null。 */
export function renamedPubRows(rows: unknown, conditionIds: Set<number>, oldTitle: string, newTitle: string,
                               oldNames: Set<string>): Array<Record<string, unknown>> | null {
  if (!Array.isArray(rows)) return null;
  let changed = false;
  const out = rows.map((raw) => {
    const row = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const ids = [...LEDGER_KEYS.map((k) => Number(row[k])),
                 ...(Array.isArray(row.condition_ids) ? (row.condition_ids as unknown[]).map(Number) : [])];
    if (!ids.some((id) => conditionIds.has(id))) return row;
    const next = { ...row };
    for (const key of ["title", "item_name"]) {
      if (String(next[key] ?? "").trim() === oldTitle) { next[key] = newTitle; changed = true; }
    }
    if (oldNames.has(String(next.edition ?? "").trim())) { next.edition = ""; changed = true; }
    return next;
  });
  return changed ? out : null;
}

export interface WorkTitleSync { conditions: Array<{ id: number; from: string; to: string }>; drafts: number[] }

export async function syncWorkTitle(db: Queryable, workId: number, oldTitle: string, newTitle: string, actor: string,
                                    options: { dryRun?: boolean } = {}): Promise<WorkTitleSync> {
  const from = String(oldTitle ?? "").trim();
  const to = String(newTitle ?? "").trim();
  const out: WorkTitleSync = { conditions: [], drafts: [] };
  if (!from || !to || from === to) return out;
  const conds = (await db.query("SELECT id, name FROM conditions WHERE work_id = $1 ORDER BY id", [workId])).rows as Array<{ id: unknown; name: unknown }>;
  const oldNames = new Set<string>();
  for (const c of conds) {
    const name = String(c.name ?? "");
    const next = renamedConditionName(name, from, to);
    if (next === null) continue;
    oldNames.add(name.trim());
    out.conditions.push({ id: Number(c.id), from: name, to: next });
    if (options.dryRun) continue;
    await db.query("UPDATE conditions SET name = $2, updated_at = now() WHERE id = $1", [Number(c.id), next]);
    await recordAudit(db, { actor, action: "condition.rename", targetType: "condition", targetId: Number(c.id),
                            detail: { from: name, to: next, via: "work.rename", workId } });
  }
  const ids = new Set(conds.map((c) => Number(c.id)));
  if (!ids.size) return out;
  const drafts = (await db.query(
    `SELECT d.id, d.manual_inputs -> 'pub_titles' AS rows FROM documents d
      WHERE d.status = 'draft' AND jsonb_typeof(d.manual_inputs -> 'pub_titles') = 'array'
        AND EXISTS (SELECT 1 FROM document_conditions dc JOIN conditions c ON c.id = dc.condition_id
                     WHERE dc.document_id = d.id AND c.work_id = $1)
      ORDER BY d.id`, [workId])).rows as Array<{ id: unknown; rows: unknown }>;
  for (const d of drafts) {
    const rows = renamedPubRows(d.rows, ids, from, to, oldNames);
    if (!rows) continue;
    out.drafts.push(Number(d.id));
    if (options.dryRun) continue;
    await db.query("UPDATE documents SET manual_inputs = jsonb_set(manual_inputs, '{pub_titles}', $2::jsonb) WHERE id = $1",
      [Number(d.id), JSON.stringify(rows)]);
    await recordAudit(db, { actor, action: "document.title_sync", targetType: "document", targetId: Number(d.id),
                            detail: { workId, from, to } });
  }
  return out;
}
