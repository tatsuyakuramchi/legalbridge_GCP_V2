import type { DocumentSummary } from "../documents/repository.js";
import { SUBLICENSE_CONSENT_KEY, isSublicenseNoticeTemplate } from "../documents/sublicense-notice.js";
import { renewalLabel, renewalOf, type RenewalTerms } from "../conditions/renewal.js";
import type { FlowIn, FlowOut, RightsFlow } from "./rights-flow.js";

/**
 * 作品台帳の「取引」：この作品でいま動いている取引と、そこから出る作業。
 *
 * 取引は条件から導く（切り替えのスイッチは持たない）。有効（active）か開始前（scheduled）の条件があれば動いている。
 *   ・自社製造・自社販売 … 作者の条件（in_house）。1 本の取引にまとめ、作者を並べる
 *   ・他社販売（OEM）・再許諾 … 相手先の条件（OUT）1 本が 1 取引。払いの出る作者（covers）を並べる
 *   ・出版（紙・電子）… 作者の条件（pub_print / pub_digital）。再許諾（紙・電子）は相手先ごと
 * 取引ごとに確かめること（手順）を並べ、済んでいない手順はそのまま作品の作業（boardTasks）になる。
 *   期間       … 満了が近い（自動更新なし）／作者の許諾期間が相手先との期間より先に終わる
 *   契約・条件書 … 作者・相手先と取り交わした書面（下書き・未送付・署名待ち・無い）
 *   通知書／承諾書 … 再許諾・他社販売で作者ごと（事前承諾が要なら承諾書。署名がそろうまで取引を始めない）
 *   実績       … 自社製造・出版：直近 12 か月の販売・製造の実績が無い
 *   入金       … 相手先からの入金のうち作者への報告・計算書が済んでいないもの
 * 材料の無い手順（契約の文書・実績を渡さなかった）は出さない。
 */
export type DealStepState = "ok" | "info" | "todo" | "wait" | "warn" | "alert";
export type DealTab = "conditions" | "rights" | "royaltyMap" | "paydocs" | "documents" | "work";
export interface DealOpen { tab?: DealTab; documentId?: number; conditionIds?: number[] }
export interface DealStep {
  key: string;
  /** 手順の名前（期間・作者との条件書・通知書／承諾書 など）。 */
  label: string;
  state: DealStepState;
  /** いまの様子（1 行）。 */
  text: string;
  detail?: string | null;
  open: DealOpen;
  /** 作品の作業に出す文（取引の名前を頭に付けない場合の文）。無ければ「取引名：text」。 */
  taskLabel?: string;
  /** この手順が当てた文書（作業の「そのほかの文書」で二重に出さない）。 */
  documentIds?: number[];
  /** 作業に出さない（権利とお金の流れの警告と同じもの）。 */
  quiet?: boolean;
}
export interface DealAuthor { conditionId: number; partyName: string; rate: string; consent: "covered" | "required" | null }
export interface WorkDeal {
  key: string;
  /** 利用区分（in_house / oem / sublicense / pub_print / pub_digital / pub_sub_print / pub_sub_digital）。 */
  kind: string;
  label: string;
  /** 相手先（OUT のある取引）。 */
  partner: string | null;
  /** 有効か開始前か。 */
  state: "active" | "scheduled";
  /** 期間（「2026.10.1〜2027.9.30（更新 1回）」）。 */
  period: string;
  /** 事前承諾が要るのに署名がそろっていない（取引を始めてはいけない）。 */
  blocked: boolean;
  authors: DealAuthor[];
  conditionIds: number[];
  steps: DealStep[];
}
/** 実績（自社製造・出版の作者の条件ごと。改訂の全版をまとめた数）。 */
export interface SalesSeen { last: string | null; recent: number }

