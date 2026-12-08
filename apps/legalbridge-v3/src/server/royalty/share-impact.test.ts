import test from "node:test";
import assert from "node:assert/strict";
import { FakeDatabase } from "../core/fake-db.js";
import { shareImpact, workRateConditionIds } from "./share-impact.js";

test("取り分を変えると古くなる文書：決定済みの条件書と計算書を分け、訂正版の下書きがあれば添える", async () => {
  const db = new FakeDatabase((t) => {
    if (t.includes("WITH series AS")) return [
      { id: 3, document_no: "ARC-PUBT-2026-0003", issued_at: "2026-11-01T00:00:00Z", template_key: "pub_license_terms_v3",
        payee: true, addressee: "共著者", draft_id: 9 },
      { id: 4, document_no: "ARC-PUBT-2026-0004", issued_at: "2026-10-01T00:00:00Z", template_key: "pub_license_terms_v5_annex",
        payee: false, addressee: "代表", draft_id: null },
      { id: 7, document_no: "ROY-2026-0007", issued_at: "2026-09-01T00:00:00Z", template_key: "royalty_statement_pub",
        payee: true, addressee: "共著者", draft_id: null }
    ];
    return [];
  });
  const r = await shareImpact(db, [21, 21, 22]);
  assert.deepEqual(r.terms.map((d) => [d.id, d.payee, d.draftId]), [[3, true, 9], [4, false, null]]);
  assert.deepEqual(r.statements.map((d) => d.documentNo), ["ROY-2026-0007"]);
  const q = db.find("WITH series AS")!;
  assert.deepEqual(q.params[0], [21, 22], "条件は重ねない");
  assert.match(q.text, /d\.status = 'issued'/, "決定済み（差し替え前の版は superseded で外れる）だけ");
  assert.match(q.text, /COALESCE\(x\.series_id, x\.id\) IN/, "改訂の系列の条件が載っている文書");
  assert.deepEqual(await shareImpact(new FakeDatabase(), []), { terms: [], statements: [] }, "条件が無ければ引かない");
});

test("同じ作品の料率の許諾条件", async () => {
  const db = new FakeDatabase((t) => (t.includes("pricing_model = 'revenue_rate'") ? [{ id: 21 }, { id: 22 }] : []));
  assert.deepEqual(await workRateConditionIds(db, 21), [21, 22]);
});
