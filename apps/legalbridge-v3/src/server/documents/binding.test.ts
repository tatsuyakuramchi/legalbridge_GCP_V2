import test from "node:test";
import assert from "node:assert/strict";
import { bindVariables, blankedNames, coerceBoolean, parseVariables, pick, assertComplete, withImpliedVariables } from "./binding.js";
import { DomainError } from "../core/errors.js";

const context = {
  agreement: { title: "繁体字版 配信許諾契約", counterparty: { name: "晨光數位出版", honorific: "御中" } },
  condition: { conditionNo: "CL-2026-00042", ratePct: 12.5, mgAmount: 1200000, work: { title: "星降る夜のミュゼ" } },
  conditions: [{ name: "繁体字版 電子書籍 配信許諾" }],
  totals: { exTax: 612000 }
};

test("供給元のパスから値を解決する（相手先のキー名が何であっても1本）", () => {
  const result = bindVariables(parseVariables([
    { name: "LICENSEE_NAME", from: "agreement.counterparty.name" },
    { name: "HONORIFIC", from: "agreement.counterparty.honorific" },
    { name: "CONTRACT_TITLE", from: "agreement.title" },
    { name: "RATE", from: "condition.ratePct" },
    { name: "WORK", from: "condition.work.title" }
  ]), context);

  assert.deepEqual(result.values, {
    LICENSEE_NAME: "晨光數位出版", HONORIFIC: "御中",
    CONTRACT_TITLE: "繁体字版 配信許諾契約", RATE: 12.5, WORK: "星降る夜のミュゼ"
  });
  assert.deepEqual(result.derived.sort(), ["CONTRACT_TITLE", "HONORIFIC", "LICENSEE_NAME", "RATE", "WORK"]);
  assert.deepEqual(result.missing, []);
});

test("配列は添字で辿れる", () => {
  const result = bindVariables(parseVariables([{ name: "LINE1", from: "conditions.0.name" }]), context);
  assert.equal(result.values.LINE1, "繁体字版 電子書籍 配信許諾");
});

test("manual は手入力から取り、既定値も効く", () => {
  const result = bindVariables(parseVariables([
    { name: "PERIOD", from: "manual" },
    { name: "REMARKS", default: "特になし" }
  ]), context, { PERIOD: "2026上期" });
  assert.equal(result.values.PERIOD, "2026上期");
  assert.equal(result.values.REMARKS, "特になし");
});

test("供給元が空のときだけ手入力で補える（移行期の欠測用）", () => {
  const result = bindVariables(parseVariables([
    { name: "WORK", from: "condition.work.title" },
    { name: "PART", from: "condition.work.part" }
  ]), context, { WORK: "手入力は使われない", PART: "本文" });
  assert.equal(result.values.WORK, "星降る夜のミュゼ", "データ側があれば優先する");
  assert.equal(result.values.PART, "本文", "データ側が空なら手入力で補う");
  assert.deepEqual(result.derived, ["WORK"]);
});

test("必須の未入力は missing に集まり、発行前に弾ける", () => {
  const result = bindVariables(parseVariables([
    { name: "PERIOD", from: "manual", required: true, label: "対象期間" },
    { name: "AMOUNT", from: "totals.exTax", required: true }
  ]), context);
  assert.deepEqual(result.missing, [{ name: "PERIOD", label: "対象期間" }]);
  assert.throws(() => assertComplete(result),
    (e: unknown) => e instanceof DomainError && e.code === "VALIDATION" && /対象期間/.test(e.message));
});

test("解決できないパスは値を作らない（空文字を焼き付けない）", () => {
  const result = bindVariables(parseVariables([{ name: "X", from: "agreement.missing.deep" }]), context);
  assert.equal("X" in result.values, false);
});

test("pick は途中が null でも落ちない", () => {
  assert.equal(pick({ a: null }, "a.b.c"), undefined);
  assert.equal(pick(context, "condition.conditionNo"), "CL-2026-00042");
});

