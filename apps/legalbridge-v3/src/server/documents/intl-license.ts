import type { TemplateVariable } from "./binding.js";
import type { Warning } from "./preflight.js";

/**
 * 海外翻訳出版ライセンス（当社＝ライセンサー、海外の出版社＝ライセンシー。OUT）の 3 文書。
 *
 *   intl_license_master   … ライセンス契約書（基本契約。英文正本＋和文参考訳）。採番 LIC
 *   intl_license_addendum … 作品追加覚書（別紙A。作品ごとの販売定価・印税率・最低保証部数・初刷定額）。採番 LWA
 *   intl_license_invoice  … 請求書（別紙A-1。初刷定額その他の許諾料）。採番 LIV
 *
 * ARC-LIC-2026-9002（韓国の TRPG 出版社との契約 v23）を下敷きに、取引に固有の値を項目に出したもの。
 *   ・許諾言語・地域・通貨・印税率・最低保証部数・期間・報告期間・源泉税率・紛争解決は項目
 *   ・相手方の所在国を選ぶと、国名・個人情報保護法令・仲裁機関・通貨・条約税率の既定が入る（手で直せる）
 *   ・販売促進ツール・クラウドファンディング・既存契約の承継（第16条第4項以下・別表1）・電子版はオン・オフ
 *     （オフにすると、条項・許諾料の号・存続条項の一覧・基本条件の行から外れ、号と項の番号は詰める）
 *
 * 各文書は単独でも出せる（基本契約が台帳に無くても、覚書は基本契約の番号と日付を手で入れれば出せる。
 * 請求書は行を手で入れれば出せる）。台帳にあれば既定値を台帳（intl_license_terms・intl_license_works）から引く。
 * 決定のときの台帳への格納は intl-license-store.ts。
 *
 * 本文は infra/v3/templates/intl_license_{master,addendum,invoice}.html。1 通の中に英文と和文の両方を持ち、
 * 「出力する言語」で出し分ける（既定は英文正本のあとに和文参考訳を綴じる。番号は 1 つ）。
 */
export const INTL_LICENSE_MASTER_KEY = "intl_license_master";
export const INTL_LICENSE_ADDENDUM_KEY = "intl_license_addendum";
export const INTL_LICENSE_INVOICE_KEY = "intl_license_invoice";
export const INTL_LICENSE_KEYS = [INTL_LICENSE_MASTER_KEY, INTL_LICENSE_ADDENDUM_KEY, INTL_LICENSE_INVOICE_KEY] as const;
export type IntlLicenseKey = typeof INTL_LICENSE_KEYS[number];
export const isIntlLicenseTemplate = (key: string): key is IntlLicenseKey => (INTL_LICENSE_KEYS as readonly string[]).includes(key);
export const isIntlLicenseMaster = (key: string): boolean => key === INTL_LICENSE_MASTER_KEY;
export const isIntlLicenseAddendum = (key: string): boolean => key === INTL_LICENSE_ADDENDUM_KEY;
export const isIntlLicenseInvoice = (key: string): boolean => key === INTL_LICENSE_INVOICE_KEY;

/** 明細（表）の欄。別表1 の既存契約／覚書の許諾作品／請求書の品目。 */
export const ILM_LEGACY_FIELD = "ilm_legacy";
export const ILA_WORKS_FIELD = "ila_works";
export const ILI_ITEMS_FIELD = "ili_items";

/** 契約の記録に付ける名前（agreements.title）。 */
export const INTL_LICENSE_MASTER_TITLE = "ライセンス契約書（海外翻訳出版）";

type Data = Record<string, any>;
type Row = Record<string, unknown>;

// ------------------------------------------------------------------ 既定の表

export const OUTPUT_BOTH = "英文正本＋和文参考訳";
export const OUTPUT_EN = "英文のみ";
export const OUTPUT_JA = "和文参考訳のみ";
const ON = "含める";
const OFF = "含めない";
const OTHER = "その他（手入力）";

export interface LanguagePreset { ja: string; en: string }
export const LANGUAGES: LanguagePreset[] = [
  { ja: "韓国語", en: "Korean" }, { ja: "英語", en: "English" },
  { ja: "繁体字中国語", en: "Traditional Chinese" }, { ja: "簡体字中国語", en: "Simplified Chinese" },
  { ja: "フランス語", en: "French" }, { ja: "ドイツ語", en: "German" }, { ja: "スペイン語", en: "Spanish" },
  { ja: "イタリア語", en: "Italian" }, { ja: "ポルトガル語", en: "Portuguese" }, { ja: "タイ語", en: "Thai" },
  { ja: "ベトナム語", en: "Vietnamese" }, { ja: "インドネシア語", en: "Indonesian" }, { ja: "ポーランド語", en: "Polish" }
];

export interface ArbitrationPreset { key: string; label: string; en: string; seatEn: string; ja: string; seatJa: string; shortEn: string; shortJa: string }
export const ARBITRATIONS: ArbitrationPreset[] = [
  { key: "KCAB", label: "KCAB INTERNATIONAL（ソウル）",
    en: "KCAB INTERNATIONAL (the international arbitration division of the Korean Commercial Arbitration Board) under the KCAB International Arbitration Rules",
    seatEn: "Seoul, Republic of Korea", shortEn: "KCAB INTERNATIONAL (Seoul)",
    ja: "KCAB INTERNATIONAL（大韓商事仲裁院の国際仲裁部門）が KCAB 国際仲裁規則に従い管理し", seatJa: "大韓民国ソウル", shortJa: "KCAB INTERNATIONAL（ソウル）" },
  { key: "SIAC", label: "SIAC（シンガポール）",
    en: "the Singapore International Arbitration Centre under the Arbitration Rules of the Singapore International Arbitration Centre",
    seatEn: "Singapore", shortEn: "SIAC (Singapore)",
    ja: "シンガポール国際仲裁センターがその仲裁規則に従い管理し", seatJa: "シンガポール", shortJa: "SIAC（シンガポール）" },
  { key: "HKIAC", label: "HKIAC（香港）",
    en: "the Hong Kong International Arbitration Centre under the HKIAC Administered Arbitration Rules",
    seatEn: "Hong Kong", shortEn: "HKIAC (Hong Kong)",
    ja: "香港国際仲裁センターが HKIAC 機関仲裁規則に従い管理し", seatJa: "香港", shortJa: "HKIAC（香港）" },
  { key: "ICDR", label: "ICDR（ニューヨーク）",
    en: "the International Centre for Dispute Resolution under its International Arbitration Rules",
    seatEn: "New York, New York, United States of America", shortEn: "ICDR (New York)",
    ja: "国際紛争解決センター（ICDR）がその国際仲裁規則に従い管理し", seatJa: "米国ニューヨーク", shortJa: "ICDR（ニューヨーク）" },
  { key: "LCIA", label: "LCIA（ロンドン）",
    en: "the London Court of International Arbitration under the LCIA Arbitration Rules",
    seatEn: "London, United Kingdom", shortEn: "LCIA (London)",
    ja: "ロンドン国際仲裁裁判所がその仲裁規則に従い管理し", seatJa: "英国ロンドン", shortJa: "LCIA（ロンドン）" },
  { key: "ICC", label: "ICC（パリ）",
    en: "the International Court of Arbitration of the International Chamber of Commerce under the ICC Rules of Arbitration",
    seatEn: "Paris, France", shortEn: "ICC (Paris)",
    ja: "国際商業会議所国際仲裁裁判所が ICC 仲裁規則に従い管理し", seatJa: "フランス国パリ", shortJa: "ICC（パリ）" }
];

/** 決まらない値の空欄。紙では [●] で出し、警告で入力を促す。 */
export const BLANK = "[●]";
const ARBITRATION_BLANK: ArbitrationPreset = { key: "", label: "", en: BLANK, seatEn: BLANK, ja: `${BLANK}が管理し`, seatJa: BLANK, shortEn: BLANK, shortJa: BLANK };

const GDPR_EN = "Regulation (EU) 2016/679 (the General Data Protection Regulation)";
const GDPR_JA = "EU 一般データ保護規則（GDPR）";
export interface CountryPreset {
  ja: string; en: string; currency: string; arbitration: string;
  /** 著作権の使用料に対する租税条約上の源泉税率（%）の既定。最新の条約で確かめる（画面で警告を出す）。 */
  treatyPct: number | null;
  dataLawEn: string; dataLawJa: string;
}
export const COUNTRIES: CountryPreset[] = [
  { ja: "大韓民国", en: "the Republic of Korea", currency: "KRW", arbitration: "KCAB", treatyPct: 10,
    dataLawEn: "the Personal Information Protection Act of the Republic of Korea", dataLawJa: "大韓民国の個人情報保護法" },
  { ja: "台湾", en: "Taiwan", currency: "TWD", arbitration: "SIAC", treatyPct: 10,
    dataLawEn: "the Personal Data Protection Act of Taiwan", dataLawJa: "台湾の個人資料保護法" },
  { ja: "中華人民共和国", en: "the People's Republic of China", currency: "CNY", arbitration: "HKIAC", treatyPct: 10,
    dataLawEn: "the Personal Information Protection Law of the People's Republic of China", dataLawJa: "中華人民共和国個人情報保護法" },
  { ja: "香港", en: "Hong Kong", currency: "HKD", arbitration: "HKIAC", treatyPct: 5,
    dataLawEn: "the Personal Data (Privacy) Ordinance of Hong Kong", dataLawJa: "香港の個人資料（私隠）条例" },
  { ja: "アメリカ合衆国", en: "the United States of America", currency: "USD", arbitration: "ICDR", treatyPct: 0,
    dataLawEn: "the applicable federal and state privacy laws of the United States of America", dataLawJa: "米国の連邦法及び州法上の個人情報保護法令" },
  { ja: "イギリス", en: "the United Kingdom", currency: "GBP", arbitration: "LCIA", treatyPct: 0,
    dataLawEn: "the UK General Data Protection Regulation and the Data Protection Act 2018", dataLawJa: "英国一般データ保護規則及び 2018 年データ保護法" },
  { ja: "フランス", en: "France", currency: "EUR", arbitration: "ICC", treatyPct: 0, dataLawEn: GDPR_EN, dataLawJa: GDPR_JA },
  { ja: "ドイツ", en: "Germany", currency: "EUR", arbitration: "ICC", treatyPct: 0, dataLawEn: GDPR_EN, dataLawJa: GDPR_JA },
  { ja: "スペイン", en: "Spain", currency: "EUR", arbitration: "ICC", treatyPct: 10, dataLawEn: GDPR_EN, dataLawJa: GDPR_JA },
  { ja: "イタリア", en: "Italy", currency: "EUR", arbitration: "ICC", treatyPct: 10, dataLawEn: GDPR_EN, dataLawJa: GDPR_JA }
];

export interface CurrencyPreset { code: string; en: string; ja: string; digits: number }
export const CURRENCIES: CurrencyPreset[] = [
  { code: "KRW", en: "Korean Won", ja: "韓国ウォン", digits: 0 },
  { code: "USD", en: "United States Dollars", ja: "米ドル", digits: 2 },
  { code: "EUR", en: "Euro", ja: "ユーロ", digits: 2 },
  { code: "TWD", en: "New Taiwan Dollars", ja: "新台湾ドル", digits: 0 },
  { code: "CNY", en: "Chinese Yuan", ja: "人民元", digits: 2 },
  { code: "HKD", en: "Hong Kong Dollars", ja: "香港ドル", digits: 2 },
  { code: "GBP", en: "Pounds Sterling", ja: "英ポンド", digits: 2 },
  { code: "JPY", en: "Japanese Yen", ja: "日本円", digits: 0 }
];
const currencyOption = (c: CurrencyPreset) => `${c.code}（${c.ja}）`;

