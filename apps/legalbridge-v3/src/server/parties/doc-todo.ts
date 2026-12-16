import type { GridRow } from "../matters/grid.js";
import { isPending } from "../matters/grid.js";
import type { PartyTermsList } from "../agreements/party-terms.js";

/**
 * 取引先 1 社の「まだ作っていない書類」（作業台 › 作る・送る）。
 *
 * 工程表の行（条件ごとの進み具合。matters/grid.ts）と、出版の条件の一覧（agreements/party-terms.ts）から、
 * 作るべきなのに文書が無いものを拾う。下書き・未送付は文書の一覧（/documents?partyId=）がそのまま答える。
 *
 *   発注書       … 委託の条件で発注書がまだ（発注台帳で作る。台帳が未発行ならその台帳を開く）
 *   利用許諾条件書 … 利用許諾の条件で条件書も個別契約もまだ（出版は下の「出版の条件書」で拾う）
 *   出版の条件書   … その人宛ての条件書が 1 通も無い出版の条件（共著の取り分に入っている条件も）
 *   検収書        … 実績があるのに検収書・役務提供完了通知書がまだ
 *   計算書        … 実績があるのに計算書がまだ（定額は下書きを作る。料率は台帳の画面へ）
 *
 * 払い切った条件（完了扱いを含む）は拾わない（もう作らない）。
 */
export type TodoKind = "order" | "orderLedger" | "terms" | "pubTerms" | "settlement" | "statement";

export type TodoMake =
  /** 下書きを作る（POST /documents。検収書は契約の種類・相手先で分かれることがある）。 */
  | { type: "draft"; templateKey: string }
  /** 出版の条件書の下書き（POST /agreement-map/parties/:id/terms-draft。ひな形は画面が決める）。 */
  | { type: "pubDraft"; works: number; hasMaster: boolean; isV5: boolean; coauthored: boolean }
  /** 条件から発注台帳を作って開く。 */
  | { type: "newOrderLedger" }
  /** 未発行の発注台帳を開く。 */
  | { type: "openOrderLedger"; orderId: number }
  /** 作品のページの「許諾料の計算書」を開く（ボードゲーム）。 */
  | { type: "workRoyalty"; workId: number }
  /** 作品のページの「出版の台帳」を開く（出版）。 */
  | { type: "workPubLedger"; workId: number }
  /** 支払文書の「作家の報告と計算書」（作家 × 作品の台帳）を開く。 */
  | { type: "authorLedger"; workId: number | null };

export interface TodoItem {
  key: string;
  kind: TodoKind;
  /** 見出し（「発注書」「検収書・役務提供完了通知書」…）。 */
  label: string;
  /** 何について（条件名・作品名・件数）。 */
  detail: string;
  conditionIds: number[];
  eventIds: number[];
  make: TodoMake;
}

const isLicense = (r: GridRow) => r.kind === "license" || r.pricingModel === "rate";
const isPub = (usage: string | null | undefined) => /^pub_/.test(usage ?? "");
const isGame = (usage: string | null | undefined) => usage === "in_house" || usage === "oem" || usage === "sublicense";
const nameOf = (r: GridRow) => r.workTitle ? `${r.workTitle}（${r.name}）` : r.name;
const names = (rows: GridRow[]) => {
  const list = rows.map(nameOf);
  return list.length <= 3 ? list.join("、") : `${list.slice(0, 3).join("、")} ほか ${list.length - 3} 件`;
};

/** まだ検収書・計算書に載っていない実績（回ごと。回の情報が無ければ直近の実績）。 */
export function unbilledEventIds(r: GridRow): number[] {
  const done = (r.rounds ?? []).filter((x) => x.eventId !== null);
  if (done.length) return done.filter((x) => !x.doc).map((x) => x.eventId!);
  return r.events.latestId && !r.settlementDoc ? [r.events.latestId] : [];
}

