import test from "node:test";
import assert from "node:assert/strict";
import { FakeDatabase } from "../core/fake-db.js";
import { ConditionWriteService, PUB_DIGITAL_PAYMENT_TERMS, PUB_PRINT_PAYMENT_TERMS, periodicLines } from "./write-service.js";
import { DomainError } from "../core/errors.js";

const baseRows = (
  over: { status?: string; events?: number; pending?: Array<Record<string, unknown>> } = {}
) =>
  (text: string): Array<Record<string, unknown>> | undefined => {
    if (text.includes("FROM conditions WHERE id = $1 FOR UPDATE")) {
      return [{ id: 1, condition_no: "CL-2026-00042", status: over.status ?? "active",
                counterparty_id: 3, currency: "JPY", series_id: 1, effective_from: "2026-04-01" }];
    }
    if (text.includes("FROM parties WHERE id = $1")) return [{ id: 9, name: "新しい取引先" }];
    if (text.includes("count(*)::int AS n FROM condition_events")) return [{ n: over.events ?? 0 }];
    if (text.includes("SELECT current_date AS d")) return [{ d: "2026-09-08" }];
    if (text.includes("status = 'scheduled' AND id <> $2")) return over.pending ?? [];
    if (text.includes("UPDATE condition_schedules s")) return [];
    if (text.includes("AS documents")) {
      return [{ documents: 3, payments: 1, matters: 1, children: 0 }];
    }
    if (text.includes("INSERT INTO conditions")) return [{ id: 77 }];
    if (text.includes("UPDATE conditions")) return [{ id: 1 }];
    return undefined;
  };

test("相手先の変更は1行だけ書き、参照で追随するものを別建てで返す", async () => {
  const db = new FakeDatabase(baseRows());
  const result = await new ConditionWriteService(db).changeCounterparty(1, 9, "tester");

  const updates = db.all("UPDATE conditions SET counterparty_id");
  assert.equal(updates.length, 1, "書込は1文だけ");
  assert.deepEqual(result.changed, [{ target: "conditions.counterparty_id", rows: 1 }]);
  // 文書・支払・案件は書き換えていない
  assert.equal(db.all("UPDATE documents").length, 0);
  assert.equal(db.all("UPDATE payments").length, 0);
  assert.deepEqual(result.resolvesThrough.map((r) => r.target), [
    "この条件を出力した文書", "この条件に割り当てた支払", "この条件を参照する案件"
  ]);
  assert.ok(db.find("INSERT INTO audit_events"), "監査記録を残す");
  assert.ok(db.texts.includes("COMMIT"), "コミットする");
});

test("実績が無い条件は、金額をその場で書き換えられる（V2 に無かった経路）", async () => {
  const db = new FakeDatabase(baseRows({ events: 0 }));
  const result = await new ConditionWriteService(db)
    .updateEconomics(1, { mgAmount: 1500000, ratePpm: 150000 }, "tester");

  const update = db.find("UPDATE conditions SET mg_amount");
  assert.ok(update, "その場で更新する");
  assert.deepEqual(update!.params, [1, 1500000, 150000]);
  assert.equal(result.revisedTo, undefined);
  assert.equal(db.all("INSERT INTO conditions").length, 0, "改訂行は作らない");
});

test("通貨は、実績も支払も付いていなければその場で変えられる", async () => {
  const base = baseRows({ events: 0 });
  const db = new FakeDatabase((text) => {
    if (text.includes("AS events") && text.includes("AS payments")) return [{ events: 0, payments: 0 }];
    return base(text);
  });
  await new ConditionWriteService(db).updateEconomics(1, { currency: "USD" }, "tester");
  const update = db.find("UPDATE conditions SET currency");
  assert.ok(update, "その場で更新する");
  assert.deepEqual(update!.params, [1, "USD"]);
});

test("通貨は、実績か支払が付いていると変えられない（記録済みの金額が別の通貨として読まれる）", async () => {
  const base = baseRows({ events: 2 });
  const db = new FakeDatabase((text) => {
    if (text.includes("AS events") && text.includes("AS payments")) return [{ events: 2, payments: 1 }];
    return base(text);
  });
  await assert.rejects(
    () => new ConditionWriteService(db).updateEconomics(1, { currency: "USD" }, "tester"),
    (e: unknown) => e instanceof DomainError && /通貨は変えられません/.test(e.message));
  assert.equal(db.all("INSERT INTO conditions").length, 0, "改訂にもしない");
});

test("実績がある条件は改訂になり、旧版は superseded として残る", async () => {
  const db = new FakeDatabase(baseRows({ events: 2 }));
  const result = await new ConditionWriteService(db)
    .updateEconomics(1, { mgAmount: 1500000 }, "tester");

  assert.equal(result.revisedTo, 77);
  assert.ok(db.find("INSERT INTO conditions"), "新版を作る");
  const supersede = db.find("SET status = 'superseded'");
  assert.ok(supersede, "旧版を superseded にする");
  assert.deepEqual(supersede!.params, [1, 77]);
  assert.ok(db.find("INSERT INTO condition_scopes"), "範囲も引き継ぐ");
  // 案件の紐づけは新版へ移す。旧版に残ると、案件から見える条件が古い版で止まる。
  const carry = db.find("INSERT INTO matter_links")!;
  assert.deepEqual(carry.params, ["1", "77"]);
  assert.deepEqual(db.find("DELETE FROM matter_links WHERE target_type = 'condition'")!.params, ["1"]);
  const audit = db.find("INSERT INTO audit_events");
  assert.ok(String(audit!.params[1]).includes("revise"));
});

test("旧版と無効の条件は編集を受け付けない", async () => {
  for (const status of ["superseded", "void"]) {
    const db = new FakeDatabase(baseRows({ status }));
    await assert.rejects(
      () => new ConditionWriteService(db).updateEconomics(1, { mgAmount: 1 }, "tester"),
      (error: unknown) => error instanceof DomainError && error.code === "CONFLICT"
    );
    assert.ok(db.texts.includes("ROLLBACK"), "失敗したらロールバックする");
  }
});

test("変更する項目が空なら弾く", async () => {
  const db = new FakeDatabase(baseRows());
  await assert.rejects(
    () => new ConditionWriteService(db).updateEconomics(1, {}, "tester"),
    (error: unknown) => error instanceof DomainError && error.code === "VALIDATION"
  );
});

test("範囲の置き換えは削除してから入れ直す", async () => {
  const db = new FakeDatabase(baseRows());
  const result = await new ConditionWriteService(db).replaceScopes(1, [
    { scopeType: "region", label: "台湾", code: "TW" },
    { scopeType: "region", label: "  ", code: null },
    { scopeType: "language", label: "繁体字中国語", code: null }
  ], "tester");

  assert.ok(db.find("DELETE FROM condition_scopes"));
  assert.equal(db.all("INSERT INTO condition_scopes").length, 2, "空ラベルは捨てる");
  assert.equal(result.changed[0].target, "condition_scopes");
});

test("権限不足（42501）は機能縮退できる形の DomainError に変換する", async () => {
  const db = new FakeDatabase(() => { throw Object.assign(new Error("denied"), { code: "42501" }); });
  await assert.rejects(
    () => new ConditionWriteService(db).changeCounterparty(1, 9, "tester"),
    (error: unknown) => error instanceof DomainError && error.code === "DB_FORBIDDEN"
  );
});

// ---- 契約変更の適用開始日 ----

