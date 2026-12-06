import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildPoSheet, contractFormLabel, defaultPayDay, IN_LIEU_PAYMENT_RULE, REVENUE_SHARE_PAYMENT_RULE, LAW_FREELANCE, LAW_TORITEKI, licenseCalc } from "./po-sheet.js";
import { buildTemplateContext } from "./template-context.js";
import { renderDocumentHtml } from "./render.js";

const r7 = readFileSync(new URL("../../../../../infra/v3/templates/purchase_order_r7_body.html", import.meta.url), "utf8");

const study = {
  item_name: "検討作業", payment_terms: "準委任", delivery_kind: "SERVICE", quantity: 1, unit: "式",
  unit_price: 120000, amount_ex_tax: 120000, calc_method: "FIXED", deliverable_ownership: "発注者",
  period_label: "役務提供期間", period_text: "2027年7月1日〜8月31日"
};
const card = {
  item_name: "数字カード 表・裏", payment_terms: "請負", delivery_kind: "DELIVERABLE", quantity: 2, unit: "面",
  unit_price: 45000, amount_ex_tax: 90000, calc_method: "FIXED", deliverable_ownership: "発注者",
  spec: "63×88mm・4色", delivery_date: "2027-10-18"
};
const summary = {
  item_name: "サマリーカード", payment_terms: "請負", delivery_kind: "DELIVERABLE", quantity: 2, unit: "面",
  unit_price: 45000, amount_ex_tax: 90000, calc_method: "FIXED", deliverable_ownership: "発注者",
  open: { qty: { reason: "テストプレイの結果で決まるため", due: "2027-08-31", hint: "1〜2面" },
          spec: { reason: "テストプレイの結果で決まるため", due: "2027-08-31" } }
};

const field = (sheet: ReturnType<typeof buildPoSheet>, line: number, label: string) =>
  [...sheet.lines[line].rows.flatMap((r) => [r.left, r.right]), sheet.lines[line].spec].find((f) => f && f.label === label);

test("契約形態：行に無ければ約款第2条の既定（成果物の納品は請負、役務は準委任）", () => {
  assert.equal(contractFormLabel({ payment_terms: "委任" }), "委任");
  assert.equal(contractFormLabel({ delivery_kind: "SERVICE" }), "準委任");
  assert.equal(contractFormLabel({ delivery_kind: "DELIVERABLE" }), "請負");
  assert.equal(contractFormLabel({}), "請負");
});

test("支払日の既定：個人は20日、法人は末日（規則で変えられる）", () => {
  assert.equal(defaultPayDay("individual"), "20日");
  assert.equal(defaultPayDay("corporation"), "末日");
  assert.equal(defaultPayDay(null), "末日");
  assert.equal(defaultPayDay("individual", { individual: "25日" }), "25日");
});

test("明細は品目 × 欄。全品目で同じ欄は共通の条件に寄せ、原則どおりの受領・検査・支払期日は出さない", () => {
  const sheet = buildPoSheet([study, card], { payDay: "末日" });
  assert.deepEqual(sheet.common.map((c) => c.label), ["受領の場所"]);
  // 権利の帰属は全品目で同じでも品目のカードに出す
  assert.equal(field(sheet, 0, "権利の帰属")?.value, "発注者に移転（譲渡型。対価は報酬に含む）");
  // 契約形態は品目で違うので明細に残る
  assert.equal(field(sheet, 0, "契約形態")?.value, "準委任");
  assert.equal(field(sheet, 1, "契約形態")?.value, "請負");
  // 役務は期間、請負は納期
  assert.equal(field(sheet, 0, "役務提供期間")?.value, "2027年7月1日〜8月31日");
  assert.equal(field(sheet, 1, "納期")?.value, "2027年10月18日");
  // 原則どおりの欄は出さない
  for (const label of ["受領", "検査", "支払期日"]) assert.equal(field(sheet, 1, label), undefined);
  assert.equal(sheet.has_open, false);
  assert.equal(sheet.kind_label, "");
  assert.equal(sheet.subtotal, "¥ 210,000");
});

