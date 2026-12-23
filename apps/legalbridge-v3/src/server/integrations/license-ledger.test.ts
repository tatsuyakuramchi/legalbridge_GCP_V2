import test from "node:test";
import fs from "node:fs";
import assert from "node:assert/strict";
import { FakeDatabase } from "../core/fake-db.js";
import type { ConditionInput, EconomicsPatch } from "../conditions/write-service.js";
import { CONDITION_HEADER, conditionInputOf, cycleOf, kindOf, LEDGER_HEADER, ledgerStatusOf, LicenseLedgerSync, parseLicenseLedger,
         parseLicenseLedgerSettings } from "./license-ledger.js";
import { GasDirectoryExport, DIRECTORY_SHEETS } from "./gas-directory.js";
import { parseLedger, SaleLedgerSync } from "./sale-ledger.js";

const SHEET = "1HjoMC0ZyTsA-R7dPIEdvikeMFdscPhD6goLvYnY9RGg";
const row = (header: readonly string[], over: Record<string, string>) => header.map((h) => over[h] ?? "");
const L = (over: Record<string, string>) => row(LEDGER_HEADER, over);
const C = (over: Record<string, string>) => row(CONDITION_HEADER, over);

/** 条件の登録・改訂を記録するだけの口。 */
function writer() {
  const created: ConditionInput[] = [];
  const revised: Array<{ id: number; patch: EconomicsPatch; from: string | null | undefined }> = [];
  return { created, revised,
    createWithin: async (_c: unknown, input: ConditionInput) => { created.push(input); return { id: 900 + created.length, conditionNo: `CL-2026-0000${created.length}` }; },
    updateEconomics: async (id: number, patch: EconomicsPatch, _a: string, from?: string | null) => { revised.push({ id, patch, from }); return {}; } };
}
const reader = (ledger: unknown[][], conds: unknown[][]) => ({ values: async (_id: string, sheet?: string) => (sheet === "条件" ? conds : ledger) });
type Responder = (t: string, p: unknown[]) => Array<Record<string, unknown>> | undefined;
const db = (extra: Responder) => new FakeDatabase((t, p) => {
  if (t.includes("FROM settings WHERE key")) return [{ value: { enabled: true, spreadsheetId: SHEET } }];
  return extra(t, p);
});

test("種類と状態を読む。通知書は「通知済」で完了、取消・却下は取り込まない", () => {
  assert.deepEqual(["個別条件書", "延長合意", "更新確認", "条件変更", "不更新通知", "解除合意"].map((k) => kindOf(k)?.kind),
    ["terms", "extend", "extend", "amend", "decline", "terminate"]);
  assert.deepEqual(kindOf("再許諾先の追加（承諾書）"), { kind: "partner", consent: true, oem: false });
  assert.deepEqual(kindOf("OEM先の追加（通知書）"), { kind: "partner", consent: false, oem: true });
  assert.equal(kindOf("見積書"), null);
  assert.deepEqual(["作成済", "承認待ち", "送信済", "締結済", "通知済", "取消", "差戻し"].map(ledgerStatusOf),
    ["draft", "negotiating", "negotiating", "executed", "executed", null, "draft"]);
});

test("設定：標準の範囲を読む。下限が上限を超えたら止める", () => {
  const ok = parseLicenseLedgerSettings({ spreadsheetId: `https://docs.google.com/spreadsheets/d/${SHEET}/edit`, standard: { rateMaxPct: "12" } });
  assert.equal(ok.value.spreadsheetId, SHEET);
  assert.equal(ok.value.standard.rateMaxPct, 12);
  assert.equal(ok.value.standard.reviewTermination, true, "解除合意は既定で法務が確認");
  assert.match(parseLicenseLedgerSettings({ standard: { rateMinPct: 20 } }).errors.join(), /下限が上限を超えて/);
});

test("条件の行：料率は百万分率に、地域・言語は範囲に。全世界は範囲なし。足りないものは理由で返す", () => {
  const rows = parseLicenseLedger([[...LEDGER_HEADER], L({ "書類番号": "ARC-GLT-2026-0001", "種類": "個別条件書", "状態": "作成済" })],
    [[...CONDITION_HEADER],
     C({ "書類番号": "ARC-GLT-2026-0001", "作品ID": "12", "利用区分": "再許諾", "独占": "非独占", "再許諾": "可", "事前承諾": "不要", "算定方式": "売上×料率",
         "料率（%）": "7.5", "最低保証（円）": "100,000", "地域": "日本、台湾", "言語": "全言語", "計算の基礎": "卸売価格" }),
     C({ "書類番号": "ARC-GLT-2026-0001", "算定方式": "売上×料率" })]);
  const base = { partyId: 4, agreementId: null, direction: "in" as const, termStart: "2027-01-01", termEnd: "2029-12-31" };
  const made = conditionInputOf(rows[0].conditions[0], base).input!;
  assert.deepEqual([made.ratePpm, made.mgAmount, made.usageType, made.sublicenseConsent, made.exclusivity, made.termEnd],
    [75000, 100000, "sublicense", "covered", "non_exclusive", "2029-12-31"]);
  assert.deepEqual(made.scopes, [{ scopeType: "region", label: "日本", code: null }, { scopeType: "region", label: "台湾", code: null }]);
  assert.match(made.notes ?? "", /計算の基礎：卸売価格/);
  assert.deepEqual(conditionInputOf(rows[0].conditions[1], base).errors, ["作品ID がありません（一覧の「作品」から選んでください）", "料率がありません"]);
});

