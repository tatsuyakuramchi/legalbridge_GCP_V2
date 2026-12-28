import { OrderReorg } from "./OrderReorg.js";
import { useDocPopupClosed } from "./DocPopup.js";
import { useKept } from "./kept.js";
import { ConditionEdit, type EditResult } from "./ConditionEdit.js";
import type { ConditionDetail } from "../server/core/model.js";
import { SnippetPicker } from "./SnippetPicker.js";
import { ServiceLinesForm } from "./ServiceLinesForm.js";
import { OrderLineLicense } from "./OrderLineLicense.js";
import { StoreJudgeOrders } from "./StoreJudgeOrders.js";
import { ResizeHandle, useResizableWidth } from "./ResizeHandle.js";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useDebounced } from "./ListTools.js";
import { dueStatus, matchesOrderReview, ORDER_REVIEWS, receiptsOf, HISTORY_FILTERS, historyEvents, type OrderReviewKey, type HistoryFilter } from "./OrderReview.js";
import { api, ApiError } from "./api.js";
import { useReadOnly } from "./read-only.js";
import { SearchSelect, searchParties, type SearchOption } from "./SearchSelect.js";
import { DealsWorkspace, type DealHandoff } from "./DealsWorkspace.js";
import { searchMatters, searchWorks } from "./MatterAxis.js";
import { LINE_FIELDS, ORDER_FIELDS, lineText, type LineKey } from "../server/orders/ledger.js";
import type { OrderDetail, OrderOutlook, OrderSummary } from "../server/orders/service.js";

/**
 * 発注台帳（docs/v3-outsourcing-orders.md §5）。
 *
 * 発注を 1 通の文書ではなく台帳で持つ。欄の値と未定事項（理由・予定日）、経過（提出・確定・延長・校了…）を
 * 積み上げ、どの段階でも右の「いま発行すると」でその時点の発注書を出せる。
 * 文書作成の画面からは切り離してある（仕様を固めながら進める業務委託の発注はここから作る）。
 */

const STATE_LABEL: Record<string, string> = { drafting: "未発行", active: "発行済み・進行中", closed: "完了", void: "無効" };
/** 海外向けの台帳（orders.intl）。紙は英文の発注書で出る。 */
const INTL_LABEL = "海外向け（英文）";
const STYLE_LABEL: Record<string, string> = { evolving: "仕様を固めながら進める", fixed: "仕様が決まっている" };
const CLASS_LABEL: Record<string, string> = { required: "空欄にできない", fixed: "固定文言", deferrable: "未定にできる", optional: "任意" };
const FILTERS: Array<{ key: string; label: string }> = [
  { key: "open", label: "進行中" }, { key: "drafting", label: "未発行" }, { key: "active", label: "発行済み" },
  { key: "closed", label: "完了" }, { key: "", label: "すべて" }
];
const EVENT_TYPES: Array<{ key: string; label: string }> = [
  { key: "submission", label: "提出" }, { key: "change_request", label: "変更の求め" },
  { key: "consult_request", label: "協議の申出" }, { key: "final_notice", label: "校了の通知" }, { key: "note", label: "記録" }
];
const KIND_TONE: Record<string, string> = {
  initial_provisional: "var(--warn-soft)", initial: "var(--accent-soft)", supplement: "var(--in-soft)",
  change: "var(--out-soft)", split: "var(--out-soft)", none: "var(--sunken)"
};
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(new Date());
const message = (e: unknown) => (e instanceof ApiError ? e.message : String(e));

const searchServiceConditions = async (q: string): Promise<SearchOption[]> => {
  const r = await api.get<{ conditions: Array<{ id: number; conditionNo: string | null; name: string;
                                               counterparty: { name: string } | null }> }>(
    `/conditions?q=${encodeURIComponent(q)}&kind=service`);
  return r.conditions.map((c) => ({ value: String(c.id), label: `${c.conditionNo ?? ""} ${c.name}`.trim(),
                                    hint: c.counterparty?.name ?? null }));
};

/** 検収・支払のタブ（取引管理を台帳の明細に絞って埋め込む）から、ほかの画面へ渡すもの。 */
/** 台帳から別の画面へ行ったとき、戻る先として覚えておく台帳。 */
export interface OrderRef { id: number; orderNo: string }

interface SettleLinks {
  /** 条件明細を開く。台帳から開いたときは from（戻る先の台帳）を添える。 */
  onOpenCondition: (id: number, from?: OrderRef) => void;
  /** 検収書を作る：作業テーブルへ（この回の実績を渡す）。 */
  onIssueRound: (h: DealHandoff) => void;
  /** 選んだ実績（複数の条件）で検収書・役務提供完了通知書を 1 通作る：作業テーブルへ。 */
  onComposeDocument: (conditionIds: number[], eventIds: number[], templateKey: string) => void;
}

/** 台帳から元の作業へ戻る（案件・デイリータスク・作品台帳）。 */
interface BackLinks {
  onOpenMatter?: (id: number) => void;
  onOpenTask?: (id: number) => void;
  onOpenWork?: (id: number) => void;
}

export function OrdersWorkspace({ onOpenDocument, initialId, onOpenCondition, onIssueRound, onComposeDocument, onOpenMatter, onOpenTask, onOpenWork, onComposeMaster }: {
  onOpenDocument: (id: number) => void;
  initialId?: number | null;
  onComposeMaster?: (input: ComposeMasterInput) => void;
} & SettleLinks & BackLinks) {
  const [openId, setOpenId] = useState<number | null>(initialId ?? null);
  return openId
    ? <OrderLedger key={openId} id={openId} onBack={() => setOpenId(null)} onOpenDocument={onOpenDocument}
        links={{ onOpenCondition, onIssueRound, onComposeDocument }} back={{ onOpenMatter, onOpenTask, onOpenWork }}
        onComposeMaster={onComposeMaster} />
    : <OrderList onOpen={setOpenId} />;
}

function OrderList({ onOpen }: { onOpen: (id: number) => void }) {
  const readOnly = useReadOnly();
  const [filter, setFilter] = useKept("orders.filter", "open");
  const [q, setQ] = useKept("orders.query", "");
  const [review, setReview] = useKept<OrderReviewKey>("orders.review", "all");
  const query = useDebounced(q.trim());
  const [result, setResult] = useState<{ key: string; rows: OrderSummary[] } | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const request = useRef(0);
  const queryKey = JSON.stringify([filter, query]);
  const [creating, setCreating] = useState(false);
  /** 過去の発注を整理して取り込む（OrderReorg）。同じ画面の中で開く。 */
  const [reorg, setReorg] = useState(false);
  const [title, setTitle] = useState("");
  const [style, setStyle] = useState<"evolving" | "fixed">("evolving");
  const [partyId, setPartyId] = useState("");
  /** 海外向け（英文の発注書で出す）。 */
  const [intl, setIntl] = useState(false);

  const load = useCallback(async () => {
    const p = new URLSearchParams();
    if (filter) p.set("state", filter);
    if (query) p.set("q", query);
    const seq = ++request.current;
    setLoading(true); setFailure(null);
    try {
      const rows = await api.get<OrderSummary[]>(`/orders?${p}`);
      if (seq === request.current) setResult({ key: queryKey, rows });
    } catch (e) {
      if (seq === request.current) setFailure({ key: queryKey, message: message(e) });
    } finally { if (seq === request.current) setLoading(false); }
  }, [filter, query, queryKey]);
  // 文書のポップアップを閉じたら読み直す。
  useDocPopupClosed(() => void load());
  useEffect(() => { void load(); return () => { request.current++; }; }, [load]);
  const currentFailure = query === q.trim() && failure?.key === queryKey ? failure.message : null;
  const rows = !loading && query === q.trim() && !currentFailure && result?.key === queryKey ? result.rows : null;
  const day = today();
  const shown = rows?.filter((r) => matchesOrderReview(r, review, day)) ?? [];

  async function create() {
    if (saving || readOnly || !title.trim()) return;
    setSaving(true); setError(null);
    try {
      const r = await api.post<{ id: number }>("/orders", {
        title, style, counterpartyId: partyId ? Number(partyId) : null, intl
      });
      onOpen(r.id);
    } catch (e) { setError(message(e)); }
    finally { setSaving(false); }
  }

  return (
    <div className="stack order-list">
      <div className="panel">
        <div className="panel-hd">
          <h2>発注台帳</h2>
          <span className="faint">発注内容・確定予定・発行履歴を管理</span>
          <span style={{ flex: 1 }} />
          {!readOnly && <button className="btn btn-sm" onClick={() => { setReorg((v) => !v); setCreating(false); }}
            title="条件明細を直接読んで台帳に取り込む。値が古ければその場で直せる。既存の発注書は番号だけ引用する">過去の発注を整理して取り込む</button>}
          {!readOnly && <button className="btn btn-sm primary" onClick={() => { setCreating((v) => !v); setReorg(false); }}>新しい台帳</button>}
        </div>
        {creating && (
          <div className="panel-bd stack">
            <div className="row">
              <label className="stack" style={{ flex: 2 }}>件名
                <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="SS大富豪 グラフィック制作" />
              </label>
              <label className="stack" style={{ flex: 2 }}>相手先（受注者）
                <SearchSelect value={partyId} onChange={(v) => setPartyId(v)} search={searchParties} placeholder="取引先を探す" emptyLabel="あとで決める" />
              </label>
              <label className="stack" style={{ flex: 1 }}>種類
                <select value={style} onChange={(e) => setStyle(e.target.value as "evolving" | "fixed")}>
                  <option value="evolving">{STYLE_LABEL.evolving}</option>
                  <option value="fixed">{STYLE_LABEL.fixed}</option>
                </select>
              </label>
              <label className="stack" style={{ flex: 1 }}>発注書
                <select value={intl ? "intl" : "domestic"} onChange={(e) => setIntl(e.target.value === "intl")}
                        title="海外向けは英文の発注書（PURCHASE ORDER）で出ます。未定の事項・補充・変更の書面も英文です">
                  <option value="domestic">国内</option>
                  <option value="intl">{INTL_LABEL}</option>
                </select>
              </label>
            </div>
            <div className="row">
              <span className="faint">発注番号は作った時点で振ります（未発行でもメールの件名に書けます）。</span>
              <span style={{ flex: 1 }} />
              <button className="btn btn-sm" onClick={() => setCreating(false)}>やめる</button>
              <button className="btn btn-sm primary" disabled={saving || !title.trim()} onClick={() => void create()}>作る</button>
            </div>
          </div>
        )}
        <div className="panel-bd row">
          <span className="chips">
            {FILTERS.map((f) => (
              <button key={f.key || "all"} type="button" className="chip" aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>{f.label}</button>
            ))}
          </span>
          <input aria-label="発注台帳を検索" value={q} onChange={(e) => setQ(e.target.value)} placeholder="番号・件名・相手先" style={{ width: 220 }} />
          <button className="btn btn-sm" disabled={loading || query !== q.trim()} onClick={() => void load()}>再取得</button>
        </div>
        {rows && <div className="panel-bd stack order-review">
          <div className="row"><b>発注の点検</b><span className="faint">現在の検索・状態の取得分（最大300件）</span></div>
          <div className="order-review-grid">
            {ORDER_REVIEWS.map((r) => <button key={r.key} className="order-stat" aria-pressed={r.key === review} onClick={() => setReview(r.key)}>
              <span>{r.label}</span><strong>{rows.filter((o) => matchesOrderReview(o, r.key, day)).length}<small> 件</small></strong>
            </button>)}
          </div>
          <span className="faint">確定予定日は未定事項の最も近い予定日。納品日・支払期日ではありません。点検項目は重複します。</span>
          {rows.length === 300 && <div className="note">最大300件を取得しました。検索や状態を絞って確認してください。</div>}
        </div>}
      </div>
      {error && <div className="alert">{error}</div>}
      {reorg && <OrderReorg onCreated={(id) => onOpen(id)} onClose={() => setReorg(false)} />}
      {currentFailure && <div className="alert row">{currentFailure}<button className="btn btn-sm" onClick={() => void load()}>再試行</button></div>}
      {!rows && !currentFailure && <div className="panel panel-bd faint" role="status">発注台帳を取得中…</div>}
      {rows && <div className="panel tablewrap order-table-scroll">
        <div className="panel-hd"><b>{ORDER_REVIEWS.find((r) => r.key === review)?.label}</b><span className="faint">{shown.length} / {rows.length} 件</span></div>
        <table>
          <thead><tr><th>発注番号</th><th>件名</th><th>相手先</th><th>状態</th><th className="num">明細</th><th className="num">未定</th><th>最も近い確定予定日</th><th className="num">版</th></tr></thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id}>
                <td><button className="linky code" onClick={() => onOpen(r.id)}>{r.orderNo}</button></td>
                <td>{r.title}{r.intl && <span className="tag accent" style={{ marginLeft: 6 }}>{INTL_LABEL}</span>}<div className="faint">{STYLE_LABEL[r.style]}</div></td>
                <td>{r.counterparty?.name ?? <span className="faint">未設定</span>}</td>
                <td>{STATE_LABEL[r.state] ?? r.state}</td>
                <td className="num">{r.lineCount}</td>
                <td className="num">{r.openCount ? <b>{r.openCount}</b> : 0}</td>
                <td><OrderDue date={r.nextDue} alert={r.openCount > 0 && (r.state === "active" || r.state === "drafting")} /></td>
                <td className="num">{r.revisions}</td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={8} className="faint">該当する台帳はありません</td></tr>}
          </tbody>
        </table>
      </div>}
    </div>
  );
}

function OrderDue({ date, alert }: { date: string | null; alert: boolean }) {
  const status = dueStatus(date, today());
  return <div className="stack" style={{ gap: 3 }}>
    <span>{date ?? "—"}</span>
    {alert && status !== "later" && <span className={`tag ${status === "overdue" ? "danger" : "warn"}`}>
      {status === "overdue" ? "予定日超過" : status === "soon" ? "7日以内" : "予定日なし"}
    </span>}
  </div>;
}

type Tab = "content" | "lines" | "open" | "events" | "settle" | "revisions";
const TABS: Array<{ key: Tab; label: string }> = [
  { key: "content", label: "内容" }, { key: "lines", label: "明細" }, { key: "open", label: "未定事項" },
  { key: "events", label: "経過" }, { key: "settle", label: "検収・支払" }, { key: "revisions", label: "版" }
];

/** 台帳から基本契約書を作りに行く（文書の画面。戻る先はこの台帳）。 */
export interface ComposeMasterInput { order: OrderRef; counterpartyId: number | null; matterId: number | null }

