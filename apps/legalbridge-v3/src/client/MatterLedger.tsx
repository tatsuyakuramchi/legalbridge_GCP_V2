import { useEffect, useState } from "react";
import { useDocPopupClosed } from "./DocPopup.js";
import { useKept } from "./kept.js";
import { api } from "./api.js";
import { useReadOnly } from "./read-only.js";
import { DetailBack } from "./DetailBack.js";
import { SearchSelect, searchWorks, staffOptions } from "./SearchSelect.js";
import { DailyTaskDetail, type TaskCtx } from "./DailyTasksWorkspace.js";

/**
 * 案件台帳（docs/v3-matter-task-unification.md §7）。
 *
 * 法務が抱えている仕事の一覧。受付箱から受けた依頼は、軽微でも通常でもここに 1 行で載る。
 * 案件は中身を持たない：担当・期日・状態・いまの工程と、関係する台帳（作品台帳・発注台帳）への
 * リンクだけを出す。中身は台帳の画面で進める。条件・実績・支払などの詳しい操作は
 * 「詳しい画面（従来の案件の画面）」から。
 *
 * 軽微な案件（旧 デイリータスク）は、詳細の「作業」タブに依頼の作業をそのまま開く：状態・期日・メモ・
 * 依頼の条件・回・文書・返信・通常の案件への移し替えまで、ここで済む（§11.3 段 5）。
 *
 * 段階（受付・準備中・締結待ち・取引中・完了・中止）と支払の札は記録から導く（§13）。取引中の案件は
 * 要対応から外れ、支払の期日超過・検収済み・未払が出たときだけ戻る。
 */

type StatusTab = "attention" | "trading" | "done" | "canceled";
type Phase = "intake" | "preparing" | "signing" | "trading" | "done" | "canceled";
interface PaymentLine {
  paymentId: number; paymentNo: string | null; status: string; dueOn: string | null; paidOn: string | null;
  amount: number; conditions: string; overdue: boolean;
}
interface Money {
  overdue: { count: number; amount: number; first: PaymentLine | null };
  inspectedUnpaid: { count: number; amount: number; latestOn: string | null;
                     first: { conditionId: number; conditionNo: string | null; name: string; amount: number } | null };
  thisMonth: { count: number; amount: number };
  nextDue: { dueOn: string; amount: number } | null;
  paidAmount: number; targetAmount: number | null; finitePaidAmount: number; alert: boolean;
  payments?: PaymentLine[];
}
type Scale = "light" | "full";
type DetailTab = "overview" | "comms" | "docs" | "tasks";

type Outcome = "paid" | "ended" | "continuing" | "open";
interface LedgerRef { type: "work" | "order"; id: number; no: string | null; name: string; state: string | null; outcome?: Outcome | null }
interface Row {
  id: number; matterNo: string | null; requestNo: string | null; title: string; kind: string; scale: Scale;
  purpose: string | null; status: string; blockedReason: string | null; dueOn: string | null; overdue: boolean;
  ownerStaffId: number | null; ownerName: string | null; party: string | null; doneAt: string | null;
  /** 台帳から決まって完了した根拠。人が完了にした案件は null。 */
  settlement: "paid" | "ended" | "continuing" | null;
  phase: Phase; mark: "waiting" | "blocked" | null; attention: boolean; money: Money | null;
  ledgers: LedgerRef[];
}
type Counts = Record<StatusTab, number>;
interface Stage {
  id: number; current: string | null; source: "order" | "purpose" | "matter"; next: string | null;
  steps: Array<{ name: string; done: boolean; current: boolean; detail: string }>;
}
interface Detail extends Row {
  mergedIntoId: number | null; requesterEmail: string | null; remarks: string | null;
  /** 完了の条件（台帳から導く）。 */
  completion?: {
    outcome: Outcome | "none";
    conditions: { total: number; paid: number; ended?: number; continuing: number; open: number };
    pending: Array<{ conditionId: number; conditionNo: string | null; name: string; reason: string }>;
  };
  requests: Array<{ id: number; requestNo: string | null; source: string; title: string; requesterName: string | null;
                    requesterEmail: string | null; backlogIssueKey: string | null; createdAt: string | null }>;
  documents: Array<{ id: number; documentNo: string | null; status: string; label: string | null;
                     counterparty: string | null; issuedAt: string | null }>;
  tasks: Array<{ id: number; title: string; status: string; dueOn: string | null; assigneeName: string | null;
                 fromRequest: boolean }>;
}
interface Communication {
  id: number; channel: string; direction: string; occurredAt: string; actor: string;
  counterpart: string | null; subject: string | null; body: string | null; externalUrl: string | null;
}
interface Staff { id: number; name: string; department?: string | null; status?: string }