test("parseVariables は name の無い項目を捨てる", () => {
  assert.equal(parseVariables([{ label: "名前なし" }, { name: "OK" }, null, "x"]).length, 1);
});

// ---------------------------------------------------------------------------
// V1 の field_schema をそのまま読む（移行したひな形はこの形で入っている）
// ---------------------------------------------------------------------------

test("dbField の宣言から値を引く", () => {
  const context = {
    condition: { counterparty: { name: "吉澤淳郎", address: "東京都千代田区", kind: "individual" } },
    bank: { bankName: "三菱UFJ銀行", branchName: "神保町支店", accountType: "ordinary",
            accountNumber: "2513200", holderKana: "ヨシザワ　アツオ" },
    owner: { name: "浅井 崇", department: "制作部" },
    company: { name: "株式会社アークライト", address: "東京都千代田区", rep: "野澤 邦仁" }
  };
  const r = bindVariables(parseVariables([
    { name: "BANK_NAME", label: "金融機関", dbField: "vendor.bank_name", required: true },
    { name: "ACCOUNT_TYPE", label: "種別", dbField: "vendor.account_type", required: true },
    { name: "VENDOR_ADDRESS", label: "住所", dbField: "vendor.address", required: true },
    { name: "STAFF_NAME", label: "担当", dbField: "staff.staff_name", required: true },
    { name: "COMPANY_REP", label: "代表", dbField: "company.rep", required: true }
  ]), context, {});
  assert.equal(r.values.BANK_NAME, "三菱UFJ銀行");
  assert.equal(r.values.ACCOUNT_TYPE, "普通", "英字のまま出さない");
  assert.equal(r.values.VENDOR_ADDRESS, "東京都千代田区");
  assert.equal(r.values.STAFF_NAME, "浅井 崇");
  assert.equal(r.values.COMPANY_REP, "野澤 邦仁");
  assert.deepEqual(r.missing, []);
});

test("計算で埋まる欄は手入力より優先する（表と合計をずらさない）", () => {
  const r = bindVariables(
    parseVariables([{ name: "taxAmountStr", label: "消費税額", required: true }]),
    {}, { taxAmountStr: "0" }, { templateKey: "inspection_certificate",
                                 computed: { taxAmountStr: "28,000" } });
  assert.equal(r.values.taxAmountStr, "28,000");
  assert.ok(r.derived.includes("taxAmountStr"));
});

test("隠し項目と使わない分岐の項目は未入力に数えない", () => {
  const variables = parseVariables([
    { name: "hidden_one", label: "内部用", required: true, hidden: true },
    { name: "MODE", label: "方式", required: false },
    { name: "only_for_a", label: "A専用", required: true,
      showWhen: { field: "MODE", anyOf: ["A"] } },
    { name: "always", label: "いつでも", required: true }
  ]);
  const r = bindVariables(variables, {}, { MODE: "B" }, { templateKey: "purchase_order" });
  assert.deepEqual(r.missing.map((m) => m.name), ["always"]);
});

test("検収書は明細があるとき単票の金額欄を要求しない", () => {
  const variables = parseVariables([
    { name: "deliveredAmountStr", label: "納品額", required: true },
    { name: "taxAmountStr", label: "消費税額", required: true },
    { name: "totalAmountStr", label: "合計額", required: true },
    { name: "REMARKS", label: "備考", required: true }
  ]);
  const withLines = bindVariables(variables, {}, {}, {
    templateKey: "inspection_certificate",
    computed: { delivery_line_items: [{ amount_ex_tax: 280000 }] }
  });
  assert.deepEqual(withLines.missing.map((m) => m.name), ["REMARKS"],
    "明細から計算する欄を人に打たせない");

  const withoutLines = bindVariables(variables, {}, {}, {
    templateKey: "inspection_certificate", computed: { delivery_line_items: [] }
  });
  assert.deepEqual(withoutLines.missing.map((m) => m.name).sort(),
    ["REMARKS", "deliveredAmountStr", "taxAmountStr", "totalAmountStr"].sort(),
    "明細が無ければ従来どおり手入力に回す");
});

