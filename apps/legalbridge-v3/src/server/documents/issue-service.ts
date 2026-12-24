import { settledEventWarnings } from "../conditions/settled-line.js";
import { feeAmendmentNumber, isFeeAmendmentTemplate } from "./fee-amendment.js";
import { swapStoreEventConditions } from "../store-events/swap.js";
import { contractTypeMismatch, isRoyaltyStatementKey, SERVICE_COMPLETION_KEY } from "./settlement-docs.js";
import { inTransaction, int, str, type Queryable, type Transactable } from "../core/db.js";
import { correctionToLedger } from "../orders/sync.js";
import { applyWriteBack, type WriteBackResult } from "./write-back.js";
import { isAutoInLieuTerms } from "../conditions/royalty-in-lieu.js";
import { MULTI_TERMS_TEMPLATE_KEY, alignMasterNumber, closeRepaperedAgreements, ensureAgreementForTerms, ensureWorkAgreements } from "../agreements/auto.js";
import { TERMS_IMPORT_KINDS, TERMS_TEMPLATES } from "../conditions/contracts.js";
import { ensureAgreementForOrder } from "../agreements/order-agreement.js";
import { inContractRef } from "../royalty/in-contract.js";
import { DomainError, translate } from "../core/errors.js";
import { recordAudit } from "../core/audit.js";
import { blockingPayments } from "../payments/blocking.js";
import { MatterLinkService } from "../matters/link-service.js";
import { withImpliedVariables, assertComplete, bindVariables, type BindingResult } from "./binding.js";
import { documentWarnings, type Warning } from "./preflight.js";
import { DocumentContextRepository, isCounterpartyOfAll } from "./context-repository.js";
import { DocumentRepository } from "./repository.js";
import { voidSuccessors } from "./void-successors.js";
import { renderDocumentHtml } from "./render.js";
import { inLieuInspectionViolations, withInspectionLines,
  buildTemplateContext, INTL_INSPECTION_KEY, isStatementTemplate, seedLines, suggestionsFor, templateWarnings
} from "./template-context.js";

/** 決定したら条件を税込（海外・内税）にするひな形。 */
const INTL_TAX_INCLUDED_TEMPLATES = new Set(["intl_purchase_order", INTL_INSPECTION_KEY]);
import { resolveAllLegacyVariables } from "./legacy-variables.js";
import { buildCandidates, type Candidate } from "./candidates.js";
import { currentYearInTokyo, formatDocumentNumber, nextSequence, normalizePrefix,
         hideRevisionSuffix, nextRevisionNumber, printedDocumentNumber, showRevisionOf } from "./numbering.js";
import { materializeSettlementRows } from "./settlement-conditions.js";
import { materializeSecondaryUseRows, withSecondaryUseWorks } from "./secondary-use-conditions.js";
import { materializeIntlLicenseRows, recordIntlLicense, withIntlLicenseData } from "./intl-license-store.js";
import { recordInitialList } from "./pub-collected-store.js";
import { requireCollectedWorks } from "./pub-collected.js";
import { applyRefNoMode, loadCounterpartyNos, refNoModeOf, type RefNoMode } from "./cite-no.js";
import { ConditionWriteService } from "../conditions/write-service.js";
import { TAX_ROUNDING_INPUT, taxRoundingOf, type TaxRounding } from "../core/rounding.js";
import { RETIRE_REASON, loadOverlapDocs, retireBlockers } from "./overlap.js";
import { PUB_COAUTHOR_LICENSE_KEY, isPubTermsTemplate, prevTitlesOf, type TitleNumbering } from "./pub-terms.js";
import { MERGE_REASON, isMergeableTemplate } from "./merge-docs.js";

