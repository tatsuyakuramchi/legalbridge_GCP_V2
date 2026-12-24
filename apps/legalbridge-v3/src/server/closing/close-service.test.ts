import test from "node:test";
import assert from "node:assert/strict";
import { FakeDatabase } from "../core/fake-db.js";
import { ClosingCloseService, REFUSAL_LABEL, refusalFor, roundPeriodLabel } from "./close-service.js";
import { periodRow } from "./service.js";

const TODAY = "2026-09-21";
const now = () => new Date(`${TODAY}T00:00:00Z`);

const row = (over: Record<string, unknown> = {}) => periodRow({
  schedule_id: 100, seq: 1, label: "2026年7月分", planned_amount: 35000,
  due_on: "2026-07-31", pay_on: "2026-08-31", service_from: null, service_to: null,
  condition_id: 7, condition_no: "COND-1", condition_name: "月額保守",
  kind: "service", pricing_model: "subscription", currency: "JPY",
  payment_terms: "月末締め翌月末払い",
  party_id: 3, party_name: "受託者名", matter_id: 11, matter_title: "保守案件",
  event_id: null, event_on: null, event_amount: null,
  document_id: null, document_no: null, document_status: null, printed_due_on: null,
  payment_id: null, payment_no: null, payment_status: null, paid_on: null,
  allocated_amount: 0, ...over
}, TODAY, over.schedule_id === null);

test("締められない理由は前から順に見る", () => {
  assert.equal(refusalFor(row(), TODAY), null);
  assert.equal(refusalFor(row({ event_id: 1, document_id: 2, payment_id: 3 }), TODAY), "done");
  assert.equal(refusalFor(row({ schedule_id: null }), TODAY), "unplanned");
  assert.equal(refusalFor(row({ due_on: null }), TODAY), "no_closing_date");
});

test("締め日が来ていない回は締めない（紙の決定日が先の日付になる）", () => {
  assert.equal(refusalFor(row({ due_on: "2026-09-30" }), TODAY), "not_yet");
  assert.equal(refusalFor(row({ due_on: "2026-09-21" }), TODAY), null);
  assert.equal(row({ due_on: "2026-09-30" }).state, "これから");
});

test("料率は売上報告が無いと締めない（金額が出ない）", () => {
  const royalty = { kind: "license", pricing_model: "revenue_rate", planned_amount: 0 };
  assert.equal(refusalFor(row(royalty), TODAY), "needs_report");
  // 報告が入って実績になっていれば、文書から先は同じ。
  assert.equal(refusalFor(row({ ...royalty, event_id: 5, event_amount: 600000 }), TODAY), null);
});

test("予定額の無い回は「予定どおり」で記録できない", () => {
  assert.equal(refusalFor(row({ planned_amount: 0 }), TODAY), "no_planned_amount");
  assert.equal(refusalFor(row({ planned_amount: null }), TODAY), "no_planned_amount");
});

test("理由には人に読める言葉が付く", () => {
  assert.match(REFUSAL_LABEL.needs_report, /売上報告/);
  assert.match(REFUSAL_LABEL.not_yet, /締め日/);
});

// ---------------------------------------------------------------------------

/** preview / run が読む形の偽データベース。回は条件ごとに読み直される。 */
const db = (rows: Array<Record<string, unknown>>, over: Record<string, any[]> = {}) =>
  new FakeDatabase((t, params) => {
    for (const [fragment, out] of Object.entries(over)) if (t.includes(fragment)) return out;
    if (t.includes("SELECT DISTINCT condition_id")) {
      return [...new Set(rows.map((r) => Number(r.condition_id)))].map((id) => ({ condition_id: id }));
    }
    if (t.includes("e.schedule_id IS NULL")) return [];
    if (t.includes("FROM condition_schedules s\n    JOIN conditions c")) {
      // 条件ごとに読み直すので、その条件の回だけ返す。
      const id = typeof params[0] === "number" ? params[0] : null;
      return id === null ? rows : rows.filter((r) => Number(r.condition_id) === id);
    }
    if (t.includes("FROM conditions c\n    LEFT JOIN parties p")) {
      return [{ id: rows[0]?.condition_id, condition_no: "COND-1", name: "月額保守",
                kind: rows[0]?.kind ?? "service", pricing_model: rows[0]?.pricing_model ?? "subscription",
                direction: "out", currency: "JPY", term_start: null, term_end: null,
                party_id: 3, party_name: "受託者名", work_id: null, work_title: null,
                matter_id: 11, matter_title: "保守案件", period_count: rows.length }];
    }
    if (t.includes("number_prefix")) return [{ number_prefix: "ARC-INS" }];
    if (t.includes("current_value")) return [{ current_value: 1035 }];
    return [];
  });

