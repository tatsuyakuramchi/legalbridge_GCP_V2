import test from "node:test";
import assert from "node:assert/strict";
import { chosenCoauthors, isTarget, repaperCoauthors, targetCoauthors } from "./WorkCoauthorContracts.js";
import type { WorkCoauthor } from "../server/documents/coauthor-set.js";

const person = (partyId: number, missing: number[], repaper: number[]): WorkCoauthor => ({
  partyId, partyName: `作家${partyId}`, isCounterparty: partyId === 1, sharePpm: 250000,
  conditionIds: [...missing, ...repaper], missingConditionIds: missing, repaperConditionIds: repaper, terms: []
});
// 1：条件書なし、2・3：旧い条件書あり（まき直せる）、4：共著用の契約書がもうある（対象外）。
const list = { coauthors: [person(1, [10], []), person(2, [], [10]), person(3, [], [10]), person(4, [], [])] };

test("作る対象：まき直しを選ばなければ条件書の無い人だけ。選べば作り直せる人も入る", () => {
  assert.equal(targetCoauthors(list, false), 1);
  assert.equal(targetCoauthors(list, true), 3);
  assert.equal(repaperCoauthors(list), 2);
  assert.equal(isTarget(list.coauthors[3], true), false, "共著用の契約書がもうある人は対象外");
});

test("作る人を選ぶ：既定は対象の全員。チェックを外した人は作らない（まき直さない）", () => {
  assert.deepEqual(chosenCoauthors(list, true, new Set()), [1, 2, 3]);
  assert.deepEqual(chosenCoauthors(list, true, new Set([3])), [1, 2]);
  assert.deepEqual(chosenCoauthors(list, false, new Set()), [1]);
  // まき直しを外せば、外していなくても作り直せる人は入らない。対象外の人を外しても変わらない。
  assert.deepEqual(chosenCoauthors(list, false, new Set([4])), [1]);
  assert.deepEqual(chosenCoauthors(list, true, new Set([1, 2, 3])), []);
});
