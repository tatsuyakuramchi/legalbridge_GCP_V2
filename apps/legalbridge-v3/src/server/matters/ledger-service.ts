import { settlementsOf } from "./settlement-service.js";
import { phasesOf, type MatterPhase, type PhaseInfo } from "./phase.js";
import type { MoneyWatch } from "./money-watch.js";
import { dateStr, str, type Queryable } from "../core/db.js";
import { DomainError, translate } from "../core/errors.js";
import { loadProgress, STAGE_LABEL } from "../intake/payment-request.js";
import { purposeOfTask } from "../intake/repository.js";
import { currentStep, type FlowStep } from "./flow.js";

/**
 * 案件台帳（docs/v3-matter-task-unification.md §7）。法務が抱えている仕事の一覧と、案件 1 件の詳細。
 *
 * 案件は中身を持たない。一覧と詳細に出すのは、担当・期日・状態・いまの工程と、
 * 関係する台帳（作品台帳・発注台帳）へのリンクだけ。中身は台帳の画面で進める。
 *
 * 工程は段ごとに何本も引くので、一覧では返さない（stages で、見えている行の分だけ後から引く）。
 */

/**
 * 一覧の札。画面は 要対応（attention）・取引中（trading）・完了（done）・中止（canceled）を使う（§13）。
 * todo〜late は状態での絞り込み（ほかの画面・URL のため残す）。continuing は取引中と同じ（275 の名残）。
 */
export type LedgerStatusTab = "attention" | "trading" | "todo" | "open" | "waiting" | "blocked" | "late" | "done"
  | "canceled" | "continuing" | "all";
export type LedgerScale = "light" | "full";

export interface LedgerRef {
  type: "work" | "order";
  id: number;
  no: string | null;
  name: string;
  state: string | null;
  /** 案件の条件から見た台帳の決着（支払完了・継続・進行中）。案件の条件が載っていなければ null。 */
  outcome?: "paid" | "ended" | "continuing" | "open" | null;
}

export interface LedgerRow {
  id: number;
  matterNo: string | null;
  /** 番号の無い軽微な案件（271 の移行で起こしたもの）は依頼番号で見せる。 */
  requestNo: string | null;
  title: string;
  kind: string;
  scale: LedgerScale;
  purpose: string | null;
  status: string;
  blockedReason: string | null;
  dueOn: string | null;
  overdue: boolean;
  ownerStaffId: number | null;
  ownerName: string | null;
  party: string | null;
  doneAt: string | null;
  /** 台帳から決まって完了した根拠（支払完了・期間終了）。人が完了にした案件は null。 */
  settlement: "paid" | "ended" | "continuing" | null;
  /** 段階（matters/phase.ts）と、待ち・停滞の印、要対応か、支払の札。 */
  phase: MatterPhase;
  mark: "waiting" | "blocked" | null;
  attention: boolean;
  money: MoneyWatch | null;
  ledgers: LedgerRef[];
}

export interface LedgerCounts {
  attention: number; trading: number; done: number; canceled: number;
  todo: number; open: number; waiting: number; blocked: number; late: number; continuing: number;
}

/** 開いている案件を段階で絞るときに読む上限。 */
const ACTIVE_LIMIT = 3000;

export interface LedgerStage {
  id: number;
  /** いまの段の名前。全部済んでいれば null。 */
  current: string | null;
  steps: Array<{ name: string; done: boolean; current: boolean; detail: string }>;
  /** 何から導いたか：発注台帳・依頼の種別・案件の種類。 */
  source: "order" | "purpose" | "matter";
  next: string | null;
}

export interface FlowSource {
  flow(matterId: number): Promise<{ steps: FlowStep[]; current: FlowStep | null }>;
}

/** 状態の札の条件（m は matters）。期限切れは終わっていない案件の期日が過ぎたもの。 */
export function statusWhere(tab: LedgerStatusTab | null | undefined): string {
  switch (tab) {
    case "todo": case "open": case "waiting": case "blocked":
      return `m.status = '${tab}'`;
    case "late":
      return "m.status NOT IN ('done', 'canceled') AND m.due_on < (now() AT TIME ZONE 'Asia/Tokyo')::date";
    case "done":
      return "m.status = 'done' AND COALESCE(m.closed_at, m.updated_at) > now() - interval '30 days'";
    case "canceled":
      return "m.status = 'canceled' AND COALESCE(m.closed_at, m.updated_at) > now() - interval '30 days'";
    // 要対応・取引中は段階で決まる（SQL では開いている案件まで絞り、残りは phasesOf）。
    case "attention": case "trading": case "continuing":
      return "m.status NOT IN ('done', 'canceled')";
    case "all":
      return "TRUE";
    default:
      // 既定：終わっていない案件と、この 7 日に終わった案件。
      return "(m.status NOT IN ('done', 'canceled') OR (m.status = 'done' AND COALESCE(m.closed_at, m.updated_at) > now() - interval '7 days'))";
  }
}

