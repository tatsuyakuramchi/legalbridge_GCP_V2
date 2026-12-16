import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useDocPopupClosed } from "./DocPopup.js";
import { api, ApiError } from "./api.js";
import { DocPeek } from "./DocPeek.js";
import { useReadOnly } from "./read-only.js";

/**
 * 作品 › 出版の台帳（server/royalty/pub-ledger.ts・docs/royalty-ledger.md §12）。
 *
 * 出版（紙・電子）の作者の条件ごとに、払うもの（一括の回・報告）を 1 行ずつ並べる。行は 予定 → 実績あり → 計算書 → 支払済み。
 * 画面を移らない：実績は行の中で入れ（一括の回は「実績にする」1 回）、計算書は右の引き出しで下書きを見てから決め、支払まで立てる。
 * 操作のあとに下に出る「元に戻す」で直前の実績を取り消せる。最後に触った行には印を付ける。
 */

type State = "planned" | "date_wait" | "waiting" | "recorded" | "issued" | "paid";
export interface LedgerRow {
  key: string; kind: "lump" | "report" | "waiting"; conditionId: number; label: string; sub: string | null; seq: number | null;
  amount: number | null; reportAmount: number | null; payOn: string | null; payBasis: string | null; state: State;
  occurredOn: string | null; eventId: number | null; scheduleId: number | null;
  documentId: number | null; documentNo: string | null; paymentId: number | null; paymentNo: string | null;
  /** 共著の取り分（当社が各人に払う）で計算書が要る受取人。受取人ごとに 1 枚。取り分の無い条件は空。 */
  payees?: Payee[];
}
export interface Payee { partyId: number; name: string; issued: boolean }
export interface LedgerGroup {
  conditionId: number; conditionNo: string | null; media: "print" | "digital"; mediaLabel: string;
  partyId: number; partyName: string; individual: boolean; mode: "royalty" | "lump" | "lump_advance" | "lump_separate";
  modeLabel: string; summary: string; ratePct: number | null; currency: string; priceBasis: string | null;
  installments: Array<{ seq: number; amount: number }>; advance: number | null; publisherName: string | null;
  release: { on: string | null; label: string; editionId: number | null }; rows: LedgerRow[];
}
interface Ledger { work: { id: number; title: string }; ready: boolean; groups: LedgerGroup[] }
interface Line { conditionName?: string; basisNote?: string; salesJpy: number; ratePct: number; paymentJpy: number; media?: string; period?: string | null }
interface Totals { netExTax: number; tax: number; totalIncTax: number; withholdingTax: number; netTransfer: number }
interface Draft {
  documentId: number; totals: Totals; lines: Line[]; payOn: string | null; keys: string[]; partyName: string;
  /** 共著の受取人（取り分のある行だけのとき）。 */
  payee: { partyId: number; name: string } | null;
}
/** 共著者ごとにまとめて作るときの、残りの受取人（引き出しで 1 人ずつ見て決める）。 */
interface Queue { keys: string[]; rest: Array<{ partyId: number; name: string }>; total: number; done: string[] }
interface Toast { text: string; undo?: () => Promise<void> }

export const STATE_LABEL: Record<State, string> = {
  planned: "予定", date_wait: "日付待ち", waiting: "報告待ち", recorded: "実績あり", issued: "計算書", paid: "支払済み"
};
const STATE_TAG: Record<State, string> = {
  planned: "", date_wait: "warn", waiting: "warn", recorded: "accent", issued: "pin", paid: "ok"
};
const yen = (n: number | null | undefined) => n === null || n === undefined ? "—" : `${Math.round(n).toLocaleString("ja-JP")}円`;
const numOf = (s: string): number | null => {
  const t = String(s ?? "").normalize("NFKC").replace(/[,，¥円部\s]/g, "");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};

/** 計算書にできる行か（実績があって、まだ計算書に載っていない）。 */
export const selectable = (r: Pick<LedgerRow, "state">) => r.state === "recorded";

/**
 * 選んだ行で計算書を作れるか。作れなければ理由。同じ条件で一括の回と報告は混ぜない（サーバも止める）。
 * 支払日が違う行は作れるが、紙の支払予定日はいちばん遅い日になる（注意だけ）。
 */
