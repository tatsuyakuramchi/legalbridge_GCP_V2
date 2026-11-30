import test from "node:test";
import assert from "node:assert/strict";
import { FakeDatabase } from "../core/fake-db.js";
import { gateReason, OrdersService, revisionDocumentNo } from "./service.js";

// 文書の側は使わないテストだけ（発行の流れは手元の Postgres で確かめた）。
const noDocs = {} as never;
const svc = (rows: (t: string) => Array<Record<string, unknown>> | undefined = () => undefined) => {
  const db = new FakeDatabase((t) => rows(t));
  return { db, s: new OrdersService(db, noDocs) };
};
const head = (over: Record<string, unknown> = {}) => (t: string) =>
  t.includes("FROM orders WHERE id = $1 FOR UPDATE") ? [{ id: 1, order_no: "ARC-PO-2027-0001", style: "evolving", state: "drafting", ...over }]
  : t.includes("FROM order_lines WHERE order_id = $1 AND condition_id") ? [{ "?column?": 1 }]
  : undefined;

test("版の書類番号：第 1 版は発注番号そのもの、第 2 版から -v2（訂正版の -R2 とは別）", () => {
  assert.equal(revisionDocumentNo("ARC-PO-2027-0001", 1), "ARC-PO-2027-0001");
  assert.equal(revisionDocumentNo("ARC-PO-2027-0001", 3), "ARC-PO-2027-0001-v3");
});

test("発行を止める理由：差分なし・補充／変更（次の段階）・止める欄・必須の未入力", () => {
  assert.match(gateReason("none", [], [])!, /変わったところがありません/);
  assert.match(gateReason("supplement", [], [])!, /補充の書面は、次の段階/);
  assert.match(gateReason("initial", [{ conditionId: 1, key: "rights", label: "権利の帰属", message: "No.1 の権利の帰属が空です" }], [])!,
    /No\.1 の権利の帰属が空です/);
  assert.match(gateReason("initial_provisional", [], ["受注者名"])!, /受注者名/);
  assert.equal(gateReason("initial_provisional", [], []), null);
});

test("未定にできるのは未定にできる欄だけ。理由と予定日が必須で、予定日は日付", async () => {
  const { s, db } = svc(head());
  await assert.rejects(s.setField(1, { conditionId: 5, key: "rights", state: "open", reason: "x", dueOn: "2027-01-01" }, "a"),
    /権利の帰属は未定にできません/);
  await assert.rejects(s.setField(1, { conditionId: 5, key: "spec", state: "open", reason: "検討中" }, "a"), /理由と予定日/);
  await assert.rejects(s.setField(1, { conditionId: 5, key: "spec", state: "open", reason: "検討中", dueOn: "1月末" }, "a"), /2027-01-31 の形/);
  await assert.rejects(s.setField(1, { conditionId: null, key: "PAYMENT_DAY", state: "blank" }, "a"), /空のままにできません/);
  await assert.rejects(s.setField(1, { conditionId: null, key: "NOPE", state: "set", value: "x" }, "a"), /欄 NOPE はありません/);
  assert.equal(db.all("INSERT INTO order_fields").length, 0, "どれも書かない");
});

test("仕様が決まっている発注には未定を置けない", async () => {
  const { s } = svc(head({ style: "fixed" }));
  await assert.rejects(s.setField(1, { conditionId: 5, key: "spec", state: "open", reason: "検討中", dueOn: "2027-01-15" }, "a"),
    /仕様が決まっている発注/);
});

