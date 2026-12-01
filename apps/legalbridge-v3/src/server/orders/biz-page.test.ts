import test from "node:test";
import assert from "node:assert/strict";
import { bizAction, bizLink, bizPageHtml, bizView, makeBizToken, verifyBizToken } from "./biz-page.js";
import { makeUploadToken } from "../intake/upload-service.js";
import type { OrdersService } from "./service.js";

const SECRET = "test-secret-0123456789";

test("入力ページのリンク：台帳の番号を署名つきで持ち、改ざん・期限切れ・資料アップロードの鍵は断る", () => {
  const token = makeBizToken(SECRET, 5);
  assert.equal(verifyBizToken(SECRET, token), 5);
  assert.throws(() => verifyBizToken(SECRET, token.replace(".5.", ".6.")), /リンクが正しくありません/);
  assert.throws(() => verifyBizToken("other-secret-0123456789", token), /リンクが正しくありません/);
  const old = makeBizToken(SECRET, 5, Date.now() - 31 * 24 * 3600 * 1000);
  assert.throws(() => verifyBizToken(SECRET, old), /有効期限（30 日）が切れています/);
  assert.throws(() => verifyBizToken(SECRET, makeUploadToken(SECRET, "m", 5)), /リンクが正しくありません/, "用途の違う鍵は使えない");
  assert.throws(() => verifyBizToken("", token), /設定がありません/);
  assert.equal(bizLink({ secret: SECRET, publicBaseUrl: "https://lb.example.test/" }, 5).url?.startsWith("https://lb.example.test/internal/orders?t=o.5."), true);
  assert.match(bizLink({ secret: "", publicBaseUrl: "https://x" }, 5).reason ?? "", /UPLOAD_SIGNING_SECRET/);
});

const order = (over: Record<string, unknown> = {}) => ({
  id: 5, orderNo: "ARC-PO-2027-0010", title: "SS大富豪 <グラフィック>", state: "active",
  counterparty: { id: 4, name: "テスト社" }, contactStaff: { id: 1, name: "浅井", email: "asai@example.test", department: "制作部" },
  lines: [{ conditionId: 7, name: "キービジュアル" }, { conditionId: 8, name: "カード絵柄" }],
  fields: [{ conditionId: 7, key: "spec", state: "open", reason: "検討中", dueOn: "2027-01-15", extendedCount: 0, value: null },
           { conditionId: 8, key: "qty", state: "open", reason: "点数", dueOn: "2027-01-20", extendedCount: 1, value: null }],
  events: [{ id: 1, conditionId: 8, type: "submission", label: "提出", occurredOn: "2027-01-05", status: "active", detail: { note: "初校" } }],
  ...over
});
const stub = (over: Record<string, unknown> = {}, kind = "supplement") => {
  const calls: Array<{ fn: string; args: unknown[] }> = [];
  const svc = {
    get: async () => order(over),
    setField: async (...args: unknown[]) => { calls.push({ fn: "setField", args }); return {}; },
    addEvent: async (...args: unknown[]) => { calls.push({ fn: "addEvent", args }); return {}; },
    outlook: async () => ({ kind, canIssue: true, reason: null, blockers: [] }),
    issue: async (...args: unknown[]) => { calls.push({ fn: "issue", args }); return { documentNo: "ARC-PO-2027-0010-v2" }; }
  } as unknown as OrdersService;
  return { svc, calls };
};

