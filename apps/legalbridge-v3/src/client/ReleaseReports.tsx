import { useEffect, useState } from "react";
import { api, ApiError } from "./api.js";

/**
 * 許諾先（OUT 条件）からの「発売前の報告」（infra/v3/242）。
 *
 * 翻訳版などを現地の出版社に再許諾したとき、相手方が知らせてくる版・ブランド名・販売対象地域を版ごとに控える。
 * 利用許諾料計算書の文書の欄「詳細書類」を「付ける」にすると、OUT 条件の印税率・算定条件と合わせて別紙に出る。
 * 初回製造予定数・販売価格・発売予定日はここでは持たない（計算書を作るときに文書の「詳細書類の明細」で入れる）。
 */
export interface ReleaseReport {
  id: number; conditionId: number; editionLabel: string | null; brandName: string | null; territory: string | null;
  reportedOn: string | null; note: string | null;
}
interface Draft { editionLabel: string; brandName: string; territory: string; reportedOn: string; note: string }
const EMPTY: Draft = { editionLabel: "", brandName: "", territory: "", reportedOn: "", note: "" };

/** 入力欄の文字を API に渡す形へ（空は null）。 */
export function releaseReportBody(d: Draft): Record<string, unknown> {
  const t = (v: string) => v.trim() || null;
  return { editionLabel: t(d.editionLabel), brandName: t(d.brandName), territory: t(d.territory), reportedOn: t(d.reportedOn), note: t(d.note) };
}

export function ReleaseReports({ conditionId, editable }: { conditionId: number; editable: boolean }) {
  const [data, setData] = useState<{ available: boolean; reports: ReleaseReport[] } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = () => api.get<{ available: boolean; reports: ReleaseReport[] }>(`/conditions/${conditionId}/release-reports`)
    .then(setData).catch((e: ApiError) => setError(e.message));
  useEffect(() => { setDraft(null); setEditingId(null); void reload(); }, [conditionId]);
  const set = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));

  async function save() {
    if (!draft) return;
    setBusy(true); setError(null);
    try {
      const body = releaseReportBody(draft);
      if (editingId) await api.put(`/release-reports/${editingId}`, body);
      else await api.post(`/conditions/${conditionId}/release-reports`, body);
      setDraft(null); setEditingId(null); await reload();
    } catch (e) { setError((e as ApiError).message); } finally { setBusy(false); }
  }
  async function remove(r: ReleaseReport) {
    if (!window.confirm(`発売前の報告（${r.editionLabel ?? r.brandName ?? `#${r.id}`}）を外します。よろしいですか？`)) return;
    setBusy(true); setError(null);
    try { await api.del(`/release-reports/${r.id}`); await reload(); }
    catch (x) { setError((x as ApiError).message); } finally { setBusy(false); }
  }
  const edit = (r: ReleaseReport) => {
    setEditingId(r.id);
    setDraft({ editionLabel: r.editionLabel ?? "", brandName: r.brandName ?? "", territory: r.territory ?? "",
               reportedOn: r.reportedOn ?? "", note: r.note ?? "" });
  };

  return (
    <div className="panel">
      <div className="panel-hd">
        <h2>発売前の報告</h2>
        <span className="faint">相手方が知らせてきた版・ブランド名・販売対象地域。利用許諾料計算書の「詳細書類」に出ます（初回製造予定数・販売価格・発売予定日は計算書を作るときに入れる）</span>
        {editable && data?.available && !draft && (
          <button className="btn btn-sm" style={{ marginLeft: "auto" }} onClick={() => { setEditingId(null); setDraft({ ...EMPTY }); }}>報告を足す</button>
        )}
      </div>
      <div className="panel-bd stack" style={{ gap: 8 }}>
        {error && <div className="alert">{error}</div>}
        {data && !data.available && <span className="faint">発売前の報告の表がまだありません（infra/v3/242 を当てると使えます）</span>}
        {data?.available && (data.reports.length ? (
          <div className="tablewrap"><table>
            <thead><tr><th>版</th><th>ブランド名</th><th>販売対象地域</th><th>報告日</th><th /></tr></thead>
            <tbody>{data.reports.map((r) => (
              <tr key={r.id}>
                <td>{r.editionLabel ?? "—"}{r.note && <div className="faint">{r.note}</div>}</td>
                <td>{r.brandName ?? "—"}</td>
                <td>{r.territory ?? <span className="faint">条件の地域</span>}</td>
                <td className="code">{r.reportedOn ?? "—"}</td>
                <td style={{ whiteSpace: "nowrap" }}>
                  {editable && <>
                    <button className="linky" disabled={busy} onClick={() => edit(r)}>直す</button>
                    <button className="linky" style={{ marginLeft: 8 }} disabled={busy} onClick={() => void remove(r)}>外す</button>
                  </>}
                </td>
              </tr>
            ))}</tbody>
          </table></div>
        ) : <span className="faint">まだありません</span>)}

        {draft && (
          <div className="stack" style={{ gap: 8, borderTop: "1px solid var(--line, #ddd)", paddingTop: 8 }}>
            <div className="row" style={{ flexWrap: "wrap", gap: 12 }}>
              <label>版の名前（任意）<input value={draft.editionLabel} placeholder="初版・新装版 など" onChange={(e) => set({ editionLabel: e.target.value })} /></label>
              <label>ブランド名（レーベル）<input value={draft.brandName} onChange={(e) => set({ brandName: e.target.value })} /></label>
              <label>販売対象地域（空なら条件の地域）<input value={draft.territory} style={{ width: 220 }} onChange={(e) => set({ territory: e.target.value })} /></label>
            </div>
            <div className="row" style={{ flexWrap: "wrap", gap: 12 }}>
              <label>報告を受けた日<input type="date" value={draft.reportedOn} onChange={(e) => set({ reportedOn: e.target.value })} /></label>
            </div>
            <label>備考<input value={draft.note} style={{ width: 420 }} onChange={(e) => set({ note: e.target.value })} /></label>
            <div className="row">
              <button className="btn btn-sm primary" disabled={busy} onClick={() => void save()}>{editingId ? "直す" : "足す"}</button>
              <button className="btn btn-sm" disabled={busy} onClick={() => { setDraft(null); setEditingId(null); }}>やめる</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
