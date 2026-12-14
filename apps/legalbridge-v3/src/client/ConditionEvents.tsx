import { SettledNotes } from "./StatementLines.js";
import { showSettledWarning } from "./settled-warning.js";
import { useEffect, useRef, useState } from "react";
import { isGameUsage, openWorkRoyalty } from "./route.js";
import { PaymentBlock, blockingPaymentsOf, type BlockingPayment } from "./PaymentBlock.js";
import { ServiceEntry } from "./EventEntryForm.js";
import { OutConditionForm } from "./OutConditionForm.js";
import { AmendPanel } from "./AmendPanel.js";
import type { AmendField } from "./AmendPanel.js";
import { api, ApiError, money } from "./api.js";
import { StatusTag } from "./labels.js";
import { rewardLabelFor } from "../server/core/reward.js";
import { CONTRACT_FORMS } from "../server/conditions/contract-form.js";
import { readNumberInput } from "../server/core/number-input.js";
import { roundRoyalty } from "../server/royalty/rounding.js";
import { RECEIPT_TAX_RATE_PCT, methodLabelOf } from "../server/royalty/usage-type.js";
import type { PaymentStage, UsageType } from "../server/royalty/usage-type.js";

/** 税込を税別に直すときの割る数。1.1 */
const TAX_DIVISOR = 1 + RECEIPT_TAX_RATE_PCT / 100;

/**
 * 条件の実績（明細の数値）。
 *
 * 記録できるのが計算書の作成だけで、製造数も検収も納品も画面から入れられず、
 * 間違って入った数値を直す手段も無かった。
 *
 * 消さずに取り消す。実績は「何がいくつあったか」の記録なので、消すと
 * あとから突き合わせられない。取り消しは理由を必ず添える。
 */

interface EventRow {
  id: number; eventType: string; occurredOn: string | null; period: string | null;
  /** この報告の言語・地域（A-061）。 */
  languages?: string[]; regions?: string[];
  quantity: number | null; sampleQuantity: number | null;
  grossAmount: number | null; deductions: number; amount: number;
  status: string; note: string | null;
  scheduleId: number | null; scheduleLabel: string | null;
  deliverable: string | null; inspectedOn: string | null;
  inspectorDept: string | null; inspectorName: string | null;
  /** 役務の期間（業務委託の実績）。管理者の修正欄で直せる。 */
  serviceFrom: string | null; serviceTo: string | null;
  /** 出どころの発注番号（系列の決定済み発注書。無ければ条件に控えた番号）。 */
  orderNo?: string | null;
  documentId: number | null; documentNo: string | null;
  /** 結びついている文書の状態。無効なら空いている扱い。 */
  documentStatus: string | null;
  /** この実績に割り当てた支払。無ければ「支払なし」。 */
  paymentId?: number | null; paymentNo?: string | null; paymentStatus?: string | null;
  /** 予定との差分（A-030）。 */
  expectedQuantity: number | null; expectedAmount: number | null;
  varianceNote: string | null; followUp: string | null; followUpDueOn: string | null;
  createdAt: string; createdBy: string;
  usageType: string | null; usageLabel: string | null;
  outConditionId: number | null; outConditionNo: string | null; outConditionName: string | null;
  unitAmount: number | null; ratePpm: number | null;
  paymentStage: string | null; paymentStageLabel: string | null;
}
interface TypeOption { value: string; label: string }
interface UsageOption {
  value: string; label: string; methodLabel: string;
  needsOutCondition: boolean; fields: string[];
  hasStages: boolean; choosableBasis: boolean; hint: string;
}
interface StageOption { value: string; label: string }
interface OutCondition {
  id: number; conditionNo: string | null; name: string;
  status: string; partyName: string | null; workTitle: string | null; scopes: string | null;
  pricingModel: string; unitAmount: number | null;
  /** 許諾言語・地域（A-061）。2つ以上なら、報告がどの言語・地域の分かを選ぶ。 */
  languages?: string[]; regions?: string[];
  /** 取引形態（再許諾／自社製造・他社販売）。旧い OUT 条件は持っていない。 */
  usageType?: string | null;
}
interface ScheduleRow {
  id: number; seq: number; label: string | null; triggerKind: string;
  plannedAmount: number; dueOn: string | null; eventId: number | null;
  contractForm: string | null; serviceFrom: string | null; serviceTo: string | null;
}
interface TemplateOption { templateKey: string; label: string; category: string | null }
interface StatementPreview {
  /** 清算済みの線より前の実績を載せているときの確認（止めない）。 */
  settledWarnings?: string[];
  fee: { gross_ex_tax: number; mg_topup_this_time: number; ag_offset_this_time: number;
         actual_ex_tax: number; tax_amount: number; formula_breakdown: string };
  payment: { withholdingEnabled: boolean; withholdingTax: number; netTransfer: number };
  period: string; occurredOn: string | null;
  reported: { salesInput?: number | null; quantity?: number | null };
  events: Array<{
    eventId: number; eventType: string; occurredOn: string | null; basis: number; share: number;
    usageType?: string | null; usageLabel?: string | null;
    basisNote?: string | null; ratePct?: number | null; amount?: number | null;
  }>;
  appliedVersion: { conditionNo: string | null; switched: boolean } | null;
}
interface PreviewResponse {
  templateLabel: string;
  /** 条件と実績から決まらない項目。人が入れないと発行できない。 */
  missing: Array<{ name: string; label: string }>;
  derived: string[];
}