export class MatterLedgerService {
  constructor(private readonly database: Queryable, private readonly flows: FlowSource) {}

  async list(query: { status?: LedgerStatusTab | null; scale?: LedgerScale | null; ownerStaffId?: number | null;
                      q?: string | null; limit?: number } = {}): Promise<{ rows: LedgerRow[]; counts: LedgerCounts }> {
    try {
      const base: string[] = ["m.merged_into_id IS NULL"];
      const params: unknown[] = [];
      if (query.scale) { params.push(query.scale); base.push(`m.scale = $${params.length}`); }
      if (query.ownerStaffId) { params.push(query.ownerStaffId); base.push(`m.owner_staff_id = $${params.length}`); }
      if (query.q?.trim()) {
        params.push(`%${query.q.trim()}%`);
        const i = params.length;
        base.push(`(m.title ILIKE $${i} OR COALESCE(m.matter_no, '') ILIKE $${i} OR COALESCE(p.name, '') ILIKE $${i}
                    OR EXISTS (SELECT 1 FROM intake_requests rq WHERE rq.matter_id = m.id AND rq.request_no ILIKE $${i}))`);
      }
      const from = `FROM matters m LEFT JOIN staff s ON s.id = m.owner_staff_id LEFT JOIN parties p ON p.id = m.counterparty_id`;
      const counts = await this.database.query(
        `SELECT count(*) FILTER (WHERE ${statusWhere("todo")})::int AS todo,
                count(*) FILTER (WHERE ${statusWhere("open")})::int AS open,
                count(*) FILTER (WHERE ${statusWhere("waiting")})::int AS waiting,
                count(*) FILTER (WHERE ${statusWhere("blocked")})::int AS blocked,
                count(*) FILTER (WHERE ${statusWhere("late")})::int AS late,
                count(*) FILTER (WHERE ${statusWhere("done")})::int AS done,
                count(*) FILTER (WHERE ${statusWhere("canceled")})::int AS canceled
           ${from} WHERE ${base.join(" AND ")}`, params);
      const select = `SELECT m.id, m.matter_no, m.title, m.kind, m.scale AS scale, m.purpose AS purpose,
                m.status, m.blocked_reason, m.due_on, m.owner_staff_id, s.name AS owner_name, p.name AS party_name,
                m.done_at AS done_at, m.settlement,
                (m.status NOT IN ('done', 'canceled') AND m.due_on < (now() AT TIME ZONE 'Asia/Tokyo')::date) AS overdue,
                (SELECT rq.request_no FROM intake_requests rq WHERE rq.matter_id = m.id ORDER BY rq.id LIMIT 1) AS request_no
           ${from}`;
      const order = "ORDER BY (m.status IN ('done', 'canceled')), m.due_on NULLS LAST, m.id DESC";
      const limit = Math.min(Math.max(query.limit ?? 300, 1), 500);

      // 開いている案件の段階と札。要対応・取引中の数と絞り込みはここから。
      const active = await this.database.query(
        `${select} WHERE ${[...base, "m.status NOT IN ('done', 'canceled')"].join(" AND ")} ${order}
          LIMIT ${ACTIVE_LIMIT}`, params);
      const activeRows = (active.rows as any[]).map(toRow);
      const info = await phasesOf(this.database, activeRows);
      for (const row of activeRows) withPhase(row, info.get(row.id));
      const attention = activeRows.filter((x) => x.attention);
      const trading = activeRows.filter((x) => x.phase === "trading");

      let rows: LedgerRow[];
      const tab = query.status ?? null;
      if (tab === "attention") rows = attention;
      else if (tab === "trading" || tab === "continuing") rows = trading;
      else if (tab && ["todo", "open", "waiting", "blocked", "late"].includes(tab)) {
        const r = await this.database.query(`SELECT m.id ${from} WHERE ${[...base, statusWhere(tab)].join(" AND ")}`, params);
        const ids = new Set((r.rows as any[]).map((x) => Number(x.id)));
        rows = activeRows.filter((x) => ids.has(x.id));
      } else {
        const r = await this.database.query(
          `${select} WHERE ${[...base, statusWhere(tab)].join(" AND ")} ${order} LIMIT ${limit}`, params);
        const byId = new Map(activeRows.map((x) => [x.id, x]));
        rows = (r.rows as any[]).map((x) => byId.get(Number(x.id)) ?? withPhase(toRow(x), undefined));
      }
      rows = rows.slice(0, limit);
      const ledgers = await this.ledgersOf(rows.map((x) => x.id));
      for (const row of rows) row.ledgers = ledgers.get(row.id) ?? [];
      const c = (counts.rows[0] ?? {}) as Record<string, unknown>;
      return {
        rows,
        counts: { attention: attention.length, trading: trading.length, done: n(c.done), canceled: n(c.canceled),
                  todo: n(c.todo), open: n(c.open), waiting: n(c.waiting), blocked: n(c.blocked), late: n(c.late),
                  continuing: trading.length }
      };
    } catch (error) { throw translate(error); }
  }

