import type { Queryable } from "../core/db.js";
import { int } from "../core/db.js";
import { translate } from "../core/errors.js";
import type { DocumentSummary } from "../documents/repository.js";
import { SUBLICENSE_CONSENT_KEY, SUBLICENSE_NOTICE_KEY } from "../documents/sublicense-notice.js";
import type { RightsFlow } from "./rights-flow.js";
import { dealTaskLabel, dealTaskSteps, isContractDoc, workDeals, type SalesSeen, type WorkDeal } from "./deals.js";

/**
 * 作品台帳の「この作品の作業」（発注台帳の「この台帳の作業」にならう）。
 *
 * 作品の画面のあちこちにある「やること」を作品 1 点で 1 か所にまとめる。押すとその場所（タブ・文書）へ。
 *   ・権利とお金の流れの警告（払いの出る作者がいない・作者の条件が重複 など）
 *   ・動いている取引（works/deals.ts）の済んでいない手順：期間・契約／条件書・通知書／承諾書・実績・入金
 *   ・この作品の条件に載った文書の下書き・未送付（支払文書が追う検収書・計算書・発注書は除く。下の支払文書の行で数える）
 *   ・支払文書（作れる・未送付・受領待ち・期限超過）
 * 並べ方は 急ぎ（alert）→ 確かめる（warn）→ やる（todo）→ 待ち（wait）。
 */
export type BoardTab = "conditions" | "rights" | "royaltyMap" | "pubLedger" | "paydocs" | "documents" | "work";
export interface BoardTask {
  key: string;
  tone: "alert" | "warn" | "todo" | "wait";
  label: string;
  detail?: string | null;
  /** payee：出版の台帳で、この受取人の計算書がまだの行を選んで開く（共著の取り分）。 */
  open: { tab?: BoardTab; documentId?: number; conditionIds?: number[]; payee?: { partyId: number; conditionId: number } };
}
export interface PayCounts {
  make: number; unsent: number; await: number; overdue: number; wait: number; rounds: number;
  /** 共著者の計算書がまだの回（受取人ごと。paydocs/service.ts coauthorPending）。 */
  payees?: Array<{ partyId: number; name: string; conditionId: number; usageType: string | null; round: string }>;
}
export interface WorkBoard {
  authors: Array<{ partyId: number; name: string }>;
  licensees: Array<{ partyId: number; name: string }>;
  tasks: BoardTask[];
  /** いま動いている取引と、その手順。 */
  deals: WorkDeal[];
}

/** 支払文書の表（PayDocsService）が送付・受領まで追う文書。ここで二重に数えない。 */
const PAY_TEMPLATES = /^(royalty_statement|purchase_order|intl_purchase_order|inspection|acceptance|payment)/;
const TONE_ORDER = { alert: 0, warn: 1, todo: 2, wait: 3 } as const;
const docName = (d: DocumentSummary) => `${d.documentNo ?? `下書き #${d.id}`} ${d.templateLabel ?? ""}`.trim();

/** 通知書／承諾書の文書（作品の文書のうち、相手先の OUT 条件を控えたもの）。 */
export interface NoticeDoc { doc: DocumentSummary; outConditionId: number | null }