function OrderLedger({ id, onBack, onOpenDocument, links: outer, back, onComposeMaster }: {
  id: number; onBack: () => void; onOpenDocument: (id: number) => void; links: SettleLinks; back?: BackLinks;
  onComposeMaster?: (input: ComposeMasterInput) => void;
}) {
  const readOnly = useReadOnly();
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [outlook, setOutlook] = useState<OrderOutlook | null>(null);
  const [tab, setTab] = useState<Tab>("lines");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadedKind, setLoadedKind] = useState<PaperKindChoice | null>(null);
  const request = useRef(0);
  const [showPaper, setShowPaper] = useState(false);
  // 補充・変更の書面の出し方（auto＝差分のとおり）。選ぶと「いま発行すると」と紙を組み直す。
  const [paperKind, setPaperKindState] = useState<PaperKindChoice>("auto");
  const paperKindRef = useRef<PaperKindChoice>("auto");
  const setPaperKind = (kind: PaperKindChoice) => {
    if (kind === paperKindRef.current) return;
    paperKindRef.current = kind; setPaperKindState(kind); setLoading(true);
  };
  const [compact, setCompact] = useState(() => window.matchMedia("(max-width: 1100px)").matches);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 1100px)");
    const change = () => setCompact(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  // 右の欄の幅（既定 340。紙を読むなら 700 前後まで広げる）。
  const side = useResizableWidth("orders.side", 340, 260, 1100);

  const load = useCallback(async () => {
    const kind = paperKindRef.current;
    const seq = ++request.current;
    const current = () => seq === request.current && kind === paperKindRef.current;
    setLoading(true); setLoadError(null);
    try {
      const [o, l] = await Promise.all([api.get<OrderDetail>(`/orders/${id}`), api.get<OrderOutlook>(`/orders/${id}/outlook?paperKind=${kind}`)]);
      if (current()) { setOrder(o); setOutlook(l); setLoadedKind(kind); }
    } catch (e) { if (current()) setLoadError(message(e)); }
    finally { if (current()) setLoading(false); }
  }, [id]);
  // 文書のポップアップを閉じたら読み直す。
  useDocPopupClosed(() => void load());
  useEffect(() => { void load(); return () => { request.current++; }; }, [load, paperKind]);
  const ready = !!order && !!outlook && !loading && !loadError && loadedKind === paperKind;
  const busy = writing || !ready;
  const currentOutlook = ready ? outlook : null;
  const stripMode = tab === "lines" || compact;
  const issueLocked = readOnly || order?.state === "closed" || order?.state === "void" || !!order?.source;
  const kindMismatch = ready && outlook?.paperKind !== paperKind;

  /** 書き込んで読み直す。返り値に注意書きがあれば出す。 */
  const run = useCallback(async (fn: () => Promise<unknown>, done?: string) => {
    setWriting(true); setError(null); setNotice(null);
    try {
      const r = await fn() as { warning?: string | null } | undefined;
      setNotice(r?.warning ?? done ?? null);
      await load();
    } catch (e) { setError(message(e)); }
    finally { setWriting(false); }
  }, [load]);

  const setField = (body: Record<string, unknown>) => run(() => api.post(`/orders/${id}/fields`, body));
  /**
   * 発行する（第 1 版・補充・変更）。変更は区分・理由・費用の扱いを添える。
   * 文書から条件明細へ書き戻せなかった値（実績・支払のある条件の金額など）は、条件明細で改訂するよう知らせる。
   */
  const issue = (body: Record<string, unknown> = {}) => {
    if (!ready || busy || issueLocked || kindMismatch || !outlook?.canIssue || paperKindRef.current !== loadedKind) return Promise.resolve();
    return run(async () => {
    const r = await api.post<{ documentNo: string; kind: string; supplement?: { documentNo: string | null } | null;
      writeBack?: { skipped?: Array<{ label: string; reason: string }> } }>(`/orders/${id}/issue`, { ...body, paperKind });
    setPaperKind("auto");
    const skipped = r.writeBack?.skipped ?? [];
    const labels = [...new Set(skipped.map((x) => x.label))].join("・");
    return { warning: `発行しました（${r.supplement ? `補充 ${r.supplement.documentNo ?? ""} と 変更 ` : ""}${r.documentNo}）。版のタブに出ます`
      + (skipped.length ? `。条件明細の${labels}は自動で直していません（${skipped[0].reason}）` : "") };
    });
  };

  // 台帳から条件明細へ行ったら、条件明細の画面の上に「← 発注台帳へ戻る」を出す（戻る先を添える）。
  const from: OrderRef = { id, orderNo: order?.orderNo ?? `#${id}` };
  const links: SettleLinks = { ...outer, onOpenCondition: (cid) => outer.onOpenCondition(cid, from) };

  if (!order) return <div className="stack"><button className="btn btn-sm" onClick={onBack}>← 一覧へ</button>
    {loadError ? <div className="alert row">{loadError}<button className="btn btn-sm" onClick={() => void load()}>再試行</button></div>
      : <div className="panel panel-bd faint" role="status">台帳を取得中…</div>}</div>;
  const locked = readOnly || order.state === "void" || order.state === "closed";

  return (
    <div className="stack order-ledger">
      <div className="panel">
        <div className="panel-hd">
          <button className="btn btn-sm" onClick={onBack}>← 一覧へ</button>
          <h2><span className="code">{order.orderNo}</span>　{order.title}</h2>
          <span className="tag">{STATE_LABEL[order.state]}</span>
          <span className="tag">{STYLE_LABEL[order.style]}</span>
          {order.kind === "director" && <span className="tag accent">外部ディレクター</span>}
          {order.intl && <span className="tag accent" title="英文の発注書（PURCHASE ORDER）で出ます">{INTL_LABEL}</span>}
          {order.supersedes && (
            <button className="tag warn linky" disabled={order.supersedes.documentId === null}
                    onClick={() => { if (order.supersedes!.documentId !== null) onOpenDocument(order.supersedes!.documentId); }}
                    title="既存の発注書から起こした台帳。第 1 版に「改めて明示し、これに代わる」旨を書きます">
              {order.supersedes.documentId === null ? "引用" : "差し替え元"} {order.supersedes.documentNo ?? `#${order.supersedes.documentId}`}</button>
          )}
          <span className="faint">{order.counterparty?.name ?? "相手先 未設定"}</span>
          <span style={{ flex: 1 }} />
          {/* 国内 ⇄ 海外向け（英文）の切り替え。どのタブからでも押せるように見出しに置く（内容タブの「発注書」と同じ）。
              発行済みの版があるうち・外部ディレクターへの発注では出さない（サーバも断る）。 */}
          {!locked && order.kind !== "director" && !order.revisionList.some((r) => r.status === "issued") && (
            <button className="btn btn-sm" disabled={busy}
              title={order.intl ? "国内の発注書（日本語）で出すように戻します"
                : "英文の発注書（PURCHASE ORDER）で出すようにします。未定の事項・補充・変更の書面も英文になります"}
              onClick={() => void run(() => api.patch(`/orders/${id}`, { intl: !order.intl }),
                order.intl ? "国内の発注書にしました" : "海外向け（英文）にしました。右の「紙を見る」で英文の発注書を確かめてください")}>
              {order.intl ? "国内の発注書に戻す" : "海外向け（英文）にする"}</button>
          )}
          {/* 事業部（発注者の担当者）の入力ページ。担当者は LegalBridge に入れないので、署名付きリンク（30 日）を送る。 */}
          {!locked && order.state === "active" && (
            <button className="btn btn-sm" disabled={busy} title="確定・延長・提出・校了・変更の求めを担当者が入れるページ（30 日有効）"
              onClick={() => void run(async () => {
                const r = await api.get<{ url: string | null; reason?: string }>(`/orders/${id}/biz-link`);
                if (!r.url) return { warning: `リンクを作れません：${r.reason ?? ""}` };
                try { await navigator.clipboard.writeText(r.url); } catch { /* クリップボードが使えなくても URL は出す */ }
                return { warning: `事業部の入力ページのリンクをコピーしました（30 日有効）：${r.url}` };
              })}>事業部の入力リンク</button>
          )}
        </div>
      </div>
      {back && <OriginStrip orderId={id} openCount={order.openCount ?? 0} back={back} />}
      {error && <div className="alert">{error}</div>}
      {notice && <div className="note ok">{notice}</div>}
      {!ready && <div className={loadError ? "alert row" : "note row"} role="status">
        <span>{loadError ? `最新情報を取得できません：${loadError}。再取得まで操作できません。` : "最新情報・発行見込みを取得中です。取得まで操作できません。"}</span>
        {loadError && <button className="btn btn-sm" onClick={() => void load()}>再試行</button>}
      </div>}
      {ready && <OrderProgress order={order} onTab={setTab} />}
      {order.source && <div className="note">外部ツール（GAS）で発行された台帳です。発注書の訂正・取消は作成ツールで行います。</div>}
      {kindMismatch && <div className="alert row">選択した書面の種類は現在選べません。自動判定に戻して確認してください。
        <button className="btn btn-sm" onClick={() => setPaperKind("auto")}>自動判定に戻す</button></div>}
      {/* 明細・狭い画面では発行見込みを上の帯にして表に幅を渡す。 */}
      {stripMode && currentOutlook && <OutlookStrip outlook={currentOutlook} busy={busy || kindMismatch} locked={issueLocked} showPaper={showPaper} setShowPaper={setShowPaper}
        onIssue={issue} onPaperKind={setPaperKind} />}
      <div className={`order-ledger-grid ${stripMode ? "strip-mode" : ""}`} style={{ "--order-side-width": `${side.width}px` } as CSSProperties} aria-busy={loading}>
        <div className="panel" inert={!ready || writing}>
          <div className="panel-bd">
            <div className="tabs" role="tablist">
              {TABS.map((t) => (
                <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)}>
                  {t.label}{t.key === "open" && order.openCount ? `（${order.openCount}）` : ""}
                  {t.key === "events" && order.mailCandidates?.length ? <span className="tag warn" style={{ marginLeft: 4 }}>候補 {order.mailCandidates.length}</span> : null}
                </button>
              ))}
            </div>
            {tab === "content" && <ContentTab order={order} locked={locked} busy={busy} setField={setField}
              onComposeMaster={onComposeMaster ? () => onComposeMaster({ order: from, counterpartyId: order.counterparty?.id ?? null, matterId: order.matter?.id ?? null }) : undefined}
              autoSpecialTerms={outlook?.autoSpecialTerms ?? ""}
              setFields={(fields) => run(() => api.post(`/orders/${id}/fields/batch`, { fields }))}
              onSetLegacy={(documentNo, issuedOn) => run(() => api.put(`/orders/${id}/legacy-document`, { documentNo, issuedOn }),
                documentNo ? "旧文書を結びました" : "旧文書を外しました")}
              onUpdate={(body) => run(() => api.patch(`/orders/${id}`, body), "保存しました")}
              onRename={(partyId, reason) => run(async () => {
                const r = await api.post<{ from: string | null; to: string; voided: Array<{ documentNo: string | null }>; masterReleased?: string | null }>(
                  `/orders/${id}/rename`, { partyId, reason });
                const nos = r.voided.map((v) => v.documentNo ?? "").filter(Boolean).join("・");
                return { warning: `名義を ${r.from ?? "（未設定）"} から ${r.to} に変えました。${nos ? `${nos} は無効にしました。` : ""}`
                  + (r.masterReleased ? `前の名義の基本契約 ${r.masterReleased} は外しました（新しい名義の基本契約があれば内容タブで選んでください）。` : "")
                  + "右のプレビューで宛名・敬称・源泉徴収・登録番号を確かめて「発行する」で出し直してください"
                  + "（前の版を CloudSign で送っていたら、CloudSign の画面で取り消してください）" };
              })} />}
            {tab === "lines" && <LinesTab order={order} outlook={outlook} locked={locked} busy={busy}
              onReload={() => void load()} onOpenCondition={links.onOpenCondition}
              onSaveAll={async (fields, basis) => {
                let ok = false;
                await run(async () => { const r = await api.post(`/orders/${id}/fields/batch`, { fields, basis }); ok = true; return r; },
                  `まとめて保存しました（${fields.length} か所）`);
                return ok;
              }}
              onAdd={(ids) => run(() => api.post(`/orders/${id}/lines`, { conditionIds: ids }))}
              onRemove={(cid) => run(() => api.post(`/orders/${id}/lines/${cid}/remove`))} />}
            {tab === "open" && <OpenTab order={order} locked={locked} busy={busy} setField={setField} />}
            {tab === "events" && <EventsTab order={order} locked={locked} busy={busy}
              onAcceptCandidate={(cid, body) => run(() => api.post(`/orders/${id}/mail-candidates/${cid}/accept`, body), "提出として記録しました")}
              onDismissCandidate={(cid, reason) => run(() => api.post(`/orders/${id}/mail-candidates/${cid}/dismiss`, { reason }), "候補を見送りました")}
              onAdd={(body) => run(async () => {
                const r = await api.post<{ receipt?: { conditionId?: number; receiptOn: string; payOn: string | null; amount: number } | null; warning?: string | null }>(
                  `/orders/${id}/events`, body);
                if (r.receipt && !r.warning) {
                  return { warning: `受領にしました（受領日 ${r.receipt.receiptOn}・支払期日 ${r.receipt.payOn ?? "未定"}・${minorText(r.receipt.amount, lineCurrency(order, r.receipt.conditionId))}）。検収・支払のタブで検収書を作れます` };
                }
                return r;
              }, "経過を記録しました")}
              onDeem={() => run(async () => {
                const r = await api.post<{ deemed: Array<{ name: string; receiptOn: string; payOn: string | null }>;
                                           missing: Array<{ name: string; due: string }>; failed: Array<{ message: string }> }>(`/orders/${id}/deemed-receipts`);
                const parts = [
                  r.deemed.length ? `みなし受領 ${r.deemed.length} 件（${r.deemed.map((d) => `${d.name} ${d.receiptOn}→支払 ${d.payOn ?? "未定"}`).join("、")}）` : "みなし受領にする品目はありません",
                  r.missing.length ? `提出が無いまま校了予定日を過ぎた品目：${r.missing.map((m) => `${m.name}（${m.due}）`).join("、")}` : "",
                  r.failed.length ? `受領にできなかった品目：${r.failed.map((f) => f.message).join("、")}` : ""
                ].filter(Boolean);
                return { warning: parts.join("。") };
              })}
              onVoid={(eventId, reason) => run(() => api.post(`/orders/${id}/events/${eventId}/void`, { reason }))} />}
            {tab === "settle" && <SettleTab order={order} links={links} onOpenDocument={onOpenDocument} />}
            {tab === "revisions" && <RevisionsTab order={order} onOpenDocument={onOpenDocument} locked={locked} busy={busy}
              onVoid={(documentId, documentNo, reason) => run(() => api.post(`/documents/${documentId}/void`, { reason }),
                `${documentNo} を無効にしました。台帳を直して「発行する」で出し直してください（${
                  order.revisionList.filter((x) => x.status !== "void").length <= 1 ? "当初の発注として出ます" : "直前の版からの補充・変更として出ます"}）`)} />}
          </div>
        </div>
        {!stripMode && <ResizeHandle {...side} label="右の欄の幅を変える" />}
        {!stripMode && <OutlookPanel outlook={currentOutlook} lines={order.lines} busy={busy || kindMismatch} locked={issueLocked} showPaper={showPaper} setShowPaper={setShowPaper}
          onIssue={issue} onPaperKind={setPaperKind} />}
      </div>
    </div>
  );
}

