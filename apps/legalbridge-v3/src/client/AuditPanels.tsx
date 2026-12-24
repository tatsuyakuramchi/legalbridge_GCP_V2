import {useState} from "react";
import {api} from "./api.js";
import {useAuditQuery,type AuditQuery} from "./useAuditQuery.js";
import {AUDIT_LIMITS,auditDateTime,auditEventQuery,isAuditTarget,validTargetFilter,type AuditDeadline,type AuditEvent,type AuditIssue,type AuditTarget} from "./AuditReview.js";

const RULE_LABEL: Record<string, string> = {
  MAIL_SENDER_UNRESOLVED: "メールの差出人が取引先に当たらない",
  INTAKE_PARTY_UNRESOLVED: "Slack の依頼の相手先が取引先に当たらない",
  BACKLOG_CLOSED_MATTER_OPEN: "Backlog の課題は完了だが案件が開いたまま",
  BACKLOG_OPEN_MATTER_CLOSED: "案件は閉じたが Backlog の課題が動いている",
  PAYMENT_UNALLOCATED: "条件に割り当てられていない支払",
  PAYMENT_DUE_OVER_LIMIT: "支払期日が受領日+60日を超えている",
  CONDITION_NO_WORK: "作品に紐づかない条件",
  PARTY_BANK_INCOMPLETE: "振込先が欠けている取引先",
  MIGRATION_CONDITION_NO_PARTY: "相手先が未特定の条件（受け皿に紐付け済み）",
  MIGRATION_AGREEMENT_NO_PARTY: "主取引先が未特定の契約（受け皿に紐付け済み）",
  MIGRATION_PAYMENT_NO_PARTY: "相手先が未特定の支払（受け皿に紐付け済み）",
  PAYMENT_EMPTY_STUB: "中身の無い支払。移行元で削除するのが正しい",
  AGREEMENT_TERM_INVERTED: "契約期間が逆転している（矛盾する側を落として取り込み）",
  CONDITION_TERM_INVERTED: "条件期間が逆転している（矛盾する側を落として取り込み）",
  CONDITION_PRICING_RECLASSIFIED: "価格方式の宣言と実データが食い違う",
  WORK_SOURCE_IP_MERGED: "原作IPを同コードの作品へ統合",
  WORK_PART_NO_RENUMBERED: "パート番号が重複・欠落していたため振り直し",
  WORK_PART_ORPHAN_IN_USE: "移行元から消えたが条件から参照されているパート",
  SCHEDULE_ORPHAN_IN_USE: "移行元から消えたが実績から参照されている予定",
  DOCUMENT_NO_SOURCE: "テンプレートも保管先も無い発行済み文書",
  WORK_PART_MISFILED: "素材が別の作品の下にある（名前が別の作品を名乗っている）"
};
export const SOURCE_LABEL: Record<string, string> = {
  matter: "案件", agreement: "契約満了", payment: "支払", schedule: "予定", task: "タスク"
};

