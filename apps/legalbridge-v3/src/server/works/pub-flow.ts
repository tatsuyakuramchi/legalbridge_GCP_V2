/**
 * 出版の流れ（作品ごと・媒体ごとに 刊行物 → 許諾先との条件（OUT） → 作者との条件（IN））。
 *
 * 当社は作者から権利を取得し（IN）、版元（新紀元社・KADOKAWA・海外の出版社など）に出させる（OUT）。
 * 作者との条件の「出版（紙）」「出版（電子）」は、当社が自分で出す（自社刊行）ときと、版元に出させるときの両方に使う。
 * 画面では刊行物の関係から呼び分ける（自社出版／出版の許諾）。条件の値（usage_type）と名前は変えない。
 *
 * 画面（client）からも読むので、サーバの依存を持たない純粋関数だけを置く。
 */

export type PubMedia = "print" | "digital";
export const PUB_MEDIA_LABEL: Record<PubMedia, string> = { print: "紙", digital: "電子" };

export interface FlowEdition {
  id: number; media: PubMedia; relation: string;
  publisherPartyId: number | null; publisherName: string | null;
  isbn: string | null; cids: Array<{ cid: string; store: string | null }>;
  editionTitle: string | null; publishedOn: string | null;
  outConditionId: number | null; notes: string | null;
}
export interface FlowCondition {
  id: number; direction: string; usageType: string | null;
  counterpartyId: number | null; counterpartyName: string | null;
  /** OUT の出版の再許諾なら媒体（サーバが publicationOuts で決める）。 */
  pubMedia?: PubMedia | null;
  /** IN の対象の許諾先（版元・再許諾先）。あれば「どこから入る分か」はこの相手だけ。 */
  targetPartyName?: string | null;
}

/** IN 条件の媒体（出版だけ）。 */
export function inMediaOf(usageType: string | null): PubMedia | null {
  if (usageType === "pub_print" || usageType === "pub_sub_print") return "print";
  if (usageType === "pub_digital" || usageType === "pub_sub_digital") return "digital";
  return null;
}
/** OUT 条件の媒体（出版の再許諾・出版の利用形態）。 */
export function outMediaOf(c: FlowCondition): PubMedia | null {
  if (c.pubMedia) return c.pubMedia;
  return inMediaOf(c.usageType);
}

const uniq = (xs: string[]) => [...new Set(xs.filter(Boolean))];

/**
 * 作者との条件（IN）の呼び名（画面用）。
 *   出版（紙／電子）で、その媒体に自社刊行がある → 自社出版（紙）／自社配信（電子）
 *                    版元の刊行物だけがある      → 出版の許諾（紙）／出版の許諾（電子）
 *                    刊行物が無い                → null（元の呼び名のまま）
 * 再許諾（pub_sub_*）は元の呼び名のまま（null）。
 */
export function inPubLabel(usageType: string | null, editions: FlowEdition[]): string | null {
  if (usageType !== "pub_print" && usageType !== "pub_digital") return null;
  const media: PubMedia = usageType === "pub_print" ? "print" : "digital";
  const mine = editions.filter((e) => e.media === media);
  if (!mine.length) return null;
  if (mine.some((e) => e.relation === "own")) return media === "print" ? "自社出版（紙）" : "自社配信（電子）";
  return `出版の許諾（${PUB_MEDIA_LABEL[media]}）`;
}

/**
 * 作者との条件（IN）に「どこから入る分か」（版元の名前）。出版（紙／電子）だけ。
 * 対象の許諾先が決まっている条件は、その相手だけ（target に渡す）。
 */
export function inSources(usageType: string | null, editions: FlowEdition[], conditions: FlowCondition[], target?: string | null): string[] {
  if (target && (usageType === "pub_print" || usageType === "pub_digital")) return [target];
  const media = usageType === "pub_print" ? "print" : usageType === "pub_digital" ? "digital" : null;
  if (!media) return [];
  const fromEditions = editions.filter((e) => e.media === media && e.relation !== "own").map((e) => e.publisherName ?? "");
  const fromOuts = conditions.filter((c) => c.direction === "out" && c.usageType === "sublicense" && outMediaOf(c) === media)
    .map((c) => c.counterpartyName ?? "");
  return uniq([...fromEditions, ...fromOuts]);
}

export interface FlowLane {
  media: PubMedia;
  /** 刊行物と、その許諾先との条件（OUT）。条件の無い刊行物は outId が null（自社・グループ会社は持たないのが正しい）。 */
  editions: Array<{ edition: FlowEdition; outId: number | null; missingOut: boolean }>;
  /** 刊行物に結ばれていない許諾先との条件（OUT）。 */
  looseOuts: number[];
  /** 作者との条件（IN）。 */
  ins: number[];
}

/**
 * 作品の流れを媒体ごとに組む（純粋関数）。刊行物・出版の条件が 1 つも無い媒体は出さない。
 * 刊行物の許諾先との条件は、刊行物が指す条件、無ければ同じ版元・同じ媒体の再許諾の条件。
 */
export function buildFlow(editions: FlowEdition[], conditions: FlowCondition[]): FlowLane[] {
  const lanes: FlowLane[] = [];
  for (const media of ["print", "digital"] as PubMedia[]) {
    const outs = conditions.filter((c) => c.direction === "out" && outMediaOf(c) === media);
    const ins = conditions.filter((c) => c.direction === "in" && inMediaOf(c.usageType) === media).map((c) => c.id);
    const eds = editions.filter((e) => e.media === media).map((e) => {
      const linked = e.outConditionId && outs.some((o) => o.id === e.outConditionId) ? e.outConditionId
        : outs.find((o) => o.usageType === "sublicense" && e.publisherPartyId && o.counterpartyId === e.publisherPartyId)?.id ?? null;
      const needs = e.relation === "sublicense" || e.relation === "oem";
      return { edition: e, outId: linked, missingOut: needs && !linked };
    });
    const used = new Set(eds.map((x) => x.outId).filter((x): x is number => x !== null));
    const looseOuts = outs.filter((o) => !used.has(o.id)).map((o) => o.id);
    if (!eds.length && !looseOuts.length && !ins.length) continue;
    lanes.push({ media, editions: eds, looseOuts, ins });
  }
  return lanes;
}
