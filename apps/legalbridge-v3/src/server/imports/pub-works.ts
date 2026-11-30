import type { Queryable, Transactable } from "../core/db.js";
import { DomainError } from "../core/errors.js";
import { recordAudit } from "../core/audit.js";
import { parseLanguages, parseRegions } from "../core/rights-scope.js";
import type { ConditionScope } from "../core/model.js";
import { SHARE_TOTAL_PPM, loadShares, validateShareInput } from "../royalty/shares.js";
import { toCsv } from "../exports/csv.js";
import type { ImportReport, RowOutcome } from "./service.js";
import type { EditionInput } from "../works/editions.js";
import { renewalLabel } from "../conditions/renewal.js";
import { refuseSimilarWork } from "./similar-work.js";
import { AUTO_RENEW, parseRenewMonths } from "./renew-columns.js";
import { CYCLE_CSV, readDigitalCycle } from "../conditions/pub-digital-cycle.js";
import { PUB_EDITION_NAMES, editionColumns, editionRowLabel, parseCidList, readEditionColumns, writeEditionRow, type EditionRow } from "./edition-columns.js";
import { hasEditionMediaColumns } from "../works/editions.js";

/**
 * 出版作品の一括登録（作品＋紙・電子の条件＋共著の取り分＋CID）。
 *
 * 新しい作品を 1 行で入れる。作品が無ければ作り（作品コードか作品名で当たれば既存を使う）、
 * 相手先（代表＝契約の当事者）との紙・電子の料率条件を出版セットで作り、取り分と
 * 分配のスイッチ（当社が分配／代表が分配）を両方の条件に入れ、電子書籍の CID を覚える。
 *
 * 必ず試算（dry-run）を通す。試算は書かずに同じ検証を通し、「作品は新規か既存か、
 * 条件は何本、取り分は誰に何 %」を返す。登録は通常の登録サービスを呼ぶ
 * （取込だけ別の規則で入ると、画面から入れた行と品質が変わる）。
 *
 * 既存の作品の一括修正（mode = update）も同じ列で受ける。作品コード（無ければ作品名）で
 * 作品に当て、書いてある列だけを直す：料率・独占・期間・支払条件・備考は紙・電子の
 * 条件に、取り分・分配は電子（無ければ紙）の条件から作品全体に、CID は作品に、
 * カナ・著作権表示・第三者権利・作品備考・事業区分は作品に。空欄の列は触らない。
 * 料率が書いてあって条件が無い媒体は、その媒体の条件を新しく作る。
 * 取り分は「紙取り分」「電子取り分」の 2 列（比率。合計 100）。紙と電子で同じ契約でも両方に書く。
 * 旧形式の「取り分」1 列も読める（両方に同じ比率）。実値（11.25／3.75）で書いても、その媒体の料率で
 * 比率に直して保存するので、全体率を改訂しても按分は崩れない。
 * 取り分を消すときは「なし」。書き出し（exportCsv）は同じ列で出すので、
 * 書き出して直してそのまま取り込める。
 */

export interface PubWorkPatch {
  titleKana?: string | null; businessLine?: string | null; remarks?: string | null;
  copyrightNotice?: string | null; thirdPartyRights?: string | null;
  /** 原作名（196）。 */
  sourceTitle?: string | null;
}
export interface PubConditionPatch {
  ratePpm?: number; exclusivity?: "exclusive" | "non_exclusive";
  /** 利用許諾料の価格の基準（A-091）。電子は「入金額」（乙が配信事業者から受領する金額 × 料率）を取れる。 */
  priceBasis?: "list" | "receipts" | null;
  /** 決済の型（電子の集計のしかた。支払条件の文から読む）。 */
  settlementMode?: "term_bound" | null;
  settlementCycle?: "year" | "half_year" | "quarter" | null;
  termStart?: string | null; termEnd?: string | null; paymentTerms?: string | null; notes?: string | null;
  /** 2 版目以降の非加算（発行部数の %）。紙の条件だけ。 */
  royaltyExemptLaterPct?: number | null;
  /** 自動更新（A-039）と更新の単位（月）。 */
  autoRenew?: boolean | null;
  renewMonths?: number | null;
}

export interface PubWorksDeps {
  works: {
    create(input: { title: string; titleKana?: string | null; kind?: "own"; status?: "released";
                    businessLine?: string | null; remarks?: string | null; workCode?: string | null;
                    copyrightNotice?: string | null; thirdPartyRights?: string | null }, actor: string):
      Promise<{ id: number; workCode: string | null }>;
    update(id: number, patch: PubWorkPatch, actor: string): Promise<unknown>;
  };
  conditions: {
    updateEconomics(id: number, patch: PubConditionPatch, actor: string, effectiveFrom: string | null): Promise<unknown>;
    createPublishingSet(input: {
      counterpartyId: number; workId: number; agreementId?: number | null;
      termStart?: string | null; termEnd?: string | null; paymentTerms?: string | null; notes?: string | null;
      autoRenew?: boolean | null; renewMonths?: number | null;
      scopes?: ConditionScope[];
      print?: { ratePct: number; exclusivity: "exclusive" | "non_exclusive" | null; paymentTerms?: string | null } | null;
      digital?: { ratePct: number; exclusivity: "exclusive" | "non_exclusive" | null; paymentTerms?: string | null } | null;
    }, actor: string): Promise<{ print: { id: number; conditionNo: string | null } | null;
                                 digital: { id: number; conditionNo: string | null } | null }>;
    replaceShares(id: number, shares: Array<{ partyId: number; sharePpm: number; note?: string | null }>, actor: string,
                  distribution: "direct" | "representative" | null, options: { applyToWork?: boolean }): Promise<unknown>;
    replaceScopes(id: number, scopes: ConditionScope[], actor: string): Promise<unknown>;
    /** 版元との再許諾（OUT）の条件を作る（版元料率の列）。 */
    create?(input: {
      name: string; direction: "out"; kind: "license"; usageType: "sublicense"; counterpartyId: number; workId: number;
      pricingModel: "revenue_rate"; ratePpm: number; priceBasis: "list" | "receipts" | null; statementTiming: "event" | "periodic"; currency: string;
      notes?: string | null;
    }, actor: string): Promise<{ id: number; conditionNo: string | null }>;
  };
  /** 刊行物（版元・ISBN）。193 の前は無くてよい（列が書いてあれば止める）。 */
  editions?: {
    create(workId: number, input: EditionInput, actor: string): Promise<{ id: number }>;
    update?(id: number, patch: EditionInput, actor: string): Promise<{ id: number }>;
  };
}

/** 刊行物の列（版元・ISBN・刊行日・本体価格・版元料率）を読んだもの。 */
export type PubEditionRow = EditionRow & { reuse?: boolean };

/** 刊行物の列の名前。どれか 1 つでも書いてあれば刊行物を作る。 */
export const PUB_EDITION_COLUMNS = editionColumns(PUB_EDITION_NAMES);

const EXCLUSIVITY: Record<string, "exclusive" | "non_exclusive"> = {
  独占: "exclusive", exclusive: "exclusive", 非独占: "non_exclusive", non_exclusive: "non_exclusive"
};
const DISTRIBUTION: Record<string, "direct" | "representative"> = {
  当社: "direct", 当社が分配: "direct", 直接: "direct", direct: "direct",
  代表: "representative", 代表が分配: "representative", 代表者: "representative", representative: "representative"
};

export interface PubWorkRow {
  line: number;
  label: string;
  title: string;
  work: { id: number; code: string | null; title: string } | null;   // 既存。null なら作る
  newWork: { title: string; titleKana: string | null; workCode: string | null; remarks: string | null;
             copyrightNotice: string | null; thirdPartyRights: string | null; businessLine: string | null } | null;
  party: { id: number; name: string };
  agreementId: number | null;
  /** paymentTerms は「紙支払条件」「電子支払条件」（その媒体だけ。共通の「支払条件」より優先）。 */
  print: { ratePct: number; exclusivity: "exclusive" | "non_exclusive" | null; paymentTerms?: string | null } | null;
  digital: { ratePct: number; exclusivity: "exclusive" | "non_exclusive" | null; paymentTerms?: string | null } | null;
  termStart: string | null; termEnd: string | null;
  /** 自動更新（A-039）。「自動更新」「更新の単位」の列。 */
  autoRenew: boolean | null; renewMonths: number | null;
  paymentTerms: string | null; notes: string | null;
  scopes: ConditionScope[];
  /** 紙・電子に同じ按分（「取り分」）。媒体で違えば printShares / digitalShares。 */
  shares: Share[];
  printShares: Share[] | null;
  digitalShares: Share[] | null;
  distribution: "direct" | "representative" | null;
  cids: string[];
  /** CID 列そのまま（「書店：CID」の書店を覚えるため）。 */
  cidRaw?: string;
  /** 刊行物（版元・ISBN）。列が空なら null。 */
  edition: PubEditionRow | null;
  /** 電子の価格の基準（「電子価格基準」の列。入金額なら乙の受領額 × 料率）。 */
  priceBasis: "list" | "receipts" | null;
  /** 2 版目以降の非加算（%）。「増刷時非加算」の列。 */
  exemptLaterPct: number | null;
  /** 原作名（196）。新しく作る作品にだけ入れる。 */
  sourceTitle?: string | null;
}

