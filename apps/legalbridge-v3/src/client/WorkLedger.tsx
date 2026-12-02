import { ledgerStage, OrderLedgerTag } from "./OrderLedgerTag.js";
import { isGameUsage, openWorkRoyalty } from "./route.js";
import { useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { api, ApiError } from "./api.js";
import { SettlementTag, StatusTag } from "./labels.js";
import { conditionAmountLabel } from "./ConditionLabel.js";
import { GridRowEdit, type EditFocus } from "./GridRowEdit.js";
import { EventEntryForm } from "./EventEntryForm.js";
import { DriftMatrixDialog } from "./DriftMatrix.js";
import { useMapLinks } from "./mapLinks.js";
import { ContractBand } from "./ContractBand.js";
import { AssignBar } from "./AssignBar.js";
import { Modal } from "./Modal.js";
import { ContractDialog, type ContractDialogMode } from "./ContractDialog.js";
import { RepaperDialog, type RepaperTarget } from "./AgreementRepaper.js";
import { ConditionEntryForm, ENTRY_KINDS, type ConditionEntryKind } from "./ConditionEntryForm.js";
import {
  applyFilter, groupByParty, groupByWork, isStuck, unpaidPayments,
  type GridRound, type GridRow
} from "../server/matters/grid.js";
import { driftOf, driftSummary, hasDrift, FIELD_LABEL, type Drift, type DriftPart } from "../server/matters/drift.js";
import type { DuplicateGroup, DuplicateView } from "../server/conditions/duplicates.js";

/**
 * 作品別の条件一覧（案件の「条件ごと」）。
 *
 * 1行＝条件1本に 条件・実績・発注書・検収書（利用許諾計算書）・支払 を並べる。
 * 左で作品を選ぶと、その作品の条件だけになる（作品が混じる案件で条件を選びやすく）。
 *
 * セルを押すと、その段を前に出した「まとめて直す」をポップアップで開く（GridRowEdit。
 * 左に直す値、右に段ごとの前→後の試算）。画面を移らずに、そこで直して閉じる。
 * 実績を入れる（EventEntryForm）・支払を立てる（決定済みの検収書・計算書から）もポップアップで。
 *
 * 複数回の条件は、実績・検収書・支払のセルに回ごとの行を出す（row.rounds）。
 *
 * 前の画面で分かれていたもの（工程表・条件明細・実績・支払のタブ）は、ここに1行で出す。
 * 取引先名・番号・金額は行に1回だけ。同じ内容で重複している条件明細は印を付け、
 * その場で無効にできる（どれを残すかは人が決める。最初から選んでおかない）。
 */

type Filter = "all" | "stuck" | "openItems" | "unpaid" | "drift" | "dup" | "settled" | "archived";
const FILTER_LABEL: Record<Filter, string> = {
  all: "すべて", stuck: "止まっている", openItems: "仕様が未定（発注台帳）", unpaid: "未払い", drift: "金額・日付が食い違い", dup: "重複",
  settled: "払い切り・完了扱い", archived: "過去分（追跡なし）"
};
/** 過去分として閉じた条件（199）。払い切り・完了扱いとは分けて数える。 */
const isArchived = (r: GridRow) => r.settlement.state === "archived";
const SETTLE_KEYS = new Set(["inspection_certificate", "intl_inspection_certificate", "service_completion_notice"]);
const yen = (n: number | null | undefined) => (n === null || n === undefined ? "—" : `¥${Math.round(n).toLocaleString("ja-JP")}`);
const qty = (n: number | null | undefined) => (n === null || n === undefined ? "—" : n.toLocaleString("ja-JP"));
const PAY_LABEL: Record<string, string> = { planned: "予定", approved: "承認済み", paid: "支払済み" };

const total = (r: GridRow): number | null =>
  r.pricingModel === "unit_rate" && r.unitAmount !== null && r.quantity != null ? Math.round(r.unitAmount * r.quantity) : r.flatAmount;
const isLicense = (r: GridRow) => r.kind === "license" || r.pricingModel === "rate";
/** 実績のある回（回の情報が無ければ、行の実績を1回として）。 */
const doneRounds = (r: GridRow): GridRound[] => (r.rounds ?? []).filter((x) => x.eventId !== null);
/** 回ごとの 1 行（実績 │ 検収書・計算書 │ 支払）。summary は「済み n 回」に畳んだ行。 */
interface RoundLine { key: string; event: ReactNode; settle: ReactNode; pay: ReactNode; summary?: boolean }

/**
 * 同じ条件書・発注書の行を縦につなげる鍵（つながないなら null）。
 * 利用許諾は条件書（と向き・相手・作品・個別契約。「計算書を作る」の行き先が同じ）。
 * 発注書は食い違いの札が行ごとに違うので、発注書の食い違いがある行はつながない。
 * 文書がまだ無い行は、行ごとに「＋ 個別契約」「＋ 発注書」を出すのでつながない。
 */
export const docKeyOf = (r: GridRow): string | null => {
  if (isLicense(r)) {
    return r.terms ? `t${r.terms.id}:${r.direction}:${r.counterparty?.id ?? ""}:${r.workId ?? ""}:${r.individual?.id ?? ""}` : null;
  }
  if (r.order) return driftOf(r)?.flagged.some((e) => e.part === "order") ? null : `o${r.order.id}`;
  if (r.onStandalone && r.agreementId) return `s${r.agreementId}`;
  return null;
};

/**
 * 縦につなげる高さ。続く行の鍵が同じなら、先頭の行に下の行の高さを足し、下の行は 0（出さない）。
 * heights は条件ごとの行数（回ごとに分けた行の数）。
 */
export function spansOf<T>(list: T[], heights: number[], keyOf: (x: T) => string | null): number[] {
  const out = [...heights];
  let start = -1;
  list.forEach((x, i) => {
    const k = keyOf(x);
    if (k !== null && start >= 0 && keyOf(list[start]!) === k) { out[start]! += heights[i]!; out[i] = 0; }
    else start = i;
  });
  return out;
}

/**
 * その段の値が、生きている側（条件・予定・実績）とずれている印。何と比べて何が違うかまで出す
 * （「日付が食い違い」だけでは、どの日を直せばよいか分からない）。
 */
function DriftTags({ drift, part }: { drift: Drift | null; part: DriftPart }) {
  const hits = drift?.flagged.filter((e) => e.part === part) ?? [];
  if (!hits.length) return null;
  const fmt = (v: number | string) => (typeof v === "number" ? yen(v) : v);
  return (
    <div className="ledger-tags">
      {hits.map((e) => (
        <span key={e.field} className="tag out" title={`この${e.part === "payment" ? "支払" : "文書"}の${FIELD_LABEL[e.field]}は ${fmt(e.value)}。${e.basisLabel}は ${fmt(e.basis)}。セルを押して「まとめて直す」でそろえられます`}>
          {FIELD_LABEL[e.field]} {fmt(e.value)} ≠ {e.basisLabel} {fmt(e.basis)}
        </span>
      ))}
    </div>
  );
}

function DocLine({ doc, onOpen }: { doc: { id: number; documentNo: string | null; phase: string }; onOpen?: (id: number) => void }) {
  return (
    <div className="ledger-line">
      {onOpen
        ? <button className="linky code" onClick={(e) => { e.stopPropagation(); onOpen(doc.id); }}>{doc.documentNo ?? `#${doc.id}`}</button>
        : <span className="code">{doc.documentNo ?? `#${doc.id}`}</span>}
      <StatusTag kind="document" value={doc.phase} />
    </div>
  );
}

export function WorkLedger(
  { matterId = null, workId = null, forPartyId = null, agreementFilter = null, partyId, reloadKey, onOpenCondition, onOpenDocument, onCompose, onOpenDeals, onFixDrift, onChanged }: {
    /** 案件の中の条件（案件の「条件ごと」）。 */
    matterId?: number | null;
    /** 作品 1 点の条件（作品台帳の「条件ごと」。案件をまたいで全部）。matterId と一方だけ。 */
    workId?: number | null;
    /**
     * 取引先 1 社の条件（作業台の「取引先」の切り口。案件をまたいで全部）。matterId・workId と一方だけ。
     * partyId（読んだ行の中での絞り込み）とは別物。
     */
    forPartyId?: number | null;
    /** 契約で絞る（作業台で契約を選んだとき）。only＝その契約の行、exclude＝どの契約にも入らない行。 */
    agreementFilter?: { only: number[] } | { exclude: number[] } | null;
    partyId?: number | null;
    reloadKey?: number;
    onOpenCondition?: (conditionId: number) => void;
    onOpenDocument?: (documentId: number) => void;
    onCompose?: (conditionIds: number[], eventIds: number[], matterId?: number | null, templateKey?: string | null) => void;
    onOpenDeals?: (conditionId: number) => void;
    onFixDrift?: () => void;
    onChanged?: () => void;
  }
) {
  const flow = useMapLinks();
  const [all, setAll] = useState<GridRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [version, setVersion] = useState(0);
  const [work, setWork] = useState<string>("all");
  const [filter, setFilter] = useState<Filter>("all");
  const [byParty, setByParty] = useState(workId !== null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  /** 済んだ回を開いて見ている条件（既定は畳む）。 */
  const [openRounds, setOpenRounds] = useState<Set<number>>(new Set());
  /** 契約のみの帯で選んだ行（"document:12" / "agreement:108"）。案件に入れるのに使う。 */
  const [pickedContracts, setPickedContracts] = useState<Set<string>>(new Set());
  /** 過去分として完了：理由を入れている間は文字列（既定の理由から始める）。 */
  const [archiving, setArchiving] = useState<string | null>(null);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ conditionId: number; focus: EditFocus } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dups, setDups] = useState<DuplicateView | null>(null);
  const [dupOpen, setDupOpen] = useState<DuplicateGroup | null>(null);
  const [bulk, setBulk] = useState<"docs" | "cancel" | "due" | "drift" | null>(null);
  /** 基本契約・個別契約（発注書）の登録・紐づけのポップアップ。 */
  const [contractDialog, setContractDialog] = useState<{ row: GridRow; mode: ContractDialogMode } | null>(null);
  /** 基本契約・単体契約を巻き直す（新しい契約で置き換える）。種別は契約から引く（ひな形が決まる）。 */
  const [repaper, setRepaper] = useState<RepaperTarget | null>(null);
  const [repaperBusy, setRepaperBusy] = useState(false);
  async function openRepaper(agreementId: number, partyId: number) {
    setRepaperBusy(true);
    try {
      const d = await api.get<{ agreement: { id: number; agreementNo: string | null; title: string; kind: string; domain: string | null;
                                             counterparty: { id: number } } }>(`/agreements/${agreementId}`);
      const a = d.agreement;
      setRepaper({ id: a.id, agreementNo: a.agreementNo, title: a.title, kind: a.kind, domain: a.domain, partyId: a.counterparty?.id ?? partyId });
    } catch (e) { setError((e as ApiError).message); }
    finally { setRepaperBusy(false); }
  }
  /** 「文書をまとめて作る」を開くときのひな形（発注書／検収書のボタンから）。 */
  const [bulkTemplate, setBulkTemplate] = useState<string | null>(null);
  /** 実績を入れる（条件と、次の回）／支払を立てる（条件）。 */
  /**
   * 実績を入れる：queue は続けて入れる条件（押した行から、表示順で実績を入れられる行）。
   * 1件入れたら閉じずに次の条件へ進む（画面が毎回切り替わると、どこまで入れたか分からなくなる）。
   */
  /**
   * 条件を続けて足す。登録しても閉じず、同じ作品・同じ種類（任意で同じ取引先）で次の条件のフォームを出す。
   * 案件の条件は何本も続けて入れるもので、1本ごとに画面が戻ると数が合っているか分からなくなる。
   */
  const [creating, setCreating] = useState<{
    workId: number | null; workTitle: string | null; kind: ConditionEntryKind | null;
    keepParty: boolean; party: { id: number; name: string } | null; made: string[]; seq: number;
  } | null>(null);
  const [adding, setAdding] = useState<{ kind: "event"; queue: number[]; index: number; done: string[] } | { kind: "payment"; conditionId: number } | null>(null);

  useEffect(() => {
    api.get<{ user?: { role: string } }>("/me").then((r) => setIsAdmin(r.user?.role === "admin")).catch(() => setIsAdmin(false));
  }, []);
  useEffect(() => {
    setError(null);
    api.get<{ rows: GridRow[] }>(forPartyId !== null ? `/parties/${forPartyId}/grid`
      : workId !== null ? `/works/${workId}/grid` : `/matters/${matterId}/grid`)
      .then((r) => setAll(r.rows)).catch((e: ApiError) => { setError(e.message); setAll([]); });
    // 重複は案件の中だけ（法務・管理者だけが引ける。引けなければ印を出さないだけ）。
    if (matterId !== null) api.get<DuplicateView>(`/matters/${matterId}/duplicate-conditions`).then(setDups).catch(() => setDups(null));
    else setDups(null);
  }, [matterId, workId, forPartyId, reloadKey, version]);

  const startCreate = (w: { id: number | null; title: string | null }) => {
    setNotice(null);
    setCreating({ workId: w.id, workTitle: w.title, kind: null, keepParty: false, party: null, made: [], seq: 0 });
  };
  const reload = (message?: string) => { if (message) setNotice(message); setVersion((x) => x + 1); onChanged?.(); };

  const dupOf = useMemo(() => {
    const m = new Map<number, DuplicateGroup>();
    for (const g of dups?.groups ?? []) for (const x of g.members) m.set(x.id, g);
    return m;
  }, [dups]);

  const mine = useMemo(() => (all ?? []).filter((r) => {
    if (partyId && r.counterparty?.id !== partyId) return false;
    if (agreementFilter && "only" in agreementFilter) return r.agreementId != null && agreementFilter.only.includes(r.agreementId);
    if (agreementFilter && "exclude" in agreementFilter) return r.agreementId == null || !agreementFilter.exclude.includes(r.agreementId);
    return true;
  }), [all, partyId, agreementFilter]);
  const works = useMemo(() => groupByWork(mine), [mine]);
  const inWork = useMemo(() => mine.filter((r) => work === "all" || String(r.workId ?? "none") === work), [mine, work]);
  const rows = useMemo(() => {
    switch (filter) {
      case "all": return inWork;
      case "stuck": return inWork.filter(isStuck);
      case "unpaid": return inWork.filter((r) => unpaidPayments(r).length > 0);
      case "drift": return applyFilter(inWork, "drift");
      case "openItems": return applyFilter(inWork, "openItems");
      case "settled": return applyFilter(inWork, "settled").filter((r) => !isArchived(r));
      case "archived": return inWork.filter(isArchived);
      case "dup": return inWork.filter((r) => dupOf.has(r.conditionId));
    }
  }, [inWork, filter, dupOf]);
  const counts = useMemo(() => ({
    all: inWork.length, stuck: inWork.filter(isStuck).length,
    unpaid: inWork.filter((r) => unpaidPayments(r).length > 0).length,
    drift: applyFilter(inWork, "drift").length, openItems: applyFilter(inWork, "openItems").length, settled: applyFilter(inWork, "settled").filter((r) => !isArchived(r)).length,
    dup: inWork.filter((r) => dupOf.has(r.conditionId)).length, archived: inWork.filter(isArchived).length
  }), [inWork, dupOf]);

  useEffect(() => {
    setPicked((prev) => new Set([...prev].filter((id) => rows.some((r) => r.conditionId === id))));
  }, [rows]);

  if (error) return <div className="alert">{error}</div>;
  if (!all) return <div className="faint">読み込んでいます…</div>;
  const canWrite = isAdmin || Boolean(onOpenDeals);
  // 契約のみの帯（条件の無い契約）。条件が 1 本も無い案件でも出す（契約だけ管理する案件がある）。
  const bandScope = forPartyId !== null ? { partyId: forPartyId } : workId !== null ? { workId } : matterId !== null ? { matterId } : null;
  const pickContract = (key: string, on: boolean) =>
    setPickedContracts((prev) => { const n = new Set(prev); if (on) n.add(key); else n.delete(key); return n; });
  const afterAssign = (message: string) => { setPicked(new Set()); setPickedContracts(new Set()); reload(message); };
  const band = (cols: number) => bandScope && (
    <ContractBand scope={bandScope} filter={agreementFilter} reloadKey={(reloadKey ?? 0) + version} cols={cols}
                  onOpenDocument={onOpenDocument} canWrite={canWrite} picked={pickedContracts} onPick={pickContract} />
  );
  const assign = (conditionIds: number[]) => {
    if (!canWrite || (conditionIds.length === 0 && pickedContracts.size === 0)) return null;
    const parties = new Set((all ?? []).filter((r) => conditionIds.includes(r.conditionId)).map((r) => r.counterparty?.id ?? null));
    const onlyParty = parties.size === 1 ? [...parties][0] ?? null : null;
    return <AssignBar conditionIds={conditionIds} contractKeys={[...pickedContracts]} workId={workId}
                      counterpartyId={onlyParty} onDone={afterAssign} />;
  };

  const emptyMessage = !all.length
    ? (forPartyId !== null ? "この取引先には、生きている条件明細がありません。"
      : workId !== null ? "この作品には、生きている条件明細がありません。"
      : "この案件には条件明細がありません。一覧の「条件明細」で作るか、すでにある条件を繋いでください。")
    : agreementFilter && !mine.length
    ? ("only" in agreementFilter ? "この契約に紐づく条件明細は、まだありません。" : "どの契約にも紐づかない条件明細はありません。")
    : null;
  if (emptyMessage) {
    return (
      <div className="stack" style={{ gap: 10 }}>
        <div className="faint">{emptyMessage}</div>
        {notice && <div className="note ok">{notice}</div>}
        {assign([])}
        {bandScope && (
          <div className="tablewrap grid-wrap">
            <table className="ledger-table"><tbody>{band(byParty ? 7 : 8)}</tbody></table>
          </div>
        )}
      </div>
    );
  }

  const pickedRows = rows.filter((r) => picked.has(r.conditionId));
  const editRow = editing ? all.find((r) => r.conditionId === editing.conditionId) ?? null : null;

  /** セルを押したとき。管理者はその段を前に出した「まとめて直す」を開く。ほかの人は既存の画面へ。 */
  const press = (r: GridRow, focus: EditFocus) => {
    if (isAdmin) { setNotice(null); setEditing({ conditionId: r.conditionId, focus }); return; }
    if (focus === "condition") onOpenCondition?.(r.conditionId);
    else onOpenDeals?.(r.conditionId);
  };
  const cell = (r: GridRow, focus: EditFocus, body: ReactNode, title: string, rowSpan = 1, extra = "") => (
    <td className={`ledger-cell${extra ? ` ${extra}` : ""}`} rowSpan={rowSpan > 1 ? rowSpan : undefined}
        onClick={() => press(r, focus)} title={isAdmin ? `${title}を直す（ポップアップ）` : title}
        onKeyDown={(e) => { if (e.key === "Enter") press(r, focus); }} tabIndex={0}>
      {body}
    </td>
  );

  const condCell = (r: GridRow) => {
    const drift = driftOf(r);
    const dup = dupOf.get(r.conditionId);
    return (
      <>
        <div className="ledger-name">{r.name}</div>
        {onOpenCondition
          ? <button className="linky code" onClick={(e) => { e.stopPropagation(); onOpenCondition(r.conditionId); }}
                    title="条件明細の画面で開く">{r.conditionNo ?? `#${r.conditionId}`}</button>
          : <div className="faint code">{r.conditionNo ?? `#${r.conditionId}`}</div>}
        <div className="ledger-num">
          {r.pricingModel === "unit_rate" && r.unitAmount !== null && r.quantity != null
            ? <>{yen(total(r))}<span className="faint">（{yen(r.unitAmount)} × {qty(r.quantity)}{r.unitLabel ?? ""}）</span></>
            : conditionAmountLabel(r)}
        </div>
        <div className="ledger-tags">
          <StatusTag kind="condition" value={r.status} /> <SettlementTag settlement={r.settlement} compact />
          {r.schedules.total > 1 && <span className="tag">{r.schedules.done}/{r.schedules.total} 回</span>}
          {drift && drift.flagged.length > 0 && (
            <span className="tag out" title={drift.flagged.map((e) => `${e.part === "order" ? "発注書" : e.part === "settlementDoc" ? "検収書" : e.part === "payment" ? "支払" : "実績"}の${FIELD_LABEL[e.field]}：${typeof e.value === "number" ? yen(e.value) : e.value}（${e.basisLabel}は ${typeof e.basis === "number" ? yen(e.basis) : e.basis}）`).join("\n")}>
              {driftSummary(drift.flagged)}が食い違い</span>
          )}
          {dup && (
            <button className="tag warn linky" onClick={(e) => { e.stopPropagation(); setDupOpen(dup); }}
                    title="相手先・作品・種別・金額・期間・名前が同じ条件明細があります">
              重複 {dup.members.length} 本{dup.keepId === r.conditionId ? "（残す案）" : ""}
            </button>
          )}
        </div>
      </>
    );
  };

  const eventCell = (r: GridRow) => {
    const rs = doneRounds(r);
    const unit = isLicense(r) ? "部" : r.unitLabel ?? "";
    if (rs.length > 1) {
      return rs.map((x) => (
        <div key={x.eventId} className="ledger-line">
          <span className="ledger-seq">{x.seq ? `第${x.seq}回` : "—"}</span>
          <span className="ledger-num">{x.quantity !== null ? `${qty(x.quantity)}${unit} ` : ""}{yen(x.amount)}</span>
          <span className="faint">{x.occurredOn ?? ""}</span>
        </div>
      )).concat(...pendingRounds(r)) as ReactNode;
    }
    // 発注台帳の品目は、受領（校了の通知・みなし受領）で実績が立つ。まだなら台帳での段を出す。
    if (!r.events.count && r.ledger && r.ledger.state !== "drafting") {
      const st = ledgerStage(r.ledger);
      return <><span className={`tag ${st.tone}`}>{st.label}</span>
        <div className="faint" style={{ fontSize: 11.5 }}>校了の通知は台帳で記録</div>{pendingRounds(r)}</>;
    }
    if (!r.events.count) return <><span className="faint">まだ</span>{pendingRounds(r)}</>;
    return (
      <>
        <div className="ledger-num">{r.events.quantity != null ? `${qty(r.events.quantity)}${unit}　` : ""}{yen(r.events.amount ?? null)}</div>
        <div className="faint">{r.events.count > 1 ? `${r.events.count} 件・` : ""}{r.events.latestOn ?? ""}</div>
        {pendingRounds(r)}
      </>
    );
  };
  /** 実績を入れられる行（払い切りでない）。 */
  const takesEvent = (r: GridRow) => !r.settlement.done;
  /** その行の次の回（予定があってまだ実績の無い回）。 */
  const nextSchedule = (r: GridRow) => (r.rounds ?? []).find((x) => x.eventId === null) ?? null;
  /** 押した行から順に、続けて入れる列を組む。 */
  const startEvents = (from: GridRow | null, only?: GridRow[]) => {
    const base = (only ?? rows).filter(takesEvent);
    const i = from ? base.findIndex((r) => r.conditionId === from.conditionId) : 0;
    const queue = (i >= 0 ? base.slice(i) : [from!, ...base]).map((r) => r.conditionId);
    setNotice(null);
    setAdding({ kind: "event", queue, index: 0, done: [] });
  };
  const pendingRounds = (r: GridRow) => {
    const left = (r.rounds ?? []).filter((x) => x.eventId === null);
    const out: ReactElement[] = [];
    if (left.length) out.push(<div key="left" className="faint">あと {left.length} 回（{left.map((x) => x.seq ? `第${x.seq}回` : "").filter(Boolean).join("・")}）</div>);
    // 払い切った条件には足さない。次の回（予定があればその回）に入れる。
    if (canWrite && !r.settlement.done) {
      out.push(<button key="add" className="btn btn-sm ledger-add" onClick={(e) => { e.stopPropagation(); startEvents(r); }}>
        ＋ 実績を入れる{left[0]?.seq ? `（第${left[0].seq}回）` : ""}</button>);
    }
    return out;
  };
  /** 支払を立てられる文書（決定済みの検収書・計算書で、まだ支払の無いもの）。 */
  /** まだ計算書・検収書に載っていない実績（一括の利用料の計算書に載せる）。 */
  const unbilledEventIds = (r: GridRow): number[] => {
    const rs = doneRounds(r);
    if (rs.length) return rs.filter((x) => !x.doc).map((x) => x.eventId!);
    return r.events.latestId && !r.settlementDoc ? [r.events.latestId] : [];
  };
  const payableDocs = (r: GridRow) => {
    const rs = doneRounds(r);
    const seen = new Map<number, { id: number; documentNo: string | null; seq: number | null }>();
    for (const x of rs) if (x.doc && x.doc.status === "issued" && !x.payment && !seen.has(x.doc.id)) seen.set(x.doc.id, { id: x.doc.id, documentNo: x.doc.documentNo, seq: x.seq });
    if (!rs.length && r.settlementDoc && r.settlementDoc.phase !== "draft" && !r.payment) seen.set(r.settlementDoc.id, { id: r.settlementDoc.id, documentNo: r.settlementDoc.documentNo, seq: null });
    return [...seen.values()];
  };
  /** 支払の無い実績（検収書が無くても、実績から支払を立てられる。作る順番は 実績 → 支払 → 検収書）。 */
  const unpaidEvents = (r: GridRow) => {
    const rs = doneRounds(r).filter((x) => !x.payment);
    if (rs.length) return rs.map((x) => ({ eventId: x.eventId!, seq: x.seq, amount: x.amount, occurredOn: x.occurredOn }));
    if (!doneRounds(r).length && r.events.latestId && !r.payment) return [{ eventId: r.events.latestId, seq: null, amount: r.events.amount ?? null, occurredOn: r.events.latestOn }];
    return [];
  };
  const addPayButton = (r: GridRow) => {
    const docs = payableDocs(r), evs = unpaidEvents(r);
    if (!canWrite || (!docs.length && !evs.length) || r.settlement.done) return null;
    return <button className="btn btn-sm ledger-add" onClick={(e) => { e.stopPropagation(); setNotice(null); setAdding({ kind: "payment", conditionId: r.conditionId }); }}
                   title={docs.length ? "決定済みの検収書・計算書から立てる" : "実績から立てる（検収書はあとで。検収書は支払の期日を印字します）"}>＋ 支払を立てる{docs.length > 1 ? `（${docs.length} 枚）` : ""}</button>;
  };

  const settleCell = (r: GridRow) => {
    const rs = doneRounds(r);
    if (rs.length > 1) {
      return rs.map((x) => (
        <div key={x.eventId} className="ledger-line">
          <span className="ledger-seq">{x.seq ? `第${x.seq}回` : "—"}</span>
          {x.doc ? <DocLine doc={x.doc} onOpen={onOpenDocument} /> : <span className="faint">まだ</span>}
        </div>
      ));
    }
    if (r.settlementDoc) return <DocLine doc={r.settlementDoc} onOpen={onOpenDocument} />;
    return r.events.count
      ? <span className="faint">まだ{isLicense(r) ? "（計算書）" : ""}</span>
      : <span className="faint">—</span>;
  };

  const payLine = (p: NonNullable<GridRound["payment"]>) => (
    <>
      <span className="code">{p.paymentNo ?? `#${p.id}`}</span>
      <span className={`tag ${p.status === "paid" ? "ok" : ""}`}>{PAY_LABEL[p.status] ?? p.status}</span>
      <span className="faint">{p.status === "paid" ? p.paidOn ?? "" : p.dueOn ? `期日 ${p.dueOn}` : ""}</span>
    </>
  );
  const payCell = (r: GridRow) => {
    const rs = doneRounds(r);
    const line = payLine;
    if (rs.length > 1) {
      return <>{rs.map((x) => (
        <div key={x.eventId} className="ledger-line">
          <span className="ledger-seq">{x.seq ? `第${x.seq}回` : "—"}</span>
          {x.payment ? line(x.payment) : <span className="faint">まだ</span>}
        </div>
      ))}{addPayButton(r)}</>;
    }
    if (r.payment) return <div className="ledger-line">{line({ ...r.payment, amount: r.payment.amount ?? 0 })}</div>;
    return <><span className="faint">{r.settlementDoc ? "まだ" : "—"}</span>{addPayButton(r)}</>;
  };

  /**
   * 複数回の条件は、回ごとに 1 行（実績 │ 検収書・計算書 │ 支払）にそろえる。その回の実績・文書・支払が横に並ぶ。
   * 支払まで済んだ回は、直近の 1 回を残して「済み n 回」の 1 行に畳む（押すと開く）。
   * 1 回だけの条件は null（今までどおり 1 行のセル）。
   */
  const roundLines = (r: GridRow): RoundLine[] | null => {
    const rs = doneRounds(r);
    if (rs.length <= 1) return null;
    const unit = isLicense(r) ? "部" : r.unitLabel ?? "";
    const last = rs[rs.length - 1]!;
    const closed = rs.filter((x) => x !== last && x.payment?.status === "paid");
    const canFold = closed.length >= 2;
    const folded = canFold && !openRounds.has(r.conditionId);
    const lines: RoundLine[] = [];
    if (canFold) {
      const toggle = (e: { stopPropagation: () => void }) => {
        e.stopPropagation();
        setOpenRounds((prev) => { const n = new Set(prev); if (n.has(r.conditionId)) n.delete(r.conditionId); else n.add(r.conditionId); return n; });
      };
      const q = closed.some((x) => x.quantity !== null) ? closed.reduce((n, x) => n + (x.quantity ?? 0), 0) : null;
      const amount = closed.reduce((n, x) => n + (x.amount ?? 0), 0);
      const from = closed[0]!.occurredOn, to = closed[closed.length - 1]!.occurredOn;
      const docs = new Set(closed.map((x) => x.doc?.id).filter((x): x is number => x != null)).size;
      const paidOn = closed.map((x) => x.payment?.paidOn ?? "").filter(Boolean).sort().at(-1) ?? null;
      lines.push({
        key: "fold", summary: true,
        event: (
          <div className="ledger-line">
            <span className="ledger-seq">済み {closed.length} 回</span>
            <span className="ledger-num">{q !== null ? `${qty(q)}${unit} ` : ""}{yen(amount)}</span>
            <span className="faint">{from && to ? `${from} 〜 ${to}` : ""}</span>
            <button className="linky" onClick={toggle} aria-expanded={!folded}>{folded ? "開く" : "畳む"}</button>
          </div>
        ),
        settle: folded ? <span className="faint">{isLicense(r) ? "計算書" : "検収書"} {docs} 枚</span> : null,
        pay: folded ? <div className="ledger-line"><span className="tag ok">支払済み {closed.length} 件</span>{paidOn && <span className="faint">最終 {paidOn}</span>}</div> : null
      });
    }
    for (const x of rs) {
      if (folded && closed.includes(x)) continue;
      lines.push({
        key: `e${x.eventId}`,
        event: (
          <div className="ledger-line">
            {x.seq ? <span className="ledger-seq">第{x.seq}回</span> : null}
            <span className="ledger-num">{x.quantity !== null ? `${qty(x.quantity)}${unit} ` : ""}{yen(x.amount)}</span>
            <span className="faint">{x.occurredOn ?? ""}</span>
          </div>
        ),
        settle: x.doc ? <DocLine doc={x.doc} onOpen={onOpenDocument} /> : <span className="faint">まだ</span>,
        pay: x.payment ? <div className="ledger-line">{payLine(x.payment)}</div> : <span className="faint">まだ</span>
      });
    }
    // 次の回・実績を入れる・支払を立てる・食い違いは、いちばん下の行に。
    const tail = lines[lines.length - 1]!;
    tail.event = <>{tail.event}{pendingRounds(r)}</>;
    tail.settle = <>{tail.settle}<DriftTags drift={driftOf(r)} part="settlementDoc" /></>;
    tail.pay = <>{tail.pay}{addPayButton(r)}<DriftTags drift={driftOf(r)} part="payment" /></>;
    return lines;
  };

  /** 次の文書へ。セルを押すと「まとめて直す」が開くので、押したことを外へ伝えない。 */
  const next = (label: string, go: () => void, title: string) => (
    <button className="btn btn-sm ledger-next" onClick={(e) => { e.stopPropagation(); go(); }} title={title}>→ {label}</button>
  );
  /** 契約の登録・紐づけのポップアップを開くボタン（セルを押したときの「まとめて直す」は開かない）。 */
  const contractButton = (r: GridRow, mode: ContractDialogMode, label: string, title: string) => canWrite && !r.settlement.done && (
    <button className="btn btn-sm ledger-next" title={title}
            onClick={(e) => { e.stopPropagation(); setContractDialog({ row: r, mode }); }}>＋ {label}</button>
  );
  /** 基本契約の段：条件が載っている契約の根（基本契約・単体契約）。 */
  const contractCell = (r: GridRow, rowSpan = 1) => {
    const c = r.contract;
    const span = rowSpan > 1 ? rowSpan : undefined;
    if (!c) return (
      <td className="ledger-plain" rowSpan={span}>
        <span className="faint">{isLicense(r) ? "なし" : "なし（発注書の約款）"}</span>
        {contractButton(r, "master", "基本契約", "既存の基本契約から選ぶか、新しく登録（ファイル・クラウドサインも）して、この条件を載せる")}
      </td>
    );
    return (
      <td className="ledger-plain" rowSpan={span}>
        <div className="ledger-line">
          {flow.agreement
            ? <button className="linky code" onClick={() => flow.agreement!(c.id)} title="契約の画面で開く">{c.agreementNo ?? `#${c.id}`}</button>
            : <span className="code">{c.agreementNo ?? `#${c.id}`}</span>}
          <span className="tag">{c.kind === "standalone" ? "単体契約" : "基本契約"}</span>
        </div>
        {c.title && <div className="faint" style={{ fontSize: 11.5 }}>{c.title}</div>}
        {/* 巻き直す：新しい契約で置き換える（条件明細と個別契約を引き継げる）。終了した契約には出さない。 */}
        {canWrite && c.status !== "terminated" && r.counterparty && (
          <button className="btn btn-sm ledger-next" disabled={repaperBusy}
                  title="新しい契約を立てて、この契約を置き換える。条件明細と個別契約を新契約へ引き継げる"
                  onClick={(e) => { e.stopPropagation(); void openRepaper(c.id, r.counterparty!.id); }}>巻き直す</button>
        )}
      </td>
    );
  };
  /**
   * 個別の契約の段：業務委託は発注書（単体契約ならその契約が兼ねる）、利用許諾は条件書。
   * 次の文書（発注書・単体契約 → 検収書、条件書 → 計算書）へ行くボタンもここに出す。
   */
  /** 個別契約（基本契約の下の契約）。条件書の文書がまだ無くても、契約そのものを出す。 */
  const individualLine = (r: GridRow) => {
    const ind = r.individual;
    if (!ind) return null;
    return (
      <>
        <div className="ledger-line">
          <span className="tag">個別契約</span>
          {flow.agreement
            ? <button className="linky code" onClick={(e) => { e.stopPropagation(); flow.agreement!(ind.id); }} title="契約の画面で開く">{ind.agreementNo ?? `#${ind.id}`}</button>
            : <span className="code">{ind.agreementNo ?? `#${ind.id}`}</span>}
        </div>
        {ind.title && <div className="faint" style={{ fontSize: 11.5 }}>{ind.title}</div>}
      </>
    );
  };
  const docCell = (r: GridRow, run: GridRow[] = [r]) => {
    if (isLicense(r)) {
      const partyId = r.counterparty?.id ?? null;
      return <>
        {r.terms ? <DocLine doc={r.terms} onOpen={onOpenDocument} />
          : r.individual ? <>{individualLine(r)}<div className="faint" style={{ fontSize: 11.5 }}>条件書の文書はまだ</div></>
          : <span className="faint">まだ</span>}
        {r.terms && r.individual && <div className="faint" style={{ fontSize: 11.5 }}>個別契約 {r.individual.agreementNo ?? `#${r.individual.id}`}</div>}
        {!r.terms && contractButton(r, "individual", r.individual ? "条件書を上げる" : "個別契約",
          r.individual ? "この個別契約の条件書（PDF）を上げる。番号は個別契約の番号のまま" : "既存の文書から選ぶか、条件明細から引用して個別契約（利用許諾条件書）を登録する")}
        {r.direction !== "out" && r.pricingModel === "fixed"
          // 一括の利用料（定額。イラストなど）は回の台帳に出ない。実績から計算書を直接作る（料率は掛けない）。
          ? onCompose && unbilledEventIds(r).length > 0
            && next("計算書を作る", () => onCompose([r.conditionId], unbilledEventIds(r), matterId, "royalty_statement"),
                    "一括の利用料。まだ計算書に載っていない実績で計算書を作る（実績の金額をそのまま払う）")
          // ボードゲームの許諾料（自社販売・他社販売・再許諾）は、作品のページの「許諾料の計算書」で作る（入口は 1 つ）。
          : r.direction !== "out" && isGameUsage(r.usageType) && r.workId
          ? next("計算書を作る", () => openWorkRoyalty(r.workId!), "作品のページの「許諾料の計算書」を開いて、明細を足して計算書を作る")
          : r.direction !== "out" && r.terms && r.terms.phase !== "draft" && partyId !== null && flow.royalty
          && next("計算書を作る", () => flow.royalty!({ partyId, workId: r.workId }),
                  "作品 › 利用許諾計算の台帳（作家 × 作品）を開いて、回ごとに計算書を作る")}
      </>;
    }
    // 同じ発注書・単体契約の行をまとめたときは、どれか 1 本でも検収できれば出す。
    const settleable = run.some((x) => x.events.count > 0 && !x.settlement.done);
    if (r.order) {
      const order = r.order;
      return <>
        <DocLine doc={order} onOpen={onOpenDocument} /><DriftTags drift={driftOf(r)} part="order" />
        {r.ledger && <OrderLedgerTag ledger={r.ledger} />}
        {settleable && order.phase !== "draft" && flow.settle
          && next("検収書を作る", () => flow.settle!({ kind: "order", id: order.id }), "支払文書 › 発注書から検収書 を、この発注書を選んだ状態で開く")}
      </>;
    }
    if (r.onStandalone && r.agreementId) {
      const agreementId = r.agreementId;
      return <>
        <div className="ledger-line"><span className="tag">単体契約</span><span className="code">{r.contract?.agreementNo ?? `#${agreementId}`}</span></div>
        <div className="faint" style={{ fontSize: 11.5 }}>契約書が発注書を兼ねる</div>
        {settleable && flow.settle
          && next("検収書を作る", () => flow.settle!({ kind: "agreement", id: agreementId }), "支払文書 › 発注書から検収書 を、この単体契約を選んだ状態で開く")}
      </>;
    }
    // 発注台帳で作っている（まだ発行していない）。
    if (r.ledger) return <OrderLedgerTag ledger={r.ledger} />;
    if (r.orderRef) return <span className="faint code">{r.orderRef}（外部）</span>;
    if (r.individual) return <>{individualLine(r)}{contractButton(r, "individual", "発注書", "既存の文書から選ぶか、発注書の PDF を登録する（無ければ番号だけ取る）")}</>;
    return <><span className="faint">まだ</span>{contractButton(r, "individual", "発注書", "既存の文書から選ぶか、発注書の PDF を登録する（無ければ番号だけ取る）")}</>;
  };

  /** 上段＝IN（当社が払う）、下段＝OUT（当社が受け取る）。段ごとに列の呼び名を変える。 */
  const SECTIONS = [
    { key: "in" as const, title: "IN", sub: "当社が払う（発注・取得）",
      doc: ["発注書・利用許諾条件書", "単体契約は契約書が兼ねる"], event: ["実績", "納品・検収／報告部数"],
      settle: ["支払文書", "検収書・計算書"], pay: ["支払", "回ごと"] },
    { key: "out" as const, title: "OUT", sub: "当社が受け取る（許諾）",
      doc: ["利用許諾条件書", "相手と結ぶ条件書"], event: ["実績", "利用報告"],
      settle: ["計算書", "回ごと"], pay: ["入金", "回ごと"] }
  ];
  const cols = byParty ? 7 : 8;
  const sectionHead = (sec: (typeof SECTIONS)[number], secRows: GridRow[]) => [
    <tr key={`s${sec.key}`} className="ledger-sec">
      <td colSpan={cols}><b>{sec.title}</b><span>{sec.sub}</span><span className="faint">条件 {secRows.length} 本</span></td>
    </tr>,
    <tr key={`h${sec.key}`} className="ledger-colhead">
      <th style={{ width: 28 }}>
        <input type="checkbox" aria-label={`${sec.title} の条件をすべて選ぶ`}
               checked={secRows.length > 0 && secRows.every((r) => picked.has(r.conditionId))}
               onChange={(e) => setPicked((prev) => {
                 const n = new Set(prev);
                 for (const r of secRows) { if (e.target.checked) n.add(r.conditionId); else n.delete(r.conditionId); }
                 return n;
               })} />
      </th>
      {!byParty && <th className="stage-hd">取引先</th>}
      <th className="stage-hd">基本契約<span className="stage-sub">基本契約・単体契約</span></th>
      <th className="stage-hd">{sec.doc[0]}<span className="stage-sub">{sec.doc[1]}</span></th>
      <th className="stage-hd">条件<span className="stage-sub">番号・金額</span></th>
      <th className="stage-hd">{sec.event[0]}<span className="stage-sub">{sec.event[1]}</span></th>
      <th className="stage-hd">{sec.settle[0]}<span className="stage-sub">{sec.settle[1]}</span></th>
      <th className="stage-hd">{sec.pay[0]}<span className="stage-sub">{sec.pay[1]}</span></th>
    </tr>
  ];
  /**
   * 条件 1 本ぶんの行。複数回の条件は回ごとに行を分け（roundLines）、左の列は縦につなげる。
   * span.contract・span.doc：同じ基本契約・同じ条件書（発注書）が続くとき、最初の行が下の行ぶんまで
   * 縦につなげる高さ。0 なら上の行につながっているので出さない。
   */
  const rowsOf = (r: GridRow, lines: RoundLine[] | null, span: { contract: number; doc: number; run: GridRow[] }) => {
    const n = lines?.length ?? 1;
    const cls = `${picked.has(r.conditionId) ? "sel" : ""}${editing?.conditionId === r.conditionId ? " ledger-editing" : ""}`;
    const left = (
      <>
        <td rowSpan={n > 1 ? n : undefined}>
          <input type="checkbox" checked={picked.has(r.conditionId)} aria-label={`${r.conditionNo ?? r.conditionId} を選ぶ`}
                 onChange={(e) => setPicked((prev) => { const s = new Set(prev); if (e.target.checked) s.add(r.conditionId); else s.delete(r.conditionId); return s; })} /></td>
        {!byParty && (
          <td rowSpan={n > 1 ? n : undefined}>{r.counterparty ? <b>{r.counterparty.name}</b> : <span className="faint">（相手先なし）</span>}
            <div className="faint" style={{ fontSize: 11.5 }}>{isLicense(r) ? "利用許諾" : "業務委託"}</div></td>
        )}
        {span.contract > 0 && contractCell(r, span.contract)}
        {span.doc > 0 && cell(r, "order", docCell(r, span.run), isLicense(r) ? "利用許諾条件書" : "発注書", span.doc)}
        {cell(r, "condition", condCell(r), "条件", n)}
      </>
    );
    if (!lines) {
      return [
        <tr key={r.conditionId} className={cls}>
          {left}
          {cell(r, "event", eventCell(r), "実績")}
          {cell(r, "settlement", <>{settleCell(r)}<DriftTags drift={driftOf(r)} part="settlementDoc" /></>, "検収書・計算書")}
          {cell(r, "payment", <>{payCell(r)}<DriftTags drift={driftOf(r)} part="payment" /></>, "支払")}
        </tr>
      ];
    }
    return lines.map((ln, i) => (
      <tr key={`${r.conditionId}-${ln.key}`}
          className={`${cls} wl-round${i === lines.length - 1 ? " wl-round-last" : ""}${ln.summary ? " wl-round-sum" : ""}`}>
        {i === 0 && left}
        {cell(r, "event", ln.event, "実績", 1, "wl-rc")}
        {cell(r, "settlement", ln.settle, "検収書・計算書", 1, "wl-rc")}
        {cell(r, "payment", ln.pay, "支払", 1, "wl-rc")}
      </tr>
    ));
  };
  /** 同じ基本契約・同じ条件書（発注書）が続く行を縦につなげて、まとめた行を返す。 */
  const rowsOfGroup = (list: GridRow[]) => {
    const lines = list.map(roundLines);
    const heights = lines.map((l) => l?.length ?? 1);
    const contractKey = (r: GridRow) => (r.contract ? `c${r.contract.id}` : null);
    const contract = spansOf(list, heights, contractKey);
    const doc = spansOf(list, heights, docKeyOf);
    return list.flatMap((r, i) => {
      // つなげた条件書のセルの「検収書を作る」は、つないだ行のどれかで検収できれば出す。
      let run = [r];
      if (doc[i]! > 0) {
        const k = docKeyOf(r);
        run = [r];
        for (let j = i + 1; k !== null && j < list.length && doc[j] === 0; j++) run.push(list[j]!);
      }
      return rowsOf(r, lines[i]!, { contract: contract[i]!, doc: doc[i]!, run });
    });
  };

  const groupHead = (key: string, title: string, sub: string, add?: { id: number | null; title: string | null }) => (
    <tr key={`g${key}`} className="grid-grp"><td colSpan={cols}><b>{title}</b><span className="faint">　{sub}</span>
      {add && canWrite && <button className="linky" style={{ marginLeft: 10 }} onClick={() => startCreate(add)}>＋ この作品に条件を足す</button>}</td></tr>
  );
  const grouped = (secKey: string, secRows: GridRow[]) => byParty
    ? groupByParty(secRows).flatMap((g) => [groupHead(`${secKey}p${g.id}`, g.name, `条件 ${g.tally.conditions} 本`), ...rowsOfGroup(g.rows)])
    : groupByWork(secRows).flatMap((g) => [groupHead(`${secKey}w${g.id}`, g.title,
        `条件 ${g.tally.conditions} 本${g.tally.amount ? `・${yen(g.tally.amount)}` : ""}${g.tally.stuck ? `・止まり ${g.tally.stuck}` : ""}${g.tally.unpaid ? `・未払い ${g.tally.unpaid}` : ""}`,
        { id: g.id, title: g.id === null ? null : g.title }),
        ...rowsOfGroup(g.rows)]);
  const body = SECTIONS.flatMap((sec) => {
    const secRows = rows.filter((r) => (r.direction === "out" ? "out" : "in") === sec.key);
    return secRows.length ? [...sectionHead(sec, secRows), ...grouped(sec.key, secRows)] : [];
  });

  return (
    <div className={`wledger${workId !== null ? " wledger-single" : ""}`}>
      {workId === null && <nav className="ledger-works" aria-label="作品">
        <div className="faint ledger-works-hd">作品で選ぶ</div>
        {[{ key: "all", title: "すべての作品", tally: groupByWork(mine).reduce((t, g) => ({ conditions: t.conditions + g.tally.conditions, stuck: t.stuck + g.tally.stuck, unpaid: t.unpaid + g.tally.unpaid }), { conditions: 0, stuck: 0, unpaid: 0 }) },
          ...works.map((g) => ({ key: String(g.id ?? "none"), title: g.title, tally: g.tally }))].map((w) => (
          <button key={w.key} className="ledger-work" aria-pressed={work === w.key} onClick={() => setWork(w.key)}>
            <span className="t">{w.title}</span><span className="n">{w.tally.conditions}</span>
            <span className="s">
              {w.tally.stuck ? <span><i className="dot stop" />止まり {w.tally.stuck}</span> : <span><i className="dot ok" />流れている</span>}
              {w.tally.unpaid > 0 && <span><i className="dot chg" />未払い {w.tally.unpaid}</span>}
            </span>
          </button>
        ))}
      </nav>}

      <div className="stack" style={{ gap: 10, minWidth: 0 }}>
        <div className="stagefilter">
          <span className="faint">絞る</span>
          {(Object.keys(FILTER_LABEL) as Filter[]).filter((f) => (f !== "dup" || counts.dup > 0) && (f !== "archived" || counts.archived > 0) && (f !== "openItems" || counts.openItems > 0)).map((f) => (
            <button key={f} className="chip" aria-pressed={filter === f} onClick={() => setFilter(f)}>{FILTER_LABEL[f]} {counts[f]}</button>
          ))}
          {onFixDrift && counts.drift > 0 && <button className="btn btn-sm" onClick={onFixDrift}>食い違いをまとめて直す画面へ</button>}
          {canWrite && (
            <button className="btn btn-sm primary" onClick={() => { const g = workId !== null ? works[0] : works.find((x) => String(x.id ?? "none") === work); startCreate(g ? { id: g.id, title: g.title } : { id: workId, title: null }); }}
                    title="登録しても閉じずに、次の条件のフォームが出ます">＋ 条件を続けて足す{work !== "all" ? `（${works.find((x) => String(x.id ?? "none") === work)?.title ?? ""}）` : ""}</button>
          )}
          <label className="row" style={{ gap: 5, marginLeft: "auto" }}>
            <input type="checkbox" checked={byParty} onChange={(e) => setByParty(e.target.checked)} />
            <span className="faint">取引先でまとめる</span>
          </label>
        </div>

        {dups && dups.summary.groups > 0 && filter !== "dup" && (
          <div className="note warn row" style={{ gap: 8, flexWrap: "wrap" }}>
            <span>同じ内容の条件明細が <b>{dups.summary.groups} 組（{dups.summary.conditions} 本）</b>あります。行の「重複」を押すと、その場で畳めます。</span>
            <button className="btn btn-sm" onClick={() => setFilter("dup")}>重複だけ出す</button>
          </div>
        )}

        {pickedRows.length > 0 && (
          <div className="bulkbar">
            <b>{pickedRows.length} 本を選んでいます</b>
            {canWrite && <button className="btn btn-sm primary" disabled={!pickedRows.some(takesEvent)} onClick={() => startEvents(null, pickedRows)}>実績を続けて入れる（{pickedRows.filter(takesEvent).length}）</button>}
            {/* 文書の動線：発注書（条件の文書）・検収書（実績の文書）はひな形を決めて開く。
                契約書＋発注書のセットなど、ひな形を組んで作るものは作業テーブルへ（選んだ条件を渡す）。 */}
            {onCompose && (
              <button className="btn btn-sm" disabled={!pickedRows.some((r) => !isLicense(r))}
                      onClick={() => onCompose(pickedRows.filter((r) => !isLicense(r)).map((r) => r.conditionId), [], matterId, "purchase_order")}
                      title="選んだ条件（利用許諾を除く）で発注台帳を作る（相手先ごとに 1 冊。発注書は台帳から出す）">
                発注台帳を作る{pickedRows.some((r) => !r.order && !r.orderRef && !isLicense(r)) ? `（まだ ${pickedRows.filter((r) => !r.order && !r.orderRef && !isLicense(r)).length}）` : ""}</button>
            )}
            <button className="btn btn-sm" disabled={!planDocs(pickedRows, "each", true).some((p) => p.rows.length)}
                    onClick={() => { setBulkTemplate("inspection_certificate"); setBulk("docs"); }}
                    title="まだ検収書に載っていない実績を回ごとに拾って、検収書・計算書の下書きを作る">
              検収書・計算書を作る（{planDocs(pickedRows, "each", true).filter((p) => p.rows.length).length}）</button>
            {onCompose && (
              <button className="btn btn-sm" onClick={() => onCompose(pickedRows.map((r) => r.conditionId), [], matterId, null)}
                      title="作業テーブルを選んだ条件で開く。契約書（基本契約・単体契約）と発注書のセット、既にある文書を繋ぐ、外の文書の登録はこちら">
                作業テーブルで作る（契約書・セット）</button>
            )}
            <button className="btn btn-sm" onClick={() => { setBulkTemplate(null); setBulk("docs"); }}>ほかのひな形で</button>
            {isAdmin && (
              <button className={`btn btn-sm${pickedRows.some(hasDrift) ? " primary" : ""}`} onClick={() => setBulk("drift")}
                      title="行＝条件 × 列＝段 の表で、条件・予定・実績・支払（正）を直し、発注書・検収書を一度に作り直す">
                食い違いをそろえる（表）{pickedRows.some(hasDrift) ? `（${pickedRows.filter(hasDrift).length}）` : ""}</button>
            )}
            {isAdmin && <button className="btn btn-sm" onClick={() => setBulk("due")}>支払日をそろえる</button>}
            {isAdmin && <button className="btn btn-sm danger" disabled={!pickedRows.some((r) => unpaidPayments(r).length)} onClick={() => setBulk("cancel")}>
              未払いの支払を取り消す（{pickedRows.reduce((n, r) => n + unpaidPayments(r).length, 0)}）</button>}
            {canWrite && pickedRows.some((r) => !r.settlement.done) && archiving === null && (
              <button className="btn btn-sm" onClick={() => setArchiving("過去分のため検収・支払を追跡しない")}
                      title="過去の検収・支払を追いきれない条件を、完了扱いとは別の「過去分（追跡なし）」で閉じる。条件の画面で取り消せます">
                過去分として完了（{pickedRows.filter((r) => !r.settlement.done).length}）</button>
            )}
            <button className="btn btn-sm" onClick={() => setPicked(new Set())}>選び直す</button>
            {archiving !== null && (
              <div className="archive-row">
                <b>過去分として完了</b>
                <span className="faint">{pickedRows.filter((r) => !r.settlement.done).length} 本を閉じます（払い切り・完了扱いとは別の状態。止まりから外れます）</span>
                <input className="inline-input" style={{ maxWidth: 360 }} value={archiving} aria-label="閉じる理由"
                       onChange={(e) => setArchiving(e.target.value)} />
                <button className="btn btn-sm primary" disabled={archiveBusy} onClick={async () => {
                  setArchiveBusy(true); setArchiveError(null);
                  try {
                    const ids = pickedRows.filter((r) => !r.settlement.done).map((r) => r.conditionId);
                    const r = await api.post<{ archived: number[]; skipped: Array<{ conditionId: number; reason: string }> }>(
                      "/conditions/archive", { conditionIds: ids, reason: archiving });
                    setArchiving(null); setPicked(new Set());
                    reload(`${r.archived.length} 本を過去分（追跡なし）で閉じました${r.skipped.length ? `（${r.skipped.length} 本は飛ばしました：${[...new Set(r.skipped.map((x) => x.reason))].join("／")}）` : ""}`);
                  } catch (e) { setArchiveError(e instanceof ApiError ? e.message : String(e)); }
                  finally { setArchiveBusy(false); }
                }}>{archiveBusy ? "閉じています…" : "閉じる"}</button>
                <button className="btn btn-sm" onClick={() => { setArchiving(null); setArchiveError(null); }}>やめる</button>
                {archiveError && <div className="alert" style={{ flexBasis: "100%" }}>{archiveError}</div>}
              </div>
            )}
            {/* 作品・案件に入れる：選んだ帯に入れて、貼り付いたまま一緒に動かす。 */}
            {assign(pickedRows.map((r) => r.conditionId))}
          </div>
        )}

        {notice && <div className="note ok">{notice}</div>}
        {pickedRows.length === 0 && assign([])}

        <div className="tablewrap grid-wrap">
          <table className="ledger-table">
            <tbody>
              {body}
              {!rows.length && <tr><td colSpan={cols} className="faint">{FILTER_LABEL[filter]} に当てはまる条件はありません。</td></tr>}
              {band(cols)}
            </tbody>
          </table>
        </div>
        {isAdmin && <p className="faint" style={{ margin: 0 }}>セルを押すと、その段を開いた「まとめて直す」がポップアップで出ます。右に 発注書・条件明細・実績・支払・検収書 の前後（保存前の試算）。</p>}
      </div>

      {repaper && (
        <RepaperDialog target={repaper} onClose={() => setRepaper(null)}
          onDone={(message) => reload(message)}
          onOpenAgreement={flow.agreement} onComposeContract={flow.composeContract} />
      )}
      {contractDialog && (
        <ContractDialog row={contractDialog.row} mode={contractDialog.mode}
          onClose={() => setContractDialog(null)}
          onDone={(message) => { setContractDialog(null); reload(message); }} />
      )}
      {editRow && editing && (
        <Modal wide title={<>{editRow.counterparty?.name ?? ""}　{editRow.name}　<span className="faint code">{editRow.conditionNo ?? `#${editRow.conditionId}`}</span></>}
               onClose={() => setEditing(null)}>
          <table className="lb-modal-table"><tbody><tr>
            <GridRowEdit row={editRow} focus={editing.focus} colSpan={1} onOpenDocument={onOpenDocument}
              onCancel={() => setEditing(null)}
              onDone={(message) => { setEditing(null); reload(message); }} />
          </tr></tbody></table>
          <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: "wrap" }}>
            {onOpenCondition && <button className="linky" onClick={() => onOpenCondition(editRow.conditionId)}>条件明細の画面で開く</button>}
            {onOpenDeals && <button className="linky" onClick={() => { setEditing(null); onOpenDeals(editRow.conditionId); }}>実績を入れる・支払を立てる（取引管理）</button>}
          </div>
        </Modal>
      )}

      {dupOpen && (
        <DuplicateDialog matterId={matterId!} group={dupOpen} onOpenCondition={onOpenCondition}
          onClose={() => setDupOpen(null)} onDone={(m) => { setDupOpen(null); reload(m); }} />
      )}
      {creating && (() => {
        const c = creating;
        const finish = () => { setCreating(null); if (c.made.length) reload(`条件明細を ${c.made.length} 本登録しました：${c.made.join("・")}`); };
        const workOptions = works.filter((g) => g.id !== null).map((g) => ({ id: g.id!, title: g.title, workCode: null }));
        return (
          <Modal wide title={<>条件を続けて足す{c.workTitle ? <>　<span className="faint">{c.workTitle}</span></> : null}</>} onClose={finish}>
            <div className="row ledger-queue" style={{ gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 10 }}>
              <b>{c.made.length + 1} 本目</b>
              <span className="faint">登録しても閉じません。同じ作品{c.kind ? "・同じ種類" : ""}で次のフォームが出ます</span>
              {c.made.length > 0 && <span className="tag ok">登録した {c.made.length}：{c.made.join("・")}</span>}
              {c.party && (
                <label className="row" style={{ gap: 4 }}>
                  <input type="checkbox" checked={c.keepParty} onChange={(e) => setCreating({ ...c, keepParty: e.target.checked })} />
                  <span className="faint">次も {c.party.name} で</span>
                </label>
              )}
              <button className="btn btn-sm" style={{ marginLeft: "auto" }} onClick={finish}>{c.made.length ? "ここで終わる" : "やめる"}</button>
            </div>
            <ConditionEntryForm key={c.seq} initialKind={c.kind}
              preset={{ matterId, workId: c.workId, workTitle: c.workTitle, workOptions,
                        ...(c.keepParty && c.party ? { counterpartyId: c.party.id, counterpartyName: c.party.name } : {}) }}
              onDone={async (made) => {
                // 「1 本だけ」と OUT は案件に繋がらないので、ここで繋ぐ（セット系は matterId 付きでサーバが繋ぐ。重ねても断られない）。
                if (matterId !== null) {
                  try { await api.post(`/matters/${matterId}/conditions`, { conditionIds: made.conditionIds }); }
                  catch (e) { setNotice(`案件に繋げませんでした：${(e as ApiError).message}`); }
                }
                // 表は裏で読み直し、フォームは同じ作品・種類で出し直す。取引先は作った条件から引いて「次も同じで」に使う。
                setVersion((x) => x + 1); onChanged?.();
                const kind = ENTRY_KINDS.find((k) => k.templateKey && k.templateKey === made.templateKey)?.value ?? c.kind;
                let party = c.party;
                let labels: string[] = made.conditionIds.map((id) => `#${id}`);
                try {
                  const heads = await Promise.all(made.conditionIds.map((id) => api.get<{ conditionNo: string | null; counterparty: { id: number; name: string } | null }>(`/conditions/${id}`)));
                  labels = heads.map((h, i) => h.conditionNo ?? `#${made.conditionIds[i]}`);
                  party = heads[0]?.counterparty ?? party;
                } catch { /* 番号が引けなくても続ける */ }
                setCreating((cur) => cur ? { ...cur, kind, party, made: [...cur.made, ...labels], seq: cur.seq + 1 } : cur);
              }}
              onCancel={finish} />
          </Modal>
        );
      })()}
      {adding?.kind === "event" && (() => {
        const id = adding.queue[adding.index];
        const r = all.find((x) => x.conditionId === id);
        const total = adding.queue.length, k = adding.index + 1;
        const finish = (extra?: string) => {
          const done = [...adding.done, ...(extra ? [extra] : [])];
          setAdding(null);
          if (done.length) reload(`実績を入れました：${done.join("・")}`);
        };
        const advance = (entered: boolean) => {
          const label = r?.conditionNo ?? `#${id}`;
          const done = entered ? [...adding.done, label] : adding.done;
          // 表は裏で読み直す（ポップアップは閉じない）。
          if (entered) { setVersion((x) => x + 1); onChanged?.(); }
          if (adding.index + 1 >= total) { setAdding(null); if (done.length) setNotice(`実績を入れました：${done.join("・")}`); return; }
          setAdding({ ...adding, index: adding.index + 1, done });
        };
        if (!r) return null;
        const next = adding.queue[adding.index + 1];
        const nextRow = next !== undefined ? all.find((x) => x.conditionId === next) : null;
        return (
          <Modal wide title={<>{r.counterparty?.name ?? ""}　{r.name}　<span className="faint">実績を入れる</span></>} onClose={() => finish()}>
            {total > 1 && (
              <div className="row ledger-queue" style={{ gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 10 }}>
                <b>{k} / {total} 件目</b>
                <span className="faint">入れると閉じずに次へ進みます{nextRow ? `。次：${nextRow.counterparty?.name ?? ""} ${nextRow.name}` : "（これが最後）"}</span>
                {adding.done.length > 0 && <span className="tag ok">入れた {adding.done.length}</span>}
                <span style={{ marginLeft: "auto" }} className="row">
                  {nextRow && <button className="btn btn-sm" onClick={() => advance(false)}>この条件は飛ばす</button>}
                  <button className="btn btn-sm" onClick={() => finish()}>ここで終わる</button>
                </span>
              </div>
            )}
            <EventEntryForm key={r.conditionId} conditionId={r.conditionId} scheduleId={nextSchedule(r)?.scheduleId ?? null} matterId={matterId}
              title={r.conditionNo ?? undefined}
              onDone={() => advance(true)}
              onCancel={() => (total > 1 && nextRow ? advance(false) : finish())} />
          </Modal>
        );
      })()}
      {adding?.kind === "payment" && (() => {
        const r = all.find((x) => x.conditionId === adding.conditionId);
        return r ? <PaymentDialog row={r} docs={payableDocs(r)} events={unpaidEvents(r)} onClose={() => setAdding(null)} onDone={(m) => { setAdding(null); reload(m); }} /> : null;
      })()}
      {bulk === "docs" && (
        <BulkDocsDialog matterId={matterId} rows={pickedRows} onCompose={onCompose} onOpenDocument={onOpenDocument}
          initialTemplateKey={bulkTemplate} onClose={() => setBulk(null)} onDone={(m) => reload(m)} />
      )}
      {bulk === "drift" && (
        <Modal wide title={`食い違いをそろえる（${pickedRows.length} 本）`} onClose={() => { setBulk(null); reload(); }}>
          <DriftMatrixDialog matterId={matterId} rows={pickedRows} onOpenDocument={onOpenDocument}
            onClose={() => setBulk(null)} onDone={(m) => { setBulk(null); reload(m); }} />
        </Modal>
      )}
      {bulk === "cancel" && (
        <BulkCancelDialog rows={pickedRows} onClose={() => setBulk(null)} onDone={(m) => { setBulk(null); reload(m); }} />
      )}
      {bulk === "due" && (
        <BulkDueDialog rows={pickedRows} onClose={() => setBulk(null)} onDone={(m) => { setBulk(null); reload(m); }} />
      )}
    </div>
  );
}

