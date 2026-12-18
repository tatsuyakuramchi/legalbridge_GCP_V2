import type { Queryable } from "../core/db.js";
import { int, str } from "../core/db.js";
import { translate } from "../core/errors.js";
import { TERMS_IMPORT_KINDS, TERMS_TEMPLATES } from "../conditions/contracts.js";
import { LICENSE_MASTER_V5_KEY } from "../documents/license-master-v5.js";
import { PUB_COAUTHOR_LICENSE_KEY } from "../documents/pub-terms.js";

/**
 * 作品ごとに、契約書（条件書・契約書）がそろっているかを見る（運用 › 契約の確認）。
 *
 * 出版の作品は、契約書を結ぶ相手が 1 人とは限らない。条件の相手先（代表・単独の著者）のほかに、
 * 共著の取り分の人（condition_shares。取り分を直接払う条件）も、その人宛ての紙が要る
 * （計算書はその人宛てに出るので、根拠の契約書もその人宛て。docs/royalty-shares.md §5.5）。
 * 取引先から見る一覧（agreements/party-terms.ts）・作品 1 点の共著者（documents/coauthor-set.ts）と同じ見方を、
 * 全作品 × 人で 1 回に引く。
 *
 *   - 対象：作品に付いている IN（当社が払う）の条件すべて。有効か予約。種類で分けて並べる：
 *       pub ……… 出版の利用許諾（紙・電子・再許諾）。紙は出版の条件書・契約書
 *       license … ほかの利用許諾（ボードゲームなど）。紙は個別利用許諾条件書・取り込んだ利用許諾契約書。
 *                 条件書の文書が無くても、個別契約に載っていれば契約あり
 *       order …… 業務委託（利用許諾でない条件）。紙は発注書。発注番号の控え・単体契約に載っていれば契約あり
 *     同じ人が同じ作品に種類の違う条件を持てば、種類ごとに 1 行。
 *   - 人：条件の相手先（own）と、相手先以外の取り分の人（share）。取り分は系列でいちばん新しい組。
 *     代表が分配する条件（distribution = representative）と、許諾者経由（221）の取り分の人は出さない
 *     （その人宛ての紙は作らない。代表・許諾者の紙に入る）。
 *   - 紙：決定済み・下書きの条件書・契約書で、宛名（受取人。無ければ条件の相手先）がその人のもの。
 *     名寄せで統合した取引先は同じ人。
 *   - 段階：無い → 下書き → 決定済み・未送付 → 送付済み（締結待ち）→ 締結済み。
 *     締結済み＝受領の記録がある（CloudSign の締結・受領の記録）、取り込んだ締結済みの紙、過去分として送付済みにした紙。
 *     人の段階は、その作品の条件のうちいちばん遅れているもの。作品の段階は、人のうちいちばん遅れているもの。
 */

export const CHECK_USAGES = ["pub_print", "pub_digital", "pub_sub_print", "pub_sub_digital"] as const;
export type CheckCategory = "pub" | "license" | "order";
export const CATEGORY_LABEL: Record<CheckCategory, string> = { pub: "出版", license: "利用許諾", order: "業務委託" };
const ORDER_TEMPLATES = ["purchase_order", "intl_purchase_order"];
const ORDER_IMPORT_KINDS = ["発注書"];

export type ContractStage = "none" | "draft" | "decided" | "sent" | "signed";
export const STAGES: readonly ContractStage[] = ["none", "draft", "decided", "sent", "signed"];
export const STAGE_LABEL: Record<ContractStage, string> = {
  none: "未作成", draft: "下書き", decided: "決定済み・未送付", sent: "送付済み・締結待ち", signed: "締結済み"
};
const rank = (s: ContractStage): number => STAGES.indexOf(s);
const worst = (list: ContractStage[]): ContractStage => list.reduce<ContractStage>((a, b) => (rank(b) < rank(a) ? b : a), "signed");
const best = (list: ContractStage[]): ContractStage => list.reduce<ContractStage>((a, b) => (rank(b) > rank(a) ? b : a), "none");

