import { useEffect, useMemo, useState } from "react";
import { api, ApiError } from "./api.js";
import { SearchSelect, searchParties } from "./SearchSelect.js";
import { searchWorks } from "./MatterAxis.js";
import { createCompanionDocument, inLieuCheck, licenseFeeMissing, licensePayload, licensePeriodMissing, LicenseTermsSection, newLicenseDraft,
         type LicenseDraft, type LicMode } from "./LicenseTermsSection.js";
import { CONTRACT_FORMS, CONTRACT_FORMS_EN, workShapeOf } from "../server/conditions/contract-form.js";
import { isQuasiMandate } from "../server/conditions/time-settlement.js";
import { serviceConditionNameFor } from "../server/conditions/naming.js";
import { PAYMENT_TERMS_PRESETS_EN, PAYMENT_TERMS_PRESETS_JA } from "../server/conditions/payment-terms.js";

/**
 * 業務委託の明細を表で登録する（1 行＝条件明細 1 本）。
 *
 * 見積書の行（品目・仕様・数量・単位・単価・納期）をそのまま入れると、行ごとに
 * 委託料の条件明細ができ、発注書はその行数で出る。検収も行ごとに起きる。
 * 実費・手数料の行は別の種類の条件になる。
 *
 * 帰属先が受注者の行があれば、当社が成果物を使うための利用許諾条件（IN）を
 * 作品 × 受託者に立てる（許諾料は 別途／委託報酬に含む／無償／立てない）。
 *
 * 作品は行ごとに持てる（1つの発注で複数作品の素材を頼むことがある）。行の作品が
 * 「上と同じ」なら上で選んだ作品。受注者帰属の行の作品が違えば、利用許諾条件も作品ごとに立つ。
 * 支払方法は 納品ごと／定期払い／一括。
 */

interface Agreement {
  id: number; agreementNo: string | null; title: string;
  counterparty: { id: number; name: string } | null;
}
interface Line {
  key: number;
  kind: "service" | "expense" | "fee";
  name: string; spec: string; quantity: string; unit: string; unitPrice: string;
  /**
   * 料率（%）。入れた委託料の行はレベニューシェア：イニシャル（固定額＝単価 × 数量）＋ 業績連動（実績の売上 × 料率）。
   * 取適法があるので、業績連動だけにはしない（2026-12-01 の決定）。イニシャルは納入日から 60 日以内に払う。
   */
  ratePct: string;
  /** レベニューシェアで、初回の算定からイニシャルを差し引くか（"no" で差し引かない）。 */
  initialOffset?: "yes" | "no";
  deliveryDue: string; contractForm: string; ownership: string; tax: string;
  /** 行の作品。"" は上と同じ、"none" は作品なし、ほかは作品 id。 */
  workId: string;
  /** 行の構成要素（A-078）。"" は作品全体、"new:core"／"new:sub" はこの行の品目名で新しく作る、ほかはパート id。 */
  partId: string;
  /** 一覧に無い作品を探している最中。 */
  pickingWork?: boolean;
}
interface WorkOption { id: number; title: string }
/** 1 本だけの登録画面から切り替えて開くときの種。選んだ支払の形と、打ちかけの行を引き継ぐ（A-081）。 */
export interface ServiceLinesSeed {
  title?: string;
  ownership?: "orderer" | "contractor";
  licMode?: LicMode;
  lines?: Array<Partial<Pick<Line, "name" | "spec" | "quantity" | "unit" | "unitPrice" | "deliveryDue" | "contractForm" | "ownership" | "workId">>>;
}
export interface ServiceLinesCreated {
  conditions: Array<{ usageType: string; id: number; conditionNo: string | null }>;
  licenseConditions: Array<{ id: number; conditionNo: string | null; existed: boolean }>;
  scheduled: number;
  /** 併せて作った条件書の下書き（A-080）。選んでいなければ無い。 */
  companionDocument?: { id: number; templateKey: string } | null;
}

const num = (v: string) => { const n = Number(String(v ?? "").replace(/[,，¥￥\s]/g, "")); return Number.isFinite(n) ? n : 0; };
const int = (v: string) => { const n = Number(v); return Number.isFinite(n) && n ? n : undefined; };
const text = (v: string) => { const s = String(v ?? "").trim(); return s || undefined; };
const yen = (n: number) => n.toLocaleString("ja-JP");
let keySeq = 1;
const blank = (kind: Line["kind"] = "service"): Line =>
  ({ key: keySeq++, kind, name: "", spec: "", quantity: "1", unit: "式", unitPrice: "", ratePct: "", deliveryDue: "", contractForm: "", ownership: "", tax: "", workId: "", partId: "" });
const amountOf = (l: Line) => Math.round(num(l.quantity || "1") * num(l.unitPrice));
/** 料率を入れた委託料の行（ロイヤリティ型）。 */
const isRoyalty = (l: Line) => l.kind === "service" && num(l.ratePct) > 0;

/** Excel／CSV の貼り付け。列は 品目・仕様・数量・単位・単価・納期 の順（足りなければ右が空）。 */
function parsePaste(raw: string): Line[] {
  return raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const cells = (line.includes("\t") ? line.split("\t") : line.split(",")).map((c) => c.trim().replace(/^"|"$/g, ""));
    const l = blank();
    [l.name, l.spec, l.quantity, l.unit, l.unitPrice, l.deliveryDue] =
      [cells[0] ?? "", cells[1] ?? "", cells[2] || "1", cells[3] || "式", cells[4] ?? "", cells[5] ?? ""];
    // 「品目,単価」だけの短い行も受ける。
    if (cells.length === 2) { l.spec = ""; l.quantity = "1"; l.unit = "式"; l.unitPrice = cells[1]; l.deliveryDue = ""; }
    return l;
  }).filter((l) => l.name);
}

