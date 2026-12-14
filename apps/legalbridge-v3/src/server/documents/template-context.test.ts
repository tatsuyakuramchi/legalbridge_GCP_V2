import test from "node:test";
import assert from "node:assert/strict";
import {
  spanningOrderNos,
  accountTypeLabel, bankInfoLine, buildTemplateContext, calcMethodOf, deliveryLinesFrom,
  lineFieldsFor, orderLinesFrom, rewardLabelOf, seedLines, splitSpec, suggestionsFor, summarizeDates, taxRateFor, templateWarnings, statementLabelRows
} from "./template-context.js";
import { computeInspectionTotals, inspectionTaxBreakdown, purchaseOrderTotals } from "./legacy-totals.js";

const condition = (over: Record<string, any> = {}) => ({
  id: 1, name: "アナログボードゲームの企画・開発", notes: "（1）専門的助言（2）レビュー",
  taxCategory: "taxable", pricingModel: "flat", flatAmount: 280000, termEnd: "2027-03-31",
  ...over
});

const ctx = (over: Record<string, any> = {}) => ({
  document: { number: "ARC-INS-2026-0072", issuedOn: "2026-09-08" },
  conditions: [condition()],
  condition: condition(),
  events: [{ id: 9, conditionId: 1, occurredOn: "2026-08-31", amount: 280000,
             plannedAmount: 280000, quantity: null,
             schedule: { payOn: "2026-09-20", dueOn: "2026-08-31" } }],
  schedules: [],
  bank: { bankName: "三菱UFJ銀行", branchName: "神保町支店", accountType: "ordinary",
          accountNumber: "2513200", holderKana: "ヨシザワ　アツオ" },
  ...over
});

// ---- 消費税 ------------------------------------------------------------

test("検収書の消費税は実績の税抜額から出る（切り上げ）", () => {
  const c = buildTemplateContext("inspection_certificate", ctx(), {});
  assert.equal(c.taxRate, 10);
  assert.equal(c.deliveredAmountStr, "280,000");
  assert.equal(c.taxAmountStr, "28,000");
  assert.equal(c.totalAmountStr, "308,000");
});

test("端数は切り上げる（V1 と同じ）", () => {
  const c = buildTemplateContext("inspection_certificate",
    ctx({ events: [{ id: 1, conditionId: 1, occurredOn: "2026-08-31", amount: 33333,
                     schedule: null }] }), {});
  // 33333 × 10% = 3333.3 → 3334
  assert.equal(c.taxAmountStr, "3,334");
  assert.equal(c.totalAmountStr, "36,667");
});

test("軽減税率と非課税は税区分から決まる", () => {
  const reduced = buildTemplateContext("inspection_certificate",
    ctx({ conditions: [condition({ taxCategory: "reduced" })],
          condition: condition({ taxCategory: "reduced" }) }), {});
  assert.equal(reduced.taxRate, 8);
  assert.equal(reduced.taxAmountStr, "22,400");

  const exempt = buildTemplateContext("inspection_certificate",
    ctx({ conditions: [condition({ taxCategory: "exempt" })],
          condition: condition({ taxCategory: "exempt" }) }), {});
  assert.equal(exempt.taxRate, 0);
  assert.equal(exempt.taxAmountStr, "0");
  assert.equal(exempt.totalAmountStr, "280,000");
});

test("税率を手で指定したらそちらが勝つ", () => {
  const c = buildTemplateContext("inspection_certificate", ctx(), { taxRate: "0" });
  assert.equal(c.taxRate, 0, "明示された0%を10%に戻さない");
  assert.equal(c.taxAmountStr, "0");
});

test("手数料は検収額と合算して一括課税、経費は税込のまま足す", () => {
  const c = buildTemplateContext("inspection_certificate", ctx(), {
    other_fees: [{ amount_ex_tax: 20000 }],
    expenses: [{ amount_inc_tax: 1100 }]
  });
  // (280000 + 20000) × 10% = 30000
  assert.equal(c.taxableSubtotalExTaxStr, "300,000");
  assert.equal(c.combinedTaxStr, "30,000");
  assert.equal(c.taxableTotalIncTaxStr, "330,000");
  assert.equal(c.grandTotalPayableStr, "331,100");
});

// ---- 明細 --------------------------------------------------------------

test("支払日は納品日が起点：個人は翌月 20 日、法人は翌月末日（納期や予定の支払日ではない）", () => {
  const individual = condition({ counterparty: { kind: "individual" } });
  const corporate = condition({ counterparty: { kind: "corporate" } });
  // 納期より早い納品（8/15。予定の支払日は 10/20）→ 納品月の翌月。
  const early = deliveryLinesFrom(ctx({
    conditions: [individual], condition: individual,
    events: [{ id: 9, conditionId: 1, occurredOn: "2026-08-15", amount: 280000,
               schedule: { payOn: "2026-10-20", dueOn: "2026-09-30" } }]
  })) as Array<Record<string, any>>;
  assert.equal(early[0].payment_date, "2026-09-20", "個人：8/15 納品 → 9/20");
  assert.equal(early[0].paid_date, "2026-09-20");

  // 納期より遅れた納品（10/5）も納品日から数える。予定の 10/20 には戻さない。
  const late = deliveryLinesFrom(ctx({
    conditions: [individual], condition: individual,
    events: [{ id: 9, conditionId: 1, occurredOn: "2026-10-05", amount: 280000,
               schedule: { payOn: "2026-10-20", dueOn: "2026-09-30" } }]
  })) as Array<Record<string, any>>;
  assert.equal(late[0].payment_date, "2026-11-20", "個人：10/5 納品 → 11/20");

  // 法人は翌月末日。予定の回が無くても同じ。
  const corp = deliveryLinesFrom(ctx({
    conditions: [corporate], condition: corporate,
    events: [{ id: 9, conditionId: 1, occurredOn: "2026-10-05", amount: 280000, schedule: null }]
  })) as Array<Record<string, any>>;
  assert.equal(corp[0].payment_date, "2026-11-30", "法人：10/5 納品 → 11/30");

  // 納品日が無い行だけ、予定の回の支払日で代える。
  const none = deliveryLinesFrom(ctx({
    conditions: [individual], condition: individual,
    events: [{ id: 9, conditionId: 1, occurredOn: null, amount: 280000,
               schedule: { payOn: "2026-10-20", dueOn: "2026-09-30" } }]
  })) as Array<Record<string, any>>;
  assert.equal(none[0].payment_date, "2026-10-20");
});

test("検収の明細は実績から組む（人が打ち直さない）", () => {
  const lines = deliveryLinesFrom(ctx()) as Array<Record<string, any>>;
  assert.equal(lines.length, 1);
  assert.equal(lines[0].delivery_date, "2026-08-31");
  assert.equal(lines[0].payment_date, "2026-09-30", "支払日は納品日（8/31）の翌月末（相手の区分が無ければ法人と同じ）");
  assert.equal(lines[0].amount_ex_tax, 280000);
  assert.equal(lines[0].spec, "（1）専門的助言（2）レビュー");
  assert.equal(lines[0].inspection_status, "now");
});

test("実績を選ばないときは条件そのものを1行にする", () => {
  const lines = deliveryLinesFrom(ctx({ events: [] })) as Array<Record<string, any>>;
  assert.equal(lines.length, 1);
  assert.equal(lines[0].amount_ex_tax, 280000);
});

test("発注の明細は予定から組む", () => {
  const lines = orderLinesFrom(ctx({
    schedules: [
      { id: 1, conditionId: 1, seq: 1, label: "第1回 着手金", plannedAmount: 100000,
        dueOn: "2026-04-30", payOn: "2026-05-31" },
      { id: 2, conditionId: 1, seq: 2, label: "第2回 納品時", plannedAmount: 180000,
        dueOn: "2026-08-31", payOn: "2026-09-30" }
    ]
  })) as Array<Record<string, any>>;
  assert.equal(lines.length, 2);
  assert.equal(lines[0].item_name, "第1回 着手金");
  assert.equal(purchaseOrderTotals({ items: lines }).grandTotalExTax, 280000);
});

test("予定額と違えば変更履歴に出す", () => {
  const c = buildTemplateContext("inspection_certificate", ctx({
    events: [{ id: 9, conditionId: 1, occurredOn: "2026-08-31", amount: 250000,
               plannedAmount: 280000, schedule: null }]
  }), {});
  assert.equal(c.hasChangeLogs, true);
  const logs = c.changeLogs as Array<Record<string, string>>;
  assert.equal(logs[0].beforeValue, "¥280,000");
  assert.equal(logs[0].afterValue, "¥250,000");
});

/**
 * 予定明細の無い業務委託でも、記録のときに確かめた額（expected）と実額が違えば
 * 変更履歴に出し、相手の確認欄（署名）を出す。理由は差分の記録から。
 */
test("予定が無くても記録時の確認額と違えば変更履歴と署名欄を出す", () => {
  const c = buildTemplateContext("inspection_certificate", ctx({
    events: [{ id: 9, conditionId: 1, occurredOn: "2026-09-20", amount: 30000,
               plannedAmount: null, expectedAmount: 50000, varianceNote: "5点中3点の納品。残りは待たず減額で終了",
               schedule: null }]
  }), {});
  assert.equal(c.hasChangeLogs, true);
  assert.equal(c.needsSignature, true);
  const logs = c.changeLogs as Array<Record<string, string>>;
  assert.equal(logs[0].beforeValue, "¥50,000");
  assert.equal(logs[0].afterValue, "¥30,000");
  assert.equal(logs[0].reason, "5点中3点の納品。残りは待たず減額で終了");
});

test("額が変わっていなければ署名欄は出ない", () => {
  const c = buildTemplateContext("inspection_certificate", ctx({
    events: [{ id: 9, conditionId: 1, occurredOn: "2026-09-20", amount: 50000,
               plannedAmount: null, expectedAmount: 50000, schedule: null }]
  }), {});
  assert.equal(c.hasChangeLogs, false);
  assert.equal(c.needsSignature, false);
});

test("手で直した明細は計算で消さない", () => {
  const c = buildTemplateContext("inspection_certificate", ctx(), {
    delivery_line_items: [{ item_name: "手で足した行", amount_ex_tax: 500 }]
  });
  assert.equal(c.deliveredAmountStr, "500");
  assert.equal((c.delivery_line_items as unknown[]).length, 1);
});

// ---- 振込先 ------------------------------------------------------------

test("振込先は項目ごとにも1行にも出る", () => {
  const c = buildTemplateContext("inspection_certificate", ctx(), {});
  assert.equal(c.BANK_NAME, "三菱UFJ銀行");
  assert.equal(c.BRANCH_NAME, "神保町支店");
  assert.equal(c.ACCOUNT_TYPE, "普通");
  assert.equal(c.ACCOUNT_NUMBER, "2513200");
  assert.equal(c.ACCOUNT_HOLDER_KANA, "ヨシザワ　アツオ");
  assert.equal(c.BANK_INFO, "三菱UFJ銀行 / 神保町支店 / 普通 2513200 / ヨシザワ　アツオ");
});

test("口座が無くても書類は作れる（空で出る）", () => {
  const c = buildTemplateContext("inspection_certificate", ctx({ bank: null }), {});
  assert.equal(c.BANK_INFO, "");
  assert.equal(c.BANK_NAME, "");
});

test("口座種別は日本語にする", () => {
  assert.equal(accountTypeLabel("ordinary"), "普通");
  assert.equal(accountTypeLabel("checking"), "当座");
  assert.equal(accountTypeLabel("普通"), "普通");
  assert.equal(accountTypeLabel(""), "");
  assert.equal(bankInfoLine(null), "");
});

// ---- 発注書 ------------------------------------------------------------

test("発注書は明細の合計と日付のまとめを出す", () => {
  const c = buildTemplateContext("purchase_order", ctx({
    schedules: [
      { id: 1, conditionId: 1, seq: 1, label: "第1回", plannedAmount: 100000,
        dueOn: "2026-04-30", payOn: "2026-05-31" },
      { id: 2, conditionId: 1, seq: 2, label: "第2回", plannedAmount: 180000,
        dueOn: "2026-08-31", payOn: "2026-09-30" }
    ]
  }), {});
  assert.equal(c.grandTotalExTax, 280000);
  assert.equal(c.grandTotalExTaxStr, "280,000");
  assert.equal(c.summaryDeliveryDate, "2026-04-30 〜 2026-08-31 (明細参照)");
  assert.equal(c.summaryPaymentDate, "2026-05-31 〜 2026-09-30 (明細参照)");
});

// ---- 税区分の内訳 ------------------------------------------------------

