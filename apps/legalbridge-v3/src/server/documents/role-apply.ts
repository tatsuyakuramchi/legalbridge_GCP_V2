/**
 * 文書の役割を台帳に反映する（第2段階：終了・不更新・期間変更／第3段階：清算）。docs/document-roles.md
 *
 *   終了     → AgreementService.terminate（解除合意 -T を立て、条件の終了日を解除日にし、先の予定を取り消す）
 *   不更新   → AgreementService.decline
 *   期間変更 → AgreementService.renew（契約の終了日）／ConditionWriteService.renewTerm（条件の終了日だけ）
 *   未払金の清算 → PaymentService.cancel・createWithAllocations・markPaid・amend（組み立ては arrears.ts）
 *   中間・最終清算 → 調整の実績・PaymentService.createFromEvents・condition_settlements（清算済みの線）、
 *                    最終なら ConditionWriteService.close（組み立ては settle.ts）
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
import { PaymentService } from "../payments/service.js";
import { ConditionEventService } from "../conditions/event-service.js";
import { hasRoleTable } from "./role-store.js";
import { hasSettlementTable, LATE_MARK } from "../conditions/settled-line.js";
import { planSettlement, type SettleCondition, type SettleEvent, type SettlePlan, type SettleSchedule } from "./settle.js";
import { planArrears, todayTokyo, type ArrearsChoice, type ArrearsItem, type ArrearsPlan } from "./arrears.js";
import { roleBadge, roleLabel, type DocumentRoleKey, type RoleParams } from "./roles.js";

/** 反映の対象にできる契約（解除・不更新・合意更新は基本契約か単体契約に当てる）。 */
export interface RoleTarget { id: number; agreementNo: string | null; title: string }
/** 役割の「対象の条件」の候補。linked は文書に繋いだ条件（登録元の条件）。 */
export interface RoleConditionChoice {
  id: number; conditionNo: string | null; name: string; status: string; termEnd: string | null;
  agreementNo: string | null; linked: boolean;
}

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
  /** 未払金の清算の組み立て（未払 1 件ずつの扱いと、取り消す・残す・立てる支払）。 */
  arrears?: ArrearsPlan & { options: { merge: boolean; offset: boolean; dueOn: string | null; settleOn: string } };
  /** 中間清算・最終清算の組み立て（条件ごとの実績・支払済み・未払・支払の無い実績と、清算金の按分）。 */
  settle?: SettlePlan;
}

export interface RoleApplyInput {
  /** 当てる契約を選び直す（文書と条件から 1 本に決まらないとき）。 */
  agreementId?: number | null;
  /** 未払金の清算：画面で選んだ扱い（役割に入れた値より先）。 */
  settlement?: { items?: ArrearsChoice[]; merge?: boolean; offset?: boolean; dueOn?: string | null };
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

  /**
   * 中間清算・最終清算の取り消し（下見）。何が戻るかを並べる。断る理由も確定と同じ。
   */
  async cancelPreview(documentId: number, actor: string): Promise<RoleApplyOutcome> {
    return this.transact((client) => this.cancelInside(client, documentId, null, actor), false);
  }

  /**
   * 中間清算・最終清算の取り消し。清算金の支払を取り消し、調整の実績を取り消し、清算済みの線を消し
   * （canceled_at）、最終清算で閉じた条件を開け直し、役割を未反映に戻す（覚書を直してもう一度反映できる）。
   * 清算金の支払が支払済み・後の清算がある、なら断る。
   */
  async cancel(documentId: number, reason: string, actor: string): Promise<RoleApplyOutcome> {
    const why = String(reason ?? "").trim();
    if (!why) throw new DomainError("VALIDATION", "取り消しの理由は必須です");
    const out = await this.transact((client) => this.cancelInside(client, documentId, why, actor), true);
    if (out.refused) throw new DomainError("VALIDATION", out.refused);
    return out;
  }

