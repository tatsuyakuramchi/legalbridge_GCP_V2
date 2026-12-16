/**
 * 同じ人宛て・同じひな形の出版の条件書・契約書を 1 通にまとめる（作業台 › 作る・送る）。
 *
 * 共著者の契約書を作品ごとに作ってしまった、条件書が何通にも分かれた、というとき、まだ送っていないうちに
 * 全部の条件（作品）を載せた 1 通の下書きに作り直す。決定すると、まとめた元の決定済みの文書は退く
 * （訂正版と同じ仕組み。番号はいちばん古い決定済みの文書のものを引き継ぐ）。まとめた元の下書きは捨てる。
 *
 * まとめられるのは、まだ送っていない文書（下書き・決定済み未送付）だけ。訂正版の下書きと、
 * 訂正版の下書きが開いている決定済みの文書は入れない（どちらが生きる版か決まっていない）。
 * ここは純粋関数だけ（画面も同じ判定を使う）。DB を触るのは routes.ts。
 */

/** まとめられるひな形（複数の作品を 1 通に載せられる出版の条件書・契約書）。作品ごとに番号を持つ条件書・画集は入れない。 */
export const MERGEABLE_KEYS: readonly string[] = [
  "pub_coauthor_license", "pub_license_terms_v3", "pub_license_terms_v3_annex", "pub_license_terms_v5", "pub_license_terms_v5_annex"
];
export const isMergeableTemplate = (templateKey: string | null | undefined): boolean => MERGEABLE_KEYS.includes(templateKey ?? "");

/** 共著用の契約書に別紙なしで載せる作品数の目安（超えたら別紙形式の条件書を勧める）。 */
export const COAUTHOR_WORKS_HINT = 12;
export const MERGE_REASON = "同じ相手先の文書を 1 通にまとめた";

export interface MergeCandidate {
  id: number;
  documentNo: string | null;
  status: string;
  templateKey: string | null;
  templateLabel?: string | null;
  supersedesId?: number | null;
  issuedAt?: string | null;
}
export interface MergeGroup<T extends MergeCandidate = MergeCandidate> { templateKey: string; templateLabel: string; docs: T[] }

/**
 * まとめられる組（同じひな形が 2 通以上）。blockedIds は訂正版の下書きが開いている決定済みの文書。
 * 並びは古い順（決定済みを先に、決定日 → id）。
 */
export function mergeGroups<T extends MergeCandidate>(docs: T[], blockedIds: Iterable<number> = []): Array<MergeGroup<T>> {
  const blocked = new Set(blockedIds);
  const byKey = new Map<string, T[]>();
  for (const d of docs) {
    if (!isMergeableTemplate(d.templateKey) || d.supersedesId || blocked.has(d.id)) continue;
    if (d.status !== "draft" && d.status !== "issued") continue;
    byKey.set(d.templateKey!, [...(byKey.get(d.templateKey!) ?? []), d]);
  }
  return [...byKey.entries()].filter(([, list]) => list.length >= 2).map(([templateKey, list]) => ({
    templateKey, templateLabel: list[0].templateLabel ?? templateKey, docs: [...list].sort(oldestFirst)
  }));
}

/**
 * ひな形をまたいでまとめられる文書（まとめられるひな形が 2 種類以上あるときだけ）。
 * まとめ先のひな形は、選んだ文書のひな形のどれか（画面で選ぶ）。並びは古い順。
 */
export function crossMergeDocs<T extends MergeCandidate>(docs: T[], blockedIds: Iterable<number> = []): T[] {
  const blocked = new Set(blockedIds);
  const list = docs.filter((d) => isMergeableTemplate(d.templateKey) && !d.supersedesId && !blocked.has(d.id)
    && (d.status === "draft" || d.status === "issued"));
  return new Set(list.map((d) => d.templateKey)).size >= 2 ? [...list].sort(oldestFirst) : [];
}

const oldestFirst = (a: MergeCandidate, b: MergeCandidate): number =>
  Number(b.status === "issued") - Number(a.status === "issued")
  || String(a.issuedAt ?? "").localeCompare(String(b.issuedAt ?? "")) || a.id - b.id;

export interface MergeSource extends MergeCandidate {
  agreementId: number | null;
  matterId: number | null;
  conditionIds: number[];
  manualInputs: Record<string, unknown>;
  /** 宛先（受取人の指定が無い文書は、条件明細の相手先）。呼ぶ側が引けたときだけ渡す。無ければ手入力の受取人で比べる。 */
  payeePartyId?: number | null;
}
export interface MergePlan {
  templateKey: string;
  conditionIds: number[];
  /** 番号を引き継ぐ元（まとめ先のひな形の、いちばん古い決定済みの文書）。無ければ null（新しい番号を取る）。 */
  primaryId: number | null;
  /** 決定したときに一緒に退かせる、ほかの決定済みの文書。 */
  extraIds: number[];
  /** まとめたら捨てる下書き。 */
  draftIds: number[];
  agreementId: number | null;
  matterId: number | null;
  manualInputs: Record<string, unknown>;
  /** 作品の行に手で入れた内容（著作権表示・備考）を引き継げなかった（行を条件から組み直す）。 */
  rowsRebuilt: boolean;
}

