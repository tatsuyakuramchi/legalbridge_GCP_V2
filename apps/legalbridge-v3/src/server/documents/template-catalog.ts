/**
 * ひな形の一覧（監査・設定 › ひな形）とサンプル PDF。
 *
 * 一覧は DB の document_templates をそのまま並べる（止めたものも出す）。区分と使う場面は
 * このファイルの TEMPLATE_GUIDE が持つ（DB には無い。無いひな形は「その他」）。
 *
 * サンプルは文書のプレビューと同じ組み方（issue-service.preview）で、条件明細・相手先を選ばずに描く。
 * 空いた文字の欄は「〔欄の名前〕」で埋め、全ページに「SAMPLE／見本」を重ねる。プレビューで描けない
 * ひな形（支払報告書のような帳票）は、本文に欄の名前を差すだけの描き方に落とす。何も保存しない。
 */
import type { Queryable } from "../core/db.js";
import type { TemplateVariable } from "./binding.js";
import { renderDocumentHtml } from "./render.js";

export type TemplateGroup = "利用許諾（IN）" | "利用許諾（OUT）" | "海外翻訳出版" | "業務委託" | "支払・報告" | "約款・部品" | "その他";

export const GROUP_ORDER: TemplateGroup[] = ["利用許諾（IN）", "利用許諾（OUT）", "海外翻訳出版", "業務委託", "支払・報告", "約款・部品", "その他"];

export interface TemplateGuide {
  group: TemplateGroup;
  /** 使う場面。 */
  use: string;
  /** 旧方式（新しく作るときは別のひな形を使う）。 */
  legacy?: boolean;
  /** サンプルを出さない（単独では紙にならない部品）。 */
  noSample?: boolean;
}

export const TEMPLATE_GUIDE: Record<string, TemplateGuide> = {
  license_master_v5: { group: "利用許諾（IN）", use: "出版・ボードゲーム共通の基本契約（いまの標準）" },
  individual_license_terms_v5: { group: "利用許諾（IN）", use: "基本契約V5 の下の個別条件（ボードゲーム）" },
  pub_license_terms_v5: { group: "利用許諾（IN）", use: "基本契約V5 の下の個別条件（出版・一覧形式）" },
  pub_license_terms_v5_annex: { group: "利用許諾（IN）", use: "基本契約V5 の下の個別条件（出版・別紙形式。作品が多いとき）" },
  pub_collected_terms_v5: { group: "利用許諾（IN）", use: "画集・アンソロジー（対象著作物明細方式。基本契約V5 の下）" },
  pub_collected_license: { group: "利用許諾（IN）", use: "出版全般（基本契約なしの 1 通。画集・アンソロジーは別紙の対象著作物明細、小説・一般書は別紙なし）" },
  pub_coauthor_license: { group: "利用許諾（IN）", use: "共著の作品（基本契約なしの 1 通。共著者 1 人に 1 通。別紙なし）" },
  secondary_use_terms: { group: "利用許諾（IN）", use: "許諾済みの作品に二次利用を足す" },
  sublicense_notice: { group: "利用許諾（IN）", use: "再許諾・他社販売の通知" },
  sublicense_consent: { group: "利用許諾（IN）", use: "再許諾・他社販売の承諾" },
  license_amendment: { group: "利用許諾（IN）", use: "ライセンス契約の変更合意（期間の延長・更新、条件の変更、再許諾先・販売者の追加を 1 通に）" },
  license_nonrenewal_notice: { group: "利用許諾（IN）", use: "ライセンス契約を期間満了で更新しない通知" },
  license_termination: { group: "利用許諾（IN）", use: "ライセンス契約の合意解除（在庫販売期間・清算）" },
  pub_master_individual: { group: "利用許諾（IN）", use: "出版許諾契約書（個人。基本契約を兼ねる 1 通）", legacy: true },
  pub_master_corporate: { group: "利用許諾（IN）", use: "出版許諾契約書（法人。基本契約を兼ねる 1 通）", legacy: true },
  pub_license_terms_v3: { group: "利用許諾（IN）", use: "旧基本契約の相手先の出版条件書（一覧形式）。OUT の利用許諾条件書にも使う", legacy: true },
  pub_license_terms_v3_annex: { group: "利用許諾（IN）", use: "旧基本契約の相手先の出版条件書（別紙形式）。OUT にも使う", legacy: true },
  pub_license_terms_multi: { group: "利用許諾（IN）", use: "旧基本契約の相手先の出版条件書（作品ごとに番号・A4 横）", legacy: true },
  pub_license_terms: { group: "利用許諾（IN）", use: "旧システム（V2）から移した出版条件書", legacy: true },
  individual_license_terms_v3: { group: "利用許諾（IN）", use: "旧基本契約の相手先の個別条件（ボードゲーム）", legacy: true },
  individual_license_terms_v4: { group: "利用許諾（IN）", use: "旧基本契約の相手先の個別条件（ボードゲーム）", legacy: true },
  individual_license_terms: { group: "利用許諾（IN）", use: "旧システム（V2）から移した個別条件", legacy: true },
  license_master: { group: "利用許諾（OUT）", use: "当社が許諾者になる基本契約" },
  intl_license_master: { group: "海外翻訳出版", use: "海外の出版社への翻訳出版の許諾（ライセンス契約）" },
  intl_license_addendum: { group: "海外翻訳出版", use: "ライセンス契約への作品の追加（覚書）" },
  intl_license_invoice: { group: "海外翻訳出版", use: "前払金・初刷定額の請求" },
  service_master: { group: "業務委託", use: "業務委託の基本契約" },
  purchase_order: { group: "業務委託", use: "発注書（国内。発注台帳から作る）" },
  intl_purchase_order: { group: "業務委託", use: "発注書（海外）" },
  fee_amendment: { group: "業務委託", use: "発注後の報酬額の変更" },
  inspection_certificate: { group: "業務委託", use: "検収書（請負）" },
  intl_inspection_certificate: { group: "業務委託", use: "検収書（海外）" },
  service_completion_notice: { group: "業務委託", use: "役務提供完了通知書（準委任の時間精算）" },
  royalty_statement: { group: "支払・報告", use: "利用許諾料計算書" },
  royalty_statement_pub: { group: "支払・報告", use: "利用許諾料計算書（出版）" },
  payment_report: { group: "支払・報告", use: "支払報告書（支払・お金の画面から作る帳票）" },
  rights_matrix_report: { group: "支払・報告", use: "許諾地域・許諾言語レポート（社内）" },
  terms_spot_2026_r2: { group: "約款・部品", use: "発注書に付ける業務委託約款（単独では作らない）", noSample: true },
  terms_spot_intl_2026: { group: "約款・部品", use: "海外発注書に付ける標準約款（単独では作らない）", noSample: true }
};

