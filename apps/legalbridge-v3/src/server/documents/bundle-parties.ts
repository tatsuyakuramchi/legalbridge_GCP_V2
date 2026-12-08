/**
 * 何枚かの文書を 1 通で送るとき、相手先が混ざっていないかを見る。
 *
 * - 相手先は名寄せ（統合）した先で比べる。名前が違っても統合先が同じなら同じ相手。
 * - 発注書が載っている基本契約の文書（器の親・発注台帳で選んだ基本契約）は、その発注書と一緒に送ってよい。
 *   基本契約の相手先の登録が発注書と別でも、人が「この発注書はこの基本契約の下」と決めているので混ぜて弾かない。
 */
export interface BundleDocument {
  id: number;
  /** 画面に出す相手先の名前（無ければ「（相手先なし）」）。 */
  name: string | null;
  /** 名寄せした相手先。引けなければ null（名前で比べる）。 */
  resolvedId: number | null;
  /** この文書が繋がっている契約。 */
  agreementId: number | null;
  /** この文書が載っている基本契約（器の親・発注台帳で選んだもの）。 */
  masterIds: number[];
}

/** 混ざっている相手先の名前。1 つ以下なら混ざっていない（空配列）。 */
export function mixedBundleParties(docs: BundleDocument[]): string[] {
  const masters = new Set(docs.flatMap((d) => d.masterIds.map(Number)));
  // 一緒に送る発注書が載っている基本契約の文書は、相手先の比べから外す。
  const rest = docs.filter((d) => !(d.agreementId != null && masters.has(Number(d.agreementId))
    && docs.some((o) => o.id !== d.id && o.masterIds.map(Number).includes(Number(d.agreementId)))));
  const keys = new Map<string, string>();
  for (const d of rest) {
    const label = d.name ?? "（相手先なし）";
    const key = d.resolvedId != null ? `p${d.resolvedId}` : `n${label}`;
    if (!keys.has(key)) keys.set(key, label);
  }
  return keys.size > 1 ? [...new Set(keys.values())] : [];
}
