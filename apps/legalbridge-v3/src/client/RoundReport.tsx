import { useEffect, useMemo, useState } from "react";
import { api, ApiError } from "./api.js";
import { BulkReport } from "./BulkReport.js";
import { loadStageNote, saveStageNote, STAGE_LABEL, STAGE_NOTE_PLACEHOLDER, type Stage } from "./stage-notes.js";
import type { LedgerCondition, LedgerEvent, LedgerView, Round, RoundPart } from "../server/royalty/ledger-service.js";
import { defaultPrintEntry, printReportForm } from "../server/royalty/print-form.js";

/**
 * 回の「報告を入れる」表。docs/royalty-ledger.md §3
 *
 * 行は 許諾先（製品）× 言語 × 地域。来るはずの行が先に並んでいて、
 * 相手から来た数字（数量・受領額）をその行に打つだけ。利用形態・許諾先・
 * 言語・地域・回・発生日（締め日）は行が持っているので聞かない。
 * 汎用の実績フォーム（ConditionEvents）はここでは開かない。
 *
 * 予定にない報告（新しい許諾先・想定外の言語）は「予定にない報告を足す」で
 * 許諾先と言語・地域を選んで行を足す。
 */

const yen = (n: number | null | undefined, currency = "JPY") =>
  n === null || n === undefined ? "—" : currency === "JPY"
    ? `¥${Number(n).toLocaleString("ja-JP")}` : `${currency} ${(Number(n) / 100).toLocaleString("en-US")}`;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const numOf = (s: string) => { const n = Number(String(s).replace(/[,，]/g, "")); return Number.isFinite(n) ? n : 0; };

/** 表の1行。入力済（event）か、来るはず（expected）か、まだ何も無い条件（blank）。 */
interface Line {
  key: string;
  part: RoundPart;
  condition: LedgerCondition;
  event: LedgerEvent | null;
  /** 行の見出し（許諾先 or 作品）と範囲。 */
  outConditionId: number | null; outName: string | null;
  languages: string[]; regions: string[];
  why: string | null;
  planId: number | null;
}

/** 行に打つ数字。利用形態で使う欄が違う。 */
interface Draft { quantity: string; unit: string; gross: string; taxIncluded: boolean; on: string; note: string;
                  /** 非加算部数（紙出版。献本・見本など）。 */
                  sample?: string;
                  /**
                   * 算定の形。per_unit＝受領価格×製造個数（紙出版は（部数 − 非加算部数）× 基準価格）／lump＝受領額×料率。
                   * 自社製造・他社販売、再許諾、紙出版（版元・再許諾先の報告のしかたに合わせて報告ごとに選ぶ）。
                   */
                  basis?: "per_unit" | "lump";
                  /** 前金・後金。説明は note（計算書の備考に出る）。 */
                  stage?: Stage;
                  /** 例外修正で直す言語・地域（「・」区切り）。 */
                  languages?: string; regions?: string }
const splitScope = (s: string | undefined) => String(s ?? "").split(/[・,、\s]+/).map((x) => x.trim()).filter(Boolean);

/**
 * 紙出版の料率条件（受領額基準を除く）か。報告は 部数・非加算部数・基準価格（本体価格）で入れ、
 * 計算書は（部数 − 非加算部数）× 基準価格 × 料率 で出す（statement-service の unitBasisOf）。
 */
export const isPrintRun = (c: { usageType: string | null; pricingModel: string; priceBasis?: string | null }) =>
  c.usageType === "pub_print" && c.pricingModel === "revenue_rate" && c.priceBasis !== "receipts";
/**
 * 紙出版の料率条件（算定の基礎を問わない）。報告ごとに 部数建て／受領額建て を選べる。
 * 版元・再許諾先の報告が「部数と定価」で来るか「受け取った額だけ」で来るかは相手によるので、条件では固定しない。
 * 条件の算定の基礎は既定の形を決める（royalty/print-form.ts）。
 */
export const isPubPrint = (c: { usageType: string | null; pricingModel: string }) =>
  c.usageType === "pub_print" && c.pricingModel === "revenue_rate";
/** 紙出版の報告の、いま選んでいる形（選んでいなければ条件の算定の基礎から）。 */
export const printEntryOf = (c: { priceBasis?: string | null }, basis?: "per_unit" | "lump"): "per_unit" | "lump" =>
  basis ?? defaultPrintEntry(c.priceBasis);

/** 利用形態ごとに、どの欄を使うか。 */
function fieldsFor(usage: string | null, pricingModel: string, basis?: "per_unit" | "lump",
                   cond?: { usageType: string | null; pricingModel: string; priceBasis?: string | null }) {
  // sample：非加算部数の欄。copies：部数・非加算部数・基準価格の欄（PrintRunFields）。
  // printRun：紙出版（利用形態なし）。報告額 ＝ 部数 × 基準価格 で記録する。
  const plain = { sample: false, printRun: false, copies: false };
  if (!usage && cond && isPubPrint(cond)) {
    // 部数建て：部数・非加算部数・基準価格。受領額建て：受領額だけ（部数・非加算は使わない）。
    return printEntryOf(cond, basis) === "per_unit"
      ? { quantity: true, unit: true, gross: false, tax: false, grossLabel: "", sample: true, printRun: true, copies: true }
      : { ...plain, quantity: false, unit: false, gross: true, tax: false, grossLabel: "受領額" };
  }
  return { ...plain, ...fieldsForUsage(usage, pricingModel, basis) };
}
function fieldsForUsage(usage: string | null, pricingModel: string, basis?: "per_unit" | "lump") {
  // 再許諾は受領額が既定。相手（版元など）の報告が部数建てなら（部数 − 非加算部数）× 基準価格。
  if (usage === "sublicense") {
    return basis === "per_unit"
      ? { quantity: true, unit: true, gross: false, tax: false, grossLabel: "", sample: true, copies: true }
      : { quantity: false, unit: false, gross: true, tax: true, grossLabel: "受領額" };
  }
  // 自社製造・他社販売は契約により「受領価格 × 製造個数」か「受領額 × 料率」。
  // 両方入れた行はサーバが断るので、選んだ形の欄だけ出す。
  if (usage === "oem") {
    return basis === "lump"
      ? { quantity: false, unit: false, gross: true, tax: true, grossLabel: "受領額" }
      : { quantity: true, unit: true, gross: false, tax: true, grossLabel: "" };
  }
  if (usage === "in_house") return { quantity: true, unit: true, gross: false, tax: false, grossLabel: "" };
  // 利用形態なし（出版など）。料率なら報告額、単価なら数量。
  return pricingModel === "unit_rate"
    ? { quantity: true, unit: false, gross: false, tax: false, grossLabel: "" }
    : { quantity: true, unit: false, gross: true, tax: false, grossLabel: "報告額（売上）" };
}