const raw = (over: Record<string, unknown> = {}) => ({
  schedule_id: 100, seq: 1, label: "2026年7月分", planned_amount: 35000,
  due_on: "2026-07-31", pay_on: "2026-08-31", service_from: null, service_to: null,
  condition_id: 7, condition_no: "COND-1", condition_name: "月額保守",
  kind: "service", pricing_model: "subscription", currency: "JPY",
  payment_terms: "月末締め翌月末払い",
  party_id: 3, party_name: "受託者名", matter_id: 11, matter_title: "保守案件",
  event_id: null, event_on: null, event_amount: null,
  document_id: null, document_no: null, document_status: null, printed_due_on: null,
  payment_id: null, payment_no: null, payment_status: null, paid_on: null,
  allocated_amount: 0, ...over
});

test("試算は枚数・番号・合計・期日の根拠まで出す", async () => {
  const service = new ClosingCloseService(db([
    raw(), raw({ schedule_id: 101, seq: 2, label: "2026年8月分", due_on: "2026-08-31" })
  ]), now);
  const view = await service.preview([100, 101]);
  assert.equal(view.summary.rows, 2);
  assert.equal(view.summary.events, 2);
  // 同じ条件の2回は検収書1枚にまとめる。
  assert.equal(view.summary.documents, 1);
  assert.equal(view.documents[0]?.scheduleIds.length, 2);
  // 1枚に載せるときの決定日は、いちばん遅い締め日。
  assert.equal(view.documents[0]?.issuedOn, "2026-08-31");
  assert.equal(view.summary.total, 70000);
  assert.equal(view.numbers[0]?.from, "ARC-INS-2026-1036");
  assert.equal(view.numbers[0]?.to, "ARC-INS-2026-1036");
  assert.equal(view.summary.dueByLimit, 0);
});

test("試算は条件ごとに別の紙にする（相手先が混ざらない）", async () => {
  const service = new ClosingCloseService(db([
    raw(), raw({ schedule_id: 200, condition_id: 8 })
  ]), now);
  const view = await service.preview([100, 200]);
  assert.equal(view.summary.documents, 2);
  assert.equal(view.summary.payments, 2);
});

test("試算は支払条件の無い回を数える（上限60日になる合図）", async () => {
  const service = new ClosingCloseService(db([raw({ pay_on: null, payment_terms: null })]), now);
  const view = await service.preview([100]);
  assert.equal(view.summary.dueByLimit, 1);
  assert.equal(view.targets[0]?.dueSource, "limit");
});

test("締められない回は対象から外し、理由を返す", async () => {
  const service = new ClosingCloseService(db([
    raw(), raw({ schedule_id: 101, seq: 2, due_on: "2026-12-31" })
  ]), now);
  const view = await service.preview([100, 101]);
  assert.equal(view.targets.length, 1);
  assert.equal(view.skipped[0]?.reason, "not_yet");
  assert.equal(view.skipped[0]?.seq, 2);
});

test("選んでいない回は断る", async () => {
  const service = new ClosingCloseService(db([]), now);
  await assert.rejects(() => service.preview([]), /選んでください/);
  await assert.rejects(() => service.preview(Array.from({ length: 201 }, (_, i) => i + 1)), /200回まで/);
});

test("無い回を混ぜたら、どれが無いかを言って断る", async () => {
  const service = new ClosingCloseService(db([raw()]), now);
  await assert.rejects(() => service.preview([100, 999]), /999/);
});

