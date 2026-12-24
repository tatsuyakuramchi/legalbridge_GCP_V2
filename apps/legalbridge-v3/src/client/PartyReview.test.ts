import test from "node:test";
import assert from "node:assert/strict";
import { agreementMatches, groupPartyWorks } from "./PartyReview.js";
import type { ConditionSummary } from "../server/core/model.js";
const a = { status: "executed", kind: "master" as const, currentEnd: "2026-12-24" };
test("記録終了日の点検は締結済み契約に限り、当日・30日・期間不明を区別する", () => {
  const today = "2026-12-24";
  assert.equal(agreementMatches(a,"endSoon",today),true);
  assert.equal(agreementMatches({...a,currentEnd:"2027-01-23"},"endSoon",today),true);
  assert.equal(agreementMatches({...a,currentEnd:"2027-01-24"},"endSoon",today),false);
  assert.equal(agreementMatches({...a,currentEnd:"2026-12-23"},"endPassed",today),true);
  assert.equal(agreementMatches({...a,currentEnd:null},"endPassed",today),false);
  assert.equal(agreementMatches({...a,currentEnd:null},"noEnd",today),true);
  assert.equal(agreementMatches({...a,status:"terminated"},"endSoon",today),false);
  assert.equal(agreementMatches({...a,kind:"termination"},"endSoon",today),false);
  assert.equal(agreementMatches({...a,status:"negotiating"},"unexecuted",today),true);
});
test("作品はIDで束ね、同名別作品や作品未設定を混同しない", () => {
  const row = (id:number, workId:number|null) => ({id,work:workId===null?null:{id:workId,workCode:null,title:"同名"}} as ConditionSummary);
  const g = groupPartyWorks([row(1,3),row(2,3),row(3,4),row(4,null)]);
  assert.deepEqual(g.works.map(w=>[w.work.id,w.conditions.length]),[[3,2],[4,1]]);
  assert.deepEqual(g.unassigned.map(c=>c.id),[4]);
});