test("確定：値と根拠が要る。数量・単価は数に直す。経過は biz_page、入れた人は担当者", async () => {
  const s = stub();
  await assert.rejects(bizAction(s.svc, 5, { action: "confirm", conditionId: "7", key: "spec", value: "A4" }), /確定の根拠/);
  await bizAction(s.svc, 5, { action: "confirm", conditionId: "7", key: "spec", value: "A4 縦", basis: "1/10 のメール" });
  const [id, input, actor] = s.calls[0].args as [number, Record<string, unknown>, string];
  assert.equal(id, 5);
  assert.deepEqual(input, { conditionId: 7, key: "spec", state: "set", value: "A4 縦", basis: "1/10 のメール", via: "biz_page" });
  assert.equal(actor, "biz:asai@example.test");
  await bizAction(s.svc, 5, { action: "confirm", conditionId: "8", key: "qty", value: "12", basis: "電話" });
  assert.deepEqual((s.calls[1].args[1] as Record<string, unknown>).value, { quantity: 12 });
  await assert.rejects(bizAction(s.svc, 5, { action: "confirm", conditionId: "8", key: "qty", value: "十二", basis: "x" }), /数で入れて/);
  await assert.rejects(bizAction(s.svc, 5, { action: "confirm", conditionId: "9", key: "spec", value: "x", basis: "x" }), /見つかりません/);
});

test("延長は何回でもできる（延長済みでも延ばせる）。新しい予定期日は今日以降", async () => {
  const s = stub();
  await bizAction(s.svc, 5, { action: "extend", conditionId: "8", key: "qty", dueOn: "2099-01-01", reason: "点数の再調整" });
  assert.equal(s.calls.length, 1, "1 回延長済みの事項も延ばせる");
  s.calls.length = 0;
  await assert.rejects(bizAction(s.svc, 5, { action: "extend", conditionId: "7", key: "spec", dueOn: "2000-01-01", reason: "x" }), /今日以降/);
  await bizAction(s.svc, 5, { action: "extend", conditionId: "7", key: "spec", dueOn: "2099-01-01", reason: "方向の再検討" });
  assert.deepEqual(s.calls[0].args[1], { conditionId: 7, key: "spec", state: "open", reason: "方向の再検討", dueOn: "2099-01-01", via: "biz_page" });
});

test("提出・校了・変更の求めは経過に（via = biz_page）。先の日付・品目なしは断る", async () => {
  const s = stub();
  await assert.rejects(bizAction(s.svc, 5, { action: "final_notice", conditionId: "", occurredOn: "2026-01-01" }), /品目を選んで/);
  await assert.rejects(bizAction(s.svc, 5, { action: "submission", conditionId: "8", occurredOn: "2099-01-01" }), /今日までの日付/);
  await bizAction(s.svc, 5, { action: "submission", conditionId: "8", occurredOn: "2026-01-05", stage: "final_candidate", note: "第2稿" });
  assert.deepEqual(s.calls[0].args[1], { type: "submission", conditionId: 8, occurredOn: "2026-01-05",
    detail: { note: "第2稿", stage: "校了の候補" }, via: "biz_page" });
  await bizAction(s.svc, 5, { action: "change_request", conditionId: "", category: "redo", note: "方向を変えたい", impact: "1 週間" });
  const ev = s.calls[1].args[1] as Record<string, any>;
  assert.equal(ev.type, "change_request");
  assert.equal(ev.conditionId, null);
  assert.equal(ev.detail.categoryLabel, "提出物の作り直し");
  await assert.rejects(bizAction(s.svc, 5, { action: "change_request", category: "other", note: "x" }), /区分を選んで/);
});

test("補充の書面：補充なら出す。変更が混ざれば補充にあたるところだけ先に出す。変更だけなら断る。発行前・終わった台帳では何もしない", async () => {
  const ok = stub();
  const r = await bizAction(ok.svc, 5, { action: "issue_supplement" });
  assert.match(r.message, /ARC-PO-2027-0010-v2/);
  assert.deepEqual(ok.calls[0].args.slice(1), ["biz:asai@example.test", {}, "biz_page", { supplementOnly: true }]);
  const split = stub({}, "split");
  assert.match((await bizAction(split.svc, 5, { action: "issue_supplement" })).message, /変更にあたる内容は、法務が変更の書面で出します/);
  assert.deepEqual(split.calls[0].args[4], { supplementOnly: true });
  await assert.rejects(bizAction(stub({}, "change").svc, 5, { action: "issue_supplement" }), /変更にあたる内容だけ/);
  await assert.rejects(bizAction(stub({ state: "drafting" }).svc, 5, { action: "submission" }), /まだ発行されていない/);
  await assert.rejects(bizAction(stub().svc, 5, { action: "delete" }), /この操作はできません/);
});

