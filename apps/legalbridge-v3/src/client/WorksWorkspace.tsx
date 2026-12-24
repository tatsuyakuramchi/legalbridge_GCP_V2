import { Fragment, useEffect, useMemo, useState, type ReactElement } from "react";
import { useDocPopupClosed } from "./DocPopup.js";
import { useKept } from "./kept.js";
import { ListSearch, useDebounced } from "./ListTools.js";
import type { ConditionDetail, ConditionSummary, RightsEnvelope } from "../server/core/model.js";
import { api, ApiError, money, rate } from "./api.js";
import { Relations, type EntityKind } from "./Relations.js";
import { CreateForm, text } from "./CreateForm.js";
import { WorkCreateForm } from "./WorkCreateForm.js";
import { DerivativeWorkForm } from "./DerivativeWorkForm.js";
import { SearchSelect } from "./SearchSelect.js";
import { ConditionEdit, type EditResult } from "./ConditionEdit.js";
import { ConditionEntryForm } from "./ConditionEntryForm.js";
import type { DocBack } from "./RoyaltyLedger.js";
import { PayDocsWorkspace, type PayDocsHandoff, type AuthorTarget } from "./PayDocsWorkspace.js";
import { WorkRounds } from "./RoundsOverview.js";
import { WorkLedger } from "./WorkLedger.js";
import { WorkRightsFlow } from "./WorkRightsFlow.js";
import { PubLedger } from "./PubLedger.js";
import { RoyaltyMap } from "./RoyaltyMap.js";
import { pubLedgerTarget, wantsWorkMatrix, wantsWorkRoyalty, type PubLedgerFocus } from "./route.js";
import { WorkRightsMatrix } from "./WorkRightsMatrix.js";
import { RightsMatrixOverview } from "./RightsMatrixOverview.js";
import { WorkMatrixEditor } from "./WorkMatrixEditor.js";
import { WorkAllocationPanel } from "./WorkAllocation.js";
import { WorkEditions, editionFamilyOf } from "./WorkEditions.js";
import type { ImportPreset } from "./BulkRegister.js";
import { ConditionShares } from "./ConditionShares.js";
import { conditionUsageLabel } from "../server/core/condition-usage.js";
import { CONDITION_KIND_LABEL, EVENT_TYPE_LABEL, StatusTag } from "./labels.js";
import { useReadOnly } from "./read-only.js";
import { DetailBack, isWideLayout } from "./DetailBack.js";
import { WorkBoardStrip, WorkDocuments } from "./WorkBoard.js";
import { WorkOverview, WorkTimeline } from "./WorkOverview.js";
import { WorkCoauthorContracts } from "./WorkCoauthorContracts.js";

export type { DocBack } from "./RoyaltyLedger.js";

/**
 * 作品台帳。
 *
 * 作品・原作（Core Logic）・条件（取引モデル）を1つの画面で直す。
 * 以前の作品の画面は「見る」だけで、作品の題名も原作の繋がりも直せず、条件は
 * 1本ずつ条件明細の画面へ移って直していた。移行データを作り替えるには、
 * 作品を選んで、原作を付け替えて、条件をまとめて見て、要らないものを消す、
 * という一連が同じ画面で回らないといけない。
 *
 * 条件明細のロジック（予定・実績・計算書・改訂）はここでは触らない。
 * 条件の「頭」（名前・金額・相手先・作品・範囲）だけを、条件明細と同じ
 * フォーム（ConditionEdit）で直す。実績のある条件を直せば、条件明細と同じく
 * 改訂（新版）になる。
 *
 * 削除は2段階。条件は 無効化 → 削除、作品は 終了 → 削除。
 */

interface TreeWork {
  id: number; workCode: string | null; title: string; titleKana: string | null;
  kind: string; status: string; businessLine: string | null; legacy: boolean;
  mergedIntoId: number | null; sourceTitle?: string | null;
  conditions: number; parts: number;
}
interface Tree { works: TreeWork[]; lineage: Array<{ parentId: number; childId: number }> }

/** 作品の統合の下見（GET /works/merge/preview）。案件の統合と同じ形。 */
interface WorkMergePreview {
  from: { id: number; workCode: string | null; title: string; kind: string; status: string };
  into: { id: number; workCode: string | null; title: string; kind: string; status: string };
  moves: { conditions: number; activeConditions: number; parts: number; editions: number; codes: number;
           credits: number; events: number; matters: number; links: number; lineage: number };
  blockers: string[]; warnings: string[];
}

interface WorkRefRow { id: number; workCode: string | null; title: string; kind: string }
interface Part { id: number; partNo: number; name: string; partType: string; royaltyBearing: boolean;
  /** 役割（コア／サブ。A-078）。 */
  partRole: "core" | "sub"; partRoleExplicit?: boolean }
interface WorkDetail {
  id: number; workCode: string | null; title: string; titleKana: string | null; kind: string;
  status: string; businessLine: string | null; remarks: string | null; legacy: boolean;
  /** 原作名（原著作物名）。空なら作品名と同じ。 */
  sourceTitle?: string | null;
  copyrightNotice: string | null; thirdPartyRights: string | null;
  mergedInto: { id: number; workCode: string | null; title: string } | null;
  sources: WorkRefRow[]; children: WorkRefRow[]; parts: Part[];
}

interface LegacyCondition {
  id: number; conditionNo: string | null; name: string; direction: string; kind: string;
  status: string; pricingModel: string; counterparty: string | null; work: string | null;
  workId: number | null;
  used: { events: number; outRefs: number; documents: number; payments: number;
          statements: number; matters: number; children: number };
  unused: boolean;
}
interface LegacyWork {
  id: number; workCode: string | null; title: string; kind: string; status: string;
  used: { conditions: number; voidConditions: number; children: number; parts: number };
  unused: boolean;
}

interface Activity {
  events: Array<{ id: number; eventType: string; occurredOn: string | null; period: string | null;
                  quantity: number | null; amount: number; currency: string;
                  conditionId: number; conditionNo: string | null; conditionName: string;
                  documentId: number | null; documentNo: string | null }>;
  statements: Array<{ id: number; period: string; currency: string; netAmount: number;
                      taxAmount: number; conditionNo: string | null; conditionName: string;
                      documentId: number; documentNo: string | null; documentStatus: string }>;
  payments: Array<{ id: number; paymentNo: string | null; direction: string; currency: string;
                    amount: number; taxAmount: number; withholdingAmount: number;
                    dueOn: string | null; paidOn: string | null; status: string;
                    partyName: string | null }>;
  documents: Array<{ id: number; documentNo: string | null; status: string;
                     issuedAt: string | null; templateLabel: string | null }>;
}

const KIND_LABEL: Record<string, string> = {
  own: "自社作品", source_ip: "原作（Core Logic）", derivative: "派生作品"
};
const KIND_OPTIONS = Object.entries(KIND_LABEL).map(([value, label]) => ({ value, label }));
const STATUS_OPTIONS = [
  { value: "planning", label: "企画中" }, { value: "in_production", label: "制作中" },
  { value: "released", label: "公開済み" }, { value: "archived", label: "終了" }
];
const PART_TYPES = [
  { value: "unspecified", label: "未指定" }, { value: "text", label: "文章" },
  { value: "illustration", label: "イラスト" }, { value: "design", label: "デザイン" },
  { value: "music", label: "音楽" }, { value: "photo", label: "写真" }, { value: "other", label: "その他" }
];
const PRICING_LABEL: Record<string, string> = {
  fixed: "定額", revenue_rate: "料率", unit_rate: "単価×数量", subscription: "定期課金", none: "—"
};
const DIMENSION_LABEL: Record<string, string> = {
  region: "地域", language: "言語", media: "媒体", channel: "チャネル"
};

/** 条件の金額を1行で。計算方式ごとに見るものが違う。 */
function pricingSummary(c: ConditionSummary): string {
  const label = PRICING_LABEL[c.pricingModel] ?? c.pricingModel;
  switch (c.pricingModel) {
    case "fixed":        return `${label} ${money(c.flatAmount, c.currency)}`;
    case "revenue_rate": return `${label} ${rate(c.ratePpm)}${c.mgAmount ? `・MG ${money(c.mgAmount, c.currency)}` : ""}`;
    case "unit_rate":    return `${label} ${money(c.unitAmount, c.currency)}${c.quantity ? ` × ${c.quantity}` : ""}`;
    case "subscription": return `${label} ${money(c.flatAmount, c.currency)}`;
    default:             return label;
  }
}

/** まとめて実行して、できた数とできなかった理由を1つの文にする。 */
async function runEach<T>(
  items: T[], label: (t: T) => string, fn: (t: T) => Promise<unknown>
): Promise<{ ok: number; failed: string[] }> {
  let ok = 0;
  const failed: string[] = [];
  for (const item of items) {
    try { await fn(item); ok += 1; }
    catch (e) { failed.push(`${label(item)}：${e instanceof ApiError ? e.message : String(e)}`); }
  }
  return { ok, failed };
}

interface Credit {
  id: number; effectiveFrom: string; edition: string | null; copyrightNotice: string;
  thirdPartyRights: string | null; note: string | null; createdBy: string | null; current: boolean;
}

