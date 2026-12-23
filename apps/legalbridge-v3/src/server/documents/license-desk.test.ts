import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { renderDocumentHtml } from "./render.js";
import { LicenseDeskService, planLicenseDoc, type DeskDetail } from "./license-desk.js";

const detail = (over: Partial<DeskDetail["agreement"]> = {}): DeskDetail => ({
  agreement: { id: 30, agreementNo: "ARC-ILT-2026-0012", title: "個別利用許諾条件書（森の宝石）", kind: "supplement", status: "executed", autoRenewal: false, currentEnd: "2027-03-31", ...over },
  party: { id: 4, name: "合同会社アトリエ蒼", address: "東京都千代田区1-1", individual: false },
  conditions: [
    { id: 11, conditionNo: "CL-2026-00011", name: "森の宝石｜自社製造・自社販売", workTitle: "森の宝石", usageType: "in_house", ratePct: 6, mgAmount: null, agAmount: 300000, consentRequired: true, sublicensable: true },
    { id: 12, conditionNo: "CL-2026-00012", name: "森の宝石｜再許諾", workTitle: "森の宝石", usageType: "sublicense", ratePct: 30, mgAmount: null, agAmount: null, consentRequired: true, sublicensable: true },
    { id: 13, conditionNo: "CL-2026-00013", name: "森の宝石｜自社製造・他社販売", workTitle: "森の宝石", usageType: "oem", ratePct: 4, mgAmount: null, agAmount: null, consentRequired: false, sublicensable: null }
  ]
});
const body = (key: string) => fs.readFileSync(new URL(`../../../../../infra/v3/templates/${key}.html`, import.meta.url), "utf8");
const text = (html: string) => html.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("変更合意書：期間の延長・条件の変更・相手先の追加を 1 通に。欄は契約と条件から入る", () => {
  const p = planLicenseDoc({ agreementId: 30, actions: ["extend", "amend", "partner"], newEnd: "2029-03-31",
    changes: [{ conditionId: 11, ratePct: 7, agAmount: 300000, effectiveFrom: "2027-04-01" }, { conditionId: 12, ratePct: 30 }],
    partner: { baseConditionId: 13, name: "みなと商会", brand: "MINATO", regions: "日本" } }, detail());
  assert.equal(p.templateKey, "license_amendment");
  assert.deepEqual([p.manualInputs.TARGET_AGREEMENT_NO, p.manualInputs.CURRENT_END_DATE, p.manualInputs.LICENSOR_NAME, p.manualInputs.NEW_END_DATE, p.manualInputs.IS_RENEWAL],
    ["ARC-ILT-2026-0012", "2027-03-31", "合同会社アトリエ蒼", "2029-03-31", false]);
  // 変わらない値（前払保証 30 万のまま・再許諾 30% のまま）は書かない。
  assert.equal(p.manualInputs.CHANGE_DETAILS, "CL-2026-00011（森の宝石｜自社製造・自社販売）：料率 6% → 7%（2027-04-01 から適用）");
  assert.deepEqual([p.manualInputs.PARTNER_KIND, p.manualInputs.PARTNER_MODEL, p.manualInputs.PARTNER_BRAND, p.manualInputs.PARTNER_RATE, p.manualInputs.PARTNER_START, p.manualInputs.PARTNER_LIST],
    ["販売者（他社販売（OEM））", "他社販売（OEM）", "MINATO", "4%（対象の条件のとおり）", "別途定める日", "販売者の一覧（別紙に定めがあるときは当該別紙）"]);
  assert.deepEqual([...p.conditionIds].sort(), [11, 12, 13]);
  const html = text(renderDocumentHtml(body("license_amendment"), { DOC_NO: "ARC-LAM-2026-0001", ISSUE_DATE: "2026-12-23", COMPANY_NAME: "株式会社アークライト", ...p.manualInputs }));
  assert.match(html, /次の販売者（他社販売（OEM））は、原契約の販売者の一覧（別紙に定めがあるときは当該別紙）に記載されたものとする/);
  assert.match(html, /延長後の期間満了日 2029年3月31日/);
});

test("変更合意書：足りないものは理由を返す。自動更新の契約は「期間の更新」", () => {
  assert.throws(() => planLicenseDoc({ agreementId: 30, actions: [] }, detail()), /やりたいことを選んでください/);
  assert.throws(() => planLicenseDoc({ agreementId: 30, actions: ["extend"], newEnd: "2027-03-31" }, detail()), /いまの満了日（2027-03-31）より後ではありません/);
  assert.throws(() => planLicenseDoc({ agreementId: 30, actions: ["amend"], changes: [{ conditionId: 11, ratePct: 6 }] }, detail()), /変える条件を 1 つ以上/);
  assert.throws(() => planLicenseDoc({ agreementId: 30, actions: ["partner"], partner: { baseConditionId: 11, name: "X" } }, detail()), /再許諾／OEM の条件ではありません/);
  assert.throws(() => planLicenseDoc({ agreementId: 30, actions: ["partner"], partner: { baseConditionId: 12, name: " " } }, detail()), /追加する相手先を入れてください/);
  assert.throws(() => planLicenseDoc({ agreementId: 30, actions: ["extend"], newEnd: "2030-01-01" }, detail({ status: "terminated" })), /解除済み/);
  assert.equal(planLicenseDoc({ agreementId: 30, actions: ["extend"], newEnd: "2030-01-01" }, detail({ autoRenewal: true })).manualInputs.IS_RENEWAL, true);
});