export const STATUS_LABEL: Record<string, string> = {
  todo: "未着手", open: "作業中", waiting: "待ち", blocked: "停滞", done: "完了", canceled: "取消"
};
const STATUS_TONE: Record<string, string> = {
  todo: "ghost", open: "accent", waiting: "warn", blocked: "danger", done: "ok", canceled: "ghost"
};
/** 台帳の決着（案件に繋いだ条件から）。 */
const OUTCOME_LABEL: Record<Outcome | "none", string> = {
  paid: "支払完了", ended: "期間終了", continuing: "継続", open: "進行中", none: "条件なし"
};
const OUTCOME_TONE: Record<Outcome, string> = { paid: "ok", ended: "ok", continuing: "accent", open: "ghost" };
/** 段階（§13）。 */
const PHASE_LABEL: Record<Phase, string> = {
  intake: "受付", preparing: "準備中", signing: "締結待ち", trading: "取引中", done: "完了", canceled: "中止"
};
const PHASE_TONE: Record<Phase, string> = {
  intake: "ghost", preparing: "", signing: "warn", trading: "accent", done: "ok", canceled: "ghost"
};
const PHASE_HINT: Record<Phase, string> = {
  intake: "受けたばかり。担当を決めて準備を始める",
  preparing: "条件・文書を作っている",
  signing: "文書を決定した（送った）。締結か発注書の確定を待つ",
  trading: "締結済み。支払を見張る（期日超過・検収済み・未払が出たら要対応に戻る）",
  done: "完了", canceled: "中止"
};
const FULL_PHASES: Phase[] = ["intake", "preparing", "signing", "trading", "done"];
const LIGHT_PHASES: Phase[] = ["intake", "preparing", "done"];
const yen = (n: number) => `${n.toLocaleString("ja-JP")} 円`;
const md = (d: string | null | undefined) => (d ? d.slice(5).replace("-", "/") : "—");
/** 支払の札（取引中の案件）。 */
function moneyTags(m: Money | null): Array<{ text: string; tone: string; title: string }> {
  if (!m) return [];
  const out: Array<{ text: string; tone: string; title: string }> = [];
  if (m.overdue.count) out.push({ text: `支払の期日超過 ${m.overdue.count} 件`, tone: "danger",
                                  title: `${yen(m.overdue.amount)}。お金の画面で支払済みにする` });
  if (m.inspectedUnpaid.count) out.push({ text: "検収済み・未払", tone: "warn",
                                          title: `${yen(m.inspectedUnpaid.amount)}。検収書から支払を立てる` });
  if (m.thisMonth.count) out.push({ text: "今月の支払", tone: "", title: `${m.thisMonth.count} 件 ${yen(m.thisMonth.amount)}` });
  if (m.nextDue) out.push({ text: `次の回 ${md(m.nextDue.dueOn)}`, tone: "ghost", title: yen(m.nextDue.amount) });
  return out;
}
/** 札の理由（一覧の「次にやること」）。 */
function moneyNext(m: Money | null): string | null {
  if (!m) return null;
  const o = m.overdue.first;
  if (o) return `${o.paymentNo ?? `支払 #${o.paymentId}`} の ${yen(o.amount)}・期日 ${md(o.dueOn)}。お金の画面で支払済みにする`;
  if (m.inspectedUnpaid.count) {
    return `${m.inspectedUnpaid.latestOn ? `${md(m.inspectedUnpaid.latestOn)} に検収。` : ""}検収書から支払を立てる（${yen(m.inspectedUnpaid.amount)}）`;
  }
  return null;
}
const PURPOSE_LABEL: Record<string, string> = { inspection: "検収書", royalty: "計算書", template: "定型文書", other: "その他" };
const KIND_LABEL: Record<string, string> = { work: "作品", outsourcing: "業務", single: "その他" };
const SOURCE_LABEL: Record<Stage["source"], string> = {
  order: "工程（発注台帳から導く）", purpose: "工程（依頼の種別から導く）", matter: "工程（案件の種類から導く）"
};
const TASK_LABEL: Record<string, string> = { todo: "未着手", doing: "作業中", blocked: "待ち", done: "完了" };
const CHANNEL_LABEL: Record<string, string> = { slack: "Slack", email: "メール", cloudsign: "CloudSign", drive: "Drive", note: "メモ" };
const CARDS: Array<[StatusTab, string, string]> = [
  ["attention", "要対応", "受付・準備中・締結待ちと、支払の札が出た取引中"],
  ["trading", "取引中", "締結済み。支払を見張る"],
  ["done", "完了", "この 30 日"],
  ["canceled", "中止", "この 30 日"]
];
const SETTABLE = ["todo", "open", "waiting", "blocked", "done"] as const;

const kindOf = (r: Row) => (r.scale === "light" ? PURPOSE_LABEL[r.purpose ?? "other"] ?? "その他" : KIND_LABEL[r.kind] ?? r.kind);
const noOf = (r: Row) => r.matterNo ?? r.requestNo ?? `#${r.id}`;
const when = (iso: string | null) => (iso ? iso.slice(5, 16).replace("T", " ").replace("-", "/") : "—");