test("個別条件書：締結前は器だけ。締結済になったら条件を同じトランザクションで登録する。試しに見るは書かない", async () => {
  const conds = [[...CONDITION_HEADER], C({ "書類番号": "ARC-GLT-2026-0001", "作品ID": "12", "利用区分": "自社製造・自社販売", "料率（%）": "6" })];
  const ledger = (status: string) => [[...LEDGER_HEADER], L({ "書類番号": "ARC-GLT-2026-0001", "種類": "個別条件書", "状態": status, "取引先ID": "4",
    "対象の契約番号": "ARC-LIC-2026-0003", "締結日": "2026/12/20", "開始日": "2027/01/01", "終了日": "2029/12/31", "PDF URL": "https://drive.example/a" })];
  const base: Responder = (t, p) => {
    if (t.includes("FROM parties WHERE id")) return [{ id: 4, name: "ボドゲ工房", status: "active" }];
    if (t.includes("FROM agreements WHERE agreement_no") && p[0] === "ARC-LIC-2026-0003") return [{ id: 30, kind: "master", counterparty_id: 4, status: "executed" }];
    if (t.includes("FROM works WHERE id = ANY")) return [{ id: 12, title: "森の宝石" }];
    if (t.includes("INSERT INTO agreements")) return [{ id: 71 }];
    return undefined;
  };
  // 送信済：器だけ（交渉中）。条件は登録しない。
  const w1 = writer();
  const d1 = db((t, p) => (t.includes("FROM agreements WHERE agreement_no") && p[0] === "ARC-GLT-2026-0001" ? [] : base(t, p)));
  const r1 = await new LicenseLedgerSync(d1, reader(ledger("送信済"), conds), w1).run();
  assert.deepEqual(r1.created, [{ docNo: "ARC-GLT-2026-0001", kind: "個別条件書", party: "ボドゲ工房", status: "negotiating" }]);
  const ins = d1.find("INSERT INTO agreements")!;
  assert.deepEqual([ins.params[2], ins.params[3], ins.params[4], ins.params[5], ins.params[6], ins.params[14]], [4, "in", "negotiating", "supplement", 30, "gas_license_ledger"]);
  assert.equal(ins.params[1], "個別利用許諾条件書（森の宝石）");
  assert.equal(w1.created.length, 0);
  assert.deepEqual(r1.applied, []);
  // 締結済：状態を合わせ、条件を器（71）に付けて登録する。
  const w2 = writer();
  const d2 = db((t, p) => (t.includes("FROM agreements WHERE agreement_no") && p[0] === "ARC-GLT-2026-0001"
    ? [{ id: 71, status: "negotiating", source_system: "gas_license_ledger", source_url: "https://drive.example/a" }] : base(t, p)));
  const r2 = await new LicenseLedgerSync(d2, reader(ledger("締結済"), conds), w2).run();
  assert.deepEqual(r2.updated, [{ docNo: "ARC-GLT-2026-0001", changes: ["状態 negotiating → executed"] }]);
  assert.deepEqual(r2.applied, [{ docNo: "ARC-GLT-2026-0001", what: ["条件 1 本を登録"] }]);
  assert.deepEqual([w2.created[0].agreementId, w2.created[0].ratePpm, w2.created[0].workId, w2.created[0].termStart], [71, 60000, 12, "2027-01-01"]);
  assert.ok(w2.created[0].name, "名前は作品と利用区分から付く");
  // 締結済のあとは入れ直さない。
  const w3 = writer();
  const d3 = db((t, p) => (t.includes("FROM agreements WHERE agreement_no") && p[0] === "ARC-GLT-2026-0001"
    ? [{ id: 71, status: "executed", source_system: "gas_license_ledger", source_url: "https://drive.example/a" }] : base(t, p)));
  const r3 = await new LicenseLedgerSync(d3, reader(ledger("締結済"), conds), w3).run();
  assert.equal(r3.unchanged, 1);
  assert.equal(w3.created.length, 0);
  // 試しに見るは書かない。
  const w4 = writer();
  const d4 = db((t, p) => (t.includes("FROM agreements WHERE agreement_no") && p[0] === "ARC-GLT-2026-0001" ? [] : base(t, p)));
  const r4 = await new LicenseLedgerSync(d4, reader(ledger("締結済"), conds), w4).run({ preview: true });
  assert.deepEqual(r4.applied, [{ docNo: "ARC-GLT-2026-0001", what: ["条件 1 本を登録"] }]);
  assert.equal(d4.find("INSERT INTO agreements"), undefined);
  assert.equal(w4.created.length, 0);
});

