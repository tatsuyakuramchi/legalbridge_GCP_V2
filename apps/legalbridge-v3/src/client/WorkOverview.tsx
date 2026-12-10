import { useEffect, useMemo, useState } from "react";
import { api, ApiError } from "./api.js";
import type { RightsFlow } from "../server/works/rights-flow.js";
import type { DocumentSummary } from "../server/documents/repository.js";
import type { TimelineItem, TimelineKind } from "../server/works/timeline.js";
import type { WorkBoard } from "../server/works/board.js";
import { docGroupOf } from "./WorkBoard.js";
import { WorkDeals } from "./WorkDeals.js";

/**
 * 作品台帳の「概要」と「経過」。
 *   概要：いま動いている取引と手順・権利とお金の流れの縮図・直近 12 か月のお金・支払・書類の状況・最近の経過。押すと詳しいタブへ。
 *   経過：この作品で起きたこと（条件・文書の決定と送付・署名・実績・支払・計算書）を新しい順に。
 */
type Tab = "rights" | "documents" | "paydocs" | "timeline" | "conditions" | "royaltyMap" | "work";
const yen = (n: number) => `¥${Math.round(n).toLocaleString("ja-JP")}`;
const message = (e: unknown) => (e instanceof ApiError ? e.message : String(e));
const CONSENT_ROUTES = new Set(["oem", "sublicense"]);

export interface OverviewPayment { direction: string; status: string; amount: number; dueOn: string | null; paidOn: string | null }

/** 書類の状況（まとまり × 段階）。表の行。 */
export interface DocStatusRow { label: string; order: number; draft: number; decided: number; awaiting: number; done: number }
export function docStatusRows(docs: Array<Pick<DocumentSummary, "templateKey" | "phase" | "receivedAt">>): DocStatusRow[] {
  const map = new Map<string, DocStatusRow>();
  for (const d of docs) {
    if (d.phase === "superseded" || d.phase === "void") continue;
    const g = docGroupOf(d.templateKey);
    const row = map.get(g.label) ?? { label: g.label, order: g.order, draft: 0, decided: 0, awaiting: 0, done: 0 };
    if (d.phase === "draft") row.draft++;
    else if (d.phase === "decided") row.decided++;
    else if (d.templateKey === "sublicense_consent" && !d.receivedAt) row.awaiting++;
    else row.done++;
    map.set(g.label, row);
  }
  return [...map.values()].sort((a, b) => a.order - b.order);
}

/** 直近 12 か月のお金（許諾先からの入金と、そこから作者へ出る許諾料）と、作者への支払。 */
export function moneySummary(flow: Pick<RightsFlow, "money">, payments: OverviewPayment[], today = new Date().toISOString().slice(0, 10)) {
  const received = flow.money.reduce((s, m) => s + m.received, 0);
  const royalty = flow.money.reduce((s, m) => s + Object.values(m.byAuthor).reduce((a, b) => a + b, 0), 0);
  const open = flow.money.reduce((s, m) => s + m.open, 0);
  const yearAgo = `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`;
  const outs = payments.filter((p) => p.direction === "out" && p.status !== "canceled");
  const unpaid = outs.filter((p) => p.status !== "paid");
  const overdue = unpaid.filter((p) => p.dueOn && p.dueOn < today);
  const paid = outs.filter((p) => p.status === "paid" && (p.paidOn ?? "") >= yearAgo);
  const sum = (rows: OverviewPayment[]) => rows.reduce((s, p) => s + p.amount, 0);
  return {
    received, royalty, remain: received - royalty, open,
    unpaid: { count: unpaid.length, amount: sum(unpaid) }, overdue: { count: overdue.length, amount: sum(overdue) },
    paid: { count: paid.length, amount: sum(paid) }
  };
}

