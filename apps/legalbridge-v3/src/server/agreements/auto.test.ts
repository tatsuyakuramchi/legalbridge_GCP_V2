import test from "node:test";
import assert from "node:assert/strict";
import { FakeDatabase } from "../core/fake-db.js";
import { alignMasterNumber, closeRepaperedAgreements, ensureAgreementForTerms } from "./auto.js";

const base = {
  documentId: 10, documentNo: "ARC-ILT-D-2026-0001", templateLabel: "個別利用許諾条件書",
  conditionIds: [7], agreementId: null, issuedOn: "2026-06-01"
};

test("発注書・検収書では合意を立てない", async () => {
  const db = new FakeDatabase(() => []);
  const r = await ensureAgreementForTerms(db, { ...base, templateKey: "purchase_order" }, "who");
  assert.equal(r, null);
  assert.equal(db.queries.length, 0);
});

test("基本契約の無い条件書 → 単体契約を立て、文書と条件に付ける。番号は条件書の番号", async () => {
  const db = new FakeDatabase((t) => {
    if (t.includes("FROM conditions c")) return [{ id: 7, counterparty_id: 5, direction: "out",
                                                   agreement_id: null, work_title: "星降る夜のはなし" }];
    if (t.includes("SELECT id FROM agreements WHERE agreement_no = $1")) return [];
    if (t.includes("FROM document_sequences")) return [];
    if (t.includes("UPDATE document_sequences")) return [{ current_value: 3 }];
    if (t.includes("INSERT INTO agreements")) return [{ id: 91 }];
    if (t.includes("UPDATE conditions")) return [{ id: 7 }];
    return [];
  });
  const r = await ensureAgreementForTerms(db, { ...base, templateKey: "individual_license_terms_v3" }, "who");
  assert.equal(r?.kind, "standalone");
  assert.equal(r?.agreementNo, "ARC-ILT-D-2026-0001", "条件書と同じ番号");
  assert.equal(r?.conditionsLinked, 1);
  const ins = db.find("INSERT INTO agreements")!;
  assert.equal(ins.params[1], "個別利用許諾条件書（星降る夜のはなし）");
  assert.ok(db.find("UPDATE documents SET agreement_id"));
});

test("基本契約の下の条件書 → 個別契約。番号は条件書の番号（訂正版の -R2 は除く）。条件は個別契約のものになる", async () => {
  const db = new FakeDatabase((t) => {
    if (t.includes("FROM conditions c")) return [{ id: 7, counterparty_id: 5, direction: "out",
                                                   agreement_id: 3, agreement_kind: "master", work_title: null }];
    if (t.includes("SELECT id FROM agreements WHERE agreement_no = $1")) return [];
    if (t.includes("SELECT id, agreement_no, domain FROM agreements")) return [{ id: 3, agreement_no: "ARC-LIC-2026-0002", domain: "license" }];
    if (t.includes("count(*)::int AS n FROM agreements")) return [{ n: 0 }];
    if (t.includes("INSERT INTO agreements")) return [{ id: 92 }];
    return [];
  });
  const r = await ensureAgreementForTerms(db, { ...base, documentNo: "ARC-PUBT-2026-1019-R2", templateKey: "pub_license_terms_v3" }, "who");
  assert.equal(r?.kind, "supplement");
  assert.equal(r?.agreementNo, "ARC-PUBT-2026-1019");
  assert.equal(r?.parentId, 3);
  assert.deepEqual(db.find("UPDATE conditions SET agreement_id")!.params, [[7], 92, 3],
    "契約なし・親の基本契約を直接指す（個別契約待ち）条件を、この個別契約のものにする");
});

