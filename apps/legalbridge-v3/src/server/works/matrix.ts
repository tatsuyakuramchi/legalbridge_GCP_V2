/**
 * 作品の条件をまとめて直す（作品の画面の「まとめて直す」。表で料率・取り分・共著者・クレジット・取引モデル名を直す）。
 *
 *   探す    … 作品名・作品コード・著者名（条件の相手先と、取り分の相手）で作品を探す
 *   読む    … 置いた作品の著作権表示・共著者表記（共同著作・第三者の権利）と、ライセンスの条件明細
 *              （改訂の系列は今の版と予約の版だけ）・取り分を返す
 *   当てる  … 直したセルをまとめて当てる。1 本のトランザクションで、どれか 1 つでも断られたら何も変えない。
 *              試算（dryRun）は同じ処理を流して必ず取り消し、項目ごとの結果（新しい版の番号・断られた理由）を返す。
 *
 * 直し方（利用者と決めたこと）
 *   料率・取り分   … 「改訂」（適用日から新しい版。旧版と決定済みの文書はそのまま）か「訂正」（その場で直す。
 *                    支払が立っている条件は断る）。改訂の決まりは ConditionWriteService.updateEconomics と同じ
 *                    （実績が無く適用日が今日以前ならその場で直す）。取り分だけを直すときも、改訂なら版を立てる。
 *   取引モデル名   … 版を立てずにその場で直す（支払があっても直せる。新しいモデルは条件明細そのものが版になる）
 *   クレジット     … 作品のクレジット表記の履歴に、適用開始日つきの行を足す（同じ日なら書き換え）
 *   変更理由       … 最後に 1 つ。項目ごとの操作記録と、まとめの操作記録に残す
 */

import type { Queryable, Transactable } from "../core/db.js";
import { dateStr, inTransaction, int, str } from "../core/db.js";
import { DomainError, translate } from "../core/errors.js";
import { recordAudit } from "../core/audit.js";
import { PinnedDatabase } from "../core/pinned-db.js";
import { ConditionWriteService, pubExclusivityProblem } from "../conditions/write-service.js";
import { conditionNameFor, NAME_SEPARATOR, USAGE_NAME_LABEL } from "../conditions/naming.js";
import { readSublicenseKind, takesTargetParty, type ConditionUsageType } from "../core/condition-usage.js";
import { readDigitalCycle, settlementCycleOf } from "../conditions/pub-digital-cycle.js";
import type { SettlementCycle } from "../conditions/settlement-mode.js";
import { parseLanguages, parseRegions, type ScopeOption } from "../core/rights-scope.js";
import { upsertCredit } from "./credits.js";
import { editionsOfWorks, publicationOuts } from "./editions.js";
import type { FlowEdition, PubMedia } from "./pub-flow.js";
import { titleKey, titleKeySql, type DupGroup } from "./dedupe.js";
export { roundToMillion, sharePpmFromEffective } from "./share-math.js";

export interface MatrixShare { partyId: number; partyName: string; sharePpm: number; note: string | null;
  /** 許諾者経由で払う（221）。当社から各人に払う条件のときだけ。 */
  viaCounterparty?: boolean }

export interface MatrixCondition {
  id: number; conditionNo: string | null; name: string; workId: number;
  direction: string; kind: string; usageType: string | null; pricingModel: string;
  ratePpm: number | null; flatAmount: number | null; priceBasis: string | null; currency: string;
  /** 卸単価（自社製造・他社販売など、単価で受け取る・払う条件）。最小通貨単位。 */
  unitAmount: number | null;
  mgAmount: number | null; agAmount: number | null;
  exclusivity: "exclusive" | "non_exclusive" | null;
  /** 自動更新（終了日は当初の満了日。表では直さない）。 */
  autoRenew: boolean;
  /** 更新の単位（月）。空なら 1 年。 */
  renewMonths?: number | null;
  /** 支払条件（文）。電子書籍（pub_digital）は集計のしかた（年 1 回・年 2 回・年 4 回）をここから読む。 */
  paymentTerms?: string | null;
  /** 作品の部分（work_parts）。分配の表の役割の列に出す（works/allocation.ts）。 */
  partName?: string | null;
  /** 許諾地域・許諾言語（表示名。空は指定なし＝制限なし）。 */
  regions?: string[]; languages?: string[];
  status: string; effectiveFrom: string | null; termStart: string | null; termEnd: string | null;
  counterpartyId: number | null; counterpartyName: string | null;
  /** 対象の許諾先（再許諾先・版元）。空は一律（その作品の許諾先すべて）。 */
  targetPartyId?: number | null; targetPartyName?: string | null;
  /** 版元からさらに再許諾している（241）と、その再許諾先（手入力）。出版（紙・電子）の作者の条件だけ。 */
  publisherSublicense?: boolean; publisherSublicensee?: string | null;
  distribution: string | null; shares: MatrixShare[];
  hasDocument: boolean; hasEvents: boolean; hasPayment: boolean;
  /** 規則どおりの名前（作品名｜取引モデル）。決められなければ null。 */
  suggestedName: string | null;
  /** OUT の出版の再許諾なら媒体（出版の流れ。works/pub-flow.ts）。 */
  pubMedia?: PubMedia | null;
}

export interface MatrixWork {
  id: number; workCode: string | null; title: string;
  copyrightNotice: string | null; thirdPartyRights: string | null;
  /** 適用開始日が先の表記の行（予約）。 */
  pendingCredit: { effectiveFrom: string; copyrightNotice: string; thirdPartyRights: string | null } | null;
  conditions: MatrixCondition[];
  /** 刊行物（紙・電子。出版の流れの左の列）。 */
  editions: FlowEdition[];
}

export interface MatrixSearchHit { id: number; workCode: string | null; title: string; authors: string[]; conditionCount: number }

export interface MatrixConditionChange {
  id: number;
  name?: string;
  ratePpm?: number;
  /** 定額（fixed の条件）・卸単価（unit_rate の条件）・MG・AG。最小通貨単位。 */
  flatAmount?: number;
  unitAmount?: number;
  mgAmount?: number | null;
  agAmount?: number | null;
  termStart?: string | null;
  termEnd?: string | null;
  exclusivity?: "exclusive" | "non_exclusive" | null;
  shares?: Array<{ partyId: number; sharePpm: number; note?: string | null; viaCounterparty?: boolean | null }>;
  /** 分配方法。direct＝当社（被許諾者）から各人に直接、representative＝許諾者（代表者）が受け取って分配。 */
  distribution?: "direct" | "representative";
  /**
   * 版元・再許諾先（対象の許諾先。IN の許諾の条件だけ）。null は一律に戻す。
   * 金額に関わらないので、版を立てずその場で直す（規則どおりの条件名なら「（版元）」も付け替える）。
   */
  targetPartyId?: number | null;
  /** 自動更新・更新の単位（月。null は 1 年）。金額に関わらないので、支払があってもその場で直す。 */
  autoRenew?: boolean;
  renewMonths?: number | null;
  /** 版元からの再許諾の印と再許諾先（手入力。241）。金額に関わらないので、その場で直す。 */
  publisherSublicense?: boolean;
  publisherSublicensee?: string | null;
  /**
   * 支払条件（文）。電子書籍（pub_digital）は集計のしかたとして読める文だけ（pub-digital-cycle.ts の digitalPaymentTerms）。
   * そのときは決済の型も「期間で決まる・その周期」にそろえる。料率と同じく改訂・訂正の別に従う（支払の回が変わるため）。
   */
  paymentTerms?: string | null;
  /**
   * 許諾地域・許諾言語（表示名の並び。空は指定なし）。条件明細の画面と同じく、版を立てずにその場で差し替える
   * （媒体・チャネルの許諾範囲は残す）。送らなければ変えない。
   */
  regions?: string[];
  languages?: string[];
}
export interface MatrixWorkChange { id: number; copyrightNotice?: string; thirdPartyRights?: string | null }

