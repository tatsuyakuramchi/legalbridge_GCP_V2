/**
 * 明細の行を直す欄。発注書の品目、検収書の納品明細、手数料、経費。
 *
 * 行は条件・予定・実績から自動で組まれる（サーバの seedLines）。ここでは
 * それを初期値にして、行ごとに 成果物の帰属先・支払方法・納期・支払日 のように
 * 「条件明細には無いが書類には要る」項目を入れる。V2 の ArrayEditor と同じ列
 * （document-line-fields.ts）を持ってきてある。ひな形が読む列名と一対一。
 *
 * 直した行は manualInputs の同じ名前（items など）で保存され、以後はそれが
 * 本文になる。「自動に戻す」で種の行に戻る。
 */
import { useEffect, useState } from "react";
import { api } from "./api.js";
import { PubTitlesTable, type LedgerPending } from "./PubTitlesTable.js";
import { SearchSelect, searchWorks } from "./SearchSelect.js";
import { DerivativeWorkForm } from "./DerivativeWorkForm.js";
import { SnippetPicker } from "./SnippetPicker.js";
import { roundAmount } from "../server/core/rounding.js";
import { CONTRACT_FORMS_EN } from "../server/conditions/contract-form.js";

export type Row = Record<string, unknown>;

const show = (v: unknown) => (v === null || v === undefined ? "" : String(v));

interface ShowWhen { field: string; anyOf?: string[]; truthy?: boolean }
export interface Column {
  name: string; label: string;
  /**
   * work＝作品を台帳から選ぶ欄。行には 作品の id（この列）と 作品名（work_title）を持たせる。
   * 著作権表示の列（copyright）が空なら、作品に登録した表示を写す。
   */
  type?: "text" | "number" | "date" | "textarea" | "select" | "work";
  options?: Array<{ value: string; label: string }>;
  showWhen?: ShowWhen | ShowWhen[];
  helpText?: string;
  /** 数量×単価から自動で入る列。手で直せば手の値が勝つ。 */
  computed?: boolean;
  /** 文字の欄の候補（datalist）。選べるが打てる。 */
  suggestions?: string[];
}

const matches = (c: ShowWhen, row: Row) => {
  const v = row[c.field];
  if (Array.isArray(c.anyOf)) return c.anyOf.includes(String(v ?? ""));
  if (typeof c.truthy === "boolean") return Boolean(v) === c.truthy;
  return true;
};
export const visible = (col: Column, row: Row) =>
  !col.showWhen || (Array.isArray(col.showWhen) ? col.showWhen.every((c) => matches(c, row)) : matches(col.showWhen, row));

/**
 * 定期支払の「回をまとめた行」かどうか。まとめた行の日付の欄には
 * 「2026-04-28 〜 2027-03-28」のような期間が入るので、日付の枠では出せない
 * （日付の枠は期間を受け取れず、空欄に見えてしまう）。文字の枠に切り替える。
 */
const foldedOnly: ShowWhen = { field: "folded", truthy: true };
const notFolded: ShowWhen = { field: "folded", truthy: false };
const dateOrRange = (name: string, label: string): Column[] => [
  { name, label, type: "date", showWhen: notFolded },
  { name, label: `${label}（期間）`, showWhen: foldedOnly,
    helpText: "まとめた回の最初と最後。回ごとに分けたいなら「行を足す」で分ける" }
];

const royaltyOnly: ShowWhen = { field: "calc_method", anyOf: ["ROYALTY"] };
const subscriptionOnly: ShowWhen = { field: "calc_method", anyOf: ["SUBSCRIPTION"] };
const notSubscription: ShowWhen = { field: "calc_method", anyOf: ["", "FIXED", "ROYALTY"] };
/** 品目の納品の形。役務提供なら納期の代わりに提供期間の欄を出す。 */
const serviceOnly: ShowWhen = { field: "delivery_kind", anyOf: ["SERVICE"] };
const notService: ShowWhen = { field: "delivery_kind", anyOf: ["", "DELIVERABLE"] };