export interface Share { partyId: number; name: string; sharePpm: number }

/** 同じ按分か（同じ権利者に同じ比率）。 */
export function sameShares(a: Share[] | null | undefined, b: Share[] | null | undefined): boolean {
  const x = [...(a ?? [])].sort((p, q) => p.partyId - q.partyId);
  const y = [...(b ?? [])].sort((p, q) => p.partyId - q.partyId);
  return x.length === y.length && x.every((s, i) => s.partyId === y[i].partyId && s.sharePpm === y[i].sharePpm);
}

/** 取り分の文（「作家B 66.67%／作家C 33.33%」）。 */
const sharesLabel = (shares: Share[]) => shares.map((s) => `${s.name} ${Math.round(s.sharePpm / 100) / 100}%`).join("／");

interface PubCondition {
  id: number; conditionNo: string | null; usageType: string; ratePpm: number | null;
  exclusivity: string | null; counterpartyId: number; partyName: string;
  priceBasis: string | null;
}

/** 「電子価格基準」の列。定価（配信価格 × ダウンロード数 × 料率）か 入金額（乙の受領額 × 料率）。 */
const PRICE_BASIS: Record<string, "list" | "receipts"> = { "定価": "list", "配信価格": "list", "入金額": "receipts", "受領額": "receipts" };
function priceBasisColumn(row: Record<string, string>): "list" | "receipts" | null {
  const v = text(row, "電子価格基準");
  if (!v) return null;
  if (!PRICE_BASIS[v]) throw new DomainError("VALIDATION", `電子価格基準は「配信価格」（定価）か「受領額」（入金額）です（"${v}"）`);
  return PRICE_BASIS[v];
}
/** 作品の文字の列。「なし」と書けば空にする（空欄は触らない）。 */
const CLEAR_WORDS = new Set(["なし", "無し", "-", "—", "ー"]);

const text = (row: Record<string, string>, header: string) => String(row[header] ?? "").trim();
/** 小数 4 桁までで、末尾の 0 を落とす（15 → "15"、11.25 → "11.25"）。 */
const trimNumber = (n: number) => String(Number(n.toFixed(4)));

function csvDate(value: string): string | null {
  const s = value.trim();
  if (!s) return null;
  const m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (!m) throw new DomainError("VALIDATION", `日付は 2026-10-01 か 2026/10/01 の形で入れてください（"${s}"）`);
  return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
}

function ratePct(value: string, header: string): number | null {
  const s = value.trim().replace(/[%％]/g, "");
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0 || n > 100) {
    throw new DomainError("VALIDATION", `${header}は 0〜100（%）で入れてください（"${value.trim()}"）`);
  }
  return n;
}

/**
 * 取り分の列。「作家B（V-0102） 10／作家C（V-0103） 5」のように 名前（取引先コード） と 数 の組を
 * ／ ; | で区切る。権利者は取引先コードで当て、名前は登録の名前と照らす（同姓同名や表記違いを
 * 間違って払わないため）。コードが無ければ止める。
 * 数は電子（無ければ紙）の料率を分けた率で、合計がその料率と同じなら比に直す。
 * 合計が 100 なら比率（%）として読む。どちらでもなければ止める。
 */
export function parseShareText(
  value: string, wholeRatePct: number | null
): Array<{ name: string; code: string; ppm: number }> {
  const s = value.trim();
  if (!s) return [];
  const parts = s.split(/[／/;|｜]/).map((p) => p.trim()).filter(Boolean);
  const pairs = parts.map((p) => {
    const m = p.match(/^(.+?)[\s　:：]+([0-9]+(?:\.[0-9]+)?)\s*[%％]?$/);
    if (!m) {
      throw new DomainError("VALIDATION", `取り分は「名前（取引先コード） 10／名前（取引先コード） 5」のように入れてください（"${p}"）`);
    }
    const who = m[1].trim();
    const coded = who.match(/^(.*?)\s*[（(]\s*([^（）()]+?)\s*[）)]$/);
    if (!coded || !coded[2].trim()) {
      throw new DomainError("VALIDATION",
        `取り分の権利者「${who}」に取引先コードがありません。「名前（取引先コード） 率」の形で入れてください`);
    }
    return { name: coded[1].trim(), code: coded[2].trim(), value: Number(m[2]) };
  });
  const sum = pairs.reduce((a, p) => a + p.value, 0);
  // 書き出した率は小数 4 桁に丸めてあるので、その分の誤差は同じとみなす。
  const close = (a: number, b: number) => Math.abs(a - b) < 0.005;
  let ppm: number[];
  if (wholeRatePct !== null && close(sum, wholeRatePct)) {
    ppm = pairs.map((p) => Math.round((p.value / wholeRatePct) * SHARE_TOTAL_PPM));
  } else if (close(sum, 100)) {
    ppm = pairs.map((p) => Math.round(p.value * 10000));
  } else {
    throw new DomainError("VALIDATION",
      `取り分の合計が合いません（${sum}）。電子（無ければ紙）の料率${wholeRatePct === null ? "" : ` ${wholeRatePct}%`} と同じか、比率なら 100 にしてください`);
  }
  const total = ppm.reduce((a, b) => a + b, 0);
  if (ppm.length && Math.abs(total - SHARE_TOTAL_PPM) <= ppm.length * 10) ppm[ppm.length - 1] += SHARE_TOTAL_PPM - total;
  return pairs.map((p, i) => ({ name: p.name, code: p.code, ppm: ppm[i] }));
}

export class PubWorksImportService {
  constructor(private readonly database: Transactable, private readonly deps: PubWorksDeps) {}

  async run(raw: Array<Record<string, string>>, dryRun: boolean, actor: string,
            mode: "create" | "update" = "create"): Promise<ImportReport> {
    if (mode === "update") return this.runUpdate(raw, dryRun, actor);
    const outcomes: RowOutcome[] = [];
    // 同じ CSV の前の行で作る作品名（試算では「新規」として扱う）。
    const madeTitles = new Set<string>();
    for (const [index, row] of raw.entries()) {
      const line = index + 2;
      const label = text(row, "作品名") || `${line} 行目`;
      try {
        const parsed = await this.parseRow(line, row);
        const summary = this.describe(parsed);
        // 同じ作品の 2 冊目の刊行物（版元違い・新装版）は、作者の条件は前の行のものを使い、刊行物だけ足す。
        const earlier = !parsed.work && madeTitles.has(parsed.title.toLowerCase());
        const noRates = !parsed.print && !parsed.digital;
        if (noRates && !parsed.work && !earlier) {
          throw new DomainError("VALIDATION", "新しい作品には紙料率か電子料率を入れてください（料率の無い行は、既存の作品か前の行の作品に刊行物を足すときだけ）");
        }
        if (dryRun) {
          const dup = earlier ? "前の行の作品" : noRates ? "刊行物だけ" : await this.duplicateOf(parsed);
          if (dup && parsed.edition) {
            outcomes.push({ line, status: "ok", label, message: `${earlier ? "前の行で作る作品" : "既存の作品"}に刊行物を足す（作者の条件は既にあるので作らない）・${this.editionLabel(parsed.edition)}` });
          } else {
            outcomes.push(dup
              ? { line, status: "duplicate", label, message: dup }
              : { line, status: "ok", label, message: summary });
          }
          madeTitles.add(parsed.title.toLowerCase());
          continue;
        }
        const dup = noRates ? "刊行物だけ" : await this.duplicateOf(parsed);
        if (dup && parsed.edition && parsed.work) {
          const added = await this.writeEdition(parsed.work.id, parsed, actor);
          outcomes.push({ line, status: "ok", label, id: parsed.work.id, code: parsed.work.code,
                          message: `既存の作品に刊行物を足しました（作者の条件は既にあるので作らない）・${[this.editionLabel(parsed.edition), added].filter(Boolean).join("／")}` });
          continue;
        }
        if (dup) { outcomes.push({ line, status: "duplicate", label, message: dup }); continue; }
        const made = await this.write(parsed, actor);
        madeTitles.add(parsed.title.toLowerCase());
        outcomes.push({ line, status: "ok", label, id: made.workId, code: made.workCode,
                        message: `${summary}／条件 ${made.conditionNos.join("・")}${made.edition ? `／${made.edition}` : ""}` });
      } catch (error) {
        const e = error as DomainError;
        outcomes.push({ line, status: e?.code === "CONFLICT" ? "duplicate" : "error", label,
                        message: e?.message ?? "登録に失敗しました" });
      }
    }
    return {
      kind: "pub_works", mode: "create", dryRun, total: outcomes.length,
      ok: outcomes.filter((r) => r.status === "ok").length,
      duplicate: outcomes.filter((r) => r.status === "duplicate").length,
      skipped: 0,
      error: outcomes.filter((r) => r.status === "error").length,
      rows: outcomes
    };
  }