/** 足す条件（まとめて直すの「＋ 条件を足す」）。 */
export interface MatrixConditionAdd {
  /** 画面の仮の番号（結果を行に返すため）。 */
  key: string;
  workId: number; direction: "in" | "out"; usageType: ConditionUsageType;
  /** OUT の出版の許諾（再許諾）の媒体。紙・電子で条件を分ける。 */
  media?: "print" | "digital" | null;
  counterpartyId: number; name?: string | null;
  /** 対象の許諾先（IN だけ。再許諾先・版元が決まっているとき。名前に添う）。 */
  targetPartyId?: number | null;
  ratePpm?: number | null; flatAmount?: number | null; unitAmount?: number | null;
  priceBasis?: "list" | "supply" | "receipts" | null;
  termStart?: string | null; termEnd?: string | null; autoRenew?: boolean | null;
  exclusivity?: "exclusive" | "non_exclusive" | null;
}

export interface MatrixApplyInput {
  conditions: MatrixConditionChange[];
  works: MatrixWorkChange[];
  /** 足す条件。 */
  adds?: MatrixConditionAdd[];
  /** 消す条件（無効化）。 */
  removes?: Array<{ id: number }>;
  /** 料率・取り分の当て方。 */
  mode: "revise" | "correct";
  /** 改訂の適用日（空なら今日）。 */
  effectiveFrom: string | null;
  /** クレジットの適用開始日（空なら今日）。 */
  creditFrom: string | null;
  reason: string;
}

export interface MatrixItemResult {
  /** add は足した条件（id は作った条件。試算では取り消される）、remove は消した（無効化した）条件。 */
  target: "condition" | "work" | "add" | "remove"; id: number; label: string; what: string[];
  /** 足した条件の画面の仮の番号。 */
  key?: string;
  ok: boolean; message: string | null;
  /** 改訂で新しい版ができたとき。 */
  revisedTo: { id: number; conditionNo: string | null; effectiveFrom: string | null; status: string } | null;
}

export interface MatrixApplyResult {
  applied: boolean; items: MatrixItemResult[];
  /** 取り分・分配方法を直す条件が載っている決定済みの条件書・計算書（routes が添える。royalty/share-impact.ts）。 */
  shareImpact?: import("../royalty/share-impact.js").ShareImpact;
}

/**
 * 名前に入っていれば「同じ取引モデルの書き方の違い」とみなす語。入っていない名前（二次利用の「商品化」など、
 * 人が目的を書いた名前）は、規則の名前を勧めない。
 */
const MODEL_WORDS: Record<ConditionUsageType, RegExp> = {
  pub_print: /紙|書籍|単行本|文庫/,
  pub_digital: /電子/,
  pub_sub_print: /再許諾|翻訳/,
  pub_sub_digital: /再許諾|翻訳/,
  in_house: /自社製造|自社販売/,
  sublicense: /再許諾/,
  oem: /他社販売|OEM/i
};

const squash = (v: string) => v.replace(/[\s　]/g, "");

/**
 * 規則どおりの名前（作品名｜取引モデル。翻訳版の再許諾は「翻訳版再許諾（紙）」）。今の名前が既にそうなら null。
 * 名前に取引モデルの語が無ければ null（目的を書いた名前は勧めない）。取引モデルのあとの「（相手／目的）」は残す。
 */
export function matrixSuggestedName(
  current: string, workTitle: string, usageType: string | null, partName: string | null, sublicenseKind: string | null
): string | null {
  if (!usageType || !(usageType in USAGE_NAME_LABEL)) return null;
  const type = usageType as ConditionUsageType;
  const rule = conditionNameFor({ workTitle, usageType: type, partName, sublicenseKind });
  if (!rule) return null;
  // 作品名を外した残りで語を見る（作品名に「電子」などが入っていても取り違えない）。
  const cur = current.trim();
  const rest = squash(cur).startsWith(squash(workTitle)) ? cur.slice(cur.length - (squash(cur).length - squash(workTitle).length)) : cur;
  if (!MODEL_WORDS[type].test(rest)) return null;
  const label = rule.slice(rule.lastIndexOf(NAME_SEPARATOR) + 1);
  const at = cur.lastIndexOf(label);
  const tail = at >= 0 ? cur.slice(at + label.length).trim() : "";
  const keep = /^[（(].*[）)]$/.test(tail) ? tail.replace(/^\(/, "（").replace(/\)$/, "）") : "";
  const next = `${rule}${keep}`;
  return next === cur ? null : next;
}

/**
 * 許諾地域・許諾言語を直すときの差し替え（純粋関数）。名前から地域・言語のコードを引き当てる（当たらない語はコード無しで残す。
 * 条件明細の画面と同じ）。送らなかったほうは今のまま（next は null）。
 */
export function matrixScopePlan(
  before: { regions: string[]; languages: string[] }, change: { regions?: string[]; languages?: string[] }
): { next: { regions: ScopeOption[] | null; languages: ScopeOption[] | null };
     after: { regions: string[]; languages: string[] }; changed: boolean } {
  const next = {
    regions: change.regions !== undefined ? parseRegions(change.regions.join("、")) : null,
    languages: change.languages !== undefined ? parseLanguages(change.languages.join("、")) : null
  };
  const after = { regions: next.regions ? next.regions.map((x) => x.name) : before.regions,
                  languages: next.languages ? next.languages.map((x) => x.name) : before.languages };
  const changed = after.regions.join("、") !== before.regions.join("、") || after.languages.join("、") !== before.languages.join("、");
  return { next, after, changed };
}

/**
 * 支払条件を直すときの条件の値（純粋関数）。今と同じなら空。
 * 電子書籍（pub_digital）は集計のしかた（年 1 回・年 2 回・年 4 回）として読める文だけを受け、決済の型も
 * 「期間で決まる・その周期」にそろえる（条件明細の画面の「集計のしかた」と同じ。計算書の回と出版条件書の 05 がこの文を読む）。
 */
export function matrixPaymentTermsPatch(
  usageType: string | null, current: string | null, next: string | null
): { paymentTerms?: string | null; settlementMode?: "term_bound"; settlementCycle?: SettlementCycle } {
  const terms = String(next ?? "").trim() || null;
  const cycle = usageType === "pub_digital" ? readDigitalCycle(terms) : null;
  if (usageType === "pub_digital" && !cycle) {
    throw new DomainError("VALIDATION", "電子書籍の支払条件は、集計のしかた（年 1 回・年 2 回・年 4 回）として読める文にしてください");
  }
  if (terms === (String(current ?? "").trim() || null)) return {};
  return { paymentTerms: terms, ...(cycle ? { settlementMode: "term_bound" as const, settlementCycle: settlementCycleOf(cycle.cycle) } : {}) };
}

