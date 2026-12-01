import test from "node:test";
import assert from "node:assert/strict";
import { FakeDatabase } from "../core/fake-db.js";
import { parseLedger, parseSaleLedgerSettings, planOf, SaleLedgerSync, statusOf, ymd } from "./sale-ledger.js";

/** GAS（Config.gs の LEDGER_COLS）の見出しそのまま。 */
export const HEADER = ["書類番号", "種類", "作成日時", "作成者", "締結日", "相手方の名称", "相手方の住所", "相手方の代表者", "相手方の担当者",
  "相手方のメール", "相手方の電話", "相手方のCC", "当社の担当者", "当社のメール", "当社の電話", "個別契約の成立方法", "回答期限（営業日）",
  "納入費用・送料", "送料の基準額（円）", "検品期間（営業日）", "所有権の移転時期", "締めの基準日", "締日", "支払日", "決済方法",
  "前払いの期限（日）", "取引限度額（万円）", "保証金", "保証金の額（万円）", "相手方の振込先", "振込手数料の負担", "相手方のインボイス登録番号",
  "当社の振込先", "当社の登録番号", "有効期間（年）", "更新拒絶の通知期限（か月前）", "中途解約予告期間（か月）", "履行の催告期間（営業日）",
  "在庫販売期間", "在庫販売期間（か月）", "特約事項", "状態", "GoogleドキュメントURL", "PDF URL", "入力内容（JSON）", "承認ルート",
  "クラウドサイン書類ID", "送信依頼日時", "送信依頼者", "メモ（差戻し理由など）"];
const row = (over: Record<string, string>) => HEADER.map((h) => over[h] ?? "");
const values = [HEADER,
  row({ "書類番号": "ARC-PUR-2026-0001", "種類": "買主版", "締結日": "2026/12/01", "相手方の名称": "株式会社 みなと商会", "状態": "締結済",
        "PDF URL": "https://drive.example/pdf1", "有効期間（年）": "1", "更新拒絶の通知期限（か月前）": "1" }),
  row({ "書類番号": "ARC-SAL-2026-0001", "種類": "売主版・掛売", "締結日": "（空欄）", "相手方の名称": "未登録の会社", "状態": "送信依頼中" }),
  row({ "書類番号": "ARC-SAL-2026-0002", "種類": "売主版・前払／代引", "相手方の名称": "みなと商会", "状態": "取消" }),
  row({})];

test("台帳を見出しの名前で読む（書類番号の無い行は飛ばす）。日付・状態・期間を契約の値にする", () => {
  const rows = parseLedger(values);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].contractDate, "2026-12-01");
  assert.equal(rows[1].contractDate, null, "「（空欄）」は日付なし");
  const p = planOf(rows[0]);
  assert.deepEqual([p.direction, p.status, p.executedOn, p.effectiveOn, p.expiresOn, p.autoRenewal, p.renewalMonths, p.sourceUrl],
    ["in", "executed", "2026-12-01", "2026-12-01", "2027-11-30", true, 12, "https://drive.example/pdf1"]);
  assert.equal(planOf(rows[1]).direction, "out", "売主版は当社が売る（OUT）");
  assert.deepEqual(["作成済", "送信依頼中", "送信済", "締結済", "取消", "却下", "差戻し"].map(statusOf),
    ["draft", "negotiating", "negotiating", "executed", null, null, "draft"]);
  assert.equal(ymd("2026年3月5日"), "2026-03-05");
  assert.throws(() => parseLedger([["番号", "名前"]]), /見出しが見つかりません（書類番号・種類・相手方の名称・状態）/);
});

test("設定：URL を貼っても ID に直す。取り込むなら ID が要る", () => {
  assert.equal(parseSaleLedgerSettings({ spreadsheetId: "https://docs.google.com/spreadsheets/d/1HjoMC0ZyTsA-R7dPIEdvikeMFdscPhD6goLvYnY9RGg/edit?gid=0#gid=0" }).value.spreadsheetId,
    "1HjoMC0ZyTsA-R7dPIEdvikeMFdscPhD6goLvYnY9RGg");
  assert.match(parseSaleLedgerSettings({ enabled: true }).errors.join(), /ID（または URL）を入れて/);
});

test("取り込み：新しい番号は登録、相手先が決まらない行と取消は取り込まない。試しに見るは書かない", async () => {
  const db = (preview: boolean) => new FakeDatabase((t, p) => {
    if (t.includes("FROM settings WHERE key")) return [{ value: { enabled: !preview, spreadsheetId: "1HjoMC0ZyTsA-R7dPIEdvikeMFdscPhD6goLvYnY9RGg" } }];
    if (t.includes("FROM agreements WHERE agreement_no")) return [];
    if (t.includes("FROM parties WHERE status <> 'merged'")) return String(p[0]) === "株式会社みなと商会" ? [{ id: 4, name: "株式会社 みなと商会" }] : [];
    if (t.includes("INSERT INTO agreements")) return [{ id: 70 }];
    return undefined;
  });
  const reader = { values: async () => values };
  const pre = db(true);
  const r = await new SaleLedgerSync(pre, reader).run({ preview: true });
  assert.deepEqual(r.created, [{ docNo: "ARC-PUR-2026-0001", party: "株式会社 みなと商会", status: "executed" }]);
  assert.deepEqual(r.skipped.map((s) => s.docNo), ["ARC-SAL-2026-0001", "ARC-SAL-2026-0002"]);
  assert.match(r.skipped[0].reason, /取引先にありません/);
  assert.match(r.skipped[1].reason, /取消/);
  assert.equal(pre.find("INSERT INTO agreements"), undefined, "試しに見るは書かない");
  const real = db(false);
  await new SaleLedgerSync(real, reader).run();
  const ins = real.find("INSERT INTO agreements")!;
  assert.deepEqual(ins.params.slice(0, 5), ["ARC-PUR-2026-0001", "商品売買基本契約書（買主版）", 4, "in", "executed"]);
  assert.match(ins.text, /'master', 'sale', \$12, \$13/);
});

test("すでに取り込んだ契約は状態・締結日を合わせる。ほかで登録した同じ番号には触らない。止めてあれば流さない", async () => {
  const mk = (existing: Record<string, unknown>, enabled = true) => new FakeDatabase((t) => {
    if (t.includes("FROM settings WHERE key")) return [{ value: { enabled, spreadsheetId: "1HjoMC0ZyTsA-R7dPIEdvikeMFdscPhD6goLvYnY9RGg" } }];
    if (t.includes("FROM agreements WHERE agreement_no")) return [{ id: 70, status: "negotiating", executed_on: null, effective_on: null, expires_on: null, source_url: null, ...existing }];
    return undefined;
  });
  const reader = { values: async () => [HEADER, values[1]] };
  const a = mk({ source_system: "gas_sale_ledger" });
  const r = await new SaleLedgerSync(a, reader).run();
  assert.deepEqual(r.updated[0].changes.slice(0, 2), ["状態 negotiating → executed", "締結日 2026-12-01"]);
  assert.ok(a.find("UPDATE agreements SET status = $2"));
  const other = await new SaleLedgerSync(mk({ source_system: null }), reader).run();
  assert.match(other.skipped[0].reason, /GAS の台帳から来たものではない/);
  const off = await new SaleLedgerSync(mk({ source_system: "gas_sale_ledger" }, false), reader).run();
  assert.equal(off.ran, false);
});
