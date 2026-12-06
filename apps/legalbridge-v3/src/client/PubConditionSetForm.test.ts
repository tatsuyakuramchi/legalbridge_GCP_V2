import { test } from "node:test";
import assert from "node:assert/strict";
import { pubSetSummary } from "./PubConditionSetForm.js";

test("出版の条件の登録：いまの入力で作られる条件を、登録の前に言葉で出す", () => {
  // 何も入れていない。
  assert.equal(pubSetSummary({}).head, "登録される条件：まだありません");
  // 再許諾だけ（自社で出す分は空）。海外だけ。
  const sub = pubSetSummary({ transPrintRate: "50", transDigitalRate: "50", regions: "日本を除く全世界", languages: "英語" });
  assert.equal(sub.head, "登録される条件：再許諾（紙）50%・再許諾（電子）50%（2 本）");
  assert.equal(sub.detail, "自社で出す分（紙・電子）は空なので作りません。再許諾だけの条件になります。地域：日本を除く全世界／言語：英語");
  // 再許諾の種類を選ぶと、その呼び名で出る。
  assert.equal(pubSetSummary({ transPrintRate: "50", transKind: "translation" }).head, "登録される条件：翻訳版（紙）50%（1 本）");
  assert.equal(pubSetSummary({ transPrintRate: "50", transKind: "other" }).head, "登録される条件：再許諾（翻訳以外）（紙）50%（1 本）");
  // 紙・電子だけ。地域・言語を選ばなければ、その扱いを書く。
  const own = pubSetSummary({ printRate: "11", digitalRate: "15%" });
  assert.equal(own.head, "登録される条件：紙出版 11%・電子出版 15%（2 本）");
  assert.equal(own.detail, "再許諾する分は空なので作りません。地域：指定なし（全世界）／言語：指定なし（条件書には日本語と出ます）");
  // 両方あれば、作らない分の断りは出さない。
  assert.equal(pubSetSummary({ printRate: "11", transPrintRate: "50" }).detail,
    "地域：指定なし（全世界）／言語：指定なし（条件書には日本語と出ます）");
});

test("出版の条件の登録：払い方（一括払い）を選ぶと、料率が空でもその媒体の条件を作る", () => {
  const lump = (mode: string, amounts: number[]) => JSON.stringify({
    mode, rows: amounts.map((a) => ({ amount: String(a), payRule: "after_release", payOn: "" }))
  });
  // 紙は一括だけ（料率は空）、電子は一括＋ロイヤリティ（前払い）。
  const s = pubSetSummary({ printLump: lump("lump", [100000, 200000]), digitalRate: "15", digitalLump: lump("lump_advance", [50000]) });
  assert.equal(s.head, "登録される条件：紙出版 一括 300,000円・電子出版 15%（一括 50,000円を前払い）（2 本）");
  // ロイヤリティだけを選んだ（料率が空）なら作らない。
  assert.equal(pubSetSummary({ printLump: lump("royalty", []) }).head, "登録される条件：まだありません");
  // 壊れた値はロイヤリティとして読む。
  assert.equal(pubSetSummary({ printRate: "11", printLump: "{" }).head, "登録される条件：紙出版 11%（1 本）");
});
