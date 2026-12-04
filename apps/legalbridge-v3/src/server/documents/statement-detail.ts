import type { TemplateVariable } from "./binding.js";
import type { DetailRow } from "../royalty/release-reports.js";

/**
 * 利用許諾料計算書の「詳細書類」（別紙）。文書の欄で付ける・付けないを選ぶ（既定は付けない）。
 *
 * 中身は、計算書の実績が指す許諾先（OUT 条件）ごとに、現地の出版社・ブランド名、販売対象地域、
 * 初回製造予定数、現地での販売価格、発売予定日、現地出版社との印税率および算定条件。
 * 行は文脈の releaseDetails（issue-service が royalty/release-reports.ts の loadReleaseDetails で引く）。
 * 初回製造予定数・販売価格・発売予定日は、計算書を作るときに文書の明細「詳細書類の明細」（rs_detail_rows）で入れる。
 */
export const STATEMENT_DETAIL_FIELD = "詳細書類";
export const STATEMENT_DETAIL_ON = "付ける";
export const STATEMENT_DETAIL_OFF = "付けない";
/** 文書の明細の名前（行 1 つが別紙の 1 行。画面は「詳細書類」が「付ける」のときだけ出す）。 */
export const STATEMENT_DETAIL_LINES = "rs_detail_rows";
/** 入れていない項目の表示。 */
export const DETAIL_BLANK = "未報告";

export const STATEMENT_DETAIL_VARIABLE: TemplateVariable = {
  name: STATEMENT_DETAIL_FIELD,
  label: "詳細書類（別紙：現地の出版社・販売地域・初回製造予定数・販売価格・発売予定日・印税率）",
  type: "select",
  options: [STATEMENT_DETAIL_OFF, STATEMENT_DETAIL_ON],
  default: STATEMENT_DETAIL_OFF,
  helpText: "「付ける」にすると、下に「詳細書類の明細」が出ます（初回製造予定数・販売価格・発売予定日をここで入れる）。"
    + "出版社・ブランド・地域・印税率は、許諾先（OUT 条件）と条件の画面の「発売前の報告」から入ります",
  noGuess: true
};

/** 欄を足す（データベースに同じ名前の宣言があればそちらが勝つ）。 */
export function withStatementDetail(declared: TemplateVariable[]): TemplateVariable[] {
  return declared.some((v) => v.name === STATEMENT_DETAIL_FIELD) ? declared : [...declared, STATEMENT_DETAIL_VARIABLE];
}

/** 欄が「付ける」か（空・ほかの値は付けない）。 */
export const statementDetailOn = (manual: Record<string, unknown>): boolean =>
  String(manual[STATEMENT_DETAIL_FIELD] ?? "").trim() === STATEMENT_DETAIL_ON;

/** 金額の表示（JPY は「18,000円」、ほかは「KRW 18,000」）。画面からも読むので、DB に触る部品を読み込まない。 */
export const money = (amount: number, currency: string): string => {
  const digits = Number.isInteger(amount) ? 0 : 2;
  const n = amount.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: 2 });
  return currency === "JPY" ? `${amount.toLocaleString("ja-JP")}円` : `${currency} ${n}`;
};

type Row = Record<string, unknown>;
const text = (v: unknown) => String(v ?? "").trim();
const rowsOf = (context: Record<string, unknown>) =>
  (Array.isArray(context.releaseDetails) ? context.releaseDetails : []) as DetailRow[];

/** 文書の明細の種（別紙の行ごとに 1 行。入れる 3 項目は空、通貨は OUT 条件の通貨）。 */
export function detailSeedRows(context: Record<string, unknown>): Row[] {
  return rowsOf(context).map((r) => ({
    key: r.key,
    title: r.publisher,
    subtitle: [r.workTitle, r.editionLabel, r.territory, r.conditionNo].filter(Boolean).join("・"),
    firstPrintQty: "", retailPrice: "", priceCurrency: r.currency, releaseOn: ""
  }));
}

const numberOf = (v: unknown): number | null => {
  const s = text(v).replace(/[,，\s]/g, "");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

/** 明細の 1 行を、別紙に出す文字にする（空は「未報告」。数にならない値は打った文字のまま）。 */
export function detailEntryText(entry: Row | undefined, currency: string): Pick<DetailRow, "firstPrintQty" | "retailPrice" | "releaseOn"> {
  const qtyRaw = text(entry?.firstPrintQty);
  const qty = numberOf(qtyRaw);
  const priceRaw = text(entry?.retailPrice);
  const price = numberOf(priceRaw);
  const cur = (text(entry?.priceCurrency) || currency || "JPY").toUpperCase();
  return {
    firstPrintQty: !qtyRaw ? DETAIL_BLANK : qty === null ? qtyRaw : `${qty.toLocaleString("ja-JP")} 部`,
    retailPrice: !priceRaw ? DETAIL_BLANK : price === null ? priceRaw : money(price, cur),
    releaseOn: text(entry?.releaseOn) || DETAIL_BLANK
  };
}

/**
 * 別紙の行に、文書の明細で入れた 3 項目を重ねる。明細を直していれば、その行（key）だけを並べる
 * （「この行を外す」で外した行は別紙にも出ない）。直していなければ全行、3 項目は「未報告」。
 */
export function mergeDetailEntries(rows: DetailRow[], entries: unknown): DetailRow[] {
  const typed = Array.isArray(entries) ? (entries as Row[]) : null;
  if (!typed) return rows.map((r) => ({ ...r, ...detailEntryText(undefined, r.currency) }));
  const byKey = new Map(rows.map((r) => [r.key, r]));
  return typed.flatMap((entry) => {
    const row = byKey.get(text(entry.key));
    return row ? [{ ...row, ...detailEntryText(entry, row.currency) }] : [];
  });
}

/**
 * 本文に差す値。hasDetailAnnex が true のときだけ、ひな形が別紙「詳細書類」を出す。
 * 付けるにしたのに許諾先が無い（自社の出版だけの計算書）ときは、別紙を出さずに detailAnnexEmpty を立てる（警告に使う）。
 */
export function statementDetailPatch(context: Record<string, unknown>, manual: Record<string, unknown>): Record<string, unknown> {
  const on = statementDetailOn(manual);
  const rows = on ? mergeDetailEntries(rowsOf(context), manual[STATEMENT_DETAIL_LINES]) : [];
  return { hasDetailAnnex: on && rows.length > 0, detailAnnex: rows, detailAnnexEmpty: on && rowsOf(context).length === 0 };
}
