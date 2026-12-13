import { useEffect, useState } from "react";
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
 */

type StatusTab = "todo" | "open" | "waiting" | "blocked" | "late" | "done" | "continuing";
type Scale = "light" | "full";
type DetailTab = "overview" | "comms" | "docs" | "tasks";

type Outcome = "paid" | "continuing" | "open";
interface LedgerRef { type: "work" | "order"; id: number; no: string | null; name: string; state: string | null; outcome?: Outcome | null }
interface Row {
  id: number; matterNo: string | null; requestNo: string | null; title: string; kind: string; scale: Scale;
  purpose: string | null; status: string; blockedReason: string | null; dueOn: string | null; overdue: boolean;
  ownerStaffId: number | null; ownerName: string | null; party: string | null; doneAt: string | null;
  /** 台帳から決まって完了した根拠。人が完了にした案件は null。 */
  settlement: "paid" | "continuing" | null;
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
    conditions: { total: number; paid: number; continuing: number; open: number };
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
const OUTCOME_LABEL: Record<Outcome | "none", string> = { paid: "支払完了", continuing: "継続", open: "進行中", none: "条件なし" };
const OUTCOME_TONE: Record<Outcome, string> = { paid: "ok", continuing: "accent", open: "ghost" };
/** 状態の札。台帳から決まった完了は根拠も出す（完了・継続）。 */
const statusText = (r: Row) =>
  r.status === "done" && r.settlement === "continuing" ? "完了・継続" : STATUS_LABEL[r.status] ?? r.status;
const PURPOSE_LABEL: Record<string, string> = { inspection: "検収書", royalty: "計算書", template: "定型文書", other: "その他" };
const KIND_LABEL: Record<string, string> = { work: "作品", outsourcing: "業務", single: "その他" };
const SOURCE_LABEL: Record<Stage["source"], string> = {
  order: "工程（発注台帳から導く）", purpose: "工程（依頼の種別から導く）", matter: "工程（案件の種類から導く）"
};
const TASK_LABEL: Record<string, string> = { todo: "未着手", doing: "作業中", blocked: "待ち", done: "完了" };
const CHANNEL_LABEL: Record<string, string> = { slack: "Slack", email: "メール", cloudsign: "CloudSign", drive: "Drive", note: "メモ" };
const CARDS: Array<[StatusTab, string]> = [
  ["todo", "未着手"], ["open", "作業中"], ["waiting", "待ち"], ["blocked", "停滞"], ["late", "期限切れ"], ["done", "この 7 日の完了"],
  ["continuing", "継続"]
];
const SETTABLE = ["todo", "open", "waiting", "blocked", "done"] as const;

const kindOf = (r: Row) => (r.scale === "light" ? PURPOSE_LABEL[r.purpose ?? "other"] ?? "その他" : KIND_LABEL[r.kind] ?? r.kind);
const noOf = (r: Row) => r.matterNo ?? r.requestNo ?? `#${r.id}`;
const when = (iso: string | null) => (iso ? iso.slice(5, 16).replace("T", " ").replace("-", "/") : "—");

export function MatterLedger({ initialId, initialScale, onSelectId, onOpenWork, onOpenOrder, onOpenDocument, onCompose, onOpenClassic,
  onOpenRequest, onOpenLedger, onGo }: {
  initialId?: number;
  /** 一覧の大きさの絞り込みの初期値（ホームの「軽微な案件」・旧 デイリータスクの URL から来たら軽微）。 */
  initialScale?: Scale | null;
  onSelectId?: (id: number | undefined) => void;
  onOpenWork?: (workId: number) => void;
  onOpenOrder?: (orderId: number) => void;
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
  const [status, setStatus] = useState<StatusTab | null>(null);
  const [scale, setScale] = useState<Scale | null>(initialScale ?? null);
  const [owner, setOwner] = useState<number | "">("");
  const [q, setQ] = useState("");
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
          依頼から完了まで追う一覧です。受付箱で受けた依頼は、軽微でも通常でもここに 1 行で載ります。
          中身（権利・条件・発注書・支払）は作品台帳・発注台帳で進めます。各行の「関係する台帳」から開いてください。
        </p>
      </header>

      {error && <div className="alert">{error}</div>}
      {notice && <div className="note ok">{notice}</div>}

      <div className="tiles">
        {CARDS.map(([key, label]) => (
          <button key={key} className={`tile${key === "late" && counts?.late ? " alert" : ""}`}
                  aria-pressed={status === key}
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
                <tr><th>件名</th><th>担当・期日</th><th>状態</th><th>工程（いまの段）</th><th className="md-list-extra">関係する台帳</th></tr>
              </thead>
              <tbody>
                {(rows ?? []).map((r) => {
                  const st = stages[r.id];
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
                        <div>{r.ownerName ?? "未定"}</div>
                        <div className={r.overdue ? "danger" : "faint"}>{r.dueOn ? `期日 ${r.dueOn}${r.overdue ? "（過ぎた）" : ""}` : "期日なし"}</div>
                      </td>
                      <td><span className={`tag ${STATUS_TONE[r.status] ?? ""}`}
                                title={r.blockedReason ?? (r.settlement === "continuing" ? "台帳はすべて支払完了か継続。回が続く支払は支払文書処理で回す" : undefined)}>{statusText(r)}</span></td>
                      <td className="faint">{st ? (st.current ?? "済") : "…"}</td>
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
                  <tr><td colSpan={5} className="faint">該当する案件はありません。受付箱で受けた依頼がここに入ります。</td></tr>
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
                           onCompose={onCompose} onOpenClassic={onOpenClassic}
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
  onCompose, onOpenClassic, onOpenRequest, onOpenLedger, onGo, onOpenMatter }: {
  detail: Detail; stage: Stage | null; staff: Staff[]; canWrite: boolean;
  onChanged: (msg?: string) => void; onError: (m: string | null) => void;
  onOpenWork?: (id: number) => void; onOpenOrder?: (id: number) => void; onOpenDocument?: (id: number) => void;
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
                    onOpenWork={onOpenWork} onOpenOrder={onOpenOrder} onCompose={onCompose} onError={onError} />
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
 * 完了の条件（docs/v3-matter-task-unification.md §12）。案件は台帳から自動で完了する：
 * 案件に繋いだ条件がすべて 支払完了（払い切り・完了扱い）か 継続（回が続く支払で、契約を締結済み）。
 */
function Completion({ detail }: { detail: Detail }) {
  const c = detail.completion!;
  const n = c.conditions;
  const head = c.outcome === "none"
    ? "案件に繋いだ条件がありません。台帳から完了を決められないので、終わったら状態を「完了」にしてください"
    : c.outcome === "open"
      ? `条件 ${n.total} 本のうち、支払完了 ${n.paid}・継続 ${n.continuing}・未了 ${n.open}。未了が無くなれば自動で完了します`
      : detail.status === "done"
        ? (c.outcome === "continuing"
            ? `完了（継続）。回が続く支払 ${n.continuing} 本は支払文書処理で回します`
            : "完了（台帳はすべて支払完了）")
        : `台帳はすべて${c.outcome === "continuing" ? "支払完了か継続" : "支払完了"}。次の点検（日次・支払を済みにしたとき）で完了になります`;
  return (
    <div className="note" style={{ marginTop: 4 }}>
      <div style={{ fontWeight: 600 }}>完了の条件 <span className={`tag ${c.outcome === "none" ? "ghost" : OUTCOME_TONE[c.outcome]}`}>{OUTCOME_LABEL[c.outcome]}</span></div>
      <div className="faint">発注は支払完了で、回が続く支払（期間で決まる・回数無制限）は契約の締結か発注書の発行で「継続」。作品は案件の条件がすべて支払完了か継続で完了。</div>
      <div>{head}</div>
      {c.pending.length > 0 && (
        <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
          {c.pending.map((p) => (
            <li key={p.conditionId}><span className="code">{p.conditionNo ?? `#${p.conditionId}`}</span> {p.name}：<span className="faint">{p.reason}</span></li>
          ))}
          {n.open > c.pending.length && <li className="faint">ほか {n.open - c.pending.length} 本</li>}
        </ul>
      )}
    </div>
  );
}

function Overview({ detail, stage, staff, canWrite, busy, run, onOpenWork, onOpenOrder, onCompose, onError }: {
  detail: Detail; stage: Stage | null; staff: Staff[]; canWrite: boolean; busy: boolean;
  run: (fn: () => Promise<unknown>, msg?: string) => Promise<void>;
  onOpenWork?: (id: number) => void; onOpenOrder?: (id: number) => void; onCompose?: (matterId: number) => void;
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
      {stage?.next && detail.status !== "done" && detail.status !== "canceled" && (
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