/** 純粋関数：材料から作業を組む。 */
export function boardTasks(input: {
  flow: Pick<RightsFlow, "ins" | "outs" | "routes" | "warnings">;
  documents: DocumentSummary[];
  noticeDocs: NoticeDoc[];
  pay: PayCounts | null;
  /** 作品の取引（workDeals）。渡さなければ通知書・承諾書の手順だけで組む。 */
  deals?: WorkDeal[];
}): BoardTask[] {
  const tasks: BoardTask[] = [];
  const { flow } = input;

  for (const [i, w] of flow.warnings.entries()) {
    tasks.push({ key: `flow-${i}`, tone: "warn", label: w.message, open: { tab: "rights", conditionIds: w.conditionIds } });
  }

  // 動いている取引（自社製造・他社販売・再許諾・出版）の手順のうち、済んでいないもの。
  const deals = input.deals ?? workDeals({ flow, noticeDocs: input.noticeDocs });
  /** 取引の手順が当てた文書。下のそのほかの文書の行に二重に出さない。 */
  const matched = new Set<number>();
  for (const deal of deals) {
    for (const s of deal.steps) for (const id of s.documentIds ?? []) matched.add(id);
    for (const s of dealTaskSteps(deal)) {
      tasks.push({ key: s.key.startsWith("sl-") ? s.key : `deal-${deal.key}-${s.key}`, tone: s.state as BoardTask["tone"],
        label: dealTaskLabel(deal, s), detail: s.detail ?? null, open: s.open });
    }
  }

  // そのほかの文書の下書き・未送付（上で当てた通知書・承諾書と、支払文書の分は除く）。
  const others = [...input.documents, ...input.noticeDocs.map((n) => n.doc).filter((d) => !input.documents.some((x) => x.id === d.id))];
  for (const d of others) {
    if (matched.has(d.id) || PAY_TEMPLATES.test(d.templateKey ?? "") || d.inbound || d.past) continue;
    if (d.phase === "draft") {
      tasks.push({ key: `doc-${d.id}`, tone: "todo", label: `${docName(d)}：下書きのままです`, detail: d.counterparty, open: { documentId: d.id } });
    } else if (d.phase === "decided") {
      tasks.push({ key: `doc-${d.id}`, tone: "todo", label: `${docName(d)}：決定済み・未送付です`, detail: d.counterparty, open: { documentId: d.id } });
    }
  }

  const p = input.pay;
  if (p && p.rounds) {
    if (p.overdue) tasks.push({ key: "pay-overdue", tone: "alert", label: `支払文書：期限を過ぎた回が ${p.overdue} 件あります`, open: { tab: "paydocs" } });
    for (const x of p.payees ?? []) {
      const pub = /^pub_/.test(x.usageType ?? "");
      tasks.push({ key: `pay-payee-${x.conditionId}-${x.partyId}-${x.round}`, tone: "todo",
        label: `支払文書：共著者 ${x.name} の計算書がまだありません`,
        detail: `${x.round}。${pub ? "出版の台帳で受取人を選んで作ります" : "支払文書から作ります"}`,
        open: pub ? { tab: "pubLedger", payee: { partyId: x.partyId, conditionId: x.conditionId } } : { tab: "paydocs" } });
    }
    if (p.make) tasks.push({ key: "pay-make", tone: "todo", label: `支払文書：作れる回が ${p.make} 件あります`, detail: "検収書・計算書を作ります", open: { tab: "paydocs" } });
    if (p.unsent) tasks.push({ key: "pay-unsent", tone: "todo", label: `支払文書：未送付が ${p.unsent} 件あります`, open: { tab: "paydocs" } });
    if (p.await) tasks.push({ key: "pay-await", tone: "wait", label: `支払文書：受領待ちが ${p.await} 件あります`, open: { tab: "paydocs" } });
  }
  return tasks.sort((a, b) => TONE_ORDER[a.tone] - TONE_ORDER[b.tone]);
}

/** 作者・許諾先の顔ぶれ（帯に出す）。同じ取引先は 1 回。 */
export function boardParties(flow: Pick<RightsFlow, "ins" | "outs">): Pick<WorkBoard, "authors" | "licensees"> {
  const uniq = (rows: Array<{ partyId: number; partyName: string }>) => {
    const seen = new Map<number, string>();
    for (const r of rows) if (!seen.has(r.partyId)) seen.set(r.partyId, r.partyName);
    return [...seen].map(([partyId, name]) => ({ partyId, name }));
  };
  return { authors: uniq(flow.ins), licensees: uniq(flow.outs) };
}

export class WorkBoardService {
  constructor(
    private readonly database: Queryable,
    private readonly deps: {
      flow: (workId: number) => Promise<RightsFlow>;
      /** 文書の一覧（DocumentRepository.list）。作品で、または文書 id で引く。 */
      documents: (query: { workId?: number; ids?: number[] }) => Promise<DocumentSummary[]>;
      pay: (workId: number) => Promise<PayCounts | null>;
    }
  ) {}

