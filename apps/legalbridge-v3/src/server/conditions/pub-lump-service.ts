import { inTransaction, type Queryable, type Transactable } from "../core/db.js";
import { DomainError, translate } from "../core/errors.js";
import { recordAudit } from "../core/audit.js";
import { toMajor, toMinor } from "../royalty/economics.js";
import type { ConditionWriteService } from "./write-service.js";
import {
  hasLump, hasRoyalty, lumpProblem, lumpTotal, readPubFeeMode,
  type LumpInstallment, type PubFeeMode, type PubMediaKind
} from "../documents/pub-lump.js";

/**
 * 出版（紙・電子）の作者の条件の「一括払い」（infra/v3/244。文の組み立ては documents/pub-lump.ts）。
 *
 * 払い方と一括の回を保存し、計算に使う列を合わせる（同じ条件の版をまたいで読む。改訂しても消えない）：
 *   royalty        → 計算方式 料率（一括の回は消す）
 *   lump           → 計算方式 定額、定額＝一括の合計
 *   lump_advance   → 計算方式 料率、前払保証（ag_amount）＝一括の合計（計算書で差し引く）
 *   lump_separate  → 計算方式 料率（前払保証は外す）
 * 計算方式・定額・前払保証は条件の直接編集（ConditionWriteService.updateEconomics の inPlace）で書くので、
 * 支払が立っている条件で計算方式を変えるときは断られる（監査も向こうで残る）。
 */

export interface PubLumpState {
  available: boolean;
  conditionId: number;
  media: PubMediaKind | null;
  currency: string;
  pricingModel: string | null;
  ratePct: number | null;
  mode: PubFeeMode;
  installments: LumpInstallment[];
}

const isMissing = (error: unknown) => ["42P01", "42703"].includes(String((error as { code?: string })?.code ?? ""));

/** 利用形態（出版・紙／出版・電子）から媒体。出版の作者の条件でなければ null。 */
const mediaOfUsage = (usage: unknown): PubMediaKind | null =>
  usage === "pub_print" ? "print" : usage === "pub_digital" ? "digital" : null;

/** 一括の回を読む（条件の系列ごと。いちばん新しい版に付いた回）。主単位にして返す。表が無い DB では投げる。 */
export async function readInstallments(client: Queryable, conditionIds: number[]): Promise<Map<number, LumpInstallment[]>> {
  const ids = [...new Set(conditionIds.filter((n) => Number.isFinite(n) && n > 0))];
  const out = new Map<number, LumpInstallment[]>();
  if (!ids.length) return out;
  const r = await client.query(
    `WITH owner AS (
       SELECT o.id AS condition_id, COALESCE(o.currency, 'JPY') AS currency,
              (SELECT max(i.condition_id) FROM pub_lump_installments i
                 JOIN conditions x ON x.id = i.condition_id
                WHERE COALESCE(x.series_id, x.id) = COALESCE(o.series_id, o.id)) AS holder
         FROM conditions o WHERE o.id = ANY($1::bigint[]))
     SELECT owner.condition_id, owner.currency, i.seq, i.amount, i.pay_rule, to_char(i.pay_on, 'YYYY-MM-DD') AS pay_on
       FROM owner JOIN pub_lump_installments i ON i.condition_id = owner.holder
      ORDER BY owner.condition_id, i.seq`, [ids]);
  for (const row of r.rows as Array<Record<string, any>>) {
    const id = Number(row.condition_id);
    if (!out.has(id)) out.set(id, []);
    out.get(id)!.push({ seq: Number(row.seq), amount: toMajor(Number(row.amount), String(row.currency)),
                        payRule: row.pay_rule === "on_date" ? "on_date" : "after_release", payOn: row.pay_on ?? null });
  }
  return out;
}

