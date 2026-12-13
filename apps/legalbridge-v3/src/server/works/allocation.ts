/**
 * 作品ごとの「分配（支払先と率）」。作品の取得（IN）の許諾の条件明細を、支払先 × 取引モデルの 1 枚の表にまとめる。
 *
 * 画集のように 1 作品に権利者ごとの条件明細が並ぶとき（ゲームのテーマ 3%・中のイラスト 7% など、
 * 相手ごとに個別条件書を出す）、条件明細の一覧では作品全体で誰に何 % 払っているかが見えない。ここで
 *   行 … 役割（作品の部分・条件名の（ ））× 支払先。共著の取り分があれば内訳（実質料率と分配方法）
 *   列 … 取引モデル（出版は紙・電子）
 *   合計 … 列ごとに料率で計算する条件の今の版の料率を足す
 * を作る。データは変えない（見え方だけ）。社内の画面だけで使い、個別条件書には出さない。
 *
 * 画面（client）からも読むので、サーバの依存を持たない純粋関数だけを置く。
 */

import { CONDITION_USAGE_TYPES } from "../core/condition-usage.js";

export interface AllocationShare { partyId: number; partyName: string; sharePpm: number; viaCounterparty?: boolean }
/** 入力（works/matrix.ts の MatrixCondition と同じ形の一部）。 */
export interface AllocationCondition {
  id: number; conditionNo: string | null; name: string;
  direction: string; kind: string; usageType: string | null; pricingModel: string;
  ratePpm: number | null; flatAmount: number | null; unitAmount: number | null; priceBasis: string | null; currency: string;
  status: string; effectiveFrom: string | null;
  counterpartyId: number | null; counterpartyName: string | null;
  targetPartyId?: number | null; targetPartyName?: string | null;
  /** 作品の部分（work_parts）。役割の列に出す。 */
  partName?: string | null;
  distribution: string | null; shares: AllocationShare[];
}

export interface AllocationColumn { usageType: string; label: string }
export interface AllocationCell {
  conditionId: number; conditionNo: string | null;
  /** 料率の条件は「3%」、定額・単価の条件は「定額 ¥…」。 */
  text: string; ratePpm: number | null;
  /** 適用日が先の改訂（予約）。 */
  scheduled: { conditionId: number; text: string; effectiveFrom: string | null } | null;
  /** 共著の取り分の内訳（実質料率）。 */
  shares: Array<{ partyName: string; sharePpm: number; effectivePpm: number | null; via: boolean }>;
  /** 分配方法（取り分があるときだけ）。 */
  distribution: string | null;
}
export interface AllocationRow {
  key: string; role: string | null; partyName: string; targetName: string | null;
  cells: Record<string, AllocationCell>;
}
export interface AllocationTable {
  columns: AllocationColumn[]; rows: AllocationRow[];
  /** 列ごとの合計（料率の条件の今の版だけ）。予約があれば予約後の合計も。 */
  totals: Record<string, { ratePpm: number; scheduledPpm: number | null; others: number }>;
  warnings: string[];
}

const COLUMN_LABEL: Record<string, string> = { pub_print: "紙", pub_digital: "電子" };
const ORDER = ["pub_print", "pub_digital", ...CONDITION_USAGE_TYPES.map((u) => u.value).filter((v) => v !== "pub_print" && v !== "pub_digital")];
const usageLabel = (v: string) => COLUMN_LABEL[v] ?? CONDITION_USAGE_TYPES.find((u) => u.value === v)?.label ?? v;
const BASIS_LABEL: Record<string, string> = { list: "定価・本体価格", supply: "卸価格", receipts: "受領額" };

/** 百万分率 → 「3%」「4.2%」（小数は 4 桁まで）。 */
export const ppmText = (ppm: number | null | undefined): string =>
  ppm === null || ppm === undefined ? "—" : `${String(Number((ppm / 10_000).toFixed(4)))}%`;
const yen = (n: number | null, currency: string) =>
  n === null ? "—" : currency === "JPY" ? `¥${n.toLocaleString("ja-JP")}` : `${(n / 100).toLocaleString("en-US")} ${currency}`;

/** 料率・金額の欄の文。 */
function amountText(c: AllocationCondition): string {
  if (c.pricingModel === "revenue_rate") return ppmText(c.ratePpm);
  if (c.pricingModel === "fixed") return `定額 ${yen(c.flatAmount, c.currency)}`;
  if (c.pricingModel === "unit_rate") return `単価 ${yen(c.unitAmount, c.currency)}`;
  return "—";
}

/**
 * 役割（テーマ・収録イラストなど）。作品の部分があればそれ。無ければ条件名の最後の（ ）
 * （版元・再許諾先の名前の（ ）は役割ではないので除く）。どちらも無ければ null。
 */
export function allocationRole(c: Pick<AllocationCondition, "name" | "partName" | "targetPartyName">): string | null {
  const part = String(c.partName ?? "").trim();
  if (part) return part;
  const m = /[（(]([^（）()]+)[）)]\s*$/.exec(String(c.name ?? "").trim());
  if (!m) return null;
  const inner = m[1].trim();
  if (!inner || inner === String(c.targetPartyName ?? "").trim() || /^(紙|電子)$/.test(inner)) return null;
  return inner;
}

const DIST_LABEL: Record<string, string> = { representative: "許諾者から分配", direct: "当社から直接分配" };

