import { useEffect, useMemo, useState } from "react";
import { api, ApiError } from "./api.js";
import type { BoardTab, BoardTask, WorkBoard } from "../server/works/board.js";
import type { DocumentSummary } from "../server/documents/repository.js";
import { openWorkPubLedger } from "./route.js";
import { WORK_PANE_LABEL } from "./WorkDetailNav.js";

/**
 * 作品台帳の上の帯と「この作品の作業」（発注台帳の上の帯・「この台帳の作業」にならう）。
 * どのタブを開いていても出す。作業は押すとそのタブ・文書へ。中身は server/works/board.ts。
 */
const TONE: Record<BoardTask["tone"], { label: string; cls: string }> = {
  alert: { label: "急ぎ", cls: "out" },
  warn: { label: "確かめる", cls: "warn" },
  todo: { label: "やる", cls: "accent" },
  wait: { label: "待ち", cls: "ghost" }
};
/** 最初に見せる作業の数。多いときは「ほか n 件」で開く。 */
const FIRST = 6;

export function WorkBoardStrip({ workId, code, title, kindLabel, status, conditionCount, tick, navigation, onOpenTab, onOpenDocument }: {
  workId: number; code: string; title: string; kindLabel: string;
  status: React.ReactNode; conditionCount: number;
  /** 作品や条件を直したら増やす（作業を取り直す）。 */
  tick?: number;
  /** 作品の帯の直下、作業一覧より前に業務別の入口を置く。 */
  navigation?: React.ReactNode;
  onOpenTab: (tab: BoardTab) => void;
  onOpenDocument?: (id: number) => void;
}) {
  const [board, setBoard] = useState<WorkBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    let live = true;
    setError(null); setAll(false); setBoard(null);
    api.get<WorkBoard>(`/works/${workId}/board`)
      .then((b) => { if (live) setBoard(b); })
      .catch((e) => { if (live) { setBoard(null); setError(e instanceof ApiError ? e.message : String(e)); } });
    return () => { live = false; };
  }, [workId, tick]);

  const tasks = board?.tasks ?? [];
  const shown = all ? tasks : tasks.slice(0, FIRST);
  const names = (rows: Array<{ name: string }>) =>
    rows.length ? rows.slice(0, 3).map((r) => r.name).join("・") + (rows.length > 3 ? ` ほか ${rows.length - 3}` : "") : "—";
  const open = (t: BoardTask) => {
    if (t.open.payee) openWorkPubLedger(workId, { conditionId: t.open.payee.conditionId, payeePartyId: t.open.payee.partyId });
    else if (t.open.documentId && onOpenDocument) onOpenDocument(t.open.documentId);
    else if (t.open.tab) onOpenTab(t.open.tab);
  };

  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="panel">
        <div className="panel-bd row" style={{ gap: 10, flexWrap: "wrap", alignItems: "center", padding: "10px 14px" }}>
          <span className="code" style={{ fontWeight: 700 }}>{code}</span>
          <strong style={{ fontSize: 15 }}>{title}</strong>
          <span className="tag accent">{kindLabel}</span>
          {status}
          <span className="faint">作者 <b style={{ color: "var(--ink)" }}>{board ? names(board.authors) : "…"}</b></span>
          <span className="faint">許諾先・販路 <b style={{ color: "var(--ink)" }}>{board ? names(board.licensees) : "…"}</b></span>
          <span className="faint">条件 {conditionCount} 本</span>
        </div>
      </div>
      {navigation}
      <div className="panel">
        <div className="panel-hd">
          <h2>この作品の作業</h2>
          <span className="faint">
            {error ? "取得できませんでした" : !board ? "読み込み中…" : tasks.length ? `${tasks.length} 件。押すとその場所を開きます` : "いまやることはありません"}
          </span>
        </div>
        {error && <div className="panel-bd"><div className="alert">{error}</div></div>}
        {tasks.length > 0 && (
          <div className="panel-bd" style={{ padding: 0 }}>
            <ul className="board-tasks" style={{ listStyle: "none", margin: 0, padding: 0 }}>
              {shown.map((t) => (
                <li key={t.key} style={{ borderTop: "1px solid var(--line)" }}>
                  <button className="board-task" onClick={() => open(t)}
                          style={{ display: "flex", gap: 10, alignItems: "baseline", width: "100%", textAlign: "left",
                                   background: "transparent", border: 0, padding: "8px 14px", cursor: "pointer", color: "inherit" }}>
                    <span className={`tag ${TONE[t.tone].cls}`} style={{ minWidth: 56, textAlign: "center" }}>{TONE[t.tone].label}</span>
                    <span style={{ flex: 1 }}>
                      {t.label}
                      {t.detail && <span className="faint" style={{ marginLeft: 8 }}>{t.detail}</span>}
                    </span>
                    <span className="faint board-go" style={{ whiteSpace: "nowrap" }}>{t.open.documentId ? "文書を開く →" : `${TAB_LABEL[t.open.tab ?? "conditions"]}へ →`}</span>
                  </button>
                </li>
              ))}
            </ul>
            {tasks.length > FIRST && (
              <div style={{ borderTop: "1px solid var(--line)", padding: "6px 14px" }}>
                <button className="btn btn-sm" onClick={() => setAll(!all)}>
                  {all ? "たたむ" : `ほか ${tasks.length - FIRST} 件を見る`}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export const TAB_LABEL: Record<BoardTab, string> = WORK_PANE_LABEL;

// ---------------------------------------------------------------- 書類

const SENT_VIA_LABEL: Record<string, string> = {
  gmail: "メール", cloudsign: "CloudSign", post: "郵送", hand: "手渡し", email_other: "別のメール",
  cloudsign_ui: "CloudSign", past: "過去分", other: "その他"
};
const PHASE: Record<string, { label: string; cls: string }> = {
  draft: { label: "下書き", cls: "warn" }, decided: { label: "決定済み・未送付", cls: "accent" },
  sent: { label: "送付済み", cls: "ok" }, superseded: { label: "訂正版あり", cls: "ghost" }, void: { label: "無効", cls: "ghost" }
};
type DocFilter = "open" | "all" | "draft" | "decided" | "sent";
const FILTERS: Array<[DocFilter, string]> = [["open", "要対応"], ["draft", "下書き"], ["decided", "未送付"], ["sent", "送付済み"], ["all", "すべて"]];

/** 種類のまとまり（並べる順）。 */
export function docGroupOf(templateKey: string | null): { order: number; label: string } {
  const k = templateKey ?? "";
  if (/terms|master|secondary_use|^pub_coauthor_license$|^pub_collected_license$/.test(k)) return { order: 0, label: "契約書・条件書" };
  if (/^sublicense_/.test(k)) return { order: 1, label: "通知書・承諾書" };
  if (/^royalty_statement/.test(k)) return { order: 2, label: "許諾料の計算書" };
  if (/purchase_order|inspection|acceptance/.test(k)) return { order: 3, label: "発注書・検収書" };
  return { order: 4, label: "そのほか" };
}

/** 要対応：下書き・決定済み未送付・送付済みで署名（受領）待ちの承諾書。 */
export function needsAction(d: Pick<DocumentSummary, "phase" | "templateKey" | "receivedAt">): boolean {
  return d.phase === "draft" || d.phase === "decided" || (d.phase === "sent" && d.templateKey === "sublicense_consent" && !d.receivedAt);
}

export function WorkDocuments({ workId, onOpenDocument }: { workId: number; onOpenDocument?: (id: number) => void }) {
  const [docs, setDocs] = useState<DocumentSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<DocFilter>("all");
  useEffect(() => {
    let live = true;
    setDocs(null); setError(null);
    api.get<{ documents: DocumentSummary[] }>(`/documents?workId=${workId}&limit=500`)
      .then((r) => { if (live) setDocs(r.documents); })
      .catch((e) => { if (live) setError(e instanceof ApiError ? e.message : String(e)); });
    return () => { live = false; };
  }, [workId]);
  const groups = useMemo(() => {
    const rows = (docs ?? []).filter((d) =>
      filter === "all" ? d.phase !== "superseded" && d.phase !== "void"
      : filter === "open" ? needsAction(d) : d.phase === filter);
    const map = new Map<string, { order: number; label: string; rows: DocumentSummary[] }>();
    for (const d of rows) {
      const g = docGroupOf(d.templateKey);
      if (!map.has(g.label)) map.set(g.label, { ...g, rows: [] });
      map.get(g.label)!.rows.push(d);
    }
    return [...map.values()].sort((a, b) => a.order - b.order);
  }, [docs, filter]);
  const count = (f: DocFilter) => (docs ?? []).filter((d) =>
    f === "all" ? d.phase !== "superseded" && d.phase !== "void" : f === "open" ? needsAction(d) : d.phase === f).length;
  const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "");

  return (
    <div className="panel">
      <div className="panel-hd">
        <h2>書類</h2>
        <span className="faint">この作品の条件を載せた文書（条件書・通知書・承諾書・計算書・発注書など）。押すと文書を開きます</span>
      </div>
      <div className="panel-bd stack" style={{ gap: 10 }}>
        <div className="chips" role="group" aria-label="書類の絞り込み">
          {FILTERS.map(([f, l]) => (
            <button key={f} className="chip" aria-pressed={filter === f} onClick={() => setFilter(f)}>{l} {docs ? count(f) : ""}</button>
          ))}
        </div>
        {error && <div className="alert">{error}</div>}
        {!docs && !error && <div className="faint">読み込み中…</div>}
        {docs && !groups.length && <div className="faint">該当する文書はありません</div>}
        {groups.map((g) => (
          <div key={g.label} className="stack" style={{ gap: 4 }}>
            <b style={{ fontSize: 12.5 }}>{g.label} <span className="faint">{g.rows.length}</span></b>
            <div className="tablewrap">
              <table>
                <thead><tr><th>番号</th><th>種類</th><th>相手先</th><th>条件</th><th>段階</th><th>決定</th><th>送付</th><th>受領・署名</th></tr></thead>
                <tbody>
                  {g.rows.map((d) => (
                    <tr key={d.id} className="clickable" style={{ cursor: "pointer" }} onClick={() => onOpenDocument?.(d.id)}>
                      <td className="code">{d.documentNo ?? `下書き #${d.id}`}</td>
                      <td>{d.templateLabel ?? "—"}</td>
                      <td>{d.counterparty ?? "—"}</td>
                      <td className="code faint">{d.conditions.map((c) => c.conditionNo ?? `#${c.id}`).slice(0, 3).join("・")}{d.conditions.length > 3 ? " …" : ""}</td>
                      <td><span className={`tag ${PHASE[d.phase]?.cls ?? ""}`}>{PHASE[d.phase]?.label ?? d.phase}</span></td>
                      <td>{day(d.issuedAt) || "—"}</td>
                      <td>{d.sentAt ? `${day(d.sentAt)}（${SENT_VIA_LABEL[d.sentVia ?? ""] ?? "メール"}）` : "—"}</td>
                      <td>{d.receivedAt ? day(d.receivedAt)
                        : d.phase === "sent" && d.templateKey === "sublicense_consent" ? <span className="tag warn">署名待ち</span> : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