test("欄の並び：契約形態 → 権利の帰属 → 対価の計算 → 数量 → 納期、仕様は最後に幅いっぱいの 1 行", () => {
  const sheet = buildPoSheet([{ ...card, deliverable_ownership: "受注者" }, { ...card, payment_terms: "委任" }], { payDay: "末日" });
  const labels = sheet.lines[0].rows.flatMap((r) => [r.left, r.right]).filter(Boolean).map((f) => f!.label);
  assert.deepEqual(labels, ["契約形態", "権利の帰属", "対価の計算", "数量", "納期"]);
  assert.equal(sheet.lines[0].spec?.label, "仕様");
  assert.equal(sheet.lines[0].spec?.value, "63×88mm・4色");
});

test("行に別の定めがあれば、その品目だけ受領・支払期日を明細に出す", () => {
  const sheet = buildPoSheet([card, { ...card, item_name: "箱", payment_rule: "受領日から30日以内" }], { payDay: "末日" });
  assert.equal(field(sheet, 0, "支払期日"), undefined);
  assert.equal(field(sheet, 1, "支払期日")?.value, "受領日から30日以内");
});

test("未定の欄は理由と予定日つき。数量が未定なら金額は単価で算定、小計から外し、暫定版になる", () => {
  const sheet = buildPoSheet([card, summary], { payDay: "20日" });
  const qty = field(sheet, 1, "数量");
  assert.equal(qty?.value, "");
  assert.deepEqual(qty?.open, { reason: "テストプレイの結果で決まるため", due: "2027年8月31日", hint: "1〜2面" });
  assert.equal(sheet.lines[1].amount, "単価で算定");
  assert.equal(sheet.lines[1].amount_open, true);
  assert.equal(sheet.subtotal, "¥ 90,000");
  assert.equal(sheet.subtotal_label, "確定額 小計（税抜）");
  assert.equal(sheet.kind_label, "暫定版");
  // 理由と予定日が同じ欄は 1 行にまとめる
  assert.deepEqual(sheet.open_summary, [{ items: "No.2 の数量、No.2 の仕様", reason: "テストプレイの結果で決まるため", due: "2027年8月31日" }]);
});

test("理由か予定日が欠けた未定は未定として扱わない（発行の側で止める）", () => {
  const sheet = buildPoSheet([{ ...card, open: { spec: { reason: "検討中", due: "" } } }], { payDay: "末日" });
  assert.equal(sheet.has_open, false);
  assert.equal(field(sheet, 0, "仕様")?.value, "63×88mm・4色");
});

test("補充・変更の印：確定と変更前の値を持つ", () => {
  const sheet = buildPoSheet([{ ...card, marks: { spec: { mark: "conf" }, due: { mark: "chg", old: "2027年10月29日" } } }],
    { payDay: "末日", kind: "変更" });
  assert.equal(field(sheet, 0, "仕様")?.mark_label, "確定");
  assert.equal(field(sheet, 0, "納期")?.old, "2027年10月29日");
  assert.equal(sheet.kind_label, "変更");
});

test("通知特約：文か通知先の追加があるときだけ", () => {
  assert.equal(buildPoSheet([card], { payDay: "末日" }).has_notice_terms, false);
  const sheet = buildPoSheet([card], { payDay: "末日", noticeNote: "外部ディレクターの指示は担当者が了承したものに限る",
    noticeContacts: [{ label: "外部ディレクター", name: "山辺 透", contact: "yamabe@example.jp" }, { name: "" }] });
  assert.equal(sheet.has_notice_terms, true);
  assert.deepEqual(sheet.notice_contacts, [{ label: "外部ディレクター", name: "山辺 透", contact: "yamabe@example.jp" }]);
});

test("発注書の文脈：支払日と法令は手入力が先、無ければ相手先の法人・個人で決める", () => {
  const ind = buildTemplateContext("purchase_order", { condition: { counterparty: { kind: "individual" } } }, { items: [card] });
  assert.equal((ind.po7 as any).pay_day, "20日");
  assert.equal((ind.po7 as any).applicable_law, LAW_FREELANCE);
  const corp = buildTemplateContext("purchase_order", { condition: { counterparty: { kind: "corporation" } } },
    { items: [card], PAYMENT_DAY: "25日" });
  assert.equal((corp.po7 as any).pay_day, "25日");
  assert.equal((corp.po7 as any).applicable_law, LAW_TORITEKI);
  // 海外版には差さない
  assert.equal(buildTemplateContext("intl_purchase_order", {}, { items: [card] }).po7, undefined);
});

