/**
 * 発注書 r7 の 1 ページ目が収まるか（型・読み取り・文言）。Node の機能を使わないので画面の型からも読める。
 * Chromium で測るのは page-fit.ts。
 */

export const R7_FIRST_PAGE_LIMIT_MM = 268;
/** A4（210mm）− 左右の余白（12mm × 2）。@page の指定と同じ。 */
const PRINT_WIDTH_MM = 186;
/** 罫線や丸めの揺れ。これを超えて伸びたら収まっていない。 */
const TOLERANCE_MM = 0.5;

export interface PageFit {
  heightMm: number;
  limitMm: number;
  overflow: boolean;
  overMm: number;
}

export interface PageFitChecker {
  /** r7 の 1 ページ目の高さ。r7 でない本文（1 ページ目の表が無い）なら null。 */
  firstPage(html: string): Promise<PageFit | null>;
}

const MEASURE = `<script>(function(){
  var t = document.querySelector("table.r7-p1");
  document.documentElement.style.margin = "0"; document.body.style.margin = "0";
  document.body.style.width = "${PRINT_WIDTH_MM}mm";
  var mm = 96 / 25.4;
  var m = document.createElement("meta"); m.id = "lb-fit";
  m.setAttribute("content", t ? String(t.getBoundingClientRect().height / mm) : "none");
  document.head.appendChild(m);
})();</script>`;

/** 本文の終わりに測るスクリプトを足す。 */
export function withMeasure(html: string): string {
  return html.includes("</body>") ? html.replace(/<\/body>(?![\s\S]*<\/body>)/, `${MEASURE}</body>`) : html + MEASURE;
}

/** --dump-dom の結果から測った高さを読む。 */
export function readFit(dom: string): PageFit | null {
  const m = /id="lb-fit" content="([^"]*)"|content="([^"]*)" id="lb-fit"/.exec(dom);
  const raw = m ? (m[1] ?? m[2]) : null;
  if (!raw || raw === "none") return null;
  const heightMm = Math.round(Number(raw) * 10) / 10;
  if (!Number.isFinite(heightMm)) return null;
  const overMm = Math.max(0, Math.round((heightMm - R7_FIRST_PAGE_LIMIT_MM) * 10) / 10);
  return { heightMm, limitMm: R7_FIRST_PAGE_LIMIT_MM, overflow: heightMm > R7_FIRST_PAGE_LIMIT_MM + TOLERANCE_MM, overMm };
}

/** 測らない（試験・PDF を描かない環境）。 */
export class NoPageFit implements PageFitChecker {
  async firstPage(): Promise<PageFit | null> { return null; }
}

export function pageFitMessage(fit: PageFit): string {
  return `1 ページ目が収まりません（約 ${fit.overMm}mm 超過）。署名欄が 2 ページ目に押し出されます。`
    + "特記や補充・変更の表を短くするか、明細・特約（2 ページ目）へ移してください";
}
