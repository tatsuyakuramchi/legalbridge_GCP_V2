import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderDocumentHtml } from "./render.js";
import { blankPlaceholders } from "./preflight.js";
import {
  SUBLICENSE_CONSENT_KEY, SUBLICENSE_NOTICE_KEY, SUBLICENSE_NOTICE_VARIABLES, draftSublicenseNotice, isSublicenseNoticeTemplate,
  prefersSignature, slnModelOf, sublicenseNoticeVariables, sublicenseNoticePatch, sublicenseNoticeWarnings
} from "./sublicense-notice.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const infra = (p: string) => readFileSync(path.resolve(here, "../../../../../infra/v3/", p), "utf8");
const BODY = infra("templates/sublicense_notice.html");

const context = {
  document: { number: "ARC-SLN-2026-0001", issuedOn: "2026-12-09" },
  company: { name: "株式会社サンプル", address: "東京都千代田区", rep: "代表取締役 乙山 乙子" },
  condition: { usageType: "oem", work: { title: "猫と塔" },
    counterparty: { name: "甲野 甲太", kind: "individual", address: "神奈川県横浜市" } }
};
const manual = {
  対象契約: "2026年4月1日付著作物利用許諾基本契約書", 対象契約番号: "ARC-ILT-2026-0105",
  相手先名称: "株式会社テスト販売", 相手先住所: "Paris, France", 販売名義: "テスト販売ブランド",
  許諾地域: "日本", 許諾言語: "日本語", 料率: "4", 開始日: "2027年2月1日"
};