// ---------------------------------------------------------------------------
// 相手先ごとにまとめる

test("相手先ごとにまとめると、同じ相手先の条件を1枚・1件にする", async () => {
  const service = new ClosingCloseService(db([
    raw(), raw({ schedule_id: 200, condition_id: 8, condition_name: "月額サーバ" })
  ]), now);
  const view = await service.preview([100, 200], { bundle: "party" });
  assert.equal(view.bundle, "party");
  assert.equal(view.summary.documents, 1);
  assert.equal(view.summary.payments, 1);
  assert.deepEqual(view.documents[0]?.conditionIds, [7, 8]);
  assert.equal(view.documents[0]?.amount, 70000);
});

test("相手先ごとでも、通貨や相手先が違えば分ける", async () => {
  const service = new ClosingCloseService(db([
    raw(),
    raw({ schedule_id: 200, condition_id: 8, currency: "USD" }),
    raw({ schedule_id: 300, condition_id: 9, party_id: 4, party_name: "別の相手" })
  ]), now);
  const view = await service.preview([100, 200, 300], { bundle: "party" });
  assert.equal(view.summary.documents, 3);
});

test("締める前に額を直せる。予定額の無い回も額を入れれば締められる", async () => {
  const service = new ClosingCloseService(db([
    raw(), raw({ schedule_id: 101, seq: 2, planned_amount: null })
  ]), now);
  const before = await service.preview([100, 101]);
  assert.equal(before.skipped[0]?.reason, "no_planned_amount");
  const view = await service.preview([100, 101],
    { overrides: { 100: { amount: 30000, note: "稼働が少なかった" }, 101: { amount: 12000 } } });
  assert.equal(view.skipped.length, 0);
  assert.equal(view.summary.total, 42000);
  assert.equal(view.targets.find((t) => t.scheduleId === 100)?.overridden, true);
});

test("相手先ごとに締めると、実績を条件ごとに記録し、1枚の検収書に全部の条件を載せる", async () => {
  const rows = [raw(), raw({ schedule_id: 200, condition_id: 8, condition_name: "月額サーバ" })];
  const calls: string[] = [];
  let next = 500;
  const schedules = {
    record: async (conditionId: number, scheduleId: number, input: Record<string, unknown>) => {
      // 画面の「理由」は差分の記録（variance_note）として渡る。
      calls.push(`record ${conditionId}/${scheduleId} ${input.amount ?? "予定"} ${input.varianceNote ?? ""}`.trim());
      return { eventId: next++, scheduleId };
    }
  };
  const issues = {
    createDraft: async (input: { conditionIds: number[]; matterId: number | null }) => {
      calls.push(`draft ${input.conditionIds.join(",")} matter=${input.matterId}`);
      return { id: 900 };
    },
    issue: async (_id: number, _actor: string, extra: { eventIds: number[]; issuedOn: string | null }) => {
      calls.push(`issue ${extra.eventIds.join(",")} ${extra.issuedOn}`);
      return { documentNo: "ARC-INS-2026-1036" };
    }
  };
  const events = {
    linkDocument: async (conditionId: number, eventIds: number[], documentId: number) => {
      calls.push(`link ${conditionId} ${eventIds.join(",")} → ${documentId}`);
      return { linked: eventIds.length, documentNo: null };
    }
  };
  const payments = {
    createFromInspection: async (documentId: number) => {
      calls.push(`pay ${documentId}`);
      return { paymentId: 70, paymentNo: "PAY-70" };
    }
  };
  const service = new ClosingCloseService(db(rows), now,
    schedules as never, events as never, issues as never, payments as never);
  const result = await service.run([100, 200], "tester",
    { bundle: "party", overrides: { 200: { amount: 30000, note: "値引き" } } });
  assert.equal(result.ok, 2);
  assert.deepEqual(calls, [
    "record 7/100 予定",
    "record 8/200 30000 値引き",
    "draft 7,8 matter=11",
    "issue 500,501 2026-07-31",
    "link 7 500 → 900",
    "link 8 501 → 900",
    "pay 900"
  ]);
  assert.ok(result.outcomes.every((o) => o.paymentNo === "PAY-70" && o.documentNo === "ARC-INS-2026-1036"));
});

