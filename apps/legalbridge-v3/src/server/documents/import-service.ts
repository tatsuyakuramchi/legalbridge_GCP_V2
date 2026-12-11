import { inTransaction, type Queryable, type Transactable } from "../core/db.js";
import { DomainError, translate } from "../core/errors.js";
import { recordAudit } from "../core/audit.js";
import type { DriveStorage } from "./drive-storage.js";
import { currentYearInTokyo, formatDocumentNumber, nextSequence, normalizePrefix } from "./numbering.js";
import { safeFilename } from "./storage-service.js";
import { prefixForKind } from "./import-kinds.js";
import { hasRoleTable, insertRoles } from "./role-store.js";
import type { DocumentRoleInput } from "./roles.js";

/**
 * システムの外で作られた文書の登録（取込文書）。
 *
 * documents.template_version_id は最初から NULL を許してあり、スキーマにも
 * 「取込文書（既存契約書のPDF登録）はテンプレートを持たないため NULL を許す」と
 * 書いてある。ところが INSERT を書いているのは下書きの作成と再発行だけで、
 * どちらもひな形を必須にしていた。つまり読む側だけがあって、書く側が無かった。
 *
 * そのせいで
 *   - 案件の「取り込んだ文書」の数が常に 0 だった
 *   - 他社文書レビュー型の段階が永久に完了しなかった
 *     （「受け取った文書を登録する」と出るのに、登録する手段が無い）
 *
 * 取込文書は発行済みとして入れる。下書きにすると、実績への紐付けも
 * CloudSign への送付も受け付けられない（どちらも発行済みを要求する）。
 * 相手方から届いた時点で、こちらにとっては確定した文書なので、下書きの
 * 段階が存在しない。
 */

/*
 * 採番は種別ごとの接頭辞（import-kinds.ts）。自社のひな形で出した文書（PO・RS）
 * とは混ざらない。種別が表に無ければ IMP。
 *
 * 「番号を先に取る」（reserve）は、法務がワンオフで作る文書のため。番号だけを
 * 持つ下書き（template NULL・reserved:true）を作って番号を返し、本文に書き込んで
 * もらってから attachFile でファイルを付けて発行済みにする。
 */

/** 相手から受け取る種類の文書（取込の既定）。当社が出す文書（発注書・検収書・計算書）は含めない。 */
const INBOUND_KIND = /請求書|発注請書|請書|納品書|見積書|領収書|報告書|受領書/;
export function isInboundKind(kind: string | null | undefined): boolean {
  return INBOUND_KIND.test(String(kind ?? ""));
}

export interface ImportInput {
  /** 文書名。相手方から届いた契約書の題名など。 */
  title: string;
  /** 種別。「業務委託契約書」「発注請書」など。ひな形が無いので自由記述。 */
  documentKind?: string | null;
  conditionIds: number[];
  matterId?: number | null;
  agreementId?: number | null;
  /** 受領日・締結日。空なら今日。 */
  receivedOn?: string | null;
  note?: string | null;
  /** 相手方が付けた文書番号の控え（A-072）。引用するとき 当社／相手方／両方 を選べる。 */
  counterpartyDocNo?: string | null;
  /** デイリータスクの依頼。付けると依頼に繋がり、作業の進み具合に数えられる。 */
  requestId?: number | null;
  /**
   * 相手から受け取った文書か（A-074）。送付・受領を追わない。空なら種別から決める
   * （請求書・発注請書・納品書・見積書・領収書・報告書は受け取ったもの）。
   */
  inbound?: boolean | null;
  /**
   * 契約（agreementId）の契約番号をそのまま文書番号にする（作業台で契約を登録して、その契約書を一緒に
   * 上げるとき）。契約書に書く番号と文書番号を 1 つにする。契約に番号が無いか、その番号の文書が
   * もうあれば、いつもどおり種別の番号を振る。
   */
  useAgreementNo?: boolean;
  /** 文書の役割（終了・清算…。roles.ts の normalizeRoles を通したもの）。 */
  roles?: DocumentRoleInput[];
  file: { filename: string; mimeType: string; data: Buffer };
}

