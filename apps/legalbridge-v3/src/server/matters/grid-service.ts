import { withSettledLines } from "../conditions/settled-line.js";
import type { Transactable } from "../core/db.js";
import { dateStr, int, str } from "../core/db.js";
import { translate } from "../core/errors.js";
import { SETTLEMENT_COLUMNS, SETTLEMENT_LATERAL_SQL, settlementOf } from "../conditions/settlement.js";
import { phaseOf } from "../documents/repository.js";
import { signStateOf, signStateSql } from "../documents/sign-state.js";
import type { GridDocument, GridLedger, GridParty, GridRound, GridRow } from "./grid.js";

/**
 * 工程表の行を引く。
 *
 * 条件1本につき、予定・発注書・実績・検収書・支払を1回の問い合わせで畳む。
 * 画面から段ごとに引くと、条件36本の案件で問い合わせが200回近くになる。
 *
 * 改訂した条件は、実績も割当も旧版の id に付いたまま残る。だから文書も実績も
 * 支払も「系列（改訂の全版）」で探す。今の版だけ見ると、改訂した瞬間に
 * 発注書も実績も消えたように見える。
 */

/**
 * 条件の系列（改訂の全版）。条件を `c` という別名で持つ問い合わせから使う。
 */
const SERIES = `(SELECT x.id FROM conditions x
   WHERE COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id))`;

/** 発注書のひな形。条件の側の文書。 */
const ORDER_KEYS = "('purchase_order', 'intl_purchase_order')";
/**
 * 取り込んだ発注書（外で作って登録したもの。ひな形が無い）の種類。発注書は文書として持つ
 * （単体契約にしない）ので、取り込んだ発注書も作った発注書と同じく「発注書あり」に数える。
 */
const ORDER_IMPORT_KINDS = "('発注書')";
/** 利用許諾の条件書（相手と結ぶ個別の契約）。取り込んだ利用許諾契約書も同じ（conditions/contracts.ts）。 */
const TERMS_KEYS = "('individual_license_terms_v3', 'individual_license_terms_v4', 'pub_license_terms', 'pub_license_terms_v3', 'pub_license_terms_v3_annex', 'pub_license_terms_multi', 'individual_license_terms_v5', 'pub_license_terms_v5', 'pub_license_terms_v5_annex', 'pub_collected_terms_v5', 'pub_collected_license', 'pub_coauthor_license')";
const TERMS_IMPORT_KINDS = "('利用許諾契約書')";
/** 結果の文書。検収書と計算書。 */
const RESULT_KEYS = "('inspection_certificate', 'intl_inspection_certificate', 'service_completion_notice', 'royalty_statement', 'royalty_statement_pub')";

/**
 * 系列に繋がった文書のうち、その段の代表を1枚。
 * 決定済みを下書きより先に採る（下書きが残っていても、決めたものが現状）。
 */
