import test from "node:test";
import assert from "node:assert/strict";
import {FakeDatabase} from "../core/fake-db.js";
import {MonitoringRepository} from "./repository.js";

test("取得条件が無い展開は照合不能として返し、上限内・上限外と区別する",async()=>{
  const db=new FakeDatabase((q,params)=>{
    if(q.includes("HAVING count(*) FILTER"))return [{id:1,work_code:"W1",title:"取得なし",granted:1},{id:2,work_code:"W2",title:"取得あり",granted:2}];
    if(q.includes("FROM v_work_rights_envelope"))return [{work_id:params[0],work_code:`W${params[0]}`,title:"作品",acquired_count:params[0]===1?0:1,term_limit:"2026-12-31",sublicensable:true}];
    if(q.includes("SELECT condition_no, term_end, auto_renew")&&params[0]===2)return [{condition_no:"IN1",term_end:"2026-12-31",auto_renew:false}];
    if(q.includes("LEFT JOIN condition_scopes"))return params[0]===1?[{id:11,condition_no:"C11",term_end:null,scopes:[]}]:[{id:21,condition_no:"C21",term_end:"2027-01-01",scopes:[]},{id:22,condition_no:"C22",term_end:"2026-12-30",scopes:[]}];
    return [];
  });
  const rows=await new MonitoringRepository(db).workMonitor();
  assert.deepEqual(rows[0]!.violations,[]);
  assert.deepEqual(rows[0]!.unconfirmed.map(x=>[x.conditionId,x.check.verdict]),[[11,"unknown"]]);
  assert.deepEqual(rows[1]!.violations.map(x=>[x.conditionId,x.check.verdict]),[[21,"outside"]]);
  assert.deepEqual(rows[1]!.unconfirmed,[]);
});