test("税区分の内訳は区分ごとに端数処理する", () => {
  const b = inspectionTaxBreakdown({
    delivery_line_items: [{ amount_ex_tax: 10001 }],
    other_fees: [{ amount_ex_tax: 10001, tax_category: "reduced" }],
    expenses: [{ amount_inc_tax: 500 }],
    taxRate: 10
  });
  assert.equal(b.taxable10, 10001);
  assert.equal(b.reduced8, 10001);
  assert.equal(b.legacyIncTax, 500, "区分の無い旧データは勝手に区分しない");
  // ceil(10001×10%)=1001, ceil(10001×8%)=801
  assert.equal(b.tax, 1802);
  assert.equal(b.totalIncTax, 10001 + 10001 + 1802 + 500);
});

test("税率が未入力のときだけ10%に戻す", () => {
  assert.equal(computeInspectionTotals({ delivery_line_items: [{ amount_ex_tax: 100 }] }).taxRate, 10);
  assert.equal(computeInspectionTotals({ delivery_line_items: [], taxRate: 0 }).taxRate, 0);
});

test("税率は条件の区分から決まる（混在は高いほうを表示率にする）", () => {
  assert.equal(taxRateFor(ctx(), {}), 10);
  assert.equal(taxRateFor(ctx({ conditions: [condition({ taxCategory: "exempt" })] }), {}), 0);
  assert.equal(taxRateFor(ctx({
    conditions: [condition({ taxCategory: "exempt" }), condition({ taxCategory: "reduced" })]
  }), {}), 8);
});

test("発注の行は 1 × 金額 を単価に置く（本文が「¥0」を印字しないように）", () => {
  const lines = orderLinesFrom(ctx({ schedules: [], conditions: [
    { id: 1, name: "翻訳", flatAmount: 100000, pricingModel: "fixed", taxCategory: "taxable" }
  ] })) as Array<Record<string, any>>;
  assert.equal(lines[0].quantity, 1);
  assert.equal(lines[0].unit_price, 100000);
  assert.equal(lines[0].amount_ex_tax, 100000);
});

test("明細の欄はひな形で決まり、種の行は条件・実績から組む", () => {
  assert.deepEqual(lineFieldsFor("purchase_order"), ["items", "other_fees", "expenses"]);
  assert.deepEqual(lineFieldsFor("inspection_certificate"), ["delivery_line_items", "other_fees", "expenses", "late_fees"]);
  assert.deepEqual(lineFieldsFor("license_master"), []);
  const seeds = seedLines("purchase_order", ctx({ schedules: [], conditions: [
    { id: 1, name: "翻訳", flatAmount: 100000, pricingModel: "fixed", taxCategory: "taxable" }
  ] }));
  assert.equal(seeds.items.length, 1);
  assert.deepEqual(seeds.other_fees, []);
});

test("条件の仕様と帰属先が明細の行に出る。仕様が無ければ備考で代える", () => {
  const withSpec = orderLinesFrom(ctx({ schedules: [], conditions: [
    { id: 1, name: "翻訳", flatAmount: 100000, pricingModel: "fixed", taxCategory: "taxable",
      spec: "全章の英訳", notes: "備考", deliverableOwnership: "orderer" }
  ] })) as Array<Record<string, any>>;
  assert.equal(withSpec[0].spec, "全章の英訳");
  assert.equal(withSpec[0].deliverable_ownership, "発注者");
  const fallback = orderLinesFrom(ctx({ schedules: [], conditions: [
    { id: 1, name: "翻訳", flatAmount: 100000, pricingModel: "fixed", taxCategory: "taxable", notes: "備考だけ" }
  ] })) as Array<Record<string, any>>;
  assert.equal(fallback[0].spec, "備考だけ");
  assert.equal(fallback[0].deliverable_ownership, null);
});

test("予定明細の無い分割納品でも、発注総額は条件の定額から出て未検収額が残る", () => {
  const context = ctx({
    conditions: [{ ...condition(), flatAmount: 1000000 }],
    condition: { ...condition(), flatAmount: 1000000 },
    events: [
      { id: 9, conditionId: 1, occurredOn: "2026-08-31", amount: 300000, plannedAmount: null, quantity: null, schedule: null },
      { id: 10, conditionId: 1, occurredOn: "2026-09-30", amount: 200000, plannedAmount: null, quantity: null, schedule: null }
    ]
  });
  const out = buildTemplateContext("inspection_certificate", context, {}) as Record<string, any>;
  assert.equal(out.totalOrderAmountStr, "1,000,000", "予定が無ければ条件の定額が発注総額");
  assert.equal(out.inspectedAmountStr, "500,000");
  assert.equal(out.pendingAmountStr, "500,000", "未検収額が 0 にならない");
  assert.equal(out.inspectedPct, 50);
});

test("検収書の行は、その条件から出た発注書の番号を持つ（条件をまたいでも行ごとに正しい）", () => {
  const context = ctx({
    conditions: [{ ...condition(), id: 1, conditionNo: "CL-1" }, { ...condition(), id: 2, conditionNo: "CL-2", name: "実費" }],
    related: [
      { id: 10, conditionId: 1, documentNo: "ARC-PO-2026-0031", templateKey: "purchase_order" },
      { id: 11, conditionId: 2, documentNo: "ARC-PO-2026-0033", templateKey: "purchase_order" },
      { id: 12, conditionId: 1, documentNo: "ARC-INS-2026-0001", templateKey: "inspection_certificate" }
    ],
    events: [
      { id: 9, conditionId: 1, occurredOn: "2026-08-31", amount: 100000, plannedAmount: null, quantity: null, schedule: null },
      { id: 10, conditionId: 2, occurredOn: "2026-09-05", amount: 12000, plannedAmount: null, quantity: null, schedule: null }
    ]
  });
  const lines = deliveryLinesFrom(context) as Array<Record<string, any>>;
  assert.equal(lines[0].order_no, "ARC-PO-2026-0031");
  assert.equal(lines[1].order_no, "ARC-PO-2026-0033");
  assert.equal(lines[1].condition_no, "CL-2");
});

test("検収の明細は、実績にあれば成果物と検収日を実績から取る", () => {
  const lines = deliveryLinesFrom(ctx({
    events: [
      { id: 9, conditionId: 1, occurredOn: "2026-08-31", amount: 280000, quantity: 1,
        deliverable: "第2回 キャラクターデザイン一式", inspectedOn: "2026-09-02",
        schedule: { seq: 2, label: "2026年8月分", dueOn: "2026-08-31", payOn: "2026-09-20" } },
      // 実績に成果物が無ければ、これまでどおり条件の名前を使う。
      { id: 10, conditionId: 1, occurredOn: "2026-09-30", amount: 280000, schedule: null }
    ]
  })) as Array<Record<string, any>>;
  assert.equal(lines.length, 2);
  assert.equal(lines[0].item_name, "第2回 キャラクターデザイン一式");
  assert.equal(lines[0].inspected_quantity, 1);
  assert.equal(lines[0].inspection_date, "2026-09-02");
  assert.equal(lines[0].paid_date, "2026-09-30", "支払日は納品日（8/31）の翌月末。予定の 9/20 ではない");
  assert.equal(lines[1].item_name, "アナログボードゲームの企画・開発");
  assert.equal(lines[1].inspection_date, "2026-09-30", "検収日が無ければ納品日");
  assert.equal(lines[1].paid_date, "2026-10-31", "予定に繋がっていなくても納品日（9/30）の翌月末");
});

/**
 * 検収書の発注番号は、その条件から V3 で出した発注書の番号を使う。
 * V1・V2 や紙で出した発注書は V3 に文書として無いので、条件に控えた番号で代える。
 */
test("V3 の発注書が無ければ、条件に控えた発注番号を使う", () => {
  const lines = deliveryLinesFrom(ctx({
    conditions: [condition({ id: 1, orderNo: "ARC-PO-2025-0123" })],
    condition: condition({ id: 1, orderNo: "ARC-PO-2025-0123" }),
    related: [],
    events: [{ id: 9, conditionId: 1, occurredOn: "2026-08-31", amount: 280000, schedule: null }]
  })) as Array<Record<string, any>>;
  assert.equal(lines[0].order_no, "ARC-PO-2025-0123");
});

test("条件に控えた外部の発注番号は、V3 で作った発注書より先に出る", () => {
  const lines = deliveryLinesFrom(ctx({
    conditions: [condition({ id: 1, orderNo: "ARC-PO-2025-0123" })],
    condition: condition({ id: 1, orderNo: "ARC-PO-2025-0123" }),
    related: [{ conditionId: 1, templateKey: "purchase_order", documentNo: "ARC-PO-2026-0031" }],
    events: [{ id: 9, conditionId: 1, occurredOn: "2026-08-31", amount: 280000, schedule: null }]
  })) as Array<Record<string, any>>;
  assert.equal(lines[0].order_no, "ARC-PO-2025-0123");
  // 文書の画面で入れた番号はさらに先。
  const chosen = deliveryLinesFrom(ctx({
    conditions: [condition({ id: 1, orderNo: "ARC-PO-2025-0123" })],
    condition: condition({ id: 1, orderNo: "ARC-PO-2025-0123" }),
    related: [{ conditionId: 1, templateKey: "purchase_order", documentNo: "ARC-PO-2026-0031" }],
    parentPoNo: "EXT-0001",
    events: [{ id: 9, conditionId: 1, occurredOn: "2026-08-31", amount: 280000, schedule: null }]
  } as any)) as Array<Record<string, any>>;
  assert.equal(chosen[0].order_no, "EXT-0001");
});

test("発注書の文書も控えも無ければ、条件が載っている単体契約（取り込んだ発注書）の番号。選んだ番号があれば全部の行がそれ", () => {
  const ev = (id: number, conditionId: number) => ({ id, conditionId, occurredOn: "2026-09-30", amount: 50000, schedule: null });
  const lines = deliveryLinesFrom(ctx({
    conditions: [condition({ id: 1, standaloneNo: "ARC-PO-2026-0079" }), condition({ id: 2 })],
    related: [],
    events: [ev(9, 1), ev(10, 2)]
  } as any)) as Array<Record<string, any>>;
  assert.deepEqual(lines.map((l) => l.order_no), ["ARC-PO-2026-0079", null]);
  const chosen = deliveryLinesFrom(ctx({
    conditions: [condition({ id: 1, standaloneNo: "ARC-PO-2026-0079" }), condition({ id: 2 })],
    related: [], parentPoNo: "ARC-PO-2026-0100",
    events: [ev(9, 1), ev(10, 2)]
  } as any)) as Array<Record<string, any>>;
  assert.deepEqual(chosen.map((l) => l.order_no), ["ARC-PO-2026-0100", "ARC-PO-2026-0100"]);
});

test("発注書をまたいだ検収書：選んだ番号（旧番号）はその発注の行だけ。ほかの行はその行の発注書の番号。見出しは両方", () => {
  const ev = (id: number, conditionId: number) => ({ id, conditionId, occurredOn: "2026-12-10", amount: 5000, schedule: null });
  const base = {
    conditions: [condition({ id: 1 }), condition({ id: 2 })],
    related: [{ conditionId: 1, templateKey: "purchase_order", documentNo: "ARC-PO-2026-1175" },
              { conditionId: 2, templateKey: "purchase_order", documentNo: "ARC-PO-2026-1180" }],
    legacyOrderNosByCondition: { "1": ["ARC-PO-2026-1142"] },
    events: [ev(9, 1), ev(10, 2)]
  };
  const auto = deliveryLinesFrom(ctx(base as any)) as Array<Record<string, any>>;
  assert.deepEqual(auto.map((l) => l.order_no), ["ARC-PO-2026-1175", "ARC-PO-2026-1180"]);
  assert.equal(spanningOrderNos(ctx(base as any)), undefined, "選んでいなければいままでどおり");
  const chosen = { ...base, parentPoNo: "ARC-PO-2026-1142" };
  const lines = deliveryLinesFrom(ctx(chosen as any)) as Array<Record<string, any>>;
  assert.deepEqual(lines.map((l) => l.order_no), ["ARC-PO-2026-1142", "ARC-PO-2026-1180"]);
  assert.equal(spanningOrderNos(ctx(chosen as any)), "ARC-PO-2026-1142・ARC-PO-2026-1180");
});

test("控えも発注書も無ければ空のまま", () => {
  const lines = deliveryLinesFrom(ctx({
    related: [],
    events: [{ id: 9, conditionId: 1, occurredOn: "2026-08-31", amount: 280000, schedule: null }]
  })) as Array<Record<string, any>>;
  assert.equal(lines[0].order_no, null);
});

