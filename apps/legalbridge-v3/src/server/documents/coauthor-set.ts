import type { Queryable } from "../core/db.js";
import { int, str } from "../core/db.js";
import { DomainError, translate } from "../core/errors.js";
import { TERMS_IMPORT_KINDS, TERMS_TEMPLATES } from "../conditions/contracts.js";
import { PUB_COAUTHOR_LICENSE_KEY, PUB_TITLES_ANNEX_HINT } from "./pub-terms.js";
import { listPartyTerms, repaperTermsPlan, termsDraftFor } from "../agreements/party-terms.js";

/**
 * 作品の画面から、共著者 1 人ずつの出版許諾契約書（共著用・別紙なし＝pub_coauthor_license）を起こす。
 *
 * 共著の作品は、条件の相手先が代表で、ほかの人は取り分（condition_shares, A-068）に入る。
 * 契約書は 1 人宛て：相手先その人なら相手先宛て、ほかの人は受取人宛て（manual_inputs._payeePartyId）。
 * 基本契約は要らない単体の契約書なので、合意（agreement）は付けない。
 *
 *   - 対象：IN の利用許諾で、出版の利用区分（紙・電子・再許諾）、有効か予約。取り分は系列でいちばん新しい組。
 *   - 出さない人：代表が分配する条件（distribution = representative）の取り分の人（計算書・支払は代表 1 件）、
 *     許諾者経由（221）の取り分の人（許諾者の計算書・条件書に入る）。
 *   - 同じ共著者の組の作品（シリーズなど）は「一緒に載せる作品」として出し、選べば 1 通に何作品も載せる。
 *     12 作品を超えるなら別紙形式の条件書のほうが読みやすい（PUB_TITLES_ANNEX_HINT）。
 *   - 既にその人宛ての条件書・契約書（決定済み・下書き）が載っている条件は外す。全部載っていれば作らない。
 *   - まき直し（repaper）：決定済みの旧い条件書・契約書（共著用でないもの）が載っている条件も、共著用の契約書に載せ直す。
 *     下書きの手入力に旧い文書の id（_repapers）を控え、特記事項に従前の合意を切り替える 1 行を入れる。
 *     旧い文書が「差し替え済み」に退くのは新しい契約書を決定した瞬間（issue-service）。条件明細がすべて
 *     新しい紙に載っている文書だけが退き、ほかの条件も載っている文書は残る。
 */

/** 特約事項の欄の名前（coauthor-license.ts の CA.special と同じ）。 */
const SPECIAL_FIELD = "特記事項";

export const PUB_SHARE_USAGES = ["pub_print", "pub_digital", "pub_sub_print", "pub_sub_digital"] as const;

export interface CoauthorDoc { id: number; documentNo: string | null; status: "issued" | "draft"; templateKey: string | null }

/** 条件 1 本 × 取り分の人 1 人。 */
export interface CoauthorShareRow {
  conditionId: number;
  conditionNo: string | null;
  workId: number;
  workTitle: string;
  usageType: string | null;
  counterpartyId: number;
  partyId: number;
  partyName: string;
  sharePpm: number | null;
  /** その人宛ての条件書・契約書（決定済み・下書き）。 */
  terms: CoauthorDoc[];
}

export interface WorkCoauthor {
  partyId: number;
  partyName: string;
  /** 条件の相手先（代表）その人か。 */
  isCounterparty: boolean;
  /** 紙の取り分（無ければ最初の条件の取り分）。 */
  sharePpm: number | null;
  conditionIds: number[];
  /** その人宛ての条件書が無い条件。 */
  missingConditionIds: number[];
  /** まき直せる条件：決定済みの旧い条件書・契約書（共著用でないもの）だけが載っている条件。 */
  repaperConditionIds: number[];
  terms: CoauthorDoc[];
}

