import { createHash } from "node:crypto";
import { inTransaction, type Transactable } from "../core/db.js";
import { DomainError, translate } from "../core/errors.js";
import { recordAudit } from "../core/audit.js";
import { evaluateGate, type GateResult, type GateSettings, type IntegrationChannel } from "./gate.js";
import { attachmentsOf, everyRecipient } from "./adapters.js";
import type { DispatchAdapter, DispatchRequest, DispatchReceipt } from "./adapters.js";
import { applyInbound } from "./inbound-handlers.js";

const CHANNEL_LABEL: Record<IntegrationChannel, string> = {
  slack: "Slack", gmail: "メール（Gmail）", cloudsign: "CloudSign", backlog: "Backlog"
};

type OutboxState = "sending" | "sent" | "draft" | "unknown" | "retryable";
type OutboxRow = {
  id: number; status: OutboxState; external_id?: string | null; thread_ref?: string | null;
  request_fingerprint: string; idempotency_key: string; channel: IntegrationChannel;
  target_type: string; target_id: number; actor: string; recipient: string;
  subject?: string | null; request_summary?: Record<string, unknown>;
};

export interface DispatchOutcome {
  channel: IntegrationChannel;
  /** 外部側に届いたことが確認できたか。ゲート停止・重複・結果不明は false。 */
  sent: boolean;
  gate: GateResult;
  externalId?: string;
  threadRef?: string | null;
  preview?: { recipient: string; subject: string | null; bodyPreview: string; attachment: string | null };
  duplicated?: boolean;
  /** 送信中または受理有無が不明。照合が終わるまで再送しない。 */
  outcomeUnknown?: boolean;
  outboxId?: number;
  draft?: boolean;
  warnings?: string[];
}

export interface DispatchOutboxItem {
  id: number; channel: IntegrationChannel; targetType: string; targetId: number;
  status: "sending" | "unknown"; actor: string; recipient: string; subject: string | null;
  attemptCount: number; claimedAt: string; stale: boolean; createdAt: string; updatedAt: string; lastError: string | null;
}

export class DispatchService {
  constructor(
    private readonly database: Transactable,
    private readonly adapters: Partial<Record<IntegrationChannel, DispatchAdapter>>,
    private readonly settings: (channel: IntegrationChannel) => GateSettings | Promise<GateSettings>
  ) {}

  /** 旧V3の冪等キー。既存audit_eventsとの互換照合に残す。 */
  static idempotencyKey(parts: {
    channel: string; targetType: string; targetId: number | string; recipient: string; body: string;
  }): string {
    return createHash("sha256")
      .update([parts.channel, parts.targetType, String(parts.targetId), parts.recipient, parts.body].join(" "))
      .digest("hex");
  }

  private fingerprint(input: {
    channel: IntegrationChannel; targetType: string; targetId: number; request: DispatchRequest;
  }): string {
    const request = input.request;
    const files = attachmentsOf(request).map((file) => ({
      filename: file.filename, mimeType: file.mimeType,
      sha256: createHash("sha256").update(file.data).digest("hex"), bytes: file.data.length
    }));
    const canonical = {
      channel: input.channel, targetType: input.targetType, targetId: input.targetId,
      recipient: request.recipient.trim().toLowerCase(),
      cc: (request.cc ?? []).map((x) => x.trim().toLowerCase()).sort(),
      bcc: (request.bcc ?? []).map((x) => x.trim().toLowerCase()).sort(),
      subject: request.subject ?? null, body: request.body,
      participants: (request.participants ?? []).map((x) => ({
        email: x.email.trim().toLowerCase(), name: x.name ?? null,
        organization: x.organization ?? null, order: x.order ?? null
      })),
      reportees: (request.reportees ?? []).map((x) => ({
        email: x.email.trim().toLowerCase(), name: x.name ?? null
      })).sort((a, b) => a.email.localeCompare(b.email)),
      threadRef: request.threadRef ?? null, files
    };
    return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
  }

