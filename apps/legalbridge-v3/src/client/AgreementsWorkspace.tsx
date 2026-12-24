import { LicenseDeskDialog } from "./LicenseDeskDialog.js";
import { useEffect, useRef, useState } from "react";
import { useKept } from "./kept.js";
import { api, ApiError, money } from "./api.js";
import { ListCount, ListSearch, useDebounced } from "./ListTools.js";
import { DirectionTag, StatusTag } from "./labels.js";
import { Relations, type EntityKind } from "./Relations.js";
import { Successions } from "./Successions.js";
import { SearchSelect, searchParties } from "./SearchSelect.js";
import { TermHistoryTable } from "./TermHistory.js";
import { ConditionEntryForm } from "./ConditionEntryForm.js";
import { AGREEMENT_REVIEW, agreementMatches, todayTokyo, type AgreementReview } from "./PartyReview.js";
import { ReadOnlyContext, useReadOnly } from "./read-only.js";
import { LinkViewButton } from "./DocPeek.js";
import { AgreementDocsDialog } from "./DocVoid.js";
import { ReplaceDocDialog, type ReplaceTarget } from "./DocReplace.js";
import { DOMAIN_OPTIONS, MASTER_PREFIX, STANDALONE_PREFIX } from "./agreement-domains.js";
import { SignAfterField, useSignReady } from "./SignNext.js";
import type { AgreementRow, AgreementKind, AgreementDomain, TerminatePlanLine } from "../server/agreements/service.js";
import type { TermHistory } from "../server/agreements/term-history.js";
import { AgreementVersionsList } from "./AgreementVersions.js";
import { RepaperDialog, RepaperLinksNote, type RepaperTarget } from "./AgreementRepaper.js";

/**
 * 契約（合意）。
 *
 * 「合意」は締結の事実と期間を持つ器。「文書」は出力物。「条件」は金額。
 * これまで合意は V2 から移した器しか無く、画面からは作れなかった。
 * 新しい相手と契約を結んでも合意が立たず、工程「基本契約の確認」は
 * 未済のまま、契約チェックは「なし」のままだった。
 *
 * 作られ方は 3 通り。
 *   ① 外で結んだ契約を人がここで登録する（Drive のリンクだけ持つ）
 *   ② 条件書（個別利用許諾条件書・出版条件書）を決定したとき自動で立つ
 *   ③ 発注書・検収書・計算書は合意にしない
 *
 * 種類：基本契約（ARC-SVC／ARC-LIC）・単体契約（ARC-ISA／ARC-ILT）・
 *       補助文書（親番号-S01。覚書で条件を定める・一部を直す）・
 *       解除合意（親番号-T01）・文書だけ（NDA など。番号なし）
 */

interface LineRow {
  id: number; conditionNo: string | null; name: string; kind: string; status: string;
  direction: string; currency: string; pricingModel: string;
  ratePct: number | null; flatAmount: number | null;
  mgAmount: number | null; agAmount: number | null;
  termStart: string | null; termEnd: string | null; effectiveFrom: string | null;
  work: { id: number; code: string | null; title: string; part: string | null } | null;
}
interface WorkRow { id: number; code: string | null; title: string; conditionCount: number; activeCount: number }
interface Detail {
  agreement: AgreementRow; parent: AgreementRow | null; children: AgreementRow[];
  history: TermHistory; conditions: LineRow[]; works: WorkRow[];
}

export const KIND_LABEL: Record<AgreementKind, string> = {
  master: "基本契約", standalone: "単体契約", supplement: "個別契約・覚書", termination: "解除合意", document: "文書だけ"
};
const KIND_TONE: Record<AgreementKind, string> = {
  master: "ghost accent", standalone: "ghost warn", supplement: "ghost", termination: "ghost out", document: "ghost"
};
const COND_KIND_LABEL: Record<string, string> = {
  license: "許諾料", product: "製品", service: "委託料", expense: "実費", fee: "手数料"
};

function terms(line: LineRow): string {
  const parts: string[] = [];
  if (line.ratePct !== null) parts.push(`料率 ${line.ratePct}%`);
  if (line.flatAmount) parts.push(`定額 ${money(line.flatAmount, line.currency)}`);
  if (line.mgAmount) parts.push(`MG ${money(line.mgAmount, line.currency)}`);
  if (line.agAmount) parts.push(`AG ${money(line.agAmount, line.currency)}`);
  return parts.join("／") || "—";
}

const KindTag = ({ kind }: { kind: AgreementKind }) =>
  <span className={`tag ${KIND_TONE[kind] ?? "ghost"}`}>{KIND_LABEL[kind] ?? kind}</span>;

/** 番号の見込み。登録前に「こう振られる」と出す。 */
function previewNumber(kind: AgreementKind, domain: AgreementDomain, parent: AgreementRow | null): string {
  const year = new Date().getFullYear();
  if (kind === "master") return `${MASTER_PREFIX[domain]}-${year}-NNNN`;
  if (kind === "standalone") return `${STANDALONE_PREFIX[domain]}-${year}-NNNN`;
  if (kind === "supplement") return `${parent?.agreementNo ?? "（親）"}-Snn`;
  if (kind === "termination") return `${parent?.agreementNo ?? "（親）"}-Tnn`;
  return "番号なし";
}

export interface CreatePreset {
  partyId: number; partyName?: string | null;
  /** 補助文書を足すときの親。 */
  parentId?: number | null;
  kind?: AgreementKind;
  domain?: AgreementDomain;
  /** 向き（工程表の条件から開いたときは条件の向き）。 */
  direction?: "in" | "out";
}

