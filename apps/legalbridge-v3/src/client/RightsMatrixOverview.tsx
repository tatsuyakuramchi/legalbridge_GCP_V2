import { useEffect, useMemo, useState } from "react";
import { api, ApiError } from "./api.js";
import { useDebounced } from "./ListTools.js";
import { useKept } from "./kept.js";
import { RightsMatrixReport } from "./RightsMatrixReport.js";
import type { OverviewRow, OverviewShow, RightsOverview, WorkCategory } from "../server/works/rights-matrix-overview.js";
import type { WorkMatrixFocus } from "./route.js";
import { needsRightsReview, RIGHTS_LEGEND_ORDER, RIGHTS_STATE_LABEL, RIGHTS_STATE_LEGEND } from "./RightsMappingView.js";

/** 作品横断の地域×言語と、作品ごとの点検状況。判定・集計は既存のAPIを使う。 */
const CATEGORIES: Array<[WorkCategory | "", string]> = [["", "すべて"], ["publishing", "出版"], ["game", "ボードゲーム等"], ["other", "その他"]];
const CATEGORY_LABEL: Record<WorkCategory, string> = { publishing: "出版", game: "ボードゲーム等", other: "その他" };
const SHOWS: Array<[OverviewShow, string]> = [["granted", "許諾あり"], ["issues", "全地域で重複・範囲外あり"], ["open", "全地域で空きあり"], ["all", "すべて（権利データあり）"]];
const short = (s: string, n = 16) => (s.length > n ? `${s.slice(0, n)}…` : s);