/** サーバに登録された件数を、既存の台帳タブへの入口にする。 */
function OrderProgress({ order, onTab }: { order: OrderDetail; onTab: (tab: Tab) => void }) {
  const receipts = receiptsOf(order.events);
  const received = order.lines.filter((l) => receipts.has(l.conditionId)).length;
  const fields = order.fields.filter((f) => f.state === "open");
  const missing = fields.filter((f) => !f.dueOn).length;
  const overdue = fields.filter((f) => dueStatus(f.dueOn, today()) === "overdue").length;
  const active = order.state === "active" || order.state === "drafting";
  const stats: Array<{ tab: Tab; label: string; value: string; hint: string }> = [
    { tab: "open", label: "未定事項", value: `${order.openCount} 件`, hint: active && order.openCount ? [order.nextDue ? `最も近い予定日 ${order.nextDue}` : "予定日なし", overdue ? `超過 ${overdue}件` : "", missing ? `日付なし ${missing}件` : ""].filter(Boolean).join("・") : "理由・予定日・確定履歴" },
    { tab: "events", label: "提出確認候補", value: `${order.mailCandidates?.length ?? 0} 件`, hint: "メール候補・経過記録" },
    { tab: "settle", label: "受領記録のある品目", value: `${received} / ${order.lines.length}`, hint: "受領日・支払期日・検収" },
    { tab: "revisions", label: "発注書の版", value: order.source ? (order.source.revision == null ? "外部発行" : `v${order.source.revision}`) : `${order.revisionList.length} 件`, hint: order.source ? "GASで発行・訂正" : "発行・補充・変更の履歴" }
  ];
  return <div className="panel panel-bd order-progress-grid">
    {stats.map((r) => <button key={r.tab} className="order-stat" onClick={() => onTab(r.tab)}>
      <span>{r.label}</span><strong>{r.value}</strong><small>{r.hint}</small>
    </button>)}
  </div>;
}

/** 明細（表）のときの「いま発行すると」：紙や停止理由は下に開く。 */
function OutlookStrip({ outlook, busy, locked, showPaper, setShowPaper, onIssue, onPaperKind }: {
  outlook: OrderOutlook | null; busy: boolean; locked: boolean; showPaper: boolean;
  setShowPaper: (v: boolean) => void; onIssue: IssueFn;
  onPaperKind: (k: PaperKindChoice) => void;
}) {
  if (!outlook) return null;
  const stops = [...outlook.blockers.map((b) => b.message), ...outlook.missing.map((m) => `必須の事項が空：${m}`)];
  return (
    <div className="panel" style={{ position: "relative" }}>
      <div className="panel-bd row" style={{ gap: 12 }}>
        <b>いま発行すると</b>
        <span className="tag" style={{ background: KIND_TONE[outlook.kind], borderColor: "transparent", fontWeight: 700 }}>{outlook.kindLabel}</span>
        <span className="faint code">{outlook.nextDocumentNo}</span>
        {outlook.openCount > 0 && <span>未定 <b>{outlook.openCount}</b> 件（理由と予定日つきで紙に出ます）</span>}
        {outlook.marks.length > 0 && <span className="faint">前回の版からの印 {outlook.marks.length} か所</span>}
        {stops.length > 0 && <span style={{ color: "var(--out)" }}>止めている事項 {stops.length} 件</span>}
        {!stops.length && outlook.reason && <span className="faint">{outlook.reason}</span>}
        <span style={{ flex: 1 }} />
        <button className="btn btn-sm" disabled={!outlook.html} onClick={() => setShowPaper(!showPaper)}>{showPaper ? "紙を閉じる" : "紙を見る"}</button>
        {!locked && <IssueControl outlook={outlook} busy={busy} onIssue={onIssue} onPaperKind={onPaperKind} />}
      </div>
      {stops.length > 0 && <details className="panel-bd order-stops" open>
        <summary>発行を止めている事項の詳細</summary>
        <ul>{stops.map((stop, i) => <li key={i}>{stop}</li>)}</ul>
      </details>}
      {showPaper && outlook.html && <div className="panel-bd" style={{ paddingTop: 0 }}>
        <iframe className="preview" title="発注書のプレビュー" srcDoc={outlook.html} style={{ width: "100%", minHeight: 640 }} /></div>}
    </div>
  );
}

/** 右の欄：いま発行すると（§5）。 */
function OutlookPanel({ outlook, lines, busy, locked, showPaper, setShowPaper, onIssue, onPaperKind }: {
  outlook: OrderOutlook | null; lines: OrderDetail["lines"]; busy: boolean; locked: boolean; showPaper: boolean;
  setShowPaper: (v: boolean) => void; onIssue: IssueFn;
  onPaperKind: (k: PaperKindChoice) => void;
}) {
  if (!outlook) return <div className="panel"><div className="panel-bd faint">読み込み中…</div></div>;
  return (
    <div className="panel" style={{ position: "sticky", top: 8 }}>
      <div className="panel-hd"><h2>いま発行すると</h2></div>
      <div className="panel-bd stack">
        <div>
          <span className="tag" style={{ background: KIND_TONE[outlook.kind], borderColor: "transparent", fontWeight: 700 }}>{outlook.kindLabel}</span>
          <div className="faint" style={{ marginTop: 4 }}>書類番号 <span className="code">{outlook.nextDocumentNo}</span></div>
        </div>
        {outlook.openCount > 0 && <div>紙に出る未定の事項：<b>{outlook.openCount}</b> 件（理由と予定日つき）</div>}
        {outlook.marks.length > 0 && (
          <div className="stack" style={{ gap: 2 }}>
            <b>前回の版からの印</b>
            {outlook.marks.map((m, i) => (
              <span key={i} className="faint">{m.mark === "conf" ? "確定" : m.mark === "ext" ? "延長" : "変更"}：{lineLabel(lines, m.conditionId)} の{LINE_FIELDS.find((f) => f.key === m.key)?.label ?? m.key}{m.old ? `（前：${m.old}）` : ""}</span>
            ))}
          </div>
        )}
        {outlook.blockers.length > 0 && (
          <div className="alert stack" style={{ gap: 2 }}>
            <b>発行を止めている事項</b>
            {outlook.blockers.map((b, i) => <span key={i}>・{b.message}</span>)}
          </div>
        )}
        {outlook.missing.length > 0 && <div className="alert">テンプレートの必須の事項が空：{outlook.missing.join("、")}</div>}
        {outlook.reason && !outlook.blockers.length && !outlook.missing.length && <div className="faint">{outlook.reason}</div>}
        <div className="row">
          <button className="btn btn-sm" disabled={!outlook.html} onClick={() => setShowPaper(!showPaper)}>{showPaper ? "紙を閉じる" : "紙を見る"}</button>
          <span style={{ flex: 1 }} />
          {!locked && <IssueControl outlook={outlook} busy={busy} onIssue={onIssue} onPaperKind={onPaperKind} />}
        </div>
        {showPaper && outlook.html && <iframe className="preview" title="発注書のプレビュー" srcDoc={outlook.html} style={{ width: "100%", minHeight: 560 }} />}
      </div>
    </div>
  );
}

type IssueFn = (body?: Record<string, unknown>) => Promise<void>;

/**
 * 発行のボタン。補充はそのまま出す（受注者の承諾を要しない）。補充と変更が混ざるときは分けて 2 通（先に補充、続けて変更）。変更は、
 * 約款第3条の区分・理由・費用の扱いを聞いてから出す（受注者の承諾の署名欄が付く）。
 */
type PaperKindChoice = "auto" | "supplement" | "change";

/** 補充・変更の書面の出し方を選ぶ（差分から自動で決まるものを既定にして、人が変えられる）。 */
function PaperKindPicker({ outlook, busy, onPaperKind }: { outlook: OrderOutlook; busy: boolean; onPaperKind: (k: PaperKindChoice) => void }) {
  const choices = outlook.paperChoices ?? [];
  if (choices.length < 2) return null;
  // 補充だけの差分は「補充」が自動。補充と変更が混ざる差分は「分けて 2 通」（auto）が自動。
  const autoKey = choices.some((c) => c.key === "auto") ? "auto" : outlook.autoKind;
  const current = outlook.paperKind === "auto" ? autoKey : outlook.paperKind;
  const note = choices.find((c) => c.key === current)?.note ?? "";
  return (
    <label className="row" style={{ gap: 4, fontSize: 12 }} title={note}>
      書面
      <select value={current} disabled={busy} onChange={(e) => onPaperKind((e.target.value === autoKey ? "auto" : e.target.value) as PaperKindChoice)}>
        {choices.map((c) => <option key={c.key} value={c.key}>{c.label}{c.key === autoKey ? "（自動）" : ""}</option>)}
      </select>
    </label>
  );
}