/** 発注書の品目。発注書の本文が calc_method で単価・納期・支払日の出し方を切り替える。 */
export const ITEM_COLUMNS: Column[] = [
  { name: "item_name", label: "品目・業務名" },
  { name: "spec", label: "仕様・成果物", type: "textarea" },
  { name: "quantity", label: "数量", type: "number" },
  { name: "unit_price", label: "単価（税抜）", type: "number" },
  { name: "amount_ex_tax", label: "金額（税抜）", type: "number", computed: true,
    helpText: "数量×単価で入る。直せば手の値が勝つ" },
  { name: "payment_terms", label: "契約種別・支払条件" },
  { name: "deliverable_ownership", label: "成果物の帰属先", type: "select",
    options: [{ value: "発注者", label: "発注者（譲渡型）" }, { value: "受注者", label: "受注者（利用許諾型）" }],
    helpText: "業績連動のとき、受注者=利用許諾料／発注者=インセンティブ報酬として表記される" },
  { name: "calc_method", label: "支払方法", type: "select",
    options: [{ value: "FIXED", label: "固定額" },
              { value: "ROYALTY", label: "業績連動（利用許諾料・インセンティブ報酬）" },
              { value: "SUBSCRIPTION", label: "定期支払" }],
    helpText: "未選択は固定額として出る。定期払いにするかは条件明細の予定（定期の回）で決まり、"
            + "定期の回は自動で 1 行にまとまって定期支払になる。ここは紙の表記だけで、行は増えない" },
  { name: "delivery_kind", label: "納品の形", type: "select", showWhen: notSubscription,
    options: [{ value: "DELIVERABLE", label: "成果物納品（納期を書く）" },
              { value: "SERVICE", label: "役務提供（提供期間を書く）" }],
    helpText: "役務提供にすると、納期ではなく提供期間（開始〜終了）を書く。未選択は納期" },
  { name: "delivery_date", label: "納期", type: "date", showWhen: [notSubscription, notService] },
  { name: "term_start", label: "役務提供期間（開始）", type: "date", showWhen: [notSubscription, serviceOnly] },
  { name: "term_end", label: "役務提供期間（終了）", type: "date", showWhen: [notSubscription, serviceOnly],
    helpText: "1日だけの作業なら開始と同じ日。空欄なら「開始日〜」と出る" },
  { name: "payment_date", label: "支払日", type: "date", showWhen: notSubscription },
  { name: "reward_label", label: "確定報酬の名称", showWhen: royaltyOnly,
    helpText: "金額（税抜）が0なら「報酬は利用許諾料に含む」と出る。未入力時は「執筆料」" },
  { name: "calc_type", label: "計算式", type: "select", showWhen: royaltyOnly,
    options: [{ value: "BASE_QTY_RATE", label: "基準価格 × 個数 × 料率" }, { value: "BASE_RATE", label: "基準価格 × 料率" },
              { value: "FIXED", label: "固定値" }, { value: "SUBSCRIPTION", label: "サブスク" }] },
  { name: "fixed_kind", label: "固定値の支払", type: "select",
    showWhen: [royaltyOnly, { field: "calc_type", anyOf: ["FIXED"] }],
    options: [{ value: "LUMP", label: "一括" }, { value: "INSTALLMENT", label: "分割" }] },
  { name: "subscription_cycle", label: "サブスクの周期", type: "select",
    showWhen: [royaltyOnly, { field: "calc_type", anyOf: ["SUBSCRIPTION"] }],
    options: [{ value: "MONTHLY", label: "月払い" }, { value: "ANNUAL", label: "年払い" }] },
  { name: "rate_pct", label: "料率（%）", type: "number", showWhen: royaltyOnly },
  { name: "base_price_label", label: "基準価格", showWhen: royaltyOnly },
  { name: "formula_text", label: "計算式の補足", type: "textarea", showWhen: royaltyOnly },
  { name: "guarantee_type", label: "最低保証", type: "select", showWhen: royaltyOnly,
    options: [{ value: "NONE", label: "なし" }, { value: "MG", label: "MG（ミニマムギャランティ）" }, { value: "AG", label: "AG（アドバンスギャランティ）" }] },
  { name: "mg_amount", label: "MG 金額", type: "number", showWhen: [royaltyOnly, { field: "guarantee_type", anyOf: ["MG"] }] },
  { name: "ag_amount", label: "AG 金額", type: "number", showWhen: [royaltyOnly, { field: "guarantee_type", anyOf: ["AG"] }] },
  { name: "cycle", label: "周期", type: "select", showWhen: subscriptionOnly,
    options: [{ value: "MONTHLY", label: "月次" }, { value: "QUARTERLY", label: "四半期" },
              { value: "SEMIANNUAL", label: "半期" }, { value: "ANNUAL", label: "年次" }] },
  { name: "term_start", label: "役務提供期間（開始）", type: "date", showWhen: subscriptionOnly },
  { name: "term_end", label: "役務提供期間（終了）", type: "date", showWhen: subscriptionOnly, helpText: "空欄なら「継続中」と出る" },
  { name: "billing_day", label: "毎周期の支払日", type: "number", showWhen: subscriptionOnly, helpText: "0 または 31 で「末日」" },
  { name: "billing_timing", label: "支払月", type: "select", showWhen: subscriptionOnly,
    options: [{ value: "SAME_MONTH", label: "当月" }, { value: "NEXT_MONTH", label: "翌月" }, { value: "MONTH_AFTER_NEXT", label: "翌々月" }] }
];

/**
 * 海外発注書の品目。紙に出る語は英語なので、選択肢と候補も英語にする
 * （値の内部表現は国内版と同じ：帰属先は 発注者／受注者、支払方法は FIXED …）。
 * 見出しは日本語＋英語で、どの欄がどこに出るか分かるようにする。
 */
const INTL_LABELS: Record<string, string> = {
  item_name: "品目・業務名（Item / Deliverable）", spec: "仕様・成果物（Specification）",
  quantity: "数量（Qty）", unit_price: "単価（Unit Price）", amount_ex_tax: "金額（Amount）",
  payment_terms: "契約種別（Contract type）", deliverable_ownership: "成果物の帰属先（Ownership）",
  calc_method: "支払方法（Payment）", delivery_kind: "納品の形（Delivery / Service）", delivery_date: "納期（Delivery）", payment_date: "支払日（Payment date）",
  reward_label: "確定報酬の名称（Fee label）", calc_type: "計算式（Formula）", fixed_kind: "固定値の支払（Fixed fee）",
  subscription_cycle: "サブスクの周期（Cycle）", rate_pct: "料率（Rate %）", base_price_label: "基準価格（Base price）",
  formula_text: "計算式の補足（Formula note）", guarantee_type: "最低保証（Guarantee）", mg_amount: "MG",
  ag_amount: "AG", cycle: "周期（Cycle）", term_start: "役務提供期間 開始（Service from）",
  term_end: "役務提供期間 終了（Service to）", billing_day: "毎周期の支払日（Billing day）", billing_timing: "支払月（Billing month）"
};
const INTL_OPTIONS: Record<string, Array<{ value: string; label: string }>> = {
  deliverable_ownership: [{ value: "発注者", label: "Purchaser (assignment)" }, { value: "受注者", label: "Contractor (licensed)" }],
  delivery_kind: [{ value: "DELIVERABLE", label: "Deliverable（納期 Delivery）" },
                  { value: "SERVICE", label: "Service（提供期間 Service period）" }],
  calc_method: [{ value: "FIXED", label: "Fixed fee" }, { value: "ROYALTY", label: "Performance-based (license / incentive fee)" },
                { value: "SUBSCRIPTION", label: "Recurring" }],
  calc_type: [{ value: "BASE_QTY_RATE", label: "Base price × units × rate" }, { value: "BASE_RATE", label: "Base price × rate" },
              { value: "FIXED", label: "Fixed amount" }, { value: "SUBSCRIPTION", label: "Subscription" }],
  fixed_kind: [{ value: "LUMP", label: "Lump sum" }, { value: "INSTALLMENT", label: "Installments" }],
  subscription_cycle: [{ value: "MONTHLY", label: "Monthly" }, { value: "ANNUAL", label: "Annual" }],
  guarantee_type: [{ value: "NONE", label: "None" }, { value: "MG", label: "MG (minimum guarantee)" }, { value: "AG", label: "AG (advance guarantee)" }],
  cycle: [{ value: "MONTHLY", label: "Monthly" }, { value: "QUARTERLY", label: "Quarterly" },
          { value: "SEMIANNUAL", label: "Semi-annual" }, { value: "ANNUAL", label: "Annual" }],
  billing_timing: [{ value: "SAME_MONTH", label: "Same month" }, { value: "NEXT_MONTH", label: "Following month" },
                   { value: "MONTH_AFTER_NEXT", label: "Second month following" }]
};
const INTL_HELP: Record<string, string> = {
  payment_terms: "紙の Contract type にそのまま出る。英語で（候補から選べる）",
  deliverable_ownership: "Contractor（受注者）にすると License Terms の表が出る",
  calc_method: "未選択は Fixed fee として出る",
  reward_label: "金額が 0 なら “Fee included in the license fee” と出る。未入力時は “Fee”",
  term_end: "空欄なら “ongoing” と出る",
  billing_day: "0 または 31 で末日（end of month）"
};
export const INTL_ITEM_COLUMNS: Column[] = ITEM_COLUMNS.flatMap((c) => {
  const col: Column = {
    ...c,
    label: INTL_LABELS[c.name] ?? c.label,
    ...(INTL_OPTIONS[c.name] ? { options: INTL_OPTIONS[c.name] } : {}),
    // 定期支払の欄にだけ効く説明（役務提供の欄には付けない）。
    ...(INTL_HELP[c.name] && !(Array.isArray(c.showWhen) && c.showWhen.includes(serviceOnly))
      ? { helpText: INTL_HELP[c.name] } : {}),
    ...(c.name === "payment_terms" ? { suggestions: CONTRACT_FORMS_EN } : {})
  };
  // サブスクの支払日を英文でそのまま印字する欄（海外版だけ）。
  return c.name === "billing_timing"
    ? [col, { name: "billing_note", label: "支払日の任意設定（英文・そのまま印字）", showWhen: subscriptionOnly,
              helpText: "例: within 30 days after receipt of invoice" } satisfies Column]
    : [col];
});