test("個別条件書：同じ作品・相手先・利用区分の生きた条件があれば入れない。報告の周期は決済の型に入る", async () => {
  const ledger = [[...LEDGER_HEADER], L({ "書類番号": "ARC-GLT-2026-0005", "種類": "個別条件書", "状態": "締結済", "取引先ID": "4", "開始日": "2027/01/01", "終了日": "2029/12/31" })];
  const one = (extra: Record<string, string>) => [[...CONDITION_HEADER], C({ "書類番号": "ARC-GLT-2026-0005", "作品ID": "12", "利用区分": "自社製造・自社販売", "料率（%）": "6", ...extra })];
  const base = (clash: boolean): Responder => (t, p) => {
    if (t.includes("FROM parties WHERE id")) return [{ id: 4, name: "ボドゲ工房", status: "active" }];
    if (t.includes("FROM agreements WHERE agreement_no")) return [];
    if (t.includes("c.target_party_id IS NULL")) { assert.deepEqual(p, [12, 4, "in", "in_house", "2027-01-01"]); return clash ? [{ condition_no: "CL-2026-00010" }] : []; }
    if (t.includes("FROM works WHERE id = ANY")) return [{ id: 12, title: "森の宝石" }];
    if (t.includes("INSERT INTO agreements")) return [{ id: 72 }];
    return undefined;
  };
  const w1 = writer();
  const r1 = await new LicenseLedgerSync(db(base(true)), reader(ledger, one({})), w1).run();
  assert.match(r1.skipped[0].reason, /同じ相手先・同じ利用区分の条件（CL-2026-00010）が既にあります/);
  assert.equal(w1.created.length, 0);
  const w2 = writer();
  const r2 = await new LicenseLedgerSync(db(base(false)), reader(ledger, one({ "報告の周期": "四半期" })), w2).run();
  assert.deepEqual(r2.skipped, []);
  assert.deepEqual([w2.created[0].settlementMode, w2.created[0].settlementCycle, w2.created[0].notes], ["term_bound", "quarter", null]);
  // 同じ書面の中で 2 行
  const two = [...one({}), C({ "書類番号": "ARC-GLT-2026-0005", "作品ID": "12", "利用区分": "自社製造・自社販売", "料率（%）": "8" })];
  const r3 = await new LicenseLedgerSync(db(base(false)), reader(ledger, two), writer()).run();
  assert.match(r3.skipped[0].reason, /同じ作品・同じ利用区分の行が 2 つ/);
  assert.deepEqual(["四半期", "半期", "年", "月", "毎月", "製造ごと"].map(cycleOf), ["quarter", "half_year", "year", "month", "month", null]);
});

test("取り込まない行：アプリで登録した同じ番号、作品が無い、基本契約の相手先違い、条件の行なし", async () => {
  const ledger = [[...LEDGER_HEADER],
    L({ "書類番号": "ARC-ILT-2026-0009", "種類": "個別条件書", "状態": "締結済", "取引先ID": "4" }),
    L({ "書類番号": "ARC-GLT-2026-0002", "種類": "個別条件書", "状態": "作成済", "取引先ID": "4" }),
    L({ "書類番号": "ARC-GLT-2026-0003", "種類": "個別条件書", "状態": "作成済", "取引先ID": "4", "対象の契約番号": "ARC-LIC-2026-0008" }),
    L({ "書類番号": "ARC-GLT-2026-0004", "種類": "個別条件書", "状態": "作成済", "取引先ID": "4" })];
  const conds = [[...CONDITION_HEADER], C({ "書類番号": "ARC-GLT-2026-0002", "作品ID": "99", "料率（%）": "6" }),
    C({ "書類番号": "ARC-GLT-2026-0003", "作品ID": "12", "料率（%）": "6" })];
  const d = db((t, p) => {
    if (t.includes("FROM agreements WHERE agreement_no")) {
      if (p[0] === "ARC-ILT-2026-0009") return [{ id: 5, status: "executed", source_system: null }];
      if (p[0] === "ARC-LIC-2026-0008") return [{ id: 31, kind: "master", counterparty_id: 8, status: "executed" }];
      return [];
    }
    if (t.includes("FROM parties WHERE id")) return [{ id: 4, name: "ボドゲ工房", status: "active" }];
    if (t.includes("FROM works WHERE id = ANY")) return [];
    return undefined;
  });
  const r = await new LicenseLedgerSync(d, reader(ledger, conds), writer()).run();
  assert.deepEqual(r.skipped.map((s) => s.docNo), ["ARC-ILT-2026-0009", "ARC-GLT-2026-0002", "ARC-GLT-2026-0003", "ARC-GLT-2026-0004"]);
  assert.match(r.skipped[0].reason, /触らない/);
  assert.match(r.skipped[1].reason, /作品ID 99 が作品の台帳にありません/);
  assert.match(r.skipped[2].reason, /相手先が違います/);
  assert.match(r.skipped[3].reason, /条件の行がありません/);
  assert.equal(d.find("INSERT INTO agreements"), undefined);
});

