import { useEffect, useState } from "react";
import { api, ApiError } from "./api.js";
import { SearchSelect, searchParties } from "./SearchSelect.js";

/**
 * 作品 › 権利とお金の流れ（docs/navigation.md §5）。
 *
 *   作者（IN 条件・当社が払う） ─ 当社の作品（原作 → この作品 → 派生作品） ─ 取引先（OUT 条件・当社が受け取る）
 *
 * 取引先ごとに「この入金でどの作者に払いが出るか」を、台帳・入金のパネルと同じ決まりで出す（server/works/rights-flow.ts）。
 * 払いの出ない作者・作者のいない許諾先・重複した条件は上の帯で知らせる。
 *
 * マッピング：お金の入り口（作者の条件の利用区分）ごとに 1 行。作者（IN）← 許諾先・販路（OUT）→ 計算書（作者へ）。
 * 空いているところに条件を足し（まとめて直すと同じ確定。理由を残す）、行から利用許諾計算書を作る。
 * 題名が同じ別の作品（重複）があれば上に出し、ここからまとめられる（条件が分かれていると「条件なし」と出るため）。
 */

interface FlowWork { id: number; title: string }
interface FlowIn {
  id: number; conditionNo: string | null; name: string; partyId: number; partyName: string;
  workId: number | null; workTitle: string | null; usageType: string | null; usageLabel: string; pricingModel: string;
  ratePct: number | null; unitAmount: number | null; timing: "periodic" | "event";
  targetPartyId: number | null; targetPartyName: string | null;
  inStatement: boolean;
  /** 再許諾・他社販売の事前承諾。covered=不要（通知書）/ required・空=要（承諾書）。 */
  consent?: "covered" | "required" | null;
}
interface FlowOut {
  id: number; conditionNo: string | null; name: string; partyId: number; partyName: string;
  workId: number | null; workTitle: string | null; usageType: string | null; usageLabel: string;
  languages: string[]; regions: string[]; agreementNo: string | null; covers: number[]; usageMissing: boolean;
}
interface FlowRoute {
  key: string; label: string; note: string; needsOut: boolean; ins: number[]; outs: number[];
  statementTemplate: string;
}
interface FlowDuplicate { id: number; workCode: string | null; title: string; conditionCount: number }
interface MergePreview {
  from: { id: number; workCode: string | null; title: string }; into: { id: number; workCode: string | null; title: string };
  moves: Record<string, number>; blockers: string[]; warnings: string[];
}
interface FlowMoney { outId: number; received: number; byAuthor: Record<number, number>; open: number }
interface FlowWarning { kind: "uncovered" | "missing_author" | "duplicate"; message: string; conditionIds: number[] }
interface RightsFlow {
  work: FlowWork; ancestors: FlowWork[]; descendants: FlowWork[];
  ins: FlowIn[]; outs: FlowOut[]; money: FlowMoney[]; warnings: FlowWarning[];
  routes: FlowRoute[]; duplicates: FlowDuplicate[];
}

/** 足す条件の利用区分（行から）。出版の再許諾の OUT は「再許諾」＋媒体。 */
const ADD_USAGES = [
  ["in_house", "自社製造・自社販売"], ["oem", "自社製造・他社販売"], ["sublicense", "再許諾"],
  ["pub_print", "出版（紙）"], ["pub_digital", "出版（電子）"], ["pub_sub_print", "再許諾（紙）"], ["pub_sub_digital", "再許諾（電子）"]
] as const;
interface AddDraft { route: string; direction: "in" | "out"; usage: string; partyId: number | null; partyName: string | null; rate: string; reason: string }

/** 足す条件の中身（まとめて直すの adds と同じ形）。 */
export function rightsFlowAdd(workId: number, d: AddDraft) {
  const pubSub = d.usage === "pub_sub_print" || d.usage === "pub_sub_digital";
  const out = d.direction === "out";
  const n = Number(String(d.rate).replace(/[%％\s]/g, ""));
  return {
    key: "rf1", workId, direction: d.direction,
    usageType: out && pubSub ? "sublicense" : d.usage,
    media: out && pubSub ? (d.usage === "pub_sub_print" ? "print" : "digital") : null,
    counterpartyId: d.partyId,
    ratePpm: String(d.rate).trim() !== "" && Number.isFinite(n) ? Math.round(n * 10_000) : null
  };
}
/** ボードゲームの取引モデル（許諾料の計算書のタブで扱う）。出版はこれまでどおり。 */
const GAME_ROUTES = new Set(["in_house", "oem", "sublicense"]);
/** 作者に通知・承諾を求める入り口（再許諾・他社販売）。事前承諾の要・不要で通知書／承諾書。 */
const NOTICE_ROUTES = new Set(["oem", "sublicense"]);
/** 作者の条件の事前承諾から、作る書面の名前。 */
export const noticeKindOf = (c: { consent?: string | null }): { kind: "notice" | "consent"; label: string } =>
  c.consent === "covered" ? { kind: "notice", label: "通知書" } : { kind: "consent", label: "承諾書" };
