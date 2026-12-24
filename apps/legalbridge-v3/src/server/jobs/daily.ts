import { termHistory } from "../agreements/term-history.js";
import { inTransaction, type Queryable, type Transactable } from "../core/db.js";
import { scanWorkParts } from "../ops/quality-scan.js";
import { SuccessionService } from "../parties/multi-party.js";
import { dateStr, int } from "../core/db.js";
import { translate } from "../core/errors.js";
import { recordAudit } from "../core/audit.js";
import { prunePdfs } from "../documents/pdf-store.js";
import type { DispatchService } from "../integrations/dispatch-service.js";
import { applySettlement, type SettleReport } from "../matters/settlement-service.js";
import { timingOf } from "../royalty/ledger-service.js";

/**
 * 日次の点検。
 *
 * 画面を開かないと気づけないものを、決まった時刻に洗い出す。実データでは
 * 6〜7週間放置されたタスクが誰にも知られずに残っていた。人が見に来るのを
 * 待つ設計では、忙しい時期ほど見落とす。
 *
 * 通知は外部送信のゲートを通す。off のままなら洗い出しだけ行い、
 * 何を送るはずだったかを記録する。ジョブが勝手に外へ出すことはない。
 *
 * 冪等。同じ日に二度動かしても通知は重複しない（送信の冪等キーが弾く）。
 *
 * 洗い出し（画面のプレビュー・監査記録）はすべての種類を出すが、通知するのは
 * 時限式の許諾料の支払（期日 7 日前と超過）だけ。契約の満了・タスクの超過・
 * そのほかの支払は通知しない（2026-12 のアラートの整理。納期は納期アラート、
 * 暫定版の期日は発注台帳のアラートが受け持つ）。
 */

export interface DailyFinding {
  kind: "agreement_expiring" | "agreement_expired" | "task_overdue" | "payment_due" | "payment_overdue";
  refType: string;
  refId: number;
  refNo: string | null;
  title: string;
  dueOn: string | null;
  /** 期日までの日数。負なら超過。 */
  days: number | null;
  detail: Record<string, unknown>;
}

/** 読み取り専用プレビュー。状態変更・監査記録・通知は行わない。 */
export interface DailyPreviewReport {
  preview: true;
  runOn: string;
  findings: DailyFinding[];
  counts: Record<string, number>;
  /** 通知対象になり得る件数。プレビュー自体は送信しない。 */
  notifiable: number;
}

export interface DailyReport {
  runOn: string;
  findings: DailyFinding[];
  /** その日から適用に変わった条件。人が押さなくても切り替わるので、必ず出す。 */
  applied: Array<{ conditionId: number; conditionNo: string | null;
                   effectiveFrom: string | null; supersededId: number | null }>;
  counts: Record<string, number>;
  /** 通知の対象にした件数（時限式の許諾料の支払だけ）。 */
  notifiable: number;
  /** データ品質の点検の結果。上げた数と、直ったので閉じた数。 */
  quality: { opened: number; resolved: number };
  /** 台帳から完了にした案件（支払完了・継続）と、未了に戻した案件。 */
  settled?: SettleReport;
  /** 通知したか。ゲートが off なら false。 */
  notified: boolean;
  notifyDetail?: Record<string, unknown>;
}

/** 満了までこの日数を切ったら知らせる。更新の手続きに要る時間から決める。 */
const EXPIRY_NOTICE_DAYS = 60;

export class DailyJob {
  constructor(
    private readonly database: Transactable,
    private readonly dispatch?: DispatchService
  ) {}

  /**
   * 読み取り専用のプレビュー。
   * run() が行う改訂適用・地位承継・品質スキャン・PDF整理・案件精算・監査記録・通知は呼ばず、
   * collect() の参照クエリだけで現在の点検結果を組み立てる。
   */
  async preview(): Promise<DailyPreviewReport> {
    try {
      const findings = await inTransaction(this.database, (client) => this.collect(client));
      return {
        preview: true,
        runOn: dateStr(new Date()) ?? "",
        findings,
        counts: countBy(findings),
        notifiable: findings.filter(isNotifiable).length
      };
    } catch (error) { throw translate(error); }
  }

