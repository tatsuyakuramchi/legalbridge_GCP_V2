/**
 * 文書の役割の台帳（v3.document_roles、269）。docs/document-roles.md
 *
 *   取込文書を登録・番号を取るときに付ける。あとから文書の画面で直せる。
 *   反映した役割（applied_at がある）は直せない・外せない。反映の結果（解除合意の番号など）と
 *   食い違うため。直すなら反映を取り消してから（取り消しは反映と一緒に足す）。
 *   269 を流していない環境では読むと空、書くと「269 を先に流してください」と断る。
 */

import type { Queryable } from "../core/db.js";
import { dateStr, str } from "../core/db.js";
import { DomainError } from "../core/errors.js";
import { recordAudit } from "../core/audit.js";
import { roleLabel, type DocumentRole, type DocumentRoleInput, type DocumentRoleKey, type RoleParams } from "./roles.js";

/** 269 を流した環境か。 */
export async function hasRoleTable(client: Queryable): Promise<boolean> {
  const r = await client.query("SELECT to_regclass('v3.document_roles') IS NOT NULL AS ok");
  return Boolean((r.rows[0] as { ok?: boolean } | undefined)?.ok);
}

const NO_TABLE = "役割の台帳がありません。infra/v3/269_document_roles.sql を先に流してください";

const isoTime = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : str(v));

const rowOf = (row: Record<string, any>): DocumentRole & { documentId: number } => ({
  documentId: Number(row.document_id),
  role: String(row.role) as DocumentRoleKey,
  effectiveOn: dateStr(row.effective_on),
  params: (row.params ?? {}) as RoleParams,
  note: str(row.note),
  appliedAt: isoTime(row.applied_at),
  appliedBy: str(row.applied_by),
  appliedRef: (row.applied_ref ?? null) as Record<string, unknown> | null
});

const SELECT = `SELECT document_id, role, effective_on, params, note, applied_at, applied_by, applied_ref
                  FROM document_roles`;

/** 文書の役割（並びは役割の定義順ではなく付けた順）。 */
export async function rolesOf(client: Queryable, documentId: number): Promise<DocumentRole[]> {
  if (!(await hasRoleTable(client))) return [];
  const r = await client.query(`${SELECT} WHERE document_id = $1 ORDER BY created_at, role`, [documentId]);
  return r.rows.map((row) => { const { documentId: _d, ...rest } = rowOf(row as Record<string, any>); return rest; });
}

/** 複数の文書の役割（一覧のバッジ）。 */
export async function rolesFor(client: Queryable, documentIds: number[]): Promise<Map<number, DocumentRole[]>> {
  const out = new Map<number, DocumentRole[]>();
  if (!documentIds.length || !(await hasRoleTable(client))) return out;
  const r = await client.query(`${SELECT} WHERE document_id = ANY($1::bigint[]) ORDER BY created_at, role`, [documentIds]);
  for (const row of r.rows) {
    const { documentId, ...rest } = rowOf(row as Record<string, any>);
    const list = out.get(documentId) ?? [];
    list.push(rest);
    out.set(documentId, list);
  }
  return out;
}

/** 登録・番号取りと一緒に付ける（新しい文書なので、ただ入れる）。 */
export async function insertRoles(
  client: Queryable, documentId: number, roles: DocumentRoleInput[], actor: string
): Promise<void> {
  if (!roles.length) return;
  if (!(await hasRoleTable(client))) throw new DomainError("DB_FORBIDDEN", NO_TABLE);
  for (const r of roles) {
    await client.query(
      `INSERT INTO document_roles (document_id, role, effective_on, params, note, created_by)
       VALUES ($1, $2, $3::date, $4::jsonb, $5, $6)`,
      [documentId, r.role, r.effectiveOn ?? null, JSON.stringify(r.params ?? {}), r.note ?? null, actor]);
  }
}

/**
 * 役割を入れ替える（文書の画面から）。渡したものが全部になる。
 * 反映済みの役割は、同じ中身で渡す（触らない）か、渡さない（＝外す）とき断る。
 */
export async function replaceRoles(
  client: Queryable, documentId: number, roles: DocumentRoleInput[], actor: string
): Promise<DocumentRole[]> {
  if (!(await hasRoleTable(client))) throw new DomainError("DB_FORBIDDEN", NO_TABLE);
  const head = await client.query("SELECT id, document_no, status FROM documents WHERE id = $1 FOR UPDATE", [documentId]);
  const doc = head.rows[0] as { id: number; document_no: string | null; status: string } | undefined;
  if (!doc) throw new DomainError("NOT_FOUND", `文書 ${documentId} が見つかりません`);
  if (doc.status === "void") throw new DomainError("CONFLICT", "無効にした文書の役割は直せません");

  const before = await rolesOf(client, documentId);
  const next = new Map(roles.map((r) => [r.role, r]));
  for (const b of before) {
    if (!b.appliedAt) continue;
    const n = next.get(b.role);
    if (!n) throw new DomainError("CONFLICT", `役割「${roleLabel(b.role)}」は反映済みなので外せません`);
    if (!sameRole(b, n)) throw new DomainError("CONFLICT", `役割「${roleLabel(b.role)}」は反映済みなので直せません`);
  }
  const applied = new Set(before.filter((b) => b.appliedAt).map((b) => b.role));
  await client.query(
    "DELETE FROM document_roles WHERE document_id = $1 AND applied_at IS NULL", [documentId]);
  await insertRoles(client, documentId, roles.filter((r) => !applied.has(r.role)), actor);
  for (const r of roles.filter((x) => applied.has(x.role))) {
    await client.query("UPDATE document_roles SET note = $3 WHERE document_id = $1 AND role = $2",
      [documentId, r.role, r.note ?? null]);
  }
  await recordAudit(client, {
    actor, action: "document.roles", targetType: "document", targetId: documentId,
    detail: {
      documentNo: doc.document_no,
      before: before.map((b) => ({ role: b.role, effectiveOn: b.effectiveOn, params: b.params, note: b.note })),
      after: roles
    }
  });
  return rolesOf(client, documentId);
}

const canon = (v: unknown): string => JSON.stringify(v, (_k, x) =>
  x && typeof x === "object" && !Array.isArray(x)
    ? Object.fromEntries(Object.entries(x).filter(([, y]) => y !== undefined && y !== null).sort(([a], [b]) => a.localeCompare(b)))
    : x);

/** 反映済みの役割と、渡された役割が同じ中身か（備考は比べない。あとから書き足してよい）。 */
export function sameRole(a: Pick<DocumentRole, "effectiveOn" | "params">, b: DocumentRoleInput): boolean {
  return (a.effectiveOn ?? null) === (b.effectiveOn ?? null) && canon(a.params ?? {}) === canon(b.params ?? {});
}
