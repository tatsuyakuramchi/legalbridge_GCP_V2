import type { CellState, RightsMatrix } from "../server/works/rights-matrix.js";
import type { OverviewRow } from "../server/works/rights-matrix-overview.js";
import type { WorkMatrixFocus } from "./route.js";

/** 表示専用。サーバが返す状態を再判定しない。 */
export const RIGHTS_STATE_LABEL: Record<CellState, string> = {
  conflict: "独占の重複", outside: "取得範囲外", exclusive: "独占許諾",
  non_exclusive: "非独占許諾", open: "取得済・未許諾", none: "許諾なし"
};
export const RIGHTS_STATE_LEGEND: Record<CellState, string> = {
  ...RIGHTS_STATE_LABEL, open: "取得済・未許諾（空き）", none: "許諾なし（取得範囲不明の場合を含む）"
};
export const RIGHTS_LEGEND_ORDER: CellState[] = ["exclusive", "non_exclusive", "open", "conflict", "outside", "none"];

export function needsRightsReview(row: Pick<OverviewRow, "counts" | "acquiredKnown">): boolean {
  return !row.acquiredKnown || row.counts.conflict > 0 || row.counts.outside > 0;
}

/** 横断表は他作品の国・言語も軸に含む。同じキーが個別表に存在する場合にだけ選択する。
 * 「その他」は各表で含む範囲が異なるため、横断表の「その他」を個別表の「その他」と同一視しない。
 */
export function resolveMatrixFocus(data: Pick<RightsMatrix, "regions" | "languages" | "cells">, focus: WorkMatrixFocus) {
  const regionAxis = data.regions.find((r) => r.key === focus.region && !r.other);
  const languageAxis = data.languages.find((l) => l.key === focus.language && !l.other);
  const region = regionAxis?.key ?? null;
  const language = languageAxis?.key ?? null;
  return {
    region,
    language,
    cell: region && language ? data.cells.find((c) => c.region === region && c.language === language) ?? null : null,
    unmatched: Boolean((focus.region && !region) || (focus.language && !language))
  };
}
