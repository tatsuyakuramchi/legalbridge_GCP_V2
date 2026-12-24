import { useEffect, useRef, useState } from "react";
import { useKept } from "./kept.js";
import { ListCount, ListSearch, useDebounced } from "./ListTools.js";
import { PaymentAllocation, type AllocationTarget } from "./PaymentAllocation.js";
import { StatusTag } from "./labels.js";
import { api, ApiError, money } from "./api.js";
import { searchParties } from "./SearchSelect.js";
import { CreateForm, int, text } from "./CreateForm.js";
import { PaymentReport } from "./PaymentReport.js";
import { PaymentStatementDoc } from "./PaymentStatementDoc.js";
import { PaidOnDialog } from "./PaidOnDialog.js";
import { useReadOnly } from "./read-only.js";
import { pushHash } from "./route.js";
import { paymentMatches, paymentNet, paymentToday, paymentTotals, type PaymentFilter } from "./PaymentReview.js";
import type { PaymentRow as Payment } from "../server/payments/service.js";
import { AmendPanel } from "./AmendPanel.js";

interface Balance {
  conditionId: number; conditionNo: string | null; name: string; direction: string;
  currency: string; counterparty: string | null; workTitle: string | null;
  mgAmount: number; agAmount: number; consumedTotal: number;
  agConsumed: number; agRemaining: number; agConsumptionRate: number | null;
}
interface DueCheck { verdict: "ok" | "over_limit" | "unset" | "not_applicable"; days: number | null; limitDate: string | null; overBy: number | null }
interface Statement {
  id: number; period: string; currency: string; grossAmount: number; mgTopup: number;
  agOffset: number; netAmount: number; taxAmount: number;
  documentId: number; documentNo: string | null; conditionNo: string | null; conditionName: string; counterparty: string | null;
}

type Tab = "balances" | "payments" | "statements" | "report" | "report-doc";

const DUE_LABEL: Record<DueCheck["verdict"], { text: string; tone: string }> = {
  ok: { text: "適合", tone: "ok" },
  over_limit: { text: "上限超過", tone: "out" },
  unset: { text: "検査に必要な日付なし", tone: "out" },
  not_applicable: { text: "対象外", tone: "" }
};

const REVIEW: Array<{key: PaymentFilter; label: string}> = [
  {key: "all", label: "全件"}, {key: "unpaid", label: "未払・未収"},
  {key: "overdue", label: "期日超過"}, {key: "noDue", label: "期日なし"},
  {key: "overLimit", label: "上限超過（期日検査）"}, {key: "unallocated", label: "割当なし"},
  {key: "paid", label: "支払・入金済"}, {key: "canceled", label: "取消"}
];