  private summary(request: DispatchRequest, fingerprint: string): Record<string, unknown> {
    return {
      recipients: everyRecipient(request), subject: request.subject ?? null,
      bodyFingerprint: createHash("sha256").update(request.body).digest("hex"),
      attachments: attachmentsOf(request).map((f) => ({ filename: f.filename, mimeType: f.mimeType, bytes: f.data.length })),
      fingerprint
    };
  }

  async dispatch(input: {
    channel: IntegrationChannel; targetType: string; targetId: number;
    request: DispatchRequest; actor: string;
  }): Promise<DispatchOutcome> {
    const adapter = this.adapters[input.channel];
    const settings = await this.settings(input.channel);
    const files = attachmentsOf(input.request);
    const gate = evaluateGate(
      {
        channel: input.channel, recipient: input.request.recipient,
        recipients: everyRecipient(input.request), hasContent: Boolean(input.request.body || files.length)
      },
      { ...settings, adapterConfigured: settings.adapterConfigured && Boolean(adapter?.configured) }
    );
    const preview = {
      recipient: input.request.recipient, subject: input.request.subject ?? null,
      bodyPreview: input.request.body.slice(0, 500),
      attachment: files.map((f) => f.filename).join("、") || null
    };

    if (!gate.allowed) {
      await this.record(input, {
        action: `${input.channel}.blocked`,
        detail: { blockers: gate.blockers, reasons: gate.reasons, recipient: input.request.recipient }
      });
      return { channel: input.channel, sent: false, gate, ...(gate.previewable ? { preview } : {}) };
    }

    const people = input.request.participants?.length || input.request.reportees?.length
      ? [input.request.recipient,
         (input.request.participants ?? []).map((p) => p.email.toLowerCase()).join(","),
         (input.request.reportees ?? []).map((r) => r.email.toLowerCase()).sort().join(",")].join("|")
      : input.request.recipient;
    const legacyKey = DispatchService.idempotencyKey({
      channel: input.channel, targetType: input.targetType, targetId: input.targetId,
      recipient: people, body: input.request.body
    });
    const fingerprint = this.fingerprint(input);
    // 既存キーを維持する。本文以外（件名・写し・添付）が変わった場合も、
    // 結果不明の送信を別キーで迂回できないようfingerprint不一致として止める。
    const key = legacyKey;
    const claim = await this.claim(input, { key, legacyKey, fingerprint });

    if (!claim.claimed) {
      const existing = claim.row;
      return {
        channel: input.channel, sent: false, gate,
        ...(existing && (existing.status === "sent" || existing.status === "draft") ? { duplicated: true } : {}),
        ...(existing?.external_id ? { externalId: String(existing.external_id) } : {}),
        ...(existing?.thread_ref ? { threadRef: String(existing.thread_ref) } : {}),
        ...(existing && Number(existing.id) > 0 ? { outboxId: Number(existing.id) } : {}),
        ...(existing && (existing.status === "unknown" || existing.status === "sending")
          ? { outcomeUnknown: true, warnings: ["送信結果の照合が必要です。外部サービス側を確認するまで再送しないでください。"] }
          : {})
      };
    }

    let receipt: DispatchReceipt;
    try {
      receipt = await adapter!.send(input.request);
    } catch (error) {
      await this.markUnknown(claim.id, error);
      if (error instanceof DomainError) {
        throw new DomainError(error.code, `${error.message}。外部サービス側で受理されていないことを確認するまで再送しないでください。`);
      }
      const message = (error as Error)?.message ?? String(error);
      console.error("dispatch send failed", {
        channel: input.channel, targetType: input.targetType, targetId: input.targetId, message
      });
      throw new DomainError("UNAVAILABLE", `${CHANNEL_LABEL[input.channel]}で送れませんでした。送信結果が不明なため、外部側の確認が必要です。`);
    }

    try {
      await inTransaction(this.database, async (client) => {
        const status = receipt.draft ? "draft" : "sent";
        const updated = await client.query(
          `UPDATE dispatch_outbox
              SET status = $2, external_id = $3, thread_ref = $4,
                  completed_at = now(), updated_at = now(), last_error = NULL
            WHERE id = $1 AND status = 'sending'
            RETURNING id`,
          [claim.id, status, receipt.externalId, receipt.threadRef ?? null]);
        if (!updated.rows[0]) throw new DomainError("CONFLICT", "送信記録の状態が変わっています。外部側の照合が必要です。");
        await recordAudit(client, {
          actor: input.actor, action: receipt.draft ? `${input.channel}.draft` : `${input.channel}.send`,
          targetType: input.targetType, targetId: input.targetId, idempotencyKey: key,
          detail: {
            recipient: input.request.recipient, subject: input.request.subject ?? null,
            externalId: receipt.externalId, threadRef: receipt.threadRef ?? null,
            ...(receipt.draft ? { draft: true } : {}),
            attachment: files.map((f) => f.filename).join("、") || null,
            cc: input.request.cc ?? [], bcc: input.request.bcc ?? [],
            ...(input.request.participants?.length ? { participants: input.request.participants.map((p) => p.email) } : {}),
            ...(input.request.reportees?.length ? { reportees: input.request.reportees.map((r) => r.email) } : {}),
            ...(receipt.warnings?.length ? { warnings: receipt.warnings } : {}),
            outboxId: claim.id
          }
        });
      });
    } catch (error) {
      // 外部送信は成功している。完了更新と監査INSERTがrollbackしても、claim行は残る。
      // 別トランザクションでunknownへ進め、以後の自動再送を止める。
      await this.markUnknown(claim.id, error);
      console.error("dispatch completion record failed", {
        channel: input.channel, outboxId: claim.id, externalId: receipt.externalId,
        message: (error as Error)?.message
      });
      return {
        channel: input.channel, sent: true, gate, externalId: receipt.externalId,
        threadRef: receipt.threadRef ?? null, outboxId: claim.id,
        ...(receipt.draft ? { draft: true } : {}),
        warnings: [...(receipt.warnings ?? []), "外部送信は成功しましたが、送信記録の確定に失敗しました。照合が必要です。"]
      };
    }

    return {
      channel: input.channel, sent: true, gate, externalId: receipt.externalId,
      threadRef: receipt.threadRef ?? null, outboxId: claim.id,
      ...(receipt.draft ? { draft: true } : {}),
      ...(receipt.warnings?.length ? { warnings: receipt.warnings } : {})
    };
  }

