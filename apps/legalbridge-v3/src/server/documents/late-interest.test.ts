import test from "node:test";
import assert from "node:assert/strict";
import { FakeDatabase } from "../core/fake-db.js";
import { DocumentIssueService } from "./issue-service.js";
import {
  lateCandidates, lateDays, lateFeeLinesFrom, lateFeesTotal, lateInterestAmount, lateMemo, normalizeLateRow, parseLateMemo
} from "./late-interest.js";
import { settlementEventRows } from "./settlement-conditions.js";

test("遅れた日数は支払期日の翌日から終わりの日まで（遅れていなければ 0）", () => {
  assert.equal(lateDays("2026-09-30", "2026-10-15"), 15);
  assert.equal(lateDays("2026-09-30", "2026-09-30"), 0);
  assert.equal(lateDays("2026-09-30", "2026-09-01"), 0);
  assert.equal(lateDays(null, "2026-10-01"), 0);
});

test("遅延損害金 = 元本 × 年率 × 日数 ÷ 365（円未満切り捨て）", () => {
  // 110,000 × 14.6% × 15 / 365 = 660
  assert.equal(lateInterestAmount(110000, 14.6, 15), 660);
  // 110,000 × 3% × 15 / 365 = 135.6… → 135
  assert.equal(lateInterestAmount(110000, 3, 15), 135);
  assert.equal(lateInterestAmount(0, 14.6, 15), 0);
  assert.equal(lateInterestAmount(1000, 14.6, 0), 0);
});

test("行は元本・日付・年率から日数・額・根拠を計算し直す（手で打った額は使わない）", () => {
  const r = normalizeLateRow({ payment_id: "8", payment_no: "PAY-8", order_no: "ARC-PO-2026-0001", principal: "110,000", due_on: "2026-09-30",
    end_on: "2026-10-15", rate_pct: "14.6", amount: 999999, unpaid: false });
  assert.equal(r.days, 15);
  assert.equal(r.amount, 660);
  assert.equal(r.late_name, "遅延損害金");
  assert.match(r.basis, /^発注番号 ARC-PO-2026-0001　元本 110,000円 × 年14.6% × 15日 ÷ 365（支払期日 2026\/9\/30 → 支払日 2026\/10\/15）/);
  assert.match(normalizeLateRow({ ...r, unpaid: true }).basis, /支払予定日/);
  assert.doesNotMatch(r.basis, /PAY-8/, "支払番号は社内の番号なので紙に出さない");
  assert.match(normalizeLateRow({ ...r, order_no: null }).basis, /^元本/, "発注番号が分からなければ番号は出さない");
  assert.equal(lateFeesTotal([r, { principal: 110000, due_on: "2026-09-30", end_on: "2026-10-15", rate_pct: 3 }, { principal: 0 }]), 660 + 135);
});

test("条件の備考の控えから、行を組み直せる", () => {
  const r = normalizeLateRow({ payment_id: 8, payment_no: "PAY-8", order_no: "ARC-PO-2026-0001", principal: 110000, due_on: "2026-09-30",
    end_on: "2026-10-15", rate_pct: 3, unpaid: true });
  const memo = lateMemo(r);
  assert.deepEqual(parseLateMemo(memo), { payment_id: 8, payment_no: "PAY-8", order_no: "ARC-PO-2026-0001", principal: 110000,
    due_on: "2026-09-30", end_on: "2026-10-15", rate_pct: 3, unpaid: true });
  const seeds = lateFeeLinesFrom([{ id: 70, kind: "late_interest", name: "遅延損害金（PAY-8）", notes: memo },
    { id: 71, kind: "expense", name: "交通費" }]);
  assert.equal(seeds.length, 1);
  const again = normalizeLateRow(seeds[0]!);
  assert.equal(again.condition_id, 70);
  assert.equal(again.amount, r.amount);
});