export const DISPUTE_CROSS = "仲裁（申立人の相手方の所在地の機関）";
export const DISPUTE_JCAA = "仲裁（JCAA・東京）";
export const DISPUTE_COURT = "東京地方裁判所の専属的合意管轄";
export const TERRITORY_WORLD = "全世界（許諾言語版に限る）";
export const TERRITORY_COUNTRY = "相手方の所在国";
export const REPORT_HALF = "半期（6月30日・12月31日締め）";
export const REPORT_QUARTER = "四半期（3・6・9・12月末締め）";
/** 支払通貨は日本円か米ドルに限る。算定通貨と違えば、ライセンシーが送金時に両替して送る。 */
export const PAY_JPY = "日本円（JPY）";
export const PAY_USD = "米ドル（USD）";
export const PAY_CURRENCIES = [PAY_JPY, PAY_USD];
export type PayCurrency = "JPY" | "USD";
/** 換算レートの既定：報告期間の末日（初刷定額は請求日）に公表された三菱UFJ銀行の TTM。 */
export const FX_SOURCE_EN = "the telegraphic transfer middle rate (TTM) published by MUFG Bank, Ltd.";
export const FX_SOURCE_JA = "株式会社三菱UFJ銀行が公表する対顧客電信売買相場の仲値（TTM）";
/** 欄・台帳の値を JPY／USD に寄せる（それ以外は JPY）。 */
export const payCurrencyOf = (v: unknown): PayCurrency => (/USD|米ドル|ドル/.test(String(v ?? "")) ? "USD" : "JPY");

export const INTL_DEFAULTS = {
  categoryEn: "Publications", categoryJa: "出版物",
  termYears: "3", renewal: "1年", noticeMonths: "3", publishYears: "2", sellOffMonths: "6",
  printRate: "7", digitalRate: "7", mgCopies: "1000", firstFeeDays: "30",
  reportDeadlineMonths: "1", payDays: "7", interestPct: "6", auditPct: "5", freeCopies: "5",
  promoInitialRate: "7", promoAdditionalRate: "6", cfRate: "10", cfWindowYears: "1", cfPublishMonths: "12",
  materialsEn: "three (3) copies of the Japanese edition, the cover illustration data and the text and layout data (InDesign format)",
  materialsJa: "日本語版 3 部、カバーイラストデータ並びに本文及びレイアウトデータ（InDesign 形式）",
  invoiceDueDays: "30"
} as const;

// ------------------------------------------------------------------ 項目

/** 項目の名前（manual_inputs のキー）。打ち間違えないように 1 か所に置く。 */
export const F = {
  docNo: "書類番号", signDate: "締結日", issueDate: "発行日", dueDate: "支払期限", output: "出力する言語",
  categoryEn: "出版物の種類（英語）", categoryJa: "出版物の種類（日本語）",
  lorNameEn: "ライセンサー名称（英語）", lorNameJa: "ライセンサー名称（日本語）",
  lorAddrEn: "ライセンサー住所（英語）", lorAddrJa: "ライセンサー住所（日本語）",
  lorRepEn: "ライセンサー代表者（英語）", lorRepJa: "ライセンサー代表者（日本語）",
  lorContactEn: "ライセンサー通知先（英語）", lorContactJa: "ライセンサー通知先（日本語）",
  lorCopyReports: "報告書の写しの宛先", lorCopyLegal: "変更・作品追加の写しの宛先",
  lorPhone: "ライセンサー電話・FAX", lorCorpNo: "ライセンサー法人番号",
  leeKind: "ライセンシーの種別", leeName: "ライセンシー名称（英語表記）", leeTrade: "ライセンシー屋号",
  leeRegNo: "ライセンシー登録番号", leeCountry: "ライセンシーの所在国",
  leeCountryEn: "所在国（手入力・英語）", leeCountryJa: "所在国（手入力・日本語）",
  leeDataLawEn: "相手国の個人情報保護法令（英語）", leeDataLawJa: "相手国の個人情報保護法令（日本語）",
  leeAddr: "ライセンシー住所（英語表記）", leeRep: "ライセンシー代表者", leeContact: "ライセンシー通知先",
  language: "許諾言語", languageEn: "許諾言語（手入力・英語）", languageJa: "許諾言語（手入力・日本語）",
  exclusive: "独占", digital: "電子版", territory: "許諾地域", territoryEn: "許諾地域（手入力・英語）", territoryJa: "許諾地域（手入力・日本語）",
  termYears: "許諾期間（年）", renewal: "自動更新", noticeMonths: "不更新の通知期限（か月前）",
  publishYears: "出版義務の期限（年）", sellOffMonths: "在庫の販売期間（か月）",
  currency: "通貨", printRate: "紙版印税率（%）", digitalRate: "電子版印税率（%）", mgCopies: "最低保証部数",
  firstFeeDays: "初刷定額の支払期限（日）", reportCycle: "報告期間", reportDeadlineMonths: "報告期限（期末からか月）",
  payDays: "支払期限（報告後の日数）", interestPct: "遅延損害金（年%）", auditPct: "監査で費用負担が移る過少払い（%）",
  freeCopies: "見本の部数", materialsEn: "提供する素材（英語）", materialsJa: "提供する素材（日本語）",
  bankEn: "受取口座（英語）", bankJa: "受取口座（日本語）", remit: "支払通貨",
  fxSourceEn: "換算レートの公表元（英語）", fxSourceJa: "換算レートの公表元（日本語）", fxRate: "換算レート",
  withholdingPct: "源泉税率（%）",
  pdfExchange: "署名済み PDF の交換で締結", signedOn: "作品追加覚書の締結完了日", dispute: "紛争解決", localCourt: "相手国の裁判所での金銭請求", arbitration: "相手国の仲裁機関", arbitrationEn: "仲裁機関と規則（手入力・英語）",
  arbitrationSeatEn: "仲裁地（手入力・英語）", arbitrationJa: "仲裁機関と規則（手入力・日本語）", arbitrationSeatJa: "仲裁地（手入力・日本語）",
  promo: "販売促進ツール", promoInitialRate: "販促ツール 初回生産の料率（%）", promoAdditionalRate: "販促ツール 追加生産の料率（%）",
  crowdfunding: "クラウドファンディング", cfRate: "クラウドファンディング 拠出金の料率（%）",
  cfWindowYears: "募集の期限（追加日から年）", cfPublishMonths: "募集終了から出版までの期限（か月）",
  legacy: "既存契約の承継", legacyCutoff: "既存契約で精算済みの販売の締め日",
  priorDealingsEn: "締結前の経緯の特記（英語）", priorDealingsJa: "締結前の経緯の特記（日本語）",
  legacyNoteEn: "別表1 の注記（英語）", legacyNoteJa: "別表1 の注記（日本語）",
  specialEn: "特約（英語）", specialJa: "特約（日本語）",
  masterNo: "基本契約の番号", masterDate: "基本契約の締結日",
  invoiceAddendumNo: "対象の作品追加覚書の番号", subjectEn: "件名（英語）", subjectJa: "件名（日本語）",
  billToAttn: "請求先 担当者", billToEmail: "請求先 メール", staffEn: "請求元 担当者（英語）", staffJa: "請求元 担当者（日本語）",
  withholdingMode: "源泉税の扱い", remarksEn: "備考（英語）", remarksJa: "備考（日本語）"
} as const;

const opt = (name: string, label: string, group: string, options: string[], def: string, helpText?: string): TemplateVariable =>
  ({ name, label, type: "select", group, options, default: def, noGuess: true, ...(helpText ? { helpText } : {}) });
const txt = (name: string, label: string, group: string, extra: Partial<TemplateVariable> = {}): TemplateVariable =>
  ({ name, label, group, noGuess: true, ...extra });

const G = {
  base: "I. 基本情報", lor: "II. ライセンサー（当社）", lee: "III. ライセンシー（相手方）",
  scope: "IV. 許諾の範囲", term: "V. 期間", fee: "VI. 許諾料・報告・支払", tax: "VII. 税・紛争解決",
  options: "VIII. オプション条項", legacy: "IX. 既存契約の承継（別表1）", special: "X. 特約"
};

const outputVar = opt(F.output, "出力する言語", G.base, [OUTPUT_BOTH, OUTPUT_EN, OUTPUT_JA], OUTPUT_BOTH,
  "英文が正本。既定は英文のあとに和文参考訳を同じ番号で綴じる");

const LICENSOR_VARIABLES = (withNotice: boolean): TemplateVariable[] => [
  { name: F.lorNameEn, label: "ライセンサー 名称（英語）", group: G.lor, required: true, from: "company.nameEn",
    helpText: "自社設定の英語表記" },
  { name: F.lorNameJa, label: "ライセンサー 名称（日本語）", group: G.lor, from: "company.name" },
  { name: F.lorAddrEn, label: "ライセンサー 住所（英語）", type: "textarea", group: G.lor, from: "company.addressEn" },
  { name: F.lorAddrJa, label: "ライセンサー 住所（日本語）", type: "textarea", group: G.lor, from: "company.address" },
  { name: F.lorRepEn, label: "ライセンサー 代表者（英語）", group: G.lor, from: "company.repEn",
    helpText: "例：Representative Director Taro Yamada" },
  { name: F.lorRepJa, label: "ライセンサー 代表者（日本語）", group: G.lor, from: "company.rep" },
  ...(withNotice ? [
    txt(F.lorContactEn, "ライセンサー 通知先（英語）", G.lor, { helpText: "空なら文書の担当者（英語表記・メール・電話）" }),
    txt(F.lorContactJa, "ライセンサー 通知先（日本語）", G.lor, { helpText: "空なら文書の担当者（部署・氏名・メール・電話）" }),
    txt(F.lorCopyReports, "報告書・支払明細の写しの宛先（メール）", G.lor, { helpText: "例：keiri@example.co.jp。空なら写しの定めを置かない" }),
    txt(F.lorCopyLegal, "契約の変更・作品追加の写しの宛先（メール）", G.lor, { helpText: "例：legal@example.co.jp。空なら写しの定めを置かない" })
  ] : [])
];

const LICENSEE_VARIABLES = (withNotice: boolean): TemplateVariable[] => [
  opt(F.leeKind, "ライセンシー 種別", G.lee, ["", "法人", "個人事業者"], "",
    "空なら取引先の種別（個人なら個人事業者）。個人事業者は屋号つきの書き方になり、第19条に相続・事業譲渡の定めが入る"),
  { name: F.leeName, label: "ライセンシー 名称・氏名（英語表記）", group: G.lee, required: true, from: "condition.counterparty.name",
    helpText: "法人は会社名（例：Example Publishing Co., Ltd.）、個人事業者は本人の氏名（例：Alex Smith）" },
  txt(F.leeTrade, "ライセンシー 屋号（個人事業者）", G.lee, { helpText: "例：Example Books。本文は「Alex Smith d/b/a Example Books」「Example Books こと Alex Smith」" }),
  { name: F.leeRegNo, label: "ライセンシー 登録番号", group: G.lee, noGuess: true, helpText: "事業者・法人の登録番号（相手国の税務・商業登記の番号）。空なら書かない" },
  opt(F.leeCountry, "ライセンシー 所在国", G.lee, ["", ...COUNTRIES.map((c) => c.ja), OTHER], "",
    "空なら取引先の居住国。国を選ぶと、国名・個人情報保護法令・仲裁機関・通貨・源泉税率の既定が入る"),
  txt(F.leeCountryEn, "所在国（英語。例：the Republic of Singapore）", G.lee),
  txt(F.leeCountryJa, "所在国（日本語）", G.lee),
  txt(F.leeDataLawEn, "相手国の個人情報保護法令（英語）", G.lee, { helpText: "空なら所在国の既定" }),
  txt(F.leeDataLawJa, "相手国の個人情報保護法令（日本語）", G.lee, { helpText: "空なら所在国の既定" }),
  { name: F.leeAddr, label: "ライセンシー 住所（英語表記）", type: "textarea", group: G.lee, required: true, from: "condition.counterparty.address" },
  txt(F.leeRep, "ライセンシー 代表者（法人）", G.lee, { helpText: "例：CEO Alex Smith。個人事業者は空のまま" }),
  ...(withNotice ? [txt(F.leeContact, "ライセンシー 通知先", G.lee, { helpText: "空なら取引先の主担当（氏名 ／ メール）" })] : [])
];

const languageOptions = ["", ...LANGUAGES.map((l) => l.ja), OTHER];

