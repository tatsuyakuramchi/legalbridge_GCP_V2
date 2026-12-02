import test from "node:test";
import assert from "node:assert/strict";
import { withLegacyOrderNo } from "./template-context.js";

test("検収書・通知書の発注番号に、取り込んだ台帳が引用している旧発注番号を添える", () => {
  const ctx = { legacyOrderNos: ["ARC-PO-2024-0033"] } as never;
  assert.equal(withLegacyOrderNo("ARC-PO-2026-1170", ctx, {}), "ARC-PO-2026-1170（旧発注番号 ARC-PO-2024-0033）");
  assert.equal(withLegacyOrderNo(undefined, ctx, {}), "ARC-PO-2024-0033", "新しい番号が無ければ旧番号だけ");
  assert.equal(withLegacyOrderNo("ARC-PO-2024-0033", ctx, {}), "ARC-PO-2024-0033", "もう出ている番号は重ねない");
  assert.equal(withLegacyOrderNo("X", ctx, { parent_po_number: "手で打った番号" }), "X", "人が打った値があれば触らない");
  assert.equal(withLegacyOrderNo("X", {} as never, {}), "X", "引用が無ければそのまま");
  assert.equal(withLegacyOrderNo("ARC-PO-2026-1170", { legacyOrderNos: ["ARC-PO-2024-0033"], parentPoNo: "ARC-PO-2026-1170" } as never, {}),
    "ARC-PO-2026-1170", "フォームで番号を選んだら併記しない（選んだ番号だけ）");
});
