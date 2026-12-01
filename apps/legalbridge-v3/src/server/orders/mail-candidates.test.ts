import test from "node:test";
import assert from "node:assert/strict";
import { FakeDatabase } from "../core/fake-db.js";
import { readMail, type InboundMail } from "../integrations/email-intake.js";
import { EmailIntakeService } from "../integrations/email-intake-service.js";
import { extractLinks, guessLine, noteOrderMail } from "./mail-candidates.js";
import { OrdersService } from "./service.js";

const mail = (over: Partial<InboundMail> = {}): InboundMail => ({
  messageId: "m-1", threadId: "t-1", rfcMessageId: null,
  from: "山田 <yamada@studio.example>", fromName: "山田", to: ["po@example.test"],
  subject: "Re: ARC-PO-2026-0005-v2 カード絵柄 初校のご提出",
  body: "初校をお送りします。\nhttps://xgf.nu/abcd ご確認ください。\n入力ページ https://lb.example.test/internal/orders?t=o.6.x",
  receivedAt: "2026-12-01T02:00:00Z", attachments: [], ...over
});

test("リンクは提出物の置き場だけ（事業部の入力ページは除く）。品目名が 1 つだけ出てくればその品目", () => {
  assert.deepEqual(extractLinks(mail().body), ["https://xgf.nu/abcd"]);
  assert.deepEqual(extractLinks("https://a.example/x。https://a.example/x"), ["https://a.example/x"]);
  const lines = [{ conditionId: 7, name: "キービジュアル制作" }, { conditionId: 8, name: "カード絵柄（12点）" }];
  assert.equal(guessLine("カード絵柄 初校", lines), 8, "括弧書きを外して当てる");
  assert.equal(guessLine("キービジュアル制作とカード絵柄", lines), null, "2 つ出てくれば決めない");
  assert.equal(guessLine("ご連絡", lines), null);
});

const db = (o: { staff?: boolean; state?: string; table?: boolean; inserted?: boolean } = {}) => new FakeDatabase((t) => {
  if (t.includes("to_regclass('v3.order_mail_candidates')")) return [{ t: o.table === false ? null : "v3.order_mail_candidates" }];
  if (t.includes("FROM orders WHERE order_no = $1")) return [{ id: 6, order_no: "ARC-PO-2026-0005", title: "SS大富豪", state: o.state ?? "active" }];
  if (t.includes("FROM staff WHERE lower(email)")) return o.staff ? [{ x: 1 }] : [];
  if (t.includes("FROM order_lines l JOIN conditions c")) return [{ condition_id: 7, name: "キービジュアル制作" }, { condition_id: 8, name: "カード絵柄（12点）" }];
  if (t.includes("INSERT INTO order_mail_candidates")) return o.inserted === false ? [] : [{ id: 31 }];
  if (t.includes("INSERT INTO notifications")) return [{ id: 1 }];
  return undefined;
});

test("候補にする：発注番号（枝番 -v2 は読み飛ばす）・社外から・リンクか添付。品目を当て、法務に通知", async () => {
  const d = db();
  const got = await noteOrderMail(d, mail(), readMail(mail()));
  assert.deepEqual(got, { orderId: 6, candidateId: 31 });
  const ins = d.find("INSERT INTO order_mail_candidates")!;
  assert.equal(ins.params[3], "yamada@studio.example");
  assert.equal(ins.params[9], JSON.stringify(["https://xgf.nu/abcd"]));
  assert.equal(ins.params[10], 8, "件名のカード絵柄で品目を当てる");
  assert.match(String(d.find("INSERT INTO notifications")!.params[3]), /ARC-PO-2026-0005 提出の候補/);
});

