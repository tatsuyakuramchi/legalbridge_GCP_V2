import type { Transactable } from "../core/db.js";
import { partRoleOf } from "../core/part-role.js";
import { dateStr, int, str } from "../core/db.js";
import { translate } from "../core/errors.js";
import type { RightsEnvelope, ScopeType } from "../core/model.js";
import { renewalOf } from "../conditions/renewal.js";
import { categoryOf } from "./rights-matrix-overview.js";

/**
 * 取引先で作品を引く条件（作品台帳の検索キー）。作品に付いた生きた条件の相手先（作者・許諾先）、
 * 共著の取り分の権利者、刊行物・製品の版元・販売元のどれかが、名前・カナ・取引先コード・別名に当たる作品。
 * withEditions = false は刊行物の台帳（193）の無い DB 用。
 *
 * 当たる取引先を先に 1 回だけ求め（pm_hit）、その取引先を指す作品の集合に w.id が入るかで判定する。
 * 作品の行ごとに取引先を舐め直す形（作品 × 取引先 × ILIKE）だと、本番の件数では 1 回の検索が
 * 数秒かかり、接続プールを塞いで無関係な要求まで 5 秒待ちで落ちた。
 */
const partyMatchSql = (w: string, withEditions: boolean) => `${w}.id IN (
    WITH pm_hit AS (
      SELECT pm.id FROM parties pm
       WHERE pm.status <> 'merged'
         AND (pm.name ILIKE '%' || $1 || '%' OR COALESCE(pm.name_kana, '') ILIKE '%' || $1 || '%'
              OR COALESCE(pm.party_code, '') ILIKE '%' || $1 || '%'
              OR EXISTS (SELECT 1 FROM unnest(COALESCE(pm.aliases, '{}'::text[])) a WHERE a ILIKE '%' || $1 || '%'))
    )
    SELECT cm.work_id FROM conditions cm
     WHERE cm.work_id IS NOT NULL AND cm.status <> 'void' AND cm.counterparty_id IN (SELECT id FROM pm_hit)
    UNION
    SELECT cs.work_id FROM condition_shares sm JOIN conditions cs ON cs.id = sm.condition_id
     WHERE cs.work_id IS NOT NULL AND cs.status <> 'void' AND sm.party_id IN (SELECT id FROM pm_hit)
    ${withEditions ? `UNION
    SELECT em.work_id FROM work_editions em
     WHERE em.status = 'active' AND em.publisher_party_id IN (SELECT id FROM pm_hit)` : ""})`;

/** 刊行物の台帳（193）の無い DB では、刊行物の版元を除いて引き直す。 */
async function withEditionsFallback<T>(run: (withEditions: boolean) => Promise<T>): Promise<T> {
  try { return await run(true); }
  catch (error) {
    if ((error as { code?: string })?.code === "42P01" && /work_editions/.test(String((error as Error).message))) return run(false);
    throw error;
  }
}

export class WorkRepository {
  constructor(private readonly database: Transactable) {}

  async list(keyword = "", limit = 200) {
    try {
      const r = await withEditionsFallback((ed) => this.database.query(
        `SELECT id, work_code, title, kind, status FROM works w
          WHERE ($1 = '' OR title ILIKE '%' || $1 || '%' OR COALESCE(work_code,'') ILIKE '%' || $1 || '%'
                 OR ${partyMatchSql("w", ed)})
          ORDER BY work_code NULLS LAST, id
          LIMIT $2`,
        [keyword.trim(), Math.min(Math.max(limit, 1), 500)]
      ));
      return r.rows.map((w) => ({
        id: Number(w.id), workCode: str(w.work_code), title: String(w.title),
        kind: String(w.kind), status: String(w.status)
      }));
    } catch (error) { throw translate(error); }
  }

