import { FakeDatabase } from "../core/fake-db.js";

type Row = Record<string, unknown>;
type Responder = ConstructorParameters<typeof FakeDatabase>[0];

/**
 * 上位サービスのテスト用 outbox。送信予約をキーごとに保持し、送信状態の
 * UPDATE が成功したときだけ id を返す。送信の失敗・再照合・競合の専用テストは
 * dispatch-service.test.ts に残す。実DBや外部サービスには接続しない。
 */
export class DispatchTestDatabase extends FakeDatabase {
  constructor(respond: Responder = () => undefined) {
    const byKey = new Map<string, Row>();
    let nextId = 1;
    super((sql, params) => {
      if (sql.includes("FROM dispatch_outbox WHERE idempotency_key = $1 FOR UPDATE")) {
        const row = byKey.get(String(params[0]));
        return row ? [row] : [];
      }
      if (sql.includes("INSERT INTO dispatch_outbox")) {
        const key = String(params[0]);
        if (byKey.has(key)) return [];
        const row: Row = {
          id: nextId++, idempotency_key: key, request_fingerprint: params[1],
          channel: params[2], target_type: params[3], target_id: params[4],
          actor: params[5], recipient: params[6], subject: params[7],
          status: "sending", external_id: null, thread_ref: null
        };
        byKey.set(key, row);
        return [{ id: row.id }];
      }
      if (sql.includes("UPDATE dispatch_outbox") && sql.includes("SET status = $2")) {
        const row = [...byKey.values()].find((r) => r.id === params[0]);
        if (!row || row.status !== "sending") return [];
        row.status = params[1];
        row.external_id = params[2] ?? null;
        row.thread_ref = params[3] ?? null;
        return [{ id: row.id }];
      }
      return respond?.(sql, params);
    });
  }
}