export const INTL_LICENSE_MASTER_VARIABLES: TemplateVariable[] = [
  { name: F.docNo, label: "書類番号", group: G.base, dbField: "auto.docNumber", noGuess: true },
  { name: F.signDate, label: "締結日（効力発生日）", type: "date", group: G.base, required: true, dbField: "auto.today", noGuess: true },
  outputVar,
  txt(F.categoryEn, "出版物の種類（英語・副題）", G.base, { default: INTL_DEFAULTS.categoryEn,
    helpText: "副題「(言語)-Language Editions of ◯◯」の◯◯。例：Tabletop Role-Playing Game Publications／Picture Books" }),
  txt(F.categoryJa, "出版物の種類（日本語・副題）", G.base, { default: INTL_DEFAULTS.categoryJa, helpText: "例：テーブルトーク RPG 出版物／絵本" }),
  ...LICENSOR_VARIABLES(true),
  ...LICENSEE_VARIABLES(true),

  opt(F.language, "許諾言語", G.scope, languageOptions, "", "必ず選ぶ（空なら紙は [●]）"),
  txt(F.languageEn, "許諾言語（手入力・英語）", G.scope),
  txt(F.languageJa, "許諾言語（手入力・日本語）", G.scope),
  opt(F.exclusive, "独占", G.scope, ["独占（許諾言語について）", "非独占"], "独占（許諾言語について）"),
  opt(F.digital, "電子版（電子書籍。PDF その他の電子的形式を含む）", G.scope, [ON, OFF], ON, "含めないと紙版だけの許諾（電子版の許諾料・配信停止の定めも外れる）"),
  opt(F.territory, "許諾地域（既定）", G.scope, [TERRITORY_WORLD, TERRITORY_COUNTRY, OTHER], TERRITORY_WORLD,
    "作品追加覚書で作品ごとに変えられる"),
  txt(F.territoryEn, "許諾地域（手入力・英語）", G.scope),
  txt(F.territoryJa, "許諾地域（手入力・日本語）", G.scope),
  txt(F.materialsEn, "提供する素材（英語。第4条）", G.scope, { type: "textarea", default: INTL_DEFAULTS.materialsEn }),
  txt(F.materialsJa, "提供する素材（日本語。第4条）", G.scope, { type: "textarea", default: INTL_DEFAULTS.materialsJa }),

  opt(F.termYears, "許諾期間（追加日から・年）", G.term, ["1", "2", "3", "4", "5"], INTL_DEFAULTS.termYears),
  opt(F.renewal, "自動更新", G.term, ["1年", "2年", "3年", "自動更新しない"], INTL_DEFAULTS.renewal),
  opt(F.noticeMonths, "不更新の通知期限（満了の◯か月前）", G.term, ["1", "2", "3", "6"], INTL_DEFAULTS.noticeMonths),
  opt(F.publishYears, "出版義務の期限（追加日から・年）", G.term, ["1", "2", "3"], INTL_DEFAULTS.publishYears),
  opt(F.sellOffMonths, "満了後の在庫の販売期間（か月）", G.term, ["3", "6", "12"], INTL_DEFAULTS.sellOffMonths),

  opt(F.currency, "算定通貨（販売定価・許諾料の計算・報告）", G.fee, ["", ...CURRENCIES.map(currencyOption)], "", "空なら所在国の通貨（プリセットの国のみ。それ以外は選ぶ）。支払は下の支払通貨"),
  txt(F.printRate, "紙版印税率（%・既定）", G.fee, { default: INTL_DEFAULTS.printRate, helpText: "作品追加覚書の既定。覚書で作品ごとに変えられる" }),
  txt(F.digitalRate, "電子版印税率（%・既定）", G.fee, { default: INTL_DEFAULTS.digitalRate }),
  txt(F.mgCopies, "最低保証部数（既定）", G.fee, { default: INTL_DEFAULTS.mgCopies, helpText: "初刷定額＝販売定価×紙版印税率×最低保証部数" }),
  txt(F.firstFeeDays, "初刷定額の支払期限（追加日から日数）", G.fee, { default: INTL_DEFAULTS.firstFeeDays }),
  opt(F.reportCycle, "報告期間", G.fee, [REPORT_HALF, REPORT_QUARTER], REPORT_HALF),
  opt(F.reportDeadlineMonths, "報告期限（期末から◯か月以内）", G.fee, ["1", "2"], INTL_DEFAULTS.reportDeadlineMonths),
  txt(F.payDays, "支払期限（報告書の提出から日数）", G.fee, { default: INTL_DEFAULTS.payDays }),
  txt(F.interestPct, "遅延損害金（年%）", G.fee, { default: INTL_DEFAULTS.interestPct }),
  txt(F.auditPct, "監査費用が移る過少払い（%超）", G.fee, { default: INTL_DEFAULTS.auditPct }),
  txt(F.freeCopies, "出版時の見本（部）", G.fee, { default: INTL_DEFAULTS.freeCopies }),
  opt(F.remit, "支払通貨", G.fee, PAY_CURRENCIES, PAY_JPY,
    "日本円か米ドルのみ。算定通貨と違えば、報告期間の末日（初刷定額は請求日）の公表レートで換算した額を支払額とする（両替の費用はライセンシー負担）"),
  txt(F.fxSourceEn, "換算レートの公表元（英語）", G.fee, { default: FX_SOURCE_EN, helpText: "既定は三菱UFJ銀行の TTM。米ドル払いで算定通貨が円以外なら円を介したクロスレート" }),
  txt(F.fxSourceJa, "換算レートの公表元（日本語）", G.fee, { default: FX_SOURCE_JA }),
  txt(F.bankEn, "受取口座（英語）", G.fee, { type: "textarea", required: true,
    helpText: "例：MUFG Bank, Ltd. / Kanda-Ekimae Branch (010) / Account No. 0964874 / SWIFT: BOTKJPJT / Account name: Arclight Inc." }),
  txt(F.bankJa, "受取口座（日本語）", G.fee, { type: "textarea", helpText: "空なら英語と同じ" }),

  txt(F.withholdingPct, "源泉税率（%。租税条約上の税率）", G.tax, {
    helpText: "空なら取引先の条約税率、それも無ければ所在国の既定。最新の租税条約で必ず確かめる。0 なら源泉なしの書き方になる" }),
  opt(F.dispute, "紛争解決", G.tax, [DISPUTE_CROSS, DISPUTE_JCAA, DISPUTE_COURT], DISPUTE_CROSS,
    "申立人の相手方の所在地＝当社が申し立てるときは相手国の機関、相手方が申し立てるときは JCAA（東京）。裁判管轄は外国での執行が難しいことがある"),
  opt(F.localCourt, "相手国の裁判所での金銭請求", G.tax, [ON, OFF], ON,
    "仲裁を原則としつつ、未払金の回収はライセンサーの選択で相手方の所在国の裁判所にも訴えられる（第14条第9項）。日本の判決や仲裁判断の執行が難しい国で使う"),
  opt(F.arbitration, "相手国の仲裁機関", G.tax, ["", ...ARBITRATIONS.map((a) => a.label), OTHER], "", "空なら所在国の既定"),
  txt(F.arbitrationEn, "仲裁機関と規則（手入力・英語）", G.tax, { helpText: "例：the Singapore International Arbitration Centre under …" }),
  txt(F.arbitrationSeatEn, "仲裁地（手入力・英語）", G.tax),
  txt(F.arbitrationJa, "仲裁機関と規則（手入力・日本語）", G.tax, { helpText: "「…がその規則に従い管理し」の形" }),
  txt(F.arbitrationSeatJa, "仲裁地（手入力・日本語）", G.tax),

  opt(F.promo, "販売促進ツール（ポスター・栞等の販促物・付随商品）", G.options, [ON, OFF], OFF, "含めると許諾料の号（販促ツール）と承認の定めが入る"),
  txt(F.promoInitialRate, "販促ツール 初回生産の料率（%）", G.options, { default: INTL_DEFAULTS.promoInitialRate }),
  txt(F.promoAdditionalRate, "販促ツール 追加生産の料率（%）", G.options, { default: INTL_DEFAULTS.promoAdditionalRate }),
  opt(F.crowdfunding, "クラウドファンディング", G.options, [ON, OFF], OFF,
    "含めると、募集の事前承認・発送・返金・記録の義務、拠出金と未刊行の許諾料、是正・停止・解除の定めが入る"),
  txt(F.cfRate, "拠出金・未刊行の許諾料の料率（%）", G.options, { default: INTL_DEFAULTS.cfRate }),
  opt(F.cfWindowYears, "募集の期限（追加日から・年）", G.options, ["1", "2"], INTL_DEFAULTS.cfWindowYears),
  opt(F.cfPublishMonths, "募集終了から出版・発送までの期限（か月）", G.options, ["6", "12", "18"], INTL_DEFAULTS.cfPublishMonths),
  txt(F.priorDealingsEn, "締結前の経緯の特記（英語。第16条第1項）", G.options, { type: "textarea",
    helpText: "例：including documents signed by Licensee and sent to Licensor in November 2024。空なら一般的な文だけ" }),
  txt(F.priorDealingsJa, "締結前の経緯の特記（日本語）", G.options, { type: "textarea", helpText: "例：2024 年 11 月にライセンシーが署名しライセンサーに送付した書類を含む" }),

  opt(F.legacy, "既存契約の承継（第16条第4項以下・別表1）", G.legacy, [OFF, ON], OFF,
    "相手方と旧来の個別の契約があり、本契約に置き換えるとき。別表1 の表に既存契約を 1 行ずつ入れる（決定のとき条件明細になる）"),
  { name: F.legacyCutoff, label: "既存契約で報告・支払済みの販売の締め日", type: "date", group: G.legacy, noGuess: true,
    helpText: "この日までの販売は既存契約で精算済み。翌日以降の販売は本契約の報告に入る" },
  txt(F.legacyNoteEn, "別表1 の注記（英語）", G.legacy, { type: "textarea", helpText: "例：料率の換算の根拠、累計販売部数の出どころ" }),
  txt(F.legacyNoteJa, "別表1 の注記（日本語）", G.legacy, { type: "textarea" }),
  { name: ILM_LEGACY_FIELD, label: "既存契約（別表1）", type: "array", group: G.legacy },

  txt(F.specialEn, "特約（英語）", G.special, { type: "textarea", helpText: "空なら特約の節を出さない。条項と抵触するときは特約が優先" }),
  txt(F.specialJa, "特約（日本語）", G.special, { type: "textarea" })
];

export const INTL_LICENSE_ADDENDUM_VARIABLES: TemplateVariable[] = [
  { name: F.docNo, label: "書類番号", group: G.base, dbField: "auto.docNumber", noGuess: true },
  { name: F.issueDate, label: "発行日（追加日）", type: "date", group: G.base, required: true, dbField: "auto.today", noGuess: true,
    helpText: "この日が各作品の追加日（許諾期間の起算日・初刷定額の支払期限の起点）" },
  outputVar,
  opt(F.pdfExchange, "署名済み PDF の交換で締結", G.base, [OFF, ON], OFF,
    "原則は電子契約サービスでの電子署名（基本契約第15条第6項）。当社が認めた場合だけ「含める」にする（電子署名が使えない相手先など）"),
  txt(F.masterNo, "基本契約の番号", G.base, { helpText: "空なら文書に付けた基本契約の番号" }),
  { name: F.masterDate, label: "基本契約の締結日", type: "date", group: G.base, noGuess: true, helpText: "空なら基本契約の記録の締結日" },
  ...LICENSOR_VARIABLES(false),
  ...LICENSEE_VARIABLES(false),
  opt(F.language, "許諾言語", G.scope, languageOptions, "", "空なら基本契約の許諾言語"),
  txt(F.languageEn, "許諾言語（手入力・英語）", G.scope),
  txt(F.languageJa, "許諾言語（手入力・日本語）", G.scope),
  opt(F.territory, "許諾地域", G.scope, ["", TERRITORY_WORLD, TERRITORY_COUNTRY, OTHER], "", "空なら基本契約の既定"),
  txt(F.territoryEn, "許諾地域（手入力・英語）", G.scope),
  txt(F.territoryJa, "許諾地域（手入力・日本語）", G.scope),
  opt(F.termYears, "許諾期間（年）", G.term, ["", "1", "2", "3", "4", "5"], "", "空なら基本契約の既定（第11条）"),
  opt(F.renewal, "自動更新", G.term, ["", "1年", "2年", "3年", "自動更新しない"], ""),
  opt(F.currency, "通貨", G.fee, ["", ...CURRENCIES.map(currencyOption)], "", "空なら基本契約の通貨"),
  txt(F.firstFeeDays, "初刷定額の支払期限（追加日から日数）", G.fee, { helpText: "空なら基本契約の既定（30 日）" }),
  { name: ILA_WORKS_FIELD, label: "許諾作品", type: "array", group: "IV. 許諾作品" },
  txt(F.specialEn, "特約（英語）", G.special, { type: "textarea", helpText: "空なら「None」。この覚書の作品にだけ効き、基本契約に優先する" }),
  txt(F.specialJa, "特約（日本語）", G.special, { type: "textarea" })
];