  private describe(p: PubWorkRow): string {
    const parts = [
      p.work ? `既存の作品 ${p.work.code ?? ""}`.trim() : "作品を新しく作る",
      [p.print ? `紙 ${p.print.ratePct}%` : null, p.digital ? `電子 ${p.digital.ratePct}%` : null].filter(Boolean).join("・"),
      `相手先 ${p.party.name}`
    ];
    const dist = `（${p.distribution === "representative" ? "代表が分配" : "当社が分配"}）`;
    if (p.printShares || p.digitalShares) {
      // 片方の媒体だけ取り分があるときは、無いほうも読み上げる（書き忘れに気づけるように）。
      const media = [
        p.print ? `紙：${p.printShares?.length ? sharesLabel(p.printShares) : "取り分なし"}` : "",
        p.digital ? `電子：${p.digitalShares?.length ? sharesLabel(p.digitalShares) : "取り分なし"}` : ""
      ].filter(Boolean).join("　");
      parts.push(`取り分 ${media}${dist}`);
    } else if (p.shares.length) {
      parts.push(`取り分 ${sharesLabel(p.shares)}${dist}`);
    }
    if (p.cids.length) parts.push(`CID ${p.cids.length} 件`);
    if (p.exemptLaterPct !== null) parts.push(`増刷時の非加算 ${p.exemptLaterPct}%`);
    if (p.priceBasis === "receipts") parts.push("電子の価格の基準は入金額");
    if (p.termStart || p.termEnd) {
      parts.push(`許諾期間 ${renewalLabel({ termStart: p.termStart, termEnd: p.termEnd, autoRenew: p.autoRenew,
                                            renewMonths: p.renewMonths, renewStoppedOn: null })}`);
    }
    if (p.edition) parts.push(this.editionLabel(p.edition));
    return parts.join("・");
  }

  /** 刊行物の読み上げ（「刊行物 KADOKAWA（再許諾 12%）ISBN 978…」）。 */
  private editionLabel(e: PubEditionRow): string { return editionRowLabel(e, PUB_EDITION_NAMES); }

  /**
   * CID → 作品を覚える（電子書籍売上の取込で当てる）。CID 列の「書店：CID」は、書店も持つ（222 の後）。
   * どの刊行物（版元）の分かは、刊行物の列（電子・紙・電子）で結ぶ（edition-columns.ts writeDigitalEdition）。
   */
  private async writeCids(workId: number, title: string, cids: string[], actor: string, raw?: string): Promise<void> {
    if (!cids.length) return;
    const stores = new Map(parseCidList(raw ?? "").map((c) => [c.cid, c.store]));
    const withStore = stores.size > 0 && await hasEditionMediaColumns(this.database);
    for (const cid of cids) {
      await this.database.query(withStore
        ? `INSERT INTO ebook_work_codes (cid, work_id, title, created_by, store) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (cid) DO UPDATE SET work_id = EXCLUDED.work_id, title = EXCLUDED.title, created_by = EXCLUDED.created_by,
                                          store = COALESCE(EXCLUDED.store, ebook_work_codes.store)`
        : `INSERT INTO ebook_work_codes (cid, work_id, title, created_by) VALUES ($1, $2, $3, $4)
           ON CONFLICT (cid) DO UPDATE SET work_id = EXCLUDED.work_id, title = EXCLUDED.title, created_by = EXCLUDED.created_by`,
        withStore ? [cid, workId, title, actor, stores.get(cid) ?? null] : [cid, workId, title, actor]);
    }
  }

  /** 刊行物を作る（imports/edition-columns.ts）。返すのは版元との条件の番号の文。 */
  private writeEdition(workId: number, p: PubWorkRow, actor: string): Promise<string> {
    return writeEditionRow(this.database, { createOut: this.deps.conditions.create ? (i, by) => this.deps.conditions.create!(i, by) : undefined,
                                             editions: this.deps.editions },
                           workId, p.title, p.edition!, PUB_EDITION_NAMES, actor);
  }

  /**
   * 取り分を条件に入れる。紙と電子で同じ按分なら電子（無ければ紙）から作品全体に、
   * 媒体で違えばそれぞれの条件に（作品全体には広げない）。
   */
  private async writeShares(
    conds: { print: { id: number } | null; digital: { id: number } | null },
    p: { shares: Share[]; printShares: Share[] | null; digitalShares: Share[] | null; distribution: "direct" | "representative" | null },
    actor: string
  ): Promise<void> {
    const rows = (s: Share[]) => s.map((x) => ({ partyId: x.partyId, sharePpm: x.sharePpm }));
    if (p.printShares || p.digitalShares) {
      if (p.printShares && conds.print) {
        await this.deps.conditions.replaceShares(conds.print.id, rows(p.printShares), actor, p.distribution, { applyToWork: false });
      }
      if (p.digitalShares && conds.digital) {
        await this.deps.conditions.replaceShares(conds.digital.id, rows(p.digitalShares), actor, p.distribution, { applyToWork: false });
      }
      return;
    }
    if (!p.shares.length) return;
    const target = conds.digital ?? conds.print;
    if (target) await this.deps.conditions.replaceShares(target.id, rows(p.shares), actor, p.distribution, { applyToWork: true });
  }

  /**
   * 取り分の列を読む。「取り分」は紙・電子に同じ比率、「紙取り分」「電子取り分」は媒体ごと。
   * 実値（その媒体の料率を分けた率）でも比率（合計 100）でも読み、比率で持つ。
   */
  private async readShareColumns(
    row: Record<string, string>, printRate: number | null, digitalRate: number | null
  ): Promise<{ shares: Share[]; printShares: Share[] | null; digitalShares: Share[] | null; clear: boolean; given: boolean }> {
    const both = text(row, "取り分");
    const printText = text(row, "紙取り分");
    const digitalText = text(row, "電子取り分");
    const isClear = (v: string) => /^(なし|無し|none|clear)$/i.test(v);
    if (both && (printText || digitalText)) {
      throw new DomainError("VALIDATION", "「取り分」（旧形式）と「紙取り分／電子取り分」は同時に入れられません。紙取り分・電子取り分の 2 列に入れてください");
    }
    const resolve = async (value: string, rate: number | null): Promise<Share[]> => {
      const out: Share[] = [];
      for (const s of parseShareText(value, rate)) {
        const p = await this.findShareParty(s.code, s.name);
        out.push({ partyId: p.id, name: p.name, sharePpm: s.ppm });
      }
      validateShareInput(out);
      return out;
    };
    if (isClear(both)) return { shares: [], printShares: null, digitalShares: null, clear: true, given: true };
    if (both) return { shares: await resolve(both, digitalRate ?? printRate), printShares: null, digitalShares: null, clear: false, given: true };
    if (printText || digitalText) {
      return {
        shares: [],
        printShares: printText ? (isClear(printText) ? [] : await resolve(printText, printRate)) : null,
        digitalShares: digitalText ? (isClear(digitalText) ? [] : await resolve(digitalText, digitalRate)) : null,
        clear: false, given: true
      };
    }
    return { shares: [], printShares: null, digitalShares: null, clear: false, given: false };
  }

  /** 既存の作品に、同じ相手先の紙・電子の条件がもうあれば重複。 */
  private async duplicateOf(p: PubWorkRow): Promise<string | null> {
    if (!p.work) return null;
    const usages = [p.print ? "pub_print" : null, p.digital ? "pub_digital" : null].filter(Boolean) as string[];
    const r = await this.database.query(
      `SELECT condition_no, usage_type FROM conditions
        WHERE work_id = $1 AND counterparty_id = $2 AND direction = 'in' AND kind = 'license'
          AND status IN ('active', 'scheduled') AND usage_type = ANY($3::text[])`,
      [p.work.id, p.party.id, usages]);
    const hits = r.rows as Array<{ condition_no: string | null; usage_type: string }>;
    if (!hits.length) return null;
    return `${p.party.name} の ${hits.map((h) => `${h.usage_type === "pub_print" ? "紙" : "電子"}（${h.condition_no ?? "番号なし"}）`).join("・")}が既にあります。この行は飛ばされます`;
  }

