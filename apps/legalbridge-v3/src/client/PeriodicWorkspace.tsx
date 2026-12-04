import { useCallback, useEffect, useMemo, useState } from "react";
import { api, ApiError, money } from "./api.js";
import { useReadOnly } from "./read-only.js";
import { SearchSelect, searchParties } from "./SearchSelect.js";
import { ClosingRun } from "./ClosingRun.js";
import { renderItemName } from "../server/periodic/item-name.js";

/**
 * 定期払い（月次）。取引管理の中の画面（2026-12-04）。
 *
 *   ① 一覧：相手先 × 条件 × 月 のマス目。マスはその月の回の進み具合（予定 → 実績 → 文書 → 支払）。
 *   ② 月の締め：月を選ぶと、まだ文書の無い回が相手先ごとに並ぶ。紙の品目名（型から組んだもの）をその場で直し、
 *      「まとめて締める」（相手先ごとに 1 通）で 実績 → 検収書・通知書 → 支払 まで進める。
 *   条件ごとに「紙に出す品目名の型」と「行の並び」を持たせられる（次の月からも同じ名前・並びで出る）。
 *
 * 1 人に定期払いの条件が何本もあると、条件ごとに文書を作る流れでは、どの月のどの条件が済んだのかが見えにくかった。
 */

interface Cell {
  scheduleId: number; month: string; seq: number | null; label: string | null;
  plannedAmount: number | null; serviceFrom: string | null; serviceTo: string | null; dueOn: string | null;
  eventId: number | null; eventAmount: number | null; deliverable: string | null;
  documentId: number | null; documentNo: string | null; documentStatus: string | null;
  paymentId: number | null; paymentNo: string | null; paymentStatus: string | null; paidOn: string | null;
  skipped: boolean; itemName: string;
}
interface Line {
  conditionId: number; seriesId: number; conditionNo: string | null; name: string;
  contractForm: string | null; timeSettlement: boolean; currency: string;
  termStart: string | null; termEnd: string | null; flatAmount: number | null;
  templateKey: string; documentLabel: string; itemTemplate: string | null; sortOrder: number | null;
  order: { id: number; orderNo: string } | null; cells: Cell[];
}
interface Party { party: { id: number; name: string } | null; lines: Line[] }
interface Board { months: string[]; parties: Party[]; today: string }

type Stage = "skip" | "planned" | "event" | "document" | "paid" | "payment";
const stageOf = (c: Cell): Stage => c.skipped ? "skip"
  : c.paymentStatus === "paid" ? "paid" : c.paymentId ? "payment" : c.documentId ? "document" : c.eventId ? "event" : "planned";
