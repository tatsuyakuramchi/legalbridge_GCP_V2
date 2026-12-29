import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HomeLaunchpad, PRIMARY_LINKS, WORKFLOW_LINKS, dataLinks } from "./HomeLaunchpad.js";
import { activeHub, activeTab, visibleTabs } from "./nav.js";

test("業務入口は 4 つの台帳（取引先・契約と文書・作品・発注）。既存画面に直接開く", () => {
  assert.deepEqual(PRIMARY_LINKS.map((link) => link.to.view), ["parties", "agreements", "works", "orders"]);
  assert.deepEqual(WORKFLOW_LINKS.map((link) => link.to.view), ["rights-overview", "closing", "workbench", "ops"]);
});

test("全リンクは既存のナビゲーションに対応し、許可されたタブへ遷移する", () => {
  for (const role of ["admin", "legal", "requester"] as const) {
    for (const { label, to } of [...PRIMARY_LINKS, ...WORKFLOW_LINKS, ...dataLinks(role)]) {
      const hub = activeHub(to.view, to.sub, null);
      assert.ok(hub, label);
      const tab = activeTab(hub, to.view, to.sub);
      assert.ok(tab, label);
      assert.ok(visibleTabs(hub, role === "admin").includes(tab), label);
    }
  }
});

test("GAS設定への直接リンクはadminのみ。依頼者にデータ連携の入口を追加しない", () => {
  assert.equal(dataLinks("admin").some(({ to }) => to.sub === "settings"), true);
  assert.equal(dataLinks("legal").some(({ to }) => to.sub === "settings"), false);
  assert.equal(dataLinks("requester").length, 0);
  assert.equal(dataLinks(undefined).length, 0);
});

test("ホームのHTMLに業務入口を表示し、データ連携はロールに応じて変える", () => {
  const render = (role: "admin" | "legal" | "requester") =>
    renderToStaticMarkup(createElement(HomeLaunchpad, { role, onNavigate: () => {} }));
  const admin = render("admin");
  for (const label of ["取引先", "契約・文書", "作品", "発注"]) assert.ok(admin.includes(`<strong>${label}</strong>`), label);
  assert.match(admin, /権利処理マッピング/);
  assert.match(admin, /GAS 連携設定/);
  assert.doesNotMatch(render("legal"), /GAS 連携設定/);
  assert.doesNotMatch(render("requester"), /データ連携/);
});