/** 元の契約（個別契約 40。基本契約 30 の下）と、その条件 2 本。 */
const target: Responder = (t, p) => {
  if (t.includes("FROM agreements a JOIN parties p") && p[0] === "ARC-ILT-2026-0001") {
    return [{ id: 40, agreement_no: "ARC-ILT-2026-0001", kind: "supplement", status: "executed", direction: "in", counterparty_id: 4, parent_id: 30,
              expires_on: "2026-12-31", party_name: "ボドゲ工房" }];
  }
  if (t.includes("FROM agreements WHERE agreement_no")) return [];
  if (t.includes("SELECT c.id FROM conditions c LEFT JOIN agreements a")) return [{ id: 501 }, { id: 502 }];
  if (t.includes("INSERT INTO agreements")) return [{ id: 80 }];
  return undefined;
};

test("延長合意：元の契約と条件に更新（新しい終了日）を記録する。根拠は台帳の書面", async () => {
  const ledger = [[...LEDGER_HEADER], L({ "書類番号": "ARC-GLE-2026-0001", "種類": "延長合意", "状態": "締結済", "対象の契約番号": "ARC-ILT-2026-0001",
    "締結日": "2026/12/15", "新しい終了日": "2028/12/31" })];
  const d = db(target);
  const r = await new LicenseLedgerSync(d, reader(ledger, []), writer()).run();
  assert.deepEqual(r.applied, [{ docNo: "ARC-GLE-2026-0001", what: ["終了日を 2028-12-31 に更新"] }]);
  const ins = d.find("INSERT INTO agreements")!;
  assert.deepEqual([ins.params[5], ins.params[6]], ["supplement", 30], "延長の書面は基本契約の下の補助文書");
  const ev = d.all("INSERT INTO term_events");
  assert.deepEqual(ev.map((e) => [e.text.includes("'agreement'") ? "agreement" : "condition", e.params[0], e.params[1], e.params[2], e.params[3]]),
    [["agreement", 40, "2026-12-15", "2028-12-31", 80], ["condition", 501, "2026-12-15", "2028-12-31", 80], ["condition", 502, "2026-12-15", "2028-12-31", 80]]);
  // 新しい終了日が、いまの満了日より後でなければ取り込まない。
  const bad = [[...LEDGER_HEADER], L({ "書類番号": "ARC-GLE-2026-0002", "種類": "延長合意", "状態": "締結済", "対象の契約番号": "ARC-ILT-2026-0001", "新しい終了日": "2026/06/30" })];
  assert.match((await new LicenseLedgerSync(db(target), reader(bad, []), writer()).run()).skipped[0].reason, /より後ではありません/);
});

test("条件変更：いまの値と違うところだけ改訂する。適用開始日を渡す", async () => {
  const ledger = [[...LEDGER_HEADER], L({ "書類番号": "ARC-GLA-2026-0001", "種類": "条件変更", "状態": "締結済", "対象の契約番号": "ARC-ILT-2026-0001", "締結日": "2026/12/15" })];
  const conds = [[...CONDITION_HEADER],
    C({ "書類番号": "ARC-GLA-2026-0001", "条件番号": "CL-2026-00011", "料率（%）": "8", "最低保証（円）": "200000", "適用開始日": "2027/04/01" }),
    C({ "書類番号": "ARC-GLA-2026-0001", "条件番号": "CL-2026-00012", "料率（%）": "6" })];
  const w = writer();
  const d = db((t, p) => {
    if (t.includes("FROM conditions") && t.includes("condition_no = $1 OR")) {
      return [{ id: p[0] === "CL-2026-00011" ? 501 : 502, counterparty_id: 4, status: "active", rate_ppm: 60000, mg_amount: 200000 }];
    }
    return target(t, p);
  });
  const r = await new LicenseLedgerSync(d, reader(ledger, conds), w).run();
  assert.deepEqual(w.revised, [{ id: 501, patch: { ratePpm: 80000 }, from: "2027-04-01" }], "同じ値（最低保証・2 本目の料率）は改訂しない");
  assert.deepEqual(r.applied[0].what, ["条件 CL-2026-00011 を改訂（料率 8%）"]);
  assert.equal(d.all("INSERT INTO term_events").length, 0, "終了日を変えないので更新は記録しない");
});