export function WorksWorkspace(
  { onOpenCondition, initialId, onOpen, onCompose, onOpenDocument, payDocs, onSelectId, onOpenImport, onOpenCheck }: {
    /** CSV の一括登録：一括処理 › まとめて登録・更新する を開く（取込の入口は 1 つ。docs/navigation.md）。 */
    onOpenImport?: (preset: ImportPreset) => void;
    /** 権利とお金の流れの「条件の点検で直す」：監査 › 条件の点検 へ。 */
    onOpenCheck?: () => void;
    /** 支払文書のタブ（A-074）。この作品の回を支払文書と同じ表で出す。 */
    payDocs?: { onIssueRound: (h: PayDocsHandoff) => void; onOpenDraft: (id: number) => void;
                /** 許諾料の報告・計算書は支払文書の「作家の報告と計算書」で。 */
                onOpenAuthor: (a: AuthorTarget) => void };
    onOpenCondition: (id: number) => void;
    initialId?: number;
    /** 選んだ行を親へ知らせる（URL に写す）。 */
    onSelectId?: (id: number | undefined) => void;
    onOpenDocument?: (documentId: number) => void;
    onOpen?: (kind: EntityKind, id: number) => void;
    /** 文書の画面へ、選んだ条件を載せた状態で移る。台帳から文書を作る入口。 */
    onCompose?: (conditionIds: number[], eventIds?: number[], matterId?: number | null,
                 templateKey?: string | null, back?: DocBack | null,
                 revise?: { supersedesIds: number[]; reason: string } | null) => void;
  }
) {
  const readOnly = useReadOnly();
  const [tree, setTree] = useState<Tree>({ works: [], lineage: [] });
  const [keyword, setKeyword] = useKept("works.keyword", "");
  const search = useDebounced(keyword);
  const [includeArchived, setIncludeArchived] = useKept("works.archived", false);
  const [includeVoid, setIncludeVoid] = useKept("works.void", false);
  const [kindFilter, setKindFilter] = useKept<"all" | "source" | "work">("works.kind", "all");
  const [selected, setSelected] = useState<number | undefined>(initialId);
  useEffect(() => { onSelectId?.(selected); }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps
  // 「利用許諾計算」タブは閉じた（A-074）。報告・計算書は支払文書の「作家の報告と計算書」へ。
  // ほかの画面の「計算書を作る」から来たとき（#/works/<id>?tab=royalty）は「許諾料の計算書」を開く。
  // 作品台帳（発注台帳にならう 1 画面）：上の帯と「この作品の作業」の下にタブ。最初は「概要」。
  // 開いていたタブは作品ごとに覚える（別の画面へ飛んで戻ったとき、同じタブの続きから）。URL が指すタブが先。
  type WorkPane = "overview" | "conditions" | "work" | "royaltyMap" | "pubLedger" | "rights" | "matrix" | "paydocs" | "ledger" | "documents" | "timeline";
  const [keptPane, setKeptPane] = useKept<WorkPane>(initialId ? `works.pane.${initialId}` : null, "overview");
  const [urlPane, setUrlPane] = useState<WorkPane | null>(() => wantsWorkMatrix() ? "matrix" : wantsWorkRoyalty() ? "royaltyMap" : pubLedgerTarget() ? "pubLedger" : null);
  const pane = urlPane ?? keptPane;
  const setPane = (next: WorkPane) => { setUrlPane(null); setKeptPane(next); };
  /** 出版の台帳で選んでおく受取人（共著者の計算書がまだの回から来たとき）。 */
  const [pubFocus, setPubFocus] = useState<PubLedgerFocus | null>(() => pubLedgerTarget()?.focus ?? null);
  // 同じ作品のまま「出版の台帳」へ飛んだとき（作品の支払文書・作業から）。作品が変わるときは画面ごと作り直る。
  useEffect(() => {
    const onPop = () => {
      const t = pubLedgerTarget();
      if (!t || (t.workId !== null && t.workId !== selected)) return;
      setPane("pubLedger");
      setPubFocus(t.focus);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [selected]);
  /** 作品・条件を取り直したら増やす（「この作品の作業」を取り直す）。 */
  // 文書のポップアップを閉じたら読み直す（中で決定・送付・無効化したかもしれない）。
  useDocPopupClosed(() => setBoardTick((t) => t + 1));
  const [boardTick, setBoardTick] = useState(0);
  /** 支払文書のタブの見せ方：進み順（支払文書の表）か、条件ごと（回号・根拠の契約書・計算書）。 */
  const [payView, setPayView] = useState<"progress" | "conditions">("progress");
  /** 作品ごとの支払文書の数（一覧の札）。条件の付いた作品だけ聞く。 */
  const [payCounts, setPayCounts] = useState<Map<number, { make: number; unsent: number; await: number; overdue: number; wait: number; rounds: number }>>(new Map());
  useEffect(() => {
    const ids = tree.works.filter((w) => w.conditions > 0).map((w) => w.id).slice(0, 300);
    if (!ids.length) { setPayCounts(new Map()); return; }
    api.get<{ works: Array<{ id: number; make: number; unsent: number; await: number; overdue: number; wait: number; rounds: number }> }>(
      `/paydocs/by-work?ids=${ids.join(",")}`)
      .then((r) => setPayCounts(new Map(r.works.map((w) => [w.id, w]))))
      .catch(() => setPayCounts(new Map()));
  }, [tree]);
  const [work, setWork] = useState<WorkDetail | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [envelope, setEnvelope] = useState<RightsEnvelope | null>(null);
  const [conditions, setConditions] = useState<ConditionSummary[]>([]);
  /** 出版（紙・電子）の作者の条件があるか。あれば「出版の台帳」のタブを出す。 */
  const hasPub = conditions.some((c) => c.direction === "in" && (c.usageType === "pub_print" || c.usageType === "pub_digital") && c.status === "active");
  const [activity, setActivity] = useState<Activity | null>(null);
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [editing, setEditing] = useState<ConditionDetail | null>(null);
  const [creating, setCreating] = useState<"work" | "derivative" | "part" | "condition" | null>(null);
  /** クレジット表記の履歴（A-031）。重版で変わる著作権表示を適用開始日つきで持つ。 */
  const [credits, setCredits] = useState<Credit[]>([]);
  const [creditForm, setCreditForm] = useState<{ effectiveFrom: string; edition: string; copyrightNotice: string; thirdPartyRights: string; note: string } | null>(null);
  const reloadCredits = (id: number) =>
    api.get<{ credits: Credit[] }>(`/works/${id}/credits`).then((r) => setCredits(r.credits)).catch(() => setCredits([]));
  /** 電子書籍の配信コード（CID。A-069）。売上の取込が作品を当てる鍵。 */
  const [codes, setCodes] = useState<Array<{ cid: string; title: string | null; createdBy: string | null }>>([]);
  const [codeInput, setCodeInput] = useState("");
  const reloadCodes = (id: number) =>
    api.get<{ codes: typeof codes }>(`/works/${id}/ebook-codes`).then((r) => setCodes(r.codes)).catch(() => setCodes([]));
  async function addCode() {
    if (!work) return;
    const cid = codeInput.trim();
    if (!cid) return;
    setBusy(true); setError(null);
    try {
      await api.put(`/works/${work.id}/ebook-codes`, { cid, title: work.title });
      setCodeInput(""); await reloadCodes(work.id);
    } catch (e) { fail(e); } finally { setBusy(false); }
  }
  async function removeCode(cid: string) {
    if (!work) return;
    setBusy(true); setError(null);
    try { await api.del(`/works/${work.id}/ebook-codes/${encodeURIComponent(cid)}`); await reloadCodes(work.id); }
    catch (e) { fail(e); } finally { setBusy(false); }
  }
  /** 条件の行の下に開く「取り分（共著）」。条件の詳細（取り分つき）を読んで出す。 */
  const [sharesFor, setSharesFor] = useState<ConditionDetail | null>(null);
  async function openShares(id: number) {
    if (sharesFor?.id === id) { setSharesFor(null); return; }
    try { setSharesFor(await api.get<ConditionDetail>(`/conditions/${id}`)); } catch (e) { fail(e); }
  }
  const canHaveShares = (c: ConditionSummary) =>
    c.direction === "in" && c.kind === "license" && c.pricingModel === "revenue_rate" && c.status !== "void";
  async function addCredit() {
    if (!work || !creditForm) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      await api.post(`/works/${work.id}/credits`, {
        effectiveFrom: creditForm.effectiveFrom, edition: creditForm.edition.trim() || null,
        copyrightNotice: creditForm.copyrightNotice.trim(),
        thirdPartyRights: creditForm.thirdPartyRights.trim() || null, note: creditForm.note.trim() || null
      });
      setNotice(`クレジット表記を ${creditForm.effectiveFrom} から「${creditForm.copyrightNotice.trim()}」にしました`);
      setCreditForm(null);
      await reloadWork();
    } catch (e) { fail(e); } finally { setBusy(false); }
  }
  async function removeCredit(c: Credit) {
    if (!work) return;
    if (!confirm(`${c.effectiveFrom} からの表記「${c.copyrightNotice}」の行を消します。今の表記は残りの行から決まります。`)) return;
    setBusy(true); setError(null);
    try { await api.del(`/works/${work.id}/credits/${c.id}`); await reloadWork(); }
    catch (e) { fail(e); } finally { setBusy(false); }
  }
  const [moveTo, setMoveTo] = useState<string>("");
  const [moving, setMoving] = useState(false);
  const [mergeTo, setMergeTo] = useState<string>("");
  const [merging, setMerging] = useState(false);
  const [mergePreview, setMergePreview] = useState<WorkMergePreview | null>(null);
  const [newSource, setNewSource] = useState<{ title: string; titleKana: string } | null>(null);
  const [cleanup, setCleanup] = useState<{ conditions: LegacyCondition[]; works: LegacyWork[] } | null>(null);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  /** 作品をまたぐ 地域×言語の一覧。 */
  const [overviewOpen, setOverviewOpen] = useState(false);
  // 作品の条件をまとめて直す（料率・取り分・共著者・クレジット・取引モデル名）。
  const [bulkOpen, setBulkOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const fail = (e: unknown) => setError(e instanceof ApiError ? e.message : String(e));

  // 統合の下見。先を選んだら、何が移るか・止める理由を出してから「統合する」を押せるようにする（案件と同じ）。
  useEffect(() => {
    if (!merging || !work || !mergeTo) { setMergePreview(null); return; }
    let live = true;
    api.get<WorkMergePreview>(`/works/merge/preview?fromId=${work.id}&intoId=${mergeTo}`)
      .then((p) => { if (live) setMergePreview(p); })
      .catch((e) => { if (live) { setMergePreview(null); fail(e); } });
    return () => { live = false; };
  }, [merging, mergeTo, work?.id]);

  function reloadTree(select?: number) {
    const q = search.trim();
    return api.get<Tree>(`/works/tree?q=${encodeURIComponent(q)}&archived=${includeArchived ? 1 : 0}`)
      .then((r) => {
        setTree(r);
        if (select) setSelected(select);
        else if (!selected && isWideLayout() && r.works[0]) setSelected(r.works[0].id);
      })
      .catch(fail);
  }
  useEffect(() => { void reloadTree(); }, [search, includeArchived]);

  function reloadWork() {
    if (!selected) { setWork(null); return; }
    setChecked(new Set()); setEditing(null);
    return Promise.all([
      api.get<WorkDetail>(`/works/${selected}`),
      api.get<{ envelope: RightsEnvelope }>(`/works/${selected}/envelope`),
      api.get<{ conditions: ConditionSummary[] }>(`/conditions?workId=${selected}&void=${includeVoid ? 1 : 0}`),
      api.get<Activity>(`/works/${selected}/activity`)
    ]).then(([w, e, c, a]) => {
      setWork(w); setEnvelope(e.envelope); setConditions(c.conditions); setActivity(a); setBoardTick((t) => t + 1);
      setForm({
        title: w.title, titleKana: w.titleKana ?? "", kind: w.kind, status: w.status,
        businessLine: w.businessLine ?? "", remarks: w.remarks ?? "", sourceTitle: w.sourceTitle ?? ""
      });
      void reloadCredits(w.id);
      void reloadCodes(w.id);
      setSharesFor(null);
    }).catch(fail);
  }
  useEffect(() => { void reloadWork(); }, [selected, includeVoid]);

  function reloadCleanup() {
    return api.get<{ conditions: LegacyCondition[]; works: LegacyWork[] }>("/cleanup/legacy")
      .then(setCleanup).catch(fail);
  }
  useEffect(() => { if (cleanupOpen && !cleanup) void reloadCleanup(); }, [cleanupOpen]);

  // ---- ツリー（親のある作品は親の下に。原作を先に） ----
  //
  // 親は原作とは限らない。自社作品の下に派生作品がぶら下がることもある
  // （星降る夜のミュゼ → 繁体字版）。原作の下だけを見ていると、そういう
  // 派生作品がどこにも出ない。親が一覧に居るなら、その下に出す。
  const grouped = useMemo(() => {
    const byId = new Map(tree.works.map((w) => [w.id, w]));
    const childrenOf = new Map<number, TreeWork[]>();
    const hasParent = new Set<number>();
    for (const l of tree.lineage) {
      const child = byId.get(l.childId);
      if (!child || !byId.has(l.parentId)) continue;
      if ((childrenOf.get(l.parentId) ?? []).some((c) => c.id === child.id)) continue;
      hasParent.add(child.id);
      childrenOf.set(l.parentId, [...(childrenOf.get(l.parentId) ?? []), child]);
    }
    const roots = tree.works.filter((w) => !hasParent.has(w.id));
    const sources = roots.filter((w) => w.kind === "source_ip");
    const loose = roots.filter((w) => w.kind !== "source_ip");
    return { sources, loose, childrenOf };
  }, [tree]);

  const sourceOptions = useMemo(
    () => tree.works
      .filter((w) => w.kind === "source_ip" && w.id !== selected)
      .map((w) => ({ value: String(w.id), label: w.title, hint: w.workCode })),
    [tree, selected]);
  const moveOptions = useMemo(
    () => tree.works.filter((w) => w.id !== selected)
      .map((w) => ({ value: String(w.id), label: w.title, hint: `${w.workCode ?? ""} ${KIND_LABEL[w.kind] ?? ""}`.trim() })),
    [tree, selected]);

  // ---- 作品の保存 ----
  const dirty = work && (
    form.title !== work.title || form.titleKana !== (work.titleKana ?? "") ||
    form.kind !== work.kind || form.status !== work.status ||
    form.businessLine !== (work.businessLine ?? "") || form.remarks !== (work.remarks ?? "") ||
    (form.sourceTitle ?? "") !== (work.sourceTitle ?? ""));

  async function saveWork() {
    if (!work) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      await api.patch(`/works/${work.id}`, {
        title: form.title.trim(), titleKana: form.titleKana.trim() || null,
        kind: form.kind, status: form.status,
        businessLine: form.businessLine.trim() || null, remarks: form.remarks.trim() || null,
        // 原作名は変えたときだけ送る（196 の前の DB で、触っていない人の保存を止めない）。
        ...((form.sourceTitle ?? "") !== (work.sourceTitle ?? "") ? { sourceTitle: (form.sourceTitle ?? "").trim() || null } : {})
      });
      setNotice("作品を保存しました");
      await Promise.all([reloadTree(), reloadWork()]);
    } catch (e) { fail(e); } finally { setBusy(false); }
  }

  async function setSources(ids: number[]) {
    if (!work) return;
    setBusy(true); setError(null);
    try {
      await api.put(`/works/${work.id}/sources`, { parentIds: ids });
      setNotice("原作を付け替えました");
      await Promise.all([reloadTree(), reloadWork()]);
    } catch (e) { fail(e); } finally { setBusy(false); }
  }

  /**
   * 統合。条件・パート・系譜を先へ付け替え、この作品は終了にして統合先を記録する。
   * 移行データの表記違いをまとめるための操作なので、実績のある条件も一緒に動く
   * （条件の work_id を付け替えるだけで、条件の中身は変わらない）。
   */
  async function mergeWork() {
    if (!work || !mergeTo || !mergePreview || mergePreview.blockers.length) return;
    const target = mergePreview.into;
    const m = mergePreview.moves;
    const warn = mergePreview.warnings.length ? `\n注意：${mergePreview.warnings.join("／")}` : "";
    if (!confirm(`「${work.title}」を「${target.title}」にまとめます。\n` +
                 `条件 ${m.conditions} 件（生きている ${m.activeConditions}）・実績 ${m.events}・刊行物 ${m.editions}・` +
                 `パート ${m.parts} 件・案件 ${m.matters + m.links}・原作の繋がり ${m.lineage} を移し、` +
                 `「${work.title}」は終了になります。あとで「統合を取り消す」で戻せます。${warn}\nよろしいですか？`)) return;
    setBusy(true); setError(null);
    try {
      const r = await api.post<{ moved: { conditions: number; parts: number; lineage: number } & Record<string, number> }>(
        `/works/${work.id}/merge`, { intoId: Number(mergeTo) });
      setNotice(`「${target.title}」にまとめました（条件 ${r.moved.conditions}・実績 ${r.moved.condition_events ?? 0}・` +
                `刊行物 ${r.moved.work_editions ?? 0}・パート ${r.moved.parts}・系譜 ${r.moved.lineage}）`);
      setMerging(false); setMergeTo(""); setMergePreview(null);
      setSelected(Number(mergeTo));
      await reloadTree();
    } catch (e) { fail(e); } finally { setBusy(false); }
  }

  /** 統合の取り消し。統合のときに移した条件・実績・刊行物などを戻し、この作品を元の状態に戻す。 */
  async function unmergeWork() {
    if (!work?.mergedInto) return;
    if (!confirm(`「${work.title}」の統合を取り消します。\n` +
                 `統合のときに「${work.mergedInto.title}」へ移した条件・実績・刊行物・パートをこの作品へ戻します` +
                 `（統合後に先で作ったものは先に残ります）。よろしいですか？`)) return;
    setBusy(true); setError(null);
    try {
      const r = await api.post<{ restored: Record<string, number> }>(`/works/${work.id}/unmerge`, {});
      setNotice(`統合を取り消しました（条件 ${r.restored.conditions ?? 0}・実績 ${r.restored.condition_events ?? 0}・` +
                `刊行物 ${r.restored.work_editions ?? 0}・パート ${r.restored.parts ?? 0} を戻しました）`);
      await Promise.all([reloadTree(), reloadWork()]);
    } catch (e) { fail(e); } finally { setBusy(false); }
  }

  /** 原作をその場で登録して、この作品に付ける。登録してから探し直す往復を無くす。 */
  async function createSourceAndAttach() {
    if (!work || !newSource || !newSource.title.trim()) return;
    setBusy(true); setError(null);
    try {
      const made = await api.post<{ id: number }>("/works", {
        title: newSource.title.trim(), titleKana: newSource.titleKana.trim() || null,
        kind: "source_ip", status: "released"
      });
      await api.put(`/works/${work.id}/sources`, { parentIds: [...work.sources.map((s) => s.id), made.id] });
      setNotice(`原作「${newSource.title.trim()}」を登録して付けました`);
      setNewSource(null);
      await Promise.all([reloadTree(), reloadWork()]);
    } catch (e) { fail(e); } finally { setBusy(false); }
  }

  async function archiveWork() {
    if (!work) return;
    const reason = prompt(`作品「${work.title}」を終了にします。理由を書いてください。`);
    if (!reason?.trim()) return;
    setBusy(true); setError(null);
    try {
      await api.post(`/works/${work.id}/archive`, { reason: reason.trim() });
      setNotice("終了にしました。条件が無ければ削除できます");
      setIncludeArchived(true);
      await Promise.all([reloadTree(), reloadWork()]);
    } catch (e) { fail(e); } finally { setBusy(false); }
  }

  async function removeWork() {
    if (!work) return;
    if (!confirm(`作品「${work.title}」を削除します。元に戻せません。よろしいですか？`)) return;
    setBusy(true); setError(null);
    try {
      await api.del(`/works/${work.id}`);
      setNotice(`作品「${work.title}」を削除しました`);
      setSelected(undefined); setWork(null);
      await reloadTree();
    } catch (e) { fail(e); } finally { setBusy(false); }
  }

  // ---- パート ----
  async function savePart(p: Part, patch: Partial<Part>) {
    if (!work) return;
    setError(null);
    try {
      await api.patch(`/works/${work.id}/parts/${p.id}`, patch);
      await reloadWork();
    } catch (e) { fail(e); }
  }
  async function removePart(p: Part) {
    if (!work) return;
    if (!confirm(`パート「${p.name}」を削除します。よろしいですか？`)) return;
    setError(null);
    try {
      await api.del(`/works/${work.id}/parts/${p.id}`);
      await Promise.all([reloadTree(), reloadWork()]);
    } catch (e) { fail(e); }
  }

  // ---- 条件（取引モデル） ----
  const toggle = (id: number) => setChecked((prev) => {
    const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next;
  });
  const picked = conditions.filter((c) => checked.has(c.id));
  /** 契約期間の更新。対象の条件と新しい終了日。 */
  const [renewing, setRenewing] = useState<{ ids: number[]; newEnd: string } | null>(null);
  const plusMonths = (iso: string | null, months: number) => {
    const d = iso ? new Date(`${iso}T00:00:00Z`) : new Date();
    const y = d.getUTCFullYear(), m = d.getUTCMonth(), day = d.getUTCDate();
    const lastSrc = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const lastDst = new Date(Date.UTC(y, m + months + 1, 0)).getUTCDate();
    return new Date(Date.UTC(y, m + months, day === lastSrc ? lastDst : Math.min(day, lastDst))).toISOString().slice(0, 10);
  };
  const latestEnd = (ids: number[]) => conditions.filter((c) => ids.includes(c.id)).map((c) => c.termEnd).filter(Boolean).sort().slice(-1)[0] ?? null;
  const startRenew = (ids: number[]) => setRenewing({ ids, newEnd: plusMonths(latestEnd(ids), 12) });
  async function renewTerm() {
    if (!renewing) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const r = await api.post<{ done: Array<{ conditionNo: string | null; mode: string; from: string | null; to: string }>;
                                 failed: Array<{ id: number; error: string }> }>("/conditions-renew-term",
        { ids: renewing.ids, newEnd: renewing.newEnd });
      const revised = r.done.filter((d) => d.mode === "revised").length;
      const failedText = r.failed.map((f) => `${conditions.find((c) => c.id === f.id)?.conditionNo ?? `#${f.id}`}：${f.error}`).join(" ／ ");
      // 1 本も更新できなかったときは「更新しました」と言わない。
      if (!r.done.length) { setError(`契約期間は更新していません。${failedText}`); setRenewing(null); return; }
      setNotice(`契約期間を ${renewing.newEnd} まで更新しました（${r.done.length} 本${revised ? `。うち ${revised} 本は支払があるので改訂（新版）` : ""}）`
        + (r.failed.length ? `。できなかったもの：${failedText}` : ""));
      setRenewing(null);
      await reloadWork();
    } catch (e) { setError((e as ApiError).message); }
    finally { setBusy(false); }
  }

  async function openEdit(id: number) {
    setError(null);
    try { setEditing(await api.get<ConditionDetail>(`/conditions/${id}`)); }
    catch (e) { fail(e); }
  }

  async function removeCondition(c: ConditionSummary) {
    if (!confirm(`条件 ${c.conditionNo ?? `#${c.id}`}「${c.name}」を削除します。元に戻せません。よろしいですか？`)) return;
    setBusy(true); setError(null);
    try {
      await api.del(`/conditions/${c.id}`);
      setNotice(`条件 ${c.conditionNo ?? `#${c.id}`} を削除しました`);
      await Promise.all([reloadTree(), reloadWork()]);
    } catch (e) { fail(e); } finally { setBusy(false); }
  }

  async function unvoidCondition(c: ConditionSummary) {
    const reason = prompt(`条件 ${c.conditionNo ?? `#${c.id}`}「${c.name}」の無効化を取り消して有効に戻します。理由を書いてください。`);
    if (!reason?.trim()) return;
    setBusy(true); setError(null);
    try {
      await api.post(`/conditions/${c.id}/unvoid`, { reason: reason.trim() });
      setNotice(`${c.conditionNo ?? `#${c.id}`} を有効に戻しました`);
      await reloadWork(); void reloadTree();
    } catch (e) { setError((e as ApiError).message); }
    finally { setBusy(false); }
  }

  async function voidPicked() {
    if (!picked.length) return;
    const reason = prompt(`条件 ${picked.length} 件を無効化します。理由を書いてください（全件に同じ理由が付きます）。`);
    if (!reason?.trim()) return;
    setBusy(true); setError(null);
    const r = await runEach(picked, (c) => c.conditionNo ?? `#${c.id}`,
      (c) => api.post(`/conditions/${c.id}/void`, { reason: reason.trim() }));
    setBusy(false);
    setNotice(`${r.ok} 件を無効化しました。「無効化済みも」を付けると見えます。何も指していなければ、そこから削除できます`);
    if (r.failed.length) setError(r.failed.join("\n"));
    await Promise.all([reloadTree(), reloadWork()]);
  }

  async function movePicked() {
    if (!picked.length || !moveTo) return;
    const target = tree.works.find((w) => String(w.id) === moveTo);
    if (!confirm(`条件 ${picked.length} 件を「${target?.title ?? moveTo}」へ移します。実績のある条件は改訂（新版）になります。よろしいですか？`)) return;
    setBusy(true); setError(null);
    const r = await runEach(picked, (c) => c.conditionNo ?? `#${c.id}`,
      (c) => api.patch(`/conditions/${c.id}`, { workId: Number(moveTo) }));
    setBusy(false); setMoving(false); setMoveTo("");
    setNotice(`${r.ok} 件を「${target?.title ?? ""}」へ移しました`);
    if (r.failed.length) setError(r.failed.join("\n"));
    await Promise.all([reloadTree(), reloadWork()]);
  }

  // ---- 棚卸し ----
  const [cleanupChecked, setCleanupChecked] = useState<Set<string>>(new Set());
  const [onlyUnused, setOnlyUnused] = useState(true);
  const toggleCleanup = (key: string) => setCleanupChecked((prev) => {
    const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next;
  });
  const pickedLegacyConditions = (cleanup?.conditions ?? []).filter((c) => cleanupChecked.has(`c${c.id}`));
  const pickedLegacyWorks = (cleanup?.works ?? []).filter((w) => cleanupChecked.has(`w${w.id}`));

  async function cleanupRun(
    kind: "void" | "delete" | "archive" | "delete-work"
  ) {
    setBusy(true); setError(null); setNotice(null);
    let r: { ok: number; failed: string[] };
    if (kind === "void") {
      const reason = prompt(`移行データの条件 ${pickedLegacyConditions.length} 件を無効化します。理由を書いてください。`);
      if (!reason?.trim()) { setBusy(false); return; }
      r = await runEach(pickedLegacyConditions, (c) => c.conditionNo ?? `#${c.id}`,
        (c) => api.post(`/conditions/${c.id}/void`, { reason: reason.trim() }));
    } else if (kind === "delete") {
      if (!confirm(`条件 ${pickedLegacyConditions.length} 件を削除します。元に戻せません。よろしいですか？`)) { setBusy(false); return; }
      r = await runEach(pickedLegacyConditions, (c) => c.conditionNo ?? `#${c.id}`,
        (c) => api.del(`/conditions/${c.id}`));
    } else if (kind === "archive") {
      const reason = prompt(`移行データの作品 ${pickedLegacyWorks.length} 件を終了にします。理由を書いてください。`);
      if (!reason?.trim()) { setBusy(false); return; }
      r = await runEach(pickedLegacyWorks, (w) => w.title,
        (w) => api.post(`/works/${w.id}/archive`, { reason: reason.trim() }));
    } else {
      if (!confirm(`作品 ${pickedLegacyWorks.length} 件を削除します。元に戻せません。よろしいですか？`)) { setBusy(false); return; }
      r = await runEach(pickedLegacyWorks, (w) => w.title, (w) => api.del(`/works/${w.id}`));
    }
    setBusy(false);
    setNotice(`${r.ok} 件できました${r.failed.length ? `。${r.failed.length} 件はできませんでした` : ""}`);
    if (r.failed.length) setError(r.failed.join("\n"));
    setCleanupChecked(new Set());
    await Promise.all([reloadCleanup(), reloadTree(), reloadWork()]);
  }

  const editable = !readOnly;
  /** 1つの作品と、その下の作品（3段まで。輪は setSources で止めてある）。 */
  const renderNode = (w: TreeWork, depth = 0): ReactElement => (
    <div key={w.id}>
      <button className={`node${depth ? " child" : ""}`} aria-pressed={w.id === selected}
              style={depth > 1 ? { marginLeft: 18 * depth } : undefined}
              onClick={() => { setNotice(null); setError(null); setSelected(w.id); }}>
        {w.kind === "source_ip" && <span className="tag accent">原作</span>}
        {w.kind !== "source_ip" && depth === 0 && w.conditions > 0 && !tree.lineage.some((l) => l.childId === w.id) && (
          <span className="tag" title="原作が別に無く、この作品自身に条件が付いている（原作と同じ名前の自社作品）">原作を兼ねる</span>
        )}
        <span className="grow">{w.title}{w.sourceTitle && <span className="faint">（原作 {w.sourceTitle}）</span>}</span>
        {w.legacy && <span className="faint" title="V2 から移した作品">移行</span>}
        {w.mergedIntoId ? <span className="faint">統合済</span> : w.status === "archived" && <span className="faint">終了</span>}
        <PayBadge c={payCounts.get(w.id)} />
        <span className="faint num">{w.conditions}</span>
      </button>
      {depth < 3 && kindFilter === "all" && (grouped.childrenOf.get(w.id) ?? []).map((c) => renderNode(c, depth + 1))}
    </div>
  );

  return (
    <section className={`workspace${selected ? " picked" : ""}`}>
      <header className="workspace-head">
        <h1>作品台帳</h1>
        <p>作品と条件（利用形態ごとに1本）をここで直す。原作は作品の「原作名」で持つ（利用許諾計算書の原著作物名に出る）。条件の中身（予定・実績・計算書）は条件明細で扱う。</p>
      </header>

      {error && <div className="alert" style={{ whiteSpace: "pre-wrap" }}>{error}</div>}
      {notice && <div className="note ok">{notice}</div>}

      <div className="row">
        {editable && creating === null && (<>
          <button className="btn primary btn-sm" onClick={() => setCreating("work")}>作品を登録</button>
          <button className="btn btn-sm" onClick={() => setCreating("derivative")}
                  title="シリーズのグッズ・アニメ化など。配下の書籍を原作としてまとめて付けた作品を作る（二次利用追加条件書・計算書の単位）">
            二次利用の作品を作る</button>
          {/* CSV の一括登録は 一括処理 › まとめて登録・更新する へ（取込の入口は 1 つ。docs/navigation.md）。 */}
          {onOpenImport && <button className="btn btn-sm" onClick={() => onOpenImport({ kind: "works" })}
                  title="作品を CSV でまとめて登録する（一括処理 › まとめて登録・更新する）">↑ 作品を一括登録</button>}
          {onOpenImport && <button className="btn btn-sm" onClick={() => onOpenImport({ kind: "license_conditions" })}
                  title="作品に紐づく利用許諾条件を CSV でまとめて登録する（一括処理 › まとめて登録・更新する）">↑ 条件を一括登録</button>}
        </>)}
        {editable && (
          <button className="btn btn-sm" style={{ marginLeft: "auto" }} aria-pressed={bulkOpen} onClick={() => setBulkOpen((v) => !v)}
                  title="作品を探して表に置き、料率・取り分・共著者・クレジット表記・取引モデル名をまとめて直す">まとめて直す</button>
        )}
        <button className="btn btn-sm" style={editable ? undefined : { marginLeft: "auto" }} aria-pressed={overviewOpen}
                onClick={() => setOverviewOpen((v) => !v)}
                title="作品をまたいで、どの言語をどこに許諾しているかを一覧で見る">地域×言語の一覧</button>
        <button className="btn btn-sm" aria-pressed={cleanupOpen}
                onClick={() => setCleanupOpen((v) => !v)}>
          移行データの棚卸し{cleanup ? `（条件 ${cleanup.conditions.length}・作品 ${cleanup.works.length}）` : ""}
        </button>
      </div>

      {creating === "work" && (
        <WorkCreateForm onDone={(r) => { setCreating(null); void reloadTree(r.id); }}
                        onCancel={() => setCreating(null)} />
      )}
      {creating === "derivative" && (
        <DerivativeWorkForm onDone={(r) => { setCreating(null); setNotice(`二次利用の作品「${r.title}」を作りました`); void reloadTree(r.id); }}
                            onCancel={() => setCreating(null)} />
      )}
      {bulkOpen && (
        <WorkMatrixEditor onClose={() => setBulkOpen(false)} initialWorkIds={selected ? [selected] : []}
          onOpenCondition={onOpenCondition} />
      )}
      {overviewOpen && (
        <RightsMatrixOverview onClose={() => setOverviewOpen(false)}
          onOpenWork={(id) => { setSelected(id); setPane("matrix"); setOverviewOpen(false); }} />
      )}

      {cleanupOpen && (
        <div className="panel">
          <div className="panel-hd">
            <h2>移行データの棚卸し</h2>
            <span className="faint">V2 から移したもの。「使っていない」は実績・文書・支払・計算書・案件のどれにも指されていない</span>
            <label className="ledger-check" style={{ marginLeft: "auto" }}>
              <input type="checkbox" checked={onlyUnused} onChange={(e) => setOnlyUnused(e.target.checked)} />
              使っていないものだけ
            </label>
          </div>
          {!cleanup ? <div className="panel-bd faint">読み込み中…</div> : (
            <div className="panel-bd stack">
              <div className="row">
                <b>条件</b>
                <span className="faint">選択 {pickedLegacyConditions.length} 件</span>
                {editable && (<>
                  <button className="btn btn-sm" disabled={busy || !pickedLegacyConditions.length}
                          onClick={() => void cleanupRun("void")}>選択を無効化</button>
                  <button className="btn btn-sm" disabled={busy || !pickedLegacyConditions.length}
                          onClick={() => void cleanupRun("delete")}>選択を削除（無効化済みのみ）</button>
                </>)}
              </div>
              <div className="tablewrap">
                <table>
                  <thead><tr><th></th><th>番号</th><th>向き</th><th>名前</th><th>相手先</th><th>作品</th>
                             <th>状態</th><th>指しているもの</th></tr></thead>
                  <tbody>
                    {cleanup.conditions.filter((c) => !onlyUnused || c.unused).slice(0, 300).map((c) => (
                      <tr key={c.id} aria-selected={cleanupChecked.has(`c${c.id}`)}>
                        <td><input type="checkbox" checked={cleanupChecked.has(`c${c.id}`)}
                                   onChange={() => toggleCleanup(`c${c.id}`)} /></td>
                        <td className="code">{c.conditionNo ?? `#${c.id}`}</td>
                        <td><span className={`tag ${c.direction}`}>{c.direction.toUpperCase()}</span></td>
                        <td>{c.name}</td>
                        <td>{c.counterparty ?? "—"}</td>
                        <td>{c.work ?? "—"}</td>
                        <td><StatusTag kind="condition" value={c.status} /></td>
                        <td className="faint">
                          {c.unused ? "（無し）" : [
                            c.used.events && `実績 ${c.used.events}`, c.used.documents && `文書 ${c.used.documents}`,
                            c.used.payments && `支払 ${c.used.payments}`, c.used.statements && `計算書 ${c.used.statements}`,
                            c.used.matters && `案件 ${c.used.matters}`, c.used.outRefs && `アウト参照 ${c.used.outRefs}`,
                            c.used.children && `派生 ${c.used.children}`
                          ].filter(Boolean).join("・")}
                        </td>
                      </tr>
                    ))}
                    {!cleanup.conditions.filter((c) => !onlyUnused || c.unused).length && (
                      <tr><td colSpan={8} className="faint">該当する条件はありません</td></tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div className="row">
                <b>作品</b>
                <span className="faint">選択 {pickedLegacyWorks.length} 件。条件が1本も無い作品だけ削除できる</span>
                {editable && (<>
                  <button className="btn btn-sm" disabled={busy || !pickedLegacyWorks.length}
                          onClick={() => void cleanupRun("archive")}>選択を終了に</button>
                  <button className="btn btn-sm" disabled={busy || !pickedLegacyWorks.length}
                          onClick={() => void cleanupRun("delete-work")}>選択を削除（終了済みのみ）</button>
                </>)}
              </div>
              <div className="tablewrap">
                <table>
                  <thead><tr><th></th><th>コード</th><th>題名</th><th>種別</th><th>状態</th><th>指しているもの</th></tr></thead>
                  <tbody>
                    {cleanup.works.filter((w) => !onlyUnused || w.unused).slice(0, 300).map((w) => (
                      <tr key={w.id} aria-selected={cleanupChecked.has(`w${w.id}`)}>
                        <td><input type="checkbox" checked={cleanupChecked.has(`w${w.id}`)}
                                   onChange={() => toggleCleanup(`w${w.id}`)} /></td>
                        <td className="code">{w.workCode ?? `#${w.id}`}</td>
                        <td><button className="btn btn-sm" onClick={() => setSelected(w.id)}>{w.title}</button></td>
                        <td>{KIND_LABEL[w.kind] ?? w.kind}</td>
                        <td><StatusTag kind="work" value={w.status} /></td>
                        <td className="faint">
                          {w.unused ? `（無し）${w.used.parts ? `パート ${w.used.parts}` : ""}` : [
                            w.used.conditions && `条件 ${w.used.conditions}`,
                            w.used.voidConditions && `無効化した条件 ${w.used.voidConditions}`,
                            w.used.children && `原作にしている作品 ${w.used.children}`
                          ].filter(Boolean).join("・")}
                        </td>
                      </tr>
                    ))}
                    {!cleanup.works.filter((w) => !onlyUnused || w.unused).length && (
                      <tr><td colSpan={6} className="faint">該当する作品はありません</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="ledger">
        {/* ---- 左：作品を選ぶ ---- */}
        <div className="panel md-list">
          <div className="panel-hd">
            <h2>作品を選ぶ</h2>
            <span className="faint num">{tree.works.length}</span>
          </div>
          <div className="panel-bd stack" style={{ gap: 8 }}>
            <ListSearch value={keyword} onChange={setKeyword}
              placeholder="作品名・コード・カナ・取引先" label="作品を絞り込む" />
            <div className="row" style={{ gap: 6 }}>
              {([["all", "すべて"], ["source", "原作"], ["work", "作品"]] as const).map(([v, l]) => (
                <button key={v} className="chip" aria-pressed={kindFilter === v} onClick={() => setKindFilter(v)}>{l}</button>
              ))}
              <label className="ledger-check" style={{ marginLeft: "auto" }}>
                <input type="checkbox" checked={includeArchived} onChange={(e) => setIncludeArchived(e.target.checked)} />
                終了も
              </label>
            </div>
          </div>
          <div className="ledger-tree">
            {kindFilter !== "work" && grouped.sources.map((s) => (
              <div key={s.id} className="group">{renderNode(s)}</div>
            ))}
            {kindFilter !== "source" && grouped.loose.length > 0 && (
              <div className="group">
                {kindFilter === "all" && grouped.sources.length > 0 && (
                  <div className="faint" style={{ padding: "6px 8px 2px" }}>原作の付いていない作品</div>
                )}
                {(kindFilter === "work"
                  ? tree.works.filter((w) => w.kind !== "source_ip")
                  : grouped.loose).map((w) => renderNode(w))}
              </div>
            )}
            {!tree.works.length && (
              <div className="faint" style={{ padding: 8 }}>
                {search.trim() ? `「${search}」に一致する作品はありません` : "作品がありません"}
              </div>
            )}
          </div>
        </div>

        {/* ---- 右：選んだ作品 ---- */}
        <div className="stack md-detail">
          <DetailBack label="作品" count={tree.works.length} onBack={() => setSelected(undefined)} />
          {!work && <div className="panel"><div className="panel-bd faint">左から作品を選んでください</div></div>}
          {work && (
            <WorkBoardStrip workId={work.id} code={work.workCode ?? `#${work.id}`} title={work.title}
                            kindLabel={KIND_LABEL[work.kind] ?? work.kind}
                            status={<StatusTag kind="work" value={work.status} />}
                            conditionCount={conditions.filter((c) => c.status !== "void").length}
                            tick={boardTick}
                            onOpenTab={(tab) => setPane(tab)} onOpenDocument={onOpenDocument} />
          )}
          {work && (
            <div className="tabs" role="tablist" aria-label="作品の見出し">
              {/* 流れの縮図・直近のお金・支払・書類の状況・最近の経過。 */}
              <button role="tab" aria-selected={pane === "overview"} onClick={() => setPane("overview")}>概要</button>
              {/* 条件（利用形態ごとに 1 本）と許諾できる上限。 */}
              <button role="tab" aria-selected={pane === "conditions"} onClick={() => setPane("conditions")}>条件</button>
              {/* 作者（IN）・作品の系譜・許諾先（OUT）とその対応、直近のお金（docs/navigation.md §5）。通知書・承諾書もここから。 */}
              <button role="tab" aria-selected={pane === "rights"} onClick={() => setPane("rights")}>権利とお金の流れ</button>
              <button role="tab" aria-selected={pane === "royaltyMap"} onClick={() => setPane("royaltyMap")}>許諾料の計算書</button>
              {/* 出版（紙・電子）の作者の条件の一括の回・報告 → 計算書 → 支払（画面を移らない。PubLedger.tsx）。 */}
              {hasPub && <button role="tab" aria-selected={pane === "pubLedger"} onClick={() => setPane("pubLedger")}>出版の台帳</button>}
              <button role="tab" aria-selected={pane === "paydocs"} onClick={() => setPane("paydocs")}>支払文書</button>
              {/* この作品の条件を載せた文書を、種類ごとに決定・送付・署名の段階つきで。 */}
              <button role="tab" aria-selected={pane === "documents"} onClick={() => setPane("documents")}>書類</button>
              {/* この作品・条件・文書・支払・計算書で起きたこと（監査記録から）。 */}
              <button role="tab" aria-selected={pane === "timeline"} onClick={() => setPane("timeline")}>経過</button>
              {/* 許諾地域 × 許諾言語。どこを誰に出したか・空き・独占のぶつかりを表で。 */}
              <button role="tab" aria-selected={pane === "matrix"} onClick={() => setPane("matrix")}>地域×言語</button>
              {/* 案件の「条件ごと」と同じ表を、作品 1 点で（案件をまたいで）。条件・実績・発注書・検収書・支払を 1 行で直す。 */}
              <button role="tab" aria-selected={pane === "ledger"} onClick={() => setPane("ledger")}>条件ごと</button>
              {/* 題名・種別・クレジット・製品・CID・原作・パート・つながり。 */}
              <button role="tab" aria-selected={pane === "work"} onClick={() => setPane("work")}>作品情報</button>
            </div>
          )}
          {work && pane === "documents" && hasPub && (
            /* 共著の作品なら、共著者 1 人ずつの契約書（共著用の出版許諾契約書）をここから作る。 */
            <WorkCoauthorContracts workId={work.id} onOpenDocument={onOpenDocument} />
          )}
          {work && pane === "documents" && (
            <WorkDocuments workId={work.id} onOpenDocument={onOpenDocument} />
          )}
          {work && pane === "overview" && (
            <WorkOverview workId={work.id} payments={activity?.payments ?? []}
                          onOpenTab={(tab) => setPane(tab)} onOpenDocument={onOpenDocument} onOpenCondition={onOpenCondition} />
          )}
          {work && pane === "timeline" && (
            <WorkTimeline workId={work.id} onOpenDocument={onOpenDocument} onOpenCondition={onOpenCondition} />
          )}
          {work && pane === "ledger" && (
            <WorkLedger workId={work.id} onOpenCondition={onOpenCondition} onOpenDocument={onOpenDocument}
              onCompose={(ids, eventIds, mid, templateKey) => onCompose?.(ids, eventIds, mid ?? null, templateKey)}
              onChanged={() => { void reloadWork(); void reloadTree(); }} />
          )}
          {work && pane === "pubLedger" && hasPub && (
            <PubLedger workId={work.id} onOpenCondition={onOpenCondition} focus={pubFocus} />
          )}
          {work && pane === "royaltyMap" && (
            <RoyaltyMap workId={work.id} onOpenCondition={onOpenCondition} onOpenDocument={(id) => onOpenDocument?.(id)}
                        onOpenFlow={() => setPane("rights")}
                        onCompose={(ids, eventIds, templateKey) => onCompose?.(ids, eventIds, null, templateKey)} />
          )}
          {work && pane === "rights" && (
            <WorkAllocationPanel workId={work.id} onOpenCondition={onOpenCondition} />
          )}
          {work && pane === "rights" && (
            <WorkRightsFlow workId={work.id} onOpenCondition={onOpenCondition} onOpenWork={(id) => setSelected(id)}
                            onOpenCheck={onOpenCheck}
                            onOpenRoyalty={() => setPane("royaltyMap")}
                            onOpenDocument={onOpenDocument}
                            onChanged={() => { void reloadWork(); void reloadTree(); }} />
          )}
          {work && pane === "matrix" && (
            <WorkRightsMatrix workId={work.id} onOpenCondition={onOpenCondition} onOpenWork={(id) => setSelected(id)} />
          )}
          {work && pane === "paydocs" && (
            <div className="stack">
              {/* 以前の「回と文書」タブはここの「条件ごと」に入れた。 */}
              <div className="chips" role="group" aria-label="支払文書の見せ方">
                <button className="chip" aria-pressed={payView === "progress" || !payDocs} disabled={!payDocs}
                        onClick={() => setPayView("progress")}>進み順（作る → 送る → 受領 → 支払）</button>
                <button className="chip" aria-pressed={payView === "conditions" || !payDocs}
                        onClick={() => setPayView("conditions")}>条件ごと（回号・根拠の契約書・計算書）</button>
              </div>
              {payView === "progress" && payDocs ? (
                <PayDocsWorkspace scope={{ workId: work.id }} onOpenCondition={onOpenCondition}
                                  onOpenDocument={(id) => onOpenDocument?.(id)} onOpenDraft={payDocs.onOpenDraft}
                                  onIssueRound={payDocs.onIssueRound}
                                  onComposeEvents={(ids, events, key) => onCompose?.(ids, events, null, key)}
                                  onOpenAuthor={payDocs.onOpenAuthor} />
              ) : (
                <WorkRounds workId={work.id} onOpenCondition={onOpenCondition} onOpenDocument={onOpenDocument} />
              )}
            </div>
          )}
          {work && (pane === "work" || pane === "conditions") && (<>
            {pane === "work" && (<>
            <div className="panel">
              <div className="panel-hd">
                <h2 className="code">{work.workCode ?? `#${work.id}`}</h2>
                <span className="tag accent">{KIND_LABEL[work.kind] ?? work.kind}</span>
                <StatusTag kind="work" value={work.status} />
                {work.legacy && <span className="tag">V2 から移行</span>}
                {work.mergedInto && (<>
                  <button className="btn btn-sm" onClick={() => setSelected(work.mergedInto!.id)}>
                    → {work.mergedInto.workCode ?? `#${work.mergedInto.id}`} {work.mergedInto.title} にまとめ済み
                  </button>
                  {editable && (
                    <button className="btn btn-sm" disabled={busy} onClick={() => void unmergeWork()}>統合を取り消す</button>
                  )}
                </>)}
                {editable && !work.mergedInto && (
                  <span className="row" style={{ marginLeft: "auto" }}>
                    {!merging && work.status !== "archived" && (
                      <button className="btn btn-sm" disabled={busy} onClick={() => setMerging(true)}>別の作品に統合</button>
                    )}
                    {work.status !== "archived"
                      ? <button className="btn btn-sm" disabled={busy} onClick={() => void archiveWork()}>終了にする</button>
                      : <button className="btn btn-sm" disabled={busy} onClick={() => void removeWork()}>削除する</button>}
                    <button className="btn btn-sm primary" disabled={busy || !dirty || !form.title.trim()}
                            onClick={() => void saveWork()}>保存</button>
                  </span>
                )}
              </div>
              {merging && (
                <div className="panel-bd row" style={{ borderBottom: "1px solid var(--line)" }}>
                  <b>まとめる先</b>
                  <div style={{ minWidth: 320 }}>
                    <SearchSelect value={mergeTo} placeholder="残す側の作品を探す" autoFocus
                      options={moveOptions.filter((o) => {
                        const t = tree.works.find((x) => String(x.id) === o.value);
                        return t && t.status !== "archived" && !t.mergedIntoId;
                      })}
                      onChange={(v) => setMergeTo(v)} />
                  </div>
                  <button className="btn btn-sm primary" disabled={busy || !mergeTo || !mergePreview || mergePreview.blockers.length > 0}
                          onClick={() => void mergeWork()}>
                    {mergePreview?.warnings.length ? "確認のうえ統合する" : "統合する"}
                  </button>
                  <button className="btn btn-sm" onClick={() => { setMerging(false); setMergeTo(""); setMergePreview(null); }}>やめる</button>
                  <span className="faint">条件・実績・刊行物・パート・案件・原作の繋がりを先へ移し、この作品は終了になります。あとで取り消せます</span>
                  {mergePreview && (
                    <div className="stack" style={{ flexBasis: "100%", gap: 4 }}>
                      <div className="faint">
                        移るもの：条件 {mergePreview.moves.conditions}（生きている {mergePreview.moves.activeConditions}）／
                        実績 {mergePreview.moves.events}／刊行物 {mergePreview.moves.editions}／電子コード {mergePreview.moves.codes}／
                        クレジット {mergePreview.moves.credits}／パート {mergePreview.moves.parts}／
                        案件 {mergePreview.moves.matters + mergePreview.moves.links}／系譜 {mergePreview.moves.lineage}
                      </div>
                      {mergePreview.blockers.map((b) => <div key={b} className="alert">{b}</div>)}
                      {mergePreview.warnings.map((w) => <div key={w} className="note warn">{w}</div>)}
                    </div>
                  )}
                </div>
              )}
              <div className="panel-bd ledger-form">
                <label className="field"><span>題名</span>
                  <input value={form.title ?? ""} disabled={!editable} onChange={(e) => setForm({ ...form, title: e.target.value })} /></label>
                <label className="field" title="利用許諾計算書の原著作物名（件名）に出ます。明細の製品名は作品名のまま"><span>原作名</span>
                  <input value={form.sourceTitle ?? ""} disabled={!editable} placeholder="空なら作品名と同じ"
                         onChange={(e) => setForm({ ...form, sourceTitle: e.target.value })} /></label>
                <label className="field"><span>カナ</span>
                  <input value={form.titleKana ?? ""} disabled={!editable} onChange={(e) => setForm({ ...form, titleKana: e.target.value })} /></label>
                <label className="field"><span>種別</span>
                  <select value={form.kind ?? "own"} disabled={!editable} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
                    {KIND_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select></label>
                <label className="field"><span>状態</span>
                  <select value={form.status ?? "planning"} disabled={!editable} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                    {STATUS_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select></label>
                <label className="field"><span>事業区分</span>
                  <input value={form.businessLine ?? ""} disabled={!editable} onChange={(e) => setForm({ ...form, businessLine: e.target.value })} /></label>
                <label className="field"><span>著作権表示（今）</span>
                  <input value={work.copyrightNotice ?? ""} readOnly placeholder="下の「クレジット表記」で入れる" />
                  <small className="faint">重版などで変わる。下の「クレジット表記」の欄で履歴として持つ</small></label>
                <label className="field"><span>共同著作・第三者権利（今）</span>
                  <input value={work.thirdPartyRights ?? ""} readOnly placeholder="下の「クレジット表記」で入れる" /></label>
                <label className="field wide"><span>備考</span>
                  <textarea value={form.remarks ?? ""} disabled={!editable} onChange={(e) => setForm({ ...form, remarks: e.target.value })} /></label>
              </div>
            </div>

            {/* クレジット表記の履歴（A-031）。重版で著作権表示が変わる。作品は増やさず、
                適用開始日つきの行で持つ。文書は決定日時点の表記を使う。 */}
            <div className="panel">
              <div className="panel-hd">
                <h2>クレジット表記</h2>
                <span className="faint">著作権表示・第三者権利。重版などで変わったら行を足す（過去の行は残る）</span>
                {editable && !creditForm && (
                  <button className="btn btn-sm primary" style={{ marginLeft: "auto" }} disabled={busy}
                          onClick={() => {
                            const cur = credits.find((c) => c.current);
                            setCreditForm({ effectiveFrom: new Date().toISOString().slice(0, 10), edition: "",
                                            copyrightNotice: cur?.copyrightNotice ?? work.copyrightNotice ?? "",
                                            thirdPartyRights: cur?.thirdPartyRights ?? work.thirdPartyRights ?? "", note: "" });
                          }}>
                    {credits.length ? "重版などで表記を変える" : "表記を登録する"}
                  </button>
                )}
              </div>
              <div className="panel-bd stack" style={{ gap: 8 }}>
                {creditForm && (
                  <div className="note stack" style={{ gap: 8 }}>
                    <div className="ledger-form">
                      <label className="field"><span>適用開始日</span>
                        <input type="date" value={creditForm.effectiveFrom}
                               onChange={(e) => setCreditForm({ ...creditForm, effectiveFrom: e.target.value })} />
                        <small className="faint">重版の刷り日など。この日以降に決定する文書がこの表記になる</small></label>
                      <label className="field"><span>版</span>
                        <input value={creditForm.edition} placeholder="第2刷 / 新装版"
                               onChange={(e) => setCreditForm({ ...creditForm, edition: e.target.value })} /></label>
                      <label className="field wide"><span>著作権表示</span>
                        <input autoFocus value={creditForm.copyrightNotice} placeholder="© 2026 著作者名 / Arclight"
                               onChange={(e) => setCreditForm({ ...creditForm, copyrightNotice: e.target.value })} /></label>
                      <label className="field wide"><span>共同著作・第三者権利</span>
                        <input value={creditForm.thirdPartyRights} placeholder="挿絵：◯◯ など。無ければ空"
                               onChange={(e) => setCreditForm({ ...creditForm, thirdPartyRights: e.target.value })} /></label>
                      <label className="field wide"><span>メモ</span>
                        <input value={creditForm.note} placeholder="変えた理由（監修者の追加 など）。任意"
                               onChange={(e) => setCreditForm({ ...creditForm, note: e.target.value })} /></label>
                    </div>
                    <div className="row">
                      <button className="btn btn-sm primary" disabled={busy || !creditForm.copyrightNotice.trim() || !creditForm.effectiveFrom}
                              onClick={() => void addCredit()}>この表記にする</button>
                      <button className="btn btn-sm" onClick={() => setCreditForm(null)}>やめる</button>
                    </div>
                  </div>
                )}
                {credits.length ? (
                  <table>
                    <thead><tr><th>適用開始</th><th>版</th><th>著作権表示</th><th>第三者権利</th><th>メモ</th><th></th></tr></thead>
                    <tbody>
                      {credits.map((c) => (
                        <tr key={c.id} style={c.current ? undefined : { opacity: 0.7 }}>
                          <td className="code">{c.effectiveFrom}{c.current && <span className="tag ok" style={{ marginLeft: 6 }}>今</span>}
                            {!c.current && c.effectiveFrom > new Date().toISOString().slice(0, 10) && <span className="tag accent" style={{ marginLeft: 6 }}>予定</span>}</td>
                          <td>{c.edition ?? "—"}</td>
                          <td>{c.copyrightNotice}</td>
                          <td className="faint">{c.thirdPartyRights ?? "—"}</td>
                          <td className="faint">{c.note ?? ""}{c.createdBy ? <span style={{ marginLeft: 6 }}>（{c.createdBy}）</span> : null}</td>
                          <td>{editable && <button className="btn btn-sm" disabled={busy} onClick={() => void removeCredit(c)}>消す</button>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <span className="faint">表記が登録されていません。出版条件書の一覧に出るので、初版の表記を登録してください</span>
                )}
              </div>
            </div>

            {/* 刊行物（版元・ISBN。docs/work-editions.md）。版元は作品ではなく刊行物に持つ。 */}
            <WorkEditions workId={work.id} editable={editable} conditions={conditions} onOpenCondition={onOpenCondition}
                          family={editionFamilyOf(work.businessLine, conditions.filter((c) => c.direction === "in").map((c) => c.usageType ?? null))} />

            {/* 電子書籍の配信コード（CID。A-069）。売上の取込はこれで作品を当てる。
                版や判型で CID が分かれるので複数持てる。 */}
            <div className="panel">
              <div className="panel-hd">
                <h2>電子書籍 CID</h2>
                <span className="faint">事業部の売上データの CID（BT…）。売上の取込はこれで作品を当てる。版ごとに分かれるなら全部入れる</span>
              </div>
              <div className="panel-bd stack" style={{ gap: 8 }}>
                {codes.length ? (
                  <div className="chips">
                    {codes.map((x) => (
                      <span key={x.cid} className="tag accent" title={x.title ?? ""}>
                        <span className="code">{x.cid}</span>
                        {editable && <button className="linky" style={{ marginLeft: 6 }} disabled={busy} onClick={() => void removeCode(x.cid)}>×</button>}
                      </span>
                    ))}
                  </div>
                ) : <span className="faint">まだありません。売上の取込で「作品を当てる」をしても、ここに入ります</span>}
                {editable && (
                  <div className="row">
                    <input value={codeInput} placeholder="BT000105758300100101" style={{ width: 280 }}
                           onChange={(e) => setCodeInput(e.target.value)}
                           onKeyDown={(e) => { if (e.key === "Enter") void addCode(); }} />
                    <button className="btn btn-sm" disabled={busy || !codeInput.trim()} onClick={() => void addCode()}>CID を足す</button>
                  </div>
                )}
              </div>
            </div>

            {/* 原作。作品の側から付け替える。原作の側からは、使っている作品が見える。 */}
            <div className="panel">
              <div className="panel-hd">
                <h2>{work.kind === "source_ip" ? "この原作を共有する作品" : "原作を共有する作品"}</h2>
                <span className="faint">
                  {work.kind === "source_ip"
                    ? "作品の側で付け替える。作品が 1 つだけなら、監査 › 条件の点検 › 原作の整理で作品の原作名に畳める"
                    : "1 つの原作を複数の作品に使うときだけ繋ぐ（原作に付けた作者の条件が、繋いだ全作品の分に効く）。原作名だけなら上の「原作名」で足りる"}
                </span>
              </div>
              <div className="panel-bd stack" style={{ gap: 8 }}>
                {work.kind === "source_ip" ? (
                  <div className="filters">
                    {work.children.map((c) => (
                      <button key={c.id} className="chip" onClick={() => setSelected(c.id)}>{c.title}</button>
                    ))}
                    {!work.children.length && <span className="faint">まだこの原作を使う作品がありません</span>}
                  </div>
                ) : (<>
                  <div className="filters">
                    {work.sources.map((s) => (
                      <span key={s.id} className="chip" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                        <button className="node" style={{ padding: 0, border: 0 }} onClick={() => setSelected(s.id)}>{s.title}</button>
                        {editable && (
                          <button className="btn btn-sm" title="外す" disabled={busy}
                                  onClick={() => void setSources(work.sources.filter((x) => x.id !== s.id).map((x) => x.id))}>×</button>
                        )}
                      </span>
                    ))}
                    {!work.sources.length && (
                      conditions.some((c) => c.direction === "in" && c.kind === "license" && c.status !== "void")
                        ? <span className="tag accent" title="原作と同じ名前の自社作品。許諾の条件はこの作品自身に付いている">原作を兼ねる作品</span>
                        : <span className="faint">
                            繋いでいる原作はありません。作者との許諾の条件はこの作品に付け、原作名が違うなら上の「原作名」に入れてください
                          </span>
                    )}
                  </div>
                  {editable && (
                    <div className="row" style={{ alignItems: "flex-start" }}>
                      <div style={{ minWidth: 300, flex: "0 1 420px" }}>
                        <SearchSelect value="" options={sourceOptions.filter((o) => !work.sources.some((s) => String(s.id) === o.value))}
                          placeholder="原作名で探して足す" disabled={busy}
                          onChange={(v) => { if (v) void setSources([...work.sources.map((s) => s.id), Number(v)]); }} />
                      </div>
                      {!newSource && (
                        <button className="btn btn-sm" disabled={busy}
                                onClick={() => setNewSource({ title: keyword.trim(), titleKana: "" })}>
                          共有する原作を新しく作る
                        </button>
                      )}
                    </div>
                  )}
                  {editable && newSource && (
                    <div className="note stack" style={{ gap: 8 }}>
                      <b>複数の作品で共有する原作を作って、この作品に繋ぐ</b>
                      <span className="faint">この作品だけの原作なら作らずに、上の「原作名」に入れてください</span>
                      <div className="ledger-form">
                        <label className="field"><span>原作名</span>
                          <input autoFocus value={newSource.title}
                                 onChange={(e) => setNewSource({ ...newSource, title: e.target.value })}
                                 onKeyDown={(e) => { if (e.key === "Enter") void createSourceAndAttach(); }} /></label>
                        <label className="field"><span>カナ</span>
                          <input value={newSource.titleKana}
                                 onChange={(e) => setNewSource({ ...newSource, titleKana: e.target.value })} /></label>
                      </div>
                      <div className="row">
                        <button className="btn btn-sm primary" disabled={busy || !newSource.title.trim()}
                                onClick={() => void createSourceAndAttach()}>登録して付ける</button>
                        <button className="btn btn-sm" onClick={() => setNewSource(null)}>やめる</button>
                      </div>
                    </div>
                  )}
                </>)}
              </div>
            </div>

            {/* パート。名前・種別・課金対象をその場で直す。畳んでおく（毎回は見ない）。 */}
            <details className="panel" open={work.parts.length > 0 || creating === "part"}>
              <summary className="panel-hd" style={{ cursor: "pointer" }}>
                <h2 style={{ display: "inline" }}>構成パート</h2>
                <span className="faint" style={{ marginLeft: 8 }}>{work.parts.length} 件</span>
                {editable && creating === null && (
                  <button className="btn btn-sm" style={{ marginLeft: "auto" }} onClick={() => setCreating("part")}>パートを追加</button>
                )}
              </summary>
              {creating === "part" && (
                <div className="panel-bd">
                  <CreateForm layout="questions" title="構成パートの追加" path={`/works/${work.id}/parts`}
                    initial={{ partType: "unspecified", royaltyBearing: "1" }}
                    fields={[
                      { name: "name", label: "パート名", required: true, placeholder: "本文 / 挿絵 / Original_Core_Logic など" },
                      { name: "partType", label: "種類", type: "select", options: PART_TYPES },
                      { name: "partRole", label: "役割", type: "select",
                        options: [{ value: "core", label: "コアロジック（作品の中心：原作のゲームデザイン・原稿）" },
                                  { value: "sub", label: "サブコンポーネント（追加の要素：イラスト・装丁・音楽など）" }],
                        hint: "利用許諾条件の中心になるか、追加要素かを決める。空なら種別から導く（ゲームデザイン・文章はコア）" },
                      { name: "royaltyBearing", label: "ロイヤリティの対象", type: "checkbox" },
                      { name: "remarks", label: "備考", type: "textarea" }
                    ]}
                    toPayload={(v) => ({ name: text(v.name), partType: text(v.partType), partRole: text(v.partRole) ?? null,
                                         royaltyBearing: v.royaltyBearing === "1", remarks: text(v.remarks) })}
                    onDone={() => { setCreating(null); void reloadWork(); void reloadTree(); }}
                    onCancel={() => setCreating(null)} />
                </div>
              )}
              <div className="tablewrap">
                <table>
                  <thead><tr><th>No</th><th>名称</th><th>種類</th><th>役割</th><th>課金</th><th></th></tr></thead>
                  <tbody>
                    {work.parts.map((p) => (
                      <tr key={p.id}>
                        <td className="num">{p.partNo}</td>
                        <td>
                          <input className="inline-input" defaultValue={p.name} disabled={!editable}
                                 onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== p.name) void savePart(p, { name: v }); }} />
                        </td>
                        <td>
                          <select className="inline-input" value={p.partType} disabled={!editable}
                                  onChange={(e) => void savePart(p, { partType: e.target.value })}>
                            {PART_TYPES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                            {!PART_TYPES.some((o) => o.value === p.partType) && <option value={p.partType}>{p.partType}</option>}
                          </select>
                        </td>
                        <td>
                          <select className="inline-input" value={p.partRole} disabled={!editable} title={p.partRoleExplicit ? "明示した役割" : "種別から導いた役割（選ぶと明示になる）"}
                                  onChange={(e) => void savePart(p, { partRole: e.target.value as "core" | "sub" })}>
                            <option value="core">コアロジック</option>
                            <option value="sub">サブコンポーネント</option>
                          </select>
                        </td>
                        <td>
                          <label className="ledger-check">
                            <input type="checkbox" checked={p.royaltyBearing} disabled={!editable}
                                   onChange={(e) => void savePart(p, { royaltyBearing: e.target.checked })} />
                            {p.royaltyBearing ? "対象" : "対象外"}
                          </label>
                        </td>
                        <td>{editable && <button className="btn btn-sm" onClick={() => void removePart(p)}>削除</button>}</td>
                      </tr>
                    ))}
                    {!work.parts.length && <tr><td colSpan={6} className="faint">パートがありません</td></tr>}
                  </tbody>
                </table>
              </div>
            </details>

            </>)}
            {pane === "conditions" && (<>
            {/* 条件（取引モデル）。ここで直すのは頭だけ。中身は条件明細へ。 */}
            <div className="panel">
              <div className="panel-hd">
                <h2>条件</h2>
                <span className="faint">利用形態ごとに1本　{conditions.length} 件</span>
                <label className="ledger-check" style={{ marginLeft: "auto" }}>
                  <input type="checkbox" checked={includeVoid} onChange={(e) => setIncludeVoid(e.target.checked)} />
                  無効化済みも
                </label>
                {editable && creating === null && (
                  <button className="btn btn-sm primary" onClick={() => setCreating("condition")}
                          title="取引の種類（ゲーム IN・出版 IN・OUT・業務委託・1 本だけ）を選んで登録する">条件を登録</button>
                )}
              </div>
              {creating === "condition" && (
                <div className="panel-bd">
                  <ConditionEntryForm preset={{ workId: work.id, workTitle: work.title }}
                    onDone={() => { setCreating(null); void reloadWork(); void reloadTree(); }}
                    onCancel={() => setCreating(null)} />
                </div>
              )}
              {editable && picked.length > 0 && (
                <div className="panel-bd row" style={{ borderBottom: "1px solid var(--line)" }}>
                  <b>選択 {picked.length} 件</b>
                  {onCompose && (
                    <button className="btn btn-sm primary" disabled={busy}
                            title="選んだ条件を載せた状態で文書の画面へ移る（条件書・計算書）"
                            onClick={() => onCompose(picked.map((c) => c.id))}>この条件で文書を作る</button>
                  )}
                  <button className="btn btn-sm" disabled={busy} onClick={() => startRenew(picked.map((c) => c.id))}>契約期間を更新</button>
                  <button className="btn btn-sm" disabled={busy} onClick={() => void voidPicked()}>無効化</button>
                  {!moving
                    ? <button className="btn btn-sm" disabled={busy} onClick={() => setMoving(true)}>別の作品へ移す</button>
                    : (<>
                        <div style={{ minWidth: 280 }}>
                          <SearchSelect value={moveTo} options={moveOptions} placeholder="移す先の作品を探す"
                            onChange={(v) => setMoveTo(v)} />
                        </div>
                        <button className="btn btn-sm primary" disabled={busy || !moveTo} onClick={() => void movePicked()}>移す</button>
                        <button className="btn btn-sm" onClick={() => { setMoving(false); setMoveTo(""); }}>やめる</button>
                      </>)}
                  <button className="btn btn-sm" onClick={() => setChecked(new Set())}>選択を外す</button>
                </div>
              )}
              {/* 編集の欄は表の上。表の下に出すと、条件が多い作品では画面の外に開いて
                  「押しても反応しない」ように見えた。 */}
              {editing && (
                <div className="panel-bd" ref={(el) => el?.scrollIntoView({ block: "nearest" })}
                     style={{ borderBottom: "1px solid var(--line)", background: "var(--surface)" }}>
                  <div className="row" style={{ marginBottom: 8 }}>
                    <b>条件を編集：{editing.conditionNo ?? `#${editing.id}`}</b>
                    <span className="faint">{editing.name}</span>
                  </div>
                  <ConditionEdit detail={editing}
                    onCancel={() => setEditing(null)}
                    onDone={(r: EditResult) => {
                      setEditing(null);
                      setNotice(r.revisedTo
                        ? `実績があるので改訂しました（新しい版 #${r.revisedTo}）`
                        : "条件を保存しました");
                      void reloadWork(); void reloadTree();
                    }} />
                </div>
              )}
              {renewing && (() => {
                const targets = conditions.filter((c) => renewing.ids.includes(c.id));
                const base = latestEnd(renewing.ids);
                return (
                  <div className="panel-bd stack" style={{ borderBottom: "1px solid var(--line)", gap: 6 }}>
                    <div className="row" style={{ gap: 8 }}>
                      <b>契約期間を更新</b>
                      <span className="faint">{targets.map((c) => `${c.conditionNo ?? `#${c.id}`}（${c.termEnd ?? "期限なし"}まで）`).join("・")}</span>
                    </div>
                    <div className="row" style={{ gap: 8 }}>
                      <span className="faint">新しい終了日</span>
                      <input type="date" value={renewing.newEnd} aria-label="新しい終了日"
                             onChange={(e) => setRenewing({ ...renewing, newEnd: e.target.value })} />
                      <span className="chips">
                        {[6, 12, 24].map((m) => (
                          <button key={m} className="chip" onClick={() => setRenewing({ ...renewing, newEnd: plusMonths(base, m) })}>+{m}か月</button>
                        ))}
                      </span>
                      <button className="btn btn-sm primary" disabled={busy || !renewing.newEnd} onClick={() => void renewTerm()}>更新する</button>
                      <button className="btn btn-sm" disabled={busy} onClick={() => setRenewing(null)}>やめる</button>
                    </div>
                    <span className="faint">料率・締めはそのまま。実績・支払が無ければその場で書き換え、支払が立っていれば改訂（新版）になります。</span>
                    <span className="faint">自動更新の条件は対象外です（終了日は当初の満了日のままで、更新した回数といまの期間は自動で数えます）。</span>
                  </div>
                );
              })()}
              <div className="tablewrap">
                <table>
                  <thead><tr>
                    <th>{editable && (
                      <input type="checkbox" aria-label="全部選ぶ"
                             checked={conditions.some((c) => c.status !== "void") && checked.size === conditions.filter((c) => c.status !== "void").length}
                             onChange={(e) => setChecked(e.target.checked ? new Set(conditions.filter((c) => c.status !== "void").map((c) => c.id)) : new Set())} />
                    )}</th>
                    <th>番号</th><th>向き</th><th>利用形態</th><th>名前</th><th>相手先</th>
                    <th>計算</th><th>期間</th><th>状態</th><th></th>
                  </tr></thead>
                  <tbody>
                    {conditions.map((c) => (
                      <Fragment key={c.id}>
                      <tr aria-selected={checked.has(c.id)}>
                        <td>{editable && c.status !== "void" && <input type="checkbox" checked={checked.has(c.id)} onChange={() => toggle(c.id)} />}</td>
                        <td className="code">{c.conditionNo ?? `#${c.id}`}</td>
                        <td><span className={`tag ${c.direction}`}>{c.direction === "in" ? "IN" : "OUT"}</span></td>
                        <td>{c.usageType ? conditionUsageLabel(c.usageType)
                              : <span className="faint">{CONDITION_KIND_LABEL[c.kind] ?? c.kind}</span>}</td>
                        <td>{c.name}</td>
                        <td>{c.counterparty?.name ?? "—"}
                          {c.sharesLabel && (
                            <div><span className="tag accent" title="共著の取り分。計算書は受取人ごとに 1 枚">取り分 {c.sharesLabel}</span></div>
                          )}
                        </td>
                        <td className="faint" style={{ whiteSpace: "nowrap" }}>{pricingSummary(c)}</td>
                        <td className="code">{c.termStart ?? "—"} → {c.termEnd ?? "—"}</td>
                        <td><StatusTag kind="condition" value={c.status} /></td>
                        <td className="row" style={{ gap: 4, flexWrap: "nowrap" }}>
                          {editable && c.status !== "superseded" && c.status !== "void" && (
                            <button className="btn btn-sm" onClick={() => void openEdit(c.id)}>編集</button>
                          )}
                          {editable && (c.status === "active" || c.status === "scheduled") && (
                            <button className="btn btn-sm" disabled={busy} title="終了日を伸ばす（支払が立っていれば改訂になる）"
                                    onClick={() => startRenew([c.id])}>期間更新</button>
                          )}
                          {editable && c.status === "void" && (<>
                            <button className="btn btn-sm" disabled={busy} title="無効化を取り消して有効に戻す"
                                    onClick={() => void unvoidCondition(c)}>無効を取り消す</button>
                            <button className="btn btn-sm" disabled={busy} onClick={() => void removeCondition(c)}>削除</button>
                          </>)}
                          {canHaveShares(c) && (
                            <button className="btn btn-sm" aria-pressed={sharesFor?.id === c.id}
                                    title="共著の分配。当社から複数の権利者へ直接払うときに、誰に何 % かを入れる"
                                    onClick={() => void openShares(c.id)}>取り分</button>
                          )}
                          <button className="btn btn-sm" onClick={() => onOpenCondition(c.id)}>条件明細</button>
                        </td>
                      </tr>
                      {sharesFor?.id === c.id && (
                        <tr><td colSpan={10} style={{ padding: 0 }}>
                          <ConditionShares detail={sharesFor} canWrite={editable} onDone={async () => {
                            try { setSharesFor(await api.get<ConditionDetail>(`/conditions/${c.id}`)); } catch (e) { fail(e); }
                            const r = await api.get<{ conditions: ConditionSummary[] }>(`/conditions?workId=${work.id}&void=${includeVoid ? 1 : 0}`).catch(() => null);
                            if (r) setConditions(r.conditions);
                          }} />
                        </td></tr>
                      )}
                      </Fragment>
                    ))}
                    {!conditions.length && <tr><td colSpan={10} className="faint">この作品に条件がありません</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>

            {/* 権利の上限。畳んでおく。作り替えの作業では毎回は見ない。 */}
            {envelope && (
              <details className="panel">
                <summary className="panel-hd" style={{ cursor: "pointer" }}>
                  <h2 style={{ display: "inline" }}>許諾できる上限</h2>
                  <span className="faint" style={{ marginLeft: 8 }}>取得条件 {envelope.acquiredCount} 件の積</span>
                </summary>
                <div className="panel-bd">
                  {envelope.acquiredCount === 0 ? (
                    <div className="note">取得条件が無いので上限が決まりません。展開の照合もできません。</div>
                  ) : (
                    <table>
                      <thead><tr><th>次元</th><th>上限</th><th>狭めている取得条件</th></tr></thead>
                      <tbody>
                        {envelope.scopes.map((s) => (
                          <tr key={s.scopeType}>
                            <td>{DIMENSION_LABEL[s.scopeType] ?? s.scopeType}</td>
                            <td>{s.values.map((x) => x.label).join("・")}</td>
                            <td className="faint">—</td>
                          </tr>
                        ))}
                        <tr><td>期間</td><td>{envelope.termLimit ? `${envelope.termLimit} まで` : "期限なし"}</td>
                            <td className="code faint">{envelope.termLimitedBy ?? "—"}</td></tr>
                        <tr><td>独占</td><td>{envelope.exclusivityLimit === "non_exclusive" ? "非独占のみ"
                          : envelope.exclusivityLimit === "exclusive" ? "独占可" : "—"}</td>
                            <td className="code faint">{envelope.exclusivityLimitedBy ?? "—"}</td></tr>
                        <tr><td>再許諾</td><td>{envelope.sublicensable ? "可" : "不可"}</td>
                            <td className="code faint">{envelope.sublicenseLimitedBy ?? "—"}</td></tr>
                      </tbody>
                    </table>
                  )}
                </div>
              </details>
            )}

            </>)}
            {pane === "work" && (<>
            {/* つながりと動き。作り替えの作業では毎回は見ないので畳んでおく。 */}
            <details className="ledger-more">
              <summary className="faint" style={{ cursor: "pointer", padding: "4px 0" }}>
                つながり（案件・文書・契約）と、この作品の動き（実績・計算書・支払）を見る
              </summary>
              <div className="stack" style={{ marginTop: 8 }}>
                <Relations kind="work" id={work.id} onOpen={onOpen} />
                {activity && <WorkActivity activity={activity} onOpen={onOpen} />}
              </div>
            </details>
            </>)}
          </>)}
        </div>
      </div>
    </section>
  );
}

/**
 * 作品の動き。実績 → 計算書 → 文書 → 支払 の順に並べる。
 * 権利の話（上限・展開）とは別の軸なので、パネルを分けてある。
 */
function WorkActivity(
  { activity, onOpen }: { activity: Activity; onOpen?: (kind: EntityKind, id: number) => void }
) {
  const paid = activity.payments.filter((p) => p.status === "paid").length;
  const sum = (rows: Array<{ netAmount: number }>) =>
    rows.reduce((total, r) => total + r.netAmount, 0);
  const currency = activity.statements[0]?.currency ?? "JPY";

  return (
    <div className="panel">
      <div className="panel-hd">
        <h2>この作品の動き</h2>
        <span className="faint">
          実績 <b className="num">{activity.events.length}</b> 件 ／
          計算書 <b className="num">{activity.statements.length}</b> 件 ／
          文書 <b className="num">{activity.documents.length}</b> 件 ／
          支払 <b className="num">{activity.payments.length}</b> 件（うち支払済み {paid} 件）
        </span>
      </div>
      <div className="panel-bd stack">
        {activity.statements.length > 0 && (
          <div className="stack" style={{ gap: 4 }}>
            <div className="row">
              <b>計算書</b>
              <span className="faint">
                実額の合計 {money(sum(activity.statements), currency)}（税抜）
              </span>
            </div>
            <div className="tablewrap">
              <table>
                <thead><tr><th>文書番号</th><th>取引モデル</th><th>期間</th>
                           <th className="num">実額（税抜）</th><th></th></tr></thead>
                <tbody>
                  {activity.statements.slice(0, 10).map((s) => (
                    <tr key={s.id}>
                      <td className="code">{s.documentNo ?? `#${s.documentId}`}</td>
                      <td>{s.conditionName}</td>
                      <td>{s.period}</td>
                      <td className="num">{money(s.netAmount, s.currency)}</td>
                      <td>
                        {onOpen && (
                          <button className="btn btn-sm"
                                  onClick={() => onOpen("document", s.documentId)}>開く</button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {activity.events.length > 0 && (
          <div className="stack" style={{ gap: 4 }}>
            <b>実績</b>
            <div className="tablewrap">
              <table>
                <thead><tr><th>発生日</th><th>取引モデル</th><th>種類</th><th>期間</th>
                           <th className="num">数量</th><th className="num">金額</th>
                           <th>結んだ文書</th></tr></thead>
                <tbody>
                  {activity.events.slice(0, 10).map((e) => (
                    <tr key={e.id}>
                      <td className="code">{e.occurredOn ?? "—"}</td>
                      <td>{e.conditionName}</td>
                      <td>{EVENT_TYPE_LABEL[e.eventType] ?? e.eventType}</td>
                      <td>{e.period ?? "—"}</td>
                      <td className="num">{e.quantity ?? "—"}</td>
                      <td className="num">{money(e.amount, e.currency)}</td>
                      <td className="code faint">{e.documentNo ?? "（未結）"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {activity.events.length > 10 && (
              <span className="faint">直近 10 件。残りは条件明細の実績で見られます</span>
            )}
          </div>
        )}

        {activity.payments.length > 0 && (
          <div className="stack" style={{ gap: 4 }}>
            <b>支払・入金</b>
            <div className="tablewrap">
              <table>
                <thead><tr><th>支払番号</th><th>相手先</th><th>向き</th>
                           <th className="num">金額</th><th>期日</th><th>状態</th></tr></thead>
                <tbody>
                  {activity.payments.slice(0, 10).map((p) => (
                    <tr key={p.id}>
                      <td className="code">{p.paymentNo ?? `#${p.id}`}</td>
                      <td>{p.partyName ?? "—"}</td>
                      <td>{p.direction === "in" ? "入金" : "支払"}</td>
                      <td className="num">{money(p.amount, p.currency)}</td>
                      <td className="code">{p.dueOn ?? "—"}</td>
                      <td><StatusTag kind="payment" value={p.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {activity.documents.length > 0 && (
          <div className="stack" style={{ gap: 4 }}>
            <b>文書</b>
            <div className="picker">
              {activity.documents.slice(0, 20).map((d) => (
                <button key={d.id} className="btn btn-sm" style={{ textAlign: "left" }}
                        disabled={!onOpen} onClick={() => onOpen?.("document", d.id)}>
                  <span className="code">{d.documentNo ?? "（下書き）"}</span>
                  {" "}{d.templateLabel ?? "—"}
                </button>
              ))}
            </div>
          </div>
        )}

        {!activity.events.length && !activity.statements.length
          && !activity.documents.length && !activity.payments.length && (
          <div className="faint">
            この作品ではまだ実績も文書も動いていません。条件明細に実績を入れると、ここに並びます。
          </div>
        )}
      </div>
    </div>
  );
}

/** 作品の一覧に出す支払文書の札。期限超過 → 未送付 → 作れる → 受領待ち の順に 1〜2 個。 */
function PayBadge({ c }: { c?: { make: number; unsent: number; await: number; overdue: number; wait: number; rounds: number } }) {
  if (!c || !c.rounds) return null;
  const tags: Array<[string, string, React.CSSProperties]> = [];
  if (c.overdue) tags.push(["期限超過", String(c.overdue), { background: "var(--out-soft)", color: "var(--out)", borderColor: "transparent" }]);
  if (c.unsent) tags.push(["未送付", String(c.unsent), { background: "var(--warn-soft)", color: "var(--warn)", borderColor: "transparent" }]);
  if (c.make) tags.push(["作れる", String(c.make), { background: "var(--accent-soft)", color: "var(--accent)", borderColor: "transparent" }]);
  if (c.await) tags.push(["受領待ち", String(c.await), {}]);
  if (!tags.length) return <span className="tag" title="支払文書：要対応なし" style={{ color: "var(--ok)" }}>支払文書 済</span>;
  return <>{tags.slice(0, 2).map(([l, n, st]) => <span key={l} className="tag" style={st} title={`支払文書：${l} ${n} 回`}>{l} {n}</span>)}</>;
}