const MOVE_LABEL: Record<string, string> = { conditions: "条件", events: "実績", editions: "刊行物", codes: "CID", credits: "クレジット", parts: "パート", matters: "案件", links: "案件の繋がり", lineage: "系譜" };

const yen = (n: number) => `¥${Math.round(n).toLocaleString("ja-JP")}`;
const rateOf = (c: FlowIn) => c.pricingModel === "unit_rate" && c.unitAmount !== null ? `単価 ${yen(c.unitAmount)}` : c.ratePct !== null ? `${c.ratePct}%` : "—";

export function WorkRightsFlow({ workId, onOpenCondition, onOpenWork, onOpenCheck, onCompose, onOpenRoyalty, onChanged, onOpenDocument }: {
  workId: number;
  onOpenCondition?: (id: number) => void;
  onOpenWork?: (id: number) => void;
  /** 監査 › 条件の点検 へ。 */
  onOpenCheck?: () => void;
  /** 利用許諾計算書の作成へ（条件とひな形を選んだ状態で）。 */
  onCompose?: (conditionIds: number[], templateKey: string) => void;
  /** ボードゲームの許諾料の計算書は、この作品の「許諾料の計算書」タブで作る（入口は 1 つ）。 */
  onOpenRoyalty?: () => void;
  /** 条件を足した・作品をまとめたあと（作品の画面の件数を引き直す）。 */
  onChanged?: () => void;
  /** 作った下書き（通知書・承諾書）を文書の画面で開く。 */
  onOpenDocument?: (id: number) => void;
}) {
  const [tick, setTick] = useState(0);
  const [adding, setAdding] = useState<AddDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [flow, setFlow] = useState<RightsFlow | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 当社に残る額（入金 − 作者への許諾料）は管理者だけに出す。原価・利益に近い数字なので。 */
  const [admin, setAdmin] = useState(false);
  useEffect(() => {
    api.get<{ user?: { role: string } }>("/me").then((r) => setAdmin(r.user?.role === "admin")).catch(() => setAdmin(false));
  }, []);
  useEffect(() => {
    setError(null);
    api.get<RightsFlow>(`/works/${workId}/rights-flow`).then(setFlow).catch((e: ApiError) => setError(e.message));
  }, [workId, tick]);
  useEffect(() => { setFlow(null); setAdding(null); setMsg(null); }, [workId]);
  if (error) return <div className="alert">{error}</div>;
  if (!flow) return <div className="panel"><div className="panel-bd faint">読み込み中…</div></div>;

  const cond = (id: number, text: string) => onOpenCondition
    ? <button className="linky code" onClick={() => onOpenCondition(id)}>{text}</button> : <span className="code">{text}</span>;
  const workLink = (w: FlowWork, strong = false) => onOpenWork && w.id !== flow.work.id
    ? <button className="linky" onClick={() => onOpenWork(w.id)}>{w.title}</button>
    : strong ? <b>{w.title}</b> : <span>{w.title}</span>;
  const authors = [...new Map(flow.ins.map((c) => [c.partyId, c.partyName])).entries()];
  const openAdd = (route: string, direction: "in" | "out") => {
    setMsg(null);
    setAdding({ route, direction, usage: route === "none" ? "in_house" : route, partyId: null, partyName: null, rate: "", reason: "" });
  };
  async function add() {
    if (!adding?.partyId) return;
    setBusy(true); setMsg(null);
    try {
      await api.post("/work-matrix/apply", {
        conditions: [], works: [], removes: [], mode: "correct", effectiveFrom: null, creditFrom: null,
        adds: [rightsFlowAdd(workId, adding)], reason: adding.reason.trim()
      });
      setMsg(`${adding.partyName ?? "取引先"} の条件を足しました`);
      setAdding(null); setTick((t) => t + 1); onChanged?.();
    } catch (e) { setMsg((e as ApiError).message); } finally { setBusy(false); }
  }
  async function merge(fromId: number, intoId: number) {
    setBusy(true); setMsg(null);
    try {
      const p = await api.get<MergePreview>(`/works/merge/preview?fromId=${fromId}&intoId=${intoId}`);
      if (p.blockers.length) { setMsg(`まとめられません：${p.blockers.join("／")}`); return; }
      const moves = Object.entries(p.moves).filter(([, n]) => n).map(([k, n]) => `${MOVE_LABEL[k] ?? k} ${n}`).join("・") || "移るものはありません";
      if (!window.confirm(`「${p.from.title}」（${p.from.workCode ?? `#${p.from.id}`}）を\n「${p.into.title}」（${p.into.workCode ?? `#${p.into.id}`}）にまとめます。\n`
                          + `移るもの：${moves}\n${p.warnings.length ? `注意：${p.warnings.join("／")}\n` : ""}取り消しは作品の画面の「統合を取り消す」からできます。よろしいですか？`)) return;
      await api.post(`/works/${fromId}/merge`, { intoId });
      onChanged?.();
      if (fromId === workId) { onOpenWork?.(intoId); return; }
      setMsg(`「${p.from.title}」をこの作品にまとめました`);
      setTick((t) => t + 1);
    } catch (e) { setMsg((e as ApiError).message); } finally { setBusy(false); }
  }
  /** 再許諾・他社販売の通知書／承諾書の下書きを作って開く（作者宛て。相手先は OUT 条件から。無ければ下書きで入れる）。 */
  async function makeNotice(c: FlowIn, o: FlowOut | null) {
    setBusy(true); setMsg(null);
    try {
      const made = await api.post<{ id: number; templateKey: string }>("/sublicense-notices",
        { inConditionId: c.id, outConditionId: o?.id ?? null, kind: noticeKindOf(c).kind });
      if (onOpenDocument) onOpenDocument(made.id);
      else setMsg(`${c.partyName} 宛ての${noticeKindOf(c).label}の下書きを作りました（文書の画面で開けます）`);
    } catch (e) { setMsg((e as ApiError).message); } finally { setBusy(false); }
  }
  const coverText = (o: FlowOut) => {
    const list = flow.ins.filter((c) => o.covers.includes(c.id));
    return list.length ? `→ ${list.map((c) => `${c.partyName} ${rateOf(c)}`).join("・")} に払いが出る` : "→ 払いの出る作者がいません";
  };

  return (
    <div className="stack">
      {flow.warnings.length > 0 && (
        <div className="note warn stack" style={{ gap: 4 }}>
          <div className="row" style={{ gap: 8 }}>
            <b>確かめてほしいこと {flow.warnings.length} 件</b>
            {onOpenCheck && <button className="linky" style={{ marginLeft: "auto" }} onClick={onOpenCheck}>条件の点検で直す</button>}
          </div>
          {flow.warnings.map((w, i) => <span key={i}>・{w.message}</span>)}
        </div>
      )}

      {flow.duplicates.length > 0 && (
        <div className="note warn stack" style={{ gap: 4 }}>
          <b>題名が同じ作品がほかに {flow.duplicates.length} 点あります</b>
          <span className="faint">条件が分かれていると、見ている作品によって「条件なし」と出ます。条件の付いた作品へまとめてください（取り消しは作品の画面の「統合を取り消す」）。</span>
          {flow.duplicates.map((d) => (
            <div key={d.id} className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <span className="code">{d.workCode ?? `#${d.id}`}</span><span>{d.title}</span>
              <span className={d.conditionCount ? "" : "faint"}>条件 {d.conditionCount} 本</span>
              {onOpenWork && <button className="linky" onClick={() => onOpenWork(d.id)}>開く</button>}
              <button className="btn btn-sm" disabled={busy} onClick={() => void merge(d.id, flow.work.id)}>この作品へまとめる</button>
              <button className="btn btn-sm" disabled={busy} onClick={() => void merge(flow.work.id, d.id)}>あちらへまとめる</button>
            </div>
          ))}
        </div>
      )}
      {msg && <div className="note">{msg}</div>}

      <div className="panel">
        <div className="panel-hd">
          <h2>権利とお金の流れ</h2>
          <span className="faint">お金の入り口ごとに、作者（IN・当社が払う）← 許諾先・販路（OUT・当社が受け取る）→ 作者への計算書</span>
        </div>
        {(flow.ancestors.length > 0 || flow.descendants.length > 0) && (
          <div className="panel-bd row" style={{ gap: 8, flexWrap: "wrap", paddingBottom: 0 }}>
            <span className="faint">系譜</span>
            {[...flow.ancestors].reverse().map((w) => <span key={w.id}>{workLink(w)} →</span>)}
            {workLink(flow.work, true)}
            {flow.descendants.map((w) => <span key={w.id}>→ {workLink(w)}</span>)}
          </div>
        )}
        <div className="tablewrap">
          <table className="rf-map">
            <thead><tr><th>お金の入り口</th><th>作者（IN 条件）</th><th>許諾先・販路（OUT 条件）</th><th>計算書（作者へ）</th></tr></thead>
            <tbody>
              {flow.routes.map((r) => {
                const ins = flow.ins.filter((c) => r.ins.includes(c.id));
                const outs = flow.outs.filter((o) => r.outs.includes(o.id));
                const payable = ins.filter((c) => c.inStatement);
                return (
                  <tr key={r.key}>
                    <td><b>{r.label}</b><div className="faint">{r.note}</div></td>
                    <td>
                      <div className="stack" style={{ gap: 4 }}>
                        {ins.map((c) => (
                          <div key={c.id} className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                            <span className="tag accent">IN</span>{cond(c.id, c.conditionNo ?? `#${c.id}`)}
                            <span>{c.partyName} {rateOf(c)}</span>
                            {c.targetPartyName && <span className="tag">許諾先専用：{c.targetPartyName}</span>}
                            {!c.inStatement && <span className="tag warn" title="料率・単価でない条件は計算書に載りません">計算書の対象外</span>}
                            {c.workId !== flow.work.id && c.workTitle && <span className="faint">（{c.workTitle} に付いた条件）</span>}
                          </div>
                        ))}
                        {!ins.length && <span className="bad">作者の条件がありません</span>}
                        {r.key !== "none" && <button className="linky" onClick={() => openAdd(r.key, "in")}>＋ 作者の条件を足す</button>}
                        {NOTICE_ROUTES.has(r.key) && ins.map((c) => (
                          <button key={`n${c.id}`} className="linky small" disabled={busy}
                                  title="相手先（再許諾先・販売者）は下書きで入れます。決まっていれば右の許諾先の行から作ると入ります"
                                  onClick={() => void makeNotice(c, null)}>
                            {c.partyName} への{noticeKindOf(c).label}を作る（相手先を手で入れる）
                          </button>
                        ))}
                      </div>
                    </td>
                    <td>
                      <div className="stack" style={{ gap: 4 }}>
                        {outs.map((o) => {
                          const m = flow.money.find((x) => x.outId === o.id);
                          return (
                            <div key={o.id} className="stack" style={{ gap: 2 }}>
                              <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                                <span className="tag warn">OUT</span>{cond(o.id, o.conditionNo ?? `#${o.id}`)}<b>{o.partyName}</b>
                                {[...o.languages, ...o.regions].length > 0 && <span className="faint">{[o.languages.join("・"), o.regions.join("・")].filter(Boolean).join("／")}</span>}
                                {o.agreementNo && <span className="code faint">{o.agreementNo}</span>}
                              </div>
                              {o.usageMissing
                                ? <span className="bad">利用区分が空です（条件明細で 再許諾／自社製造・他社販売 を入れる）</span>
                                : <span className={o.covers.length ? "faint" : "bad"}>{coverText(o)}{m?.received ? `（直近 12 か月の入金 ${yen(m.received)}）` : ""}</span>}
                              {NOTICE_ROUTES.has(r.key) && ins.filter((c) => o.covers.includes(c.id)).map((c) => (
                                <span key={`n${c.id}`} className="row" style={{ gap: 6 }}>
                                  <button className="btn btn-sm" disabled={busy} onClick={() => void makeNotice(c, o)}>
                                    {c.partyName} への{noticeKindOf(c).label}を作る
                                  </button>
                                  <span className="faint small">事前承諾 {c.consent === "covered" ? "不要（通知）" : "要"}</span>
                                </span>
                              ))}
                            </div>
                          );
                        })}
                        {r.needsOut && !outs.length && <span className="bad">許諾先・販売先の条件がありません</span>}
                        {!r.needsOut && !outs.length && <span className="faint">当社が売る（許諾先の条件は要りません）</span>}
                        {r.needsOut && <button className="linky" onClick={() => openAdd(r.key, "out")}>＋ 許諾先・販売先の条件を足す</button>}
                      </div>
                    </td>
                    <td>
                      <div className="stack" style={{ gap: 4 }}>
                        {payable.map((c) => (
                          GAME_ROUTES.has(r.key) && onOpenRoyalty
                            ? <button key={c.id} className="btn btn-sm" onClick={onOpenRoyalty}>{c.partyName} への計算書を作る（許諾料の計算書へ）</button>
                            : <button key={c.id} className="btn btn-sm" disabled={!onCompose}
                                      onClick={() => onCompose?.([c.id], r.statementTemplate)}>{c.partyName} への計算書を作る</button>
                        ))}
                        {!payable.length && <span className="faint">—</span>}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {!flow.routes.length && (
                <tr><td colSpan={4} className="faint">この作品にはまだ許諾の条件がありません{flow.duplicates.some((d) => d.conditionCount) ? "（題名が同じ作品に条件があります。上でまとめてください）" : ""}</td></tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="panel-bd row" style={{ gap: 8, paddingTop: 6 }}>
          <button className="linky" onClick={() => openAdd("in_house", "in")}>＋ 作者の条件を足す（入り口を選ぶ）</button>
        </div>
        {adding && (
          <div className="panel-bd stack" style={{ gap: 6, borderTop: "1px solid var(--line, #ddd)" }}>
            <b>{adding.direction === "in" ? "＋ 作者の条件を足す" : "＋ 許諾先・販売先の条件を足す"}</b>
            <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
              <label>入り口（利用区分）
                <select value={adding.usage} onChange={(e) => setAdding({ ...adding, usage: e.target.value })}>
                  {ADD_USAGES.filter(([v]) => adding.direction === "in" || ["oem", "sublicense", "pub_sub_print", "pub_sub_digital"].includes(v))
                    .map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select></label>
              <label style={{ minWidth: 240 }}>{adding.direction === "in" ? "作者（取引先）" : "許諾先・販売先（取引先）"}
                <SearchSelect value={adding.partyId ? String(adding.partyId) : ""} valueLabel={adding.partyName} search={searchParties}
                              placeholder="取引先を探す" onChange={(v, o) => setAdding({ ...adding, partyId: v ? Number(v) : null, partyName: o?.label ?? null })} /></label>
              <label>料率（%）
                <input value={adding.rate} inputMode="decimal" style={{ width: 90 }} onChange={(e) => setAdding({ ...adding, rate: e.target.value })} /></label>
              <label style={{ flex: "1 1 260px" }}>理由
                <input value={adding.reason} placeholder="例：今野さんの再許諾条件の入れ忘れ" onChange={(e) => setAdding({ ...adding, reason: e.target.value })} /></label>
            </div>
            <span className="faint">期間・独占・算定の基礎などは、足したあと「まとめて直す」か条件明細で入れてください。</span>
            <div className="row" style={{ gap: 8 }}>
              <button className="btn btn-sm primary" disabled={busy || !adding.partyId || !adding.reason.trim()} onClick={() => void add()}>足す</button>
              <button className="btn btn-sm" disabled={busy} onClick={() => setAdding(null)}>やめる</button>
            </div>
          </div>
        )}
      </div>

      {flow.outs.length > 0 && (
        <div className="panel">
          <div className="panel-hd">
            <h2>お金の流れ（直近 12 か月）</h2>
            <span className="faint">許諾先ごとの入金と、そこから作者へ払う許諾料（報告を起こした分）{admin ? "。当社に残る額は管理者だけに出ています" : ""}</span>
          </div>
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>取引先</th><th className="num">入金</th>
                  {authors.map(([id, name]) => <th key={id} className="num">{name}</th>)}
                  {admin && <th className="num" title="入金 − 作者への許諾料（報告を起こした分）。管理者だけに表示">当社に残る</th>}
                  <th>未処理</th>
                </tr>
              </thead>
              <tbody>
                {flow.outs.map((o) => {
                  const m = flow.money.find((x) => x.outId === o.id);
                  return (
                    <tr key={o.id}>
                      <td>{o.partyName}<div className="faint">{o.workTitle ?? ""}・{o.usageLabel}</div></td>
                      <td className="num">{yen(m?.received ?? 0)}</td>
                      {authors.map(([id]) => {
                        const covered = flow.ins.some((c) => c.partyId === id && o.covers.includes(c.id));
                        return <td key={id} className="num">{covered ? yen(m?.byAuthor[id] ?? 0) : <span className="faint">条件なし</span>}</td>;
                      })}
                      {admin && (
                        <td className="num">{yen((m?.received ?? 0) - Object.values(m?.byAuthor ?? {}).reduce((a, b) => a + b, 0))}</td>
                      )}
                      <td>{m?.open ? <span className="tag warn">作者の報告・計算書 {m.open} 件</span> : <span className="tag ok">済</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