test("条件書の番号が既に契約に使われていれば、親番号-S01 で採番する", async () => {
  const db = new FakeDatabase((t) => {
    if (t.includes("FROM conditions c")) return [{ id: 7, counterparty_id: 5, direction: "out",
                                                   agreement_id: 3, agreement_kind: "master", work_title: null }];
    if (t.includes("SELECT id FROM agreements WHERE agreement_no = $1")) return [{ id: 77 }];
    if (t.includes("SELECT id, agreement_no, domain FROM agreements")) return [{ id: 3, agreement_no: "ARC-LIC-2026-0002", domain: "license" }];
    if (t.includes("count(*)::int AS n FROM agreements")) return [{ n: 0 }];
    if (t.includes("INSERT INTO agreements")) return [{ id: 92 }];
    return [];
  });
  const r = await ensureAgreementForTerms(db, { ...base, templateKey: "pub_license_terms_v3" }, "who");
  assert.equal(r?.agreementNo, "ARC-LIC-2026-0002-S01");
});

test("文書に合意が付いていれば触らない（人が選んだものを上書きしない）", async () => {
  const db = new FakeDatabase(() => []);
  const r = await ensureAgreementForTerms(db, { ...base, templateKey: "pub_license_terms_v3", agreementId: 4 }, "who");
  assert.equal(r, null);
});

test("受取人（共著の取り分）宛ての条件書：合意の相手は受取人、親は文書で選んだ受取人の基本契約。条件の合意は触らない", async () => {
  const db = new FakeDatabase((t) => {
    if (t.includes("FROM conditions c")) return [{ id: 7, counterparty_id: 5, direction: "in",
                                                   agreement_id: 3, agreement_kind: "master", work_title: "光砕のリヴァルチャー" }];
    if (t.includes("SELECT id, counterparty_id, kind FROM agreements")) return [{ id: 40, counterparty_id: 21, kind: "master" }];
    if (t.includes("SELECT id, agreement_no, domain FROM agreements")) return [{ id: 40, agreement_no: "ARC-PUBM-2026-0021", domain: "license" }];
    if (t.includes("count(*)::int AS n FROM agreements")) return [{ n: 1 }];
    if (t.includes("INSERT INTO agreements")) return [{ id: 93 }];
    return [];
  });
  const r = await ensureAgreementForTerms(db, {
    ...base, templateKey: "pub_license_terms_v3", agreementId: null, payeePartyId: 21, parentAgreementId: 40
  }, "who");
  assert.equal(r?.kind, "supplement");
  assert.equal(r?.agreementNo, "ARC-ILT-D-2026-0001", "受取人宛ても条件書の番号");
  assert.equal(r?.parentId, 40);
  const ins = db.find("INSERT INTO agreements")!;
  assert.equal(ins.params[2], 21, "合意の相手は受取人");
  assert.equal(ins.params[1], "個別利用許諾条件書（光砕のリヴァルチャー）（共著の取り分）");
  assert.ok(db.find("UPDATE documents SET agreement_id = $2 WHERE id = $1"), "文書の基本契約を補助文書に差し替える");
  assert.equal(db.find("UPDATE conditions SET agreement_id"), undefined, "条件は代表の契約のまま");
});

test("受取人宛ての訂正版：前の版で立てた受取人の補助文書を引き継いでいれば、それを使い続ける（新しく立てない）", async () => {
  const db = new FakeDatabase((t) => {
    if (t.includes("FROM conditions c")) return [{ id: 7, counterparty_id: 5, direction: "in", agreement_id: 3, agreement_kind: "master", work_title: null }];
    if (t.includes("SELECT id, counterparty_id, kind FROM agreements")) return [{ id: 93, counterparty_id: 21, kind: "supplement" }];
    return [];
  });
  const input = { ...base, templateKey: "pub_license_terms_v3", payeePartyId: 21, parentAgreementId: 93 };
  assert.equal(await ensureAgreementForTerms(db, { ...input, revision: true }, "who"), null);
  assert.equal(db.find("INSERT INTO agreements"), undefined);
  assert.equal(db.find("UPDATE documents SET agreement_id"), undefined, "文書の合意（前の版の補助文書）のまま");
  // 訂正版でなければ、親に選べるのは基本契約だけ。
  await assert.rejects(() => ensureAgreementForTerms(db, input, "who"), /親に選べるのは基本契約だけ/);
});

