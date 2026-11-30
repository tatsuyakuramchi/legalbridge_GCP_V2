import test from "node:test";
import assert from "node:assert/strict";
import { defaultKeep, titleKey } from "./dedupe.js";

test("題名の比べる形：全角半角・大文字小文字・空白・記号をそろえる。長音は残す", () => {
  assert.equal(titleKey("シナリオのためのミリタリー事典　知っておきたい軍隊・兵器・お約束110"),
               titleKey("シナリオのためのミリタリー事典 知っておきたい軍隊･兵器･お約束１１０"));
  assert.equal(titleKey("Ｔｅｓｔ-Book（上）"), "testbook上");
  assert.notEqual(titleKey("コーヒー"), titleKey("コヒ"));
  assert.notEqual(titleKey("ゲームシナリオのためのミリタリー事典"), titleKey("シナリオのためのミリタリー事典"));
});

test("残す側の既定：条件の多い方 → 移行の帯（-9xxxx）でない方 → 古い方", () => {
  const w = (id: number, workCode: string, conditionCount: number) => ({ id, workCode, title: "t", conditionCount, placed: true });
  assert.equal(defaultKeep([w(5, "WRK-2026-90007", 0), w(9, "WRK-2026-00815", 1)]), 9);
  assert.equal(defaultKeep([w(5, "WRK-2026-90006", 2), w(9, "WRK-2026-00816", 2)]), 9);
  assert.equal(defaultKeep([w(5, "WRK-2026-00001", 1), w(9, "WRK-2026-00002", 1)]), 5);
});