  /** 作品の権利包絡。スカラー次元はビュー、範囲次元は積を取るビューから読む。 */
  async envelope(workId: number): Promise<RightsEnvelope | null> {
    try {
      const [scalar, scopes, terms] = await Promise.all([
        this.database.query(
          `SELECT work_id, work_code, title, acquired_count, term_limit, term_limited_by,
                  exclusivity_limit, exclusivity_limited_by, sublicensable, sublicense_limited_by
             FROM v_work_rights_envelope WHERE work_id = $1`, [workId]),
        this.database.query(
          `SELECT scope_type,
                  jsonb_agg(jsonb_build_object('code', code, 'label', label)
                            ORDER BY label) AS values
             FROM v_work_scope_envelope WHERE work_id = $1 GROUP BY scope_type`, [workId]),
        // 期間の上限はビューだと元の終了日のまま。自動更新する取得条件は更新後の期間で数え直す。
        this.database.query(
          `SELECT condition_no, term_end, auto_renew, renew_months, renew_stopped_on
             FROM conditions
            WHERE work_id = $1 AND direction = 'in' AND status = 'active' AND term_end IS NOT NULL`, [workId])
      ]);
      const row = scalar.rows[0] as Record<string, any> | undefined;
      if (!row) return null;
      return {
        workId: Number(row.work_id),
        workCode: str(row.work_code),
        title: String(row.title ?? ""),
        acquiredCount: Number(row.acquired_count ?? 0),
        ...termLimitOf(terms.rows as Array<Record<string, any>>, dateStr(row.term_limit), str(row.term_limited_by)),
        exclusivityLimit: row.exclusivity_limit ?? null,
        exclusivityLimitedBy: str(row.exclusivity_limited_by),
        sublicensable: row.sublicensable !== false,
        sublicenseLimitedBy: str(row.sublicense_limited_by),
        scopes: scopes.rows.map((s) => ({
          scopeType: s.scope_type as ScopeType,
          values: ((s.values as Array<{ code: string | null; label: string }> | null) ?? [])
            .map((v) => ({ code: str(v.code), label: String(v.label) }))
        }))
      };
    } catch (error) { throw translate(error); }
  }

  /**
   * 作品の台帳。作品と原作（Core Logic）の系譜を1回で返す。
   *
   * 一覧は 200 件で切っていたが、台帳は原作ごとに作品を束ねて出すので、
   * 一部だけでは束ね損なう。上限を広く取る。
   */
  async tree(keyword = "", includeArchived = false) {
    try {
      const works = await withEditionsFallback((ed) => this.database.query(
        `SELECT w.id, w.work_code, w.title, w.title_kana, w.kind, w.status, w.business_line,
                to_jsonb(w) ->> 'source_title' AS source_title,
                (w.legacy_id IS NOT NULL) AS legacy, w.merged_into_id,
                (SELECT count(*)::int FROM conditions c
                  WHERE c.work_id = w.id AND c.status <> 'void') AS conditions,
                (SELECT count(*)::int FROM work_parts p WHERE p.work_id = w.id) AS parts
           FROM works w
          WHERE ($1 = '' OR w.title ILIKE '%' || $1 || '%'
                 OR COALESCE(w.work_code,'') ILIKE '%' || $1 || '%'
                 OR COALESCE(w.title_kana,'') ILIKE '%' || $1 || '%'
                 OR COALESCE(to_jsonb(w) ->> 'source_title', '') ILIKE '%' || $1 || '%'
                 -- 取引先（作者・許諾先・共著の権利者・版元・販売元）の名前・カナ・コード・別名でも引く。
                 OR ${partyMatchSql("w", ed)})
            AND ($2 OR w.status <> 'archived')
          ORDER BY w.kind = 'source_ip' DESC, w.title
          LIMIT 3000`,
        [keyword.trim(), includeArchived]));
      // 同じ親子が関係の種類違いで2行あることがある（移行元の表が2つ）。
      // 画面は親子だけを見るので1つにまとめる。
      const lineage = await this.database.query(
        "SELECT DISTINCT parent_work_id, child_work_id FROM work_lineage");
      return {
        works: works.rows.map((w) => ({
          id: Number(w.id), workCode: str(w.work_code), title: String(w.title),
          titleKana: str(w.title_kana), kind: String(w.kind), status: String(w.status),
          businessLine: str(w.business_line), legacy: w.legacy === true, sourceTitle: str(w.source_title),
          mergedIntoId: w.merged_into_id === null || w.merged_into_id === undefined ? null : Number(w.merged_into_id),
          conditions: Number(w.conditions ?? 0), parts: Number(w.parts ?? 0)
        })),
        lineage: lineage.rows.map((l) => ({
          parentId: Number(l.parent_work_id), childId: Number(l.child_work_id)
        }))
      };
    } catch (error) { throw translate(error); }
  }

