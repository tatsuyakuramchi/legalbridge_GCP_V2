import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderDocumentHtml } from "./render.js";
import { pubTermsPatch, pubTitleSeeds, pubTermsWarnings, rowBlockerOf } from "./pub-terms.js";
import {
  LUMP_PAY_ARTICLE_TEXT, lumpFeeArticleText, lumpProblem, lumpRateText, lumpScheduleText, payRuleText, readPubFeeMode,
  type LumpInstallment
} from "./pub-lump.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const infra = (p: string) => readFileSync(path.resolve(here, "../../../../../infra/v3/", p), "utf8");

/** infra/v3/245 と同じ差し込み（テンプレートの本文に一括払いの行を足す）。 */
function withLumpRows(html: string, v5: boolean): string {
  const art4 = v5 ? '</table>\n\n<h2><span class="no">05</span>' : "{{/if}}{{/if}}{{/unless}}\n</table>";
  const art5 = v5 ? '  <tr><td class="k">消費税・源泉</td>' : "  <tr><th>消費税</th>";
  assert.equal(html.split(art4).length, 2, "第４条の差し込み位置が 1 か所");
  assert.equal(html.split(art5).length, 2, "第５条の差し込み位置が 1 か所");
  const row = (v: string) => v5 ? `  {{#if hasLumpFee}}<tr><td class="k">一括払い</td><td>{{${v}}}</td></tr>{{/if}}\n`
    : `  {{#if hasLumpFee}}<tr><th>一括払い</th><td>{{${v}}}</td></tr>{{/if}}\n`;
  const four = v5 ? row("lumpFeeText") + art4 : "{{/if}}{{/if}}{{/unless}}\n" + row("lumpFeeText") + "</table>";
  return html.replace(art4, four).replace(art5, row("lumpPayText") + art5);
}

const inst = (over: Partial<LumpInstallment>[]): LumpInstallment[] =>
  over.map((o, i) => ({ seq: i + 1, amount: 100000, payRule: "after_release", payOn: null, ...o }));

test("一括払いの文：欄・回ごとの支払時期・第４条", () => {
  assert.equal(readPubFeeMode(null), "royalty");
  assert.equal(readPubFeeMode("lump_advance"), "lump_advance");
  assert.equal(payRuleText({ payRule: "after_release", payOn: null }, "print"), "刊行日を含む月の翌月末日");
  assert.equal(payRuleText({ payRule: "after_release", payOn: null }, "digital"), "配信開始予定日を含む月の翌月末日");
  assert.equal(payRuleText({ payRule: "on_date", payOn: "2027-03-31" }, "print"), "2027年3月31日");
  assert.equal(lumpRateText("lump", "10%", "300,000円"), "一括 300,000円");
  assert.equal(lumpRateText("lump_advance", "10%", "300,000円"), "10%（一括 300,000円を前払い）");
  assert.equal(lumpRateText("lump_separate", "10%", "300,000円"), "10%＋一括 300,000円");
  assert.equal(lumpScheduleText("print", inst([{ amount: 300000 }])), "紙の一括 300,000円（刊行日を含む月の翌月末日までに支払う）");
  assert.equal(lumpScheduleText("digital", inst([{ amount: 100000, payRule: "on_date", payOn: "2027-01-31" }, { amount: 200000 }])),
    "電子の一括 300,000円：1回目 100,000円（2027年1月31日まで）・2回目 200,000円（配信開始予定日を含む月の翌月末日まで）");
  // 第４条は使っている払い方の分だけ。
  const lumpOnly = lumpFeeArticleText(["lump"]);
  assert.match(lumpOnly, /料率による許諾料は発生しない/);
  assert.doesNotMatch(lumpOnly, /前払い/);
  assert.match(lumpFeeArticleText(["lump_advance", "royalty"]), /累計額が一括許諾料の額を超えた分を支払う/);
  assert.match(lumpFeeArticleText(["lump_separate"]), /一括許諾料とは別に/);
  assert.equal(lumpFeeArticleText(["royalty"]), "");
  // 保存の前の確かめ。
  assert.equal(lumpProblem("royalty", [], false), null);
  assert.match(lumpProblem("lump", [], false)!, /1 つ以上/);
  assert.match(lumpProblem("lump", inst([{ payRule: "on_date", payOn: null }]), false)!, /期日/);
  assert.match(lumpProblem("lump_separate", inst([{}]), false)!, /料率/);
  assert.equal(lumpProblem("lump", inst([{}]), false), null);
});

