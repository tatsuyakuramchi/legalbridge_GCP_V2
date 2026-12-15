import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderDocumentHtml } from "./render.js";
import { blankPlaceholders } from "./preflight.js";
import { PUB_TERMS_VARIABLES, pubTermsPatch, pubTitleSeeds } from "./pub-terms.js";
import { bankInfoLine, lineFieldsFor, templateWarnings } from "./template-context.js";
import { LIST_NONE, requireCollectedWorks,
  CW, CW_WORKS_FIELD, PUB_COLLECTED_LICENSE_KEY, PUB_COLLECTED_TERMS_KEY, THIRD_PARTY_LICENSEE, THIRD_PARTY_LICENSOR, collectedPatch,
  collectedVariables, collectedWarnings, exchangeText, latestAgreed, listValues, parseCollectedTable, specialItems,
  versionState, type ListVersion
} from "./pub-collected.js";

/**
 * 画集（対象著作物明細方式）の 2 本。本文は infra/v3/267 が運ぶ（make-template-sql.mjs で templates から作る）。
 * 見張るのは：SQL が本文と同じ、本文の差し込みがすべて値から出る、改訂の合意のきまり（最新の判定）、表の貼り付け。
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const infra = (f: string) => readFileSync(path.resolve(here, `../../../../../infra/v3/${f}`), "utf8");
const TERMS = infra("templates/pub_collected_terms_v5.html");
const LICENSE = infra("templates/pub_collected_license.html");
const strip = (h: string) => h.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

const cond = (over: Record<string, any>) => ({
  direction: "in", kind: "license", pricingModel: "revenue_rate", currency: "JPY",
  exclusivity: "exclusive", exclusivityLabel: "独占", notes: null, counterpartyId: 5,
  termStart: "2027-04-01", termEnd: "2032-03-31",
  scopes: { region: ["全世界"], language: ["日本語"], media: [] as string[] }, ...over
});
const context: Record<string, any> = {
  document: { number: "ARC-PUBT-2026-0012", issuedOn: "2026-12-11" },
  company: { name: "株式会社サンプル出版", address: "東京都千代田区", rep: "代表取締役 乙山 乙子", invoiceNo: "T1234567890123" },
  masterAgreement: { no: "ARC-LIC-2026-0007", title: "著作物利用許諾基本契約書", isV5Master: true },
  contacts: [{ role: "primary", name: "甲野 甲太", email: "kono@example.test", phone: "03-0000-0000", department: null }],
  owner: { name: "編集 花子", email: "hanako@example.test", phone: "03-1111-1111", department: "出版部" },
  bank: { bankName: "〇〇銀行", branchName: "本店", accountType: "ordinary", accountNumber: "0000000", holderKana: "コウノ コウタ" },
  conditions: [
    cond({ id: 1, conditionNo: "CL-2026-00901", name: "サンプル画集", workId: 10, work: { title: "サンプル画集" },
      ratePct: 10, scopes: { region: ["全世界"], language: ["日本語"], media: ["紙"] } }),
    cond({ id: 2, conditionNo: "CL-2026-00902", name: "サンプル画集", workId: 10, work: { title: "サンプル画集" },
      ratePct: 15, priceBasis: "receipts", scopes: { region: ["全世界"], language: ["日本語"], media: ["電子"] } })
  ]
};
context.condition = { ...context.conditions[0],
  counterparty: { name: "サンプル工房こと 甲野 甲太", kind: "individual", address: "東京都文京区", invoiceNo: null, withholding: true } };

const works = [
  { book_no: "1", title: "カードイラスト A", first_pub: "第1弾・001・1997", holder: "甲野 甲太／版元X", form: "全体", note: "" },
  { book_no: "1", title: "カードイラスト B", first_pub: "第1弾・002・1997", holder: "甲野 甲太", form: "部分（トリミング）", note: "" },
  { book_no: "", title: "ラフ C", first_pub: "未発表", holder: "甲野 甲太", form: "", note: "" }
];

function values(key: string, manual: Record<string, unknown>) {
  const pub = pubTermsPatch(context, manual, { v5: true });
  return { taxRate: 10, BANK_INFO: bankInfoLine(context.bank), ...pub, ...collectedPatch(key, manual, pub) };
}
const manual = (over: Record<string, unknown> = {}) => ({
  pub_titles: pubTitleSeeds(context).map((r) => ({ ...r, edition: "（仮）サンプル画集", title: "カードゲームのために甲が制作したイラスト",
    copyright: "©甲野 甲太", third_party: "版元X（著作権）" })),
  [CW_WORKS_FIELD]: works, ...over
});

test("267 の SQL は templates の本文 2 本をそのまま運ぶ", () => {
  const sql = infra("267_pub_collected_templates.sql");
  for (const body of [TERMS, LICENSE]) assert.ok(sql.includes(body.trimEnd()), "本文が SQL に入っている");
  assert.ok(infra("deploy-migrations.txt").includes("267_pub_collected_templates.sql"));
});

for (const [key, html, label] of [[PUB_COLLECTED_TERMS_KEY, TERMS, "条件書版"], [PUB_COLLECTED_LICENSE_KEY, LICENSE, "独立版"]] as const) {
  test(`${label}：本文の差し込みはすべて値から出る（空欄が無い）`, () => {
    const v = values(key, manual({ [CW.special]: "1. 出版権を設定する。\n本契約は電子署名により締結し、電磁的記録をもって原本とする。" }));
    const blanks = blankPlaceholders(html, v, collectedVariables(key, PUB_TERMS_VARIABLES).map((x) => x.name));
    const rowNames = new Set(["no", "title", "edition", "copyright", "thirdParty", "printRate", "printExclusivity", "digitalRate",
      "digitalExclusivity", "note", "noteBrief", "hasPrint", "hasDigital", "term", "hasTerm", "bookNo", "firstPub", "holder", "form",
      "rev", "date", "exchange", "this", "noAnnex"]);
    assert.deepEqual(blanks.filter((n) => !rowNames.has(n)), []);
    const out = strip(renderDocumentHtml(html, v));
    assert.match(out, /（仮）サンプル画集/);
    assert.match(out, /カードイラスト B .*部分（トリミング）/);
    assert.match(out, /対象著作物数：3点/);
    // 書目が空の行は 1、収録形態が空なら全体。
    assert.match(out, /3 1 ラフ C 未発表 甲野 甲太 全体/);
    assert.match(out, key === PUB_COLLECTED_LICENSE_KEY ? /10% 独占/ : /10%／独占/);
    // 特約は 1 行 1 項。番号は外し、電子署名の一文は本文の末尾にだけ出る。
    assert.match(out, /出版権を設定する。/);
    assert.equal((out.match(/電子署名により締結し/g) ?? []).length, 1);
    assert.match(out, /当初明細/);
    assert.match(out, key === PUB_COLLECTED_LICENSE_KEY ? /本契約の締結による/ : /本条件書の締結による/);
    // 第三者の権利は既定で乙（当社）が処理する。
    assert.match(out, /乙が自らその権利者の許諾を取得し|乙が行う（第16条第4項A）/);
  });

  test(`${label}：対象著作物を別途協議にすると、別紙は表の代わりに別途協議の文`, () => {
    const v = values(key, manual({ [CW.listMode]: "別途協議（改訂リストで定める）", [CW_WORKS_FIELD]: [] }));
    const out = strip(renderDocumentHtml(html, v));
    assert.match(out, key === PUB_COLLECTED_LICENSE_KEY ? /対象著作物は、甲乙別途協議のうえ、本契約第4条による改訂明細により定める。/
      : /対象著作物は、甲乙別途協議のうえ、本条件書第02条による改訂明細により定める。/);
    assert.doesNotMatch(out, /対象著作物数：/);
    assert.match(out, /当初明細（対象著作物は別途協議）/);
  });

  test(`${label}：listOnly なら別紙だけ（署名欄・条文なし）`, () => {
    const v = { ...values(key, manual()), listOnly: true };
    const out = strip(renderDocumentHtml(html, v));
    assert.match(out, /別紙 対象著作物明細/);
    assert.doesNotMatch(out, /署名日|LICENSE SCOPE|第1条（目的）|第14条（許諾料）/);
  });
}

test("条件書版：基本契約の番号・第三者の権利を乙が処理・監修の対象", () => {
  const out = strip(renderDocumentHtml(TERMS, values(PUB_COLLECTED_TERMS_KEY, manual({ [CW.thirdParty]: THIRD_PARTY_LICENSEE, [CW.supervision]: "色校正のみ" }))));
  assert.match(out, /著作物利用許諾基本契約書（ARC-LIC-2026-0007）/);
  assert.match(out, /乙が自らその権利者の許諾を取得し/);
  assert.match(out, /基本契約第15条第1項の保証は、前行により乙が処理する権利には及ばない。ただし、甲は、当該著作物について甲の知る第三者の権利を/);
  assert.match(out, /監修（校正および承認）の対象は、色校正のみとする/);
  assert.match(out, /乙は、変更の内容を反映し、.*?校正・承認のための最終の校正刷りの提示と併せてその他適切な時期に/);
  assert.match(out, /10営業日以内に異議を申し出ないときは、当該期間の満了の時に甲が承認したものとみなす/);
  // 電子は受領額の条件なので V5 の支払の文（既定）で出る。源泉あり（個人）。
  assert.match(out, /翌四半期の末日までに支払う/);
  assert.match(out, /源泉徴収し/);
});

test("独立版：要目の第三者権利・税務・送信時期", () => {
  const out = strip(renderDocumentHtml(LICENSE, values(PUB_COLLECTED_LICENSE_KEY, manual({ [CW.thirdParty]: THIRD_PARTY_LICENSEE }))));
  assert.match(out, /第三者権利の処理 乙が行う（第16条第4項A）/);
  assert.match(out, /適格請求書発行事業者：未登録/);
  assert.match(out, /別紙のとおり。改訂案の送信時期：校正・承認のための最終の校正刷りの提示と併せて（第4条第2項）/);
  assert.match(out, /第31条（存続）/);
  assert.match(out, /第5条（権利の帰属）/);
  assert.match(out, /署名日/);
});

test("欄：本文に無い欄を外し、この方式の欄を足す。独立版は基本契約の欄が無い", () => {
  const terms = collectedVariables(PUB_COLLECTED_TERMS_KEY, PUB_TERMS_VARIABLES).map((v) => v.name);
  assert.ok(terms.includes(CW.thirdParty) && terms.includes(CW.supervision) && terms.includes(CW.timing) && terms.includes(CW_WORKS_FIELD));
  assert.ok(terms.includes("基本契約番号"));
  assert.ok(!terms.includes("許諾開始日") && !terms.includes("翻訳の扱い") && !terms.includes("自動更新"));
  const lic = collectedVariables(PUB_COLLECTED_LICENSE_KEY, PUB_TERMS_VARIABLES).map((v) => v.name);
  assert.ok(!lic.includes("基本契約番号") && !lic.includes("署名欄"));
  assert.deepEqual(lineFieldsFor(PUB_COLLECTED_TERMS_KEY), ["pub_titles", CW_WORKS_FIELD]);
});

test("第三者の権利：既定は乙が処理、「甲が処理する」を選べば甲", () => {
  const vars = collectedVariables(PUB_COLLECTED_TERMS_KEY, PUB_TERMS_VARIABLES);
  assert.equal(vars.find((x) => x.name === CW.thirdParty)?.default, THIRD_PARTY_LICENSEE);
  assert.equal(collectedPatch(PUB_COLLECTED_TERMS_KEY, {}).thirdPartyByLicensee, true);
  const out = strip(renderDocumentHtml(TERMS, values(PUB_COLLECTED_TERMS_KEY, manual({ [CW.thirdParty]: THIRD_PARTY_LICENSOR }))));
  assert.match(out, /当該第三者の権利処理は甲が行い/);
  assert.doesNotMatch(out, /乙が自らその権利者の許諾を取得し/);
  // 既定（乙）のままなら、甲以外の権利者がいても注意は出さない。
  const w = collectedWarnings(PUB_COLLECTED_TERMS_KEY, manual(), values(PUB_COLLECTED_TERMS_KEY, manual())).map((x) => x.message);
  assert.ok(!w.some((m) => m.includes("甲以外の権利者")));
});

test("警告：対象著作物が空、書目が一覧に無い、甲のメールが無い、甲以外の権利者（甲が処理するのとき）", () => {
  const v = values(PUB_COLLECTED_TERMS_KEY, manual({ [CW_WORKS_FIELD]: [{ book_no: "2", title: "X", holder: "版元Y" }], "許諾者連絡先": "甲野 ／ 03-0000-0000" }));
  const w = collectedWarnings(PUB_COLLECTED_TERMS_KEY, manual({ [CW_WORKS_FIELD]: [{ book_no: "2", title: "X", holder: "版元Y" }], [CW.thirdParty]: THIRD_PARTY_LICENSOR }), v).map((x) => x.message);
  assert.ok(w.some((m) => m.includes("書目 2")));
  assert.ok(w.some((m) => m.includes("メールアドレス")));
  assert.ok(w.some((m) => m.includes("甲以外の権利者")));
  const empty = collectedWarnings(PUB_COLLECTED_TERMS_KEY, { [CW_WORKS_FIELD]: [] }, {}).map((x) => x.message);
  assert.ok(empty.some((m) => m.includes("対象著作物がありません")));
  // 画面の注意にも出る（基本契約V5 の下なので版の注意は無い）。
  const all = templateWarnings(PUB_COLLECTED_TERMS_KEY, context as any, manual()).map((x) => x.message);
  assert.ok(!all.some((m) => m.includes("基本契約が選ばれていません")));
  assert.ok(!all.some((m) => m.includes("別紙形式")));
});

const ver = (over: Partial<ListVersion>): ListVersion => ({
  rev: 0, docDate: "2026-12-11", works: [], note: "", sentBy: null, receivedAt: null, method: "", initial: false, ...over });

test("最終の合意：受領済みの版のうち日付が最も新しいもの、同じ日付なら改訂番号が大きいもの", () => {
  const v0 = ver({ rev: 0, initial: true, receivedAt: "2026-12-11" });
  const v1 = ver({ rev: 1, docDate: "2027-01-10", sentBy: "licensee", receivedAt: "2027-01-15", method: "電子メール・PDF添付" });
  const v2 = ver({ rev: 2, docDate: "2027-01-10", sentBy: "licensor", receivedAt: "2027-01-12" });
  const v3 = ver({ rev: 3, docDate: "2027-02-01", sentBy: "licensee" });
  assert.equal(latestAgreed([v0])?.rev, 0);
  assert.equal(latestAgreed([v0, v1, v2, v3])?.rev, 2);
  assert.equal(versionState(v3, latestAgreed([v0, v1, v2, v3])), "未合意（受領待ち）");
  assert.equal(versionState(ver({ rev: 4 }), null), "未合意（送信待ち）");
  assert.equal(exchangeText(PUB_COLLECTED_TERMS_KEY, v1), "乙→甲（電子メール・PDF添付）／合意 2027.01.15");
  assert.equal(exchangeText(PUB_COLLECTED_TERMS_KEY, v3), "乙→甲／承認待ち");
  const lv = listValues(PUB_COLLECTED_TERMS_KEY, v1, [v0, v1, v2]);
  assert.equal(lv.listRev, "1"); assert.equal(lv.listDate, "2027.01.10");
  assert.deepEqual(lv.listHistory.map((h: any) => h.rev), ["0", "1"]);
  assert.equal(lv.listHistory[0].date, "本条件書の締結日");
});

test("表の貼り付け：見出しあり（タブ・No. 列は捨てる）、見出しなし（CSV・引用符）", () => {
  const tsv = "No.\t書目\t作品名\t初出\t権利者\t収録形態\t備考\n1\t1\tA\t第1弾\t甲\t全体\t\n2\t1\t\t\t\t\t\n3\t2\tB\t\t乙\t部分（トリミング）\tメモ";
  const r = parseCollectedTable(tsv);
  assert.deepEqual(r.works.map((w) => [w.bookNo, w.title, w.form]), [["1", "A", "全体"], ["2", "B", "部分（トリミング）"]]);
  assert.equal(r.problems.length, 1);
  const csv = parseCollectedTable('1,"作品, その1","初出 ""限定""",甲,全体,\n1,作品2,,,,');
  assert.deepEqual(csv.works.map((w) => [w.title, w.firstPub]), [["作品, その1", '初出 "限定"'], ["作品2", ""]]);
});

test("特約の箇条：番号・記号を外し、なし・電子署名の一文は除く", () => {
  assert.deepEqual(specialItems("1. A\n（2）B\n・C\nなし\n本条件書は電子署名により締結し、電磁的記録をもって原本とする。"), ["A", "B", "C"]);
});

test("対象著作物が空なら未入力に足す（作業テーブルの一括決定でも止まる）", async () => {
  const { requireCollectedWorks } = await import("./pub-collected.js");
  const missing: Array<{ name: string; label: string }> = [];
  requireCollectedWorks("pub_collected_license", {}, missing);
  assert.equal(missing[0]?.name, "cw_works");
  const ok: Array<{ name: string; label: string }> = [];
  requireCollectedWorks("pub_collected_terms_v5", { cw_works: [{ title: "作品A" }] }, ok);
  assert.deepEqual(ok, []);
  const other: Array<{ name: string; label: string }> = [];
  requireCollectedWorks("pub_license_terms_v5", {}, other);
  assert.deepEqual(other, [], "画集以外は触らない");
});

test("対象著作物を別途協議にすると、空でも決定でき、別紙は別途協議の文になる", async () => {
  const { requireCollectedWorks, collectedPatch, collectedWarnings, CW, LIST_PENDING, initialVersion } = await import("./pub-collected.js");
  const manual = { [CW.listMode]: LIST_PENDING };
  // 以前の値（改訂リスト）で保存した下書きも同じに読む。
  const { listPendingMode } = await import("./pub-collected.js");
  assert.equal(listPendingMode({ [CW.listMode]: "別途協議（改訂リストで定める）" }), true);
  assert.equal(listPendingMode(manual), true);
  assert.equal(LIST_PENDING, "別途協議（改訂明細で定める）");
  const missing: Array<{ name: string; label: string }> = [];
  requireCollectedWorks("pub_collected_license", manual, missing);
  assert.deepEqual(missing, []);
  const patch = collectedPatch("pub_collected_license", manual, {});
  assert.equal(patch.listPending, true);
  assert.equal(patch.listCount, "0");
  assert.match(initialVersion(manual).note, /別途協議/);
  assert.ok(collectedWarnings("pub_collected_license", manual, {}).some((w) => /別途協議です/.test(w.message)));
  // 既定（この契約で定める）で空なら表のまま（未入力で止まる）。
  assert.equal(collectedPatch("pub_collected_license", {}, {}).listPending, false);
  // 別途協議でも作品を入れていれば表を出す。
  assert.equal(collectedPatch("pub_collected_license", { ...manual, cw_works: [{ title: "A" }] }, {}).listPending, false);
});

test("独立版：別紙なし（1 冊＝1 著作物）なら別紙のページを付けず、要目の一覧で特定する。作品の行が無くても決定できる", () => {
  const m = manual({ [CW.listMode]: LIST_NONE, [CW_WORKS_FIELD]: [],
    pub_titles: pubTitleSeeds(context).map((r) => ({ ...r, copyright: "©甲野 甲太" })) });
  const out = strip(renderDocumentHtml(LICENSE, values(PUB_COLLECTED_LICENSE_KEY, m)));
  assert.match(out, /対象著作物明細 なし（要目の一覧により特定。第4条第1項）/);
  assert.match(out, /同左（全部）/);
  assert.doesNotMatch(out, /別紙 対象著作物明細|REVISION HISTORY/);
  assert.match(out, /第1章の要目、第2章の契約条項および第3章の特約事項からなる/);
  const missing: Array<{ name: string; label: string }> = [];
  requireCollectedWorks(PUB_COLLECTED_LICENSE_KEY, m, missing);
  assert.deepEqual(missing, []);
  // 条件書版には「別紙なし」は無い（選んでも別紙は付く）。
  requireCollectedWorks(PUB_COLLECTED_TERMS_KEY, m, missing);
  assert.equal(missing.length, 1);
  // 別紙だけの紙（改訂明細の送付）は、別紙なしで決定した文書でも出る。
  const only = strip(renderDocumentHtml(LICENSE, { ...values(PUB_COLLECTED_LICENSE_KEY, m), listOnly: true, hideAnnex: false }));
  assert.match(only, /別紙 対象著作物明細/);
});
