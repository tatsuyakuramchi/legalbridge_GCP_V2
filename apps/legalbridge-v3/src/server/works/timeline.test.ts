import test from "node:test";
import assert from "node:assert/strict";
import { TIMELINE_ACTIONS, WorkTimelineService, timelineLabel } from "./timeline.js";

test("経過の言葉：送付・署名・実績・支払。描き直しなどは出さない", () => {
  assert.equal(timelineLabel("document.issue")?.label, "決定した");
  assert.equal(timelineLabel("cloudsign.send")?.label, "CloudSign で署名を依頼した");
  assert.equal(timelineLabel("cloudsign.applied", { status: "executed" })?.label, "CloudSign で締結した（署名がそろった）");
  assert.equal(timelineLabel("cloudsign.applied", { status: "draft" }), null);
  assert.deepEqual(timelineLabel("document.sent_manual", { via: "post" }), { label: "送付を記録した", note: "郵送" });
  assert.deepEqual(timelineLabel("condition.void", { reason: "重複のため" }), { label: "条件を無効にした", note: "重複のため" });
  assert.equal(timelineLabel("document.html"), null);
  assert.equal(timelineLabel("document.store"), null);
  assert.ok(TIMELINE_ACTIONS.includes("gmail.send") && TIMELINE_ACTIONS.includes("cloudsign.applied"));
});

test("経過：作品・条件・文書・支払・計算書の記録を新しい順に。計算書は文書を開く。次の頁の目印を返す", async () => {
  let seen: unknown[] = [];
  const rows = [
    { id: 30, occurred_at: "2026-12-09T01:00:00Z", actor: "a", action: "royalty.finalize", target_type: "statement", target_id: 4, detail: {}, ref_no: "ARC-ROY-1", ref_name: "許諾料の計算書", statement_document_id: 77 },
    { id: 20, occurred_at: "2026-12-08T01:00:00Z", actor: "a", action: "document.html", target_type: "document", target_id: 5, detail: {}, ref_no: null, ref_name: null, statement_document_id: null },
    { id: 10, occurred_at: "2026-12-07T01:00:00Z", actor: "b", action: "condition.create", target_type: "condition", target_id: 3, detail: {}, ref_no: "CL-1", ref_name: "猫 作者", statement_document_id: null }
  ];
  const q = { query: async (_sql: string, params: unknown[]) => { seen = params; return { rows }; } } as any;
  const r = await new WorkTimelineService(q).forWork(1, { limit: 2, kind: null });
  assert.equal(seen[0], 1);
  assert.equal(seen[4], 3, "1 件多く取って続きがあるかを見る");
  assert.equal(r.more, true);
  assert.equal(r.nextBefore, 20);
  assert.deepEqual(r.items.map((i) => [i.id, i.kind, i.refId, i.label]), [[30, "statement", 77, "許諾料の計算書を確定した"]]);
});
