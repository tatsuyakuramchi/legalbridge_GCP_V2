import { useEffect, useState } from "react";
import { isInProgress, loadWorkbenchState, workbenchProgressLabel } from "./WorkbenchWorkspace.js";
import { api, ApiError } from "./api.js";
import { UploadsPanel } from "./UploadsPanel.js";
import { RoundPicker, roundTargets } from "./RoundPicker.js";
import { StatusTag } from "./labels.js";
import { SearchSelect, staffOptions, type SearchOption } from "./SearchSelect.js";
import { DocumentImport } from "./DocumentImport.js";
import { LedgerHub, type HubOrder } from "./LedgerHub.js";

/**
 * 軽微な案件の作業（旧 デイリータスク。docs/v3-request-inbox.md §10・A-064、docs/v3-matter-task-unification.md §11.3）。
 *
 * 受付箱で「軽微」にした依頼の作業。一覧は案件台帳（MatterLedger。軽微で絞る）に移し、ここには
 * 案件台帳の詳細の「作業」タブに出す詳細だけを置く。文書の用意は作業テーブル（WorkbenchWorkspace）で
 * する。進み具合（受付→作成→送付→支払予定→支払）は文書と支払から自動で出し、支払まで済めば自動で
 * 完了になる。思ったより大きくなったら「案件に移す」。
 */

/** 進めている作業。作品・条件明細の画面へ移るときに App に渡し、そこで作った文書を作業に繋ぐ。 */
export interface TaskCtx { requestId: number; requestNo: string | null; taskId: number; title: string }
/** 作業テーブル（要る文書を決める → 作る・登録する → まとめ）。この作業の文脈で開く。行き先はこれ 1 つ。 */
export type GoTarget = { kind: "workbench" };
type Status = "todo" | "doing" | "blocked" | "done";
const STATUSES: Status[] = ["todo", "doing", "blocked", "done"];
const STATUS_LABEL: Record<Status, string> = { todo: "未着手", doing: "作業中", blocked: "待ち", done: "完了" };
const when = (iso: string | null) => (iso ? iso.slice(5, 16).replace("T", " ").replace("-", "/") : "—");

interface Stage { key: string; label: string; done: boolean; at: string | null; detail: string }
export interface Progress {
  stages: Stage[]; current: Stage | null; complete: boolean;
  documents: Array<{ id: number; documentNo: string | null; status: string; pinned: boolean }>;
  payments: Array<{ id: number; paymentNo: string | null; status: string; dueOn: string | null; paidOn: string | null }>;
}
interface Task {
  id: number; title: string; status: Status; purpose: string; purposeLabel: string;
  assigneeStaffId: number | null; assigneeName: string | null; dueOn: string | null; overdue: boolean;
  doneAt: string | null; createdAt: string;
  memo: string | null;
  request: { id: number; requestNo: string | null; source: string; targetDocNo: string | null;
             counterpartyName: string | null; requesterName: string | null; hasUnseenUpdate: boolean };
  progress: Progress | null;
}
interface Counts { todo: number; doing: number; wait: number; late: number; done: number; open: number }
interface Detail {
  task: Task;
  request: { id: number; requestNo: string | null; title: string; detail: string | null; purpose: string | null;
             targetDocNo: string | null; requesterName: string | null; requesterSlackId: string | null; requesterEmail: string | null;
             counterpartyName: string | null; kind: string | null; handledAt: string | null };
  matterCandidates: Array<{ id: number; matterNo: string | null; title: string; status: string; why: string }>;
  conditions: Array<{ id: number; conditionNo: string | null; name: string;
                      workId: number | null; workTitle: string | null; partyId: number | null }>;
  replies: Array<{ at: string; user: string; text: string }>;
  rounds: Array<{ kind: "schedule" | "event"; targetId: number; label: string | null; closeOn: string | null;
                  payOn: string | null; conditionId: number; usageType: string | null;
                  workId: number | null; workTitle: string | null; partyId: number | null; partyName: string | null }>;
  ledgers: Array<{ partyId: number; partyName: string; workId: number; workTitle: string }>;
  /** 作業の条件が載っている発注台帳（発注書の案件管理）。 */
  orders?: HubOrder[];
  /** まだどの発注台帳にも載っていない条件。 */
  freeConditionIds?: number[];
}
interface Staff { id: number; name: string; department?: string | null; status?: string }
interface MatterHit { id: number; matterNo: string | null; title: string; status: string }
const KIND_LABEL: Record<string, string> = { outsourcing: "業務委託・発注", work: "作品の権利", single: "その他の相談" };

