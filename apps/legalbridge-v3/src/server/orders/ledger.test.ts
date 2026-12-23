import test from "node:test";
import assert from "node:assert/strict";
import {
  blockersOf, classify, LINE_FIELDS, orderInputs, orderOpenOf, overlayLines, revisionPaper, snapshotOf, supplementOnlyItems, supplementsOnly, withMarks, type FieldRow
} from "./ledger.js";
import { buildPoSheet } from "../documents/po-sheet.js";

const seed = (over: Record<string, unknown> = {}) => ({
  condition_id: 11, item_name: "キービジュアル", spec: "", quantity: 1, unit: null, unit_price: 300000,
  payment_terms: "請負", delivery_kind: "DELIVERABLE", deliverable_ownership: "発注者",
  delivery_date: "2027-01-31", amount_ex_tax: 300000, calc_method: "FIXED", ...over
});
const f = (key: string, state: FieldRow["state"], value: unknown = null, extra: Partial<FieldRow> = {}): FieldRow =>
  ({ conditionId: 11, key, state, value, reason: null, dueOn: null, ...extra });

test("欄の並びは r7 の明細と同じ（契約形態 → 権利 → 単価 → 数量 → 納期 → … → 仕様）", () => {
  assert.deepEqual(LINE_FIELDS.map((d) => d.key),
    ["form", "rights", "price", "qty", "due", "recv", "place", "insp", "pay", "hand", "spec"]);
});

test("台帳の値は条件の種を上書きし、数量・単価から金額を計算し直す", () => {
  const [row] = overlayLines([seed()], [
    f("qty", "set", { quantity: 12, unit: "点" }), f("price", "set", 30000), f("spec", "set", "A4 縦\nCMYK"),
    f("form", "set", "準委任"), f("due", "set", "2027年1月〜3月の各月")
  ]);
  assert.equal(row.quantity, 12);
  assert.equal(row.unit, "点");
  assert.equal(row.amount_ex_tax, 360000);
  assert.equal(row.spec, "A4 縦\nCMYK");
  assert.equal(row.delivery_kind, "SERVICE");
  assert.equal(row.period_text, "2027年1月〜3月の各月");
});

test("未定の欄は行の open に入り、r7 の明細に理由と予定日が出る", () => {
  const lines = overlayLines([seed()], [f("spec", "open", null, { reason: "仕様の検討中", dueOn: "2027-01-15" })]);
  assert.deepEqual(lines[0].open, { spec: { reason: "仕様の検討中", due: "2027-01-15" } });
  const sheet = buildPoSheet(lines, { payDay: "末日" });
  assert.equal(sheet.has_open, true);
  assert.equal(sheet.lines[0].spec?.open?.reason, "仕様の検討中");
  assert.match(sheet.open_summary[0].items, /No\.1 の仕様/);
});

test("別の条件の欄は重ねない", () => {
  const [row] = overlayLines([seed()], [{ ...f("spec", "set", "別の品目"), conditionId: 99 }]);
  assert.equal(row.spec, "");
});

test("発注全体の欄は値のあるものだけ手入力として渡す", () => {
  assert.deepEqual(orderInputs([
    { conditionId: null, key: "PAYMENT_DAY", state: "set", value: "20日", reason: null, dueOn: null },
    { conditionId: null, key: "SPECIAL_TERMS", state: "blank", value: null, reason: null, dueOn: null },
    { conditionId: null, key: "UNKNOWN", state: "set", value: "x", reason: null, dueOn: null },
    f("spec", "set", "明細の欄は入れない")
  ]), { PAYMENT_DAY: "20日" });
});

test("発行を止める：明細が無い・未定にできない欄の未定・理由や予定日の無い未定・仕様が決まっている発注の未定・必須の空", () => {
  assert.match(blockersOf("evolving", [], [])[0].message, /明細の行/);
  const rights = blockersOf("evolving", overlayLines([seed()], []), [f("rights", "open", null, { reason: "x", dueOn: "2027-01-01" })]);
  assert.match(rights[0].message, /権利の帰属は未定にできません/);
  const noDue = blockersOf("evolving", [seed()], [f("spec", "open", null, { reason: "検討中" })]);
  assert.match(noDue[0].message, /理由と予定日がありません/);
  const fixed = blockersOf("fixed", [seed()], [f("spec", "open", null, { reason: "検討中", dueOn: "2027-01-15" })]);
  assert.match(fixed[0].message, /仕様が決まっている発注/);
  const empty = blockersOf("evolving", [seed({ deliverable_ownership: null })], []);
  assert.match(empty[0].message, /No\.1 の権利の帰属が空/);
  assert.deepEqual(blockersOf("evolving", [seed()], [f("spec", "open", null, { reason: "検討中", dueOn: "2027-01-15" })]), []);
});

