import test from "node:test";
import assert from "node:assert/strict";
import { FakeDatabase } from "../core/fake-db.js";
import { GoogleSheets, sheetsImpersonateTarget } from "./google-sheets.js";
import { GasDirectoryExport } from "./gas-directory.js";

const SHEET = "1HjoMC0ZyTsA-R7dPIEdvikeMFdscPhD6goLvYnY9RGg";

test("ローカル版：なりすます相手は SHEETS_IMPERSONATE_SA、無ければ DRIVE_IMPERSONATE_SA。どちらも無ければ本番と同じ認証", () => {
  assert.equal(sheetsImpersonateTarget({ SHEETS_IMPERSONATE_SA: " a@x.iam.gserviceaccount.com ", DRIVE_IMPERSONATE_SA: "b@x" }), "a@x.iam.gserviceaccount.com");
  assert.equal(sheetsImpersonateTarget({ DRIVE_IMPERSONATE_SA: "b@x.iam.gserviceaccount.com" }), "b@x.iam.gserviceaccount.com");
  assert.equal(sheetsImpersonateTarget({}), undefined);
});

test("ローカル版：元の認証（人のログイン）を使ってなりすます。ログインが無ければ、何を確かめるかを添えて返す", async () => {
  let asked = 0;
  const s = new GoogleSheets("", true, { impersonate: "app@x.iam.gserviceaccount.com",
    impersonateSource: async () => { asked += 1; throw new Error("Google のログインがありません"); } });
  await assert.rejects(() => s.values(SHEET, "台帳"), /app@x\.iam\.gserviceaccount\.com になりすます.*トークン作成者.*Google のログインがありません/);
  assert.equal(asked, 1);
});

test("一覧の書き出し：手元の写しにつないでいるとき、定期実行では書き出さない。人が押したときは時点を一覧に残して知らせる", async () => {
  const db = () => new FakeDatabase((t) => {
    if (t.includes("FROM settings WHERE key")) return [{ value: { enabled: true, spreadsheetId: SHEET } }];
    return undefined;
  });
  const written: Record<string, unknown[][]> = {};
  const writer = { replace: async (_id: string, sheet: string, values: unknown[][]) => { written[sheet] = values; } };
  const job = await new GasDirectoryExport(db(), writer, undefined, () => "2026-12-20 23:10").run();
  assert.equal(job.ran, false);
  assert.match(job.reason!, /手元の写し（データ 2026-12-20 23:10 時点）.*定期実行では書き出しません/);
  assert.deepEqual(written, {});
  const manual = await new GasDirectoryExport(db(), writer, undefined, () => "2026-12-20 23:10").run({ actor: "legal@example.test" });
  assert.equal(manual.ran, true);
  assert.match(manual.note!, /手元の写し（データ 2026-12-20 23:10 時点）/);
  assert.ok(Object.values(written).some((rows) => rows.some((r) => r[0] === "元のデータの時点（手元の写し）" && r[1] === "2026-12-20 23:10")));
  const prod = await new GasDirectoryExport(db(), writer).run();
  assert.equal(prod.ran, true);
  assert.equal(prod.note, undefined, "本番（写しでない）は今までどおり");
});
