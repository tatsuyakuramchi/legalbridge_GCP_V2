import { withSettledLines } from "./settled-line.js";
import type { Queryable, Transactable } from "../core/db.js";
import { readPubFeeMode } from "../documents/pub-lump.js";
import { dateStr, int, num, str } from "../core/db.js";
import { DomainError, translate } from "../core/errors.js";
import type {
  ConditionDetail, ConditionRevision, ConditionScope, ConditionShare, ConditionSummary, Direction, LicenseFeeBasis, ScopeType
} from "../core/model.js";
import { loadShares } from "../royalty/shares.js";
import { SETTLEMENT_COLUMNS, SETTLEMENT_LATERAL_SQL, settlementOf } from "./settlement.js";
import { isSettlementCycle, isSettlementMode } from "./settlement-mode.js";
import { rootAgreementJoin } from "./contracts.js";
import { readSublicenseKind } from "../core/condition-usage.js";

const SUMMARY_COLUMNS = `
  c.id, c.condition_no, c.direction, c.kind, c.name, c.currency, c.pricing_model,
  c.rate_ppm, c.flat_amount, c.unit_amount, c.quantity, c.mg_amount, c.ag_amount,
  c.term_start, c.term_end, c.delivery_due, c.status, c.effective_from, c.usage_type,
  p.id AS party_id, p.name AS party_name, p.kind AS party_kind,
  -- 共著の取り分（A-068）。一覧に「A 60%・B 40%」と出す。
  (SELECT CASE WHEN c.distribution = 'representative' THEN '代表が分配：' ELSE '' END
          || string_agg(sp.name || ' ' || rtrim(rtrim((s.share_ppm / 10000.0)::numeric::text, '0'), '.') || '%', '・' ORDER BY s.sort_order, s.id)
     FROM condition_shares s JOIN parties sp ON sp.id = s.party_id WHERE s.condition_id = c.id) AS shares_label,
  c.target_party_id, tp.name AS target_party_name,
  w.id AS work_id, w.work_code, w.title AS work_title,
  -- 条件が載っている契約（個別契約・単体契約）と、その親の基本契約。どの契約の行かは一覧でも見えないと、独立した書類に見える。
  ag.id AS agreement_id, ag.agreement_no, ag.title AS agreement_title,
  mg.id AS master_id, mg.agreement_no AS master_no, mg.title AS master_title,
  -- 決着（実績・割当・支払済み・完了扱い）。一覧で「支払済み」を畳むため。
  ${SETTLEMENT_COLUMNS}`;

const SUMMARY_JOINS = `
  FROM conditions c
  LEFT JOIN parties p ON p.id = c.counterparty_id
  LEFT JOIN parties tp ON tp.id = c.target_party_id
  LEFT JOIN works   w ON w.id = c.work_id
  LEFT JOIN agreements ag ON ag.id = c.agreement_id
  ${rootAgreementJoin("c", "mg")}
  ${SETTLEMENT_LATERAL_SQL}`;

function mapSummary(row: Record<string, any>): ConditionSummary {
  return {
    id: Number(row.id),
    conditionNo: str(row.condition_no),
    direction: row.direction as Direction,
    kind: row.kind,
    name: String(row.name ?? ""),
    counterparty: row.party_id
      ? { id: Number(row.party_id), name: String(row.party_name ?? ""), kind: row.party_kind }
      : null,
    targetParty: row.target_party_id
      ? { id: Number(row.target_party_id), name: String(row.target_party_name ?? "") }
      : null,
    work: row.work_id
      ? { id: Number(row.work_id), workCode: str(row.work_code), title: String(row.work_title ?? "") }
      : null,
    agreement: row.agreement_id
      ? { id: Number(row.agreement_id), agreementNo: str(row.agreement_no),
          title: String(row.agreement_title ?? "") }
      : null,
    // 基本契約（個別契約の親）。条件が基本契約・単体契約を直接指していれば agreement と同じなので出さない。
    master: row.master_id && Number(row.master_id) !== Number(row.agreement_id)
      ? { id: Number(row.master_id), agreementNo: str(row.master_no), title: String(row.master_title ?? "") }
      : null,
    currency: String(row.currency ?? "JPY"),
    pricingModel: row.pricing_model,
    ratePpm: int(row.rate_ppm),
    flatAmount: int(row.flat_amount),
    unitAmount: int(row.unit_amount),
    quantity: num(row.quantity),
    mgAmount: int(row.mg_amount),
    agAmount: int(row.ag_amount),
    termStart: dateStr(row.term_start),
    termEnd: dateStr(row.term_end),
    deliveryDue: dateStr(row.delivery_due),
    effectiveFrom: dateStr(row.effective_from),
    status: row.status,
    usageType: (row.usage_type ?? null) as ConditionSummary["usageType"],
    sharesLabel: str(row.shares_label),
    settlement: settlementOf(row)
  };
}

