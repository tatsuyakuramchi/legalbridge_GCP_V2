import test from "node:test";
import assert from "node:assert/strict";
import { ALL_HUBS, NAV, NAV_VIEWS, activeHub, activeTab, visibleTabs } from "./nav.js";

test("メニューは 4 つの台帳を真ん中に：今日／台帳／横断／設定（docs/v4-ui-structure.md）", () => {
  assert.deepEqual(NAV.map((s) => s.section), ["今日", "台帳", "横断", null]);
  assert.deepEqual(ALL_HUBS.map((h) => h.label),
    ["ホーム", "受付箱", "進行中の案件", "取引先", "契約・文書", "作品", "発注", "支払・締め", "点検・監視", "設定・連携"]);
  assert.deepEqual(NAV[1].hubs.map((h) => h.key), ["parties", "agreements", "works", "orders"], "台帳は 4 つ");
});

test("今ある画面はすべてどこかの項目から開ける（古い URL・ほかの画面からの飛び先が生きる。旧 回の一覧は App が支払文書へ、旧 デイリータスクは案件台帳へ転送）", () => {
  for (const v of ["home", "desk", "intake", "matters", "workbench", "paydocs", "deals", "agreements", "agreement-map",
                   "conditions", "works", "rights-overview", "parties", "documents", "ringi", "rpt", "closing", "money", "drift", "flows", "ops", "condition-check", "orders"]) {
    assert.ok(NAV_VIEWS.has(v), v);
  }
  const opsTabs = ALL_HUBS.flatMap((h) => h.tabs).filter((t) => t.to.view === "ops").map((t) => t.to.sub).sort();
  assert.deepEqual(opsTabs, ["audit", "audit-report", "contracts", "deadlines", "exports", "fixes", "imports", "integrations",
                             "leftovers", "outbox", "overview", "quality", "sending", "settings", "snippets", "statement-models", "templates", "work-contracts"].sort(),
    "運用のタブはどれも 1 回だけ、どこかの項目に入る");
});

test("同じタブは 2 回並べない", () => {
  const keys = ALL_HUBS.flatMap((h) => h.tabs).map((t) => `${t.to.view}:${t.to.sub ?? ""}`);
  assert.equal(new Set(keys).size, keys.length);
});

test("光らせる項目：画面ごとに、その作業の項目", () => {
  const hubOf: Record<string, string> = {
    home: "home", intake: "intake", matters: "matters", flows: "matters",
    parties: "parties", desk: "parties", "agreement-map": "parties",
    agreements: "agreements", documents: "agreements", workbench: "agreements", ringi: "agreements",
    works: "works", "rights-overview": "works", orders: "orders",
    closing: "money", paydocs: "money", deals: "money", money: "money",
    conditions: "audit", "condition-check": "audit", drift: "audit", rpt: "audit"
  };
  for (const [v, key] of Object.entries(hubOf)) assert.equal(activeHub(v, null, null)?.key, key, v);
  assert.equal(activeHub("ops", "contracts", null)?.key, "agreements");
  assert.equal(activeHub("ops", "sending", null)?.key, "agreements");
  assert.equal(activeHub("ops", "templates", null)?.key, "settings");
  assert.equal(activeHub("ops", "exports", null)?.key, "money");
  assert.equal(activeHub("ops", "deadlines", null)?.key, "audit");
  assert.equal(activeHub("ops", "imports", null)?.key, "settings");
  assert.equal(activeHub("ops", "snippets", null)?.key, "settings");
  assert.equal(activeHub("ops", null, null)?.key, "audit", "タブ未指定の運用はデータ品質");
  assert.equal(activeTab(activeHub("ops", null, null)!, "ops", null)?.label, "データ品質");
});

test("条件を直す入口は台帳に置かない：条件の一覧は点検・監視の中（docs/v4-conditions-and-triggers.md §2）", () => {
  const ledgerTabs = NAV[1].hubs.flatMap((h) => h.tabs).map((t) => t.to.view);
  assert.ok(!ledgerTabs.includes("conditions"));
});

test("作業テーブル：発注書 CSV は発注、検収済みの遡及は支払・締め、それ以外は契約・文書", () => {
  assert.equal(activeHub("workbench", "orders", "agreements")?.key, "orders", "sub まで当たる項目が先");
  assert.equal(activeHub("workbench", null, "orders")?.key, "agreements");
  const hub = activeHub("workbench", "settled", null)!;
  assert.equal(hub.key, "money");
  assert.equal(activeTab(hub, "workbench", "settled")?.label, "過去分を入れる");
});

test("タブの小見出し：同じ group が続けて並ぶ", () => {
  for (const hub of ALL_HUBS) {
    const groups = hub.tabs.map((t) => t.group).filter((g): g is string => Boolean(g));
    const runs = groups.filter((g, i) => g !== groups[i - 1]);
    assert.equal(new Set(runs).size, runs.length, `${hub.label}：同じ小見出しが離れて 2 回出ない`);
  }
});

test("設定の『設定』タブは管理者だけ", () => {
  const hub = ALL_HUBS.find((h) => h.key === "settings")!;
  assert.ok(visibleTabs(hub, true).some((t) => t.to.sub === "settings"));
  assert.ok(!visibleTabs(hub, false).some((t) => t.to.sub === "settings"));
});
