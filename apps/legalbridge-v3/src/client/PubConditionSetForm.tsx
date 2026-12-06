import { useEffect, useState } from "react";
import { DIGITAL_BASIS_OPTIONS, digitalBasisCheck, isDigitalBasis } from "../server/conditions/digital-basis.js";
import { api } from "./api.js";
import { parseLanguages, parseRegions } from "../server/core/rights-scope.js";
import { DIGITAL_CYCLES, DIGITAL_CYCLE_DEFAULTS, PAY_DAYS, digitalPaymentTerms, payDayLabel, payScheduleText, type DigitalCycle, type PayDay } from "../server/conditions/pub-digital-cycle.js";
import { CreateForm } from "./CreateForm.js";
import { searchParties } from "./SearchSelect.js";
import { PublisherSelect } from "./PublisherSelect.js";
import { conditionNameFor } from "../server/conditions/naming.js";
import { SUBLICENSE_KINDS, sublicenseKindLabel } from "../server/core/condition-usage.js";
import { hasLump } from "../server/documents/pub-lump.js";
import { EMPTY_LUMP, LumpFeeFields, lumpDraftPayload, lumpDraftProblem, lumpDraftSummary, type LumpDraft } from "./LumpFeeFields.js";

/**
 * 出版の条件を作品1点ぶん登録する（紙・電子）。
 *
 * 出版条件書は作品1点＝条件2本（媒体＝紙／電子）を1行に畳んで出す。
 * 2本を条件登録で別々に作ると、片方の媒体を入れ忘れる・作品や相手先が
 * 食い違う、が起きる。ここは1画面で受けて、サーバが1トランザクションで
 * 2本作る（POST /conditions/publishing-set）。
 *
 * 電子の料率を空にすれば紙だけ（条件書の電子欄は「—」）。
 *
 * 再許諾（A-033。翻訳版・子会社の版元・電子書籍の配信事業者など）もここで一緒に作る。紙・電子で率が違うので
 * 別々の欄。相手先が決まる前に決めるので、再許諾先は空でよい。
 */

interface Agreement {
  id: number; agreementNo: string | null; title: string;
  counterparty: { id: number; name: string } | null;
}

const text = (v: unknown) => { const s = String(v ?? "").trim(); return s || undefined; };
const int = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n ? n : undefined; };
const rate = (v: unknown) => {
  const s = String(v ?? "").trim().replace(/[%％]/g, "");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

/** 「1年」「6か月」を月に。空なら1年（12か月）。 */
const renewMonths = (v: unknown) => {
  const s = String(v ?? "").trim().replace(/\s+/g, "");
  if (!s) return 12;
  const m = s.match(/^(\d+)(年|か月|ヶ月|カ月)?$/);
  if (!m) return 12;
  const n = Number(m[1]);
  return /年/.test(m[2] ?? "") ? n * 12 : n;
};

export interface PublishingSetCreated {
  print: { id: number; conditionNo: string | null } | null;
  digital: { id: number; conditionNo: string | null } | null;
  translationPrint?: { id: number; conditionNo: string | null } | null;
  translationDigital?: { id: number; conditionNo: string | null } | null;
}

/** 翻訳版の別途合意（A-033）。条件書の翻訳版の欄と第4条の書き分けに出る。 */
const CONSENT_OPTIONS = [
  { value: "covered", label: "不要（本条件書で許諾済み）" },
  { value: "required", label: "要（再許諾先ごとに別途合意）" }
];


/** 電子の集計のしかた（年 1 回・年 2 回・年 4 回）と支払月・支払日。 */
const MONTH_OPTIONS = [{ value: "", label: "（既定）" }, ...Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1), label: `${i + 1} 月` }))];
const PAY_DAY_OPTIONS = PAY_DAYS.map((d) => ({ value: String(d), label: payDayLabel(d) }));
const cycleOf = (v: Record<string, string>): DigitalCycle =>
  (["year", "half_year", "quarter"].includes(v.digitalCycle) ? v.digitalCycle : "year") as DigitalCycle;
