import type { OrderDetail, OrderEvent, OrderSummary } from "../server/orders/service.js";

/** 表示用の予定日区分。受領日・法定支払期日は計算しない。 */
export function dueStatus(due: string | null, today: string): "missing" | "overdue" | "soon" | "later" {
  if (!due) return "missing";
  if (due < today) return "overdue";
  const days = (Date.parse(due) - Date.parse(today)) / 86_400_000;
  return days <= 7 ? "soon" : "later";
}

export type OrderReviewKey = "all" | "drafting" | "open" | "overdue" | "soon" | "missing";
export const ORDER_REVIEWS: ReadonlyArray<{ key: OrderReviewKey; label: string }> = [
  { key: "all", label: "取得した台帳" },
  { key: "drafting", label: "未発行" },
  { key: "open", label: "未定事項あり" },
  { key: "overdue", label: "確定予定日超過" },
  { key: "soon", label: "7日以内に確定予定" },
  { key: "missing", label: "確定予定日なし" }
];
export function matchesOrderReview(row: OrderSummary, key: OrderReviewKey, today: string): boolean {
  if (key === "all") return true;
  if (key === "drafting") return row.state === "drafting";
  if ((row.state !== "drafting" && row.state !== "active") || row.openCount <= 0) return false;
  if (key === "open") return true;
  return dueStatus(row.nextDue, today) === key;
}

/** 経過に登録済みの最新有効受領記録。既存の検収・支払表と同じ。サーバの並び順を維持する。 */
export function receiptsOf(events: OrderDetail["events"]): Map<number, OrderEvent> {
  const result = new Map<number, OrderEvent>();
  for (const e of events) {
    if (e.status === "active" && e.conditionId && (e.type === "final_notice" || e.type === "deemed_receipt") && !result.has(e.conditionId)) {
      result.set(e.conditionId, e);
    }
  }
  return result;
}

export type HistoryFilter = "all" | "confirm" | "receipt" | "issue" | "consult" | "void";
export const HISTORY_FILTERS: ReadonlyArray<{ key: HistoryFilter; label: string }> = [
  { key: "all", label: "すべて" }, { key: "confirm", label: "確定・延長" }, { key: "receipt", label: "提出・受領" },
  { key: "issue", label: "発行" }, { key: "consult", label: "変更・協議" }, { key: "void", label: "無効記録" }
];
export function historyEvents(events: OrderEvent[], filter: HistoryFilter): OrderEvent[] {
  switch (filter) {
    case "all": return events;
    case "confirm": return events.filter((e) => e.type === "confirm" || e.type === "extend");
    case "receipt": return events.filter((e) => e.type === "submission" || e.type === "final_notice" || e.type === "deemed_receipt");
    case "issue": return events.filter((e) => e.type === "issue");
    case "consult": return events.filter((e) => e.type === "change_request" || e.type === "consult_request");
    case "void": return events.filter((e) => e.status === "void");
  }
}
