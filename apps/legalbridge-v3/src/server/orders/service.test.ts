import test from "node:test";
import assert from "node:assert/strict";
import { FakeDatabase } from "../core/fake-db.js";
import { gateReason, OrdersService, revisionDocumentNo } from "./service.js";

// 文書の側は使わないテストだけ（発行の流れは手元の Postgres で確かめた）。
const noDocs = {} as never;
const svc = (rows: (t: string) => Array<Record<string, unknown>> | undefined = () => undefined) => {
  const db = new FakeDatabase((t) => rows(t));
  return { db, s: new OrdersService(db, noDocs) };
};
const head = (over: Record<string, unknown> = {}) => (t: string) =>
  t.includes("FROM orders WHERE id = $1 FOR UPDATE") ? [{ id: 1, order_no: "ARC-PO-2027-0001", style: "evolving", state: "drafting", ...over }]
  : t.includes("FROM order_lines WHERE order_id = $1 AND condition_id") ? [{ "?column?": 1 }]
  : undefined;

test("版の書類番号：第 1 版は発注番号そのもの、第 2 版から -v2（訂正版の -R2 とは別）", () => {
  assert.equal(revisionDocumentNo("ARC-PO-2027-0001", 1), "ARC-PO-2027-0001");
  assert.equal(revisionDocumentNo("ARC-PO-2027-0001", 3), "ARC-PO-2027-0001-v3");
});

test("発行を止める理由：差分なし・止める欄・必須の未入力・変更の区分と理由と費用の扱い", () => {
  assert.match(gateReason("none", [], [])!, /変わったところがありません/);
  assert.equal(gateReason("supplement", [], []), null, "補充は入れるものが無い（受注者の承諾も要しない）");
  assert.match(gateReason("change", [], [], {})!, /変更の区分を選んで/);
  assert.match(gateReason("change", [], [], { category: "spec_change" })!, /変更の理由/);
  assert.match(gateReason("split", [], [], { category: "redo", reason: "方向の作り直し" })!, /費用の扱い/,
    "約款第3条第2項の変更等は費用の額を明示する");
  assert.equal(gateReason("change", [], [], { category: "redo", reason: "方向の作り直し", cost: "協議中（2/10 までに定める）" }), null);
  assert.equal(gateReason("change", [], [], { category: "other", reason: "納品方法の変更" }), null, "その他の合意は費用の扱いを問わない");
  assert.equal(gateReason("change", [], [], null), null, "いま発行すると では区分・理由を問わない（発行のときに聞く）");
  assert.match(gateReason("initial", [{ conditionId: 1, key: "rights", label: "権利の帰属", message: "No.1 の権利の帰属が空です" }], [])!,
    /No\.1 の権利の帰属が空です/);
  assert.match(gateReason("initial_provisional", [], ["受注者名"])!, /受注者名/);
  assert.equal(gateReason("initial_provisional", [], []), null);
});

test("未定にできるのは未定にできる欄だけ。理由と予定日が必須で、予定日は日付", async () => {
  const { s, db } = svc(head());
  await assert.rejects(s.setField(1, { conditionId: 5, key: "rights", state: "open", reason: "x", dueOn: "2027-01-01" }, "a"),
    /権利の帰属は未定にできません/);
  await assert.rejects(s.setField(1, { conditionId: 5, key: "spec", state: "open", reason: "検討中" }, "a"), /理由と予定日/);
  await assert.rejects(s.setField(1, { conditionId: 5, key: "spec", state: "open", reason: "検討中", dueOn: "1月末" }, "a"), /2027-01-31 の形/);
  await assert.rejects(s.setField(1, { conditionId: null, key: "PAYMENT_DAY", state: "blank" }, "a"), /空のままにできません/);
  await assert.rejects(s.setField(1, { conditionId: null, key: "NOPE", state: "set", value: "x" }, "a"), /事項 NOPE はありません/);
  assert.equal(db.all("INSERT INTO order_fields").length, 0, "どれも書かない");
});