const snap = (fields: FieldRow[], order: Record<string, string> = {}, seeds = [seed()]) =>
  snapshotOf(overlayLines(seeds, fields), order);
const openSpec = f("spec", "open", null, { reason: "仕様の検討中", dueOn: "2027-01-15" });

test("初回：未定があれば暫定版、なければ発注書", () => {
  assert.equal(classify(null, snap([openSpec])).kind, "initial_provisional");
  assert.equal(classify(null, snap([])).kind, "initial");
});

test("未定 → 値あり は補充（確定の印）。予定日が動いたら補充（延長の印・旧い予定日）", () => {
  const prev = snap([openSpec]);
  const conf = classify(prev, snap([f("spec", "set", "A4 縦")]));
  assert.equal(conf.kind, "supplement");
  assert.deepEqual(conf.marks, [{ conditionId: 11, key: "spec", mark: "conf", old: "" }]);
  const ext = classify(prev, snap([{ ...openSpec, dueOn: "2027-02-15" }]));
  assert.equal(ext.kind, "supplement");
  assert.deepEqual(ext.marks, [{ conditionId: 11, key: "spec", mark: "ext", old: "2027-01-15" }]);
});

test("値あり → 違う値、行の増減、発注全体の欄の変更は変更。通知特約だけの変更は補充", () => {
  const prev = snap([f("spec", "set", "A4 縦")], { PAYMENT_DAY: "末日" });
  const chg = classify(prev, snap([f("spec", "set", "A3 横")], { PAYMENT_DAY: "末日" }));
  assert.equal(chg.kind, "change");
  assert.deepEqual(chg.marks, [{ conditionId: 11, key: "spec", mark: "chg", old: "A4 縦" }]);
  const added = classify(prev, snap([f("spec", "set", "A4 縦")], { PAYMENT_DAY: "末日" },
    [seed(), seed({ condition_id: 12, item_name: "ロゴ" })]));
  assert.equal(added.kind, "change");
  const pay = classify(prev, snap([f("spec", "set", "A4 縦")], { PAYMENT_DAY: "20日" }));
  assert.equal(pay.kind, "change");
  const notice = classify(prev, snap([f("spec", "set", "A4 縦")], { PAYMENT_DAY: "末日", NOTICE_TERMS: "CC に◯◯" }));
  assert.equal(notice.kind, "supplement");
  assert.equal(classify(prev, snap([f("spec", "set", "A4 縦")], { PAYMENT_DAY: "末日" })).kind, "none");
});

test("確定と変更が混ざれば分けて出す。決めた欄を未定に戻すのは変更", () => {
  const two = [seed(), seed({ condition_id: 12, item_name: "ロゴ" })];
  const prev = snap([openSpec, { ...f("spec", "set", "白黒"), conditionId: 12 }], {}, two);
  const mixed = classify(prev, snap([f("spec", "set", "A4"), { ...f("spec", "set", "カラー"), conditionId: 12 }], {}, two));
  assert.equal(mixed.kind, "split");
  const reopen = classify(snap([f("spec", "set", "A4")]), snap([openSpec]));
  assert.equal(reopen.kind, "change");
});

test("印は明細の行に付き、r7 の明細が確定・変更を出す", () => {
  const prev = snap([openSpec, f("qty", "set", { quantity: 10 })]);
  const lines = overlayLines([seed()], [f("spec", "set", "A4 縦"), f("qty", "set", { quantity: 12 })]);
  const { marks } = classify(prev, snapshotOf(lines, {}));
  const sheet = buildPoSheet(withMarks(lines, marks), { payDay: "末日" });
  const all = [...sheet.lines[0].rows.flatMap((r) => [r.left, r.right]), sheet.lines[0].spec].filter(Boolean);
  assert.equal(all.find((x) => x!.key === "spec")!.mark, "conf");
  const qty = all.find((x) => x!.key === "qty")!;
  assert.equal(qty.mark, "chg");
  assert.equal(qty.old, "10");
});