/** 決定済みの検収書・計算書から支払を立てる（文書1枚につき1件。POST /documents/:id/payment）。 */
function PaymentDialog({ row, docs, events, onClose, onDone }: {
  row: GridRow; docs: Array<{ id: number; documentNo: string | null; seq: number | null }>;
  /** 検収書の無い実績。文書が無ければ、実績から立てる。 */
  events: Array<{ eventId: number; seq: number | null; amount: number | null; occurredOn: string | null }>;
  onClose: () => void; onDone: (m: string) => void;
}) {
  const fromEvents = docs.length === 0;
  const [picked, setPicked] = useState<Set<number>>(new Set(fromEvents ? events.map((e) => e.eventId) : docs.map((d) => d.id)));
  const [dueOn, setDueOn] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    setBusy(true); setError(null);
    const made: string[] = []; const bad: string[] = [];
    if (fromEvents) {
      try {
        const r = await api.post<{ paymentNo?: string | null; id?: number; paymentId?: number }>(`/payments/from-events`, { eventIds: [...picked], dueOn: dueOn || null });
        onDone(`支払 ${r.paymentNo ?? `#${r.paymentId ?? r.id ?? ""}`} を実績から立てました。検収書を作ると、この期日が印字されます`);
      } catch (e) { setError((e as ApiError).message); }
      setBusy(false); return;
    }
    for (const d of docs.filter((x) => picked.has(x.id))) {
      try {
        const r = await api.post<{ paymentNo?: string | null; id?: number; paymentId?: number }>(`/documents/${d.id}/payment`, { dueOn: dueOn || null });
        made.push(r.paymentNo ?? `#${r.paymentId ?? r.id ?? ""}`);
      } catch (e) { bad.push(`${d.documentNo ?? `#${d.id}`}：${(e as ApiError).message}`); }
    }
    setBusy(false);
    if (bad.length) { setError(bad.join("／")); if (!made.length) return; }
    onDone(`支払 ${made.join("・")} を立てました${bad.length ? `（${bad.length} 枚は立てられませんでした）` : ""}`);
  }
  return (
    <Modal title={<>{row.counterparty?.name ?? ""}　{row.name}　<span className="faint">支払を立てる</span></>} onClose={onClose}>
      <div className="stack" style={{ gap: 8 }}>
        <p className="faint" style={{ margin: 0 }}>{fromEvents
          ? "検収書はまだありません。実績から支払を立てます（作る順番は 実績 → 支払 → 検収書。検収書はこの支払の期日を印字します）。選んだ実績で1件になります。"
          : "支払は決定済みの検収書・計算書から、文書1枚につき1件立ちます。金額は文書の額です。"}</p>
        {fromEvents && events.map((e) => (
          <label key={e.eventId} className="row" style={{ gap: 8, alignItems: "center" }}>
            <input type="checkbox" checked={picked.has(e.eventId)} onChange={(ev) => setPicked((p) => { const n = new Set(p); if (ev.target.checked) n.add(e.eventId); else n.delete(e.eventId); return n; })} />
            <span>{e.seq ? `第${e.seq}回　` : ""}{e.occurredOn ?? "日付なし"}　<span className="ledger-num">{yen(e.amount)}</span></span>
          </label>
        ))}
        {docs.map((d) => (
          <label key={d.id} className="row" style={{ gap: 8, alignItems: "center" }}>
            <input type="checkbox" checked={picked.has(d.id)} onChange={(e) => setPicked((p) => { const n = new Set(p); if (e.target.checked) n.add(d.id); else n.delete(d.id); return n; })} />
            <span>{d.seq ? `第${d.seq}回　` : ""}<span className="code">{d.documentNo ?? `#${d.id}`}</span></span>
          </label>
        ))}
        <label className="field"><span>支払日（空なら納品日から計算）</span><input type="date" value={dueOn} onChange={(e) => setDueOn(e.target.value)} /></label>
        {error && <div className="alert">{error}</div>}
        <div className="row" style={{ gap: 8 }}>
          <button className="btn primary" disabled={busy || !picked.size} onClick={() => void run()}>{busy ? "立てています…" : `${picked.size} 件を立てる`}</button>
          <button className="btn" onClick={onClose}>やめる</button>
        </div>
      </div>
    </Modal>
  );
}

/** 重複の1組。どれを無効にするかは人が選ぶ（最初から選んでおかない）。 */
function DuplicateDialog({ matterId, group, onClose, onDone, onOpenCondition }: {
  matterId: number; group: DuplicateGroup; onClose: () => void; onDone: (message: string) => void;
  onOpenCondition?: (id: number) => void;
}) {
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [reason, setReason] = useState("同じ内容の重複登録のため");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    setBusy(true); setError(null);
    try {
      const r = await api.post<{ ok: number; failed: number; outcomes: Array<{ conditionNo: string | null; ok: boolean; error: string | null }> }>(
        `/matters/${matterId}/duplicate-conditions/void`, { conditionIds: [...picked], reason: reason.trim() });
      const bad = r.outcomes.filter((o) => !o.ok);
      if (bad.length) { setError(bad.map((o) => `${o.conditionNo ?? ""}：${o.error}`).join("／")); return; }
      onDone(`重複の条件明細を ${r.ok} 本無効にしました`);
    } catch (e) { setError((e as ApiError).message); }
    finally { setBusy(false); }
  }
  return (
    <Modal title={`重複：${group.partyName ?? "—"}／${group.name}`} onClose={onClose}>
      <div className="stack" style={{ gap: 8 }}>
        <p className="faint" style={{ margin: 0 }}>相手先・作品・種別・計算方式・金額・期間・名前が全部同じものです。{group.note}</p>
        <table>
          <thead><tr><th></th><th>条件</th><th>抱えているもの</th></tr></thead>
          <tbody>
            {group.members.map((m) => (
              <tr key={m.id}>
                <td>{!m.blocked && <input type="checkbox" checked={picked.has(m.id)} aria-label={`${m.conditionNo ?? m.id} を無効にする`}
                       onChange={() => setPicked((p) => { const n = new Set(p); if (n.has(m.id)) n.delete(m.id); else n.add(m.id); return n; })} />}</td>
                <td><button className="linky code" onClick={() => onOpenCondition?.(m.id)}>{m.conditionNo ?? `#${m.id}`}</button>
                  {m.id === group.keepId && <span className="tag ok" style={{ marginLeft: 6 }}>残す案</span>}
                  <div className="faint">{m.createdAt?.slice(0, 10) ?? ""}</div></td>
                <td>{m.blocked ? <span className="danger">{m.blocked}</span>
                  : <span className="faint">実績 {m.carries.events}・文書 {m.carries.documents}・支払 {m.carries.payments}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <label className="field"><span>無効にする理由（監査に残ります）</span>
          <input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        {error && <div className="alert">{error}</div>}
        <div className="row" style={{ gap: 8 }}>
          <button className="btn danger" disabled={busy || !picked.size || !reason.trim()} onClick={() => void run()}>
            {busy ? "無効にしています…" : `選んだ ${picked.size} 本を無効にする`}</button>
          <button className="btn" onClick={onClose}>やめる</button>
        </div>
      </div>
    </Modal>
  );
}

type Split = "one" | "party" | "each";
interface Plan { key: string; partyName: string; rows: GridRow[]; eventIds: number[]; skipped: string[];
  /** この 1 枚のひな形。検収書・役務提供完了通知書は契約の種類で決まる（請負 → 検収書、準委任 → 通知書）。 */
  templateKey?: string }
/** 契約の種類でひな形が決まる 2 つ（国内の検収書・役務提供完了通知書）。 */
const CONTRACT_TYPED = new Set(["inspection_certificate", "service_completion_notice"]);

/**
 * 選んだ条件から文書をまとめて作る（下書きまで）。
 *   1枚にまとめる …… 選んだ条件を1枚に（取引先が1社のときだけ。文書の宛先は1社）
 *   取引先ごとに1枚 …… 複数人に出す。社ごとに1枚ずつ
 *   条件ごとに1枚 …… 1本ずつ
 * 検収書のひな形なら、まだ検収書に載っていない実績を回ごとに拾って載せる。
 */
export function planDocs(rows: GridRow[], split: Split, settle: boolean, templateOf?: Record<number, string>): Plan[] {
  const unbilled = (r: GridRow) => {
    const rounds = (r.rounds ?? []).filter((x) => x.eventId !== null && !x.doc).map((x) => x.eventId!);
    if (rounds.length || (r.rounds ?? []).some((x) => x.eventId !== null)) return rounds;
    return !r.settlementDoc && r.events.latestId ? [r.events.latestId] : [];
  };
  const groups = new Map<string, Plan>();
  for (const r of rows) {
    // 条件ごとのひな形（請負＝検収書・準委任＝役務提供完了通知書）が渡されていれば、それでも分ける。
    // 請負と準委任を一緒に選んだら、同じ宛先でも 2 枚になる。
    const tk = templateOf?.[r.conditionId];
    const base = split === "one" ? "one" : split === "party" ? `p${r.counterparty?.id ?? "none"}` : `c${r.conditionId}`;
    const key = tk ? `${base}:${tk}` : base;
    const g = groups.get(key) ?? { key, partyName: r.counterparty?.name ?? "（相手先なし）", rows: [], eventIds: [], skipped: [],
                                   ...(tk ? { templateKey: tk } : {}) };
    if (settle) {
      const ev = unbilled(r);
      if (!ev.length) { g.skipped.push(`${r.conditionNo ?? `#${r.conditionId}`}（検収書に載せる実績がない）`); groups.set(key, g); continue; }
      g.eventIds.push(...ev);
    }
    g.rows.push(r);
    groups.set(key, g);
  }
  return [...groups.values()];
}

function BulkDocsDialog({ matterId, rows, onClose, onDone, onCompose, onOpenDocument, initialTemplateKey }: {
  matterId: number | null; rows: GridRow[]; onClose: () => void; onDone: (message: string) => void;
  initialTemplateKey?: string | null;
  onCompose?: (conditionIds: number[], eventIds: number[], matterId?: number | null, templateKey?: string | null) => void;
  onOpenDocument?: (id: number) => void;
}) {
  const [templates, setTemplates] = useState<Array<{ templateKey: string; label: string; category: string | null }>>([]);
  // 発注書（国内）は発注台帳から作る（2026-12-01 の決定）ので、ここでは選ばせない。
  const [templateKey, setTemplateKey] = useState(initialTemplateKey && initialTemplateKey !== "purchase_order" ? initialTemplateKey : "inspection_certificate");
  const parties = new Set(rows.map((r) => r.counterparty?.id ?? 0));
  const [split, setSplit] = useState<Split>(parties.size > 1 ? "party" : "one");
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Array<{ key: string; partyName: string; id?: number; error?: string }>>([]);
  useEffect(() => {
    api.get<{ templates: Array<{ templateKey: string; label: string; category: string | null }> }>("/document-templates")
      .then((r) => setTemplates(r.templates)).catch(() => setTemplates([]));
  }, []);
  const settle = SETTLE_KEYS.has(templateKey);
  // 検収書・役務提供完了通知書は、条件の契約の種類で決まる（選んだひな形ではなく）。条件ごとのひな形をサーバーに聞く。
  const [templateOf, setTemplateOf] = useState<Record<number, string> | null>(null);
  const typed = CONTRACT_TYPED.has(templateKey);
  const idsKey = rows.map((r) => r.conditionId).join(",");
  useEffect(() => {
    if (!typed || !rows.length) { setTemplateOf(null); return; }
    let live = true;
    api.post<{ templateOf: Record<number, string> }>("/documents/settlement-groups", { conditionIds: rows.map((r) => r.conditionId) })
      .then((r) => { if (live) setTemplateOf(r.templateOf); }).catch(() => { if (live) setTemplateOf(null); });
    return () => { live = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed, idsKey]);
  const plans = planDocs(rows, split, settle, typed ? templateOf ?? undefined : undefined);
  const oneBlocked = split === "one" && parties.size > 1;
  const makeable = plans.filter((p) => p.rows.length);

  async function run() {
    setBusy(true);
    const out: typeof results = [];
    for (const p of makeable) {
      try {
        const r = await api.post<{ id: number }>("/documents", {
          templateKey: p.templateKey ?? templateKey, conditionIds: p.rows.map((x) => x.conditionId), matterId,
          eventIds: p.eventIds, manualInputs: p.eventIds.length ? { _eventIds: p.eventIds } : {}
        });
        out.push({ key: p.key, partyName: p.partyName, id: r.id });
      } catch (e) { out.push({ key: p.key, partyName: p.partyName, error: (e as ApiError).message }); }
      setResults([...out]);
    }
    setBusy(false);
    const ok = out.filter((x) => x.id).length;
    onDone(`下書きを ${ok} 枚作りました${out.length - ok ? `（${out.length - ok} 枚は作れませんでした）` : ""}。文書の画面で中身を確かめて決定してください`);
  }

  return (
    <Modal wide title={`文書をまとめて作る（${rows.length} 本）`} onClose={onClose}>
      <div className="stack" style={{ gap: 10 }}>
        <div className="row" style={{ gap: 12, flexWrap: "wrap", alignItems: "end" }}>
          <label className="field" style={{ minWidth: 240 }}><span>ひな形</span>
            <select value={templateKey} onChange={(e) => setTemplateKey(e.target.value)}>
              {(templates.length ? templates : [{ templateKey: "inspection_certificate", label: "検収書", category: null }])
                .filter((t) => t.templateKey !== "purchase_order")
                .map((t) => <option key={t.templateKey} value={t.templateKey}>{t.category ? `${t.category}／` : ""}{t.label}</option>)}
            </select></label>
          <div className="chips" role="radiogroup" aria-label="分け方">
            {([["one", "1枚にまとめる"], ["party", "取引先ごとに1枚"], ["each", "条件ごとに1枚"]] as const).map(([k, label]) => (
              <button key={k} className="chip" role="radio" aria-checked={split === k} aria-pressed={split === k} onClick={() => setSplit(k)}>{label}</button>
            ))}
          </div>
        </div>
        {oneBlocked && <div className="alert">取引先が {parties.size} 社あります。文書の宛先は1社なので、1枚にはまとめられません。「取引先ごとに1枚」にしてください。</div>}
        {!oneBlocked && (
          <table>
            <thead><tr><th>宛先</th><th>載せる条件</th>{settle && <th>載せる実績</th>}<th>結果</th></tr></thead>
            <tbody>
              {plans.map((p) => {
                const res = results.find((x) => x.key === p.key);
                return (
                  <tr key={p.key}>
                    <td><b>{p.partyName}</b>{p.templateKey && <div className="faint">{p.templateKey === "service_completion_notice" ? "役務提供完了通知書（準委任）" : "検収書（請負）"}</div>}</td>
                    <td>{p.rows.map((r) => <div key={r.conditionId}><span className="code">{r.conditionNo ?? `#${r.conditionId}`}</span> {r.name}</div>)}
                      {p.skipped.map((s) => <div key={s} className="faint">飛ばす：{s}</div>)}</td>
                    {settle && <td className="faint">{p.eventIds.length} 件</td>}
                    <td>{res?.id ? <button className="linky" onClick={() => onOpenDocument?.(res.id!)}>下書き #{res.id} を開く</button>
                      : res?.error ? <span className="danger">{res.error}</span>
                      : p.rows.length ? <span className="faint">下書きを作る</span> : <span className="faint">作らない</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <button className="btn primary" disabled={busy || oneBlocked || !makeable.length || results.length > 0} onClick={() => void run()}>
            {busy ? "作っています…" : `下書きを ${makeable.length} 枚作る`}</button>
          {onCompose && (
            <button className="btn" onClick={() => { onClose(); onCompose(rows.map((r) => r.conditionId), makeable.flatMap((p) => p.eventIds), matterId, templateKey); }}
                    title="選んだ条件を作業テーブルに渡す。契約書とのセットや、既にある文書を繋ぐのはそちら">
              作業テーブルで作る</button>
          )}
          <button className="btn" onClick={onClose}>{results.length ? "閉じる" : "やめる"}</button>
          <span className="faint">作るのは下書きまで。決定・送信は文書の画面で行います</span>
        </div>
      </div>
    </Modal>
  );
}

function BulkCancelDialog({ rows, onClose, onDone }: { rows: GridRow[]; onClose: () => void; onDone: (m: string) => void }) {
  const list = rows.flatMap((r) => unpaidPayments(r).map((p) => ({ r, p })));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    setBusy(true); setError(null);
    let ok = 0; const bad: string[] = [];
    for (const { p } of list) {
      try { await api.post(`/payments/${p.id}/cancel`, { reason: reason.trim() }); ok += 1; }
      catch (e) { bad.push(`${p.paymentNo ?? `#${p.id}`}：${(e as ApiError).message}`); }
    }
    setBusy(false);
    if (bad.length) { setError(bad.join("／")); return; }
    onDone(`支払を ${ok} 件取り消しました。直したあと、検収書（訂正版）を決定したら文書の画面で作り直してください`);
  }
  return (
    <Modal title={`未払いの支払を取り消す（${list.length} 件）`} onClose={onClose}>
      <div className="stack" style={{ gap: 8 }}>
        <table><tbody>
          {list.map(({ r, p }) => (
            <tr key={p.id}><td>{r.counterparty?.name ?? ""}</td><td className="code">{r.conditionNo}</td>
              <td className="code">{p.paymentNo ?? `#${p.id}`}</td><td>{PAY_LABEL[p.status] ?? p.status}</td><td>{yen(p.amount)}</td><td className="faint">期日 {p.dueOn ?? "—"}</td></tr>
          ))}
        </tbody></table>
        <p className="faint" style={{ margin: 0 }}>支払済みのものは入っていません（取り消せません）。</p>
        <label className="field"><span>取り消しの理由（必須）</span><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="数量の訂正のため" /></label>
        {error && <div className="alert">{error}</div>}
        <div className="row" style={{ gap: 8 }}>
          <button className="btn danger" disabled={busy || !reason.trim() || !list.length} onClick={() => void run()}>{busy ? "取り消しています…" : `${list.length} 件を取り消す`}</button>
          <button className="btn" onClick={onClose}>やめる</button>
        </div>
      </div>
    </Modal>
  );
}

function BulkDueDialog({ rows, onClose, onDone }: { rows: GridRow[]; onClose: () => void; onDone: (m: string) => void }) {
  const targets = rows.map((r) => ({ r, pays: unpaidPayments(r) })).filter((x) => x.pays.length);
  const [dueOn, setDueOn] = useState("");
  const [reason, setReason] = useState("支払日をそろえるため");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    setBusy(true); setError(null);
    let ok = 0; const bad: string[] = [];
    for (const { r, pays } of targets) {
      try {
        await api.patch(`/conditions/${r.conditionId}/bundle`, { reason: reason.trim(), payments: pays.map((p) => ({ id: p.id, dueOn })) });
        ok += pays.length;
      } catch (e) { bad.push(`${r.conditionNo ?? `#${r.conditionId}`}：${(e as ApiError).message}`); }
    }
    setBusy(false);
    if (bad.length) { setError(bad.join("／")); return; }
    onDone(`支払 ${ok} 件の支払日を ${dueOn} にしました`);
  }
  return (
    <Modal title="支払日をそろえる" onClose={onClose}>
      <div className="stack" style={{ gap: 8 }}>
        <p className="faint" style={{ margin: 0 }}>選んだ条件の未払いの支払 {targets.reduce((n, x) => n + x.pays.length, 0)} 件（{targets.length} 本）。支払済みは変えません。</p>
        <label className="field"><span>支払日</span><input type="date" value={dueOn} onChange={(e) => setDueOn(e.target.value)} /></label>
        <label className="field"><span>理由</span><input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        {error && <div className="alert">{error}</div>}
        <div className="row" style={{ gap: 8 }}>
          <button className="btn primary" disabled={busy || !dueOn || !reason.trim() || !targets.length} onClick={() => void run()}>{busy ? "直しています…" : "そろえる"}</button>
          <button className="btn" onClick={onClose}>やめる</button>
        </div>
      </div>
    </Modal>
  );
}