test("r7 の本文：1 ページ目は帯と支払情報と署名、2 ページ目は品目 × 欄・未定の要約・通知特約", () => {
  const ctx = buildTemplateContext("purchase_order", { condition: { counterparty: { kind: "corporation" } } },
    { items: [study, summary], NOTICE_TERMS: "提出の連絡は order@example.jp を CC に" });
  const html = renderDocumentHtml(r7, { ...ctx, VENDOR_NAME: "有限会社しずくデザイン", VENDOR_ADDRESS: "東京都台東区蔵前3-1-1",
    INVOICE_REGISTRATION_NUMBER: "T1234567890123", ORDER_NO: "ARC-PO-2027-0012", BANK_NAME: "みなと信用金庫", BRANCH_NAME: "芝浦支店",
    ACCOUNT_TYPE: "普通", ACCOUNT_NUMBER: "1234567", ACCOUNT_HOLDER_KANA: "ユ）シズクデザイン" }, { terms_spot_2026_r2: "" });
  assert.match(html, /data-layout="po-v3-2026-12r7"/);
  assert.match(html, /<span class="r7-kind">暫定版<\/span>/);
  assert.match(html, /当初の発注/);
  // 共通の条件の帯：検査 → 完成の条件 → 支払方法 → 生成AI → 法令の順
  const order = ["<th>検査</th>", "<th>完成の条件</th>", "<th>支払方法</th>", "<th>生成AIの利用</th>", "<th>適用される法令</th>"]
    .map((t) => html.indexOf(t));
  assert.ok(order.every((i) => i > 0) && order.every((v, i, a) => i === 0 || a[i - 1] < v), "帯の並び");
  assert.match(html, /受領した日の属する月の翌月末日<br>/);
  // 支払情報：支払日は載せない。金融機関・名義の行は 2 行分の高さ
  assert.match(html, /<tr class="two"><th>金融機関・支店<\/th><td>みなと信用金庫　芝浦支店<\/td><\/tr>/);
  assert.doesNotMatch(html, /<th>支払日<\/th>/);
  // 登録番号は住所と別の行
  assert.match(html, /<div class="r7-addr">東京都台東区蔵前3-1-1<\/div>\s*<div class="r7-sm">登録番号 T1234567890123<\/div>/);
  // 承諾：署名日、着手による承諾の文言なし、署名で成立
  assert.match(html, /発注内容の承諾/);
  assert.match(html, /署名日/);
  assert.doesNotMatch(html, /着手した場合/);
  assert.match(html, /受注者が本発注書に署名した時に成立/);
  // 2 ページ目：未定の欄・要約・通知特約
  assert.match(html, /<span class="r7-open">未定<\/span><span class="r7-why">（テストプレイの結果で決まるため／2027年8月31日まで。見込み 1〜2面）<\/span>/);
  assert.match(html, /内容が定められない事項（明細から集めた一覧）/);
  assert.match(html, /<p class="section-mark">(?:<span class="r7-no">\d+\. <\/span>)?通知特約<\/p>/);
  assert.ok(html.indexOf("内容が定められない事項（明細から集めた一覧）") < html.indexOf("通知特約</p>"), "通知特約は要約の下");
  // 1 ページ目に通知特約の ※ は出さない
  assert.ok(html.indexOf("通知特約</p>") > html.indexOf('class="page-break"'));
});

test("r7 の本文：未定が無ければ暫定版の札・宣言・要約は出ない", () => {
  const ctx = buildTemplateContext("purchase_order", {}, { items: [study, card] });
  const html = renderDocumentHtml(r7, { ...ctx, ORDER_NO: "ARC-PO-2027-0013" }, { terms_spot_2026_r2: "" });
  assert.doesNotMatch(html, /r7-kind/);
  assert.doesNotMatch(html, /当初の発注/);
  assert.doesNotMatch(html, /内容が定められない事項（明細から集めた一覧）/);
  assert.doesNotMatch(html, /通知特約<\/td>/);
  assert.match(html, /（全品目に共通）/);
});