const documentLateral = (alias: string, keys: string, importKinds: string | null = null) => `
  LEFT JOIN LATERAL (
    SELECT d.id, d.document_no, d.status,
           -- 決定したときに紙へ載った税抜の合計。
           --
           -- AMOUNT_EX_TAX は条件（または実績）から出した額で、明細の合計とは
           -- 限らない。発注書の明細は人が打てるので、決定済み 23 枚のうち 9 枚が
           -- 「AMOUNT_EX_TAX ¥100,000 ／ 明細の合計 ¥135,000」のように食い違って
           -- いた。相手が読むのは明細の合計のほうなので、そちらを先に採る。
           --   発注書   … grandTotalExTax（明細＋その他手数料）
           --   検収書   … deliveredAmountExTax（納品額）
           --   明細なし … AMOUNT_EX_TAX
           -- 0 は「明細が無い」なので次の欄を見る（明細ゼロ行の発注書は
           -- itemsSubtotalExTax に 0 が入る。拾うと総額 ¥0 として鳴る）。
           COALESCE(
             NULLIF(NULLIF(regexp_replace(COALESCE(d.rendered_values ->> 'grandTotalExTax', ''),
               '[^0-9]', '', 'g'), '')::bigint, 0),
             NULLIF(NULLIF(regexp_replace(COALESCE(d.rendered_values ->> 'deliveredAmountExTax', ''),
               '[^0-9]', '', 'g'), '')::bigint, 0),
             NULLIF(NULLIF(regexp_replace(COALESCE(d.rendered_values ->> 'AMOUNT_EX_TAX', ''),
               '[^0-9]', '', 'g'), '')::bigint, 0)
           ) AS amount_ex_tax,
           -- 同じ系列に、その段のいま有効な文書が何枚あるか。追加発注のように
           -- 何枚にも分かれていると、1枚の総額は条件の総額と合わなくて当たり前。
           --
           -- 数えるのは issued だけ。下書き（作りかけの訂正版）と superseded
           -- （訂正版に退いた旧版）を混ぜると、直そうとしただけで枚数が増えて
           -- 「比べられません」に化ける。
           (SELECT count(DISTINCT d2.id)::int
              FROM document_conditions dc2
              JOIN documents d2 ON d2.id = dc2.document_id AND d2.status = 'issued'
              LEFT JOIN document_template_versions tv2 ON tv2.id = d2.template_version_id
              LEFT JOIN document_templates t2 ON t2.id = tv2.template_id
             WHERE dc2.condition_id IN ${SERIES}
               AND (t2.template_key IN ${keys}${importKinds
                 ? ` OR (t2.template_key IS NULL AND d2.manual_inputs ->> 'documentKind' IN ${importKinds})` : ""})) AS sibling_count,
           (SELECT count(DISTINCT COALESCE(x.series_id, x.id))::int
              FROM document_conditions dx JOIN conditions x ON x.id = dx.condition_id
             WHERE dx.document_id = d.id) AS condition_count,
           -- 焼き付いた日付。回ごとに違う発注書はまとめ書きが入るので、
           -- 日付として読めるかは画面の側（drift.ts）で判じる。
           (d.template_version_id IS NULL) AS imported,
           NULLIF(d.rendered_values ->> 'DELIVERY_DATE', '') AS delivery_on,
           NULLIF(d.rendered_values ->> 'INSPECTION_DATE', '') AS inspection_on,
           -- 支払期日の欄はひな形で名前が違う（write-back.ts の HEADER_PAY_KEYS と同じ並び）。
           COALESCE(NULLIF(d.rendered_values ->> 'PAYMENT_DATE', ''), NULLIF(d.rendered_values ->> 'paymentDueDate', ''),
                    NULLIF(d.rendered_values ->> '支払期日', ''), NULLIF(d.rendered_values ->> 'sc_payment_date', '')) AS payment_on,
           (SELECT dv.sent_at FROM document_delivery(d.id) dv) AS sent_at,
           -- CloudSign の状態（送った／締結／取下げ）。束の画面に出す。
           ${signStateSql("d.id")} AS sign
      FROM document_conditions dc
      JOIN documents d ON d.id = dc.document_id
      LEFT JOIN document_template_versions tv ON tv.id = d.template_version_id
      LEFT JOIN document_templates t ON t.id = tv.template_id
     WHERE dc.condition_id IN ${SERIES}
       AND (t.template_key IN ${keys}${importKinds
         ? ` OR (t.template_key IS NULL AND d.manual_inputs ->> 'documentKind' IN ${importKinds})` : ""})
       AND d.status <> 'void'
     -- 退いた版（superseded）は、訂正版より決定日が新しくても後ろ（決定日を遡って出した訂正版で逆転していた）。
     ORDER BY (d.status = 'draft'), (d.status = 'superseded'), d.issued_at DESC NULLS LAST, d.id DESC
     LIMIT 1
  ) ${alias} ON true`;

const doc = (row: Record<string, any>, prefix: string): GridDocument | null => {
  const id = int(row[`${prefix}_id`]);
  if (!id) return null;
  return {
    id,
    documentNo: str(row[`${prefix}_no`]),
    phase: phaseOf(String(row[`${prefix}_status`]), row[`${prefix}_sent_at`]),
    sign: signStateOf(row[`${prefix}_sign`]),
    amountExTax: int(row[`${prefix}_amount_ex_tax`]),
    conditionCount: Number(row[`${prefix}_condition_count`] ?? 1),
    ...(row[`${prefix}_imported`] === true ? { imported: true } : {}),
    siblingCount: Number(row[`${prefix}_sibling_count`] ?? 1),
    deliveryOn: str(row[`${prefix}_delivery_on`]),
    inspectionOn: str(row[`${prefix}_inspection_on`]),
    paymentOn: str(row[`${prefix}_payment_on`])
  };
};

/**
 * 行に出す列。条件を `c`、取引先を `p` という別名で持つ問い合わせから使う。
 *
 * 工程表（案件1件ぶん）と、金額の直し（案件をまたいで食い違いだけを拾う）で
 * 同じ列を使う。別々に書くと、片方にだけ欄が増えて判定がずれる。
 */
