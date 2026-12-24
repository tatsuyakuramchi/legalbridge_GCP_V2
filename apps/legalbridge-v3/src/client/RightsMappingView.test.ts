import test from "node:test";
import assert from "node:assert/strict";
import { needsRightsReview, resolveMatrixFocus, RIGHTS_STATE_LABEL } from "./RightsMappingView.js";
import { formatHash, workMatrixRoute, workMatrixTarget } from "./route.js";
import { workPaneFromHash } from "./WorkDetailNav.js";
import type { RightsMatrix } from "../server/works/rights-matrix.js";

test("既存の個別マップURLと、横断画面からの地域・言語・取引先・終了条件を復元", () => {
  assert.equal(formatHash(workMatrixRoute(23)), "#/works/23?tab=matrix");
  const hash = formatHash(workMatrixRoute(23, { region: "US", language: "name:繁体字", partyId: 9, includeEnded: true }));
  assert.deepEqual(workMatrixTarget(hash), { workId: 23, focus: { region: "US", language: "name:繁体字", partyId: 9, includeEnded: true } });
  assert.deepEqual(workMatrixTarget("#/works/23?tab=matrix"), { workId: 23, focus: { region: null, language: null, partyId: null, includeEnded: false } });
  assert.equal(workMatrixTarget("#/orders/23?tab=matrix"), null);
  assert.equal(workMatrixTarget("#/works/23?tab=royalty"), null);
  assert.equal(workMatrixTarget("#/works/23?tab=matrix&party=-1")?.focus.partyId, null);
  assert.equal(workMatrixTarget("#/works/23?tab=matrix&party=2.5")?.focus.partyId, null);
  assert.equal(workPaneFromHash("#/works/23?tab=rights", 23), "rights");
  assert.equal(workPaneFromHash("#/works/23?tab=rights", 24), null);
});

const matrix: Pick<RightsMatrix, "regions" | "languages" | "cells"> = {
  regions: [{ key: "JP", label: "日本", other: false }, { key: "__other_region", label: "その他", other: true }],
  languages: [{ key: "ja", label: "日本語", other: false }, { key: "en", label: "英語", other: false }, { key: "__other_language", label: "その他", other: true }],
  cells: [{ region: "JP", language: "en", state: "conflict", grantIds: [1, 2], conflicts: [[1, 2]] }]
};
test("横断表と個別表の軸が一致する場合のみセルを選び、サーバの状態・許諾IDを保持する", () => {
  assert.deepEqual(resolveMatrixFocus(matrix, { region: "JP", language: "en" }),
    { region: "JP", language: "en", cell: matrix.cells[0], unmatched: false });
  assert.deepEqual(resolveMatrixFocus(matrix, { language: "en" }), { region: null, language: "en", cell: null, unmatched: false });
  assert.deepEqual(resolveMatrixFocus(matrix, { region: "US", language: "en" }), { region: null, language: "en", cell: null, unmatched: true });
  assert.deepEqual(resolveMatrixFocus(matrix, { region: "JP", language: "fr" }), { region: "JP", language: null, cell: null, unmatched: true });
});
test("横断表のその他の地域・言語は個別表と同じ範囲とはみなさない", () => {
  assert.deepEqual(resolveMatrixFocus(matrix, { region: "__other_region", language: "__other_language" }),
    { region: null, language: null, cell: null, unmatched: true });
});
test("点検対象には重複・範囲外・取得範囲不明を含む。空きはそれだけでは警告ではない", () => {
  const counts = { conflict: 0, outside: 0, open: 4 };
  assert.equal(needsRightsReview({ acquiredKnown: true, counts }), false);
  assert.equal(needsRightsReview({ acquiredKnown: false, counts }), true);
  assert.equal(needsRightsReview({ acquiredKnown: true, counts: { ...counts, conflict: 1 } }), true);
  assert.equal(needsRightsReview({ acquiredKnown: true, counts: { ...counts, outside: 1 } }), true);
  assert.equal(RIGHTS_STATE_LABEL.none, "許諾なし");
  assert.equal(RIGHTS_STATE_LABEL.open, "取得済・未許諾");
});