  private async write(p: PubWorkRow, actor: string): Promise<{ workId: number; workCode: string | null; conditionNos: string[]; edition: string | null }> {
    let workId: number;
    let workCode: string | null;
    if (p.work) { workId = p.work.id; workCode = p.work.code; }
    else {
      const made = await this.deps.works.create({
        title: p.newWork!.title, titleKana: p.newWork!.titleKana, kind: "own", status: "released",
        businessLine: p.newWork!.businessLine, remarks: p.newWork!.remarks, workCode: p.newWork!.workCode,
        copyrightNotice: p.newWork!.copyrightNotice, thirdPartyRights: p.newWork!.thirdPartyRights
      }, actor);
      workId = made.id; workCode = made.workCode;
      // 原作名（196）は作品を作ってから入れる。
      if (p.sourceTitle) await this.deps.works.update(workId, { sourceTitle: p.sourceTitle }, actor);
    }
    const set = await this.deps.conditions.createPublishingSet({
      counterpartyId: p.party.id, workId, agreementId: p.agreementId,
      termStart: p.termStart, termEnd: p.termEnd, autoRenew: p.autoRenew, renewMonths: p.renewMonths,
      paymentTerms: p.paymentTerms, notes: p.notes,
      scopes: p.scopes, print: p.print, digital: p.digital
    }, actor);
    const conditionNos = [set.print, set.digital].filter(Boolean).map((c) => c!.conditionNo ?? `#${c!.id}`);
    await this.writeShares({ print: set.print, digital: set.digital }, p, actor);
    if (p.exemptLaterPct !== null && set.print) {
      await this.deps.conditions.updateEconomics(set.print.id, { royaltyExemptLaterPct: p.exemptLaterPct }, actor, null);
    }
    if (p.priceBasis && set.digital) {
      await this.deps.conditions.updateEconomics(set.digital.id, { priceBasis: p.priceBasis }, actor, null);
    }
    await this.writeCids(workId, p.title, p.cids, actor, p.cidRaw);
    const edition = p.edition ? await this.writeEdition(workId, p, actor) : null;
    await recordAudit(this.database, {
      actor, action: "pub_works.import", targetType: "work", targetId: workId,
      detail: { newWork: !p.work, conditionNos, shares: p.shares.map((s) => ({ partyId: s.partyId, sharePpm: s.sharePpm })),
                distribution: p.distribution, cids: p.cids, edition: p.edition, exemptLaterPct: p.exemptLaterPct }
    });
    return { workId, workCode, conditionNos, edition };
  }

  // ---- 既存の作品の一括修正（update） -------------------------------------

  private async runUpdate(raw: Array<Record<string, string>>, dryRun: boolean, actor: string): Promise<ImportReport> {
    const outcomes: RowOutcome[] = [];
    for (const [index, row] of raw.entries()) {
      const line = index + 2;
      const label = text(row, "作品名") || text(row, "作品コード") || `${line} 行目`;
      try {
        outcomes.push({ line, label, ...(await this.updateRow(row, dryRun, actor)) });
      } catch (error) {
        const e = error as DomainError;
        outcomes.push({ line, status: e?.code === "CONFLICT" ? "duplicate" : "error", label,
                        message: e?.message ?? "更新に失敗しました" });
      }
    }
    return {
      kind: "pub_works", mode: "update", dryRun, total: outcomes.length,
      ok: outcomes.filter((r) => r.status === "ok").length,
      duplicate: outcomes.filter((r) => r.status === "duplicate").length,
      skipped: outcomes.filter((r) => r.status === "skip").length,
      error: outcomes.filter((r) => r.status === "error").length,
      rows: outcomes
    };
  }

  /** 既存の作品の紙・電子の IN 許諾条件（有効・予定）。 */
  private async pubConditionsOf(workId: number, partyId: number | null): Promise<PubCondition[]> {
    const r = await this.database.query(
      `SELECT c.id, c.condition_no, c.usage_type, c.rate_ppm, c.exclusivity, c.counterparty_id, p.name AS party_name,
              to_jsonb(c) ->> 'price_basis' AS price_basis
         FROM conditions c LEFT JOIN parties p ON p.id = c.counterparty_id
        WHERE c.work_id = $1 AND c.direction = 'in' AND c.kind = 'license'
          AND c.status IN ('active', 'scheduled') AND c.usage_type IN ('pub_print', 'pub_digital')
          AND ($2::bigint IS NULL OR c.counterparty_id = $2)
        ORDER BY c.id`, [workId, partyId]);
    return (r.rows as Array<Record<string, any>>).map((row) => ({
      id: Number(row.id), conditionNo: row.condition_no ?? null, usageType: String(row.usage_type),
      ratePpm: row.rate_ppm === null || row.rate_ppm === undefined ? null : Number(row.rate_ppm),
      exclusivity: row.exclusivity ?? null,
      counterpartyId: Number(row.counterparty_id), partyName: String(row.party_name ?? ""),
      priceBasis: row.price_basis ?? null
    }));
  }