function IssueControl({ outlook, busy, onIssue, onPaperKind }: { outlook: OrderOutlook; busy: boolean; onIssue: IssueFn; onPaperKind: (k: PaperKindChoice) => void }) {
  const [asking, setAsking] = useState(false);
  const [category, setCategory] = useState("");
  const [reason, setReason] = useState("");
  const [cost, setCost] = useState("");
  const label = outlook.kind === "supplement" ? "補充を発行する" : outlook.kind === "split" ? "補充と変更を発行する…" : outlook.needsChangeInput ? "変更を発行する…" : "発行する";
  if (!outlook.needsChangeInput || !asking) {
    return <span className="row" style={{ gap: 6 }}>
      <PaperKindPicker outlook={outlook} busy={busy} onPaperKind={onPaperKind} />
      <button className="btn btn-sm primary" disabled={busy || !outlook.canIssue}
        onClick={() => (outlook.needsChangeInput ? setAsking(true) : void onIssue())}>{label}</button>
    </span>;
  }
  const needCost = category !== "" && category !== "other";
  const ok = category && reason.trim() && (!needCost || cost.trim());
  return (
    <div className="mx-edit mx-pop order-issue-pop">
      <b style={{ fontSize: 12 }}>変更の書面（受注者の承諾の署名が付きます）</b>
      {outlook.kind === "split" && <span className="faint" style={{ fontSize: 11.5 }}>
        確定・延長は先に補充の書面（第{outlook.nextRevisionNo}版・署名なし）で出し、続けて変更の書面（第{outlook.nextRevisionNo + 1}版）を出します。2 通になります</span>}
      <select value={category} onChange={(e) => setCategory(e.target.value)} style={{ width: "100%" }}>
        <option value="">変更の区分を選ぶ</option>
        {outlook.changeCategories.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
      </select>
      <textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="変更の理由" style={{ width: "100%" }} />
      <input value={cost} onChange={(e) => setCost(e.target.value)} style={{ width: "100%" }}
        placeholder={needCost ? "費用の扱い（額と納期の変更。協議中なら「協議中（◯月◯日までに定める）」）" : "費用の扱い（任意）"} />
      <span className="row" style={{ gap: 4 }}>
        <button className="btn btn-sm primary" disabled={busy || !ok || !outlook.canIssue}
          onClick={() => void onIssue({ category, reason, cost }).then(() => setAsking(false))}>{outlook.kind === "split" ? "補充と変更を発行する" : "変更を発行する"}</button>
        <button className="btn btn-sm" onClick={() => setAsking(false)}>やめる</button>
      </span>
    </div>
  );
}

function lineLabel(lines: OrderDetail["lines"], conditionId: number): string {
  const i = lines.findIndex((l) => l.conditionId === conditionId);
  return i >= 0 ? `No.${i + 1} ${lines[i].name}` : `条件 ${conditionId}`;
}

type SetField = (body: Record<string, unknown>) => Promise<void>;

function fieldOf(order: OrderDetail, conditionId: number | null, key: string) {
  return order.fields.find((f) => (f.conditionId ?? null) === conditionId && f.key === key) ?? null;
}

interface StaffOption { id: number; name: string; department: string | null; email: string | null; status: string }
/** 取引先情報に登録してある担当者（GET /parties/:id の contacts）。 */
interface PartyContact { id: number; roles: string[]; name: string | null; email: string | null; phone: string | null; department: string | null }
const CONTACT_ROLE: Record<string, string> = { primary: "主担当", signer: "署名者", billing: "請求先" };
const contactName = (c: PartyContact) => [c.department, c.name].filter(Boolean).join("　") || c.email || `#${c.id}`;

/**
 * 名義（受注者）を変える。締結の前だけ。発行した版を無効にして、新しい名義で全文の発注書を出し直す（orders/service.ts の rename）。
 */
function RenameBox({ order, papers, busy, onRename, onCancel }: {
  order: OrderDetail; papers: OrderDetail["revisionList"]; busy: boolean;
  onRename: (partyId: number, reason: string) => Promise<void>; onCancel: () => void;
}) {
  const [partyId, setPartyId] = useState("");
  const [partyName, setPartyName] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const nos = papers.map((p) => p.documentNo ?? `#${p.documentId}`).join("・");
  const ready = Boolean(partyId) && Number(partyId) !== order.counterparty?.id && reason.trim().length > 0;
  return (
    <div className="card stack" style={{ gap: 8, padding: 12, borderColor: "var(--warn, #c80)" }}>
      <b>名義（受注者）を変える</b>
      <div className="faint">
        発行した発注書がまだ締結されていないときだけ変えられます。明細の条件・台帳・発注書の契約の相手先を新しい名義にし、
        受注者の担当者は新しい名義の主担当（個人なら本人）にします。
        {papers.length
          ? <>発行した版（{nos}）は無効にし、次の「発行する」で新しい名義の発注書を全文で出し直します（紙に「{papers[0]?.documentNo ?? "前の版"} に代わるもの」と書きます）。</>
          : <>いま生きている版はないので、無効にする版はありません。次の「発行する」で新しい名義の発注書を出します。</>}
      </div>
      <label className="stack">新しい名義
        <SearchSelect value={partyId} valueLabel={partyName} search={searchParties} placeholder="取引先を探す（個人・法人）" emptyLabel="選んでいない"
          onChange={(v, option) => { setPartyId(v); setPartyName(option?.label ?? null); }} />
      </label>
      <label className="stack">理由（台帳の経過と、無効にする版の理由に残ります）
        <input value={reason} placeholder="例：受注者の申出により法人名義から個人名義に変更" onChange={(e) => setReason(e.target.value)} />
      </label>
      <ul className="faint" style={{ margin: 0, paddingLeft: 18 }}>
        <li>法人から個人に変えると、敬称（御中 → 様）・源泉徴収・登録番号は新しい名義の取引先の設定で出ます。発行の前にプレビューで確かめてください</li>
        <li>前の版を CloudSign で送っていたら、CloudSign の画面で取り消してください（アプリからは取り消しません）</li>
        <li>前の版の実績に支払が立っていると変えられません（先に支払を取り消す）</li>
      </ul>
      <div className="row" style={{ gap: 8 }}>
        <button className="btn primary" disabled={busy || !ready} onClick={() => {
          if (!window.confirm(`${order.counterparty?.name ?? "（未設定）"} → ${partyName ?? "新しい名義"} に変え${papers.length ? `、${nos} を無効に` : ""}します。よろしいですか？`)) return;
          void onRename(Number(partyId), reason.trim());
        }}>{papers.length ? "名義を変えて、版を無効にする" : "名義を変える"}</button>
        <button className="btn" disabled={busy} onClick={onCancel}>やめる</button>
      </div>
    </div>
  );
}

function ContentTab({ order, locked, busy, setField, setFields, onUpdate, onSetLegacy, autoSpecialTerms, onComposeMaster, onRename }: {
  order: OrderDetail; locked: boolean; busy: boolean; setField: SetField;
  /** 発行した版の名義（受注者）を変える（締結の前だけ。版を無効にして出し直す）。 */
  onRename?: (partyId: number, reason: string) => Promise<void>;
  /** 基本契約書を作る（文書の画面へ。戻る先はこの台帳）。 */
  onComposeMaster?: () => void;
  /** 発注書に自動で入る特約（初版の利用許諾料の発注）。台帳の「本件業務の特約」はこの後に続く。 */
  autoSpecialTerms?: string;
  /** 旧文書（引き継ぐ過去の文書）を付ける・外す。 */
  onSetLegacy: (documentNo: string | null, issuedOn: string | null) => Promise<void>;
  setFields: (fields: Array<Record<string, unknown>>) => Promise<void>;
  onUpdate: (body: Record<string, unknown>) => Promise<void>;
}) {
  // 受注者の担当者・通知先は、取引先情報の担当者から探して入れられる（もとの文書作成フォームと同じ）。
  const [contacts, setContacts] = useState<PartyContact[] | null>(null);
  const counterpartyId = order.counterparty?.id ?? null;
  useEffect(() => {
    setContacts(null);
    if (!counterpartyId) return;
    let live = true;
    api.get<{ contacts?: PartyContact[] }>(`/parties/${counterpartyId}`)
      .then((r) => { if (live) setContacts(r.contacts ?? []); }).catch(() => { if (live) setContacts([]); });
    return () => { live = false; };
  }, [counterpartyId]);
  const contactOptions = (contacts ?? []).map((c) => ({
    value: String(c.id), label: contactName(c),
    hint: [c.roles.map((r) => CONTACT_ROLE[r] ?? r).join("・"), c.email, c.phone].filter(Boolean).join("／")
  }));
  /** 選んだ担当者の氏名・メール・電話を、3 つの欄にまとめて入れる（無い値は空にする）。 */
  const applyContact = (id: string) => {
    const c = (contacts ?? []).find((x) => String(x.id) === id);
    if (!c) return;
    void setFields([
      { conditionId: null, key: "VENDOR_CONTACT_NAME", state: "set", value: contactName(c) },
      { conditionId: null, key: "VENDOR_EMAIL", state: "set", value: c.email ?? "" },
      { conditionId: null, key: "VENDOR_CONTACT_PHONE", state: "set", value: c.phone ?? "" }
    ]);
  };
  const [title, setTitle] = useState(order.title);
  const [partyId, setPartyId] = useState(order.counterparty ? String(order.counterparty.id) : "");
  // 発行した生きている版。あれば相手先はここでは変えず、「名義を変える」で版ごと出し直す。
  const livePapers = order.revisionList.filter((r) => r.status === "issued");
  // 明細がある台帳も「名義を変える」で替える（保存では台帳の相手先しか変わらず、明細の条件・担当者が前の名義のまま残るため）。
  const viaRename = livePapers.length > 0 || order.lines.length > 0;
  const [renaming, setRenaming] = useState(false);
  useEffect(() => { setPartyId(order.counterparty ? String(order.counterparty.id) : ""); }, [order.counterparty?.id]);
  const [matterId, setMatterId] = useState(order.matter ? String(order.matter.id) : "");
  const [staff, setStaff] = useState<StaffOption[]>([]);
  useEffect(() => {
    api.get<{ staff: StaffOption[] }>("/staff").then((r) => setStaff(r.staff.filter((s) => s.status === "active"))).catch(() => undefined);
  }, []);
  const issued = order.state === "active";
  const valueOf = (key: string) => { const f = fieldOf(order, null, key); return f?.state === "set" ? f.value : null; };
  const noticeDefs = ORDER_FIELDS.filter((d) => d.notice);
  // 外部ディレクターの業務の範囲は、外部ディレクターへの発注のときだけ出す。
  // 海外向けの台帳では、国内の発注書だけの事項（支払日・適用される法令など。英文の紙に差し込み先が無い）を出さない。
  const termDefs = ORDER_FIELDS.filter((d) => !d.notice && (d.key !== "DIRECTOR_SCOPE" || order.kind === "director")
    && !(order.intl && d.domesticOnly));
  // 生きている版があるうちは、国内・海外向けを変えられない（補充・変更の書面が当初の発注書と違うことばになる）。
  const hasLivePaper = order.revisionList.some((r) => r.status === "issued");
  const row = (def: (typeof ORDER_FIELDS)[number]) => (
    <tr key={def.key}>
      <td style={{ width: 190 }}>{def.label}</td>
      <td className="faint" style={{ width: 110 }}>{CLASS_LABEL[def.cls]}</td>
      <td>{def.cls === "deferrable"
        ? <DeferrableEditor field={fieldOf(order, null, def.key)} disabled={locked || busy} fixed={order.style === "fixed"} issued={issued}
            onSet={(v) => setField({ conditionId: null, key: def.key, state: "set", value: v })}
            onOpen={(reason, dueOn) => setField({ conditionId: null, key: def.key, state: "open", reason, dueOn })} />
        : def.input === "contacts"
        ? <ContactsEditor value={valueOf(def.key)} disabled={locked || busy} candidates={contacts ?? []}
            onSave={(rows) => setField({ conditionId: null, key: def.key, state: "set", value: rows })} />
        : def.input === "date"
        ? <DateEditor value={String(valueOf(def.key) ?? "")} disabled={locked || busy || issued}
            note={issued ? "発行済みの発注書の日付は変えられません" : "第 1 版の発注書の「発注日」になります。空なら発行した日。先の日付は置けません"}
            onSave={(v) => setField({ conditionId: null, key: def.key, state: v ? "set" : "blank", value: v })} />
        : <TextEditor multiline={def.input === "longtext"} value={String(valueOf(def.key) ?? "")}
            suggestions={order.intl ? def.en?.suggestions ?? (def.suggestions?.every((x) => /^[\x20-\x7e]*$/.test(x)) ? def.suggestions : undefined) : def.suggestions}
            snippets={def.input === "longtext" ? (def.key === "DIRECTOR_SCOPE" ? "work_item" : "special_terms") : undefined}
            placeholder={order.intl ? (def.en?.fallback ? `空なら：${def.en.fallback}` : def.input === "longtext" ? "英語で書く（紙にそのまま出ます）" : "")
              : def.fallback ? `空なら：${def.fallback}` : ""} disabled={locked || busy}
            onSave={(v) => setField({ conditionId: null, key: def.key, state: "set", value: v })} />}
        {def.key === "SPECIAL_TERMS" && <SpecialTermsNote auto={autoSpecialTerms ?? ""} />}</td>
    </tr>
  );
  return (
    <div className="stack">
      <div className="row" style={{ alignItems: "end" }}>
        <label className="stack" style={{ flex: 2 }}>件名<input value={title} disabled={locked} onChange={(e) => setTitle(e.target.value)} /></label>
        <label className="stack" style={{ flex: 2 }}>相手先（受注者）
          <SearchSelect value={partyId} valueLabel={order.counterparty?.name ?? null} disabled={locked || viaRename}
            onChange={(v) => setPartyId(v)} search={searchParties} placeholder="取引先を探す" emptyLabel="未設定" />
          {viaRename && !locked && onRename && (
            <button type="button" className="btn btn-sm" style={{ alignSelf: "flex-start" }} disabled={busy}
                    onClick={() => setRenaming((v) => !v)}>{renaming ? "名義の変更をやめる" : "名義を変える…"}</button>
          )}
        </label>
        <label className="stack" style={{ flex: 2 }}>案件
          <SearchSelect value={matterId} valueLabel={order.matter ? `${order.matter.matterNo ?? ""} ${order.matter.title}`.trim() : null}
            disabled={locked} onChange={(v) => setMatterId(v)} search={searchMatters([])} placeholder="案件を探す" emptyLabel="案件なし" />
        </label>
        {!locked && <button className="btn btn-sm" disabled={busy} onClick={() => void onUpdate({
          title, ...(viaRename ? {} : { counterpartyId: partyId ? Number(partyId) : null }),
          matterId: matterId ? Number(matterId) : null })}>保存</button>}
      </div>
      {renaming && onRename && (
        <RenameBox order={order} papers={livePapers} busy={busy}
                   onCancel={() => setRenaming(false)}
                   onRename={async (pid, reason) => { await onRename(pid, reason); setRenaming(false); }} />
      )}
      <div className="row">
        <label className="row" style={{ gap: 6 }}>発注の種類
          <select value={order.kind ?? "standard"} disabled={locked || busy}
                  onChange={(e) => void onUpdate({ kind: e.target.value })}>
            <option value="standard">通常（受注者への発注）</option>
            <option value="director" disabled={order.intl}>外部ディレクターへの発注</option>
          </select></label>
        <label className="row" style={{ gap: 6 }}>発注書
          <select value={order.intl ? "intl" : "domestic"} disabled={locked || busy || hasLivePaper || order.kind === "director"}
                  title={hasLivePaper ? "発行済みの版があるうちは変えられません（版を無効にしてから変えてください）"
                    : order.kind === "director" ? "外部ディレクターへの発注は国内の発注書だけです" : undefined}
                  onChange={(e) => void onUpdate({ intl: e.target.value === "intl" })}>
            <option value="domestic">国内</option>
            <option value="intl">{INTL_LABEL}</option>
          </select></label>
        {order.intl && <span className="faint" style={{ fontSize: 12 }}>英文の発注書（PURCHASE ORDER）で出ます。未定の理由・仕様・特約など自由に書く事項は、紙にそのまま出るので英語で入れてください。補充・変更の書面も英文です</span>}
        {order.kind === "director" && <span className="faint" style={{ fontSize: 12 }}>紙の題が「発注書（外部ディレクター業務）」になり、業務の範囲と取り決め（代理権がないこと等）が明細の下に入ります</span>}
      </div>
      <div className="row">
        <span className="faint">種類：{STYLE_LABEL[order.style]}</span>
        {!locked && <button className="btn btn-sm" disabled={busy} onClick={() => void onUpdate({ style: order.style === "fixed" ? "evolving" : "fixed" })}>
          「{STYLE_LABEL[order.style === "fixed" ? "evolving" : "fixed"]}」にする</button>}
      </div>

      <MasterAgreementRow order={order} disabled={locked || busy} onUpdate={onUpdate} onCompose={locked ? undefined : onComposeMaster} />

      <LegacyDocumentEditor order={order} disabled={locked || busy} onSet={onSetLegacy} />

      <h3 style={{ margin: "8px 0 0", fontSize: 13 }}>担当者・通知先</h3>
      <p className="faint" style={{ margin: 0 }}>
        紙では当事者の欄の下に担当として出ます。通知特約と通知先の追加は、明細ページの「通知特約」のカードに出ます。
        {issued && <b>発行後に変えると補充（受注者の承諾を要しない通知）になります。</b>}
      </p>
      <table>
        <tbody>
          <tr>
            <td style={{ width: 190 }}>発注者の担当者</td>
            <td className="faint" style={{ width: 110 }}>{CLASS_LABEL.required}</td>
            <td>
              <select value={order.contactStaff?.id ?? ""} disabled={locked || busy}
                onChange={(e) => void onUpdate({ contactStaffId: e.target.value ? Number(e.target.value) : null })}>
                <option value="">（案件の担当者）</option>
                {staff.map((s) => <option key={s.id} value={s.id}>{[s.department, s.name].filter(Boolean).join("　")}</option>)}
              </select>
              <span className="faint" style={{ marginLeft: 8, fontSize: 12 }}>仕様の確定と校了の通知はこの人が行います</span>
            </td>
          </tr>
          {!locked && (
            <tr>
              <td>取引先の担当者から探す</td>
              <td className="faint">入力の補助</td>
              <td>
                {!counterpartyId ? <span className="faint">先に相手先（受注者）を選んで保存すると、取引先情報の担当者から選べます</span>
                  : contacts === null ? <span className="faint">読み込んでいます…</span>
                  : !contacts.length ? <span className="faint">{order.counterparty?.name} の取引先情報に、担当者が登録されていません（取引先の画面で登録すると、ここから選べます）</span>
                  : <div className="row" style={{ alignItems: "center" }}>
                      <div style={{ flex: "0 0 320px" }}>
                        <SearchSelect value="" options={contactOptions} disabled={busy} placeholder="氏名・部署・メールで探す"
                                      onChange={(v) => { if (v) applyContact(v); }} />
                      </div>
                      <span className="faint" style={{ fontSize: 12 }}>選ぶと、下の 氏名・メール・電話 に入ります（あとから手で直せます）</span>
                    </div>}
              </td>
            </tr>
          )}
          {noticeDefs.map(row)}
        </tbody>
      </table>

      <h3 style={{ margin: "8px 0 0", fontSize: 13 }}>取引条件・特約</h3>
      <table>
        <tbody>{termDefs.map(row)}</tbody>
      </table>
      <p className="faint">修正と変更の扱いは約款第3条によります（固定文言）。報酬に含む修正の回数を入れると、発注書に括弧書きで添えます。</p>
    </div>
  );
}

/**
 * 発注全体の未定にできる欄（全体の校了予定・別紙仕様書）。値を入れるか、理由と予定日を付けて未定にする。
 * 未定の確定・延長は「未定事項」のタブ（明細の未定と同じ）。発行後に未定にすると変更になる。
 */
function DeferrableEditor({ field, disabled, fixed, issued, onSet, onOpen }: {
  field: OrderDetail["fields"][number] | null | undefined; disabled?: boolean; fixed: boolean; issued: boolean;
  onSet: (v: string) => Promise<void> | void; onOpen: (reason: string, dueOn: string) => Promise<void> | void;
}) {
  const [opening, setOpening] = useState(false);
  const [reason, setReason] = useState("");
  const [due, setDue] = useState("");
  if (field?.state === "open") {
    return <span><span className="tag warn">未定</span> {field.reason}（{field.dueOn} までに定める）
      <span className="faint" style={{ marginLeft: 6, fontSize: 12 }}>確定・延長は「未定事項」のタブで</span></span>;
  }
  if (opening) {
    return (
      <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="定められない理由" style={{ flex: 1, minWidth: 200 }} />
        <input type="date" value={due} onChange={(e) => setDue(e.target.value)} title="定める予定期日" />
        <button className="btn btn-sm" onClick={() => setOpening(false)}>やめる</button>
        <button className="btn btn-sm primary" disabled={!reason.trim() || !due}
                onClick={() => void Promise.resolve(onOpen(reason.trim(), due)).then(() => setOpening(false))}>未定にする</button>
      </div>
    );
  }
  return (
    <div className="row" style={{ gap: 6 }}>
      <div style={{ flex: 1 }}><TextEditor value={field?.state === "set" ? String(field.value ?? "") : ""} disabled={disabled} onSave={onSet}
        placeholder="空なら紙に出しません" /></div>
      {!disabled && !fixed && <button className="btn btn-sm" title={issued ? "発行後に未定にすると変更（受注者の承諾が要る）になります" : "理由と予定日を付けて未定にする"}
        onClick={() => { setOpening(true); setReason(""); setDue(""); }}>未定にする</button>}
    </div>
  );
}

/** 通知先の追加（役割・氏名・連絡先の行）。外部ディレクター・CC 先など。 */
function ContactsEditor({ value, disabled, candidates = [], onSave }: {
  value: unknown; disabled?: boolean; onSave: (rows: Array<{ label: string; name: string; contact: string }>) => Promise<void> | void;
  /** 取引先情報の担当者。ここから行を足せる。 */
  candidates?: PartyContact[];
}) {
  const initial = useMemo(() => (Array.isArray(value) ? value as Array<Record<string, unknown>> : [])
    .map((r) => ({ label: String(r.label ?? ""), name: String(r.name ?? ""), contact: String(r.contact ?? "") })), [value]);
  const [rows, setRows] = useState(initial);
  useEffect(() => { setRows(initial); }, [initial]);
  const dirty = JSON.stringify(rows) !== JSON.stringify(initial);
  const set = (i: number, k: "label" | "name" | "contact", v: string) =>
    setRows((x) => x.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  return (
    <div className="stack" style={{ gap: 4 }}>
      {rows.map((r, i) => (
        <div key={i} className="row" style={{ gap: 4 }}>
          <input value={r.label} disabled={disabled} placeholder="役割（外部ディレクター・CC など）" style={{ width: 200 }} onChange={(e) => set(i, "label", e.target.value)} />
          <input value={r.name} disabled={disabled} placeholder="氏名・会社" style={{ flex: 1 }} onChange={(e) => set(i, "name", e.target.value)} />
          <input value={r.contact} disabled={disabled} placeholder="メール・電話" style={{ flex: 1 }} onChange={(e) => set(i, "contact", e.target.value)} />
          {!disabled && <button className="btn btn-sm" onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>外す</button>}
        </div>
      ))}
      {!disabled && (
        <div className="row">
          <button className="btn btn-sm" onClick={() => setRows((x) => [...x, { label: "", name: "", contact: "" }])}>行を足す</button>
          {candidates.length > 0 && (
            <div style={{ width: 300 }}>
              <SearchSelect value="" placeholder="取引先の担当者から足す"
                options={candidates.map((c) => ({ value: String(c.id), label: contactName(c), hint: [c.email, c.phone].filter(Boolean).join("／") }))}
                onChange={(v) => {
                  const c = candidates.find((x) => String(x.id) === v);
                  if (c) setRows((x) => [...x, { label: "", name: contactName(c), contact: c.email ?? c.phone ?? "" }]);
                }} />
            </div>
          )}
          {dirty && <button className="btn btn-sm primary" onClick={() => void onSave(rows.filter((r) => r.name.trim() || r.contact.trim()))}>保存</button>}
        </div>
      )}
      {!rows.length && disabled && <span className="faint">（なし）</span>}
    </div>
  );
}

/** 日付の欄（発注日）。空にもできる。 */
function DateEditor({ value, onSave, disabled, note }: {
  value: string; onSave: (v: string) => Promise<void> | void; disabled?: boolean; note?: string;
}) {
  const [text, setText] = useState(value);
  useEffect(() => { setText(value); }, [value]);
  const dirty = text !== value;
  return (
    <div className="row" style={{ alignItems: "center", flexWrap: "wrap" }}>
      <input type="date" value={text} disabled={disabled} onChange={(e) => setText(e.target.value)} />
      {dirty && !disabled && <button className="btn btn-sm" onClick={() => void onSave(text)}>保存</button>}
      {note && <span className="faint" style={{ fontSize: 12 }}>{note}</span>}
    </div>
  );
}

/**
 * 「本件業務の特約」の欄の下の注記（2026-12-05）。発注書では、この欄の文は 2 ページ目の「本件業務の特約」に出る。
 * 初版の利用許諾料の発注なら、自動の特約が先に入り、この欄の文はその後に続く（上書きしない）。
 */
function SpecialTermsNote({ auto }: { auto: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="stack" style={{ gap: 4, marginTop: 4 }}>
      <small className="faint">発注書の 2 ページ目「本件業務の特約」に出ます（空なら枠ごと出ません）。</small>
      {auto && (
        <>
          <small className="faint">
            この発注には、初版の利用許諾料の特約が自動で先に入ります。この欄に書いた文は、その後に続けて載せます（自動の特約は消えません）。
            <button type="button" className="linky" onClick={() => setOpen((v) => !v)}>{open ? "閉じる" : "自動で入る特約を見る"}</button>
          </small>
          {open && <textarea rows={10} readOnly value={auto} aria-label="自動で入る特約" />}
        </>
      )}
    </div>
  );
}

function TextEditor({ value, onSave, disabled, multiline, placeholder, suggestions, snippets }: {
  /** 定型文から呼び出す（長文の欄）。値は最初に開く区分（特約・備考／業務明細・仕様）。入れたあと「保存」で確定。 */
  snippets?: string;
  value: string; onSave: (v: string) => Promise<void> | void; disabled?: boolean; multiline?: boolean; placeholder?: string;
  /** よく使う書き方。「候補」から選ぶと欄に入る（保存は別。自由に書き直せる）。 */
  suggestions?: string[];
}) {
  const [text, setText] = useState(value);
  useEffect(() => { setText(value); }, [value]);
  const dirty = text !== value;
  return (
    <div className="row" style={{ alignItems: "start" }}>
      {multiline
        ? <textarea value={text} rows={3} disabled={disabled} placeholder={placeholder} onChange={(e) => setText(e.target.value)} style={{ flex: 1 }} />
        : <input value={text} disabled={disabled} placeholder={placeholder} onChange={(e) => setText(e.target.value)} style={{ flex: 1 }} />}
      {!disabled && suggestions && suggestions.length > 0 && (
        <select value="" aria-label="候補から選ぶ" style={{ width: 92 }} onChange={(e) => { if (e.target.value) setText(e.target.value); }}>
          <option value="">候補 ▾</option>
          {suggestions.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      )}
      {dirty && !disabled && <button className="btn btn-sm" onClick={() => void onSave(text)}>保存</button>}
      {!disabled && snippets && <SnippetPicker value={text} hint={snippets} onInsert={(next) => setText(next)} />}
    </div>
  );
}

/** 表で直すときに保留している 1 か所（保存で /fields/batch にまとめて送る）。 */
interface PendingCell { conditionId: number; key: LineKey; state: "set" | "open" | "blank"; value?: unknown; reason?: string; dueOn?: string }
const cellKey = (conditionId: number, key: string) => `${conditionId}:${key}`;
/** 原則と違うときだけ入れる欄。ふだんは列を畳む。 */
const PRINCIPLE_KEYS: LineKey[] = ["recv", "place", "insp", "pay"];
const COL_WIDTH: Partial<Record<LineKey, number>> = { form: 86, rights: 86, price: 110, qty: 96, due: 150, hand: 170, spec: 260 };
/** 額の見え方。円は「¥ 1,200」、外貨は通貨コードを付ける（EUR 1,200）。 */
const yenText = (raw: string, currency = "JPY") => (raw && Number.isFinite(Number(raw))
  ? `${currency === "JPY" ? "¥" : currency} ${Number(raw).toLocaleString("ja-JP")}` : raw);

/** 保留中の値の見え方（表のセルに出す文字）。 */
/** 受領の額（予定・実績に書いた最小通貨単位の額。EUR ならセント）の見え方。表示の単位に戻して通貨を付ける。 */
const minorText = (amount: unknown, currency = "JPY") =>
  yenText(String(Number(amount ?? 0) / (["JPY", "KRW", "VND"].includes(currency) ? 1 : 100)), currency);
/**
 * 明細の行の作品（品目 = 条件明細に結び付く作品）。台帳の表の上で付ける・付け替える・外す。
 * 作品が無いと、利用許諾条件を作れず、作品台帳にも出ない。保存は条件明細をその場で直す口（/orders/reorg/conditions/:id）。
 */
function LineWork({ line, locked, onChanged }: { line: OrderDetail["lines"][number]; locked: boolean; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [picked, setPicked] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(workId: number | null) {
    setBusy(true); setError(null);
    try {
      await api.patch(`/orders/reorg/conditions/${line.conditionId}`, { workId });
      setEditing(false); setPicked("");
      onChanged();
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  return (
    <div style={{ fontSize: 11.5, marginTop: 2 }}>
      {!editing ? (
        <div className="row" style={{ gap: 6, alignItems: "baseline", flexWrap: "wrap" }}>
          {line.work
            ? <span>作品：{line.work.title}
                {line.work.code && <span className="faint code" style={{ marginLeft: 4 }}>{line.work.code}</span>}</span>
            : <span className="tag warn" style={{ fontSize: 11 }}>作品なし</span>}
          {!locked && <button type="button" className="linky" onClick={() => { setEditing(true); setError(null); }}>
            {line.work ? "付け替える" : "＋ 作品を紐づける"}</button>}
        </div>
      ) : (
        <div className="stack" style={{ gap: 4, minWidth: 220 }}>
          <SearchSelect value={picked} onChange={setPicked} search={searchWorks} placeholder="作品名・作品コードで探す" />
          <div className="row" style={{ gap: 6 }}>
            <button type="button" className="btn btn-sm" disabled={busy || !picked || Number(picked) === line.work?.id}
              onClick={() => void save(Number(picked))}>紐づける</button>
            {line.work && <button type="button" className="btn btn-sm" disabled={busy}
              title="この品目から作品を外します" onClick={() => void save(null)}>外す</button>}
            <button type="button" className="linky" disabled={busy} onClick={() => { setEditing(false); setPicked(""); }}>やめる</button>
          </div>
        </div>
      )}
      {error && <div className="alert" style={{ marginTop: 2 }}>{error}</div>}
    </div>
  );
}

/** 品目（条件）の通貨。台帳に無い条件は円として出す。 */
const lineCurrency = (order: OrderDetail | null | undefined, conditionId: number | null | undefined) =>
  order?.lines.find((l) => l.conditionId === conditionId)?.currency ?? "JPY";

function pendingText(p: PendingCell, seedText: string, currency = "JPY"): string {
  if (p.state === "open") return "";
  if (p.state === "blank") return "（空のまま）";
  const v = p.value;
  if (v === null || v === undefined || v === "") return seedText;
  if (p.key === "qty" && typeof v === "object") {
    const q = v as { quantity?: number; unit?: string };
    return [q.quantity, q.unit].filter((x) => x !== undefined && x !== "").join(" ");
  }
  if (p.key === "price") return yenText(String(v), currency);
  return String(v);
}

/**
 * 明細を表（品目 × 欄）で直す。作品の「まとめて直す」と同じ作り：
 *   セルを押して直す（何か所でも。保存はまだ）→ 直したところは「旧 → 新」→ 下の帯でまとめて保存。
 *   未定は理由と予定日つき。同じ欄を全品目に入れることもできる。
 */
function LinesTab({ order, outlook, locked, busy, onSaveAll, onAdd, onRemove, onReload, onOpenCondition }: {
  order: OrderDetail; outlook: OrderOutlook | null; locked: boolean; busy: boolean;
  /** 条件明細の画面で開く（戻る先にこの発注台帳を覚えておく）。 */
  onOpenCondition?: (conditionId: number) => void;
  /** 条件明細をここで直したあと、台帳の表と紙を読み直す。 */
  onReload: () => void;
  onSaveAll: (fields: Array<Record<string, unknown>>, basis: string | null) => Promise<boolean>;
  onAdd: (ids: number[]) => Promise<void>; onRemove: (conditionId: number) => Promise<void>;
}) {
  const [adding, setAdding] = useState("");
  /** 条件明細をここで直す表（OrderReorg の埋め込み）を開いているか。 */
  const [editingConditions, setEditingConditions] = useState(false);
  /** 新しい条件明細（業務委託）をここで作って、そのまま明細に足す。 */
  const [creating, setCreating] = useState(false);
  /** 店舗イベント審判業務のかんたん入力（店舗 → 担当取引先 → 開催日）で条件を作って足す。 */
  const [judging, setJudging] = useState(false);
  /** 品目ごとの「詳しく編集」：条件明細の編集フォーム（ConditionEdit）をこの画面で開く。 */
  const [detailEdit, setDetailEdit] = useState<ConditionDetail | null>(null);
  const [detailNote, setDetailNote] = useState<string | null>(null);
  const [detailErr, setDetailErr] = useState<string | null>(null);
  async function openDetail(conditionId: number) {
    setDetailErr(null); setDetailNote(null);
    try { setDetailEdit(await api.get<ConditionDetail>(`/conditions/${conditionId}`)); }
    catch (e) { setDetailErr(e instanceof ApiError ? e.message : String(e)); }
  }
  const [pending, setPending] = useState<Map<string, PendingCell>>(new Map());
  const [cell, setCell] = useState<{ conditionId: number; key: LineKey } | null>(null);
  const [showPrinciple, setShowPrinciple] = useState(false);
  const [basis, setBasis] = useState("");
  const rows = useMemo(() => new Map((outlook?.lines ?? []).map((r) => [Number(r.condition_id), r])), [outlook]);
  // 原則と違う欄は、どこかの品目に値・未定・保留があれば列を出す。
  const principleUsed = PRINCIPLE_KEYS.filter((k) => order.lines.some((l) => {
    const f = fieldOf(order, l.conditionId, k);
    return pending.has(cellKey(l.conditionId, k)) || (f && (f.state === "open" || (f.state === "set" && f.value !== null && f.value !== "")));
  }));
  const cols = LINE_FIELDS.filter((d) => !PRINCIPLE_KEYS.includes(d.key) || showPrinciple || principleUsed.includes(d.key));
  const hiddenCols = LINE_FIELDS.length - cols.length;

  const put = (cells: PendingCell[]) => setPending((m) => {
    const next = new Map(m);
    for (const c of cells) next.set(cellKey(c.conditionId, c.key), c);
    return next;
  });
  const undo = (conditionId: number, key: string) => setPending((m) => { const n = new Map(m); n.delete(cellKey(conditionId, key)); return n; });
  // 確定にあたる保留（発行済みの台帳で、未定の欄に値を入れる）があれば根拠を聞く。
  const confirms = order.state === "active" ? [...pending.values()].filter((p) => p.state === "set"
    && fieldOf(order, p.conditionId, p.key)?.state === "open").length : 0;

  async function save() {
    const ok = await onSaveAll([...pending.values()].map((p) => ({
      conditionId: p.conditionId, key: p.key, state: p.state,
      ...(p.state === "set" ? { value: p.value ?? null } : {}),
      ...(p.state === "open" ? { reason: p.reason, dueOn: p.dueOn } : {})
    })), basis.trim() || null);
    if (ok) { setPending(new Map()); setBasis(""); setCell(null); }
  }

  return (
    <div className="stack">
      {!locked && (
        <div className="row">
          <div style={{ flex: 1 }}>
            <SearchSelect value={adding} onChange={(v) => setAdding(v)} search={searchServiceConditions} placeholder="明細に足す条件（業務委託）を探す" />
          </div>
          <button className="btn btn-sm" disabled={!adding || busy} onClick={() => { void onAdd([Number(adding)]); setAdding(""); }}>明細に足す</button>
          {!creating && <button className="btn btn-sm" disabled={busy} onClick={() => setCreating(true)}
                                title="条件明細（業務委託）を新しく登録して、そのままこの台帳の明細に足します">＋ 新しい条件を作って足す</button>}
          {!judging && <button className="btn btn-sm" disabled={busy} onClick={() => setJudging(true)}
                               title="店舗 → 担当取引先 → 開催日 を入れるだけで、条件明細を作ってこの台帳の明細に足します">＋ イベント審判業務から足す</button>}
        </div>
      )}
      {judging && !locked && (
        <StoreJudgeOrders onOpenDocument={() => undefined}
          ledger={{ orderId: order.id, onDone: () => { setJudging(false); onReload(); }, onCancel: () => setJudging(false) }} />
      )}
      {creating && !locked && (
        <ServiceLinesForm
          preset={{ ...(order.counterparty ? { counterpartyId: String(order.counterparty.id) } : {}),
                    ...(order.matter ? { matterId: String(order.matter.id) } : {}) }}
          counterpartyName={order.counterparty?.name ?? null} initialTitle={order.title}
          onDone={(r) => { setCreating(false); const ids = r.conditions.map((c) => c.id); if (ids.length) void onAdd(ids); }}
          onCancel={() => setCreating(false)} />
      )}
      {order.lines.length > 0 && !locked && order.state === "drafting" && !editingConditions && (
        <div className="row" style={{ alignItems: "center" }}>
          <button className="btn btn-sm" onClick={() => setEditingConditions(true)}>条件明細を直す</button>
          <span className="faint" style={{ fontSize: 12 }}>品目名・算定方式・金額・期間・定期払いの回数 など、条件明細そのものをこの画面で直します</span>
        </div>
      )}
      {editingConditions && <OrderReorg orderId={order.id} onSaved={onReload} onClose={() => setEditingConditions(false)} />}
      {detailErr && <p className="err">{detailErr}</p>}
      {detailNote && <p className="faint">{detailNote}</p>}
      {detailEdit && (
        <div className="panel" ref={(el) => el?.scrollIntoView({ block: "nearest" })}>
          <div className="panel-bd stack">
            <div className="row" style={{ alignItems: "center" }}>
              <b>条件明細を編集：{detailEdit.conditionNo ?? `#${detailEdit.id}`}</b>
              <span className="faint">{detailEdit.name}</span>
              <span style={{ flex: 1 }} />
              {onOpenCondition && <button className="linky" onClick={() => onOpenCondition(detailEdit.id)}>条件明細の画面で開く →</button>}
            </div>
            <ConditionEdit detail={detailEdit}
              onOpenCondition={onOpenCondition}
              onCancel={() => setDetailEdit(null)}
              onDone={(r: EditResult) => {
                setDetailEdit(null);
                setDetailNote(r.revisedTo
                  ? `実績があるので改訂しました（新しい版 #${r.revisedTo}）。台帳の明細は新しい版を見ます。`
                  : "条件明細を保存しました");
                onReload();
              }} />
          </div>
        </div>
      )}
      {!order.lines.length ? <p className="faint">明細の行がありません。条件明細（業務委託）を足してください。</p> : (
        <div className="tablewrap order-line-table">
          <table className="mx-table">
            <thead>
              <tr>
                <th style={{ width: 36 }}>No.</th>
                <th style={{ minWidth: 140 }}>品目</th>
                {cols.map((d) => (
                  <th key={d.key} style={{ minWidth: COL_WIDTH[d.key] ?? 130 }}>
                    {d.label.replace(/（原則と違うとき）/, "")}
                    <div className="faint" style={{ fontWeight: 400, fontSize: 10.5 }}>{CLASS_LABEL[d.cls]}{PRINCIPLE_KEYS.includes(d.key) ? "・原則と違うとき" : ""}</div>
                  </th>
                ))}
                <th className="num" style={{ width: 110 }}>金額</th>
                {!locked && <th style={{ width: 60 }} />}
              </tr>
            </thead>
            <tbody>
              {order.lines.map((line, i) => {
                const row = rows.get(line.conditionId) ?? null;
                const amountOpen = Boolean((row?.open as Record<string, unknown> | undefined)?.qty || (row?.open as Record<string, unknown> | undefined)?.price);
                return (
                  <tr key={line.conditionId}>
                    <td>{i + 1}</td>
                    <td><b>{line.name}</b><div className="faint code" style={{ fontSize: 11 }}>{line.conditionNo}</div>
                      <LineWork line={line} locked={locked} onChanged={onReload} />
                      <OrderLineLicense key={`${line.conditionId}:${line.work?.id ?? 0}`} conditionId={line.conditionId} locked={locked} onChanged={onReload} />
                      <div className="row" style={{ gap: 8, marginTop: 2 }}>
                        <button className="linky" style={{ fontSize: 11.5 }} disabled={busy}
                          title="算定方式・期間・支払・権利の範囲など、条件明細の細かい欄をこの画面で直します"
                          onClick={() => void openDetail(line.conditionId)}>詳しく編集</button>
                        {onOpenCondition && <button className="linky faint" style={{ fontSize: 11.5 }}
                          onClick={() => onOpenCondition(line.conditionId)}>条件明細の画面へ</button>}
                      </div></td>
                    {cols.map((def) => {
                      const f = fieldOf(order, line.conditionId, def.key);
                      const p = pending.get(cellKey(line.conditionId, def.key));
                      const raw = row ? lineText(row, def.key) : "";
                      const savedText = def.key === "price" ? yenText(raw, outlook?.currency) : raw;
                      const fromLedger = f?.state === "set" && f.value !== null && f.value !== "";
                      const open = f?.state === "open";
                      const isEditing = cell?.conditionId === line.conditionId && cell.key === def.key;
                      return (
                        <td key={def.key} style={{ position: "relative" }}>
                          {isEditing ? (
                            <CellEditor def={def} order={order}
                              current={p ?? (open ? { conditionId: line.conditionId, key: def.key, state: "open", reason: f!.reason ?? "", dueOn: f!.dueOn ?? "" }
                                : fromLedger ? { conditionId: line.conditionId, key: def.key, state: "set", value: f!.value } : null)}
                              seedText={raw}
                              onCancel={() => setCell(null)}
                              onDone={(c, all) => {
                                put((all ? order.lines.map((l) => l.conditionId) : [line.conditionId])
                                  .map((cid) => ({ ...c, conditionId: cid, key: def.key })));
                                setCell(null);
                              }} />
                          ) : (
                            <span className={`mx-cell${p ? " mx-chg" : ""}`} role="button" tabIndex={locked ? -1 : 0}
                              title={locked ? undefined : "押して直す"} style={{ whiteSpace: "pre-wrap", cursor: locked ? "default" : "pointer" }}
                              onClick={() => { if (!locked) setCell({ conditionId: line.conditionId, key: def.key }); }}
                              onKeyDown={(e) => { if (e.key === "Enter" && !locked) setCell({ conditionId: line.conditionId, key: def.key }); }}>
                              {p && <span className="mx-old">{open ? `未定（${f!.dueOn}）` : savedText || "（空）"}</span>}
                              {p ? (p.state === "open"
                                    ? <OpenBadge reason={p.reason ?? ""} due={p.dueOn ?? ""} />
                                    : pendingText(p, raw, outlook?.currency) || <span className="faint">（空）</span>)
                                : open ? <OpenBadge reason={f!.reason ?? ""} due={f!.dueOn ?? ""} extended={f!.extendedCount} />
                                : savedText ? <>{savedText}{!fromLedger && <span className="faint" style={{ fontSize: 10.5, marginLeft: 4 }}>条件</span>}</>
                                : <span className="faint">（空）</span>}
                              {p && <button type="button" className="linky mx-undo" title="元に戻す"
                                onClick={(e) => { e.stopPropagation(); undo(line.conditionId, def.key); }}>×</button>}
                            </span>
                          )}
                        </td>
                      );
                    })}
                    <td className="num">{amountOpen ? <span className="faint">単価で算定</span>
                      : row ? yenText(String(row.amount_ex_tax ?? ""), outlook?.currency) : ""}</td>
                    {!locked && <td style={{ whiteSpace: "nowrap" }}><button className="btn btn-sm" disabled={busy || pending.size > 0}
                      title={pending.size ? "保存してから外してください" : "明細から外す"}
                      onClick={() => { if (confirm(`No.${i + 1} ${line.name} を明細から外しますか？`)) void onRemove(line.conditionId); }}>外す</button></td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {(hiddenCols > 0 || showPrinciple) && order.lines.length > 0 && (
        <button className="linky faint" style={{ alignSelf: "flex-start" }} onClick={() => setShowPrinciple(!showPrinciple)}>
          {showPrinciple ? "原則どおりの列を畳む" : `原則と違う受領・受領の場所・検査・支払期日の列を出す（${hiddenCols} 列）`}
        </button>
      )}
      {pending.size > 0 && (
        <div className="mx-bar">
          <b>変更 {pending.size} か所</b>
          <span className="faint">保存すると、右の「いま発行すると」に反映します</span>
          {confirms > 0 && (
            <label className="row" style={{ gap: 6 }}>確定の根拠（{confirms} か所）
              <input value={basis} onChange={(e) => setBasis(e.target.value)} placeholder="1/20 のメールで確定 など" style={{ width: 240 }} />
            </label>
          )}
          <span style={{ flex: 1 }} />
          <button className="btn btn-sm" disabled={busy} onClick={() => { setPending(new Map()); setCell(null); }}>すべて元に戻す</button>
          <button className="btn btn-sm primary" disabled={busy} onClick={() => void save()}>まとめて保存</button>
        </div>
      )}
    </div>
  );
}

function OpenBadge({ reason, due, extended }: { reason: string; due: string; extended?: number }) {
  return (
    <span>
      <span className="tag" style={{ background: "var(--warn-soft)", borderColor: "transparent" }}>未定</span>
      <span style={{ fontSize: 11.5 }}> {reason}<br /><span className="faint">{due} まで{extended ? `・延長 ${extended} 回` : ""}</span></span>
    </span>
  );
}

/** セルの入力（ポップアップ）。値／未定／条件の値に戻す／空のまま と、同じ欄を全品目に入れる。 */
function CellEditor({ def, order, current, seedText, onDone, onCancel }: {
  def: (typeof LINE_FIELDS)[number]; order: OrderDetail; current: PendingCell | null; seedText: string;
  onDone: (c: Omit<PendingCell, "conditionId" | "key">, all: boolean) => void; onCancel: () => void;
}) {
  const canDefer = def.cls === "deferrable" && order.style === "evolving";
  const canBlank = def.cls === "optional";
  const [mode, setMode] = useState<"set" | "open">(current?.state === "open" ? "open" : "set");
  const v = current?.state === "set" ? current.value : null;
  const q = v && typeof v === "object" ? v as { quantity?: number; unit?: string } : null;
  const [text, setText] = useState(q ? String(q.quantity ?? "") : v === null || v === undefined ? "" : String(v));
  const [unit, setUnit] = useState(q?.unit ?? "");
  const [reason, setReason] = useState(current?.state === "open" ? current.reason ?? "" : "");
  const [dueOn, setDueOn] = useState(current?.state === "open" ? current.dueOn ?? "" : "");
  const [all, setAll] = useState(false);
  const value = def.input === "qty" ? (text ? { quantity: Number(text), ...(unit ? { unit } : {}) } : "")
    : def.input === "number" ? (text ? Number(text) : "") : text;
  const ok = mode === "open" ? Boolean(reason.trim() && dueOn) : true;
  const done = () => { if (ok) onDone(mode === "open" ? { state: "open", reason: reason.trim(), dueOn } : { state: "set", value }, all); };
  const keys = (e: React.KeyboardEvent) => { if (e.key === "Escape") onCancel(); if (e.key === "Enter" && def.input !== "longtext") done(); };
  return (
    <span className="mx-edit mx-pop" style={{ position: "absolute", zIndex: 5, minWidth: 260, top: 2, left: 2 }}>
      <b style={{ fontSize: 12 }}>{def.label}</b>
      {canDefer && (
        <span className="chips">
          <button type="button" className="chip" aria-pressed={mode === "set"} onClick={() => setMode("set")}>値</button>
          <button type="button" className="chip" aria-pressed={mode === "open"} onClick={() => setMode("open")}>未定にする</button>
        </span>
      )}
      {mode === "set" ? (
        def.input === "choice" ? (
          <select autoFocus value={text} onChange={(e) => setText(e.target.value)} onKeyDown={keys}>
            <option value="">（条件の値：{seedText || "空"}）</option>
            {(def.choices ?? []).map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        ) : def.input === "longtext" ? (
          <textarea autoFocus rows={5} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={keys} style={{ width: 300 }}
            placeholder={seedText ? `空なら条件の値：${seedText}` : "複数行で書けます"} />
        ) : def.input === "qty" ? (
          <span className="row"><input autoFocus type="number" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={keys} placeholder="数量" style={{ width: 90 }} />
            <input value={unit} onChange={(e) => setUnit(e.target.value)} onKeyDown={keys} placeholder="単位" style={{ width: 70 }} /></span>
        ) : (
          <input autoFocus type={def.input === "number" ? "number" : "text"} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={keys}
            style={{ width: 220 }} placeholder={def.input === "date_or_text" ? "2027-01-31 か「2027年1月〜3月」" : seedText ? `空なら条件の値：${seedText}` : ""} />
        )
      ) : (
        <>
          <input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} onKeyDown={keys} placeholder="理由（仕様の検討中 など）" style={{ width: 240 }} />
          <input type="date" value={dueOn} onChange={(e) => setDueOn(e.target.value)} onKeyDown={keys} />
          <span className="faint" style={{ fontSize: 11 }}>未定には理由と予定日が要ります（取適法 4 条）</span>
        </>
      )}
      {order.lines.length > 1 && (
        <label className="row" style={{ gap: 4, fontSize: 12 }}><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
          全品目（{order.lines.length} 行）のこの事項に入れる</label>
      )}
      <span className="row" style={{ gap: 4 }}>
        <button className="btn btn-sm primary" disabled={!ok} onClick={done}>入れる</button>
        {mode === "set" && seedText && <button className="btn btn-sm" title="台帳の値を外して条件の値で出す" onClick={() => onDone({ state: "set", value: null }, all)}>条件の値に戻す</button>}
        {canBlank && mode === "set" && <button className="btn btn-sm" onClick={() => onDone({ state: "blank" }, all)}>空のまま</button>}
        <button className="btn btn-sm" onClick={onCancel}>やめる</button>
      </span>
    </span>
  );
}

function OpenTab({ order, locked, busy, setField }: { order: OrderDetail; locked: boolean; busy: boolean; setField: SetField }) {
  const open = order.fields.filter((f) => f.state === "open").sort((a, b) => (a.dueOn ?? "9999").localeCompare(b.dueOn ?? "9999"));
  const [acting, setActing] = useState<{ key: string; conditionId: number | null; mode: "confirm" | "extend" } | null>(null);
  const [value, setValue] = useState("");
  const [basis, setBasis] = useState("");
  const [due, setDue] = useState("");
  const [reason, setReason] = useState("");
  const lineName = (cid: number | null) => {
    const i = order.lines.findIndex((l) => l.conditionId === cid);
    return i >= 0 ? `No.${i + 1} ${order.lines[i].name}` : "発注全体";
  };
  if (!open.length) return <p className="faint">未定の事項はありません。</p>;
  return (
    <div className="tablewrap order-table-scroll"><table>
      <thead><tr><th>品目</th><th>事項</th><th>理由</th><th>予定日</th><th className="num">延長</th><th /></tr></thead>
      <tbody>
        {open.map((f) => {
          const label = (f.conditionId === null ? ORDER_FIELDS.find((d) => d.key === f.key)?.label : LINE_FIELDS.find((d) => d.key === f.key)?.label) ?? f.key;
          const here = acting && acting.key === f.key && acting.conditionId === f.conditionId;
          return (
            <tr key={`${f.conditionId}:${f.key}`}>
              <td>{lineName(f.conditionId)}</td>
              <td>{label}</td>
              <td>{f.reason}</td>
              <td><OrderDue date={f.dueOn} alert={order.state === "active" || order.state === "drafting"} /></td>
              <td className="num">{f.extendedCount}</td>
              <td style={{ minWidth: 260 }}>
                {!locked && !here && (
                  <div className="row">
                    <button className="btn btn-sm" disabled={busy} onClick={() => { setActing({ key: f.key, conditionId: f.conditionId, mode: "confirm" }); setValue(""); setBasis(""); }}>確定する</button>
                    <button className="btn btn-sm" disabled={busy} onClick={() => { setActing({ key: f.key, conditionId: f.conditionId, mode: "extend" }); setDue(f.dueOn ?? ""); setReason(f.reason ?? ""); }}>延長する</button>
                  </div>
                )}
                {!locked && here && acting!.mode === "confirm" && (
                  <div className="stack">
                    <textarea rows={2} value={value} onChange={(e) => setValue(e.target.value)} placeholder={`${label}の値`} />
                    <input value={basis} onChange={(e) => setBasis(e.target.value)} placeholder="確定の根拠（1/20 のメールで確定 など）" />
                    <div className="row"><span style={{ flex: 1 }} />
                      <button className="btn btn-sm" onClick={() => setActing(null)}>やめる</button>
                      <button className="btn btn-sm primary" disabled={busy || !value.trim()} onClick={() => void setField({
                        conditionId: f.conditionId, key: f.key, state: "set",
                        value: f.key === "qty" ? { quantity: Number(value) } : f.key === "price" ? Number(value) : value, basis
                      }).then(() => setActing(null))}>確定</button></div>
                  </div>
                )}
                {!locked && here && acting!.mode === "extend" && (
                  <div className="stack">
                    <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
                    <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="理由" />
                    {<span className="faint" style={{ fontSize: 12 }}>延長は何回でもできます。延ばしたら、変更合意を書面（補充）にして受注者へ通知します{f.extendedCount >= 1 ? `（これまでに ${f.extendedCount} 回）` : ""}。</span>}
                    <div className="row"><span style={{ flex: 1 }} />
                      <button className="btn btn-sm" onClick={() => setActing(null)}>やめる</button>
                      <button className="btn btn-sm primary" disabled={busy || !due || !reason.trim()} onClick={() => void setField({
                        conditionId: f.conditionId, key: f.key, state: "open", reason, dueOn: due
                      }).then(() => setActing(null))}>延長</button></div>
                  </div>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table></div>
  );
}

/**
 * メールの CC から拾った提出の候補（server/orders/mail-candidates.ts）。確かめて「提出として記録」するか「見送る」。
 * 自動では提出にも受領にもしない。品目は件名・本文に品目名が 1 つだけあればそれを既定にする。
 */
function MailCandidates({ order, busy, onAccept, onDismiss }: {
  order: OrderDetail; busy: boolean;
  onAccept: (cid: number, body: Record<string, unknown>) => Promise<void>;
  onDismiss: (cid: number, reason: string | null) => Promise<void>;
}) {
  const list = order.mailCandidates ?? [];
  const [picks, setPicks] = useState<Record<number, { cid: string; on: string; stage: string }>>({});
  if (!list.length) return null;
  const pickOf = (c: OrderDetail["mailCandidates"][number]) => picks[c.id] ?? {
    cid: c.guessConditionId ? String(c.guessConditionId) : "",
    on: (c.receivedAt ? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(new Date(c.receivedAt)) : today()),
    stage: "review"
  };
  const set = (id: number, base: { cid: string; on: string; stage: string }, patch: Partial<{ cid: string; on: string; stage: string }>) =>
    setPicks((p) => ({ ...p, [id]: { ...base, ...patch } }));
  return (
    <div className="panel" style={{ borderColor: "var(--warn, #c80)" }}>
      <div className="panel-hd"><h2>メールで届いた提出の候補</h2>
        <span className="faint" style={{ fontSize: 12 }}>発注番号の入ったメール（社外から・添付かリンクあり）。確かめて提出として記録するか、見送ってください。受領にはなりません</span></div>
      {list.map((c) => {
        const p = pickOf(c);
        return (
          <div key={c.id} className="panel-bd stack" style={{ gap: 6, borderTop: "1px solid var(--line)" }}>
            <div className="row" style={{ gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
              <b style={{ fontSize: 13 }}>{c.subject || "（件名なし）"}</b>
              <span className="faint" style={{ fontSize: 12 }}>{c.fromName ? `${c.fromName} <${c.fromEmail}>` : c.fromEmail}・{c.receivedAt ? new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo", dateStyle: "short", timeStyle: "short" }).format(new Date(c.receivedAt)) : ""}</span>
            </div>
            {c.excerpt && <div className="faint" style={{ fontSize: 12, whiteSpace: "pre-wrap", maxHeight: 60, overflow: "hidden" }}>{c.excerpt}</div>}
            <div className="row" style={{ gap: 6, flexWrap: "wrap", fontSize: 12 }}>
              {c.attachments.map((a, i) => <span key={i} className="tag ghost">📎 {a.filename}</span>)}
              {c.links.map((u) => <a key={u} href={u} target="_blank" rel="noreferrer noopener" className="tag ghost" style={{ maxWidth: 360, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>🔗 {u}</a>)}
            </div>
            <div className="row" style={{ alignItems: "end", gap: 8, flexWrap: "wrap" }}>
              <label className="stack">品目<select value={p.cid} onChange={(e) => set(c.id, p, { cid: e.target.value })}>
                <option value="">（選ぶ）</option>
                {order.lines.map((l, i) => <option key={l.conditionId} value={l.conditionId}>No.{i + 1} {l.name}</option>)}</select></label>
              <label className="stack">提出日<input type="date" value={p.on} onChange={(e) => set(c.id, p, { on: e.target.value })} /></label>
              <label className="stack">提出の内容<select value={p.stage} onChange={(e) => set(c.id, p, { stage: e.target.value })}>
                <option value="review">検討用（ラフ・初校など）</option><option value="final_candidate">校了の候補</option></select></label>
              <button className="btn btn-sm primary" disabled={busy || !p.cid || !p.on}
                      onClick={() => void onAccept(c.id, { conditionId: Number(p.cid), occurredOn: p.on, stage: p.stage })}>提出として記録</button>
              <button className="btn btn-sm" disabled={busy} onClick={() => {
                const reason = prompt("見送る理由（任意。提出ではない連絡など）");
                if (reason !== null) void onDismiss(c.id, reason || null);
              }}>見送る</button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function EventsTab({ order, locked, busy, onAdd, onVoid, onDeem, onAcceptCandidate, onDismissCandidate }: {
  order: OrderDetail; locked: boolean; busy: boolean;
  onAcceptCandidate: (cid: number, body: Record<string, unknown>) => Promise<void>;
  onDismissCandidate: (cid: number, reason: string | null) => Promise<void>;
  onAdd: (body: Record<string, unknown>) => Promise<void>; onVoid: (eventId: number, reason: string) => Promise<void>;
  onDeem: () => Promise<void>;
}) {
  const [type, setType] = useState("submission");
  const [history, setHistory] = useState<HistoryFilter>("all");
  const historyRows = historyEvents(order.events, history);
  const [on, setOn] = useState(today());
  const [cid, setCid] = useState("");
  const [note, setNote] = useState("");
  const lineName = (c: number | null) => {
    const i = order.lines.findIndex((l) => l.conditionId === c);
    return i >= 0 ? `No.${i + 1} ${order.lines[i].name}` : "";
  };
  return (
    <div className="stack">
      {!locked && <MailCandidates order={order} busy={busy} onAccept={onAcceptCandidate} onDismiss={onDismissCandidate} />}
      {!locked && (
        <div className="row" style={{ alignItems: "end" }}>
          <label className="stack">種類<select value={type} onChange={(e) => setType(e.target.value)}>
            {EVENT_TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</select></label>
          <label className="stack">日付<input type="date" value={on} onChange={(e) => setOn(e.target.value)} /></label>
          <label className="stack">品目<select value={cid} onChange={(e) => setCid(e.target.value)}>
            <option value="">（発注全体）</option>
            {order.lines.map((l, i) => <option key={l.conditionId} value={l.conditionId}>No.{i + 1} {l.name}</option>)}</select></label>
          <label className="stack" style={{ flex: 1 }}>内容<input value={note} onChange={(e) => setNote(e.target.value)} placeholder="初校の提出（検討用）など" /></label>
          <button className="btn btn-sm primary" disabled={busy || !on || (type === "final_notice" && !cid)} onClick={() => void onAdd({
            type, occurredOn: on, conditionId: cid ? Number(cid) : null, detail: note ? { note } : {} }).then(() => setNote(""))}>記録</button>
        </div>
      )}
      {!locked && (
        <div className="row faint" style={{ fontSize: 12 }}>
          <span>校了の通知は品目ごとの受領日です。記録すると、その品目の実績（納品）と支払期日を立てます。</span>
          <span style={{ flex: 1 }} />
          {order.state === "active" && <button className="btn btn-sm" disabled={busy} onClick={() => void onDeem()}
            title="校了予定日に提出があり、校了の通知が無い品目を、校了予定日で受領にする">みなし受領を確かめる</button>}
        </div>
      )}
      <div className="row"><span className="chips">{HISTORY_FILTERS.map((f) => <button key={f.key} className="chip" aria-pressed={history === f.key} onClick={() => setHistory(f.key)}>{f.label}</button>)}</span>
        <span className="faint">{historyRows.length} / {order.events.length} 件</span></div>
      <div className="tablewrap order-table-scroll"><table>
        <thead><tr><th>日付</th><th>種類</th><th>品目</th><th>内容</th><th>記録した人</th><th /></tr></thead>
        <tbody>
          {historyRows.map((e) => (
            <tr key={e.id} style={e.status === "void" ? { opacity: 0.45, textDecoration: "line-through" } : undefined}>
              <td>{e.occurredOn}</td>
              <td>{e.label}{e.status === "void" && <span className="tag" style={{ marginLeft: 4 }}>無効記録</span>}</td>
              <td>{lineName(e.conditionId)}</td>
              <td className="faint">{eventText(e, order)}</td>
              <td className="faint">{e.actor}</td>
              <td>{!locked && e.status === "active" && e.type !== "issue" && (
                <button className="btn btn-sm" disabled={busy} onClick={() => {
                  const reason = prompt("無効にする理由");
                  if (reason) void onVoid(e.id, reason);
                }}>無効</button>)}</td>
            </tr>
          ))}
          {!historyRows.length && <tr><td colSpan={6} className="faint">該当する経過はありません</td></tr>}
        </tbody>
      </table></div>
    </div>
  );
}

function eventText(e: OrderDetail["events"][number], order?: OrderDetail): string {
  const d = e.detail as Record<string, unknown>;
  if ((e.type === "final_notice" || e.type === "deemed_receipt") && d.receiptOn) {
    return `受領日 ${String(d.receiptOn)}・支払期日 ${String(d.payOn ?? "未定")}・${minorText(d.amount, lineCurrency(order, e.conditionId))}${d.note ? `（${String(d.note)}）` : ""}`;
  }
  if (e.type === "issue") return `${String(d.documentNo ?? "")}（第${String(d.revisionNo ?? "")}版）`;
  if (e.type === "extend") return `予定日 ${String(d.from ?? "")} → ${String(d.to ?? "")}`;
  if (e.type === "confirm") {
    // 事項の名前で出す（内部の名前 due・qty などを出さない）。品目の事項は明細の欄、発注全体は台帳の欄から。
    const key = String(d.key ?? "");
    const label = (e.conditionId === null ? ORDER_FIELDS.find((f) => f.key === key)?.label : LINE_FIELDS.find((f) => f.key === key)?.label) ?? key;
    return `${label} を確定${d.basis ? `（${String(d.basis)}）` : ""}`;
  }
  if (e.type === "submission") {
    const extra = [d.stage ? String(d.stage) : "", e.via === "mail" ? `メールから${d.from ? `（${String(d.from)}）` : ""}` : ""].filter(Boolean).join("・");
    return `${String(d.note ?? "")}${extra ? `（${extra}）` : ""}`;
  }
  // 台帳が自分で残す記録（名義の変更・旧文書の付け外し）は text に文を持つ。
  return String(d.note ?? d.text ?? "");
}

/**
 * 検収・支払（台帳の明細の条件だけ）。上に品目ごとの受領（校了の通知・みなし受領）と支払期日、
 * 下は取引管理の表（予定 → 実績 → 検収書 → 支払）を台帳の明細に絞って出す。
 */
function SettleTab({ order, links, onOpenDocument }: { order: OrderDetail; links: SettleLinks; onOpenDocument: (id: number) => void }) {
  const receipts = receiptsOf(order.events);
  const openOf = (cid: number) => order.fields.filter((f) => f.conditionId === cid && f.state === "open").length;
  // 同じ相手先のほかの台帳（発行済み）。選ぶと下の表にその台帳の回も並び、「まとめて作る」で 1 通の検収書にできる。
  const partyId = order.counterparty?.id ?? null;
  const [siblings, setSiblings] = useState<OrderSummary[]>([]);
  const [withIds, setWithIds] = useState<number[]>([]);
  // 並べた行がどの台帳のものか（条件 → 台帳の番号）。ほかの台帳を並べたときだけ印を出す。
  const [lineOrder, setLineOrder] = useState<Map<number, string>>(new Map());
  useEffect(() => {
    if (!withIds.length) { setLineOrder(new Map()); return; }
    let live = true;
    Promise.all(withIds.map((oid) => api.get<OrderDetail>(`/orders/${oid}`).catch(() => null))).then((list) => {
      if (!live) return;
      const m = new Map<number, string>();
      for (const l of order.lines) m.set(l.conditionId, order.orderNo);
      for (const o of list) for (const l of o?.lines ?? []) if (!m.has(l.conditionId)) m.set(l.conditionId, o!.orderNo);
      setLineOrder(m);
    });
    return () => { live = false; };
  }, [withIds.join(","), order.id]);
  useEffect(() => {
    setWithIds([]);
    if (!partyId) { setSiblings([]); return; }
    let live = true;
    api.get<OrderSummary[]>(`/orders?partyId=${partyId}`)
      .then((r) => { if (live) setSiblings(r.filter((o) => o.id !== order.id && o.state !== "drafting" && o.state !== "void" && o.revisions > 0)); })
      .catch(() => { if (live) setSiblings([]); });
    return () => { live = false; };
  }, [order.id, partyId]);
  return (
    <div className="stack">
      <div className="tablewrap order-table-scroll"><table className="mx-table">
        <thead><tr><th style={{ width: 36 }}>No.</th><th>品目</th><th>受領</th><th>受領日</th><th>支払期日</th><th className="num">金額</th></tr></thead>
        <tbody>
          {order.lines.map((l, i) => {
            const r = receipts.get(l.conditionId);
            const d = (r?.detail ?? {}) as Record<string, unknown>;
            const open = openOf(l.conditionId);
            return (
              <tr key={l.conditionId}>
                <td>{i + 1}</td>
                <td><b>{l.name}</b></td>
                <td>{r ? <span className="tag ok">{r.type === "deemed_receipt" ? "みなし受領" : "校了の通知"}</span>
                  : open ? <span className="tag warn">未定 {open} 件（受領にできません）</span>
                  : <span className="faint">まだ（経過で校了の通知を記録）</span>}</td>
                <td>{String(d.receiptOn ?? "") || <span className="faint">—</span>}</td>
                <td>{String(d.payOn ?? "") || <span className="faint">—</span>}</td>
                <td className="num">{d.amount !== undefined ? minorText(d.amount, l.currency) : ""}</td>
              </tr>
            );
          })}
        </tbody>
      </table></div>
      {order.state === "drafting"
        ? <p className="faint">発注書を発行すると、ここで受領 → 検収書 → 支払を進められます。</p>
        : <>
          {siblings.length > 0 && (
            <div className="note row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <span>同じ相手先（{order.counterparty?.name}）のほかの台帳も並べる：</span>
              {siblings.map((o) => (
                <label key={o.id} className="row" style={{ gap: 4 }}>
                  <input type="checkbox" checked={withIds.includes(o.id)}
                         onChange={(e) => setWithIds((v) => e.target.checked ? [...v, o.id] : v.filter((x) => x !== o.id))} />
                  <span className="code">{o.orderNo}</span> {o.title}
                </label>
              ))}
              <span className="faint">並べた回にも「まとめて作る」を付けると、台帳をまたいで 1 通の検収書（役務提供完了通知書）になります。見出しの発注番号には両方の番号が出ます</span>
            </div>
          )}
          <DealsWorkspace scope={{ orderId: order.id, ...(withIds.length ? { orderIds: withIds } : {}) }} onOpenCondition={links.onOpenCondition}
            rowTag={withIds.length ? (cid) => lineOrder.get(cid) ?? null : undefined}
            onOpenDocument={onOpenDocument} onIssueDocument={links.onIssueRound} onComposeDocument={links.onComposeDocument} />
        </>}
    </div>
  );
}

function RevisionsTab({ order, onOpenDocument, locked, busy, onVoid }: {
  order: OrderDetail; onOpenDocument: (id: number) => void; locked: boolean; busy: boolean;
  /** 版を無効にする（理由つき）。最新の生きている版だけ。無効にした後の発行は、残った直前の版との差分で出る（無ければ当初の発注）。 */
  onVoid: (documentId: number, documentNo: string, reason: string) => Promise<void>;
}) {
  const KIND: Record<string, string> = { initial: "第1版", supplement: "補充", change: "変更" };
  const STATUS: Record<string, string> = { issued: "発行済み", void: "無効", draft: "下書き", superseded: "訂正版に差し替え済み" };
  const [voiding, setVoiding] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  // 無効にできるのは、いちばん新しい生きている版だけ（途中の版を消すと、後の版の差分の元がずれる）。
  const latestLive = order.revisionList.filter((r) => r.status === "issued").reduce<number | null>(
    (m, r) => (m === null || r.revisionNo > m ? r.revisionNo : m), null);
  if (order.source) return (
    <p className="faint">発注書の作成ツール（GAS）で発行した発注です（第 {order.source.revision ?? 1} 版{order.source.state ? `・${order.source.state}` : ""}）。
      訂正・取消は作成ツールで行うと、取り込みで台帳に反映されます。
      {order.source.url && <> <a href={order.source.url} target="_blank" rel="noreferrer">発注書を開く</a></>}</p>);
  if (!order.revisionList.length) return <p className="faint">発行した版はまだありません。右の「発行する」で第1版（未定の事項があれば暫定版）を出します。</p>;
  return (
    <div className="tablewrap order-table-scroll"><table>
      <thead><tr><th>版</th><th>種別</th><th>書類番号</th><th>状態</th><th>発行</th><th></th></tr></thead>
      <tbody>
        {order.revisionList.map((r) => (
          <tr key={r.documentId}>
            <td>v{r.revisionNo}</td>
            <td>{KIND[r.revisionKind] ?? r.revisionKind}</td>
            <td><button className="linky code" onClick={() => onOpenDocument(r.documentId)}>{r.documentNo ?? `文書 ${r.documentId}`}</button></td>
            <td>{STATUS[r.status] ?? r.status}</td>
            <td className="faint">{r.issuedAt?.slice(0, 10) ?? ""}</td>
            <td>
              {!locked && r.status === "issued" && r.revisionNo === latestLive && voiding !== r.documentId && (
                <button className="btn btn-sm" disabled={busy} title="この版を無効にして、台帳を直して出し直す"
                  onClick={() => { setVoiding(r.documentId); setReason(""); }}>無効にして出し直す…</button>)}
              {voiding === r.documentId && (
                <span className="stack" style={{ gap: 4, minWidth: 280 }}>
                  <span className="faint" style={{ fontSize: 11.5 }}>
                    {r.revisionKind === "initial"
                      ? "第1版を無効にすると、次の発行は当初の発注（暫定版・発注書）として出ます。番号は次の版の番号です"
                      : "この版を無効にすると、次の発行は直前の版からの補充・変更として出ます"}。受注者に送っていれば、差し替える旨を伝えてください。
                  </span>
                  <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="無効にする理由（例：特約の記載漏れのため出し直す）" />
                  <span className="row" style={{ gap: 4 }}>
                    <button className="btn btn-sm danger" disabled={busy || !reason.trim()}
                      onClick={() => void onVoid(r.documentId, r.documentNo ?? `文書 ${r.documentId}`, reason.trim()).then(() => setVoiding(null))}>無効にする</button>
                    <button className="btn btn-sm" onClick={() => setVoiding(null)}>やめる</button>
                  </span>
                </span>)}
            </td>
          </tr>
        ))}
      </tbody>
    </table></div>
  );
}

const TASK_STATUS: Record<string, string> = { todo: "未着手", doing: "進行中", blocked: "待ち", done: "完了" };

/**
 * この台帳の作業：台帳から元の作業へ戻る（デイリータスク・案件・作品台帳）。未定の事項や期日の確認・連絡は、
 * 元のタスクで進める。何も繋がっていなければ出さない。
 */
function OriginStrip({ orderId, openCount, back }: { orderId: number; openCount: number; back: BackLinks }) {
  const [o, setO] = useState<{
    matters: Array<{ id: number; matterNo: string | null; title: string; status: string; openTasks: number }>;
    tasks: Array<{ id: number; title: string; status: string; dueOn: string | null }>;
    works: Array<{ id: number; title: string; code: string | null }>;
  } | null>(null);
  useEffect(() => {
    let live = true;
    api.get<NonNullable<typeof o>>(`/orders/${orderId}/origins`).then((r) => { if (live) setO(r); }).catch(() => { if (live) setO(null); });
    return () => { live = false; };
  }, [orderId]);
  if (!o || (!o.matters.length && !o.tasks.length && !o.works.length)) return null;
  return (
    <div className="panel">
      <div className="panel-bd row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <strong style={{ fontSize: 12.5 }}>この台帳の作業</strong>
        {openCount > 0 && <span className="faint">未定の事項 {openCount} 件の確認・連絡は、元の作業で進めます</span>}
        <span style={{ flex: 1 }} />
        {o.tasks.map((t) => (
          <button key={`t${t.id}`} className="btn btn-sm" disabled={!back.onOpenTask} onClick={() => back.onOpenTask?.(t.id)}
                  title="デイリータスクを開く">
            デイリータスク：{t.title}（{TASK_STATUS[t.status] ?? t.status}{t.dueOn ? `・期日 ${t.dueOn}` : ""}）
          </button>
        ))}
        {o.matters.map((m) => (
          <button key={`m${m.id}`} className="btn btn-sm" disabled={!back.onOpenMatter} onClick={() => back.onOpenMatter?.(m.id)}
                  title="案件を開く">
            案件：{m.matterNo ? `${m.matterNo} ` : ""}{m.title}{m.openTasks ? `（タスク ${m.openTasks}）` : ""}
          </button>
        ))}
        {o.works.map((w) => (
          <button key={`w${w.id}`} className="btn btn-sm" disabled={!back.onOpenWork} onClick={() => back.onOpenWork?.(w.id)}
                  title="作品台帳を開く">
            作品台帳：{w.title}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * 基本契約：この発注書をどの基本契約の下の個別契約にするか。相手先の基本契約から選ぶか、
 * まだ無ければ基本契約書を作りに行く（文書の画面。決定・締結したらここで選ぶ）。
 * 選ばなければ、条件明細の契約から決まる（どれにも無ければ単体の発注書）。
 */
function MasterAgreementRow({ order, disabled, onUpdate, onCompose }: {
  order: OrderDetail; disabled: boolean;
  onUpdate: (body: Record<string, unknown>) => Promise<void>;
  onCompose?: () => void;
}) {
  const partyId = order.counterparty?.id ?? null;
  const [list, setList] = useState<MasterOption[] | null>(null);
  useEffect(() => {
    setList(null);
    if (!partyId) return;
    let live = true;
    api.get<{ agreements: MasterOption[] }>(`/agreements?partyId=${partyId}`)
      .then((r) => { if (live) setList(r.agreements.filter((a) => a.kind === "master")); })
      .catch(() => { if (live) setList([]); });
    return () => { live = false; };
  }, [partyId]);
  const usable = (list ?? []).filter((a) => !a.terminatedOn || a.id === order.agreementId);
  const current = (list ?? []).find((a) => a.id === order.agreementId) ?? null;
  const label = (a: MasterOption) => [a.agreementNo, a.title, MASTER_STATUS[a.status] ?? a.status,
    a.executedOn ? `${a.executedOn} 締結` : null].filter(Boolean).join("　");
  return (
    <div className="stack" style={{ gap: 4 }}>
      <h3 style={{ margin: "8px 0 0", fontSize: 13 }}>基本契約</h3>
      {!partyId ? <p className="faint" style={{ margin: 0 }}>先に相手先（受注者）を選んで保存すると、相手先の基本契約から選べます。</p> : (
        <div className="row" style={{ alignItems: "center" }}>
          <select value={order.agreementId ?? ""} disabled={disabled || list === null}
                  onChange={(e) => void onUpdate({ agreementId: e.target.value ? Number(e.target.value) : null })}>
            <option value="">（選ばない：条件明細の契約から決める）</option>
            {order.agreementId && !current && <option value={order.agreementId}>#{order.agreementId}</option>}
            {usable.map((a) => <option key={a.id} value={a.id}>{label(a)}</option>)}
          </select>
          {list !== null && !list.length && <span className="faint" style={{ fontSize: 12 }}>{order.counterparty?.name} との基本契約はまだありません</span>}
          {onCompose && <button className="btn btn-sm" onClick={onCompose}
            title="業務委託基本契約書の下書きを作ります。決定・締結したら、ここで選んでこの発注書を基本契約の下の個別契約にします">＋ 基本契約書を作る</button>}
        </div>
      )}
      <p className="faint" style={{ margin: 0, fontSize: 12 }}>
        選んだ基本契約は発注書の「基本契約」の行に入り、発行するとこの発注書はその下の個別契約になります。
      </p>
    </div>
  );
}
interface MasterOption {
  id: number; agreementNo: string | null; title: string; kind: string; status: string;
  executedOn: string | null; terminatedOn: string | null;
}
const MASTER_STATUS: Record<string, string> = { executed: "締結済み", negotiating: "交渉中", draft: "下書き", terminated: "終了" };

/**
 * 旧文書（この台帳が引き継ぐ過去の文書）。新しい発注書と旧文書を、文書どうしで結ぶ（条件明細を介さない）。
 * 結ぶと、文書の画面の「過去文書との紐づけ」で相互に辿れ、検収書・役務提供完了通知書の「発注番号」で
 * 新しい番号・旧番号・併記 を選べる。発行済みの台帳でも付け替えられる。
 */
function LegacyDocumentEditor({ order, disabled, onSet }: {
  order: OrderDetail; disabled: boolean; onSet: (documentNo: string | null, issuedOn: string | null) => Promise<void>;
}) {
  const current = order.supersedes ?? null;
  const [no, setNo] = useState(current?.documentNo ?? "");
  const [on, setOn] = useState(current?.issuedOn ?? "");
  useEffect(() => { setNo(current?.documentNo ?? ""); setOn(current?.issuedOn ?? ""); }, [current?.documentNo, current?.issuedOn]);
  const search = useCallback(async (q: string): Promise<SearchOption[]> => {
    const r = await api.get<{ documents: Array<{ id: number; documentNo: string; title: string | null; label: string | null; issuedOn: string | null }> }>(
      `/orders/${order.id}/legacy-candidates?q=${encodeURIComponent(q)}`);
    return r.documents.map((d) => ({ value: `${d.documentNo}|${d.issuedOn ?? ""}`, label: `${d.documentNo} ${d.title ?? ""}`.trim(),
      hint: [d.label, d.issuedOn].filter(Boolean).join("／") }));
  }, [order.id]);
  const dirty = no.trim() !== (current?.documentNo ?? "") || on !== (current?.issuedOn ?? "");
  return (
    <div className="stack" style={{ gap: 4 }}>
      <h3 style={{ margin: "8px 0 0", fontSize: 13 }}>旧文書（引き継ぐ過去の文書）</h3>
      <p className="faint" style={{ margin: 0 }}>
        過去の発注書・契約書を、この台帳（新しい発注書）に結びます。検収書・役務提供完了通知書で、新しい番号・旧番号・併記 を選べるようになります。
      </p>
      <div className="row" style={{ gap: 8, alignItems: "end", flexWrap: "wrap" }}>
        {!disabled && (
          <label className="stack" style={{ flex: "1 1 280px", maxWidth: 420 }}>相手先の文書から探す
            <SearchSelect value="" search={search} placeholder="番号・件名で探す"
                          onChange={(v) => { if (!v) return; const [n, d] = v.split("|"); setNo(n); setOn(d ?? ""); }} />
          </label>
        )}
        <label className="stack" style={{ minWidth: 200 }}>旧文書の番号
          <input value={no} disabled={disabled} placeholder="ARC-PO-2026-0092" onChange={(e) => setNo(e.target.value)} />
        </label>
        <label className="stack">その文書の日付
          <input type="date" value={on} disabled={disabled} onChange={(e) => setOn(e.target.value)} />
        </label>
        {!disabled && dirty && <button className="btn btn-sm primary" onClick={() => void onSet(no.trim() || null, on || null)}>保存</button>}
        {!disabled && current && !dirty && <button className="btn btn-sm" onClick={() => void onSet(null, null)}>外す</button>}
        {current && !dirty && <span className="faint">{current.documentId === null ? "番号だけの引用（システムに無い文書）" : "システムの文書と結んでいます"}</span>}
      </div>
    </div>
  );
}