// ---------------------------------------------------------------------------
// 明細の支払方法と、業績連動の報酬の名前
// ---------------------------------------------------------------------------

test("条件の計算方式を、明細の支払方法に読み替える", () => {
  // 計算方式をそのまま大文字にしていたので "REVENUE_RATE" が入り、欄の選択肢
  // （FIXED / ROYALTY / SUBSCRIPTION）のどれにも当たらず、業績連動の枝が
  // 一度も開かなかった。
  assert.equal(calcMethodOf({ pricingModel: "revenue_rate" }), "ROYALTY");
  assert.equal(calcMethodOf({ pricingModel: "subscription" }), "SUBSCRIPTION");
  // 単価×数量は金額が先に決まる。業績連動ではない。
  assert.equal(calcMethodOf({ pricingModel: "unit_rate" }), "FIXED");
  assert.equal(calcMethodOf({ pricingModel: "fixed" }), "FIXED");
  assert.equal(calcMethodOf({ pricingModel: "none" }), "");
  assert.equal(calcMethodOf({}), "");
});

test("業績連動の報酬の名前は、成果物の帰属先で決まる", () => {
  const royalty = (owner: string | null) =>
    rewardLabelOf({ pricingModel: "revenue_rate", deliverableOwnership: owner });
  assert.equal(royalty("contractor"), "利用許諾料", "成果物は相手のもの。使う対価を払う");
  assert.equal(royalty("orderer"), "インセンティブ報酬", "成果物は当社のもの。売れたぶんを還元する");
  assert.equal(royalty(null), null, "帰属先が決まっていなければ名乗らない");
  // 業績連動でなければ、報酬の名前は要らない。
  assert.equal(rewardLabelOf({ pricingModel: "fixed", deliverableOwnership: "orderer" }), null);
});

test("検収書の納品明細に、支払方法と報酬の名前が入る", () => {
  const context = {
    conditions: [{ id: 5, name: "挿絵", pricingModel: "revenue_rate",
                   deliverableOwnership: "contractor", taxCategory: "taxable" }],
    events: [{ conditionId: 5, occurredOn: "2026-05-31", amount: 120000, quantity: 3 }]
  };
  const [line] = deliveryLinesFrom(context);
  assert.equal(line.calc_method, "ROYALTY");
  assert.equal(line.reward_label, "利用許諾料");
  assert.equal(line.deliverable_ownership, "受注者");
  // 金額は実績のまま。業績連動でも計算は別で行い、結果を人が入れる。
  assert.equal(line.inspected_amount_ex_tax, 120000);
});

test("支払日ごとにまとめても、業績連動の欄は行に残る", () => {
  // 本文は paymentGroups → this.lines を差す。ここで拾い落とすと、人が明細に
  // 入れた報酬の内訳がどこにも出ない（拾っていなかった）。
  const block = buildTemplateContext("inspection_certificate", {}, {
    delivery_line_items: [{
      item_name: "挿絵", inspected_amount_ex_tax: 120000, inspection_status: "paid",
      payment_date: "2026-06-30", calc_method: "ROYALTY", reward_label: "利用許諾料",
      rate_pct: "8", base_price_label: "上代 × 数量", formula_text: "上代1,500円 × 1,000部 × 8%",
      deliverable_ownership: "受注者"
    }]
  });
  const line = (block.paymentGroups as any[])[0].lines[0];
  assert.equal(line.reward_label, "利用許諾料");
  assert.equal(line.rate_pct, "8");
  assert.equal(line.base_price_label, "上代 × 数量");
  assert.equal(line.formula_text, "上代1,500円 × 1,000部 × 8%");
  assert.equal(line.deliverable_ownership, "受注者");
});

test("業績連動の行は、料率を条件から、算定根拠を実績のメモから引く", () => {
  // どちらも台帳に入っているのに紙まで届かず、人が明細へ打ち直していた。
  const [line] = deliveryLinesFrom({
    conditions: [{ id: 5, name: "挿絵", pricingModel: "revenue_rate", spec: "A4カラー10点",
                   deliverableOwnership: "contractor", ratePct: 8 }],
    events: [{ conditionId: 5, occurredOn: "2026-05-31", amount: 120000,
               note: "上代1,500円×1,000部×8%で算定" }]
  });
  assert.equal(line.rate_pct, 8);
  assert.equal(line.formula_text, "上代1,500円×1,000部×8%で算定");
});

test("仕様の欄がメモを使っているときは、算定根拠に同じ文を重ねない", () => {
  const [line] = deliveryLinesFrom({
    conditions: [{ id: 5, name: "挿絵", pricingModel: "revenue_rate",
                   deliverableOwnership: "contractor", ratePct: 8 }],
    events: [{ conditionId: 5, amount: 120000, note: "上代1,500円×1,000部×8%で算定" }]
  });
  assert.equal(line.spec, "上代1,500円×1,000部×8%で算定");
  assert.equal(line.formula_text, undefined);
});

test("定額の行には料率も算定根拠も出さない", () => {
  const [line] = deliveryLinesFrom({
    conditions: [{ id: 6, name: "組版", pricingModel: "fixed", ratePct: 8 }],
    events: [{ conditionId: 6, amount: 50000, note: "一式" }]
  });
  assert.equal(line.rate_pct, undefined);
  assert.equal(line.formula_text, undefined);
});

test("検収書の見出しの料率・帰属先は、条件が1件に決まるとき台帳から埋める", () => {
  // 本文は明細の外でも {{rate_pct}} と {{deliverable_ownership}} を差している。
  // 空のまま出すと「料率 ％」だけが残った紙になる。
  const context = {
    conditions: [{ id: 5, pricingModel: "revenue_rate",
                   deliverableOwnership: "contractor", ratePct: 8 }]
  };
  assert.deepEqual(suggestionsFor("inspection_certificate", context), {
    calc_method: "ROYALTY", deliverable_ownership: "受注者",
    reward_label: "利用許諾料", rate_pct: 8
  });
  assert.deepEqual(suggestionsFor("purchase_order", context), {
    SHOW_SIGN_SECTION: true, SHOW_ORDER_SIGN_SECTION: false,
    calc_method: "ROYALTY", deliverable_ownership: "受注者",
    reward_label: "利用許諾料", rate_pct: 8
  });
});

test("発注書の署名欄は、承諾署名欄だけを出すのが既定（条件が決まらなくても）", () => {
  // 両方の既定が「あり」だと、CSV で欄を空にしたまま作った発注書に
  // 発注者も署名する欄と受注者だけが署名する欄の両方が刷られる。
  assert.deepEqual(suggestionsFor("purchase_order", { conditions: [] }),
    { SHOW_SIGN_SECTION: true, SHOW_ORDER_SIGN_SECTION: false });
  assert.deepEqual(suggestionsFor("intl_purchase_order", { conditions: [] }),
    { SHOW_SIGN_SECTION: true, SHOW_ORDER_SIGN_SECTION: false });
  // 検収書の署名欄は金額が変わったときだけ（計算で決める）ので、ここでは触らない。
  assert.deepEqual(suggestionsFor("inspection_certificate", { conditions: [] }), {});
});

test("条件が複数なら見出しの料率は埋めない（行ごとに違う）", () => {
  assert.deepEqual(suggestionsFor("inspection_certificate", {
    conditions: [{ id: 5, pricingModel: "revenue_rate", ratePct: 8 },
                 { id: 6, pricingModel: "revenue_rate", ratePct: 5 }]
  }), {});
});

test("業績連動の条件は、定額が無くても明細の行にする", () => {
  // 報酬は売上が立ってから決まるが、「何を頼んだか」は発注書に書く。
  // 定額の無い条件を落としていたので、品目名も仕様も無い、金額 ¥0 の行だけが
  // 残る発注書になっていた。
  const lines = orderLinesFrom(ctx({ schedules: [], conditions: [
    { id: 1, name: "品質評価基準の策定および評価分析レポート作成業務",
      notes: "試作品の評価", flatAmount: null, pricingModel: "revenue_rate",
      deliverableOwnership: "contractor", taxCategory: "taxable" }
  ] })) as Array<Record<string, any>>;
  assert.equal(lines.length, 1);
  assert.equal(lines[0].item_name, "品質評価基準の策定および評価分析レポート作成業務");
  assert.equal(lines[0].spec, "試作品の評価");
  assert.equal(lines[0].amount_ex_tax, 0, "金額は売上が立つまで決まらない");
  assert.equal(lines[0].unit_price, 0);
  assert.equal(lines[0].calc_method, "ROYALTY");
  assert.equal(lines[0].reward_label, "利用許諾料", "本文はこちらを出す");
});

test("金額の決まっていない条件も、品目名は紙に出す", () => {
  // 定期課金・単価型・未設定の条件は定額を持たない。落とすと、人が選んだ条件が
  // 紙のどこにも出ないまま、金額 ¥0 の空行だけが残る。
  const lines = orderLinesFrom(ctx({ schedules: [], conditions: [
    { id: 1, name: "品質評価レポート作成業務", flatAmount: null,
      pricingModel: "subscription", taxCategory: "taxable" }
  ] })) as Array<Record<string, any>>;
  assert.equal(lines.length, 1);
  assert.equal(lines[0].item_name, "品質評価レポート作成業務");
  assert.equal(lines[0].amount_ex_tax, 0, "金額はフォームが「未入力」として出す");
  assert.equal(lines[0].calc_method, "SUBSCRIPTION");
});

test("単価建ての条件は 単価 × 個数 を金額にする", () => {
  const lines = orderLinesFrom(ctx({ schedules: [], conditions: [
    { id: 1, name: "自社製造・他社販売", flatAmount: null, unitAmount: 1650, quantity: 100,
      pricingModel: "unit_rate", taxCategory: "taxable" }
  ] })) as Array<Record<string, any>>;
  assert.equal(lines[0].unit_price, 1650);
  assert.equal(lines[0].quantity, 100);
  assert.equal(lines[0].amount_ex_tax, 165000);
});

test("手数料・経費の条件は品目に混ぜず、その他手数料・経費の行の種になる", () => {
  const conditions = [
    { id: 1, name: "翻訳", flatAmount: 100000, pricingModel: "fixed", taxCategory: "taxable", kind: "service" },
    { id: 2, name: "送料", flatAmount: 3000, pricingModel: "fixed", taxCategory: "taxable", kind: "fee" },
    { id: 3, name: "交通費", flatAmount: 12000, pricingModel: "fixed", taxCategory: "exempt", kind: "expense" }
  ];
  const seeds = seedLines("purchase_order", ctx({ schedules: [], conditions }));
  assert.deepEqual(seeds.items.map((r) => r.item_name), ["翻訳"], "品目は委託料だけ");
  assert.deepEqual(seeds.other_fees.map((r) => [r.condition_id, r.fee_name, r.amount]), [[2, "送料", 3000]]);
  assert.deepEqual(seeds.expenses.map((r) => [r.condition_id, r.expense_name, r.amount_inc_tax]), [[3, "交通費", 12000]]);
  // 予定明細があっても、手数料・経費の予定は品目に出さない。
  const withSchedules = orderLinesFrom(ctx({ conditions, schedules: [
    { id: 11, conditionId: 1, seq: 1, label: "納品", plannedAmount: 100000, dueOn: "2026-10-31" },
    { id: 12, conditionId: 2, seq: 1, label: "送料", plannedAmount: 3000, dueOn: "2026-10-31" }
  ] })) as Array<Record<string, any>>;
  assert.equal(withSchedules.length, 1);
  assert.equal(withSchedules[0].amount_ex_tax, 100000);
});

test("実績を選ばず条件を2本（委託料と実費）載せた検収書は、委託料が明細の行、実費は経費の表", () => {
  const conditions = [
    { id: 1, name: "9月 ジャッジ業務", flatAmount: 11818, pricingModel: "fixed", taxCategory: "taxable", kind: "service",
      termEnd: "2026-09-06" },
    { id: 2, name: "交通費", flatAmount: 334, pricingModel: "fixed", taxCategory: "exempt", kind: "expense" }
  ];
  const lines = deliveryLinesFrom(ctx({ events: [], conditions })) as Array<Record<string, any>>;
  assert.equal(lines.length, 1, "以前は条件が1本のときしか行を作らず、単票の枝に落ちていた");
  assert.equal(lines[0].item_name, "9月 ジャッジ業務");
  assert.equal(lines[0].amount_ex_tax, 11818);
  assert.equal(lines[0].delivery_date, "2026-09-06");
  const seeds = seedLines("inspection_certificate", ctx({ events: [], conditions }));
  assert.equal(seeds.delivery_line_items.length, 1);
  assert.deepEqual(seeds.expenses.map((r) => [r.expense_name, r.amount_inc_tax]), [["交通費", 334]]);
  // 行があるので消費税と検収金額も計算される（単票の枝では空だった）。
  const c = buildTemplateContext("inspection_certificate", ctx({ events: [], conditions }),
    { delivery_line_items: seeds.delivery_line_items, expenses: seeds.expenses });
  assert.equal(c.deliveredAmountStr, "11,818");
  assert.equal(c.taxAmountStr, "1,182");
  assert.equal(c.totalAmountStr, "13,000");
  assert.equal(c.grandTotalPayableStr, "13,334", "経費は税込のまま足す");
});