export const GRID_COLUMNS = `c.id, c.condition_no, c.name, c.kind, c.status, c.currency,
                c.pricing_model, c.flat_amount, c.unit_amount, c.rate_ppm, c.term_end,
                c.work_id, c.usage_type, c.agreement_id, c.direction, c.deliverable_ownership, c.quantity, c.unit_label,
                ctr.id AS contract_id, ctr.agreement_no AS contract_no, ctr.title AS contract_title,
                ctr.kind AS contract_kind, ctr.status AS contract_status, ctr.on_standalone AS contract_on_standalone,
                ctr.individual_id, ctr.individual_no, ctr.individual_title,
                lt.id AS terms_id, lt.document_no AS terms_no, lt.status AS terms_status,
                lt.sent_at AS terms_sent_at, lt.sign AS terms_sign, lt.amount_ex_tax AS terms_amount_ex_tax,
                lt.condition_count AS terms_condition_count, lt.sibling_count AS terms_sibling_count,
                lt.imported AS terms_imported,
                w.title AS work_title,
                p.id AS party_id, p.name AS party_name,
                lic.count AS license_count,
                ${SETTLEMENT_COLUMNS},
                sch.total AS schedule_total, sch.done AS schedule_done,
                sch.due_on AS schedule_due_on, sch.pay_on AS schedule_pay_on,
                sch.due_kinds, sch.pay_kinds,
                ev.count AS event_count, ev.latest_on AS event_latest_on, ev.latest_id AS event_latest_id,
                ev.latest_inspected_on AS event_latest_inspected_on,
                ev.quantity_sum AS event_quantity_sum, ev.amount_sum AS event_amount_sum,
                po.id AS order_id, po.document_no AS order_no, po.status AS order_status,
                po.sent_at AS order_sent_at, po.sign AS order_sign,
                po.amount_ex_tax AS order_amount_ex_tax,
                po.condition_count AS order_condition_count,
                po.sibling_count AS order_sibling_count,
                po.delivery_on AS order_delivery_on, po.inspection_on AS order_inspection_on,
                po.payment_on AS order_payment_on, po.imported AS order_imported,
                c.order_no AS order_ref,
                rs.id AS result_id, rs.document_no AS result_no, rs.status AS result_status,
                rs.sent_at AS result_sent_at, rs.sign AS result_sign,
                rs.amount_ex_tax AS result_amount_ex_tax,
                rs.condition_count AS result_condition_count,
                rs.sibling_count AS result_sibling_count,
                rs.delivery_on AS result_delivery_on, rs.inspection_on AS result_inspection_on,
                rs.payment_on AS result_payment_on,
                pay.id AS payment_id, pay.payment_no, pay.status AS payment_status,
                pay.due_on AS payment_due_on, pay.note AS payment_note,
                pay.amount AS payment_amount, pay.paid_on AS payment_paid_on`;

/**
 * 行を組み立てる横結合。`FROM ... conditions c` のあとに差す。
 * 取引先（p）だけは呼ぶ側の JOIN 順に関わるのでここに含める。
 */
