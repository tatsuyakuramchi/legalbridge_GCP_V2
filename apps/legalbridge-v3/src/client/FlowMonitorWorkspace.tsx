import { useState } from "react";
import {useAuditQuery} from "./useAuditQuery.js";
import {AUDIT_LIMITS,isPaymentException,countLabel,workAuditCounts} from "./AuditReview.js";
import { StatusTag } from "./labels.js";
import { money } from "./api.js";
import { ReceivableMap } from "./ReceivableMap.js";
import { ContractCheck } from "./ContractCheck.js";

interface Pipeline { agreements: number; ordered: number; delivered: number; inspected: number; unpaid: number }
interface DueCheck { verdict: "ok" | "over_limit" | "unset" | "not_applicable"; days: number | null; limitDate: string | null; overBy: number | null }
interface Payment {
  id: number; paymentNo?: string|null; direction: "in" | "out"; party: { name: string; kind: string } | null;
  currency: string; amount: number; basisReceivedOn: string | null; dueOn: string | null;
  status: string; due: DueCheck; allocations: Array<{ conditionNo: string | null }>;
}
interface WorkMonitor {
  workId: number; workCode: string | null; title: string;
  acquiredCount: number; grantedCount: number;
  termLimit: string | null; termLimitedBy: string | null;
  violations: Array<{
    conditionId: number; conditionNo: string | null; counterparty: string | null;
    check: { verdict: string; violations: Array<{ dimension: string; expected: string; actual: string; limitedBy: string | null }> };
  }>;
  unconfirmed?: WorkMonitor["violations"];
}

const DUE_LABEL: Record<DueCheck["verdict"], { text: string; tone: string }> = {
  ok: { text: "基準内", tone: "ok" },
  over_limit: { text: "期日超過", tone: "out" },
  unset: { text: "期日未設定", tone: "out" },
  not_applicable: { text: "対象外", tone: "" }
};