test("仕様が決まっている発注には未定を置けない", async () => {
  const { s } = svc(head({ style: "fixed" }));
  await assert.rejects(s.setField(1, { conditionId: 5, key: "spec", state: "open", reason: "検討中", dueOn: "2027-01-15" }, "a"),
    /仕様が決まっている発注/);
});

test("未発行の台帳で未定にしても延長・確定の経過は残さない。発行後の予定日の変更は延長として残す", async () => {
  const draft = svc(head());
  const r1 = await draft.s.setField(1, { conditionId: 5, key: "spec", state: "open", reason: "検討中", dueOn: "2027-01-15" }, "a");
  assert.equal(r1.extended, false);
  assert.equal(draft.db.all("INSERT INTO order_events").length, 0);
  const prevOpen = (t: string) => t.includes("SELECT state, due_on, reason, extended_count")
    ? [{ state: "open", due_on: "2027-01-15", reason: "検討中", extended_count: 1 }] : head({ state: "active" })(t);
  const issued = svc(prevOpen);
  const r2 = await issued.s.setField(1, { conditionId: 5, key: "spec", state: "open", reason: "検討中", dueOn: "2027-02-15" }, "a");
  assert.equal(r2.extended, true);
  assert.match(r2.warning ?? "", /延ばしました（2 回目）。変更合意を書面にして受注者へ通知/, "延長は何回でもよいが、そのたびに変更合意を通知する");
  const ev = issued.db.find("INSERT INTO order_events")!;
  assert.equal(ev.params[2], "extend");
  const confirm = svc(prevOpen);
  const r3 = await confirm.s.setField(1, { conditionId: 5, key: "spec", state: "set", value: "A4 縦", basis: "1/20 のメール" }, "a");
  assert.equal(r3.confirmed, true);
  assert.equal(confirm.db.find("INSERT INTO order_events")!.params[2], "confirm");
});

test("明細に無い条件の欄は入れられない。完了・無効の台帳は変えられない", async () => {
  const { s } = svc((t) => t.includes("FOR UPDATE") ? head()(t) : undefined);
  await assert.rejects(s.setField(1, { conditionId: 99, key: "spec", state: "set", value: "x" }, "a"), /明細に条件 99 はありません/);
  const closed = svc(head({ state: "closed" }));
  await assert.rejects(closed.s.setField(1, { conditionId: null, key: "REMARKS", state: "set", value: "x" }, "a"), /完了/);
});

test("手で入れられる経過は提出・変更の求め・協議の申出・校了の通知・記録だけ", async () => {
  const { s } = svc(head());
  await assert.rejects(s.addEvent(1, { type: "deemed_receipt", occurredOn: "2027-01-10" }, "a"), /みなし受領は手で入れられません/);
  await assert.rejects(s.addEvent(1, { type: "submission", occurredOn: "1/10" }, "a"), /日付は/);
});

test("表でまとめて保存：1 つのトランザクションで当て、通らない欄があれば何件目かを示して何も書かない", async () => {
  const bad = svc(head());
  await assert.rejects(bad.s.setFields(1, [
    { conditionId: 5, key: "spec", state: "set", value: "A4" },
    { conditionId: 5, key: "rights", state: "open", reason: "x", dueOn: "2027-01-01" }
  ], null, "a"), /2 件目：権利の帰属は未定にできません/);
  assert.equal(bad.db.all("INSERT INTO order_fields").length, 0);
  const ok = svc(head());
  const r = await ok.s.setFields(1, [
    { conditionId: 5, key: "spec", state: "set", value: "A4" },
    { conditionId: 5, key: "qty", state: "open", reason: "検討中", dueOn: "2027-01-15" }
  ], null, "a");
  assert.equal(r.count, 2);
  assert.equal(ok.db.all("INSERT INTO order_fields").length, 2);
  assert.equal(ok.db.all("FROM orders WHERE id = $1 FOR UPDATE").length, 1, "台帳のロックは 1 回");
  // 値を入れた明細の欄は、条件明細にも書きにいく（orders/sync.ts。未定にした欄は書かない）。
  assert.equal(ok.db.all("FROM conditions c WHERE c.id = $1 FOR UPDATE OF c").length, 1);
  assert.ok(ok.db.find("BEGIN") && ok.db.find("COMMIT"));
  await assert.rejects(ok.s.setFields(1, [], null, "a"), /直した事項がありません/);
});