test("予定と違う額にしたのに理由が無ければ、何も作らずに断る", async () => {
  const service = new ClosingCloseService(db([raw()]), now);
  await assert.rejects(() => service.run([100], "tester", { overrides: { 100: { amount: 1 } } }),
    /理由を入れてください/);
});

// ---------------------------------------------------------------------------
// 料率（売上報告ベース）の計算書は計算書の道で締める
// ---------------------------------------------------------------------------

const royaltyRaw = (over: Record<string, unknown> = {}) => raw({
  kind: "license", pricing_model: "revenue_rate", planned_amount: 0,
  label: "2025年3月〜2026年8月", due_on: "2026-08-31", pay_on: "2026-10-31",
  condition_name: "作品A｜電子出版", event_id: 51, event_amount: 600000, ...over
});
/** 回 100（条件 7・取り分なし）に実績 51・52、回 200（条件 8・共著 2 人で直接払い）に実績 61。 */
const royaltyDb = (rows: Array<Record<string, unknown>>) => db(rows, {
  "WHERE schedule_id = ANY($1::bigint[]) AND status = 'active' AND document_id IS NULL": [
    { id: 51, schedule_id: 100 }, { id: 52, schedule_id: 100 }, { id: 61, schedule_id: 200 }],
  "'distribution' AS distribution": [{ distribution: "direct" }]
});

const fakeIssuer = () => {
  const issued: Array<Record<string, any>> = [];
  return {
    issued,
    // 条件 7 は報告売上 600,000 × 15%、条件 8 は 100,000 × 10%（受取人を選べばその半分）。
    previewBundle: async (entries: Array<{ conditionId: number; payeePartyId?: number | null }>) =>
      entries.map((e) => ({ fee: { actual_ex_tax: e.conditionId === 7 ? 90000 : e.payeePartyId ? 5000 : 10000 } })),
    issue: async (input: Record<string, any>) => {
      issued.push(input);
      return { document: { id: 900 + issued.length, documentNo: `ARC-ROY-2026-${1100 + issued.length}` } };
    }
  };
};
const fakePayments = () => {
  const made: number[] = [];
  return { made, createFromStatementDocument: async (documentId: number) => {
    made.push(documentId);
    return { paymentId: 700 + made.length, paymentNo: `PAY-${700 + made.length}` };
  } };
};

test("料率の回：試算は報告売上ではなく料率を掛けた額。共著（直接払い）は受取人ごとに 1 枚", async () => {
  const rows = [royaltyRaw(), royaltyRaw({ schedule_id: 200, condition_id: 8, condition_name: "作品B｜電子出版", event_id: 61 })];
  const fake = royaltyDb(rows);
  const shares = fake.query.bind(fake);
  // 取り分：条件 8 だけ 2 人。
  (fake as any).query = async (text: string, params: unknown[] = []) => text.includes("WITH series AS")
    ? { rows: Number(params[0]) === 8
        ? [{ party_id: 31, party_name: "共著者甲", party_kind: "individual", share_ppm: 500000, sort_order: 0, note: null },
           { party_id: 32, party_name: "共著者乙", party_kind: "individual", share_ppm: 500000, sort_order: 1, note: null }]
        : [], rowCount: 0 }
    : shares(text, params);
  const service = new ClosingCloseService(fake, now).useStatements(fakeIssuer() as any);
  const view = await service.preview([100, 200], { bundle: "party" });
  assert.deepEqual(view.targets.map((t) => t.amount), [90000, 10000], "報告売上ではなく許諾料");
  assert.equal(view.summary.documents, 3, "相手先 1 枚＋共著者 2 人で 2 枚");
  assert.deepEqual(view.documents.map((d) => [d.party?.name, d.amount]).sort(),
    [["共著者乙", 5000], ["共著者甲", 5000], ["受託者名", 90000]].sort());
  assert.equal(view.summary.payments, 3);
});