export function ConditionEvents(
  { conditionId, currency, editable, matterId, pricingModel, deliverableOwnership, reloadKey,
    ratePpm, conditionUnitAmount, conditionQuantity, direction, workTitle, workId, kind, conditionPriceBasis, conditionUsageType,
    openForSchedule, onOpened, openOnMount, onCompose, onOpenDocument, onChanged, preset }:
  { conditionId: number; currency: string; editable: boolean;
    /**
     * 条件の算定の基礎（price_basis）。再許諾・他社販売の実績の初期の形になる：
     * list＝単価 × 数量、receipts＝受領額。空ならこれまでどおり受領額。実績ごとに変えられる。
     */
    conditionPriceBasis?: string | null;
    /** 条件の利用形態。電子（pub_digital）は算定の基礎で金額の欄の名前を変える（配信売上／受領額）。 */
    conditionUsageType?: string | null;
    /** 条件の種類。委託料・実費・手数料は業務委託の記録の流れ（EventEntryForm の ServiceEntry）を出す。 */
    kind?: string | null;
    matterId?: number | null; reloadKey?: number;
    /** 成果物の帰属先。料率の条件では報酬の呼び方がこれで決まる。 */
    deliverableOwnership?: string | null;
    /** 予定の行の「実績にする」から渡された回。この回でフォームを開く。 */
    openForSchedule?: number | null;
    /**
     * フォームを開いたときに入れておく値（許諾料の台帳の「来るはず」の行から）。
     * 利用形態・許諾先・この報告の言語。
     */
    preset?: { usageType?: string | null; outConditionId?: number | null; languages?: string[] } | null;
    onOpened?: () => void;
    /** 開いた直後に「実績を足す」を開いた状態にする（取引管理の「実績を入れる」から）。 */
    openOnMount?: boolean;
    /** 計算方式。料率・単価×数量なら実績の束から計算書を出せる。 */
    pricingModel?: string;
    /** 条件の料率（百万分率）。実績の料率の初期値になる。 */
    ratePpm?: number | null;
    /** 条件の単価と個数。自社製造・自社販売の基準価格・数量の初期値になる。 */
    conditionUnitAmount?: number | null;
    conditionQuantity?: number | null;
    /** 取得（IN）の条件か。利用形態を付けられるのはこちらだけ。 */
    direction?: string;
    /** 条件の作品。アウト条件の候補を同じ作品に寄せる。 */
    workTitle?: string | null;
    /** 条件の作品 id。自社製造・自社販売の実績で「どの当社作品の売上か」の候補を引く。 */
    workId?: number | null;
    /** 文書の画面へ、この条件と実績を選んだ状態で移る。 */
    onCompose?: (conditionIds: number[], eventIds: number[], matterId?: number | null,
                 templateKey?: string | null) => void;
    /** 決めた文書をそのまま開く。決めたあと画面に留まると次の手が分からない。 */
    onOpenDocument?: (documentId: number) => void;
    onChanged: () => void }
) {
  const [rows, setRows] = useState<EventRow[]>([]);
  const [types, setTypes] = useState<TypeOption[]>([]);
  const [usageTypes, setUsageTypes] = useState<UsageOption[]>([]);
  const [stages, setStages] = useState<StageOption[]>([]);
  const [outFound, setOutFound] = useState<OutCondition[]>([]);
  /** 許諾（OUT）の条件が世の中に何件あるか。0件の理由を言い分けるために使う。 */
  const [outTotal, setOutTotal] = useState<number | null>(null);
  const [outQuery, setOutQuery] = useState("");
  /** 実績入力の途中で許諾先（OUT）を作る欄。作ったらそのまま選んだ状態で戻る。 */
  const [creatingOut, setCreatingOut] = useState(false);
  const [outReload, setOutReload] = useState(0);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 支払が立っていて止まった操作（取り消して続ける）。 */
  const [blocked, setBlocked] = useState<{ payments: BlockingPayment[]; retry: () => Promise<void> } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [v, setV] = useState<Record<string, string>>({});
  // 実績から文書（検収書など）を作るときの状態。行を選んでテンプレートを決める。
  const [issuing, setIssuing] = useState<EventRow | null>(null);
  const [templates, setTemplates] = useState<TemplateOption[]>([]);
  const [templateKey, setTemplateKey] = useState("");
  const [issued, setIssued] = useState<{ id: number; documentNo: string } | null>(null);
  // ひな形が要求する項目のうち、条件と実績から決まらないもの。
  // これを先に見せないと、発行を押してから8項目足りないと言われる。
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [manual, setManual] = useState<Record<string, string>>({});
  // 管理者が記録を直す欄（A-041）。表の上に開く。
  const [amending, setAmending] = useState<EventRow | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const amendForm = useRef<HTMLDivElement>(null);
  // 実績と同じ理由。フォームは表の上に開くので、下の行から押すと画面の外に出る。
  const issueForm = useRef<HTMLDivElement>(null);
  // 予定の行から開いたとき、フォームが画面の外だと押しても何も起きないように見える。
  const addForm = useRef<HTMLDivElement>(null);
  /**
   * 選んだ実績。複数選んで1枚の書類にする。
   * 料率の条件なら計算書（利用形態のある実績は行ごとに算定、無ければ合算して按分）、
   * 定額なら検収書・納品書（実績が明細の行になる）。
   */
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const royalty = pricingModel === "revenue_rate" || pricingModel === "unit_rate";
  /**
   * 業績連動の報酬（利用許諾料・インセンティブ報酬）。
   *
   * この条件は計算書を出さない。算定は別（売上報告なり社内の集計なり）で行い、
   * 結果の金額を人がここへ入れて、検収書の明細に内訳として載せる。
   * 売上を入れさせて計算書へ誘導すると、二重に計算した別の額が出る。
   */
  const rewardLabel = rewardLabelFor(pricingModel, deliverableOwnership);
  /**
   * 利用形態を付けられるのは取得（IN）の料率・単価×数量の条件だけ。
   * 許諾料は作者から取った権利に対して払うものなので、実績はイン条件に載せる。
   */
  const canUse = royalty && (direction ?? "in") === "in";
  // 条件の料率を実績の初期値にする。その回だけ違う料率があれば直せる。
  const defaultRatePct = ratePpm === null || ratePpm === undefined ? "" : String(ratePpm / 10000);
  const asText = (n: number | null | undefined) =>
    n === null || n === undefined ? "" : String(n);

  /**
   * 利用形態を選んだときの初期値。
   *
   * 自社製造・自社販売の基準価格と個数は条件が持っている。条件に入れたのに
   * 実績で打ち直すのでは、条件に持たせた意味が無い。打ち直した値が条件と
   * 違っていても誰も気づかない。
   *
   * 他社販売の受領価格は相手が払う額なので、条件（作者との契約）ではなく
   * 許諾したアウト条件から入れる。選んだときに埋める。
   */
  function usageDefaults(value: string): Record<string, string> {
    const base = {
      usageType: value, outConditionId: "", grossAmount: "",
      // 他社販売は受領額に料率を掛ける形が既定。海外から売上が入ってくる取引が
      // 中心で、そこには個数が無い（再許諾と同じ計算になる）。
      // 個数建ての契約もあるので、形そのものは選べるままにしてある。
      // 条件が算定の基礎を持っていれば（単価 × 数量）、その形を初期値にする。
      // 自社製造・自社販売は 基準価格 × 個数 が既定（販売サイトからの受領額で払う契約だけ受領額を選ぶ）。
      basisKind: value === "in_house" || (conditionPriceBasis === "list" && (value === "sublicense" || value === "oem")) ? "per_unit" : "lump",
      paymentStage: "", taxIncluded: "",
      ratePct: v.ratePct || defaultRatePct
    };
    if (value === "in_house") {
      return { ...base, unitAmount: asText(conditionUnitAmount), quantity: asText(conditionQuantity) };
    }
    return { ...base, unitAmount: "", quantity: "" };
  }
  // 予定の回。実績が付いていない回だけ選べる（1つの回に実績は1件）。
  const [schedules, setSchedules] = useState<ScheduleRow[]>([]);
  const [typeByTrigger, setTypeByTrigger] = useState<Record<string, string>>({});
  // 計算書のフォーム。選んだ実績を束にして出す。
  const [stmtOpen, setStmtOpen] = useState(false);
  const [stmtPeriod, setStmtPeriod] = useState("");
  const [stmtPreview, setStmtPreview] = useState<StatementPreview | null>(null);

  // 選択より前に置く。あとに置くと、実績を選んだ瞬間に宣言前の参照で画面ごと落ちる。
  /** 文書に結びついているか。無効にした文書に付いたままの実績は空いている扱い。 */
  const isLinked = (r: EventRow) => Boolean(r.documentId) && r.documentStatus !== "void";
  const pickedIds = [...picked].filter((id) => rows.some((r) => r.id === id && r.status === "active" && !isLinked(r)));
  /**
   * 利用形態のある行は、行ごとに料率を掛けてから足す。そのとき reported に
   * 入っているのは「許諾料の合計」であって根拠ではないので、根拠の合計は
   * 行の基礎を足して出す（reported をそのまま出すと、根拠の欄に許諾料が並ぶ）。
   */
  const byUsageRows = Boolean(stmtPreview?.events.some((e) => e.usageType));
  const basisTotal = byUsageRows
    ? (stmtPreview?.events ?? []).reduce((sum, e) => sum + e.basis, 0)
    : Number(stmtPreview?.reported.salesInput ?? stmtPreview?.reported.quantity ?? 0);

  // 自社製造・自社販売の「どの当社作品の売上か」。原作の子作品（系譜）と原作そのもの。
  const [workOptions, setWorkOptions] = useState<Array<{ id: number; title: string }>>([]);
  useEffect(() => {
    if (!workId) { setWorkOptions([]); return; }
    let live = true;
    api.get<{ id: number; title: string; kind: string; children: Array<{ id: number; title: string }> }>(`/works/${workId}`)
      .then((w) => { if (live) setWorkOptions([...w.children, { id: w.id, title: `${w.title}（この条件の作品）` }]); })
      .catch(() => { if (live) setWorkOptions([]); });
    return () => { live = false; };
  }, [workId]);

  // 許諾したアウト条件を引く。作品で寄せてあるので、空欄でも候補が出る。
  useEffect(() => {
    if (!usageTypes.length) return;
    let live = true;
    // 実績の使い方を渡すと、別の取引形態の許諾は候補から外れる（選んでも登録で止まる）。
    const params = new URLSearchParams();
    if (outQuery.trim()) params.set("q", outQuery.trim());
    if (v.usageType === "sublicense" || v.usageType === "oem") params.set("usage", v.usageType);
    api.get<{ conditions: OutCondition[]; total: number }>(
      `/conditions/${conditionId}/out-candidates${params.size ? `?${params}` : ""}`)
      .then((r) => { if (live) { setOutFound(r.conditions); setOutTotal(r.total); } })
      .catch((e: ApiError) => {
        // 黙って空にしない。候補が出ない理由が読めないと、そこで手が止まる。
        if (live) { setOutFound([]); setOutTotal(null); setError(e.message); }
      });
    return () => { live = false; };
  }, [conditionId, outQuery, usageTypes.length, v.usageType, outReload, reloadKey]);

  // 束を変えたら試算し直す。保存しない。
  useEffect(() => {
    if (!stmtOpen || !pickedIds.length) { setStmtPreview(null); return; }
    let live = true;
    api.post<StatementPreview>(`/conditions/${conditionId}/royalty-preview`,
      { eventIds: pickedIds, period: stmtPeriod.trim() || null })
      .then((r) => { if (live) { setStmtPreview(r); setError(null); } })
      .catch((e: ApiError) => { if (live) { setStmtPreview(null); setError(e.message); } });
    return () => { live = false; };
  }, [stmtOpen, pickedIds.join(","), stmtPeriod]);

  function load() {
    api.get<{ events: EventRow[]; types: TypeOption[];
              usageTypes: UsageOption[]; paymentStages: StageOption[] }>(
      `/conditions/${conditionId}/events`)
      .then((r) => {
        setRows(r.events); setTypes(r.types);
        setUsageTypes(r.usageTypes ?? []); setStages(r.paymentStages ?? []);
      })
      .catch((e: ApiError) => setError(e.message));
    // 予定は「どの回の分か」を選ぶために要る。実績の欄だけ見ていると回に繋がらない。
    api.get<{ lines: ScheduleRow[]; eventTypeByTrigger: Record<string, string> }>(
      `/conditions/${conditionId}/schedules`)
      .then((r) => { setSchedules(r.lines ?? []); setTypeByTrigger(r.eventTypeByTrigger ?? {}); })
      .catch(() => { setSchedules([]); });
  }
  // 引き直しでは結果を消さない。消すと、発行した文書番号が出た直後に
  // 引き直しが走って消え、発行できたのかどうか分からなくなる。
  useEffect(() => { load(); setError(null); }, [conditionId, reloadKey]);
  useEffect(() => {
    setAdding(false); setIssuing(null); setIssued(null); setAmending(null);
    setPreview(null); setManual({});
  }, [conditionId]);
  // 記録を直せるのは管理者だけ（A-041）。役割でボタンごと出し分ける。
  useEffect(() => {
    api.get<{ user?: { role: string } }>("/me")
      .then((r) => setIsAdmin(r.user?.role === "admin")).catch(() => setIsAdmin(false));
  }, []);
  useEffect(() => {
    if (amending) amendForm.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [amending?.id]);
  // 予定の行の「実績にする」から開く。入力欄は実績の欄ひとつに寄せてある。
  useEffect(() => {
    if (!openForSchedule || !schedules.length) return;
    start(openForSchedule);
    if (preset?.usageType) {
      // 許諾料の回から開いたときは、予定の回（定期）から「役務の期間」を継がない。
      setV((cur) => ({ ...cur, ...usageDefaults(preset.usageType!),
                       eventType: preset.usageType === "sublicense" ? "sublicense_receipt" : "sales",
                       ...(preset.outConditionId ? { outConditionId: String(preset.outConditionId) } : {}),
                       ...(preset.languages?.length ? { languages: preset.languages.join("、") } : {}) }));
    }
    onOpened?.();
    addForm.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [openForSchedule, schedules.length]);
  // 取引管理の「実績を入れる」から（回の無い条件）：開いた直後に入力を開く。
  useEffect(() => {
    if (openOnMount && !openForSchedule) start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openOnMount]);

  // テンプレートは文書を作るときにしか要らないので、開くまで取りに行かない。
  useEffect(() => {
    if ((!issuing && !stmtOpen) || templates.length) return;
    api.get<{ templates: TemplateOption[] }>("/document-templates")
      .then((r) => {
        setTemplates(r.templates); setTemplateKey(r.templates[0]?.templateKey ?? "");
      })
      .catch((e: ApiError) => setError(e.message));
  }, [issuing, stmtOpen]);

  useEffect(() => {
    if (issuing) issueForm.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [issuing]);

  // ひな形を選んだ時点で、何が足りないかを出す。押してから言われるのでは遅い。
  useEffect(() => {
    if (!issuing || !templateKey) { setPreview(null); return; }
    setPreview(null); setManual({});
    api.post<PreviewResponse>("/documents/preview", {
      templateKey, conditionIds: [conditionId], manualInputs: {}
    }).then(setPreview).catch((e: ApiError) => setError(e.message));
  }, [issuing, templateKey, conditionId]);

  /**
   * 実績から文書を作る。下書き→発行→実績への紐付けをサーバ側で1本にしてある。
   * 紐付けが済んで初めて「この検収書は第N回の分」が読めるようになる。
   */
  const remaining = (preview?.missing ?? [])
    .filter((m) => !String(manual[m.name] ?? "").trim()).length;
  // プレビューが返るまでは押させない。押してから8項目足りないと言われるより、
  // 先に何が要るかを見せる。
  const filled = preview !== null && remaining === 0;

  async function issueDocument() {
    if (!issuing || !templateKey) return;
    setBusy(true); setError(null);
    try {
      const r = await api.post<{ document: { id: number; documentNo: string } }>(
        `/conditions/${conditionId}/event-documents`,
        { templateKey, eventIds: [issuing.id], matterId: matterId ?? null,
          manualInputs: manual });
      setIssued({ id: r.document.id, documentNo: r.document.documentNo });
      setIssuing(null); setPreview(null); setManual({});
      load(); onChanged();
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  const label = (value: string) => types.find((t) => t.value === value)?.label ?? value;
  const set = (k: string, value: string) => setV({ ...v, [k]: value });
  // 入力欄は「足す」を押すまで空。未定義のまま .trim() を呼ぶと画面ごと落ちる。
  const f = (k: string) => v[k] ?? "";

  const openSchedules = schedules.filter((s) => !s.eventId);
  // 業務委託（委託料・実費・手数料）は、条件の内容 → 実績 → 差分 → 次のアクション の流れで記録する。
  const serviceFlow = kind === "service" || kind === "expense" || kind === "fee" || kind === "late_interest";
  /**
   * 実績に基づいて作る決済文書。出どころは発注書だが、実績が結びつくのは
   * 検収書（業務委託）か計算書（許諾）だけ。発注書は実績を占有しない。
   */
  // 一括の利用料（許諾で定額。イラストなど）も計算書（料率は掛けず、実績の金額をそのまま払う）。
  // 業務委託の決済文書は契約の種類で決まる（請負 → 検収書、準委任 → 役務提供完了通知書）。条件から引く。
  const [typedDoc, setTypedDoc] = useState<{ label: string; templateKey: string } | null>(null);
  useEffect(() => {
    let live = true;
    api.post<{ groups: Array<{ label: string; templateKey: string }> }>("/documents/settlement-groups", { conditionIds: [conditionId] })
      .then((r) => { if (live && r.groups[0]) setTypedDoc({ label: r.groups[0].label, templateKey: r.groups[0].templateKey }); })
      .catch(() => { if (live) setTypedDoc(null); });
    return () => { live = false; };
  }, [conditionId]);
  const settlementDoc = !serviceFlow && (royalty || kind === "license") && !rewardLabel
    ? { label: "計算書", templateKey: "royalty_statement" }
    : (typedDoc && typedDoc.templateKey !== "royalty_statement" ? typedDoc : { label: "検収書", templateKey: "inspection_certificate" });
  const chosen = openSchedules.find((s) => String(s.id) === (v.scheduleId ?? ""));
  // 検収・納品の実績は検収書の行になる。そのとき出る欄が変わる。
  const inspecting = (v.eventType ?? "") === "inspection" || (v.eventType ?? "") === "delivery";
  // 定期の回か。回を選んでいなければ、種別が役務の期間なら定期とみなす。
  const periodicRound = chosen?.triggerKind === "periodic"
    || (v.eventType ?? "") === "service_period";
  // 選んだ利用形態。これで要る欄が決まる。
  const usage = usageTypes.find((u) => u.value === (v.usageType ?? "")) ?? null;
  // 自社製造・他社販売は契約によって形が違う。前金だけ定額、という契約もある。
  const lumpSum = Boolean(usage?.choosableBasis) && (v.basisKind ?? "lump") !== "per_unit";
  const usageField = (name: string) => {
    if (!usage?.fields.includes(name)) return false;
    if (!usage.choosableBasis) return true;
    // 形を選べる場合は、選んだ形で使う欄だけを出す。両方入れた行は保存できない。
    return lumpSum ? name === "grossAmount" : name !== "grossAmount";
  };
  // 欄の呼び名。再許諾の部数建て（版元の刷り部数など）は 部数・非加算部数・基準価格（本体価格）。
  const sublicense = usage?.value === "sublicense";
  const unitLabel = usage?.value === "oem" ? "受領価格（1個あたり）" : sublicense ? "基準価格（本体価格）" : "基準価格";
  const quantityLabel = usage?.value === "oem" ? "製造個数" : sublicense ? "部数" : "数量";
  const sampleLabel = sublicense ? "非加算部数" : "見本（無償分）";
  const pickedOut = outFound.find((o) => String(o.id) === (v.outConditionId ?? ""));
  /**
   * 保存する前に、その実績の許諾料を見せる。式はサーバと同じ。
   * 揃っていなければ null（数字が足りないうちは何も出さない）。
   */
  /**
   * 数字の欄を読む。桁区切りのカンマと全角の数字は直して読む。
   * 数字として読めないものは null（空欄と同じ扱い。保存する前に別途止める）。
   *
   * 以前はここだけがカンマを落としていて、保存はそのまま Number() に渡して
   * いた。「810,479」は画面の試算では 810479、保存では NaN → JSON で null に
   * なり、サーバは受領額の入っていない実績として読んで
   * 「受領価格（1個あたり）を入れてください」で止まっていた。読み方を1本にする。
   */
  const numOf = (name: string) => readNumberInput(f(name));
  /** 税込で入っているなら割り戻す。式はサーバと同じ（端数は切り捨て）。 */
  const taxIncluded = f("taxIncluded") === "included";
  // 整数どうしで割る。1.1 で割ると切りのいい額のたびに1円ずれる（サーバと同じ式）。
  const net = (amount: number) =>
    taxIncluded ? Math.floor((amount * 100) / (100 + RECEIPT_TAX_RATE_PCT)) : amount;
  const usageBasis = (() => {
    if (!usage) return null;
    if (lumpSum) {
      const gross = numOf("grossAmount");
      return gross && gross > 0 ? net(Math.round(gross)) : null;
    }
    const unit = numOf("unitAmount");
    const quantity = numOf("quantity");
    if (!unit || !quantity || unit <= 0 || quantity <= 0) return null;
    const billable = Math.max(0, quantity - (numOf("sampleQuantity") ?? 0));
    // 基準価格は自社の定価なので割り戻さない。割り戻すのは受領した額だけ。
    const price = usage.value === "oem" ? net(unit) : unit;
    return billable > 0 ? Math.round(price * billable) : null;
  })();
  const usageAmount = (() => {
    const rate = numOf("ratePct");
    if (usageBasis === null || !rate || rate <= 0) return null;
    // 丸め方はサーバと同じ（rounding.ts）。ここだけ違うと、画面に出た額と
    // 保存された額が1円ずれる。
    return roundRoyalty((usageBasis * rate) / 100);
  })();

  /**
   * 入っているのに数字として読めない欄。名前を出して止める。
   *
   * 黙って空扱いにすると、サーバから「受領価格（1個あたり）を入れてください」の
   * ような、入れたつもりの欄とは別の欄の名前が返ってくる。
   */
  const badNumberField = (() => {
    const shownFields: Array<[string, string]> = [
      ["quantity", quantityLabel],
      ["sampleQuantity", sampleLabel],
      ["unitAmount", unitLabel],
      ["grossAmount", usage ? (lumpSum ? "受領額" : "受領価格") : "報告売上・受領額"],
      ["deductions", "控除"],
      ["ratePct", "料率（%）"],
      ["amount", rewardLabel ?? "実額"]
    ];
    for (const [name, label] of shownFields) {
      if (f(name).trim() && numOf(name) === null) {
        return `${label}に数字として読めない字が入っています：${f(name).trim()}`;
      }
    }
    return "";
  })();

  /** 記録できる状態か。押せないときは、その理由をボタンの横に出す。 */
  const whyNotRecord = (() => {
    if (badNumberField) return badNumberField;
    if (usage) {
      if (usage.needsOutCondition && !f("outConditionId")) return "許諾したアウト条件を選んでください";
      // 1本の許諾で複数言語を出しているなら、報告はどの言語の分かを決める（A-061）。
      if (usage.needsOutCondition && (pickedOut?.languages?.length ?? 0) > 1 && !f("languages").trim()) {
        return `どの言語の報告かを選んでください（許諾先は ${pickedOut!.languages!.join("・")}）`;
      }
      if (usageBasis === null) {
        return lumpSum
          ? "受領額を入れてください"
          : `${unitLabel}と${quantityLabel}を入れてください${sublicense ? "（非加算部数は部数より少なく）" : ""}`;
      }
      if (usageAmount === null) return "料率を入れてください";
      return "";
    }
    return f("amount").trim() ? "" : "実額を入れてください";
  })();
  const canRecord = whyNotRecord === "";
  const plannedDiff = chosen && (v.amount ?? "").trim()
    ? Number(v.amount) - chosen.plannedAmount : null;

  /** 空のフォームの初期値。料率なら売上、定額なら検収を既定にする。 */
  function blank(): Record<string, string> {
    return {
      scheduleId: "", eventType: royalty && !rewardLabel ? "sales" : "inspection",
      occurredOn: new Date().toISOString().slice(0, 10),
      period: "", quantity: royalty && !rewardLabel ? "" : "1",
      grossAmount: "", deductions: "", amount: "", note: "",
      contractForm: "", serviceFrom: "", serviceTo: "",
      usageType: "", outConditionId: "", workId: "", unitAmount: "", ratePct: defaultRatePct,
      paymentStage: "", basisKind: "lump", taxIncluded: "",
      deliverable: "", inspectedOn: "", inspectorDept: "", inspectorName: ""
    };
  }

  function start(scheduleId?: number) {
    const next = blank();
    setV(next);
    setAdding(true); setError(null);
    if (scheduleId) applySchedule(String(scheduleId), next);
  }

  /** 回を選んだら、予定の値をそのまま入れる。ほとんどの回は予定どおりに済む。 */
  function applySchedule(id: string, base?: Record<string, string>) {
    const from = base ?? v;
    const line = schedules.find((s) => String(s.id) === id);
    if (!line) { setV({ ...from, scheduleId: "" }); return; }
    setV({
      ...from,
      scheduleId: id,
      occurredOn: line.dueOn ?? from.occurredOn ?? new Date().toISOString().slice(0, 10),
      amount: String(line.plannedAmount),
      period: line.label ?? from.period ?? "",
      eventType: typeByTrigger[line.triggerKind] ?? from.eventType ?? "inspection",
      inspectedOn: line.dueOn ?? from.inspectedOn ?? "",
      // 契約形式と役務提供期間は回が持っている。人が写し直さずに済ませる。
      contractForm: line.contractForm ?? from.contractForm ?? "",
      serviceFrom: line.serviceFrom ?? "",
      serviceTo: line.serviceTo ?? ""
    });
  }
  const pickSchedule = (id: string) => applySchedule(id);

  async function add() {
    setBusy(true); setError(null);
    try {
      /**
       * 画面に出ていない欄は送らない。
       *
       * 算定の形を「受領額 × 料率」にしても、アウト条件を選んだときに自動で
       * 入った単価は状態に残る。そのまま送るとサーバは
       * 「受領額と『個数 × 単価』の両方は入れられません」で止まる。
       * 人からは、画面に出ていない欄のせいで止まっていることが見えない。
       */
      const shown = (name: string) =>
        usage && !usageField(name) ? null : numOf(name);
      const rounded = (name: string) => {
        const value = shown(name);
        return value === null ? null : Math.round(value);
      };
      const rate = numOf("ratePct");
      const made = await api.post(`/conditions/${conditionId}/events`, {
        eventType: f("eventType"),
        occurredOn: f("occurredOn"),
        period: f("period").trim() || null,
        quantity: shown("quantity"),
        // 見本は作者に払わない分。送っていなかったので、引いたつもりの数が
        // 引かれないまま計算書に出ていた。
        sampleQuantity: shown("sampleQuantity"),
        grossAmount: rounded("grossAmount"),
        deductions: Math.round(numOf("deductions") ?? 0),
        amount: Math.round(numOf("amount") ?? 0),
        note: f("note").trim() || null,
        contractForm: f("contractForm").trim() || null,
        serviceFrom: f("serviceFrom") || null,
        serviceTo: f("serviceTo") || null,
        usageType: f("usageType") || null,
        outConditionId: f("outConditionId") ? Number(f("outConditionId")) : null,
        // この報告の言語・地域（A-061）。計算書の製品名・許諾範囲になる。
        languages: f("languages").split("、").map((x) => x.trim()).filter(Boolean),
        regions: f("regions").split("、").map((x) => x.trim()).filter(Boolean),
        // どの当社作品の売上か（A-027）。計算書の製品名になる。
        workId: f("workId") ? Number(f("workId")) : null,
        unitAmount: rounded("unitAmount"),
        // 画面は % で受け、保存は ppm（百万分率）。8% → 80000
        ratePpm: rate === null ? null : Math.round(rate * 10000),
        paymentStage: f("paymentStage") || null,
        taxIncluded: f("taxIncluded") === "included",
        scheduleId: f("scheduleId") ? Number(f("scheduleId")) : null,
        // 検収書がそのまま使う項目。空なら文書側で条件・案件から補う。
        deliverable: f("deliverable").trim() || null,
        inspectedOn: f("inspectedOn") || null,
        inspectorDept: f("inspectorDept").trim() || null,
        inspectorName: f("inspectorName").trim() || null
      });
      showSettledWarning(made);
      setAdding(false); load(); onChanged();
    } catch (e) { setError((e as ApiError).message); }
    finally { setBusy(false); }
  }

  /** 文書との結びつけを外す。二重発行の安全ガードを人が外す口。 */
  /** 決定した文書から支払を立てる。経理提出用の帳票は支払から作られる。 */
  async function createPaymentFor(row: EventRow) {
    if (!row.documentId) return;
    setBusy(true); setError(null);
    try {
      const r = await api.post<{ paymentId: number; amount: number; dueOn: string | null }>(`/documents/${row.documentId}/payment`, {});
      setNotice(`${row.documentNo ?? `#${row.documentId}`} の支払 #${r.paymentId}（${money(r.amount, currency)}${r.dueOn ? ` · 支払期日 ${r.dueOn}` : ""}）を立てました。経理提出用は「運用」の出力タブから`);
      load(); onChanged();
    } catch (e) { setError((e as ApiError).message); }
    finally { setBusy(false); }
  }

  async function unlinkEvent(row: EventRow) {
    if (!row.documentId) return;
    const why = row.documentStatus === "void"
      ? `無効にした文書 ${row.documentNo ?? `#${row.documentId}`} との結びつけを外します。`
      : `文書 ${row.documentNo ?? `#${row.documentId}`} との結びつけを外します。文書は変わりません。`
        + "\n外すと、この実績で別の文書を作れるようになります（二重発行の防止が効かなくなります）。";
    if (!confirm(why)) return;
    const run = async () => {
      setBusy(true); setError(null); setBlocked(null);
      try {
        await api.post(`/conditions/${conditionId}/events/unlink-document`, { eventIds: [row.id], documentId: row.documentId });
        load(); onChanged();
      } catch (e) {
        setError((e as ApiError).message);
        const b = blockingPaymentsOf(e);
        if (b) setBlocked({ payments: b, retry: run });
      } finally { setBusy(false); }
    };
    await run();
  }

  async function voidEvent(row: EventRow) {
    const reason = prompt(`実績 #${row.id}（${money(row.amount, currency)}）を取り消します。理由を書いてください。`);
    if (!reason?.trim()) return;
    const run = async () => {
      setBusy(true); setError(null); setBlocked(null);
      try {
        await api.post(`/conditions/${conditionId}/events/${row.id}/void`, { reason: reason.trim() });
        load(); onChanged();
      } catch (e) {
        setError((e as ApiError).message);
        const b = blockingPaymentsOf(e);
        if (b) setBlocked({ payments: b, retry: run });
      } finally { setBusy(false); }
    };
    await run();
  }

  /**
   * 管理者の修正欄に出す項目（A-041）。
   *
   * 直せるのは中身だけ。どの条件のものか・どの文書から来たか・取り消したか
   * どうかは、繋ぎ直しと取り消しの操作が持っている。
   * 金額に関わる欄は支払が立っていると保存の時点で断られる（サーバ側の判定）。
   */
  function amendFields(row: EventRow): AmendField[] {
    const list: AmendField[] = [
      { name: "occurredOn", label: "発生日", type: "date", value: row.occurredOn ?? "" },
      { name: "period", label: "期間", value: row.period ?? "", hint: "2026年上期 など" },
      { name: "quantity", label: "数量", type: "number", value: asText(row.quantity) },
      { name: "sampleQuantity", label: "見本数", type: "number", value: asText(row.sampleQuantity) },
      { name: "unitAmount", label: "単価", type: "number", value: asText(row.unitAmount) },
      { name: "grossAmount", label: "総額", type: "number", value: asText(row.grossAmount) },
      { name: "deductions", label: "控除", type: "number", value: asText(row.deductions) },
      { name: "amount", label: "実額", type: "number", value: asText(row.amount),
        hint: "総額 − 控除。総額を直したらこちらも合わせてください" },
      { name: "deliverable", label: "納品物", value: row.deliverable ?? "" },
      { name: "serviceFrom", label: "役務期間（開始）", type: "date", value: row.serviceFrom ?? "" },
      { name: "serviceTo", label: "役務期間（終了）", type: "date", value: row.serviceTo ?? "" },
      { name: "inspectedOn", label: "検収日", type: "date", value: row.inspectedOn ?? "" },
      { name: "inspectorDept", label: "検収部署", value: row.inspectorDept ?? "" },
      { name: "inspectorName", label: "検収者", value: row.inspectorName ?? "" },
      { name: "varianceNote", label: "変更の理由", value: row.varianceNote ?? "" },
      { name: "note", label: "備考", type: "textarea", value: row.note ?? "" }
    ];
    return list;
  }

  // 総額と控除を入れたら実額は決まる。入れ違いを起こさないよう先に見せる。
  const gross = Number(f("grossAmount") || 0);
  const deductions = Number(f("deductions") || 0);
  const derived = f("grossAmount").trim() ? gross - deductions : null;

  return (
    <div className="panel">
      <div className="panel-hd">
        <h2>実績</h2>
        <span className="faint">
          {rows.filter((r) => r.status === "active").length} 件
          {rows.some((r) => r.status === "void") &&
            `　（無効 ${rows.filter((r) => r.status === "void").length} 件を含む）`}
        </span>
        {editable && !adding && (
          <button className="btn btn-sm" style={{ marginLeft: "auto" }} onClick={() => start()}>実績を足す</button>
        )}
      </div>

      {adding && serviceFlow && (
        <div ref={addForm} className="panel-bd" style={{ borderBottom: "1px solid var(--line)" }}>
          <ServiceEntry conditionId={conditionId} kind={kind ?? "service"} currency={currency}
            schedules={schedules} initialScheduleId={v.scheduleId ? Number(v.scheduleId) : null}
            matterId={matterId ?? null}
            onDone={() => { setAdding(false); load(); onChanged(); }}
            onCancel={() => setAdding(false)} />
        </div>
      )}

      {adding && !serviceFlow && (
        <div ref={addForm} className="panel-bd stack" style={{ borderBottom: "1px solid var(--line)" }}>
          {/* 予定がある条件は、どの回の分かを繋がないと検収書の支払日が空になる。
              予定の行の「実績にする」も、この欄を選んだ状態でここを開く。 */}
          {openSchedules.length > 0 && (
            <div className="form-grid">
            <label className="field wide">
              <span>どの回の分か</span>
              <select value={f("scheduleId")} onChange={(e) => pickSchedule(e.target.value)}>
                <option value="">（予定と結び付けない）</option>
                {openSchedules.map((s) => (
                  <option key={s.id} value={String(s.id)}>
                    第{s.seq}回　{s.label ?? "（名前なし）"}　
                    予定 {money(s.plannedAmount, currency)}
                    {s.dueOn ? `　期日 ${s.dueOn}` : ""}
                  </option>
                ))}
              </select>
              <small className={f("scheduleId") ? "faint" : "danger"}>
                {f("scheduleId")
                  ? "発生日・金額・種類・期間・契約形式は予定から入れました。違えば直してください"
                  : "結び付けないと、検収書の支払日が空欄になります"}
              </small>
            </label>
            </div>
          )}

          <div className="form-grid">
            <label className="field">
              <span>種類</span>
              <select value={f("eventType")} onChange={(e) => set("eventType", e.target.value)}>
                {types.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
            </label>
            <label className="field">
              <span>{inspecting ? "納品日" : "発生日"}</span>
              <input type="date" value={f("occurredOn")} onChange={(e) => set("occurredOn", e.target.value)} />
            </label>
            {royalty && !rewardLabel && (
              <label className="field">
                <span>対象期間</span>
                <input value={f("period")} placeholder="2026Q2 / 2026-06"
                       onChange={(e) => set("period", e.target.value)} />
              </label>
            )}
            {/*
              * 権利の使い方。利用許諾料計算書はこれで算定の形が決まる。
              *   自社製造・自社販売 … 基準価格 × 個数 × 料率（アウト条件なし）
              *   再許諾            … 受領価格 × 料率（アウト条件あり）
              *   自社製造・他社販売 … 受領価格 × 製造個数 × 料率（アウト条件あり）
              */}
            {canUse && (
              <label className="field">
                <span>利用形態</span>
                <select value={f("usageType")}
                  onChange={(e) => setV({
                    ...v,
                    // 形を変えたら、その形で使わない欄は消す。前の形の数字が
                    // 残ったまま保存されると、紙に出ない数字が実績に残る。
                    ...usageDefaults(e.target.value)
                  })}>
                  <option value="">（計算書を出さない実績）</option>
                  {usageTypes.map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
                </select>
                {usage && <small className="faint">{usage.hint}</small>}
              </label>
            )}
            {usage?.hasStages && (
              <label className="field">
                <span>入金区分</span>
                <select value={f("paymentStage")}
                  onChange={(e) => set("paymentStage", e.target.value)}>
                  <option value="">分けない（一括）</option>
                  {stages.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
                </select>
                <small className="faint">
                  前金・後金に分かれる契約は、入金ごとに1件ずつ入れてください。
                  計算書には区分つきで2明細に出ます
                </small>
              </label>
            )}
            {usage?.choosableBasis && (
              <label className="field">
                <span>算定の形</span>
                <select value={f("basisKind")}
                  onChange={(e) => setV({
                    ...v, basisKind: e.target.value,
                    // 形を変えたら前の形の数字を消す。両方入った行は保存できない。
                    unitAmount: "", quantity: "", sampleQuantity: "", grossAmount: ""
                  })}>
                  {usage.value === "in_house" ? (
                    <>
                      <option value="per_unit">基準価格 × 個数</option>
                      <option value="lump">販売サイトからの受領額 × 料率（BOOTH など）</option>
                    </>
                  ) : (
                    <>
                      <option value="lump">受領額 × 料率（{sublicense ? "部数" : "個数"}は出さない）</option>
                      {sublicense
                        ? <option value="per_unit">（部数 − 非加算部数）× 基準価格</option>
                        : <option value="per_unit">受領価格（1個あたり）× 製造個数</option>}
                    </>
                  )}
                </select>
                <small className="faint">
                  {usage.value === "in_house"
                    ? "ふつうは 基準価格 × 個数。販売サイト（販売の委託先）から受け取った額で払う契約のときだけ下を選ぶ"
                    : sublicense
                    ? "相手（版元など）の報告が部数建てなら下を選ぶ。受け取った額で来るなら受領額のまま"
                    : "海外から売上が入ってくる取引は受領額のまま。個数建ての契約のときだけ下を選ぶ"}
                </small>
              </label>
            )}
            {usage?.value === "in_house" && (
              <label className="field">
                <span>売れた当社作品</span>
                <select value={f("workId")} onChange={(e) => set("workId", e.target.value)}>
                  <option value="">{workOptions.length > 1 ? "（選んでください）" : "（原作の作品名で出す）"}</option>
                  {workOptions.map((w) => <option key={w.id} value={w.id}>{w.title}</option>)}
                </select>
                <small className="faint">
                  計算書の製品名になる。原作から作った作品が1つなら空でもその名前が出る
                </small>
              </label>
            )}
            {usage?.needsOutCondition && (
              <label className="field" style={{ gridColumn: "1 / -1" }}>
                <span>許諾したアウト条件</span>
                <input value={outQuery} placeholder={`${workTitle ?? "作品"} の許諾を相手先名などで探す`}
                  onChange={(e) => setOutQuery(e.target.value)} />
                {!outFound.length && (
                  <small className="danger" style={{ marginTop: 4 }}>
                    {outTotal === 0
                      ? "許諾（OUT）の条件がまだ1件もありません。下の「＋ この場で許諾先を作る」で作れます"
                      : outQuery.trim()
                      ? `「${outQuery.trim()}」に当たる許諾がありません（許諾は全部で ${outTotal ?? "?"} 件）。言葉を変えるか、空にして一覧から選んでください`
                      : "候補を読み込んでいます"}
                  </small>
                )}
                <select value={f("outConditionId")} style={{ marginTop: 4 }}
                  onChange={(e) => {
                    const chosenOut = outFound.find((o) => String(o.id) === e.target.value);
                    // 受領価格は許諾したアウト条件が決めている。単価を持つ
                    // 条件なら入れておく（打ち直した値が契約と違っても気づけない）。
                    const price = usage?.value === "oem" && !lumpSum
                      && chosenOut?.pricingModel === "unit_rate"
                      ? asText(chosenOut.unitAmount) : null;
                    setV({ ...v, outConditionId: e.target.value, languages: "", regions: "",
                           ...(price ? { unitAmount: price } : {}) });
                  }}>
                  <option value="">（選んでください）</option>
                  {outFound.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.conditionNo ?? `#${o.id}`}　{o.partyName ?? "—"}　{o.name}
                    </option>
                  ))}
                </select>
                {pickedOut && ((pickedOut.languages?.length ?? 0) > 1 || (pickedOut.regions?.length ?? 0) > 1) && (
                  <ScopeChoice out={pickedOut} languages={f("languages")} regions={f("regions")}
                    onChange={(k, value) => setV((cur) => ({ ...cur, [k]: value }))} />
                )}
                {pickedOut?.scopes
                  ? <small className="faint">許諾範囲：{pickedOut.scopes}（計算書には、この報告の言語・地域があればそれを出します）</small>
                  : outFound.length
                  ? <small className="faint">
                      {workTitle ? `${workTitle} の許諾を上に出しています。` : ""}
                      {outFound.length} 件（ほかの作品の許諾も選べます）。
                      無ければ下の「＋ この場で許諾先を作る」で作れます
                    </small>
                  : null}
              </label>
            )}
            {usage?.needsOutCondition && (
              <div style={{ gridColumn: "1 / -1" }}>
                {creatingOut ? (
                  <OutConditionForm
                    preset={{ usageType: usage.value, currency,
                              ...(workId ? { workId: String(workId) } : {}) }}
                    presetLabels={{ workId: workTitle ?? null }}
                    onDone={(created) => {
                      setCreatingOut(false);
                      setOutQuery("");
                      setOutReload((n) => n + 1);
                      setV((cur) => ({ ...cur, outConditionId: String(created.id) }));
                    }}
                    onCancel={() => setCreatingOut(false)} />
                ) : (
                  <button type="button" className="btn btn-sm" onClick={() => setCreatingOut(true)}>
                    ＋ この場で許諾先を作る
                  </button>
                )}
              </div>
            )}
            {/*
              * 受領元が海外なら税込、国内なら税別で報告が来る。許諾料は税別に
              * 料率を掛けて出すので、税込のまま掛けると 10% 多く払う。
              * 入っている額はそのまま残し、算定のときに割り戻す。
              */}
            {usage && (usage.value === "oem" || (sublicense && lumpSum)) && (
              <label className="field">
                <span>受領額の税</span>
                <select value={f("taxIncluded")}
                  onChange={(e) => set("taxIncluded", e.target.value)}>
                  <option value="">税別（国内からの受領）</option>
                  <option value="included">税込（海外からの受領）</option>
                </select>
                <small className="faint">
                  税込なら {TAX_DIVISOR} で割り戻してから料率を掛けます。
                  入れた額はそのまま記録に残ります
                </small>
              </label>
            )}
            {usageField("unitAmount") && (
              <label className="field">
                <span>{unitLabel}</span>
                <input inputMode="numeric" value={f("unitAmount")}
                  onChange={(e) => set("unitAmount", e.target.value)} />
                <small className="faint">税抜・{currency}</small>
              </label>
            )}
            {(!usage || usageField("quantity")) && (
              <label className="field">
                <span>{quantityLabel}</span>
                <input inputMode="numeric" value={f("quantity")} onChange={(e) => set("quantity", e.target.value)} />
                {inspecting && !usage && (
                  <small className="faint">検収書の「今回数量」に出ます。1回分なら 1</small>
                )}
              </label>
            )}
            {usageField("sampleQuantity") && (
              <label className="field">
                <span>{sampleLabel}</span>
                <input inputMode="numeric" value={f("sampleQuantity")}
                  onChange={(e) => set("sampleQuantity", e.target.value)} />
                <small className="faint">{sublicense ? "献本・見本など。部数から引いた数に基準価格と料率が掛かります" : "引いた数に料率が掛かります"}</small>
              </label>
            )}
            {usage && (
              <label className="field">
                <span>料率（%）</span>
                <input inputMode="numeric" value={f("ratePct")}
                  onChange={(e) => set("ratePct", e.target.value)} />
                <small className="faint">
                  {defaultRatePct
                    ? `イン条件の料率 ${defaultRatePct}% を入れています。特約の回だけ直してください`
                    : "イン条件に料率がありません。ここに入れるか、条件の料率を直してください"}
                </small>
              </label>
            )}
            <label className="field">
              <span>契約形式</span>
              <input list="contract-forms-event" value={f("contractForm")}
                     placeholder={chosen?.contractForm ?? "条件に合わせる"}
                     onChange={(e) => set("contractForm", e.target.value)} />
              <datalist id="contract-forms-event">
                {CONTRACT_FORMS.map((x) => <option key={x} value={x} />)}
              </datalist>
              <small className="faint">
                空なら予定の回・条件のものを使います。検収書の「契約種別」に出ます
              </small>
            </label>
            {/* 役務提供期間は定期払いの回のためのもの。毎月の顧問料は
                「何月分か」が金額と同じくらい大事で、名前の文字列だけでは
                締めのずれを確かめられない。 */}
            {(periodicRound || f("serviceFrom") || f("serviceTo")) && (
              <label className="field">
                <span>役務提供期間</span>
                <div className="row" style={{ gap: 5, flexWrap: "nowrap" }}>
                  <input type="date" value={f("serviceFrom")}
                         aria-label="役務提供期間の開始"
                         onChange={(e) => set("serviceFrom", e.target.value)} />
                  <span className="faint">〜</span>
                  <input type="date" value={f("serviceTo")}
                         aria-label="役務提供期間の終了"
                         onChange={(e) => set("serviceTo", e.target.value)} />
                </div>
                <small className="faint">終了日がその回の締め日です</small>
              </label>
            )}
            {usageField("grossAmount") && (
              <label className="field">
                <span>{lumpSum ? "受領額" : "受領価格"}</span>
                <input inputMode="numeric" value={f("grossAmount")}
                  onChange={(e) => set("grossAmount", e.target.value)} />
                <small className="faint">
                  相手から受け取った額（税抜・{currency}）。これに料率が掛かります
                </small>
              </label>
            )}
            {royalty && !rewardLabel && !usage && (
              <>
                <label className="field">
                  <span>{conditionUsageType === "pub_digital" && conditionPriceBasis === "receipts" ? "受領額（再許諾先・配信事業者から受け取った額・円）"
                    : conditionUsageType === "pub_digital" && conditionPriceBasis === "list" ? "配信売上（配信価格 × ダウンロード数・円）"
                    : "報告売上・受領額（円）"}</span>
                  <input inputMode="numeric" value={f("grossAmount")}
                         onChange={(e) => set("grossAmount", e.target.value)} />
                  <small className="faint">
                    料率の条件では、ここが計算書の根拠になる。外貨は当社着金時のレートで円に直した額を入れる。ロイヤリティの額は計算書で計算する
                  </small>
                </label>
                <label className="field">
                  <span>控除</span>
                  <input inputMode="numeric" value={f("deductions")}
                         onChange={(e) => set("deductions", e.target.value)} />
                </label>
              </>
            )}
            {usage && (
              <div className="note" style={{ gridColumn: "1 / -1" }}>
                {/* 紙に出る方式名をそのまま見せる。仕様の固定文言を出していたので、
                    「受領額 × 料率」を選んでも「× 製造個数」と書かれていた。 */}
                {methodLabelOf({
                  usageType: usage.value as UsageType,
                  basisKind: lumpSum ? "lump" : "per_unit",
                  paymentStage: (f("paymentStage") || null) as PaymentStage | null
                })}
                {pickedOut?.workTitle && `　製品名：${pickedOut.workTitle}`}
                {!pickedOut && workTitle && `　製品名：${workTitle}`}
                {pickedOut?.scopes && `　許諾範囲：${pickedOut.scopes}`}
              </div>
            )}
            {/* 利用形態のある実績は、実額を人が入れない。基礎 × 料率がそのまま
                作者に払う額なので、入れさせると紙と食い違う。ここには出る額を見せる。 */}
            {usage ? (
              <div className="field" style={{ gridColumn: "1 / -1" }}>
                <span>この実績の許諾料</span>
                <div className="num" style={{ fontSize: "1.15em", padding: "4px 0" }}>
                  {usageAmount === null
                    ? <span className="faint">数字が揃うと出ます</span>
                    : <b>{money(usageAmount, currency)}</b>}
                  {usageAmount !== null && (
                    <span className="faint" style={{ marginLeft: 8 }}>
                      {taxIncluded ? `税込 ÷ ${TAX_DIVISOR} → ` : ""}
                      {money(usageBasis ?? 0, currency)} × {f("ratePct")}%
                    </span>
                  )}
                </div>
                <small className="faint">保存するときにサーバでも計算し直します</small>
              </div>
            ) : (
            <label className="field">
              <span>{rewardLabel ?? "実額"}</span>
              <input inputMode="numeric" value={f("amount")} onChange={(e) => set("amount", e.target.value)} />
              {rewardLabel && (
                <small className="faint">
                  別で算定した結果を入れます。ここに入れた額がそのまま検収書の明細になります
                </small>
              )}
              {derived !== null && (
                <small className={String(derived) === f("amount").trim() ? "faint" : "danger"}>
                  総額 − 控除 = {money(derived, currency)}
                </small>
              )}
              {plannedDiff !== null && plannedDiff !== 0 && (
                <small className="danger">予定と差 {money(plannedDiff, currency)}</small>
              )}
            </label>
            )}
          </div>

          {/* 検収書がそのまま使う項目。ここに入れておけば文書を作るとき人が入れずに済む。 */}
          {inspecting && (
            <div className="stack" style={{ gap: 6 }}>
              <div className="faint">検収書に載る項目（入れておくと文書を作るときに入力が要りません）</div>
              <div className="form-grid">
                <label className="field wide">
                  <span>成果物・業務内容</span>
                  <input value={f("deliverable")} placeholder="空なら条件の名前を使います"
                         onChange={(e) => set("deliverable", e.target.value)} />
                </label>
                <label className="field">
                  <span>検収日</span>
                  <input type="date" value={f("inspectedOn")}
                         onChange={(e) => set("inspectedOn", e.target.value)} />
                  <small className="faint">空なら納品日を使います</small>
                </label>
                <label className="field">
                  <span>検収者の部署</span>
                  <input value={f("inspectorDept")} placeholder="空なら案件の担当者から"
                         onChange={(e) => set("inspectorDept", e.target.value)} />
                </label>
                <label className="field">
                  <span>検収者の氏名</span>
                  <input value={f("inspectorName")} placeholder="空なら案件の担当者から"
                         onChange={(e) => set("inspectorName", e.target.value)} />
                </label>
              </div>
            </div>
          )}

          <div className="form-grid">
            <label className="field wide">
              <span>{rewardLabel ? "算定根拠" : "備考"}</span>
              <input value={f("note")} onChange={(e) => set("note", e.target.value)} />
              {rewardLabel && (
                <small className="faint">
                  検収書の明細に、料率と一緒にそのまま出ます（例: 上代1,500円 × 1,000部 × 8%）
                </small>
              )}
            </label>
          </div>
          {blocked
            ? <PaymentBlock payments={blocked.payments} message={error} onCanceled={() => blocked.retry()} />
            : error && <div className="alert">{error}</div>}
      {notice && <div className="note ok">{notice}</div>}
          <div className="row">
            {/*
              * 押せない理由は必ず出す。利用形態のある実績は実額の欄が無い
              * （基礎 × 料率で出す）のに、実額が空だと押せないままだった。
              * 欄を消したのに、それを見ている判定を残していたので、押しても
              * 何も起きない画面になっていた。
              */}
            <button className="btn primary" disabled={busy || !canRecord}
                    onClick={() => void add()}>{busy ? "保存中…" : "記録する"}</button>
            {!canRecord && !busy && <span className="faint">{whyNotRecord}</span>}
            <button className="btn" disabled={busy} onClick={() => setAdding(false)}>やめる</button>
          </div>
        </div>
      )}

      {!adding && error && <div className="panel-bd"><div className="alert">{error}</div></div>}

      {issued && (
        <div className="panel-bd">
          <div className="note ok done-note">
            <div className="row">
              <b>決定しました</b>
              <span className="code">{issued.documentNo}</span>
              <span className="faint">実績に結び付けました</span>
            </div>
            <div className="row">
              {onOpenDocument && (
                <button className="btn primary btn-sm"
                        onClick={() => { const id = issued.id; setIssued(null); onOpenDocument(id); }}>
                  この文書を開く
                </button>
              )}
              <button className="btn btn-sm" onClick={() => setIssued(null)}>閉じる</button>
            </div>
          </div>
        </div>
      )}

      {issuing && (
        <div ref={issueForm} className="panel-bd stack"
             style={{ borderBottom: "1px solid var(--line)" }}>
          <div className="row">
            <b>{label(issuing.eventType)}の実績から文書を作る</b>
            <span className="faint">
              {issuing.occurredOn ?? "—"}　{money(issuing.amount, currency)}
            </span>
          </div>
          <label className="field">
            <span>ひな形</span>
            <select value={templateKey} onChange={(e) => setTemplateKey(e.target.value)}>
              {templates.map((t) => (
                <option key={t.templateKey} value={t.templateKey}>
                  {t.category ? `${t.category}／${t.label}` : t.label}
                </option>
              ))}
            </select>
            <span className="faint">検収なら検収書、納品なら納品書</span>
          </label>

          {preview && preview.missing.length > 0 && (
            <div className="stack" style={{ gap: 8 }}>
              <div className="note warn">
                このひな形は、条件と実績から決まらない項目を {preview.missing.length} つ要求します。
                埋めないと決定できません。
              </div>
              <div className="form-grid">
                {preview.missing.map((m) => (
                  <label key={m.name} className="field">
                    <span>{m.label}</span>
                    <input value={manual[m.name] ?? ""}
                           onChange={(e) =>
                             setManual((prev) => ({ ...prev, [m.name]: e.target.value }))} />
                  </label>
                ))}
              </div>
            </div>
          )}

          <div className="row">
            <button className="btn primary btn-sm" disabled={busy || !templateKey || !filled}
                    onClick={() => void issueDocument()}>作って決定する</button>
            <button className="btn btn-sm" onClick={() => { setIssuing(null); setPreview(null); }}>
              やめる
            </button>
            <span className="faint">
              {preview
                ? filled
                  ? `${preview.derived.length}項目を条件から自動で埋めます。決定すると番号が振られ、あとから中身は変えられません`
                  : `未入力 ${remaining} 件`
                : "ひな形の中身を確かめています…"}
            </span>
          </div>
        </div>
      )}

      {/* 選んだ実績から書類を作る。料率なら計算書、定額なら検収書・納品書。
          業績連動の業務委託は金額がもう決まっているので計算書には行かない。
          報酬計算書のひな形は作らず、検収書の明細に内訳として載せる。 */}
      {editable && rows.some((r) => r.status === "active" && !isLinked(r)) && (
        <div className="panel-bd row" style={{ borderBottom: "1px solid var(--line)", gap: 8 }}>
          <span className="faint">
            {pickedIds.length ? `${pickedIds.length} 件を選択中` : "左の四角で実績を選ぶと、まとめて1枚の書類にできます"}
          </span>
          {royalty && !rewardLabel && direction !== "out" && isGameUsage(conditionUsageType) && workId ? (
            // ボードゲームの許諾料の計算書は、作品のページの「許諾料の計算書」で作る（入口は 1 つ）。
            <button className="btn btn-sm primary" onClick={() => openWorkRoyalty(workId)}>
              許諾料の計算書を作る（作品のページへ）
            </button>
          ) : royalty && !rewardLabel ? (
            <button className="btn btn-sm primary" disabled={!pickedIds.length || stmtOpen}
                    onClick={() => setStmtOpen(true)}>
              選んだ {pickedIds.length} 件で計算書を作る
            </button>
          ) : (
            <button className="btn btn-sm primary" disabled={!pickedIds.length}
                    onClick={() => onCompose?.([conditionId], pickedIds, matterId ?? null, settlementDoc.templateKey)}>
              選んだ {pickedIds.length} 件で{settlementDoc.label}を作る
            </button>
          )}
          {rewardLabel && (
            <span className="faint">{rewardLabel}は検収書の明細に内訳として出ます（計算書は作りません）</span>
          )}
          {pickedIds.length > 0 && (
            <button className="linky" onClick={() => setPicked(new Set())}>選択を外す</button>
          )}
        </div>
      )}

      {stmtOpen && (
        <div className="panel-bd stack" style={{ borderBottom: "1px solid var(--line)" }}>
          <div className="row">
            <b>選んだ実績の試算</b>
            <span className="faint">
              {rows.some((r) => picked.has(r.id) && r.usageType)
                ? "明細は実績1件が1行。行ごとに 基礎 × 料率 を出して足す（MG・AG は合計にだけ効く）"
                : "根拠（報告売上・数量）を合算して1回だけ計算し、明細は実績1件が1行。額は根拠の比で按分"}
            </span>
          </div>
          {/* ひな形は文書作成フォームで選ぶ。ここで選ばせると同じことを2回聞く。 */}
          <div className="form-grid">
            <label className="field">
              <span>対象期間</span>
              <input value={stmtPeriod} placeholder={stmtPreview?.period ?? "実績から導く"}
                     onChange={(e) => setStmtPeriod(e.target.value)} />
              <small className="faint">空なら実績の期間（揃っていなければ最古〜最新）</small>
            </label>
          </div>
          {stmtPreview && <SettledNotes warnings={stmtPreview.settledWarnings} />}
          {stmtPreview && (
            <table>
              <tbody>
                {stmtPreview.events.map((e) => (
                  <tr key={e.eventId}>
                    <td className="code">{e.occurredOn ?? "—"}</td>
                    <td>{e.usageLabel ?? label(e.eventType)}</td>
                    <td className="num">{money(e.basis, currency)}</td>
                    <td className="faint">
                      {/* 行ごとに料率が違いうる。比だけ出すと、その行がどう出たか読めない。 */}
                      {e.ratePct ? `× ${e.ratePct}% = ${money(e.amount ?? 0, currency)}`
                                 : `${Math.round(e.share * 1000) / 10}%`}
                      {e.basisNote ? `　${e.basisNote}` : ""}
                    </td>
                  </tr>
                ))}
                <tr><td><b>根拠の合計</b></td><td></td>
                    <td className="num"><b>{money(basisTotal, currency)}</b></td>
                    <td className="faint">期間 {stmtPreview.period}{stmtPreview.appliedVersion?.switched ? `／${stmtPreview.appliedVersion.conditionNo} の版で計算` : ""}</td></tr>
                <tr><td>グロス</td><td></td><td className="num">{money(stmtPreview.fee.gross_ex_tax, currency)}</td>
                    <td className="faint">
                      {/* 行ごとに料率を掛けたあとは、合計に条件の料率をもう一度
                          掛けない。その場合の「◯ × 100%」は式として意味が無い。 */}
                      {byUsageRows ? "行ごとの許諾料の合計" : stmtPreview.fee.formula_breakdown}
                    </td></tr>
                <tr><td>MG 上乗せ／AG 相殺</td><td></td>
                    <td className="num">{money(stmtPreview.fee.mg_topup_this_time, currency)}／−{money(stmtPreview.fee.ag_offset_this_time, currency)}</td>
                    <td className="faint">明細には割らず、合計にだけ効く</td></tr>
                <tr><td><b>税抜実額</b></td><td></td><td className="num"><b>{money(stmtPreview.fee.actual_ex_tax, currency)}</b></td>
                    <td className="faint">消費税 {money(stmtPreview.fee.tax_amount, currency)}
                      {stmtPreview.payment.withholdingEnabled ? `／源泉 ${money(stmtPreview.payment.withholdingTax, currency)}` : ""}</td></tr>
              </tbody>
            </table>
          )}
          {/*
            * ここで決定せず、文書作成フォームへ渡す。
            *
            * 計算書は本文の項目が多く（入金企業・入金通貨・レート・カテゴリーなど）、
            * 条件と実績だけでは埋まらない。ここで決定していたので、空欄のまま
            * 番号の振られた紙が出ていた。決定したあとは中身を直せない。
            *
            * 定額の書類はもともとフォームを通っている。いちばん補完が要る
            * 計算書だけが素通りしていた。
            */}
          <div className="row">
            <button className="btn primary btn-sm"
                    disabled={!stmtPreview || !onCompose}
                    onClick={() => onCompose?.([conditionId], pickedIds, matterId ?? null,
                                              "royalty_statement")}>
              この内容で文書を作る
            </button>
            <button className="btn btn-sm" onClick={() => { setStmtOpen(false); setStmtPreview(null); }}>やめる</button>
            <span className="faint">
              文書作成フォームへ移ります。空欄を埋めて内容を確かめてから決定してください
            </span>
          </div>
        </div>
      )}

      {amending && (
        <div ref={amendForm} className="panel-bd">
          <AmendPanel
            title={`実績 #${amending.id}（${label(amending.eventType)}）を直す`}
            path={`/conditions/${conditionId}/events/${amending.id}`}
            fields={amendFields(amending)}
            targetType="condition" targetId={conditionId}
            actionPrefix="condition.event_amend"
            detailMatch={{ key: "eventId", value: amending.id }}
            note={"金額・数量に関わる欄は、この実績に支払が立っていると直せません"
              + "（先にその支払を取り消してください）。日付・備考はそのまま直せます。"}
            onDone={() => { setAmending(null); load(); onChanged(); }}
            onCancel={() => setAmending(null)} />
        </div>
      )}

      <div className="tablewrap">
        <table>
          <thead><tr>
            <th></th><th>発生日</th><th>種類</th><th>期間</th>
            {canUse && <th>利用形態 ／ 許諾先</th>}
            <th className="num">数量</th>
            <th className="num">実額</th><th>出どころ</th><th>{settlementDoc.label}</th><th></th>
          </tr></thead>
          <tbody>
            {rows.map((row) => {
              const voided = row.status === "void";
              return (
                <tr key={row.id} style={voided ? { opacity: 0.6 } : undefined}>
                  <td>
                    {editable && !voided && !row.documentId && (
                      <input type="checkbox" checked={picked.has(row.id)} aria-label={`実績 ${row.occurredOn ?? row.id} を選ぶ`}
                             onChange={(e) => setPicked((prev) => {
                               const next = new Set(prev);
                               if (e.target.checked) next.add(row.id); else next.delete(row.id);
                               return next;
                             })} />
                    )}
                  </td>
                  <td className="code">{row.occurredOn ?? "—"}</td>
                  <td>{label(row.eventType)}
                    {/* 文書・条件と同じ「無効」に揃える（DB もどれも void）。 */}
                    {voided && <StatusTag kind="event" value="void" />}</td>
                  <td className="faint">
                    {row.period ?? "—"}
                    {/* どの回に繋がっているか。繋がっていない実績は検収書の支払日が空になる。 */}
                    {row.scheduleId
                      ? <div className="tag">{row.scheduleLabel ?? "予定あり"}</div>
                      : null}
                  </td>
                  {canUse && (
                    <td>
                      {row.usageLabel ?? <span className="faint">—</span>}
                      {row.paymentStageLabel && (
                        <span className="tag" style={{ marginLeft: 5 }}>{row.paymentStageLabel}</span>
                      )}
                      {row.outConditionNo && (
                        <div className="faint">{row.outConditionNo}　{row.outConditionName}</div>
                      )}
                      {[...(row.languages ?? []), ...(row.regions ?? [])].length > 0 && (
                        <span className="tag accent">{[...(row.languages ?? []), ...(row.regions ?? [])].join("・")}</span>
                      )}
                      {row.ratePpm !== null && row.ratePpm !== undefined && (
                        <div className="faint">
                          {row.unitAmount ? `${money(row.unitAmount, currency)} × ` : ""}
                          料率 {row.ratePpm / 10000}%
                        </div>
                      )}
                    </td>
                  )}
                  <td className="num">{row.quantity ?? "—"}</td>
                  <td className="num" style={voided ? { textDecoration: "line-through" } : undefined}>
                    {money(row.amount, currency)}
                    {row.deductions ? <div className="faint">控除 {money(row.deductions, currency)}</div> : null}
                  </td>
                  {/* 出どころ：この実績が応える発注（発注書の番号）。誰が記録したかは補足。 */}
                  <td className="faint" style={{ whiteSpace: "nowrap" }}>
                    {row.orderNo
                      ? <>発注 <span className="code">{row.orderNo}</span></>
                      : <span title="この条件の系列に決定済みの発注書が無い">発注書なし</span>}
                    {row.createdBy && <div className="faint" style={{ fontSize: 10.5 }}>記録 {row.createdBy}</div>}
                  </td>
                  {/* 決済文書：この実績に基づいて作った検収書／計算書。支払はここから起こる。 */}
                  <td className="faint" style={{ whiteSpace: "nowrap" }}>
                    {row.documentNo
                      ? <>{onOpenDocument && row.documentId
                            ? <button className="linky code" title="文書のページを開く（決定した文書はそこで見る・送る・無効にする）"
                                      onClick={() => onOpenDocument(row.documentId!)}>{row.documentNo}</button>
                            : <span className="code">{row.documentNo}</span>}
                          {row.documentStatus === "void"
                            ? <span className="tag danger" style={{ marginLeft: 4 }}>無効</span>
                            : <span className="tag ok" style={{ marginLeft: 4 }}>作成済</span>}
                          {/* 文書は出たのに支払が立っていない、に気づけるように。経理提出は支払から作る。 */}
                          {row.documentStatus === "issued" && (row.paymentNo || row.paymentId
                            ? <span className="tag ok" style={{ marginLeft: 4 }} title={row.paymentStatus ?? ""}>支払 {row.paymentNo ?? `#${row.paymentId}`}</span>
                            : <>
                                <span className="tag warn" style={{ marginLeft: 4 }}>支払なし</span>
                                {editable && !voided && row.documentId && (
                                  <button className="btn btn-sm" style={{ marginLeft: 4 }} disabled={busy}
                                          title="この文書から支払を立てる（経理提出用の帳票は支払から作る）"
                                          onClick={() => void createPaymentFor(row)}>支払を立てる</button>
                                )}
                              </>)}
                          {/* 結びつけを外す。無効にした文書から作り直すときや、取り違えたとき。 */}
                          {editable && !voided && (
                            <button className="linky" style={{ marginLeft: 6 }} disabled={busy}
                                    title={`この${settlementDoc.label}との結びつけを外す。文書そのものは変わらない`}
                                    onClick={() => void unlinkEvent(row)}>外す</button>
                          )}
                        </>
                      : voided ? "—"
                      : editable
                        ? <button className="btn btn-sm primary" style={{ whiteSpace: "nowrap" }} disabled={busy}
                                  title={`この実績に基づいて${settlementDoc.label}を作る（文書の画面へ、条件と実績を選んだ状態で移る）`}
                                  onClick={() => {
                                    // 作成のフォームは「文書」画面に1本化してある。
                                    // ここからはその画面へ、条件と実績を選んだ状態で移る。
                                    if (onCompose) onCompose([conditionId], [row.id], matterId ?? null, settlementDoc.templateKey);
                                    else {
                                      // この画面で作る（予備の経路）。ひな形の既定は、条件の契約の種類に合うもの。
                                      if (templates.some((t) => t.templateKey === settlementDoc.templateKey)) setTemplateKey(settlementDoc.templateKey);
                                      setIssuing(row); setIssued(null);
                                    }
                                  }}>
                            {settlementDoc.label}を作る
                          </button>
                        : "未作成"}
                  </td>
                  <td style={{ whiteSpace: "nowrap" }}>
                    {/* 管理者は取り消さずに中身を直せる（A-041）。文書に繋がった実績でも、
                        日付・備考は直せるのでここに出す。 */}
                    {isAdmin && !voided && (
                      <button className="btn btn-sm" style={{ marginRight: 4 }} disabled={busy}
                              title="この実績の中身を直す（理由と前後の値を監査に残します）"
                              onClick={() => setAmending(amending?.id === row.id ? null : row)}>
                        修正
                      </button>
                    )}
                    {editable && !voided && !isLinked(row) && (
                      <button className="btn btn-sm" disabled={busy}
                              onClick={() => void voidEvent(row)}>取り消す</button>
                    )}
                  </td>
                </tr>
              );
            })}
            {!rows.length && (
              <tr><td colSpan={9} className="faint">
                実績がありません。製造数・売上・検収などをここに記録します。
              </td></tr>
            )}
          </tbody>
        </table>
      </div>

      {rows.some((r) => r.note || r.varianceNote) && (
        <div className="panel-bd">
          {rows.filter((r) => r.note || r.varianceNote).map((r) => (
            <div key={r.id} className="faint">
              #{r.id}：{r.note}
              {/* 予定との差分（A-030）。理由と次のアクションを実績のそばに出す。 */}
              {r.varianceNote && (
                <> <span className="tag warn">変更</span> {r.varianceNote}
                  {r.followUp === "wait" && `（不足分を待つ${r.followUpDueOn ? `：${r.followUpDueOn} まで` : ""}）`}
                  {r.followUp === "settle_short" && "（不足のまま終了・減額）"}
                  {r.followUp === "as_is" && "（意図どおり）"}
                  {r.expectedAmount !== null && `　予定 ${money(r.expectedAmount, currency)} → 実績 ${money(r.amount, currency)}`}
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * この報告の言語・地域（A-061）。1本の許諾で英語・フランス語を出していて、
 * 報告が言語ごとに来るとき、どの言語の分かを選ぶ。地域も同じ（2つ以上あるときだけ出す）。
 * 値は「、」で繋いだ表示名。
 */
function ScopeChoice(
  { out, languages, regions, onChange }: {
    out: { languages?: string[]; regions?: string[] };
    languages: string; regions: string;
    onChange: (key: "languages" | "regions", value: string) => void;
  }
) {
  const row = (key: "languages" | "regions", label: string, all: string[], value: string) => {
    const picked = value.split("、").filter(Boolean);
    const toggle = (x: string) => onChange(key, (picked.includes(x) ? picked.filter((y) => y !== x) : [...picked, x])
      .sort((a, b) => all.indexOf(a) - all.indexOf(b)).join("、"));
    return (
      <span className="row" style={{ gap: 6, marginTop: 4 }}>
        <span className="faint">{label}</span>
        {all.map((x) => (
          <label key={x} className="row" style={{ gap: 3 }}>
            <input type="checkbox" checked={picked.includes(x)} onChange={() => toggle(x)} />{x}
          </label>
        ))}
      </span>
    );
  };
  return (
    <span className="stack" style={{ gap: 0 }}>
      {(out.languages?.length ?? 0) > 1 && row("languages", "この報告の言語", out.languages!, languages)}
      {(out.regions?.length ?? 0) > 1 && row("regions", "この報告の地域（任意）", out.regions!, regions)}
    </span>
  );
}