test("通知先の追加は行の並びで入れる", async () => {
  const { s } = svc(head());
  await assert.rejects(s.setField(1, { conditionId: null, key: "notice_contacts", state: "set", value: "◯◯" }, "a"), /行（役割・氏名・連絡先）の並び/);
  const ok = svc(head());
  await ok.s.setField(1, { conditionId: null, key: "notice_contacts", state: "set", value: [{ label: "CC", name: "法務", contact: "x@y" }] }, "a");
  assert.equal(ok.db.all("INSERT INTO order_fields").length, 1);
});

test("明細を足すと、台帳の案件に条件を繋ぐ（案件の工程表に出るように）。案件を付けたときも繋ぐ", async () => {
  const { db, s } = svc((t) => head()(t) ?? (t.includes("SELECT id, status, kind, condition_no FROM conditions") ? [{ id: 7, status: "active", kind: "service" }] : undefined));
  await s.addLines(1, [7], "legal@example.test");
  const link = db.find("INSERT INTO matter_links")!;
  assert.match(link.text, /o\.matter_id IS NOT NULL/, "案件の無い台帳では繋がない");
  assert.match(link.text, /ON CONFLICT \(matter_id, target_type, target_ref\) DO NOTHING/);
  const b = svc(head());
  await b.s.update(1, { matterId: 3 }, "legal@example.test");
  assert.ok(b.db.find("INSERT INTO matter_links"));
  const c = svc(head());
  await c.s.update(1, { title: "件名" }, "legal@example.test");
  assert.equal(c.db.find("INSERT INTO matter_links"), undefined, "案件を変えないときは何もしない");
});

test("補充の書面の送付：受注者の担当者へ、CC に発注者の担当者と法務。下書きを法務の通知に付ける（送るのは法務）", async () => {
  const mk = () => new FakeDatabase((t) => {
    if (t.includes("FROM settings WHERE key")) return [{ value: { legalEmails: ["legal@example.test", "VENDOR@studio.example"] } }];
    if (t.includes("INSERT INTO notifications")) return [{ id: 1 }];
    return undefined;
  });
  const order = { orderNo: "ARC-PO-2027-0001", title: "SS大富豪", counterparty: { id: 4, name: "テスト社" },
                  contactStaff: { id: 1, name: "浅井", email: "asai@example.test", department: null } };
  const paper = { defined: [{ item: "No.1 キービジュアル", label: "仕様", value: "A4 縦", basis: "" }],
                  extended: [{ item: "発注全体", label: "全体の校了予定", from: "2027-01-31", to: "2027-02-28", reason: "" }],
                  still_open: [], contacts_changed: false };
  const fields = [{ conditionId: null, key: "VENDOR_EMAIL", state: "set", value: "vendor@studio.example", reason: null, dueOn: null },
                  { conditionId: null, key: "VENDOR_CONTACT_NAME", state: "set", value: "山田", reason: null, dueOn: null }];
  const db = mk();
  await (new OrdersService(db, noDocs) as any).noteSupplementMail({ orderId: 1, order, fields, paper, documentId: 77,
    documentNo: "ARC-PO-2027-0001-v2", revisionNo: 2 });
  const ins = db.find("INSERT INTO notifications")!;
  const mail = JSON.parse(String(ins.params[7]));
  assert.deepEqual(mail.to, ["vendor@studio.example"]);
  assert.deepEqual(mail.cc, ["asai@example.test", "legal@example.test"], "受注者のアドレスは CC に重ねない");
  assert.equal(mail.documentId, 77);
  assert.match(mail.subject, /【補充】発注書 ARC-PO-2027-0001-v2/);
  assert.match(mail.body, /山田 様[\s\S]*No\.1 キービジュアル の仕様：A4 縦[\s\S]*全体の校了予定：2027-01-31 → 2027-02-28[\s\S]*ご署名は不要/);
  assert.equal(ins.params[6], "order-supplement-mail:77");

  const none = mk();
  await (new OrdersService(none, noDocs) as any).noteSupplementMail({ orderId: 1, order, fields: [], paper, documentId: 78,
    documentNo: "ARC-PO-2027-0001-v3", revisionNo: 3 });
  const n = none.find("INSERT INTO notifications")!;
  assert.equal(n.params[7], null, "受注者のメールが無ければ下書きを付けない");
  assert.match(String(n.params[4]), /受注者の担当者のメールが無い/);
});

