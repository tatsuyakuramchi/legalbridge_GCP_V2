import test from "node:test";
import assert from "node:assert/strict";
import {countLabel, auditDateTime, tokyoDate, auditEventQuery, auditReportPath, canAuditWrite,isAuditTarget,isPaymentException,workAuditCounts} from "./AuditReview.js";
test("取得上限到達時、確認済みの全数と誤認させない",()=>{
  assert.equal(countLabel(5,200,200),"5件以上");
  assert.equal(countLabel(0,200,200),"0件（取得分）");
  assert.equal(countLabel(5,199,200),"5件");
});
test("操作日時は日本時間に統一",()=>{
  assert.equal(tokyoDate(new Date("2026-12-24T15:01:00Z")),"2026-12-25");
  assert.match(auditDateTime("2026-12-24T15:01:00Z"),/2026\/12\/25.*00:01:00/);
});
test("監査記録の検索は対象種別と正の整数ID、操作はURLエンコード",()=>{
  assert.equal(auditEventQuery("doc.send & x","document","007"),"/audit-events?action=doc.send+%26+x&targetType=document&targetId=7");
  assert.throws(()=>auditEventQuery("","", "1"));
  assert.throws(()=>auditEventQuery("","payment","-1"));
  assert.throws(()=>auditEventQuery("","payment","1e4"));
  assert.ok(!isAuditTarget("payment",null));
  assert.ok(!isAuditTarget("setting",1));
  assert.ok(isAuditTarget("payment",10));
});
test("監査集計は有効な同期間を表示・出力する",()=>{
  assert.equal(auditReportPath("2026-12-01","2026-12-24","2026-12-24"),"/monitoring/audit-report?since=2026-12-01&until=2026-12-24");
  for(const [from,to] of [["2026-12-25","2026-12-24"],["2026-02-30","2026-12-24"],["2026-12-01","2026-12-25"],["","2026-12-24"]])assert.equal(auditReportPath(from,to,"2026-12-24"),null);
});
test("書込は法務・管理者かつ非閲覧専用のみ",()=>{
  assert.equal(canAuditWrite("admin",false),true);
  assert.equal(canAuditWrite("legal",false),true);
  assert.equal(canAuditWrite("admin",true),false);
  assert.equal(canAuditWrite("requester",false),false);
  assert.equal(canAuditWrite(undefined,false),false);
});
test("取消済み支払を現在の期日不整合に含めない",()=>{
  assert.ok(isPaymentException({status:"planned",due:{verdict:"unset"}}));
  assert.ok(!isPaymentException({status:"canceled",due:{verdict:"over_limit"}}));
  assert.ok(!isPaymentException({status:"planned",due:{verdict:"not_applicable"}}));
});
test("権利照合不能を上限内にしない。旧APIから内訳を取得できない場合は未確認",()=>{
  const w={workId:1,workCode:null,title:"作品",acquiredCount:0,grantedCount:1,violations:[]};
  assert.deepEqual(workAuditCounts([w]),{outside:0,unconfirmed:null});
  assert.deepEqual(workAuditCounts([{...w,unconfirmed:[{conditionId:1}]}]),{outside:0,unconfirmed:1});
});
