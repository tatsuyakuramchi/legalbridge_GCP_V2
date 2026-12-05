import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { FakeDatabase } from "../core/fake-db.js";
import { isLumpLine, monthSpanOf, publishingStatementPatch, royaltyStatementPatch, type BundleLine } from "../documents/royalty-patch.js";
import { renderDocumentHtml } from "../documents/render.js";
import { isPublishingBundle, PUB_STATEMENT_KEY, StatementIssuer } from "./statement-issue.js";
import { businessUnitOf, resolveLegacyVariable } from "../documents/legacy-variables.js";
import { isRoyaltyStatementKey } from "../documents/settlement-docs.js";

/** 出版の行（電子 2 作品・紙 1 作品）。額は行ごとに切り捨て済み（事業部の Excel と同じ）。 */
const line = (over: Partial<BundleLine>): BundleLine => ({
  conditionId: 7, eventId: 1, contractTitle: "", contractNumber: "ARC-PUBT-2026-1006", conditionName: "",
  methodLabel: "売上報告ベース", salesJpy: 0, ratePct: 15, paymentJpy: 0, basisNote: "",
  masterNumber: "ATT-2026-00069", media: "電子", workTitle: "ケダモノオペラ", ...over
});
const LINES: BundleLine[] = [
  line({ eventId: 1, period: "2025年4月分", store: "Kindle", unitPrice: 1980, quantity: 7, salesJpy: 13860, paymentJpy: 2079 }),
  line({ eventId: 2, period: "2025年3月分", store: "DLsite", unitPrice: 1980, quantity: 5, salesJpy: 9900, paymentJpy: 1485 }),
  line({ eventId: 3, period: "2026年8月分", store: "BOOKWALKER", unitPrice: 2200, quantity: 3, salesJpy: 6600, paymentJpy: 990,
         workTitle: "ケダモノオペラ　サプリメント　花嫁", contractNumber: "ARC-PUBT-2026-1007" }),
  line({ eventId: 4, conditionId: 8, media: "紙", period: null, occurredOn: "2025-11-30", store: null, unitPrice: 3300,
         quantity: 900, salesJpy: 2970000, ratePct: 10, paymentJpy: 297000, basisNote: "対象期間 2025年11月分・第3刷" })
];

test("出版の計算書：作品 × 媒体で要約 1 行。集計期間は報告月の端、数量・売上・許諾料は合計", () => {
  const p = publishingStatementPatch(LINES, { tax: 30155, withholding: 30789, netTransfer: null });
  const works = p.pubWorks as Array<Record<string, unknown>>;
  assert.deepEqual(works.map((w) => [w.title, w.media, w.period, w.quantityStr, w.salesStr, w.rate, w.feeStr, w.rowCount]), [
    ["ケダモノオペラ", "電子", "2025年3月分〜2025年4月分", "12", "23,760", "15%", "3,564", 2],
    ["ケダモノオペラ", "紙", "2025年11月分", "900", "2,970,000", "10%", "297,000", 1],
    ["ケダモノオペラ　サプリメント　花嫁", "電子", "2026年8月分", "3", "6,600", "15%", "990", 1]
  ]);
  assert.equal(p.pubPeriodLabel, "2025年3月分〜2026年8月分");
  assert.equal(p.pubMediaLabel, "紙媒体出版・電子書籍配信");
  assert.equal(p.pubMasterNo, "ATT-2026-00069");
  assert.equal(p.pubTermsNo, "ARC-PUBT-2026-1006・ARC-PUBT-2026-1007");
  assert.equal(p.pubTotalFeeStr, "301,554");
  assert.equal(p.pubTotalIncTaxStr, "331,709");
  assert.equal(p.pubHasWithholding, true);
  assert.equal(p.pubNetTransferStr, "300,920", "差引振込額＝税込 − 源泉");

  // 別紙：作品ごとに報告月順、最初の行だけ作品名、紙は但し書き。
  const annex = p.pubAnnex as Array<{ title: string; rows: Array<Record<string, unknown>>; subtotalFeeStr: string }>;
  assert.deepEqual(annex[0].rows.map((r) => [r.first, r.period, r.detail, r.unitPriceStr, r.quantityStr, r.feeStr]), [
    [true, "2025年3月分", "DLsite", "1,980", "5", "1,485"],
    [false, "2025年4月分", "Kindle", "1,980", "7", "2,079"]
  ]);
  assert.equal(annex[0].subtotalFeeStr, "3,564");
  assert.deepEqual([annex[1].rows[0].period, annex[1].rows[0].detail], ["2025-11-30", "第3刷"]);
});