/**
 * 版元・再許諾先（対象の許諾先）を替えたときの条件名（純粋関数）。
 * 規則どおりの名前（…｜紙出版 で終わる／うしろが（前の相手）だけ）なら、（相手）を付け替える・外す。
 * 人が目的を書いた名前（…｜再許諾（◯◯／英語版）など）は変えない。
 */
export function nameWithTarget(current: string, usageType: string | null, oldTarget: string | null, newTarget: string | null): string {
  const label = usageType && usageType in USAGE_NAME_LABEL ? USAGE_NAME_LABEL[usageType as ConditionUsageType] : null;
  if (!label) return current;
  const cur = current.trim();
  const tail = (name: string | null) => (name ? `（${name}）` : "");
  // 翻訳版の再許諾は「翻訳版再許諾（紙）」。label は「再許諾（紙）」なので、うしろが label で終わるかで見る。
  const base = oldTarget && cur.endsWith(`${label}${tail(oldTarget)}`) ? cur.slice(0, cur.length - tail(oldTarget).length)
    : cur.endsWith(label) ? cur : null;
  return base === null ? current : `${base}${tail(newTarget)}`;
}

/** 取り分の合計が 100% か・同じ相手が重なっていないか。画面と同じ確かめ。 */
export function shareProblem(shares: Array<{ partyId: number; sharePpm: number }>): string | null {
  if (!shares.length) return null;
  if (shares.some((s) => !(s.sharePpm > 0))) return "取り分は 0 より大きくしてください";
  if (new Set(shares.map((s) => s.partyId)).size !== shares.length) return "同じ共著者が 2 回入っています";
  const total = shares.reduce((n, s) => n + s.sharePpm, 0);
  if (total !== 1_000_000) return `取り分の合計が 100% になっていません（${(total / 10_000).toFixed(2).replace(/\.?0+$/, "")}%）`;
  return null;
}

export class WorkMatrixService {
  constructor(private readonly database: Transactable) {}

  /** 作品を探す。作品名・作品コード、または著者名（条件の相手先・取り分の相手）。 */
  async search(q: string, limit = 60): Promise<MatrixSearchHit[]> {
    const word = q.trim();
    if (!word) return [];
    const like = `%${word.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    const r = await this.database.query(
      `WITH authors AS (
         SELECT c.work_id, p.name FROM conditions c JOIN parties p ON p.id = c.counterparty_id
          WHERE c.work_id IS NOT NULL AND c.kind = 'license' AND c.status IN ('active', 'scheduled')
         UNION
         SELECT c.work_id, p.name FROM condition_shares s JOIN conditions c ON c.id = s.condition_id
           JOIN parties p ON p.id = s.party_id
          WHERE c.work_id IS NOT NULL AND c.status IN ('active', 'scheduled')
       )
       SELECT w.id, w.work_code, w.title,
              COALESCE((SELECT array_agg(DISTINCT a.name ORDER BY a.name) FROM authors a WHERE a.work_id = w.id), '{}') AS authors,
              (SELECT count(*)::int FROM conditions c WHERE c.work_id = w.id AND c.kind = 'license'
                  AND c.status IN ('active', 'scheduled')) AS condition_count
         FROM works w
        WHERE w.status <> 'archived'
          AND (w.title ILIKE $1 OR COALESCE(w.work_code, '') ILIKE $1
               OR EXISTS (SELECT 1 FROM authors a WHERE a.work_id = w.id AND a.name ILIKE $1))
        ORDER BY w.work_code NULLS LAST, w.id
        LIMIT $2`, [like, limit]);
    return (r.rows as any[]).map((x) => ({
      id: Number(x.id), workCode: str(x.work_code), title: String(x.title),
      authors: (x.authors as string[] | null) ?? [], conditionCount: Number(x.condition_count ?? 0)
    }));
  }

  /**
   * 重複の候補：置いた作品と題名（比べる形。works/dedupe.ts）が同じ作品。統合済み・終了した作品は出さない。
   * 置いた作品どうしの重複も、置いていない作品との重複も出す。2 点以上の組だけ。
   */
  async duplicates(workIds: number[]): Promise<DupGroup[]> {
    const ids = [...new Set(workIds.map(Number))].filter((n) => n > 0);
    if (!ids.length) return [];
    const placed = (await this.database.query(
      "SELECT id, title FROM works WHERE id = ANY($1::bigint[])", [ids])).rows as Array<{ id: number; title: string }>;
    const keys = [...new Set(placed.map((w) => titleKey(w.title)).filter(Boolean))];
    if (!keys.length) return [];
    const r = await this.database.query(
      `SELECT w.id, w.work_code, w.title, ${titleKeySql("w.title")} AS k,
              (SELECT count(*)::int FROM conditions c WHERE c.work_id = w.id AND c.kind = 'license'
                  AND c.status IN ('active', 'scheduled')) AS condition_count
         FROM works w
        WHERE w.status <> 'archived' AND w.merged_into_id IS NULL
          AND ${titleKeySql("w.title")} = ANY($1::text[])
        ORDER BY w.id`, [keys]);
    const groups = new Map<string, DupGroup>();
    for (const x of r.rows as any[]) {
      const g = groups.get(String(x.k)) ?? { key: String(x.k), works: [] };
      g.works.push({ id: Number(x.id), workCode: str(x.work_code), title: String(x.title),
                     conditionCount: Number(x.condition_count ?? 0), placed: ids.includes(Number(x.id)) });
      groups.set(String(x.k), g);
    }
    return [...groups.values()].filter((g) => g.works.length > 1);
  }

  /** 置いた作品の表。並びは渡した順。 */
  async load(workIds: number[]): Promise<MatrixWork[]> {
    const ids = [...new Set(workIds.map(Number))].filter((n) => n > 0);
    if (!ids.length) return [];
    return loadMatrix(this.database, ids);
  }

  /**
   * 条件明細（id で指定）の表の行。文書の作成画面（対象著作物を表で直す）が、文書に載せた条件の料率・取り分を
   * 出して直すのに使う。今の版・予約の版のライセンスの条件だけ（それ以外の id は返さない）。
   */
  async conditions(conditionIds: number[]): Promise<MatrixCondition[]> {
    const ids = [...new Set(conditionIds.map(Number))].filter((n) => n > 0);
    if (!ids.length) return [];
    const works = (await this.database.query(
      "SELECT DISTINCT work_id FROM conditions WHERE id = ANY($1::bigint[]) AND work_id IS NOT NULL", [ids])).rows as any[];
    const all = await loadMatrix(this.database, works.map((w) => Number(w.work_id)));
    const want = new Set(ids);
    return all.flatMap((w) => w.conditions).filter((c) => want.has(c.id));
  }

  /** まとめて当てる。dryRun は同じ処理を流して取り消す（試算）。 */
  async apply(input: MatrixApplyInput, actor: string, options: { dryRun?: boolean } = {}): Promise<MatrixApplyResult> {
    const reason = String(input.reason ?? "").trim();
    if (!options.dryRun && !reason) throw new DomainError("VALIDATION", "変更理由を入れてください");
    const adds = input.adds ?? [];
    const removes = input.removes ?? [];
    if (!input.conditions.length && !input.works.length && !adds.length && !removes.length) {
      throw new DomainError("VALIDATION", "直したところがありません");
    }
    const removing = new Set(removes.map((r) => Number(r.id)));
    if (input.conditions.some((c) => removing.has(Number(c.id)))) {
      throw new DomainError("VALIDATION", "消す条件を同時に直すことはできません（消すか直すかのどちらか）");
    }
    if (input.effectiveFrom && !/^\d{4}-\d{2}-\d{2}$/.test(input.effectiveFrom)) throw new DomainError("VALIDATION", "適用日の形が違います");
    if (input.creditFrom && !/^\d{4}-\d{2}-\d{2}$/.test(input.creditFrom)) throw new DomainError("VALIDATION", "クレジットの適用開始日の形が違います");

    const client = await this.database.connect();
    let committed = false;
    try {
      await client.query("BEGIN");
      const pinned = new PinnedDatabase(client);
      const writes = new ConditionWriteService(pinned);
      const today = dateStr((await client.query("SELECT current_date AS d")).rows[0]?.d) as string;
      const items: MatrixItemResult[] = [];

      for (const w of input.works) {
        items.push(await this.applyWork(pinned, w, input.creditFrom || today, reason || "（試算）", actor));
      }
      for (const c of input.conditions) {
        items.push(await this.applyCondition(pinned, writes, c, input, reason || "（試算）", actor));
      }
      for (const r of removes) items.push(await this.removeCondition(pinned, writes, Number(r.id), reason || "（試算）", actor));
      for (const a of adds) items.push(await this.addCondition(pinned, writes, a, actor));
      const ok = items.every((i) => i.ok);
      if (ok && !options.dryRun) {
        await recordAudit(client, {
          actor, action: "work.matrix_apply", targetType: "work", targetId: input.works[0]?.id ?? 0,
          detail: { reason, mode: input.mode, effectiveFrom: input.effectiveFrom, creditFrom: input.creditFrom,
                    conditions: input.conditions.map((c) => c.id), works: input.works.map((w) => w.id),
                    added: items.filter((i) => i.target === "add").map((i) => i.id), removed: removes.map((r) => r.id),
                    revised: items.filter((i) => i.revisedTo).map((i) => ({ from: i.id, to: i.revisedTo!.id })) }
        });
        await client.query("COMMIT");
        committed = true;
      }
      return { applied: committed, items };
    } catch (error) {
      throw translate(error);
    } finally {
      if (!committed) { try { await client.query("ROLLBACK"); } catch { /* 握る */ } }
      client.release();
    }
  }

  /** 条件を消す（無効化）。実績・文書・支払は残る（条件明細の画面から無効化を取り消せる）。 */
  private async removeCondition(db: PinnedDatabase, writes: ConditionWriteService, id: number, reason: string, actor: string): Promise<MatrixItemResult> {
    const head = (await db.query(
      `SELECT c.id, c.condition_no, c.name, c.status,
              EXISTS (SELECT 1 FROM condition_events e WHERE e.condition_id = c.id AND e.status = 'active') AS has_events,
              EXISTS (SELECT 1 FROM document_conditions dc JOIN documents d ON d.id = dc.document_id
                       WHERE dc.condition_id = c.id AND d.status IN ('issued', 'superseded')) AS has_document
         FROM conditions c WHERE c.id = $1`, [id])).rows[0] as any;
    const label = head ? `${head.condition_no ?? `#${id}`} ${head.name}` : `条件 #${id}`;
    const result: MatrixItemResult = { target: "remove", id, label, what: ["削除（無効化）"], ok: true, message: null, revisedTo: null };
    try {
      if (!head) throw new DomainError("NOT_FOUND", `条件 ${id} が見つかりません`);
      await writes.void(id, `まとめて直すで削除：${reason}`, actor);
      if (head.has_events || head.has_document) {
        result.message = `${[head.has_events ? "実績" : "", head.has_document ? "決定した文書" : ""].filter(Boolean).join("・")}があります。無効にしても残ります`;
      }
    } catch (error) {
      result.ok = false; result.message = (translate(error) as Error).message;
    }
    return result;
  }