  private async updateRow(row: Record<string, string>, dryRun: boolean, actor: string): Promise<Omit<RowOutcome, "line" | "label">> {
    const title = text(row, "作品名");
    const code = text(row, "作品コード");
    if (!title && !code) throw new DomainError("VALIDATION", "作品コードか作品名が空です");
    const hits = (await this.database.query(
      `SELECT id, work_code, title FROM works
        WHERE ($1 <> '' AND lower(btrim(work_code)) = lower(btrim($1)))
           OR ($1 = '' AND btrim(title) = btrim($2))
        LIMIT 3`, [code, title])).rows as Array<{ id: number; work_code: string | null; title: string }>;
    if (hits.length > 1) throw new DomainError("VALIDATION", `作品「${code || title}」が複数当たります。作品コードで指定してください`);
    if (!hits[0]) {
      throw new DomainError("VALIDATION",
        `作品「${code || title}」が見つかりません。新しく作るなら「新しく登録する」で取り込んでください`);
    }
    const work = { id: Number(hits[0].id), code: hits[0].work_code, title: String(hits[0].title) };
    const who = `作品 ${work.code ?? work.title}`;

    // 相手先は任意。書いてあればその相手先の条件だけを直す（同じ作品に別の相手先の条件があるとき用）。
    const partyText = text(row, "相手先") || text(row, "相手先コード");
    const party = partyText ? await this.findParty(text(row, "相手先コード"), text(row, "相手先"), "相手先") : null;
    const existing = await this.pubConditionsOf(work.id, party?.id ?? null);
    const pick = (usage: string): PubCondition | null => {
      const found = existing.filter((c) => c.usageType === usage);
      if (found.length > 1) {
        throw new DomainError("VALIDATION",
          `${who} の${usage === "pub_print" ? "紙" : "電子"}の条件が複数あります（${found.map((c) => `${c.partyName} ${c.conditionNo ?? `#${c.id}`}`).join("・")}）。相手先で指定してください`);
      }
      return found[0] ?? null;
    };
    const printCond = pick("pub_print");
    const digitalCond = pick("pub_digital");

    // 作品そのものの列。
    const workPatch: PubWorkPatch = {};
    const workChanged: string[] = [];
    const putWork = (header: string, key: keyof PubWorkPatch) => {
      const v = text(row, header);
      if (CLEAR_WORDS.has(v)) { workPatch[key] = null; workChanged.push(`${header}（空にする）`); }
      else if (v) { workPatch[key] = v; workChanged.push(header); }
    };
    putWork("カナ", "titleKana"); putWork("著作権表示", "copyrightNotice"); putWork("第三者権利", "thirdPartyRights");
    putWork("作品備考", "remarks"); putWork("事業区分", "businessLine"); putWork("原作名", "sourceTitle");

    // 条件の列（紙・電子に同じものを当てる）。
    const print = ratePct(text(row, "紙料率"), "紙料率");
    const digital = ratePct(text(row, "電子料率"), "電子料率");
    const exclText = text(row, "独占");
    if (exclText && !EXCLUSIVITY[exclText]) throw new DomainError("VALIDATION", `独占は「独占」か「非独占」です（"${exclText}"）`);
    const common: PubConditionPatch = {};
    const commonChanged: string[] = [];
    if (exclText) { common.exclusivity = EXCLUSIVITY[exclText]; commonChanged.push("独占"); }
    if (text(row, "開始日")) { common.termStart = csvDate(text(row, "開始日")); commonChanged.push("開始日"); }
    if (text(row, "終了日")) { common.termEnd = csvDate(text(row, "終了日")); commonChanged.push("終了日"); }
    if (text(row, "支払条件")) { common.paymentTerms = text(row, "支払条件"); commonChanged.push("支払条件"); }
    const updRenew = renewColumns(row);
    if (updRenew.autoRenew !== null) { common.autoRenew = updRenew.autoRenew; commonChanged.push("自動更新"); }
    if (updRenew.renewMonths !== null) { common.renewMonths = updRenew.renewMonths; commonChanged.push("更新の単位"); }
    if (text(row, "備考")) { common.notes = text(row, "備考"); commonChanged.push("備考"); }
    const scopes: ConditionScope[] = [
      ...parseRegions(text(row, "地域")).map((s) => ({ scopeType: "region" as const, label: s.name, code: s.code || null })),
      ...parseLanguages(text(row, "言語")).map((s) => ({ scopeType: "language" as const, label: s.name, code: s.code || null }))
    ];

    const { printTerms: updPrintTerms, digitalTerms: updDigitalTerms } = mediaTerms(row, null, null);
    const updExempt = ratePct(text(row, "増刷時非加算"), "増刷時非加算");
    const updBasis = priceBasisColumn(row);
    type Plan = { cond: PubCondition; patch: PubConditionPatch; what: string[] };
    const plans: Plan[] = [];
    const creates: Array<{ usage: "pub_print" | "pub_digital"; ratePct: number }> = [];
    const planFor = (cond: PubCondition | null, usage: "pub_print" | "pub_digital", rate: number | null) => {
      if (!cond) {
        if (rate !== null) creates.push({ usage, ratePct: rate });
        return;
      }
      const patch: PubConditionPatch = { ...common };
      const what = [...commonChanged];
      if (usage === "pub_print" && updExempt !== null) { patch.royaltyExemptLaterPct = updExempt; what.push(`増刷時の非加算 ${updExempt}%`); }
      if (usage === "pub_digital" && updBasis !== null && updBasis !== (cond.priceBasis ?? "list")) { patch.priceBasis = updBasis; what.push(`価格の基準 ${updBasis === "receipts" ? "入金額" : "定価"}`); }
      const own = usage === "pub_print" ? updPrintTerms : updDigitalTerms;
      if (own) {
        patch.paymentTerms = own;
        if (!what.includes("支払条件")) what.push("支払条件");
        // 電子の支払条件の文が読めれば、計算書の回の周期（年 1 回・年 2 回・年 4 回）も揃える。
        const spec = usage === "pub_digital" ? readDigitalCycle(own) : null;
        if (spec) { patch.settlementMode = "term_bound"; patch.settlementCycle = spec.cycle; what.push(`集計 ${CYCLE_CSV[spec.cycle]}`); }
      }
      if (rate !== null) {
        const ppm = Math.round(rate * 10000);
        if (ppm !== cond.ratePpm) { patch.ratePpm = ppm; what.push(`料率 ${rate}%`); }
      }
      if (patch.exclusivity && patch.exclusivity === cond.exclusivity) { delete patch.exclusivity; what.splice(what.indexOf("独占"), 1); }
      if (what.length) plans.push({ cond, patch, what });
    };
    planFor(printCond, "pub_print", print);
    planFor(digitalCond, "pub_digital", digital);
    // 条件が無い媒体に料率が書いてあれば、その媒体の条件を作る。相手先は列か、もう片方の条件から。
    const createParty = party ?? (existing[0] ? { id: existing[0].counterpartyId, name: existing[0].partyName } : null);
    if (creates.length && !createParty) {
      throw new DomainError("VALIDATION", `${who} に${creates.map((c) => c.usage === "pub_print" ? "紙" : "電子").join("・")}の条件がありません。作るなら相手先を入れてください`);
    }

    // 取り分・分配。「取り分」は電子（無ければ紙）の条件から作品全体に、「紙取り分」「電子取り分」はその媒体だけに。
    const distText = text(row, "分配");
    if (distText && !DISTRIBUTION[distText]) throw new DomainError("VALIDATION", `分配は「当社」か「代表」です（"${distText}"）`);
    const rateOf = (given: number | null, cond: PubCondition | null) =>
      given ?? (cond?.ratePpm !== null && cond?.ratePpm !== undefined ? cond.ratePpm / 10000 : null);
    const read = await this.readShareColumns(row, rateOf(print, printCond), rateOf(digital, digitalCond));
    // shares: null = 触らない。[] = 消す。
    let shares: Share[] | null = read.given && !read.printShares && !read.digitalShares ? read.shares : null;
    const perMedia = read.printShares || read.digitalShares ? { print: read.printShares, digital: read.digitalShares } : null;
    const shareTarget = digitalCond ?? printCond;
    const shareTargetUsage: "pub_print" | "pub_digital" | null = digitalCond ? "pub_digital" : printCond ? "pub_print" : null;
    let distribution: "direct" | "representative" | null = distText ? DISTRIBUTION[distText] : null;
    if (shares === null && !perMedia && distribution) {
      // 分配のスイッチだけ替える：いまの取り分をそのまま入れ直す。
      if (!shareTarget) throw new DomainError("VALIDATION", `${who} に条件が無いので分配は替えられません`);
      const cur = await loadShares(this.database, shareTarget.id);
      if (!cur.length) throw new DomainError("VALIDATION", "分配を入れるなら取り分も入れてください（いまは取り分がありません）");
      shares = cur.map((s) => ({ partyId: s.partyId, name: s.partyName, sharePpm: s.sharePpm }));
    }
    const anyShares = [...(shares ?? []), ...(perMedia?.print ?? []), ...(perMedia?.digital ?? [])];
    if (anyShares.length && !distribution) distribution = "direct";
    const representative = createParty ?? (shareTarget ? { id: shareTarget.counterpartyId, name: shareTarget.partyName } : null);
    // 代表が取り分に入っていなくてよい（代表は全額を受け取り、全額を共著者等に分配する）。
    void representative;
    if ((shares || perMedia) && !shareTarget && !creates.length) {
      throw new DomainError("VALIDATION", `${who} に紙・電子の条件が無いので取り分は入れられません。料率も入れて条件を作ってください`);
    }
    if (perMedia?.print && !printCond && !creates.some((c) => c.usage === "pub_print")) {
      throw new DomainError("VALIDATION", `${who} に紙の条件が無いので紙取り分は入れられません（紙料率も入れれば条件を作ります）`);
    }
    if (perMedia?.digital && !digitalCond && !creates.some((c) => c.usage === "pub_digital")) {
      throw new DomainError("VALIDATION", `${who} に電子の条件が無いので電子取り分は入れられません（電子料率も入れれば条件を作ります）`);
    }

    const cids = parseCidList(text(row, "CID")).map((c) => c.cid);

    // 読み上げ。
    const parts: string[] = [];
    if (workChanged.length) parts.push(`作品の${workChanged.join("・")}`);
    for (const plan of plans) {
      parts.push(`${plan.cond.usageType === "pub_print" ? "紙" : "電子"}（${plan.cond.conditionNo ?? `#${plan.cond.id}`}）の${plan.what.join("・")}`);
    }
    for (const c of creates) parts.push(`${c.usage === "pub_print" ? "紙" : "電子"}の条件を新しく作る（${c.ratePct}%・相手先 ${createParty!.name}）`);
    if (scopes.length) parts.push(`地域・言語（${scopes.map((s) => s.label).join("、")}）`);
    const dist = `（${distribution === "representative" ? "代表が分配" : "当社が分配"}）`;
    if (perMedia) {
      const media = [perMedia.print ? `紙：${perMedia.print.length ? sharesLabel(perMedia.print) : "消す"}` : "",
                     perMedia.digital ? `電子：${perMedia.digital.length ? sharesLabel(perMedia.digital) : "消す"}` : ""].filter(Boolean).join("　");
      parts.push(`取り分 ${media}${anyShares.length ? dist : ""}`);
    } else if (shares) {
      parts.push(shares.length ? `取り分 ${sharesLabel(shares)}${dist}` : "取り分を消す");
    }
    if (cids.length) parts.push(`CID ${cids.length} 件`);
    // 刊行物（版元・ISBN）。この作品に無い ISBN なら足す。登録済みなら、版元料率・版元電子料率の条件だけ足す（無いときだけ）。
    const edition = await readEditionColumns(this.database, row, PUB_EDITION_NAMES, (c, nm, w) => this.findParty(c, nm, w), work.id);
    const editionAdds = Boolean(edition && !edition.reuse);
    const outsWanted = Boolean(edition && edition.relation === "sublicense" && edition.publisher
                               && (edition.outRatePct !== null || edition.outDigitalRatePct != null));
    const digitalWanted = Boolean(edition && (edition.media === "digital" || edition.media === "both"));
    if (edition && editionAdds) parts.push(`${this.editionLabel(edition)}を足す`);
    else if (edition && (outsWanted || digitalWanted)) {
      parts.push(`刊行物 ${edition.isbn ?? ""} は登録済み・${[outsWanted ? "版元との条件を確かめる（無ければ作る）" : "",
                  digitalWanted ? `電子の刊行物に CID を結ぶ（無ければ作る）` : ""].filter(Boolean).join("・")}`.replace("  ", " "));
    }
    if (!parts.length) {
      return { status: "skip", id: work.id, code: work.code, message: `${who}：当てる項目がありません（空欄の列は触りません）` };
    }
    const summary = parts.join("・");
    if (dryRun) return { status: "ok", id: work.id, code: work.code, message: `${who} の ${summary} を更新します` };

    // 書く。
    if (workChanged.length) await this.deps.works.update(work.id, workPatch, actor);
    for (const plan of plans) {
      await this.deps.conditions.updateEconomics(plan.cond.id, plan.patch, actor, null);
    }
    let madeDigital: { id: number } | null = null;
    let madePrint: { id: number } | null = null;
    if (creates.length) {
      const wantPrint = creates.find((c) => c.usage === "pub_print");
      const wantDigital = creates.find((c) => c.usage === "pub_digital");
      const set = await this.deps.conditions.createPublishingSet({
        counterpartyId: createParty!.id, workId: work.id,
        termStart: common.termStart ?? null, termEnd: common.termEnd ?? null,
        autoRenew: common.autoRenew ?? null, renewMonths: common.renewMonths ?? null,
        paymentTerms: common.paymentTerms ?? null, notes: common.notes ?? null, scopes,
        print: wantPrint ? { ratePct: wantPrint.ratePct, exclusivity: common.exclusivity ?? "non_exclusive", ...(updPrintTerms ? { paymentTerms: updPrintTerms } : {}) } : null,
        digital: wantDigital ? { ratePct: wantDigital.ratePct, exclusivity: common.exclusivity ?? "non_exclusive", ...(updDigitalTerms ? { paymentTerms: updDigitalTerms } : {}) } : null
      }, actor);
      madePrint = set.print; madeDigital = set.digital;
      if (updExempt !== null && set.print) {
        await this.deps.conditions.updateEconomics(set.print.id, { royaltyExemptLaterPct: updExempt }, actor, null);
      }
      if (updBasis !== null && set.digital) {
        await this.deps.conditions.updateEconomics(set.digital.id, { priceBasis: updBasis }, actor, null);
      }
    }
    if (scopes.length) {
      for (const cond of [printCond, digitalCond]) {
        if (cond) await this.deps.conditions.replaceScopes(cond.id, scopes, actor);
      }
    }
    if (perMedia) {
      await this.writeShares({ print: printCond ?? madePrint, digital: digitalCond ?? madeDigital },
        { shares: [], printShares: perMedia.print, digitalShares: perMedia.digital, distribution }, actor);
    } else if (shares) {
      const target = (shareTargetUsage === "pub_digital" ? shareTarget : madeDigital ?? shareTarget ?? madePrint) ?? null;
      if (target) {
        await this.deps.conditions.replaceShares(target.id,
          shares.map((s) => ({ partyId: s.partyId, sharePpm: s.sharePpm })), actor, distribution, { applyToWork: true });
      }
    }
    await this.writeCids(work.id, work.title, cids, actor, text(row, "CID"));
    let editionSaid = "";
    if (edition) {
      const editionDeps = { createOut: this.deps.conditions.create ? (i: any, by: string) => this.deps.conditions.create!(i, by) : undefined,
                            editions: this.deps.editions };
      // 刊行物を足す・版元との条件を確かめる・電子の刊行物に CID を足す（どれも、あれば使い、無ければ作る）。
      editionSaid = editionAdds || outsWanted || digitalWanted
        ? await writeEditionRow(this.database, editionDeps, work.id, work.title, edition, PUB_EDITION_NAMES, actor) : "";
    }
    await recordAudit(this.database, {
      actor, action: "pub_works.update", targetType: "work", targetId: work.id,
      detail: { summary, shares: shares?.map((s) => ({ partyId: s.partyId, sharePpm: s.sharePpm })) ?? null,
                printShares: perMedia?.print ?? null, digitalShares: perMedia?.digital ?? null,
                distribution, cids }
    });
    return { status: "ok", id: work.id, code: work.code, message: `${who} の ${summary} を更新しました${editionSaid ? `（${editionSaid}）` : ""}` };
  }

  // ---- 書き出し ----------------------------------------------------------

  /**
   * 登録済みの出版作品を取込と同じ列で出す。作品 × 相手先で 1 行（紙・電子をまとめる）。
   * 直して「登録済みに当てる」で取り込める。取り分は電子（無ければ紙）の料率を分けた率。
   */
  async exportCsv(): Promise<string> {
    const r = await this.database.query(
      `SELECT w.id AS work_id, w.title, w.work_code, w.title_kana, w.business_line, w.remarks AS work_remarks,
              to_jsonb(w) ->> 'copyright_notice' AS copyright_notice, to_jsonb(w) ->> 'third_party_rights' AS third_party_rights,
              c.id, c.usage_type, c.rate_ppm, c.exclusivity, c.counterparty_id, p.name AS party_name,
              to_jsonb(c) ->> 'price_basis' AS price_basis,
              to_jsonb(p) ->> 'party_code' AS party_code,
              to_jsonb(w) ->> 'source_title' AS source_title,
              ag.agreement_no, c.term_start, c.term_end, c.auto_renew, c.renew_months, c.payment_terms, c.notes,
              to_jsonb(c) ->> 'distribution' AS distribution
         FROM conditions c
         JOIN works w ON w.id = c.work_id
         LEFT JOIN parties p ON p.id = c.counterparty_id
         LEFT JOIN agreements ag ON ag.id = c.agreement_id
        WHERE c.direction = 'in' AND c.kind = 'license' AND c.status IN ('active', 'scheduled')
          AND c.usage_type IN ('pub_print', 'pub_digital')
        ORDER BY w.title, w.id, c.counterparty_id, c.id`);
    const conds = r.rows as Array<Record<string, any>>;
    const ids = conds.map((c) => Number(c.id));
    const workIds = [...new Set(conds.map((c) => Number(c.work_id)))];
    const shareRows = ids.length ? (await this.database.query(
      `SELECT s.condition_id, s.party_id, sp.name, sp.party_code, s.share_ppm FROM condition_shares s JOIN parties sp ON sp.id = s.party_id
        WHERE s.condition_id = ANY($1::bigint[]) ORDER BY s.sort_order, s.id`, [ids])).rows as Array<Record<string, any>> : [];
    const scopeRows = ids.length ? (await this.database.query(
      `SELECT condition_id, scope_type, label FROM condition_scopes WHERE condition_id = ANY($1::bigint[]) ORDER BY sort_order, label`,
      [ids])).rows as Array<Record<string, any>> : [];
    const cidRows = workIds.length ? (await this.database.query(
      `SELECT work_id, cid, to_jsonb(k) ->> 'store' AS store FROM ebook_work_codes k WHERE work_id = ANY($1::bigint[]) ORDER BY cid`, [workIds])).rows as Array<Record<string, any>> : [];

    const groupBy = <T,>(rows: T[], key: (r: T) => string) => {
      const m = new Map<string, T[]>();
      for (const row of rows) { const k = key(row); m.set(k, [...(m.get(k) ?? []), row]); }
      return m;
    };
    const sharesOf = groupBy(shareRows, (s) => String(s.condition_id));
    const scopesOf = groupBy(scopeRows, (s) => String(s.condition_id));
    const cidsOf = groupBy(cidRows, (s) => String(s.work_id));
    const groups = groupBy(conds, (c) => `${c.work_id}:${c.counterparty_id}`);

    const date = (v: unknown) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : "");
    const pct = (ppm: unknown) => (ppm === null || ppm === undefined ? "" : trimNumber(Number(ppm) / 10000));
    const rows = [...groups.values()].map((list) => {
      const printC = list.find((c) => c.usage_type === "pub_print") ?? null;
      const digitalC = list.find((c) => c.usage_type === "pub_digital") ?? null;
      const main = digitalC ?? printC!;
      // 取り分は比率（合計 100）で出す。実値で出すと、全体率を改訂したときに読み直せない。
      // 取引先コードの無い権利者はそのまま出す（取り込むときに「コードがありません」で止まる）。
      const ratioText = (list: Array<Record<string, any>>) => list
        .map((s) => `${s.name}${s.party_code ? `（${s.party_code}）` : ""} ${trimNumber(Number(s.share_ppm) / 10000)}`).join("／");
      const toShare = (list: Array<Record<string, any>>): Share[] =>
        list.map((s) => ({ partyId: Number(s.party_id), name: String(s.name ?? ""), sharePpm: Number(s.share_ppm) }));
      const printShares = printC ? sharesOf.get(String(printC.id)) ?? [] : [];
      const digitalShares = digitalC ? sharesOf.get(String(digitalC.id)) ?? [] : [];
      const shares = digitalShares.length ? digitalShares : printShares;
      void toShare;
      const scopes = scopesOf.get(String(main.id)) ?? [];
      return {
        "作品名": String(main.title ?? ""), "作品コード": main.work_code ?? "", "カナ": main.title_kana ?? "",
        "原作名": main.source_title ?? "",
        "相手先": main.party_name ?? "", "相手先コード": main.party_code ?? "",
        "紙料率": printC ? pct(printC.rate_ppm) : "", "電子料率": digitalC ? pct(digitalC.rate_ppm) : "",
        "電子価格基準": digitalC && digitalC.price_basis === "receipts" ? "受領額" : digitalC && digitalC.price_basis === "list" ? "配信価格" : "",
        "独占": main.exclusivity === "exclusive" ? "独占" : main.exclusivity === "non_exclusive" ? "非独占" : "",
        // 紙・電子の 2 列で出す（同じ按分でも両方に）。
        "紙取り分": ratioText(printShares),
        "電子取り分": ratioText(digitalShares),
        "分配": shares.length ? (main.distribution === "representative" ? "代表" : "当社") : "",
        // 書店が分かっていれば「書店：CID」（取り込み直しても書店が残る）。
        "CID": (cidsOf.get(String(main.work_id)) ?? []).map((c) => (c.store ? `${c.store}：${c.cid}` : String(c.cid))).join("／"),
        "契約番号": main.agreement_no ?? "", "開始日": date(main.term_start), "終了日": date(main.term_end),
        "自動更新": main.auto_renew === true ? "する" : main.auto_renew === false ? "しない" : "",
        "更新の単位": main.renew_months ? (Number(main.renew_months) % 12 === 0 ? `${Number(main.renew_months) / 12}年` : `${main.renew_months}か月`) : "",
        // 支払条件は媒体ごとに出す（紙と電子で違うことがある）。共通の列は空。
        "支払条件": "",
        "紙支払条件": printC?.payment_terms ?? "", "電子支払条件": digitalC?.payment_terms ?? "",
        "地域": scopes.filter((s) => s.scope_type === "region").map((s) => String(s.label)).join("、"),
        "言語": scopes.filter((s) => s.scope_type === "language").map((s) => String(s.label)).join("、"),
        "著作権表示": main.copyright_notice ?? "", "第三者権利": main.third_party_rights ?? "",
        "備考": main.notes ?? "", "作品備考": main.work_remarks ?? "", "事業区分": main.business_line ?? ""
      };
    });
    return toCsv(PUB_WORKS_HEADERS.map((h) => ({ header: h, value: (row: Record<string, string>) => row[h] })), rows);
  }