test("出版の計算書：回の期間（statementPeriod）があれば、売上の無い月があっても対象期間は回の期間", () => {
  const ROUND = "2025年3月〜2026年8月";
  const p = publishingStatementPatch(LINES.map((l) => ({ ...l, statementPeriod: ROUND })), { tax: 0, withholding: 0, netTransfer: null });
  const works = p.pubWorks as Array<Record<string, unknown>>;
  assert.deepEqual(works.map((w) => w.period), [ROUND, ROUND, ROUND], "作品ごとに売上の月の端でずれない");
  assert.equal(p.pubPeriodLabel, ROUND);
  // 別紙の行は販売月のまま。
  const annex = p.pubAnnex as Array<{ rows: Array<Record<string, unknown>> }>;
  assert.deepEqual(annex[0].rows.map((r) => r.period), ["2025年3月分", "2025年4月分"]);
  // 1 枚の対象期間を渡されればそれ。
  const q = publishingStatementPatch(LINES, { tax: 0, withholding: 0, netTransfer: null }, "2025年7月〜2026年6月");
  assert.equal(q.pubPeriodLabel, "2025年7月〜2026年6月");
});

test("共著の取り分：料率の欄は「15%×20%」、備考に取り分の説明。取り分の無い行はそのまま", () => {
  const shared = [
    line({ eventId: 11, period: "2025年8月分", salesJpy: 3000, paymentJpy: 90, sharePct: 20, payeeName: "脇屋彰太",
           workTitle: "プリンセスウイング サプリメント ヴァルキリーアイランド" }),
    line({ eventId: 12, period: "2025年10月分", salesJpy: 6000, paymentJpy: 180, sharePct: 20, payeeName: "脇屋彰太",
           workTitle: "プリンセスウイング サプリメント ヴァルキリーアイランド" })
  ];
  const p = publishingStatementPatch(shared, { tax: 27, withholding: 0, netTransfer: null });
  assert.equal((p.pubWorks as Array<Record<string, unknown>>)[0]!.rate, "15%×20%");
  assert.equal((p.pubAnnex as Array<{ rows: Array<Record<string, unknown>> }>)[0]!.rows[0]!.rate, "15%×20%");
  const patch = royaltyStatementPatch({}, { statementMode: "bundle", rs_bundle_lines: shared, notes: "備考です" })!;
  assert.match(String(patch.notes), /^※ 許諾料は、報告売上 × 料率 に共著の取り分（脇屋彰太 様 20%）を掛けた額です/);
  assert.match(String(patch.notes), /備考です$/);
  assert.equal((publishingStatementPatch(LINES, { tax: 0, withholding: 0, netTransfer: null }).pubWorks as Array<Record<string, unknown>>)[0]!.rate, "15%");
  assert.equal(royaltyStatementPatch({}, { statementMode: "bundle", rs_bundle_lines: LINES })!.notes, undefined);
});

test("出版でない行だけなら何も足さない。源泉の無い相手は差引の行を出さない", () => {
  assert.deepEqual(publishingStatementPatch([line({ media: null })], { tax: 0, withholding: 0, netTransfer: null }), {});
  const p = publishingStatementPatch([LINES[0]], { tax: 207, withholding: 0, netTransfer: null });
  assert.equal(p.pubHasWithholding, false);
});

test("焼き付けた行から本文を組むと、出版の変数も入る（源泉と差引振込額は試算の値）", () => {
  const p = royaltyStatementPatch({}, {
    statementMode: "bundle", rs_bundle_lines: LINES, rs_bundle_tax: 30155,
    rs_bundle_withholding: 30789, rs_bundle_net_transfer: 300920
  })!;
  assert.equal(p.pubStatement, true);
  assert.equal(p.pubTaxStr, "30,155");
  assert.equal(p.pubNetTransferStr, "300,920");
  assert.equal((p.pubWorks as unknown[]).length, 3);
});