/** 繋ぐ文書を探す。文書番号・件名・取引先名・条件明細（番号・名前）のどれでも当たる。無効にした文書は出さない。 */
const searchDocuments = async (q: string): Promise<SearchOption[]> => {
  const r = await api.get<{ documents: Array<{ id: number; documentNo: string | null; templateLabel: string | null; title: string | null;
                                              counterparty: string | null; status: string; phase: string;
                                              conditions: Array<{ conditionNo: string | null }> }> }>(
    `/documents?q=${encodeURIComponent(q)}`);
  const phase: Record<string, string> = { draft: "下書き", decided: "決定済み", sent: "送信済み", superseded: "訂正版あり" };
  return r.documents.filter((d) => d.status !== "void").slice(0, 20).map((d) => ({
    value: String(d.id),
    label: `${d.documentNo ?? `#${d.id}`}　${d.title ?? d.templateLabel ?? ""}`,
    hint: [d.counterparty, d.conditions.map((c) => c.conditionNo).filter(Boolean).join("・"), phase[d.phase] ?? d.phase]
      .filter(Boolean).join(" · ")
  }));
};

/**
 * 軽微な案件の作業の詳細（案件台帳の詳細の「作業」タブに出す）。依頼の作業の状態・担当・期日、
 * 進み具合、依頼に繋いだ条件・回・文書、依頼者からの返信、作業テーブルへの入口、台帳への入口、
 * 案件に移す、添付。以前の「デイリータスク」の画面の詳細と同じもの。
 */
export function DailyTaskDetail(
  { taskId, canWrite, staff, onChanged, onMoved, onError, onOpenMatter, onOpenDocument, onOpenLedger, onOpenRequest, onGo,
    onOpenOrder, onOpenWork }: {
    taskId: number; canWrite: boolean; staff: Staff[];
    /** 作業を変えた（案件台帳の行も合わせて読み直す）。 */
    onChanged: (message: string) => void;
    /** 案件に移した（通常にした・既存の案件に統合した）。 */
    onMoved: (message: string, matterId: number) => void;
    onError: (message: string) => void;
    onOpenMatter?: (matterId: number) => void;
    /** 依頼の条件を載せた状態で文書の画面へ移る（作った文書は依頼に繋がる）。 */
    onOpenDocument?: (documentId: number) => void;
    /** 計算書の依頼を、支払文書の「作家の報告と計算書」で開く。 */
    onOpenLedger?: (workId: number, partyId: number) => void;
    /** 元の依頼を受付箱で開く。 */
    onOpenRequest?: (requestId: number) => void;
    /** 作業テーブルへ、この作業を持ったまま移る（そこで作った文書が作業に繋がる）。 */
    onGo?: (ctx: TaskCtx, target: GoTarget) => void;
    onOpenOrder?: (orderId: number) => void;
    onOpenWork?: (workId: number) => void;
  }
) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    api.get<Detail>(`/tasks/${taskId}`).then((d) => live && setDetail(d))
      .catch((e: ApiError) => live && onError(e.message));
    return () => { live = false; };
  }, [taskId, version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!detail) return <div className="faint">読み込んでいます…</div>;
  const h = hubOf(detail);
  return (
    <div className="stack" style={{ gap: 12 }}>
      <TaskPanel detail={detail} canWrite={canWrite} staff={staff}
                 onChanged={(msg) => { setVersion((v) => v + 1); onChanged(msg); }} onError={onError}
                 onOpenDocument={onOpenDocument} onOpenLedger={onOpenLedger}
                 onOpenRequest={onOpenRequest} onGo={onGo} />
      <LedgerHub orders={h.orders} works={h.works} conditionIds={h.conditionIds}
                 defaultTitle={detail.request.title || detail.task.title} canWrite={canWrite}
                 onOpenOrder={onOpenOrder} onOpenWork={onOpenWork}
                 onError={(m) => m && onError(m)} />
      <MovePanel detail={detail} canWrite={canWrite} staff={staff}
                 onMoved={onMoved} onError={onError} onOpenMatter={onOpenMatter} />
      <UploadsPanel target="intake" id={detail.request.id} canWrite={canWrite} />
    </div>
  );
}

