/**
 * 文書の役割を台帳に反映する（第2段階：終了・不更新・期間変更）。docs/document-roles.md
 *
 *   終了     → AgreementService.terminate（解除合意 -T を立て、条件の終了日を解除日にし、先の予定を取り消す）
 *   不更新   → AgreementService.decline
 *   期間変更 → AgreementService.renew（契約の終了日）／ConditionWriteService.renewTerm（条件の終了日だけ）
 *
 * 書き方は既存の口のまま。ここで別の書き方をすると、契約の画面から押したときと違うものができる。
 * 既存の口は自分でトランザクションを張るので、PinnedDatabase で 1 本の接続に乗せ、反映の印
 * （document_roles.applied_at）と同じトランザクションに収める。途中で断られたら何も残らない。
 *
 * 下見（preview）は同じ処理を最後まで走らせて ROLLBACK する。下見と確定で、断る言葉も結果も同じになる。
 */

import type { Queryable, Transactable } from "../core/db.js";
import { dateStr, int, str } from "../core/db.js";
import { DomainError, translate } from "../core/errors.js";
import { recordAudit } from "../core/audit.js";
import { PinnedDatabase } from "../core/pinned-db.js";
import { AgreementService } from "../agreements/service.js";
import { ConditionWriteService } from "../conditions/write-service.js";
import { hasRoleTable } from "./role-store.js";
import { roleBadge, roleLabel, type DocumentRoleKey, type RoleParams } from "./roles.js";

/** 反映の対象にできる契約（解除・不更新・合意更新は基本契約か単体契約に当てる）。 */
export interface RoleTarget { id: number; agreementNo: string | null; title: string }

/** 下見と結果の 1 行（条件 1 本・契約 1 本）。 */
export interface RoleApplyLine {
  label: string;
  from: string | null;
  to: string | null;
  note?: string | null;
}

export interface RoleApplyOutcome {
  role: DocumentRoleKey;
  roleLabel: string;
  documentNo: string | null;
  /** 当てる契約。期間変更を条件だけに当てるときは null でよい。 */
  target: RoleTarget | null;
  /** 文書と条件から辿れた契約（選び直しの候補）。 */
  candidates: RoleTarget[];
  lines: RoleApplyLine[];
  warnings: string[];
  /** 確定したときに applied_ref に残すもの（下見でも同じものを返す）。 */
  result: Record<string, unknown> | null;
  /** 断った理由。下見では投げずにここに入れる。 */
  refused: string | null;
  /** 確定したか（下見は false）。 */
  applied: boolean;
}

export interface RoleApplyInput {
  /** 当てる契約を選び直す（文書と条件から 1 本に決まらないとき）。 */
  agreementId?: number | null;
}

/** 第2段階で反映できる役割。 */
const PHASE2: DocumentRoleKey[] = ["termination", "non_renewal", "term_change"];

interface DocHead {
  id: number; documentNo: string | null; status: string; agreementId: number | null;
  storageUrl: string | null; title: string | null;
}
interface RoleRow { role: DocumentRoleKey; effectiveOn: string | null; params: RoleParams; note: string | null; appliedAt: string | null }
interface LinkedCondition { id: number; agreementId: number | null; conditionNo: string | null; name: string; termEnd: string | null; status: string }

/** 解除・不更新・合意更新の理由。監査と更新履歴に残り、契約の画面から文書を辿れる。 */
export function reasonOf(doc: Pick<DocHead, "documentNo" | "title" | "id">, role: Pick<RoleRow, "role" | "note">): string {
  const no = doc.documentNo ?? `#${doc.id}`;
  return [`${no}${doc.title ? `「${doc.title}」` : ""}（${roleLabel(role.role)}）に基づく`, str(role.note)]
    .filter(Boolean).join("：");
}

/**
 * 当てる契約を決める。選び直しがあればそれ。無ければ文書の契約、次に繋いだ条件の契約。
 * 補助文書（個別契約・覚書）や解除合意に付いていれば親へ上がる。1 本に決まらなければ null。
 */
export function pickTarget(
  chosen: RoleTarget | null, fromDocument: RoleTarget | null, fromConditions: RoleTarget[]
): { target: RoleTarget | null; candidates: RoleTarget[] } {
  const all = new Map<number, RoleTarget>();
  if (fromDocument) all.set(fromDocument.id, fromDocument);
  for (const c of fromConditions) all.set(c.id, c);
  const candidates = [...all.values()];
  if (chosen) return { target: chosen, candidates };
  if (fromDocument) return { target: fromDocument, candidates };
  return { target: candidates.length === 1 ? candidates[0] : null, candidates };
}