export interface WorkCoauthorList {
  work: { id: number; title: string };
  coauthors: WorkCoauthor[];
  /** 代表が分配する条件があって、共著者宛ての契約書を出さないとき。 */
  representative: boolean;
  /** 同じ共著者の組の作品（一緒に載せられる）。 */
  siblings: Array<{ id: number; title: string }>;
  /** 共著用のひな形が登録済みか（未登録なら 282 を流す）。 */
  templateReady: boolean;
  rows: CoauthorShareRow[];
}

const LATEST_SHARES = `WITH cand AS (
         SELECT c.*, (SELECT max(cs.condition_id) FROM condition_shares cs
                        JOIN conditions x ON x.id = cs.condition_id
                       WHERE COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id)) AS share_condition_id
           FROM conditions c
          WHERE c.direction = 'in' AND c.kind = 'license' AND c.status IN ('active', 'scheduled')
            AND c.usage_type = ANY($2::text[]) AND c.work_id IS NOT NULL
       )`;

/** 作品（複数）の、共著者宛てに契約書を出せる取り分の行。 */
async function shareRows(db: Queryable, workIds: number[]): Promise<CoauthorShareRow[]> {
  if (!workIds.length) return [];
  const r = await db.query(
    `${LATEST_SHARES}
     SELECT c.id, c.condition_no, c.work_id, w.title AS work_title, c.usage_type, c.counterparty_id,
            s.party_id, p.name AS party_name, s.share_ppm,
            (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', d.id, 'documentNo', d.document_no, 'status', d.status,
                                                          'templateKey', t.template_key) ORDER BY d.id DESC), '[]'::jsonb)
               FROM documents d
               LEFT JOIN document_template_versions tv ON tv.id = d.template_version_id
               LEFT JOIN document_templates t ON t.id = tv.template_id
              WHERE d.status IN ('issued', 'draft')
                AND (t.template_key = ANY($3::text[]) OR d.manual_inputs->>'documentKind' = ANY($4::text[]))
                AND EXISTS (SELECT 1 FROM document_conditions dc JOIN conditions x ON x.id = dc.condition_id
                             WHERE dc.document_id = d.id AND COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id))
                AND COALESCE(CASE WHEN d.manual_inputs->>'_payeePartyId' ~ '^[0-9]+$'
                                  THEN (d.manual_inputs->>'_payeePartyId')::bigint END, c.counterparty_id) = s.party_id
            ) AS terms
       FROM cand c
       JOIN condition_shares s ON s.condition_id = c.share_condition_id
       JOIN parties p ON p.id = s.party_id
       JOIN works w ON w.id = c.work_id
      WHERE c.work_id = ANY($1::bigint[])
        AND COALESCE(to_jsonb(c) ->> 'distribution', 'direct') <> 'representative'
        AND NOT COALESCE((to_jsonb(s) ->> 'via_counterparty')::boolean, false)
      ORDER BY w.title, c.work_id, c.usage_type, c.id, s.party_id`,
    [workIds, [...PUB_SHARE_USAGES], TERMS_TEMPLATES, TERMS_IMPORT_KINDS]);
  return (r.rows as Array<Record<string, any>>).map((row) => ({
    conditionId: Number(row.id), conditionNo: str(row.condition_no), workId: Number(row.work_id),
    workTitle: String(row.work_title ?? ""), usageType: str(row.usage_type), counterpartyId: Number(row.counterparty_id),
    partyId: Number(row.party_id), partyName: String(row.party_name ?? ""), sharePpm: int(row.share_ppm),
    terms: (Array.isArray(row.terms) ? row.terms : []).map((d: Record<string, unknown>) => ({
      id: Number(d.id), documentNo: str(d.documentNo), status: d.status === "draft" ? "draft" as const : "issued" as const,
      templateKey: str(d.templateKey)
    }))
  }));
}

/** まき直せる条件か（純粋関数）：載っている文書がどれも決定済みで、共著用の契約書ではない。下書きがあればそれを先に片付ける。 */
export const repaperable = (terms: CoauthorDoc[]): boolean =>
  terms.length > 0 && terms.every((d) => d.status === "issued" && d.templateKey !== PUB_COAUTHOR_LICENSE_KEY);

