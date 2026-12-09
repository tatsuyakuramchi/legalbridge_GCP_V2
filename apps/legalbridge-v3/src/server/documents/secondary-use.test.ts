import { test } from "node:test";
import assert from "node:assert/strict";
import { SECONDARY_USE_VARIABLES, SUT_USES_FIELD, payTiming, secondaryUseFieldShown, isSecondaryUseTemplate, secondaryUsePatch, secondaryUseWarnings, secondaryUses, useCode } from "./secondary-use.js";
import { secondaryUseBlocker, secondaryUseConditionName } from "./secondary-use-conditions.js";
import { buildTemplateContext, lineFieldsFor, templateWarnings } from "./template-context.js";

const rows = [
  { category: "商品化", work_id: 1, work_title: "星降る夜のはなし", copyright: "© 見本 太郎", terms_no: "ARC-PUBT-2026-0041", actor: "own",
    content: "アクリルスタンドの製造・販売", exclusivity: "exclusive", regions: "日本", languages: "日本語",
    term_start: "2026-12-01", term_end: "2029-11-30", fee_type: "rate", rate: "5", fee_note: "見本は対象としない" },
  { category: "商品化", work_id: 1, work_title: "星降る夜のはなし", actor: "sublicense", sublicensee: "株式会社サンプルグッズ",
    content: "再許諾先による製造・販売", exclusivity: "non_exclusive", regions: "日本を除く全世界", rate: "50%" },
  { category: "映像化", work_id: 2, work_title: "設定資料集", actor: "sublicense", sublicensee: "製作委員会", content: "テレビアニメーション", rate: 60 },
  { category: "その他", work_id: 1, work_title: "星降る夜のはなし", actor: "own", content: "原画展", fee_type: "flat", flat_amount: 300000 },
  {} // 中身の無い行は数えない
];
const context = (isV5Master: boolean) => ({
  condition: { counterparty: { name: "合同会社サンプルワークス", address: "東京都", kind: "corporate" } },
  company: { name: "株式会社アークライト" },
  masterAgreement: { no: "ARC-PUB-2026-1010", title: "出版等許諾基本契約書", datedTitle: "2026年9月24日付出版等許諾基本契約書", isV5Master }
});

test("二次利用追加条件書：ひな形の見分け・行の符号・明細の欄", () => {
  assert.equal(isSecondaryUseTemplate("secondary_use_terms"), true);
  assert.equal(isSecondaryUseTemplate("pub_license_terms_v5"), false);
  assert.deepEqual(lineFieldsFor("secondary_use_terms"), [SUT_USES_FIELD]);
  assert.deepEqual([0, 1, 25, 26, 27].map(useCode), ["A", "B", "Z", "AA", "AB"]);
});

test("二次利用追加条件書：行を読む（中身の無い行は落とす。料率の % は外す。定額と料率を分ける）", () => {
  const uses = secondaryUses({ [SUT_USES_FIELD]: rows });
  assert.deepEqual(uses.map((u) => u.code), ["A", "B", "C", "D"]);
  assert.deepEqual(uses.map((u) => u.actor), ["own", "sublicense", "sublicense", "own"]);
  assert.deepEqual(uses.map((u) => u.ratePct), [5, 50, 60, null]);
  assert.equal(uses[3]!.feeType, "flat"); assert.equal(uses[3]!.flatAmount, 300000);
  // 条件名：作品名｜利用区分（再許諾／再許諾先）
  assert.deepEqual(uses.map(secondaryUseConditionName), [
    "星降る夜のはなし｜商品化", "星降る夜のはなし｜商品化（再許諾／株式会社サンプルグッズ）", "設定資料集｜映像化（再許諾／製作委員会）", "星降る夜のはなし｜その他"]);
  assert.deepEqual(uses.map(secondaryUseBlocker), [null, null, null, null]);
});

