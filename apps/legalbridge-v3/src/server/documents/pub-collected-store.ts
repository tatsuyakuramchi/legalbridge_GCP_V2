/**
 * 対象著作物明細方式（pub-collected.ts）の別紙の版を台帳（v3.pub_collected_list_versions、268）に入れる・引く。
 *
 *   決定したとき：別紙（画面の対象著作物）を Rev.0 として残す（締結による合意。受領日＝決定の日）。
 *   文書の「対象著作物明細」画面：
 *     ・版の一覧と最終の合意（受領済みの版のうち日付が最も新しいもの。同じ日付なら改訂番号が大きいもの）
 *     ・改訂明細を作る（改訂番号は最大＋1、日付は今日）。受領前の版は作品・内容を直せる・消せる
 *     ・送受信の記録（送信者、方法、受領日）。受領日を入れた版から合意になり、以後は直せない
 *     ・別紙だけの紙（listOnly。改訂履歴はその版までを全部）を HTML・PDF で出す。担当者が普通のメールで送る
 *   268 を流していない環境では何もしない（画面は「台帳がありません」と出す）。
 */

import { hideRevisionSuffix } from "./numbering.js";
import type { Queryable, Transactable } from "../core/db.js";
import { inTransaction, str } from "../core/db.js";
import { DomainError } from "../core/errors.js";
import { recordAudit } from "../core/audit.js";
import { renderDocumentHtml } from "./render.js";
import type { DocumentRepository } from "./repository.js";
import {
  collectedWorks, initialVersion, isPubCollectedTemplate, latestAgreed, listValues, versionState, workRow,
  type CollectedWork, type ListVersion
} from "./pub-collected.js";

type Data = Record<string, any>;
/** PDF を描くもの（pdf-renderer の PdfRenderer。画面側の型検査に node の型を持ち込まないよう、ここでは形だけ）。 */
interface ListPdfRenderer { render(html: string): Promise<Uint8Array>; }

/** 268 を流した環境か。 */
export async function hasListTable(client: Queryable): Promise<boolean> {
  const r = await client.query("SELECT to_regclass('v3.pub_collected_list_versions') IS NOT NULL AS ok");
  return Boolean((r.rows[0] as { ok?: boolean } | undefined)?.ok);
}

const isoOf = (v: unknown): string | null => {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = str(v);
  return s ? s.slice(0, 10) : null;
};

const versionOf = (row: Data): ListVersion => ({
  rev: Number(row.rev),
  docDate: isoOf(row.doc_date),
  works: collectedWorks(row.items),
  note: str(row.note) ?? "",
  sentBy: row.sent_by === "licensor" || row.sent_by === "licensee" ? row.sent_by : null,
  receivedAt: isoOf(row.received_at),
  method: str(row.method) ?? "",
  initial: row.initial === true
});

async function versionsOf(client: Queryable, documentId: number): Promise<ListVersion[]> {
  const r = await client.query(
    `SELECT rev, doc_date, items, note, initial, sent_by, received_at, method
       FROM pub_collected_list_versions WHERE document_id = $1 ORDER BY rev`, [documentId]);
  return r.rows.map((row) => versionOf(row as Data));
}

/** 決定した文書の別紙を Rev.0 にする。もうあれば触らない（決定し直し・作り直しで二重にしない）。 */
export async function recordInitialList(client: Queryable, source: {
  documentId: number; templateKey: string; manual: Data; issuedOn: string | null;
}, actor: string): Promise<{ rev: 0; works: number } | null> {
  if (!isPubCollectedTemplate(source.templateKey) || !(await hasListTable(client))) return null;
  const v = initialVersion(source.manual, source.issuedOn);
  const r = await client.query(
    `INSERT INTO pub_collected_list_versions (document_id, rev, doc_date, items, note, initial, received_at, created_by)
     VALUES ($1, 0, COALESCE($2::date, CURRENT_DATE), $3::jsonb, $4, true, COALESCE($2::date, CURRENT_DATE), $5)
     ON CONFLICT (document_id, rev) DO NOTHING RETURNING id`,
    [source.documentId, source.issuedOn, JSON.stringify(v.works.map(workRow)), v.note, actor]);
  return r.rowCount ? { rev: 0, works: v.works.length } : null;
}

export interface ListVersionView {
  rev: number;
  docDate: string | null;
  works: Data[];
  note: string;
  sentBy: "licensor" | "licensee" | null;
  receivedAt: string | null;
  method: string;
  initial: boolean;
  agreed: boolean;
  state: string;
}