test("ページ（品目 × 段の表）：未定の事項・提出・校了。延長済みでも延ばせる。未定が残る品目は校了のボタンを出さない", async () => {
  const v = await bizView(stub().svc, 5);
  assert.deepEqual(v.lines.map((l) => [l.name, l.open.map((f) => [f.label, f.extended]), l.submissions]),
    [["キービジュアル", [["仕様", 0]], 0], ["カード絵柄", [["数量", 1]], 1]]);
  const html = bizPageHtml(makeBizToken(SECRET, 5), v, "2027-01-08");
  assert.match(html, /SS大富豪 &lt;グラフィック&gt;/);
  assert.match(html, /<th>未定の事項[\s\S]*<th>提出[\s\S]*<th>校了・受領[\s\S]*<th>検収書[\s\S]*<th>支払/);
  assert.equal((html.match(/data-open="dlg-extend"/g) ?? []).length, 2, "延長済みの事項にも延長のボタンを出す");
  assert.match(html, /延長 1 回/);
  assert.equal((html.match(/data-open="dlg-final"/g) ?? []).length, 0, "未定が残る品目は校了にできない");
  assert.match(html, /未定の事項を先に確定/);
  // 受領した品目は検収書・支払の段に状態が出る（見るだけ）。
  const received = { ...v, lines: [{ ...v.lines[0], open: [], received: "2027-01-05", deemed: false,
    settlement: { label: "検収書", documentNo: null }, payment: { payOn: "2027-02-28", status: null, paymentNo: null } }] };
  const h2 = bizPageHtml(makeBizToken(SECRET, 5), received, "2027-01-08");
  assert.match(h2, /受領 2027年1月5日/);
  assert.match(h2, /検収書：作成待ち/);
  assert.match(h2, /期日 2027年2月28日/);
  const closed = bizPageHtml(makeBizToken(SECRET, 5), { ...v, state: "closed" }, "2027-01-08");
  assert.doesNotMatch(closed, /data-open=/, "終わった台帳ではボタンを出さない");
});

test("納期の確定は 2027/1/31 の形を日付（2027-01-31）にそろえる。確定の入力欄は欄の種類に合わせる", async () => {
  const s = stub({ fields: [{ conditionId: 7, key: "due", state: "open", reason: "日程調整中", dueOn: "2027-01-15", extendedCount: 0, value: null }] });
  await bizAction(s.svc, 5, { action: "confirm", conditionId: "7", key: "due", value: "2027/2/5", basis: "メール" });
  assert.equal((s.calls[0].args[1] as Record<string, unknown>).value, "2027-02-05");
  const html = bizPageHtml(makeBizToken(SECRET, 5), await bizView(s.svc, 5), "2027-01-08");
  assert.match(html, /data-input="date_or_text"/);
  assert.match(html, /data-for="longtext"[\s\S]*data-for="line"/);
});

test("発注全体の未定の事項は、台帳の欄の名前で出す（内部の名前 OVERALL_DUE を出さない）", async () => {
  const s = stub({ fields: [{ conditionId: null, key: "OVERALL_DUE", state: "open", reason: "全体の日程を調整中", dueOn: "2027-01-31", extendedCount: 0, value: null }] });
  const v = await bizView(s.svc, 5);
  assert.equal(v.orderOpen[0].label, "全体の校了予定");
  const html = bizPageHtml(makeBizToken(SECRET, 5), v, "2027-01-08");
  assert.match(html, /全体の校了予定：未定/);
  assert.doesNotMatch(html, /OVERALL_DUE：/);
});