test("既存の発注書から台帳を起こす：発注書だけ・台帳から出したものは断る・同じ発注書から二重に起こさない", async () => {
  const doc = (over: Record<string, unknown> = {}) => (t: string) =>
    t.includes("FROM documents d LEFT JOIN document_template_versions v") ? [{ id: 12, document_no: "ARC-PO-2026-0091", status: "issued",
      matter_id: 3, agreement_id: null, order_id: null, manual_inputs: {}, template_key: "purchase_order", ...over }] : undefined;
  await assert.rejects(svc(doc({ template_key: "inspection_certificate" })).s.createFromDocument(12, "a"), /発注書の文書から/);
  await assert.rejects(svc(doc({ order_id: 5 })).s.createFromDocument(12, "a"), /もう発注台帳から出したもの/);
  await assert.rejects(svc((t) => doc()(t) ?? (t.includes("WHERE supersedes_document_id = $1") ? [{ order_no: "ARC-PO-2027-0003" }] : undefined))
    .s.createFromDocument(12, "a"), /台帳 ARC-PO-2027-0003 を起こしています/);
  await assert.rejects(svc(doc()).s.createFromDocument(12, "a"), /生きている条件が載っていません/);
  // 取り込んで登録した発注書（ひな形なし・文書の種類が「発注書」）も起こせる。ひな形も種類も無い文書は断る。
  await assert.rejects(svc(doc({ template_key: null, manual_inputs: { documentKind: "発注書" } })).s.createFromDocument(12, "a"),
    /生きている条件が載っていません/, "発注書かどうかの確認は通る");
  await assert.rejects(svc(doc({ template_key: null, manual_inputs: { documentKind: "検収書" } })).s.createFromDocument(12, "a"), /発注書の文書から/);
});

test("案件の発注台帳：案件で作った台帳と、案件の条件が載っている台帳。まだ台帳に載っていない条件を分ける", async () => {
  const db = new FakeDatabase((t) => {
    if (t.includes("FROM orders o LEFT JOIN parties")) return [{ id: 5, order_no: "ARC-PO-2026-0100", title: "背景美術", state: "active", party: "みなと工房", lines: 2, open_count: 0 }];
    if (t.includes("FROM matter_links ml")) return [{ id: 11, used: true }, { id: 12, used: false }];
    return undefined;
  });
  const r = await new OrdersService(db, {} as never).forMatter(40);
  assert.deepEqual(r.orders, [{ id: 5, orderNo: "ARC-PO-2026-0100", title: "背景美術", state: "active", counterparty: "みなと工房", lines: 2, openCount: 0 }]);
  assert.deepEqual([r.conditionIds, r.freeConditionIds], [[11, 12], [12]]);
  const q = db.find("FROM orders o LEFT JOIN parties")!;
  assert.match(q.text, /o\.state <> 'void'/);
  assert.match(q.text, /o\.matter_id = \$1 OR EXISTS/);
  assert.deepEqual(q.params, [40]);
});