  private async parseRow(line: number, row: Record<string, string>): Promise<PubWorkRow> {
    const title = text(row, "作品名");
    if (!title) throw new DomainError("VALIDATION", "作品名が空です");
    const print = ratePct(text(row, "紙料率"), "紙料率");
    const digital = ratePct(text(row, "電子料率"), "電子料率");
    const edition = await this.readEdition(row);
    const termStart = csvDate(text(row, "開始日"));
    const termEnd = csvDate(text(row, "終了日"));
    const renew = renewColumns(row);
    if (renew.autoRenew && !termEnd) {
      throw new DomainError("VALIDATION", "自動更新するなら終了日（最初の期間の満了日）を入れてください。更新の回数は終了日から数えます");
    }
    // 刊行物だけの行（既存の作品・前の行の作品に 2 冊目を足す）は料率が無くてよい。
    if (print === null && digital === null && !edition) throw new DomainError("VALIDATION", "紙料率か電子料率のどちらかは入れてください");
    // 媒体ごとの支払条件（共通の「支払条件」より優先）。
    const { printTerms, digitalTerms } = mediaTerms(row, print, digital);
    const exemptText = text(row, "増刷時非加算");
    const exemptLaterPct = ratePct(exemptText, "増刷時非加算");
    if (exemptLaterPct !== null && print === null) throw new DomainError("VALIDATION", "増刷時非加算を入れるなら紙料率も入れてください");
    const priceBasis = priceBasisColumn(row);
    if (priceBasis !== null && digital === null) throw new DomainError("VALIDATION", "電子価格基準を入れるなら電子料率も入れてください");
    const exclText = text(row, "独占");
    if (exclText && !EXCLUSIVITY[exclText]) throw new DomainError("VALIDATION", `独占は「独占」か「非独占」です（"${exclText}"）`);
    const exclusivity = exclText ? EXCLUSIVITY[exclText] : "non_exclusive";
    const distText = text(row, "分配");
    if (distText && !DISTRIBUTION[distText]) throw new DomainError("VALIDATION", `分配は「当社」か「代表」です（"${distText}"）`);

    // 作品：コードか作品名で当たれば既存。無ければ作る。
    const code = text(row, "作品コード");
    const hits = (await this.database.query(
      `SELECT id, work_code, title FROM works
        WHERE ($1 <> '' AND lower(btrim(work_code)) = lower(btrim($1)))
           OR ($1 = '' AND btrim(title) = btrim($2))
        LIMIT 3`, [code, title])).rows as Array<{ id: number; work_code: string | null; title: string }>;
    if (hits.length > 1) throw new DomainError("VALIDATION", `作品「${code || title}」が複数当たります。作品コードで指定してください`);
    const work = hits[0] ? { id: Number(hits[0].id), code: hits[0].work_code, title: String(hits[0].title) } : null;
    // 新しく作る作品名が、登録済みの作品と表記だけ違うなら止める（二重に作らない）。
    if (!work && !code) await refuseSimilarWork(this.database, title);

    const party = await this.findParty(text(row, "相手先コード"), text(row, "相手先"), "相手先");
    let agreementId: number | null = null;
    const agreementNo = text(row, "契約番号");
    if (agreementNo) {
      const a = (await this.database.query(
        "SELECT id, counterparty_id AS cp FROM agreements WHERE lower(btrim(agreement_no)) = lower(btrim($1)) LIMIT 2",
        [agreementNo])).rows as Array<{ id: number; cp: number }>;
      if (a.length !== 1) throw new DomainError("VALIDATION", `契約番号 ${agreementNo} が${a.length ? "複数当たります" : "見つかりません"}`);
      if (Number(a[0].cp) !== party.id) throw new DomainError("VALIDATION", `契約 ${agreementNo} は ${party.name} の契約ではありません`);
      agreementId = Number(a[0].id);
    }

    // 取り分。「取り分」は紙・電子に同じ比率、「紙取り分」「電子取り分」は媒体ごと。
    const read = await this.readShareColumns(row, print, digital);
    const shares = read.shares;
    const printShares = read.printShares;
    const digitalShares = read.digitalShares;
    if (printShares && print === null) throw new DomainError("VALIDATION", "紙取り分を入れるなら紙料率も入れてください");
    if (digitalShares && digital === null) throw new DomainError("VALIDATION", "電子取り分を入れるなら電子料率も入れてください");
    const anyShares = [...shares, ...(printShares ?? []), ...(digitalShares ?? [])];
    const distribution = anyShares.length ? (distText ? DISTRIBUTION[distText] : "direct") : null;
    // 代表が取り分に入っていなくてよい（代表は全額を受け取り、全額を共著者等に分配する）。
    if (!anyShares.length && distText) {
      throw new DomainError("VALIDATION", "分配を入れるなら取り分も入れてください");
    }

    const cids = parseCidList(text(row, "CID")).map((c) => c.cid);
    const scopes: ConditionScope[] = [
      ...parseRegions(text(row, "地域")).map((s) => ({ scopeType: "region" as const, label: s.name, code: s.code || null })),
      ...parseLanguages(text(row, "言語")).map((s) => ({ scopeType: "language" as const, label: s.name, code: s.code || null }))
    ];
    return {
      line, label: title, title, work,
      newWork: work ? null : {
        title, titleKana: text(row, "カナ") || null, workCode: code || null, remarks: text(row, "作品備考") || null,
        copyrightNotice: text(row, "著作権表示") || null, thirdPartyRights: CLEAR_WORDS.has(text(row, "第三者権利")) ? null : text(row, "第三者権利") || null,
        businessLine: text(row, "事業区分") || "出版"
      },
      party, agreementId,
      print: print === null ? null : { ratePct: print, exclusivity, ...(printTerms ? { paymentTerms: printTerms } : {}) },
      digital: digital === null ? null : { ratePct: digital, exclusivity, ...(digitalTerms ? { paymentTerms: digitalTerms } : {}) },
      termStart, termEnd, ...renew, sourceTitle: text(row, "原作名") || null,
      paymentTerms: text(row, "支払条件") || null, notes: text(row, "備考") || null,
      scopes, shares, printShares, digitalShares, distribution, cids, cidRaw: text(row, "CID"), edition, exemptLaterPct, priceBasis
    };
  }