test("委託料が2本なら2行。定額の無い条件は行にしない", () => {
  const lines = deliveryLinesFrom(ctx({ events: [], conditions: [
    { id: 1, name: "第1回", flatAmount: 100000, pricingModel: "fixed", taxCategory: "taxable", kind: "service" },
    { id: 2, name: "第2回", flatAmount: 180000, pricingModel: "fixed", taxCategory: "taxable", kind: "service" },
    { id: 3, name: "未定", flatAmount: null, pricingModel: "none", taxCategory: "taxable", kind: "service" }
  ] })) as Array<Record<string, any>>;
  assert.deepEqual(lines.map((l) => [l.item_name, l.amount_ex_tax]), [["第1回", 100000], ["第2回", 180000]]);
});

test("検収書の行：成果物名が既定（空か仕様の先頭行）なら、白い欄は条件の件名だけ、仕様は先頭行から全文を灰色の行へ", () => {
  const spec = "イベント名：氷星杯　日時：2026/9/13(日) 12:00〜\n●審判業務（判定業務、記録）\n\n●競技イベント遂行業務（進行管理）";
  const [line] = deliveryLinesFrom(ctx({ conditions: [condition({ spec })], condition: condition({ spec }) })) as Array<Record<string, any>>;
  assert.equal(line.spec, spec, "古いひな形が読む spec はそのまま");
  assert.equal(line.spec_head, "", "白い欄に仕様のまとめは出さない");
  assert.equal(line.spec_body, "イベント名：氷星杯　日時：2026/9/13(日) 12:00〜\n●審判業務（判定業務、記録）\n●競技イベント遂行業務（進行管理）");
  assert.equal(line.has_spec_body, true);
  // 成果物名が仕様の先頭行そのもの（実績入力の既定）でも同じ。品目名は条件の件名
  const [dflt] = deliveryLinesFrom(ctx({ events: [{ ...ctx().events[0], deliverable: "イベント名：氷星杯　日時：2026/9/13(日) 12:00〜" }],
                                          conditions: [condition({ spec })], condition: condition({ spec }) })) as Array<Record<string, any>>;
  assert.equal(dflt.item_name, condition({ spec }).name);
  assert.equal(dflt.spec_head, "");
  assert.match(dflt.spec_body, /^イベント名：氷星杯/);
  // 成果物名を手で付けた実績（分納の成果物）は、その名前＋仕様の見出し＋残り
  const [typed] = deliveryLinesFrom(ctx({ events: [{ ...ctx().events[0], deliverable: "第2回納品分" }],
                                           conditions: [condition({ spec })], condition: condition({ spec }) })) as Array<Record<string, any>>;
  assert.equal(typed.item_name, "第2回納品分");
  assert.equal(typed.spec_head, "イベント名：氷星杯　日時：2026/9/13(日) 12:00〜");
  assert.equal(typed.spec_body, "●審判業務（判定業務、記録）\n●競技イベント遂行業務（進行管理）");
  // 実績を選ばないときの行も白い欄は件名だけ
  const [fromCondition] = deliveryLinesFrom(ctx({ events: [], conditions: [condition({ spec })] })) as Array<Record<string, any>>;
  assert.equal(fromCondition.spec_head, "");
  assert.equal(fromCondition.has_spec_body, true);
});

test("仕様が1行なら残りは無し。先頭が箇条書きならまとめにせず全文を下へ。空なら両方空", () => {
  assert.deepEqual(splitSpec("カラーイラスト1点（表紙用）"),
    { spec_head: "カラーイラスト1点（表紙用）", spec_body: "", has_spec_body: false });
  assert.deepEqual(splitSpec("●審判業務\n●遂行業務"),
    { spec_head: "", spec_body: "●審判業務\n●遂行業務", has_spec_body: true });
  assert.deepEqual(splitSpec("  \n"), { spec_head: "", spec_body: "", has_spec_body: false });
  assert.deepEqual(splitSpec("a\r\nb"), { spec_head: "a", spec_body: "b", has_spec_body: true });
});

test("画面で直した明細の仕様からも、まとめと残りを出し直す（種の値を引きずらない）", () => {
  const c = buildTemplateContext("inspection_certificate", ctx(), {
    delivery_line_items: [{ item_name: "翻訳", spec: "納品物：訳文一式\n●英訳\n●校正", spec_head: "古いまとめ",
                            amount_ex_tax: 1000, inspected_amount_ex_tax: 1000, tax_category: "taxable" }]
  }) as Record<string, any>;
  const [line] = c.delivery_line_items;
  assert.equal(line.spec_head, "", "白い欄は品目名だけ");
  assert.equal(line.spec_body, "納品物：訳文一式\n●英訳\n●校正", "仕様は全文を灰色の行へ");
  assert.equal(line.has_spec_body, true);
});

test("発注書の経費合計：金額（税込）の欄が空文字で amount にだけ額がある行も足す", () => {
  const c = buildTemplateContext("purchase_order", ctx({ schedules: [] }), {
    expenses: [
      { expense_name: "交通費", amount_inc_tax: "", amount: "502" },
      { expense_name: "交通費", amount_inc_tax: "502" },
      { expense_name: "宿泊費", amount_inc_tax: "¥1,000" }
    ]
  }) as Record<string, any>;
  assert.equal(c.expensesTotalIncTax, 2004);
  assert.equal(c.expensesTotalIncTaxStr, "2,004");
});

// ---------------------------------------------------------------------------
// 納期（A-041）
//
// 納期と契約期間の終了日は別物。業務委託では同じ日になることが多いので
// 気づかれなかったが、許諾の条件では term_end は許諾期間の終わりであって
// 納期ではない。紙の「納期」は条件の納期を先に見る。
// ---------------------------------------------------------------------------

test("発注書の納期は、条件の納期を先に見る", () => {
  const [line] = orderLinesFrom(ctx({ schedules: [], conditions: [
    condition({ deliveryDue: "2026-11-30", termEnd: "2027-03-31" })
  ] }));
  assert.equal(line?.delivery_date, "2026-11-30");
});

test("納期が空なら契約期間の終了日に落ちる（置き場が無かったころの紙）", () => {
  const [line] = orderLinesFrom(ctx({ schedules: [], conditions: [
    condition({ deliveryDue: null, termEnd: "2027-03-31" })
  ] }));
  assert.equal(line?.delivery_date, "2027-03-31");
});

// ---- 発注書：1 ページ目の概要と利用許諾条件（A-048） ------------------------

test("発注書：明細の件数・契約種別・帰属先・支払条件を 1 行にまとめる", () => {
  const c = buildTemplateContext("purchase_order",
    ctx({ conditions: [condition({ paymentTerms: "月末締め翌月末払い", deliverableOwnership: "contractor" })],
          condition: condition({ paymentTerms: "月末締め翌月末払い" }), events: [] }),
    { items: [{ item_name: "表紙", amount_ex_tax: 10000, payment_terms: "請負", deliverable_ownership: "受注者" },
              { item_name: "挿絵", amount_ex_tax: 20000, payment_terms: "請負", deliverable_ownership: "発注者" }],
      other_fees: [{ fee_name: "変換", amount: 500 }],
      expenses: [{ expense_name: "交通費", amount_inc_tax: 1000 }, { expense_name: "書籍", amount_inc_tax: 2000 }] });
  assert.equal(c.items_count, 2);
  assert.equal(c.other_fees_count, 1);
  assert.equal(c.expenses_count, 2);
  assert.equal(c.contract_form_summary, "請負");
  assert.equal(c.ownership_summary, "発注者・受注者（明細参照）");
  assert.equal(c.has_contractor_owned, true);
  assert.equal(c.payment_terms_summary, "月末締め翌月末払い");
  // 受注者帰属なのに許諾条件が無い → 「別途定める」の印。
  assert.equal(c.license_terms_missing, true);
  assert.deepEqual(c.license_terms, []);
});

test("発注書：利用許諾条件は許諾料の扱いで料率・額の欄を出し分ける", () => {
  const c = buildTemplateContext("purchase_order",
    ctx({ events: [],
          licenseTerms: [
            { usageType: "pub_print", pricingModel: "revenue_rate", ratePct: 8, mgAmount: 100000, agAmount: null,
              currency: "JPY", termStart: "2026-10-01", termEnd: "2029-09-30", regions: ["日本"], languages: ["日本語"],
              licenseFeeBasis: "separate", conditionNo: "CL-1", exclusivity: "exclusive" },
            { usageType: "pub_digital", pricingModel: "revenue_rate", ratePct: 0, mgAmount: null, agAmount: null,
              currency: "JPY", termStart: null, termEnd: null, regions: [], languages: [],
              licenseFeeBasis: "included", conditionNo: "CL-2" },
            { usageType: "in_house", pricingModel: "revenue_rate", ratePct: 0, mgAmount: 5, agAmount: null,
              currency: "JPY", termStart: "2026-10-01", termEnd: null, regions: [], languages: ["英語"],
              licenseFeeBasis: "free", conditionNo: "CL-3" }
          ] }),
    { items: [{ item_name: "設定画", amount_ex_tax: 10000, deliverable_ownership: "受注者" }] });
  // 並びは利用形態の定義順（自社製造・自社販売 → 出版（紙） → 出版（電子））。
  const rows = c.license_terms as Array<Record<string, string>>;
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[1], { usage: "出版（紙）（独占）", fee: "8 %", guarantee: "MG ¥ 100,000",
                              term: "2026/10/01 〜 2029/09/30", scope: "日本 ／ 日本語", condition_no: "CL-1",
                              covers: "", note: "", contract: "", credit: "", fee_basis: "separate", fee_kind: "royalty" });
  assert.equal(rows[2].fee, "利用許諾料は業務委託報酬に含む");
  assert.equal(rows[2].fee_basis, "included", "発注書の品目の権利の帰属に「報酬に利用許諾の対価を含む」を添える材料");
  assert.equal(rows[0].fee_basis, "free");
  assert.equal(rows[2].guarantee, "—");
  assert.equal(rows[2].term, "期間の定めなし");
  assert.equal(rows[2].scope, "全世界 ／ 全言語");
  assert.equal(rows[0].fee, "無償");
  // 一括＋ロイヤリティ（別建て）：料率の条件に一括の額を定額の列で持つ。
  const both = buildTemplateContext("purchase_order", ctx({ events: [], licenseTerms: [
    { usageType: "pub_print", pricingModel: "revenue_rate", ratePct: 8, flatAmount: 300000, currency: "JPY",
      licenseFeeBasis: "separate", conditionNo: "CL-4" }] }), { items: [] }).license_terms as Array<Record<string, string>>;
  assert.match(both[0].fee, /^8 %＋一括 ¥ ?300,000$/);
  assert.equal(both[0].fee_kind, "lump_royalty");
  assert.equal(rows[0].guarantee, "—", "含む・無償のときは MG/AG を出さない");
  assert.equal(rows[0].term, "2026/10/01 〜 （定めなし）");
  assert.equal(c.license_terms_missing, false);
  assert.equal(c.ownership_summary, "受注者");
});

test("発注書：発注者帰属だけなら許諾条件の印は立たない", () => {
  const c = buildTemplateContext("purchase_order", ctx({ events: [] }),
    { items: [{ item_name: "表紙", amount_ex_tax: 10000, deliverable_ownership: "発注者" }] });
  assert.equal(c.has_contractor_owned, false);
  assert.equal(c.license_terms_missing, false);
  assert.equal(c.ownership_summary, "発注者");
});

