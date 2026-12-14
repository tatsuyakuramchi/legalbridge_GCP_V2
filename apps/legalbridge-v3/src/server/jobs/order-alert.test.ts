import test from "node:test";
import assert from "node:assert/strict";
import { FakeDatabase } from "../core/fake-db.js";
import { OrderAlertJob, type OrderAlertDelivery } from "./order-alert.js";
import { DEFAULT_ORDER_ALERT, parseOrderAlertSettings, whenToAlert } from "../ops/order-alert-settings.js";

type Rows = Array<Record<string, unknown>>;
const head = { id: 5, order_no: "ARC-PO-2027-0010", title: "SS大富豪 グラフィック制作", contact_email: "asai@example.test", slack_user_id: "U0123456" };
const snapshot = { order: {}, lines: [
  { conditionId: 8, name: "カード絵柄", fields: { due: { state: "set", text: "2027-01-08" } } },
  { conditionId: 9, name: "ラフ案", fields: { due: { state: "set", text: "2026年12月の各週" } } }
] };

const setup = (o: { settings?: unknown; open?: Rows; snap?: boolean; events?: Rows; inspect?: Rows; change?: Rows; ext?: Rows;
                    sent?: string[]; contact?: boolean; today?: string } = {}) => {
  const db = new FakeDatabase((t, p) => {
    if (t.includes("FROM settings WHERE key")) return o.settings === undefined ? [] : [{ value: o.settings }];
    if (t.includes("f.extended_count >= 1")) return o.ext ?? [];
    if (t.includes("FROM order_fields f")) return o.open ?? [];
    if (t.includes("DISTINCT ON (d.order_id)")) return o.snap ? [{ order_id: 5, order_snapshot: snapshot }] : [];
    if (t.includes("SELECT order_id, condition_id, event_type FROM order_events")) return o.events ?? [];
    if (t.includes("JOIN condition_events ce")) return o.inspect ?? [];
    if (t.includes("event_type = 'change_request'")) return o.change ?? [];
    if (t.includes("FROM orders o LEFT JOIN staff s")) return [o.contact === false ? { ...head, contact_email: null, slack_user_id: null } : head];
    if (t.includes("FROM audit_events WHERE idempotency_key")) return (o.sent ?? []).includes(String(p[0])) ? [{ x: 1 }] : [];
    return undefined;
  });
  const calls: Array<{ via: string; to: string }> = [];
  const delivery: OrderAlertDelivery = {
    app: async ({ audience, email, mail }) => {
      calls.push({ via: "app", to: audience === "legal" ? "legal" : String(email) });
      if (mail) calls.push({ via: "draft", to: [...mail.to, ...mail.cc.map((c) => `cc:${c}`)].join(",") });
      return true;
    },
    slack: async ({ recipient }) => { calls.push({ via: "slack", to: recipient }); return true; }
  };
  const job = new OrderAlertJob({ database: db, delivery, today: () => o.today ?? "2027-01-08", baseUrl: "https://lb.example.test",
                                  deem: async () => ({ deemed: [] }) });
  return { db, calls, job };
};
const openRow = (due: string) => ({ order_id: 5, condition_id: 7, field_key: "spec", reason: "世界観の方向性を検討中", due_on: due, item: "キービジュアル" });

test("知らせる日・繰り返しの判定：知らせる日は最初の宛先、繰り返しは何日後から（平日ごと）", () => {
  const r = DEFAULT_ORDER_ALERT.rules.open_item; // [-7, -1, 0]、平日ごと 1 日後から
  assert.equal(whenToAlert(r, -7, true), "first");
  assert.equal(whenToAlert(r, -3, true), null);
  assert.equal(whenToAlert(r, 0, false), "first", "知らせる日は週末でも");
  assert.equal(whenToAlert(r, 2, true), "repeat");
  assert.equal(whenToAlert(r, 2, false), null, "繰り返しは平日だけ");
  assert.equal(whenToAlert({ ...r, repeat: "none" }, 5, true), null);
  assert.equal(whenToAlert({ ...r, repeat: "daily" }, 5, false), "repeat");
});