test("受取人宛て：選んだ基本契約が受取人のものでなければ止める。基本契約を選ばなければ受取人との単体契約", async () => {
  const wrong = new FakeDatabase((t) => {
    if (t.includes("FROM conditions c")) return [{ id: 7, counterparty_id: 5, direction: "in", agreement_id: 3, agreement_kind: "master", work_title: null }];
    if (t.includes("SELECT id, counterparty_id, kind FROM agreements")) return [{ id: 3, counterparty_id: 5, kind: "master" }];
    return [];
  });
  await assert.rejects(
    () => ensureAgreementForTerms(wrong, { ...base, templateKey: "pub_license_terms_v3", payeePartyId: 21, parentAgreementId: 3 }, "who"),
    /受取人の契約ではありません/);

  const none = new FakeDatabase((t) => {
    if (t.includes("FROM conditions c")) return [{ id: 7, counterparty_id: 5, direction: "in", agreement_id: 3, agreement_kind: "master", work_title: null }];
    if (t.includes("FROM document_sequences")) return [];
    if (t.includes("UPDATE document_sequences")) return [{ current_value: 8 }];
    if (t.includes("INSERT INTO agreements")) return [{ id: 94 }];
    return [];
  });
  const r = await ensureAgreementForTerms(none, { ...base, templateKey: "pub_license_terms_v3", payeePartyId: 21, parentAgreementId: null }, "who");
  assert.equal(r?.kind, "standalone");
  assert.equal(none.find("INSERT INTO agreements")!.params[2], 21);
  assert.equal(r?.conditionsLinked, 0, "条件は代表の契約のまま");
});

test("受取人宛て：その人単独の作品と共著の作品（代表は別の人）を 1 枚に載せても、受取人との合意を立てる。条件は触らない", async () => {
  const db = new FakeDatabase((t) => {
    if (t.includes("FROM conditions c")) return [
      { id: 7, counterparty_id: 21, direction: "in", agreement_id: 40, agreement_kind: "master", work_title: "単独の本" },
      { id: 8, counterparty_id: 5, direction: "in", agreement_id: 3, agreement_kind: "master", work_title: "共著の本" }
    ];
    if (t.includes("SELECT id, counterparty_id, kind FROM agreements")) return [{ id: 40, counterparty_id: 21, kind: "master" }];
    if (t.includes("SELECT id, agreement_no, domain FROM agreements")) return [{ id: 40, agreement_no: "ARC-PUBM-2026-0021", domain: "license" }];
    if (t.includes("count(*)::int AS n FROM agreements")) return [{ n: 0 }];
    if (t.includes("INSERT INTO agreements")) return [{ id: 95 }];
    return [];
  });
  const r = await ensureAgreementForTerms(db, {
    ...base, conditionIds: [7, 8], templateKey: "pub_license_terms_v3", payeePartyId: 21, parentAgreementId: 40
  }, "who");
  assert.equal(r?.kind, "supplement");
  assert.equal(r?.parentId, 40);
  assert.equal(db.find("INSERT INTO agreements")!.params[2], 21, "合意の相手は受取人");
  assert.deepEqual(db.find("UPDATE conditions SET agreement_id")!.params, [[7], 95, 40],
    "受取人その人が相手先の条件（単独の作品）だけ寄せる。共著の条件（8）は代表の契約のまま");

  // 受取人の無い紙で相手先が混ざれば、これまでどおり合意を立てない。
  const mixed = new FakeDatabase((t) => t.includes("FROM conditions c")
    ? [{ id: 7, counterparty_id: 21, direction: "in", agreement_id: null }, { id: 8, counterparty_id: 5, direction: "in", agreement_id: null }] : []);
  assert.equal(await ensureAgreementForTerms(mixed, { ...base, conditionIds: [7, 8], templateKey: "pub_license_terms_v3" }, "who"), null);
  assert.equal(mixed.find("INSERT INTO agreements"), undefined);
});

