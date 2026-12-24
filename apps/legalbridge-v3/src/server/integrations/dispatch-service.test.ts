import test from "node:test";
import assert from "node:assert/strict";
import { FakeDatabase } from "../core/fake-db.js";
import { DispatchService } from "./dispatch-service.js";
import { MemoryAdapter } from "./adapters.js";
import type { GateSettings, IntegrationChannel } from "./gate.js";

const live: GateSettings = { mode: "live", adapterConfigured: true, readOnly: false };

const build = (settings: Partial<GateSettings> = {}, legacy?: Record<string, unknown>) => {
  const state: { row: Record<string, any> | null } = { row: null };
  const db = new FakeDatabase((text, params) => {
    if (text.includes("SELECT detail FROM audit_events") && legacy) {
      return [{ detail: legacy }];
    }
    if (text.includes("INSERT INTO dispatch_outbox")) {
      if (state.row) return [];
      state.row = {
        id: 1, status: "sending", idempotency_key: params[0], request_fingerprint: params[1],
        channel: params[2], target_type: params[3], target_id: params[4], actor: params[5],
        recipient: params[6], subject: params[7], request_summary: JSON.parse(String(params[8])),
        attempt_count: 1, external_id: null, thread_ref: null
      };
      return [{ id: 1 }];
    }
    if (text.includes("SELECT id, status, external_id, thread_ref, request_fingerprint")) {
      return state.row ? [state.row] : [];
    }
    if (text.includes("SELECT id, status, idempotency_key, channel")) {
      return state.row ? [state.row] : [];
    }
    if (text.includes("UPDATE dispatch_outbox")) {
      if (state.row) {
        if (text.includes("SET status = $2")) {
          state.row.status = params[1];
          state.row.external_id = params[2] ?? null;
          state.row.thread_ref = params[3] ?? null;
        } else if (text.includes("SET status = 'unknown'")) {
          state.row.status = "unknown";
          state.row.last_error = params[1];
        } else if (text.includes("SET status = 'sending'")) {
          state.row.status = "sending";
          state.row.attempt_count += 1;
        }
      }
      return [{ id: Number(params[0] ?? 1) }];
    }
    if (text.includes("INSERT INTO audit_events")) return [{ id: 1 }];
    return undefined;
  });
  const adapter = new MemoryAdapter("gmail");
  const service = new DispatchService(db, { gmail: adapter }, () => ({ ...live, ...settings }));
  return { db, adapter, service, state };
};

const request = {
  channel: "gmail" as IntegrationChannel, targetType: "document", targetId: 6, actor: "kuramochi",
  request: { recipient: "acct@example.test", subject: "計算書の送付", body: "本文" }
};

test("送信権をoutboxにclaimし、送信成功と監査記録を確定する", async () => {
  const { db, adapter, service, state } = build();
  const result = await service.dispatch(request);
  assert.equal(result.sent, true);
  assert.equal(adapter.sent.length, 1);
  assert.equal(result.externalId, "gmail-1");
  assert.equal(state.row?.status, "sent");
  assert.ok(db.find("INSERT INTO dispatch_outbox"), "外部送信前に一意のclaimを作る");
  const audit = db.find("INSERT INTO audit_events");
  assert.equal(audit!.params[1], "gmail.send");
  assert.ok(audit!.params[4], "冪等キーを付ける");
});

test("設定が無効なら送らず、止めた理由も記録に残す", async () => {
  const { db, adapter, service } = build({ mode: "off" });
  const result = await service.dispatch(request);
  assert.equal(result.sent, false);
  assert.equal(adapter.sent.length, 0);
  assert.deepEqual(result.gate.blockers, ["channel_off"]);
  assert.equal(db.find("INSERT INTO audit_events")!.params[1], "gmail.blocked");
  assert.equal(db.find("INSERT INTO dispatch_outbox"), undefined);
});

test("検証モードは送らずに中身だけ返す", async () => {
  const { adapter, service } = build({ mode: "dry_run" });
  const result = await service.dispatch(request);
  assert.equal(result.sent, false);
  assert.equal(adapter.sent.length, 0);
  assert.equal(result.preview?.recipient, "acct@example.test");
  assert.equal(result.preview?.subject, "計算書の送付");
});

test("止まった理由が検証以外にもあれば中身も返さない", async () => {
  const { service } = build({ mode: "dry_run", readOnly: true });
  const result = await service.dispatch(request);
  assert.equal(result.preview, undefined);
  assert.deepEqual(result.gate.blockers, ["dry_run", "read_only"]);
});

test("旧audit_eventsの送信記録も互換照合し、過去の外部IDを返す", async () => {
  const { adapter, service, db } = build({}, { externalId: "gmail-previous" });
  const result = await service.dispatch(request);
  assert.equal(result.duplicated, true);
  assert.equal(result.sent, false);
  assert.equal(result.externalId, "gmail-previous");
  assert.equal(adapter.sent.length, 0);
  assert.equal(db.find("INSERT INTO dispatch_outbox"), undefined);
});

