import { test } from "node:test";
import assert from "node:assert/strict";
import { coauthorPubRow } from "./PayDocsWorkspace.js";
import { pubLedgerTarget } from "./route.js";

const row = (usageType: string, missing: Array<{ partyId: number; name: string }>, work = true) =>
  ({ condition: { usageType } as any, doc: { missingPayeeParties: missing } as any, work: work ? { id: 3, title: "神我狩" } : null });

test("共著者の計算書がまだの出版の回だけ、出版の台帳へ送る", () => {
  assert.equal(coauthorPubRow(row("pub_digital", [{ partyId: 7, name: "夏本久美子" }])), true);
  assert.equal(coauthorPubRow(row("pub_digital", [])), false);
  assert.equal(coauthorPubRow(row("in_house", [{ partyId: 7, name: "夏本久美子" }])), false);
  assert.equal(coauthorPubRow(row("pub_print", [{ partyId: 7, name: "夏本久美子" }], false)), false);
});

test("出版の台帳の URL：作品・受取人・条件を読む", () => {
  const t = pubLedgerTarget("#/works/12?tab=pub&payee=7&cond=33");
  assert.equal(t?.workId, 12);
  assert.equal(t?.focus?.payeePartyId, 7);
  assert.equal(t?.focus?.conditionId, 33);
  assert.equal(pubLedgerTarget("#/works/12?tab=pub")?.focus, null);
  assert.equal(pubLedgerTarget("#/works/12?tab=royalty"), null);
});