export interface CheckDocRaw {
  id: number; documentNo: string | null; status: string; templateKey: string | null; templateLabel: string | null;
  sentAt: string | null; receivedAt: string | null; past: boolean; inbound: boolean;
}
/** 紙 1 通の段階（純粋関数）。 */
export function docStage(d: Pick<CheckDocRaw, "status" | "sentAt" | "receivedAt" | "past" | "inbound">): ContractStage {
  if (d.status === "draft") return "draft";
  if (d.receivedAt || d.past || d.inbound) return "signed";
  return d.sentAt ? "sent" : "decided";
}

/**
 * 支払までの段階（その人 × その作品の実績）。実績が無ければ noEvents（まだ払うものが無い）。
 *   statement … 計算書（業務委託は検収書）に載っていない実績がある／draft … その紙が下書き／unpaid … 紙は決定したが支払が立っていない
 *   planned … 支払予定（未払）／paid … 支払済み
 * いちばん遅れている実績の段階。
 */
export type PayStage = "noEvents" | "statement" | "draft" | "unpaid" | "planned" | "paid";
export const PAY_STAGES: readonly PayStage[] = ["statement", "draft", "unpaid", "planned", "paid"];
export const PAY_LABEL: Record<PayStage, string> = {
  noEvents: "実績なし", statement: "計算書・検収書 未作成", draft: "計算書・検収書 下書き", unpaid: "支払 未作成", planned: "支払予定", paid: "支払済み"
};
/** 実績 1 件の、その人の分（SQL から）。 */
export interface CheckEventRaw {
  id: number; occurredOn: string | null; period: string | null;
  /** その人宛ての計算書（決定済みを先に。無ければ下書き）。 */
  statement: { id: number; documentNo: string | null; status: "issued" | "draft" } | null;
  /** その人への支払（取消以外）。 */
  payment: { id: number; paymentNo: string | null; status: string } | null;
}
export function eventStage(e: Pick<CheckEventRaw, "statement" | "payment">): PayStage {
  if (e.payment) return e.payment.status === "paid" ? "paid" : "planned";
  if (!e.statement) return "statement";
  return e.statement.status === "draft" ? "draft" : "unpaid";
}
export interface CheckPay {
  stage: PayStage;
  events: number;
  /** 計算書に載っていない実績（条件ごと）。計算書の下書きを作る材料。payeePartyId は取り分のある条件だけ。 */
  unstated: Array<{ conditionId: number; eventIds: number[]; payeePartyId?: number }>;
  /** 下書きの計算書。 */
  drafts: Array<{ id: number; documentNo: string | null }>;
  /** 決定済みで、支払がまだ立っていない計算書。 */
  unpaid: Array<{ id: number; documentNo: string | null }>;
  /** 決定済みの計算書（すべて）。 */
  statements: Array<{ id: number; documentNo: string | null }>;
  payments: Array<{ id: number; paymentNo: string | null; status: string }>;
}

/** 条件 1 本 × 人 1 人（SQL の 1 行）。 */
export interface CheckRow {
  conditionId: number; conditionNo: string | null; usageType: string | null;
  category?: CheckCategory;
  /** 紙が無くても契約がある根拠（個別契約・単体契約・発注番号の控え）。 */
  covered?: string | null;
  workId: number; workTitle: string;
  counterpartyId: number; counterpartyName: string;
  partyId: number; partyName: string;
  /** own：条件の相手先。share：共著の取り分の人（相手先は代表）。 */
  role: "own" | "share";
  sharePpm: number | null;
  /** 代表が分配する条件で、取り分の人が 2 人以上いる（共著者宛ての紙は作らない）。 */
  representative?: boolean;
  /** 取り分を直接払う条件（計算書は受取人ごとに 1 枚。受取人を渡して作る）。 */
  shared?: boolean;
  /** この条件の実績（系列）と、その人の計算書・支払。 */
  events?: CheckEventRaw[];
  docs: CheckDocRaw[];
}