  async run(options: { notifyChannel?: string; notifyTo?: string } = {}): Promise<DailyReport> {
    try {
      const applied = await inTransaction(this.database,
        (client) => this.applyScheduledRevisions(client));
      // 発効日の来た地位承継（契約・条件の相手方の切り替え）。parties/multi-party.ts
      const successions = await inTransaction(this.database,
        (client) => new SuccessionService(this.database).applyDue(client));

      // データ品質の点検。見つけたものは data_quality_issues に積み、
      // 直ったものは閉じる（運用画面の「未解決の不整合」がそのまま追いつく）。
      const quality = await inTransaction(this.database, (client) => scanWorkParts(client));

      // 差し替え済み・取り消した文書の PDF の作り置きを捨てる（DB の大半を占める。開けばその場で描く）。
      const pdfsPruned = await this.prunePdfs();

      // 台帳から決まった案件を完了にする（支払完了・継続。docs/v3-matter-task-unification.md §12）。
      const settled = await this.settle();

      const findings = await inTransaction(this.database, async (client) => {
        const found = await this.collect(client);
        await recordAudit(client, {
          actor: "system", action: "job.daily", targetType: "job",
          detail: {
            counts: countBy(found),
            quality,
            successions,
            pdfsPruned,
            settled: settled && { completed: settled.completed.length, reopened: settled.reopened.length,
                                  ordersClosed: settled.ordersClosed.length },
            // 何を見つけたかを残す。あとから「あの日は出ていたか」を追える。
            findings: found.map((f) => ({ kind: f.kind, refNo: f.refNo, dueOn: f.dueOn }))
          }
        });
        return found;
      });

      const report: DailyReport = {
        runOn: dateStr(new Date()) ?? "",
        findings, counts: countBy(findings), applied, quality, notified: false,
        notifiable: findings.filter(isNotifiable).length,
        settled: settled ?? undefined
      };

      const notify = findings.filter(isNotifiable);
      if (notify.length && this.dispatch && options.notifyChannel && options.notifyTo) {
        const outcome = await this.dispatch.dispatch({
          channel: options.notifyChannel as any,
          targetType: "job", targetId: 0, actor: "system",
          request: {
            recipient: options.notifyTo,
            subject: `【LegalBridge】許諾料の支払 ${notify.length} 件（${report.runOn}）`,
            body: formatBody(notify, report.runOn)
          }
        });
        report.notified = outcome.sent;
        report.notifyDetail = {
          sent: outcome.sent, blockers: outcome.gate.blockers,
          duplicated: outcome.duplicated ?? false
        };
      }
      return report;
    } catch (error) { throw translate(error); }
  }

  /** 台帳から決まった案件を完了にする。失敗しても日次の点検は続ける（翌日にまた見る）。 */
  private async settle(): Promise<SettleReport | null> {
    try {
      return await inTransaction(this.database, (client) => applySettlement(client));
    } catch {
      return null;
    }
  }

  /** 差し替え済み・取り消した文書の PDF の作り置きを捨てる。失敗しても日次の点検は続ける。 */
  private async prunePdfs(): Promise<number> {
    try {
      return await prunePdfs(this.database);
    } catch (error) {
      console.warn(`PDF の作り置きの片付けに失敗：${(error as Error).message}`);
      return 0;
    }
  }

  /**
   * 予約された改訂を、適用開始日が来たら効かせる。
   *
   * 状態を保存せず参照のたびに日付で解決する手もあるが、conditions を
   * status='active' で絞っている箇所が8つあり、全部に「いつの話か」を
   * 持ち込むことになる。ここで1回切り替えるほうが読み手を触らずに済む。
   *
   * ジョブが止まったときは旧版のまま残る。新しい料率で勝手に計算書が出る
   * よりは安全側に倒れる。日付での解決は計算書だけが別に持っている。
   */
  private async applyScheduledRevisions(client: Queryable) {
    const due = await client.query(
      `SELECT id, condition_no, series_id, effective_from FROM conditions
        WHERE status = 'scheduled' AND effective_from <= current_date
        ORDER BY series_id, effective_from, id
        FOR UPDATE`);

    const applied: DailyReport["applied"] = [];
    for (const row of due.rows as Array<Record<string, any>>) {
      const id = Number(row.id);
      // 同じ系列で、この版より前から効いていた版を旧版にする。
      const previous = await client.query(
        `SELECT id FROM conditions
          WHERE series_id = $1 AND id <> $2 AND status = 'active'
            AND (effective_from IS NULL OR effective_from <= $3::date)
          ORDER BY effective_from DESC NULLS LAST, id DESC
          LIMIT 1`, [row.series_id, id, row.effective_from]);
      const prior = previous.rows[0] as { id: number } | undefined;

      if (prior) {
        await client.query(
          `UPDATE conditions SET status = 'superseded', superseded_by_id = $2, updated_at = now()
            WHERE id = $1`, [prior.id, id]);
      }
      await client.query(
        "UPDATE conditions SET status = 'active', updated_at = now() WHERE id = $1", [id]);

      await recordAudit(client, {
        actor: "system", action: "condition.apply_revision",
        targetType: "condition", targetId: id,
        detail: { effectiveFrom: dateStr(row.effective_from),
                  supersededId: prior ? Number(prior.id) : null }
      });
      applied.push({
        conditionId: id, conditionNo: row.condition_no ? String(row.condition_no) : null,
        effectiveFrom: dateStr(row.effective_from),
        supersededId: prior ? Number(prior.id) : null
      });
    }
    return applied;
  }