export interface ReserveInput {
  title: string;
  /** 取り込みの種別（業務委託契約書・秘密保持契約書…）。templateKey を渡すときは空でよい。 */
  documentKind: string;
  /**
   * ひな形で番号を取る（発番のみ。全ジャンル）。種別の名前と番号の頭はそのひな形のもの。
   * 本文は作らない（ファイルを取り込むまで「ファイル待ち」）。
   */
  templateKey?: string | null;
  conditionIds: number[];
  matterId?: number | null;
  agreementId?: number | null;
  requestId?: number | null;
  counterpartyDocNo?: string | null;
  /** 文書の役割。解約覚書のために番号を取った、と分かるように番号取りの段階で付けられる。 */
  roles?: DocumentRoleInput[];
}

export interface AttachInput {
  receivedOn?: string | null;
  note?: string | null;
  file: { filename: string; mimeType: string; data: Buffer };
}

export interface ImportResult {
  id: number;
  documentNo: string;
  storageUrl: string;
  conditionIds: number[];
}

/** 受け付けるファイルの種類。実行できるものは受けない。 */
const ALLOWED_MIME = new Set([
  "application/pdf",
  "image/png", "image/jpeg",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
]);

const MAX_BYTES = 25 * 1024 * 1024;

export class DocumentImportService {
  constructor(
    private readonly database: Transactable,
    private readonly drive: DriveStorage | null
  ) {}

  get configured(): boolean {
    return this.drive !== null && typeof this.drive.uploadFile === "function";
  }

  /** ファイルの検査と保存先の確認。取り込みも、後から付けるときも同じ。 */
  private checkFile(file: ImportInput["file"]): Required<Pick<DriveStorage, "uploadFile">> {
    if (!this.drive || typeof this.drive.uploadFile !== "function") {
      throw new DomainError("DB_FORBIDDEN",
        "ファイルの保存先が設定されていません（GOOGLE_DRIVE_FOLDER_ID）。" +
        "設定されるまでは文書を取り込めません");
    }
    const { data, mimeType } = file;
    if (!data?.length) throw new DomainError("VALIDATION", "ファイルが空です");
    if (data.length > MAX_BYTES) {
      throw new DomainError("VALIDATION",
        `ファイルが大きすぎます（${Math.round(data.length / 1024 / 1024)}MB／上限 25MB）`);
    }
    if (!ALLOWED_MIME.has(mimeType)) {
      throw new DomainError("VALIDATION",
        `この形式は取り込めません（${mimeType}）。PDF・Word・Excel・画像のいずれかにしてください`);
    }
    return this.drive as Required<Pick<DriveStorage, "uploadFile">>;
  }

  private static cleanIds(ids: number[]): number[] {
    return [...new Set(ids.map((n) => Math.trunc(n)))].filter((n) => n > 0);
  }

  private async assignNumber(client: Queryable, documentKind: string | null | undefined): Promise<string> {
    const prefix = prefixForKind(documentKind);
    const year = currentYearInTokyo();
    return formatDocumentNumber(prefix, year, await nextSequence(client, prefix, year));
  }

  /** 契約の番号。番号が無いか、その番号の文書がもうあれば null。 */
  private async agreementNumberFree(client: Queryable, agreementId: number): Promise<string | null> {
    const row = (await client.query("SELECT agreement_no FROM agreements WHERE id = $1", [agreementId])).rows[0] as
      { agreement_no: string | null } | undefined;
    if (!row) throw new DomainError("NOT_FOUND", `契約 ${agreementId} が見つかりません`);
    const no = String(row.agreement_no ?? "").trim();
    if (!no) return null;
    const used = await client.query("SELECT 1 FROM documents WHERE document_no = $1", [no]);
    return used.rows[0] ? null : no;
  }

  private async linkRequest(client: Queryable, id: number, requestId: number | null | undefined, actor: string) {
    if (!requestId) return;
    await client.query(
      `INSERT INTO intake_request_links (request_id, target_type, target_id, created_by)
       VALUES ($1, 'document', $2, $3) ON CONFLICT DO NOTHING`, [requestId, id, actor]);
  }