export function WorkOverview({ workId, payments, onOpenTab, onOpenDocument, onOpenCondition }: {
  workId: number; payments: OverviewPayment[];
  onOpenTab: (tab: Tab) => void;
  onOpenDocument?: (id: number) => void;
  onOpenCondition?: (id: number) => void;
}) {
  const [flow, setFlow] = useState<RightsFlow | null>(null);
  const [docs, setDocs] = useState<DocumentSummary[] | null>(null);
  const [recent, setRecent] = useState<TimelineItem[] | null>(null);
  const [board, setBoard] = useState<WorkBoard | null>(null);
  const [boardError, setBoardError] = useState<string | null>(null);
  const [admin, setAdmin] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setFlow(null); setDocs(null); setRecent(null); setError(null); setBoard(null); setBoardError(null);
    api.get<WorkBoard>(`/works/${workId}/board`).then((b) => { if (live) setBoard(b); }).catch((e) => { if (live) setBoardError(message(e)); });
    api.get<RightsFlow>(`/works/${workId}/rights-flow`).then((f) => { if (live) setFlow(f); }).catch((e) => { if (live) setError(message(e)); });
    api.get<{ documents: DocumentSummary[] }>(`/documents?workId=${workId}&limit=500`).then((r) => { if (live) setDocs(r.documents); }).catch(() => { if (live) setDocs([]); });
    api.get<{ items: TimelineItem[] }>(`/works/${workId}/timeline?limit=6`).then((r) => { if (live) setRecent(r.items); }).catch(() => { if (live) setRecent([]); });
    // 当社に残る額は管理者だけ（権利とお金の流れのタブと同じ）。
    api.get<{ user?: { role: string } }>("/me").then((r) => { if (live) setAdmin(r.user?.role === "admin"); }).catch(() => undefined);
    return () => { live = false; };
  }, [workId]);

  const money = useMemo(() => (flow ? moneySummary(flow, payments) : null), [flow, payments]);
  const docRows = useMemo(() => docStatusRows(docs ?? []), [docs]);
  const routes = (flow?.routes ?? []).filter((r) => r.ins.length || r.outs.length);

  return (
    <div className="stack">
      {error && <div className="alert">{error}</div>}
      <WorkDeals deals={board?.deals ?? null} error={boardError} onOpenTab={onOpenTab} onOpenDocument={onOpenDocument} onOpenCondition={onOpenCondition} />
      <div className="overview-grid">
        {/* ---- 権利とお金の流れ（縮図） ---- */}
        <div className="panel">
          <div className="panel-hd">
            <h2>権利とお金の流れ</h2>
            <span className="faint">お金の入り口ごとに 作者 ← 許諾先・販路</span>
            <button className="btn btn-sm" style={{ marginLeft: "auto" }} onClick={() => onOpenTab("rights")}>詳しく見る</button>
          </div>
          <div className="panel-bd stack" style={{ gap: 0, padding: 0 }}>
            {!flow && !error && <div className="faint" style={{ padding: 14 }}>読み込み中…</div>}
            {flow && !routes.length && <div className="faint" style={{ padding: 14 }}>条件がまだありません</div>}
            {routes.map((r) => (
              <div key={r.key} className="overview-route">
                <div className="overview-route-hd"><b>{r.label}</b><span className="faint">{r.note}</span></div>
                <div className="overview-route-bd">
                  <div>
                    {r.ins.map((id) => {
                      const c = flow!.ins.find((x) => x.id === id)!;
                      return (
                        <div key={id} className="row" style={{ gap: 6 }}>
                          <span className="tag in">IN</span>
                          <button className="linklike" onClick={() => onOpenCondition?.(c.id)}>{c.partyName}</button>
                          <span className="faint">{c.pricingModel === "unit_rate" && c.unitAmount !== null ? `単価 ${yen(c.unitAmount)}` : c.ratePct !== null ? `${c.ratePct}%` : "—"}</span>
                          {CONSENT_ROUTES.has(r.key) && (
                            <span className={`tag ${c.consent === "covered" ? "ghost" : "warn"}`}>事前承諾 {c.consent === "covered" ? "不要（通知）" : "要"}</span>
                          )}
                        </div>
                      );
                    })}
                    {!r.ins.length && <span className="faint">作者の条件がありません</span>}
                  </div>
                  <span className="faint" aria-hidden="true">←</span>
                  <div>
                    {r.outs.map((id) => {
                      const o = flow!.outs.find((x) => x.id === id)!;
                      return (
                        <div key={id} className="row" style={{ gap: 6 }}>
                          <span className="tag out">OUT</span>
                          <button className="linklike" onClick={() => onOpenCondition?.(o.id)}>{o.partyName}</button>
                          {(o.regions.length > 0 || o.languages.length > 0) && <span className="faint">{[...o.regions, ...o.languages].slice(0, 3).join("・")}</span>}
                        </div>
                      );
                    })}
                    {!r.outs.length && <span className="faint">{r.needsOut ? "許諾先・販路がまだありません" : "当社の販売・刊行"}</span>}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="stack">
          {/* ---- お金 ---- */}
          <div className="panel">
            <div className="panel-hd">
              <h2>お金（直近 12 か月）</h2>
              <button className="btn btn-sm" style={{ marginLeft: "auto" }} onClick={() => onOpenTab("paydocs")}>支払文書へ</button>
            </div>
            <div className="panel-bd">
              {!money ? <span className="faint">読み込み中…</span> : (
                <div className="overview-tiles">
                  <Tile label="許諾先からの入金" value={yen(money.received)} />
                  <Tile label="作者への許諾料" value={yen(money.royalty)} hint="報告を起こした分" />
                  {admin && <Tile label="当社に残る" value={yen(money.remain)} hint="管理者だけに表示" />}
                  <Tile label="計算書が済んでいない入金" value={`${money.open} 件`} tone={money.open ? "warn" : undefined} />
                  <Tile label="作者への未払" value={`${money.unpaid.count} 件`} hint={money.unpaid.count ? yen(money.unpaid.amount) : undefined} />
                  <Tile label="期日を過ぎた未払" value={`${money.overdue.count} 件`} hint={money.overdue.count ? yen(money.overdue.amount) : undefined} tone={money.overdue.count ? "out" : undefined} />
                  <Tile label="支払済み" value={yen(money.paid.amount)} hint={`${money.paid.count} 件`} />
                </div>
              )}
            </div>
          </div>

          {/* ---- 書類の状況 ---- */}
          <div className="panel">
            <div className="panel-hd">
              <h2>書類の状況</h2>
              <button className="btn btn-sm" style={{ marginLeft: "auto" }} onClick={() => onOpenTab("documents")}>書類へ</button>
            </div>
            <div className="panel-bd" style={{ padding: docRows.length ? 0 : undefined }}>
              {!docs ? <span className="faint">読み込み中…</span> : !docRows.length ? <span className="faint">文書はまだありません</span> : (
                <table>
                  <thead><tr><th>種類</th><th className="num">下書き</th><th className="num">未送付</th><th className="num">署名待ち</th><th className="num">済み</th></tr></thead>
                  <tbody>
                    {docRows.map((r) => (
                      <tr key={r.label} style={{ cursor: "pointer" }} onClick={() => onOpenTab("documents")}>
                        <td>{r.label}</td>
                        <td className="num">{r.draft ? <span className="tag warn">{r.draft}</span> : "—"}</td>
                        <td className="num">{r.decided ? <span className="tag accent">{r.decided}</span> : "—"}</td>
                        <td className="num">{r.awaiting ? <span className="tag warn">{r.awaiting}</span> : "—"}</td>
                        <td className="num">{r.done || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* ---- 最近の経過 ---- */}
      <div className="panel">
        <div className="panel-hd">
          <h2>最近の経過</h2>
          <button className="btn btn-sm" style={{ marginLeft: "auto" }} onClick={() => onOpenTab("timeline")}>経過をすべて見る</button>
        </div>
        <div className="panel-bd" style={{ padding: recent?.length ? 0 : undefined }}>
          {!recent ? <span className="faint">読み込み中…</span> : !recent.length ? <span className="faint">記録はまだありません</span> : (
            <div className="tablewrap"><TimelineRows items={recent} onOpenDocument={onOpenDocument} onOpenCondition={onOpenCondition} /></div>
          )}
        </div>
      </div>
    </div>
  );
}

function Tile({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "warn" | "out" }) {
  return (
    <div className="overview-tile" style={tone ? { background: `var(--${tone}-soft)` } : undefined}>
      <div className="faint" style={{ fontSize: 11.5 }}>{label}</div>
      <div className="num" style={{ fontSize: 17, fontWeight: 700, color: tone ? `var(--${tone})` : undefined }}>{value}</div>
      {hint && <div className="faint" style={{ fontSize: 11 }}>{hint}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- 経過

const KIND_LABEL: Record<TimelineKind, { label: string; cls: string }> = {
  work: { label: "作品", cls: "ghost" }, condition: { label: "条件", cls: "in" }, document: { label: "文書", cls: "accent" },
  payment: { label: "支払", cls: "out" }, statement: { label: "計算書", cls: "warn" }
};
const KIND_FILTERS: Array<[TimelineKind | "", string]> = [["", "すべて"], ["condition", "条件"], ["document", "文書"], ["payment", "支払"], ["statement", "計算書"], ["work", "作品"]];

/** 日本時間の日付と時刻。 */
export function jstParts(iso: string): { day: string; time: string } {
  const f = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
  const p = Object.fromEntries(f.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

function TimelineRows({ items, onOpenDocument, onOpenCondition }: {
  items: TimelineItem[]; onOpenDocument?: (id: number) => void; onOpenCondition?: (id: number) => void;
}) {
  let lastDay = "";
  const open = (t: TimelineItem) => {
    if (!t.refId) return;
    if (t.kind === "document" || t.kind === "statement") onOpenDocument?.(t.refId);
    else if (t.kind === "condition") onOpenCondition?.(t.refId);
  };
  return (
    <table className="timeline">
      <tbody>
        {items.map((t) => {
          const { day, time } = jstParts(t.at);
          const showDay = day !== lastDay; lastDay = day;
          const clickable = Boolean(t.refId) && (t.kind === "document" || t.kind === "statement" || t.kind === "condition");
          return (
            <tr key={t.id}>
              <td className="code faint" style={{ whiteSpace: "nowrap", width: 1 }}>{showDay ? day : ""}</td>
              <td className="code faint" style={{ whiteSpace: "nowrap", width: 1 }}>{time}</td>
              <td style={{ width: 1 }}><span className={`tag ${KIND_LABEL[t.kind].cls}`}>{KIND_LABEL[t.kind].label}</span></td>
              <td>
                {clickable
                  ? <button className="linklike" onClick={() => open(t)}><span className="code">{t.refNo ?? (t.kind === "document" ? `下書き #${t.refId}` : `#${t.refId}`)}</span>{t.refName ? ` ${t.refName}` : ""}</button>
                  : <span>{t.refNo ? <span className="code">{t.refNo} </span> : null}{t.refName ?? ""}</span>}
                <span style={{ marginLeft: 8 }}>{t.label}</span>
                {t.note && <span className="faint" style={{ marginLeft: 8 }}>（{t.note}）</span>}
              </td>
              <td className="faint tl-actor" style={{ whiteSpace: "nowrap", width: 1 }}>{t.actor}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function WorkTimeline({ workId, onOpenDocument, onOpenCondition }: {
  workId: number; onOpenDocument?: (id: number) => void; onOpenCondition?: (id: number) => void;
}) {
  const [kind, setKind] = useState<TimelineKind | "">("");
  const [items, setItems] = useState<TimelineItem[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = async (before: number | null) => {
    setBusy(true); setError(null);
    try {
      const r = await api.get<{ items: TimelineItem[]; more: boolean; nextBefore: number | null }>(
        `/works/${workId}/timeline?limit=100${kind ? `&kind=${kind}` : ""}${before ? `&before=${before}` : ""}`);
      setItems((cur) => (before && cur ? [...cur, ...r.items] : r.items));
      setNext(r.nextBefore); setMore(r.more);
    } catch (e) { setError(message(e)); } finally { setBusy(false); }
  };
  useEffect(() => { setItems(null); void load(null); }, [workId, kind]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="panel">
      <div className="panel-hd">
        <h2>経過</h2>
        <span className="faint">この作品・条件・文書・支払・計算書で起きたこと（新しい順。監査記録から）</span>
      </div>
      <div className="panel-bd stack" style={{ gap: 10 }}>
        <div className="chips" role="group" aria-label="経過の絞り込み">
          {KIND_FILTERS.map(([k, l]) => (
            <button key={l} className="chip" aria-pressed={kind === k} onClick={() => setKind(k)}>{l}</button>
          ))}
        </div>
        {error && <div className="alert">{error}</div>}
        {!items && !error && <div className="faint">読み込み中…</div>}
        {items && !items.length && <div className="faint">記録はまだありません</div>}
        {items && items.length > 0 && (
          <div className="tablewrap"><TimelineRows items={items} onOpenDocument={onOpenDocument} onOpenCondition={onOpenCondition} /></div>
        )}
        {more && next && (
          <div><button className="btn btn-sm" disabled={busy} onClick={() => void load(next)}>{busy ? "読み込み中…" : "もっと前を見る"}</button></div>
        )}
      </div>
    </div>
  );
}