test("担当者・通知先の変更は補充（受注者の承諾を要しない通知）。通知先の追加は行の配列のまま渡す", async () => {
  const { orderSnapshotValues, NOTICE_KEYS } = await import("./ledger.js");
  const contacts = [{ label: "外部ディレクター", name: "◯◯", contact: "d@example.test" }, { label: "", name: "", contact: "" }];
  const inputs = orderInputs([{ conditionId: null, key: "notice_contacts", state: "set", value: contacts, reason: null, dueOn: null }]);
  assert.deepEqual(inputs.notice_contacts, [contacts[0]], "空の行は落とす");
  for (const k of ["_ownerStaffId", "VENDOR_CONTACT_NAME", "VENDOR_EMAIL", "VENDOR_CONTACT_PHONE", "NOTICE_TERMS", "notice_contacts"]) {
    assert.ok(NOTICE_KEYS.has(k), k);
  }
  const prev = snapshotOf([seed()], orderSnapshotValues({ _ownerStaffId: 1, PAYMENT_DAY: "末日" }));
  const staff = classify(prev, snapshotOf([seed()], orderSnapshotValues({ _ownerStaffId: 2, PAYMENT_DAY: "末日" })));
  assert.equal(staff.kind, "supplement");
  const more = classify(prev, snapshotOf([seed()], orderSnapshotValues({ _ownerStaffId: 1, PAYMENT_DAY: "末日", notice_contacts: [contacts[0]] })));
  assert.equal(more.kind, "supplement");
  const pay = classify(prev, snapshotOf([seed()], orderSnapshotValues({ _ownerStaffId: 2, PAYMENT_DAY: "20日" })));
  assert.equal(pay.kind, "split", "支払日の変更は変更、担当者の変更は補充");
});

test("補充の書面：定めた欄（根拠つき）・延長・なお定まっていない欄・担当者のカード（変わらなくても出す）", async () => {
  const { revisionPaper, orderSnapshotValues } = await import("./ledger.js");
  const two = [seed(), seed({ condition_id: 12, item_name: "ロゴ" })];
  const prev = snap([openSpec, { ...f("qty", "open", null, { reason: "点数を検討中", dueOn: "2027-01-10" }), conditionId: 12 }],
    orderSnapshotValues({ _ownerStaff: "制作部　浅井", NOTICE_TERMS: "CC に法務" }), two);
  const cur = snap([{ ...openSpec, dueOn: "2027-02-15" }, { ...f("qty", "set", { quantity: 3, unit: "案" }), conditionId: 12 }],
    orderSnapshotValues({ _ownerStaff: "制作部　浅井", NOTICE_TERMS: "CC に法務" }), two);
  const cls = classify(prev, cur);
  assert.equal(cls.kind, "supplement");
  const p = revisionPaper(prev, cur, cls, { kind: "supplement", revisionNo: 2, baseNo: "ARC-PO-2027-0001", baseDate: "2027-01-05",
    basis: new Map([["12:qty", "1/8 のメール"]]) });
  assert.deepEqual(p.defined, [{ item: "No.2 ロゴ", label: "数量", value: "3 案", basis: "1/8 のメール" }]);
  assert.deepEqual(p.extended, [{ item: "No.1 キービジュアル", label: "仕様", from: "2027-01-15", to: "2027-02-15", reason: "仕様の検討中" }]);
  assert.deepEqual(p.still_open, [{ item: "No.1 キービジュアル", label: "仕様", reason: "仕様の検討中", due: "2027-02-15" }]);
  assert.deepEqual(p.contacts.map((c) => [c.label, c.after, c.changed]), [["発注者の担当者", "制作部　浅井", false], ["通知特約", "CC に法務", false]]);
  assert.equal(p.contacts_changed, false);
  assert.deepEqual(p.affected, []);
});

