import React from "react";
import { parseHash, WORK_MATRIX_TAB, WORK_RIGHTS_TAB, WORK_PUB_TAB, WORK_ROYALTY_TAB } from "./route.js";
/** 作品詳細の入口。既存の pane ID は URL・作業一覧・画面復帰との互換性のため変更しない。 */
export const WORK_PANE_LABEL = {
  overview: "概要",
  work: "作品情報",
  rights: "権利とお金の流れ",
  matrix: "地域×言語",
  conditions: "利用・契約条件",
  documents: "契約書・文書",
  royaltyMap: "許諾料の計算書",
  pubLedger: "出版の台帳",
  paydocs: "支払文書",
  ledger: "取引別の工程",
  timeline: "経過"
} as const;

export type WorkPane = keyof typeof WORK_PANE_LABEL;

/** 他の台帳から来る既存のディープリンク。別作品や別の画面は対象外。 */
export function workPaneFromHash(hash: string, workId?: number): WorkPane | null {
  const route = parseHash(hash);
  if (route?.view !== "works" || (workId !== undefined && route.id !== workId)) return null;
  switch (route.params.tab) {
    case WORK_MATRIX_TAB: return "matrix";
    case WORK_RIGHTS_TAB: return "rights";
    case WORK_PUB_TAB: return "pubLedger";
    case WORK_ROYALTY_TAB: return "royaltyMap";
    default: return null;
  }
}

const GROUPS: ReadonlyArray<{ label: string; panes: readonly WorkPane[] }> = [
  { label: "作品", panes: ["overview", "work"] },
  { label: "権利・契約", panes: ["rights", "matrix", "conditions", "documents"] },
  { label: "精算・支払", panes: ["royaltyMap", "pubLedger", "paydocs", "ledger"] },
  { label: "履歴", panes: ["timeline"] }
];

export function workPaneGroups(hasPub: boolean) {
  return GROUPS.map((group) => ({
    label: group.label,
    panes: group.panes.filter((pane) => pane !== "pubLedger" || hasPub)
  }));
}

export function WorkDetailNav({ pane, hasPub, onSelect }: {
  pane: WorkPane;
  hasPub: boolean;
  onSelect: (pane: WorkPane) => void;
}) {
  return (
    <nav className="work-detail-nav" aria-label="作品詳細の業務メニュー">
      {workPaneGroups(hasPub).map((group) => (
        <div key={group.label} className="work-nav-group" role="group" aria-label={group.label}>
          <span className="work-nav-label">{group.label}</span>
          <div className="work-nav-actions">
            {group.panes.map((item) => (
              <button key={item} type="button" aria-pressed={pane === item} onClick={() => onSelect(item)}>
                {WORK_PANE_LABEL[item]}
              </button>
            ))}
          </div>
        </div>
      ))}
    </nav>
  );
}

/** 「すべて」はツリー。「原作」「作品」は各種別を漏れなく平らに表示する。 */
export function filteredWorkRows<T extends { kind: string }>(
  rows: readonly T[], kind: "all" | "source" | "work"
): readonly T[] {
  if (kind === "all") return rows;
  return rows.filter((row) => kind === "source" ? row.kind === "source_ip" : row.kind !== "source_ip");
}