test("台帳から元の作業へ：案件（開いているタスクの数）・明細の条件を繋いだデイリータスク・明細の作品", async () => {
  const db = new FakeDatabase((t) => {
    if (t.includes("FROM matters m")) return [{ id: 40, matter_no: "M-2026-0040", title: "SS大富豪", status: "active", open_tasks: 2 }];
    if (t.includes("FROM tasks t") && t.includes("intake_request_links")) return [{ id: 9, title: "背景美術の追加発注", status: "doing", due_on: "2026-12-10" }];
    if (t.includes("JOIN works w")) return [{ id: 3, title: "SS大富豪", work_code: "W-0003" }];
    return undefined;
  });
  const r = await new OrdersService(db, {} as never).origins(6);
  assert.deepEqual(r, {
    matters: [{ id: 40, matterNo: "M-2026-0040", title: "SS大富豪", status: "active", openTasks: 2 }],
    tasks: [{ id: 9, title: "背景美術の追加発注", status: "doing", dueOn: "2026-12-10" }],
    works: [{ id: 3, title: "SS大富豪", code: "W-0003" }]
  });
  assert.match(db.find("JOIN intake_request_links rl")!.text, /lm\.scale = 'light'/, "通常の案件に移した作業は案件から");
  assert.match(db.find("FROM matters m")!.text, /ml\.target_ref = l\.condition_id::text/);
});

test("過去の発注を整理して取り込む：条件から台帳を作り、もとの発注書は番号だけ引用する（文書があれば id と日付も）", async () => {
  const mk = (doc: Record<string, unknown> | null) => new FakeDatabase((t) => {
    if (t.includes("FROM conditions c LEFT JOIN parties p ON p.id = c.counterparty_id") && t.includes("array_position")) {
      return [{ id: 7, name: "背景美術", status: "active", kind: "service", counterparty_id: 4, party_name: "みなと工房" }];
    }
    if (t.includes("FROM documents WHERE upper(document_no) = upper($1)")) return doc ? [doc] : [];
    if (t.includes("INSERT INTO document_sequences")) return [{ current_value: 100 }];
    if (t.includes("INSERT INTO orders")) return [{ id: 30, order_no: "ARC-PO-2026-0100" }];
    if (t.includes("FROM conditions WHERE id = ANY")) return [{ id: 7, status: "active", kind: "service" }];
    return undefined;
  });
  const paper = mk(null);
  await new OrdersService(paper, {} as never).createFromConditions([7], null, "legal@example.test",
    { title: "背景美術（整理）", supersedesDocumentNo: "ARC-PO-2024-0033", supersedesIssuedOn: "2024-06-01" });
  const u = paper.find("UPDATE orders SET supersedes_document_id = $2, supersedes_document_no = $3")!;
  assert.deepEqual(u.params.slice(1), [null, "ARC-PO-2024-0033", "2024-06-01"], "システムに無い発注書は番号と日付だけ");
  const known = mk({ id: 492, issued_at: new Date("2026-03-05T00:00:00Z") });
  await new OrdersService(known, {} as never).createFromConditions([7], null, "legal@example.test", { supersedesDocumentNo: "ARC-PO-2026-0091" });
  assert.deepEqual(known.find("UPDATE orders SET supersedes_document_id = $2, supersedes_document_no = $3")!.params.slice(1),
    [492, "ARC-PO-2026-0091", "2026-03-05"], "文書があれば id と日付も入れる");
  const none = mk(null);
  await new OrdersService(none, {} as never).createFromConditions([7], null, "legal@example.test");
  assert.equal(none.find("UPDATE orders SET supersedes_document_id = $2, supersedes_document_no = $3"), undefined, "番号が無ければ引用しない");
});