export function selectionProblem(picked: Array<{ row: Pick<LedgerRow, "kind" | "conditionId" | "payees">; group: Pick<LedgerGroup, "partyId"> }>): string | null {
  if (!picked.length) return null;
  if (new Set(picked.map((p) => p.group.partyId)).size > 1) return "作者の違う行は 1 枚の計算書にできません。作者ごとに選んでください";
  if (new Set(picked.map((p) => needsPayee(p.row))).size > 1) {
    return "共著の取り分のある行と無い行は、別々の計算書にしてください（取り分のある行は受取人ごとに 1 枚）";
  }
  const byCondition = new Map<number, Set<string>>();
  for (const p of picked) {
    const s = byCondition.get(p.row.conditionId) ?? new Set<string>();
    s.add(p.row.kind === "lump" ? "lump" : "report");
    byCondition.set(p.row.conditionId, s);
  }
  if ([...byCondition.values()].some((s) => s.size > 1)) {
    return "同じ条件の一括の回と報告は、別々の計算書にしてください（前払いの差し引きは報告の計算書で効きます）";
  }
  return null;
}

/** 共著の取り分で、まだ計算書の無い受取人がいる行か。 */
export const needsPayee = (r: Pick<LedgerRow, "payees">): boolean => (r.payees ?? []).some((p) => !p.issued);

/** 選んだ行で、まだ計算書の無い受取人（出てきた順。1 人につき 1 回）。rows はその人の分が要る行の数。 */
export function pendingPayees(rows: Array<Pick<LedgerRow, "payees">>): Array<{ partyId: number; name: string; rows: number }> {
  const out: Array<{ partyId: number; name: string; rows: number }> = [];
  for (const r of rows) {
    for (const p of r.payees ?? []) {
      if (p.issued) continue;
      const hit = out.find((x) => x.partyId === p.partyId);
      if (hit) hit.rows += 1; else out.push({ partyId: p.partyId, name: p.name, rows: 1 });
    }
  }
  return out;
}

/**
 * 計算書の下書きに渡す束（条件ごと）。受取人を選んだら、その人の計算書がまだ無い行だけを、受取人つきで束ねる。
 */
export function entriesFor(rows: Array<Pick<LedgerRow, "conditionId" | "eventId" | "payees">>, payeePartyId: number | null) {
  const use = payeePartyId === null ? rows
    : rows.filter((r) => (r.payees ?? []).some((p) => p.partyId === payeePartyId && !p.issued));
  return [...new Set(use.map((r) => r.conditionId))].map((conditionId) => ({
    conditionId,
    eventIds: use.filter((r) => r.conditionId === conditionId).map((r) => r.eventId!).filter(Boolean),
    ...(payeePartyId === null ? {} : { payeePartyId })
  }));
}

/** 紙に出す支払予定日の初め（選んだ行の支払日のいちばん遅い日）。 */
export const payOnOf = (rows: Array<Pick<LedgerRow, "payOn">>): string | null =>
  rows.map((r) => r.payOn).filter((d): d is string => Boolean(d)).sort().slice(-1)[0] ?? null;

/** 報告の目安（報告額 × 料率。円未満切り捨て）。 */
export const royaltyOf = (base: number | null, ratePct: number | null): number | null =>
  base === null || !ratePct ? null : Math.floor((base * ratePct) / 100);

/** 報告の入力（行の中）。 */
interface ReportDraft { label: string; on: string; gross: string; copies: string; price: string }

/**
 * 受取人の計算書がまだの行（共著の取り分）。支払文書・作品の作業から「○○の計算書を作る」で来たときに選んでおく行。
 * 同じ条件の行があればそれだけ、無ければ（改訂で条件の版が変わったなど）その受取人のまだの行すべて。純粋関数。
 */
export function focusRows(rows: Array<Pick<LedgerRow, "key" | "conditionId" | "payees" | "state">>,
                          focus: { conditionId: number | null; payeePartyId: number }): string[] {
  const pending = rows.filter((r) => selectable(r) && (r.payees ?? []).some((p) => p.partyId === focus.payeePartyId && !p.issued));
  const same = focus.conditionId ? pending.filter((r) => r.conditionId === focus.conditionId) : [];
  return (same.length ? same : pending).map((r) => r.key);
}

