import type { Queryable } from "../core/db.js";
import { allocateNumber } from "../core/numbering.js";
import { MATTER_NUMBER } from "./write-service.js";

/**
 * 案件台帳の軽微な案件（docs/v3-matter-task-unification.md・infra/v3/271_matter_ledger.sql）。
 *
 * 受付箱で「軽微」にした依頼は、案件台帳に軽微な案件（matters.scale = 'light'）を 1 行起こし、
 * 依頼の作業（tasks。request_id あり）をその案件に入れる。デイリータスクの仕組み（依頼の種別・
 * 依頼に繋いだ条件と文書・依頼者への DM・進み具合）はそのまま、作業と依頼から動く。
 *
 * 状態は作業と案件の両方にあるので、どちらを変えても揃える（作業 → 案件：syncLightFromTask、
 * 案件 → 作業：syncTaskFromLight）。
 */

export type MatterScale = "light" | "full";
export type LightPurpose = "inspection" | "royalty" | "template" | "other";

/** 作業の状態 → 案件の状態。作業の「待ち（blocked）」は案件の「待ち（waiting）」。 */
export const TASK_TO_MATTER: Record<string, string> = { todo: "todo", doing: "open", blocked: "waiting", done: "done" };
/** 案件の状態 → 作業の状態。停滞も待ちに、取消は完了に寄せる（作業に取消は無い）。 */
export const MATTER_TO_TASK: Record<string, string> = {
  todo: "todo", open: "doing", waiting: "blocked", blocked: "blocked", done: "done", canceled: "done"
};

/**
 * デイリータスク（軽微な案件の作業）か。SQL の条件。alias は tasks の別名。
 * 依頼から起こした作業で、案件が無い（271 の前）か、軽微な案件に入っているもの。
 */
export function dailyTaskSql(alias = "t"): string {
  return `${alias}.request_id IS NOT NULL AND (${alias}.matter_id IS NULL OR EXISTS (
            SELECT 1 FROM matters lm WHERE lm.id = ${alias}.matter_id AND lm.scale = 'light'))`;
}

/** 271 が当たっているか（scale 列があるか）。当たる前の環境では軽微な案件を作らない。 */
let scaleSeen = false;
export async function hasScale(client: Queryable): Promise<boolean> {
  if (scaleSeen) return true;
  const r = await client.query(
    `SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'v3' AND table_name = 'matters' AND column_name = 'scale'`, []);
  scaleSeen = r.rows.length > 0;
  return scaleSeen;
}

/**
 * 依頼の作業に軽微な案件を付ける。作業がもう軽微な案件に入っていれば、その案件を作業に合わせ直す。
 * 返すのは案件の id と番号。271 の前の環境では何もしない（null）。
 */