test("計算書の計算欄は人に入力させない（試算がまだ無くても）", () => {
  // V1 はここを人が打てた。V3 の計算書は必ず条件と実績から出るので、
  // ひな形を選んだ直後（試算がまだ無い）でも打たせる欄ではない。
  // 宣言をそのまま並べていたころは「金額を全部手で入れてください」という
  // 画面になっていた（本番のひな形は 64 項目のうち 22 項目がこれ）。
  const variables = parseVariables([
    { name: "grossRoyaltyStr", label: "グロス", required: true },
    { name: "PERIOD", label: "対象期間", required: true }
  ]);
  for (const context of [{ royalty: { grossExTax: 1000 } }, {}]) {
    const bound = bindVariables(variables, context, {}, { templateKey: "royalty_statement" });
    assert.deepEqual(bound.missing.map((m) => m.name), ["PERIOD"]);
    assert.deepEqual(bound.fields.map((f) => f.name), ["PERIOD"], "計算欄は画面に出さない");
  }

  // ほかのひな形には効かない。同じ名前でも意味が違う。
  const other = bindVariables(variables, {}, {}, { templateKey: "inspection_certificate" });
  assert.equal(other.missing.length, 2);
});

test("個人の相手先に法人だけの項目を要求しない", () => {
  const variables = parseVariables([{ name: "VENDOR_REP", label: "代表者", required: true }]);
  const individual = bindVariables(variables,
    { condition: { counterparty: { kind: "individual" } } }, {}, { templateKey: "license_master" });
  assert.deepEqual(individual.missing, []);
  const corporate = bindVariables(variables,
    { condition: { counterparty: { kind: "corporate" } } }, {}, { templateKey: "license_master" });
  assert.deepEqual(corporate.missing.map((m) => m.name), ["VENDOR_REP"]);
});

test("個人の相手先：代表者の欄は、ひな形・欄の名前・宣言（dbField）によらず本人で埋めず、必須にもしない", () => {
  const person = { condition: { counterparty: { name: "山田 太郎", kind: "individual" } },
                   contacts: [{ role: "primary", name: "山田 太郎", email: "yamada@example.test", phone: "090-0000-0000" }] };
  // 基本契約書（V1 から移した宣言は dbField で引く）・条件書（Licensor_代表者名）・業務委託基本契約書。
  for (const [templateKey, name, dbField] of [
    ["license_master", "VENDOR_REP", "vendor.vendor_rep"],
    ["individual_license_terms_v4", "Licensor_代表者名", "vendor.vendor_rep_line"],
    ["service_master", "受託者代表者", "vendor.vendor_rep"],
    // V5（基本契約書・出版の条件書・二次利用条件書）と業務委託基本契約書 r2 以降。
    ["license_master_v5", "許諾者代表者名", "vendor.vendor_rep_line"],
    ["pub_license_terms_v5", "許諾者代表者名", "vendor.vendor_rep_line"],
    ["secondary_use_terms", "許諾者代表者名", "vendor.vendor_rep_line"],
    ["service_master", "受注者代表者名", "vendor.vendor_rep_line"]] as const) {
    const variables = parseVariables([{ name, label: "代表者", required: true, dbField }]);
    const bound = bindVariables(variables, person, {}, { templateKey });
    assert.deepEqual(bound.missing, [], `${templateKey}：必須で止めない`);
    assert.equal(bound.values[name], undefined, `${templateKey}：本人の名前で埋めない`);
    assert.deepEqual(bound.fields, [], `${templateKey}：代表者の登録が無ければ欄も出さない`);
    // 人が入れれば出る（代理人など）。
    assert.equal(bindVariables(variables, person, { [name]: "代理 花子" }, { templateKey }).values[name], "代理 花子");
  }
  // 代表者を登録してある個人（代理人・屋号の代表）は、その人が入り、欄も出る（必須ではない）。
  const withRep = { condition: { counterparty: { name: "山田 太郎", kind: "individual", representativeName: "代理 花子" } } };
  const variables = parseVariables([{ name: "VENDOR_REP", label: "代表者", required: true, dbField: "vendor.vendor_rep" }]);
  const bound = bindVariables(variables, withRep, {}, { templateKey: "license_master" });
  assert.equal(bound.values.VENDOR_REP, "代理 花子");
  assert.equal(bound.fields[0]?.required, false);
  // 法人はこれまでどおり（代表者が入り、空なら必須で止まる）。
  const corp = bindVariables(variables, { condition: { counterparty: { name: "株式会社A", kind: "corporate", representativeName: "工房 一郎" } } },
    {}, { templateKey: "license_master" });
  assert.equal(corp.values.VENDOR_REP, "工房 一郎");
  assert.equal(corp.fields[0]?.required, true);
  // 検収書の「受託者代表者名」は個人なら本人のまま（紙は変えない）。
  const insp = bindVariables(parseVariables([{ name: "受託者代表者名", label: "受託者代表者名" }]), person, {}, { templateKey: "inspection_certificate" });
  assert.equal(insp.values["受託者代表者名"], "山田 太郎");
});