export interface ConditionListQuery {
  keyword?: string;
  direction?: Direction;
  kind?: string;
  workId?: number;
  matterId?: number;
  limit?: number;
  /**
   * 無効化した条件も出す。既定では出さない（使わないものが一覧に混ざる）が、
   * 削除は無効化 → 削除の2段階なので、無効化したものを見る道が無いと消せない。
   */
  includeVoid?: boolean;
  /** 相手先（統合を辿る。統合元に付いた条件も拾う）。案件なしで取引を進めるときに使う。 */
  counterpartyId?: number;
  /** 作品のどれか（作品を複数扱う取引）。 */
  workIds?: number[];
}

export class ConditionRepository {
  constructor(private readonly database: Transactable) {}

  /** id の並びで一覧の形を返す（作業テーブルが、依頼に繋いだ条件をそのまま出すため）。 */
  async findMany(ids: number[]): Promise<ConditionSummary[]> {
    if (!ids.length) return [];
    try {
      const r = await this.database.query(
        `SELECT ${SUMMARY_COLUMNS} ${SUMMARY_JOINS} WHERE c.id = ANY($1::bigint[]) ORDER BY c.id`, [ids]);
      return await withSettledLines(this.database, r.rows.map(mapSummary), (x) => x.id);
    } catch (error) { throw translate(error); }
  }

  async list(query: ConditionListQuery = {}): Promise<ConditionSummary[]> {
    const where: string[] = query.includeVoid ? ["true"] : ["c.status <> 'void'"];
    const params: unknown[] = [];
    const add = (clause: string, value: unknown) => { params.push(value); where.push(clause.replace("$?", `$${params.length}`)); };

    if (query.keyword?.trim()) {
      params.push(`%${query.keyword.trim()}%`);
      const i = params.length;
      where.push(`(c.name ILIKE $${i} OR COALESCE(c.condition_no,'') ILIKE $${i}
                   OR COALESCE(p.name,'') ILIKE $${i} OR COALESCE(w.title,'') ILIKE $${i})`);
    }
    if (query.direction) add("c.direction = $?", query.direction);
    if (query.kind) add("c.kind = $?", query.kind);
    if (query.workId) add("c.work_id = $?", query.workId);
    if (query.workIds?.length) add("c.work_id = ANY($?::bigint[])", query.workIds);
    if (query.counterpartyId) {
      add(`c.counterparty_id IN (SELECT party_id FROM v_party_resolved
                                  WHERE resolved_id = (SELECT resolved_id FROM v_party_resolved WHERE party_id = $?))`,
          query.counterpartyId);
    }
    if (query.matterId) {
      params.push(query.matterId);
      where.push(`EXISTS (SELECT 1 FROM matter_links ml
                           WHERE ml.matter_id = $${params.length}
                             AND ml.target_type = 'condition'
                             AND ml.target_ref = c.id::text)`);
    }
    params.push(Math.min(Math.max(query.limit ?? 200, 1), 500));

    try {
      const result = await this.database.query(
        `SELECT ${SUMMARY_COLUMNS} ${SUMMARY_JOINS}
          WHERE ${where.join(" AND ")}
          ORDER BY c.condition_no DESC NULLS LAST, c.id DESC
          LIMIT $${params.length}`,
        params
      );
      return await withSettledLines(this.database, result.rows.map(mapSummary), (x) => x.id);
    } catch (error) { throw translate(error); }
  }