test("ひな形（164）：本文に要約、別紙に明細。宛名の登録番号・振込先・作成者の登録番号を刷る", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const sql = readFileSync(path.resolve(here, "../../../../../infra/v3/164_royalty_statement_pub.sql"), "utf8");
  const html = sql.split("$html$")[1];
  assert.ok(html.includes("<!-- royalty_statement_pub r2 -->"));
  assert.ok(html.includes(">販売月</th>") && !html.includes(">報告月</th>"), "別紙の列は販売月");
  const values = {
    ...royaltyStatementPatch({}, { rs_bundle_lines: LINES, rs_bundle_tax: 30155, rs_bundle_withholding: 30789, rs_bundle_net_transfer: 300920 })!,
    DOC_NO: "ARC-ROY-2026-0151", documentDate: "2026-10-08", PAYMENT_DATE: "2026-10-31",
    VENDOR_NAME: "岩﨑 亮馬", VENDOR_SUFFIX: "様", VENDOR_INVOICE_NO: "T1234567890123",
    BANK_INFO: "三井住友銀行 渋谷支店 普通 1234567 イワサキ リョウマ",
    COMPANY_NAME: "株式会社アークライト", COMPANY_ADDRESS: "東京都千代田区○○ 1-2-3", COMPANY_INVOICE_NO: "T0000000000000"
  };
  const out = renderDocumentHtml(html, values);
  for (const want of ["岩﨑 亮馬 様", "登録番号　T1234567890123", "ARC-ROY-2026-0151", "基本契約番号", "ATT-2026-00069",
                      "別紙1　明細", "ケダモノオペラ（電子）", "同上", "第3刷", "2026年10月31日",
                      "三井住友銀行 渋谷支店", "登録番号 T0000000000000", "仕入明細書", "▲¥30,789", "¥300,920"]) {
    assert.ok(out.includes(want), `本文に「${want}」が無い`);
  }
  assert.ok(!/{{|}}/.test(out), "差し込み漏れ");
  // 登録番号の無い相手・振込先の無い相手。
  const bare = renderDocumentHtml(html, { ...values, VENDOR_INVOICE_NO: "", BANK_INFO: "" });
  assert.ok(bare.includes("登録番号　なし"));
  assert.ok(bare.includes("振込先の登録がありません"));
});

test("ひな形 r3（165）：源泉の行を出さず税込（源泉徴収前）で締める。源泉の対象には注記。作品の列が潰れない", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const sql = readFileSync(path.resolve(here, "../../../../../infra/v3/165_royalty_statement_pub_r3.sql"), "utf8");
  const html = sql.split("$html$")[1];
  assert.ok(html.includes("<!-- royalty_statement_pub r3 -->"));
  const values = {
    ...royaltyStatementPatch({}, { rs_bundle_lines: LINES, rs_bundle_tax: 30155, rs_bundle_withholding: 30789, rs_bundle_net_transfer: 300920 })!,
    DOC_NO: "ARC-ROY-2026-1035", documentDate: "2026-06-30", PAYMENT_DATE: "2026-10-31",
    VENDOR_NAME: "岩﨑 亮馬", VENDOR_SUFFIX: "様", VENDOR_INVOICE_NO: "", BANK_INFO: "三井住友銀行 渋谷支店",
    COMPANY_NAME: "株式会社アークライト", COMPANY_ADDRESS: "東京都千代田区", COMPANY_INVOICE_NO: "T0000000000000"
  };
  const out = renderDocumentHtml(html, values);
  assert.ok(out.includes("お支払額（税込・源泉徴収前）") && out.includes("¥331,709"));
  assert.ok(!out.includes("<th>源泉徴収税額</th>") && !out.includes("差引お振込額") && !out.includes("▲¥30,789") && !out.includes("¥300,920"),
    "源泉の額と差引振込額は刷らない");
  assert.match(out, /お振込額は、上記のお支払額（税込）から源泉徴収税額を差し引いた金額となります/);
  assert.ok(!out.includes("復興特別所得税"), "税の名前は書かない（制度が変わっても直さずに済む）");
  assert.ok(out.includes('<td class="work">ケダモノオペラ</td>') && out.includes("td.work { min-width: 40mm }"), "作品の列に最小幅");
  assert.ok(!/{{|}}/.test(out), "差し込み漏れ");
  // 源泉の無い相手（法人など）には注記を出さない。
  const corp = renderDocumentHtml(html, { ...values, ...royaltyStatementPatch({}, { rs_bundle_lines: LINES, rs_bundle_tax: 30155, rs_bundle_withholding: 0, rs_bundle_net_transfer: 331709 })! });
  assert.ok(!corp.includes("源泉徴収税額を差し引いた"));
});