export const guideOf = (key: string, category: string | null): TemplateGuide =>
  TEMPLATE_GUIDE[key] ?? (category === "partial"
    ? { group: "約款・部品", use: "他のひな形に差し込む部品", noSample: true }
    : { group: "その他", use: "" });

export interface CatalogEntry {
  templateKey: string;
  label: string;
  category: string | null;
  numberPrefix: string | null;
  active: boolean;
  group: TemplateGroup;
  use: string;
  legacy: boolean;
  sample: boolean;
  versionNo: number | null;
  versionCount: number;
  updatedAt: string | null;
  /** 決定済み（下書き・無効を除く）の文書の数と、最後に決定した日。 */
  issuedCount: number;
  lastIssuedAt: string | null;
}

const CATALOG_SQL = `
  SELECT t.template_key, t.label, t.category, t.number_prefix, t.is_active,
         cv.version_no, cv.created_at AS updated_at,
         (SELECT count(*)::int FROM document_template_versions v WHERE v.template_id = t.id) AS version_count,
         (SELECT count(*)::int FROM documents d JOIN document_template_versions v ON v.id = d.template_version_id
           WHERE v.template_id = t.id AND d.status NOT IN ('draft', 'void')) AS issued_count,
         (SELECT max(d.issued_at) FROM documents d JOIN document_template_versions v ON v.id = d.template_version_id
           WHERE v.template_id = t.id AND d.status NOT IN ('draft', 'void')) AS last_issued_at
    FROM document_templates t
    LEFT JOIN document_template_versions cv ON cv.id = t.current_version_id`;

const iso = (v: unknown): string | null => (v == null ? null : v instanceof Date ? v.toISOString() : String(v));

export function toCatalogEntry(row: Record<string, any>): CatalogEntry {
  const key = String(row.template_key);
  const category = row.category == null ? null : String(row.category);
  const guide = guideOf(key, category);
  return {
    templateKey: key, label: String(row.label), category, numberPrefix: row.number_prefix ?? null,
    active: row.is_active !== false, group: guide.group, use: guide.use, legacy: Boolean(guide.legacy),
    sample: !guide.noSample && row.is_active !== false && row.version_no != null,
    versionNo: row.version_no == null ? null : Number(row.version_no), versionCount: Number(row.version_count ?? 0),
    updatedAt: iso(row.updated_at), issuedCount: Number(row.issued_count ?? 0), lastIssuedAt: iso(row.last_issued_at)
  };
}

