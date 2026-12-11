/**
 * 画集（収録作品リスト方式）の契約の「収録作品リスト」。決定済みの文書の詳細に出す（documents/pub-collected-store.ts）。
 *
 *   ・版の一覧と最終の合意（受領済みの版のうち日付が最も新しいもの。同じ日付なら改訂番号が大きいもの）
 *   ・改訂リストを作る：最終の合意の作品を下敷きに、足す・消す・差し替える → 保存で Rev.n（日付は今日）
 *   ・別紙だけの PDF を出して、担当者がいつものメールで送る（このシステムからは送らない）
 *   ・送受信の記録：送信者・方法・受領日。受領日を入れた版から合意になり、直せなくなる
 */
import { useEffect, useState } from "react";
import { api } from "./api.js";
import { CollectedWorksEditor, type WorkRow } from "./CollectedWorks.js";

interface VersionView {
  rev: number; docDate: string | null; works: WorkRow[]; note: string;
  sentBy: "licensor" | "licensee" | null; receivedAt: string | null; method: string;
  initial: boolean; agreed: boolean; state: string;
}
interface ListState {
  documentId: number; documentNo: string | null; templateKey: string; ready: boolean;
  versions: VersionView[]; latestRev: number | null; nextRev: number;
}

const dot = (d: string | null) => (d ? d.replaceAll("-", ".") : "—");
const today = () => new Date().toISOString().slice(0, 10);
const exchangeLabel = (v: VersionView) => {
  if (v.initial) return "締結による";
  if (!v.sentBy) return "—";
  const dir = v.sentBy === "licensee" ? "乙→甲" : "甲→乙";
  return `${dir}${v.method ? `（${v.method}）` : ""}／${v.receivedAt ? `受領 ${dot(v.receivedAt)}` : "受領待ち"}`;
};