/** 工程の帯。済んだ段・いまの段・まだの段を並べる。 */
export function StageBar({ progress, compact = false }: { progress: Progress | null; compact?: boolean }) {
  if (!progress) return <span className="faint">—</span>;
  if (compact) {
    return progress.complete
      ? <span className="tag ok">すべて済み</span>
      : <span title={progress.current?.detail ?? ""}>
          <span className="tag accent">{progress.current?.label ?? "—"}</span>
          <span className="faint" style={{ marginLeft: 6 }}>
            {progress.stages.filter((s) => s.done).length}/{progress.stages.length}
          </span>
        </span>;
  }
  return (
    <div className="row" style={{ gap: 4, flexWrap: "wrap" }}>
      {progress.stages.map((s, i) => (
        <span key={s.key} className="row" style={{ gap: 4 }}>
          {i > 0 && <span className="faint">→</span>}
          <span className={`tag ${s.done ? "ok" : progress.current?.key === s.key ? "accent" : "ghost"}`}
                title={s.detail}>
            {s.done ? "✓ " : ""}{s.label}
          </span>
        </span>
      ))}
    </div>
  );
}

/** 状態の切替。案件の作業タブでも同じものを使う。 */
export function StatusPicker(
  { value, disabled, onPick }: { value: string; disabled?: boolean; onPick: (status: Status) => void }
) {
  return (
    <div className="chips">
      {STATUSES.map((s) => (
        <button key={s} className="chip" aria-pressed={value === s} disabled={disabled}
                onClick={() => value !== s && onPick(s)}>{STATUS_LABEL[s]}</button>
      ))}
    </div>
  );
}