export interface CheckDoc { id: number; documentNo: string | null; stage: ContractStage; templateKey: string | null; templateLabel: string | null }
export interface CheckCondition { id: number; conditionNo: string | null; usageType: string | null; role: "own" | "share"; sharePpm: number | null; stage: ContractStage }
export interface CheckPerson {
  partyId: number; partyName: string;
  category: CheckCategory;
  /** 紙が無くても契約がある根拠（あれば）。 */
  covered: string[];
  /** その作品での立場。相手先の条件が 1 本でもあれば own。 */
  role: "own" | "share";
  /** 共著の作品での代表（相手先）の名前（share のとき）。 */
  representatives: string[];
  sharePpm: number | null;
  stage: ContractStage;
  conditions: CheckCondition[];
  /** その人宛ての紙が 1 通も無い条件（下書きを作る対象）。 */
  missingConditionIds: number[];
  /** その作品の条件が、この人にとってどれも共著（取り分に入っている・相手先でも取り分がある）か。ひな形の既定に使う。 */
  coauthored: boolean;
  /**
   * 共著用の契約書にまき直せる条件（出版の共著の条件で、決定済みの旧い条件書・契約書だけが載っているもの）。
   * もう共著用の契約書（下書きを含む）がある条件は入れない。旧いひな形の下書き（差し替えの訂正版など）が開いている条件は入れる
   * （まき直すときに、その下書きを捨てる。documents/coauthor-set.ts の repaperable・repaperBlockers）。
   */
  repaperConditionIds: number[];
  docs: CheckDoc[];
  /** 実績 → 計算書 → 支払 の進み具合。 */
  pay: CheckPay;
}
export interface CheckWork {
  workId: number; workTitle: string;
  stage: ContractStage;
  /** 紙が要る人が 2 人以上（共著）。 */
  coauthored: boolean;
  /** 代表が分配する共著の条件がある（共著者の分は代表の紙に入るので、共著者は並べない）。 */
  representative: boolean;
  people: CheckPerson[];
}
export interface CheckMaster { id: number; agreementNo: string | null; isV5: boolean }
export interface WorkContractCheck {
  works: CheckWork[];
  /** 人ごとの基本契約（IN・有効）。無い人は載らない。下書きのひな形を決めるのに使う。 */
  masters: Record<number, CheckMaster>;
  /** 段階ごとの作品の数。 */
  counts: Record<ContractStage, number>;
}