/** 海外発注書の手数料・経費。見出しを英語付きに。 */
export const INTL_FEE_COLUMNS: Column[] = [
  { name: "fee_name", label: "手数料名（Description）" },
  { name: "amount", label: "金額（Amount, excl. tax）", type: "number" },
  { name: "remarks", label: "備考（Remarks）", type: "textarea" }
];
export const INTL_EXPENSE_COLUMNS: Column[] = [
  { name: "expense_name", label: "経費名（Description）" },
  { name: "spent_date", label: "利用日（Date）", type: "date" },
  { name: "amount_inc_tax", label: "金額（Amount, at actual cost）", type: "number" },
  { name: "remarks", label: "備考（Remarks）", type: "textarea" }
];

/**
 * 計算書の行の見出し。金額と料率は計算から出すので、ここでは直せない。
 * 紙に出る文字だけを人が整える（作品名やアウト条件の名前が、相手に見せる
 * 呼び方と食い違うことがある）。
 */
export const STATEMENT_LABEL_COLUMNS: Column[] = [
  { name: "productName", label: "製品名",
    helpText: "紙の「製品名」に出る。既定は作品名" },
  { name: "contractTitle", label: "対象契約",
    helpText: "空ならイン側（作者との）基本契約・個別契約が入る。アウト側の契約は出さない" },
  { name: "contractNumber", label: "契約番号", helpText: "空ならイン側の「基本契約番号 / 個別条件書番号」が入る" }
];

/**
 * 計算書の詳細書類（別紙）の明細。行は別紙の 1 行（許諾先の OUT 条件 × 発売前の報告の版）。
 * 出版社・ブランド・地域・印税率は条件から入るので、ここで入れるのは 3 項目だけ（documents/statement-detail.ts）。
 */
export const STATEMENT_DETAIL_COLUMNS: Column[] = [
  { name: "firstPrintQty", label: "初回製造予定数（部）", type: "number", helpText: "空なら別紙に「未報告」" },
  { name: "retailPrice", label: "現地での販売価格", type: "number", helpText: "税抜の定価。空なら「未報告」" },
  { name: "priceCurrency", label: "通貨", suggestions: ["USD", "EUR", "KRW", "CNY", "TWD", "THB", "JPY"],
    helpText: "既定は許諾先の条件の通貨" },
  { name: "releaseOn", label: "発売予定日", type: "date", helpText: "空なら「未報告」" }
];

const detailSubtitle = (row: Row): string => show(row.subtitle);

export const EXPENSE_COLUMNS: Column[] = [
  { name: "expense_name", label: "経費名" },
  { name: "spent_date", label: "利用日", type: "date" },
  { name: "amount_inc_tax", label: "金額（税込）", type: "number" },
  { name: "remarks", label: "備考", type: "textarea" }
];

export const FEE_COLUMNS: Column[] = [
  { name: "fee_name", label: "手数料名" },
  { name: "amount", label: "金額（税抜）", type: "number" },
  { name: "remarks", label: "備考", type: "textarea" }
];

/** 検収書の納品明細。実績1件が1行。 */
export const INSPECTION_COLUMNS: Column[] = [
  { name: "item_name", label: "品目・成果物" },
  { name: "spec", label: "仕様", type: "textarea", helpText: "PDF に補足として印字" },
  { name: "quantity", label: "数量", type: "number" },
  { name: "unit", label: "数量の単位", helpText: "個・点・本・ページ・時間 など自由に。数量の欄と根拠の行に出る（空なら数だけ）" },
  { name: "inspected_quantity", label: "検収数量", type: "number" },
  { name: "ordered_amount_ex_tax", label: "予定額（税抜）", type: "number", helpText: "発注時の金額。検収金額と違えば変更履歴に出る" },
  { name: "inspected_amount_ex_tax", label: "検収金額（税抜）", type: "number" },
  ...dateOrRange("delivery_date", "納品日"),
  // 役務提供期間。実績・条件から入る。違っていたらここで直す（直した行は、実績を直しても上書きしない）。
  { name: "term_start", label: "役務提供期間（開始）", type: "date", showWhen: notFolded,
    helpText: "入れると紙は納品日の代わりに期間を出す。日額の行は、この期間の暦の日数で根拠を出す" },
  { name: "term_end", label: "役務提供期間（終了）", type: "date", showWhen: notFolded },
  { name: "period_unit_label", label: "定期払いの単位", helpText: "週・四半期・1開催 など自由に。根拠の行に「1週あたり ¥…」と出る（空なら条件明細のとおり）" },
  { name: "basis_override", label: "算定の根拠（書き直すとき）", type: "textarea",
    helpText: "空なら値から自動で組む（単価 × 数量、日額 × 日数、売上 × 料率 など）。書けばその文をそのまま出す" },
  { name: "inspection_date", label: "検収日", type: "date", showWhen: notFolded,
    helpText: "条件に繋がる行は実績の検収日（無ければ納品日）が入る。頭書きの検収日はこの列のいちばん遅い日" },
  ...dateOrRange("paid_date", "支払日"),
  { name: "inspection_status", label: "扱い", type: "select",
    options: [{ value: "now", label: "今回検収する" }, { value: "paid", label: "支払済み（前回まで）" }, { value: "skip", label: "対象外" }] },
  { name: "changeNote", label: "金額変更の理由", showWhen: { field: "hasChange", truthy: true } },
  /*
   * 業績連動のぶん。報酬計算書という書類は作らず、検収書の明細にこの行を
   * 載せて済ませる。金額（検収金額）は別で計算した結果を人が入れる。
   * ここに置くのは「その金額が何なのか」を紙に書くための欄。
   */
  { name: "deliverable_ownership", label: "成果物の帰属先", type: "select",
    options: [{ value: "発注者", label: "発注者（譲渡型）" }, { value: "受注者", label: "受注者（利用許諾型）" }],
    helpText: "条件明細から入る。業績連動のとき 受注者=利用許諾料／発注者=インセンティブ報酬" },
  { name: "calc_method", label: "支払方法", type: "select",
    options: [{ value: "FIXED", label: "固定額" },
              { value: "ROYALTY", label: "業績連動（利用許諾料・インセンティブ報酬）" },
              { value: "SUBSCRIPTION", label: "定期支払" }],
    helpText: "条件明細の計算方式から入る。未選択は固定額として出る" },
  { name: "reward_label", label: "確定報酬の名称", showWhen: royaltyOnly,
    helpText: "帰属先から入る（利用許諾料／インセンティブ報酬）。別の言い方なら直す" },
  { name: "rate_pct", label: "料率（%）", type: "number", showWhen: royaltyOnly },
  { name: "base_price_label", label: "基準価格", showWhen: royaltyOnly,
    helpText: "何に料率を掛けたか（上代×数量、売上高など）" },
  { name: "formula_text", label: "計算の根拠", type: "textarea", showWhen: royaltyOnly,
    helpText: "検収金額をどう出したか。計算は別で行い、結果と根拠をここに書く" }
];