test("二次利用追加条件書：旧基本契約向けは 許諾者・被許諾者と第4条、V5 向けは 甲・乙と第5条（欄で選べば欄が勝つ）", () => {
  const v4 = secondaryUsePatch(context(false), { [SUT_USES_FIELD]: rows });
  assert.equal(v4.isV5, false); assert.equal(v4.partyA, "許諾者"); assert.equal(v4.partyB, "被許諾者");
  assert.equal(v4.agreementTitle, "2026年9月24日付出版等許諾基本契約書"); assert.equal(v4.agreementNo, "ARC-PUB-2026-1010");
  const v5 = secondaryUsePatch(context(true), { [SUT_USES_FIELD]: rows });
  assert.equal(v5.isV5, true); assert.equal(v5.partyA, "甲"); assert.equal(v5.partyB, "乙");
  assert.equal(secondaryUsePatch(context(false), { [SUT_USES_FIELD]: rows, "基本契約の版": "V5（著作物利用許諾基本契約書V5）" }).isV5, true);
  assert.equal(secondaryUsePatch(context(true), { [SUT_USES_FIELD]: rows, "基本契約の版": "旧（出版等許諾基本契約書）" }).isV5, false);

  // 01 対象著作物：行に出てくる作品を 1 回ずつ。作品が 2 点以上なら、行にどの作品かを書く。
  assert.deepEqual((v4.works as any[]).map((w) => [w.no, w.title, w.copyright, w.termsNo]),
    [[1, "星降る夜のはなし", "© 見本 太郎", "ARC-PUBT-2026-0041"], [2, "設定資料集", "", ""]]);
  assert.equal(v4.multiWorks, true);
  const use = (code: string) => (v4.uses as any[]).find((u) => u.code === code);
  assert.equal(use("A").workRef, "星降る夜のはなし");
  assert.equal(use("A").actor, "被許諾者（自社）"); assert.equal(use("B").actor, "再許諾先（03）");
  assert.equal(use("A").scope, "日本／日本語"); assert.equal(use("C").scope, "全世界／全言語");
  assert.equal(use("A").term, "2026.12.1〜2029.11.30"); assert.equal(use("C").term, "基本契約の有効期間中");
  // 04 対価：自社＝算定の基礎 × 料率、再許諾＝実受領額 × 料率、定額＝金額。
  assert.equal(use("A").feeText, "商品の税抜希望小売価格 × 製造数量 × 5%。見本は対象としない。");
  assert.equal(use("B").feeText, "被許諾者が再許諾先から現実に受領した金額 × 50%。");
  assert.equal(use("D").feeText, "金 300,000円（税別）（一括）。"); assert.equal(use("D").feeLabel, "その他（定額）");
  assert.equal((v5.uses as any[])[1].feeText, "乙が再許諾先から現実に受領した金額 × 50%。");
  // 03・05 の対象：再許諾＝B・C、自社（料率）＝A、定額＝D。再許諾しないのは自社の全部（A・D）。
  assert.equal(v4.subCodes, "B・C"); assert.equal(v4.ownCodes, "A"); assert.equal(v4.flatCodes, "D"); assert.equal(v4.ownAllCodes, "A・D");
  assert.equal(v4.sublicensees, "B：株式会社サンプルグッズ　／　C：製作委員会");
  assert.equal(v4.hasSublicense, true); assert.equal(v4.hasOwn, true); assert.equal(v4.hasFlat, true);
});

test("二次利用追加条件書：監修は既定がみなし承認（10 営業日・催告後 5 営業日）。「協議する」を選べる。終了後の在庫は 12 か月", () => {
  const base = secondaryUsePatch(context(false), { [SUT_USES_FIELD]: rows });
  assert.equal(base.approvalDeemed, true); assert.equal(base.approvalDays, "10"); assert.equal(base.approvalDeemedDays, "5");
  assert.equal(base.sellOffMonths, "12");
  assert.equal(base.paySub, "翌々月末日"); assert.equal(base.advanceText, "");
  const talk = secondaryUsePatch(context(false), { [SUT_USES_FIELD]: rows, "回答がないとき": "協議する", "回答の期限": "15" });
  assert.equal(talk.approvalDeemed, false); assert.equal(talk.approvalDays, "15");
});