  /**
   * 役割の「対象の条件」で選べる条件。当てる契約（と子の個別契約）の有効な条件に、文書に繋いだ条件を足す。
   * 契約は 選んだ契約 → 文書の契約 → 繋いだ条件の契約 から上がる（補助文書・解除合意は親へ）。
   * 登録の前（文書がまだ無い）は agreementId・conditionIds で聞く。
   */
  async conditionChoices(input: { documentId?: number | null; agreementId?: number | null; conditionIds?: number[] })
    : Promise<{ agreements: RoleTarget[]; conditions: RoleConditionChoice[] }> {
    const db = this.database;
    const linkedIds = new Set<number>(input.conditionIds ?? []);
    const agreementIds = new Set<number>();
    if (input.agreementId) agreementIds.add(input.agreementId);
    if (input.documentId) {
      const d = (await db.query("SELECT agreement_id FROM documents WHERE id = $1", [input.documentId])).rows[0] as Record<string, unknown> | undefined;
      if (!d) throw new DomainError("NOT_FOUND", `文書 ${input.documentId} が見つかりません`);
      const a = int(d.agreement_id);
      if (a) agreementIds.add(a);
      for (const c of await linkedConditions(db, input.documentId)) linkedIds.add(c.id);
    }
    if (linkedIds.size) {
      const r = await db.query("SELECT DISTINCT agreement_id FROM conditions WHERE id = ANY($1::bigint[]) AND agreement_id IS NOT NULL", [[...linkedIds]]);
      for (const row of r.rows as Array<Record<string, unknown>>) agreementIds.add(Number(row.agreement_id));
    }
    const roots: RoleTarget[] = [];
    for (const id of agreementIds) {
      const t = await rootAgreement(db, id, false);
      if (t && !roots.some((x) => x.id === t.id)) roots.push(t);
    }
    const r = await db.query(
      `SELECT c.id, c.condition_no, c.name, c.status, c.term_end, a.agreement_no
         FROM conditions c LEFT JOIN agreements a ON a.id = c.agreement_id
        WHERE (c.status = 'active' AND (a.id = ANY($1::bigint[]) OR a.parent_id = ANY($1::bigint[])))
           OR c.id = ANY($2::bigint[])
        ORDER BY a.agreement_no NULLS LAST, c.condition_no NULLS LAST, c.id`,
      [roots.map((x) => x.id), [...linkedIds]]);
    return {
      agreements: roots,
      conditions: (r.rows as Array<Record<string, any>>).map((c) => ({
        id: Number(c.id), conditionNo: str(c.condition_no), name: String(c.name ?? ""), status: String(c.status ?? ""),
        termEnd: dateStr(c.term_end), agreementNo: str(c.agreement_no), linked: linkedIds.has(Number(c.id))
      }))
    };
  }