  private async claim(
    input: { channel: IntegrationChannel; targetType: string; targetId: number; request: DispatchRequest; actor: string },
    keys: { key: string; legacyKey: string; fingerprint: string }
  ): Promise<{ claimed: true; id: number } | { claimed: false; row: OutboxRow | null }> {
    return inTransaction(this.database, async (client) => {
      const readOutbox = async () => client.query(
        `SELECT id, status, external_id, thread_ref, request_fingerprint, idempotency_key,
                channel, target_type, target_id, actor, recipient, subject, request_summary
           FROM dispatch_outbox WHERE idempotency_key = $1 FOR UPDATE`, [keys.key]);
      const useExisting = async (row: OutboxRow): Promise<{ claimed: true; id: number } | { claimed: false; row: OutboxRow }> => {
        if (row.request_fingerprint !== keys.fingerprint) {
          throw new DomainError("CONFLICT", "同じ送信キーに異なる内容が指定されています。送信内容を確認してください。");
        }
        if (row.status === "retryable") {
          const retried = await client.query(
            `UPDATE dispatch_outbox
                SET status = 'sending', attempt_count = attempt_count + 1,
                    claimed_at = now(), completed_at = NULL, updated_at = now(), last_error = NULL,
                    resolved_at = NULL, resolved_by = NULL, resolution = NULL, resolution_reason = NULL
              WHERE id = $1 AND status = 'retryable'
              RETURNING id`, [row.id]);
          if (retried.rows[0]) return { claimed: true as const, id: Number(row.id) };
          throw new DomainError("CONFLICT", "送信予約を再取得できませんでした。");
        }
        return { claimed: false as const, row };
      };

      // 先にoutboxを見る。新規送信後にaudit_eventsが作られていても、
      // 内容差し替えがfingerprint不一致として検出されるようにする。
      const prior = await readOutbox();
      if (prior.rows[0]) return useExisting(prior.rows[0] as OutboxRow);

      // 旧V3送信の監査記録にはoutboxが無い。既存キーを見つけたら互換重複として止める。
      const legacy = await client.query(
        `SELECT detail FROM audit_events
          WHERE idempotency_key = $1
          ORDER BY occurred_at DESC LIMIT 1`, [keys.legacyKey]);
      if (legacy.rows[0]) {
        const detail = (legacy.rows[0] as { detail?: Record<string, unknown> }).detail ?? {};
        return { claimed: false as const, row: {
          id: 0, status: "sent", external_id: detail.externalId ? String(detail.externalId) : null,
          thread_ref: detail.threadRef ? String(detail.threadRef) : null,
          request_fingerprint: keys.fingerprint, idempotency_key: keys.key,
          channel: input.channel, target_type: input.targetType, target_id: input.targetId,
          actor: input.actor, recipient: input.request.recipient
        } };
      }

      const inserted = await client.query(
        `INSERT INTO dispatch_outbox
          (idempotency_key, request_fingerprint, channel, target_type, target_id, actor,
           recipient, subject, request_summary, status, attempt_count, claimed_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, 'sending', 1, now(), now(), now())
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING id`,
        [keys.key, keys.fingerprint, input.channel, input.targetType, input.targetId, input.actor,
         input.request.recipient, input.request.subject ?? null,
         JSON.stringify(this.summary(input.request, keys.fingerprint))]);
      if (inserted.rows[0]) return { claimed: true as const, id: Number(inserted.rows[0].id) };

      // 先行トランザクションが同じキーをclaimした。unique制約で待った後に状態を読む。
      const raced = await readOutbox();
      const row = raced.rows[0] as OutboxRow | undefined;
      if (!row) throw new DomainError("UNAVAILABLE", "送信予約の状態を確認できません。再送せず管理者に確認してください。");
      return useExisting(row);
    });
  }

