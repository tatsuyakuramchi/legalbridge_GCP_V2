import { applySettlement, mattersOfPayment } from "../matters/settlement-service.js";
import { inTransaction, type Queryable, type Transactable } from "../core/db.js";
import { dateStr, str } from "../core/db.js";
import { DomainError, translate } from "../core/errors.js";
import { recordAudit } from "../core/audit.js";
import { checkPaymentDue, dueLimitFrom, isFreelanceActTarget, type DueCheck } from "./compliance.js";
import { payDateFromDelivery, payDateFromTerms } from "../conditions/payment-terms.js";

/**
 * 合計を、重みの比で割る。端数は最後の1本に寄せる。
 *
 * 按分してから丸めると合計が1円ずれ、支払の額と割当の合計が合わなくなる。
 * 重みが全部0（額の入っていない実績しかない）なら、割りようがないので
 * 先頭に全部置く。0円の割当を並べるより、どこに乗っているかが見えるほうがよい。
 */
export function splitToTotal(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!(sum > 0)) return weights.map((_, i) => (i === 0 ? total : 0));
  const head = weights.slice(0, -1).map((w) => Math.round((total * w) / sum));
  return [...head, total - head.reduce((a, b) => a + b, 0)];
}
import { consumptionTax, resolveWithholdingEnabled, withholdingFor, withholdingPartyOf } from "../royalty/tax.js";

export { withholdingPartyOf };

/**
 * 源泉の対象額（税込）。立替金（税区分が非課税・不課税の条件＝経費の実費）は源泉の対象にしない。
 *
 * 経理提出の帳票（exports/accounting.ts）は 非課税・不課税 を「立替金」の列に出し、源泉の期待値も
 * 立替金を除いて計算している。支払を立てるときに立替金まで含めて源泉を出していたので、帳票の
 * 源泉税が（小計＋立替金）× 10.21% になっていた（2026-10・11 の支払Excel で経理から指摘）。
 * 同じ規則にそろえる。消費税は立替金に掛からないので、そのまま足す。
 */
export function withholdingBaseOf(lines: Array<{ amount: number; taxCategory: string | null | undefined }>, tax: number): number {
  const fee = lines.filter((l) => String(l.taxCategory ?? "taxable") !== "exempt")
    .reduce((sum, l) => sum + (Number(l.amount) || 0), 0);
  return fee + (Number(tax) || 0);
}
import { taxRateFor } from "../royalty/economics.js";
import { taxRoundingOf, taxWithRounding } from "../core/rounding.js";

import { allocateNumber } from "../core/numbering.js";

/** 支払の一覧の上限。これに達したら画面で「打ち切り」を出す。 */
export const PAYMENT_LIST_MAX = 5000;

export interface PaymentRow {
  id: number;
  paymentNo: string | null;
  direction: "in" | "out";
  party: { id: number; name: string; kind: string } | null;
  currency: string;
  amount: number;
  taxAmount: number;
  withholdingAmount: number;
  basisReceivedOn: string | null;
  dueOn: string | null;
  paidOn: string | null;
  status: string;
  allocations: Array<{ conditionId: number; conditionNo: string | null; eventId: number | null; amount: number }>;
  /** 備考（お金の画面の「修正」で直す）。 */
  note: string | null;
  due: DueCheck;
}

/**
 * 支払。条件と実績への割当を必ず持たせる。
 * V2 には割当の表が無く、根拠のない支払行（レガシーの royalty_payments）が
 * 残っていたので、V3 では割当なしで作れないようにする。
 */
/**
 * 条件明細の支払条件から支払期日を出す（A-040）。
 *
 * 「月末締め翌月末払い」のような文言は条件が持っていて、予定の回（明細）は
 * それを読んで支払日を出している。予定を立てずに実績から支払を起こすと、
 * これまでは 60日（下請法の上限）へ落ちていた。上限は「これを超えるな」で
 * あって約束の日ではないので、条件に書いてあるならそれを使う。
 *
 * 条件が複数あるときは、読めた日のいちばん遅い日（全部の条件を満たす日）。
 * 「月末締め翌月末払い」のような規則のほか、「2026-12-31」のように日付が
 * 書いてあるものも読む（V1・V2 から来た条件に多い）。
 * 読めない文言（「30日以内」など。締め日が決まらない）は使わない。
 */
export function dueFromPaymentTerms(
  basis: string | null, terms: Array<string | null | undefined>, partyKind?: string | null
): string | null {
  if (!basis) return null;
  const days = terms
    .map((t) => payDateFromTerms(basis, t, partyKind))
    .filter((d): d is string => Boolean(d))
    .sort();
  return days[days.length - 1] ?? null;
}

/**
 * 二重払いを止めた支払の名乗り。
 *
 * 内部の id（「支払 #26」）だけでは、お金の画面で探しても見つからない。
 * あちらに並ぶのは PAY-2026-0026 のほうで、別物だと思って探し回ることになる。
 * 番号・状態・金額・期日と、**この文書のどの実績と重なっているか**まで出す。
 *
 * 「出どころの検収書」は書かない。payments は文書への列を持たず、繋がりは
 * 割当 → 実績 → 実績のいまの document_id という辿り方しかない。実績の
 * document_id は訂正版を出せば移り、元を無効にすれば外れるので、いま辿れる
 * 文書は「支払を立てたときの文書」とは限らない。確かめようのないものを
 * 書くと、人はそれを信じて別のところを探す。
 */
const BLOCKING_PAYMENT_SQL = `
  p.id, p.payment_no, p.status, p.amount, p.due_on`;

interface BlockingPayment {
  id: number; payment_no: string | null; status: string;
  amount: string | number | null; due_on: unknown;
  /** この文書と重なっている実績（日付と金額）。無ければ空。 */
  overlap?: string | null;
}

/** 画面と同じ語。支払1件の状態。 */
const PAYMENT_STATE_LABEL: Record<string, string> = {
  planned: "未払", approved: "未払", paid: "支払済み", canceled: "取消済み"
};

/** 止めた支払を、人が次に動ける言い方にする。 */
function blockedBy(row: BlockingPayment, what: string): DomainError {
  const name = row.payment_no ?? `#${row.id}`;
  const facts = [
    PAYMENT_STATE_LABEL[row.status] ?? row.status,
    row.amount === null || row.amount === undefined
      ? null : `¥${Number(row.amount).toLocaleString("ja-JP")}`,
    dateStr(row.due_on) ? `期日 ${dateStr(row.due_on)}` : null
  ].filter(Boolean).join("・");
  return new DomainError("CONFLICT",
    `${what}の実績には、すでに支払 ${name}（${facts}）が立っています。`
    + (row.overlap ? `重なっている実績：${row.overlap}。` : "")
    + "二重に払わないために止めています。"
    + `立て直すなら、お金の画面で ${name} を取り消してから作り直してください`);
}

export class PaymentService {
  constructor(private readonly database: Transactable) {}