test("発注書：納期・支払期日のまとめは日本語の日付にする", () => {
  assert.equal(summarizeDates("2026-10-31"), "2026年10月31日");
  assert.equal(summarizeDates("2026-10-31 〜 2026-11-30 (明細参照)"), "2026年10月31日 〜 2026年11月30日（明細参照）");
  assert.equal(summarizeDates(""), "");
  const c = buildTemplateContext("purchase_order", ctx({ events: [] }),
    { items: [{ item_name: "a", amount_ex_tax: 1, delivery_date: "2026-10-31", payment_date: "2026-12-31" },
              { item_name: "b", amount_ex_tax: 1, delivery_date: "2026-11-30", payment_date: "2026-12-31" }] });
  assert.equal(c.delivery_summary, "2026年10月31日 〜 2026年11月30日（明細参照）");
  assert.equal(c.payment_summary, "2026年12月31日");
});

test("発注書：利用許諾条件の行は利用形態の定義順に並ぶ", () => {
  const c = buildTemplateContext("purchase_order",
    ctx({ events: [], licenseTerms: [
      { id: 3, usageType: "pub_print", pricingModel: "revenue_rate", ratePct: 8, currency: "JPY", licenseFeeBasis: "separate" },
      { id: 1, usageType: "in_house", pricingModel: "revenue_rate", ratePct: 2, currency: "JPY", licenseFeeBasis: "separate" },
      { id: 2, usageType: "sublicense", pricingModel: "revenue_rate", ratePct: 50, currency: "JPY", licenseFeeBasis: "separate" }
    ] }),
    { items: [{ item_name: "x", amount_ex_tax: 1, deliverable_ownership: "受注者" }] });
  assert.deepEqual((c.license_terms as Array<{ usage: string }>).map((r) => r.usage),
    ["自社製造・自社販売（独占性 未設定）", "再許諾（独占性 未設定）", "出版（紙）（独占性 未設定）"]);
});

// ---- 海外版の発注書（英語の値） ----------------------------------------------

test("海外版：日付・帰属先・契約種別・源泉・通貨が英語で出る", () => {
  assert.equal(summarizeDates("2026-10-31", "en"), "October 31, 2026");
  assert.equal(summarizeDates("2026-10-31 – 2026-11-30 (see details)", "en"),
    "October 31, 2026 – November 30, 2026 (see details)");
  const c = buildTemplateContext("intl_purchase_order",
    ctx({ events: [], condition: condition({ currency: "USD", counterparty: { withholding: true } }) }),
    { items: [{ item_name: "a", amount_ex_tax: 10, delivery_date: "2026-10-31", payment_terms: "請負", deliverable_ownership: "受注者" },
              { item_name: "b", amount_ex_tax: 20, delivery_date: "2026-11-30", payment_terms: "請負", deliverable_ownership: "発注者" }] });
  assert.equal(c.delivery_summary, "October 31, 2026 – November 30, 2026 (see details)");
  assert.equal(c.contract_form_summary, "Contract for Work");
  assert.equal(c.ownership_summary, "Purchaser / Contractor (see details)");
  assert.equal(c.withholding_label, "Applicable");
  assert.equal(c.currency_code, "USD");
  assert.equal(c.license_terms_missing, true);
});

test("海外版：利用許諾条件の行は英語（含む＝included、無償＝Royalty-free、通貨コード付き）", () => {
  const c = buildTemplateContext("intl_purchase_order",
    ctx({ events: [], licenseTerms: [
      { usageType: "pub_print", pricingModel: "revenue_rate", ratePct: 8, mgAmount: 100000, currency: "JPY",
        termStart: "2026-10-01", termEnd: "2029-09-30", regions: ["日本"], languages: ["日本語"], licenseFeeBasis: "separate", exclusivity: "exclusive" },
      { usageType: "pub_digital", pricingModel: "revenue_rate", ratePct: 0, currency: "JPY", licenseFeeBasis: "included" },
      { usageType: "in_house", pricingModel: "fixed", flatAmount: 1234.5, currency: "USD", licenseFeeBasis: "separate", termStart: "2026-10-01" }
    ] }),
    { items: [{ item_name: "x", amount_ex_tax: 1, deliverable_ownership: "受注者" }] });
  const rows = c.license_terms as Array<Record<string, string>>;
  assert.equal(rows[0].usage, "In-house manufacture & sale (exclusivity not set)");
  assert.equal(rows[0].fee, "USD 1,234.50");
  assert.equal(rows[0].term, "2026/10/01 – (no end date)");
  assert.equal(rows[0].scope, "Worldwide / All languages");
  assert.equal(rows[1].usage, "Print publishing (exclusive)");
  assert.equal(rows[1].guarantee, "MG JPY 100,000");
  assert.equal(rows[1].scope, "日本 / 日本語");
  assert.equal(rows[2].fee, "License fee included in the service fee");
  assert.equal(rows[2].term, "No fixed term");
});

test("海外版：行の契約種別も英語で刷る（英語で書いてあればそのまま）", () => {
  const c = buildTemplateContext("intl_purchase_order", ctx({ events: [] }),
    { items: [{ item_name: "a", amount_ex_tax: 1, payment_terms: "請負" },
              { item_name: "b", amount_ex_tax: 1, payment_terms: "Service Agreement" }] });
  const items = c.items as Array<Record<string, unknown>>;
  assert.equal(items[0].payment_terms, "Contract for Work");
  assert.equal(items[1].payment_terms, "Service Agreement");
  assert.equal(c.contract_form_summary, "Contract for Work / Service Agreement");
});

test("海外版：種の行の契約種別は英語で入る（編集欄にも英語で出る）", () => {
  const seeds = seedLines("intl_purchase_order",
    ctx({ events: [], conditions: [condition({ contractForm: "請負" })], condition: condition({ contractForm: "請負" }) }));
  assert.equal(seeds.items[0].payment_terms, "Contract for Work");
  const ja = seedLines("purchase_order",
    ctx({ events: [], conditions: [condition({ contractForm: "請負" })], condition: condition({ contractForm: "請負" }) }));
  assert.equal(ja.items[0].payment_terms, "請負");
});

test("海外版：自社の英語表記があれば From（Purchaser）をそれで置き換える。無ければ触らない", () => {
  const company = { name: "株式会社サンプル", address: "東京都", rep: "代表取締役 山田", tel: "03-0000-0000",
                    nameEn: "Sample Inc.", addressEn: "1-2 Kanda, Tokyo, Japan", repEn: "Representative Director: Taro Yamada", telIntl: "+81-3-0000-0000" };
  const c = buildTemplateContext("intl_purchase_order", ctx({ events: [], company }), { items: [{ item_name: "a", amount_ex_tax: 1 }] });
  assert.equal(c.PARTY_A_NAME, "Sample Inc.");
  assert.equal(c.PARTY_A_ADDRESS, "1-2 Kanda, Tokyo, Japan");
  assert.equal(c.PARTY_A_REP, "Representative Director: Taro Yamada");
  assert.equal(c.COMPANY_TEL, "+81-3-0000-0000");
  const bare = buildTemplateContext("intl_purchase_order", ctx({ events: [], company: { name: "株式会社サンプル" } }),
    { items: [{ item_name: "a", amount_ex_tax: 1 }] });
  assert.equal("PARTY_A_NAME" in bare, false, "英語表記が空なら束縛の日本語がそのまま残る");
  const ja = buildTemplateContext("purchase_order", ctx({ events: [], company }), { items: [{ item_name: "a", amount_ex_tax: 1 }] });
  assert.equal("PARTY_A_NAME" in ja, false, "国内版は英語表記を使わない");
});

test("海外版：担当者の英語表記があれば From の担当（部署・氏名）をそれで置き換える", () => {
  const owner = { name: "山田 太郎", department: "海外事業部", nameEn: "Taro Yamada", departmentEn: "Overseas Business Dept." };
  const c = buildTemplateContext("intl_purchase_order", ctx({ events: [], owner }), { items: [{ item_name: "a", amount_ex_tax: 1 }] });
  assert.equal(c.STAFF_NAME, "Taro Yamada");
  assert.equal(c.STAFF_DEPARTMENT, "Overseas Business Dept.");
  const bare = buildTemplateContext("intl_purchase_order", ctx({ events: [], owner: { name: "山田 太郎" } }), { items: [{ item_name: "a", amount_ex_tax: 1 }] });
  assert.equal("STAFF_NAME" in bare, false);
  const ja = buildTemplateContext("purchase_order", ctx({ events: [], owner }), { items: [{ item_name: "a", amount_ex_tax: 1 }] });
  assert.equal("STAFF_NAME" in ja, false);
});

test("海外版：担当者と自社の電話は国際表記（+81）に直して出す。国内版はそのまま", () => {
  const owner = { name: "山田", phone: "03-6811-0730" };
  const company = { name: "株式会社サンプル", tel: "03-0000-0000" };
  const c = buildTemplateContext("intl_purchase_order", ctx({ events: [], owner, company }), { items: [{ item_name: "a", amount_ex_tax: 1 }] });
  assert.equal(c.STAFF_PHONE, "+81-3-6811-0730");
  assert.equal(c.COMPANY_TEL, "+81-3-0000-0000");
  const withIntl = buildTemplateContext("intl_purchase_order",
    ctx({ events: [], owner: { name: "山田", phone: "+1 212 555 0100" }, company: { ...company, telIntl: "+81-3-9999-9999" } }),
    { items: [{ item_name: "a", amount_ex_tax: 1 }] });
  assert.equal(withIntl.STAFF_PHONE, "+1-212-555-0100");
  assert.equal(withIntl.COMPANY_TEL, "+81-3-9999-9999", "国際表記の欄があればそちらが勝つ");
  const ja = buildTemplateContext("purchase_order", ctx({ events: [], owner, company }), { items: [{ item_name: "a", amount_ex_tax: 1 }] });
  assert.equal("STAFF_PHONE" in ja, false);
});

test("海外版：自社・担当者の英語表記が無ければ決める前に警告する（入っていれば出さない）", () => {
  const none = templateWarnings("intl_purchase_order",
    ctx({ company: { name: "株式会社サンプル" }, owner: { name: "山田 太郎", department: "海外事業部" } }));
  assert.equal(none.length, 2);
  assert.equal(none[0].kind, "company");
  assert.match(none[0].message, /会社名（英語）・住所（英語）・代表者（英語）/);
  assert.equal(none[1].kind, "staff");
  assert.match(none[1].message, /氏名（英語）・部門（英語）/);
  const filled = templateWarnings("intl_purchase_order",
    ctx({ company: { nameEn: "Sample Inc.", addressEn: "Tokyo", repEn: "CEO: T. Yamada" },
          owner: { name: "Patrick Flanagan", department: "Overseas", nameEn: null, departmentEn: null } }));
  assert.equal(filled.length, 0, "英語で登録してある担当者には出さない");
  assert.equal(templateWarnings("purchase_order", ctx({ company: { name: "株式会社サンプル" } })).length, 0);
});

// ---- 海外用の検収書（Acceptance Certificate）：税込・内税 --------------------------

test("海外用の検収書は税を上乗せしない（条件が課税でも税率 0、金額は税込の総額）", () => {
  const c = buildTemplateContext("intl_inspection_certificate",
    ctx({ condition: condition({ currency: "USD", counterparty: { withholding: true } }) }),
    { other_fees: [{ fee_name: "Rush fee", amount_ex_tax: 20000 }],
      expenses: [{ expense_name: "Courier", amount_inc_tax: 3000 }] });
  assert.equal(c.taxRate, 0);
  assert.equal(c.taxAmountStr, "0");
  assert.equal(c.combinedTaxStr, "0");
  assert.equal(c.grandTotalPayable, 280000 + 20000 + 3000);
  assert.equal(c.currency_code, "USD");
  assert.equal(c.withholding_label, "Applicable");
  assert.equal(c.summaryPaymentDate, "2026-09-30", "納品日 8/31 の翌月末");
  assert.equal(c.acceptanceDate, "2026-08-31");
});

test("税込（海外・内税）の条件は、国内の検収書でも消費税を足さない", () => {
  const c = buildTemplateContext("inspection_certificate",
    ctx({ conditions: [condition({ taxCategory: "included" })], condition: condition({ taxCategory: "included" }) }), {});
  assert.equal(c.taxRate, 0);
  assert.equal(c.totalAmountStr, "280,000");
});

test("国内の検収書の計算は変わらない（課税 10%）", () => {
  const c = buildTemplateContext("inspection_certificate", ctx(), {});
  assert.equal(c.taxRate, 10);
  assert.equal(c.grandTotalPayable, 308000);
  assert.equal(c.currency_code, undefined);
});

test("海外用の検収書は検収書として明細の欄を持つ", () => {
  assert.deepEqual(lineFieldsFor("intl_inspection_certificate"), ["delivery_line_items", "other_fees", "expenses"]);
});

// ---- 非居住者の源泉の税率（A-057）------------------------------------------

