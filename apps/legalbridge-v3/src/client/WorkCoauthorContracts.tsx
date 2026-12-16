import { useEffect, useState } from "react";
import { useDocPopupClosed } from "./DocPopup.js";
import { api, ApiError } from "./api.js";
import { useReadOnly } from "./read-only.js";
import type { CoauthorDraftOutcome, WorkCoauthor } from "../server/documents/coauthor-set.js";

/**
 * 作品 › 書類 › 共著者の契約書。
 *
 * 共著の作品（取り分を直接払う条件）の共著者を並べ、その人宛ての契約書・条件書が出ているかを見せる。
 * 「共著者全員分の契約書を作る」で、共著用の出版許諾契約書（別紙なし・基本契約なしの単体）の下書きを
 * 1 人 1 通ずつ作る（既にある人は飛ばす）。同じ共著者の組の作品（シリーズなど）を選べば 1 通に一緒に載せる。
 * 「条件書がある人も作り直す（まき直し）」にすると、決定済みの旧い条件書・契約書がある人の分も共著用の契約書で作り直す。
 * 特記事項に従前の合意を切り替える 1 行が入り、新しい契約書を決定したときに旧い文書が差し替え済みになる。
 * 作る人は表の「作る」のチェックで選べる（既定は対象の全員。外した人は作らない・まき直さない）。
 * 中身は文書の画面で直して決定する。サーバは GET /works/:id/coauthors、POST /works/:id/coauthor-drafts。
 */

interface Listed {
  work: { id: number; title: string };
  coauthors: WorkCoauthor[];
  representative: boolean;
  siblings: Array<{ id: number; title: string }>;
  templateReady: boolean;
}

const pct = (ppm: number | null) => (ppm === null ? "—" : `${Number((ppm / 10000).toFixed(4))}%`);
/** 別紙形式にする作品数の目安（サーバの PUB_TITLES_ANNEX_HINT と同じ）。 */
const ANNEX_HINT = 12;

/** まだ契約書の無い共著者の数（純粋関数）。 */
export const pendingCoauthors = (list: Pick<Listed, "coauthors">): number =>
  list.coauthors.filter((p) => p.missingConditionIds.length > 0).length;

/** まき直せる共著者の数（純粋関数）：決定済みの旧い条件書・契約書（共著用でないもの）がある人。 */
export const repaperCoauthors = (list: Pick<Listed, "coauthors">): number =>
  list.coauthors.filter((p) => (p.repaperConditionIds ?? []).length > 0).length;

/** 作る対象の人数（純粋関数）。まき直しなら、契約書の無い人と、作り直せる人。 */
export const targetCoauthors = (list: Pick<Listed, "coauthors">, repaper: boolean): number =>
  list.coauthors.filter((p) => p.missingConditionIds.length > 0 || (repaper && (p.repaperConditionIds ?? []).length > 0)).length;

/** 作る対象になる人か（純粋関数）。契約書の無い人と、まき直しなら作り直せる人。 */
export const isTarget = (p: Pick<WorkCoauthor, "missingConditionIds" | "repaperConditionIds">, repaper: boolean): boolean =>
  p.missingConditionIds.length > 0 || (repaper && (p.repaperConditionIds ?? []).length > 0);

/** 実際に作る人（純粋関数）：対象の人から、外した人（skipped）を除く。 */
export const chosenCoauthors = (list: Pick<Listed, "coauthors">, repaper: boolean, skipped: ReadonlySet<number>): number[] =>
  list.coauthors.filter((p) => isTarget(p, repaper) && !skipped.has(p.partyId)).map((p) => p.partyId);

