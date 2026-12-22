import type { Transactable } from "../core/db.js";
import { recordAudit } from "../core/audit.js";
import { spreadsheetIdOf, type SheetValuesWriter } from "./google-sheets.js";
import { LICENSE_LEDGER_KEY, parseLicenseLedgerSettings, standardRows } from "./license-ledger.js";
import { termHistory, type TermEvent } from "../agreements/term-history.js";

/**
 * 作成ツール（GAS）が起票のときに選ぶ一覧を、アプリの台帳からスプレッドシートに書き出す。
 *
 * 売買基本契約・業務委託の発注書・ライセンス契約の各ツールが、同じ一覧を読む（プルダウンの元）。
 * 事業部は相手先・契約・作品を名前で打たずに選ぶので、取り込みのとき「相手先が決まらない」が起きにくい。
 * ツールは選んだ行の ID（取引先ID・契約番号・条件番号・作品ID）を台帳に残し、取り込みはその ID で当てる。
 *
 *   取引先 … 契約書の頭書きと送信先に要るものだけ（名称・住所・代表者・メール・登録番号）。振込先は出さない
 *   契約   … 有効な契約（下書き・交渉中・締結済）。延長・解除・再許諾先の追加で元の契約を選ぶ
 *   条件   … ライセンスの条件明細（有効・予定）。条件を変える延長で選ぶ
 *   作品   … 作品の台帳
 * シートは丸ごと入れ替える（アプリが正。シートを手で直しても次の書き出しで戻る）。
 */

export const GAS_DIRECTORY_KEY = "gas_directory";

export interface GasDirectorySettings { enabled: boolean; spreadsheetId: string; includeIndividuals: boolean }
export const DEFAULT_GAS_DIRECTORY: GasDirectorySettings = { enabled: false, spreadsheetId: "", includeIndividuals: true };

export function parseGasDirectorySettings(input: unknown): { value: GasDirectorySettings; errors: string[] } {
  const src = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const sheet = spreadsheetIdOf(src.spreadsheetId);
  const errors: string[] = sheet.error ? [sheet.error] : [];
  const enabled = typeof src.enabled === "boolean" ? src.enabled : DEFAULT_GAS_DIRECTORY.enabled;
  if (enabled && !sheet.id) errors.push("書き出すならスプレッドシートの ID（または URL）を入れてください");
  const includeIndividuals = typeof src.includeIndividuals === "boolean" ? src.includeIndividuals : DEFAULT_GAS_DIRECTORY.includeIndividuals;
  return { value: { enabled, spreadsheetId: sheet.id, includeIndividuals }, errors };
}

/** シートの名前と見出し（GAS の Config.gs の DIRECTORY と同じ。変えるときは両方）。 */
export const DIRECTORY_SHEETS = {
  parties: { title: "取引先", header: ["取引先ID", "取引先コード", "名称", "区分", "住所", "代表者の肩書", "代表者", "メール", "担当者", "担当者の部署",
                                       "インボイス登録番号", "有効な基本契約",
                                       // 右端に足す（作成ツールは見出しの名前で読む）。企画の発注書ツールが取引先のシートへ取り込む
                                       "別名", "源泉徴収"] },
  agreements: { title: "契約", header: ["契約番号", "件名", "取引先ID", "取引先", "種別", "事業", "向き", "状態", "開始日", "満了日",
                                        "自動更新", "更新拒絶の通知期限（か月前）", "基本契約の番号"] },
  conditions: { title: "条件", header: ["条件番号", "契約番号", "取引先ID", "取引先", "作品ID", "作品", "名称", "算定方式", "料率（%）", "単価（円）",
                                        "最低保証（円）", "前払保証（円）", "開始日", "終了日", "状態", "利用区分", "再許諾", "事前承諾"] },
  works: { title: "作品", header: ["作品ID", "作品コード", "作品名", "状態"] },
  info: { title: "書き出し情報", header: ["項目", "値"] }
} as const;

