/**
 * 出版（紙・電子）の許諾料の「一括払い」（infra/v3/244）。純粋関数だけ（画面からも読む。DB の部品を読み込まない）。
 *
 * 紙・電子の条件ごとに、許諾料の払い方を選ぶ。
 *   royalty        … ロイヤリティだけ（これまでどおり。定価 × 部数 × 料率）
 *   lump           … 一括だけ（計算方式は定額。総額は一括の回の合計）
 *   lump_advance   … 一括＋ロイヤリティ。一括はロイヤリティの前払い（前払保証 ag_amount。計算書で差し引く）
 *   lump_separate  … 一括＋ロイヤリティ。別建て（一括とロイヤリティの両方を払う）
 * 一括は 1 回でも複数回でもよい。回ごとに支払時期を選ぶ：
 *   after_release … 刊行日（電子は配信開始予定日）を含む月の翌月末日
 *   on_date       … 任意の期日
 * 出版等利用許諾条件書には、一覧の「紙」「電子」欄（一括の額）、備考（回ごとの額と時期）、第４条・第５条の「一括払い」の行で出る。
 */

export type PubFeeMode = "royalty" | "lump" | "lump_advance" | "lump_separate";
export const PUB_FEE_MODES: PubFeeMode[] = ["royalty", "lump", "lump_advance", "lump_separate"];
export const PUB_FEE_MODE_LABEL: Record<PubFeeMode, string> = {
  royalty: "ロイヤリティ",
  lump: "一括",
  lump_advance: "一括＋ロイヤリティ（一括は前払い。ロイヤリティから差し引く）",
  lump_separate: "一括＋ロイヤリティ（別建て。両方払う）"
};

export type LumpPayRule = "after_release" | "on_date";
/** 一括の 1 回。amount は条件の通貨の主単位（円なら円）。 */
export interface LumpInstallment { seq: number; amount: number; payRule: LumpPayRule; payOn: string | null }

export type PubMediaKind = "print" | "digital";

/** 空・知らない値は royalty（これまでの条件）。 */
export const readPubFeeMode = (v: unknown): PubFeeMode =>
  (PUB_FEE_MODES as string[]).includes(String(v ?? "")) ? (v as PubFeeMode) : "royalty";
export const hasLump = (mode: PubFeeMode): boolean => mode !== "royalty";
/** 料率による許諾料があるか（一括だけの条件には無い）。 */
export const hasRoyalty = (mode: PubFeeMode): boolean => mode !== "lump";

export const lumpTotal = (installments: LumpInstallment[]): number =>
  installments.reduce((sum, i) => sum + (Number(i.amount) || 0), 0);

const MEDIA_LABEL: Record<PubMediaKind, string> = { print: "紙", digital: "電子" };
/** 支払時期の起点の呼び方。 */
export const RELEASE_LABEL: Record<PubMediaKind, string> = { print: "刊行日", digital: "配信開始予定日" };

export const yenText = (amount: number, currency = "JPY"): string =>
  currency === "JPY" ? `${amount.toLocaleString("ja-JP")}円`
    : `${currency} ${amount.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

const dateJa = (iso: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${Number(m[1])}年${Number(m[2])}月${Number(m[3])}日` : iso;
};

/** 1 回の支払時期の文（「刊行日を含む月の翌月末日」「2027年3月31日」）。 */
export function payRuleText(installment: Pick<LumpInstallment, "payRule" | "payOn">, media: PubMediaKind): string {
  if (installment.payRule === "on_date" && installment.payOn) return dateJa(installment.payOn);
  return `${RELEASE_LABEL[media]}を含む月の翌月末日`;
}

/**
 * 一覧の「紙」「電子」欄の文字。rateText は料率の欄にこれまで出していた文字（「10%」「2.5%（全体 10%）」）、
 * amountText は一括の額（「300,000円」。受取人宛てなら「75,000円（全体 300,000円）」）。
 *   lump           … 「一括 300,000円」
 *   lump_advance   … 「10%（一括 300,000円を前払い）」
 *   lump_separate  … 「10%＋一括 300,000円」
 */