test("変更の書面：変わる欄（単価は円で）・区分の名前・明細に出す品目。確定が混ざればその品目も出す", async () => {
  const { revisionPaper, withMarks: marksOn } = await import("./ledger.js");
  const two = [seed(), seed({ condition_id: 12, item_name: "ロゴ" })];
  const prev = snap([openSpec, { ...f("price", "set", 50000), conditionId: 12 }], {}, two);
  const cur = snap([f("spec", "set", "A4 縦"), { ...f("price", "set", 80000), conditionId: 12 }], {}, two);
  const cls = classify(prev, cur);
  assert.equal(cls.kind, "split");
  const p = revisionPaper(prev, cur, cls, { kind: "change", revisionNo: 3, baseNo: "ARC-PO-2027-0001", baseDate: "2027-01-05",
    changeCategory: "spec_change", changeReason: "色数を増やす", costText: "単価を増額" });
  assert.deepEqual(p.changes, [{ item: "No.2 ロゴ", label: "単価", old: "¥ 50,000", now: "¥ 80,000" }]);
  assert.match(p.change_category, /発注者の都合による仕様の変更/);
  assert.deepEqual(p.affected.sort(), [11, 12], "確定（No.1）も変更の書面の明細に出す");
  const marked = marksOn(overlayLines(two, [{ ...f("price", "set", 80000), conditionId: 12 }]), cls.marks);
  assert.equal(marked[1].marks.price.old, "¥ 50,000", "明細の印の旧値も円で");
});

test("発注全体の未定：未定 → 値は補充（確定）、予定日の変更は補充（延長）、値 → 未定は変更。未定の数に入れる", () => {
  const line = { conditionId: 7, name: "キービジュアル", fields: {} };
  const open = { OVERALL_DUE: { reason: "全体の日程を調整中", due: "2027-01-31" } };
  const v1 = { lines: [line], order: {}, orderOpen: open };
  const fields = [{ conditionId: null, key: "OVERALL_DUE", state: "open" as const, value: null, reason: "全体の日程を調整中", dueOn: "2027-01-31" }];
  assert.deepEqual(orderOpenOf(fields), [{ key: "OVERALL_DUE", label: "全体の校了予定", reason: "全体の日程を調整中", due: "2027-01-31" }]);
  assert.equal(classify(null, v1).kind, "initial_provisional", "発注全体だけ未定でも暫定版");
  assert.equal(classify(null, v1).openCount, 1);

  const confirmed = classify(v1, { lines: [line], order: { OVERALL_DUE: "2027-02-20" } });
  assert.equal(confirmed.kind, "supplement");
  assert.deepEqual(confirmed.supplements.map((m) => [m.conditionId, m.key, m.mark]), [[0, "OVERALL_DUE", "conf"]]);
  const paper = revisionPaper(v1, { lines: [line], order: { OVERALL_DUE: "2027-02-20" } }, confirmed,
    { kind: "supplement", revisionNo: 2, baseNo: "ARC-PO-2027-0001", baseDate: "2027-01-10", basis: new Map([["null:OVERALL_DUE", "2/1 のメール"]]) });
  assert.deepEqual(paper.defined, [{ item: "発注全体", label: "全体の校了予定", value: "2027-02-20", basis: "2/1 のメール" }]);
  assert.deepEqual(paper.affected, []);

  const ext = classify(v1, { lines: [line], order: {}, orderOpen: { OVERALL_DUE: { reason: "全体の日程を調整中", due: "2027-02-28" } } });
  assert.equal(ext.kind, "supplement");
  const extPaper = revisionPaper(v1, { lines: [line], order: {}, orderOpen: { OVERALL_DUE: { reason: "全体の日程を調整中", due: "2027-02-28" } } }, ext,
    { kind: "supplement", revisionNo: 2, baseNo: "x", baseDate: "" });
  assert.deepEqual(extPaper.extended, [{ item: "発注全体", label: "全体の校了予定", from: "2027-01-31", to: "2027-02-28", reason: "全体の日程を調整中" }]);
  assert.deepEqual(extPaper.still_open.map((o) => [o.item, o.label]), [["発注全体", "全体の校了予定"]]);

  const reopened = classify({ lines: [line], order: { SPEC_ANNEX: "別紙1" } },
    { lines: [line], order: {}, orderOpen: { SPEC_ANNEX: { reason: "差し替え中", due: "2027-03-01" } } });
  assert.equal(reopened.kind, "change", "決めた欄を未定に戻すのは変更");
  assert.deepEqual(reopened.changes.map((c) => [c.conditionId, c.key, c.old]), [[0, "SPEC_ANNEX", "別紙1"]]);
  // 古い写し（orderOpen が無い）は未定なしとして読む。
  assert.equal(classify({ lines: [line], order: {} }, { lines: [line], order: {} }).kind, "none");
});