test("解除合意：契約を解除にし、条件の終了日を解除日に合わせ、先の予定を取り消す", async () => {
  const ledger = [[...LEDGER_HEADER], L({ "書類番号": "ARC-GLX-2026-0001", "種類": "解除合意", "状態": "締結済", "対象の契約番号": "ARC-ILT-2026-0001",
    "締結日": "2026/12/15", "解除日": "2027/03/31", "在庫販売期間（か月）": "6", "清算の内容": "前払保証は返還しない" })];
  const d = db((t, p) => (t.includes("UPDATE agreements SET status = 'terminated'") ? [{ id: 40 }] : target(t, p)));
  const r = await new LicenseLedgerSync(d, reader(ledger, []), writer()).run();
  assert.deepEqual(r.applied[0].what, ["2027-03-31 で解除（条件の終了日を合わせる）"]);
  const ins = d.find("INSERT INTO agreements")!;
  assert.deepEqual([ins.params[5], ins.params[10]], ["termination", "2027-03-31"]);
  assert.deepEqual(d.find("UPDATE agreements SET status = 'terminated'")!.params, [40, "2027-03-31"]);
  assert.deepEqual(d.all("UPDATE conditions SET term_end").map((q) => q.params), [[501, "2027-03-31"], [502, "2027-03-31"]]);
  assert.equal(d.all("DELETE FROM condition_schedules").length, 2);
  const ev = d.all("INSERT INTO term_events");
  assert.equal(ev.length, 3);
  assert.match(String(ev[0].params[3]), /在庫販売期間 6 か月／清算：前払保証は返還しない/);
  // 送信済のうちは器だけ。解除は効かせない。
  const pending = [[...LEDGER_HEADER], L({ "書類番号": "ARC-GLX-2026-0002", "種類": "解除合意", "状態": "承認待ち", "対象の契約番号": "ARC-ILT-2026-0001", "解除日": "2027/03/31" })];
  const d2 = db(target);
  await new LicenseLedgerSync(d2, reader(pending, []), writer()).run();
  assert.equal(d2.find("UPDATE agreements SET status = 'terminated'"), undefined);
  assert.equal(d2.find("INSERT INTO agreements")!.params[10], null);
});

test("再許諾先の追加：承諾が要る条件に通知書では足せない。料率が違えば、その相手先だけの条件を足す", async () => {
  const cond = (consent: string | null): Responder => (t, p) => {
    if (t.includes("FROM conditions WHERE condition_no = $1 LIMIT 1")) {
      return [{ id: 501, agreement_id: 40, counterparty_id: 4, direction: "in", work_id: 12, rate_ppm: 60000, term_end: "2029-12-31",
                sublicense_consent: consent, sublicensable: true, usage_type: "sublicense" }];
    }
    if (t.includes("FROM parties WHERE id")) return [{ id: 9, name: "Taipei Games" }];
    if (t.includes("SELECT title FROM works")) return [{ title: "森の宝石" }];
    return target(t, p);
  };
  const line = (kind: string, status: string, rate: string) => [[...LEDGER_HEADER], L({ "書類番号": "ARC-GLS-2026-0001", "種類": kind, "状態": status,
    "対象の契約番号": "ARC-ILT-2026-0001", "対象の条件番号": "CL-2026-00011", "追加する相手先の取引先ID": "9", "許諾地域": "台湾", "許諾言語": "繁体字中国語",
    "追加する相手先の料率（%）": rate, "追加の開始日": "2027/02/01" })];
  const no = await new LicenseLedgerSync(db(cond(null)), reader(line("再許諾先の追加（通知書）", "通知済", "6"), []), writer()).run();
  assert.match(no.skipped[0].reason, /事前の承諾が要ります。通知書で足すなら法務の承認が要ります/);
  // 法務が承認した通知書（作成ツールが範囲外にして承認を通したもの）は入れる。
  const approved = line("再許諾先の追加（通知書）", "通知済", "6"); approved[1][LEDGER_HEADER.indexOf("範囲の判定")] = "範囲外";
  const ok = await new LicenseLedgerSync(db(cond(null)), reader(approved, []), writer()).run();
  assert.deepEqual(ok.skipped, []);
  // 通知でよい条件・料率は同じ：文書として記録するだけ。
  const w1 = writer();
  const d1 = db(cond("covered"));
  const same = await new LicenseLedgerSync(d1, reader(line("再許諾先の追加（通知書）", "通知済", "6"), []), w1).run();
  assert.deepEqual(same.applied[0].what, ["再許諾先「Taipei Games」を記録", "条件 CL-2026-00011"]);
  assert.equal(d1.find("INSERT INTO agreements")!.params[5], "document");
  assert.equal(w1.created.length, 0);
  // 承諾書・料率が違う：相手先だけに効く条件を、元の条件の契約に足す。
  const w2 = writer();
  const diff = await new LicenseLedgerSync(db(cond(null)), reader(line("再許諾先の追加（承諾書）", "締結済", "5"), []), w2).run();
  assert.deepEqual(diff.applied[0].what, ["再許諾先「Taipei Games」を記録", "この相手先だけの条件（5%）を登録"]);
  assert.deepEqual([w2.created[0].agreementId, w2.created[0].targetPartyId, w2.created[0].ratePpm, w2.created[0].usageType, w2.created[0].termStart],
    [40, 9, 50000, "sublicense", "2027-02-01"]);
  assert.deepEqual(w2.created[0].scopes, [{ scopeType: "region", label: "台湾", code: null }, { scopeType: "language", label: "繁体字中国語", code: null }]);
});