test("二次利用追加条件書：決定の前の注意（行が無い・条件明細にできない行・作る本数）と、条件明細にできない行の理由", () => {
  const none = secondaryUseWarnings(context(false), {});
  assert.equal(none.length, 1); assert.match(none[0]!.message, /行がありません/);
  const bad = [{ category: "商品化", content: "", actor: "own" }, { category: "映像化", work_id: 2, work_title: "設定資料集", actor: "sublicense", content: "アニメ", rate: "120" }];
  const w = secondaryUseWarnings(context(false), { [SUT_USES_FIELD]: bad }).map((x) => x.message);
  assert.ok(w.some((m) => m.startsWith("A（商品化）：対象著作物・利用の内容・料率が入っていません")));
  assert.ok(w.some((m) => m.startsWith("B（映像化）：料率（0〜100%）が入っていません")));
  assert.ok(w.some((m) => m.includes("条件明細を 2 本作り")));
  const uses = secondaryUses({ [SUT_USES_FIELD]: bad });
  assert.equal(secondaryUseBlocker(uses[0]!), "A（商品化）：対象著作物・料率（0〜100%）を入れてください");
  assert.equal(secondaryUseBlocker(uses[1]!), "B（映像化）：料率（0〜100%）を入れてください");
  // 条件明細が付いた行は、作る本数に数えない（訂正版で二重に作らない）。
  const made = secondaryUseWarnings(context(false), { [SUT_USES_FIELD]: rows.slice(0, 4).map((r, i) => ({ ...r, condition_id: 100 + i })) });
  assert.equal(made.some((x) => x.message.includes("条件明細を")), false);
  // 基本契約が無いと作れない。
  assert.ok(secondaryUseWarnings({ condition: {} }, { [SUT_USES_FIELD]: rows }).some((x) => x.message.includes("基本契約が選ばれていません")));
});

test("二次利用追加条件書：本文に渡す値と注意が、ひな形の切り替え口から届く", () => {
  const values = buildTemplateContext("secondary_use_terms", context(true) as any, {}, { [SUT_USES_FIELD]: rows });
  assert.equal((values as any).partyA, "甲"); assert.equal(((values as any).uses as any[]).length, 4);
  assert.ok(templateWarnings("secondary_use_terms", context(true) as any, { [SUT_USES_FIELD]: rows }).some((w) => w.message.includes("条件明細を 4 本作り")));
});

test("二次利用の作品（原作つき）を選んだ行：01 に原作が並び、02 の行に作品名と原作の点数。原作名が無ければ注意", () => {
  const ledger = {
    10: { id: 10, title: "シノビガミ グッズ", kind: "derivative", sourceTitle: "シノビガミシリーズ", copyright: null, termsNo: null,
          sources: [{ id: 101, title: "シノビガミ 基本ルールブック", copyright: "© 河嶋陶一朗", termsNo: "ARC-PUBT-2026-0101" },
                    { id: 102, title: "シノビガミ 流派ブック", copyright: null, termsNo: null }] },
    11: { id: 11, title: "名前の無いグッズ", kind: "derivative", sourceTitle: null, copyright: null, termsNo: null,
          sources: [{ id: 103, title: "別の本", copyright: null, termsNo: null }] }
  };
  const ctx = { ...context(false), secondaryWorks: ledger };
  const row = { category: "商品化", work_id: 10, work_title: "シノビガミ グッズ", actor: "own", content: "グッズの製造・販売", rate: "5",
                copyright: "© 冒険企画局" };
  const p = secondaryUsePatch(ctx, { [SUT_USES_FIELD]: [row] });
  // 01：グッズの作品ではなく原作を並べる。原作に表示が無ければ行の表示で埋める。番号は台帳の個別契約。
  assert.deepEqual((p.works as any[]).map((w) => [w.no, w.title, w.copyright, w.termsNo]), [
    [1, "シノビガミ 基本ルールブック", "© 河嶋陶一朗", "ARC-PUBT-2026-0101"],
    [2, "シノビガミ 流派ブック", "© 冒険企画局", ""]]);
  assert.equal((p.uses as any[])[0].workRef, "シノビガミ グッズ（シノビガミシリーズ・原作 2 点。01 のとおり）");
  // 原作名の無い二次利用の作品は、決定の前に注意。
  const warn = secondaryUseWarnings({ ...ctx }, { [SUT_USES_FIELD]: [{ ...row, work_id: 11, work_title: "名前の無いグッズ" }] });
  assert.ok(warn.some((w) => w.message.includes("原作名（計算書の件名）がありません")));
  assert.ok(!secondaryUseWarnings(ctx, { [SUT_USES_FIELD]: [row] }).some((w) => w.message.includes("原作名")));
  // 台帳に無い（引いていない）作品は、これまでどおり行の作品をそのまま並べる。
  const plain = secondaryUsePatch(context(false), { [SUT_USES_FIELD]: [row] });
  assert.deepEqual((plain.works as any[]).map((w) => w.title), ["シノビガミ グッズ"]);
  assert.equal((plain.uses as any[])[0].workRef, "");
});