export function RightsMatrixOverview({ onOpenWork, onOpenFlow, onClose }: {
  onOpenWork: (workId: number, focus?: WorkMatrixFocus) => void;
  onOpenFlow?: (workId: number) => void;
  onClose?: () => void;
}) {
  // 横断画面と作品台帳内の入口は別の絞り込み。戻ったときに探し直さなくてよい。
  const prefix = onClose ? "rights.embedded" : "rights.overview";
  const [q, setQ] = useKept(`${prefix}.q`, "");
  const query = useDebounced(q, 300);
  const [category, setCategory] = useKept<WorkCategory | "">(`${prefix}.category`, "");
  const [region, setRegion] = useKept(`${prefix}.region`, "");
  const [language, setLanguage] = useKept(`${prefix}.language`, "");
  const [party, setParty] = useKept<number | "">(`${prefix}.party`, "");
  const [show, setShow] = useKept<OverviewShow>(`${prefix}.show`, "granted");
  const [ended, setEnded] = useKept(`${prefix}.ended`, false);
  const [view, setView] = useKept<"matrix" | "review">(`${prefix}.view`, "matrix");
  const [reviewOnly, setReviewOnly] = useKept(`${prefix}.reviewOnly`, false);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ key: string; data: RightsOverview } | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);

  const qs = useMemo(() => {
    const p = new URLSearchParams({ show });
    if (query.trim()) p.set("q", query.trim());
    if (category) p.set("category", category);
    if (region) p.set("region", region);
    if (party !== "") p.set("party", String(party));
    if (ended) p.set("ended", "1");
    return p;
  }, [query, category, region, party, show, ended]);
  const requestKey = `${qs}|${retry}`;

  useEffect(() => {
    let alive = true;
    api.get<RightsOverview>(`/works-rights-matrix?${qs}`)
      .then((data) => { if (alive) { setResult({ key: requestKey, data }); setFailure(null); } })
      .catch((e: ApiError) => { if (alive) setFailure({ key: requestKey, message: e.message }); });
    return () => { alive = false; };
  }, [qs, requestKey]);

  // 絞り込みが変わったら古い結果は開けない・出力できない。選択肢だけは前回の取得分を保つ。
  const waitingForSearch = q.trim() !== query.trim();
  const error = !waitingForSearch && failure?.key === requestKey ? failure.message : null;
  const data = !waitingForSearch && !error && result?.key === requestKey ? result.data : null;
  const options = result?.data;
  const regionLabel = data?.regions.find((r) => r.key === data.region)?.label ?? null;
  const shownLanguages = data?.languages.filter((l) => !language || l.key === language) ?? [];
  const languageMissing = Boolean(data && language && !shownLanguages.length);
  const visibleLanguages = languageMissing ? data!.languages : shownLanguages;
  const visibleLanguageKeys = new Set(visibleLanguages.map((l) => l.key));
  const reviewRows = (data?.rows ?? []).filter((r) => !reviewOnly || needsRightsReview(r));
  const unknownCount = data?.rows.filter((r) => !r.acquiredKnown).length ?? 0;
  const openWork = (r: OverviewRow, key?: string) => onOpenWork(r.work.id, {
    region: data?.region ?? null, language: key ?? (languageMissing ? null : language || null),
    partyId: party === "" ? null : party, includeEnded: ended
  });
  const reset = () => {
    setQ(""); setCategory(""); setRegion(""); setLanguage(""); setParty(""); setShow("granted"); setEnded(false); setReviewOnly(false);
  };

  return (
    <div className="panel rights-overview">
      <div className="panel-hd rights-map-heading">
        <div><h2>地域×言語の一覧</h2><span className="faint">原作・作品の系譜の根ごとに派生作品の許諾を集約します。</span></div>
        {data && <span className="faint">基準日 {data.today}</span>}
        {onClose && <button className="btn btn-sm" onClick={onClose}>閉じる</button>}
      </div>
      <div className="panel-bd stack" style={{ gap: 12 }}>
        <div className="rights-filters">
          <label><span>作品</span><input className="inline-input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="題名・作品コード" aria-label="作品で絞る" /></label>
          <label><span>地域</span><select value={region} onChange={(e) => setRegion(e.target.value)} aria-label="地域を選ぶ">
            <option value="">全地域を集約</option>
            {region && !options?.regions.some((r) => r.key === region) && <option value={region}>選択地域（現在の対象外）</option>}
            {(options?.regions ?? []).map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
          </select></label>
          <label><span>表示言語</span><select value={language} onChange={(e) => setLanguage(e.target.value)} aria-label="表示言語を選ぶ">
            <option value="">すべての言語</option>
            {language && !options?.languages.some((l) => l.key === language) && <option value={language}>選択言語（現在の対象外）</option>}
            {(options?.languages ?? []).map((l) => <option key={l.key} value={l.key}>{l.label}</option>)}
          </select></label>
          <label><span>取引先</span><select value={party} onChange={(e) => setParty(e.target.value ? Number(e.target.value) : "")} aria-label="取引先で絞る">
            <option value="">すべて</option>
            {party !== "" && !options?.parties.some((p) => p.id === party) && <option value={party}>選択取引先（現在の対象外）</option>}
            {(options?.parties ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select></label>
          <label><span>期間</span><select value={ended ? "all" : "live"} onChange={(e) => setEnded(e.target.value === "all")} aria-label="許諾期間">
            <option value="live">終了を除く（予定を含む）</option><option value="all">終了した許諾も含む</option>
          </select></label>
        </div>
        <div className="rights-filter-actions">
          <div className="chips" role="group" aria-label="カテゴリで絞る">
            {CATEGORIES.map(([c, label]) => <button key={c || "all"} className="chip" aria-pressed={category === c} onClick={() => setCategory(c)}>{label}</button>)}
          </div>
          <label className="row" style={{ gap: 5 }}><span className="faint">表示対象</span>
            <select value={show} onChange={(e) => setShow(e.target.value as OverviewShow)} aria-label="表示する作品">
              {SHOWS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          <button className="btn btn-sm" onClick={reset}>絞り込みを解除</button>
        </div>

        {error ? <div className="alert row" role="alert"><span>{error}</span><button className="btn btn-sm" onClick={() => setRetry((n) => n + 1)}>再取得</button></div>
          : !data ? <div className="panel-bd faint" role="status">権利データを取得中…</div> : null}
        {data && (
          <>
            {region && !data.region && <div className="note warn">選択地域が現在の軸にないため、全地域の集約を表示しています。<button className="linky" onClick={() => setRegion("")}>全地域に戻す</button></div>}
            {languageMissing && <div className="note warn">選択言語が現在の軸にないため、全言語を表示しています。<button className="linky" onClick={() => setLanguage("")}>全言語に戻す</button></div>}
            <div className="rights-count-caption">作品全体の点検件数（全地域・全言語。表示対象の作品群）</div>
            <div className="rights-review-summary">
              <div><span>対象作品群</span><strong className="num">{data.counts.works}</strong><small>件</small></div>
              <div className={data.counts.conflict ? "rights-count-conflict" : undefined}><span>独占の重複</span><strong className="num">{data.counts.conflict}</strong><small>作品</small></div>
              <div className={data.counts.outside ? "rights-count-outside" : undefined}><span>取得範囲外</span><strong className="num">{data.counts.outside}</strong><small>作品</small></div>
              <div className={unknownCount ? "rights-count-unknown" : undefined}><span>取得範囲不明{data.truncated ? "（表示分）" : ""}</span><strong className="num">{unknownCount}</strong><small>作品</small></div>
              <div className={data.counts.open ? "rights-count-open" : undefined}><span>取得済・未許諾あり</span><strong className="num">{data.counts.open}</strong><small>作品</small></div>
            </div>
            <div className="rights-view-bar">
              <div className="chips" role="group" aria-label="権利マップの表示">
                <button className="chip" aria-pressed={view === "matrix"} onClick={() => setView("matrix")}>地域×言語マップ</button>
                <button className="chip" aria-pressed={view === "review"} onClick={() => setView("review")}>作品別点検一覧</button>
              </div>
              {view === "review" ? <label className="row"><input type="checkbox" checked={reviewOnly} onChange={(e) => setReviewOnly(e.target.checked)} />要確認の作品のみ</label>
                : <span className="faint">マップ：{regionLabel ?? "全地域を集約"} ／ {language && !languageMissing ? visibleLanguages[0]?.label : "全言語"}</span>}
            </div>
            {data.truncated && <div className="note warn">先頭 {data.rows.length} 件のみ表示（対象 {data.total} 件）。題名・カテゴリ・取引先で絞り込んでください。</div>}
            {view === "matrix" ? (
              <>
                <div className="rm-legend" aria-label="凡例">
                  {RIGHTS_LEGEND_ORDER.map((s) => <span key={s} className="row" style={{ gap: 4 }}><span className={`rm-swatch rm-${s}`} aria-hidden="true" />{RIGHTS_STATE_LEGEND[s]}</span>)}
                </div>
                {!data.rows.length ? <div className="faint">当てはまる作品がありません。</div> :
                  <div className="rm-scroll rm-scroll-tall" tabIndex={0} aria-label="作品別地域・言語マップ">
                    <table className="rm-table">
                      <thead><tr><th scope="col" className="rm-corner">作品 ＼ 言語</th>
                        {visibleLanguages.map((l) => <th scope="col" key={l.key} className={l.other ? "rm-other" : undefined}>{l.label}</th>)}
                      </tr></thead>
                      <tbody>{data.rows.map((r) => (
                        <tr key={r.work.id}>
                          <th scope="row" className="rm-work">
                            <button className="linky" onClick={() => openWork(r)}>{r.work.title}</button>
                            <div className="row" style={{ gap: 4, flexWrap: "wrap" }}>
                              {r.work.workCode && <span className="faint code">{r.work.workCode}</span>}
                              <span className="tag ghost">{CATEGORY_LABEL[r.work.category]}</span>
                              {r.work.derived > 0 && <span className="tag ghost accent" title="派生作品の許諾もこの行に集約">派生 {r.work.derived}</span>}
                              {r.counts.conflict > 0 && <span className="tag rm-tag-conflict" title="全地域の独占重複">独占重複</span>}
                              {r.counts.outside > 0 && <span className="tag rm-tag-outside" title="全地域の範囲外">範囲外</span>}
                              {!r.acquiredKnown && <span className="tag warn">取得範囲不明</span>}
                            </div>
                            {onOpenFlow && <button className="linky rights-flow-link" onClick={() => onOpenFlow(r.work.id)}>許諾元・許諾先 →</button>}
                          </th>
                          {r.cells.filter((c) => visibleLanguageKeys.has(c.language)).map((c) => {
                            const dim = party !== "" && !c.partyIds.includes(party);
                            const lang = data.languages.find((l) => l.key === c.language)?.label ?? c.language;
                            const label = `${r.work.title} × ${lang}：${RIGHTS_STATE_LABEL[c.state]}${c.parties.length ? `（${c.parties.join("・")}）` : ""}`;
                            return <td key={c.language} className={`rm-${c.state}${dim ? " rm-dim" : ""}`}>
                              <button className="rm-cell" onClick={() => openWork(r, c.language)} aria-label={label} title={label}>
                                <span className="rm-state-text">{RIGHTS_STATE_LABEL[c.state]}</span>
                                {c.parties.slice(0, 2).map((n) => <span key={n} className="rm-name">{short(n)}</span>)}
                                {c.parties.length > 2 && <span className="faint">ほか {c.parties.length - 2}</span>}
                                {!data.region && c.openRegions > 0 && c.state !== "open" && <span className="rm-open-mark">空き {c.openRegions} 地域</span>}
                              </button>
                            </td>;
                          })}
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>}
                <small className="faint">全地域集約の色・状態は、独占重複 → 範囲外 → 独占 → 非独占 → 空きの優先順です。取引先を絞っても重複判定は他社の許諾を含み、該当取引先のないマスを薄く表示します。取得範囲不明は未許諾の可能性を判定できません。</small>
              </>
            ) : <div className="rm-scroll" tabIndex={0} aria-label="作品別点検一覧">
              <table className="compact rights-review-table">
                <thead><tr><th>作品・派生作品</th><th>取得範囲</th><th>許諾（OUT）</th><th>独占重複</th><th>範囲外</th><th>空き</th><th>確認する</th></tr></thead>
                <tbody>{reviewRows.map((r) => <tr key={r.work.id}>
                  <td><b>{r.work.title}</b><div className="faint code">{r.work.workCode ?? `#${r.work.id}`} · {CATEGORY_LABEL[r.work.category]}{r.work.derived > 0 ? ` · 派生 ${r.work.derived} 件` : ""}</div></td>
                  <td>{r.acquiredKnown ? <span className="tag ghost">取得範囲登録あり</span> : <span className="tag warn">取得範囲不明</span>}</td>
                  <td>{r.grants} 件<div className="faint">{r.parties.slice(0, 3).join("・")}{r.parties.length > 3 ? ` ほか ${r.parties.length - 3}` : ""}</div></td>
                  <td><span className={r.counts.conflict ? "tag rm-tag-conflict" : "faint"}>{r.counts.conflict} マス</span></td>
                  <td><span className={r.counts.outside ? "tag rm-tag-outside" : "faint"}>{r.counts.outside} マス</span></td>
                  <td>{r.acquiredKnown ? `${r.counts.open} マス` : "判定不可"}</td>
                  <td><div className="row" style={{ gap: 6 }}><button className="btn btn-sm" onClick={() => onOpenWork(r.work.id, { partyId: party === "" ? null : party, includeEnded: ended })}>全地域・言語</button>{onOpenFlow && <button className="btn btn-sm" onClick={() => onOpenFlow(r.work.id)}>許諾元・許諾先</button>}</div></td>
                </tr>)}</tbody>
              </table>
              {!reviewRows.length && <div className="panel-bd faint">表示対象の作品はありません。</div>}
            </div>}
            {view === "review" && <small className="faint">点検件数は全地域・全言語のマス数です。「取得範囲登録あり」は法務確認済みを意味しません。</small>}
            <RightsMatrixReport path="/works-rights-matrix/report" query={qs}
              hint={[data.truncated ? `レポートも先頭 ${data.rows.length} 件` : "", language || view === "review" ? "レポートは全言語のマップ形式（画面のみの表示切替・言語指定は反映しません）" : ""].filter(Boolean).join("。") || undefined} />
          </>
        )}
      </div>
    </div>
  );
}
