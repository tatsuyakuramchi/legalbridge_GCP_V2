import test from "node:test";
import assert from "node:assert/strict";
import { LINE_SECTIONS, SUBLICENSE_REGISTER_COLUMNS } from "./LineItems.js";
import { SUBLICENSE_DEAL_NAMES, SUBLICENSE_REGISTER_ROWS, sublicenseRows } from "../server/documents/sublicense-register.js";

/** 再許諾先一覧（sublicense_register_v1）の行の編集欄は、差し込みが読む名前と合っている。 */
test("再許諾先一覧：行の編集欄と差し込みの名前が合う", () => {
  assert.equal(LINE_SECTIONS[SUBLICENSE_REGISTER_ROWS].columns, SUBLICENSE_REGISTER_COLUMNS);
  const deal = SUBLICENSE_REGISTER_COLUMNS.find((c) => c.name === "deal_model");
  assert.deepEqual(new Set((deal?.options ?? []).map((o) => (typeof o === "string" ? o : o.value))), new Set(SUBLICENSE_DEAL_NAMES));
  const row = Object.fromEntries(SUBLICENSE_REGISTER_COLUMNS.map((c) => [c.name, `v_${c.name}`]));
  const [out] = sublicenseRows([{ ...row, rate: "5" }]);
  assert.deepEqual(out, { partner: "v_partner", dealModel: "v_deal_model", region: "v_region", language: "v_language",
    rate: "5%", startDate: "v_start_date", endDate: "v_end_date", note: "v_note" });
});