  /** 案件 1 件：一覧の行と、依頼・文書・作業。工程は stages で引く。 */
  async find(id: number) {
    try {
      const r = await this.database.query(
        `SELECT m.id, m.matter_no, m.title, m.kind, m.scale AS scale,
                m.purpose AS purpose, m.status, m.blocked_reason, m.due_on,
                m.owner_staff_id, s.name AS owner_name, p.name AS party_name, m.merged_into_id,
                m.done_at AS done_at, m.settlement, m.requester_email, m.remarks,
                (m.status NOT IN ('done', 'canceled') AND m.due_on < (now() AT TIME ZONE 'Asia/Tokyo')::date) AS overdue,
                (SELECT rq.request_no FROM intake_requests rq WHERE rq.matter_id = m.id ORDER BY rq.id LIMIT 1) AS request_no
           FROM matters m LEFT JOIN staff s ON s.id = m.owner_staff_id LEFT JOIN parties p ON p.id = m.counterparty_id
          WHERE m.id = $1`, [id]);
      const head = r.rows[0] as any;
      if (!head) throw new DomainError("NOT_FOUND", `案件 ${id} が見つかりません`);
      const row = toRow(head);
      row.ledgers = (await this.ledgersOf([id])).get(id) ?? [];
      // 段階と支払の札（§13。支払の一覧つき）、完了の条件（台帳から導く。§12）。
      const info = (await phasesOf(this.database, [row], { withPayments: true })).get(id);
      withPhase(row, info);
      const settlement = info?.settlement ?? (await settlementsOf(this.database, [id])).get(id)!;
      for (const l of row.ledgers) {
        l.outcome = settlement.ledgers.find((x) => x.type === l.type && x.id === l.id)?.outcome ?? null;
      }
      const [requests, documents, tasks] = await Promise.all([
        this.database.query(
          `SELECT r.id, r.request_no, r.source, r.title, r.requester_name, r.requester_email, r.backlog_issue_key,
                  r.created_at, r.handled_at
             FROM intake_requests r WHERE r.matter_id = $1 ORDER BY r.id`, [id]),
        // この案件の文書と、案件の依頼に繋いだ文書（軽微な案件の文書は依頼に繋がる）。
        this.database.query(
          `SELECT d.id, d.document_no, d.status, d.issued_at, v.template_label, v.counterparty
             FROM documents d
             LEFT JOIN v_document_display v ON v.document_id = d.id
            WHERE d.matter_id = $1
               OR d.id IN (SELECT l.target_id FROM intake_request_links l JOIN intake_requests rq ON rq.id = l.request_id
                            WHERE rq.matter_id = $1 AND l.target_type = 'document')
            ORDER BY d.issued_at DESC NULLS LAST, d.id DESC LIMIT 100`, [id]),
        this.database.query(
          `SELECT t.id, t.title, t.status, t.due_at, t.task_type, s.name AS assignee_name
             FROM tasks t LEFT JOIN staff s ON s.id = t.assignee_staff_id
            WHERE t.matter_id = $1 ORDER BY (t.status = 'done'), t.due_at NULLS LAST, t.id`, [id])
      ]);
      return {
        ...row,
        mergedIntoId: head.merged_into_id ? Number(head.merged_into_id) : null,
        completion: { outcome: settlement.outcome, conditions: settlement.conditions, pending: settlement.pending },
        requesterEmail: str(head.requester_email),
        remarks: str(head.remarks),
        requests: (requests.rows as any[]).map((x) => ({
          id: Number(x.id), requestNo: str(x.request_no), source: String(x.source), title: String(x.title ?? ""),
          requesterName: str(x.requester_name), requesterEmail: str(x.requester_email),
          backlogIssueKey: str(x.backlog_issue_key), createdAt: iso(x.created_at)
        })),
        documents: (documents.rows as any[]).map((d) => ({
          id: Number(d.id), documentNo: str(d.document_no), status: String(d.status),
          label: str(d.template_label), counterparty: str(d.counterparty), issuedAt: iso(d.issued_at)
        })),
        tasks: (tasks.rows as any[]).map((t) => ({
          id: Number(t.id), title: String(t.title), status: String(t.status),
          dueOn: t.due_at ? new Date(String(t.due_at)).toISOString().slice(0, 10) : null,
          assigneeName: str(t.assignee_name), fromRequest: t.task_type === "request"
        }))
      };
    } catch (error) { throw translate(error); }
  }