test("源泉の欄の税率：非居住者は 20.42%、条約の書類が支払日までにあれば条約の税率", async () => {
  const { withholdingRateTextEn } = await import("./template-context.js");
  const nr = { withholding: true, residency: "non_resident", residenceCountry: "United Kingdom" };
  assert.equal(withholdingRateTextEn(nr, "2026-10-31"), "20.42% (Japanese domestic rate for non-residents)");
  assert.match(withholdingRateTextEn({ ...nr, treatyRatePct: 10 }, "2026-10-31"),
    /^20\.42% \(Japanese domestic rate\); 10% under the Japan–United Kingdom tax treaty if/);
  assert.match(withholdingRateTextEn({ ...nr, treatyRatePct: 0, treatyDocsReceivedOn: "2026-10-01" }, "2026-10-31"),
    /^0% under the Japan–United Kingdom tax treaty \(treaty application form and certificate of residence received\)/);
  assert.equal(withholdingRateTextEn({ ...nr, withholding: false }, "2026-10-31"), "", "源泉なしなら出さない");
  assert.equal(withholdingRateTextEn({ withholding: true, residency: "resident" }), "", "居住者は従来の案内");
});

test("海外発注書・Acceptance Certificate に源泉の税率の文が入る", () => {
  const cp = { withholding: true, residency: "non_resident", treatyRatePct: 10, treatyDocsReceivedOn: "2026-08-01" };
  const po = buildTemplateContext("intl_purchase_order",
    ctx({ events: [], condition: condition({ currency: "USD", counterparty: cp }) }),
    { items: [{ item_name: "a", amount_ex_tax: 10, payment_date: "2026-10-31" }] });
  assert.match(String(po.withholding_rate_text), /^10% under the applicable tax treaty/);
  const ac = buildTemplateContext("intl_inspection_certificate",
    ctx({ condition: condition({ currency: "USD", counterparty: cp }) }), {});
  assert.match(String(ac.withholding_rate_text), /^10% under/);
});

// ---- 条件書の基本契約名 ----------------------------------------------------

test("条件書の基本契約名は、束縛で決まった値（選んだ基本契約）が前回覚えた手入力に勝つ", async () => {
  const { LICENSE_TERMS_KEY } = await import("./license-terms.js");
  const context = ctx({
    conditions: [], condition: null,
    masterAgreement: { datedTitle: "2024年4月1日付利用許諾基本契約", no: "AG-2024-0001" }
  });
  // 束縛は from: masterAgreement.datedTitle を解決済み。手入力には前回の文書で
  // 覚えた「ライセンス基本契約書」が残っている。
  const c = buildTemplateContext(LICENSE_TERMS_KEY, context,
    { "基本契約名": "ライセンス基本契約書" },
    { "基本契約名": "2024年4月1日付利用許諾基本契約" });
  assert.equal(c.masterAgreement, "2024年4月1日付利用許諾基本契約");
  // 束縛に無い名前（手入力だけの欄）は従来どおり手入力が通る。
  const d = buildTemplateContext(LICENSE_TERMS_KEY, context,
    { "対象製品予定名": "ケダモノオペラ（仮）" }, { "基本契約名": "2024年4月1日付利用許諾基本契約" });
  assert.equal(d.productName, "ケダモノオペラ（仮）");
});

test("画面で直した明細の発注番号は、いまの文脈で出し直す（打った番号 → 選んだ番号 → 条件の控え）", () => {
  const manualRows = [{ item_name: "デザイン制作", condition_id: 1, order_no: null, quantity: 1,
                        inspected_amount_ex_tax: 400000, inspection_status: "now" }];
  // 条件に控えた外部の番号。
  const a = buildTemplateContext("inspection_certificate",
    ctx({ conditions: [condition({ id: 1, orderNo: "EXT-2025-0001" })], related: [], events: [] }),
    { delivery_line_items: manualRows });
  assert.equal((a.delivery_line_items as Array<Record<string, unknown>>)[0].order_no, "EXT-2025-0001");
  // 文書の画面で選んだ番号。
  const b = buildTemplateContext("inspection_certificate",
    ctx({ conditions: [condition({ id: 1, orderNo: "EXT-2025-0001" })], related: [], events: [], parentPoNo: "ARC-PO-2026-0100" } as any),
    { delivery_line_items: manualRows });
  assert.equal((b.delivery_line_items as Array<Record<string, unknown>>)[0].order_no, "ARC-PO-2026-0100");
  // 見出しの発注番号の欄に打った番号は最優先。
  const c = buildTemplateContext("inspection_certificate",
    ctx({ conditions: [condition({ id: 1, orderNo: "EXT-2025-0001" })], related: [], events: [] }),
    { delivery_line_items: manualRows, parent_po_number: "TYPED-1" });
  assert.equal((c.delivery_line_items as Array<Record<string, unknown>>)[0].order_no, "TYPED-1");
  // 条件の無い手で足した行は触らない。
  const d = buildTemplateContext("inspection_certificate", ctx({ related: [], events: [] }),
    { delivery_line_items: [{ item_name: "追加", order_no: "KEEP", inspected_amount_ex_tax: 1000, inspection_status: "now" }] });
  assert.equal((d.delivery_line_items as Array<Record<string, unknown>>)[0].order_no, "KEEP");
});

test("保存した明細行の役務提供期間が空なら、いまの実績（同じ条件）から埋める。納品日は実績が正（A-119）。人が入れた期間は触らない", () => {
  const c = buildTemplateContext("inspection_certificate", ctx({
    conditions: [condition({ termStart: "2026-10-17", termEnd: "2026-10-18" })],
    events: [{ id: 9, conditionId: 1, occurredOn: "2026-10-18", amount: 116000, serviceFrom: "2026-10-17", serviceTo: "2026-10-18" }]
  }), {
    delivery_line_items: [
      { condition_id: 1, item_name: "場内アナウンス", spec: "x", amount_ex_tax: 116000, inspected_amount_ex_tax: 116000, tax_category: "taxable",
        term_start: null, term_end: null, delivery_date: "" }
    ]
  }) as Record<string, any>;
  const [line] = c.delivery_line_items;
  assert.equal(line.term_start, "2026-10-17");
  assert.equal(line.term_end, "2026-10-18");
  assert.equal(line.delivery_date, "2026-10-18");
  const typed = buildTemplateContext("inspection_certificate", ctx({
    events: [{ id: 9, conditionId: 1, occurredOn: "2026-10-18", amount: 116000, serviceFrom: "2026-10-17", serviceTo: "2026-10-18" }]
  }), {
    delivery_line_items: [{ condition_id: 1, item_name: "x", spec: "x", amount_ex_tax: 1, inspected_amount_ex_tax: 1, tax_category: "taxable",
                            term_start: "2026-09-01", term_end: "2026-09-30" }]
  }) as Record<string, any>;
  assert.equal(typed.delivery_line_items[0].term_start, "2026-09-01", "人が入れた期間はそのまま");
});

test("実績に役務提供期間が無ければ、条件の契約期間（両端あるとき）を行の期間にする", () => {
  const [line] = deliveryLinesFrom(ctx({ conditions: [condition({ termStart: "2026-10-17", termEnd: "2026-10-18" })] })) as Array<Record<string, any>>;
  assert.equal(line.term_start, "2026-10-17");
  assert.equal(line.term_end, "2026-10-18");
  const [open] = deliveryLinesFrom(ctx({ conditions: [condition({ termStart: "2026-10-17", termEnd: null })] })) as Array<Record<string, any>>;
  assert.equal(open.term_start, null, "片方だけなら出さない（納品日で出る）");
});

test("発注書：保証利用許諾料に代える（A-075）。利用許諾条件の表に対象の行・対象外、特約の既定文", () => {
  const licenseTerms = [
    // 初版の利用許諾料は委託報酬として払う（A-077）。紙の 1 本が初版の算定の基礎（見込み）を持つ。AG・MG は無い。
    { id: 13, usageType: "pub_print", pricingModel: "revenue_rate", ratePct: 10, mgAmount: null, agAmount: null,
      firstEditionPrice: 1000, firstEditionCopies: 3000, firstEditionRatePct: 10, confirmWithinDays: 45,
      currency: "JPY", termStart: "2026-10-23", termEnd: null, regions: ["日本"], languages: ["日本語"],
      licenseFeeBasis: "in_lieu", conditionNo: "CL-13", exclusivity: "non_exclusive",
      royaltyExemptFirstCopies: null, royaltyExemptLaterPct: 1, covers: [11, 12], coverNames: ["原稿", "イラスト"],
      // 利用許諾条件は出版基本契約の個別契約（業務委託の基本契約とは別）。
      agreementNo: "AGR-2026-0088", agreementTitle: "出版基本契約",
      // クレジット表記は作品から引用（文脈は文書の日付時点の表記を解いて渡す）。
      creditNotice: "© 2026 山田太郎／イラスト：山田太郎", creditFromWork: true,
      // 構成要素（A-078）：原稿のパート（コアロジック）。再許諾は可（都度合意）。
      partName: "原稿", partRole: "core", sublicensable: true, sublicenseConsent: "required",
      // 併せて出す条件書（A-080）：出版等利用許諾条件書の下書きがある。
      companionTemplateKey: "pub_license_terms_v3" },
    { id: 14, usageType: "pub_digital", pricingModel: "revenue_rate", ratePct: 15, mgAmount: null, agAmount: null,
      currency: "JPY", termStart: "2026-10-23", termEnd: null, regions: [], languages: [],
      licenseFeeBasis: "in_lieu", conditionNo: "CL-14", exclusivity: "non_exclusive",
      royaltyExemptFirstCopies: null, royaltyExemptLaterPct: 1, covers: [11, 12], coverNames: ["原稿", "イラスト"] }
  ];
  const conditions = [
    { id: 11, kind: "service", name: "原稿", flatAmount: 250000, unitAmount: 250000, quantity: 1, deliverableOwnership: "contractor",
      pricingModel: "unit_rate", rewardLabel: "初版利用許諾料", taxCategory: "taxable" },
    { id: 12, kind: "service", name: "イラスト", flatAmount: 50000, unitAmount: 50000, quantity: 1, deliverableOwnership: "contractor",
      pricingModel: "unit_rate", rewardLabel: "初版利用許諾料", taxCategory: "taxable" }
  ];
  const context = { conditions, licenseTerms, events: [],
                    schedules: [{ id: 1, conditionId: 11, seq: 1, plannedAmount: 250000, dueOn: "2026-11-30", payOn: "2026-12-25" },
                                { id: 2, conditionId: 12, seq: 1, plannedAmount: 50000, dueOn: "2026-11-30", payOn: "2026-12-25" }] };
  const c = buildTemplateContext("purchase_order", context, {});
  const items = c.items as Array<Record<string, unknown>>;
  assert.equal(items.length, 2);
  assert.equal(items[0].reward_label, "初版利用許諾料", "条件の報酬名の上書きが行に出る");
  assert.equal(items[0].provisional, true, "対象の行は仮計算の印");
  assert.equal(items[0].payment_date, "2026-12-25");
  assert.equal(c.provisional_note, "「仮計算額」と記した行の制作報酬は、見込みの額で確定し、減額しません。初版の利用許諾料が上回ったときは、その差額を利用許諾料として初版の計算書で支払います。");
  const rows = c.license_terms as Array<Record<string, string>>;
  assert.equal(rows.length, 2);
  assert.equal(rows[0].usage, "原稿（コアロジック）｜出版（紙）（非独占）", "パートがあれば利用形態の前に添える");
  assert.equal(rows[0].fee, "10 %（初版は制作報酬に充当）");
  assert.equal(rows[0].guarantee, "—", "AG・MG は持たない");
  assert.equal(rows[0].covers, "対象：No.1 原稿、No.2 イラスト");
  assert.equal(rows[0].note, "初版は明細の制作報酬に充当し、上回った差額を初版の計算書で支払う／2版以降は発行部数の1%を非加算／再許諾：可（都度合意）", "対象が 2 行なので「制作報酬」");
  assert.equal(rows[0].contract, "AGR-2026-0088 出版基本契約 の個別契約");
  assert.equal(rows[0].credit, "© 2026 山田太郎／イラスト：山田太郎");
  assert.equal(rows[1].guarantee, "—"); assert.equal(rows[1].note, "配信開始から適用");
  assert.equal(rows[1].contract, "", "契約に載っていない行は空");
  assert.equal(c.license_credit_notice, "© 2026 山田太郎／イラスト：山田太郎", "表の下のクレジット表記（全部同じなら 1 行）");

  const s = suggestionsFor("purchase_order", context) as Record<string, string>;
  assert.match(s.SPECIAL_TERMS, /原稿およびイラストの制作/);
  assert.match(s.SPECIAL_TERMS, /受注者の事前の書面による同意を得て行い/);
  assert.match(s.SPECIAL_TERMS, /併せて締結する出版等利用許諾条件書/);
  assert.match(s.SPECIAL_TERMS, /6\. 発注者は、成果物を利用するに際し、次のクレジット表記を行う。[^\n]*\n　© 2026 山田太郎／イラスト：山田太郎/);
  assert.match(s.SPECIAL_TERMS, /出版基本契約（AGR-2026-0088 出版基本契約）に基づく個別契約として締結する個別出版条件書/);
  assert.match(s.SPECIAL_TERMS, /同契約の個別契約として取り扱い/);
  assert.match(s.SPECIAL_TERMS, /算定方法は、本体価格（税抜）× 初版発行部数 × 10％ とする。本発注書記載の金額（金300,000円。以下「仮計算額」）は、本体価格1,000円・初版3,000部の見込みによる仮計算である（内訳：原稿 金250,000円、イラスト 金50,000円）。/);
  assert.match(s.SPECIAL_TERMS, /受領した日から45日以内に/);
  assert.match(s.SPECIAL_TERMS, /60日以内である2026年12月25日までに、制作報酬（仮計算額）を支払う/);
  assert.match(s.SPECIAL_TERMS, /紙版：本体価格 ×（発行部数 − 発行部数の1％にあたる献本等の非加算部数）× 10％、電子版：発注者の受領額 × 15％/);
  // 人が欄に書いていればそちら。in_lieu が無ければ特約は立てない。
  assert.equal((suggestionsFor("purchase_order", context, { SPECIAL_TERMS: "自前" }) as Record<string, unknown>).SPECIAL_TERMS, undefined);
  assert.equal("SPECIAL_TERMS" in suggestionsFor("purchase_order", { conditions, licenseTerms: [] }), false);
  // 発注台帳から出す紙：台帳の「本件業務の特約」（_orderSpecialTerms）は自動の特約の後ろに続く（消さない）。
  const both = (suggestionsFor("purchase_order", context, { _orderSpecialTerms: "台帳の特約：納品は分割で可" }) as Record<string, string>).SPECIAL_TERMS;
  assert.ok(both.startsWith(s.SPECIAL_TERMS), "自動の特約が先");
  assert.ok(both.endsWith("\n\n台帳の特約：納品は分割で可"), "台帳の特約が後");
  // 自動の特約が無い発注なら、台帳の特約だけ。
  assert.equal((suggestionsFor("purchase_order", { conditions, licenseTerms: [] }, { _orderSpecialTerms: "台帳の特約" }) as Record<string, string>).SPECIAL_TERMS,
               "台帳の特約");
});

