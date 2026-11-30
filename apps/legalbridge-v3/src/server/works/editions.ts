import { inTransaction, int, str, type Queryable, type Transactable } from "../core/db.js";
import { DomainError, translate } from "../core/errors.js";
import { recordAudit } from "../core/audit.js";
import { ppmToPct } from "../royalty/economics.js";

/**
 * 作品の刊行物（版元・ISBN・刊行日・本体価格。docs/work-editions.md、infra/v3/193）。
 *
 * 1 つの作品が版元を変えて何度も出る（アークライト版 → 新紀元社版）ので、版元は作品ではなく刊行物に持つ。
 * 版元との関係は 3 つ：
 *   own        … 自社刊行。版元は空（当社）でもよい。OUT 条件は持たない。
 *   group      … グループ会社。料率の取り決めが無いので、版元を記録するだけ（OUT 条件は持たない）。
 *   sublicense … 再許諾。根拠の OUT 条件（作品 × 版元で 1 本）を指す。重版・新装版で ISBN が増えても条件は増えない。
 * 作者への払いは作者の IN 条件（紙・電子）で決まる。刊行物はその「どの本の分か」を ISBN で当てるための台帳。
 */

export type EditionRelation = "own" | "group" | "sublicense" | "oem";
export const EDITION_RELATIONS: EditionRelation[] = ["own", "group", "sublicense", "oem"];
export const RELATION_LABEL: Record<EditionRelation, string> = {
  own: "自社", group: "グループ会社（料率なし）", sublicense: "再許諾", oem: "他社販売（OEM）"
};
/** 版元・販売元との条件（OUT）を持つ関係と、その条件の利用形態。 */
export const OUT_USAGE_OF: Partial<Record<EditionRelation, string>> = { sublicense: "sublicense", oem: "oem" };
/** CSV・画面の言い方から関係へ。 */
export const RELATION_OF: Record<string, EditionRelation> = {
  自社: "own", 自社刊行: "own", 当社: "own", own: "own",
  グループ: "group", グループ会社: "group", "グループ会社（料率なし）": "group", 子会社: "group", 料率なし: "group", group: "group",
  自社製造: "own", 自社販売: "own", "自社製造・自社販売": "own",
  再許諾: "sublicense", ライセンス: "sublicense", ライセンスアウト: "sublicense", sublicense: "sublicense",
  他社販売: "oem", "自社製造・他社販売": "oem", OEM: "oem", oem: "oem"
};

/** 刊行物の媒体（222）。空は紙（ISBN の本）。 */
export type EditionMedia = "print" | "digital";
export const MEDIA_LABEL: Record<EditionMedia, string> = { print: "紙", digital: "電子" };
/** 電子書籍の配信コード（CID）。書店ごとに違う。 */
export interface EditionCid { cid: string; store: string | null }

export interface Edition {
  id: number; workId: number;
  /** 紙／電子（222）。列の無い DB や空は紙。 */
  media: EditionMedia;
  /** 電子の刊行物の CID（書店ごと）。 */
  cids: EditionCid[];
  publisherPartyId: number | null; publisherName: string | null;
  relation: EditionRelation; relationLabel: string;
  isbn: string | null; editionTitle: string | null; publishedOn: string | null; listPrice: number | null;
  outConditionId: number | null; outConditionNo: string | null; outRatePct: number | null;
  notes: string | null;
  /** 確かめてほしいこと（再許諾なのに条件が無い など）。 */
  warnings: string[];
}

export interface EditionInput {
  media?: EditionMedia | null;
  /** 渡せば、この刊行物の CID をこの組に入れ直す（電子のとき）。 */
  cids?: Array<{ cid: string; store?: string | null }> | null;
  publisherPartyId?: number | null;
  relation?: EditionRelation;
  isbn?: string | null;
  editionTitle?: string | null;
  publishedOn?: string | null;
  listPrice?: number | null;
  outConditionId?: number | null;
  notes?: string | null;
}