/** 手入力のうち、まとめた下書きに写さないもの（文書ごとの控え・明細）。 */
const DROP_KEYS = new Set(["items", "_repapers", "_supersedesExtra", "pub_titles"]);
const payeeOf = (m: Record<string, unknown>): number | null => {
  const n = Number(m._payeePartyId);
  return Number.isInteger(n) && n > 0 ? n : null;
};

/**
 * まとめ方を決める（純粋関数）。まとめられないときは理由を投げる。
 * 手入力は番号を引き継ぐ元（無ければ先頭の下書き）のものを写す。作品の一覧の行（pub_titles）は、
 * どの文書にも手で直した行があるときだけ繋げて引き継ぐ。無い文書が混じれば写さず、条件から組み直す。
 *
 * ひな形の違う文書をまとめるときは、まとめ先のひな形（targetKey。選んだ文書のひな形のどれか）を渡す。
 * 番号と手入力・合意は、まとめ先のひな形の文書から引き継ぐ（番号の頭が違う紙の番号は引き継がない）。
 * ほかのひな形の決定済みの文書は、決定のときに一緒に退く。作品の行は項目が違うので写さず、条件から組み直す。
 */
export function planMerge(sources: MergeSource[], targetKey?: string | null): MergePlan {
  if (sources.length < 2) throw new Error("まとめる文書を 2 通以上選んでください");
  const keys = [...new Set(sources.map((s) => s.templateKey ?? ""))];
  if (keys.some((k) => !isMergeableTemplate(k))) throw new Error("出版の条件書・契約書だけをまとめられます");
  if (keys.length !== 1 && !targetKey) throw new Error("ひな形の違う文書をまとめるときは、まとめ先のひな形を選んでください");
  const templateKey = targetKey ?? keys[0];
  if (!keys.includes(templateKey)) throw new Error("まとめ先のひな形は、選んだ文書のひな形から選んでください");
  const cross = keys.length !== 1;
  if (sources.some((s) => s.status !== "draft" && s.status !== "issued")) throw new Error("下書きか、決定済みでまだ送っていない文書だけをまとめられます");
  if (sources.some((s) => s.supersedesId)) throw new Error("訂正版の下書きはまとめられません。先に決定するか捨ててください");
  const payees = new Set(sources.map((s) => (s.payeePartyId !== undefined ? s.payeePartyId : payeeOf(s.manualInputs)) ?? 0));
  if (payees.size !== 1) throw new Error("宛先（受取人）の違う文書はまとめられません");
  const ordered = [...sources].sort(oldestFirst);
  const issued = ordered.filter((s) => s.status === "issued");
  // 番号・手入力・合意を引き継ぐのは、まとめ先のひな形の文書だけ。
  const same = ordered.filter((s) => s.templateKey === templateKey);
  const primary = same.find((s) => s.status === "issued") ?? null;
  const base = primary ?? same[0];
  // 受取人を指定した文書が混じっていれば、まとめた紙にも受取人を入れる（指定の無い文書を元にしても宛先が変わらないように）。
  const payee = [...payees][0] || null;
  const namedPayee = payee && sources.some((s) => payeeOf(s.manualInputs)) ? payee : null;
  const carried = Object.fromEntries(Object.entries(base.manualInputs ?? {}).filter(([k]) => !DROP_KEYS.has(k)));
  const rows = ordered.map((s) => (Array.isArray(s.manualInputs?.pub_titles) ? s.manualInputs.pub_titles as unknown[] : null));
  const hasRows = rows.some((r) => r && r.length > 0);
  const allRows = !cross && rows.every((r) => r && r.length > 0);
  const extraIds = issued.filter((s) => s.id !== primary?.id).map((s) => s.id);
  return {
    templateKey,
    conditionIds: [...new Set(ordered.flatMap((s) => s.conditionIds))],
    primaryId: primary?.id ?? null,
    extraIds,
    draftIds: ordered.filter((s) => s.status === "draft").map((s) => s.id),
    agreementId: base.agreementId ?? null,
    matterId: base.matterId ?? null,
    manualInputs: {
      ...carried,
      ...(namedPayee ? { _payeePartyId: namedPayee } : {}),
      ...(allRows ? { pub_titles: rows.flatMap((r) => r!) } : {}),
      ...(extraIds.length ? { _supersedesExtra: extraIds } : {})
    },
    rowsRebuilt: hasRows && !allRows
  };
}
