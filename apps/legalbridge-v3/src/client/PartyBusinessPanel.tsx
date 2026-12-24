import { useEffect, useState, type ReactNode } from "react";
import { api, money } from "./api.js";
import { DirectionTag, StatusTag } from "./labels.js";
import { KIND_LABEL } from "./AgreementsWorkspace.js";
import { ListSearch } from "./ListTools.js";
import { conditionAmountLabel } from "./ConditionLabel.js";
import { pushHash } from "./route.js";
import { paymentNet, paymentTotals } from "./PaymentReview.js";
import { AGREEMENT_REVIEW, agreementMatches, groupPartyWorks, todayTokyo, type AgreementReview } from "./PartyReview.js";
import type { EntityKind } from "./Relations.js";
import type { AgreementRow } from "../server/agreements/service.js";
import type { ConditionSummary } from "../server/core/model.js";
import type { OrderSummary } from "../server/orders/service.js";
import type { PaymentRow } from "../server/payments/service.js";
import type { DocumentSummary } from "../server/documents/repository.js";

export const PARTY_PANES = [
  ["contracts","契約"], ["works","関連作品・条件"], ["orders","発注"],
  ["payments","支払・入金"], ["documents","関連文書"], ["profile","取引先情報"]
] as const;
export type PartyPane = typeof PARTY_PANES[number][0];
type Open = (kind: EntityKind, id: number) => void;