test("変更合意書：期間の延長と再許諾先の追加を 1 通で。承諾が要る条件でも足せる（両者が署名する）", async () => {
  const responder: Responder = (t, p) => {
    if (t.includes("FROM conditions WHERE condition_no = $1 LIMIT 1")) {
      return [{ id: 501, agreement_id: 40, counterparty_id: 4, direction: "in", work_id: 12, rate_ppm: 60000, term_end: "2026-12-31",
                sublicense_consent: null, sublicensable: true, usage_type: "sublicense" }];
    }
    if (t.includes("FROM parties WHERE id")) return [{ id: 9, name: "Taipei Games" }];
    return target(t, p);
  };
  const ledger = [[...LEDGER_HEADER], L({ "書類番号": "ARC-GLA-2026-0005", "種類": "条件変更", "状態": "締結済", "対象の契約番号": "ARC-ILT-2026-0001",
    "締結日": "2026/12/15", "新しい終了日": "2028/12/31", "対象の条件番号": "CL-2026-00011", "追加する相手先の取引先ID": "9", "許諾地域": "台湾" })];
  const d = db(responder);
  const w = writer();
  const r = await new LicenseLedgerSync(d, reader(ledger, []), w).run();
  assert.deepEqual(r.skipped, []);
  assert.deepEqual(r.applied, [{ docNo: "ARC-GLA-2026-0005", what: ["終了日を 2028-12-31 に更新", "再許諾先「Taipei Games」を記録", "条件 CL-2026-00011"] }]);
  assert.equal(d.find("INSERT INTO agreements")!.params[5], "supplement");
  assert.equal(d.all("INSERT INTO term_events").length, 3, "契約 1 ＋ 条件 2 に更新を記録");
  assert.equal(w.created.length, 0, "料率が同じなら条件は足さない");
});

test("一覧の書き出し：取引先・契約・条件・作品をシートごとに丸ごと入れ替える。振込先は出さない", async () => {
  const written: Array<{ sheet: string; values: unknown[][] }> = [];
  const d = new FakeDatabase((t) => {
    if (t.includes("FROM settings WHERE key")) return [{ value: { enabled: true, spreadsheetId: SHEET } }];
    if (t.includes("FROM parties p")) return [{ id: 4, party_code: "P-0004", name: "ボドゲ工房", kind: "corporate", address: "東京都", representative_title: "代表取締役",
      representative_name: "山田", invoice_no: "T1234567890123", email: "sign@example.com", contact_name: "佐藤", contact_department: "営業", masters: "ARC-LIC-2026-0003" }];
    if (t.includes("FROM agreements a JOIN parties p")) return [{ agreement_no: "ARC-ILT-2026-0001", title: "個別", counterparty_id: 4, party_name: "ボドゲ工房", kind: "supplement",
      domain: "license", direction: "in", status: "executed", effective_on: "2026-01-01", expires_on: "2026-12-31", auto_renewal: false, master_no: "ARC-LIC-2026-0003" }];
    if (t.includes("FROM conditions c JOIN parties p")) return [{ condition_no: "CL-2026-00011", agreement_no: "ARC-ILT-2026-0001", counterparty_id: 4, party_name: "ボドゲ工房",
      work_id: 12, work_title: "森の宝石", name: "森の宝石｜再許諾", pricing_model: "revenue_rate", rate_ppm: 75000, status: "active", usage_type: "sublicense",
      sublicensable: true, sublicense_consent: null }];
    if (t.includes("FROM works WHERE status")) return [{ id: 12, work_code: "W-0012", title: "森の宝石", status: "released" }];
    return undefined;
  });
  const r = await new GasDirectoryExport(d, { replace: async (_id, sheet, values) => { written.push({ sheet, values }); } }, () => new Date("2026-12-21T00:00:00Z")).run();
  assert.deepEqual(r.counts, { parties: 1, agreements: 1, conditions: 1, works: 1 });
  assert.deepEqual(written.map((w) => w.sheet), ["取引先", "契約", "条件", "作品", "書き出し情報"]);
  assert.deepEqual(written[0].values[0], [...DIRECTORY_SHEETS.parties.header]);
  assert.deepEqual(written[0].values[1].slice(0, 4), ["4", "P-0004", "ボドゲ工房", "法人"]);
  const cond = written[2].values[1];
  assert.deepEqual([cond[8], cond[15], cond[17]], ["7.5", "再許諾", "要（承諾書）"], "事前承諾が空なら「要」");
  assert.ok(written[4].values.some((v) => v[0] === "ライセンス：料率の上限（%）"), "標準の範囲も GAS が読めるように出す");
  assert.ok(!JSON.stringify(written).includes("口座"));
});