test("決定した検収書の遅延損害金の行から実績を立てる（根拠を備考に）", () => {
  const rows = settlementEventRows("inspection_certificate", {
    late_fees: [{ condition_id: 41, late_name: "遅延損害金", payment_no: "PAY-8", principal: 110000,
      due_on: "2026-09-30", end_on: "2026-10-15", rate_pct: 14.6 }, { late_name: "条件の無い行", principal: 1000 }]
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.conditionId, 41);
  assert.equal(rows[0]!.kind, "late_interest");
  assert.equal(rows[0]!.amount, 660);
  assert.match(String(rows[0]!.remarks), /年14.6%/);
});

test("候補：期日より後に払った支払・期日を過ぎた未払いを拾い、載せた書面を添える（元本は税抜。消費税は含めない）", async () => {
  const db = new FakeDatabase((text) => {
    if (text.includes("SELECT kind FROM parties")) return [{ kind: "individual" }];
    if (text.includes("FROM payments p")) {
      return [
        { id: 8, payment_no: "PAY-8", status: "paid", amount: 100000, tax_amount: 10000, due_on: "2026-09-30", paid_on: "2026-10-15", names: ["翻訳"], is_late_fee: false,
          cond_order_no: "T-123", doc_order_no: "ARC-PO-2026-0001" },
        { id: 9, payment_no: "PAY-9", status: "planned", amount: 50000, tax_amount: 5000, due_on: "2026-11-30", paid_on: null, names: null, is_late_fee: false,
          cond_order_no: null, doc_order_no: "ARC-PO-2026-0002" },
        { id: 10, payment_no: "PAY-10", status: "paid", amount: 660, tax_amount: 0, due_on: "2026-11-30", paid_on: "2026-12-05", names: null, is_late_fee: true }
      ];
    }
    if (text.includes("FROM documents d CROSS JOIN LATERAL")) return [{ id: 3, document_no: "INS-3", row: { payment_id: 8 } }];
    return undefined;
  });
  const c = await lateCandidates(db, 9, "2026-12-10");
  assert.deepEqual(c.map((x) => [x.paymentId, x.principal, x.endOn, x.unpaid, x.days, x.amount, x.claimedIn]), [
    [8, 100000, "2026-10-15", false, 15, 600, ["INS-3"]],
    [9, 50000, "2026-12-10", true, 10, 200, []]
  ], "遅延損害金の支払そのものは候補にしない");
  assert.match(c[0]!.rateReason, /フリーランス法/);
  assert.deepEqual(c.map((x) => x.orderNo), ["T-123", "ARC-PO-2026-0002"], "条件に控えた相手の発注番号 → 当社の発注書の番号");
});

test("決定で、遅延損害金の行から late_interest の条件（非課税・源泉なし）を作る。発注書では作らない", async () => {
  let next = 200;
  const build = (templateKey: string) => new FakeDatabase((text) => {
    if (text.includes("FROM documents WHERE id = $1 FOR UPDATE")) {
      return [{ id: 1, status: "draft", template_version_id: 401, matter_id: null, agreement_id: null,
        manual_inputs: { late_fees: [{ late_name: "遅延損害金", payment_id: 8, payment_no: "PAY-8", order_no: "ARC-PO-2026-0001", principal: 110000,
          due_on: "2026-09-30", end_on: "2026-10-15", rate_pct: 14.6 }] } }];
    }
    if (text.includes("FROM document_template_versions tv JOIN document_templates t")) {
      return [{ template_id: 301, version_id: 401, template_key: templateKey, label: "検収書", number_prefix: "IN",
        category: "inspection", html_source: "<p>{{DOC_NO}}</p>", variables: [{ name: "DOC_NO", from: "document.number" }] }];
    }
    if (text.includes("COALESCE(max(line_no), 0)")) return [{ n: 1 }];
    if (text.includes("FROM document_conditions WHERE document_id")) return [{ condition_id: 5 }];
    if (text.includes("AND status IN ('void', 'superseded')")) return [];
    if (text.includes("SELECT counterparty_id, agreement_id, currency, term_start, term_end")) {
      return [{ counterparty_id: 9, agreement_id: 33, currency: "JPY", term_start: null, term_end: null, tax_category: "taxable" }];
    }
    if (text.includes("FROM parties WHERE id")) return [{ id: 9, name: "受託者" }];
    if (text.includes("SELECT 1 FROM document_sequences")) return [{ x: 1 }];
    if (text.includes("UPDATE document_sequences")) { next += 1; return [{ current_value: next }]; }
    if (text.includes("INSERT INTO document_sequences")) return [{ current_value: 7 }];
    if (text.includes("FROM conditions WHERE condition_no")) return [];
    if (text.includes("INSERT INTO conditions")) return [{ id: next, condition_no: `CL-2026-00${next}` }];
    if (text.includes("FROM conditions c")) {
      return [{ id: 5, condition_no: "CL-2026-00005", name: "翻訳", direction: "in", kind: "service",
        currency: "JPY", pricing_model: "fixed", flat_amount: 100000, tax_category: "taxable",
        agreement_id: 33, party_name: "受託者", party_kind: "individual" }];
    }
    if (text.includes("FROM settings WHERE key")) return [{ value: { name: "株式会社サンプル出版" } }];
    if (text.includes("UPDATE documents")) return [{ issued_at: "2026-12-10T10:00:00Z" }];
    return undefined;
  });
  const db = build("inspection_certificate");
  await new DocumentIssueService(db).issue(1, "k");
  const inserts = db.all("INSERT INTO conditions");
  assert.equal(inserts.length, 1);
  const p = inserts[0]!.params;
  assert.equal(p[3], "late_interest");
  assert.match(String(p[4]), /^遅延損害金（発注番号 ARC-PO-2026-0001・支払期日 2026-09-30）$/);
  assert.equal(p[18], 660);
  assert.equal(p[21], "exempt");
  assert.match(String(p[24]), /^遅延損害金｜payment=8｜/);
  const saved = JSON.parse(String(db.all("UPDATE documents SET manual_inputs")[0]!.params[1]));
  assert.ok(saved.late_fees[0].condition_id > 200);

  const po = build("purchase_order");
  await new DocumentIssueService(po).issue(1, "k");
  assert.equal(po.all("INSERT INTO conditions").length, 0);
});