export function lumpRateText(mode: PubFeeMode, rateText: string, amountText: string): string {
  const lump = `一括 ${amountText}`;
  if (mode === "lump") return lump;
  if (mode === "lump_advance") return `${rateText}（${lump}を前払い）`;
  if (mode === "lump_separate") return `${rateText}＋${lump}`;
  return rateText;
}

/** 備考に出す回ごとの文の頭（行の備考から古い文を落とすのに使う）。 */
export const lumpNoteHead = (media: PubMediaKind): string => `${MEDIA_LABEL[media]}の一括`;
export const isLumpNote = (s: string): boolean => s.startsWith(lumpNoteHead("print")) || s.startsWith(lumpNoteHead("digital"));

/**
 * 備考の 1 文（回ごとの額と支払時期）。
 *   1 回：「紙の一括 300,000円（刊行日を含む月の翌月末日までに支払う）」
 *   複数：「紙の一括 300,000円：1回目 100,000円（2027年1月31日まで）・2回目 200,000円（刊行日を含む月の翌月末日まで）」
 */
export function lumpScheduleText(media: PubMediaKind, installments: LumpInstallment[], currency = "JPY"): string {
  const rows = [...installments].sort((a, b) => a.seq - b.seq);
  if (!rows.length) return "";
  const head = `${lumpNoteHead(media)} ${yenText(lumpTotal(rows), currency)}`;
  if (rows.length === 1) return `${head}（${payRuleText(rows[0]!, media)}までに支払う）`;
  return `${head}：${rows.map((r, i) => `${i + 1}回目 ${yenText(r.amount, currency)}（${payRuleText(r, media)}まで）`).join("・")}`;
}

/**
 * 第４条「一括払い」の行の文。使っている払い方の分だけ書く（一覧を指して書く。作品ごとの額は一覧の欄）。
 */
export function lumpFeeArticleText(modes: Iterable<PubFeeMode>): string {
  const set = new Set(modes);
  if (![...set].some(hasLump)) return "";
  const parts = ["一覧の「紙」「電子」欄に「一括」の金額を記載した作品は、当該媒体について、その金額（税抜）を許諾料（以下「一括許諾料」という。）とする。"];
  if (set.has("lump")) parts.push("料率を併記しないものは、一括許諾料をもって当該媒体の許諾料の全部とし、料率による許諾料は発生しない。");
  if (set.has("lump_advance")) parts.push("「前払い」とあるものは、一括許諾料を料率による許諾料の前払いとし、料率による許諾料の累計額が一括許諾料の額を超えた分を支払う。");
  if (set.has("lump_separate")) parts.push("料率と「＋一括」で併記したものは、一括許諾料とは別に、料率による許諾料を支払う。");
  return parts.join("");
}

/** 第５条「一括払い」の行の文。 */
export const LUMP_PAY_ARTICLE_TEXT =
  "一括許諾料は、一覧の備考欄に記載する各回の金額を、各回の支払時期（紙は刊行日を含む月の翌月末日、電子は配信開始予定日を含む月の翌月末日、又は備考欄に記載の期日）までに支払う。";

/** 保存の前の確かめ（純粋関数。サーバと画面で同じ）。問題が無ければ null。 */
export function lumpProblem(mode: PubFeeMode, installments: LumpInstallment[], hasRate: boolean): string | null {
  if (!hasLump(mode)) return null;
  if (!installments.length) return "一括の回を 1 つ以上入れてください";
  for (const [i, r] of installments.entries()) {
    if (!(Number(r.amount) > 0)) return `${i + 1}回目の金額を入れてください`;
    if (r.payRule === "on_date" && !/^\d{4}-\d{2}-\d{2}$/.test(String(r.payOn ?? ""))) return `${i + 1}回目の期日を入れてください`;
  }
  if (hasRoyalty(mode) && !hasRate) return "一括＋ロイヤリティにするときは、条件に料率を入れてください";
  return null;
}