/**
 * 開いている旧いひな形の下書きを捨てればまき直せる条件の、捨てる下書き（純粋関数）。
 * 共著用の契約書は（下書きも含めて）無く、下書きは旧いひな形のものだけ（差し替えで作った訂正版の下書き・
 * 違うひな形で作った下書き）。決定済みの紙が無く下書きだけの条件も入る（下書きのひな形を替える）。当てはまらなければ空。
 */
export const repaperBlockers = (terms: CoauthorDoc[]): CoauthorDoc[] =>
  terms.every((d) => d.templateKey !== PUB_COAUTHOR_LICENSE_KEY) ? terms.filter((d) => d.status === "draft") : [];

/** まき直しの下書きの特記事項に入れる 1 行（純粋関数）。従前の合意を本契約に切り替える（第25条第1項(2)）。 */
export function repaperClause(documentNos: string[]): string {
  const nos = documentNos.filter(Boolean).join("、");
  return `本契約は、甲乙間の従前の合意${nos ? `（${nos}）` : ""}のうち対象出版物に係る部分に代わるものとし、当該部分は本契約の締結日をもって本契約に切り替える。既に発生した債権債務は影響を受けない。`;
}

/** 取り分の行を人ごとにまとめる（純粋関数）。取り分が 2 人以上の作品だけが共著。 */
export function coauthorsOf(rows: CoauthorShareRow[]): WorkCoauthor[] {
  const perCondition = new Map<number, number>();
  for (const r of rows) perCondition.set(r.conditionId, (perCondition.get(r.conditionId) ?? 0) + 1);
  const shared = rows.filter((r) => (perCondition.get(r.conditionId) ?? 0) >= 2);
  const byParty = new Map<number, WorkCoauthor & { counterpartyOf: boolean[] }>();
  for (const r of shared) {
    const p = byParty.get(r.partyId) ?? { partyId: r.partyId, partyName: r.partyName, isCounterparty: false, sharePpm: null,
                                            conditionIds: [], missingConditionIds: [], repaperConditionIds: [], terms: [], counterpartyOf: [] };
    if (p.sharePpm === null || r.usageType === "pub_print") p.sharePpm = r.sharePpm;
    p.conditionIds.push(r.conditionId);
    p.counterpartyOf.push(r.counterpartyId === r.partyId);
    if (!r.terms.length) p.missingConditionIds.push(r.conditionId);
    else if (repaperable(r.terms)) p.repaperConditionIds.push(r.conditionId);
    for (const d of r.terms) if (!p.terms.some((x) => x.id === d.id)) p.terms.push(d);
    byParty.set(r.partyId, p);
  }
  return [...byParty.values()].map(({ counterpartyOf, ...p }) => ({ ...p, isCounterparty: counterpartyOf.every(Boolean) }))
    .sort((a, b) => Number(b.isCounterparty) - Number(a.isCounterparty) || a.partyName.localeCompare(b.partyName, "ja"));
}