test("対価の型：単価×数量は「1面 ¥45,000 × 2面」、札は単価×数量", () => {
  const sheet = buildPoSheet([card], { payDay: "末日" });
  const price = field(sheet, 0, "対価の計算");
  assert.equal(price?.tag, "単価×数量");
  assert.equal(price?.value, "1面 ¥ 45,000 × 2面");
  assert.equal(sheet.lines[0].amount, "¥ 90,000");
  assert.deepEqual(sheet.pay_lines, [{ tag: "", text: "上記の完成の条件により受領した日の属する月の翌月末日" }]);
});

test("対価の型：定額定期は見出しが月額、回数・期間を出し、数量は出さない", () => {
  const sns = { item_name: "SNS運用支援", payment_terms: "準委任", delivery_kind: "SERVICE", calc_method: "SUBSCRIPTION", cycle: "monthly",
    unit_price: 50000, amount_ex_tax: 300000, quantity: 6, term_start: "2027-04-01", term_end: "2027-09-30", deliverable_ownership: "発注者" };
  const sheet = buildPoSheet([card, sns], { payDay: "末日" });
  assert.equal(sheet.lines[1].amount, "月額 ¥ 50,000");
  assert.equal(field(sheet, 1, "対価の計算")?.value, "月額 ¥ 50,000 × 6回");
  assert.equal(field(sheet, 1, "対価の計算")?.tag, "定額定期");
  assert.equal(field(sheet, 1, "回数・期間")?.value, "2027年4月1日〜2027年9月30日（6回）");
  assert.equal(field(sheet, 1, "数量"), undefined);
  assert.deepEqual(sheet.pay_lines.map((l) => l.tag), ["単価×数量", "定額定期"]);
});

test("業績連動：初版の利用許諾料を兼ねる制作報酬は 60 日以内に払う額。初版はこの報酬に含み、2版目以降は利用許諾条件", () => {
  const manuscript = { item_name: "原稿", payment_terms: "請負", calc_method: "ROYALTY", provisional: true, condition_id: 7,
    deliverable_ownership: "受注者", amount_ex_tax: 300000, quantity: 1, delivery_date: "2027-09-30" };
  const sheet = buildPoSheet([manuscript], { payDay: "末日",
    licenses: [{ usage: "出版（紙）（独占）", fee: "8 %（初版は制作報酬に充当）", guarantee: "—", cover_ids: [7], scope: "日本 ／ 日本語", term: "期間の定めなし" }] });
  const price = field(sheet, 0, "対価の計算");
  assert.equal(price?.tag, "業績連動");
  assert.match(price!.value, /制作報酬 ¥ 300,000：初版の利用許諾料の算定方法（利用許諾条件 L-1）で見込んだ額で確定（減額しない）/);
  assert.match(price!.value, /初版の利用許諾料はこの制作報酬に充当し、上回った差額は利用許諾料として初版の計算書で支払う。2版目以降は利用許諾条件 L-1に従い利用許諾料を支払う/);
  assert.match(sheet.licenses[0].fee, /初版分は No.1 の制作報酬に充当し、上回った差額を初版の計算書で支払う/);
  assert.equal(field(sheet, 0, "支払期日")?.value, IN_LIEU_PAYMENT_RULE);
  assert.equal(field(sheet, 0, "権利の帰属")?.value, "受注者に留保（利用許諾型。条件は利用許諾条件 L-1）");
  assert.equal(sheet.lines[0].amount, "¥ 300,000");
  assert.equal(sheet.subtotal, "¥ 300,000");
  assert.deepEqual(sheet.blocks, []);
  // 支払は制作報酬として受領日（納期が上限）から。利用許諾料の支払日には結び付けない
  assert.doesNotMatch(IN_LIEU_PAYMENT_RULE, /利用許諾料の支払期日/);
  assert.match(IN_LIEU_PAYMENT_RULE, /受領日（合意した納期に発注者の管理下にあるものは納期）から60日以内/);
  // 帯：制作報酬は受領月の翌月、2版目以降の利用許諾料は計算の契機ごと
  assert.deepEqual(sheet.pay_lines.map((l) => l.tag), ["制作報酬", "業績連動"]);
  assert.equal(sheet.pay_lines[0].text, "上記の完成の条件により受領した日の属する月の翌月末日");
  assert.equal(sheet.licenses[0].no, "L-1");
});

