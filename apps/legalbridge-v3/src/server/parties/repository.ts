import type { Transactable } from "../core/db.js";
import { str } from "../core/db.js";
import { translate } from "../core/errors.js";
import { residencyOf } from "./write-service.js";

export interface PartySummary {
  id: number; partyCode: string | null; name: string; kind: "corporate" | "individual";
  aliases: string[]; withholding: boolean; status: string; mergedIntoId: number | null;
}

export interface PartyDetail extends PartySummary {
  /** 非居住者と租税条約（A-057）。 */
  residency: "resident" | "non_resident"; residenceCountry: string | null;
  treatyRatePct: number | null; treatyDocsReceivedOn: string | null; treatyNote: string | null;
  nameKana: string | null; invoiceNo: string | null; corporateNo: string | null;
  /** 書類の頭書き・宛先に出る連絡先。 */
  address: string | null; phone: string | null; email: string | null;
  /** 代表者（法人）。宛名・署名欄で出す・出さないを選ぶ。個人は null。 */
  representativeTitle: string | null; representativeName: string | null;
  /** 連絡先は 1 行 = 1 人。roles は 主担当(primary)/署名者(signer)/請求先(billing) の印。 */
  contacts: Array<{ id: number; roles: string[]; role: string; name: string | null; email: string | null; phone: string | null; department: string | null }>;
  /** 参照している実体の数。名寄せの影響範囲を見るのに使う。 */
  references: { conditions: number; payments: number; documents: number; matters: number; conditionsViaMerge?: number };
  /** 口座は権限が無ければ null。表ごと GRANT していないので普通は null。 */
  bankAccount: { bankName: string | null; branchName: string | null; accountType: string | null } | null;
}

const mapSummary = (row: Record<string, any>): PartySummary => ({
  id: Number(row.id),
  partyCode: str(row.party_code),
  name: String(row.name ?? ""),
  kind: row.kind as "corporate" | "individual",
  aliases: (row.aliases as string[] | null) ?? [],
  withholding: row.withholding === true,
  status: String(row.status),
  mergedIntoId: row.merged_into_id === null || row.merged_into_id === undefined
    ? null : Number(row.merged_into_id)
});

export class PartyRepository {
  constructor(private readonly database: Transactable) {}

  async list(keyword = "", limit = 200): Promise<PartySummary[]> {
    try {
      const r = await this.database.query(
        `SELECT id, party_code, name, kind, aliases, withholding, status, merged_into_id
           FROM parties
          WHERE ($1 = '' OR name ILIKE '%' || $1 || '%'
                 OR COALESCE(party_code,'') ILIKE '%' || $1 || '%'
                 OR COALESCE(name_kana,'') ILIKE '%' || $1 || '%'
                 OR EXISTS (SELECT 1 FROM unnest(aliases) a WHERE a ILIKE '%' || $1 || '%'))
          ORDER BY status, party_code NULLS LAST, id
          LIMIT $2`,
        [keyword.trim(), Math.min(Math.max(limit, 1), 500)]);
      return r.rows.map(mapSummary);
    } catch (error) { throw translate(error); }
  }

