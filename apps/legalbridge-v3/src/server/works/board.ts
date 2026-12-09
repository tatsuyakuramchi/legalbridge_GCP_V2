import type { Queryable } from "../core/db.js";
import { int } from "../core/db.js";
import { translate } from "../core/errors.js";
import type { DocumentSummary } from "../documents/repository.js";
import { SUBLICENSE_CONSENT_KEY, SUBLICENSE_NOTICE_KEY, isSublicenseNoticeTemplate } from "../documents/sublicense-notice.js";
import type { RightsFlow } from "./rights-flow.js";

/**
 * 作品台帳の「この作品の作業」（発注台帳の「この台帳の作業」にならう）。
 *
 * 作品の画面のあちこちにある「やること」を作品 1 点で 1 か所にまとめる。押すとその場所（タブ・文書）へ。
 *   ・権利とお金の流れの警告（払いの出る作者がいない・作者の条件が重複 など）
 *   ・再許諾・他社販売（OEM）の相手先ごとの通知書／承諾書（未作成・下書き・未送付・署名待ち・種類の食い違い）
 *   ・この作品の条件に載った文書の下書き・未送付（支払文書が追う検収書・計算書・発注書は除く。下の支払文書の行で数える）
 *   ・支払文書（作れる・未送付・受領待ち・期限超過）
 * 並べ方は 急ぎ（alert）→ 確かめる（warn）→ やる（todo）→ 待ち（wait）。
 */
export type BoardTab = "conditions" | "rights" | "royaltyMap" | "paydocs" | "documents" | "work";
export interface BoardTask {
  key: string;
  tone: "alert" | "warn" | "todo" | "wait";
  label: string;
  detail?: string | null;
  open: { tab?: BoardTab; documentId?: number; conditionIds?: number[] };
}
export interface PayCounts { make: number; unsent: number; await: number; overdue: number; wait: number; rounds: number }
export interface WorkBoard {
  authors: Array<{ partyId: number; name: string }>;
  licensees: Array<{ partyId: number; name: string }>;
  tasks: BoardTask[];
}

/** 支払文書の表（PayDocsService）が送付・受領まで追う文書。ここで二重に数えない。 */
const PAY_TEMPLATES = /^(royalty_statement|purchase_order|intl_purchase_order|inspection|acceptance|payment)/;
const ROUTE_NAME: Record<string, string> = { oem: "他社販売", sublicense: "再許諾" };
const TONE_ORDER = { alert: 0, warn: 1, todo: 2, wait: 3 } as const;
const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "");
const docName = (d: DocumentSummary) => `${d.documentNo ?? `下書き #${d.id}`} ${d.templateLabel ?? ""}`.trim();

/** 通知書／承諾書の文書（作品の文書のうち、相手先の OUT 条件を控えたもの）。 */
export interface NoticeDoc { doc: DocumentSummary; outConditionId: number | null }

