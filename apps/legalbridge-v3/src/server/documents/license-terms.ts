/**
 * 個別利用許諾条件書（individual_license_terms_v3 / v4）。
 *
 * V4（2026-10 ローンチ）は本文だけが違う（CloudSign 向けの体裁。infra/v3/155）。
 * 項目・表の種・計算ブロックは V3 と共通で、ここが両方に効く。
 *
 * この書類だけ、項目の一覧が V1・V2 では **コードの中** にあった
 * （V2 template-repository の `databaseFields.length === 0 ? individualLicenseV3Fields`）。
 * V3 は移行でひな形の `variables` 列だけを引き継いだので、この書類の項目が
 * 1つも無く、ひな形を選んでも入力欄が出ないまま「決定する」だけが残っていた。
 * 本文（マトリクス表）を組む文脈も一緒に移していなかったので、仮に埋めても
 * 取引形態と構成要素の表は空で出る。
 *
 * ここは V2 の individual-license-v3.ts の移植。名前は本文との契約なので
 * そのままにしてある。V3 で足したのは「条件明細から表の種を作る」ところで、
 * V1・V2 は同じ表を人が手で打っていた（打った内容をあとから条件台帳へ
 * 逆流させていた）。V3 は条件明細が先にあるので、逆をやる。
 */

import { inLieuPaidNote } from "../conditions/royalty-in-lieu.js";
import type { TemplateVariable } from "./binding.js";
import { dealIdOfUsage } from "../core/condition-usage.js";

export const LICENSE_TERMS_KEY = "individual_license_terms_v3";
/** V4。新しく作る条件書はこちら（V3 で作った文書は V3 のまま）。 */
export const LICENSE_TERMS_V4_KEY = "individual_license_terms_v4";
/**
 * V5・ボードゲーム。著作物利用許諾基本契約書V5（license_master_v5）の個別条件書。V4 の体裁・差し込みに
 * 事業別条項（04 ボードゲームに関する定め）を足したもの。旧基本契約の相手先は V4 のまま。
 */
export const LICENSE_TERMS_V5_KEY = "individual_license_terms_v5";
export const LICENSE_TERMS_KEYS = [LICENSE_TERMS_KEY, LICENSE_TERMS_V4_KEY, LICENSE_TERMS_V5_KEY];
export const isLicenseTermsTemplate = (templateKey: string): boolean =>
  LICENSE_TERMS_KEYS.includes(templateKey);

type Data = Record<string, any>;

/**
 * 取引形態の固定3種。
 *
 * id は 1/2/3 固定。構成要素の料率マップ（v3_lcs[].rates）のキーになるので
 * 変えられない。自由記載をやめて固定軸にしてあるのは、加算型の料率合計と
 * 利用許諾計算が「どの形態の話か」で決まるため（V1 V3LicenseMatrix 準拠）。
 */
export const FIXED_DEALS: Data[] = [
  { id: 1, name: "自社製造・自社販売", calc_type: "BASE_QTY_RATE", addon: true,
    manufacturer: "Licensee", seller: "Licensee", maxReg: "全世界", maxLang: "全言語",
    basePrice: "上代（MSRP）× 数量", qty: "数量", ag: "0", mg: "0", cur: "JPY" },
  { id: 2, name: "権利許諾（サブライセンス）", calc_type: "BASE_RATE", addon: false,
    manufacturer: "Licensee", seller: "Sublicensee", maxReg: "全世界", maxLang: "全言語",
    basePrice: "許諾収入", qty: "1", ag: "0", mg: "0", cur: "JPY" },
  { id: 3, name: "自社製造・他社販売", calc_type: "SUPPLY_QTY", addon: true,
    manufacturer: "Licensee", seller: "販売店", maxReg: "全世界", maxLang: "全言語",
    basePrice: "供給価格 × 数量", qty: "数量", ag: "0", mg: "0", cur: "JPY" }
];

/**
 * 取引モデルごとの事前承諾（再許諾・自社製造他社販売）。条件明細の「別途合意」（conditions.sublicense_consent）が種。
 *   required … 相手先（再許諾先・販売者）ごとに許諾者の事前の書面による承諾が要る（空もこちら。安全な側）
 *   covered  … 本条件書の範囲内なら承諾は要らない。ただし事前に通知し、別紙3 に記載する
 * 自社製造・自社販売は相手がいないので持たない。
 */
export type DealConsent = "required" | "covered";
/** 事前承諾を持つ取引モデル（2=権利許諾（サブライセンス）、3=自社製造・他社販売）。 */
export const takesDealConsent = (deal: Data): boolean => [2, 3].includes(Number(deal?.id));
export const readDealConsent = (value: unknown): DealConsent | null =>
  value === "covered" ? "covered" : value === "required" ? "required" : null;
export const DEAL_CONSENT_LABEL: Record<DealConsent, string> = { required: "要", covered: "不要（事前に通知）" };

export const CALC_MODEL_LABEL: Record<string, string> = {
  BASE_QTY_RATE: "基準価格×個数×料率", BASE_RATE: "実効料率", FIXED: "固定額",
  SUBSCRIPTION: "サブスク", SUPPLY_QTY: "供給価格×個数×料率"
};

/**
 * 取引モデル（許諾料の算定式のモデル）がどの場面に当たるか。許諾料の条に書く。
 * 何を許諾するか（許諾内容）とは別の話なので、許諾内容の条には書かない。
 */
export const DEAL_DESCRIPTION: Record<string, string> = {
  "自社製造・自社販売": "被許諾者が対象製品を製造し、自ら販売する場合",
  "権利許諾（サブライセンス）": "被許諾者が第三者に再許諾し、許諾収入を得る場合",
  "自社製造・他社販売": "被許諾者が対象製品を製造し、販売店その他の第三者に供給する場合"
};

/** 取引モデルの英語の見出し（V4 の許諾料の欄）。 */
export const DEAL_NAME_EN: Record<string, string> = {
  "自社製造・自社販売": "SELF-PUBLISHING",
  "権利許諾（サブライセンス）": "SUBLICENSE",
  "自社製造・他社販売": "WHOLESALE"
};