/** 手入力に控えた文書の id の並び（正の整数だけ・重複なし・多くて 50）。 */
export const idList = (v: unknown): number[] =>
  [...new Set((Array.isArray(v) ? v : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 50);
import { loadReleaseDetails } from "../royalty/release-reports.js";
import { attachLumpInstallments } from "../conditions/pub-lump-service.js";

/**
 * 出版の条件書の訂正版：訂正元の一覧の行（番号）を文脈に入れる（pub-terms.ts の numberTitles が番号を引き継ぐ）。
 * 訂正元は焼き付いた titles（無ければ手入力の一覧の並び）。条件書でない・訂正版でないときは文脈のまま。
 */
export async function withPreviousTitles<T extends object>(db: Queryable, templateKey: string, supersedesId: number | null, context: T): Promise<T> {
  if (!supersedesId || !isPubTermsTemplate(templateKey)) return context;
  const r = (await db.query(
    `SELECT rendered_values -> 'titles' AS titles, rendered_values -> 'pubNumbering' -> 'dropped' AS dropped,
            manual_inputs -> 'pub_titles' AS rows FROM documents WHERE id = $1`, [supersedesId])).rows[0] as
    { titles?: unknown; dropped?: unknown; rows?: unknown } | undefined;
  const prev = r ? prevTitlesOf(r.titles, r.rows, r.dropped) : null;
  return prev ? { ...context, previousTitles: prev } : context;
}

export interface DraftInput {
  templateKey: string;
  conditionIds: number[];
  matterId?: number | null;
  /**
   * デイリータスク（A-064）から作るとき、その元の依頼。文書を依頼に繋ぎ、作業の
   * 進み具合とメールの下書き（依頼者・担当・番号）が辿れるようにする。
   */
  requestId?: number | null;
  /** 下書きを開き直したプレビューで、その文書。案件が無ければ繋がっている依頼を引くのに使う。 */
  documentId?: number | null;
  agreementId?: number | null;
  manualInputs?: Record<string, unknown>;
  /** 実績。検収書はここの日付と金額を使う。 */
  eventIds?: number[];
  /** 計算結果。計算書は発行の時点でこれが要る。 */
  royalty?: Record<string, unknown> | null;
  /** 訂正版として作る。発行の瞬間にこの文書を退かせ、実績を移す。 */
  supersedesId?: number | null;
  supersedeReason?: string | null;
}

/** プレビューでの文書番号。発行のときに本物へ置き換わる。 */
export const PREVIEW_NUMBER = "（決定時に採番）";
export const PREVIEW_NUMBER_EN = "(assigned on issue)";

export interface PreviewResult {
  html: string;
  binding: BindingResult;
  /** 本文に差す当社担当者と、その出どころ。画面の「当社担当者」欄の既定の表示に使う。 */
  owner: { name: string; source: "manual" | "matter" | "task" } | null;
  templateLabel: string;
  templateVersionId: number;
  /** 入力欄に出す候補。ひな形が供給元を宣言していなくても人が選べる。 */
  candidates: Candidate[];
  /**
   * 本文が差しているのに空で出る項目。止めはしない（欠けたまま出すのが
   * 正しいこともある）が、発行の前に人が見て決められるようにする。
   */
  warnings: Warning[];
  /**
   * 明細の欄。ひな形が行を持つとき（発注書・検収書）、条件・予定・実績から
   * 組んだ行を種として返す。画面はこれを初期値にして行ごとに直せる。
   * 直した行は manualInputs の同じ名前（items など）で返ってくる。
   */
  lines: Array<{ name: string; rows: Array<Record<string, unknown>> }>;
  /** 出版の条件書：一覧の番号（訂正版は訂正元の番号を引き継ぐ）と欠番。画面の作品一覧が読む。 */
  pubTitles?: TitleNumbering | null;
}

export interface IssuedDocument {
  id: number;
  documentNo: string;
  templateVersionId: number;
  issuedAt: string;
  conditionIds: number[];
  /** 文書で直した支払日・通知先を台帳へ書き戻したもの（documents/write-back.ts）。 */
  writeBack?: WriteBackResult;
}

/**
 * 文書の作成と発行。
 *
 * V2 との違いは値の出どころだけで、採番形式・テンプレート本文・Handlebars ヘルパは
 * そのまま踏襲する（互換境界）。文書は条件を参照する側なので、
 * 発行しても条件は動かさない。
 */
/**
 * 遡及の決定日を読む。空なら今（null）。
 *
 * 先の日付は受け取らない。まだ出していない紙に決定日を付けると、
 * 期日の計算も滞留の集計も未来から始まってしまう。
 */
/** プレビュー用：manual._issuedOn が日付として通ればそれ。通らなければ null（今日で出す。止めない）。 */
function previewIssuedOn(manual: Record<string, unknown> | null | undefined): string | null {
  try { return readIssuedOn(typeof manual?._issuedOn === "string" ? String(manual._issuedOn) : null); }
  catch { return null; }
}

export function readIssuedOn(raw: string | null | undefined, today = new Date()): string | null {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw new DomainError("VALIDATION", `決定日は 2026-09-01 の形で書いてください（${text}）`);
  }
  const parsed = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
    throw new DomainError("VALIDATION", `決定日が日付として読めません（${text}）`);
  }
  const todayInTokyo = new Intl.DateTimeFormat("en-CA",
    { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(today);
  if (text > todayInTokyo) {
    throw new DomainError("VALIDATION", `決定日に先の日付は置けません（${text}）`);
  }
  if (text < "2000-01-01") {
    throw new DomainError("VALIDATION", `決定日が古すぎます。打ち間違いではありませんか（${text}）`);
  }
  return text;
}

/**
 * 訂正版で入れ替えてよい文書の種類。計算書（通常・出版）どうし、発注書（国内・海外）どうしは同じ種類。
 * ほかはひな形が同じものだけ。
 */
export function revisionFamily(templateKey: string): string {
  if (isRoyaltyStatementKey(templateKey)) return "royalty_statement";
  if (templateKey === "purchase_order" || templateKey === "intl_purchase_order") return "purchase_order";
  // 出版等利用許諾条件書（一覧形式・別紙形式・作品ごとに番号・旧 V2）は同じ種類。形式を変えて改定できる。
  if (["pub_license_terms", "pub_license_terms_v3", "pub_license_terms_v3_annex", MULTI_TERMS_TEMPLATE_KEY].includes(templateKey)) {
    return "pub_license_terms";
  }
  // V5 の出版（一覧形式・別紙形式）どうし。基本契約が違うので V3 とは入れ替えない。
  if (templateKey === "pub_license_terms_v5" || templateKey === "pub_license_terms_v5_annex") return "pub_license_terms_v5";
  return templateKey;
}

/** 発注書（国内）を台帳を通さずに作ろうとしたときの案内。 */
export const ORDER_LEDGER_ONLY = "発注書は発注台帳から作ります（作業台 › 発注台帳。条件の画面などの「発注書を作る」は台帳を作って開きます）。"
  + "既存の発注書を出し直すときは、発注台帳の「既存の発注書から起こす」を使ってください";

export class DocumentIssueService {
  private readonly repository: DocumentRepository;
  private readonly contexts: DocumentContextRepository;
  /** 条件を案件に繋ぐ。下書きを作るときに、載せた条件を案件にも付ける。 */
  private readonly matters: MatterLinkService;
  private readonly conditionWrites: ConditionWriteService;

  /**
   * 決定の直後に呼ぶ（PDF の作り置きなど）。決定のトランザクションの外で呼ぶので、
   * 失敗しても決定は取り消さない。
   */
  afterIssue: ((documentId: number) => Promise<void>) | null = null;

  constructor(private readonly database: Transactable) {
    this.repository = new DocumentRepository(database);
    this.contexts = new DocumentContextRepository(database);
    this.matters = new MatterLinkService(database);
    this.conditionWrites = new ConditionWriteService(database);
  }

  /** 発行せずに中身を確認する。必須の未入力もここで分かる。 */
  async preview(requested: DraftInput): Promise<PreviewResult> {
    try {
      const input = { ...requested,
        conditionIds: await this.followRevisions(this.database, requested.conditionIds),
        templateKey: await this.resolveTemplateKey(this.database, requested.templateKey, requested.conditionIds) };
      const template = await this.repository.templateSource(this.database, { templateKey: input.templateKey });
      // 番号は発行のときにしか決まらない。プレビューで空にすると必須の未入力に
      // 数えられ、発行ボタンが永久に押せなくなる。何が入るかを書いておく。
      const manual = { ...(input.manualInputs ?? {}),
                       ...(input.documentId ? await serverHeldInputs(this.database, input.documentId, input.manualInputs ?? {}) : {}) };
      const ownerStaffId = int((manual as Record<string, unknown>)._ownerStaffId);
      // 下書きを開き直したとき、繋がっている依頼（デイリータスク）は文書から引く。
      if (!input.matterId && !input.requestId && input.documentId) {
        input.requestId = int(((await this.database.query(
          `SELECT request_id FROM intake_request_links
            WHERE target_type = 'document' AND target_id = $1 ORDER BY created_at DESC LIMIT 1`,
          [input.documentId])).rows[0] as any)?.request_id);
      }
      // 訂正版の下書き：訂正元は渡されたもの、無ければ下書きの supersedes_id。
      const supersedesId = input.supersedesId ?? (input.documentId
        ? int(((await this.database.query("SELECT supersedes_id FROM documents WHERE id = $1", [input.documentId])).rows[0] as any)?.supersedes_id)
        : null);
      const context = await withPreviousTitles(this.database, template.templateKey, supersedesId,
        await withIntlLicenseData(this.database, template.templateKey, await withSecondaryUseWorks(this.database, template.templateKey, withInspectionLines(template.templateKey,
        // 発注台帳の「発注日」（manual._issuedOn）。プレビューの紙にも、その日付で出す。読めない・先の日付なら今日。
        await this.buildContext(this.database, input, await this.previewNumber(input, manual), previewIssuedOn(manual), ownerStaffId,
                                chosenRefs(manual)), manual), manual), manual as Record<string, unknown>));
      // 明細・合計・消費税。本文はこれを差すだけなので、作らないと空欄で出る。
      // 先に一度束縛して、項目に入った値も計算ブロックに渡す（条件書は本文の
      // 見出しが項目の値そのものなので、手入力だけでは空欄になる）。
      const first = bindVariables(withImpliedVariables(template.templateKey, template.variables, manual), context, manual,
        { templateKey: template.templateKey });
      // 文案（条件から組み立てた地域・言語・許諾範囲）。1回目の束縛で埋まった
      // 値を見るので、人が欄で直していればそちらで組み直る。本文もこれを差すので、
      // 計算ブロックより先に作って渡す。
      const suggested = suggestionsFor(template.templateKey, context, withCoversKey(first.values, manual));
      const computed = buildTemplateContext(template.templateKey, context, manual,
        { ...suggested, ...first.values });
      const binding = bindVariables(withImpliedVariables(template.templateKey, template.variables, manual), context, manual,
        { templateKey: template.templateKey, computed, suggested });
      requireCollectedWorks(template.templateKey, manual as Record<string, unknown>, binding.missing);
      // 候補は文脈そのものから作る。ひな形の宣言には依らない。
      const partials = await this.repository.partials();
      // 文案は宣言済みの項目なら bindVariables が入れている（手入力が勝つ）。
      // 本文が宣言の無い名前を差していることがあり、そのぶんがここに残る。
      // 入れないと、料率や帰属先のように台帳から引ける値が空欄で紙に出る。
      const values = { ...resolveAllLegacyVariables(context, template.templateKey), ...suggested,
                       ...computed, ...binding.values };
      const owner = (context as { owner?: { name?: string } | null }).owner;
      return {
        // 引用する文書番号の枝番（-R2）は社内の番号。紙には出さない（全ひな形）。
        html: renderDocumentHtml(template.htmlSource, hideRevisionSuffix(values), partials),
        binding,
        owner: owner?.name ? { name: String(owner.name),
                               source: ownerStaffId ? "manual" : input.matterId || !input.requestId ? "matter" : "task" } : null,
        templateLabel: template.label,
        templateVersionId: template.templateVersionId,
        candidates: buildCandidates(context, template.templateKey),
        // 宣言済みの項目は binding.missing が別に報告する。重ねない。
        warnings: [
          ...documentWarnings(template.htmlSource, values, withImpliedVariables(template.templateKey, template.variables, manual).map((v) => v.name), template.templateKey),
          // ひな形ごとの警告（出版の条件書：一覧に載せられない条件明細）。
          ...templateWarnings(template.templateKey, context, manual),
          // 清算済みの線（中間・最終清算。270）より前の実績を載せるなら二重請求の確認（止めない）。
          ...(await settledEventWarnings(this.database, input.eventIds)).map((message) => ({ kind: "other" as const, message }))
        ],
        lines: Object.entries(seedLines(template.templateKey, context))
          .map(([name, rows]) => ({ name, rows })),
        pubTitles: ((computed as { pubNumbering?: TitleNumbering }).pubNumbering) ?? null
      };
    } catch (error) { throw translate(error); }
  }

  /**
   * 検収書を頼まれても、海外の取引なら海外用の検収書（Acceptance Certificate）にする。
   * 海外の取引 ＝ 委託・許諾の条件（手数料・経費を除く）が、どれも税込（海外・内税）か、
   * 決定済みの海外発注書に載っている。海外用のひな形がまだ無ければ、そのまま。
   */
  private async resolveTemplateKey(client: Queryable, templateKey: string, conditionIds: number[]): Promise<string> {
    if (templateKey !== "inspection_certificate" || !conditionIds?.length) return templateKey;
    const r = await client.query(
      `SELECT bool_and(c.tax_category = 'included' OR EXISTS (
                SELECT 1 FROM document_conditions dc
                  JOIN documents d ON d.id = dc.document_id AND d.status = 'issued'
                  JOIN document_template_versions tv ON tv.id = d.template_version_id
                  JOIN document_templates t ON t.id = tv.template_id
                 WHERE dc.condition_id = c.id AND t.template_key = 'intl_purchase_order'))
                FILTER (WHERE c.kind NOT IN ('fee', 'expense', 'late_interest')) AS cross_border,
              EXISTS (SELECT 1 FROM document_templates t
                       WHERE t.template_key = $2 AND t.is_active AND t.current_version_id IS NOT NULL) AS has_template
         FROM conditions c WHERE c.id = ANY($1::bigint[])`, [conditionIds, INTL_INSPECTION_KEY]);
    const row = r.rows[0] as { cross_border: boolean | null; has_template: boolean } | undefined;
    return row?.cross_border === true && row.has_template === true ? INTL_INSPECTION_KEY : templateKey;
  }

  /** 下書きの作成。番号は振らない。 */
  async createDraft(requested: DraftInput, actor: string): Promise<{ id: number }> {
    try {
      return await inTransaction(this.database, async (client) => {
        const input = { ...requested,
          conditionIds: await this.followRevisions(client, requested.conditionIds),
          templateKey: await this.resolveTemplateKey(client, requested.templateKey, requested.conditionIds) };
        // 発注書（国内）は発注台帳から作る（2026-12-01 の決定。仕様が決まっている単発の発注も台帳に寄せる）。
        // 台帳が出す下書きは手入力に _orderLedger を持つ。海外向けの発注書（intl_purchase_order）は台帳からも出せるが（orders.intl）、
        // 一括作成・文書作成の画面からも作れるので通す。
        if (input.templateKey === "purchase_order" && !(input.manualInputs as Record<string, unknown> | undefined)?._orderLedger) {
          throw new DomainError("VALIDATION", ORDER_LEDGER_ONLY);
        }
        // 検収書は請負、役務提供完了通知書は準委任の条件だけ（2026-12-01 の決定）。訂正版は元の紙のひな形を引き継ぐので見ない。
        if (!input.supersedesId && input.conditionIds.length
            && (input.templateKey === "inspection_certificate" || input.templateKey === SERVICE_COMPLETION_KEY)) {
          const rows = (await client.query(
            "SELECT id, name, kind, contract_form FROM conditions WHERE id = ANY($1::bigint[])", [input.conditionIds])).rows as Array<Record<string, any>>;
          const wrong = contractTypeMismatch(input.templateKey, rows.map((r) => ({
            id: Number(r.id), name: r.name ?? null, kind: r.kind ?? null, contractForm: r.contract_form ?? null })));
          if (wrong) throw new DomainError("VALIDATION", wrong);
        }
        const template = await this.repository.templateSource(client, { templateKey: input.templateKey });
        await this.assertConditionsIssuable(client, input.conditionIds);
        // 案件が渡されなければ、条件の載っている案件を引く。条件の画面から作った
        // 文書が案件に出てこない、という穴を塞ぐ。複数の案件に載っていれば決めない。
        const extra = Array.isArray((input.manualInputs as any)?._supersedesExtra) ? ((input.manualInputs as any)._supersedesExtra as unknown[]).map(Number) : [];
        let inheritedMatterId: number | null = null;
        // 一緒に退かせる文書のうち、もう退いているもの（差し替え済み・無効）。元の版が以前まとめた文書の控えを
        // 訂正版が引き継いでいると、ここに混ざる。退かせるものが無いだけなので、止めずに控えから外す。
        const gone: number[] = [];
        for (const sid of [...(input.supersedesId ? [input.supersedesId] : []), ...extra]) {
          const prev = (await client.query("SELECT status, matter_id FROM documents WHERE id = $1", [sid])).rows[0] as any;
          if (!prev) throw new DomainError("NOT_FOUND", `訂正する元の文書 ${sid} が見つかりません`);
          if (prev.status !== "issued") {
            if (sid !== input.supersedesId && (prev.status === "superseded" || prev.status === "void")) { gone.push(sid); continue; }
            throw new DomainError("CONFLICT", `決定済みの文書だけ訂正版を出せます（${prev.status}）`);
          }
          inheritedMatterId ??= int(prev.matter_id);
        }
        if (gone.length) {
          input.manualInputs = { ...(input.manualInputs ?? {}), _supersedesExtra: extra.filter((x) => !gone.includes(x)) };
        }
        // 訂正版は元の版の案件を引き継ぐ（担当者・件名が元と同じ出どころから入る）。
        const matterId = input.matterId ?? await this.matterOfConditions(client, input.conditionIds) ?? inheritedMatterId;
        const inserted = await client.query(
          `INSERT INTO documents (template_version_id, matter_id, agreement_id, status, manual_inputs,
                                  supersedes_id, supersede_reason)
           VALUES ($1, $2, $3, 'draft', $4::jsonb, $5, $6) RETURNING id`,
          [template.templateVersionId, matterId, input.agreementId ?? null,
           JSON.stringify(input.manualInputs ?? {}),
           input.supersedesId ?? null, input.supersedesId ? str(input.supersedeReason) : null]
        );
        const id = Number((inserted.rows[0] as { id: number }).id);
        await this.linkConditions(client, id, input.conditionIds);
        if (input.requestId) {
          await client.query(
            `INSERT INTO intake_request_links (request_id, target_type, target_id, created_by)
             VALUES ($1, 'document', $2, $3) ON CONFLICT DO NOTHING`, [input.requestId, id, actor]);
        } else if (input.supersedesId) {
          // 訂正版は元の版の依頼（デイリータスク）も引き継ぐ。作業の進み具合と
          // 担当者（【ご連絡先】）が元と同じように入る。
          await client.query(
            `INSERT INTO intake_request_links (request_id, target_type, target_id, created_by)
             SELECT request_id, 'document', $2, $3 FROM intake_request_links
              WHERE target_type = 'document' AND target_id = ANY($1::bigint[])
             ON CONFLICT DO NOTHING`, [[input.supersedesId, ...extra], id, actor]);
        }
        // 案件が決まっていれば、載せた条件を案件にも繋ぐ。文書だけが案件に付いて
        // 条件が付いていない状態だと、案件の条件タブに出ず、実績も支払も立て
        // られない。付いているものは触らない。
        const attached = matterId
          ? await this.matters.attachWithin(client, matterId, input.conditionIds, actor)
          : [];
        await recordAudit(client, {
          actor, action: "document.draft", targetType: "document", targetId: id,
          detail: { templateKey: input.templateKey, conditions: input.conditionIds,
                    ...(attached.length ? { attachedToMatter: attached, matterId } : {}) }
        });
        return { id };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 下書きの手入力と条件を差し替える。
   *
   * 発行は下書きに保存された manual_inputs しか見ない。直す口が無いと、
   * 作り直した下書きは中身を直せないまま発行するしかなくなる。
   */
  async updateDraft(
    documentId: number,
    input: { manualInputs?: Record<string, unknown>; conditionIds?: number[]; agreementId?: number | null },
    actor: string
  ): Promise<{ id: number }> {
    try {
      return await inTransaction(this.database, async (client) => {
        const head = await client.query(
          "SELECT id, status, matter_id FROM documents WHERE id = $1 FOR UPDATE", [documentId]);
        const row = head.rows[0] as Record<string, any> | undefined;
        if (!row) throw new DomainError("NOT_FOUND", `文書 ${documentId} が見つかりません`);
        if (row.status !== "draft") {
          throw new DomainError("CONFLICT", `下書きだけ直せます（この文書は ${row.status}）`);
        }

        if (input.manualInputs) {
          // 画面が持たない値（変更合意書の明細 _amend など）は下書きに残っているものを引き継ぐ。
          const kept = await serverHeldInputs(client, documentId, input.manualInputs);
          await client.query(
            "UPDATE documents SET manual_inputs = $2::jsonb WHERE id = $1",
            [documentId, JSON.stringify({ ...input.manualInputs, ...kept })]);
        }

        // 基本契約（発注書の準拠契約）。条件に契約が付いていないときや、別の
        // 契約に基づく発注のときに人が選ぶ。null は「条件の契約に従う」。
        if (input.agreementId !== undefined) {
          if (input.agreementId !== null) {
            const a = await client.query("SELECT id FROM agreements WHERE id = $1", [input.agreementId]);
            if (!a.rows[0]) throw new DomainError("NOT_FOUND", `契約 ${input.agreementId} が見つかりません`);
          }
          await client.query("UPDATE documents SET agreement_id = $2 WHERE id = $1", [documentId, input.agreementId]);
        }

        if (input.conditionIds) {
          let unique = [...new Set(input.conditionIds.map((n) => Number(n)))];
          if (unique.length) {
            unique = await this.followRevisions(client, unique);
            const found = await client.query(
              "SELECT id FROM conditions WHERE id = ANY($1::bigint[])", [unique]);
            if (found.rows.length !== unique.length) {
              const known = new Set((found.rows as Array<{ id: number }>).map((r) => Number(r.id)));
              throw new DomainError("NOT_FOUND",
                `条件が見つかりません：${unique.filter((id) => !known.has(id)).join(", ")}`);
            }
          }
          await this.assertConditionsIssuable(client, unique);
          // 並べ直しも消しも同じ経路にする。差分を取るより、張り直すほうが読める。
          await client.query("DELETE FROM document_conditions WHERE document_id = $1", [documentId]);
          await this.linkConditions(client, documentId, unique);
          // 差し替えた条件も案件に繋ぐ（下書きを作るときと同じ）。
          if (row.matter_id) await this.matters.attachWithin(client, Number(row.matter_id), unique, actor);
        }

        await recordAudit(client, {
          actor, action: "document.draft.update", targetType: "document", targetId: documentId,
          detail: {
            ...(input.manualInputs ? { fields: Object.keys(input.manualInputs) } : {}),
            ...(input.conditionIds ? { conditions: input.conditionIds } : {}),
            ...(input.agreementId !== undefined ? { agreementId: input.agreementId } : {})
          }
        });
        return { id: documentId };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 発行。採番して確定値を焼き付ける。
   * 焼き付けた値（rendered_values）は記録であって参照元ではない。
   */
  /**
   * 発行。本文はここで確定して rendered_values に凍結する。
   *
   * extra は下書きに保存していない文脈（実績・計算結果）。発行のときにしか
   * 使わないので列を増やさず、作った経路から渡す。計算書は「先に計算 →
   * その値で発行」でないと、本文に金額が載らない。
   */
  async issue(
    documentId: number, actor: string,
    extra: {
      eventIds?: number[]; royalty?: Record<string, unknown> | null;
      /**
       * 決定日。過去の取引をあとから台帳に入れるときだけ渡す（遡及）。
       * 省略すれば今。紙に刷った日と台帳の決定日が食い違うと、あとから
       * 「なぜ9月の紙が今日決定になっているのか」を誰も説明できない。
       */
      issuedOn?: string | null;
      /**
       * 発注台帳から出す版（orders/service.ts）。番号は台帳の発注番号（第 2 版からは枝番 -v2 …）を使い、
       * 文書に台帳・版の番号・種別・台帳の写しを同じトランザクションで書く。訂正版とは併せない。
       */
      orderLink?: { orderId: number; documentNo: string; revisionNo: number;
                    revisionKind: "initial" | "supplement" | "change"; snapshot: unknown } | null;
    } = {}
  ): Promise<IssuedDocument> {
    const issuedOn = readIssuedOn(extra.issuedOn);
    try {
      return await inTransaction(this.database, async (client) => {
        const head = await client.query(
          `SELECT id, status, template_version_id, matter_id, agreement_id, manual_inputs,
                  supersedes_id, supersede_reason
             FROM documents WHERE id = $1 FOR UPDATE`, [documentId]);
        const row = head.rows[0] as Record<string, any> | undefined;
        if (!row) throw new DomainError("NOT_FOUND", `文書 ${documentId} が見つかりません`);
        if (row.status !== "draft") {
          throw new DomainError("CONFLICT", `この文書はすでに ${row.status} です`);
        }
        if (!row.template_version_id) {
          throw new DomainError("VALIDATION", "テンプレートが設定されていない文書は発行できません");
        }
        // 下書きは作ったときの版を指している。ひな形を改訂したあとに決定すると、
        // 画面のプレビュー（現行版）と紙（下書きの版）が食い違うので、決定の
        // 時点で現行版に付け替える。決定済みの文書は版を固定したまま。
        const versionId = await this.rebindToCurrentVersion(client, documentId, Number(row.template_version_id));

        const template = await this.repository.templateSource(client, { versionId });
        const linked = await client.query(
          "SELECT condition_id FROM document_conditions WHERE document_id = $1 ORDER BY line_no",
          [documentId]);
        const linkedIds = linked.rows.map((c) => Number((c as { condition_id: number }).condition_id));
        // 下書きを作ったあとに条件が改訂されていれば、決定の時点でいまの版に付け替える。
        const conditionIds = await this.followRevisions(client, linkedIds);
        if (conditionIds.join(",") !== linkedIds.join(",")) {
          await client.query("DELETE FROM document_conditions WHERE document_id = $1", [documentId]);
          await this.linkConditions(client, documentId, conditionIds);
          await recordAudit(client, {
            actor, action: "document.conditions_revised", targetType: "document", targetId: documentId,
            detail: { from: linkedIds, to: conditionIds }
          });
        }
        await this.assertConditionsIssuable(client, conditionIds);

        // 発注書・検収書の手数料・経費の行で、条件の無いものは条件にする。
        // 台帳に無い行が紙にだけ残ると、実績も支払も付けられない。
        const settled = await materializeSettlementRows(client, this.conditionWrites, {
          documentId, templateKey: template.templateKey, matterId: int(row.matter_id),
          conditionIds, manual: (row.manual_inputs as Record<string, unknown>) ?? {}
        }, actor);
        if (settled.created.length) {
          await client.query("UPDATE documents SET manual_inputs = $2::jsonb WHERE id = $1",
            [documentId, JSON.stringify(settled.manual)]);
          conditionIds.push(...settled.created.map((c) => c.id));
        }
        // 二次利用追加条件書の利用の行で、条件の無いものは条件にする（自社＝自社製造・自社販売、再許諾＝再許諾）。
        // 相手先と契約は、文書に付いた基本契約から。作った条件は下でこの紙の個別契約に寄る。
        const secondary = await materializeSecondaryUseRows(client, this.conditionWrites, {
          documentId, templateKey: template.templateKey, matterId: int(row.matter_id),
          agreementId: int(row.agreement_id), manual: settled.manual
        }, actor);
        if (secondary.created.length) {
          settled.manual = secondary.manual;
          await client.query("UPDATE documents SET manual_inputs = $2::jsonb WHERE id = $1",
            [documentId, JSON.stringify(secondary.manual)]);
          conditionIds.push(...secondary.created.map((c) => c.id));
        }
        // 海外翻訳出版のライセンス契約：覚書の作品の行から OUT の条件を作り、請求書は品目の条件を繋ぐ。
        const intl = await materializeIntlLicenseRows(client, this.conditionWrites, {
          documentId, templateKey: template.templateKey, matterId: int(row.matter_id),
          agreementId: int(row.agreement_id), manual: settled.manual as Record<string, unknown>,
          issuedOn, conditionIds
        }, actor);
        if (intl.created.length) {
          settled.manual = intl.manual;
          await client.query("UPDATE documents SET manual_inputs = $2::jsonb WHERE id = $1",
            [documentId, JSON.stringify(intl.manual)]);
        }
        conditionIds.push(...intl.conditionIds.filter((id) => !conditionIds.includes(id)));

        // 海外の書類（海外発注書・海外用の検収書）を決めたら、その条件は税込（海外・内税）に
        // する。支払・会計・計算書が消費税を上乗せしないように（約款 6.5 条）。経費と非課税は触らない。
        const madeIncluded = INTL_TAX_INCLUDED_TEMPLATES.has(template.templateKey) && conditionIds.length
          ? (await client.query(
              `UPDATE conditions SET tax_category = 'included', updated_at = now()
                WHERE id = ANY($1::bigint[]) AND tax_category IN ('taxable', 'reduced')
                  AND kind NOT IN ('expense')
              RETURNING id`, [conditionIds])).rows.map((r) => Number((r as { id: number }).id))
          : [];
        for (const id of madeIncluded) {
          await recordAudit(client, {
            actor, action: "condition.tax_included", targetType: "condition", targetId: id,
            detail: { reason: `${template.templateKey} を決定した（海外の取引は税込・内税）`, documentId }
          });
        }

        // 部分テンプレートは他のひな形に差し込む断片で、それ自体は書類ではない
        // （発注書の末尾に付く約款など）。採番の話になる前に断る。
        if (template.category === "partial") {
          throw new DomainError("VALIDATION",
            `${template.templateKey} は他のひな形に差し込む部品で、単独では発行できません`);
        }
        const prefix = normalizePrefix(template.numberPrefix);
        if (!prefix) {
          throw new DomainError("VALIDATION",
            `テンプレート ${template.templateKey} に採番プレフィックスが設定されていません`);
        }
        // 採番の年は決定日の年。遡及で去年の紙を入れるときに今年の連番を
        // 食うと、番号の年と紙の年が合わなくなる。
        const year = issuedOn ? Number(issuedOn.slice(0, 4)) : currentYearInTokyo();
        // 訂正版は連番を進めない。退かせる元の番号に枝番を付ける（ARC-PO-2026-0031-R2）。
        // 連番を取ると相手に出した番号が版ごとに変わり、検収書・支払・契約の引き当てが追いにくい。
        const prior = int(row.supersedes_id)
          ? ((await client.query(
              `SELECT d.document_no, t.template_key, t.label
                 FROM documents d
                 LEFT JOIN document_template_versions tv ON tv.id = d.template_version_id
                 LEFT JOIN document_templates t ON t.id = tv.template_id
                WHERE d.id = $1`, [row.supersedes_id])).rows[0] as
              { document_no?: string | null; template_key?: string | null; label?: string | null } | undefined)
          : undefined;
        // 訂正版は同じ種類の文書でだけ出す。条件書の訂正版として計算書を出すと、計算書が条件書の番号
        // （ARC-PUBT-…-R2）を取り、条件書が「差し替え済み」に退く（予備系で実際に起きた）。
        // 取り込んだ文書（ひな形の無いもの）は種類が分からないので止めない。
        if (prior?.template_key && revisionFamily(prior.template_key) !== revisionFamily(template.templateKey)) {
          throw new DomainError("VALIDATION",
            `訂正版は同じ種類の文書でだけ出せます。元の ${prior.document_no ?? "文書"} は「${prior.label ?? prior.template_key}」、`
            + `この文書は「${template.label}」です。訂正版ではなく新しい文書として作ってください`);
        }
        // 作品ごとに番号を持つ条件書は、改定でも紙の番号（PUBS）を新しく振る（元の条件書の番号は作品の番号として一覧に残る）。
        const multiTerms = template.templateKey === MULTI_TERMS_TEMPLATE_KEY;
        const supersedesNo = int(row.supersedes_id) && !multiTerms ? str(prior?.document_no) : null;
        if (extra.orderLink && row.supersedes_id) {
          throw new DomainError("VALIDATION", "発注台帳の版は訂正版として出せません。誤記は台帳の版の訂正で直してください");
        }
        // 変更合意書は原契約（発注書）の番号に枝番 -A1, -A2 …（fee-amendment.ts）。原契約の番号が無ければ AMD の連番。
        const amendmentNo = isFeeAmendmentTemplate(template.templateKey) && !supersedesNo
          ? await feeAmendmentNumber(client, row.manual_inputs as Record<string, unknown> | null) : null;
        const documentNo = extra.orderLink ? extra.orderLink.documentNo
          : supersedesNo
          ? await nextRevisionNumber(client, supersedesNo)
          : amendmentNo
          ?? formatDocumentNumber(prefix, year, await nextSequence(client, prefix, year));
        // 紙に印字する番号は本体（枝番なし）。改訂の印「（改訂 n）」は訂正版ごとの選択で添える。
        const printedNo = printedDocumentNumber(documentNo, showRevisionOf(row.manual_inputs), /^intl_/.test(template.templateKey) ? "en" : "ja");

        // 案件の無い文書（デイリータスク）は、繋がっている依頼から担当者を引く。
        const requestId = row.matter_id ? null
          : int(((await client.query(
              `SELECT request_id FROM intake_request_links
                WHERE target_type = 'document' AND target_id = $1 ORDER BY created_at DESC LIMIT 1`,
              [documentId])).rows[0] as any)?.request_id);
        // 実績：渡されたもの → 下書きに控えたもの（_eventIds）→ 訂正版なら元の文書に付いている実績。
        // 訂正版を画面の外（食い違いの一括修正・金額の直し）から決定するとき、実績を渡さないと明細の無い検収書が出る。
        const manualEvents = Array.isArray((row.manual_inputs as Record<string, unknown> | null)?._eventIds)
          ? ((row.manual_inputs as Record<string, unknown>)._eventIds as unknown[]).map(Number).filter((n) => Number.isFinite(n) && n > 0) : [];
        let eventIds = extra.eventIds?.length ? extra.eventIds : manualEvents;
        if (!eventIds.length && row.supersedes_id) {
          const onOld = await client.query(
            "SELECT id FROM condition_events WHERE document_id = $1 AND status = 'active' ORDER BY id", [row.supersedes_id]);
          eventIds = (onOld.rows as Array<{ id: number }>).map((e) => Number(e.id));
        }
        // 作品ごとに番号を持つ条件書：紙に番号を刷る前に、作品ごとの個別契約を確かめる（無ければ PUBT の番号で立てる）。
        const workTerms = multiTerms
          ? await ensureWorkAgreements(client, {
              documentId, conditionIds, agreementId: int(row.agreement_id), issuedOn,
              nextNumber: async () => formatDocumentNumber("PUBT", year, await nextSequence(client, "PUBT", year))
            }, actor)
          : null;
        const context = await withPreviousTitles(client, template.templateKey, int(row.supersedes_id), await withIntlLicenseData(client, template.templateKey, await withSecondaryUseWorks(client, template.templateKey, withInspectionLines(template.templateKey, await this.buildContext(client, {
          templateKey: template.templateKey,
          conditionIds,
          matterId: row.matter_id,
          requestId,
          agreementId: workTerms ? workTerms.masterId : row.agreement_id,
          eventIds,
          royalty: extra.royalty ?? null
        }, printedNo, issuedOn, int((settled.manual as Record<string, unknown>)?._ownerStaffId),
           chosenRefs(settled.manual)), settled.manual as Record<string, unknown>), settled.manual as Record<string, unknown>), settled.manual as Record<string, unknown>));
        const manual = settled.manual;
        // プレビューと同じ順で組む。先に一度束縛して、項目に入った値も
        // 計算ブロックへ渡す（条件書の見出しは項目の値そのもの）。
        const first = bindVariables(withImpliedVariables(template.templateKey, template.variables, manual), context, manual,
          { templateKey: template.templateKey });
        const suggested = suggestionsFor(template.templateKey, context, withCoversKey(first.values, manual));
        // 検収書の減額ガード（A-100）：初版の利用許諾料で払う行は仮計算額が下限。下回る行があれば決定しない。
        const violations = inLieuInspectionViolations(context, manual);
        if (violations.length) {
          throw new DomainError("VALIDATION",
            `初版の利用許諾料で払う行は、発注書の仮計算額を下回る検収金額にできません（特約第3項。減額しない）：`
            + violations.map((v) => `${v.name} 検収 ¥${v.inspected.toLocaleString("ja-JP")} ＜ 仮計算額 ¥${v.ordered.toLocaleString("ja-JP")}`).join("、")
            + `。金額を直すか、発注書の訂正版を先に起こしてください`);
        }
        const computed = buildTemplateContext(template.templateKey, context, manual,
          { ...suggested, ...first.values });
        const binding = bindVariables(withImpliedVariables(template.templateKey, template.variables, manual), context, manual,
          { templateKey: template.templateKey, computed, suggested });
        requireCollectedWorks(template.templateKey, manual as Record<string, unknown>, binding.missing);
        assertComplete(binding);
        // r7 の発注書（A-xxx）：業績連動だけで、前払保証も制作報酬も無い品目は発行しない
        // （受領日から 60 日以内に払う額が無い。docs/v3-outsourcing-orders.md）。
        const po7 = (computed as { po7?: { blocks?: string[] } }).po7;
        if (template.templateKey === "purchase_order" && String(template.htmlSource ?? "").includes("po-v3-2026-12r7")
            && po7?.blocks?.length) {
          throw new DomainError("VALIDATION", `発行できません：${po7.blocks.join("。")}`);
        }

        // 焼き付けるのは計算ブロックも含めた一式。本文は明細表も合計も
        // ここから差す。宣言のある変数だけを保存すると、あとで組み直した
        // ときに表と合計が消える。
        // 本文は宣言の無い名前も差す（DOC_NO・STAFF_NAME・moneyUnit …）。
        // 対応表が解決できるものを土台に置き、計算結果と束縛した値を上に乗せる。
        const frozen = { ...resolveAllLegacyVariables(context, template.templateKey), ...suggested,
                         ...computed, ...binding.values };

        // 発注書の利用許諾条件の表に載った条件（同じ相手先・作品の受注者帰属の利用許諾）は、選んでいなくても
        // この発注書に繋ぐ（A-096）。工程の「同じ発注書」や条件書との対応（companion）が繋がりで決まるため。
        if (template.templateKey === "purchase_order" || template.templateKey === "intl_purchase_order") {
          const termIds = ((context as { licenseTerms?: Array<{ id?: unknown }> }).licenseTerms ?? [])
            .map((t) => Number(t.id)).filter((n) => Number.isInteger(n) && n > 0 && !conditionIds.includes(n));
          if (termIds.length) {
            await client.query(
              `INSERT INTO document_conditions (document_id, condition_id, line_no)
               SELECT $1, x.id, (SELECT COALESCE(max(line_no), 0) FROM document_conditions WHERE document_id = $1) + x.ord
                 FROM unnest($2::bigint[]) WITH ORDINALITY AS x(id, ord)
               ON CONFLICT (document_id, condition_id) DO NOTHING`,
              [documentId, termIds]);
            // 案件にも繋ぐ（選んだ条件と同じ扱い）。繋がないと案件の工程（grid）に利用許諾条件が出ない。
            if (row.matter_id) await this.matters.attachWithin(client, Number(row.matter_id), termIds, actor);
          }
        }

        const updated = await client.query(
          `UPDATE documents
              SET document_no = $2, status = 'issued', rendered_values = $3::jsonb,
                  -- 遡及のときは日付しか分からない。正午（東京）で置く。
                  -- 深夜0時で置くと、UTC で日付を切る経路が前日に倒れる。
                  issued_at = CASE WHEN $5::date IS NULL THEN now()
                                   ELSE ($5::date + time '12:00') AT TIME ZONE 'Asia/Tokyo' END,
                  issued_by = $4
            WHERE id = $1 AND status = 'draft'
            RETURNING issued_at`,
          [documentId, documentNo, JSON.stringify(frozen), actor, issuedOn]
        );
        if (!updated.rows[0]) throw new DomainError("CONFLICT", "発行中に他の操作と競合しました");
        if (extra.orderLink) {
          await client.query(
            `UPDATE documents SET order_id = $2, revision_no = $3, revision_kind = $4, order_snapshot = $5::jsonb
              WHERE id = $1`,
            [documentId, extra.orderLink.orderId, extra.orderLink.revisionNo, extra.orderLink.revisionKind,
             JSON.stringify(extra.orderLink.snapshot ?? null)]);
        }

        // 訂正版なら、ここで元と入れ替える。作るときではなく発行の瞬間に退かせる
        // ので、下書きを捨てても元は有効なまま残る。人が2手に分けてやることでは
        // ないし、2手に分けると途中で有効な版がゼロになる時間ができる。
        const supersedes = int(row.supersedes_id);
        // 1 通にまとめたとき（merge-docs.ts）に一緒に退かせた文書。その合意を下で終了にするかを見る。
        const merged: number[] = [];
        // 台帳の版の訂正版なら、直した値を台帳と条件明細にも書く（結果は書き戻しの結果に載せる）。
        let ledgerSync: Awaited<ReturnType<typeof correctionToLedger>> & { orderId: number } | null = null;
        if (supersedes) {
          ledgerSync = await this.supersede(client, supersedes, documentId, documentNo,
            str(row.supersede_reason), actor);
        }
        // 複数の計算書を 1 枚にまとめるとき、2枚目以降も同じ理由で退かせる。
        // ひな形の違う条件書・契約書をまとめた紙は、番号を引き継ぐ元が無くても（新しい番号でも）まとめた元を退かせる。
        if (supersedes || isMergeableTemplate(template.templateKey)) {
          const extra = (await client.query(
            "SELECT manual_inputs->'_supersedesExtra' AS extra FROM documents WHERE id = $1", [documentId])).rows[0] as any;
          for (const x of (Array.isArray(extra?.extra) ? extra.extra : []).map(Number).filter((n: number) => n > 0 && n !== supersedes)) {
            await this.supersede(client, x, documentId, documentNo,
              str(row.supersede_reason) ?? (supersedes ? null : MERGE_REASON), actor);
            if (isMergeableTemplate(template.templateKey)) merged.push(x);
          }
        }
        // 作品ごとに番号を持つ条件書は、載せた作品の条件書（旧い紙）をまとめて差し替える。
        // 差し替えるのは、その紙の条件明細（改訂の系列で見る）がすべてこの紙に載っているものだけ。
        // 一部の作品だけが重なる紙は残す（別の作品の条件がまだそこにある）。
        const coveredTerms: string[] = [];
        // まき直しで差し替えた旧い条件書（合意を終了にするかを下で見る）。
        const repapered: number[] = [];
        if (multiTerms) {
          const covered = await client.query(
            `WITH mine AS (SELECT DISTINCT COALESCE(c.series_id, c.id) AS s FROM conditions c WHERE c.id = ANY($2::bigint[]))
             SELECT d.id, d.document_no
               FROM documents d
               LEFT JOIN document_template_versions tv ON tv.id = d.template_version_id
               LEFT JOIN document_templates t ON t.id = tv.template_id
              WHERE d.status = 'issued' AND d.id <> $1
                AND (t.template_key = ANY($3::text[])
                     OR (d.template_version_id IS NULL AND d.document_no ~ '^ARC-(PUBT|ILT)'
                         AND COALESCE(d.manual_inputs->>'documentKind', '') !~ '計算書|検収|納品|請求|支払|発注|見積|領収'))
                AND EXISTS (SELECT 1 FROM document_conditions dc JOIN conditions c ON c.id = dc.condition_id
                             WHERE dc.document_id = d.id AND COALESCE(c.series_id, c.id) IN (SELECT s FROM mine))
                AND NOT EXISTS (SELECT 1 FROM document_conditions dc JOIN conditions c ON c.id = dc.condition_id
                                 WHERE dc.document_id = d.id AND c.status <> 'void'
                                   AND COALESCE(c.series_id, c.id) NOT IN (SELECT s FROM mine))
              ORDER BY d.document_no`, [documentId, conditionIds, TERMS_TEMPLATES]);
          for (const old of covered.rows as Array<{ id: number; document_no: string | null }>) {
            await this.supersede(client, Number(old.id), documentId, documentNo,
              str(row.supersede_reason) ?? `作品ごとに番号を持つ条件書 ${documentNo} にまとめた`, actor);
            coveredTerms.push(str(old.document_no) ?? `#${old.id}`);
          }
        }

        // 共著用の契約書へのまき直し：下書きに控えた旧い文書（_repapers）を差し替える。
        // 退かせるのは、条件書・契約書で、宛先がこの紙と同じ人で、条件明細（改訂の系列で見る）がすべてこの紙に載っているものだけ。
        // 控えは手入力なので、ここで条件を確かめ直す（関係のない文書は退かせない）。
        // まき直し先は共著用の契約書のほか、出版の条件書のひな形も選べる（作品ごとの契約の確認）。
        // 「すべて 1 通にまとめる」（取引先 › 作る・送る）では、同じひな形の旧い紙も控えに入る。
        const repapers = template.templateKey === PUB_COAUTHOR_LICENSE_KEY || /^pub_license_terms/.test(template.templateKey)
          ? idList((row.manual_inputs as Record<string, unknown> | null)?._repapers) : [];
        if (repapers.length) {
          const covered = await client.query(
            `WITH mine AS (SELECT DISTINCT COALESCE(c.series_id, c.id) AS s FROM conditions c WHERE c.id = ANY($2::bigint[])),
                  me AS (SELECT COALESCE(CASE WHEN d.manual_inputs->>'_payeePartyId' ~ '^[0-9]+$'
                                              THEN (d.manual_inputs->>'_payeePartyId')::bigint END,
                                         (SELECT min(c.counterparty_id) FROM conditions c WHERE c.id = ANY($2::bigint[]))) AS party
                           FROM documents d WHERE d.id = $1)
             SELECT d.id, d.document_no
               FROM documents d
               LEFT JOIN document_template_versions tv ON tv.id = d.template_version_id
               LEFT JOIN document_templates t ON t.id = tv.template_id
              WHERE d.status = 'issued' AND d.id <> $1 AND d.id = ANY($3::bigint[])
                AND (t.template_key = ANY($4::text[]) OR d.manual_inputs->>'documentKind' = ANY($5::text[]))
                AND EXISTS (SELECT 1 FROM document_conditions dc JOIN conditions c ON c.id = dc.condition_id
                             WHERE dc.document_id = d.id AND COALESCE(c.series_id, c.id) IN (SELECT s FROM mine))
                AND NOT EXISTS (SELECT 1 FROM document_conditions dc JOIN conditions c ON c.id = dc.condition_id
                                 WHERE dc.document_id = d.id AND c.status <> 'void'
                                   AND COALESCE(c.series_id, c.id) NOT IN (SELECT s FROM mine))
                AND COALESCE(CASE WHEN d.manual_inputs->>'_payeePartyId' ~ '^[0-9]+$'
                                  THEN (d.manual_inputs->>'_payeePartyId')::bigint END,
                             (SELECT min(c.counterparty_id) FROM document_conditions dc JOIN conditions c ON c.id = dc.condition_id
                               WHERE dc.document_id = d.id)) = (SELECT party FROM me)
              ORDER BY d.document_no`,
            [documentId, conditionIds, repapers, TERMS_TEMPLATES, TERMS_IMPORT_KINDS]);
          for (const old of covered.rows as Array<{ id: number; document_no: string | null }>) {
            await this.supersede(client, Number(old.id), documentId, documentNo,
              template.templateKey === PUB_COAUTHOR_LICENSE_KEY
                ? `共著用の出版許諾契約書 ${documentNo} に切り替えた（まき直し）` : `${documentNo} に切り替えた（まき直し）`, actor);
            coveredTerms.push(str(old.document_no) ?? `#${old.id}`);
            repapered.push(Number(old.id));
          }
        }

        // 条件書（個別利用許諾条件書・出版条件書）は相手と結ぶ契約そのもの。
        // 決定した瞬間に合意の器を立てる（基本契約があれば補助文書、無ければ単体契約）。
        // 受取人（共著の取り分）宛ての条件書は、合意の相手が受取人で、親は文書で選んだ受取人の基本契約。
        // 受取人に相手先（代表）その人を選んだ紙は、受取人宛てではない（相手先宛ての紙と同じ扱い）。
        const rawPayee = int((row.manual_inputs as Record<string, unknown> | null)?._payeePartyId);
        const owners = rawPayee && conditionIds.length
          ? (await client.query("SELECT counterparty_id FROM conditions WHERE id = ANY($1::bigint[])", [conditionIds])).rows as Array<{ counterparty_id: unknown }>
          : [];
        const payeeId = isCounterpartyOfAll(owners.map((o) => ({ counterpartyId: int(o.counterparty_id) })), rawPayee) ? null : rawPayee;
        // ひな形の違う文書をまとめて新しい番号を取った紙（番号を引き継ぐ元が無い）：載せた条件明細は、退かせた文書が
        // 立てた合意（個別契約・単体契約）に載ったまま。そのままだと、新しい合意が旧い単体契約の下に立ち、旧い合意も終了にできない。
        // 先に旧い合意から外す（個別契約ならその親の基本契約へ、単体契約なら契約なしへ）。新しい合意は下で立ち、条件明細を引き取る。
        // ひな形を替えるまき直しも同じ（退かせた旧い条件書の合意に条件明細が載ったままだと、新しい合意がその下に立つ）。
        const retiredDocs = [...merged, ...repapered];
        if (retiredDocs.length && !supersedes) {
          const freed = await client.query(
            `UPDATE conditions c SET agreement_id = a.parent_id, updated_at = now()
               FROM agreements a
              WHERE c.id = ANY($1::bigint[]) AND a.id = c.agreement_id
                AND COALESCE(a.kind, 'master') IN ('supplement', 'standalone') AND a.order_document_id IS NULL
                AND a.id IN (SELECT d.agreement_id FROM documents d WHERE d.id = ANY($2::bigint[]) AND d.agreement_id IS NOT NULL)
              RETURNING c.id`, [conditionIds, retiredDocs]);
          if (freed.rowCount) {
            await recordAudit(client, {
              actor, action: "condition.merge_relink", targetType: "document", targetId: documentId,
              detail: { documentId, documentNo, freed: freed.rows.map((x: any) => Number(x.id)) }
            });
          }
        }
        const auto = await ensureAgreementForTerms(client, {
          documentId, documentNo, templateKey: template.templateKey, templateLabel: template.label,
          conditionIds, agreementId: payeeId ? null : int(row.agreement_id), issuedOn,
          payeePartyId: payeeId, parentAgreementId: payeeId ? int(row.agreement_id) : null,
          revision: Boolean(int(row.supersedes_id))
        }, actor);
        // まき直し：差し替えた旧い条件書の合意を終了にする（ほかに使われていない個別契約・単体契約だけ）。
        // 1 通にまとめたとき：一緒に退かせた文書の合意も同じ条件で終了にする（まとめた紙は番号を引き継いだ元の合意に載ったまま）。
        // まとめた紙に載せた条件明細は、退かせた文書の合意からこの紙の合意へ移す（移さないと旧い合意が空にならず、終了にできない）。
        const keepAgreement = auto?.agreementId ?? int(row.agreement_id);
        if (merged.length && keepAgreement) {
          const moved = await client.query(
            `UPDATE conditions SET agreement_id = $2, updated_at = now()
              WHERE id = ANY($1::bigint[]) AND agreement_id <> $2
                AND agreement_id IN (SELECT d.agreement_id FROM documents d WHERE d.id = ANY($3::bigint[]) AND d.agreement_id IS NOT NULL)
              RETURNING id`, [conditionIds, keepAgreement, merged]);
          if (moved.rowCount) {
            await recordAudit(client, {
              actor, action: "condition.merge_relink", targetType: "agreement", targetId: keepAgreement,
              detail: { documentId, documentNo, conditionIds: moved.rows.map((x: any) => Number(x.id)) }
            });
          }
        }
        const closedAgreements = repapered.length || merged.length
          ? await closeRepaperedAgreements(client, {
              documentId, documentNo, oldDocumentIds: [...repapered, ...merged],
              newAgreementId: auto?.agreementId ?? (merged.length ? int(row.agreement_id) : null),
              ...(repapered.length ? {} : { note: `文書 ${documentNo} に 1 通にまとめたので終了` }) }, actor)
          : [];

        // 基本契約書は、載っている基本契約の番号を紙の番号にそろえる（契約と紙が別の番号で並ばないように）。
        const renumbered = await alignMasterNumber(client, {
          documentNo, templateKey: template.templateKey, agreementId: int(row.agreement_id)
        }, actor);

        // 海外翻訳出版のライセンス契約：基本契約（無ければ立てる）と取引条件、覚書の作品を台帳に残す。
        const intlRecord = await recordIntlLicense(client, {
          documentId, documentNo, templateKey: template.templateKey, manual: (manual as Record<string, unknown>) ?? {},
          issuedOn, conditionIds, supersedesId: int(row.supersedes_id)
        }, actor);

        // 画集（対象著作物明細方式）：別紙の対象著作物を Rev.0 として台帳に残す（以後の改訂明細の起点）。
        const collectedList = await recordInitialList(client, {
          documentId, templateKey: template.templateKey, manual: (manual as Record<string, unknown>) ?? {}, issuedOn
        }, actor);

        // 発注書は基本契約の下の個別契約（基本契約が無ければ単体契約）。決定した瞬間に器を立て、
        // 載せた条件明細はその器のものになる（基本契約は条件明細ではなく個別契約を持つ）。
        const isPurchaseOrder = template.templateKey === "purchase_order" || template.templateKey === "intl_purchase_order";
        // 発注台帳で基本契約を選んでいれば（文書の agreement_id が基本契約）、その下の個別契約にする。
        // 選んでいなければ、条件明細の契約の根から決める（ensureAgreementForOrder の既定）。
        const chosenMaster = isPurchaseOrder && int(row.agreement_id)
          ? int(((await client.query(
              `SELECT id FROM agreements WHERE id = $1 AND COALESCE(kind, 'master') = 'master' AND order_document_id IS NULL`,
              [int(row.agreement_id)])).rows[0] as any)?.id)
          : null;
        const order = isPurchaseOrder
          ? await ensureAgreementForOrder(client, {
              documentId, documentNo, conditionIds,
              ...(chosenMaster ? { masterId: chosenMaster } : {}),
              title: str((row.manual_inputs as Record<string, unknown> | null)?.title) ?? `${template.label} ${documentNo}`
            }, actor)
          : null;

        // 文書で直した支払日・通知先を、条件明細の予定・支払・取引先の主担当へ書き戻す（決定のときだけ）。
        const writeBack = await applyWriteBack(client, {
          documentId, documentNo, templateKey: template.templateKey,
          manual: (manual as Record<string, unknown>) ?? {}, context: context as Record<string, unknown>,
          values: frozen as Record<string, unknown>, conditionIds, agreementId: int(row.agreement_id), actor
        });
        if (ledgerSync && (ledgerSync.changes.length || ledgerSync.skipped.length)) {
          writeBack.ledger = { orderId: ledgerSync.orderId, changes: ledgerSync.changes };
          (writeBack.skipped ??= []).push(...ledgerSync.skipped);
        }

        await recordAudit(client, {
          actor, action: "document.issue", targetType: "document", targetId: documentId,
          detail: { documentNo, templateKey: template.templateKey, conditions: conditionIds,
                    ...(printedNo !== documentNo ? { printedNo } : {}),
                    ...(auto ? { agreement: auto } : {}),
                    ...(renumbered ? { agreementRenumbered: renumbered } : {}),
                    ...(intlRecord ? { intlLicense: intlRecord } : {}),
                    ...(collectedList ? { collectedList } : {}),
                    ...(intl.created.length ? { intlLicenseConditions: intl.created } : {}),
                    ...(workTerms ? { workAgreements: workTerms } : {}),
                    ...(coveredTerms.length ? { supersededTerms: coveredTerms } : {}),
                    ...(closedAgreements.length ? { closedAgreements: closedAgreements.map((a) => a.agreementNo ?? `#${a.id}`) } : {}),
                    ...(order ? { orderAgreement: order } : {}),
                    ...(versionId !== Number(row.template_version_id)
                      ? { templateVersionWas: Number(row.template_version_id), templateVersion: versionId } : {}),
                    ...(settled.created.length ? { createdConditions: settled.created } : {}),
                    // 遡及で入れたことは記録に残す。残さないと、決定日が
                    // 過去なのか入力が遅れただけなのか区別が付かない。
                    ...(issuedOn ? { backdated: true, issuedOn } : {}),
                    ...(supersedes ? { supersedes } : {}) }
        });

        return {
          id: documentId,
          documentNo,
          templateVersionId: template.templateVersionId,
          issuedAt: new Date(String((updated.rows[0] as { issued_at: string }).issued_at)).toISOString(),
          conditionIds,
          writeBack
        };
      }).then(async (issued) => {
        if (this.afterIssue) await this.afterIssue(issued.id).catch(() => undefined);
        return issued;
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 発行済み文書の無効化。
   *
   * 行は消さない。発行した事実そのものが記録なので、消すと「何を出したか」を
   * 追えなくなる。status を void にして理由を監査に残す。
   * 保管先（Drive）のファイルにも触らない。外に出したものは取り消せない。
   */
  async void(documentId: number, reason: string, actor: string)
    : Promise<{ id: number; documentNo: string | null; releasedEvents: number }> {
    const note = String(reason ?? "").trim();
    if (!note) {
      throw new DomainError("VALIDATION", "無効にする理由を書いてください。理由なしでは無効にできません");
    }
    try {
      return await inTransaction(this.database, async (client) => {
        const head = await client.query(
          "SELECT id, document_no, status FROM documents WHERE id = $1 FOR UPDATE", [documentId]);
        const row = head.rows[0] as { id: number; document_no: string | null; status: string } | undefined;
        if (!row) throw new DomainError("NOT_FOUND", `文書 ${documentId} が見つかりません`);
        if (row.status === "void") throw new DomainError("CONFLICT", "この文書はすでに無効です");
        if (row.status === "superseded") {
          throw new DomainError("CONFLICT",
            "差し替え済みの文書は無効にできません。差し替えた新しい版を無効にしてください");
        }

        // この文書の実績に支払が立っていれば止める。文書だけ無効にすると支払が宙に浮く。
        // 画面はその場で支払を取り消して続けられる（detail.blockingPayments → PaymentBlock）。
        const onDoc = await client.query(
          "SELECT id FROM condition_events WHERE document_id = $1 AND status = 'active'", [documentId]);
        const eventIds = (onDoc.rows as Array<{ id: number }>).map((e) => Number(e.id));
        const blocking = eventIds.length ? await blockingPayments(client, { eventIds }) : [];
        if (blocking.length) {
          throw new DomainError("CONFLICT",
            `${row.document_no ?? `#${documentId}`} の実績には支払 ${blocking.map((p) => p.paymentNo ?? `#${p.id}`).join("・")} が立っています。`
            + "無効にするなら先にその支払を取り消してください", { blockingPayments: blocking });
        }

        await client.query(
          "UPDATE documents SET status = 'void' WHERE id = $1", [documentId]);
        // この文書に結びついていた実績を解放する。結んだままだと「別の文書に
        // 結びついている」と弾かれ、無効にした文書を作り直せなかった。
        const released = await client.query(
          "UPDATE condition_events SET document_id = NULL WHERE document_id = $1 RETURNING id, condition_id",
          [documentId]);
        const releasedEvents = (released.rows as Array<{ id: number; condition_id: number }>)
          .map((e) => ({ id: Number(e.id), conditionId: Number(e.condition_id) }));
        // 発注台帳の版を無効にしたとき：この版に付いていた契約の器（発注書の個別契約）を、同じ台帳の生きている
        // 直前の版へ戻す（その版が自分の器を持っていなければ）。無効の文書を指したままにしない。
        await client.query(
          `UPDATE agreements a SET order_document_id = prev.id, updated_at = now()
             FROM documents me
             JOIN LATERAL (
               SELECT o.id FROM documents o
                WHERE o.order_id = me.order_id AND o.id <> me.id AND o.status = 'issued'
                ORDER BY o.revision_no DESC NULLS LAST, o.id DESC LIMIT 1
             ) prev ON true
            WHERE me.id = $1 AND me.order_id IS NOT NULL AND a.order_document_id = me.id
              AND NOT EXISTS (SELECT 1 FROM agreements x WHERE x.order_document_id = prev.id)`, [documentId]);
        await recordAudit(client, {
          actor, action: "document.void", targetType: "document", targetId: documentId,
          detail: { documentNo: row.document_no, from: row.status, reason: note,
                    ...(releasedEvents.length ? { releasedEvents } : {}) }
        });
        return { id: documentId, documentNo: row.document_no, releasedEvents: releasedEvents.length };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 無効化を取り消す。
   *
   * 無効化は「出した紙を無かったことにする」操作なので、取り違えると
   * 相手に出した記録が消える。実際に起きた：同じ業務を4人に出した検収書は、
   * 明細（品目・金額・回）が4枚とも完全に同じで、違うのは相手先・発注番号・
   * 振込先だけだった。明細だけを見て重複と判じ、3枚を無効にしてしまった。
   *
   * 戻すときは、無効にしたときに解放した実績も一緒に戻す。どの実績だったかは
   * 監査記録（document.void の releasedEvents）に残してある。ただし、その後
   * 別の文書に結ばれた実績は戻さない（いま結ばれている先のほうが新しい）。
   * 戻せなかったものは名前を返して、人が見られるようにする。
   */
  async unvoid(documentId: number, reason: string, actor: string): Promise<{
    id: number; documentNo: string | null; status: string;
    restoredEvents: number; skippedEvents: number[];
  }> {
    const note = String(reason ?? "").trim();
    if (!note) {
      throw new DomainError("VALIDATION", "無効化を取り消す理由を書いてください");
    }
    try {
      return await inTransaction(this.database, async (client) => {
        const head = await client.query(
          "SELECT id, document_no, status FROM documents WHERE id = $1 FOR UPDATE", [documentId]);
        const row = head.rows[0] as { id: number; document_no: string | null; status: string } | undefined;
        if (!row) throw new DomainError("NOT_FOUND", `文書 ${documentId} が見つかりません`);
        if (row.status !== "void") {
          throw new DomainError("CONFLICT", "この文書は無効になっていません");
        }

        // 直近の無効化の記録。そこに「何から無効にしたか」と「どの実績を
        // 解放したか」が入っている。
        const past = await client.query(
          `SELECT detail FROM audit_events
            WHERE action = 'document.void' AND target_type = 'document' AND target_id = $1
            ORDER BY id DESC LIMIT 1`, [documentId]);
        const detail = ((past.rows[0] as { detail?: Record<string, unknown> } | undefined)?.detail
          ?? {}) as Record<string, unknown>;
        // 番号が振られている文書は決定済み。番号が無ければ下書きに戻す。
        const back = String(detail.from ?? "") === "draft" || !row.document_no ? "draft" : "issued";
        await client.query("UPDATE documents SET status = $2 WHERE id = $1", [documentId, back]);

        const released = Array.isArray(detail.releasedEvents)
          ? (detail.releasedEvents as Array<{ id?: unknown }>)
              .map((e) => Number(e?.id)).filter((n) => Number.isFinite(n))
          : [];
        let restoredEvents = 0;
        const skippedEvents: number[] = [];
        if (released.length) {
          const back2 = await client.query(
            `UPDATE condition_events SET document_id = $2
              WHERE id = ANY($1::bigint[]) AND status = 'active' AND document_id IS NULL
              RETURNING id`, [released, documentId]);
          restoredEvents = back2.rowCount ?? 0;
          const done = new Set((back2.rows as Array<{ id: number }>).map((e) => Number(e.id)));
          for (const id of released) if (!done.has(id)) skippedEvents.push(id);
        }

        await recordAudit(client, {
          actor, action: "document.unvoid", targetType: "document", targetId: documentId,
          detail: { documentNo: row.document_no, to: back, reason: note,
                    ...(restoredEvents ? { restoredEvents } : {}),
                    ...(skippedEvents.length ? { skippedEvents } : {}) }
        });
        return { id: documentId, documentNo: row.document_no, status: back,
                 restoredEvents, skippedEvents };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 出していない文書を捨てる。
   *
   * 直す作業は途中の産物を残す。訂正版を作りかけて別の直し方にした下書き、
   * 選ぶ条件を間違えて作り直した下書き。行としては残り続け、文書の一覧で
   * 本物に紛れる。
   *
   * **一度でも発行したものは捨てない。** 番号を振って出した事実そのものが
   * 記録で、無効にしてあっても「何を相手に出したか」を追う手がかりになる。
   * 番号を持っているか、いま発行済み・差し替え済みなら断る。
   *
   * 実績が結びついたままなら断る。外してから捨てる（黙って外すと、実績の
   * 出どころが理由も分からず消える）。条件の紐づけと送信の記録は文書の一部
   * なので一緒に消える。
   */
  async discardDraft(documentId: number, reason: string, actor: string)
    : Promise<{ deleted: true; documentId: number }> {
    const note = String(reason ?? "").trim();
    if (!note) throw new DomainError("VALIDATION", "捨てる理由を書いてください");
    try {
      return await inTransaction(this.database, async (client) => {
        const head = await client.query(
          `SELECT d.id, d.document_no, d.status, d.supersedes_id,
                  (SELECT count(*)::int FROM condition_events e WHERE e.document_id = d.id) AS events,
                  (SELECT count(*)::int FROM matter_communications m WHERE m.document_id = d.id) AS notes,
                  (SELECT count(*)::int FROM documents x WHERE x.supersedes_id = d.id) AS successors
             FROM documents d WHERE d.id = $1 FOR UPDATE`, [documentId]);
        const row = head.rows[0] as {
          document_no: string | null; status: string; supersedes_id: number | null;
          events: number; notes: number; successors: number;
        } | undefined;
        if (!row) throw new DomainError("NOT_FOUND", `文書 ${documentId} が見つかりません`);
        if (row.document_no) {
          throw new DomainError("CONFLICT",
            `${row.document_no} は番号を振って出した文書です。出した記録は消しません`
            + "（要らなくなったなら無効にしてください）");
        }
        if (row.status === "issued" || row.status === "superseded") {
          throw new DomainError("CONFLICT",
            `発行した文書は捨てられません（この文書は ${row.status}）`);
        }
        if (Number(row.events ?? 0) > 0) {
          throw new DomainError("CONFLICT",
            `この文書には実績が ${row.events} 件結びついています。`
            + "先に実績の側から外してください");
        }
        // やり取りの記録と、この文書を退かせる版。どちらも消すと指す先を失う。
        if (Number(row.notes ?? 0) > 0) {
          throw new DomainError("CONFLICT",
            `この文書にはやり取りの記録が ${row.notes} 件ぶら下がっています。`
            + "出していない文書のはずなので、案件の記録を確かめてください");
        }
        if (Number(row.successors ?? 0) > 0) {
          throw new DomainError("CONFLICT", "この文書を退かせる版があります。先にそちらを片づけてください");
        }
        await client.query("DELETE FROM documents WHERE id = $1", [documentId]);
        await recordAudit(client, {
          actor, action: "document.discard", targetType: "document", targetId: documentId,
          detail: { status: row.status, reason: note,
                    ...(row.supersedes_id ? { supersedesId: Number(row.supersedes_id) } : {}) }
        });
        return { deleted: true, documentId };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 訂正版を作る。発行済みの文書を下書きとして作り直す。
   *
   * 元の文書は消さない。新しい文書から supersedes_id で繋ぎ、理由を持たせる。
   * 条件・実績・手入力を引き継ぐので、そのまま直して発行し直せる。値は発行時に
   * 条件から引き直すため、条件を直してから作り直せば新しい値で出る。
   * 条件の紐づけは差し替えられるようにしてある（間違った条件を指していたとき）。
   *
   * **元が退くのは訂正版を発行した瞬間**（issue の中）。ここではまだ退かせない。
   * 先に退かせると、下書きを捨てたときに有効な版がゼロになる。
   *
   * 発行済みの文書そのものは書き換えない（出したものの記録なので）。
   * 直す唯一の道がこれになる。
   */
  async reissue(
    documentId: number, reason: string, actor: string,
    conditionIds?: number[]
  ): Promise<{ id: number; supersedesId: number }> {
    const note = String(reason ?? "").trim();
    if (!note) {
      throw new DomainError("VALIDATION", "作り直す理由を書いてください");
    }
    try {
      return await inTransaction(this.database, async (client) => {
        const head = await client.query(
          `SELECT id, document_no, status, template_version_id, matter_id, agreement_id, manual_inputs
             FROM documents WHERE id = $1 FOR UPDATE`, [documentId]);
        const row = head.rows[0] as Record<string, any> | undefined;
        if (!row) throw new DomainError("NOT_FOUND", `文書 ${documentId} が見つかりません`);
        if (row.status !== "issued") {
          throw new DomainError("CONFLICT",
            `発行済みの文書だけ作り直せます（この文書は ${row.status}）`);
        }
        if (!row.template_version_id) {
          throw new DomainError("VALIDATION",
            "テンプレートを持たない取込文書は作り直せません。新しく登録してください");
        }
        // 発注書も、ほかの文書と同じく文書だけの訂正版を作れる（2026-12-24。誤記・文言の訂正。docs/v3-outsourcing-orders.md §4）。
        // 台帳を入れたとき（2026-12-01）に発注書だけ断るようにしていたが、文言の直しのたびに版を無効にして台帳から出し直す
        // ことになり、訂正の手段が無くなっていた。台帳から出した版の訂正版は、決定のときに台帳の版（order_id・版の番号・写し）を
        // 引き継ぐ（supersede）。取引の条件（数量・単価・納期など）を変えるのは、いままでどおり台帳の補充・変更。
        const fromLedger = (row.manual_inputs as Record<string, unknown> | null)?._orderLedger === true;
        // 訂正版の下書きが1つでも開いていたら、もう1枚作らせない。
        // 溜めても発行できるのは1枚だけ（発行した時点でこの版は退く）なので、
        // 残りは行き場のない下書きになる。
        const open = await client.query(
          `SELECT id FROM documents
            WHERE supersedes_id = $1 AND status = 'draft' LIMIT 1`, [documentId]);
        if (open.rows.length) {
          throw new DomainError("CONFLICT",
            `この文書にはもう訂正版の下書きがあります（#${(open.rows[0] as { id: number }).id}）。` +
            "それを直して発行してください");
        }

        // 訂正版は条件を直した結果を載せるためのものなので、元の版の明細（items）は写さない（A-104）。
        // 写すと手入力の明細として固定され、条件を直しても金額が変わらなかった。欄の手入力・経費・手数料は写す。
        // 元の版が一緒に退かせた文書の控え（_supersedesExtra）も写さない。訂正版が退かせるのは元の版だけ。
        // 台帳から出した発注書は明細も写す：明細は台帳の値を重ねたもの（未定の事項・確定や変更の印・定期払いの回数）で、
        // 条件だけからは組み直せない。写さないと、訂正版から未定の事項や印が消える。
        const { items: sourceItems, _supersedesExtra: _droppedExtra, ...carriedInputs } = (row.manual_inputs ?? {}) as Record<string, unknown>;
        if (fromLedger && sourceItems !== undefined) carriedInputs.items = sourceItems;
        // 自動で組んだ特約も写さない（写すと条件を直しても特約が変わらない）。人が書いた特約はそのまま。A-105
        if (isAutoInLieuTerms(carriedInputs.SPECIAL_TERMS)) delete carriedInputs.SPECIAL_TERMS;
        const created = await client.query(
          `INSERT INTO documents (template_version_id, matter_id, agreement_id, status,
                                  manual_inputs, supersedes_id, supersede_reason)
           VALUES ($1, $2, $3, 'draft', $4::jsonb, $5, $6) RETURNING id`,
          [row.template_version_id, row.matter_id, row.agreement_id,
           JSON.stringify(carriedInputs), documentId, note]);
        const newId = Number((created.rows[0] as { id: number }).id);
        // 元の版の依頼（デイリータスク）も引き継ぐ。作業の進み具合と担当者が元と同じように入る。
        await client.query(
          `INSERT INTO intake_request_links (request_id, target_type, target_id, created_by)
           SELECT request_id, 'document', $2, $3 FROM intake_request_links
            WHERE target_type = 'document' AND target_id = $1
           ON CONFLICT DO NOTHING`, [documentId, newId, actor]);

        if (conditionIds && conditionIds.length) {
          // 条件を指定し直した。実在と重複だけ確かめて、その並びで繋ぐ。
          const unique = await this.followRevisions(client, [...new Set(conditionIds.map((n) => Number(n)))]);
          const found = await client.query(
            "SELECT id FROM conditions WHERE id = ANY($1::bigint[])", [unique]);
          if (found.rows.length !== unique.length) {
            const known = new Set((found.rows as Array<{ id: number }>).map((r) => Number(r.id)));
            throw new DomainError("NOT_FOUND",
              `条件が見つかりません：${unique.filter((id) => !known.has(id)).join(", ")}`);
          }
          await this.linkConditions(client, newId, unique);
        } else {
          // 既定は引き継ぎ。参照方向は文書→条件なので、行を複製する。
          await client.query(
            `INSERT INTO document_conditions (document_id, condition_id, line_no)
             SELECT $2, dc.condition_id, dc.line_no
               FROM document_conditions dc
              WHERE dc.document_id = $1
             ON CONFLICT (document_id, condition_id) DO NOTHING`, [documentId, newId]);
          // 旧版・無効の条件は、新しい方（今の版・同じ作品と相手先の生きている条件）に付け替える。
          // 新しい方の無い無効の条件は外す（載せたままだと決定で「無効または旧版の条件は文書にできません」と止まる）。
          const copied = (await client.query(
            "SELECT condition_id FROM document_conditions WHERE document_id = $1 ORDER BY line_no", [newId]))
            .rows.map((x) => Number((x as { condition_id: number }).condition_id));
          const followed = await this.followRevisions(client, copied);
          const stillVoid = followed.length ? new Set((await client.query(
            "SELECT id FROM conditions WHERE id = ANY($1::bigint[]) AND status = 'void'", [followed]))
            .rows.map((x) => Number((x as { id: number }).id))) : new Set<number>();
          const kept = followed.filter((id) => !stillVoid.has(id));
          if (kept.join(",") !== copied.join(",")) {
            await client.query("DELETE FROM document_conditions WHERE document_id = $1", [newId]);
            await this.linkConditions(client, newId, kept);
            await recordAudit(client, {
              actor, action: "document.conditions_revised", targetType: "document", targetId: newId,
              detail: { from: copied, to: kept, dropped: followed.filter((id) => stillVoid.has(id)) }
            });
          }
        }

        // 元はまだ退かせない。訂正版を発行した瞬間に入れ替える（issue の中）。
        // ここで退かせると、下書きを捨てたときに有効な版がゼロになる。
        await recordAudit(client, {
          actor, action: "document.reissue", targetType: "document", targetId: documentId,
          detail: { documentNo: row.document_no, newDocumentId: newId, reason: note,
                    ...(conditionIds?.length ? { conditionIds } : {}) }
        });
        return { id: newId, supersedesId: documentId };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 下敷きにして次の文書を作る。
   *
   * 訂正版（reissue）と違い、前の文書は退かない。発注書を決めたあとに同じ
   * 条件・同じ手入力で検収書を起こす、契約書から覚書を起こす、といった
   * 「次の書類」の入口。ひな形を変えられるのがここの要点で、変えないなら
   * 同じひな形の別の1枚になる（複数回発注するときなど）。
   *
   * 引き継ぐのは 条件明細・案件・合意・手入力。実績は引き継がない（次の書類が
   * どの実績についてかは、作るときに選ぶ）。手入力はひな形が違えば使われない
   * 項目も混ざるが、同じ名前の項目（担当者・部署など）はそのまま埋まる。
   */
  async derive(
    documentId: number,
    input: { templateKey?: string | null; conditionIds?: number[] },
    actor: string
  ): Promise<{ id: number; baseId: number; templateKey: string }> {
    try {
      return await inTransaction(this.database, async (client) => {
        const head = await client.query(
          `SELECT d.id, d.document_no, d.status, d.template_version_id, d.matter_id,
                  d.agreement_id, d.manual_inputs, t.template_key
             FROM documents d
             LEFT JOIN document_template_versions tv ON tv.id = d.template_version_id
             LEFT JOIN document_templates t ON t.id = tv.template_id
            WHERE d.id = $1`, [documentId]);
        const row = head.rows[0] as Record<string, any> | undefined;
        if (!row) throw new DomainError("NOT_FOUND", `文書 ${documentId} が見つかりません`);
        if (row.status === "void") {
          throw new DomainError("CONFLICT", "無効にした文書は下敷きにできません");
        }
        const templateKey = String(input.templateKey ?? row.template_key ?? "").trim();
        if (!templateKey) {
          throw new DomainError("VALIDATION",
            "ひな形を持たない取込文書を下敷きにするときは、ひな形を選んでください");
        }
        // 下敷きと同じひな形でも、版は現行のものを使う（古い版で新しい書類を作らない）。
        const template = await this.repository.templateSource(client, { templateKey });
        if (template.category === "partial") {
          throw new DomainError("VALIDATION",
            `${templateKey} は他のひな形に差し込む部品で、単独では作れません`);
        }

        const created = await client.query(
          `INSERT INTO documents (template_version_id, matter_id, agreement_id, status, manual_inputs)
           VALUES ($1, $2, $3, 'draft', $4::jsonb) RETURNING id`,
          [template.templateVersionId, row.matter_id, row.agreement_id,
           JSON.stringify(row.manual_inputs ?? {})]);
        const newId = Number((created.rows[0] as { id: number }).id);

        if (input.conditionIds && input.conditionIds.length) {
          const unique = await this.followRevisions(client, [...new Set(input.conditionIds.map((n) => Number(n)))]);
          const found = await client.query(
            "SELECT id FROM conditions WHERE id = ANY($1::bigint[])", [unique]);
          if (found.rows.length !== unique.length) {
            const known = new Set((found.rows as Array<{ id: number }>).map((r) => Number(r.id)));
            throw new DomainError("NOT_FOUND",
              `条件が見つかりません：${unique.filter((id) => !known.has(id)).join(", ")}`);
          }
          await this.assertConditionsIssuable(client, unique);
          await this.linkConditions(client, newId, unique);
        } else {
          await client.query(
            `INSERT INTO document_conditions (document_id, condition_id, line_no)
             SELECT $2, condition_id, line_no FROM document_conditions WHERE document_id = $1
             ON CONFLICT (document_id, condition_id) DO NOTHING`, [documentId, newId]);
        }

        await recordAudit(client, {
          actor, action: "document.derive", targetType: "document", targetId: newId,
          detail: { baseDocumentId: documentId, baseDocumentNo: row.document_no,
                    templateKey, fromTemplateKey: row.template_key ?? null }
        });
        return { id: newId, baseId: documentId, templateKey };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 同じ条件に付いた決定済みの条件書・契約書を一本化する：keep を残し、drops を差し替え済みにする（overlap.ts）。
   * 退かせるのは、宛先が同じで、条件明細がすべて keep に載っている文書だけ。実績の繋がりは keep へ移る。
   * 退かせた文書の合意は、ほかに使われていなければ終了にする（条件明細は keep の合意へ移す）。
   */
  async retireOverlapping(keepId: number, dropIds: number[], actor: string)
    : Promise<{ keep: number; keepNo: string | null; retired: Array<{ id: number; documentNo: string | null }>;
                closedAgreements: Array<{ id: number; agreementNo: string | null }> }> {
    const ids = [...new Set(dropIds.filter((x) => x !== keepId))];
    if (!ids.length) throw new DomainError("VALIDATION", "退かせる文書を選んでください");
    try {
      return await inTransaction(this.database, async (client) => {
        await client.query("SELECT id FROM documents WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE", [[keepId, ...ids]]);
        const docs = await loadOverlapDocs(client, [keepId, ...ids]);
        const keep = docs.find((d) => d.id === keepId);
        if (!keep) throw new DomainError("CONFLICT", "残す文書が、決定済みの条件書・契約書ではありません。一覧を読み直してください");
        const keepNo = keep.documentNo ?? `#${keepId}`;
        const retired: Array<{ id: number; documentNo: string | null }> = [];
        for (const id of ids) {
          const drop = docs.find((d) => d.id === id);
          if (!drop) throw new DomainError("CONFLICT", `文書 ${id} は、決定済みの条件書・契約書ではありません。一覧を読み直してください`);
          const blockers = retireBlockers(keep, drop);
          if (blockers.length) throw new DomainError("CONFLICT", `${drop.documentNo ?? `#${id}`} は退かせられません：${blockers.join("／")}`);
          await this.supersede(client, id, keepId, keepNo, RETIRE_REASON(keep.documentNo), actor);
          retired.push({ id, documentNo: drop.documentNo });
        }
        // 退かせた文書から keep を辿れるように、keep に控える（1 通にまとめたときと同じ控え。一覧の「差し替え先」に出る）。
        await client.query(
          `UPDATE documents SET manual_inputs = jsonb_set(manual_inputs, '{_supersedesExtra}',
                  (SELECT COALESCE(jsonb_agg(DISTINCT v), '[]'::jsonb)
                     FROM (SELECT jsonb_array_elements(CASE WHEN jsonb_typeof(manual_inputs->'_supersedesExtra') = 'array'
                                                            THEN manual_inputs->'_supersedesExtra' ELSE '[]'::jsonb END) AS v
                           UNION SELECT to_jsonb(x) FROM unnest($2::bigint[]) x) u))
            WHERE id = $1`, [keepId, ids]);
        const head = (await client.query("SELECT agreement_id FROM documents WHERE id = $1", [keepId])).rows[0] as { agreement_id?: unknown } | undefined;
        const keepAgreement = int(head?.agreement_id);
        let closedAgreements: Array<{ id: number; agreementNo: string | null }> = [];
        if (keepAgreement) {
          // 条件明細を keep の合意へ移す（相手が同じ合意どうしだけ）。移さないと旧い合意が空にならず、終了にできない。
          await client.query(
            `UPDATE conditions c SET agreement_id = $1, updated_at = now()
              WHERE c.id IN (SELECT dc.condition_id FROM document_conditions dc WHERE dc.document_id = $2)
                AND c.agreement_id <> $1
                AND c.agreement_id IN (SELECT a.id FROM documents d JOIN agreements a ON a.id = d.agreement_id
                                        WHERE d.id = ANY($3::bigint[])
                                          AND COALESCE(a.kind, 'master') IN ('supplement', 'standalone')
                                          AND a.counterparty_id = (SELECT n.counterparty_id FROM agreements n WHERE n.id = $1))`,
            [keepAgreement, keepId, ids]);
          closedAgreements = await closeRepaperedAgreements(client, {
            documentId: keepId, documentNo: keepNo, oldDocumentIds: ids, newAgreementId: keepAgreement,
            note: `同じ条件の文書 ${keepNo} に一本化したので終了` }, actor);
        }
        return { keep: keepId, keepNo: keep.documentNo, retired, closedAgreements };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 前の版を退かせる。訂正版の発行と同じトランザクションで走る。
   *
   * 実績（condition_events.document_id）も一緒に移す。移さないと、実績が
   * 前の版に取られたままになり、「すでに別の文書に結びついています。作り直す
   * なら先にその文書を無効にしてください」で止まる。それが差し替えを2手に
   * していた原因なので、ここで引き取る。
   */
  private async supersede(
    client: Queryable, oldId: number, newId: number,
    newDocumentNo: string, reason: string | null, actor: string
  ): Promise<(Awaited<ReturnType<typeof correctionToLedger>> & { orderId: number }) | null> {
    const old = await client.query(
      "SELECT id, document_no, status FROM documents WHERE id = $1 FOR UPDATE", [oldId]);
    const row = old.rows[0] as { document_no: string | null; status: string } | undefined;
    if (!row) throw new DomainError("NOT_FOUND", `差し替える元の文書 ${oldId} が見つかりません`);
    // 元がすでに無効・差し替え済みなら、退かせるものが無い。訂正版は普通に出す。
    if (row.status !== "issued") return null;

    let ledgerSync: (Awaited<ReturnType<typeof correctionToLedger>> & { orderId: number }) | null = null;
    const moved = await client.query(
      `UPDATE condition_events SET document_id = $2 WHERE document_id = $1 RETURNING id`,
      [oldId, newId]);
    await client.query("UPDATE documents SET status = 'superseded' WHERE id = $1", [oldId]);
    // 発注台帳の版の訂正版：台帳の版（どの台帳の第何版か・発行した時点の写し）を引き継ぐ。引き継がないと、台帳から見て
    // 生きている版が無くなり、次の発行が当初の発注に戻る。訂正版で直した値は、このあと台帳の欄・条件明細・写しに当てる。
    const carried = await client.query(
      `UPDATE documents n SET order_id = o.order_id, revision_no = o.revision_no, revision_kind = o.revision_kind,
                              order_snapshot = o.order_snapshot
         FROM documents o
        WHERE n.id = $2 AND o.id = $1 AND o.order_id IS NOT NULL AND n.order_id IS NULL
        RETURNING n.order_id`, [oldId, newId]);
    // 発注書の個別契約の器が元の版を指していれば、訂正版へ付け替える（差し替え済みの文書を指したままにしない）。
    if (carried.rows.length) {
      await client.query(`UPDATE agreements SET order_document_id = $2, updated_at = now()
          WHERE order_document_id = $1 AND NOT EXISTS (SELECT 1 FROM agreements x WHERE x.order_document_id = $2)`, [oldId, newId]);
      // 訂正版で直した値（単価・数量・納期・仕様・発注全体の欄など）を、台帳の欄と条件明細にも書く。写しにも当てるので、
      // 台帳から見て「前回の版から変わったところ」にはならない（3 か所の値がそろう。orders/sync.ts）。
      const orderId = Number((carried.rows[0] as { order_id: number }).order_id);
      ledgerSync = { orderId, ...(await correctionToLedger(client, { orderId, oldDocumentId: oldId, newDocumentId: newId, newDocumentNo, actor })) };
    }
    // 店舗イベント審判の訂正版：下書きで作った新しい条件明細を有効に、元の条件明細を無効にする（控えのある文書だけ）。
    await swapStoreEventConditions(client, newId, newDocumentNo, row.document_no, actor);

    await recordAudit(client, {
      actor, action: "document.supersede", targetType: "document", targetId: oldId,
      detail: {
        documentNo: row.document_no, replacedBy: newId, replacedByNo: newDocumentNo,
        reason,
        // 何件動いたかだけでは、あとからその実績を辿れない。訂正版で移った
        // 実績は無効化で外れた実績と同じくらい追う値打ちがあるので、id を残す
        // （実データの調査で、1007 → 1008 の移動だけ跡が無く読めなかった）。
        movedEvents: moved.rows.length,
        movedEventIds: (moved.rows as Array<{ id: number }>).map((e) => Number(e.id))
      }
    });
    return ledgerSync;
  }

  /**
   * 下書きのひな形の版を現行版に付け替える。改訂前に作った下書きが古い版の
   * まま紙になるのを防ぐ。現行版が同じか無ければそのまま。使う版 id を返す。
   */
  private async rebindToCurrentVersion(client: Queryable, documentId: number, versionId: number): Promise<number> {
    const r = await client.query(
      `SELECT t.current_version_id
         FROM document_templates t JOIN document_template_versions tv ON tv.template_id = t.id
        WHERE tv.id = $1`, [versionId]);
    const current = (r.rows[0] as { current_version_id: number | null } | undefined)?.current_version_id;
    if (!current || Number(current) === versionId) return versionId;
    await client.query("UPDATE documents SET template_version_id = $2 WHERE id = $1", [documentId, Number(current)]);
    return Number(current);
  }

  /** 発行済み文書を、そのときの版と焼き付けた値で描き直す。 */
  async renderIssued(documentId: number): Promise<{ html: string; documentNo: string | null }> {
    const document = await this.repository.find(documentId);
    if (!document) throw new DomainError("NOT_FOUND", `文書 ${documentId} が見つかりません`);
    if (!document.templateVersionId) {
      throw new DomainError("VALIDATION", "テンプレートを持たない文書は描画できません");
    }
    const template = await this.repository.templateSource(this.database, {
      versionId: document.templateVersionId
    });
    const partials = await this.repository.partials();
    return {
      html: renderDocumentHtml(template.htmlSource, hideRevisionSuffix(document.renderedValues), partials),
      documentNo: document.documentNo
    };
  }

  /**
   * プレビューに出す番号。訂正版なら、決定で付く番号の紙に出る形（本体＋改訂の印）を先に見せる。
   * 新規は決定時に採番するので、その旨を置く。
   */
  private async previewNumber(input: Omit<DraftInput, "manualInputs">, manual: Record<string, unknown>): Promise<string> {
    // 台帳から出す海外向けの発注書（英文）のプレビューは、採番前の断りも英語で置く。
    if (!input.supersedesId && input.templateKey === "intl_purchase_order" && manual._orderLedger === true) return PREVIEW_NUMBER_EN;
    if (!input.supersedesId) return PREVIEW_NUMBER;
    const prev = str(((await this.database.query("SELECT document_no FROM documents WHERE id = $1",
                                                 [input.supersedesId])).rows[0] as { document_no?: string } | undefined)?.document_no);
    if (!prev) return PREVIEW_NUMBER;
    return printedDocumentNumber(await nextRevisionNumber(this.database, prev), showRevisionOf(manual), /^intl_/.test(String(input.templateKey ?? "")) ? "en" : "ja");
  }

  private async buildContext(
    client: Queryable, input: Omit<DraftInput, "manualInputs">, documentNumber: string | null,
    /**
     * 遡及の決定日。本文の日付も、条件のどの版を使うかも、この日で決まる。
     * 渡さないと紙の日付だけ過去で、中身は今日の版・今日の日付になる。
     */
    issuedOn: string | null = null,
    /** 人が選んだ当社担当者（manual_inputs._ownerStaffId）。案件・作業の担当より優先。 */
    ownerStaffId: number | null = null,
    /** 人が文書フォームで選んだ発注書番号・個別契約番号。自動で辿った値より優先。 */
    refs: ChosenRefs = {}
  ) {
    const context = await this.contexts.build({
      conditionIds: input.conditionIds,
      agreementId: input.agreementId ?? null,
      matterId: input.matterId ?? null,
      requestId: input.requestId ?? null,
      ownerStaffId,
      payeePartyId: refs.payeePartyId ?? null,
      partyId: refs.partyId ?? null,
      eventIds: input.eventIds ?? [],
      royalty: input.royalty ?? null,
      taxRounding: refs.taxRounding ?? null,
      ...(refs.orderLedger ? { skipSchedules: true } : {}),
      issuedOn,
      documentNumber
    }, client);
    await this.contexts.attachScopes(client, context.conditions);
    // 検収書の見出しの発注番号。選んでいればそれを出す（legacy-variables の parent_po_number）。
    if (refs.parentPoNo) (context as unknown as Record<string, unknown>).parentPoNo = refs.parentPoNo;
    // 計算書の「契約番号」は イン側の 基本契約 / 個別契約 の番号を並べる（明細の対象契約と同じ、
    // royalty/in-contract.ts）。発注書など他のひな形は従来どおり基本契約の番号だけ（legacy-variables）。
    if (isStatementTemplate(input.templateKey) && input.conditionIds.length) {
      const ref = await inContractRef(client, input.conditionIds[0],
        { masterAgreementId: input.agreementId ?? null, termsNo: refs.termsNo ?? null,
          // 共著の取り分の計算書は、受取人宛ての契約書・条件書の番号を出す（代表の契約ではない）。
          payeePartyId: refs.payeePartyId ?? null });
      (context as unknown as Record<string, unknown>).contractRefText = ref.number || null;
    }
    // 計算書の詳細書類（別紙）：実績が指す許諾先（OUT 条件）と、その発売前の報告（242）。
    // OUT 条件の計算書（許諾先宛て）なら、その条件そのもの。出すかどうかは文書の欄「詳細書類」で決める（royalty-patch）。
    if (isStatementTemplate(input.templateKey)) {
      const ctx = context as unknown as { events?: Array<{ outCondition?: { id?: number } | null }>; conditions?: Array<{ id: number; direction?: string }> };
      const outIds = [
        ...(ctx.events ?? []).map((e) => Number(e.outCondition?.id)),
        ...(ctx.conditions ?? []).filter((c) => c.direction === "out").map((c) => Number(c.id))
      ].filter((n) => Number.isFinite(n) && n > 0);
      (context as unknown as Record<string, unknown>).releaseDetails = await loadReleaseDetails(client, outIds);
    }
    // 出版の条件書：一括払い（244）の回を条件に付ける（一覧の欄・備考・第４条・第５条）。
    if (isPubTermsTemplate(input.templateKey)) {
      await attachLumpInstallments(client, ((context as unknown as { conditions?: Array<Record<string, unknown>> }).conditions ?? []));
    }
    // 番号の出し方（当社／相手方／両方。A-072）。組み上がった文脈の引用番号を 1 か所で置き換える。
    const mode = refNoModeOf(refs.refNoMode);
    if (mode !== "ours") {
      const ctx = context as unknown as Record<string, any>;
      const nos = await loadCounterpartyNos(client, {
        agreementIds: [input.agreementId, ctx.agreement?.id, ctx.masterAgreement?.id],
        conditionIds: input.conditionIds, numbers: [refs.parentPoNo, refs.termsNo]
      });
      applyRefNoMode(ctx, mode, nos);
    }
    return context as unknown as Record<string, unknown>;
  }

  /** 条件が載っている案件。1つに決まるときだけ返す。 */
  private async matterOfConditions(client: Queryable, conditionIds: number[]): Promise<number | null> {
    if (!conditionIds.length) return null;
    const r = await client.query(
      `SELECT DISTINCT matter_id FROM matter_links
        WHERE target_type = 'condition' AND target_ref = ANY($1::text[])`,
      [conditionIds.map(String)]);
    return r.rows.length === 1 ? Number((r.rows[0] as { matter_id: number }).matter_id) : null;
  }

  private async linkConditions(client: Queryable, documentId: number, conditionIds: number[]) {
    for (const [index, conditionId] of conditionIds.entries()) {
      await client.query(
        `INSERT INTO document_conditions (document_id, condition_id, line_no)
         VALUES ($1, $2, $3) ON CONFLICT (document_id, condition_id) DO NOTHING`,
        [documentId, conditionId, index + 1]
      );
    }
  }

  /**
   * 改訂で旧版（superseded）になった条件を、いまの版（superseded_by_id の先）に付け替える。
   *
   * 実績のある条件を直すと改訂（新しい行）になり、旧版を繋いだ下書きは「旧版の条件は文書にできません」で
   * 決定できなくなっていた。実績は旧版に付いたまま系列で突き合わせるので、条件だけ新版へ寄せればよい。
   * 無効（void）はそのまま返す（assertConditionsIssuable が止める）。順番は保ち、同じ版に寄った重複は 1 つにする。
   */
  private async followRevisions(client: Queryable, conditionIds: number[]): Promise<number[]> {
    const unique = [...new Set(conditionIds.map((n) => Math.trunc(Number(n))))].filter((n) => n > 0);
    if (!unique.length) return [];
    const r = await client.query(
      `WITH RECURSIVE chain AS (
         SELECT c.id AS start_id, c.id, c.superseded_by_id, 0 AS depth
           FROM conditions c WHERE c.id = ANY($1::bigint[])
         UNION ALL
         SELECT ch.start_id, n.id, n.superseded_by_id, ch.depth + 1
           FROM chain ch JOIN conditions n ON n.id = ch.superseded_by_id
          WHERE ch.depth < 50
       )
       SELECT DISTINCT ON (start_id) start_id, id FROM chain ORDER BY start_id, depth DESC`, [unique]);
    const latest = new Map((r.rows as Array<{ start_id: number; id: number }>).map((x) => [Number(x.start_id), Number(x.id)]));
    // 無効にした条件は、同じ 作品 × 相手先 × 向き × 種類 × 利用形態 × パート の生きている条件（重複を 1 本にしたときの
    // 残した側。いちばん新しいもの）に置き換える。無ければそのまま（決定で断る）。
    const successors = await voidSuccessors(client, [...new Set([...unique, ...latest.values()])]);
    const out: number[] = [];
    for (const id of unique) {
      const current = latest.get(id) ?? id;
      const to = successors.get(current) ?? current;
      if (!out.includes(to)) out.push(to);
    }
    return out;
  }

  /** 無効・旧版の条件からは文書を出さない。 */
  private async assertConditionsIssuable(client: Queryable, conditionIds: number[]) {
    if (!conditionIds.length) return;
    const r = await client.query(
      `SELECT id, condition_no, status FROM conditions
        WHERE id = ANY($1::bigint[]) AND status IN ('void', 'superseded')`,
      [conditionIds]
    );
    if (r.rows.length) {
      const names = r.rows.map((c: Record<string, any>) => c.condition_no ?? `#${c.id}`).join("、");
      throw new DomainError("CONFLICT", `無効または旧版の条件は文書にできません: ${names}`);
    }
  }
}

/** 文書フォームで人が選んだ番号（manual_inputs の内部の名前）。 */
export interface ChosenRefs {
  parentPoNo?: string | null; termsNo?: string | null;
  /**
   * 発注台帳から作る文書（manual_inputs._orderLedger）。明細は条件そのもので組み、予定の回（condition_schedules）からは
   * 組まない。台帳は受領のたびに回を立てるので、回から組むと発注書の明細が受領の回に化ける（orders/receipt.ts）。
   */
  orderLedger?: boolean;
  /** 共著の取り分（A-068）。計算書の受取人（manual_inputs._payeePartyId）。宛名・口座・源泉がこの人になる。 */
  payeePartyId?: number | null;
  /**
   * 条件も契約も無い文書（まだ作っていない基本契約の基本契約書）の試算で、相手先
   * （manual_inputs._partyId）。契約が決まれば契約の相手先が使われる。
   */
  partyId?: number | null;
  /** 番号の出し方（manual_inputs._refNoMode）。当社番号／相手方番号／両方。A-072 */
  refNoMode?: RefNoMode | null;
  /** 消費税の端数処理（manual_inputs.tax_rounding）。検収書・役務提供完了通知書で選ぶ。 */
  taxRounding?: TaxRounding | null;
}

/** 文案の既定（特約）にも「対象」の選び直し（A-085）を渡す。束縛の結果には欄の値しか無い。 */
export function withCoversKey(values: Record<string, unknown>, manual: Record<string, unknown> | null | undefined): Record<string, unknown> {
  // 文案を組むのに要る内部の手入力も渡す：利用許諾料で払う品目（_inLieuCovers）と、発注台帳の「本件業務の特約」
  // （_orderSpecialTerms。orders/service.ts）。後者を渡していなかったので、台帳に書いた特約が紙に出ていなかった（2026-12-07）。
  return {
    ...values,
    ...(Array.isArray(manual?._inLieuCovers) ? { _inLieuCovers: manual!._inLieuCovers } : {}),
    ...(typeof manual?._orderSpecialTerms === "string" ? { _orderSpecialTerms: manual._orderSpecialTerms } : {})
  };
}

export function chosenRefs(manual: Record<string, unknown> | null | undefined): ChosenRefs {
  const text = (v: unknown) => { const t = String(v ?? "").trim(); return t || null; };
  return { parentPoNo: text(manual?._parentPoNo), termsNo: text(manual?._termsNo),
           payeePartyId: int(manual?._payeePartyId), partyId: int(manual?._partyId),
           refNoMode: manual?._refNoMode === undefined ? null : refNoModeOf(manual._refNoMode),
           taxRounding: taxRoundingOf(manual?.[TAX_ROUNDING_INPUT]),
           ...(manual?._orderLedger === true ? { orderLedger: true } : {}) };
}

/**
 * 画面の文書フォームが持たない手入力（オブジェクトの値）。フォームは文字の値だけを持ち直すので、
 * 保存・プレビューで送り直すと消える。下書きに残っているものを引き継ぐ（送ってきた値があればそちらが勝つ）。
 *   _amend … 変更合意書の明細（fee-amendment.ts。専用の欄で直す）
 */
const SERVER_HELD_INPUTS = ["_amend"];
/**
 * 発注台帳から出した発注書の訂正版（下書き）が持つ、台帳の値：台帳から出した印（_orderLedger）・未定の事項・補充や変更の書面の中身・
 * 差し替え元・台帳の特約・担当者など（_ で始まる名前）と、台帳の値を重ねた明細（items）・通知先の追加。
 * フォームが送り直さないと紙から未定の事項や印が消えるので、下書きに残っているものを引き継ぐ。
 */
const LEDGER_HELD_INPUTS = ["items", "notice_contacts"];
/** 文書のフォームが自分で持つ、_ で始まる値（フォームで変えられる）。 */
const FORM_OWNED_INPUTS = new Set(["_eventIds", "_ownerStaffId", "_parentPoNo", "_inLieuCovers", "_termsNo", "_refNoMode", "_showRevision",
                                   "_payeePartyId", "_partyId", "_supersedesExtra"]);
async function serverHeldInputs(q: Queryable, documentId: number, incoming: Record<string, unknown>): Promise<Record<string, unknown>> {
  const row = (await q.query("SELECT manual_inputs FROM documents WHERE id = $1", [documentId])).rows[0] as
    { manual_inputs?: Record<string, unknown> | null } | undefined;
  const stored = row?.manual_inputs ?? {};
  const out: Record<string, unknown> = {};
  const missing = stored._orderLedger === true ? [...SERVER_HELD_INPUTS, ...LEDGER_HELD_INPUTS] : SERVER_HELD_INPUTS;
  for (const k of missing) if (incoming[k] === undefined && stored[k] !== undefined) out[k] = stored[k];
  // 台帳の印・未定の事項・補充や変更の書面の中身は、フォームが文字にして送り直しても（_orderLedger が "true" になる）下書きの値のまま。
  if (stored._orderLedger === true) {
    for (const k of Object.keys(stored)) if (k.startsWith("_") && !FORM_OWNED_INPUTS.has(k)) out[k] = stored[k];
  }
  return out;
}
