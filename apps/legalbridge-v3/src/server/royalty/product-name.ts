/**
 * 計算書の「製品名」と件名の「原作名」。
 *
 * 計算書は原作（イン条件の作品）ごとに出す。件名は原作名で、明細の行は
 * 利用形態で製品名の出し方が変わる：
 *
 *   自社製造・自社販売 … 当社の作品名（原作から作った製品）
 *   再許諾            … アウト条件の条件名（製品名・サブライセンサー名などを
 *                       条件名に書く運用）
 *   自社製造・他社販売 … アウト条件の条件名（製品名・ディストリビューター名など）
 *
 * ここが SQL の COALESCE（アウト条件の作品名、無ければイン条件の作品名）だけ
 * だったので、再許諾の行に作品名が出て条件名が出ず、自社販売の行にはイン条件が
 * ぶら下がる原作名が出ていた。決め方を1か所に置き、計算書の試算と文書の
 * 行見出しの両方がこれを使う。
 */

export interface ProductNameSource {
  usageType: string | null | undefined;
  outConditionName?: string | null;
  outWorkTitle?: string | null;
  /** イン条件がぶら下がる作品（ふつう原作）。 */
  inWorkTitle?: string | null;
  inWorkKind?: string | null;
  /** その原作から作った当社の作品（系譜の子）。 */
  childTitles?: Array<string | null> | null;
  /** 実績が指している当社作品（A-027）。あればこれが最優先。 */
  eventWorkTitle?: string | null;
  /** 実績の言語・地域（A-061）。報告が言語ごとに来るとき、製品名の後ろに添える。 */
  eventScope?: string | null;
  /**
   * 出版（紙・電子）の報告は月ごとに来るので、製品名の頭に報告月を付ける
   * （事業部の Excel のシート名「2026年3月」＋作品名）。イン条件の利用形態と実績の期間。
   */
  inUsageType?: string | null;
  period?: string | null;
  /** 実績の言語・地域・版名（実績マップ）。再許諾・他社販売の製品名を「作品名 英語版（北米）」「作品名 FF版」で組む。 */
  eventLanguages?: unknown;
  eventRegions?: unknown;
  eventEdition?: string | null;
}

/** 実績の言語・地域を1つの表記に（英語・北米）。空なら null。 */
export function eventScopeLabel(languages: unknown, regions: unknown): string | null {
  const list = (v: unknown) => (Array.isArray(v) ? v : []).map((x) => String(x ?? "").trim()).filter(Boolean);
  const all = [...list(languages), ...list(regions)];
  return all.length ? all.join("・") : null;
}

const text = (v: unknown) => String(v ?? "").trim();
const titles = (v: Array<string | null> | null | undefined) =>
  [...new Set((v ?? []).map(text).filter(Boolean))];

/**
 * 明細の行の製品名。実績に言語・地域があれば後ろに添える（英語版とフランス語版を分ける）。
 * 出版（pub_print・pub_digital）の条件で期間（「2026年3月分」）があれば、頭に
 * 「2026年3月 」を付ける（事業部の売上報告のシート名＋作品名）。
 */
export function statementProductName(s: ProductNameSource): string {
  const versioned = versionedProductName(s);
  if (versioned) return versioned;
  const base = baseProductName(s);
  const scope = text(s.eventScope);
  const named = base && scope ? `${base}（${scope}）` : base;
  const usage = text(s.inUsageType);
  const period = text(s.period).replace(/分$/, "");
  if (named && period && (usage === "pub_print" || usage === "pub_digital")) return `${period} ${named}`;
  return named;
}

const list = (v: unknown) => (Array.isArray(v) ? v : []).map((x) => String(x ?? "").trim()).filter(Boolean);

/**
 * 再許諾・自社製造・他社販売で、実績が版（言語・版名）を持つときの製品名（純粋関数）。
 *   作品名 ＋ 版名（FF版）＋ 言語版（英語版・フランス語版）＋（許諾地域）
 *   例：「のびのびTRPG ソード 英語版（北米・欧州）」「のびのびTRPG ソード FF版」
 * 英語版はいろいろな国で売るので、言語版と許諾地域を組みで出す。作品名は実績の作品 → 許諾先の条件の作品 → 作者の条件の作品。
 * 版の無い実績は、これまでどおり（条件名（言語・地域））。
 */