function digitalCycleOf(v: Record<string, string>) {
  const cycle = cycleOf(v);
  const d = DIGITAL_CYCLE_DEFAULTS[cycle];
  return {
    cycle,
    startMonth: v.digitalStartMonth ? Number(v.digitalStartMonth) : d.startMonth,
    payMonth: v.digitalPayMonth ? Number(v.digitalPayMonth) : d.payMonth,
    payDay: (v.digitalPayDay ? (v.digitalPayDay === "end" ? "end" : Number(v.digitalPayDay)) : d.payDay) as PayDay
  };
}
const digitalTermsOf = (v: Record<string, string>) => digitalPaymentTerms(digitalCycleOf(v));
const digitalScheduleOf = (v: Record<string, string>) => payScheduleText(digitalCycleOf(v));

const filled = (v: unknown) => String(v ?? "").trim() !== "";
const pct = (v: unknown) => `${String(v ?? "").trim().replace(/[%％]/g, "")}%`;

/** 払い方（一括払い。244）。フォームの値は文字列なので JSON で持つ（printLump／digitalLump）。 */
export const lumpOf = (v: Record<string, string>, m: "print" | "digital"): LumpDraft => {
  try { const d = JSON.parse(v[`${m}Lump`] || "null") as LumpDraft | null; return d && d.mode ? d : EMPTY_LUMP; }
  catch { return EMPTY_LUMP; }
};
/** その媒体の条件を作るか：料率が入っているか、一括払いを選んだか（一括だけなら料率は空でよい）。 */
export const mediaOn = (v: Record<string, string>, m: "print" | "digital"): boolean =>
  filled(v[`${m}Rate`]) || hasLump(lumpOf(v, m).mode);
const rateNum = (v: unknown): number | null => { const n = rate(v); return n === null ? null : n; };
/** 一覧の欄に出る文字（料率か一括の額）。 */
const mediaText = (v: Record<string, string>, m: "print" | "digital"): string => {
  const d = lumpOf(v, m);
  return hasLump(d.mode) ? lumpDraftSummary(d, rateNum(v[`${m}Rate`])) : pct(v[`${m}Rate`]);
};

/**
 * いまの入力で作られる条件（フォームの最後に出す）。自社で出す分（紙・電子）を空にすると再許諾だけの条件になる、
 * 地域を選ばなければ全世界、が登録の前に目で分かるようにする。
 */
export function pubSetSummary(v: Record<string, string>): { head: string; detail: string } {
  const made = [
    mediaOn(v, "print") ? `紙出版 ${mediaText(v, "print")}` : "",
    mediaOn(v, "digital") ? `電子出版 ${mediaText(v, "digital")}` : "",
    filled(v.transPrintRate) ? `${sublicenseKindLabel(v.transKind)}（紙）${pct(v.transPrintRate)}` : "",
    filled(v.transDigitalRate) ? `${sublicenseKindLabel(v.transKind)}（電子）${pct(v.transDigitalRate)}` : "",
    filled(v.sublicenseRate) ? `再許諾（紙・電子を分けない）${pct(v.sublicenseRate)}` : ""
  ].filter(Boolean);
  if (!made.length) {
    return { head: "登録される条件：まだありません", detail: "③ 自社で出す分か、④ 再許諾する分の料率を入れてください" };
  }
  const own = mediaOn(v, "print") || mediaOn(v, "digital");
  const sub = filled(v.transPrintRate) || filled(v.transDigitalRate) || filled(v.sublicenseRate);
  const kind = !own && sub ? "自社で出す分（紙・電子）は空なので作りません。再許諾だけの条件になります。"
    : own && !sub ? "再許諾する分は空なので作りません。" : "";
  const region = filled(v.regions) ? v.regions!.trim() : "指定なし（全世界）";
  const language = filled(v.languages) ? v.languages!.trim() : "指定なし（条件書には日本語と出ます）";
  return {
    head: `登録される条件：${made.join("・")}（${made.length} 本）`,
    detail: `${kind}地域：${region}／言語：${language}`
  };
}