/**
 * ISBN を数字（と末尾の X）だけにして確かめる（純粋関数）。空は null。
 * 区切り（- ・空白）や、表計算から紛れ込むタブ・見えない文字（U+200E など）は落とす。
 * 13 桁（978／979）か 10 桁でチェックディジットが合うものだけ通す。
 */
export function normalizeIsbn(value: string | null | undefined): string | null {
  return normalizeProductCode(value, "ISBN");
}

/**
 * ISBN・JAN（EAN）を数字だけにして確かめる（純粋関数）。13 桁（ISBN-13・JAN）と 8 桁（短縮 JAN）は
 * 同じ重み（1・3 の交互、末尾から）、10 桁は ISBN-10。what は止めるときの言い方（ISBN／JAN）。
 */
export function normalizeProductCode(value: string | null | undefined, what = "ISBN／JAN"): string | null {
  const raw = String(value ?? "").normalize("NFKC").replace(/[^0-9Xx]/g, "").toUpperCase();
  if (!raw) return null;
  if ((raw.length === 13 || raw.length === 8) && /^\d+$/.test(raw)) {
    const body = [...raw.slice(0, -1)].reverse();
    const sum = body.reduce((a, d, i) => a + Number(d) * (i % 2 ? 1 : 3), 0);
    if ((10 - (sum % 10)) % 10 !== Number(raw[raw.length - 1])) throw new DomainError("VALIDATION", `${what} ${raw} のチェックディジットが合いません`);
    return raw;
  }
  if (raw.length === 10 && /^\d{9}[\dX]$/.test(raw)) {
    const sum = [...raw].reduce((a, d, i) => a + (d === "X" ? 10 : Number(d)) * (10 - i), 0);
    if (sum % 11 !== 0) throw new DomainError("VALIDATION", `${what} ${raw} のチェックディジットが合いません`);
    return raw;
  }
  throw new DomainError("VALIDATION", `${what} は 13 桁（ISBN-10・短縮 JAN の 10・8 桁も可）で入れてください（"${String(value).trim()}"）`);
}

/** 刊行物の確かめてほしいこと（純粋関数）。 */
export function editionWarnings(e: Pick<Edition, "relation" | "publisherPartyId" | "outConditionId" | "isbn"> & { media?: EditionMedia; cids?: EditionCid[] }): string[] {
  const out: string[] = [];
  const digital = e.media === "digital";
  if (e.relation === "sublicense" && !e.outConditionId) out.push("再許諾なのに版元・販売元との条件（OUT）がありません。入金があっても作者への払いに繋がりません");
  if (e.relation === "oem" && !e.outConditionId) out.push("他社販売なのに販売元との OEM の条件（OUT）がありません。入金があっても作者への払いに繋がりません");
  if (e.relation !== "own" && !e.publisherPartyId) out.push("版元（取引先）が空です");
  // 電子は CID（書店ごと）で売上を当てる。ISBN は無くてよい。
  if (digital) { if (!e.isbn && !(e.cids ?? []).length) out.push("CID がありません（電子書籍の売上を刊行物に当てられません）"); }
  else if (!e.isbn) out.push("ISBN／JAN がありません（売上・製造の報告をコードで当てられません）");
  return out;
}

const SELECT = `
  SELECT e.id, e.work_id, e.publisher_party_id, p.name AS publisher_name, e.relation, e.isbn, e.edition_title,
         e.published_on, e.list_price, e.out_condition_id, oc.condition_no AS out_no, oc.rate_ppm AS out_rate_ppm, e.notes,
         -- 媒体と CID（222）。列が無い DB でも落ちないよう、行ごと JSON で読む。
         to_jsonb(e) ->> 'media' AS media,
         (SELECT json_agg(json_build_object('cid', k.cid, 'store', to_jsonb(k) ->> 'store') ORDER BY k.cid)
            FROM ebook_work_codes k WHERE (to_jsonb(k) ->> 'edition_id')::bigint = e.id) AS cids
    FROM work_editions e
    LEFT JOIN parties p ON p.id = e.publisher_party_id
    LEFT JOIN conditions oc ON oc.id = e.out_condition_id`;