export function MoneyWorkspace({ isAdmin = false, canWrite = false, initialId, onOpenCondition, onOpenDocument }: {
  isAdmin?: boolean; canWrite?: boolean; initialId?: number;
  onOpenCondition?: (id: number) => void; onOpenDocument?: (id: number) => void;
} = {}) {
  const readOnly = useReadOnly();
  const writable = canWrite && !readOnly;
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const request = useRef(0);
  const [tab, setTab] = useKept<Tab>("money.tab", "payments");
  const [balances, setBalances] = useState<Balance[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [statements, setStatements] = useState<Statement[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [keyword, setKeyword] = useKept("money.keyword", "");
  const [dirFilter, setDirFilter] = useKept<"all" | "in" | "out">("money.dir", "all");
  const [statusFilter, setStatusFilter] = useKept<PaymentFilter>("money.status", "all");
  const [allocating, setAllocating] = useState<AllocationTarget | null>(null);
  /** 支払済みにする支払（実際の支払日を聞く）。 */
  const [paying, setPaying] = useState<{ id: number; paymentNo: string | null; dueOn: string | null; direction: string } | null>(null);
  /** 管理者が直す支払（期日・受領日・源泉・備考。理由と前後の値が監査に残る）。 */
  const [amending, setAmending] = useState<Payment | null>(null);
  const search = useDebounced(keyword);

  useEffect(() => { void reload(); return () => { request.current++; }; }, []);
  useEffect(() => { if (initialId) setTab("payments"); setAllocating(null); setPaying(null); setAmending(null); }, [initialId]);

  async function reload() {
    const id = ++request.current;
    setLoading(true); setLoadError(null);
    try {
      const [b, p, s] = await Promise.all([
        api.get<{ balances: Balance[] }>("/balances"),
        api.get<{ payments: Payment[] }>("/payments"),
        api.get<{ statements: Statement[] }>("/statements")
      ]);
      if (id === request.current) { setBalances(b.balances); setPayments(p.payments); setStatements(s.statements); }
    } catch (e) { if (id === request.current) setLoadError(e instanceof ApiError ? e.message : String(e)); }
    finally { if (id === request.current) setLoading(false); }
  }

  // 計算書から支払を起こす。割当が必ず付くので、根拠のない支払行が残らない。
  async function raisePayment(statementId: number) {
    if (!writable) return;
    setError(null); setNotice(null);
    try {
      const result = await api.post<{ paymentId: number; dueOn: string | null; due: DueCheck }>(
        `/statements/${statementId}/payment`, {});
      setNotice(result.due.verdict === "over_limit"
        ? `支払 #${result.paymentId} を作成しましたが、期日が受領日+60日を ${result.due.overBy} 日超えています`
        : `支払 #${result.paymentId} を作成しました（期日 ${result.dueOn ?? "未設定"}）`);
      setTab("payments");
      pushHash(`#/money/${result.paymentId}`);
      await reload();
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
  }

  /**
   * 支払を取り消す。行は消さず、理由を残して状態を変える。
   * 取り消すと同じ実績で立て直せる（重複の検査は取消済みを見ない）。
   */
  async function cancelPayment(p: Payment) {
    if (!writable) return;
    const reason = prompt(
      `支払 ${p.paymentNo ?? `#${p.id}`}（${money(p.amount, p.currency)}）を取り消します。理由を書いてください。`);
    if (!reason?.trim()) return;
    setError(null); setNotice(null);
    try {
      await api.post(`/payments/${p.id}/cancel`, { reason: reason.trim() });
      setNotice(`支払 ${p.paymentNo ?? `#${p.id}`} を取り消しました。同じ実績で立て直せます`);
      await reload();
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
  }

  /** 押した日ではなく、実際に払った日で支払済みにする（PaidOnDialog で聞く）。 */
  async function markPaid(paymentId: number, paidOn: string) {
    if (!writable) throw new Error("書き込みできません");
    setError(null); setNotice(null);
    try {
      await api.post(`/payments/${paymentId}/paid`, { paidOn });
      setNotice(`支払・入金 #${paymentId} の実績日 ${paidOn} を登録しました`);
      setPaying(null);
      await reload();
    } catch (e) { throw new Error(e instanceof ApiError ? e.message : String(e)); }
  }

  /** サーバの上限（payments/service.ts の PAYMENT_LIST_MAX）。達していれば全部は出ていない。 */
  const truncated = payments.length >= 5000;
  const today = paymentToday();
  const needle = search.trim().toLowerCase();
  const basePayments = payments.filter((p) => {
    if (dirFilter !== "all" && p.direction !== dirFilter) return false;
    return !needle || [p.party?.name, p.paymentNo, ...p.allocations.map((a) => a.conditionNo)]
      .some((v) => String(v ?? "").toLowerCase().includes(needle));
  });
  const focusedPayment = initialId ? payments.find((p) => p.id === initialId) : undefined;
  const shownPayments = initialId ? (focusedPayment ? [focusedPayment] : [])
    : basePayments.filter((p) => paymentMatches(p, statusFilter, today));
  const totals = paymentTotals(shownPayments);
  const ready = !loading && !loadError;
  const clearFocus = () => pushHash("#/money");

  return (
    <section className="workspace">
      <header className="workspace-head">
        <h1>支払・入金・残高</h1>
        <p>登録した支払予定と実際の支払・入金、計算書の根拠、保証の消化を確認します。</p>
      </header>

      {error && <div className="alert">{error}</div>}
      {notice && <div className="note ok">{notice}</div>}
      <div className="money-workflow">
        <button className="btn btn-sm" onClick={() => pushHash("#/closing")}>締め・実績を確認</button>
        <button className="btn btn-sm" onClick={() => pushHash("#/paydocs")}>支払文書を確認</button>
        <button className="btn btn-sm" onClick={() => pushHash("#/deals")}>取引・入金の起点</button>
        <button className="btn btn-sm" onClick={() => void reload()} disabled={loading}>再取得</button>
        {writable && ready && !creating && <button className="btn primary btn-sm" onClick={() => setCreating(true)}>支払を起こす</button>}
      </div>
      {loading && <p role="status" className="faint">金銭台帳を取得中…</p>}
      {loadError && <div className="alert" role="alert">金銭台帳の取得に失敗しました：{loadError}。再取得してください。</div>}
      {!writable && <p className="faint">参照のみ：支払の登録・修正・取消・実績記録はできません。</p>}
      {ready && <>
      {creating && writable && (
        <CreateForm
          title="支払の登録"
          submitLabel="支払を起こす"
          path="/payments"
          initial={{ direction: "out", currency: "JPY" }}
          fields={[
            { name: "partyId", label: "相手先", type: "search", required: true,
              search: searchParties, placeholder: "取引先名・コードで探す" },
            { name: "direction", label: "向き", type: "select", required: true,
              options: [{ value: "out", label: "支払う" }, { value: "in", label: "受け取る" }] },
            { name: "amount", label: "税抜金額（最小通貨単位）", type: "money", required: true,
              hint: "円なら円単位。¥330,000 は 330000" },
            { name: "taxAmount", label: "消費税", type: "money" },
            { name: "withholdingAmount", label: "源泉徴収", type: "money" },
            { name: "currency", label: "通貨", type: "select", required: true,
              options: [{ value: "JPY", label: "JPY 円" }, { value: "USD", label: "USD" }, { value: "EUR", label: "EUR" }] },
            { name: "basisReceivedOn", label: "給付を受領した日", type: "date",
              hint: "取適法の起算点。個人相手の支払では期日の検査に使う" },
            { name: "dueOn", label: "支払期日", type: "date" },
            { name: "note", label: "摘要", type: "textarea" }
          ]}
          toPayload={(v) => ({
            partyId: int(v.partyId), direction: v.direction, amount: int(v.amount) ?? 0,
            taxAmount: int(v.taxAmount), withholdingAmount: int(v.withholdingAmount),
            currency: v.currency || "JPY",
            basisReceivedOn: text(v.basisReceivedOn), dueOn: text(v.dueOn), note: text(v.note)
          })}
          onDone={(r) => {
            setCreating(false);
            setNotice(`${r.paymentNo} を起こしました`);
            void reload();
          }}
          onCancel={() => setCreating(false)}
        >
          <p className="faint">
            相手先が個人（特定受託事業者）なら、受領日から60日を超える期日では登録できない。
            法人相手は検査の対象外だが、期日と受領日は記録に残る。
          </p>
        </CreateForm>
      )}

      <div className="tabs">
        {([["balances", `保証の消化・残高 ${balances.length}`],
           ["payments", `支払・入金 ${payments.length}`],
           ["statements", `計算書 ${statements.length}`],
           ["report", "支払報告書"],
           ["report-doc", "支払報告書（文書）"]] as const).map(([key, label]) => (
          <button key={key} aria-selected={tab === key} onClick={() => { if (initialId && key !== "payments") clearFocus(); setTab(key as Tab); }}>{label}</button>
        ))}
      </div>

      {tab === "report" && <PaymentReport />}
      {tab === "report-doc" && <PaymentStatementDoc />}

      {tab === "balances" && (
        <div className="panel">
          <div className="panel-hd"><h2>保証の消化</h2><span className="faint">AG残の大きい順</span></div>
          <div className="tablewrap">
            <table>
              <thead><tr>
                <th>条件</th><th>相手先</th><th className="num">MG</th><th className="num">AG</th>
                <th className="num">AG消化</th><th style={{ width: 120 }}>進捗</th><th className="num">AG残</th>
              </tr></thead>
              <tbody>
                {balances.map((b) => (
                  <tr key={b.conditionId}>
                    <td><button className="linky code" onClick={() => onOpenCondition?.(b.conditionId)}>{b.conditionNo ?? `#${b.conditionId}`}</button>
                        <div className="faint">{b.name}</div></td>
                    <td>{b.counterparty ?? "—"}</td>
                    <td className="num">{money(b.mgAmount, b.currency)}</td>
                    <td className="num">{money(b.agAmount, b.currency)}</td>
                    <td className="num">{money(b.agConsumed, b.currency)}</td>
                    <td>
                      <div className="meter">
                        <i style={{ width: `${Math.round((b.agConsumptionRate ?? 0) * 100)}%` }} />
                      </div>
                    </td>
                    <td className="num">{money(b.agRemaining, b.currency)}</td>
                  </tr>
                ))}
                {!balances.length && <tr><td colSpan={7} className="faint">保証のある条件がありません</td></tr>}
              </tbody>
            </table>
          </div>
          <div className="panel-bd" style={{ paddingTop: 10 }}>
            <div className="faint">MGは毎期独立の下限なので消化されません。ここに出るのはAGの消化だけです。</div>
          </div>
        </div>
      )}

      {tab === "payments" && (
        <div className="stack">
        {paying && writable && (
          <PaidOnDialog label={paying.paymentNo ?? `支払 #${paying.id}`} dueOn={paying.dueOn} incoming={paying.direction === "in"}
            onConfirm={(paidOn) => markPaid(paying.id, paidOn)} onClose={() => setPaying(null)} />
        )}
        {amending && writable && (
          <AmendPanel
            title={`支払 ${amending.paymentNo ?? `#${amending.id}`} を直す`}
            path={`/payments/${amending.id}`}
            targetType="payment" targetId={amending.id} actionPrefix="payment.amend"
            note={"金額はここでは直せません（割当の合計＝実績の金額です）。"
              + "金額が違うなら実績を直して、この支払は取り消して立て直してください。"}
            fields={[
              { name: "dueOn", label: "支払期日", type: "date", value: amending.dueOn ?? "",
                hint: "検収書・計算書に印字したお支払予定日と合わせる" },
              { name: "basisReceivedOn", label: "受領日（起算日）", type: "date",
                value: amending.basisReceivedOn ?? "",
                hint: "60日の検査はこの日から数える" },
              { name: "paidOn", label: "支払済みの日", type: "date", value: amending.paidOn ?? "" },
              ...(amending.status !== "paid" ? [{
                name: "withholdingAmount", label: "源泉税額", type: "number" as const,
                value: String(amending.withholdingAmount ?? 0),
                hint: amending.currency === "JPY"
                  ? "自動の計算（非居住者は 20.42%、条約の書類があれば条約の税率）が合わないときに直す"
                  : `最小通貨単位で入れる（${amending.currency} は 100 分の 1 単位）`
              }] : []),
              { name: "note", label: "備考", type: "textarea", value: amending.note ?? "" }
            ]}
            onDone={(changed) => {
              setNotice(`${amending.paymentNo ?? `#${amending.id}`} を直しました（${changed.join("・") || "変更なし"}）`);
              setAmending(null); void reload();
            }}
            onCancel={() => setAmending(null)} />
        )}
        {allocating && writable && (
          <PaymentAllocation payment={allocating}
            onClose={() => setAllocating(null)}
            onSaved={() => { setAllocating(null); setNotice("割当を保存しました。"); void reload(); }} />
        )}
        <div className="panel">
          <div className="panel-hd">
            <h2>支払</h2><span className="faint">期日順</span>
            {!initialId && <ListSearch value={keyword} onChange={setKeyword}
              placeholder="相手先・支払番号・条件番号" label="支払を絞り込む" />}
          </div>
          {initialId ? <div className="panel-bd row">
            <b>指定の支払・入金 #{initialId}</b>
            <button className="btn btn-sm" onClick={clearFocus}>全台帳に戻る</button>
            {!focusedPayment && <span className="faint">取得範囲に見つかりません。削除・未登録とは限りません。</span>}
          </div> : <>
            <ListCount shown={shownPayments.length} keyword={search} total={payments.length}
                       onClear={() => { setKeyword(""); setDirFilter("all"); setStatusFilter("all"); }}>
              <span className="filters">
                {(["all", "out", "in"] as const).map((v) => (
                  <button key={v} className="chip" aria-pressed={dirFilter === v} onClick={() => setDirFilter(v)}>
                    {v === "all" ? "入出金すべて" : v === "out" ? "支払" : "入金"}
                  </button>
                ))}
              </span>
            </ListCount>
            <div className="money-review" role="group" aria-label="支払・入金の点検">
              {REVIEW.map(({key,label}) => (
                <button key={key} className="btn" aria-pressed={statusFilter === key} onClick={() => setStatusFilter(key)}>
                  <span>{label}</span><strong>{basePayments.filter(p => paymentMatches(p,key,today)).length} 件</strong>
                </button>
              ))}
            </div>
          </>}
          {focusedPayment && <div className="panel-bd money-focus">
            <div><span className="faint">取引先</span><strong>{focusedPayment.party?.name ?? "—"}</strong></div>
            <div><span className="faint">記録された期日</span><strong>{focusedPayment.dueOn ?? "未設定"}</strong></div>
            <div><span className="faint">実際の支払・入金日</span><strong>{focusedPayment.paidOn ?? "未記録"}</strong></div>
            <div><span className="faint">差引額（{focusedPayment.currency}）</span><strong>{money(paymentNet(focusedPayment),focusedPayment.currency)}</strong>
            <span className="faint">税抜 {money(focusedPayment.amount,focusedPayment.currency)} ／ 税額 {money(focusedPayment.taxAmount,focusedPayment.currency)} ／ 源泉 {money(focusedPayment.withholdingAmount,focusedPayment.currency)}</span></div>
            <div><span className="faint">割当・計算根拠</span>{focusedPayment.allocations.length ? focusedPayment.allocations.map((a,i) => <div key={i}>
              <button className="linky" onClick={() => onOpenCondition?.(a.conditionId)}>{a.conditionNo ?? `条件 #${a.conditionId}`}</button>　{money(a.amount,focusedPayment.currency)}
              <div className="faint">{a.eventId ? `実績 #${a.eventId}` : "実績未特定"}</div>
            </div>) : <strong>割当なし</strong>}</div>
            {focusedPayment.note && <div><span className="faint">備考</span><span>{focusedPayment.note}</span></div>}
          </div>}
          {totals.length > 0 && !focusedPayment && <div className="panel-bd money-totals">
            <p className="faint">表示中の記録の差引額（税抜＋税額−源泉）。通貨・入出金別。取消は含めません。支払済は登録した実績で、銀行入出金との照合結果ではありません。</p>
            <div className="tablewrap"><table><thead><tr><th>通貨</th><th>向き</th><th className="num">予定（未払・未収）</th><th className="num">支払・入金済</th></tr></thead>
              <tbody>{totals.map(t => <tr key={t.currency+t.direction}><td>{t.currency}</td><td>{t.direction === "in" ? "入金" : "支払"}</td><td className="num">{money(t.pending,t.currency)}</td><td className="num">{money(t.paid,t.currency)}</td></tr>)}</tbody>
            </table></div>
          </div>}
          {truncated && (
            <div className="alert">支払が多いため、期日の早い順に {payments.length.toLocaleString("ja-JP")} 件までを出しています。これより期日の遅い支払はここに出ません。</div>
          )}
          <div className="tablewrap">
            <table>
              <thead><tr>
                <th>支払番号</th><th>向き</th><th>相手先</th><th className="num">税抜</th><th className="num">税額</th><th className="num">源泉</th><th className="num">差引額</th>
                <th>受領日</th><th>期日</th><th>実際の支払・入金日</th><th>期日の検査</th><th>割当</th><th>状態</th><th></th>
              </tr></thead>
              <tbody>
                {shownPayments.map((p) => (
                  <tr key={p.id}>
                    <td className="code"><button className="linky" onClick={() => pushHash(`#/money/${p.id}`)}>{p.paymentNo ?? `#${p.id}`}</button><div className="faint">{p.currency}</div></td>
                    <td>{p.direction === "in" ? "入金" : "支払"}</td>
                    <td>{p.party?.name ?? "—"}
                        {p.party?.kind === "individual" && <span className="tag" style={{ marginLeft: 5 }}>個人</span>}</td>
                    <td className="num">{money(p.amount, p.currency)}</td>
                    <td className="num">{money(p.taxAmount,p.currency)}</td>
                    <td className="num">{money(p.withholdingAmount,p.currency)}</td>
                    <td className="num"><b>{money(paymentNet(p),p.currency)}</b></td>
                    <td className="code">{p.basisReceivedOn ?? "—"}</td>
                    <td className="code">{p.dueOn ?? "—"}{paymentMatches(p, "overdue", today) && <div className="tag out">期日超過</div>}</td>
                    <td className="code">{p.paidOn ?? "—"}</td>
                    <td>
                      <span className={`tag ${DUE_LABEL[p.due.verdict].tone}`}>{DUE_LABEL[p.due.verdict].text}</span>
                      {p.due.overBy && <span className="faint"> +{p.due.overBy}日</span>}
                    </td>
                    <td>
                      {p.allocations.length
                        ? <div className="stack" style={{gap:2}}>{p.allocations.map((a,i) => <div key={i}>
                            <button className="linky code" onClick={() => onOpenCondition?.(a.conditionId)}>{a.conditionNo ?? `#${a.conditionId}`}</button>
                            <div className="faint">{money(a.amount,p.currency)}{a.eventId ? ` ／ 実績 #${a.eventId}` : " ／ 実績未特定"}</div>
                          </div>)}</div>
                        : <span className="tag warn">割当なし</span>}
                    </td>
                    <td>{p.direction === "in" && p.status === "paid" ? <span className="tag ok">入金済み</span> : p.direction === "in" && ["planned","approved"].includes(p.status) ? <span className="tag warn">未収</span> : <StatusTag kind="payment" value={p.status} />}</td>
                    <td className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
                      {writable && p.status !== "canceled" && <button className="btn btn-sm" onClick={() => setAllocating({
                        id: p.id, paymentNo: p.paymentNo, currency: p.currency, amount: p.amount,
                        partyName: p.party?.name ?? "—", dueOn: p.dueOn, allocations: p.allocations
                      })}>割当</button>}
                      {writable && ["planned","approved"].includes(p.status) && (
                        <button className="btn btn-sm" onClick={() => setPaying({ id: p.id, paymentNo: p.paymentNo, dueOn: p.dueOn, direction: p.direction })}>{p.direction === "in" ? "入金済みに" : "支払済みに"}</button>
                      )}
                      {/* 払い終えたものは取り消せない。お金が出たあとで約束だけ
                          無かったことにすると、帳簿と現金が合わなくなる。 */}
                      {writable && ["planned","approved"].includes(p.status) && (
                        <button className="btn btn-sm" onClick={() => void cancelPayment(p)}>取り消す</button>
                      )}
                      {/* 管理者だけ。日付・源泉・備考を直し、理由と前後の値を監査に残す（案件の画面の「修正」と同じ）。 */}
                      {writable && isAdmin && p.status !== "canceled" && (
                        <button className="btn btn-sm" aria-pressed={amending?.id === p.id}
                                title="期日・受領日・源泉・備考を直す（理由と前後の値が監査に残る）"
                                onClick={() => { setAmending(amending?.id === p.id ? null : p); setError(null); setNotice(null); }}>修正</button>
                      )}
                    </td>
                  </tr>
                ))}
                {!shownPayments.length && (
                  <tr><td colSpan={14} className="faint">
                    {payments.length ? "この絞り込みに一致する支払はありません" : "支払がありません"}
                  </td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
        </div>
      )}

      {tab === "statements" && (
        <div className="panel">
          <div className="panel-hd"><h2>計算書</h2><span className="faint">最新200明細まで・文書単位の支払は元文書から確認</span></div>
          <div className="tablewrap">
            <table>
              <thead><tr>
                <th>文書番号</th><th>期間</th><th>条件 / 相手先</th>
                <th className="num">グロス</th><th className="num">MG上乗せ</th><th className="num">AG相殺</th>
                <th className="num">正味</th><th></th>
              </tr></thead>
              <tbody>
                {statements.map((s) => (
                  <tr key={s.id}>
                    <td className="code"><button className="linky" onClick={() => onOpenDocument?.(s.documentId)}>{s.documentNo ?? `#${s.documentId}`}</button></td>
                    <td>{s.period}</td>
                    <td><span className="code">{s.conditionNo ?? "—"}</span>
                        <div className="faint">{s.counterparty ?? s.conditionName}</div></td>
                    <td className="num">{money(s.grossAmount, s.currency)}</td>
                    <td className="num">{s.mgTopup ? money(s.mgTopup, s.currency) : "—"}</td>
                    <td className="num">{s.agOffset ? `▲${money(s.agOffset, s.currency)}` : "—"}</td>
                    <td className="num"><b>{money(s.netAmount, s.currency)}</b></td>
                    <td>{writable && <button className="btn btn-sm" onClick={() => raisePayment(s.id)}>支払を起こす</button>}</td>
                  </tr>
                ))}
                {!statements.length && <tr><td colSpan={8} className="faint">計算書がありません</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}
      </>}
    </section>
  );
}