export function PubConditionSetForm(
  { preset, onDone, onCancel }: {
    preset?: Partial<Record<"counterpartyId" | "workId" | "agreementId" | "matterId", string>>;
    onDone: (created: PublishingSetCreated) => void;
    onCancel: () => void;
  }
) {
  const [works, setWorks] = useState<Array<{ id: number; title: string }>>([]);
  const [agreements, setAgreements] = useState<Agreement[]>([]);

  useEffect(() => {
    api.get<{ works: Array<{ id: number; title: string }> }>("/works")
      .then((w) => setWorks(w.works)).catch(() => undefined);
    api.get<{ agreements: Agreement[] }>("/agreements")
      .then((a) => setAgreements(a.agreements)).catch(() => undefined);
  }, []);

  return (
    <CreateForm
      layout="questions"
      title="出版の条件を登録（紙・電子・再許諾）"
      submitLabel="出版の条件を登録する"
      path="/conditions/publishing-set"
      submitOverride={(v) => {
        // 払い方（一括払い）の入れ漏れは登録の前に止める（サーバも止める）。
        for (const [m, label] of [["print", "紙"], ["digital", "電子"]] as const) {
          const p = lumpDraftProblem(lumpOf(v, m), rateNum(v[`${m}Rate`]));
          if (p) return Promise.reject(new Error(`${label}：${p}`));
        }
        // 電子の料率が算定の基礎に対して珍しい（配信価格に 30% 超・受領額に 15% 未満）なら確かめてから保存する。
        if (!String(v.digitalRate ?? "").trim()) return null;
        const check = digitalBasisCheck(v.digitalPriceBasis, v.digitalRate);
        if (check.error) return Promise.reject(new Error(check.error));
        if (check.confirm && !window.confirm(check.confirm)) {
          return Promise.reject(new Error("登録をやめました。電子の料率と算定の基礎を確かめてください"));
        }
        return null;
      }}
      initial={{ printExclusivity: "non_exclusive", digitalExclusivity: "non_exclusive", digitalCycle: "year",
                 sublicenseExclusivity: "non_exclusive", transConsent: "covered",
                 taxCategory: "taxable", ...preset }}
      fields={[
        { name: "_s1", type: "section", label: "① だれと・何を" },
        { name: "counterpartyId", label: "許諾者（著作権者）", type: "search", required: true,
          search: searchParties, placeholder: "取引先名・コードで探す",
          hint: "条件書の甲。振込先はこの取引先の口座" },
        { name: "workId", label: "原著作物（作品）／原作を兼ねる作品", type: "search", required: true,
          options: works.map((w) => ({ value: String(w.id), label: w.title })),
          hint: (v) => {
            const t = works.find((w) => String(w.id) === String(v.workId ?? ""))?.title ?? "";
            return t ? `条件名：${t}｜紙出版 ／ ${t}｜電子出版（再許諾は 再許諾先／目的 つき）`
                     : "条件書の一覧は作品1点が1行。条件名は 作品名｜紙出版 のように自動で付く";
          } },
        { name: "agreementId", label: "基本契約（合意）", type: "search",
          options: agreements
            .filter((a) => !preset?.counterpartyId
              || String(a.counterparty?.id ?? "") === preset.counterpartyId)
            .map((a) => ({ value: String(a.id), label: a.title,
                           hint: [a.agreementNo, a.counterparty?.name].filter(Boolean).join("／") })),
          hint: "この束は、選んだ基本契約の下の個別契約（条件書）になる。条件書の基本契約番号・自動更新の通知期限はここから出る" },
        { name: "_s2", type: "section", label: "② 許諾期間" },
        { name: "termStart", label: "許諾開始", type: "date" },
        { name: "termEnd", label: "許諾終了", type: "date", hint: "空なら期間の定めなし" },
        // 自動更新（A-039）。更新した回数は持たず、終了日・単位・今日から数える。
        { name: "autoRenew", label: "自動更新", type: "select",
          options: [{ value: "", label: "しない" }, { value: "1", label: "する" }],
          visibleWhen: (v) => String(v.termEnd ?? "").trim() !== "",
          hint: "終了日が来るたびに自動で更新したことにする。条件書には「更新 n 回」と出る" },
        { name: "renewMonths", label: "更新の単位", placeholder: "1年",
          visibleWhen: (v) => Boolean(v.autoRenew) && String(v.termEnd ?? "").trim() !== "",
          hint: "「1年」「6か月」。空なら1年" },
        { name: "renewStoppedOn", label: "更新を止めた日", type: "date",
          visibleWhen: (v) => Boolean(v.autoRenew) && String(v.termEnd ?? "").trim() !== "",
          hint: "入れるとその日で回数が止まる（いまの期間は満了まで有効）" },

        { name: "_s3", type: "section", label: "③ 出版する分（紙・電子）",
          hint: "当社が出す本と、国内の版元（新紀元社・KADOKAWA・SB クリエイティブなど）に出させる本の料率。版元によって料率が違うときだけ「版元」を選びます。再許諾だけの条件（海外の翻訳出版だけを許諾してもらう、など）にするなら、紙・電子とも空のままにします" },
        { name: "printRate", label: "紙 料率（%）", type: "number", placeholder: "空なら作らない",
          hint: "例：11。税抜定価 × 印税対象部数 × 料率。空なら紙の条件は作らない（一括だけなら空のまま、下の払い方で「一括」を選ぶ）" },
        { name: "printLump", label: "紙 払い方", block: true,
          render: (v, set) => <LumpFeeFields name="new-print" media="print" rate={rateNum(v.printRate)} value={lumpOf(v, "print")}
                                             onChange={(d) => set("printLump", JSON.stringify(d))} />,
          hint: "ロイヤリティ／一括／一括＋ロイヤリティ。一括は何回にも分けられ、回ごとに支払時期を選ぶ。条件書の一覧・備考・第４条・第５条に出る" },
        // 版元（対象の許諾先）。版元ごとに料率が違うときだけ選ぶ。計算書の作品欄に「（◯◯ 版）」と出る。
        { name: "printTargetPartyId", label: "紙 版元", type: "search",
          search: searchParties, placeholder: "空なら一律（どの版元の分にも効く）",
          render: (v, set) => <PublisherSelect value={v.printTargetPartyId ?? ""} valueLabel={v._printTargetName || null}
                                               ariaLabel="紙 版元"
                                               excludeId={v.counterpartyId ? Number(v.counterpartyId) : null}
                                               onChange={(id, name) => { set("printTargetPartyId", id); set("_printTargetName", name ?? ""); }} />,
          visibleWhen: (v) => mediaOn(v, "print"),
          hint: (v) => v.printTargetPartyId
            ? "版元専用：この版元から入る分だけがこの料率。条件名と計算書に版元名が出ます（作品名｜紙出版（版元）／作品名（版元 版））"
            : "一律：どの版元の分にもこの料率が効きます。新紀元社・KADOKAWA など版元ごとに料率が違うときだけ選び、版元ごとに 1 本ずつ登録します" },
        { name: "printExclusivity", label: "紙 独占区分", type: "select", required: true,
          options: [{ value: "non_exclusive", label: "非独占" }, { value: "exclusive", label: "独占" }],
          visibleWhen: (v) => mediaOn(v, "print"),
          hint: "必須。条件書の一覧に「独占／非独占」で出ます" },
        // 版元からさらに再許諾している（241）。条件書の作品の行の備考に「版元から再許諾：◯◯」と出る。
        { name: "printPublisherSublicense", label: "紙 版元からさらに再許諾している", type: "checkbox",
          visibleWhen: (v) => mediaOn(v, "print"),
          hint: "お金は版元から受け取る。再許諾先は条件書の作品の行の備考に出ます（翻訳版・グッズ等は ④ で別に登録）" },
        { name: "printPublisherSublicensee", label: "紙 再許諾先", placeholder: "○○出版、△△電子書店",
          visibleWhen: (v) => mediaOn(v, "print") && v.printPublisherSublicense === "1" },
        { name: "digitalRate", label: "電子 料率（%）", type: "number", placeholder: "空なら作らない",
          hint: "例：15。空なら電子の条件は作らない（条件書は「—」）。何に掛ける率かは次の「電子 算定の基礎」で選ぶ。一括だけなら空のまま、下の払い方で「一括」を選ぶ" },
        { name: "digitalLump", label: "電子 払い方", block: true,
          render: (v, set) => <LumpFeeFields name="new-digital" media="digital" rate={rateNum(v.digitalRate)} value={lumpOf(v, "digital")}
                                             onChange={(d) => set("digitalLump", JSON.stringify(d))} />,
          hint: "ロイヤリティ／一括／一括＋ロイヤリティ。一括の支払時期は配信開始予定日を含む月の翌月末日か、任意の期日" },
        // 電子の算定の基礎。同じ料率でも配信価格と受領額では払う額が大きく違うので、必ず選ばせる（初期値なし）。
        { name: "digitalPriceBasis", label: "電子 算定の基礎", type: "select", required: true,
          options: DIGITAL_BASIS_OPTIONS,
          visibleWhen: (v) => String(v.digitalRate ?? "").trim() !== "",
          hint: "契約書どおりに。例：受領額 × 42.5%（KADOKAWA などの版元・配信事業者から受け取った額に掛ける）／配信価格 × ダウンロード数 × 15%" },
        { name: "digitalTargetPartyId", label: "電子 版元", type: "search",
          search: searchParties, placeholder: "空なら一律（どの版元の分にも効く）",
          render: (v, set) => <PublisherSelect value={v.digitalTargetPartyId ?? ""} valueLabel={v._digitalTargetName || null}
                                               ariaLabel="電子 版元"
                                               excludeId={v.counterpartyId ? Number(v.counterpartyId) : null}
                                               onChange={(id, name) => { set("digitalTargetPartyId", id); set("_digitalTargetName", name ?? ""); }} />,
          visibleWhen: (v) => mediaOn(v, "digital"),
          hint: (v) => v.digitalTargetPartyId
            ? "版元専用：この版元から入る分（入金・電子書籍の売上の取込）だけがこの料率。条件名と計算書に版元名が出ます"
            : "一律：どの版元の分にもこの料率が効きます。新紀元社・KADOKAWA・SB クリエイティブなど版元ごとに料率が違うときだけ選びます" },
        { name: "digitalExclusivity", label: "電子 独占区分", type: "select", required: true,
          options: [{ value: "non_exclusive", label: "非独占" }, { value: "exclusive", label: "独占" }],
          visibleWhen: (v) => mediaOn(v, "digital"),
          hint: "必須。条件書の一覧に「独占／非独占」で出ます" },
        // 版元からさらに再許諾している（241）。条件書の作品の行の備考に「版元から再許諾：◯◯」と出る。
        { name: "digitalPublisherSublicense", label: "電子 版元からさらに再許諾している", type: "checkbox",
          visibleWhen: (v) => mediaOn(v, "digital"),
          hint: "お金は版元から受け取る。再許諾先は条件書の作品の行の備考に出ます（翻訳版・グッズ等は ④ で別に登録）" },
        { name: "digitalPublisherSublicensee", label: "電子 再許諾先", placeholder: "○○出版、△△電子書店",
          visibleWhen: (v) => mediaOn(v, "digital") && v.digitalPublisherSublicense === "1" },
        // 電子の集計のしかた。支払条件の文（計算書の回・条件書の支払の表が読む）と決済の型がここから決まる。
        { name: "digitalCycle", label: "電子 集計のしかた", type: "select",
          options: DIGITAL_CYCLES.map((c) => ({ value: c.value, label: c.label })),
          visibleWhen: (v) => String(v.digitalRate ?? "").trim() !== "",
          hint: (v) => `支払条件：${digitalTermsOf(v)}` },
        { name: "digitalStartMonth", label: "電子 最初の集計期間の開始月", type: "select",
          options: MONTH_OPTIONS,
          visibleWhen: (v) => String(v.digitalRate ?? "").trim() !== "",
          hint: (v) => `空なら ${DIGITAL_CYCLE_DEFAULTS[cycleOf(v)].startMonth} 月` },
        { name: "digitalPayMonth", label: "電子 支払月（最初の集計期間の分）", type: "select",
          options: MONTH_OPTIONS,
          visibleWhen: (v) => String(v.digitalRate ?? "").trim() !== "",
          hint: (v) => `空なら ${DIGITAL_CYCLE_DEFAULTS[cycleOf(v)].payMonth} 月。${digitalScheduleOf(v)}` },
        { name: "digitalPayDay", label: "電子 支払日", type: "select",
          options: PAY_DAY_OPTIONS,
          visibleWhen: (v) => String(v.digitalRate ?? "").trim() !== "",
          hint: "空なら末日" },
        { name: "_s4", type: "section", label: "④ 再許諾する分（翻訳版・商品化など）",
          hint: "翻訳版（海外の出版社）や商品化・グッズなど、第三者にさらに許諾して、受け取った再許諾料から許諾者へ払う分。国内の版元・配信事業者に出させる本は再許諾ではなく ③（版元を選ぶ）に入れます。「当社が受領した再許諾料の半分」なら、紙・電子に 50 を入れます" },
        { name: "transPrintRate", label: "再許諾 紙 料率（%）", type: "number", placeholder: "空なら作らない",
          hint: "例：50。乙が第三者（翻訳版の出版社など）に出版させたときの取り分。受領する対価（税抜）× 料率。空なら作らない" },
        { name: "transDigitalRate", label: "再許諾 電子 料率（%）", type: "number", placeholder: "空なら作らない",
          hint: "例：50。紙と率が違ってよい。空なら電子の再許諾の条件は作らない" },
        // 再許諾の種類。紙に「再許諾」とだけ出ると翻訳版なのか他社の版元なのか読めないので、ここで選ぶ。
        { name: "transKind", label: "再許諾の種類", type: "select", required: true,
          options: SUBLICENSE_KINDS.map((k) => ({ value: k.value, label: k.label })),
          visibleWhen: (v) => String(v.transPrintRate ?? "").trim() !== ""
            || String(v.transDigitalRate ?? "").trim() !== "",
          hint: (v) => SUBLICENSE_KINDS.find((k) => k.value === v.transKind)?.hint
            ?? "翻訳版＝翻訳して出版・配信させる。その他＝翻訳を伴わない（商品化・グッズなど）。条件名と条件書の一覧に出る" },
        { name: "transConsent", label: "再許諾 別途合意の要否", type: "select",
          options: CONSENT_OPTIONS,
          visibleWhen: (v) => String(v.transPrintRate ?? "").trim() !== ""
            || String(v.transDigitalRate ?? "").trim() !== "",
          hint: "条件書の再許諾の欄と第4条に出る。相手先が決まる前でも決めておける" },
        // 再許諾先は取引先から選ぶ（名前を打つだけだと対象の許諾先にならず、その相手の入金と結び付かない）。
        { name: "transTargetPartyId", label: "再許諾先（決まっていれば）", type: "search",
          search: searchParties, placeholder: "未定なら空（一律）",
          visibleWhen: (v) => String(v.transPrintRate ?? "").trim() !== ""
            || String(v.transDigitalRate ?? "").trim() !== "",
          hint: (v) => v.transTargetPartyId
            ? "この再許諾先の分だけに効く条件になります。条件名に名前が入ります（作品名｜再許諾（紙）（再許諾先））"
            : "空なら「再許諾（紙）」のような条件名で作り、どの再許諾先の分にも効きます。取引先に無ければ、先に取引先を登録します" },
        { name: "sublicenseRate", label: "再許諾 料率（%）— 紙・電子を分けないとき", type: "number", placeholder: "ふつうは空",
          hint: (v) => {
            const t = works.find((w) => String(w.id) === String(v.workId ?? ""))?.title ?? "";
            const made = conditionNameFor({ workTitle: t, usageType: "sublicense", sublicensee: null, purpose: v.purpose });
            return `紙・電子を分けない再許諾の条件を別に 1 本作る（出版条件書の一覧には載らない）。紙・電子の再許諾は上の 2 つの欄で足りるので、ふつうは空${made ? `。条件名：${made}` : ""}`;
          } },
        { name: "targetPartyId", label: "再許諾 対象の許諾先（特定の許諾先だけの料率のとき）", type: "search",
          search: searchParties, placeholder: "空なら一律（その作品の許諾先すべてに効く）",
          visibleWhen: (v) => String(v.sublicenseRate ?? "").trim() !== "",
          hint: "条件名「作品名｜再許諾（再許諾先／目的）」に入る" },
        { name: "purpose", label: "再許諾 目的", placeholder: "英語版の翻訳出版",
          visibleWhen: (v) => String(v.sublicenseRate ?? "").trim() !== "" },
        { name: "sublicenseExclusivity", label: "再許諾 独占区分", type: "select",
          options: [{ value: "non_exclusive", label: "非独占" }, { value: "exclusive", label: "独占" }],
          visibleWhen: (v) => String(v.sublicenseRate ?? "").trim() !== "" },

        { name: "_s5", type: "section", label: "⑤ 範囲（地域・言語）・税・備考",
          hint: "海外だけの許諾なら、地域で「日本を除く全世界」を押します" },
        { name: "taxCategory", label: "税区分", type: "select",
          options: [{ value: "taxable", label: "課税" }, { value: "reduced", label: "軽減" },
                    { value: "exempt", label: "非課税" },
                    { value: "included", label: "税込（海外・内税）" }] },
        { name: "regions", label: "地域（許諾範囲）", type: "regions",
          hint: "海外だけなら「日本を除く全世界」。何も選ばなければ全世界" },
        { name: "languages", label: "言語（許諾範囲）", type: "languages",
          hint: "何も選ばなければ日本語として条件書に出る" },
        { name: "notes", label: "備考（条件書の備考欄に出る）", type: "textarea",
          placeholder: "初版100部（見本・献本除く）／著作権表示位置：奥付" },
        // いまの入力で作られる条件。再許諾だけになっているか・地域がどうなるかを、登録の前に見せる。
        { name: "_sum", type: "section", label: (v) => pubSetSummary(v).head, hint: (v) => pubSetSummary(v).detail }
      ]}
      toPayload={(v) => {
        const scopes = [
          ...parseRegions(v.regions ?? "")
            .map((s) => ({ scopeType: "region" as const, label: s.name, code: s.code || null })),
          ...parseLanguages(v.languages ?? "")
            .map((s) => ({ scopeType: "language" as const, label: s.name, code: s.code || null }))
        ];
        const print = rate(v.printRate);
        const digital = rate(v.digitalRate);
        const sub = rate(v.sublicenseRate);
        const transPrint = rate(v.transPrintRate);
        const transDigital = rate(v.transDigitalRate);
        const translation = (r: number) => ({
          ratePct: r, exclusivity: null, consent: v.transConsent || null,
          kind: v.transKind === "translation" || v.transKind === "other" ? v.transKind : null,
          sublicensee: null, targetPartyId: int(v.transTargetPartyId), purpose: null
        });
        // 払い方（一括払い）。ロイヤリティだけなら送らない（これまでどおり）。
        const fee = (m: "print" | "digital") => {
          const d = lumpOf(v, m);
          if (!hasLump(d.mode)) return {};
          const body = lumpDraftPayload(d);
          return { feeMode: body.mode, lumpInstallments: body.installments };
        };
        const viaPublisher = (m: "print" | "digital") => v[`${m}PublisherSublicense`] === "1"
          ? { publisherSublicense: true, publisherSublicensee: text(v[`${m}PublisherSublicensee`]) ?? null } : {};
        return {
          title: null,
          sublicense: sub === null ? null
            : { ratePct: sub, exclusivity: v.sublicenseExclusivity || null,
                sublicensee: null, targetPartyId: int(v.targetPartyId), purpose: text(v.purpose) ?? null },
          counterpartyId: int(v.counterpartyId), workId: int(v.workId),
          agreementId: int(v.agreementId), matterId: int(v.matterId),
          termStart: text(v.termStart), termEnd: text(v.termEnd),
          autoRenew: v.autoRenew ? true : (text(v.termEnd) ? false : undefined),
          renewMonths: v.autoRenew ? renewMonths(v.renewMonths) : undefined,
          renewStoppedOn: v.autoRenew ? (text(v.renewStoppedOn) ?? null) : undefined,
          taxCategory: v.taxCategory, notes: text(v.notes),
          scopes: scopes.length ? scopes : undefined,
          print: !mediaOn(v, "print") ? null : { ratePct: print ?? 0, exclusivity: v.printExclusivity || null,
                                           targetPartyId: int(v.printTargetPartyId), ...viaPublisher("print"), ...fee("print") },
          digital: !mediaOn(v, "digital") ? null : { ratePct: digital ?? 0, exclusivity: v.digitalExclusivity || null, ...fee("digital"),
                                               targetPartyId: int(v.digitalTargetPartyId), ...viaPublisher("digital"),
                                               priceBasis: isDigitalBasis(v.digitalPriceBasis) ? v.digitalPriceBasis : null,
                                               ...digitalCycleOf(v) },
          translationPrint: transPrint === null ? null : translation(transPrint),
          translationDigital: transDigital === null ? null : translation(transDigital)
        };
      }}
      onDone={onDone}
      onCancel={onCancel}
    />
  );
}
