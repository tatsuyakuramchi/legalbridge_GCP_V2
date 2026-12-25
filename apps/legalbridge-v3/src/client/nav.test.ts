import test from "node:test";
import assert from "node:assert/strict";
import { ALL_HUBS, NAV, NAV_VIEWS, activeHub, activeTab, visibleTabs } from "./nav.js";

test("メニューは作業の流れの順：受ける／台帳／作る・払う／管理（docs/v3-navigation-reorg.md）", () => {
  assert.deepEqual(NAV.map((s) => s.section), ["受ける", "台帳", "作る・払う", "管理"]);
  assert.deepEqual(ALL_HUBS.map((h) => h.label),
    ["ホーム", "案件台帳", "作品台帳", "発注台帳", "取引先・契約", "文書", "支払・金銭管理", "点検・監視", "管理・データ連携"]);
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
    home: "home", intake: "home", matters: "matters", works: "works", "rights-overview": "works", orders: "orders",
    desk: "parties", parties: "parties", agreements: "parties", "agreement-map": "parties", conditions: "parties", ringi: "parties",
    workbench: "docs", documents: "docs", closing: "money", paydocs: "money", deals: "money", money: "money",
    flows: "audit", "condition-check": "audit", drift: "audit", rpt: "audit"
  };
  for (const [v, key] of Object.entries(hubOf)) assert.equal(activeHub(v, null, null)?.key, key, v);
  assert.equal(activeHub("ops", "contracts", null)?.key, "docs");
  assert.equal(activeHub("ops", "sending", null)?.key, "docs");
  assert.equal(activeHub("ops", "templates", null)?.key, "docs");
  assert.equal(activeHub("ops", "exports", null)?.key, "money");
  assert.equal(activeHub("ops", "deadlines", null)?.key, "audit");
  assert.equal(activeHub("ops", "imports", null)?.key, "settings");
  assert.equal(activeHub("ops", "snippets", null)?.key, "settings");
  assert.equal(activeHub("ops", null, null)?.key, "audit", "タブ未指定の運用はデータ品質");
  assert.equal(activeTab(activeHub("ops", null, null)!, "ops", null)?.label, "データ品質");
});

test("作業テーブル：発注書 CSV は発注台帳、検収済みの遡及はお金、それ以外は文書", () => {
  assert.equal(activeHub("workbench", "orders", "docs")?.key, "orders", "sub まで当たる項目が先");
  assert.equal(activeHub("workbench", null, "orders")?.key, "docs");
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
