import { CONDITION_USAGE_TYPES, type ConditionUsageType } from "../core/condition-usage.js";

/**
 * 利用許諾条件の条件名の規則。
 *
 * 文書を作るときの条件検索で、人が付けた名前（「ito 原作ゲームデザイン」
 * 「◯◯ 英語版」）では、どの作品のどの使い方の料率か読めず迷っていた。
 * 作品に紐づく許諾の条件は、名前を打たせず
 *
 *   作品名｜取引モデル
 *
 * で組む。取引モデルはゲームなら「自社製造・自社販売」「再許諾」
 * 「自社製造・他社販売」、出版なら「紙出版」「電子出版」「再許諾」。
 * 再許諾だけは相手と目的で1本ずつ分かれるので
 *
 *   作品名｜再許諾（再許諾先／目的）
 *
 * とする。画面（セット登録・条件登録）も CSV 取込もサーバも同じ関数を通す。
 */

/** 条件名に使う取引モデルの呼び名。出版は「出版（紙）」ではなく「紙出版」で揃える。 */
export const USAGE_NAME_LABEL: Record<ConditionUsageType, string> = {
  in_house: "自社製造・自社販売",
  sublicense: "再許諾",
  oem: "自社製造・他社販売",
  pub_print: "紙出版",
  pub_digital: "電子出版",
  // 出版の再許諾（A-033。翻訳版に限らない）。相手が決まる前に作るので、再許諾先は名前に要らない。
  pub_sub_print: "再許諾（紙）",
  pub_sub_digital: "再許諾（電子）"
};

/** 再許諾先を名前に入れる取引モデル。出版の翻訳版は相手が後から決まるので入れない。 */
/**
 * 再許諾先は名前に必須ではない（A-063）。IN の再許諾条件はふつう作家×作品で1本
 * （作品名｜再許諾）で、その作品の許諾先すべてに効く。許諾先専用の料率のときだけ
 * 対象の許諾先が名前に入る（作品名｜再許諾（許諾先／目的））。
 */
const NEEDS_SUBLICENSEE = new Set<ConditionUsageType>([]);

export const NAME_SEPARATOR = "｜";

export interface NamingInput {
  workTitle: string;
  usageType: ConditionUsageType;
  /** 再許諾先の名称。再許諾のときだけ。 */
  sublicensee?: string | null;
  /** 再許諾の目的（例：英語版の製造販売、翻訳出版）。再許諾のときだけ。 */
  purpose?: string | null;
  /** 構成要素（作品のパート）の名前。パート単位の条件なら 作品名｜パート｜取引モデル（A-078）。 */
  partName?: string | null;
  /** 再許諾の種類。翻訳版なら、出版の再許諾の名前は 作品名｜翻訳版再許諾（紙）。 */
  sublicenseKind?: string | null;
}

/** 規則どおりの条件名。再許諾で再許諾先が無ければ null（付けられない）。 */
export function conditionNameFor(input: NamingInput): string | null {
  const base = String(input.workTitle ?? "").trim();
  if (!base) return null;
  const part = String(input.partName ?? "").trim();
  const title = part ? `${base}${NAME_SEPARATOR}${part}` : base;
  const base_label = USAGE_NAME_LABEL[input.usageType];
  if (!base_label) return null;
  // 出版の再許諾で翻訳版と分かっているものは、名前で読めるようにする（翻訳以外・未設定は「再許諾（紙）」のまま）。
  const label = input.sublicenseKind === "translation" && (input.usageType === "pub_sub_print" || input.usageType === "pub_sub_digital")
    ? `翻訳版${base_label}` : base_label;
  const to = String(input.sublicensee ?? "").trim();
  const why = String(input.purpose ?? "").trim();
  if (NEEDS_SUBLICENSEE.has(input.usageType)) {
    // ゲームの再許諾は相手ごとに1本ずつ立つので、相手が無いと名前が重なる。
    if (!to) return null;
    return `${title}${NAME_SEPARATOR}${label}（${why ? `${to}／${why}` : to}）`;
  }
  // 翻訳版は作品1点につき紙・電子で1本ずつ。相手が決まっていれば添える。
  if (to) return `${title}${NAME_SEPARATOR}${label}（${why ? `${to}／${why}` : to}）`;
  return `${title}${NAME_SEPARATOR}${label}`;
}

/**
 * 取引モデルの文字列を利用形態へ。CSV や旧い表記（「出版（紙）」「紙」「電子」、
 * 英字コード）も受ける。当たらなければ null。
 */