  private async markUnknown(id: number, error: unknown): Promise<void> {
    try {
      await this.database.query(
        `UPDATE dispatch_outbox
            SET status = 'unknown', last_error = $2, updated_at = now()
          WHERE id = $1 AND status = 'sending'`,
        [id, `送信結果不明（${error instanceof Error ? error.name : "UnknownError"}）`]);
    } catch (recordError) {
      // DB自体が停止している場合はsendingのまま残す。sendingも再送禁止状態。
      console.error("dispatch unknown state could not be persisted", {
        outboxId: id, message: (recordError as Error)?.message
      });
    }
  }

  async listUnresolved(limit = 100): Promise<DispatchOutboxItem[]> {
    const result = await this.database.query(
      `SELECT id, channel, target_type, target_id, status, actor, recipient, subject,
              attempt_count, claimed_at,
              (status = 'sending' AND claimed_at < now() - interval '15 minutes') AS stale,
              created_at, updated_at, last_error
         FROM dispatch_outbox WHERE status IN ('sending', 'unknown')
        ORDER BY created_at ASC, id ASC LIMIT $1`, [Math.min(Math.max(Math.trunc(limit), 1), 500)]);
    return result.rows.map((row) => {
      const x = row as Record<string, any>;
      return {
        id: Number(x.id), channel: String(x.channel) as IntegrationChannel,
        targetType: String(x.target_type), targetId: Number(x.target_id), status: x.status,
        actor: String(x.actor), recipient: String(x.recipient), subject: x.subject ?? null,
        attemptCount: Number(x.attempt_count), claimedAt: new Date(x.claimed_at).toISOString(),
        stale: Boolean(x.stale), createdAt: new Date(x.created_at).toISOString(),
        updatedAt: new Date(x.updated_at).toISOString(), lastError: x.last_error ?? null
      };
    });
  }

