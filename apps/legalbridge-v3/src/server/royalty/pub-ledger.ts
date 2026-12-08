import { dateStr, inTransaction, int, str, type Queryable, type Transactable } from "../core/db.js";
import { DomainError, translate } from "../core/errors.js";
import { recordAudit } from "../core/audit.js";
import { ppmToPct, toMajor, toMinor } from "./economics.js";
import { floorRoyalty } from "./rounding.js";
import { lumpLineLabel } from "./statement-service.js";
import type { StatementEntry, StatementIssuer } from "./statement-issue.js";
import type { ConditionEventService } from "../conditions/event-service.js";
import type { PaymentService } from "../payments/service.js";
import type { WorkEditionService } from "../works/editions.js";
import { readInstallments } from "../conditions/pub-lump-service.js";
import { payeeCoverage, payeesComplete, type PayeeCoverage } from "./payee-coverage.js";
import {
  PUB_FEE_MODE_LABEL, RELEASE_LABEL, hasLump, hasRoyalty, lumpRateText, lumpTotal, payRuleText, readPubFeeMode, yenText,
  type LumpInstallment, type PubFeeMode, type PubMediaKind
} from "../documents/pub-lump.js";

/**
 * 出版の台帳（作品 › 出版の台帳。docs/royalty-ledger.md §12）。
 *
 * 作品の出版（紙・電子）の作者の条件ごとに、払うものを 1 行ずつ並べる：
 *   一括の回（244 の pub_lump_installments）… 「実績にする」1 回で、回の金額の実績が立つ（248 の lump_seq で回に結ぶ）。
 *   報告（ロイヤリティ）… 入った報告と、締め（予定明細）のうち報告がまだの回。
 * 行は 予定 → 実績あり → 計算書 → 支払済み と進む。計算書は台帳の引き出しで下書きを作り、見てから決めて、支払まで立てる
 * （画面を移らない）。計算の中身は既存の束ねた計算書（StatementIssuer）がする。
 *
 * 一括の回の支払日：期日指定はその日。刊行日（電子は配信開始予定日）を含む月の翌月末日の回は、作品の刊行物の
 * 刊行日から出す。刊行日が無ければ「日付待ち」で、台帳から刊行日を入れられる（刊行物が無ければ作る）。
 */

export type PubLedgerState = "planned" | "date_wait" | "waiting" | "recorded" | "issued" | "paid";
export const PUB_LEDGER_STATE_LABEL: Record<PubLedgerState, string> = {
  planned: "予定", date_wait: "日付待ち", waiting: "報告待ち", recorded: "実績あり", issued: "計算書", paid: "支払済み"
};

export interface PubLedgerRow {
  key: string;
  kind: "lump" | "report" | "waiting";
  conditionId: number;
  label: string;
  /** 行の 2 段目（支払時期の決め方・報告の中身）。 */
  sub: string | null;
  seq: number | null;
  /** 払う額の目安（主単位）。一括は回の金額、報告は 報告額 × 料率（前払いの差し引き前）。報告待ちは null。 */
  amount: number | null;
  /** 報告額（主単位。報告だけ）。 */
  reportAmount: number | null;
  payOn: string | null;
  payBasis: string | null;
  state: PubLedgerState;
  occurredOn: string | null;
  eventId: number | null;
  scheduleId: number | null;
  documentId: number | null;
  documentNo: string | null;
  paymentId: number | null;
  paymentNo: string | null;
  /**
   * 共著の取り分（当社が各人に払う。A-068）で、計算書が要る受取人と、出したかどうか。取り分の無い・代表が分ける条件は空。
   * 受取人ごとに 1 枚ずつ出すので、全員そろうまで行は「実績あり」のまま選べる。
   */
  payees: Array<{ partyId: number; name: string; issued: boolean }>;
}

export interface PubLedgerGroup {
  conditionId: number;
  conditionNo: string | null;
  media: PubMediaKind;
  mediaLabel: string;
  partyId: number;
  partyName: string;
  individual: boolean;
  mode: PubFeeMode;
  modeLabel: string;
  /** 条件書の一覧の欄と同じ要約（「一括 300,000円」「15%（一括 50,000円を前払い）」）。 */
  summary: string;
  ratePct: number | null;
  currency: string;
  priceBasis: string | null;
  installments: LumpInstallment[];
  /** 前払い（一括を前払いにする条件の一括の合計。主単位）。 */
  advance: number | null;
  publisherName: string | null;
  release: { on: string | null; label: string; editionId: number | null };
  rows: PubLedgerRow[];
}

