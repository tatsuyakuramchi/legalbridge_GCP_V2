import type { DealStep, DealStepState, DealTab, WorkDeal } from "../server/works/deals.js";

/**
 * 作品台帳 › 概要の「取引」：いま動いている取引（有効・開始前の条件から導く）と、それぞれの手順。
 * 済んでいない手順は上の「この作品の作業」にも出る。押すとその文書・条件・タブへ。中身は server/works/deals.ts。
 */
export const STEP_STATE: Record<DealStepState, { label: string; cls: string }> = {
  ok: { label: "済み", cls: "ok" },
  info: { label: "参考", cls: "ghost accent" },
  todo: { label: "やる", cls: "accent" },
  wait: { label: "待ち", cls: "ghost" },
  warn: { label: "確かめる", cls: "warn" },
  alert: { label: "急ぎ", cls: "out" }
};
const KIND_CLS: Record<string, string> = {
  in_house: "in", pub_print: "in", pub_digital: "in", oem: "out", sublicense: "out", pub_sub_print: "out", pub_sub_digital: "out"
};

/** 取引の数え（見出しに出す）。やること＝済み・参考以外の手順。 */
export function dealCounts(deals: Array<Pick<WorkDeal, "state" | "steps" | "blocked">>) {
  const open = deals.reduce((n, d) => n + d.steps.filter((s) => s.state !== "ok" && s.state !== "info").length, 0);
  return {
    active: deals.filter((d) => d.state === "active").length,
    scheduled: deals.filter((d) => d.state === "scheduled").length,
    blocked: deals.filter((d) => d.blocked).length,
    open
  };
}

export function WorkDeals({ deals, error, onOpenTab, onOpenDocument, onOpenCondition }: {
  deals: WorkDeal[] | null;
  error?: string | null;
  onOpenTab: (tab: DealTab) => void;
  onOpenDocument?: (id: number) => void;
  onOpenCondition?: (id: number) => void;
}) {
  const open = (s: DealStep) => {
    if (s.open.documentId && onOpenDocument) onOpenDocument(s.open.documentId);
    else if (s.open.tab === "conditions" && s.open.conditionIds?.length && onOpenCondition) onOpenCondition(s.open.conditionIds[s.open.conditionIds.length - 1]);
    else if (s.open.tab) onOpenTab(s.open.tab);
  };
  const c = dealCounts(deals ?? []);
  return (
    <div className="panel">
      <div className="panel-hd">
        <h2>取引</h2>
        <span className="faint">
          {!deals && !error ? "読み込み中…" : !deals?.length ? "いま動いている取引はありません"
            : `有効 ${c.active} 件${c.scheduled ? `・開始前 ${c.scheduled} 件` : ""}。${c.open ? `済んでいない手順 ${c.open} 件` : "手順はすべて済み"}`}
        </span>
        {c.blocked > 0 && <span className="tag warn" style={{ marginLeft: "auto" }}>承諾待ちで始められない取引 {c.blocked} 件</span>}
      </div>
      {error && <div className="panel-bd"><div className="alert">{error}</div></div>}
      {deals && !deals.length && !error && (
        <div className="panel-bd faint">有効・開始前の条件（自社製造・他社販売・再許諾・出版）が付くと、ここに取引として並びます。</div>
      )}
      {deals && deals.length > 0 && (
        <div className="panel-bd deal-grid">
          {deals.map((d) => (
            <section key={d.key} className="deal-card" aria-label={`${d.label}${d.partner ? ` ${d.partner}` : ""}`}>
              <div className="deal-card-hd">
                <span className={`tag ${KIND_CLS[d.kind] ?? "accent"}`}>{d.label}</span>
                {d.partner && <b>{d.partner}</b>}
                <span className={`tag ${d.state === "active" ? "ok" : "ghost"}`}>{d.state === "active" ? "有効" : "開始前"}</span>
                {d.blocked && <span className="tag warn">承諾がそろうまで始めない</span>}
              </div>
              {d.period && <div className="faint" style={{ fontSize: 12 }}>期間 {d.period}</div>}
              <div className="faint" style={{ fontSize: 12 }}>
                作者 {d.authors.length ? d.authors.map((a) => `${a.partyName} ${a.rate}`).join("・") : "—"}
              </div>
              <ul className="deal-steps">
                {d.steps.map((s) => (
                  <li key={s.key}>
                    <button className="deal-step" onClick={() => open(s)}>
                      <span className={`tag ${STEP_STATE[s.state].cls}`}>{STEP_STATE[s.state].label}</span>
                      <span className="deal-step-bd">
                        <span className="faint" style={{ fontSize: 12 }}>{s.label}</span>
                        <span>{s.text}</span>
                        {s.detail && s.state !== "ok" && <span className="faint" style={{ fontSize: 12 }}>{s.detail}</span>}
                      </span>
                    </button>
                  </li>
                ))}
                {!d.steps.length && <li className="faint" style={{ padding: "6px 0" }}>確かめる手順はありません</li>}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