test("候補にしない：社員から・添付もリンクも無い・進行中でない台帳・228 の前・同じメール", async () => {
  assert.equal(await noteOrderMail(db({ staff: true }), mail(), readMail(mail())), null, "事業部・法務からは提出ではない");
  const plain = mail({ body: "承知しました" });
  assert.equal(await noteOrderMail(db(), plain, readMail(plain)), null);
  assert.equal(await noteOrderMail(db({ state: "drafting" }), mail(), readMail(mail())), null);
  assert.equal(await noteOrderMail(db({ table: false }), mail(), readMail(mail())), null);
  const dup = db({ inserted: false });
  assert.equal(await noteOrderMail(dup, mail(), readMail(mail())), null);
  assert.equal(dup.find("INSERT INTO notifications"), undefined, "二度目は通知しない");
  const withFile = mail({ body: "添付します", attachments: [{ filename: "初校.pdf", mimeType: "application/pdf", size: 10 }] });
  assert.ok(await noteOrderMail(db(), withFile, readMail(withFile)), "添付だけでも候補");
});

test("メールの取り込み：台帳の発注番号で台帳の案件に当て、候補も作る", async () => {
  const d = new FakeDatabase((t) => {
    if (t.includes("to_regclass('v3.orders')")) return [{ t: "v3.orders" }];
    if (t.includes("FROM orders o JOIN matters m")) return [{ id: 1, matter_no: "MTR-2026-0001" }];
    if (t.includes("to_regclass('v3.order_mail_candidates')")) return [{ t: "v3.order_mail_candidates" }];
    if (t.includes("FROM orders WHERE order_no = $1")) return [{ id: 6, order_no: "ARC-PO-2026-0005", title: "x", state: "active" }];
    if (t.includes("INSERT INTO order_mail_candidates")) return [{ id: 31 }];
    return undefined;
  });
  const r = await new EmailIntakeService(d).accept(mail());
  assert.equal(r.action, "linked");
  assert.equal(r.matterId, 1);
  assert.deepEqual(r.orderCandidate, { orderId: 6, candidateId: 31 });
});

test("候補を提出として記録：品目は明細から選ぶ。経過は submission（via = mail、元のメール）。確かめ済みは断る", async () => {
  const cand = { id: 31, order_id: 6, state: "pending", mail_message_id: "m-1", subject: "初校", from_email: "yamada@studio.example",
                 from_name: "山田", attachments: [{ filename: "初校.pdf" }], links: [] };
  const mk = (o: { state?: string; line?: boolean; orderState?: string } = {}) => new FakeDatabase((t) => {
    if (t.includes("FROM orders WHERE id = $1 FOR UPDATE")) return [{ id: 6, order_no: "ARC-PO-2026-0005", style: "evolving", state: o.orderState ?? "active" }];
    if (t.includes("FROM order_mail_candidates WHERE id = $1 AND order_id = $2 FOR UPDATE")) return [{ ...cand, state: o.state ?? "pending" }];
    if (t.includes("FROM order_lines WHERE order_id = $1 AND condition_id = $2")) return o.line === false ? [] : [{ x: 1 }];
    if (t.includes("INSERT INTO order_events")) return [{ id: 90 }];
    return undefined;
  });
  const d = mk();
  const r = await new OrdersService(d, {} as never).acceptMailCandidate(6, 31, { conditionId: 8, occurredOn: "2026-12-01", stage: "final_candidate" }, "legal@example.test");
  assert.equal(r.id, 90);
  const ev = d.find("INSERT INTO order_events")!;
  assert.match(ev.text, /'submission', \$3::date, \$4, 'mail', \$5/);
  assert.equal(ev.params[4], "m-1");
  assert.match(String(ev.params[5]), /"stage":"校了の候補"/);
  assert.ok(d.find("SET state = 'accepted', event_id = $2"));
  await assert.rejects(new OrdersService(mk({ state: "accepted" }), {} as never).acceptMailCandidate(6, 31, { conditionId: 8, occurredOn: "2026-12-01" }, "x"), /確かめ済み/);
  await assert.rejects(new OrdersService(mk({ line: false }), {} as never).acceptMailCandidate(6, 31, { conditionId: 99, occurredOn: "2026-12-01" }, "x"), /品目を選んで/);
  await assert.rejects(new OrdersService(mk({ orderState: "drafting" }), {} as never).acceptMailCandidate(6, 31, { conditionId: 8, occurredOn: "2026-12-01" }, "x"), /発行前/);
});