test("個人の相手先：通知先（担当者・電話・メール）は本人で入る。法人は候補から選ぶ（自動では入れない）", () => {
  const variables = parseVariables([
    { name: "Licensor_担当者", label: "担当者", dbField: "vendor.contact_name" },
    { name: "Licensor_電話", label: "電話", dbField: "vendor.phone" },
    { name: "Licensor_メール", label: "メール", dbField: "vendor.email" }]);
  const person = { condition: { counterparty: { name: "山田 太郎", kind: "individual" } },
                   contacts: [{ role: "primary", name: "山田 太郎", email: "yamada@example.test", phone: "090-0000-0000" }] };
  const bound = bindVariables(variables, person, {}, { templateKey: "individual_license_terms_v4" });
  assert.deepEqual([bound.values.Licensor_担当者, bound.values.Licensor_電話, bound.values.Licensor_メール],
    ["山田 太郎", "090-0000-0000", "yamada@example.test"]);
  const corp = { condition: { counterparty: { name: "株式会社A", kind: "corporate" } },
                 contacts: [{ role: "primary", name: "窓口 次郎", email: "mado@example.test", phone: "03-0000-0000" }] };
  assert.deepEqual(bindVariables(variables, corp, {}, { templateKey: "individual_license_terms_v4" }).values, {});
});

test("口座種別しか無い行は口座として扱わない", async () => {
  // V1 のフォームは口座種別に「普通」を初期値で入れていた。銀行名も口座番号も
  // 名義も無いまま保存された取引先が98件あり、そのまま書類に出すと
  //「振込先: 普通」とだけ印字される。空欄より悪い（あるように見える）。
  const { buildTemplateContext } = await import("./template-context.js");
  const empty = buildTemplateContext("inspection_certificate", { bank: null }, {});
  assert.equal(empty.BANK_INFO, "");
  assert.equal(empty.ACCOUNT_TYPE, "");
  // 銀行名だけでも入っていれば口座として出す（海外の相手先はこの形になる）。
  const partial = buildTemplateContext("inspection_certificate",
    { bank: { bankName: "INTESA SANPAOLO SPA", branchName: null, accountType: null,
              accountNumber: null, holderKana: null } }, {});
  assert.equal(partial.BANK_NAME, "INTESA SANPAOLO SPA");
  assert.equal(partial.BANK_INFO, "INTESA SANPAOLO SPA");
});