type Row = Record<string, any>;
const d = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ? String(v).slice(0, 10) : "");
const s = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const KIND: Record<string, string> = { master: "基本契約", individual: "個別契約", supplement: "個別契約", standalone: "単発", amendment: "変更・覚書" };
const STATUS: Record<string, string> = { draft: "下書き", negotiating: "交渉中", executed: "締結済" };
const PRICING: Record<string, string> = { fixed: "定額", unit_rate: "数量×単価", revenue_rate: "売上×料率", subscription: "定期", none: "なし" };
const USAGE: Record<string, string> = { in_house: "自社製造・自社販売", sublicense: "再許諾", oem: "自社製造・他社販売（OEM）" };

export interface GasDirectoryReport {
  ran: boolean;
  reason?: string;
  preview: boolean;
  counts: { parties: number; agreements: number; conditions: number; works: number };
  exportedAt?: string;
  /** 手元の写しから書き出すときの注意（データの時点）。 */
  note?: string;
}

export class GasDirectoryExport {
  constructor(private readonly database: Transactable, private readonly writer: SheetValuesWriter,
              private readonly now: () => Date = () => new Date(),
              /** 手元の写しの DB につないでいるときの、データの時点（ローカル版）。本番は null。 */
              private readonly dataStamp: () => string | null = () => null) {}