export const INTL_LICENSE_INVOICE_VARIABLES: TemplateVariable[] = [
  { name: F.docNo, label: "請求書番号", group: G.base, dbField: "auto.docNumber", noGuess: true },
  { name: F.issueDate, label: "発行日", type: "date", group: G.base, required: true, dbField: "auto.today", noGuess: true },
  { name: F.dueDate, label: "支払期限（日本時間）", type: "date", group: G.base, noGuess: true,
    helpText: "空なら、作品追加覚書の追加日と締結完了日の遅い日から初刷定額の支払期限（既定 30 日）。覚書が無ければ発行日から 30 日" },
  { name: F.signedOn, label: "作品追加覚書の締結完了日", type: "date", group: G.base, noGuess: true,
    helpText: "両当事者の電子署名が完了した日。追加日より後なら、支払期限はこの日から数える（第6条第1項(a)）" },
  outputVar,
  txt(F.invoiceAddendumNo, "対象の作品追加覚書の番号", G.base, { helpText: "空なら載せた条件明細の覚書。台帳にあれば品目を覚書から組む" }),
  txt(F.masterNo, "基本契約の番号", G.base, { helpText: "空なら台帳の基本契約" }),
  txt(F.subjectEn, "件名（英語）", G.base, { helpText: "空なら「First Print Fee under Work Addendum No. … (License Agreement …, Article 6.1(a))」" }),
  txt(F.subjectJa, "件名（日本語）", G.base),
  ...LICENSOR_VARIABLES(false),
  txt(F.lorPhone, "請求元 電話・FAX", G.lor, { helpText: "空なら自社設定の電話番号" }),
  txt(F.lorCorpNo, "請求元 法人番号", G.lor, { helpText: "空なら自社設定" }),
  txt(F.staffEn, "請求元 担当者（英語）", G.lor, { helpText: "空なら文書の担当者" }),
  txt(F.staffJa, "請求元 担当者（日本語）", G.lor),
  ...LICENSEE_VARIABLES(false).filter((v) => ![F.leeDataLawEn, F.leeDataLawJa].includes(v.name as any)),
  txt(F.billToAttn, "請求先 担当者", G.lee, { helpText: "空なら取引先の主担当（個人は本人）" }),
  txt(F.billToEmail, "請求先 メール", G.lee, { helpText: "空なら取引先のメール" }),
  opt(F.currency, "算定通貨", G.fee, ["", ...CURRENCIES.map(currencyOption)], "", "空なら基本契約・条件の通貨"),
  opt(F.withholdingMode, "源泉税の扱い", G.fee, ["控除後の額の振込を求める", "源泉なし（総額）"], "控除後の額の振込を求める"),
  txt(F.withholdingPct, "源泉税率（%）", G.fee, { helpText: "空なら基本契約の税率" }),
  opt(F.remit, "支払通貨", G.fee, ["", ...PAY_CURRENCIES], "", "空なら基本契約の支払通貨"),
  txt(F.fxRate, "換算レート（算定通貨 1 単位あたりの支払通貨）", G.fee, { helpText: "請求日の公表レート（例：KRW→JPY の TTM が 100 ウォン 10.68 円なら 0.1068）。入れると支払通貨での請求額を出す。空なら先方が請求日のレートで換算" }),
  txt(F.bankEn, "振込先（英語）", G.fee, { type: "textarea", helpText: "空なら基本契約の受取口座" }),
  txt(F.bankJa, "振込先（日本語）", G.fee, { type: "textarea" }),
  { name: ILI_ITEMS_FIELD, label: "品目", type: "array", group: "IV. 品目" },
  txt(F.remarksEn, "備考（英語）", "V. 備考", { type: "textarea" }),
  txt(F.remarksJa, "備考（日本語）", "V. 備考", { type: "textarea" })
];

export function intlLicenseVariables(key: string): TemplateVariable[] {
  if (key === INTL_LICENSE_MASTER_KEY) return INTL_LICENSE_MASTER_VARIABLES;
  if (key === INTL_LICENSE_ADDENDUM_KEY) return INTL_LICENSE_ADDENDUM_VARIABLES;
  if (key === INTL_LICENSE_INVOICE_KEY) return INTL_LICENSE_INVOICE_VARIABLES;
  return [];
}

export function intlLicenseLineFields(key: string): string[] {
  if (key === INTL_LICENSE_MASTER_KEY) return [ILM_LEGACY_FIELD];
  if (key === INTL_LICENSE_ADDENDUM_KEY) return [ILA_WORKS_FIELD];
  if (key === INTL_LICENSE_INVOICE_KEY) return [ILI_ITEMS_FIELD];
  return [];
}

// ------------------------------------------------------------------ 値の読み方

export const text = (v: unknown): string => (v == null ? "" : String(v).trim());
const rowsOf = (v: unknown): Row[] => Array.isArray(v) ? v.filter((x): x is Row => Boolean(x) && typeof x === "object") : [];
export const numberOf = (v: unknown): number | null => {
  const s = text(v).normalize("NFKC").replace(/[,\s%％]/g, "").replace(/^[A-Z]{3}/, "");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};
export const intOf = (v: unknown, fallback: number): number => {
  const n = numberOf(v);
  return n !== null && n >= 0 ? Math.round(n) : fallback;
};
export const isoDay = (v: unknown): string | null => {
  const m = text(v).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
};
const isOn = (v: unknown, def = false): boolean => (text(v) === "" ? def : text(v) === ON);

const MONTHS_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** 31 July 2026。 */
export const dateEn = (day: string | null): string => {
  if (!day) return "";
  const [y, m, d] = day.split("-").map(Number);
  return `${d} ${MONTHS_EN[m! - 1]} ${y}`;
};
/** 2026 年 7 月 31 日。 */
export const dateJa = (day: string | null): string => {
  if (!day) return "";
  const [y, m, d] = day.split("-").map(Number);
  return `${y} 年 ${m} 月 ${d} 日`;
};
const fmt = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (day: string, days: number): string => {
  const [y, m, d] = day.split("-").map(Number);
  return fmt(new Date(Date.UTC(y!, m! - 1, d! + days)));
};
export const addMonths = (day: string, months: number): string => {
  const [y, m, d] = day.split("-").map(Number);
  const total = y! * 12 + (m! - 1) + months;
  const ty = Math.floor(total / 12), tm = total - ty * 12;
  const last = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  return fmt(new Date(Date.UTC(ty, tm, Math.min(d!, last))));
};

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
  "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