export interface PubLedger {
  work: { id: number; title: string };
  /** 248（lump_seq）が当たっているか。無ければ一括の回を実績にできない。 */
  ready: boolean;
  groups: PubLedgerGroup[];
}

const MEDIA_LABEL: Record<PubMediaKind, string> = { print: "紙", digital: "電子" };
const mediaOf = (usage: unknown): PubMediaKind | null =>
  usage === "pub_print" ? "print" : usage === "pub_digital" ? "digital" : null;
const isMissing = (error: unknown) => ["42P01", "42703"].includes(String((error as { code?: string })?.code ?? ""));

/** その日を含む月の翌月末日。 */
export function endOfNextMonth(on: string): string {
  const [y, m] = on.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y!, m! + 1, 0)).toISOString().slice(0, 10);
}

/** 一括の回の支払日（期日指定ならその日、刊行日の翌月末なら刊行日から。刊行日が無ければ null）。 */
export function lumpPayOn(installment: Pick<LumpInstallment, "payRule" | "payOn">, releaseOn: string | null): string | null {
  if (installment.payRule === "on_date") return installment.payOn ?? null;
  return releaseOn ? endOfNextMonth(releaseOn) : null;
}

/** 行の状態（実績・文書・支払から）。共著の受取人の計算書がそろっていなければ（payeesDone = false）、まだ「実績あり」。 */
export function rowState(r: { eventId: number | null; documentId: number | null; paymentStatus: string | null; payeesDone?: boolean },
                         fallback: PubLedgerState): PubLedgerState {
  if (!r.eventId) return fallback;
  if (r.payeesDone === false) return "recorded";
  if (r.paymentStatus === "paid") return "paid";
  if (r.documentId) return "issued";
  return "recorded";
}

/** 行に出す受取人（計算書が要る人と、出したかどうか）。 */
export function rowPayees(c: PayeeCoverage | undefined): PubLedgerRow["payees"] {
  return (c?.required ?? []).map((p) => ({ partyId: p.partyId, name: p.name, issued: c!.issued.includes(p.partyId) }));
}

/** 日付（Tokyo）。 */
const todayTokyo = (): string => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);

let lumpColumn: boolean | null = null;
async function hasLumpColumn(q: Queryable): Promise<boolean> {
  if (lumpColumn) return true;
  const r = await q.query(`SELECT 1 FROM information_schema.columns
                            WHERE table_schema = current_schema() AND table_name = 'condition_events' AND column_name = 'lump_seq'`);
  lumpColumn = r.rows.length > 0 ? true : null;
  return r.rows.length > 0;
}

interface CondRow {
  id: number; series: number; conditionNo: string | null; media: PubMediaKind; partyId: number; partyName: string;
  individual: boolean; mode: PubFeeMode; ratePpm: number | null; currency: string; priceBasis: string | null;
  agAmount: number | null; targetPartyId: number | null; targetName: string | null;
}

export interface PubLedgerDeps {
  events: Pick<ConditionEventService, "addWithin">;
  issuer: Pick<StatementIssuer, "draft" | "issueDraft">;
  payments: Pick<PaymentService, "createFromStatementDocument">;
  editions: Pick<WorkEditionService, "createWithin">;
}

export class PubLedgerService {
  constructor(private readonly database: Transactable, private readonly deps: PubLedgerDeps) {}

