/**
 * 定期払い（月次）：紙に出す品目名の型（2026-12-04）。
 *
 * 検収書・役務提供完了通知書の「品目・成果物」は、条件明細の名前そのままだと、相手の請求書の書き方
 * （「デザイン作成基本料金(2026年11月ご依頼分)」など）と合わないことがある。条件ごとに型を持たせ、回ごとに埋める。
 *   {品目名} … 条件明細の名前
 *   {年} {月} … 回の月（役務提供期間の開始。無ければ予定日）
 *   {期間}    … 回の役務提供期間（2026/11/1〜11/30）
 * 型が空なら、条件明細の名前のまま（これまでどおり）。画面からもサーバーからも同じ関数で組む。
 */
export const ITEM_TEMPLATE_TOKENS = ["{品目名}", "{年}", "{月}", "{期間}"] as const;

export function renderItemName(template: string | null | undefined,
                               v: { name: string; from?: string | null; to?: string | null; dueOn?: string | null }): string {
  const t = String(template ?? "").trim();
  if (!t) return v.name;
  const base = String(v.from || v.dueOn || "").slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(base);
  const span = (() => {
    const a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v.from ?? "").slice(0, 10));
    const b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v.to ?? "").slice(0, 10));
    if (!a || !b) return "";
    return `${Number(a[1])}/${Number(a[2])}/${Number(a[3])}〜${a[1] === b[1] ? "" : `${Number(b[1])}/`}${Number(b[2])}/${Number(b[3])}`;
  })();
  return t.replaceAll("{品目名}", v.name)
    .replaceAll("{年}", m ? String(Number(m[1])) : "")
    .replaceAll("{月}", m ? String(Number(m[2])) : "")
    .replaceAll("{期間}", span)
    .trim();
}
