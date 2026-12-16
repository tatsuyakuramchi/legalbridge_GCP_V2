import { useState } from "react";
import { pushHash } from "./route.js";
import { api, ApiError } from "./api.js";
import { useReadOnly } from "./read-only.js";
import type { ShareImpact, ShareImpactDoc } from "../server/royalty/share-impact.js";

/**
 * 共著の取り分を変えると古くなる決定済みの文書（server/royalty/share-impact.ts）。
 *
 * 取り分は条件の系列でいちばん新しい組を読むので、変えた時点で計算と紙の表示が新しい割合になる。
 * 決定済みの条件書は決定のときの割合で刷ってあるので、訂正版で出し直す。計算書の額は変わらない
 * （出し直すと新しい割合で計算する）ことを知らせる。
 *   - before：変える前（確かめる・直す画面）。何が古くなるかを出す。
 *   - after：変えた後。条件書ごとに訂正版の下書きを作る（あれば開く）。
 */

export const REISSUE_REASON = "共著の取り分の変更";

const label = (d: ShareImpactDoc) =>
  `${d.documentNo ?? `#${d.id}`}${d.addressee ? `（${d.addressee}${d.payee ? "・受取人宛て" : ""}）` : ""}`;
const openDraft = (id: number) => { pushHash(`#/documents/${id}?draft=1`); };

export function shareImpactCount(impact: ShareImpact | null | undefined) {
  return (impact?.terms.length ?? 0) + (impact?.statements.length ?? 0);
}

export function ShareImpactNote({ impact, after }: { impact: ShareImpact | null | undefined; after?: boolean }) {
  const readOnly = useReadOnly();
  const [made, setMade] = useState<Map<number, number>>(new Map());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!impact || !shareImpactCount(impact)) return null;
  const draftOf = (d: ShareImpactDoc) => made.get(d.id) ?? d.draftId;
  const todo = impact.terms.filter((d) => !draftOf(d));

  async function reissue(docs: ShareImpactDoc[]) {
    setBusy(true); setError(null);
    const next = new Map(made);
    try {
      for (const d of docs) {
        const r = await api.post<{ id: number }>(`/documents/${d.id}/reissue`, { reason: REISSUE_REASON });
        next.set(d.id, r.id);
      }
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setMade(next); setBusy(false); }
  }

  return (
    <div className="note warn stack" style={{ gap: 6 }}>
      {impact.terms.length > 0 && (
        <div>
          {after
            ? <>取り分を変えたので、決定済みの条件書 {impact.terms.length} 枚が古い割合のままです。訂正版で出し直してください（下書きを作って、文書の画面で決定）。</>
            : <>この取り分は決定済みの条件書 {impact.terms.length} 枚に載っています。変えたら、訂正版で出し直しが要ります（変えた後に下書きを作れます）。</>}
          <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
            {impact.terms.map((d) => {
              const draft = draftOf(d);
              return (
                <li key={d.id}>
                  <span className="code">{label(d)}</span>
                  {after && (draft
                    ? <button type="button" className="linky" style={{ marginLeft: 8 }} onClick={() => openDraft(draft)}>訂正版の下書き #{draft} を開く</button>
                    : <button type="button" className="linky" style={{ marginLeft: 8 }} disabled={readOnly || busy}
                              onClick={() => void reissue([d])}>訂正版の下書きを作る</button>)}
                </li>
              );
            })}
          </ul>
          {after && todo.length > 1 && (
            <button type="button" className="btn btn-sm" style={{ marginTop: 6 }} disabled={readOnly || busy}
                    onClick={() => void reissue(todo)}>
              {busy ? "作っています…" : `${todo.length} 枚の訂正版の下書きをまとめて作る`}
            </button>
          )}
        </div>
      )}
      {impact.statements.length > 0 && (
        <div className="faint">
          決定済みの計算書 {impact.statements.length} 枚（{impact.statements.slice(0, 5).map(label).join("・")}
          {impact.statements.length > 5 ? ` ほか ${impact.statements.length - 5} 枚` : ""}）の額は変わりません。
          出し直すと新しい割合で計算します（過去の期間を出し直すときは注意）。
        </div>
      )}
      {error && <div className="alert">{error}</div>}
    </div>
  );
}