  /** 条件を足す。名前は空なら規則（作品名｜取引モデル（相手））。計算方式は 定額 → 卸単価 → 料率 の順で決める。 */
  private async addCondition(db: PinnedDatabase, writes: ConditionWriteService, a: MatrixConditionAdd, actor: string): Promise<MatrixItemResult> {
    const head = (await db.query(
      `SELECT w.title, (SELECT name FROM parties WHERE id = $2) AS party FROM works w WHERE w.id = $1`, [a.workId, a.counterpartyId])).rows[0] as any;
    const result: MatrixItemResult = { target: "add", id: 0, key: a.key, label: "", what: ["追加"], ok: true, message: null, revisedTo: null };
    try {
      if (!head) throw new DomainError("NOT_FOUND", `作品 ${a.workId} が見つかりません`);
      if (!head.party) throw new DomainError("NOT_FOUND", `相手先（取引先 ${a.counterpartyId}）が見つかりません`);
      { const exclusive = pubExclusivityProblem({ direction: a.direction, kind: "license", usageType: a.usageType, exclusivity: a.exclusivity });
        if (exclusive) throw new DomainError("VALIDATION", exclusive); }
      const pricingModel = a.flatAmount ? "fixed" : a.unitAmount ? "unit_rate" : "revenue_rate";
      if (pricingModel === "revenue_rate" && !(Number(a.ratePpm) > 0)) throw new DomainError("VALIDATION", "料率を入れてください（定額・卸単価なら、その額）");
      const media = a.direction === "out" && a.usageType === "sublicense" && a.media ? a.media : null;
      const mediaLabel = media === "digital" ? "電子" : media === "print" ? "紙" : "";
      const name = String(a.name ?? "").trim() || (a.direction === "out"
        ? `${head.title}${NAME_SEPARATOR}${media ? `出版の許諾（${mediaLabel}）` : USAGE_NAME_LABEL[a.usageType]}（${head.party}）`
        : "");
      const made = await writes.create({
        name, direction: a.direction, kind: "license", counterpartyId: a.counterpartyId, workId: a.workId,
        ...(a.direction === "in" && a.targetPartyId ? { targetPartyId: a.targetPartyId } : {}),
        usageType: a.usageType, pricingModel,
        ratePpm: pricingModel === "revenue_rate" ? a.ratePpm ?? null : null,
        flatAmount: pricingModel === "fixed" ? a.flatAmount ?? null : null,
        unitAmount: pricingModel === "unit_rate" ? a.unitAmount ?? null : null,
        priceBasis: a.priceBasis ?? null,
        termStart: a.termStart ?? null, termEnd: a.termEnd ?? null, autoRenew: a.autoRenew ?? null,
        exclusivity: a.exclusivity ?? null,
        ...(media ? { scopes: [{ scopeType: "media", label: mediaLabel, code: media }] } : {})
      } as Parameters<ConditionWriteService["create"]>[0], actor);
      result.id = made.id;
      const got = (await db.query("SELECT condition_no, name FROM conditions WHERE id = $1", [made.id])).rows[0] as any;
      result.label = `${got?.condition_no ?? "（新規）"} ${got?.name ?? name}`;
    } catch (error) {
      result.ok = false; result.label = `${head?.title ?? `作品 #${a.workId}`}に足す条件`;
      result.message = (translate(error) as Error).message;
    }
    return result;
  }

