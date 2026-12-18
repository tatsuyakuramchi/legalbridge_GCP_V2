import type { Queryable } from "../core/db.js";
import { int, str } from "../core/db.js";
import { translate } from "../core/errors.js";
import { TERMS_IMPORT_KINDS, TERMS_TEMPLATES } from "../conditions/contracts.js";
import { LICENSE_MASTER_V5_KEY } from "../documents/license-master-v5.js";
import { PUB_COAUTHOR_LICENSE_KEY } from "../documents/pub-terms.js";

/**
 * 作者（取引先）から出版の条件を並べ、条件書を作る（取引先⇔基本契約 › 条件から条件書を作る）。
 *
 * 作者の出版の条件は 2 通りある：
 *   - その人が相手先の条件（単独の作品）……… role = "own"
 *   - 共著の作品で、相手先は代表、その人は取り分に入っている条件（A-068）……… role = "share"
 * 契約の表（取引先⇔基本契約）は契約の相手先で集めるので、共著者を選んでも共著の作品は出なかった。
 * ここでは両方を並べ、その人宛ての条件書（受取人宛て・相手先宛て）が出ているかの印を付ける。
 * 条件書は 1 人宛て：共著の条件を選べば受取人宛て（manual_inputs._payeePartyId）の下書きにする。
 *
 *   - 対象：IN の利用許諾で、出版の利用区分（紙・電子・再許諾）、有効か予約（active / scheduled）
 *   - 取り分：系列でいちばん新しい組。代表が分配する条件（distribution = representative）の取り分の人は出さない
 *     （計算書・支払は代表 1 件なので、共著者宛ての条件書も出さない）。許諾者経由（221）の取り分の人も出さない
 *     （許諾者の計算書・条件書に入る）
 *   - 条件書：決定済みの条件書（出版条件書・個別利用許諾条件書・取り込んだ利用許諾契約書・覚書）と下書き。
 *     宛名（受取人。無ければ条件の相手先）がその人のものだけ数える（docs/royalty-shares.md §5.5 と同じ見方）
 */

export const PUB_TERMS_USAGES = ["pub_print", "pub_digital", "pub_sub_print", "pub_sub_digital"] as const;

export interface PartyTermsDoc { id: number; documentNo: string | null; status: "issued" | "draft"; templateKey: string | null }

export interface PartyTermsCondition {
  id: number;
  conditionNo: string | null;
  name: string;
  workId: number | null;
  workTitle: string | null;
  usageType: string | null;
  status: string;
  pricingModel: string | null;
  ratePpm: number | null;
  /** own：その人が相手先。share：共著の取り分（相手先は代表）。 */
  role: "own" | "share";
  counterpartyId: number;
  counterpartyName: string;
  /** その人の取り分（share のとき。own でも取り分があればその人の分）。 */
  sharePpm: number | null;
  /** 条件が載っている契約（共著なら代表との契約）。 */
  agreementId: number | null;
  agreementNo: string | null;
  /** その人宛ての条件書（決定済み・下書き）。新しい順。 */
  terms: PartyTermsDoc[];
}

export interface PartyTermsList {
  party: { id: number; name: string; kind: string | null };
  /** その人の基本契約（IN・有効・いちばん新しい締結済み）。条件書の下書きの基本契約に使う。 */
  master: { id: number; agreementNo: string | null; title: string; isV5: boolean } | null;
  conditions: PartyTermsCondition[];
}

/** 同じ人（名寄せで統合した取引先を含む）。 */
const SAME_PARTY = (col: string) => `${col} IN (SELECT r.party_id FROM v_party_resolved r
                     WHERE r.resolved_id = (SELECT resolved_id FROM v_party_resolved WHERE party_id = $1))`;