function cellOf(c: AllocationCondition): AllocationCell {
  const via = (s: AllocationShare) => c.distribution !== "representative" && s.viaCounterparty === true;
  return {
    conditionId: c.id, conditionNo: c.conditionNo, text: amountText(c),
    ratePpm: c.pricingModel === "revenue_rate" ? c.ratePpm : null, scheduled: null,
    shares: c.shares.map((s) => ({
      partyName: s.partyName, sharePpm: s.sharePpm, via: via(s),
      effectivePpm: c.pricingModel === "revenue_rate" && c.ratePpm !== null ? Math.round((c.ratePpm * s.sharePpm) / 1_000_000) : null
    })),
    distribution: c.shares.length ? (DIST_LABEL[c.distribution ?? ""] ?? DIST_LABEL.direct) : null
  };
}

/** 作品の条件明細から分配の表を作る。IN の許諾で、今の版（active）と予約（scheduled）だけを見る。 */
export function buildAllocation(conditions: AllocationCondition[]): AllocationTable {
  const ins = conditions.filter((c) => c.direction === "in" && c.kind === "license" && c.usageType
    && (c.status === "active" || c.status === "scheduled"));
  const used = new Set(ins.map((c) => c.usageType!));
  const columns = [...used].sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99))
    .map((u) => ({ usageType: u, label: usageLabel(u) }));
  const warnings: string[] = [];
  const rows = new Map<string, AllocationRow>();
  const rowKey = (c: AllocationCondition) => `${allocationRole(c) ?? ""}|${c.counterpartyId ?? c.counterpartyName ?? ""}|${c.targetPartyId ?? ""}`;
  // 今の版を先に置き、予約はその行の欄に添える（予約だけの条件は予約の欄として置く）。
  const sorted = [...ins].sort((a, b) => (a.status === "active" ? 0 : 1) - (b.status === "active" ? 0 : 1) || a.id - b.id);
  for (const c of sorted) {
    const key = rowKey(c);
    const row = rows.get(key) ?? { key, role: allocationRole(c), partyName: c.counterpartyName ?? "（相手先なし）",
                                   targetName: c.targetPartyName ?? null, cells: {} };
    rows.set(key, row);
    const u = c.usageType!;
    const cur = row.cells[u];
    if (c.status === "scheduled") {
      const s = { conditionId: c.id, text: amountText(c), effectiveFrom: c.effectiveFrom };
      if (cur && !cur.scheduled) { cur.scheduled = s; continue; }
      if (!cur) { row.cells[u] = { ...cellOf(c), text: "—", ratePpm: null, shares: [], distribution: null, scheduled: s }; continue; }
    }
    if (cur) {
      warnings.push(`${row.partyName}${row.role ? `（${row.role}）` : ""}の${usageLabel(u)}の条件明細が 2 本あります`
        + `（${cur.conditionNo ?? `#${cur.conditionId}`}・${c.conditionNo ?? `#${c.id}`}）。表は先の条件で出しています`);
      continue;
    }
    row.cells[u] = cellOf(c);
  }
  const list = [...rows.values()].sort((a, b) => {
    const first = (r: AllocationRow) => Math.min(...Object.values(r.cells).map((x) => x.conditionId));
    return first(a) - first(b);
  });
  const totals: AllocationTable["totals"] = {};
  for (const col of columns) {
    const cells = list.map((r) => r.cells[col.usageType]).filter(Boolean) as AllocationCell[];
    const rate = cells.reduce((n, x) => n + (x.ratePpm ?? 0), 0);
    const hasScheduled = cells.some((x) => x.scheduled);
    const after = hasScheduled
      ? cells.reduce((n, x) => {
        if (x.scheduled) {
          const s = ins.find((c) => c.id === x.scheduled!.conditionId);
          return n + (s?.pricingModel === "revenue_rate" ? (s.ratePpm ?? 0) : 0);
        }
        return n + (x.ratePpm ?? 0);
      }, 0)
      : null;
    totals[col.usageType] = { ratePpm: rate, scheduledPpm: after, others: cells.filter((x) => x.ratePpm === null && x.text !== "—").length };
    // 算定の基礎が違う料率を足しても意味が薄い（定価 × 3% と受領額 × 7% など）。
    const bases = new Set(ins.filter((c) => c.usageType === col.usageType && c.status === "active" && c.pricingModel === "revenue_rate")
      .map((c) => c.priceBasis ?? ""));
    if (bases.size > 1) {
      warnings.push(`${col.label}の条件明細で算定の基礎が違います（${[...bases].map((b) => BASIS_LABEL[b] ?? "未設定").join("・")}）。合計は料率を足しただけです`);
    }
  }
  const print = totals.pub_print, digital = totals.pub_digital;
  if (print && digital && print.ratePpm !== digital.ratePpm) {
    warnings.push(`紙と電子で合計の料率が違います（紙 ${ppmText(print.ratePpm)}・電子 ${ppmText(digital.ratePpm)}）。意図したものか確かめてください`);
  }
  // 同じ相手が役割違いで 2 行（2 本の条件）に出ている。
  const byParty = new Map<string, AllocationRow[]>();
  for (const r of list) byParty.set(r.partyName, [...(byParty.get(r.partyName) ?? []), r]);
  for (const [party, rs] of byParty) {
    const cols = columns.filter((col) => rs.filter((r) => r.cells[col.usageType]).length > 1);
    if (cols.length) warnings.push(`${party}が ${rs.length} 行に出ています（${rs.map((r) => r.role ?? "役割なし").join("・")}）。同じ相手への支払が別々の条件明細になっています`);
  }
  return { columns, rows: list, totals, warnings };
}