/** 作業の詳細。状態・担当・期日、進み具合、条件・回・文書、依頼者からの返信。 */
function TaskPanel(
  { detail, canWrite, staff, onChanged, onError, onOpenDocument, onOpenLedger, onOpenRequest, onGo }: {
    detail: Detail; canWrite: boolean; staff: Staff[];
    onChanged: (message: string) => void;
    onError: (message: string) => void;
    onOpenDocument?: (documentId: number) => void;
    onOpenLedger?: (workId: number, partyId: number) => void;
    onOpenRequest?: (requestId: number) => void;
    onGo?: (ctx: TaskCtx, target: GoTarget) => void;
  }
) {
  const t = detail.task;
  const r = detail.request;
  const p = t.progress;
  const payment = t.purpose === "inspection" || t.purpose === "royalty";
  const label = t.purposeLabel;
  const [assignee, setAssignee] = useState<number | "">(t.assigneeStaffId ?? "");
  const [dueOn, setDueOn] = useState(t.dueOn ?? "");
  const [title, setTitle] = useState(t.title);
  const [requesterEmail, setRequesterEmail] = useState(r.requesterEmail ?? "");
  /** メモ。保存した値と違うあいだだけ「保存」を出す。 */
  const [memo, setMemo] = useState(t.memo ?? "");
  const [memoSavedAt, setMemoSavedAt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setAssignee(t.assigneeStaffId ?? ""); setDueOn(t.dueOn ?? ""); setTitle(t.title); setRequesterEmail(r.requesterEmail ?? "");
  }, [t.id, t.assigneeStaffId, t.dueOn, t.title, r.requesterEmail]);
  useEffect(() => { setMemo(t.memo ?? ""); setMemoSavedAt(null); }, [t.id, t.memo]);
  const memoDirty = memo.trim() !== (t.memo ?? "").trim();
  /**
   * 文書の作り方の入口。作業の種類で既定を変える：定型文書はひな形、その他は外で作った文書
   * （相手方の契約書・NDA・覚書など）を登録して送る。以前は業務委託とライセンスの入口が
   * 主役に見え、それ以外の文書をどこから登録して送るのか分からなかった。
   */
  const dirty = assignee !== (t.assigneeStaffId ?? "") || dueOn !== (t.dueOn ?? "")
    || title.trim() !== t.title || requesterEmail.trim() !== (r.requesterEmail ?? "");

  const call = async (fn: () => Promise<unknown>, message: string) => {
    setBusy(true);
    try { await fn(); onChanged(message); }
    catch (e) { onError((e as ApiError).message); }
    finally { setBusy(false); }
  };
  const patch = (body: unknown) => api.patch(`/tasks/${t.id}`, body);
  const post = (path: string, body: unknown) => api.post(`/intake/${r.id}/${path}`, body);

  return (
    <div className="panel">
      <div className="panel-hd">
        <h2>{t.title}</h2>
        <span className="tag in">{label}</span>
        <StatusTag kind="task" value={t.status} />
        {t.overdue && <span className="tag warn">期日超過</span>}
        {onOpenRequest && (
          <button className="linky code" style={{ marginLeft: "auto" }} onClick={() => onOpenRequest(r.id)}>
            依頼 {r.requestNo ?? `#${r.id}`}
          </button>
        )}
      </div>
      <div className="panel-bd stack">
        <div className="faint">
          依頼者 {r.requesterName ?? "—"}　相手先 {t.request.counterpartyName ?? "—"}
          {t.request.targetDocNo ? <>　対象 <span className="code">{t.request.targetDocNo}</span></> : null}
        </div>
        {r.detail && <pre className="locked" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{r.detail}</pre>}

        <div className="stack" style={{ gap: 4 }}>
          <b>メモ<span className="faint" style={{ marginLeft: 8 }}>途中経過・相手とのやり取り・次にやることの覚え。一覧にも先頭の行が出ます</span></b>
          <textarea rows={memo.split("\n").length > 3 ? Math.min(12, memo.split("\n").length + 1) : 3}
                    value={memo} disabled={!canWrite || busy}
                    placeholder="例：10/8 相手に NDA の文案を送付。10/15 までに返事をもらう"
                    onChange={(e) => setMemo(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && memoDirty && canWrite) {
                        void call(() => patch({ memo: memo.trim() || null }), "メモを保存しました").then(() => setMemoSavedAt(new Date().toLocaleTimeString("ja-JP")));
                      }
                    }} />
          <div className="row" style={{ gap: 8 }}>
            {canWrite && memoDirty && (
              <button className="btn btn-sm primary" disabled={busy}
                      onClick={() => void call(() => patch({ memo: memo.trim() || null }), "メモを保存しました").then(() => setMemoSavedAt(new Date().toLocaleTimeString("ja-JP")))}>
                メモを保存
              </button>
            )}
            <span className="faint">{memoDirty ? "保存していないメモがあります（Ctrl+Enter でも保存）" : memoSavedAt ? `保存しました（${memoSavedAt}）` : t.memo ? "保存済み" : ""}</span>
          </div>
        </div>

        <div className="stack" style={{ gap: 4 }}>
          <b>状態</b>
          <StatusPicker value={t.status} disabled={!canWrite || busy}
                        onPick={(s) => call(() => patch({ status: s }), `${STATUS_LABEL[s]}にしました`)} />
          <span className="faint">
            {payment ? "支払が記録されると自動で「完了」になります。支払の記録が V3 に無いときは手で完了にしてください。"
              : "文書を送って終わったら「完了」にしてください（自動では完了になりません）。"}
          </span>
        </div>

        <div className="form-grid">
          <label className="field"><span>件名</span>
            <input value={title} disabled={!canWrite || busy} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="field"><span>依頼者のメール</span>
            <input type="email" value={requesterEmail} disabled={!canWrite || busy} placeholder="例：tanaka@example.co.jp"
                   onChange={(e) => setRequesterEmail(e.target.value)} />
          </label>
          <label className="field"><span>担当</span>
            <SearchSelect value={assignee === "" ? "" : String(assignee)} options={staffOptions(staff)}
                          disabled={!canWrite || busy} emptyLabel="未定" valueLabel="未定" placeholder="氏名・部署で探す"
                          onChange={(v) => setAssignee(v ? Number(v) : "")} />
          </label>
          <label className="field"><span>期日</span>
            <input type="date" value={dueOn} disabled={!canWrite || busy} onChange={(e) => setDueOn(e.target.value)} />
          </label>
        </div>
        <span className="faint">
          文書を送るメールの下書きは、ここから埋まります：宛先＝依頼者のメール（無ければ Slack の ID から社員を引く）、cc＝担当、
          本文の案件番号・案件名＝依頼番号・件名。
        </span>
        {canWrite && dirty && (
          <div>
            <button className="btn btn-sm" disabled={busy || !title.trim()}
                    onClick={() => call(() => patch({ title: title.trim(), requesterEmail: requesterEmail.trim() || null,
                                                      assigneeStaffId: assignee || null, dueOn: dueOn || null }),
                                        "件名・依頼者・担当・期日を保存しました")}>保存</button>
          </div>
        )}

        <div className="stack" style={{ gap: 4 }}>
          <b>進み具合<span className="faint" style={{ marginLeft: 8 }}>文書・支払から自動で判定</span></b>
          <StageBar progress={p} />
          {p && (
            <div className="stack" style={{ gap: 2 }}>
              {p.stages.map((s) => (
                <div key={s.key} className="faint">
                  {s.done ? "✓" : "・"} {s.label}：{s.detail || "—"}{s.at ? `（${when(s.at)}）` : ""}
                </div>
              ))}
            </div>
          )}
        </div>

        {(detail.conditions.length > 0 || t.purpose === "royalty") && (
          <div className="stack" style={{ gap: 4 }}>
            <b>対象の条件</b>
            {detail.conditions.map((c) => (
              <div key={c.id}><span className="code">{c.conditionNo ?? `#${c.id}`}</span> {c.name}</div>
            ))}
            {t.purpose === "royalty" && (
              <div className="stack" style={{ gap: 6 }}>
                <b>作家・作品と回</b>
                {detail.ledgers.map((l) => (
                  <div key={`${l.partyId}:${l.workId}`} className="stack" style={{ gap: 2 }}>
                    <span className="row" style={{ gap: 6 }}>
                      <span>{l.partyName} × {l.workTitle}</span>
                      {onOpenLedger && (
                        <button className="btn btn-sm" onClick={() => onOpenLedger(l.workId, l.partyId)}>支払文書で開く（作家の報告と計算書）</button>
                      )}
                    </span>
                    {(() => {
                      // 1つの回は条件の数だけ予定明細の行を持つ。支払日（製造は実績）ごとに1行にまとめる。
                      const groups = new Map<string, Detail["rounds"]>();
                      for (const x of detail.rounds.filter((y) => y.partyId === l.partyId && y.workId === l.workId)) {
                        const k = x.kind === "event" ? `e${x.targetId}` : `s${x.payOn ?? x.closeOn}`;
                        groups.set(k, [...(groups.get(k) ?? []), x]);
                      }
                      return [...groups.entries()].map(([k, xs]) => (
                        <span key={k} className="row" style={{ gap: 6, marginLeft: 12 }}>
                          <span className={`tag ${xs[0].kind === "event" ? "warn" : ""}`}>{xs[0].kind === "event" ? "製造" : "期"}</span>
                          <span>{[...new Set(xs.map((x) => x.label ?? x.closeOn))].join("・")}</span>
                          <span className="faint">締め {xs[0].closeOn ?? "—"}{xs[0].payOn ? ` · 支払 ${xs[0].payOn}` : ""}</span>
                          {canWrite && (
                            <button className="btn btn-sm" disabled={busy}
                                    onClick={() => call(() => post("rounds/unlink", {
                                      scheduleIds: xs.filter((x) => x.kind === "schedule").map((x) => x.targetId),
                                      eventIds: xs.filter((x) => x.kind === "event").map((x) => x.targetId)
                                    }), "回を外しました")}>外す</button>
                          )}
                        </span>
                      ));
                    })()}
                  </div>
                ))}
                {!detail.rounds.length && (
                  <div className="faint">まだ回を選んでいません。どの回（締め・製造）の計算書の依頼かを選んでください。</div>
                )}
                {canWrite && t.status !== "done" && (
                  <RoundPicker ledgers={detail.ledgers} busy={busy}
                               onPick={(round) => void call(() => post("rounds", roundTargets(round)), "回に紐づけました")} />
                )}
              </div>
            )}
          </div>
        )}

        {canWrite && t.status !== "done" && (() => {
          const ctx: TaskCtx = { requestId: r.id, requestNo: r.requestNo, taskId: t.id, title: t.title };
          return (
            <div className="note stack" style={{ gap: 6 }}>
              <b>次にすること</b>
              <span>
                文書の用意（ひな形で作る・既にある文書を繋ぐ・外で作った文書を登録する）は作業テーブルでします。
                目的「{t.purposeLabel}」に合わせて、要る文書と用意の仕方を先に出します。
                作った文書はこの作業（{r.requestNo ?? `#${r.id}`}）に自動で繋がり、作業テーブルの③でこの作業を完了にできます。
              </span>
              <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                {(() => {
                  const saved = loadWorkbenchState({ kind: "task", taskId: t.id, requestId: r.id });
                  const resume = saved && isInProgress(saved);
                  return (
                    <button className="btn btn-sm primary" onClick={() => onGo?.(ctx, { kind: "workbench" })}
                            title={resume ? "途中の作業テーブルを続きから開く" : undefined}>
                      {resume ? `作業テーブルの続きから（${workbenchProgressLabel(saved)}）` : "作業テーブルで進める"}
                    </button>
                  );
                })()}
                {detail.conditions.length === 0 && (
                  <span className="faint">条件明細はまだ繋がっていません（作業テーブルの①「条件を足す」で登録できます。基本契約書だけなら無くてよい）</span>
                )}
                {onOpenDocument && (
                  <span className="faint">作成済みの文書を送るだけなら、下の「文書」で探して繋ぎ、開いて「送る」。</span>
                )}
              </div>
            </div>
          );
        })()}

        <div className="stack" style={{ gap: 4 }}>
          <b>文書</b>
          {p?.documents.length ? p.documents.map((d) => (
            <div key={d.id} className="row" style={{ gap: 8 }}>
              {onOpenDocument
                ? <button className="linky code" onClick={() => onOpenDocument(d.id)}>{d.documentNo ?? `#${d.id}`}</button>
                : <span className="code">{d.documentNo ?? `#${d.id}`}</span>}
              <span className="faint">{d.status === "issued" ? "決定" : "下書き"}{d.pinned ? "・手で繋いだ" : ""}</span>
              {canWrite && d.pinned && (
                <button className="btn btn-sm" disabled={busy}
                        onClick={() => call(() => api.del(`/intake/${r.id}/documents/${d.id}`), "文書を外しました")}>外す</button>
              )}
            </div>
          )) : (
            <div className="faint">
              {payment ? `まだありません。この依頼の条件で作った${label}は、ここに自動で入ります`
                : "まだありません。作った文書の番号を入れて繋いでください（進み具合に入ります）"}
            </div>
          )}
          {canWrite && (
            <div className="stack" style={{ gap: 2 }}>
              <SearchSelect value="" search={searchDocuments} disabled={busy}
                            placeholder="既にある文書を繋ぐ：文書番号・件名・取引先名・条件明細で探す"
                            onChange={(v) => { if (v) void call(() => post("documents", { documentId: Number(v) }), "文書を繋ぎました"); }} />
              <span className="faint">自動で入らない文書（この作業より前に作った、別の条件で作った）はここで探して繋ぎます</span>
            </div>
          )}
        </div>

        {p && p.payments.length > 0 && (
          <div className="stack" style={{ gap: 4 }}>
            <b>支払</b>
            {p.payments.map((x) => (
              <div key={x.id} className="faint">
                <span className="code">{x.paymentNo ?? `#${x.id}`}</span>
                {x.status === "paid" ? `支払済み ${x.paidOn ?? ""}` : x.status === "canceled" ? "取消"
                  : `支払予定日 ${x.dueOn ?? "—"}`}
              </div>
            ))}
          </div>
        )}

        {detail.replies.length > 0 && (
          <div className="stack" style={{ gap: 4 }}>
            <b>依頼者からの返信（Slack のスレッド）</b>
            {detail.replies.map((x, i) => (
              <div key={i} className="note">
                <div className="faint">{when(x.at)}</div>
                <div style={{ whiteSpace: "pre-wrap" }}>{x.text}</div>
              </div>
            ))}
            {canWrite && t.request.hasUnseenUpdate && (
              <div><button className="btn btn-sm" disabled={busy}
                           onClick={() => call(() => post("seen", {}), "返信を確認済みにしました")}>確認した</button></div>
            )}
          </div>
        )}
        {payment && (
          <span className="faint">進み具合（作成・送付・支払予定・支払）は、依頼者の Slack の DM のスレッドに自動で知らせます</span>
        )}
      </div>
    </div>
  );
}