/** 行を 作品 → 人 にまとめる（純粋関数）。並びは、遅れている作品が先（同じ段階は作品名）。 */
export function foldCheck(rows: CheckRow[]): CheckWork[] {
  const works = new Map<number, { title: string; people: Map<string, { name: string; rows: CheckRow[] }> }>();
  for (const r of rows) {
    const w = works.get(r.workId) ?? { title: r.workTitle, people: new Map() };
    const key = `${r.partyId}:${r.category ?? "pub"}`;
    const p = w.people.get(key) ?? { name: r.partyName, rows: [] };
    p.rows.push(r); w.people.set(key, p); works.set(r.workId, w);
  }
  const out: CheckWork[] = [...works.entries()].map(([workId, w]) => {
    const people: CheckPerson[] = [...w.people.values()].map((p) => {
      const partyId = p.rows[0]!.partyId;
      const conditions = p.rows.map((r): CheckCondition => ({
        id: r.conditionId, conditionNo: r.conditionNo, usageType: r.usageType, role: r.role, sharePpm: r.sharePpm,
        // 紙が無くても、個別契約・単体契約・発注番号の控えがあれば契約あり（締結済みと同じ扱い）。
        stage: r.docs.length === 0 && r.covered ? "signed" : best(r.docs.map(docStage))
      }));
      const docs = new Map<number, CheckDoc>();
      for (const r of p.rows) for (const d of r.docs) {
        docs.set(d.id, { id: d.id, documentNo: d.documentNo, stage: docStage(d), templateKey: d.templateKey, templateLabel: d.templateLabel });
      }
      const own = p.rows.some((r) => r.role === "own");
      const pay = payOf(p.rows, partyId);
      return {
        partyId, partyName: p.name, category: p.rows[0]!.category ?? "pub",
        covered: [...new Set(p.rows.map((r) => r.covered).filter((x): x is string => Boolean(x)))],
        role: own ? "own" as const : "share" as const,
        representatives: own ? [] : [...new Set(p.rows.map((r) => r.counterpartyName))],
        sharePpm: (p.rows.find((r) => r.usageType === "pub_print") ?? p.rows[0])?.sharePpm ?? null,
        stage: worst(conditions.map((c) => c.stage)),
        conditions,
        missingConditionIds: conditions.filter((c) => c.stage === "none").map((c) => c.id),
        coauthored: p.rows.every((r) => r.role === "share" || r.sharePpm !== null),
        repaperConditionIds: p.rows.filter((r) => (r.category ?? "pub") === "pub" && r.representative !== true
          && (r.role === "share" || r.sharePpm !== null) && r.docs.length > 0
          && r.docs.some((d) => d.status === "issued")
          && r.docs.every((d) => d.templateKey !== PUB_COAUTHOR_LICENSE_KEY)).map((r) => r.conditionId),
        docs: [...docs.values()].sort((a, b) => rank(b.stage) - rank(a.stage) || b.id - a.id),
        pay
      };
    }).sort((a, b) => Number(b.role === "own") - Number(a.role === "own") || a.partyName.localeCompare(b.partyName, "ja")
                      || a.category.localeCompare(b.category));
    return { workId, workTitle: w.title, stage: worst(people.map((p) => p.stage)),
             coauthored: new Set(people.filter((p) => p.category !== "order").map((p) => p.partyId)).size >= 2,
             representative: [...w.people.values()].some((p) => p.rows.some((r) => r.representative === true)), people };
  });
  return out.sort((a, b) => rank(a.stage) - rank(b.stage) || a.workTitle.localeCompare(b.workTitle, "ja") || a.workId - b.workId);
}

/** その人 × その作品の、実績から支払まで（純粋関数）。 */
export function payOf(rows: Array<Pick<CheckRow, "conditionId" | "events" | "shared" | "sharePpm">>, partyId: number): CheckPay {
  const uniq = <T extends { id: number }>(list: T[]): T[] => [...new Map(list.map((x) => [x.id, x])).values()];
  // 取り分を直接払う条件で、この人に取り分が無い（相手先が取り分に入っていない）なら、この人の計算書・支払は無い。
  const mine = rows.filter((r) => !(r.shared && r.sharePpm === null));
  const events = mine.flatMap((r) => r.events ?? []);
  const stages = events.map(eventStage);
  const stage = PAY_STAGES.find((s) => stages.includes(s)) ?? "noEvents";
  return {
    stage, events: events.length,
    unstated: mine.map((r) => ({ conditionId: r.conditionId, eventIds: (r.events ?? []).filter((e) => !e.statement && !e.payment).map((e) => e.id),
                                 ...(r.shared ? { payeePartyId: partyId } : {}) })).filter((x) => x.eventIds.length > 0),
    drafts: uniq(events.filter((e) => e.statement?.status === "draft").map((e) => ({ id: e.statement!.id, documentNo: e.statement!.documentNo }))),
    unpaid: uniq(events.filter((e) => e.statement?.status === "issued" && !e.payment).map((e) => ({ id: e.statement!.id, documentNo: e.statement!.documentNo }))),
    statements: uniq(events.filter((e) => e.statement?.status === "issued").map((e) => ({ id: e.statement!.id, documentNo: e.statement!.documentNo }))),
    payments: uniq(events.filter((e) => e.payment).map((e) => e.payment!))
  };
}

export function countStages(works: CheckWork[]): Record<ContractStage, number> {
  const counts: Record<ContractStage, number> = { none: 0, draft: 0, decided: 0, sent: 0, signed: 0 };
  for (const w of works) counts[w.stage] += 1;
  return counts;
}