test("入力欄は表の行に合わせて出す（再許諾・自社・定額の支払時期）", () => {
  const own = [{ category: "商品化", actor: "own", rate: "5" }];
  const sub = [{ category: "商品化", actor: "sublicense", rate: "50" }];
  const flat = [{ category: "映像化", actor: "own", fee_type: "flat", flat_amount: "1000000" }];
  assert.equal(secondaryUseFieldShown("主要条件", own), false);
  assert.equal(secondaryUseFieldShown("再許諾の支払時期", own), false);
  assert.equal(secondaryUseFieldShown("自社の支払時期", own), true);
  assert.equal(secondaryUseFieldShown("定額の支払時期", own), false);
  assert.equal(secondaryUseFieldShown("主要条件", sub), true);
  assert.equal(secondaryUseFieldShown("自社の支払時期", sub), false);
  assert.equal(secondaryUseFieldShown("定額の支払時期", flat), true);
  assert.equal(secondaryUseFieldShown("自社の支払時期", flat), false);
  assert.equal(secondaryUseFieldShown("原作表示", []), true);
  assert.ok(!SECONDARY_USE_VARIABLES.some((v) => v.name === "再許諾先"), "再許諾先は表の行だけで入れる");
});

test("許諾者（著者）が作ったデータを当社が売る行：作る者・販売数量。05〜08 の文がその行のときだけ入る", async () => {
  const { readFileSync } = await import("node:fs");
  const { renderDocumentHtml } = await import("./render.js");
  const html = readFileSync(new URL("../../../../../infra/v3/templates/secondary_use_terms.html", import.meta.url), "utf8");
  const data = { category: "その他", work_id: 1, work_title: "神我狩", actor: "own", maker: "licensor", count_basis: "sold",
    content: "著者が制作するシナリオデータ（PDF）の当社による販売", rate: "30" };
  const goods = { category: "商品化", work_id: 1, work_title: "神我狩", actor: "own", content: "アクリルスタンド", rate: "5" };

  const uses = secondaryUses({ [SUT_USES_FIELD]: [goods, data] });
  assert.deepEqual(uses.map((u) => [u.maker, u.countBasis, u.base]), [
    ["licensee", "made", "商品の税抜希望小売価格 × 製造数量"],
    ["licensor", "sold", "税抜販売価格 × 販売数量"]]);
  // 再許諾・定額の行では、作る者・数量は読まない（当社・製造数量のまま）。
  const odd = secondaryUses({ [SUT_USES_FIELD]: [
    { ...data, actor: "sublicense" }, { ...data, fee_type: "flat", flat_amount: "100000" }] });
  assert.deepEqual(odd.map((u) => [u.maker, u.countBasis]), [["licensee", "made"], ["licensor", "made"]]);

  const v = secondaryUsePatch(context(true), { [SUT_USES_FIELD]: [goods, data] });
  assert.equal(v.hasOwn, true); assert.equal(v.ownCodes, "A");
  assert.equal(v.hasSold, true); assert.equal(v.soldCodes, "B");
  assert.equal(v.hasLicensorMade, true); assert.equal(v.licensorCodes, "B");
  assert.equal((v.uses as any[])[1].makerNote, "制作：甲");
  assert.equal((v.uses as any[])[1].feeText, "税抜販売価格 × 販売数量 × 30%。");

  const paper = renderDocumentHtml(html, v);
  assert.match(paper, /制作：甲/);
  assert.match(paper, /各集計期間の販売数量（返品・返金を除く。）について、当該集計期間の翌四半期の末日までに支払う/);
  assert.match(paper, /B に用いるもの（データ等。以下「提供物」という。）は、甲が自らの判断で制作し、乙に提供する。甲による提供物の制作は、基本契約第12条の委託業務に当たらず/);
  assert.match(paper, /B で甲が制作して提供したものの著作権は甲に留保され/);
  assert.match(paper, /終了日以後の新規の販売を停止する/);
  // グッズだけの紙には入らない（r1 と同じ文面）。
  const plain = renderDocumentHtml(html, secondaryUsePatch(context(false), { [SUT_USES_FIELD]: [goods] }));
  for (const s of ["制作：", "集計期間とし", "が制作し", "が制作して提供した", "新規の販売を停止"]) assert.ok(!plain.includes(s), s);

  // 入力欄：販売数量の行があるときだけ集計期間・支払時期、許諾者が作る行があるときだけ確認期限。
  assert.equal(secondaryUseFieldShown("販売の集計期間", [goods]), false);
  assert.equal(secondaryUseFieldShown("販売の支払時期", [data]), true);
  assert.equal(secondaryUseFieldShown("自社の支払時期", [data]), false);
  assert.equal(secondaryUseFieldShown("提供物の確認期限", [goods]), false);
  assert.equal(secondaryUseFieldShown("提供物の確認期限", [data]), true);
  // 決定の前の注意：制作の報酬は別（特約か発注書）。
  assert.ok(secondaryUseWarnings(context(true), { [SUT_USES_FIELD]: [data] }).some((w) => /許諾者（自ら提供）」の行/.test(w.message)));
});

