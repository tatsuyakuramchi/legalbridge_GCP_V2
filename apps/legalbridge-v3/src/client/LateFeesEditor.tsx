import { useState } from "react";
import { api, ApiError, money } from "./api.js";
import type { Row } from "./LineItems.js";
import { LATE_RATES, normalizeLateRow, type LateCandidate } from "../server/documents/late-interest.js";

/**
 * 検収書の遅延損害金の行。遅れた支払を選んで足す（額は元本・日付・年率から自動で計算し、手では打たない）。
 * 決定すると、行が遅延損害金の条件明細になり、実績と支払が立つ。消費税・源泉徴収はかけない。
 */
export function LateFeesEditor({ rows, seed, partyId, documentId, asOf, onChange }: {
  rows: Row[] | null; seed: Row[]; partyId: number | null; documentId: number | null;
  /** 未払いの支払を数える終わりの日（この検収書のお支払予定日）。 */
  asOf: string | null;
  onChange: (rows: Row[] | null) => void;
}) {
  const current = (rows ?? seed) as Row[];
  const edited = rows !== null;
  const [cands, setCands] = useState<LateCandidate[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const taken = new Set(current.map((r) => Number((r as Record<string, unknown>).payment_id)).filter((n) => n > 0));
  const total = current.reduce((s, r) => s + normalizeLateRow(r as Record<string, unknown>).amount, 0);

  async function load() {
    if (!partyId) return;
    setBusy(true); setError(null);
    try {
      const qs = new URLSearchParams({ partyId: String(partyId) });
      if (asOf && /^\d{4}-\d{2}-\d{2}/.test(asOf)) qs.set("asOf", asOf.slice(0, 10));
      if (documentId) qs.set("documentId", String(documentId));
      const res = await api.get<{ candidates: LateCandidate[] }>(`/late-interest/candidates?${qs}`);
      setCands(res.candidates);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally { setBusy(false); }
  }
  const set = (i: number, patch: Record<string, unknown>) =>
    onChange(current.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const add = (c: LateCandidate) => onChange([...current, {
    late_name: "遅延損害金", payment_id: c.paymentId, payment_no: c.paymentNo, principal: c.principal,
    due_on: c.dueOn, end_on: c.endOn, unpaid: c.unpaid, rate_pct: c.ratePct, remarks: ""
  }]);

  return (
    <div className="panel fsec">
      <div className="panel-hd">
        <h2>遅延損害金</h2>
        <span className={`src ${edited ? "manual" : "auto"}`}>{edited ? "手入力" : "自動"}</span>
        <span className="faint">{current.length} 行{total > 0 ? `・計 ${money(total)}` : ""}</span>
        <span className="row" style={{ marginLeft: "auto", gap: 6 }}>
          {edited && seed.length > 0 && (
            <button type="button" className="btn btn-sm" onClick={() => onChange(null)}>自動に戻す</button>
          )}
          <button type="button" className="btn btn-sm" disabled={!partyId || busy}
                  title={partyId ? "" : "相手先が決まると選べます"} onClick={() => void load()}>
            {busy ? "探しています…" : "遅れた支払から足す"}
          </button>
        </span>
      </div>
      <div className="panel-bd stack" style={{ gap: 10 }}>
        <div className="faint">
          支払期日に遅れた支払の遅延損害金を、この書面のお支払額に足します。元本（税込・源泉徴収税計算前）× 年率 × 遅れた日数 ÷ 365（円未満切り捨て）。
          遅れた日数は支払期日の翌日から支払日（未払いはこの書面のお支払予定日）まで。消費税・源泉徴収はかけません。
        </div>
        {error && <div className="note warn">{error}</div>}
        {cands && (
          <div className="note">
            {cands.length === 0 ? <span>遅れた支払はありません（{asOf ? `${asOf.slice(0, 10)} 時点` : "今日時点"}）。</span> : (
              <table className="tbl">
                <thead><tr><th>支払</th><th>元本</th><th>支払期日 → 支払日</th><th>日数</th><th>14.6% の額</th><th>条件</th><th /></tr></thead>
                <tbody>
                  {cands.map((c) => (
                    <tr key={c.paymentId}>
                      <td style={{ whiteSpace: "nowrap" }}>{c.paymentNo ?? `#${c.paymentId}`}</td>
                      <td className="num">{money(c.principal)}</td>
                      <td>{c.dueOn} → {c.endOn}{c.unpaid ? "（未払い・予定日まで）" : ""}</td>
                      <td className="num">{c.days}日</td>
                      <td className="num">{money(c.amount)}</td>
                      <td>
                        {c.conditions.join("、") || "—"}
                        {c.claimedIn.length > 0 && <div className="warn-text">載せた書面あり：{c.claimedIn.join("、")}</div>}
                      </td>
                      <td style={{ whiteSpace: "nowrap" }}>
                        <button type="button" className="btn btn-sm" style={{ whiteSpace: "nowrap" }} disabled={taken.has(c.paymentId)}
                                onClick={() => add(c)}>{taken.has(c.paymentId) ? "足した" : "足す"}</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {cands.length > 0 && <div className="faint" style={{ marginTop: 4 }}>年率の初期値：{cands[0]!.rateReason}</div>}
          </div>
        )}
        {current.length === 0 && <div className="faint">行がありません</div>}
        {current.map((raw, i) => {
          const r = normalizeLateRow(raw as Record<string, unknown>);
          return (
            <div key={i} className="line-grid" style={{ alignItems: "end" }}>
              <label className="field"><span>品目</span>
                <input value={String((raw as Record<string, unknown>).late_name ?? r.late_name)}
                       onChange={(e) => set(i, { late_name: e.target.value })} />
              </label>
              <label className="field"><span>年率</span>
                <select value={String(r.rate_pct)} onChange={(e) => set(i, { rate_pct: Number(e.target.value) })}>
                  {LATE_RATES.map((x) => <option key={x} value={String(x)}>
                    {x}%{x === LATE_RATES[0] ? "（取適法・フリーランス法）" : "（法定利率）"}</option>)}
                </select>
              </label>
              <label className="field"><span>{r.unpaid ? "支払予定日まで" : "支払日"}</span>
                <input type="date" value={r.end_on ?? ""} disabled={!r.unpaid}
                       title={r.unpaid ? "未払いの支払は、払う予定の日まで数える" : "実際に払った日（支払の記録から）"}
                       onChange={(e) => set(i, { end_on: e.target.value })} />
              </label>
              <div className="field"><span>額</span><b>{money(r.amount)}</b></div>
              <button type="button" className="btn btn-sm" onClick={() => onChange(current.filter((_, j) => j !== i))}>外す</button>
              <div className="faint" style={{ gridColumn: "1 / -1" }}>{r.basis}{r.condition_id ? "（決定済みの条件明細）" : ""}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
