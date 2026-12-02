/**
 * 紙出版（料率）の報告の形。画面（台帳の報告の入力）と計算書の計算が同じ決まりで読む。純粋関数だけを置く。
 *
 * 版元・再許諾先の報告のしかたは相手によって違う（部数と定価で来る／受け取った額だけで来る）ので、
 * 同じ条件でも報告ごとに形を選べる。形は報告に入っている数字から決まる：
 *   copies   … 基準価格と部数のある報告。（部数 − 非加算部数）× 基準価格 × 料率
 *   legacy   … 部数はあるが基準価格の無い報告（古い入れ方。報告額＝本体価格 × 部数）。非加算は報告額から割り引く
 *   receipts … 部数の無い報告（受領額だけ）。受領額 × 料率。非加算は掛けない
 *
 * 条件の算定の基礎（price_basis）は、報告を入れるときの既定の形と、条件書の式を決める。
 *   受領額基準の条件：基準価格 × 部数 が報告額と合う報告（部数建てで入れた報告）だけ copies。
 *   報告額が別に入っている報告（基準価格は控え）は、これまでどおり報告額 × 料率（receipts）。
 */
export type PrintReportForm = "copies" | "legacy" | "receipts";

export interface PrintReportNumbers {
  quantity?: number | string | null;
  unitAmount?: number | string | null;
  grossAmount?: number | string | null;
}

const n = (v: unknown) => { const x = Number(v ?? 0); return Number.isFinite(x) ? x : 0; };

export function printReportForm(priceBasis: string | null | undefined, e: PrintReportNumbers): PrintReportForm {
  const qty = n(e.quantity), unit = n(e.unitAmount), gross = n(e.grossAmount);
  if (qty > 0 && unit > 0) {
    if (priceBasis !== "receipts") return "copies";
    return !(gross > 0) || Math.round(qty * unit) === Math.round(gross) ? "copies" : "receipts";
  }
  if (qty > 0 && priceBasis !== "receipts") return "legacy";
  return "receipts";
}

/** 報告を入れるときの既定の形（条件の算定の基礎から）。受領額基準なら受領額、それ以外は部数建て。 */
export const defaultPrintEntry = (priceBasis: string | null | undefined): "per_unit" | "lump" =>
  priceBasis === "receipts" ? "lump" : "per_unit";