/** 文書の文脈の条件に、一括の回を付ける（表が無い DB では何もしない）。 */
export async function attachLumpInstallments(client: Queryable, conditions: Array<Record<string, unknown>>): Promise<void> {
  const lumpy = conditions.filter((c) => hasLump(readPubFeeMode(c.pubFeeMode)));
  if (!lumpy.length) return;
  try {
    const byId = await readInstallments(client, lumpy.map((c) => Number(c.id)));
    for (const c of lumpy) c.lumpInstallments = byId.get(Number(c.id)) ?? [];
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
}

function clean(input: Array<Partial<LumpInstallment>>): LumpInstallment[] {
  return input.map((r, i) => {
    const payRule = r.payRule === "on_date" ? "on_date" : "after_release";
    const payOn = payRule === "on_date" ? (String(r.payOn ?? "").trim() || null) : null;
    return { seq: i + 1, amount: Number(r.amount), payRule, payOn };
  });
}

export class PubLumpService {
  constructor(private readonly database: Queryable & Transactable, private readonly writes: ConditionWriteService) {}

  /** 244 が当たっているか（払い方の列と一括の回の表があるか）。 */
  async ready(): Promise<boolean> {
    try {
      await this.database.query("SELECT pub_fee_mode FROM conditions LIMIT 0");
      await this.database.query("SELECT 1 FROM pub_lump_installments LIMIT 0");
      return true;
    } catch (error) {
      if (isMissing(error)) return false;
      throw translate(error);
    }
  }

  async get(conditionId: number): Promise<PubLumpState> {
    const c = await this.head(this.database, conditionId);
    try {
      const mode = await this.modeOf(this.database, conditionId);
      const installments = (await readInstallments(this.database, [conditionId])).get(conditionId) ?? [];
      return { ...c, available: true, mode, installments: hasLump(mode) ? installments : [] };
    } catch (error) {
      if (isMissing(error)) return { ...c, available: false, mode: "royalty", installments: [] };
      throw translate(error);
    }
  }

  async save(conditionId: number, input: { mode: PubFeeMode; installments: Array<Partial<LumpInstallment>> }, actor: string): Promise<PubLumpState> {
    const head = await this.head(this.database, conditionId);
    if (!head.media) throw new DomainError("VALIDATION", "一括払いは、利用形態が 出版・紙／出版・電子 の条件にだけ入れられます");
    const mode = readPubFeeMode(input.mode);
    const installments = hasLump(mode) ? clean(input.installments ?? []) : [];
    const problem = lumpProblem(mode, installments, head.ratePct != null);
    if (problem) throw new DomainError("VALIDATION", problem);
    const before = await this.get(conditionId);
    if (!before.available) throw new DomainError("CONFLICT", "一括払いの表がまだありません（infra/v3/244 を当ててください）");

    // 計算に使う列（計算方式・定額・前払保証）を合わせる。変わる列だけを直接編集で書く。
    const totalMinor = toMinor(lumpTotal(installments), head.currency);
    const pricingModel = mode === "lump" ? "fixed" : "revenue_rate";
    const patch: Record<string, unknown> = {};
    if (head.pricingModel !== pricingModel) patch.pricingModel = pricingModel;
    if (mode === "lump") patch.flatAmount = totalMinor;
    // 一括だけでなくなったら、一括の合計として入れた定額を外す（料率の計算は定額を読まないが、残すと台帳で紛らわしい）。
    else if (before.mode === "lump") patch.flatAmount = null;
    const agNow = await this.agOf(this.database, conditionId);
    if (mode === "lump_advance" && agNow !== totalMinor) patch.agAmount = totalMinor;
    // 前払いでなくなったら、前払いとして入れた額を外す（ほかの理由で入れた前払保証は、前払いのときだけ置き換える）。
    if (mode !== "lump_advance" && before.mode === "lump_advance" && agNow != null) patch.agAmount = null;
    if (Object.keys(patch).length) {
      // 計算方式を変えないとき（前払保証だけ）は、支払が立っていても書く（契約の取り決めの記録）。
      await this.writes.updateEconomics(conditionId, patch as never, actor, null,
        { inPlace: true, allowPaid: patch.pricingModel === undefined });
    }

    try {
      await inTransaction(this.database, async (client) => {
        // royalty も書く（空にすると、古い版に残っている払い方が読まれる）。
        await client.query("UPDATE conditions SET pub_fee_mode = $2, updated_at = now() WHERE id = $1", [conditionId, mode]);
        // 系列の回を入れ替える（いちばん新しい版に付ける）。
        await client.query(
          `DELETE FROM pub_lump_installments WHERE condition_id IN (
             SELECT x.id FROM conditions x WHERE COALESCE(x.series_id, x.id) =
               (SELECT COALESCE(c.series_id, c.id) FROM conditions c WHERE c.id = $1))`, [conditionId]);
        for (const r of installments) {
          await client.query(
            `INSERT INTO pub_lump_installments (condition_id, seq, amount, pay_rule, pay_on, created_by)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [conditionId, r.seq, toMinor(r.amount, head.currency), r.payRule, r.payOn, actor]);
        }
        await recordAudit(client, {
          actor, action: "condition.pub_lump", targetType: "condition", targetId: conditionId,
          detail: { from: { mode: before.mode, installments: before.installments }, to: { mode, installments } }
        });
      });
    } catch (error) { throw translate(error); }
    return this.get(conditionId);
  }

  private async head(client: Queryable, conditionId: number): Promise<Omit<PubLumpState, "available" | "mode" | "installments">> {
    const r = await client.query(
      `SELECT id, direction, usage_type, pricing_model, rate_ppm, COALESCE(currency, 'JPY') AS currency, status
         FROM conditions WHERE id = $1`, [conditionId]);
    const row = r.rows[0] as Record<string, any> | undefined;
    if (!row) throw new DomainError("NOT_FOUND", "条件が見つかりません");
    return {
      conditionId, media: row.direction === "in" ? mediaOfUsage(row.usage_type) : null, currency: String(row.currency),
      pricingModel: row.pricing_model ?? null, ratePct: row.rate_ppm == null ? null : Number(row.rate_ppm) / 10000
    };
  }

  private async agOf(client: Queryable, conditionId: number): Promise<number | null> {
    const r = await client.query("SELECT ag_amount FROM conditions WHERE id = $1", [conditionId]);
    const v = (r.rows[0] as { ag_amount?: unknown } | undefined)?.ag_amount;
    return v == null ? null : Number(v);
  }

  /** 払い方（同じ系列でいちばん新しい版に入っている値）。 */
  private async modeOf(client: Queryable, conditionId: number): Promise<PubFeeMode> {
    const r = await client.query(
      `SELECT x.pub_fee_mode FROM conditions x
        WHERE COALESCE(x.series_id, x.id) = (SELECT COALESCE(c.series_id, c.id) FROM conditions c WHERE c.id = $1)
          AND x.pub_fee_mode IS NOT NULL
        ORDER BY (x.id = $1) DESC, x.id DESC LIMIT 1`, [conditionId]);
    return readPubFeeMode((r.rows[0] as { pub_fee_mode?: unknown } | undefined)?.pub_fee_mode);
  }
}