test("発注全体の未定は紙の「発注の内容」と未定の一覧に出す（品目より前）", () => {
  const sheet = buildPoSheet([], { payDay: "末日", overall: [
    { label: "全体の校了予定", value: "", open: { reason: "全体の日程を調整中", due: "2027-01-31" } },
    { label: "別紙仕様書", value: "別紙1（2027-01-05 版）", open: null },
    { label: "空の欄", value: "", open: null }
  ] });
  assert.deepEqual(sheet.overall.map((o) => [o.label, o.value, Boolean(o.open)]),
    [["全体の校了予定", "", true], ["別紙仕様書", "別紙1（2027-01-05 版）", false]]);
  assert.deepEqual(sheet.open_summary, [{ items: "発注全体の全体の校了予定", reason: "全体の日程を調整中", due: "2027-01-31" }]);
  assert.equal(sheet.has_open, true);
  assert.equal(sheet.kind_label, "暫定版");
  assert.equal(sheet.has_amount_open, false, "発注全体だけの未定では、報酬に「＋ 未定分」を出さない");
  assert.equal(sheet.subtotal_label, "小計（税抜）");
});

test("連絡の方法：発注台帳から出す紙だけに、件名に発注番号・CC 先を書く（CC 先が無ければ件名のお願いだけ）", () => {
  assert.match(buildPoSheet([], { payDay: "末日", mailRule: { cc: "po-intake@example.test" } }).mail_rule,
    /件名に発注番号を入れ、po-intake@example\.test を CC に入れてください/);
  assert.doesNotMatch(buildPoSheet([], { payDay: "末日", mailRule: { cc: "" } }).mail_rule, /CC/);
  assert.equal(buildPoSheet([], { payDay: "末日" }).mail_rule, "", "台帳を使わない発注書には書かない");
});

test("補充と変更が混ざったら分けて出す：先の補充の写しは補充にあたるところだけ。次は残りの変更だけになる", () => {
  const prev = { lines: [
    { conditionId: 7, name: "キービジュアル", fields: { spec: { state: "open" as const, text: "", reason: "検討中", due: "2027-01-31" }, price: { state: "set" as const, text: "300000" } } },
    { conditionId: 8, name: "カード絵柄", fields: { qty: { state: "open" as const, text: "", reason: "点数", due: "2027-01-20" } } }
  ], order: { NOTICE_TERMS: "CC は山田さん", REMARKS: "旧" } };
  const cur = { lines: [
    { conditionId: 7, name: "キービジュアル", fields: { spec: { state: "set" as const, text: "A4 縦" }, price: { state: "set" as const, text: "350000" } } },
    { conditionId: 8, name: "カード絵柄", fields: { qty: { state: "set" as const, text: "12 点" } } }
  ], order: { NOTICE_TERMS: "CC は佐藤さん", REMARKS: "新" } };
  const cls = classify(prev, cur);
  assert.equal(cls.kind, "split");
  const mid = supplementsOnly(prev, cur, cls);
  assert.equal(mid.lines[0].fields.spec?.text, "A4 縦", "確定は当てる");
  assert.equal(mid.lines[0].fields.price?.text, "300000", "変更（単価）は当てない");
  assert.equal(mid.lines[1].fields.qty?.text, "12 点");
  assert.equal(mid.order.NOTICE_TERMS, "CC は佐藤さん", "通知特約の変更は補充");
  assert.equal(mid.order.REMARKS, "旧", "備考の変更は変更");
  assert.equal(classify(prev, mid).kind, "supplement");
  const rest = classify(mid, cur);
  assert.equal(rest.kind, "change");
  assert.deepEqual(rest.changes.map((c) => [c.conditionId, c.key]), [[7, "price"], [0, "REMARKS"]]);
  assert.deepEqual(supplementOnlyItems(cls), [8], "変更の混ざる品目（No.1）は補充の明細に出さない");
});

test("差し替えの文：既存の発注書から起こした台帳の第 1 版だけに書く", () => {
  assert.equal(buildPoSheet([], { payDay: "末日", supersedes: { documentNo: "ARC-PO-2026-0091", issuedOn: "2026-09-15" } }).supersedes_text,
    "本発注書は、2026年9月15日付け発注書（発注番号 ARC-PO-2026-0091）の内容を改めて明示し、これに代わるものです。");
  assert.equal(buildPoSheet([], { payDay: "末日" }).supersedes_text, "");
});