/**
 * 台帳でタスクを進める（LedgerHub）に渡す形。発注台帳はどの作業からでも新しく作れる。
 * 作品は繋いだ条件と回の作品（作家の名前を添える）。
 */
function hubOf(detail: Detail) {
  const orders = detail.orders ?? [];
  const conditionIds = detail.conditions.map((c) => c.id);
  const works = new Map<number, { id: number; title: string; parties: Set<string> }>();
  for (const c of detail.conditions) if (c.workId) works.set(c.workId, works.get(c.workId) ?? { id: c.workId, title: c.workTitle ?? `作品 #${c.workId}`, parties: new Set() });
  for (const l of detail.ledgers) {
    const w = works.get(l.workId) ?? { id: l.workId, title: l.workTitle || `作品 #${l.workId}`, parties: new Set<string>() };
    if (l.partyName) w.parties.add(l.partyName);
    works.set(l.workId, w);
  }
  return {
    orders, conditionIds: detail.freeConditionIds ?? conditionIds,
    works: [...works.values()].map((w) => ({ id: w.id, title: w.title, note: w.parties.size ? [...w.parties].join("・") : null }))
  };
}

/** 思ったより大きかった → 案件に移す。案件を新しく立てるか、既存の案件を選ぶ。 */
function MovePanel(
  { detail, canWrite, staff, onMoved, onError, onOpenMatter }: {
    detail: Detail; canWrite: boolean; staff: Staff[];
    onMoved: (message: string, matterId: number) => void;
    onError: (message: string) => void;
    onOpenMatter?: (matterId: number) => void;
  }
) {
  const t = detail.task;
  const r = detail.request;
  const [open, setOpen] = useState(false);
  const [dest, setDest] = useState<string>("new");
  const [kind, setKind] = useState<string>(r.kind ?? "single");
  const [title, setTitle] = useState(t.title);
  const [owner, setOwner] = useState<number | "">(t.assigneeStaffId ?? "");
  const [search, setSearch] = useState("");
  const [hits, setHits] = useState<MatterHit[]>([]);
  const [picked, setPicked] = useState<MatterHit | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (dest !== "pick" || search.trim().length < 2) { setHits([]); return; }
    const h = setTimeout(() => {
      api.get<{ matters: MatterHit[] }>(`/matters?open=1&q=${encodeURIComponent(search.trim())}`)
        .then((x) => setHits(x.matters.slice(0, 8))).catch(() => setHits([]));
    }, 250);
    return () => clearTimeout(h);
  }, [dest, search]);

  if (!canWrite || t.status === "done") return null;
  const matterId = dest === "new" ? null : dest === "pick" ? picked?.id ?? null : Number(dest);
  const ok = dest === "new" ? Boolean(kind) : Boolean(matterId);

  const move = async () => {
    setBusy(true);
    try {
      const x = await api.post<{ matterId: number; matterNo: string | null; notified: boolean }>(
        `/tasks/${t.id}/move`, dest === "new"
          ? { mode: "new", kind, title, ownerStaffId: owner || null }
          : { mode: "existing", matterId, title });
      onMoved(`${x.matterNo ?? `#${x.matterId}`} として案件に移しました。続きは案件台帳の「作業」で`
        + (x.notified ? "。依頼者に Slack で知らせました" : ""), x.matterId);
    } catch (e) { onError((e as ApiError).message); }
    finally { setBusy(false); }
  };

  return (
    <div className="panel">
      <div className="panel-bd stack">
        {!open ? (
          <div className="row" style={{ gap: 8 }}>
            <span className="faint">思ったより大きくなったら（交渉がある、文書が複数、関係者が多い）</span>
            <button className="btn btn-sm" style={{ marginLeft: "auto" }} onClick={() => setOpen(true)}>案件に移す…</button>
          </div>
        ) : (
          <>
            <b>案件に移す</b>
            <div className="faint">
              この作業は案件の「作業」に移り、デイリータスクからは消えます。繋いだ条件・文書・依頼の原票（Backlog・メール・資料）もそのまま案件に付きます。
            </div>
            <div className="stack" style={{ gap: 6 }}>
              <label className="row" style={{ gap: 6 }}>
                <input type="radio" name={`mv${t.id}`} checked={dest === "new"} onChange={() => setDest("new")} />新しい案件をつくる
              </label>
              {detail.matterCandidates.map((c) => (
                <label key={c.id} className="row" style={{ gap: 6 }}>
                  <input type="radio" name={`mv${t.id}`} checked={dest === String(c.id)} onChange={() => setDest(String(c.id))} />
                  <span>{c.matterNo ?? `#${c.id}`} {c.title} <span className="faint">（{c.why}）</span></span>
                </label>
              ))}
              <label className="row" style={{ gap: 6 }}>
                <input type="radio" name={`mv${t.id}`} checked={dest === "pick"} onChange={() => setDest("pick")} />他の案件を選ぶ
              </label>
              {dest === "pick" && (
                <div className="stack" style={{ gap: 4, marginLeft: 22 }}>
                  <input className="inline-input" placeholder="案件番号・件名で探す" value={search}
                         onChange={(e) => { setSearch(e.target.value); setPicked(null); }} />
                  {hits.map((h) => (
                    <button key={h.id} className="linky" style={{ textAlign: "left" }}
                            aria-pressed={picked?.id === h.id} onClick={() => setPicked(h)}>
                      {picked?.id === h.id ? "● " : ""}{h.matterNo ?? `#${h.id}`} {h.title}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="form-grid">
              {dest === "new" && (
                <label className="field"><span>案件の種類</span>
                  <select value={kind} onChange={(e) => setKind(e.target.value)}>
                    {Object.keys(KIND_LABEL).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                  </select>
                </label>
              )}
              <label className="field"><span>件名</span>
                <input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
              {dest === "new" && (
                <label className="field"><span>法務担当</span>
                  <SearchSelect value={owner === "" ? "" : String(owner)} options={staffOptions(staff)}
                                emptyLabel="あとで決める" valueLabel="あとで決める" placeholder="氏名・部署で探す"
                                onChange={(v) => setOwner(v ? Number(v) : "")} />
                </label>
              )}
            </div>
            <div className="row" style={{ gap: 8 }}>
              <button className="btn btn-sm" disabled={busy} onClick={() => setOpen(false)}>やめる</button>
              <button className="btn btn-sm primary" disabled={busy || !ok} onClick={move}>移す</button>
              {onOpenMatter && matterId && (
                <button className="linky" onClick={() => onOpenMatter(matterId)}>移す先の案件を見る</button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