  async forWork(workId: number, today = new Date().toISOString().slice(0, 10)): Promise<WorkBoard> {
    const [flow, documents, pay] = await Promise.all([
      this.deps.flow(workId), this.deps.documents({ workId }), this.deps.pay(workId).catch(() => null)
    ]);
    // 通知書・承諾書は、作者の条件が祖先の作品に付いていることがある（その作品の文書一覧に出ない）。条件で引き直す。
    const inIds = flow.ins.map((c) => c.id);
    let noticeDocs: NoticeDoc[] = [];
    if (inIds.length) {
      try {
        const r = await this.database.query(
          `SELECT DISTINCT d.id, d.manual_inputs->>'_sublicenseOutConditionId' AS out_id
             FROM documents d
             JOIN document_template_versions v ON v.id = d.template_version_id
             JOIN document_templates t ON t.id = v.template_id
             JOIN document_conditions dc ON dc.document_id = d.id
            WHERE t.template_key IN ($2, $3) AND dc.condition_id = ANY($1::bigint[])
              AND d.status IN ('draft', 'issued')`, [inIds, SUBLICENSE_NOTICE_KEY, SUBLICENSE_CONSENT_KEY]);
        const outOf = new Map((r.rows as Array<Record<string, unknown>>).map((x) => [Number(x.id), int(x.out_id)]));
        const missing = [...outOf.keys()].filter((id) => !documents.some((d) => d.id === id));
        const extra = missing.length ? await this.deps.documents({ ids: missing }) : [];
        noticeDocs = [...documents, ...extra].filter((d) => outOf.has(d.id))
          .map((doc) => ({ doc, outConditionId: outOf.get(doc.id) ?? null }));
      } catch (error) { throw translate(error); }
    }
    const [contractDocs, sales] = await Promise.all([
      this.contractDocs([...inIds, ...flow.outs.map((o) => o.id)], [...documents, ...noticeDocs.map((n) => n.doc)]),
      this.sales(flow.ins.map((c) => c.id), today)
    ]);
    const deals = workDeals({ flow, noticeDocs, contractDocs, sales, today });
    return { ...boardParties(flow), deals, tasks: boardTasks({ flow, documents, noticeDocs, pay, deals }) };
  }

  /** 条件に付いた契約・条件書（作者の条件は祖先の作品に付くことがあるので、条件で引く）。 */
  private async contractDocs(conditionIds: number[], known: DocumentSummary[]): Promise<DocumentSummary[]> {
    if (!conditionIds.length) return [];
    try {
      const r = await this.database.query(
        `SELECT DISTINCT dc.document_id AS id FROM document_conditions dc
           JOIN documents d ON d.id = dc.document_id
          WHERE dc.condition_id = ANY($1::bigint[]) AND d.status IN ('draft', 'issued')`, [conditionIds]);
      const ids = (r.rows as Array<{ id: unknown }>).map((x) => Number(x.id));
      const missing = ids.filter((id) => !known.some((d) => d.id === id));
      const extra = missing.length ? await this.deps.documents({ ids: missing }) : [];
      return [...known.filter((d) => ids.includes(d.id)), ...extra].filter(isContractDoc);
    } catch (error) { throw translate(error); }
  }

  /** 作者の条件ごとの販売・製造の実績（改訂の全版をまとめる）。直近 12 か月の件数と最終日。 */
  private async sales(inIds: number[], today: string): Promise<Map<number, SalesSeen>> {
    const out = new Map<number, SalesSeen>();
    if (!inIds.length) return out;
    const from = new Date(`${today}T00:00:00Z`); from.setUTCFullYear(from.getUTCFullYear() - 1);
    try {
      const r = await this.database.query(
        `SELECT o.id, max(e.occurred_on)::text AS last,
                count(*) FILTER (WHERE e.occurred_on >= $2::date)::int AS recent
           FROM conditions o
           JOIN conditions x ON COALESCE(x.series_id, x.id) = COALESCE(o.series_id, o.id)
           JOIN condition_events e ON e.condition_id = x.id AND e.status = 'active'
                                  AND e.event_type IN ('sales', 'manufacturing')
          WHERE o.id = ANY($1::bigint[])
          GROUP BY o.id`, [inIds, from.toISOString().slice(0, 10)]);
      for (const row of r.rows as Array<Record<string, unknown>>) {
        out.set(Number(row.id), { last: row.last ? String(row.last) : null, recent: Number(row.recent ?? 0) });
      }
      for (const id of inIds) if (!out.has(id)) out.set(id, { last: null, recent: 0 });
      return out;
    } catch (error) { throw translate(error); }
  }
}
