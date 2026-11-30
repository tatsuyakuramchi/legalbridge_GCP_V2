import { test } from "node:test";
import assert from "node:assert/strict";
import { composeGroups } from "./DealsWorkspace.js";

const row = (eventId: number | null, conditionId: number, partyId: number, templateKey: string) => ({
  eventId, conditionId, templateKey,
  documentLabel: templateKey === "service_completion_notice" ? "役務提供完了通知書" : "検収書",
  party: { id: partyId, name: `相手先${partyId}` }
}) as Parameters<typeof composeGroups>[0][number];

test("選んだ実績を 相手先 × 検収書／役務提供完了通知書 で 1 通ずつにまとめる（条件をまたぐ）", () => {
  const rows = [
    row(1, 7, 4, "inspection_certificate"), row(2, 8, 4, "inspection_certificate"),
    row(3, 9, 4, "service_completion_notice"), row(4, 10, 5, "inspection_certificate"),
    row(5, 8, 4, "inspection_certificate"), row(6, 11, 4, "inspection_certificate"), row(null, 12, 4, "inspection_certificate")
  ];
  const g = composeGroups(rows, new Set([1, 2, 3, 4, 5]));
  assert.deepEqual(g.map((x) => [x.partyName, x.documentLabel, x.conditionIds, x.eventIds, x.rows]), [
    ["相手先4", "検収書", [7, 8], [1, 2, 5], 3],
    ["相手先4", "役務提供完了通知書", [9], [3], 1],
    ["相手先5", "検収書", [10], [4], 1]
  ], "同じ条件の実績は 1 つの条件として並べ、選んでいない行（6）は入れない");
  assert.deepEqual(composeGroups(rows, new Set()), []);
});