const FUTURE = "2027-04-01";

test("未来の適用開始日を渡すと、いまの版は生きたまま予約の版ができる", async () => {
  const db = new FakeDatabase(baseRows({ events: 3 }));
  const r = await new ConditionWriteService(db)
    .updateEconomics(1, { ratePpm: 150000 }, "tester", FUTURE);

  const insert = db.find("INSERT INTO conditions")!;
  assert.match(insert.text, /'scheduled'|\$\d+ FROM conditions/, "新版を挿す");
  assert.ok(insert.params.includes("scheduled"), "予約の版として置く");
  assert.ok(insert.params.includes(FUTURE), "適用開始日を持たせる");
  // 旧版は superseded にしない。active が2行あると集計が二重になるので
  // 新版のほうを scheduled にして避ける。
  assert.equal(db.find("SET status = 'superseded'"), undefined,
    "適用日が来るまで、いまの版が効いたままでなければならない");
  assert.equal(r.revisedTo, 77);
});

test("適用開始日が今日以前なら、これまでどおり即座に切り替わる", async () => {
  const db = new FakeDatabase(baseRows({ events: 3 }));
  await new ConditionWriteService(db).updateEconomics(1, { ratePpm: 150000 }, "tester", "2026-01-01");
  assert.ok(db.find("SET status = 'superseded'"), "旧版はその場で差し替え済みになる");
});

test("適用開始日を省いても、新版は今日から適用として記録する", async () => {
  const db = new FakeDatabase(baseRows({ events: 3 }));
  await new ConditionWriteService(db).updateEconomics(1, { ratePpm: 150000 }, "tester");
  const insert = db.find("INSERT INTO conditions")!;
  assert.match(insert.text, /current_date/,
    "JS の時計ではなく SQL の current_date（時差で1日ずれる）");
});

test("予約は系列に1つだけ。二重に入れさせない", async () => {
  const db = new FakeDatabase(baseRows({
    events: 3, pending: [{ id: 55, condition_no: "CL-R2", effective_from: "2027-01-01" }] }));
  await assert.rejects(
    () => new ConditionWriteService(db).updateEconomics(1, { ratePpm: 150000 }, "tester", FUTURE),
    /すでに 2027-01-01 適用の改訂が予定されています/);
  assert.equal(db.find("INSERT INTO conditions"), undefined);
});

test("予約そのものを直すときは、版を増やさず上書きする", async () => {
  const db = new FakeDatabase(baseRows({ status: "scheduled", events: 0 }));
  await new ConditionWriteService(db).updateEconomics(1, { ratePpm: 160000 }, "tester", FUTURE);
  assert.equal(db.find("INSERT INTO conditions"), undefined, "まだ効いていないので版は増やさない");
  const update = db.find("UPDATE conditions SET")!;
  assert.ok(update.params.includes(FUTURE));
});