test("過去の発注を整理して取り込む：条件明細の一覧は相手先か案件が要る。業務委託の生きている最新の版だけ", async () => {
  const db = new FakeDatabase((t) => (t.includes("FROM conditions c") && t.includes("order_documents")
    ? [{ id: 7, condition_no: "CL-1", name: "背景美術", status: "active", closed_at: new Date(), contract_form: "請負", pricing_model: "unit_rate",
         rate_ppm: null, unit_amount: 30000, quantity: "12", unit_label: "点", flat_amount: null, currency: "JPY", party_id: 4, party_name: "みなと工房",
         events: 2, payments: 1, order_id: null, order_no: null, order_documents: ["ARC-PO-2024-0033"] }] : undefined));
  const s = new OrdersService(db, {} as never);
  await assert.rejects(s.reorgConditions({}), /相手先・案件・発注書・単体契約のどれかを選んで/);
  const r = await s.reorgConditions({ partyId: 4 });
  assert.deepEqual([r[0].closed, r[0].unitAmount, r[0].quantity, r[0].unitLabel, r[0].events, r[0].payments, r[0].order, r[0].orderDocuments],
    [true, 30000, 12, "点", 2, 1, null, ["ARC-PO-2024-0033"]]);
  const q = db.find("order_documents")!;
  assert.match(q.text, /c\.kind = 'service' AND c\.status IN \('active', 'draft', 'scheduled'\)/, "旧版・無効は出さない。閉じた条件は出す");
  assert.deepEqual(q.params, [4, null, null, null, null]);
  // 既存の発注書から・単体契約から：それだけでも探せる。発注書は、結び付いた条件の系列のいまの版を出す。
  await s.reorgConditions({ documentId: 492 });
  await s.reorgConditions({ agreementId: 31, matterId: 5 });
  const all = db.queries.filter((c) => c.text.includes("order_documents"));
  assert.deepEqual([all[1].params, all[2].params], [[null, null, 492, null, null], [null, 5, null, 31, null]]);
  assert.match(q.text, /dc\.document_id = \$3 AND COALESCE\(x\.series_id, x\.id\) = COALESCE\(c\.series_id, c\.id\)/);
  assert.match(q.text, /c\.agreement_id = \$4/);
});

test("過去の発注を整理して取り込む：既存の発注書を探す。取り込んだ発注書（ひな形なし）も出す。無効は出さない", async () => {
  const db = new FakeDatabase((t) => (t.includes("FROM documents d") && t.includes("documentKind")
    ? [{ id: 492, document_no: "ARC-PO-2026-0091", title: "背景美術", counterparty: "みなと工房", counterparty_id: 4, issued_on: "2026-03-05", conditions: 0 }] : undefined));
  const r = await new OrdersService(db, {} as never).reorgDocuments(" 0091 ");
  assert.deepEqual(r, [{ id: 492, documentNo: "ARC-PO-2026-0091", title: "背景美術", counterparty: "みなと工房", counterpartyId: 4,
    issuedOn: "2026-03-05", conditions: 0 }]);
  const q = db.find("documentKind")!;
  assert.deepEqual(q.params, ["%0091%"]);
  assert.match(q.text, /d\.status <> 'void'/);
  assert.match(q.text, /t\.template_key IS NULL AND d\.manual_inputs ->> 'documentKind' = '発注書'/);
});

test("台帳の明細は業務委託の条件だけ：利用許諾条件は足せない・条件や発注書や案件から作るときは除く", async () => {
  // 足す：利用許諾条件を名指しで足すと断る（発注書の「利用許諾条件」の表に出るもので、明細では ¥0 の品目になる）。
  const add = svc((t) => head()(t) ?? (t.includes("SELECT id, status, kind, condition_no FROM conditions")
    ? [{ id: 7, status: "active", kind: "service", condition_no: "CL-1" }, { id: 8, status: "active", kind: "license", condition_no: "CL-2" }] : undefined));
  await assert.rejects(add.s.addLines(1, [7, 8], "a"), /業務委託でない条件は明細にできません（CL-2）/);
  assert.equal(add.db.find("INSERT INTO order_lines"), undefined);
  // 条件から作る：利用許諾条件は除いて、業務委託の条件だけで 1 冊。
  const made = new FakeDatabase((t) => {
    if (t.includes("FROM conditions c LEFT JOIN parties p ON p.id = c.counterparty_id") && t.includes("array_position")) {
      return [{ id: 7, name: "背景美術", status: "active", kind: "service", counterparty_id: 4, party_name: "みなと工房" },
              { id: 8, name: "作品｜電子出版", status: "active", kind: "license", counterparty_id: 4, party_name: "みなと工房" }];
    }
    if (t.includes("INSERT INTO document_sequences")) return [{ current_value: 100 }];
    if (t.includes("INSERT INTO orders")) return [{ id: 30, order_no: "ARC-PO-2026-0100" }];
    if (t.includes("FROM conditions WHERE id = ANY")) return [{ id: 7, status: "active", kind: "service" }];
    return undefined;
  });
  const out = await new OrdersService(made, {} as never).createFromConditions([7, 8], 40, "a");
  assert.deepEqual(out.map((o) => o.conditionIds), [[7]]);
  assert.deepEqual(made.find("INSERT INTO order_lines")!.params[1], [7]);
  // 案件から：台帳を作るときに使う条件は業務委託だけ。
  const m = svc((t) => head()(t));
  await new OrdersService(m.db, {} as never).forMatter(40).catch(() => undefined);
  assert.match(m.db.find("FROM matter_links ml")!.text, /c\.kind = 'service'/);
});

