import test from "node:test";
import assert from "node:assert/strict";
import { FakeDatabase } from "../core/fake-db.js";
import { renamedConditionName, renamedPubRows, syncWorkTitle } from "./title-sync.js";

test("作品名を変えたときの条件名：規則どおりの名前だけ、作品名の部分を替える", () => {
  const old = "ＴＲＰＧルールブック　ケダモノオペラ";
  assert.equal(renamedConditionName(`${old}｜紙出版`, old, "ケダモノオペラ"), "ケダモノオペラ｜紙出版");
  assert.equal(renamedConditionName(`${old}｜再許諾（紙）（版元／翻訳）`, old, "ケダモノオペラ"), "ケダモノオペラ｜再許諾（紙）（版元／翻訳）");
  assert.equal(renamedConditionName(old, old, "ケダモノオペラ"), "ケダモノオペラ", "作品名だけの名前も");
  assert.equal(renamedConditionName("ケダモノオペラ 英語版", old, "ケダモノオペラ"), null, "人が付けた名前は触らない");
  assert.equal(renamedConditionName(`${old}2｜紙出版`, old, "ケダモノオペラ"), null, "前方一致でも別の作品名は触らない");
  assert.equal(renamedConditionName(`${old}｜紙出版`, old, old), null);
});

test("下書きの一覧の行：その作品の条件に繋がった行の原著作物名と、直す前の条件名の対象出版物名", () => {
  const rows = [
    { title: "旧名", edition: "旧名｜紙出版", print_condition_id: 21 },
    { title: "旧名", edition: "文庫版", condition_ids: [22] },
    { title: "旧名", print_condition_id: 99 },
    { title: "手で足した行" }
  ];
  const out = renamedPubRows(rows, new Set([21, 22]), "旧名", "新名", new Set(["旧名｜紙出版"]))!;
  assert.deepEqual(out.map((r) => [r.title, r.edition ?? null]), [["新名", ""], ["新名", "文庫版"], ["旧名", null], ["手で足した行", null]]);
  assert.equal(renamedPubRows([{ title: "新名", print_condition_id: 21 }], new Set([21]), "旧名", "新名", new Set()), null, "変える行が無ければ null");
});

test("作品名を変えたら：条件名を直して監査を残し、下書きの一覧も揃える", async () => {
  const db = new FakeDatabase((t) => {
    if (t.startsWith("SELECT id, name FROM conditions")) return [{ id: 21, name: "旧名｜紙出版" }, { id: 23, name: "別の名前" }];
    if (t.includes("manual_inputs -> 'pub_titles' AS rows")) return [{ id: 6, rows: [{ title: "旧名", print_condition_id: 21 }] }];
    return [];
  });
  const r = await syncWorkTitle(db, 11, "旧名", "新名", "dev");
  assert.deepEqual(r.conditions, [{ id: 21, from: "旧名｜紙出版", to: "新名｜紙出版" }]);
  assert.deepEqual(r.drafts, [6]);
  assert.deepEqual(db.find("UPDATE conditions SET name")!.params, [21, "新名｜紙出版"]);
  assert.ok(db.queries.some((q) => q.text.includes("audit_events") && JSON.stringify(q.params).includes("condition.rename")));
  assert.match(db.find("UPDATE documents SET manual_inputs")!.params[1] as string, /新名/);
  const dry = new FakeDatabase((t) => (t.startsWith("SELECT id, name FROM conditions") ? [{ id: 21, name: "旧名｜紙出版" }] : []));
  await syncWorkTitle(dry, 11, "旧名", "新名", "dev", { dryRun: true });
  assert.equal(dry.find("UPDATE conditions"), undefined, "試算では書かない");
});