/**
 * 出版条件書の対象著作物。作品1点が1行で、紙・電子の条件が畳まれている。
 * 料率と独占区分は条件明細の写しなので、ここでは直せない（行の見出しに出す）。
 * 直せるのは、条件明細に置き場所の無い文字（著作権表示・共同著作・備考）。
 */
export const PUB_TITLE_COLUMNS: Column[] = [
  { name: "title", label: "原著作物名" },
  { name: "edition", label: "対象出版物名", helpText: "作品名と同じなら空でよい" },
  { name: "copyright", label: "著作権表示", helpText: "奥付に入れる表示。© 2026 著作者名 など" },
  { name: "third_party", label: "共同著作・第三者権利", helpText: "無ければ空。紙には「なし」と出る" },
  { name: "co_authors", label: "共同著作の取り分", helpText: "条件明細の取り分の写し（受取人宛てなら、その人の取り分も紙に出る）。条件から出た行はここでは直せない（直すなら条件の取り分）" },
  { name: "note", label: "備考", type: "textarea",
    helpText: "初版部数・著作権表示の位置など、この作品だけの取り決め。条件明細の備考から写してある" },
  { name: "published_on", label: "発行日（並べ替え用）", type: "date",
    helpText: "紙には出ない。作品の刊行物の刊行日（自社刊行を先に）から入る。無ければ入れると「発行日順に並べる」で使う" }
];

/** 行の見出しの添え字。紙・電子の料率と独占区分（条件明細の写し）。 */
const pubTitleSubtitle = (row: Row): string => {
  const print = show(row.print_rate); const digital = show(row.digital_rate);
  if (!print && !digital) return "";
  const cell = (rate: string, ex: unknown) => (rate === "—" || !rate ? "—" : `${rate}／${show(ex) || "—"}`);
  return `紙 ${cell(print, row.print_exclusivity)}　電子 ${cell(digital, row.digital_exclusivity)}`
    + (Array.isArray(row.condition_ids) && row.condition_ids.length ? "" : "（手で足した行）");
};

/**
 * 畳んだ定期支払の行の添え字。「2026年4月分 〜 2027年3月分　全12回（毎月）…」。
 *
 * 定期課金の条件は回ごとに予定明細を立てるが、紙に同じ行を12本並べても
 * 読めないので、同じ内容の回は1行にまとめて出している。何回ぶんをまとめた
 * 行なのかは行の見出しで分かるようにしておく。
 */
const foldedSubtitle = (row: Row): string =>
  (row.folded ? show(row.period_summary) : "");

/**
 * 二次利用追加条件書の「許諾する二次利用」。1 行が 1 つの利用（商品化・映像化 …）で、決定のときに条件明細になる。
 * 列の名前は documents/secondary-use.ts（secondaryUses）が読む名前と一対一。
 */
