import test from "node:test";
import assert from "node:assert/strict";
import { withCoversKey } from "./issue-service.js";

test("文案を組むときに台帳の特約（_orderSpecialTerms）と利用許諾料の品目を渡す", () => {
  const out = withCoversKey({ A: 1 }, { _orderSpecialTerms: "台帳の特約", _inLieuCovers: [3] });
  assert.equal(out._orderSpecialTerms, "台帳の特約");
  assert.deepEqual(out._inLieuCovers, [3]);
  assert.equal(out.A, 1);
  assert.deepEqual(withCoversKey({ A: 1 }, null), { A: 1 });
});