test("ひな形の選択：従来の計算書を指定していても、出版だけの束で出版専用が登録済みなら出版専用", async () => {
  assert.equal(isPublishingBundle(LINES), true);
  assert.equal(isPublishingBundle([...LINES, line({ media: null })]), false);
  const issuer = (registered: boolean) => new StatementIssuer(
    new FakeDatabase((t) => t.includes("FROM document_templates") ? (registered ? [{ "?column?": 1 }] : []) : undefined),
    { royalty: {} as any, issues: {} as any });
  assert.equal(await issuer(true).templateFor("royalty_statement", LINES), PUB_STATEMENT_KEY);
  assert.equal(await issuer(false).templateFor("royalty_statement", LINES), "royalty_statement", "164 を流す前は従来のまま");
  assert.equal(await issuer(true).templateFor("royalty_statement", [line({ media: null })]), "royalty_statement");
  assert.equal(await issuer(true).templateFor("inspection_certificate", LINES), "inspection_certificate");
  assert.ok(isRoyaltyStatementKey(PUB_STATEMENT_KEY) && isRoyaltyStatementKey("royalty_statement"));
});

test("発行：試算 → 行と源泉を焼き付けた下書き → 決定日つきで決定 → 計算書を結ぶ。結べなければ文書を無効にする", async () => {
  const calls: Array<[string, unknown]> = [];
  const preview = { condition: { id: 7, currency: "JPY", counterpartyId: 5 }, payee: null, shares: null, events: [],
                    fee: { actual_ex_tax: 90000, tax_amount: 9000, total_inc_tax: 99000 },
                    payment: { withholdingTax: 9189, netTransfer: 89811 }, amounts: { netMinor: 90000 },
                    reported: { salesInput: 600000 } };
  const issuer = new StatementIssuer(new FakeDatabase(() => []), {
    royalty: {
      preview: async () => preview as any,
      finalizeAll: async (inputs: unknown) => { calls.push(["finalize", inputs]); return [] as any; }
    },
    issues: {
      createDraft: async (input: unknown) => { calls.push(["draft", input]); return { id: 55 }; },
      issue: async (id: number, _a: string, extra: unknown) => { calls.push(["issue", extra]); return { id, documentNo: "ARC-ROY-2026-1101" } as any; },
      void: async (id: number) => { calls.push(["void", id]); return {} as any; }
    }
  });
  (issuer as any).lines = async () => LINES;
  const out = await issuer.issue({ templateKey: "royalty_statement", entries: [{ conditionId: 7, eventIds: [51, 52] }],
                                   issuedOn: "2026-08-31" }, "tester");
  const draft = calls.find(([k]) => k === "draft")![1] as Record<string, any>;
  assert.equal(draft.manualInputs.rs_bundle_withholding, 9189);
  assert.equal(draft.manualInputs.rs_bundle_net_transfer, 89811);
  assert.equal(draft.manualInputs.rs_bundle_lines.length, 4);
  assert.deepEqual(calls.find(([k]) => k === "issue")![1], { eventIds: [51, 52], issuedOn: "2026-08-31" });
  assert.equal(out.document.documentNo, "ARC-ROY-2026-1101");

  // 結べなければ無効にして投げる。
  const failing = new StatementIssuer(new FakeDatabase(() => []), {
    royalty: { preview: async () => preview as any, finalizeAll: async () => { throw new Error("結べない"); } },
    issues: { createDraft: async () => ({ id: 56 }), issue: async (id: number) => ({ id, documentNo: "x" }) as any,
              void: async (id: number) => { calls.push(["void", id]); return {} as any; } }
  });
  (failing as any).lines = async () => LINES;
  await assert.rejects(failing.issue({ entries: [{ conditionId: 7, eventIds: [1] }] }, "t"), /結べない/);
  assert.ok(calls.some(([k, v]) => k === "void" && v === 56));
});