/**
 * 行（条件 × 人）に、実績とその人の計算書・支払を付ける。
 * 計算書は明細（statement_lines）で実績に繋がる（共著は受取人ごとに 1 枚。royalty/payee-coverage.ts）。
 * 取り分のある条件は受取人がその人のもの、無い条件は受取人なし（相手先宛て）。下書きは手入力の実績（_eventIds）と受取人で見る。
 * 支払は、実績への割当（payment_allocations）で、払う相手がその人のもの（取消は除く）。
 */
async function attachEvents(db: Queryable, rows: CheckRow[]): Promise<void> {
  const conditionIds = [...new Set(rows.map((r) => r.conditionId))];
  if (!conditionIds.length) return;
  const ev = (await db.query(
    `SELECT c0.id AS condition_id, e.id, e.occurred_on::text AS occurred_on, e.period,
            ed.id AS doc_id, ed.document_no AS doc_no, ed.status AS doc_status
       FROM conditions c0
       JOIN conditions x ON COALESCE(x.series_id, x.id) = COALESCE(c0.series_id, c0.id)
       JOIN condition_events e ON e.condition_id = x.id AND e.status = 'active'
       LEFT JOIN documents ed ON ed.id = e.document_id AND ed.status IN ('issued', 'draft')
      WHERE c0.id = ANY($1::bigint[])
      ORDER BY e.occurred_on NULLS LAST, e.id`, [conditionIds])).rows as Array<Record<string, any>>;
  if (!ev.length) return;
  const eventIds = [...new Set(ev.map((e) => Number(e.id)))];
  const lines = (await db.query(
    `SELECT l.event_id, ${RES("s.payee_party_id")} AS payee, d.id, d.document_no, d.status
       FROM statement_lines l
       JOIN statements s ON s.id = l.statement_id
       JOIN documents d ON d.id = s.document_id AND d.status = 'issued'
      WHERE l.event_id = ANY($1::bigint[])
     UNION ALL
     SELECT x.event_id::bigint, ${RES(`CASE WHEN d.manual_inputs->>'_payeePartyId' ~ '^[0-9]+$' THEN (d.manual_inputs->>'_payeePartyId')::bigint END`)},
            d.id, d.document_no, d.status
       FROM documents d
       CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(d.manual_inputs->'_eventIds') = 'array'
                                                         THEN d.manual_inputs->'_eventIds' ELSE '[]'::jsonb END) AS x(event_id)
      WHERE d.status = 'draft' AND x.event_id ~ '^[0-9]+$' AND x.event_id::bigint = ANY($1::bigint[])`,
    [eventIds])).rows as Array<Record<string, any>>;
  const pays = (await db.query(
    `SELECT a.event_id, ${RES("p.party_id")} AS party, p.id, p.payment_no, p.status
       FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
      WHERE a.event_id = ANY($1::bigint[]) AND p.status <> 'canceled'
      ORDER BY p.id DESC`, [eventIds])).rows as Array<Record<string, any>>;
  for (const r of rows) {
    r.events = ev.filter((e) => Number(e.condition_id) === r.conditionId).map((e): CheckEventRaw => {
      const id = Number(e.id);
      const mine = lines.filter((l) => Number(l.event_id) === id
        && (r.shared ? int(l.payee) === r.partyId : l.payee === null || int(l.payee) === r.partyId));
      // 取り分の無い条件は、実績が指す紙（検収書・計算書。condition_events.document_id）も見る。
      const own = !r.shared && e.doc_id ? { id: e.doc_id, document_no: e.doc_no, status: e.doc_status } : null;
      const st = mine.find((l) => l.status === "issued") ?? (own?.status === "issued" ? own : null) ?? mine[0] ?? own;
      const pay = pays.find((p) => Number(p.event_id) === id && int(p.party) === r.partyId) ?? null;
      return {
        id, occurredOn: str(e.occurred_on), period: str(e.period),
        statement: st ? { id: Number(st.id), documentNo: str(st.document_no), status: st.status === "draft" ? "draft" : "issued" } : null,
        payment: pay ? { id: Number(pay.id), paymentNo: str(pay.payment_no), status: String(pay.status) } : null
      };
    });
  }
}