  /** 外部サービス側を人が確認した後だけ unknown/sending を解消する。 */
  async resolveOutbox(
    id: number,
    input: { resolution: "sent" | "draft" | "not_sent"; externalId?: string | null; reason: string },
    actor: string
  ): Promise<{ id: number; status: OutboxState }> {
    if (!input.reason.trim()) throw new DomainError("VALIDATION", "照合理由を入力してください");
    if (input.resolution !== "not_sent" && !String(input.externalId ?? "").trim()) {
      throw new DomainError("VALIDATION", "送信済み・下書きの照合には外部IDが必要です");
    }
    try {
      return await inTransaction(this.database, async (client) => {
        const found = await client.query(
          `SELECT id, status, idempotency_key, channel, target_type, target_id, recipient, subject,
                  request_summary, external_id,
                  (status = 'sending' AND claimed_at < now() - interval '15 minutes') AS stale
             FROM dispatch_outbox WHERE id = $1 FOR UPDATE`, [id]);
        const row = found.rows[0] as Record<string, any> | undefined;
        if (!row) throw new DomainError("NOT_FOUND", "送信記録が見つかりません");
        if (row.status !== "sending" && row.status !== "unknown") {
          throw new DomainError("CONFLICT", "照合できる状態ではありません");
        }
        if (row.status === "sending" && !row.stale) {
          throw new DomainError("CONFLICT", "送信処理中です。claimから15分以上経過してから外部側を照合してください");
        }
        const status: OutboxState = input.resolution === "not_sent" ? "retryable" : input.resolution;
        await client.query(
          `UPDATE dispatch_outbox
              SET status = $2, external_id = $3,
                  thread_ref = CASE WHEN $2 = 'retryable' THEN NULL ELSE thread_ref END,
                  completed_at = CASE WHEN $2 = 'retryable' THEN NULL ELSE now() END,
                  updated_at = now(), resolved_at = now(), resolved_by = $4,
                  resolution = $5, resolution_reason = $6, last_error = NULL
            WHERE id = $1`,
          [id, status, input.externalId ?? null, actor, input.resolution, input.reason.trim()]);
        if (input.resolution === "sent" || input.resolution === "draft") {
          await recordAudit(client, {
            actor, action: input.resolution === "draft" ? `${row.channel}.draft` : `${row.channel}.send`,
            targetType: row.target_type, targetId: Number(row.target_id),
            idempotencyKey: String(row.idempotency_key),
            detail: {
              recipient: row.recipient, subject: row.subject ?? null, externalId: input.externalId,
              reconciled: true, reconciliationReason: input.reason.trim(), outboxId: id
            }
          });
        }
        await recordAudit(client, {
          actor, action: "dispatch.reconciled", targetType: "dispatch_outbox", targetId: id,
          detail: { channel: row.channel, resolution: input.resolution,
                    externalId: input.externalId ?? null, reason: input.reason.trim() }
        });
        return { id, status };
      });
    } catch (error) { throw translate(error); }
  }

  /** 外部からの受信。同じイベントを二度処理しないよう冪等キーで弾く。 */
  async receiveWebhook(input: {
    source: string; externalId: string; payload: Record<string, unknown>;
  }): Promise<{ accepted: boolean; duplicated: boolean; applied?: boolean; detail?: Record<string, unknown> }> {
    if (!String(input.externalId ?? "").trim()) {
      throw new DomainError("VALIDATION", "外部IDの無い受信は受け付けられません");
    }
    const key = createHash("sha256").update(`webhook ${input.source} ${input.externalId}`).digest("hex");
    try {
      return await inTransaction(this.database, async (client) => {
        const inserted = await client.query(
          `INSERT INTO audit_events (actor, action, target_type, idempotency_key, detail)
           VALUES ('system', $1, 'webhook', $2, $3::jsonb)
           ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
          [`${input.source}.receive`, key, JSON.stringify({ externalId: input.externalId, payload: input.payload })]);
        if (inserted.rows.length === 0) return { accepted: true, duplicated: true };
        const result = await applyInbound(client, input);
        return { accepted: true, duplicated: false, applied: result.applied, detail: result.detail };
      });
    } catch (error) { throw translate(error); }
  }

  private async record(
    input: { channel: IntegrationChannel; targetType: string; targetId: number; actor: string },
    entry: { action: string; idempotencyKey?: string; detail: Record<string, unknown> }
  ) {
    await inTransaction(this.database, async (client) => {
      await recordAudit(client, {
        actor: input.actor, action: entry.action, targetType: input.targetType,
        targetId: input.targetId, idempotencyKey: entry.idempotencyKey ?? null, detail: entry.detail
      });
    });
  }
}
