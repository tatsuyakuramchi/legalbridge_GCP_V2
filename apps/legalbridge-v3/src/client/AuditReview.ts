/** 点検画面の表示は既存 API の取得範囲に限る。上限に達した一覧を全数と扱わない。 */
export const AUDIT_LIMITS = { deadlines: 200, quality: 300, works: 50, payments: 5000, events: 200 } as const;
export const countLabel = (count: number, received: number, limit: number) => received >= limit ? (count===0?"0件（取得分）":`${count}件以上`) : `${count}件`;
export const tokyoDate = (date = new Date()) => new Intl.DateTimeFormat("sv-SE", {timeZone:"Asia/Tokyo"}).format(date);
export const auditDateTime = (value: string) => {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "日時不明" : new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo", year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", second:"2-digit", hourCycle:"h23"
  }).format(d);
};
export type AuditTarget = "matter"|"agreement"|"condition"|"document"|"work"|"party"|"payment"|"order"|"task"|"intake";
const targets = new Set<string>(["matter","agreement","condition","document","work","party","payment","order","task","intake"]);
export function isAuditTarget(type: string, id: number | null): type is AuditTarget {
  return targets.has(type) && id !== null && Number.isSafeInteger(id) && id > 0;
}
export function validTargetFilter(value: string): boolean {
  return !value.trim() || (/^\d+$/.test(value.trim()) && Number.isSafeInteger(Number(value)) && Number(value)>0);
}
export function auditEventQuery(action: string, type: string, id: string): string {
  if (!validTargetFilter(id)) throw new Error("対象IDは正の整数を指定してください");
  if (id.trim() && !type.trim()) throw new Error("対象IDを指定する場合は対象種別も指定してください");
  const params = new URLSearchParams();
  if(action.trim()) params.set("action", action.trim());
  if(type.trim()) params.set("targetType", type.trim());
  if(id.trim()) params.set("targetId", String(Number(id)));
  return "/audit-events" + (params.size ? `?${params}` : "");
}
export function auditReportPath(since:string,until:string,today:string): string | null {
  const valid=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
  return valid(since)&&valid(until)&&since<=until&&until<=today ? `/monitoring/audit-report?since=${since}&until=${until}` : null;
}
export const canAuditWrite = (role: string | null | undefined, readOnly: boolean) => !readOnly && (role === "admin" || role === "legal");
export const isPaymentException = (p:{status:string; due?:{verdict:string}}) =>
  p.status !== "canceled" && (p.due?.verdict === "over_limit" || p.due?.verdict === "unset");
export interface AuditDeadline { source:string; refId:number; refNo:string|null; title:string; dueOn:string; status:string; overdue:boolean }
export interface AuditIssue { id:number;ruleCode:string;targetType:string;targetId:number;severity:string;status:string;detectedAt:string;detail:Record<string,unknown> }
export interface AuditEvent { id:number;occurredAt:string;actor:string;action:string;targetType:string;targetId:number|null;detail:Record<string,unknown> }
export interface AuditWork {workId:number;workCode:string|null;title:string;acquiredCount:number;grantedCount:number;violations: Array<{conditionId:number}>;unconfirmed?:Array<{conditionId:number}>}
export interface ConditionAuditCounts {
  duplicates:unknown[];noMode:unknown[];noBasis:unknown[];uncovered:unknown[];docOverlaps?:unknown[];editionsNoOut?:unknown[];
}
export function workAuditCounts(works:AuditWork[]) {
  return {
    outside:works.reduce((n,w)=>n+w.violations.length,0),
    unconfirmed:works.every(w=>Array.isArray(w.unconfirmed)) ? works.reduce((n,w)=>n+(w.unconfirmed?.length??0),0) : null
  };
}