test("業績連動だけ（固定額なし）は発行を止める。AG があれば止めない。レベニューシェアは イニシャル（固定額）＋ 業績連動 で、支払期日の定めを書く", () => {
  const chara = { item_name: "キャラクターデザイン", calc_method: "ROYALTY", condition_id: 9, deliverable_ownership: "受注者", amount_ex_tax: 0 };
  const lic = { usage: "製品化（独占）", fee: "3 %", guarantee: "—", cover_ids: [9] };
  assert.equal(buildPoSheet([chara], { payDay: "末日", licenses: [lic] }).blocks.length, 1);
  assert.equal(buildPoSheet([chara], { payDay: "末日", licenses: [{ ...lic, guarantee: "AG ¥ 100,000" }] }).blocks.length, 0);
  const incentive = { item_name: "ゲームデザイン", calc_method: "ROYALTY", deliverable_ownership: "発注者", amount_ex_tax: 0, rate_pct: 2 };
  // 取適法があるので、業績連動だけにはしない（2026-12-01 の決定）。イニシャル（固定額）を立てる。
  const only = buildPoSheet([incentive], { payDay: "末日" });
  assert.equal(only.blocks.length, 1);
  assert.match(only.blocks[0], /イニシャル（固定額）がありません。納入日から60日以内に払う固定額/);
  const withFee = buildPoSheet([{ ...incentive, amount_ex_tax: 200000 }], { payDay: "末日" });
  assert.equal(withFee.blocks.length, 0);
  assert.equal(field(withFee, 0, "対価の計算")?.value, "イニシャル（固定額） ¥ 200,000 ＋ インセンティブ報酬（料率 2%）");
  assert.ok(JSON.stringify(withFee).includes(REVENUE_SHARE_PAYMENT_RULE), "支払期日の定めが品目に出る");
  assert.match(REVENUE_SHARE_PAYMENT_RULE, /納入日から60日以内の日、または別に定めた支払期日の、いずれか早い日/);
  assert.match(REVENUE_SHARE_PAYMENT_RULE, /初回の算定では算定した報酬の額からイニシャルを差し引いた残額を、2回目以降は算定日に算定した報酬の額/);
  assert.equal(withFee.reward_note, "業績連動の対価（No.1）は、明細と利用許諾条件の計算方法による");
});

test("r7 の本文：利用許諾条件はカード、対価の型の札、支払方法は型ごとの行", () => {
  const manuscript = { item_name: "原稿", payment_terms: "請負", calc_method: "ROYALTY", provisional: true, condition_id: 7,
    deliverable_ownership: "受注者", amount_ex_tax: 300000, quantity: 1, delivery_date: "2027-09-30" };
  const ctx = buildTemplateContext("purchase_order", {
    licenseTerms: [{ id: 1, usageType: "pub_print", exclusivity: "exclusive", licenseFeeBasis: "in_lieu", ratePct: 8, covers: [7], creditNotice: "著：星野 ゆい" }]
  }, { items: [card, { ...manuscript, line_no: 2 }] });
  const html = renderDocumentHtml(r7, { ...ctx, ORDER_NO: "ARC-PO-2027-0030" }, { terms_spot_2026_r2: "" });
  assert.match(html, /<table class="r7-lic"/);
  assert.match(html, /<strong>L-1<\/strong>/);
  assert.match(html, /<th>クレジット表記<\/th><td colspan="3">著：星野 ゆい<\/td>/);
  assert.match(html, /<span class="r7-ptag">業績連動<\/span>/);
  assert.match(html, /<span class="r7-ptag">制作報酬<\/span>上記の完成の条件により受領した日の属する月の翌月末日/);
  assert.doesNotMatch(html, /<th class="l" style="width:22%;">利用形態<\/th>/);
});

test("利用許諾料の計算の契機：イベント式は出来事ごと、時限式は周期で締める（通常の利用許諾料の計算と同じ型）", () => {
  assert.deepEqual(licenseCalc({ trigger: "event", usage_type: "pub_print" }, "末日"),
    { trigger_label: "イベント式", calc: "刷（製造）ごとに計算書を発行し、発行した月の翌月末日に支払う" });
  assert.deepEqual(licenseCalc({ trigger: "event", usage_type: "sublicense" }, "20日"),
    { trigger_label: "イベント式", calc: "再許諾先からの入金ごとに計算書を発行し、発行した月の翌月20日に支払う" });
  assert.deepEqual(licenseCalc({ trigger: "periodic", cycle: "half_year" }, "末日"),
    { trigger_label: "時限式", calc: "6か月ごと（半期）に締めて計算書を発行し、発行した月の翌月末日に支払う" });
  // 契機が分からなければ時限式・3か月ごと。条件の支払条件の文があればそれで書く
  assert.deepEqual(licenseCalc({ payment_terms: "計算書の発行月の翌月末日払い" }, "末日"),
    { trigger_label: "時限式", calc: "3か月ごと（四半期）に締めて計算書を発行し、計算書の発行月の翌月末日払い" });
});

