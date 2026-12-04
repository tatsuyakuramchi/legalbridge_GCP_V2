import type { TemplateVariable } from "./binding.js";
import type { DetailRow } from "../royalty/release-reports.js";

/**
 * 利用許諾料計算書の「詳細書類」（別紙）。文書の欄で付ける・付けないを選ぶ（既定は付けない）。
 *
 * 中身は、計算書の実績が指す許諾先（OUT 条件）ごとに、現地の出版社・ブランド名、販売対象地域、
 * 初回製造予定数、現地での販売価格、発売予定日、現地出版社との印税率および算定条件。
 * 行は文脈の releaseDetails（issue-service が royalty/release-reports.ts の loadReleaseDetails で引く）。
 */
export const STATEMENT_DETAIL_FIELD = "詳細書類";
export const STATEMENT_DETAIL_ON = "付ける";
export const STATEMENT_DETAIL_OFF = "付けない";

export const STATEMENT_DETAIL_VARIABLE: TemplateVariable = {
  name: STATEMENT_DETAIL_FIELD,
  label: "詳細書類（別紙：現地の出版社・販売地域・初回製造予定数・販売価格・発売予定日・印税率）",
  type: "select",
  options: [STATEMENT_DETAIL_OFF, STATEMENT_DETAIL_ON],
  default: STATEMENT_DETAIL_OFF,
  helpText: "「付ける」にすると、実績の許諾先（OUT 条件）の条件と、条件の画面の「発売前の報告」から別紙を作って計算書の最後に付けます",
  noGuess: true
};

/** 欄を足す（データベースに同じ名前の宣言があればそちらが勝つ）。 */
export function withStatementDetail(declared: TemplateVariable[]): TemplateVariable[] {
  return declared.some((v) => v.name === STATEMENT_DETAIL_FIELD) ? declared : [...declared, STATEMENT_DETAIL_VARIABLE];
}

/** 欄が「付ける」か（空・ほかの値は付けない）。 */
export const statementDetailOn = (manual: Record<string, unknown>): boolean =>
  String(manual[STATEMENT_DETAIL_FIELD] ?? "").trim() === STATEMENT_DETAIL_ON;

/**
 * 本文に差す値。hasDetailAnnex が true のときだけ、ひな形が別紙「詳細書類」を出す。
 * 付けるにしたのに許諾先が無い（自社の出版だけの計算書）ときは、別紙を出さずに detailAnnexEmpty を立てる（警告に使う）。
 */
export function statementDetailPatch(context: Record<string, unknown>, manual: Record<string, unknown>): Record<string, unknown> {
  const rows = (Array.isArray(context.releaseDetails) ? context.releaseDetails : []) as DetailRow[];
  const on = statementDetailOn(manual);
  return { hasDetailAnnex: on && rows.length > 0, detailAnnex: on ? rows : [], detailAnnexEmpty: on && rows.length === 0 };
}
