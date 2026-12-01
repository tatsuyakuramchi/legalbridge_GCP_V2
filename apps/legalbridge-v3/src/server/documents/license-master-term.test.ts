import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  addMonths, lengthMonths, licenseMasterTermPatch, licenseMasterTermRecord, licenseMasterTermSuggestions, monthsAsYears,
  monthsText, periodEnd, termMonthsOf
} from "./license-master-term.js";
import { bindVariables, parseVariables, withImpliedVariables } from "./binding.js";
import { buildTemplateContext, suggestionsFor, templateWarnings } from "./template-context.js";
import { renderDocumentHtml } from "./render.js";
import { applyWriteBack } from "./write-back.js";

const root = new URL("../../../../../infra/v3/templates/", import.meta.url);
const html = readFileSync(new URL("license_master.html", root), "utf8");
const variables = parseVariables(JSON.parse(readFileSync(new URL("license_master.variables.json", root), "utf8")));
const KEY = "license_master";

const party = { name: "株式会社サンプルゲームズ", kind: "corporate" };
const ctx = (agreement: Record<string, unknown> | null = null) => ({
  document: { number: "ARC-LIC-2026-0123", issuedOn: "2026-12-01" },
  condition: { counterparty: party },
  agreement, masterAgreement: agreement
});

/** プレビュー・決定と同じ順で束縛して描く（issue-service.ts）。 */
function render(context: Record<string, any>, manual: Record<string, unknown> = {}) {
  const vars = withImpliedVariables(KEY, variables);
  const first = bindVariables(vars, context, manual, { templateKey: KEY });
  const suggested = suggestionsFor(KEY, context, first.values);
  const computed = buildTemplateContext(KEY, context, manual, { ...suggested, ...first.values });
  const binding = bindVariables(vars, context, manual, { templateKey: KEY, computed, suggested });
  const values = { ...suggested, ...computed, ...binding.values };
  const text = renderDocumentHtml(html, values).replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
  return { values, binding, text };
}

test("月数を年に直す・月数の読み取り", () => {
  assert.equal(monthsAsYears(60), "5年");
  assert.equal(monthsAsYears(18), "1年6か月");
  assert.equal(monthsAsYears(6), "6か月");
  assert.equal(monthsText(18), "1年6か月間");
  assert.equal(termMonthsOf("60"), 60);
  assert.equal(termMonthsOf("６０か月"), 60);
  assert.equal(termMonthsOf("0"), null);
  assert.equal(termMonthsOf("5年"), null);
  assert.equal(termMonthsOf("", "3年"), 36);
});

test("日付の計算：期間の終わりは前日。月末は丸める。ちょうどの長さ", () => {
  assert.equal(periodEnd("2026-12-01", 60), "2031-11-30");
  assert.equal(periodEnd("2028-02-29", 12), "2029-02-27");
  assert.equal(addMonths("2031-05-31", -1), "2031-04-30");
  assert.equal(addMonths("2031-11-30", -3), "2031-08-30");
  assert.equal(lengthMonths("2026-12-01", "2031-11-30"), 60);
  assert.equal(lengthMonths("2027-01-01", "2028-06-30"), 18);
  assert.equal(lengthMonths("2026-12-01", "2031-11-29"), null);
  assert.equal(lengthMonths("2026-12-01", "2025-11-30"), null);
});

test("既定値：記録が無ければ 締結日から5年・1か月前・当初と同じ期間", () => {
  const s = licenseMasterTermSuggestions(ctx(), { CONTRACT_DATE: "2026-12-01" });
  assert.deepEqual(s, { CONTRACT_START: "2026-12-01", CONTRACT_END: "2031-11-30", TERM_MONTHS: "60",
                        NOTICE_MONTHS: "1か月", RENEWAL_TERM: "当初と同じ期間" });
});

test("既定値：契約の記録（開始日・満了日・予告の月数・更新の単位）があればそれ", () => {
  const a = { kind: "master", effectiveOn: "2025-04-01", expiresOn: "2028-03-31", renewalNoticeMonths: 3, renewalMonths: 12 };
  const s = licenseMasterTermSuggestions(ctx(a), {});
  assert.deepEqual(s, { CONTRACT_START: "2025-04-01", CONTRACT_END: "2028-03-31", TERM_MONTHS: "36",
                        NOTICE_MONTHS: "3か月", RENEWAL_TERM: "1年間" });
  // 月数を入れれば、記録の満了日より月数が先。開始日を変えたら記録の満了日は使わない。
  assert.equal(licenseMasterTermSuggestions(ctx(a), { TERM_MONTHS: "60" }).CONTRACT_END, "2030-03-31");
  assert.equal(licenseMasterTermSuggestions(ctx(a), { TERM_MONTHS: "１８" }).CONTRACT_END, "2026-09-30");
  // 前の版の下書き（「期間」5年）も読む。
  assert.equal(licenseMasterTermSuggestions(ctx(a), { TERM_LENGTH: "5年" }).CONTRACT_END, "2030-03-31");
  assert.equal(licenseMasterTermSuggestions(ctx(a), { CONTRACT_START: "2026-01-01" }).CONTRACT_END, "2030-12-31");
  // 終了期日を直接入れたらそれ（月数は ちょうどの月数でなければ出さない）。
  const typed = licenseMasterTermSuggestions(ctx(a), { CONTRACT_END: "2027-09-30" });
  assert.equal(typed.CONTRACT_END, "2027-09-30");
  assert.equal(typed.TERM_MONTHS, "30");
  assert.equal(licenseMasterTermSuggestions(ctx(a), { CONTRACT_END: "2027-09-15" }).TERM_MONTHS, undefined);
});

