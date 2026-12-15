/**
 * 出版等利用許諾条件書（pub_license_terms_v3）。
 *
 * V2 の pub_license_terms は許諾料を「1枚に1つ」しか書けなかった（本文の
 * 対価の条に料率を差し込む作り）。実際の条件書は1枚に20作品が並び、紙と
 * 電子で料率が違う。そこで V3 のひな形は：
 *
 *   ・対象著作物の一覧に「紙 料率／独占区分」「電子 料率／独占区分」の列を持つ
 *   ・対価の条は固定文言にして、一覧の欄を参照する
 *   ・作品ごとの取り決め（初版部数など）は一覧の備考に書く
 *
 * 一覧の行は条件明細から組む。作品1点＝条件2本（媒体＝紙／電子）で、
 * 同じ作品の2本を1行に畳む。電子の条件が無い作品は「—」。V1・V2 は
 * この表を人が手で打っていた（打った内容は台帳に戻らない）。V3 は台帳が
 * 先にあるので、紙は台帳の写しになる。
 *
 * 甲＝許諾者＝取引先（著作権者）、乙＝被許諾者＝当社。条件は IN（当社が
 * 受ける許諾）で、振込先は取引先の口座。
 */

import { inLieuPaidNote } from "../conditions/royalty-in-lieu.js";
import {
  LUMP_PAY_ARTICLE_TEXT, hasLump, hasRoyalty, isLumpNote, lumpFeeArticleText, lumpRateText, lumpScheduleText, lumpTotal,
  readPubFeeMode, yenText, type LumpInstallment, type PubFeeMode
} from "./pub-lump.js";
import type { TemplateVariable } from "./binding.js";
import type { Warning } from "./preflight.js";
import { type PubMedia, pubMediaOfScopes } from "../core/pub-media.js";
import { sublicenseKindLabel } from "../core/condition-usage.js";
import { isSublicensingUsage, pubMediaOfUsage } from "../core/condition-usage.js";
import { renewalLabel, renewalOf } from "../conditions/renewal.js";
import { agreementDatedTitle, contextMasterAgreement } from "./legacy-variables.js";

export const PUB_TERMS_KEY = "pub_license_terms_v3";
/**
 * 別紙形式。作品が多い条件書で使う。
 *
 * 一覧を第１条に置くと、作品 80 点では条文の前に表が 4 ページ半続き、相手が
 * 先に読みたい条文が 5 ページ目になる。別紙形式は本文（条文と署名欄）を
 * 2 ページで閉じ、一覧を「別紙1」として後ろに出す。
 * 作品が数点なら一覧が前にあるほうが読みやすいので、両方を残して選ばせる。
 * 項目・値の出どころ・一覧の組み方は同じで、本文の組み方だけが違う。
 */
export const PUB_TERMS_ANNEX_KEY = "pub_license_terms_v3_annex";
/**
 * 作品ごとに番号を持つ条件書（A4 横。DucQrews の条件書をひな形にしたもの）。
 *
 * 1 枚の紙に作品を何点も並べ、作品ごとに個別利用許諾番号（作品の個別契約＝基本契約の下の
 * supplement の番号。ARC-PUBT-…）を振る。紙そのものの番号は別の頭（ARC-PUBS-…）。
 * 料率・期間・地域は紙 1 枚で 1 つ（作品で違うものは別の紙に分ける。警告で知らせる）。
 * 条文のうち、支払時期・共著者分の支払・旧合意・特記事項などは文書ごとに直せる文言（初期値あり）。
 */
export const PUB_TERMS_MULTI_KEY = "pub_license_terms_multi";
/**
 * V5・出版（一覧形式／別紙形式）。著作物利用許諾基本契約書V5（license_master_v5）の個別条件書。
 * 体裁はボードゲームの V5（individual_license_terms_v5）と同じで、差し込みは V3 と同じ（pubTermsPatch）。
 * 07 に事業別条項（出版に関する定め）がある。旧基本契約（出版許諾契約書など）の相手先は V3 のまま。
 */
export const PUB_TERMS_V5_KEY = "pub_license_terms_v5";
export const PUB_TERMS_V5_ANNEX_KEY = "pub_license_terms_v5_annex";
/**
 * 出版・収録作品リスト方式（画集・アンソロジー。documents/pub-collected.ts）。対象出版物（書目）は V5 の条件書と同じく
 * 条件明細から組み、収録する著作物は別紙「収録作品リスト」に置いて、改訂リストで足し引きする。
 * 条件書版は基本契約V5 の下、独立版は基本契約なし（一般条項を本文に持つ）。
 */
export const PUB_COLLECTED_TERMS_KEY = "pub_collected_terms_v5";
export const PUB_COLLECTED_LICENSE_KEY = "pub_collected_license";
export const PUB_COLLECTED_KEYS: readonly string[] = [PUB_COLLECTED_TERMS_KEY, PUB_COLLECTED_LICENSE_KEY];
export const isPubCollectedTemplate = (templateKey: string): boolean => PUB_COLLECTED_KEYS.includes(templateKey);
/** 出版許諾契約書（共著用・基本契約なしの 1 通。documents/coauthor-license.ts）。書目は V5 の条件書と同じく条件明細から。 */
export const PUB_COAUTHOR_LICENSE_KEY = "pub_coauthor_license";
export const PUB_TERMS_V5_KEYS: readonly string[] = [PUB_TERMS_V5_KEY, PUB_TERMS_V5_ANNEX_KEY, ...PUB_COLLECTED_KEYS, PUB_COAUTHOR_LICENSE_KEY];
export const isPubTermsV5 = (templateKey: string): boolean => PUB_TERMS_V5_KEYS.includes(templateKey);
export const PUB_TERMS_KEYS: readonly string[] = [PUB_TERMS_KEY, PUB_TERMS_ANNEX_KEY, PUB_TERMS_MULTI_KEY, ...PUB_TERMS_V5_KEYS];
/** 作品ごとに番号を持つ条件書か。 */
export const isPubTermsMulti = (templateKey: string): boolean => templateKey === PUB_TERMS_MULTI_KEY;
export const isPubTermsTemplate = (templateKey: string): boolean => PUB_TERMS_KEYS.includes(templateKey);
/** 別紙形式か（本文の組み方の違い。警告の出し分けに使う）。 */
export const isPubTermsAnnex = (templateKey: string): boolean =>
  templateKey === PUB_TERMS_ANNEX_KEY || templateKey === PUB_TERMS_V5_ANNEX_KEY;

/** これを超えたら別紙形式を勧める作品数。A4 縦で本文の前に表が1ページ以上続く目安。 */
export const PUB_TITLES_ANNEX_HINT = 12;

/**
 * どちらのひな形を選ぶかの手がかり（A-038）。
 *
 * 以前はひな形の名前に「作品が少ないとき／多いとき」を入れていたが、名前は
 * 文書の一覧の「種別」の列にも出るので、狭い欄では表が壊れる。名前は形式だけ
 * にして、手がかりはひな形を選ぶところに出す。
 */
export const PUB_TERMS_TEMPLATE_HINT: Record<string, string> = {
  [PUB_TERMS_KEY]: `作品が少ないとき向け。対象著作物の一覧が第１条に出る（${PUB_TITLES_ANNEX_HINT} 点あたりまで）`,
  [PUB_TERMS_ANNEX_KEY]: "作品が多いとき向け。条文を先に読み切れるよう、一覧は末尾の別紙1に出る",
  [PUB_TERMS_MULTI_KEY]: "作品ごとに個別利用許諾番号を振る形（A4 横）。料率・期間が同じ作品を 1 枚にまとめる",
  [PUB_TERMS_V5_KEY]: `基本契約V5の相手先向け。作品が少ないとき（一覧が01に出る。${PUB_TITLES_ANNEX_HINT} 点あたりまで）`,
  [PUB_TERMS_V5_ANNEX_KEY]: "基本契約V5の相手先向け。作品が多いとき（一覧は末尾の別紙1に出る）",
  [PUB_COLLECTED_TERMS_KEY]: "画集・アンソロジー向け（基本契約V5の相手先）。書目は条件明細から、収録する作品は別紙「収録作品リスト」。決定後は改訂リストで足し引きする",
  [PUB_COLLECTED_LICENSE_KEY]: "画集・アンソロジー向け（基本契約なしの単発の取引）。一般条項を本文に持つ。収録する作品は別紙「収録作品リスト」",
  [PUB_COAUTHOR_LICENSE_KEY]: `共著の作品向け（基本契約なしの 1 通。共著者 1 人に 1 通）。料率は本人の取り分で出る。別紙は無い（${PUB_TITLES_ANNEX_HINT} 点あたりまで）`
};

/** 一覧の行の欄。画面の行編集（LineItems の pub_titles）と本文が同じ名前を読む。 */
export const PUB_TITLES_FIELD = "pub_titles";

type Data = Record<string, any>;

const text = (value: unknown) => (value == null ? "" : String(value).trim());
const list = (value: unknown): Data[] =>
  Array.isArray(value) ? value.filter((x): x is Data => Boolean(x) && typeof x === "object") : [];