test("文書に基本契約が付いていれば、それを親に個別契約を立て、文書を個別契約に差し替える（基本契約に直付けしない）", async () => {
  const db = new FakeDatabase((t) => {
    if (t.includes("COALESCE(kind, 'master') AS kind, parent_id FROM agreements")) return [{ id: 3, agreement_no: "ARC-PUBM-2026-0001", kind: "master", parent_id: null }];
    if (t.includes("FROM conditions c")) return [{ id: 7, counterparty_id: 5, direction: "out", agreement_id: null, work_title: null }];
    if (t.includes("SELECT id, agreement_no, domain FROM agreements")) return [{ id: 3, agreement_no: "ARC-PUBM-2026-0001", domain: "license" }];
    if (t.includes("INSERT INTO agreements")) return [{ id: 95 }];
    return [];
  });
  const r = await ensureAgreementForTerms(db, { ...base, documentNo: "ARC-PUBT-2026-1030", templateKey: "pub_license_terms_v3", agreementId: 3 }, "who");
  assert.equal(r?.kind, "supplement"); assert.equal(r?.parentId, 3); assert.equal(r?.agreementNo, "ARC-PUBT-2026-1030");
  const up = db.find("UPDATE documents SET agreement_id")!;
  assert.match(up.text, /agreement_id = \$3/); assert.deepEqual(up.params, [10, 95, 3], "基本契約を指す文書を個別契約に差し替える");
  assert.deepEqual(db.find("UPDATE conditions SET agreement_id")!.params, [[7], 95, 3]);
});

test("訂正版：前の版の個別契約を引き継ぐ（新しく立てない）。文書・条件をそこに寄せる", async () => {
  const db = new FakeDatabase((t) => {
    if (t.includes("FROM conditions c")) return [{ id: 7, counterparty_id: 5, direction: "out", agreement_id: 3, agreement_kind: "master", work_title: null }];
    if (t.includes("WITH RECURSIVE chain")) return [{ id: 60, agreement_no: "ARC-PUBT-2026-1032", kind: "supplement", parent_id: 3 }];
    if (t.includes("UPDATE conditions")) return [{ id: 7 }];
    return [];
  });
  const r = await ensureAgreementForTerms(db, { ...base, documentNo: "ARC-PUBT-2026-1032-R2", templateKey: "pub_license_terms_v3", revision: true }, "who");
  assert.deepEqual(r, { agreementId: 60, agreementNo: "ARC-PUBT-2026-1032", kind: "supplement", parentId: 3, conditionsLinked: 1 });
  assert.equal(db.find("INSERT INTO agreements"), undefined);
  assert.deepEqual(db.find("UPDATE documents SET agreement_id")!.params, [10, 60, 3, null]);
  assert.deepEqual(db.find("UPDATE conditions SET agreement_id")!.params, [[7], 60, 3]);
});

test("文書に個別契約が付いていれば、それを使う。契約なしの条件だけそこに寄せる", async () => {
  const db = new FakeDatabase((t) => {
    if (t.includes("COALESCE(kind, 'master') AS kind, parent_id FROM agreements")) return [{ id: 60, agreement_no: "ARC-PUBT-2026-1032", kind: "supplement", parent_id: 3 }];
    if (t.includes("UPDATE conditions")) return [];
    return [];
  });
  const r = await ensureAgreementForTerms(db, { ...base, templateKey: "pub_license_terms_v3", agreementId: 60 }, "who");
  assert.equal(r?.agreementId, 60); assert.equal(r?.conditionsLinked, 0);
  assert.equal(db.find("INSERT INTO agreements"), undefined);
  assert.equal(db.find("FROM conditions c"), undefined, "新しく立てるための読み込みはしない");
});

