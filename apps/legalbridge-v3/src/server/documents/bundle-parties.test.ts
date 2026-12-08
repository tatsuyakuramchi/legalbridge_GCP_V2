import test from "node:test";
import assert from "node:assert/strict";
import { mixedBundleParties } from "./bundle-parties.js";

const doc = (id: number, name: string | null, resolvedId: number | null, agreementId: number | null = null, masterIds: number[] = []) =>
  ({ id, name, resolvedId, agreementId, masterIds });

test("1通にまとめる：統合先が同じなら名前が違っても同じ相手", () => {
  assert.deepEqual(mixedBundleParties([doc(1, "郡山 喜彦", 7), doc(2, "株式会社ForGames", 7)]), []);
});

test("1通にまとめる：発注書と、その発注書が載っている基本契約の文書は相手先が別でも一緒に送れる", () => {
  assert.deepEqual(mixedBundleParties([doc(1, "郡山 喜彦", 8, 50, [40]), doc(2, "株式会社ForGames", 7, 40)]), []);
});

test("1通にまとめる：関係の無い別の相手先は混ぜない", () => {
  assert.deepEqual(mixedBundleParties([doc(1, "A社", 1), doc(2, "B社", 2)]), ["A社", "B社"]);
  // 基本契約の文書でも、一緒に送る発注書がその下に無ければ外さない。
  assert.deepEqual(mixedBundleParties([doc(1, "A社", 1, 50, [41]), doc(2, "B社", 2, 40)]), ["A社", "B社"]);
  // 基本契約の文書だけを外しても、残りに別の相手先があれば弾く。
  assert.deepEqual(mixedBundleParties([doc(1, "A社", 1, 50, [40]), doc(2, "B社", 2, 40), doc(3, "C社", 3)]), ["A社", "C社"]);
  // 相手先が引けない文書は名前で比べる。
  assert.deepEqual(mixedBundleParties([doc(1, null, null), doc(2, "A社", 1)]), ["（相手先なし）", "A社"]);
});
