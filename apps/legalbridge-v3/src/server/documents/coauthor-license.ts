/**
 * 出版許諾契約書（共著用・基本契約なしの 1 通。pub_coauthor_license）。叩き台（2026-12）。
 *
 * 共著の作品しか無い人と、基本契約を結ばずに 1 通で済ませるための契約書。
 * 画集の独立版（pub_collected_license）の要目・契約条項をもとに、別紙「収録作品リスト」と
 * 収録作品リストの条を外し、共著の条を足した。
 *
 *   ・書目（対象出版物）は出版の条件書V5 と同じく条件明細から組む（pubTermsPatch の titles）。
 *   ・1 人宛てに 1 通。料率は「本人の率（全体の率）」で出す（受取人宛ての条件書と同じ payeeRateText）。
 *     条件の相手先（代表）が自分も共著者なら、相手先を受取人として扱う（料率をその人の取り分で出すため）。
 *   ・一覧は 1 作品 1 行。許諾期間・著作権表示が全作品で同じなら、一覧の外の表に 1 回だけ書く。
 *   ・作品が多い（12 点を超える）ときは、基本契約V5＋条件書（別紙形式）を勧める。
 *
 * 条文は叩き台。法務部の確認を経てから使う（ひな形の登録 SQL：infra/v3/282）。
 */

import type { TemplateVariable } from "./binding.js";
import type { Warning } from "./preflight.js";
import { PUB_COAUTHOR_LICENSE_KEY, PUB_TITLES_ANNEX_HINT } from "./pub-terms.js";
import { THIRD_PARTY_LICENSEE, THIRD_PARTY_LICENSOR, specialItems } from "./pub-collected.js";

export { PUB_COAUTHOR_LICENSE_KEY };
export const isPubCoauthorTemplate = (templateKey: string): boolean => templateKey === PUB_COAUTHOR_LICENSE_KEY;

type Data = Record<string, any>;

const text = (v: unknown): string => (v == null ? "" : String(v).trim());
const list = (v: unknown): Data[] => (Array.isArray(v) ? v.filter((x): x is Data => Boolean(x) && typeof x === "object") : []);
const num = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** 欄の名前（画集の独立版と同じ名前を使う。前回の手入力を引き継げるように）。 */
/** 監修の対象の既定（画集と違い、トリミングは入れない）。 */
export const COAUTHOR_SUPERVISION_DEFAULT = "色校正、表紙および帯";

export const CA = {
  thirdParty: "第三者権利の処理",
  supervision: "監修の対象",
  special: "特記事項"
} as const;

/** 本文に無い欄。許諾期間は書目ごと（一覧）、自動更新と通知期限は本文の固定文言。基本契約は無い。 */
const DROP = new Set(["許諾開始日", "許諾終了日", "自動更新", "終了通知期限", "翻訳の扱い", "翻訳物の在庫販売期間",
  "翻訳版取り分", "紙の支払時期", "電子の集計期間", "電子の支払時期", "翻訳版の支払時期",
  "基本契約番号", "基本契約名", "署名欄"]);

/** 欄。出版の条件書V5 の欄から本文に無いものを外し、第三者権利・監修を足す。 */
export function coauthorVariables(base: TemplateVariable[]): TemplateVariable[] {
  const kept = base.filter((v) => !DROP.has(v.name)).map((v): TemplateVariable => {
    if (v.name === CA.special) {
      return { ...v, label: "特約事項（1 行に 1 項）", default: "",
               helpText: "末尾に「本契約は電子署名により締結し、電磁的記録をもって原本とする。」が自動で付きます。出版権を設定する、従前の合意を終了させる、などを 1 行ずつ" };
    }
    if (v.name === "更新期間") return { ...v, helpText: "書目ごとの許諾期間の満了の 3 か月前までに終了の通知が無ければ、この単位で自動更新（空なら条件の更新の単位、無ければ 1年）" };
    return v;
  });
  const group = "VI. 共著・権利処理";
  return [
    ...kept,
    { name: CA.thirdParty, label: "第三者の権利の処理", type: "select", options: [THIRD_PARTY_LICENSEE, THIRD_PARTY_LICENSOR],
      group, noGuess: true, default: THIRD_PARTY_LICENSEE,
      helpText: "一覧の「第三者権利」に共著者以外の権利者（原作の版元・商標権者など）がいるとき、その許諾を誰が取るか。既定は当社（乙）" },
    { name: CA.supervision, label: "校正・承認の対象", group, noGuess: true, default: COAUTHOR_SUPERVISION_DEFAULT,
      helpText: "第9条（校正および承認）で甲に提示するもの" }
  ];
}

// ------------------------------------------------------------------ 文脈

/**
 * 条件の相手先（代表）が自分も共著者のときは、相手先を受取人として扱う。
 * 受取人が無いままだと料率が全体の率で出る（共著用の契約書は本人の率で書く）。
 */