test("売買の台帳：取引先ID の列があれば ID で当てる（名前がずれていても決まる）", async () => {
  const header = ["書類番号", "種類", "締結日", "相手方の名称", "状態", "取引先ID"];
  assert.equal(parseLedger([header, ["ARC-PUR-2026-0002", "買主版", "", "みなと", "作成済", "4"]])[0].partyId, 4);
  const d = new FakeDatabase((t) => {
    if (t.includes("FROM settings WHERE key")) return [{ value: { enabled: true, spreadsheetId: SHEET } }];
    if (t.includes("FROM parties WHERE id")) return [{ id: 4, name: "株式会社 みなと商会", status: "active" }];
    if (t.includes("INSERT INTO agreements")) return [{ id: 70 }];
    return undefined;
  });
  const r = await new SaleLedgerSync(d, { values: async () => [header, ["ARC-PUR-2026-0002", "買主版", "", "みなと", "作成済", "4"]] }).run();
  assert.deepEqual(r.created, [{ docNo: "ARC-PUR-2026-0002", party: "株式会社 みなと商会", status: "draft" }]);
});

test("GAS（gas/license/Config.gs）の見出しと種類が、取り込みの定義と同じ", () => {
  const src = fs.readFileSync(new URL("../../../../../gas/license/Config.gs", import.meta.url), "utf8");
  const list = (name: string) => [...(new RegExp(`var ${name} = \\[([\\s\\S]*?)\\];`).exec(src)?.[1] ?? "").matchAll(/'([^']*)'/g)].map((m) => m[1]);
  assert.deepEqual(list("LEDGER_COLS"), [...LEDGER_HEADER]);
  assert.deepEqual(list("CONDITION_COLS"), [...CONDITION_HEADER]);
  const labels = [...src.matchAll(/label: '([^']*)'/g)].map((m) => m[1]);
  assert.equal(labels.length, 6);
  assert.deepEqual(labels.filter((l) => !kindOf(l)), [], "GAS の種類はすべて読める");
  assert.deepEqual(labels.map((l) => kindOf(l)!.kind), ["terms", "amend", "decline", "terminate", "partner", "partner"]);
  // 一覧の契約：source_system が空の契約（アプリで登録したもの）を落とさない比べ方（NOT (NULL = ...) は行を落とす）。
  const exp = fs.readFileSync(new URL("./gas-directory.ts", import.meta.url), "utf8");
  assert.ok(exp.includes("a.source_system IS DISTINCT FROM 'gas_license_ledger'") && !/NOT \(a\.source_system =/.test(exp));
  const dir = fs.readFileSync(new URL("../../../../../gas/shared/Directory.gs", import.meta.url), "utf8");
  for (const sheet of Object.values(DIRECTORY_SHEETS)) assert.ok(dir.includes(`'${sheet.title}'`), `一覧のシート「${sheet.title}」`);
});

test("個別条件書：新しい作品（作品ID が「新規」）は、締結済になったときに作品を登録して条件を付ける。同じ名前があればそれに当てる", async () => {
  const conds = [[...CONDITION_HEADER],
    C({ "書類番号": "ARC-GLT-2026-0009", "作品ID": "新規", "作品": "月夜の市場", "利用区分": "自社製造・自社販売", "料率（%）": "6" }),
    C({ "書類番号": "ARC-GLT-2026-0009", "作品ID": "新規", "作品": "月夜の 市場", "利用区分": "再許諾", "料率（%）": "5" }),
    C({ "書類番号": "ARC-GLT-2026-0009", "作品ID": "12", "利用区分": "自社製造・自社販売", "料率（%）": "6" })];
  const ledger = (status: string) => [[...LEDGER_HEADER], L({ "書類番号": "ARC-GLT-2026-0009", "種類": "個別条件書", "状態": status, "取引先ID": "4",
    "締結日": "2026/12/20", "開始日": "2027/01/01", "終了日": "2029/12/31" })];
  const base = (same: Array<{ id: number; title: string }>): Responder => (t, p) => {
    if (t.includes("FROM parties WHERE id")) return [{ id: 4, name: "ボドゲ工房", status: "active" }];
    if (t.includes("FROM agreements WHERE agreement_no")) return [];
    if (t.includes("normalize(title, NFKC)")) { assert.equal(p[0], "月夜の市場"); return same; }
    if (t.includes("FROM works WHERE id = ANY")) return [{ id: 12, title: "森の宝石" }, ...same].filter((w) => (p[0] as number[]).includes(w.id));
    if (t.includes("UPDATE document_sequences")) return [{ current_value: 1 }];
    if (t.includes("INSERT INTO works")) return [{ id: 501 }];
    if (t.includes("INSERT INTO agreements")) return [{ id: 72 }];
    return undefined;
  };
  // 締結前：作品は登録しない。
  const w0 = writer(), d0 = db(base([]));
  await new LicenseLedgerSync(d0, reader(ledger("送信済"), conds), w0).run();
  assert.equal(d0.find("INSERT INTO works"), undefined);
  assert.equal(d0.find("INSERT INTO agreements")!.params[1], "個別利用許諾条件書（月夜の市場・森の宝石）");
  // 締結済：作品を 1 件だけ登録し、2 本の条件をその作品に付ける。
  const w1 = writer(), d1 = db(base([]));
  const r1 = await new LicenseLedgerSync(d1, reader(ledger("締結済"), conds), w1).run();
  assert.deepEqual(r1.skipped, []);
  assert.deepEqual(r1.applied, [{ docNo: "ARC-GLT-2026-0009", what: ["作品「月夜の市場」を新しく登録", "条件 3 本を登録"] }]);
  assert.equal(d1.queries.filter((q) => q.text.includes("INSERT INTO works")).length, 1);
  assert.equal(d1.find("INSERT INTO works")!.params[1], "月夜の市場");
  assert.deepEqual(w1.created.map((c) => c.workId), [501, 501, 12]);
  assert.match(w1.created[0].name ?? "", /月夜の市場/);
  // 試しに見るは書かない。
  const w2 = writer(), d2 = db(base([]));
  const r2 = await new LicenseLedgerSync(d2, reader(ledger("締結済"), conds), w2).run({ preview: true });
  assert.deepEqual(r2.applied[0].what, ["作品「月夜の市場」を新しく登録", "条件 3 本を登録"]);
  assert.equal(d2.find("INSERT INTO works"), undefined);
  // 同じ名前の作品が既にある：登録せず、それに当てる。
  const w3 = writer(), d3 = db(base([{ id: 88, title: "月夜の市場" }]));
  const r3 = await new LicenseLedgerSync(d3, reader(ledger("締結済"), conds), w3).run();
  assert.deepEqual(r3.applied, [{ docNo: "ARC-GLT-2026-0009", what: ["条件 3 本を登録"] }]);
  assert.equal(d3.find("INSERT INTO works"), undefined);
  assert.deepEqual(w3.created.map((c) => c.workId), [88, 88, 12]);
  // 同じ名前が 2 件：決められないので止める。
  const r4 = await new LicenseLedgerSync(db(base([{ id: 88, title: "月夜の市場" }, { id: 89, title: "月夜の市場" }])), reader(ledger("締結済"), conds), writer()).run();
  assert.match(r4.skipped[0].reason, /「月夜の市場」という作品が 2 件あります/);
});

test("条件の行：フォームの算定の基礎は priceBasis に、再許諾の「目的：」は条件の目的に入る（備考に重ねない）", () => {
  const base = { partyId: 4, agreementId: null, direction: "in" as const, termStart: null, termEnd: null };
  const rows = parseLicenseLedger([[...LEDGER_HEADER], L({ "書類番号": "D1", "種類": "個別条件書", "状態": "締結済", "取引先ID": "4" })], [[...CONDITION_HEADER],
    C({ "書類番号": "D1", "作品ID": "12", "利用区分": "自社製造・自社販売", "算定方式": "売上×料率", "料率（%）": "5", "計算の基礎": "基準価格 × 個数 × 料率" }),
    C({ "書類番号": "D1", "作品ID": "12", "利用区分": "再許諾", "算定方式": "売上×料率", "料率（%）": "30", "計算の基礎": "受領額 × 料率（入金ベース）", "備考": "目的：英語版の製造販売" }),
    C({ "書類番号": "D1", "作品ID": "12", "利用区分": "自社製造・他社販売（OEM）", "算定方式": "売上×料率", "料率（%）": "4", "計算の基礎": "受領価格 × 製造個数 × 料率（製造ベース）" }),
    C({ "書類番号": "D1", "作品ID": "13", "利用区分": "自社製造・自社販売", "算定方式": "定額", "定額（円）": "300000", "計算の基礎": "固定額" })]);
  const [a, b, c, d] = rows[0].conditions.map((l) => conditionInputOf(l, base).input!);
  assert.deepEqual([a.usageType, a.priceBasis ?? null, a.notes], ["in_house", null, null]);
  assert.deepEqual([b.usageType, b.priceBasis, b.purpose, b.notes], ["sublicense", "receipts", "英語版の製造販売", null]);
  assert.deepEqual([c.usageType, c.priceBasis, c.notes], ["oem", "list", null]);
  assert.deepEqual([d.pricingModel, d.flatAmount, d.priceBasis ?? null, d.notes], ["fixed", 300000, null, null]);
});

test("条件の行：報告の周期「製造・印刷のたび」は、回数無制限の型（製造ごとに計算書）になる", () => {
  const base = { partyId: 4, agreementId: null, direction: "in" as const, termStart: null, termEnd: null };
  const rows = parseLicenseLedger([[...LEDGER_HEADER], L({ "書類番号": "D1", "種類": "個別条件書", "状態": "締結済", "取引先ID": "4" })], [[...CONDITION_HEADER],
    C({ "書類番号": "D1", "作品ID": "12", "利用区分": "自社製造・自社販売", "料率（%）": "5", "報告の周期": "製造・印刷のたび" }),
    C({ "書類番号": "D1", "作品ID": "13", "利用区分": "自社製造・自社販売", "料率（%）": "5", "報告の周期": "四半期" })]);
  const [a, b] = rows[0].conditions.map((l) => conditionInputOf(l, base).input!);
  assert.deepEqual([a.settlementMode, a.statementTiming, a.settlementCycle ?? null, a.notes], ["open", "event", null, null]);
  assert.deepEqual([b.settlementMode, b.settlementCycle, b.statementTiming ?? null], ["term_bound", "quarter", null]);
});
