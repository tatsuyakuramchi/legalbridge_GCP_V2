import { useCallback, useEffect, useState } from "react";
import { useDocPopupClosed } from "./DocPopup.js";
import { isGameUsage, openWorkRoyalty } from "./route.js";
import { ReceiptsForPayment } from "./RoyaltyReceipts.js";
import { api, ApiError, money } from "./api.js";
import { useReadOnly } from "./read-only.js";
import { PaidOnDialog } from "./PaidOnDialog.js";
import { SearchSelect, searchParties } from "./SearchSelect.js";
import { ClosingRun } from "./ClosingRun.js";
import { EventEntryForm, type ReportImport } from "./EventEntryForm.js";
import { PeriodicWorkspace } from "./PeriodicWorkspace.js";
import { FeeAmendmentDialog } from "./FeeAmendmentDialog.js";
import type { DealAction, DealRow, DealsList, DealsView } from "../server/deals/service.js";

/**
 * 取引管理。条件明細 × 回 を 1 本の表にして、予定 → 実績 → 決済文書 → 支払 を進める。
 *
 *   - 「決まり」は条件の決済の型（一回きり／回数固定／期間で決まる／回数無制限）。
 *     残りが無い条件は行が出ず、期限切れは「条件を改訂する」だけ。
 *   - 「進み具合」は 4 段。業務委託もライセンスも同じ。
 *   - 「次にすること」は段に応じて 1 つ。決済文書を作る段だけ作業テーブルへ移り、決定すると戻る。
 *   - 選んだ回を「まとめて進める」は、支払文書処理の締め（実績=予定どおり → 決済文書 → 支払）をそのまま使う。
 */

const VIEW_LABEL: Record<DealsView, string> = { due: "到来した未済の回", late: "遅れ・期限切れ", pay: "支払を立てた回", all: "すべての回" };
const STAGES = ["予定", "実績", "決済文書", "支払"] as const;
/** ボードゲームの作者への許諾料の行（取得 IN・許諾・自社販売／他社販売／再許諾）。作品のページで計算書を作る。 */
export const gameRoyalty = (r: Pick<DealRow, "direction" | "kind" | "usageType" | "work">): boolean =>
  r.direction === "in" && r.kind === "license" && isGameUsage(r.usageType) && r.work !== null;
const stageIndex = (r: DealRow) => r.step === "event" ? 1 : r.step === "document" ? 2 : r.step === "payment" ? 3 : 4;
const MODE_TONE: Record<string, string> = { once: "var(--sunken)", fixed_count: "var(--accent-soft)", term_bound: "var(--in-soft)", open: "var(--warn-soft)" };

export interface DealHandoff {
  conditionId: number; conditionNo: string | null; conditionName: string;
  scheduleId: number | null; eventId: number | null; roundLabel: string; templateKey: string;
}

/**
 * 決済文書をまとめて作る単位。検収書（請負）と役務提供完了通知書（準委任）は別の文書で、宛先は相手先ごとなので、
 * 選んだ実績を 相手先 × ひな形 で分ける。1 つのまとまりが 1 通（条件をまたいで明細が並ぶ）。
 */
export interface ComposeGroup {
  key: string; partyName: string; templateKey: string; documentLabel: string;
  conditionIds: number[]; eventIds: number[]; rows: number;
}
export function composeGroups(rows: Array<Pick<DealRow, "eventId" | "conditionId" | "templateKey" | "documentLabel" | "party">>,
                              picked: Set<number>): ComposeGroup[] {
  const groups = new Map<string, ComposeGroup>();
  for (const r of rows) {
    if (r.eventId === null || !picked.has(r.eventId)) continue;
    const key = `${r.party?.id ?? 0}|${r.templateKey}`;
    if (!groups.has(key)) {
      groups.set(key, { key, partyName: r.party?.name ?? "相手先なし", templateKey: r.templateKey,
                        documentLabel: r.documentLabel, conditionIds: [], eventIds: [], rows: 0 });
    }
    const g = groups.get(key)!;
    if (!g.conditionIds.includes(r.conditionId)) g.conditionIds.push(r.conditionId);
    g.eventIds.push(r.eventId);
    g.rows += 1;
  }
  return [...groups.values()];
}