const STAGE: Record<Stage, { label: string; style: React.CSSProperties }> = {
  planned: { label: "予定", style: { color: "var(--faint)" } },
  event: { label: "実績", style: { background: "var(--accent-soft)", color: "var(--accent)" } },
  document: { label: "文書", style: { background: "var(--warn-soft, #fff4dc)", color: "var(--warn, #8a5a00)" } },
  payment: { label: "支払", style: { background: "var(--warn-soft, #fff4dc)", color: "var(--warn, #8a5a00)", fontWeight: 700 } },
  paid: { label: "済", style: { background: "var(--ok-soft)", color: "var(--ok)", fontWeight: 700 } },
  skip: { label: "無し", style: { color: "var(--faint)", textDecoration: "line-through" } }
};
const monthLabel = (m: string) => { const [y, mm] = m.split("-"); return `${Number(y)}/${Number(mm)}`; };
/** 締めるのに既定で選ぶ月：今日より前に終わった月のうち、文書の無い回が残っている最後の月。無ければ前の月。 */
function defaultMonth(board: Board): string {
  const thisMonth = board.today.slice(0, 7);
  const open = new Set<string>();
  for (const p of board.parties) for (const l of p.lines) for (const c of l.cells) {
    if (!c.skipped && !c.documentId && c.month < thisMonth) open.add(c.month);
  }
  const list = [...open].sort();
  if (list.length) return list[list.length - 1]!;
  const [y, m] = thisMonth.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

export function PeriodicWorkspace({ onOpenDocument, onOpenCondition, onOpenOrder }: {
  onOpenDocument: (id: number) => void;
  onOpenCondition: (id: number) => void;
  onOpenOrder?: (id: number) => void;
}) {
  const readOnly = useReadOnly();
  const [partyId, setPartyId] = useState("");
  const [partyName, setPartyName] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [month, setMonth] = useState("");
  /** 締める回（回の id）と、その紙の品目名（直したもの）。 */
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [names, setNames] = useState<Record<number, string>>({});
  const [running, setRunning] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const p = new URLSearchParams();
      if (partyId) p.set("partyId", partyId);
      if (q.trim()) p.set("q", q.trim());
      const r = await api.get<Board>(`/periodic/board?${p}`);
      setBoard(r);
      setMonth((m) => m || defaultMonth(r));
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
  }, [partyId, q]);
  useEffect(() => { const t = setTimeout(() => void load(), 250); return () => clearTimeout(t); }, [load]);

  // 締める月の回（まだ文書が無く、今回は無し でないもの）。相手先ごと。
  const monthGroups = useMemo(() => (board?.parties ?? []).map((p) => ({
    party: p.party,
    rows: p.lines.flatMap((l) => l.cells.filter((c) => c.month === month && !c.skipped && !c.documentId).map((c) => ({ line: l, cell: c })))
  })).filter((g) => g.rows.length > 0), [board, month]);
  /** 締め日（役務提供期間の終わり。無ければ予定日）がまだ来ていない回。まとめて締めるでは外される。 */
  const notYet = (c: Cell) => Boolean(board && (c.serviceTo ?? c.dueOn ?? "") > board.today);
  // 月を変えたら、締め日の来た・時間精算でない回を既定で選び、品目名は型から組んだもので埋める。
  useEffect(() => {
    const ids = new Set<number>(); const n: Record<number, string> = {};
    for (const g of monthGroups) for (const { line, cell } of g.rows) {
      if (!line.timeSettlement && !notYet(cell)) ids.add(cell.scheduleId);
      n[cell.scheduleId] = cell.itemName;
    }
    setPicked(ids); setNames(n);
  }, [monthGroups]);

  // 表に出す月：契約期間の月を全部（多ければ横に流れる）。
  const months = board?.months ?? [];

  async function saveSetting(line: Line, itemTemplate: string, sortOrder: string) {
    setError(null);
    try {
      await api.put(`/periodic/settings/${line.conditionId}`, {
        itemTemplate: itemTemplate.trim() || null, sortOrder: sortOrder.trim() === "" ? null : Number(sortOrder) });
      setEditing(null);
      await load();
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
  }

  const selectedIds = [...picked];
  const pickedTotal = monthGroups.flatMap((g) => g.rows).filter((r) => picked.has(r.cell.scheduleId))
    .reduce((a, r) => a + (r.cell.eventAmount ?? r.cell.plannedAmount ?? 0), 0);

  return (
    <section className="stack">
      <div className="panel">
        <div className="panel-hd"><h2>定期払い（月次）</h2>
          <span className="faint">毎月決まった額を払う業務委託を、相手先 × 条件 × 月 で見る。月を選んで、相手先ごとに 1 通でまとめて締める</span></div>
        <div className="panel-bd stack" style={{ gap: 10 }}>
          {error && <div className="alert">{error}</div>}
          <div className="row" style={{ gap: 10, alignItems: "end", flexWrap: "wrap" }}>
            <label className="stack" style={{ flex: "1 1 240px", maxWidth: 340 }}>相手先
              <SearchSelect value={partyId} valueLabel={partyName} emptyLabel="（すべて）" search={searchParties} placeholder="取引先を探す"
                            onChange={(v, o) => { setPartyId(v); setPartyName(o?.label ?? null); }} />
            </label>
            <label className="stack" style={{ flex: "1 1 200px", maxWidth: 300 }}>条件名・番号で絞る
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="デザイン・CL-2026-…" />
            </label>
            <span style={{ flex: 1 }} />
            <span className="faint" style={{ fontSize: 12 }}>
              マス：{(Object.keys(STAGE) as Stage[]).map((k) => <span key={k} className="tag" style={{ ...STAGE[k].style, marginLeft: 4 }}>{STAGE[k].label}</span>)}
            </span>
          </div>
          {board === null && !error && <span className="faint">読み込んでいます…</span>}
          {board && !board.parties.length && <div className="note">定期払いの回を持つ業務委託の条件はありません。</div>}

          {board && board.parties.map((p) => (
            <div key={p.party?.id ?? p.lines[0]!.conditionId} className="stack" style={{ gap: 4 }}>
              <div className="row" style={{ gap: 8, alignItems: "baseline" }}>
                <b>{p.party?.name ?? "相手先 未設定"}</b>
                <span className="faint">条件 {p.lines.length} 本</span>
              </div>
              <div style={{ overflowX: "auto" }}>
                <table className="table" style={{ minWidth: 360 + months.length * 64 }}>
                  <thead><tr>
                    <th style={{ minWidth: 280 }}>条件（紙の品目名の型・並び）</th>
                    {months.map((m) => (
                      <th key={m} className="num" style={{ minWidth: 60, cursor: "pointer", ...(m === month ? { background: "var(--accent-soft)" } : {}) }}
                          title="この月を締める" onClick={() => setMonth(m)}>{monthLabel(m)}</th>
                    ))}
                  </tr></thead>
                  <tbody>
                    {p.lines.map((l) => {
                      const byMonth = new Map(l.cells.map((c) => [c.month, c]));
                      const left = l.cells.filter((c) => !c.skipped && c.paymentStatus !== "paid").length;
                      return (
                        <tr key={l.conditionId}>
                          <td>
                            <div className="row" style={{ gap: 6, flexWrap: "wrap", alignItems: "baseline" }}>
                              <button className="linky" style={{ fontWeight: 700 }} onClick={() => onOpenCondition(l.conditionId)}>{l.name}</button>
                              <span className="faint code" style={{ fontSize: 11 }}>{l.conditionNo}</span>
                            </div>
                            <div className="faint" style={{ fontSize: 12 }}>
                              {l.contractForm ?? "—"}・{l.documentLabel}{l.timeSettlement ? "・時間精算" : ""}
                              {l.flatAmount !== null && <>・月 {money(l.flatAmount, l.currency)}</>}
                              {l.termStart && <>・{l.termStart}〜{l.termEnd ?? ""}</>}
                              ・残 {left} 回
                              {l.order && onOpenOrder && <>・<button className="linky" onClick={() => onOpenOrder(l.order!.id)}>台帳 {l.order.orderNo}</button></>}
                            </div>
                            {editing === l.conditionId
                              ? <SettingEditor line={l} month={month} onSave={(t, s) => void saveSetting(l, t, s)} onCancel={() => setEditing(null)} />
                              : <div className="faint" style={{ fontSize: 12 }}>
                                  紙の品目名：{l.itemTemplate ? <span className="code">{l.itemTemplate}</span> : "条件の名前のまま"}
                                  {l.sortOrder !== null && <>・並び {l.sortOrder}</>}
                                  {!readOnly && <button className="linky" style={{ marginLeft: 6 }} onClick={() => setEditing(l.conditionId)}>直す</button>}
                                </div>}
                          </td>
                          {months.map((m) => {
                            const c = byMonth.get(m);
                            if (!c) return <td key={m} />;
                            const st = stageOf(c);
                            return (
                              <td key={m} className="num" style={m === month ? { background: "var(--accent-soft)" } : undefined}
                                  title={[c.itemName, c.documentNo, c.paymentNo].filter(Boolean).join(" ／ ")}>
                                {c.documentId
                                  ? <button className="tag linky" style={STAGE[st].style} onClick={() => onOpenDocument(c.documentId!)}>{STAGE[st].label}</button>
                                  : <span className="tag" style={STAGE[st].style}>{STAGE[st].label}</span>}
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      </div>

      {board && month && (
        <div className="panel">
          <div className="panel-hd"><h2>{monthLabel(month)} を締める</h2>
            <span className="faint">まだ文書の無い回。相手先ごとに 1 通（請負は検収書、準委任は役務提供完了通知書。混ざれば 2 通）</span>
            <span style={{ flex: 1 }} />
            <select value={month} onChange={(e) => setMonth(e.target.value)}>
              {months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
            </select>
          </div>
          <div className="panel-bd stack" style={{ gap: 10 }}>
            {!monthGroups.length && <span className="faint">この月に締める回はありません（文書まで済んでいるか、回がありません）。</span>}
            {monthGroups.map((g) => (
              <div key={g.party?.id ?? "none"} className="stack" style={{ gap: 4 }}>
                <b>{g.party?.name ?? "相手先 未設定"}</b>
                <table className="table">
                  <thead><tr><th style={{ width: 30 }} /><th>紙に出す品目名（この欄の名前が「品目・成果物」に出ます）</th><th>条件</th><th className="num">金額</th><th>進み具合</th></tr></thead>
                  <tbody>
                    {g.rows.map(({ line, cell }) => (
                      <tr key={cell.scheduleId}>
                        <td><input type="checkbox" checked={picked.has(cell.scheduleId)} disabled={readOnly}
                                   onChange={(e) => setPicked((x) => { const n = new Set(x); if (e.target.checked) n.add(cell.scheduleId); else n.delete(cell.scheduleId); return n; })} /></td>
                        <td>
                          <input value={names[cell.scheduleId] ?? ""} style={{ width: "100%" }} disabled={readOnly || Boolean(cell.eventId && cell.deliverable)}
                                 onChange={(e) => setNames((x) => ({ ...x, [cell.scheduleId]: e.target.value }))} />
                          {cell.eventId && cell.deliverable && <div className="faint" style={{ fontSize: 11 }}>実績に書いてある名前です（直すときは実績から）</div>}
                          {line.timeSettlement && <div className="faint" style={{ fontSize: 11 }}>時間精算：実績時間が要るので、取引管理の「報告書（Excel）から集計」か「実績を入れる」で先に実績を立ててください</div>}
                        </td>
                        <td className="faint" style={{ fontSize: 12 }}>{line.conditionNo}<br />{line.documentLabel}</td>
                        <td className="num">{money(cell.eventAmount ?? cell.plannedAmount ?? 0, line.currency)}</td>
                        <td><span className="tag" style={STAGE[stageOf(cell)].style}>{STAGE[stageOf(cell)].label}</span>
                          {notYet(cell) && <div className="faint" style={{ fontSize: 11 }}>締め日（{cell.serviceTo ?? cell.dueOn}）前</div>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
            {monthGroups.length > 0 && !running && (
              <div className="row" style={{ gap: 10, alignItems: "center" }}>
                <span>選んだ {selectedIds.length} 回・合計 <b>{money(pickedTotal, "JPY")}</b></span>
                <span style={{ flex: 1 }} />
                <button className="btn primary" disabled={readOnly || !selectedIds.length} onClick={() => setRunning(true)}>
                  まとめて締める（実績 → 文書 → 支払）
                </button>
              </div>
            )}
            {running && (
              <ClosingRun scheduleIds={selectedIds} defaultBundle="party"
                          names={Object.fromEntries(selectedIds.map((id) => [id, names[id] ?? ""]))}
                          onOpenDocument={onOpenDocument} onRan={() => void load()}
                          onDone={() => { setRunning(false); void load(); }} onCancel={() => setRunning(false)} />
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/** 紙に出す品目名の型と行の並び。型の見本はこの月の回で組んで見せる。 */
function SettingEditor({ line, month, onSave, onCancel }: {
  line: Line; month: string; onSave: (template: string, sortOrder: string) => void; onCancel: () => void;
}) {
  const [template, setTemplate] = useState(line.itemTemplate ?? "");
  const [sort, setSort] = useState(line.sortOrder === null ? "" : String(line.sortOrder));
  const sample = line.cells.find((c) => c.month === month) ?? line.cells[0];
  const preview = renderItemName(template, { name: line.name, from: sample?.serviceFrom, to: sample?.serviceTo, dueOn: sample?.dueOn });
  return (
    <div className="stack" style={{ gap: 4, marginTop: 4 }}>
      <div className="row" style={{ gap: 6, flexWrap: "wrap", alignItems: "center" }}>
        <input value={template} style={{ flex: "1 1 220px" }} placeholder="{品目名}（{年}年{月}月ご依頼分）"
               onChange={(e) => setTemplate(e.target.value)} />
        <input value={sort} style={{ width: 56 }} placeholder="並び" inputMode="numeric" onChange={(e) => setSort(e.target.value)} />
        <button className="btn btn-sm primary" onClick={() => onSave(template, sort)}>保存</button>
        <button className="btn btn-sm" onClick={onCancel}>やめる</button>
      </div>
      <div className="faint" style={{ fontSize: 11 }}>
        使える記号：{"{品目名}"}・{"{年}"}・{"{月}"}・{"{期間}"}。空なら条件の名前のまま。並びは小さいほど上（相手の請求書の順に合わせる）。
        見本（{sample ? monthLabel(sample.month) : "—"}）：<b>{preview}</b>
      </div>
    </div>
  );
}