  /**
   * 番号を先に取る。番号だけの下書き（ファイル待ち）を作って番号を返す。
   * 本文に番号を書き込んでから attachFile でファイルを付ける。使わなければ無効にする。
   */
  async reserve(input: ReserveInput, actor: string)
    : Promise<{ id: number; documentNo: string; conditionIds: number[] }> {
    const title = String(input.title ?? "").trim();
    if (!title) throw new DomainError("VALIDATION", "文書名は必須です");
    const templateKey = String(input.templateKey ?? "").trim() || null;
    let documentKind = String(input.documentKind ?? "").trim();
    if (!documentKind && !templateKey) throw new DomainError("VALIDATION", "種別を選んでください");
    const conditionIds = DocumentImportService.cleanIds(input.conditionIds ?? []);
    try {
      return await inTransaction(this.database, async (client) => {
        await this.assertLinkable(client, conditionIds, input.matterId ?? null);
        let documentNo: string;
        if (templateKey) {
          // ひな形の番号の頭で発番する（ひな形で作ったときと同じ帯の番号になる）。
          const t = (await client.query(
            "SELECT label, number_prefix FROM document_templates WHERE template_key = $1", [templateKey])).rows[0] as
            { label: string | null; number_prefix: string | null } | undefined;
          if (!t) throw new DomainError("VALIDATION", `ひな形 ${templateKey} が見つかりません`);
          documentKind = documentKind || String(t.label ?? templateKey);
          const prefix = normalizePrefix(t.number_prefix) ?? prefixForKind(documentKind);
          const year = currentYearInTokyo();
          documentNo = formatDocumentNumber(prefix, year, await nextSequence(client, prefix, year));
        } else {
          documentNo = await this.assignNumber(client, documentKind);
        }
        const inserted = await client.query(
          `INSERT INTO documents
             (document_no, template_version_id, matter_id, agreement_id, status, manual_inputs, counterparty_doc_no)
           VALUES ($1, NULL, $2, $3, 'draft', $4::jsonb, $5)
           RETURNING id`,
          [documentNo, input.matterId ?? null, input.agreementId ?? null,
           JSON.stringify({ title, documentKind, imported: true, reserved: true, reservedBy: actor,
                            ...(templateKey ? { templateKey } : {}) }),
           String(input.counterpartyDocNo ?? "").trim() || null]);
        const id = Number((inserted.rows[0] as { id: number }).id);
        await this.linkConditions(client, id, conditionIds);
        await this.linkRequest(client, id, input.requestId, actor);
        await insertRoles(client, id, input.roles ?? [], actor);
        await recordAudit(client, {
          actor, action: "document.reserve", targetType: "document", targetId: id,
          detail: { documentNo, title, documentKind, templateKey, conditionIds,
                    matterId: input.matterId ?? null, requestId: input.requestId ?? null,
                    roles: (input.roles ?? []).map((r) => r.role) }
        });
        return { id, documentNo, conditionIds };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 取り込んだ文書の名前・種別を直す（ひな形の文書は本文から出るので直せない）。
   * 番号とファイルはそのまま。種別を「発注書」にすると発注書として扱われる（契約には繋がない）。
   */
  async rename(documentId: number, input: { title?: string | null; documentKind?: string | null }, actor: string)
    : Promise<{ title: string | null; documentKind: string | null }> {
    try {
      return await inTransaction(this.database, async (client) => {
        const head = await client.query(
          "SELECT id, document_no, template_version_id, manual_inputs FROM documents WHERE id = $1 FOR UPDATE", [documentId]);
        const row = head.rows[0] as { id: number; document_no: string | null; template_version_id: number | null;
          manual_inputs: Record<string, unknown> | null } | undefined;
        if (!row) throw new DomainError("NOT_FOUND", `文書 ${documentId} が見つかりません`);
        if (row.template_version_id !== null) {
          throw new DomainError("VALIDATION", "ひな形で作った文書の名前は本文から出ます。取り込んだ文書だけ直せます");
        }
        const before = row.manual_inputs ?? {};
        const patch: Record<string, unknown> = {};
        if (input.title !== undefined) {
          const t = String(input.title ?? "").trim();
          if (!t) throw new DomainError("VALIDATION", "文書名を空にはできません");
          patch.title = t;
        }
        if (input.documentKind !== undefined) patch.documentKind = String(input.documentKind ?? "").trim() || null;
        if (Object.keys(patch).length) {
          await client.query("UPDATE documents SET manual_inputs = COALESCE(manual_inputs, '{}'::jsonb) || $2::jsonb WHERE id = $1",
            [documentId, JSON.stringify(patch)]);
          await recordAudit(client, {
            actor, action: "document.rename", targetType: "document", targetId: documentId,
            detail: { documentNo: row.document_no, before: { title: before.title ?? null, documentKind: before.documentKind ?? null }, after: patch }
          });
        }
        const next = { ...before, ...patch };
        return { title: (next.title as string | undefined) ?? null, documentKind: (next.documentKind as string | undefined) ?? null };
      });
    } catch (error) { throw translate(error); }
  }

  /** 先に取った番号の文書にファイルを付けて、発行済みにする。 */
  async attachFile(documentId: number, input: AttachInput, actor: string): Promise<ImportResult> {
    const drive = this.checkFile(input.file);
    const { data, mimeType } = input.file;
    try {
      const head = await this.database.query(
        "SELECT id, document_no, status, template_version_id, manual_inputs FROM documents WHERE id = $1",
        [documentId]);
      const row = head.rows[0] as {
        id: number; document_no: string | null; status: string;
        template_version_id: number | null; manual_inputs: Record<string, unknown> | null;
      } | undefined;
      if (!row) throw new DomainError("NOT_FOUND", `文書 ${documentId} が見つかりません`);
      const inputs = (row.manual_inputs ?? {}) as Record<string, unknown>;
      if (row.template_version_id !== null || inputs.reserved !== true || row.status !== "draft") {
        throw new DomainError("CONFLICT",
          row.status === "issued" && row.template_version_id === null
            ? "この文書にはもうファイルが付いています"
            : "番号を先に取った文書（ファイル待ち）にだけファイルを付けられます");
      }
      const title = String(inputs.title ?? row.document_no ?? "document");
      const filename = `${safeFilename(title)}${extensionFor(mimeType)}`;
      const stored = await drive.uploadFile({ filename, mimeType, data });

      return await inTransaction(this.database, async (client) => {
        const updated = await client.query(
          `UPDATE documents
              SET status = 'issued', storage_url = $2,
                  issued_at = COALESCE($3::date, current_date), issued_by = $4,
                  manual_inputs = manual_inputs || $5::jsonb
            WHERE id = $1 AND status = 'draft'
            RETURNING id, document_no`,
          [documentId, stored.webViewLink, input.receivedOn ?? null, actor,
           JSON.stringify({ reserved: false, note: input.note ?? inputs.note ?? null,
                            filename, mimeType, bytes: data.length })]);
        const r = updated.rows[0] as { id: number; document_no: string } | undefined;
        if (!r) throw new DomainError("CONFLICT", "文書の状態が変わりました。開き直してください");
        const links = await client.query(
          "SELECT condition_id FROM document_conditions WHERE document_id = $1 ORDER BY line_no", [documentId]);
        const conditionIds = (links.rows as Array<{ condition_id: number }>).map((x) => Number(x.condition_id));
        await recordAudit(client, {
          actor, action: "document.import", targetType: "document", targetId: documentId,
          detail: { documentNo: r.document_no, title, reserved: true, conditionIds,
                    filename, mimeType, bytes: data.length, fileId: stored.id }
        });
        return { id: documentId, documentNo: r.document_no, storageUrl: stored.webViewLink, conditionIds };
      });
    } catch (error) { throw translate(error); }
  }

  async import(input: ImportInput, actor: string): Promise<ImportResult> {
    const title = String(input.title ?? "").trim();
    if (!title) throw new DomainError("VALIDATION", "文書名は必須です");
    const drive = this.checkFile(input.file);
    const { data, mimeType } = input.file;
    const conditionIds = DocumentImportService.cleanIds(input.conditionIds);

    try {
      // 役割の台帳が無いのに役割を付けると、ファイルを預けたあとで止まる。預ける前に断る。
      if (input.roles?.length && !(await hasRoleTable(this.database))) {
        throw new DomainError("DB_FORBIDDEN", "役割の台帳がありません。infra/v3/269_document_roles.sql を先に流してください");
      }
      // 先にファイルを預ける。行を作ってから預けて失敗すると、中身の無い文書が
      // 登録済みとして残る。逆なら、宙に浮くのは Drive のファイル1つで済む。
      const filename = `${safeFilename(title)}${extensionFor(mimeType)}`;
      const stored = await drive.uploadFile({ filename, mimeType, data });

      return await inTransaction(this.database, async (client) => {
        await this.assertLinkable(client, conditionIds, input.matterId ?? null);
        const documentNo = (input.useAgreementNo && input.agreementId
          ? await this.agreementNumberFree(client, input.agreementId) : null)
          ?? await this.assignNumber(client, input.documentKind);

        const inserted = await client.query(
          `INSERT INTO documents
             (document_no, template_version_id, matter_id, agreement_id, status,
              manual_inputs, storage_url, issued_at, issued_by, counterparty_doc_no, inbound)
           VALUES ($1, NULL, $2, $3, 'issued', $4::jsonb, $5,
                   COALESCE($6::date, current_date), $7, $8, $9)
           RETURNING id`,
          [documentNo, input.matterId ?? null, input.agreementId ?? null,
           JSON.stringify({
             title, documentKind: input.documentKind ?? null,
             note: input.note ?? null, filename, mimeType, bytes: data.length,
             imported: true
           }),
           stored.webViewLink, input.receivedOn ?? null, actor,
           String(input.counterpartyDocNo ?? "").trim() || null,
           input.inbound ?? isInboundKind(input.documentKind)]);
        const id = Number((inserted.rows[0] as { id: number }).id);

        await this.linkConditions(client, id, conditionIds);
        await this.linkRequest(client, id, input.requestId, actor);
        await insertRoles(client, id, input.roles ?? [], actor);

        await recordAudit(client, {
          actor, action: "document.import", targetType: "document", targetId: id,
          detail: { documentNo, title, documentKind: input.documentKind ?? null,
                    conditionIds, matterId: input.matterId ?? null,
                    filename, mimeType, bytes: data.length, fileId: stored.id,
                    roles: (input.roles ?? []).map((r) => r.role) }
        });

        return { id, documentNo, storageUrl: stored.webViewLink, conditionIds };
      });
    } catch (error) { throw translate(error); }
  }

  private async linkConditions(client: Queryable, id: number, conditionIds: number[]) {
    for (const [index, conditionId] of conditionIds.entries()) {
      await client.query(
        `INSERT INTO document_conditions (document_id, condition_id, line_no)
         VALUES ($1, $2, $3) ON CONFLICT (document_id, condition_id) DO NOTHING`,
        [id, conditionId, index + 1]);
    }
  }

  /** 繋ぎ先が実在するか。存在しない条件に繋ぐと、あとから辿れない文書になる。 */
  private async assertLinkable(
    client: Queryable, conditionIds: number[], matterId: number | null
  ) {
    if (conditionIds.length) {
      const found = await client.query(
        "SELECT id FROM conditions WHERE id = ANY($1::bigint[])", [conditionIds]);
      if (found.rows.length !== conditionIds.length) {
        throw new DomainError("NOT_FOUND", "存在しない条件が指定されています");
      }
    }
    if (matterId) {
      const m = await client.query("SELECT id FROM matters WHERE id = $1", [matterId]);
      if (!m.rows[0]) throw new DomainError("NOT_FOUND", `案件 ${matterId} が見つかりません`);
    }
  }
}

function extensionFor(mimeType: string): string {
  return ({
    "application/pdf": ".pdf",
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "application/msword": ".doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.ms-excel": ".xls",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx"
  } as Record<string, string>)[mimeType] ?? "";
}
