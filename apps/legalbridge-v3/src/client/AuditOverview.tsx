import {useState, type ReactNode} from "react";
import {useAuditQuery, type AuditQuery} from "./useAuditQuery.js";
import {AUDIT_LIMITS, auditDateTime, countLabel, workAuditCounts, isPaymentException, type AuditDeadline,type AuditIssue,type AuditEvent,type AuditWork,type ConditionAuditCounts} from "./AuditReview.js";
import type {NavTarget} from "./nav.js";

function CheckCard<T>({title,query,scope,children,onOpen}:{title:string;query:AuditQuery<T>;scope:string;children:(data:T)=>ReactNode;onOpen:()=>void}) {
  return <div className="panel" style={{minWidth:0}}>
    <div className="panel-hd"><h2>{title}</h2></div>
    <div className="panel-bd stack">
      {query.status==="ready" ? <>
        {children(query.data)}
        <span className="faint">取得：{auditDateTime(query.checkedAt)}</span>
      </> : query.status==="error" ? <div className="alert" role="alert">取得失敗：{query.error}</div> : <div className="faint" role="status">確認中…</div>}
      <div className="faint">{scope}</div>
      <button className="btn" onClick={onOpen}>詳細を確認</button>
    </div>
  </div>;
}
const Metric=({label,n,warning=false}:{label:string;n:string;warning?:boolean})=><div className="row" style={{justifyContent:"space-between",gap:12,alignItems:"baseline"}}><span>{label}</span><b style={{fontSize:21}} className={warning?"tag out":""}>{n}</b></div>;
export function AuditOverview({onGo,canReport}:{onGo:(target:NavTarget)=>void;canReport:boolean}) {
  const [version,setVersion]=useState(0);
  const deadlines=useAuditQuery<{deadlines:AuditDeadline[]}>("/deadlines?days=30",version);
  const quality=useAuditQuery<{issues:AuditIssue[]}>("/quality-issues?status=open",version);
  const rights=useAuditQuery<{works:AuditWork[]}>("/monitoring/works",version);
  const drift=useAuditQuery<{count:number}>("/drift/count",version);
  const conditions=useAuditQuery<ConditionAuditCounts>("/conditions-check",version);
  const payment=useAuditQuery<{payments:Array<{status:string;due?:{verdict:string}}>}>("/payments?direction=out",version);
  const events=useAuditQuery<{events:AuditEvent[]}>("/audit-events",version);
  return <section className="workspace">
    <header className="workspace-head"><h1>横断点検</h1><p>期限・権利・金額・データ品質・証跡の点検状況から、対象台帳へ進みます。</p></header>
    <div className="row" style={{justifyContent:"space-between",flexWrap:"wrap",marginBottom:12}}>
      <div className="faint">取得範囲ごとの結果です。未取得や上限に達した一覧を全社の確認済み件数とは扱いません。</div>
      <button className="btn" onClick={()=>setVersion(v=>v+1)}>全項目を再取得</button>
    </div>
    <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(290px,100%),1fr))",gap:12}}>
      <CheckCard title="期限" query={deadlines} scope="過去の期限切れ＋30日先まで。最大200件。" onOpen={()=>onGo({view:"ops",sub:"deadlines"})}>
        {({deadlines:d})=><><Metric label="取得範囲の期限超過" n={countLabel(d.filter(x=>x.overdue).length,d.length,AUDIT_LIMITS.deadlines)} warning={d.some(x=>x.overdue)}/><Metric label="取得範囲の今後の期限" n={countLabel(d.filter(x=>!x.overdue).length,d.length,AUDIT_LIMITS.deadlines)}/></>}
      </CheckCard>
      <CheckCard title="権利上限" query={rights} scope="展開の多い順に最大50作品を照合。上限内との判定は権利処理の保証ではありません。" onOpen={()=>onGo({view:"flows",sub:"works"})}>
        {({works:w})=>{const c=workAuditCounts(w);return <><Metric label="上限外の展開" n={countLabel(c.outside,w.length,AUDIT_LIMITS.works)} warning={c.outside>0}/><Metric label="取得条件がなく照合不能" n={c.unconfirmed===null?"未取得":countLabel(c.unconfirmed,w.length,AUDIT_LIMITS.works)} warning={c.unconfirmed===null||c.unconfirmed>0}/><span className="faint">照合対象 {w.length} 作品</span></>}}
      </CheckCard>
      <CheckCard title="支払期日" query={payment} scope="自社が支払う側、既存の期日判定。最大5,000件、取消済み除外。実際の法適用は別途確認。" onOpen={()=>onGo({view:"flows"})}>
        {({payments:p})=><><Metric label="期日超過・情報不足" n={countLabel(p.filter(isPaymentException).length,p.length,AUDIT_LIMITS.payments)} warning={p.some(isPaymentException)}/><span className="faint">取得 {p.length} 件（取消を含む）</span></>}
      </CheckCard>
      <CheckCard title="金額・日付の取り残し" query={drift} scope="既存の金額・日付照合ルール（全社の対象条件）。" onOpen={()=>onGo({view:"drift"})}>
        {d=><Metric label="差異のある条件" n={`${d.count}件`} warning={d.count>0}/>}
      </CheckCard>
      <CheckCard title="データ品質" query={quality} scope="未解決の検出記録、重大度順に最大300件。移行の不整合も含みます。" onOpen={()=>onGo({view:"ops",sub:"quality"})}>
        {({issues:i})=><><Metric label="重大" n={countLabel(i.filter(x=>x.severity==="high").length,i.length,AUDIT_LIMITS.quality)} warning={i.some(x=>x.severity==="high")}/><Metric label="未解決" n={countLabel(i.length,i.length,AUDIT_LIMITS.quality)} warning={i.length>0}/></>}
      </CheckCard>
      <CheckCard title="条件・文書の照合" query={conditions} scope="重複グループと条件の不足。項目間で同じ条件が重複するため合算しません。" onOpen={()=>onGo({view:"condition-check"})}>
        {c=><><Metric label="重複候補" n={`${c.duplicates.length}組`} warning={c.duplicates.length>0}/><Metric label="根拠文書なし" n={`${c.noBasis.length}件`} warning={c.noBasis.length>0}/><Metric label="決済方式未設定" n={`${c.noMode.length}件`} warning={c.noMode.length>0}/><Metric label="許諾先の作者未対応" n={`${c.uncovered.length}件`} warning={c.uncovered.length>0}/></>}
      </CheckCard>
      <CheckCard title="監査記録" query={events} scope="最新200件の操作記録。これだけで全期間の監査完了とは判断できません。" onOpen={()=>onGo({view:"ops",sub:"audit"})}>
        {({events:e})=><><Metric label="取得した操作記録" n={`${e.length}件`}/><div className="faint">最新：{e[0]?auditDateTime(e[0].occurredAt):"記録なし"}</div></>}
      </CheckCard>
      <div className="panel"><div className="panel-hd"><h2>送信照合</h2></div><div className="panel-bd stack"><span>送信中・結果不明の外部送信を確認し、二重送信を防ぐために照合します。</span>{canReport?<button className="btn" onClick={()=>onGo({view:"ops",sub:"outbox"})}>送信照合を開く</button>:<span className="faint">法務・管理者のみ</span>}</div></div>
      <div className="panel"><div className="panel-hd"><h2>監査報告</h2></div><div className="panel-bd stack"><span>期間指定で支払期日・データ品質・ジョブを集計し、既存CSVを出力します。</span>{canReport?<button className="btn" onClick={()=>onGo({view:"ops",sub:"audit-report"})}>監査レポートを開く</button>:<span className="faint">法務・管理者のみ</span>}</div></div>
    </div>
  </section>;
}