const toEdition = (r: Record<string, any>): Edition => {
  const relation = (EDITION_RELATIONS as string[]).includes(String(r.relation)) ? r.relation as EditionRelation : "sublicense";
  const base = {
    id: Number(r.id), workId: Number(r.work_id),
    media: (r.media === "digital" ? "digital" : "print") as EditionMedia,
    cids: (Array.isArray(r.cids) ? r.cids : []).map((c: any) => ({ cid: String(c.cid), store: str(c.store) })),
    publisherPartyId: int(r.publisher_party_id), publisherName: str(r.publisher_name),
    relation, relationLabel: RELATION_LABEL[relation],
    isbn: str(r.isbn), editionTitle: str(r.edition_title),
    publishedOn: r.published_on ? String(r.published_on instanceof Date ? r.published_on.toISOString() : r.published_on).slice(0, 10) : null,
    listPrice: r.list_price === null || r.list_price === undefined ? null : Number(r.list_price),
    outConditionId: int(r.out_condition_id), outConditionNo: str(r.out_no),
    outRatePct: r.out_rate_ppm === null || r.out_rate_ppm === undefined ? null : ppmToPct(Number(r.out_rate_ppm)),
    notes: str(r.notes)
  };
  return { ...base, warnings: editionWarnings(base) };
};

const isMissingTable = (error: unknown) => (error as { code?: string })?.code === "42P01";

export class WorkEditionService {
  constructor(private readonly database: Queryable & Partial<Transactable>) {}

  /** 作品の刊行物。193 を当てる前の DB では空（available = false）。 */
  async list(workId: number): Promise<{ available: boolean; editions: Edition[] }> {
    try {
      const r = await this.database.query(
        `${SELECT} WHERE e.work_id = $1 AND e.status = 'active' ORDER BY e.published_on NULLS LAST, e.id`, [workId]);
      return { available: true, editions: (r.rows as Array<Record<string, any>>).map(toEdition) };
    } catch (error) {
      if (isMissingTable(error)) return { available: false, editions: [] };
      throw translate(error);
    }
  }

  /** ISBN で生きた刊行物を引く（売上・製造の報告を作品に当てるとき）。 */
  async findByIsbn(q: Queryable, isbn: string): Promise<Edition | null> {
    const n = normalizeIsbn(isbn);
    if (!n) return null;
    const r = await q.query(`${SELECT} WHERE e.isbn = $1 AND e.status = 'active' LIMIT 1`, [n]);
    return r.rows[0] ? toEdition(r.rows[0] as Record<string, any>) : null;
  }

  async create(workId: number, input: EditionInput, actor: string): Promise<Edition> {
    try {
      return await inTransaction(this.database as Transactable, (client) => this.createWithin(client, workId, input, actor));
    } catch (error) { throw translate(error); }
  }

