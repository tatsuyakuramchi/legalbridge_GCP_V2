import type { GridLedger } from "../server/matters/grid.js";
import { pushHash } from "./route.js";

/**
 * 工程表の行に添える、発注台帳での進み具合（server/matters/grid.ts の GridLedger）。
 * 仕様を固めながら進める発注は 発注 → 仕様の確定 → 制作 → 校了・受領 → 支払 と進む。
 * 工程表の段（発注書・実績…）だけでは「仕様の確定」と「制作」が見えないので、台帳の札で出す。
 */

export const openOrderLedger = (orderId: number) => { pushHash(`#/orders/${orderId}`); };

const md = (d: string | null) => (d ? d.slice(5) : "");
const todayTokyo = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(new Date());

/** 台帳の番号と版（未発行・v2 など）。 */
export function ledgerNo(l: GridLedger): string {
  if (l.state === "drafting" || l.revisionNo === null) return `${l.orderNo}（未発行）`;
  return l.revisionNo > 1 ? `${l.orderNo}-v${l.revisionNo}` : l.orderNo;
}

/** 台帳での段（仕様の確定待ち／制作中／受領済み）。 */
export function ledgerStage(l: GridLedger): { label: string; tone: "warn" | "accent" | "ok" | "ghost" } {
  if (l.receivedOn) return { label: `受領 ${md(l.receivedOn)}${l.deemed ? "（みなし）" : ""}`, tone: "ok" };
  if (l.state === "drafting") return { label: "台帳で作成中", tone: "ghost" };
  if (l.open > 0) return { label: "仕様の確定待ち", tone: "warn" };
  return { label: l.submissions ? `制作中（提出 ${l.submissions}）` : "制作中", tone: "accent" };
}

/** 一行の説明（工程表の束のセルの小さい字）。 */
export function ledgerSummary(l: GridLedger, today = todayTokyo(), withNo = true): string {
  return [
    withNo ? `台帳 ${ledgerNo(l)}` : "台帳",
    l.open ? `未定 ${l.open}（予定 ${md(l.nextDue)}${l.nextDue && l.nextDue < today ? "・過ぎた" : ""}）` : "",
    l.changeRequests ? `変更の求め ${l.changeRequests}` : "",
    !l.receivedOn && l.submissions ? `提出 ${l.submissions}` : ""
  ].filter(Boolean).join("・");
}

/** 札の並び（工程表の表のセル）。番号を押すと台帳へ。 */
export function OrderLedgerTag({ ledger, today = todayTokyo() }: { ledger: GridLedger; today?: string }) {
  const stage = ledgerStage(ledger);
  const late = ledger.open > 0 && ledger.nextDue !== null && ledger.nextDue < today;
  return (
    <div className="ledger-line" style={{ flexWrap: "wrap", gap: 4 }}>
      <button type="button" className="linky code" style={{ fontSize: 11.5 }} title="発注台帳を開く"
              onClick={(e) => { e.stopPropagation(); openOrderLedger(ledger.orderId); }}>台帳 {ledgerNo(ledger)}</button>
      <span className={`tag ${stage.tone}`}>{stage.label}</span>
      {ledger.open > 0 && (
        <span className={`tag ${late ? "warn" : "ghost"}`} title="未定の事項と、いちばん近い定める予定期日">
          未定 {ledger.open}{ledger.nextDue ? `・${late ? "過ぎた " : ""}${md(ledger.nextDue)}` : ""}</span>
      )}
      {ledger.changeRequests > 0 && <span className="tag warn" title="変更の求めがあり、変更の書面をまだ出していない">変更の求め {ledger.changeRequests}</span>}
    </div>
  );
}
