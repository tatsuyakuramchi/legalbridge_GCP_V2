import { dateStr, int, str, inTransaction, type Queryable, type Transactable } from "../core/db.js";
import { DomainError, translate } from "../core/errors.js";
import { ppmToPct } from "./economics.js";
import { timingOf, type Timing } from "./ledger-service.js";
import { titleKeySql } from "../works/dedupe.js";
import { isBroadRegionLabel } from "../core/rights-scope.js";
import type { ConditionEventService } from "../conditions/event-service.js";
import { msrpRateReceipt } from "./usage-type.js";

/**
 * 実績マップ（ボードゲームの許諾料。docs/royalty-map.md）。
 *
 * 作品ごとに 取引モデル（自社製造・自社販売／自社製造・他社販売／再許諾）× 相手先 のかたまりを並べ、
 * その中に「いつの分か」を 1 行ずつ下へ積む（新しい分が上）。
 *   時限式 … 作者の条件の締め（予定明細）から、まだ報告の無い分を「待ち」の行として版（言語）ごとに出す。
 *   イベント式 … 製造などが起きるたびに行を足す。
 * 1 行の保存は、そのかたまりの作者の条件（IN）ごとに実績を 1 件ずつ立てる（作者が 2 人なら 2 件）。算定（受領額・
 * 受領価格 × 数・基準価格 × 数 × 料率）はいまの実績のしくみ（conditions/event-service.ts）。
 * 作者ごとの「未計算の実績」から、選んで計算書を作る。
 */

export type MapUsage = "in_house" | "oem" | "sublicense";
export const MAP_USAGES: MapUsage[] = ["sublicense", "oem", "in_house"];
const USAGE_LABEL: Record<MapUsage, string> = { in_house: "自社製造・自社販売", oem: "OEM（自社製造・他社販売）", sublicense: "再許諾" };
const EVENT_TYPE: Record<MapUsage, string> = { in_house: "sales", oem: "manufacturing", sublicense: "sublicense_receipt" };
/** 名目（240）。 */
export type FeeKind = "royalty" | "advance";
export const FEE_KIND_LABEL: Record<FeeKind, string> = { royalty: "ロイヤリティ", advance: "アドバンス" };
export const readFeeKind = (v: unknown): FeeKind | null => v === "royalty" || v === "advance" ? v : null;
/** アドバンスの期間名の既定。 */
export const ADVANCE_DEFAULT_PERIOD = "初回アドバンス";
export const isMapUsage = (v: unknown): v is MapUsage => v === "in_house" || v === "oem" || v === "sublicense";

export interface MapIn {
  id: number; seriesId: number; conditionNo: string | null; partyId: number; partyName: string;
  ratePct: number | null; unitAmount: number | null; timing: Timing; targetPartyId: number | null;
}
export interface MapOut {
  id: number; seriesId: number; conditionNo: string | null; partyId: number; partyName: string;
  languages: string[]; regions: string[]; unitAmount: number | null;
  /** 受領額の出し方（OUT 条件の計算方式）。再許諾：revenue_rate＝MSRP × 料率 × 個数／unit_rate＝基準価格 × 個数。 */
  pricingModel?: string | null;
  /** 再許諾先との料率（%）。再許諾の MSRP × 料率 × 個数の既定。 */
  ratePct?: number | null;
  /** 他社販売（OEM）の単価の基準。list＝MSRP／supply＝卸価格。 */
  priceBasis?: string | null;
}
export interface MapRowAuthor { eventId: number; conditionId: number; partyName: string; amount: number; documentId: number | null; documentNo: string | null }
export interface MapRow {
  key: string;
  status: "waiting" | "entered" | "issued";
  /** 発生日（待ちの行は締め日）。 */
  occurredOn: string;
  /** 期間の名前（「2026年7〜9月」）。イベント式は空のことがある。 */
  period: string | null;
  languages: string[];
  /** 許諾地域（この報告の分）。 */
  regions: string[];
  /** 版名（言語でなく IP・仕様で分かれる版。OEM の「FF版」）。 */
  edition: string | null;
  quantity: number | null; unitAmount: number | null; grossAmount: number | null;
  /** 非加算個数（見本など、作者に払わない数）。 */
  sampleQuantity: number | null;
  /** 再許諾の MSRP × 料率 × 個数で入れた行の、再許諾先との料率（%。252）。単価は MSRP。 */
  outRatePct?: number | null;
  /** 作者へ払う期日（入れたもの。235）。 */
  payDueOn: string | null;
  /** 名目（240）。royalty＝ロイヤリティ／advance＝アドバンス。空はこれまでの実績。 */
  feeKind: FeeKind | null;
  note: string | null;
  authors: MapRowAuthor[];
  /** 待ちの行：作者の条件ごとの締め（報告なし・保存に使う）。 */
  schedules: Array<{ conditionId: number; scheduleId: number }>;
}
export interface MapBlock {
  key: string; usageType: MapUsage; label: string; timing: Timing;
  out: MapOut | null; ins: MapIn[];
  rows: MapRow[];
  /** 入れられる版（言語）。許諾先の許諾言語。空なら言語を聞かない。 */
  languages: string[];
  /** 選べる許諾地域（許諾先の許諾地域。空なら自由に書く）。 */
  regions: string[];
}
export interface RoyaltyMap {
  work: { id: number; workCode: string | null; title: string };
  blocks: MapBlock[];
  duplicates: Array<{ id: number; workCode: string | null; title: string; conditionCount: number }>;
  /** マップに載せられない条件（利用区分の空の許諾先・作者の条件など）。 */
  problems: string[];
  /** 直しに開く条件（利用区分の空の条件）。画面のボタンになる。 */
  fixes?: Array<{ id: number; conditionNo: string | null; label: string }>;
}