export const SUT_USE_COLUMNS: Column[] = [
  { name: "category", label: "利用区分", type: "select",
    options: ["商品化", "映像化", "デジタルゲーム化", "翻訳・翻案", "その他", "その他（電子データ販売）"].map((v) => ({ value: v, label: v })),
    helpText: "PDF・素材データなどを当社が売るときは「その他（電子データ販売）」" },
  { name: "work_id", label: "対象著作物", type: "work",
    helpText: "台帳の作品から選ぶ。条件明細はこの作品に付く。シリーズ全体なら「二次利用の作品」を選ぶ（01 に配下の原作が並ぶ）" },
  { name: "actor", label: "実施する者", type: "select",
    options: [{ value: "own", label: "自社（当社が販売する）" }, { value: "sublicense", label: "再許諾（第三者に行わせる）" }],
    helpText: "自社＝単価 × 数量 × 料率。再許諾＝再許諾先から受領した額 × 料率" },
  { name: "maker", label: "作る者", type: "select", showWhen: { field: "actor", anyOf: ["", "own"] },
    options: [{ value: "licensee", label: "当社（グッズのデザイン・製造など）" },
              { value: "licensor", label: "許諾者（自ら作って提供する。委託ではない）" },
              { value: "licensor_ordered", label: "許諾者（当社が発注書で制作を頼む）" }],
    helpText: "空なら当社。許諾者（自ら提供）＝06 に「委託業務に当たらない。当社の回答は販売するかどうかに限る」。"
      + "許諾者（発注書で依頼）＝06 に「制作は発注書による」（報酬・納期・検収は発注書）。どちらも 07 に許諾者が作ったものの権利の帰属が入る" },
  { name: "count_basis", label: "数量", type: "select",
    showWhen: [{ field: "actor", anyOf: ["", "own"] }, { field: "fee_type", anyOf: ["", "rate"] }],
    options: [{ value: "made", label: "製造数量（物品）" }, { value: "sold", label: "販売数量（データ・配信など）" },
              { value: "received", label: "販売サイトからの受領額（BOOTH などで当社が売る）" }],
    helpText: "空なら製造数量。販売数量・受領額にすると、05 が集計期間ごとの支払、08 に終了後の販売停止が入る。"
      + "BOOTH などの販売サイトは販売の委託先で、再許諾先ではない（実施する者は「自社」のまま）" },
  { name: "sublicensee", label: "再許諾先", showWhen: { field: "actor", anyOf: ["sublicense"] },
    helpText: "未定なら空（決まったら通知して承諾を得る）" },
  { name: "content", label: "利用の内容（企画・商品）", type: "textarea",
    helpText: "例：キャラクターおよび図版を用いた商品（アクリルスタンド、クリアファイル）の製造・販売。"
      + "「その他（電子データ販売）」で空なら、誰が作った PDF を、販売サイトでどこまでの行為（複製・アップロード・再ダウンロード）で売れるかの既定の文が入る" },
  { name: "exclusivity", label: "独占区分", type: "select",
    options: [{ value: "exclusive", label: "独占" }, { value: "non_exclusive", label: "非独占" }] },
  { name: "regions", label: "地域", suggestions: ["全世界", "日本", "日本を除く全世界"], helpText: "空なら全世界" },
  { name: "languages", label: "言語", suggestions: ["全言語", "日本語", "英語"], helpText: "空なら全言語" },
  { name: "term_follow", label: "許諾期間の決め方", type: "select",
    options: [{ value: "", label: "日付で決める" }, { value: "pub", label: "出版の個別条件書と同じ（更新を含む）" }].filter((o) => o.value),
    helpText: "出版とそろえるなら「出版の個別条件書と同じ」。紙は「（番号）の許諾期間と同じ（更新を含む）」になり、日付の欄は使わない" },
  { name: "term_start", label: "許諾開始", type: "date", showWhen: { field: "term_follow", anyOf: [""] } },
  { name: "term_end", label: "許諾終了", type: "date", showWhen: { field: "term_follow", anyOf: [""] },
    helpText: "開始・終了とも空なら「基本契約の有効期間中」" },
  { name: "fee_type", label: "対価の決め方", type: "select",
    options: [{ value: "rate", label: "料率" }, { value: "flat", label: "定額（一括）" }], helpText: "空なら料率" },
  { name: "rate", label: "料率（%）", showWhen: { field: "fee_type", anyOf: ["", "rate"] },
    helpText: "既定値はありません。契約どおりに入れる" },
  { name: "base", label: "算定の基礎（自社）", showWhen: [{ field: "actor", anyOf: ["", "own"] }, { field: "fee_type", anyOf: ["", "rate"] }],
    helpText: "空なら「商品の税抜希望小売価格 × 製造数量」（販売数量なら「税抜販売価格 × 販売数量」、"
      + "受領額なら「乙が販売サイトの運営者から当該販売の対価として現実に受領した金額（税抜）」）" },
  { name: "flat_amount", label: "金額（税別・円）", type: "number", showWhen: { field: "fee_type", anyOf: ["flat"] } },
  { name: "fee_note", label: "対価の補足", helpText: "例：見本・販促用の無償頒布分（製造数量の3%まで）は対象としない" },
  { name: "copyright", label: "著作権表示（01）", helpText: "作品に登録した表示が入る。違えば直す" },
  { name: "terms_no", label: "出版の個別条件書の番号（01）", helpText: "例：ARC-PUBT-2026-0041。無ければ空" }
];

/**
 * 海外翻訳出版のライセンス契約（documents/intl-license.ts）。列の名前は legacyAgreements / addendumWorks / invoiceItems が読む名前と一対一。
 */
const YES_NO = [{ value: "yes", label: "はい" }, { value: "no", label: "いいえ" }];
/** 基本契約の別表1：既存契約 1 本が 1 行（紙と電子は別の行）。決定のときに OUT の条件になり、基本契約に載る。 */
export const ILM_LEGACY_COLUMNS: Column[] = [
  { name: "work_id", label: "既存作品", type: "work", helpText: "台帳の作品から選ぶ。条件はこの作品に付く（選ばない行は紙にだけ出る）" },
  { name: "media", label: "形態", type: "select", options: [{ value: "print", label: "紙版" }, { value: "digital", label: "電子版" }], helpText: "空なら紙版" },
  { name: "agreement_en", label: "契約の名前（英語）", helpText: "空なら Translation Publishing License Agreement（電子は Electronic Publishing …）" },
  { name: "agreement_ja", label: "契約の名前（日本語）", helpText: "空なら 翻訳出版許諾契約書（電子は 翻訳物の電子出版許諾契約書）" },
  { name: "executed_on", label: "締結日", type: "date" },
  { name: "initial_end", label: "当初の期間の終了日", type: "date" },
  { name: "auto_renewed", label: "自動更新で継続", type: "select", options: YES_NO, helpText: "空なら「はい」" },
  { name: "advance", label: "前払金（支払済み）", type: "number", showWhen: { field: "media", anyOf: ["", "print"] }, helpText: "初刷定額に充当する額（契約の通貨の主単位）" },
  { name: "price", label: "販売定価", type: "number" },
  { name: "rate", label: "印税率（%）", type: "number", helpText: "空なら基本契約の印税率" },
  { name: "mg_copies", label: "最低保証部数", type: "number", showWhen: { field: "media", anyOf: ["", "print"] } },
  { name: "sold_copies", label: "累計販売部数（紙）", type: "number", showWhen: { field: "media", anyOf: ["", "print"] }, helpText: "締め日までの累計（第16条第7項(b)で引き継ぐ）" },
  { name: "unpublished", label: "未出版", type: "select", options: YES_NO, helpText: "「はい」の作品は第16条第9項（未出版の扱い）に出る" }
];
const ilmLegacySubtitle = (row: Row): string =>
  [show(row.work_title), row.media === "digital" ? "電子" : "紙", show(row.executed_on) ? `締結 ${show(row.executed_on)}` : "",
   Number(row.condition_id) > 0 ? "条件あり" : row.work_id ? "決定のときに条件を作る" : "紙にだけ出る"].filter(Boolean).join("・");