const DEAL_LABEL: Record<string, string> = {
  in_house: "自社製造・自社販売", oem: "他社販売（OEM）", sublicense: "再許諾",
  pub_print: "出版（紙）", pub_digital: "出版（電子）", pub_sub_print: "再許諾（紙）", pub_sub_digital: "再許諾（電子）"
};
const OWN_KINDS = ["in_house", "pub_print", "pub_digital"];
const OUT_KINDS = ["oem", "sublicense", "pub_sub_print", "pub_sub_digital"];
const NOTICE_KINDS = new Set(["oem", "sublicense"]);
const ROUTE_NAME: Record<string, string> = { oem: "他社販売", sublicense: "再許諾" };
/** 契約書・条件書のひな形（WorkBoard.tsx docGroupOf と同じ決まり）。 */
const CONTRACT_TEMPLATES = /terms|master|secondary_use/;
/** 満了の何日前から知らせるか。 */
const ENDING_DAYS = 90;

const day = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : "");
const yen = (n: number) => `¥${Math.round(n).toLocaleString("ja-JP")}`;
const rateOf = (c: Pick<FlowIn, "pricingModel" | "unitAmount" | "ratePct">) =>
  c.pricingModel === "unit_rate" && c.unitAmount !== null ? `単価 ${yen(c.unitAmount)}` : c.ratePct !== null ? `${c.ratePct}%` : "—";
const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const docNo = (d: DocumentSummary) => d.documentNo ?? `下書き #${d.id}`;
/** 作者の名前。同じ作者の条件が並ぶときは条件番号を添えて見分ける。 */
const nameOf = (c: FlowIn, among: FlowIn[]) =>
  among.some((x) => x.id !== c.id && x.partyId === c.partyId) ? `${c.partyName} ${c.conditionNo ?? `#${c.id}`}` : c.partyName;

/** 契約・条件書の文書か（作者・相手先と取り交わす書面）。取り込んだ文書（ひな形なし）も数える。 */
export function isContractDoc(d: Pick<DocumentSummary, "templateKey" | "imported">): boolean {
  const k = d.templateKey ?? "";
  if (isSublicenseNoticeTemplate(k)) return false;
  return CONTRACT_TEMPLATES.test(k) || (d.imported && !k);
}

/** 期間の手順。満了が近い（自動更新なし）なら確かめる。 */
function termStep(key: string, who: string, terms: RenewalTerms | undefined, status: string | undefined, today: string, conditionIds: number[]): DealStep | null {
  if (!terms) return null;
  const label = renewalLabel(terms, today);
  const r = renewalOf(terms, today);
  if (status === "scheduled" && terms.termStart && terms.termStart > today) {
    return { key, label: `期間（${who}）`, state: "info", text: `${day(terms.termStart)} から開始`, detail: label, open: { tab: "conditions", conditionIds } };
  }
  if (r.currentEnd && r.currentEnd < today) {
    return { key, label: `期間（${who}）`, state: "warn", text: `${day(r.currentEnd)} で満了しています`, detail: "条件を終了にするか、改訂して期間を延ばしてください", open: { tab: "conditions", conditionIds } };
  }
  const renewsAgain = r.renewing && !r.stopped;
  if (r.currentEnd && !renewsAgain && r.currentEnd <= addDays(today, ENDING_DAYS)) {
    return { key, label: `期間（${who}）`, state: "warn", text: `${day(r.currentEnd)} で満了します`, detail: "更新するかを相手と確かめてください", open: { tab: "conditions", conditionIds } };
  }
  return { key, label: `期間（${who}）`, state: "ok", text: label || "期間の定めなし", open: { tab: "conditions", conditionIds } };
}