export function DealsWorkspace(
  { scope, onOpenCondition, onOpenDocument, onIssueDocument, onComposeDocument, onOpenMatter, rowTag }: {
    /** 行の条件名の横に添える印（発注台帳の検収・支払タブで、どの台帳の行かを出す）。 */
    rowTag?: (conditionId: number) => string | null;
    /** 案件・相手先・作品に絞って埋め込むとき。 */
    scope?: { partyId?: number; matterId?: number; workId?: number; conditionId?: number; orderId?: number;
      /** 一緒に並べるほかの発注台帳（発注台帳の検収・支払タブで、同じ相手先の台帳をまとめるとき）。 */
      orderIds?: number[] };
    onOpenCondition: (id: number) => void;
    onOpenDocument: (id: number) => void;
    /** 決済文書を作る：作業テーブルへ（この回を渡す）。 */
    onIssueDocument: (h: DealHandoff) => void;
    /** 選んだ実績（複数の条件）で決済文書を 1 通作る：作業テーブルへ。 */
    onComposeDocument?: (conditionIds: number[], eventIds: number[], templateKey: string) => void;
    onOpenMatter?: (id: number) => void;
  }
) {
  const readOnly = useReadOnly();
  /** 変更合意書のフォームを開いている条件。 */
  const [amendFor, setAmendFor] = useState<{ conditionId: number; eventId: number | null } | null>(null);
  /** 取引管理の画面の切り替え：回の一覧（これまで）／定期払い（月次）。埋め込み（scope あり）では回の一覧だけ。 */
  const [screen, setScreen] = useState<"rounds" | "periodic">(() => {
    try { return !scope && localStorage.getItem("deals.screen") === "periodic" ? "periodic" : "rounds"; } catch { return "rounds"; }
  });
  const switchScreen = (v: "rounds" | "periodic") => { setScreen(v); try { localStorage.setItem("deals.screen", v); } catch { /* 無視 */ } };
  // 条件 1 本を見るときは全部の回（進み具合の履歴として読む）。
  const [view, setView] = useState<DealsView>(scope?.conditionId || scope?.orderId ? "all" : "due");
  const [partyId, setPartyId] = useState<number | null>(scope?.partyId ?? null);
  const [partyLabel, setPartyLabel] = useState<string | null>(null);
  const [kind, setKind] = useState<"" | "service" | "license">("");
  const [q, setQ] = useState("");
  const [data, setData] = useState<DealsList | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 入金を確認した（入金済みの）許諾先の入金。作者への報告のパネルを出す。 */
  const [receiptPayment, setReceiptPayment] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  /** 支払済み（入金済み）にする回。実際の支払日・入金日を聞く。 */
  const [paying, setPaying] = useState<DealRow | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [running, setRunning] = useState(false);
  const [recording, setRecording] = useState<DealRow | null>(null);
  /** 決済文書をまとめて作るために選んだ実績（event id）。 */
  const [picked, setPicked] = useState<Set<number>>(new Set());

  const load = useCallback(async () => {
    const p = new URLSearchParams({ view });
    if (partyId) p.set("partyId", String(partyId));
    if (scope?.matterId) p.set("matterId", String(scope.matterId));
    if (scope?.workId) p.set("workId", String(scope.workId));
    if (scope?.conditionId) p.set("conditionId", String(scope.conditionId));
    if (scope?.orderId) p.set("orderId", String(scope.orderId));
    if (scope?.orderIds?.length) p.set("orderIds", scope.orderIds.join(","));
    if (kind) p.set("kind", kind);
    if (q.trim()) p.set("q", q.trim());
    try { setData(await api.get<DealsList>(`/deals?${p}`)); setError(null); }
    catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
  }, [view, partyId, scope?.matterId, scope?.workId, scope?.conditionId, scope?.orderId, scope?.orderIds?.join(","), kind, q]);
  // 文書のポップアップを閉じたら読み直す。
  useDocPopupClosed(() => void load());
  useEffect(() => { void load(); }, [load]);

  const rowKey = (r: DealRow) => r.scheduleId ? `s${r.scheduleId}` : r.eventId ? `e${r.eventId}` : `c${r.conditionId}`;

  /** 月次業務報告書（Excel）から集計した結果（どの回のものか）。実績を立てる前に確かめる。 */
  const [reported, setReported] = useState<{ row: DealRow; got: ReportImport; fileName: string; expensesDone?: string } | null>(null);
  async function readReport(r: DealRow, file: File) {
    if (readOnly || !r.scheduleId) return;
    setBusy(rowKey(r)); setError(null); setNotice(null);
    try {
      const got = await api.postRaw<ReportImport>(`/conditions/${r.conditionId}/report-import?scheduleId=${r.scheduleId}`, file,
        file.type || "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      setReported({ row: r, got, fileName: file.name });
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(null); }
  }
  /** 集計した内容で実績を立てる（額は条件明細で計算したもの。実績時間・報告書の受領日・業務区分ごとの集計を残す）。 */
  async function recordReported() {
    if (!reported) return;
    const { row: r, got } = reported;
    setBusy(rowKey(r)); setError(null);
    try {
      const amount = got.settlement?.amount ?? r.plannedAmount;
      await api.post(`/conditions/${r.conditionId}/schedules/${r.scheduleId}/record`, {
        occurredOn: r.closingOn ?? data?.today ?? null, amount, note: got.matterLines || null,
        ...(got.report.actualHours !== null ? { hours: got.report.actualHours, eventType: "service_period" } : {}),
        ...(got.report.submittedOn ? { reportReceivedOn: got.report.submittedOn } : {}),
        ...(amount !== r.plannedAmount ? { varianceNote: `月次業務報告書（${got.report.targetMonth ?? ""}）の実績時間 ${got.report.actualHours ?? "—"} h による精算` } : {})
      });
      setNotice(`${r.conditionName} ${r.roundLabel}：報告書の集計で実績を立てました`);
      setReported(null);
      await load();
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(null); }
  }
  /** 経費明細を、実費の条件と実績として登録する。 */
  async function recordReportedExpenses() {
    if (!reported?.got.report.expenses.length) return;
    const { row: r, got } = reported;
    setBusy(rowKey(r)); setError(null);
    try {
      let n = 0;
      for (const e of got.report.expenses) {
        await api.post(`/conditions/${r.conditionId}/extras`, {
          kind: "expense", name: [e.category, e.description].filter(Boolean).join(" "), amount: e.amount,
          occurredOn: e.date ?? r.closingOn ?? data?.today ?? null,
          note: got.report.targetMonth ? `${got.report.targetMonth} 月次業務報告書より` : null });
        n += 1;
      }
      setReported((x) => (x ? { ...x, expensesDone: `実費 ${n} 件を登録しました` } : x));
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(null); }
  }

  async function act(r: DealRow, action: DealAction) {
    if (readOnly) return;
    setBusy(rowKey(r)); setError(null); setNotice(null);
    try {
      if (action === "record_planned" && r.scheduleId) {
        await api.post(`/conditions/${r.conditionId}/schedules/${r.scheduleId}/record`,
          { occurredOn: r.closingOn ?? data?.today ?? null, amount: r.plannedAmount });
        setNotice(`${r.conditionName} ${r.roundLabel}：予定どおりに実績を立てました`);
      } else if ((action === "record" || action === "issue") && gameRoyalty(r)) {
        // ボードゲームの許諾料は、実績の入力も計算書も作品のページの「許諾料の計算書」で（入口は 1 つ）。
        openWorkRoyalty(r.work!.id); setBusy(null); return;
      } else if (action === "record") {
        setRecording(r); setBusy(null); return;
      } else if (action === "issue") {
        onIssueDocument({ conditionId: r.conditionId, conditionNo: r.conditionNo, conditionName: r.conditionName,
                          scheduleId: r.scheduleId, eventId: r.eventId, roundLabel: r.roundLabel, templateKey: r.templateKey });
        setBusy(null); return;
      } else if (action === "pay" && r.documentId) {
        const made = await api.post<{ paymentNo?: string | null; id?: number }>(`/documents/${r.documentId}/payment`, {});
        setNotice(`${r.conditionName}：支払 ${made.paymentNo ?? ""} を立てました`);
      } else if (action === "paid" && r.paymentId) {
        // 押した日（今日）ではなく、実際の支払日・入金日を聞いてから記録する（PaidOnDialog → confirmPaid）。
        setPaying(r); setBusy(null); return;
      } else if (action === "revise") {
        onOpenCondition(r.conditionId); setBusy(null); return;
      } else if (action === "schedule") {
        const made = await api.post<{ lines: number }>("/deals/schedule", { conditionId: r.conditionId });
        setNotice(`${r.conditionName}：周期と契約期間から ${made.lines} 回を並べました`);
      }
      await load();
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(null); }
  }

  async function skip(r: DealRow) {
    if (!r.scheduleId) return;
    const reason = prompt(`${r.conditionName} ${r.roundLabel} は今回無し（報告なし・発生なし）として記録します。理由があれば書いてください。`);
    if (reason === null) return;
    setBusy(rowKey(r)); setError(null);
    try {
      await api.post("/royalty-ledger/skips", { conditionId: r.conditionId, scheduleId: r.scheduleId, reason: reason.trim() || null });
      setNotice(`${r.conditionName} ${r.roundLabel}：今回は無しにしました`);
      await load();
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(null); }
  }

  const rows = data?.rows ?? [];
  const selectable = rows.filter((r) => r.scheduleId !== null && r.rowKind === "round" && r.step !== "done" && r.action !== "wait" && !r.skipped);
  const allOn = selectable.length > 0 && selectable.every((r) => selected.has(r.scheduleId!));
  const s = data?.summary;
  // 選べるのは決済文書を作る段の行（実績があって、まだ決済文書が無い）だけ。表を読み直したら消えた行は外す。
  const issuable = rows.filter((r) => r.action === "issue" && r.eventId !== null);
  const groups = composeGroups(issuable, picked);

  return (
    <section className="stack">
      {!scope && (
        <div className="row" style={{ gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
          <h1 style={{ margin: 0 }}>取引管理</h1>
          <span className="faint">条件明細の決まり（決済の型）に沿って、予定 → 実績 → 決済文書 → 支払 を進める</span>
          <span style={{ flex: 1 }} />
          <div className="row" style={{ gap: 4 }}>
            <button className={`btn btn-sm${screen === "rounds" ? " primary" : ""}`} onClick={() => switchScreen("rounds")}>回の一覧</button>
            <button className={`btn btn-sm${screen === "periodic" ? " primary" : ""}`} onClick={() => switchScreen("periodic")}>定期払い（月次）</button>
          </div>
        </div>
      )}
      {!scope && screen === "periodic" && <PeriodicWorkspace onOpenDocument={onOpenDocument} onOpenCondition={onOpenCondition} />}
      {(scope || screen === "rounds") && <>

      {s && (
        <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
          {([
            ["due", "到来して未済", `${s.due.count} 回`, `合計 ${money(s.due.amount, "JPY")}（見込を含む）`],
            ["late", "遅れ・期限切れ", `${s.late.count} 件`, "締め日を過ぎた回・猶予切れ"],
            ["pay", "支払を立てた", `${s.pay.count} 回`, `合計 ${money(s.pay.amount, "JPY")}`],
            ["all", "受取（OUT 許諾）", `${s.receive.count} 回`, "入金待ち・入金確認"]
          ] as Array<[DealsView, string, string, string]>).map(([v, label, value, sub]) => (
            <button key={v} type="button" className="panel" aria-pressed={view === v}
                    style={{ flex: "1 1 180px", textAlign: "left", padding: "10px 14px", cursor: "pointer",
                             borderColor: view === v ? "var(--accent)" : undefined }}
                    onClick={() => { setView(v); setSelected(new Set()); }}>
              <div className="faint">{label}</div>
              <div className="num" style={{ fontSize: 20, fontWeight: 700, textAlign: "left" }}>{value}</div>
              <div className="faint">{sub}</div>
            </button>
          ))}
        </div>
      )}

      <div className="panel">
        <div className="panel-bd row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <span className="faint">見るもの</span>
          <span className="chips">
            {(Object.keys(VIEW_LABEL) as DealsView[]).map((v) => (
              <button key={v} type="button" className="chip" aria-pressed={view === v} onClick={() => { setView(v); setSelected(new Set()); }}>{VIEW_LABEL[v]}</button>
            ))}
          </span>
          {!scope?.partyId && (
            <div style={{ minWidth: 220 }}>
              <SearchSelect value={partyId ? String(partyId) : ""} valueLabel={partyLabel} search={searchParties} placeholder="相手先で絞る"
                            onChange={(v, o) => { setPartyId(v ? Number(v) : null); setPartyLabel(o?.label ?? null); }} />
            </div>
          )}
          <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            <option value="">種類：すべて</option><option value="service">業務委託</option><option value="license">ライセンス</option>
          </select>
          <input type="search" value={q} placeholder="条件名・相手先・番号・作品で探す" style={{ marginLeft: "auto", minWidth: 220 }}
                 onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>

      {error && <div className="alert">{error}</div>}
      {notice && <div className="note ok">{notice}</div>}
      {paying && paying.paymentId && (
        <PaidOnDialog label={`${paying.conditionName} ${paying.roundLabel ?? ""}`.trim()} dueOn={paying.due.on}
          incoming={paying.direction === "out"}
          onConfirm={async (paidOn) => {
            try {
              await api.post(`/payments/${paying.paymentId}/paid`, { paidOn });
            } catch (e) { throw new Error(e instanceof ApiError ? e.message : String(e)); }
            const r = paying;
            setPaying(null);
            setNotice(`${r.conditionName}：${r.direction === "out" ? `${paidOn} の入金を記録しました` : `${paidOn} の支払済みにしました`}`);
            // 許諾先からの入金なら、その場で作者への報告を起こせるようにする（docs/royalty-ledger.md §10）。
            if (r.direction === "out") setReceiptPayment(r.paymentId);
            await load();
          }}
          onClose={() => setPaying(null)} />
      )}
      {receiptPayment && (
        <div className="panel"><div className="panel-bd">
          <ReceiptsForPayment key={receiptPayment} paymentId={receiptPayment} onOpenCondition={onOpenCondition}
                              onOpenDocument={onOpenDocument} onClose={() => setReceiptPayment(null)} />
        </div></div>
      )}

      {amendFor !== null && <FeeAmendmentDialog conditionIds={[amendFor.conditionId]} eventIds={[amendFor.eventId]} onOpenDocument={onOpenDocument} onClose={() => setAmendFor(null)} />}
      {running && (
        <ClosingRun scheduleIds={[...selected]} onOpenDocument={onOpenDocument}
                    onRan={() => void load()} onDone={() => { setRunning(false); setSelected(new Set()); }}
                    onCancel={() => setRunning(false)} />
      )}
      {reported && (() => {
        const { row: r, got } = reported; const rep = got.report; const st = got.settlement;
        const yen = (n: number | null | undefined) => (n === null || n === undefined ? "—" : `¥${Math.round(n).toLocaleString("ja-JP")}`);
        const expenseSum = rep.expenses.reduce((a, e) => a + e.amount, 0);
        return (
          <div className="panel">
            <div className="panel-hd"><h2>報告書から集計：{r.conditionName}　{r.roundLabel}</h2>
              <span className="faint">{reported.fileName}（まだ何も保存していません）</span>
              <span style={{ flex: 1 }} />
              <button className="btn btn-sm" onClick={() => setReported(null)}>閉じる</button></div>
            <div className="panel-bd stack" style={{ gap: 10 }}>
              {got.warnings.length > 0 && <div className="alert">{got.warnings.map((w) => <div key={w}>{w}</div>)}</div>}
              <div className="row" style={{ gap: 24, flexWrap: "wrap", alignItems: "start" }}>
                <table style={{ width: "auto" }}><tbody>
                  <tr><td className="faint">対象月</td><td>{rep.targetMonth ?? "—"}</td></tr>
                  <tr><td className="faint">提出日</td><td>{rep.submittedOn ?? "—"}</td></tr>
                  <tr><td className="faint">実績時間</td><td><b>{rep.actualHours ?? "—"} h</b>{rep.baseHours != null ? `（基本枠 ${rep.baseHours} h）` : ""}</td></tr>
                  <tr><td className="faint">超過時間</td><td>{rep.overtimeHours ?? 0} h</td></tr>
                  <tr><td className="faint">Excel の請求総額</td><td>{yen(rep.billTotal)}{rep.baseFee != null ? `（基本報酬 ${yen(rep.baseFee)}・追加報酬 ${yen(rep.extraFee ?? 0)}・経費 ${yen(rep.expenseTotal ?? expenseSum)}）` : ""}</td></tr>
                </tbody></table>
                {(rep.byCategory ?? []).length > 0 && (
                  <table style={{ width: "auto" }}>
                    <thead><tr><th>業務区分</th><th className="num">稼働時間</th><th className="num">件数</th></tr></thead>
                    <tbody>
                      {(rep.byCategory ?? []).map((c) => <tr key={c.category}><td>{c.category}</td><td className="num">{c.hours} h</td><td className="num">{c.count}</td></tr>)}
                      <tr><td><b>合計</b></td><td className="num"><b>{(rep.byCategory ?? []).reduce((a, c) => a + c.hours, 0)} h</b></td>
                        <td className="num">{(rep.byCategory ?? []).reduce((a, c) => a + c.count, 0)}</td></tr>
                    </tbody>
                  </table>
                )}
                {rep.expenses.length > 0 && (
                  <table style={{ width: "auto" }}>
                    <thead><tr><th>経費</th><th>日付</th><th className="num">金額</th></tr></thead>
                    <tbody>
                      {rep.expenses.map((e, i) => <tr key={i}><td>{[e.category, e.description].filter(Boolean).join(" ")}</td><td>{e.date ?? ""}</td><td className="num">{yen(e.amount)}</td></tr>)}
                      <tr><td><b>合計</b></td><td /><td className="num"><b>{yen(expenseSum)}</b></td></tr>
                    </tbody>
                  </table>
                )}
              </div>
              <div className="row" style={{ gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <span>この回に立てる実績：<b>{yen(st?.amount ?? r.plannedAmount)}</b>
                  <span className="faint">　{st?.timeSettlement
                    ? `基本 ${yen(st.planned)}${st.overageAmount ? ` ＋ 超過 ${st.overageHours} h ${yen(st.overageAmount)}` : ""}${st.shortfallAmount ? ` − 控除 ${st.shortfallHours} h ${yen(st.shortfallAmount)}` : ""}（条件明細で計算）`
                    : "予定の額（時間精算の条件ではないので、実績時間は記録だけ）"}</span></span>
                <span style={{ flex: 1 }} />
                {rep.expenses.length > 0 && (reported.expensesDone
                  ? <span className="faint">{reported.expensesDone}</span>
                  : <button className="btn btn-sm" disabled={readOnly || busy !== null} onClick={() => void recordReportedExpenses()}>経費 {rep.expenses.length} 件（{yen(expenseSum)}）を実費に登録</button>)}
                <button className="btn primary" disabled={readOnly || busy !== null} onClick={() => void recordReported()}>この内容で実績を立てる</button>
              </div>
              <span className="faint">実績には、実績時間・報告書の受領日（提出日）・業務区分ごとの集計（メモ）を残します。役務提供完了通知書の「業務内容」にそのまま出ます。</span>
            </div>
          </div>
        );
      })()}
      {recording && (
        <EventEntryForm key={`${recording.conditionId}-${recording.scheduleId ?? 0}`}
                        conditionId={recording.conditionId} scheduleId={recording.scheduleId} matterId={recording.matter?.id ?? null}
                        title={`${recording.conditionName}　${recording.roundLabel}`}
                        onDone={() => { const r = recording; setRecording(null); setNotice(`${r.conditionName} ${r.roundLabel}：実績を入れました`); void load(); }}
                        onCancel={() => setRecording(null)} />
      )}

      {onComposeDocument && groups.length > 0 && (
        <div className="panel">
          <div className="panel-bd row" style={{ flexWrap: "wrap", gap: 8 }}>
            <b>選んだ実績で決済文書を作る</b>
            <span className="faint">相手先 × 文書の種類ごとに 1 通（条件をまたいで明細が並びます）。作業テーブルで確かめて決定します</span>
            <span style={{ flex: 1 }} />
            {groups.map((g) => (
              <button key={g.key} className="btn btn-sm primary" disabled={readOnly}
                onClick={() => { onComposeDocument(g.conditionIds, g.eventIds, g.templateKey); setPicked(new Set()); }}>
                {g.documentLabel}を作る（{g.partyName}・{g.conditionIds.length} 条件・{g.rows} 件）
              </button>
            ))}
            <button className="btn btn-sm" onClick={() => setPicked(new Set())}>選び直す</button>
          </div>
        </div>
      )}

      <div className="panel">
        <div className="panel-hd" style={{ flexWrap: "wrap" }}>
          <label className="row" style={{ gap: 6 }}>
            <input type="checkbox" checked={allOn} disabled={!selectable.length}
                   onChange={() => setSelected(allOn ? new Set() : new Set(selectable.map((r) => r.scheduleId!)))} />
            <span>到来した未済の回をすべて選ぶ</span>
          </label>
          <span className="faint">{selected.size ? `${selected.size} 回を選んでいる` : "選んでいない"}</span>
          <button className="btn btn-sm primary" disabled={readOnly || !selected.size || running} onClick={() => setRunning(true)}>
            選んだ回をまとめて進める（実績 → 決済文書 → 支払を立てる）
          </button>
          <span className="faint">まとめて進めるは予定どおりの額で実績を立てます。納品・売上の入力が要る回は、行ごとに「実績を入れる」から</span>
        </div>
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th style={{ width: 28 }}></th>
                <th>条件明細（相手先）</th>
                <th>決まり</th>
                <th>回</th>
                <th className="num">予定／実績</th>
                <th>進み具合</th>
                <th>次にすること</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr><td colSpan={7} className="faint" style={{ padding: 16 }}>{data ? "この見方に当たる回はありません。" : "読み込み中…"}</td></tr>
              )}
              {rows.map((r) => {
                const key = rowKey(r);
                const sel = r.scheduleId !== null && selected.has(r.scheduleId);
                const canSel = selectable.includes(r);
                const idx = stageIndex(r);
                const paid = r.paymentStatus === "paid";
                return (
                  <tr key={key} className={r.rowKind === "expired" ? "overdue" : ""}
                      style={sel ? { background: "var(--accent-soft)" } : r.skipped ? { opacity: 0.6 } : undefined}>
                    <td>{canSel && <input type="checkbox" checked={sel} aria-label={`${r.conditionName} を選ぶ`}
                                          onChange={() => setSelected((x) => { const n = new Set(x); if (sel) n.delete(r.scheduleId!); else n.add(r.scheduleId!); return n; })} />}</td>
                    <td>
                      <div><button className="linky" style={{ fontWeight: 700 }} onClick={() => onOpenCondition(r.conditionId)}>{r.conditionName}</button>
                        {rowTag?.(r.conditionId) && <span className="tag code" style={{ marginLeft: 6 }}>{rowTag(r.conditionId)}</span>}</div>
                      <div className="faint">
                        {r.party?.name ?? "—"} ・ <span className={`tag ${r.direction === "in" ? "in" : "out"}`}>{r.direction === "in" ? "IN 払う（取得）" : "OUT 受け取る（許諾）"}</span>
                        ・ {r.kind === "service" || r.kind === "expense" || r.kind === "fee" || r.kind === "late_interest" ? "業務委託" : "ライセンス"}
                        {r.work && <> ・ {r.work.title}</>}
                        {r.matter && onOpenMatter && <> ・ <button className="linky" onClick={() => onOpenMatter(r.matter!.id)}>{r.matter.title}</button></>}
                      </div>
                    </td>
                    <td>
                      <span className="tag" style={{ background: MODE_TONE[r.rule.mode ?? ""] ?? "var(--sunken)", borderColor: "transparent", fontWeight: 700 }}>
                        {r.rule.label.replace(/（.*）/, "")}
                      </span>
                      <div className="faint">
                        {r.rule.mode === "term_bound" && r.termStart && <>{r.termStart}〜{r.termEnd ?? ""}</>}
                        {r.rule.mode === "open" && r.rule.graceUntil && <>猶予 {r.rule.graceUntil} まで</>}
                        {r.rule.mode === "fixed_count" && <>{r.rule.count} 回</>}
                        {r.rule.remaining !== null && <>　残 {r.rule.remaining}</>}
                      </div>
                    </td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      <div className="code">{r.roundLabel}</div>
                      <div className="faint" style={{ color: r.rowKind === "expired" || r.lateDays > 0 ? "var(--out)" : r.action === "wait" ? "var(--faint)" : "var(--warn)" }}>
                        {r.rowKind === "expired" ? "期限切れ" : r.rowKind === "next" ? "いつでも" : r.closingOn
                          ? `${r.closingOn} ${r.action === "wait" ? "まだ" : r.lateDays > 0 ? `${r.lateDays} 日遅れ` : "到来"}` : "—"}
                        {r.skipped && "（今回は無し）"}
                      </div>
                    </td>
                    <td className="num">
                      {r.plannedAmount !== null ? money(r.plannedAmount, r.currency) : r.pricingModel === "revenue_rate" ? "報告待ち" : "—"}
                      {r.eventAmount !== null && r.eventAmount !== r.plannedAmount && <div className="faint">実績 {money(r.eventAmount, r.currency)}</div>}
                    </td>
                    <td>
                      <div className="row" style={{ gap: 4 }}>
                        {STAGES.map((name, i) => {
                          const done = i < idx || (i === 3 && paid);
                          const now = i === idx && !(i === 3 && paid);
                          return (
                            <span key={name} className="tag" title={name}
                                  style={done ? { background: "var(--ok-soft)", color: "var(--ok)", borderColor: "transparent", fontWeight: 700 }
                                    : now ? { background: "var(--accent-soft)", color: "var(--accent)", borderColor: "var(--accent)", fontWeight: 700 }
                                    : { color: "var(--faint)" }}>
                              {i === 2 ? r.documentLabel : name}
                            </span>
                          );
                        })}
                      </div>
                      <div className="faint">
                        {r.eventOn && <>実績 {r.eventOn}</>}
                        {r.documentNo && <>　<button className="linky code" onClick={() => onOpenDocument(r.documentId!)}>{r.documentNo}</button>{r.documentSentAt ? "（送付済）" : "（未送付）"}</>}
                        {r.paymentNo && <>　支払 {r.paymentNo}{paid ? `（${r.direction === "out" ? "入金" : "支払"}済 ${r.paidOn ?? ""}）` : r.due.on ? `（期日 ${r.due.on}）` : ""}</>}
                        {paid && r.direction === "out" && r.paymentId && (
                          <>　<button className="linky" onClick={() => setReceiptPayment(r.paymentId)}>作者への支払を見る</button></>
                        )}
                      </div>
                    </td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      <ActionButton row={r} busy={busy === key} readOnly={readOnly} onAct={(a) => void act(r, a)} />
                      {/* 業務委託の回：月次業務報告書（Excel）から実績時間・業務区分・経費を集計して実績を立てる。 */}
                      {r.direction === "in" && r.kind === "service" && r.scheduleId && !r.skipped && !readOnly
                        && (r.action === "record_planned" || r.action === "record") && (
                        <label className="btn btn-sm" style={{ marginLeft: 6, cursor: "pointer" }} title="月次業務報告書兼フィー精算書（Excel）を読んで、実績時間・業務区分ごとの時間・経費を集計します。保存は確かめてから">
                          報告書（Excel）から集計
                          <input type="file" accept=".xlsx,.xlsm" style={{ display: "none" }}
                                 onChange={(e) => { const file = e.target.files?.[0]; if (file) void readReport(r, file); e.target.value = ""; }} />
                        </label>
                      )}
                      {onComposeDocument && r.action === "issue" && r.eventId !== null && !readOnly && (
                        <label className="row faint" style={{ gap: 4, fontSize: 12, marginTop: 4 }}
                               title="同じ相手先の実績をまとめて 1 通の検収書・役務提供完了通知書にする">
                          <input type="checkbox" checked={picked.has(r.eventId)}
                                 onChange={() => setPicked((x) => { const n = new Set(x); if (n.has(r.eventId!)) n.delete(r.eventId!); else n.add(r.eventId!); return n; })} />
                          まとめて作る
                        </label>
                      )}
                      {/* 検収・支払が済んだ回：報酬を後から増減する変更合意書（増額→兼支払通知書／減額→兼請求書）。
                          定額・単価×数量（「仕様が決まっている」台帳の品目は単価×数量が多い）は条件の金額を直す。
                          定期払い・レベニューシェアはその回（実績）だけを直す（以後の回の月額・料率は変えない）。 */}
                      {r.direction === "in" && (r.pricingModel === "fixed" || r.pricingModel === "unit_rate"
                        || ((r.pricingModel === "subscription" || r.pricingModel === "revenue_rate") && r.eventId !== null))
                        && (r.documentNo || paid) && !readOnly && (
                        <div><button className="linky" style={{ fontSize: 12 }}
                                     onClick={() => setAmendFor({ conditionId: r.conditionId,
                                       eventId: r.pricingModel === "subscription" || r.pricingModel === "revenue_rate" ? r.eventId : null })}
                                     title="この条件の報酬を後から増額・減額する変更合意書を作ります">報酬の変更合意書</button></div>
                      )}
                      {(r.pricingModel === "revenue_rate" || r.rule.mode === "term_bound") && r.step === "event" && r.scheduleId && !r.skipped && r.action !== "wait" && (
                        <button className="linky" style={{ marginLeft: 8 }} disabled={readOnly || busy === key} onClick={() => void skip(r)}>今回は無し</button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {!scope && <div className="row" style={{ gap: 24, flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 320px" }}>
          <b>「決まり」は条件明細で決めた支払の回数の型</b>
          <div className="faint">一回きり／回数固定（N 回）／期間で決まる（周期 × 契約期間）／回数無制限（製造・増刷のたび。終了後の猶予まで）。残りが無い条件はここに出ず、「条件を改訂する」からだけ回を増やせます。</div>
        </div>
        <div style={{ flex: "1 1 320px" }}>
          <b>「進み具合」は 4 つの段</b>
          <div className="faint">予定 → 実績 → 決済文書（検収書・計算書）→ 支払。業務委託もライセンスも同じ 4 段で、「次にすること」は段に応じて 1 つだけ出ます。決済文書を作る段だけ作業テーブルに移り、決定すると戻ります。</div>
        </div>
      </div>}
      </>}
    </section>
  );
}

function ActionButton({ row: r, busy, readOnly, onAct }: { row: DealRow; busy: boolean; readOnly: boolean; onAct: (a: DealAction) => void }) {
  const a = r.action;
  const lic = r.kind === "license" || r.kind === "product";
  if (a === "done") return <span className="faint">済み</span>;
  if (a === "wait") return <span className="faint">まだ到来していない</span>;
  if (a === "revise") return <button className="linky" onClick={() => onAct(a)}>条件を改訂する（期間を延ばす・回数を増やす）</button>;
  if (a === "schedule") return (
    <span className="stack" style={{ gap: 2, display: "inline-flex" }}>
      <button className="btn btn-sm" disabled={readOnly || busy} onClick={() => onAct(a)}>{busy ? "…" : "回を並べる（周期と契約期間から）"}</button>
      <span className="faint">{r.rule.cycle ? `${r.rule.label}。並べたあと、到来した回から進める` : "周期が無い。条件の決済の型で周期を入れる"}</span>
    </span>
  );
  if ((a === "record" || a === "issue") && gameRoyalty(r)) return (
    <span className="stack" style={{ gap: 2, display: "inline-flex" }}>
      <button className="btn btn-sm primary" disabled={readOnly || busy} onClick={() => onAct(a)}>許諾料の計算書を作る（作品のページへ）</button>
      <span className="faint">取引モデル → OUT先 → 名目 の順に明細を足して、計算書にします</span>
    </span>
  );
  const label = a === "record_planned" ? "予定どおりに実績を立てる"
    : a === "record" ? (lic ? "実績を入れる（売上・製造）" : "実績を入れる（納品・検収）")
    : a === "issue" ? `${r.documentLabel}を作る（作業テーブルへ）`
    : a === "pay" ? (r.direction === "out" ? "受取の予定を立てる" : "支払を立てる")
    : (r.direction === "out" ? "入金を確認した" : "支払済みにする");
  const primary = a === "issue";
  return (
    <span className="stack" style={{ gap: 2, display: "inline-flex" }}>
      <button className={`btn btn-sm${primary ? " primary" : ""}`} disabled={readOnly || busy} onClick={() => onAct(a)}>{busy ? "…" : label}</button>
      {a === "issue" && <span className="faint">作業テーブルで確認して決定。終わるとこの行に戻る</span>}
      {a === "pay" && <span className="faint">{r.due.on ? `期日 ${r.due.on}（${r.due.label}）` : "期日は条件の支払条件から"}</span>}
      {a === "paid" && <span className="faint">銀行の明細を見てから</span>}
    </span>
  );
}

/** 実績を入れる（1 行ぶん）。業務委託は納品・検収、ライセンスは売上・製造。 */
