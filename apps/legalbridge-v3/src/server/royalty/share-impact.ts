import type { Queryable } from "../core/db.js";
import { int, str } from "../core/db.js";
import { translate } from "../core/errors.js";
import { TERMS_TEMPLATES } from "../conditions/contracts.js";
import { PUB_STATEMENT_KEY, STATEMENT_KEY } from "./statement-issue.js";

/**
 * 共著の取り分を変えたときに影響する、決定済みの文書（A-068。docs/royalty-shares.md §3.3）。
 *
 * 取り分は条件の系列でいちばん新しい組を読むので、変えるとその場で計算と紙の表示が新しい割合になる。
 * 一方、決定済みの条件書（共著者宛て・代表宛ての備考の取り分）と計算書は、決定のときの割合で刷ってある。
 * 書き換える前に何が古くなるかを出し、条件書は訂正版で出し直せるようにする。
 *   - 条件書：決定済み（差し替え前の版は除く）の出版・個別の利用許諾条件書で、系列の条件が載っているもの。
 *     取り込んだ契約書（紙）は出し直せないので出さない。
 *   - 計算書：決定済みの利用許諾計算書。額は変わらない（出し直すと新しい割合で計算する）ことを知らせるだけ。
 */

export interface ShareImpactDoc {
  id: number;
  documentNo: string | null;
  /** 宛名（受取人宛てなら受取人、無ければ 1 本目の条件の相手先）。 */
  addressee: string | null;
  /** 受取人宛て（共著者宛て）か。 */
  payee: boolean;
  issuedAt: string | null;
  /** もう作ってある訂正版の下書き（あればそれを開く。2 枚目を作らない）。 */
  draftId: number | null;
}

export interface ShareImpact { terms: ShareImpactDoc[]; statements: ShareImpactDoc[] }

export const EMPTY_SHARE_IMPACT: ShareImpact = { terms: [], statements: [] };

export async function shareImpact(db: Queryable, conditionIds: number[]): Promise<ShareImpact> {
  const ids = [...new Set(conditionIds.filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length) return { terms: [], statements: [] };
  try {
    const r = await db.query(
      `WITH series AS (
         SELECT DISTINCT COALESCE(c.series_id, c.id) AS sid FROM conditions c WHERE c.id = ANY($1::bigint[])
       )
       SELECT d.id, d.document_no, d.issued_at, t.template_key,
              (SELECT max(x.id) FROM documents x WHERE x.supersedes_id = d.id AND x.status = 'draft') AS draft_id,
              (d.manual_inputs->>'_payeePartyId' ~ '^[0-9]+$') AS payee,
              COALESCE(pp.name,
                       (SELECT cp.name FROM document_conditions dc0 JOIN conditions c0 ON c0.id = dc0.condition_id
                          JOIN parties cp ON cp.id = c0.counterparty_id
                         WHERE dc0.document_id = d.id ORDER BY dc0.line_no LIMIT 1)) AS addressee
         FROM documents d
         JOIN document_template_versions tv ON tv.id = d.template_version_id
         JOIN document_templates t ON t.id = tv.template_id
         LEFT JOIN parties pp ON d.manual_inputs->>'_payeePartyId' ~ '^[0-9]+$'
                             AND pp.id = (d.manual_inputs->>'_payeePartyId')::bigint
        WHERE d.status = 'issued'
          AND (t.template_key = ANY($2::text[]) OR t.template_key = ANY($3::text[]))
          AND EXISTS (SELECT 1 FROM document_conditions dc JOIN conditions x ON x.id = dc.condition_id
                       WHERE dc.document_id = d.id AND COALESCE(x.series_id, x.id) IN (SELECT sid FROM series))
        ORDER BY d.issued_at DESC NULLS LAST, d.id DESC`,
      [ids, TERMS_TEMPLATES, [STATEMENT_KEY, PUB_STATEMENT_KEY]]);
    const out: ShareImpact = { terms: [], statements: [] };
    for (const row of r.rows as Array<Record<string, any>>) {
      const doc: ShareImpactDoc = {
        id: Number(row.id), documentNo: str(row.document_no), addressee: str(row.addressee), payee: row.payee === true,
        issuedAt: row.issued_at ? new Date(String(row.issued_at)).toISOString() : null,
        draftId: int(row.draft_id)
      };
      (TERMS_TEMPLATES.includes(String(row.template_key)) ? out.terms : out.statements).push(doc);
    }
    return out;
  } catch (error) { throw translate(error); }
}

/** 同じ作品の料率の許諾条件（「ほかの条件にも同じ按分を入れる」で書き換わる条件）。 */
export async function workRateConditionIds(db: Queryable, conditionId: number): Promise<number[]> {
  const r = await db.query(
    `SELECT c.id FROM conditions c
      WHERE c.work_id = (SELECT work_id FROM conditions WHERE id = $1)
        AND c.direction = 'in' AND c.kind = 'license' AND c.pricing_model = 'revenue_rate'
        AND c.status IN ('active', 'scheduled')`, [conditionId]);
  return (r.rows as Array<{ id: unknown }>).map((x) => int(x.id)).filter((v): v is number => v !== null);
}