// ---------------------------------------------------------------- 条件書（V5・V3）に出す
const cond = (over: Record<string, any>) => ({
  direction: "in", kind: "license", pricingModel: "revenue_rate", currency: "JPY",
  exclusivity: "exclusive", exclusivityLabel: "独占", notes: null, counterpartyId: 5,
  termStart: "2026-12-01", termEnd: "2031-11-19",
  scopes: { region: ["全世界"], language: ["日本語"], media: [] as string[] }, ...over
});
const ctxWith = (print: Record<string, any>, digital: Record<string, any>) => {
  const ctx: Record<string, any> = {
    document: { number: "ARC-PUBT-2026-0301", issuedOn: "2026-12-04" },
    company: { name: "株式会社サンプル", address: "東京都千代田区", rep: "代表取締役 乙山 乙子" },
    agreement: { no: "ARC-LIC-2026-0101", title: "著作物利用許諾基本契約書", kind: "master", isV5Master: true },
    contacts: [], owner: null, bank: null,
    conditions: [
      cond({ id: 1, conditionNo: "CL-1", name: "月の本", workId: 10, work: { title: "月の本" }, ratePct: 10, usageType: "pub_print", ...print }),
      cond({ id: 2, conditionNo: "CL-2", name: "月の本", workId: 10, work: { title: "月の本" }, ratePct: 20, usageType: "pub_digital", ...digital })
    ]
  };
  ctx.condition = { ...ctx.conditions[0], counterparty: { name: "甲野 甲太", kind: "individual", address: "東京都", withholding: true } };
  return ctx;
};
const render = (html: string, ctx: Record<string, any>) => {
  const rows = pubTitleSeeds(ctx).map((r: Record<string, unknown>) => ({ ...r, copyright: "© 甲", third_party: "なし" }));
  const m = { pub_titles: rows };
  const values: Record<string, any> = { taxRate: 10, BANK_INFO: "", ...m, ...pubTermsPatch(ctx, m) };
  return { values, out: renderDocumentHtml(html, values) };
};

test("条件書：紙は一括だけ（2 回）、電子は一括＋ロイヤリティ（前払い）。一覧・備考・第４条・第５条", () => {
  const ctx = ctxWith(
    { pricingModel: "fixed", ratePct: null, flatAmount: 300000, pubFeeMode: "lump",
      lumpInstallments: inst([{ amount: 100000, payRule: "on_date", payOn: "2027-01-31" }, { amount: 200000 }]) },
    { pubFeeMode: "lump_advance", agAmount: 50000, lumpInstallments: inst([{ amount: 50000 }]) });
  assert.equal(rowBlockerOf(ctx.conditions[0]), null, "一括だけ（定額）の条件も一覧に載る");
  const html = withLumpRows(infra("templates/pub_license_terms_v5.html"), true);
  const { values, out } = render(html, ctx);
  const title = (values.titles as Array<Record<string, any>>)[0]!;
  assert.equal(title.printRate, "一括 300,000円");
  assert.equal(title.digitalRate, "20%（一括 50,000円を前払い）");
  assert.match(String(title.note), /紙の一括 300,000円：1回目 100,000円（2027年1月31日まで）・2回目 200,000円（刊行日を含む月の翌月末日まで）/);
  assert.match(String(title.note), /電子の一括 50,000円（配信開始予定日を含む月の翌月末日までに支払う）/);
  assert.equal(values.hasLumpFee, true);
  // 紙は一括だけなので、第５条の紙（刷ごとの支払）の行は「—」。電子はロイヤリティがあるので残る。
  assert.equal(values.hasPrintMedia, false);
  assert.equal(values.hasDigitalMedia, true);
  assert.match(out, /<td class="k">一括払い<\/td><td>一覧の「紙」「電子」欄に「一括」の金額を記載した作品は/);
  assert.match(out, /料率を併記しないものは、一括許諾料をもって当該媒体の許諾料の全部とし/);
  assert.match(out, /「前払い」とあるものは/);
  assert.ok(out.includes(LUMP_PAY_ARTICLE_TEXT));
  assert.match(out, /一括 300,000円/);
  assert.doesNotMatch(out, /\{\{|\}\}/);
});