export const GRID_JOINS = `
           LEFT JOIN parties p ON p.id = c.counterparty_id
           LEFT JOIN works w ON w.id = c.work_id
           ${SETTLEMENT_LATERAL_SQL}
           -- 同じ作品 × 同じ受注者の利用許諾条件（A-048）。受注者帰属の行の印に使う。
           LEFT JOIN LATERAL (
             SELECT count(*)::int AS count FROM conditions l
              WHERE l.kind = 'license' AND l.direction = 'in'
                AND l.work_id = c.work_id AND l.counterparty_id = c.counterparty_id
                AND l.status IN ('active', 'scheduled')
           ) lic ON true
           -- 予定の回と、そのうち実績の付いた回。
           LEFT JOIN LATERAL (
             SELECT count(*)::int AS total,
                    count(*) FILTER (WHERE EXISTS (
                      SELECT 1 FROM condition_events e
                       WHERE e.schedule_id = s.id AND e.status = 'active'))::int AS done,
                    -- 回ごとに日付が違えば、発注書はまとめ書きになる。
                    -- 種類が1つのときだけ「この日」と言える（NULL は数えない）。
                    count(DISTINCT s.due_on)::int AS due_kinds, max(s.due_on) AS due_on,
                    count(DISTINCT s.pay_on)::int AS pay_kinds, max(s.pay_on) AS pay_on
               FROM condition_schedules s WHERE s.condition_id = c.id
           ) sch ON true
           -- 実績は系列ぜんぶから。改訂しても消えない。
           LEFT JOIN LATERAL (
             SELECT count(*)::int AS count, max(e.occurred_on) AS latest_on,
                    -- 検収日は納品日と別の日になりうる。入っていなければ納品日。
                    max(COALESCE(e.inspected_on, e.occurred_on)) AS latest_inspected_on,
                    -- 作品別の一覧で 実績の数量・金額 を1セルに出す。
                    sum(e.quantity) AS quantity_sum, COALESCE(sum(e.amount), 0)::bigint AS amount_sum,
                    (SELECT x.id FROM condition_events x
                      WHERE x.condition_id IN ${SERIES} AND x.status = 'active'
                      ORDER BY x.occurred_on DESC NULLS LAST, x.id DESC LIMIT 1) AS latest_id
               FROM condition_events e
              WHERE e.condition_id IN ${SERIES} AND e.status = 'active'
           ) ev ON true
           ${documentLateral("po", ORDER_KEYS, ORDER_IMPORT_KINDS)}
           ${documentLateral("rs", RESULT_KEYS)}
           ${documentLateral("lt", TERMS_KEYS, TERMS_IMPORT_KINDS)}
           -- 条件が載っている契約の根（基本契約か単体契約）。個別契約・補助文書・発注書の器は親をたどる。
           -- on_standalone：条件が単体契約（発注書の器ではない独立の契約）に直接載っている。
           --   その単体契約が発注書の役目もするので、発注書が無くても「まだ」にしない。
           LEFT JOIN LATERAL (
             SELECT r.id, r.agreement_no, r.title, COALESCE(r.kind, 'master') AS kind, r.status,
                    (COALESCE(a0.kind, 'master') = 'standalone' AND a0.parent_id IS NULL
                     AND a0.order_document_id IS NULL) AS on_standalone,
                    -- 個別契約：条件が基本契約の下の契約（個別条件書・覚書）に載っていれば、その契約。
                    -- 発注書の器（order_document_id あり）は発注書の段で出すので含めない。
                    CASE WHEN a0.parent_id IS NOT NULL AND a0.order_document_id IS NULL THEN a0.id END AS individual_id,
                    CASE WHEN a0.parent_id IS NOT NULL AND a0.order_document_id IS NULL THEN a0.agreement_no END AS individual_no,
                    CASE WHEN a0.parent_id IS NOT NULL AND a0.order_document_id IS NULL THEN a0.title END AS individual_title
               FROM agreements a0
               JOIN agreements r ON r.id = COALESCE(a0.parent_id, a0.id)
              WHERE a0.id = c.agreement_id
           ) ctr ON true
           -- 支払。取り消したものは持っていないものとして扱う。
           LEFT JOIN LATERAL (
             SELECT y.id, y.payment_no, y.status, y.due_on, y.note, y.amount, y.paid_on
               FROM payment_allocations al
               JOIN payments y ON y.id = al.payment_id
              WHERE al.condition_id IN ${SERIES} AND y.status <> 'canceled'
              ORDER BY (y.status = 'paid') DESC, y.id DESC
              LIMIT 1
           ) pay ON true`;

