/**
 * 重複した作品の見つけ方（まとめて直すの「重複の候補」）。画面からも読むので純粋関数だけを置く。
 *
 * 題名を「比べる形」にして同じなら重複の候補：全角半角・大文字小文字をそろえ（NFKC）、空白と記号を落とす。
 * 例：「シナリオのためのミリタリー事典　知っておきたい軍隊・兵器・お約束110」と
 *     「シナリオのためのミリタリー事典 知っておきたい軍隊･兵器･お約束１１０」は同じ。
 */

/** 落とす文字（NFKC のあと）。SQL の TITLE_KEY_SQL と同じ並び。 */
export const TITLE_KEY_DROP = "\\s\\-_.,:;!?'\"`~^|/\\\\()\\[\\]{}<>＜＞・･、。「」『』【】〈〉《》〔〕“”‘’…‥―‐－〜～";

/** 題名の比べる形（純粋関数）。 */
export function titleKey(title: string | null | undefined): string {
  const s = String(title ?? "").normalize("NFKC").toLowerCase();
  return s.replace(new RegExp(`[${TITLE_KEY_DROP}]`, "g"), "");
}

/** SQL で同じ形を作る式（列 col に当てる）。JS の titleKey と同じ。 */
export const titleKeySql = (col: string) =>
  `regexp_replace(lower(normalize(COALESCE(${col}, ''), NFKC)), '[${TITLE_KEY_DROP.replace(/'/g, "''")}]', '', 'g')`;

export interface DupWork { id: number; workCode: string | null; title: string; conditionCount: number; placed: boolean }
export interface DupGroup { key: string; works: DupWork[] }

/**
 * 残す側の既定（純粋関数）：条件の多い方、同じなら作品コードが移行の帯（90000 番台）でない方、それも同じなら古い（id の小さい）方。
 */
export function defaultKeep(works: DupWork[]): number {
  const migrated = (w: DupWork) => /-9\d{4}$/.test(w.workCode ?? "");
  return [...works].sort((a, b) => (b.conditionCount - a.conditionCount)
    || (Number(migrated(a)) - Number(migrated(b))) || (a.id - b.id))[0]!.id;
}