  private async conditions(q: Queryable, workId: number, conditionId?: number): Promise<CondRow[]> {
    const rows = (await q.query(
      `SELECT c.id, COALESCE(c.series_id, c.id) AS series, c.condition_no, c.usage_type, c.counterparty_id,
              p.name AS party_name, p.kind AS party_kind, to_jsonb(p) ->> 'entity_type' AS entity_type,
              to_jsonb(c) ->> 'pub_fee_mode' AS pub_fee_mode, c.rate_ppm, COALESCE(c.currency, 'JPY') AS currency,
              to_jsonb(c) ->> 'price_basis' AS price_basis, c.ag_amount, c.target_party_id, tp.name AS target_name
         FROM conditions c
         JOIN parties p ON p.id = c.counterparty_id
         LEFT JOIN parties tp ON tp.id = c.target_party_id
        WHERE c.direction = 'in' AND c.kind = 'license' AND c.status = 'active'
          AND c.usage_type IN ('pub_print', 'pub_digital')
          AND ($1::bigint IS NULL OR c.work_id = $1) AND ($2::bigint IS NULL OR c.id = $2)
        ORDER BY p.name, c.usage_type, c.id`, [workId || null, conditionId ?? null])).rows as Array<Record<string, any>>;
    return rows.map((c) => ({
      id: Number(c.id), series: Number(c.series), conditionNo: str(c.condition_no), media: mediaOf(c.usage_type)!,
      partyId: Number(c.counterparty_id), partyName: String(c.party_name ?? ""),
      individual: ["individual", "個人"].includes(String(c.party_kind ?? "")) || ["individual", "個人"].includes(String(c.entity_type ?? "")),
      mode: readPubFeeMode(c.pub_fee_mode), ratePpm: int(c.rate_ppm), currency: String(c.currency),
      priceBasis: str(c.price_basis), agAmount: int(c.ag_amount), targetPartyId: int(c.target_party_id), targetName: str(c.target_name)
    }));
  }