/** 紙出版の報告の数字：部数 × 基準価格（報告額）と、（部数 − 非加算部数）× 基準価格（算定の基礎）。 */
export function printRunOf(quantity: number, sample: number, unit: number) {
  const gross = Math.round(quantity * unit);
  const base = Math.round(Math.max(0, quantity - sample) * unit);
  return { gross, base };
}
/** 紙出版の報告の入力が揃っているか。揃っていなければ理由。 */
export function printRunProblem(quantity: number, sample: number, unit: number): string | null {
  if (!(quantity > 0)) return "部数を入れてください";
  if (!(unit > 0)) return "基準価格（本体価格）を入れてください";
  if (sample < 0) return "非加算部数は 0 以上にしてください";
  if (sample >= quantity) return "非加算部数が部数以上です";
  return null;
}

/** 紙出版の報告の入力欄（部数は別の欄）。非加算部数・基準価格と、その場の計算。 */
function PrintRunFields({ draft, setDraft, ratePpm, currency }: { draft: Draft; setDraft: (d: Draft) => void; ratePpm: number | null; currency: string }) {
  const q = numOf(draft.quantity), smp = numOf(draft.sample ?? ""), u = numOf(draft.unit);
  const ok = q > 0 && u > 0 && smp < q;
  const { base } = printRunOf(q, smp, u);
  return (
    <>
      <input className="inline-input num" style={{ width: 100 }} placeholder="非加算部数" aria-label="非加算部数" title="献本・見本など、許諾料の対象にしない部数"
             value={draft.sample ?? ""} onChange={(e) => setDraft({ ...draft, sample: e.target.value })} />
      <input className="inline-input num" style={{ width: 120 }} placeholder="基準価格（本体価格）" aria-label="基準価格"
             value={draft.unit} onChange={(e) => setDraft({ ...draft, unit: e.target.value })} />
      {ok && (
        <span className="faint" style={{ whiteSpace: "nowrap" }}>
          （{q.toLocaleString("ja-JP")} − {smp.toLocaleString("ja-JP")}）× {yen(u, currency)} = {yen(base, currency)}
          {ratePpm ? ` → 許諾料 ${yen(Math.floor((base * ratePpm) / 1_000_000), currency)}` : ""}
        </span>
      )}
    </>
  );
}

/** 自社製造・他社販売の「算定の形」。受領額×料率を選べる（為替の都合で個数建てにできない取引）。 */
function BasisSelect({ draft, setDraft, usage = "oem", print }: {
  draft: Draft; setDraft: (d: Draft) => void; usage?: string | null;
  /** 紙出版の条件（既定の形を算定の基礎から決める）。 */
  print?: { priceBasis?: string | null } | null;
}) {
  // 再許諾は受領額が既定、他社販売は個数建てが既定。紙出版は条件の算定の基礎から。
  const sublicense = usage === "sublicense";
  if (print) {
    return (
      <select className="inline-input" aria-label="算定の形" title="版元・再許諾先の報告のしかたに合わせて選ぶ" style={{ width: "auto", maxWidth: 320 }}
              value={printEntryOf(print, draft.basis)}
              onChange={(e) => setDraft({ ...draft, basis: e.target.value as "per_unit" | "lump", quantity: "", unit: "", gross: "", sample: "" })}>
        <option value="per_unit">（部数 − 非加算部数）× 基準価格 × 料率</option>
        <option value="lump">受領額 × 料率</option>
      </select>
    );
  }
  return (
    <select className="inline-input" aria-label="算定の形" value={draft.basis ?? (sublicense ? "lump" : "per_unit")}
            onChange={(e) => setDraft({ ...draft, basis: e.target.value as "per_unit" | "lump",
                                        // 形を変えたら前の形の数字を消す（両方入った行は保存できない）。
                                        quantity: "", unit: "", gross: "", sample: "" })}>
      {sublicense
        ? <><option value="lump">受領額 × 料率</option><option value="per_unit">（部数 − 非加算部数）× 基準価格</option></>
        : <><option value="per_unit">受領価格 × 製造個数</option><option value="lump">受領額 × 料率</option></>}
    </select>
  );
}

/** 前金・後金と、その説明（計算書の備考）。再許諾・自社製造・他社販売だけ。 */
function StageFields({ draft, setDraft }: { draft: Draft; setDraft: (d: Draft) => void }) {
  const stage = draft.stage ?? "";
  return (
    <span className="stack" style={{ gap: 3, alignItems: "stretch", minWidth: 200 }}>
      <select className="inline-input" aria-label="前金・後金" value={stage}
              onChange={(e) => { const next = e.target.value as Stage;
                setDraft({ ...draft, stage: next, note: next ? (draft.note && draft.stage === next ? draft.note : loadStageNote(next)) : "" }); }}>
        <option value="">前金・後金に分けない</option>
        <option value="advance">前金</option>
        <option value="balance">後金</option>
      </select>
      {stage && (
        <input className="inline-input" value={draft.note} aria-label={`${STAGE_LABEL[stage]}の説明`}
               placeholder={STAGE_NOTE_PLACEHOLDER[stage]} title="計算書の備考に出ます"
               onChange={(e) => setDraft({ ...draft, note: e.target.value })} />
      )}
    </span>
  );
}

/** 報告済の行に、入金区分と税込・税抜を出す（あとから見て分かるように）。 */
function EventTags({ e, usage }: { e: LedgerEvent; usage: string | null }) {
  if (usage !== "sublicense" && usage !== "oem") return null;
  return (
    <span className="row" style={{ gap: 4, justifyContent: "flex-end", flexWrap: "wrap" }}>
      {e.paymentStage === "advance" || e.paymentStage === "balance"
        ? <span className="tag">{STAGE_LABEL[e.paymentStage]}</span> : null}
      {e.grossAmount !== null && (e.taxIncluded
        ? <span className="tag warn" title="税込で入れた受領額を 1.1 で割り戻して算定">税込→割戻</span>
        : <span className="tag" title="税抜の受領額として算定">税抜</span>)}
    </span>
  );
}

export function eventTypeFor(usage: string | null, condition: LedgerCondition): string {
  if (usage === "sublicense") return "sublicense_receipt";
  if (usage === "in_house" || usage === "oem") return "sales";
  return condition.usageType === "pub_print" ? "manufacturing" : "sales";
}