  private async transact(fn: (client: Queryable) => Promise<RoleApplyOutcome>, commit: boolean): Promise<RoleApplyOutcome> {
    const client = await this.database.connect();
    let committed = false;
    try {
      await client.query("BEGIN");
      const out = await fn(client);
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

  private async cancelInside(client: Queryable, documentId: number, reason: string | null, actor: string): Promise<RoleApplyOutcome> {
    if (!(await hasRoleTable(client))) {
      throw new DomainError("DB_FORBIDDEN", "役割の台帳がありません。infra/v3/269_document_roles.sql を先に流してください");
    }
    const doc = await loadDocument(client, documentId);
    const role = await loadRole(client, documentId, "settlement");
    const out: RoleApplyOutcome = {
      role: role.role, roleLabel: roleBadge(role), documentNo: doc.documentNo,
      target: null, candidates: [], lines: [], warnings: [], result: null, refused: null, applied: false
    };
    const refuse = (why: string) => { out.refused = out.refused ?? why; return out; };
    if (!role.appliedAt) return refuse("この清算はまだ反映していません");
    const ref = ((await client.query(
      "SELECT applied_ref FROM document_roles WHERE document_id = $1 AND role = 'settlement'", [documentId])).rows[0] as any)?.applied_ref ?? {};
    const mode = String(ref.mode ?? role.params.settlement?.mode ?? "");
    if (mode !== "interim" && mode !== "final") {
      return refuse("取り消せるのは中間清算・最終清算だけです（未払金の清算で作り直した支払は、支払の画面で直してください）");
    }
    if (!(await hasSettlementTable(client))) return refuse("清算済みの線の台帳がありません（270）");
    const rows = (await client.query(
      `SELECT s.id, s.condition_id, s.through_on, s.adjustment_event_id, s.payment_id, s.amount,
              c.condition_no, c.name, c.closed_at, c.closed_reason,
              (SELECT d2.document_no FROM condition_settlements s2 JOIN conditions x2 ON x2.id = s2.condition_id
                 LEFT JOIN documents d2 ON d2.id = s2.document_id
                WHERE COALESCE(x2.series_id, x2.id) = COALESCE(c.series_id, c.id) AND s2.canceled_at IS NULL
                  AND s2.id <> s.id AND (s2.through_on > s.through_on OR (s2.through_on = s.through_on AND s2.id > s.id))
                ORDER BY s2.through_on DESC LIMIT 1) AS later_document_no,
              EXISTS (SELECT 1 FROM condition_settlements s3 JOIN conditions x3 ON x3.id = s3.condition_id
                       WHERE COALESCE(x3.series_id, x3.id) = COALESCE(c.series_id, c.id) AND s3.canceled_at IS NULL
                         AND s3.id <> s.id AND (s3.through_on > s.through_on OR (s3.through_on = s.through_on AND s3.id > s.id))) AS has_later
         FROM condition_settlements s JOIN conditions c ON c.id = s.condition_id
        WHERE s.document_id = $1 AND s.canceled_at IS NULL
        ORDER BY s.id
          FOR UPDATE OF s`, [documentId])).rows as any[];
    if (!rows.length) return refuse("取り消す清算済みの線がありません");
    const later = rows.filter((r) => r.has_later === true);
    if (later.length) {
      return refuse(`後の清算（${[...new Set(later.map((r) => r.later_document_no ?? "別の覚書"))].join("・")}）があります。後のものから順に取り消してください`);
    }
    const paymentIds = [...new Set(rows.map((r) => int(r.payment_id)).filter((x): x is number => x !== null))];
    const pays = paymentIds.length ? (await client.query(
      "SELECT id, payment_no, status, amount FROM payments WHERE id = ANY($1::bigint[])", [paymentIds])).rows as any[] : [];
    const paid = pays.filter((p) => p.status === "paid");
    if (paid.length) {
      return refuse(`清算金の支払 ${paid.map((p) => p.payment_no ?? `#${p.id}`).join("・")} は支払済みです。取り消すなら、先に支払の画面で支払済みを外してください`);
    }
    const source = `${doc.documentNo ?? `#${doc.id}`}${doc.title ? `「${doc.title}」` : ""}`;
    const what = mode === "final" ? "最終清算" : "中間清算";
    const yen = (n: number) => n.toLocaleString("ja-JP");
    const closedBy = (r: any) => Boolean(r.closed_at) && String(r.closed_reason ?? "").startsWith(`${source}による最終清算`);
    out.lines = rows.map((r) => ({
      label: `${str(r.condition_no) ?? `#${r.condition_id}`} ${String(r.name ?? "")}`.trim(),
      from: `${dateStr(r.through_on)} まで清算済み（清算金 ${yen(Number(r.amount ?? 0))}）`,
      to: "線を消す",
      note: [r.adjustment_event_id ? "調整の実績を取り消す" : null,
             mode === "final" ? (closedBy(r) ? "完了扱いを取り消す" : null) : null].filter(Boolean).join("・") || null
    }));
    for (const p of pays.filter((x) => x.status !== "canceled")) {
      out.warnings.push(`清算金の支払 ${p.payment_no ?? `#${p.id}`}（${yen(Number(p.amount))}）を取り消します`);
    }
    if (mode === "final") {
      const other = rows.filter((r) => r.closed_at && !closedBy(r));
      if (other.length) out.warnings.push(`条件 ${other.length} 本は別の理由で閉じているので、開け直しません`);
    }
    out.warnings.push("役割は「未反映」に戻ります。覚書の内容を直して、もう一度反映できます");

    const pinned = new PinnedDatabase(client);
    const why = reason ?? "（下見）";
    const reasonText = `${source}の${what}を取り消し：${why}`;
    try {
      const payments = new PaymentService(pinned);
      for (const p of pays.filter((x) => x.status !== "canceled")) await payments.cancel(Number(p.id), reasonText, actor);
      const events = new ConditionEventService(pinned);
      const voided: number[] = [];
      for (const r of rows) {
        const eventId = int(r.adjustment_event_id);
        if (!eventId) continue;
        const ev = (await client.query("SELECT condition_id, status FROM condition_events WHERE id = $1", [eventId])).rows[0] as any;
        if (!ev || ev.status !== "active") continue;
        await events.void(Number(ev.condition_id), eventId, reasonText, actor);
        voided.push(eventId);
      }
      await client.query(
        `UPDATE condition_settlements SET canceled_at = now(), canceled_by = $2, cancel_reason = $3
          WHERE document_id = $1 AND canceled_at IS NULL`, [documentId, actor, why]);
      const reopened: number[] = [];
      if (mode === "final") {
        const writes = new ConditionWriteService(pinned);
        for (const r of rows.filter(closedBy)) { await writes.reopen(Number(r.condition_id), actor); reopened.push(Number(r.condition_id)); }
      }
      out.result = { mode, canceledPayments: pays.filter((x) => x.status !== "canceled").map((p) => p.payment_no ?? `#${p.id}`),
                     voidedEvents: voided, reopened, conditions: rows.map((r) => Number(r.condition_id)) };
    } catch (error) {
      if (error instanceof DomainError && error.code !== "DB_FORBIDDEN") return refuse(error.message);
      throw error;
    }
    await client.query(
      `UPDATE document_roles SET applied_at = NULL, applied_by = NULL, applied_ref = NULL
        WHERE document_id = $1 AND role = 'settlement'`, [documentId]);
    await recordAudit(client, {
      actor, action: "document.role_cancel", targetType: "document", targetId: documentId,
      detail: { documentNo: doc.documentNo, role: "settlement", mode, reason: why, appliedAt: role.appliedAt,
                appliedRef: ref, result: out.result }
    });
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
    const settleMode = role.role === "settlement" ? role.params.settlement?.mode ?? null : null;
    if (role.role === "settlement" && !settleMode) return refuse("清算の型が入っていません。役割を直して清算の型を選んでください");
    if (!PHASE2.includes(role.role) && role.role !== "settlement") return refuse(`役割「${roleLabel(role.role)}」は記録だけです（台帳には反映しません）`);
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
    if (!out.target && !conditionsOnly && role.role !== "settlement") {
      return refuse(picked.candidates.length > 1
        ? "当てる契約が 1 本に決まりません。どの契約に当てるかを選んでください"
        : "当てる契約が見つかりません。文書を契約に繋ぐか、当てる契約を選んでください");
    }

    const pinned = new PinnedDatabase(client);
    const agreements = new AgreementService(pinned);
    const reason = reasonOf(doc, role);
    const conditionIds = role.params.conditionIds?.length ? role.params.conditionIds : linked.map((c) => c.id);

    try {
      if (role.role === "settlement") {
        const done = settleMode === "arrears"
          ? await this.arrears(client, pinned, doc, role, out, conditionIds, input, actor)
          : await this.settle(client, pinned, doc, role, out, conditionIds, actor);
        if (!done) return out;
      } else if (role.role === "termination") {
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

  /**
   * 中間清算・最終清算。基準日までの実績を 支払済み・未払（別に払う）・支払の無い実績 に分け、
   * 清算金との差を調整の実績で埋めて清算金の支払を 1 本立て、清算済みの線を引く。最終なら条件を閉じる。
   */
  private async settle(
    client: Queryable, pinned: PinnedDatabase, doc: DocHead, role: RoleRow, out: RoleApplyOutcome,
    conditionIds: number[], actor: string
  ): Promise<boolean> {
    if (!(await hasSettlementTable(client))) {
      throw new DomainError("DB_FORBIDDEN", "清算済みの線の台帳がありません。infra/v3/270_condition_settlements.sql を先に流してください");
    }
    const s = role.params.settlement!;
    const mode = s.mode === "final" ? "final" : "interim";
    if (mode === "final") {
      const term = (await client.query(
        "SELECT 1 FROM document_roles WHERE document_id = $1 AND role = 'termination' AND applied_at IS NULL", [doc.id])).rows[0];
      if (term) { out.refused = "この文書には未反映の「終了」があります。先に「終了」を反映してから、最終清算を反映してください"; return false; }
    }
    const heads = await settleHeads(client, await scopeConditions(client, conditionIds, out.target));
    const ids = heads.map((c) => c.id);
    const throughOn = s.throughOn ?? role.effectiveOn ?? null;
    const plan = planSettlement({
      mode, throughOn, amount: s.amount ?? null, amountBasis: s.amountBasis ?? "net",
      direction: s.direction ?? null, currency: s.currency ?? null,
      conditions: heads, events: await settleEvents(client, ids), schedules: await settleSchedules(client, ids)
    });
    out.settle = plan;
    out.warnings.push(...plan.warnings);
    const yen = (n: number) => n.toLocaleString("ja-JP");
    out.lines = plan.lines.map((l) => ({
      label: l.label,
      from: `実績 ${yen(l.recorded)}（支払済み ${yen(l.paid)}・未払 ${yen(l.unpaid)}・支払なし ${yen(l.unbilled)}）`,
      to: `清算金 ${yen(l.share)}`,
      note: [l.adjustment ? `調整 ${l.adjustment > 0 ? "+" : ""}${yen(l.adjustment)}` : null,
             l.openSchedules ? `予定 ${l.openSchedules} 回を清算済みに` : null].filter(Boolean).join("・") || null
    }));
    if (plan.refused) { out.refused = plan.refused; return false; }

    const source = `${doc.documentNo ?? `#${doc.id}`}${doc.title ? `「${doc.title}」` : ""}`;
    const what = mode === "final" ? "最終清算" : "中間清算";
    // 1. 清算金と台帳の差を、基準日付けの調整の実績で（条件ごと。按分した額との差）
    const adjustments: Array<{ conditionId: number; eventId: number; amount: number }> = [];
    for (const l of plan.lines) {
      if (!l.adjustment) continue;
      const r = await client.query(
        `INSERT INTO condition_events (condition_id, event_type, occurred_on, amount, note, created_by)
         VALUES ($1, 'adjustment', $2::date, $3, $4, $5) RETURNING id`,
        [l.conditionId, throughOn, l.adjustment, `${source}による${what}（清算金と台帳の差）`, actor]);
      const eventId = Number((r.rows[0] as { id: number }).id);
      adjustments.push({ conditionId: l.conditionId, eventId, amount: l.adjustment });
      await recordAudit(client, {
        actor, action: "condition.event_add", targetType: "condition", targetId: l.conditionId,
        detail: { eventId, eventType: "adjustment", occurredOn: throughOn, amount: l.adjustment,
                  settlement: { documentId: doc.id, documentNo: doc.documentNo, mode } }
      });
    }
    // 2. 清算金の支払（支払の無い実績と調整をまとめて 1 本。税・源泉・期日は実績から支払を立てる口に任せる）
    let payment: { paymentId: number; paymentNo: string | null } | null = null;
    if ((plan.amount ?? 0) > 0) {
      const eventIds = [...plan.lines.flatMap((l) => l.unbilledEventIds), ...adjustments.map((a) => a.eventId)];
      const payments = new PaymentService(pinned);
      const r = await payments.createFromEvents(eventIds, actor, s.dueOn ? { dueOn: s.dueOn } : {});
      payment = { paymentId: r.paymentId, paymentNo: r.paymentNo ?? null };
      await payments.amend(r.paymentId, { note: `${source}による${what}の清算金` }, `${source}による${what}`, actor);
    }
    // 3. 清算済みの線（条件ごと）
    for (const l of plan.lines) {
      await client.query(
        `INSERT INTO condition_settlements
           (condition_id, through_on, mode, document_id, document_no, adjustment_event_id, payment_id, amount, note, created_by)
         VALUES ($1, $2::date, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [l.conditionId, throughOn, mode, doc.id, doc.documentNo, adjustments.find((a) => a.conditionId === l.conditionId)?.eventId ?? null,
         payment?.paymentId ?? null, l.share, role.note, actor]);
    }
    // 4. 最終清算なら条件を閉じる（完了扱い。取り消しは条件の画面の「完了扱いを取り消す」）
    const closed: number[] = [];
    if (mode === "final") {
      const writes = new ConditionWriteService(pinned);
      for (const id of ids) { await writes.close(id, `${source}による最終清算（${throughOn}）`, actor); closed.push(id); }
    }
    out.result = {
      mode, throughOn, amount: plan.amount, currency: plan.currency, direction: plan.paymentDirection,
      paymentId: payment?.paymentId ?? null, paymentNo: payment?.paymentNo ?? null,
      adjustments, conditions: plan.lines.map((l) => ({ conditionId: l.conditionId, label: l.label, share: l.share,
                                                       unbilled: l.unbilled, unpaid: l.unpaid, openSchedules: l.openSchedules })),
      closed
    };
    return true;
  }

  /**
   * 未払金の清算。対象の条件（役割の条件 → 文書に繋いだ条件 → 当てる契約の条件）の未払を集め、
   * 画面で選んだ扱いで組み立て（arrears.ts）、支払の口で書く。断るときは out.refused を入れて false。
   */
  private async arrears(
    client: Queryable, pinned: PinnedDatabase, doc: DocHead, role: RoleRow, out: RoleApplyOutcome,
    conditionIds: number[], input: RoleApplyInput, actor: string
  ): Promise<boolean> {
    const ids = await scopeConditions(client, conditionIds, out.target);
    if (!ids.length) {
      out.refused = "清算する条件がありません。文書に条件を繋ぐか、当てる契約を選んでください";
      return false;
    }
    const s = role.params.settlement!;
    const settleOn = role.effectiveOn ?? todayTokyo();
    const options = {
      merge: input.settlement?.merge ?? s.merge ?? false,
      offset: input.settlement?.offset ?? s.offset ?? false,
      dueOn: input.settlement?.dueOn !== undefined ? input.settlement.dueOn ?? null : s.dueOn ?? null,
      settleOn
    };
    const items = await arrearsItems(client, pinned, ids, actor);
    const source = `${doc.documentNo ?? `#${doc.id}`}${doc.title ? `「${doc.title}」` : ""}`;
    const plan = planArrears(items, input.settlement?.items ?? s.items ?? [], {
      ...options, source,
      expected: s.amount === null || s.amount === undefined ? null
        : { signed: (s.direction === "in" ? -1 : 1) * s.amount, basis: s.amountBasis ?? "net" }
    });
    out.arrears = { ...plan, options };
    out.warnings.push(...plan.warnings);
    const yen = (n: number) => n.toLocaleString("ja-JP");
    const ACTION = { pay: "払う", reduce: "減額", waive: "免除" } as const;
    out.lines = plan.rows.map((r) => ({ label: `${r.paymentNo ? `${r.paymentNo} ` : ""}${r.label}`, from: yen(r.net), to: yen(r.payNet),
                                        note: `${ACTION[r.action]}（${r.direction === "out" ? "当社が払う" : "当社が受け取る"}）` }));
    if (plan.refused) { out.refused = plan.refused; return false; }

    const payments = new PaymentService(pinned);
    for (const c of plan.cancel) await payments.cancel(c.paymentId, c.why, actor);
    const created: Array<Record<string, unknown>> = [];
    for (const d of plan.create) {
      const r = await payments.createWithAllocations({
        direction: d.direction, partyId: d.partyId, currency: d.currency, net: d.net, tax: d.tax, withholding: d.withholding,
        basis: d.basis, dueOn: d.dueOn, allocations: d.allocations, note: d.note,
        detail: { documentId: doc.id, documentNo: doc.documentNo, role: "settlement", mode: "arrears", from: d.from }
      }, actor);
      if (d.paidOn) await payments.markPaid(r.paymentId, d.paidOn, actor);
      created.push({ paymentId: r.paymentId, paymentNo: r.paymentNo, direction: d.direction, net: d.net, tax: d.tax,
                     withholding: d.withholding, dueOn: d.dueOn, offsetPaidOn: d.paidOn });
    }
    for (const k of plan.keep) {
      if (k.amendDue) await payments.amend(k.paymentId, { dueOn: k.amendDue }, `${source}による清算（期日を揃える）`, actor);
    }
    out.result = {
      mode: "arrears", settleOn, merge: options.merge, offset: options.offset,
      items: plan.rows.map((r) => ({ key: r.key, action: r.action, net: r.net, payNet: r.payNet })),
      canceled: plan.cancel.map((c) => c.paymentNo ?? `#${c.paymentId}`),
      kept: plan.keep.map((k) => k.paymentNo ?? `#${k.paymentId}`),
      created, totals: plan.totals
    };
    return true;
  }
}

/** 清算の対象の条件：役割の条件 → 文書に繋いだ条件 → 当てる契約（と子の個別契約）の有効な条件。 */
async function scopeConditions(client: Queryable, conditionIds: number[], target: RoleTarget | null): Promise<number[]> {
  if (conditionIds.length || !target) return conditionIds;
  return ((await client.query(
    `SELECT c.id FROM conditions c JOIN agreements a ON a.id = c.agreement_id
      WHERE (a.id = $1 OR a.parent_id = $1) AND c.status = 'active' ORDER BY c.id`, [target.id])).rows as any[])
    .map((r) => Number(r.id));
}

/** 清算の対象の条件を、いま有効な版に寄せて読む（FOR UPDATE）。線もここで引く。 */
async function settleHeads(client: Queryable, conditionIds: number[]): Promise<SettleCondition[]> {
  if (!conditionIds.length) return [];
  const heads = ((await client.query(
    `SELECT DISTINCT COALESCE(
              (SELECT h.id FROM conditions h
                WHERE COALESCE(h.series_id, h.id) = COALESCE(c.series_id, c.id) AND h.status = 'active'
                ORDER BY h.id DESC LIMIT 1), c.id) AS id
       FROM conditions c WHERE c.id = ANY($1::bigint[])`, [conditionIds])).rows as any[]).map((r) => Number(r.id));
  const r = await client.query(
    `SELECT c.id, c.condition_no, c.name, c.direction, c.currency, c.counterparty_id, p.name AS party_name,
            c.term_end, c.status, c.closed_at,
            (SELECT max(s.through_on) FROM condition_settlements s JOIN conditions x ON x.id = s.condition_id
              WHERE COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id) AND s.canceled_at IS NULL) AS settled_through
       FROM conditions c LEFT JOIN parties p ON p.id = c.counterparty_id
      WHERE c.id = ANY($1::bigint[]) ORDER BY c.id
        FOR UPDATE OF c`, [heads]);
  return (r.rows as any[]).map((c) => ({
    id: Number(c.id), conditionNo: str(c.condition_no), name: String(c.name ?? ""),
    direction: c.direction === "out" ? "out" : "in", currency: String(c.currency ?? "JPY").trim(),
    partyId: int(c.counterparty_id), partyName: String(c.party_name ?? ""), termEnd: dateStr(c.term_end),
    status: String(c.status), closed: Boolean(c.closed_at), settledThrough: dateStr(c.settled_through)
  }));
}

/** 条件（改訂の全版）の有効な実績と、割り当てた支払の状態。行の条件は、いま有効な版に寄せる。 */
async function settleEvents(client: Queryable, heads: number[]): Promise<SettleEvent[]> {
  if (!heads.length) return [];
  const r = await client.query(
    `SELECT e.id, h.id AS head, e.occurred_on, e.amount, pay.status AS payment_status, pay.payment_no,
            starts_with(COALESCE(e.note, ''), $2) AS late
       FROM conditions h
       JOIN conditions x ON COALESCE(x.series_id, x.id) = COALESCE(h.series_id, h.id)
       JOIN condition_events e ON e.condition_id = x.id AND e.status = 'active' AND e.amount <> 0
       LEFT JOIN LATERAL (
         SELECT p.status, p.payment_no FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
          WHERE a.event_id = e.id AND p.status <> 'canceled' ORDER BY p.id DESC LIMIT 1) pay ON true
      WHERE h.id = ANY($1::bigint[])
      ORDER BY e.occurred_on, e.id`, [heads, LATE_MARK]);
  return (r.rows as any[]).map((e) => ({
    id: Number(e.id), conditionId: Number(e.head), occurredOn: dateStr(e.occurred_on) ?? "", amount: Number(e.amount),
    paymentStatus: e.payment_status === "paid" || e.payment_status === "planned" || e.payment_status === "approved" ? e.payment_status : null,
    paymentNo: str(e.payment_no), late: e.late === true
  }));
}

/** 条件（改訂の全版）の予定と、実績が付いたか。 */
async function settleSchedules(client: Queryable, heads: number[]): Promise<SettleSchedule[]> {
  if (!heads.length) return [];
  const r = await client.query(
    `SELECT s.id, h.id AS head, s.due_on, s.planned_amount,
            EXISTS (SELECT 1 FROM condition_events e WHERE e.schedule_id = s.id AND e.status = 'active') AS has_event
       FROM conditions h
       JOIN conditions x ON COALESCE(x.series_id, x.id) = COALESCE(h.series_id, h.id)
       JOIN condition_schedules s ON s.condition_id = x.id
      WHERE h.id = ANY($1::bigint[])`, [heads]);
  return (r.rows as any[]).map((x) => ({
    id: Number(x.id), conditionId: Number(x.head), dueOn: dateStr(x.due_on),
    plannedAmount: Number(x.planned_amount ?? 0), hasEvent: x.has_event === true
  }));
}

/**
 * 対象の条件（改訂の全版）の未払：立っている未払の支払と、支払の無い実績。
 * 実績だけの行は、実績から支払を立てる口（createFromEvents）を試しに走らせて戻し、税・源泉・期日を得る。
 */
async function arrearsItems(client: Queryable, pinned: PinnedDatabase, conditionIds: number[], actor: string): Promise<ArrearsItem[]> {
  const series = ((await client.query(
    `SELECT x.id FROM conditions x
      WHERE COALESCE(x.series_id, x.id) IN (SELECT COALESCE(series_id, id) FROM conditions WHERE id = ANY($1::bigint[]))`,
    [conditionIds])).rows as any[]).map((r) => Number(r.id));
  const inSet = new Set(series);
  const names = new Map<number, string>();
  const nameOf = async (id: number) => {
    if (!names.has(id)) {
      const c = (await client.query("SELECT condition_no, name FROM conditions WHERE id = $1", [id])).rows[0] as any;
      names.set(id, c ? `${c.condition_no ?? `#${id}`} ${c.name ?? ""}`.trim() : `#${id}`);
    }
    return names.get(id)!;
  };

  const items: ArrearsItem[] = [];
  const pays = await client.query(
    `SELECT p.id, p.payment_no, p.status, p.direction, p.party_id, pa.name AS party_name, p.currency, p.amount,
            p.tax_amount, p.withholding_amount, p.basis_received_on, p.due_on,
            (SELECT json_agg(json_build_object('conditionId', a.condition_id, 'eventId', a.event_id, 'amount', a.amount) ORDER BY a.id)
               FROM payment_allocations a WHERE a.payment_id = p.id) AS allocs
       FROM payments p JOIN parties pa ON pa.id = p.party_id
      WHERE p.status IN ('planned', 'approved')
        AND EXISTS (SELECT 1 FROM payment_allocations a WHERE a.payment_id = p.id AND a.condition_id = ANY($1::bigint[]))
      ORDER BY p.due_on NULLS LAST, p.id
        FOR UPDATE OF p`, [series]);
  for (const p of pays.rows as any[]) {
    const allocations = ((p.allocs ?? []) as any[]).map((a) => ({
      conditionId: Number(a.conditionId), eventId: a.eventId == null ? null : Number(a.eventId), amount: Number(a.amount) }));
    const net = Number(p.amount);
    const sum = allocations.reduce((a, b) => a + b.amount, 0);
    const locked = p.status === "approved" ? "承認済みの支払（振込の手配が進んでいるかもしれない）"
      : allocations.some((a) => !inSet.has(a.conditionId)) ? "清算の対象外の条件にも割り当てた支払"
      : sum !== net ? "割当の合計が支払の額と合わない支払" : null;
    const labels = [...new Set(await Promise.all(allocations.map((a) => nameOf(a.conditionId))))];
    items.push({
      key: `p:${p.id}`, kind: "payment", paymentId: Number(p.id), paymentNo: str(p.payment_no), eventId: null,
      label: labels.join("・"), partyId: Number(p.party_id), partyName: String(p.party_name ?? ""),
      direction: p.direction === "in" ? "in" : "out", currency: String(p.currency ?? "JPY"),
      net, tax: Number(p.tax_amount ?? 0), withholding: Number(p.withholding_amount ?? 0),
      basis: dateStr(p.basis_received_on), dueOn: dateStr(p.due_on), allocations, locked
    });
  }

  // 清算済みの線（中間・最終清算。270）より前の実績は、覚書で片付いている。未払に数えない。
  // ただし「清算後の追加」の印の付いた実績は数える（清算金に入っていない追加かもしれない）。
  const behindLine = (await hasSettlementTable(client))
    ? `
        AND (starts_with(COALESCE(e.note, ''), '${LATE_MARK}')
             OR NOT EXISTS (SELECT 1 FROM condition_settlements l JOIN conditions lx ON lx.id = l.condition_id
                             WHERE COALESCE(lx.series_id, lx.id) = COALESCE(c.series_id, c.id)
                               AND l.canceled_at IS NULL AND l.through_on >= e.occurred_on))`
    : "";
  const events = await client.query(
    `SELECT e.id, e.condition_id, e.occurred_on, e.period, e.amount, c.direction, c.currency, c.counterparty_id,
            pa.name AS party_name
       FROM condition_events e JOIN conditions c ON c.id = e.condition_id
       LEFT JOIN parties pa ON pa.id = c.counterparty_id
      WHERE e.condition_id = ANY($1::bigint[]) AND e.status = 'active' AND e.amount <> 0
        AND NOT EXISTS (SELECT 1 FROM payment_allocations a JOIN payments y ON y.id = a.payment_id
                         WHERE a.event_id = e.id AND y.status <> 'canceled')${behindLine}
      ORDER BY e.occurred_on, e.id`, [series]);
  const probe = new PaymentService(pinned);
  for (const e of events.rows as any[]) {
    const label = `${await nameOf(Number(e.condition_id))}（実績 ${dateStr(e.occurred_on) ?? ""}${e.period ? ` ${e.period}` : ""}）`;
    const base: ArrearsItem = {
      key: `e:${e.id}`, kind: "event", paymentId: null, paymentNo: null, eventId: Number(e.id), label,
      partyId: Number(e.counterparty_id ?? 0), partyName: String(e.party_name ?? ""),
      // 許諾（out）の条件の実績は入金、取得（in）の条件は支払（PaymentService と同じ向き）。
      direction: e.direction === "out" ? "in" : "out", currency: String(e.currency ?? "JPY"),
      net: Number(e.amount), tax: 0, withholding: 0, basis: null, dueOn: null,
      allocations: [{ conditionId: Number(e.condition_id), eventId: Number(e.id), amount: Number(e.amount) }]
    };
    // 試しに立てて戻す（税・源泉・期日は実績から支払を立てる口に任せる）。
    await client.query("SAVEPOINT arrears_probe");
    try {
      const r = await probe.createFromEvents([Number(e.id)], actor);
      const row = (await client.query(
        "SELECT amount, tax_amount, withholding_amount, basis_received_on, due_on FROM payments WHERE id = $1", [r.paymentId])).rows[0] as any;
      items.push({ ...base, net: Number(row.amount), tax: Number(row.tax_amount ?? 0), withholding: Number(row.withholding_amount ?? 0),
                   basis: dateStr(row.basis_received_on), dueOn: dateStr(row.due_on) });
    } catch (error) {
      items.push({ ...base, problem: `支払を立てられない実績（${(error as Error).message}）` });
    } finally {
      await client.query("ROLLBACK TO SAVEPOINT arrears_probe");
      await client.query("RELEASE SAVEPOINT arrears_probe");
    }
  }
  return items;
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