export interface MapEntryInput {
  workId: number; usageType: MapUsage; outConditionId: number | null;
  occurredOn: string; period?: string | null;
  /** 待ちの行から入れるとき、その締め日（作者の条件ごとの締めに当てる）。 */
  scheduleDue?: string | null;
  languages?: string[];
  regions?: string[];
  /** 版名（FF版など）。計算書の製品名に出る。 */
  edition?: string | null;
  quantity?: number | null; unitAmount?: number | null; grossAmount?: number | null;
  /** 非加算個数（見本など）。 */
  sampleQuantity?: number | null;
  /**
   * 再許諾の受領額を MSRP × 料率 × 個数で出すときの、再許諾先との料率（%）。unitAmount は MSRP。
   * 受領額はここで出す（四捨五入）。作者への許諾料は 受領額 × 作者の料率。
   */
  outRatePct?: number | null;
  /** 作者へ払う期日（事業部の依頼の「振込期日」）。計算書の支払予定日になる。 */
  payDueOn?: string | null;
  /** 名目。アドバンスは締め（期間）に結ばない（時限式の条件でも初回のアドバンスがある）。 */
  feeKind?: FeeKind | null;
  taxIncluded?: boolean | null;
  note?: string | null;
}

export interface AuthorUnbilled {
  eventId: number; conditionId: number; conditionNo: string | null;
  workId: number | null; workTitle: string | null;
  usageType: string | null; usageLabel: string;
  outPartyName: string | null;
  occurredOn: string; period: string | null; languages: string[]; regions: string[]; edition: string | null;
  quantity: number | null; unitAmount: number | null; grossAmount: number | null; sampleQuantity: number | null; amount: number;
  payDueOn: string | null;
  feeKind: FeeKind | null;
}

const langs = (xs: unknown): string[] =>
  (Array.isArray(xs) ? xs.map(String) : []).filter((x) => x && x !== "全言語");
const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join("|") === [...b].sort().join("|");
const num = (v: unknown): number | null => v === null || v === undefined ? null : Number(v);

/**
 * 再許諾の MSRP × 料率 × 個数の入力を読む（受領額を出す）。その形でなければ null。足りない値は止める。純粋関数。
 * 受領額 ＝ MSRP ×（個数 − 非加算）× 料率 を四捨五入（usage-type.ts の msrpRateReceipt）。
 */