export function CollectedListPanel({ documentId, canEdit }: { documentId: number; canEdit: boolean }) {
  const [state, setState] = useState<ListState | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  /** 作っている／直している改訂（rev が null なら新しい改訂）。 */
  const [draft, setDraft] = useState<{ rev: number | null; works: WorkRow[]; note: string } | null>(null);
  /** 送受信を記録している版。 */
  const [exchange, setExchange] = useState<{ rev: number; sentBy: "licensor" | "licensee"; method: string; receivedAt: string } | null>(null);

  const load = () => api.get<ListState>(`/documents/${documentId}/collected-list`)
    .then((s) => { setState(s); setError(""); })
    .catch((e: Error) => setError(e.message));
  useEffect(() => { setState(null); setDraft(null); setExchange(null); void load(); }, [documentId]);

  const run = async (fn: () => Promise<ListState>) => {
    setBusy(true); setError("");
    try { setState(await fn()); return true; } catch (e) { setError((e as Error).message); return false; } finally { setBusy(false); }
  };

  if (error && !state) return <div className="panel"><div className="panel-bd note warn">収録作品リスト：{error}</div></div>;
  if (!state) return null;
  const latest = state.versions.find((v) => v.rev === state.latestRev) ?? null;

  return (
    <div className="panel">
      <div className="panel-hd">
        <h2>収録作品リスト</h2>
        {latest && <span className="tag accent">最終の合意 Rev.{latest.rev}（{latest.works.length} 点）</span>}
        {canEdit && state.ready && !draft && (
          <button type="button" className="btn btn-sm primary" style={{ marginLeft: "auto" }} disabled={busy}
                  onClick={() => setDraft({ rev: null, works: (latest?.works ?? []).map((w) => ({ ...w })), note: "" })}>
            改訂リストを作る（Rev.{state.nextRev}）
          </button>
        )}
      </div>
      <div className="panel-bd stack" style={{ gap: 10 }}>
        {!state.ready && (
          <div className="note warn">収録作品リストの台帳（268）がまだありません。<code>ops upgrade</code> を流すと使えます。</div>
        )}
        <div className="faint">
          甲・乙どちらからでも、改訂番号と日付を付けた改訂リストを PDF で送れます（このシステムからは送りません。PDF を落として、いつものメールに添付）。
          相手方が受領した時に合意となり、受領日を記録した版から「合意」になります。合意済みの版のうち、日付が最も新しいもの（同じ日付なら改訂番号が大きいもの）が最終の合意です。
          削除した作品は、その改訂リストの受領日以後、新たな複製・配信を始めません（既刷の在庫・購入済みの電子書籍はそのまま）。
        </div>
        {error && <div className="note warn">{error}</div>}

        {state.versions.length > 0 && (
          <div className="tablewrap">
            <table style={{ width: "100%" }}>
              <thead>
                <tr><th>Rev.</th><th>日付</th><th>点数</th><th>改訂内容</th><th>送受信</th><th>状態</th><th /></tr>
              </thead>
              <tbody>
                {state.versions.map((v) => (
                  <tr key={v.rev} className={v.rev === state.latestRev ? "cur" : undefined}>
                    <td className="code">{v.rev}</td>
                    <td>{v.initial ? "締結日" : dot(v.docDate)}</td>
                    <td>{v.works.length}</td>
                    <td>{v.note || (v.initial ? "当初リスト" : "")}</td>
                    <td>{exchangeLabel(v)}</td>
                    <td><span className={`tag${v.agreed ? (v.rev === state.latestRev ? " accent" : "") : " warn"}`}>{v.state}</span></td>
                    <td className="row" style={{ gap: 6, whiteSpace: "nowrap" }}>
                      <a className="btn btn-sm" href={`/api/v3/documents/${documentId}/collected-list/${v.rev}/html`} target="_blank" rel="noreferrer">見る</a>
                      <a className="btn btn-sm" href={`/api/v3/documents/${documentId}/collected-list/${v.rev}/pdf`}>PDF</a>
                      {canEdit && !v.initial && (
                        <button type="button" className="btn btn-sm" disabled={busy}
                                onClick={() => setExchange({ rev: v.rev, sentBy: v.sentBy ?? "licensee",
                                                             method: v.method || "電子メール・PDF添付", receivedAt: v.receivedAt ?? "" })}>
                          送受信を記録
                        </button>
                      )}
                      {canEdit && !v.agreed && (
                        <>
                          <button type="button" className="btn btn-sm" disabled={busy}
                                  onClick={() => setDraft({ rev: v.rev, works: v.works.map((w) => ({ ...w })), note: v.note })}>直す</button>
                          <button type="button" className="btn btn-sm" disabled={busy}
                                  onClick={() => { if (window.confirm(`Rev.${v.rev} を消しますか？（受領前の版だけ消せます）`)) {
                                    void run(() => api.del<ListState>(`/documents/${documentId}/collected-list/${v.rev}`)); } }}>消す</button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {exchange && (
          <div className="line-card stack" style={{ gap: 8 }}>
            <b>Rev.{exchange.rev} の送受信</b>
            <div className="line-grid">
              <label className="field"><span>送信者 → 受領者</span>
                <select value={exchange.sentBy} onChange={(e) => setExchange({ ...exchange, sentBy: e.target.value as "licensor" | "licensee" })}>
                  <option value="licensee">乙（当社）→ 甲</option>
                  <option value="licensor">甲 → 乙（当社）</option>
                </select>
              </label>
              <label className="field"><span>方法</span>
                <input value={exchange.method} onChange={(e) => setExchange({ ...exchange, method: e.target.value })} />
              </label>
              <label className="field"><span>受領日</span>
                <input type="date" value={exchange.receivedAt} onChange={(e) => setExchange({ ...exchange, receivedAt: e.target.value })} />
                <small className="faint">相手方に届いた日（甲の通知先のメールアドレスに届いた日を含む）。空なら受領待ち</small>
              </label>
            </div>
            <span className="row" style={{ gap: 6 }}>
              <button type="button" className="btn btn-sm primary" disabled={busy}
                      onClick={async () => {
                        if (exchange.receivedAt && exchange.receivedAt > today() && !window.confirm("受領日が今日より後です。このまま記録しますか？")) return;
                        if (await run(() => api.put<ListState>(`/documents/${documentId}/collected-list/${exchange.rev}/exchange`,
                          { sentBy: exchange.sentBy, method: exchange.method, receivedAt: exchange.receivedAt || null }))) setExchange(null);
                      }}>記録する</button>
              <button type="button" className="btn btn-sm" onClick={() => setExchange(null)}>やめる</button>
            </span>
          </div>
        )}

        {draft && (
          <div className="stack" style={{ gap: 8 }}>
            <CollectedWorksEditor rows={draft.works} onChange={(works) => setDraft({ ...draft, works })}
              title={draft.rev === null ? `改訂リスト Rev.${state.nextRev}（日付は保存した日）` : `Rev.${draft.rev} を直す（日付は保存した日に付け直す）`}
              hint={`下敷きは${draft.rev === null ? `最終の合意（Rev.${state.latestRev ?? 0}）` : `Rev.${draft.rev}`}の作品です。足す・外す・差し替えるをして保存します。No. は紙で 1 から振り直します`} />
            <label className="field"><span>改訂内容（改訂履歴に出る）</span>
              <input value={draft.note} placeholder="例：No.4〜6 を追加、No.2 を削除" onChange={(e) => setDraft({ ...draft, note: e.target.value })} />
            </label>
            <span className="row" style={{ gap: 6 }}>
              <button type="button" className="btn primary" disabled={busy || !draft.note.trim()}
                      onClick={async () => {
                        if (await run(() => api.post<ListState>(`/documents/${documentId}/collected-list`,
                          { rev: draft.rev, works: draft.works, note: draft.note }))) setDraft(null);
                      }}>保存する</button>
              <button type="button" className="btn" onClick={() => setDraft(null)}>やめる</button>
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
