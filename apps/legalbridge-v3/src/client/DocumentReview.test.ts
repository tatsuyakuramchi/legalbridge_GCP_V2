import test from "node:test";
import assert from "node:assert/strict";
import {documentReviewKey,isCurrentReview,mayDecideDocument,workbenchConditionKey} from "./DocumentReview.js";
test("プレビューの照合キー：条件・実績・親契約・下書き・手入力・依頼・台帳反映の差を検知",()=>{
  const request={templateKey:"x",conditionIds:[1],eventIds:[9],agreementId:3,documentId:4,matterId:5,requestId:6,supersedesId:7,manualInputs:{_partyId:8,name:"A"}};
  const value={key:documentReviewKey(request)};
  assert.ok(isCurrentReview(value,documentReviewKey({...request})));
  for(const change of [{conditionIds:[2]},{eventIds:[10]},{agreementId:30},{documentId:40},{matterId:50},{requestId:60},{supersedesId:70},{manualInputs:{_partyId:80,name:"B"}}])
    assert.equal(isCurrentReview(value,documentReviewKey({...request,...change})),false);
  assert.equal(isCurrentReview(value,documentReviewKey(request,1)),false);
});
test("決定前点検：古いプレビュー・試算・取得失敗・不足・閲覧専用・処理中では決定を許さない",()=>{
  const base={writable:true,busy:false,templateAvailable:true,specCurrent:true,previewCurrent:true,missing:0,statement:true,calculationCurrent:true,eventsReady:true};
  assert.equal(mayDecideDocument(base),true);
  for(const change of [{writable:false},{busy:true},{templateAvailable:false},{specCurrent:false},{previewCurrent:false},{missing:1},{calculationCurrent:false},{eventsReady:false}]) assert.equal(mayDecideDocument({...base,...change}),false);
  assert.equal(mayDecideDocument({...base,statement:false,calculationCurrent:false}),true);
});
test("同じ条件でも別の回・依頼・明細順は別の作業テーブル",()=>{
  const base={conditionIds:[3,1,3],eventIds:[7,2],matterId:4,templateKey:"inspection_certificate",requestId:8};
  assert.notEqual(workbenchConditionKey(base),workbenchConditionKey({...base,conditionIds:[1,3],eventIds:[2,7]}));
  assert.notEqual(workbenchConditionKey(base),workbenchConditionKey({...base,eventIds:[7,9]}));
  assert.notEqual(workbenchConditionKey(base),workbenchConditionKey({...base,requestId:9}));
});