/** 共著者 1 人の下書きの形（純粋関数）。載せる条件が無ければ null。 */
export function coauthorDraftFor(rows: CoauthorShareRow[], partyId: number, opts: { repaper?: boolean } = {}) {
  const mine = coauthorsOf(rows).find((p) => p.partyId === partyId);
  if (!mine) return null;
  const ids = opts.repaper ? [...mine.missingConditionIds, ...mine.repaperConditionIds] : mine.missingConditionIds;
  if (!ids.length) return null;
  const chosen = rows.filter((r) => r.partyId === partyId && ids.includes(r.conditionId));
  const payee = chosen.some((r) => r.counterpartyId !== partyId);
  // まき直す旧い文書（決定済み）。新しい契約書を決定したときに、条件明細がすべて載っているものが差し替え済みになる。
  const old = new Map<number, CoauthorDoc>();
  if (opts.repaper) {
    for (const r of chosen) if (mine.repaperConditionIds.includes(r.conditionId)) for (const d of r.terms) old.set(d.id, d);
  }
  const replaced = [...old.values()].sort((a, b) => a.id - b.id);
  return {
    templateKey: PUB_COAUTHOR_LICENSE_KEY,
    conditionIds: ids,
    // 相手先以外は受取人宛て（宛名・住所・口座が受取人になる）。単体の契約書なので合意は付けない。
    manualInputs: {
      ...(payee ? { _payeePartyId: partyId } : {}),
      ...(replaced.length ? { _repapers: replaced.map((d) => d.id),
                              [SPECIAL_FIELD]: repaperClause(replaced.map((d) => d.documentNo ?? "")) } : {})
    } as Record<string, unknown>,
    agreementId: null,
    works: new Set(chosen.map((r) => r.workId)).size,
    replaced
  };
}


export async function listWorkCoauthors(db: Queryable, workId: number): Promise<WorkCoauthorList | null> {
  try {
    const w = (await db.query("SELECT id, title FROM works WHERE id = $1", [workId])).rows[0] as any;
    if (!w) return null;
    const rows = await shareRows(db, [workId]);
    const coauthors = coauthorsOf(rows);
    const rep = (await db.query(
      `${LATEST_SHARES}
       SELECT EXISTS (SELECT 1 FROM cand c WHERE c.work_id = $1
                        AND COALESCE(to_jsonb(c) ->> 'distribution', 'direct') = 'representative'
                        AND c.share_condition_id IS NOT NULL) AS rep`,
      [workId, [...PUB_SHARE_USAGES]])).rows[0] as any;
    const ready = (await db.query(
      "SELECT EXISTS (SELECT 1 FROM document_templates WHERE template_key = $1 AND is_active AND current_version_id IS NOT NULL) AS ok",
      [PUB_COAUTHOR_LICENSE_KEY])).rows[0] as any;

    // 同じ共著者の組の作品：条件の取り分の人の組がこの作品と同じもの。
    let siblings: Array<{ id: number; title: string }> = [];
    const set = coauthors.map((p) => p.partyId).sort((a, b) => a - b);
    if (set.length >= 2) {
      const s = await db.query(
        `${LATEST_SHARES}
         SELECT DISTINCT w.id, w.title
           FROM cand c
           JOIN works w ON w.id = c.work_id
          WHERE c.work_id <> $1
            AND COALESCE(to_jsonb(c) ->> 'distribution', 'direct') <> 'representative'
            AND (SELECT array_agg(s.party_id ORDER BY s.party_id) FROM condition_shares s
                  WHERE s.condition_id = c.share_condition_id
                    AND NOT COALESCE((to_jsonb(s) ->> 'via_counterparty')::boolean, false)) = $3::bigint[]
          ORDER BY w.title, w.id LIMIT 60`,
        [workId, [...PUB_SHARE_USAGES], set]);
      siblings = (s.rows as any[]).map((x) => ({ id: Number(x.id), title: String(x.title ?? "") }));
    }
    return {
      work: { id: Number(w.id), title: String(w.title ?? "") },
      coauthors: set.length >= 2 ? coauthors : [],
      representative: rep?.rep === true,
      siblings,
      templateReady: ready?.ok === true,
      rows
    };
  } catch (error) { throw translate(error); }
}

/**
 * 選んだ作品（何作品でも）の、共著者 1 人宛ての共著用の契約書へのまき直しの下書きを作る（作品ごとの契約の確認から）。
 * 作品 1 点の画面（createCoauthorDrafts）と同じ形：その人宛ての紙が無い条件と、旧い条件書・契約書だけが載っている条件を
 * 1 通に載せ、旧い文書を控える（決定したときに、条件明細がすべて載っている旧い文書が差し替え済みになる）。
 */