test("画面に出す項目は区分と出どころ付きで並ぶ。明細と隠し項目は出さない", () => {
  // 発注書の形。相手先は条件から、合計は計算から、備考は人が入れる。
  const variables = parseVariables([
    { name: "VENDOR_NAME", label: "相手先", group: "I. 基本情報", from: "condition.counterparty.name", required: true },
    { name: "totalAmountStr", label: "合計", group: "III. 金額" },
    { name: "REMARKS", label: "備考", group: "IV. その他", type: "textarea", helpText: "任意" },
    { name: "items", label: "明細", type: "array" },
    { name: "SECRET", label: "隠し", hidden: true },
    { name: "PAY_METHOD", label: "支払方法", type: "select", options: ["振込", "現金"], required: true }
  ]);
  const r = bindVariables(variables, { condition: { counterparty: { name: "合同会社アトリエ蒼" } } },
    { REMARKS: "急ぎ" }, { templateKey: "purchase_order", computed: { totalAmountStr: "330,000" } });

  assert.deepEqual(r.fields.map((f) => [f.name, f.source, f.group]), [
    ["VENDOR_NAME", "auto", "I. 基本情報"],
    ["totalAmountStr", "computed", "III. 金額"],
    ["REMARKS", "manual", "IV. その他"],
    ["PAY_METHOD", "manual", null]
  ], "明細（array）と隠し項目は画面に出さない");
  assert.equal(r.fields[0].value, "合同会社アトリエ蒼", "自動で引いた値をそのまま見せる");
  assert.equal(r.fields[2].value, "急ぎ");
  assert.equal(r.fields[2].helpText, "任意");
  assert.deepEqual(r.fields[3].options, ["振込", "現金"]);
  assert.deepEqual(r.missing.map((m) => m.name), ["PAY_METHOD"]);
});

test("noGuess の項目は名前で推測しない（近い名前の値が紛れ込まない）", () => {
  // 条件書の「許諾者種別」は 法人／個人 の選択。名前が近いだけで相手先の
  // 名前が入っていた。供給元をこちらで決めている項目は推測を切る。
  const context = {
    condition: { counterparty: { name: "晨光數位出版股份有限公司", kind: "corporate" } }
  };
  // 推測そのものも、前方一致では当たらなくした（「許諾者種別」の属性は種別の
  // ほうで、許諾者ではない）。noGuess はそれとは別に、供給元を宣言した項目で
  // 推測を確実に切るための指定として残す。
  const guessed = bindVariables([{ name: "許諾者種別" }], context, {});
  assert.equal(guessed.values["許諾者種別"], undefined, "前方一致では当たらない");

  const declared = bindVariables(
    [{ name: "許諾者種別", dbField: "vendor.entity_type", noGuess: true }], context, {});
  assert.equal(declared.values["許諾者種別"], "法人");

  const blank = bindVariables([{ name: "許諾者種別", noGuess: true }], context, {});
  assert.equal(blank.values["許諾者種別"], undefined, "供給元が無ければ空のまま");
});

test("文案は手入力に負ける（下書きであって台帳の値ではない）", () => {
  const vars = [{ name: "SCOPE", label: "許諾範囲", type: "textarea" }];
  const filled = bindVariables(vars, {}, {}, { suggested: { SCOPE: "組み立てた文" } });
  assert.equal(filled.values.SCOPE, "組み立てた文");
  assert.equal(filled.fields[0].source, "suggested");

  const edited = bindVariables(vars, {}, { SCOPE: "人が書いた文" },
    { suggested: { SCOPE: "組み立てた文" } });
  assert.equal(edited.values.SCOPE, "人が書いた文");
  assert.equal(edited.fields[0].source, "manual");
});

test("文案は計算に負ける（表と合計はずらせない）", () => {
  const result = bindVariables([{ name: "TOTAL", label: "合計" }], {}, {},
    { computed: { TOTAL: 1000 }, suggested: { TOTAL: "文案" } });
  assert.equal(result.values.TOTAL, 1000);
  assert.equal(result.fields[0].source, "computed");
});