test("A-085：手入力 _inLieuCovers で、初版…支払済みの利用許諾条件の対象を選び直す（載っていない条件は落とす）", async () => {
  const { withManualCovers } = await import("./template-context.js");
  const context = {
    conditions: [{ id: 11, name: "原稿" }, { id: 12, name: "イラスト" }],
    licenseTerms: [
      { id: 21, licenseFeeBasis: "in_lieu", covers: [11], coverNames: ["原稿"] },
      { id: 22, licenseFeeBasis: "separate", covers: [], coverNames: [] }
    ]
  };
  assert.equal(withManualCovers(context, {}), context, "指定が無ければ台帳どおり");
  const out = withManualCovers(context, { _inLieuCovers: [12, 11, 99] });
  assert.deepEqual(out.licenseTerms[0].covers, [12, 11]);
  assert.deepEqual(out.licenseTerms[0].coverNames, ["イラスト", "原稿"]);
  assert.deepEqual(out.licenseTerms[1].covers, [], "別途の条件は触らない");
  assert.deepEqual(withManualCovers(context, { _inLieuCovers: [] }).licenseTerms[0].covers, [], "空の配列は対象なし");
});

test("A-100：検収書の減額ガード。初版の利用許諾料で払う行は、検収金額が発注書の仮計算額を下回ると違反", async () => {
  const { inLieuInspectionViolations, templateWarnings } = await import("./template-context.js");
  const context = {
    conditions: [
      { id: 11, kind: "service", name: "原稿制作", flatAmount: 568000, rewardLabel: "初版利用許諾料", deliverableOwnership: "contractor", pricingModel: "fixed" },
      { id: 12, kind: "service", name: "カバーイラスト", flatAmount: 100000, deliverableOwnership: "contractor", pricingModel: "fixed" }
    ],
    licenseTerms: [{ id: 21, licenseFeeBasis: "in_lieu", covers: [11] }],
    events: []
  };
  const manual = { delivery_line_items: [
    { condition_id: 11, item_name: "原稿制作", ordered_amount_ex_tax: 568000, inspected_amount_ex_tax: 500000 },
    { condition_id: 12, item_name: "カバーイラスト", ordered_amount_ex_tax: 100000, inspected_amount_ex_tax: 90000 }
  ] };
  const v = inLieuInspectionViolations(context, manual);
  assert.deepEqual(v, [{ conditionId: 11, name: "原稿制作", ordered: 568000, inspected: 500000 }], "対象でない行（カバー）は見ない");
  assert.equal(templateWarnings("inspection_certificate", context, manual).length, 1);
  assert.match(templateWarnings("inspection_certificate", context, manual)[0]!.message, /仮計算額 ¥568,000 を下回っています/);
  // 同額・上回る・検収しない行は違反でない。
  assert.deepEqual(inLieuInspectionViolations(context, { delivery_line_items: [
    { condition_id: 11, ordered_amount_ex_tax: 568000, inspected_amount_ex_tax: 568000 },
    { condition_id: 11, ordered_amount_ex_tax: 568000, inspected_amount_ex_tax: 600000 },
    { condition_id: 11, ordered_amount_ex_tax: 568000, inspected_amount_ex_tax: 1, inspection_status: "skip" }
  ] }), []);
  assert.deepEqual(templateWarnings("purchase_order", context, manual), [], "発注書では見ない");
});


test("A-102：件名は文書に載っている作品だけに絞る（案件が複数作品でも、発注書は自分の作品だけ）", async () => {
  const { narrowTitleToWorks } = await import("./legacy-variables.js");
  const title = "『クトゥルフ・リザレクション』と『カルト・オブ・クトゥルフ』のスタジオ・アーカムへの発注書";
  assert.equal(narrowTitleToWorks(title, [{ work: { title: "新クトゥルフ神話TRPG カルト・オブ・クトゥルフ" } }]),
    "『カルト・オブ・クトゥルフ』のスタジオ・アーカムへの発注書");
  assert.equal(narrowTitleToWorks(title, [{ work: { title: "クトゥルフ・マニアックス クトゥルフ・リザレクション" } }, { work: null }]),
    "『クトゥルフ・リザレクション』のスタジオ・アーカムへの発注書");
  assert.equal(narrowTitleToWorks(title, [{ work: { title: "クトゥルフ・リザレクション" } }, { work: { title: "カルト・オブ・クトゥルフ" } }]), title, "全部載っていればそのまま");
  assert.equal(narrowTitleToWorks(title, []), title, "作品が読めなければそのまま");
  assert.equal(narrowTitleToWorks(title, [{ work: { title: "別の作品" } }]), title, "どれも一致しなければそのまま");
  assert.equal(narrowTitleToWorks("単純な件名", [{ work: { title: "A" } }]), "単純な件名");
});


test("A-110：条件書の代表者名は肩書付きの 1 行（代表取締役 氏名）。肩書が無ければ氏名、代表者の登録が無ければ署名者・主担当", async () => {
  const { resolveLegacyDbField } = await import("./legacy-variables.js");
  const withTitle = { condition: { counterparty: { kind: "corporate", name: "株式会社A", representativeName: "武田 敏裕", representativeTitle: "代表取締役" } } };
  assert.equal(resolveLegacyDbField("vendor.vendor_rep_line", withTitle), "代表取締役 武田 敏裕");
  assert.equal(resolveLegacyDbField("vendor.vendor_rep", withTitle), "武田 敏裕", "従来の欄は氏名だけ");
  const noTitle = { condition: { counterparty: { kind: "corporate", name: "株式会社A", representativeName: "武田 敏裕" } } };
  assert.equal(resolveLegacyDbField("vendor.vendor_rep_line", noTitle), "武田 敏裕");
  const fallback = { condition: { counterparty: { kind: "corporate", name: "株式会社A", representativeTitle: "代表取締役" } },
    contacts: [{ role: "signer", name: "署名 太郎" }] };
  assert.equal(resolveLegacyDbField("vendor.vendor_rep_line", fallback), "署名 太郎", "代表者の登録が無ければ肩書は付けない");
});


test("A-113：検収書の頭書きの支払日。予定の支払日が無い実績は、納品日からの既定（法人は翌月末）で出る", async () => {
  const { resolveLegacyVariable } = await import("./legacy-variables.js");
  const withSchedule = { condition: { counterparty: { kind: "corporate" } },
    events: [{ occurredOn: "2026-10-31", schedule: { payOn: "2026-12-25" } }] };
  assert.equal(resolveLegacyVariable("PAYMENT_DATE", withSchedule), "2026-12-25", "予定があればそれ（従来どおり）");
  const noSchedule = { condition: { counterparty: { kind: "corporate" } }, events: [{ occurredOn: "2026-10-31" }] };
  assert.equal(resolveLegacyVariable("PAYMENT_DATE", noSchedule), "2026-11-30", "予定が無ければ納品月の翌月末");
});


test("A-114：検収の行の期間は役務提供（準委任）だけ。請負の行は契約期間があっても納品日を出す", () => {
  const lines = deliveryLinesFrom({
    conditions: [
      { id: 1, name: "原稿制作", contractForm: "請負", termStart: "2026-05-15", termEnd: "2031-05-14", counterparty: { kind: "corporate" }, flatAmount: 844190 },
      { id: 2, name: "編集費", contractForm: "準委任", termStart: "2026-05-15", termEnd: "2026-10-31", counterparty: { kind: "corporate" }, flatAmount: 550000 }
    ],
    events: [
      { conditionId: 1, occurredOn: "2026-10-31", amount: 844190 },
      { conditionId: 2, occurredOn: "2026-10-31", amount: 550000 }
    ]
  });
  const manuscript = lines.find((l) => l.condition_id === 1)!;
  assert.equal(manuscript.term_start, null); assert.equal(manuscript.term_end, null);
  assert.equal(manuscript.delivery_date, "2026-10-31");
  const editing = lines.find((l) => l.condition_id === 2)!;
  assert.equal(editing.term_start, "2026-05-15"); assert.equal(editing.term_end, "2026-10-31");
});


test("A-115：行を直していても、請負の行に残った古い役務提供期間は外れて納品日で出る", () => {
  const context = {
    conditions: [{ id: 1, name: "原稿制作", contractForm: "請負", termStart: "2026-05-15", termEnd: "2031-05-14", counterparty: { kind: "corporate" }, flatAmount: 844190 }],
    events: [{ conditionId: 1, occurredOn: "2026-10-31", amount: 844190 }]
  };
  const saved = [{ condition_id: 1, item_name: "原稿制作", term_start: "2026-05-15", term_end: "2031-05-14", delivery_date: "2026-10-31",
                   inspected_amount_ex_tax: 844190, inspection_status: "now" }];
  const block = buildTemplateContext("inspection_certificate", context, { delivery_line_items: saved });
  const line = (block.delivery_line_items as Array<Record<string, unknown>>)[0]!;
  assert.equal(line.term_start, null); assert.equal(line.term_end, null);
  assert.equal(line.delivery_date, "2026-10-31");
});


test("A-116：請負の行は、実績に役務提供期間が入っていても納品日で出る", () => {
  const lines = deliveryLinesFrom({
    conditions: [{ id: 1, name: "原稿制作", contractForm: "請負", counterparty: { kind: "corporate" }, flatAmount: 844190 }],
    events: [{ conditionId: 1, occurredOn: "2026-10-07", amount: 844190, serviceFrom: "2026-05-15", serviceTo: "2031-05-14" }]
  });
  assert.equal(lines[0]!.term_start, null); assert.equal(lines[0]!.term_end, null);
  assert.equal(lines[0]!.delivery_date, "2026-10-07");
});


