import Handlebars from "handlebars";
import { registerLegacyHelpers } from "./rendering.js";

/**
 * 文書のHTML描画。ヘルパは V2 からそのまま移植している（テンプレート本文と
 * ヘルパ名は互換境界なので変えない）。変わったのは値の供給元だけ。
 */
export function renderDocumentHtml(
  htmlSource: string,
  values: Record<string, unknown>,
  partials: Record<string, string> = {}
): string {
  const handlebars = Handlebars.create();
  registerLegacyHelpers(handlebars);
  for (const [name, source] of Object.entries(partials)) {
    handlebars.registerPartial(name, source);
  }
  const template = handlebars.compile(htmlSource, { strict: false, noEscape: false });
  return bakeSectionNumbers(template(values));
}

/**
 * 見出しの番号（1. 2. …）を文字として書き込む（発注書 r7。本文の目印 data-r7-num="text" があるときだけ）。
 *
 * もとは CSS のカウンタ（p.section-mark::before）で振っていたが、Word に貼ると番号が消える（CSS の生成内容は写らない）。
 * 描画のあとに p.section-mark の頭へ番号の文字を入れる。数え方は CSS のときと同じ：本文の頭から数え、
 * p.r7-renum（別紙の改ページ）で 1 からに戻す。目印の無い古い版（CSS で振る）には触らない（番号が二重にならない）。
 */
export function bakeSectionNumbers(html: string): string {
  if (!html.includes('data-r7-num="text"')) return html;
  let n = 0;
  // コメントの中の <p> は数えない（本文の注記に例として書いてあることがある）。
  return html.replace(/<!--[\s\S]*?-->|<p\b[^>]*\bclass="([^"]*)"[^>]*>/g, (tag, cls: string | undefined) => {
    if (cls === undefined) return tag;
    const classes = cls.split(/\s+/);
    if (classes.includes("r7-renum")) n = 0;
    if (!classes.includes("section-mark")) return tag;
    n += 1;
    return `${tag}<span class="r7-no">${n}. </span>`;
  });
}