  /** 取込から同じトランザクションで作るとき。 */
  async createWithin(client: Queryable, workId: number, input: EditionInput, actor: string): Promise<Edition> {
    const v = await this.validate(client, workId, input, null);
    const r = await client.query(
      `INSERT INTO work_editions (work_id, publisher_party_id, relation, isbn, edition_title, published_on, list_price,
                                  out_condition_id, notes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [workId, v.publisherPartyId, v.relation, v.isbn, v.editionTitle, v.publishedOn, v.listPrice, v.outConditionId, v.notes, actor]);
    const id = Number((r.rows[0] as { id: number }).id);
    await this.writeMediaAndCids(client, id, workId, v.media, input.cids ?? null);
    await recordAudit(client, { actor, action: "work_edition.create", targetType: "work", targetId: workId, detail: { editionId: id, ...v } });
    return this.get(client, id);
  }

  async update(id: number, patch: EditionInput, actor: string): Promise<Edition> {
    try {
      return await inTransaction(this.database as Transactable, async (client) => {
        const cur = await this.get(client, id);
        const merged: EditionInput = {
          media: cur.media,
          publisherPartyId: cur.publisherPartyId, relation: cur.relation, isbn: cur.isbn, editionTitle: cur.editionTitle,
          publishedOn: cur.publishedOn, listPrice: cur.listPrice, outConditionId: cur.outConditionId, notes: cur.notes,
          ...Object.fromEntries(Object.entries(patch).filter(([, x]) => x !== undefined))
        };
        // 条件を持たない関係（自社・グループ会社）にしたら、根拠の条件は外す。
        if (!OUT_USAGE_OF[merged.relation!]) merged.outConditionId = null;
        const v = await this.validate(client, cur.workId, merged, id);
        await client.query(
          `UPDATE work_editions SET publisher_party_id = $2, relation = $3, isbn = $4, edition_title = $5, published_on = $6,
                  list_price = $7, out_condition_id = $8, notes = $9, updated_at = now() WHERE id = $1`,
          [id, v.publisherPartyId, v.relation, v.isbn, v.editionTitle, v.publishedOn, v.listPrice, v.outConditionId, v.notes]);
        await this.writeMediaAndCids(client, id, cur.workId, v.media, patch.cids === undefined ? null : patch.cids ?? []);
        await recordAudit(client, { actor, action: "work_edition.update", targetType: "work", targetId: cur.workId, detail: { editionId: id, ...v } });
        return this.get(client, id);
      });
    } catch (error) { throw translate(error); }
  }

  async remove(id: number, actor: string): Promise<{ id: number }> {
    try {
      return await inTransaction(this.database as Transactable, async (client) => {
        const cur = await this.get(client, id);
        await client.query("UPDATE work_editions SET status = 'void', updated_at = now() WHERE id = $1", [id]);
        await recordAudit(client, { actor, action: "work_edition.void", targetType: "work", targetId: cur.workId,
                                    detail: { editionId: id, isbn: cur.isbn } });
        return { id };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 媒体と CID を書く（222）。列が無い DB では、紙のまま・CID 無しなら黙って通し、電子・CID を入れようとしたら断る。
   * cids が null なら CID は触らない。配列なら、この刊行物の CID をその組に入れ直す（外した CID は作品の当て先として残す）。
   */
  private async writeMediaAndCids(client: Queryable, id: number, workId: number, media: EditionMedia,
                                  cids: Array<{ cid: string; store?: string | null }> | null) {
    const ready = await hasEditionMediaColumns(client);
    if (!ready) {
      if (media === "digital" || (cids ?? []).length) {
        throw new DomainError("VALIDATION", "電子の刊行物・CID はまだ使えません（データベースの更新 222 が当たっていません）");
      }
      return;
    }
    await client.query("UPDATE work_editions SET media = $2 WHERE id = $1", [id, media === "digital" ? "digital" : null]);
    if (cids === null) return;
    const list = normalizeCids(cids);
    for (const c of list) {
      const other = (await client.query(
        `SELECT k.work_id, w.title FROM ebook_work_codes k JOIN works w ON w.id = k.work_id WHERE k.cid = $1`, [c.cid])).rows[0] as any;
      if (other && Number(other.work_id) !== workId) {
        throw new DomainError("CONFLICT", `CID ${c.cid} は「${other.title}」に登録済みです`);
      }
    }
    await client.query(
      "UPDATE ebook_work_codes SET edition_id = NULL WHERE edition_id = $1 AND NOT (cid = ANY($2::text[]))", [id, list.map((c) => c.cid)]);
    for (const c of list) {
      await client.query(
        `INSERT INTO ebook_work_codes (cid, work_id, edition_id, store) VALUES ($1, $2, $3, $4)
         ON CONFLICT (cid) DO UPDATE SET edition_id = EXCLUDED.edition_id, store = EXCLUDED.store, work_id = EXCLUDED.work_id`,
        [c.cid, workId, id, c.store]);
    }
  }

  private async get(q: Queryable, id: number): Promise<Edition> {
    const r = await q.query(`${SELECT} WHERE e.id = $1 AND e.status = 'active'`, [id]);
    if (!r.rows[0]) throw new DomainError("NOT_FOUND", `刊行物 ${id} が見つかりません`);
    return toEdition(r.rows[0] as Record<string, any>);
  }

  private async validate(q: Queryable, workId: number, input: EditionInput, selfId: number | null) {
    const media: EditionMedia = input.media === "digital" ? "digital" : "print";
    const relation = input.relation ?? (input.publisherPartyId ? "sublicense" : "own");
    if (!EDITION_RELATIONS.includes(relation)) throw new DomainError("VALIDATION", "関係は 自社／グループ会社／再許諾／他社販売 のどれかです");
    const isbn = normalizeProductCode(input.isbn);
    const publisherPartyId = input.publisherPartyId ?? null;
    if (relation !== "own" && !publisherPartyId) throw new DomainError("VALIDATION", "版元（取引先）を選んでください");
    const w = await q.query("SELECT id FROM works WHERE id = $1", [workId]);
    if (!w.rows[0]) throw new DomainError("NOT_FOUND", `作品 ${workId} が見つかりません`);
    if (publisherPartyId) {
      const p = await q.query("SELECT id FROM parties WHERE id = $1", [publisherPartyId]);
      if (!p.rows[0]) throw new DomainError("NOT_FOUND", `版元（取引先 ${publisherPartyId}）が見つかりません`);
    }
    const outUsage = OUT_USAGE_OF[relation] ?? null;
    const outConditionId = outUsage ? input.outConditionId ?? null : null;
    if (input.outConditionId && !outUsage) {
      throw new DomainError("VALIDATION", "相手との条件（OUT）を付けられるのは再許諾・他社販売だけです");
    }
    if (outConditionId) {
      const c = (await q.query(
        "SELECT direction, work_id, counterparty_id, status, condition_no, usage_type FROM conditions WHERE id = $1", [outConditionId])).rows[0] as any;
      if (!c) throw new DomainError("NOT_FOUND", `条件 ${outConditionId} が見つかりません`);
      if (c.direction !== "out") throw new DomainError("VALIDATION", `${c.condition_no ?? `#${outConditionId}`} は許諾（OUT）の条件ではありません`);
      if (c.usage_type !== outUsage) {
        throw new DomainError("VALIDATION", `${c.condition_no ?? `#${outConditionId}`} は${RELATION_LABEL[relation]}の条件ではありません（利用形態が違います）`);
      }
      if (Number(c.work_id) !== workId) throw new DomainError("VALIDATION", `${c.condition_no ?? `#${outConditionId}`} はこの作品の条件ではありません`);
      if (publisherPartyId && Number(c.counterparty_id) !== publisherPartyId) {
        throw new DomainError("VALIDATION", `${c.condition_no ?? `#${outConditionId}`} は版元との条件ではありません（相手先が違います）`);
      }
      // 出版の再許諾は紙・電子で条件を分ける。媒体の違う条件を指すと、入金から作者の紙・電子を取り違える。
      if (relation === "sublicense") {
        const sc = (await q.query(
          "SELECT code FROM condition_scopes WHERE condition_id = $1 AND scope_type = 'media' ORDER BY sort_order LIMIT 1", [outConditionId])).rows[0] as { code?: string } | undefined;
        const condMedia = sc?.code === "digital" ? "digital" : sc?.code ? "print" : null;
        if (condMedia && condMedia !== media) {
          throw new DomainError("VALIDATION", `${c.condition_no ?? `#${outConditionId}`} は${condMedia === "digital" ? "電子" : "紙"}の条件です（この刊行物は${media === "digital" ? "電子" : "紙"}）`);
        }
      }
    }
    if (isbn) {
      const d = (await q.query(
        `SELECT e.id, w.title FROM work_editions e JOIN works w ON w.id = e.work_id
          WHERE e.isbn = $1 AND e.status = 'active' AND ($2::bigint IS NULL OR e.id <> $2) LIMIT 1`, [isbn, selfId])).rows[0] as any;
      if (d) throw new DomainError("CONFLICT", `${isbn} は「${d.title}」の刊行物に登録済みです`);
    }
    const listPrice = input.listPrice ?? null;
    if (listPrice !== null && (!Number.isInteger(listPrice) || listPrice < 0)) throw new DomainError("VALIDATION", "本体価格は 0 以上の整数（円）で入れてください");
    const publishedOn = input.publishedOn ? String(input.publishedOn).slice(0, 10) : null;
    if (publishedOn && !/^\d{4}-\d{2}-\d{2}$/.test(publishedOn)) throw new DomainError("VALIDATION", "刊行日は 2026-10-01 の形で入れてください");
    return {
      media, publisherPartyId, relation, isbn, outConditionId, listPrice, publishedOn,
      editionTitle: String(input.editionTitle ?? "").trim() || null, notes: String(input.notes ?? "").trim() || null
    };
  }
}

/** いくつもの作品の刊行物（まとめて直すの「出版の流れ」）。193 の前の DB では空。 */
export async function editionsOfWorks(q: Queryable, workIds: number[]): Promise<Edition[]> {
  if (!workIds.length) return [];
  try {
    const r = await q.query(
      `${SELECT} WHERE e.work_id = ANY($1::bigint[]) AND e.status = 'active' ORDER BY e.work_id, e.published_on NULLS LAST, e.id`, [workIds]);
    return (r.rows as Array<Record<string, any>>).map(toEdition);
  } catch (error) {
    if (isMissingTable(error)) return [];
    throw translate(error);
  }
}

/** 作品の刊行物の根拠になっている OUT 条件（再許諾）。193 の前の DB では空。 */
export async function editionOutConditionIds(q: Queryable, workIds?: number[]): Promise<Set<number>> {
  try {
    const r = await q.query(
      `SELECT DISTINCT out_condition_id FROM work_editions
        WHERE status = 'active' AND out_condition_id IS NOT NULL ${workIds ? "AND work_id = ANY($1::bigint[])" : ""}`,
      workIds ? [workIds] : []);
    return new Set((r.rows as Array<{ out_condition_id: number }>).map((x) => Number(x.out_condition_id)));
  } catch (error) {
    if (isMissingTable(error)) return new Set();
    throw error;
  }
}

/** 作者の紙・電子の条件。 */
export const PUB_IN_USAGES = ["pub_print", "pub_digital"];

/**
 * 出版の再許諾（版元に出させる OUT）の媒体。紙と電子で条件を分ける（版元は紙・電子を別々に報告し、別々に払う）。
 * null は出版の再許諾ではない（翻訳・ゲームなどのふつうの再許諾）。
 */
export type PublicationMedia = "print" | "digital";

/**
 * IN 条件の利用形態が OUT 条件に効くか（純粋関数）。ふつうは同じ利用形態だけ。
 * 出版の再許諾には、その媒体の作者の条件が効く：紙の再許諾 → 作者の紙（pub_print）、電子 → 作者の電子（pub_digital）。
 * 紙と電子を 1 本の OUT にまとめない（入金からどちらの作者の条件に払うか、取り違えるので）。
 */
export function usageCovers(inUsage: string | null, outUsage: string | null, media: PublicationMedia | null): boolean {
  if (inUsage === outUsage) return true;
  if (outUsage !== "sublicense" || !media) return false;
  return inUsage === (media === "print" ? "pub_print" : "pub_digital");
}

/**
 * 出版の再許諾（OUT）と、その媒体。刊行物（関係が再許諾）の根拠の条件か、刊行物と同じ作品 × 版元の再許諾の条件。
 * 媒体は条件の許諾範囲（media）。媒体の無い条件（193 の取込で作った、版元料率＝紙の率のもの）は紙と読む。
 * 193 の前の DB では空。
 */
export async function publicationOuts(q: Queryable, workIds?: number[]): Promise<Map<number, PublicationMedia>> {
  try {
    const r = await q.query(
      `SELECT oc.id,
              COALESCE((SELECT sc.code FROM condition_scopes sc WHERE sc.condition_id = oc.id AND sc.scope_type = 'media'
                         ORDER BY sc.sort_order LIMIT 1),
                       -- 条件に媒体の範囲が無ければ、根拠にしている刊行物の媒体（222）。
                       (SELECT to_jsonb(e2) ->> 'media' FROM work_editions e2
                         WHERE e2.out_condition_id = oc.id AND e2.status = 'active' LIMIT 1)) AS media
         FROM conditions oc
        WHERE oc.direction = 'out' AND oc.usage_type = 'sublicense'
          ${workIds ? "AND oc.work_id = ANY($1::bigint[])" : ""}
          AND EXISTS (SELECT 1 FROM work_editions e
                       WHERE e.status = 'active' AND e.relation = 'sublicense'
                         AND (e.out_condition_id = oc.id
                              OR (e.work_id = oc.work_id AND e.publisher_party_id = oc.counterparty_id)))`,
      workIds ? [workIds] : []);
    return new Map((r.rows as Array<{ id: number; media: string | null }>)
      .map((x) => [Number(x.id), x.media === "digital" ? "digital" : "print"] as [number, PublicationMedia]));
  } catch (error) {
    if (isMissingTable(error)) return new Map();
    throw error;
  }
}

/** 出版の再許諾なら媒体、そうでなければ null（1 本だけ）。 */
export async function publicationMediaOf(q: Queryable, outConditionId: number): Promise<PublicationMedia | null> {
  return (await publicationOuts(q)).get(outConditionId) ?? null;
}

/** 監査：再許諾の刊行物で、版元との条件（OUT）が無いもの。193 の前の DB では空。 */
export async function editionsWithoutOut(q: Queryable): Promise<Array<Edition & { workTitle: string }>> {
  try {
    const r = await q.query(
      `${SELECT.replace("SELECT e.id", "SELECT w.title AS work_title, e.id")} JOIN works w ON w.id = e.work_id
        WHERE e.status = 'active' AND e.relation IN ('sublicense', 'oem') AND e.out_condition_id IS NULL
        ORDER BY p.name NULLS LAST, w.title, e.published_on NULLS LAST, e.id`);
    return (r.rows as Array<Record<string, any>>).map((x) => ({ ...toEdition(x), workTitle: String(x.work_title ?? "") }));
  } catch (error) {
    if (isMissingTable(error)) return [];
    throw translate(error);
  }
}

/** CID の入力をそろえる（純粋関数）。空白・全角を落とし、空と重複は外す。 */
export function normalizeCids(cids: Array<{ cid: string; store?: string | null }>): EditionCid[] {
  const out: EditionCid[] = [];
  for (const c of cids) {
    const cid = String(c.cid ?? "").normalize("NFKC").replace(/\s+/g, "");
    if (!cid || out.some((x) => x.cid === cid)) continue;
    if (cid.length > 100) throw new DomainError("VALIDATION", `CID が長すぎます（${cid.slice(0, 20)}…）`);
    out.push({ cid, store: String(c.store ?? "").trim() || null });
  }
  return out;
}

/** 222（刊行物の媒体・CID の刊行物）が当たっているか。 */
export async function hasEditionMediaColumns(q: Queryable): Promise<boolean> {
  const r = await q.query(
    `SELECT count(*)::int AS n FROM information_schema.columns
      WHERE table_schema = 'v3' AND ((table_name = 'work_editions' AND column_name = 'media')
                                  OR (table_name = 'ebook_work_codes' AND column_name = 'edition_id'))`).catch(() => ({ rows: [{ n: 0 }] }));
  return Number((r.rows[0] as { n?: number } | undefined)?.n ?? 0) >= 2;
}
