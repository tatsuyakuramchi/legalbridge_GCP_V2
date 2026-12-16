import { int, str, type Queryable } from "../core/db.js";
import { TERMS_IMPORT_KINDS, TERMS_TEMPLATES } from "../conditions/contracts.js";

/**
 * 同じ条件に、生きた条件書・契約書が 2 通以上付いているものを見つけて、片方を退かせる。
 *
 * 条件書（PUBT）を出したあとで共著用の契約書（PUBL）を出し、まき直しを選ばなかったときなど、
 * 同じ人宛て・同じ条件の紙が 2 通とも「決定済み」のまま残る。どちらが効いているのかが画面から読めない。
 *
 * ★ 機械は決めない
 * 覚書のように、元の契約書と並んで効く紙もある。ここは並べて見せるだけで、退かせるのは人が選んだときだけ。
 * 退かせられるのは、その紙の条件明細（改訂の系列で見る）がすべて残す紙に載っているものだけ
 * （載っていない条件があれば、その条件の紙が無くなる）。
 */

export interface OverlapDoc {
  id: number;
  documentNo: string | null;
  templateKey: string | null;
  label: string | null;
  issuedAt: string | null;
  sentAt: string | null;
  /** 宛先（受取人。無ければ条件の相手先）。 */
  partyId: number | null;
  partyName: string | null;
  /** 載っている生きた条件明細（改訂の系列の id）。 */
  series: number[];
  conditions: Array<{ id: number; conditionNo: string | null; name: string; workTitle: string | null; series: number }>;
}

export interface OverlapGroup {
  key: string;
  partyId: number | null;
  partyName: string | null;
  /** 重なっている条件明細（2 通以上に載っているもの）。 */
  shared: Array<{ id: number; conditionNo: string | null; name: string; workTitle: string | null }>;
  /** 新しい順。 */
  documents: OverlapDoc[];
}

export const RETIRE_REASON = (keepNo: string | null) => `同じ条件の文書${keepNo ? ` ${keepNo} ` : ""}に一本化した`;

/** 同じ宛先 × 同じ条件（系列）に 2 通以上ある文書を、文書の組ごとにまとめる（純粋関数）。 */
export function overlapGroups(docs: OverlapDoc[]): OverlapGroup[] {
  const bySlot = new Map<string, OverlapDoc[]>();
  for (const d of docs) {
    for (const s of new Set(d.series)) {
      const k = `${d.partyId ?? 0}:${s}`;
      bySlot.set(k, [...(bySlot.get(k) ?? []), d]);
    }
  }
  const groups = new Map<string, OverlapGroup>();
  for (const [slot, list] of bySlot) {
    if (list.length < 2) continue;
    const series = Number(slot.split(":")[1]);
    const sorted = [...list].sort((a, b) => String(b.issuedAt ?? "").localeCompare(String(a.issuedAt ?? "")) || b.id - a.id);
    const key = [...sorted.map((d) => d.id)].sort((a, b) => a - b).join("-");
    const g = groups.get(key) ?? { key, partyId: sorted[0]!.partyId, partyName: sorted[0]!.partyName, shared: [], documents: sorted };
    const c = sorted[0]!.conditions.find((x) => x.series === series);
    if (c && !g.shared.some((x) => x.id === c.id)) g.shared.push({ id: c.id, conditionNo: c.conditionNo, name: c.name, workTitle: c.workTitle });
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => String(a.partyName ?? "").localeCompare(String(b.partyName ?? ""), "ja") || a.key.localeCompare(b.key));
}

/** 退かせられない理由（純粋関数）。keep を残して drop を退かせるとき。 */
export function retireBlockers(keep: Pick<OverlapDoc, "id" | "partyId" | "series">, drop: Pick<OverlapDoc, "id" | "partyId" | "series">): string[] {
  const out: string[] = [];
  if (keep.id === drop.id) out.push("残す文書と同じ文書です");
  if ((keep.partyId ?? 0) !== (drop.partyId ?? 0)) out.push("宛先が違う文書は一本化できません");
  const have = new Set(keep.series);
  if (!drop.series.some((s) => have.has(s))) out.push("残す文書と同じ条件が載っていません");
  else if (drop.series.some((s) => !have.has(s))) out.push("残す文書に載っていない条件があります（退かせると、その条件の文書が無くなります）");
  return out;
}

/**
 * 決定済みの条件書・契約書と、載っている生きた条件明細。ids を渡せばその文書だけ。
 * 宛先は受取人（_payeePartyId）、無ければ条件の相手先。
 */
export async function loadOverlapDocs(db: Queryable, ids: number[] | null = null): Promise<OverlapDoc[]> {
  const r = await db.query(
    `SELECT d.id, d.document_no, d.issued_at, t.template_key,
            COALESCE(t.label, d.manual_inputs->>'documentKind') AS label,
            snd.sent_at, pt.id AS party_id, pt.name AS party_name,
            (SELECT json_agg(json_build_object('id', c.id, 'conditionNo', c.condition_no, 'name', c.name,
                                               'workTitle', w.title, 'series', COALESCE(c.series_id, c.id)) ORDER BY dc.line_no)
               FROM document_conditions dc JOIN conditions c ON c.id = dc.condition_id
               LEFT JOIN works w ON w.id = c.work_id
              WHERE dc.document_id = d.id AND c.status <> 'void') AS conditions
       FROM documents d
       LEFT JOIN document_template_versions tv ON tv.id = d.template_version_id
       LEFT JOIN document_templates t ON t.id = tv.template_id
       LEFT JOIN parties pt ON pt.id = COALESCE(
              CASE WHEN d.manual_inputs->>'_payeePartyId' ~ '^[0-9]+$' THEN (d.manual_inputs->>'_payeePartyId')::bigint END,
              (SELECT min(c.counterparty_id) FROM document_conditions dc JOIN conditions c ON c.id = dc.condition_id
                WHERE dc.document_id = d.id))
       LEFT JOIN LATERAL (SELECT dv.sent_at FROM document_delivery(d.id) dv) snd ON true
      WHERE d.status = 'issued' AND NOT COALESCE(d.inbound, false)
        AND (t.template_key = ANY($1::text[]) OR d.manual_inputs->>'documentKind' = ANY($2::text[]))
        AND ($3::bigint[] IS NULL OR d.id = ANY($3::bigint[]))
      ORDER BY d.id`, [TERMS_TEMPLATES, TERMS_IMPORT_KINDS, ids]);
  return (r.rows as Array<Record<string, any>>).map((x) => {
    const conditions = (Array.isArray(x.conditions) ? x.conditions : []).map((c: any) => ({
      id: Number(c.id), conditionNo: str(c.conditionNo), name: String(c.name ?? ""), workTitle: str(c.workTitle), series: Number(c.series)
    }));
    return {
      id: Number(x.id), documentNo: str(x.document_no), templateKey: str(x.template_key), label: str(x.label),
      issuedAt: x.issued_at ? new Date(String(x.issued_at)).toISOString() : null,
      sentAt: x.sent_at ? new Date(String(x.sent_at)).toISOString() : null,
      partyId: int(x.party_id), partyName: str(x.party_name),
      series: [...new Set<number>(conditions.map((c: { series: number }) => c.series))], conditions
    };
  });
}
