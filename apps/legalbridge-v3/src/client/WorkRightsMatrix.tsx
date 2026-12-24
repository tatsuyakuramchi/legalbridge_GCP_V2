import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, ApiError } from "./api.js";
import { RightsMatrixReport } from "./RightsMatrixReport.js";
import type { WorkMatrixFocus } from "./route.js";
import { resolveMatrixFocus, RIGHTS_LEGEND_ORDER, RIGHTS_STATE_LABEL, RIGHTS_STATE_LEGEND } from "./RightsMappingView.js";

/**
 * 作品 › 許諾地域 × 許諾言語（server/works/rights-matrix.ts）。
 *
 * 行＝地域、列＝言語、マス＝そこを覆う許諾（OUT 条件）。作者から取った範囲（作品の権利包絡）と
 * 照らして、独占のぶつかり・取った範囲の外・空きを色で出す。マスを押すと、覆っている許諾が下に出る。
 */

interface ScopeValue { code: string | null; label: string }
interface Grant {
  id: number; conditionNo: string | null; name: string; partyId: number; partyName: string;
  workId: number; workTitle: string; usageLabel: string; exclusivity: "exclusive" | "non_exclusive" | null;
  termStart: string | null; termEnd: string | null; status: string;
  regions: ScopeValue[]; languages: ScopeValue[]; ended: boolean; scheduled: boolean;
}
type CellState = "conflict" | "outside" | "exclusive" | "non_exclusive" | "open" | "none";
interface Axis { key: string; label: string; other: boolean }
interface Cell { region: string; language: string; state: CellState; grantIds: number[]; conflicts: Array<[number, number]> }
interface Matrix {
  work: { id: number; title: string }; today: string; includeEnded: boolean;
  acquired: { known: boolean; regions: ScopeValue[]; languages: ScopeValue[] };
  regions: Axis[]; languages: Axis[]; grants: Grant[]; cells: Cell[];
  counts: { conflict: number; outside: number; granted: number; open: number };
}

const short = (s: string, n = 16) => (s.length > n ? `${s.slice(0, n)}…` : s);
const scopeText = (xs: ScopeValue[], all: string) => (xs.length ? xs.map((x) => x.label).join("・") : all);
const termText = (g: Pick<Grant, "termStart" | "termEnd">) =>
  !g.termStart && !g.termEnd ? "期間の定めなし" : `${g.termStart ?? "—"} 〜 ${g.termEnd ?? "定めなし"}`;
const exclText = (e: Grant["exclusivity"]) => (e === "exclusive" ? "独占" : e === "non_exclusive" ? "非独占" : "独占の定めなし");

