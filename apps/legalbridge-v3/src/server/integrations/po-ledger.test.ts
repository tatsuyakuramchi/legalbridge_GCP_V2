import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { FakeDatabase } from "../core/fake-db.js";
import { conditionInputOf, parsePoLedger, parsePoLedgerSettings, PARTY_ID_COLUMN, PoLedgerSync, stateOf, yen } from "./po-ledger.js";

const LH = ["発注番号", "版", "状態", "タイトル", "発注日", "発注先コード", "発注先", "件名", "報酬（税抜）", "PDF URL", "作成者", "特約", "業務完了日"];
const NH = ["発注番号", "版", "行", "鍵", "品目の番号", "品目の名前", "作家", "報酬（税抜）", "ラフの期日", "納期", "締め日", "支払期日", "仕様（JSON）"];
const VH = ["取引先コード", "名称（紙に書く名前）", "屋号", "メール", "インボイス登録番号", PARTY_ID_COLUMN];
const row = (head: string[], over: Record<string, string>) => head.map((h) => over[h] ?? "");
const line = (no: string, rev: string, n: string, itemNo: string, name: string, amount: string, due: string) =>
  row(NH, { "発注番号": no, "版": rev, "行": n, "鍵": `${itemNo}|${name}`, "品目の番号": itemNo, "品目の名前": name, "作家": "蒼", "報酬（税抜）": amount,
            "納期": due, "締め日": "2027/01/31", "支払期日": "2027/02/20", "仕様（JSON）": JSON.stringify([{ label: "レアリティ", value: "SR" }]) });
const ledger = [LH,
  row(LH, { "発注番号": "ARC-POX-2026-0001", "版": "2", "状態": "発行済", "タイトル": "BS", "発注日": "2026/12/20", "発注先コード": "V001", "発注先": "合同会社アトリエ蒼",
            "件名": "BS 1月 カードイラスト", "PDF URL": "https://drive.example/po1" }),
  row(LH, { "発注番号": "ARC-POX-2026-0002", "版": "1", "状態": "発行済", "タイトル": "OP", "発注先コード": "V009", "発注先": "未登録の人", "件名": "OP" }),
  row(LH, { "発注番号": "ARC-POX-2026-0003", "版": "1", "状態": "取消", "発注先コード": "V001", "発注先": "合同会社アトリエ蒼", "件名": "取消" }),
  row(LH, {})];
const lines = [NH,
  line("ARC-POX-2026-0001", "1", "1", "BS-001", "炎の竜", "30,000", "2027/01/25"),
  line("ARC-POX-2026-0001", "2", "1", "BS-001", "炎の竜", "¥35,000", "2027/02/05"),
  line("ARC-POX-2026-0001", "2", "2", "BS-003", "雷の魔導士", "40000", "2027/02/05"),
  line("ARC-POX-2026-0002", "1", "1", "OP-010", "船長", "50000", "2027/01/20")];
const vendors = [VH, row(VH, { "取引先コード": "V001", "名称（紙に書く名前）": "合同会社アトリエ蒼", [PARTY_ID_COLUMN]: "3" })];
const reader = { values: async (_id: string, sheet?: string) => (sheet === "明細" ? lines : sheet === "取引先" ? vendors : ledger) };
const SHEET = "1HjoMC0ZyTsA-R7dPIEdvikeMFdscPhD6goLvYnY9RGg";