test("ひな形 r4（166）：作成者の下に担当者（部署・名前・メール・電話）。担当者が決まらなければ事業名、どちらも無ければ出さない", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const r3 = readFileSync(path.resolve(here, "../../../../../infra/v3/165_royalty_statement_pub_r3.sql"), "utf8").split("$html$")[1]!;
  const sql = readFileSync(path.resolve(here, "../../../../../infra/v3/166_royalty_statement_pub_r4_staff.sql"), "utf8");
  // 166 と同じ置き換え（SQL の文字列をそのまま読む）。
  const lit = (s: string) => s.split("' || chr(10) || '").join("\n").split("'\n           || '").join("");
  const from = lit(/'(  \{\{#if COMPANY_INVOICE_NO\}\}登録番号 \{\{COMPANY_INVOICE_NO\}\}\{\{\/if\}\}' \|\| chr\(10\) \|\| '<\/div>)',\n/.exec(sql)![1]!);
  const to = lit(/,\n           '(  \{\{#if COMPANY_INVOICE_NO\}\}登録番号[\s\S]*?<\/div>)'\),/.exec(sql)![1]!);
  assert.ok(r3.includes(from), "r3 の本文に置き換える欄がある");
  const html = r3.replace("<!-- royalty_statement_pub r3 -->", "<!-- royalty_statement_pub r4 -->").replace(from, to);
  const values = {
    ...royaltyStatementPatch({}, { rs_bundle_lines: LINES, rs_bundle_tax: 30155, rs_bundle_withholding: 0, rs_bundle_net_transfer: 331709 })!,
    DOC_NO: "ARC-ROY-2026-1035", documentDate: "2026-06-30", PAYMENT_DATE: "2026-10-20",
    VENDOR_NAME: "岩﨑 亮馬", VENDOR_SUFFIX: "様", COMPANY_NAME: "株式会社アークライト", COMPANY_ADDRESS: "東京都千代田区"
  };
  const staff = renderDocumentHtml(html, { ...values, STAFF_NAME: "倉持 達也", STAFF_DEPARTMENT: "法務部",
                                                STAFF_EMAIL: "legal@arclight.test", STAFF_PHONE: "03-0000-0000", STAFF_UNIT: "" });
  assert.ok(staff.includes("担当　法務部　倉持 達也　legal@arclight.test　TEL 03-0000-0000"));
  const unit = renderDocumentHtml(html, { ...values, STAFF_NAME: "", STAFF_UNIT: "出版事業" });
  assert.ok(unit.includes("担当　出版事業") && !unit.includes("担当　法務部"));
  const none = renderDocumentHtml(html, { ...values, STAFF_NAME: "", STAFF_UNIT: "" });
  assert.ok(!none.includes("担当　"));
  assert.ok(!/{{|}}/.test(staff + unit + none), "差し込み漏れ");
});

test("担当者の代わりの事業名：案件の事業区分、案件が無ければ出版の条件は「出版事業」。担当者がいれば出さない", () => {
  assert.equal(businessUnitOf({ matter: { businessLine: "boardgame" } }), "ボードゲーム事業");
  assert.equal(businessUnitOf({ conditions: [{ usageType: "pub_digital" }] }), "出版事業");
  assert.equal(businessUnitOf({ conditions: [{ usageType: "self_sales" }] }), null);
  assert.ok(!resolveLegacyVariable("STAFF_UNIT", { owner: { name: "倉持" }, conditions: [{ usageType: "pub_print" }] }));
  assert.equal(resolveLegacyVariable("STAFF_UNIT", { owner: null, conditions: [{ usageType: "pub_print" }] }), "出版事業");
});

test("許諾者経由（221）：計算書の備考に「許諾者から分配いただく分（…）を含みます」。100% なら料率に取り分を掛けない", async () => {
  const { shareNoteOf } = await import("../documents/royalty-patch.js");
  const base = { conditionId: 1, eventId: 1, contractTitle: "", contractNumber: "", conditionName: "", methodLabel: "", salesJpy: 1000,
                 ratePct: 16, paymentJpy: 160, basisNote: "", payerName: "", intakeCurrency: "" } as unknown as BundleLine;
  assert.equal(shareNoteOf([{ ...base, viaNote: "合同会社ハーベストバレー 6.25%" }]),
    "※ 許諾料には、許諾者から分配いただく分（許諾料全体のうち 合同会社ハーベストバレー 6.25%）を含みます。");
  const both = shareNoteOf([{ ...base, sharePct: 53.125, payeeName: "DucQrews", viaNote: "合同会社ハーベストバレー 6.25%" }]);
  assert.match(both, /共著の取り分（DucQrews 様 53\.125%）/);
  assert.match(both, /ハーベストバレー 6\.25%/);
});