test("発注書の文脈：利用許諾条件の契機は計算書の台帳と同じ判定（決済の型 → statement_timing → 利用形態）", () => {
  const ctx = buildTemplateContext("purchase_order", { licenseTerms: [
    { id: 1, conditionNo: "CL-1", usageType: "in_house", exclusivity: "exclusive", ratePct: 3, settlementMode: "open" },
    { id: 2, conditionNo: "CL-2", usageType: "pub_digital", exclusivity: "exclusive", ratePct: 10, statementTiming: "periodic", settlementCycle: "year" },
    { id: 3, conditionNo: "CL-3", usageType: "oem", exclusivity: "non_exclusive", ratePct: 5 }
  ] }, { items: [{ ...card, deliverable_ownership: "受注者" }] });
  const lic = (ctx.po7 as any).licenses as Array<{ no: string; trigger_label: string; calc: string }>;
  const byLabel = Object.fromEntries(lic.map((l) => [l.calc.split("ごと")[0], l.trigger_label]));
  assert.equal(byLabel["製造"], "イベント式");
  assert.equal(lic.find((l) => l.calc.startsWith("12か月ごと"))?.trigger_label, "時限式");
  // 利用形態が OEM で型も timing も無ければイベント式（台帳の推し方と同じ）
  assert.equal(lic.filter((l) => l.trigger_label === "イベント式").length, 2);
  const html = renderDocumentHtml(r7, { ...ctx, ORDER_NO: "ARC-PO-2027-0040" }, { terms_spot_2026_r2: "" });
  assert.match(html, /<th>計算の契機と支払<\/th><td colspan="3"><span class="r7-ptag">イベント式<\/span>製造ごとに計算書を発行し/);
  assert.match(html, /<span class="r7-ptag">時限式<\/span>12か月ごと（年1回）に締めて計算書を発行し/);
});

// 約款第2版は部品 terms_spot_2026_r2（infra/v3/225）。r7 だけが差し込み、r6 までは第1版（terms_spot_2026）のまま。
test("r7 は基本契約なしのとき約款第2版（全15条）を末尾に付け、発注書番号を入れる", () => {
  const terms2 = readFileSync(new URL("../../../../../infra/v3/templates/terms_spot_2026_r2.html", import.meta.url), "utf8");
  const ctx = buildTemplateContext("purchase_order", {}, { items: [study, card] });
  const html = renderDocumentHtml(r7, { ...ctx, HAS_BASE_CONTRACT: false, ORDER_NO: "ARC-PO-2027-0050" },
    { terms_spot_2026_r2: terms2 });
  assert.match(html, /第15条（/);
  assert.match(html, /第9条（生成AI）/);
  assert.match(html, /発注書番号 ARC-PO-2027-0050/);
  const withBase = renderDocumentHtml(r7, { ...ctx, HAS_BASE_CONTRACT: true, ORDER_NO: "ARC-PO-2027-0050" },
    { terms_spot_2026_r2: terms2 });
  assert.doesNotMatch(withBase, /第15条（/);
  const r6 = readFileSync(new URL("../../../../../infra/v3/templates/purchase_order_v3_body.html", import.meta.url), "utf8");
  assert.match(r6, /\{\{> terms_spot_2026\}\}/, "r6 までは第1版のまま");
  assert.doesNotMatch(r7, /\{\{> terms_spot_2026\}\}/);
});

