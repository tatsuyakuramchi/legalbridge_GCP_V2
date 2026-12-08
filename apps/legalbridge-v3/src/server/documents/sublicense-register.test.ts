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
 * 再許諾先一覧V1（sublicense_register_v1）。単独ボードゲーム契約V1 の再許諾先を別の 1 通にしたもの。
 * 本文は infra/v3/templates/sublicense_register_v1.html、本番へは infra/v3/258 が運ぶ。
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const infra = (p: string) => readFileSync(path.resolve(here, "../../../../../infra/v3/", p), "utf8");
const BODY = infra("templates/sublicense_register_v1.html");

const rows = [
  { partner: "サブA社", deal_model: "権利許諾（サブライセンス）", region: "北米", language: "英語", rate: "8",
    start_date: "2027-04-01", end_date: "", note: "英語版" },
  { partner: "サブB社", deal_model: "自社製造・他社販売", region: "欧州", language: "ドイツ語", rate: "",
    start_date: "2027-06-01", end_date: "2029-05-31", note: "" },
  { partner: "", deal_model: "", region: "", language: "", rate: "", start_date: "", end_date: "", note: "" }
];
const manual = {
  書類番号: "ARC-SLR-2027-0001", 作成日: "2027-03-15", 原契約番号: "ARC-ILT-2027-0012", 対象製品: "ほしぞらカード",
  署名欄: "表示する",
  Licensor_氏名会社名: "株式会社オリジナル", 許諾者種別: "法人", Licensor_住所: "東京都千代田区1-1",
  Licensor_代表者名: "代表取締役 山田 太郎",
  Licensee_氏名会社名: "アークライト株式会社", Licensee_住所: "東京都千代田区2-2", Licensee_代表者名: "代表取締役 鈴木 一郎",
  [SUBLICENSE_REGISTER_ROWS]: rows
};
const render = (m: Record<string, unknown> = manual) => {
  const values: Record<string, unknown> = { ...m, ...sublicenseRegisterPatch({}, m) };
  return { values, out: renderDocumentHtml(BODY, values).replace(/<!--[\s\S]*?-->/g, "") };
};

test("再許諾先一覧：258 の SQL は本文をそのまま運び、SLR で採番する", () => {
  const sql = infra("258_sublicense_register_v1.sql");
  assert.ok(sql.includes(`$tpl$${BODY.trimEnd()}\n$tpl$`));
  assert.match(sql, /VALUES \('sublicense_register_v1', '再許諾先一覧V1', base_category, 'SLR', true\)/);
  assert.ok(infra("deploy-migrations.txt").includes("258_sublicense_register_v1.sql"));
});

test("再許諾先一覧：差し込みが残らず、原契約の番号・再許諾先の行が出る", () => {
  const { values, out } = render();
  const rowNames = new Set(["partner", "dealModel", "region", "language", "rate", "startDate", "endDate", "note"]);
  assert.deepEqual(blankPlaceholders(BODY, values, SUBLICENSE_REGISTER_V1_VARIABLES.map((v) => v.name))
    .filter((n) => !rowNames.has(n)), []);
  assert.ok(!out.includes("{{"));
  assert.match(out, /ボードゲーム利用許諾契約書（番号 ARC-ILT-2027-0012。以下「原契約」という。）/);
  assert.ok(out.includes("「ほしぞらカード」"));
  // 名前の無い行は落ちる。料率の空の行は「原契約による」。
  assert.equal((out.match(/<td class="no">/g) ?? []).length, 2);
  assert.match(out, /<b>サブA社<\/b>.*?<td class="rate">8%<\/td>/s);
  assert.match(out, /<b>サブB社<\/b>.*?<td class="rate">原契約による<\/td>/s);
  assert.ok(out.includes("2029年5月31日"));
});

test("再許諾先一覧：署名欄を出すと原契約の一部（優先）、出さないと通知", () => {
  const signed = render().out;
  assert.ok(signed.includes('class="sign"'));
  assert.ok(signed.includes("本書は原契約の一部となり、本書と原契約が異なるときは本書が優先する。"));
  assert.ok(signed.includes("代表取締役 山田 太郎"));

  const notice = render({ ...manual, 署名欄: "表示しない" }).out;
  assert.ok(!notice.includes('class="sign"'));
  assert.ok(notice.includes("再許諾したことを許諾者に通知する"));
  assert.ok(notice.includes("本書は原契約の条件を変更しない。"));
});

test("再許諾先一覧：行が無いとき・料率があるのに署名欄を出さないときは知らせる", () => {
  assert.deepEqual(sublicenseRegisterWarnings(manual), []);
  assert.match(sublicenseRegisterWarnings({ ...manual, [SUBLICENSE_REGISTER_ROWS]: [] })[0], /1 行もありません/);
  assert.match(sublicenseRegisterWarnings({ ...manual, 署名欄: "表示しない" })[0], /署名欄を出していません/);
  const { out } = render({ ...manual, [SUBLICENSE_REGISTER_ROWS]: [] });
  assert.ok(out.includes("再許諾先はない。"));
  // 画面の注意にもつながる
  assert.equal(templateWarnings(SUBLICENSE_REGISTER_V1_KEY, {}, { ...manual, 署名欄: "表示しない" }).length, 1);
});

test("再許諾先一覧：明細の欄は再許諾先の表 1 つ", () => {
  assert.deepEqual(lineFieldsFor(SUBLICENSE_REGISTER_V1_KEY), [SUBLICENSE_REGISTER_ROWS]);
});