test("件名・CC・添付などが変わった要求は同じ送信キーの内容差し替えとして止める", async () => {
  const { service, adapter, db } = build();
  const first = await service.dispatch(request);
  assert.equal(first.sent, true);
  const changed = {
    ...request,
    request: { ...request.request, subject: "件名を変更", cc: ["copy@example.test"] }
  };
  await assert.rejects(() => service.dispatch(changed), (error: Error & { code?: string }) =>
    error.code === "CONFLICT" && /異なる内容/.test(error.message));
  assert.equal(adapter.sent.length, 1);
  const outboxInsert = db.find("INSERT INTO dispatch_outbox");
  const summary = JSON.parse(String(outboxInsert!.params[8]));
  assert.ok(summary.bodyFingerprint);
  assert.ok(summary.fingerprint);
  assert.equal(summary.body, undefined, "本文自体はoutboxへ保存しない");
});

test("同一内容の並行要求は1件だけclaimし、2件目を送信中として止める", async () => {
  const { adapter, service, state } = build();
  let release!: (value: { externalId: string }) => void;
  let sendCalls = 0;
  adapter.send = async () => { sendCalls += 1; return new Promise((resolve) => { release = resolve; }); };
  const first = service.dispatch(request);
  await new Promise((resolve) => setImmediate(resolve));
  const second = await service.dispatch(request);
  assert.equal(second.sent, false);
  assert.equal(second.duplicated, undefined, "結果不明を送信完了の重複として扱わない");
  assert.equal(second.outcomeUnknown, true);
  assert.equal(sendCalls, 1);
  assert.equal(state.row?.status, "sending");
  release({ externalId: "gmail-concurrent" });
  const completed = await first;
  assert.equal(completed.sent, true);
  assert.equal(state.row?.status, "sent");
});

test("送信エラーはunknownにして再送を止める", async () => {
  const { adapter, service, state } = build();
  adapter.send = async () => { throw new Error("socket timeout"); };
  await assert.rejects(() => service.dispatch(request));
  assert.equal(state.row?.status, "unknown");
  const again = await service.dispatch(request);
  assert.equal(again.sent, false);
  assert.equal(again.outcomeUnknown, true);
  assert.equal(again.duplicated, undefined);
});

test("送信結果のDB確定に失敗してもclaimをunknownにし、自動再送しない", async () => {
  const { adapter, service, state, db } = build();
  const original = db.query.bind(db);
  db.query = async (text, params = []) => {
    if (text.includes("INSERT INTO audit_events") && params[1] === "gmail.send") {
      throw new Error("audit storage unavailable");
    }
    return original(text, params);
  };
  const result = await service.dispatch(request);
  assert.equal(result.sent, true, "外部送信自体は成功している");
  assert.ok(result.warnings?.some((x) => x.includes("照合")));
  assert.equal(state.row?.status, "unknown");
  const again = await service.dispatch(request);
  assert.equal(again.outcomeUnknown, true);
  assert.equal(adapter.sent.length, 1);
});

test("照合で未送信と確認した場合だけretryableにし、同一内容の再試行を許す", async () => {
  const { adapter, service, state } = build();
  adapter.send = async () => { throw new Error("connection reset"); };
  await assert.rejects(() => service.dispatch(request));
  const resolved = await service.resolveOutbox(1, {
    resolution: "not_sent", reason: "Gmail送信履歴に該当メールがないことを確認"
  }, "legal-user");
  assert.equal(resolved.status, "retryable");
  assert.equal(state.row?.status, "retryable");
  adapter.send = async () => ({ externalId: "gmail-after-reconcile" });
  const retried = await service.dispatch(request);
  assert.equal(retried.sent, true);
  assert.equal(state.row?.status, "sent");
  assert.equal(adapter.sent.length, 0);
});

test("送信中のclaimは15分経過前に手動解消できない", async () => {
  const { service, state } = build();
  state.row = {
    id: 1, status: "sending", idempotency_key: "key", request_fingerprint: "fingerprint",
    channel: "gmail", target_type: "document", target_id: 6, actor: "kuramochi",
    recipient: "acct@example.test", subject: "送付"
  };
  await assert.rejects(() => service.resolveOutbox(1, {
    resolution: "not_sent", reason: "外部履歴を見たが送信中のためまだ解消しない"
  }, "legal-user"), (error: Error & { code?: string }) => error.code === "CONFLICT");
});

test("送信済みの照合には外部IDを必須とし、監査記録を残す", async () => {
  const { adapter, service, state, db } = build();
  adapter.send = async () => { throw new Error("timeout"); };
  await assert.rejects(() => service.dispatch(request));
  await assert.rejects(() => service.resolveOutbox(1, {
    resolution: "sent", reason: "送信済み確認"
  }, "legal-user"));
  const result = await service.resolveOutbox(1, {
    resolution: "sent", externalId: "gmail-found", reason: "Gmail送信済み履歴で外部IDを確認"
  }, "legal-user");
  assert.equal(result.status, "sent");
  assert.equal(state.row?.status, "sent");
  assert.ok(db.all("INSERT INTO audit_events").some((q) => q.params[1] === "dispatch.reconciled"));
});

