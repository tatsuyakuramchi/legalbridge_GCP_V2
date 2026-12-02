import { useMemo, useState } from "react";
import { api, ApiError, money } from "./api.js";
import { ClosingRun } from "./ClosingRun.js";
import { newRoundDraft, saveRoundEvent, type ReportImport, type RoundDraft } from "./EventEntryForm.js";
import type { CloseResult, PeriodRow } from "./closing-types.js";
import { settleHours } from "../server/conditions/time-settlement.js";

/**
 * 支払文書を通しで進める：対象 → 実績 → 決済文書と支払 → 送る。
 *
 * 「まとめて締める」は予定どおりの額で実績を立てる。納品日・成果物・数量・検収者が
 * 要る回（検収書）や、売上の報告が要る回（計算書）は、ここで行ごとに入れてから
 * 同じ締めに流す。終わったら決済文書を開いて送る（メール／CloudSign）。
 * 支払は締めで立つ（文書 1 枚に 1 件）。
 */

/** 行の入力。欄と送り方は実績入力（EventEntryForm）と同じ。skip は「予定どおり（締めに任せる）」。 */
interface Draft extends RoundDraft { skip: boolean }

const isRoyalty = (r: PeriodRow) => r.pricingModel === "revenue_rate";

export function ClosingFlow({ rows: initialRows, onOpenDocument, onRan, onDone, onCancel }: {
  /** 選んだ回（予定の回だけ）。開いた時点のものを持つ（親が表を引き直して選択を空にしても消えない）。 */
  rows: PeriodRow[];
  onOpenDocument: (id: number) => void;
  /** 締め終わった直後。親が表を引き直す。 */
  onRan?: () => void;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [rows] = useState<PeriodRow[]>(initialRows);
  const [stage, setStage] = useState<1 | 2 | 3 | 4>(rows.every((r) => r.eventId !== null) ? 3 : 2);
  const [drafts, setDrafts] = useState<Record<number, Draft>>(() => Object.fromEntries(rows.map((r) => [r.scheduleId!, { skip: false, ...newRoundDraft(r) }])));
  const [recorded, setRecorded] = useState<Record<number, number>>({});   // scheduleId → eventId
  const [errors, setErrors] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CloseResult | null>(null);
  const pending = useMemo(() => rows.filter((r) => r.eventId === null && !recorded[r.scheduleId!]), [rows, recorded]);
  const ids = rows.map((r) => r.scheduleId!);

  const set = (id: number, patch: Partial<Draft>) => setDrafts((d) => ({ ...d, [id]: { ...d[id], ...patch } }));

  /**
   * 月次業務報告書（Excel）から読む（時間積算の回。A-073）。実績時間・受領日・案件別の実績（備考）を行に入れる。
   * 何も保存しない。金額は実績時間から 基本（最低保証の月額）＋超過−控除 で出る。経費明細は「実費を登録」で実費の条件と実績にする。
   */
  const [reports, setReports] = useState<Record<number, ReportImport & { extrasDone?: string }>>({});
  async function readReport(r: PeriodRow, file: File) {
    const id = r.scheduleId!;
    setErrors((e) => { const n = { ...e }; delete n[id]; return n; });
    try {
      const got = await api.postRaw<ReportImport>(`/conditions/${r.conditionId}/report-import?scheduleId=${id}`, file,
        file.type || "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      setReports((x) => ({ ...x, [id]: got }));
      setDrafts((d) => ({ ...d, [id]: { ...d[id],
        ...(got.report.actualHours !== null ? { hours: String(got.report.actualHours) } : {}),
        ...(got.report.submittedOn && !d[id].reportReceivedOn ? { reportReceivedOn: got.report.submittedOn } : {}),
        ...(got.matterLines && !d[id].note.trim() ? { note: got.matterLines } : {}) } }));
    } catch (e) { setErrors((x) => ({ ...x, [id]: e instanceof ApiError ? e.message : String(e) })); }
  }
  async function addExpenses(r: PeriodRow) {
    const id = r.scheduleId!; const rep = reports[id];
    if (!rep?.report.expenses.length) return;
    try {
      let n = 0;
      for (const e of rep.report.expenses) {
        await api.post(`/conditions/${r.conditionId}/extras`, {
          kind: "expense", name: [e.category, e.description].filter(Boolean).join(" "), amount: e.amount,
          occurredOn: e.date ?? drafts[id].occurredOn, note: rep.report.targetMonth ? `${rep.report.targetMonth} 月次業務報告書より` : null });
        n += 1;
      }
      setReports((x) => ({ ...x, [id]: { ...rep, extrasDone: `実費 ${n} 件を登録しました` } }));
    } catch (e) { setErrors((x) => ({ ...x, [id]: e instanceof ApiError ? e.message : String(e) })); }
  }

  async function saveEvents() {
    setBusy(true); setErrors({});
    const errs: Record<number, string> = {};
    for (const r of pending) {
      const d = drafts[r.scheduleId!];
      if (d.skip) continue;
      try {
        // 時間積算・日額の回は、入れた実績時間・対象期間から出した額で記録する（画面に見せている額と同じ）。
        const eff = effectiveOf(r, d);
        const eventId = await saveRoundEvent({ conditionId: r.conditionId, scheduleId: r.scheduleId, pricingModel: r.pricingModel },
          eff.amount === null ? d : { ...d, amount: String(eff.amount) });
        setRecorded((x) => ({ ...x, [r.scheduleId!]: eventId }));
      } catch (e) { errs[r.scheduleId!] = e instanceof ApiError ? e.message : String(e); }
    }
    setErrors(errs); setBusy(false);
    if (!Object.keys(errs).length) setStage(3);
  }

  const docs = result ? [...new Map(result.outcomes.filter((o) => o.documentId).map((o) => [o.documentId!, o])).values()] : [];

  return (
    <div className="panel">
      <div className="panel-hd">
        <h2>通しで進める</h2>
        <span className="faint">対象 {rows.length} 行 → 実績 → 決済文書と支払 → 送る</span>
        <button className="btn btn-sm" style={{ marginLeft: "auto" }} onClick={onCancel}>やめる</button>
      </div>
      <div className="panel-bd stack">
        <div className="pipe">
          {[["1", "対象", true], ["2", "実績を立てる", pending.length === 0], ["3", "決済文書と支払", Boolean(result)], ["4", "送る", false]].map(([no, name, done], i) => (
            <button key={String(no)} type="button" className={`pipe-step${stage === i + 1 ? " open" : ""}`}
                    style={done ? { background: "var(--ok-soft)", borderColor: "var(--ok)" } : undefined}
                    onClick={() => setStage((i + 1) as 1 | 2 | 3 | 4)} disabled={i + 1 > 2 && !result && i + 1 === 4}>
              <span className="st">{done ? "済" : String(no)}</span><span className="nm">{String(name)}</span>
            </button>
          ))}
        </div>

        {stage === 1 && (
          <div className="stack" style={{ gap: 6 }}>
            {rows.map((r) => (
              <div key={r.scheduleId} className="row" style={{ gap: 8 }}>
                <span>{r.party?.name ?? "—"}</span><span className="code faint">{r.conditionNo}</span>
                <span>{r.conditionName}</span><span className="faint">{r.label ?? (r.seq ? `第${r.seq}回` : "")}</span>
                <span className="faint">締め {r.closingOn ?? "—"}</span>
                <span className="num">{r.plannedAmount != null ? money(r.plannedAmount, r.currency) : ""}</span>
                <span className="tag">{r.eventId ? "実績あり" : "実績なし"}</span>
              </div>
            ))}
            <div className="row"><button className="btn primary" onClick={() => setStage(2)}>次へ：実績を立てる</button></div>
          </div>
        )}

        {stage === 2 && (
          <div className="stack">
            {!pending.length && <div className="note ok">選んだ回はすべて実績が立っています。次へ進めます。</div>}
            {pending.length > 0 && (
              <>
                <span className="faint">行ごとに「いつ・何を・いくら」。「予定どおり」にすると締めが予定額で実績を立てます。料率の回は売上（税抜）の報告を入れます。</span>
                <div className="tablewrap">
                  <table>
                    <thead><tr>
                      <th>回</th><th>予定どおり</th><th>{pending.some(isRoyalty) ? "納品日／売上の締め日" : "納品日"}</th>
                      <th className="num">{pending.some(isRoyalty) ? "数量／個数" : "数量"}</th><th className="num">{pending.some(isRoyalty) ? "金額（税抜）／基準価格・売上・控除" : "金額（税抜）"}</th><th>成果物・摘要</th><th>検収日</th><th>検収者</th><th>差異の理由・備考</th>
                    </tr></thead>
                    <tbody>
                      {pending.map((r) => {
                        const d = drafts[r.scheduleId!]; const roy = isRoyalty(r);
                        return (
                          <tr key={r.scheduleId} className={errors[r.scheduleId!] ? "overdue" : ""}>
                            <td><div>{r.conditionName}</div><div className="faint">{r.label ?? (r.seq ? `第${r.seq}回` : "")}{roy ? "（売上報告）" : ""}</div>
                              <div><span className="tag">{CALC_LABEL[kindOf(r)]}</span>{r.documentLabel ? <span className="faint">　{r.documentLabel}</span> : null}</div>
                              {/* 時間積算の回は、月次業務報告書（Excel）から実績時間・受領日・案件別の実績を読める。 */}
                              {kindOf(r) === "time" && (
                                <div style={{ marginTop: 4 }}>
                                  <label className="btn btn-sm" style={{ cursor: "pointer" }} title="月次業務報告書兼フィー精算書（Excel）。実績時間・提出日・案件別の実績を読みます（何も保存しません）">
                                    報告書（Excel）から読む
                                    <input type="file" accept=".xlsx,.xlsm" style={{ display: "none" }}
                                           onChange={(e) => { const f = e.target.files?.[0]; if (f) void readReport(r, f); e.target.value = ""; }} />
                                  </label>
                                  {reports[r.scheduleId!] && (
                                    <div className="faint" style={{ fontSize: 11.5, marginTop: 3 }}>
                                      {reports[r.scheduleId!].report.targetMonth ?? ""} 実績 {reports[r.scheduleId!].report.actualHours ?? "—"} h
                                      {reports[r.scheduleId!].warnings.map((w) => <div key={w} className="danger">{w}</div>)}
                                      {reports[r.scheduleId!].report.expenses.length > 0 && (reports[r.scheduleId!].extrasDone
                                        ? <div>{reports[r.scheduleId!].extrasDone}</div>
                                        : <div><button className="linky" onClick={() => void addExpenses(r)}>経費明細 {reports[r.scheduleId!].report.expenses.length} 件を実費として登録</button></div>)}
                                    </div>
                                  )}
                                </div>
                              )}
                              {errors[r.scheduleId!] && <div className="danger">{errors[r.scheduleId!]}</div>}</td>
                            <td><input type="checkbox" checked={d.skip} disabled={roy} onChange={(e) => set(r.scheduleId!, { skip: e.target.checked })} /></td>
                            <td><input type="date" value={d.occurredOn} disabled={d.skip} onChange={(e) => set(r.scheduleId!, { occurredOn: e.target.value })} />
                              {/* 役務提供期間（対象期間）。予定の回から入る。違っていればここで直す（日額は日数で金額が決まる）。
                                  売上の報告の回には無い。 */}
                              {!roy && (
                                <div className="row" style={{ gap: 3, marginTop: 3 }} title="役務提供期間（対象期間）。空なら納品日だけ">
                                  <input type="date" value={d.serviceFrom ?? ""} disabled={d.skip} onChange={(e) => set(r.scheduleId!, { serviceFrom: e.target.value })} />
                                  <span>〜</span>
                                  <input type="date" value={d.serviceTo ?? ""} disabled={d.skip} onChange={(e) => set(r.scheduleId!, { serviceTo: e.target.value })} />
                                </div>
                              )}</td>
                            <td>{kindOf(r) === "time"
                              ? <input value={d.hours ?? ""} disabled={d.skip} style={{ width: 70, textAlign: "right" }} placeholder="実績時間"
                                       title={`月間包括枠 ${r.calc?.hoursIncluded ?? "—"} 時間`} onChange={(e) => set(r.scheduleId!, { hours: e.target.value })} />
                              : <input value={d.quantity} disabled={d.skip} style={{ width: 60, textAlign: "right" }} onChange={(e) => set(r.scheduleId!, { quantity: e.target.value })} />}</td>
                            <td>
                              {roy && <input value={d.basePrice ?? ""} style={{ width: 110, textAlign: "right", marginBottom: 3 }} placeholder="基準価格"
                                             title="入れると 売上 ＝ 基準価格 × 個数（数量の欄）。空なら売上をそのまま入れる"
                                             onChange={(e) => set(r.scheduleId!, { basePrice: e.target.value })} />}
                              {roy && d.basePrice?.trim()
                                ? <input value={royaltyGross(d.basePrice, d.quantity)} disabled style={{ width: 110, textAlign: "right" }} title="基準価格 × 個数" />
                                : effectiveOf(r, d).amount !== null && !d.skip
                                  // 実績時間・対象期間から出した額（記録する額）。手では直さない（実績時間か期間を直す）。
                                  ? <input value={effectiveOf(r, d).amount!.toLocaleString("ja-JP")} disabled style={{ width: 110, textAlign: "right" }} title="入れた実績時間・対象期間から出した額" />
                                  : <input value={d.amount} disabled={d.skip} style={{ width: 110, textAlign: "right" }} placeholder={roy ? "売上（税抜）" : ""}
                                           title={roy ? "売上（税抜）" : undefined} onChange={(e) => set(r.scheduleId!, { amount: e.target.value })} />}
                              {roy && <input value={d.deductions} style={{ width: 110, textAlign: "right", marginTop: 3 }} placeholder="控除"
                                             onChange={(e) => set(r.scheduleId!, { deductions: e.target.value })} />}
                              {/* 算定の根拠（入れた値から出した額）。記録する額はこれ。 */}
                              {!d.skip && effectiveOf(r, d).hint && <div className="faint" style={{ fontSize: 11.5, marginTop: 3, maxWidth: 220 }}>{effectiveOf(r, d).hint}</div>}
                            </td>
                            <td><input value={d.deliverable} disabled={d.skip || roy} style={{ minWidth: 160 }} placeholder={roy ? "—" : "納品物"} onChange={(e) => set(r.scheduleId!, { deliverable: e.target.value })} /></td>
                            <td><input type="date" value={d.inspectedOn} disabled={d.skip || roy} onChange={(e) => set(r.scheduleId!, { inspectedOn: e.target.value })} /></td>
                            <td><input value={d.inspectorName} disabled={d.skip || roy} style={{ width: 100 }} placeholder="検収者" onChange={(e) => set(r.scheduleId!, { inspectorName: e.target.value })} /></td>
                            <td><input value={d.note} disabled={d.skip} style={{ minWidth: 160 }} onChange={(e) => set(r.scheduleId!, { note: e.target.value })} /></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
            <div className="row">
              <button className="btn" onClick={() => setStage(1)}>戻る</button>
              <button className="btn primary" disabled={busy} onClick={() => (pending.length ? void saveEvents() : setStage(3))}>
                {busy ? "記録しています…" : pending.length ? "実績を保存して次へ：決済文書と支払" : "次へ：決済文書と支払"}
              </button>
            </div>
          </div>
        )}

        {stage === 3 && (
          <ClosingRun scheduleIds={ids} onRan={onRan} onResult={setResult}
            onDone={() => setStage(4)} onCancel={() => setStage(2)} />
        )}

        {stage === 4 && (
          <div className="stack">
            {!docs.length && <span className="faint">まだ決済文書ができていません。段階 3 で締めてください。</span>}
            {result?.outcomes.filter((o) => o.error).map((o) => (
              <div key={o.scheduleId} className="alert">{o.conditionName} {o.seq ? `第${o.seq}回` : ""}：{o.error}</div>
            ))}
            {docs.map((o) => (
              <div key={o.documentId} className="row" style={{ gap: 8 }}>
                <span className="code">{o.documentNo ?? `#${o.documentId}`}</span>
                <span>{o.conditionName}</span>
                {o.paymentNo && <span className="tag ok">支払 {o.paymentNo}</span>}
                <button className="btn btn-sm primary" onClick={() => onOpenDocument(o.documentId!)}>開いて送る</button>
              </div>
            ))}
            <span className="faint">文書の「送る」で、担当者への確認 → 取引先への送付（メール・PDF 添付）／CloudSign と進みます。支払は締めで立っており、お金の画面の経理提出用の一覧に出ます。</span>
            <div className="row"><button className="btn" onClick={onDone}>表に戻る</button></div>
          </div>
        )}
      </div>
    </div>
  );
}

/** 料率の回の売上の見込み（基準価格 × 個数）。記録するときの額はサーバーが出す。 */
function royaltyGross(basePrice: string, quantity: string): string {
  const n = (v: string) => Number(String(v ?? "").replace(/[,，¥￥\s]/g, ""));
  const g = Math.round(n(basePrice) * n(quantity));
  return Number.isFinite(g) ? g.toLocaleString("ja-JP") : "";
}

type CalcKind = "fixed" | "periodic" | "royalty" | "time";
const CALC_LABEL: Record<CalcKind, string> = { fixed: "固定", periodic: "定期払い", royalty: "ロイヤリティ", time: "時間積算" };
const kindOf = (r: PeriodRow): CalcKind => r.calc?.kind ?? (r.pricingModel === "revenue_rate" ? "royalty" : "fixed");
const numOf = (v: string | undefined) => Number(String(v ?? "").replace(/[,，¥￥\s]/g, ""));
const yenOf = (n: number) => `¥${Math.round(n).toLocaleString("ja-JP")}`;
/** 暦の日数（両端を含む）。 */
function daysOf(from: string | null | undefined, to: string | null | undefined): number {
  const a = Date.parse(`${from ?? ""}T00:00:00Z`), b = Date.parse(`${to ?? ""}T00:00:00Z`);
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? Math.round((b - a) / 86400000) + 1 : 0;
}

/**
 * 行に入れた値から出す額と、その根拠の言葉（紙の根拠の行と同じ式。server/documents/calc-basis.ts）。
 *   時間積算 … 実績時間を入れたら 基本（予定の額）＋ 超過 − 控除
 *   日額     … 対象期間を入れたら 日額（予定の額 ÷ 予定の日数）× 暦の日数
 *   ロイヤリティ … 報酬の見込み（売上 − 控除）× 料率（記録の額はサーバーが出す）
 * amount が null なら、金額の欄に入れた値をそのまま使う。
 */
function effectiveOf(r: PeriodRow, d: Draft): { amount: number | null; hint: string } {
  const kind = kindOf(r);
  if (kind === "time" && String(d.hours ?? "").trim() && r.calc?.hoursIncluded) {
    const s = settleHours({ timeSettlement: true, hoursIncluded: r.calc.hoursIncluded, overageUnitAmount: r.calc.overageUnitAmount,
                            shortfallUnitAmount: r.calc.shortfallUnitAmount }, r.plannedAmount ?? 0, numOf(d.hours));
    const parts = [`基本 ${yenOf(s.baseAmount)}`, s.overageAmount ? `＋ 超過 ${s.overageHours}h ${yenOf(s.overageAmount)}` : "",
                   s.shortfallAmount ? `− 控除 ${s.shortfallHours}h ${yenOf(s.shortfallAmount)}` : ""].filter(Boolean).join(" ");
    return { amount: s.total, hint: `${parts} ＝ ${yenOf(s.total)}` };
  }
  if (kind === "periodic" && r.calc?.periodUnit === "day") {
    const planDays = daysOf(r.serviceFrom, r.serviceTo), days = daysOf(d.serviceFrom, d.serviceTo);
    const daily = planDays && r.plannedAmount !== null ? r.plannedAmount / planDays : NaN;
    if (days && Number.isInteger(daily)) return { amount: daily * days, hint: `日額 ${yenOf(daily)} × ${days}日 ＝ ${yenOf(daily * days)}` };
  }
  if (kind === "royalty" && r.calc?.ratePct) {
    const gross = String(d.basePrice ?? "").trim() ? Math.round(numOf(d.basePrice) * numOf(d.quantity)) : Math.round(numOf(d.amount));
    const less = Math.round(numOf(d.deductions) || 0);
    if (Number.isFinite(gross) && gross > 0) {
      return { amount: null, hint: `${less ? `（売上 ${yenOf(gross)} − 控除 ${yenOf(less)}）` : `売上 ${yenOf(gross)}`} × 料率 ${r.calc.ratePct}% ＝ 報酬 ${yenOf(Math.round(((gross - less) * r.calc.ratePct) / 100))}` };
    }
  }
  return { amount: null, hint: "" };
}