/** 作品追加覚書：追加する作品 1 つが 1 行。決定のときに紙版・電子版の OUT の条件になる。 */
export const ILA_WORK_COLUMNS: Column[] = [
  { name: "work_id", label: "作品（台帳）", type: "work", helpText: "条件はこの作品に付く。著作権表示が空なら作品の登録から写す" },
  { name: "original_title", label: "原題（紙に出す題名）", helpText: "空なら台帳の作品名" },
  { name: "authors", label: "著者・制作者" },
  { name: "copyright", label: "著作権表示" },
  { name: "print_price", label: "販売定価（紙版）", type: "number", helpText: "契約の通貨の主単位（KRW なら ウォン）" },
  { name: "digital_price", label: "販売定価（電子版）", type: "number" },
  { name: "print_rate", label: "紙版印税率（%）", type: "number", helpText: "空なら基本契約の印税率" },
  { name: "digital", label: "電子版", type: "select",
    options: [{ value: "", label: "含める（基本契約どおり）" }, { value: "含めない", label: "含めない（紙版のみ）" }],
    helpText: "基本契約で電子版を含めるときだけ効く。含めないと電子版の条件を作らず、覚書に「電子版：許諾しない」と出る" },
  { name: "digital_rate", label: "電子版印税率（%）", type: "number", helpText: "空なら基本契約の印税率" },
  { name: "mg_copies", label: "最低保証部数", type: "number", helpText: "空なら基本契約の部数。初刷定額＝販売定価×紙版印税率×この部数" },
  { name: "note_en", label: "注記（英語）" },
  { name: "note_ja", label: "注記（日本語）" }
];
const ilaWorkSubtitle = (row: Row): string => {
  const price = num(row.print_price); const rate = num(row.print_rate); const mg = num(row.mg_copies);
  return [show(row.original_title) || show(row.work_title),
    price !== null && rate !== null && mg !== null ? `初刷定額 ${(price * rate / 100 * mg).toLocaleString("ja-JP")}` : "",
    Number(row.print_condition_id) > 0 ? "条件あり" : "決定のときに条件を作る"].filter(Boolean).join("・");
};

/** 請求書：品目 1 つが 1 行。作品追加覚書の作品から種が入る。 */
export const ILI_ITEM_COLUMNS: Column[] = [
  { name: "description_en", label: "品目（英語）" },
  { name: "description_ja", label: "品目（日本語）" },
  { name: "quantity", label: "数量", type: "number", helpText: "初刷定額なら最低保証部数" },
  { name: "unit_price", label: "単価", type: "number", helpText: "初刷定額なら 販売定価×紙版印税率" },
  { name: "amount", label: "小計", type: "number", computed: true, helpText: "数量×単価から入る。手で直せば手の値" }
];

const sutUseSubtitle = (row: Row): string =>
  [show(row.work_title), row.actor === "sublicense" ? "再許諾" : "自社",
   row.actor !== "sublicense" && row.maker === "licensor" ? "制作：許諾者（自ら提供）"
     : row.actor !== "sublicense" && row.maker === "licensor_ordered" ? "制作：許諾者（発注書）" : "",
   row.actor !== "sublicense" && row.fee_type !== "flat" && row.count_basis === "sold" ? "販売数量"
     : row.actor !== "sublicense" && row.fee_type !== "flat" && row.count_basis === "received" ? "受領額" : "",
   row.fee_type === "flat" ? (show(row.flat_amount) ? `定額 ${show(row.flat_amount)}円` : "定額") : (show(row.rate) ? `${show(row.rate)}%` : "料率 未入力"),
   Number(row.condition_id) > 0 ? "条件明細あり" : "決定のときに条件明細を作る"].filter(Boolean).join("・");

/**
 * 行を列の値で並べる（空の行は後ろ。同じ値・空どうしは今の順のまま）。行に値が無ければ、自動で出た行
 * （seed）の同じ作品の値を使う（以前に手で直して保存した行には、あとから足した列が無い）。
 */
export function sortRows(rows: Row[], seed: Row[], key: string, desc = false): Row[] {
  const nameOf = (r: Row) => String(r.title ?? r.item_name ?? "").trim();
  const seedBy = new Map(seed.map((r) => [nameOf(r), r]));
  const valueOf = (r: Row) => String(r[key] ?? seedBy.get(nameOf(r))?.[key] ?? "").trim();
  return rows
    .map((r, i) => ({ r: { ...r, [key]: valueOf(r) || null }, i, v: valueOf(r) }))
    .sort((a, b) => {
      if (!a.v || !b.v) return (a.v ? 0 : 1) - (b.v ? 0 : 1) || a.i - b.i;
      return (desc ? b.v.localeCompare(a.v) : a.v.localeCompare(b.v)) || a.i - b.i;
    })
    .map((x) => x.r);
}