  async find(id: number): Promise<ConditionDetail | null> {
    const detail = await this.database.query(
      `SELECT ${SUMMARY_COLUMNS},
              c.agreement_id, c.parent_id, c.work_part_id, c.exclusivity, c.sublicensable,
              c.sublicense_consent, to_jsonb(c) ->> 'sublicense_kind' AS sublicense_kind,
              c.license_fee_basis, c.auto_renew, c.renew_months, c.renew_stopped_on,
              c.reward_label, c.royalty_exempt_first_copies, c.royalty_exempt_later_pct,
              c.credit_notice, c.credit_from_work, c.price_basis,
              c.first_edition_price, c.first_edition_copies, c.first_edition_rate_ppm, c.confirm_within_days,
              c.distribution,
              c.target_party_id, tp.name AS target_party_name,
              -- 版元からの再許諾（241）。列の無い DB でも落ちないように JSON で読む。
              (to_jsonb(c) ->> 'publisher_sublicense') AS publisher_sublicense, to_jsonb(c) ->> 'publisher_sublicensee' AS publisher_sublicensee,
              -- 出版の許諾料の払い方（244）。同じ系列でいちばん新しい版に入っている値（改訂しても引き継ぐ）。列の無い DB でも落ちない。
              (SELECT to_jsonb(px) ->> 'pub_fee_mode' FROM conditions px
                WHERE COALESCE(px.series_id, px.id) = COALESCE(c.series_id, c.id) AND to_jsonb(px) ->> 'pub_fee_mode' IS NOT NULL
                ORDER BY (px.id = c.id) DESC, px.id DESC LIMIT 1) AS pub_fee_mode,
              c.tax_category, c.payment_terms, c.contract_form, c.cycle, c.notes,
              c.settlement_mode, c.settlement_count, c.settlement_cycle, c.settlement_grace_days, c.report_due_days,
              c.time_settlement, c.hours_included, c.overage_unit_amount, c.shortfall_unit_amount,
              c.spec, c.deliverable_ownership, c.order_no,
              pc.condition_no AS parent_condition_no,
              wp.name AS work_part_name
         ${SUMMARY_JOINS}
         LEFT JOIN conditions pc ON pc.id = c.parent_id
         LEFT JOIN work_parts wp ON wp.id = c.work_part_id
        WHERE c.id = $1`,
      [id]
    );
    const row = detail.rows[0] as Record<string, any> | undefined;
    if (!row) return null;

    const [scopes, balance, documents, events, matters, shares] = await Promise.all([
      this.scopes(id),
      this.balance(id),
      this.documents(id),
      this.events(id),
      this.matters(id),
      this.shares(id)
    ]);

    const [summary] = await withSettledLines(this.database, [mapSummary(row)], (x) => x.id);
    return {
      ...summary,
      agreementId: int(row.agreement_id),
      agreementTitle: str(row.agreement_title),
      parentId: int(row.parent_id),
      parentConditionNo: str(row.parent_condition_no),
      workPartId: int(row.work_part_id),
      workPartName: str(row.work_part_name),
      exclusivity: row.exclusivity ?? null,
      sublicensable: row.sublicensable === null || row.sublicensable === undefined
        ? null : Boolean(row.sublicensable),
      sublicenseConsent: (str(row.sublicense_consent) as "covered" | "required" | null) ?? null,
      sublicenseKind: readSublicenseKind(row.sublicense_kind),
      distribution: row.distribution === "representative" ? "representative" : row.distribution === "direct" ? "direct" : null,
      targetParty: row.target_party_id ? { id: Number(row.target_party_id), name: String(row.target_party_name ?? "") } : null,
      publisherSublicense: row.publisher_sublicense === "true" || row.publisher_sublicense === true,
      publisherSublicensee: str(row.publisher_sublicensee),
      pubFeeMode: readPubFeeMode(row.pub_fee_mode),
      licenseFeeBasis: (str(row.license_fee_basis) as LicenseFeeBasis | null) ?? "separate",
      rewardLabel: str(row.reward_label),
      royaltyExemptFirstCopies: int(row.royalty_exempt_first_copies),
      royaltyExemptLaterPct: num(row.royalty_exempt_later_pct),
      creditNotice: str(row.credit_notice),
      creditFromWork: row.credit_from_work === true,
      priceBasis: row.price_basis === "list" || row.price_basis === "supply" || row.price_basis === "receipts" ? row.price_basis : null,
      firstEditionPrice: int(row.first_edition_price),
      firstEditionCopies: int(row.first_edition_copies),
      firstEditionRatePpm: int(row.first_edition_rate_ppm),
      confirmWithinDays: int(row.confirm_within_days),
      autoRenew: row.auto_renew === null || row.auto_renew === undefined ? null : Boolean(row.auto_renew),
      renewMonths: int(row.renew_months),
      renewStoppedOn: dateStr(row.renew_stopped_on),
      taxCategory: row.tax_category ?? "taxable",
      paymentTerms: str(row.payment_terms),
      contractForm: str(row.contract_form),
      timeSettlement: row.time_settlement === true,
      hoursIncluded: num(row.hours_included),
      overageUnitAmount: int(row.overage_unit_amount),
      shortfallUnitAmount: int(row.shortfall_unit_amount),
      cycle: str(row.cycle),
      settlementMode: isSettlementMode(row.settlement_mode) ? row.settlement_mode : null,
      settlementCount: int(row.settlement_count),
      settlementCycle: isSettlementCycle(row.settlement_cycle) ? row.settlement_cycle : null,
      settlementGraceDays: int(row.settlement_grace_days),
      reportDueDays: int(row.report_due_days),
      notes: str(row.notes),
      spec: str(row.spec),
      orderNo: str(row.order_no),
      deliverableOwnership: row.deliverable_ownership === "orderer" || row.deliverable_ownership === "contractor"
        ? row.deliverable_ownership : null,
      scopes, shares, balance, documents, events, matters
    };
  }