test("発注台帳の紙の特約：自動の特約（初版の利用許諾料）と台帳の特約を分けて、自動の分だけを返す", async () => {
  const { autoSpecialTermsOf } = await import("./service.js");
  const { IN_LIEU_TERMS_HEADING } = await import("../conditions/royalty-in-lieu.js");
  const auto = `${IN_LIEU_TERMS_HEADING}\n1. 本件の制作報酬は…`;
  assert.equal(autoSpecialTermsOf(`${auto}\n\n台帳の特約`, "台帳の特約"), auto);
  assert.equal(autoSpecialTermsOf(auto, undefined), auto);
  assert.equal(autoSpecialTermsOf("台帳の特約", "台帳の特約"), "", "自動の特約が無ければ空");
  assert.equal(autoSpecialTermsOf(undefined, undefined), "");
});

test("名義の変更：理由が要る。締結済みの版があれば変えない。同じ名義なら何もしない", async () => {
  const order = { id: 1, state: "active", counterparty: { id: 2, name: "テスト社" }, lines: [{ conditionId: 64 }] };
  const make = (rows: (t: string) => Array<Record<string, unknown>> | undefined) => {
    const db = new FakeDatabase((t) => rows(t));
    const s = new OrdersService(db, noDocs);
    (s as unknown as { get: () => Promise<unknown> }).get = async () => order;
    return { s, db };
  };
  const party = (t: string) => t.includes("FROM parties WHERE id = $1") ? [{ id: 8, name: "渥見 風", kind: "individual" }] : undefined;
  await assert.rejects(make(party).s.rename(1, { partyId: 8, reason: " " }, "a"), /理由/);
  const executed = make((t) => party(t)
    ?? (t.includes("WHERE d.order_id = $1 AND d.status = 'issued'") ? [{ id: 50, document_no: "ARC-PO-2026-0024", agreement_status: "executed" }] : undefined));
  await assert.rejects(executed.s.rename(1, { partyId: 8, reason: "個人名義に" }, "a"), /締結済み/);
  assert.equal(executed.db.find("UPDATE conditions"), undefined, "何も書かない");
  const same = make((t) => (t.includes("FROM parties WHERE id = $1") ? [{ id: 2, name: "テスト社", kind: "corporate" }]
    : t.includes("counterparty_id IS DISTINCT FROM $2") && t.includes("count(*)") ? [{ n: 0 }] : undefined));
  await assert.rejects(same.s.rename(1, { partyId: 2, reason: "x" }, "a"), /もう テスト社 の名義/);
});

// ── 海外向け（英文の発注書で出す。289） ──

test("海外向け：発行済みの版があるうちは国内・海外向けを変えられない。外部ディレクターへの発注は海外向けにできない", async () => {
  const issued = svc((t) => head()(t) ?? (t.includes("FROM documents WHERE order_id = $1 AND status = 'issued'") ? [{ n: 1 }] : undefined));
  await assert.rejects(issued.s.update(1, { intl: true }, "a"), /発行済みの版があるうちは、国内・海外向けを変えられません/);
  assert.equal(issued.db.find("UPDATE orders SET intl"), undefined);
  const draft = svc((t) => head()(t) ?? (t.includes("FROM documents WHERE order_id = $1 AND status = 'issued'") ? [{ n: 0 }] : undefined));
  await draft.s.update(1, { intl: true }, "a");
  assert.deepEqual(draft.db.find("UPDATE orders SET intl")!.params, [1, true]);
  await assert.rejects(svc(head({ kind: "director" })).s.update(1, { intl: true }, "a"), /外部ディレクターへの発注は海外向け/);
  await assert.rejects(svc(head({ intl: true })).s.update(1, { kind: "director" }, "a"), /外部ディレクターへの発注は海外向け/);
  // 同じ値を送り直しても何もしない（件名だけ直すときなど）。
  const same = svc(head({ intl: true }));
  await same.s.update(1, { intl: true, title: "Game X artwork" }, "a");
  assert.equal(same.db.find("UPDATE orders SET intl"), undefined);
});