  /** 作品 1 点：著作権表示・共著者表記を、クレジット表記の履歴に足す。 */
  private async applyWork(db: PinnedDatabase, w: MatrixWorkChange, on: string, reason: string, actor: string): Promise<MatrixItemResult> {
    const head = (await db.query(
      "SELECT id, title, work_code, copyright_notice, third_party_rights FROM works WHERE id = $1", [w.id])).rows[0] as any;
    const label = head ? `${head.title}${head.work_code ? `（${head.work_code}）` : ""}` : `作品 #${w.id}`;
    const what: string[] = [];
    if (w.copyrightNotice !== undefined) what.push("著作権表示");
    if (w.thirdPartyRights !== undefined) what.push("共著者表記");
    const result: MatrixItemResult = { target: "work", id: w.id, label, what, ok: true, message: null, revisedTo: null };
    try {
      if (!head) throw new DomainError("NOT_FOUND", `作品 ${w.id} が見つかりません`);
      // 片方だけ直したときは、もう片方は今の値のまま行に写す（行は表記の組で持つ）。
      const notice = w.copyrightNotice !== undefined ? w.copyrightNotice : str(head.copyright_notice);
      const third = w.thirdPartyRights !== undefined ? w.thirdPartyRights : str(head.third_party_rights);
      if (!String(notice ?? "").trim()) {
        throw new DomainError("VALIDATION", "著作権表示が空です。クレジット表記は著作権表示と組で持つので、著作権表示も入れてください");
      }
      await savepoint(db, async () => {
        await upsertCredit(db, w.id, {
          effectiveFrom: on, copyrightNotice: String(notice ?? ""), thirdPartyRights: str(third), note: reason
        }, actor);
        await recordAudit(db, {
          actor, action: "work.matrix_credit", targetType: "work", targetId: w.id,
          detail: { reason, effectiveFrom: on, from: { copyrightNotice: str(head.copyright_notice), thirdPartyRights: str(head.third_party_rights) },
                    to: { copyrightNotice: notice, thirdPartyRights: third } }
        });
      });
    } catch (error) { result.ok = false; result.message = (error as Error).message; }
    return result;
  }

