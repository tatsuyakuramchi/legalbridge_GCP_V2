import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { renderDocumentHtml } from "./render.js";

/**
 * ライセンス契約の作成ツール（GAS）から持ってきた 3 通（286。変更合意書・契約不更新通知書・解除合意書）。
 * 本文は infra/v3/templates/、GAS の側は gas/license/templates/。文言は同じで、差し込みの書き方だけ違う。
 */
const read = (p: string) => fs.readFileSync(new URL(`../../../../../${p}`, import.meta.url), "utf8");
const body = (key: string) => read(`infra/v3/templates/${key}.html`);
const text = (html: string) => html.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const base = { DOC_NO: "ARC-LAM-2026-0001", ISSUE_DATE: "2026-12-21", LICENSOR_NAME: "合同会社アトリエ蒼", COMPANY_NAME: "株式会社アークライト",
               TARGET_AGREEMENT_NO: "ARC-ILT-2026-0012", TARGET_AGREEMENT_TITLE: "個別利用許諾条件書", CURRENT_END_DATE: "2029-03-31" };

test("変更合意書：入れた章だけ出る（延長／更新・条件の変更・再許諾先の追加）", () => {
  const src = body("license_amendment");
  const none = text(renderDocumentHtml(src, base));
  assert.ok(!/期間の延長|期間の更新|条件の変更|販売者の追加/.test(none.replace("変更合意書", "")), "何も入れなければ 原契約 と その他 だけ");
  const ext = text(renderDocumentHtml(src, { ...base, NEW_END_DATE: "2031-03-31", IS_RENEWAL: false }));
  assert.match(ext, /期間の延長 TERM EXTENSION 延長後の期間満了日 2031年3月31日/);
  assert.ok(!ext.includes("RENEWAL"));
  const renew = text(renderDocumentHtml(src, { ...base, NEW_END_DATE: "2031-03-31", IS_RENEWAL: true }));
  assert.match(renew, /期間の更新 RENEWAL 更新後の期間満了日 2031年3月31日/);
  assert.ok(!renew.includes("TERM EXTENSION"));
  const all = text(renderDocumentHtml(src, { ...base, CHANGE_DETAILS: "CL-1：料率 6% → 7%", PARTNER_NAME: "みなと商会", PARTNER_KIND: "販売者（他社販売（OEM））", PARTNER_BRAND: "MINATO" }));
  assert.match(all, /変更の内容 CL-1：料率 6% → 7%/);
  assert.match(all, /次の販売者（他社販売（OEM））を追加すること/);
  assert.match(all, /販売名義・ブランド MINATO/);
  assert.match(all, /NO\. ARC-LAM-2026-0001 REF ARC-ILT-2026-0012/);
});

test("契約不更新通知書・解除合意書：日付と原契約が出る", () => {
  const n = text(renderDocumentHtml(body("license_nonrenewal_notice"), { ...base, LICENSOR_HONORIFIC: "御中", NOTICE_DATE: "2028-12-01" }));
  assert.match(n, /合同会社アトリエ蒼 御中/);
  assert.match(n, /期間満了日（終了日） 2029年3月31日 通知日 2028年12月1日/);
  const t = text(renderDocumentHtml(body("license_termination"), { ...base, TERMINATION_DATE: "2028-03-31", SELL_OFF_PERIOD: "なし", SETTLEMENT_TERMS: "原契約の定めによる。" }));
  assert.match(t, /原契約を、2028年3月31日（以下「解除日」という。）をもって/);
  assert.match(t, /在庫販売期間 なし/);
});

test("GAS のひな形と文言がそろっている（差し込みと、条件の変更の表を除く）", () => {
  // 差し込み・章番号・空白を落として、地の文だけを比べる。条件の変更の章は、GAS が表、システムが文字なので除く。
  const plain = (html: string) => text(html.replace(/<title>[\s\S]*?<\/title>/, "")
    .replace(/\{\{#if (条件の変更あり|CHANGE_DETAILS)\}\}[\s\S]*?\{\{\/if\}\}/, "")
    .replace(/\{\{[^}]*\}\}/g, "").replace(/<span class="no">\d*<\/span>/g, "")).replace(/\s+/g, "");
  for (const [gas, key] of [["AMEND", "license_amendment"], ["DECLINE", "license_nonrenewal_notice"], ["TERMINATE", "license_termination"]]) {
    assert.equal(plain(body(key)), plain(read(`gas/license/templates/${gas}.html`)), `${key} と ${gas}.html の文言が違います`);
  }
});