export type FlowTab = "outsourcing"|"works"|"receivables"|"check";
export const flowTab = (value:string|undefined):FlowTab => value==="works"||value==="receivables"||value==="check"?value:"outsourcing";
export function FlowMonitorWorkspace({ onOpenCondition, onOpenWork, onOpenPayment, tab, onTabChange }: {
  onOpenCondition:(id:number)=>void;onOpenWork?:(id:number)=>void;onOpenPayment?:(id:number)=>void;tab:FlowTab;onTabChange:(tab:FlowTab)=>void;
}) {
  const setTab=onTabChange;
  const [version,setVersion]=useState(0);
  const [exceptionsOnly,setExceptionsOnly]=useState(false);
  const pipelineQuery=useAuditQuery<{pipeline:Pipeline}>(tab==="outsourcing"?"/monitoring/outsourcing":null,version);
  const paymentQuery=useAuditQuery<{payments:Payment[]}>(tab==="outsourcing"?"/payments?direction=out":null,version);
  const workQuery=useAuditQuery<{works:WorkMonitor[]}>(tab==="works"?"/monitoring/works":null,version);
  const pipeline=pipelineQuery.status==="ready"?pipelineQuery.data.pipeline:null;
  const payments=paymentQuery.status==="ready"?paymentQuery.data.payments:[];
  const works=workQuery.status==="ready"?workQuery.data.works:[];
  const flagged=payments.filter(isPaymentException);
  const visiblePayments=exceptionsOnly?flagged:payments;
  const violating=works.filter(w=>w.violations.length>0);
  const rights=workAuditCounts(works);
  return (
    <section className="workspace">
      <header className="workspace-head">
        <h1>フロー監視</h1>
        <p>案件をまたいで積み上がるものを見る。案件は1件の実行、ここは全案件を横断した遵守状況と作品ごとの権利上限。</p>
      </header>

      {(tab==="outsourcing"||tab==="works")&&<button className="btn" onClick={()=>setVersion(v=>v+1)}>再取得</button>}
      {[[pipelineQuery,"工程"],[paymentQuery,"支払"],[workQuery,"権利"]].map(([q,label])=>{
        const result=q as typeof pipelineQuery|typeof paymentQuery|typeof workQuery;
        return result.status==="error"?<div className="alert" key={String(label)}>{label as string}の取得失敗：{result.error}</div>:result.status==="loading"?<div key={String(label)} className="faint" role="status">{label as string}を確認中…</div>:null;
      })}

      <div className="tabs">
        <button aria-selected={tab === "outsourcing"} onClick={() => setTab("outsourcing")}>
          業務委託（取適法）{flagged.length ? ` ${flagged.length}` : ""}
        </button>
        <button aria-selected={tab === "receivables"} onClick={() => setTab("receivables")}>債権</button>
        <button aria-selected={tab === "check"} onClick={() => setTab("check")}>契約チェック</button>
        <button aria-selected={tab === "works"} onClick={() => setTab("works")}>
          作品運用{violating.length ? ` ${violating.length}` : ""}
        </button>
      </div>

      {tab === "receivables" && <ReceivableMap onOpenCondition={onOpenCondition} />}
      {tab === "check" && <ContractCheck />}

      {tab === "outsourcing" && (
        <div className="stack">
          {pipeline && (
            <div className="pipe">
              {([["①", "基本契約", pipeline.agreements, ""],
                 ["②", "発注", pipeline.ordered, ""],
                 ["③", "納品・報告", pipeline.delivered, ""],
                 ["④", "検収", pipeline.inspected, ""],
                 ["⑤", "支払", pipeline.unpaid, flagged.length ? "flag" : ""]] as const).map(([no, name, count, cls]) => (
                <div key={name} className={`pipe-step ${cls}`}>
                  <span className="st">{no}</span><span className="nm">{name}</span>
                  <span className="ct">{count}</span>
                </div>
              ))}
            </div>
          )}

          {flagged.length > 0 && (
            <div className="alert">
              取得範囲に期日基準の超過・情報不足が {countLabel(flagged.length,payments.length,AUDIT_LIMITS.payments)} あります（取消済み除外）。
            </div>
          )}

          <div className="panel">
            <div className="panel-hd"><h2>支払期日の判定</h2><span className="faint">自社が支払う側のみ・最大5,000件</span></div>
            <div className="panel-bd row"><label><input type="checkbox" checked={exceptionsOnly} onChange={e=>setExceptionsOnly(e.target.checked)}/> 超過・情報不足のみ</label>{paymentQuery.status==="ready"&&<span className="faint">取得 {payments.length} 件／表示 {visiblePayments.length} 件</span>}</div>
            <div className="tablewrap">
              <table>
                <thead><tr>
                  <th>支払・相手先</th><th>判定対象</th><th className="num">税抜</th>
                  <th>受領日</th><th>期日</th><th className="num">日数</th><th>判定</th><th>状態</th>
                </tr></thead>
                <tbody>
                  {visiblePayments.map((p) => (
                    <tr key={p.id}>
                      <td>{onOpenPayment?<button className="linky code" onClick={()=>onOpenPayment(p.id)}>{p.paymentNo??`#${p.id}`}</button>:<span className="code">{p.paymentNo??`#${p.id}`}</span>}<div>{p.party?.name ?? "—"}</div></td>
                      <td>{p.due.verdict !== "not_applicable" ? <span className="tag warn">システム判定対象</span> : <span className="tag">対象外</span>}</td>
                      <td className="num">{money(p.amount, p.currency)}</td>
                      <td className="code">{p.basisReceivedOn ?? "—"}</td>
                      <td className="code">{p.dueOn ?? "—"}</td>
                      <td className="num">{p.due.days ?? "—"}</td>
                      <td>
                        <span className={`tag ${DUE_LABEL[p.due.verdict].tone}`}>{DUE_LABEL[p.due.verdict].text}</span>
                        {p.due.overBy && <div className="faint">上限 {p.due.limitDate}</div>}
                      </td>
                      <td><StatusTag kind="payment" value={p.status} /></td>
                    </tr>
                  ))}
                  {paymentQuery.status==="ready"&&!visiblePayments.length && <tr><td colSpan={8} className="faint">取得範囲に該当する支払はありません</td></tr>}
                </tbody>
              </table>
            </div>
          </div>

          <div className="panel">
            <div className="panel-hd"><h2>検査しているルール</h2></div>
            <div className="panel-bd stack">
              <div className="note">
                <b>取引条件の書面明示</b> — 発注書の必須項目が埋まっていなければ発行できない（テンプレートの
                required で宣言する）。
              </div>
              <div className="note">
                <b>支払期日は受領日から60日以内</b> — 納品の受領日を起算点に自動計算し、期日の既定値にする。
                61日以降になっていれば一覧に出し、データ品質の記録に残す。
              </div>
              <div className="faint">
                判定ルールは運用で調整できる想定です。起算日の定義（継続的な役務の扱い）を含め、
                最終的な適法性の判断は法務が行う前提で設計しています。
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === "works" && (
        <div className="stack">
          {violating.length > 0 && (
            <div className="alert">
              取得した作品の上限外の展開が {countLabel(rights.outside,works.length,AUDIT_LIMITS.works)} あります。
            </div>
          )}
          <div className="panel">
            <div className="panel-hd"><h2>作品ごとの権利上限</h2><span className="faint">展開の多い順・最大50作品</span></div>
            {workQuery.status==="ready"&&<div className="panel-bd"><span className="faint">取得 {works.length} 作品。上限外 {rights.outside} 件、照合不能 {rights.unconfirmed??"未取得"} 件。</span></div>}
            <div className="tablewrap">
              <table>
                <thead><tr>
                  <th>作品</th><th className="num">取得</th><th className="num">展開</th>
                  <th>期間の上限</th><th>照合</th>
                </tr></thead>
                <tbody>
                  {works.map((w) => (
                    <tr key={w.workId}>
                      <td>{onOpenWork?<button className="linky code" onClick={()=>onOpenWork(w.workId)}>{w.workCode??`#${w.workId}`}</button>:<span className="code">{w.workCode??`#${w.workId}`}</span>}
                          <div className="faint">{w.title}</div></td>
                      <td className="num">{w.acquiredCount}</td>
                      <td className="num">{w.grantedCount}</td>
                      <td className="code">{w.termLimit ?? (w.acquiredCount===0?"未確認":"上限指定なし")}
                          {w.termLimitedBy && <div className="faint">{w.termLimitedBy}</div>}</td>
                      <td>
                        {w.violations.length===0 && Array.isArray(w.unconfirmed) && w.unconfirmed.length===0 && w.acquiredCount>0 && <span className="tag ok">取得範囲で上限内</span>}
                        {(!Array.isArray(w.unconfirmed)||w.acquiredCount===0)&&!w.unconfirmed?.length&&<span className="tag warn">照合不能・要確認</span>}
                        {(w.unconfirmed??[]).map(v=><div key={v.conditionId}><span className="tag warn">照合不能</span> <button className="linky code" onClick={()=>onOpenCondition(v.conditionId)}>{v.conditionNo??`#${v.conditionId}`}</button><div className="faint">取得条件なし</div></div>)}
                        {w.violations.map((v) => (
                              <div key={v.conditionId} style={{ marginBottom: 4 }}>
                                <span className="tag out">上限外</span>{" "}
                                <button className="linky code" onClick={() => onOpenCondition(v.conditionId)}>
                                  {v.conditionNo ?? `#${v.conditionId}`}
                                </button>
                                <div className="faint">
                                  {v.check.violations.map((x) => `${x.dimension}：${x.actual}（上限 ${x.expected}）`).join(" ／ ")}
                                </div>
                              </div>
                            ))}
                      </td>
                    </tr>
                  ))}
                  {workQuery.status==="ready"&&!works.length && <tr><td colSpan={5} className="faint">取得範囲に展開のある作品はありません</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="panel-bd" style={{ paddingTop: 10 }}>
              <div className="faint">
                照合は個々の取得条件ではなく、構成パート全部の取得条件の積に対して行います。
                本文が商品化まで取れていても挿絵が出版までなら、作品としては商品化できません。
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