/** 0〜999 の英語。それ以上は数字のまま。 */
export function numberWord(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 999) return String(n);
  if (n < 20) return ONES[n]!;
  if (n < 100) return TENS[Math.floor(n / 10)]! + (n % 10 ? `-${ONES[n % 10]}` : "");
  return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${numberWord(n % 100)}` : ""}`;
}
/** thirty (30)。 */
export const wordsNum = (n: number): string => `${numberWord(n)} (${n})`;
/** 「10%」「7.5%」。 */
const pct = (n: number): string => `${Number(n.toFixed(4))}%`;
const ORD = ["zeroth", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
const ORD_SUFFIX = (n: number) => (n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th");
/** third (3rd)。 */
export const ordinalEn = (n: number): string => `${ORD[n] ?? String(n)} (${n}${ORD_SUFFIX(n)})`;
/** ten percent (10%)。 */
const pctWords = (n: number): string => (Number.isInteger(n) ? `${numberWord(n)} percent (${n}%)` : pct(n));

export function currencyOf(code: string): CurrencyPreset {
  if (!code) return { code: BLANK, en: BLANK, ja: BLANK, digits: 2 };
  return CURRENCIES.find((c) => c.code === code) ?? { code, en: code, ja: code, digits: 2 };
}
export const currencyCode = (v: unknown): string => {
  const m = text(v).match(/^([A-Z]{3})/);
  return m ? m[1]! : "";
};
/** 支払通貨の差し込み。算定通貨と違えば convert（第 6 条第 3 項の両替の定め）を出す。 */
export function payValues(calcCode: string, pay: PayCurrency, fx: { en?: string | null; ja?: string | null } = {}) {
  const p = currencyOf(pay);
  const convert = !!calcCode && calcCode !== BLANK && calcCode !== pay;
  return { payCode: p.code, payEn: `${p.en} (${p.code})`, payJa: `${p.ja}（${p.code}）`, convert,
    // 米ドル払いで算定通貨が円以外：TTM は対円の相場なので円を介したクロスレート。
    crossViaJpy: convert && pay === "USD" && calcCode !== "JPY",
    fxSourceEn: text(fx.en) || FX_SOURCE_EN, fxSourceJa: text(fx.ja) || FX_SOURCE_JA };
}

/** KRW 1,750,000 ／ USD 1,234.50。 */
export function money(amount: number | null, code: string): string {
  if (amount === null || !Number.isFinite(amount)) return "";
  const c = currencyOf(code);
  return `${c.code} ${amount.toLocaleString("en-US", { minimumFractionDigits: c.digits, maximumFractionDigits: c.digits })}`;
}
export const roundCurrency = (amount: number, code: string): number => {
  const f = 10 ** currencyOf(code).digits;
  return Math.round(amount * f) / f;
};

const pickFrom = (manual: Data, context: Data) => (...keys: string[]): string => {
  for (const key of keys) {
    const value = manual[key] ?? context[key];
    if (value != null && String(value).trim() !== "") return String(value).trim();
  }
  return "";
};

/** 台帳の基本契約の条件（intl_license_terms。intl-license-store.ts が文脈に入れる）。 */
export interface IntlTermsRecord {
  agreementId: number | null; agreementNo: string | null; executedOn: string | null;
  languageEn: string | null; languageJa: string | null; territoryEn: string | null; territoryJa: string | null;
  currency: string | null; printRatePct: number | null; digitalRatePct: number | null; mgCopies: number | null;
  termYears: number | null; renewYears: number | null; noticeMonths: number | null; firstFeeDays: number | null;
  withholdingPct: number | null; includesDigital: boolean | null; payCurrency: string | null; interestPct?: number | null; fxSourceEn?: string | null; fxSourceJa?: string | null; bankEn: string | null; bankJa: string | null;
}
const termsOf = (context: Data): Partial<IntlTermsRecord> => (context.intlTerms && typeof context.intlTerms === "object" ? context.intlTerms : {});

// ------------------------------------------------------------------ 当事者・共通

function countryOf(manual: Data, context: Data): { ja: string; en: string; preset: CountryPreset | null } {
  const pick = pickFrom(manual, {});
  const chosen = pick(F.leeCountry);
  const cp = context.condition?.counterparty ?? {};
  if (chosen === OTHER) return { ja: pick(F.leeCountryJa), en: pick(F.leeCountryEn), preset: null };
  const byChoice = COUNTRIES.find((c) => c.ja === chosen);
  if (byChoice) return { ja: byChoice.ja, en: byChoice.en, preset: byChoice };
  // 取引先の居住国（自由記載。「韓国」「KR」なども当てる）。
  const res = text(cp.residenceCountry);
  const alias: Record<string, string> = { 韓国: "大韓民国", KR: "大韓民国", 中国: "中華人民共和国", CN: "中華人民共和国", TW: "台湾",
    HK: "香港", 米国: "アメリカ合衆国", アメリカ: "アメリカ合衆国", US: "アメリカ合衆国", 英国: "イギリス", GB: "イギリス", UK: "イギリス",
    FR: "フランス", DE: "ドイツ", ES: "スペイン", IT: "イタリア" };
  const found = COUNTRIES.find((c) => c.ja === res || c.ja === alias[res] || c.ja === alias[res.toUpperCase()]);
  if (found) return { ja: found.ja, en: found.en, preset: found };
  if (pick(F.leeCountryEn) || pick(F.leeCountryJa)) return { ja: pick(F.leeCountryJa), en: pick(F.leeCountryEn), preset: null };
  // 決まらなければ空欄（[●]）。特定の国を既定にしない（警告で入力を促す）。
  return { ja: BLANK, en: BLANK, preset: null };
}

function languageOf(manual: Data, context: Data): { ja: string; en: string } {
  const pick = pickFrom(manual, {});
  const chosen = pick(F.language);
  if (chosen === OTHER) return { ja: pick(F.languageJa), en: pick(F.languageEn) };
  const found = LANGUAGES.find((l) => l.ja === chosen);
  if (found) return found;
  const t = termsOf(context);
  if (t.languageEn || t.languageJa) return { ja: text(t.languageJa), en: text(t.languageEn) };
  // 特定の言語を既定にしない（警告で入力を促す）。
  return { ja: BLANK, en: BLANK };
}

/** 英語の冠詞を落とした国名（the Republic of Korea → Republic of Korea）。文頭・表で使う。 */
const bareEn = (s: string) => s.replace(/^the\s+/i, "");
const capFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const joinContact = (parts: unknown[]) => parts.map((v) => text(v)).filter(Boolean).join(" / ");

function outputOf(manual: Data): { showEn: boolean; showJa: boolean } {
  const v = text(manual[F.output]);
  return { showEn: v !== OUTPUT_JA, showJa: v !== OUTPUT_EN };
}

function partiesPatch(context: Data, manual: Data): Data {
  const pick = pickFrom(manual, {});
  const company = context.company ?? {};
  const owner = context.owner ?? {};
  const cp = context.condition?.counterparty ?? {};
  const contacts = Array.isArray(context.contacts) ? context.contacts : [];
  const primary = contacts.find((c: Data) => c?.role === "primary") ?? {};
  const kindPick = pick(F.leeKind);
  const individual = kindPick ? kindPick === "個人事業者" : text(cp.kind) === "individual";
  const name = pick(F.leeName) || text(cp.name);
  const trade = individual ? pick(F.leeTrade) : "";
  const regNo = pick(F.leeRegNo);
  const country = countryOf(manual, context);
  const countryEn = country.en;
  const lorNameEn = pick(F.lorNameEn) || text(company.nameEn) || text(company.name);
  const lorNameJa = pick(F.lorNameJa) || text(company.name) || lorNameEn;
  const leeNameEn = individual && trade ? `${name} d/b/a ${trade}` : name;
  const leeNameJa = individual && trade ? `${trade} こと ${name}` : name;
  const leeIntroEn = individual
    ? `${name}, a sole proprietor doing business in ${countryEn}${trade ? ` under the trade name "${trade}"` : ""}${regNo ? ` (registration no. ${regNo})` : ""}`
    : `${name}, a company incorporated under the laws of ${countryEn}${regNo ? ` (registration no. ${regNo})` : ""}`;
  const leeIntroJa = individual
    ? `${country.ja}において${trade ? `「${trade}」の屋号で` : ""}事業を営む個人事業者である${leeNameJa}${regNo ? `（登録番号 ${regNo}）` : ""}`
    : `${country.ja}法に基づき設立された${name}${regNo ? `（登録番号 ${regNo}）` : ""}`;
  return {
    lorNameEn, lorNameJa,
    lorAddrEn: pick(F.lorAddrEn) || text(company.addressEn) || text(company.address),
    lorAddrJa: pick(F.lorAddrJa) || [text(company.postalCode) ? `〒${text(company.postalCode).replace(/^〒/, "")}` : "", text(company.address)].filter(Boolean).join(" "),
    lorRepEn: pick(F.lorRepEn) || text(company.repEn) || text(company.rep),
    lorRepJa: pick(F.lorRepJa) || text(company.rep),
    lorContactEn: pick(F.lorContactEn) || joinContact([owner.nameEn || owner.name, owner.departmentEn, owner.email, owner.phone]),
    lorContactJa: pick(F.lorContactJa) || joinContact([owner.department, owner.name, owner.email, owner.phone]),
    lorCopyReports: pick(F.lorCopyReports), lorCopyLegal: pick(F.lorCopyLegal),
    leeIndividual: individual, leeName: name, leeTrade: trade, leeRegNo: regNo,
    leeNameEn, leeNameJa, leeIntroEn, leeIntroJa,
    leeAddr: pick(F.leeAddr) || text(cp.address),
    leeRep: individual ? "" : (pick(F.leeRep) || [text(cp.representativeTitle), text(cp.representativeName)].filter(Boolean).join(" ")),
    leeContact: pick(F.leeContact) || joinContact([primary.name, primary.email]) || joinContact([individual ? name : "", cp.email]),
    countryEn, countryJa: country.ja, countryBareEn: capFirst(bareEn(countryEn)),
    countryDataLawEn: pick(F.leeDataLawEn) || country.preset?.dataLawEn || `the data protection laws of ${countryEn}`,
    countryDataLawJa: pick(F.leeDataLawJa) || country.preset?.dataLawJa || `${country.ja}の個人情報保護法令`
  };
}

// ------------------------------------------------------------------ 基本契約

export interface IntlMasterTerms {
  languageEn: string; languageJa: string;
  exclusive: boolean; digital: boolean; promo: boolean; crowdfunding: boolean; legacy: boolean;
  territoryEn: string; territoryJa: string;
  termYears: number; renewYears: number; noticeMonths: number; publishYears: number; sellOffMonths: number;
  currency: string; printRatePct: number; digitalRatePct: number; mgCopies: number; firstFeeDays: number;
  quarterly: boolean; reportDeadlineMonths: number; payDays: number;
  withholdingPct: number | null; payCurrency: PayCurrency;
  dispute: "cross" | "jcaa" | "court";
}

function territoryOf(manual: Data, language: { ja: string; en: string }, country: { ja: string; en: string }, fallback?: Partial<IntlTermsRecord>) {
  const pick = pickFrom(manual, {});
  const t = pick(F.territory);
  if (t === OTHER) return { en: pick(F.territoryEn), ja: pick(F.territoryJa) };
  if (t === TERRITORY_COUNTRY) return { en: capFirst(bareEn(country.en)), ja: country.ja };
  if (!t && fallback && (fallback.territoryEn || fallback.territoryJa)) return { en: text(fallback.territoryEn), ja: text(fallback.territoryJa) };
  return { en: `Worldwide, for the ${language.en}-language edition only`, ja: `全世界（${language.ja}版に限る）` };
}

/** 基本契約の項目を、台帳に入れる形・本文が使う形に揃える（純粋関数）。 */
export function intlMasterTerms(context: Data, manual: Data): IntlMasterTerms {
  const pick = pickFrom(manual, {});
  const language = languageOf(manual, {});
  const country = countryOf(manual, context);
  const territory = territoryOf(manual, language, country);
  const renewal = pick(F.renewal) || INTL_DEFAULTS.renewal;
  const cp = context.condition?.counterparty ?? {};
  const wh = numberOf(manual[F.withholdingPct]);
  const cpTreaty = cp.treatyRatePct === null || cp.treatyRatePct === undefined ? null : Number(cp.treatyRatePct);
  const disputePick = pick(F.dispute);
  return {
    languageEn: language.en, languageJa: language.ja,
    exclusive: pick(F.exclusive) !== "非独占",
    digital: isOn(manual[F.digital], true),
    promo: isOn(manual[F.promo]), crowdfunding: isOn(manual[F.crowdfunding]), legacy: isOn(manual[F.legacy]),
    territoryEn: territory.en, territoryJa: territory.ja,
    termYears: intOf(manual[F.termYears], 3) || 3,
    renewYears: renewal.includes("しない") ? 0 : intOf(renewal, 1) || 1,
    noticeMonths: intOf(manual[F.noticeMonths], 3) || 3,
    publishYears: intOf(manual[F.publishYears], 2) || 2,
    sellOffMonths: intOf(manual[F.sellOffMonths], 6),
    currency: currencyCode(manual[F.currency]) || country.preset?.currency || "",
    printRatePct: numberOf(manual[F.printRate]) ?? 7,
    digitalRatePct: numberOf(manual[F.digitalRate]) ?? 7,
    mgCopies: intOf(manual[F.mgCopies], 1000),
    firstFeeDays: intOf(manual[F.firstFeeDays], 30),
    quarterly: pick(F.reportCycle) === REPORT_QUARTER,
    reportDeadlineMonths: intOf(manual[F.reportDeadlineMonths], 1) || 1,
    payDays: intOf(manual[F.payDays], 7),
    withholdingPct: wh ?? (Number.isFinite(cpTreaty as number) ? cpTreaty : null) ?? country.preset?.treatyPct ?? null,
    payCurrency: payCurrencyOf(pick(F.remit)),
    dispute: disputePick === DISPUTE_JCAA ? "jcaa" : disputePick === DISPUTE_COURT ? "court" : "cross"
  };
}

/** 別表1 の 1 行（既存契約 1 本）。 */
export interface LegacyAgreement {
  index: number; workId: number | null; workTitle: string;
  media: "print" | "digital";
  agreementEn: string; agreementJa: string;
  executedOn: string | null; initialEnd: string | null; autoRenewed: boolean;
  advance: number | null; price: number | null; ratePct: number | null;
  mgCopies: number | null; soldCopies: number | null; unpublished: boolean;
  conditionId: number | null; row: Row;
}
export function legacyAgreements(manual: Data): LegacyAgreement[] {
  const out: LegacyAgreement[] = [];
  for (const row of rowsOf(manual[ILM_LEGACY_FIELD])) {
    const title = text(row.work_title);
    if (!title && !text(row.agreement_en) && !text(row.agreement_ja)) continue;
    const media = text(row.media) === "digital" ? "digital" : "print";
    out.push({
      index: out.length, workId: numberOf(row.work_id), workTitle: title, media,
      agreementEn: text(row.agreement_en) || (media === "print" ? "Translation Publishing License Agreement" : "Electronic Publishing License Agreement for Translated Work"),
      agreementJa: text(row.agreement_ja) || (media === "print" ? "翻訳出版許諾契約書" : "翻訳物の電子出版許諾契約書"),
      executedOn: isoDay(row.executed_on), initialEnd: isoDay(row.initial_end), autoRenewed: text(row.auto_renewed) !== "no",
      advance: numberOf(row.advance), price: numberOf(row.price), ratePct: numberOf(row.rate),
      mgCopies: numberOf(row.mg_copies), soldCopies: numberOf(row.sold_copies), unpublished: text(row.unpublished) === "yes",
      conditionId: numberOf(row.condition_id), row
    });
  }
  return out;
}

/** 費目の記号（A, B, …）。オフの費目を詰める。 */
export function feeLetters(t: Pick<IntlMasterTerms, "digital" | "promo" | "crowdfunding">) {
  const order: Array<[string, boolean]> = [["print", true], ["digital", t.digital], ["promo", t.promo],
    ["cfContrib", t.crowdfunding], ["cfNoPub", t.crowdfunding]];
  const out: Record<string, string> = {};
  let i = 0;
  for (const [k, on] of order) if (on) out[k] = String.fromCharCode(65 + i++);
  return out;
}

const listEn = (items: string[]): string => items.length <= 1 ? (items[0] ?? "")
  : items.length === 2 ? `${items[0]} and ${items[1]}` : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
const listOrEn = (items: string[]): string => items.length <= 1 ? (items[0] ?? "")
  : `${items.slice(0, -1).join(", ")}${items.length > 2 ? "," : ""} or ${items.at(-1)}`;

function reportingText(t: IntlMasterTerms) {
  const ends = t.quarterly ? [[3, 31], [6, 30], [9, 30], [12, 31]] : [[6, 30], [12, 31]];
  const endEn = ends.map(([m, d]) => `${d} ${MONTHS_EN[m! - 1]}`);
  const endJa = ends.map(([m, d]) => `${m} 月 ${d} 日`);
  const deadline = ends.map(([m]) => {
    const mm = ((m! - 1 + t.reportDeadlineMonths) % 12) + 1;
    const last = new Date(Date.UTC(2025, mm, 0)).getUTCDate();
    return [mm, last] as const;
  }).sort((a, b) => a[0] - b[0]);
  return {
    periodEn: `each ${t.quarterly ? "three" : "six"}-month period ending on ${listEn(endEn)}`,
    periodJa: `${endJa.join("、")}に終了する各 ${t.quarterly ? 3 : 6} か月の期間`,
    deadlineEn: listEn(deadline.map(([m, d]) => `${d} ${MONTHS_EN[m - 1]}`)),
    deadlineJa: deadline.map(([m, d]) => `${m} 月 ${d} 日`).join("・"),
    cycleEn: t.quarterly ? "Quarterly" : "Semi-annual", cycleJa: t.quarterly ? "四半期" : "半期"
  };
}

function arbitrationOf(manual: Data, preset: CountryPreset | null): ArbitrationPreset {
  const pick = pickFrom(manual, {});
  const chosen = pick(F.arbitration);
  if (chosen === OTHER) {
    return { key: "OTHER", label: OTHER, en: pick(F.arbitrationEn), seatEn: pick(F.arbitrationSeatEn),
      ja: pick(F.arbitrationJa), seatJa: pick(F.arbitrationSeatJa),
      shortEn: pick(F.arbitrationSeatEn), shortJa: pick(F.arbitrationSeatJa) };
  }
  return ARBITRATIONS.find((a) => a.label === chosen)
    ?? ARBITRATIONS.find((a) => a.key === preset?.arbitration) ?? ARBITRATION_BLANK;
}

function masterPatch(context: Data, manual: Data): Data {
  const pick = pickFrom(manual, {});
  const parties = partiesPatch(context, manual);
  const t = intlMasterTerms(context, manual);
  const country = countryOf(manual, context);
  const cur = currencyOf(t.currency);
  const fee = feeLetters(t);
  const item = Object.fromEntries(Object.entries(fee).map(([k, v]) => [k, v.toLowerCase()]));
  const rep = reportingText(t);
  const arb = arbitrationOf(manual, country.preset);
  const legacy = t.legacy ? legacyAgreements(manual) : [];
  const unpublished = [...new Set(legacy.filter((r) => r.unpublished).map((r) => r.workTitle))];
  const p16Rights = unpublished.length ? 10 : 9;
  const crowd = t.crowdfunding;
  const signDate = isoDay(pick(F.signDate)) ?? isoDay(context.document?.issuedOn);
  const cutoff = isoDay(pick(F.legacyCutoff));
  const firstReportEnd = cutoff ? periodEndAfter(addDays(cutoff, 1), t.quarterly) : null;
  const otherFees = [fee.promo, fee.cfContrib, fee.cfNoPub].filter(Boolean) as string[];
  const otherFeesEn = otherFees.length === 0 ? "" : otherFees.length === 1 ? `Fee ${otherFees[0]}`
    : otherFees.length === 2 ? `Fees ${otherFees[0]} and ${otherFees[1]}` : `Fees ${otherFees[0]} to ${otherFees.at(-1)}`;
  const otherFeesJa = otherFees.length === 0 ? "" : otherFees.length === 1 ? `許諾料 ${otherFees[0]}`
    : otherFees.length === 2 ? `許諾料 ${otherFees[0]} 及び ${otherFees[1]}` : `許諾料 ${otherFees[0]} から ${otherFees.at(-1)} まで`;
  const basicLast = fee.promo ?? fee.digital ?? fee.print;

  // 第3条第3項：みなし承認の対象外。
  const exceptEn = [`any change to the content of a Licensed Work (including its text and illustrations) beyond what is permitted under Article 3.1`,
    `the final print-ready${t.digital ? " or distribution-ready" : ""} version of a Localized Edition, including its cover`,
    ...(t.promo ? ["Promotional Goods"] : []), ...(crowd ? ["crowdfunding campaigns under Article 8.3"] : [])];
  const exceptJa = ["第 3 条第 1 項で認められる範囲を超える許諾作品の内容（本文及びイラストを含む。）の変更",
    `ローカライズ版の最終入稿版${t.digital ? "又は最終配信版" : ""}（表紙を含む。）`,
    ...(t.promo ? ["販売促進ツール"] : []), ...(crowd ? ["第 8 条第 3 項のクラウドファンディング募集"] : [])];
  const lettered = (xs: string[], ja: boolean) => xs.map((x, i) => `(${String.fromCharCode(97 + i)})${ja ? "" : " "}${x}`);
  const exceptionsEn = `${listEn(lettered(exceptEn, false))}${exceptEn.length > 1 ? ", each of which requires" : ", which requires"} Licensor's express written approval`;
  const exceptionsJa = `${lettered(exceptJa, true).join("、").replace(/、([^、]*)$/, "及び$1")}には、みなし承認は適用されず、ライセンサーの明示の書面による承認を要する`;

  // 第12条第5項：存続条項。
  const survEn = ["3.5", "3.7", "4.3", "5", "6 (for amounts accrued)", "7", "10", "11.4", "12.4", "13", "14", "16", "17.5", "18.5", "20", "21"];
  const survJa = ["第 3 条第 5 項及び第 7 項", "第 4 条第 3 項", "第 5 条", "第 6 条（発生済みの金額に限る。）", "第 7 条", "第 10 条",
    "第 11 条第 4 項", "第 12 条第 4 項", "第 13 条", "第 14 条", "第 16 条", "第 17 条第 5 項", "第 18 条第 5 項", "第 20 条", "第 21 条"];

  const wh = t.withholdingPct;
  const keyLicense = [
    `Translation, production, publication and sale of ${t.languageEn}-language editions in ${t.digital ? "print and electronic form" : "print form"}`,
    t.exclusive ? "exclusive as to the Licensed Language" : "non-exclusive",
    "no sublicensing (Article 2)"].join("; ");
  const keyLicenseJa = `${t.languageJa}版の翻訳・制作・出版・販売（${t.digital ? "紙版・電子版" : "紙版"}）。${t.exclusive ? "許諾言語について独占。" : "非独占。"}再許諾不可（第 2 条）`;
  const renewEn = t.renewYears ? `automatically renewed for ${t.renewYears === 1 ? "one-year periods" : `${numberWord(t.renewYears)}-year periods`} unless notice of non-renewal is given at least ${numberWord(t.noticeMonths)} month${t.noticeMonths > 1 ? "s" : ""} in advance` : "not renewed automatically";
  const renewJa = t.renewYears ? `満了の ${t.noticeMonths} か月前までに不更新の通知がない限り ${t.renewYears} 年ごとに自動更新` : "自動更新しない";
  const feesKeyEn = [`Print: fixed First Print Fee (${t.mgCopies.toLocaleString("en-US")} copies × ${pct(t.printRatePct)}), payable in advance, and ${pct(t.printRatePct)} of cumulative copies sold in excess of ${t.mgCopies.toLocaleString("en-US")} copies`,
    ...(t.digital ? [`electronic: ${pct(t.digitalRatePct)} of copies sold`] : []),
    ...(otherFees.length ? [`plus ${otherFeesEn}`] : [])].join("; ") + "; Retail Price, rates and First Print Fee set in each Work Addendum (Article 6)";
  const feesKeyJa = [`紙版：初刷定額（${t.mgCopies.toLocaleString("ja-JP")} 部×${pct(t.printRatePct)}）を前払い、累計 ${t.mgCopies.toLocaleString("ja-JP")} 部を超える販売部数の ${pct(t.printRatePct)}`,
    ...(t.digital ? [`電子版：販売部数の ${pct(t.digitalRatePct)}`] : []),
    ...(otherFees.length ? [`その他${otherFeesJa}`] : [])].join("／") + "。販売定価・印税率・初刷定額は各作品追加覚書で定める（第 6 条）";

  const sanctionsEn = listOrEn([...new Set(["Japan", country.en, "the United Nations", "the United States", "the European Union"])]);
  const sanctionsJa = [...new Set(["日本", country.ja, "国際連合", "米国", "欧州連合"])].join("、").replace(/、([^、]*)$/, "又は$1");

  const legacyByWork = new Map<string, { title: string; print?: LegacyAgreement; digital?: LegacyAgreement }>();
  for (const r of legacy) {
    const w = legacyByWork.get(r.workTitle) ?? { title: r.workTitle };
    if (r.media === "print") w.print = r; else w.digital = r;
    legacyByWork.set(r.workTitle, w);
  }
  const unit = (n: number | null) => (n === null ? "" : n.toLocaleString("en-US"));
  return {
    ...parties,
    docNo: pick(F.docNo) || text(context.document?.number),
    signDate, signDateEn: dateEn(signDate), signDateJa: dateJa(signDate),
    categoryEn: pick(F.categoryEn) || INTL_DEFAULTS.categoryEn, categoryJa: pick(F.categoryJa) || INTL_DEFAULTS.categoryJa,
    ...t, renewal: t.renewYears > 0,
    langEn: t.languageEn, langJa: t.languageJa,
    termYearsWords: wordsNum(t.termYears), termOrdEn: ordinalEn(t.termYears), renewYearsText: t.renewYears === 1 ? "one (1) year" : `${wordsNum(t.renewYears)} years`,
    noticeMonthsWords: wordsNum(t.noticeMonths), publishYearsWords: wordsNum(t.publishYears),
    sellOffWords: wordsNum(t.sellOffMonths), firstFeeDaysWords: wordsNum(t.firstFeeDays),
    payDaysWords: wordsNum(t.payDays), reportDeadlineWords: wordsNum(t.reportDeadlineMonths),
    freeCopies: intOf(pick(F.freeCopies), 5), freeCopiesWords: wordsNum(intOf(pick(F.freeCopies), 5)),
    interestPct: pct(numberOf(pick(F.interestPct)) ?? 6), interestWords: pctWords(numberOf(pick(F.interestPct)) ?? 6),
    auditPct: pct(numberOf(pick(F.auditPct)) ?? 5), auditWords: pctWords(numberOf(pick(F.auditPct)) ?? 5),
    printRate: pct(t.printRatePct), digitalRate: pct(t.digitalRatePct), mgCopiesText: t.mgCopies.toLocaleString("en-US"),
    currencyEn: `${cur.en} (${cur.code})`, currencyJa: `${cur.ja}（${cur.code}）`, currencyCode: cur.code,
    ...payValues(cur.code, t.payCurrency, { en: pick(F.fxSourceEn), ja: pick(F.fxSourceJa) }),
    bankEn: pick(F.bankEn), bankJa: pick(F.bankJa) || pick(F.bankEn),
    withholding: wh !== null && wh > 0, withholdingZero: wh === 0, withholdingPct: wh === null ? "" : pct(wh),
    withholdingWords: wh === null ? "[●]" : pctWords(wh),
    materialsEn: pick(F.materialsEn) || INTL_DEFAULTS.materialsEn, materialsJa: pick(F.materialsJa) || INTL_DEFAULTS.materialsJa,
    territoryEn: t.territoryEn, territoryJa: t.territoryJa,
    // 許諾地域が全世界でないときだけ、地域外販売の禁止（第 2 条第 6 項）を出す。
    territoryLimited: !/^worldwide/i.test(t.territoryEn.trim()) && !t.territoryJa.trim().startsWith("全世界"),
    keyLicenseEn: keyLicense, keyLicenseJa: keyLicenseJa, renewEn, renewJa, feesKeyEn, feesKeyJa,
    fee, item, basicLast, otherFeesEn, otherFeesJa, hasOtherFees: otherFees.length > 0,
    promoInitial: pct(numberOf(pick(F.promoInitialRate)) ?? 7), promoAdditional: pct(numberOf(pick(F.promoAdditionalRate)) ?? 6),
    cfRate: pct(numberOf(pick(F.cfRate)) ?? 10), cfRateWords: pctWords(numberOf(pick(F.cfRate)) ?? 10),
    cfWindowWords: wordsNum(intOf(pick(F.cfWindowYears), 1) || 1), cfWindowYears: intOf(pick(F.cfWindowYears), 1) || 1,
    cfPublishWords: wordsNum(intOf(pick(F.cfPublishMonths), 12) || 12), cfPublishMonths: intOf(pick(F.cfPublishMonths), 12) || 12,
    reportPeriodEn: rep.periodEn, reportPeriodJa: rep.periodJa, reportDeadlineEn: rep.deadlineEn, reportDeadlineJa: rep.deadlineJa,
    reportCycleEn: rep.cycleEn, reportCycleJa: rep.cycleJa,
    exceptionsEn, exceptionsJa,
    survivalEn: `Articles ${listEn(survEn)}`, survivalJa: survJa.join("、").replace(/、([^、]*)$/, "並びに$1"),
    p12Suspend: crowd ? 7 : 6,
    // 第 8 条：電子版の配信義務・絶版時の解除は、クラウドファンディングの項（1〜5）の後に続ける。
    p8Digital: (crowd ? 5 : 1) + 1, p8Oop: (crowd ? 5 : 1) + (t.digital ? 2 : 1),
    sanctionsEn, sanctionsJa,
    disputeCross: t.dispute === "cross", disputeJcaa: t.dispute === "jcaa", disputeCourt: t.dispute === "court",
    localCourt: t.dispute !== "court" && isOn(manual[F.localCourt], true),
    arbEn: arb.en, arbSeatEn: arb.seatEn, arbJa: arb.ja, arbSeatJa: arb.seatJa, arbShortEn: arb.shortEn, arbShortJa: arb.shortJa,
    priorDealingsEn: pick(F.priorDealingsEn), priorDealingsJa: pick(F.priorDealingsJa),
    legacyCount: legacy.length, legacyCountWords: numberWord(legacy.length),
    legacyRows: legacy.map((r, i) => ({
      no: i + 1, title: r.workTitle, agreementEn: r.agreementEn, agreementJa: r.agreementJa,
      mediaEn: r.media === "print" ? "Print" : "Electronic", mediaJa: r.media === "print" ? "紙版" : "電子版",
      executedEn: dateEn(r.executedOn), executedJa: dateJa(r.executedOn),
      initialEn: r.initialEnd ? `Until ${dateEn(r.initialEnd)}${r.autoRenewed ? " (auto-renewed)" : ""}` : "",
      initialJa: r.initialEnd ? `${dateJa(r.initialEnd)}まで${r.autoRenewed ? "（自動更新）" : ""}` : "",
      advanceEn: r.advance ? `${money(r.advance, cur.code)} (paid)` : "None",
      advanceJa: r.advance ? `${money(r.advance, cur.code)}（支払済）` : "なし"
    })),
    legacyWorks: [...legacyByWork.values()].map((w) => ({
      title: w.title,
      priceText: [unit(w.print?.price ?? null), ...(t.digital ? [unit(w.digital?.price ?? null)] : [])].map((x) => x || "—").join(" / "),
      rateText: [w.print?.ratePct != null ? pct(w.print.ratePct) : "—", ...(t.digital ? [w.digital?.ratePct != null ? pct(w.digital.ratePct) : "—"] : [])].join(" / "),
      mgText: w.print?.mgCopies != null ? unit(w.print.mgCopies) : unit(t.mgCopies),
      creditedText: w.print?.advance ? money(w.print.advance, cur.code) : "—",
      soldText: w.print?.soldCopies != null ? unit(w.print.soldCopies) : "—",
      unpublished: Boolean(w.print?.unpublished || w.digital?.unpublished)
    })),
    unpublishedEn: listEn(unpublished), unpublishedJa: unpublished.map((x) => `『${x}』`).join("、"),
    hasUnpublished: unpublished.length > 0, unpublishedPlural: unpublished.length > 1,
    p16Rights, p16Last: p16Rights,
    cutoffEn: dateEn(cutoff), cutoffJa: dateJa(cutoff),
    afterCutoffEn: cutoff ? dateEn(addDays(cutoff, 1)) : "", afterCutoffJa: cutoff ? dateJa(addDays(cutoff, 1)) : "",
    firstReportEndEn: dateEn(firstReportEnd), firstReportEndJa: dateJa(firstReportEnd),
    legacyNoteEn: pick(F.legacyNoteEn), legacyNoteJa: pick(F.legacyNoteJa),
    specialEn: pick(F.specialEn), specialJa: pick(F.specialJa),
    hasSpecial: Boolean(pick(F.specialEn) || pick(F.specialJa))
  };
}

/** day を含む報告期間の末日。 */
export function periodEndAfter(day: string, quarterly: boolean): string {
  const [y, m] = day.split("-").map(Number);
  const ends = quarterly ? [3, 6, 9, 12] : [6, 12];
  const em = ends.find((e) => e >= m!)!;
  return fmt(new Date(Date.UTC(y!, em, 0)));
}

// ------------------------------------------------------------------ 作品追加覚書

export interface AddendumWork {
  index: number; workId: number | null; title: string; authors: string; copyright: string;
  printPrice: number | null; digitalPrice: number | null; printRatePct: number | null; digitalRatePct: number | null;
  mgCopies: number | null;
  /** 初刷定額＝販売定価×紙版印税率×最低保証部数（通貨の桁で丸める）。 */
  firstPrintFee: number | null;
  noteEn: string; noteJa: string;
  printConditionId: number | null; digitalConditionId: number | null;
  /** この作品に電子版を許諾するか（基本契約で電子版を含め、行で「含めない」にしていないとき）。 */
  digital: boolean;
  row: Row;
}

export function addendumWorks(manual: Data, defaults: { printRatePct: number; digitalRatePct: number; mgCopies: number; currency: string; includesDigital?: boolean }): AddendumWork[] {
  const out: AddendumWork[] = [];
  for (const row of rowsOf(manual[ILA_WORKS_FIELD])) {
    const title = text(row.original_title) || text(row.work_title);
    if (!title && !numberOf(row.work_id) && numberOf(row.print_price) === null) continue;
    const printPrice = numberOf(row.print_price);
    const printRatePct = numberOf(row.print_rate) ?? defaults.printRatePct;
    const mgCopies = numberOf(row.mg_copies) ?? defaults.mgCopies;
    out.push({
      index: out.length, workId: numberOf(row.work_id), title, authors: text(row.authors), copyright: text(row.copyright),
      printPrice, digitalPrice: numberOf(row.digital_price), printRatePct,
      digitalRatePct: numberOf(row.digital_rate) ?? defaults.digitalRatePct, mgCopies,
      firstPrintFee: printPrice !== null && mgCopies !== null ? roundCurrency(printPrice * printRatePct / 100 * mgCopies, defaults.currency) : null,
      noteEn: text(row.note_en), noteJa: text(row.note_ja),
      printConditionId: numberOf(row.print_condition_id), digitalConditionId: numberOf(row.digital_condition_id),
      digital: (defaults.includesDigital ?? true) && text(row.digital) !== OFF, row
    });
  }
  return out;
}

/** 覚書の値。基本契約の記録（intlTerms）→ 項目 の順で既定を重ねる。 */
export function addendumSettings(context: Data, manual: Data) {
  const pick = pickFrom(manual, {});
  const rec = termsOf(context);
  const language = languageOf(manual, context);
  const country = countryOf(manual, context);
  const territory = territoryOf(manual, language, country, rec);
  const renewal = pick(F.renewal);
  const currency = currencyCode(manual[F.currency]) || text(rec.currency) || country.preset?.currency || "";
  const master = context.masterAgreement ?? null;
  return {
    language, territory, currency,
    termYears: intOf(manual[F.termYears], rec.termYears ?? 3) || 3,
    renewYears: renewal ? (renewal.includes("しない") ? 0 : intOf(renewal, 1)) : (rec.renewYears ?? 1),
    noticeMonths: rec.noticeMonths ?? 3,
    firstFeeDays: intOf(manual[F.firstFeeDays], rec.firstFeeDays ?? 30),
    includesDigital: rec.includesDigital !== false,
    printRatePct: rec.printRatePct ?? 7, digitalRatePct: rec.digitalRatePct ?? 7, mgCopies: rec.mgCopies ?? 1000,
    masterNo: pick(F.masterNo) || text(rec.agreementNo) || text(master?.no),
    masterDate: isoDay(pick(F.masterDate)) ?? isoDay(rec.executedOn) ?? isoDay(master?.executedOn) ?? isoDay(master?.effectiveOn),
    masterAgreementId: rec.agreementId ?? (master?.id ? Number(master.id) : null)
  };
}

function addendumPatch(context: Data, manual: Data): Data {
  const pick = pickFrom(manual, {});
  const s = addendumSettings(context, manual);
  const works = addendumWorks(manual, s);
  const issue = isoDay(pick(F.issueDate)) ?? isoDay(context.document?.issuedOn);
  const termEn = `${wordsNum(s.termYears)} years from the Addition Date${s.renewYears ? `; automatically renewed for successive ${s.renewYears === 1 ? "one (1) year" : `${wordsNum(s.renewYears)} year`} periods (Article 11)` : " (Article 11)"}`;
  const termJa = `追加日から ${s.termYears} 年間${s.renewYears ? `。${s.renewYears} 年ごとに自動更新（第 11 条）` : "（第 11 条）"}`;
  return {
    ...partiesPatch(context, manual),
    docNo: pick(F.docNo) || text(context.document?.number),
    issueDate: issue, issueDateEn: dateEn(issue), issueDateJa: dateJa(issue),
    masterNo: s.masterNo || "[●]", masterDateEn: dateEn(s.masterDate), masterDateJa: dateJa(s.masterDate),
    langEn: s.language.en, langJa: s.language.ja, territoryEn: s.territory.en, territoryJa: s.territory.ja,
    pdfExchange: isOn(manual[F.pdfExchange]),
    termEn, termJa, currencyCode: s.currency, firstFeeDaysWords: wordsNum(s.firstFeeDays), firstFeeDays: s.firstFeeDays,
    digital: s.includesDigital,
    works: works.map((w, i) => ({
      no: i + 1, title: w.title || "[●]", authors: w.authors || "[●]", copyright: w.copyright || "[●]",
      printRate: w.printRatePct !== null ? pct(w.printRatePct) : "[●]", digitalRate: w.digitalRatePct !== null ? pct(w.digitalRatePct) : "[●]",
      printPrice: w.printPrice !== null ? money(w.printPrice, s.currency) : `${s.currency} [●]`,
      digitalPrice: w.digitalPrice !== null ? money(w.digitalPrice, s.currency) : `${s.currency} [●]`,
      mgCopies: w.mgCopies !== null ? w.mgCopies.toLocaleString("en-US") : "[●]",
      firstPrintFee: w.firstPrintFee !== null ? money(w.firstPrintFee, s.currency) : `${s.currency} [●]`,
      noteEn: w.noteEn, noteJa: w.noteJa, digital: w.digital
    })),
    printOnly: s.includesDigital && works.some((w) => !w.digital),
    multiple: works.length > 1,
    specialEn: pick(F.specialEn) || "None", specialJa: pick(F.specialJa) || "なし"
  };
}

// ------------------------------------------------------------------ 請求書

/** 台帳の覚書の作品（intl_license_works。intl-license-store.ts が文脈に入れる）。 */
export interface IntlWorkRecord {
  title: string; languageEn: string | null; languageJa: string | null; currency: string;
  mgCopies: number | null; printPrice: number | null; printRatePct: number | null; firstPrintFee: number | null;
  printConditionId: number | null; addendumNo: string | null; additionDate: string | null;
}

export interface InvoiceItem { descriptionEn: string; descriptionJa: string; quantity: number | null; unitPrice: number | null; amount: number | null; conditionId: number | null }

export function invoiceItems(manual: Data, currency: string): InvoiceItem[] {
  return rowsOf(manual[ILI_ITEMS_FIELD]).map((r) => {
    const q = numberOf(r.quantity), u = numberOf(r.unit_price);
    const amount = numberOf(r.amount) ?? (q !== null && u !== null ? roundCurrency(q * u, currency) : null);
    return { descriptionEn: text(r.description_en), descriptionJa: text(r.description_ja), quantity: q, unitPrice: u, amount, conditionId: numberOf(r.condition_id) };
  }).filter((i) => i.descriptionEn || i.descriptionJa || i.amount !== null);
}

/** 台帳の覚書の作品から、初刷定額の品目を組む（画面の種）。 */
export function invoiceSeedRows(context: Data): Row[] {
  const works = (Array.isArray(context.intlWorks) ? context.intlWorks : []) as IntlWorkRecord[];
  return works.filter((w) => w.firstPrintFee !== null).map((w) => ({
    description_en: `"${w.title}" ${text(w.languageEn) || "Translated"} edition – First Print Fee`,
    description_ja: `『${w.title}』${text(w.languageJa)}版 初刷定額`,
    quantity: w.mgCopies, unit_price: w.printPrice !== null && w.printRatePct !== null ? roundCurrency(w.printPrice * w.printRatePct / 100, w.currency) : null,
    amount: w.firstPrintFee, condition_id: w.printConditionId
  }));
}

export function invoiceSettings(context: Data, manual: Data) {
  const pick = pickFrom(manual, {});
  const rec = termsOf(context);
  const works = (Array.isArray(context.intlWorks) ? context.intlWorks : []) as IntlWorkRecord[];
  const cond = context.condition ?? {};
  const currency = currencyCode(manual[F.currency]) || works[0]?.currency || text(rec.currency)
    || (cond.currency && cond.currency !== "JPY" ? text(cond.currency) : "") || countryOf(manual, context).preset?.currency || "";
  const issue = isoDay(pick(F.issueDate)) ?? isoDay(context.document?.issuedOn) ?? fmt(new Date());
  const addition = works.map((w) => isoDay(w.additionDate)).find(Boolean) ?? null;
  const signed = isoDay(pick(F.signedOn));
  const start = [addition ?? issue, signed].filter((d): d is string => !!d).sort().at(-1) ?? issue;
  const due = isoDay(pick(F.dueDate)) ?? addDays(start, rec.firstFeeDays ?? 30);
  const whPick = numberOf(manual[F.withholdingPct]);
  const withholdingPct = pick(F.withholdingMode) === "源泉なし（総額）" ? 0 : (whPick ?? rec.withholdingPct ?? null);
  return {
    currency, issue, due, withholdingPct,
    addendumNo: pick(F.invoiceAddendumNo) || works.map((w) => w.addendumNo).find(Boolean) || "",
    masterNo: pick(F.masterNo) || text(rec.agreementNo) || text(context.masterAgreement?.no),
    payCurrency: payCurrencyOf(pick(F.remit) || rec.payCurrency),
    fxSourceEn: text(rec.fxSourceEn), fxSourceJa: text(rec.fxSourceJa), fxRate: numberOf(manual[F.fxRate]),
    interestPct: rec.interestPct ?? 6,
    bankEn: pick(F.bankEn) || text(rec.bankEn), bankJa: pick(F.bankJa) || text(rec.bankJa) || pick(F.bankEn) || text(rec.bankEn)
  };
}

/** 請求日のレートを欄で入れたとき、支払通貨での請求額（第 6 条第 3 項：請求日の公表レートで確定）。 */
function invoiceConverted(s: ReturnType<typeof invoiceSettings>, total: number, whAmount: number): Data {
  const rate = s.fxRate;
  if (!rate || rate <= 0 || s.currency === s.payCurrency || !s.currency) return { fxFixed: false };
  const conv = (v: number) => roundCurrency(v * rate, s.payCurrency);
  const totalPay = conv(total);
  const whPay = whAmount > 0 ? conv(whAmount) : 0;
  return {
    fxFixed: true, fxRate: String(rate), fxDateEn: dateEn(s.issue), fxDateJa: dateJa(s.issue),
    totalPay: money(totalPay, s.payCurrency), withholdingPay: money(whPay, s.payCurrency),
    netPay: money(roundCurrency(totalPay - whPay, s.payCurrency), s.payCurrency)
  };
}

function invoicePatch(context: Data, manual: Data): Data {
  const pick = pickFrom(manual, {});
  const s = invoiceSettings(context, manual);
  const items = invoiceItems(manual, s.currency);
  const total = roundCurrency(items.reduce((a, i) => a + (i.amount ?? 0), 0), s.currency);
  const wh = s.withholdingPct;
  const whAmount = wh && wh > 0 ? roundCurrency(total * wh / 100, s.currency) : 0;
  const company = context.company ?? {};
  const owner = context.owner ?? {};
  const cp = context.condition?.counterparty ?? {};
  const contacts = Array.isArray(context.contacts) ? context.contacts : [];
  const primary = contacts.find((c: Data) => c?.role === "primary") ?? {};
  const parties = partiesPatch(context, manual);
  const ref = [s.addendumNo ? `Work Addendum No. ${s.addendumNo}` : "", s.masterNo ? `License Agreement ${s.masterNo}, Article 6.1(a)` : ""];
  return {
    ...parties,
    docNo: pick(F.docNo) || text(context.document?.number),
    issueEn: dateEn(s.issue), issueJa: dateJa(s.issue), dueEn: dateEn(s.due), dueJa: dateJa(s.due),
    subjectEn: pick(F.subjectEn) || `First Print Fee${ref[0] ? ` under ${ref[0]}` : ""}${ref[1] ? ` (${ref[1]})` : ""}`,
    subjectJa: pick(F.subjectJa) || `${s.addendumNo ? `作品追加覚書（番号 ${s.addendumNo}）に基づく` : ""}初刷定額${s.masterNo ? `（ライセンス契約 ${s.masterNo} 第 6 条第 1 項(a)）` : ""}`,
    lorPhone: pick(F.lorPhone) || joinContact([company.tel ?? company.phone, company.fax ? `FAX ${company.fax}` : ""]),
    lorCorpNo: pick(F.lorCorpNo) || text(company.corporateNo),
    staffEn: pick(F.staffEn) || joinContact([owner.nameEn || owner.name, owner.departmentEn]),
    staffJa: pick(F.staffJa) || [owner.name, owner.department ? `（${text(company.name)} ${owner.department}）` : ""].filter(Boolean).join(""),
    billToAttn: pick(F.billToAttn) || text(primary.name) || (parties.leeIndividual ? parties.leeName : ""),
    billToEmail: pick(F.billToEmail) || text(primary.email) || text(cp.email),
    currencyCode: s.currency, currencyEn: currencyOf(s.currency).en, currencyJa: currencyOf(s.currency).ja,
    items: items.map((i) => ({
      descriptionEn: i.descriptionEn || i.descriptionJa, descriptionJa: i.descriptionJa || i.descriptionEn,
      quantity: i.quantity !== null ? i.quantity.toLocaleString("en-US") : "",
      unitPrice: i.unitPrice !== null ? money(i.unitPrice, s.currency) : "", amount: i.amount !== null ? money(i.amount, s.currency) : ""
    })),
    total: money(total, s.currency), totalNumber: total,
    withholding: whAmount > 0, withholdingPct: wh !== null ? pct(wh) : "", withholdingAmount: money(whAmount, s.currency),
    netAmount: money(roundCurrency(total - whAmount, s.currency), s.currency),
    ...payValues(s.currency, s.payCurrency, { en: s.fxSourceEn, ja: s.fxSourceJa }), bankEn: s.bankEn, bankJa: s.bankJa,
    ...invoiceConverted(s, total, whAmount),
    interestPct: pct(s.interestPct),
    remarksEn: pick(F.remarksEn), remarksJa: pick(F.remarksJa)
  };
}

// ------------------------------------------------------------------ 入口

export function intlLicensePatch(key: string, context: Data, manual: Data = {}): Data {
  const base = { ...outputOf(manual), docTitleEn: "", docTitleJa: "" };
  if (key === INTL_LICENSE_MASTER_KEY) return { ...base, ...masterPatch(context, manual) };
  if (key === INTL_LICENSE_ADDENDUM_KEY) return { ...base, ...addendumPatch(context, manual) };
  if (key === INTL_LICENSE_INVOICE_KEY) return { ...base, ...invoicePatch(context, manual) };
  return {};
}

export function intlLicenseSeeds(key: string, context: Data): Record<string, Row[]> {
  if (key === INTL_LICENSE_INVOICE_KEY) return { [ILI_ITEMS_FIELD]: invoiceSeedRows(context) };
  if (key === INTL_LICENSE_MASTER_KEY) return { [ILM_LEGACY_FIELD]: [] };
  if (key === INTL_LICENSE_ADDENDUM_KEY) return { [ILA_WORKS_FIELD]: [] };
  return {};
}

/**
 * 入力欄を選んだ値に合わせて絞る（オフにした条項・手入力でない「その他」の欄・法人の屋号など）。
 * 紙も同じ条件で文を出し分けているので、出ない欄は隠す。
 */
export function intlLicenseFieldShown(key: string, name: string, manual: Data): boolean {
  const v = (n: string) => text(manual[n]);
  switch (name) {
    case F.leeTrade: return v(F.leeKind) !== "法人";
    case F.leeRep: return v(F.leeKind) !== "個人事業者";
    case F.leeCountryEn: case F.leeCountryJa: return v(F.leeCountry) === OTHER;
    case F.languageEn: case F.languageJa: return v(F.language) === OTHER;
    case F.territoryEn: case F.territoryJa: return v(F.territory) === OTHER;
    case F.arbitration: return key !== INTL_LICENSE_MASTER_KEY || v(F.dispute) === "" || v(F.dispute) === DISPUTE_CROSS;
    case F.arbitrationEn: case F.arbitrationSeatEn: case F.arbitrationJa: case F.arbitrationSeatJa:
      return v(F.arbitration) === OTHER && (v(F.dispute) === "" || v(F.dispute) === DISPUTE_CROSS);
    case F.promoInitialRate: case F.promoAdditionalRate: return v(F.promo) === ON;
    case F.cfRate: case F.cfWindowYears: case F.cfPublishMonths: return v(F.crowdfunding) === ON;
    case F.legacyCutoff: case F.legacyNoteEn: case F.legacyNoteJa: case ILM_LEGACY_FIELD: return v(F.legacy) === ON;
    case F.digitalRate: return v(F.digital) !== OFF;
    case F.localCourt: return v(F.dispute) !== DISPUTE_COURT;
    case F.withholdingPct: return v(F.withholdingMode) !== "源泉なし（総額）";
    default: return true;
  }
}

export function intlLicenseWarnings(key: string, context: Data, manual: Data): Warning[] {
  const out: Warning[] = [];
  const warn = (message: string) => out.push({ kind: "other", message });
  const values = intlLicensePatch(key, context, manual);
  if (!text(values.lorNameEn) || /[぀-ヿ一-鿿]/.test(String(values.lorNameEn))) warn("ライセンサーの英語の名称が入っていません（設定 › 自社情報の英語表記、または欄で入れる）");
  // 国・言語・通貨は特定の国を既定にしない。決まらなければ紙は [●] で出る。
  if (values.countryEn === BLANK) warn("ライセンシーの所在国が決まりません。「ライセンシー 所在国」を選ぶか、取引先の居住国を入れてください");
  if (key !== INTL_LICENSE_INVOICE_KEY && (values.langEn === BLANK || !text(values.langEn))) warn("許諾言語が決まりません。「許諾言語」を選んでください");
  if (values.currencyCode === BLANK || !text(values.currencyCode)) warn("通貨が決まりません。「通貨」を選んでください（プリセットにない国は通貨の既定がありません）");
  if (key === INTL_LICENSE_MASTER_KEY && values.disputeCross && values.arbEn === BLANK) {
    warn("相手国の仲裁機関が決まりません。「相手国の仲裁機関」を選ぶか、紛争解決を JCAA／東京地裁にしてください");
  }
  if (key === INTL_LICENSE_MASTER_KEY) {
    const t = intlMasterTerms(context, manual);
    if (!text(manual[F.bankEn])) warn("受取口座（英語）が空です。基本条件の振込先が空欄で出ます");
    if (t.withholdingPct === null) warn("源泉税率が決まりません。租税条約上の税率を入れてください");
    else warn(`源泉税率 ${t.withholdingPct}% で出します。${t.languageJa}版の相手国との租税条約の最新の税率と、居住者証明書等の手続を確かめてください`);
    if (t.legacy && !legacyAgreements(manual).length) warn("既存契約の承継をオンにしていますが、別表1 に既存契約の行がありません");
    if (t.legacy && !isoDay(manual[F.legacyCutoff])) warn("既存契約で精算済みの販売の締め日が空です（第16条第8項の日付が空欄で出ます）");
    if (t.dispute === "court") warn("裁判管轄は、相手国で判決を執行できないことがあります。仲裁を選ばない理由を確かめてください");
    if (text(manual[F.arbitration]) === OTHER && !text(manual[F.arbitrationEn])) warn("仲裁機関（手入力・英語）が空です");
    if (/[぀-ヿ一-鿿]/.test(String(values.leeName)) || /[぀-ヿ一-鿿]/.test(String(values.leeAddr))) warn("ライセンシーの名称・住所に日本語が入っています。英文の正本に出るので英語表記で入れてください");
  }
  if (key === INTL_LICENSE_ADDENDUM_KEY) {
    const s = addendumSettings(context, manual);
    const works = addendumWorks(manual, s);
    if (!works.length) warn("許諾作品がありません。「行を足す」で作品を 1 行以上入れてください");
    for (const w of works) {
      const lacks = [!w.workId ? "作品（台帳）" : "", w.printPrice === null ? "紙版の販売定価" : "",
        !w.copyright ? "著作権表示" : "", !w.authors ? "著者・制作者" : ""].filter(Boolean);
      if (lacks.length) warn(`${w.index + 1}. ${w.title || "（作品名なし）"}：${lacks.join("・")}が空です`);
    }
    if (!s.masterNo) warn("基本契約の番号が決まりません。文書に基本契約を付けるか、「基本契約の番号」を入れてください");
  }
  if (key === INTL_LICENSE_INVOICE_KEY) {
    const s = invoiceSettings(context, manual);
    if (!invoiceItems(manual, s.currency).length) warn("品目がありません。作品追加覚書の条件明細を載せるか、品目を手で入れてください");
    if (!s.bankEn) warn("振込先が空です。基本契約の受取口座が台帳に無いときは欄で入れてください");
  }
  return out;
}