export function parseUsageType(text: unknown): ConditionUsageType | null {
  const s = String(text ?? "").trim().replace(/\s+/g, "").replace(/[()（）]/g, "");
  if (!s) return null;
  for (const u of CONDITION_USAGE_TYPES) {
    if (u.value === s.toLowerCase()) return u.value;
    if (USAGE_NAME_LABEL[u.value].replace(/[()（）]/g, "") === s) return u.value;
    if (u.label.replace(/[()（）]/g, "") === s) return u.value;
  }
  const alias: Record<string, ConditionUsageType> = {
    翻訳版: "pub_sub_print", 翻訳版紙: "pub_sub_print", 翻訳版再許諾紙: "pub_sub_print",
    翻訳版電子: "pub_sub_digital", 翻訳版再許諾電子: "pub_sub_digital",
    翻訳版再許諾: "pub_sub_print",
    // 以前の表記（翻訳版再許諾（紙）など）は上の行で受ける。出版の「再許諾紙」「再許諾電子」は表記の照合で当たる。
    紙: "pub_print", 出版紙: "pub_print", 紙出版: "pub_print", print: "pub_print",
    電子: "pub_digital", 出版電子: "pub_digital", 電子出版: "pub_digital", digital: "pub_digital",
    自社製造自社販売: "in_house", 自社販売: "in_house",
    自社製造他社販売: "oem", 他社販売: "oem",
    再許諾: "sublicense", サブライセンス: "sublicense"
  };
  return alias[s] ?? alias[s.replace(/[・･]/g, "")] ?? null;
}

export interface OutNamingInput {
  workTitle: string;
  /** 許諾言語。表示名を「、」で繋いだ文字列か、名前の配列。 */
  languages?: string | string[] | null;
  /** 許諾地域。同上。 */
  regions?: string | string[] | null;
  /** 相手先（再許諾先・販売先）の名前。 */
  partyName?: string | null;
}

/**
 * 許諾（OUT）の条件名の初期値。
 *
 *   作品名｜許諾言語｜許諾地域｜相手先名
 *
 * 再許諾・自社製造・他社販売の実績では、OUT 条件の条件名がそのまま
 * 利用許諾料計算書の「製品名」に出る。自由記述だと人によって書き方が割れ、
 * どの言語・地域の許諾ぶんの行かが紙から読めなかった。空の項目は飛ばす。
 * 言語・地域が複数なら「・」で繋ぐ（区切りの｜と混ざらないように）。
 */
export function outConditionNameFor(input: OutNamingInput): string {
  const list = (v: string | string[] | null | undefined) =>
    (Array.isArray(v) ? v : String(v ?? "").split(/[、,／/・]/))
      .map((s) => String(s ?? "").trim()).filter(Boolean).join("・");
  return [String(input.workTitle ?? "").trim(), list(input.languages), list(input.regions),
          String(input.partyName ?? "").trim()]
    .filter(Boolean).join(NAME_SEPARATOR);
}

/** 業務委託の条件名の区切り。 */
export const SERVICE_NAME_SEPARATOR = "_";

/**
 * 業務委託（委託料）の条件名。
 *
 *   作品名（原作名）_業務名
 *
 * 原作名は作品の項目の原作名（works.source_title）。空か作品名と同じなら括弧は付けない（作品名_業務名）。
 * 作品が無ければ業務名だけ。業務名が作品名で始まっていれば重ねない（区切りは _ に揃える）。
 * 同じ名前の条件がすでにあれば、末尾に _2, _3 … を付ける（withSerial）。
 */
export function serviceConditionNameFor(workTitle: string | null | undefined, taskName: string,
                                        sourceTitle?: string | null): string {
  const task = String(taskName ?? "").trim();
  const title = String(workTitle ?? "").trim();
  // 選んだ作品に原作名（works.source_title）があり、作品名と違えば括弧で添える：作品名（原作名）。
  const source = String(sourceTitle ?? "").trim();
  const work = title && source && source !== title ? `${title}（${source}）` : title;
  if (!work) return task;
  if (!task) return work;
  if (task === work) return task;
  // 「作品名 相手先」「作品名｜業務」のように作品名で始まる名前は、区切りを _ に揃える（作品名を重ねない）。
  const rest = task.startsWith(work) && /^[\s_｜|]/.test(task.slice(work.length))
    ? task.slice(work.length).replace(/^[\s_｜|]+/, "") : task;
  return rest ? `${work}${SERVICE_NAME_SEPARATOR}${rest}` : work;
}

/** すでにある名前と重なれば _2, _3 … を付ける（空いている最小の番号）。 */
export function withSerial(name: string, existing: Iterable<string>): string {
  const taken = new Set(Array.from(existing, (s) => String(s ?? "").trim()));
  if (!taken.has(name)) return name;
  for (let n = 2; ; n++) {
    const next = `${name}${SERVICE_NAME_SEPARATOR}${n}`;
    if (!taken.has(next)) return next;
  }
}