export const LINE_SECTIONS: Record<string, {
  title: string; columns: Column[]; intl?: Column[]; hint: string;
  /** 行の見出しに添える文字（条件から出た値の確認用）。 */
  subtitle?: (row: Row) => string;
  /** 並べ替えのボタン（列の値で並べる。空の行は後ろ）。 */
  sorters?: Array<{ key: string; label: string; desc?: boolean }>;
}> = {
  pub_titles: { title: "対象著作物（出版条件書の一覧）", columns: PUB_TITLE_COLUMNS, subtitle: pubTitleSubtitle,
           sorters: [{ key: "published_on", label: "発行日順に並べる" }, { key: "published_on", label: "新しい順", desc: true }],
           hint: "選んだ条件明細から、作品1点が1行。紙・電子の料率と独占区分は条件明細の写しで、"
               + "ここでは直せない（直すなら条件を直す）。著作権表示・共同著作・備考はここで入れる" },
  sut_uses: { title: "許諾する二次利用（決定のときに条件明細になる）", columns: SUT_USE_COLUMNS, subtitle: sutUseSubtitle,
           hint: "「行を足す」で、利用（商品化・映像化・データ販売など）を 1 行ずつ入れる。自社で行う分と再許諾する分は行を分ける。"
               + "自社の行は、作る者（当社／許諾者）と数量（製造数量／販売数量）を選ぶ。"
               + "決定すると、行ごとに条件明細（自社＝自社製造・自社販売、再許諾＝再許諾）ができて、この紙に結び付く" },
  ilm_legacy: { title: "別表1 既存契約（決定のときに条件になる）", columns: ILM_LEGACY_COLUMNS, subtitle: ilmLegacySubtitle,
           hint: "承継する既存契約を 1 本 1 行で入れる（同じ作品の紙と電子は別の行）。作品を選んだ行は、決定すると OUT の条件"
               + "（翻訳版再許諾。前払金は初刷定額への充当として前払に入る）ができて、この基本契約に載る" },
  ila_works: { title: "許諾作品（決定のときに条件になる）", columns: ILA_WORK_COLUMNS, subtitle: ilaWorkSubtitle,
           hint: "追加する作品を 1 行ずつ。印税率・最低保証部数が空なら基本契約の値。決定すると作品ごとに紙版・電子版の OUT の条件ができ、"
               + "この覚書の個別契約（ライセンス契約の下）に載る。請求書（初刷定額）の品目の種になる" },
  ili_items: { title: "請求の品目", columns: ILI_ITEM_COLUMNS,
           hint: "作品追加覚書の作品から初刷定額の行が入る（覚書の番号を欄で選べる）。手で直せる" },
  items: { title: "発注明細", columns: ITEM_COLUMNS, intl: INTL_ITEM_COLUMNS, subtitle: foldedSubtitle,
           hint: "予定明細（無ければ条件の総額）から組んだ行。帰属先・支払方法・納期・支払日はここで入れる。"
               + "定期支払は同じ内容の回を1行にまとめ、数量を回数として出す（額の違う回はそこで分かれる）" },
  delivery_line_items: { title: "納品明細", columns: INSPECTION_COLUMNS, subtitle: foldedSubtitle,
           hint: "選んだ実績が1行ずつ。検収金額が予定額と違えば変更履歴に出る。"
               + "業績連動の行は、別で計算した金額と根拠をここに入れる。"
               + "定期支払は同じ額の回を1行にまとめる（変更のあった回は分かれる）" },
  other_fees: { title: "その他手数料", columns: FEE_COLUMNS, intl: INTL_FEE_COLUMNS, hint: "無ければ空のまま" },
  expenses: { title: "経費", columns: EXPENSE_COLUMNS, intl: INTL_EXPENSE_COLUMNS, hint: "税込で入れる。無ければ空のまま" },
  rs_detail_rows: { title: "詳細書類の明細（別紙）", columns: STATEMENT_DETAIL_COLUMNS, subtitle: detailSubtitle,
           hint: "許諾先（OUT 条件）ごと・発売前の報告の版ごとに 1 行。初回製造予定数・現地での販売価格・発売予定日をここで入れる。"
               + "出版社・ブランド名・販売対象地域・印税率は条件から入る。別紙に出さない行は「この行を外す」" },
  rs_line_labels: { title: "計算書の行の見出し", columns: STATEMENT_LABEL_COLUMNS,
           hint: "選んだ実績が1行ずつ。金額と料率は計算から出すので直せない。"
               + "紙に出る文字だけを整える（相手に見せる呼び方が違うとき）" }
};

const num = (v: unknown) => { const n = Number(String(v ?? "").replace(/[^0-9.-]/g, "")); return Number.isFinite(n) ? n : null; };