/** 工程表の行から、まだ作っていない書類を拾う（純粋関数）。 */
export function missingFromGrid(rows: GridRow[]): TodoItem[] {
  const live = rows.filter((r) => !r.settlement.done);
  const out: TodoItem[] = [];

  // 発注書：台帳の明細になっていて未発行ならその台帳、そうでなければ条件から台帳を作る。
  const orderRows = live.filter((r) => !isLicense(r) && r.direction !== "out" && isPending(r, "order"));
  const ledgers = new Map<number, { orderNo: string; rows: GridRow[] }>();
  const loose: GridRow[] = [];
  for (const r of orderRows) {
    if (r.ledger) {
      const g = ledgers.get(r.ledger.orderId) ?? { orderNo: r.ledger.orderNo, rows: [] };
      g.rows.push(r); ledgers.set(r.ledger.orderId, g);
    } else loose.push(r);
  }
  for (const [orderId, g] of ledgers) {
    out.push({ key: `ledger-${orderId}`, kind: "orderLedger", label: `発注書（発注台帳 ${g.orderNo} が未発行）`, detail: names(g.rows),
               conditionIds: g.rows.map((r) => r.conditionId), eventIds: [], make: { type: "openOrderLedger", orderId } });
  }
  if (loose.length) {
    out.push({ key: "order", kind: "order", label: "発注書", detail: names(loose),
               conditionIds: loose.map((r) => r.conditionId), eventIds: [], make: { type: "newOrderLedger" } });
  }

  // 利用許諾条件書（出版以外）。条件書も個別契約も無い条件。向きでひな形が違うので分ける。
  for (const dir of ["in", "out"] as const) {
    const list = live.filter((r) => isLicense(r) && !isPub(r.usageType) && !r.terms && !r.individual && (r.direction ?? "in") === dir);
    if (!list.length) continue;
    out.push({ key: `terms-${dir}`, kind: "terms", label: dir === "out" ? "利用許諾条件書（当社が許諾）" : "個別利用許諾条件書",
               detail: names(list), conditionIds: list.map((r) => r.conditionId), eventIds: [],
               make: { type: "draft", templateKey: dir === "out" ? "pub_license_terms_v3" : "individual_license_terms_v5" } });
  }

  // 検収書・役務提供完了通知書：実績があるのにまだ。相手先が同じなので 1 つにまとめる（契約の種類で分かれれば画面が分ける）。
  const settle = live.filter((r) => !isLicense(r) && unbilledEventIds(r).length > 0);
  if (settle.length) {
    const events = settle.flatMap(unbilledEventIds);
    out.push({ key: "settlement", kind: "settlement", label: "検収書・役務提供完了通知書", detail: `${names(settle)}（実績 ${events.length} 件）`,
               conditionIds: settle.map((r) => r.conditionId), eventIds: events, make: { type: "draft", templateKey: "inspection_certificate" } });
  }

  // 計算書（当社が払う利用許諾）：定額は実績から下書き。ボードゲームは作品のページ、ほかは作家の台帳で作る。
  for (const r of live.filter((x) => isLicense(x) && x.direction !== "out")) {
    const events = unbilledEventIds(r);
    if (!events.length) continue;
    const make: TodoMake = r.pricingModel === "fixed" ? { type: "draft", templateKey: "royalty_statement" }
      : isGame(r.usageType) && r.workId ? { type: "workRoyalty", workId: r.workId }
      : isPub(r.usageType) && r.workId ? { type: "workPubLedger", workId: r.workId }
      : { type: "authorLedger", workId: r.workId };
    out.push({ key: `statement-${r.conditionId}`, kind: "statement", label: "計算書", detail: `${nameOf(r)}（実績 ${events.length} 件）`,
               conditionIds: [r.conditionId], eventIds: events, make });
  }
  return out;
}