function Link({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return <button type="button" className="linky" onClick={onClick}>{children}</button>;
}
function ScopedRows<T>({ title, path, field, cap, children }: {
  title: string; path: string; field?: string; cap: number; children: (rows: T[]) => ReactNode;
}) {
  const [rows,setRows] = useState<T[] | null>(null);
  const [error,setError] = useState<string | null>(null);
  const [retry,setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setRows(null); setError(null);
    api.get<T[] | Record<string,T[]>>(path).then(r => {
      if (!active) return;
      const result = field ? (r as Record<string,T[]>)[field] : r;
      if (!Array.isArray(result)) throw new Error("一覧の形式が不正です");
      setRows(result);
    }).catch(e => { if (active) setError(e.message ?? String(e)); });
    return () => { active = false; };
  }, [path, field, retry]);
  return <div className="panel">
    <div className="panel-hd"><h2>{title}</h2>{rows && <span className="faint">取得 {rows.length} 件</span>}</div>
    {error ? <div className="panel-bd"><div className="alert">{error} <button className="btn btn-sm" onClick={() => setRetry(n=>n+1)}>再取得</button></div></div>
      : rows === null ? <div className="panel-bd faint" role="status">読み込み中…</div>
      : <>{rows.length >= cap && <div className="panel-bd"><div className="note warn">取得上限 {cap} 件に達しました。表示・検索・集計は取得範囲内です。</div></div>}{children(rows)}</>}
  </div>;
}
function Table<T extends { id: number }>({ rows, headers, render, search, label = "記録", controls }: {
  rows: T[]; headers: string[]; render: (r: T) => ReactNode; search: (r: T) => string; label?: string; controls?: ReactNode;
}) {
  const [q,setQ] = useState(""); const [limit,setLimit] = useState(30);
  const shown = rows.filter(r=>search(r).toLocaleLowerCase().includes(q.trim().toLocaleLowerCase()));
  return <>
    <div className="panel-bd row" style={{flexWrap:"wrap",gap:8}}>
      {controls}
      <div style={{flex:"1 1 180px",maxWidth:320,minWidth:0}}><ListSearch value={q} onChange={v=>{setQ(v);setLimit(30);}} placeholder="番号・名称など" label={label+"を絞り込む"}/></div>
      <span className="faint">{shown.length} 件{shown.length > limit ? `（先頭 ${limit} 件）` : ""}</span>
    </div>
    <div className="tablewrap" role="region" aria-label={label+"一覧（横スクロール可）"} tabIndex={0}><table style={{minWidth:680}}><thead><tr>{headers.map(h=><th key={h}>{h}</th>)}</tr></thead>
      <tbody>{shown.slice(0,limit).map(r=><tr key={r.id}>{render(r)}</tr>)}
      {!shown.length && <tr><td colSpan={headers.length} className="faint">{q ? "一致する記録がありません" : "対象の記録がありません"}</td></tr>}</tbody>
    </table></div>
    {shown.length > limit && <div className="panel-bd"><button className="btn btn-sm" onClick={()=>setLimit(n=>n+30)}>さらに30件表示</button></div>}
  </>;
}
const origin = (p: { id:number;name:string } | null, id:number) => p && p.id !== id ? p.name : "—";
const agLabel = (a: {id:number;agreementNo:string|null}) => a.agreementNo ?? `#${a.id}`;
const docPhase: Record<string,string> = { draft:"下書き",decided:"決定",sent:"送信済",superseded:"旧版",void:"無効" };
const orderState: Record<string,string> = { drafting:"下書き",active:"発注中",closed:"完了",void:"無効" };
function Contracts({ rows, open, partyId }: { rows: AgreementRow[]; open: Open; partyId:number }) {
  const [review,setReview] = useState<AgreementReview>("all");
  const [kind,setKind] = useState("all");
  const indexed = new Map(rows.map(a=>[a.id,a]));
  const shown = rows.filter(a=>(kind==="all"||a.kind===kind)&&agreementMatches(a,review,todayTokyo()));
  return <>
    <div className="panel-bd row" style={{flexWrap:"wrap"}}>
      {Object.entries({all:"全種類",...KIND_LABEL}).map(([k,l])=><button key={k} className="chip" aria-pressed={kind===k} onClick={()=>setKind(k)}>{l}</button>)}
      <button className="btn btn-sm" onClick={()=>pushHash(`#/agreement-map/${partyId}`)}>契約マップ</button>
    </div>
    <Table key={kind+review} rows={shown} label="契約" headers={["契約番号・件名","種類／状態","親契約","記録終了日","条件／文書","旧取引先等"]}
      controls={<label className="row">期間・締結の点検 <select value={review} onChange={e=>setReview(e.target.value as AgreementReview)}>{AGREEMENT_REVIEW.map(r=><option key={r.key} value={r.key}>{r.label}</option>)}</select></label>}
      search={a=>[a.agreementNo,a.title,a.counterparty.name,...(a.formerNos??[])].join(" ")}
      render={a=><><td><Link onClick={()=>open("agreement",a.id)}>{agLabel(a)}　{a.title}</Link><div><DirectionTag direction={a.direction}/></div></td>
        <td>{KIND_LABEL[a.kind]}<div><StatusTag kind="agreement" value={a.status}/></div></td>
        <td>{a.parentId ? <Link onClick={()=>open("agreement",a.parentId!)}>{indexed.get(a.parentId)?.agreementNo ?? `#${a.parentId}`}</Link> : "—"}</td>
        <td>{a.currentEnd??"記録なし"}{a.autoRenewal&&<div className="faint">自動更新あり</div>}</td><td>{a.conditionCount} / {a.documentCount}</td><td>{origin(a.counterparty,partyId)}</td></>}/>
    <div className="panel-bd faint">終了日は台帳・更新履歴の記録です。更新通知期限や法的効力を判定するものではありません。</div>
  </>;
}
function Works({rows,open,partyId}:{rows:ConditionSummary[];open:Open;partyId:number}) {
  const grouped = groupPartyWorks(rows);
  return <>
    <div className="panel-bd"><b>関連作品 {grouped.works.length} 件</b><span className="faint">　作品未紐付けの条件 {grouped.unassigned.length} 件（取得範囲）</span></div>
    <Table rows={[...grouped.works.flatMap(g=>g.conditions),...grouped.unassigned]} label="取引条件" headers={["作品","条件明細","契約／基本契約","対価","状態","旧取引先等"]}
      search={c=>[c.work?.title,c.conditionNo,c.name,c.agreement?.agreementNo,c.master?.agreementNo,c.counterparty?.name].join(" ")}
      render={c=><><td>{c.work ? <Link onClick={()=>open("work",c.work!.id)}>{c.work.title}</Link> : "未紐付け"}</td>
        <td><Link onClick={()=>open("condition",c.id)}>{c.conditionNo??`#${c.id}`}　{c.name}</Link><div><DirectionTag direction={c.direction}/></div></td>
        <td>{c.agreement ? <Link onClick={()=>open("agreement",c.agreement!.id)}>{agLabel(c.agreement)}</Link> : "未紐付け"}{c.master&&<div className="faint">基本 <Link onClick={()=>open("agreement",c.master!.id)}>{agLabel(c.master)}</Link></div>}</td>
        <td>{conditionAmountLabel(c)}</td><td><StatusTag kind="condition" value={c.status}/></td><td>{origin(c.counterparty,partyId)}</td></>}/>
    <div className="panel-bd faint">条件明細に登録された作品のみ表示します。契約名からの推測や、旧版の自動除外は行いません。</div>
  </>;
}
function Payments({rows,partyId}:{rows:PaymentRow[];partyId:number}) {
  return <>
    <div className="panel-bd stack">
      {paymentTotals(rows).map(t=><div key={t.currency+t.direction} className="row" style={{flexWrap:"wrap"}}><DirectionTag direction={t.direction}/><b>{t.currency}</b>
        <span>{t.direction==="in"?"未収":"未払"} {money(t.pending,t.currency)}</span><span>{t.direction==="in"?"入金済":"支払済"} {money(t.paid,t.currency)}</span></div>)}
      <span className="faint">税・源泉反映後の台帳記録。取得範囲の通貨別・方向別合計で、銀行残高ではありません。</span>
    </div>
    <Table rows={rows} label="金銭記録" headers={["番号","方向","金額（税・源泉反映後）","期日／実績日","状態","旧取引先等"]}
      search={p=>[p.paymentNo,p.currency,p.party?.name,...p.allocations.map(a=>a.conditionNo)].join(" ")}
      render={p=><><td><Link onClick={()=>pushHash(`#/money/${p.id}`)}>{p.paymentNo??`#${p.id}`}</Link></td><td><DirectionTag direction={p.direction}/></td>
        <td>{money(paymentNet(p),p.currency)}</td><td>{p.dueOn??"期日記録なし"}<div className="faint">{p.paidOn??"—"}</div></td>
        <td>{p.direction==="in"&&p.status==="paid" ? <span className="tag ok">入金済み</span> : p.direction==="in"&&["planned","approved"].includes(p.status) ? <span className="tag warn">未収</span> : <StatusTag kind="payment" value={p.status}/>}</td><td>{origin(p.party,partyId)}</td></>}/>
  </>;
}
export function PartyBusinessPanel({partyId,pane,onOpen}:{partyId:number;pane:Exclude<PartyPane,"profile">;onOpen?:Open}) {
  const open:Open = onOpen ?? ((k,id)=>pushHash(`#/${({party:"parties",agreement:"agreements",work:"works",condition:"conditions",document:"documents"} as Record<string,string>)[k]??k}/${id}`));
  switch(pane) {
    case "contracts": return <ScopedRows<AgreementRow> title="基本契約・個別契約・その他" path={`/agreements?partyId=${partyId}`} field="agreements" cap={300}>{rows=><Contracts rows={rows} open={open} partyId={partyId}/>}</ScopedRows>;
    case "works": return <ScopedRows<ConditionSummary> title="関連作品・取引条件" path={`/conditions?counterpartyId=${partyId}&limit=500`} field="conditions" cap={500}>{rows=><Works rows={rows} open={open} partyId={partyId}/>}</ScopedRows>;
    case "orders": return <ScopedRows<OrderSummary> title="発注台帳" path={`/orders?partyId=${partyId}&includeMerged=1`} cap={300}>{rows=><Table rows={rows} label="発注" headers={["番号・件名","状態","明細／未定","次の予定","版","旧取引先等"]} search={o=>[o.orderNo,o.title,o.counterparty?.name].join(" ")}
      render={o=><><td><Link onClick={()=>pushHash(`#/orders/${o.id}`)}>{o.orderNo}　{o.title}</Link>{o.intl&&<div className="faint">海外向け</div>}</td><td>{orderState[o.state]??o.state}</td><td>{o.lineCount} / {o.openCount}</td><td>{o.nextDue??"—"}</td><td>{o.revisions}</td><td>{origin(o.counterparty,partyId)}</td></>}/>}</ScopedRows>;
    case "payments": return <ScopedRows<PaymentRow> title="支払・入金台帳" path={`/payments?partyId=${partyId}`} field="payments" cap={5000}>{rows=><Payments rows={rows} partyId={partyId}/>}</ScopedRows>;
    case "documents": return <ScopedRows<DocumentSummary> title="関連文書" path={`/documents?partyId=${partyId}&limit=500`} field="documents" cap={500}>{rows=><Table rows={rows} label="文書" headers={["番号・件名","文書種別","段階","相手先","契約","送信／受領"]} search={d=>[d.documentNo,d.title,d.templateLabel,d.counterpartyDocNo,d.counterparty].join(" ")}
      render={d=><><td><Link onClick={()=>open("document",d.id)}>{d.documentNo??`#${d.id}`}　{d.title??d.templateLabel??""}</Link></td><td>{d.templateLabel??"—"}</td><td>{docPhase[d.phase]??d.phase}{d.inbound&&<div className="faint">相手方文書</div>}{d.past&&<div className="faint">過去分</div>}</td><td>{d.counterparty??"—"}</td><td>{d.agreementId?<Link onClick={()=>open("agreement",d.agreementId!)}>#{d.agreementId}</Link>:"—"}</td><td>{d.sentAt?.slice(0,10)??"—"}<div>{d.receivedAt?.slice(0,10)??"—"}</div></td></>}/>}</ScopedRows>;
  }
}