  /**
   * この条件を扱っている案件。matter_links は案件→条件の向きしか無いので、
   * 条件から読むにはここで反転する。読めないと、条件の画面では案件に付いて
   * いるかどうかすら分からない。
   */
  private async matters(id: number) {
    const r = await this.database.query(
      `SELECT m.id, m.matter_no, m.title, m.kind, m.status
         FROM matter_links ml
         JOIN matters m ON m.id = ml.matter_id
        WHERE ml.target_type = 'condition' AND ml.target_ref = $1::text
        ORDER BY m.id`, [String(id)]);
    return r.rows.map((m: Record<string, any>) => ({
      id: Number(m.id), matterNo: str(m.matter_no), title: String(m.title),
      kind: String(m.kind), status: String(m.status)
    }));
  }

  /** 共著の取り分（A-068）。改訂の系列で 1 組。 */
  private async shares(id: number): Promise<ConditionShare[]> {
    const rows = await loadShares(this.database, id);
    return rows.map((s) => ({
      partyId: s.partyId, partyName: s.partyName,
      partyKind: s.partyKind === "corporate" || s.partyKind === "individual" ? s.partyKind : null,
      sharePpm: s.sharePpm, sortOrder: s.sortOrder, note: s.note,
      ...(s.viaCounterparty ? { viaCounterparty: true } : {})
    }));
  }

  private async scopes(id: number): Promise<ConditionScope[]> {
    const r = await this.database.query(
      `SELECT scope_type, label, code FROM condition_scopes
        WHERE condition_id = $1 ORDER BY scope_type, sort_order, label`, [id]);
    return r.rows.map((s) => ({
      scopeType: s.scope_type as ScopeType, label: String(s.label), code: str(s.code)
    }));
  }

  private async balance(id: number) {
    const r = await this.database.query(
      `SELECT mg_amount, ag_amount, planned_total, consumed_total,
              ag_consumed, ag_remaining, ag_consumption_rate
         FROM v_condition_balance WHERE condition_id = $1`, [id]);
    const b = r.rows[0] as Record<string, any> | undefined;
    if (!b) return null;
    return {
      mgAmount: Number(b.mg_amount ?? 0),
      agAmount: Number(b.ag_amount ?? 0),
      plannedTotal: Number(b.planned_total ?? 0),
      consumedTotal: Number(b.consumed_total ?? 0),
      agConsumed: Number(b.ag_consumed ?? 0),
      agRemaining: Number(b.ag_remaining ?? 0),
      agConsumptionRate: num(b.ag_consumption_rate)
    };
  }