export function AgreementsWorkspace(
  { initialId, onOpen, createPreset, onCreated, onCompose, onComposeContract, onSelectId, canWrite = true }: {
    canWrite?: boolean;
    initialId?: number; onOpen?: (kind: EntityKind, id: number) => void;
    /** 巻き直した新契約の契約書を、ひな形で作りに行く（文書の画面。相手先と契約を入れた状態で）。 */
    onComposeContract?: (agreement: { id: number; label: string }, partyId: number, templateKey: string) => void;
    /** 選んだ行を親へ知らせる（URL に写す）。 */
    onSelectId?: (id: number | undefined) => void;
    /** 案件の工程「契約を登録する」から来たとき。相手先が入った状態で登録を開く。 */
    createPreset?: CreatePreset | null;
    /**
     * 取引を進める画面から来た登録が済んだとき。あれば、この画面に残らずそちらへ戻る
     * （登録した契約を選んだ状態で、次の段階へ）。
     */
    onCreated?: (id: number) => void;
    /**
     * この契約に条件明細を登録したら、その条件で文書を作りに行く。
     * 契約 → 条件明細 → 文書 → 送信 を順に進めるための次の一歩。
     */
    onCompose?: (conditionIds: number[], agreement: { id: number; label: string }, templateKey: string | null) => void;
  }
) {
  const systemReadOnly = useReadOnly();
  const readOnly = systemReadOnly || !canWrite;
  const [rows, setRows] = useState<AgreementRow[]>([]);
  const [kindFilter,setKindFilter] = useKept<AgreementKind|"all">("agreements.kindFilter","all");
  const [review,setReview] = useKept<AgreementReview>("agreements.review","all");
  const [listLoading,setListLoading] = useState(true);
  const [listError,setListError] = useState<string|null>(null);
  const [detailError,setDetailError] = useState<string|null>(null);
  const [keyword, setKeyword] = useKept("agreements.keyword", "");
  const search = useDebounced(keyword);
  const [selected, setSelected] = useState<number | undefined>(initialId);
  const [composePicked,setComposePicked] = useState<number[]>([]);
  useEffect(()=>setComposePicked([]),[selected]);
  useEffect(() => { onSelectId?.(selected); }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps
  const [loadedDetail, setDetail] = useState<Detail | null>(null);
  const detail = loadedDetail?.agreement.id === selected ? loadedDetail : null;
  const selectedRef = useRef(selected); selectedRef.current = selected;
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [creating, setCreating] = useState<CreatePreset | null>(createPreset ?? null);
  const [terminating, setTerminating] = useState(false);
  /** 巻き直す（新しい契約で置き換える）ポップアップ。 */
  const [repapering, setRepapering] = useState(false);
  /** 個別契約（条件書）から開いた、条件書だけの巻き直し。対象は親の基本契約。 */
  const [termsRepaper, setTermsRepaper] = useState<RepaperTarget | null>(null);
  const [addingCondition, setAddingCondition] = useState(false);
  /**
   * 条件明細の登録の形。取引を進めると同じ種類別のフォーム（業務委託の明細・許諾セット・
   * 出版セット）を出す。以前はここだけ汎用の 7 項目フォームで、同じ作業なのに形が違っていた。
   * null は契約の種類からの既定（業務委託 → 明細、許諾 IN → 許諾セット、それ以外 → 1 本ずつ）。
   */
  /** 登録した契約を開いたら、続けて条件明細の登録欄を出す（「登録して、条件明細の登録へ」）。 */
  const nextCondition = useRef(false);
  const bump = () => setVersion((v) => v + 1);
  /** この契約に繋がっている文書の一覧（ポップアップ）。 */
  const [docsOpen, setDocsOpen] = useState(false);
  const [replaceOf, setReplaceOf] = useState<ReplaceTarget | null>(null);
  const [deskOpen, setDeskOpen] = useState(false);

  useEffect(() => {
    let active=true;
    setListLoading(true); setListError(null); setRows([]);
    api.get<{ agreements: AgreementRow[] }>(
      `/agreements${search.trim() ? `?q=${encodeURIComponent(search.trim())}` : ""}`)
      .then(r=>{if(active)setRows(r.agreements);})
      .catch((e:ApiError)=>{if(active)setListError(e.message);})
      .finally(()=>{if(active)setListLoading(false);});
    return ()=>{active=false;};
  }, [search, version]);

  useEffect(()=>{
    setTerminating(false); setRepapering(false); setTermsRepaper(null); setDocsOpen(false); setReplaceOf(null); setDeskOpen(false);
  },[selected]);
  useEffect(() => {
    let active=true;
    setDetail(null); setDetailError(null);
    setAddingCondition(nextCondition.current); nextCondition.current = false;
    if (selected) api.get<Detail>(`/agreements/${selected}`)
      .then(r=>{if(active)setDetail(r);}).catch((e:ApiError)=>{if(active)setDetailError(e.message);});
    return ()=>{active=false;};
  }, [selected, version]);

  async function act(path: string, body: Record<string, unknown>, done: string) {
    if(readOnly) return;
    setError(null);
    try {
      await api.post(path, body);
      setNotice(done); bump();
    } catch (e) { setError((e as ApiError).message); }
  }

  /** 個別契約から：親の基本契約を引いて、条件書だけの巻き直しを開く。 */
  async function openTermsRepaper(parentId: number, holderId: number, holderNo: string | null) {
    setError(null);
    try {
      const parent = (await api.get<Detail>(`/agreements/${parentId}`)).agreement;
      if (selectedRef.current !== holderId) return;
      setTermsRepaper({ id: parent.id, agreementNo: parent.agreementNo, title: parent.title, kind: parent.kind, domain: parent.domain,
                        partyId: parent.counterparty.id, terms: { holderId, holderNo } });
    } catch (e) { setError((e as ApiError).message); }
  }

  const a = detail?.agreement ?? null;
  const composeIds=detail?.conditions.filter(c=>composePicked.includes(c.id)&&c.status!=="void"&&c.status!=="superseded").map(c=>c.id)??[];
  const shown = rows.filter(r=>(kindFilter==="all"||r.kind===kindFilter)&&agreementMatches(r,review,todayTokyo()));

  return (
    <ReadOnlyContext.Provider value={readOnly}><section className="workspace">
      <header className="workspace-head">
        <h1>契約</h1>
        <p>
          契約は器。期間と更新は契約が持ち、金額と料率は中の条件明細が持ちます。
          基本契約なしの単体契約も、ここに載ります。外で結んだ契約書は Drive のリンクで持ちます。
        </p>
      </header>

      {error && <div className="alert">{error}</div>}
      {notice && <div className="note ok">{notice}</div>}

      <div className="row">
        {!creating && (
          <button className="btn primary btn-sm" disabled={readOnly}
                  onClick={() => { setCreating({ partyId: 0 }); setSelected(undefined); }}>契約を登録</button>
        )}
        <span className="faint">
          外で結んだ契約書（Drive にある紙）をここに入れます。
          このシステムで決定した条件書は、決定した瞬間に自動でここに載ります
        </span>
      </div>

      {creating && !readOnly && (
        <AgreementCreate preset={creating}
          onDone={(id, no, thenConditions, _file, problem) => {
            // 取引から来たなら、登録したら取引へ戻って続きから。
            if (onCreated) { onCreated(id); return; }
            nextCondition.current = thenConditions;
            setCreating(null); setSelected(id); bump();
            setNotice(problem ? problem : thenConditions
              ? `${no ?? "契約"} を登録しました。次は条件明細を登録します（登録すると、その条件で文書を作る画面へ進みます）`
              : `${no ?? "契約"} を登録しました`);
          }}
          onCancel={() => setCreating(null)} />
      )}

      <div className="stack">
        {/* 取引から来て登録しているあいだは、全社の契約の一覧を出さない（登録が済めば取引へ戻る）。 */}
        {!(creating && onCreated) && <div className="panel">
          <div className="panel-hd">
            <h2>契約</h2>
            <ListSearch value={keyword} onChange={setKeyword}
              placeholder="契約番号・件名・相手先" label="契約を絞り込む" />
          </div>
          <ListCount shown={shown.length} keyword={search} onClear={() => {setKeyword("");setKindFilter("all");setReview("all");}}>
            <span className="faint">取得 {rows.length} 件</span>
          </ListCount>
          <div className="panel-bd row" style={{flexWrap:"wrap"}}>
            {Object.entries({all:"全種類",...KIND_LABEL}).map(([k,l])=><button key={k} className="chip" aria-pressed={kindFilter===k} onClick={()=>setKindFilter(k as AgreementKind|"all")}>{l}</button>)}
            <label className="row">期間・締結の点検 <select value={review} onChange={e=>setReview(e.target.value as AgreementReview)}>{AGREEMENT_REVIEW.map(r=><option key={r.key} value={r.key}>{r.label}</option>)}</select></label>
          </div>
          {rows.length>=300 && <div className="panel-bd"><div className="note warn">取得上限300件に達しました。絞り込みは取得範囲内です。番号・件名・相手先で検索すると対象を絞れます。</div></div>}
          {review!=="all" && <div className="panel-bd faint">記録された終了日・状態の点検です。更新通知期限や法的効力は判定しません。</div>}
          {listError && <div className="panel-bd alert">{listError} <button className="btn btn-sm" onClick={bump}>再取得</button></div>}
          <div className="tablewrap" style={{maxHeight:380,overflow:"auto"}}>
            <table>
              <thead><tr>
                <th>契約番号</th><th>種類</th><th>件名</th><th>相手先</th>
                <th className="num">条件明細</th><th>期間</th><th>状態</th>
              </tr></thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id} className={r.id === selected ? "sel" : undefined}
                      tabIndex={0} aria-selected={r.id===selected}
                      onKeyDown={e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();setSelected(r.id);setCreating(null);}}}
                      onClick={() => { setSelected(r.id); setCreating(null); }} style={{ cursor: "pointer" }}>
                    <td className="code">
                      {r.parentId
                        ? <span className="faint">　└ {r.agreementNo ?? `#${r.id}`}</span>
                        : <><DirectionTag direction={r.direction} />
                           {" "}{r.agreementNo ?? <span className="faint">（番号なし）</span>}</>}
                    </td>
                    <td><KindTag kind={r.kind} /></td>
                    <td>{r.title}</td>
                    <td>{r.counterparty.name}</td>
                    <td className="num">{r.conditionCount || "—"}</td>
                    <td className="faint">
                      {r.kind === "termination"
                        ? `解除日 ${r.terminatedOn ?? "—"}`
                        : <>{r.effectiveOn ?? r.executedOn ?? "—"} 〜 {r.currentEnd ?? "終了日記録なし"}
                            {r.renewals > 0 && <span className="faint">（更新 {r.renewals}）</span>}</>}
                    </td>
                    <td><StatusTag kind="agreement" value={r.status} /></td>
                  </tr>
                ))}
                {!shown.length && (
                  <tr><td colSpan={7} className="faint">
                    {listLoading ? "読み込み中…" : listError ? "一覧を取得できませんでした" : "対象の契約がありません"}
                  </td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>}

        {selected && !a && <div className="panel panel-bd">{detailError ? <div className="alert">{detailError} <button className="btn btn-sm" onClick={bump}>再取得</button></div> : <span className="faint" role="status">読み込み中…</span>}</div>}
        {detail && a && (
          <>
            <div className="panel">
              <div className="panel-hd" style={{ gap: 8, flexWrap: "wrap" }}>
                <h2><span className="code">{a.agreementNo ?? `#${a.id}`}</span>　{a.title}</h2>
                {!!a.formerNos?.length && <span className="faint" title="番号を付け直す前の番号。検索に当たります">旧番号 <span className="code">{a.formerNos.join("・")}</span></span>}
                <KindTag kind={a.kind} />
                <DirectionTag direction={a.direction} />
                <StatusTag kind="agreement" value={a.status} />
                <span className="faint" style={{ marginLeft: "auto" }}>{onOpen ? <button className="linky" onClick={()=>onOpen("party",a.counterparty.id)}>{a.counterparty.name}</button> : a.counterparty.name}</span>
              </div>
              <div className="panel-bd stack">
                <div className="row" style={{ flexWrap: "wrap", gap: 16 }}>
                  <span><span className="faint">締結 </span>{a.executedOn ?? "—"}</span>
                  <span><span className="faint">有効 </span>{a.effectiveOn ?? "—"} 〜 <b>{a.currentEnd ?? "終了日記録なし"}</b></span>
                  <span><span className="faint">自動更新 </span>
                    {a.autoRenewal
                      ? `あり（${a.renewalMonths ? `${a.renewalMonths}か月ごと` : "当初と同じ長さ"}${a.renewalNoticeMonths ? `・${a.renewalNoticeMonths}か月前通知` : ""}）`
                      : "なし"}</span>
                  {a.renewalStoppedOn && <span><span className="faint">不更新 </span>{a.renewalStoppedOn}</span>}
                  {a.terminatedOn && <span style={{ color: "var(--out)" }}><span className="faint">解除 </span>{a.terminatedOn}</span>}
                  {a.counterpartyRefNo && <span><span className="faint">相手方番号 </span>{a.counterpartyRefNo}</span>}
                  <span className="row" style={{ gap: 4, alignItems: "center" }}><span className="faint">契約書 </span>
                    {a.sourceUrl
                      ? <><a className="linky" href={a.sourceUrl} target="_blank" rel="noreferrer">Drive で開く</a>
                          <LinkViewButton url={a.sourceUrl} title={`${a.agreementNo ?? ""} 契約書`} /></>
                      : <span className="faint">リンクなし</span>}
                    {/* 契約に付けたリンクのほか、この契約に繋がっている文書（条件書・取り込んだ契約書など）もここから。 */}
                    <button className="ct-act" title="この契約に繋がっている文書（見る・ファイルを付ける・無効にする）"
                            onClick={() => setDocsOpen(true)}>つながっている文書</button>
                    {!readOnly && (
                      <button className="ct-act" title="いまの文書を、登録済みの別の文書（署名済みの PDF・作り直した版）に差し替える"
                              onClick={() => setReplaceOf({ id: a.id, agreementNo: a.agreementNo, kind: a.kind, partyId: a.counterparty.id })}>文書を差し替え</button>
                    )}
                    {/* ライセンスの変更合意書・通知書・不更新通知・解除合意書（作成ツール（GAS）の起票と同じことを、ここから）。 */}
                    {!readOnly && ["master", "standalone", "supplement"].includes(a.kind) && a.status !== "terminated" && (a.domain === "license" || !a.domain) && a.direction !== "out" && (
                      <button className="ct-act" title="期間の延長・条件の変更・再許諾先／OEM先の追加・不更新・解除の書面を、この契約から下書きする"
                              onClick={() => setDeskOpen(true)}>変更・終了の書面を作る</button>
                    )}</span>
                  {detail.parent && (
                    <span><span className="faint">親 </span>
                      <button className="linky" onClick={() => setSelected(detail.parent!.id)}>
                        {detail.parent.agreementNo ?? `#${detail.parent.id}`} {detail.parent.title}
                      </button></span>
                  )}
                </div>

                {/* 締結の記録は文書からでも契約からでもできる（外で結んだ契約には文書が無い）。 */}
                <div className="row" style={{ flexWrap: "wrap" }}>
                  {a.status !== "executed" && a.status !== "terminated" && (
                    <DateAction label="締結を記録" disabled={readOnly}
                      onRun={(on) => act(`/agreements/${a.id}/execute`, { on }, `${a.agreementNo ?? a.title} の締結を記録しました`)} />
                  )}
                  {(a.kind === "master" || a.kind === "standalone") && (
                    <button className="btn btn-sm" disabled={readOnly}
                      onClick={() => setCreating({ partyId: a.counterparty.id, partyName: a.counterparty.name,
                                                   parentId: a.id, kind: "supplement", domain: a.domain ?? undefined })}>
                      補助文書を足す
                    </button>
                  )}
                  {a.autoRenewal && !a.renewalStoppedOn && !a.terminatedOn && (
                    <DateAction label="不更新を決めた" disabled={readOnly}
                      onRun={(on) => act(`/agreements/${a.id}/decline`, { on }, "不更新を記録しました。いまの期間は満了まで有効です")} />
                  )}
                  {/* 個別契約（条件書）：条件書だけを巻き直す。親の基本契約はそのまま。 */}
                  {a.kind === "supplement" && a.parentId && !a.terminatedOn && detail.conditions.some((c) => c.kind === "license") && (
                    <button className="btn btn-sm" disabled={readOnly}
                            title="この条件書を出し直す（基本契約はそのまま）。適用日が先なら、条件明細を適用日からの改訂として予約する"
                            onClick={() => void openTermsRepaper(a.parentId!, a.id, a.agreementNo)}>条件書を巻き直す</button>
                  )}
                  {(a.kind === "master" || a.kind === "standalone") && !a.terminatedOn && (
                    <button className="btn btn-sm" disabled={readOnly}
                            title="新しい契約を立てて、この契約を置き換える。条件書だけを出し直すこともできる（契約はそのまま）"
                            onClick={() => setRepapering(true)}>巻き直す</button>
                  )}
                  {(a.kind === "master" || a.kind === "standalone") && !a.terminatedOn && (
                    <button className="btn btn-sm danger" disabled={readOnly} onClick={() => setTerminating(true)}>解除する</button>
                  )}
                  <button className="btn btn-sm" disabled={readOnly} onClick={() => setAddingCondition((v) => !v)}>
                    {addingCondition ? "条件の登録をやめる" : "条件明細を登録する"}
                  </button>
                  {/* 基本契約（取得 IN）：商品化・映像化などの二次利用は別途合意が要る。その追加条件書をこの契約から作る。 */}
                  {(a.kind === "master" || a.kind === "standalone" || !a.kind) && a.direction !== "out" && !a.terminatedOn && onComposeContract && a.counterparty && (
                    <button className="btn btn-sm" disabled={readOnly}
                            title="商品化・映像化・ゲーム化などの二次利用と、その再許諾の条件を定める追加条件書を作る。決定すると、利用の行から条件明細ができる"
                            onClick={() => onComposeContract({ id: a.id, label: a.agreementNo ?? a.title }, a.counterparty!.id, "secondary_use_terms")}>
                      二次利用追加条件書を作る
                    </button>
                  )}
                  {/* 基本契約（許諾 OUT）：海外翻訳出版の作品追加覚書・初刷定額の請求書をこの契約から作る。 */}
                  {(a.kind === "master" || !a.kind) && a.direction === "out" && !a.terminatedOn && onComposeContract && a.counterparty && (
                    <>
                      <button className="btn btn-sm" disabled={readOnly}
                              title="ライセンス契約（海外翻訳出版）に作品を追加する覚書を作る。決定すると作品ごとに紙版・電子版の条件ができる"
                              onClick={() => onComposeContract({ id: a.id, label: a.agreementNo ?? a.title }, a.counterparty!.id, "intl_license_addendum")}>
                        作品追加覚書を作る
                      </button>
                      <button className="btn btn-sm" disabled={readOnly}
                              title="作品追加覚書の初刷定額の請求書（英文＋和文）を作る"
                              onClick={() => onComposeContract({ id: a.id, label: a.agreementNo ?? a.title }, a.counterparty!.id, "intl_license_invoice")}>
                        請求書（初刷定額）を作る
                      </button>
                    </>
                  )}
                  <span className="faint">締結の記録は、文書からでも契約からでもできます</span>
                </div>

                {/* 巻き直しのつながり（旧 → 新）。 */}
                <RepaperLinksNote agreementId={a.id} version={version} onOpen={(id) => setSelected(id)}
                                  onChanged={(msg) => { setNotice(msg); bump(); }} />
                {termsRepaper && (
                  <RepaperDialog target={termsRepaper}
                    onClose={() => setTermsRepaper(null)}
                    onDone={(msg) => { setNotice(msg); bump(); }}
                    onOpenAgreement={(id) => setSelected(id)}
                    onComposeContract={onComposeContract} />
                )}
                {repapering && (
                  <RepaperDialog target={{ id: a.id, agreementNo: a.agreementNo, title: a.title, kind: a.kind, domain: a.domain, partyId: a.counterparty.id }}
                    onClose={() => setRepapering(false)}
                    onDone={(msg) => { setNotice(msg); bump(); }}
                    onOpenAgreement={(id) => setSelected(id)}
                    onComposeContract={onComposeContract} />
                )}

                {terminating && (
                  <TerminatePanel agreement={a} conditions={detail.conditions}
                    onCancel={() => setTerminating(false)}
                    onDone={(msg) => { setTerminating(false); setNotice(msg); bump(); }} />
                )}

                {addingCondition && (() => {
                  const label = `${a.agreementNo ?? ""} ${a.title}`.trim();
                  // 既定の形。契約の種類（domain）から。種類が無い旧い契約は、載っている条件の種類か件名から推す。
                  const kinds = detail.conditions.map((c) => c.kind);
                  const looksService = a.domain === "service"
                    || (!a.domain && (kinds.some((k) => k === "service" || k === "expense" || k === "fee" || k === "late_interest") || /業務委託/.test(a.title)));
                  const looksLicenseIn = a.direction === "in"
                    && (a.domain === "license" || (!a.domain && kinds.some((k) => k === "license")));
                  const initialKind = looksService ? "service" : looksLicenseIn ? "game_in" : a.direction === "out" ? "out" : "one";
                  // 次は文書。登録した条件を選んだ状態で文書を作りに進む（戻る先はこの契約）。
                  return (
                    <ConditionEntryForm initialKind={initialKind}
                      preset={{ counterpartyId: a.counterparty.id, counterpartyName: a.counterparty.name, agreementId: a.id, agreementLabel: label,
                                direction: a.direction, kind: a.domain === "license" ? "license" : "service" }}
                      onDone={({ conditionIds, templateKey }) => {
                        setAddingCondition(false);
                        if (onCompose && conditionIds.length) { onCompose(conditionIds, { id: a.id, label: a.agreementNo ?? a.title }, templateKey); return; }
                        bump(); setNotice("条件明細を登録しました");
                      }}
                      onCancel={() => setAddingCondition(false)} />
                  );
                })()}
              </div>
            </div>

            <div className="panel">
              <div className="panel-hd">
                <h2>更新履歴</h2>
                <span className="faint">行は計算で出ます。最終行の終了日がいまの終了日</span>
              </div>
              <div className="panel-bd"><TermHistoryTable history={detail.history} /></div>
            </div>

            <div className="panel">
              <div className="panel-hd">
                <h2>記録の履歴（版）</h2>
                <span className="faint">締結日・期間・状態・親の契約などを変えるたびに版が増えます。前の版の中身は消えません</span>
              </div>
              <div className="panel-bd"><AgreementVersionsList agreementId={a.id} version={version} /></div>
            </div>

            {(detail.children.length > 0 || a.kind === "master" || a.kind === "standalone") && (
              <div className="panel">
                <div className="panel-hd">
                  <h2>この契約にぶら下がるもの</h2>
                  <span className="faint">補助文書・解除合意は枝番で並びます</span>
                </div>
                <div className="tablewrap">
                  <table>
                    <thead><tr><th>番号</th><th>種類</th><th>件名</th><th>日付</th><th>状態</th><th></th></tr></thead>
                    <tbody>
                      {detail.children.map((c) => (
                        <tr key={c.id}>
                          <td className="code">{c.agreementNo ?? `#${c.id}`}</td>
                          <td><KindTag kind={c.kind} /></td>
                          <td>{c.title}</td>
                          <td className="faint">{c.kind === "termination" ? `解除日 ${c.terminatedOn ?? "—"}` : (c.executedOn ?? c.effectiveOn ?? "—")}</td>
                          <td><StatusTag kind="agreement" value={c.status} /></td>
                          <td><button className="btn btn-sm" onClick={() => setSelected(c.id)}>開く</button></td>
                        </tr>
                      ))}
                      {!detail.children.length && (
                        <tr><td colSpan={6} className="faint">まだありません。覚書や解除合意はここに増えます</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {detail.works.length > 0 && (
              <div className="panel">
                <div className="panel-hd">
                  <h2>及ぶ作品 {detail.works.length}</h2>
                  <span className="faint">契約は作品を直接持ちません。条件明細がどの作品を指しているかで決まります</span>
                </div>
                <div className="panel-bd">
                  <div className="chips">
                    {detail.works.map((w) => (
                      <button key={w.id} type="button" className="tag accent"
                              onClick={() => onOpen?.("work", w.id)} title={w.code ?? undefined}>
                        {w.title}
                        <span className="faint" style={{ marginLeft: 4 }}>
                          条件 {w.activeCount}{w.conditionCount !== w.activeCount && `／${w.conditionCount}`}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            <div className="panel">
              <div className="panel-hd">
                <h2>条件明細</h2>
                <span className="faint">この契約の条件・金額・料率</span>
                {!readOnly && onCompose && <button className="btn btn-sm primary" disabled={!composeIds.length} onClick={()=>onCompose(composeIds,{id:a.id,label:a.agreementNo??a.title},null)}>選択 {composeIds.length} 件で文書を作る</button>}
              </div>
              <div className="tablewrap">
                <table>
                  <thead><tr>
                    {!readOnly&&onCompose&&<th>選択</th>}<th>番号</th><th>作品</th><th>名称</th><th>種類</th><th>条件</th>
                    <th>期間</th><th>状態</th><th></th>
                  </tr></thead>
                  <tbody>
                    {detail.conditions.map((line) => (
                      <tr key={line.id}>
                        {!readOnly && onCompose && <td><input type="checkbox" aria-label={`文書に載せる ${line.conditionNo??line.name}`} checked={composePicked.includes(line.id)} disabled={line.status==="void"||line.status==="superseded"} onChange={e=>setComposePicked(prev=>e.target.checked?[...new Set([...prev,line.id])]:prev.filter(id=>id!==line.id))}/></td>}
                        <td className="code">{line.conditionNo ?? `#${line.id}`}</td>
                        <td>{line.work ? <>{line.work.title}{line.work.part && <span className="faint" style={{ marginLeft: 4 }}>{line.work.part}</span>}</>
                                       : <span className="faint">作品なし</span>}</td>
                        <td>{line.name}</td>
                        <td>{COND_KIND_LABEL[line.kind] ?? line.kind}</td>
                        <td className="faint">{terms(line)}</td>
                        <td className="faint">{line.termStart ?? "—"}{line.termEnd ? ` 〜 ${line.termEnd}` : " 〜 期限なし"}</td>
                        <td><StatusTag kind="condition" value={line.status} /></td>
                        <td>{onOpen && <button className="btn btn-sm" onClick={() => onOpen("condition", line.id)}>開く</button>}</td>
                      </tr>
                    ))}
                    {!detail.conditions.length && (
                      <tr><td colSpan={!readOnly&&onCompose?9:8} className="faint">
                        {a.kind === "document"
                          ? "文書だけの契約です。条件明細は持ちません"
                          : "この契約にはまだ条件明細がありません。上の「条件明細を登録する」から登録できます"}
                      </td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* 地位承継（3 社契約）：相手方を発効日で切り替える。基本契約・単体契約だけ（個別契約は親と一緒に移る）。 */}
            {(a.kind === "master" || a.kind === "standalone") && (
              <Successions agreementId={a.id} counterpartyName={a.counterparty.name} onOpen={onOpen} onChanged={bump} />
            )}

            <Relations kind="agreement" id={a.id} reloadKey={version} onOpen={onOpen} onChanged={bump} />
            {docsOpen && (
              <AgreementDocsDialog agreementId={a.id} title={a.agreementNo ?? `#${a.id}`} onChanged={() => bump()}
                onClose={() => setDocsOpen(false)}
                onReplace={readOnly ? undefined : (oldId) => { setDocsOpen(false);
                  setReplaceOf({ id: a.id, agreementNo: a.agreementNo, kind: a.kind, partyId: a.counterparty.id, oldId }); }}
                onOpenDocument={(id) => { setDocsOpen(false); onOpen?.("document", id); }} />
            )}
            {deskOpen && a && <LicenseDeskDialog agreementId={a.id} onClose={() => setDeskOpen(false)}
                                               onMade={(id) => { setDeskOpen(false); onOpen?.("document", id); }} />}
            {replaceOf && <ReplaceDocDialog target={replaceOf} onDone={() => bump()} onClose={() => setReplaceOf(null)} />}
          </>
        )}
      </div>
    </section></ReadOnlyContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// 登録
// ---------------------------------------------------------------------------

/** 契約書のファイルを一緒に上げるときの文書の種別（番号は契約番号を使うので、種別は表示と既定の番号用）。 */
function documentKindFor(kind: AgreementKind, domain: AgreementDomain, title: string): string {
  if (kind === "document") return /秘密保持|NDA/i.test(title) ? "秘密保持契約書" : "覚書";
  if (kind === "supplement" || kind === "termination") return "覚書";
  return ({ service: "業務委託契約書", license: "利用許諾契約書", hybrid: "業務委託・利用許諾契約書", sale: "売買契約書", other: "覚書" } as const)[domain];
}

/** 契約と一緒に上げた契約書（文書）。sign なら続けてクラウドサインへ進む。 */
export interface CreatedFile { id: number; documentNo: string; sign: boolean }

export function AgreementCreate({ preset, onDone, onCancel, withFile = false }: {
  preset: CreatePreset;
  /** thenConditions：続けて条件明細の登録欄を開く（条件明細がぶら下がる契約のとき）。file：一緒に上げた契約書。 */
  onDone: (id: number, agreementNo: string | null, thenConditions: boolean, file?: CreatedFile | null, fileError?: string) => void;
  onCancel: () => void;
  /**
   * 契約書のファイル（PDF）を一緒に上げる欄を出す（作業台から）。上げた文書は契約に繋がり、文書番号は契約番号と同じ。
   * 「そのままクラウドサインで送る」を付けると、登録のあと署名者の入力へ進む（呼んだ側が開く）。
   */
  withFile?: boolean;
}) {
  const [file, setFile] = useState<File | null>(null);
  const sign = useSignReady(withFile);
  const [signAfter, setSignAfter] = useState(true);
  const signOn = Boolean(file) && sign.canSign && signAfter;
  const [partyId, setPartyId] = useState(preset.partyId ? String(preset.partyId) : "");
  /** none は向きなし（文書だけの契約のときだけ。NDA・覚書など）。 */
  const [direction, setDirection] = useState<"in" | "out" | "none">(preset.direction ?? "in");
  const [domain, setDomain] = useState<AgreementDomain>(preset.domain ?? "service");
  const [title, setTitle] = useState("");
  const [executedOn, setExecutedOn] = useState("");
  const [effectiveOn, setEffectiveOn] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [autoRenewal, setAutoRenewal] = useState(false);
  const [renewalMonths, setRenewalMonths] = useState("");
  const [noticeMonths, setNoticeMonths] = useState("");
  const [refNo, setRefNo] = useState("");
  /** 外部で付けた契約番号（移行前の紙の契約）。空ならシステムが採番する。 */
  const [externalNo, setExternalNo] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  /** 「条件明細がぶら下がりますか」。null はまだ答えていない。 */
  const [hasConditions, setHasConditions] = useState<boolean | null>(preset.kind ? true : null);
  const [kind, setKind] = useState<AgreementKind>(preset.kind ?? "master");
  const [parents, setParents] = useState<AgreementRow[]>([]);
  const [parentId, setParentId] = useState(preset.parentId ? String(preset.parentId) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * まだ締結していない（番号だけ取って、これから契約書を送る）。締結日を求めず、交渉中で登録する。
   * 締結したら、契約の「編集」で締結日を入れる。
   */
  const [unsigned, setUnsigned] = useState(false);

  // 相手先が決まったら、その相手の基本契約・単体契約を親の候補に出す。
  useEffect(() => {
    if (!partyId) { setParents([]); return; }
    api.get<{ agreements: AgreementRow[] }>(`/agreements?partyId=${partyId}`)
      .then((r) => setParents(r.agreements.filter((x) => x.kind === "master" || x.kind === "standalone")))
      .catch(() => setParents([]));
  }, [partyId]);

  const parent = parents.find((p) => String(p.id) === parentId) ?? null;
  // 個別契約は親に合わせる（種別・向き）。親がライセンスなのに初期値の業務委託のまま登録されないように。
  useEffect(() => {
    if (!parent) return;
    if (parent.domain) setDomain(parent.domain);
    if (parent.direction === "in" || parent.direction === "out") setDirection(parent.direction);
  }, [parent?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 一緒に載せる既存の条件明細（個別契約・単体契約のとき。登録のあと載せる）。 */
  const [attach, setAttach] = useState<Array<{ id: number; code: string | null; label: string }>>([]);
  const [condQ, setCondQ] = useState("");
  const condQuery = useDebounced(condQ, 250);
  const [condHits, setCondHits] = useState<Array<{ id: number; code: string | null; label: string; note: string | null; work: string | null; blocked: string | null }>>([]);
  const effectiveKind: AgreementKind = hasConditions === false ? "document" : kind;
  /** 向きなしにできるのは文書だけの契約（条件明細を持たない）。 */
  const directionOk = direction !== "none" || effectiveKind === "document";
  const ready = partyId && title.trim() && (executedOn || unsigned) && hasConditions !== null
    && (effectiveKind !== "supplement" || parentId) && directionOk;
  const canAttach = effectiveKind === "supplement" || effectiveKind === "standalone";
  /** 登録される番号。自社の契約番号を入れたらその番号（入れた番号が優先される）。 */
  const numberPreview = externalNo.trim() || previewNumber(effectiveKind, domain, effectiveKind === "supplement" ? parent : null);
  useEffect(() => {
    if (!canAttach || !partyId) { setCondHits([]); return; }
    let alive = true;
    const qs = new URLSearchParams({ type: "condition", partyId: String(partyId) });
    if (condQuery.trim()) qs.set("q", condQuery.trim());
    api.get<{ items: Array<{ id: number; code: string | null; label: string; note: string | null; work: string | null; blocked: string | null }> }>(`/agreement-map/search?${qs}`)
      .then((r) => { if (alive) setCondHits(r.items.filter((x) => !x.blocked).slice(0, 30)); })
      .catch(() => { if (alive) setCondHits([]); });
    return () => { alive = false; };
  }, [canAttach, partyId, condQuery]);

  async function submit(thenConditions: boolean) {
    setBusy(true); setError(null);
    try {
      const made = await api.post<{ id: number; agreementNo: string | null }>("/agreements", {
        counterpartyId: Number(partyId), direction: direction === "none" ? null : direction, kind: effectiveKind,
        domain: effectiveKind === "document" ? null : domain,
        parentId: effectiveKind === "supplement" ? Number(parentId) : null,
        title: title.trim(), executedOn: unsigned ? null : executedOn, status: unsigned ? "negotiating" : "executed",
        effectiveOn: effectiveOn || (unsigned ? null : executedOn), expiresOn: expiresOn || null,
        autoRenewal, renewalMonths: renewalMonths ? Number(renewalMonths) : null,
        renewalNoticeMonths: noticeMonths ? Number(noticeMonths) : null,
        counterpartyRefNo: refNo || null, sourceUrl: sourceUrl || null,
        agreementNo: externalNo.trim() || null
      });
      // 契約書のファイルを一緒に上げる。番号は契約番号をそのまま使う（契約書に書く番号と 1 つにする）。
      let uploaded: CreatedFile | null = null;
      if (withFile && file) {
        const params = new URLSearchParams({
          title: title.trim(), documentKind: documentKindFor(effectiveKind, domain, title),
          agreementId: String(made.id), filename: file.name, inbound: "0", sameNoAsAgreement: "1"
        });
        if (!unsigned && executedOn) params.set("receivedOn", executedOn);
        try {
          const doc = await api.postRaw<{ id: number; documentNo: string }>(`/documents/import?${params}`, file, file.type || "application/pdf");
          uploaded = { id: doc.id, documentNo: doc.documentNo, sign: signOn };
        } catch (e) {
          // 契約はもうできている。ファイルだけ失敗したことを伝え、契約の「文書」から上げ直してもらう。
          onDone(made.id, made.agreementNo, false, null,
            `契約 ${made.agreementNo ?? `#${made.id}`} は登録しましたが、契約書のファイルを上げられませんでした（${(e as ApiError).message}）。下の欄から上げ直してください`);
          return;
        }
      }
      // 選んだ既存の条件明細をこの契約に載せる（ほかの契約に載っていれば付け替え）。
      if (canAttach && attach.length) {
        try {
          await api.post("/agreement-map/conditions/assign", { conditionIds: attach.map((c) => c.id), agreementId: made.id });
        } catch (e) {
          onDone(made.id, made.agreementNo, false, uploaded,
            `契約 ${made.agreementNo ?? `#${made.id}`} は登録しましたが、条件明細を載せられませんでした（${(e as ApiError).message}）。取引先⇔基本契約の表から載せてください`);
          return;
        }
      }
      // 条件明細がぶら下がらない契約（文書だけ）には、続けて登録する欄が無い。
      onDone(made.id, made.agreementNo, thenConditions && effectiveKind !== "document", uploaded);
    } catch (e) { setError((e as ApiError).message); }
    finally { setBusy(false); }
  }

  return (
    <div className="panel">
      <div className="panel-hd">
        <h2>{preset.kind === "supplement" ? "補助文書の登録" : "契約の登録"}</h2>
        <span className="faint">必須は 種類・相手先・件名・締結日（まだ締結していなければ不要）</span>
      </div>
      <div className="panel-bd stack">
        {error && <div className="alert">{error}</div>}
        {preset.kind !== "supplement" && (
          <div className="fld">
            <span>種類 <em>必須</em></span>
            <div className="chips" role="radiogroup" aria-label="契約の種類">
              {([["master", "基本契約", "器を作る。条件は個別契約・発注書から付く"],
                 ["supplement", "個別契約（基本契約の下）", "条件書・覚書・変更合意。基本契約の下で条件を定める"],
                 ["standalone", "単体契約", "基本契約なしで、この 1 通が金額・期間まで定める"],
                 ["document", "文書だけ", "NDA・覚書など。条件明細がぶら下がらない（番号は振らない）"]] as const).map(([k, label, help]) => {
                const on = k === "document" ? hasConditions === false : hasConditions === true && kind === k;
                return (
                  <button key={k} type="button" className="chip" aria-pressed={on} title={help}
                          onClick={() => { if (k === "document") setHasConditions(false); else { setHasConditions(true); setKind(k); } }}>{label}</button>
                );
              })}
            </div>
            {hasConditions === true && kind === "supplement" && (
              <span className="row" style={{ gap: 6, marginTop: 4, flexWrap: "wrap" }}>
                <select value={parentId} onChange={(e) => setParentId(e.target.value)} aria-label="親の契約">
                  <option value="">親の基本契約を選ぶ（必須）</option>
                  {parents.map((p) => <option key={p.id} value={p.id}>{p.agreementNo ?? `#${p.id}`} {p.title}</option>)}
                </select>
                {!partyId ? <span className="faint">先に相手先を選んでください</span>
                  : !parents.length ? <span className="faint">この相手には基本契約・単体契約がありません</span>
                  : parent ? <small className="faint">種別・向きは親に合わせました（{parent.domain ? DOMAIN_OPTIONS.find(([v]) => v === parent.domain)?.[1] : "種別なし"}・{parent.direction === "out" ? "OUT" : "IN"}）</small> : null}
              </span>
            )}
            {hasConditions === null && <small className="faint">どれかを選んでください</small>}
          </div>
        )}
        <div className="grid4">
          <label className="fld"><span>相手先 <em>必須</em></span>
            {preset.partyId && preset.partyName
              ? <b style={{ paddingTop: 6 }}>{preset.partyName}</b>
              : <SearchSelect value={partyId} onChange={(v) => setPartyId(v)} search={searchParties}
                              placeholder="取引先名・コードで探す" />}
            <small>無ければ「取引先・担当」で登録してから</small>
          </label>
          <label className="fld"><span>向き <em>必須</em></span>
            <select value={direction} onChange={(e) => setDirection(e.target.value as "in" | "out" | "none")}>
              <option value="in">IN 取得（費用側）</option><option value="out">OUT 許諾（収入側）</option>
              <option value="none">向きなし（その他：NDA・覚書など）</option>
            </select>
            {direction === "none" && (directionOk
              ? <small>お金の流れの無い契約。条件明細は載せられません</small>
              : <small className="bad">向きなしにできるのは、種類が「文書だけ」の契約だけです</small>)}
          </label>
          {/* 種別は、条件明細がぶら下がる契約（基本契約・単体契約）の番号の頭を決めるだけ。
              NDA・覚書のように文書として登録するだけの契約には要らないので、問わない。 */}
          {effectiveKind === "document" ? (
            <label className="fld"><span>種別</span>
              <span className="faint" style={{ padding: "6px 0" }}>問いません（文書として登録するだけ。NDA・覚書・念書など）</span></label>
          ) : (
            <label className="fld"><span>種別 <em>必須</em></span>
              <select value={domain} onChange={(e) => setDomain(e.target.value as AgreementDomain)}>
                {DOMAIN_OPTIONS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
              </select><small>番号の頭が決まる（SVC／LIC／SAL／OTH、単体は ISA／ILT／ISL／IOT）。NDA など条件の無い契約は種類で「文書だけ」</small></label>
          )}
          <label className="fld"><span>件名 <em>必須</em></span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="業務委託基本契約・秘密保持契約書 など" /></label>
        </div>
        <div className="grid4">
          <label className="fld"><span>締結日 {!unsigned && <em>必須</em>}</span>
            <input type="date" value={unsigned ? "" : executedOn} disabled={unsigned} onChange={(e) => setExecutedOn(e.target.value)} />
            <label className="row" style={{ gap: 4, marginTop: 4 }}>
              <input type="checkbox" checked={unsigned} onChange={(e) => setUnsigned(e.target.checked)} />
              <small>まだ締結していない（番号だけ取って、これから契約書を送る）</small>
            </label>
            {unsigned && <small>交渉中で登録します。締結したら「編集」で締結日を入れてください</small>}</label>
          <label className="fld"><span>有効期間</span>
            <span className="row" style={{ gap: 6 }}>
              <input type="date" value={effectiveOn} onChange={(e) => setEffectiveOn(e.target.value)} />
              <span className="faint">〜</span>
              <input type="date" value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} />
            </span><small>開始が空なら締結日。終了が空なら期限なし</small></label>
          <label className="fld"><span>自動更新</span>
            <select value={autoRenewal ? "1" : ""} onChange={(e) => setAutoRenewal(e.target.value === "1")}>
              <option value="">なし</option><option value="1">あり</option>
            </select>
            {autoRenewal && (
              <span className="row" style={{ gap: 6, marginTop: 4 }}>
                <input value={renewalMonths} onChange={(e) => setRenewalMonths(e.target.value)} placeholder="更新期間（か月）" style={{ width: 130 }} />
                <input value={noticeMonths} onChange={(e) => setNoticeMonths(e.target.value)} placeholder="通知（か月前）" style={{ width: 120 }} />
              </span>
            )}
            <small>{autoRenewal ? "更新期間が空なら当初の期間と同じ長さ" : "終了日が来たら満了"}</small></label>
          <label className="fld"><span>相手方の契約番号</span>
            <input value={refNo} onChange={(e) => setRefNo(e.target.value)} placeholder="相手が付けた番号があれば" /></label>
          <label className="fld"><span>自社の契約番号</span>
            <input value={externalNo} onChange={(e) => setExternalNo(e.target.value)}
              placeholder="空ならシステムが採番（例：ATT-2026-00069・ARC-PUBT-2026-0026）" />
            <small>登録される番号：<span className="code">{numberPreview}</span>{externalNo.trim() ? "（入れた番号）" : "（自動）"}</small></label>
        </div>
        {withFile && (
          <div className="stack" style={{ gap: 4 }}>
            <label className="fld"><span>契約書のファイル（PDF）</span>
              <input type="file" accept=".pdf,.png,.jpg,.jpeg,.doc,.docx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
              <small>上げると契約に繋がった文書になります。文書番号は契約番号と同じ。あとから契約の行の「文書」でも上げられます</small></label>
            {file && sign.canSign && <SignAfterField checked={signAfter} onChange={setSignAfter} />}
          </div>
        )}
        <label className="fld"><span>契約書（Drive）</span>
          <input value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} placeholder="https://drive.google.com/…" />
          <small>現物は Drive に置く。ここにはリンクだけ</small></label>

        {preset.kind === "supplement" && (
          <div className="note">親：<span className="code">{parent?.agreementNo ?? preset.parentId}</span>　番号は <span className="code">{numberPreview}</span></div>
        )}

        {canAttach && (
          <div className="fld">
            <span>載せる条件明細（任意。既にある条件明細をこの契約に載せる）</span>
            <input className="inline-input" type="search" value={condQ} onChange={(e) => setCondQ(e.target.value)}
                   placeholder={partyId ? "条件番号・作品・条件名で探す" : "先に相手先を選んでください"} disabled={!partyId} />
            {attach.length > 0 && (
              <div className="row" style={{ gap: 4, flexWrap: "wrap", marginTop: 4 }}>
                {attach.map((c) => (
                  <span key={c.id} className="tag">{c.code ?? `#${c.id}`} {c.label}
                    <button className="linky" style={{ marginLeft: 4 }} aria-label="外す" onClick={() => setAttach((x) => x.filter((y) => y.id !== c.id))}>×</button></span>
                ))}
              </div>
            )}
            {condHits.length > 0 && (
              <div className="ct-pick" style={{ maxHeight: 180, marginTop: 4 }}>
                {condHits.map((h) => {
                  const on = attach.some((a) => a.id === h.id);
                  return (
                  <label key={h.id} className={`ct-pick-row${on ? " on" : ""}`}>
                    <input type="checkbox" checked={on}
                           onChange={() => setAttach((x) => (on ? x.filter((y) => y.id !== h.id) : [...x, { id: h.id, code: h.code, label: h.label }]))} />
                    <span className="ct-pick-main"><span><span className="code">{h.code}</span> {h.label}</span>
                      <span className="faint">{[h.work, h.note].filter(Boolean).join("・")}</span></span>
                  </label>
                  );
                })}
              </div>
            )}
            <small>ほかの契約に載っている条件明細は、この契約に付け替えます</small>
          </div>
        )}

        <div className="row" style={{ flexWrap: "wrap" }}>
          <button className="btn primary" disabled={!ready || busy} onClick={() => void submit(false)}>
            {busy ? "登録しています…"
              : withFile ? (signOn ? "登録して、クラウドサインへ進む" : file ? "契約と契約書を登録する" : "登録する")
              : attach.length ? `登録して、条件明細 ${attach.length} 本を載せる` : "登録する"}
          </button>
          {!withFile && effectiveKind !== "document" && (
            <button className="btn" disabled={!ready || busy} onClick={() => void submit(true)}>登録して、新しい条件明細を登録する</button>
          )}
          <button className="btn" onClick={onCancel}>やめる</button>
          {!ready && <span className="faint">種類・相手先・件名・締結日（まだ締結していなければ印を付ける）{effectiveKind === "supplement" ? "・親の基本契約" : ""}を入れると登録できます</span>}
        </div>
      </div>
    </div>
  );
}

/** 日付を 1 つ聞いてから走る小さなボタン（締結を記録・不更新）。 */
function DateAction({ label, onRun, disabled }: { label: string; onRun: (on: string) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [on, setOn] = useState(new Date().toISOString().slice(0, 10));
  if (!open) return <button className="btn btn-sm" disabled={disabled} onClick={() => setOpen(true)}>{label}</button>;
  return (
    <span className="row" style={{ gap: 6 }}>
      <span className="faint">{label}：</span>
      <input type="date" value={on} onChange={(e) => setOn(e.target.value)} />
      <button className="btn btn-sm primary" disabled={!on} onClick={() => { setOpen(false); onRun(on); }}>記録</button>
      <button className="btn btn-sm" onClick={() => setOpen(false)}>やめる</button>
    </span>
  );
}

// ---------------------------------------------------------------------------
// 解除
// ---------------------------------------------------------------------------

function TerminatePanel({ agreement, conditions, onCancel, onDone }: {
  agreement: AgreementRow; conditions: LineRow[];
  onCancel: () => void; onDone: (message: string) => void;
}) {
  const [on, setOn] = useState(new Date().toISOString().slice(0, 10));
  const [scope, setScope] = useState<"whole" | "conditions">("whole");
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [sourceUrl, setSourceUrl] = useState("");
  const [reason, setReason] = useState("");
  const [plan, setPlan] = useState<{ lines: TerminatePlanLine[]; warnings: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = conditions.filter((c) => c.status === "active");

  // 日付・範囲が変わるたびに下見を引き直す。押す前に何が起きるかを見せる。
  useEffect(() => {
    if (!on || (scope === "conditions" && !picked.size)) { setPlan(null); return; }
    let live = true;
    api.post<{ lines: TerminatePlanLine[]; warnings: string[] }>(`/agreements/${agreement.id}/terminate/preview`,
      { on, scope, conditionIds: [...picked] })
      .then((p) => { if (live) { setPlan(p); setError(null); } })
      .catch((e: ApiError) => { if (live) { setPlan(null); setError(e.message); } });
    return () => { live = false; };
  }, [on, scope, [...picked].join(","), agreement.id]);

  async function run() {
    if (!window.confirm(`${on} で解除します。条件・紙・支払は消しませんが、解除日より後の予定は取り消します。進めますか。`)) return;
    setBusy(true); setError(null);
    try {
      const r = await api.post<{ terminationNo: string | null; conditions: number; schedulesRemoved: number }>(
        `/agreements/${agreement.id}/terminate`, { on, scope, conditionIds: [...picked], reason, sourceUrl: sourceUrl || null });
      onDone(`解除しました（${r.terminationNo ?? "解除合意"}）。条件 ${r.conditions} 本を ${on} で終え、予定 ${r.schedulesRemoved} 回を取り消しました`);
    } catch (e) { setError((e as ApiError).message); }
    finally { setBusy(false); }
  }

  return (
    <div className="panel" style={{ borderColor: "var(--out)" }}>
      <div className="panel-hd"><h2>解除します</h2><span className="faint">{agreement.agreementNo ?? `#${agreement.id}`} {agreement.title}</span></div>
      <div className="panel-bd stack">
        <div className="note">解除は「ここで終わる」と日付を置く処理です。条件・紙・支払は消しません。番号も戻りません。</div>
        {error && <div className="alert">{error}</div>}
        <div className="grid4">
          <label className="fld"><span>解除日 <em>必須</em></span>
            <input type="date" value={on} onChange={(e) => setOn(e.target.value)} /></label>
          <label className="fld"><span>範囲 <em>必須</em></span>
            <select value={scope} onChange={(e) => setScope(e.target.value as "whole" | "conditions")}>
              <option value="whole">契約ごと終える（契約の状態を「解除」に）</option>
              <option value="conditions">一部の条件だけ終える（契約は締結済みのまま）</option>
            </select></label>
          <label className="fld"><span>解除合意書（Drive）</span>
            <input value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} placeholder="https://drive.google.com/…" /></label>
          <label className="fld"><span>番号</span><span className="code" style={{ paddingTop: 6 }}>{agreement.agreementNo ?? `#${agreement.id}`}-Tnn</span></label>
        </div>

        {scope === "conditions" && (
          <div className="stack" style={{ gap: 4 }}>
            <span className="faint">終える条件を選ぶ</span>
            {active.map((c) => (
              <label key={c.id} className="row" style={{ gap: 6 }}>
                <input type="checkbox" checked={picked.has(c.id)}
                  onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(c.id); else n.delete(c.id); return n; })} />
                <span className="code">{c.conditionNo ?? `#${c.id}`}</span> {c.name}
              </label>
            ))}
            {!active.length && <span className="faint">有効な条件がありません</span>}
          </div>
        )}

        {plan && (
          <>
            <div className="tablewrap"><table>
              <thead><tr><th>条件</th><th>いまの終了日</th><th>解除後</th><th className="num">取り消す予定</th><th className="num">残す実績・支払</th></tr></thead>
              <tbody>
                {plan.lines.map((l) => (
                  <tr key={l.conditionId}>
                    <td><span className="code">{l.conditionNo ?? `#${l.conditionId}`}</span> {l.name}</td>
                    <td className="code">{l.currentEnd ?? "終了日記録なし"}</td>
                    <td className="code"><b>{l.newEnd}</b></td>
                    <td className="num">{l.schedulesToRemove ? <b>{l.schedulesToRemove} 回</b> : "—"}</td>
                    <td className="num">実績 {l.events}／未払 {l.unpaidPayments}</td>
                  </tr>
                ))}
                {!plan.lines.length && <tr><td colSpan={5} className="faint">終える条件がありません（契約の状態だけ変わります）</td></tr>}
              </tbody>
            </table></div>
            {plan.warnings.map((w, i) => <div key={i} className="note warn">{w}</div>)}
          </>
        )}

        <label className="fld"><span>理由 <em>必須</em></span>
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="例：受託者の都合により 9 月末で終了（解除合意書のとおり）" />
          <small>監査に残ります</small></label>
        <div className="row">
          <button className="btn" onClick={onCancel}>やめる</button>
          <button className="btn danger" disabled={busy || !plan || !reason.trim()} onClick={() => void run()}>
            {busy ? "解除しています…" : "解除する"}
          </button>
        </div>
      </div>
    </div>
  );
}