test("相手先を足すだけ：承諾が要る条件は変更合意書、通知でよい条件は通知書。選べば入れ替えられる", () => {
  const sub = { baseConditionId: 12, name: "Taipei Games", regions: "台湾", languages: "繁体字中国語", ratePct: 25, startOn: "2027-02-01" };
  assert.equal(planLicenseDoc({ agreementId: 30, actions: ["partner"], partner: sub }, detail()).templateKey, "license_amendment");
  const n = planLicenseDoc({ agreementId: 30, actions: ["partner"], partnerDoc: "notice", partner: sub }, detail());
  assert.deepEqual([n.templateKey, n.label, n.conditionIds], ["sublicense_notice", "再許諾通知書", [12]]);
  assert.deepEqual([n.manualInputs["対象契約番号"], n.manualInputs["対象製品"], n.manualInputs["取引モデル"], n.manualInputs["相手先名称"], n.manualInputs["料率"], n.manualInputs["開始日"], n.manualInputs["販売名義"]],
    ["ARC-ILT-2026-0012", "森の宝石", "再許諾", "Taipei Games", "25", "2027-02-01", ""]);
  const oem = planLicenseDoc({ agreementId: 30, actions: ["partner"], partner: { baseConditionId: 13, name: "みなと商会" } }, detail());
  assert.deepEqual([oem.templateKey, oem.label, oem.manualInputs["取引モデル"], oem.manualInputs["販売名義"], oem.manualInputs["料率"]],
    ["sublicense_notice", "他社販売（OEM）通知書", "自社製造・他社販売（OEM）", "みなと商会", "4"]);
  assert.equal(planLicenseDoc({ agreementId: 30, actions: ["partner"], partnerDoc: "amend", partner: { baseConditionId: 13, name: "みなと商会" } }, detail()).templateKey, "license_amendment");
  // ほかの項目と一緒なら、通知書を選んでいても変更合意書 1 通。
  assert.equal(planLicenseDoc({ agreementId: 30, actions: ["extend", "partner"], newEnd: "2029-03-31", partnerDoc: "notice", partner: { baseConditionId: 13, name: "みなと商会" } }, detail()).templateKey, "license_amendment");
});

test("終える：不更新通知は自動更新の契約だけ。解除合意は解除日が要る", () => {
  assert.throws(() => planLicenseDoc({ agreementId: 30, actions: [], end: "decline" }, detail()), /自動更新ではない/);
  const dn = planLicenseDoc({ agreementId: 30, actions: [], end: "decline", noticeDate: "2026-12-23" }, detail({ autoRenewal: true }));
  assert.deepEqual([dn.templateKey, dn.manualInputs.NOTICE_DATE, dn.manualInputs.LICENSOR_HONORIFIC], ["license_nonrenewal_notice", "2026-12-23", "御中"]);
  assert.throws(() => planLicenseDoc({ agreementId: 30, actions: [], end: "terminate" }, detail()), /解除日を入れてください/);
  const t = planLicenseDoc({ agreementId: 30, actions: [], end: "terminate", terminationDate: "2027-01-31", sellOffMonths: 6 }, detail());
  assert.deepEqual([t.templateKey, t.manualInputs.TERMINATION_DATE, t.manualInputs.SELL_OFF_PERIOD, t.manualInputs.SETTLEMENT_TERMS],
    ["license_termination", "2027-01-31", "6か月", "原契約の定めによる。"]);
});

test("台帳から読む：いまの満了日は合意による更新を反映し、下書きは契約に繋いで作る", async () => {
  const made: any[] = [];
  const db = { query: async (t: string) => {
    if (t.includes("FROM agreements a JOIN parties")) return { rows: [{ id: 30, agreement_no: "ARC-ILT-2026-0012", title: "条件書", kind: "supplement", status: "executed",
      effective_on: "2024-04-01", expires_on: "2027-03-31", auto_renewal: false, renewal_months: null, party_id: 4, party_name: "アトリエ蒼", party_address: null, party_kind: "individual" }] };
    if (t.includes("FROM term_events")) return { rows: [{ kind: "renewed", on_date: "2027-04-01", new_end: "2029-03-31" }] };
    if (t.includes("FROM conditions c")) return { rows: [{ id: 11, condition_no: "CL-1", name: "森｜自社", work_title: "森", usage_type: "in_house", rate_ppm: 60000, mg_amount: null, ag_amount: null, sublicense_consent: null, sublicensable: null }] };
    return { rows: [] };
  } };
  const svc = new LicenseDeskService(db as any, { createDraft: async (x) => { made.push(x); return { id: 501 }; } }, () => "2027-06-01");
  const d = await svc.detail(30);
  assert.deepEqual([d.agreement.currentEnd, d.party.individual, d.conditions[0].ratePct, d.conditions[0].consentRequired], ["2029-03-31", true, 6, true]);
  const r = await svc.create({ agreementId: 30, actions: ["extend"], newEnd: "2031-03-31" }, "tester");
  assert.deepEqual(r, { id: 501, templateKey: "license_amendment", label: "変更合意書" });
  assert.deepEqual([made[0].templateKey, made[0].agreementId, made[0].conditionIds, made[0].manualInputs.CURRENT_END_DATE], ["license_amendment", 30, [11], "2029-03-31"]);
});

test("当社が出す側（OUT）の契約からは作らない（当事者が逆になる）", async () => {
  const db = { query: async (t: string) => t.includes("FROM agreements a JOIN parties")
    ? { rows: [{ id: 40, agreement_no: "ARC-ILT-2026-0045", title: "タイ語版", kind: "standalone", status: "executed", direction: "out", party_id: 9, party_name: "Meanbook" }] } : { rows: [] } };
  const svc = new LicenseDeskService(db as any, { createDraft: async () => ({ id: 1 }) });
  await assert.rejects(() => svc.detail(40), /当社が出す側（OUT）/);
});