  /** 書き出す中身（見出しを含む）。 */
  async build(settings: GasDirectorySettings): Promise<Record<keyof typeof DIRECTORY_SHEETS, unknown[][]>> {
    const parties = (await this.database.query(
      `SELECT p.id, p.party_code, p.name, p.kind, p.address, p.representative_title, p.representative_name, p.invoice_no,
              array_to_string(p.aliases, '、') AS aliases, p.withholding,
              COALESCE(sg.email, pr.email, p.email) AS email, COALESCE(sg.name, pr.name) AS contact_name,
              COALESCE(sg.department, pr.department) AS contact_department,
              (SELECT string_agg(a.agreement_no, '、' ORDER BY a.agreement_no) FROM agreements a
                WHERE a.counterparty_id = p.id AND a.kind = 'master' AND a.status = 'executed'
                  AND (a.expires_on IS NULL OR a.expires_on >= CURRENT_DATE OR a.auto_renewal)) AS masters
         FROM parties p
         LEFT JOIN party_contacts sg ON sg.party_id = p.id AND sg.role = 'signer'
         LEFT JOIN party_contacts pr ON pr.party_id = p.id AND pr.role = 'primary'
        WHERE p.status = 'active' AND ($1::boolean OR p.kind = 'corporate')
        ORDER BY p.name, p.id`, [settings.includeIndividuals])).rows as Row[];
    const agreements = (await this.database.query(
      `SELECT a.agreement_no, a.title, a.counterparty_id, p.name AS party_name, a.kind, a.domain, a.direction, a.status,
              a.id, a.executed_on, a.effective_on, a.expires_on, a.auto_renewal, a.renewal_months, a.renewal_stopped_on, a.terminated_on,
              a.renewal_notice_months, m.agreement_no AS master_no,
              -- 事業が空の古い契約は、ライセンスの条件が載っていればライセンスとして出す（作成ツールはライセンス・ハイブリッド・空を出す）。
              EXISTS (SELECT 1 FROM conditions c LEFT JOIN agreements ca ON ca.id = c.agreement_id
                       WHERE c.kind = 'license' AND c.status IN ('active', 'scheduled') AND (c.agreement_id = a.id OR ca.parent_id = a.id)) AS has_license
         FROM agreements a JOIN parties p ON p.id = a.counterparty_id
         LEFT JOIN agreements m ON m.id = a.parent_id
        WHERE a.agreement_no IS NOT NULL AND a.status IN ('draft', 'negotiating', 'executed')
          AND a.kind IN ('master', 'standalone', 'supplement') AND a.order_document_id IS NULL
          -- ライセンスの台帳から来た延長・条件変更の書面（補助文書）は、対象に選ぶ契約ではないので出さない。
          -- （source_system が空の契約を落とさないよう、IS DISTINCT FROM で比べる）
          AND (a.source_system IS DISTINCT FROM 'gas_license_ledger' OR a.agreement_no ~ '^ARC-GLT-') AND p.status = 'active' AND ($1::boolean OR p.kind = 'corporate')
        ORDER BY a.agreement_no`, [settings.includeIndividuals])).rows as Row[];
    const conditions = (await this.database.query(
      `SELECT c.condition_no, a.agreement_no, c.counterparty_id, p.name AS party_name, c.work_id, w.title AS work_title, c.name,
              c.pricing_model, c.rate_ppm, c.unit_amount, c.mg_amount, c.ag_amount, c.term_start, c.term_end, c.status,
              c.usage_type, c.sublicensable, c.sublicense_consent, c.id, c.auto_renew, c.renew_months, c.renew_stopped_on,
              a.auto_renewal AS a_auto, a.renewal_months AS a_months, a.renewal_stopped_on AS a_stopped, a.terminated_on AS a_terminated
         FROM conditions c JOIN parties p ON p.id = c.counterparty_id
         LEFT JOIN agreements a ON a.id = c.agreement_id LEFT JOIN works w ON w.id = c.work_id
        WHERE c.kind = 'license' AND c.status IN ('active', 'scheduled') AND c.condition_no IS NOT NULL
          AND p.status = 'active' AND ($1::boolean OR p.kind = 'corporate')
        ORDER BY c.condition_no`, [settings.includeIndividuals])).rows as Row[];
    const works = (await this.database.query(
      "SELECT id, work_code, title, status FROM works WHERE status <> 'archived' ORDER BY title, id")).rows as Row[];
    // 満了日・終了日は「いまの終了日」（自動更新・合意による更新・不更新・解除を反映。agreements/term-history.ts）。
    // 当初の終了日のまま出すと、延長したあとの書面に古い満了日が載る。
    const events = new Map<string, TermEvent[]>();
    for (const e of (await this.database.query(
      "SELECT target_type, target_id, kind, on_date, new_end FROM term_events WHERE target_type IN ('agreement', 'condition')")).rows as Row[]) {
      const key = `${e.target_type}:${e.target_id}`;
      events.set(key, [...(events.get(key) ?? []), { kind: e.kind, onDate: d(e.on_date), newEnd: d(e.new_end) || null }]);
    }
    const today = this.now().toISOString().slice(0, 10);
    const dn = (v: unknown) => d(v) || null;
    const agreementEnd = (r: Row) => termHistory({ termStart: dn(r.effective_on) ?? dn(r.executed_on), termEnd: dn(r.expires_on),
      autoRenew: r.auto_renewal === true, renewMonths: r.renewal_months === null ? null : Number(r.renewal_months),
      renewStoppedOn: dn(r.renewal_stopped_on), terminatedOn: dn(r.terminated_on), events: events.get(`agreement:${r.id}`) ?? [] }, today).currentEnd ?? "";
    // 条件は、自分の更新の決まりが無ければ契約の決まりを借りる（agreements/service.ts の termInputForCondition と同じ）。
    const conditionEnd = (r: Row) => {
      const borrow = (r.auto_renew === null || r.auto_renew === undefined) && r.a_auto === true;
      return termHistory({ termStart: dn(r.term_start), termEnd: dn(r.term_end), autoRenew: borrow ? true : (r.auto_renew ?? null),
        renewMonths: borrow ? (r.a_months === null ? null : Number(r.a_months)) : (r.renew_months === null ? null : Number(r.renew_months)),
        renewStoppedOn: dn(r.renew_stopped_on) ?? (borrow ? dn(r.a_stopped) : null), terminatedOn: dn(r.a_terminated),
        events: events.get(`condition:${r.id}`) ?? [] }, today).currentEnd ?? "";
    };
    const S = DIRECTORY_SHEETS;
    return {
      parties: [[...S.parties.header], ...parties.map((r) => [s(r.id), s(r.party_code), s(r.name), r.kind === "individual" ? "個人" : "法人",
        s(r.address), s(r.representative_title), s(r.representative_name), s(r.email), s(r.contact_name), s(r.contact_department),
        s(r.invoice_no), s(r.masters), s(r.aliases), r.withholding ? "する" : "しない"])],
      agreements: [[...S.agreements.header], ...agreements.map((r) => [s(r.agreement_no), s(r.title), s(r.counterparty_id), s(r.party_name),
        KIND[r.kind] ?? s(r.kind), s(r.domain) || (r.has_license ? "license" : ""), r.direction === "in" ? "IN（当社が払う）" : "OUT（当社が受け取る）", STATUS[r.status] ?? s(r.status),
        d(r.effective_on), agreementEnd(r), r.auto_renewal ? "あり" : "なし", s(r.renewal_notice_months), s(r.master_no)])],
      conditions: [[...S.conditions.header], ...conditions.map((r) => [s(r.condition_no), s(r.agreement_no), s(r.counterparty_id), s(r.party_name),
        s(r.work_id), s(r.work_title), s(r.name), PRICING[r.pricing_model] ?? s(r.pricing_model),
        r.rate_ppm === null || r.rate_ppm === undefined ? "" : String(Number(r.rate_ppm) / 10000), s(r.unit_amount), s(r.mg_amount), s(r.ag_amount),
        d(r.term_start), conditionEnd(r), r.status === "scheduled" ? "予定" : "有効", USAGE[r.usage_type] ?? s(r.usage_type),
        // 再許諾の事前承諾：空は「要」として扱う（conditions.sublicense_consent）。
        r.sublicensable === false ? "不可" : "可", r.sublicense_consent === "covered" ? "不要（通知でよい）" : "要（承諾書）"])],
      works: [[...S.works.header], ...works.map((r) => [s(r.id), s(r.work_code), s(r.title), s(r.status)])],
      info: [[...S.info.header]]
    };
  }