export function MatterLedger({ initialId, initialScale, onSelectId, onOpenWork, onOpenOrder, onOpenPayment, onOpenDocument, onCompose,
  onOpenClassic, onOpenRequest, onOpenLedger, onGo }: {
  initialId?: number;
  /** 一覧の大きさの絞り込みの初期値（ホームの「軽微な案件」・旧 デイリータスクの URL から来たら軽微）。 */
  initialScale?: Scale | null;
  onSelectId?: (id: number | undefined) => void;
  onOpenWork?: (workId: number) => void;
  onOpenOrder?: (orderId: number) => void;
  /** お金の画面で支払を開く（id が無ければ一覧）。 */
  onOpenPayment?: (paymentId: number | null) => void;
  onOpenDocument?: (documentId: number) => void;
  /** 文書を作る（作業テーブルをこの案件の文脈で開く）。 */
  onCompose?: (matterId: number) => void;
  /** 従来の案件の画面（条件・実績・支払・統合・Drive などの詳しい操作）で開く。 */
  onOpenClassic?: (matterId: number) => void;
  /** 元の依頼を受付箱で開く。 */
  onOpenRequest?: (requestId: number) => void;
  /** 計算書の依頼を、支払文書の「作家の報告と計算書」で開く。 */
  onOpenLedger?: (workId: number, partyId: number) => void;
  /** 軽微な案件の作業から作業テーブルへ（その作業の文脈で開く）。 */
  onGo?: (ctx: TaskCtx) => void;
}) {
  const readOnly = useReadOnly();
  const [role, setRole] = useState<string | null>(null);
  const [staff, setStaff] = useState<Staff[]>([]);
  // 開いたら要対応から（取引中で札の無い案件は出ない）。案件を指して開いたときは絞らない。
  const [status, setStatus] = useState<StatusTab | null>(initialId ? null : "attention");
  const [scale, setScale] = useState<Scale | null>(initialScale ?? null);
  const [owner, setOwner] = useKept<number | "">("matters.owner", "");
  const [q, setQ] = useKept("matters.q", "");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [stages, setStages] = useState<Record<number, Stage>>({});
  const [selected, setSelected] = useState<number | undefined>(initialId);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const canWrite = !readOnly && (role === "admin" || role === "legal");
  useEffect(() => { onSelectId?.(selected); }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    api.get<{ user?: { role: string } }>("/me").then((r) => setRole(r.user?.role ?? null)).catch(() => setRole(null));
    api.get<{ staff: Staff[] }>("/staff").then((r) => setStaff(r.staff.filter((s) => s.status !== "inactive")))
      .catch(() => setStaff([]));
  }, []);

  useEffect(() => {
    let live = true;
    const params = new URLSearchParams();
    if (status) params.set("status", status);
    if (scale) params.set("scale", scale);
    if (owner) params.set("owner", String(owner));
    if (q.trim()) params.set("q", q.trim());
    setRows(null);
    api.get<{ rows: Row[]; counts: Counts }>(`/matter-ledger?${params}`)
      .then(async (r) => {
        if (!live) return;
        setRows(r.rows); setCounts(r.counts);
        // 工程は段ごとに引くので、見えている行の分だけ後から。
        const ids = r.rows.slice(0, 60).map((x) => x.id).filter((id) => !stages[id]);
        if (ids.length) {
          const s = await api.get<{ stages: Stage[] }>(`/matter-ledger/stages?ids=${ids.join(",")}`);
          if (live) setStages((cur) => ({ ...cur, ...Object.fromEntries(s.stages.map((x) => [x.id, x])) }));
        }
      })
      .catch((e) => live && setError((e as Error).message));
    return () => { live = false; };
  }, [status, scale, owner, q, version]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (selected === undefined) { setDetail(null); return; }
    let live = true;
    api.get<Detail>(`/matter-ledger/${selected}`).then((d) => live && setDetail(d))
      .catch((e) => live && setError((e as Error).message));
    if (!stages[selected]) {
      api.get<{ stages: Stage[] }>(`/matter-ledger/stages?ids=${selected}`)
        .then((s) => live && setStages((cur) => ({ ...cur, ...Object.fromEntries(s.stages.map((x) => [x.id, x])) })))
        .catch(() => undefined);
    }
    return () => { live = false; };
  }, [selected, version]); // eslint-disable-line react-hooks/exhaustive-deps

  // 文書のポップアップを閉じたら読み直す（中で決定・送付・無効化したかもしれない）。
  useDocPopupClosed(() => reload());
  const reload = (msg?: string) => {
    if (msg) setNotice(msg);
    if (selected !== undefined) setStages((cur) => { const n = { ...cur }; delete n[selected]; return n; });
    setVersion((v) => v + 1);
  };

  return (
    <div className={`workspace${selected !== undefined ? " picked" : ""}`}>
      <header className="workspace-head">
        <h1>案件台帳</h1>
        <p>
          依頼から完了まで追う一覧です。段階は締結と支払の記録から自動で決まります。契約が済んだ案件は「取引中」になり、
          支払の期日超過か検収済み・未払が出たときだけ「要対応」に戻ります。中身は作品台帳・発注台帳で進めます。
        </p>
      </header>

      {error && <div className="alert">{error}</div>}
      {notice && <div className="note ok">{notice}</div>}

      <div className="tiles">
        {CARDS.map(([key, label, hint]) => (
          <button key={key} className="tile" aria-pressed={status === key} title={hint}
                  onClick={() => { setStatus(status === key ? null : key); setSelected(undefined); }}>
            <span className="lab">{label}</span><span className="val">{counts ? counts[key] : "—"}</span>
          </button>
        ))}
      </div>

      <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <div className="chips">
          {([[null, "すべて"], ["full", "通常"], ["light", "軽微"]] as Array<[Scale | null, string]>).map(([s, label]) => (
            <button key={label} className="chip" aria-pressed={scale === s}
                    onClick={() => { setScale(s); setSelected(undefined); }}>{label}</button>
          ))}
        </div>
        <span style={{ flex: 1 }} />
        <span className="faint">担当</span>
        <div style={{ width: 220 }}>
          <SearchSelect value={owner === "" ? "" : String(owner)} options={staffOptions(staff)}
                        emptyLabel="全員" valueLabel="全員" placeholder="氏名・部署で探す"
                        onChange={(v) => { setOwner(v ? Number(v) : ""); setSelected(undefined); }} />
        </div>
        <input type="search" placeholder="件名・番号・取引先で探す" value={q} style={{ width: 240 }}
               aria-label="案件台帳を探す" onChange={(e) => setQ(e.target.value)} />
      </div>

      <div className="split">
        <div className="panel md-list">
          <div className="tablewrap">
            <table>
              <thead>
                <tr><th>件名</th><th>段階</th><th>支払の札・次にやること</th><th>担当・期日</th><th className="md-list-extra">関係する台帳</th></tr>
              </thead>
              <tbody>
                {(rows ?? []).map((r) => {
                  const st = stages[r.id];
                  const tags = moneyTags(r.money);
                  const next = moneyNext(r.money) ?? (["done", "canceled", "trading"].includes(r.phase) ? null : st ? st.next : "…");
                  return (
                    <tr key={r.id} aria-selected={selected === r.id} style={{ cursor: "pointer" }}
                        onClick={() => setSelected(r.id)}>
                      <td>
                        <div className="row" style={{ gap: 6, alignItems: "center" }}>
                          <span className="faint code">{noOf(r)}</span>
                          <span className={`tag ${r.scale === "light" ? "ghost" : "in"}`}>{r.scale === "light" ? "軽微" : "通常"}</span>
                          <span className="faint">{kindOf(r)}</span>
                        </div>
                        <div>{r.title}</div>
                        <div className="faint">{r.party ?? "—"}</div>
                      </td>
                      <td>
                        <div className="row" style={{ gap: 4, flexWrap: "wrap" }}>
                          <span className={`tag ${PHASE_TONE[r.phase]}`} title={PHASE_HINT[r.phase]}>{PHASE_LABEL[r.phase]}</span>
                          {r.mark && <span className={`tag ghost ${STATUS_TONE[r.mark]}`} title={r.blockedReason ?? undefined}>{STATUS_LABEL[r.mark]}</span>}
                        </div>
                      </td>
                      <td>
                        {tags.length > 0 && (
                          <div className="row" style={{ gap: 4, flexWrap: "wrap", marginBottom: 2 }}>
                            {tags.map((t) => <span key={t.text} className={`tag ${t.tone}`} title={t.title}>{t.text}</span>)}
                          </div>
                        )}
                        {next && <div className="faint">{next}</div>}
                      </td>
                      <td>
                        <div>{r.ownerName ?? "未定"}</div>
                        {/* 取引中の案件の期日は締結までの期日なので出さない（お金は札で見る）。 */}
                        {r.phase !== "trading" && (
                          <div className={r.overdue ? "danger" : "faint"} style={{ whiteSpace: "nowrap" }}>
                            {r.dueOn ? `期日 ${r.dueOn}${r.overdue ? "（過ぎた）" : ""}` : "期日なし"}
                          </div>
                        )}
                      </td>
                      <td className="md-list-extra">
                        <div className="row" style={{ gap: 4, flexWrap: "wrap" }}>
                          {r.ledgers.map((l) => (
                            <span key={`${l.type}${l.id}`} className={`tag ${l.type === "work" ? "out" : "in"}`}
                                  title={`${l.type === "work" ? "作品台帳" : "発注台帳"}：${l.name}`}>{l.no ?? l.name}</span>
                          ))}
                          {!r.ledgers.length && <span className="faint">—</span>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {rows && !rows.length && (
                  <tr><td colSpan={5} className="faint">{status === "attention"
                    ? "要対応の案件はありません。取引中の案件は「取引中」で見られます。"
                    : "該当する案件はありません。受付箱で受けた依頼がここに入ります。"}</td></tr>
                )}
                {!rows && <tr><td colSpan={5} className="faint">読み込んでいます…</td></tr>}
              </tbody>
            </table>
          </div>
        </div>

        {selected !== undefined && (
          <div className="stack md-detail">
            <DetailBack label="案件台帳" count={rows?.length} onBack={() => setSelected(undefined)} />
            {!detail || detail.id !== selected ? <div className="faint">読み込んでいます…</div> : (
              <MatterPanel key={detail.id} detail={detail} stage={stages[detail.id] ?? null} staff={staff}
                           canWrite={canWrite} onChanged={reload} onError={setError}
                           onOpenWork={onOpenWork} onOpenOrder={onOpenOrder} onOpenDocument={onOpenDocument}
                           onOpenPayment={onOpenPayment} onCompose={onCompose} onOpenClassic={onOpenClassic}
                           onOpenRequest={onOpenRequest} onOpenLedger={onOpenLedger} onGo={onGo}
                           onOpenMatter={(id) => setSelected(id)} />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** 案件の詳細：概要・依頼とやり取り・文書・作業。 */
function MatterPanel({ detail, stage, staff, canWrite, onChanged, onError, onOpenWork, onOpenOrder, onOpenDocument,
  onOpenPayment, onCompose, onOpenClassic, onOpenRequest, onOpenLedger, onGo, onOpenMatter }: {
  detail: Detail; stage: Stage | null; staff: Staff[]; canWrite: boolean;
  onChanged: (msg?: string) => void; onError: (m: string | null) => void;
  onOpenWork?: (id: number) => void; onOpenOrder?: (id: number) => void; onOpenDocument?: (id: number) => void;
  onOpenPayment?: (paymentId: number | null) => void;
  onCompose?: (matterId: number) => void; onOpenClassic?: (matterId: number) => void;
  onOpenRequest?: (requestId: number) => void; onOpenLedger?: (workId: number, partyId: number) => void;
  onGo?: (ctx: TaskCtx) => void; onOpenMatter: (id: number) => void;
}) {
  // 軽微な案件は、開いたら依頼の作業から（旧 デイリータスクの画面と同じ入口）。
  const requestTask = detail.scale === "light" && !detail.mergedIntoId ? detail.tasks.find((t) => t.fromRequest) : undefined;
  const [tab, setTab] = useState<DetailTab>(requestTask ? "tasks" : "overview");
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, msg?: string) => {
    setBusy(true); onError(null);
    try { await fn(); onChanged(msg); } catch (e) { onError((e as Error).message); } finally { setBusy(false); }
  };
  const tabs: Array<[DetailTab, string]> = [["overview", "概要"], ["comms", "依頼・やり取り"], ["docs", "文書"], ["tasks", "作業"]];

  return (
    <div className="panel">
      <div className="panel-hd stack" style={{ gap: 4, alignItems: "stretch" }}>
        <div className="row" style={{ gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <span className="faint code">{noOf(detail)}</span>
          <span className={`tag ${detail.scale === "light" ? "ghost" : "in"}`}>{detail.scale === "light" ? "軽微" : "通常"}</span>
          <span className="faint">{kindOf(detail)}</span>
          <span style={{ flex: 1 }} />
          {onOpenClassic && detail.scale === "full" && (
            <button className="btn btn-sm" onClick={() => onOpenClassic(detail.id)}
                    title="条件・実績・支払・統合・Drive などの詳しい操作">詳しい画面</button>
          )}
        </div>
        <h2 style={{ margin: 0 }}>{detail.title}</h2>
        <div className="row" style={{ gap: 4, flexWrap: "wrap" }}>
          <span className={`tag ${PHASE_TONE[detail.phase]}`} title={PHASE_HINT[detail.phase]}>{PHASE_LABEL[detail.phase]}</span>
          {detail.mark && <span className={`tag ghost ${STATUS_TONE[detail.mark]}`}>{STATUS_LABEL[detail.mark]}</span>}
          {moneyTags(detail.money).map((t) => <span key={t.text} className={`tag ${t.tone}`} title={t.title}>{t.text}</span>)}
        </div>
        {detail.mergedIntoId && (
          <div className="note">統合済みの案件です。<button className="linky" onClick={() => onOpenMatter(detail.mergedIntoId!)}>統合先を開く</button></div>
        )}
        <div className="tabs" style={{ marginTop: 6 }}>
          {tabs.map(([t, label]) => (
            <button key={t} aria-selected={tab === t} onClick={() => setTab(t)}>{label}</button>
          ))}
        </div>
      </div>
      <div className="panel-bd stack" style={{ gap: 14 }}>
        {tab === "overview" && (
          <Overview detail={detail} stage={stage} staff={staff} canWrite={canWrite} busy={busy} run={run}
                    onOpenWork={onOpenWork} onOpenOrder={onOpenOrder} onOpenPayment={onOpenPayment}
                    onCompose={onCompose} onError={onError} />
        )}
        {tab === "comms" && <Comms detail={detail} />}
        {tab === "docs" && (
          <div className="stack" style={{ gap: 6 }}>
            {detail.documents.map((d) => (
              <div key={d.id} className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <button className="linky code" onClick={() => onOpenDocument?.(d.id)}>{d.documentNo ?? `#${d.id}`}</button>
                <span>{d.label ?? "文書"}</span>
                <span className="faint">{d.counterparty ?? ""}</span>
                <span style={{ flex: 1 }} />
                <span className="tag">{d.status === "issued" ? "決定済み" : d.status === "draft" ? "下書き" : d.status}</span>
              </div>
            ))}
            {!detail.documents.length && <div className="faint">この案件で作った文書はまだありません。</div>}
            {onCompose && canWrite && detail.scale === "full" && (
              <div><button className="btn btn-sm primary" onClick={() => onCompose(detail.id)}>文書を作る</button></div>
            )}
          </div>
        )}
        {tab === "tasks" && (
          <>
            {requestTask && (
              <DailyTaskDetail taskId={requestTask.id} canWrite={canWrite} staff={staff}
                onChanged={(m) => onChanged(m)} onError={(m) => onError(m)}
                // 通常の案件にした・既存の案件に統合した：移った先の案件を開く。
                onMoved={(m, matterId) => { onChanged(m); onOpenMatter(matterId); }}
                onOpenMatter={onOpenMatter} onOpenDocument={onOpenDocument} onOpenLedger={onOpenLedger}
                onOpenRequest={onOpenRequest} onGo={onGo ? (ctx) => onGo(ctx) : undefined}
                onOpenOrder={onOpenOrder} onOpenWork={onOpenWork} />
            )}
            <Tasks detail={detail} canWrite={canWrite} busy={busy} run={run} skip={requestTask?.id} />
          </>
        )}
      </div>
    </div>
  );
}

/**
 * 完了になる条件（docs/v3-matter-task-unification.md §12・§13）。案件は台帳から自動で完了する：
 * 案件に繋いだ条件がすべて 支払完了（払い切り・完了扱い）か 期間終了（回が続く支払で、契約期間が終わり、
 * 残りの支払も済んだ）。継続の支払が残るあいだは取引中。
 */
function Completion({ detail }: { detail: Detail }) {
  const c = detail.completion!;
  const n = c.conditions;
  const head = c.outcome === "none"
    ? "案件に繋いだ条件がありません。台帳から完了を決められないので、終わったら状態を「完了」にしてください"
    : c.outcome === "open"
      ? `条件 ${n.total} 本のうち、支払完了 ${n.paid + (n.ended ?? 0)}・継続 ${n.continuing}・未了 ${n.open}。`
        + "未了が無くなれば取引中、すべて支払完了か期間終了で完了します"
      : c.outcome === "continuing"
        ? `回が続く支払 ${n.continuing} 本は、契約期間が終わるまで取引中のまま（回は支払文書処理で回す）。期間が終われば完了します`
        : detail.status === "done"
          ? (c.outcome === "ended" ? "完了（継続の支払は契約期間が終わった）" : "完了（台帳はすべて支払完了）")
          : "台帳はすべて支払完了か期間終了。次の点検（日次・支払を済みにしたとき）で完了になります";
  const rest = n.open + n.continuing;
  return (
    <div className="note" style={{ marginTop: 4 }}>
      <div style={{ fontWeight: 600 }}>完了になる条件 <span className={`tag ${c.outcome === "none" ? "ghost" : OUTCOME_TONE[c.outcome]}`}>{OUTCOME_LABEL[c.outcome]}</span></div>
      <div className="faint">回数の決まった支払はすべて払い切り。継続の支払（期間で決まる・回数無制限）は契約期間が終わり、残りの支払が済むこと。</div>
      <div>{head}</div>
      {c.pending.length > 0 && (
        <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
          {c.pending.map((p) => (
            <li key={p.conditionId}><span className="code">{p.conditionNo ?? `#${p.conditionId}`}</span> {p.name}：<span className="faint">{p.reason}</span></li>
          ))}
          {rest > c.pending.length && <li className="faint">ほか {rest - c.pending.length} 本</li>}
        </ul>
      )}
    </div>
  );
}

/** 段階の帯（受付 → 準備中 → 締結待ち → 取引中 → 完了）。段階は手で変えない。 */
function PhaseBar({ detail }: { detail: Detail }) {
  if (detail.phase === "canceled") return <div className="note">中止した案件です。</div>;
  const list = detail.scale === "light" ? LIGHT_PHASES : FULL_PHASES;
  const at = list.indexOf(detail.phase);
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div style={{ display: "grid", gridTemplateColumns: `repeat(${list.length}, minmax(0, 1fr))`, gap: 6 }}>
        {list.map((p, i) => (
          <div key={p} className="stack" style={{ gap: 4 }} title={PHASE_HINT[p]}>
            <div style={{ height: 6, borderRadius: 3, background: i <= at ? "var(--accent)" : "var(--line, #e5e7eb)" }} />
            <span style={{ fontWeight: i === at ? 700 : 400, color: i === at ? "var(--accent)" : i < at ? undefined : "var(--muted)" }}>
              {PHASE_LABEL[p]}{i === at && p !== "done" ? "（いま）" : ""}
            </span>
          </div>
        ))}
      </div>
      <div className="faint">段階は締結・検収・支払の記録から自動で進みます（支払を取り消せば戻ります）。</div>
    </div>
  );
}

/** お金の見張り（取引中の案件）。支払を済みにするのはお金の画面。ここは見るだけで、札の理由を示す。 */
function MoneyPanel({ money, onOpenPayment }: { money: Money; onOpenPayment?: (paymentId: number | null) => void }) {
  const pays = money.payments ?? [];
  const tile = (label: string, value: string, sub: string, tone?: "danger" | "warn") => (
    <div style={{ border: `1px solid ${tone === "danger" ? "var(--out)" : tone === "warn" ? "var(--warn)" : "var(--line, #e5e7eb)"}`,
                  borderRadius: 8, padding: "8px 10px", minWidth: 0 }}>
      <div className="faint" style={{ fontSize: 12, color: tone === "danger" ? "var(--out)" : tone === "warn" ? "var(--warn)" : undefined }}>{label}</div>
      <div style={{ fontWeight: 700, fontSize: 18 }}>{value}</div>
      <div className="faint" style={{ fontSize: 12 }}>{sub}</div>
    </div>
  );
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="row" style={{ gap: 8, alignItems: "center" }}>
        <div className="faint" style={{ fontWeight: 600 }}>お金の見張り</div>
        <span style={{ flex: 1 }} />
        {onOpenPayment && <button className="btn btn-sm" onClick={() => onOpenPayment(money.overdue.first?.paymentId ?? null)}>お金の画面で開く</button>}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 8 }}>
        {tile("期日超過", yen(money.overdue.amount), money.overdue.count ? `${money.overdue.count} 件` : "なし",
              money.overdue.count ? "danger" : undefined)}
        {tile("検収済み・未払", yen(money.inspectedUnpaid.amount),
              money.inspectedUnpaid.count ? `${money.inspectedUnpaid.count} 本${money.inspectedUnpaid.latestOn ? `・検収 ${md(money.inspectedUnpaid.latestOn)}` : ""}` : "なし",
              money.inspectedUnpaid.count ? "warn" : undefined)}
        {tile("今月の支払", yen(money.thisMonth.amount), money.thisMonth.count ? `${money.thisMonth.count} 件` : "なし")}
        {tile("支払済み", yen(money.paidAmount), money.targetAmount !== null
          ? `回数の決まった分 ${yen(money.finitePaidAmount)}／${yen(money.targetAmount)}` : "回数の決まった支払なし")}
      </div>
      {pays.length > 0 && (
        <div className="tablewrap">
          <table>
            <thead><tr><th>支払</th><th>条件</th><th>金額</th><th>期日</th><th>状態</th></tr></thead>
            <tbody>
              {pays.map((p) => (
                <tr key={p.paymentId}>
                  <td>{onOpenPayment
                    ? <button className="linky code" onClick={() => onOpenPayment(p.paymentId)}>{p.paymentNo ?? `#${p.paymentId}`}</button>
                    : <span className="code">{p.paymentNo ?? `#${p.paymentId}`}</span>}</td>
                  <td>{p.conditions}</td>
                  <td>{yen(p.amount)}</td>
                  <td className={p.overdue ? "danger" : undefined}>{p.dueOn ?? "—"}</td>
                  <td>{p.status === "paid"
                    ? <span className="tag ok">支払済み {md(p.paidOn)}</span>
                    : p.overdue ? <span className="tag danger">期日超過</span>
                      : <span className="tag ghost">{p.status === "approved" ? "承認済み・未払" : "未払"}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {money.inspectedUnpaid.first && (
        <div className="faint">
          検収済み・未払：<span className="code">{money.inspectedUnpaid.first.conditionNo ?? `#${money.inspectedUnpaid.first.conditionId}`}</span>
          {" "}{money.inspectedUnpaid.first.name}（{yen(money.inspectedUnpaid.first.amount)}）。検収書から支払を立てる
        </div>
      )}
      {!pays.length && !money.inspectedUnpaid.count && <div className="faint">この案件の条件に割り当てた支払はまだありません。</div>}
    </div>
  );
}

function Overview({ detail, stage, staff, canWrite, busy, run, onOpenWork, onOpenOrder, onOpenPayment, onCompose, onError }: {
  detail: Detail; stage: Stage | null; staff: Staff[]; canWrite: boolean; busy: boolean;
  run: (fn: () => Promise<unknown>, msg?: string) => Promise<void>;
  onOpenWork?: (id: number) => void; onOpenOrder?: (id: number) => void; onCompose?: (matterId: number) => void;
  onOpenPayment?: (paymentId: number | null) => void;
  onError: (m: string | null) => void;
}) {
  const [blocking, setBlocking] = useState(false);
  const [reason, setReason] = useState("");
  const [linking, setLinking] = useState(false);
  const setStatus = (s: string, blockedReason?: string) =>
    run(() => api.patch(`/matters/${detail.id}/status`, { status: s, blockedReason: blockedReason ?? null }),
        `状態を「${STATUS_LABEL[s]}」にしました`);
  const createOrder = async () => {
    if (!onOpenOrder) return;
    onError(null);
    try {
      const r = await api.post<{ id: number }>("/orders", { title: detail.title, matterId: detail.id });
      onOpenOrder(r.id);
    } catch (e) { onError((e as Error).message); }
  };
  const works = detail.ledgers.filter((l) => l.type === "work");
  const orders = detail.ledgers.filter((l) => l.type === "order");

  return (
    <>
      <PhaseBar detail={detail} />
      {detail.scale === "full" && detail.money && (detail.phase === "trading" || (detail.money.payments ?? []).length > 0) && (
        <MoneyPanel money={detail.money} onOpenPayment={onOpenPayment} />
      )}
      <div className="stack" style={{ gap: 6 }}>
        <div className="faint" style={{ fontWeight: 600 }}>{stage ? SOURCE_LABEL[stage.source] : "工程"}</div>
        {!stage && <span className="faint">読み込んでいます…</span>}
        {stage && (
          <div className="row" style={{ gap: 4, flexWrap: "wrap" }}>
            {stage.steps.map((s, i) => (
              <span key={`${s.name}${i}`} className={`tag ${s.done ? "ok" : s.current ? "accent" : "ghost"}`} title={s.detail}>
                {s.done ? "✓ " : ""}{s.name}
              </span>
            ))}
          </div>
        )}
      </div>
      {/* 完了した案件（台帳から決まった完了を含む）には「次にやること」を出さない。 */}
      {stage?.next && detail.status !== "done" && detail.status !== "canceled" && detail.phase !== "trading" && (
        <div className="note">
          <div style={{ fontWeight: 600 }}>次にやること</div>
          <div>{stage.next}</div>
        </div>
      )}

      <div className="stack" style={{ gap: 8 }}>
        <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span className="faint" style={{ width: 48 }}>状態</span>
          <div className="chips">
            {SETTABLE.map((s) => (
              <button key={s} className="chip" aria-pressed={detail.status === s} disabled={!canWrite || busy}
                      onClick={() => {
                        if (detail.status === s) return;
                        if (s === "blocked") { setBlocking(true); return; }
                        void setStatus(s);
                      }}>{STATUS_LABEL[s]}</button>
            ))}
          </div>
        </div>
        {detail.status === "blocked" && detail.blockedReason && <div className="faint">停滞の理由：{detail.blockedReason}</div>}
        {blocking && (
          <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
            <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="停滞の理由（必須）"
                   aria-label="停滞の理由" style={{ flex: 1, minWidth: 200 }} />
            <button className="btn btn-sm primary" disabled={!reason.trim() || busy}
                    onClick={() => { setBlocking(false); void setStatus("blocked", reason.trim()); setReason(""); }}>停滞にする</button>
            <button className="btn btn-sm" onClick={() => setBlocking(false)}>やめる</button>
          </div>
        )}
        <div className="row" style={{ gap: 8, alignItems: "center" }}>
          <span className="faint" style={{ width: 48 }}>担当</span>
          <div style={{ width: 240 }}>
            <SearchSelect value={detail.ownerStaffId ? String(detail.ownerStaffId) : ""} options={staffOptions(staff)}
                          valueLabel={detail.ownerName} placeholder="氏名・部署で探す" disabled={!canWrite || busy}
                          onChange={(v) => v && Number(v) !== detail.ownerStaffId &&
                            run(() => api.patch(`/matters/${detail.id}/owner`, { ownerStaffId: Number(v) }), "担当を替えました")} />
          </div>
          <span className="faint">期日 {detail.dueOn ?? "なし"}</span>
        </div>
      </div>

      <div className="stack" style={{ gap: 8 }}>
        <div className="faint" style={{ fontWeight: 600 }}>関係する台帳</div>
        {[...works, ...orders].map((l) => (
          <button key={`${l.type}${l.id}`} className="ledger-card"
                  style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 2, textAlign: "left",
                           border: "1px solid var(--line, #e5e7eb)", borderRadius: 10, padding: "10px 12px", background: "transparent" }}
                  onClick={() => (l.type === "work" ? onOpenWork?.(l.id) : onOpenOrder?.(l.id))}>
            <span className="row" style={{ gap: 8, alignItems: "center" }}>
              <span className={`tag ${l.type === "work" ? "out" : "in"}`}>{l.type === "work" ? "作品台帳" : "発注台帳"}</span>
              <span className="faint code">{l.no ?? ""}</span>
              {l.outcome && <span className={`tag ${OUTCOME_TONE[l.outcome]}`}>{OUTCOME_LABEL[l.outcome]}</span>}
            </span>
            <span style={{ fontWeight: 600 }}>{l.name}</span>
            <span className="faint">開く →</span>
          </button>
        ))}
        {!detail.ledgers.length && <div className="faint">まだ台帳に繋いでいません。</div>}
        {detail.scale === "full" && detail.completion && <Completion detail={detail} />}
        {canWrite && (
          <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            {linking ? (
              <div style={{ width: 280 }}>
                <SearchSelect value="" search={searchWorks} placeholder="作品名・作品コードで探す" autoFocus
                              onChange={(v) => {
                                setLinking(false);
                                if (v) void run(() => api.post(`/matters/${detail.id}/works`, { workId: Number(v) }), "作品台帳を繋ぎました");
                              }} />
              </div>
            ) : (
              <button className="btn btn-sm" disabled={busy} onClick={() => setLinking(true)}>＋ 作品台帳を繋ぐ</button>
            )}
            {onOpenOrder && <button className="btn btn-sm" disabled={busy} onClick={() => void createOrder()}>＋ 発注台帳を作る</button>}
            {onCompose && detail.scale === "full" && (
              <button className="btn btn-sm primary" onClick={() => onCompose(detail.id)}>文書を作る</button>
            )}
          </div>
        )}
      </div>

      {canWrite && (
        <div className="row" style={{ gap: 8, alignItems: "center", borderTop: "1px solid var(--line, #e5e7eb)", paddingTop: 12 }}>
          <button className="btn btn-sm" disabled={busy}
                  onClick={() => void run(() => api.patch(`/matters/${detail.id}/scale`, { scale: detail.scale === "light" ? "full" : "light" }),
                                          detail.scale === "light" ? "通常の案件にしました" : "軽微な案件にしました")}>
            {detail.scale === "light" ? "通常にする" : "軽微にする"}
          </button>
          <span className="faint">行も番号も変わりません</span>
        </div>
      )}
    </>
  );
}

function Comms({ detail }: { detail: Detail }) {
  const [items, setItems] = useState<Communication[] | null>(null);
  useEffect(() => {
    let live = true;
    api.get<{ communications: Communication[] }>(`/matters/${detail.id}/communications`)
      .then((r) => live && setItems(r.communications)).catch(() => live && setItems([]));
    return () => { live = false; };
  }, [detail.id]);
  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="stack" style={{ gap: 4 }}>
        <div className="faint" style={{ fontWeight: 600 }}>繋がった依頼</div>
        {detail.requests.map((r) => (
          <div key={r.id}>
            <span className="code">{r.requestNo ?? `#${r.id}`}</span>
            <span className="faint">（{r.source === "slack" ? "Slack /法務依頼" : r.source === "email" ? "メール" : r.source === "backlog" ? "Backlog" : "手入力"}）</span>
            {r.requesterName && <span>　依頼者：{r.requesterName}</span>}
            {r.backlogIssueKey && <span className="faint">　{r.backlogIssueKey}</span>}
          </div>
        ))}
        {!detail.requests.length && <div className="faint">受付箱を通っていない案件です。</div>}
      </div>
      <div className="stack" style={{ gap: 6 }}>
        <div className="faint" style={{ fontWeight: 600 }}>やり取り</div>
        {!items && <span className="faint">読み込んでいます…</span>}
        {(items ?? []).map((c) => (
          <div key={c.id} className="row" style={{ gap: 10, alignItems: "baseline" }}>
            <span className="faint" style={{ width: 80, flex: "0 0 auto" }}>{when(c.occurredAt)}</span>
            <span className="tag ghost" style={{ flex: "0 0 auto" }}>{CHANNEL_LABEL[c.channel] ?? c.channel}</span>
            <span style={{ minWidth: 0 }}>{c.subject ?? (c.body ?? "").split("\n")[0].slice(0, 120)}</span>
          </div>
        ))}
        {items && !items.length && <div className="faint">やり取りの記録はまだありません。</div>}
      </div>
    </div>
  );
}

function Tasks({ detail, canWrite, busy, run, skip }: {
  detail: Detail; canWrite: boolean; busy: boolean;
  run: (fn: () => Promise<unknown>, msg?: string) => Promise<void>;
  /** 上に開いて出している依頼の作業（一覧では重ねない）。 */
  skip?: number;
}) {
  const [title, setTitle] = useState("");
  return (
    <div className="stack" style={{ gap: 6 }}>
      {skip !== undefined && <h3 style={{ margin: "8px 0 0" }}>ほかの作業</h3>}
      {detail.tasks.filter((t) => t.id !== skip).map((t) => (
        <div key={t.id} className="row" style={{ gap: 10, alignItems: "center", minHeight: 36 }}>
          <input type="checkbox" checked={t.status === "done"} disabled={!canWrite || busy}
                 aria-label={`${t.title} を完了にする`}
                 onChange={(e) => void run(() => api.patch(`/tasks/${t.id}`, { status: e.target.checked ? "done" : "doing" }))} />
          <span style={{ flex: 1 }}>{t.title}</span>
          <span className="faint">{TASK_LABEL[t.status] ?? t.status}{t.assigneeName ? `・${t.assigneeName}` : ""}{t.dueOn ? `・${t.dueOn}` : ""}</span>
        </div>
      ))}
      {!detail.tasks.some((t) => t.id !== skip) && <div className="faint">{skip !== undefined ? "ほかの作業はありません。" : "作業はまだありません。"}</div>}
      {canWrite && (
        <div className="row" style={{ gap: 6 }}>
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="作業を足す" aria-label="足す作業"
                 style={{ flex: 1 }} />
          <button className="btn btn-sm" disabled={!title.trim() || busy}
                  onClick={() => { const v = title.trim(); setTitle(""); void run(() => api.post(`/matters/${detail.id}/tasks`, { title: v }), "作業を足しました"); }}>
            足す
          </button>
        </div>
      )}
    </div>
  );
}
