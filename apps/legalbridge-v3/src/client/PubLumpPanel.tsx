import { useEffect, useState } from "react";
import { api, ApiError } from "./api.js";
import {
  PUB_FEE_MODES, PUB_FEE_MODE_LABEL, RELEASE_LABEL, hasLump, hasRoyalty, lumpProblem, lumpRateText, lumpScheduleText, lumpTotal, yenText,
  type LumpInstallment, type LumpPayRule, type PubFeeMode, type PubMediaKind
} from "../server/documents/pub-lump.js";

/**
 * 出版（紙・電子）の作者の条件の「一括払い」（infra/v3/244）。
 *
 * 払い方（ロイヤリティ／一括／一括＋ロイヤリティ（前払い・別建て））と、一括の回（金額・支払時期）を入れる。
 * 保存すると計算方式・定額・前払保証も合わせて書き換わり、出版等利用許諾条件書の一覧・備考・第４条・第５条に出る。
 */
interface State {
  available: boolean; conditionId: number; media: PubMediaKind | null; currency: string;
  pricingModel: string | null; ratePct: number | null; mode: PubFeeMode; installments: LumpInstallment[];
}
interface Row { amount: string; payRule: LumpPayRule; payOn: string }

const toRows = (list: LumpInstallment[]): Row[] =>
  list.map((i) => ({ amount: String(i.amount), payRule: i.payRule, payOn: i.payOn ?? "" }));
const toInstallments = (rows: Row[]): LumpInstallment[] =>
  rows.map((r, i) => ({ seq: i + 1, amount: Number(r.amount.replace(/[,，\s円]/g, "")) || 0, payRule: r.payRule,
                        payOn: r.payRule === "on_date" ? (r.payOn || null) : null }));

export function PubLumpPanel({ conditionId, editable, onSaved }: { conditionId: number; editable: boolean; onSaved?: () => void }) {
  const [state, setState] = useState<State | null>(null);
  const [mode, setMode] = useState<PubFeeMode>("royalty");
  const [rows, setRows] = useState<Row[]>([]);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => api.get<State>(`/conditions/${conditionId}/pub-lump`)
    .then((s) => { setState(s); setMode(s.mode); setRows(toRows(s.installments)); })
    .catch((e: ApiError) => setError(e.message));
  useEffect(() => { setEditing(false); setError(null); void load(); }, [conditionId]);

  if (!state || !state.media) return null;
  const media = state.media;
  const release = RELEASE_LABEL[media];
  const rateText = state.ratePct == null ? "料率なし" : `${Number(state.ratePct.toFixed(4))}%`;
  const installments = toInstallments(rows);
  const problem = lumpProblem(mode, installments, state.ratePct != null);
  const set = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  async function save() {
    setBusy(true); setError(null);
    try {
      const next = await api.put<State>(`/conditions/${conditionId}/pub-lump`, {
        mode, installments: hasLump(mode) ? installments.map(({ amount, payRule, payOn }) => ({ amount, payRule, payOn })) : []
      });
      setState(next); setMode(next.mode); setRows(toRows(next.installments)); setEditing(false);
      onSaved?.();
    } catch (e) { setError((e as ApiError).message); } finally { setBusy(false); }
  }

  const saved = state.mode;
  const savedTotal = lumpTotal(state.installments);
  return (
    <div className="panel">
      <div className="panel-hd">
        <h2>一括払い</h2>
        <span className="faint">{media === "print" ? "紙" : "電子"}の許諾料の払い方。出版等利用許諾条件書の一覧・備考・第４条・第５条に出ます</span>
        {editable && state.available && !editing && (
          <button className="btn btn-sm" style={{ marginLeft: "auto" }} onClick={() => setEditing(true)}>直す</button>
        )}
      </div>
      <div className="panel-bd stack" style={{ gap: 8 }}>
        {error && <div className="alert">{error}</div>}
        {!state.available && <span className="faint">一括払いの表がまだありません（infra/v3/244 を当てると使えます）</span>}

        {state.available && !editing && (
          <div className="stack" style={{ gap: 4 }}>
            <div><b>{PUB_FEE_MODE_LABEL[saved]}</b>
              {hasLump(saved) && <span style={{ marginLeft: 8 }}>一覧の欄：{lumpRateText(saved, rateText, yenText(savedTotal, state.currency))}</span>}
            </div>
            {hasLump(saved) && <div className="faint">備考：{lumpScheduleText(media, state.installments, state.currency)}</div>}
          </div>
        )}

        {state.available && editing && (
          <div className="stack" style={{ gap: 8 }}>
            <div className="row" style={{ flexWrap: "wrap", gap: 12 }}>
              {PUB_FEE_MODES.map((m) => (
                <label key={m} className="row" style={{ gap: 4 }}>
                  <input type="radio" name={`pub-fee-${conditionId}`} checked={mode === m}
                         onChange={() => { setMode(m); if (hasLump(m) && !rows.length) setRows([{ amount: "", payRule: "after_release", payOn: "" }]); }} />
                  {PUB_FEE_MODE_LABEL[m]}
                </label>
              ))}
            </div>
            {hasRoyalty(mode) && <span className="faint">ロイヤリティの料率：{rateText}（料率は条件の編集で直す）</span>}
            {mode === "lump" && <span className="faint">保存すると計算方式が「定額」（一括の合計）になります。料率による許諾料は発生しません</span>}
            {mode === "lump_advance" && <span className="faint">一括の合計を前払保証として持ちます。計算書でロイヤリティから差し引き、超えた分だけを払います</span>}

            {hasLump(mode) && (
              <div className="tablewrap"><table>
                <thead><tr><th>回</th><th className="num">金額（税抜・{state.currency === "JPY" ? "円" : state.currency}）</th><th>支払時期</th><th /></tr></thead>
                <tbody>{rows.map((r, i) => (
                  <tr key={i}>
                    <td>{i + 1}回目</td>
                    <td className="num"><input value={r.amount} inputMode="numeric" style={{ width: 130, textAlign: "right" }}
                                               onChange={(e) => set(i, { amount: e.target.value })} /></td>
                    <td>
                      <select value={r.payRule} onChange={(e) => set(i, { payRule: e.target.value as LumpPayRule })}>
                        <option value="after_release">{release}を含む月の翌月末日</option>
                        <option value="on_date">期日を指定</option>
                      </select>
                      {r.payRule === "on_date" && (
                        <input type="date" value={r.payOn} style={{ marginLeft: 8 }} onChange={(e) => set(i, { payOn: e.target.value })} />
                      )}
                    </td>
                    <td>{rows.length > 1 && <button className="linky" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>外す</button>}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            )}
            {hasLump(mode) && (
              <div className="row" style={{ gap: 12 }}>
                <button className="btn btn-sm" onClick={() => setRows((rs) => [...rs, { amount: "", payRule: "on_date", payOn: "" }])}>回を足す</button>
                <span>合計 {yenText(lumpTotal(installments), state.currency)}</span>
              </div>
            )}
            {hasLump(mode) && !problem && (
              <div className="faint">
                一覧の欄：{lumpRateText(mode, rateText, yenText(lumpTotal(installments), state.currency))}
                ／備考：{lumpScheduleText(media, installments, state.currency)}
              </div>
            )}
            {problem && <div className="note warn">{problem}</div>}
            <div className="row">
              <button className="btn btn-sm primary" disabled={busy || Boolean(problem)} onClick={() => void save()}>保存</button>
              <button className="btn btn-sm" disabled={busy}
                      onClick={() => { setEditing(false); setMode(state.mode); setRows(toRows(state.installments)); setError(null); }}>やめる</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