test("未発行の台帳で未定にしても延長・確定の経過は残さない。発行後の予定日の変更は延長として残す", async () => {
  const draft = svc(head());
  const r1 = await draft.s.setField(1, { conditionId: 5, key: "spec", state: "open", reason: "検討中", dueOn: "2027-01-15" }, "a");
  assert.equal(r1.extended, false);
  assert.equal(draft.db.all("INSERT INTO order_events").length, 0);
  const prevOpen = (t: string) => t.includes("SELECT state, due_on, reason, extended_count")
    ? [{ state: "open", due_on: "2027-01-15", reason: "検討中", extended_count: 1 }] : head({ state: "active" })(t);
  const issued = svc(prevOpen);
  const r2 = await issued.s.setField(1, { conditionId: 5, key: "spec", state: "open", reason: "検討中", dueOn: "2027-02-15" }, "a");
  assert.equal(r2.extended, true);
  assert.match(r2.warning ?? "", /延長は 2 回目/, "延長は 1 回まで（D13）");
  const ev = issued.db.find("INSERT INTO order_events")!;
  assert.equal(ev.params[2], "extend");
  const confirm = svc(prevOpen);
  const r3 = await confirm.s.setField(1, { conditionId: 5, key: "spec", state: "set", value: "A4 縦", basis: "1/20 のメール" }, "a");
  assert.equal(r3.confirmed, true);
  assert.equal(confirm.db.find("INSERT INTO order_events")!.params[2], "confirm");
});

test("明細に無い条件の欄は入れられない。完了・無効の台帳は変えられない", async () => {
  const { s } = svc((t) => t.includes("FOR UPDATE") ? head()(t) : undefined);
  await assert.rejects(s.setField(1, { conditionId: 99, key: "spec", state: "set", value: "x" }, "a"), /明細に条件 99 はありません/);
  const closed = svc(head({ state: "closed" }));
  await assert.rejects(closed.s.setField(1, { conditionId: null, key: "REMARKS", state: "set", value: "x" }, "a"), /完了/);
});

test("手で入れられる経過は提出・変更の求め・協議の申出・校了の通知・記録だけ", async () => {
  const { s } = svc(head());
  await assert.rejects(s.addEvent(1, { type: "deemed_receipt", occurredOn: "2027-01-10" }, "a"), /みなし受領は手で入れられません/);
  await assert.rejects(s.addEvent(1, { type: "submission", occurredOn: "1/10" }, "a"), /日付は/);
});

test("表でまとめて保存：1 つのトランザクションで当て、通らない欄があれば何件目かを示して何も書かない", async () => {
  const bad = svc(head());
  await assert.rejects(bad.s.setFields(1, [
    { conditionId: 5, key: "spec", state: "set", value: "A4" },
    { conditionId: 5, key: "rights", state: "open", reason: "x", dueOn: "2027-01-01" }
  ], null, "a"), /2 件目：権利の帰属は未定にできません/);
  assert.equal(bad.db.all("INSERT INTO order_fields").length, 0);
  const ok = svc(head());
  const r = await ok.s.setFields(1, [
    { conditionId: 5, key: "spec", state: "set", value: "A4" },
    { conditionId: 5, key: "qty", state: "open", reason: "検討中", dueOn: "2027-01-15" }
  ], null, "a");
  assert.equal(r.count, 2);
  assert.equal(ok.db.all("INSERT INTO order_fields").length, 2);
  assert.equal(ok.db.all("FOR UPDATE").length, 1, "台帳のロックは 1 回");
  assert.ok(ok.db.find("BEGIN") && ok.db.find("COMMIT"));
  await assert.rejects(ok.s.setFields(1, [], null, "a"), /直した欄がありません/);
});

test("通知先の追加は行の並びで入れる", async () => {
  const { s } = svc(head());
  await assert.rejects(s.setField(1, { conditionId: null, key: "notice_contacts", state: "set", value: "◯◯" }, "a"), /行（役割・氏名・連絡先）の並び/);
  const ok = svc(head());
  await ok.s.setField(1, { conditionId: null, key: "notice_contacts", state: "set", value: [{ label: "CC", name: "法務", contact: "x@y" }] }, "a");
  assert.equal(ok.db.all("INSERT INTO order_fields").length, 1);
});