type OpenTarget = (kind:AuditTarget,id:number)=>void;
const Target=({type,id,label,onOpen}:{type:string;id:number|null;label?:string|null;onOpen?:OpenTarget})=>
  isAuditTarget(type,id)&&onOpen ? <button className="linky code" onClick={()=>onOpen(type,id!)}>{label??`${type} #${id}`}</button> : <span className="code">{label??`${type}${id!==null?` #${id}`:""}`}</span>;
function QueryState<T>({query,retry}:{query:AuditQuery<T>;retry:()=>void}) {
  if(query.status==="ready")return null;
  return query.status==="error" ? <div className="alert" role="alert">取得失敗：{query.error} <button className="btn btn-sm" onClick={retry}>再取得</button></div> : <div className="panel-bd faint" role="status">確認中…</div>;
}
const capped=(n:number,limit:number)=>n>=limit?`取得上限（${limit}件）に達しました。表示対象を絞って確認してください。`:`取得 ${n}件`;
const STATUS:Record<string,string>={open:"未解決",resolved:"解決",ignored:"対象外"};
export function AuditQualityPanel({canWrite,onOpen}:{canWrite:boolean;onOpen?:OpenTarget}) {
  const [status,setStatus]=useState("open"),[severity,setSeverity]=useState("all"),[q,setQ]=useState("");
  const [version,setVersion]=useState(0),[busy,setBusy]=useState<number|null>(null),[error,setError]=useState<string|null>(null),[notice,setNotice]=useState<string|null>(null);
  const query=useAuditQuery<{issues:AuditIssue[]}>(`/quality-issues?status=${status}`,version);
  const issues=query.status==="ready"?query.data.issues:[];
  const shown=issues.filter(i=>(severity==="all"||i.severity===severity)&&(!q.trim()||[i.ruleCode,RULE_LABEL[i.ruleCode],i.targetType,i.targetId].join(" ").toLocaleLowerCase().includes(q.trim().toLocaleLowerCase())));
  async function resolve(i:AuditIssue,mode:"resolved"|"ignored") {
    if(!canWrite || busy!==null || i.status!=="open" || query.status!=="ready")return;
    if(!window.confirm(`${i.ruleCode}（#${i.id}）を「${STATUS[mode]}」にしますか？ 元の台帳は修正されません。確認後に記録の状態のみ変更します。`))return;
    setBusy(i.id);setError(null);setNotice(null);
    try {await api.post(`/quality-issues/${i.id}/resolve`,{mode});setNotice(`点検記録 #${i.id} を${STATUS[mode]}にしました。`);}
    catch(e){setError(e instanceof Error?e.message:String(e));}
    finally{setBusy(null);setVersion(v=>v+1);}
  }
  return <div className="panel">
    <div className="panel-hd"><h2>データ品質</h2><span className="faint">移行・運用の検出記録</span></div>
    <div className="panel-bd stack">
      <div className="row" style={{flexWrap:"wrap"}}>
        <label>状態 <select value={status} onChange={e=>setStatus(e.target.value)}><option value="open">未解決</option><option value="resolved">解決済み</option><option value="ignored">対象外</option><option value="all">全状態</option></select></label>
        <label>重大度 <select value={severity} onChange={e=>setSeverity(e.target.value)}><option value="all">すべて</option><option value="high">重大</option><option value="medium">中</option><option value="low">低</option></select></label>
        <input aria-label="ルール・対象で検索" placeholder="ルール・対象で検索" value={q} onChange={e=>setQ(e.target.value)}/>
        <button className="btn" onClick={()=>setVersion(v=>v+1)} disabled={busy!==null}>再取得</button>
      </div>
      <span className="faint">先に対象台帳・移行元を確認してください。解決・対象外は検出記録のみを変更します。</span>
      {notice&&<div className="note ok" role="status">{notice}</div>}
      {error&&<div className="alert" role="alert">{error}</div>}
      <QueryState query={query} retry={()=>setVersion(v=>v+1)}/>
      {query.status==="ready"&&<span className="faint">{capped(issues.length,AUDIT_LIMITS.quality)}　表示 {shown.length} 件。重大度・キーワードは取得範囲内。</span>}
    </div>
    {query.status==="ready"&&<div className="tablewrap"><table><thead><tr><th>ルール・検出日時</th><th>対象</th><th>内容</th><th>重大度・状態</th>{canWrite&&<th>処理</th>}</tr></thead><tbody>
      {shown.map(i=><tr key={i.id}><td><div className="code">{i.ruleCode}</div><div className="faint">{auditDateTime(i.detectedAt)}</div></td><td><Target type={i.targetType} id={i.targetId} onOpen={onOpen}/></td><td>{RULE_LABEL[i.ruleCode]??i.ruleCode}{i.detail?.overBy?<div className="faint">超過 {String(i.detail.overBy)}日</div>:null}{Array.isArray(i.detail?.missing)&&<div className="faint">{i.detail.partyName?String(i.detail.partyName)+"：":""}{i.detail.missing.map(String).join("・")} が空</div>}</td><td><span className={`tag ${i.severity==="high"?"out":""}`}>{i.severity}</span> <span className="tag">{STATUS[i.status]??i.status}</span></td>{canWrite&&<td>{i.status==="open"&&<div className="row"><button className="btn btn-sm" disabled={busy!==null} onClick={()=>void resolve(i,"resolved")}>解決</button><button className="btn btn-sm" disabled={busy!==null} onClick={()=>void resolve(i,"ignored")}>対象外</button></div>}</td>}</tr>)}
      {!shown.length&&<tr><td colSpan={canWrite?5:4} className="faint">取得範囲に該当する記録はありません</td></tr>}
    </tbody></table></div>}
  </div>;
}
export function AuditDeadlinesPanel({onOpen}:{onOpen?:OpenTarget}) {
  const [days,setDays]=useState(30),[source,setSource]=useState("all"),[overdue,setOverdue]=useState("all"),[version,setVersion]=useState(0);
  const query=useAuditQuery<{deadlines:AuditDeadline[]}>(`/deadlines?days=${days}`,version);
  const rows=query.status==="ready"?query.data.deadlines:[];
  const shown=rows.filter(d=>(source==="all"||d.source===source)&&(overdue==="all"||(overdue==="overdue"?d.overdue:!d.overdue)));
  return <div className="panel">
    <div className="panel-hd"><h2>期限一覧</h2><span className="faint">過去の超過を含む</span></div>
    <div className="panel-bd stack">
      <div className="row" style={{flexWrap:"wrap"}}>
        <label>先の期限 <select value={days} onChange={e=>setDays(Number(e.target.value))}>{[7,30,90,365].map(n=><option key={n} value={n}>{n}日先まで</option>)}</select></label>
        <label>種別 <select value={source} onChange={e=>setSource(e.target.value)}><option value="all">全種別</option>{Object.entries(SOURCE_LABEL).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
        <label>期限状態 <select value={overdue} onChange={e=>setOverdue(e.target.value)}><option value="all">すべて</option><option value="overdue">超過</option><option value="upcoming">未到来・当日</option></select></label>
        <button className="btn" onClick={()=>setVersion(v=>v+1)}>再取得</button>
      </div>
      <QueryState query={query} retry={()=>setVersion(v=>v+1)}/>
      {query.status==="ready"&&<span className="faint">{capped(rows.length,AUDIT_LIMITS.deadlines)}　表示 {shown.length} 件（超過 {shown.filter(d=>d.overdue).length} 件）。種別・状態は取得範囲内。</span>}
    </div>
    {query.status==="ready"&&<div className="tablewrap"><table><thead><tr><th>期日</th><th>種別</th><th>参照</th><th>内容</th><th>状態</th></tr></thead><tbody>
      {shown.map((d,i)=><tr key={`${d.source}-${d.refId}-${d.dueOn}-${i}`}><td className="code">{d.dueOn} {d.overdue&&<span className="tag out">超過</span>}</td><td>{SOURCE_LABEL[d.source]??d.source}</td><td><Target type={d.source} id={d.refId} label={d.refNo??`#${d.refId}`} onOpen={onOpen}/></td><td>{d.title}</td><td>{d.status}</td></tr>)}
      {!shown.length&&<tr><td colSpan={5} className="faint">取得範囲に該当する期限はありません</td></tr>}
    </tbody></table></div>}
  </div>;
}
export function AuditEventsPanel({onOpen,canInspect}:{onOpen?:OpenTarget;canInspect:boolean}) {
  const [action,setAction]=useState(""),[type,setType]=useState(""),[id,setId]=useState("");
  const [applied,setApplied]=useState("/audit-events"),[version,setVersion]=useState(0),[inputError,setInputError]=useState<string|null>(null);
  const query=useAuditQuery<{events:AuditEvent[]}>(applied,version);
  const draftValid=validTargetFilter(id)&&(!id.trim()||Boolean(type.trim()));
  function apply(){try{setApplied(auditEventQuery(action,type,id));setVersion(v=>v+1);setInputError(null);}catch(e){setInputError((e as Error).message);}}
  const events=query.status==="ready"?query.data.events:[];
  const dirty=!draftValid||(draftValid&&auditEventQuery(action,type,id)!==applied);
  return <div className="panel">
    <div className="panel-hd"><h2>監査記録</h2><span className="faint">追記専用・日本時間</span></div>
    <div className="panel-bd stack">
      <form className="row" style={{flexWrap:"wrap"}} onSubmit={e=>{e.preventDefault();apply();}}>
        <input aria-label="操作の前方一致" placeholder="操作（例: document.）" value={action} onChange={e=>setAction(e.target.value)}/>
        <input aria-label="対象種別" placeholder="対象種別（例: payment）" value={type} onChange={e=>setType(e.target.value)}/>
        <input aria-label="対象ID" placeholder="対象ID" inputMode="numeric" value={id} onChange={e=>setId(e.target.value)}/>
        <button className="btn primary" type="submit" disabled={!draftValid}>検索</button>
        <button className="btn" type="button" onClick={()=>{setAction("");setType("");setId("");setApplied("/audit-events");setVersion(v=>v+1);setInputError(null);}}>解除・再取得</button>
      </form>
      {!draftValid&&<span className="faint">対象IDは正の整数。対象種別も指定してください。</span>}{inputError&&<div className="alert">{inputError}</div>}
      {dirty&&<div className="note warn">条件が変更されています。検索を押すと結果が更新されます。</div>}
      <QueryState query={query} retry={()=>setVersion(v=>v+1)}/>
      {query.status==="ready"&&<div className="faint">{capped(events.length,AUDIT_LIMITS.events)}　検索済み条件：{applied.includes("?")?[...new URLSearchParams(applied.split("?")[1])].map(([k,v])=>`${k}=${v}`).join("／"):"指定なし"}</div>}
    </div>
    {query.status==="ready"&&<div className="tablewrap"><table><thead><tr><th>日時・記録ID</th><th>操作</th><th>対象</th><th>実行者</th>{canInspect&&<th>証跡</th>}</tr></thead><tbody>
      {events.map(e=><tr key={e.id}><td className="code">{auditDateTime(e.occurredAt)}<div className="faint">#{e.id}</div></td><td className="code">{e.action}</td><td><Target type={e.targetType} id={e.targetId} onOpen={onOpen}/></td><td>{e.actor}</td>{canInspect&&<td>{["reason","ruleCode","target","documentNo","paymentNo","status"].filter(k=>typeof e.detail?.[k]==="string").map(k=><div key={k} className="faint">{k}：{String(e.detail[k])}</div>)}</td>}</tr>)}
      {!events.length&&<tr><td colSpan={canInspect?5:4} className="faint">検索範囲に該当する監査記録はありません</td></tr>}
    </tbody></table></div>}
  </div>;
}