test("未確定事項：予定期日の 7 日前は担当者へ。メールは送らず、法務の通知に担当者宛ての下書きを付ける", async () => {
  const s = setup({ settings: { legalEmails: ["legal@example.test"] }, open: [openRow("2027-01-15")] });
  const r = await s.job.run();
  const a = r.alerts.find((x) => x.rule === "open_item")!;
  assert.equal(a.phase, "first");
  assert.match(a.title, /未確定事項（定める予定期日まで あと 7 日）/);
  assert.deepEqual(a.delivered, { app: 2, slack: 0, draft: 1 });
  // 送信を押すのは法務なので、担当者だけ宛ての知らせでも下書きは法務の通知に付ける。
  assert.deepEqual(s.calls.map((c) => `${c.via}:${c.to}`).sort(), ["app:asai@example.test", "app:legal", "draft:asai@example.test"]);
  const p = await setup({ open: [openRow("2027-01-15")] }).job.run({ preview: true });
  assert.match(p.alerts[0].body ?? "", /補充の書面[\s\S]*https:\/\/lb\.example\.test\/#\/orders\/5/);
});

test("未確定事項：予定期日を過ぎたら平日ごとに繰り返し、繰り返しは担当者と法務へ", async () => {
  const s = setup({ settings: { legalEmails: ["legal@example.test"] }, open: [openRow("2027-01-05")] }); // 3 日後（金曜）
  const r = await s.job.run();
  const a = r.alerts.find((x) => x.rule === "open_item")!;
  assert.equal(a.phase, "repeat");
  assert.match(a.title, /定める予定期日から 3 日/);
  assert.deepEqual(a.to, ["contact", "legal"]);
  assert.ok(s.calls.some((c) => c.via === "draft" && c.to === "asai@example.test,cc:legal@example.test"), "法務へも出す繰り返しは、法務のメールの宛先を CC に");
  const weekend = await setup({ open: [openRow("2027-01-05")], today: "2027-01-09" }).job.run();
  assert.equal(weekend.alerts.length, 0, "土曜は繰り返さない");
});

test("納品：納期（日付のもの）が今日で受領がまだ。提出の有無で文面を変える。受領すれば外れる", async () => {
  const none = await setup({ snap: true }).job.run({ preview: true });
  const d = none.alerts.filter((x) => x.rule === "delivery");
  assert.equal(d.length, 1, "日付でない納期（ラフ案）は対象にしない");
  assert.match(d[0].body ?? "", /提出の記録がありません/);
  const sub = await setup({ snap: true, events: [{ order_id: 5, condition_id: 8, event_type: "submission" }] }).job.run({ preview: true });
  assert.match(sub.alerts[0].body ?? "", /校了の通知を記録/);
  const done = await setup({ snap: true, events: [{ order_id: 5, condition_id: 8, event_type: "final_notice" }] }).job.run({ preview: true });
  assert.equal(done.alerts.filter((x) => x.rule === "delivery").length, 0);
});

test("検収書：受領日に法務へ（準委任は役務提供完了通知書）、7 日後から平日ごとに法務と担当者へ", async () => {
  const row = { id: 41, order_id: 5, condition_id: 8, event_type: "deemed_receipt", occurred_on: "2027-01-08",
                detail: { payOn: "2027-02-28", amount: 360000 }, item: "カード絵柄", contract_form: "請負" };
  const first = await setup({ inspect: [row] }).job.run({ preview: true });
  assert.match(first.alerts[0].title, /検収書（受領日が今日）/);
  assert.deepEqual(first.alerts[0].to, ["legal"]);
  assert.match(first.alerts[0].body ?? "", /カード絵柄 の検収書[\s\S]*みなし受領[\s\S]*2027年2月28日/);
  const six = await setup({ inspect: [row], today: "2027-01-14" }).job.run({ preview: true });
  assert.equal(six.alerts.filter((a) => a.rule === "inspection").length, 0, "受領から 6 日目はまだ催促しない");
  const later = await setup({ inspect: [{ ...row, contract_form: "準委任" }], today: "2027-01-15" }).job.run({ preview: true });
  assert.equal(later.alerts[0].phase, "repeat");
  assert.deepEqual(later.alerts[0].to, ["legal", "contact"]);
  assert.match(later.alerts[0].body ?? "", /役務提供完了通知書/);
});

test("変更の書面と延長。延長は何回でもよく、延長のたびに 1 回知らせる（回数を鍵に入れ、日付は入れない）", async () => {
  const s = setup({
    change: [{ id: 50, order_id: 5, occurred_on: "2027-01-05", detail: { note: "色数を増やす" }, item: "ロゴ" }],
    ext: [{ order_id: 5, condition_id: 7, field_key: "spec", due_on: "2027-02-10", extended_count: 2, item: "キービジュアル" }]
  });
  const r = await s.job.run({ preview: true });
  assert.match(r.alerts.find((x) => x.rule === "change")!.title, /変更の書面（変更の求めの日から 3 日）/);
  const ext = r.alerts.find((x) => x.rule === "extension")!;
  assert.equal(ext.key, "order-alert:extension:5:7:spec:2");
  assert.match(ext.title, /延長（変更合意の通知）/);
  assert.match(ext.body ?? "", /2 回目[\s\S]*変更合意を書面（補充）にして、受注者へメールで送って/);
});

test("今日すでに知らせたものは送らない。止めてあるルール・設定全体は流さない", async () => {
  const sent = setup({ open: [openRow("2027-01-15")], sent: ["order-alert:open_item:5:7:spec:2027-01-15:2027-01-08"] });
  assert.equal((await sent.job.run()).alreadySent, 1);
  const ruleOff = await setup({ settings: { rules: { open_item: { on: false } } }, open: [openRow("2027-01-15")] }).job.run();
  assert.equal(ruleOff.alerts.length, 0);
  const off = await setup({ settings: { enabled: false } }).job.run();
  assert.equal(off.ran, false);
});

test("担当者の決まっていない台帳は法務へ回す。Slack を有効にするとチャンネルと担当者の DM にも（入り口）", async () => {
  const nobody = setup({ settings: { legalEmails: ["legal@example.test"] }, open: [openRow("2027-01-15")], contact: false });
  await nobody.job.run();
  assert.deepEqual(nobody.calls.map((c) => `${c.via}:${c.to}`).sort(), ["app:legal", "draft:legal@example.test"]);
  const slack = setup({ settings: { slack: { enabled: true, channelId: "C0ABCDEF1", dmContact: true } }, open: [openRow("2027-01-15")] });
  await slack.job.run();
  assert.deepEqual(slack.calls.filter((c) => c.via === "slack").map((c) => c.to), ["U0123456", "C0ABCDEF1"], "担当者の DM を先に");
});

/** 担当者への DM を有効にした設定で動かす。slackOk=false なら Slack は送れない（ゲートで止まる）。 */
const runDm = async (o: { slackOk?: boolean; slackThrows?: boolean; contactSlack?: string | null; open?: string; preview?: boolean } = {}) => {
  const db = new FakeDatabase((t) => {
    if (t.includes("FROM settings WHERE key")) {
      return [{ value: { legalEmails: ["legal@example.test"], slack: { enabled: true, channelId: "", dmContact: true } } }];
    }
    if (t.includes("FROM order_fields f") && !t.includes("extended_count >= 1")) return [openRow(o.open ?? "2027-01-15")];
    if (t.includes("FROM orders o LEFT JOIN staff s")) return [{ ...head, slack_user_id: o.contactSlack === undefined ? head.slack_user_id : o.contactSlack }];
    return undefined;
  });
  const calls: string[] = [];
  const bodies: string[] = [];
  const job = new OrderAlertJob({ database: db, today: () => "2027-01-08", contactLink: (id) => `https://lb.example.test/internal/orders?t=o.${id}.x`,
    delivery: {
      app: async ({ audience, email, mail }) => { calls.push(`app:${audience === "legal" ? "legal" : email}${mail ? `:draft:${mail.to.join(",")}` : ""}`); return true; },
      slack: async ({ recipient, body }) => {
        if (o.slackThrows) throw new Error("slack down");
        calls.push(`slack:${recipient}`); bodies.push(body); return o.slackOk ?? true;
      }
    } });
  const report = await job.run({ preview: o.preview });
  return { calls, bodies, report };
};

test("担当者への DM：届いたら担当者には DM だけ（入力ページのリンク付き）。担当者宛ての鈴・下書きは作らない", async () => {
  const r = await runDm(); // 7 日前＝担当者だけ
  assert.deepEqual(r.calls, ["slack:U0123456"]);
  assert.match(r.bodies[0], /【発注台帳】ARC-PO-2027-0010 未確定事項[\s\S]*こちらから入れられます（30 日有効）：\nhttps:\/\/lb\.example\.test\/internal\/orders\?t=o\.5\.x/);
  assert.deepEqual(r.report.alerts[0].delivered, { app: 0, slack: 1, draft: 0 });
});

test("担当者への DM：法務にも出す繰り返しは、法務には鈴（下書きなし）、担当者には DM", async () => {
  const r = await runDm({ open: "2027-01-05" }); // 3 日後の繰り返し＝担当者と法務
  assert.deepEqual(r.calls.sort(), ["app:legal", "slack:U0123456"]);
});

test("担当者への DM：送れない・Slack ID が無いときは、これまでどおり法務の通知に担当者宛ての下書き", async () => {
  const blocked = await runDm({ slackOk: false });
  assert.deepEqual(blocked.calls.sort(), ["app:asai@example.test", "app:legal:draft:asai@example.test", "slack:U0123456"]);
  const thrown = await runDm({ slackThrows: true });
  assert.deepEqual(thrown.calls.sort(), ["app:asai@example.test", "app:legal:draft:asai@example.test"]);
  assert.equal(thrown.report.failures.length, 0, "DM の失敗で知らせ全体を落とさない");
  const noId = await runDm({ contactSlack: null });
  assert.deepEqual(noId.calls.sort(), ["app:asai@example.test", "app:legal:draft:asai@example.test"]);
});

test("担当者への DM：試算では DM の予定を返し、担当者宛ての下書きは出さない", async () => {
  const p = await runDm({ preview: true });
  assert.equal(p.calls.length, 0, "試算では送らない");
  assert.equal(p.report.alerts[0].dmContact, true);
  assert.equal(p.report.alerts[0].mail, null);
  const noId = await runDm({ preview: true, contactSlack: null });
  assert.equal(noId.report.alerts[0].dmContact, false);
  assert.deepEqual(noId.report.alerts[0].mail?.to, ["asai@example.test"]);
});

test("設定の形を確かめる：知らせる日・宛先・メール・Slack のチャンネル ID。既定の Slack は送らない", () => {
  assert.deepEqual(parseOrderAlertSettings({}).value, DEFAULT_ORDER_ALERT);
  const bad = parseOrderAlertSettings({
    rules: { open_item: { offsets: [-90] }, delivery: { to: [], repeat: "none" } },
    legalEmails: ["法務"], slack: { channelId: "#legal" }
  });
  assert.equal(bad.errors.length, 4, bad.errors.join(" / "));
  assert.equal(DEFAULT_ORDER_ALERT.slack.enabled, false);
});

test("支払：支払期日の 7 日前に、支払が立っていなければアプリの通知だけで知らせる（メール・Slack には出さない）", async () => {
  const pay = [{ id: 41, order_id: 5, item: "カード絵柄", pay_on: "2027-01-15", amount: 360000, document_id: 77 }];
  const db = new FakeDatabase((t) => {
    if (t.includes("FROM settings WHERE key")) {
      return [{ value: { legalEmails: ["legal@example.test"], slack: { enabled: true, channelId: "C0ABCDEF1", dmContact: true } } }];
    }
    if (t.includes("JOIN condition_schedules s ON s.id = ce.schedule_id")) return pay;
    if (t.includes("FROM orders o LEFT JOIN staff s")) return [head];
    return undefined;
  });
  const calls: string[] = [];
  const job = new OrderAlertJob({ database: db, today: () => "2027-01-08", delivery: {
    app: async ({ audience, mail }) => { calls.push(`app:${audience}${mail ? ":draft" : ""}`); return true; },
    slack: async () => { calls.push("slack"); return true; }
  } });
  const r = await job.run();
  const a = r.alerts.find((x) => x.rule === "payment")!;
  assert.match(a.title, /支払（支払期日まで あと 7 日）/);
  assert.deepEqual(calls, ["app:legal"], "メールも Slack も有効だが、支払はアプリの通知だけ（下書きも付けない）");
  assert.match(db.find("JOIN condition_schedules s ON s.id = ce.schedule_id")!.text, /p\.status <> 'canceled'/, "取り消した支払は数えない");
});

test("担当者宛ての下書きには事業部の入力ページのリンクを付ける（法務宛てには付けない）。メールを切ると下書きを付けない", async () => {
  const drafts: Array<{ to: string[]; body: string }> = [];
  const run = async (settings: unknown, rows: { open?: string; inspect?: boolean }) => {
    const db = new FakeDatabase((t) => {
      if (t.includes("FROM settings WHERE key")) return [{ value: settings }];
      if (rows.open && t.includes("FROM order_fields f") && !t.includes("extended_count >= 2")) return [openRow(rows.open)];
      if (rows.inspect && t.includes("JOIN condition_events ce")) {
        return [{ id: 41, order_id: 5, condition_id: 8, event_type: "final_notice", occurred_on: "2027-01-08", detail: {}, item: "カード絵柄", contract_form: "請負" }];
      }
      if (t.includes("FROM orders o LEFT JOIN staff s")) return [head];
      return undefined;
    });
    const job = new OrderAlertJob({ database: db, today: () => "2027-01-08", contactLink: (id) => `https://lb.example.test/internal/orders?t=o.${id}.x`,
      delivery: { app: async ({ mail }) => { if (mail) drafts.push(mail); return true; }, slack: async () => true } });
    return job.run();
  };
  await run({ legalEmails: ["legal@example.test"] }, { open: "2027-01-05" });
  assert.match(drafts.find((d) => d.to[0] === "asai@example.test")!.body, /こちらから入れられます（30 日有効）：\nhttps:\/\/lb\.example\.test\/internal\/orders\?t=o\.5\.x/);
  drafts.length = 0;
  await run({ legalEmails: ["legal@example.test"] }, { inspect: true }); // 検収書の最初の知らせは法務だけ
  assert.deepEqual(drafts.map((d) => d.to), [["legal@example.test"]]);
  assert.doesNotMatch(drafts[0].body, /internal\/orders/);
  drafts.length = 0;
  const off = await run({ legalEmails: ["legal@example.test"], email: false }, { open: "2027-01-15" }); // 7 日前＝担当者だけ
  assert.equal(drafts.length, 0);
  assert.deepEqual(off.alerts[0].delivered, { app: 1, slack: 0, draft: 0 }, "下書きが無ければ、担当者だけ宛ての知らせは法務に出さない");
});

test("発注書に書く連絡の CC 先はメールの形で", () => {
  assert.equal(parseOrderAlertSettings({ mailCc: " po-intake@example.test " }).value.mailCc, "po-intake@example.test");
  assert.match(parseOrderAlertSettings({ mailCc: "受付" }).errors.join(), /連絡の CC 先が読めません/);
});

test("法務の CC：文書を相手先へ送るときに足す。宛先・CC に既にあれば足さない（大文字小文字は見ない）", async () => {
  const { withLegalCcList } = await import("../ops/order-alert-settings.js");
  assert.deepEqual(withLegalCcList(["vendor@x.test"], ["asai@arclight.co.jp"], ["legal@arclight.co.jp"]),
    ["asai@arclight.co.jp", "legal@arclight.co.jp"]);
  assert.deepEqual(withLegalCcList(["Legal@Arclight.co.jp"], [], ["legal@arclight.co.jp"]), [], "宛先にいれば足さない");
  assert.deepEqual(withLegalCcList(["v@x.test"], [], ["a@x.test", "A@x.test"]), ["a@x.test"], "設定の重なりも 1 つに");
});