test("海外向け：条件から台帳を作るとき、相手先が非居住者なら海外向けにする。海外向けの発注書から起こした台帳も海外向け", async () => {
  const mk = (residency: string) => new FakeDatabase((t) => {
    if (t.includes("FROM conditions c LEFT JOIN parties p ON p.id = c.counterparty_id") && t.includes("array_position")) {
      return [{ id: 7, name: "Card illustrations", status: "active", kind: "service", counterparty_id: 4, party_name: "Noa Vassalli", residency }];
    }
    if (t.includes("INSERT INTO document_sequences")) return [{ current_value: 100 }];
    if (t.includes("INSERT INTO orders")) return [{ id: 30, order_no: "ARC-PO-2026-0100" }];
    if (t.includes("FROM conditions WHERE id = ANY")) return [{ id: 7, status: "active", kind: "service" }];
    return undefined;
  });
  const abroad = mk("non_resident");
  await new OrdersService(abroad, {} as never).createFromConditions([7], null, "legal@example.test");
  assert.deepEqual(abroad.find("UPDATE orders SET intl = true")!.params, [30]);
  const home = mk("resident");
  await new OrdersService(home, {} as never).createFromConditions([7], null, "legal@example.test");
  assert.equal(home.find("UPDATE orders SET intl = true"), undefined);
  const forced = mk("resident");
  await new OrdersService(forced, {} as never).createFromConditions([7], null, "legal@example.test", { intl: true });
  assert.ok(forced.find("UPDATE orders SET intl = true"), "指定すれば居住区分によらない");

  const fromDoc = new FakeDatabase((t) => {
    if (t.includes("FROM documents d LEFT JOIN document_template_versions v")) {
      return [{ id: 12, document_no: "ARC-IPO-2026-0007", status: "issued", matter_id: 3, agreement_id: null, order_id: null,
                manual_inputs: { PROJECT_TITLE: "Game X artwork" }, template_key: "intl_purchase_order" }];
    }
    if (t.includes("FROM document_conditions dc JOIN conditions c")) return [{ condition_id: 7, counterparty_id: 4, status: "active", kind: "service" }];
    if (t.includes("INSERT INTO document_sequences")) return [{ current_value: 101 }];
    if (t.includes("INSERT INTO orders")) return [{ id: 31, order_no: "ARC-PO-2026-0101" }];
    if (t.includes("FROM conditions WHERE id = ANY")) return [{ id: 7, status: "active", kind: "service" }];
    return undefined;
  });
  await new OrdersService(fromDoc, {} as never).createFromDocument(12, "legal@example.test");
  assert.deepEqual(fromDoc.find("UPDATE orders SET intl = true")!.params, [31]);
});

test("取引先の発注：通常の相手先絞り込みは変えず、明示指定時だけ名寄せ先への参照を含める", async () => {
  const { s, db } = svc();
  await s.list({ partyId: 42 });
  await s.list({ partyId: 42, includeMerged: true, state: "open", q: "注文" });
  const [ordinary, resolved] = db.all("FROM orders o");
  assert.ok(ordinary && resolved);
  assert.doesNotMatch(ordinary.text, /v_party_resolved/);
  assert.match(resolved.text, /o.counterparty_id = \$3 OR o.counterparty_id IN \(SELECT party_id FROM v_party_resolved WHERE resolved_id = \$3\)/);
  assert.deepEqual(ordinary.params, [null,null,42]);
  assert.deepEqual(resolved.params, ["open","注文",42]);
});
