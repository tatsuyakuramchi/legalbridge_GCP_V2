import type { AgreementRow } from "../server/agreements/service.js";
import type { ConditionSummary } from "../server/core/model.js";

export type AgreementReview = "all" | "unexecuted" | "endPassed" | "endSoon" | "noEnd";
export const AGREEMENT_REVIEW: Array<{ key: AgreementReview; label: string }> = [
  { key: "all", label: "すべて" }, { key: "unexecuted", label: "下書き・交渉中" },
  { key: "endPassed", label: "記録終了日経過" }, { key: "endSoon", label: "終了日30日以内" },
  { key: "noEnd", label: "終了日記録なし" }
];
export const todayTokyo = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
/** 現行の契約状態・更新履歴の currentEnd を点検するだけ。通知期限や法的効力を判定しない。 */
export function agreementMatches(a: Pick<AgreementRow, "status" | "kind" | "currentEnd">, review: AgreementReview, today: string): boolean {
  if (review === "all") return true;
  if (review === "unexecuted") return a.status === "draft" || a.status === "negotiating";
  if (a.status !== "executed" || a.kind === "termination" || a.kind === "document") return false;
  if (review === "noEnd") return !a.currentEnd;
  if (!a.currentEnd) return false;
  if (review === "endPassed") return a.currentEnd < today;
  const end = new Date(Date.parse(today + "T00:00:00Z") + 30 * 86400000).toISOString().slice(0, 10);
  return a.currentEnd >= today && a.currentEnd <= end;
}

/** 作品は条件の参照からのみ導く。タイトルや親契約から推定しない。 */
export function groupPartyWorks(rows: ConditionSummary[]) {
  const map = new Map<number, { work: NonNullable<ConditionSummary["work"]>; conditions: ConditionSummary[] }>();
  const unassigned: ConditionSummary[] = [];
  for (const c of rows) {
    if (!c.work) { unassigned.push(c); continue; }
    const group = map.get(c.work.id) ?? { work: c.work, conditions: [] };
    group.conditions.push(c);
    map.set(c.work.id, group);
  }
  return { works: [...map.values()].sort((a,b) => a.work.title.localeCompare(b.work.title,"ja") || a.work.id-b.work.id), unassigned };
}