test("人ごとに 1 枚：受取人として載る分（共著の取り分）と、その人が相手先の条件を同じ計算書に載せる", async () => {
  // 条件 7 は相手先 3（単独）。条件 8 は相手先 31 で、取り分は 31 が 80%・3 が 20%。
  const rows = [royaltyRaw(), royaltyRaw({ schedule_id: 200, condition_id: 8, condition_name: "作品B｜電子出版", event_id: 61,
                                           party_id: 31, party_name: "共著者甲" })];
  const fake = royaltyDb(rows);
  const base = fake.query.bind(fake);
  (fake as any).query = async (text: string, params: unknown[] = []) => text.includes("WITH series AS")
    ? { rows: Number(params[0]) === 8
        ? [{ party_id: 31, party_name: "共著者甲", party_kind: "individual", share_ppm: 800000, sort_order: 0, note: null },
           { party_id: 3, party_name: "受託者名", party_kind: "individual", share_ppm: 200000, sort_order: 1, note: null }]
        : [], rowCount: 0 }
    : base(text, params);
  const issuer = fakeIssuer();
  const service = new ClosingCloseService(fake, now, undefined, undefined, undefined, fakePayments() as any).useStatements(issuer as any);
  const view = await service.preview([100, 200], { bundle: "party" });
  assert.equal(view.summary.documents, 2, "受託者名 1 枚（単独＋取り分）と共著者甲 1 枚");
  const result = await service.run([100, 200], "tester", { bundle: "party" });
  assert.equal(result.ok, 2, JSON.stringify(result.outcomes));
  const mine = issuer.issued.find((x) => x.entries.some((e: any) => e.conditionId === 7))!;
  assert.deepEqual(mine.entries.map((e: any) => [e.conditionId, e.payeePartyId]), [[7, null], [8, 3]]);
});

test("料率の回：締めると計算書の道で発行し、支払は計算書から立てる（検収書の道を通らない）", async () => {
  const rows = [royaltyRaw()];
  const issuer = fakeIssuer();
  const payments = fakePayments();
  const service = new ClosingCloseService(royaltyDb(rows), now, undefined, undefined,
    { createDraft: async () => { throw new Error("検収書の道を通った"); } } as any, payments as any).useStatements(issuer as any);
  const result = await service.run([100], "tester");
  assert.equal(result.ok, 1, JSON.stringify(result.outcomes));
  assert.equal(issuer.issued.length, 1);
  assert.deepEqual(issuer.issued[0].entries, [{ conditionId: 7, eventIds: [51, 52], payeePartyId: null, period: "2025年3月〜2026年8月" }],
    "回に付いた、まだ文書の無い実績を全部載せる。対象期間は回の名前");
  assert.equal(issuer.issued[0].periodLabel, "2025年3月〜2026年8月");
  assert.equal(issuer.issued[0].issuedOn, "2026-08-31", "決定日は締め日");
  assert.deepEqual(payments.made, [901]);
  assert.equal(result.outcomes[0].documentNo, "ARC-ROY-2026-1101");
  assert.equal(result.outcomes[0].paymentNo, "PAY-701");
  assert.equal(result.outcomes[0].reached, "payment");
});

test("共著の回の結果：回から出た計算書を受取人ごとに全部返す（最初の 1 枚だけにしない）", async () => {
  const rows = [royaltyRaw({ schedule_id: 200, condition_id: 8, condition_name: "無法断罪RPG｜電子出版", event_id: 61 })];
  const fake = royaltyDb(rows);
  const base = fake.query.bind(fake);
  (fake as any).query = async (text: string, params: unknown[] = []) => text.includes("WITH series AS")
    ? { rows: [{ party_id: 31, party_name: "岡島大夢", party_kind: "individual", share_ppm: 500000, sort_order: 0, note: null },
               { party_id: 32, party_name: "八木清太", party_kind: "individual", share_ppm: 500000, sort_order: 1, note: null }], rowCount: 2 }
    : base(text, params);
  const service = new ClosingCloseService(fake, now, undefined, undefined, undefined, fakePayments() as any)
    .useStatements(fakeIssuer() as any);
  const result = await service.run([200], "tester", { bundle: "party" });
  assert.equal(result.ok, 1, JSON.stringify(result.outcomes));
  assert.deepEqual(result.outcomes[0].documents?.map((d) => [d.documentNo, d.payee]),
    [["ARC-ROY-2026-1101", "岡島大夢"], ["ARC-ROY-2026-1102", "八木清太"]]);
});