/** 契約・条件書の手順（作者／相手先との書面）。 */
function contractStep(key: string, who: string, conditionId: number, agreementNo: string | null | undefined, docs: DocumentSummary[] | undefined): DealStep | null {
  if (!docs) return null;
  const label = `契約・条件書（${who}）`;
  const mine = docs.filter((d) => d.conditions.some((c) => c.id === conditionId) && isContractDoc(d)
    && d.phase !== "superseded" && d.phase !== "void").sort((a, b) => b.id - a.id);
  const done = mine.find((d) => d.past || d.inbound || d.imported || (d.phase === "sent" && (d.sentVia !== "cloudsign" || d.receivedAt)));
  if (done) return { key, label, state: "ok", text: `${docNo(done)} 取り交わし済み`, open: { documentId: done.id } };
  const signing = mine.find((d) => d.phase === "sent");
  if (signing) return { key, label, state: "wait", text: `${docNo(signing)} の署名待ち`, detail: `${day(signing.sentAt)} に送付`, open: { documentId: signing.id }, documentIds: [signing.id] };
  const decided = mine.find((d) => d.phase === "decided");
  if (decided) return { key, label, state: "todo", text: `${docNo(decided)} が未送付`, detail: "送付してください", open: { documentId: decided.id }, documentIds: [decided.id] };
  const draft = mine.find((d) => d.phase === "draft");
  if (draft) return { key, label, state: "todo", text: `${docNo(draft)} が下書きのまま`, detail: "中身を確かめて決定してください", open: { documentId: draft.id }, documentIds: [draft.id] };
  if (agreementNo) return { key, label, state: "ok", text: `契約 ${agreementNo}`, open: { tab: "conditions", conditionIds: [conditionId] } };
  return { key, label, state: "warn", text: "見当たりません", detail: "条件に契約を付けるか、条件書を作ってください", open: { tab: "conditions", conditionIds: [conditionId] } };
}

/** 再許諾・他社販売：相手先 × 作者の通知書／承諾書（作品の作業と同じ文）。 */
function noticeStep(kind: string, out: FlowOut, author: FlowIn, noticeDocs: Array<{ doc: DocumentSummary; outConditionId: number | null }>, name = author.partyName): DealStep {
  const live = noticeDocs.filter((n) => n.doc.status === "draft" || n.doc.status === "issued");
  const wantConsent = author.consent !== "covered";
  const want = wantConsent ? "承諾書" : "通知書";
  const who = `${out.partyName}（${ROUTE_NAME[kind]}）`;
  const mine = live.filter((n) => n.doc.conditions.some((c) => c.id === author.id) && n.outConditionId === out.id)
    .sort((a, b) => b.doc.id - a.doc.id);
  const documentIds = mine.map((n) => n.doc.id);
  const key = `sl-${author.id}-${out.id}`;
  const label = `${want}（作者 ${name}）`;
  const doc = mine.find((n) => (n.doc.templateKey === SUBLICENSE_CONSENT_KEY) === wantConsent)?.doc;
  if (!doc) {
    const other = mine[0]?.doc;
    if (other) {
      const otherName = other.templateKey === SUBLICENSE_CONSENT_KEY ? "承諾書" : "通知書";
      return { key, label, state: "warn", text: `事前承諾が「${wantConsent ? "要" : "不要"}」なのに${otherName}しかありません`,
        taskLabel: `${who}：${author.partyName} への事前承諾が「${wantConsent ? "要" : "不要"}」ですが、${otherName}しかありません`,
        detail: `${want}を作り直してください`, open: { tab: "rights", conditionIds: [author.id, out.id] }, documentIds };
    }
    return { key, label, state: wantConsent ? "warn" : "todo", text: `${want}がまだありません`,
      taskLabel: `${who}：${author.partyName} への${want}がまだありません`,
      detail: wantConsent ? "事前の書面による承諾が要ります。承諾を得るまで取引を始めないでください" : "事前に通知して別紙3 に記載します",
      open: { tab: "rights", conditionIds: [author.id, out.id] }, documentIds };
  }
  if (doc.phase === "draft") {
    return { key, label, state: "todo", text: "下書きのまま", taskLabel: `${who}：${author.partyName} への${want}が下書きのままです`,
      detail: "中身を確かめて決定してください", open: { documentId: doc.id }, documentIds };
  }
  if (doc.phase === "decided") {
    return { key, label, state: "todo", text: `${doc.documentNo ?? ""} が未送付`.trim(),
      taskLabel: `${who}：${author.partyName} への${want} ${doc.documentNo ?? ""} が未送付です`.replace(/\s+が/, " が"),
      detail: wantConsent ? "CloudSign で署名を依頼します" : "メールで送ります", open: { documentId: doc.id }, documentIds };
  }
  if (doc.phase === "sent" && wantConsent && !doc.receivedAt) {
    return { key, label, state: "wait", text: `${doc.documentNo ?? ""} の署名待ち`.trim(),
      taskLabel: `${who}：${author.partyName} の承諾書 ${doc.documentNo ?? ""} の署名待ちです`,
      detail: `${day(doc.sentAt)} に送付。署名がそろうまで取引を始めないでください`, open: { documentId: doc.id }, documentIds };
  }
  return { key, label, state: "ok", text: wantConsent ? `${doc.documentNo ?? ""} 承諾済み`.trim() : `${doc.documentNo ?? ""} 通知済み`.trim(),
    detail: day(doc.receivedAt ?? doc.sentAt) || null, open: { documentId: doc.id }, documentIds };
}