export async function listPartyTerms(db: Queryable, partyId: number): Promise<PartyTermsList | null> {
  try {
    const p = (await db.query("SELECT id, name, kind FROM parties WHERE id = $1", [partyId])).rows[0] as any;
    if (!p) return null;
    const m = (await db.query(
      `SELECT a.id, a.agreement_no, a.title,
              EXISTS (SELECT 1 FROM documents md
                        JOIN document_template_versions mv ON mv.id = md.template_version_id
                        JOIN document_templates mt ON mt.id = mv.template_id
                       WHERE md.agreement_id = a.id AND md.status <> 'void' AND mt.template_key = $2) AS v5
         FROM agreements a
        WHERE ${SAME_PARTY("a.counterparty_id")} AND COALESCE(a.kind, 'master') = 'master' AND a.direction = 'in'
          AND a.terminated_on IS NULL
        ORDER BY (a.status = 'executed') DESC, a.id DESC LIMIT 1`, [partyId, LICENSE_MASTER_V5_KEY])).rows[0] as any;

    const r = await db.query(
      `WITH cand AS (
         SELECT c.*, (SELECT max(cs.condition_id) FROM condition_shares cs
                        JOIN conditions x ON x.id = cs.condition_id
                       WHERE COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id)) AS share_condition_id
           FROM conditions c
          WHERE c.direction = 'in' AND c.kind = 'license' AND c.status IN ('active', 'scheduled')
            AND c.usage_type = ANY($2::text[])
       ), mine AS (
         SELECT c.id, 'own'::text AS role,
                (SELECT s.share_ppm FROM condition_shares s
                  WHERE s.condition_id = c.share_condition_id AND ${SAME_PARTY("s.party_id")} LIMIT 1) AS share_ppm
           FROM cand c
          WHERE ${SAME_PARTY("c.counterparty_id")}
         UNION ALL
         SELECT c.id, 'share', s.share_ppm
           FROM cand c
           JOIN condition_shares s ON s.condition_id = c.share_condition_id
          WHERE ${SAME_PARTY("s.party_id")} AND NOT (${SAME_PARTY("c.counterparty_id")})
            AND COALESCE(to_jsonb(c) ->> 'distribution', 'direct') <> 'representative'
            -- 許諾者経由（221）の人の分は許諾者の計算書・条件書に入る（その人宛ての条件書は作らない）。
            AND NOT COALESCE((to_jsonb(s) ->> 'via_counterparty')::boolean, false)
       )
       SELECT c.id, c.condition_no, c.name, c.work_id, w.title AS work_title, c.usage_type, c.status, c.pricing_model,
              c.rate_ppm, c.counterparty_id, cp.name AS counterparty_name, m.role, m.share_ppm,
              c.agreement_id, ag.agreement_no,
              (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', d.id, 'documentNo', d.document_no, 'status', d.status,
                                                            'templateKey', t.template_key) ORDER BY d.id DESC), '[]'::jsonb)
                 FROM documents d
                 LEFT JOIN document_template_versions tv ON tv.id = d.template_version_id
                 LEFT JOIN document_templates t ON t.id = tv.template_id
                WHERE d.status IN ('issued', 'draft')
                  AND (t.template_key = ANY($3::text[]) OR d.manual_inputs->>'documentKind' = ANY($4::text[]))
                  AND EXISTS (SELECT 1 FROM document_conditions dc JOIN conditions x ON x.id = dc.condition_id
                               WHERE dc.document_id = d.id AND COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id))
                  AND ${SAME_PARTY(`COALESCE(CASE WHEN d.manual_inputs->>'_payeePartyId' ~ '^[0-9]+$'
                                                  THEN (d.manual_inputs->>'_payeePartyId')::bigint END, c.counterparty_id)`)}
              ) AS terms
         FROM mine m
         JOIN conditions c ON c.id = m.id
         JOIN parties cp ON cp.id = c.counterparty_id
         LEFT JOIN works w ON w.id = c.work_id
         LEFT JOIN agreements ag ON ag.id = c.agreement_id
        ORDER BY w.title NULLS LAST, c.work_id NULLS LAST, c.usage_type, c.id`,
      [partyId, [...PUB_TERMS_USAGES], TERMS_TEMPLATES, TERMS_IMPORT_KINDS]);

    const conditions = (r.rows as Array<Record<string, any>>).map((row): PartyTermsCondition => ({
      id: Number(row.id), conditionNo: str(row.condition_no), name: String(row.name ?? ""),
      workId: int(row.work_id), workTitle: str(row.work_title), usageType: str(row.usage_type), status: String(row.status ?? ""),
      pricingModel: str(row.pricing_model), ratePpm: int(row.rate_ppm),
      role: row.role === "share" ? "share" : "own",
      counterpartyId: Number(row.counterparty_id), counterpartyName: String(row.counterparty_name ?? ""),
      sharePpm: int(row.share_ppm),
      agreementId: int(row.agreement_id), agreementNo: str(row.agreement_no),
      terms: (Array.isArray(row.terms) ? row.terms : []).map((d: Record<string, unknown>) => ({
        id: Number(d.id), documentNo: str(d.documentNo), status: d.status === "draft" ? "draft" as const : "issued" as const,
        templateKey: str(d.templateKey)
      }))
    }));
    return {
      party: { id: Number(p.id), name: String(p.name ?? ""), kind: str(p.kind) },
      master: m ? { id: Number(m.id), agreementNo: str(m.agreement_no), title: String(m.title ?? ""), isV5: m.v5 === true } : null,
      conditions
    };
  } catch (error) { throw translate(error); }
}

/**
 * 選んだ条件で作る条件書の下書きの形（純粋関数）。共著の条件（share）が 1 本でもあれば受取人宛て。
 * 基本契約はその人のもの：受取人宛てなら決定で立つ受取人との合意の親。相手先宛ては、選んだ条件が
 * どれも契約に載っていないときだけ（載っていれば、これまでどおり条件の契約から決める）。
 */
