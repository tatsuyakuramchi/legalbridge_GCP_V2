import test from "node:test";
import assert from "node:assert/strict";
import { extraWorkIdsOf, outNamesForWorks } from "./OutConditionForm.js";

test("ほかの作品：主の作品と重複は外す", () => {
  assert.deepEqual(extraWorkIdsOf("3,5,3,2,,x", "2"), ["3", "5"]);
  assert.deepEqual(extraWorkIdsOf(undefined, "2"), []);
});

test("まとめて登録の製品名：主は入力のまま、ほかは作品名を差し替える", () => {
  const v = { name: "作品A｜英語｜アメリカ合衆国｜Arcane Wonders", languages: "英語", regions: "アメリカ合衆国", partyName: "Arcane Wonders" };
  assert.deepEqual(outNamesForWorks(v, { id: 1, title: "作品A" }, [{ id: 2, title: "作品B" }]), [
    { workId: 1, name: "作品A｜英語｜アメリカ合衆国｜Arcane Wonders" },
    { workId: 2, name: "作品B｜英語｜アメリカ合衆国｜Arcane Wonders" }
  ]);
  // 人が書き換えた名前でも、作品名が入っていれば形を保つ
  assert.equal(outNamesForWorks({ ...v, name: "作品A 英語版（AW）" }, { id: 1, title: "作品A" }, [{ id: 2, title: "作品B" }])[1]!.name, "作品B 英語版（AW）");
  // 作品名が入っていなければ規則で組む
  assert.equal(outNamesForWorks({ ...v, name: "英語版一式" }, { id: 1, title: "作品A" }, [{ id: 2, title: "作品B" }])[1]!.name,
    "作品B｜英語｜アメリカ合衆国｜Arcane Wonders");
});
