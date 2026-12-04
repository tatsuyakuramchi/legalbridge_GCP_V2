import { inTransaction, type Queryable, type Transactable } from "../core/db.js";
import { DomainError, translate } from "../core/errors.js";
import { recordAudit } from "../core/audit.js";
import { ppmToPct, toMajor } from "./economics.js";
import { PRICING_MODEL_CSV } from "../conditions/export.js";
import { priceBasisOf, type PriceBasis } from "../conditions/royalty-in-lieu.js";
import { money } from "../documents/statement-detail.js";

/**
 * 許諾先（OUT 条件）からの「発売前の報告」（infra/v3/242）と、利用許諾料計算書の「詳細書類」（別紙）。
 *
 * 翻訳版などを現地の出版社に再許諾したとき、相手方は発売前に版・ブランド・販売地域などを知らせてくる
 * （V5 基本契約 第10条2項）。その報告を OUT 条件に版ごとに控え、作者（IN）への計算書に別紙として添える。
 * 別紙の 6 項目：
 *   現地の出版社・ブランド名 … OUT 条件の相手先 ＋ 報告のブランド名
 *   販売対象地域             … 報告の地域。空なら OUT 条件の地域（condition_scopes の region）
 *   初回製造予定数           … 計算書を作るときに文書の明細で入れる（documents/statement-detail.ts）
 *   現地での販売価格         … 同上（通貨の既定は OUT 条件の通貨）
 *   発売予定日               … 同上
 *   現地出版社との印税率および算定条件 … OUT 条件（料率・計算方式・算定の基礎・MG/AG）
 */

export interface ReleaseReport {
  id: number; conditionId: number; editionLabel: string | null; brandName: string | null; territory: string | null;
  reportedOn: string | null; note: string | null;
}
export interface ReleaseReportInput {
  editionLabel?: string | null; brandName?: string | null; territory?: string | null;
  reportedOn?: string | null; note?: string | null;
}

const SELECT = `SELECT id, condition_id, edition_label, brand_name, territory,
                       to_char(reported_on, 'YYYY-MM-DD') AS reported_on, note
                  FROM out_release_reports`;

const textOrNull = (v: unknown): string | null => { const s = String(v ?? "").trim(); return s ? s : null; };
const numOrNull = (v: unknown): number | null => (v === null || v === undefined || v === "" ? null : Number(v));

function toReport(r: Record<string, any>): ReleaseReport {
  return {
    id: Number(r.id), conditionId: Number(r.condition_id), editionLabel: r.edition_label ?? null, brandName: r.brand_name ?? null,
    territory: r.territory ?? null, reportedOn: r.reported_on ?? null, note: r.note ?? null
  };
}

/** 242 を当てる前の DB（表が無い）。 */
const isMissingTable = (error: unknown) => (error as { code?: string })?.code === "42P01";

export class ReleaseReportService {
  constructor(private readonly database: Queryable & Partial<Transactable>) {}

  /** OUT 条件の発売前の報告（同じ条件の版をまたいで。改訂しても報告は消えない）。表が無い DB では空。 */
  async list(conditionId: number): Promise<{ available: boolean; reports: ReleaseReport[] }> {
    try {
      const r = await this.database.query(
        `${SELECT} WHERE status = 'active' AND condition_id IN (
           SELECT id FROM conditions WHERE COALESCE(series_id, id) = (SELECT COALESCE(series_id, id) FROM conditions WHERE id = $1))
         ORDER BY reported_on NULLS LAST, id`, [conditionId]);
      return { available: true, reports: (r.rows as Array<Record<string, any>>).map(toReport) };
    } catch (error) {
      if (isMissingTable(error)) return { available: false, reports: [] };
      throw translate(error);
    }
  }