export function versionedProductName(s: ProductNameSource): string {
  const usage = text(s.usageType) || text(s.inUsageType);
  if (usage !== "sublicense" && usage !== "oem") return "";
  const languages = list(s.eventLanguages);
  const edition = text(s.eventEdition);
  if (!languages.length && !edition) return "";
  const title = text(s.eventWorkTitle) || text(s.outWorkTitle) || text(s.inWorkTitle) || text(s.outConditionName);
  const versions = [edition, languages.map((l) => (/版$/.test(l) ? l : `${l}版`)).join("・")].filter(Boolean).join(" ");
  const regions = list(s.eventRegions);
  return [title, versions].filter(Boolean).join(" ") + (regions.length ? `（${regions.join("・")}）` : "");
}

function baseProductName(s: ProductNameSource): string {
  const usage = text(s.usageType);
  if (usage === "sublicense" || usage === "oem") {
    return text(s.outConditionName) || text(s.outWorkTitle) || text(s.inWorkTitle);
  }
  // 自社製造・自社販売（利用形態なしの旧データも同じ扱い）。実績が作品を
  // 指していればそれ。推測より先。
  if (text(s.eventWorkTitle)) return text(s.eventWorkTitle);
  if (text(s.outWorkTitle) || text(s.outConditionName)) {
    return text(s.outWorkTitle) || text(s.outConditionName);
  }
  // イン条件が原作にぶら下がっているなら、製品はその原作から作った当社作品。
  // 1つに決まるときだけ使う。複数あれば原作名のまま出し、行の見出しで人が選ぶ
  // （当てずっぽうで片方の作品名を紙に出さない）。
  const children = titles(s.childTitles);
  if (text(s.inWorkKind) === "source_ip" && children.length === 1) return children[0];
  return text(s.inWorkTitle);
}

/**
 * 件名の原作名（原著作物名）。
 *   1. 作品に原作名（works.source_title。196）があればそれ。原作と作品は表裏一体で名前だけ違うことがある
 *   2. イン条件の作品が原作ならその名前
 *   3. 作品（当社製品）が系譜で原作にぶら下がっているなら、その原作名
 *   4. どれも無ければ作品名のまま（原作を兼ねる）
 * 明細の製品名は作品名のまま（statementProductName）。
 */
export function originalWorkTitle(s: {
  inWorkTitle?: string | null; inWorkKind?: string | null;
  sourceTitles?: Array<string | null> | null;
  /** 作品の原作名（works.source_title）。 */
  ownSourceTitle?: string | null;
}): string {
  if (text(s.ownSourceTitle)) return text(s.ownSourceTitle);
  if (text(s.inWorkKind) === "source_ip") return text(s.inWorkTitle);
  const sources = titles(s.sourceTitles);
  return sources.length ? sources.join("・") : text(s.inWorkTitle);
}

/**
 * 原作の子作品の題名を引く SQL 片。`work` は原作側の作品の別名（c.work_id）。
 * 終了した作品は数えない（統合済み・終了済みが「2つある」に化けない）。
 */
export const CHILD_TITLES_SQL = (workIdExpr: string) =>
  `(SELECT array_agg(DISTINCT cw.title)
      FROM work_lineage l JOIN works cw ON cw.id = l.child_work_id
     WHERE l.parent_work_id = ${workIdExpr} AND cw.status <> 'archived')`;

/** 作品の親の原作の題名を引く SQL 片。 */
export const SOURCE_TITLES_SQL = (workIdExpr: string) =>
  `(SELECT array_agg(DISTINCT pw.title)
      FROM work_lineage l JOIN works pw ON pw.id = l.parent_work_id
     WHERE l.child_work_id = ${workIdExpr} AND pw.kind = 'source_ip' AND pw.status <> 'archived')`;