test("文言：頭書き・第8条の値と、画面の確認（通知期限・次の期間）", () => {
  const p = licenseMasterTermPatch({ CONTRACT_START: "2026-12-01", CONTRACT_END: "2031-11-30", NOTICE_MONTHS: "3か月", RENEWAL_TERM: "当初と同じ期間" });
  assert.equal(p.CONTRACT_TERM_TEXT, "2026年12月1日から2031年11月30日まで");
  assert.equal(p.RENEWAL_NOTICE_TEXT, "期間満了の3か月前");
  assert.equal(p.RENEWAL_TERM_TEXT, "5年間");
  assert.equal(p.CONTRACT_TERM_HEAD, "2026年12月1日から2031年11月30日まで（5年間）");
  assert.equal(p.TERM_SUMMARY, "契約期間 2026年12月1日〜2031年11月30日（60か月＝5年）／更新拒絶の通知期限 2031年8月30日まで（3か月前）／更新すると 2031年12月1日〜2036年11月30日");
  const oneYear = licenseMasterTermPatch({ CONTRACT_START: "2027-01-01", CONTRACT_END: "2029-12-31", NOTICE_MONTHS: "1か月", RENEWAL_TERM: "1年間" });
  assert.equal(oneYear.RENEWAL_TERM_TEXT, "1年間");
  assert.match(String(oneYear.TERM_SUMMARY), /更新すると 2030年1月1日〜2030年12月31日$/);
  // ちょうどの長さでない期間を「当初と同じ期間」で更新するときは、長さを言葉で書く。
  assert.equal(licenseMasterTermPatch({ CONTRACT_START: "2026-12-01", CONTRACT_END: "2027-12-15" }).RENEWAL_TERM_TEXT, "当初の有効期間と同一の期間");
  assert.match(String(licenseMasterTermPatch({ CONTRACT_START: "2026-12-01", CONTRACT_END: "2026-11-30" }).TERM_SUMMARY), /^要確認：終了期日/);
});

test("ひな形：既定のままで必須が埋まり、頭書きと第8条に同じ期間が出る", () => {
  const { binding, text } = render(ctx());
  // 期間の欄は既定のままで必須が埋まる（当事者の欄はこの文脈に無いので数えない）。
  assert.deepEqual(binding.missing.filter((m) => /CONTRACT|TERM|NOTICE/.test(m.name)), []);
  assert.match(text, /契約期間本契約の有効期間 2026年12月1日から2031年11月30日まで（5年間） 第8条第1項 更新予告/);
  assert.match(text, /更新予告書面による更新拒絶の通知の期限 期間満了の1か月前まで 第8条第2項/);
  assert.match(text, /更新後の期間通知がないとき同一条件で自動更新（以後も同様） 5年間 第8条第2項/);
  assert.match(text, /1\. 本契約の有効期間は、2026年12月1日から2031年11月30日までとする。/);
  assert.match(text, /2\. 期間満了の1か月前までに、甲または乙いずれからも書面による更新拒絶の通知がない場合、本契約は同一条件にて5年間自動更新されるものとし、以後も同様とする。/);
  assert.doesNotMatch(text, /頭書きの「契約期間」欄/);
  // r9：売買契約書と同じ組み（見出し・署名は末尾）。
  assert.match(text, /1\. 基本条件（頭書き）.*2\. 契約条項.*第1条（目的）.*第23条（通知）.*（以下余白） 3\. 署名 甲および乙は、本契約の成立を証するため/);
});