export function termsDraftFor(list: Pick<PartyTermsList, "party" | "master" | "conditions">, conditionIds: number[],
                              templateKey?: string | null) {
  const chosen = list.conditions.filter((c) => conditionIds.includes(c.id));
  const payee = chosen.some((c) => c.role === "share");
  const works = new Set(chosen.map((c) => c.workId ?? `c${c.id}`)).size;
  // 共著用の出版許諾契約書は基本契約の要らない単体の契約書。合意（基本契約）は付けない。
  const standalone = templateKey === PUB_COAUTHOR_LICENSE_KEY;
  return {
    conditionIds: chosen.map((c) => c.id),
    manualInputs: payee ? { _payeePartyId: list.party.id } : {},
    agreementId: standalone ? null
      : payee || chosen.every((c) => c.agreementId === null) ? list.master?.id ?? null : null,
    payee,
    works
  };
}

/**
 * 選んだ作品の条件書・契約書を、別の条件書のひな形にまき直す形（純粋関数。作品ごとの契約の確認から）。
 * 載せる条件：選んだ作品のその人の条件のうち、決定済みの紙がまき直し先と違うひな形のもの（replaced が退く）と、紙の無い条件。
 * もうまき直し先のひな形の紙（決定済み・下書き）がある条件は載せない。
 * 違うひな形の下書きが開いている条件（差し替えの訂正版・違うひな形で作った下書き）は載せず、その下書きを blockers に出す
 * （先に捨てて読み直せば、紙の無い条件として載る＝下書きのひな形を替える）。
 */
export function repaperTermsPlan(list: Pick<PartyTermsList, "conditions">, workIds: number[], templateKey: string) {
  const mine = list.conditions.filter((c) => c.workId !== null && workIds.includes(c.workId));
  const old = (c: PartyTermsCondition) => c.terms.filter((d) => d.status === "issued" && d.templateKey !== templateKey);
  const blockers = new Map<number, PartyTermsDoc>();
  const replaced = new Map<number, PartyTermsDoc>();
  const conditionIds: number[] = [];
  for (const c of mine) {
    if (c.terms.some((d) => d.templateKey === templateKey)) continue;
    const drafts = c.terms.filter((d) => d.status === "draft");
    if (drafts.length) { for (const d of drafts) blockers.set(d.id, d); continue; }
    conditionIds.push(c.id);
    for (const d of old(c)) replaced.set(d.id, d);
  }
  return { conditionIds, replaced: [...replaced.values()].sort((a, b) => a.id - b.id), blockers: [...blockers.values()] };
}

/**
 * その人の出版の条件をすべて 1 通にまとめる形（純粋関数。取引先 › 作る・送る の「すべて 1 通にまとめる」）。
 * 共著の取り分の条件も、その人が相手先の条件も一緒に載せる。今ある決定済みの紙（ひな形を問わない）は replaced
 * （まとめた紙を決定したときに退く）。開いている下書きは blockers（先に捨てる。捨てるまでその条件は載せない）。
 * already：もう 1 通（まとめ先のひな形）に全部載っていて、することが無い。
 * 退くのは、条件明細がすべてまとめた紙に載った文書だけ（決定のときに確かめる）。一部の条件だけを選んだ文書は残る。
 */
export function bundleTermsPlan(all: Pick<PartyTermsList, "conditions">, templateKey: string, only?: number[] | null) {
  // 条件を選んだときは、選んだ条件だけを載せる（選ばなかった条件の紙は残る。例：共著用の契約書を残す）。
  const list = { conditions: only ? all.conditions.filter((c) => only.includes(c.id)) : all.conditions };
  const blockers = new Map<number, PartyTermsDoc>();
  const replaced = new Map<number, PartyTermsDoc>();
  const conditionIds: number[] = [];
  for (const c of list.conditions) {
    const drafts = c.terms.filter((d) => d.status === "draft");
    for (const d of drafts) blockers.set(d.id, d);
    for (const d of c.terms) if (d.status === "issued") replaced.set(d.id, d);
    if (!drafts.length) conditionIds.push(c.id);
  }
  const olds = [...replaced.values()].sort((a, b) => a.id - b.id);
  const already = blockers.size === 0 && olds.length === 1 && olds[0]!.templateKey === templateKey
    && list.conditions.every((c) => c.terms.some((d) => d.id === olds[0]!.id));
  return {
    conditionIds, replaced: olds, blockers: [...blockers.values()].sort((a, b) => a.id - b.id), already,
    conditions: list.conditions.length,
    works: new Set(list.conditions.map((c) => c.workId ?? `c${c.id}`)).size,
    shared: list.conditions.filter((c) => c.role === "share").length,
    coauthored: list.conditions.length > 0 && list.conditions.every((c) => c.role === "share" || c.sharePpm !== null)
  };
}
