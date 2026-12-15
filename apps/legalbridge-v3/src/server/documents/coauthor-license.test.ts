import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderDocumentHtml } from "./render.js";
import { blankPlaceholders } from "./preflight.js";
import { PUB_TERMS_VARIABLES, pubTermsPatch, pubTermsWarnings } from "./pub-terms.js";
import { bankInfoLine } from "./template-context.js";
import {
  PUB_COAUTHOR_LICENSE_KEY, coauthorContext, coauthorPatch, coauthorVariables, coauthorWarnings
} from "./coauthor-license.js";

/**
 * 出版許諾契約書（共著用・基本契約なしの 1 通）。本文は infra/v3/282 が運ぶ（make-template-sql.mjs で templates から作る）。
 * 見張るのは：SQL が本文と同じ、差し込みがすべて値から出る、料率が甲の取り分で出る、別紙が無い、警告。
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const infra = (f: string) => readFileSync(path.resolve(here, `../../../../../infra/v3/${f}`), "utf8");
const BODY = infra("templates/pub_coauthor_license.html");
const strip = (h: string) => h.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

const shares = [
  { partyId: 5, name: "甲野 甲太", partyCode: null, sharePpm: 600_000 },
  { partyId: 6, name: "乙川 乙美", partyCode: null, sharePpm: 400_000 }
];
const cond = (over: Record<string, any>) => ({
  direction: "in", kind: "license", pricingModel: "revenue_rate", currency: "JPY",
  exclusivity: "exclusive", exclusivityLabel: "独占", notes: null, counterpartyId: 5,
  termStart: "2027-04-01", termEnd: "2032-03-31", distribution: "direct", shares,
  scopes: { region: ["全世界"], language: ["日本語"], media: [] as string[] }, ...over
});
const work = (id: number, title: string) => ({ id, title, copyrightNotice: "©甲野 甲太・乙川 乙美" });

function contextWith(conditions: Record<string, any>[], payee: Record<string, any> | null = null): Record<string, any> {
  const context: Record<string, any> = {
    document: { number: "ARC-PUBL-2026-0003", issuedOn: "2026-12-15" },
    company: { name: "株式会社サンプル出版", address: "東京都千代田区", rep: "代表取締役 乙山 乙子", invoiceNo: "T1234567890123" },
    masterAgreement: null,
    contacts: [{ role: "primary", name: "甲野 甲太", email: "kono@example.test", phone: "03-0000-0000", department: null }],
    owner: { name: "編集 花子", email: "hanako@example.test", phone: "03-1111-1111", department: "出版部" },
    bank: { bankName: "〇〇銀行", branchName: "本店", accountType: "ordinary", accountNumber: "0000000", holderKana: "コウノ コウタ" },
    conditions, payee
  };
  context.condition = { ...conditions[0],
    counterparty: { name: "甲野 甲太", kind: "individual", address: "東京都文京区", invoiceNo: null, withholding: true } };
  return context;
}

const twoWorks = () => [
  cond({ id: 1, conditionNo: "CL-2026-01001", name: "呪いの本 1", workId: 10, work: work(10, "呪いの本 1"), ratePct: 10,
    scopes: { region: ["全世界"], language: ["日本語"], media: ["紙"] } }),
  cond({ id: 2, conditionNo: "CL-2026-01002", name: "呪いの本 1", workId: 10, work: work(10, "呪いの本 1"), ratePct: 15,
    priceBasis: "receipts", scopes: { region: ["全世界"], language: ["日本語"], media: ["電子"] } }),
  cond({ id: 3, conditionNo: "CL-2026-01003", name: "呪いの本 2", workId: 11, work: work(11, "呪いの本 2"), ratePct: 10,
    scopes: { region: ["全世界"], language: ["日本語"], media: ["紙"] } })
];

function values(context: Record<string, any>, manual: Record<string, unknown> = {}): Record<string, any> {
  const pub = pubTermsPatch(coauthorContext(context), manual, { v5: true });
  return { taxRate: 10, BANK_INFO: bankInfoLine(context.bank), hasBank: true, ...pub, ...coauthorPatch(manual, pub) };
}

test("282 の SQL は templates の本文をそのまま運ぶ", () => {
  const sql = infra("282_pub_coauthor_license.sql");
  assert.ok(sql.includes(BODY.trimEnd()), "本文が SQL に入っている");
  assert.match(sql, /'pub_coauthor_license'/);
  assert.match(sql, /PUBL/);
});

test("本文の差し込みはすべて値から出る（空欄が無い）・別紙は無い", () => {
  const v = values(contextWith(twoWorks()), { 特記事項: "出版権を設定する。" });
  const blanks = blankPlaceholders(BODY, v, coauthorVariables(PUB_TERMS_VARIABLES).map((x) => x.name));
  const rowNames = new Set(["no", "title", "edition", "coAuthors", "printRate", "printExclusivity", "digitalRate",
    "digitalExclusivity", "hasPrint", "hasDigital", "hasSub", "subText", "this"]);
  assert.deepEqual(blanks.filter((n) => !rowNames.has(n)), []);
  const out = strip(renderDocumentHtml(BODY, v));
  assert.match(out, /出版許諾契約書/);
  assert.doesNotMatch(out, /別紙|対象著作物明細|改訂明細/);
  assert.match(out, /第4条（共著）/);
  assert.match(out, /第31条（存続）/);
  assert.match(out, /第5条（権利の帰属）/);
  assert.match(out, /出版権を設定する。/);
  assert.equal((out.match(/電子署名により締結し/g) ?? []).length, 1);
});

test("相手先が自分も共著者なら、料率は甲の取り分（全体の率を括弧で）", () => {
  const out = strip(renderDocumentHtml(BODY, values(contextWith(twoWorks()))));
  // 紙 10% × 60% = 6%、電子 15% × 60% = 9%。
  assert.match(out, /6%（全体 10%）／独占/);
  assert.match(out, /9%（全体 15%）／独占/);
  assert.match(out, /甲野 甲太 60%・乙川 乙美 40%/);
});

test("受取人（ほかの共著者）宛てなら、その人の取り分で出る", () => {
  const conditions = twoWorks().map((c) => ({ ...c, counterpartyId: 6 }));
  const out = strip(renderDocumentHtml(BODY, values(contextWith(conditions, { partyId: 6, name: "乙川 乙美" }))));
  assert.match(out, /4%（全体 10%）／独占/);
  assert.match(out, /6%（全体 15%）／独占/);
});

test("許諾期間・著作権表示がそろっていれば一覧の外に 1 回だけ、行は 1 段", () => {
  const v = values(contextWith(twoWorks()));
  assert.ok(v.termAll);
  assert.equal(v.copyrightAll, "©甲野 甲太・乙川 乙美");
  // 行の下の段に許諾期間・著作権表示は出ない（電子の受領額の注記など、備考があるときだけ段が付く）。
  assert.ok((v.titles as Array<Record<string, unknown>>).every((t) => !/許諾期間|著作権表示/.test(String(t.subText))));
  assert.equal((v.titles as Array<Record<string, unknown>>)[1]!.hasSub, false);
  const out = strip(renderDocumentHtml(BODY, v));
  assert.match(out, /許諾期間 .*（一覧の全対象出版物）/);
});

test("許諾期間が作品で違えば、その作品の行の下に出る", () => {
  const conditions = twoWorks();
  conditions[2] = { ...conditions[2], termEnd: "2030-03-31" };
  const v = values(contextWith(conditions));
  assert.equal(v.termAll, "");
  assert.ok((v.titles as Array<Record<string, unknown>>).every((t) => t.hasSub === true));
});

test("警告：作品が多い・取り分が無い・代表が分配する・甲が取り分に入っていない", () => {
  const many = Array.from({ length: 13 }, (_, i) =>
    cond({ id: 100 + i, conditionNo: `CL-X-${i}`, name: `作品 ${i}`, workId: 200 + i, work: work(200 + i, `作品 ${i}`), ratePct: 10,
      scopes: { region: ["全世界"], language: ["日本語"], media: ["紙"] } }));
  const manyCtx = contextWith(many);
  assert.ok(coauthorWarnings(manyCtx, values(manyCtx)).some((w) => /13 点/.test(w.message)));

  const solo = twoWorks().map((c) => ({ ...c, shares: [] }));
  assert.ok(coauthorWarnings(contextWith(solo)).some((w) => /共著の取り分がありません/.test(w.message)));

  const rep = twoWorks().map((c) => ({ ...c, distribution: "representative" }));
  assert.ok(coauthorWarnings(contextWith(rep)).some((w) => /代表が受け取って分配/.test(w.message)));

  const others = twoWorks().map((c) => ({ ...c, counterpartyId: 7, shares }));
  assert.ok(coauthorWarnings(contextWith(others, { partyId: 7, name: "丙" })).some((w) => /甲（宛先）が入っていません/.test(w.message)));

  // 作品が少なければ、出版の条件書の「別紙形式に」の勧めは出さない（このひな形の警告で足りる）。
  assert.ok(!pubTermsWarnings(contextWith(twoWorks()), PUB_COAUTHOR_LICENSE_KEY).some((w) => /別紙形式/.test(w.message)));
});

test("欄：基本契約・署名欄・対象著作物の欄は無く、第三者権利・監修がある", () => {
  const names = coauthorVariables(PUB_TERMS_VARIABLES).map((v) => v.name);
  for (const gone of ["基本契約番号", "基本契約名", "署名欄", "cw_works", "改訂リストの送信時期"]) assert.ok(!names.includes(gone), gone);
  for (const kept of ["第三者権利の処理", "監修の対象", "特記事項", "許諾者名称"]) assert.ok(names.includes(kept), kept);
});