test("当社が BOOTH などで売る PDF：自社・受領額。03 は「再許諾しない」＋販売の委託、05 は乙が主語で重複しない", async () => {
  const { readFileSync } = await import("node:fs");
  const { renderDocumentHtml } = await import("./render.js");
  const html = readFileSync(new URL("../../../../../infra/v3/templates/secondary_use_terms.html", import.meta.url), "utf8");
  const pdf = { category: "その他（電子データ販売）", work_id: 1, work_title: "見本作品", actor: "own", maker: "licensor",
    count_basis: "received", content: "許諾者が制作するシナリオ PDF の当社による販売", regions: "全世界", languages: "日本語", rate: "15" };
  const [u] = secondaryUses({ [SUT_USES_FIELD]: [pdf] });
  assert.equal(u!.countBasis, "received"); assert.equal(u!.base, "");

  // 欄に文を丸ごと打っても「までに支払う。」は 1 回、主語は紙の呼び方。
  assert.equal(payTiming("被許諾者は、翌月末日までに支払う。"), "翌月末日");
  assert.equal(payTiming("当該集計期間の末日を含む月の翌月末日まで"), "当該集計期間の末日を含む月の翌月末日");
  assert.equal(payTiming("翌々月末日"), "翌々月末日");

  const v = secondaryUsePatch(context(true), { [SUT_USES_FIELD]: [pdf], "販売の支払時期": "被許諾者は、翌月末日までに支払う。" });
  const use = (v.uses as any[])[0];
  assert.equal(use.feeLabel, "その他（電子データ販売・自社）");
  assert.equal(use.feeText, "乙が販売サイトの運営者から当該販売の対価として現実に受領した金額（税抜） × 15%。");
  assert.equal(use.scope, "全世界／日本語");
  const paper = renderDocumentHtml(html, v);
  assert.match(paper, /乙は、本書による二次利用を第三者に再許諾しない。/);
  assert.match(paper, /乙は、A の製造・流通・販売を第三者に委託することができる（販売サイトの運営者に販売を委託することを含む。基本契約第5条第1項）。委託は再許諾にあたらない。/);
  assert.match(paper, /乙は、毎年1月1日〜3月31日、.*を集計期間とし、各集計期間に販売サイトの運営者から受領した金額について、翌月末日までに支払う。<\/td>/);
  assert.ok(!/までに支払う。までに支払う/.test(paper));
  assert.ok(!/被許諾者は/.test(paper.replace(/LICENSEE \/ 被許諾者/g, "")), "V5 の紙に「被許諾者は」が出ない");
  assert.match(paper, /A　販売<\/td><td>終了日以後の新規の販売を停止する/);
  assert.ok(!paper.replace(/<!--[\s\S]*?-->/g, "").includes("再許諾先"), "再許諾の行が無ければ再許諾先の話は出ない");

  // 言語が空なら注意（全言語＝翻訳したものまで入ると読める）。
  const noLang = secondaryUseWarnings(context(true), { [SUT_USES_FIELD]: [{ ...pdf, languages: "" }] });
  assert.ok(noLang.some((w) => /言語が空なので「全言語」/.test(w.message)));
  assert.ok(!secondaryUseWarnings(context(true), { [SUT_USES_FIELD]: [pdf] }).some((w) => /全言語/.test(w.message)));
  assert.equal(secondaryUseFieldShown("販売の支払時期", [pdf]), true);
});