  /**
   * 工程。軽微な案件は依頼の種別から（受付→作成→送付→支払予定→支払）、通常の案件は案件の工程
   * （発注台帳があれば台帳から導く。matters/flow.ts）。1 件ずつ順に引く（接続を塞がない）。
   */
  async stages(ids: number[]): Promise<LedgerStage[]> {
    const out: LedgerStage[] = [];
    try {
      const uniq = [...new Set(ids.filter((x) => Number.isInteger(x) && x > 0))].slice(0, 100);
      if (!uniq.length) return out;
      const heads = await this.database.query(
        `SELECT m.id, m.scale AS scale, m.status,
                t.id AS task_id, m.purpose, t.created_at AS task_created_at, t.done_at AS task_done_at,
                r.id AS request_id, r.created_at AS request_created_at, r.handled_at,
                EXISTS (SELECT 1 FROM orders o WHERE o.matter_id = m.id AND o.state <> 'void') AS has_order
           FROM matters m
           LEFT JOIN LATERAL (SELECT * FROM tasks x WHERE x.matter_id = m.id AND x.task_type = 'request'
                               ORDER BY x.id LIMIT 1) t ON true
           LEFT JOIN intake_requests r ON r.id = m.origin_request_id
          WHERE m.id = ANY($1::bigint[])`, [uniq]);
      for (const h of heads.rows as any[]) {
        const id = Number(h.id);
        try {
          if (h.scale === "light" && h.request_id) {
            const p = await loadProgress(this.database, {
              id: Number(h.request_id), purpose: purposeOfTask({ purpose: h.purpose ?? null }),
              createdAt: iso(h.request_created_at) ?? iso(h.task_created_at) ?? new Date().toISOString(),
              acceptedAt: iso(h.handled_at), doneAt: iso(h.task_done_at)
            });
            out.push({
              id, source: "purpose", current: p.current?.label ?? null,
              steps: p.stages.map((s) => ({ name: s.label || STAGE_LABEL[s.key], done: s.done,
                                            current: p.current?.key === s.key, detail: s.detail })),
              next: p.current ? (p.current.detail ? `${p.current.label}：${p.current.detail}` : p.current.label) : null
            });
          } else {
            const f = await this.flows.flow(id);
            const cur = f.current ?? currentStep(f.steps);
            out.push({
              id, source: h.has_order ? "order" : "matter", current: cur?.name ?? null,
              steps: f.steps.filter((s) => !s.optional).map((s) => ({
                name: s.name, done: s.done, current: cur?.no === s.no, detail: s.detail })),
              next: cur ? `${cur.name}${cur.detail ? `：${cur.detail}` : ""}${cur.action ? `（${cur.action}）` : ""}` : null
            });
          }
        } catch {
          out.push({ id, source: "matter", current: null, steps: [], next: null });
        }
      }
      return out;
    } catch (error) { throw translate(error); }
  }

