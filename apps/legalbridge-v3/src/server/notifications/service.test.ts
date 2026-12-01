import test from "node:test";
import assert from "node:assert/strict";
import { FakeDatabase } from "../core/fake-db.js";
import { NotificationService, type NotificationMail } from "./service.js";

const draft: NotificationMail = { to: ["asai@example.test"], cc: ["legal@example.test"], subject: "【発注台帳】件名", body: "本文", orderId: 5 };

const setup = (o: { claimable?: boolean; existing?: Record<string, unknown> | null } = {}) => {
  const db = new FakeDatabase((t) => {
    if (t.includes("SET mail_sent_at = now()")) return o.claimable === false ? [] : [{ mail: draft, mail_sent_at: new Date("2027-01-08T00:10:00Z") }];
    if (t.includes("SELECT mail, mail_sent_at, mail_sent_by FROM notifications")) return o.existing ? [o.existing] : [];
    return undefined;
  });
  return { db, svc: new NotificationService(db) };
};

test("下書きのメールを送る：先に送信済みの印を付けてから送る。件名・本文は直せる（宛先は直さない）", async () => {
  const s = setup();
  const sent: NotificationMail[] = [];
  const r = await s.svc.sendMail(3, "asai@example.test", { body: "直した本文" }, async (mail) => { sent.push(mail); return { sent: true }; });
  assert.deepEqual(r.to, ["asai@example.test"]);
  assert.equal(sent[0].subject, "【発注台帳】件名");
  assert.equal(sent[0].body, "直した本文");
  assert.match(s.db.find("SET mail_sent_at = now()")!.text, /mail_sent_at IS NULL/, "送信済みのものには印を付けない（二度送らない）");
  assert.ok(s.db.find("SET mail = $2::jsonb"), "直して送ったら、送った中身を残す");
});

test("送れなかったら印を戻す。送信済み・下書きの無い通知は断る", async () => {
  const s = setup();
  await assert.rejects(s.svc.sendMail(3, "a@x.test", {}, async () => ({ sent: false, reason: "宛先が許可リストにありません" })),
    /メールを送れませんでした（宛先が許可リストにありません）/);
  assert.ok(s.db.find("SET mail_sent_at = NULL"));
  const done = setup({ claimable: false, existing: { mail: draft, mail_sent_at: new Date("2027-01-08T01:00:00Z"), mail_sent_by: "b@x.test" } });
  await assert.rejects(done.svc.sendMail(3, "a@x.test", {}, async () => ({ sent: true })), /送信済みです（2027-01-08 10:00・b@x.test）/);
  const none = setup({ claimable: false, existing: { mail: null } });
  await assert.rejects(none.svc.sendMail(3, "a@x.test", {}, async () => ({ sent: true })), /送るメールがありません/);
});

test("一覧：法務にだけ下書きを見せ、まとめるときは下書きの付いたほうを見せる", async () => {
  const s = setup();
  await s.svc.list("asai@example.test", true);
  const q = s.db.find("DISTINCT ON (n.kind, n.title, n.body)")!.text;
  assert.match(q, /CASE WHEN \$2::boolean THEN n\.mail END AS mail/);
  assert.match(q, /\(\$2::boolean AND n\.mail IS NOT NULL\) DESC, n\.id DESC/);
});