test("改訂は予定明細を新版へ引き継ぐ（写さずに移す）", async () => {
  const db = new FakeDatabase(baseRows({ events: 3 }));
  await new ConditionWriteService(db).updateEconomics(1, { flatAmount: 300000 }, "tester", FUTURE);
  const carry = db.find("UPDATE condition_schedules s")!;
  assert.ok(carry, "引き継がないと、12回分の予定が改訂で消える");
  assert.match(carry.text, /SET condition_id = \$2/, "両方の版に残すと予定の合計が二重になる");
  assert.match(carry.text, /due_on >= \$3::date/, "適用日より前の回は旧版のまま");
  assert.match(carry.text, /NOT EXISTS \(SELECT 1 FROM condition_events/,
    "実績が付いた回は動かさない");
});

test("改訂は系列を引き継ぐ", async () => {
  const db = new FakeDatabase(baseRows({ events: 3 }));
  await new ConditionWriteService(db).updateEconomics(1, { ratePpm: 150000 }, "tester");
  assert.match(db.find("INSERT INTO conditions")!.text, /series_id/,
    "系列が切れると AG の消化累計が版ごとに分かれる");
});

test("作品と独占性も編集で直せる。無い作品は断る", async () => {
  const rows = baseRows({ events: 0 });
  const db: FakeDatabase = new FakeDatabase((t, params) => {
    if (t.includes("SELECT id FROM works WHERE id")) return params[0] === 9 ? [{ id: 9 }] : [];
    return rows(t);
  });
  await new ConditionWriteService(db).updateEconomics(1, { workId: 9, exclusivity: "exclusive" }, "tester");
  const update = db.find("UPDATE conditions SET work_id");
  assert.ok(update, "登録と同じ項目を編集でも受ける");
  assert.deepEqual(update!.params, [1, 9, "exclusive"]);

  await assert.rejects(
    () => new ConditionWriteService(db).updateEconomics(1, { workId: 404 }, "tester"), /作品 404 が見つかりません/);
});

// ---- 無効化 → 削除 -----------------------------------------------------

const deleteRows = (
  over: { status?: string; blockers?: Record<string, number> } = {}
) => (text: string): Array<Record<string, unknown>> | undefined => {
  if (text.includes("FROM conditions WHERE id = $1 FOR UPDATE")) {
    return [{ id: 1, condition_no: "CL-2026-00042", status: over.status ?? "active",
              counterparty_id: 3, currency: "JPY", series_id: 1, effective_from: null }];
  }
  if (text.includes("AS older_versions")) {
    return [{ events: 0, out_refs: 0, documents: 0, payments: 0, statements: 0,
              statement_lines: 0, matters: 0, children: 0, older_versions: 0, ...over.blockers }];
  }
  if (text.includes("AS documents")) return [{ documents: 0, payments: 0, matters: 0, children: 0 }];
  if (text.includes("UPDATE conditions")) return [{ id: 1 }];
  return undefined;
};

test("無効化は行を残し、理由を備考に足す", async () => {
  const db = new FakeDatabase(deleteRows());
  const result = await new ConditionWriteService(db).void(1, "登録ミス", "tester");
  const update = db.find("SET status = 'void'");
  assert.ok(update, "状態を変えるだけで消さない");
  assert.deepEqual(update!.params, [1, "無効化：登録ミス"]);
  assert.equal(db.all("DELETE FROM conditions").length, 0);
  assert.deepEqual(result.changed, [{ target: "conditions（無効化）", rows: 1 }]);
  const audit = db.find("INSERT INTO audit_events");
  assert.equal(audit!.params[1], "condition.void");
});

test("無効化の取り消し：有効に戻し、理由を備考に足す。新しい版や同じ内容の条件が生きていれば戻さない", async () => {
  const db = new FakeDatabase((t) => {
    if (t.includes("FROM conditions WHERE id = $1 FOR UPDATE")) return [{ id: 1, condition_no: "CL-1", status: "void", counterparty_id: 3, currency: "JPY", series_id: null, effective_from: null }];
    if (t.includes("UPDATE conditions")) return [{ id: 1 }];
    return [];
  });
  const r = await new ConditionWriteService(db).unvoid(1, "整理で間違えて無効にした", "t");
  const up = db.find("SET status = $2")!;
  assert.deepEqual(up.params, [1, "active", "無効化の取り消し：整理で間違えて無効にした"]);
  assert.deepEqual(r.changed, [{ target: "conditions（無効化の取り消し）", rows: 1 }]);
  assert.equal(db.find("INSERT INTO audit_events")!.params[1], "condition.unvoid");

  const withLive = new FakeDatabase((t) => {
    if (t.includes("FROM conditions WHERE id = $1 FOR UPDATE")) return [{ id: 1, condition_no: "CL-1", status: "void", counterparty_id: 3, currency: "JPY", series_id: 1, effective_from: null }];
    if (t.includes("status IN ('active', 'scheduled') LIMIT 1") && t.includes("COALESCE(series_id, id)")) return [{ id: 2, condition_no: "CL-1-R2" }];
    return [];
  });
  await assert.rejects(() => new ConditionWriteService(withLive).unvoid(1, "x", "t"), /新しい版 CL-1-R2 が生きています/);
  const withDup = new FakeDatabase((t) => {
    if (t.includes("FROM conditions WHERE id = $1 FOR UPDATE")) return [{ id: 1, condition_no: "CL-1", status: "void", counterparty_id: 3, currency: "JPY", series_id: null, effective_from: null }];
    if (t.includes("JOIN conditions d ON")) return [{ id: 9, condition_no: "CL-9" }];
    return [];
  });
  await assert.rejects(() => new ConditionWriteService(withDup).unvoid(1, "x", "t"), /CL-9 が有効です/);
  await assert.rejects(() => new ConditionWriteService(db).unvoid(1, " ", "t"), /理由は必須/);
});

test("理由なしでは無効化できない", async () => {
  const db = new FakeDatabase(deleteRows());
  await assert.rejects(() => new ConditionWriteService(db).void(1, " ", "t"), /理由は必須/);
});

test("旧版と無効化済みは無効化できない", async () => {
  await assert.rejects(
    () => new ConditionWriteService(new FakeDatabase(deleteRows({ status: "superseded" }))).void(1, "x", "t"),
    /最新版を無効化/);
  await assert.rejects(
    () => new ConditionWriteService(new FakeDatabase(deleteRows({ status: "void" }))).void(1, "x", "t"),
    /すでに無効化/);
});

test("削除は無効化済みで、何も指していないものだけ", async () => {
  // 2段階。いきなり消せる作りにすると押し間違いが取り返せない。
  const active = new FakeDatabase(deleteRows({ status: "active" }));
  await assert.rejects(() => new ConditionWriteService(active).remove(1, "t"), /先に無効化/);
  assert.equal(active.all("DELETE FROM conditions").length, 0);

  const voided = new FakeDatabase(deleteRows({ status: "void" }));
  const result = await new ConditionWriteService(voided).remove(1, "t");
  assert.deepEqual(result, { deleted: true, conditionNo: "CL-2026-00042" });
  assert.ok(voided.find("DELETE FROM conditions WHERE id = $1"));
  assert.equal(voided.find("INSERT INTO audit_events")!.params[1], "condition.delete");
});

test("指しているものがあれば消さず、何が指しているかを言う", async () => {
  // 取り消した実績も数える。取り消しの記録がこの条件を指している。
  const db = new FakeDatabase(deleteRows({
    status: "void", blockers: { events: 2, documents: 1, out_refs: 1, older_versions: 1 }
  }));
  await assert.rejects(() => new ConditionWriteService(db).remove(1, "t"), (e: DomainError) => {
    assert.match(e.message, /実績 2 件/);
    assert.match(e.message, /文書 1 件/);
    assert.match(e.message, /アウト条件にした実績 1 件/);
    assert.match(e.message, /改訂された旧版 1 件/);
    return true;
  });
  assert.equal(db.all("DELETE FROM conditions").length, 0);
});

test("定期課金も金額が要る。空だと毎月の額を持たない条件ができる", async () => {
  // flat_amount を「1回あたり」として読むので、ここが空だと計算が 0 になる。
  // 画面も定期課金のとき金額欄を出していなかったので、素通りしていた。
  const db = new FakeDatabase(() => []);
  await assert.rejects(
    () => new ConditionWriteService(db).create({
      name: "月次保守", direction: "in", kind: "service",
      counterpartyId: 1, currency: "JPY", pricingModel: "subscription"
    }, "k"),
    /1回あたりの金額を入れてください/);
});

test("許諾セット：定額の行は flat_amount・計算方式 fixed で、再許諾の可否と計算書の時期を束で持つ", async () => {
  const db = new FakeDatabase((t) => {
    if (t.includes("SELECT title FROM works")) return [{ title: "作品A" }];
    if (t.includes("FROM parties WHERE id = $1")) return [{ id: 3, name: "権利元" }];
    if (t.includes("FROM works WHERE id")) return [{ id: 5, title: "作品A" }];
    if (t.includes("current_value")) return [{ current_value: 1 }];
    if (t.includes("INSERT INTO conditions")) return [{ id: 1, condition_no: "CL-1" }];
    return [];
  });
  const svc = new ConditionWriteService(db);
  await svc.createLicenseSet({
    counterpartyId: 3, workId: 5, sublicensable: true, sublicenseConsentDefault: "covered", statementTiming: "periodic",
    paymentTerms: "計算書送付後30日以内",
    rows: [{ usageType: "in_house", ratePct: 0, pricingModel: "fixed", flatAmount: 500000 },
           { usageType: "sublicense", ratePct: 8 }]
  }, "a");
  const inserts = db.all("INSERT INTO conditions");
  assert.equal(inserts.length, 2);
  const fixed = inserts[0].params, rate = inserts[1].params;
  assert.equal(fixed[15], "fixed"); assert.equal(fixed[18], 500000); assert.equal(fixed[16], null);
  assert.equal(rate[15], "revenue_rate"); assert.equal(rate[16], 80000);
  assert.equal(fixed[9], true, "sublicensable");
  assert.equal(fixed[10], "covered", "sublicense_consent の既定");
  assert.equal(fixed[36], "periodic", "statement_timing");
  assert.equal(fixed[22], "計算書送付後30日以内");
  await assert.rejects(() => svc.createLicenseSet({ counterpartyId: 3, workId: 5,
    rows: [{ usageType: "in_house", ratePct: 0, pricingModel: "fixed", flatAmount: null }] }, "a"), /定額の金額/);
});

test("業務委託の明細：1 行＝条件 1 本。行の納期・契約形式・帰属・単位が条件に入り、受注者帰属なら利用許諾条件も立つ", async () => {
  const db: FakeDatabase = new FakeDatabase((t, params) => {
    if (t.includes("FROM parties WHERE id = $1")) return [{ id: 3, name: "ブエノデザイン" }];
    if (t.includes("AS source_title FROM works")) return [{ title: "J-TAG", source_title: null }];
    if (t.includes("SELECT title FROM works")) return [{ title: "J-TAG" }];
    if (t.includes("FROM works WHERE id")) return [{ id: 5, title: "J-TAG" }];
    if (t.includes("current_value")) return [{ current_value: 1 }];
    if (t.includes("INSERT INTO conditions")) return [{ id: 10 + db.all("INSERT INTO conditions").length, condition_no: "CL-x" }];
    if (t.includes("usage_type = $3 AND status IN")) return [];
    return [];
  });
  const svc = new ConditionWriteService(db);
  const r = await svc.createServiceSet({
    title: "J-TAG Web サイト制作", counterpartyId: 3, workId: 5, contractForm: "請負", deliverableOwnership: "orderer",
    paymentTerms: "検収後 月末締め翌月末払い",
    rows: [
      { kind: "service", name: "TOP デザイン", pricingModel: "unit_rate", unitAmount: 150000, quantity: 1, unitLabel: "式", deliveryDue: "2026-11-14" },
      { kind: "service", name: "A1 パネル", pricingModel: "unit_rate", unitAmount: 70000, quantity: 1, unitLabel: "式",
        deliveryDue: "2026-12-05", contractForm: "準委任", deliverableOwnership: "contractor" },
      { kind: "expense", name: "交通費", pricingModel: "fixed", flatAmount: 5000 }
    ],
    license: { mode: "included", usageType: "in_house" },
    payment: { mode: "per_delivery" }
  }, "a");
  const inserts = db.all("INSERT INTO conditions");
  assert.equal(inserts.length, 4, "委託料 2 本＋実費 1 本＋利用許諾 1 本");
  const [top, panel, expense, license] = inserts.map((q) => q.params);
  assert.equal(top[4], "J-TAG_TOP デザイン", "業務委託の条件名は 作品名_業務名"); assert.equal(top[13], "2026-11-14", "納期は行ごと（delivery_due）");
  assert.equal(top[37], "式", "単位");
  assert.equal(panel[29], "準委任", "行の契約形式が既定に勝つ"); assert.equal(panel[26], "contractor");
  assert.equal(expense[21], "exempt", "実費は非課税");
  assert.equal(license[3], "license"); assert.equal(license[4], "J-TAG｜自社製造・自社販売");
  assert.equal(license[34], "included", "許諾料は委託報酬に含む");
  assert.ok(license.some((v: unknown) => String(v).includes("許諾料の扱い：業務委託料に含む（実質無償）")), "備考に書く");
  assert.equal(license[15], "none", "含むなら計算なし");
  assert.equal(r.licenseConditions.length, 1); assert.equal(r.licenseConditions[0].existed, false);
});

test("業務委託の明細：行ごとに作品を持てる。受注者帰属なら作品ごとに利用許諾条件が立つ（同じ作品は 1 本）", async () => {
  const titles: Record<number, string> = { 5: "J-TAG", 7: "K-POP" };
  const db: FakeDatabase = new FakeDatabase((t, params) => {
    if (t.includes("FROM parties WHERE id = $1")) return [{ id: 3, name: "ブエノデザイン" }];
    if (t.includes("SELECT title FROM works")) return [{ title: titles[Number(params?.[0])] }];
    if (t.includes("FROM works WHERE id")) return [{ id: Number(params?.[0]) }];
    if (t.includes("current_value")) return [{ current_value: 1 }];
    if (t.includes("INSERT INTO conditions")) return [{ id: 10 + db.all("INSERT INTO conditions").length, condition_no: "CL-x" }];
    if (t.includes("usage_type = $3 AND work_part_id IS NOT DISTINCT FROM $4")) return Number(params?.[0]) === 7 ? [{ id: 99, condition_no: "CL-99" }] : [];
    return [];
  });
  const r = await new ConditionWriteService(db).createServiceSet({
    title: "素材制作", counterpartyId: 3, workId: 5, deliverableOwnership: "contractor",
    rows: [
      { kind: "service", name: "J-TAG ロゴ", flatAmount: 100 },
      { kind: "service", name: "K-POP ロゴ", flatAmount: 200, workId: 7 },
      { kind: "service", name: "社内資料", flatAmount: 300, workId: null, deliverableOwnership: "orderer" },
      { kind: "service", name: "J-TAG バナー", flatAmount: 400, workId: 5 }
    ],
    license: { mode: "free", usageType: "in_house" }
  }, "a");
  const inserts = db.all("INSERT INTO conditions").map((q) => q.params);
  assert.deepEqual(inserts.slice(0, 4).map((p) => p[6]), [5, 7, null, 5], "行の作品（未指定は上の作品、null は作品なし）");
  assert.equal(inserts.length, 5, "委託料 4 本＋J-TAG の利用許諾 1 本（K-POP は既にある）");
  assert.equal(inserts[4][6], 5);
  assert.deepEqual(r.licenseConditions.map((c) => [c.id, c.existed]), [[15, false], [99, true]]);
});

test("業務委託の明細：委託料の行が複数なら品目名が要る。受注者帰属で作品が無ければ止める", async () => {
  const svc = new ConditionWriteService(new FakeDatabase(() => []));
  await assert.rejects(() => svc.createServiceSet({ title: "x", counterpartyId: 3,
    rows: [{ kind: "service", flatAmount: 1 }, { kind: "service", flatAmount: 2 }] }, "a"), /行ごとに品目名/);
  await assert.rejects(() => svc.createServiceSet({ title: "x", counterpartyId: 3, deliverableOwnership: "contractor",
    rows: [{ kind: "service", flatAmount: 1 }], license: { mode: "included" } }, "a"), /作品が要ります/);
  await assert.rejects(() => svc.createServiceSet({ title: "x", counterpartyId: 3, workId: 5, deliverableOwnership: "contractor",
    rows: [{ kind: "service", flatAmount: 1 }], license: { mode: "separate" } }, "a"), /一括の額か料率/);
});

test("業務委託の許諾の計算方法：一括＋ロイヤリティは料率の条件に一括の額を持ち、出版なら一括払いの回も立てる", async () => {
  const db: FakeDatabase = new FakeDatabase((t) => {
    if (t.includes("FROM parties WHERE id = $1")) return [{ id: 3, name: "山田" }];
    if (t.includes("SELECT title FROM works")) return [{ title: "Role&Roll 242" }];
    if (t.includes("FROM works WHERE id")) return [{ id: 5 }];
    if (t.includes("current_value")) return [{ current_value: 1 }];
    if (t.includes("INSERT INTO conditions")) return [{ id: 10 + db.all("INSERT INTO conditions").length, condition_no: "CL-x" }];
    if (t.includes("to_regclass('pub_lump_installments')")) return [{ t: true, c: true }];
    return [];
  });
  const base = { title: "リプレイ原稿", counterpartyId: 3, workId: 5, deliverableOwnership: "contractor" as const,
                 rows: [{ kind: "service" as const, name: "原稿", flatAmount: 200000 }] };
  await new ConditionWriteService(db).createServiceSet({
    ...base, license: { mode: "separate", usageType: "pub_print", ratePct: 8, flatAmount: 300000 } }, "a");
  const license = db.all("INSERT INTO conditions").map((q) => q.params)[1];
  assert.equal(license[15], "revenue_rate", "両方あるときは計算方式を料率に");
  assert.ok(license.includes(80000), "料率 8% は ppm で");
  assert.ok(license.includes(300000), "一括の額は定額の列に");
  assert.ok(license.some((v: unknown) => String(v).includes("一括＋ロイヤリティ（一括 金300,000円とは別に、料率 8% のロイヤリティを支払う）")), "備考");
  assert.deepEqual(db.all("SET pub_fee_mode").map((q) => q.params), [[12, "lump_separate"]]);
  assert.deepEqual(db.all("INSERT INTO pub_lump_installments").map((q) => q.params), [[12, 300000, "a"]]);

  const lumpOnly = new FakeDatabase((t) => {
    if (t.includes("FROM parties WHERE id = $1")) return [{ id: 3, name: "山田" }];
    if (t.includes("SELECT title FROM works")) return [{ title: "ゲーム" }];
    if (t.includes("FROM works WHERE id")) return [{ id: 5 }];
    if (t.includes("current_value")) return [{ current_value: 1 }];
    if (t.includes("INSERT INTO conditions")) return [{ id: 20, condition_no: "CL-y" }];
    if (t.includes("to_regclass('pub_lump_installments')")) return [{ t: true, c: true }];
    return [];
  });
  await new ConditionWriteService(lumpOnly).createServiceSet({
    ...base, license: { mode: "separate", usageType: "in_house", flatAmount: 50000 } }, "a");
  const lic2 = lumpOnly.all("INSERT INTO conditions").map((q) => q.params)[1];
  assert.equal(lic2[15], "fixed", "一括だけなら定額");
  assert.ok(lic2.some((v: unknown) => String(v).includes("許諾料の扱い：一括（金50,000円）")));
  assert.equal(lumpOnly.all("pub_lump_installments").length, 0, "出版でなければ一括払いの回は立てない");

  const svc = new ConditionWriteService(new FakeDatabase(() => []));
  await assert.rejects(() => svc.createServiceSet({ ...base, license: { mode: "separate", ratePct: 0 } }, "a"), /0 より大きく 100 以下/);
  await assert.rejects(() => svc.createServiceSet({ ...base, license: { mode: "separate", flatAmount: 0 } }, "a"), /一括の許諾料は 0 より大きく/);
});

test("定期払いの予定明細：from〜to を every か月ごとに 1 回、期の末日が発生日", () => {
  const lines = periodicLines("2026-11-01", "2027-01-31", 1, 20000, "サーバー管理");
  assert.equal(lines.length, 3);
  assert.deepEqual(lines.map((l) => [l.serviceFrom, l.serviceTo, l.dueOn]),
    [["2026-11-01", "2026-11-30", "2026-11-30"], ["2026-12-01", "2026-12-31", "2026-12-31"], ["2027-01-01", "2027-01-31", "2027-01-31"]]);
  assert.equal(lines[0].triggerKind, "periodic"); assert.equal(lines[0].plannedAmount, 20000);
  assert.equal(lines[0].label, "サーバー管理 2026-11");
  assert.equal(periodicLines("2027-01-01", "2026-01-01", 1, 1, "x").length, 0);
});

// ---- 共著の取り分（A-068 / A-070）----

const shareRows = (over: { counterparty?: number; mg?: number | null } = {}) => (text: string): Array<Record<string, unknown>> | undefined => {
  if (text.includes("FROM conditions WHERE id = $1 FOR UPDATE")) {
    return [{ id: 1, condition_no: "CL-1", status: "active", counterparty_id: over.counterparty ?? 21, currency: "JPY", series_id: 1, effective_from: null }];
  }
  if (text.includes("SELECT condition_no, direction, kind, pricing_model, mg_amount, ag_amount, work_id FROM conditions")) {
    return [{ condition_no: "CL-1", direction: "in", kind: "license", pricing_model: "revenue_rate",
              mg_amount: over.mg ?? null, ag_amount: null, work_id: 7 }];
  }
  if (text.includes("SELECT counterparty_id FROM conditions WHERE id = $1")) return [{ counterparty_id: over.counterparty ?? 21 }];
  if (text.includes("c.work_id = $2 AND c.id <> $1")) return [{ id: 2, condition_no: "CL-2" }];
  if (text.includes("SELECT id FROM parties WHERE id = ANY")) return [{ id: 21 }, { id: 22 }];
  if (text.includes("AS documents")) return [{ documents: 0, payments: 0, matters: 0, children: 0 }];
  return undefined;
};

test("取り分の置き換え：行を入れ直し、分配を誰がするかを条件に書く", async () => {
  const db = new FakeDatabase(shareRows());
  const r = await new ConditionWriteService(db).replaceShares(1,
    [{ partyId: 21, sharePpm: 666667 }, { partyId: 22, sharePpm: 333333 }], "tester");
  assert.equal(db.all("INSERT INTO condition_shares").length, 2);
  assert.deepEqual(db.find("UPDATE conditions SET distribution")!.params, [1, "direct"], "空は direct");
  assert.equal(r.changed[0].target, "condition_shares");

  // 同じ作品の紙・電子にも入れる。
  const db3 = new FakeDatabase(shareRows());
  const r3 = await new ConditionWriteService(db3).replaceShares(1,
    [{ partyId: 21, sharePpm: 666667 }, { partyId: 22, sharePpm: 333333 }], "tester", null, { applyToWork: true });
  assert.equal(db3.all("INSERT INTO condition_shares").length, 4, "2 本 × 2 行");
  assert.deepEqual(r3.changed.map((c) => c.target), ["condition_shares", "condition_shares:CL-2"]);

  // 取り分を外すと distribution も空に戻る。
  const db2 = new FakeDatabase(shareRows());
  await new ConditionWriteService(db2).replaceShares(1, [], "tester");
  assert.deepEqual(db2.find("UPDATE conditions SET distribution")!.params, [1, null]);
});

test("代表が分配する契約：相手先が取り分に無くてよい（全額を分配）。MG があってもよい", async () => {
  const db0 = new FakeDatabase(shareRows({ counterparty: 99 }));
  await new ConditionWriteService(db0).replaceShares(1,
    [{ partyId: 21, sharePpm: 500000 }, { partyId: 22, sharePpm: 500000 }], "tester", "representative");
  assert.deepEqual(db0.find("UPDATE conditions SET distribution")!.params, [1, "representative"]);
  const db = new FakeDatabase(shareRows({ mg: 100000 }));
  await new ConditionWriteService(db).replaceShares(1,
    [{ partyId: 21, sharePpm: 500000 }, { partyId: 22, sharePpm: 500000 }], "tester", "representative");
  assert.deepEqual(db.find("UPDATE conditions SET distribution")!.params, [1, "representative"]);
  // 当社が分配するときは MG のある条件に付けられない。
  await assert.rejects(
    () => new ConditionWriteService(new FakeDatabase(shareRows({ mg: 100000 }))).replaceShares(1,
      [{ partyId: 21, sharePpm: 500000 }, { partyId: 22, sharePpm: 500000 }], "tester"),
    (e: unknown) => e instanceof DomainError && /MG・AG/.test(e.message));
});

test("出版セット：支払条件が空なら媒体ごとの既定（紙は刷部数確定の都度、電子は年 1 回の集計）。書いてあればそれ", async () => {
  const mk = () => new FakeDatabase((t) => {
    if (t.includes("SELECT title FROM works")) return [{ title: "作品A" }];
    if (t.includes("FROM parties WHERE id = $1")) return [{ id: 3, name: "権利元" }];
    if (t.includes("FROM works WHERE id")) return [{ id: 5, title: "作品A" }];
    if (t.includes("current_value")) return [{ current_value: 1 }];
    if (t.includes("INSERT INTO conditions")) return [{ id: 1, condition_no: "CL-1" }];
    return [];
  });
  const empty = mk();
  await new ConditionWriteService(empty).createPublishingSet({
    counterpartyId: 3, workId: 5, print: { ratePct: 10, exclusivity: null }, digital: { ratePct: 15, exclusivity: null }
  }, "a");
  const [print, digital] = empty.all("INSERT INTO conditions").map((q) => q.params);
  assert.equal(print[22], PUB_PRINT_PAYMENT_TERMS);
  assert.equal(digital[22], PUB_DIGITAL_PAYMENT_TERMS);
  assert.equal(PUB_PRINT_PAYMENT_TERMS, "都度払い（刊行日を含む月の翌月末日払い）");
  assert.equal(PUB_DIGITAL_PAYMENT_TERMS, "毎年7月1日〜翌年6月30日を集計期間とし、10月末日までに支払う。");

  const given = mk();
  await new ConditionWriteService(given).createPublishingSet({
    counterpartyId: 3, workId: 5, paymentTerms: "月末締め翌月末払い", print: { ratePct: 10, exclusivity: null }, digital: { ratePct: 15, exclusivity: null }
  }, "a");
  assert.deepEqual(given.all("INSERT INTO conditions").map((q) => q.params[22]), ["月末締め翌月末払い", "月末締め翌月末払い"]);
});

test("出版セット：版元（対象の許諾先）を選ぶと、一律の条件があっても版元専用の条件を足せる。条件名に版元が入る", async () => {
  const mk = () => new FakeDatabase((t, params) => {
    if (t.includes("SELECT name FROM parties WHERE id = $1")) return Number(params?.[0]) === 7 ? [{ name: "株式会社KADOKAWA" }] : [{ name: "権利元" }];
    if (t.includes("FROM parties WHERE id")) return [{ id: 3, name: "権利元" }];
    if (t.includes("SELECT title FROM works")) return [{ title: "作品A" }];
    if (t.includes("FROM works WHERE id")) return [{ id: 5, title: "作品A" }];
    // もうある条件：一律の紙出版（版元なし）。
    if (t.includes("c.target_party_id") && t.includes("FROM conditions c")) {
      return [{ condition_no: "CL-9", usage_type: "pub_print", name: "作品A｜紙出版", target_party_id: null, media: ["print"] }];
    }
    if (t.includes("current_value")) return [{ current_value: 1 }];
    if (t.includes("INSERT INTO conditions")) return [{ id: 1, condition_no: "CL-1" }];
    return [];
  });
  const db = mk();
  await new ConditionWriteService(db).createPublishingSet({
    counterpartyId: 3, workId: 5, print: { ratePct: 8, exclusivity: null, targetPartyId: 7 }
  }, "a");
  const q = db.all("INSERT INTO conditions")[0]!;
  assert.equal(q.params[4], "作品A｜紙出版（株式会社KADOKAWA）");
  assert.equal(q.params[35], 7, "対象の許諾先（版元）");
  // 版元を選ばない（一律）なら、もうある一律の条件とぶつかる。
  await assert.rejects(
    () => new ConditionWriteService(mk()).createPublishingSet({ counterpartyId: 3, workId: 5, print: { ratePct: 8, exclusivity: null } }, "a"),
    (e: unknown) => e instanceof DomainError && /既にあります/.test(e.message));
});

test("出版セット：電子の支払条件の文が年 4 回なら、周期も四半期になる（文だけ年 4 回で周期が年 1 回のままにしない）", async () => {
  const mk = () => new FakeDatabase((t) => {
    if (t.includes("FROM parties WHERE id")) return [{ id: 3, name: "甲", kind: "corporate" }];
    if (t.includes("FROM works WHERE id")) return [{ id: 5, title: "作品A" }];
    if (t.includes("current_value")) return [{ current_value: 1 }];
    if (t.includes("INSERT INTO conditions")) return [{ id: 1, condition_no: "CL-1" }];
    return [];
  });
  const terms = "毎年1月1日〜3月31日、4月1日〜6月30日、7月1日〜9月30日及び10月1日〜12月31日を集計期間とし、各集計期間の末日の3か月後の月の末日までに支払う。";
  const fake = mk();
  await new ConditionWriteService(fake).createPublishingSet({
    counterpartyId: 3, workId: 5, digital: { ratePct: 42.5, exclusivity: null, paymentTerms: terms }
  }, "a");
  const q = fake.all("INSERT INTO conditions")[0]!;
  assert.equal(q.params[22], terms);
  assert.ok(q.params.includes("quarter"), "周期が quarter で入る");
});

test("業務委託の明細：保証利用許諾料に代える（A-075）。行の金額が保証額（MG）、利用形態ごとに許諾条件、対象の対応と予定明細が立つ", async () => {
  const db: FakeDatabase = new FakeDatabase((t, params) => {
    if (t.includes("FROM parties WHERE id = $1")) return [{ id: 3, name: "山田 太郎" }];
    // 新しく作ったパート（21・22）はその作品のもの。
    if (t.includes("FROM work_parts WHERE id = $1 AND work_id = $2")) return [{ id: Number(params?.[0]) }];
    if (t.includes("SELECT title FROM works")) return [{ title: "夜明けの設計者" }];
    if (t.includes("FROM works WHERE id")) return [{ id: 5, title: "夜明けの設計者" }];
    if (t.includes("current_value")) return [{ current_value: 1 }];
    if (t.includes("INSERT INTO conditions")) return [{ id: 10 + db.all("INSERT INTO conditions").length, condition_no: "CL-x" }];
    if (t.includes("INSERT INTO work_parts")) return [{ id: 20 + db.all("INSERT INTO work_parts").length }];
    if (t.includes("SELECT id, status, pricing_model, kind FROM conditions WHERE id = $1")) {
      return [{ id: 11, status: "active", pricing_model: "unit_rate", kind: "service" }];
    }
    return [];
  });
  const svc = new ConditionWriteService(db);
  const base = {
    title: "書籍『夜明けの設計者』 制作", counterpartyId: 3, workId: 5, contractForm: "請負",
    deliverableOwnership: "contractor" as const,
    rows: [
      // 構成要素（A-078）：原稿はコアロジック、イラストはサブコンポーネントとして新しく作る。
      { kind: "service" as const, name: "原稿", pricingModel: "unit_rate" as const, unitAmount: 250000, quantity: 1, unitLabel: "式", deliveryDue: "2026-11-30", newPartRole: "core" as const },
      { kind: "service" as const, name: "イラスト", pricingModel: "unit_rate" as const, unitAmount: 50000, quantity: 1, unitLabel: "点", deliveryDue: "2026-11-30", newPartRole: "sub" as const }
    ],
    payment: { mode: "per_delivery" as const }
  };
  const license = {
    mode: "in_lieu" as const, rates: [{ usageType: "pub_print" as const, ratePct: 10 }, { usageType: "pub_digital" as const, ratePct: 15 }],
    // 初版の算定の基礎（見込み）：1,000 円 × 3,000 部 × 10% ＝ 300,000 ＝ 原稿 250,000 ＋ イラスト 50,000。
    firstEdition: { price: 1000, copies: 3000, ratePct: 10, exemptCopies: null },
    confirmWithinDays: 45, payOn: "2026-12-25", exemptLaterPct: 1,
    // 利用許諾条件は出版基本契約（8）の個別契約。業務委託の基本契約（7）とは別。
    agreementId: 8,
    // クレジット表記は作品から引用（文言は控え）。再許諾は可（都度合意）。
    creditFromWork: true, creditNotice: "© 2026 山田太郎", sublicense: "consent" as const
  };
  const r = await svc.createServiceSet({ ...base, agreementId: 7, license }, "a");
  const inserts = db.all("INSERT INTO conditions");
  assert.equal(inserts.length, 6, "委託料 2 本＋利用許諾（原稿：紙・電子、イラスト：紙・電子）4 本");
  const [manuscript, art, print, digital, artPrint, artDigital] = inserts.map((q) => q.params);
  const parts = db.all("INSERT INTO work_parts");
  assert.equal(parts.length, 2, "新しい構成要素 2 つ");
  assert.deepEqual(parts.map((q) => [q.params[1], q.params[2]]), [["原稿", "core"], ["イラスト", "sub"]]);
  assert.equal(manuscript[7], 21, "委託料の行にもパートが付く"); assert.equal(art[7], 22);
  assert.equal(manuscript[1], 7, "委託料は業務委託の基本契約");
  assert.equal(print[1], 8, "利用許諾は出版基本契約"); assert.equal(digital[1], 8);
  assert.equal(manuscript[46], "初版利用許諾料", "受注者帰属の行の報酬名");
  assert.equal(art[46], "初版利用許諾料");
  assert.match(String(manuscript[25]), /算定の基礎（見込み）：本体価格 1,000円（税抜）× 初版 3,000部 × 10%/, "仕様に算定の基礎が足される");
  assert.equal(manuscript[18], 250000); assert.equal(art[18], 50000);
  assert.equal(print[3], "license"); assert.equal(print[4], "夜明けの設計者｜原稿｜紙出版", "作品名｜パート｜取引モデル");
  assert.equal(print[7], 21, "原稿のパート"); assert.equal(artPrint[7], 22); assert.equal(artPrint[4], "夜明けの設計者｜イラスト｜紙出版");
  assert.equal(print[34], "in_lieu", "許諾料の扱い");
  assert.equal(print[15], "revenue_rate"); assert.equal(print[16], 100000, "10% = 100000 ppm");
  assert.equal(print[19], null, "MG は持たない"); assert.equal(print[20], null, "AG も持たない（初版分は委託料の行で払う）");
  assert.equal(print[51], 1000, "初版の本体価格（見込み）"); assert.equal(print[52], 3000, "初版部数（見込み）");
  assert.equal(print[53], 100000, "初版の料率 10% = 100000 ppm"); assert.equal(print[54], 45, "確定の期限（受領後 45 日）");
  assert.equal(print[47], null, "初版の非加算は 0 → 空"); assert.equal(print[48], 1, "2 版目以降の非加算 1%");
  assert.equal(print[49], "© 2026 山田太郎", "クレジット表記の控え"); assert.equal(print[50], true, "作品から引用");
  assert.equal(print[9], true, "再許諾：可"); assert.equal(print[10], "required", "都度の同意");
  assert.equal(digital[16], 150000); assert.equal(digital[51], null, "初版の算定の基礎は先頭の 1 本だけ");
  assert.equal(artPrint[51], null, "サブのパートには初版の算定の基礎を持たせない"); assert.equal(artDigital[34], "in_lieu");
  assert.equal(digital[34], "in_lieu"); assert.equal(digital[50], true);
  assert.equal(manuscript[49], null, "委託料の行はクレジット表記を持たない"); assert.equal(manuscript[50], false);
  const covers = db.all("INSERT INTO condition_fee_covers");
  assert.equal(covers.length, 4, "許諾 4 本 × 同じパートの委託料 1 本");
  assert.deepEqual(covers.map((q) => q.params), [[13, 11], [14, 11], [15, 12], [16, 12]]);
  const schedules = db.all("INSERT INTO condition_schedules");
  assert.equal(schedules.length, 2, "各行に 1 回の予定明細");
  assert.equal(schedules[0].params[3], 250000); assert.equal(schedules[0].params[4], "2026-11-30", "締め＝納期");
  assert.equal(schedules[0].params[6], "2026-12-25", "支払日＝保証利用許諾料の支払期日");
  assert.equal(r.licenseConditions.length, 4); assert.equal(r.scheduled, 2);

  // 検証：60 日超・保証額の不一致・0 円の行・料率なし・定期払い
  await assert.rejects(() => svc.createServiceSet({ ...base, license: { ...license, payOn: "2027-02-10" } }, "a"), /60 日を超えています/);
  await assert.rejects(() => svc.createServiceSet({ ...base,
    license: { ...license, firstEdition: { price: 1000, copies: 2800, ratePct: 10 } } }, "a"), /合いません/);
  await assert.rejects(() => svc.createServiceSet({ ...base,
    license: { ...license, firstEdition: { price: 1000, copies: 3000, ratePct: 10, exemptCopies: 3000 } } }, "a"), /非加算部数/);
  await assert.rejects(() => svc.createServiceSet({ ...base, license: { ...license, firstEdition: null } }, "a"), /算定の基礎/);
  await assert.rejects(() => svc.createServiceSet({ ...base, license: { ...license, confirmWithinDays: 61 } }, "a"), /確定の期限/);
  await assert.rejects(() => svc.createServiceSet({ ...base, license: { ...license, sublicense: "no",
    rates: [...license.rates, { usageType: "pub_sub_print" as const, ratePct: 50 }] } }, "a"), /再許諾を「不可」/);
  await assert.rejects(() => svc.createServiceSet({ ...base,
    rows: [{ kind: "service", name: "原稿", pricingModel: "unit_rate", unitAmount: 0, quantity: 1, deliveryDue: "2026-11-30" }],
    license }, "a"), /合いません/);
  await assert.rejects(() => svc.createServiceSet({ ...base, license: { ...license, rates: [] } }, "a"), /料率/);
  await assert.rejects(() => svc.createServiceSet({ ...base, license,
    payment: { mode: "periodic", periodicFrom: "2026-11-01", periodicTo: "2027-01-31" } }, "a"), /定期払い/);
  await assert.rejects(() => svc.createServiceSet({ ...base, deliverableOwnership: "orderer", license }, "a"), /帰属先が受注者/);
});

test("既存の委託料（初版の利用許諾料を報酬として払う形）から利用許諾条件を立てる。同じ利用形態があれば作らない", async () => {
  const service = {
    id: 40, kind: "service", direction: "in", status: "active", name: "原稿制作", work_id: 5, work_part_id: null, counterparty_id: 3,
    agreement_id: 8, currency: "JPY", deliverable_ownership: "contractor", reward_label: "初版利用許諾料",
    first_edition_price: 3000, first_edition_copies: 3000, first_edition_rate_ppm: 71000, royalty_exempt_first_copies: 100,
    confirm_within_days: 45, price_basis: null, term_start: "2026-10-30", delivery_due: "2026-10-01", work_title: "カルト・オブ・クトゥルフ",
    matter_id: 77, pay_on: "2026-11-30"
  };
  const mk = (existingDigital: boolean) => {
    const db: FakeDatabase = new FakeDatabase((t, params) => {
      if (t.includes("FROM conditions c LEFT JOIN works w")) return [service];
      if (t.includes("license_fee_basis = 'in_lieu' AND first_edition_price IS NOT NULL")) return [];
      if (t.includes("usage_type = $3 AND work_part_id IS NOT DISTINCT FROM $4")) {
        return existingDigital && params?.[2] === "pub_digital" ? [{ id: 99, condition_no: "CL-99" }] : [];
      }
      if (t.includes("FROM parties WHERE id = $1")) return [{ id: 3, name: "スタジオ・アーカム" }];
      if (t.includes("FROM works WHERE id")) return [{ id: 5, title: "カルト・オブ・クトゥルフ" }];
      if (t.includes("FROM matters WHERE id")) return [{ id: 77 }];
      if (t.includes("current_value")) return [{ current_value: 1 }];
      if (t.includes("INSERT INTO conditions")) return [{ id: 10 + db.all("INSERT INTO conditions").length, condition_no: "CL-x" }];
      return [];
    });
    return db;
  };
  const db = mk(false);
  const r = await new ConditionWriteService(db).createInLieuLicenses(40, {
    rates: [{ usageType: "pub_print", ratePct: 7.1 }, { usageType: "pub_digital", ratePct: 42.5 }],
    exclusivity: "exclusive", exemptLaterPct: 1, termStart: "2026-10-30", termEnd: "2029-10-29", autoRenew: true, renewMonths: 36
  }, "a");
  const inserts = db.all("INSERT INTO conditions").map((q) => q.params);
  assert.equal(inserts.length, 2, "紙・電子の 2 本");
  assert.equal(inserts[0][3], "license"); assert.equal(inserts[0][4], "カルト・オブ・クトゥルフ｜紙出版");
  assert.equal(inserts[0][34], "in_lieu", "許諾料の扱い");
  assert.ok(inserts[0].includes(3000) && inserts[0].includes(71000), "初版の算定の基礎は紙の 1 本が持つ");
  assert.ok(!inserts[1].includes(71000), "電子には算定の基礎を入れない");
  assert.deepEqual(r.licenseConditions.map((c) => [c.usageType, c.existed]), [["pub_print", false], ["pub_digital", false]]);
  // 対価を兼ねる対応（発注書の「■ 利用許諾条件」の対象）。
  assert.equal(db.all("INSERT INTO condition_fee_covers").length, 2);
  assert.deepEqual(db.all("INSERT INTO condition_fee_covers")[0].params, [11, 40]);

  // 電子が既にあれば紙だけ作る（二重に立てない）。
  const db2 = mk(true);
  const r2 = await new ConditionWriteService(db2).createInLieuLicenses(40, {
    rates: [{ usageType: "pub_print", ratePct: 7.1 }, { usageType: "pub_digital", ratePct: 42.5 }]
  }, "a");
  assert.equal(db2.all("INSERT INTO conditions").length, 1);
  assert.deepEqual(r2.licenseConditions.map((c) => [c.usageType, c.existed, c.id]), [["pub_print", false, 11], ["pub_digital", true, 99]]);

  // 支払の形が in_lieu でない委託料からは作れない。
  const db3 = new FakeDatabase((t) => t.includes("FROM conditions c LEFT JOIN works w") ? [{ ...service, reward_label: null }] : []);
  await assert.rejects(() => new ConditionWriteService(db3).createInLieuLicenses(40, { rates: [{ usageType: "pub_print", ratePct: 7 }] }, "a"),
    /初版の利用許諾料を報酬として払う/);
});

test("出版（紙・電子）の作者の条件は独占・非独占が要る（ほかの条件は問わない）", async () => {
  const { pubExclusivityProblem } = await import("./write-service.js");
  const pub = { direction: "in", kind: "license", usageType: "pub_print" };
  assert.match(pubExclusivityProblem({ ...pub, exclusivity: null }) ?? "", /独占・非独占/);
  assert.match(pubExclusivityProblem({ ...pub, usageType: "pub_digital", exclusivity: "" }) ?? "", /独占・非独占/);
  assert.equal(pubExclusivityProblem({ ...pub, exclusivity: "exclusive" }), null);
  assert.equal(pubExclusivityProblem({ ...pub, exclusivity: "non_exclusive" }), null);
  // 再許諾（翻訳版・グッズ等）・OUT・業務委託は対象外。
  assert.equal(pubExclusivityProblem({ ...pub, usageType: "pub_sub_print", exclusivity: null }), null);
  assert.equal(pubExclusivityProblem({ ...pub, direction: "out", exclusivity: null }), null);
  assert.equal(pubExclusivityProblem({ ...pub, kind: "service", exclusivity: null }), null);
});

test("発注台帳から：既存の受注者帰属の委託料に利用許諾条件を 1 本立てる（4 択・重複は作らない）", async () => {
  const service = { id: 7, kind: "service", direction: "in", status: "active", name: "リプレイ原稿", work_id: 5, work_part_id: null,
                    counterparty_id: 3, agreement_id: 40, currency: "JPY", deliverable_ownership: "contractor", term_start: "2026-11-01",
                    work_title: "Role&Roll 242", part_name: null, matter_id: 9 };
  let existing: Array<Record<string, unknown>> = [];
  const db: FakeDatabase = new FakeDatabase((t) => {
    if (t.includes("FOR UPDATE OF c")) return [service];
    if (t.includes("SELECT id FROM matters WHERE id")) return [{ id: 9 }];
    if (t.includes("FROM parties WHERE id = $1")) return [{ id: 3, name: "山田" }];
    if (t.includes("FROM works WHERE id")) return [{ id: 5 }];
    if (t.includes("usage_type = $3 AND work_part_id IS NOT DISTINCT FROM $4")) return existing;
    if (t.includes("current_value")) return [{ current_value: 1 }];
    if (t.includes("INSERT INTO conditions")) return [{ id: 50, condition_no: "CL-50" }];
    if (t.includes("to_regclass('pub_lump_installments')")) return [{ t: true, c: true }];
    return [];
  });
  const svc = new ConditionWriteService(db);
  const r = await svc.createServiceLicense(7, { mode: "included", usageType: "pub_digital" }, "a");
  assert.deepEqual(r, { id: 50, conditionNo: "CL-50", existed: false });
  const p = db.all("INSERT INTO conditions")[0].params;
  assert.equal(p[3], "license"); assert.equal(p[4], "Role&Roll 242｜電子出版", "名前は作品名｜取引モデル");
  assert.equal(p[34], "included"); assert.equal(p[15], "none");
  assert.ok(p.some((v: unknown) => String(v).includes("業務委託（リプレイ原稿）の成果物の利用許諾。許諾料の扱い：業務委託料に含む（実質無償）")));
  assert.ok(db.all("INSERT INTO audit_events").some((q) => q.params.includes("condition.service_license")), "監査を残す");
  assert.equal(db.all("pub_lump_installments").length, 0, "含むなら一括の回は無い");

  // 一括＋ロイヤリティ（出版）は一括払いの回も立てる。
  await svc.createServiceLicense(7, { mode: "separate", usageType: "pub_print", ratePct: 10, flatAmount: 100000 }, "a");
  assert.deepEqual(db.all("INSERT INTO pub_lump_installments").map((q) => q.params), [[50, 100000, "a"]]);

  // 同じ 作品 × 受注者 × 利用形態 が生きていれば作らない。
  existing = [{ id: 44, condition_no: "CL-44" }];
  const before = db.all("INSERT INTO conditions").length;
  assert.deepEqual(await svc.createServiceLicense(7, { mode: "included", usageType: "pub_digital" }, "a"), { id: 44, conditionNo: "CL-44", existed: true });
  assert.equal(db.all("INSERT INTO conditions").length, before);

  // 選べない計算方法・受注者帰属でない・無効は断る。
  await assert.rejects(() => svc.createServiceLicense(7, { mode: "free" }, "a"), /4 択|から選んで/);
  await assert.rejects(() => svc.createServiceLicense(7, { mode: "separate" }, "a"), /一括の額か料率/);
  Object.assign(service, { deliverable_ownership: "orderer" });
  await assert.rejects(() => svc.createServiceLicense(7, { mode: "included" }, "a"), /受注者」ではありません/);
  Object.assign(service, { deliverable_ownership: "contractor", status: "void" });
  await assert.rejects(() => svc.createServiceLicense(7, { mode: "included" }, "a"), /無効にした条件/);
});