  /**
   * 文書 → 条件の参照なので、条件側からは document_conditions を辿る。
   * 改訂の全版（系列）で見る。発注書は旧版の id に繋がったまま残るので、
   * 新版を開いたときに「この条件から出た文書」が空になっていた。
   */
  private async documents(id: number) {
    const r = await this.database.query(
      `SELECT DISTINCT d.id, d.document_no, d.status, d.issued_at, d.matter_id
         FROM document_conditions dc
         JOIN documents d ON d.id = dc.document_id
        WHERE dc.condition_id IN (SELECT x.id FROM conditions x
                                   WHERE COALESCE(x.series_id, x.id) =
                                         (SELECT COALESCE(y.series_id, y.id) FROM conditions y WHERE y.id = $1))
        ORDER BY d.issued_at DESC NULLS LAST, d.id DESC`, [id]);
    return r.rows.map((d) => ({
      id: Number(d.id), documentNo: str(d.document_no), status: String(d.status),
      issuedAt: d.issued_at ? new Date(String(d.issued_at)).toISOString() : null,
      matterId: int(d.matter_id)
    }));
  }

  private async events(id: number) {
    const r = await this.database.query(
      // 改訂の系列の全版。実績は登録した版に付いたままなので、新しい版から
      // も見えないと「条件を直したら実績が消えた」に見える。
      `SELECT id, event_type, occurred_on, period, amount
         FROM condition_events
        WHERE condition_id IN (SELECT x.id FROM conditions x
                                WHERE x.id = $1
                                   OR x.series_id = (SELECT COALESCE(y.series_id, y.id) FROM conditions y WHERE y.id = $1))
          AND status = 'active'
        ORDER BY occurred_on DESC, id DESC LIMIT 100`, [id]);
    return r.rows.map((e) => ({
      id: Number(e.id), eventType: String(e.event_type),
      occurredOn: dateStr(e.occurred_on) ?? "",
      period: str(e.period), amount: Number(e.amount ?? 0)
    }));
  }

  /** 保証のある条件の消化状況。お金の画面が使う。 */
  /**
   * 改訂の履歴。
   *
   * 契約変更で金額を直すと、旧版を残して新版を作る（superseded_by_id で繋ぐ）。
   * 書く処理はあったが読む処理が無く、画面からは「いま有効な版」しか見えず、
   * 前がいくらだったのか・どれが生きているのかを追えなかった。
   *
   * 系列（series_id）で引く。superseded_by_id の鎖を辿ると、まだ効いていない
   * 予約の版が見えない。予約の版は旧版を差し替えていないので鎖に入らず、
   * 「2027-04-01 から適用予定の改訂がある」ことが画面に出せなかった。
   *
   * どの版から開いても同じ並びが返る。並びは適用開始日の順で、
   * 予約の版は最後に来る。
   */
  async revisions(id: number): Promise<ConditionRevision[]> {
    try {
      const r = await this.database.query(
        `SELECT c.id, c.condition_no, c.name, c.status, c.superseded_by_id, c.effective_from,
                c.pricing_model, c.rate_ppm, c.flat_amount, c.unit_amount, c.quantity,
                c.mg_amount, c.ag_amount, c.currency,
                c.term_start, c.term_end, c.delivery_due, c.tax_category, c.payment_terms, c.contract_form,
                c.notes,
                c.created_at, c.updated_at,
                p.id AS party_id, p.name AS party_name,
                (SELECT count(*)::int FROM condition_events e
                  WHERE e.condition_id = c.id AND e.status = 'active') AS event_count,
                (SELECT count(*)::int FROM document_conditions dc
                  WHERE dc.condition_id = c.id) AS document_count
           FROM conditions c
           LEFT JOIN parties p ON p.id = c.counterparty_id
  LEFT JOIN parties tp ON tp.id = c.target_party_id
          WHERE c.series_id = (SELECT series_id FROM conditions WHERE id = $1)
          ORDER BY c.effective_from NULLS FIRST, c.created_at, c.id`,
        [id]);
      return (r.rows as any[]).map((row, index) => ({
        id: Number(row.id),
        conditionNo: str(row.condition_no),
        name: String(row.name),
        status: String(row.status) as ConditionDetail["status"],
        // 生きているのは active だけ。draft は未発効、あとは役目を終えた版。
        live: row.status === "active",
        supersededById: int(row.superseded_by_id),
        effectiveFrom: dateStr(row.effective_from),
        revision: index + 1,
        currency: String(row.currency),
        pricingModel: String(row.pricing_model),
        ratePpm: int(row.rate_ppm),
        flatAmount: int(row.flat_amount),
        unitAmount: int(row.unit_amount),
        quantity: num(row.quantity),
        mgAmount: int(row.mg_amount),
        agAmount: int(row.ag_amount),
        termStart: dateStr(row.term_start),
        termEnd: dateStr(row.term_end),
        deliveryDue: dateStr(row.delivery_due),
        taxCategory: String(row.tax_category),
        paymentTerms: str(row.payment_terms),
        contractForm: str(row.contract_form),
        notes: str(row.notes),
        counterparty: row.party_id
          ? { id: Number(row.party_id), name: String(row.party_name) } : null,
        eventCount: Number(row.event_count ?? 0),
        documentCount: Number(row.document_count ?? 0),
        createdAt: new Date(String(row.created_at)).toISOString(),
        updatedAt: new Date(String(row.updated_at)).toISOString()
      }));
    } catch (error) { throw translate(error); }
  }