test("台帳から引けるなら文案は出さない", () => {
  const result = bindVariables(
    [{ name: "WORK", label: "作品名", from: "work.title" }],
    { work: { title: "星降る夜のミュゼ" } }, {}, { suggested: { WORK: "文案" } });
  assert.equal(result.values.WORK, "星降る夜のミュゼ");
  assert.equal(result.fields[0].source, "auto");
});

test("必須の欄は文案で埋まれば未入力に数えない", () => {
  const result = bindVariables(
    [{ name: "SCOPE", label: "許諾範囲", required: true }], {}, {},
    { suggested: { SCOPE: "組み立てた文" } });
  assert.deepEqual(result.missing, []);
});

test("「空にする」と決めた自動の欄は、自動の値があっても空で出す（必須にも数えない）", () => {
  const variables = [{ name: "VENDOR_ACCEPT_DATE", label: "受領日（承諾日）", type: "date", required: true }];
  const context = { document: { issuedOn: "2026-09-15" } };
  const plain = bindVariables(variables, context, { VENDOR_ACCEPT_DATE: "2026-09-20" });
  assert.equal(plain.values.VENDOR_ACCEPT_DATE, "2026-09-20");
  const blank = bindVariables(variables, context, { __blank: JSON.stringify(["VENDOR_ACCEPT_DATE"]) });
  assert.equal(blank.values.VENDOR_ACCEPT_DATE, "");
  assert.equal(blank.fields[0].source, "manual");
  assert.deepEqual(blank.missing, []);
  assert.deepEqual([...blankedNames({ __blank: ["A", " ", "B"] })], ["A", "B"]);
});

test("真偽の欄は、既定値や手入力が文字列でも真偽値にそろえる（\"false\" が「あり」にならない）", () => {
  // V2 のひな形は真偽の欄の既定値を文字列の "false" で持っていた。本文の {{#if}} は
  // 空でない文字列を「あり」と見るので、発注者の署名欄まで刷られていた。
  const variables = [
    { name: "SHOW_ORDER_SIGN_SECTION", type: "boolean", default: "false" },
    { name: "SHOW_SIGN_SECTION", type: "boolean", default: "true" },
    { name: "HAS_BASE_CONTRACT", type: "boolean" },
    { name: "NOTE", type: "text" }
  ];
  const r = bindVariables(variables, {}, { HAS_BASE_CONTRACT: "なし", NOTE: "false" });
  assert.equal(r.values.SHOW_ORDER_SIGN_SECTION, false);
  assert.equal(r.values.SHOW_SIGN_SECTION, true);
  assert.equal(r.values.HAS_BASE_CONTRACT, false);
  assert.equal(r.values.NOTE, "false", "文字の欄はそのまま");
  assert.equal(coerceBoolean("あり"), true);
  assert.equal(coerceBoolean("たぶん"), "たぶん", "読めない文字列は落とさない");
  assert.equal(coerceBoolean(false), false);
});

test("秘密保持契約書（nda）は甲＝取引先・乙＝自社で引く（PARTY_A_* を自社にしない）", () => {
  const ctx = {
    condition: { counterparty: { name: "TSP太陽株式会社", address: "東京都港区", kind: "corporate",
                                 representativeTitle: "CEO", representativeName: "Pine Sohn" } },
    company: { name: "株式会社アークライト", address: "東京都千代田区小川町", rep: "代表取締役 青柳 昌行" }
  };
  const vars = parseVariables(["PARTY_A_NAME", "PARTY_A_ADDRESS", "PARTY_A_REP", "PARTY_B_NAME", "PARTY_B_ADDRESS", "PARTY_B_REP"]
    .map((name) => ({ name })));
  const nda = bindVariables(vars, ctx, {}, { templateKey: "nda" }).values;
  assert.equal(nda.PARTY_A_NAME, "TSP太陽株式会社");
  assert.equal(nda.PARTY_A_ADDRESS, "東京都港区");
  assert.equal(nda.PARTY_A_REP, "CEO Pine Sohn");
  assert.equal(nda.PARTY_B_NAME, "株式会社アークライト");
  assert.equal(nda.PARTY_B_ADDRESS, "東京都千代田区小川町");
  assert.equal(nda.PARTY_B_REP, "代表取締役 青柳 昌行");
  // ほかのひな形は従来どおり PARTY_A_* ＝自社。
  const po = bindVariables(vars, ctx, {}, { templateKey: "purchase_order" }).values;
  assert.equal(po.PARTY_A_NAME, "株式会社アークライト");
});

