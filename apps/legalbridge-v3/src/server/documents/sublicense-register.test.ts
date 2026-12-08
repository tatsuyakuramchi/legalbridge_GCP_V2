import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderDocumentHtml } from "./render.js";
import { blankPlaceholders } from "./preflight.js";
import { SUBLICENSE_REGISTER_ROWS, SUBLICENSE_REGISTER_V1_KEY, SUBLICENSE_REGISTER_V1_VARIABLES,
         sublicenseRegisterPatch, sublicenseRegisterWarnings } from "./sublicense-register.js";
import { lineFieldsFor, templateWarnings } from "./template-context.js";

/**
 * 再許諾先報告書V1（sublicense_register_v1）。単独ボードゲーム契約V1 の再許諾先を、被許諾者から許諾者へ報告する別の 1 通（署名なし）。
 * 本文は infra/v3/templates/sublicense_register_v1.html、本番へは infra/v3/258 が運ぶ。
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const infra = (p: string) => readFileSync(path.resolve(here, "../../../../../infra/v3/", p), "utf8");
const BODY = infra("templates/sublicense_register_v1.html");

const rows = [
  { partner: "サブA社", deal_model: "権利許諾（サブライセンス）", region: "北米", language: "英語",
    start_date: "2027-04-01", end_date: "", note: "英語版" },
  { partner: "サブB社", deal_model: "自社製造・他社販売", region: "欧州", language: "ドイツ語",
    start_date: "2027-06-01", end_date: "2029-05-31", note: "" },
  { partner: "", deal_model: "", region: "", language: "", start_date: "", end_date: "", note: "" }
];
const manual = {
  書類番号: "ARC-SLR-2027-0001", 作成日: "2027-03-15", 原契約番号: "ARC-ILT-2027-0012", 対象製品: "ほしぞらカード",
  Licensor_氏名会社名: "株式会社オリジナル", 許諾者種別: "法人",
  Licensee_氏名会社名: "アークライト株式会社", Licensee_住所: "東京都千代田区2-2", Licensee_代表者名: "代表取締役 鈴木 一郎",
  Licensee_担当者: "ライセンス部 佐藤",
  [SUBLICENSE_REGISTER_ROWS]: rows
};
const render = (m: Record<string, unknown> = manual) => {
  const values: Record<string, unknown> = { ...m, ...sublicenseRegisterPatch({}, m) };
  return { values, out: renderDocumentHtml(BODY, values).replace(/<!--[\s\S]*?-->/g, "") };
};

test("再許諾先報告書：258 の SQL は本文をそのまま運び、SLR で採番する", () => {
  const sql = infra("258_sublicense_register_v1.sql");
  assert.ok(sql.includes(`$tpl$${BODY.trimEnd()}\n$tpl$`));
  assert.match(sql, /VALUES \('sublicense_register_v1', '再許諾先報告書V1', base_category, 'SLR', true\)/);
  assert.ok(infra("deploy-migrations.txt").includes("258_sublicense_register_v1.sql"));
});

test("再許諾先報告書：差し込みが残らず、宛先・原契約の番号・再許諾先の行が出る", () => {
  const { values, out } = render();
  const rowNames = new Set(["partner", "dealModel", "region", "language", "startDate", "endDate", "note"]);
  assert.deepEqual(blankPlaceholders(BODY, values, SUBLICENSE_REGISTER_V1_VARIABLES.map((v) => v.name))
    .filter((n) => !rowNames.has(n)), []);
  assert.ok(!out.includes("{{"));
  assert.ok(out.includes("株式会社オリジナル 御中"));
  assert.ok(out.includes("担当：ライセンス部 佐藤"));
  assert.match(out, /ボードゲーム利用許諾契約書（番号 ARC-ILT-2027-0012。以下「原契約」という。）に基づく再許諾先を、下記のとおり報告いたします。/);
  assert.ok(out.includes("「ほしぞらカード」"));
  // 名前の無い行は落ちる。
  assert.equal((out.match(/<td class="no">/g) ?? []).length, 2);
  assert.ok(out.includes("<b>サブA社</b>") && out.includes("<b>サブB社</b>"));
  assert.ok(out.includes("2029年5月31日"));
  // 個人の許諾者は「様」
  assert.ok(render({ ...manual, 許諾者種別: "個人", Licensor_氏名会社名: "山田 太郎" }).out.includes("山田 太郎 様"));
});

test("再許諾先報告書：署名欄は無く、料率を書かず、原契約の条件を変えない", () => {
  const { out } = render();
  assert.ok(!out.includes('class="sign"'));
  assert.ok(!out.includes("署名"));
  assert.ok(!out.includes("料率"));
  assert.ok(out.includes("本報告は原契約の条件を変更するものではありません。"));
  assert.ok(out.includes("以上"));
});

test("再許諾先報告書：行が無いときは知らせる", () => {
  assert.deepEqual(sublicenseRegisterWarnings(manual), []);
  assert.match(sublicenseRegisterWarnings({ ...manual, [SUBLICENSE_REGISTER_ROWS]: [] })[0], /1 行もありません/);
  assert.ok(render({ ...manual, [SUBLICENSE_REGISTER_ROWS]: [] }).out.includes("再許諾先はありません。"));
  // 画面の注意にもつながる
  assert.equal(templateWarnings(SUBLICENSE_REGISTER_V1_KEY, {}, { ...manual, [SUBLICENSE_REGISTER_ROWS]: [] }).length, 1);
});

test("再許諾先報告書：明細の欄は再許諾先の表 1 つ", () => {
  assert.deepEqual(lineFieldsFor(SUBLICENSE_REGISTER_V1_KEY), [SUBLICENSE_REGISTER_ROWS]);
});
