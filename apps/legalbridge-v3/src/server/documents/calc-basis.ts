/**
 * 明細の 1 行の「算定方式」と「根拠の行」。検収書と役務提供完了通知書で同じ出し方にする（2026-12-01 の決定）。
 *
 * ひな形は契約の種類で決まる（請負 → 検収書、準委任 → 役務提供完了通知書。settlement-docs.ts）。
 * 金額の算定方式はひな形とは別の軸で、行ごとに次の 4 つのどれか：
 *
 *   固定         単価 × 数量（または定額）
 *   定期払い     定額 × 回（毎月・毎期）。同じ額の回は 1 行に畳む（periodic-fold.ts）
 *   ロイヤリティ 売上に料率を掛ける（基準価格 × 個数 × 料率。式は実績のメモから）
 *   時間積算     月間包括枠までは基本委託料、超過は 単価 × 時間、未消化は控除（template-context.ts の timeSettledLines）
 *
 * ひな形ごとに別の欄（検収書は reward_label・rate_pct・formula_text、通知書は時間精算の要約だけ）で出していたので、
 * 同じ算定方式でもひな形で見え方が違った。ここ 1 か所で行の言葉を決め、両方のひな形が同じ 2 つの欄を読む。
 *
 * 画面（統一フォーム）も同じ判定を使えるよう、データだけにする（DB にもひな形にも触らない）。
 */

export type CalcKind = "fixed" | "periodic" | "royalty" | "time";

export const CALC_LABEL: Record<CalcKind, string> = {
  fixed: "固定", periodic: "定期払い", royalty: "ロイヤリティ", time: "時間積算"
};

type Row = Record<string, unknown>;

const text = (v: unknown): string => String(v ?? "").trim();
const numOf = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const yen = (n: number): string => `¥${Math.round(n).toLocaleString("ja-JP")}`;
/** 数量。小数は 4 桁まで。 */
const qty = (n: number): string => n.toLocaleString("ja-JP", { maximumFractionDigits: 4 });