/** 1行に組む。列は GRID_COLUMNS のもの。 */
export const gridRowOf = (row: Record<string, any>): GridRow => ({
  conditionId: Number(row.id),
  conditionNo: str(row.condition_no),
  orderRef: str(row.order_ref),
  name: String(row.name),
  kind: String(row.kind),
  counterparty: row.party_id ? { id: Number(row.party_id), name: String(row.party_name ?? "") } : null,
  agreementId: int(row.agreement_id),
  direction: row.direction === "out" ? "out" : "in",
  contract: row.contract_id ? {
    id: Number(row.contract_id), agreementNo: str(row.contract_no), title: str(row.contract_title),
    kind: String(row.contract_kind ?? "master"), status: String(row.contract_status ?? "")
  } : null,
  onStandalone: row.contract_on_standalone === true,
  individual: row.individual_id
    ? { id: Number(row.individual_id), agreementNo: str(row.individual_no), title: str(row.individual_title) }
    : null,
  terms: doc(row, "terms"),
  pricingModel: String(row.pricing_model ?? "none"),
  currency: String(row.currency ?? "JPY"),
  flatAmount: int(row.flat_amount),
  unitAmount: int(row.unit_amount),
  ratePpm: int(row.rate_ppm),
  status: String(row.status),
  settlement: settlementOf(row),
  workId: int(row.work_id),
  usageType: str(row.usage_type),
  workTitle: str(row.work_title),
  quantity: row.quantity === null || row.quantity === undefined ? null : Number(row.quantity),
  unitLabel: str(row.unit_label),
  deliverableOwnership: row.deliverable_ownership === "orderer" || row.deliverable_ownership === "contractor"
    ? row.deliverable_ownership : null,
  licenseCount: Number(row.license_count ?? 0),
  schedules: {
    total: Number(row.schedule_total ?? 0), done: Number(row.schedule_done ?? 0),
    dueOn: Number(row.due_kinds ?? 0) === 1 ? dateStr(row.schedule_due_on) : null,
    payOn: Number(row.pay_kinds ?? 0) === 1 ? dateStr(row.schedule_pay_on) : null,
    dueVaries: Number(row.due_kinds ?? 0) > 1, payVaries: Number(row.pay_kinds ?? 0) > 1
  },
  order: doc(row, "order"),
  events: {
    count: Number(row.event_count ?? 0), latestOn: dateStr(row.event_latest_on),
    latestId: int(row.event_latest_id),
    latestInspectedOn: dateStr(row.event_latest_inspected_on),
    quantity: row.event_quantity_sum === null || row.event_quantity_sum === undefined ? null : Number(row.event_quantity_sum),
    amount: Number(row.event_amount_sum ?? 0)
  },
  settlementDoc: doc(row, "result"),
  payment: row.payment_id
    ? {
        id: Number(row.payment_id), paymentNo: str(row.payment_no),
        status: String(row.payment_status),
        dueOn: dateStr(row.payment_due_on), note: str(row.payment_note),
        amount: int(row.payment_amount), paidOn: dateStr(row.payment_paid_on)
      }
    : null
});



/** 取引先の切り口で一度に出す条件の上限。 */
export const PARTY_ROW_LIMIT = 500;

export class MatterGridService {
  constructor(private readonly database: Transactable) {}

  async rows(matterId: number): Promise<GridRow[]> {
    try {
      const r = await this.database.query(
        `SELECT ${GRID_COLUMNS}
           FROM matter_links ml
           JOIN conditions c ON ml.target_type = 'condition' AND c.id::text = ml.target_ref
           ${GRID_JOINS}
          WHERE ml.matter_id = $1
            AND c.status NOT IN ('void', 'superseded')
          ORDER BY w.title NULLS LAST, p.name NULLS LAST, c.condition_no NULLS LAST, c.id`, [matterId]);
      return await this.decorate((r.rows as any[]).map(gridRowOf));
    } catch (error) { throw translate(error); }
  }

  /**
   * 作品 1 点の条件（案件をまたいで全部）。作品台帳の「条件ごと」。列は案件の工程表と同じ。
   * 旧版・無効は出さない（改訂の系列は最新版 1 行）。
   */
  async rowsForWork(workId: number): Promise<GridRow[]> {
    try {
      const r = await this.database.query(
        `SELECT ${GRID_COLUMNS}
           FROM conditions c
           ${GRID_JOINS}
          WHERE c.work_id = $1
            AND c.status NOT IN ('void', 'superseded')
          ORDER BY p.name NULLS LAST, c.direction, c.condition_no NULLS LAST, c.id`, [workId]);
      return await this.decorate((r.rows as any[]).map(gridRowOf));
    } catch (error) { throw translate(error); }
  }

  /**
   * 取引先 1 社の条件（案件をまたいで全部）。作業台の「取引先」の切り口。列は案件の工程表と同じ。
   * 大口の取引先で行が膨らまないよう、新しい順に上限を付ける。
   */
  async rowsForParty(partyId: number, limit = PARTY_ROW_LIMIT): Promise<GridRow[]> {
    try {
      const r = await this.database.query(
        `SELECT ${GRID_COLUMNS}
           FROM conditions c
           ${GRID_JOINS}
          WHERE c.counterparty_id = $1
            AND c.status NOT IN ('void', 'superseded')
          ORDER BY c.updated_at DESC, c.id DESC
          LIMIT $2`, [partyId, limit]);
      return await this.decorate((r.rows as any[]).map(gridRowOf));
    } catch (error) { throw translate(error); }
  }