  /** 1作品の中身。編集画面が使う。 */
  async find(workId: number) {
    try {
      const r = await this.database.query(
        `SELECT w.id, w.work_code, w.title, w.title_kana, w.kind, w.status, w.business_line, w.remarks,
                w.copyright_notice, w.third_party_rights, to_jsonb(w) ->> 'source_title' AS source_title,
                (w.legacy_id IS NOT NULL) AS legacy, w.merged_into_id,
                m.work_code AS merged_into_code, m.title AS merged_into_title
           FROM works w LEFT JOIN works m ON m.id = w.merged_into_id
          WHERE w.id = $1`, [workId]);
      const w = r.rows[0] as Record<string, any> | undefined;
      if (!w) return null;
      const [sources, children, parts, usage] = await Promise.all([
        this.database.query(
          // 同じ親子が関係の種類違いで2行あるので DISTINCT。画面に同じ原作が2つ並んでいた。
          `SELECT DISTINCT p.id, p.work_code, p.title, p.kind FROM work_lineage l
             JOIN works p ON p.id = l.parent_work_id WHERE l.child_work_id = $1 ORDER BY p.title`,
          [workId]),
        this.database.query(
          `SELECT DISTINCT c.id, c.work_code, c.title, c.kind FROM work_lineage l
             JOIN works c ON c.id = l.child_work_id WHERE l.parent_work_id = $1 ORDER BY c.title`,
          [workId]),
        this.parts(workId),
        // 作品の種類（出版／ゲーム）と刊行物の媒体。業務委託の許諾の欄で、利用形態の既定を決める（2026-12-05）。
        this.database.query(
          `SELECT (SELECT array_agg(DISTINCT c.usage_type) FROM conditions c
                    WHERE c.work_id = $1 AND c.status <> 'void' AND c.usage_type IS NOT NULL) AS usages,
                  (SELECT count(*) FILTER (WHERE e.media = 'digital') FROM work_editions e
                    WHERE e.work_id = $1 AND e.status = 'active')::int AS digital,
                  (SELECT count(*) FILTER (WHERE e.media IS DISTINCT FROM 'digital') FROM work_editions e
                    WHERE e.work_id = $1 AND e.status = 'active')::int AS print`, [workId])
      ]);
      const u = (usage.rows[0] ?? {}) as Record<string, any>;
      const ref = (row: Record<string, any>) => ({
        id: Number(row.id), workCode: str(row.work_code), title: String(row.title), kind: String(row.kind)
      });
      return {
        id: Number(w.id), workCode: str(w.work_code), title: String(w.title),
        titleKana: str(w.title_kana), kind: String(w.kind), status: String(w.status),
        businessLine: str(w.business_line), remarks: str(w.remarks), legacy: w.legacy === true,
        copyrightNotice: str(w.copyright_notice), thirdPartyRights: str(w.third_party_rights),
        /** 原作名（196）。空なら作品名と同じ。 */
        sourceTitle: str(w.source_title),
        mergedInto: w.merged_into_id === null || w.merged_into_id === undefined ? null
          : { id: Number(w.merged_into_id), workCode: str(w.merged_into_code), title: String(w.merged_into_title ?? "") },
        sources: (sources.rows as Array<Record<string, any>>).map(ref),
        children: (children.rows as Array<Record<string, any>>).map(ref),
        parts,
        /** 出版／ゲーム／その他（作品画面・権利の一覧と同じ決め方）。 */
        category: categoryOf(str(w.business_line), Array.isArray(u.usages) ? (u.usages as Array<string | null>) : []),
        /** 有効な刊行物の媒体ごとの数（空の媒体は紙）。 */
        editionMedia: { print: Number(u.print ?? 0), digital: Number(u.digital ?? 0) }
      };
    } catch (error) { throw translate(error); }
  }

  async parts(workId: number) {
    const r = await this.database.query(
      `SELECT p.id, p.part_no, p.name, p.part_type, p.part_role, p.royalty_bearing
         FROM work_parts p WHERE p.work_id = $1 ORDER BY p.part_no`, [workId]);
    return r.rows.map((p) => ({
      id: Number(p.id), partNo: int(p.part_no) ?? 0, name: String(p.name),
      partType: String(p.part_type), royaltyBearing: p.royalty_bearing !== false,
      /** 役割（コア／サブ。A-078）。明示が無ければ種別から導く。 */
      partRole: partRoleOf(p.part_type, p.part_role), partRoleExplicit: p.part_role === "core" || p.part_role === "sub"
    }));
  }
}

/**
 * 取得条件の期間の上限（最も早く切れるもの）。自動更新する条件は、止めていなければ上限にしない
 * （更新し続ける）。止めていれば止めた期間の満了日。行が読めなければビューの値のまま。
 */
function termLimitOf(rows: Array<Record<string, any>>, viewLimit: string | null, viewBy: string | null):
  { termLimit: string | null; termLimitedBy: string | null } {
  if (!Array.isArray(rows)) return { termLimit: viewLimit, termLimitedBy: viewBy };
  let best: { termLimit: string; termLimitedBy: string | null } | null = null;
  for (const r of rows) {
    const termEnd = dateStr(r.term_end);
    if (!termEnd) continue;
    const renewing = r.auto_renew === true;
    const stoppedOn = dateStr(r.renew_stopped_on);
    if (renewing && !stoppedOn) continue;
    const end = renewing
      ? renewalOf({ termStart: null, termEnd, autoRenew: true,
                    renewMonths: r.renew_months === null || r.renew_months === undefined ? null : Number(r.renew_months),
                    renewStoppedOn: stoppedOn }, stoppedOn!).currentEnd ?? termEnd
      : termEnd;
    if (!best || end < best.termLimit) best = { termLimit: end, termLimitedBy: str(r.condition_no) };
  }
  return best ?? { termLimit: null, termLimitedBy: null };
}