  async balances(limit = 200) {
    try {
      const r = await this.database.query(
        `SELECT b.condition_id, b.condition_no, b.currency, b.direction,
                b.mg_amount, b.ag_amount, b.planned_total, b.consumed_total,
                b.ag_consumed, b.ag_remaining, b.ag_consumption_rate,
                c.name, p.name AS party_name, w.title AS work_title
           FROM v_condition_balance b
           JOIN conditions c ON c.id = b.condition_id
           LEFT JOIN parties p ON p.id = c.counterparty_id
  LEFT JOIN parties tp ON tp.id = c.target_party_id
           LEFT JOIN works w   ON w.id = c.work_id
          WHERE c.status = 'active'
            AND (COALESCE(b.mg_amount, 0) > 0 OR COALESCE(b.ag_amount, 0) > 0
                 OR COALESCE(b.consumed_total, 0) > 0)
          ORDER BY b.ag_remaining DESC, b.condition_id
          LIMIT $1`, [Math.min(Math.max(limit, 1), 500)]);
      return r.rows.map((row: Record<string, any>) => ({
        conditionId: Number(row.condition_id),
        conditionNo: str(row.condition_no),
        name: String(row.name ?? ""),
        direction: String(row.direction),
        currency: String(row.currency ?? "JPY"),
        counterparty: str(row.party_name),
        workTitle: str(row.work_title),
        mgAmount: Number(row.mg_amount ?? 0),
        agAmount: Number(row.ag_amount ?? 0),
        plannedTotal: Number(row.planned_total ?? 0),
        consumedTotal: Number(row.consumed_total ?? 0),
        agConsumed: Number(row.ag_consumed ?? 0),
        agRemaining: Number(row.ag_remaining ?? 0),
        agConsumptionRate: num(row.ag_consumption_rate)
      }));
    } catch (error) { throw translate(error); }
  }

  async requireExisting(client: Queryable, id: number) {
    const r = await client.query(
      `SELECT id, condition_no, status, counterparty_id, currency, series_id, effective_from
         FROM conditions WHERE id = $1 FOR UPDATE`,
      [id]);
    const row = r.rows[0];
    if (!row) throw new DomainError("NOT_FOUND", `条件 ${id} が見つかりません`);
    return row as {
      id: number; condition_no: string | null; status: string;
      counterparty_id: number; currency: string;
      series_id: number | null; effective_from: unknown;
    };
  }
}
