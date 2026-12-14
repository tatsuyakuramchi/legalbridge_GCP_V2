import { Fragment, useEffect, useMemo, useState, type ReactElement } from "react";
import { api, ApiError, money } from "./api.js";
import { useDebounced } from "./ListTools.js";
import { SearchSelect, searchParties } from "./SearchSelect.js";
import { usePublishers } from "./PublisherSelect.js";
import { CONDITION_USAGE_TYPES, takesTargetParty, targetPartyLabel } from "../server/core/condition-usage.js";
import type { MatrixApplyResult, MatrixCondition, MatrixSearchHit, MatrixWork } from "../server/works/matrix.js";
import { ShareImpactNote } from "./ShareImpact.js";
import { AllocationView } from "./WorkAllocation.js";
import { RightsScopePicker } from "./RightsScopePicker.js";
import { parseLanguages, parseRegions } from "../server/core/rights-scope.js";
import { buildAllocation } from "../server/works/allocation.js";
import type { ShareImpact } from "../server/royalty/share-impact.js";
import { roundToMillion, sharePpmFromEffective } from "../server/works/share-math.js";
import { WorkDupMerge } from "./WorkDupMerge.js";
import { buildFlow, inPubLabel, inSources, PUB_MEDIA_LABEL, type FlowEdition } from "../server/works/pub-flow.js";
import { DIGITAL_CYCLES, DIGITAL_CYCLE_DEFAULTS, PAY_DAYS, cycleLabel, digitalPaymentTerms, payDayLabel, payScheduleText, readDigitalCycle,
         type DigitalCycle, type DigitalCycleInput, type PayDay } from "../server/conditions/pub-digital-cycle.js";

/**
 * 作品の条件をまとめて直す（作品の画面の「まとめて直す」）。サーバは works/matrix.ts。
 *
 *   1. 作品を探して表に置く（著者名・作品名・作品コード）
 *   2. 表の値を押して直す（何か所でも。保存はまだ）。直したところは「旧 → 新」
 *        作品の行 … 著作権表示・共著者表記（クレジット表記の履歴に、適用開始日つきで足す）
 *        条件の行 … 取引モデル名（その場で直す）・料率・共著者と取り分（改訂か訂正）
 *   3. 取引モデル名の表記ゆれを、規則の名前（作品名｜取引モデル）にまとめてそろえる
 *   4. 理由を入れて「確かめる」（試算。何も変えない）→「この内容で変更する」
 */

export type ShareEdit = { partyId: number; partyName: string; sharePpm: number; note: string | null;
  /** 許諾者経由で払う（当社から直接分配の条件で、この人の分だけ許諾者が預かって分配する）。 */
  viaCounterparty?: boolean };
export type Distribution = "direct" | "representative";
interface CondEdit {
  name?: string; ratePpm?: number; shares?: ShareEdit[]; distribution?: Distribution;
  /** 定額・卸単価・MG・AG（最小通貨単位）。期間・独占性。IN・OUT とも同じ。 */
  flatAmount?: number; unitAmount?: number; mgAmount?: number | null; agAmount?: number | null;
  termStart?: string | null; termEnd?: string | null; exclusivity?: "exclusive" | "non_exclusive" | null;
  /** 版元・再許諾先（対象の許諾先）。null は一律。名前は表に出すためだけ（送らない）。その場で直る。 */
  targetPartyId?: number | null; targetPartyName?: string | null;
  /** 自動更新・更新の単位（月。null は 1 年）。その場で直る。 */
  autoRenew?: boolean; renewMonths?: number | null;
  /** 版元からさらに再許諾している（241）と再許諾先（手入力）。出版（紙・電子）の作者の条件だけ。その場で直る。 */
  publisherSublicense?: boolean; publisherSublicensee?: string | null;
  /** 支払条件（文）。電子書籍は集計のしかた（年 1 回・年 2 回・年 4 回）から作る。料率と同じく改訂・訂正に従う。 */
  paymentTerms?: string | null;
  /** 許諾地域・許諾言語（表示名。空は指定なし）。その場で直る。 */
  regions?: string[]; languages?: string[];
}
type EconKey = "flatAmount" | "unitAmount" | "mgAmount" | "agAmount" | "termStart" | "termEnd" | "exclusivity" | "paymentTerms";
const ECON_KEYS: EconKey[] = ["flatAmount", "unitAmount", "mgAmount", "agAmount", "termStart", "termEnd", "exclusivity", "paymentTerms"];
const EXCL_LABEL: Record<string, string> = { exclusive: "独占", non_exclusive: "非独占" };
/** 最小通貨単位 ⇔ 画面の数（円はそのまま、ドルなどは 1/100）。 */
const minorOf = (currency: string) => (["JPY", "KRW", "VND"].includes(currency) ? 1 : 100);
const toMinor = (text: string, currency: string): number | null => {
  const t = String(text).replace(/[,，\s¥$]/g, "");
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * minorOf(currency)) : NaN;
};
const fromMinor = (v: number | null | undefined, currency: string) => (v === null || v === undefined ? "" : String(v / minorOf(currency)));
/** 分配方法の呼び名（条件書の備考の「分配：…」と同じ言い方）。 */
const DISTRIBUTION_LABEL: Record<Distribution, string> = { representative: "許諾者から分配", direct: "当社から直接分配" };
export const distOf = (v: string | null | undefined): Distribution => (v === "representative" ? "representative" : "direct");
interface WorkEdit { copyrightNotice?: string; thirdPartyRights?: string | null }
/** 足す条件の取引モデル（OUT の出版の許諾は、再許諾＋媒体）。 */
type AddKind = "pub_print" | "pub_digital" | "pub_sub_print" | "pub_sub_digital" | "in_house" | "sublicense" | "oem"
  | "out_pub_print" | "out_pub_digital";
const ADD_KINDS: Record<"in" | "out", Array<{ value: AddKind; label: string }>> = {
  in: [
    { value: "pub_print", label: "出版（紙）" }, { value: "pub_digital", label: "出版（電子）" },
    { value: "pub_sub_print", label: "再許諾（紙）" }, { value: "pub_sub_digital", label: "再許諾（電子）" },
    { value: "in_house", label: "自社製造・自社販売" }, { value: "sublicense", label: "再許諾（ゲーム等）" }, { value: "oem", label: "自社製造・他社販売" }
  ],
  out: [
    { value: "out_pub_print", label: "出版の許諾（紙）" }, { value: "out_pub_digital", label: "出版の許諾（電子）" },
    { value: "sublicense", label: "再許諾（翻訳・ゲーム等）" }, { value: "oem", label: "自社製造・他社販売" }
  ]
};
interface AddDraft {
  key: string; workId: number; direction: "in" | "out"; kind: AddKind;
  counterpartyId: number | null; counterpartyName: string | null;
  /** 対象の許諾先（IN だけ。再許諾先・版元が決まっているとき）。空は一律。 */
  targetPartyId: number | null; targetPartyName: string | null;
  amountKind: "rate" | "flat" | "unit"; amount: string;
  basis: "" | "list" | "supply" | "receipts";
  termStart: string; termEnd: string; autoRenew: boolean; exclusivity: "" | "exclusive" | "non_exclusive";
}
/** 足す条件 → 送る形（純粋関数）。金額は 料率（%）／定額・卸単価（円）。 */
export function addPayload(d: AddDraft) {
  const usageType = d.kind === "out_pub_print" || d.kind === "out_pub_digital" ? "sublicense" : d.kind;
  const media = d.kind === "out_pub_print" ? "print" : d.kind === "out_pub_digital" ? "digital" : null;
  const n = Number(String(d.amount).replace(/[,，%％円¥\s]/g, ""));
  const amount = Number.isFinite(n) && String(d.amount).trim() !== "" ? n : null;
  return {
    key: d.key, workId: d.workId, direction: d.direction, usageType, media, counterpartyId: d.counterpartyId,
    targetPartyId: d.direction === "in" ? d.targetPartyId : null,
    ratePpm: d.amountKind === "rate" && amount !== null ? Math.round(amount * 10_000) : null,
    flatAmount: d.amountKind === "flat" && amount !== null ? Math.round(amount) : null,
    unitAmount: d.amountKind === "unit" && amount !== null ? Math.round(amount) : null,
    priceBasis: d.basis || null, termStart: d.termStart || null, termEnd: d.termEnd || null,
    autoRenew: d.autoRenew, exclusivity: d.exclusivity || null
  };
}
type Cell = { kind: "work"; id: number; field: "copyrightNotice" | "thirdPartyRights" }
  | { kind: "cond"; id: number; field: "name" | "ratePpm" | "shares" | "amount" | "mgag" | "term" | "excl" | "target" | "renew" | "via" | "cycle" | "scope" };

/** 出版（紙・電子）の作者の条件か（版元を選ぶ・独占性が必須・版元からの再許諾を持てる）。 */
const isPubIn = (c: { direction: string; usageType?: string | null }) =>
  c.direction === "in" && (c.usageType === "pub_print" || c.usageType === "pub_digital");
/** 版元からの再許諾の欄の書き方。 */
export const viaText = (on: boolean, to: string | null | undefined): string =>
  on ? `版元から再許諾：${(to ?? "").trim() || "あり"}` : "版元から再許諾：なし";

/** 電子書籍の集計のしかたの欄の書き方（「年 4 回（1〜3月分は5月末日、…）」）。読めなければ支払条件の文のまま。 */
export const cycleText = (terms: string | null | undefined): string => {
  const c = readDigitalCycle(terms);
  if (c) return `集計：${cycleLabel(c.cycle)}（${payScheduleText(c)}）`;
  return `集計：${String(terms ?? "").trim() ? `読めない支払条件「${String(terms).trim()}」` : "支払条件なし"}`;
};

/** 地域・言語の欄の書き方。空は指定なし（制限なし）。 */
export const scopeText = (regions: string[] | null | undefined, languages: string[] | null | undefined): string =>
  `地域：${(regions ?? []).join("、") || "指定なし"}／言語：${(languages ?? []).join("、") || "指定なし"}`;
const sameList = (a: string[] | null | undefined, b: string[] | null | undefined) => (a ?? []).join("、") === (b ?? []).join("、");

/** 更新の単位の呼び名（12 → 1年、18 → 1年6か月、6 → 6か月）。空は 1 年。 */
export const renewUnitText = (months: number | null | undefined): string => {
  const m = months && months > 0 ? months : 12;
  const y = Math.floor(m / 12), r = m % 12;
  return `${y ? `${y}年` : ""}${r ? `${r}か月` : ""}`;
};
/** 自動更新の欄の書き方。 */
export const renewText = (on: boolean, months: number | null | undefined): string =>
  on ? `自動更新：する（${renewUnitText(months)}ごと）` : "自動更新：しない";

const USAGE_LABEL = Object.fromEntries(CONDITION_USAGE_TYPES.map((u) => [u.value, u.label])) as Record<string, string>;
const BASIS_LABEL: Record<string, string> = { list: "定価・本体価格", supply: "卸価格", receipts: "受領額" };
export const pct = (ppm: number | null | undefined) =>
  ppm === null || ppm === undefined ? "—" : `${String(Number((ppm / 10_000).toFixed(4)))}%`;
const toPpm = (text: string): number | null => {
  const n = Number(String(text).replace(/[%％\s]/g, ""));
  return Number.isFinite(n) && n >= 0 && n <= 100 ? Math.round(n * 10_000) : null;
};
/** 取り分の表示。料率が分かれば実質料率（料率 × 取り分）も添える。 */
const sharesText = (s: ShareEdit[], ratePpm?: number | null) => (s.length
  ? s.map((x) => `${x.partyName} ${pct(x.sharePpm)}${ratePpm ? `（実質 ${pct(Math.round((ratePpm * x.sharePpm) / 1_000_000))}）` : ""}${x.viaCounterparty ? "［許諾者経由］" : ""}${x.note ? `［${x.note}］` : ""}`).join(" ／ ")
  : "（取り分なし＝相手先に全額）");
/** 表のセル：取り分があれば頭に分配方法を付ける。 */
export const withDist = (s: ShareEdit[], d: Distribution, ratePpm?: number | null) =>
  (s.length ? `【${DISTRIBUTION_LABEL[d]}】${sharesText(s, ratePpm)}` : sharesText(s, ratePpm));