// 補充・変更の書面（発注台帳）。1 ページ目は po7.revision、変更は変わる品目だけ明細に出す。約款は第 1 版にだけ付ける。
test("r7：補充は署名欄の代わりに交付の記録、約款を付けない。変更は承諾の署名と変わる品目だけ", () => {
  const terms2 = "<section>約款第2版 第15条（</section>";
  const base = buildTemplateContext("purchase_order", {}, { items: [study, card] });
  const items = [study, card].map((r, i) => ({ ...r, condition_id: 100 + i }));
  const revision = (kind: string) => ({
    kind, revision_no: 2, base_no: "ARC-PO-2027-0050", base_date: "2027-01-05",
    defined: [{ item: "No.2 カード", label: "数量", value: "12 点", basis: "1/10 のメール" }], extended: [],
    still_open: [], contacts: [{ label: "発注者の担当者", before: "", after: "制作部　浅井", changed: false }], contacts_changed: false,
    changes: kind === "change" ? [{ item: "No.1 研究", label: "単価", old: "¥ 150,000", now: "¥ 180,000" }] : [],
    added: [], removed: [], change_category: "その他、当事者の合意による条件の変更", change_reason: "納品方法の変更", cost_text: "",
    affected: kind === "change" ? [100] : []
  });
  const render = (kind: string) => {
    const ctx = buildTemplateContext("purchase_order", {}, { items, _revision: revision(kind), ORDER_KIND: kind === "change" ? "変更" : "補充" });
    return renderDocumentHtml(r7, { ...base, ...ctx, HAS_BASE_CONTRACT: false, ORDER_NO: "ARC-PO-2027-0050-v2", VENDOR_EMAIL: "v@example.test" },
      { terms_spot_2026_r2: terms2 });
  };
  const sup = render("supplement");
  assert.match(sup, /<strong>補充<\/strong>して明示するもので/);
  assert.match(sup, /交付の記録/);
  assert.match(sup, /電子メール（v@example\.test）/);
  assert.doesNotMatch(sup, /発注内容の承諾|変更内容の承諾/);
  assert.match(sup, /補充により定める事項[\s\S]*12 点[\s\S]*1\/10 のメール/);
  assert.match(sup, /本書面により、内容が定められない事項はすべて定まりました/);
  assert.doesNotMatch(sup, /約款第2版/, "約款は第 1 版にだけ付ける");
  assert.doesNotMatch(sup, /class="section-mark">(?:<span class="r7-no">\d+\. <\/span>)?発注の内容/, "第 1 版の報酬・共通の条件・支払情報は出さない");
  const chg = render("change");
  assert.match(chg, /変更内容の承諾/);
  assert.match(chg, /本変更は、受注者が本書面に署名した時に成立します/);
  assert.match(chg, /変更する事項[\s\S]*¥ 150,000[\s\S]*¥ 180,000/);
  assert.doesNotMatch(chg, /class="section-mark">(?:<span class="r7-no">\d+\. <\/span>)?担当者（通知先）/, "担当者が変わらない変更の書面にはカードを出さない");
  assert.match(sup, /class="section-mark">(?:<span class="r7-no">\d+\. <\/span>)?担当者（通知先）/, "補充の書面には変わらなくても出す");
  const sheet = buildPoSheet(items, { payDay: "末日", revision: revision("change") });
  assert.deepEqual(sheet.lines.map((l) => l.no), ["No.1"], "明細は変わる品目だけ");
});

test("見出しの番号は文字で入れる（Word に貼っても残る）：本文の頭から数え、別紙の改ページで 1 に戻す。目印の無い古い版には触らない", async () => {
  const { bakeSectionNumbers } = await import("./render.js");
  const html = `<body data-r7-num="text"><p class="section-mark">発注の内容</p><!-- <p class="section-mark">例</p> -->
<p class="section-mark first">共通の条件</p><p class="page-break r7-renum"></p><p class="section-mark first">業務明細</p></body>`;
  const out = bakeSectionNumbers(html);
  assert.deepEqual([...out.matchAll(/<span class="r7-no">(\d+)\. <\/span>([^<]+)/g)].map((m) => `${m[1]} ${m[2]}`),
    ["1 発注の内容", "2 共通の条件", "1 業務明細"]);
  assert.match(out, /<!-- <p class="section-mark">例<\/p> -->/, "コメントの中は数えない");
  const old = '<body><p class="section-mark">発注の内容</p></body>';
  assert.equal(bakeSectionNumbers(old), old, "目印の無い古い版（CSS で振る）はそのまま");
});