const number = (value: unknown): number | null => {
  if (value == null || String(value).trim() === "") return null;
  const parsed = Number.parseFloat(String(value).replace(/[^0-9.-]/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
};
/**
 * 料率の桁（小数点以下）。null は第4位まで（料率は百万分率で持つので、第4位まで出せば切れない）。
 * V5 の出版の条件書は第3位まで（pubTermsPatch・行の種の中だけ 3 にする。同期の処理なので呼び出しをまたがない）。
 */
let rateDigits: number | null = null;
/** 料率の表記。小数は残す（8.5%・10.9091%）。末尾の 0 は書かない。無ければ「—」。 */
export const percentText = (value: unknown): string => {
  const n = number(value);
  return n == null ? "—" : `${+n.toFixed(rateDigits ?? 4)}%`;
};

// ---------------------------------------------------------------------------
// ひな形の項目
// ---------------------------------------------------------------------------

/**
 * 契約単位の項目。一覧の外にあるもの。
 *
 * 期間・更新・地域・言語は条件明細から文案を作る（suggestions）。支払時期は
 * ひな形の既定値を入れておき、違う契約だけ人が直す。
 */
export const PUB_TERMS_VARIABLES: TemplateVariable[] = [
  { name: "条件書番号", label: "条件書番号", group: "I. 基本情報",
    dbField: "auto.docNumber", noGuess: true },
  { name: "締結日", label: "締結日", type: "date", group: "I. 基本情報", required: true,
    dbField: "auto.today", noGuess: true },
  { name: "基本契約番号", label: "基本契約番号", group: "I. 基本情報", from: "masterAgreement.no" },
  { name: "基本契約名", label: "基本契約名", group: "I. 基本情報", from: "masterAgreement.datedTitle",
    // 「◯年◯月◯日付 …基本契約書」。日付は記録の締結日。締結版の契約書の日付と違うときは、この文書だけ上書きできる。
    overridable: true,
    helpText: "基本契約の記録の締結日と名前から入ります。締結版の契約書の日付が違うときは「上書きする」で、この文書だけ直せます" },
  { name: "署名欄", label: "署名欄（末尾の記名押印欄）", type: "select", options: ["表示する", "表示しない"],
    group: "I. 基本情報", noGuess: true, default: "表示する",
    helpText: "基本契約と一括で電子署名する場合は「表示しない」にすると、基本契約側の署名欄だけになります。" },

  { name: "許諾者名称", label: "許諾者（甲）名称", group: "II. 許諾者（甲）", required: true,
    from: "condition.counterparty.name" },
  { name: "許諾者住所", label: "許諾者（甲）住所", type: "textarea", group: "II. 許諾者（甲）",
    from: "condition.counterparty.address" },
  { name: "許諾者代表者名", label: "許諾者（甲）代表者名", group: "II. 許諾者（甲）",
    dbField: "vendor.vendor_rep_line", noGuess: true,
    helpText: "取引先の代表者の肩書と氏名（代表取締役 ◯◯）。個人の許諾者なら空のままでよい" },
  { name: "許諾者登録番号", label: "許諾者（甲）登録番号（T番号）", group: "II. 許諾者（甲）",
    from: "condition.counterparty.invoiceNo", helpText: "適格請求書発行事業者でなければ空のまま" },
  // 通知先は 部署 ／ 氏名 ／ メール ／ 電話 の 1 行。画面は 4 つの欄で編集する（type: contact）。
  { name: "許諾者連絡先", label: "許諾者（甲）通知先", type: "contact", group: "II. 許諾者（甲）",
    dbField: "vendor.contact_line", noGuess: true,
    helpText: "取引先の主担当（個人は本人）が入ります。違う人にするなら上書きする" },

  { name: "被許諾者名称", label: "被許諾者（乙）名称", group: "III. 被許諾者（乙）", required: true,
    from: "company.name" },
  { name: "被許諾者住所", label: "被許諾者（乙）住所", type: "textarea", group: "III. 被許諾者（乙）",
    from: "company.address" },
  { name: "被許諾者代表者名", label: "被許諾者（乙）代表者名", group: "III. 被許諾者（乙）",
    from: "company.rep" },
  { name: "被許諾者登録番号", label: "被許諾者（乙）登録番号（T番号）", group: "III. 被許諾者（乙）",
    from: "company.invoiceNo" },
  { name: "被許諾者連絡先", label: "被許諾者（乙）通知先", type: "contact", group: "III. 被許諾者（乙）",
    dbField: "staff.contact_line", noGuess: true,
    helpText: "案件の担当者（部署・氏名・メール・電話）が入ります。違う人にするなら上書きする" },

  { name: "許諾開始日", label: "許諾開始日", type: "date", group: "IV. 許諾期間・地域・言語", required: true,
    noGuess: true, helpText: "空なら条件明細の開始日のいちばん早い日" },
  { name: "許諾終了日", label: "許諾終了日", type: "date", group: "IV. 許諾期間・地域・言語",
    noGuess: true, helpText: "空なら条件明細の終了日のいちばん遅い日。どの条件にも無ければ期間の定めなし" },
  { name: "自動更新", label: "自動更新", type: "select", options: ["する", "しない"],
    group: "IV. 許諾期間・地域・言語", noGuess: true, default: "する" },
  // 既定（1年・1か月）は本文の側で補う。欄に既定を持たせると、決定のときの最初の束縛で既定が
  // 入り、条件の更新の単位（3年など）・契約の通知月数の文案が負けていた（一括で作った条件書）。
  { name: "更新期間", label: "更新の単位", group: "IV. 許諾期間・地域・言語", noGuess: true,
    helpText: "空なら条件の更新の単位（揃っていれば。3年など）、無ければ1年" },
  { name: "終了通知期限", label: "終了の通知期限（満了の何か月前）", group: "IV. 許諾期間・地域・言語",
    noGuess: true, helpText: "契約（合意）に更新通知の月数があればそれが入ります。無ければ1か月" },
  { name: "許諾地域", label: "許諾地域", type: "regions", group: "IV. 許諾期間・地域・言語", noGuess: true,
    helpText: "空なら条件明細の地域。どの条件にも無ければ全世界" },
  { name: "許諾言語", label: "許諾言語", type: "languages", group: "IV. 許諾期間・地域・言語", noGuess: true,
    helpText: "空なら条件明細の言語。どの条件にも無ければ日本語" },

  // 翻訳の立て付け（A-034）。同じ「翻訳版の出版」でも、相手によって
  // 「乙が窓口で再許諾する」と見るか「翻訳は二次的著作物だ」と見るかが違う。
  // 許諾料の計算（受領対価 × 料率）はどちらも同じで、条文の書き方だけが変わる。
  { name: "翻訳の扱い", label: "翻訳の扱い（条文の立て付け）", type: "select",
    options: ["再許諾", "二次的著作物"], group: "V. 許諾料・支払", noGuess: true, default: "再許諾",
    helpText: "「再許諾」＝乙が窓口として第三者に出させる書き方。「二次的著作物」＝翻訳権（著作権法27条）と28条の権利で書く書き方（取引先がこちらを求めるとき）。"
      + "許諾料はどちらも 受領する対価（税抜）× 料率 で変わりません。算定の細目は備考欄・特記事項に書きます" },
  { name: "翻訳物の在庫販売期間", label: "終了後に翻訳物の在庫を販売できる期間",
    group: "V. 許諾料・支払", noGuess: true, default: "6か月",
    helpText: "「翻訳の扱い」が二次的著作物のときだけ第３条に出ます" },
  { name: "翻訳版取り分", label: "翻訳版の許諾料（再許諾対価に対する %）", type: "number",
    group: "V. 許諾料・支払", noGuess: true,
    helpText: "翻訳版の条件明細があればそちらが使われます。条件明細が無いときだけ、この % で第４条を書きます" },
  { name: "紙の支払時期", label: "紙媒体の支払時期", group: "V. 許諾料・支払", noGuess: true,
    default: "翌月末日", helpText: "「刷部数確定の都度、◯◯までに支払う」の◯◯。紙の条件明細の支払条件から入る（変えるなら条件明細を直す）" },
  { name: "電子の集計期間", label: "電子書籍の集計期間", group: "V. 許諾料・支払", noGuess: true,
    default: "7月1日〜翌年6月30日", helpText: "電子の条件明細の支払条件から入る（変えるなら条件明細を直す）" },
  { name: "電子の支払時期", label: "電子書籍の支払時期", group: "V. 許諾料・支払", noGuess: true,
    default: "10月末日", helpText: "電子の条件明細の支払条件から入る（変えるなら条件明細を直す）" },
  { name: "翻訳版の支払時期", label: "翻訳版の支払時期", group: "V. 許諾料・支払", noGuess: true,
    default: "翌々月末日", helpText: "「乙が再許諾先から対価を受領した日の◯◯までに」の◯◯。翻訳版の条件明細の支払条件から入る" },

  { name: "特記事項", label: "特記事項", type: "textarea", group: "VI. 特記事項", noGuess: true,
    default: "本条件書は電子署名により締結し、電磁的記録をもって原本とする。" },

  // 一覧そのもの。画面は行の編集欄を出すので、手入力の項目一覧には並べない。
  { name: PUB_TITLES_FIELD, label: "対象著作物", type: "array", group: "VII. 対象著作物" }
];

// ---------------------------------------------------------------------------
// 一覧の行（条件明細から組む）
// ---------------------------------------------------------------------------

/** 条件1本の媒体。利用形態（A-027）が先、無ければ範囲の media から。 */
export const mediaOfCondition = (condition: Data): PubMedia | null =>
  pubMediaOfUsage(condition?.usageType) ?? pubMediaOfScopes(condition?.scopes?.media);

/**
 * 条件明細の支払条件から、条件書の支払の表に入る語を読む。
 *
 * 条件書の表は「毎年{集計期間}を集計期間とし、{支払時期}までに支払う。」（電子）、
 * 「刷部数確定の都度、{支払時期}までに支払う。」（紙）、「再許諾先から対価を受領した日の
 * {支払時期}までに」（翻訳版）。条件明細の支払条件は計算書の回と支払期日が読む文なので、
 * 紙面はそこから写す（別々に持つと、紙面と実際に回す時期が食い違う）。
 * 読めない書き方なら null（画面の欄に任せ、警告を出す）。
 */
export interface PubPaymentTerms { period?: string; pay?: string }
const MONTH_DAY = /(翌々?月|当月|\d{1,2}月)(末日|\d{1,2}日)/;
export function readPubPaymentTerms(terms: unknown, media: "print" | "digital" | "translation"): PubPaymentTerms | null {
  const s = text(terms).normalize("NFKC").replace(/\s+/g, "").replace(/~|～/g, "〜");
  if (!s) return null;
  if (media === "digital") {
    // 集計期間は 1 つ（年 1 回）でも複数（年 2 回・年 4 回。「及び」「、」でつなぐ）でもよい。
    const at = s.indexOf("を集計期間とし");
    if (at < 0) return null;
    const head = s.slice(0, at);
    const period = head.includes("毎年") ? head.slice(head.lastIndexOf("毎年") + 2) : head;
    if (!/^\d{1,2}月\d{1,2}日〜/.test(period)) return null;
    const pay = /^[、,]?(.+?)まで(?:に)?支払/.exec(s.slice(at + "を集計期間とし".length));
    return pay ? { period, pay: pay[1] } : null;
  }
  const explicit = /(?:都度|受領した日の)[、,]?(.+?)まで(?:に)?支払/.exec(s);
  if (explicit) return { pay: explicit[1] };
  const m = MONTH_DAY.exec(s);
  return m ? { pay: `${m[1]}${m[2]}` } : null;
}

/** V5 の 05 支払時期の既定の文（条件明細の支払条件が読めないとき）。 */
export const V5_PRINT_PAY_DEFAULT = "刷ごとに、当該刷の刊行日（増刷は発行日）を含む月の翌月末日までに支払う。";
export const V5_DIGITAL_PAY_DEFAULT = "毎年1月1日〜3月31日、4月1日〜6月30日、7月1日〜9月30日及び10月1日〜12月31日を集計期間とし、"
  + "乙は、各集計期間について再許諾先（配信事業者）から受領した報告に基づき、当該集計期間の翌四半期の末日までに支払う。";

/** V5 の 05「紙媒体出版」の行。pay は条件明細の支払条件から読んだ語（「翌月末日」など）。 */
export function v5PrintPayText(pay?: string | null): string {
  const p = text(pay);
  if (!p) return V5_PRINT_PAY_DEFAULT;
  return /^(翌|当月)/.test(p) ? `刷ごとに、当該刷の刊行日（増刷は発行日）を含む月の${p}までに支払う。` : `刷ごとに、${p}までに支払う。`;
}

/**
 * V5 の 05「電子書籍配信」の行。period・pay は条件明細の支払条件から読んだ語
 * （年 1 回「7月1日〜翌年6月30日」「10月末日」、年 4 回「1月1日〜3月31日、…」「各集計期間の末日の翌々月末日」）。
 */
export function v5DigitalPayText(period?: string | null, pay?: string | null): string {
  const a = text(period), b = text(pay);
  if (!a || !b) return V5_DIGITAL_PAY_DEFAULT;
  return `毎年${a}を集計期間とし、乙は、各集計期間について再許諾先（配信事業者）から受領した報告に基づき、${b}までに支払う。`;
}

/**
 * 載っている条件の支払条件から、紙・電子・翻訳版それぞれの語を 1 つに決める。
 * 同じ媒体で読めた語が食い違えば、いちばん多いもの（同数なら先の条件）を使い、食い違いを返す。
 */
export function pubPaymentFromConditions(conditions: Data[]): {
  payPrint?: string; digitalPeriod?: string; payDigital?: string; payTranslation?: string;
  unreadable: string[]; conflicts: string[];
} {
  const out: ReturnType<typeof pubPaymentFromConditions> = { unreadable: [], conflicts: [] };
  const buckets: Record<string, Array<{ no: string; value: string }>> = { payPrint: [], digitalPeriod: [], payDigital: [], payTranslation: [] };
  for (const c of conditions) {
    const media = mediaOfCondition(c);
    if (!media) continue;
    const kind = isTranslationCondition(c) ? "translation" : media === "digital" ? "digital" : "print";
    const raw = text(c.paymentTerms);
    if (!raw) continue;
    const read = readPubPaymentTerms(raw, kind);
    const no = text(c.conditionNo) || `#${c.id}`;
    if (!read) { out.unreadable.push(`${no}（${raw}）`); continue; }
    if (kind === "digital") {
      if (read.period) buckets.digitalPeriod.push({ no, value: read.period });
      if (read.pay) buckets.payDigital.push({ no, value: read.pay });
    } else if (read.pay) {
      buckets[kind === "print" ? "payPrint" : "payTranslation"].push({ no, value: read.pay });
    }
  }
  const label: Record<string, string> = { payPrint: "紙の支払時期", digitalPeriod: "電子の集計期間", payDigital: "電子の支払時期", payTranslation: "翻訳版の支払時期" };
  for (const [key, rows] of Object.entries(buckets)) {
    if (!rows.length) continue;
    const counts = new Map<string, number>();
    for (const r of rows) counts.set(r.value, (counts.get(r.value) ?? 0) + 1);
    const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    (out as Record<string, unknown>)[key] = best;
    if (counts.size > 1) {
      out.conflicts.push(`${label[key]}が条件明細ごとに違います（${rows.map((r) => `${r.no}：${r.value}`).join("、")}）。紙面は「${best}」で出ます`);
    }
  }
  return out;
}

/** 翻訳版の再許諾か（A-033）。自社出版の紙・電子と分けて畳む。 */
export const isTranslationCondition = (condition: Data): boolean =>
  isSublicensingUsage(condition?.usageType);

/**
 * 再許諾の別途合意（A-033）。空は「要」扱い（黙って包括許諾にしない）。
 * 条件書の条文と一覧の印がこれで出し分かれる。
 */
export const consentLabel = (value: unknown): "不要" | "要" =>
  String(value ?? "") === "covered" ? "不要" : "要";

const exclusivityText = (condition: Data | undefined): string =>
  condition ? text(condition.exclusivityLabel
    ?? (condition.exclusivity === "exclusive" ? "独占"
      : condition.exclusivity === "non_exclusive" ? "非独占" : "")) : "";

/**
 * 作品でまとめる鍵。作品が無い条件（移行分にある）は名前でまとめる。
 * 作品も名前も違えば別の行。
 */
const titleKeyOf = (condition: Data): string =>
  condition.workId != null ? `work:${condition.workId}` : `name:${text(condition.name)}`;

/**
 * 版元・再許諾先（条件明細の対象の許諾先）の名前。空なら一律（相手を決めていない条件）。
 * 版元ごとに作者の料率が違う作品は、版元ごとに条件が立つ（紙出版（新紀元社）と紙出版（KADOKAWA））。
 */
export const targetNameOf = (condition: Data | null | undefined): string => text(condition?.targetPartyName);

/**
 * 一覧の行の鍵。作品 × 版元（自社で出す分＝紙・電子の条件の、対象の許諾先）。
 * 同じ作品でも版元が違えば別の行（料率・独占区分が版元ごとに違うので、1 行に畳めない）。
 * 版元を決めていない条件（一律）は今までどおり作品 1 点で 1 行。
 */
const rowKeyOf = (condition: Data): string => `${titleKeyOf(condition)}／to:${targetNameOf(condition)}`;

/**
 * 条件ごとの行の鍵。再許諾（翻訳版など）の条件は行を増やさず、作品の行の備考に出す：
 *   再許諾先と同じ版元の行があればその行（KADOKAWA が出す本と、KADOKAWA の先の再許諾は同じ行）。
 *   無ければ、版元を決めていない行（その作品に自社で出す条件が無ければ、再許諾だけの行）。
 */
function rowKeysOf(conditions: Data[]): Map<Data, string> {
  const usable = conditions.filter((c) => !rowBlockerOf(c));
  const ownKeys = new Set(usable.filter((c) => !isTranslationCondition(c)).map(rowKeyOf));
  const out = new Map<Data, string>();
  for (const c of usable) {
    out.set(c, !isTranslationCondition(c) || (targetNameOf(c) && ownKeys.has(rowKeyOf(c))) ? rowKeyOf(c) : `${titleKeyOf(c)}／to:`);
  }
  return out;
}

/** 版元からの再許諾の備考の頭（行の備考から古い文を落とすのに使う）。 */
export const PUBLISHER_SUBLICENSE_HEAD = "版元から再許諾";
/**
 * 版元からさらに再許諾している作品の備考（純粋関数。241）。「版元から再許諾：◯◯」、再許諾先が空なら「版元から再許諾あり」。
 * 紙・電子で再許諾先が違えば「紙 ◯◯・電子 △△」。どちらにも印が無ければ空。
 */
export function publisherSublicenseNote(own: Array<Data | undefined>): string {
  const marked = own.filter((c): c is Data => Boolean(c) && c!.publisherSublicense === true);
  if (!marked.length) return "";
  const names = [...new Set(marked.map((c) => text(c.publisherSublicensee)))];
  if (names.length === 1) return names[0] ? `${PUBLISHER_SUBLICENSE_HEAD}：${names[0]}` : `${PUBLISHER_SUBLICENSE_HEAD}あり`;
  return `${PUBLISHER_SUBLICENSE_HEAD}：${marked.map((c) => `${mediaOfCondition(c) === "digital" ? "電子" : "紙"} ${text(c.publisherSublicensee) || "（先は未記入）"}`).join("・")}`;
}

/**
 * 行の題名の下に出す版元の表示（対象出版物名の欄）。自社で出す分（紙・電子）の条件に版元があれば「◯◯ 版」
 * （計算書の作品欄「作品名（◯◯ 版）」と同じ呼び方）。版元を決めていない行は空。
 */
export function publisherLabelOf(own: Array<Data | undefined>): string {
  const name = own.map(targetNameOf).find(Boolean) ?? "";
  return name ? `${name} 版` : "";
}

/**
 * 再許諾の条件の再許諾先を、備考に添える形で（「（再許諾先：◯◯）」）。
 * 行の版元と同じ相手（版元の先の再許諾）なら、題名の下にもう出ているので添えない。
 */
export function sublicenseeNoteOf(own: Array<Data | undefined>, sub: Array<Data | undefined>): string {
  const publisher = own.map(targetNameOf).find(Boolean) ?? "";
  const names = [...new Set(sub.map(targetNameOf).filter((n) => n && n !== publisher))];
  return names.length ? `（再許諾先：${names.join("・")}）` : "";
}

/** 行に載せられる条件か。載せられない理由を返す（null なら載せられる）。 */
export function rowBlockerOf(condition: Data): string | null {
  const no = text(condition.conditionNo) || `#${condition.id}`;
  // 一括だけ（244）の条件は定額。それ以外は料率が要る。
  const lumpOnly = readPubFeeMode(condition.pubFeeMode) === "lump";
  if (lumpOnly ? text(condition.pricingModel) !== "fixed"
      : (text(condition.pricingModel) !== "revenue_rate" || number(condition.ratePct) == null)) {
    return `${no}：計算方式が料率ではありません（出版の許諾料は 定価×部数×料率。一括払いにするなら、条件の画面の「一括払い」で選んでください）`;
  }
  if (!mediaOfCondition(condition)) {
    return `${no}：利用形態（出版・紙／出版・電子）が入っていません。条件の編集で利用形態を選んでください`;
  }
  return null;
}

/**
 * 一覧の種。作品1点が1行。紙の条件と電子の条件を同じ行に畳む。
 *
 * 行に載せる文字（著作権表示・共同著作・備考）は条件明細に置き場所が無い
 * ので、備考だけ条件の備考から写し、あとは人が行で入れる。直した行は
 * manualInputs の pub_titles に残る。
 */
/** 今日（YYYY-MM-DD）。更新の回数を数える既定の基準日。 */
const todayStr = () => new Date().toISOString().slice(0, 10);

/**
 * 増刷時の非加算（2 版目以降の非加算。紙の条件の royalty_exempt_later_pct）の備考の 1 文。
 * 第４条は「印税対象部数は刷部数」としか言わないので、係数のある作品は一覧の備考で言う（旧契約の係数の引き継ぎ）。
 */
export const EXEMPT_NOTE_HEAD = "増刷時の印税対象部数は";
export function exemptLaterNote(pct: number | null | undefined): string {
  if (pct === null || pct === undefined || !(pct > 0)) return "";
  const rate = Number((100 - pct).toFixed(4));
  return `${EXEMPT_NOTE_HEAD}刷部数の${rate}%（非加算 ${Number(pct.toFixed(4))}%）`;
}

/** 電子の料率の基準が乙の入金額（受領額）の作品に添える備考の 1 文（第４条がこれを指す）。 */
export const RECEIPTS_NOTE = "電子の料率は乙の入金額に対する率";

/**
 * 条件の許諾期間の終期（自動更新を基準日まで数えた、いまの期間の終わり）の最大。
 * 第３条の「許諾期間 … 〜 終期」は作品ごとの期間の外包みなので、更新前の終了日の最大では
 * 一覧の終期（更新後）より早い日が出る。
 */
export function latestRenewedEnd(conditions: Data[], asOf: string): string {
  return conditions.map((c) => {
    if (!text(c.termEnd)) return "";
    return renewalOf({
      termStart: text(c.termStart) || null, termEnd: text(c.termEnd) || null,
      autoRenew: c.autoRenew === true, renewMonths: number(c.renewMonths),
      renewStoppedOn: text(c.renewStoppedOn) || null
    }, asOf).currentEnd ?? "";
  }).filter(Boolean).sort().at(-1) ?? "";
}

/** 百万分率を %（小数 4 桁まで、末尾の 0 なし）に。 */
const ppmPct = (ppm: number) => String(Number((ppm / 10000).toFixed(4)));
/** 百万分率の料率（実質の料率）の表記。V5 は第3位まで。取り分（按分の比率）は ppmPct のまま。 */
const ppmRatePct = (ppm: number) => String(Number((ppm / 10000).toFixed(rateDigits ?? 4)));

/** 共同著作の取り分の文（「作家B 66.67%・作家C 33.33%」。代表が分配なら頭に付す）。取り分が無ければ空。 */
export function sharesText(condition: Data | null | undefined): string {
  const shares = list(condition?.shares);
  if (!shares.length) return "";
  const representative = text(condition?.distribution) === "representative";
  // 許諾者経由（221）の人は「（許諾者から）」を添える（当社から直接払う条件のときだけ）。
  const body = shares.map((s) => `${text(s.name)} ${ppmPct(number(s.sharePpm) ?? 0)}%${!representative && s.viaCounterparty === true ? "（許諾者から）" : ""}`).join("・");
  return `${text(condition?.distribution) === "representative" ? "代表が分配：" : ""}${body}`;
}

/** 備考に出す「だれが共著者等に分配するか」の文の頭。人が備考に書いた同じ文は、これで見分けて落とす。 */
export const DISTRIBUTION_NOTE_HEAD = "分配：";
export const DISTRIBUTION_NOTE = {
  representative: `${DISTRIBUTION_NOTE_HEAD}許諾者から分配`,
  direct: `${DISTRIBUTION_NOTE_HEAD}被許諾者から直接分配`
} as const;

/**
 * 備考の「分配：…」。共著の取り分がある条件だけを見る（取り分が無ければ空）。
 * 紙・電子などで分け方が違えば「分配：紙は許諾者から・電子は被許諾者から直接」のように媒体ごとに。
 */
export function distributionNoteOf(conditions: Array<{ media: string; condition: Data | undefined }>): string {
  const withShares = conditions.filter((x) => x.condition && list(x.condition.shares).length > 0);
  if (!withShares.length) return "";
  // 分け方の言い方。当社から直接払う条件でも、許諾者経由（221）の人がいればその人の分は許諾者から。
  //   全員が許諾者経由 → 許諾者から分配／一部 → 「ハーベストバレー分は許諾者から、ほかは被許諾者から直接分配」
  const phraseOf = (c: Data): { full: string; short: string } => {
    if (text(c.distribution) === "representative") return { full: "許諾者から分配", short: "許諾者から" };
    const cp = number(c.counterpartyId);
    const others = list(c.shares).filter((s) => number(s.partyId) !== cp);
    const via = others.filter((s) => s.viaCounterparty === true).map((s) => text(s.name));
    if (via.length && via.length === others.length) return { full: "許諾者から分配", short: "許諾者から" };
    if (!via.length) return { full: "被許諾者から直接分配", short: "被許諾者から直接" };
    const head = `${via.join("・")}分は許諾者から、ほかは被許諾者から直接`;
    return { full: `${head}分配`, short: head };
  };
  const phrases = withShares.map((x) => ({ media: x.media, ...phraseOf(x.condition!) }));
  if (new Set(phrases.map((p) => p.full)).size === 1) return `${DISTRIBUTION_NOTE_HEAD}${phrases[0]!.full}`;
  return `${DISTRIBUTION_NOTE_HEAD}${phrases.map((p) => `${p.media}は${p.short}`).join("・")}`;
}

/** 許諾者経由（221）の人がいるか。いれば、許諾者が取り分に入っていなくても全額が無いわけではない。 */
const hasVia = (c: Data): boolean =>
  text(c.distribution) !== "representative" && list(c.shares).some((s) => s.viaCounterparty === true);

/**
 * 分配を受ける人の名前（作品ごとに番号を持つ条件書の「共著者等」欄）。割合は書かない
 * （配分割合は通知で変わりうるので、紙に固定しない）。許諾者（条件の相手先）その人は並べない。
 * 紙・電子・翻訳版で同じ人は 1 回だけ。
 */
export function coAuthorNames(...conditions: Array<Data | null | undefined>): string[] {
  const out: string[] = [];
  for (const c of conditions) {
    if (!c) continue;
    const owner = number(c.counterpartyId);
    for (const s of list(c.shares)) {
      if (owner != null && number(s.partyId) === owner) continue;
      const name = text(s.name).trim();
      if (name && !out.includes(name)) out.push(name);
    }
  }
  return out;
}

/**
 * 「共著者等」欄の文。契約当事者（許諾者）のほかにだれがいるかを、1 人 1 回ずつ並べる。
 *   ・まず、分配を受ける人（按分の相手先。登録した名前）
 *   ・次に、行の「第三者権利」に書いてある名前のうち、まだ出ていないもの。
 *     按分の相手先がいる行では、著作権表示に出ている名前（著者のペンネーム）は足さない
 *     （按分の相手先と同じ人を、登録名とペンネームで 2 回書くことになる）
 *   ・契約当事者その人は並べない。だれもいなければ「なし」
 * 名前の比べ方は、空白（全角・半角）を除いて同じなら同じ。
 */
export function jointNamesOf(shareNames: string[], thirdParty = "", copyright = "", contractingParty = ""): string {
  const norm = (v: string) => v.replace(/[\s\u3000]+/g, "");
  const self = norm(contractingParty);
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (name: string) => {
    const key = norm(name);
    if (!key || key === self || seen.has(key)) return;
    seen.add(key); out.push(name.trim());
  };
  for (const name of shareNames) add(name);
  // 著作権表示の名前（「著：力造／番棚葵」→ 力造・番棚葵）。
  const authors = new Set(copyright.split(/[／\/、,]/)
    .flatMap((part) => { const v = part.replace(/^[^：:]*[：:]/, ""); return [v, ...v.split(/[\s\u3000]+/)]; })
    .map(norm).filter(Boolean));
  const hasShares = out.length > 0;
  if (thirdParty.trim() && thirdParty.trim() !== "なし") {
    for (const part of thirdParty.split(/[／\/、,]/)) {
      if (hasShares && authors.has(norm(part))) continue;
      add(part);
    }
  }
  return out.join("、") || "なし";
}

/** 行に手で書いた共同著作の文（「作家B 66.67%・作家C 33.33%」）から、名前だけを取り出す。 */
export function namesOfSharesText(value: string, exclude = ""): string[] {
  const out: string[] = [];
  for (const part of value.replace(/^代表が分配：/, "").split(/[・、]/)) {
    const name = part.replace(/\s*[0-9０-９.．]+\s*[%％]\s*$/, "").trim();
    if (name && name !== exclude.trim() && !out.includes(name)) out.push(name);
  }
  return out;
}

/**
 * 同じ作品の紙と電子で、取り分の有無や中身が食い違う作品を名指しする（受取人宛ての料率が揃わない原因）。
 */
export function sharesMismatch(conditions: Data[]): string[] {
  const groups = new Map<string, Data[]>();
  for (const c of conditions) {
    if (rowBlockerOf(c) || isTranslationCondition(c)) continue;
    const key = rowKeyOf(c);
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  const out: string[] = [];
  for (const group of groups.values()) {
    const print = group.find((c) => mediaOfCondition(c) === "print");
    const digital = group.find((c) => mediaOfCondition(c) === "digital");
    if (!print || !digital) continue;
    const title = text(print.work?.title) || text(print.name);
    const np = list(print.shares).length, nd = list(digital.shares).length;
    if (np && !nd) out.push(`作品「${title}」は紙（${text(print.conditionNo) || `#${print.id}`}）に取り分があるのに電子（${text(digital.conditionNo) || `#${digital.id}`}）にはありません。電子の料率は全体の率のまま出ます。電子の条件明細にも同じ取り分を入れてください`);
    else if (!np && nd) out.push(`作品「${title}」は電子（${text(digital.conditionNo) || `#${digital.id}`}）に取り分があるのに紙（${text(print.conditionNo) || `#${print.id}`}）にはありません。紙の料率は全体の率のまま出ます。紙の条件明細にも同じ取り分を入れてください`);
    else if (np && nd && !sameSharesOf(print, digital)) out.push(`作品「${title}」は紙と電子で取り分が違います（紙：${sharesText(print)}／電子：${sharesText(digital)}）。意図したものでなければ揃えてください`);
  }
  return out;
}

/** 紙・電子で同じ按分か。 */
function sameSharesOf(a: Data | undefined, b: Data | undefined): boolean {
  const key = (c: Data | undefined) => list(c?.shares).map((s) => `${number(s.partyId)}:${number(s.sharePpm)}`).sort().join("|");
  return key(a) === key(b);
}

/** 紙と電子の両方の取り分。同じなら 1 つ、違えば「紙：…／電子：…」。 */
export function mediaSharesText(print: Data | undefined, digital: Data | undefined): string {
  if (print && digital && list(print.shares).length && list(digital.shares).length && !sameSharesOf(print, digital)) {
    return `紙：${sharesText(print)}／電子：${sharesText(digital)}`;
  }
  return sharesText(digital ?? print);
}

/** 受取人（甲）の取り分（百万分率）。その条件の取り分に入っていなければ null。 */
function payeeShareOf(payee: Data | null | undefined, condition: Data | undefined): number | null {
  const partyId = number(payee?.partyId);
  if (partyId == null || !condition) return null;
  const share = list(condition.shares).find((s) => number(s.partyId) === partyId);
  return share ? number(share.sharePpm) ?? null : null;
}

/**
 * 許諾者の取り分を料率で言う備考の 1 文（作品ごとに番号を持つ条件書）。
 * 「紙 取り分 10.3125%（全体 11%）／電子 取り分 15%（全体 16%）」。だれに按分するかは書かない。
 * 取り分は条件の按分（condition_shares）のうち、条件の相手先（許諾者）の分。按分の無い作品は空。
 */
export function licensorShareNote(print: Data | undefined, digital: Data | undefined): string {
  const one = (label: string, c: Data | undefined): string => {
    if (!c || !list(c.shares).length) return "";
    const whole = number(c.ratePct);
    if (whole == null) return "";
    const partyId = number(c.counterpartyId);
    const own = list(c.shares).find((s) => number(s.partyId) === partyId);
    // 許諾者（代表）が全額を共著者等に分配する条件は、許諾者の取り分を書かない（「0%」と書かない）。
    // 許諾者経由の人の分だけを預かる条件（許諾者自身の取り分は無い）も同じ。
    if (!own && (text(c.distribution) === "representative" || hasVia(c))) return "";
    const ppm = number(own?.sharePpm) ?? 0;
    return `${label} 取り分 ${ppmRatePct(Math.round((whole * ppm) / 100))}%（全体 ${percentText(whole)}）`;
  };
  return [one("紙", print), one("電子", digital)].filter(Boolean).join("／");
}

/** 按分があるのに、許諾者（条件の相手先）の取り分が無い条件（取り分 0% で出る）。 */
export function licensorShareMissing(c: Data | undefined): boolean {
  if (!c || !list(c.shares).length) return false;
  // 許諾者から分配する条件で許諾者が入っていないのは、全額を分配する意図（警告しない）。
  if (text(c.distribution) === "representative" || hasVia(c)) return false;
  const partyId = number(c.counterpartyId);
  return !list(c.shares).some((s) => number(s.partyId) === partyId);
}

/**
 * 受取人（甲）の取り分の文（「甲の取り分 25%」）。一覧の「共同著作」欄に添える。
 * 媒体ごとの率は料率の欄（payeeRateText）に出すので、ここでは繰り返さない。受取人でなければ空。
 */
export function payeeShareText(payee: Data | null | undefined, print: Data | undefined, digital: Data | undefined): string {
  const p = payeeShareOf(payee, print);
  const d = payeeShareOf(payee, digital);
  if (p != null && d != null && p !== d) return `甲の取り分 紙 ${ppmPct(p)}%・電子 ${ppmPct(d)}%`;
  const ppm = d ?? p;
  return ppm == null ? "" : `甲の取り分 ${ppmPct(ppm)}%`;
}

/**
 * 受取人（甲）宛ての料率の欄。甲に帰属する率を主にし、括弧で対象著作物全体の料率を添える
 * （「2.5%（全体 10%）」）。全体の率だけを出すと、一覧の合計許諾料と読み違える。
 * 受取人でないか、その条件の取り分に入っていなければ全体の率そのもの。
 */
export function payeeRateText(payee: Data | null | undefined, condition: Data | undefined): string {
  if (!condition) return "—";
  const whole = number(condition.ratePct);
  if (whole == null) return "—";
  const ppm = payeeShareOf(payee, condition);
  if (ppm == null) return percentText(whole);
  return `${ppmRatePct(Math.round((whole * ppm) / 100))}%（全体 ${percentText(whole)}）`;
}

/** 条件の一括の回（文脈で付けたもの。244）。付いていなければ、定額（一括だけ）・前払保証（前払い）を 1 回として読む。 */
export function lumpInstallmentsOf(condition: Data | undefined): LumpInstallment[] {
  if (!condition) return [];
  const typed = list(condition.lumpInstallments) as LumpInstallment[];
  if (typed.length) return typed;
  const mode = readPubFeeMode(condition.pubFeeMode);
  const fallback = mode === "lump" ? number(condition.flatAmount) : mode === "lump_advance" ? number(condition.agAmount) : null;
  return fallback ? [{ seq: 1, amount: fallback, payRule: "after_release", payOn: null }] : [];
}

/**
 * 一覧の「紙」「電子」欄（料率。一括払い（244）なら一括の額を添える）。受取人宛ては一括の額も取り分で（全体を括弧で）。
 */
export function feeCellText(payee: Data | null | undefined, condition: Data | undefined): string {
  const rate = payeeRateText(payee, condition);
  const mode = readPubFeeMode(condition?.pubFeeMode);
  if (!condition || !hasLump(mode)) return rate;
  const total = lumpTotal(lumpInstallmentsOf(condition));
  const ppm = payeeShareOf(payee, condition);
  const amount = ppm == null ? yenText(total) : `${yenText(Math.round((total * ppm) / 1_000_000))}（全体 ${yenText(total)}）`;
  return lumpRateText(mode, rate, amount);
}

/** 紙・電子の条件の一括の回の備考（「紙の一括 300,000円（刊行日を含む月の翌月末日までに支払う）」）。 */
export function lumpNotesOf(print: Data | undefined, digital: Data | undefined): string[] {
  return ([[print, "print"], [digital, "digital"]] as const)
    .filter(([c]) => c && hasLump(readPubFeeMode(c.pubFeeMode)))
    .map(([c, media]) => lumpScheduleText(media, lumpInstallmentsOf(c)))
    .filter(Boolean);
}

/** V5 の料率の桁（第3位まで）で fn を動かす。v5 でなければ従来の桁。 */
export function withPubRateDigits<T>(v5: boolean, fn: () => T): T {
  const previous = rateDigits;
  rateDigits = v5 ? 3 : null;
  try {
    return fn();
  } finally {
    rateDigits = previous;
  }
}

export function pubTitleSeeds(context: Data): Data[] {
  const groups = new Map<string, Data[]>();
  for (const [condition, key] of rowKeysOf(list(context.conditions))) {
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(condition);
  }
  return [...groups.values()].map((group) => {
    const own = group.filter((c) => !isTranslationCondition(c));
    const trans = group.filter((c) => isTranslationCondition(c));
    const print = own.find((c) => mediaOfCondition(c) === "print");
    const digital = own.find((c) => mediaOfCondition(c) === "digital");
    // 翻訳版の再許諾（A-033）。紙・電子で率が違うので別々に持つ。
    const transPrint = trans.find((c) => mediaOfCondition(c) === "print");
    const transDigital = trans.find((c) => mediaOfCondition(c) === "digital");
    const head = print ?? digital ?? transPrint ?? transDigital ?? group[0];
    const title = text(head.work?.title) || text(head.name);
    // 対象出版物名は条件名。作品名と同じか、規則どおりの「作品名｜取引モデル」
    // なら空にして、紙に二重に出さない（規則名は台帳の都合で、出版物名ではない）。
    const name = text(head.name);
    const edition = name === title || name.startsWith(`${title}｜`) ? "" : name;
    // 初版分を発注書の報酬で払った作品（A-077/A-089）：条件の備考に書いていなくても、備考に 1 文を写す。
    const paid = [print, digital].find((c) => c && String(c.licenseFeeBasis) === "in_lieu");
    const paidNote = paid ? inLieuPaidNote({ price: paid.firstEditionPrice, copies: paid.firstEditionCopies,
                                             ratePct: paid.firstEditionRatePct, exemptCopies: paid.royaltyExemptFirstCopies }, rateDigits ?? undefined) : "";
    const exemptNote = exemptLaterNote(number(print?.royaltyExemptLaterPct));
    const receiptsNote = digital && String(digital.priceBasis) === "receipts" ? RECEIPTS_NOTE : "";
    // 一括払い（244）の回ごとの額と支払時期。
    const lumpNotes = lumpNotesOf(print, digital);
    const notes = [...new Set([paidNote, exemptNote, receiptsNote, ...lumpNotes, ...group.map((c) => text(c.notes))].filter(Boolean))].join("／");
    return {
      item_name: title,
      title,
      edition,
      // 版元（紙・電子の条件の対象の許諾先）。同じ作品の行を版元で見分ける。紙には対象出版物名の欄に「◯◯ 版」と出す（条件から引き直す）。
      publisher: [print, digital].map(targetNameOf).find(Boolean) ?? "",
      // 作品に持たせた著作権表示・第三者権利（A-027）。無ければ行で人が入れる。
      copyright: text(head.work?.copyrightNotice),
      // 作品の個別契約の番号（作品ごとに番号を持つ条件書の「条件書番号」欄）。紙・電子のどちらかが載っている個別契約。
      terms_no: text(print?.termsAgreementNo) || text(digital?.termsAgreementNo) || text(head.termsAgreementNo),
      third_party: text(head.work?.thirdPartyRights),
      // 発行日（刊行物の刊行日）。紙には出さない。一覧を発行日順に並べる種。
      published_on: text(head.work?.publishedOn),
      // 共同著作の取り分（A-068）。条件明細の写し。条件から出た行は紙に出すとき引き直す。
      co_authors: print || digital ? mediaSharesText(print, digital) : sharesText(head),
      note: notes,
      print_rate: print ? feeCellText(null, print) : "—",
      print_exclusivity: print ? exclusivityText(print) || "—" : "—",
      digital_rate: digital ? feeCellText(null, digital) : "—",
      digital_exclusivity: digital ? exclusivityText(digital) || "—" : "—",
      trans_print_rate: transPrint ? percentText(transPrint.ratePct) : "",
      trans_digital_rate: transDigital ? percentText(transDigital.ratePct) : "",
      // 別途合意の要否。紙と電子で違えば、要のほうに寄せる（厳しいほうで書く）。
      trans_consent: trans.length
        ? (trans.some((c) => consentLabel(c.sublicenseConsent) === "要") ? "要" : "不要") : "",
      // 許諾期間と自動更新（A-039）。期間は作品ごとに違うので一覧に出す。
      // 行を直したときは、この文字がそのまま紙に出る（条件を直すのが本筋）。
      term_label: renewalLabel({
        termStart: text(head.termStart) || null, termEnd: text(head.termEnd) || null,
        autoRenew: head.autoRenew === true,
        renewMonths: number(head.renewMonths), renewStoppedOn: text(head.renewStoppedOn) || null
      }, todayStr()),
      print_condition_id: print?.id ?? null,
      digital_condition_id: digital?.id ?? null,
      trans_print_condition_id: transPrint?.id ?? null,
      trans_digital_condition_id: transDigital?.id ?? null,
      // 手で足した行と見分ける。条件から出た行は料率を条件から引き直す。
      condition_ids: group.map((c) => c.id)
    };
  });
}

/**
 * 決定する前に見せる警告。
 *
 * 載せられない条件（料率でない・媒体が無い）は黙って落とさず名指しする。
 * 同じ作品に紙が2本あるのも同じ（どちらの料率を載せるか決められない）。
 */
export function pubTermsWarnings(context: Data, templateKey: string = PUB_TERMS_KEY): Warning[] {
  const out: Warning[] = [];
  const conditions = list(context.conditions);
  // 支払の表は条件明細の支払条件から写す。読めない書き方・食い違いは紙面の前に知らせる。
  const payment = pubPaymentFromConditions(conditions);
  for (const u of payment.unreadable) {
    out.push({ kind: "other", message: `条件明細の支払条件から支払の表の語を読めません：${u}。紙面は${isPubTermsV5(templateKey) ? "既定の文（紙は刷ごと翌月末日、電子は年 4 回・翌四半期の末日）" : "画面の欄（空なら既定）"}で出ます。条件明細の支払条件を「毎年7月1日〜翌年6月30日を集計期間とし、10月末日までに支払う。」の形にすると連動します` });
  }
  for (const c of payment.conflicts) out.push({ kind: "other", message: c });
  // V5：電子の算定の基礎（配信価格 × ダウンロード数／受領額）は条件明細ごとに選ぶ。未設定は配信価格の式で出るので名指しする。
  if (isPubTermsV5(templateKey)) {
    const unset = conditions.filter((c) => mediaOfCondition(c) === "digital" && !isTranslationCondition(c)
      && String(c.licenseFeeBasis ?? "") !== "in_lieu" && !["list", "receipts"].includes(String(c.priceBasis ?? "")));
    if (unset.length) {
      out.push({ kind: "other", message: `電子の条件明細 ${unset.map((c) => text(c.conditionNo) || `#${c.id}`).join("・")} は算定の基礎が未設定です。`
        + "このままだと「配信価格（税抜）× ダウンロード数 × 料率」で出ます。条件明細で「配信価格 × ダウンロード数」か「受領額」を選んでください" });
    }
  }
  for (const condition of conditions) {
    const blocker = rowBlockerOf(condition);
    if (blocker) out.push({ kind: "other", message: `一覧に載せられない条件明細 ${blocker}` });
  }
  // 一括払い（244）は、作品ごとに番号を振る形（A4 横）のひな形には条文がない。
  if (isPubTermsMulti(templateKey) && conditions.some((c) => hasLump(readPubFeeMode(c.pubFeeMode)))) {
    out.push({ kind: "other", message: "一括払いの条件があります。このひな形（作品ごとに番号を振る形）には一括払いの条文がありません。"
      + "通常の出版等利用許諾条件書（V3・V5）で作ってください" });
  }
  const seen = new Map<string, number>();
  const rowKeys = rowKeysOf(conditions);
  const slotOf = (c: Data) => `${rowKeys.get(c)}／${isTranslationCondition(c) ? "trans" : "own"}／${mediaOfCondition(c)}`;
  for (const condition of conditions) {
    if (rowBlockerOf(condition)) continue;
    // 自社出版と翻訳版は別の枠。紙出版と翻訳版（紙）が1本ずつあるのは重複ではない。
    // 版元（対象の許諾先）が違えば別の行なので、重複に数えない。
    const key = slotOf(condition);
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  for (const [key, count] of seen) {
    if (count > 1) {
      const media = `${key.includes("／trans／") ? "翻訳版の" : ""}${key.endsWith("print") ? "紙" : "電子"}`;
      const first = conditions.find((c) => !rowBlockerOf(c) && slotOf(c) === key);
      const trans = key.includes("／trans／");
      const to = trans ? "" : targetNameOf(first);
      out.push({ kind: "other",
        message: `同じ作品「${text(first?.work?.title) || text(first?.name)}」に${to ? `${to} 向けの` : ""}${media}の条件が${count}本あります。1本にしてください`
               + (to || trans ? "" : "（版元ごとに料率が違うなら、条件明細の「版元」で版元を選ぶと版元ごとの行になります）") });
    }
  }
  const parties = new Set(conditions.map((c) => c.counterpartyId).filter((v) => v != null));
  if (parties.size > 1) {
    out.push({ kind: "other", message: "相手先の違う条件明細が混ざっています。条件書は許諾者1者につき1枚です" });
  }
  // 取り分（共著）は条件ごとに持つので、同じ作品の紙と電子で片方にしか無いことがある。
  // 受取人宛てだと、取り分の無い側は「2%（全体 10%）」にならず全体の率のまま出る（受取人がその条件の相手先なら載る）。
  // 黙って出さず名指しする。直すのは条件明細の取り分（紙・電子の両方に同じ取り分を入れる）。
  for (const w of sharesMismatch(conditions)) out.push({ kind: "other", message: w });
  // 許諾者経由（221）の人の分は許諾者の計算書・条件書に入る。その人宛て（受取人宛て）の条件書は作らない。
  const payee = context.payee as Data | null | undefined;
  const payeeId = number(payee?.partyId);
  if (payeeId != null) {
    const via = conditions.filter((c) => text(c.distribution) !== "representative"
      && list(c.shares).some((s) => number(s.partyId) === payeeId && s.viaCounterparty === true));
    if (via.length) {
      out.push({ kind: "other", message: `受取人（${text(payee?.name) || "この人"}）は ${via.map((c) => text(c.conditionNo) || `#${c.id}`).join("・")} で許諾者経由の取り分です。`
        + "許諾者経由の人の分は許諾者の条件書・計算書に入るので、その人宛ての条件書は作りません。受取人を外して（相手先宛てにして）ください" });
    }
  }
  // どちらのひな形で出すか。作品が多いのに一覧を前に置くと、条文が何ページも
  // 後ろに行く。逆に数点で別紙にすると、1点のために別紙が1枚増える。
  const count = pubTitleSeeds(context).length;
  // 収録作品リスト方式は一覧の形が決まっている（書目は少なく、作品は別紙）。形式の勧めは出さない。
  // 共著用の 1 通は、作品が多いときの勧め（基本契約V5＋別紙形式）を coauthor-license.ts が出す。
  if (isPubCollectedTemplate(templateKey) || templateKey === PUB_COAUTHOR_LICENSE_KEY) return out;
  if (!isPubTermsAnnex(templateKey) && count > PUB_TITLES_ANNEX_HINT) {
    out.push({ kind: "other",
      message: `対象の作品が ${count} 点あります。一覧が条文の前に何ページも続くので、`
             + (isPubTermsV5(templateKey) ? "ひな形を「個別利用許諾条件書V5（出版・別紙形式）」" : "ひな形を「出版等利用許諾条件書（V3・別紙形式）」")
             + "にすると読みやすくなります" });
  }
  if (isPubTermsAnnex(templateKey) && count > 0 && count <= 3) {
    out.push({ kind: "other",
      message: `対象の作品が ${count} 点です。別紙にするほどの量ではないので、`
             + (isPubTermsV5(templateKey) ? "ひな形を「個別利用許諾条件書V5（出版・一覧形式）」" : "ひな形を「出版等利用許諾条件書（V3・一覧形式）」")
             + "にすると別紙が要りません" });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 契約単位の文案（条件明細から）
// ---------------------------------------------------------------------------

const scopeLabels = (context: Data, type: "region" | "language"): string => {
  const labels: string[] = [];
  for (const condition of list(context.conditions)) {
    for (const label of (condition?.scopes?.[type] ?? []) as string[]) {
      const value = text(label);
      if (value && !labels.includes(value)) labels.push(value);
    }
  }
  return labels.join("、");
};

// ---------------------------------------------------------------------------
// 作品ごとの許諾地域・許諾言語（V5 の一覧の備考）
//
// 条件明細の地域・言語は作品ごとに違ってよい（国内の出版と、海外だけの翻訳の再許諾が 1 枚に並ぶ）。
// 紙 1 枚に 1 つの「地域」「言語」（第３条）だけでは書けないので、作品の行の備考に出す。
// どの条件にも地域・言語が無い紙は、これまでどおり第３条だけ（全世界・日本語）。
// ---------------------------------------------------------------------------

/** 条件に地域・言語の指定が無いときの紙の表記（第３条の既定と同じ）。 */
export const SCOPE_DEFAULTS = { region: "全世界", language: "日本語" } as const;
/** 作品によって地域・言語が違う紙の、第３条の表記。作品ごとの値は一覧の備考に出す。 */
export const SCOPE_PER_WORK = "対象著作物ごとに一覧の備考欄のとおり";

const scopeOfConditions = (conditions: Data[], type: "region" | "language"): string => {
  const labels: string[] = [];
  for (const condition of conditions) {
    for (const label of (condition?.scopes?.[type] ?? []) as string[]) {
      const value = text(label);
      if (value && !labels.includes(value)) labels.push(value);
    }
  }
  return labels.join("、");
};

/**
 * 作品 1 点の地域（言語）。自社で出す分（紙・電子）と再許諾する分で違えば「日本（再許諾：日本を除く全世界）」。
 * 指定の無い側は既定（全世界・日本語）。
 */
export function rowScopeText(own: Data[], sub: Data[], type: "region" | "language"): string {
  const of = (list: Data[]) => scopeOfConditions(list, type) || SCOPE_DEFAULTS[type];
  if (!own.length) return of(sub);
  if (!sub.length || of(own) === of(sub)) return of(own);
  return `${of(own)}（${rowSublicenseLabel(sub)}：${of(sub)}）`;
}

/**
 * 作品の再許諾の条件の呼び名。条件の「再許諾の種類」から：翻訳版＝「翻訳版」、その他＝「再許諾（翻訳以外）」。
 * 紙・電子の片方だけに入っていれば、その種類。どれも未設定・紙と電子で食い違うときは「再許諾」。
 */
export function rowSublicenseLabel(sub: Data[]): string {
  const kinds = [...new Set(sub.map((c) => text(c?.sublicenseKind)).filter(Boolean))];
  return kinds.length === 1 ? sublicenseKindLabel(kinds[0]) : sublicenseKindLabel(null);
}

/** 紙に載る条件のどれかに、地域か言語の指定があるか。 */
const anyScopeSet = (conditions: Data[]): boolean =>
  conditions.some((c) => ((c?.scopes?.region ?? []) as unknown[]).length > 0 || ((c?.scopes?.language ?? []) as unknown[]).length > 0);

/** 作品（一覧の行）ごとの地域・言語。行の分け方は一覧の種と同じ。 */
function workScopes(context: Data): Array<{ region: string; language: string }> {
  const groups = new Map<string, Data[]>();
  for (const [condition, key] of rowKeysOf(list(context.conditions))) {
    groups.set(key, [...(groups.get(key) ?? []), condition]);
  }
  return [...groups.values()].map((group) => {
    const own = group.filter((c) => !isTranslationCondition(c));
    const sub = group.filter((c) => isTranslationCondition(c));
    return { region: rowScopeText(own, sub, "region"), language: rowScopeText(own, sub, "language") };
  });
}

const minDate = (values: string[]) => values.filter(Boolean).sort()[0] ?? "";
const maxDate = (values: string[]) => values.filter(Boolean).sort().at(-1) ?? "";

/**
 * 期間・更新・地域・言語の文案。人が直せる（手入力が勝つ）。
 * 期間は条件明細の期間の外包み。更新の通知期限は契約（合意）から。
 */
export function pubTermsSuggestions(context: Data, _bound: Data = {}, options: PubTermsOptions = {}): Data {
  const out: Data = {};
  const conditions = list(context.conditions);
  const start = minDate(conditions.map((c) => text(c.termStart)));
  // 終期は自動更新を今日まで数えた、いまの期間の終わりの最大（一覧の終期と揃える）。
  const end = latestRenewedEnd(conditions, todayStr()) || maxDate(conditions.map((c) => text(c.termEnd)));
  if (start) out["許諾開始日"] = start;
  if (end) out["許諾終了日"] = end;
  const region = scopeLabels(context, "region");
  const language = scopeLabels(context, "language");
  if (region) out["許諾地域"] = region;
  if (language) out["許諾言語"] = language;
  // V5：作品によって地域・言語が違うときは、まとめた並び（日本、日本を除く全世界）にせず、一覧の備考を指す。
  // 並べて書くと、どの作品がどの地域か分からず、国内だけの作品まで海外に許諾したように読める。
  if (options.v5 && anyScopeSet(conditions)) {
    const works = workScopes(context);
    if (new Set(works.map((w) => w.region)).size > 1) out["許諾地域"] = SCOPE_PER_WORK;
    if (new Set(works.map((w) => w.language)).size > 1) out["許諾言語"] = SCOPE_PER_WORK;
  }
  // 自動更新・通知期限は基本契約の定め（無ければ条件の契約そのもの）。個別契約の行には無い。
  const governing = contextMasterAgreement(context) ?? context.agreement;
  if (governing && typeof governing.autoRenewal === "boolean") {
    out["自動更新"] = governing.autoRenewal ? "する" : "しない";
  }
  const months = number(governing?.renewalNoticeMonths);
  if (months) out["終了通知期限"] = `${months}か月`;
  const unit = renewUnitOf(conditions);
  if (unit) out["更新期間"] = unit;
  return out;
}

/** 契約（合意）の更新通知の月数。「3か月」。 */
const noticeOf = (context: Data): string => {
  const months = number((contextMasterAgreement(context) ?? context.agreement)?.renewalNoticeMonths);
  return months ? `${months}か月` : "";
};

/**
 * 条件の更新の単位（自動更新する条件がみな同じ単位のときだけ）。36 か月なら「3年」。
 * 許諾期間を入れ直した条件（3 年・3 年ごとに更新）の条件書で、第３条の更新の行が
 * 既定の「1年」のままにならないように。単位が揃っていなければ空（欄の値か既定）。
 */
/** 基本契約が V5 なら、その有効期間「5年」「3年」。V5 でなければ空。 */
function v5TermLabel(context: Data): string {
  const master = contextMasterAgreement(context) as Data | null;
  return master?.isV5Master === true ? `${number(master.v5TermYears) ?? 5}年` : "";
}

/** 条件明細に書いてある更新の単位（renewMonths を入れた条件だけ）。揃わなければ空。 */
function explicitRenewUnitOf(conditions: Data[]): string {
  return renewUnitOf(conditions.filter((c) => number(c.renewMonths) != null));
}

export function renewUnitOf(conditions: Data[]): string {
  const units = [...new Set(conditions
    .filter((c) => c.autoRenew === true && text(c.termEnd))
    .map((c) => number(c.renewMonths) ?? 12))];
  if (units.length !== 1) return "";
  const months = units[0]!;
  return months % 12 === 0 ? `${months / 12}年` : `${months}か月`;
}

// ---------------------------------------------------------------------------
// 本文の文脈
// ---------------------------------------------------------------------------

const joinContact = (parts: unknown[]) =>
  parts.map((v) => text(v)).filter(Boolean).join(" ／ ");

/**
 * 本文に渡す値。項目（bound）→ 手入力（manual）→ 文脈 の順で見る。
 * 一覧の行は、人が直した行があればそれ、無ければ種。条件から出た行の料率と
 * 独占区分は、行を直していても条件から引き直す（紙は台帳の写し。料率を
 * 変えるなら条件を直す）。
 */
/**
 * 訂正元の一覧の行（決定した文書に焼き付いた titles）。番号を引き継ぐのに使う。
 * 古い文書は publisher・conditionIds を持たない（題名で合わせる）。
 */
export interface PrevTitle { no: number; title: string; publisher?: string; edition?: string; conditionIds?: number[] }

/** 番号の引き継ぎの結果。画面の作品一覧と、訂正元にあって今回の一覧に無い番号（欠番）。 */
export interface TitleNumbering {
  titles: Array<{ no: number; title: string; publisher: string; conditionIds: number[]; prevNo: number | null; isNew: boolean }>;
  dropped: Array<{ no: number; title: string; publisher: string }>;
  /** 訂正元があって、番号を引き継いだか。 */
  fixed: boolean;
}

const titleMatchKey = (title: unknown): string => String(title ?? "").normalize("NFKC").replace(/[\s　]/g, "").toLowerCase();

/**
 * 一覧の番号（No.）を決める（純粋関数）。
 *
 * 訂正元が無い（初めて出す）ときは並び順に 1 から。訂正元があるときは、訂正元で付けた番号を固定して引き継ぐ：
 *   1. 題名と版元が同じ行
 *   2. 載っている条件明細が重なる行（版元を選び直した・題名を直した作品）
 *   3. 題名が同じ行（訂正元の版元が分からない古い文書。同じ題名の行が複数あれば、版元の無い行 → 先の行）
 * 訂正元に無い作品（足した作品）は、訂正元のいちばん大きい番号の次から並び順に振る。
 * 訂正元にあって今回無い作品の番号は欠番のまま（振り直さない）。一覧は番号の順に並べる
 * （keepOrder のときは並べ直さず、行の並びのまま。作品ごとに番号を持つ条件書）。
 */
export function numberTitles<T extends Data>(titles: T[], prev: PrevTitle[] | null | undefined,
                                             opts: { keepOrder?: boolean } = {}): { titles: Array<T & { no: number }>; numbering: TitleNumbering } {
  const pubOf = (t: Data) => text(t.publisher);
  const idsOf = (t: Data) => (Array.isArray(t.conditionIds) ? (t.conditionIds as unknown[]).map(Number).filter((n) => n > 0) : []);
  if (!prev?.length) {
    const out = titles.map((t, i) => ({ ...t, no: i + 1 }));
    return { titles: out, numbering: { fixed: false, dropped: [],
      titles: out.map((t) => ({ no: t.no, title: text(t.title), publisher: pubOf(t), conditionIds: idsOf(t), prevNo: null, isNew: false })) } };
  }
  const left = prev.filter((p) => Number(p.no) > 0).map((p) => ({ ...p, no: Number(p.no) }));
  const claimed = new Set<number>();
  const take = (p: PrevTitle | undefined): number | null => { if (!p) return null; claimed.add(p.no); return p.no; };
  const open = () => left.filter((p) => !claimed.has(p.no));
  const assigned: Array<number | null> = titles.map(() => null);
  // 1. 題名と版元が同じ。
  titles.forEach((t, i) => {
    const hit = open().find((p) => titleMatchKey(p.title) === titleMatchKey(t.title) && text(p.publisher) === pubOf(t) && p.publisher !== undefined);
    assigned[i] = take(hit);
  });
  // 2. 載っている条件明細が重なる。
  titles.forEach((t, i) => {
    if (assigned[i] !== null) return;
    const ids = new Set(idsOf(t));
    const hit = ids.size ? open().find((p) => (p.conditionIds ?? []).some((id) => ids.has(Number(id)))) : undefined;
    assigned[i] = take(hit);
  });
  // 3. 題名が同じ（訂正元にその題名の行が 1 つだけ残っているとき）。今回の同じ題名の行のうち、版元の同じ行 → 版元の無い行 → 先の行。
  const order = titles.map((t, i) => i).sort((a, b) => {
    const rank = (i: number) => (pubOf(titles[i]!) === "" ? 0 : 1);
    return rank(a) - rank(b) || a - b;
  });
  for (const i of order) {
    if (assigned[i] !== null) continue;
    const same = open().filter((p) => titleMatchKey(p.title) === titleMatchKey(titles[i]!.title));
    if (same.length === 1) assigned[i] = take(same[0]);
  }
  // 足した作品は、訂正元のいちばん大きい番号の次から。
  let next = Math.max(0, ...left.map((p) => p.no));
  const out = titles.map((t, i) => {
    const prevNo = assigned[i];
    const no = prevNo ?? (next += 1);
    return { ...t, no, _prevNo: prevNo };
  }).sort((a, b) => (opts.keepOrder ? 0 : a.no - b.no));
  const numbering: TitleNumbering = {
    fixed: true,
    titles: out.map((t) => ({ no: t.no, title: text(t.title), publisher: pubOf(t), conditionIds: idsOf(t), prevNo: t._prevNo, isNew: t._prevNo === null })),
    dropped: open().sort((a, b) => a.no - b.no).map((p) => ({ no: p.no, title: text(p.title), publisher: text(p.publisher) }))
  };
  return { titles: out.map(({ _prevNo, ...t }) => t as unknown as T & { no: number }), numbering };
}

/**
 * 訂正元の文書から、一覧の行（番号・題名・版元・条件明細）を読む。焼き付いた titles が無い古い文書は、
 * 手入力の一覧（pub_titles）の並び順を番号とみなす。どちらも無ければ null（番号を引き継がない）。
 * 訂正元でもう欠番だった番号（renderedDropped）も持つ：その番号を別の作品に使い回さず、外した作品を戻せば元の番号に戻る。
 */
export function prevTitlesOf(renderedTitles: unknown, manualRows: unknown, renderedDropped?: unknown): PrevTitle[] | null {
  const rendered = list(renderedTitles).filter((t) => number(t.no) != null && text(t.title));
  if (rendered.length) {
    const live = rendered.map((t) => ({ no: Number(t.no), title: text(t.title), edition: text(t.edition),
                                        ...(t.publisher !== undefined ? { publisher: text(t.publisher) } : {}),
                                        ...(Array.isArray(t.conditionIds) ? { conditionIds: (t.conditionIds as unknown[]).map(Number) } : {}) }));
    const used = new Set(live.map((t) => t.no));
    const gone = list(renderedDropped).filter((d) => number(d.no) != null && !used.has(Number(d.no)))
      .map((d) => ({ no: Number(d.no), title: text(d.title), publisher: text(d.publisher) }));
    return [...live, ...gone];
  }
  const rows = list(manualRows).filter((r) => text(r.title) || text(r.item_name));
  if (rows.length) {
    return rows.map((r, i) => ({ no: i + 1, title: text(r.title) || text(r.item_name), edition: text(r.edition),
                                 ...(Array.isArray(r.condition_ids) ? { conditionIds: (r.condition_ids as unknown[]).map(Number) } : {}) }));
  }
  return null;
}

export interface PubTermsOptions {
  /**
   * V5（pub_license_terms_v5/_annex）。電子の算定の基礎（配信価格／受領額）は第4条と一覧の料率の欄で示すので、
   * 備考に「電子の料率は乙の入金額に対する率」を足さない。基礎が混ざるときは一覧の電子の欄に基礎を添える。
   */
  v5?: boolean;
  /**
   * 一覧を行の並び（手入力の一覧の順）のまま出す。作品ごとに番号を持つ条件書（A4 横）は No. の欄が無く、
   * 行ごとに個別契約の番号を出すので、訂正版でも訂正元の番号の順に並べ直さない（番号の引き継ぎはする）。
   */
  keepOrder?: boolean;
}

export function pubTermsPatch(context: Data, manual: Data = {}, options: PubTermsOptions = {}): Data {
  // V5 の料率は小数点第3位まで（10.313%・0.909%）。末尾の 0 は書かない（1%・8.5%）。
  return withPubRateDigits(Boolean(options.v5), () => pubTermsPatchBody(context, manual, options));
}

function pubTermsPatchBody(context: Data, manual: Data, options: PubTermsOptions): Data {
  const pick = (...keys: string[]): string => {
    for (const key of keys) {
      const value = manual[key] ?? context[key];
      if (value != null && String(value).trim() !== "") return String(value).trim();
    }
    return "";
  };
  const conditions = list(context.conditions);
  const payment = pubPaymentFromConditions(conditions);
  // 載っている媒体（自社の出版・配信）。無い媒体の支払の行は「—」にする（A-107）。
  // 再許諾（翻訳版）の条件は「翻訳版」の行で扱うので、ここでは数えない。数えると、再許諾だけを載せた紙
  // （許諾地域が海外だけ・対価は受領した再許諾料の折半、など）に、紙媒体出版・電子書籍配信の行が料率の空欄つきで出る。
  // 第５条の紙・電子の行は料率による許諾料の支払。一括だけ（244）の条件は数えない（一括は「一括払い」の行）。
  const royaltyBased = (c: Data) => hasRoyalty(readPubFeeMode(c.pubFeeMode));
  const hasPrintMedia = conditions.some((c) => mediaOfCondition(c) === "print" && !isTranslationCondition(c) && royaltyBased(c));
  const hasDigitalMedia = conditions.some((c) => mediaOfCondition(c) === "digital" && !isTranslationCondition(c) && royaltyBased(c));
  const digitalConds = conditions.filter((c) => mediaOfCondition(c) === "digital" && !isTranslationCondition(c) && royaltyBased(c));
  // 一括払い（244）。第４条・第５条の「一括払い」の行。
  const lumpModes: PubFeeMode[] = conditions.filter((c) => !isTranslationCondition(c) && !rowBlockerOf(c))
    .map((c) => readPubFeeMode(c.pubFeeMode)).filter(hasLump);
  const byId = new Map(conditions.map((c) => [Number(c.id), c]));
  const seeds = pubTitleSeeds(context);
  const rows = list(manual[PUB_TITLES_FIELD]).length ? list(manual[PUB_TITLES_FIELD]) : seeds;
  // V5：どれかの条件に地域・言語の指定があれば、作品の行の備考に地域・言語を出す。
  const showRowScope = options.v5 === true && anyScopeSet(conditions);
  // V5 の一覧には再許諾（翻訳版）の欄が無いので、料率の欄と備考で示す。支払時期は条件明細の支払条件 → 欄 → 既定。
  const subPayText = payment.payTranslation ?? (pick("翻訳版の支払時期") || "翌々月末日");

  // 翻訳の立て付け（A-034）。一覧の行の見出しにも条文にも同じ語を使うので、
  // 行を組む前に決めておく（each の中からは外側の値が見えない）。
  // 更新の回数を数える基準日。締結日（下書きは今日）。決定した文書は値を
  // 保存するので、あとから回数が増えても過去の紙は変わらない。
  const asOf = pick("締結日") || text(context.document?.issuedOn) || todayStr();
  const translationDerivative = pick("翻訳の扱い") === "二次的著作物";
  // 再許諾は翻訳版に限らない（子会社の版元・電子書籍の配信事業者への再許諾もある）ので「再許諾」。
  const translationLabel = translationDerivative ? "翻訳版" : "再許諾";

  // 行に控えた条件 id が、いまの条件に無いことがある（条件を改訂した・重複を無効にして新しい方に付け替えた）。
  // そのときは同じ作品（題名）の種の行から引き直す。引けないと、行に書いてある古い料率・独占区分が紙に出続ける。
  // 同じ作品に版元ごとの行があるので、題名 × 版元で探す。版元を持たない古い行は、その題名の種が 1 つならそれ。
  const titleOf = (row: Data) => text(row.title) || text(row.item_name);
  const seedsByTitle = new Map<string, Data[]>();
  for (const seed of seeds) seedsByTitle.set(titleOf(seed), [...(seedsByTitle.get(titleOf(seed)) ?? []), seed]);
  const seedOf = (row: Data): Data | undefined => {
    const same = seedsByTitle.get(titleOf(row)) ?? [];
    return same.find((seed) => text(seed.publisher) === text(row.publisher)) ?? (same.length === 1 ? same[0] : undefined);
  };
  const resolve = (row: Data, key: string): Data | undefined => {
    // その媒体の条件を持たない行（id が空）は引き直さない。引き直すと、同じ題名の別の作品（重複した作品）や
    // 別の版元の行の条件を拾って、一覧に二重に載る。
    if (row[key] == null) return undefined;
    const direct = byId.get(Number(row[key]));
    if (direct) return direct;
    const seed = seedOf(row);
    return seed && seed[key] != null ? byId.get(Number(seed[key])) : undefined;
  };
  /** 料率の欄（幅が狭い）での再許諾の呼び名。翻訳版＝「翻訳版」、それ以外＝「再許諾」（翻訳以外かどうかは備考に出る）。 */
  const subColumnLabel = (...sub: Array<Data | undefined>): string =>
    (rowSublicenseLabel(sub.filter((c): c is Data => Boolean(c))) === "翻訳版" ? "翻訳版" : "再許諾");
  /** V5：翻訳版の再許諾がある作品（行の番号 → 再許諾先ごとの甲の承諾の要否）。本文の「翻訳版」の行の出し分けに使う。 */
  const transRows = new Map<number, "要" | "不要">();
  /** V5 で、その媒体が「自社の条件なし・再許諾の条件あり」か。 */
  const subOnly = (own: Data | undefined, sub: Data | undefined): boolean => options.v5 === true && !own && Boolean(sub);
  // 条件明細から出た行（条件 id を持つ行）で、どの媒体の条件も文書に無くなった行は出さない
  // （訂正版で、元の文書の一覧を引き継いだあとに作品の条件を削除・外した）。条件 id を持たない、手で足した行は出す。
  const liveRows = rows.filter((row) => !isStalePubRow(row, (r, key) => resolve(r, key)));
  const titles = liveRows.map((row, index) => {
    const print = resolve(row, "print_condition_id");
    const digital = resolve(row, "digital_condition_id");
    const transPrint = resolve(row, "trans_print_condition_id");
    const transDigital = resolve(row, "trans_digital_condition_id");
    const fromLedger = Boolean(print || digital || transPrint || transDigital);
    // 翻訳版は「紙 50%／電子 40%」のように1つの欄にまとめる。列を2つ足すと
    // A4 縦に収まらない。片方だけの作品はその媒体だけ出す。
    const transPrintRate = transPrint ? percentText(transPrint.ratePct) : text(row.trans_print_rate);
    const transDigitalRate = transDigital ? percentText(transDigital.ratePct) : text(row.trans_digital_rate);
    // 再許諾先（再許諾の条件の対象の許諾先）。備考・翻訳版の欄に「（再許諾先：◯◯）」と添える。
    const subTo = sublicenseeNoteOf([print, digital], [transPrint, transDigital]);
    const transRates = [transPrintRate ? `紙 ${transPrintRate}` : "",
                        transDigitalRate ? `電子 ${transDigitalRate}` : ""].filter(Boolean).join("／");
    const transText = transRates ? `${transRates}${subTo}` : "";
    // 許諾期間は自社出版の条件から引く（紙→電子→翻訳版の順）。行を直して
    // いても条件があればそちらが正。条件が無い行は書いてある文字をそのまま出す。
    const termHead = print ?? digital ?? transPrint ?? transDigital;
    const termLabel = termHead
      ? renewalLabel({
          termStart: text(termHead.termStart) || null, termEnd: text(termHead.termEnd) || null,
          autoRenew: termHead.autoRenew === true,
          renewMonths: number(termHead.renewMonths),
          renewStoppedOn: text(termHead.renewStoppedOn) || null
        }, asOf)
      : text(row.term_label);
    const transConsent = (transPrint || transDigital)
      ? ([transPrint, transDigital].filter(Boolean).some((c) => consentLabel(c!.sublicenseConsent) === "要") ? "要" : "不要")
      : text(row.trans_consent);
    // 共同著作の取り分。条件から出た行は条件の取り分（受取人宛てならその人の取り分も）。
    const coAuthors = fromLedger ? (print || digital ? mediaSharesText(print, digital) : sharesText(termHead)) : text(row.co_authors);
    const payeeShare = fromLedger ? payeeShareText(context.payee, print, digital) : "";
    // だれが共著者等に分配するか（代表者＝許諾者か、被許諾者が直接か）。取り分のある作品だけ、備考に出す。
    // 条件から出た行は条件の分配の方法から。手で足した行は「共同著作の取り分」の頭（代表が分配：）から。
    const distributionNote = fromLedger
      ? distributionNoteOf([{ media: "紙", condition: print }, { media: "電子", condition: digital },
                            { media: "翻訳版（紙）", condition: transPrint }, { media: "翻訳版（電子）", condition: transDigital }])
      : coAuthors ? (coAuthors.startsWith("代表が分配：") ? DISTRIBUTION_NOTE.representative : DISTRIBUTION_NOTE.direct) : "";
    // 備考のうち「初版分は支払済み（算定：…）」の自動の 1 文は、行を直していても条件から引き直す（A-109）。
    // 人が備考に書いた残りはそのまま。料率・独占区分と同じく、台帳の写しは台帳が正。
    // 作品ごとの許諾地域・許諾言語（V5 の備考の頭）。条件から引く（行を直していても条件が正）。
    const scopeNote = showRowScope && fromLedger
      ? (() => {
          const own = [print, digital].filter((c): c is Data => Boolean(c));
          const sub = [transPrint, transDigital].filter((c): c is Data => Boolean(c));
          return `許諾地域：${rowScopeText(own, sub, "region")}／許諾言語：${rowScopeText(own, sub, "language")}`;
        })()
      : "";
    // V5：再許諾（翻訳版）の料率と算定のしかた。再許諾だけの作品は、料率そのものは紙・電子の欄に出す（下）。
    // 自社で出す分もある作品は、欄が自社の料率なので、再許諾の料率をここに書く。
    const subNote = options.v5 && fromLedger && (transPrint || transDigital)
      ? (() => {
          const basis = `乙が再許諾先から受領する対価（税抜）に対する率。対価を受領した日の${subPayText}までに支払う`;
          const rates = [transPrintRate ? `紙 ${transPrintRate}` : "", transDigitalRate ? `電子 ${transDigitalRate}` : ""].filter(Boolean).join("・");
          const what = rowSublicenseLabel([transPrint, transDigital].filter((c): c is Data => Boolean(c)));
          // 翻訳版は「翻訳版の再許諾」と書く（「翻訳版のみ」だと、当社が翻訳版を出すようにも読める）。
          const name = what === "翻訳版" ? "翻訳版の再許諾" : what;
          const head = print || digital ? `${name}${subTo}：${rates}（${basis}）` : `${name}${subTo}のみ（料率は${basis}）`;
          return transConsent === "要" ? `${head}／再許諾先ごとに甲乙の別途合意を要する` : head;
        })()
      : "";
    // V5 の本文に「翻訳版」の行があるひな形（r11 から）向けの短い書き方。算定のしかた・支払時期・承諾の要否は本文が
    // 定めるので、翻訳版の再許諾の作品は、備考には「翻訳版の再許諾のみ」（自社で出す分もあれば率）だけを書く。
    // 翻訳版でない再許諾（その他・未設定）は本文に行が無いので、上の長い文のまま。
    const transRow = options.v5 === true && fromLedger && Boolean(transPrint || transDigital)
      && rowSublicenseLabel([transPrint, transDigital].filter((c): c is Data => Boolean(c))) === "翻訳版";
    const subBrief = transRow
      ? (print || digital
          ? `翻訳版の再許諾${subTo}：${[transPrintRate ? `紙 ${transPrintRate}` : "", transDigitalRate ? `電子 ${transDigitalRate}` : ""].filter(Boolean).join("・")}`
          : `翻訳版の再許諾のみ${subTo}`)
      : subNote;
    if (transRow) transRows.set(index, transConsent === "要" ? "要" : "不要");
    const { note, noteBrief } = (() => {
      const typed = text(row.note).split("／").map((s) => s.trim()).filter(Boolean)
        .filter((s) => !s.startsWith("初版の出版に係る利用許諾料は") && !s.startsWith(EXEMPT_NOTE_HEAD) && s !== RECEIPTS_NOTE)
        .filter((s) => !s.startsWith(DISTRIBUTION_NOTE_HEAD) && !s.startsWith(PUBLISHER_SUBLICENSE_HEAD) && !(fromLedger && isLumpNote(s)))
        .filter((s) => !(showRowScope && (s.startsWith("許諾地域：") || s.startsWith("許諾言語："))))
        .filter((s) => !(options.v5 && (/^(再許諾|翻訳版の再許諾|再許諾（翻訳以外）)(（再許諾先：[^）]*）)?(：|のみ)/.test(s) || s === "再許諾先ごとに甲乙の別途合意を要する")));
      const paidCond = fromLedger ? [print, digital].find((c) => c && String(c.licenseFeeBasis) === "in_lieu") : null;
      const fresh = paidCond ? inLieuPaidNote({ price: paidCond.firstEditionPrice, copies: paidCond.firstEditionCopies,
                                               ratePct: paidCond.firstEditionRatePct, exemptCopies: paidCond.royaltyExemptFirstCopies,
                                               priceBasis: paidCond.priceBasis, partyName: paidCond.targetPartyName }, rateDigits ?? undefined) : "";
      // 増刷時の非加算と電子の料率の基準も台帳から引き直す（行を直していてもそちらが正）。
      const exempt = fromLedger ? exemptLaterNote(number(print?.royaltyExemptLaterPct)) : "";
      const receipts = !options.v5 && fromLedger && digital && String(digital.priceBasis) === "receipts" ? RECEIPTS_NOTE : "";
      // 版元からさらに再許諾している（241）。条件から引き直す（行の備考に書いた古い文は落とす）。
      const viaPublisher = fromLedger ? publisherSublicenseNote([print, digital]) : "";
      // 一括払い（244）の回ごとの額と支払時期。条件から引き直す。
      const lump = fromLedger ? lumpNotesOf(print, digital) : [];
      const join = (sub: string) => [scopeNote, distributionNote, sub, viaPublisher, fresh, exempt, receipts, ...lump, ...typed].filter(Boolean).join("／");
      return { note: join(subNote), noteBrief: join(subBrief) };
    })();
    // 作品の個別契約の番号。条件から出た行は条件の個別契約が正（決定のときに作品ごとに立てる）。
    const termsNo = (fromLedger ? text(print?.termsAgreementNo) || text(digital?.termsAgreementNo)
      || text(transPrint?.termsAgreementNo) || text(transDigital?.termsAgreementNo) : "") || text(row.terms_no);
    return {
      no: index + 1,
      termsNo,
      // 原著作物名。条件に繋がった行はいつも今の作品名（行に書いてある名前は使わない）。作品名を直せば訂正版にも
      // 新しい名前が出る（引き継いだ行に古い名前が残っていても）。版の違いなどは対象出版物名の欄で書く。手で足した行は書いてある文字。
      title: (fromLedger ? text(termHead?.work?.title) : "") || text(row.title) || text(row.item_name),
      // 対象出版物名の欄。条件から出た行は、版元（紙・電子の条件の対象の許諾先）を「◯◯ 版」で添える
      // （条件が正。行に同じ名前がもう書いてあれば重ねない）。手で足した行は書いてある文字のまま。再許諾先は備考に出す。
      edition: (() => {
        const typed = text(row.edition);
        const label = fromLedger ? publisherLabelOf([print, digital]) : "";
        const name = [print, digital].map(targetNameOf).find(Boolean) ?? "";
        return !label || (name && typed.includes(name)) ? typed : [typed, label].filter(Boolean).join("・");
      })(),
      /** 版元の名前（紙・電子の条件の対象の許諾先）。空なら一律。 */
      publisher: fromLedger ? ([print, digital].map(targetNameOf).find(Boolean) ?? "") : text(row.publisher),
      /** 載っている条件明細（決定した文書に焼き付き、訂正版で番号を引き継ぐのに使う）。 */
      conditionIds: [print, digital, transPrint, transDigital].filter((c): c is Data => Boolean(c)).map((c) => Number(c.id)),
      copyright: text(row.copyright),
      thirdParty: text(row.third_party) || "なし",
      note,
      /** 本文に「翻訳版」の行があるひな形（V5 r11 から）が備考に出す文。それ以外のひな形は note。 */
      noteBrief,
      coAuthors, payeeShare, hasShares: Boolean(coAuthors),
      // 許諾者の取り分を料率で（作品ごとに番号を持つ条件書の備考の頭。受取人宛ての紙は料率の欄が取り分なので出さない）。
      shareNote: fromLedger && number(context.payee?.partyId) == null ? licensorShareNote(print, digital) : "",
      shareMissing: fromLedger && (licensorShareMissing(print) || licensorShareMissing(digital)),
      // 「共同著作・第三者権利」欄（作品ごとに番号を持つ条件書）。共著の取り分か第三者権利があれば「あり」。
      jointLabel: Boolean(coAuthors) || (text(row.third_party) !== "" && text(row.third_party) !== "なし") ? "あり" : "なし",
      // 「共著者等」欄（作品ごとに番号を持つ条件書の 4 版目から）。分配を受ける人の名前と、作品に書いた第三者権利。
      // 許諾者その人は並べない。だれもいなければ「なし」。
      // 契約当事者（許諾者）のほかにだれがいるか、を 1 人 1 回ずつ。
      jointNames: jointNamesOf(
        fromLedger ? coAuthorNames(print, digital, transPrint, transDigital)
          : namesOfSharesText(text(row.co_authors), text((context.counterparty as Data | undefined)?.name)),
        text(row.third_party), text(row.copyright), text((context.counterparty as Data | undefined)?.name)),
      // V5：その媒体に自社で出す条件が無く、再許諾の条件だけがあるときは、欄に「再許諾 50%／独占」と出す
      // （「—」のままだと、再許諾だけの作品の料率が紙のどこにも出ない）。
      printRate: fromLedger ? (subOnly(print, transPrint) ? `${subColumnLabel(transPrint, transDigital)} ${payeeRateText(context.payee, transPrint)}` : feeCellText(context.payee, print))
        : (text(row.print_rate) || "—"),
      printExclusivity: fromLedger ? (exclusivityText(print ?? (subOnly(print, transPrint) ? transPrint : undefined)) || "—")
        : (text(row.print_exclusivity) || "—"),
      digitalRate: fromLedger ? (subOnly(digital, transDigital) ? `${subColumnLabel(transPrint, transDigital)} ${payeeRateText(context.payee, transDigital)}` : feeCellText(context.payee, digital))
        : (text(row.digital_rate) || "—"),
      digitalExclusivity: fromLedger ? (exclusivityText(digital ?? (subOnly(digital, transDigital) ? transDigital : undefined)) || "—")
        : (text(row.digital_exclusivity) || "—"),
      // 独占区分を添えるか。再許諾だけの欄は、条件に独占区分があるときだけ。
      hasPrint: fromLedger ? Boolean(print) || (subOnly(print, transPrint) && exclusivityText(transPrint) !== "")
        : text(row.print_rate) !== "" && text(row.print_rate) !== "—",
      hasDigital: fromLedger ? Boolean(digital) || (subOnly(digital, transDigital) && exclusivityText(transDigital) !== "")
        : text(row.digital_rate) !== "" && text(row.digital_rate) !== "—",
      /** 自社で配信する電子の条件があるか（再許諾だけの欄は数えない）。 */
      hasOwnDigital: fromLedger ? Boolean(digital) : text(row.digital_rate) !== "" && text(row.digital_rate) !== "—",
      /** 電子の算定の基礎（V5 で基礎が混ざるとき、一覧の電子の欄に添える）。receipts＝受領額、それ以外＝配信価格。 */
      digitalBasis: digital ? (String(digital.priceBasis) === "receipts" ? "受領額" : "配信価格") : "",
      // 翻訳版の再許諾（A-033）。紙・電子の率を1つにまとめ、別途合意の要否を添える。
      // 作品ごとに率が違うので、条文ではなく一覧で持つ。列にすると紙・電子・要否の
      // 3行を 22mm に押し込むことになるので、備考と同じ全幅の行に1文で出す（A-035）。
      translation: transText || "—",
      hasTranslation: Boolean(transText),
      translationConsent: transConsent,
      // 「要」の作品が1点でもあれば、条文は個別合意が要る側で書く。
      translationConsentRequired: transConsent === "要",
      // 許諾期間と更新（A-039）。条件から引き直す（行を直していてもそちらが正）。
      term: termLabel,
      hasTerm: Boolean(termLabel),
      // 作品の下に続ける行（許諾期間・翻訳版・共同著作・備考）を出すか。
      hasNoteRow: Boolean(termLabel) || Boolean(transText) || Boolean(coAuthors) || text(row.note) !== "" || Boolean(scopeNote) || Boolean(subNote)
        || (fromLedger && lumpNotesOf(print, digital).length > 0),
      translationLabel, translationDerivative
    };
  });

  // 翻訳版の条件がある作品。別途合意の要否は、この中だけで数える。
  const transTitles = titles.filter((t) => t.hasTranslation);
  const transConsentMixed = new Set(transRows.values()).size > 1;
  // 紙に出す一覧。行の位置で決める加工（翻訳版の承諾の要否）を済ませてから、番号を決めて番号順に並べる。
  // 訂正版は訂正元の番号を固定して引き継ぎ、足した作品は次の番号から（numberTitles）。
  // 電子の欄に算定の基礎（受領額・配信価格）は添えない（2026-12。一覧は料率と独占区分だけにする。基礎は第4条と条件明細）。
  const numbered = numberTitles(titles
    // 翻訳版の再許諾先ごとの甲の承諾の要否が作品で違うときは、本文が備考を指すので、作品の備考に要否を書く。
    .map((t, i) => (transConsentMixed && transRows.has(i)
      ? { ...t, noteBrief: [t.noteBrief, `再許諾先ごとの甲の承諾：${transRows.get(i)}`].filter(Boolean).join("／") } : t)),
    // 一覧の No. は、訂正版でも行の並びのまま 1 から詰めて振る（外した作品の番号を欠番にしない。2026-12）。
    null, { keepOrder: options.keepOrder === true });
  const counterparty = context.condition?.counterparty ?? {};
  const primaryContact = list(context.contacts).find((c) => c.role === "primary") ?? {};
  const translationShare = number(pick("翻訳版取り分"));
  const autoRenew = pick("自動更新") !== "しない";
  const bank = context.bank ?? null;

  return {
    docNo: pick("条件書番号") || text(context.document?.number),
    signDate: pick("締結日") || text(context.document?.issuedOn),
    agreementNo: pick("基本契約番号") || text(contextMasterAgreement(context)?.no),
    // 前文の「◯年◯月◯日付 基本契約書」。日付は基本契約の記録の締結日。欄「基本契約の日付」に入れたら、
    // この紙だけその日付で書く（締結版の契約書の日付と、記録の締結日が違うとき。記録は変えない）。
    agreementTitle: (pick("基本契約の日付")
        ? agreementDatedTitle(contextMasterAgreement(context)?.title, pick("基本契約の日付")) : undefined)
      || pick("基本契約名")
      || text(contextMasterAgreement(context)?.datedTitle ?? contextMasterAgreement(context)?.title)
      || "出版等利用許諾基本契約書",
    showSignature: pick("署名欄") !== "表示しない",
    /** 受取人（共著者の一人）宛ての条件書（A-068）。本文に取り分の一文が入る。 */
    payeeTerms: number(context.payee?.partyId) != null,
    payeeName: text(context.payee?.name),

    licensorName: pick("許諾者名称") || text(counterparty.name),
    licensorAddress: pick("許諾者住所") || text(counterparty.address),
    licensorRep: pick("許諾者代表者名"),
    licensorInvoiceNo: pick("許諾者登録番号") || text(counterparty.invoiceNo),
    licensorIsCorp: text(counterparty.kind) !== "individual",
    // 取引先の主担当（個人は本人）。A-032 で取引先が持つようになった。
    licensorContact: pick("許諾者連絡先")
      || joinContact([primaryContact.department, primaryContact.name, primaryContact.email, primaryContact.phone]),
    /** 源泉徴収。取引先の設定（個人はふつう対象）。本文の固定文言が出し分ける。 */
    withholding: counterparty.withholding === true,

    licenseeName: pick("被許諾者名称") || text(context.company?.name),
    licenseeAddress: pick("被許諾者住所") || text(context.company?.address),
    licenseeRep: pick("被許諾者代表者名") || text(context.company?.rep ?? context.company?.representative),
    licenseeInvoiceNo: pick("被許諾者登録番号") || text(context.company?.invoiceNo),
    // 乙（当社）の通知先：欄 → 案件の担当者 → 自社の設定（担当部署・代表メール・電話）。空のまま出さない。
    licenseeContact: pick("被許諾者連絡先")
      || joinContact([context.owner?.department, context.owner?.name, context.owner?.email, context.owner?.phone])
      || joinContact([context.company?.department ?? context.company?.contactDepartment, context.company?.contactName ?? context.company?.contact,
                      context.company?.email ?? context.company?.contactEmail, context.company?.tel ?? context.company?.phone]),

    // 欄が空なら条件明細の期間の外包み（文案と同じ規則）。空の期間を紙に出さない。
    termStart: pick("許諾開始日") || minDate(conditions.map((c) => text(c.termStart))),
    termEnd: pick("許諾終了日") || latestRenewedEnd(conditions, asOf) || maxDate(conditions.map((c) => text(c.termEnd))),
    autoRenew,
    // 条件明細に更新の単位が無ければ、基本契約V5 の有効期間（3年・5年）・通知期限（3か月）に合わせる（基本契約第23条）。
    // V5 の基本契約の下では、条件明細に更新の単位をはっきり書いたときだけそれを使う（書いていなければ基本契約の期間）。
    renewPeriod: pick("更新期間")
      || (v5TermLabel(context) ? explicitRenewUnitOf(conditions) || v5TermLabel(context) : renewUnitOf(conditions))
      || "1年",
    noticeBefore: pick("終了通知期限") || noticeOf(context) || (v5TermLabel(context) ? "3か月" : "") || "1か月",
    region: pick("許諾地域") || "全世界",
    language: pick("許諾言語") || "日本語",

    // 翻訳版（A-033）。条件明細があればそちらが本体。作品ごとに率が違うので
    // 条文には率を書かず、一覧の「翻訳版」欄を指す。条件が無いときだけ、
    // これまでどおり手入力の取り分（1枚に1つ）で書く。
    hasTranslationConditions: transTitles.length > 0,
    translationConsentRequired: transTitles.some((t) => t.translationConsentRequired),
    translationConsentAllCovered: transTitles.length > 0
      && !transTitles.some((t) => t.translationConsentRequired),
    // 要と不要が混ざる（作品ごとに違う）。条文は一覧の欄を指して書き分ける。
    translationConsentMixed: transTitles.some((t) => t.translationConsentRequired)
      && transTitles.some((t) => !t.translationConsentRequired),
    hasTranslation: translationShare != null || transTitles.length > 0,
    // 第５条の支払の行の枠。載っていない媒体は本文（188 以降のひな形）が行ごと「—」にする（A-111）。
    hasPrintMedia, hasDigitalMedia,
    hasLumpFee: lumpModes.length > 0,
    lumpFeeText: lumpFeeArticleText(lumpModes),
    lumpPayText: lumpModes.length ? LUMP_PAY_ARTICLE_TEXT : "",
    // 第４条 電子：電子の条件が全部「入金額」基準なら 乙の受領額 × 料率。混ざれば本文は配信価格の式のまま、備考の行を指す（197 以降のひな形）。
    digitalReceiptBasis: hasDigitalMedia && digitalConds.length > 0 && digitalConds.every((c) => String(c.priceBasis) === "receipts"),
    digitalBasisMixed: digitalConds.some((c) => String(c.priceBasis) === "receipts") && !digitalConds.every((c) => String(c.priceBasis) === "receipts"),
    // 翻訳の立て付け（A-034）。条文と一覧の見出しがこれで入れ替わる。
    translationDerivative,
    translationLabel,
    translationSellOff: pick("翻訳物の在庫販売期間") || "6か月",
    translationShare: translationShare == null ? "" : percentText(translationShare),
    // 支払の表は条件明細の支払条件から写す（読めた語が欄の手入力に勝つ）。読めなければ欄、欄も空なら既定。
    payPrint: payment.payPrint ?? (pick("紙の支払時期") || (hasPrintMedia ? "翌月末日" : "—")),
    // 電子の条件が 1 本も無ければ「—」（配信が無いのに集計期間と支払時期が出ていた。A-107）。欄に書いてあればそれ。
    digitalPeriod: payment.digitalPeriod ?? (pick("電子の集計期間") || (hasDigitalMedia ? "7月1日〜翌年6月30日" : "—")),
    payDigital: payment.payDigital ?? (pick("電子の支払時期") || (hasDigitalMedia ? "10月末日" : "—")),
    // V5 の 05 の紙・電子の行（条件明細の支払条件から。年 1 回・年 2 回・年 4 回）。画面の欄の既定（年 1 回）は V3 の紙面のものなので使わず、
    // 読めなければ V5 の既定の文（紙は刷ごと翌月末日、電子は年 4 回・翌四半期の末日）。
    v5PrintPayText: v5PrintPayText(payment.payPrint),
    v5DigitalPayText: v5DigitalPayText(payment.digitalPeriod, payment.payDigital),
    payTranslation: payment.payTranslation ?? (pick("翻訳版の支払時期") || (translationShare != null || transTitles.length > 0 ? "翌々月末日" : "—")),
    // 同じ値を欄の名前でも返す。画面の欄が「計算（条件明細から）」になり、手入力で上書きされない。
    ...(payment.payPrint ? { "紙の支払時期": payment.payPrint } : {}),
    ...(payment.digitalPeriod ? { "電子の集計期間": payment.digitalPeriod } : {}),
    ...(payment.payDigital ? { "電子の支払時期": payment.payDigital } : {}),
    ...(payment.payTranslation ? { "翻訳版の支払時期": payment.payTranslation } : {}),
    specialNotes: pick("特記事項"),

    hasBank: Boolean(bank),
    // V5：電子の算定の基礎が作品で混ざるときだけ、一覧の電子の欄に「（受領額）」「（配信価格）」を添える。
    titles: numbered.titles,
    /** 一覧の番号の引き継ぎ（訂正版）。画面の作品一覧が読む。本文は差さない。 */
    pubNumbering: numbered.numbering,
    // V5 の本文の「翻訳版」の行（許諾内容・許諾料・支払時期。r11 から）。翻訳版の再許諾の条件が載っているときだけ出す。
    v5Translation: transRows.size > 0,
    v5TransConsentRequired: transRows.size > 0 && !transConsentMixed && [...transRows.values()][0] === "要",
    v5TransConsentMixed: transConsentMixed,
    /** 一覧に載る作品の点数。第１条の要約と別紙1の見出しに出る（r5）。 */
    titleCount: titles.length,
    hasAnyDigital: titles.some((t) => t.hasOwnDigital),
    /** 作品ごとの許諾期間が一覧に出ているか。第３条がそちらを指す（A-039）。 */
    hasWorkTerms: titles.some((t) => t.hasTerm),
    ...multiPatch(titles, conditions, pick, translationShare, { print: hasPrintMedia, digital: hasDigitalMedia })
  };
}

// ---------------------------------------------------------------------------
// 作品ごとに番号を持つ条件書（pub_license_terms_multi）
// ---------------------------------------------------------------------------

/** 既定の文言（DucQrews の条件書 v4 のまま）。文書ごとに画面で直せる。 */
export const MULTI_DEFAULTS = {
  preambleExtra: "著作権者はいずれも許諾者とする。",
  grantPrint: "独占的に許諾する。許諾者は、許諾期間中、本著作物について被許諾者以外の第三者に対し出版を許諾しない。ただし、許諾者自身が本著作物を利用することは妨げられない。この場合において、当該利用が被許諾者による本出版物の販売と競合するときは、許諾者は、利用の時期、数量、販売経路その他の態様につき、被許諾者の販売に不当な影響を及ぼさないよう配慮するものとする。",
  grantDigital: "独占的に許諾する（条件：主要電子書籍ストアにて配信。DRM適用）。許諾者は、許諾期間中、本著作物について被許諾者以外の第三者に対し電子書籍の配信を許諾しない。ただし、許諾者自身が本著作物を利用することは妨げられない。この場合において、当該利用が被許諾者による電子出版物の配信と競合するときは、許諾者は、利用の時期、数量、販売経路その他の態様につき、被許諾者の配信に不当な影響を及ぼさないよう配慮するものとする。",
  grantTranslation: "独占的に許諾する。被許諾者は、本著作物の翻訳（二次的著作物の作成）ならびに翻訳版の出版および配信を、自ら行い、または第三者に再許諾することができる。再許諾の条件は、本条件書に定める許諾地域および許諾期間の範囲内とする。",
  grantPromo: "本出版物の販売促進、広告宣伝、営業資料、プレスリリース、SNS告知その他これらに準ずる目的に必要な範囲で許諾する。",
  grantSecondary: "通常の条件書では対象外（二次的著作物）。本条件書により当然に許諾されるものではなく、当事者間で追加条件書、覚書その他の書面により別途合意した場合に限り許諾される。",
  // 翻訳版の条件明細を載せていないときの料率（再許諾先から受領した許諾料に対する率）。
  translationRate: "50%",
  translationBasis: "算定の基礎は、源泉徴収税額および海外送金手数料を控除した後の被許諾者の実受領額とする。",
  payTiming: "紙書籍：都度払い（刊行日を含む月の翌月末日払い）。電子書籍：年1回・10月末日払い（算定期間：毎年7月1日から翌年6月末日まで、同日締め）。翻訳版：被許諾者が再許諾先から許諾料を受領した日を含む月の翌々月末日払い。報告明細：利用形態別の数量・単価・金額を記載した報告書を提出。",
  // 上の文を利用形態ごとに分けたもの。欄を直していないとき、この紙に行のある利用形態の文だけを出す。
  payTimingParts: {
    print: "紙書籍：都度払い（刊行日を含む月の翌月末日払い）。",
    digital: "電子書籍：年1回・10月末日払い（算定期間：毎年7月1日から翌年6月末日まで、同日締め）。",
    translation: "翻訳版：被許諾者が再許諾先から許諾料を受領した日を含む月の翌々月末日払い。",
    report: "報告明細：利用形態別の数量・単価・金額を記載した報告書を提出。"
  },
  coAuthorPay: [
    "基本契約第12条第3項に基づき、被許諾者は、許諾者が書目ごとに定めて被許諾者に通知した対価の配分割合（以下「配分割合」という）に従い、「力造」名義以外の者（以下「共著者」という）に配分されるべき対価（以下「共著者分」という）を、各共著者に直接支払い、その額を許諾者への支払額から控除する。「力造」名義に配分される対価は、許諾者に支払う。これに伴う源泉徴収、支払調書の作成その他の事務は、被許諾者が行う。",
    "前項にかかわらず、被許諾者が許諾者に対し、特定の支払について共著者への分配を書面（電子メールを含む）により委託した場合は、被許諾者は当該支払について共著者分を含む全額を許諾者に支払い、許諾者がこれを各共著者に分配する（源泉徴収、支払調書の作成その他の事務を含む）。この場合、被許諾者は許諾者に対し、分配業務の委託料として、委託1回につき金50,000円（消費税別）を支払う。委託を行うか否かは、被許諾者が決定する。",
    "許諾者は、第1項の直接支払に必要な共著者の情報（氏名、住所、振込先口座、個人番号その他法令上必要なもの）を取りまとめ、被許諾者に提供する。配分割合に変更が生じたときは、許諾者は、変更後の配分割合およびその適用開始時期を遅滞なく被許諾者に通知し、被許諾者は、当該通知の到達後に行う支払から変更後の配分割合を適用する。被許諾者は、当該情報を当該支払および法令上の手続の目的にのみ利用する。許諾者から当該情報の提供がないために被許諾者が直接支払を行えない場合、被許諾者は当該支払について共著者分を含む全額を許諾者に支払うものとし、この場合、前項の委託料は生じない。"
  ].join("\n"),
  thirdPartyIp: "対象著作物ごとに上記一覧の「共同著作・第三者権利」欄および「備考」欄に記載のとおり。",
  // 4 版目から、一覧の欄の名前は「共著者等」。
  thirdPartyIpNames: "対象著作物ごとに上記一覧の「共著者等」欄および「備考」欄に記載のとおり。",
  copyrightNotice: "対象著作物ごとに上記一覧の「著作権表示」欄記載のとおり。",
  priorAgreements: [
    "本条件書の対象著作物および許諾内容に関し、締結日以前に両当事者間で成立した契約、覚書、条件書、発注書、請求書、電子メール、口頭・黙示の合意、取引慣行その他形式を問わない一切の合意（以下「旧契約等」）は、本条件書および基本契約に統合される。",
    "相互に矛盾・抵触する場合、本条件書、基本契約、旧契約等の順に優先する。",
    "前二項にかかわらず、本条件書に明示されていない商品化、映像化、デジタルゲーム化その他の追加利用は、別途書面または電磁的方法により合意した場合に限り許諾される。"
  ].join("\n"),
  closing: "本個別契約に定めのない事項は基本契約の定めによる。"
} as const;

/** 作品ごとに番号を持つ条件書の項目（一覧形式の項目に足す）。初期値は v4 の文言。 */
export const PUB_TERMS_MULTI_EXTRA_VARIABLES: TemplateVariable[] = [
  { name: "締結日", label: "締結日（空なら「年　月　日」の空欄で出る）", type: "date", group: "I. 基本情報", noGuess: true },
  { name: "個別利用許諾番号", label: "個別利用許諾番号（頭書き）", group: "I. 基本情報", noGuess: true,
    helpText: "空なら、載せた作品の番号を「最小〜最大」でまとめます（例：ARC-PUBT-2026-0012〜0029）。途中の番号を分けて書くときはここに入れます（例：ARC-PUBT-2026-0012〜0014・0017〜0027・0029）" },
  { name: "基本契約の日付", label: "基本契約の日付（前文の「◯年◯月◯日付 基本契約書」）", type: "date", group: "I. 基本情報", noGuess: true,
    helpText: "空なら、基本契約の記録の締結日で出ます。締結版の契約書の日付が記録と違うときだけ、ここに入れます（この紙だけに効き、基本契約の記録は変わりません）" },
  { name: "副題", label: "副題（タイトルの右。例：1通目／神我狩シリーズ）", group: "I. 基本情報", noGuess: true },
  { name: "前文の追記", label: "前文の追記（点数のあとに続ける文）", type: "textarea", group: "I. 基本情報", noGuess: true,
    default: MULTI_DEFAULTS.preambleExtra },
  { name: "許諾内容_紙", label: "許諾内容：紙媒体出版", type: "textarea", group: "VIII. 条文（作品ごとに番号）", noGuess: true, default: MULTI_DEFAULTS.grantPrint },
  { name: "許諾内容_電子", label: "許諾内容：電子書籍配信", type: "textarea", group: "VIII. 条文（作品ごとに番号）", noGuess: true, default: MULTI_DEFAULTS.grantDigital },
  { name: "許諾内容_翻訳", label: "許諾内容：翻訳版", type: "textarea", group: "VIII. 条文（作品ごとに番号）", noGuess: true, default: MULTI_DEFAULTS.grantTranslation,
    helpText: "翻訳版の条件明細を載せていなくても、この文と対価の行（再許諾先から受領した許諾料の◯%）が出ます" },
  { name: "翻訳版の行", label: "翻訳版の行（許諾内容・対価）", type: "select", options: ["出す", "出さない"],
    group: "VIII. 条文（作品ごとに番号）", noGuess: true, default: "出す",
    helpText: "翻訳版を書かない紙にするときだけ「出さない」。翻訳版の条件明細を載せているときは、いつも出ます" },
  { name: "許諾内容_販促", label: "許諾内容：販促・広告利用", type: "textarea", group: "VIII. 条文（作品ごとに番号）", noGuess: true, default: MULTI_DEFAULTS.grantPromo },
  { name: "許諾内容_二次利用", label: "許諾内容：二次利用", type: "textarea", group: "VIII. 条文（作品ごとに番号）", noGuess: true, default: MULTI_DEFAULTS.grantSecondary },
  { name: "翻訳版の料率", label: "翻訳版：許諾料の率（翻訳版の条件明細を載せていないとき）", group: "VIII. 条文（作品ごとに番号）", noGuess: true,
    default: MULTI_DEFAULTS.translationRate,
    helpText: "「被許諾者が再許諾先から受領した許諾料の◯◯」の◯◯。翻訳版の条件明細を載せているときは、その料率が出ます（この欄は使いません）" },
  { name: "翻訳版の算定の基礎", label: "翻訳版：算定の基礎", type: "textarea", group: "VIII. 条文（作品ごとに番号）", noGuess: true, default: MULTI_DEFAULTS.translationBasis },
  { name: "支払時期・方法", label: "支払時期・方法", type: "textarea", group: "VIII. 条文（作品ごとに番号）", noGuess: true, default: MULTI_DEFAULTS.payTiming,
    helpText: "初期値のままなら、この紙に行のある利用形態（紙・電子・翻訳版）の文だけが出ます。直せば、書いたとおりに出ます" },
  { name: "共著者分の支払", label: "共著者分の支払（1 行 1 項。空にすると欄ごと出さない）", type: "textarea", group: "VIII. 条文（作品ごとに番号）",
    noGuess: true, default: MULTI_DEFAULTS.coAuthorPay },
  { name: "旧合意", label: "旧合意・過去利用（1 行 1 項）", type: "textarea", group: "VIII. 条文（作品ごとに番号）", noGuess: true, default: MULTI_DEFAULTS.priorAgreements },
  { name: "特記事項（作品ごと）", label: "特記事項（1 行 1 項。最後に「本個別契約に定めのない事項は基本契約の定めによる。」が付く）",
    type: "textarea", group: "VI. 特記事項", noGuess: true }
];

/** 条件の媒体ごとの id の欄（一覧の行）。 */
export const PUB_ROW_CONDITION_KEYS = ["print_condition_id", "digital_condition_id", "trans_print_condition_id", "trans_digital_condition_id"] as const;

/**
 * 一覧の行が、文書に無くなった条件だけを指しているか（その行は紙に出さない）。
 * 条件 id を 1 つも持たない行（手で足した行）は false。resolve は、行の id の条件（改訂・重複の付け替え後を含む）を返す。
 */
export function isStalePubRow(row: Data, resolve: (row: Data, key: string) => Data | undefined): boolean {
  const ids = PUB_ROW_CONDITION_KEYS.filter((k) => row[k] != null && String(row[k]).trim() !== "");
  if (!ids.length) return false;
  return !ids.some((k) => resolve(row, k));
}

/** 頭が同じ番号の並び（ARC-PUBT-2026-0012 …）を、末尾の数字の順に。頭が違う・数字で終わらない番号が混ざれば null。 */
function numberedRun(nos: string[]): Array<{ n: string; head: string; digits: string; num: number }> | null {
  const list = [...new Set(nos.map((n) => n.trim()).filter(Boolean))];
  const parsed = list.map((n) => ({ n, m: n.match(/^(.*-)(\d+)$/) }));
  if (!parsed.length || !parsed.every((p) => p.m) || new Set(parsed.map((p) => p.m![1])).size !== 1) return null;
  return parsed.map((p) => ({ n: p.n, head: p.m![1]!, digits: p.m![2]!, num: Number(p.m![2]) })).sort((a, b) => a.num - b.num);
}

/**
 * 頭書きの番号。載せた作品の番号を「最小〜最大」でまとめる（ARC-PUBT-2026-0012〜0029）。
 * 途中の番号が飛んでいても 1 つの範囲にする（15 個を「・」で並べると頭書きが 2 行になる）。飛んでいる番号は
 * termsNoGaps で分かるので、画面の注意に出す。頭が違う番号が混ざるときだけ「・」で並べる。
 */
export function termsNoRange(nos: string[]): string {
  const list = [...new Set(nos.map((n) => n.trim()).filter(Boolean))];
  if (!list.length) return "";
  const run = numberedRun(list);
  if (!run) return list.join("・");
  if (run.length === 1) return run[0]!.n;
  return `${run[0]!.n}〜${run[run.length - 1]!.digits}`;
}

/** 「最小〜最大」の範囲に入るが、この紙に載っていない番号（ARC-PUBT-2026-0015 …）。 */
export function termsNoGaps(nos: string[]): string[] {
  const run = numberedRun(nos);
  if (!run || run.length < 2) return [];
  const have = new Set(run.map((r) => r.num));
  const width = run[0]!.digits.length;
  const out: string[] = [];
  for (let v = run[0]!.num + 1; v < run[run.length - 1]!.num && out.length < 200; v += 1) {
    if (!have.has(v)) out.push(`${run[0]!.head}${String(v).padStart(width, "0")}`);
  }
  return out;
}

const lines = (v: string) => v.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
/** 作品で 1 つにそろっている値（そろっていなければ null）。 */
const uniform = (values: string[]): string | null => {
  const set = [...new Set(values.filter((v) => v && v !== "—"))];
  return set.length === 1 ? set[0]! : null;
};

/**
 * 翻訳版（再許諾）の条件明細の料率を 1 文に。全部同じなら「50%」、紙と電子で違えば「紙 50%／電子 40%」。
 * 同じ媒体のなかで作品によって違うときは空（1 枚に書けないので、警告で紙を分けてもらう）。
 */
export function translationRateText(conditions: Data[]): string {
  const trans = conditions.filter((c) => isTranslationCondition(c));
  const rates = (media: PubMedia | null) => trans.filter((c) => media === null || mediaOfCondition(c) === media)
    .map((c) => percentText(c.ratePct));
  const all = uniform(rates(null));
  if (all) return all;
  const parts: string[] = [];
  for (const [media, label] of [["print", "紙"], ["digital", "電子"]] as const) {
    if (!rates(media).length) continue;
    const one = uniform(rates(media));
    if (!one) return "";
    parts.push(`${label} ${one}`);
  }
  return parts.join("／");
}

function multiPatch(titles: Data[], conditions: Data[], pick: (...keys: string[]) => string, translationShare: number | null,
                    media: { print: boolean; digital: boolean } = { print: true, digital: true }): Data {
  const own = conditions.filter((c) => !isTranslationCondition(c));
  const prints = own.filter((c) => mediaOfCondition(c) === "print");
  const exemptFirst = uniform(prints.map((c) => text(c.royaltyExemptFirstCopies)));
  const transRates = conditions.filter((c) => isTranslationCondition(c)).map((c) => percentText(c.ratePct));
  const hasTranslation = transRates.length > 0 || translationShare != null || pick("翻訳版の行") !== "出さない";
  // 支払時期・方法。欄を直していれば書いたとおり。初期値のままなら、この紙に行のある利用形態の文だけにする
  // （再許諾だけの紙に「紙書籍：…。電子書籍：…。」が出ないように）。
  const typedTiming = pick("支払時期・方法");
  const timingParts = MULTI_DEFAULTS.payTimingParts;
  const payTiming = typedTiming && typedTiming !== MULTI_DEFAULTS.payTiming ? typedTiming
    : [media.print ? timingParts.print : "", media.digital ? timingParts.digital : "",
       hasTranslation ? timingParts.translation : "", timingParts.report].join("");
  const nos = titles.map((t) => text(t.termsNo)).filter(Boolean);
  const special = lines(pick("特記事項（作品ごと）"));
  const coAuthor = lines(pick("共著者分の支払"));
  const prior = lines(pick("旧合意"));
  return {
    // 頭書きの番号。欄に入れたらそのまま、空なら載せた作品の番号を「最小〜最大」でまとめる。
    termsNoRange: pick("個別利用許諾番号").trim() || termsNoRange(nos),
    // 締結日は欄に入れたときだけ（Word と同じく、署名の前の紙は「2026年　　月　　日」）。決定日では埋めない。
    multiSignDate: pick("締結日"),
    // 締結日が空のとき（締結の前に出す紙）、ヘッダは「2026年　　月　　日」と年だけ入れる（Word と同じ）。
    signYear: new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric" }).format(new Date()).replace(/[^0-9]/g, ""),
    subtitle: pick("副題"),
    preambleExtra: pick("前文の追記"),
    grantPrint: pick("許諾内容_紙"), grantDigital: pick("許諾内容_電子"), grantTranslation: pick("許諾内容_翻訳"),
    grantPromo: pick("許諾内容_販促"), grantSecondary: pick("許諾内容_二次利用"),
    // 料率は紙 1 枚で 1 つ（作品で違えば「一覧のとおり」にせず警告で分けてもらう）。
    printRateAll: uniform(titles.map((t) => text(t.printRate))) ?? "",
    digitalRateAll: uniform(titles.map((t) => text(t.digitalRate))) ?? "",
    // 翻訳版の料率。翻訳版の条件明細を載せていればその料率（そろっていなければ空）。載せていなければ、
    // 欄「翻訳版取り分」→ 欄「翻訳版の料率」（初期値 50%）の順。
    translationRateAll: transRates.length ? translationRateText(conditions)
      : translationShare != null ? percentText(translationShare) : pick("翻訳版の料率"),
    // 翻訳版の行（許諾内容・対価）を出すか（5 版目から）。翻訳版の条件明細を載せていなくても出す。
    // 翻訳版を書かない紙にするときだけ、欄「翻訳版の行」を「出さない」にする
    // （文の欄は空にしても初期値に戻るので、出す・出さないは別の欄で決める）。
    multiHasTranslation: hasTranslation,
    exemptFirstCopies: exemptFirst && Number(exemptFirst) > 0 ? Number(exemptFirst).toLocaleString("ja-JP") : "",
    translationBasis: pick("翻訳版の算定の基礎"),
    payTiming,
    coAuthorPay: coAuthor, hasCoAuthorPay: coAuthor.length > 0,
    priorAgreements: prior, hasPriorAgreements: prior.length > 0,
    thirdPartyIp: MULTI_DEFAULTS.thirdPartyIp,
    thirdPartyIpNames: MULTI_DEFAULTS.thirdPartyIpNames,
    copyrightNoticeText: MULTI_DEFAULTS.copyrightNotice,
    multiSpecial: [...special, MULTI_DEFAULTS.closing]
  };
}

/** 作品ごとに番号を持つ条件書だけの警告（料率・期間がそろっているか、番号・按分）。 */
export function pubTermsMultiWarnings(context: Data, manual: Data = {}): Warning[] {
  const out: Warning[] = [];
  const patch = pubTermsPatch(context, {});
  const titles = list(patch.titles);
  const rateSets = (key: string) => [...new Set(titles.map((t) => text(t[key])).filter((v) => v && v !== "—"))];
  for (const [key, label] of [["printRate", "紙"], ["digitalRate", "電子"]] as const) {
    const set = rateSets(key);
    if (set.length > 1) out.push({ kind: "other", message: `${label}の料率が作品で違います（${set.join("・")}）。この条件書は料率を 1 つで書くので、料率ごとに紙を分けてください` });
  }
  const trans = list(context.conditions).filter((c) => isTranslationCondition(c));
  if (trans.length && !translationRateText(trans)) {
    out.push({ kind: "other", message: `翻訳版（再許諾）の料率が作品で違います（${[...new Set(trans.map((c) => percentText(c.ratePct)))].join("・")}）。この条件書は料率を 1 つで書くので、料率ごとに紙を分けてください` });
  }
  const terms = [...new Set(titles.map((t) => text(t.term)).filter(Boolean))];
  if (terms.length > 1) out.push({ kind: "other", message: `許諾期間が作品で違います（${terms.length} 通り）。期間ごとに紙を分けてください` });
  const missing = titles.filter((t) => !text(t.termsNo)).map((t) => text(t.title));
  if (missing.length) out.push({ kind: "other", message: `作品の個別契約がまだ無い作品があります（${missing.slice(0, 5).join("・")}${missing.length > 5 ? ` ほか ${missing.length - 5}` : ""}）。決定のときに作品ごとに個別利用許諾番号を振ります` });
  // 頭書きの番号は「最小〜最大」でまとめる。途中に、この紙に載っていない番号があれば知らせる
  // （欄に書いてあれば、書いたとおりに出るので知らせない）。
  const headNo = text(manual["個別利用許諾番号"] ?? "").trim();
  const gaps = headNo ? [] : termsNoGaps(titles.map((t) => text(t.termsNo)).filter(Boolean));
  if (gaps.length) {
    const tail = (n: string) => n.match(/(\d+)$/)?.[1] ?? n;
    out.push({ kind: "other", message: `頭書きの個別利用許諾番号は「${text(patch.termsNoRange)}」とまとめています。`
      + `この範囲のうち ${gaps.slice(0, 8).map(tail).join("・")}${gaps.length > 8 ? ` ほか ${gaps.length - 8}` : ""} はこの紙に載っていません。`
      + "分けて書くなら「個別利用許諾番号（頭書き）」の欄に入れてください" });
  }
  // 按分（共著の取り分）と著作権表示の食い違い。
  for (const t of titles) {
    if (t.shareMissing) out.push({ kind: "other", message: `${text(t.title)}：按分に許諾者の取り分がありません（備考は「取り分 0%」で出ます）。按分の相手先を確かめてください` });
    const names = text(t.copyright).split(/[／/、,]/).map((x) => x.trim()).filter(Boolean);
    if (names.length > 1 && !t.hasShares) out.push({ kind: "other", message: `${text(t.title)}：著作権表示に ${names.length} 名ありますが、条件明細に共著の取り分がありません（共同著作は「なし」で出ます）` });
    if (names.length <= 1 && t.hasShares) out.push({ kind: "other", message: `${text(t.title)}：条件明細に共著の取り分がありますが、著作権表示が 1 名です` });
  }
  return out;
}