export function WorkCoauthorContracts({ workId, onOpenDocument }: { workId: number; onOpenDocument?: (id: number) => void }) {
  const readOnly = useReadOnly();
  const [list, setList] = useState<Listed | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [extra, setExtra] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<CoauthorDraftOutcome[] | null>(null);
  const [repaper, setRepaper] = useState(false);
  // 作らない人（チェックを外した人）。既定は対象の全員を作る。
  const [skipped, setSkipped] = useState<Set<number>>(new Set());

  // 文書のポップアップを閉じたら読み直す（中で決定・送付・無効化したかもしれない）。
  useDocPopupClosed(() => void load());
  async function load() {
    try { setList(await api.get<Listed>(`/works/${workId}/coauthors`)); }
    catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
  }
  useEffect(() => { setList(null); setExtra(new Set()); setDone(null); setError(null); setRepaper(false); setSkipped(new Set()); void load(); }, [workId]);

  if (!list) return error ? <div className="alert">{error}</div> : null;
  // 共著でない作品では出さない（代表が分配する共著は注意だけ出す）。
  if (!list.coauthors.length) {
    return list.representative
      ? <div className="faint">共著（代表が分配）の作品です。共著者宛ての契約書は作りません（代表との契約で足ります）。</div>
      : null;
  }
  const chosen = chosenCoauthors(list, repaper, skipped);
  const pending = chosen.length;
  const targets = targetCoauthors(list, repaper);
  const redo = repaperCoauthors(list);
  const works = 1 + extra.size;

  async function make() {
    if (!window.confirm(`${pending} 人分の共著用の出版許諾契約書の下書きを作ります（${works} 作品）。`
      + (repaper ? "旧い条件書・契約書は、新しい契約書を決定したときに差し替え済みになります。" : "") + "よいですか？")) return;
    setBusy(true); setError(null);
    try {
      const r = await api.post<{ outcomes: CoauthorDraftOutcome[]; created: number }>(`/works/${workId}/coauthor-drafts`,
        { extraWorkIds: [...extra], repaper, partyIds: chosen });
      setDone(r.outcomes);
      await load();
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  return (
    <div className="panel">
      <div className="panel-hd">
        <h2>共著者の契約書</h2>
        <span className="faint">共著用の出版許諾契約書（別紙なし・基本契約なし）を 1 人 1 通</span>
      </div>
      <div className="panel-bd stack">
        {error && <div className="alert">{error}</div>}
        {!list.templateReady && <div className="alert">共著用の出版許諾契約書のひな形が未登録です（infra/v3/282_pub_coauthor_license.sql を流してください）</div>}
        <table className="grid compact">
          <thead><tr><th style={{ width: 28 }} title="作る人を選ぶ">作る</th><th>共著者</th><th className="num">取り分</th><th>この人宛ての契約書・条件書</th></tr></thead>
          <tbody>
            {list.coauthors.map((p) => (
              <tr key={p.partyId}>
                <td>
                  {isTarget(p, repaper) && (
                    <input type="checkbox" aria-label={`${p.partyName} の契約書を作る`} checked={!skipped.has(p.partyId)}
                           onChange={(e) => { setDone(null); setSkipped((prev) => { const n = new Set(prev); if (e.target.checked) n.delete(p.partyId); else n.add(p.partyId); return n; }); }} />
                  )}
                </td>
                <td>{p.partyName}{p.isCounterparty && <span className="tag" style={{ marginLeft: 4 }}>代表</span>}</td>
                <td className="num">{pct(p.sharePpm)}</td>
                <td>
                  {repaper && (p.repaperConditionIds ?? []).length > 0 && <span className="tag accent" style={{ marginRight: 6 }}>
                    {skipped.has(p.partyId) ? "まき直さない" : "まき直す"}</span>}
                  {p.missingConditionIds.length > 0 && <span className="tag warn" style={{ marginRight: 6 }}>
                    {p.terms.length ? `一部なし（条件 ${p.missingConditionIds.length} 本）` : "なし"}</span>}
                  {p.terms.map((d) => (
                    <button key={d.id} className="linky code" style={{ marginRight: 6 }} onClick={() => onOpenDocument?.(d.id)}>
                      {d.status === "draft" ? `下書き #${d.id}` : d.documentNo ?? `#${d.id}`}
                    </button>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.siblings.length > 0 && (
          <div className="stack" style={{ gap: 4 }}>
            <span className="faint">同じ共著者の組の作品（選ぶと 1 通に一緒に載せます）</span>
            <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
              {list.siblings.map((s) => (
                <label key={s.id} className="row" style={{ gap: 4, alignItems: "center" }}>
                  <input type="checkbox" checked={extra.has(s.id)}
                         onChange={(e) => setExtra((prev) => { const n = new Set(prev); if (e.target.checked) n.add(s.id); else n.delete(s.id); return n; })} />
                  {s.title}
                </label>
              ))}
            </div>
          </div>
        )}
        {redo > 0 && (
          <div className="stack" style={{ gap: 2 }}>
            <label className="row" style={{ gap: 4, alignItems: "center" }}>
              <input type="checkbox" checked={repaper} onChange={(e) => { setRepaper(e.target.checked); setDone(null); }} />
              条件書がある人も作り直す（まき直し・{redo} 人）
            </label>
            {repaper && <span className="faint">
              決定済みの旧い条件書・契約書がある人の分も、共著用の契約書で作り直します。特記事項に「従前の合意を本契約に切り替える」の 1 行が入ります。
              旧い文書が差し替え済みになるのは、新しい契約書を決定したときです（ほかの条件も載っている文書は残ります）。
              まき直さない人は、表の「作る」のチェックを外してください。</span>}
          </div>
        )}
        <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <button className="btn primary" disabled={readOnly || busy || !pending || !list.templateReady} onClick={() => void make()}>
            {busy ? "作っています…" : pending ? (repaper ? `${pending} 人分の契約書を作る（まき直しを含む）`
              : pending === targets ? `共著者全員分（${pending} 人）の契約書を作る` : `選んだ ${pending} 人分の契約書を作る`)
              : targets ? "作る人を選んでください" : "全員分あります"}
          </button>
          {works > ANNEX_HINT && <span className="tag warn">{works} 作品。別紙形式の条件書のほうが読みやすい数です</span>}
          <span className="faint">下書きを作ります。宛名・口座は各共著者、取り分は作品の「共著者と取り分」から入ります。</span>
        </div>
        {done && (
          <div className="notice">
            {done.map((o) => (
              <div key={o.partyId}>
                {o.partyName}：
                {o.status === "created" && o.documentId
                  ? <button className="linky code" onClick={() => onOpenDocument?.(o.documentId!)}>下書き #{o.documentId}</button>
                  : o.status === "exists" ? <span className="faint">{o.message}</span> : <span className="warn">{o.message}</span>}
                {o.status === "created" && o.message && <span className="faint"> {o.message}</span>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