  /** 刊行物の列を読む（imports/edition-columns.ts）。 */
  private readEdition(row: Record<string, string>): Promise<PubEditionRow | null> {
    return readEditionColumns(this.database, row, PUB_EDITION_NAMES, (c, n, w) => this.findParty(c, n, w), null, text(row, "作品名") || null);
  }

  /**
   * 取り分の権利者。取引先コードで当て、名前が登録（名称・カナ・別名）と合わなければ止める。
   * 名前だけで当てると同姓同名や表記違いで別人に払う。コードだけだと打ち間違いに気づけない。
   */
  private async findShareParty(code: string, name: string): Promise<{ id: number; name: string }> {
    const r = await this.database.query(
      `SELECT id, name, name_kana, aliases FROM parties
        WHERE status <> 'merged' AND lower(btrim(party_code)) = lower(btrim($1))
        LIMIT 2`, [code]);
    const rows = r.rows as Array<{ id: number; name: string; name_kana: string | null; aliases: string[] | null }>;
    if (rows.length !== 1) {
      throw new DomainError("VALIDATION", rows.length
        ? `取り分の権利者の取引先コード「${code}」が複数当たります`
        : `取り分の権利者の取引先コード「${code}」が見つかりません。先に取引先を登録してください`);
    }
    const hit = rows[0];
    const norm = (v: string | null | undefined) => String(v ?? "").replace(/[\s　]+/g, "");
    const names = [hit.name, hit.name_kana, ...(hit.aliases ?? [])].map(norm).filter(Boolean);
    if (name && !names.includes(norm(name))) {
      throw new DomainError("VALIDATION",
        `取り分の権利者「${name}」と取引先コード「${code}」が合いません（コード ${code} は「${hit.name}」です）`);
    }
    return { id: Number(hit.id), name: String(hit.name) };
  }