/** 取引モデル名を見出し2行に分ける。括弧の前か「・」で分け、分けられなければ1行。 */
export function headLines(name: string): { condHead1: string; condHead2: string } {
  const paren = name.search(/[（(]/);
  if (paren > 0) return { condHead1: name.slice(0, paren), condHead2: name.slice(paren) };
  const dot = name.indexOf("・");
  if (dot > 0) return { condHead1: name.slice(0, dot), condHead2: name.slice(dot + 1) };
  return { condHead1: name, condHead2: "" };
}

/** 加算型の形態。構成要素の料率を合算する側で、料率の列がここの数だけ出る。 */
export const addonDeals = (deals: Data[]): Data[] => deals.filter((d) => Boolean(d.addon));

/**
 * ひな形の項目。V2 の individualLicenseV3Fields をそのまま移す。
 * dbField は V1 の宣言のままで、V3 の対応表（legacy-variables）が読める。
 */
export const LICENSE_TERMS_VARIABLES: TemplateVariable[] = [
  { name: "契約書番号", label: "契約書番号", group: "I. 基本情報",
    dbField: "auto.docNumber", noGuess: true },
  { name: "発行日", label: "発行日", type: "date", group: "I. 基本情報", required: true,
    dbField: "auto.today", noGuess: true },
  { name: "許諾開始日", label: "許諾開始日", type: "date", group: "I. 基本情報", required: true,
    from: "condition.termStart" },
  { name: "基本契約名", label: "基本契約名", group: "I. 基本情報", from: "masterAgreement.datedTitle",
    // 「◯年◯月◯日付 …基本契約書」。日付は記録の締結日。締結版の契約書の日付と違うときは、この文書だけ上書きできる。
    overridable: true,
    helpText: "基本契約の記録の締結日と名前から入ります。締結版の契約書の日付が違うときは「上書きする」で、この文書だけ直せます" },
  { name: "work_id", label: "作品ID", group: "I. 基本情報",
    helpText: "作品台帳との参照キー", dbField: "work.code", noGuess: true },
  // 「署名」「押印」は署名欄の形（署名の枠／印の枠）。どちらも本番の現行ひな形では
  // 「表示する」と同じに働く（現行ひな形は「表示しない」かどうかしか見ない）。
  // 以前の「表示する」は「署名」として扱う。
  { name: "署名欄", label: "署名欄（末尾の記名押印欄）", type: "select", options: ["署名", "押印", "表示しない"],
    group: "I. 基本情報", noGuess: true,
    helpText: "署名＝署名日と署名の枠、押印＝署名日と印の枠。基本契約と一括で電子署名する場合は「表示しない」にすると、基本契約側の署名欄だけになります。" },

  { name: "Licensor_氏名会社名", label: "Licensor 名称", group: "II. Licensor", required: true,
    dbField: "vendor.vendor_name", noGuess: true },
  { name: "許諾者種別", label: "Licensor 種別", type: "select", options: ["法人", "個人"],
    group: "II. Licensor", required: true, dbField: "vendor.entity_type", noGuess: true },
  { name: "Licensor_住所", label: "Licensor 住所", type: "textarea", group: "II. Licensor",
    dbField: "vendor.address", noGuess: true },
  { name: "Licensor_代表者名", label: "Licensor 代表者名", group: "II. Licensor",
    dbField: "vendor.vendor_rep_line", noGuess: true, helpText: "取引先の代表者の肩書と氏名（代表取締役 ◯◯）" },
  { name: "Licensor_担当者", label: "Licensor 担当者", group: "II. Licensor",
    dbField: "vendor.contact_name", noGuess: true },
  { name: "Licensor_電話", label: "Licensor 電話", group: "II. Licensor",
    dbField: "vendor.phone", noGuess: true },
  { name: "Licensor_メール", label: "Licensor メール", group: "II. Licensor",
    dbField: "vendor.email", noGuess: true },

  { name: "Licensee_氏名会社名", label: "Licensee 名称", group: "III. Licensee", required: true,
    dbField: "company.name", noGuess: true },
  { name: "Licensee_住所", label: "Licensee 住所", type: "textarea", group: "III. Licensee",
    dbField: "company.address", noGuess: true },
  { name: "Licensee_代表者名", label: "Licensee 代表者名", group: "III. Licensee",
    dbField: "company.rep", noGuess: true },
  // 空なら本文を組むときに当社の担当者から「氏名 ／ 電話 ／ メール」を作る。
  { name: "Licensee_連絡先", label: "Licensee 連絡先", group: "III. Licensee", noGuess: true,
    helpText: "空なら案件の担当者（氏名・電話・メール）が入ります" },

  { name: "対象製品予定名", label: "対象製品予定名", group: "IV. 許諾概要", required: true, noGuess: true,
    helpText: "許諾を受けて出す製品の名前。作品名とは別のことが多いので、ここは人が入れる" },
  { name: "独占性", label: "独占性", type: "select", options: ["独占", "非独占"],
    group: "IV. 許諾概要", required: true, from: "condition.exclusivityLabel" },
  // 自由記載だと「日本」「日本国内」「JP」が別物として入り、作品の権利包絡が
  // 割れる。ISO のコードから複数選ぶ欄にする（画面が type を見て出し分ける）。
  { name: "v3_maxRegion", label: "許諾地域（上限）", type: "regions",
    group: "IV. 許諾概要", noGuess: true },
  { name: "v3_maxLanguage", label: "許諾言語（上限）", type: "languages",
    group: "IV. 許諾概要", noGuess: true },
  { name: "v3_scope", label: "許諾範囲", type: "textarea", group: "IV. 許諾概要", noGuess: true },
  { name: "監修者", label: "監修者", group: "IV. 許諾概要", noGuess: true,
    helpText: "許諾者側の監修担当。当社の担当者ではない" },
  { name: "v3_productDefinition", label: "対象製品の定義", type: "textarea", group: "IV. 許諾概要",
    noGuess: true, helpText: "空なら定型文（ボードゲーム製品）が入ります" },

  // 表そのもの。画面は専用の編集欄を出すので、手入力の項目一覧には並べない。
  { name: "v3_conds", label: "取引形態", type: "array", group: "V. 取引形態" },
  { name: "v3_lcs", label: "構成要素", type: "array", group: "VI. 構成要素" },
  { name: "v3_sublicensees", label: "サブライセンシー", type: "array", group: "VII. サブライセンス" },
  { name: "v3_calc_base_rows", label: "算定基準", type: "array", group: "VIII. 算定基準" },
  { name: "v3_special_extras", label: "特記事項", type: "array", group: "IX. 特記" }
];

// ---------------------------------------------------------------------------
// 表の種（V3 のデータから作る）
// ---------------------------------------------------------------------------

const list = (value: unknown): Data[] =>
  Array.isArray(value) ? value.filter((x): x is Data => Boolean(x) && typeof x === "object") : [];
const text = (value: unknown) => (value == null ? "" : String(value));
const number = (value: unknown): number | null => {
  if (value == null || String(value).trim() === "") return null;
  const parsed = Number.parseFloat(String(value).replace(/[^0-9.-]/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
};
// 料率は百万分率で持つので、第4位まで出せば切れない（10.9091%）。末尾の 0 は書かない。
const percent = (value: number | null) => (value == null ? "—" : `${+value.toFixed(4)}%`);
/** 2026-10-01 → 2026年10月1日。日付でなければそのまま。 */
const japanese = (iso: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${Number(m[1])}年${Number(m[2])}月${Number(m[3])}日` : iso;
};
const joined = (labels: unknown) => (Array.isArray(labels) ? labels.join("・") : "");

/**
 * 取引形態の割り当て。どの条件明細がどの形態か。
 *
 * 計算方式（pricing_model）では決められない。本番の移行データは3種とも
 * revenue_rate で入っていて、そのまま見ると全部「権利許諾」になる。
 * 移行のとき V3 に置き場所が無かったので、形態は備考へ逃がしてある：
 *
 *   取引形態: 自社製造・自社販売 / 計算モデル: 基準価格 × 個数 × 料率
 *
 * 備考にも無いもの（V3 で起こした条件・古い移行分）は並び順で当てる。
 * 同じ素材に 形態1→2→3 の順で並ぶのが移行後の形なので、素材ごとに数える。
 * 推定した割り当ては画面に出して、人が直せるようにする。
 */
const DEAL_ID_BY_NAME = new Map(FIXED_DEALS.map((deal) => [String(deal.name), Number(deal.id)]));

export function dealModelFromNotes(notes: unknown): number | null {
  const found = /取引形態[:：]\s*([^/\n]+)/.exec(String(notes ?? ""));
  if (!found) return null;
  return DEAL_ID_BY_NAME.get(found[1].trim()) ?? null;
}

/**
 * 条件が名乗っている取引形態。利用形態の列（A-027）が先、無ければ備考の文字列。
 * 列が入っていれば備考は見ない（列を直したのに備考が古いまま、で紙が
 * 変わらないのを防ぐ）。
 */
export function dealModelOf(condition: Data): number | null {
  return dealIdOfUsage(condition?.usageType) ?? dealModelFromNotes(condition?.notes);
}

/**
 * 条件をまとめる鍵＝「どの契約の、どの素材か」。
 *
 * 素材だけでまとめると、同じ素材を2本の契約で取得している場合（本番の
 * ito_イラストは ARC-ILT-2026-0030 と 0033 の2本にある）に6本が1行へ潰れて、
 * 取引形態の当てはめも料率も混ざる。紙に根拠文書の列があるのはこのため。
 */
export const partKeyOf = (condition: Data): string =>
  `${condition.agreementId ?? ""}／`
  + String(condition.workPartId ?? condition.work?.part ?? condition.workId ?? "＿");

/** 条件明細 → 取引形態。備考が先、無ければ素材の中での並び順。 */
export function assignDeals(conditions: Data[]): Map<number, number> {
  const groups = new Map<string, Data[]>();
  for (const condition of conditions) {
    const key = partKeyOf(condition);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(condition);
  }
  const out = new Map<number, number>();
  for (const group of groups.values()) {
    // 備考で決まっている形態は先に押さえ、残りを空いている形態へ順に当てる。
    const taken = new Set<number>();
    const rest: Data[] = [];
    for (const condition of group) {
      const noted = dealModelOf(condition);
      if (noted && !taken.has(noted)) { out.set(Number(condition.id), noted); taken.add(noted); }
      else rest.push(condition);
    }
    const free = FIXED_DEALS.map((d) => Number(d.id)).filter((id) => !taken.has(id));
    // 並び順で当てるのは、その素材が3種そろっているときだけ。1本・2本しか
    // 無い素材は、どの形態なのかを順番からは決められない（本番では 1本=5組・
    // 2本=14組ある）。当てずに空けておき、画面で人に選ばせる。間違った形態を
    // 黙って紙に出すより良い。
    if (taken.size + rest.length !== FIXED_DEALS.length) continue;
    rest.forEach((condition, index) => {
      const id = free[index];
      if (id) out.set(Number(condition.id), id);
    });
  }
  return out;
}

/** その条件が備考で形態を名乗っているか（推定と区別して画面に出す）。 */
export const dealIdFor = (condition: Data): number | null => dealModelOf(condition);

/**
 * 取引形態の種。この条件書に載せる条件明細から作る。
 *
 * 固定3種のうち、条件明細が当たった形態だけを載せる。1種しか無い案件も
 * 2種の案件もあるので（本番では 1本=5組・2本=14組・3本=18組）、3種とも
 * 出すのは「何も当たらなかったとき」だけにする。
 */
export function dealSeeds(context: Data): Data[] {
  const picked = list(context.conditions);
  const assigned = assignDeals(picked);
  return FIXED_DEALS.map((deal) => {
    const matches = picked.filter((c) => assigned.get(Number(c.id)) === Number(deal.id));
    const match = matches[0];
    if (!match) {
      // 当たる条件が無い形態。行そのものは残すが、載せるかどうかは別。
      // 何も当たらないときは3種とも出して、人に選んでもらう。
      return { ...deal, use: assigned.size === 0, reg: deal.maxReg, lang: deal.maxLang };
    }
    // 計算方式は条件明細の計算方式から。固定値のままだと、定額やサブスクの
    // 条件でも「基準価格×個数×料率」と刷られる。
    const calc = calcOfCondition(match, deal);
    return {
      ...deal,
      ...calc,
      use: true,
      conditionId: match.id,
      conditionNo: matches.map((c) => c.conditionNo).filter(Boolean).join("・") || null,
      /**
       * 形態の出どころ。notes=備考に書いてあった / order=並び順から推定。
       * 1本でも推定が混ざっていれば推定として出す（素材ごとに当て方が違う）。
       */
      assignedFrom: matches.every((c) => dealModelOf(c)) ? "notes" : "order",
      // 非加算型（サブライセンス）は条件の料率がそのまま実効料率になる。
      // 加算型は構成要素ごとの料率を合算するので、ここには置かない。
      fixedRate: deal.addon ? "" : text(match.ratePct ?? ""),
      /**
       * 非加算型に当たった条件が複数あって、料率が割れている。
       * 実効料率は1つしか書けないので、どれを書くかは人が決める。
       * 黙って先頭を採ると、書かれなかったほうの料率が紙から消える。
       */
      rateConflict: !deal.addon
        && new Set(matches.map((c) => text(c.ratePct ?? ""))).size > 1,
      reg: joined(match.scopes?.region) || String(deal.maxReg),
      // 取引モデルごとの独占性。条件明細ごとに持っている（同じ作品でも形態で違うことがある）。
      excl: text(match.exclusivityLabel ?? ""),
      lang: joined(match.scopes?.language) || String(deal.maxLang),
      ag: text(match.agAmount ?? 0), mg: text(match.mgAmount ?? 0),
      cur: match.currency ?? deal.cur,
      // 事前承諾（再許諾・他社販売だけ）。条件明細で「不要」でなければ「要」。
      ...(takesDealConsent(deal) ? { consent: readDealConsent(match.sublicenseConsent) ?? "required" } : {})
    };
  });
}

/**
 * 条件明細の計算方式 → 条件書の計算モデル・基準価格・数量。
 * 売上料率は形態の既定（基準価格×個数×料率 など）を使い、料率の基準が
 * 条件に書いてあればそれを基準価格に出す。
 */
export function calcOfCondition(condition: Data, deal: Data): Data {
  const model = String(condition?.pricingModel ?? "");
  const base = String(condition?.royaltyBase ?? "").trim();
  if (model === "fixed") {
    return { calc_type: "FIXED", basePrice: condition.flatAmount != null ? `固定額 ${text(condition.flatAmount)}` : "固定額", qty: "1" };
  }
  if (model === "subscription") return { calc_type: "SUBSCRIPTION", basePrice: base || "期間ごとの定額", qty: "1" };
  if (model === "unit_rate") return { calc_type: "SUPPLY_QTY", basePrice: base || "単価 × 数量", qty: "数量" };
  if (base) return { basePrice: `${base} × ${deal.qty === "数量" ? "数量 × " : ""}料率` };
  // 算定の基礎（条件の price_basis）。再許諾・他社販売は「受領額 × 料率」（入金）と
  // 「単価 × 数量 × 料率」（製造・部数）のどちらの契約もある。取引モデル（条件名）は分けず、
  // 条件に持たせた基礎で式だけ変える。空なら形態の既定（再許諾＝受領額／他社販売＝供給価格 × 数量）。
  const basis = String(condition?.priceBasis ?? "");
  if (Number(deal.id) === 2 && basis === "list") {
    return { calc_type: "BASE_QTY_RATE", basePrice: "再許諾先の基準価格 × 数量", qty: "数量" };
  }
  if (Number(deal.id) === 3 && basis === "receipts") {
    return { calc_type: "BASE_RATE", basePrice: "販売先からの受領額", qty: "1" };
  }
  return {};
}

/**
 * この条件書に載せる形態か。
 *
 * 固定3種は「料率合算の軸」を揃えるための決め打ちで、3種すべてを毎回
 * 許諾するという意味ではない。再許諾しかしない案件に自社製造の行が出ると、
 * 許諾していない取引の条件を書いた紙になる。
 * use が無い行（手で足した行・古い下書き）は載せる扱いにする。
 */
export const dealInUse = (deal: Data): boolean => deal.use !== false;

/**
 * 構成上の役割。許諾の対象そのものが コアロジック、追加の許諾料が発生する
 * ものが サブコンポーネント。
 *
 * V1 の work_materials.material_role（core_logic / sub_component）にあたるが、
 * V3 は移行していない。ただ素材の種別（work_parts.part_type）が残っていて、
 * 本番のデータはそこで割れている：
 *
 *   ito_原作ゲームデザイン   game_design   … 許諾の対象（コアロジック）
 *   ito_イラスト             illustration  … 追加の要素（サブコンポーネント）
 *
 * 種別が入っていない素材（part_type='other'）は名前で見る。どちらとも言えなければ
 * サブとして置く。コアは1件のはずなので、増やすより人に足してもらうほうが安全。
 */
export function roleOfPart(part: { partType?: string | null; part?: string | null }): "core" | "sub" {
  const type = String(part.partType ?? "").toLowerCase();
  if (type === "game_design") return "core";
  if (type && type !== "other" && type !== "unspecified") return "sub";
  // Original_Core_Logic は台帳の命名規則（旧「原作ゲームデザイン」）。
  return /Original_Core_Logic|ゲームデザイン|原作|コアロジック|core/i
    .test(String(part.part ?? "")) ? "core" : "sub";
}

/**
 * 構成要素（素材）の種。この条件書に載せる条件明細が指している素材を並べる。
 *
 * 原作には構成要素があり、許諾の対象そのものが コアロジック、追加の許諾料が
 * 発生するものが サブコンポーネント。加算型の適用料率は、この表に並ぶ料率の
 * 合算（コアの基本料率＋サブの追加料率）になる。
 *
 * 移行後のデータは「同じ素材に、取引形態のぶんだけ条件明細が並ぶ」形なので、
 * 素材でまとめれば行が立ち、形態で割れば料率の列になる。表はもう条件明細の
 * 中にある。
 *
 * 非加算型（サブライセンス）の料率はここに入れない。入れると加算型の合計に
 * 混ざって、5% + 50% = 55% のような紙が出る。
 */
export function materialSeeds(context: Data): Data[] {
  const picked = list(context.conditions);
  const assigned = assignDeals(picked);
  const addonIds = new Set(addonDeals(FIXED_DEALS).map((d) => Number(d.id)));
  // 権利元・根拠文書は作品の取得条件のほうが詳しい（契約番号を持っている）。
  const acquisitions = list(context.acquisitions);

  const groups = new Map<string, Data[]>();
  for (const condition of picked) {
    const key = partKeyOf(condition);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(condition);
  }

  const rows = [...groups.values()].map((group) => {
    const head = group[0];
    const source = acquisitions.find((a) => Number(a.id) === Number(head.id))
      ?? acquisitions.find((a) => a.partName && a.partName === head.work?.part);
    const rates: Data = {};
    // 非加算型の料率は合算に混ぜないよう別の置き場所に置く（紙の列に出すだけ）。
    const fixedRates: Data = {};
    for (const condition of group) {
      const dealId = assigned.get(Number(condition.id));
      if (dealId && addonIds.has(dealId)) rates[String(dealId)] = text(condition.ratePct ?? "");
      else if (dealId) fixedRates[String(dealId)] = text(condition.ratePct ?? "");
    }
    return {
      material_code: text(source?.conditionNo ?? head.conditionNo ?? ""),
      // 構成要素の名前は「原作名_何の要素か」。素材（パート）の名前は台帳の
      // 呼び名で、相手方には何を指すのか分からない（重複を見分けるのに残す）。
      name: componentName(head.work ?? {}, roleOfPart(head.work ?? {})),
      part_name: text(head.work?.part ?? ""),
      holder: text(head.counterparty?.name ?? ""),
      source_doc: text(source?.agreementNo ?? ""),
      region: joined(head.scopes?.region) || joined(source?.regions) || "全世界",
      language: joined(head.scopes?.language) || joined(source?.languages) || "全言語",
      // 構成上の役割。素材の種別から決める。人が直せる。
      role: roleOfPart(head.work ?? {}),
      rates,
      fixed_rates: fixedRates
    };
  });
  // 同じ種別のサブが2つあると同じ名前になる（どちらも「_イラスト・グラフィック等」）。
  // そのときだけ台帳の素材名を添えて見分ける。
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.name, (counts.get(row.name) ?? 0) + 1);
  return rows.map((row) => (counts.get(row.name)! > 1 && row.part_name
    ? { ...row, name: `${row.name}（${row.part_name}）` } : row));
}

/** オリジナルゲームデザイン一式の定義。コアロジックの行の下に出す。 */
export const CORE_DEFINITION =
  "オリジナルゲームデザインとは、本著作物を構成するゲームデザイン、イラスト、グラフィック、コンポーネント等の総称をいう。";

/** サブコンポーネントの名前に付ける「何の要素か」。素材の種別（work_parts.part_type）から。 */
const SUB_LABEL: Record<string, string> = {
  illustration: "イラスト・グラフィック等", design: "イラスト・グラフィック等",
  photo: "写真等", text: "テキスト等", music: "音楽等"
};

/**
 * 構成要素の紙の上の名前。原作名（作品が原作ならその名前）に、何の要素かを付ける。
 *   コアロジック      … ito_オリジナルゲームデザイン一式
 *   サブコンポーネント … ito_イラスト・グラフィック等
 * 種別が決まっていないサブは、台帳の素材名から原作名の接頭辞を外して使う。
 * 素材の指定が無ければ（作品まるごと）作品名だけ。
 */
export function componentName(
  work: { sourceTitle?: string | null; title?: string | null; part?: string | null; partType?: string | null },
  role: "core" | "sub"
): string {
  const base = text(work.sourceTitle || work.title || "").trim();
  const part = text(work.part ?? "").trim();
  const ownPart = base && part.startsWith(base) ? part.slice(base.length).replace(/^[_＿\s]+/, "") : part;
  const label = role === "core" ? "オリジナルゲームデザイン一式"
    : SUB_LABEL[String(work.partType ?? "").toLowerCase()] ?? ownPart;
  // 素材の指定が無い条件（作品まるごと）は、作品名だけにする。
  if (!label) return base;
  return base ? `${base}_${label}` : label;
}

/**
 * 画面の編集欄に渡す種。手入力があればそちらが勝つ（人が直したものを消さない）。
 *
 * サブライセンシーと特記事項は V3 のデータから導けないので空で始める。
 * 種が空でも欄は要る（本文がその表を差しているので、無いと出す手段が無い）。
 */
export function licenseTermsSeeds(context: Data): Record<string, Data[]> {
  return {
    v3_conds: dealSeeds(context),
    v3_lcs: materialSeeds(context),
    v3_sublicensees: [],
    v3_special_extras: inLieuSpecialExtras(context)
  };
}

/**
 * 特記事項の種（A-089）：初版分を発注書の報酬（初版利用許諾料）で払った構成要素があれば、
 * 「初版分は支払済み。本条件書の料率は第2版以降・電子に適用」の 1 文を作品ごとに置く。
 * 人が行を直していればそちらが勝つ（種は未編集のときだけ本文になる）。
 */
export function inLieuSpecialExtras(context: Data): Data[] {
  const paid = list(context.conditions).filter((c) => String(c.licenseFeeBasis ?? "") === "in_lieu");
  const byWork = new Map<string, Data>();
  for (const c of paid) {
    const key = String(c.work?.title ?? c.name ?? "");
    if (!byWork.has(key)) byWork.set(key, c);
  }
  return [...byWork.entries()].map(([title, c], i) => ({
    seId: String(i + 1),
    seText: `${title ? `${title}：` : ""}${inLieuPaidNote({ price: c.firstEditionPrice, copies: c.firstEditionCopies,
                                                           ratePct: c.firstEditionRatePct, exemptCopies: c.royaltyExemptFirstCopies })}`
  }));
}

// ---------------------------------------------------------------------------
// 本文の文脈（V2 buildIndividualLicenseV3Context の移植）
// ---------------------------------------------------------------------------

/**
 * 許諾範囲の文案。
 *
 * この文は、中身のほとんどが既にどこかにある。独占性は条件明細、地域と言語は
 * 許諾範囲、対象製品はこの書類の上の欄。人が打ち直すと、条件を直したときに
 * 文だけ古いまま残る（地域を足したのに範囲の文は前のまま、が起きる）。
 *
 * 組み立てた文を既定で入れておき、いつもと違うことを書くときだけ人が直す。
 * 直した文はそのまま残り、以後この組み立ては効かない（手入力が勝つ）。
 *
 * 材料が足りないとき（地域も言語も未指定）は文を作らない。空欄のほうが、
 * 中身の無い文が紙に載るより良い。
 */
export function licenseScopeSentence(context: Data, bound: Data = {}): string {
  const value = (...keys: string[]): string => {
    for (const key of keys) {
      const found = bound[key] ?? context[key];
      if (found != null && String(found).trim() !== "") return String(found).trim();
    }
    return "";
  };
  const region = value("v3_maxRegion", "許諾地域", "maxRegion");
  const language = value("v3_maxLanguage", "許諾言語", "maxLanguage");
  if (!region && !language) return "";

  const product = value("対象製品予定名", "productName");
  const exclusivity = value("独占性", "exclusivity");
  const terms = licenseTermParts(context, bound);

  const parts: string[] = [];
  parts.push(`本許諾の範囲は、${region || "全世界"}における${language || "全言語"}`
    + `${product ? `の${product}` : ""}とする。`);
  if (exclusivity) parts.push(`本許諾は${exclusivity}とする。`);
  parts.push(terms.term, terms.renewal, terms.report, terms.payment, terms.sublicense);
  return parts.join("");
}

/** 地域・言語の並びを比べるための鍵。区切り（・、,）と順序の違いは同じとみなす。 */
const scopeKey = (value: unknown): string =>
  text(value).split(/[・、,，\s]+/).filter(Boolean).sort().join("・");

/**
 * 報告と支払を1文で書く（V4 の書き方）。
 * 締日の翌月の期日（個人＝20日／法人＝末日）までに計算書を交付し、同日までに振り込む。
 * 期日は報告も支払も許諾者の種別だけで決まる。条件明細の支払条件（移行で一律の
 * 文字列が入っていることがある）では変えない。
 */
export function reportSentence(context: Data, bound: Data = {}): string {
  const condition = context.condition ?? {};
  const day = paymentDayOf(context, bound);
  const head = String(condition.statementTiming ?? "") === "event"
    ? `被許諾者は、対象製品の製造のつど、製造月の翌月${day}までに許諾料計算書を許諾者に交付する`
    : `被許諾者は、各計算期間の末日を締日とし、締日の翌月${day}までに許諾料計算書を許諾者に交付する`;
  return `${head}とともに、同日までに算定された許諾料を許諾者の指定する銀行口座へ振り込む方法により支払うものとする。`;
}

/** 報告日・支払日。許諾者が個人なら翌月20日、法人なら翌月末日。 */
export const paymentDayOf = (context: Data, bound: Data = {}): "20日" | "末日" =>
  licensorIsIndividual(context, bound) ? "20日" : "末日";

/**
 * 許諾者が個人か。条件書の「Licensor 種別」が先、無ければ取引先の種別。
 * どちらも無ければ法人として扱う（本文の licensorIsCorp と同じ既定）。
 */
export function licensorIsIndividual(context: Data, bound: Data = {}): boolean {
  const chosen = text(bound["許諾者種別"] ?? context["許諾者種別"] ?? "").trim();
  if (chosen) return chosen === "個人";
  return text(context.condition?.counterparty?.kind) === "individual";
}

/**
 * 許諾範囲の文のうち、条件明細から決まる部分（期間・更新・計算書・支払・再許諾）。
 * 条件書の本文は、これを1文にまとめず欄ごとに出す（地域・言語・独占性は
 * 別の欄にあるので、まとめた文を載せると同じことが2回書かれる）。
 */
export function licenseTermParts(context: Data, bound: Data = {}): Record<
  "term" | "renewal" | "report" | "payment" | "sublicense", string
> {
  const condition = context.condition ?? {};
  const out = { term: "", renewal: "", report: "", payment: "", sublicense: "" };
  // 許諾期間と更新。終了日・自動更新は条件明細にある（A-039）。書かないと
  // 「期間の定めなし」と読まれる。
  const start = text(bound["許諾開始日"] ?? context["許諾開始日"] ?? "").trim() || text(condition.termStart ?? "");
  const end = text(condition.termEnd ?? "");
  if (end) {
    out.term = `許諾期間は${start ? `${japanese(start)}から` : ""}${japanese(end)}までとする。`;
    if (condition.autoRenew === true) {
      const months = Number(condition.renewMonths ?? 12) || 12;
      const unit = months % 12 === 0 ? `${months / 12}年` : `${months}か月`;
      out.renewal = `期間満了の3か月前までにいずれの当事者からも書面による申出がないときは、同一条件で${unit}間更新され、以後も同様とする。`;
    }
  } else if (start) {
    out.term = `許諾期間は${japanese(start)}から期間の定めなしとする。`;
  }
  // 計算書と支払。計算書の時期（締めごと／製造ごと）は条件明細にある。
  // 期日は報告も支払も許諾者が個人か法人かだけで決まる（個人＝翌月20日、法人＝翌月末日）。
  const day = paymentDayOf(context, bound);
  const timing = String(condition.statementTiming ?? "");
  out.report = timing === "event"
    ? `被許諾者は、対象製品の製造のつど、製造月の翌月${day}までに許諾料計算書を許諾者に送付する。`
    : `被許諾者は、各計算期間の末日で締め、締め日の翌月${day}までに許諾料計算書を許諾者に送付する。`;
  out.payment = "被許諾者は、同日までに許諾料を許諾者の指定する口座に振り込んで支払う。";
  // 再許諾は「書いていない＝できない」と読まれる。条件明細で決まっているので、
  // どちらであっても書く。承諾の要否（A-033）で条文を分ける。
  const sublicensable = condition.sublicensable;
  if (sublicensable === true) {
    out.sublicense = condition.sublicenseConsent === "covered"
      ? "被許諾者は、本許諾の範囲内で第三者に再許諾することができる。"
      : "被許諾者は、許諾者の事前の書面による承諾を得て、第三者に再許諾することができる。";
  }
  if (sublicensable === false) out.sublicense = "被許諾者は、第三者に再許諾することができない。";
  return out;
}

/**
 * この書類に載せる条件明細が持っている許諾範囲。
 *
 * 上限の地域・言語は条件明細（condition_scopes）に既にある。人が思い出して
 * 打つものではない。条件を複数載せるときは、どれかに挙がっている範囲を
 * すべて並べる（載せた条件の合計がこの書類の範囲になる）。
 */
function scopeOfConditions(context: Data, type: "region" | "language"): string {
  const conditions = Array.isArray(context.conditions) ? context.conditions as Data[]
    : context.condition ? [context.condition as Data] : [];
  const labels: string[] = [];
  for (const condition of conditions) {
    for (const label of (condition?.scopes?.[type] ?? []) as string[]) {
      const value = String(label ?? "").trim();
      if (value && !labels.includes(value)) labels.push(value);
    }
  }
  return labels.join("、");
}

/**
 * ひな形ごとの文案。人が直せる（計算と違い、手入力が勝つ）。
 *
 * 地域・言語は条件明細から、許諾範囲の文はその地域・言語から組む。文は
 * 1回目の束縛で埋まった値（bound）を見るので、人が欄で地域を変えていれば
 * そちらで組み直る。
 */
export function licenseTermsSuggestions(context: Data, bound: Data = {}): Data {
  const out: Data = {};
  const region = scopeOfConditions(context, "region");
  const language = scopeOfConditions(context, "language");
  if (region) out.v3_maxRegion = region;
  if (language) out.v3_maxLanguage = language;
  const scope = licenseScopeSentence(context, { ...out, ...bound });
  if (scope) out.v3_scope = scope;
  return out;
}

export function licenseTermsPatch(context: Data, manual: Data = {}): Data {
  const seeds = licenseTermsSeeds(context);
  const all = list(manual.v3_conds).length ? list(manual.v3_conds) : seeds.v3_conds;
  // 載せない形態は表からも料率の列からも消す。値は消さないので、載せ直せば戻る。
  const deals = all.filter(dealInUse);
  // 事前承諾。前に保存した表（consent の無い行）は条件明細の種から、それも無ければ「要」。
  const consentOf = (deal: Data): DealConsent | null => !takesDealConsent(deal) ? null
    : readDealConsent(deal.consent)
      ?? readDealConsent(seeds.v3_conds.find((d: Data) => Number(d.id) === Number(deal.id))?.consent)
      ?? "required";
  // コアロジック（許諾の対象）を先に、サブコンポーネント（追加許諾料）を後に。
  // 紙の読み順がそうなっている。並べ替えだけで、行は落とさない。
  const materials = (list(manual.v3_lcs).length ? list(manual.v3_lcs) : seeds.v3_lcs)
    .slice()
    .sort((a, b) => (a.role === "sub" ? 1 : 0) - (b.role === "sub" ? 1 : 0));

  /** 加算型は構成要素の料率の合計、非加算型は実効料率。 */
  const appliedRate = (deal: Data): string => {
    if (!deal.addon) return percent(number(deal.fixedRate));
    const key = String(deal.id ?? "");
    let total = 0;
    let found = false;
    for (const material of materials) {
      const rates = material.rates && typeof material.rates === "object" ? material.rates as Data : {};
      const rate = number(rates[key]);
      if (rate !== null) { total += rate; found = true; }
    }
    return found ? percent(total) : "—";
  };

  const pick = (...keys: string[]): string => {
    for (const key of keys) {
      const value = manual[key] ?? context[key];
      if (value != null && String(value).trim() !== "") return String(value);
    }
    return "";
  };
  const formulaOf = (deal: Data): string => (/料率/.test(text(deal.basePrice)) ? text(deal.basePrice)
    : `${text(deal.basePrice) || "基準価格"} × 料率`);

  const conds = deals.map((deal, index) => ({
    condLabel: `条件${index + 1}`,
    condName: text(deal.name),
    basePrice: text(deal.basePrice),
    condType: deal.addon ? "【加算型】" : "【非加算型】",
    calcModel: CALC_MODEL_LABEL[text(deal.calc_type)] ?? "",
    condRegion: text(deal.reg),
    condLang: text(deal.lang),
    appliedRate: appliedRate(deal),
    quantity: text(deal.qty) || "1",
    ag: text(deal.ag) || "0",
    mg: text(deal.mg) || "0",
    currency: text(deal.cur) || "JPY",
    // 算定式の文。基準価格の欄に「料率」まで書いてあればそのまま使う。
    condFormula: formulaOf(deal),
    // 料率を数字で埋めた算定式（「上代（MSRP）× 数量 × 5%」）。料率が無ければ「料率」のまま。
    condFormulaRated: appliedRate(deal) === "—" ? formulaOf(deal)
      : formulaOf(deal).replace(/料率\s*$/, appliedRate(deal)),
    condNameEn: DEAL_NAME_EN[text(deal.name)] ?? "",
    // 狭い列の見出し用に2行へ分けた名前（「自社製造／自社販売」「権利許諾／（サブライセンス）」）。
    // 文字数で折り返すと「自社製造・自社販／売」のように語の途中で切れる。
    ...headLines(text(deal.name)),
    /** 取引モデルごとの独占性。条件明細に無ければ書類の独占性。 */
    condExclusivity: text(deal.excl) || pick("独占性", "exclusivity"),
    /** 許諾料の条に書く、その取引モデルが当たる場面。 */
    condDesc: DEAL_DESCRIPTION[text(deal.name)] ?? "",
    /** AG・MG は 0 なら紙に書かない（「AG 0 JPY」を並べない）。 */
    hasGuarantee: (number(deal.ag) ?? 0) > 0 || (number(deal.mg) ?? 0) > 0,
    /** 事前承諾（required / covered）。自社製造・自社販売は空。 */
    condConsent: consentOf(deal) ?? "",
    /** 許諾範囲の表の「事前承諾」欄。自社製造・自社販売は「—」。 */
    condConsentLabel: consentOf(deal) ? DEAL_CONSENT_LABEL[consentOf(deal)!] : "—"
  }));

  const addons = deals.map((deal, index) => ({ deal, index })).filter(({ deal }) => Boolean(deal.addon));
  const holders = new Set(materials.map((m) => text(m.holder).trim()).filter(Boolean));
  const showHolder = holders.size > 1;

  const contact = (...keys: string[]) =>
    keys.map((k) => manual[k]).filter((v) => v != null && String(v).trim() !== "").join(" ／ ");

  const calcBaseRows = list(manual.v3_calc_base_rows)
    .map((row) => ({ edition: text(row.edition), trigger: text(row.trigger), note: text(row.note) }))
    .filter((row) => row.edition || row.trigger || row.note);

  return {
    issueDate: pick("発行日", "issueDate"),
    contractNo: pick("契約書番号", "contractNo"),
    workId: pick("work_id", "台帳ID", "workId"),
    masterAgreement: pick("基本契約名", "masterAgreement"),
    licensorName: pick("Licensor_氏名会社名", "Licensor_名称", "licensorName"),
    licenseeName: pick("Licensee_氏名会社名", "Licensee_名称", "licenseeName"),
    startDate: pick("許諾開始日", "startDate"),
    licensorContact: contact("Licensor_担当者", "Licensor_電話", "Licensor_メール"),
    // 自社側の通知先。欄が空なら当社の担当者から組む（V1 と同じ連結形）。
    licenseeContact: pick("Licensee_連絡先", "licenseeContact")
      || [context.owner?.name, context.owner?.phone, context.owner?.email]
        .filter((v) => v != null && String(v).trim() !== "").join(" ／ "),
    productDefinition: pick("v3_productDefinition", "対象製品の定義", "productDefinition")
      || "被許諾者（Licensee）が本契約に基づき対象作品を利用して企画・開発・製造・販売するボードゲーム製品（以下「対象製品」という。）",
    productName: pick("対象製品予定名", "productName"),
    exclusivity: pick("独占性", "exclusivity"),
    maxRegion: pick("v3_maxRegion", "許諾地域", "maxRegion"),
    maxLanguage: pick("v3_maxLanguage", "許諾言語", "maxLanguage"),
    scope: pick("v3_scope", "許諾範囲", "scope"),
    /**
     * 許諾範囲の文を人が直したか。直していなければ、文の中身は許諾条件の各欄
     * （地域・言語・独占性・期間・支払・再許諾）と同じなので紙に載せない。
     * 直したときだけ、その文を「補足」として載せる（人の手入力を落とさない）。
     */
    scopeEdited: (() => {
      const written = pick("v3_scope", "許諾範囲", "scope").trim();
      return Boolean(written) && written !== licenseScopeSentence(context, manual);
    })(),
    ...(() => {
      const parts = licenseTermParts(context, manual);
      return {
        termText: parts.term + parts.renewal,
        reportText: parts.report + parts.payment,
        sublicenseText: parts.sublicense
      };
    })(),
    conds,
    addonConds: addons.map(({ deal, index }) => ({
      condLabel: conds[index].condLabel, condName: conds[index].condName, appliedRate: appliedRate(deal)
    })),
    /** 再許諾の取引モデル（非加算型）を載せているか。許諾内容に再許諾を書くかを決める。 */
    hasSublicense: deals.some((deal) => !deal.addon),
    /**
     * 取引モデルによって地域・言語が違うか。違うときだけ、許諾条件の
     * 「地域・言語」欄に取引モデルごとの内訳を出す（同じなら1行で足りる）。
     */
    /**
     * 再許諾の書き方。consent=許諾者の事前の書面承諾が要る / covered=範囲内なら要らない /
     * none=できない。条件明細で決まっていなければ、再許諾の取引モデルを載せていれば
     * 承諾が要る側（安全な側）で書き、載せていなければ書かない。
     */
    sublicenseMode: (() => {
      const condition = context.condition ?? {};
      if (condition.sublicensable === false) return "none";
      // 再許諾の取引モデルを載せていれば、その行の事前承諾で書く（先頭の条件の値で書くと、取引モデルごとの
      // 条件の設定とずれる）。
      const sub = deals.find((deal) => Number(deal.id) === 2);
      if (sub) return consentOf(sub) === "covered" ? "covered" : "consent";
      if (condition.sublicensable === true) return condition.sublicenseConsent === "covered" ? "covered" : "consent";
      return deals.some((deal) => !deal.addon) ? "consent" : "";
    })(),
    /**
     * 自社製造・他社販売（OEM）の書き方。consent=販売者ごとに事前の書面承諾 / covered=範囲内なら承諾不要（事前に通知）。
     * その取引モデルを載せていなければ空（条文を出さない）。
     */
    oemMode: (() => {
      const oem = deals.find((deal) => Number(deal.id) === 3);
      return !oem ? "" : consentOf(oem) === "covered" ? "covered" : "consent";
    })(),
    /** 許諾範囲の表に「事前承諾」の列を出すか（再許諾か他社販売を載せているとき）。 */
    showConsent: deals.some((deal) => takesDealConsent(deal)),
    /** 報告・支払の1文（V4）。期日は許諾者の種別で決まる。 */
    reportSentence: reportSentence(context, manual),
    scopeVaries: new Set(conds.map((c) => `${scopeKey(c.condRegion)}|${scopeKey(c.condLang)}`)).size > 1,
    showHolder,
    scopeColCount: 5 + (showHolder ? 1 : 0),
    rateColCount: 2 + addons.length,
    licensorIsCorp: pick("許諾者種別") !== "個人",
    lcs: materials.map((material) => {
      const rates = material.rates && typeof material.rates === "object" ? material.rates as Data : {};
      const source = text(material.source_doc).trim();
      return {
        lcId: text(material.material_code),
        lcName: text(material.name),
        lcHolder: text(material.holder),
        lcSourceDoc: !source || /^(この|本)条件書/.test(source) ? "本条件書（新規）" : source,
        lcRegion: text(material.region),
        lcLanguage: text(material.language),
        /** 構成上の役割。本文が出し分けるならこれを見る。 */
        lcRole: material.role === "sub" ? "サブコンポーネント" : "コアロジック",
        lcIsCore: material.role !== "sub",
        /** 構成要素の説明。コアロジックはオリジナルゲームデザインの定義。 */
        lcNote: material.role === "sub" ? "" : CORE_DEFINITION,
        addonRates: addons.map(({ deal }) => percent(number(rates[String(deal.id ?? "")]))),
        /**
         * 載せる取引形態すべての列（加算型も非加算型も）。出版等の条件書が
         * 紙・電子を列にしているのと同じ形で、構成要素1行に取引形態ぶんの料率が並ぶ。
         */
        dealRates: deals.map((deal) => {
          const map = deal.addon ? rates
            : (material.fixed_rates && typeof material.fixed_rates === "object" ? material.fixed_rates as Data : {});
          return percent(number(map[String(deal.id ?? "")]));
        })
      };
    }),
    calcBaseRows: calcBaseRows.length ? calcBaseRows
      : [{ edition: "初版", trigger: "発売日", note: "" }, { edition: "2版以降", trigger: "製造日", note: "" }],
    sublicensees: list(manual.v3_sublicensees),
    supervisor: pick("監修者", "supervisor"),
    specialExtras: list(manual.v3_special_extras),
    licensorAddress: pick("Licensor_住所", "licensorAddress"),
    licensorRep: pick("Licensor_代表者名", "licensorRep"),
    licenseeAddress: pick("Licensee_住所", "licenseeAddress"),
    licenseeRep: pick("Licensee_代表者名", "licenseeRep")
  };
}