  /** 条件明細 1 本：名前 → 料率 → 取り分の順に当てる。 */
  private async applyCondition(
    db: PinnedDatabase, writes: ConditionWriteService, c: MatrixConditionChange, input: MatrixApplyInput, reason: string, actor: string
  ): Promise<MatrixItemResult> {
    const head = (await db.query(
      `SELECT c.id, c.condition_no, c.name, c.status, c.rate_ppm, c.pricing_model, c.distribution,
              c.flat_amount, c.unit_amount, c.mg_amount, c.ag_amount, c.term_start, c.term_end, c.exclusivity, c.auto_renew,
              c.renew_months, c.payment_terms, c.direction, c.kind, c.usage_type, c.work_id, c.work_part_id, c.counterparty_id, c.target_party_id,
              (to_jsonb(c) ->> 'publisher_sublicense') AS publisher_sublicense, to_jsonb(c) ->> 'publisher_sublicensee' AS publisher_sublicensee,
              (SELECT tp.name FROM parties tp WHERE tp.id = c.target_party_id) AS target_party_name
         FROM conditions c WHERE c.id = $1`, [c.id])).rows[0] as any;
    const label = head ? `${head.condition_no ?? `#${c.id}`} ${head.name}` : `条件 #${c.id}`;
    const what: string[] = [];
    if (c.name !== undefined) what.push("取引モデル名");
    if (c.ratePpm !== undefined) what.push("料率");
    if (c.unitAmount !== undefined) what.push("卸単価");
    if (c.flatAmount !== undefined) what.push("定額");
    if (c.mgAmount !== undefined || c.agAmount !== undefined) what.push("MG・AG");
    if (c.termStart !== undefined || c.termEnd !== undefined) what.push("期間");
    if (c.exclusivity !== undefined) what.push("独占性");
    if (c.regions !== undefined || c.languages !== undefined) what.push("地域・言語");
    if (c.paymentTerms !== undefined) what.push(head?.usage_type === "pub_digital" ? "集計のしかた（支払条件）" : "支払条件");
    if (c.shares !== undefined) what.push("取り分");
    if (c.distribution !== undefined) what.push("分配方法");
    if (c.targetPartyId !== undefined) what.push(head?.usage_type === "pub_print" || head?.usage_type === "pub_digital" ? "版元" : "対象の許諾先");
    if (c.autoRenew !== undefined || c.renewMonths !== undefined) what.push("自動更新");
    if (c.publisherSublicense !== undefined || c.publisherSublicensee !== undefined) what.push("版元からの再許諾");
    const result: MatrixItemResult = { target: "condition", id: c.id, label, what, ok: true, message: null, revisedTo: null };
    try {
      if (!head) throw new DomainError("NOT_FOUND", `条件 ${c.id} が見つかりません`);
      if (head.status !== "active" && head.status !== "scheduled") {
        throw new DomainError("CONFLICT", "今の版ではありません（差し替え済み・無効）。表を読み直してください");
      }
      if (c.shares) {
        const bad = shareProblem(c.shares);
        if (bad) throw new DomainError("VALIDATION", bad);
      }
      if (c.ratePpm !== undefined && head.pricing_model !== "revenue_rate") {
        throw new DomainError("VALIDATION", "料率で計算する条件ではありません");
      }
      if (c.unitAmount !== undefined && head.pricing_model !== "unit_rate") {
        throw new DomainError("VALIDATION", "単価で計算する条件ではありません");
      }
      if (c.flatAmount !== undefined && head.pricing_model !== "fixed") {
        throw new DomainError("VALIDATION", "定額の条件ではありません");
      }
      for (const [k, v] of [["卸単価", c.unitAmount], ["定額", c.flatAmount], ["MG", c.mgAmount], ["AG", c.agAmount]] as const) {
        if (v !== undefined && v !== null && !(Number.isInteger(v) && v >= 0)) throw new DomainError("VALIDATION", `${k}は 0 以上の整数（最小通貨単位）で入れてください`);
      }
      // 自動更新の条件は終了日（当初の満了日）を書き換えない。書き換えると更新回数が 0 回に戻る（#482 と同じ理由）。
      if (c.termEnd !== undefined && head.auto_renew === true && c.termEnd !== dateStr(head.term_end)) {
        throw new DomainError("VALIDATION", "自動更新の条件は、終了日を表では直せません（更新回数が 0 回に戻るため）。期間を延ばすのは「契約期間を更新」で");
      }
      {
        const start = c.termStart !== undefined ? c.termStart : dateStr(head.term_start);
        const end = c.termEnd !== undefined ? c.termEnd : dateStr(head.term_end);
        if (start && end && end < start) throw new DomainError("VALIDATION", `期間の終了（${end}）が開始（${start}）より前です`);
      }
      // 自動更新は終了日が要る（終了日が来るたびに更新したことにする）。
      const renewOn = c.autoRenew !== undefined ? c.autoRenew : head.auto_renew === true;
      const endAfter = c.termEnd !== undefined ? c.termEnd : dateStr(head.term_end);
      if ((c.autoRenew === true || (c.renewMonths != null && renewOn)) && !endAfter) {
        throw new DomainError("VALIDATION", "自動更新にするには、期間の終了日が要ります（終了日が来るたびに更新します）。先に期間を入れてください");
      }
      // 出版の条件は独占区分が要る（空のままでは保存しない。同じ変更で独占区分を入れれば通る）。
      {
        const exclusive = pubExclusivityProblem({ direction: head.direction, kind: head.kind, usageType: head.usage_type,
          exclusivity: c.exclusivity !== undefined ? c.exclusivity : head.exclusivity });
        if (exclusive) throw new DomainError("VALIDATION", exclusive);
      }
      // 電子書籍の支払条件は集計のしかたとして読める文だけ（計算書の回・出版条件書の 05 がこの文を読む）。
      const payPatch = c.paymentTerms !== undefined ? matrixPaymentTermsPatch(str(head.usage_type), str(head.payment_terms), c.paymentTerms) : {};
      const pubIn = head.direction === "in" && head.kind === "license" && (head.usage_type === "pub_print" || head.usage_type === "pub_digital");
      if ((c.publisherSublicense !== undefined || c.publisherSublicensee !== undefined) && !pubIn) {
        throw new DomainError("VALIDATION", "版元からの再許諾は、出版（紙・電子）の作者の条件だけに付けられます");
      }
      await savepoint(db, async () => {
        // 1. 名前はその場で（版を立てない。支払があっても直せる）。改訂する前に直すので、新しい版にも写る。
        if (c.name !== undefined) {
          const name = c.name.trim();
          if (!name) throw new DomainError("VALIDATION", "取引モデル名が空です");
          await db.query("UPDATE conditions SET name = $2, updated_at = now() WHERE id = $1", [c.id, name]);
          await recordAudit(db, {
            actor, action: "condition.rename", targetType: "condition", targetId: c.id,
            detail: { from: head.name, to: name, reason, via: "matrix" }
          });
        }
        // 1b. 版元・再許諾先（対象の許諾先）もその場で（金額に関わらない。改訂する前に直すので、新しい版にも写る）。
        const oldTarget = head.target_party_id === null || head.target_party_id === undefined ? null : Number(head.target_party_id);
        if (c.targetPartyId !== undefined && c.targetPartyId !== oldTarget) {
          if (head.direction !== "in" || head.kind !== "license" || !takesTargetParty(head.usage_type)) {
            throw new DomainError("VALIDATION", "版元・対象の許諾先を持てるのは、取得（IN）の出版・再許諾・他社販売の条件だけです");
          }
          let newName: string | null = null;
          if (c.targetPartyId !== null) {
            const tp = (await db.query("SELECT name, merged_into_id FROM parties WHERE id = $1", [c.targetPartyId])).rows[0] as any;
            if (!tp) throw new DomainError("NOT_FOUND", `取引先 ${c.targetPartyId} が見つかりません`);
            if (tp.merged_into_id != null) throw new DomainError("VALIDATION", `${tp.name} は名寄せ済みの取引先です。名寄せ先を選んでください`);
            if (Number(c.targetPartyId) === Number(head.counterparty_id)) throw new DomainError("VALIDATION", "相手先（作者）と同じ取引先は選べません");
            newName = String(tp.name);
          }
          // 同じ作品・同じ作者・同じ利用形態で、その相手向け（外すなら一律）の生きた条件がもうあれば止める（どちらの料率か決められない）。
          const dup = (await db.query(
            `SELECT x.condition_no FROM conditions x
              WHERE x.id <> $1 AND x.work_id IS NOT DISTINCT FROM $2 AND x.counterparty_id = $3 AND x.direction = 'in' AND x.kind = 'license'
                AND x.usage_type IS NOT DISTINCT FROM $4 AND x.work_part_id IS NOT DISTINCT FROM $5 AND x.target_party_id IS NOT DISTINCT FROM $6
                AND x.status IN ('active', 'scheduled', 'draft')
                AND COALESCE(x.series_id, x.id) <> (SELECT COALESCE(s.series_id, s.id) FROM conditions s WHERE s.id = $1) LIMIT 1`,
            [c.id, head.work_id, head.counterparty_id, head.usage_type, head.work_part_id, c.targetPartyId])).rows[0] as any;
          if (dup) {
            throw new DomainError("CONFLICT", `${newName ? `${newName} 向けの` : "相手を決めていない（一律の）"}条件がもうあります（${dup.condition_no ?? "番号なし"}）。そちらを使うか、どちらかを削除してください`);
          }
          // 名前を同じ変更で直していなければ、規則どおりの名前の「（相手）」を付け替える。
          const nameNow = c.name !== undefined ? c.name.trim() : String(head.name ?? "");
          const renamed = c.name !== undefined ? nameNow : nameWithTarget(nameNow, str(head.usage_type), str(head.target_party_name), newName);
          await db.query("UPDATE conditions SET target_party_id = $2, name = $3, updated_at = now() WHERE id = $1", [c.id, c.targetPartyId, renamed]);
          await recordAudit(db, {
            actor, action: "condition.update", targetType: "condition", targetId: c.id,
            detail: { patch: { targetPartyId: c.targetPartyId, ...(renamed !== nameNow ? { name: renamed } : {}) },
                      from: { targetPartyId: oldTarget, ...(renamed !== nameNow ? { name: nameNow } : {}) }, mode: "in_place", reason, via: "matrix" }
          });
        }
        // 2. 料率・取り分。
        let target = c.id;
        // 分配方法は取り分と組（condition_shares と conditions.distribution を一緒に書く）。
        const touchesShares = c.shares !== undefined || c.distribution !== undefined;
        // 条件の値（料率・卸単価・定額・MG・AG・期間・独占性）のうち、今と違うものだけ。
        const econ: Parameters<ConditionWriteService["updateEconomics"]>[1] = {};
        if (c.ratePpm !== undefined && c.ratePpm !== int(head.rate_ppm)) econ.ratePpm = c.ratePpm;
        if (c.unitAmount !== undefined && c.unitAmount !== int(head.unit_amount)) econ.unitAmount = c.unitAmount;
        if (c.flatAmount !== undefined && c.flatAmount !== int(head.flat_amount)) econ.flatAmount = c.flatAmount;
        if (c.mgAmount !== undefined && c.mgAmount !== int(head.mg_amount)) econ.mgAmount = c.mgAmount;
        if (c.agAmount !== undefined && c.agAmount !== int(head.ag_amount)) econ.agAmount = c.agAmount;
        if (c.termStart !== undefined && c.termStart !== dateStr(head.term_start)) econ.termStart = c.termStart;
        if (c.termEnd !== undefined && c.termEnd !== dateStr(head.term_end)) econ.termEnd = c.termEnd;
        if (c.exclusivity !== undefined && c.exclusivity !== (str(head.exclusivity) ?? null)) econ.exclusivity = c.exclusivity;
        Object.assign(econ, payPatch);
        const changesEcon = Object.keys(econ).length > 0;
        if (changesEcon || touchesShares || c.ratePpm !== undefined) {
          // 取り分だけでも、改訂なら版を立てる（料率は今の値のまま渡す。updateEconomics が版の要否を決める）。
          const ratePpm = c.ratePpm !== undefined ? c.ratePpm : int(head.rate_ppm);
          const changesRate = changesEcon;
          if (input.mode === "correct") {
            if (changesEcon) await writes.updateEconomics(c.id, econ, actor, null, { inPlace: true });
            // 取り分の訂正も、料率と同じく支払が立っていれば断る（払った額の分け方の根拠が書き換わる）。
            if (touchesShares && await hasPayment(db, c.id)) {
              throw new DomainError("CONFLICT", "支払が立っているので取り分を訂正できません。「改訂」で適用日から直してください");
            }
          } else if (changesRate || touchesShares) {
            const r = await writes.updateEconomics(c.id, changesEcon ? econ : { ratePpm }, actor, input.effectiveFrom || null);
            if (r.revisedTo) target = r.revisedTo;
          }
          if (touchesShares) {
            // 取り分を直していなければ今の取り分のまま、分配方法だけを替える。
            const shares = c.shares ?? ((await db.query(
              `SELECT party_id, share_ppm, note, COALESCE((to_jsonb(s) ->> 'via_counterparty')::boolean, false) AS via
                 FROM condition_shares s WHERE condition_id = $1 ORDER BY sort_order, id`, [c.id])).rows as any[])
              .map((s) => ({ partyId: Number(s.party_id), sharePpm: Number(s.share_ppm), note: str(s.note), viaCounterparty: s.via === true }));
            if (c.distribution !== undefined && !shares.length) {
              throw new DomainError("VALIDATION", "取り分の無い条件には分配方法を付けられません（相手先に全額）。先に共著者と取り分を入れてください");
            }
            const distribution = c.distribution ?? ((str(head.distribution) as "direct" | "representative" | null) ?? null);
            await writes.replaceShares(target, shares.map((s) => ({ partyId: s.partyId, sharePpm: s.sharePpm, note: s.note ?? null,
                                                                     viaCounterparty: s.viaCounterparty === true })),
                                       actor, shares.length ? distribution : null);
          }
          await recordAudit(db, {
            actor, action: "condition.matrix_update", targetType: "condition", targetId: c.id,
            detail: { reason, mode: input.mode, effectiveFrom: input.effectiveFrom, ratePpm: c.ratePpm ?? null, economics: econ,
                      shares: c.shares ?? null, distribution: c.distribution ?? null, revisedTo: target !== c.id ? target : null }
          });
        }
        // 2b. 版元からの再許諾の印と再許諾先（241）。金額に関わらないので、その場で直す（同じ変更で改訂の新しい版ができていれば、その版）。
        const nowOn = head.publisher_sublicense === "true" || head.publisher_sublicense === true;
        const nowTo = str(head.publisher_sublicensee);
        const nextOn = c.publisherSublicense !== undefined ? c.publisherSublicense : nowOn;
        const nextTo = nextOn ? (c.publisherSublicensee !== undefined ? (String(c.publisherSublicensee ?? "").trim() || null) : nowTo) : null;
        if (nextOn !== nowOn || nextTo !== nowTo) {
          await db.query("UPDATE conditions SET publisher_sublicense = $2, publisher_sublicensee = $3, updated_at = now() WHERE id = $1",
            [target, nextOn, nextTo]);
          await recordAudit(db, {
            actor, action: "condition.update", targetType: "condition", targetId: target,
            detail: { patch: { publisherSublicense: nextOn, publisherSublicensee: nextTo }, from: { publisherSublicense: nowOn, publisherSublicensee: nowTo },
                      mode: "in_place", reason, via: "matrix", ...(target !== c.id ? { revisedFrom: c.id } : {}) }
          });
        }
        // 3. 自動更新・更新の単位。金額に関わらないので、支払があってもその場で直す（改訂で新しい版ができていれば、そちらにも）。
        const renewPatch: Record<string, unknown> = {};
        if (c.autoRenew !== undefined && c.autoRenew !== (head.auto_renew === true)) renewPatch.auto_renew = c.autoRenew;
        if (c.renewMonths !== undefined && c.renewMonths !== (head.renew_months === null || head.renew_months === undefined ? null : Number(head.renew_months))) {
          renewPatch.renew_months = c.renewMonths;
        }
        if (Object.keys(renewPatch).length) {
          const cols = Object.keys(renewPatch);
          // 同じ変更の改訂で新しい版ができていれば、その版を直す（退いた旧版は触らない）。
          await db.query(`UPDATE conditions SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(", ")}, updated_at = now() WHERE id = $1`,
            [target, ...cols.map((k) => renewPatch[k])]);
          await recordAudit(db, {
            actor, action: "condition.update", targetType: "condition", targetId: target,
            detail: { patch: { ...(renewPatch.auto_renew !== undefined ? { autoRenew: renewPatch.auto_renew } : {}),
                               ...(renewPatch.renew_months !== undefined ? { renewMonths: renewPatch.renew_months } : {}) },
                      from: { autoRenew: head.auto_renew === true, renewMonths: head.renew_months ?? null },
                      mode: "in_place", reason, via: "matrix", ...(target !== c.id ? { revisedFrom: c.id } : {}) }
          });
        }
        // 4. 許諾地域・許諾言語。条件明細の画面と同じくその場で差し替える（改訂で新しい版ができていれば、その版）。媒体などは残す。
        if (c.regions !== undefined || c.languages !== undefined) {
          const cur = (await db.query(
            `SELECT scope_type, label FROM condition_scopes WHERE condition_id = $1 AND scope_type IN ('region', 'language')
              ORDER BY sort_order, label`, [target])).rows as Array<{ scope_type: string; label: string }>;
          const before = { regions: cur.filter((x) => x.scope_type === "region").map((x) => x.label),
                           languages: cur.filter((x) => x.scope_type === "language").map((x) => x.label) };
          const { next, after, changed } = matrixScopePlan(before, c);
          if (changed) {
            const base = Number((await db.query("SELECT COALESCE(max(sort_order), -1) + 1 AS n FROM condition_scopes WHERE condition_id = $1", [target])).rows[0]?.n ?? 0);
            let order = base;
            for (const [type, list] of [["region", next.regions], ["language", next.languages]] as const) {
              if (!list) continue;
              await db.query("DELETE FROM condition_scopes WHERE condition_id = $1 AND scope_type = $2", [target, type]);
              for (const x of list) {
                await db.query(
                  `INSERT INTO condition_scopes (condition_id, scope_type, label, code, sort_order) VALUES ($1, $2, $3, $4, $5)
                   ON CONFLICT (condition_id, scope_type, label) DO NOTHING`, [target, type, x.name, x.code || null, order++]);
              }
            }
            await recordAudit(db, {
              actor, action: "condition.replace_scopes", targetType: "condition", targetId: target,
              detail: { from: before, to: after, mode: "in_place", reason, via: "matrix", ...(target !== c.id ? { revisedFrom: c.id } : {}) }
            });
          }
        }
        if (target !== c.id) {
          const v = (await db.query("SELECT id, condition_no, effective_from, status FROM conditions WHERE id = $1", [target])).rows[0] as any;
          result.revisedTo = { id: target, conditionNo: str(v?.condition_no), effectiveFrom: dateStr(v?.effective_from), status: String(v?.status ?? "") };
        }
      });
    } catch (error) { result.ok = false; result.message = (error as Error).message; }
    return result;
  }
}