test("ひな形：契約期間を月数で入れる・終了期日を入れる・予告期間を変える", () => {
  const three = render(ctx(), { CONTRACT_START: "2027-01-01", TERM_MONTHS: "36", NOTICE_MONTHS: "3か月", RENEWAL_TERM: "1年間" });
  assert.match(three.text, /2027年1月1日から2029年12月31日まで（3年間）/);
  assert.match(three.text, /本契約の有効期間は、2027年1月1日から2029年12月31日までとする。/);
  assert.match(three.text, /2\. 期間満了の3か月前までに、.*同一条件にて1年間自動更新/);
  const field = three.binding.fields.find((f) => f.name === "TERM_SUMMARY");
  assert.equal(field?.source, "computed");
  assert.match(String(field?.value), /通知期限 2029年9月30日まで/);
  const half = render(ctx(), { TERM_MONTHS: "18" });
  assert.match(half.text, /2026年12月1日から2028年5月31日まで（1年6か月間）/);
  assert.match(half.text, /同一条件にて1年6か月間自動更新/);
  const typed = render(ctx(), { CONTRACT_END: "2028-06-15", TERM_MONTHS: "60" });
  assert.match(typed.text, /契約期間本契約の有効期間 2026年12月1日から2028年6月15日まで 第8条第1項/);
  // 「期間」の欄は名前の対応表で埋めない（契約日・発行日が当たらない）。
  assert.equal(render(ctx()).binding.fields.find((f) => f.name === "CONTRACT_END")?.source, "suggested");
});

test("警告：終了期日が開始日より前", () => {
  const w = templateWarnings(KEY, ctx(), { CONTRACT_START: "2027-01-01", CONTRACT_END: "2026-12-31" });
  assert.equal(w.length, 1);
  assert.match(w[0]!.message, /終了期日（2026-12-31）が契約開始日（2027-01-01）より前です/);
  assert.deepEqual(templateWarnings(KEY, ctx(), {}), []);
  assert.match(templateWarnings(KEY, ctx(), { TERM_MONTHS: "5年" })[0]!.message, /1 以上の整数の月数/);
  assert.match(templateWarnings(KEY, ctx(), { TERM_MONTHS: "36", CONTRACT_END: "2031-11-30" })[0]!.message, /契約期間（36か月）は使っていません/);
  assert.deepEqual(templateWarnings(KEY, ctx(), { TERM_MONTHS: "60", CONTRACT_END: "2031-11-30" }), []);
});

test("記録へ書く値：当初と同じ期間なら更新の単位は空", () => {
  assert.deepEqual(licenseMasterTermRecord({ CONTRACT_START: "2026-12-01", CONTRACT_END: "2031-11-30", NOTICE_MONTHS: "3か月", RENEWAL_TERM: "当初と同じ期間" }),
    { effectiveOn: "2026-12-01", expiresOn: "2031-11-30", noticeMonths: 3, renewalMonths: null });
  assert.equal(licenseMasterTermRecord({ CONTRACT_START: "2026-12-01", CONTRACT_END: "2031-11-30", RENEWAL_TERM: "2年間" })?.renewalMonths, 24);
  assert.equal(licenseMasterTermRecord({ CONTRACT_START: "2026-12-01", CONTRACT_END: "2025-11-30" }), null);
});

test("決定：契約の記録の開始日・満了日・自動更新・予告・更新の単位を、変わったところだけ書く", async () => {
  const sqls: Array<{ sql: string; params: unknown[] }> = [];
  const client = {
    async query(sql: string, params: unknown[] = []) {
      sqls.push({ sql, params });
      if (/FROM agreements WHERE id = \$1 FOR UPDATE/.test(sql)) {
        return { rows: [{ id: 7, agreement_no: "ARC-LIC-2026-0123", effective_on: "2026-12-01", expires_on: null,
                          auto_renewal: false, renewal_notice_months: null, renewal_months: null }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
  };
  const values = { CONTRACT_START: "2026-12-01", CONTRACT_END: "2031-11-30", NOTICE_MONTHS: "3か月", RENEWAL_TERM: "当初と同じ期間" };
  const result = await applyWriteBack(client as any, {
    documentId: 1, documentNo: "ARC-LIC-2026-0123", templateKey: KEY, manual: {}, context: {}, values,
    conditionIds: [], agreementId: 7, actor: "test"
  });
  assert.deepEqual(result.agreement, { agreementId: 7, agreementNo: "ARC-LIC-2026-0123", changes: [
    { label: "有効期間の終了", from: null, to: "2031-11-30" },
    { label: "自動更新", from: "なし", to: "あり" },
    { label: "更新の通知（か月前）", from: null, to: "3" }
  ] });
  const update = sqls.find((x) => /UPDATE agreements/.test(x.sql));
  assert.deepEqual(update?.params, [7, "2026-12-01", "2031-11-30", true, 3, null]);
  // ほかのひな形では書かない。
  sqls.length = 0;
  const other = await applyWriteBack(client as any, {
    documentId: 2, documentNo: "X", templateKey: "service_master", manual: {}, context: {}, values, conditionIds: [], agreementId: 7, actor: "test"
  });
  assert.equal(other.agreement, null);
  assert.equal(sqls.some((x) => /UPDATE agreements|FOR UPDATE/.test(x.sql)), false);
});