  async find(id: number): Promise<PartyDetail | null> {
    try {
      const head = await this.database.query(
        `SELECT id, party_code, name, name_kana, kind, aliases, withholding, status,
                merged_into_id, invoice_no, corporate_no, address, phone, email,
                representative_title, representative_name,
                residency, residence_country, treaty_rate_pct, treaty_docs_received_on, treaty_note
           FROM parties WHERE id = $1`, [id]);
      const row = head.rows[0] as Record<string, any> | undefined;
      if (!row) return null;

      const [contacts, refs, bank] = await Promise.all([
        this.database.query(
          "SELECT id, role, roles, name, email, phone, department FROM party_contacts WHERE party_id = $1 ORDER BY id", [id]),
        this.database.query(
          // 統合では参照を付け替えない（統合元を指したまま、統合先を辿って読む）。なので件数は、この相手先を直接指すものに、
          // ここへ統合された相手先を指すものを足して数える。直接の分だけ数えると、統合先に条件が移っていないように見えた。
          // via_merge は、そのうち統合元を指している分（統合先の画面に「統合元から」と出す）。
          `SELECT (SELECT count(*)::int FROM conditions WHERE counterparty_id = $1 OR counterparty_id IN (SELECT party_id FROM v_party_resolved WHERE resolved_id = $1)) AS conditions,
                  (SELECT count(*)::int FROM payments   WHERE party_id = $1 OR party_id IN (SELECT party_id FROM v_party_resolved WHERE resolved_id = $1))               AS payments,
                  (SELECT count(*)::int FROM agreements WHERE counterparty_id = $1 OR counterparty_id IN (SELECT party_id FROM v_party_resolved WHERE resolved_id = $1)) AS agreements,
                  (SELECT count(*)::int FROM matters    WHERE counterparty_id = $1 OR counterparty_id IN (SELECT party_id FROM v_party_resolved WHERE resolved_id = $1)) AS matters,
                  (SELECT count(*)::int FROM conditions WHERE counterparty_id <> $1 AND counterparty_id IN (SELECT party_id FROM v_party_resolved WHERE resolved_id = $1)) AS via_merge`, [id]),
        // 口座は表ごと GRANT していないので、権限不足はそのまま null にする。
        this.database.query(
          "SELECT bank_name, branch_name, account_type FROM party_bank_accounts WHERE party_id = $1", [id])
          .catch(() => ({ rows: [] as Array<Record<string, unknown>>, rowCount: 0 }))
      ]);
      const counts = refs.rows[0] as Record<string, number>;
      const bankRow = bank.rows[0] as Record<string, any> | undefined;

      return {
        ...mapSummary(row),
        ...residencyOf(row),
        nameKana: str(row.name_kana),
        invoiceNo: str(row.invoice_no),
        corporateNo: str(row.corporate_no),
        // 書類の頭書き・宛先に出る。読めないと、欠けているのかどうかも分からない。
        address: str(row.address),
        phone: str(row.phone),
        email: str(row.email),
        // 代表者（法人）。宛名・署名欄に出す。
        representativeTitle: str(row.representative_title),
        representativeName: str(row.representative_name),
        // 連絡先は 1 行 = 1 人。役割は印（roles）。role は互換のため先頭の印。
        contacts: contacts.rows.map((c: Record<string, any>) => ({
          id: Number(c.id),
          roles: (Array.isArray(c.roles) ? c.roles : []).map(String),
          role: str(c.role) ?? (Array.isArray(c.roles) && c.roles[0] ? String(c.roles[0]) : ""),
          name: str(c.name), email: str(c.email),
          phone: str(c.phone), department: str(c.department)
        })),
        references: {
          conditions: Number(counts.conditions ?? 0),
          payments: Number(counts.payments ?? 0),
          documents: Number(counts.agreements ?? 0),
          matters: Number(counts.matters ?? 0),
          conditionsViaMerge: Number(counts.via_merge ?? 0)
        },
        bankAccount: bankRow
          ? { bankName: str(bankRow.bank_name), branchName: str(bankRow.branch_name), accountType: str(bankRow.account_type) }
          : null
      };
    } catch (error) { throw translate(error); }
  }

  /**
   * 口座の全項目。取引先の詳細（誰でも見られる）には口座番号も名義も出さない
   * ので、直すときだけこちらを引く。呼び出し側で admin/legal に絞ってある。
   */
  async bankAccount(partyId: number) {
    try {
      // jsonb で読む。海外の列（A-051）がまだ無くても失敗しない。
      const r = await this.database.query(
        "SELECT to_jsonb(b) AS row FROM party_bank_accounts b WHERE b.party_id = $1", [partyId]);
      const row = (r.rows[0] as { row?: Record<string, any> } | undefined)?.row;
      // 海外の項目を画面に出してよいか（列があるか）。無ければ国内の5項目だけ直せる。
      const cols = await this.database.query(
        `SELECT count(*)::int AS n FROM information_schema.columns
          WHERE table_name = 'party_bank_accounts' AND column_name = 'swift_bic'
            AND table_schema = ANY (current_schemas(false))`);
      const overseasReady = Number((cols.rows[0] as { n?: number } | undefined)?.n ?? 0) > 0;
      return {
        bankName: str(row?.bank_name), branchName: str(row?.branch_name),
        accountType: str(row?.account_type), accountNumber: str(row?.account_number),
        accountHolderKana: str(row?.account_holder_kana),
        accountScope: str(row?.account_scope) ?? "domestic",
        accountHolderName: str(row?.account_holder_name),
        swiftBic: str(row?.swift_bic), iban: str(row?.iban),
        routingNumber: str(row?.routing_number), bankCountry: str(row?.bank_country),
        bankAddress: str(row?.bank_address), currency: str(row?.currency),
        intermediaryBankSwift: str(row?.intermediary_bank_swift),
        intermediaryBankName: str(row?.intermediary_bank_name),
        overseasReady,
        exists: Boolean(row)
      };
    } catch (error) { throw translate(error); }
  }

  async staff(limit = 200) {
    try {
      const r = await this.database.query(
        `SELECT id, staff_code, name, email, department, phone, status, name_en, department_en, slack_user_id FROM staff
          ORDER BY status, department NULLS LAST, name LIMIT $1`,
        [Math.min(Math.max(limit, 1), 500)]);
      return r.rows.map((s: Record<string, any>) => ({
        id: Number(s.id), staffCode: str(s.staff_code), name: String(s.name),
        email: str(s.email), department: str(s.department),
        // 検収書・発注書は STAFF_PHONE も差す。一覧で欠けが見えないと直せない。
        phone: str(s.phone), status: String(s.status),
        // 英語表記（A-049）。海外版の発注書の From に出る。
        nameEn: str(s.name_en), departmentEn: str(s.department_en),
        // Slack のメンバー ID。案件から Slack で送るときの宛先・依頼者の名寄せに使う。
        slackUserId: str(s.slack_user_id)
      }));
    } catch (error) { throw translate(error); }
  }
}