test("許諾者が作る PDF（r4）：自ら提供／発注書で依頼、02 の既定の文、04 の二重の料率と「当社」の注意、07 の著作権表示、許諾期間、監修の行", async () => {
  const { readFileSync } = await import("node:fs");
  const { renderDocumentHtml } = await import("./render.js");
  const html = readFileSync(new URL("../../../../../infra/v3/templates/secondary_use_terms.html", import.meta.url), "utf8");
  const pdf = { category: "その他（電子データ販売）", work_id: 1, work_title: "見本作品", terms_no: "ARC-PUBT-2026-9020", actor: "own",
    maker: "licensor", count_basis: "received", regions: "全世界", languages: "日本語", rate: "50", term_follow: "pub",
    term_start: "2026-09-16", term_end: "2031-09-15" };
  const v = secondaryUsePatch(context(true), { [SUT_USES_FIELD]: [pdf] });
  const use = (v.uses as any[])[0];
  // 02：利用の内容が空なら既定の文（甲が作って提供した本PDF を、販売サイトで売れる。複製・アップロード・再ダウンロードを含む）。
  assert.match(use.content, /^乙は、甲が対象著作物をもとに制作して乙に提供したPDFその他の電子ファイル（以下「本PDF」という。）を、販売サイトで購入者に有償でダウンロード提供することができる。/);
  assert.match(use.content, /送信可能化を含む。）、購入者によるダウンロードおよび再ダウンロードを含む。$/);
  // 04：受領額 × 50%（料率は 1 回だけ）。
  assert.equal(use.feeText, "乙が販売サイトの運営者から当該販売の対価として現実に受領した金額（税抜） × 50%。");
  // 許諾期間：出版の個別条件書にそろえる（日付の欄より優先）。
  assert.equal(use.term, "ARC-PUBT-2026-9020の許諾期間と同じ（更新を含む）"); assert.equal(use.termIsDates, false);
  const paper = renderDocumentHtml(html, v);
  // 07：著作権表示の文が「表示を行う（基本契約第16条）。」で終わる（再許諾の行が無い紙）。
  assert.match(paper, /01 の著作権表示を行う（基本契約第16条）。/);
  assert.ok(!paper.replace(/<!--[\s\S]*?-->/g, "").includes("を行い（"), "本文に切れた文が無い（コメントは除く）");
  // 06：許諾者が自ら提供する行だけなら、監修（甲が見る）の行は出さない。回答は販売するかどうかに限る。
  assert.ok(!paper.includes("監修の対象")); assert.ok(!paper.includes("回答の期限")); assert.ok(!paper.includes("監修で承認した内容"));
  assert.match(paper, /回答は販売するかどうかに限り、乙は提供物の修正を求めない。/);
  assert.equal(secondaryUseFieldShown("監修の対象", [pdf]), false);
  assert.equal(secondaryUseFieldShown("監修の対象", [pdf, { category: "商品化", actor: "own", rate: "5" }]), true);
  // 発注書で依頼する行：制作は発注書（第12条）、報酬は別。
  const ordered = renderDocumentHtml(html, secondaryUsePatch(context(true), { [SUT_USES_FIELD]: [{ ...pdf, maker: "licensor_ordered" }] }));
  assert.match(ordered, /乙が基本契約第12条に基づき発行する発注書により甲に制作を委託し、甲が制作して乙に納入する。仕様・納期・報酬・検収および修正の範囲は、発注書による。/);
  assert.ok(!ordered.includes("委託業務に当たらず"));
  // 注意：算定の基礎に料率（二重に掛かる）、「当社」（定義していない）、発注書。
  const warn = (row: Record<string, unknown>) => secondaryUseWarnings(context(true), { [SUT_USES_FIELD]: [row] }).map((w) => w.message).join("\n");
  assert.match(warn({ ...pdf, base: "当社受領金額×料率" }), /算定の基礎に料率が入っています/);
  assert.match(warn({ ...pdf, base: "当社受領金額×料率" }), /「当社」はこの紙で定義していません。乙と書いてください/);
  assert.match(warn({ ...pdf, maker: "licensor_ordered" }), /発注書を出してください/);
  assert.ok(!/利用の内容が入っていません|利用の内容/.test(warn(pdf).split("\n").filter((m) => m.startsWith("A（")).join("")), "電子データ販売は既定の文があるので利用の内容の注意は出ない");
});