export interface ListState {
  documentId: number;
  documentNo: string | null;
  templateKey: string;
  /** 268 を流していない環境は false（画面は案内だけ出す）。 */
  ready: boolean;
  versions: ListVersionView[];
  /** 最終の合意の改訂番号。 */
  latestRev: number | null;
  /** 次に作る改訂の番号。 */
  nextRev: number;
}

const editable = (v: ListVersion) => !v.initial && !v.receivedAt;

export class PubCollectedLists {
  constructor(
    private readonly database: Transactable,
    private readonly documents: DocumentRepository,
    private readonly pdf: ListPdfRenderer
  ) {}

  private async documentOf(documentId: number) {
    const document = await this.documents.find(documentId);
    if (!document) throw new DomainError("NOT_FOUND", `文書 ${documentId} が見つかりません`);
    if (!document.templateKey || !isPubCollectedTemplate(document.templateKey)) {
      throw new DomainError("VALIDATION", "対象著作物明細方式（画集）の契約ではありません");
    }
    return document;
  }

  private async issuedOf(documentId: number) {
    const document = await this.documentOf(documentId);
    if (document.status === "draft") throw new DomainError("VALIDATION", "下書きです。決定すると対象著作物明細の版を作れます（いまの別紙が Rev.0 になります）");
    if (document.status === "void") throw new DomainError("VALIDATION", "無効にした文書です");
    return document;
  }

  /** 版の一覧。決定済みで Rev.0 が無い（268 より前に決定した）文書は、文書の作品から Rev.0 を作る。 */
  async state(documentId: number): Promise<ListState> {
    const document = await this.documentOf(documentId);
    const templateKey = document.templateKey as string;
    const base = { documentId, documentNo: document.printedNo ?? document.documentNo, templateKey };
    if (!(await hasListTable(this.database))) return { ...base, ready: false, versions: [], latestRev: null, nextRev: 1 };
    let versions = await versionsOf(this.database, documentId);
    if (!versions.length && document.status !== "draft" && document.status !== "void") {
      await recordInitialList(this.database, { documentId, templateKey, manual: document.manualInputs ?? {},
                                               issuedOn: isoOf(document.issuedAt) }, "system");
      versions = await versionsOf(this.database, documentId);
    }
    const latest = latestAgreed(versions);
    return {
      ...base, ready: true, latestRev: latest?.rev ?? null,
      nextRev: versions.reduce((m, v) => Math.max(m, v.rev), -1) + 1,
      versions: versions.map((v) => ({ ...v, works: v.works.map(workRow), agreed: v.initial || Boolean(v.receivedAt),
                                       state: versionState(v, latest) }))
    };
  }

  /**
   * 改訂明細を作る（rev を渡せば、その受領前の版を直す）。日付は今日（直したときも今日に付け直す。
   * 紙の日付が最新の判定の基準なので、送る前に直したら日付も新しくする）。
   */
  async saveRevision(documentId: number, input: { rev?: number | null; works: Data[]; note: string }, actor: string): Promise<ListState> {
    await this.issuedOf(documentId);
    const works: CollectedWork[] = collectedWorks(input.works);
    if (!works.length) throw new DomainError("VALIDATION", "対象著作物が 1 つもありません。作品名のある行を入れてください");
    const note = (input.note ?? "").trim();
    if (!note) throw new DomainError("VALIDATION", "改訂内容（例：No.4〜6 を追加、No.2 を削除）を入れてください。改訂履歴に出ます");
    await inTransaction(this.database, async (client) => {
      if (!(await hasListTable(client))) throw new DomainError("VALIDATION", "対象著作物明細の台帳（268）がまだありません。ops upgrade を流してください");
      await client.query("SELECT id FROM documents WHERE id = $1 FOR UPDATE", [documentId]);
      const versions = await versionsOf(client, documentId);
      if (input.rev != null) {
        const v = versions.find((x) => x.rev === input.rev);
        if (!v) throw new DomainError("NOT_FOUND", `Rev.${input.rev} がありません`);
        if (!editable(v)) throw new DomainError("CONFLICT", `Rev.${v.rev} は合意済みなので直せません。新しい改訂明細を作ってください`);
        await client.query(
          `UPDATE pub_collected_list_versions SET items = $3::jsonb, note = $4, doc_date = CURRENT_DATE, updated_at = now()
            WHERE document_id = $1 AND rev = $2`, [documentId, v.rev, JSON.stringify(works.map(workRow)), note]);
        await recordAudit(client, { actor, action: "document.collected_list.update", targetType: "document", targetId: documentId,
                                    detail: { rev: v.rev, works: works.length } });
        return;
      }
      const rev = versions.reduce((m, v) => Math.max(m, v.rev), -1) + 1;
      await client.query(
        `INSERT INTO pub_collected_list_versions (document_id, rev, doc_date, items, note, created_by)
         VALUES ($1, $2, CURRENT_DATE, $3::jsonb, $4, $5)`, [documentId, rev, JSON.stringify(works.map(workRow)), note, actor]);
      await recordAudit(client, { actor, action: "document.collected_list.create", targetType: "document", targetId: documentId,
                                  detail: { rev, works: works.length } });
    });
    return this.state(documentId);
  }