/** 純粋関数：作品の取引と手順を組む。 */
export function workDeals(input: {
  flow: Pick<RightsFlow, "ins" | "outs" | "routes"> & Partial<Pick<RightsFlow, "money">>;
  noticeDocs: Array<{ doc: DocumentSummary; outConditionId: number | null }>;
  /** 条件に付いた文書（契約・条件書を探す）。渡さなければ契約の手順を出さない。 */
  contractDocs?: DocumentSummary[];
  /** 作者の条件ごとの実績。渡さなければ実績の手順を出さない。 */
  sales?: Map<number, SalesSeen>;
  today?: string;
}): WorkDeal[] {
  const { flow } = input;
  const today = input.today ?? new Date().toISOString().slice(0, 10);
  const deals: WorkDeal[] = [];
  const author = (c: FlowIn): DealAuthor => ({ conditionId: c.id, partyName: c.partyName, rate: rateOf(c), consent: c.consent });
  const stateOf = (statuses: Array<string | undefined>): "active" | "scheduled" =>
    statuses.some((s) => s === undefined || s === "active") ? "active" : "scheduled";

  // 自社製造・自社販売、出版（紙・電子）：作者の条件をまとめて 1 取引。
  for (const kind of OWN_KINDS) {
    const route = flow.routes.find((r) => r.key === kind);
    const ins = (route?.ins ?? []).map((id) => flow.ins.find((c) => c.id === id)).filter((c): c is FlowIn => Boolean(c));
    if (!ins.length) continue;
    const steps: DealStep[] = [];
    for (const c of ins) {
      const t = termStep(`term-${c.id}`, `作者 ${nameOf(c, ins)}`, c.term, c.status, today, [c.id]);
      if (t) steps.push(t);
      const k = contractStep(`contract-${c.id}`, `作者 ${nameOf(c, ins)}`, c.id, c.agreementNo, input.contractDocs);
      if (k) steps.push(k);
    }
    const state = stateOf(ins.map((c) => c.status));
    if (input.sales && state === "active") {
      const seen = ins.map((c) => input.sales!.get(c.id)).filter((s): s is SalesSeen => Boolean(s));
      const recent = seen.reduce((s, x) => s + x.recent, 0);
      const last = seen.map((x) => x.last).filter((x): x is string => Boolean(x)).sort().pop() ?? null;
      const what = kind === "in_house" ? "販売・製造" : "刊行・販売";
      steps.push(recent
        ? { key: `sales-${kind}`, label: "実績", state: "ok", text: `直近 12 か月に ${recent} 件（最終 ${day(last)}）`, open: { tab: "royaltyMap" } }
        : { key: `sales-${kind}`, label: "実績", state: "todo", text: last ? `直近 12 か月の${what}の実績がありません（最終 ${day(last)}）` : `${what}の実績がまだありません`,
            detail: "売っているなら実績（報告）を入れてください。止めたなら条件を終了にします", open: { tab: "royaltyMap" } });
    }
    const periods = [...new Set(ins.map((c) => (c.term ? renewalLabel(c.term, today) : "")).filter(Boolean))];
    deals.push({
      key: kind, kind, label: DEAL_LABEL[kind], partner: null, state, period: periods.length === 1 ? periods[0] : periods.length ? "作者ごとに異なる" : "",
      blocked: false, authors: ins.map(author), conditionIds: ins.map((c) => c.id), steps
    });
  }

  // 他社販売（OEM）・再許諾：相手先の条件 1 本が 1 取引。
  const seenOut = new Set<number>();
  for (const kind of OUT_KINDS) {
    const route = flow.routes.find((r) => r.key === kind);
    for (const outId of route?.outs ?? []) {
      if (seenOut.has(outId)) continue;
      const out = flow.outs.find((o) => o.id === outId);
      if (!out) continue;
      seenOut.add(outId);
      const covering = out.covers.map((id) => flow.ins.find((c) => c.id === id)).filter((c): c is FlowIn => Boolean(c));
      const steps: DealStep[] = [];
      const k = contractStep(`contract-${out.id}`, "相手先", out.id, out.agreementNo, input.contractDocs);
      if (k) steps.push(k);
      const t = termStep(`term-${out.id}`, "相手先", out.term, out.status, today, [out.id]);
      if (t) steps.push(t);
      // 作者の許諾期間が相手先との期間より先に終わる（自動更新しない作者の条件）。
      const outEnd = out.term ? renewalOf(out.term, today) : null;
      for (const c of covering) {
        if (!c.term || !out.term) continue;
        const r = renewalOf(c.term, today);
        const outOpen = !outEnd?.currentEnd || (outEnd.renewing && !outEnd.stopped);
        if (r.currentEnd && !(r.renewing && !r.stopped) && (outOpen || (outEnd!.currentEnd! > r.currentEnd))) {
          steps.push({ key: `term-gap-${c.id}-${out.id}`, label: `期間（作者 ${nameOf(c, covering)}）`, state: "warn",
            text: `作者の許諾が ${day(r.currentEnd)} で終わり、相手先との期間より先に切れます`,
            detail: "作者との期間を延ばすか、相手先との期間をそろえてください", open: { tab: "conditions", conditionIds: [c.id, out.id] } });
        }
      }
      if (!covering.length) {
        steps.push({ key: `authors-${out.id}`, label: "払いの出る作者", state: "warn", text: "作者の条件が当たっていません",
          detail: "権利とお金の流れで作者の条件を確かめてください", open: { tab: "rights", conditionIds: [out.id] }, quiet: true });
      }
      if (NOTICE_KINDS.has(kind)) for (const c of covering) steps.push(noticeStep(kind, out, c, input.noticeDocs, nameOf(c, covering)));
      const m = flow.money?.find((x) => x.outId === out.id);
      if (m) {
        steps.push(m.open
          ? { key: `receipt-${out.id}`, label: "入金と作者への報告", state: "todo", text: `作者への報告・計算書が済んでいない入金が ${m.open} 件`,
              detail: "権利とお金の流れで報告を起こしてください", open: { tab: "rights", conditionIds: [out.id] } }
          : { key: `receipt-${out.id}`, label: "入金と作者への報告", state: m.received ? "ok" : "info",
              text: m.received ? `直近 12 か月の入金 ${yen(m.received)}・報告済み` : "直近 12 か月の入金はありません", open: { tab: "rights", conditionIds: [out.id] } });
      }
      const blocked = steps.some((s) => s.key.startsWith("sl-") && s.state !== "ok" && /承諾書/.test(s.label));
      deals.push({
        key: `out-${out.id}`, kind, label: DEAL_LABEL[kind], partner: out.partyName, state: stateOf([out.status]),
        period: out.term ? renewalLabel(out.term, today) : "", blocked,
        authors: covering.map(author), conditionIds: [out.id, ...covering.map((c) => c.id)], steps
      });
    }
  }
  return deals;
}

/** 手順のうち作業に出すもの（済み・参考・静かな手順を除く）。 */
export function dealTaskSteps(deal: WorkDeal): DealStep[] {
  return deal.steps.filter((s) => !s.quiet && (s.state === "todo" || s.state === "wait" || s.state === "warn" || s.state === "alert"));
}

/** 作業の文。通知書・承諾書は作品の作業と同じ文（相手先（再許諾）：作者 への…）、ほかは「取引名｜手順：様子」。 */
export function dealTaskLabel(deal: WorkDeal, step: DealStep): string {
  if (step.taskLabel) return step.taskLabel;
  const name = deal.partner ? `${deal.partner}・${deal.label}` : deal.label;
  return `${name}｜${step.label}：${step.text}`;
}