export function WorkRightsMatrix({ workId, focus, onOpenCondition, onOpenWork, onOpenFlow }: {
  workId: number;
  focus?: WorkMatrixFocus;
  onOpenCondition?: (id: number) => void;
  onOpenWork?: (id: number) => void;
  onOpenFlow?: () => void;
}) {
  const [result, setResult] = useState<{ key: string; data: Matrix } | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const [ended, setEnded] = useState(focus?.includeEnded ?? false);
  const [party, setParty] = useState<number | "">(focus?.partyId ?? "");
  const [displayLanguage, setDisplayLanguage] = useState("");
  const [picked, setPicked] = useState<{ region: string; language: string } | null>(null);
  const [showContext, setShowContext] = useState(Boolean(focus?.region || focus?.language));
  const appliedFocus = useRef(false);
  const requestKey = `${workId}:${ended}:${retry}`;
  const error = failure?.key === requestKey ? failure.message : null;
  const data = !error && result?.key === requestKey ? result.data : null;

  useEffect(() => {
    let alive = true;
    api.get<Matrix>(`/works/${workId}/rights-matrix${ended ? "?ended=1" : ""}`)
      .then((data) => { if (alive) { setResult({ key: requestKey, data }); setFailure(null); } })
      .catch((e: ApiError) => { if (alive) setFailure({ key: requestKey, message: e.message }); });
    return () => { alive = false; };
  }, [workId, ended, requestKey]);
  // 個別表の軸で完全一致するときだけ引き継ぐ。「その他」は横断表と内訳が違う。
  useEffect(() => {
    if (!data || !focus || appliedFocus.current) return;
    appliedFocus.current = true;
    const resolved = resolveMatrixFocus(data, focus);
    setDisplayLanguage(resolved.language ?? "");
    if (resolved.cell) setPicked({ region: resolved.cell.region, language: resolved.cell.language });
  }, [data, focus]);

  const byId = useMemo(() => new Map((data?.grants ?? []).map((g) => [g.id, g])), [data]);
  const cellOf = useMemo(() => {
    const m = new Map<string, Cell>();
    for (const c of data?.cells ?? []) m.set(`${c.region}|${c.language}`, c);
    return m;
  }, [data]);
  const parties = useMemo(() => [...new Map((data?.grants ?? []).map((g) => [g.partyId, g.partyName])).entries()]
    .sort((a, b) => a[1].localeCompare(b[1], "ja")), [data]);

  if (error) return <div className="alert row" role="alert">{error}<button className="btn btn-sm" onClick={() => setRetry((n) => n + 1)}>再取得</button></div>;
  if (!data) return <div className="panel"><div className="panel-bd faint">読み込み中…</div></div>;

  const cond = (g: Grant) => onOpenCondition
    ? <button className="linky code" onClick={() => onOpenCondition(g.id)}>{g.conditionNo ?? `#${g.id}`}</button>
    : <span className="code">{g.conditionNo ?? `#${g.id}`}</span>;
  const work = (g: Grant) => g.workId === data.work.id ? null
    : onOpenWork ? <button className="linky" onClick={() => onOpenWork(g.workId)}>{g.workTitle}</button> : <span>{g.workTitle}</span>;

  const languageMissing = Boolean(displayLanguage && !data.languages.some((l) => l.key === displayLanguage));
  const visibleLanguages = !displayLanguage || languageMissing ? data.languages : data.languages.filter((l) => l.key === displayLanguage);
  const pickedCell = picked && (!displayLanguage || languageMissing || picked.language === displayLanguage) ? cellOf.get(`${picked.region}|${picked.language}`) ?? null : null;
  const inherited = showContext && focus ? resolveMatrixFocus(data, focus) : null;
  const pickedGrants = (pickedCell?.grantIds ?? []).map((id) => byId.get(id)).filter((g): g is Grant => !!g);
  const regionLabel = (k: string) => data.regions.find((r) => r.key === k)?.label ?? k;
  const languageLabel = (k: string) => data.languages.find((l) => l.key === k)?.label ?? k;

  const reportQuery = new URLSearchParams();
  if (ended) reportQuery.set("ended", "1");
  if (party !== "") reportQuery.set("party", String(party));

  return (
    <div className="stack">
      {(data.counts.conflict > 0 || data.counts.outside > 0) && (
        <div className="note warn stack" style={{ gap: 2 }}>
          <b>全地域・全言語の点検</b>
          {data.counts.conflict > 0 && <span>・独占の許諾が、期間の重なるほかの許諾とぶつかっているマスが {data.counts.conflict} あります。</span>}
          {data.counts.outside > 0 && <span>・作者から取った範囲の外で許諾しているマスが {data.counts.outside} あります。</span>}
        </div>
      )}

      <div className="panel">
        <div className="panel-hd" style={{ flexWrap: "wrap", gap: 8 }}>
          <h2>許諾地域 × 許諾言語</h2>
          <span className="faint">基準日 {data.today} · マスを押して根拠の許諾を確認</span>
          {onOpenFlow && <button className="btn btn-sm" onClick={onOpenFlow}>許諾元・許諾先を確認</button>}
        </div>
        <div className="panel-bd stack" style={{ gap: 10 }}>
          <div className="rights-filters rights-detail-filters">
            <label><span>表示言語</span>
              <select value={displayLanguage} aria-label="表示言語を選ぶ" onChange={(e) => { setDisplayLanguage(e.target.value); setPicked(null); }}>
                <option value="">すべての言語</option>
                {languageMissing && <option value={displayLanguage}>選択言語（現在の対象外）</option>}
                {data.languages.map((l) => <option key={l.key} value={l.key}>{l.label}</option>)}
              </select>
            </label>
            <label><span>取引先</span>
              <select value={party} onChange={(e) => setParty(e.target.value ? Number(e.target.value) : "")} aria-label="取引先で絞る">
                <option value="">すべて</option>
                {party !== "" && !parties.some(([id]) => id === party) && <option value={party}>選択取引先（この作品に許諾なし）</option>}
                {parties.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
            </label>
            <label><span>期間</span>
              <select value={ended ? "all" : "live"} onChange={(e) => setEnded(e.target.value === "all")} aria-label="許諾期間">
                <option value="live">終了を除く（予定を含む）</option><option value="all">終了した許諾も含む</option>
              </select>
            </label>
          </div>
          {inherited && <div className="note stack" style={{ gap: 4 }}>
            <b>横断マップからの表示位置</b>
            {inherited.region && <span>地域：{regionLabel(inherited.region)}</span>}
            {inherited.language && <span>言語：{languageLabel(inherited.language)}</span>}
            {inherited.unmatched && <span>横断表と個別表の軸が異なるため、一致しない地域・言語（「その他」を含む）は自動選択しません。表で対象範囲をご確認ください。</span>}
            <div><button className="btn btn-sm" onClick={() => { setShowContext(false); setDisplayLanguage(""); setPicked(null); }}>表示位置を解除</button></div>
          </div>}
          {languageMissing && <div className="note warn">選択言語が現在の軸にないため、全言語を表示しています。</div>}
          {party !== "" && !parties.some(([id]) => id === party) && <div className="note warn">選択取引先の許諾は、この作品・期間の対象にありません。<button className="linky" onClick={() => setParty("")}>取引先を解除</button></div>}
          <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
            <span className="faint">取得した権利の範囲：</span>
            {data.acquired.known
              ? <span>地域 {scopeText(data.acquired.regions, "全世界")} ／ 言語 {scopeText(data.acquired.languages, "全言語")}</span>
              : <span className="tag warn">許諾元の権利データ（IN）がないため範囲不明。空き・範囲外は判定していません</span>}
            <span style={{ marginLeft: "auto" }} />
            <span className="tag">許諾 {data.grants.length} 件（全地域・全言語）</span>
            {data.acquired.known && <span className="tag ok">全範囲の空き {data.counts.open} マス</span>}
          </div>

          <div className="rm-legend" aria-label="凡例">
            {RIGHTS_LEGEND_ORDER.map((s) => <span key={s} className="row" style={{ gap: 4 }}><span className={`rm-swatch rm-${s}`} aria-hidden="true" />{RIGHTS_STATE_LEGEND[s]}</span>)}
          </div>

          {data.grants.length === 0 && !data.acquired.known
            ? <div className="faint">この作品には、許諾（OUT の利用許諾の条件）も作者の条件もありません。</div>
            : (
              <div className="rm-scroll" tabIndex={0} aria-label="個別作品の地域・言語マップ">
                <table className="rm-table">
                  <thead>
                    <tr>
                      <th scope="col" className="rm-corner">地域 ＼ 言語</th>
                      {visibleLanguages.map((l) => <th scope="col" key={l.key} className={l.other ? "rm-other" : undefined}>{l.label}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {data.regions.map((r) => (
                      <tr key={r.key}>
                        <th scope="row" className={[r.other ? "rm-other" : "", inherited?.region === r.key ? "rm-focus-region" : ""].filter(Boolean).join(" ") || undefined}>{r.label}</th>
                        {visibleLanguages.map((l) => {
                          const c = cellOf.get(`${r.key}|${l.key}`);
                          if (!c) return <td key={l.key} />;
                          const gs = c.grantIds.map((id) => byId.get(id)).filter((g): g is Grant => !!g);
                          const dim = party !== "" && !gs.some((g) => g.partyId === party);
                          const names = [...new Set(gs.map((g) => g.partyName))];
                          const on = picked?.region === r.key && picked?.language === l.key;
                          return (
                            <td key={l.key} className={`rm-${c.state}${dim ? " rm-dim" : ""}`}>
                              <button className="rm-cell" aria-pressed={on}
                                      aria-label={`${r.label} × ${l.label}：${RIGHTS_STATE_LABEL[c.state]}${names.length ? `（${names.join("・")}）` : ""}`}
                                      title={`${r.label} × ${l.label}：${RIGHTS_STATE_LABEL[c.state]}`}
                                      onClick={() => setPicked(on ? null : { region: r.key, language: l.key })}>
                                <span className="rm-state-text">{RIGHTS_STATE_LABEL[c.state]}</span>
                                {names.slice(0, 2).map((n) => <span key={n} className="rm-name">{short(n)}</span>)}
                                {names.length > 2 && <span className="faint">ほか {names.length - 2}</span>}
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          <small className="faint">
            地域・言語を挙げていない条件は、その次元が無制限（全世界・全言語）として全部のマスを覆います。
            「その他の地域」「その他の言語」は、表に出ていない国・言語のまとめで、全世界・全言語の許諾だけが覆います。
            「日本を除く全世界」の許諾は、日本の行を除く全部の行（その他の地域も）を覆います。
          </small>
        </div>
      </div>

      {pickedCell && (
        <div className="panel">
          <div className="panel-hd">
            <h2>{regionLabel(pickedCell.region)} × {languageLabel(pickedCell.language)}</h2>
            <span className={`tag rm-tag-${pickedCell.state}`}>{RIGHTS_STATE_LABEL[pickedCell.state]}</span>
            <button className="btn btn-sm" style={{ marginLeft: "auto" }} onClick={() => setPicked(null)}>閉じる</button>
          </div>
          <div className="panel-bd stack" style={{ gap: 6 }}>
            {pickedCell.conflicts.map(([a, b]) => {
              const ga = byId.get(a), gb = byId.get(b);
              return ga && gb ? (
                <div key={`${a}-${b}`} className="note warn">
                  {ga.partyName}（{exclText(ga.exclusivity)}・{termText(ga)}）と {gb.partyName}（{exclText(gb.exclusivity)}・{termText(gb)}）の期間が重なっています（独占条件あり）
                </div>
              ) : null;
            })}
            {pickedGrants.length === 0
              ? <span className="faint">{pickedCell.state === "open" ? "作者から取った範囲の内で、まだ誰にも許諾していません。" : "許諾はありません。"}</span>
              : <GrantTable grants={pickedGrants} cond={cond} work={work} />}
          </div>
        </div>
      )}

      {data.grants.length > 0 && (
        <div className="panel">
          <div className="panel-hd"><h2>許諾の一覧</h2><span className="faint">この作品と派生作品の OUT（全地域・全言語。取引先で絞り込み）</span></div>
          <div className="panel-bd">
            <GrantTable grants={party === "" ? data.grants : data.grants.filter((g) => g.partyId === party)} cond={cond} work={work} />
          </div>
        </div>
      )}
      <RightsMatrixReport path={`/works/${workId}/rights-matrix/report`} query={reportQuery}
        hint={[party !== "" ? "選んだ取引先の無いマスは薄く、許諾一覧はその取引先のみ" : "",
          displayLanguage ? "レポートは全言語を出力します" : ""].filter(Boolean).join("。") || undefined} />
    </div>
  );
}

function GrantTable({ grants, cond, work }: {
  grants: Grant[]; cond: (g: Grant) => ReactNode; work: (g: Grant) => ReactNode;
}) {
  return (
    <div className="rm-scroll">
      <table className="compact rights-grant-table">
        <thead><tr><th>取引先</th><th>契約条件</th><th>利用形態</th><th>独占</th><th>期間</th><th>地域</th><th>言語</th></tr></thead>
        <tbody>
          {grants.map((g) => (
            <tr key={g.id}>
              <td><b>{g.partyName}</b>{work(g) && <div className="faint">作品：{work(g)}</div>}</td>
              <td>{cond(g)}<div className="faint">{g.name}</div></td>
              <td>{g.usageLabel}</td>
              <td>{g.exclusivity === "exclusive" ? <span className="tag accent">独占</span> : exclText(g.exclusivity)}</td>
              <td style={{ whiteSpace: "nowrap" }}>
                {termText(g)}
                {g.ended && <span className="tag ghost" style={{ marginLeft: 4 }}>終了</span>}
                {g.scheduled && <span className="tag ghost accent" style={{ marginLeft: 4 }}>予定</span>}
              </td>
              <td>{scopeText(g.regions, "全世界")}</td>
              <td>{scopeText(g.languages, "全言語")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