test("料率の回で計算書はあるが支払が無い：支払は計算書から立てる（報告売上を支払にしない）", async () => {
  const payments = fakePayments();
  const service = new ClosingCloseService(royaltyDb([royaltyRaw({ document_id: 950, document_no: "ARC-ROY-2026-1050" })]), now,
    undefined, undefined, undefined,
    { ...payments, createFromInspection: async () => { throw new Error("検収書の道で支払を立てた"); } } as any)
    .useStatements(fakeIssuer() as any);
  const result = await service.run([100], "tester");
  assert.equal(result.ok, 1, JSON.stringify(result.outcomes));
  assert.deepEqual(payments.made, [950]);
});

test("計算書の対象期間は回で決める：集計期間があれば最初の開始〜最後の終わり、無ければ揃った回の名前", async () => {
  assert.equal(roundPeriodLabel([{ serviceFrom: "2025-07-01", serviceTo: "2026-06-30", label: "x" }]), "2025年7月〜2026年6月");
  assert.equal(roundPeriodLabel([
    { serviceFrom: "2025-07-01", serviceTo: "2026-06-30", label: "a" },
    { serviceFrom: "2025-03-01", serviceTo: "2025-06-30", label: "b" }]), "2025年3月〜2026年6月", "回が 2 つなら端から端");
  assert.equal(roundPeriodLabel([{ serviceFrom: null, serviceTo: null, label: "2026年7月分" }]), "2026年7月分");
  assert.equal(roundPeriodLabel([{ serviceFrom: null, serviceTo: null, label: "a" }, { serviceFrom: null, serviceTo: null, label: "b" }]), null);

  // 回に集計期間がある：実績の月（売上のあった月）ではなく回の期間を渡す。
  const issuer = fakeIssuer();
  const service = new ClosingCloseService(royaltyDb([royaltyRaw({ service_from: "2025-07-01", service_to: "2026-06-30" })]), now,
    undefined, undefined, undefined, fakePayments() as any).useStatements(issuer as any);
  const result = await service.run([100], "tester");
  assert.equal(result.ok, 1, JSON.stringify(result.outcomes));
  assert.equal(issuer.issued[0].entries[0].period, "2025年7月〜2026年6月");
  assert.equal(issuer.issued[0].periodLabel, "2025年7月〜2026年6月");
});

test("まとめて締めるで担当者を選べば、計算書の担当（_ownerStaffId）にする。選ばなければ渡さない", async () => {
  const picked = fakeIssuer();
  await new ClosingCloseService(royaltyDb([royaltyRaw()]), now, undefined, undefined, undefined, fakePayments() as any)
    .useStatements(picked as any).run([100], "tester", { ownerStaffId: 12 });
  assert.deepEqual(picked.issued[0].manualInputs, { _ownerStaffId: 12 });
  const none = fakeIssuer();
  await new ClosingCloseService(royaltyDb([royaltyRaw()]), now, undefined, undefined, undefined, fakePayments() as any)
    .useStatements(none as any).run([100], "tester");
  assert.equal(none.issued[0].manualInputs, undefined);
});

test("締め試算は文書と回に通貨を明示する（相手先が同じでも通貨の異なる文書は別）", async () => {
  const service = new ClosingCloseService(db([
    raw(), raw({schedule_id:200,condition_id:8,currency:"USD",planned_amount:12345})
  ]), now);
  const v = await service.preview([100,200], {bundle:"party"});
  assert.equal(v.documents.length,2);
  assert.deepEqual(v.documents.map(d => [d.currency,d.amount]).sort(), [["JPY",35000],["USD",12345]]);
  assert.deepEqual(v.targets.map(t => t.currency).sort(),["JPY","USD"]);
});