/** 純粋関数：材料から作業を組む。 */
export function boardTasks(input: {
  flow: Pick<RightsFlow, "ins" | "outs" | "routes" | "warnings">;
  documents: DocumentSummary[];
  noticeDocs: NoticeDoc[];
  pay: PayCounts | null;
}): BoardTask[] {
  const tasks: BoardTask[] = [];
  const { flow } = input;

  for (const [i, w] of flow.warnings.entries()) {
    tasks.push({ key: `flow-${i}`, tone: "warn", label: w.message, open: { tab: "rights", conditionIds: w.conditionIds } });
  }

  // 再許諾・他社販売：相手先（OUT）× 払いの出る作者（IN）ごとに、通知書／承諾書がどこまで進んだか。
  const live = input.noticeDocs.filter((n) => n.doc.status === "draft" || n.doc.status === "issued");
  /** 相手先と作者の組に当てた通知書・承諾書。当たらなかった下書き・未送付は、下のそのほかの文書の行に出す。 */
  const matched = new Set<number>();
  for (const route of flow.routes.filter((r) => r.key === "oem" || r.key === "sublicense")) {
    for (const outId of route.outs) {
      const out = flow.outs.find((o) => o.id === outId);
      if (!out) continue;
      for (const inId of out.covers) {
        const author = flow.ins.find((c) => c.id === inId);
        if (!author) continue;
        const wantConsent = author.consent !== "covered";
        const want = wantConsent ? "承諾書" : "通知書";
        const who = `${out.partyName}（${ROUTE_NAME[route.key]}）`;
        const mine = live.filter((n) => n.doc.conditions.some((c) => c.id === inId) && n.outConditionId === out.id)
          .sort((a, b) => b.doc.id - a.doc.id);
        for (const n of mine) matched.add(n.doc.id);
        const key = `sl-${inId}-${out.id}`;
        const doc = mine.find((n) => (n.doc.templateKey === SUBLICENSE_CONSENT_KEY) === wantConsent)?.doc;
        if (!doc) {
          const other = mine[0]?.doc;
          tasks.push(other
            ? { key, tone: "warn", label: `${who}：${author.partyName} への事前承諾が「${wantConsent ? "要" : "不要"}」ですが、${other.templateKey === SUBLICENSE_CONSENT_KEY ? "承諾書" : "通知書"}しかありません`,
                detail: `${want}を作り直してください`, open: { tab: "rights", conditionIds: [inId, out.id] } }
            : { key, tone: wantConsent ? "warn" : "todo", label: `${who}：${author.partyName} への${want}がまだありません`,
                detail: wantConsent ? "事前の書面による承諾が要ります。承諾を得るまで取引を始めないでください" : "事前に通知して別紙3 に記載します",
                open: { tab: "rights", conditionIds: [inId, out.id] } });
          continue;
        }
        if (doc.phase === "draft") {
          tasks.push({ key, tone: "todo", label: `${who}：${author.partyName} への${want}が下書きのままです`, detail: "中身を確かめて決定してください", open: { documentId: doc.id } });
        } else if (doc.phase === "decided") {
          tasks.push({ key, tone: "todo", label: `${who}：${author.partyName} への${want} ${doc.documentNo ?? ""} が未送付です`.replace(/\s+が/, " が"),
                       detail: wantConsent ? "CloudSign で署名を依頼します" : "メールで送ります", open: { documentId: doc.id } });
        } else if (doc.phase === "sent" && wantConsent && !doc.receivedAt) {
          tasks.push({ key, tone: "wait", label: `${who}：${author.partyName} の承諾書 ${doc.documentNo ?? ""} の署名待ちです`,
                       detail: `${day(doc.sentAt)} に送付。署名がそろうまで取引を始めないでください`, open: { documentId: doc.id } });
        }
      }
    }
  }

  // そのほかの文書の下書き・未送付（上で当てた通知書・承諾書と、支払文書の分は除く）。
  const others = [...input.documents, ...input.noticeDocs.map((n) => n.doc).filter((d) => !input.documents.some((x) => x.id === d.id))];
  for (const d of others) {
    if ((isSublicenseNoticeTemplate(d.templateKey ?? "") && matched.has(d.id)) || PAY_TEMPLATES.test(d.templateKey ?? "") || d.inbound || d.past) continue;
    if (d.phase === "draft") {
      tasks.push({ key: `doc-${d.id}`, tone: "todo", label: `${docName(d)}：下書きのままです`, detail: d.counterparty, open: { documentId: d.id } });
    } else if (d.phase === "decided") {
      tasks.push({ key: `doc-${d.id}`, tone: "todo", label: `${docName(d)}：決定済み・未送付です`, detail: d.counterparty, open: { documentId: d.id } });
    }
  }

  const p = input.pay;
  if (p && p.rounds) {
    if (p.overdue) tasks.push({ key: "pay-overdue", tone: "alert", label: `支払文書：期限を過ぎた回が ${p.overdue} 件あります`, open: { tab: "paydocs" } });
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

  async forWork(workId: number): Promise<WorkBoard> {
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
    return { ...boardParties(flow), tasks: boardTasks({ flow, documents, noticeDocs, pay }) };
  }
}