  private async collect(client: Queryable): Promise<DailyFinding[]> {
    // 1本のトランザクション接続に同時に問い合わせない（pg は多重実行を
    // 受け付けない。並べても速くならず、pg@9 では動かなくなる）。
    // 自動更新の契約は当初の終了日を過ぎても生きている。更新履歴の最終行
    // （いまの終了日）で見る。SQL で当初の終了日を見ると、更新のたびに
    // 「満了」が並ぶ。
    const agreementRows = await client.query(
      `SELECT a.id, a.agreement_no, a.title, a.expires_on, a.auto_renewal,
              a.renewal_notice_months, a.renewal_months, a.renewal_stopped_on,
              a.terminated_on, a.effective_on, a.executed_on, a.kind, p.name AS party,
              (a.expires_on - current_date) AS days
         FROM agreements a JOIN parties p ON p.id = a.counterparty_id
        WHERE a.status = 'executed' AND a.expires_on IS NOT NULL
          AND a.terminated_on IS NULL
          AND COALESCE(a.kind, 'master') IN ('master', 'standalone')
        ORDER BY a.expires_on`);
    const today = new Date().toISOString().slice(0, 10);
    const agreements = { rows: (agreementRows.rows as any[]).map((a) => {
      const h = termHistory({
        termStart: dateStr(a.effective_on) ?? dateStr(a.executed_on), termEnd: dateStr(a.expires_on),
        autoRenew: a.auto_renewal === true, renewMonths: int(a.renewal_months),
        renewStoppedOn: dateStr(a.renewal_stopped_on), terminatedOn: dateStr(a.terminated_on)
      }, today);
      // 更新で終了日が動いたときだけ数え直す。動いていなければ SQL の日数のまま。
      const end = h.currentEnd ?? dateStr(a.expires_on)!;
      const moved = h.currentEnd !== null && h.currentEnd !== dateStr(a.expires_on);
      const days = moved
        ? Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000)
        : Number(a.days);
      return { ...a, expires_on: end, days };
    }).filter((a) => a.days <= EXPIRY_NOTICE_DAYS) };

    // 案件の中の作業（デイリータスクも軽微な案件の中。番号が無ければ依頼番号）。
    const tasks = await client.query(
      `SELECT t.id, t.title, t.due_at, COALESCE(m.matter_no, r.request_no) AS matter_no,
              m.title AS matter_title, s.name AS assignee,
              ((t.due_at AT TIME ZONE 'Asia/Tokyo')::date - current_date) AS days
         FROM tasks t
         LEFT JOIN matters m ON m.id = t.matter_id
         LEFT JOIN intake_requests r ON r.id = m.origin_request_id
         LEFT JOIN staff s ON s.id = t.assignee_staff_id
        WHERE t.status <> 'done' AND t.due_at IS NOT NULL
          AND (t.due_at AT TIME ZONE 'Asia/Tokyo')::date < current_date
        ORDER BY t.due_at`);