  /** 送受信の記録。受領日を入れると合意（以後は直せない）。受領日だけ消して受領待ちに戻すこともできる。 */
  async recordExchange(documentId: number, rev: number, input: {
    sentBy: "licensor" | "licensee"; method: string; receivedAt: string | null;
  }, actor: string): Promise<ListState> {
    const document = await this.issuedOf(documentId);
    if (input.receivedAt && !/^\d{4}-\d{2}-\d{2}$/.test(input.receivedAt)) throw new DomainError("VALIDATION", "受領日は YYYY-MM-DD で入れてください");
    await inTransaction(this.database, async (client) => {
      const versions = await versionsOf(client, documentId);
      const v = versions.find((x) => x.rev === rev);
      if (!v) throw new DomainError("NOT_FOUND", `Rev.${rev} がありません`);
      if (v.initial) throw new DomainError("VALIDATION", "Rev.0 は締結による合意なので、送受信の記録はありません");
      const issued = isoOf(document.issuedAt);
      if (input.receivedAt && v.docDate && input.receivedAt < v.docDate) {
        throw new DomainError("VALIDATION", `受領日（${input.receivedAt}）がリストの日付（${v.docDate}）より前です`);
      }
      if (input.receivedAt && issued && input.receivedAt < issued) {
        throw new DomainError("VALIDATION", "受領日が契約の決定日より前です");
      }
      await client.query(
        `UPDATE pub_collected_list_versions SET sent_by = $3, method = $4, received_at = $5::date, updated_at = now()
          WHERE document_id = $1 AND rev = $2`, [documentId, rev, input.sentBy, input.method.trim() || null, input.receivedAt]);
      await recordAudit(client, { actor, action: "document.collected_list.exchange", targetType: "document", targetId: documentId,
                                  detail: { rev, sentBy: input.sentBy, method: input.method, receivedAt: input.receivedAt } });
    });
    return this.state(documentId);
  }

  /** 受領前の版を消す（作り間違い）。合意済みの版は消せない。 */
  async deleteRevision(documentId: number, rev: number, actor: string): Promise<ListState> {
    await this.issuedOf(documentId);
    await inTransaction(this.database, async (client) => {
      const v = (await versionsOf(client, documentId)).find((x) => x.rev === rev);
      if (!v) throw new DomainError("NOT_FOUND", `Rev.${rev} がありません`);
      if (!editable(v)) throw new DomainError("CONFLICT", `Rev.${rev} は合意済みなので消せません`);
      await client.query("DELETE FROM pub_collected_list_versions WHERE document_id = $1 AND rev = $2", [documentId, rev]);
      await recordAudit(client, { actor, action: "document.collected_list.delete", targetType: "document", targetId: documentId, detail: { rev } });
    });
    return this.state(documentId);
  }

  /** 別紙だけの紙（その版。改訂履歴はその版まで）。 */
  async listHtml(documentId: number, rev: number): Promise<{ html: string; fileName: string }> {
    const state = await this.state(documentId);
    const document = await this.documentOf(documentId);
    if (!state.ready) throw new DomainError("VALIDATION", "対象著作物明細の台帳（268）がまだありません。ops upgrade を流してください");
    const versions = await versionsOf(this.database, documentId);
    const shown = versions.find((v) => v.rev === rev);
    if (!shown) throw new DomainError("NOT_FOUND", `Rev.${rev} がありません`);
    if (!document.templateVersionId) throw new DomainError("VALIDATION", "テンプレートを持たない文書です");
    const template = await this.documents.templateSource(this.database, { versionId: document.templateVersionId });
    const values = { ...document.renderedValues, ...listValues(state.templateKey, shown, versions), listOnly: true, hideAnnex: false };
    const html = renderDocumentHtml(template.htmlSource, hideRevisionSuffix(values), await this.documents.partials());
    return { html, fileName: `${state.documentNo ?? `document-${documentId}`}_対象著作物明細_Rev${rev}` };
  }

  async listPdf(documentId: number, rev: number): Promise<{ pdf: Uint8Array; fileName: string }> {
    const { html, fileName } = await this.listHtml(documentId, rev);
    return { pdf: await this.pdf.render(html), fileName };
  }
}