test("259 の SQL は 2 つのひな形に同じ本文を運び、デプロイで流す", () => {
  const sql = infra("259_sublicense_notice.sql");
  assert.equal(sql.split(`$tpl$${BODY.trimEnd()}\n$tpl$`).length - 1, 2, "本文が 2 回（通知書・承諾書）");
  assert.match(sql, /VALUES \('sublicense_notice', '[^']+', base_category, 'SLN', true\)/);
  assert.match(sql, /VALUES \('sublicense_consent', '[^']+', base_category, 'SLC', true\)/);
  assert.ok(BODY.includes("<!-- sublicense_notice r1 -->"));
  assert.ok(infra("deploy-migrations.txt").includes("259_sublicense_notice.sql"));
});

test("キーと送り方の既定：承諾書だけ署名（CloudSign）を既定にする", () => {
  assert.ok(isSublicenseNoticeTemplate(SUBLICENSE_NOTICE_KEY));
  assert.ok(isSublicenseNoticeTemplate(SUBLICENSE_CONSENT_KEY));
  assert.ok(!isSublicenseNoticeTemplate("individual_license_terms_v5"));
  assert.equal(prefersSignature(SUBLICENSE_CONSENT_KEY), true);
  assert.equal(prefersSignature(SUBLICENSE_NOTICE_KEY), false);
  assert.equal(slnModelOf("oem"), "自社製造・他社販売（OEM）");
  assert.equal(slnModelOf("sublicense"), "再許諾");
  // 回答期限は承諾書のフォームだけ。
  assert.ok(sublicenseNoticeVariables(SUBLICENSE_CONSENT_KEY).some((v) => v.name === "回答期限"));
  assert.ok(!sublicenseNoticeVariables(SUBLICENSE_NOTICE_KEY).some((v) => v.name === "回答期限"));
});

test("通知書（OEM）：表題・相手先・販売名義・料率、異議の期限の文があり、承諾欄はない", () => {
  const v = sublicenseNoticePatch(SUBLICENSE_NOTICE_KEY, context, manual);
  assert.equal(v.docTitle, "他社販売（OEM）に関する通知書");
  assert.equal(v.partnerLabel, "販売者");
  assert.equal(v.licensorHonorific, "様");
  assert.equal(v.rateText, "4%");
  assert.equal(v.brand, "テスト販売ブランド");
  const html = renderDocumentHtml(BODY, { ...context, ...v });
  assert.ok(html.includes("他社販売（OEM）に関する通知書"));
  assert.ok(html.includes("株式会社テスト販売"));
  assert.ok(html.includes("10 営業日"));
  assert.ok(!html.includes("署名又は記名押印"));
  // 本文の差し込みは（項目は空でも）すべて計算した値から出る。
  const values = { ...context, ...v };
  assert.deepEqual(blankPlaceholders(BODY, values, SUBLICENSE_NOTICE_VARIABLES.map((x) => x.name)), []);
  assert.deepEqual(sublicenseNoticeWarnings(SUBLICENSE_NOTICE_KEY, context, manual), []);
});

test("承諾書（再許諾）：販売名義は出さず、末尾に承諾欄。法人の宛先は御中", () => {
  const corp = { ...context, condition: { ...context.condition, usageType: "sublicense",
    counterparty: { name: "甲社", kind: "corporate", address: "大阪府" } } };
  const v = sublicenseNoticePatch(SUBLICENSE_CONSENT_KEY, corp, { ...manual, 取引モデル: "再許諾", 回答期限: "2026年12月25日" });
  assert.equal(v.docTitle, "再許諾承諾書");
  assert.equal(v.partnerLabel, "再許諾先");
  assert.equal(v.licensorHonorific, "御中");
  assert.equal(v.brand, "");
  const html = renderDocumentHtml(BODY, { ...corp, ...v });
  assert.ok(html.includes("署名又は記名押印"));
  assert.ok(html.includes("2026年12月25日"));
  assert.ok(!html.includes("テスト販売ブランド"));
});

test("警告：相手先・対象契約・地域言語が空", () => {
  const messages = sublicenseNoticeWarnings(SUBLICENSE_NOTICE_KEY, context, {}).map((w) => w.message);
  assert.equal(messages.length, 3);
  assert.ok(messages[0].includes("販売者の名称が空"));
});

test("下書き：IN の事前承諾と OUT の相手先から欄を埋める。IN 以外は断る", async () => {
  const rows: Record<string, any[]> = {
    in: [{ id: 6, direction: "in", kind: "license", usage_type: "oem", sublicense_consent: "covered", work_title: "猫と塔", party_name: "甲野" }],
    out: [{ id: 9, usage_type: "oem", partner_name: "株式会社テスト販売", partner_address: "Paris", regions: "日本", languages: "日本語", term_start: "2027-02-01" }],
    rate: [{ rate_ppm: 40000 }],
    ref: []
  };
  const q = { query: async (sql: string, params: unknown[]) => {
    if (sql.includes("w.title AS work_title")) return { rows: params[0] === 6 ? rows.in : [{ ...rows.in[0], direction: "out" }] };
    if (sql.includes("partner_name")) return { rows: rows.out };
    if (sql.startsWith("SELECT rate_ppm")) return { rows: rows.rate };
    if (sql.includes("a.agreement_no AS a_no")) return { rows: [{ id: params[0], direction: "in", counterparty_id: 1 }] };
    return { rows: [] };
  } } as any;
  let got: any;
  const maker = { createDraft: async (input: any) => { got = input; return { id: 11 }; } };
  const made = await draftSublicenseNotice(q, maker, { inConditionId: 6, outConditionId: 9 }, "dev");
  assert.deepEqual(made, { id: 11, templateKey: SUBLICENSE_NOTICE_KEY });
  assert.deepEqual(got.conditionIds, [6]);
  assert.equal(got.manualInputs.取引モデル, "自社製造・他社販売（OEM）");
  assert.equal(got.manualInputs.相手先名称, "株式会社テスト販売");
  assert.equal(got.manualInputs.料率, "4");
  assert.equal(got.manualInputs.開始日, "2027-02-01");
  // 種類を指定すれば承諾書にできる。
  assert.equal((await draftSublicenseNotice(q, maker, { inConditionId: 6, outConditionId: null, kind: "consent" }, "dev")).templateKey, SUBLICENSE_CONSENT_KEY);
  await assert.rejects(draftSublicenseNotice(q, maker, { inConditionId: 7, outConditionId: null }, "dev"), /作者の利用許諾/);
});