    // 割り当てた許諾料の条件の出し方（時限式かどうかは royalty/ledger-service.ts の timingOf で決める）。
    const payments = await client.query(
      `SELECT y.id, y.payment_no, y.due_on, y.amount, y.currency, y.status,
              p.name AS party, p.kind AS party_kind,
              (y.due_on - current_date) AS days,
              (SELECT json_agg(json_build_object('settlementMode', c.settlement_mode,
                                                 'statementTiming', c.statement_timing,
                                                 'usageType', c.usage_type))
                 FROM payment_allocations pa JOIN conditions c ON c.id = pa.condition_id
                WHERE pa.payment_id = y.id AND c.kind = 'license') AS license_terms
         FROM payments y JOIN parties p ON p.id = y.party_id
        WHERE y.status IN ('planned', 'approved') AND y.due_on IS NOT NULL
          AND y.due_on <= current_date + 7
        ORDER BY y.due_on`);

    const findings: DailyFinding[] = [];

    for (const a of agreements.rows as any[]) {
      const days = Number(a.days);
      findings.push({
        kind: days < 0 ? "agreement_expired" : "agreement_expiring",
        refType: "agreement", refId: Number(a.id), refNo: a.agreement_no ?? null,
        title: `${a.party}：${a.title}`,
        dueOn: dateStr(a.expires_on), days,
        detail: { autoRenewal: a.auto_renewal === true,
                  noticeMonths: a.renewal_notice_months ?? null }
      });
    }

    for (const t of tasks.rows as any[]) {
      findings.push({
        kind: "task_overdue",
        refType: "task", refId: Number(t.id), refNo: t.matter_no ?? null,
        title: t.title, dueOn: dateStr(t.due_at), days: Number(t.days),
        detail: { matter: t.matter_title, assignee: t.assignee ?? null }
      });
    }

    for (const y of payments.rows as any[]) {
      const days = Number(y.days);
      findings.push({
        kind: days < 0 ? "payment_overdue" : "payment_due",
        refType: "payment", refId: Number(y.id), refNo: y.payment_no ?? null,
        title: `${y.party} への支払`,
        dueOn: dateStr(y.due_on), days,
        detail: { amount: Number(y.amount), currency: y.currency,
                  partyKind: y.party_kind, status: y.status,
                  licensePeriodic: isLicensePeriodic(y.license_terms) }
      });
    }

    return findings;
  }
}

/** 許諾料の条件に割り当てた支払で、その条件が時限式か（1 つでも時限式なら true）。 */
export function isLicensePeriodic(terms: unknown): boolean {
  const list = typeof terms === "string" ? safeJson(terms) : terms;
  if (!Array.isArray(list)) return false;
  return list.some((t: any) => timingOf(t?.statementTiming, t?.usageType, t?.settlementMode) === "periodic");
}

function safeJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return null; }
}

/** 通知するか。時限式の許諾料の支払（間近・超過）だけ。 */
export function isNotifiable(f: DailyFinding): boolean {
  return (f.kind === "payment_due" || f.kind === "payment_overdue") && f.detail.licensePeriodic === true;
}

function countBy(findings: DailyFinding[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const f of findings) counts[f.kind] = (counts[f.kind] ?? 0) + 1;
  return counts;
}

const LABEL: Record<DailyFinding["kind"], string> = {
  agreement_expired: "契約が満了しています",
  agreement_expiring: "契約がまもなく満了します",
  task_overdue: "タスクの期日を過ぎています",
  payment_overdue: "支払の期日を過ぎています",
  payment_due: "支払の期日が近づいています"
};

/** 通知の本文。超過が古いものから並べる。放っておいた分だけ重い。 */
export function formatBody(findings: DailyFinding[], runOn: string): string {
  const groups = new Map<string, DailyFinding[]>();
  for (const f of findings) {
    (groups.get(f.kind) ?? groups.set(f.kind, []).get(f.kind)!).push(f);
  }
  const lines = [`${runOn} 時点で対応が要るもの ${findings.length} 件`, ""];
  for (const [kind, list] of groups) {
    lines.push(`■ ${LABEL[kind as DailyFinding["kind"]]}（${list.length} 件）`);
    for (const f of [...list].sort((a, b) => (a.days ?? 0) - (b.days ?? 0))) {
      const when = f.days === null ? ""
        : f.days < 0 ? `${-f.days}日超過` : `あと${f.days}日`;
      lines.push(`  ${f.refNo ?? `#${f.refId}`} ${f.title}（${f.dueOn ?? "期日なし"}・${when}）`);
    }
    lines.push("");
  }
  return lines.join("\n");
}