test("作品ごとに番号を持つ条件書：作品ごとに個別契約を確かめ、無ければ PUBT の番号で立てる。紙は基本契約に付ける", async () => {
  const { ensureWorkAgreements } = await import("./auto.js");
  const db = new FakeDatabase((t) => {
    if (t.includes("FROM conditions c")) return [
      { id: 1, counterparty_id: 5, direction: "in", agreement_id: 60, work_id: 10, work_title: "作品A",
        agreement_kind: "supplement", agreement_parent: 3, agreement_no: "ARC-PUBT-2026-0012", agreement_order: null },
      { id: 2, counterparty_id: 5, direction: "in", agreement_id: 3, work_id: 11, work_title: "作品B",
        agreement_kind: "master", agreement_parent: null, agreement_no: "ATT-2026-00069", agreement_order: null }];
    if (t.includes("COALESCE(kind, 'master') AS kind FROM agreements WHERE id = $1")) return [{ id: 3, agreement_no: "ATT-2026-00069", domain: "license", direction: "in", kind: "master" }];
    if (t.includes("INSERT INTO agreements")) return [{ id: 70 }];
    if (t.includes("UPDATE conditions")) return [{ id: 2 }];
    return [];
  });
  const r = await ensureWorkAgreements(db, { documentId: 9, conditionIds: [1, 2], agreementId: 3, issuedOn: "2026-11-12",
    nextNumber: async () => "ARC-PUBT-2026-0032" }, "who");
  assert.equal(r.masterId, 3);
  assert.deepEqual(r.works.map((w) => [w.workTitle, w.agreementNo, w.created]), [["作品A", "ARC-PUBT-2026-0012", false], ["作品B", "ARC-PUBT-2026-0032", true]]);
  assert.equal(db.find("INSERT INTO agreements")!.params[0], "ARC-PUBT-2026-0032");
  assert.deepEqual(db.find("UPDATE documents SET agreement_id")!.params, [9, 3], "紙は基本契約に付ける");
});

test("作品ごとに番号を持つ条件書：1 本の個別契約に作品が 2 点載っていれば止める（作品ごとに分けてから）", async () => {
  const { ensureWorkAgreements } = await import("./auto.js");
  const db = new FakeDatabase((t) => {
    if (t.includes("FROM conditions c")) return [
      { id: 1, counterparty_id: 5, direction: "in", agreement_id: 60, work_id: 10, work_title: "神我狩",
        agreement_kind: "supplement", agreement_parent: 3, agreement_no: "ARC-PUBT-2026-0012", agreement_order: null },
      { id: 2, counterparty_id: 5, direction: "in", agreement_id: 60, work_id: 11, work_title: "黒剣のスレイヤー",
        agreement_kind: "supplement", agreement_parent: 3, agreement_no: "ARC-PUBT-2026-0012", agreement_order: null }];
    if (t.includes("COALESCE(kind, 'master') AS kind FROM agreements WHERE id = $1")) return [{ id: 3, agreement_no: "ATT-2026-00069", domain: "license", direction: "in", kind: "master" }];
    return [];
  });
  await assert.rejects(ensureWorkAgreements(db, { documentId: 9, conditionIds: [1, 2], agreementId: 3, issuedOn: null,
    nextNumber: async () => "X" }, "who"), /ARC-PUBT-2026-0012 に、作品が 2 点以上/);
});

test("基本契約書の決定：基本契約の番号を紙の番号（本体）にそろえ、下の個別契約の頭も付け替える", async () => {
  const db = new FakeDatabase((t) => {
    if (t.includes("COALESCE(kind, 'master') AS kind FROM agreements")) return [{ id: 3, agreement_no: "ARC-HYB-2026-9000", kind: "master" }];
    if (t.includes("WHERE agreement_no = $1 AND id <> $2")) return [];
    if (t.includes("WHERE parent_id = $1 AND left(")) return [{ id: 31 }];
    return [];
  });
  const r = await alignMasterNumber(db, { documentNo: "ARC-LIC-2026-9003-R4", templateKey: "license_master_v5", agreementId: 3 }, "who");
  assert.deepEqual(r, { agreementId: 3, from: "ARC-HYB-2026-9000", to: "ARC-LIC-2026-9003", children: 1 });
  assert.deepEqual(db.find("UPDATE agreements SET agreement_no = $2")!.params, [3, "ARC-LIC-2026-9003"]);
});