test("受注者帰属の品目の権利の帰属：利用許諾料が報酬に含む・無償なら、そのことを品目の側にも添える（条件の値から）", () => {
  const row = { item_name: "原稿", payment_terms: "請負", calc_method: "UNIT", condition_id: 7,
    deliverable_ownership: "受注者", amount_ex_tax: 308000, unit_price: 14000, quantity: 22, delivery_date: "2026-11-18" };
  const lic = (fee_basis: string) => ({ usage: "出版（電子）（非独占）", fee: "利用許諾料は業務委託報酬に含む", guarantee: "—", scope: "日本 ／ 日本語",
    term: "期間の定めなし", fee_basis });
  const rights = (licenses: ReturnType<typeof lic>[]) => field(buildPoSheet([row], { payDay: "末日", licenses }), 0, "権利の帰属")?.value;
  assert.equal(rights([lic("included")]), "受注者に留保（利用許諾型。条件は利用許諾条件 L-1。報酬に利用許諾の対価を含む）");
  assert.equal(rights([lic("free")]), "受注者に留保（利用許諾型。条件は利用許諾条件 L-1。利用許諾は無償）");
  assert.equal(rights([lic("separate")]), "受注者に留保（利用許諾型。条件は利用許諾条件 L-1）");
  // 指す条件の扱いが割れていれば添えない（どれの話か読めないため）
  assert.equal(rights([lic("included"), lic("separate")]), "受注者に留保（利用許諾型。条件は利用許諾条件 L-1・L-2）");
  assert.equal(rights([lic("included"), lic("included")]), "受注者に留保（利用許諾型。条件は利用許諾条件 L-1・L-2。報酬に利用許諾の対価を含む）");
});

test("利用許諾条件の「計算の契機と支払」は許諾料の扱いで書き分ける（含む・無償・一括に計算書の文を出さない）", () => {
  const inc = licenseCalc({ fee_basis: "included", trigger: "event", usage_type: "pub_print" }, "末日", ["No.1"]);
  assert.equal(inc.trigger_label, "報酬に含む");
  assert.equal(inc.calc, "利用許諾料は No.1 の業務委託報酬に含めて支払う（別途の利用許諾料の計算書の発行・支払はない）");
  assert.doesNotMatch(inc.calc, /計算書を発行し/);
  assert.equal(licenseCalc({ fee_basis: "free" }, "末日").trigger_label, "無償");
  const lump = licenseCalc({ fee_basis: "separate", fee_kind: "lump", trigger: "event", usage_type: "pub_print" }, "20日");
  assert.deepEqual(lump, { trigger_label: "一括", calc: "一括の利用許諾料は、成果物を受領した日の属する月の翌月20日に支払う（利用許諾料の計算書は発行しない）" });
  const both = licenseCalc({ fee_basis: "separate", fee_kind: "lump_royalty", trigger: "event", usage_type: "pub_print" }, "末日");
  assert.equal(both.trigger_label, "一括＋イベント式");
  assert.equal(both.calc, "一括の利用許諾料は、成果物を受領した日の属する月の翌月末日に支払う。ロイヤリティは、刷（製造）ごとに計算書を発行し、発行した月の翌月末日に支払う");
  // ロイヤリティ・初版の特約はこれまでどおり。
  assert.equal(licenseCalc({ fee_basis: "separate", fee_kind: "royalty", trigger: "event", usage_type: "pub_print" }, "末日").trigger_label, "イベント式");
  assert.equal(licenseCalc({ fee_basis: "in_lieu", trigger: "periodic", cycle: "half_year" }, "末日").trigger_label, "時限式");
});

test("r7 の利用許諾条件のカード：業務委託報酬に含む条件は、対象の品目の報酬に含めて払うと書く", () => {
  const sheet = buildPoSheet([{ condition_id: 11, line_no: 1, item_name: "原稿", amount_ex_tax: 100000, deliverable_ownership: "受注者" }],
    { payDay: "末日", licenses: [{ usage: "出版（紙）（独占）", fee: "利用許諾料は業務委託報酬に含む", fee_basis: "included", trigger: "event", usage_type: "pub_print" }] });
  assert.equal(sheet.licenses[0].trigger_label, "報酬に含む");
  assert.match(sheet.licenses[0].calc, /No\.1 の業務委託報酬に含めて支払う/);
});