test("出版の計算書に版元：作品欄に「（○○ 版）」。版元が 2 社以上の作品は別紙の行にも版元", async () => {
  const { publisherOfCondition } = await import("./statement-service.js");
  assert.equal(publisherOfCondition("SB", ["KADOKAWA"]), "SB", "対象の許諾先が先");
  assert.equal(publisherOfCondition(null, ["KADOKAWA", "KADOKAWA"]), "KADOKAWA");
  assert.equal(publisherOfCondition(null, ["KADOKAWA", "SB"]), null, "刊行物の版元が 2 社なら決めない");
  const base = { conditionId: 1, contractTitle: "", contractNumber: "C-1", conditionName: "", methodLabel: "", ratePct: 15,
                 basisNote: "", payerName: "", intakeCurrency: "", media: "電子", workTitle: "ミリタリー事典", period: "2026年1月分" };
  const one = publishingStatementPatch([
    { ...base, eventId: 1, salesJpy: 1000, paymentJpy: 150, store: "Kindle", publisher: "SBクリエイティブ株式会社" } as unknown as BundleLine
  ], { tax: 15, withholding: 0, netTransfer: 165 }) as any;
  assert.equal(one.pubWorks[0].title, "ミリタリー事典（SBクリエイティブ株式会社 版）");
  assert.equal(one.pubAnnex[0].rows[0].detail, "Kindle", "版元が 1 社なら行には繰り返さない");
  const two = publishingStatementPatch([
    { ...base, eventId: 1, salesJpy: 1000, paymentJpy: 150, store: "Kindle", publisher: "SB" },
    { ...base, eventId: 2, salesJpy: 2000, paymentJpy: 300, store: "BookLive", publisher: "KADOKAWA" }
  ] as unknown as BundleLine[], { tax: 45, withholding: 0, netTransfer: 495 }) as any;
  assert.equal(two.pubWorks[0].title, "ミリタリー事典（SB・KADOKAWA 版）");
  assert.deepEqual(two.pubAnnex[0].rows.map((r: any) => r.detail).sort(), ["KADOKAWA／BookLive", "SB／Kindle"]);
  const none = publishingStatementPatch([{ ...base, eventId: 1, salesJpy: 1000, paymentJpy: 150, store: "Kindle" } as unknown as BundleLine],
    { tax: 15, withholding: 0, netTransfer: 165 }) as any;
  assert.equal(none.pubWorks[0].title, "ミリタリー事典", "版元が分からなければ今までどおり");
});

test("前払いの差し引き：対価の額が行の合計より小さいときだけ、許諾料・差し引き・対価の額の 3 行にする", () => {
  const report = [line({ eventId: 24, period: "2027年1〜3月", salesJpy: 600000, paymentJpy: 90000 })];
  const p = publishingStatementPatch(report, { tax: 4000, withholding: 0, netTransfer: null, netExTax: 40000 });
  assert.equal(p.pubHasAdvance, true);
  assert.equal(p.pubTotalFeeStr, "90,000");
  assert.equal(p.pubAdvanceStr, "50,000");
  assert.equal(p.pubNetFeeStr, "40,000");
  assert.equal(p.pubTotalIncTaxStr, "44,000");
  assert.equal(p.pubNetTransferStr, "44,000");
  const plain = publishingStatementPatch(report, { tax: 9000, withholding: 0, netTransfer: null });
  assert.equal(plain.pubHasAdvance, false);
});

test("一括の回の行：本文の計算方法（定価×部数×料率など）は料率で出した行のある媒体だけ。一括だけの束も出版専用の束", () => {
  const lump = line({ eventId: 21, media: "紙", methodLabel: "一括（定額）", ratePct: 100, salesJpy: 100000, paymentJpy: 100000,
                      period: "一括許諾料（紙・1回目）" });
  const p = publishingStatementPatch([lump, LINES[0]!], { tax: 0, withholding: 0, netTransfer: null });
  assert.equal(p.pubHasPrint, false);
  assert.equal(p.pubHasDigital, true);
  assert.equal(isPublishingBundle([lump]), true);
  assert.equal(p.pubHasLump, true);
  assert.equal(p.pubHasRated, true);
  assert.equal(isPublishingBundle([lump, LINES[0]!]), true);
});