export function msrpEntryOf(input: Pick<MapEntryInput, "usageType" | "outRatePct" | "quantity" | "unitAmount" | "sampleQuantity" | "feeKind">):
  { gross: number; quantity: number; sampleQuantity: number | null; msrp: number; outRatePpm: number } | null {
  if (input.usageType !== "sublicense" || input.outRatePct === null || input.outRatePct === undefined) return null;
  if (input.feeKind === "advance") throw new DomainError("VALIDATION", "アドバンスは受領額で入れてください（MSRP × 料率 × 個数は使いません）");
  const outRatePpm = Math.round(Number(input.outRatePct) * 10000);
  if (!(outRatePpm > 0 && outRatePpm <= 1_000_000)) throw new DomainError("VALIDATION", "再許諾先との料率（%）を 0 より大きく 100 以下で入れてください");
  const msrp = Math.round(Number(input.unitAmount ?? 0));
  if (!(msrp > 0)) throw new DomainError("VALIDATION", "MSRP（1 個あたり）を入れてください");
  const quantity = Number(input.quantity ?? 0);
  if (!(quantity > 0)) throw new DomainError("VALIDATION", "個数を入れてください");
  const sampleQuantity = input.sampleQuantity === null || input.sampleQuantity === undefined ? null : Number(input.sampleQuantity);
  if (!(quantity - (sampleQuantity ?? 0) > 0)) throw new DomainError("VALIDATION", "非加算個数を引くと0個になります");
  const gross = msrpRateReceipt({ msrp, quantity, sampleQuantity, outRatePpm });
  if (!(gross > 0)) throw new DomainError("VALIDATION", "MSRP × 料率 × 個数が 0 になります。数字を確かめてください");
  return { gross, quantity, sampleQuantity, msrp, outRatePpm };
}

/** 実績の行の見分け（作者が違っても同じ報告なら 1 行）。純粋関数。 */
export function rowKey(e: { occurredOn: string; period: string | null; languages: string[]; regions?: string[]; edition?: string | null;
                              feeKind?: string | null;
                              quantity: number | null; unitAmount: number | null; grossAmount: number | null }): string {
  return [e.occurredOn, e.period ?? "", e.feeKind ?? "", [...e.languages].sort().join("・"), [...(e.regions ?? [])].sort().join("・"), e.edition ?? "",
          e.quantity ?? "", e.unitAmount ?? "", e.grossAmount ?? ""].join("|");
}
const regionsOf = (xs: unknown): string[] => (Array.isArray(xs) ? xs.map(String) : []).filter(Boolean);

/**
 * 作品のかたまりを組む（純粋関数）。作者の条件は利用区分ごと、許諾先は利用区分ごとに 1 かたまり。
 * 許諾先専用の作者の条件（target_party_id）はその許諾先のかたまりだけ。自社販売は許諾先なしの 1 かたまり。
 * 作者の条件があって許諾先の無い利用区分（他社販売・再許諾）は、許諾先なしのかたまりを出す（足すため）。
 */
export function mapBlocks(ins: Array<MapIn & { usageType: MapUsage }>, outs: Array<MapOut & { usageType: MapUsage }>): MapBlock[] {
  const blocks: MapBlock[] = [];
  for (const usage of MAP_USAGES) {
    const uIns = ins.filter((c) => c.usageType === usage);
    const uOuts = outs.filter((o) => o.usageType === usage);
    const timing: Timing = uIns[0]?.timing ?? timingOf(null, usage);
    if (usage === "in_house") {
      if (uIns.length) blocks.push({ key: "in_house", usageType: usage, label: USAGE_LABEL[usage], timing, out: null, ins: uIns, rows: [], languages: [], regions: [] });
      continue;
    }
    for (const o of uOuts) {
      const covering = uIns.filter((c) => !c.targetPartyId || c.targetPartyId === o.partyId);
      const own = covering.filter((c) => c.targetPartyId === o.partyId);
      // ある作者に許諾先専用の条件があれば、その作者の一律の条件は外す（royalty/receipts.ts と同じ）。
      const use = covering.filter((c) => c.targetPartyId || !own.some((x) => x.partyId === c.partyId));
      blocks.push({ key: `${usage}:${o.seriesId}`, usageType: usage, label: USAGE_LABEL[usage], timing: use[0]?.timing ?? timing,
                    out: o, ins: use, rows: [], languages: o.languages, regions: o.regions });
    }
    if (uIns.length && !uOuts.length) {
      blocks.push({ key: `${usage}:none`, usageType: usage, label: USAGE_LABEL[usage], timing, out: null, ins: uIns, rows: [], languages: [], regions: [] });
    }
  }
  return blocks;
}

/** 実績にその列があるか（234・235 を当てる前の DB でも、その値を入れない記録は通す）。あると分かったら覚える。 */
const eventColumns = new Set<string>();
async function hasEventColumn(q: Queryable, column: "edition_label" | "pay_due_on" | "fee_kind" | "out_rate_ppm"): Promise<boolean> {
  if (eventColumns.has(column)) return true;
  const r = await q.query(`SELECT 1 FROM information_schema.columns
                            WHERE table_schema = current_schema() AND table_name = 'condition_events' AND column_name = $1`, [column]);
  if (r.rows.length) eventColumns.add(column);
  return r.rows.length > 0;
}