export function PubLedger({ workId, onOpenCondition, focus = null }: {
  workId: number; onOpenCondition?: (id: number) => void;
  /** 選んでおく受取人と条件（共著者の計算書がまだの回から来たとき）。 */
  focus?: { conditionId: number | null; payeePartyId: number; nonce: number } | null;
}) {
  const readOnly = useReadOnly();
  const [data, setData] = useState<Ledger | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [last, setLast] = useState<Set<string>>(new Set());
  const [toast, setToast] = useState<Toast | null>(null);
  const [release, setRelease] = useState<{ conditionId: number; on: string } | null>(null);
  const [report, setReport] = useState<{ key: string; group: LedgerGroup; row: LedgerRow | null; draft: ReportDraft } | null>(null);
  const [drawer, setDrawer] = useState<Draft | null>(null);
  const [drawerError, setDrawerError] = useState<string | null>(null);
  const [drawerPayOn, setDrawerPayOn] = useState("");
  const [payee, setPayee] = useState<number | null>(null);
  const [queue, setQueue] = useState<Queue | null>(null);
  const toastTimer = useRef<number | null>(null);
  const actionsRef = useRef<HTMLDivElement | null>(null);
  /** 受取人を選んでおいたときの案内（見つからなかったときも知らせる）。 */
  const [focusNote, setFocusNote] = useState<{ text: string; warn: boolean } | null>(null);
  const appliedFocus = useRef<number | null>(null);

  // 文書のポップアップを閉じたら読み直す（中で決定・送付・無効化したかもしれない）。
  useDocPopupClosed(() => void load());
  const load = () => api.get<Ledger>(`/works/${workId}/pub-ledger`).then((d) => { setData(d); setError(null); })
    .catch((e: ApiError) => setError(e.message));
  useEffect(() => { setData(null); setPicked(new Set()); setLast(new Set()); setDrawer(null); load(); }, [workId]); // eslint-disable-line react-hooks/exhaustive-deps

  const say = (t: Toast) => {
    setToast(t);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 9000);
  };
  const run = async (f: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await f(); } catch (e) { setError((e as ApiError).message); } finally { setBusy(false); }
  };

  const all = useMemo(() => (data?.groups ?? []).flatMap((g) => g.rows.map((row) => ({ row, group: g }))), [data]);
  // 支払文書・作品の作業から「○○の計算書を作る」で来たら、その人の計算書がまだの行を選び、受取人を選んでおく。
  useEffect(() => {
    if (!data || !focus || appliedFocus.current === focus.nonce) return;
    appliedFocus.current = focus.nonce;
    const keys = focusRows(all.map((x) => x.row), focus);
    const name = all.flatMap((x) => x.row.payees ?? []).find((p) => p.partyId === focus.payeePartyId)?.name ?? "受取人";
    if (!keys.length) {
      setFocusNote({ text: `${name} の計算書がまだの行は見つかりませんでした（もう作ってあるか、実績が入っていません）`, warn: true });
      return;
    }
    setPicked(new Set(keys));
    setPayee(focus.payeePartyId);
    setFocusNote({ text: `${name} の計算書がまだの ${keys.length} 行を選びました。下の「${name} の計算書を作る」で作ります`, warn: false });
    window.setTimeout(() => actionsRef.current?.scrollIntoView({ block: "center", behavior: "smooth" }), 50);
  }, [data, focus?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps
  const chosen = all.filter((x) => picked.has(x.row.key));
  const problem = selectionProblem(chosen);
  const payDates = [...new Set(chosen.map((x) => x.row.payOn ?? ""))];
  // 共著の取り分の行を選んだら、受取人を選ぶ（受取人ごとに 1 枚）。
  const payees = pendingPayees(chosen.map((x) => x.row));
  const pickedPayee = payees.find((p) => p.partyId === payee) ?? (payees.length === 1 ? payees[0] : null);
  const skipped = pickedPayee ? chosen.length - pickedPayee.rows : 0;

  const voidEvent = async (row: LedgerRow, reason: string) => {
    await api.post(`/conditions/${row.conditionId}/events/${row.eventId}/void`, { reason });
  };

  const recordLump = (g: LedgerGroup, r: LedgerRow) => run(async () => {
    const made = await api.post<{ eventId: number }>("/pub-ledger/lump", { conditionId: g.conditionId, seq: r.seq });
    await load();
    setLast(new Set([r.key]));
    say({
      text: `${r.label} を実績にしました（${yen(r.amount)}）`,
      undo: async () => {
        await api.post(`/conditions/${g.conditionId}/events/${made.eventId}/void`, { reason: "出版の台帳で元に戻す" });
        await load();
        say({ text: `${r.label} を予定に戻しました` });
      }
    });
  });

  const undoRecord = (r: LedgerRow) => run(async () => {
    await voidEvent(r, "出版の台帳で取り消し");
    setPicked((p) => { const n = new Set(p); n.delete(r.key); return n; });
    await load();
    setLast(new Set([r.key]));
    say({ text: `${r.label} の実績を取り消しました` });
  });

  const saveRelease = () => release && run(async () => {
    await api.post("/pub-ledger/release", release);
    const g = data?.groups.find((x) => x.conditionId === release.conditionId);
    setRelease(null);
    await load();
    say({ text: `${g?.release.label ?? "刊行日"}を ${release.on} にしました（作品の刊行物に入れました）` });
  });

  const openReport = (g: LedgerGroup, row: LedgerRow | null) => {
    setReport({
      key: row?.key ?? `new:${g.conditionId}`, group: g, row,
      draft: { label: row ? row.label.replace(/ の報告$/, "") : "", on: row?.occurredOn ?? new Date().toISOString().slice(0, 10),
               gross: "", copies: "", price: "" }
    });
  };
  const reportBase = (g: LedgerGroup, d: ReportDraft): number | null => {
    if (g.media === "print" && g.priceBasis !== "receipts" && (d.copies || d.price)) {
      const c = numOf(d.copies); const p = numOf(d.price);
      return c === null || p === null ? null : c * p;
    }
    return numOf(d.gross);
  };
  const saveReport = () => report && run(async () => {
    const { group: g, row, draft: d } = report;
    const base = reportBase(g, d);
    if (!base || base <= 0) throw new ApiError(400, "報告の数字を入れてください");
    const byCopies = g.media === "print" && g.priceBasis !== "receipts" && Boolean(d.copies || d.price);
    const made = await api.post<{ id: number }>(`/conditions/${g.conditionId}/events`, {
      eventType: g.media === "print" ? "manufacturing" : "sales",
      occurredOn: d.on, scheduleId: row?.scheduleId ?? null,
      period: d.label.trim() || null,
      quantity: byCopies ? numOf(d.copies) : null,
      unitAmount: byCopies ? numOf(d.price) : null,
      grossAmount: base, amount: base,
      note: "出版の台帳で入れた報告"
    });
    setReport(null);
    await load();
    setLast(new Set([row?.key ?? `ev:${made.id}`, `ev:${made.id}`]));
    say({
      text: `報告を入れました（報告額 ${yen(base)}${g.ratePct ? `・許諾料の目安 ${yen(royaltyOf(base, g.ratePct))}` : ""}）`,
      undo: async () => {
        await api.post(`/conditions/${g.conditionId}/events/${made.id}/void`, { reason: "出版の台帳で元に戻す" });
        await load();
        say({ text: "報告を取り消しました" });
      }
    });
  });

  /** 下書きを作って引き出しに出す（run の中で呼ぶ）。受取人を選んだら、その人の分がまだの行だけ。 */
  const draftFor = async (payOn: string | null, keys: string[], to: { partyId: number; name: string } | null) => {
    setDrawerError(null); setToast(null);
    const rows = all.filter((x) => keys.includes(x.row.key));
    const entries = entriesFor(rows.map((x) => x.row), to?.partyId ?? null);
    if (!entries.length) throw new ApiError(400, `${to?.name ?? ""} の計算書が要る行がありません`);
    const used = rows.filter((x) => entries.some((e) => e.conditionId === x.row.conditionId && e.eventIds.includes(x.row.eventId!)));
    const made = await api.post<{ documentId: number; totals: Totals; lines: Line[]; payOn: string | null }>(
      "/pub-ledger/statements", { entries, payOn: payOn ?? payOnOf(used.map((x) => x.row)) });
    setDrawer({ ...made, keys, partyName: rows[0]?.group.partyName ?? "", payee: to });
    setDrawerPayOn(made.payOn ?? "");
  };
  const makeDraft = (payOn: string | null, keys: string[], to: { partyId: number; name: string } | null) => run(async () => {
    setQueue(null);
    await draftFor(payOn, keys, to);
  });
  /** 共著者ごとにまとめて作る：1 人目の下書きを出し、決めるたびに次の人の下書きを出す。 */
  const makeEach = (keys: string[], list: Array<{ partyId: number; name: string }>) => run(async () => {
    if (!list.length) return;
    setQueue({ keys, rest: list.slice(1), total: list.length, done: [] });
    await draftFor(null, keys, list[0]!);
  });
  const discardDraft = async (d: Draft) => {
    await api.post(`/documents/${d.documentId}/void`, { reason: "出版の台帳で作るのをやめた" }).catch(() => undefined);
  };
  const closeDrawer = () => run(async () => {
    if (drawer) await discardDraft(drawer);
    setDrawer(null);
    if (queue?.done.length) {
      await load();
      say({ text: `決めた計算書：${queue.done.join("・")}。残りの受取人は作っていません` });
    }
    setQueue(null);
  });
  const redoDraft = () => drawer && run(async () => {
    await discardDraft(drawer);
    const { keys, payee: to } = drawer;
    setDrawer(null);
    await draftFor(drawerPayOn || null, keys, to);
  });
  const decide = () => drawer && run(async () => {
    setDrawerError(null);
    const r = await api.post<{ documentNo: string | null; payment: { paymentNo: string | null } | null; paymentError: string | null }>(
      `/pub-ledger/statements/${drawer.documentId}/decide`, {});
    const keys = drawer.keys;
    const text = r.paymentError ?? `計算書 ${r.documentNo ?? ""}${drawer.payee ? `（${drawer.payee.name}）` : ""} を決めて、支払 ${r.payment?.paymentNo ?? ""}（予定）を立てました`;
    setDrawer(null);
    // 共著者ごとにまとめて作っているときは、次の人の下書きへ。
    if (queue && queue.rest.length) {
      const [next, ...rest] = queue.rest;
      setQueue({ ...queue, rest, done: [...queue.done, `${r.documentNo ?? ""}（${drawer.payee?.name ?? ""}）`] });
      try {
        await draftFor(null, keys, next!);
      } catch (error) {
        setQueue(null);
        await load();
        throw error;
      } finally {
        say({ text: `${text}。続けて ${next!.name} の分を作ります` });
      }
      return;
    }
    setQueue(null);
    setPicked(new Set());
    setPayee(null);
    await load();
    setLast(new Set(keys));
    say({ text: queue ? `${text}。共著者 ${queue.total} 人分の計算書がそろいました` : text });
  });

  if (error && !data) return <div className="panel"><div className="panel-bd"><div className="alert">{error}</div></div></div>;
  if (!data) return <div className="panel"><div className="panel-bd faint">読み込み中…</div></div>;
  if (!data.groups.length) {
    return <div className="panel"><div className="panel-bd faint">この作品には出版（紙・電子）の作者の条件がありません。条件を登録すると、一括の回・報告がここに並びます。</div></div>;
  }

  const authors = [...new Map(data.groups.map((g) => [g.partyId, g])).values()];
  const canWrite = !readOnly;

  const lineSum = drawer ? drawer.lines.reduce((a, l) => a + Number(l.paymentJpy ?? 0), 0) : 0;
  const advanceCut = drawer ? Math.max(0, lineSum - drawer.totals.netExTax) : 0;

  return (
    <div className="pl-wrap">
      <div className="pl-legend">
        {authors.map((a) => (
          <span key={a.partyId} className="pl-chip">作者：{a.partyName}{a.individual ? "（個人）" : ""}</span>
        ))}
        <span className="faint">流れ：</span>
        <span className="tag">予定</span><span className="faint">→</span>
        <span className="tag accent">実績あり</span><span className="faint">→</span>
        <span className="tag pin">計算書</span><span className="faint">→</span>
        <span className="tag ok">支払済み</span>
        <span className="faint" style={{ marginLeft: "auto" }}>同じ作者・同じ支払日の行は 1 枚の計算書にまとめられます</span>
      </div>
      {!data.ready && <div className="note warn">一括の回を実績にするには infra/v3/248_event_lump_seq.sql を流してください（デプロイで自動で当たります）</div>}
      {error && <div className="alert">{error}</div>}

      <div className="tablewrap">
        <table className="pl-table">
          <thead><tr><th style={{ width: 28 }} /><th>回</th><th className="num">金額</th><th>支払日</th><th>状態</th><th>計算書・支払</th><th /></tr></thead>
          {data.groups.map((g) => (
            <tbody key={g.conditionId}>
              <tr className="pl-group">
                <td colSpan={7}>
                  <b>{g.mediaLabel}</b>
                  <span style={{ marginLeft: 10 }}>{g.publisherName ? `${g.publisherName}・` : ""}{g.release.label} {g.release.on ?? "未定"}</span>
                  {canWrite && (release?.conditionId === g.conditionId ? (
                    <span className="pl-inline">
                      <input type="date" aria-label={`${g.mediaLabel}の${g.release.label}`} value={release.on}
                             onChange={(e) => setRelease({ conditionId: g.conditionId, on: e.target.value })} />
                      <button className="btn btn-sm primary" disabled={busy || !release.on} onClick={saveRelease}>入れる</button>
                      <button className="linky" onClick={() => setRelease(null)}>やめる</button>
                    </span>
                  ) : (
                    <button className="linky" style={{ marginLeft: 8 }} onClick={() => setRelease({ conditionId: g.conditionId, on: g.release.on ?? "" })}>
                      {g.release.on ? "直す" : `${g.release.label}を入れる`}
                    </button>
                  ))}
                  <span className="faint" style={{ marginLeft: 12 }}>
                    {g.partyName}・作者の条件 {onOpenCondition
                      ? <button className="linky code" onClick={() => onOpenCondition(g.conditionId)}>{g.conditionNo ?? `#${g.conditionId}`}</button>
                      : <span className="code">{g.conditionNo ?? `#${g.conditionId}`}</span>}：{g.summary}
                    {g.installments.length > 1 ? `（${g.installments.length} 回）` : ""}
                  </span>
                </td>
              </tr>
              {g.rows.map((r) => (
                <PubRow key={r.key} g={g} r={r} canWrite={canWrite} busy={busy}
                        picked={picked.has(r.key)} last={last.has(r.key)}
                        onPick={(on) => setPicked((p) => { const n = new Set(p); if (on) n.add(r.key); else n.delete(r.key); return n; })}
                        onRecord={() => recordLump(g, r)} onUndo={() => undoRecord(r)}
                        onRelease={() => setRelease({ conditionId: g.conditionId, on: "" })}
                        onReport={() => openReport(g, r)}
                        reportOpen={report?.key === r.key}
                        reportForm={report?.key === r.key
                          ? <ReportForm g={g} d={report.draft} busy={busy} base={reportBase(g, report.draft)}
                                        onChange={(d) => setReport({ ...report, draft: d })} onSave={saveReport} onCancel={() => setReport(null)} />
                          : null} />
              ))}
              {g.mode !== "lump" && canWrite && (
                report?.key === `new:${g.conditionId}` ? (
                  <tr><td /><td colSpan={6}>
                    <ReportForm g={g} d={report.draft} busy={busy} base={reportBase(g, report.draft)} fresh
                                onChange={(d) => setReport({ ...report, draft: d })} onSave={saveReport} onCancel={() => setReport(null)} />
                  </td></tr>
                ) : (
                  <tr className="pl-add"><td /><td colSpan={6}>
                    <button className="linky" onClick={() => openReport(g, null)}>
                      ＋ {g.media === "print" ? "刷の報告を入れる" : "報告を入れる"}
                    </button>
                    {!g.rows.some((r) => r.kind === "waiting") && g.media === "digital" && (
                      <span className="faint" style={{ marginLeft: 8 }}>締め（予定明細）が無いので、報告が来たらここから入れます</span>
                    )}
                  </td></tr>
                )
              )}
            </tbody>
          ))}
        </table>
      </div>

      {canWrite && (
        <div className="pl-actions" ref={actionsRef}>
          {focusNote && <span className={`note${focusNote.warn ? " warn" : ""}`} style={{ flexBasis: "100%" }}>{focusNote.text}</span>}
          {!problem && payees.length > 0 && (
            <label className="row" style={{ gap: 6 }}>受取人（共著の取り分）
              <select aria-label="受取人" value={pickedPayee?.partyId ?? ""}
                      onChange={(e) => setPayee(e.target.value ? Number(e.target.value) : null)}>
                {payees.length > 1 && <option value="">選んでください</option>}
                {payees.map((p) => <option key={p.partyId} value={p.partyId}>{p.name}</option>)}
              </select>
            </label>
          )}
          <button className="btn primary" disabled={busy || !chosen.length || Boolean(problem) || (payees.length > 0 && !pickedPayee)}
                  onClick={() => makeDraft(null, chosen.map((x) => x.row.key),
                                           pickedPayee ? { partyId: pickedPayee.partyId, name: pickedPayee.name } : null)}>
            {pickedPayee ? `${pickedPayee.name} の計算書を作る` : "選んだ行で計算書を作る"}
          </button>
          {!problem && payees.length > 1 && (
            <button className="btn" disabled={busy} onClick={() => makeEach(chosen.map((x) => x.row.key), payees)}>
              共著者ごとにまとめて作る（{payees.length} 人）
            </button>
          )}
          <span className="faint">
            {chosen.length ? `${chosen.length} 行・支払日 ${payDates.filter(Boolean).join("・") || "未定"}` : "実績のある行にチェックを入れてください"}
          </span>
          {problem && <span className="note warn">{problem}</span>}
          {!problem && payees.length > 1 && !pickedPayee && <span className="note warn">共著の取り分のある行です。受取人を選ぶか、共著者ごとにまとめて作ってください</span>}
          {!problem && pickedPayee && skipped > 0 && <span className="note">{pickedPayee.name} の計算書がもうある {skipped} 行は載せません</span>}
          {!problem && payDates.length > 1 && <span className="note warn">支払日の違う行が混ざっています。紙の支払予定日はいちばん遅い日になります</span>}
        </div>
      )}

      {drawer && (
        <div className="pl-drawer" role="dialog" aria-label="利用許諾料計算書">
          <div className="pl-drawer-hd">
            <b>利用許諾料計算書</b><span className="tag pin">下書き</span>
            <span className="faint">{drawer.partyName}{drawer.payee && drawer.payee.name !== drawer.partyName ? ` › 受取人 ${drawer.payee.name}` : ""}</span>
            {queue && <span className="tag">共著者 {queue.total - queue.rest.length} / {queue.total} 人目</span>}
            <button className="linky" style={{ marginLeft: "auto" }} disabled={busy} onClick={closeDrawer}>閉じる ×</button>
          </div>
          <div className="pl-drawer-bd">
            <table className="pl-sum">
              <tbody>
                {drawer.lines.map((l, i) => (
                  <tr key={i}><td>{l.media ?? ""}</td><td>{l.basisNote || l.conditionName}</td><td className="num">{yen(l.paymentJpy)}</td></tr>
                ))}
                {advanceCut > 0 && <tr><td /><td>前払いの差し引き</td><td className="num">−{yen(advanceCut)}</td></tr>}
                <tr className="b"><td /><td>小計（税抜）</td><td className="num">{yen(drawer.totals.netExTax)}</td></tr>
                <tr><td /><td>消費税</td><td className="num">{yen(drawer.totals.tax)}</td></tr>
                <tr className="b"><td /><td>合計</td><td className="num">{yen(drawer.totals.totalIncTax)}</td></tr>
                {drawer.totals.withholdingTax > 0 && <tr><td /><td>源泉徴収税</td><td className="num">−{yen(drawer.totals.withholdingTax)}</td></tr>}
                <tr className="b"><td /><td>差引支払額</td><td className="num">{yen(drawer.totals.netTransfer)}</td></tr>
              </tbody>
            </table>
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <label className="row" style={{ gap: 6 }}>支払予定日
                <input type="date" value={drawerPayOn} onChange={(e) => setDrawerPayOn(e.target.value)} /></label>
              {drawerPayOn !== (drawer.payOn ?? "") && (
                <button className="btn btn-sm" disabled={busy} onClick={redoDraft}>この日で作り直す</button>
              )}
            </div>
            <iframe title="利用許諾料計算書（下書き）" className="pl-paper" src={`/api/v3/pub-ledger/statements/${drawer.documentId}/html`} />
            {drawerError && <div className="alert">{drawerError}</div>}
          </div>
          <div className="pl-drawer-ft">
            <button className="btn primary" disabled={busy || drawerPayOn !== (drawer.payOn ?? "")} onClick={decide}>決めて支払を立てる</button>
            <button className="btn" disabled={busy} onClick={closeDrawer}>{queue?.rest.length ? `やめる（残り ${queue.rest.length} 人分も作りません）` : "やめる"}</button>
            <span className="faint">決めると計算書番号が付き、支払（予定）が立ちます。台帳はこのまま</span>
          </div>
        </div>
      )}

      {toast && (
        <div className="pl-toast" role="status">
          <span>{toast.text}</span>
          {toast.undo && <button className="linky" disabled={busy} onClick={() => { const u = toast.undo!; setToast(null); void run(u); }}>元に戻す</button>}
        </div>
      )}
    </div>
  );
}

function PubRow({ g, r, canWrite, busy, picked, last, onPick, onRecord, onUndo, onRelease, onReport, reportOpen, reportForm }: {
  g: LedgerGroup; r: LedgerRow; canWrite: boolean; busy: boolean; picked: boolean; last: boolean;
  onPick: (on: boolean) => void; onRecord: () => void; onUndo: () => void; onRelease: () => void; onReport: () => void;
  reportOpen: boolean; reportForm: ReactNode;
}) {
  return (
    <>
      <tr className={last ? "pl-last" : undefined}>
        <td>{canWrite && selectable(r) && (
          <input type="checkbox" aria-label={`${r.label}を選ぶ`} checked={picked} onChange={(e) => onPick(e.target.checked)} />
        )}</td>
        <td>
          <div>{r.label}</div>
          {r.sub && <div className="faint small">{r.sub}</div>}
        </td>
        <td className="num">{r.kind === "report" && r.amount !== null
          ? <><div>{yen(r.amount)}</div><div className="faint small">報告額 {yen(r.reportAmount)}</div></>
          : yen(r.amount)}</td>
        <td>
          <div>{r.payOn ?? (r.state === "date_wait" ? `${g.release.label}待ち` : "—")}</div>
          {r.payBasis && <div className="faint small">{r.payBasis}</div>}
        </td>
        <td><span className={`tag ${STATE_TAG[r.state]}`}>{STATE_LABEL[r.state]}</span></td>
        <td>
          {r.documentId
            ? <span className="row" style={{ gap: 6 }}><span className="code">{r.documentNo}</span><DocPeek id={r.documentId} documentNo={r.documentNo} /></span>
            : <span className="faint">—</span>}
          {r.paymentNo && <div className="small"><span className="code">{r.paymentNo}</span> {r.state === "paid" ? "支払済み" : "予定"}</div>}
          {(r.payees ?? []).length > 0 && r.eventId && (
            <div className="small" title="共著の取り分。受取人ごとに計算書を 1 枚ずつ出します">
              {r.payees!.map((p) => <span key={p.partyId} className={p.issued ? "" : "faint"} style={{ marginRight: 8 }}>
                {p.name} {p.issued ? "済" : "未"}</span>)}
            </div>
          )}
        </td>
        <td className="pl-act">{canWrite && (
          r.kind === "lump" && r.state === "planned" ? <button className="btn btn-sm primary" disabled={busy} onClick={onRecord}>実績にする</button>
          : r.kind === "lump" && r.state === "date_wait" ? <span className="stack" style={{ gap: 2 }}>
              <button className="btn btn-sm" disabled title={`${g.release.label}が決まると支払日が出ます`}>実績にする</button>
              <button className="linky small" onClick={onRelease}>{g.release.label}を入れる</button></span>
          : r.state === "waiting" ? <button className="btn btn-sm" disabled={busy || reportOpen} onClick={onReport}>数字を入れる</button>
          : r.state === "recorded" ? <button className="linky" disabled={busy} onClick={onUndo}>取り消す</button>
          : null
        )}</td>
      </tr>
      {reportOpen && reportForm && <tr className="pl-last"><td /><td colSpan={6}>{reportForm}</td></tr>}
    </>
  );
}

function ReportForm({ g, d, busy, base, fresh, onChange, onSave, onCancel }: {
  g: LedgerGroup; d: ReportDraft; busy: boolean; base: number | null; fresh?: boolean;
  onChange: (d: ReportDraft) => void; onSave: () => void; onCancel: () => void;
}) {
  const byCopies = g.media === "print" && g.priceBasis !== "receipts";
  const fee = royaltyOf(base, g.ratePct);
  return (
    <div className="pl-report">
      {fresh && (
        <label>{g.media === "print" ? "刷・版" : "対象期間"}
          <input value={d.label} placeholder={g.media === "print" ? "2 刷" : "2027年1〜3月"} onChange={(e) => onChange({ ...d, label: e.target.value })} /></label>
      )}
      {fresh && (
        <label>{g.media === "print" ? "刷了日" : "締め日"}
          <input type="date" value={d.on} onChange={(e) => onChange({ ...d, on: e.target.value })} /></label>
      )}
      {byCopies ? (<>
        <label>部数<input inputMode="numeric" value={d.copies} style={{ width: 90 }} aria-label="部数" onChange={(e) => onChange({ ...d, copies: e.target.value })} /></label>
        <label>本体価格<input inputMode="numeric" value={d.price} style={{ width: 90 }} aria-label="本体価格" onChange={(e) => onChange({ ...d, price: e.target.value })} /></label>
      </>) : (
        <label>{g.media === "digital" ? "報告額（配信価格 × DL 数の合計）" : "受領額"}
          <input inputMode="numeric" value={d.gross} style={{ width: 130 }} aria-label="報告額" onChange={(e) => onChange({ ...d, gross: e.target.value })} /></label>
      )}
      <span className="pl-calc">
        {base !== null && g.ratePct ? <>{yen(base)} × {g.ratePct}% = <b>{yen(fee)}</b>
          {g.mode === "lump_advance" && <span className="faint">（前払い {yen(g.advance)} から差し引くのは計算書で）</span>}</> : <span className="faint">数字を入れると許諾料の目安が出ます</span>}
      </span>
      <button className="btn btn-sm primary" disabled={busy || !base} onClick={onSave}>記録</button>
      <button className="linky" onClick={onCancel}>やめる</button>
    </div>
  );
}