export function ServiceLinesForm(
  { preset, counterpartyName, workTitle, workOptions, initialTitle, seed, onDone, onCancel }: {
    /** 1 本だけの登録画面から切り替えて開いたときの種（支払の形・行）。 */
    seed?: ServiceLinesSeed | null;
    preset?: Partial<Record<"counterpartyId" | "agreementId" | "matterId" | "workId", string>>;
    counterpartyName?: string | null;
    /** preset.workId の作品名（無いと「#489」のように番号で出る）。 */
    workTitle?: string | null;
    /** 行の作品の選択肢（案件の作品など）。ここに無い作品は行で探せる。 */
    workOptions?: WorkOption[];
    /** 件名の初期値（進行画面の案件名など）。 */
    initialTitle?: string | null;
    onDone: (created: ServiceLinesCreated) => void;
    onCancel: () => void;
  }
) {
  const [agreements, setAgreements] = useState<Agreement[]>([]);
  const [partyId, setPartyId] = useState(preset?.counterpartyId ?? "");
  const [partyLabel, setPartyLabel] = useState<string | null>(counterpartyName ?? null);
  const [title, setTitle] = useState(seed?.title ?? initialTitle ?? "");
  const [agreementId, setAgreementId] = useState(preset?.agreementId ?? "");
  const [workId, setWorkId] = useState(preset?.workId ?? "");
  const [workLabel, setWorkLabel] = useState<string | null>(workTitle ?? null);
  // 行の作品の選択肢：案件の作品＋上の作品＋行で探して選んだ作品。
  const [extraWorks, setExtraWorks] = useState<WorkOption[]>(
    preset?.workId && workTitle ? [{ id: Number(preset.workId), title: workTitle }] : []);
  const knownWorks = useMemo(() => {
    const out: WorkOption[] = [];
    for (const w of [...(workOptions ?? []), ...extraWorks]) if (!out.some((o) => o.id === w.id)) out.push(w);
    return out;
  }, [workOptions, extraWorks]);
  const remember = (id: number, title: string) =>
    setExtraWorks((prev) => (prev.some((w) => w.id === id) ? prev : [...prev, { id, title }]));
  const workName = (id: string) => knownWorks.find((w) => String(w.id) === id)?.title ?? (id === workId ? workLabel : null) ?? `#${id}`;
  /** 行の実際の作品 id（"" は作品なし）。 */
  const rowWork = (l: Line) => (l.workId === "" ? workId : l.workId === "none" ? "" : l.workId);
  const [contractForm, setContractForm] = useState("");
  const [ownership, setOwnership] = useState<string>(seed?.ownership ?? "orderer");
  const [paymentTerms, setPaymentTerms] = useState("");
  const [tax, setTax] = useState("taxable");
  const [currency, setCurrency] = useState("JPY");
  const [termStart, setTermStart] = useState("");
  /** 業務期間の終了（空なら各行の納期）。初版の利用許諾料で払う発注は特約が業務期間と許諾期間を分けて書く（A-089）。 */
  const [termEnd, setTermEnd] = useState("");
  const [lines, setLines] = useState<Line[]>(seed?.lines?.length ? seed.lines.map((l) => ({ ...blank(), ...l })) : [blank()]);
  const [paste, setPaste] = useState("");
  const [showPaste, setShowPaste] = useState(false);
  /** 「仕様・成果物」を広げて編集している行の key。表のセルは狭いので、長文は表の下の大きな欄で書く。 */
  const [specOpen, setSpecOpen] = useState<number | null>(null);
  // 権利の扱い（A-120：欄は LicenseTermsSection。条件の登録（1 本）と同じもの）
  const [lic, setLicDraft] = useState<LicenseDraft>(() => newLicenseDraft(seed?.licMode ?? "included"));
  const setLic = (patch: Partial<LicenseDraft>) => setLicDraft((prev) => ({ ...prev, ...patch }));
  const licMode = lic.mode;
  const licenseWorkId = [...new Set(lines.filter((l) => l.kind === "service" && (l.ownership || ownership) === "contractor")
    .map((l) => (l.workId === "" ? workId : l.workId === "none" ? "" : l.workId)).filter(Boolean))][0] ?? "";
  /** 作品ごとの原作名（works.source_title）。条件名「作品名（原作名）_業務名」の見本に使う。 */
  const [sourceByWork, setSourceByWork] = useState<Record<string, string | null>>({});
  const namedWorkIds = [...new Set(lines.filter((l) => l.kind === "service")
    .map((l) => (l.workId === "" ? workId : l.workId === "none" ? "" : l.workId)).filter(Boolean))].join(",");
  useEffect(() => {
    for (const id of namedWorkIds.split(",").filter(Boolean)) {
      if (id in sourceByWork) continue;
      api.get<{ sourceTitle?: string | null }>(`/works/${id}`)
        .then((r) => setSourceByWork((p) => ({ ...p, [id]: r.sourceTitle ?? null })))
        .catch(() => setSourceByWork((p) => ({ ...p, [id]: null })));
    }
  }, [namedWorkIds]);
  /** 作品ごとの構成要素（パート）。受注者帰属の行で選ぶ（A-078）。 */
  const [partsByWork, setPartsByWork] = useState<Record<string, Array<{ id: number; name: string; partRole: string }>>>({});
  const contractorWorkIds = [...new Set(lines.filter((l) => l.kind === "service" && (l.ownership || ownership) === "contractor")
    .map((l) => (l.workId === "" ? workId : l.workId === "none" ? "" : l.workId)).filter(Boolean))].join(",");
  useEffect(() => {
    for (const id of contractorWorkIds.split(",").filter(Boolean)) {
      if (partsByWork[id]) continue;
      api.get<{ parts: Array<{ id: number; name: string; partRole: string }> }>(`/works/${id}`)
        .then((r) => setPartsByWork((p) => ({ ...p, [id]: r.parts ?? [] })))
        .catch(() => setPartsByWork((p) => ({ ...p, [id]: [] })));
    }
  }, [contractorWorkIds]);
  // 準委任の時間精算（A-073）。契約形式が準委任のときだけ出す。委託料の行に付く。
  const [timeOn, setTimeOn] = useState(false);
  const [hoursIncluded, setHoursIncluded] = useState("");
  const [overageUnit, setOverageUnit] = useState("");
  const [shortfallUnit, setShortfallUnit] = useState("");
  // 支払方法
  const [payMode, setPayMode] = useState<"per_delivery" | "periodic" | "lump">("per_delivery");
  const [periodFrom, setPeriodFrom] = useState("");
  const [periodTo, setPeriodTo] = useState("");
  const [every, setEvery] = useState("1");
  /** 契約期間内の回数（単位が月のとき）。入れたら「何か月ごと」より先に効く。 */
  const [periodCount, setPeriodCount] = useState("");
  // 定期払いの単位（月・半期・日・任意の区間）。日は行の金額が日額、任意の区間は区間ごとに 1 回。
  const [periodUnit, setPeriodUnit] = useState<"month" | "half_year" | "day" | "range" | "custom">("month");
  /** 単位の呼び名（その他を選んだとき。週・四半期・1開催 など自由に）。回は区間ごとに立てる。 */
  const [periodUnitLabel, setPeriodUnitLabel] = useState("");
  const byRanges = periodUnit === "range" || periodUnit === "custom";
  const [ranges, setRanges] = useState<Array<{ from: string; to: string }>>([{ from: "", to: "" }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.get<{ agreements: Agreement[] }>("/agreements").then((a) => setAgreements(a.agreements)).catch(() => undefined);
  }, []);

  const update = (key: number, patch: Partial<Line>) =>
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const remove = (key: number) => setLines((prev) => prev.filter((l) => l.key !== key));
  const serviceLines = lines.filter((l) => l.kind === "service");
  const subtotal = useMemo(() => lines.filter((l) => l.kind !== "expense").reduce((a, l) => a + amountOf(l), 0), [lines]);
  const expenses = useMemo(() => lines.filter((l) => l.kind === "expense").reduce((a, l) => a + amountOf(l), 0), [lines]);
  const contractorLines = lines.filter((l) => l.kind === "service" && (l.ownership || ownership) === "contractor");
  const hasContractor = contractorLines.length > 0;
  /** 準委任の委託料の行があるか（行の契約形式、無ければ既定）。時間精算の欄はこのときだけ出す。 */
  const quasiRows = serviceLines.filter((l) => isQuasiMandate(l.contractForm || contractForm));
  const hasQuasi = quasiRows.length > 0;
  const timeSettled = hasQuasi && timeOn;
  const timeReady = !timeSettled || (num(hoursIncluded) > 0 && overageUnit.trim() !== "");
  // 受注者帰属の行に作品が無いと利用許諾条件が立てられない（サーバは上の作品で補う）。
  const contractorWithoutWork = contractorLines.filter((l) => !rowWork(l) && !workId);
  const licenseWorks = [...new Set(contractorLines.map((l) => rowWork(l) || workId).filter(Boolean))];
  const agreementOptions = agreements.filter((a) => !partyId || String(a.counterparty?.id ?? "") === partyId);

  // 初版の利用許諾料を報酬として払う（A-077）。仮計算額＝本体価格 ×（初版部数 − 非加算）× 率。
  // 表面・明細・特約で同じ額が出るので、受注者帰属の行の合計を仮計算額に合わせる（0 円の行にはしない）。
  const inLieu = hasContractor && licMode === "in_lieu";
  const deliverables = contractorLines.map((l) => ({ label: `${lines.indexOf(l) + 1} 行目`, name: l.name, amount: amountOf(l), deliveryDue: l.deliveryDue }));
  const check = inLieuCheck(lic, deliverables);
  const { provisional, rowsTotal, feOk } = check;
  const inLieuReady = !inLieu || (check.ready && payMode !== "periodic");
  /** 仮計算額を受注者帰属の行に入れる（1 行ならその行、複数なら先頭の行に残りを入れる）。 */
  const fillProvisional = () => {
    if (!contractorLines.length || provisional <= 0) return;
    const [first, ...rest] = contractorLines;
    const others = rest.reduce((a, l) => a + amountOf(l), 0);
    const mine = Math.max(0, provisional - others);
    update(first.key, { quantity: "1", unitPrice: String(mine) });
  };
  /**
   * 受注者帰属の行が 1 本なら、見込み価格・部数・料率を入れた時点で仮計算額をその行に入れる（A-082）。
   * 行の金額は仮計算額と一致しないと登録できないので、押す手順を残す意味が無い。
   * 行が複数なら配分を人が決めるので、ボタン（先頭の行に残りを入れる）のまま。
   */
  const soloKey = inLieu && contractorLines.length === 1 ? contractorLines[0]!.key : null;
  const soloAmount = soloKey !== null ? amountOf(contractorLines[0]!) : null;
  useEffect(() => {
    if (soloKey === null || !feOk || provisional <= 0 || soloAmount === provisional) return;
    update(soloKey, { quantity: "1", unitPrice: String(provisional) });
  }, [soloKey, feOk, provisional, soloAmount]);

  const ready = Boolean(partyId) && title.trim() !== "" && serviceLines.length > 0
    && serviceLines.every((l) => l.name.trim() && (isRoyalty(l) ? amountOf(l) > 0 : num(l.unitPrice) >= 0))
    && (!hasContractor || licMode === "none" || contractorWithoutWork.length === 0)
    && (payMode !== "periodic" || (byRanges ? ranges.some((r) => r.from && r.to && r.from <= r.to) : (periodFrom && periodTo)))
    && (payMode !== "periodic" || periodUnit !== "custom" || periodUnitLabel.trim() !== "")
    && timeReady && inLieuReady && (!hasContractor || licenseFeeMissing(lic).length === 0);
  /** 登録ボタンが押せない理由。ボタンの横に出す。 */
  const missing = [
    !partyId ? "受託者" : null,
    title.trim() === "" ? "件名" : null,
    serviceLines.length === 0 ? "委託料の行" : null,
    ...lines.flatMap((l, i) => l.kind !== "service" ? []
      : [!l.name.trim() ? `${i + 1} 行目の品目名` : null, isRoyalty(l) && !(amountOf(l) > 0) ? `${i + 1} 行目のイニシャル（固定額。単価の欄。業績連動だけにはできません）`
          : String(l.unitPrice ?? "").trim() === "" ? `${i + 1} 行目の単価` : null]),
    hasContractor && licMode !== "none" && contractorWithoutWork.length > 0 ? "受注者帰属の行の作品" : null,
    payMode === "periodic" && byRanges && !ranges.some((r) => r.from && r.to && r.from <= r.to) ? "定期払いの区間（開始・終了）" : null,
    payMode === "periodic" && periodUnit === "custom" && !periodUnitLabel.trim() ? "定期払いの単位の呼び名（週・四半期 など）" : null,
    payMode === "periodic" && !byRanges && !(periodFrom && periodTo) ? "定期払いの期間（開始・終了）" : null,
    timeSettled && !(num(hoursIncluded) > 0) ? "月間包括枠（時間）" : null,
    timeSettled && overageUnit.trim() === "" ? "超過単価" : null,
    ...(inLieu ? check.missing : []),
    ...(hasContractor ? licenseFeeMissing(lic) : []),
    hasContractor ? licensePeriodMissing(lic) : null,
    inLieu && payMode === "periodic" ? "支払方法（初版利用許諾料は定期払いにできない）" : null
  ].filter((m): m is string => Boolean(m));

  /**
   * 同じ相手・同じ品目（名前と種類、行に作品があれば作品も）の生きた条件が既にある行。
   * 取引を進めるで入れ直すと、既に登録してある発注の条件と 2 重になる。作る前に見せる。
   */
  const [dupes, setDupes] = useState<Array<{ key: number; name: string; existing: Array<{ id: number; conditionNo: string | null; name: string; work: string | null }> }> | null>(null);
  const norm = (v: string) => v.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
  async function findDupes(): Promise<NonNullable<typeof dupes>> {
    if (!partyId) return [];
    const r = await api.get<{ conditions: Array<{ id: number; conditionNo: string | null; name: string; kind: string; status: string;
      work: { id: number; title: string } | null }> }>(`/conditions?counterpartyId=${partyId}&direction=in`);
    const live = r.conditions.filter((c) => ["active", "draft", "scheduled"].includes(c.status));
    return lines.flatMap((l) => {
      const name = norm(l.name || (l.kind === "service" ? title : ""));
      if (!name) return [];
      const work = rowWork(l);
      const hit = live.filter((c) => c.kind === l.kind && norm(c.name) === name && (!work || !c.work || String(c.work.id) === work));
      return hit.length ? [{ key: l.key, name: l.name || title, existing: hit.map((c) => ({ id: c.id, conditionNo: c.conditionNo, name: c.name, work: c.work?.title ?? null })) }] : [];
    });
  }

  /** 重複した行は既存の条件を使い（案件に繋ぐ）、残りの行だけ作る。 */
  async function useExisting() {
    if (!dupes) return;
    setBusy(true); setError(null);
    try {
      const matter = int(preset?.matterId ?? "");
      const used = dupes.map((d) => d.existing[0]);
      if (matter) for (const c of used) await api.post(`/matters/${matter}/conditions`, { conditionId: c.id }).catch(() => undefined);
      const rest = lines.filter((l) => !dupes.some((d) => d.key === l.key));
      setDupes(null);
      if (rest.some((l) => l.kind === "service")) { setBusy(false); await submit(true, rest); return; }
      onDone({ conditions: used.map((c) => ({ usageType: "service", id: c.id, conditionNo: c.conditionNo })), licenseConditions: [], scheduled: 0 });
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  async function submit(force = false, only: Line[] | null = null) {
    if (!ready || busy) return;
    setBusy(true); setError(null);
    const lines_ = only ?? lines;
    try {
      if (!force) {
        const found = await findDupes();
        if (found.length) { setDupes(found); return; }
      }
      const posted = await api.post<ServiceLinesCreated>("/conditions/service-set", {
        title: title.trim(), counterpartyId: int(partyId), agreementId: int(agreementId) ?? null,
        matterId: int(preset?.matterId ?? "") ?? null, workId: int(workId) ?? null,
        // 請負は納期だけ（業務期間の欄を出さない）。前に入れた値が残っていても送らない（A-121）。
        termStart: workShapeOf(contractForm) === "ukeoi" ? null : text(termStart) ?? null,
        termEnd: workShapeOf(contractForm) === "ukeoi" ? null : text(termEnd) ?? null,
        currency, taxCategory: tax, paymentTerms: text(paymentTerms) ?? null,
        contractForm: text(contractForm) ?? null, deliverableOwnership: ownership || null,
        // 準委任の時間精算（A-073）。束の既定。準委任の委託料の行に付く（サーバが委託料の行だけに付ける）。
        ...(timeSettled ? {
          timeSettlement: true, hoursIncluded: num(hoursIncluded),
          overageUnitAmount: Math.round(num(overageUnit)),
          shortfallUnitAmount: shortfallUnit.trim() === "" ? null : Math.round(num(shortfallUnit))
        } : {}),
        rows: lines_.map((l) => ({
          kind: l.kind, name: text(l.name) ?? null,
          // 定期払いの委託料は定期課金（1 回あたり＝単価×数量）。台帳でも定期と分かり、
          // 発注書では期ごとの回が 1 行にまとまる。それ以外の委託料は単価×数量。
          // 料率を入れた委託料の行はロイヤリティ型（レベニューシェア）。金額は実績の売上（または 基準価格 × 個数）× 料率。
          pricingModel: l.kind === "service" ? (isRoyalty(l) ? "revenue_rate" : payMode === "periodic" ? "subscription" : "unit_rate") : "fixed",
          ...(isRoyalty(l) ? { ratePct: num(l.ratePct), ...(l.initialOffset === "no" ? { initialOffset: false } : {}) } : {}),
          unitAmount: l.kind === "service" && !isRoyalty(l) ? Math.round(num(l.unitPrice)) : null,
          quantity: l.kind === "service" && !isRoyalty(l) ? num(l.quantity || "1") : null,
          // レベニューシェアの行は、単価 × 数量 がイニシャル（固定額）。
          flatAmount: l.kind === "service"
            ? (isRoyalty(l) ? amountOf(l) : payMode === "periodic" ? Math.round(num(l.unitPrice) * num(l.quantity || "1")) : null)
            : amountOf(l),
          unitLabel: l.kind === "service" ? (text(l.unit) ?? null) : null,
          spec: text(l.spec) ?? null,
          deliveryDue: text(l.deliveryDue) ?? null,
          contractForm: l.kind === "service" ? (text(l.contractForm) ?? null) : null,
          deliverableOwnership: l.kind === "service" ? (l.ownership || null) : null,
          taxCategory: l.kind === "service" && l.tax ? l.tax : null,
          // 時間精算は準委任の委託料の行だけ。束の既定が時間精算でも、請負の行には付けない。
          ...(timeSettled && l.kind === "service" && !isQuasiMandate(l.contractForm || contractForm) ? { timeSettlement: false } : {}),
          // 「上と同じ」は送らない（サーバが上の作品を使う）。
          ...(l.workId === "" ? {} : { workId: l.workId === "none" ? null : int(l.workId) ?? null }),
          // 構成要素（A-078）。受注者帰属の行だけ。
          ...((l.ownership || ownership) === "contractor" && l.partId.startsWith("new:") ? { newPartRole: l.partId.slice(4) }
             : (l.ownership || ownership) === "contractor" && l.partId ? { workPartId: int(l.partId) ?? null } : {})
        })),
        license: hasContractor ? licensePayload(lic, { workId, termStart }) : null,
        payment: { mode: payMode, periodicFrom: text(periodFrom) ?? null, periodicTo: text(periodTo) ?? null,
                   everyMonths: int(every) ?? 1,
                   ...(payMode === "periodic" && periodUnit === "month" && (int(periodCount) ?? 0) >= 1 ? { count: int(periodCount) } : {}),
                   ...(payMode === "periodic" ? { periodUnit: periodUnit === "custom" ? "range" : periodUnit,
                                                  ranges: byRanges ? ranges.filter((r) => r.from && r.to) : null,
                                                  periodUnitLabel: periodUnit === "custom" ? (text(periodUnitLabel) ?? null) : null } : {}) }
      });
      // 併せて作る条件書（A-080）。利用許諾条件を載せた下書きを先に起こす（発注書の特約が「その条件書に当たる」と書けるように）。
      const r: ServiceLinesCreated = { ...posted, companionDocument: null };
      r.companionDocument = await createCompanionDocument(lic, posted.licenseConditions.map((c) => c.id),
                                                          { matterId: preset?.matterId, agreementId });
      onDone(r);
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  const cell = (l: Line, field: keyof Line, props: Record<string, unknown> = {}) => (
    <input value={String(l[field] ?? "")} onChange={(e) => update(l.key, { [field]: e.target.value } as Partial<Line>)} {...props} />
  );

  return (
    <div className="panel">
      <div className="panel-hd">
        <h2>業務委託の明細を登録（1 行＝条件明細 1 本）</h2>
        <span className="faint">見積書の行をそのまま。行ごとに委託料の条件ができ、発注書はその行数で出ます</span>
        <button className="btn btn-sm" style={{ marginLeft: "auto" }} onClick={onCancel}>やめる</button>
      </div>
      <div className="panel-bd stack" style={{ gap: 12 }}>
        <div className="form-grid">
          <label className="field"><span>受託者（相手先）</span>
            <SearchSelect value={partyId} search={searchParties} valueLabel={partyLabel} placeholder="取引先名・コードで探す"
                          onChange={(v, o) => { setPartyId(v); setPartyLabel(o?.label ?? null); }} />
            <small className="faint">発注書の宛先。全行に同じ相手先が付く</small></label>
          <label className="field"><span>件名（発注の束の名前）</span>
            <input value={title} placeholder="J-TAG Web サイト制作" onChange={(e) => setTitle(e.target.value)} />
            <small className="faint">委託料の行が 1 つならその条件名にもなる</small></label>
          <label className="field"><span>基本契約（合意）</span>
            <select value={agreementId} onChange={(e) => setAgreementId(e.target.value)}>
              <option value="">（なし＝発注書単独。基本契約なしの条項が入る）</option>
              {agreementOptions.map((a) => <option key={a.id} value={a.id}>{[a.agreementNo, a.title].filter(Boolean).join(" ")}</option>)}
            </select>
            <small className="faint">発注書は、選んだ基本契約の下の個別契約になる（条件明細は発注書が持つ）</small></label>
          <label className="field"><span>作品（任意。受注者帰属の行があれば必要）</span>
            <SearchSelect value={workId} search={searchWorks} emptyLabel="（なし）" placeholder="作品名・コードで探す"
                          valueLabel={workLabel}
                          onChange={(v, o) => {
                            setWorkId(v); setWorkLabel(o?.label ?? null);
                            if (v && o) remember(Number(v), o.label);
                          }} />
            <small className="faint">行の作品の既定。行ごとに変えられる</small></label>
          <label className="field"><span>契約形式（既定）</span>
            <select value={contractForm} onChange={(e) => setContractForm(e.target.value)}>
              <option value="">（未定）</option>
              {CONTRACT_FORMS.map((f) => <option key={f} value={f}>{f === "請負" ? "請負（成果物を納める）" : f === "準委任" ? "準委任（役務を提供する）" : f}</option>)}
              {CONTRACT_FORMS_EN.map((f) => <option key={f} value={f}>{f}（海外版）</option>)}
            </select></label>
          <label className="field"><span>成果物の帰属先（既定）</span>
            <select value={ownership} onChange={(e) => setOwnership(e.target.value)}>
              <option value="orderer">発注者（譲渡型）</option>
              <option value="contractor">受注者（利用許諾型）</option>
            </select></label>
          <label className="field"><span>支払条件</span>
            <input list="svc-payment-terms" value={paymentTerms} placeholder="検収後 月末締め翌月末払い" onChange={(e) => setPaymentTerms(e.target.value)} />
            <datalist id="svc-payment-terms">{[...PAYMENT_TERMS_PRESETS_JA, ...PAYMENT_TERMS_PRESETS_EN].map((p) => <option key={p} value={p} />)}</datalist></label>
          <label className="field"><span>税区分（既定）・通貨</span>
            <span className="row" style={{ gap: 6 }}>
              <select value={tax} onChange={(e) => setTax(e.target.value)}>
                <option value="taxable">課税</option><option value="reduced">軽減</option>
                <option value="exempt">非課税</option><option value="included">税込（内税）</option>
              </select>
              <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
                <option value="JPY">JPY</option><option value="USD">USD</option><option value="EUR">EUR</option>
              </select>
            </span></label>
          {/* 期日（A-121）。請負は成果物の納期だけ（明細の行ごと）、準委任は役務提供期間（成果物があれば行の納期も）。 */}
          {workShapeOf(contractForm) === "ukeoi" ? (
            <div className="field"><span>期日</span>
              <small className="faint">請負は成果物を納める日（納期）だけです。明細の行ごとに「納期」を入れてください</small></div>
          ) : (<>
            <label className="field"><span>{workShapeOf(contractForm) === "junin" ? "役務提供の開始" : "業務の開始"}</span>
              <input type="date" value={termStart} onChange={(e) => setTermStart(e.target.value)} /></label>
            <label className="field"><span>{workShapeOf(contractForm) === "junin" ? "役務提供の終了" : "業務の終了（空なら各行の納期）"}</span>
              <input type="date" value={termEnd} onChange={(e) => setTermEnd(e.target.value)} />
              {workShapeOf(contractForm) === "junin" && <small className="faint">明細の行の「納期」は成果物があるときだけ入れます</small>}</label>
          </>)}
        </div>

        <div className="row" style={{ gap: 8 }}>
          <b>明細</b>
          <button className="btn btn-sm" onClick={() => setLines((p) => [...p, blank()])}>行を足す</button>
          <button className="btn btn-sm" onClick={() => setLines((p) => [...p, { ...blank("expense"), name: `${title || "業務"} 実費`, tax: "exempt" }])}>実費の行を足す（非課税）</button>
          <button className="btn btn-sm" onClick={() => setLines((p) => [...p, { ...blank("fee"), name: `${title || "業務"} 手数料` }])}>手数料の行を足す</button>
          <button className="btn btn-sm" onClick={() => setShowPaste((v) => !v)}>{showPaste ? "貼り付けを閉じる" : "Excel／CSV から貼り付け"}</button>
          <span className="faint">列は 品目・仕様・数量・単位・単価・納期 の順。「品目,単価」だけでも入ります</span>
        </div>
        {showPaste && (
          <div className="stack" style={{ gap: 6 }}>
            <textarea rows={5} value={paste} placeholder={"TOP ページ デザイン費用\t\t1\t式\t150000\t2026-11-14"} onChange={(e) => setPaste(e.target.value)} />
            <div className="row">
              <button className="btn btn-sm primary" disabled={!paste.trim()}
                      onClick={() => { const got = parsePaste(paste); if (got.length) { setLines((p) => [...p.filter((l) => l.name.trim() || l.kind !== "service"), ...got]); setPaste(""); setShowPaste(false); } }}>
                行に入れる
              </button>
            </div>
          </div>
        )}
        <div style={{ overflowX: "auto" }}>
          <table className="table" style={{ minWidth: 1200 }}>
            <thead><tr>
              {/* 数量・単価・金額を品目のすぐ右に置く。作品・仕様の後ろに置くと、ふつうの幅では
                  単価の列が画面の外に出て、入れ忘れたまま登録ボタンが押せない理由が分からなかった。 */}
              <th style={{ width: 28 }}>#</th><th style={{ width: 56 }}>種類</th><th style={{ minWidth: 200 }}>品目（条件名）</th>
              <th style={{ width: 70 }}>数量</th><th style={{ width: 60 }}>単位</th><th style={{ width: 120 }}>単価（税抜）</th><th style={{ width: 100 }}>金額</th><th style={{ width: 80 }} title="入れるとレベニューシェア：単価 × 数量 がイニシャル（固定額）、それに実績の売上 × 料率 が乗る。業績連動だけにはできません（取適法）">料率（%）</th>
              <th>作品</th><th style={{ minWidth: 260 }}>仕様・成果物</th><th style={{ width: 140 }}>納期</th><th>契約形式</th><th>帰属</th><th>税</th><th></th>
            </tr></thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={l.key}>
                  <td>{i + 1}</td>
                  <td>{l.kind === "service" ? "委託料" : l.kind === "expense" ? "実費" : "手数料"}</td>
                  <td style={{ minWidth: 200 }}>{cell(l, "name", { placeholder: "TOP ページ デザイン費用" })}
                    {/* 業務委託の条件名は 作品名（原作名）_業務名。同じ名前があれば登録のときに _2, _3 …（naming.ts）。 */}
                    {l.kind === "service" && (() => {
                      const wid = l.workId === "none" ? "" : l.workId || workId || "";
                      const made = serviceConditionNameFor(wid ? workName(wid) ?? "" : "", l.name || title, wid ? sourceByWork[wid] ?? null : null);
                      return made ? <div className="faint" style={{ fontSize: 11 }}>条件名：{made}（重なれば _2）</div> : null;
                    })()}</td>
                  {l.kind === "service" ? (<>
                    <td style={{ width: 70 }}>{cell(l, "quantity", { style: { textAlign: "right" } })}</td>
                    <td style={{ width: 60 }}>{cell(l, "unit")}</td>
                    <td style={{ width: 110 }}>{cell(l, "unitPrice", { style: { textAlign: "right" }, placeholder: "150000" })}</td>
                  </>) : (<>
                    <td colSpan={2} className="faint">—</td>
                    <td style={{ width: 110 }}>{cell(l, "unitPrice", { style: { textAlign: "right" }, placeholder: l.kind === "expense" ? "税込上限" : "金額" })}</td>
                  </>)}
                  <td className="num" style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{yen(amountOf(l))}{isRoyalty(l) && <div className="faint" style={{ fontSize: 11 }}>イニシャル ＋ 売上 × 料率</div>}</td>
                  <td style={{ width: 80 }}>{l.kind === "service" ? <>
                    {cell(l, "ratePct", { style: { textAlign: "right" }, placeholder: "—" })}
                    {isRoyalty(l) && (
                      <select value={l.initialOffset ?? "yes"} style={{ display: "block", marginTop: 2, fontSize: 11, maxWidth: 150 }}
                              title="初回の算定からイニシャル（単価 × 数量）を差し引くか。過去の発注書で固定額と業績連動を別々に払う約束なら「差し引かない」"
                              onChange={(e) => setLines((xs) => xs.map((x) => (x.key === l.key ? { ...x, initialOffset: e.target.value as "yes" | "no" } : x)))}>
                        <option value="yes">初回にイニシャルを差し引く</option>
                        <option value="no">差し引かない（別々に払う）</option>
                      </select>
                    )}</> : <span className="faint">—</span>}</td>
                  <td style={{ minWidth: 170 }}>
                    {l.pickingWork ? (
                      <SearchSelect value="" search={searchWorks} placeholder="作品名・コードで探す" autoFocus
                                    onChange={(v, o) => {
                                      if (!v) { update(l.key, { pickingWork: false }); return; }
                                      if (o) remember(Number(v), o.label);
                                      update(l.key, { workId: v, pickingWork: false });
                                    }} />
                    ) : (
                      <select value={l.workId} aria-label={`${i + 1} 行目の作品`}
                              onChange={(e) => e.target.value === "?"
                                ? update(l.key, { pickingWork: true })
                                : update(l.key, { workId: e.target.value })}>
                        <option value="">{workId ? `上と同じ（${workName(workId)}）` : "上と同じ（なし）"}</option>
                        {knownWorks.map((w) => <option key={w.id} value={String(w.id)}>{w.title}</option>)}
                        {l.workId && l.workId !== "none" && !knownWorks.some((w) => String(w.id) === l.workId) &&
                          <option value={l.workId}>{workName(l.workId)}</option>}
                        <option value="none">作品なし</option>
                        <option value="?">ほかの作品を探す…</option>
                      </select>
                    )}
                    {/* 構成要素（A-078）。受注者帰属の行は、作品のどの要素か（コアロジック／サブコンポーネント）を持つ。 */}
                    {l.kind === "service" && (l.ownership || ownership) === "contractor" && rowWork(l) && (
                      <select value={l.partId} aria-label={`${i + 1} 行目の構成要素`} style={{ marginTop: 4 }}
                              onChange={(e) => update(l.key, { partId: e.target.value })}>
                        <option value="">構成要素：作品全体</option>
                        {(partsByWork[rowWork(l)] ?? []).map((p) => (
                          <option key={p.id} value={String(p.id)}>{p.name}（{p.partRole === "core" ? "コアロジック" : "サブコンポーネント"}）</option>))}
                        <option value="new:core">新しく作る：コアロジック（{l.name || "この行の品目名"}）</option>
                        <option value="new:sub">新しく作る：サブコンポーネント（{l.name || "この行の品目名"}）</option>
                      </select>
                    )}
                  </td>
                  <td style={{ minWidth: 260 }}>
                    {/* 改行を落とさないよう input ではなく 1 行の textarea。長文は「広げる」で表の下の欄に出す。 */}
                    <div className="spec-cell">
                      <textarea rows={1} value={l.spec} aria-label={`${i + 1} 行目の仕様・成果物`}
                                title={l.spec || undefined}
                                onChange={(e) => update(l.key, { spec: e.target.value })} />
                      <button type="button" className="btn btn-sm" aria-pressed={specOpen === l.key}
                              onClick={() => setSpecOpen((k) => (k === l.key ? null : l.key))}>
                        {specOpen === l.key ? "閉じる" : "広げる"}
                      </button>
                    </div>
                    {l.spec.includes("\n") && <span className="faint">{l.spec.split("\n").length} 行</span>}
                  </td>
                  <td style={{ width: 140 }}>{cell(l, "deliveryDue", { type: "date" })}</td>
                  {l.kind === "service" ? (<>
                    <td><select value={l.contractForm} onChange={(e) => update(l.key, { contractForm: e.target.value })}>
                      <option value="">（既定）</option>{CONTRACT_FORMS.map((f) => <option key={f} value={f}>{f}</option>)}</select></td>
                    <td><select value={l.ownership} onChange={(e) => update(l.key, { ownership: e.target.value })}>
                      <option value="">（既定）</option><option value="orderer">発注者</option><option value="contractor">受注者</option></select></td>
                    <td><select value={l.tax} onChange={(e) => update(l.key, { tax: e.target.value })}>
                      <option value="">（既定）</option><option value="taxable">課税</option><option value="exempt">非課税</option><option value="included">税込</option></select></td>
                  </>) : <td colSpan={3} className="faint">{l.kind === "expense" ? "非課税（税込の立替）" : "課税"}</td>}
                  <td><button className="linky" onClick={() => remove(l.key)} aria-label="行を外す">✕</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {(() => {
          const i = lines.findIndex((l) => l.key === specOpen);
          if (i < 0) return null;
          const l = lines[i];
          return (
            <div className="spec-editor stack" style={{ gap: 6 }}>
              <div className="row" style={{ gap: 8 }}>
                <b>{i + 1} 行目「{l.name || "（品目未入力）"}」の仕様・成果物</b>
                <span className="faint">発注書・検収書の明細にそのまま出ます。改行もそのまま反映されます</span>
                <button type="button" className="btn btn-sm" style={{ marginLeft: "auto" }} onClick={() => setSpecOpen(null)}>閉じる</button>
              </div>
              <textarea rows={16} value={l.spec} autoFocus aria-label={`${i + 1} 行目の仕様・成果物（広げた欄）`}
                        placeholder={"業務概要\n…\n\n業務詳細（成果物仕様）\n1. …"}
                        onChange={(e) => update(l.key, { spec: e.target.value })}
                        onKeyDown={(e) => { if (e.key === "Escape") setSpecOpen(null); }} />
              <span className="faint">{l.spec.length.toLocaleString()} 文字・{l.spec ? l.spec.split("\n").length : 0} 行（Esc で閉じる）</span>
            </div>
          );
        })()}
        <div className="row" style={{ justifyContent: "flex-end", gap: 18 }}>
          <span>委託料・手数料（税抜） <b>¥{yen(subtotal)}</b></span>
          {expenses > 0 && <span>実費（税込） <b>¥{yen(expenses)}</b></span>}
          <span className="faint">保存すると条件明細が {lines.length} 本できます</span>
        </div>

        {hasContractor && (
          <LicenseTermsSection draft={lic} onChange={setLic} deliverables={deliverables} workId={licenseWorkId}
                               agreements={agreementOptions} baseAgreementId={agreementId} title={title}
                               servicePeriod={{ start: termStart, end: termEnd }}
                               onFillProvisional={fillProvisional} periodicChosen={inLieu && payMode === "periodic"}
                               workNote={contractorWithoutWork.length > 0
                                 ? <div className="alert">受注者帰属の行（{contractorWithoutWork.map((l) => lines.indexOf(l) + 1).join("・")} 行目）に作品を選んでください（利用許諾条件は作品にぶら下がります）</div>
                                 : licenseWorks.length > 0 && <div className="faint">利用許諾条件を立てる作品：{licenseWorks.map(workName).join("、")}（作品ごとに 1 本。同じ作品・利用形態の条件が既にあればそれを使う）</div>} />
        )}

        {hasQuasi && (
          <div className="note stack" style={{ gap: 8 }}>
            <b>準委任の精算の仕方</b>
            <span className="faint">
              準委任（役務提供）の委託料は、成果物・固定額で精算するか、月間包括枠（コアタイム）と実績時間で精算するかで、
              持つ情報と決済文書が変わります。対象：{quasiRows.map((l) => `${lines.indexOf(l) + 1} 行目`).join("・")}
            </span>
            <div className="row" style={{ flexWrap: "wrap" }}>
              <button className="chip" aria-pressed={!timeOn} onClick={() => setTimeOn(false)}>固定額・成果物で精算（検収書）</button>
              <button className="chip" aria-pressed={timeOn} onClick={() => setTimeOn(true)}>時間精算：月間包括枠 ＋ 実績時間（役務提供完了通知書）</button>
            </div>
            {timeOn && (
              <div className="form-grid">
                <label className="field"><span>月間包括枠（時間）</span>
                  <input inputMode="decimal" value={hoursIncluded} placeholder="64" onChange={(e) => setHoursIncluded(e.target.value)} />
                  <small className="faint">この時間までは行の金額（基本委託料／月）。コアタイム</small></label>
                <label className="field"><span>超過単価（円／時間・税抜）</span>
                  <input inputMode="numeric" value={overageUnit} placeholder="3125" onChange={(e) => setOverageUnit(e.target.value)} />
                  <small className="faint">枠を超えた時間 × 超過単価 を追加精算</small></label>
                <label className="field"><span>控除単価（円／時間・税抜）</span>
                  <input inputMode="numeric" value={shortfallUnit} placeholder="空なら減額しない" onChange={(e) => setShortfallUnit(e.target.value)} />
                  <small className="faint">未消化の時間 × 控除単価 を減額。空なら未消化でも減額しない</small></label>
                <div className="field wide">
                  <span className="faint">
                    時間精算の回は、実績入力で実績時間と月次業務報告書の受領日を入れ、検収書の代わりに役務提供完了通知書を出します。
                    {payMode !== "periodic" && <>　毎月精算するなら支払方法を「定期払い（毎月）」にしてください。
                      <button className="linky" type="button" onClick={() => { setPayMode("periodic"); setEvery("1"); }}>定期払い（毎月）にする</button></>}
                  </span>
                </div>
              </div>
            )}
          </div>
        )}

        <div className="note stack" style={{ gap: 8 }}>
          <b>支払方法</b>
          <div className="row" style={{ flexWrap: "wrap" }}>
            {([["per_delivery", "納品ごとに検収して支払（既定）"], ["periodic", "定期払い（月・半期・日・任意の区間）"], ["lump", "一括（全納品後にまとめて検収）"]] as const).map(([v, label]) => (
              <button key={v} className="chip" aria-pressed={payMode === v} disabled={inLieu && v === "periodic"}
                      title={inLieu && v === "periodic" ? "初版利用許諾料は受領後に 1 回で払うので定期払いにできません" : undefined}
                      onClick={() => setPayMode(v)}>{label}</button>
            ))}
          </div>
          {inLieu && <span className="faint">初版の利用許諾料を報酬として払う発注は、各行に 1 回の予定明細（納期・支払期日）が立ちます。確定額は検収のときに入れます（予定と違う額として変更履歴に残り、検収書に出ます）。</span>}
          {payMode === "periodic" && (
            <div className="stack" style={{ gap: 8 }}>
              <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
                <span className="faint">単位</span>
                {([["month", "月（何か月ごと）"], ["half_year", "半期"], ["day", "日（日額 × 日数）"], ["range", "任意の区間"], ["custom", "その他（自由に入力）"]] as const).map(([v, label]) => (
                  <button key={v} type="button" className="chip" aria-pressed={periodUnit === v} onClick={() => setPeriodUnit(v)}>{label}</button>
                ))}
                {periodUnit === "custom" && (
                  <input value={periodUnitLabel} onChange={(e) => setPeriodUnitLabel(e.target.value)} maxLength={20} style={{ width: 160 }}
                         placeholder="週・四半期・1開催 など" title="単位の呼び名。紙に「1週あたり ¥50,000（期間）」と出ます" />
                )}
              </div>
              {!byRanges && (
                <div className="form-grid">
                  <label className="field"><span>期間 開始</span><input type="date" value={periodFrom} onChange={(e) => setPeriodFrom(e.target.value)} /></label>
                  <label className="field"><span>期間 終了</span><input type="date" value={periodTo} onChange={(e) => setPeriodTo(e.target.value)} /></label>
                  {periodUnit === "month" && (
                    <label className="field"><span>何か月ごと</span>
                      <input value={every} disabled={periodCount.trim() !== ""} onChange={(e) => setEvery(e.target.value)} /></label>
                  )}
                  {periodUnit === "month" && (
                    <label className="field"><span>契約期間内の回数（空なら「何か月ごと」から自動）</span>
                      <input value={periodCount} inputMode="numeric" placeholder="例：12" onChange={(e) => setPeriodCount(e.target.value)} /></label>
                  )}
                </div>
              )}
              {byRanges && (
                <div className="stack" style={{ gap: 4 }}>
                  {ranges.map((r, i) => (
                    <div key={i} className="row" style={{ gap: 6, alignItems: "center" }}>
                      <span className="faint">第{i + 1}回</span>
                      <input type="date" value={r.from} onChange={(e) => setRanges(ranges.map((x, j) => (j === i ? { ...x, from: e.target.value } : x)))} />
                      <span>〜</span>
                      <input type="date" value={r.to} onChange={(e) => setRanges(ranges.map((x, j) => (j === i ? { ...x, to: e.target.value } : x)))} />
                      {ranges.length > 1 && <button type="button" className="btn btn-sm" onClick={() => setRanges(ranges.filter((_, j) => j !== i))}>外す</button>}
                    </div>
                  ))}
                  <div><button type="button" className="btn btn-sm" onClick={() => setRanges([...ranges, { from: "", to: "" }])}>＋ 区間を足す</button></div>
                </div>
              )}
              {periodUnit === "month" && periodFrom && periodTo && (
                <span className="faint">{periodRoundsText(periodFrom, periodTo, int(every) ?? 1, int(periodCount) ?? null)}</span>
              )}
              <small className="faint">
                {periodUnit === "day" ? "行の金額（単価×数量）が 1 日あたり（日額）。月ごとの回に分け、回の額は 日額 × 暦の日数（端の月は日割り）。紙には「日額 ¥30,000 × 20日（期間）」と出す。"
                  : periodUnit === "custom" ? `行の金額（単価×数量）が 1${periodUnitLabel.trim() || "単位"}あたり。区間ごとに予定明細が立ち、区間の終わりの日に検収・支払が起きる。紙には「1${periodUnitLabel.trim() || "単位"}あたり ¥…（◯〜◯）」と出す。`
                  : periodUnit === "range" ? "行の金額（単価×数量）が 1 回あたり。区間ごとに予定明細が立ち、区間の終わりの日に検収・支払が起きる。紙には「定額 ¥200,000（◯〜◯ の分）」と出す。"
                  : periodUnit === "half_year" ? "行の金額（単価×数量）が半期 1 回あたり。6 か月ごとに予定明細が立ち、期の末日に検収・支払が起きる。"
                  : "行の金額（単価×数量）が 1 回あたり。期ごとに予定明細が立ち、期の末日に検収・支払が起きる。発注書には全回を 1 行にまとめて出す（例：全 12 回（毎月）1 回あたり ¥35,000）。"}
                回ごとの金額を直すのは条件明細の「予定」
              </small>
            </div>
          )}
          {payMode === "lump" && <span className="faint">発注書は行ごとに出ますが、検収は全行の納品後に 1 枚の検収書でまとめます（支払文書で選ぶ）。</span>}
          <span className="faint">成果物が受注者に帰属する発注の売上連動（利用許諾料）は、上の利用許諾条件に料率を持たせ、計算書で回します。
            発注者に帰属する開発などのレベニューシェアは、品目の行に料率を入れます：単価 × 数量 がイニシャル（固定額。納入日から 60 日以内に払う）、
            それに業績連動（実績の売上 × 料率）が乗ります。初回の算定はイニシャルを引いた残額、2 回目以降は算定した額を払います。</span>
        </div>

        {error && <div className="alert">{error}</div>}
        {dupes && (
          <div className="alert stack" style={{ gap: 6 }}>
            <b>同じ相手・同じ品目の条件が既にあります（2 重に作らないため確かめてください）</b>
            {dupes.map((d) => (
              <div key={d.key}>
                「{d.name}」→ {d.existing.map((c) => `${c.conditionNo ?? `#${c.id}`} ${c.name}${c.work ? `（${c.work}）` : ""}`).join("、")}
              </div>
            ))}
            <span className="faint">既に発注した条件なら、新しく作らずに既存の条件を使ってください（発注書も既存のものを紐づけます）。</span>
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <button className="btn primary btn-sm" disabled={busy} onClick={() => void useExisting()}>
                {preset?.matterId ? "既存の条件をこの案件に繋ぐ（重複しない行だけ作る）" : "重複している行を外して作る"}
              </button>
              <button className="btn btn-sm" disabled={busy} onClick={() => { setDupes(null); void submit(true); }}>別の発注なので全部作る</button>
              <button className="btn btn-sm" onClick={() => setDupes(null)}>やめる</button>
            </div>
          </div>
        )}
        <div className="row" style={{ flexWrap: "wrap" }}>
          <button className="btn primary" disabled={!ready || busy} onClick={() => void submit()}>
            {busy ? "登録しています…" : `条件明細 ${lines.length} 本を登録する`}
          </button>
          <button className="btn" onClick={onCancel}>やめる</button>
          {/* 押せない理由。無いと、押しても何も起きないように見える（基礎情報の段階と同じ出し方）。 */}
          {!ready && missing.length > 0 && <span className="tag warn">あと：{missing.join("・")}</span>}
        </div>
      </div>
    </div>
  );
}

/** 定期払い（月）の回の立ち方を、登録の前に言葉で見せる。サーバの periodicLinesFor と同じ数え方。 */
function periodRoundsText(from: string, to: string, every: number, count: number | null): string {
  const a = new Date(`${from}T00:00:00Z`), b = new Date(`${to}T00:00:00Z`);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime()) || b < a) return "期間の開始・終了を確かめてください";
  const next = new Date(b); next.setUTCDate(next.getUTCDate() + 1);
  const span = (next.getUTCFullYear() - a.getUTCFullYear()) * 12 + next.getUTCMonth() - a.getUTCMonth();
  const whole = next.getUTCDate() === a.getUTCDate() && span > 0 ? span : null;
  if (count && count >= 1) {
    if (whole !== null && whole % count === 0) return `全 ${count} 回（${whole / count} か月ごと）の予定明細が立ちます`;
    const days = Math.round((b.getTime() - a.getTime()) / 86400000) + 1;
    return `全 ${Math.min(count, days)} 回の予定明細が立ちます（期間が回数で月割りできないので、暦の日数で等分します。回ごとの期間は条件明細の「予定」で直せます）`;
  }
  let n = 0;
  for (const c = new Date(a); c <= b && n < 120; c.setUTCMonth(c.getUTCMonth() + Math.max(1, every))) n += 1;
  return `この期間だと全 ${n} 回（${Math.max(1, every)} か月ごと）の予定明細が立ちます。回数を決めたいときは右の欄に入れます`;
}