  /**
   * 関係する台帳。作品台帳：案件の軸の作品・繋いだ作品・繋いだ条件の作品。
   * 発注台帳：案件に付いた台帳・繋いだ条件が載っている台帳。条件は案件に繋いだものと、
   * 案件の依頼に繋いだもの（軽微な案件）。
   */
  async ledgersOf(ids: number[]): Promise<Map<number, LedgerRef[]>> {
    const map = new Map<number, LedgerRef[]>();
    if (!ids.length) return map;
    const orders = await this.database.query("SELECT to_regclass('v3.orders') AS t", []);
    const withOrders = Boolean((orders.rows[0] as { t?: unknown } | undefined)?.t);
    const r = await this.database.query(
      `WITH conds AS (
         SELECT ml.matter_id AS mid, ml.target_ref::bigint AS cid FROM matter_links ml
          WHERE ml.matter_id = ANY($1::bigint[]) AND ml.target_type = 'condition' AND ml.target_ref ~ '^[0-9]+$'
         UNION
         SELECT rq.matter_id, l.target_id FROM intake_request_links l JOIN intake_requests rq ON rq.id = l.request_id
          WHERE rq.matter_id = ANY($1::bigint[]) AND l.target_type = 'condition'
       ), w AS (
         SELECT m.id AS mid, m.work_id AS wid FROM matters m WHERE m.id = ANY($1::bigint[]) AND m.work_id IS NOT NULL
         UNION
         SELECT ml.matter_id, ml.target_ref::bigint FROM matter_links ml
          WHERE ml.matter_id = ANY($1::bigint[]) AND ml.target_type = 'work' AND ml.target_ref ~ '^[0-9]+$'
         UNION
         SELECT conds.mid, c.work_id FROM conds JOIN conditions c ON c.id = conds.cid WHERE c.work_id IS NOT NULL
       )${withOrders ? `, o AS (
         SELECT o.matter_id AS mid, o.id AS oid FROM orders o WHERE o.matter_id = ANY($1::bigint[])
         UNION
         SELECT conds.mid, ol.order_id FROM conds JOIN order_lines ol ON ol.condition_id = conds.cid
       )` : ""}
       SELECT 'work' AS type, w.mid, x.id, x.work_code AS no, x.title AS name, x.status AS state
         FROM w JOIN works x ON x.id = w.wid
       ${withOrders ? `UNION ALL
       SELECT 'order', o.mid, x.id, x.order_no, x.title, x.state
         FROM o JOIN orders x ON x.id = o.oid WHERE x.state <> 'void'` : ""}
       ORDER BY 2, 1 DESC, 3`, [ids]);
    for (const x of r.rows as any[]) {
      const mid = Number(x.mid);
      if (!map.has(mid)) map.set(mid, []);
      map.get(mid)!.push({ type: x.type === "order" ? "order" : "work", id: Number(x.id), no: str(x.no),
                           name: String(x.name ?? ""), state: str(x.state) });
    }
    return map;
  }
}

function toRow(x: any): LedgerRow {
  return {
    id: Number(x.id), matterNo: str(x.matter_no), requestNo: str(x.request_no), title: String(x.title ?? ""),
    kind: String(x.kind), scale: x.scale === "light" ? "light" : "full", purpose: str(x.purpose),
    status: String(x.status), blockedReason: str(x.blocked_reason), dueOn: dateStr(x.due_on),
    overdue: Boolean(x.overdue), ownerStaffId: x.owner_staff_id ? Number(x.owner_staff_id) : null,
    ownerName: str(x.owner_name), party: str(x.party_name), doneAt: iso(x.done_at),
    settlement: x.settlement === "paid" || x.settlement === "ended" || x.settlement === "continuing" ? x.settlement : null,
    phase: x.status === "done" ? "done" : x.status === "canceled" ? "canceled" : "preparing",
    mark: x.status === "waiting" || x.status === "blocked" ? x.status : null,
    attention: false, money: null, ledgers: []
  };
}

/** 段階と札を行に載せる。info が無い（完了・中止）なら状態のまま。 */
function withPhase(row: LedgerRow, info: PhaseInfo | undefined): LedgerRow {
  if (!info) return row;
  row.phase = info.phase;
  row.mark = info.mark;
  row.attention = info.attention;
  row.money = info.phase === "done" || info.phase === "canceled" ? null : info.money;
  // 案件の期日は法務の作業（締結まで）の期日。取引中になったら期限切れにしない（お金は札で見る）。
  if (info.phase === "trading") row.overdue = false;
  return row;
}

const n = (v: unknown) => Number(v ?? 0);
const iso = (v: unknown): string | null => (v ? new Date(String(v)).toISOString() : null);