test("台帳・明細・取引先を読む：いまの版の明細だけ使う。品目は作品なしの委託料の条件（請負・固定額・成果物は発注者）になる", () => {
  const orders = parsePoLedger(ledger, lines, vendors);
  assert.equal(orders.length, 3, "発注番号の無い行は飛ばす");
  assert.deepEqual(orders[0].lines.map((l) => [l.itemNo, l.amount, l.due]), [["BS-001", 35000, "2027-02-05"], ["BS-003", 40000, "2027-02-05"]]);
  assert.equal(orders[0].vendor?.partyId, 3);
  const c = conditionInputOf(orders[0], orders[0].lines[0], 3).input!;
  assert.deepEqual([c.kind, c.direction, c.workId, c.pricingModel, c.flatAmount, c.deliveryDue, c.contractForm, c.deliverableOwnership, c.orderNo, c.settlementMode],
    ["service", "in", null, "fixed", 35000, "2027-02-05", "請負", "orderer", "ARC-POX-2026-0001", "once"]);
  assert.equal(c.name, "BS BS-001 炎の竜");
  assert.match(c.paymentTerms!, /支払期日 2027-02-20（締め日 2027-01-31）/);
  assert.match(c.spec!, /レアリティ：SR\n作家：蒼/);
  assert.match(conditionInputOf(orders[0], { ...orders[0].lines[0], amount: null, due: null }, 3).errors.join("・"), /報酬が読めません・納期が読めません/);
  assert.deepEqual(["発行済", "業務完了", "取消", "下書き"].map(stateOf), ["active", "active", "void", null]);
  assert.deepEqual([yen("¥30,000"), yen("３０００円"), yen(""), yen("abc")], [30000, 3000, null, null]);
  assert.throws(() => parsePoLedger([["番号"]], [], []), /シート「台帳」に見出し「発注番号」/);
  assert.match(parsePoLedgerSettings({ enabled: true }).errors.join(), /ID（または URL）を入れて/);
});

test("取り込み：新しい発注は台帳と条件に入る。取引先が決まらない発注は飛ばし、取消は入れない。試しに見るは書かない", async () => {
  const db = (preview: boolean) => new FakeDatabase((t, p) => {
    if (t.includes("FROM settings WHERE key")) return [{ value: { enabled: !preview, spreadsheetId: SHEET } }];
    if (t.includes("FROM orders o WHERE o.order_no")) return [];
    if (t.includes("FROM parties WHERE id = $1")) return Number(p[0]) === 3 ? [{ id: 3, name: "合同会社アトリエ蒼", status: "active" }] : [];
    if (t.includes("FROM parties WHERE status <> 'merged'")) return [];
    if (t.includes("INSERT INTO orders")) return [{ id: 70 }];
    return undefined;
  });
  const made: any[] = [];
  const writer = { createWithin: async (_c: unknown, input: any) => { made.push(input); return { id: 100 + made.length, conditionNo: null }; },
                   updateEconomics: async () => undefined, void: async () => undefined };
  const pre = db(true);
  const r = await new PoLedgerSync(pre, reader, writer).run({ preview: true });
  assert.deepEqual(r.created, [{ orderNo: "ARC-POX-2026-0001", party: "合同会社アトリエ蒼", lines: 2, total: 75000 }]);
  assert.deepEqual(r.skipped.map((s) => s.orderNo), ["ARC-POX-2026-0002"]);
  assert.match(r.skipped[0].reason, /取引先にありません/);
  assert.equal(r.unchanged, 1, "取り込む前に取り消された発注");
  assert.equal(pre.find("INSERT INTO orders"), undefined, "試しに見るは書かない");
  assert.equal(made.length, 0);

  const real = db(false);
  await new PoLedgerSync(real, reader, writer).run();
  const ins = real.find("INSERT INTO orders")!;
  assert.deepEqual([ins.params[0], ins.params[2], ins.params[4], ins.params[5], ins.params[6]],
    ["ARC-POX-2026-0001", 3, "gas_po_ledger", "https://drive.example/po1", 2]);
  assert.match(ins.text, /'fixed', 'active'/);
  assert.equal(made.length, 2);
  assert.ok(made.every((c) => c.workId === null && c.kind === "service"), "作品には当てない");
  const lineIns = real.queries.filter((c) => c.text.includes("INSERT INTO order_lines"));
  assert.deepEqual(lineIns.map((c) => [c.params[1], c.params[2], c.params[4]]), [[101, 1, "BS-001|炎の竜"], [102, 2, "BS-003|雷の魔導士"]]);
});

