import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { ChromiumPageFit, pageFitMessage, readFit, withMeasure } from "./page-fit.js";

test("1 ページ目の高さを DOM から読む（268mm を 0.5mm 超えたら収まっていない）", () => {
  assert.deepEqual(readFit('<meta id="lb-fit" content="268.2">'), { heightMm: 268.2, limitMm: 268, overflow: false, overMm: 0.2 });
  const over = readFit('<meta content="290.04" id="lb-fit">')!;
  assert.equal(over.overflow, true);
  assert.equal(over.overMm, 22);
  assert.match(pageFitMessage(over), /約 22mm 超過/);
  assert.equal(readFit('<meta id="lb-fit" content="none">'), null, "r7 でない本文");
  assert.equal(readFit("<html></html>"), null);
});

test("測るスクリプトは最後の </body> の前に入る", () => {
  const html = withMeasure("<html><body><p>x</p></body></html>");
  assert.match(html, /<p>x<\/p><script>[\s\S]*table\.r7-p1[\s\S]*<\/script><\/body><\/html>$/);
});

// 実際の Chromium で測る（ある環境だけ。本番の PDF と同じブラウザ）。
const chrome = process.env.CHROMIUM_PATH ?? ["/opt/pw-browsers/chromium-1243/chrome-linux64/chrome", "/usr/bin/chromium-browser"]
  .find((p) => existsSync(p));
// 表の固定の高さは 262mm（下に 6mm の余裕。2026-12-03）。収まるかの上限は 268mm のまま。
test("Chromium で r7 の 1 ページ目を測る：収まる本文は 262mm（固定の高さ）、行が多ければ超過", { skip: !chrome }, async () => {
  const css = readFileSync(new URL("../../../../../infra/v3/templates/purchase_order_r7_css.txt", import.meta.url), "utf8");
  const page = (rows: number) => `<html><head><meta charset="utf-8"><style>${css}</style></head><body>
    <table class="r7-p1" cellspacing="0" cellpadding="0"><tr><td class="r7-top">${"<p>行</p>".repeat(rows)}</td></tr>
    <tr><td class="r7-bottom"><p>署名欄</p></td></tr></table></body></html>`;
  const fit = new ChromiumPageFit(chrome);
  const ok = await fit.firstPage(page(5));
  assert.equal(ok?.overflow, false);
  assert.ok(Math.abs((ok?.heightMm ?? 0) - 262) < 1, String(ok?.heightMm));
  const over = await fit.firstPage(page(200));
  assert.equal(over?.overflow, true);
  assert.equal(await fit.firstPage("<html><body>r7 ではない</body></html>"), null);
});