export async function ensureLightMatter(
  client: Queryable,
  input: { taskId: number; requestId: number; title: string; kind: string; purpose: LightPurpose;
           ownerStaffId: number | null; counterpartyId: number | null; requesterEmail: string | null;
           requesterSlackId: string | null; dueOn: string | null; remarks: string | null; actor: string }
): Promise<{ id: number; matterNo: string | null } | null> {
  if (!(await hasScale(client))) return null;
  const cur = await client.query(
    `SELECT m.id, m.matter_no, m.scale FROM tasks t JOIN matters m ON m.id = t.matter_id WHERE t.id = $1`,
    [input.taskId]);
  const existing = cur.rows[0] as { id: number; matter_no: string | null; scale: string } | undefined;
  let id: number;
  let matterNo: string | null;
  if (existing && existing.scale === "light") {
    id = Number(existing.id);
    matterNo = existing.matter_no ?? await allocateNumber(client, MATTER_NUMBER);
    await client.query(
      `UPDATE matters SET matter_no = $2, title = $3, kind = $4, purpose = $5, owner_staff_id = $6,
              counterparty_id = COALESCE($7, counterparty_id), requester_email = COALESCE($8, requester_email),
              due_on = $9::date, status = 'todo', done_at = NULL, done_by = NULL, closed_at = NULL,
              merged_into_id = NULL, updated_at = now()
        WHERE id = $1`,
      [id, matterNo, input.title, input.kind, input.purpose, input.ownerStaffId, input.counterpartyId,
       input.requesterEmail, input.dueOn]);
  } else {
    matterNo = await allocateNumber(client, MATTER_NUMBER);
    const r = await client.query(
      `INSERT INTO matters (matter_no, title, kind, status, scale, purpose, owner_staff_id, counterparty_id,
                            requester_email, requester_slack_id, due_on, remarks, created_by)
       VALUES ($1, $2, $3, 'todo', 'light', $4, $5, $6, $7, $8, $9::date, $10, $11)
       RETURNING id`,
      [matterNo, input.title, input.kind, input.purpose, input.ownerStaffId, input.counterpartyId,
       input.requesterEmail, input.requesterSlackId, input.dueOn, input.remarks, input.actor]);
    id = Number((r.rows[0] as { id: number }).id);
  }
  await client.query("UPDATE tasks SET matter_id = $2, updated_at = now() WHERE id = $1", [input.taskId, id]);
  await client.query("UPDATE intake_requests SET matter_id = $2, updated_at = now() WHERE id = $1",
    [input.requestId, id]);
  return { id, matterNo };
}

/**
 * 作業を変えたら、その作業の軽微な案件を合わせる（件名・担当・期日・状態）。
 * 通常の案件の中の作業なら何もしない（案件の状態は案件の画面で決める）。
 */
export async function syncLightFromTask(client: Queryable, taskId: number, actor: string): Promise<void> {
  if (!(await hasScale(client))) return;
  const r = await client.query(
    `SELECT t.title, t.status, t.assignee_staff_id, t.due_at, t.done_at, t.done_by, t.matter_id
       FROM tasks t JOIN matters m ON m.id = t.matter_id
      WHERE t.id = $1 AND t.request_id IS NOT NULL AND m.scale = 'light'`, [taskId]);
  const t = r.rows[0] as Record<string, any> | undefined;
  if (!t) return;
  const status = TASK_TO_MATTER[String(t.status)] ?? "open";
  await client.query(
    `UPDATE matters
        SET title = $2, status = $3, owner_staff_id = $4,
            due_on = CASE WHEN $5::timestamptz IS NULL THEN NULL ELSE ($5::timestamptz AT TIME ZONE 'Asia/Tokyo')::date END,
            done_at = CASE WHEN $3 = 'done' THEN COALESCE($6::timestamptz, done_at, now()) ELSE NULL END,
            done_by = CASE WHEN $3 = 'done' THEN COALESCE($7, done_by, $8) ELSE NULL END,
            closed_at = CASE WHEN $3 = 'done' THEN COALESCE(closed_at, now()) ELSE NULL END,
            blocked_reason = NULL,
            updated_at = now()
      WHERE id = $1`,
    [t.matter_id, t.title, status, t.assignee_staff_id ?? null, t.due_at ?? null, t.done_at ?? null,
     t.done_by ?? null, actor]);
}

/** 軽微な案件の状態を変えたら、その依頼の作業を合わせる。 */
export async function syncTaskFromLight(client: Queryable, matterId: number, actor: string): Promise<void> {
  if (!(await hasScale(client))) return;
  const r = await client.query("SELECT status, scale FROM matters WHERE id = $1", [matterId]);
  const m = r.rows[0] as { status: string; scale: string } | undefined;
  if (!m || m.scale !== "light") return;
  const status = MATTER_TO_TASK[m.status] ?? "doing";
  await client.query(
    `UPDATE tasks
        SET status = $2,
            done_at = CASE WHEN $2 = 'done' THEN COALESCE(done_at, now()) ELSE NULL END,
            done_by = CASE WHEN $2 = 'done' THEN COALESCE(done_by, $3) ELSE NULL END,
            updated_at = now()
      WHERE matter_id = $1 AND request_id IS NOT NULL`, [matterId, status, actor]);
}