test("訂正：版が上がったら鍵で突き合わせて、変わった条件を直し、無くなった品目を無効にし、増えた品目を足す。版が同じなら触らない", async () => {
  const db = (rev: number) => new FakeDatabase((t, p) => {
    if (t.includes("FROM settings WHERE key")) return [{ value: { enabled: true, spreadsheetId: SHEET } }];
    if (t.includes("FROM orders o WHERE o.order_no")) {
      return p[0] === "ARC-POX-2026-0001" ? [{ id: 70, state: "active", counterparty_id: 3, source_system: "gas_po_ledger",
                                               source_url: "https://drive.example/po1", source_revision: rev, source_state: "発行済" }] : [];
    }
    if (t.includes("FROM parties WHERE id = $1")) return [{ id: 3, name: "合同会社アトリエ蒼", status: "active" }];
    if (t.includes("FROM parties WHERE status <> 'merged'")) return [];
    if (t.includes("FROM order_lines l JOIN conditions c")) return [
      { source_key: "BS-001|炎の竜", line_no: 1, id: 101, condition_no: "CL-1", flat_amount: "30000", delivery_due: "2027-01-25",
        payment_terms: "支払期日 2027-02-20（締め日 2027-01-31）", spec: "レアリティ：SR\n作家：蒼" },
      { source_key: "BS-002|氷の騎士", line_no: 2, id: 102, condition_no: "CL-2", flat_amount: "60000", delivery_due: "2027-01-25", payment_terms: null, spec: null }];
    if (t.includes("max(line_no)")) return [{ n: 2 }];
    return undefined;
  });
  const calls: any[] = [];
  const writer = { createWithin: async (_c: unknown, input: any) => { calls.push(["create", input.name]); return { id: 103, conditionNo: null }; },
                   updateEconomics: async (id: number, patch: any) => { calls.push(["update", id, patch]); },
                   void: async (id: number) => { calls.push(["void", id]); } };
  const d = db(1);
  const r = await new PoLedgerSync(d, reader, writer).run();
  assert.deepEqual(r.updated[0].changes, ["BS-001 炎の竜：報酬 30000 → 35000・納期 2027-01-25 → 2027-02-05", "品目を取りやめ：CL-2", "品目を追加：BS-003 雷の魔導士"]);
  assert.deepEqual(calls, [["update", 101, { flatAmount: 35000, deliveryDue: "2027-02-05" }], ["void", 102], ["create", "BS BS-003 雷の魔導士"]]);
  assert.deepEqual(d.find("DELETE FROM order_lines")!.params, [70, "BS-002|氷の騎士"]);
  assert.equal(d.find("UPDATE orders SET source_url")!.params[2], 2);

  calls.length = 0;
  const same = db(2);
  const r2 = await new PoLedgerSync(same, reader, writer).run();
  assert.equal(r2.updated.length, 0);
  assert.equal(calls.length, 0, "同じ版は入れ直さない（アプリで直した値を守る）");
});

test("アプリで作った同じ番号の台帳には触らない。外から来た台帳はアプリから発行しない", async () => {
  const d = new FakeDatabase((t) => {
    if (t.includes("FROM settings WHERE key")) return [{ value: { enabled: true, spreadsheetId: SHEET } }];
    if (t.includes("FROM orders o WHERE o.order_no")) return [{ id: 5, state: "active", counterparty_id: 3, source_system: null }];
    return undefined;
  });
  const writer = { createWithin: async () => { throw new Error("x"); }, updateEconomics: async () => undefined, void: async () => undefined };
  const r = await new PoLedgerSync(d, reader, writer).run();
  assert.equal(r.skipped.length, 3);
  assert.match(r.skipped[0].reason, /発注書ツールから来たものではないので触らない/);
  assert.match(fs.readFileSync(new URL("../orders/service.ts", import.meta.url), "utf8"), /発注書の作成ツール（GAS）で発行しています/);
});