export async function createRepaperDraft(
  db: Queryable,
  createDraft: (input: { templateKey: string; conditionIds: number[]; agreementId: number | null;
                         manualInputs: Record<string, unknown> }) => Promise<{ id: number }>,
  input: { partyId: number; workIds: number[]; /** まき直し先のひな形。空なら共著用の出版許諾契約書。 */ templateKey?: string | null },
  /** 開いている旧いひな形の下書き（差し替えの訂正版など）を捨ててからまき直すときに渡す。 */
  discardDraft?: (documentId: number) => Promise<unknown>
): Promise<{ documentId: number; works: number; replaced: Array<{ id: number; documentNo: string | null }>; discarded: number[]; notes: string[] }> {
  const target = input.templateKey || PUB_COAUTHOR_LICENSE_KEY;
  try {
    const ready = (await db.query(
      "SELECT EXISTS (SELECT 1 FROM document_templates WHERE template_key = $1 AND is_active AND current_version_id IS NOT NULL) AS ok",
      [target])).rows[0] as any;
    if (ready?.ok !== true) {
      throw new DomainError("VALIDATION", target === PUB_COAUTHOR_LICENSE_KEY
        ? "共著用の出版許諾契約書のひな形が未登録です（infra/v3/282_pub_coauthor_license.sql）" : `ひな形 ${target} が未登録です`);
    }
  } catch (error) { throw translate(error); }
  if (target !== PUB_COAUTHOR_LICENSE_KEY) {
    // 条件書のひな形へ：その人の出版の条件（相手先・共著の取り分）から、選んだ作品のぶんを 1 通に。
    const workIds = [...new Set(input.workIds)];
    let list = await listPartyTerms(db, input.partyId);
    if (!list) throw new DomainError("NOT_FOUND", "取引先が見つかりません");
    let plan = repaperTermsPlan(list, workIds, target);
    const discarded: number[] = [];
    if (discardDraft && plan.blockers.length) {
      for (const d of plan.blockers) { await discardDraft(d.id); discarded.push(d.id); }
      list = (await listPartyTerms(db, input.partyId))!;
      plan = repaperTermsPlan(list, workIds, target);
    }
    if (!plan.conditionIds.length || (!plan.replaced.length && !discarded.length)) {
      throw new DomainError("VALIDATION", "まき直す文書がありません（もうこのひな形の紙があるか、下書きが開いています）。一覧を読み直してください");
    }
    const draft = termsDraftFor(list, plan.conditionIds, target);
    const made = await createDraft({ templateKey: target, conditionIds: draft.conditionIds, agreementId: draft.agreementId,
                                     manualInputs: { ...draft.manualInputs,
                                                     ...(plan.replaced.length ? { _repapers: plan.replaced.map((d) => d.id) } : {}) } });
    const replaced = plan.replaced.map((d) => ({ ...d, status: "issued" as const }));
    return { documentId: made.id, works: draft.works, replaced: replaced.map((d) => ({ id: d.id, documentNo: d.documentNo })),
             discarded, notes: notes({ works: draft.works, replaced }) };
  }
  let rows = await shareRows(db, [...new Set(input.workIds)]);
  const discarded: number[] = [];
  if (discardDraft) {
    const drafts = new Set(rows.filter((r) => r.partyId === input.partyId).flatMap((r) => repaperBlockers(r.terms).map((d) => d.id)));
    for (const id of drafts) { await discardDraft(id); discarded.push(id); }
    if (discarded.length) rows = await shareRows(db, [...new Set(input.workIds)]);
  }
  const plan = coauthorDraftFor(rows, input.partyId, { repaper: true });
  // 旧い下書きを捨てたときは、退かせる決定済みの紙が無くてもよい（下書きのひな形を替えただけ）。
  if (!plan || (!plan.replaced.length && !discarded.length)) {
    throw new DomainError("VALIDATION", "まき直す文書がありません（共著用の契約書があるか、下書きが開いています）。一覧を読み直してください");
  }
  const made = await createDraft({ templateKey: plan.templateKey, conditionIds: plan.conditionIds,
                                   agreementId: plan.agreementId, manualInputs: plan.manualInputs });
  return { documentId: made.id, works: plan.works,
           replaced: plan.replaced.map((d) => ({ id: d.id, documentNo: d.documentNo })), discarded, notes: notes(plan) };
}

