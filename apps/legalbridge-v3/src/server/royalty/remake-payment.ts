import { dateStr, str, type Queryable } from "../core/db.js";

/**
 * 計算書を作り直したときの支払の立て直し。
 *
 * 作り直し（訂正版）は元の計算書を退かせて実績を新しい版へ移すが、支払は実績に割り当ててあるだけなので、
 * 元の計算書から立てた未払の支払は古い金額のまま残る。そのままだと誤った額で払ってしまい、新しい版からは
 * 二重払いの検査で立てられない。決定の直後に、未払（予定・承認済み）の支払を取り消して、新しい版の金額で
 * 立て直す。元に支払が無ければ何もしない（支払を立てるかどうかは人が決める）。支払済みはここに来ない
 * （作り直しの入口で止めている）。
 *
 * 相手を絞る：元の計算書の受取人（共著の取り分なら受取人、無ければ条件の相手先）への支払だけ。
 * 同じ実績に立っている代表・ほかの共著者の支払には触らない。
 */
export interface RemakePaymentResult {
  canceled: Array<{ paymentNo: string | null; amount: number; status: string }>;
  created: { paymentNo: string | null; amount: number; dueOn: string | null } | null;
  /** 取り消したあと、立て直せなかった理由（人が「支払を立てる」で立てる）。 */
  error: string | null;
}

export interface RemakePaymentDeps {
  cancel(paymentId: number, reason: string, actor: string): Promise<unknown>;
  createFromStatementDocument(documentId: number, actor: string, options?: { dueOn?: string | null }): Promise<unknown>;
}

/** 元の計算書（退かせた文書）から立っていた未払の支払。 */
export async function unpaidPaymentsOf(q: Queryable, oldDocumentIds: number[]):
  Promise<Array<{ id: number; paymentNo: string | null; amount: number; status: string; dueOn: string | null }>> {
  if (!oldDocumentIds.length) return [];
  const r = await q.query(
    `SELECT DISTINCT p.id, p.payment_no, p.amount, p.status, p.due_on
       FROM statements s
       JOIN conditions c ON c.id = s.condition_id
       JOIN statement_lines l ON l.statement_id = s.id AND l.event_id IS NOT NULL
       JOIN payment_allocations a ON a.event_id = l.event_id
       JOIN payments p ON p.id = a.payment_id
      WHERE s.document_id = ANY($1::bigint[])
        AND p.status IN ('planned', 'approved')
        AND p.party_id = COALESCE(s.payee_party_id, c.counterparty_id)
      ORDER BY p.id`, [oldDocumentIds]);
  return (r.rows as Array<Record<string, unknown>>).map((p) => ({
    id: Number(p.id), paymentNo: str(p.payment_no), amount: Number(p.amount ?? 0),
    status: String(p.status), dueOn: dateStr(p.due_on)
  }));
}

/** 紙に印字した支払期日があるか（あれば支払はその日。payments/service.ts と同じ見方）。 */
async function hasPrintedDueDate(q: Queryable, documentId: number): Promise<boolean> {
  const r = await q.query(
    `SELECT COALESCE(d.rendered_values ->> 'paymentDueDate', d.rendered_values ->> 'PAYMENT_DATE',
                     d.rendered_values ->> '支払期日') AS due_on
       FROM documents d WHERE d.id = $1`, [documentId]);
  return /^\d{4}-\d{2}-\d{2}$/.test(String((r.rows[0] as { due_on?: unknown } | undefined)?.due_on ?? ""));
}

export async function remakePayments(
  q: Queryable, payments: RemakePaymentDeps,
  input: { oldDocumentIds: number[]; newDocumentId: number; newDocumentNo: string | null }, actor: string
): Promise<RemakePaymentResult | null> {
  const old = await unpaidPaymentsOf(q, input.oldDocumentIds);
  if (!old.length) return null;
  const out: RemakePaymentResult = { canceled: [], created: null, error: null };
  try {
    for (const p of old) {
      await payments.cancel(p.id, `計算書 ${input.newDocumentNo ?? `#${input.newDocumentId}`} に作り直したため（自動で立て直し）`, actor);
      out.canceled.push({ paymentNo: p.paymentNo, amount: p.amount, status: p.status });
    }
    // 期日：新しい紙に印字した日があればそれ（紙と支払を揃える）。無ければ元の支払の期日（いちばん早い日）を引き継ぐ。
    const carried = old.map((p) => p.dueOn).filter((d): d is string => Boolean(d)).sort()[0] ?? null;
    const made = await payments.createFromStatementDocument(input.newDocumentId, actor,
      (await hasPrintedDueDate(q, input.newDocumentId)) || !carried ? {} : { dueOn: carried }) as Record<string, unknown>;
    out.created = { paymentNo: str(made.paymentNo), amount: Number(made.amount ?? 0), dueOn: dateStr(made.dueOn) };
  } catch (e) {
    out.error = e instanceof Error ? e.message : String(e);
  }
  return out;
}