  /** 行に回ごとの値と、発注台帳での進み具合を足す。 */
  private async decorate(rows: GridRow[]): Promise<GridRow[]> {
    const ids = rows.map((x) => x.conditionId);
    const rounds = await this.rounds(ids);
    const ledgers = await this.ledgers(ids);
    for (const row of rows) {
      row.rounds = rounds.get(row.conditionId) ?? [];
      row.ledger = ledgers.get(row.conditionId) ?? null;
    }
    return withSettledLines(this.database, rows, (x) => x.conditionId);
  }

  /**
   * 発注台帳の明細になっている条件の、台帳での進み具合（無効の台帳は除く。2 つの台帳に載っていれば新しいほう）。
   * 226 を当てる前の台帳では空で返す（工程表は台帳なしで動く）。
   */
  async ledgers(conditionIds: number[]): Promise<Map<number, GridLedger>> {
    const out = new Map<number, GridLedger>();
    if (!conditionIds.length) return out;
    let r;
    try {
      r = await this.database.query(
        `SELECT DISTINCT ON (l.condition_id) l.condition_id, o.id AS order_id, o.order_no, o.state,
                (SELECT max(d.revision_no) FROM documents d WHERE d.order_id = o.id AND d.status <> 'void') AS revision_no,
                (SELECT count(*) FROM order_fields f WHERE f.order_id = o.id AND f.condition_id = l.condition_id AND f.state = 'open')::int AS open_count,
                (SELECT min(f.due_on) FROM order_fields f WHERE f.order_id = o.id AND f.condition_id = l.condition_id AND f.state = 'open') AS next_due,
                (SELECT count(*) FROM order_fields f WHERE f.order_id = o.id AND f.condition_id = l.condition_id AND f.state = 'open' AND f.extended_count > 0)::int AS extended,
                (SELECT count(*) FROM order_events e WHERE e.order_id = o.id AND e.condition_id = l.condition_id
                    AND e.status = 'active' AND e.event_type = 'submission')::int AS submissions,
                (SELECT e.occurred_on FROM order_events e WHERE e.order_id = o.id AND e.condition_id = l.condition_id
                    AND e.status = 'active' AND e.event_type IN ('final_notice', 'deemed_receipt') ORDER BY e.id DESC LIMIT 1) AS received_on,
                EXISTS (SELECT 1 FROM order_events e WHERE e.order_id = o.id AND e.condition_id = l.condition_id
                    AND e.status = 'active' AND e.event_type = 'deemed_receipt') AS deemed,
                (SELECT count(*) FROM order_events e WHERE e.order_id = o.id AND (e.condition_id = l.condition_id OR e.condition_id IS NULL)
                    AND e.status = 'active' AND e.event_type = 'change_request'
                    AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.order_id = o.id AND d.status <> 'void'
                                      AND d.revision_kind = 'change' AND d.created_at > e.created_at))::int AS change_requests
           FROM order_lines l JOIN orders o ON o.id = l.order_id
          WHERE l.condition_id = ANY($1::bigint[]) AND o.state <> 'void'
          ORDER BY l.condition_id, o.id DESC`, [conditionIds]);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "42P01" || code === "42703") return out;
      throw error;
    }
    for (const x of r.rows as any[]) {
      out.set(Number(x.condition_id), {
        orderId: Number(x.order_id), orderNo: String(x.order_no), state: String(x.state),
        revisionNo: x.revision_no === null || x.revision_no === undefined ? null : Number(x.revision_no),
        open: Number(x.open_count ?? 0), nextDue: dateStr(x.next_due), extended: Number(x.extended ?? 0),
        submissions: Number(x.submissions ?? 0), receivedOn: dateStr(x.received_on), deemed: Boolean(x.deemed),
        changeRequests: Number(x.change_requests ?? 0)
      });
    }
    return out;
  }

  /**
   * 回ごとの 予定・実績・検収書・支払（複数回の条件）。条件の系列ぜんぶから。
   *
   * 実績は検収書を document_id で、支払を payment_allocations.event_id で指す。
   * 予定の回で実績がまだのものも1回として出す（何回目まで進んだかが見える）。
   */
  async rounds(conditionIds: number[]): Promise<Map<number, GridRound[]>> {
    const out = new Map<number, GridRound[]>();
    if (!conditionIds.length) return out;
    const r = await this.database.query(
      `WITH base AS (
         SELECT c.id AS row_id, COALESCE(c.series_id, c.id) AS series
           FROM conditions c WHERE c.id = ANY($1::bigint[])
       ), ser AS (
         SELECT b.row_id, x.id AS condition_id FROM base b
           JOIN conditions x ON COALESCE(x.series_id, x.id) = b.series
       )
       SELECT ser.row_id, s.id AS schedule_id, s.seq, s.label, s.planned_amount, s.due_on,
              e.id AS event_id, e.occurred_on, e.inspected_on, e.quantity, e.amount,
              d.id AS doc_id, d.document_no AS doc_no, d.status AS doc_status,
              (SELECT dv.sent_at FROM document_delivery(d.id) dv) AS doc_sent_at,
              y.id AS pay_id, y.payment_no, y.status AS pay_status, y.amount AS pay_amount,
              y.due_on AS pay_due_on, y.paid_on AS pay_paid_on, y.note AS pay_note
         FROM ser
         JOIN condition_events e ON e.condition_id = ser.condition_id AND e.status = 'active'
         LEFT JOIN condition_schedules s ON s.id = e.schedule_id
         LEFT JOIN documents d ON d.id = e.document_id AND d.status <> 'void'
         LEFT JOIN LATERAL (
           SELECT p.* FROM payment_allocations al JOIN payments p ON p.id = al.payment_id
            WHERE al.event_id = e.id AND p.status <> 'canceled'
            ORDER BY p.id DESC LIMIT 1
         ) y ON true
       UNION ALL
       SELECT ser.row_id, s.id, s.seq, s.label, s.planned_amount, s.due_on,
              NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
              NULL, NULL, NULL, NULL, NULL, NULL, NULL
         FROM base ser
         JOIN condition_schedules s ON s.condition_id = ser.row_id
        WHERE NOT EXISTS (SELECT 1 FROM condition_events e
                           WHERE e.schedule_id = s.id AND e.status = 'active')
       ORDER BY 1, 3 NULLS LAST, 8 NULLS LAST, 7 NULLS LAST`, [conditionIds]);
    for (const x of r.rows as any[]) {
      const list = out.get(Number(x.row_id)) ?? [];
      list.push({
        scheduleId: int(x.schedule_id), seq: x.seq === null ? null : Number(x.seq), label: str(x.label),
        plannedAmount: int(x.planned_amount), dueOn: dateStr(x.due_on),
        eventId: int(x.event_id), occurredOn: dateStr(x.occurred_on), inspectedOn: dateStr(x.inspected_on),
        quantity: x.quantity === null || x.quantity === undefined ? null : Number(x.quantity),
        amount: int(x.amount),
        doc: x.doc_id ? { id: Number(x.doc_id), documentNo: str(x.doc_no), status: String(x.doc_status),
                          phase: phaseOf(String(x.doc_status), x.doc_sent_at) } : null,
        payment: x.pay_id ? { id: Number(x.pay_id), paymentNo: str(x.payment_no), status: String(x.pay_status),
                              amount: Number(x.pay_amount), dueOn: dateStr(x.pay_due_on), paidOn: dateStr(x.pay_paid_on),
                              note: str(x.pay_note) } : null
      });
      out.set(Number(x.row_id), list);
    }
    return out;
  }

  /**
   * 案件に出てくる取引先と、その契約。
   *
   * 条件が契約に紐づいていればそれ、無ければその取引先の締結済みの基本契約・
   * 単体契約のうち新しいもの。どちらも無ければ「契約なし」で、束の見出しが赤くなる。
   */
  async parties(matterId: number): Promise<GridParty[]> {
    try {
      // 束の側（委託料・実費・手数料＝業務委託／許諾料・製品＝許諾）に合う契約だけを引く。
      //   1. 条件が紐づいている契約（人が付けたもの）
      //   2. その取引先の締結済みの基本契約・単体契約のうち、側が合うもの。
      //      移行した契約は側（domain）が空なので、番号が文書番号と同じもの
      //      （V2 では計算書や発注書ごとに契約の行があった）は契約と見なさない。
      //      業務委託の束に許諾の契約（ARC-LIC）を出さない。
      const r = await this.database.query(
        `WITH mine AS (
           SELECT c.counterparty_id AS party_id,
                  bool_or(c.kind IN ('service', 'expense', 'fee', 'late_interest')) AS has_service,
                  bool_or(c.kind IN ('license', 'product')) AS has_license
             FROM matter_links ml
             JOIN conditions c ON ml.target_type = 'condition' AND c.id::text = ml.target_ref
            WHERE ml.matter_id = $1 AND c.counterparty_id IS NOT NULL
              AND c.status NOT IN ('void', 'superseded')
            GROUP BY c.counterparty_id
         )
         SELECT p.id, p.name, p.party_code,
                -- その相手に決定済みの発注書があるか、あるならそれが基本契約ありと言っているか。
                -- 基本契約を結ばず発注書の約款だけで取引する相手は「契約なし」が正常。
                (SELECT count(DISTINCT d.id)::int
                   FROM matter_links ml
                   JOIN conditions c ON ml.target_type = 'condition' AND c.id::text = ml.target_ref
                   JOIN document_conditions dc ON dc.condition_id = c.id
                   JOIN documents d ON d.id = dc.document_id AND d.status <> 'void' AND d.status <> 'draft'
                   LEFT JOIN document_template_versions tv ON tv.id = d.template_version_id
                   LEFT JOIN document_templates t ON t.id = tv.template_id
                  WHERE ml.matter_id = $1 AND c.counterparty_id = p.id
                    AND (t.template_key IN ('purchase_order', 'intl_purchase_order')
                         OR (t.template_key IS NULL AND d.manual_inputs ->> 'documentKind' IN ${ORDER_IMPORT_KINDS}))) AS orders,
                (SELECT count(DISTINCT d.id)::int
                   FROM matter_links ml
                   JOIN conditions c ON ml.target_type = 'condition' AND c.id::text = ml.target_ref
                   JOIN document_conditions dc ON dc.condition_id = c.id
                   JOIN documents d ON d.id = dc.document_id AND d.status <> 'void' AND d.status <> 'draft'
                   JOIN document_template_versions tv ON tv.id = d.template_version_id
                   JOIN document_templates t ON t.id = tv.template_id
                  WHERE ml.matter_id = $1 AND c.counterparty_id = p.id
                    AND t.template_key IN ('purchase_order', 'intl_purchase_order')
                    AND lower(COALESCE(d.rendered_values ->> 'HAS_BASE_CONTRACT',
                                       d.manual_inputs ->> 'HAS_BASE_CONTRACT', ''))
                        IN ('true', 'はい', '1', 'あり')) AS orders_claiming_base,
                COALESCE(
                  (SELECT a.id FROM matter_links ml
                     JOIN conditions c ON ml.target_type = 'condition' AND c.id::text = ml.target_ref
                     JOIN agreements a ON a.id = c.agreement_id
                    WHERE ml.matter_id = $1 AND c.counterparty_id = p.id
                      AND c.status NOT IN ('void', 'superseded')
                      AND a.status = 'executed' AND a.terminated_on IS NULL
                      AND COALESCE(a.kind, 'master') IN ('master', 'standalone')
                    ORDER BY a.id DESC LIMIT 1),
                  (SELECT a.id FROM agreements a
                    WHERE a.counterparty_id = p.id AND a.status = 'executed' AND a.terminated_on IS NULL
                      AND COALESCE(a.kind, 'master') IN ('master', 'standalone')
                      AND (a.domain IS NULL
                           OR (a.domain = 'service' AND mine.has_service)
                           OR (a.domain = 'hybrid' AND (mine.has_service OR mine.has_license))
                           OR (a.domain = 'license' AND mine.has_license AND NOT mine.has_service))
                      AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.document_no = a.agreement_no)
                    ORDER BY (a.domain IS NOT NULL) DESC, a.executed_on DESC NULLS LAST, a.id DESC LIMIT 1)
                ) AS agreement_id
           FROM parties p
           JOIN mine ON mine.party_id = p.id
          ORDER BY p.name`, [matterId]);
      const ids = (r.rows as any[]).map((x) => int(x.agreement_id)).filter((x): x is number => x !== null);
      const agreements = ids.length
        ? await this.database.query(
            `SELECT id, agreement_no, kind, domain FROM agreements WHERE id = ANY($1::bigint[])`, [ids])
        : { rows: [] as any[] };
      const byId = new Map((agreements.rows as any[]).map((a) => [Number(a.id), a]));
      return (r.rows as any[]).map((x) => {
        const a = int(x.agreement_id) !== null ? byId.get(int(x.agreement_id)!) : undefined;
        const orders = Number(x.orders ?? 0);
        const claiming = Number(x.orders_claiming_base ?? 0);
        const contract: GridParty["contract"] = a ? "agreement"
          : claiming > 0 ? "claimed"
          : orders > 0 ? "spot"
          : "none";
        return {
          id: Number(x.id), name: String(x.name ?? ""), partyCode: str(x.party_code),
          agreement: a ? { id: Number(a.id), agreementNo: str(a.agreement_no), kind: String(a.kind ?? "master"),
                           domain: str(a.domain) } : null,
          contract, orders
        };
      });
    } catch (error) { throw translate(error); }
  }
}