/** 作った下書きに添える注記（純粋関数）。 */
function notes(plan: { works: number; replaced: CoauthorDoc[] }): string[] {
  return [
    ...(plan.replaced.length ? [`決定すると ${plan.replaced.map((d) => d.documentNo ?? `#${d.id}`).join("・")} を差し替えます（ほかの条件も載っている文書は残ります）`] : []),
    ...(plan.works > PUB_TITLES_ANNEX_HINT ? [`${plan.works} 作品。別紙形式の条件書のほうが読みやすい数です`] : [])
  ];
}

export interface CoauthorDraftOutcome {
  partyId: number; partyName: string;
  status: "created" | "exists" | "error";
  documentId?: number;
  works?: number;
  message?: string;
}

/**
 * 共著者 1 人ずつ、共著用の契約書の下書きを作る。中身は文書の画面で直して決定する。
 * extraWorkIds は同じ共著者の組の作品（siblings）から選んだもの。1 人の失敗で他を止めない。
 */
export async function createCoauthorDrafts(
  db: Queryable,
  createDraft: (input: { templateKey: string; conditionIds: number[]; agreementId: number | null;
                         manualInputs: Record<string, unknown> }) => Promise<{ id: number }>,
  input: { workId: number; extraWorkIds?: number[]; partyIds?: number[]; repaper?: boolean }
): Promise<{ outcomes: CoauthorDraftOutcome[]; created: number }> {
  const list = await listWorkCoauthors(db, input.workId);
  if (!list) throw new DomainError("NOT_FOUND", "作品が見つかりません");
  if (!list.templateReady) {
    throw new DomainError("VALIDATION", "共著用の出版許諾契約書のひな形が未登録です（infra/v3/282_pub_coauthor_license.sql）");
  }
  if (!list.coauthors.length) throw new DomainError("VALIDATION", "この作品には契約書を出す共著者がいません");
  const allowed = new Set(list.siblings.map((s) => s.id));
  const extra = [...new Set(input.extraWorkIds ?? [])];
  const stray = extra.filter((id) => !allowed.has(id));
  if (stray.length) throw new DomainError("VALIDATION", "共著者の組が違う作品が入っています。一覧を読み直してください");
  const rows = extra.length ? await shareRows(db, [input.workId, ...extra]) : list.rows;
  const wanted = input.partyIds?.length ? new Set(input.partyIds) : null;
  const outcomes: CoauthorDraftOutcome[] = [];
  let created = 0;
  for (const p of list.coauthors) {
    if (wanted && !wanted.has(p.partyId)) continue;
    const plan = coauthorDraftFor(rows, p.partyId, { repaper: input.repaper === true });
    if (!plan) {
      outcomes.push({ partyId: p.partyId, partyName: p.partyName, status: "exists",
                      message: input.repaper ? "作り直す文書がありません（共著用の契約書があるか、下書きが開いています）" : "契約書・条件書があります" });
      continue;
    }
    try {
      const made = await createDraft({ templateKey: plan.templateKey, conditionIds: plan.conditionIds,
                                       agreementId: plan.agreementId, manualInputs: plan.manualInputs });
      created += 1;
      outcomes.push({ partyId: p.partyId, partyName: p.partyName, status: "created", documentId: made.id, works: plan.works,
                      ...(notes(plan).length ? { message: notes(plan).join("。") } : {}) });
    } catch (e) {
      outcomes.push({ partyId: p.partyId, partyName: p.partyName, status: "error", message: (e as Error).message });
    }
  }
  return { outcomes, created };
}