  async run(options: { preview?: boolean; actor?: string } = {}): Promise<GasDirectoryReport> {
    const preview = Boolean(options.preview);
    const report: GasDirectoryReport = { ran: true, preview, counts: { parties: 0, agreements: 0, conditions: 0, works: 0 } };
    const stored = await this.database.query("SELECT value FROM settings WHERE key = $1", [GAS_DIRECTORY_KEY]);
    const settings = parseGasDirectorySettings((stored.rows[0] as Row | undefined)?.value ?? {}).value;
    if (!settings.spreadsheetId) return { ...report, ran: false, reason: "一覧のスプレッドシートが設定されていません（設定の「作成ツール（GAS）用の一覧」）" };
    // 定期実行は「毎朝書き出す」のときだけ。画面の「いま書き出す」（actor あり）はいつでも。
    if (!settings.enabled && !preview && !options.actor) return { ...report, ran: false, reason: "書き出しは止めてあります（設定の「作成ツール（GAS）用の一覧」）" };
    // 手元の写し（ローカル版）からは、定期実行では書き出さない：古い写しで、本番が書いた一覧を上書きしないため。
    // 画面の「いま書き出す」は人が時点を見て押すので通し、一覧にも時点を残す。
    const stamp = this.dataStamp();
    if (stamp && !preview && !options.actor) return { ...report, ran: false, reason: `手元の写し（データ ${stamp} 時点）につないでいるので、定期実行では書き出しません` };
    if (stamp) report.note = `手元の写し（データ ${stamp} 時点）から書き出します。本番のあとに取引先・契約を足していると、一覧から消えます`;
    const data = await this.build(settings);
    report.counts = { parties: data.parties.length - 1, agreements: data.agreements.length - 1,
                      conditions: data.conditions.length - 1, works: data.works.length - 1 };
    if (preview) return report;
    const exportedAt = this.now().toISOString();
    data.info.push(["書き出した日時", exportedAt], ...(stamp ? [["元のデータの時点（手元の写し）", stamp]] : []), ["取引先", report.counts.parties], ["契約", report.counts.agreements],
                   ["条件", report.counts.conditions], ["作品", report.counts.works],
                   ...standardRows(parseLicenseLedgerSettings((await this.database.query("SELECT value FROM settings WHERE key = $1", [LICENSE_LEDGER_KEY]))
                     .rows[0]?.value ?? {}).value.standard),
                   ["注意", "このスプレッドシートは LegalBridge が丸ごと入れ替えます。直すときは LegalBridge の台帳を直してください"]);
    try {
      for (const key of Object.keys(DIRECTORY_SHEETS) as Array<keyof typeof DIRECTORY_SHEETS>) {
        await this.writer.replace(settings.spreadsheetId, DIRECTORY_SHEETS[key].title, data[key]);
      }
    } catch (error) { return { ...report, ran: false, reason: (error as Error).message }; }
    await recordAudit(this.database, { actor: options.actor ?? "job:gas-directory-export", action: "gas_directory.export",
                                       targetType: "setting", targetId: null, detail: report.counts });
    return { ...report, exportedAt };
  }
}