async function hasPayment(db: Queryable, id: number): Promise<boolean> {
  const r = await db.query(
    `SELECT EXISTS (SELECT 1 FROM payment_allocations al JOIN payments y ON y.id = al.payment_id
                     WHERE y.status <> 'canceled'
                       AND al.condition_id IN (SELECT x.id FROM conditions x, conditions c
                                                WHERE c.id = $1 AND COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id))) AS paid`, [id]);
  return (r.rows[0] as { paid?: boolean } | undefined)?.paid === true;
}

/** 1 項目ぶんを SAVEPOINT で包む。断られた項目の書きかけだけを戻し、ほかの項目の試算を続ける。 */
async function savepoint(db: PinnedDatabase, work: () => Promise<void>): Promise<void> {
  const conn = await db.connect();
  await conn.query("BEGIN");
  try { await work(); await conn.query("COMMIT"); }
  catch (error) { await conn.query("ROLLBACK"); throw error; }
}

async function loadMatrix(db: Queryable, ids: number[]): Promise<MatrixWork[]> {
  try {
    const works = (await db.query(
      `SELECT w.id, w.work_code, w.title, w.copyright_notice, w.third_party_rights,
              (SELECT row_to_json(x) FROM (
                 SELECT effective_from, copyright_notice, third_party_rights FROM work_credits
                  WHERE work_id = w.id AND effective_from > current_date ORDER BY effective_from LIMIT 1) x) AS pending
         FROM works w WHERE w.id = ANY($1::bigint[])`, [ids])).rows as any[];
    const conds = (await db.query(
      `SELECT c.id, c.condition_no, c.name, c.work_id, c.direction, c.kind, c.usage_type, c.pricing_model, c.rate_ppm,
              c.flat_amount, c.price_basis, c.currency, c.status, c.effective_from, c.term_start, c.term_end,
              c.unit_amount, c.mg_amount, c.ag_amount, c.exclusivity, c.auto_renew, c.renew_months, c.payment_terms,
              (to_jsonb(c) ->> 'publisher_sublicense') AS publisher_sublicense, to_jsonb(c) ->> 'publisher_sublicensee' AS publisher_sublicensee,
              c.counterparty_id, p.name AS counterparty_name, c.distribution, c.sublicense_kind, wp.name AS part_name,
              c.target_party_id, (SELECT tp.name FROM parties tp WHERE tp.id = c.target_party_id) AS target_party_name,
              (SELECT array_agg(sc.label ORDER BY sc.sort_order, sc.label) FROM condition_scopes sc
                WHERE sc.condition_id = c.id AND sc.scope_type = 'region') AS regions,
              (SELECT array_agg(sc.label ORDER BY sc.sort_order, sc.label) FROM condition_scopes sc
                WHERE sc.condition_id = c.id AND sc.scope_type = 'language') AS languages,
              EXISTS (SELECT 1 FROM document_conditions dc JOIN documents d ON d.id = dc.document_id
                       WHERE dc.condition_id = c.id AND d.status IN ('issued', 'superseded')) AS has_document,
              EXISTS (SELECT 1 FROM condition_events e WHERE e.condition_id = c.id AND e.status = 'active') AS has_events,
              EXISTS (SELECT 1 FROM payment_allocations al JOIN payments y ON y.id = al.payment_id
                       WHERE y.status <> 'canceled'
                         AND al.condition_id IN (SELECT x.id FROM conditions x WHERE COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id))) AS has_payment
         FROM conditions c
         LEFT JOIN parties p ON p.id = c.counterparty_id
         LEFT JOIN work_parts wp ON wp.id = c.work_part_id
        WHERE c.work_id = ANY($1::bigint[]) AND c.kind = 'license' AND c.status IN ('active', 'scheduled')
        ORDER BY c.work_id, c.direction, c.usage_type NULLS LAST, c.condition_no NULLS LAST, c.id`, [ids])).rows as any[];
    const shares = conds.length ? (await db.query(
      `SELECT s.condition_id, s.party_id, p.name, s.share_ppm, s.note,
              COALESCE((to_jsonb(s) ->> 'via_counterparty')::boolean, false) AS via
         FROM condition_shares s JOIN parties p ON p.id = s.party_id
        WHERE s.condition_id = ANY($1::bigint[]) ORDER BY s.condition_id, s.sort_order, s.id`,
      [conds.map((c) => Number(c.id))])).rows as any[] : [];
    // 出版の流れ：刊行物と、出版の再許諾（OUT）の媒体。
    const editions = await editionsOfWorks(db, ids);
    const pubOuts = await publicationOuts(db, ids);
    const byWork = new Map(works.map((w) => [Number(w.id), w]));
    return ids.filter((id) => byWork.has(id)).map((id) => {
      const w = byWork.get(id)!;
      const title = String(w.title ?? "");
      const pending = w.pending as Record<string, any> | null;
      return {
        id, workCode: str(w.work_code), title,
        copyrightNotice: str(w.copyright_notice), thirdPartyRights: str(w.third_party_rights),
        pendingCredit: pending ? { effectiveFrom: String(pending.effective_from), copyrightNotice: String(pending.copyright_notice ?? ""),
                                   thirdPartyRights: str(pending.third_party_rights) } : null,
        conditions: conds.filter((c) => Number(c.work_id) === id).map((c) => ({
          id: Number(c.id), conditionNo: str(c.condition_no), name: String(c.name ?? ""), workId: id,
          direction: String(c.direction), kind: String(c.kind), usageType: str(c.usage_type), pricingModel: String(c.pricing_model),
          ratePpm: int(c.rate_ppm), flatAmount: int(c.flat_amount), priceBasis: str(c.price_basis), currency: String(c.currency ?? "JPY"),
          unitAmount: int(c.unit_amount), mgAmount: int(c.mg_amount), agAmount: int(c.ag_amount),
          exclusivity: str(c.exclusivity) === "exclusive" ? "exclusive" : str(c.exclusivity) === "non_exclusive" ? "non_exclusive" : null,
          publisherSublicense: c.publisher_sublicense === "true" || c.publisher_sublicense === true, publisherSublicensee: str(c.publisher_sublicensee),
          autoRenew: c.auto_renew === true, renewMonths: c.renew_months === null || c.renew_months === undefined ? null : Number(c.renew_months),
          paymentTerms: str(c.payment_terms),
          partName: str(c.part_name),
          regions: Array.isArray(c.regions) ? c.regions.map(String) : [],
          languages: Array.isArray(c.languages) ? c.languages.map(String) : [],
          status: String(c.status), effectiveFrom: dateStr(c.effective_from), termStart: dateStr(c.term_start), termEnd: dateStr(c.term_end),
          counterpartyId: int(c.counterparty_id), counterpartyName: str(c.counterparty_name),
          ...(c.target_party_id ? { targetPartyId: int(c.target_party_id), targetPartyName: str(c.target_party_name) } : {}),
          distribution: str(c.distribution),
          shares: shares.filter((s) => Number(s.condition_id) === Number(c.id)).map((s) => ({
            partyId: Number(s.party_id), partyName: String(s.name), sharePpm: Number(s.share_ppm), note: str(s.note),
            ...(s.via === true ? { viaCounterparty: true } : {})
          })),
          hasDocument: c.has_document === true, hasEvents: c.has_events === true, hasPayment: c.has_payment === true,
          suggestedName: matrixSuggestedName(String(c.name ?? ""), title, str(c.usage_type), str(c.part_name),
                                             readSublicenseKind(c.sublicense_kind)),
          ...(pubOuts.has(Number(c.id)) ? { pubMedia: pubOuts.get(Number(c.id))! } : {})
        })),
        editions: editions.filter((e) => e.workId === id).map((e) => ({
          id: e.id, media: e.media, relation: e.relation, publisherPartyId: e.publisherPartyId, publisherName: e.publisherName,
          isbn: e.isbn, cids: e.cids, editionTitle: e.editionTitle, publishedOn: e.publishedOn,
          outConditionId: e.outConditionId, notes: e.notes
        }))
      };
    });
  } catch (error) { throw translate(error); }
}