test("A-117：下書きの行を保存したあとに選んだ実績は、行として後ろに足される", () => {
  const context = {
    conditions: [
      { id: 1, name: "原稿制作", contractForm: "請負", counterparty: { kind: "corporate" }, flatAmount: 844190 },
      { id: 2, name: "イラスト制作", contractForm: "請負", counterparty: { kind: "corporate" }, flatAmount: 140000 }
    ],
    events: [
      { id: 11, conditionId: 1, occurredOn: "2026-10-07", amount: 844190 },
      { id: 12, conditionId: 2, occurredOn: "2026-09-28", amount: 140000 }
    ]
  };
  const saved = [{ condition_id: 1, event_id: 11, item_name: "原稿制作", delivery_date: "2026-10-07", inspected_amount_ex_tax: 844190, inspection_status: "now" }];
  const block = buildTemplateContext("inspection_certificate", context, { delivery_line_items: saved });
  const lines = block.delivery_line_items as Array<Record<string, unknown>>;
  assert.equal(lines.length, 2);
  assert.equal(lines[1]!.item_name, "イラスト制作");
  assert.equal(lines[1]!.event_id, 12);
});


test("A-118：検収書の頭書きの契約種別は、今回検収する行の契約形式を重複なく並べる", () => {
  const context = {
    conditions: [
      { id: 1, name: "原稿制作", contractForm: "請負", counterparty: { kind: "corporate" }, flatAmount: 100 },
      { id: 2, name: "編集費", contractForm: "準委任", counterparty: { kind: "corporate" }, flatAmount: 200 },
      { id: 3, name: "カバー", contractForm: "請負", counterparty: { kind: "corporate" }, flatAmount: 300 }
    ],
    events: [
      { id: 11, conditionId: 1, occurredOn: "2026-10-07", amount: 100 },
      { id: 12, conditionId: 2, occurredOn: "2026-10-07", amount: 200 },
      { id: 13, conditionId: 3, occurredOn: "2026-10-07", amount: 300 }
    ]
  };
  const block = buildTemplateContext("inspection_certificate", context, {});
  assert.equal(block.contract_form_summary, "請負／準委任");
});

test("A-118：検収書の件名は宣言に無くても項目として出る（上書きできる）", async () => {
  const { withImpliedVariables } = await import("./binding.js");
  const vars = withImpliedVariables("inspection_certificate", [{ name: "DELIVERY_DATE" }]);
  assert.ok(vars.some((v) => v.name === "PROJECT_TITLE"));
  assert.equal(withImpliedVariables("inspection_certificate", [{ name: "PROJECT_TITLE", label: "件名" }]).filter((v) => v.name === "PROJECT_TITLE").length, 1, "宣言にあれば足さない");
  // 発注書は、発注台帳が件名・特約・備考を手入力で渡すので、宣言の無い版でも束縛されるよう足す（宣言にあれば足さない）。
  const poImplied = ["PROJECT_TITLE", "SPECIAL_TERMS", "REMARKS", "VENDOR_CONTACT_NAME", "VENDOR_EMAIL", "VENDOR_CONTACT_PHONE"];
  assert.deepEqual(withImpliedVariables("purchase_order", []).map((v) => v.name), poImplied);
  assert.equal(withImpliedVariables("purchase_order", poImplied.map((name) => ({ name }))).length, poImplied.length, "宣言にあれば足さない");
});


test("A-119：検収書の頭書きの納品日・検収日は、今回検収する行のいちばん遅い日付。行を直せば頭書きも変わる", async () => {
  const { withInspectionLines } = await import("./template-context.js");
  const { resolveLegacyVariable } = await import("./legacy-variables.js");
  const context = ctx({
    conditions: [condition({ id: 1 }), { ...condition({ id: 2 }), name: "b" }],
    events: [
      { id: 11, conditionId: 1, occurredOn: "2029-06-25", amount: 100 },
      { id: 12, conditionId: 2, occurredOn: "2026-10-07", inspectedOn: "2026-10-09", amount: 200 }
    ]
  });
  // 行が無ければ従来どおり実績のいちばん遅い日付。
  assert.equal(resolveLegacyVariable("DELIVERY_DATE", context), "2029-06-25");
  // 手で足した行（条件に繋がらない）で日付を直せば、頭書きはその行の日付。対象外の行は見ない。
  const manual = { delivery_line_items: [
    { item_name: "a", amount_ex_tax: 100, inspected_amount_ex_tax: 100, delivery_date: "2026-10-05", inspection_date: "2026-10-06" },
    { item_name: "b", amount_ex_tax: 200, inspected_amount_ex_tax: 200, delivery_date: "2026-10-07", inspection_date: "2026-10-09" },
    { item_name: "skip", amount_ex_tax: 1, delivery_date: "2030-01-01", inspection_date: "2030-01-01", inspection_status: "skip" }
  ] };
  const withLines = withInspectionLines("inspection_certificate", context, manual);
  assert.equal(resolveLegacyVariable("DELIVERY_DATE", withLines), "2026-10-07");
  assert.equal(resolveLegacyVariable("INSPECTION_DATE", withLines), "2026-10-09");
  // 発注書には添えない。
  assert.equal((withInspectionLines("purchase_order", context, manual) as Record<string, unknown>).inspectionLines, undefined);
});

test("A-119：条件に繋がる行の納品日は、人が触っていなければ実績に追従し、行で直した日付は残す", () => {
  const events = [{ id: 9, conditionId: 1, occurredOn: "2026-10-20", amount: 1 }];
  const row = { condition_id: 1, item_name: "x", spec: "x", amount_ex_tax: 1, inspected_amount_ex_tax: 1, tax_category: "taxable" };
  // 行を作ったときの実績の日付のまま（_auto と同じ）→ 実績を直したら追従する。
  const follow = buildTemplateContext("inspection_certificate", ctx({ conditions: [condition({ id: 1 })], events }), {
    delivery_line_items: [{ ...row, delivery_date: "2029-06-25", delivery_date_auto: "2029-06-25",
                            inspection_date: "2029-06-25", inspection_date_auto: "2029-06-25" }]
  }) as Record<string, any>;
  assert.equal(follow.delivery_line_items[0].delivery_date, "2026-10-20");
  assert.equal(follow.delivery_line_items[0].inspection_date, "2026-10-20");
  // 人が行で直した日付（_auto と違う）→ 実績の日付で押しのけない。
  const typed = buildTemplateContext("inspection_certificate", ctx({ conditions: [condition({ id: 1 })], events }), {
    delivery_line_items: [{ ...row, delivery_date: "2026-09-28", delivery_date_auto: "2029-06-25" }]
  }) as Record<string, any>;
  assert.equal(typed.delivery_line_items[0].delivery_date, "2026-09-28");
  // 古い下書きの行（_auto が無い）に日付が入っていれば、人が入れたものとして残す。
  const legacy = buildTemplateContext("inspection_certificate", ctx({ conditions: [condition({ id: 1 })], events }), {
    delivery_line_items: [{ ...row, delivery_date: "2026-09-28" }]
  }) as Record<string, any>;
  assert.equal(legacy.delivery_line_items[0].delivery_date, "2026-09-28");
});

test("検収書の行の支払日：実績に支払が立っていれば、行に古い日付が残っていても支払の期日で出し直す。支払が無ければ納品日と同じ扱い", async () => {
  const { resolveLegacyVariable } = await import("./legacy-variables.js");
  const { withInspectionLines } = await import("./template-context.js");
  const row = { condition_id: 1, item_name: "x", spec: "x", amount_ex_tax: 1, inspected_amount_ex_tax: 1, tax_category: "taxable" };
  // 支払を 2026-11-20 に直した → 下書きの行の 2029-07-31（_auto 無し＝古い下書き）も追従する。
  const withPay = [{ id: 9, conditionId: 1, occurredOn: "2026-10-20", amount: 1, paymentDueOn: "2026-11-20" }];
  const follow = buildTemplateContext("inspection_certificate", ctx({ conditions: [condition({ id: 1 })], events: withPay }), {
    delivery_line_items: [{ ...row, delivery_date: "2026-10-20", payment_date: "2029-07-31" }]
  }) as Record<string, any>;
  assert.equal(follow.delivery_line_items[0].payment_date, "2026-11-20");
  assert.equal(resolveLegacyVariable("PAYMENT_DATE", withInspectionLines("inspection_certificate",
    ctx({ conditions: [condition({ id: 1 })], events: withPay }), { delivery_line_items: [{ ...row, payment_date: "2029-07-31" }] })), "2026-11-20",
    "頭書きのお支払予定日も支払の期日");
  const noPayEvents = [{ id: 9, conditionId: 1, occurredOn: "2026-10-20", amount: 1 }];
  // 支払が無い古い下書きの行（_auto 無し）：作ったときの値のままなので、納品日からの既定で出し直す。
  const legacy = buildTemplateContext("inspection_certificate", ctx({ conditions: [condition({ id: 1, counterparty: { kind: "individual" } })], events: noPayEvents }), {
    delivery_line_items: [{ ...row, payment_date: "2029-07-31" }]
  }) as Record<string, any>;
  assert.equal(legacy.delivery_line_items[0].payment_date, "2026-11-20", "納品 10/20・個人 → 翌月 20 日");
  // 支払が無い行：人が直した日付（_auto と違う）は残す。
  const noPay = noPayEvents;
  const typed = buildTemplateContext("inspection_certificate", ctx({ conditions: [condition({ id: 1 })], events: noPay }), {
    delivery_line_items: [{ ...row, payment_date: "2026-12-05", payment_date_auto: "2026-11-30" }]
  }) as Record<string, any>;
  assert.equal(typed.delivery_line_items[0].payment_date, "2026-12-05");
});

test("検収書の行の単価：条件の単価 × 数量 が実績の金額と合わなければ、金額 ÷ 数量（金額が正）", () => {
  const lines = deliveryLinesFrom(ctx({
    conditions: [condition({ id: 1, unitAmount: 140000, pricingModel: "fixed", flatAmount: 780000 })],
    events: [{ id: 9, conditionId: 1, occurredOn: "2026-09-28", quantity: 1, amount: 780000 }]
  })) as Array<Record<string, any>>;
  assert.equal(lines[0].unit_price, 780000, "単価 ¥140,000 × 1 ＝ ¥780,000 と刷らない");
  const ok = deliveryLinesFrom(ctx({
    conditions: [condition({ id: 1, unitAmount: 2500 })],
    events: [{ id: 9, conditionId: 1, occurredOn: "2026-09-28", quantity: 87, amount: 217500 }]
  })) as Array<Record<string, any>>;
  assert.equal(ok[0].unit_price, 2500, "合っていれば条件の単価");
});


test("計算書の行の見出し：出版（利用形態の無い報告）の行も出す。対象契約・契約番号は空（空ならイン側の契約）", () => {
  const rows = statementLabelRows({
    condition: { work: { title: "クトゥルフ神話怪物図鑑" } },
    events: [
      { id: 41, conditionId: 5, usageType: null },
      { id: 42, conditionId: 5, usageType: "in_house", productName: "製品A" }
    ]
  } as any);
  assert.deepEqual(rows.map((r) => [r.eventId, r.productName, r.contractTitle, r.contractNumber]),
    [[41, "クトゥルフ神話怪物図鑑", "", ""], [42, "製品A", "", ""]]);
});

// ---- 遅延損害金とお支払予定日 ----

test("未払いの支払の遅延損害金を載せた検収書は、お支払予定日を払う日（行の日付）にする。払った支払の行では変えない", () => {
  const late = { late_name: "遅延損害金", payment_id: 8, order_no: "ARC-PO-2026-0001", principal: 280000,
                 due_on: "2026-09-20", end_on: "2026-12-25", unpaid: true, rate_pct: 14.6 };
  const before = buildTemplateContext("inspection_certificate", ctx(), {});
  const c = buildTemplateContext("inspection_certificate", ctx(), { late_fees: [late] });
  assert.notEqual(before.PAYMENT_DATE, "2026-12-25");
  assert.equal(c.PAYMENT_DATE, "2026-12-25", "支払期日（09-20）のままだと、12-25 まで数えた遅延損害金と食い違う");
  assert.equal(c.lateFeesTotal, 10752); // 280,000 × 14.6% × 96日 ÷ 365
  const paid = buildTemplateContext("inspection_certificate", ctx(), { late_fees: [{ ...late, unpaid: false, end_on: "2026-10-01" }] });
  assert.equal(paid.PAYMENT_DATE, undefined, "払った支払の遅延損害金だけなら、お支払予定日は自動のまま（束縛で決まる）");
  const scn = buildTemplateContext("service_completion_notice", ctx(), { late_fees: [late] });
  assert.equal(scn.sc_payment_date, "2026-12-25");
});