  /**
   * 支払を直に起こす。計算書を伴わない費用（顧問料・実費など）向け。
   *
   * 期日は取適法の検査を通す。受領日から60日を超える期日は、相手先が
   * 特定受託事業者（個人）なら止める。法人相手なら社内基準としての警告に
   * とどめ、記録だけ残す。
   */
  /**
   * 支払を手で立てる。
   *
   * 条件（conditionId）を渡せば、相手先・通貨・向きはその条件から決まり、
   * 支払額の全部をその条件に割り当てる。案件の画面から「この条件に払う」を
   * 立てる口で、割当が付くので案件からも辿れる（案件の支払は割当経由で引く）。
   * 条件を渡さない支払は割当なし（あとで割当画面で付ける）。
   */
  async create(input: {
    partyId?: number | null;
    direction?: "in" | "out" | null;
    amount: number;
    currency?: string | null;
    taxAmount?: number;
    withholdingAmount?: number;
    basisReceivedOn?: string | null;
    dueOn?: string | null;
    note?: string | null;
    /** 割当先の条件。相手先・通貨・向きの出どころにもなる。 */
    conditionId?: number | null;
    /** どの実績に対する支払か。条件と組で渡す。 */
    eventId?: number | null;
  }, actor: string) {
    if (!Number.isFinite(input.amount) || input.amount < 0) {
      throw new DomainError("VALIDATION", "金額は0以上の整数（最小通貨単位）です");
    }
    if (!input.partyId && !input.conditionId) {
      throw new DomainError("VALIDATION", "相手先か、割り当てる条件のどちらかは必要です");
    }
    try {
      return await inTransaction(this.database, async (client) => {
        let condition: { id: number; conditionNo: string | null; counterpartyId: number | null;
                         currency: string; direction: "in" | "out"; status: string } | null = null;
        if (input.conditionId) {
          const c = await client.query(
            `SELECT id, condition_no, counterparty_id, currency, direction, status
               FROM conditions WHERE id = $1`, [input.conditionId]);
          const row = c.rows[0] as Record<string, any> | undefined;
          if (!row) throw new DomainError("NOT_FOUND", `条件 ${input.conditionId} が見つかりません`);
          if (row.status === "void" || row.status === "superseded") {
            throw new DomainError("CONFLICT", `条件 ${row.condition_no ?? row.id} は無効化または改訂済みです。今の版に立ててください`);
          }
          if (!row.counterparty_id) {
            throw new DomainError("VALIDATION", "条件に相手先が入っていないので支払を立てられません");
          }
          condition = { id: Number(row.id), conditionNo: str(row.condition_no),
                        counterpartyId: Number(row.counterparty_id), currency: String(row.currency ?? "JPY"),
                        direction: String(row.direction) === "out" ? "out" : "in", status: String(row.status) };
          if (input.partyId && Number(input.partyId) !== condition.counterpartyId) {
            throw new DomainError("VALIDATION", "相手先が条件の相手先と違います。条件の相手先に立ててください");
          }
        }
        const partyId = Number(input.partyId ?? condition?.counterpartyId);
        // 権利を許諾する側（out）は受け取る側なので入金、取得側（in）は支払。
        const direction: "in" | "out" = input.direction
          ?? (condition ? (condition.direction === "out" ? "in" : "out") : "out");
        const currency = input.currency ?? condition?.currency ?? "JPY";
        const party = await client.query(
          "SELECT id, name, kind FROM parties WHERE id = $1", [partyId]);
        const p = party.rows[0] as { id: number; name: string; kind: string } | undefined;
        if (!p) throw new DomainError("NOT_FOUND", `取引先 ${partyId} が見つかりません`);

        // 取適法。個人＝特定受託事業者として扱う。
        const check = checkPaymentDue({
          applicable: direction === "out" && p.kind === "individual",
          basisDate: input.basisReceivedOn ?? null,
          dueOn: input.dueOn ?? null
        });
        if (check.verdict === "over_limit") {
          throw new DomainError(
            "VALIDATION",
            `支払期日が受領日から ${check.days} 日後です。60日以内（${check.limitDate} まで）にしてください`,
            { check });
        }

        const no = await allocateNumber(client, { prefix: "PAY", table: "payments", column: "payment_no" });
        const inserted = await client.query(
          `INSERT INTO payments (payment_no, direction, party_id, currency, amount,
                                 tax_amount, withholding_amount,
                                 basis_received_on, due_on, status, note)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'planned', $10)
           RETURNING id, payment_no`,
          [no, direction, partyId, currency,
           Math.round(input.amount), Math.round(input.taxAmount ?? 0),
           Math.round(input.withholdingAmount ?? 0),
           input.basisReceivedOn ?? null, input.dueOn ?? null, input.note ?? null]);
        const row = inserted.rows[0] as { id: number; payment_no: string };
        const id = Number(row.id);

        // 条件宛てなら、税抜の全額をその条件に割り当てる。根拠のない支払行を残さない。
        if (condition && Math.round(input.amount) > 0) {
          await client.query(
            `INSERT INTO payment_allocations (payment_id, condition_id, event_id, amount)
             VALUES ($1, $2, $3, $4)`,
            [id, condition.id, input.eventId ?? null, Math.round(input.amount)]);
        }

        await recordAudit(client, {
          actor, action: "payment.create", targetType: "payment", targetId: id,
          detail: { paymentNo: row.payment_no, party: p.name, amount: input.amount,
                    dueOn: input.dueOn ?? null, compliance: check.verdict,
                    ...(condition ? { conditionId: condition.id, conditionNo: condition.conditionNo,
                                      eventId: input.eventId ?? null } : {}) }
        });
        return { id, paymentNo: row.payment_no, direction, compliance: check,
                 conditionId: condition?.id ?? null };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 支払1件と、その割当を書く。
   *
   * 計算書からも検収書からも同じ手順を踏む（期日の検査 → 記録 → 上限超えの控え）。
   * 入口ごとに書いていたころは、片方だけ直して食い違う余地があった。
   * 支払は必ず割当を持つ。根拠のない支払行を残さないための約束。
   */
  /**
   * 期日の検査と、上限を超えたときの記録。立てるときと直すとき（amend）で
   * 同じ判定を使う。直したのに古い判定が残ると、一覧の「要確認」が嘘になる。
   */
  private async recordDueIssue(
    client: Queryable,
    input: { paymentId: number; applicable: boolean; basis: string | null; dueOn: string | null }
  ): Promise<DueCheck> {
    const due = checkPaymentDue({
      applicable: input.applicable, basisDate: input.basis, dueOn: input.dueOn
    });
    if (due.verdict === "over_limit") {
      await client.query(
        `INSERT INTO data_quality_issues (rule_code, target_type, target_id, severity, detail)
         VALUES ('PAYMENT_DUE_OVER_LIMIT', 'payment', $1, 'high', $2::jsonb)
         ON CONFLICT (rule_code, target_type, target_id) DO UPDATE
           SET detail = EXCLUDED.detail, detected_at = now(), status = 'open'`,
        [input.paymentId, JSON.stringify({
          basis: input.basis, dueOn: input.dueOn,
          overBy: due.overBy, limitDate: due.limitDate })]);
    } else {
      // 上限の内側に戻ったら、開いている記録を閉じる。
      await client.query(
        `UPDATE data_quality_issues SET status = 'resolved', resolved_at = now()
          WHERE rule_code = 'PAYMENT_DUE_OVER_LIMIT' AND target_type = 'payment'
            AND target_id = $1 AND status = 'open'`, [input.paymentId]);
    }
    return due;
  }

  private async writeWithAllocations(
    client: Queryable,
    input: {
      direction: "in" | "out";
      partyId: number;
      partyKind: string | null;
      currency: string;
      net: number;
      tax: number;
      withholding: number;
      basis: string | null;
      dueOn: string | null;
      allocations: Array<{ conditionId: number; eventId: number | null; amount: number }>;
      /** 監査に添える出どころ（計算書 id・文書 id など）。 */
      detail: Record<string, unknown>;
      /** 支払の備考（清算の根拠など）。 */
      note?: string | null;
    },
    actor: string
  ) {
    // 番号は手で立てる支払（create）と同じように振る。ここで振っていな
    // かったので、検収書・計算書から立った支払だけ番号が無く、画面にも
    // 経理の帳票にも「#26」と id が出ていた。
    const no = await allocateNumber(client, { prefix: "PAY", table: "payments", column: "payment_no" });
    const inserted = await client.query(
      `INSERT INTO payments
         (payment_no, direction, party_id, currency, amount, tax_amount, withholding_amount,
          basis_received_on, due_on, status, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date, $9::date, 'planned', $10)
       RETURNING id, payment_no`,
      [no, input.direction, input.partyId, input.currency, input.net, input.tax,
       input.withholding, input.basis, input.dueOn, input.note ?? null]);
    const paymentId = Number((inserted.rows[0] as { id: number }).id);
    const paymentNo = str((inserted.rows[0] as { payment_no: string | null }).payment_no);

    for (const a of input.allocations) {
      await client.query(
        `INSERT INTO payment_allocations (payment_id, condition_id, event_id, amount)
         VALUES ($1, $2, $3, $4)`,
        [paymentId, a.conditionId, a.eventId, a.amount]);
    }

    const due = await this.recordDueIssue(client, {
      paymentId,
      applicable: input.direction === "out" && isFreelanceActTarget(input.partyKind),
      basis: input.basis, dueOn: input.dueOn
    });

    await recordAudit(client, {
      actor, action: "payment.create", targetType: "payment", targetId: paymentId,
      detail: {
        ...input.detail, paymentNo, direction: input.direction,
        amount: input.net, tax: input.tax, withholding: input.withholding,
        basis: input.basis, dueOn: input.dueOn, dueVerdict: due.verdict
      }
    });
    return {
      paymentId, paymentNo, direction: input.direction, amount: input.net,
      tax: input.tax, withholding: input.withholding, dueOn: input.dueOn, due
    };
  }

  /**
   * 計算書（1枚）から支払を立てる。
   *
   * 束ねた計算書は1枚に条件のぶんだけ計算書行が並ぶ。条件ごとに支払を立てると、
   * 相手先には1枚しか出していないのに支払が何件も並び、経理提出用の表も
   * 行がばらける。支払は文書1枚につき1件にし、条件ごとに割当を作る。
   * 割当がそのまま経理の「支払内容」になる。
   */
  async createFromStatementDocument(
    documentId: number, actor: string, options: { dueOn?: string | null } = {}
  ) {
    try {
      return await inTransaction(this.database, async (client) => {
        const found = await client.query(
          `SELECT s.id AS statement_id, s.condition_id, s.currency, s.net_amount, s.tax_amount,
                  c.direction, c.tax_category, c.payment_terms,
                  -- 取り分のある条件（A-068）は受取人へ払う。空なら条件の相手先。
                  COALESCE(s.payee_party_id, c.counterparty_id) AS counterparty_id,
                  s.payee_party_id,
                  p.kind AS party_kind, p.withholding,
                  p.residency, p.treaty_rate_pct, p.treaty_docs_received_on,
                  e.id AS event_id, e.occurred_on, sp.pay_on AS schedule_pay_on
             FROM statements s
             JOIN conditions c ON c.id = s.condition_id
             LEFT JOIN parties p ON p.id = COALESCE(s.payee_party_id, c.counterparty_id)
             LEFT JOIN LATERAL (
               SELECT id, occurred_on FROM condition_events
                WHERE condition_id = s.condition_id AND document_id = s.document_id
                  AND status = 'active'
                ORDER BY id DESC LIMIT 1
             ) e ON true
             -- 紙に出した支払期日。予定の回が持っている。実績が何件あっても
             -- 紙は1枚なので、回をまたぐときはいちばん遅い日を見る。
             LEFT JOIN LATERAL (
               SELECT max(sc.pay_on) AS pay_on
                 FROM condition_events ev
                 JOIN condition_schedules sc ON sc.id = ev.schedule_id
                WHERE ev.condition_id = s.condition_id AND ev.document_id = s.document_id
                  AND ev.status = 'active'
             ) sp ON true
            WHERE s.document_id = $1
            ORDER BY s.id
              FOR UPDATE OF s`, [documentId]);
        const rows = found.rows as Array<Record<string, any>>;
        if (!rows.length) {
          throw new DomainError("VALIDATION", `文書 ${documentId} に計算書がありません`);
        }

        // 紙に印字した支払期日。これが相手への約束なので、支払もこの日にする。
        //
        // 期日の出どころは3つある。
        //   1. 紙（文書作成フォームで人が入れた日。入れなければ 2 が出る）
        //   2. 予定明細の支払日（condition_schedules.pay_on）
        //   3. 条件明細の支払条件（「月末締め翌月末払い」）を起算日に当てる
        //   4. 実績のいちばん遅い発生日 + 60日（下請法の上限。どれも無いとき）
        // 支払は 2 → 3 しか見ていなかったので、フォームで 09-18 と入れて
        // 印字した紙に対して、支払が 10-30 で立っていた。焼き付けた値を
        // 先に見る。何がその日を決めたかに関わらず、紙と支払が揃う。
        const printed = await client.query(
          `SELECT COALESCE(d.rendered_values ->> 'paymentDueDate',
                           d.rendered_values ->> 'PAYMENT_DATE',
                           d.rendered_values ->> '支払期日') AS due_on
             FROM documents d WHERE d.id = $1`, [documentId]);
        const printedDueOn = (() => {
          const raw = str((printed.rows[0] as { due_on?: unknown } | undefined)?.due_on);
          // 日付として読めない形（和暦・「未定」など）は使わない。
          return raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;
        })();

        // その計算書に載っている実績を全部取る。1本の計算書が実績1件とは
        // 限らない（前金と後金で2明細になる）。いちばん新しい1件だけを
        // 割当にしていたので、紙は2行なのに経理提出用は合計の1行になり、
        // 残りの実績は「支払済み」の印が付かないまま二重払いの余地が残っていた。
        // 取り分のある条件の受取人ごとの計算書（A-068）は、2 人目以降の文書が実績を
        // 指さない（最初の文書が指す）。明細の行から実績を引けば、どの受取人の
        // 計算書でも同じ実績に割り当てられる。
        const eventRows = await client.query(
          `SELECT ev.id, ev.condition_id, ev.amount, ev.occurred_on
             FROM condition_events ev
            WHERE ev.status = 'active'
              AND (ev.document_id = $1
                   OR ev.id IN (SELECT l.event_id FROM statement_lines l
                                 JOIN statements s ON s.id = l.statement_id
                                WHERE s.document_id = $1 AND l.event_id IS NOT NULL))
            ORDER BY ev.id`, [documentId]);
        const eventsByCondition = new Map<number, Array<{ id: number; amount: number }>>();
        for (const e of eventRows.rows as Array<Record<string, any>>) {
          const key = Number(e.condition_id);
          const list = eventsByCondition.get(key) ?? [];
          list.push({ id: Number(e.id), amount: Number(e.amount ?? 0) });
          eventsByCondition.set(key, list);
        }

        const parties = new Set(rows.map((r) => Number(r.counterparty_id)));
        if (parties.size !== 1 || !rows[0].counterparty_id) {
          throw new DomainError("VALIDATION",
            "相手先が1件に決まりません。相手先ごとに計算書を分けてください");
        }
        const directions = new Set(rows.map((r) => String(r.direction)));
        if (directions.size !== 1) {
          throw new DomainError("VALIDATION", "取得と許諾が混ざった計算書からは支払を作れません");
        }
        const currencies = new Set(rows.map((r) => String(r.currency ?? "JPY")));
        if (currencies.size !== 1) {
          throw new DomainError("VALIDATION", "通貨の違う計算書は1件の支払にまとめられません");
        }

        // 同じ条件・実績に二重に支払を立てない。直すなら先の支払を取り消す。
        // 組で突き合わせる（条件だけで見ると、同じ条件の別の回まで塞いでしまう）。
        // 実績の無い計算書は 0 を置いて NULL と突き合わせる。
        const allocations = rows.flatMap((r) => {
          const conditionId = Number(r.condition_id);
          const net = Number(r.net_amount ?? 0);
          const events = eventsByCondition.get(conditionId) ?? [];
          if (events.length <= 1) {
            const only = events[0]?.id
              ?? (r.event_id === null || r.event_id === undefined ? null : Number(r.event_id));
            return [{ conditionId, eventId: only, amount: net }];
          }
          const shares = splitToTotal(net, events.map((e) => e.amount));
          return events.map((e, i) => ({ conditionId, eventId: e.id, amount: shares[i] }));
        });

        // 受取人ごとの計算書（取り分）は、同じ実績に受取人の数だけ支払が立つ。
        // 二重払いの検査は、その受取人への支払だけで見る。
        // 受取人としての分と本人の条件が 1 枚に載る計算書（人ごとに 1 枚）も、その人への支払だけで見る。
        const payeePartyId = rows.some((r) => r.payee_party_id) ? Number(rows[0].counterparty_id) : null;
        const duplicated = await client.query(
          `SELECT ${BLOCKING_PAYMENT_SQL}
             FROM payments p
             JOIN payment_allocations a ON a.payment_id = p.id
             JOIN unnest($1::bigint[], $2::bigint[]) AS t(condition_id, event_id)
               ON a.condition_id = t.condition_id
              AND a.event_id IS NOT DISTINCT FROM NULLIF(t.event_id, 0)
            WHERE p.status <> 'canceled'
              AND ($3::bigint IS NULL OR p.party_id = $3)
            LIMIT 1`,
          [allocations.map((a) => a.conditionId),
           allocations.map((a) => a.eventId ?? 0),
           payeePartyId]);
        if (duplicated.rows[0]) {
          throw blockedBy(duplicated.rows[0] as unknown as BlockingPayment, "この計算書");
        }

        // 権利を許諾する側（out）は受け取る側なので入金、取得側（in）は支払。
        const direction: "in" | "out" = String(rows[0].direction) === "out" ? "in" : "out";
        const currency = String(rows[0].currency ?? "JPY");

        // 金額は計算書の値。すでに条件ごとの税区分で計算し直してある。
        let net = 0;
        let tax = 0;
        for (const r of rows) {
          const amount = Number(r.net_amount ?? 0);
          net += amount;
          tax += r.tax_amount === null || r.tax_amount === undefined
            ? consumptionTax(amount, taxRateFor({
                id: 0, conditionNo: null, currency, pricingModel: "none",
                ratePpm: null, unitAmount: null, flatAmount: null, mgAmount: null, agAmount: null,
                taxCategory: String(r.tax_category ?? "taxable") as "taxable" | "reduced" | "exempt" | "included"
              }))
            : Number(r.tax_amount);
        }
        if (net <= 0) throw new DomainError("VALIDATION", "金額が 0 の計算書からは支払を作れません");

        const withholdingEnabled = direction === "out" && resolveWithholdingEnabled({
          vendorWithholdingEnabled: rows[0].withholding === true,
          entityType: str(rows[0].party_kind),
          residency: str(rows[0].residency)
        });

        // 起算日は実績のいちばん遅い日。全部が出そろってからでないと支払は起きない。
        const dates = rows.map((r) => dateStr(r.occurred_on))
          .filter((d): d is string => Boolean(d)).sort();
        const basis = dates[dates.length - 1] ?? null;
        // 期日は紙に出した支払期日と同じにする。計算書は予定の支払日
        // （{{paymentDueDate}}）を印字しているのに、ここだけ 60日 の上限で
        // 立てていたので、相手に送った紙が 09-18、社内の支払が 10-30 という
        // 食い違いが出ていた。検収書の経路（createFromInspection）は予定の
        // 支払日を見ている。同じにする。
        //
        // 60日 は下請法の上限であって約束の日ではない。どれも無いときだけ
        // そこへ落とす。上限を超えていれば、この後の期日検査が警告を出す
        // （黙って上限へ丸めない）。
        const payOns = rows.map((r) => dateStr(r.schedule_pay_on))
          .filter((d): d is string => Boolean(d)).sort();
        const dueOn = options.dueOn ?? printedDueOn
          ?? payOns[payOns.length - 1]
          ?? dueFromPaymentTerms(basis, rows.map((r) => str(r.payment_terms)), str(rows[0]?.party_kind))
          ?? dueLimitFrom(basis);
        // 源泉は期日で決まる（租税条約の書類が支払日までに届いているか）。期日の後で計算する。
        // 立替金（非課税・不課税）は源泉の対象にしない。
        const base = withholdingBaseOf(rows.map((r) => ({ amount: Number(r.net_amount ?? 0), taxCategory: str(r.tax_category) })), tax);
        const withholding = withholdingFor(base, withholdingEnabled, withholdingPartyOf(rows[0]), dueOn).amount;

        return await this.writeWithAllocations(client, {
          direction, partyId: Number(rows[0].counterparty_id), partyKind: str(rows[0].party_kind),
          currency, net, tax, withholding, basis, dueOn, allocations,
          detail: { documentId, statementIds: rows.map((r) => Number(r.statement_id)) }
        }, actor);
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 検収書から支払を立てる。
   *
   * 当社の支払は検収書か利用許諾計算書のどちらかから起きる。計算書のほうは
   * createFromStatementDocument が受け持つ。こちらは検収書で、文書に結び付いた実績
   * （condition_events.document_id）が支払の中身になる。
   *
   * 1枚の検収書に複数の実績が載る（条件をまたぐ委託料と実費など）。支払は
   * 1枚につき1件にし、実績ごとに割当を作る。経理提出用の「支払内容」は
   * その割当から出るので、行がそのまま経理の明細になる。
   */
  async createFromInspection(documentId: number, actor: string, options: { dueOn?: string | null } = {}) {
    return this.createFromEventRows(
      `e.document_id = $1`, [documentId],
      "この文書に結び付いた実績がありません。実績から作った検収書だけが支払になります",
      (rows) => ({ documentId, eventIds: rows.map((r) => Number(r.event_id)) }), actor, options);
  }

  /**
   * 実績から支払を立てる（検収書はまだ無くてよい）。
   *
   * 作る順番を 条件 → 発注書 → 実績 → 支払 → 検収書 にする（A-13x）。支払の期日が先に決まり、
   * 検収書はそれを印字する（template-context の payOnFor）。検収書から起こす道（createFromInspection）も残す。
   */
  async createFromEvents(eventIds: number[], actor: string, options: { dueOn?: string | null } = {}) {
    const ids = [...new Set(eventIds.map(Number))].filter((n) => Number.isFinite(n) && n > 0);
    if (!ids.length) throw new DomainError("VALIDATION", "実績を選んでください");
    return this.createFromEventRows(
      `e.id = ANY($1::bigint[])`, [ids],
      "選んだ実績が見つかりません（取り消したものは支払になりません）",
      (rows) => ({ eventIds: rows.map((r) => Number(r.event_id)) }), actor, options);
  }

  /**
   * 割当を何本も持つ支払を、額を決めて立てる（未払金の清算。documents/role-apply.ts・arrears.ts）。
   *
   * 清算の覚書で減額・まとめ・相殺した額は、実績からは出ない（実績の額は変えないため）。額と税・源泉は
   * 呼び手が元の支払・実績から按分して決め、ここでは検収書・計算書から立てるときと同じ書き方
   * （writeWithAllocations：番号・割当・期日の検査・監査）で書く。
   * 割当の合計は支払の額と同じにする（経理提出の明細の合計と支払の額を合わせる）。割当は正の額だけ。
   */
  async createWithAllocations(input: {
    direction: "in" | "out";
    partyId: number;
    currency: string;
    net: number;
    tax: number;
    withholding: number;
    basis: string | null;
    dueOn: string | null;
    allocations: Array<{ conditionId: number; eventId: number | null; amount: number }>;
    note?: string | null;
    detail?: Record<string, unknown>;
  }, actor: string) {
    const ints = [input.net, input.tax, input.withholding];
    if (ints.some((n) => !Number.isInteger(n) || n < 0)) {
      throw new DomainError("VALIDATION", "金額・税・源泉は 0 以上の整数（最小通貨単位）です");
    }
    if (input.net <= 0) throw new DomainError("VALIDATION", "金額が 0 の支払は立てられません");
    const allocations = input.allocations.filter((a) => a.amount !== 0);
    if (!allocations.length) throw new DomainError("VALIDATION", "割当の無い支払は立てられません");
    if (allocations.some((a) => !Number.isInteger(a.amount) || a.amount < 0)) {
      throw new DomainError("VALIDATION", "割当は正の整数です");
    }
    const sum = allocations.reduce((a, b) => a + b.amount, 0);
    if (sum !== input.net) {
      throw new DomainError("VALIDATION", `割当の合計（${sum}）が支払の額（${input.net}）と合いません`);
    }
    try {
      return await inTransaction(this.database, async (client) => {
        const party = (await client.query("SELECT id, kind FROM parties WHERE id = $1", [input.partyId])).rows[0] as
          { id: number; kind: string | null } | undefined;
        if (!party) throw new DomainError("NOT_FOUND", `取引先 ${input.partyId} が見つかりません`);
        const ids = [...new Set(allocations.map((a) => a.conditionId))];
        const conds = await client.query("SELECT id FROM conditions WHERE id = ANY($1::bigint[])", [ids]);
        if (conds.rows.length !== ids.length) throw new DomainError("NOT_FOUND", "存在しない条件への割当があります");
        return await this.writeWithAllocations(client, {
          direction: input.direction, partyId: input.partyId, partyKind: str(party.kind), currency: input.currency,
          net: input.net, tax: input.tax, withholding: input.withholding, basis: input.basis, dueOn: input.dueOn,
          allocations, note: input.note ?? null, detail: input.detail ?? {}
        }, actor);
      });
    } catch (error) { throw translate(error); }
  }

  private async createFromEventRows(
    where: string, params: unknown[], emptyMessage: string,
    detailOf: (rows: Array<Record<string, any>>) => Record<string, unknown>,
    actor: string, options: { dueOn?: string | null }
  ) {
    try {
      return await inTransaction(this.database, async (client) => {
        const found = await client.query(
          `SELECT e.id AS event_id, e.amount, e.occurred_on, e.inspected_on, e.deliverable,
                  c.id AS condition_id, c.direction, c.tax_category, c.currency,
                  c.counterparty_id, c.payment_terms,
                  p.kind AS party_kind, p.withholding,
                  p.residency, p.treaty_rate_pct, p.treaty_docs_received_on,
                  s.pay_on AS schedule_pay_on,
                  d.manual_inputs->>'tax_rounding' AS tax_rounding,
                  d.rendered_values->'delivery_line_items' AS printed_lines,
                  d.rendered_values->'late_fees' AS printed_late
             FROM condition_events e
             JOIN conditions c ON c.id = e.condition_id
             LEFT JOIN parties p ON p.id = c.counterparty_id
             LEFT JOIN condition_schedules s ON s.id = e.schedule_id
             LEFT JOIN documents d ON d.id = e.document_id
            WHERE ${where} AND e.status = 'active'
            ORDER BY e.id
              FOR UPDATE OF e`, params);
        const rows = found.rows as Array<Record<string, any>>;
        if (!rows.length) throw new DomainError("VALIDATION", emptyMessage);

        const parties = new Set(rows.map((r) => Number(r.counterparty_id)));
        if (parties.size !== 1 || !rows[0].counterparty_id) {
          throw new DomainError("VALIDATION",
            "相手先が1件に決まりません。相手先ごとに検収書を分けてください");
        }
        const directions = new Set(rows.map((r) => String(r.direction)));
        if (directions.size !== 1) {
          throw new DomainError("VALIDATION", "取得と許諾が混ざった文書からは支払を作れません");
        }

        // 同じ実績に二重に支払を立てない。直すなら先の支払を取り消す。
        const duplicated = await client.query(
          `SELECT ${BLOCKING_PAYMENT_SQL},
                  (SELECT string_agg(
                            COALESCE(e2.occurred_on::text, '日付なし')
                            || ' ¥' || to_char(COALESCE(e2.amount, 0), 'FM999,999,999,999'), '・'
                            ORDER BY e2.occurred_on)
                     FROM payment_allocations a2
                     JOIN condition_events e2 ON e2.id = a2.event_id
                    WHERE a2.payment_id = p.id AND a2.event_id = ANY($1::bigint[])) AS overlap
             FROM payments p
             JOIN payment_allocations a ON a.payment_id = p.id
            WHERE a.event_id = ANY($1::bigint[]) AND p.status <> 'canceled'
            LIMIT 1`,
          [rows.map((r) => Number(r.event_id))]);
        if (duplicated.rows[0]) {
          throw blockedBy(duplicated.rows[0] as unknown as BlockingPayment, "この実績");
        }

        // 権利を許諾する側（out）は受け取る側なので入金、取得側（in）は支払。
        const direction: "in" | "out" = String(rows[0].direction) === "out" ? "in" : "out";
        const currency = String(rows[0].currency ?? "JPY");

        // 消費税は税区分ごとに掛けて足す。区分をまとめて10%にすると
        // 軽減や非課税が混じった検収書で合わなくなる。
        // 端数は紙と同じに：税率ごとの合計に掛け、検収書で選んだ丸め方（既定は切り上げ）で
        // 丸める。行ごとに切り捨てていたので、紙の消費税と支払・経理の消費税が 1 円ずれていた。
        const rounding = taxRoundingOf(rows[0].tax_rounding);
        let net = 0;
        const byRate = new Map<number, number>();
        for (const r of rows) {
          const amount = Number(r.amount ?? 0);
          net += amount;
          const rate = taxRateFor({
            id: 0, conditionNo: null, currency, pricingModel: "none",
            ratePpm: null, unitAmount: null, flatAmount: null, mgAmount: null, agAmount: null,
            taxCategory: String(r.tax_category ?? "taxable") as "taxable" | "reduced" | "exempt" | "included"
          });
          byRate.set(rate, (byRate.get(rate) ?? 0) + amount);
        }
        let tax = 0;
        for (const [rate, amount] of byRate) tax += taxWithRounding(amount, rate, rounding);
        if (net <= 0) throw new DomainError("VALIDATION", "金額が 0 の実績からは支払を作れません");

        const withholdingEnabled = direction === "out" && resolveWithholdingEnabled({
          vendorWithholdingEnabled: rows[0].withholding === true,
          entityType: str(rows[0].party_kind),
          residency: str(rows[0].residency)
        });

        // 起算日は検収日（無ければ納品日）のいちばん遅い日。全部が済んでからでないと
        // 支払は起きない。
        const basisDates = rows
          .map((r) => dateStr(r.inspected_on) ?? dateStr(r.occurred_on))
          .filter((d): d is string => Boolean(d))
          .sort();
        const basis = basisDates[basisDates.length - 1] ?? null;

        // 期日は納品日が起点（検収書の明細の支払日と同じ規則）。個人は納品月の
        // 翌月 20 日、法人は翌月末日（payDateFromDelivery）。条件の納期や予定の回の
        // 支払日からは出さない：早くても遅れても、納品した日から数える。
        // 回をまたいで納品日が違えば、いちばん遅い納品日。納品日が無ければ検収日。
        // 60日は下請法の上限であって約束の日ではないので、どれも無いときだけ。
        const deliveredDates = rows.map((r) => dateStr(r.occurred_on))
          .filter((d): d is string => Boolean(d)).sort();
        const delivered = deliveredDates[deliveredDates.length - 1] ?? basis;
        // 検収書の行に刷った支払日（人が直していればその日）が先。行の既定も納品日からの同じ規則なので、
        // 直していなければ結果は変わらない。直した日を無視すると、紙と支払の期日が食い違う。
        const eventIds = new Set(rows.map((r) => Number(r.event_id)));
        const printed = (Array.isArray(rows[0].printed_lines) ? rows[0].printed_lines as Array<Record<string, unknown>> : [])
          .filter((l) => eventIds.has(Number(l.event_id)))
          .map((l) => String(l.payment_date ?? "").trim())
          .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
        // 未払いの代金の遅延損害金を載せた検収書は、紙のお支払予定日を遅延損害金の行の日（この書面で払う日）に
        // そろえている（template-context の latePayOn）。支払もその日にする。行の支払日のままだと、紙は 12/25 なのに
        // 支払は元の期日（10/31）で立ち、経理提出用の月も紙とずれる。
        const lateEnds = rows.flatMap((r) => Array.isArray(r.printed_late) ? r.printed_late as Array<Record<string, unknown>> : [])
          .filter((l) => l.unpaid === true)
          .map((l) => String(l.end_on ?? "").trim())
          .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
        const fromLines = printed[printed.length - 1]
          ?? payDateFromDelivery(delivered, str(rows[0].party_kind))
          ?? dueLimitFrom(basis);
        const lateEnd = lateEnds[lateEnds.length - 1] ?? null;
        const dueOn = options.dueOn
          ?? (lateEnd && (!fromLines || lateEnd > fromLines) ? lateEnd : fromLines);
        // 源泉は期日で決まる（租税条約の書類が支払日までに届いているか）。期日の後で計算する。
        // 立替金（非課税・不課税の実費）は源泉の対象にしない。
        const base = withholdingBaseOf(rows.map((r) => ({ amount: Number(r.amount ?? 0), taxCategory: str(r.tax_category) })), tax);
        const withholding = withholdingFor(base, withholdingEnabled, withholdingPartyOf(rows[0]), dueOn).amount;

        return await this.writeWithAllocations(client, {
          direction, partyId: Number(rows[0].counterparty_id), partyKind: str(rows[0].party_kind),
          currency, net, tax, withholding, basis, dueOn,
          allocations: rows.map((r) => ({
            conditionId: Number(r.condition_id), eventId: Number(r.event_id),
            amount: Number(r.amount ?? 0)
          })),
          detail: detailOf(rows)
        }, actor);
      });
    } catch (error) { throw translate(error); }
  }

  /** 支払の記録（実際に振り込んだ日を入れる）。 */
  /**
   * 支払済みにする。paidOn は実際に払った日（銀行の明細の日付）で、押した日ではない。
   * 先の日付は払っていないので受け付けない（東京の今日まで）。
   */
  async markPaid(paymentId: number, paidOn: string, actor: string, now = new Date()) {
    const todayTokyo = new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(paidOn ?? ""))) {
      throw new DomainError("VALIDATION", "支払日（実際に払った日）を入れてください");
    }
    if (paidOn > todayTokyo) {
      throw new DomainError("VALIDATION", `支払日 ${paidOn} は先の日付です。実際に払った日を入れてください（今日は ${todayTokyo}）`);
    }
    try {
      return await inTransaction(this.database, async (client) => {
        const updated = await client.query(
          `UPDATE payments SET status = 'paid', paid_on = $2::date, updated_at = now()
            WHERE id = $1 AND status <> 'canceled'
            RETURNING id, due_on, basis_received_on`,
          [paymentId, paidOn]);
        const row = updated.rows[0] as Record<string, any> | undefined;
        if (!row) throw new DomainError("NOT_FOUND", `支払 ${paymentId} が見つかりません`);
        await recordAudit(client, {
          actor, action: "payment.paid", targetType: "payment", targetId: paymentId,
          detail: { paidOn, dueOn: dateStr(row.due_on) }
        });
        // 期日までに払えたら、期日超過の記録を閉じる。
        await client.query(
          `UPDATE data_quality_issues SET status = 'resolved', resolved_at = now()
            WHERE rule_code = 'PAYMENT_DUE_OVER_LIMIT' AND target_type = 'payment' AND target_id = $1`,
          [paymentId]);
        // 払い切れた案件は台帳から完了にする（docs/v3-matter-task-unification.md §12）。
        // 判定で失敗しても支払の記録は残す（日次の点検がまた見る）。
        let completedMatters: number[] = [];
        await client.query("SAVEPOINT settle_matters");
        try {
          const matters = await mattersOfPayment(client, paymentId);
          const settled = matters.length ? await applySettlement(client, matters) : null;
          completedMatters = settled?.completed.map((c) => c.matterId) ?? [];
          await client.query("RELEASE SAVEPOINT settle_matters");
        } catch {
          await client.query("ROLLBACK TO SAVEPOINT settle_matters");
        }
        return { paymentId, paidOn, completedMatters };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 管理者が支払を直す（A-041）。
   *
   * 支払は自動で立つ（計算書・検収書から）ので、元の条件や実績が間違っていた
   * ときは取り消して立て直すのが本筋。とはいえ、期日を1日ずらす・受領日を
   * 直す・備考を足す、のために取り消して番号を捨てるのは重い。日付と備考は
   * ここで直せるようにする。
   *
   * 金額は直せない。支払の金額は割当（payment_allocations）の合計で、
   * 割当は実績の金額から来ている。ここだけ書き換えると、経理提出用の明細の
   * 合計と支払の金額が合わなくなる。金額が違うなら実績を直して（events.amend）、
   * 支払は取り消して立て直す。
   *
   * 直した内容は監査に残す（前後の値と理由）。理由は必須。
   */
  async amend(
    paymentId: number,
    patch: { dueOn?: string | null; basisReceivedOn?: string | null; paidOn?: string | null;
             note?: string | null;
             /**
              * 源泉税額（保存と同じ単位）。租税条約の書類が後から届いた・国内源泉所得に当たらない
              * と分かった、など自動の計算が合わないときに直す（A-057）。支払済みは直せない。
              */
             withholdingAmount?: number },
    reason: string,
    actor: string
  ) {
    const why = String(reason ?? "").trim();
    if (!why) throw new DomainError("VALIDATION", "修正の理由は必須です");
    const COLUMNS = {
      dueOn: "due_on", basisReceivedOn: "basis_received_on", paidOn: "paid_on", note: "note",
      withholdingAmount: "withholding_amount"
    } as const;
    const keys = (Object.keys(COLUMNS) as Array<keyof typeof COLUMNS>)
      .filter((k) => patch[k] !== undefined);
    if (!keys.length) throw new DomainError("VALIDATION", "直す欄がありません");
    try {
      return await inTransaction(this.database, async (client) => {
        const found = await client.query(
          `SELECT p.id, p.payment_no, p.status, p.amount, p.direction,
                  p.due_on, p.basis_received_on, p.paid_on, p.note, p.withholding_amount, p.tax_amount,
                  party.kind AS party_kind
             FROM payments p
             LEFT JOIN parties party ON party.id = p.party_id
            WHERE p.id = $1 FOR UPDATE OF p`, [paymentId]);
        const row = found.rows[0] as Record<string, any> | undefined;
        if (!row) throw new DomainError("NOT_FOUND", `支払 ${paymentId} が見つかりません`);
        if (String(row.status) === "canceled") {
          throw new DomainError("CONFLICT", "取り消した支払は直せません。立て直してください");
        }
        // 支払済みの日付を消すと「払ったのに未払い」に見える。状態は
        // markPaid / cancel が持つもので、ここでは動かさない。
        if (patch.paidOn === null && String(row.status) === "paid") {
          throw new DomainError("VALIDATION",
            "支払済みの日は空にできません。取り消すなら取消の操作を使ってください");
        }

        if (patch.withholdingAmount !== undefined) {
          if (String(row.status) === "paid") {
            throw new DomainError("CONFLICT", "支払済みの源泉は直せません（納付の記録と合わなくなる）");
          }
          const w = Number(patch.withholdingAmount);
          if (!Number.isInteger(w) || w < 0) throw new DomainError("VALIDATION", "源泉税額は 0 以上の整数で入れてください");
          if (w > Number(row.amount ?? 0) + Number(row.tax_amount ?? 0)) {
            throw new DomainError("VALIDATION", "源泉税額が支払額（税込）を超えています");
          }
        }

        const before: Record<string, unknown> = {};
        const after: Record<string, unknown> = {};
        const sets: string[] = [];
        const params: unknown[] = [paymentId];
        for (const key of keys) {
          const column = COLUMNS[key];
          const next = key === "note"
            ? (String(patch.note ?? "").trim() || null)
            : key === "withholdingAmount" ? Number(patch.withholdingAmount)
            : (patch[key] ?? null);
          const now = column === "note" ? str(row.note)
            : key === "withholdingAmount" ? Number(row.withholding_amount ?? 0)
            : dateStr(row[column]);
          if (next === now) continue;
          before[key] = now;
          after[key] = next;
          params.push(next);
          sets.push(`${column} = $${params.length}${key === "note" ? "" : key === "withholdingAmount" ? "::bigint" : "::date"}`);
        }
        if (!sets.length) return { paymentId, changed: [] as string[] };

        await client.query(
          `UPDATE payments SET ${sets.join(", ")}, updated_at = now() WHERE id = $1`, params);
        await recordAudit(client, {
          actor, action: "payment.amend", targetType: "payment", targetId: paymentId,
          detail: { reason: why, paymentNo: str(row.payment_no), before, after }
        });
        // 期日か受領日を直したら、期日の検査をやり直す。古い判定が残ると
        // 一覧の「要確認」が嘘になる。
        let due: DueCheck | null = null;
        if ("dueOn" in after || "basisReceivedOn" in after) {
          due = await this.recordDueIssue(client, {
            paymentId,
            applicable: String(row.direction) === "out" && isFreelanceActTarget(str(row.party_kind)),
            basis: ("basisReceivedOn" in after
              ? after.basisReceivedOn : dateStr(row.basis_received_on)) as string | null,
            dueOn: ("dueOn" in after ? after.dueOn : dateStr(row.due_on)) as string | null
          });
        }
        return { paymentId, changed: Object.keys(after), due };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 支払を取り消す。
   *
   * 行は消さない。status を canceled にして理由を残す。支払は「いつ・誰に・
   * いくら払う約束をしたか」の記録なので、消すと約束をした事実まで消える。
   * 重複の検査は canceled を見ないので、取り消せば同じ実績で立て直せる。
   *
   * 払い終えたものは取り消せない。お金が出たあとで約束だけ無かったことに
   * すると、帳簿と現金が合わなくなる。返金は別の記録として立てる。
   */
  /**
   * 未払いの支払の源泉を、立替金を除いた規則（withholdingBaseOf）で計算し直す。
   *
   * 規則を直す前に立てた支払は、源泉が（税込報酬＋立替金）× 10.21% のまま残っていて、経理提出の
   * 帳票にもその値が出る。まとめて直す口。触るのは次の条件を全部満たす支払だけ：
   *   ・支払う側（out）で、まだ払っていない（planned／approved）。支払済みは納付の記録と合わなくなる。
   *   ・割当が支払額と合う（内訳から立替金を分けられる）。
   *   ・保存されている源泉が、前の規則（立替金込み）の計算値と同じ。手で直した源泉は上書きしない。
   * dryRun なら何も書かずに、直す予定の一覧だけ返す。
   */
  async recomputeWithholding(
    filter: { dueOn?: string | null; paymentIds?: number[] | null }, actor: string, dryRun = false
  ): Promise<{
    changed: Array<{ paymentId: number; paymentNo: string | null; party: string; dueOn: string | null; before: number; after: number; reimbursement: number }>;
    skipped: Array<{ paymentId: number; paymentNo: string | null; reason: string }>;
  }> {
    try {
      return await inTransaction(this.database, async (client) => {
        const ids = filter.paymentIds?.length ? filter.paymentIds.map(Number) : null;
        const rows = (await client.query(
          `SELECT p.id, p.payment_no, p.amount, p.tax_amount, p.withholding_amount, p.due_on,
                  pa.name AS party_name, pa.kind AS party_kind, pa.withholding,
                  pa.residency, pa.treaty_rate_pct, pa.treaty_docs_received_on,
                  COALESCE((SELECT sum(al.amount) FROM payment_allocations al WHERE al.payment_id = p.id), 0) AS allocated,
                  COALESCE((SELECT sum(al.amount) FROM payment_allocations al JOIN conditions c ON c.id = al.condition_id
                             WHERE al.payment_id = p.id AND COALESCE(c.tax_category, 'taxable') = 'exempt'), 0) AS exempt
             FROM payments p JOIN parties pa ON pa.id = p.party_id
            WHERE p.direction = 'out' AND p.status IN ('planned', 'approved')
              AND ($1::date IS NULL OR p.due_on = $1::date)
              AND ($2::bigint[] IS NULL OR p.id = ANY($2::bigint[]))
            ORDER BY p.due_on NULLS LAST, p.id
            LIMIT 2000
            FOR UPDATE OF p`, [filter.dueOn ?? null, ids])).rows as Array<Record<string, any>>;
        const changed: Array<{ paymentId: number; paymentNo: string | null; party: string; dueOn: string | null; before: number; after: number; reimbursement: number }> = [];
        const skipped: Array<{ paymentId: number; paymentNo: string | null; reason: string }> = [];
        for (const r of rows) {
          const id = Number(r.id);
          const no = str(r.payment_no);
          const amount = Number(r.amount ?? 0);
          const tax = Number(r.tax_amount ?? 0);
          const exempt = Number(r.exempt ?? 0);
          const before = Number(r.withholding_amount ?? 0);
          if (exempt === 0) continue; // 立替金が無ければ前の規則と同じ値
          if (Number(r.allocated ?? 0) !== amount) { skipped.push({ paymentId: id, paymentNo: no, reason: "割当が支払額と合わない（内訳が分からない）" }); continue; }
          const enabled = resolveWithholdingEnabled({
            vendorWithholdingEnabled: r.withholding === true, entityType: str(r.party_kind), residency: str(r.residency)
          });
          const dueOn = dateStr(r.due_on);
          const party = withholdingPartyOf(r);
          const old = withholdingFor(amount + tax, enabled, party, dueOn).amount;
          const after = withholdingFor(withholdingBaseOf([{ amount: amount - exempt, taxCategory: "taxable" }], tax), enabled, party, dueOn).amount;
          if (before === after) continue;
          if (before !== old) { skipped.push({ paymentId: id, paymentNo: no, reason: "源泉が手で直されている（計算し直さない）" }); continue; }
          changed.push({ paymentId: id, paymentNo: no, party: String(r.party_name ?? ""), dueOn, before, after, reimbursement: exempt });
        }
        if (!dryRun) {
          for (const c of changed) {
            await client.query("UPDATE payments SET withholding_amount = $2, updated_at = now() WHERE id = $1", [c.paymentId, c.after]);
            await recordAudit(client, {
              actor, action: "payment.recompute_withholding", targetType: "payment", targetId: c.paymentId,
              detail: { before: c.before, after: c.after, reimbursement: c.reimbursement, rule: "立替金（非課税・不課税）を源泉の対象から除く" }
            });
          }
        }
        return { changed, skipped };
      });
    } catch (error) { throw translate(error); }
  }

  async cancel(paymentId: number, reason: string, actor: string) {
    const why = String(reason ?? "").trim();
    if (!why) throw new DomainError("VALIDATION", "取り消しの理由は必須です");
    try {
      return await inTransaction(this.database, async (client) => {
        const found = await client.query(
          `SELECT id, payment_no, status, amount, paid_on, note
             FROM payments WHERE id = $1 FOR UPDATE`, [paymentId]);
        const row = found.rows[0] as Record<string, any> | undefined;
        if (!row) throw new DomainError("NOT_FOUND", `支払 ${paymentId} が見つかりません`);
        if (String(row.status) === "canceled") {
          throw new DomainError("CONFLICT", "すでに取り消されています");
        }
        if (String(row.status) === "paid") {
          throw new DomainError("CONFLICT",
            `この支払は ${dateStr(row.paid_on) ?? ""} に支払済みです。` +
            "取り消すのではなく、返金や次回の相殺として別に記録してください");
        }
        await client.query(
          `UPDATE payments SET status = 'canceled', note = $2, updated_at = now()
            WHERE id = $1`,
          [paymentId, [str(row.note), `取消：${why}`].filter(Boolean).join("\n")]);
        await recordAudit(client, {
          actor, action: "payment.cancel", targetType: "payment", targetId: paymentId,
          detail: { reason: why, amount: Number(row.amount), paymentNo: str(row.payment_no) }
        });
        // 期日超過の記録も閉じる。取り消した支払の期日は守りようがない。
        await client.query(
          `UPDATE data_quality_issues SET status = 'resolved', resolved_at = now()
            WHERE rule_code = 'PAYMENT_DUE_OVER_LIMIT' AND target_type = 'payment' AND target_id = $1`,
          [paymentId]);
        return { paymentId, canceled: true };
      });
    } catch (error) { throw translate(error); }
  }

  async list(query: { status?: string; direction?: "in" | "out"; limit?: number; partyId?: number } = {}): Promise<PaymentRow[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (query.status) { params.push(query.status); where.push(`p.status = $${params.length}`); }
    if (query.direction) { params.push(query.direction); where.push(`p.direction = $${params.length}`); }
    if (query.partyId) {
      params.push(query.partyId);
      // 取引先詳細からの参照のみ。名寄せで元の支払を付け替えず、統合先への参照として出す。
      const slot = `$${params.length}`;
      where.push(`(p.party_id = ${slot} OR p.party_id IN (SELECT party_id FROM v_party_resolved WHERE resolved_id = ${slot}))`);
    }
    // 既定は全件（上限 PAYMENT_LIST_MAX）。以前は期日の早い順に 200 件で切っていたので、支払が 200 件を
    // 超えると、期日の遅い新しい支払（PAY-2026-90050 など）がお金の画面に出ず、検索しても見つからなかった。
    params.push(Math.min(Math.max(query.limit ?? PAYMENT_LIST_MAX, 1), PAYMENT_LIST_MAX));
    try {
      const r = await this.database.query(
        `SELECT p.id, p.payment_no, p.direction, p.currency, p.amount, p.tax_amount,
                p.withholding_amount, p.basis_received_on, p.due_on, p.paid_on, p.status, p.note,
                pt.id AS party_id, pt.name AS party_name, pt.kind AS party_kind,
                COALESCE(a.allocations, '[]'::jsonb) AS allocations
           FROM payments p
           LEFT JOIN parties pt ON pt.id = p.party_id
           LEFT JOIN LATERAL (
             SELECT jsonb_agg(jsonb_build_object(
                      'conditionId', al.condition_id, 'conditionNo', c.condition_no,
                      'eventId', al.event_id, 'amount', al.amount)) AS allocations
               FROM payment_allocations al
               JOIN conditions c ON c.id = al.condition_id
              WHERE al.payment_id = p.id
           ) a ON true
          ${where.length ? "WHERE " + where.join(" AND ") : ""}
          ORDER BY p.due_on NULLS LAST, p.id DESC
          LIMIT $${params.length}`, params);
      return r.rows.map((row: Record<string, any>) => {
        const basis = dateStr(row.basis_received_on);
        const dueOn = dateStr(row.due_on);
        return {
          id: Number(row.id),
          paymentNo: str(row.payment_no),
          direction: row.direction as "in" | "out",
          party: row.party_id
            ? { id: Number(row.party_id), name: String(row.party_name ?? ""), kind: String(row.party_kind ?? "") }
            : null,
          currency: String(row.currency ?? "JPY"),
          amount: Number(row.amount ?? 0),
          taxAmount: Number(row.tax_amount ?? 0),
          withholdingAmount: Number(row.withholding_amount ?? 0),
          basisReceivedOn: basis,
          dueOn, paidOn: dateStr(row.paid_on),
          status: String(row.status),
          allocations: (row.allocations as PaymentRow["allocations"]) ?? [],
          note: str(row.note),
          due: checkPaymentDue({
            applicable: row.direction === "out" && isFreelanceActTarget(str(row.party_kind)),
            basisDate: basis, dueOn
          })
        };
      });
    } catch (error) { throw translate(error); }
  }
}