  async create(conditionId: number, input: ReleaseReportInput, actor: string): Promise<ReleaseReport> {
    try {
      return await inTransaction(this.database as Transactable, async (client) => {
        await this.assertOut(client, conditionId);
        const v = clean(input);
        const r = await client.query(
          `INSERT INTO out_release_reports (condition_id, edition_label, brand_name, territory, reported_on, note, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [conditionId, v.editionLabel, v.brandName, v.territory, v.reportedOn, v.note, actor]);
        const id = Number((r.rows[0] as { id: number }).id);
        await recordAudit(client, { actor, action: "release_report.create", targetType: "condition", targetId: conditionId, detail: { reportId: id, ...v } });
        return this.get(client, id);
      });
    } catch (error) { throw translate(error); }
  }

  async update(id: number, patch: ReleaseReportInput, actor: string): Promise<ReleaseReport> {
    try {
      return await inTransaction(this.database as Transactable, async (client) => {
        const cur = await this.get(client, id);
        const v = clean({ ...cur, ...Object.fromEntries(Object.entries(patch).filter(([, x]) => x !== undefined)) });
        await client.query(
          `UPDATE out_release_reports SET edition_label = $2, brand_name = $3, territory = $4, reported_on = $5, note = $6,
                  updated_at = now()
            WHERE id = $1`,
          [id, v.editionLabel, v.brandName, v.territory, v.reportedOn, v.note]);
        await recordAudit(client, { actor, action: "release_report.update", targetType: "condition", targetId: cur.conditionId, detail: { reportId: id, ...v } });
        return this.get(client, id);
      });
    } catch (error) { throw translate(error); }
  }

  async remove(id: number, actor: string): Promise<{ id: number }> {
    try {
      return await inTransaction(this.database as Transactable, async (client) => {
        const cur = await this.get(client, id);
        await client.query("UPDATE out_release_reports SET status = 'void', updated_at = now() WHERE id = $1", [id]);
        await recordAudit(client, { actor, action: "release_report.void", targetType: "condition", targetId: cur.conditionId, detail: { reportId: id } });
        return { id };
      });
    } catch (error) { throw translate(error); }
  }

  private async get(client: Queryable, id: number): Promise<ReleaseReport> {
    const r = await client.query(`${SELECT} WHERE id = $1 AND status = 'active'`, [id]);
    if (!r.rows[0]) throw new DomainError("NOT_FOUND", "発売前の報告が見つかりません");
    return toReport(r.rows[0] as Record<string, any>);
  }

  private async assertOut(client: Queryable, conditionId: number): Promise<void> {
    const r = await client.query("SELECT direction FROM conditions WHERE id = $1", [conditionId]);
    const row = r.rows[0] as { direction?: string } | undefined;
    if (!row) throw new DomainError("NOT_FOUND", "条件が見つかりません");
    if (row.direction !== "out") throw new DomainError("VALIDATION", "発売前の報告は許諾先（OUT）の条件にだけ入れられます");
  }
}

function clean(input: ReleaseReportInput): Required<ReleaseReportInput> {
  const date = (v: unknown, label: string) => {
    const s = textOrNull(v);
    if (s && !/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new DomainError("VALIDATION", `${label}は YYYY-MM-DD で入れてください`);
    return s;
  };
  return {
    editionLabel: textOrNull(input.editionLabel), brandName: textOrNull(input.brandName), territory: textOrNull(input.territory),
    reportedOn: date(input.reportedOn, "報告を受けた日"), note: textOrNull(input.note)
  };
}

// ---------------------------------------------------------------------------
// 計算書の詳細書類（別紙）
// ---------------------------------------------------------------------------

/** 別紙に出す OUT 条件の中身（DB から引いたもの）。金額は最小単位（economics の minor）。 */
export interface OutForDetail {
  id: number; conditionNo: string | null; name: string | null; partyName: string | null; workTitle: string | null;
  currency: string; pricingModel: string | null; ratePpm: number | null; unitAmount: number | null; flatAmount: number | null;
  mgAmount: number | null; agAmount: number | null; priceBasis: string | null; royaltyBase: string | null;
  regions: string[]; languages: string[];
}

/**
 * 別紙の 1 行（OUT 条件 × 報告。報告が無い OUT 条件も 1 行出す）。
 * key は「OUT 条件の id:報告の id（無ければ 0）」で、文書の明細（初回製造予定数・販売価格・発売予定日）と突き合わせる。
 * firstPrintQty・retailPrice・releaseOn はここでは空。計算書を作るときに文書の明細で入れる。
 */
export interface DetailRow {
  key: string; currency: string;
  conditionNo: string; workTitle: string; editionLabel: string;
  publisher: string; territory: string; firstPrintQty: string; retailPrice: string; releaseOn: string; royaltyTerms: string;
  reportedOn: string; note: string;
}

const fmtPct = (pct: number): string => `${Number(pct.toFixed(3))}%`;
const BASIS_TEXT: Record<PriceBasis, string> = { list: "現地の販売価格（定価・税抜）", supply: "卸価格（税抜）", receipts: "現地出版社の受領額" };

/** 現地出版社との印税率および算定条件（OUT 条件から）。「8%（現地の販売価格（定価・税抜）× 販売数量）／MG USD 1,000」。 */
export function royaltyTermsText(out: OutForDetail): string {
  const parts: string[] = [];
  const basis = priceBasisOf(out.priceBasis);
  const base = (out.royaltyBase ?? "").trim();
  if (out.pricingModel === "revenue_rate" && out.ratePpm != null) {
    const how = base || (basis ? `${BASIS_TEXT[basis]}${basis === "receipts" ? "" : " × 販売数量"}` : "");
    parts.push(`${fmtPct(ppmToPct(out.ratePpm))}${how ? `（${how}）` : ""}`);
  } else if (out.pricingModel === "unit_rate" && out.unitAmount != null) {
    parts.push(`1 部あたり ${money(toMajor(out.unitAmount, out.currency), out.currency)}${base ? `（${base}）` : ""}`);
  } else if (out.pricingModel === "fixed" && out.flatAmount != null) {
    parts.push(`定額 ${money(toMajor(out.flatAmount, out.currency), out.currency)}${base ? `（${base}）` : ""}`);
  } else {
    const label = PRICING_MODEL_CSV[String(out.pricingModel ?? "")];
    if (label && out.pricingModel !== "none") parts.push(label);
    if (base) parts.push(base);
  }
  if (out.mgAmount) parts.push(`最低保証 ${money(toMajor(out.mgAmount, out.currency), out.currency)}`);
  if (out.agAmount) parts.push(`前払保証 ${money(toMajor(out.agAmount, out.currency), out.currency)}`);
  return parts.join("／") || "—";
}

/** OUT 条件と報告から別紙の行を組む（純粋関数）。報告の無い OUT 条件も 1 行（ブランドは無く、地域は OUT 条件の地域）。 */
export function detailRowsOf(outs: OutForDetail[], reports: ReleaseReport[]): DetailRow[] {
  const rows: DetailRow[] = [];
  for (const out of outs) {
    const mine = reports.filter((r) => r.conditionId === out.id);
    const terms = royaltyTermsText(out);
    const outTerritory = out.regions.join("・");
    const base = { conditionNo: out.conditionNo ?? `#${out.id}`, workTitle: out.workTitle ?? "", royaltyTerms: terms,
                   currency: out.currency, firstPrintQty: "", retailPrice: "", releaseOn: "" };
    if (!mine.length) {
      rows.push({ ...base, key: `${out.id}:0`, editionLabel: "", publisher: out.partyName ?? "—", territory: outTerritory || "—",
                  reportedOn: "", note: "" });
      continue;
    }
    for (const r of mine) {
      rows.push({
        ...base,
        key: `${out.id}:${r.id}`,
        editionLabel: r.editionLabel ?? "",
        publisher: [out.partyName, r.brandName].filter(Boolean).join("／") || "—",
        territory: r.territory || outTerritory || "—",
        reportedOn: r.reportedOn ?? "", note: r.note ?? ""
      });
    }
  }
  return rows;
}

/** 計算書の実績が指す OUT 条件と、その発売前の報告を引く（表が無い DB では報告なし）。 */
export async function loadReleaseDetails(client: Queryable, outConditionIds: number[]): Promise<DetailRow[]> {
  const ids = [...new Set(outConditionIds.filter((n) => Number.isFinite(n) && n > 0))];
  if (!ids.length) return [];
  const r = await client.query(
    `SELECT c.id, c.condition_no, c.name, p.name AS party_name, w.title AS work_title, COALESCE(c.currency, 'JPY') AS currency,
            c.pricing_model, c.rate_ppm, c.unit_amount, c.flat_amount, c.mg_amount, c.ag_amount, c.price_basis, c.royalty_base,
            COALESCE((SELECT array_agg(s.label ORDER BY s.sort_order, s.label) FROM condition_scopes s
                       WHERE s.condition_id = c.id AND s.scope_type = 'region'), '{}') AS regions,
            COALESCE((SELECT array_agg(s.label ORDER BY s.sort_order, s.label) FROM condition_scopes s
                       WHERE s.condition_id = c.id AND s.scope_type = 'language'), '{}') AS languages
       FROM conditions c LEFT JOIN parties p ON p.id = c.counterparty_id LEFT JOIN works w ON w.id = c.work_id
      WHERE c.id = ANY($1::bigint[]) ORDER BY c.condition_no NULLS LAST, c.id`, [ids]);
  const outs: OutForDetail[] = (r.rows as Array<Record<string, any>>).map((x) => ({
    id: Number(x.id), conditionNo: x.condition_no ?? null, name: x.name ?? null, partyName: x.party_name ?? null,
    workTitle: x.work_title ?? null, currency: String(x.currency), pricingModel: x.pricing_model ?? null,
    ratePpm: numOrNull(x.rate_ppm), unitAmount: numOrNull(x.unit_amount), flatAmount: numOrNull(x.flat_amount),
    mgAmount: numOrNull(x.mg_amount), agAmount: numOrNull(x.ag_amount), priceBasis: x.price_basis ?? null,
    royaltyBase: x.royalty_base ?? null, regions: (x.regions ?? []).map(String), languages: (x.languages ?? []).map(String)
  }));
  let reports: ReleaseReport[] = [];
  try {
    // 改訂した OUT 条件でも、同じ系列の報告を拾う（報告は付けた版に残る）。
    const rr = await client.query(
      `SELECT x.*, o.id AS out_id FROM (${SELECT} WHERE status = 'active') x
         JOIN conditions rc ON rc.id = x.condition_id
         JOIN conditions o ON COALESCE(o.series_id, o.id) = COALESCE(rc.series_id, rc.id)
        WHERE o.id = ANY($1::bigint[]) ORDER BY x.reported_on NULLS LAST, x.id`, [ids]);
    reports = (rr.rows as Array<Record<string, any>>).map((x) => ({ ...toReport(x), conditionId: Number(x.out_id) }));
  } catch (error) {
    if (!isMissingTable(error)) throw error;
  }
  return detailRowsOf(outs, reports);
}
