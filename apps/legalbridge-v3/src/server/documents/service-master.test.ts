import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderDocumentHtml } from "./render.js";
import { blankPlaceholders } from "./preflight.js";
import { SERVICE_MASTER_VARIABLES, serviceMasterPatch, serviceMasterTermYears, serviceMasterRenewYears, serviceMasterNoticeMonths } from "./service-master.js";
import { bankInfoLine } from "./template-context.js";

/**
 * 業務委託基本契約書 r2（service_master）。本文は infra/v3/templates/service_master.html、本番へは 253。
 * 見張るのは：SQL が本文と同じこと、差し込みの名前がすべて計算ブロックから出ること、
 * 条番号が約款第2版と同じ（発注書の「約款第3条」などが同じ条を指す）こと、当社の担当者が受注者の通知先に入らないこと。
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const infra = (p: string) => readFileSync(path.resolve(here, "../../../../../infra/v3/", p), "utf8");
const BODY = infra("templates/service_master.html");
const TERMS = infra("templates/terms_spot_2026_r2.html");

const ctx = (kind: "individual" | "corporate"): Record<string, any> => ({
  document: { number: "ARC-SVC-2026-0007", issuedOn: "2026-12-08" },
  company: { name: "株式会社サンプル", address: "東京都千代田区", rep: "代表取締役 乙山 乙子" },
  owner: { name: "発注 花子", department: "制作部", email: "hanako@example.test", phone: "03-0000-0000" },
  contacts: kind === "corporate" ? [{ role: "primary", name: "窓口 太郎", email: "t@example.test", phone: null, department: "営業部" }] : [],
  bank: { bankName: "〇〇銀行", branchName: "本店", accountType: "ordinary", accountNumber: "0000000", holderKana: "コウノ" },
  condition: { counterparty: kind === "individual"
    ? { name: "甲野 甲太", kind: "individual", address: "神奈川県横浜市", withholding: true, email: "kono@example.test" }
    : { name: "株式会社甲", kind: "corporate", address: "大阪府大阪市", withholding: false, invoiceNo: "T1234567890123",
        representativeTitle: "代表取締役", representativeName: "甲野 一郎" } }
});
const render = (c: Record<string, any>, manual: Record<string, unknown> = {}) => {
  const values = { BANK_INFO: bankInfoLine(c.bank), ...manual, ...serviceMasterPatch(c, manual) };
  return { values, out: renderDocumentHtml(BODY, values) };
};

test("業務委託基本契約書 r4：256 の SQL は本文をそのまま運び、項目は空（コードが持つ）", () => {
  const sql = infra("256_service_master_r4.sql");
  assert.ok(sql.includes(`$tpl$${BODY.trimEnd()}\n$tpl$`));
  assert.match(sql, /VALUES \('service_master', '業務委託基本契約書', base_category, 'SVC', true\)/);
  assert.match(sql, /vars constant jsonb := '\[\]'::jsonb;/);
  const deploy = infra("deploy-migrations.txt").split("\n");
  assert.ok(deploy.indexOf("253_service_master_r2.sql") < deploy.indexOf("254_article12_heading.sql"));
  assert.ok(deploy.indexOf("254_article12_heading.sql") < deploy.indexOf("255_service_master_r3.sql"));
  assert.ok(deploy.indexOf("255_service_master_r3.sql") < deploy.indexOf("256_service_master_r4.sql"));
});

test("業務委託基本契約書 r2：本文が差す名前はすべて計算ブロックから出る（個人・法人）", () => {
  for (const kind of ["individual", "corporate"] as const) {
    const { values, out } = render(ctx(kind));
    assert.deepEqual(blankPlaceholders(BODY, values, SERVICE_MASTER_VARIABLES.map((v) => v.name)), [], kind);
    assert.ok(!out.includes("{{"), "差し込みが残っていない");
  }
});

test("業務委託基本契約書 r2：当事者・税務・支払先・通知先・署名欄", () => {
  const person = render(ctx("individual")).out;
  assert.match(person, /発注者：株式会社サンプル/);
  assert.match(person, /受注者：甲野 甲太/);
  assert.match(person, /源泉徴収：あり ／ 適格請求書発行事業者：未登録/);
  assert.match(person, /（個人のため省略）/);
  assert.match(person, /受注者：甲野 甲太 ／ kono@example\.test/, "個人で主担当が無ければ本人の連絡先");
  assert.match(person, /発注者：制作部 ／ 発注 花子 ／ hanako@example\.test/);
  assert.match(person, /〇〇銀行 \/ 本店 \/ 普通 0000000 \/ コウノ ／ 振込手数料：発注者負担/);
  const corp = render(ctx("corporate")).out;
  assert.match(corp, /源泉徴収：なし ／ 適格請求書発行事業者：登録済（T1234567890123）/);
  assert.match(corp, /代表取締役 甲野 一郎/);
  assert.match(corp, /受注者：営業部 ／ 窓口 太郎 ／ t@example\.test/);
  assert.ok(!corp.includes("個人のため省略"));
  assert.equal(corp.split('<div class="seal">署名<br>／押印</div>').length - 1, 2);
  // 口座が無ければ「受注者の指定する口座」。
  const noBank = render({ ...ctx("corporate"), bank: null }).out;
  assert.match(noBank, /受注者の指定する口座 ／ 振込手数料：発注者負担/);
});

test("業務委託基本契約書 r2：受注者の通知先に当社の担当者を入れない（法人で主担当が無いときは空）", () => {
  const v = serviceMasterPatch({ ...ctx("corporate"), contacts: [] });
  assert.equal(v.vendorContact, "");
  assert.match(String(v.clientContact), /発注 花子/);
});

test("業務委託基本契約書：第1条〜第9条は約款第2版と同じ番号・同じ見出し（第1条だけ「個別契約の」）。第10条以降は基本契約の条", () => {
  const heads = (html: string) => [...html.matchAll(/第(\d+)条（([^）]+)）/g)].map((m) => `${m[1]}:${m[2]}`);
  const terms = [...new Set(heads(TERMS))].filter((h) => Number(h.split(":")[0]) <= 9);
  assert.equal(terms.length, 9);
  const master = new Set(heads(BODY));
  for (const h of terms) {
    const expect = h === "1:契約の成立と明示" ? "1:個別契約の成立と明示" : h;
    assert.ok(master.has(expect), `基本契約に ${expect} がある`);
  }
  for (const h of ["10:秘密保持", "11:個人情報の保護", "12:再委託と譲渡", "13:法令の遵守と受注者への配慮", "14:反社会的勢力の排除",
                   "15:解除、中途解約および損害賠償", "16:有効期間", "17:従前の取引", "18:通知・協議", "19:準拠法・合意管轄", "20:存続"]) {
    assert.ok(master.has(h), h);
  }
});

test("業務委託基本契約書 r3：秘密保持・個人情報・反社・合意管轄は基本契約として十分な形", () => {
  const out = render(ctx("corporate")).out;
  // 秘密保持：定義・除外 4 号・開示できる相手・公的機関の命令・返還と消去・終了後 5 年
  assert.match(out, /「秘密情報」とは/);
  assert.match(out, /秘密情報によらず受領者が独自に開発した情報/);
  assert.match(out, /法令上の守秘義務を負う専門家/);
  assert.match(out, /公的機関の命令により秘密情報の開示を求められたとき/);
  assert.match(out, /本条は、本契約の有効期間中および本契約の終了後5年間効力を有する/);
  // 個人情報：委託個人情報・外国への提供と保存・安全管理措置・報告と調査・再委託先の監督・事故・返還と消去・個人番号
  assert.match(out, /（以下「委託個人情報」という。）/);
  assert.match(out, /外国にある第三者への提供または外国のサーバーへの保存をしない/);
  assert.match(out, /組織的、人的、物理的および技術的な安全管理措置/);
  assert.match(out, /報告を求め、または合理的な範囲で調査を行うことができ/);
  assert.match(out, /個人情報保護委員会への報告および本人への通知/);
  assert.match(out, /個人番号は、行政手続における特定の個人を識別するための番号の利用等に関する法律に従い/);
  // 反社：5 号・不当要求の禁止・関与する第三者・無催告解除・損害賠償
  assert.match(out, /暴力団員でなくなった時から5年を経過しない者/);
  assert.match(out, /\(5\)　その他反社会的勢力と社会的に非難されるべき関係を有すること/);
  assert.match(out, /何らの催告を要せず、直ちに本契約および個別契約の全部または一部を解除できる/);
  // 賠償の上限から、秘密保持・個人情報・反社の違反を外す
  assert.match(out, /第10条、第11条または前条に違反した場合を除き、当該個別契約の報酬額を上限とする/);
  // 準拠法・合意管轄
  assert.match(out, /成立、効力、解釈および履行は、日本法に準拠する/);
  assert.match(out, /東京地方裁判所または東京簡易裁判所を第一審の専属的合意管轄裁判所とする/);
  assert.match(out, /東京地方裁判所または東京簡易裁判所（第一審の専属的合意管轄。第19条）/);
});

test("業務委託基本契約書 r2：有効期間と特約事項", () => {
  assert.equal(serviceMasterTermYears("1年"), 1);
  assert.equal(serviceMasterTermYears(""), 1);
  assert.equal(serviceMasterTermYears("4年"), 1);
  const out = render(ctx("corporate"), { 契約期間: "2年", 特約事項: "第6条の支払期日は月末締め翌月末払いとする。" }).out;
  assert.match(out, /締結日から2年間/);
  // 第16条は基本条件を指すだけで、期間の数字は持たない。
  assert.match(out, /本契約の有効期間、自動更新の有無、更新後の期間および更新を拒むときの終了の申入れの期限は、基本条件の「有効期間」に定めるとおりとする/);
  // 既定は 1 年・更新 1 年・1 か月前の申入れ。
  const plain = render(ctx("corporate")).out;
  assert.match(plain, /締結日から1年間。満了の1か月前までにいずれからも書面で終了の申入れがなければ、同一の条件で1年ごとに自動更新（第16条）/);
  assert.ok(!plain.includes("3か月前"));
  // 更新期間と申入れ期限を変える。
  const longer = render(ctx("corporate"), { 契約期間: "3年", 更新期間: "2年", 終了予告期間: "3か月" }).out;
  assert.match(longer, /締結日から3年間。満了の3か月前までにいずれからも書面で終了の申入れがなければ、同一の条件で2年ごとに自動更新/);
  // 自動更新しない。
  const fixed = render(ctx("corporate"), { 更新期間: "自動更新しない" }).out;
  assert.match(fixed, /締結日から1年間。自動更新はせず、期間満了により終了（第16条）/);
  assert.ok(!fixed.includes("ごとに自動更新"));
  assert.equal(serviceMasterRenewYears("自動更新しない"), 0);
  assert.equal(serviceMasterRenewYears(""), 1);
  assert.equal(serviceMasterRenewYears("3年"), 3);
  assert.equal(serviceMasterNoticeMonths("6か月"), 6);
  assert.equal(serviceMasterNoticeMonths("4か月"), 1);
  // 本文に期間の数字を直書きしていない（基本条件の項目だけが決める）。
  assert.ok(!/1年ごとに|1か月前/.test(BODY));
  assert.match(out, /特約事項が優先する。<\/p>\s*<p class="art special">第6条の支払期日は月末締め翌月末払いとする。/);
  assert.match(render(ctx("corporate")).out, /<h2>3\. 特約事項<\/h2>\s*<p class="art">なし<\/p>/);
});

test("業務委託基本契約書 r2：相談窓口は第12条の下のグレーのカードに出す（本文には書き込まない）", () => {
  const out = render(ctx("corporate")).out;
  assert.match(out, /必要な配慮をする。相談窓口は次のとおりとする。<\/span><\/p>\s*<div class="desk">/);
  assert.match(out, /<div class="desk-t">相談窓口（第13条第2項）<\/div>/);
  assert.match(out, /0120-996-206（平日 8:30〜19:00・土曜 8:30〜17:00）/);
  assert.ok(!out.includes("相談窓口：ＫＡＤＯＫＡＷＡ"));
});

test("法令の遵守の条の見出しに「就業環境」を使わない（偽装請負と読まれないように）。約款第2版も同じ", () => {
  for (const body of [BODY, TERMS]) {
    assert.ok(!body.includes("就業環境"));
    // 約款は第12条、基本契約は第13条（r3 で秘密保持と個人情報を分けたため）。
    assert.match(body, /第1[23]条（法令の遵守と受注者への配慮）/);
  }
  assert.ok(infra("deploy-migrations.txt").split("\n").includes("254_article12_heading.sql"));
});