export function coauthorContext(context: Data): Data {
  if (num(context.payee?.partyId) != null) return context;
  const conditions = list(context.conditions);
  const cpId = num(context.condition?.counterpartyId ?? conditions[0]?.counterpartyId);
  if (cpId == null) return context;
  const inShares = conditions.some((c) => list(c.shares).some((s) => num(s.partyId) === cpId));
  if (!inShares) return context;
  return { ...context, payee: { partyId: cpId, name: text(context.condition?.counterparty?.name) } };
}

// ------------------------------------------------------------------ 差し込み

/** 作品で 1 つにそろっている値（そろっていなければ空）。 */
const uniform = (values: string[]): string => {
  const set = [...new Set(values.map(text))];
  return set.length === 1 && set[0] !== "" && set[0] !== "—" ? set[0]! : "";
};

/**
 * 行の備考。出版の条件書の備考から、この契約書では別の所に書くものを外す：
 * 「分配：…」（第4条に書く）と、要目の「許諾地域・言語」と同じ「許諾地域：…」「許諾言語：…」。
 */
function noteOf(t: Data, base: Data): string {
  const same = new Set([`許諾地域：${text(base.region)}`, `許諾言語：${text(base.language)}`]);
  return (text(t.noteBrief) || text(t.note)).split("／").map((x) => x.trim())
    .filter((x) => x !== "" && !x.startsWith("分配：") && !same.has(x)).join("／");
}

/** 共著用の値（pubTermsPatch の値に足す）。base は pubTermsPatch の値。 */
export function coauthorPatch(manual: Data, base: Data = {}): Data {
  const pick = (name: string): string => text(manual[name]);
  const titles = list(base.titles);
  // 許諾期間・著作権表示は全作品で同じことが多い。そろっていれば一覧の外に 1 回だけ書き、行を 1 段にする。
  const termAll = titles.every((t) => t.hasTerm) ? uniform(titles.map((t) => t.term)) : "";
  const copyrightAll = uniform(titles.map((t) => t.copyright));
  const rows: Data[] = titles.map((t) => {
    const parts = [
      !termAll && t.hasTerm ? `許諾期間 ${text(t.term)}` : "",
      !copyrightAll && text(t.copyright) ? `著作権表示 ${text(t.copyright)}` : "",
      text(t.thirdParty) && text(t.thirdParty) !== "なし" ? `第三者権利 ${text(t.thirdParty)}` : "",
      noteOf(t, base) ? `備考 ${noteOf(t, base)}` : ""
    ].filter(Boolean);
    return { ...t, subText: parts.join(" ／ "), hasSub: parts.length > 0 };
  });
  return {
    titles: rows,
    termAll, copyrightAll,
    hasThirdParty: rows.some((t) => text(t.thirdParty) && text(t.thirdParty) !== "なし"),
    thirdPartyByLicensee: pick(CA.thirdParty) !== THIRD_PARTY_LICENSOR,
    supervision: pick(CA.supervision) || COAUTHOR_SUPERVISION_DEFAULT,
    specialItems: specialItems(manual[CA.special]),
    showSignature: true
  };
}

// ------------------------------------------------------------------ 警告

export function coauthorWarnings(context: Data, values: Data = {}): Warning[] {
  const out: Warning[] = [];
  const conditions = list(context.conditions);
  const titles = list(values.titles);
  if (titles.length > PUB_TITLES_ANNEX_HINT) {
    out.push({ kind: "other", message: `対象の作品が ${titles.length} 点あります。この契約書は一覧を要目に置くので、`
      + "作品が多いと条文の前に表が何ページも続きます。著作物利用許諾基本契約書V5 と「個別利用許諾条件書V5（出版・別紙形式）」で作ってください" });
  }
  if (conditions.length && !conditions.some((c) => list(c.shares).length > 0)) {
    out.push({ kind: "other", message: "載せた条件明細に共著の取り分がありません。単独の作品だけなら、"
      + "基本契約V5 と「個別利用許諾条件書V5（出版・一覧形式）」で作ってください。共著なら、条件明細の「許諾料の分配」に共著者と取り分を入れてください" });
  }
  const representative = conditions.filter((c) => text(c.distribution) === "representative");
  if (representative.length) {
    out.push({ kind: "other", message: `条件明細 ${representative.map((c) => text(c.conditionNo) || `#${c.id}`).join("・")} は代表が受け取って分配する形です。`
      + "この契約書は当社が共著者それぞれに直接払う形（第4条・第14条）なので、代表宛ての通常の条件書で作るか、分配を「当社が各人に払う」にしてください" });
  }
  const payeeId = num(context.payee?.partyId ?? coauthorContext(context).payee?.partyId);
  const solo = conditions.filter((c) => list(c.shares).length > 0 && payeeId != null
    && !list(c.shares).some((s) => num(s.partyId) === payeeId));
  if (solo.length) {
    out.push({ kind: "other", message: `条件明細 ${solo.map((c) => text(c.conditionNo) || `#${c.id}`).join("・")} の取り分に、甲（宛先）が入っていません。`
      + "取り分に入っている共著者宛てで作ってください" });
  }
  return out;
}
