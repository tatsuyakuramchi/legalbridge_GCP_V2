import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderDocumentHtml } from "./render.js";
import { blankPlaceholders } from "./preflight.js";
import { BOARDGAME_STANDALONE_V1_KEY, BOARDGAME_STANDALONE_V1_VARIABLES, isLicenseTermsTemplate,
         licenseTermsPatch } from "./license-terms.js";
import { bankInfoLine, termsVersionWarnings } from "./template-context.js";
import { context as gameContext, manual as gameManual } from "./license-terms.fixture.js";
import { orderMainDocs, MAIN_DOCS } from "../workbench/catalog.js";
import { companionOfTemplate } from "../conditions/royalty-in-lieu.js";
import { TERMS_TEMPLATES } from "../conditions/contracts.js";
import { TERMS_TEMPLATE_KEYS } from "../agreements/auto.js";

/**
 * 単独ボードゲーム契約V1（boardgame_license_v1）。基本契約なしで、この 1 通で完結する（条件書の本文＋署名欄＋約款10条＋別紙）。
 * 本文は infra/v3/templates/boardgame_license_v1.html、本番へは infra/v3/257 が運ぶ。
 * 決めたこと（docs/boardgame-license-draft.md）：途中で承諾を得る定め・期限の管理を置かない、在庫は消尽まで、
 * 見本は各版4個、解除・権利の返還は協議。
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const infra = (p: string) => readFileSync(path.resolve(here, "../../../../../infra/v3/", p), "utf8");
const BODY = infra("templates/boardgame_license_v1.html");

const bank = { bankName: "〇〇銀行", branchName: "本店", accountType: "ordinary", accountNumber: "0000000", holderKana: "オリジナル" };
const ctx = (over: Record<string, any> = {}): Record<string, any> => ({
  ...gameContext, bank,
  condition: { ...gameContext.condition, counterparty: { name: "株式会社オリジナル", withholding: false, invoiceNo: "T1234567890123" },
               sublicensable: true, sublicenseConsent: "covered", ...over }
});
const manual = { ...gameManual, クレジット_著作者名: "山田 太郎", 著作権表示: "© 2027 山田太郎" };
const render = (c: Record<string, any> = ctx(), m: Record<string, unknown> = manual) => {
  const values: Record<string, unknown> = { BANK_INFO: bankInfoLine(c.bank), ...m, ...licenseTermsPatch(c, m) };
  // 本文の注記（<!-- -->）は紙に出ないので除いて見る。
  return { values, out: renderDocumentHtml(BODY, values).replace(/<!--[\s\S]*?-->/g, "") };
};

test("単独V1：257 の SQL は本文をそのまま運び、ILT で採番する", () => {
  const sql = infra("257_boardgame_license_v1.sql");
  assert.ok(sql.includes(`$tpl$${BODY.trimEnd()}\n$tpl$`));
  assert.match(sql, /VALUES \('boardgame_license_v1', '単独ボードゲーム契約V1', base_category, 'ILT', true\)/);
  assert.ok(infra("deploy-migrations.txt").includes("257_boardgame_license_v1.sql"));
});

test("単独V1：条件書と同じ差し込みで描け、差し込みが残らない", () => {
  assert.ok(isLicenseTermsTemplate(BOARDGAME_STANDALONE_V1_KEY));
  const { values, out } = render();
  const rowNames = new Set(["condName", "condNameEn", "condExclusivity", "condRegion", "condLang", "appliedRate",
    "condFormulaRated", "hasGuarantee", "ag", "mg", "currency", "lcName", "lcRole", "lcHolder", "lcNote",
    "lcSourceDoc", "dealRates", "edition", "trigger", "note", "seId", "seText"]);
  assert.deepEqual(blankPlaceholders(BODY, values, BOARDGAME_STANDALONE_V1_VARIABLES.map((v) => v.name))
    .filter((n) => !rowNames.has(n)), []);
  assert.ok(!out.includes("{{"));
  for (const h of ["01</span>対象著作物", "02</span>許諾条件", "03</span>再許諾", "04</span>ボードゲームに関する定め",
                   "05</span>通知先", "約款</span>著作物利用許諾約款", "別紙1</span>特約事項", "別紙2</span>対象著作物一覧"]) {
    assert.ok(out.includes(h), h);
  }
  // 再許諾先は別の文書（再許諾先報告書 sublicense_register_v1）で知らせる。別紙3として付けない（r2・r3）。
  assert.ok(!out.includes("別紙3"));
  assert.ok(out.includes("再許諾先は、被許諾者が許諾者に交付する再許諾先報告書（本契約書の番号を記載した別の文書）により知らせる。再許諾先の許諾料その他の条件は本契約による。"));
  assert.ok(!out.includes("サブA社"), "条件書の再許諾先の行はこの契約書に出ない");
  // 並び：通知先 → 署名欄 → 約款 → 別紙
  assert.ok(out.indexOf("05</span>通知先") < out.indexOf('class="sign"'));
  assert.ok(out.indexOf('class="sign"') < out.indexOf("著作物利用許諾約款（ボードゲーム用）"));
  assert.ok(out.indexOf("第10条（雑則）") < out.indexOf("別紙1</span>特約事項"));
});

test("単独V1：基本契約を参照しない。期間・税・振込先・クレジットを自分で書く", () => {
  const { out } = render();
  assert.ok(!out.includes("基本契約"), "基本契約の語が無い");
  assert.match(out, /末尾の著作物利用許諾約款（以下「約款」という。）および別紙により/);
  assert.match(out, /許諾期間は2026年10月1日から2031年9月30日までとする。/);
  assert.match(out, /振込先：〇〇銀行/);
  assert.match(out, /登録番号：T1234567890123/);
  assert.ok(!out.includes("源泉徴収し"), "法人は源泉なし");
  assert.match(render(ctx({ counterparty: { name: "甲野", withholding: true } })).out, /所得税及び復興特別所得税を源泉徴収し/);
  assert.match(out, /著作者名：山田 太郎　／　著作権表示：© 2027 山田太郎/);
  assert.match(render(ctx(), { ...gameManual }).out, /著作者名：表示しない/);
});

test("単独V1：署名欄は常に出る（署名欄の項目を持たない）", () => {
  assert.ok(!BOARDGAME_STANDALONE_V1_VARIABLES.some((v) => ["署名欄", "基本契約名", "監修者"].includes(v.name)));
  assert.ok(render(ctx(), { ...manual, 署名欄: "表示しない" }).out.includes('class="sign"'));
});

test("単独V1：途中で承諾を得る定め・期限の管理を置かない", () => {
  const { out } = render(ctx(), { ...manual, 監修者: "原作者" });
  for (const gone of ["監修", "みなし", "事前の書面による承諾を得た場合に限り", "在庫を、終了日から", "14日", "15営業日"]) {
    assert.ok(!out.includes(gone), gone);
  }
  // 承諾付きの再許諾は行を出さない（警告で選び直させる）。
  assert.ok(!render(ctx({ sublicensable: true, sublicenseConsent: "consent" })).out.includes('<td class="k">再許諾</td>'));
  assert.match(render(ctx({ sublicensable: true, sublicenseConsent: "covered" })).out, /本契約に定める範囲内で、第三者に対して/);
});

test("単独V1：約款の決定事項（見本4個、在庫は消尽まで、解除と返還は協議、残す通知と義務）", () => {
  const { out } = render();
  assert.match(out, /各版について4個の見本/);
  assert.match(out, /在庫がなくなるまで本製品を販売できる/);
  assert.match(out, /是正について協議し、協議のうえ是正されないときは/);
  assert.match(out, /許諾の終了について協議する/);
  assert.match(out, /再許諾先に本契約と同等の義務を課し/);
  assert.match(out, /AIの学習に利用せず、再許諾先にも同じ制限を課す/);
  assert.match(out, /受けた当事者は速やかに相手方に通知する/);
  assert.match(out, /相互に通知し協力する/);
  assert.match(out, /事故を知ったときは許諾者に通知する/);
  assert.match(out, /許諾者が示す表示の指針に従って使用する/);
  assert.match(out, /年1回、30日前までに通知して/);
  assert.ok(!out.includes("損害賠償の額"), "損害賠償の条は置かない（民法による）");
});

test("単独V1：基本契約が選ばれている・承諾付きの再許諾は警告（発行は止めない）", () => {
  assert.deepEqual(termsVersionWarnings(BOARDGAME_STANDALONE_V1_KEY, ctx()), []);
  const withMaster = termsVersionWarnings(BOARDGAME_STANDALONE_V1_KEY,
    { ...ctx(), masterAgreement: { id: 1, no: "ARC-LIC-2026-0001", title: "著作物利用許諾基本契約書", isV5Master: true } });
  const consent = termsVersionWarnings(BOARDGAME_STANDALONE_V1_KEY, ctx({ sublicensable: true, sublicenseConsent: "consent" }));
  assert.match(consent[0].message, /承諾があれば可/);
  assert.match(withMaster[0].message, /基本契約なしで完結する契約書/);
});

test("単独V1：条件書として扱う（個別契約・単体契約を立てる、作業テーブルの選択肢）", () => {
  assert.ok(TERMS_TEMPLATES.includes(BOARDGAME_STANDALONE_V1_KEY));
  assert.ok(TERMS_TEMPLATE_KEYS.has(BOARDGAME_STANDALONE_V1_KEY));
  assert.equal(companionOfTemplate(BOARDGAME_STANDALONE_V1_KEY), "license_terms");
  assert.ok(MAIN_DOCS.game_in.some((m) => m.key === BOARDGAME_STANDALONE_V1_KEY));
  assert.equal(MAIN_DOCS.game_in[0].key, "individual_license_terms_v5", "既定は V5 のまま");
  const legacy = orderMainDocs(MAIN_DOCS.game_in, true);
  assert.equal(legacy[legacy.length - 1].key, BOARDGAME_STANDALONE_V1_KEY, "旧基本契約の相手先では最後");
});
