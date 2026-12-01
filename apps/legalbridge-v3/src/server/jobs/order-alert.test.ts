import test from "node:test";
import assert from "node:assert/strict";
import { FakeDatabase } from "../core/fake-db.js";
import { OrderAlertJob, type OrderAlertDelivery } from "./order-alert.js";
import { DEFAULT_ORDER_ALERT, parseOrderAlertSettings } from "../ops/order-alert-settings.js";

type Rows = Array<Record<string, unknown>>;
const head = { id: 5, order_no: "ARC-PO-2027-0010", title: "SS大富豪 グラフィック制作", contact_email: "asai@example.test", slack_user_id: "U0123456" };

const setup = (o: { settings?: unknown; open?: Rows; change?: Rows; deemed?: Rows; sent?: string[]; contact?: boolean } = {}) => {
  const db = new FakeDatabase((t, p) => {
    if (t.includes("FROM settings WHERE key")) return o.settings === undefined ? [] : [{ value: o.settings }];
    if (t.includes("FROM order_fields f")) return o.open ?? [];
    if (t.includes("event_type = 'change_request'")) return o.change ?? [];
    if (t.includes("event_type = 'deemed_receipt'")) return o.deemed ?? [];
    if (t.includes("FROM orders o LEFT JOIN staff s")) return [o.contact === false ? { ...head, contact_email: null, slack_user_id: null } : head];
    if (t.includes("FROM audit_events WHERE idempotency_key")) return (o.sent ?? []).includes(String(p[0])) ? [{ x: 1 }] : [];
    return undefined;
  });
  const calls: Array<{ via: string; to: string }> = [];
  const delivery: OrderAlertDelivery = {
    email: async ({ to }) => { calls.push({ via: "email", to }); return true; },
    app: async ({ audience, email }) => { calls.push({ via: "app", to: audience === "legal" ? "legal" : String(email) }); return true; },
    slack: async ({ recipient }) => { calls.push({ via: "slack", to: recipient }); return true; }
  };
  return { db, calls, job: (deem?: Parameters<typeof OrderAlertJob["prototype"]["run"]>[0] & {}) => new OrderAlertJob({
    database: db, delivery, today: () => "2027-01-08", baseUrl: "https://lb.example.test",
    deem: async () => ({ deemed: [], missing: [{ orderId: 5, conditionId: 8, due: "2027-01-07", name: "カード絵柄" }] })
  }) };
};
const openRow = (due: string, ext = 0) => ({ order_id: 5, condition_id: 7, field_key: "spec", reason: "世界観の方向性を検討中", due_on: due, extended_count: ext, item: "キービジュアル" });

test("未定の事項の予定期日の 7 日前は担当者へ（メールとアプリ）。Slack は入り口だけで、止めてあれば送らない", async () => {
  const s = setup({ settings: { legalEmails: ["legal@example.test"] }, open: [openRow("2027-01-15")] });
  const r = await s.job().run();
  const soon = r.alerts.find((a) => a.kind === "open_due_soon")!;
  assert.match(soon.title, /あと 7 日/);
  assert.deepEqual(soon.delivered, { email: 1, app: 1, slack: 0 });
  assert.ok(s.calls.some((c) => c.via === "email" && c.to === "asai@example.test"));
  assert.ok(!s.calls.some((c) => c.via === "slack"), "Slack は既定で止めてある");
  assert.ok(s.db.find("INSERT INTO audit_events"), "知らせたことを残す（二度送らない）");
});

test("予定期日を過ぎた（平日）は担当者と法務、延長 2 回目は法務、校了予定日に提出が無いのは法務", async () => {
  const s = setup({ settings: { legalEmails: ["legal@example.test"] }, open: [openRow("2027-01-05", 2)] });
  const r = await s.job().run();
  assert.deepEqual(r.alerts.map((a) => a.kind).sort(), ["missing_submission", "open_overdue", "second_extension"]);
  const over = r.alerts.find((a) => a.kind === "open_overdue")!;
  assert.match(over.title, /3 日過ぎています/);
  assert.deepEqual(over.to, ["contact", "legal"]);
  assert.ok(s.calls.filter((c) => c.via === "email").map((c) => c.to).includes("legal@example.test"));
  assert.ok(s.calls.some((c) => c.via === "app" && c.to === "legal"));
});

test("今日すでに知らせたものは送らない。試算は送らず本文を返す", async () => {
  const s = setup({ open: [openRow("2027-01-15")], sent: ["order-alert:open_due_soon:5:7:spec:2027-01-15:7"] });
  const r = await s.job().run();
  assert.equal(r.alreadySent, 1);
  const p = setup({ open: [openRow("2027-01-15")] });
  const pr = await p.job().run({ preview: true });
  assert.equal(p.calls.length, 0);
  assert.match(pr.alerts[0].body ?? "", /キービジュアル の仕様 は未定です[\s\S]*https:\/\/lb\.example\.test\/#\/orders\/5/);
});

test("担当者の決まっていない台帳は、担当者宛ての知らせを法務へ回す", async () => {
  const s = setup({ settings: { legalEmails: ["legal@example.test"] }, open: [openRow("2027-01-15")], contact: false });
  await s.job().run();
  // 期日が近い（担当者宛て）も、提出なし（法務宛て）も、法務のメールと法務の全員へのアプリ通知に届く。
  assert.deepEqual([...new Set(s.calls.map((c) => `${c.via}:${c.to}`))].sort(), ["app:legal", "email:legal@example.test"]);
  assert.ok(s.calls.every((c) => c.to !== "asai@example.test"));
});

test("Slack を有効にするとチャンネルと担当者の DM にも送る（入り口）", async () => {
  const s = setup({ settings: { slack: { enabled: true, channelId: "C0ABCDEF1", dmContact: true } }, open: [openRow("2027-01-15")] });
  await s.job().run();
  const slack = s.calls.filter((c) => c.via === "slack").map((c) => c.to);
  assert.deepEqual(slack, ["C0ABCDEF1", "U0123456", "C0ABCDEF1"],
    "期日が近い → チャンネルと担当者の DM、提出なし（法務宛て）→ チャンネルだけ");
});

test("止めてあれば流さない。変更の求めから 7 日・みなし受領も知らせる", async () => {
  const off = setup({ settings: { enabled: false } });
  assert.equal((await off.job().run()).ran, false);
  const s = setup({
    change: [{ id: 41, order_id: 5, occurred_on: "2026-12-28", detail: { note: "色数を増やす" }, item: "ロゴ" }],
    deemed: [{ id: 42, order_id: 5, occurred_on: "2027-01-07", detail: { payOn: "2027-02-28", amount: 360000 }, item: "カード絵柄" }]
  });
  const r = await s.job().run();
  assert.match(r.alerts.find((a) => a.kind === "change_pending")!.title, /11 日、変更の書面が出ていません/);
  assert.match(r.alerts.find((a) => a.kind === "deemed_receipt")!.title, /みなし受領を記録しました/);
});

test("設定の形を確かめる：メール・Slack のチャンネル ID", () => {
  assert.deepEqual(parseOrderAlertSettings({}).value, DEFAULT_ORDER_ALERT);
  const bad = parseOrderAlertSettings({ legalEmails: ["法務"], slack: { channelId: "#legal" }, changePendingDays: 0 });
  assert.equal(bad.errors.length, 3);
  assert.equal(DEFAULT_ORDER_ALERT.slack.enabled, false, "Slack は入り口だけ（既定で送らない）");
});