/** 名寄せの代表 id。 */
const RES = (col: string) => `(SELECT r.resolved_id FROM v_party_resolved r WHERE r.party_id = ${col})`;

export async function workContractCheck(db: Queryable, opts: { workId?: number | null } = {}): Promise<WorkContractCheck> {
  try {
    const r = await db.query(
      `WITH cand AS (
         SELECT c.*, (SELECT max(cs.condition_id) FROM condition_shares cs
                        JOIN conditions x ON x.id = cs.condition_id
                       WHERE COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id)) AS share_condition_id
                , CASE WHEN c.kind = 'license'
                       THEN CASE WHEN c.usage_type = ANY($1::text[]) THEN 'pub' ELSE 'license' END
                       ELSE 'order' END AS cat
           FROM conditions c
          WHERE c.direction = 'in' AND c.status IN ('active', 'scheduled') AND c.work_id IS NOT NULL
            AND ($4::bigint IS NULL OR c.work_id = $4)
       ), people AS (
         SELECT c.id, c.counterparty_id AS party_id, 'own'::text AS role,
                (SELECT s.share_ppm FROM condition_shares s
                  WHERE s.condition_id = c.share_condition_id AND ${RES("s.party_id")} = ${RES("c.counterparty_id")} LIMIT 1) AS share_ppm
           FROM cand c
         UNION ALL
         SELECT c.id, s.party_id, 'share', s.share_ppm
           FROM cand c
           JOIN condition_shares s ON s.condition_id = c.share_condition_id
          WHERE ${RES("s.party_id")} <> ${RES("c.counterparty_id")} AND c.cat <> 'order'
            AND COALESCE(to_jsonb(c) ->> 'distribution', 'direct') <> 'representative'
            AND NOT COALESCE((to_jsonb(s) ->> 'via_counterparty')::boolean, false)
       )
       SELECT c.id, c.condition_no, c.usage_type, c.cat, c.work_id, w.title AS work_title,
              CASE WHEN m.role <> 'own' THEN NULL
                   WHEN c.cat = 'order' AND NULLIF(to_jsonb(c) ->> 'order_no', '') IS NOT NULL THEN '発注番号の控え ' || (to_jsonb(c) ->> 'order_no')
                   WHEN c.cat = 'order' AND ag.kind = 'standalone' AND ag.order_document_id IS NULL
                     THEN '単体契約 ' || COALESCE(ag.agreement_no, ag.title, '')
                   WHEN c.cat = 'license' AND ag.parent_id IS NOT NULL AND ag.order_document_id IS NULL
                     THEN '個別契約 ' || COALESCE(ag.agreement_no, ag.title, '')
              END AS covered,
              c.counterparty_id, cp.name AS counterparty_name,
              ${RES("m.party_id")} AS party_id, p.name AS party_name, m.role, m.share_ppm,
              (COALESCE(to_jsonb(c) ->> 'distribution', 'direct') = 'representative'
                AND (SELECT count(*) FROM condition_shares s WHERE s.condition_id = c.share_condition_id) >= 2) AS representative,
              (COALESCE(to_jsonb(c) ->> 'distribution', 'direct') <> 'representative'
                AND EXISTS (SELECT 1 FROM condition_shares s WHERE s.condition_id = c.share_condition_id)) AS shared,
              (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                         'id', d.id, 'documentNo', d.document_no, 'status', d.status,
                         'templateKey', t.template_key, 'templateLabel', COALESCE(t.label, d.manual_inputs->>'documentKind'),
                         'sentAt', dv.sent_at, 'receivedAt', dv.received_at, 'past', COALESCE(dv.past, false),
                         'inbound', COALESCE(d.inbound, false)) ORDER BY d.id DESC), '[]'::jsonb)
                 FROM documents d
                 LEFT JOIN document_template_versions tv ON tv.id = d.template_version_id
                 LEFT JOIN document_templates t ON t.id = tv.template_id
                 LEFT JOIN LATERAL document_delivery(d.id) dv ON true
                WHERE d.status IN ('issued', 'draft')
                  AND CASE WHEN c.cat = 'order'
                           THEN (t.template_key = ANY($5::text[]) OR (t.template_key IS NULL AND d.manual_inputs->>'documentKind' = ANY($6::text[])))
                           ELSE (t.template_key = ANY($2::text[]) OR d.manual_inputs->>'documentKind' = ANY($3::text[])) END
                  AND EXISTS (SELECT 1 FROM document_conditions dc JOIN conditions x ON x.id = dc.condition_id
                               WHERE dc.document_id = d.id AND COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id))
                  AND ${RES(`COALESCE(CASE WHEN d.manual_inputs->>'_payeePartyId' ~ '^[0-9]+$'
                                           THEN (d.manual_inputs->>'_payeePartyId')::bigint END, c.counterparty_id)`)} = ${RES("m.party_id")}
              ) AS docs
         FROM people m
         JOIN cand c ON c.id = m.id
         JOIN parties cp ON cp.id = c.counterparty_id
         JOIN parties p ON p.id = ${RES("m.party_id")}
         JOIN works w ON w.id = c.work_id
         LEFT JOIN agreements ag ON ag.id = c.agreement_id
        ORDER BY c.work_id, c.usage_type, c.id`,
      [[...CHECK_USAGES], TERMS_TEMPLATES, TERMS_IMPORT_KINDS, opts.workId ?? null, ORDER_TEMPLATES, ORDER_IMPORT_KINDS]);
    const rows = (r.rows as Array<Record<string, any>>).map((x): CheckRow => ({
      conditionId: Number(x.id), conditionNo: str(x.condition_no), usageType: str(x.usage_type),
      category: x.cat === "order" ? "order" : x.cat === "license" ? "license" : "pub", covered: str(x.covered),
      workId: Number(x.work_id), workTitle: String(x.work_title ?? ""),
      counterpartyId: Number(x.counterparty_id), counterpartyName: String(x.counterparty_name ?? ""),
      partyId: Number(x.party_id), partyName: String(x.party_name ?? ""),
      role: x.role === "share" ? "share" : "own", sharePpm: int(x.share_ppm), representative: x.representative === true, shared: x.shared === true,
      docs: (Array.isArray(x.docs) ? x.docs : []).map((d: Record<string, unknown>): CheckDocRaw => ({
        id: Number(d.id), documentNo: str(d.documentNo), status: String(d.status ?? ""),
        templateKey: str(d.templateKey), templateLabel: str(d.templateLabel),
        sentAt: str(d.sentAt), receivedAt: str(d.receivedAt), past: d.past === true, inbound: d.inbound === true
      }))
    }));
    await attachEvents(db, rows);
    const works = foldCheck(rows);
    const partyIds = [...new Set(rows.map((x) => x.partyId))];
    const masters: Record<number, CheckMaster> = {};
    if (partyIds.length) {
      const m = await db.query(
        `SELECT DISTINCT ON (pr.resolved_id) pr.resolved_id AS party_id, a.id, a.agreement_no,
                EXISTS (SELECT 1 FROM documents md
                          JOIN document_template_versions mv ON mv.id = md.template_version_id
                          JOIN document_templates mt ON mt.id = mv.template_id
                         WHERE md.agreement_id = a.id AND md.status <> 'void' AND mt.template_key = $2) AS v5
           FROM agreements a
           JOIN v_party_resolved pr ON pr.party_id = a.counterparty_id
          WHERE pr.resolved_id = ANY($1::bigint[]) AND COALESCE(a.kind, 'master') = 'master' AND a.direction = 'in'
            AND a.terminated_on IS NULL
          ORDER BY pr.resolved_id, (a.status = 'executed') DESC, a.id DESC`, [partyIds, LICENSE_MASTER_V5_KEY]);
      for (const x of m.rows as Array<Record<string, any>>) {
        masters[Number(x.party_id)] = { id: Number(x.id), agreementNo: str(x.agreement_no), isV5: x.v5 === true };
      }
    }
    return { works, masters, counts: countStages(works) };
  } catch (error) { throw translate(error); }
}