test("供給元のある欄：上書きを認めた欄だけ、手入力を紙に出す（画面は自動の値を持ち続ける）", () => {
  const vars = parseVariables([
    { name: "WORK", from: "condition.work.title", overridable: true },
    { name: "WORK2", from: "condition.work.title" }
  ]);
  const result = bindVariables(vars, context, { WORK: "上書きした題名", WORK2: "手入力は使われない" });
  // 認めた欄は上書きした値。
  assert.equal(result.values.WORK, "上書きした題名");
  assert.deepEqual(result.overridden, ["WORK"]);
  // 画面には自動の値を返す（「自動の値：… 自動に戻す」を出すため）。上書きできる欄。
  const f = result.fields.find((x) => x.name === "WORK")!;
  assert.equal(f.source, "auto");
  assert.equal(f.value, "星降る夜のミュゼ");
  assert.equal(f.canOverride, true);
  // 認めていない欄は、これまでどおり記録の値。画面は上書きのボタンを出さない。
  assert.equal(result.values.WORK2, "星降る夜のミュゼ");
  assert.equal(result.fields.find((x) => x.name === "WORK2")!.canOverride, false);
  // 記録と同じ値を入れただけなら、上書きではない。
  assert.deepEqual(bindVariables(vars, context, { WORK: "星降る夜のミュゼ" }).overridden, []);
});

test("発注書の受注者の担当者は、ひな形が記録から引く宣言を持っていても手入力（台帳の値）だけ", () => {
  const declared = parseVariables([
    { name: "VENDOR_CONTACT_NAME", label: "担当者", from: "staff.name" },
    { name: "VENDOR_EMAIL", label: "担当者メール", dbField: "staff.email" }
  ]);
  const context = { staff: { name: "松岡 潤", email: "jun@example.test" }, condition: { counterparty: { name: "受注社", kind: "corporate" } } };
  const vars = withImpliedVariables("purchase_order", declared);
  const empty = bindVariables(vars, context, {}, { templateKey: "purchase_order" });
  assert.ok(!empty.values.VENDOR_CONTACT_NAME);
  assert.ok(!empty.values.VENDOR_EMAIL);
  const typed = bindVariables(vars, context, { VENDOR_CONTACT_NAME: "山田 花子" }, { templateKey: "purchase_order" });
  assert.equal(typed.values.VENDOR_CONTACT_NAME, "山田 花子");
  // 本番のひな形（purchase_order v36）は宣言が名前と見出し「担当者名」だけ。見出しが当社の担当者の名前に当たっていた。
  const prod = withImpliedVariables("purchase_order", parseVariables([{ name: "VENDOR_CONTACT_NAME", label: "担当者名" }]));
  const staffCtx = { ...context, staff: { name: "松岡 潤" }, owner: { name: "松岡 潤" }, contactStaff: { name: "松岡 潤" } };
  assert.ok(!bindVariables(prod, staffCtx, {}, { templateKey: "purchase_order" }).values.VENDOR_CONTACT_NAME);
  // 他のひな形の宣言はそのまま。
  const other = bindVariables(withImpliedVariables("service_master", declared), context, {}, { templateKey: "service_master" });
  assert.equal(other.values.VENDOR_CONTACT_NAME, "松岡 潤");
});