test("基本契約書の決定：外部の番号・同じ番号・使用中の番号・基本契約書でないときはそろえない", async () => {
  const run = async (row: Record<string, unknown>, opts: { used?: boolean; key?: string } = {}) => {
    const db = new FakeDatabase((t) => {
      if (t.includes("COALESCE(kind, 'master') AS kind FROM agreements")) return [row];
      if (t.includes("WHERE agreement_no = $1 AND id <> $2")) return opts.used ? [{ id: 9 }] : [];
      return [];
    });
    const r = await alignMasterNumber(db, { documentNo: "ARC-LIC-2026-9003", templateKey: opts.key ?? "license_master_v5", agreementId: 3 }, "who");
    return { r, updated: Boolean(db.find("UPDATE agreements SET agreement_no")) };
  };
  assert.deepEqual(await run({ id: 3, agreement_no: "ATT-2026-00069", kind: "master" }), { r: null, updated: false });
  assert.deepEqual(await run({ id: 3, agreement_no: "ARC-LIC-2026-9003", kind: "master" }), { r: null, updated: false });
  assert.deepEqual(await run({ id: 3, agreement_no: "ARC-HYB-2026-9000", kind: "master" }, { used: true }), { r: null, updated: false });
  assert.deepEqual(await run({ id: 3, agreement_no: "ARC-HYB-2026-9000", kind: "supplement" }), { r: null, updated: false });
  assert.deepEqual(await run({ id: 3, agreement_no: "ARC-HYB-2026-9000", kind: "master" }, { key: "pub_license_terms_v5" }), { r: null, updated: false });
});


test("まき直しで差し替えた旧い条件書の合意を終了にする：終了日は新しい合意の適用日。1 本目を巻き直しの元に控える", async () => {
  const db = new FakeDatabase((t) => {
    if (t.includes("SELECT a.id, a.agreement_no")) return [{ id: 40, agreement_no: "ARC-PUBT-2026-9014" }, { id: 41, agreement_no: "ARC-PUBT-2026-9020" }];
    if (t.includes("AS on FROM agreements")) return [{ on: "2026-12-15" }];
    return [];
  });
  const r = await closeRepaperedAgreements(db,
    { documentId: 500, documentNo: "ARC-PUBL-2026-0003", oldDocumentIds: [700, 701], newAgreementId: 90 }, "who");
  assert.deepEqual(r, [{ id: 40, agreementNo: "ARC-PUBT-2026-9014" }, { id: 41, agreementNo: "ARC-PUBT-2026-9020" }]);
  const pick = db.find("SELECT a.id, a.agreement_no")!;
  assert.deepEqual(pick.params, [[700, 701], 90, 500]);
  // 個別契約・単体契約だけ。同じ相手・ほかに使われていないものだけ。
  for (const cond of ["IN ('supplement', 'standalone')", "a.order_document_id IS NULL", "a.id <> $2", "a.counterparty_id =",
                      "FROM conditions c WHERE c.agreement_id = a.id", "k.parent_id = a.id", "d.status IN ('issued', 'draft') AND d.id <> $3"]) {
    assert.ok(pick.text.includes(cond), cond);
  }
  const ends = db.queries.filter((q) => q.text.includes("SET status = 'terminated'"));
  assert.deepEqual(ends.map((q) => q.params), [[40, "2026-12-15"], [41, "2026-12-15"]]);
  const evs = db.queries.filter((q) => q.text.includes("INSERT INTO term_events"));
  assert.deepEqual(evs.map((q) => [q.params[0], q.params[2]]), [[40, 90], [41, 90]], "根拠は新しい合意");
  assert.deepEqual(db.find("SET replaces_id")!.params, [90, 40]);
});

test("まき直しの合意の終了：新しい合意が無い・旧い条件書が無い・当たる合意が無いときは何もしない", async () => {
  const none = new FakeDatabase(() => []);
  assert.deepEqual(await closeRepaperedAgreements(none, { documentId: 1, documentNo: "X", oldDocumentIds: [], newAgreementId: 9 }, "who"), []);
  assert.deepEqual(await closeRepaperedAgreements(none, { documentId: 1, documentNo: "X", oldDocumentIds: [7], newAgreementId: null }, "who"), []);
  assert.equal(none.queries.length, 0);
  assert.deepEqual(await closeRepaperedAgreements(none, { documentId: 1, documentNo: "X", oldDocumentIds: [7], newAgreementId: 9 }, "who"), []);
  assert.equal(none.queries.filter((q) => q.text.includes("SET status = 'terminated'") || q.text.includes("term_events")).length, 0);
});