export class DocumentRoleApplyService {
  constructor(private readonly database: Transactable) {}

  async preview(documentId: number, role: string, input: RoleApplyInput, actor: string): Promise<RoleApplyOutcome> {
    return this.run(documentId, role, input, actor, false);
  }

  async apply(documentId: number, role: string, input: RoleApplyInput, actor: string): Promise<RoleApplyOutcome> {
    const out = await this.run(documentId, role, input, actor, true);
    if (out.refused) throw new DomainError("VALIDATION", out.refused);
    return out;
  }

  private async run(documentId: number, roleKey: string, input: RoleApplyInput, actor: string, commit: boolean)
    : Promise<RoleApplyOutcome> {
    const client = await this.database.connect();
    let committed = false;
    try {
      await client.query("BEGIN");
      const out = await this.inside(client, documentId, roleKey, input, actor);
      if (commit && !out.refused) {
        await client.query("COMMIT");
        committed = true;
        out.applied = true;
      }
      return out;
    } catch (error) {
      throw translate(error);
    } finally {
      if (!committed) { try { await client.query("ROLLBACK"); } catch { /* 握る */ } }
      (client as Queryable & { release(): void }).release();
    }
  }

  private async inside(client: Queryable, documentId: number, roleKey: string, input: RoleApplyInput, actor: string)
    : Promise<RoleApplyOutcome> {
    if (!(await hasRoleTable(client))) {
      throw new DomainError("DB_FORBIDDEN", "役割の台帳がありません。infra/v3/269_document_roles.sql を先に流してください");
    }
    const doc = await loadDocument(client, documentId);
    const role = await loadRole(client, documentId, roleKey);
    const out: RoleApplyOutcome = {
      role: role.role, roleLabel: roleBadge(role), documentNo: doc.documentNo,
      target: null, candidates: [], lines: [], warnings: [], result: null, refused: null, applied: false
    };
    const refuse = (why: string) => { out.refused = why; return out; };

    if (role.appliedAt) return refuse(`役割「${roleLabel(role.role)}」は反映済みです（${role.appliedAt.slice(0, 10)}）`);
    if (role.role === "settlement") return refuse("清算の反映は第3段階で足します（いまは記録だけ）");
    if (!PHASE2.includes(role.role)) return refuse(`役割「${roleLabel(role.role)}」は記録だけです（台帳には反映しません）`);
    if (doc.status === "void") return refuse("無効にした文書は反映できません");
    if (doc.status !== "issued") {
      return refuse("決定済みの文書だけ反映できます。番号だけ取った文書は、ファイルを付けて決定済みにしてから反映してください");
    }

    const linked = await linkedConditions(client, documentId);
    const chosen = input.agreementId ? await rootAgreement(client, input.agreementId, true) : null;
    const fromDocument = doc.agreementId ? await rootAgreement(client, doc.agreementId, false) : null;
    const fromConditions: RoleTarget[] = [];
    for (const id of new Set(linked.map((c) => c.agreementId).filter((x): x is number => x !== null))) {
      const t = await rootAgreement(client, id, false);
      if (t && !fromConditions.some((x) => x.id === t.id)) fromConditions.push(t);
    }
    const picked = pickTarget(chosen, fromDocument, fromConditions);
    out.target = picked.target;
    out.candidates = picked.candidates;

    const scope = role.params.scope === "conditions" ? "conditions" : "whole";
    const conditionsOnly = role.role === "term_change" && scope === "conditions";
    if (!out.target && !conditionsOnly) {
      return refuse(picked.candidates.length > 1
        ? "当てる契約が 1 本に決まりません。どの契約に当てるかを選んでください"
        : "当てる契約が見つかりません。文書を契約に繋ぐか、当てる契約を選んでください");
    }

    const pinned = new PinnedDatabase(client);
    const agreements = new AgreementService(pinned);
    const reason = reasonOf(doc, role);
    const conditionIds = role.params.conditionIds?.length ? role.params.conditionIds : linked.map((c) => c.id);

    try {
      if (role.role === "termination") {
        if (!role.effectiveOn) return refuse("終了日が入っていません。役割を直して終了日を入れてください");
        if (scope === "conditions" && !conditionIds.length) {
          return refuse("終える条件がありません。文書に条件を繋ぐか、範囲を「契約全体」にしてください");
        }
        const target = out.target!;
        const plan = await agreements.terminatePlan(target.id, { on: role.effectiveOn, scope, conditionIds });
        out.warnings.push(...plan.warnings);
        if (scope === "conditions") {
          const onTarget = new Set(plan.lines.map((l) => l.conditionId));
          const off = conditionIds.filter((id) => !onTarget.has(id));
          if (off.length) out.warnings.push(`契約 ${target.agreementNo ?? `#${target.id}`} に載っていない条件 ${off.length} 本は対象外です`);
        }
        out.lines = plan.lines.map((l) => ({
          label: `${l.conditionNo ?? `#${l.conditionId}`} ${l.name}`, from: l.currentEnd, to: l.newEnd,
          note: [l.schedulesToRemove ? `先の予定 ${l.schedulesToRemove} 回を取り消し` : null,
                 l.unpaidPayments ? `未払 ${l.unpaidPayments} 件は残る` : null].filter(Boolean).join("・") || null
        }));
        const r = await agreements.terminate(target.id, {
          on: role.effectiveOn, scope, conditionIds, reason, sourceUrl: doc.storageUrl
        }, actor);
        out.result = { agreementId: target.id, agreementNo: target.agreementNo, on: role.effectiveOn, scope,
                       terminationId: r.terminationId, terminationNo: r.terminationNo,
                       conditionIds: plan.lines.map((l) => l.conditionId), schedulesRemoved: r.schedulesRemoved };
      } else if (role.role === "non_renewal") {
        if (!role.effectiveOn) return refuse("不更新を決めた日が入っていません。役割を直して日付を入れてください");
        const target = out.target!;
        const found = await agreements.find(target.id);
        const a = found?.agreement;
        if (a?.terminatedOn) out.warnings.push(`この契約は ${a.terminatedOn} に解除済みです`);
        if (a && !a.autoRenewal) out.warnings.push("自動更新の契約ではありません。不更新を記録しても期間は変わりません");
        if (a?.renewalStoppedOn) out.warnings.push(`もう不更新が記録されています（${a.renewalStoppedOn}）。日付を置き換えます`);
        out.warnings.push("いまの期間は満了まで有効です。以後の自動更新が止まります");
        out.lines = [{ label: `${target.agreementNo ?? `#${target.id}`} ${target.title}`, from: a?.currentEnd ?? null, to: a?.currentEnd ?? null,
                       note: "満了で終わる（更新しない）" }];
        await agreements.decline(target.id, { on: role.effectiveOn, note: reason }, actor);
        out.result = { agreementId: target.id, agreementNo: target.agreementNo, on: role.effectiveOn, currentEnd: a?.currentEnd ?? null };
      } else {
        // 期間変更
        const newEnd = role.params.newEnd ?? null;
        if (!newEnd) return refuse("新しい終了日が入っていません。役割を直して新しい終了日を入れてください");
        if (conditionsOnly) {
          if (!conditionIds.length) return refuse("終了日を変える条件がありません。文書に条件を繋いでください");
          const writes = new ConditionWriteService(pinned);
          const done: Array<Record<string, unknown>> = [];
          for (const id of conditionIds) {
            const r = await writes.renewTerm(id, newEnd, actor, reason);
            done.push(r);
            const name = linked.find((c) => c.id === id)?.name
              ?? str((await client.query("SELECT name FROM conditions WHERE id = $1", [id])).rows[0]?.name) ?? "";
            out.lines.push({ label: `${r.conditionNo ?? `#${r.id}`} ${name}`.trim(), from: r.from, to: r.to,
                             note: r.mode === "revised" ? "支払が立っているので改訂（新版）で伸ばす" : null });
          }
          out.warnings.push("契約の終了日は変えません。条件の終了日だけを伸ばします");
          out.result = { scope: "conditions", newEnd, conditions: done };
        } else {
          const on = role.effectiveOn;
          if (!on) return refuse("変更日が入っていません。役割を直して変更日を入れてください");
          const target = out.target!;
          const found = await agreements.find(target.id);
          const a = found?.agreement;
          if (a?.terminatedOn) out.warnings.push(`この契約は ${a.terminatedOn} に解除済みです`);
          if (a?.currentEnd && newEnd <= a.currentEnd) out.warnings.push(`いまの終了日 ${a.currentEnd} より前（短くなる）です`);
          out.warnings.push("契約の更新履歴に「合意による更新」を足します。条件の終了日は変えません（条件ごとに伸ばすなら範囲を「条件だけ」に）");
          out.lines = [{ label: `${target.agreementNo ?? `#${target.id}`} ${target.title}`, from: a?.currentEnd ?? null, to: newEnd }];
          // 文書が補助文書（覚書）として契約に登録されていれば、それを更新の根拠にする。
          const ref = doc.agreementId && doc.agreementId !== target.id
            && (await client.query("SELECT 1 FROM agreements WHERE id = $1 AND parent_id = $2", [doc.agreementId, target.id])).rows[0]
            ? doc.agreementId : null;
          await agreements.renew(target.id, { on, newEnd, refAgreementId: ref, note: reason }, actor);
          out.result = { scope: "whole", agreementId: target.id, agreementNo: target.agreementNo, on, newEnd,
                         from: a?.currentEnd ?? null, refAgreementId: ref };
        }
      }
    } catch (error) {
      if (error instanceof DomainError && error.code !== "DB_FORBIDDEN") return refuse(error.message);
      throw error;
    }

    const marked = await client.query(
      `UPDATE document_roles SET applied_at = now(), applied_by = $3, applied_ref = $4::jsonb
        WHERE document_id = $1 AND role = $2 AND applied_at IS NULL`,
      [documentId, role.role, actor, JSON.stringify(out.result ?? {})]);
    if ((marked.rowCount ?? 0) === 0) return refuse("ほかの人が先に反映しました。読み直してください");
    await recordAudit(client, {
      actor, action: "document.role_apply", targetType: "document", targetId: documentId,
      detail: { documentNo: doc.documentNo, role: role.role, effectiveOn: role.effectiveOn, params: role.params,
                target: out.target, result: out.result }
    });
    return out;
  }
}

async function loadDocument(client: Queryable, id: number): Promise<DocHead> {
  const r = await client.query(
    `SELECT id, document_no, status, agreement_id, storage_url, manual_inputs->>'title' AS title
       FROM documents WHERE id = $1 FOR UPDATE`, [id]);
  const row = r.rows[0] as Record<string, any> | undefined;
  if (!row) throw new DomainError("NOT_FOUND", `文書 ${id} が見つかりません`);
  return { id: Number(row.id), documentNo: str(row.document_no), status: String(row.status),
           agreementId: int(row.agreement_id), storageUrl: str(row.storage_url), title: str(row.title) };
}

async function loadRole(client: Queryable, documentId: number, role: string): Promise<RoleRow> {
  const r = await client.query(
    `SELECT role, effective_on, params, note, applied_at FROM document_roles
      WHERE document_id = $1 AND role = $2 FOR UPDATE`, [documentId, role]);
  const row = r.rows[0] as Record<string, any> | undefined;
  if (!row) throw new DomainError("NOT_FOUND", `この文書に役割「${roleLabel(role)}」はありません`);
  return { role: String(row.role) as DocumentRoleKey, effectiveOn: dateStr(row.effective_on),
           params: (row.params ?? {}) as RoleParams, note: str(row.note),
           appliedAt: row.applied_at instanceof Date ? row.applied_at.toISOString() : str(row.applied_at) };
}

async function linkedConditions(client: Queryable, documentId: number): Promise<LinkedCondition[]> {
  const r = await client.query(
    `SELECT c.id, c.agreement_id, c.condition_no, c.name, c.term_end, c.status
       FROM document_conditions dc JOIN conditions c ON c.id = dc.condition_id
      WHERE dc.document_id = $1 ORDER BY dc.line_no`, [documentId]);
  return (r.rows as Array<Record<string, any>>).map((c) => ({
    id: Number(c.id), agreementId: int(c.agreement_id), conditionNo: str(c.condition_no), name: String(c.name ?? ""),
    termEnd: dateStr(c.term_end), status: String(c.status)
  }));
}

/**
 * 解除・不更新・合意更新を当てる契約（基本契約か単体契約）。補助文書・解除合意・文書だけの契約は親へ上がる。
 * strict（人が選んだ）なら、上がれないときに断る。
 */
async function rootAgreement(client: Queryable, id: number, strict: boolean): Promise<RoleTarget | null> {
  const r = await client.query(
    `SELECT a.id, a.agreement_no, a.title, a.kind, p.id AS p_id, p.agreement_no AS p_no, p.title AS p_title, p.kind AS p_kind
       FROM agreements a LEFT JOIN agreements p ON p.id = a.parent_id WHERE a.id = $1`, [id]);
  const row = r.rows[0] as Record<string, any> | undefined;
  if (!row) {
    if (strict) throw new DomainError("NOT_FOUND", `契約 ${id} が見つかりません`);
    return null;
  }
  if (row.kind === "master" || row.kind === "standalone") {
    return { id: Number(row.id), agreementNo: str(row.agreement_no), title: String(row.title ?? "") };
  }
  if (row.p_id && (row.p_kind === "master" || row.p_kind === "standalone")) {
    return { id: Number(row.p_id), agreementNo: str(row.p_no), title: String(row.p_title ?? "") };
  }
  if (strict) throw new DomainError("VALIDATION", "当てられるのは基本契約か単体契約です");
  return null;
}