test("集計期間：予定明細の「2027年1〜3月」は 1〜3 月の幅で読む（報告日の月にしない）", () => {
  const q = line({ eventId: 24, period: "2027年1〜3月", occurredOn: "2027-03-31", salesJpy: 600000, paymentJpy: 90000 });
  const p = publishingStatementPatch([q], { tax: 0, withholding: 0, netTransfer: null });
  assert.equal(p.pubPeriodLabel, "2027年1月分〜2027年3月分");
  assert.equal((p.pubWorks as Array<Record<string, unknown>>)[0]!.period, "2027年1月分〜2027年3月分");
  assert.deepEqual(monthSpanOf({ period: "2025年11月〜2026年1月", occurredOn: null }), [202511, 202601]);
  assert.deepEqual(monthSpanOf({ period: "2025年3月分〜2025年4月分", occurredOn: null }), [202503, 202504]);
  assert.deepEqual(monthSpanOf({ period: "2025年4月分", occurredOn: "2025-06-30" }), [202504, 202504]);
  assert.deepEqual(monthSpanOf({ period: "一括許諾料（紙・1回目）", occurredOn: "2027-01-31" }), [202701, 202701]);
  // 四半期と月の報告が混ざれば、端から端まで。
  const two = publishingStatementPatch([q, line({ eventId: 25, period: "2027年4月分", salesJpy: 1000, paymentJpy: 150 })],
                                       { tax: 0, withholding: 0, netTransfer: null });
  assert.equal(two.pubPeriodLabel, "2027年1月分〜2027年4月分");
});

test("出版の定額の行（ARC-ROY-2026-1072）：一括として、料率・数量・報告売上を出さず、計算方法は一括だけ", () => {
  const fixed = line({ eventId: 30, media: "電子", methodLabel: "定額", ratePct: 100, salesJpy: 200000, paymentJpy: 200000,
                       quantity: 0, occurredOn: "2026-12-05", period: "婚活｜電子出版（新紀元社） 2026-11" });
  assert.equal(isLumpLine(fixed), true);
  assert.equal(isLumpLine({ methodLabel: "定額", media: null }), false, "出版でない定額は一括にしない");
  const p = publishingStatementPatch([fixed], { tax: 20000, withholding: 0, netTransfer: null });
  const w = (p.pubWorks as Array<Record<string, unknown>>)[0]!;
  assert.deepEqual([w.period, w.quantityStr, w.salesStr, w.rate, w.feeStr], ["一括払い", "—", "—", "一括", "200,000"]);
  const row = ((p.pubAnnex as Array<Record<string, any>>)[0]!.rows as Array<Record<string, unknown>>)[0]!;
  assert.deepEqual([row.period, row.quantityStr, row.salesStr, row.rate], ["一括払い", "", "—", "一括"]);
  assert.equal(p.pubHasLump, true);
  assert.equal(p.pubHasRated, false);
  assert.equal(p.pubHasDigital, false);
  assert.equal(p.pubTotalSalesStr, "—");
  assert.equal(p.pubPeriodLabel, "2026年12月分");
  assert.equal(p.pubTotalIncTaxStr, "220,000");
  assert.equal(isPublishingBundle([fixed]), true);
});

test("一括と料率の行が並ぶと、数量・売上の合計は料率の行だけ", () => {
  const lump = line({ eventId: 31, methodLabel: "一括（定額）", ratePct: 100, salesJpy: 50000, paymentJpy: 50000, period: "一括許諾料（電子・1回目）" });
  const p = publishingStatementPatch([lump, LINES[0]!], { tax: 0, withholding: 0, netTransfer: null });
  const w = (p.pubWorks as Array<Record<string, unknown>>)[0]!;
  assert.deepEqual([w.quantityStr, w.salesStr, w.rate, w.period], ["7", "13,860", "一括・15%", "2025年4月分"]);
  const rows = ((p.pubAnnex as Array<Record<string, any>>)[0]!.rows as Array<Record<string, unknown>>);
  assert.ok(rows.some((r) => r.period === "一括許諾料（電子・1回目）" && r.rate === "一括"));
});