test("外部ディレクターへの発注：業務の範囲と固定の文言（代理権がないこと等）を出す。通常の発注には出さない", () => {
  const d = buildPoSheet([], { payDay: "末日", director: { scope: "SS大富豪の制作進行（カード絵柄 12 点）" } }).director!;
  assert.equal(d.scope, "SS大富豪の制作進行（カード絵柄 12 点）");
  assert.equal(d.terms.length, 4);
  assert.match(d.terms.join(""), /発注者の代理人ではありません[\s\S]*確定したものに限ります/);
  assert.equal(buildPoSheet([], { payDay: "末日" }).director, null);
});

// ── 海外向け（英文）の発注書（orders.intl） ──

test("海外向け：欄の値は紙に出すときだけ英語にする（契約形態・権利の帰属・単価・納期）。自由に書いた値はそのまま", async () => {
  const { displayTextEn, dateEn, openTextEn, ORDER_FIELDS, LINE_LABEL_EN } = await import("./ledger.js");
  assert.equal(displayTextEn("form", "請負"), "Contract for Work");
  assert.equal(displayTextEn("form", "準委任"), "Quasi-mandate");
  assert.equal(displayTextEn("rights", "受注者"), "Contractor");
  assert.equal(displayTextEn("price", "1200", "USD"), "USD 1,200");
  assert.equal(displayTextEn("price", "1200.5", "EUR"), "EUR 1,200.50");
  assert.equal(displayTextEn("due", "2027-01-31"), "January 31, 2027");
  assert.equal(displayTextEn("due", "Within 30 days after kickoff"), "Within 30 days after kickoff");
  assert.equal(displayTextEn("spec", "A3, 350dpi"), "A3, 350dpi");
  assert.equal(dateEn("2027-03-01"), "March 1, 2027", "時差で前の日にならない");
  assert.equal(openTextEn("Release date not fixed", "2027-02-10"), "To be determined (Release date not fixed; by February 10, 2027)");
  assert.deepEqual(Object.keys(LINE_LABEL_EN).sort(), LINE_FIELDS.map((f) => f.key).sort(), "明細の欄はどれも英語の名前を持つ");
  assert.deepEqual(ORDER_FIELDS.filter((f) => f.domesticOnly).map((f) => f.key), ["PAYMENT_DAY", "APPLICABLE_LAW", "DIRECTOR_SCOPE"],
    "英文の紙に差し込み先が無い事項は海外向けの台帳で出さない");
});

test("海外向け：補充・変更の書面は英語で組む（項目名・未定・なし・担当者・変更の区分）。国内は今までどおり", () => {
  const prev = snapshotOf(overlayLines([seed()], [f("qty", "open", null, { reason: "Depends on the design", dueOn: "2027-01-20" })]),
    { OVERALL_DUE: "2027-03-31", VENDOR_EMAIL: "a@example.com" });
  const cur = snapshotOf(overlayLines([seed({ payment_terms: "準委任" })], [f("qty", "set", { quantity: 3, unit: "pcs" })]),
    { VENDOR_EMAIL: "b@example.com" }, [{ key: "OVERALL_DUE", reason: "Release date moved", due: "2027-04-10" }]);
  const cls = classify(prev, cur);
  const opts = { kind: "change" as const, revisionNo: 2, baseNo: "ARC-PO-2027-0001", baseDate: "2027-01-05", changeCategory: "redo", changeReason: "x" };
  const en = revisionPaper(prev, cur, cls, { ...opts, lang: "en", currency: "USD" });
  assert.equal(en.change_category, "Rework of submitted deliverables");
  assert.deepEqual(en.defined, [{ item: "No.1 キービジュアル", label: "Quantity", value: "3 pcs", basis: "" }]);
  assert.deepEqual(en.changes, [
    { item: "No.1 キービジュアル", label: "Contract type", old: "Contract for Work", now: "Quasi-mandate" },
    { item: "Order as a whole", label: "Overall final approval (target)", old: "2027-03-31",
      now: "To be determined (Release date moved; by April 10, 2027)" }
  ]);
  assert.deepEqual(en.contacts, [{ label: "Contractor's contact", before: "a@example.com", after: "b@example.com", changed: true }]);
  assert.deepEqual(en.still_open, [{ item: "Order as a whole", label: "Overall final approval (target)", reason: "Release date moved", due: "2027-04-10" }]);
  const ja = revisionPaper(prev, cur, cls, opts);
  assert.equal(ja.changes[0].label, "契約形態");
  assert.equal(ja.changes[1].item, "発注全体");
  assert.match(ja.changes[1].now, /^未定（/);
});
