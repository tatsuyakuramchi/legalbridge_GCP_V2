import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { filteredWorkRows, WorkDetailNav, WORK_PANE_LABEL, workPaneFromHash, workPaneGroups, type WorkPane } from "./WorkDetailNav.js";

test("既存の11個の作品 pane を欠落・重複なく業務別に配置する", () => {
  const panes = workPaneGroups(true).flatMap((g) => g.panes);
  assert.equal(panes.length, 11);
  assert.deepEqual([...panes].sort(), ["overview", "work", "rights", "matrix", "conditions", "documents",
    "royaltyMap", "pubLedger", "paydocs", "ledger", "timeline"].sort());
  assert.deepEqual(workPaneGroups(true).map((g) => g.label), ["作品", "権利・契約", "精算・支払", "履歴"]);
});

test("出版の台帳だけは有効な出版許諾条件がある場合に表示する", () => {
  assert.deepEqual(workPaneGroups(false).flatMap((g) => g.panes),
    workPaneGroups(true).flatMap((g) => g.panes).filter((p) => p !== "pubLedger"));
});

test("すべての pane で選択中のボタンが1つだけになり、共通のラベルを表示する", () => {
  for (const pane of Object.keys(WORK_PANE_LABEL) as WorkPane[]) {
    const html = renderToStaticMarkup(createElement(WorkDetailNav, { pane, hasPub: true, onSelect: () => {} }));
    assert.equal(html.match(/aria-pressed="true"/g)?.length, 1);
    assert.ok(html.includes(`aria-pressed="true">${WORK_PANE_LABEL[pane]}</button>`));
    assert.equal(html.match(/<button/g)?.length, 11);
  }
  const ordinary = renderToStaticMarkup(createElement(WorkDetailNav, { pane: "overview", hasPub: false, onSelect: () => {} }));
  assert.doesNotMatch(ordinary, /出版の台帳/);
  assert.equal(ordinary.match(/<button/g)?.length, 10);
});

test("作品フィルターは原作配下の作品も含む。原作フィルターも種別で選ぶ", () => {
  const rows = [{ id: 1, kind: "source_ip" }, { id: 2, kind: "game" }, { id: 3, kind: "book" }];
  assert.deepEqual(filteredWorkRows(rows, "all").map((w) => w.id), [1, 2, 3]);
  assert.deepEqual(filteredWorkRows(rows, "source").map((w) => w.id), [1]);
  assert.deepEqual(filteredWorkRows(rows, "work").map((w) => w.id), [2, 3]);
  assert.deepEqual(filteredWorkRows([rows[0]], "work"), []);
  assert.deepEqual(filteredWorkRows([], "all"), []);
});

test("既存のマトリクス・計算書・出版リンクは同じ作品だけを開く", () => {
  assert.equal(workPaneFromHash("#/works/23?tab=matrix", 23), "matrix");
  assert.equal(workPaneFromHash("#/works/23?tab=royalty", 23), "royaltyMap");
  assert.equal(workPaneFromHash("#/works/23?tab=pub&payee=5&cond=8", 23), "pubLedger");
  assert.equal(workPaneFromHash("#/works/24?tab=matrix", 23), null);
  assert.equal(workPaneFromHash("#/conditions/23?tab=royalty", 23), null);
  assert.equal(workPaneFromHash("#/works/23", 23), null);
});