test("条件書：一括の無い文書は見た目が変わらない（一括払いの行が出ない）", () => {
  const ctx = ctxWith({}, {});
  for (const [file, v5] of [["templates/pub_license_terms_v5.html", true], ["templates/pub_license_terms_v5_annex.html", true]] as const) {
    const plain = render(infra(file), ctx).out;
    const lumpy = render(withLumpRows(infra(file), v5), ctx).out;
    // 隠れた {{#if}} の行が空白だけの行として残るだけ（表示は変わらない）。
    const squash = (h: string) => h.split("\n").filter((l) => l.trim() !== "").join("\n");
    assert.equal(squash(lumpy), squash(plain), file);
  }
  assert.equal(render(infra("templates/pub_license_terms_v5.html"), ctx).values.hasLumpFee, false);
});

test("条件書：別建ては「料率＋一括」。料率の無い一括＋ロイヤリティは載せない。作品ごとに番号の形は注意", () => {
  const ctx = ctxWith({ pubFeeMode: "lump_separate", lumpInstallments: inst([{ amount: 80000 }]) }, {});
  const title = (render(infra("templates/pub_license_terms_v5.html"), ctx).values.titles as Array<Record<string, any>>)[0]!;
  assert.equal(title.printRate, "10%＋一括 80,000円");
  assert.equal(title.digitalRate, "20%");
  // 料率でない（定額）のに一括だけでない条件は、これまでどおり載せない。
  assert.match(String(rowBlockerOf({ ...ctx.conditions[0], pricingModel: "fixed", pubFeeMode: "lump_separate" })), /計算方式が料率ではありません/);
  // 回が付いていない（表が無い DB など）ときは、定額を 1 回として読む。
  const fallback = ctxWith({ pricingModel: "fixed", ratePct: null, flatAmount: 120000, pubFeeMode: "lump" }, {});
  const t2 = (render(infra("templates/pub_license_terms_v5.html"), fallback).values.titles as Array<Record<string, any>>)[0]!;
  assert.equal(t2.printRate, "一括 120,000円");
  assert.ok(pubTermsWarnings(ctx, "pub_license_terms_multi").some((w) => /一括払いの条文がありません/.test(w.message)));
  assert.ok(!pubTermsWarnings(ctx, "pub_license_terms_v5").some((w) => /一括払いの条文がありません/.test(w.message)));
});

test("条件書：許諾者経由の取り分の人を受取人にしたら、その人宛ては作らないと警告する", () => {
  const shares = [{ partyId: 5, name: "許諾者", sharePpm: 900000 }, { partyId: 7, name: "経由の人", sharePpm: 100000, viaCounterparty: true }];
  const ctx = ctxWith({ counterpartyId: 5, shares, distribution: "direct" }, { counterpartyId: 5, shares, distribution: "direct" });
  const via = (c: Record<string, any>) => pubTermsWarnings(c, "pub_license_terms_v3").some((w) => /許諾者経由の取り分です/.test(w.message));
  assert.equal(via({ ...ctx, payee: { partyId: 7, name: "経由の人" } }), true);
  assert.equal(via({ ...ctx, payee: null }), false, "相手先宛てなら警告しない");
  const direct = ctxWith({ counterpartyId: 5, shares: shares.map((s) => ({ ...s, viaCounterparty: false })) }, {});
  assert.equal(via({ ...direct, payee: { partyId: 7, name: "経由の人" } }), false, "当社から直接払う取り分なら受取人宛てでよい");
});

test("条件書の一覧：条件に繋がった行の原著作物名はいつも今の作品名（引き継いだ行に古い名前が残っていても）", () => {
  const ctx = ctxWith({}, {});
  const rows = pubTitleSeeds(ctx).map((r) => ({ ...r, title: "ＴＲＰＧルールブック　月の本", item_name: "ＴＲＰＧルールブック　月の本" }));
  const titles = pubTermsPatch(ctx, { pub_titles: [...rows, { title: "手で足した本", edition: "" }] }).titles as Array<Record<string, any>>;
  assert.deepEqual(titles.map((t) => t.title), ["月の本", "手で足した本"], "手で足した行は書いてある名前");
});
