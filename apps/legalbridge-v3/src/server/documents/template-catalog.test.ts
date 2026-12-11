import test from "node:test";
import assert from "node:assert/strict";
import { guideOf, placeholderValues, sampleHtml, sampleInputs, sortCatalog, toCatalogEntry, withSampleMark } from "./template-catalog.js";

test("ひな形一覧：区分と使う場面は表から、無いものは「その他」、部品はサンプルを出さない", () => {
  assert.equal(guideOf("pub_collected_license", "license").group, "利用許諾（IN）");
  assert.equal(guideOf("unknown_key", null).group, "その他");
  assert.equal(guideOf("terms_spot_2026_r2", null).noSample, true);
  const e = toCatalogEntry({ template_key: "terms_spot_2026_r2", label: "約款", is_active: true, version_no: 1, version_count: 1 });
  assert.equal(e.sample, false);
  const stopped = toCatalogEntry({ template_key: "pub_license_terms_v5", label: "V5", is_active: false, version_no: 3 });
  assert.equal(stopped.sample, false, "止めたひな形はサンプルを出さない");
});

test("ひな形一覧の並び：区分の順 → 有効 → 旧方式を後", () => {
  const rows = [
    { template_key: "royalty_statement", label: "計算書", is_active: true, version_no: 1 },
    { template_key: "pub_license_terms_v3", label: "あ旧", is_active: true, version_no: 1 },
    { template_key: "license_master_v5", label: "基本契約V5", is_active: true, version_no: 1 }
  ].map(toCatalogEntry);
  assert.deepEqual(sortCatalog(rows).map((r) => r.templateKey), ["license_master_v5", "pub_license_terms_v3", "royalty_statement"]);
});

test("サンプル：空いた文字の欄だけ〔欄の名前〕で埋め、全ページに見本を重ねる", () => {
  assert.deepEqual(sampleInputs([
    { name: "a", label: "許諾者名", type: "text", value: "" },
    { name: "b", label: "締結日", type: "date", value: "" },
    { name: "c", label: "地域", type: "text", value: "日本" }
  ]), { a: "〔許諾者名〕" });
  assert.deepEqual(placeholderValues([{ name: "x", label: "相手先", type: "text" } as never, { name: "rows", type: "array" } as never]),
    { x: "〔相手先〕", rows: [] });
  const html = withSampleMark("<html><head></head><body><p>本文</p></body></html>");
  assert.match(html, /<style data-lb-sample>[\s\S]*<\/head><body><div class="lb-sample-mark"/);
});

test("サンプル：プレビューを 2 回（欄を引いて埋める）、通らなければ欄の名前を差して描く", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const ok = await sampleHtml({
    preview: async (x) => { calls.push(x.manualInputs); return { html: "<body>P</body>", binding: { fields: [{ name: "n", label: "名", type: "text", value: "" }] } }; },
    source: async () => ({ label: "L", htmlSource: "<body>{{n}}</body>", variables: [] }),
    partials: async () => ({})
  }, "k");
  assert.equal(ok.mode, "preview");
  assert.deepEqual(calls, [{}, { n: "〔名〕" }]);
  const fb = await sampleHtml({
    preview: async () => { throw new Error("no"); },
    source: async () => ({ label: "L", htmlSource: "<body>{{n}}</body>", variables: [{ name: "n", label: "名", type: "text" } as never] }),
    partials: async () => ({})
  }, "k");
  assert.equal(fb.mode, "placeholder");
  assert.match(fb.html, /〔名〕/);
  assert.match(fb.html, /SAMPLE ／ 見本/);
});