  /** 作品の刊行物（媒体・版元・刊行日）。193・222 の前の DB では空。 */
  private async editions(q: Queryable, workId: number) {
    try {
      const r = await q.query(
        `SELECT e.id, COALESCE(to_jsonb(e) ->> 'media', 'print') AS media, e.publisher_party_id, p.name AS publisher_name,
                to_char(e.published_on, 'YYYY-MM-DD') AS published_on
           FROM work_editions e LEFT JOIN parties p ON p.id = e.publisher_party_id
          WHERE e.work_id = $1 AND e.status = 'active'
          ORDER BY e.published_on NULLS LAST, e.id`, [workId]);
      return (r.rows as Array<Record<string, any>>).map((e) => ({
        id: Number(e.id), media: (e.media === "digital" ? "digital" : "print") as PubMediaKind,
        publisherPartyId: int(e.publisher_party_id), publisherName: str(e.publisher_name), publishedOn: str(e.published_on)
      }));
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
  }

  /** 条件の刊行日（版元を決めた条件はその版元の刊行物を先に見る）。 */
  private releaseOf(c: CondRow, editions: Awaited<ReturnType<PubLedgerService["editions"]>>) {
    const sameMedia = editions.filter((e) => e.media === c.media);
    const mine = c.targetPartyId ? sameMedia.filter((e) => e.publisherPartyId === c.targetPartyId) : [];
    const pool = mine.length ? mine : sameMedia;
    const dated = pool.filter((e) => e.publishedOn).sort((a, z) => a.publishedOn!.localeCompare(z.publishedOn!));
    const pick = dated[0] ?? pool[0] ?? null;
    return { on: dated[0]?.publishedOn ?? null, editionId: pick?.id ?? null, publisherName: c.targetName ?? pick?.publisherName ?? null };
  }

  async forWork(workId: number, today = todayTokyo()): Promise<PubLedger> {
    const q = this.database;
    try {
      const w = (await q.query("SELECT id, title FROM works WHERE id = $1", [workId])).rows[0] as any;
      if (!w) throw new DomainError("NOT_FOUND", `作品 ${workId} が見つかりません`);
      const ready = await hasLumpColumn(q);
      const conds = await this.conditions(q, workId);
      const editions = await this.editions(q, workId);
      let installments = new Map<number, LumpInstallment[]>();
      try {
        installments = await readInstallments(q, conds.filter((c) => hasLump(c.mode)).map((c) => c.id));
      } catch (error) { if (!isMissing(error)) throw error; }
      const series = [...new Set(conds.map((c) => c.series))];
      const events = series.length ? (await q.query(
        `SELECT e.id, e.condition_id, COALESCE(c.series_id, c.id) AS series, e.occurred_on, e.period, e.quantity, e.unit_amount,
                e.sample_quantity, e.gross_amount, e.amount, e.schedule_id, ${ready ? "e.lump_seq" : "NULL::integer AS lump_seq"},
                to_char(sc.pay_on, 'YYYY-MM-DD') AS schedule_pay_on,
                CASE WHEN d.status IN ('issued', 'superseded') THEN e.document_id END AS document_id,
                CASE WHEN d.status IN ('issued', 'superseded') THEN d.document_no END AS document_no,
                pay.id AS payment_id, pay.payment_no, pay.status AS payment_status
           FROM condition_events e
           JOIN conditions c ON c.id = e.condition_id
           LEFT JOIN condition_schedules sc ON sc.id = e.schedule_id
           LEFT JOIN documents d ON d.id = e.document_id
           LEFT JOIN LATERAL (
             SELECT y.id, y.payment_no, y.status FROM payment_allocations a JOIN payments y ON y.id = a.payment_id
              WHERE a.event_id = e.id AND y.status <> 'canceled' ORDER BY y.id DESC LIMIT 1) pay ON true
          WHERE e.status = 'active' AND COALESCE(c.series_id, c.id) = ANY($1::bigint[])
          ORDER BY e.occurred_on, e.id`, [series])).rows as Array<Record<string, any>> : [];
      // 共著の取り分の受取人ごとの計算書（1 人目で「計算書」にしない）。
      const coverage = await payeeCoverage(q, events.map((e) => Number(e.id)));
      const condIdsBySeries = new Map<number, number[]>();
      if (series.length) {
        const r = await q.query("SELECT id, COALESCE(series_id, id) AS series FROM conditions WHERE COALESCE(series_id, id) = ANY($1::bigint[])", [series]);
        for (const x of r.rows as Array<Record<string, any>>) {
          const s = Number(x.series);
          condIdsBySeries.set(s, [...(condIdsBySeries.get(s) ?? []), Number(x.id)]);
        }
      }
      const allIds = [...condIdsBySeries.values()].flat();
      // 報告がまだの締め（前 400 日〜先 120 日）。報告なしにした回は出さない。
      const from = shiftDays(today, -400); const to = shiftDays(today, 120);
      const schedules = allIds.length ? (await q.query(
        `SELECT s.id, s.condition_id, to_char(s.due_on, 'YYYY-MM-DD') AS due_on, to_char(s.pay_on, 'YYYY-MM-DD') AS pay_on, s.label
           FROM condition_schedules s
          WHERE s.condition_id = ANY($1::bigint[]) AND s.trigger_kind = 'periodic' AND s.due_on BETWEEN $2::date AND $3::date
            AND NOT EXISTS (SELECT 1 FROM condition_events e WHERE e.schedule_id = s.id AND e.status = 'active')
            AND NOT EXISTS (SELECT 1 FROM royalty_round_skips k WHERE k.schedule_id = s.id)
          ORDER BY s.due_on`, [allIds, from, to])).rows as Array<Record<string, any>> : [];

      const groups: PubLedgerGroup[] = conds.map((c) => {
        const release = this.releaseOf(c, editions);
        const inst = hasLump(c.mode) ? installments.get(c.id) ?? [] : [];
        const ratePct = c.ratePpm === null ? null : ppmToPct(c.ratePpm);
        const rateText = ratePct && ratePct > 0 ? `${Number(ratePct.toFixed(4))}%` : "料率なし";
        const mine = events.filter((e) => Number(e.series) === c.series);
        const rows: PubLedgerRow[] = [];
        const releaseLabel = RELEASE_LABEL[c.media];
        for (const i of inst) {
          const e = mine.find((x) => x.lump_seq !== null && Number(x.lump_seq) === i.seq);
          const payOn = lumpPayOn(i, release.on);
          rows.push({
            key: `lump:${c.id}:${i.seq}`, kind: "lump", conditionId: c.id,
            label: c.mode === "lump_advance" ? `一括（前払い）${inst.length > 1 ? ` ${i.seq}回目` : ""}` : `一括 ${i.seq}回目`,
            sub: payRuleText(i, c.media), seq: i.seq, amount: i.amount, reportAmount: null,
            payOn, payBasis: i.payRule === "after_release" && release.on ? `${releaseLabel} ${release.on} から` : null,
            state: rowState({ eventId: e ? Number(e.id) : null, documentId: int(e?.document_id), paymentStatus: str(e?.payment_status),
                              payeesDone: e ? payeesComplete(coverage.get(Number(e.id))) : undefined },
                            payOn ? "planned" : "date_wait"),
            occurredOn: dateStr(e?.occurred_on) ?? null, eventId: e ? Number(e.id) : null, scheduleId: null,
            documentId: int(e?.document_id), documentNo: str(e?.document_no),
            paymentId: int(e?.payment_id), paymentNo: str(e?.payment_no),
            payees: e ? rowPayees(coverage.get(Number(e.id))) : []
          });
        }
        if (hasRoyalty(c.mode)) {
          for (const e of mine.filter((x) => x.lump_seq === null || x.lump_seq === undefined)) {
            const unit = int(e.unit_amount); const qty = e.quantity === null ? null : Number(e.quantity);
            const sample = e.sample_quantity === null ? 0 : Number(e.sample_quantity);
            const grossMinor = unit !== null && qty ? unit * Math.max(0, qty - sample) : Number(e.gross_amount ?? e.amount ?? 0);
            const report = toMajor(grossMinor, c.currency);
            rows.push({
              key: `ev:${e.id}`, kind: "report", conditionId: c.id,
              label: `${str(e.period) ?? dateStr(e.occurred_on)} の報告`,
              sub: unit !== null && qty ? `${qty.toLocaleString("ja-JP")} 部 × ${yenText(toMajor(unit, c.currency), c.currency)} × ${rateText}`
                : `報告額 ${yenText(report, c.currency)} × ${rateText}`,
              seq: null, amount: ratePct ? toMajor(floorRoyalty((grossMinor * ratePct) / 100), c.currency) : null, reportAmount: report,
              payOn: str(e.schedule_pay_on), payBasis: null,
              state: rowState({ eventId: Number(e.id), documentId: int(e.document_id), paymentStatus: str(e.payment_status),
                                payeesDone: payeesComplete(coverage.get(Number(e.id))) }, "recorded"),
              occurredOn: dateStr(e.occurred_on), eventId: Number(e.id), scheduleId: int(e.schedule_id),
              documentId: int(e.document_id), documentNo: str(e.document_no),
              paymentId: int(e.payment_id), paymentNo: str(e.payment_no),
              payees: rowPayees(coverage.get(Number(e.id)))
            });
          }
          const ids = new Set(condIdsBySeries.get(c.series) ?? [c.id]);
          for (const s of schedules.filter((x) => ids.has(Number(x.condition_id)))) {
            rows.push({
              key: `sch:${s.id}`, kind: "waiting", conditionId: c.id,
              label: `${str(s.label) ?? s.due_on} の報告`,
              sub: c.media === "digital" ? `配信価格 × DL 数 × ${rateText}${c.mode === "lump_advance" ? "。前払いから差し引く" : ""}`
                : `部数 × 本体価格 × ${rateText}${c.mode === "lump_advance" ? "。前払いから差し引く" : ""}`,
              seq: null, amount: null, reportAmount: null, payOn: str(s.pay_on), payBasis: `締め ${s.due_on}`,
              state: "waiting", occurredOn: str(s.due_on), eventId: null, scheduleId: Number(s.id),
              documentId: null, documentNo: null, paymentId: null, paymentNo: null, payees: []
            });
          }
        }
        return {
          conditionId: c.id, conditionNo: c.conditionNo, media: c.media, mediaLabel: MEDIA_LABEL[c.media],
          partyId: c.partyId, partyName: c.partyName, individual: c.individual,
          mode: c.mode, modeLabel: PUB_FEE_MODE_LABEL[c.mode],
          summary: hasLump(c.mode) ? lumpRateText(c.mode, rateText, yenText(lumpTotal(inst), c.currency)) : rateText,
          ratePct, currency: c.currency, priceBasis: c.priceBasis, installments: inst,
          advance: c.mode === "lump_advance" ? lumpTotal(inst) : null,
          publisherName: release.publisherName,
          release: { on: release.on, label: releaseLabel, editionId: release.editionId },
          rows
        };
      });
      return { work: { id: Number(w.id), title: String(w.title ?? "") }, ready, groups };
    } catch (error) { throw translate(error); }
  }

  /** 一括の回を実績にする（回の金額の実績を 1 件立て、回に結ぶ）。 */
  async recordLump(input: { conditionId: number; seq: number; occurredOn?: string | null }, actor: string): Promise<{ eventId: number }> {
    try {
      return await inTransaction(this.database, async (client) => {
        if (!(await hasLumpColumn(client))) {
          throw new DomainError("CONFLICT", "一括の回を実績にするには、先に infra/v3/248_event_lump_seq.sql を流してください");
        }
        // 同じ回を 2 人が同時に押しても 1 件だけにする。
        await client.query("SELECT id FROM conditions WHERE id = $1 FOR UPDATE", [input.conditionId]);
        const c = (await this.conditions(client, 0, input.conditionId))[0];
        if (!c) throw new DomainError("NOT_FOUND", "出版（紙・電子）の作者の条件が見つかりません（いまの版を選んでください）");
        if (!hasLump(c.mode)) throw new DomainError("VALIDATION", "この条件は一括払いではありません");
        const inst = (await readInstallments(client, [c.id])).get(c.id) ?? [];
        const i = inst.find((x) => x.seq === input.seq);
        if (!i) throw new DomainError("NOT_FOUND", `一括の ${input.seq} 回目がありません`);
        const dup = (await client.query(
          `SELECT e.id FROM condition_events e JOIN conditions x ON x.id = e.condition_id
            WHERE e.status = 'active' AND e.lump_seq = $2 AND COALESCE(x.series_id, x.id) = $1 LIMIT 1`, [c.series, i.seq])).rows[0];
        if (dup) throw new DomainError("CONFLICT", `一括の ${i.seq} 回目はもう実績になっています`);
        const w = (await client.query("SELECT work_id FROM conditions WHERE id = $1", [c.id])).rows[0] as { work_id: number | null } | undefined;
        const release = w?.work_id ? this.releaseOf(c, await this.editions(client, Number(w.work_id))).on : null;
        const payOn = lumpPayOn(i, release);
        const amountMinor = toMinor(i.amount, c.currency);
        const label = lumpLineLabel(MEDIA_LABEL[c.media] as "紙" | "電子", i.seq);
        const made = await this.deps.events.addWithin(client, c.id, {
          eventType: "delivery", occurredOn: input.occurredOn || todayTokyo(), period: label,
          grossAmount: amountMinor, amount: amountMinor, note: `出版の台帳：${label}`
        }, actor);
        await client.query("UPDATE condition_events SET lump_seq = $2 WHERE id = $1", [made.id, i.seq]);
        if (payOn) {
          // 支払期日（235）。無い DB では書かない。
          await client.query("SAVEPOINT pay_due");
          try { await client.query("UPDATE condition_events SET pay_due_on = $2::date WHERE id = $1", [made.id, payOn]); }
          catch (error) { await client.query("ROLLBACK TO SAVEPOINT pay_due"); if (!isMissing(error)) throw error; }
        }
        await recordAudit(client, {
          actor, action: "pub_ledger.lump_record", targetType: "condition", targetId: c.id,
          detail: { eventId: made.id, seq: i.seq, amount: amountMinor, payOn }
        });
        return { eventId: made.id };
      });
    } catch (error) { throw translate(error); }
  }

  /** 刊行日（電子は配信開始予定日）を入れる。作品の刊行物に入れ、無ければ刊行物を作る。 */
  async setRelease(input: { conditionId: number; on: string }, actor: string): Promise<{ editionId: number; on: string }> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.on ?? ""))) throw new DomainError("VALIDATION", "日付は 2027-03-31 の形で入れてください");
    try {
      return await inTransaction(this.database, async (client) => {
        const c = (await this.conditions(client, 0, input.conditionId))[0];
        if (!c) throw new DomainError("NOT_FOUND", "出版（紙・電子）の作者の条件が見つかりません");
        const w = (await client.query("SELECT work_id FROM conditions WHERE id = $1", [c.id])).rows[0] as { work_id: number | null } | undefined;
        if (!w?.work_id) throw new DomainError("VALIDATION", "条件に作品が付いていません");
        const workId = Number(w.work_id);
        const eds = await this.editions(client, workId);
        const sameMedia = eds.filter((e) => e.media === c.media);
        const mine = c.targetPartyId ? sameMedia.filter((e) => e.publisherPartyId === c.targetPartyId) : sameMedia;
        // 日付の無い刊行物があればそれに入れる。日付のある刊行物しか無ければ、早いほうを直す（刊行日の取り違え）。
        const target = mine.find((e) => !e.publishedOn) ?? mine[0] ?? null;
        let editionId: number;
        if (target) {
          await client.query("UPDATE work_editions SET published_on = $2::date, updated_at = now() WHERE id = $1", [target.id, input.on]);
          editionId = target.id;
          await recordAudit(client, {
            actor, action: "work_edition.update", targetType: "work", targetId: workId,
            detail: { editionId, publishedOn: { before: target.publishedOn, after: input.on }, via: "pub_ledger" }
          });
        } else {
          const made = await this.deps.editions.createWithin(client, workId, {
            media: c.media, publisherPartyId: c.targetPartyId ?? null,
            relation: c.targetPartyId ? "sublicense" : "own", publishedOn: input.on,
            notes: "出版の台帳で刊行日を入れたときに作った"
          }, actor);
          editionId = made.id;
        }
        return { editionId, on: input.on };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 選んだ行で計算書の下書きを作る（引き出しで紙を見る）。作者は 1 人に限る。
   * 共著の取り分のある条件は、行ごとに受取人（payeePartyId）を渡す（受取人ごとに 1 枚。StatementIssuer.payeeOf）。
   */
  async draftStatement(input: { entries: StatementEntry[]; payOn: string | null }, actor: string) {
    const entries = input.entries.filter((e) => (e.eventIds ?? []).length);
    if (!entries.length) throw new DomainError("VALIDATION", "実績のある行を選んでください（予定のままの行は計算書に載りません）");
    try {
      const r = await this.database.query(
        "SELECT DISTINCT counterparty_id FROM conditions WHERE id = ANY($1::bigint[])", [entries.map((e) => e.conditionId)]);
      if (r.rows.length > 1) throw new DomainError("VALIDATION", "作者の違う行は 1 枚の計算書にできません。作者ごとに選んでください");
    } catch (error) { throw translate(error); }
    const payOn = String(input.payOn ?? "").trim() || null;
    const made = await this.deps.issuer.draft({
      entries,
      manualInputs: {
        ...(payOn ? { PAYMENT_DATE: payOn, paymentDueDate: payOn, 支払期日: payOn } : {}),
        // 決めるときに同じ束で決める（issueDraft）。
        _pubLedgerEntries: entries.map((e) => ({ conditionId: e.conditionId, eventIds: e.eventIds,
                                                 ...(e.payeePartyId ? { payeePartyId: e.payeePartyId } : {}) }))
      }
    }, actor);
    return { documentId: made.id, totals: made.totals, lines: made.lines, templateKey: made.templateKey, payOn };
  }

  /** 下書きを決めて、支払（予定）まで立てる。支払が立てられなければ、決めた計算書は残して理由を返す。 */
  async decideStatement(documentId: number, actor: string) {
    let draft: Record<string, any> | undefined;
    try {
      draft = (await this.database.query(
        "SELECT id, status, manual_inputs FROM documents WHERE id = $1", [documentId])).rows[0] as Record<string, any> | undefined;
    } catch (error) { throw translate(error); }
    if (!draft) throw new DomainError("NOT_FOUND", `文書 ${documentId} が見つかりません`);
    if (draft.status !== "draft") throw new DomainError("CONFLICT", "この計算書はもう決まっているか、捨てられています");
    const manual = (draft.manual_inputs ?? {}) as Record<string, unknown>;
    const entries = Array.isArray(manual._pubLedgerEntries)
      ? (manual._pubLedgerEntries as Array<{ conditionId: number; eventIds: number[]; payeePartyId?: number | null }>)
          .map((e) => ({ conditionId: Number(e.conditionId), eventIds: (e.eventIds ?? []).map(Number),
                         ...(e.payeePartyId ? { payeePartyId: Number(e.payeePartyId) } : {}) }))
      : [];
    if (!entries.length) throw new DomainError("VALIDATION", "出版の台帳で作った下書きではありません（文書の画面から決めてください）");
    const issued = await this.deps.issuer.issueDraft(documentId, entries, actor);
    const dueOn = str(manual.paymentDueDate) ?? str(manual.PAYMENT_DATE);
    let payment: { id: number | null; paymentNo: string | null } | null = null;
    let paymentError: string | null = null;
    try {
      const pay = await this.deps.payments.createFromStatementDocument(documentId, actor, { dueOn: dueOn ?? undefined }) as any;
      payment = { id: int(pay?.id ?? pay?.paymentId), paymentNo: str(pay?.paymentNo ?? pay?.payment_no) };
    } catch (error) {
      paymentError = `計算書は決めましたが、支払を立てられませんでした：${(error as Error).message}`;
    }
    return { documentId, documentNo: (issued.document as any)?.documentNo ?? null, payment, paymentError };
  }
}

function shiftDays(on: string, days: number): string {
  const d = new Date(`${on}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
