import test from "node:test";
import assert from "node:assert/strict";
import { questionOf } from "./CreateForm.js";

test("登録フォームの質問：欄の名前ごとの聞き方。呼び名（許諾者・再許諾先）はフォームのまま。言い換えたらもとの名前を添える", () => {
  assert.deepEqual(questionOf({ name: "title", label: "作品名" }, {}), { q: "作品名は何ですか？", sub: null });
  assert.deepEqual(questionOf({ name: "counterpartyId", label: "許諾者（権利者）" }, {}), { q: "許諾者（権利者）はどなたですか？", sub: null });
  assert.deepEqual(questionOf({ name: "counterpartyId", label: (v) => v.usageType === "oem" ? "販売先" : "再許諾先" }, { usageType: "oem" }),
    { q: "販売先はどなたですか？", sub: null });
  assert.deepEqual(questionOf({ name: "termStart", label: "許諾開始" }, {}), { q: "いつからですか？", sub: "許諾開始" });
  // フォームが質問を持っていればそれ。質問の無い欄は名前のまま。
  assert.deepEqual(questionOf({ name: "kind", label: "種別", question: "自社の作品ですか、派生作品ですか？" }, {}),
    { q: "自社の作品ですか、派生作品ですか？", sub: "種別" });
  assert.deepEqual(questionOf({ name: "printRate", label: "紙 料率（%）" }, {}), { q: "紙 料率（%）", sub: null });
});

test("対象の許諾先の質問：出版は版元、出版の再許諾は再許諾先で聞く", async () => {
  const { takesTargetParty, targetPartyLabel } = await import("../server/core/condition-usage.js");
  assert.deepEqual(["pub_print", "pub_digital", "pub_sub_print", "pub_sub_digital", "sublicense", "oem", "in_house", ""].map(takesTargetParty),
                   [true, true, true, true, true, true, false, false]);
  const q = (usage: string) => questionOf({ name: "targetPartyId", label: (v) => targetPartyLabel(v.usageType) }, { usageType: usage });
  assert.equal(q("pub_print").q, "特定の版元だけの条件ですか？");
  assert.equal(q("pub_print").sub, "版元（対象の許諾先）");
  assert.equal(q("pub_sub_digital").q, "再許諾先は決まっていますか？");
  assert.equal(q("sublicense").q, "特定の許諾先だけの条件ですか？");
});