test("冪等キーは対象と宛先と本文で決まる", () => {
  const base = { channel: "gmail", targetType: "document", targetId: 6, recipient: "a@x.test", body: "本文" };
  const key = DispatchService.idempotencyKey(base);
  assert.equal(DispatchService.idempotencyKey(base), key);
  assert.notEqual(DispatchService.idempotencyKey({ ...base, recipient: "b@x.test" }), key);
  assert.notEqual(DispatchService.idempotencyKey({ ...base, body: "訂正版" }), key);
  assert.notEqual(DispatchService.idempotencyKey({ ...base, targetId: 7 }), key);
});

test("アダプタが未設定なら送らない", async () => {
  const db = new FakeDatabase();
  const service = new DispatchService(db, {}, () => live);
  const result = await service.dispatch(request);
  assert.equal(result.sent, false);
  assert.deepEqual(result.gate.blockers, ["adapter_unconfigured"]);
});

test("受信は外部IDで一意にし、二度目はduplicatedになる", async () => {
  const db = new FakeDatabase((text) =>
    text.includes("INSERT INTO audit_events") ? [{ id: 1 }] : undefined);
  const service = new DispatchService(db, {}, () => live);
  const first = await service.receiveWebhook({
    source: "cloudsign", externalId: "evt-1", payload: { status: "signed" }
  });
  assert.equal(first.accepted, true);
  assert.equal(first.duplicated, false);
  assert.equal(typeof first.applied, "boolean");
  const quiet = new FakeDatabase();
  const second = new DispatchService(quiet, {}, () => live);
  const again = await second.receiveWebhook({ source: "cloudsign", externalId: "evt-1", payload: {} });
  assert.equal(again.duplicated, true);
});

test("外部IDの無い受信は受け付けない", async () => {
  const service = new DispatchService(new FakeDatabase(), {}, () => live);
  await assert.rejects(() => service.receiveWebhook({ source: "backlog", externalId: "", payload: {} }));
});

test("署名依頼は署名者・確認者の並びも冪等キーに入れる", async () => {
  const keys: string[] = [];
  const rows = new Map<string, Record<string, any>>();
  const adapter = new MemoryAdapter("gmail");
  const db = new FakeDatabase((text, params) => {
    if (text.includes("SELECT id, status, external_id, thread_ref, request_fingerprint")) {
      const row = rows.get(String(params[0]));
      return row ? [row] : [];
    }
    if (text.includes("SELECT detail FROM audit_events")) {
      keys.push(String(params[0]));
      return [];
    }
    if (text.includes("INSERT INTO dispatch_outbox")) {
      const key = String(params[0]);
      if (rows.has(key)) return [];
      rows.set(key, {
        id: rows.size + 1, status: "sending", idempotency_key: key,
        request_fingerprint: params[1], channel: params[2], target_type: params[3],
        target_id: params[4], actor: params[5], recipient: params[6], subject: params[7]
      });
      return [{ id: rows.size }];
    }
    if (text.includes("UPDATE dispatch_outbox")) {
      const row = [...rows.values()].find((x) => x.id === Number(params[0]));
      if (row && text.includes("SET status = $2")) row.status = params[1];
      return [{ id: Number(params[0]) }];
    }
    if (text.includes("INSERT INTO audit_events")) return [{ id: 1 }];
    return undefined;
  });
  const service = new DispatchService(db, { gmail: adapter }, () => live);
  const sign = (participants: string[], reportees: string[] = []) => service.dispatch({
    ...request, request: { recipient: participants[0]!, subject: "署名", body: "署名をお願いします。",
      participants: participants.map((email) => ({ email })), reportees: reportees.map((email) => ({ email })) }
  });
  await sign(["a@x.test"]);
  await sign(["a@x.test", "b@x.test"]);
  await sign(["a@x.test", "b@x.test"], ["cc@x.test"]);
  const again = await sign(["a@x.test", "b@x.test"], ["cc@x.test"]);
  assert.equal(new Set(keys).size, 3, "署名者・確認者が変われば別キー、同じなら同じキー");
  assert.equal(again.duplicated, true);
  assert.equal(adapter.sent.length, 3);
});

test("CloudSignの下書きはdraftとして状態を確定する", async () => {
  const cloud = new MemoryAdapter("cloudsign");
  const cloudService = new DispatchService(
    new FakeDatabase((text, params) => {
      if (text.includes("INSERT INTO dispatch_outbox")) return [{ id: 2 }];
      if (text.includes("SELECT detail FROM audit_events")) return [];
      if (text.includes("UPDATE dispatch_outbox")) return [{ id: 2 }];
      if (text.includes("INSERT INTO audit_events")) return [{ id: 1 }];
      return undefined;
    }),
    { cloudsign: cloud }, () => live
  );
  const result = await cloudService.dispatch({ ...request, channel: "cloudsign" });
  assert.equal(result.draft, true);
  assert.equal(result.sent, true);
});