export class RoyaltyMapService {
  constructor(private readonly database: Transactable, private readonly events: Pick<ConditionEventService, "addWithin">) {}

  private async loadConditions(q: Queryable, workId: number) {
    const inRows = (await q.query(
      `SELECT c.id, COALESCE(c.series_id, c.id) AS series, c.condition_no, c.counterparty_id, p.name AS party_name, c.usage_type,
              c.rate_ppm, c.unit_amount, c.statement_timing, c.settlement_mode, c.target_party_id
         FROM conditions c JOIN parties p ON p.id = c.counterparty_id
        WHERE c.direction = 'in' AND c.kind = 'license' AND c.status = 'active' AND c.work_id = $1
          AND c.usage_type IN ('in_house', 'oem', 'sublicense')
        ORDER BY p.name, c.id`, [workId])).rows as Array<Record<string, any>>;
    const outRows = (await q.query(
      `SELECT c.id, COALESCE(c.series_id, c.id) AS series, c.condition_no, c.counterparty_id, p.name AS party_name, c.usage_type, c.unit_amount,
              c.pricing_model, c.rate_ppm, to_jsonb(c) ->> 'price_basis' AS price_basis,
              (SELECT array_agg(sc.label ORDER BY sc.sort_order, sc.label) FROM condition_scopes sc
                WHERE sc.condition_id = c.id AND sc.scope_type = 'language') AS languages,
              (SELECT array_agg(sc.label ORDER BY sc.sort_order, sc.label) FROM condition_scopes sc
                WHERE sc.condition_id = c.id AND sc.scope_type = 'region') AS regions
         FROM conditions c JOIN parties p ON p.id = c.counterparty_id
        WHERE c.direction = 'out' AND c.status = 'active' AND c.work_id = $1
          AND (c.usage_type IN ('oem', 'sublicense') OR (c.usage_type IS NULL AND c.kind = 'license'))
        ORDER BY p.name, c.id`, [workId])).rows as Array<Record<string, any>>;
    const ins = inRows.map((c) => ({
      id: Number(c.id), seriesId: Number(c.series), conditionNo: str(c.condition_no), partyId: Number(c.counterparty_id),
      partyName: String(c.party_name ?? ""), ratePct: c.rate_ppm === null ? null : ppmToPct(Number(c.rate_ppm)),
      unitAmount: int(c.unit_amount), timing: timingOf(c.statement_timing, c.usage_type, c.settlement_mode),
      targetPartyId: int(c.target_party_id), usageType: c.usage_type as MapUsage
    }));
    const outsAll = outRows.map((o) => ({
      id: Number(o.id), seriesId: Number(o.series), conditionNo: str(o.condition_no), partyId: Number(o.counterparty_id),
      partyName: String(o.party_name ?? ""), languages: langs(o.languages),
      regions: (Array.isArray(o.regions) ? o.regions.map(String) : []).filter((x: string) => x !== "全世界" && !isBroadRegionLabel(x)),
      unitAmount: int(o.unit_amount), usageType: (o.usage_type ?? null) as MapUsage | null,
      pricingModel: str(o.pricing_model), ratePct: o.rate_ppm === null || o.rate_ppm === undefined ? null : ppmToPct(Number(o.rate_ppm)),
      priceBasis: str(o.price_basis)
    }));
    // 利用区分の空の作者の条件（取込のまま等）。どのかたまりにも載らないので、直す先として出す。
    const blankIns = (await q.query(
      `SELECT c.id, c.condition_no, p.name AS party_name, c.rate_ppm
         FROM conditions c JOIN parties p ON p.id = c.counterparty_id
        WHERE c.direction = 'in' AND c.kind = 'license' AND c.status = 'active' AND c.work_id = $1 AND c.usage_type IS NULL
        ORDER BY p.name, c.id`, [workId])).rows as Array<Record<string, any>>;
    const blankOuts = outsAll.filter((o) => !o.usageType);
    const problems = [
      ...blankIns.map((c) =>
        `作者の条件 ${c.party_name}${c.rate_ppm === null ? "" : ` ${ppmToPct(Number(c.rate_ppm))}%`}（${str(c.condition_no) ?? `#${c.id}`}）は利用区分が空なので、マップに載せていません（条件明細で OEM（自社製造・他社販売）・再許諾・自社製造・自社販売のどれかを入れる）`),
      ...blankOuts.map((o) =>
        `許諾先 ${o.partyName}（${o.conditionNo ?? `#${o.id}`}）は利用区分が空なので、マップに載せていません（条件明細で OEM（自社製造・他社販売）か再許諾を入れる）`)
    ];
    const fixes = [
      ...blankIns.map((c) => ({ id: Number(c.id), conditionNo: str(c.condition_no), label: `${c.party_name}（作者）` })),
      ...blankOuts.map((o) => ({ id: o.id, conditionNo: o.conditionNo, label: `${o.partyName}（許諾先）` }))
    ];
    const outs = outsAll.filter((o): o is typeof o & { usageType: MapUsage } => isMapUsage(o.usageType));
    return { ins, outs, problems, fixes };
  }

  async forWork(workId: number, today = new Date().toISOString().slice(0, 10)): Promise<RoyaltyMap> {
    const q = this.database;
    try {
      const w = (await q.query("SELECT id, work_code, title FROM works WHERE id = $1", [workId])).rows[0] as any;
      if (!w) throw new DomainError("NOT_FOUND", `作品 ${workId} が見つかりません`);
      const { ins, outs, problems, fixes } = await this.loadConditions(q, workId);
      const blocks = mapBlocks(ins, outs);
      const series = [...new Set(ins.map((c) => c.seriesId))];

      // 実績（作者の条件の系列のもの）。
      const evRows = series.length ? (await q.query(
        `SELECT e.id, e.condition_id, COALESCE(c.series_id, c.id) AS series, e.usage_type, e.out_condition_id,
                COALESCE(oc.series_id, oc.id) AS out_series, e.occurred_on, e.period, e.scope_languages, e.scope_regions,
                to_jsonb(e) ->> 'edition_label' AS edition_label, to_jsonb(e) ->> 'pay_due_on' AS pay_due_on,
                to_jsonb(e) ->> 'fee_kind' AS fee_kind, to_jsonb(e) ->> 'out_rate_ppm' AS out_rate_ppm,
                e.quantity, e.unit_amount, e.sample_quantity,
                e.gross_amount, e.amount, e.note, e.work_id, e.schedule_id,
                CASE WHEN d.status = 'void' THEN NULL ELSE e.document_id END AS document_id,
                CASE WHEN d.status = 'void' THEN NULL ELSE d.document_no END AS document_no
           FROM condition_events e
           JOIN conditions c ON c.id = e.condition_id
           LEFT JOIN conditions oc ON oc.id = e.out_condition_id
           LEFT JOIN documents d ON d.id = e.document_id
          WHERE e.status = 'active' AND COALESCE(c.series_id, c.id) = ANY($1::bigint[])
            AND e.usage_type IN ('in_house', 'oem', 'sublicense')
          ORDER BY e.occurred_on DESC, e.id`, [series])).rows as Array<Record<string, any>> : [];
      // 締め（時限式の待ちの行）。前後の幅は、締め日が 200 日前〜100 日先。報告なしにした回は出さない。
      const from = new Date(`${today}T00:00:00Z`); from.setUTCDate(from.getUTCDate() - 200);
      const to = new Date(`${today}T00:00:00Z`); to.setUTCDate(to.getUTCDate() + 100);
      const schRows = ins.length ? (await q.query(
        `SELECT s.id, s.condition_id, s.due_on, s.label
           FROM condition_schedules s
          WHERE s.condition_id = ANY($1::bigint[]) AND s.due_on BETWEEN $2::date AND $3::date
            AND NOT EXISTS (SELECT 1 FROM royalty_round_skips k WHERE k.condition_id = s.condition_id AND k.schedule_id = s.id)
          ORDER BY s.due_on DESC`, [ins.map((c) => c.id), from.toISOString().slice(0, 10), to.toISOString().slice(0, 10)])).rows as Array<Record<string, any>> : [];

      for (const b of blocks) {
        const bSeries = new Set(b.ins.map((c) => c.seriesId));
        const mine = evRows.filter((e) => bSeries.has(Number(e.series)) && e.usage_type === b.usageType
          && (b.out ? Number(e.out_series) === b.out.seriesId : b.usageType === "in_house" ? (!e.work_id || Number(e.work_id) === workId) : !e.out_condition_id));
        const byKey = new Map<string, MapRow>();
        for (const e of mine) {
          const base = {
            occurredOn: dateStr(e.occurred_on)!, period: str(e.period), languages: langs(e.scope_languages),
            regions: regionsOf(e.scope_regions), edition: str(e.edition_label), feeKind: readFeeKind(e.fee_kind),
            quantity: num(e.quantity), unitAmount: int(e.unit_amount), grossAmount: int(e.gross_amount), sampleQuantity: num(e.sample_quantity),
            outRatePct: e.out_rate_ppm ? ppmToPct(Number(e.out_rate_ppm)) : null
          };
          const key = rowKey(base);
          const row = byKey.get(key) ?? { key, status: "entered" as const, ...base, payDueOn: dateStr(e.pay_due_on), note: str(e.note), authors: [], schedules: [] };
          const c = b.ins.find((x) => x.seriesId === Number(e.series));
          row.authors.push({ eventId: Number(e.id), conditionId: Number(e.condition_id), partyName: c?.partyName ?? "",
                             amount: Number(e.amount), documentId: int(e.document_id), documentNo: str(e.document_no) });
          if (e.schedule_id) row.schedules.push({ conditionId: Number(e.condition_id), scheduleId: Number(e.schedule_id) });
          byKey.set(key, row);
        }
        const rows: MapRow[] = [...byKey.values()].map((r) => ({ ...r, status: r.authors.every((a) => a.documentId) ? "issued" as const : "entered" as const }));
        if (b.timing === "periodic") {
          const expected = b.languages.length > 1 ? b.languages : [b.languages.length === 1 ? b.languages[0]! : ""];
          const sch = schRows.filter((s) => b.ins.some((c) => c.id === Number(s.condition_id)));
          const dues = [...new Map(sch.map((s) => [dateStr(s.due_on)!, str(s.label)])).entries()];
          for (const [due, label] of dues) {
            for (const lang of expected) {
              // アドバンスは期間の報告ではないので、待ちの行を埋めない。
              const has = mine.filter((e) => e.fee_kind !== "advance").some((e) => {
                const onSchedule = e.schedule_id && sch.some((s) => Number(s.id) === Number(e.schedule_id) && dateStr(s.due_on) === due);
                const sameLang = lang ? langs(e.scope_languages).includes(lang) : true;
                return (onSchedule || (dateStr(e.occurred_on) === due)) && sameLang;
              });
              if (has) continue;
              rows.push({
                key: `wait|${due}|${lang}`, status: "waiting", occurredOn: due, period: label, languages: lang ? [lang] : [],
                regions: [], edition: null, feeKind: "royalty", quantity: null, unitAmount: null, grossAmount: null, sampleQuantity: null, outRatePct: null, payDueOn: null, note: null, authors: [],
                schedules: sch.filter((s) => dateStr(s.due_on) === due).map((s) => ({ conditionId: Number(s.condition_id), scheduleId: Number(s.id) }))
              });
            }
          }
        }
        rows.sort((a, z) => (z.occurredOn.localeCompare(a.occurredOn)) || (a.status === "waiting" ? -1 : 0) - (z.status === "waiting" ? -1 : 0)
          || a.languages.join().localeCompare(z.languages.join()));
        b.rows = rows;
      }

      const dupRows = (await q.query(
        `SELECT w.id, w.work_code, w.title,
                (SELECT count(*)::int FROM conditions c WHERE c.work_id = w.id AND c.kind = 'license' AND c.status IN ('active', 'scheduled')) AS n
           FROM works w, works me
          WHERE me.id = $1 AND w.id <> me.id AND w.merged_into_id IS NULL AND w.status <> 'archived'
            AND ${titleKeySql("w.title")} = ${titleKeySql("me.title")} AND ${titleKeySql("me.title")} <> ''
          ORDER BY n DESC, w.id LIMIT 20`, [workId])).rows as Array<Record<string, any>>;
      return {
        work: { id: Number(w.id), workCode: str(w.work_code), title: String(w.title ?? "") },
        blocks,
        duplicates: dupRows.map((d) => ({ id: Number(d.id), workCode: str(d.work_code), title: String(d.title ?? ""), conditionCount: Number(d.n ?? 0) })),
        problems,
        fixes
      };
    } catch (error) { throw translate(error); }
  }

  /** 1 行を入れる：かたまりの作者の条件ごとに実績を 1 件。同じ分がもう入っていれば止める。 */
  async addEntry(input: MapEntryInput, actor: string): Promise<{ eventIds: number[] }> {
    if (!isMapUsage(input.usageType)) throw new DomainError("VALIDATION", "取引モデルが分かりません");
    try {
      return await inTransaction(this.database, async (client) => {
        const { ins, outs } = await this.loadConditions(client, input.workId);
        const out = input.outConditionId ? outs.find((o) => o.id === input.outConditionId || o.seriesId === input.outConditionId) ?? null : null;
        if (input.usageType !== "in_house" && !out) throw new DomainError("VALIDATION", "相手先（許諾先・卸先）の条件を選んでください");
        const block = mapBlocks(ins, outs).find((b) => b.usageType === input.usageType && (out ? b.out?.id === out.id : !b.out));
        if (!block?.ins.length) {
          throw new DomainError("VALIDATION", `この作品に ${USAGE_LABEL[input.usageType]} の作者の条件がありません。先に作者の条件を足してください`);
        }
        const languages = (input.languages ?? []).map((x) => x.trim()).filter(Boolean);
        if (out && out.languages.length > 1 && !languages.length) {
          throw new DomainError("VALIDATION", `どの版（言語）の分かを選んでください（許諾先は ${out.languages.join("・")}）`);
        }
        const feeKind = readFeeKind(input.feeKind);
        if (feeKind && !(await hasEventColumn(client, "fee_kind"))) {
          throw new DomainError("CONFLICT", "名目を入れるには、先に infra/v3/240_event_fee_kind.sql を流してください");
        }
        const period = str(input.period) ?? (feeKind === "advance" ? ADVANCE_DEFAULT_PERIOD : null);
        const regions = (input.regions ?? []).map((x) => x.trim()).filter(Boolean);
        const edition = str(input.edition);
        if (edition && !(await hasEventColumn(client, "edition_label"))) {
          throw new DomainError("CONFLICT", "版名を入れるには、先に infra/v3/234_event_edition_label.sql を流してください");
        }
        const payDueOn = str(input.payDueOn);
        if (payDueOn && !(await hasEventColumn(client, "pay_due_on"))) {
          throw new DomainError("CONFLICT", "支払期日を入れるには、先に infra/v3/235_event_pay_due_on.sql を流してください");
        }
        // 再許諾の MSRP × 料率 × 個数。受領額をここで出し、実績には受領額で立てて、MSRP・個数・料率を控える。
        const msrp = msrpEntryOf(input);
        if (msrp && !(await hasEventColumn(client, "out_rate_ppm"))) {
          throw new DomainError("CONFLICT", "MSRP × 料率 × 個数で入れるには、先に infra/v3/252_event_out_rate.sql を流してください");
        }
        const ids: number[] = [];
        for (const c of block.ins) {
          const dup = (await client.query(
            `SELECT e.id FROM condition_events e JOIN conditions c ON c.id = e.condition_id
              LEFT JOIN conditions oc ON oc.id = e.out_condition_id
              WHERE e.status = 'active' AND COALESCE(c.series_id, c.id) = $1 AND e.usage_type = $2
                AND COALESCE(COALESCE(oc.series_id, oc.id), 0) = COALESCE($3::bigint, 0)
                AND e.occurred_on = $4::date AND COALESCE(e.period, '') = COALESCE($5, '')
                AND COALESCE(e.scope_languages, '{}') @> $6::text[] AND COALESCE(e.scope_languages, '{}') <@ $6::text[]
                AND COALESCE(e.scope_regions, '{}') @> $7::text[] AND COALESCE(e.scope_regions, '{}') <@ $7::text[]
                AND COALESCE(to_jsonb(e) ->> 'edition_label', '') = COALESCE($8, '')
                AND (COALESCE(to_jsonb(e) ->> 'fee_kind', 'royalty') = 'advance') = $9::boolean`,
            [c.seriesId, input.usageType, out?.seriesId ?? null, input.occurredOn, period, languages, regions, edition, feeKind === "advance"])).rows[0];
          if (dup) throw new DomainError("CONFLICT", `${c.partyName} のこの分（${[period ?? input.occurredOn, ...languages, ...regions, edition].filter(Boolean).join("・")}）はもう入っています`);
          // アドバンスは締め（期間）に結ばない。
          const sch = input.scheduleDue && feeKind !== "advance" ? (await client.query(
            "SELECT id FROM condition_schedules WHERE condition_id = $1 AND due_on = $2::date ORDER BY id LIMIT 1",
            [c.id, input.scheduleDue])).rows[0] as { id: number } | undefined : undefined;
          const made = await this.events.addWithin(client, c.id, {
            eventType: EVENT_TYPE[input.usageType] as any, occurredOn: input.occurredOn, period,
            ...(msrp
              ? { quantity: null, unitAmount: null, grossAmount: msrp.gross, sampleQuantity: null, taxIncluded: null }
              : { quantity: input.quantity ?? null, unitAmount: input.unitAmount ?? null, grossAmount: input.grossAmount ?? null,
                  sampleQuantity: input.sampleQuantity ?? null, taxIncluded: input.taxIncluded ?? null }),
            amount: 0, note: str(input.note),
            usageType: input.usageType as any, outConditionId: out?.id ?? null, languages, regions, workId: input.workId,
            scheduleId: sch ? Number(sch.id) : null
          }, actor);
          if (msrp) {
            await client.query(
              "UPDATE condition_events SET quantity = $2, sample_quantity = $3, unit_amount = $4, out_rate_ppm = $5 WHERE id = $1",
              [made.id, msrp.quantity, msrp.sampleQuantity, msrp.msrp, msrp.outRatePpm]);
          }
          if (edition) await client.query("UPDATE condition_events SET edition_label = $2 WHERE id = $1", [made.id, edition]);
          if (payDueOn) await client.query("UPDATE condition_events SET pay_due_on = $2::date WHERE id = $1", [made.id, payDueOn]);
          if (feeKind) await client.query("UPDATE condition_events SET fee_kind = $2 WHERE id = $1", [made.id, feeKind]);
          ids.push(made.id);
        }
        return { eventIds: ids };
      });
    } catch (error) { throw translate(error); }
  }

  /** 作者の未計算の実績（計算書に載っていないもの）。全作品。 */
  async authorUnbilled(partyId: number): Promise<{ partyName: string; rows: AuthorUnbilled[] }> {
    try {
      const p = (await this.database.query("SELECT name FROM parties WHERE id = $1", [partyId])).rows[0] as any;
      if (!p) throw new DomainError("NOT_FOUND", `取引先 ${partyId} が見つかりません`);
      const r = (await this.database.query(
        `SELECT e.id, e.condition_id, c.condition_no, COALESCE(e.work_id, c.work_id) AS work_id, w.title AS work_title,
                e.usage_type, op.name AS out_party, e.occurred_on, e.period, e.scope_languages, e.scope_regions,
                to_jsonb(e) ->> 'edition_label' AS edition_label, to_jsonb(e) ->> 'pay_due_on' AS pay_due_on,
                to_jsonb(e) ->> 'fee_kind' AS fee_kind,
                e.quantity, e.unit_amount, e.gross_amount, e.sample_quantity, e.amount
           FROM condition_events e
           JOIN conditions c ON c.id = e.condition_id
           LEFT JOIN works w ON w.id = COALESCE(e.work_id, c.work_id)
           LEFT JOIN conditions oc ON oc.id = e.out_condition_id
           LEFT JOIN parties op ON op.id = oc.counterparty_id
           LEFT JOIN documents d ON d.id = e.document_id
          WHERE e.status = 'active' AND c.direction = 'in' AND c.kind = 'license' AND c.counterparty_id = $1
            AND e.usage_type IS NOT NULL AND (e.document_id IS NULL OR d.status = 'void')
          ORDER BY e.occurred_on DESC, w.title, e.id`, [partyId])).rows as Array<Record<string, any>>;
      return {
        partyName: String(p.name ?? ""),
        rows: r.map((e) => ({
          eventId: Number(e.id), conditionId: Number(e.condition_id), conditionNo: str(e.condition_no),
          workId: int(e.work_id), workTitle: str(e.work_title),
          usageType: str(e.usage_type), usageLabel: isMapUsage(e.usage_type) ? USAGE_LABEL[e.usage_type] : String(e.usage_type ?? ""),
          outPartyName: str(e.out_party), occurredOn: dateStr(e.occurred_on)!, period: str(e.period), languages: langs(e.scope_languages),
          regions: regionsOf(e.scope_regions), edition: str(e.edition_label),
          quantity: num(e.quantity), unitAmount: int(e.unit_amount), grossAmount: int(e.gross_amount),
          sampleQuantity: num(e.sample_quantity), amount: Number(e.amount), payDueOn: dateStr(e.pay_due_on), feeKind: readFeeKind(e.fee_kind)
        }))
      };
    } catch (error) { throw translate(error); }
  }
}