export function RoundReport(
  { round, view, canWrite, onChanged, onError, onOpenDocument, adding, setAdding, isAdmin = false, onReissue, onCreatePayment, merging, onMerge }: {
    round: Round; view: LedgerView; canWrite: boolean;
    onChanged: (message?: string) => void; onError: (m: string) => void;
    onOpenDocument?: (documentId: number) => void;
    /** 表の上のフォーム。報告を追加／予定を作る。開く条件（作品）を指定できる。 */
    adding: { mode: "report" | "plan"; conditionId?: number } | null;
    setAdding: (a: { mode: "report" | "plan"; conditionId?: number } | null) => void;
    /** admin だけ、決定した計算書に載った報告を例外的に直せる。 */
    isAdmin?: boolean;
    /** 直したあと、その計算書の訂正版を出し直す（文書の画面へ）。 */
    onReissue?: (documentId: number, reason: string) => void;
    /** 決定した計算書に支払が無いとき、その場で立てる。 */
    onCreatePayment?: (documentId: number) => void;
    /** 「合わせて出す」にした計算書（支払の無い計算書だけ）。押すと切り替わる。 */
    merging?: Set<number>;
    onMerge?: (documentId: number) => void;
  }
) {
  const cond = (id: number) => view.conditions.find((c) => c.id === id)!;
  const lines = useMemo<Line[]>(() => {
    const out: Line[] = [];
    for (const p of round.parts) {
      const c = cond(p.conditionId);
      for (const e of p.events) {
        out.push({ key: `e${e.id}`, part: p, condition: c, event: e, outConditionId: e.outConditionId, outName: e.outName,
                   languages: e.languages ?? [], regions: e.regions ?? [], why: null, planId: null });
      }
      p.expected.forEach((x, i) => {
        out.push({ key: `x${p.conditionId}:${p.scheduleId ?? ""}:${i}`, part: p, condition: c, event: null,
                   outConditionId: x.outConditionId, outName: x.outName,
                   languages: x.languages ?? [], regions: x.regions ?? [], why: x.why, planId: x.planId ?? null });
      });
      if (!p.events.length && !p.expected.length) {
        out.push({ key: `b${p.conditionId}:${p.scheduleId ?? p.eventId ?? ""}`, part: p, condition: c, event: null,
                   outConditionId: null, outName: null, languages: [], regions: [], why: null, planId: null });
      }
    }
    return out;
  }, [round]);

  /** 作品ごとの区切り。作家 × 全作品で見ているときだけ帯を出す。回に締めの無い作品も帯だけ出す。 */
  const groups = useMemo(() => {
    const many = view.works.length > 1;
    const byWork = new Map<number, Line[]>();
    for (const l of lines) {
      const w = l.condition.workId ?? 0;
      byWork.set(w, [...(byWork.get(w) ?? []), l]);
    }
    const order = many ? view.works.map((w) => w.id) : [...byWork.keys()];
    for (const k of byWork.keys()) if (!order.includes(k)) order.push(k);
    return order.map((workId) => {
      const conds = view.conditions.filter((c) => (c.workId ?? 0) === workId);
      return {
        workId, band: many,
        title: view.works.find((w) => w.id === workId)?.title ?? conds[0]?.workTitle ?? "—",
        terms: conds.map((c) => `${c.usageLabel} ${c.pricingModel === "unit_rate" ? yen(c.unitAmount, c.currency) : `${(c.ratePpm ?? 0) / 10000}%`}`).join(" · "),
        lines: byWork.get(workId) ?? []
      };
    });
  }, [lines, view]);

  const [editing, setEditing] = useState<string | null>(null);
  /** 依頼文からまとめて入れる（時限式の回。締めはこの回のもの）。 */
  const [bulk, setBulk] = useState(false);
  const bulkTargets = round.kind === "event"
    // 製造の回：同じ作品のイベント式の条件すべて（まだ報告の無い利用形態にも足せる）。日付はこの回の製造日。
    ? eventConditionsOf(round, view).filter((c) => c.usageType === "sublicense" || c.usageType === "oem")
        .map((c) => ({ condition: c, scheduleId: null }))
    : round.parts.filter((p) => !p.skipped && p.scheduleId).flatMap((p) => {
        const c = view.conditions.find((x) => x.id === p.conditionId);
        return c && c.timing !== "event" && (c.usageType === "sublicense" || c.usageType === "oem")
          ? [{ condition: c, scheduleId: p.scheduleId }] : [];
      });
  const [draft, setDraft] = useState<Draft | null>(null);
  /** 決定した計算書に載った報告の例外修正（admin）。理由が要る。 */
  const [correcting, setCorrecting] = useState<{ key: string; reason: string } | null>(null);
  const [scopeHints, setScopeHints] = useState<{ languages: string[]; regions: string[] } | null>(null);
  const [busy, setBusy] = useState(false);

  function startEdit(l: Line) {
    const usage = l.condition.usageType && ["in_house", "sublicense", "oem"].includes(l.condition.usageType) ? l.condition.usageType : null;
    // 基準価格は条件が持っていればそれ、無ければ前に打った実績のもの。
    const lastUnit = view.rounds.concat(view.history).flatMap((r) => r.parts).flatMap((p) => p.events)
      .filter((e) => e.conditionId === l.condition.id && e.unitAmount).slice(-1)[0]?.unitAmount ?? null;
    // 自社製造・他社販売：前回の報告が受領額建てなら今回もそれで出す。
    // 再許諾：前回の報告が部数建てなら今回もそれで出す（既定は受領額）。
    const lastOem = usage === "oem" || usage === "sublicense" ? view.rounds.concat(view.history).flatMap((r) => r.parts).flatMap((p) => p.events)
      .filter((e) => e.conditionId === l.condition.id).slice(-1)[0] : null;
    // 紙出版：前回の報告の形で出す（無ければ条件の算定の基礎から）。
    const lastPrint = isPubPrint(l.condition) ? view.rounds.concat(view.history).flatMap((r) => r.parts).flatMap((p) => p.events)
      .filter((e) => e.conditionId === l.condition.id).slice(-1)[0] : null;
    const basis: Draft["basis"] = isPubPrint(l.condition)
      ? (lastPrint ? (printReportForm(l.condition.priceBasis, lastPrint) === "receipts" ? "lump" : "per_unit") : defaultPrintEntry(l.condition.priceBasis))
      : usage === "sublicense"
      ? (lastOem && lastOem.unitAmount && !lastOem.grossAmount ? "per_unit" : "lump")
      : lastOem && lastOem.grossAmount && !lastOem.unitAmount ? "lump" : "per_unit";
    setDraft({ quantity: "", sample: "", unit: basis === "lump" ? "" : String(l.condition.unitAmount ?? lastUnit ?? ""), gross: "", taxIncluded: false,
               on: l.part.closeOn ?? new Date().toISOString().slice(0, 10), note: "", basis, stage: "" });
    setEditing(l.key);
  }

  function startCorrect(l: Line) {
    const e = l.event!;
    setDraft({ quantity: e.quantity === null ? "" : String(e.quantity), unit: e.unitAmount ? String(e.unitAmount) : "",
               sample: e.sampleQuantity ? String(e.sampleQuantity) : "",
               gross: e.grossAmount === null ? "" : String(e.grossAmount), taxIncluded: Boolean(e.taxIncluded),
               on: e.occurredOn ?? "", note: e.note ?? "",
               stage: e.paymentStage === "advance" || e.paymentStage === "balance" ? e.paymentStage : "",
               basis: isPubPrint(l.condition)
                 ? (printReportForm(l.condition.priceBasis, e) === "receipts" ? "lump" : "per_unit")
                 : e.grossAmount && !e.unitAmount ? "lump" : "per_unit",
               languages: (e.languages ?? []).join("・"), regions: (e.regions ?? []).join("・") });
    // 計算書に載っていない報告は「入力の直し」。載った報告は理由を書かせる（監査に残る・訂正版を出す）。
    setCorrecting({ key: l.key, reason: e.documentId ? "" : "入力の直し" }); setEditing(l.key);
    // 許諾先の許諾言語・地域を候補に出す（範囲の外は記録で弾かれる）。
    if (l.outConditionId) {
      const usage = l.condition.usageType === "oem" ? "oem" : "sublicense";
      api.get<{ conditions: Array<{ id: number; languages: string[]; regions: string[] }> }>(`/conditions/${l.condition.id}/out-candidates?usage=${usage}`)
        .then((r) => { const o = r.conditions.find((x) => x.id === l.outConditionId); if (o) setScopeHints({ languages: o.languages, regions: o.regions }); })
        .catch(() => undefined);
    } else setScopeHints(null);
  }
  async function correct(l: Line) {
    if (!draft || !correcting || !l.event) return;
    const c = l.condition;
    const usage = c.usageType && ["in_house", "sublicense", "oem"].includes(c.usageType) ? c.usageType : null;
    const f = fieldsFor(usage, c.pricingModel, draft.basis, c);
    if (!correcting.reason.trim()) { onError("修正の理由を書いてください（監査に残ります）"); return; }
    const pr = f.printRun ? printRunOf(numOf(draft.quantity), numOf(draft.sample ?? ""), numOf(draft.unit)) : null;
    if (f.copies) {
      const problem = printRunProblem(numOf(draft.quantity), numOf(draft.sample ?? ""), numOf(draft.unit));
      if (problem) { onError(problem); return; }
    }
    setBusy(true);
    try {
      const r = await api.post<{ documentId: number | null; documentNo: string | null }>("/royalty-ledger/corrections", {
        conditionId: c.id, eventId: l.event.id, reason: correcting.reason.trim(),
        ...(f.quantity ? { quantity: numOf(draft.quantity) || null } : {}),
        ...(f.unit ? { unitAmount: numOf(draft.unit) || null } : {}),
        ...(f.gross ? { grossAmount: numOf(draft.gross) || null } : {}),
        ...(pr ? { grossAmount: pr.gross } : {}),
        ...(f.sample ? { sampleQuantity: numOf(draft.sample ?? "") || null } : {}),
        // 紙出版を受領額建てに直したら、部数・基準価格・非加算部数は消す（残ると部数建てとして計算される）。
        ...(isPubPrint(c) && !f.printRun ? { quantity: null, unitAmount: null, sampleQuantity: null } : {}),
        occurredOn: draft.on || null,
        languages: splitScope(draft.languages), regions: splitScope(draft.regions),
        ...(f.tax ? { taxIncluded: draft.taxIncluded } : {}),
        ...(usage === "sublicense" || usage === "oem"
          ? { paymentStage: draft.stage || null, note: draft.stage ? (draft.note.trim() || null) : (l.event.paymentStage ? null : undefined) }
          : {})
      });
      if (draft.stage) saveStageNote(draft.stage, draft.note);
      const reason = correcting.reason.trim();
      setEditing(null); setDraft(null); setCorrecting(null);
      if (r.documentId && onReissue) onReissue(r.documentId, reason);
      else onChanged("報告を直しました");
    } catch (e) { onError((e as ApiError).message); }
    finally { setBusy(false); }
  }
  async function record(l: Line) {
    if (!draft) return;
    const c = l.condition;
    const usage = c.usageType && ["in_house", "sublicense", "oem"].includes(c.usageType) ? c.usageType : null;
    const f = fieldsFor(usage, c.pricingModel, draft.basis, c);
    const quantity = f.quantity ? numOf(draft.quantity) : null;
    const unit = f.unit ? numOf(draft.unit) : null;
    const sample = f.sample ? numOf(draft.sample ?? "") : null;
    if (f.copies) {
      const problem = printRunProblem(quantity ?? 0, sample ?? 0, unit ?? 0);
      if (problem) { onError(problem); return; }
    }
    // 紙出版：報告額は 部数 × 基準価格（非加算は計算書で引く）。
    const gross = f.printRun ? printRunOf(quantity ?? 0, sample ?? 0, unit ?? 0).gross : f.gross ? numOf(draft.gross) : null;
    setBusy(true);
    try {
      await api.post(`/conditions/${c.id}/events`, {
        eventType: eventTypeFor(usage, c),
        occurredOn: draft.on,
        scheduleId: l.part.scheduleId,
        quantity: quantity || null,
        unitAmount: usage || f.printRun ? (unit || null) : null,
        ...(f.sample ? { sampleQuantity: sample || null } : {}),
        grossAmount: gross || null,
        // 利用形態なしの実績は 総額＝実額（料率は計算書で掛ける）。
        amount: usage ? 0 : (gross ?? 0),
        taxIncluded: f.tax ? draft.taxIncluded : null,
        usageType: usage,
        outConditionId: usage === "in_house" ? null : l.outConditionId,
        languages: l.languages, regions: l.regions,
        paymentStage: (usage === "sublicense" || usage === "oem") && draft.stage ? draft.stage : null,
        note: draft.note.trim() || null
      });
      setEditing(null); setDraft(null);
      if (draft.stage) saveStageNote(draft.stage, draft.note);
      onChanged("報告を入れました");
    } catch (e) { onError((e as ApiError).message); }
    finally { setBusy(false); }
  }

  async function skip(p: RoundPart, undo = false) {
    if (!p.scheduleId) return;
    try {
      if (undo) await api.del(`/royalty-ledger/skips?conditionId=${p.conditionId}&scheduleId=${p.scheduleId}`);
      else await api.post("/royalty-ledger/skips", { conditionId: p.conditionId, scheduleId: p.scheduleId });
      onChanged(undo ? "「報告なし」を取り消しました" : "報告なしにしました");
    } catch (e) { onError((e as ApiError).message); }
  }
  async function unplan(id: number) {
    try { await api.del(`/royalty-ledger/plans/${id}`); onChanged("予定を外しました"); }
    catch (e) { onError((e as ApiError).message); }
  }
  async function voidEvent(e: LedgerEvent) {
    const reason = window.prompt("この報告を取り消します。理由（監査に残ります）：", "入力違い");
    if (reason === null) return;
    try {
      await api.post(`/conditions/${e.conditionId}/events/${e.id}/void`, { reason: reason.trim() || "入力違い" });
      onChanged("報告を取り消しました");
    } catch (x) { onError((x as ApiError).message); }
  }

  const scope = (l: Line) => [...l.languages, ...l.regions];
  const stateOf = (l: Line) => l.event
    ? (l.event.documentId ? { label: "計算書済", tag: "ok" } : { label: "入力済", tag: "accent" })
    : l.part.skipped ? { label: "報告なし", tag: "" }
    : l.planId && l.part.state === "before" ? { label: "予定", tag: "pin" }
    : l.part.state === "before" ? { label: "締め前", tag: "" }
    : l.planId ? { label: "予定（報告待ち）", tag: "pin" }
    : { label: "報告待ち", tag: "warn" };

  const firstWait = lines.find((l) => !l.event && !l.part.skipped && l.part.state !== "before");
  return (
    <div className="stack" style={{ gap: 6 }}>
      {/* ボードゲームの報告（数字）は作品の「実績マップ」で入れる（docs/royalty-map.md）。台帳では入れない。 */}
      {canWrite && <div className="note">報告（数字）は作品のページの「許諾料の計算書」で入れます（取引モデル → OUT先 → 名目 の順に明細を足す）。ここでは報告なし・修正だけできます。</div>}
      {false && canWrite && !adding && (
        <div className="report-actions">
          <button className="btn primary btn-big" onClick={() => setAdding({ mode: "report" })}>＋ 報告を追加</button>
          {round.kind !== "event" && <button className="btn btn-big" onClick={() => setAdding({ mode: "plan" })}>＋ 予定を作る</button>}
          {bulkTargets.length > 0 && (
            <button className="btn btn-big" onClick={() => setBulk(true)}>依頼文からまとめて入れる</button>
          )}
          <span className="faint">{round.kind === "event"
            ? "この製造の回（同じ製造日）に報告を足す。依頼文があれば「まとめて入れる」。"
            : "報告を追加＝数字が来た。予定を作る＝まだ数字は無いが、この許諾先から来るはず（以後の回でも待つ）。"}</span>
          {firstWait && <span className="faint" style={{ marginLeft: "auto" }}>来るはずの行はもう並んでいます。まずは黄色の行へ。</span>}
        </div>
      )}
      {bulk && (
        <BulkReport eventStyle={round.kind === "event"} lockDate={round.kind === "event"}
                    defaultDate={round.closeOn ?? new Date().toISOString().slice(0, 10)}
                    targets={bulkTargets} onCancel={() => setBulk(false)}
                    onDone={(m) => { setBulk(false); onChanged(m); }} onError={onError} />
      )}
      {adding && (
        <AddLine key={`${adding.mode}-${adding.conditionId ?? ""}`} mode={adding.mode} round={round} view={view}
                 conditionId={adding.conditionId ?? null} onCancel={() => setAdding(null)}
                 onAdded={(m) => { setAdding(null); onChanged(m); }} onError={onError} />
      )}
      <div className="tablewrap">
        <table className="report">
          <thead>
            <tr><th>行（許諾先・製品）</th><th>言語・地域</th><th className="num">数量</th><th className="num">単価・受領額</th><th>発生日</th><th>状態</th><th></th></tr>
          </thead>
          <tbody>
            {groups.map((g) => [
              g.band && (
                <tr key={`w${g.workId}`} className="work">
                  <td colSpan={7}>
                    <span className="row" style={{ gap: 8 }}>
                      <span>{g.title}</span>
                      <span className="faint">{g.terms}</span>
                      {g.lines.length === 0 && <span className="faint">この回に締めなし（「条件と締めの設定…」で締めを作る）</span>}
                      {canWrite && g.lines.length > 0 && (
                        <button className="btn btn-sm" style={{ marginLeft: "auto" }}
                                onClick={() => setAdding({ mode: "report", conditionId: g.lines[0].condition.id })}>＋ この作品の報告を追加</button>
                      )}
                    </span>
                  </td>
                </tr>
              ),
              ...g.lines.map((l) => {
              const c = l.condition;
              const usage = c.usageType && ["in_house", "sublicense", "oem"].includes(c.usageType) ? c.usageType : null;
              const f = fieldsFor(usage, c.pricingModel, editing === l.key ? draft?.basis : undefined, c);
              const st = stateOf(l);
              const isEdit = editing === l.key && draft;
              const head = l.outName ?? l.event?.workTitle ?? c.workTitle ?? "—";
              return (
                <tr key={l.key} className={isEdit ? "edit" : l.planId && !l.event ? "plan" : st.tag === "warn" ? "wait" : ""}>
                  <td>
                    <div>{head}</div>
                    <div className="faint">{c.workTitle && l.outName ? `${c.workTitle} · ` : ""}{c.usageLabel}{l.why ? `（${l.why}）` : ""}</div>
                  </td>
                  <td>
                    {isEdit && correcting?.key === l.key ? (
                      <span className="stack" style={{ gap: 3 }}>
                        <input className="inline-input" style={{ width: 120 }} list={`langs-${l.key}`} placeholder="言語" aria-label="言語"
                               value={draft.languages ?? ""} onChange={(e) => setDraft({ ...draft, languages: e.target.value })} />
                        <input className="inline-input" style={{ width: 120 }} list={`regs-${l.key}`} placeholder="地域" aria-label="地域"
                               value={draft.regions ?? ""} onChange={(e) => setDraft({ ...draft, regions: e.target.value })} />
                        <datalist id={`langs-${l.key}`}>{(scopeHints?.languages ?? []).map((x) => <option key={x} value={x} />)}</datalist>
                        <datalist id={`regs-${l.key}`}>{(scopeHints?.regions ?? []).map((x) => <option key={x} value={x} />)}</datalist>
                        <span className="faint">複数は「・」で区切る</span>
                      </span>
                    ) : scope(l).length ? scope(l).join("・") : <span className="faint">—</span>}
                  </td>
                  {isEdit ? (
                    <>
                      <td className="num">
                        {f.quantity
                          ? <input className="inline-input num" style={{ width: 90 }} value={draft.quantity} placeholder={f.copies ? "部数" : "数量"} aria-label={f.copies ? "部数" : "数量"} autoFocus
                                   onChange={(e) => setDraft({ ...draft, quantity: e.target.value })} />
                          : <span className="faint">—</span>}
                      </td>
                      <td className="num">
                        <span className="stack" style={{ gap: 3, alignItems: "flex-end" }}>
                          {(usage === "oem" || usage === "sublicense") && <BasisSelect draft={draft} setDraft={setDraft} usage={usage} />}
                          {!usage && isPubPrint(c) && <BasisSelect draft={draft} setDraft={setDraft} print={c} />}
                          {f.copies && <PrintRunFields draft={draft} setDraft={setDraft} ratePpm={c.ratePpm} currency={c.currency} />}
                          {f.unit && !f.copies && <input className="inline-input num" style={{ width: 110 }} value={draft.unit} placeholder={usage === "oem" ? "単価" : "基準価格"} aria-label="単価"
                                            onChange={(e) => setDraft({ ...draft, unit: e.target.value })} />}
                          {f.gross && <input className="inline-input num" style={{ width: 130 }} value={draft.gross} placeholder={f.grossLabel} aria-label={f.grossLabel}
                                             onChange={(e) => setDraft({ ...draft, gross: e.target.value })} />}
                          {f.tax && <label className="ledger-check"><input type="checkbox" checked={draft.taxIncluded}
                                              onChange={(e) => setDraft({ ...draft, taxIncluded: e.target.checked })} /> 税込</label>}
                          {(usage === "sublicense" || usage === "oem") && <StageFields draft={draft} setDraft={setDraft} />}
                        </span>
                      </td>
                      <td><input className="inline-input" type="date" value={draft.on} aria-label="発生日" onChange={(e) => setDraft({ ...draft, on: e.target.value })} /></td>
                      <td><span className="tag accent">{correcting ? (l.event?.documentId ? "例外修正" : "直し中") : "入力中"}</span></td>
                      <td>
                        {correcting?.key === l.key ? (
                          <span className="stack" style={{ gap: 4 }}>
                            <input className="inline-input" placeholder="修正の理由（必須・監査に残る）" aria-label="修正の理由"
                                   value={correcting.reason} onChange={(e) => setCorrecting({ key: l.key, reason: e.target.value })} />
                            <span className="row" style={{ gap: 4, flexWrap: "nowrap" }}>
                              <button className="btn btn-sm primary" disabled={busy || !correcting.reason.trim()} onClick={() => void correct(l)}>
                                {l.event?.documentId ? "直して訂正版を出す" : "直す"}
                              </button>
                              <button className="btn btn-sm" disabled={busy} onClick={() => { setEditing(null); setDraft(null); setCorrecting(null); }}>やめる</button>
                            </span>
                            <span className="faint">{l.event?.documentId
                              ? `許諾料は料率で計算し直します。決定すると元の計算書 ${l.event?.documentNo ?? ""} は「訂正版あり」に退きます。`
                              : "許諾料は料率で計算し直します（税込→割戻、前金・後金の付け直しも）。"}</span>
                          </span>
                        ) : (
                          <span className="row" style={{ gap: 4, flexWrap: "nowrap" }}>
                            <button className="btn btn-sm primary" disabled={busy} onClick={() => void record(l)}>記録</button>
                            <button className="btn btn-sm" disabled={busy} onClick={() => { setEditing(null); setDraft(null); }}>やめる</button>
                          </span>
                        )}
                      </td>
                    </>
                  ) : (
                    <>
                      <td className="num">{l.event?.quantity !== null && l.event?.quantity !== undefined ? l.event.quantity.toLocaleString() : <span className="faint">—</span>}</td>
                      <td className="num">
                        {l.event
                          ? <>{isPubPrint(c) && l.event.unitAmount && l.event.quantity && printReportForm(c.priceBasis, l.event) === "copies" ? (() => {
                                const smp = l.event.sampleQuantity ?? 0;
                                const { base } = printRunOf(l.event.quantity, smp, l.event.unitAmount);
                                return <>
                                  <span className="faint">（{l.event.quantity.toLocaleString()}{smp ? ` − 非加算 ${smp.toLocaleString()}` : ""}）× {yen(l.event.unitAmount, c.currency)} = </span>
                                  {yen(base, c.currency)}
                                  {c.ratePpm ? <div className="faint">許諾料 {yen(Math.floor((base * c.ratePpm) / 1_000_000), c.currency)}（計算書で確定）</div> : null}
                                </>;
                              })() : <>{l.event.unitAmount
                                ? <span className="faint">{yen(l.event.unitAmount, c.currency)} × {l.event.sampleQuantity
                                    ? `（${l.event.quantity?.toLocaleString() ?? "—"} − 非加算 ${l.event.sampleQuantity.toLocaleString()}）`
                                    : l.event.quantity?.toLocaleString() ?? "—"} = </span> : ""}
                              {l.event.grossAmount !== null ? yen(l.event.grossAmount, c.currency)
                                : l.event.unitAmount && l.event.quantity
                                ? yen(printRunOf(l.event.quantity, l.event.sampleQuantity ?? 0, l.event.unitAmount).base, c.currency) : ""}
                              <div className="faint">許諾料 {yen(l.event.amount, c.currency)}</div></>}
                              <EventTags e={l.event} usage={usage} /></>
                          : <span className="faint">—</span>}
                      </td>
                      <td className="code">{l.event?.occurredOn ?? <span className="faint">—</span>}</td>
                      <td><span className={`tag ${st.tag}`}>{st.label}</span></td>
                      <td>
                        <span className="row" style={{ gap: 4, flexWrap: "nowrap" }}>
                          {l.event?.documentId && (onOpenDocument
                            ? <button className="linky code" onClick={() => onOpenDocument(l.event!.documentId!)}>{l.event.documentNo ?? `#${l.event.documentId}`}</button>
                            : <span className="code">{l.event.documentNo ?? `#${l.event.documentId}`}</span>)}
                          {canWrite && l.event && !l.event.documentId && (
                            <button className="btn btn-sm" disabled={busy || editing !== null} onClick={() => startCorrect(l)}>直す</button>
                          )}
                          {canWrite && l.event && !l.event.documentId && (
                            <button className="btn btn-sm" disabled={busy} onClick={() => void voidEvent(l.event!)}>取り消す</button>
                          )}
                          {(() => {
                            const d = l.event?.documentId ? round.documents.find((x) => x.id === l.event!.documentId) : null;
                            if (!d || d.status !== "issued") return null;
                            if (d.paymentIds.length) return <span className="tag ok">支払あり</span>;
                            const on = merging?.has(d.id) ?? false;
                            const mergeBtn = onMerge && (
                              <button className={`btn btn-sm${on ? " primary" : ""}`} disabled={busy} aria-pressed={on}
                                      title="この計算書の報告を試算に加え、「計算書を作る」で退かせて 1 枚にまとめる"
                                      onClick={() => onMerge(d.id)}>{on ? "✓ 合わせて出す（外す）" : "合わせて出す"}</button>
                            );
                            if (d.net <= 0) return <><span className="tag">支払なし（差引 0）</span>{mergeBtn}</>;
                            return (
                              <>
                                <span className="tag warn">支払なし</span>
                                {onCreatePayment && <button className="btn btn-sm" disabled={busy} onClick={() => onCreatePayment(d.id)}>支払を立てる</button>}
                                {mergeBtn}
                              </>
                            );
                          })()}
                          {isAdmin && l.event?.documentId && onReissue && (
                            <button className="btn btn-sm" disabled={busy || editing !== null}
                                    title="例外：決定した計算書に載った数字を直し、訂正版を出し直す（admin）"
                                    onClick={() => startCorrect(l)}>修正して出し直す</button>
                          )}
                          {false && canWrite && !l.event && !l.part.skipped && (
                            <button className="btn btn-sm primary" disabled={busy || editing !== null} onClick={() => startEdit(l)}>数字を入れる</button>
                          )}
                          {canWrite && !l.event && !l.part.skipped && l.part.scheduleId && !l.part.events.length && (
                            <button className="btn btn-sm" disabled={busy} title="この回は報告が来なかった" onClick={() => void skip(l.part)}>報告なし</button>
                          )}
                          {canWrite && !l.event && l.planId && (
                            <button className="btn btn-sm" disabled={busy} title="予定の行を消す（実績は消えない）" onClick={() => void unplan(l.planId!)}>予定を外す</button>
                          )}
                          {canWrite && l.part.skipped && l.part.scheduleId && (
                            <button className="btn btn-sm" disabled={busy} onClick={() => void skip(l.part, true)}>取り消す</button>
                          )}
                        </span>
                      </td>
                    </>
                  )}
                </tr>
              );
            })])}
            {!lines.length && <tr><td colSpan={7} className="faint">この回に行はありません。</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** 製造の回に足せる条件：その回の作品のイベント式の条件すべて。 */
function eventConditionsOf(round: Round, view: LedgerView): LedgerCondition[] {
  return view.conditions.filter((c) => c.timing === "event"
    && (!round.workIds.length || (c.workId !== null && round.workIds.includes(c.workId))));
}

/**
 * 報告を足す先。時限式はその回（締め・schedule_id）、イベント式は締めを持たず
 * 「報告 1 件＝回 1 つ」なので scheduleId は null、発生日＝製造日が回の日になる。
 */
export interface ReportTarget {
  key: string; condition: LedgerCondition; scheduleId: number | null;
  closeOn: string | null; periodFrom: string | null; label: string | null;
}

/** 回の中から足す（時限式）。報告なしにした回には足さない。計算書済の回には足せる（遅れて来た報告は次の計算書に載る）。 */
function AddLine(
  { mode, round, view, conditionId, onCancel, onAdded, onError }: {
    mode: "report" | "plan"; round: Round; view: LedgerView; conditionId: number | null; onCancel: () => void;
    onAdded: (message: string) => void; onError: (m: string) => void;
  }
) {
  // 製造の回：この回の製造日で足す（同じ製造日なら同じ回に入る）。予定は製造の回には置かない。
  if (round.kind === "event") {
    const targets = eventConditionsOf(round, view).map((c): ReportTarget => ({
      key: `e:${c.id}`, condition: c, scheduleId: null, closeOn: round.closeOn, periodFrom: round.closeOn, label: null }));
    return <ReportAdd mode="report" targets={targets} initialConditionId={conditionId} fixedDate={round.closeOn}
                      onCancel={onCancel} onAdded={onAdded} onError={onError} />;
  }
  const targets: ReportTarget[] = round.parts.filter((p) => !p.skipped).flatMap((p) => {
    const c = view.conditions.find((x) => x.id === p.conditionId);
    if (!c || c.timing === "event") return [];
    return [{ key: `${p.conditionId}:${p.scheduleId ?? ""}`, condition: c, scheduleId: p.scheduleId,
              closeOn: p.closeOn, periodFrom: p.periodFrom, label: p.label }];
  });
  if (!targets.length) {
    return (
      <div className="note stack" style={{ gap: 4 }}>
        <b>この回には足せません</b>
        <span className="faint">この回の条件はすべて「報告なし」です。取り消してから足すか、別の回を選んでください。</span>
        <button className="btn btn-sm" onClick={onCancel}>閉じる</button>
      </div>
    );
  }
  return <ReportAdd mode={mode} targets={targets} initialConditionId={conditionId}
                    onCancel={onCancel} onAdded={onAdded} onError={onError} />;
}

/**
 * 報告（または予定）を足す：条件（作品・利用形態）→ 許諾先 → 言語 → 地域 → 数字。
 * 回の中（時限式）からも、台帳の上（イベント式の製造の報告）からも同じ形で使う。
 */
export function ReportAdd(
  { mode, targets, initialConditionId, fixedDate = null, onCancel, onAdded, onError }: {
    mode: "report" | "plan"; targets: ReportTarget[]; initialConditionId: number | null;
    /** 日付を変えさせない（既にある製造の回に足すとき。日付を変えると別の回になる）。 */
    fixedDate?: string | null;
    onCancel: () => void;
    onAdded: (message: string, on?: string) => void; onError: (m: string) => void;
  }
) {
  const first = targets.find((t) => t.condition.id === initialConditionId) ?? targets[0];
  const [targetKey, setTargetKey] = useState(first?.key ?? "");
  const [fromWhen, setFromWhen] = useState<"this" | "next">("this");
  const target = targets.find((t) => t.key === targetKey) ?? null;
  const cond = target?.condition ?? null;
  const eventStyle = cond?.timing === "event";
  const usage = cond?.usageType && ["sublicense", "oem"].includes(cond.usageType) ? cond.usageType : null;
  const [outs, setOuts] = useState<Array<{ id: number; name: string; partyName: string | null; languages: string[]; regions: string[] }>>([]);
  const [outId, setOutId] = useState("");
  const [language, setLanguage] = useState("");
  /** 報告の地域。相手の報告が地域まで分かれていないことがあるので複数選べる（全部なら許諾地域すべて）。 */
  const [regions, setRegions] = useState<string[]>([]);
  const [draft, setDraft] = useState<Draft>({ quantity: "", unit: "", gross: "", taxIncluded: false,
                                              on: fixedDate ?? target?.closeOn ?? new Date().toISOString().slice(0, 10), note: "" });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!cond || !usage) { setOuts([]); return; }
    api.get<{ conditions: typeof outs }>(`/conditions/${cond.id}/out-candidates?usage=${usage}`)
      .then((r) => { setOuts(r.conditions); setOutId(String(r.conditions[0]?.id ?? "")); })
      .catch((e: ApiError) => onError(e.message));
  }, [cond?.id, usage]);
  // 回を変えたら発生日はその回の締め日に（イベント式は製造日を人が入れる）。
  useEffect(() => { if (target?.closeOn) setDraft((d) => ({ ...d, on: target.closeOn! })); }, [target?.key]);
  const out = outs.find((o) => String(o.id) === outId) ?? null;
  useEffect(() => { setLanguage(out?.languages[0] ?? ""); setRegions(out?.regions[0] ? [out.regions[0]] : []); }, [out?.id]);
  const toggleRegion = (r: string) => setRegions((cur) => cur.includes(r) ? cur.filter((x) => x !== r) : [...cur, r]);
  if (!cond || !target) {
    return (
      <div className="note stack" style={{ gap: 4 }}>
        <b>足せる行がありません</b>
        <button className="btn btn-sm" onClick={onCancel}>閉じる</button>
      </div>
    );
  }
  const inHouse = cond.usageType === "in_house";
  const f = fieldsFor(usage ?? (inHouse ? "in_house" : null), cond.pricingModel, draft.basis, cond);

  async function plan() {
    if (!cond || !target) return;
    setBusy(true);
    try {
      // この回から＝この回の期間の始まり（無ければ締め日）。次の回から＝この回の締めの翌日。
      const fromOn = fromWhen === "this"
        ? (target.periodFrom ?? target.closeOn ?? draft.on)
        : iso(new Date(new Date(`${target.closeOn ?? draft.on}T00:00:00Z`).getTime() + 86_400_000));
      await api.post("/royalty-ledger/plans", {
        conditionId: cond.id, outConditionId: usage ? Number(outId) || null : null,
        languages: language ? [language] : [], regions, fromOn
      });
      onAdded("予定を置きました");
    } catch (e) { onError((e as ApiError).message); }
    finally { setBusy(false); }
  }
  async function add() {
    if (!cond || !target) return;
    setBusy(true);
    try {
      const u = usage ?? (inHouse ? "in_house" : null);
      const qty = f.quantity ? numOf(draft.quantity) : 0;
      const smp = f.sample ? numOf(draft.sample ?? "") : 0;
      const unit = f.unit ? numOf(draft.unit) : 0;
      if (f.copies) {
        const problem = printRunProblem(qty, smp, unit);
        if (problem) { onError(problem); setBusy(false); return; }
      }
      // 紙出版：報告額は 部数 × 基準価格（非加算は計算書で引く）。
      const gross = f.printRun ? printRunOf(qty, smp, unit).gross : f.gross ? numOf(draft.gross) : null;
      await api.post(`/conditions/${cond.id}/events`, {
        eventType: eventTypeFor(u, cond), occurredOn: draft.on, scheduleId: target.scheduleId,
        quantity: f.quantity ? qty || null : null,
        ...(f.sample ? { sampleQuantity: smp || null } : {}),
        unitAmount: f.unit ? unit || null : null,
        grossAmount: gross || null, amount: u ? 0 : (gross ?? 0),
        taxIncluded: f.tax ? draft.taxIncluded : null,
        usageType: u, outConditionId: usage ? Number(outId) || null : null,
        paymentStage: usage && draft.stage ? draft.stage : null,
        languages: language ? [language] : [], regions,
        note: draft.note.trim() || null
      });
      if (draft.stage) saveStageNote(draft.stage, draft.note);
      onAdded(eventStyle ? `${draft.on} 製造の回に報告を足しました` : "報告を足しました", draft.on);
    } catch (e) { onError((e as ApiError).message); }
    finally { setBusy(false); }
  }

  const isPlan = mode === "plan";
  return (
    <div className={`note stack${isPlan ? " pin" : ""}`} style={{ gap: 6 }}>
      <b>{isPlan ? "予定を作る" : eventStyle ? "製造の報告を追加（イベント式）" : "報告を追加"}</b>
      <span className="faint">{isPlan
        ? "数字はまだ無い。この許諾先・言語・地域から報告が来るはず、という行を置く。以後の回でも「来るはず」として待つ。"
        : eventStyle
        ? (fixedDate ? `この製造の回（${fixedDate}）に足す。` : "同じ製造日の報告は 1 つの回にまとまる。締めは要らず、支払日は条件の支払条件から決まる。")
        : "記録すると入力済の行になり、以後の回でも「来るはず」として待つ。地域まで分かれていない報告は地域を複数選ぶ（その地域の行がまとめて入力済になる）。"}</span>
      <div className="row" style={{ gap: 8 }}>
        <label className="row" style={{ gap: 4 }}><span className="faint">作品 · 利用形態</span>
          <select value={targetKey} onChange={(e) => setTargetKey(e.target.value)}>
            {targets.map((t) => (
              <option key={t.key} value={t.key}>
                {t.condition.workTitle ?? ""} · {t.condition.usageLabel}{t.label ? `（${t.label}）` : ""}
              </option>
            ))}
          </select></label>
        {usage && (
          <label className="row" style={{ gap: 4 }}><span className="faint">許諾先</span>
            <select value={outId} onChange={(e) => setOutId(e.target.value)}>
              {outs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              {!outs.length && <option value="">（許諾先がありません）</option>}
            </select></label>
        )}
        {out && out.languages.length > 0 && (
          <label className="row" style={{ gap: 4 }}><span className="faint">言語</span>
            <select value={language} onChange={(e) => setLanguage(e.target.value)}>
              {out.languages.map((l) => <option key={l} value={l}>{l}</option>)}
            </select></label>
        )}
        {out && out.regions.length > 0 && (
          <span className="row" style={{ gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <span className="faint">地域</span>
            {out.regions.map((r) => (
              <label key={r} className="ledger-check" style={{ whiteSpace: "nowrap" }}>
                <input type="checkbox" checked={regions.includes(r)} onChange={() => toggleRegion(r)} /> {r}
              </label>
            ))}
            <button type="button" className="btn btn-sm"
                    onClick={() => setRegions(regions.length === out.regions.length ? [out.regions[0]] : [...out.regions])}>
              {regions.length === out.regions.length ? "1 つに戻す" : "すべて（地域が分からない）"}
            </button>
          </span>
        )}
      </div>
      {isPlan ? (
        <div className="row" style={{ gap: 8 }}>
          <label className="row" style={{ gap: 4 }}><span className="faint">いつから</span>
            <select value={fromWhen} onChange={(e) => setFromWhen(e.target.value as "this" | "next")}>
              <option value="this">この回（{target.label ?? target.closeOn ?? ""}）から</option>
              <option value="next">次の回から</option>
            </select></label>
          <button className="btn btn-sm primary" disabled={busy || (Boolean(usage) && !outId)} onClick={() => void plan()}>予定を置く</button>
          <button className="btn btn-sm" disabled={busy} onClick={onCancel}>やめる</button>
          <span className="faint">置いた行は「予定」の色で並び、数字が来たら「数字を入れる」。来なければ「報告なし」か「予定を外す」。</span>
        </div>
      ) : (
      <div className="row" style={{ gap: 8 }}>
        {(usage === "oem" || usage === "sublicense") && <BasisSelect draft={draft} setDraft={setDraft} usage={usage} />}
        {!usage && !inHouse && isPubPrint(cond) && <BasisSelect draft={draft} setDraft={setDraft} print={cond} />}
        {usage && <StageFields draft={draft} setDraft={setDraft} />}
        {f.quantity && <input className="inline-input num" style={{ width: 90 }} placeholder={f.copies ? "部数" : "数量"} aria-label={f.copies ? "部数" : "数量"} value={draft.quantity} onChange={(e) => setDraft({ ...draft, quantity: e.target.value })} />}
        {f.copies && <PrintRunFields draft={draft} setDraft={setDraft} ratePpm={cond.ratePpm} currency={cond.currency} />}
        {f.unit && !f.copies && <input className="inline-input num" style={{ width: 110 }} placeholder={usage === "oem" ? "単価" : "基準価格"} aria-label="単価" value={draft.unit} onChange={(e) => setDraft({ ...draft, unit: e.target.value })} />}
        {f.gross && <input className="inline-input num" style={{ width: 130 }} placeholder={f.grossLabel} aria-label={f.grossLabel} value={draft.gross} onChange={(e) => setDraft({ ...draft, gross: e.target.value })} />}
        {f.tax && <label className="ledger-check"><input type="checkbox" checked={draft.taxIncluded} onChange={(e) => setDraft({ ...draft, taxIncluded: e.target.checked })} /> 税込</label>}
        <label className="row" style={{ gap: 4 }}>{eventStyle && <span className="faint">製造日</span>}
          {fixedDate ? <b>{fixedDate}</b>
            : <input className="inline-input" type="date" value={draft.on} aria-label={eventStyle ? "製造日" : "発生日"} onChange={(e) => setDraft({ ...draft, on: e.target.value })} />}</label>
        <button className="btn btn-sm primary" disabled={busy || (Boolean(usage) && !outId)} onClick={() => void add()}>記録</button>
        <button className="btn btn-sm" disabled={busy} onClick={onCancel}>やめる</button>
      </div>
      )}
    </div>
  );
}
