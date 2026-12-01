import test from "node:test";
import assert from "node:assert/strict";
import { contractTypeMismatch, settlesEvents, settlementDocFor, settlementGroups } from "./settlement-docs.js";

test("実績を結ぶのは検収書・納品書・計算書だけ。発注書や条件書は結ばない", () => {
  assert.equal(settlesEvents("inspection_certificate"), true);
  assert.equal(settlesEvents("delivery_note"), true);
  assert.equal(settlesEvents("royalty_statement"), true);
  assert.equal(settlesEvents("purchase_order"), false);
  assert.equal(settlesEvents("intl_purchase_order"), false);
  assert.equal(settlesEvents("individual_license_terms_v3"), false);
  assert.equal(settlesEvents(null), false);
});

test("条件の種類で、実績から作る文書が決まる", () => {
  assert.deepEqual(settlementDocFor("service"), { label: "検収書", templateKey: "inspection_certificate" });
  assert.deepEqual(settlementDocFor("expense"), { label: "検収書", templateKey: "inspection_certificate" });
  assert.deepEqual(settlementDocFor("license"), { label: "計算書", templateKey: "royalty_statement" });
});

test("ひな形は契約の種類だけで決める：準委任は役務提供完了通知書、請負は検収書（時間精算かどうかでは変えない）", () => {
  assert.equal(settlementDocFor({ kind: "service", contractForm: "準委任" }).templateKey, "service_completion_notice");
  assert.equal(settlementDocFor({ kind: "service", contractForm: "請負／準委任" }).templateKey, "service_completion_notice");
  assert.equal(settlementDocFor({ kind: "service", contractForm: "請負" }).templateKey, "inspection_certificate");
  assert.equal(settlementDocFor({ kind: "service", timeSettlement: true }).templateKey, "inspection_certificate", "契約形式が無ければ検収書");
  assert.equal(settlementDocFor({ kind: "service", timeSettlement: true, contractForm: "請負" }).templateKey, "inspection_certificate",
    "請負で時間精算でも検収書（2026-12-01 の決定）");
  assert.equal(settlementDocFor({ kind: "service", timeSettlement: true, contractForm: "準委任" }).templateKey, "service_completion_notice");
  assert.equal(settlementDocFor({ kind: "license", contractForm: "準委任" }).templateKey, "royalty_statement");
});

test("ひな形と契約の種類：検収書は請負、役務提供完了通知書は準委任の委託料だけ。実費・手数料は見ない", () => {
  const ukeoi = { id: 1, name: "キービジュアル", kind: "service", contractForm: "請負" };
  const quasi = { id: 2, name: "開発支援", kind: "service", contractForm: "準委任" };
  const expense = { id: 3, name: "交通費", kind: "expense", contractForm: null };
  assert.equal(contractTypeMismatch("inspection_certificate", [ukeoi, expense]), null);
  assert.equal(contractTypeMismatch("service_completion_notice", [quasi, expense]), null);
  assert.match(contractTypeMismatch("inspection_certificate", [ukeoi, quasi]) ?? "", /検収書は請負の条件だけ.*開発支援 は準委任/);
  assert.match(contractTypeMismatch("service_completion_notice", [ukeoi]) ?? "", /キービジュアル は準委任ではない/);
  assert.equal(contractTypeMismatch("intl_inspection_certificate", [quasi]), null, "海外向けは対象外");
  assert.equal(contractTypeMismatch("royalty_statement", [quasi]), null);
});

test("まとまり：相手先 × ひな形。請負と準委任を一緒に選ぶと 2 通。実費は同じ相手先のまとまりに付く", () => {
  const g = settlementGroups([
    { id: 1, kind: "service", contractForm: "請負", counterpartyId: 4, counterpartyName: "テスト社" },
    { id: 2, kind: "service", contractForm: "準委任", counterpartyId: 4, counterpartyName: "テスト社" },
    { id: 3, kind: "expense", counterpartyId: 4 },
    { id: 5, kind: "service", contractForm: "請負", counterpartyId: 9, counterpartyName: "別の会社" }
  ]);
  assert.deepEqual(g.map((x) => [x.templateKey, x.counterpartyId, x.conditionIds]), [
    ["inspection_certificate", 4, [1, 3]], ["service_completion_notice", 4, [2]], ["inspection_certificate", 9, [5]]
  ]);
  assert.deepEqual(settlementGroups([{ id: 7, kind: "expense", counterpartyId: 4 }]).map((x) => [x.templateKey, x.conditionIds]),
    [["inspection_certificate", [7]]], "委託料が無ければ検収書");
});