  private async findParty(code: string, name: string, what: string): Promise<{ id: number; name: string }> {
    if (!code && !name) throw new DomainError("VALIDATION", `${what}が空です`);
    const r = await this.database.query(
      `SELECT id, name FROM parties
        WHERE status <> 'merged'
          AND (($1 <> '' AND lower(btrim(party_code)) = lower(btrim($1)))
            OR ($2 <> '' AND (btrim(name) = btrim($2) OR btrim(COALESCE(name_kana, '')) = btrim($2)
                              OR EXISTS (SELECT 1 FROM unnest(aliases) a WHERE btrim(a) = btrim($2)))))
        LIMIT 3`, [code, name]);
    const rows = r.rows as Array<{ id: number; name: string }>;
    if (rows.length === 1) return { id: Number(rows[0].id), name: String(rows[0].name) };
    throw new DomainError("VALIDATION", rows.length
      ? `${what}「${code || name}」が複数当たります。コードで指定してください`
      : `${what}「${code || name}」が見つかりません。先に取引先を登録してください`);
  }
}

/** 「自動更新」「更新の単位」の列（A-039）。空は null（触らない・既定）。読めない値は止める。 */
function renewColumns(row: Record<string, string>): { autoRenew: boolean | null; renewMonths: number | null } {
  const renewText = text(row, "自動更新");
  if (renewText && !(renewText in AUTO_RENEW)) throw new DomainError("VALIDATION", `自動更新は「する」か「しない」です（"${renewText}"）`);
  const monthsText = text(row, "更新の単位");
  const renewMonths = monthsText ? parseRenewMonths(monthsText) : null;
  if (monthsText && renewMonths === null) throw new DomainError("VALIDATION", `更新の単位は「3年」「12か月」のように入れてください（"${monthsText}"）`);
  return { autoRenew: renewText ? AUTO_RENEW[renewText] : null, renewMonths };
}

export const PUB_WORKS_HEADERS = [
  "作品名", "作品コード", "カナ", "原作名", "相手先", "相手先コード", "紙料率", "電子料率", "独占", "紙取り分", "電子取り分", "分配", "CID",
  "契約番号", "開始日", "終了日", "自動更新", "更新の単位", "支払条件", "紙支払条件", "電子支払条件", "地域", "言語", "著作権表示", "第三者権利", "備考", "作品備考", "事業区分",
  "電子価格基準"
];

/**
 * 媒体ごとの支払条件の列（純粋関数）。「紙支払条件」「電子支払条件」はその媒体だけで、共通の「支払条件」より優先する。
 * 料率の分かっている行（新しく作る）では、料率の無い媒体に支払条件だけ書いてあれば止める（書き間違いに気づけるように）。
 * 一括修正では料率を渡さない（既存の条件に当てる）。
 */
export function mediaTerms(row: Record<string, string>, printRate: number | null, digitalRate: number | null,
                           creating = printRate !== null || digitalRate !== null): { printTerms: string | null; digitalTerms: string | null } {
  const printTerms = text(row, "紙支払条件") || null;
  const digitalTerms = text(row, "電子支払条件") || null;
  if (creating && printTerms && printRate === null) throw new DomainError("VALIDATION", "紙支払条件を入れるなら紙料率も入れてください");
  if (creating && digitalTerms && digitalRate === null) throw new DomainError("VALIDATION", "電子支払条件を入れるなら電子料率も入れてください");
  return { printTerms, digitalTerms };
}

export const PUB_WORKS_SAMPLE =
  "作品名,作品コード,カナ,相手先,相手先コード,紙料率,電子料率,独占,紙取り分,電子取り分,分配,CID,契約番号,開始日,終了日,支払条件,地域,言語,著作権表示,第三者権利,備考\n" +
  "サタスペ エキスパンション デッドマン・ウォーキング,,,冒険支援株式会社,,10,15,非独占,,,,BT000105758300100101,,2009-12-22,2031-09-30,,,日本語,© 冒険企画局 © 河嶋陶一朗,著：河嶋陶一朗,\n" +
  "光砕のリヴァルチャー,,,瀧里フユ,,10,15,非独占,瀧里フユ（V-0102） 75／宝井ロメロ（V-0188） 25,瀧里フユ（V-0102） 75／宝井ロメロ（V-0188） 25,当社,BT000110567300100101,,2025-07-01,,,,日本語,,,\n" +
  "神我狩 ストーリー＆データ集 神化の誓約,,,合同会社ダックルーズ,,10,15,非独占,合同会社ダックルーズ（V-0231） 66.67／力造（V-0232） 33.33,合同会社ダックルーズ（V-0231） 66.67／力造（V-0232） 33.33,代表,,,2025-07-01,,,,日本語,,,\n" +
  "カローン,,,番棚葵,,10,15,非独占,番棚葵（V-0301） 30／佐々宮智志（V-0302） 40／初夏（V-0303） 30,番棚葵（V-0301） 40／佐々宮智志（V-0302） 40／初夏（V-0303） 20,当社,,,2025-07-01,,,,日本語,,,";

export const PUB_WORKS_UPDATE_SAMPLE =
  "作品コード,作品名,相手先,紙料率,電子料率,紙取り分,電子取り分,分配,CID\n" +
  "WRK-2026-0012,,,10,15,瀧里フユ（V-0102） 75／宝井ロメロ（V-0188） 25,瀧里フユ（V-0102） 75／宝井ロメロ（V-0188） 25,当社,BT000110567300100101\n" +
  ",神我狩 ストーリー＆データ集 神化の誓約,合同会社ダックルーズ,,,合同会社ダックルーズ（V-0231） 66.67／力造（V-0232） 33.33,合同会社ダックルーズ（V-0231） 66.67／力造（V-0232） 33.33,代表,\n" +
  "WRK-2026-0025,,,,,番棚葵（V-0301） 30／佐々宮智志（V-0302） 40／初夏（V-0303） 30,番棚葵（V-0301） 40／佐々宮智志（V-0302） 40／初夏（V-0303） 20,当社,\n" +
  "WRK-2026-0030,,,,,なし,なし,,";