/** 出版の条件で、その人宛ての条件書が 1 通も無いもの（下書きがあれば「下書き」の側に出るので拾わない）。 */
export function missingPubTerms(list: Pick<PartyTermsList, "master" | "conditions"> | null): TodoItem[] {
  if (!list) return [];
  const none = list.conditions.filter((c) => c.terms.length === 0);
  if (!none.length) return [];
  const works = new Set(none.map((c) => c.workId ?? `c${c.id}`)).size;
  const titles = [...new Set(none.map((c) => c.workTitle ?? c.name))];
  const detail = titles.length <= 3 ? titles.join("、") : `${titles.slice(0, 3).join("、")} ほか ${titles.length - 3} 作品`;
  const share = none.filter((c) => c.role === "share").length;
  return [{
    key: "pub-terms", kind: "pubTerms", label: "出版の条件書・契約書",
    detail: `${detail}（条件 ${none.length} 本${share ? `・うち共著の取り分 ${share} 本` : ""}）`,
    conditionIds: none.map((c) => c.id), eventIds: [],
    make: { type: "pubDraft", works, hasMaster: Boolean(list.master), isV5: Boolean(list.master?.isV5),
            coauthored: none.every((c) => c.role === "share" || c.sharePpm !== null) }
  }];
}

/**
 * 古い版のひな形で決定した文書（作る・送る の ③。まだ送っていない文書に印を付け、新しい版で作り直す）。
 *
 * ひな形を改訂しても、決定済みの文書は決定したときの版のまま（紙は焼き付いている）。送る前なら、
 * 訂正版（元の版と入れ替わる下書き）を現行の版で作り直せる。決定すると元の版は退く。番号は元のまま。
 * 発注書は発注台帳から出し直す決まりなので、ここでは作り直せない（blocked に理由）。
 */
export interface OutdatedDoc {
  documentId: number;
  templateKey: string;
  /** 決定したときの版と、いまの版。 */
  versionNo: number;
  currentVersionNo: number;
  /** もう開いている訂正版の下書き（あれば作り直さず、それを決定する）。 */
  reviseDraftId: number | null;
  /** ここでは作り直せない理由。 */
  blocked: string | null;
}

export const REMAKE_REASON = "ひな形の改訂（新しい版で作り直し）";

interface Db { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }

export function outdatedOf(row: Record<string, unknown>): OutdatedDoc {
  const key = String(row.template_key ?? "");
  return {
    documentId: Number(row.id), templateKey: key,
    versionNo: Number(row.version_no), currentVersionNo: Number(row.current_no),
    reviseDraftId: row.revise_draft_id == null ? null : Number(row.revise_draft_id),
    blocked: key === "purchase_order" ? "発注書は発注台帳から出し直します" : null
  };
}

/** 渡した文書のうち、決定済みで、ひな形の版が現行より古いもの。 */
export async function outdatedTemplates(db: Db, documentIds: number[]): Promise<OutdatedDoc[]> {
  if (!documentIds.length) return [];
  const r = await db.query(
    `SELECT d.id, t.template_key, tv.version_no, cv.version_no AS current_no,
            (SELECT x.id FROM documents x WHERE x.supersedes_id = d.id AND x.status = 'draft' ORDER BY x.id LIMIT 1) AS revise_draft_id
       FROM documents d
       JOIN document_template_versions tv ON tv.id = d.template_version_id
       JOIN document_templates t ON t.id = tv.template_id
       JOIN document_template_versions cv ON cv.id = t.current_version_id
      WHERE d.id = ANY($1::bigint[]) AND d.status = 'issued'
        AND t.is_active AND t.current_version_id <> d.template_version_id
      ORDER BY d.id`, [documentIds]);
  return (r.rows as Array<Record<string, unknown>>).map(outdatedOf);
}

/** 作った訂正版の下書きを、現行の版に付け替える（決定を待たずに、下書きの時点から新しい版で見られるように）。 */
export async function bindToCurrentVersion(db: Db, draftId: number): Promise<void> {
  await db.query(
    `UPDATE documents d SET template_version_id = t.current_version_id
       FROM document_template_versions tv JOIN document_templates t ON t.id = tv.template_id
      WHERE d.id = $1 AND d.status = 'draft' AND tv.id = d.template_version_id
        AND t.current_version_id IS NOT NULL AND t.current_version_id <> d.template_version_id`, [draftId]);
}