/** 区分の順 → 有効を先 → 旧方式を後 → 名前。 */
export function sortCatalog(entries: CatalogEntry[]): CatalogEntry[] {
  return [...entries].sort((a, b) =>
    GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group)
    || Number(b.active) - Number(a.active)
    || Number(a.legacy) - Number(b.legacy)
    || a.label.localeCompare(b.label, "ja"));
}

export async function listTemplateCatalog(db: Queryable): Promise<CatalogEntry[]> {
  const rows = (await db.query(CATALOG_SQL)).rows as Array<Record<string, any>>;
  return sortCatalog(rows.map(toCatalogEntry));
}

// ------------------------------------------------------------------ サンプル

/** サンプルで「〔欄の名前〕」を入れる欄の型（日付・数値・真偽・選択・表は既定のまま）。 */
const TEXT_TYPES = new Set(["text", "textarea", "string", "contact", "email", "tel", ""]);

export const placeholder = (label: string): string => `〔${label}〕`;

/** プレビューの欄のうち、空いた文字の欄を「〔欄の名前〕」で埋める手入力。 */
export function sampleInputs(fields: Array<{ name: string; label?: string | null; type?: string | null; value?: unknown }>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fields) {
    const empty = f.value == null || (typeof f.value === "string" && f.value.trim() === "");
    if (!empty || !TEXT_TYPES.has(String(f.type ?? ""))) continue;
    out[f.name] = placeholder(String(f.label || f.name));
  }
  return out;
}

/** 欄の名前を差すだけの値（プレビューで描けないひな形）。 */
export function placeholderValues(variables: TemplateVariable[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const v of variables) {
    if (v.type === "array") { out[v.name] = []; continue; }
    if (v.type === "boolean") { out[v.name] = Boolean(v.default); continue; }
    out[v.name] = v.default != null && String(v.default) !== "" ? v.default : placeholder(v.label ?? v.name);
  }
  return out;
}

const MARK_CSS = `<style data-lb-sample>
.lb-sample-mark { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center;
  pointer-events: none; z-index: 9999; }
.lb-sample-mark span { transform: rotate(-30deg); font: 700 64pt/1 sans-serif; color: rgba(200, 30, 30, 0.13);
  letter-spacing: 0.1em; white-space: nowrap; }
</style>`;
const MARK_HTML = `<div class="lb-sample-mark" aria-hidden="true"><span>SAMPLE ／ 見本</span></div>`;

/** 全ページに「SAMPLE／見本」を重ねる（印刷では position: fixed が各ページに出る）。 */
export function withSampleMark(html: string): string {
  let out = /<\/head>/i.test(html) ? html.replace(/<\/head>/i, `${MARK_CSS}</head>`) : `${MARK_CSS}${html}`;
  out = /<body[^>]*>/i.test(out) ? out.replace(/<body[^>]*>/i, (m) => `${m}${MARK_HTML}`) : `${out}${MARK_HTML}`;
  return out;
}

export interface SampleDeps {
  /** 文書のプレビュー（issue-service.preview）。 */
  preview: (input: { templateKey: string; conditionIds: number[]; manualInputs: Record<string, unknown> })
    => Promise<{ html: string; binding: { fields: Array<{ name: string; label?: string | null; type?: string | null; value?: unknown }> } }>;
  /** ひな形の現行版（本文と欄）。 */
  source: (templateKey: string) => Promise<{ label: string; htmlSource: string; variables: TemplateVariable[] }>;
  partials: () => Promise<Record<string, string>>;
}

/**
 * サンプルの HTML。1 回目のプレビューで欄を引き、空いた文字の欄を埋めて 2 回目を描く。
 * プレビューが通らないひな形は、本文に欄の名前を差して描く。
 */
export async function sampleHtml(deps: SampleDeps, templateKey: string): Promise<{ html: string; label: string; mode: "preview" | "placeholder" }> {
  const src = await deps.source(templateKey);
  try {
    const first = await deps.preview({ templateKey, conditionIds: [], manualInputs: {} });
    const second = await deps.preview({ templateKey, conditionIds: [], manualInputs: sampleInputs(first.binding.fields) });
    return { html: withSampleMark(second.html), label: src.label, mode: "preview" };
  } catch {
    const html = renderDocumentHtml(src.htmlSource, placeholderValues(src.variables), await deps.partials());
    return { html: withSampleMark(html), label: src.label, mode: "placeholder" };
  }
}