export function LineItemsEditor(
  { name, seed, rows, intl, onChange, covers, ledger }: {
    name: string;
    /** 出版条件書の対象著作物を表で直したときの、台帳（条件明細）の保留中の変更。下書き保存・決定で当てる。 */
    ledger?: { pending: LedgerPending | null; set: (pending: LedgerPending | null) => void };
    /**
     * 発注明細の行ごとの「初版利用許諾料の対象」（A-085）。発注書で「初版…支払済み」の利用許諾条件を
     * 載せているときだけ渡す。条件から出た行（condition_id あり）にチェックを出す。
     */
    covers?: { selected: number[]; toggle: (conditionId: number, on: boolean) => void } | null;
    /** サーバが組んだ行。編集していないときはこれが本文になる。 */
    seed: Row[];
    /** 人が直した行。null なら未編集（種のまま）。 */
    rows: Row[] | null;
    intl?: boolean;
    onChange: (rows: Row[] | null) => void;
  }
) {
  const section = LINE_SECTIONS[name];
  if (!section) return null;
  const columns = intl && section.intl ? section.intl : section.columns;
  const edited = rows !== null;
  const current = rows ?? seed;
  /** 二次利用の作品をその場で作っている行（作ったらその行の作品にする）。 */
  const [derivingRow, setDerivingRow] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  /** 作品を選んだ：id と作品名を行に入れ、著作権表示が空なら作品の登録から写す。 */
  const pickWork = (i: number, col: Column, value: string, picked?: string | null) => {
    const id = Number(value) || null;
    const title = picked ?? "";
    onChange(current.map((r, j) => (j === i ? { ...r, [col.name]: id, work_title: id ? title : null } : r)));
    if (!id || show(current[i]?.copyright)) return;
    api.get<{ copyrightNotice?: string | null }>(`/works/${id}`).then((w) => {
      const notice = String(w.copyrightNotice ?? "").trim();
      if (notice) onChange(current.map((r, j) => (j === i ? { ...r, [col.name]: id, work_title: title, copyright: notice } : r)));
    }).catch(() => undefined);
  };

  const update = (i: number, col: Column, value: string) => {
    const next = current.map((r, j) => {
      if (j !== i) return r;
      const row: Row = { ...r, [col.name]: value === "" ? null : col.type === "number" ? num(value) : value };
      // 役務提供期間を手で直した行は、実績・条件から引き直さない（documents/template-context.ts の _typed）。
      if (name === "delivery_line_items" && (col.name === "term_start" || col.name === "term_end")) row[`${col.name}_typed`] = true;
      // 検収書：予定額と検収金額が違えば「金額変更の理由」の欄を出す（本文の変更履歴と同じ条件）。
      if (name === "delivery_line_items" && (col.name === "ordered_amount_ex_tax" || col.name === "inspected_amount_ex_tax")) {
        const o = num(row.ordered_amount_ex_tax); const a = num(row.inspected_amount_ex_tax);
        row.hasChange = o !== null && a !== null && o !== a;
      }
      // 数量×単価 → 金額。金額を手で直したときは触らない。
      if ((col.name === "quantity" || col.name === "unit_price") && name === "items") {
        const q = num(row.quantity); const u = num(row.unit_price);
        // 数量が小数だと端数が出る。金額は円の整数なので行ごとに四捨五入する。
        if (q !== null && u !== null) row.amount_ex_tax = roundAmount(q * u);
      }
      if ((col.name === "quantity" || col.name === "unit_price") && name === "ili_items") {
        const q = num(row.quantity); const u = num(row.unit_price);
        if (q !== null && u !== null) row.amount = Math.round(q * u * 100) / 100;
      }
      return row;
    });
    onChange(next);
  };

  return (
    <div className="panel fsec">
      {table && (
        <PubTitlesTable rows={current} seed={seed} onClose={() => setTable(false)} onApply={(r) => onChange(r)}
          pending={ledger?.pending ?? null} onLedgerPending={(p) => ledger?.set(p)} />
      )}
      <div className="panel-hd">
        <h2>{section.title}</h2>
        <span className={`src ${edited ? "manual" : "auto"}`}>{edited ? "手入力" : "自動"}</span>
        <span className="faint">{current.length} 行</span>
        <span className="row" style={{ marginLeft: "auto", gap: 6 }}>
          {edited && seed.length > 0 && (
            <button type="button" className="btn btn-sm" onClick={() => onChange(null)}>自動に戻す</button>
          )}
          {name === "pub_titles" && current.length > 0 && (
            <button type="button" className="btn btn-sm primary" onClick={() => setTable(true)}
                    title="作品を 1 行ずつの表で直す（料率・取り分・分配は台帳＝条件明細も直せる）">表で直す</button>
          )}
          {(section.sorters ?? []).map((s) => (
            <button key={s.label} type="button" className="btn btn-sm" disabled={current.length < 2}
                    title="紙の並び（番号の振り直しも含む）がこの順になる。値の無い行は後ろに回る"
                    onClick={() => onChange(sortRows(current, seed, s.key, s.desc === true))}>{s.label}</button>
          ))}
          <button type="button" className="btn btn-sm"
                  onClick={() => onChange([...current, {}])}>行を足す</button>
        </span>
      </div>
      <div className="panel-bd stack" style={{ gap: 10 }}>
        <div className="faint">{section.hint}</div>
        {ledger?.pending && (
          <div className="note warn">
            台帳（条件明細）の変更を保留しています：<b>{ledger.pending.summary}</b>。
            「下書きを保存」か「決定」を押したときに確定します（プレビューは確定したあとに変わります）。
            <span className="row" style={{ gap: 6, marginTop: 4 }}>
              <button type="button" className="btn btn-sm" onClick={() => setTable(true)}>表で見る・直す</button>
              <button type="button" className="btn btn-sm" onClick={() => ledger.set(null)}>保留を取り消す</button>
            </span>
          </div>
        )}
        {/* 手入力で固定された明細は、条件を直しても紙に反映されない。訂正版や開き直した下書きで
            「条件を直したのに金額が変わらない」と迷うので、ここで言って戻す口を出す（A-087）。 */}
        {edited && seed.length > 0 && (
          <div className="note warn">
            この明細は手入力で固定されています。条件明細を直しても、この文書には反映されません。
            条件から組み直すなら「自動に戻す」を押してください（手で直した行は消えます）。
            <button type="button" className="btn btn-sm" style={{ marginLeft: 8 }} onClick={() => onChange(null)}>自動に戻す</button>
          </div>
        )}
        {current.length === 0 && <div className="faint">行がありません</div>}
        {current.map((row, i) => (
          <div key={i} className="line-card">
            <div className="row" style={{ marginBottom: 6 }}>
              <b>{i + 1}. {show(row.item_name ?? row.title ?? row.expense_name ?? row.fee_name ?? row.category) || "（名前なし）"}</b>
              {section.subtitle && section.subtitle(row) && (
                <span className="faint" style={{ marginLeft: 8 }}>{section.subtitle(row)}</span>
              )}
              {name === "items" && covers && Number(row.condition_id) > 0 && (
                <label className="row" style={{ gap: 4, marginLeft: 12 }}
                       title="初版の利用許諾料がこの行の対価を兼ねる（利用許諾条件の表の「対象」・仮計算の注記・特約の対象に出る）">
                  <input type="checkbox" checked={covers.selected.includes(Number(row.condition_id))}
                         onChange={(e) => covers.toggle(Number(row.condition_id), e.target.checked)} />
                  <span className="faint">初版利用許諾料の対象</span>
                </label>
              )}
              <button type="button" className="linky" style={{ marginLeft: "auto" }}
                      onClick={() => onChange(current.filter((_, j) => j !== i))}>この行を外す</button>
            </div>
            <div className="line-grid">
              {columns.filter((c) => visible(c, row)).map((c) => (
                <label key={c.name} className={`field${c.type === "textarea" ? " wide" : ""}`}>
                  <span>{c.label}</span>
                  {c.type === "work" ? (
                    <>
                      <SearchSelect value={show(row[c.name])} emptyLabel="—" search={searchWorks}
                                    valueLabel={show(row.work_title) || null} placeholder="作品名の一部で探す"
                                    onChange={(v, o) => pickWork(i, c, v, o?.label ?? null)} />
                      {name === "sut_uses" && (
                        <button type="button" className="linky" style={{ alignSelf: "flex-start" }}
                                onClick={(e) => { e.preventDefault(); setDerivingRow(derivingRow === i ? null : i); }}>
                          {derivingRow === i ? "作るのをやめる" : "＋ シリーズ全体なら、二次利用の作品を作って選ぶ"}
                        </button>
                      )}
                    </>
                  ) : c.type === "select" ? (
                    <select value={show(row[c.name])} onChange={(e) => update(i, c, e.target.value)}>
                      <option value="">—</option>
                      {c.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  ) : c.type === "textarea" ? (
                    <>
                      <textarea rows={2} value={show(row[c.name])}
                                onChange={(e) => update(i, c, e.target.value)} />
                      {/* 仕様・備考も決めた言い回しを貼る欄。定型文から入れられる。 */}
                      <SnippetPicker value={show(row[c.name])}
                                     onInsert={(v) => update(i, c, v)} />
                    </>
                  ) : (
                    <>
                      <input type={c.type === "date" ? "date" : "text"}
                             inputMode={c.type === "number" ? "numeric" : undefined}
                             list={c.suggestions?.length ? `line-${name}-${c.name}-suggestions` : undefined}
                             value={show(row[c.name])} onChange={(e) => update(i, c, e.target.value)} />
                      {c.suggestions?.length ? (
                        <datalist id={`line-${name}-${c.name}-suggestions`}>
                          {c.suggestions.map((s) => <option key={s} value={s} />)}
                        </datalist>
                      ) : null}
                    </>
                  )}
                  {c.helpText && <small className="faint">{c.helpText}</small>}
                </label>
              ))}
            </div>
            {derivingRow === i && (
              <div style={{ marginTop: 8 }}>
                <DerivativeWorkForm initialCategory={show(row.category) || null}
                  onCancel={() => setDerivingRow(null)}
                  onDone={(made) => {
                    setDerivingRow(null);
                    const col = columns.find((x) => x.type === "work");
                    if (col) pickWork(i, col, String(made.id), made.title);
                  }} />
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