export const sameShares = (a: ShareEdit[], b: ShareEdit[]) =>
  a.length === b.length && a.every((x, i) => x.partyId === b[i]!.partyId && x.sharePpm === b[i]!.sharePpm && (x.note ?? "") === (b[i]!.note ?? "")
    && Boolean(x.viaCounterparty) === Boolean(b[i]!.viaCounterparty));
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export function WorkMatrixEditor({ onClose, onOpenCondition, initialWorkIds }: {
  onClose: () => void;
  onOpenCondition?: (id: number) => void;
  initialWorkIds?: number[];
}) {
  const [q, setQ] = useState("");
  const query = useDebounced(q, 300);
  const [hits, setHits] = useState<MatrixSearchHit[] | null>(null);
  const [placed, setPlaced] = useState<number[]>(initialWorkIds ?? []);
  const [works, setWorks] = useState<MatrixWork[]>([]);
  const [condEdits, setCondEdits] = useState<Map<number, CondEdit>>(new Map());
  const [workEdits, setWorkEdits] = useState<Map<number, WorkEdit>>(new Map());
  /** 足す条件・消す条件（まとめて変更で一緒に当てる）。 */
  const [adds, setAdds] = useState<AddDraft[]>([]);
  const [removes, setRemoves] = useState<Set<number>>(new Set());
  /** 「分配を見る」を開いている作品（works/allocation.ts）。表で直した料率・取り分・分配方法を写して見せる（保存前の確認）。 */
  const [allocOpen, setAllocOpen] = useState<Set<number>>(new Set());
  const [cell, setCell] = useState<Cell | null>(null);
  const [mode, setMode] = useState<"revise" | "correct">("revise");
  const [effectiveFrom, setEffectiveFrom] = useState("");
  const [creditFrom, setCreditFrom] = useState(todayStr());
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<MatrixApplyResult | null>(null);
  /** 当てたあと：取り分を変えて古くなった決定済みの条件書（訂正版の下書きを作る口）。 */
  const [appliedImpact, setAppliedImpact] = useState<ShareImpact | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!query.trim()) { setHits(null); return; }
    let live = true;
    api.get<{ works: MatrixSearchHit[] }>(`/work-matrix/search?q=${encodeURIComponent(query.trim())}`)
      .then((r) => { if (live) setHits(r.works); }).catch((e: ApiError) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [query]);

  useEffect(() => {
    if (!placed.length) { setWorks([]); return; }
    let live = true;
    api.get<{ works: MatrixWork[] }>(`/work-matrix?ids=${placed.join(",")}`)
      .then((r) => { if (live) setWorks(r.works); }).catch((e: ApiError) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [placed, version]);

  const conds = useMemo(() => works.flatMap((w) => w.conditions.map((c) => ({ ...c, workTitle: w.title }))), [works]);
  // IN（作家などから取得）／OUT（許諾先・販売先へ許諾）の出し分け。既定は両方。
  const [dir, setDir] = useState<"both" | "in" | "out">("both");
  const dirOk = (c: MatrixCondition) => dir === "both" || c.direction === dir;
  const condById = useMemo(() => new Map(conds.map((c) => [c.id, c])), [conds]);
  const workById = useMemo(() => new Map(works.map((w) => [w.id, w])), [works]);

  // 直したところ（元と同じ値に戻したものは数えない）。
  const changes = useMemo(() => {
    const c: Array<{ id: number; edit: CondEdit }> = [];
    for (const [id, e] of condEdits) {
      const base = condById.get(id);
      if (!base) continue;
      const out: CondEdit = {};
      if (e.name !== undefined && e.name.trim() && e.name.trim() !== base.name) out.name = e.name.trim();
      if (e.ratePpm !== undefined && e.ratePpm !== base.ratePpm) out.ratePpm = e.ratePpm;
      if (e.shares !== undefined && !sameShares(e.shares, base.shares)) out.shares = e.shares;
      if (e.distribution !== undefined && e.distribution !== distOf(base.distribution)) out.distribution = e.distribution;
      for (const k of ECON_KEYS) {
        const v = e[k];
        if (v !== undefined && v !== (base[k] ?? null)) (out as Record<string, unknown>)[k] = v;
      }
      if (e.targetPartyId !== undefined && e.targetPartyId !== (base.targetPartyId ?? null)) {
        out.targetPartyId = e.targetPartyId; out.targetPartyName = e.targetPartyName ?? null;
      }
      if (e.autoRenew !== undefined && e.autoRenew !== base.autoRenew) out.autoRenew = e.autoRenew;
      if (e.renewMonths !== undefined && e.renewMonths !== (base.renewMonths ?? null)) out.renewMonths = e.renewMonths;
      if (e.publisherSublicense !== undefined && e.publisherSublicense !== Boolean(base.publisherSublicense)) out.publisherSublicense = e.publisherSublicense;
      if (e.publisherSublicensee !== undefined && (e.publisherSublicensee ?? null) !== (base.publisherSublicensee ?? null)) out.publisherSublicensee = e.publisherSublicensee;
      if (e.regions !== undefined && !sameList(e.regions, base.regions)) out.regions = e.regions;
      if (e.languages !== undefined && !sameList(e.languages, base.languages)) out.languages = e.languages;
      if (Object.keys(out).length) c.push({ id, edit: out });
    }
    const w: Array<{ id: number; edit: WorkEdit }> = [];
    for (const [id, e] of workEdits) {
      const base = workById.get(id);
      if (!base) continue;
      const out: WorkEdit = {};
      if (e.copyrightNotice !== undefined && e.copyrightNotice.trim() && e.copyrightNotice.trim() !== (base.copyrightNotice ?? "")) out.copyrightNotice = e.copyrightNotice.trim();
      if (e.thirdPartyRights !== undefined && (e.thirdPartyRights ?? "").trim() !== (base.thirdPartyRights ?? "")) out.thirdPartyRights = (e.thirdPartyRights ?? "").trim() || null;
      if (Object.keys(out).length) w.push({ id, edit: out });
    }
    return { conditions: c, works: w };
  }, [condEdits, workEdits, condById, workById]);
  const counts = {
    name: changes.conditions.filter((x) => x.edit.name !== undefined).length,
    rate: changes.conditions.filter((x) => x.edit.ratePpm !== undefined).length,
    shares: changes.conditions.filter((x) => x.edit.shares !== undefined || x.edit.distribution !== undefined).length,
    other: changes.conditions.filter((x) => ECON_KEYS.some((k) => x.edit[k] !== undefined)).length,
    // 版元・自動更新（金額に関わらないので、改訂・訂正の別を問わずその場で直る）。
    meta: changes.conditions.filter((x) => x.edit.targetPartyId !== undefined || x.edit.autoRenew !== undefined || x.edit.renewMonths !== undefined
      || x.edit.publisherSublicense !== undefined || x.edit.publisherSublicensee !== undefined
      || x.edit.regions !== undefined || x.edit.languages !== undefined).length,
    credit: changes.works.length
  };
  const total = counts.name + counts.rate + counts.shares + counts.other + counts.meta + counts.credit + adds.length + removes.size;
  const newAdd = (workId: number): AddDraft => ({
    key: `n${Date.now()}${Math.random().toString(36).slice(2, 6)}`, workId, direction: "in", kind: "pub_print",
    counterpartyId: null, counterpartyName: null, targetPartyId: null, targetPartyName: null,
    amountKind: "rate", amount: "", basis: "", termStart: "", termEnd: "",
    autoRenew: false, exclusivity: ""
  });
  const setAdd = (key: string, patch: Partial<AddDraft>) => { setAdds((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x))); setPreview(null); };
  const toggleRemove = (id: number) => {
    setRemoves((r) => { const n = new Set(r); if (n.has(id)) n.delete(id); else n.add(id); return n; });
    setCondEdits((m) => { const n = new Map(m); n.delete(id); return n; });
    setPreview(null);
  };
  const touchesEconomics = counts.rate + counts.shares + counts.other > 0;

  const setCond = (id: number, patch: CondEdit) => {
    setCondEdits((m) => { const n = new Map(m); n.set(id, { ...(n.get(id) ?? {}), ...patch }); return n; });
    setPreview(null);
  };
  const setWork = (id: number, patch: WorkEdit) => {
    setWorkEdits((m) => { const n = new Map(m); n.set(id, { ...(n.get(id) ?? {}), ...patch }); return n; });
    setPreview(null);
  };
  const undoCond = (id: number, field: keyof CondEdit) => setCondEdits((m) => {
    const n = new Map(m); const e = { ...(n.get(id) ?? {}) }; delete e[field]; n.set(id, e); return n;
  });
  const undoWork = (id: number, field: keyof WorkEdit) => setWorkEdits((m) => {
    const n = new Map(m); const e = { ...(n.get(id) ?? {}) }; delete e[field]; n.set(id, e); return n;
  });

  const place = (id: number) => setPlaced((p) => (p.includes(id) ? p : [...p, id]));
  const unplace = (id: number) => {
    setPlaced((p) => p.filter((x) => x !== id));
    const w = workById.get(id);
    if (w) {
      setCondEdits((m) => { const n = new Map(m); for (const c of w.conditions) n.delete(c.id); return n; });
      setWorkEdits((m) => { const n = new Map(m); n.delete(id); return n; });
      setAdds((xs) => xs.filter((x) => x.workId !== id));
      setRemoves((r) => { const n = new Set(r); for (const c of w.conditions) n.delete(c.id); return n; });
    }
  };

  // 取引モデル名の表記ゆれ：規則の名前と違う条件を、取引モデルごとにまとめる。
  const nameGroups = useMemo(() => {
    const groups = new Map<string, MatrixCondition[]>();
    for (const c of conds) {
      if (!c.suggestedName) continue;
      const edited = condEdits.get(c.id)?.name;
      if (edited !== undefined && edited.trim() === c.suggestedName) continue;
      const key = c.usageType ?? "";
      groups.set(key, [...(groups.get(key) ?? []), c]);
    }
    return [...groups.entries()];
  }, [conds, condEdits]);

  async function run(dry: boolean) {
    // 足す条件は相手先と金額が要る（送る前に言う。サーバの入力の形の誤りより分かりやすく）。
    const lacking = adds.find((a) => !a.counterpartyId || !String(a.amount).trim() || a.targetPartyId === -1);
    if (lacking) {
      const title = workById.get(lacking.workId)?.title ?? "作品";
      setError(`「${title}」に足す条件の${!lacking.counterpartyId ? "相手先" : lacking.targetPartyId === -1 ? "対象の許諾先" : "料率・金額"}を入れてください`);
      return;
    }
    // 出版（紙・電子）の作者の条件は独占・非独占が要る（条件書の一覧に「—」で出てしまう）。サーバも止める。
    const noExcl = [
      ...changes.conditions.map((x) => ({ base: condById.get(x.id), edit: x.edit }))
        .filter(({ base, edit }) => base && isPubIn(base) && !(edit.exclusivity !== undefined ? edit.exclusivity : base.exclusivity))
        .map(({ base }) => `${workById.get(base!.workId)?.title ?? "作品"}｜${base!.conditionNo ?? base!.name}`),
      ...adds.filter((a) => a.direction === "in" && (a.kind === "pub_print" || a.kind === "pub_digital") && !a.exclusivity)
        .map((a) => `${workById.get(a.workId)?.title ?? "作品"}（足す条件）`)
    ];
    if (noExcl.length) {
      window.alert(`出版の条件は独占・非独占を選んでください（条件書の一覧に「—」で出てしまいます）。\n\n${noExcl.slice(0, 10).join("\n")}${noExcl.length > 10 ? `\nほか ${noExcl.length - 10} 本` : ""}`);
      setError(`独占・非独占が空の出版の条件があります（${noExcl.length} 本）。表の「独占」の欄で選んでください`);
      return;
    }
    setBusy(true); setError(null); setNotice(null); setAppliedImpact(null);
    const body = {
      conditions: changes.conditions.map((x) => ({
        id: x.id, ...x.edit, targetPartyName: undefined,
        ...(x.edit.shares ? { shares: x.edit.shares.map((s) => ({ partyId: s.partyId, sharePpm: s.sharePpm, note: s.note })) } : {})
      })),
      works: changes.works.map((x) => ({ id: x.id, ...x.edit })),
      adds: adds.map(addPayload), removes: [...removes].map((id) => ({ id })),
      mode, effectiveFrom: effectiveFrom || null, creditFrom: creditFrom || null, reason: reason.trim()
    };
    try {
      const r = await api.post<MatrixApplyResult>(dry ? "/work-matrix/preview" : "/work-matrix/apply", body);
      if (dry || !r.applied) { setPreview(r); return; }
      const revised = r.items.filter((i) => i.revisedTo).length;
      const added = r.items.filter((i) => i.target === "add").length;
      const removed = r.items.filter((i) => i.target === "remove").length;
      setNotice(`まとめて変更しました（${r.items.length} 件${revised ? `・改訂 ${revised} 本` : ""}${added ? `・追加 ${added} 本` : ""}${removed ? `・削除 ${removed} 本` : ""}）`);
      setAppliedImpact(r.shareImpact ?? null);
      setCondEdits(new Map()); setWorkEdits(new Map()); setAdds([]); setRemoves(new Set()); setPreview(null); setCell(null);
      setVersion((v) => v + 1);
    } catch (e) { setError((e as ApiError).message); }
    finally { setBusy(false); }
  }

  /** セル：押すと入力欄。直していれば「旧 → 新」と元に戻す×。 */
  const shown = (opts: { open: boolean; changed: boolean; old: string; now: string; onOpen: () => void; onUndo: () => void; editor: () => ReactElement; mono?: boolean }) => (
    opts.open ? opts.editor() : (
      <span className={`mx-cell${opts.changed ? " mx-chg" : ""}${opts.mono ? " mono" : ""}`} role="button" tabIndex={0}
            title="押して直す" onClick={opts.onOpen} onKeyDown={(e) => { if (e.key === "Enter") opts.onOpen(); }}>
        {opts.changed && <span className="mx-old">{opts.old || "（空）"}</span>}
        {opts.now || <span className="faint">（空）</span>}
        {opts.changed && <button type="button" className="linky mx-undo" title="元に戻す"
                                 onClick={(e) => { e.stopPropagation(); opts.onUndo(); }}>×</button>}
      </span>
    )
  );
  const isOpen = (c: Cell) => cell !== null && cell.kind === c.kind && cell.id === c.id && cell.field === c.field;

  return (
    <div className="panel mx">
      <div className="panel-hd">
        <h2>作品の条件をまとめて直す</h2>
        <span className="faint">作品を探して表に置く → 値を押して直す（何か所でも）→ 理由を入れて、まとめて変更する</span>
        <button className="btn btn-sm" style={{ marginLeft: "auto" }} onClick={onClose}>閉じる</button>
      </div>
      <div className="panel-bd stack" style={{ gap: 12 }}>
        {error && <div className="alert">{error}</div>}
        {notice && <div className="note ok">{notice}</div>}
        {notice && <ShareImpactNote impact={appliedImpact} after />}

        {/* 1. 探して置く */}
        <section className="stack" style={{ gap: 6 }}>
          <b>1. 作品を探して表に置く</b>
          <div className="row" style={{ gap: 8 }}>
            <input value={q} onChange={(e) => setQ(e.target.value)} style={{ minWidth: 320 }} aria-label="作品を探す"
                   placeholder="著者名・作品名・作品コード（著者名は条件の相手先と共著者から引く）" />
            {hits && hits.length > 0 && (
              <button className="btn btn-sm" onClick={() => setPlaced((p) => [...p, ...hits.map((h) => h.id).filter((id) => !p.includes(id))])}>
                表示中をすべて置く（{hits.length}）</button>
            )}
            {placed.length > 0 && <button className="btn btn-sm" onClick={() => { setPlaced([]); setCondEdits(new Map()); setWorkEdits(new Map()); setAdds([]); setRemoves(new Set()); }}>表を空にする</button>}
          </div>
          {hits && (
            <div className="mx-hits">
              {hits.map((h) => {
                const on = placed.includes(h.id);
                return (
                  <button key={h.id} type="button" className={`mx-hit${on ? " on" : ""}`} onClick={() => (on ? unplace(h.id) : place(h.id))}
                          title={h.authors.length ? `著者：${h.authors.join("・")}` : undefined}>
                    {on ? "✓ " : "＋ "}{h.title}
                    {h.workCode && <span className="code faint"> {h.workCode}</span>}
                    <span className="faint">　条件 {h.conditionCount}</span>
                  </button>
                );
              })}
              {!hits.length && <span className="faint">見つかりません</span>}
            </div>
          )}
        </section>

        {/* 重複した作品をまとめる */}
        {works.length > 0 && (
          <WorkDupMerge placed={placed} works={works} version={version} onPlace={place}
            onMerged={(fromIds, intoId, message) => {
              setPlaced((p) => { const rest = p.filter((x) => !fromIds.includes(x)); return rest.includes(intoId) ? rest : [...rest, intoId]; });
              setCondEdits((m) => { const n = new Map(m); for (const w of works) if (fromIds.includes(w.id)) for (const c of w.conditions) n.delete(c.id); return n; });
              setWorkEdits((m) => { const n = new Map(m); for (const id of fromIds) n.delete(id); return n; });
              setAdds((xs) => xs.filter((x) => !fromIds.includes(x.workId)));
              setPreview(null); setNotice(message); setVersion((v) => v + 1);
            }} />
        )}

        {/* 2. 表 */}
        {works.length > 0 && (
          <section className="stack" style={{ gap: 6 }}>
            <div className="row" style={{ gap: 6 }}>
              <span className="faint">出す条件</span>
              {([["both", "IN・OUT 両方"], ["in", "IN（作家などから取得）"], ["out", "OUT（許諾先・販売先）"]] as const).map(([k, label]) => (
                <button key={k} type="button" className="chip" aria-pressed={dir === k} onClick={() => setDir(k)}>
                  {label}（{conds.filter((c) => k === "both" || c.direction === k).length}）</button>
              ))}
            </div>
            <b>2. 表（{works.length} 作品・条件明細 {conds.length} 本）<span className="faint" style={{ fontWeight: 400 }}>　値を押すと入力欄。直したところは黄色で「旧 → 新」。保存は下の「まとめて変更する」まで行いません</span></b>
            <div className="tablewrap">
              <table className="mx-table">
                <thead><tr><th>条件番号</th><th>取引モデル名（条件名）</th><th>利用区分・相手先</th><th className="num">料率・単価・定額</th><th>算定の基礎</th>
                  <th className="num">MG／AG</th><th>期間</th><th>独占性・地域・言語</th><th>共著者と取り分</th><th>状態</th></tr></thead>
                <tbody>
                  {works.map((w) => {
                    const we = workEdits.get(w.id) ?? {};
                    return (
                      <Fragment key={w.id}>
                        <tr className="mx-work">
                          <td colSpan={10}>
                            <div className="row" style={{ gap: 14, alignItems: "baseline", flexWrap: "wrap" }}>
                              <span><b>{w.title}</b> {w.workCode && <span className="code faint">{w.workCode}</span>}</span>
                              <span><span className="faint">著作権表示 </span>
                                {shown({
                                  open: isOpen({ kind: "work", id: w.id, field: "copyrightNotice" }),
                                  changed: we.copyrightNotice !== undefined && we.copyrightNotice !== (w.copyrightNotice ?? ""),
                                  old: w.copyrightNotice ?? "", now: we.copyrightNotice ?? w.copyrightNotice ?? "",
                                  onOpen: () => setCell({ kind: "work", id: w.id, field: "copyrightNotice" }),
                                  onUndo: () => undoWork(w.id, "copyrightNotice"),
                                  editor: () => <TextEditor initial={we.copyrightNotice ?? w.copyrightNotice ?? ""} width={280}
                                    onDone={(v) => { if (v !== null) setWork(w.id, { copyrightNotice: v }); setCell(null); }} />
                                })}</span>
                              <span><span className="faint">共著者表記 </span>
                                {shown({
                                  open: isOpen({ kind: "work", id: w.id, field: "thirdPartyRights" }),
                                  changed: we.thirdPartyRights !== undefined && (we.thirdPartyRights ?? "") !== (w.thirdPartyRights ?? ""),
                                  old: w.thirdPartyRights ?? "", now: (we.thirdPartyRights !== undefined ? we.thirdPartyRights : w.thirdPartyRights) ?? "",
                                  onOpen: () => setCell({ kind: "work", id: w.id, field: "thirdPartyRights" }),
                                  onUndo: () => undoWork(w.id, "thirdPartyRights"),
                                  editor: () => <TextEditor initial={(we.thirdPartyRights !== undefined ? we.thirdPartyRights : w.thirdPartyRights) ?? ""} width={280}
                                    placeholder="例：共著：見本 花子／挿絵：見本 次郎"
                                    onDone={(v) => { if (v !== null) setWork(w.id, { thirdPartyRights: v }); setCell(null); }} />
                                })}</span>
                              {w.pendingCredit && <span className="tag" title={w.pendingCredit.copyrightNotice}>表記の予約 {w.pendingCredit.effectiveFrom}</span>}
                              <button className="linky" style={{ marginLeft: "auto" }}
                                      title="この作品で当社が払う相手と料率（IN の条件明細）を 1 枚の表で。表で直した値も写します"
                                      onClick={() => setAllocOpen((prev) => { const n = new Set(prev); if (n.has(w.id)) n.delete(w.id); else n.add(w.id); return n; })}>
                                {allocOpen.has(w.id) ? "分配を閉じる" : "分配を見る"}</button>
                              <button className="linky" onClick={() => unplace(w.id)}>表から外す</button>
                            </div>
                          </td>
                        </tr>
                        {allocOpen.has(w.id) && (
                          <tr className="mx-alloc"><td colSpan={10}>
                            <AllocationView compact onOpenCondition={onOpenCondition}
                              table={buildAllocation(w.conditions.filter((c) => !removes.has(c.id)).map((c) => {
                                const e = condEdits.get(c.id) ?? {};
                                return { ...c, ratePpm: e.ratePpm ?? c.ratePpm, flatAmount: e.flatAmount ?? c.flatAmount, unitAmount: e.unitAmount ?? c.unitAmount,
                                         shares: e.shares ?? c.shares, distribution: e.distribution ?? c.distribution };
                              }))} />
                            {w.conditions.some((c) => condEdits.has(c.id) || removes.has(c.id)) && <div className="faint">表で直した値（まだ保存していない）を写しています</div>}
                          </td></tr>
                        )}
                        {dir === "both" && <PubFlow work={w} onOpenCondition={onOpenCondition} />}
                        {!w.conditions.filter(dirOk).length && <tr><td colSpan={10} className="faint">{dir === "both" ? "ライセンスの条件明細がありません" : `${dir === "in" ? "IN" : "OUT"} の条件明細がありません`}</td></tr>}
                        {w.conditions.filter(dirOk).map((c) => {
                          const e = condEdits.get(c.id) ?? {};
                          const rateEditable = c.pricingModel === "revenue_rate";
                          const sharesEditable = rateEditable && c.direction === "in";
                          const nowShares = e.shares ?? c.shares;
                          return (
                            <tr key={c.id} className={removes.has(c.id) ? "mx-removed" : undefined}>
                              <td className="code">
                                {onOpenCondition ? <button className="linky code" onClick={() => onOpenCondition(c.id)}>{c.conditionNo ?? `#${c.id}`}</button> : c.conditionNo}
                                {c.status === "scheduled" && <div><span className="tag">予約 {c.effectiveFrom}</span></div>}
                              </td>
                              <td>{shown({
                                open: isOpen({ kind: "cond", id: c.id, field: "name" }),
                                changed: e.name !== undefined && e.name !== c.name, old: c.name, now: e.name ?? c.name,
                                onOpen: () => setCell({ kind: "cond", id: c.id, field: "name" }),
                                onUndo: () => undoCond(c.id, "name"),
                                editor: () => <TextEditor initial={e.name ?? c.name} width={300}
                                  onDone={(v) => { if (v !== null && v.trim()) setCond(c.id, { name: v.trim() }); setCell(null); }} />
                              })}</td>
                              <td><span className={`tag ${c.direction === "in" ? "in" : "out"}`}>{c.direction === "in" ? "IN" : "OUT"}</span> {usageText(c, w.editions)}
                                {c.counterpartyName && <div className="faint">{c.counterpartyName}</div>}
                                {c.direction === "in" && takesTargetParty(c.usageType) ? (() => {
                                  const label = targetPartyLabel(c.usageType).replace("（対象の許諾先）", "");
                                  const nowId = e.targetPartyId !== undefined ? e.targetPartyId : (c.targetPartyId ?? null);
                                  const nowName = e.targetPartyId !== undefined ? (e.targetPartyName ?? null) : (c.targetPartyName ?? null);
                                  const text = (name: string | null) => `${label}：${name ?? "一律"}`;
                                  return <div>{shown({
                                    open: isOpen({ kind: "cond", id: c.id, field: "target" }),
                                    changed: e.targetPartyId !== undefined && e.targetPartyId !== (c.targetPartyId ?? null),
                                    old: text(c.targetPartyName ?? null), now: text(nowName),
                                    onOpen: () => setCell({ kind: "cond", id: c.id, field: "target" }),
                                    onUndo: () => { undoCond(c.id, "targetPartyId"); undoCond(c.id, "targetPartyName"); },
                                    editor: () => <TargetEditor cond={c} work={w} conds={conds} label={label} initialId={nowId} initialName={nowName}
                                      onDone={(v, ids) => { if (v) for (const id of ids) setCond(id, { targetPartyId: v.id, targetPartyName: v.name }); setCell(null); }} />
                                  })}</div>;
                                })() : c.targetPartyName && <div className="faint" title="対象の許諾先（再許諾先・版元）。この相手の分だけに効く">→ {c.targetPartyName} 向け</div>}
                                {isPubIn(c) && (() => {
                                  const nowOn = e.publisherSublicense !== undefined ? e.publisherSublicense : Boolean(c.publisherSublicense);
                                  const nowTo = e.publisherSublicensee !== undefined ? e.publisherSublicensee : (c.publisherSublicensee ?? null);
                                  return <div>{shown({
                                    open: isOpen({ kind: "cond", id: c.id, field: "via" }),
                                    changed: (e.publisherSublicense !== undefined && e.publisherSublicense !== Boolean(c.publisherSublicense))
                                      || (e.publisherSublicensee !== undefined && (e.publisherSublicensee ?? null) !== (c.publisherSublicensee ?? null)),
                                    old: viaText(Boolean(c.publisherSublicense), c.publisherSublicensee), now: viaText(nowOn, nowTo),
                                    onOpen: () => setCell({ kind: "cond", id: c.id, field: "via" }),
                                    onUndo: () => { undoCond(c.id, "publisherSublicense"); undoCond(c.id, "publisherSublicensee"); },
                                    editor: () => <ViaEditor cond={c} conds={conds} initialOn={nowOn} initialTo={nowTo}
                                      onDone={(v, ids) => { if (v) for (const id of ids) setCond(id, v); setCell(null); }} />
                                  })}</div>;
                                })()}
                                {c.direction === "in" && (() => {
                                  const from = inSources(c.usageType, w.editions, w.conditions, c.targetPartyName);
                                  return from.length ? <div className="faint mx-from">← {from.join("・")} から入る分</div> : null;
                                })()}</td>
                              <td className="num">{rateEditable ? shown({
                                open: isOpen({ kind: "cond", id: c.id, field: "ratePpm" }), mono: true,
                                changed: e.ratePpm !== undefined && e.ratePpm !== c.ratePpm, old: pct(c.ratePpm), now: pct(e.ratePpm ?? c.ratePpm),
                                onOpen: () => setCell({ kind: "cond", id: c.id, field: "ratePpm" }),
                                onUndo: () => undoCond(c.id, "ratePpm"),
                                editor: () => <RateEditor cond={c} initial={e.ratePpm ?? c.ratePpm} conds={conds}
                                  onDone={(ppm, ids) => { if (ppm !== null) for (const id of ids) setCond(id, { ratePpm: ppm }); setCell(null); }} />
                              }) : (c.pricingModel === "unit_rate" || c.pricingModel === "fixed") ? (() => {
                                const key = c.pricingModel === "unit_rate" ? "unitAmount" : "flatAmount";
                                const label = c.pricingModel === "unit_rate" ? "卸単価" : "定額";
                                const cur = (e[key] ?? c[key]) as number | null;
                                return shown({
                                  open: isOpen({ kind: "cond", id: c.id, field: "amount" }), mono: true,
                                  changed: e[key] !== undefined && e[key] !== c[key],
                                  old: `${label} ${money(c[key], c.currency)}`, now: `${label} ${money(cur, c.currency)}`,
                                  onOpen: () => setCell({ kind: "cond", id: c.id, field: "amount" }),
                                  onUndo: () => undoCond(c.id, key),
                                  editor: () => <FieldsEditor cond={c} conds={conds} title={label}
                                    fields={[{ key, label: `${label}（${c.currency}）`, type: "money" }]} edit={e}
                                    onDone={(v, ids) => { if (v) for (const id of ids) setCond(id, v); setCell(null); }} />
                                });
                              })() : <span className="faint">—</span>}</td>
                              <td><span className="faint">{BASIS_LABEL[c.priceBasis ?? ""] ?? "—"}</span>
                                {c.usageType === "pub_digital" && <div>{shown({
                                  open: isOpen({ kind: "cond", id: c.id, field: "cycle" }),
                                  changed: e.paymentTerms !== undefined && (e.paymentTerms ?? null) !== (c.paymentTerms ?? null),
                                  old: cycleText(c.paymentTerms), now: cycleText(e.paymentTerms !== undefined ? e.paymentTerms : c.paymentTerms),
                                  onOpen: () => setCell({ kind: "cond", id: c.id, field: "cycle" }),
                                  onUndo: () => undoCond(c.id, "paymentTerms"),
                                  editor: () => <CycleEditor cond={c} conds={conds}
                                    initial={e.paymentTerms !== undefined ? e.paymentTerms : (c.paymentTerms ?? null)}
                                    onDone={(terms, ids) => { if (terms) for (const id of ids) setCond(id, { paymentTerms: terms }); setCell(null); }} />
                                })}</div>}</td>
                              <td className="num">{shown({
                                open: isOpen({ kind: "cond", id: c.id, field: "mgag" }), mono: true,
                                changed: (e.mgAmount !== undefined && e.mgAmount !== c.mgAmount) || (e.agAmount !== undefined && e.agAmount !== c.agAmount),
                                old: `${money(c.mgAmount, c.currency)}／${money(c.agAmount, c.currency)}`,
                                now: `${money(e.mgAmount !== undefined ? e.mgAmount : c.mgAmount, c.currency)}／${money(e.agAmount !== undefined ? e.agAmount : c.agAmount, c.currency)}`,
                                onOpen: () => setCell({ kind: "cond", id: c.id, field: "mgag" }),
                                onUndo: () => { undoCond(c.id, "mgAmount"); undoCond(c.id, "agAmount"); },
                                editor: () => <FieldsEditor cond={c} conds={conds} title="MG・AG"
                                  fields={[{ key: "mgAmount", label: `MG 最低保証（${c.currency}）`, type: "money", nullable: true },
                                           { key: "agAmount", label: `AG 前払保証（${c.currency}）`, type: "money", nullable: true }]} edit={e}
                                  onDone={(v, ids) => { if (v) for (const id of ids) setCond(id, v); setCell(null); }} />
                              })}</td>
                              <td>{shown({
                                open: isOpen({ kind: "cond", id: c.id, field: "term" }), mono: true,
                                changed: (e.termStart !== undefined && e.termStart !== c.termStart) || (e.termEnd !== undefined && e.termEnd !== c.termEnd),
                                old: `${c.termStart ?? "—"}〜${c.termEnd ?? "—"}`,
                                now: `${(e.termStart !== undefined ? e.termStart : c.termStart) ?? "—"}〜${(e.termEnd !== undefined ? e.termEnd : c.termEnd) ?? "—"}`,
                                onOpen: () => setCell({ kind: "cond", id: c.id, field: "term" }),
                                onUndo: () => { undoCond(c.id, "termStart"); undoCond(c.id, "termEnd"); },
                                editor: () => <FieldsEditor cond={c} conds={conds} title="期間"
                                  fields={[{ key: "termStart", label: "開始", type: "date", nullable: true },
                                           { key: "termEnd", label: "終了", type: "date", nullable: true,
                                             disabled: c.autoRenew ? "自動更新の条件は終了日を表では直せません（更新回数が 0 回に戻るため）。延ばすのは「契約期間を更新」で" : undefined }]} edit={e}
                                  onDone={(v, ids) => { if (v) for (const id of ids) setCond(id, v); setCell(null); }} />
                              })}
                                <div>{shown({
                                  open: isOpen({ kind: "cond", id: c.id, field: "renew" }),
                                  changed: (e.autoRenew !== undefined && e.autoRenew !== c.autoRenew)
                                    || (e.renewMonths !== undefined && e.renewMonths !== (c.renewMonths ?? null)),
                                  old: renewText(c.autoRenew, c.renewMonths),
                                  now: renewText(e.autoRenew !== undefined ? e.autoRenew : c.autoRenew, e.renewMonths !== undefined ? e.renewMonths : c.renewMonths),
                                  onOpen: () => setCell({ kind: "cond", id: c.id, field: "renew" }),
                                  onUndo: () => { undoCond(c.id, "autoRenew"); undoCond(c.id, "renewMonths"); },
                                  editor: () => <RenewEditor cond={c} conds={conds}
                                    hasEnd={Boolean(e.termEnd !== undefined ? e.termEnd : c.termEnd)}
                                    initialOn={e.autoRenew !== undefined ? e.autoRenew : c.autoRenew}
                                    initialMonths={e.renewMonths !== undefined ? e.renewMonths : (c.renewMonths ?? null)}
                                    endOf={(id) => { const x = condEdits.get(id)?.termEnd; const b = condById.get(id); return Boolean(x !== undefined ? x : b?.termEnd); }}
                                    onDone={(v, ids) => { if (v) for (const id of ids) setCond(id, v); setCell(null); }} />
                                })}</div></td>
                              <td>{shown({
                                open: isOpen({ kind: "cond", id: c.id, field: "excl" }),
                                changed: e.exclusivity !== undefined && e.exclusivity !== c.exclusivity,
                                old: EXCL_LABEL[c.exclusivity ?? ""] ?? "—", now: EXCL_LABEL[(e.exclusivity !== undefined ? e.exclusivity : c.exclusivity) ?? ""] ?? "—",
                                onOpen: () => setCell({ kind: "cond", id: c.id, field: "excl" }),
                                onUndo: () => undoCond(c.id, "exclusivity"),
                                editor: () => <FieldsEditor cond={c} conds={conds} title="独占性"
                                  fields={[{ key: "exclusivity", label: "独占性", type: "excl" }]} edit={e}
                                  onDone={(v, ids) => { if (v) for (const id of ids) setCond(id, v); setCell(null); }} />
                              })}
                                <div>{shown({
                                  open: isOpen({ kind: "cond", id: c.id, field: "scope" }),
                                  changed: (e.regions !== undefined && !sameList(e.regions, c.regions)) || (e.languages !== undefined && !sameList(e.languages, c.languages)),
                                  old: scopeText(c.regions, c.languages),
                                  now: scopeText(e.regions ?? c.regions, e.languages ?? c.languages),
                                  onOpen: () => setCell({ kind: "cond", id: c.id, field: "scope" }),
                                  onUndo: () => { undoCond(c.id, "regions"); undoCond(c.id, "languages"); },
                                  editor: () => <ScopeEditor cond={c} conds={conds}
                                    initialRegions={e.regions ?? c.regions ?? []} initialLanguages={e.languages ?? c.languages ?? []}
                                    onDone={(v, ids) => { if (v) for (const id of ids) setCond(id, v); setCell(null); }} />
                                })}</div></td>
                              <td>{sharesEditable ? shown({
                                open: isOpen({ kind: "cond", id: c.id, field: "shares" }),
                                changed: (e.shares !== undefined && !sameShares(e.shares, c.shares))
                                  || (e.distribution !== undefined && e.distribution !== distOf(c.distribution)),
                                old: withDist(c.shares, distOf(c.distribution), c.ratePpm),
                                now: withDist(nowShares, e.distribution ?? distOf(c.distribution), e.ratePpm ?? c.ratePpm),
                                onOpen: () => setCell({ kind: "cond", id: c.id, field: "shares" }),
                                onUndo: () => { undoCond(c.id, "shares"); undoCond(c.id, "distribution"); },
                                editor: () => <SharesEditor cond={c} initial={nowShares} conds={conds} ratePpm={e.ratePpm ?? c.ratePpm}
                                  distribution={e.distribution ?? distOf(c.distribution)}
                                  onDone={(list, ids, dist) => { if (list) for (const id of ids) setCond(id, { shares: list, distribution: dist }); setCell(null); }} />
                              }) : <span className="faint">{c.shares.length ? withDist(c.shares, distOf(c.distribution), c.ratePpm) : "—"}</span>}</td>
                              <td>{c.hasDocument && <span className="tag ok">文書あり</span>}{c.hasEvents && <span className="tag">実績あり</span>}{c.hasPayment && <span className="tag warn">支払あり</span>}
                                <div><button className="linky mx-del" onClick={() => toggleRemove(c.id)}
                                  title={removes.has(c.id) ? "削除をやめる" : "この条件を削除する（無効化。条件明細の画面から戻せる）"}>
                                  {removes.has(c.id) ? "削除をやめる" : "削除"}</button></div></td>
                            </tr>
                          );
                        })}
                        {adds.filter((a) => a.workId === w.id).map((a) => (
                          <AddRow key={a.key} draft={a} work={w} onChange={(patch) => setAdd(a.key, patch)}
                                  onCancel={() => { setAdds((xs) => xs.filter((x) => x.key !== a.key)); setPreview(null); }} />
                        ))}
                        <tr className="mx-addline"><td colSpan={10}>
                          <button className="linky" onClick={() => { setAdds((xs) => [...xs, newAdd(w.id)]); setPreview(null); }}>＋ この作品に条件を足す</button>
                        </td></tr>
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* 3. 取引モデル名の表記ゆれ */}
        {works.length > 0 && (
          <section className="stack" style={{ gap: 6 }}>
            <b>3. 取引モデル名をそろえる</b>
            {!nameGroups.length
              ? <span className="faint">表に置いた条件の取引モデル名は、規則（作品名｜取引モデル）どおりです。個別に直すときは表の名前を押してください。</span>
              : (
                <>
                  <span className="faint">規則の名前（作品名｜取引モデル）と書き方が違う条件です。そろえると表のセルに入ります（保存は下で）。
                    目的を書いた名前（二次利用の「商品化」など）は対象にしていません。</span>
                  {nameGroups.map(([usage, list]) => (
                    <div key={usage} className="mx-group">
                      <div className="row" style={{ gap: 8 }}>
                        <b>{USAGE_LABEL[usage] ?? usage}</b><span className="faint">{list.length} 本</span>
                        <button className="btn btn-sm" onClick={() => { for (const c of list) setCond(c.id, { name: c.suggestedName! }); }}>
                          規則の名前にそろえる（{list.length} 本）</button>
                      </div>
                      <ul>
                        {list.map((c) => <li key={c.id}><span className="mx-old">{condEdits.get(c.id)?.name ?? c.name}</span> → {c.suggestedName}</li>)}
                      </ul>
                    </div>
                  ))}
                </>
              )}
          </section>
        )}

        {/* 試算の結果 */}
        {preview && (
          <section className="stack" style={{ gap: 6 }}>
            <b>確かめた結果 {preview.items.every((i) => i.ok)
              ? <span className="tag ok">すべて当てられます</span>
              : <span className="tag warn">{preview.items.filter((i) => !i.ok).length} 件が断られます（直すか元に戻してから、もう一度確かめる）</span>}</b>
            <table className="mx-table">
              <thead><tr><th>対象</th><th>直すもの</th><th>結果</th></tr></thead>
              <tbody>
                {preview.items.map((i) => (
                  <tr key={`${i.target}-${i.key ?? i.id}`}>
                    <td>{i.label}</td><td>{i.what.join("・")}</td>
                    <td>{i.ok
                      ? (i.revisedTo
                          ? <>新しい版 <span className="code">{i.revisedTo.conditionNo}</span>（{i.revisedTo.status === "scheduled" ? `${i.revisedTo.effectiveFrom} から` : "今日から"}）</>
                          : i.target === "work" ? <>クレジット表記の履歴に {creditFrom || "今日"} の行を足す</>
                          : i.target === "add" ? <>新しく作る{i.message ? `（${i.message}）` : ""}</>
                          : i.target === "remove" ? <>無効にする（条件明細の画面から戻せる）{i.message ? `。${i.message}` : ""}</>
                          : <>その場で直す</>)
                      : <span style={{ color: "var(--out)" }}>{i.message}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <ShareImpactNote impact={preview.shareImpact} />
          </section>
        )}
      </div>

      {/* 下の帯 */}
      {works.length > 0 && (
        <div className="mx-bar">
          <b>変更 {total} か所</b>
          <span className="faint">（料率 {counts.rate}・単価／定額／MG・AG／期間／独占／集計のしかた {counts.other}・取り分と分配 {counts.shares}・版元／自動更新／地域・言語 {counts.meta}・取引モデル名 {counts.name}・クレジット {counts.credit}・追加 {adds.length}・削除 {removes.size}）</span>
          {touchesEconomics && (
            <label className="row" style={{ gap: 6 }}>条件の値の当て方
              <select value={mode} onChange={(e) => { setMode(e.target.value as "revise" | "correct"); setPreview(null); }} aria-label="当て方">
                <option value="revise">改訂する（適用日から新しい版。旧版と文書はそのまま）</option>
                <option value="correct">訂正する（その場で直す。最初から間違っていたとき）</option>
              </select>
              {mode === "revise" && <>適用日 <input type="date" value={effectiveFrom} onChange={(e) => { setEffectiveFrom(e.target.value); setPreview(null); }} />
                <span className="faint">{effectiveFrom ? "" : "空なら今日"}</span></>}
            </label>
          )}
          {counts.credit > 0 && (
            <label className="row" style={{ gap: 6 }}>クレジットの適用開始日
              <input type="date" value={creditFrom} onChange={(e) => { setCreditFrom(e.target.value); setPreview(null); }} /></label>
          )}
          <label className="row" style={{ gap: 6, flex: "1 1 280px" }}>理由
            <input value={reason} onChange={(e) => setReason(e.target.value)} style={{ flex: 1 }}
                   placeholder="例：2027年1月からの料率改定（覚書 2026-12-10）" aria-label="変更理由" /></label>
          <button className="btn" disabled={busy || !total} onClick={() => void run(true)}>確かめる</button>
          <button className="btn primary" disabled={busy || !total || !reason.trim() || !preview || !preview.items.every((i) => i.ok)}
                  title={!preview ? "先に「確かめる」で結果を見てください" : undefined}
                  onClick={() => void run(false)}>{busy ? "変更しています…" : "この内容で変更する"}</button>
        </div>
      )}
    </div>
  );
}

function TextEditor({ initial, onDone, width, placeholder }: {
  initial: string; onDone: (value: string | null) => void; width?: number; placeholder?: string;
}) {
  const [v, setV] = useState(initial);
  return (
    <span className="mx-edit">
      <input autoFocus value={v} style={{ width: width ?? 220 }} placeholder={placeholder} onChange={(e) => setV(e.target.value)}
             onKeyDown={(e) => { if (e.key === "Enter") onDone(v); if (e.key === "Escape") onDone(null); }} />
      <button className="btn btn-sm primary" onClick={() => onDone(v)}>入れる</button>
      <button className="btn btn-sm" onClick={() => onDone(null)}>やめる</button>
    </span>
  );
}

/** 料率。同じ取引モデルの表示中の行にもまとめて入れられる。 */
export function RateEditor({ cond, initial, conds, onDone }: {
  cond: MatrixCondition; initial: number | null; conds: MatrixCondition[];
  onDone: (ppm: number | null, ids: number[]) => void;
}) {
  const [v, setV] = useState(initial === null ? "" : String(Number((initial / 10_000).toFixed(4))));
  const [all, setAll] = useState(false);
  const same = conds.filter((c) => c.id !== cond.id && c.usageType === cond.usageType && c.direction === cond.direction
    && c.pricingModel === "revenue_rate");
  const ppm = toPpm(v);
  const done = () => onDone(ppm, [cond.id, ...(all ? same.map((c) => c.id) : [])]);
  return (
    <span className="mx-edit mx-pop">
      <span><input autoFocus value={v} style={{ width: 80 }} onChange={(e) => setV(e.target.value)} aria-label="料率（%）"
                   onKeyDown={(e) => { if (e.key === "Enter" && ppm !== null) done(); if (e.key === "Escape") onDone(null, []); }} /> %
        <span className="faint">（いま {pct(cond.ratePpm)}）</span></span>
      {same.length > 0 && (
        <label className="row" style={{ gap: 4 }}><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
          表示中の「{USAGE_LABEL[cond.usageType ?? ""] ?? "同じ取引モデル"}」{same.length} 本にも入れる</label>
      )}
      {ppm === null && v.trim() && <span style={{ color: "var(--out)" }}>0〜100 の数で</span>}
      <span><button className="btn btn-sm primary" disabled={ppm === null} onClick={done}>入れる</button>
        <button className="btn btn-sm" onClick={() => onDone(null, [])}>やめる</button></span>
    </span>
  );
}

/** 共著者と取り分。共著者（取引先）を足す・外す、％と表記を入れる。同じ作品のほかの料率の条件にも入れられる。 */
export function SharesEditor({ cond, initial, conds, ratePpm, distribution, onDone }: {
  cond: MatrixCondition; initial: ShareEdit[]; conds: MatrixCondition[];
  /** 条件の料率（表で直していれば直した値）。実質料率で入れるときの割る数。 */
  ratePpm: number | null;
  /** 分配方法（表で直していれば直した値）。 */
  distribution: Distribution;
  onDone: (list: ShareEdit[] | null, ids: number[], distribution: Distribution) => void;
}) {
  const [dist, setDist] = useState<Distribution>(distribution);
  const rate = ratePpm && ratePpm > 0 ? ratePpm : null;
  const num = (ppm: number) => String(Number((ppm / 10_000).toFixed(4)));
  // 取り分がまだ無い条件は、相手先 100% から始める（共著者を足して分ける）。
  const start: ShareEdit[] = initial.length || !cond.counterpartyId ? initial
    : [{ partyId: cond.counterpartyId, partyName: cond.counterpartyName ?? `#${cond.counterpartyId}`, sharePpm: 1_000_000, note: null }];
  // 1 行ずつ、取り分（100 分率）と実質料率のどちらで入れたかを持つ。打った方が正で、もう片方は計算して見せる。
  type Line = ShareEdit & { share: string; eff: string; by: "share" | "eff" };
  const [rows, setRows] = useState<Line[]>(start.map((s) => ({
    ...s, share: num(s.sharePpm), eff: rate ? num(Math.round((rate * s.sharePpm) / 1_000_000)) : "", by: "share"
  })));
  const [adding, setAdding] = useState("");
  const [toWork, setToWork] = useState(true);
  const siblings = conds.filter((c) => c.id !== cond.id && c.workId === cond.workId && c.direction === "in" && c.pricingModel === "revenue_rate");

  // 取り分（百万分率）。実質料率で入れた行は 料率で割る。端数のずれだけなら合計を 100% にそろえる。
  const raw = rows.map((r) => {
    if (r.by === "eff" && rate) { const e = toPpm(r.eff); return e === null ? 0 : (e / rate) * 1_000_000; }
    return toPpm(r.share) ?? 0;
  });
  const ppm = rows.some((r) => r.by === "eff") && rate
    ? roundToMillion(raw)
    : raw.map((v) => Math.round(v));
  const typed: ShareEdit[] = rows.map((r, i) => ({ partyId: r.partyId, partyName: r.partyName, sharePpm: ppm[i]!, note: r.note?.trim() || null,
    // 許諾者経由は当社から直接分配のときだけ（許諾者から分配なら全員が許諾者経由）。許諾者その人には付けない。
    ...(dist === "direct" && r.viaCounterparty && r.partyId !== cond.counterpartyId ? { viaCounterparty: true } : {}) }));
  // 相手先 1 人の 100% だけなら、取り分なし（相手先に全額）と同じ。取り分の行は作らない。
  const list: ShareEdit[] = typed.length === 1 && typed[0]!.partyId === cond.counterpartyId && typed[0]!.sharePpm === 1_000_000 && !typed[0]!.note
    ? [] : typed;
  const sum = typed.reduce((n, s) => n + s.sharePpm, 0);
  const effSum = rate ? typed.reduce((n, s) => n + (rate * s.sharePpm) / 1_000_000, 0) : 0;
  // 許諾者から分配で相手先（代表）が取り分に入っていなければ、代表は全額を分配する（条件書に代表の取り分を書かない）。
  const distOk = typed.some((s) => s.partyId === cond.counterpartyId);
  const ok = !typed.length || (sum === 1_000_000 && typed.every((s) => s.sharePpm > 0) && new Set(typed.map((s) => s.partyId)).size === typed.length);

  const setShare = (i: number, v: string) => setRows((x) => x.map((y, j) => {
    if (j !== i) return y;
    const p = toPpm(v);
    return { ...y, share: v, by: "share", eff: rate && p !== null ? num(Math.round((rate * p) / 1_000_000)) : y.eff };
  }));
  const setEff = (i: number, v: string) => setRows((x) => x.map((y, j) => {
    if (j !== i) return y;
    const e = toPpm(v);
    return { ...y, eff: v, by: "eff", share: rate && e !== null ? num(sharePpmFromEffective([e], rate)[0]!) : y.share };
  }));

  return (
    <div className="mx-edit mx-pop mx-shares">
      <div className="faint">条件の料率 {rate ? <b>{pct(rate)}</b> : "—"}。取り分（100 分率）か実質料率（料率 × 取り分）のどちらかを入れる</div>
      <table>
        <thead><tr><th>共著者</th><th>取り分（100 分率）</th><th>実質料率</th><th>表記</th>
          {dist === "direct" && <th title="当社から払わず、許諾者が受け取って分配する">許諾者経由</th>}<th></th></tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.partyId}>
              <td>{r.partyName}</td>
              <td><input value={r.by === "share" ? r.share : num(ppm[i]!)} style={{ width: 76 }} aria-label={`${r.partyName} の取り分（%）`}
                         className={r.by === "eff" ? "mx-derived" : undefined} onChange={(e) => setShare(i, e.target.value)} /> %</td>
              <td>{rate
                ? <><input value={r.eff} style={{ width: 64 }} aria-label={`${r.partyName} の実質料率（%）`}
                           className={r.by === "share" ? "mx-derived" : undefined} onChange={(e) => setEff(i, e.target.value)} /> %</>
                : <span className="faint">料率なし</span>}</td>
              <td><input value={r.note ?? ""} style={{ width: 120 }} placeholder="例：原案" aria-label={`${r.partyName} の表記`}
                         onChange={(e) => setRows((x) => x.map((y, j) => (j === i ? { ...y, note: e.target.value } : y)))} /></td>
              {dist === "direct" && <td style={{ textAlign: "center" }}>{r.partyId === cond.counterpartyId
                ? <span className="faint">—</span>
                : <input type="checkbox" checked={Boolean(r.viaCounterparty)} aria-label={`${r.partyName} を許諾者経由で払う`}
                         onChange={(e) => setRows((x) => x.map((y, j) => (j === i ? { ...y, viaCounterparty: e.target.checked } : y)))} />}</td>}
              <td><button className="linky" onClick={() => setRows((x) => x.filter((_, j) => j !== i))} title="外す">×</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row" style={{ gap: 6 }}>
        <span style={{ minWidth: 240 }}>
          <SearchSelect value={adding} search={searchParties} placeholder="＋ 共著者を足す（取引先を探す）"
            onChange={(v, opt) => {
              const id = Number(v);
              if (id && !rows.some((r) => r.partyId === id)) {
                setRows((x) => [...x, { partyId: id, partyName: opt?.label ?? `#${id}`, sharePpm: 0, note: null, share: "", eff: "", by: "share" }]);
              }
              setAdding("");
            }} />
        </span>
        <span className={ok ? "faint" : ""} style={ok ? undefined : { color: "var(--out)" }}>
          取り分の合計 {pct(sum)}{rate ? `・実質料率の合計 ${pct(Math.round(effSum))}` : ""}
          {typed.length ? (ok ? " ✓" : rate ? `（取り分は 100%、実質料率は ${pct(rate)} にする）` : "（100% にする）") : "（空にすると相手先に全額）"}</span>
      </div>
      {typed.length > 0 && list.length > 0 && (
        <div className="stack" style={{ gap: 2 }}>
          <b>分配方法</b>
          <label className="row" style={{ gap: 4 }}><input type="radio" name={`dist-${cond.id}`} checked={dist === "direct"} onChange={() => setDist("direct")} />
            当社から直接分配<span className="faint">（共著者等それぞれに当社が支払う。条件書の備考は「分配：被許諾者から直接分配」）</span></label>
          <label className="row" style={{ gap: 4 }}><input type="radio" name={`dist-${cond.id}`} checked={dist === "representative"} onChange={() => setDist("representative")} />
            許諾者から分配<span className="faint">（許諾者が全額を受け取り、共著者等に分配する。備考は「分配：許諾者から分配」）</span></label>
          {dist === "direct" && typed.some((s) => s.viaCounterparty) && (
            <span className="faint">許諾者経由（{typed.filter((s) => s.viaCounterparty).map((s) => s.partyName).join("・")}）の分は、当社から払わず
              {cond.counterpartyName ?? "許諾者"}の計算書・支払に乗せます（{cond.counterpartyName ?? "許諾者"}が分配）。
              条件書の備考は「分配：{typed.filter((s) => s.viaCounterparty).map((s) => s.partyName).join("・")}分は許諾者から、ほかは被許諾者から直接分配」</span>
          )}
          {dist === "representative" && !distOk && (
            <span className="faint">相手先（{cond.counterpartyName ?? "許諾者"}）を入れていないので、許諾者は全額を受け取り、全額を共著者等に分配します。
              条件書には許諾者の取り分を書きません（「0%」とは出ません）</span>
          )}
        </div>
      )}
      {siblings.length > 0 && (
        <label className="row" style={{ gap: 4 }}><input type="checkbox" checked={toWork} onChange={(e) => setToWork(e.target.checked)} />
          この作品のほかの料率の条件（{siblings.length} 本）にも同じ取り分
          <span className="faint">（入るのは取り分の比率。料率が違う条件では実質料率も変わる）</span></label>
      )}
      <div className="row" style={{ gap: 6 }}>
        <button className="btn btn-sm primary" disabled={!ok}
                onClick={() => onDone(list, [cond.id, ...(toWork ? siblings.map((s) => s.id) : [])], dist)}>入れる</button>
        <button className="btn btn-sm" onClick={() => onDone(null, [], dist)}>やめる</button>
      </div>
    </div>
  );
}

/** 足す条件の行（表の中の入力行）。 */
function AddRow({ draft: d, work, onChange, onCancel }: {
  draft: AddDraft; work: MatrixWork; onChange: (patch: Partial<AddDraft>) => void; onCancel: () => void;
}) {
  const pub = d.kind.startsWith("pub_") || d.kind.startsWith("out_pub_");
  const publishers = usePublishers();
  // 対象の許諾先の候補：この作品の刊行物の版元と、許諾先との条件（OUT）の相手先。出版（紙・電子）は版元の候補も。
  const known = new Map<number, string>();
  for (const e of work.editions ?? []) if (e.publisherPartyId && e.publisherName) known.set(e.publisherPartyId, e.publisherName);
  for (const c of work.conditions) if (c.direction === "out" && c.counterpartyId && c.counterpartyName) known.set(c.counterpartyId, c.counterpartyName);
  if (d.direction === "in" && (d.kind === "pub_print" || d.kind === "pub_digital")) for (const p of publishers) if (!known.has(p.id)) known.set(p.id, p.name);
  const knownList = [...known.entries()];
  return (
    <tr className="mx-new">
      <td><span className="tag ok">追加</span><div><button className="linky" onClick={onCancel}>やめる</button></div></td>
      <td className="faint">名前は規則で付く（作品名｜取引モデル）</td>
      <td>
        <select value={d.direction} aria-label="向き" onChange={(e) => {
          const direction = e.target.value as "in" | "out";
          onChange({ direction, kind: ADD_KINDS[direction][0]!.value });
        }}>
          <option value="in">IN（作者などから取得）</option><option value="out">OUT（許諾先・販売先）</option>
        </select>
        <select value={d.kind} aria-label="取引モデル" onChange={(e) => onChange({ kind: e.target.value as AddKind })}>
          {ADD_KINDS[d.direction].map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
        </select>
        <div style={{ minWidth: 200 }}>
          <SearchSelect value={d.counterpartyId ? String(d.counterpartyId) : ""} valueLabel={d.counterpartyName} search={searchParties}
                        placeholder={d.direction === "in" ? "作者・権利者を探す" : "許諾先・版元を探す"}
                        onChange={(v, o) => onChange({ counterpartyId: v ? Number(v) : null, counterpartyName: o?.label ?? null })} />
        </div>
        {d.direction === "in" && (
          <div className="mx-target" title="再許諾先・版元が決まっているとき。条件名に添い、その相手の分だけに効く。空は一律">
            <span className="faint">対象の許諾先</span>
            <select value={d.targetPartyId && known.has(d.targetPartyId) ? String(d.targetPartyId) : d.targetPartyId ? "other" : ""}
                    aria-label="対象の許諾先"
                    onChange={(e) => {
                      const v = e.target.value;
                      if (!v) onChange({ targetPartyId: null, targetPartyName: null });
                      else if (v !== "other") onChange({ targetPartyId: Number(v), targetPartyName: known.get(Number(v)) ?? null });
                      else onChange({ targetPartyId: -1, targetPartyName: null });
                    }}>
              <option value="">（一律：決めない）</option>
              {knownList.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              <option value="other">ほかの取引先を探す…</option>
            </select>
            {d.targetPartyId !== null && !known.has(d.targetPartyId) && (
              <SearchSelect value={d.targetPartyId > 0 ? String(d.targetPartyId) : ""} valueLabel={d.targetPartyName} search={searchParties}
                            placeholder="再許諾先・版元を探す"
                            onChange={(v, o) => onChange({ targetPartyId: v ? Number(v) : -1, targetPartyName: o?.label ?? null })} />
            )}
          </div>
        )}
      </td>
      <td className="num">
        <select value={d.amountKind} aria-label="金額の種類" onChange={(e) => onChange({ amountKind: e.target.value as AddDraft["amountKind"] })}>
          <option value="rate">料率</option><option value="flat">定額</option><option value="unit">卸単価</option>
        </select>
        <input value={d.amount} style={{ width: 72 }} aria-label="金額" placeholder={d.amountKind === "rate" ? "10" : "100000"}
               onChange={(e) => onChange({ amount: e.target.value })} />{d.amountKind === "rate" ? "%" : "円"}
      </td>
      <td>{pub ? (
        <select value={d.basis} aria-label="算定の基礎" onChange={(e) => onChange({ basis: e.target.value as AddDraft["basis"] })}>
          <option value="">（既定）</option><option value="list">定価・本体価格</option><option value="supply">卸価格</option><option value="receipts">受領額</option>
        </select>) : <span className="faint">—</span>}</td>
      <td className="faint">—</td>
      <td>
        <input type="date" value={d.termStart} aria-label="開始日" onChange={(e) => onChange({ termStart: e.target.value })} />
        〜<input type="date" value={d.termEnd} aria-label="終了日" onChange={(e) => onChange({ termEnd: e.target.value })} />
        <label className="row" style={{ gap: 4 }}><input type="checkbox" checked={d.autoRenew} onChange={(e) => onChange({ autoRenew: e.target.checked })} />自動更新</label>
      </td>
      <td>
        <select value={d.exclusivity} aria-label="独占性" onChange={(e) => onChange({ exclusivity: e.target.value as AddDraft["exclusivity"] })}>
          <option value="">—</option><option value="exclusive">独占</option><option value="non_exclusive">非独占</option>
        </select>
      </td>
      <td className="faint">足したあとで直せる</td>
      <td />
    </tr>
  );
}

/**
 * 利用区分の呼び名。作者との条件（IN）の出版（紙・電子）は刊行物から「自社出版／出版の許諾」に呼び分け、
 * 版元との出版の再許諾（OUT）は「出版の許諾（紙／電子）」と呼ぶ（works/pub-flow.ts）。
 */
function usageText(c: MatrixCondition, editions: FlowEdition[]): string {
  if (c.direction === "in") return inPubLabel(c.usageType, editions) ?? USAGE_LABEL[c.usageType ?? ""] ?? "—";
  if (c.pubMedia) return `出版の許諾（${PUB_MEDIA_LABEL[c.pubMedia]}）`;
  return USAGE_LABEL[c.usageType ?? ""] ?? "—";
}

const RELATION_TEXT: Record<string, string> = { own: "自社", group: "グループ会社（料率なし）", sublicense: "許諾", oem: "他社販売" };

/**
 * 作品の出版の流れ（媒体ごとに 刊行物 → 許諾先との条件（OUT） → 作者との条件（IN））。
 * 作者との条件だけを並べると「当社が出版している」ように見えるので、どこから入ってどこへ払うかを並べて見せる。
 */
function PubFlow({ work, onOpenCondition }: { work: MatrixWork; onOpenCondition?: (id: number) => void }) {
  const [open, setOpen] = useState(true);
  const lanes = buildFlow(work.editions ?? [], work.conditions);
  if (!lanes.length) return null;
  const byId = new Map(work.conditions.map((c) => [c.id, c]));
  const cond = (id: number) => {
    const c = byId.get(id);
    if (!c) return null;
    return (
      <div key={id} className="mx-flow-cond">
        <span className={`tag ${c.direction === "in" ? "in" : "out"}`}>{c.direction === "in" ? "IN" : "OUT"}</span>
        {onOpenCondition ? <button className="linky code" onClick={() => onOpenCondition(c.id)}>{c.conditionNo ?? `#${c.id}`}</button> : <span className="code">{c.conditionNo}</span>}
        {" "}{c.counterpartyName ?? "—"}｜{usageText(c, work.editions ?? [])}
        <span className="faint">　{c.ratePpm !== null ? pct(c.ratePpm) : "—"}{c.priceBasis === "receipts" ? "（受領額）" : ""}</span>
        {c.direction === "in" && (() => {
          const from = inSources(c.usageType, work.editions ?? [], work.conditions, c.targetPartyName);
          return from.length ? <div className="faint mx-from">← {from.join("・")} から入る分</div> : null;
        })()}
      </div>
    );
  };
  return (
    <tr className="mx-flow">
      <td colSpan={10}>
        <button className="linky" onClick={() => setOpen(!open)}>{open ? "▾" : "▸"} 出版の流れ（刊行物 → 許諾先との条件 → 作者との条件）</button>
        {open && (
          <table className="mx-flow-table">
            <thead><tr><th style={{ width: 52 }}>媒体</th><th>刊行物（ISBN／CID）・版元</th><th>許諾先との条件（OUT・当社に入る）</th><th>作者との条件（IN・作者に払う）</th></tr></thead>
            <tbody>
              {lanes.map((lane) => (
                <tr key={lane.media}>
                  <td className="mx-flow-media">{PUB_MEDIA_LABEL[lane.media]}</td>
                  <td>
                    {lane.editions.map(({ edition: e }) => (
                      <div key={e.id} className="mx-flow-ed">
                        <span className="code">{e.media === "digital"
                          ? (e.cids.length ? `CID ${e.cids.map((c) => `${c.cid}${c.store ? `（${c.store}）` : ""}`).join("・")}` : e.isbn ? `ISBN ${e.isbn}` : "CID なし")
                          : e.isbn ? `ISBN ${e.isbn}` : "ISBN なし"}</span>
                        <div>{e.publisherName ?? "当社"}{e.publishedOn ? ` ${e.publishedOn}` : ""} <span className="tag">{RELATION_TEXT[e.relation] ?? e.relation}</span></div>
                        {e.notes && <div className="faint">{e.notes}</div>}
                      </div>
                    ))}
                    {!lane.editions.length && <span className="faint">刊行物なし</span>}
                  </td>
                  <td>
                    {lane.editions.map(({ edition: e, outId, missingOut }) => (
                      <div key={e.id} className="mx-flow-ed">
                        {outId ? cond(outId)
                          : missingOut ? <span className="bad">条件なし（{e.publisherName ?? "版元"}との許諾の条件を入れてください）</span>
                          : <span className="faint">{e.relation === "own" ? "—（当社が出す）" : "—（料率の取り決めなし）"}</span>}
                      </div>
                    ))}
                    {lane.looseOuts.map((id) => cond(id))}
                    {!lane.editions.length && !lane.looseOuts.length && <span className="faint">—</span>}
                  </td>
                  <td>{lane.ins.length ? lane.ins.map((id) => cond(id)) : <span className="bad">作者との条件なし</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </td>
    </tr>
  );
}

/**
 * 条件の値（卸単価・定額・MG・AG・期間・独占性）の入力欄。表示中の同じ取引モデル（同じ向き）の行にもまとめて入れられる。
 * money は画面の数（円はそのまま、ドルなどは小数 2 桁）で受け、最小通貨単位にして返す。
 */
/** 入れる範囲（この条件だけ／表示中の同じ取引モデル／表示中の同じ向きの条件すべて）。 */
type Spread = "one" | "same" | "all";
function spreadIds(cond: MatrixCondition, conds: MatrixCondition[], spread: Spread, ok: (c: MatrixCondition) => boolean = () => true): number[] {
  const others = conds.filter((c) => c.id !== cond.id && c.direction === cond.direction && ok(c)
    && (spread === "all" || (spread === "same" && c.usageType === cond.usageType)));
  return [cond.id, ...(spread === "one" ? [] : others.map((c) => c.id))];
}
function SpreadSelect({ cond, conds, spread, setSpread, ok }: {
  cond: MatrixCondition; conds: MatrixCondition[]; spread: Spread; setSpread: (s: Spread) => void; ok?: (c: MatrixCondition) => boolean;
}) {
  const same = spreadIds(cond, conds, "same", ok).length - 1;
  const all = spreadIds(cond, conds, "all", ok).length - 1;
  if (!same && !all) return null;
  const dirLabel = cond.direction === "in" ? "IN" : "OUT";
  return (
    <label className="row" style={{ gap: 6 }}><span style={{ minWidth: 120 }}>入れる範囲</span>
      <select value={spread} onChange={(e) => setSpread(e.target.value as Spread)} aria-label="入れる範囲">
        <option value="one">この条件だけ</option>
        {same > 0 && <option value="same">表示中の同じ取引モデル（{dirLabel}・{USAGE_LABEL[cond.usageType ?? ""] ?? "—"}）{same} 本にも</option>}
        {all > same && <option value="all">表示中の {dirLabel} の条件すべて {all} 本にも</option>}
      </select></label>
  );
}

/**
 * 版元・再許諾先（対象の許諾先）を選ぶ。候補はその作品の刊行物の版元と、許諾先との条件の相手先。ほかの取引先も探せる。
 * 金額に関わらないので、改訂・訂正を問わずその場で直る（規則どおりの条件名なら「（版元）」も付け替わる）。
 */
function TargetEditor({ cond, work, conds, label, initialId, initialName, onDone }: {
  cond: MatrixCondition; work: MatrixWork; conds: MatrixCondition[]; label: string;
  initialId: number | null; initialName: string | null;
  onDone: (value: { id: number | null; name: string | null } | null, ids: number[]) => void;
}) {
  const publishers = usePublishers();
  const known = new Map<number, string>();
  for (const e of work.editions ?? []) if (e.publisherPartyId && e.publisherName) known.set(e.publisherPartyId, e.publisherName);
  for (const c of work.conditions) if (c.direction === "out" && c.counterpartyId && c.counterpartyName) known.set(c.counterpartyId, c.counterpartyName);
  // 出版（紙・電子）は版元の候補（出版の条件で版元に選ばれている取引先・刊行物の版元）も並べる。
  if (isPubIn(cond)) for (const p of publishers) if (!known.has(p.id)) known.set(p.id, p.name);
  if (cond.counterpartyId) known.delete(cond.counterpartyId);
  const [pick, setPick] = useState<{ id: number | null; name: string | null }>({ id: initialId, name: initialName });
  const [other, setOther] = useState(initialId !== null && !known.has(initialId));
  const [spread, setSpread] = useState<Spread>("one");
  // 同じ相手を入れられるのは、対象の許諾先を持てる IN の条件だけ。
  const ok = (c: MatrixCondition) => c.direction === "in" && takesTargetParty(c.usageType);
  const bad = other && pick.id === null ? "取引先を選んでください" : "";
  const done = () => onDone(pick, spreadIds(cond, conds, spread, ok));
  return (
    <span className="mx-edit mx-pop">
      <b>{label}</b>
      <label className="row" style={{ gap: 6 }}><span style={{ minWidth: 120 }}>{label}</span>
        <select value={other ? "other" : pick.id === null ? "" : String(pick.id)} aria-label={label}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === "other") { setOther(true); setPick({ id: null, name: null }); }
                  else { setOther(false); setPick(v ? { id: Number(v), name: known.get(Number(v)) ?? null } : { id: null, name: null }); }
                }}>
          <option value="">一律（相手を決めない）</option>
          {[...known.entries()].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          <option value="other">ほかの取引先を探す…</option>
        </select></label>
      {other && (
        <SearchSelect value={pick.id ? String(pick.id) : ""} valueLabel={pick.name} search={searchParties} placeholder="取引先を探す"
                      onChange={(v, o) => setPick({ id: v ? Number(v) : null, name: o?.label ?? null })} />
      )}
      <SpreadSelect cond={cond} conds={conds} spread={spread} setSpread={setSpread} ok={ok} />
      <span className="faint" style={{ maxWidth: 360 }}>その相手から入る分だけに効く条件になります。計算書・条件書に「（◯◯ 版）」と出ます。版を立てずにその場で直ります</span>
      {bad && <span style={{ color: "var(--out)" }}>{bad}</span>}
      <span><button className="btn btn-sm primary" disabled={Boolean(bad)} onClick={done}>入れる</button>
        <button className="btn btn-sm" onClick={() => onDone(null, [])}>やめる</button></span>
    </span>
  );
}

/**
 * 版元からさらに再許諾している（241）。チェックして再許諾先を手入力する。条件書の作品の行の備考に「版元から再許諾：◯◯」と出る。
 * 金額に関わらないので、改訂・訂正を問わずその場で直る。出版（紙・電子）の作者の条件だけ。
 */
function ViaEditor({ cond, conds, initialOn, initialTo, onDone }: {
  cond: MatrixCondition; conds: MatrixCondition[]; initialOn: boolean; initialTo: string | null;
  onDone: (values: { publisherSublicense: boolean; publisherSublicensee: string | null } | null, ids: number[]) => void;
}) {
  const [on, setOn] = useState(initialOn);
  const [to, setTo] = useState(initialTo ?? "");
  const [spread, setSpread] = useState<Spread>("one");
  const ok = (c: MatrixCondition) => isPubIn(c);
  return (
    <span className="mx-edit mx-pop">
      <b>版元からの再許諾</b>
      <label className="row" style={{ gap: 6 }}>
        <input type="checkbox" checked={on} aria-label="版元からさらに再許諾している" onChange={(e) => setOn(e.target.checked)} />
        版元からさらに再許諾している</label>
      {on && (
        <label className="row" style={{ gap: 6 }}><span style={{ minWidth: 120 }}>再許諾先</span>
          <input type="text" value={to} style={{ width: 240 }} placeholder="○○出版、△△電子書店" aria-label="版元からの再許諾先"
                 onChange={(e) => setTo(e.target.value)} /></label>
      )}
      <SpreadSelect cond={cond} conds={conds} spread={spread} setSpread={setSpread} ok={ok} />
      <span className="faint" style={{ maxWidth: 360 }}>お金は版元から受け取ります。条件書の作品の行の備考に「版元から再許諾：◯◯」と出ます。翻訳版・グッズ等は別の条件明細（再許諾）で持ちます。版を立てずにその場で直ります</span>
      <span><button className="btn btn-sm primary"
                    onClick={() => onDone({ publisherSublicense: on, publisherSublicensee: on ? (to.trim() || null) : null }, spreadIds(cond, conds, spread, ok))}>入れる</button>
        <button className="btn btn-sm" onClick={() => onDone(null, [])}>やめる</button></span>
    </span>
  );
}

/**
 * 許諾地域・許諾言語（条件明細の画面の「地域（許諾範囲）」「言語（許諾範囲）」と同じ選び方）。
 * 版を立てずにその場で差し替える（媒体・チャネルの許諾範囲は残す）。選ばなければ指定なし（制限なし）。
 */
function ScopeEditor({ cond, conds, initialRegions, initialLanguages, onDone }: {
  cond: MatrixCondition; conds: MatrixCondition[]; initialRegions: string[]; initialLanguages: string[];
  onDone: (values: { regions: string[]; languages: string[] } | null, ids: number[]) => void;
}) {
  const [regions, setRegions] = useState(initialRegions.join("、"));
  const [languages, setLanguages] = useState(initialLanguages.join("、"));
  const [spread, setSpread] = useState<Spread>("one");
  return (
    <span className="mx-edit mx-pop" style={{ minWidth: 360 }}>
      <b>許諾地域・許諾言語</b>
      <span className="stack" style={{ gap: 2 }}><span className="faint">地域（許諾範囲）</span>
        <RightsScopePicker kind="region" emptyNote="指定なし" value={regions} onChange={setRegions} /></span>
      <span className="stack" style={{ gap: 2 }}><span className="faint">言語（許諾範囲）</span>
        <RightsScopePicker kind="language" emptyNote="指定なし" value={languages} onChange={setLanguages} /></span>
      <SpreadSelect cond={cond} conds={conds} spread={spread} setSpread={setSpread} />
      <span className="faint" style={{ maxWidth: 420 }}>
        選ばなければ指定なし（制限なし）。紙・電子などの媒体の範囲は変えません。出版の条件書の地域・言語はここから写ります
        （決定済みの文書はそのまま）。版を立てずにその場で直ります
      </span>
      <span><button className="btn btn-sm primary"
                    onClick={() => onDone({ regions: parseRegions(regions).map((x) => x.name), languages: parseLanguages(languages).map((x) => x.name) },
                                          spreadIds(cond, conds, spread))}>入れる</button>
        <button className="btn btn-sm" onClick={() => onDone(null, [])}>やめる</button></span>
    </span>
  );
}

/**
 * 電子書籍の集計のしかた（年 1 回・年 2 回・年 4 回）と支払月・支払日（条件明細の画面の「集計のしかた」と同じ）。
 * 支払条件の文と決済の型（期間で決まる・周期）をまとめて直す。計算書の回と出版条件書の 05 支払時期がこの文を読む。
 * 料率と同じく「改訂」（適用日から新しい版）か「訂正」（その場で）に従う。
 */
function CycleEditor({ cond, conds, initial, onDone }: {
  cond: MatrixCondition; conds: MatrixCondition[]; initial: string | null;
  onDone: (terms: string | null, ids: number[]) => void;
}) {
  const read = readDigitalCycle(initial);
  const [cyc, setCyc] = useState<DigitalCycleInput>(read ?? DIGITAL_CYCLE_DEFAULTS.year);
  const [spread, setSpread] = useState<Spread>("one");
  const ok = (c: MatrixCondition) => c.usageType === "pub_digital";
  const terms = digitalPaymentTerms(cyc);
  return (
    <span className="mx-edit mx-pop">
      <b>電子書籍の集計のしかた</b>
      <span className="row" style={{ gap: 6, flexWrap: "wrap" }}>
        <select value={cyc.cycle} aria-label="集計のしかた"
                onChange={(e) => setCyc({ ...DIGITAL_CYCLE_DEFAULTS[e.target.value as DigitalCycle] })}>
          {DIGITAL_CYCLES.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
        </select>
        <select value={cyc.startMonth} aria-label="最初の集計期間の開始月" onChange={(e) => setCyc({ ...cyc, startMonth: Number(e.target.value) })}>
          {Array.from({ length: 12 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1} 月始まり</option>)}
        </select>
        <select value={cyc.payMonth} aria-label="支払月" onChange={(e) => setCyc({ ...cyc, payMonth: Number(e.target.value) })}>
          {Array.from({ length: 12 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1} 月払い</option>)}
        </select>
        <select value={String(cyc.payDay ?? "end")} aria-label="支払日"
                onChange={(e) => setCyc({ ...cyc, payDay: (e.target.value === "end" ? "end" : Number(e.target.value)) as PayDay })}>
          {PAY_DAYS.map((d) => <option key={String(d)} value={String(d)}>{payDayLabel(d)}</option>)}
        </select>
      </span>
      <span className="faint" style={{ maxWidth: 420 }}>{payScheduleText(cyc)}</span>
      <span style={{ maxWidth: 420 }}>支払条件：{terms}</span>
      <SpreadSelect cond={cond} conds={conds} spread={spread} setSpread={setSpread} ok={ok} />
      <span className="faint" style={{ maxWidth: 420 }}>
        {read ? `いまは「${cycleLabel(read.cycle)}」。` : "いまの支払条件は集計のしかたとして読めません。"}
        支払条件の文と決済の型（期間で決まる・周期）が入れ替わります。計算書の回と出版条件書の 05 支払時期がこの文に連動します。
        料率と同じく「改訂」なら適用日から新しい版、「訂正」ならその場で直ります
      </span>
      <span><button className="btn btn-sm primary" onClick={() => onDone(terms, spreadIds(cond, conds, spread, ok))}>入れる</button>
        <button className="btn btn-sm" onClick={() => onDone(null, [])}>やめる</button></span>
    </span>
  );
}

/**
 * 自動更新と更新の単位。終了日が来るたびに、単位の分だけ更新したことにする（終了日は当初の満了日のまま）。
 * 金額に関わらないので、支払があってもその場で直る。終了日の無い条件には入れない。
 */
function RenewEditor({ cond, conds, hasEnd, initialOn, initialMonths, endOf, onDone }: {
  cond: MatrixCondition; conds: MatrixCondition[]; hasEnd: boolean; initialOn: boolean; initialMonths: number | null;
  /** その条件に終了日があるか（表で直した値を含む）。 */
  endOf: (id: number) => boolean;
  onDone: (values: { autoRenew: boolean; renewMonths: number | null } | null, ids: number[]) => void;
}) {
  const [on, setOn] = useState(initialOn);
  const [months, setMonths] = useState(initialMonths === null ? "" : String(initialMonths));
  const [spread, setSpread] = useState<Spread>("one");
  const m = months.trim() === "" ? null : Number(months);
  const ids = spreadIds(cond, conds, spread);
  const noEnd = on ? ids.filter((id) => !endOf(id)) : [];
  const bad = m !== null && !(Number.isInteger(m) && m >= 1 && m <= 120) ? "更新の単位は 1〜120（か月）で"
    : on && !hasEnd ? "終了日の無い条件は自動更新にできません。先に期間の終了日を入れてください" : "";
  const targets = ids.filter((id) => !noEnd.includes(id));
  return (
    <span className="mx-edit mx-pop">
      <b>自動更新</b>
      <label className="row" style={{ gap: 6 }}><span style={{ minWidth: 120 }}>自動更新</span>
        <select value={on ? "1" : ""} onChange={(e) => setOn(e.target.value === "1")} aria-label="自動更新">
          <option value="">しない</option><option value="1">する</option>
        </select></label>
      {on && (
        <label className="row" style={{ gap: 6 }}><span style={{ minWidth: 120 }}>更新の単位（か月）</span>
          <input type="text" inputMode="numeric" value={months} style={{ width: 80 }} placeholder="12" aria-label="更新の単位（か月）"
                 onChange={(e) => setMonths(e.target.value)} />
          <span className="faint">{m !== null && !bad ? `＝${renewUnitText(m)}ごと` : "空なら 1 年ごと"}</span></label>
      )}
      <SpreadSelect cond={cond} conds={conds} spread={spread} setSpread={setSpread} />
      {noEnd.length > 0 && !bad && <span className="faint">終了日の無い条件 {noEnd.length} 本には入れません（先に期間の終了日を入れてください）</span>}
      <span className="faint" style={{ maxWidth: 360 }}>終了日（当初の満了日）は変えません。条件書には「更新 n 回」と出ます。版を立てずにその場で直ります</span>
      {bad && <span style={{ color: "var(--out)" }}>{bad}</span>}
      <span><button className="btn btn-sm primary" disabled={Boolean(bad)} onClick={() => onDone({ autoRenew: on, renewMonths: on ? m : initialMonths }, targets)}>入れる</button>
        <button className="btn btn-sm" onClick={() => onDone(null, [])}>やめる</button></span>
    </span>
  );
}

function FieldsEditor({ cond, conds, title, fields, edit, onDone }: {
  cond: MatrixCondition; conds: MatrixCondition[]; title: string;
  fields: Array<{ key: EconKey; label: string; type: "money" | "date" | "excl"; nullable?: boolean; disabled?: string }>;
  edit: CondEdit;
  onDone: (values: Partial<CondEdit> | null, ids: number[]) => void;
}) {
  const now = (k: EconKey) => (edit[k] !== undefined ? edit[k] : (cond as unknown as Record<string, unknown>)[k]);
  const [vals, setVals] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((f) => {
    const v = now(f.key);
    return [f.key, f.type === "money" ? fromMinor(v as number | null, cond.currency) : String(v ?? "")];
  })));
  const [all, setAll] = useState(false);
  const same = conds.filter((c) => c.id !== cond.id && c.usageType === cond.usageType && c.direction === cond.direction
    && c.pricingModel === cond.pricingModel);
  const out: Partial<CondEdit> = {};
  let bad = "";
  for (const f of fields) {
    if (f.disabled) continue;
    const t = (vals[f.key] ?? "").trim();
    if (f.type === "money") {
      const v = toMinor(t, cond.currency);
      if (v === null) { if (f.nullable) (out as Record<string, unknown>)[f.key] = null; else bad = `${f.label}を入れてください`; }
      else if (Number.isNaN(v)) bad = `${f.label}は 0 以上の数で`;
      else (out as Record<string, unknown>)[f.key] = v;
    } else if (f.type === "date") {
      (out as Record<string, unknown>)[f.key] = t || null;
    } else {
      (out as Record<string, unknown>)[f.key] = t === "exclusive" || t === "non_exclusive" ? t : null;
    }
  }
  if (!bad && out.termStart && out.termEnd && out.termEnd < out.termStart) bad = "終了が開始より前です";
  const done = () => onDone(out, [cond.id, ...(all ? same.map((c) => c.id) : [])]);
  return (
    <span className="mx-edit mx-pop">
      <b>{title}</b>
      {fields.map((f) => (
        <label key={f.key} className="row" style={{ gap: 6 }}>
          <span style={{ minWidth: 120 }}>{f.label}</span>
          {f.disabled
            ? <span className="faint" style={{ maxWidth: 280 }}>{String(now(f.key) ?? "—")}　{f.disabled}</span>
            : f.type === "excl"
              ? <select value={vals[f.key] ?? ""} onChange={(e) => setVals((v) => ({ ...v, [f.key]: e.target.value }))} aria-label={f.label}>
                  <option value="">（未設定）</option><option value="exclusive">独占</option><option value="non_exclusive">非独占</option>
                </select>
              : <input type={f.type === "date" ? "date" : "text"} value={vals[f.key] ?? ""} style={{ width: f.type === "date" ? 150 : 130 }}
                       aria-label={f.label} placeholder={f.nullable ? "空＝なし" : undefined}
                       onChange={(e) => setVals((v) => ({ ...v, [f.key]: e.target.value }))}
                       onKeyDown={(e) => { if (e.key === "Enter" && !bad) done(); if (e.key === "Escape") onDone(null, []); }} />}
        </label>
      ))}
      {same.length > 0 && (
        <label className="row" style={{ gap: 4 }}><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
          表示中の同じ取引モデル（{cond.direction === "in" ? "IN" : "OUT"}・{USAGE_LABEL[cond.usageType ?? ""] ?? "—"}）{same.length} 本にも入れる</label>
      )}
      {bad && <span style={{ color: "var(--out)" }}>{bad}</span>}
      <span><button className="btn btn-sm primary" disabled={Boolean(bad)} onClick={done}>入れる</button>
        <button className="btn btn-sm" onClick={() => onDone(null, [])}>やめる</button></span>
    </span>
  );
}