/** 区間（両端を含む暦の日数と「2026/12/1〜12/20」の形）。日付が 2 つとも読めなければ null。 */
function spanOf(from: unknown, to: unknown): { days: number; label: string } | null {
  const a = text(from).slice(0, 10), b = text(to).slice(0, 10);
  const ta = Date.parse(`${a}T00:00:00Z`), tb = Date.parse(`${b}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a) || !/^\d{4}-\d{2}-\d{2}$/.test(b) || !(tb >= ta)) return null;
  const ymd = (s: string) => s.split("-").map(Number);
  const [y1, m1, d1] = ymd(a), [y2, m2, d2] = ymd(b);
  return { days: Math.round((tb - ta) / 86400000) + 1, label: `${y1}/${m1}/${d1}〜${y2 === y1 ? "" : `${y2}/`}${m2}/${d2}` };
}

/** 行の算定方式。時間精算で分けた行（sc_role）→ 料率 → 定期（計算方式か、定期の回・畳んだ行）→ 固定。 */
export function calcKindOf(line: Row): CalcKind {
  if (text(line.sc_role)) return "time";
  const method = text(line.calc_method).toUpperCase();
  // レベニューシェアの条件でも、イニシャル（固定額）の納品・役務の行は売上の数字を持たない。固定として出す。
  if (method === "ROYALTY" && numOf(line.royalty_gross) === null && numOf(line.royalty_base_price) === null
      && (numOf(line.amount_ex_tax) ?? 0) > 0) return "fixed";
  if (method === "ROYALTY") return "royalty";
  if (method === "SUBSCRIPTION" || text(line.trigger_kind) === "periodic" || line.folded === true) return "periodic";
  return "fixed";
}

/** 根拠の行。書けるだけの値が無ければ空（算定方式の名前だけが出る）。 */
export function calcBasisText(line: Row, kind: CalcKind = calcKindOf(line)): string {
  const unit = numOf(line.unit_price);
  const count = numOf(line.inspected_quantity) ?? numOf(line.quantity);
  // 数量の単位（個・点・本 など。自由な言葉）。
  const unitWord = text(line.unit) ? ` ${text(line.unit)}` : "";
  if (kind === "time") {
    const role = text(line.sc_role);
    const hours = text(line.sc_hours_text);
    const per = text(line.sc_unit_text);
    if (role === "base") return [per ? `基本委託料 ${per}` : "", hours ? `包括枠への充当 ${hours}` : ""].filter(Boolean).join("　");
    if (role === "overage") return per && hours ? `超過単価 ${per} × ${hours}` : "";
    if (role === "shortfall") return per && hours ? `控除単価 ${per.replace(/^−/, "")} × ${hours}` : "";
    return "";
  }
  if (kind === "royalty") {
    const rate = text(line.rate_pct);
    const base = numOf(line.royalty_base_price);
    const sold = numOf(line.royalty_quantity);
    const gross = numOf(line.royalty_gross);
    const less = numOf(line.royalty_deductions);
    // 算定の基礎：基準価格 × 個数（両方あるとき）、無ければ売上。控除があれば引いてから料率を掛ける。
    const basis = base !== null && sold !== null ? `基準価格 ${yen(base)} × 個数 ${qty(sold)}${unitWord}`
      : gross !== null ? `売上 ${yen(gross)}` : "";
    const formula = basis && rate
      ? (less ? `（${basis} − 控除 ${yen(less)}）× 料率 ${rate}%` : `${basis} × 料率 ${rate}%`)
      : (rate ? `料率 ${rate}%` : "");
    // 初回の算定：算定した報酬からイニシャル（固定額）を引いた残額を払う。算定額と行の額の差がイニシャル。
    const paid = numOf(line.inspected_amount_ex_tax) ?? numOf(line.amount_ex_tax);
    const share = gross !== null && rate ? Math.round(((gross - (less ?? 0)) * Number(rate)) / 100) : null;
    const offset = share !== null && paid !== null && share > paid ? `＝ ${yen(share)}、イニシャル ${yen(share - paid)} を差し引いた残額` : "";
    return [text(line.reward_label), formula, offset, text(line.formula_text)].filter(Boolean).join("　");
  }
  if (kind === "periodic") {
    const times = numOf(line.period_count);
    const each = numOf(line.period_amount_each) ?? unit;
    if (line.folded === true && times && each !== null) {
      const interval = text(line.period_interval);
      return `1回あたり ${yen(each)} × 全${times}回${interval ? `（${interval}）` : ""}`;
    }
    const amount = numOf(line.inspected_amount_ex_tax) ?? numOf(line.amount_ex_tax);
    if (amount === null) return "";
    const unitOf = text(line.period_unit);
    // 行で直した役務提供期間（term_start・term_end）が先。無ければ実績の期間。
    const span = spanOf(text(line.term_start) || line.period_from, text(line.term_end) || line.period_to);
    // 単位の呼び名を自由に付けた定期払い（週・四半期・1開催 など）。
    const label = text(line.period_unit_label);
    if (label && unitOf !== "day") return `1${label}あたり ${yen(amount)}${span ? `（${span.label}）` : ""}`;
    if (unitOf === "day" && span) {
      // 日額 × 暦の日数。割り切れない（回の額を手で直した）ときは日額を出さない。
      const daily = amount / span.days;
      return Number.isInteger(daily) ? `日額 ${yen(daily)} × ${span.days}日（${span.label}）` : `${span.days}日分 ${yen(amount)}（${span.label}）`;
    }
    if (unitOf === "range" && span) return `定額 ${yen(amount)}（${span.label} の分）`;
    if (unitOf === "half_year") return `定額 ${yen(amount)}（半期 1回分${span ? `・${span.label}` : ""}）`;
    return `定額 ${yen(amount)}（1回分）`;
  }
  // レベニューシェアの条件のイニシャル（固定額）の行。
  if (text(line.calc_method).toUpperCase() === "ROYALTY") return "イニシャル（固定額）";
  // 固定：単価と数量が両方あるときだけ式にする。定額だけの行と、数量 1 の行（式にしても金額と同じ）は名前だけ。
  if (unit !== null && unit !== 0 && count !== null && count !== 0 && count !== 1) return `単価 ${yen(unit)} × 数量 ${qty(count)}${unitWord}`;
  return "";
}

/** ひな形に渡す 3 つの欄（calc_kind・calc_label・basis_text）を行に足す。もとの欄は変えない。 */
export function withCalcBasis<T extends Row>(line: T): T & { calc_kind: CalcKind; calc_label: string; basis_text: string } {
  const kind = calcKindOf(line);
  // 根拠の行は、行で書き直してあればそれ（basis_override）。無ければ値から組む。
  const basis = text(line.basis_override) || calcBasisText(line, kind);
  // 数量の欄に単位を添える（12 点・3,500 個）。ひな形は数量の欄で sc_hours_text を先に読むので、そこへ入れる
  // （時間精算の行はもう「40 h」が入っている）。単位が無ければ数だけ。
  const count = numOf(line.inspected_quantity) ?? numOf(line.quantity);
  const shown = !text(line.sc_hours_text) && text(line.unit) && count !== null ? { sc_hours_text: `${qty(count)} ${text(line.unit)}` } : {};
  return { ...line, ...shown, calc_kind: kind, calc_label: CALC_LABEL[kind], basis_text: basis };
}
