import type { Queryable, Transactable } from "../core/db.js";
import { seriesOptionsFor } from "../conditions/series-options.js";
import { readPubFeeMode } from "./pub-lump.js";
import { dateStr, int, num, str } from "../core/db.js";
import { partRoleOf } from "../core/part-role.js";
import { DomainError, translate } from "../core/errors.js";
import { taxRatePercentFor } from "./legacy-totals.js";
import { DEFAULT_TAX_ROUNDING, taxWithRounding, type TaxRounding } from "../core/rounding.js";
import { agreementDatedTitle, masterAgreementOf } from "./legacy-variables.js";
import { licenseMasterTermYears } from "./license-master-v5.js";
import { CHILD_TITLES_SQL, SOURCE_TITLES_SQL, originalWorkTitle, statementProductName, eventScopeLabel } from "../royalty/product-name.js";
import { rootAgreementJoin } from "../conditions/contracts.js";

/** 条件の取り分（共著。A-068）。条件書の「共同著作」欄と、受取人宛ての条件書の取り分に出す。 */
export interface ContextShare { partyId: number; name: string; partyCode: string | null; sharePpm: number;
  /** 許諾者経由で払う（221）。条件書の備考「分配：… 分は許諾者から」に使う。 */
  viaCounterparty?: boolean }

/**
 * テンプレート変数の供給元になる文脈を、条件・合意・当事者・作品から組み立てる。
 * ここが V2 の form_data に相当する位置だが、値は全部ドメインから来る。
 */
export interface DocumentContextInput {
  conditionIds: number[];
  agreementId?: number | null;
  matterId?: number | null;
  /**
   * デイリータスク（A-064）から作るとき、その元の依頼。案件が無いので、担当者
   * （検収書の【ご連絡先】・検収者）は作業の担当から引く。
   */
  requestId?: number | null;
  /**
   * 当社担当者を人が選んだとき（manual_inputs._ownerStaffId）。案件・作業の担当より優先する。
   * 案件にも作業にも繋がっていない文書や、担当が替わった文書の訂正版の救済。
   */
  ownerStaffId?: number | null;
  /**
   * 共著の取り分（A-068）。計算書の受取人（manual_inputs._payeePartyId）。
   * 条件の相手先ではなくこの人を宛名・口座・源泉の相手にする。
   */
  payeePartyId?: number | null;
  /**
   * 条件も契約も案件も無い文書の相手先（まだ作っていない基本契約の基本契約書を試算するとき）。
   * 契約・案件があればそちらが先。
   */
  partyId?: number | null;
  documentNumber?: string | null;
  issuedOn?: string | null;
  /** 実績。検収書・納品書はここの日付と金額が要る。 */
  eventIds?: number[];
  /** 計算結果。利用許諾料計算書は、発行の時点でこれが要る。 */
  royalty?: Record<string, unknown> | null;
  /** 消費税の端数処理（manual_inputs.tax_rounding。検収書で人が選ぶ）。無ければ切り上げ。 */
  taxRounding?: TaxRounding | null;
  /** 予定の回を読まない（発注台帳の発注書。明細を条件そのもので組む）。 */
  skipSchedules?: boolean;
}

const MINOR: Record<string, number> = { JPY: 1, KRW: 1, VND: 1 };
/** 最小通貨単位から表示用の額へ戻す。 */
export const toMajor = (amount: number | null, currency: string): number | null =>
  amount === null || amount === undefined ? null : amount / (MINOR[currency] ?? 100);

const honorificFor = (kind: string | null) => (kind === "individual" ? "様" : "御中");

/** 担当者（社員）の行を、書類に差す形にする。案件の担当もデイリータスクの担当も同じ形。 */
function staffOf(row: Record<string, any> | undefined) {
  if (!row) return null;
  return {
    name: String(row.name), email: str(row.email),
    department: str(row.department), phone: str(row.staff_row?.phone),
    staffCode: str(row.staff_code),
    // 英語表記（A-049）。列を名指しせず行から読む（当てる前でも落ちない）。
    nameEn: str(row.staff_row?.name_en), departmentEn: str(row.staff_row?.department_en)
  };
}

/** 取引先の列（条件の結合でも相手先だけでも同じ形）→ 書類が使う相手先。 */
function counterpartyOf(row: Record<string, any>) {
  return {
    name: str(row.party_name) ?? "",
    kana: str(row.party_kana),
    kind: str(row.party_kind),
    invoiceNo: str(row.party_invoice_no),
    corporateNo: str(row.party_corporate_no),
    address: str(row.party_row?.address),
    phone: str(row.party_row?.phone),
    email: str(row.party_row?.email),
    /** 代表者（法人）。宛名・署名欄に出す。 */
    representativeTitle: str(row.party_row?.representative_title),
    representativeName: str(row.party_row?.representative_name),
    withholding: row.party_withholding === true,
    // 非居住者と租税条約（A-057）。海外の書類の源泉の欄に税率を出す。
    residency: str(row.party_row?.residency) ?? "resident",
    residenceCountry: str(row.party_row?.residence_country),
    treatyRatePct: row.party_row?.treaty_rate_pct === null || row.party_row?.treaty_rate_pct === undefined
      ? null : Number(row.party_row.treaty_rate_pct),
    treatyDocsReceivedOn: str(row.party_row?.treaty_docs_received_on)?.slice(0, 10) ?? null,
    honorific: honorificFor(str(row.party_kind))
  };
}

/**
 * 受取人が、載せた条件すべての相手先（代表）その人か。そのときは受取人宛ての紙にしない（相手先宛ての紙と同じ）。
 * 条件書の受取人の欄には取り分に入っている人が並ぶので、代表（相手先）も選べてしまう。
 */
export function isCounterpartyOfAll(
  conditions: Array<{ counterpartyId?: number | null }>, payeePartyId: number | null | undefined
): boolean {
  return Boolean(payeePartyId) && conditions.length > 0
    && conditions.every((c) => Number(c.counterpartyId) === Number(payeePartyId));
}

export class DocumentContextRepository {
  constructor(private readonly database: Transactable) {}

  async build(input: DocumentContextInput, client: Queryable = this.database) {
    try {
      const conditions = await this.conditions(client, input.conditionIds, input.issuedOn ?? dateStr(new Date()));
      // 系列の選択（レベニューシェアで初回にイニシャルを差し引くか。251）。差し引かない条件だけ印を付ける。
      const options = await seriesOptionsFor(client, conditions.map((c) => Number(c.id)));
      for (const c of conditions) if (options.get(Number(c.id))?.revenueInitialOffset === false) (c as Record<string, unknown>).revenueInitialOffset = false;
      if (input.conditionIds.length && !conditions.length) {
        throw new DomainError("NOT_FOUND", "指定された条件が見つかりません");
      }
      // 受取人の計算書・条件書（共著の取り分。A-068）。相手先の欄を全部その人に差し替える。
      // 受取人は載せた条件すべての取り分に入っていること（入っていない人に紙を出さない）。
      // ただし受取人が相手先の条件（その人単独の作品）は、取り分が無くても載せてよい（人ごとに 1 枚）。
      let payee: { partyId: number; name: string } | null = null;
      // 受取人に、条件の相手先（代表）その人を選んだときは、受取人宛てにしない。ふつうの相手先宛ての紙になる
      // （料率は全体で書き、取り分は備考に出す）。受取人宛てのままにすると、料率の欄が作品ごとの取り分に
      // なり（作品ごとに番号の条件書では料率が空欄になる）、備考の取り分も出なかった。
      const payeePartyId = isCounterpartyOfAll(conditions, input.payeePartyId) ? null : input.payeePartyId ?? null;
      if (payeePartyId) {
        const found = await this.partyOnly(client, payeePartyId);
        if (!found) throw new DomainError("NOT_FOUND", `受取人 ${payeePartyId} が見つかりません`);
        for (const c of conditions) {
          const label = c.conditionNo ?? `#${c.id}`;
          if (!c.shares.length && c.counterpartyId === payeePartyId) continue;
          if (!c.shares.length) {
            throw new DomainError("VALIDATION", `条件 ${label} には取り分がありません。受取人は条件の相手先です`);
          }
          if (!c.shares.some((s) => s.partyId === payeePartyId)) {
            throw new DomainError("VALIDATION", `受取人は条件 ${label} の取り分にありません`);
          }
          c.counterpartyId = payeePartyId;
          c.counterparty = found.counterparty;
        }
        payee = { partyId: payeePartyId, name: found.counterparty.name };
      }
      // 受取人宛ての文書は、条件の相手先（代表）の契約を継がない。基本契約は人が受取人の
      // ものを選ぶ（選ばなければ基本契約なし）。
      const agreementId = input.agreementId ?? (payeePartyId ? null : conditions[0]?.agreementId ?? null);
      // 案件は文書に指定されていなくても、条件から辿れば分かる。
      // 辿らないと担当者（検収者）と件名が空のままになり、案件を指定して
      // 作ったときだけ埋まる、という不揃いな画面になっていた。
      const matterId = input.matterId ?? await this.matterIdForConditions(client, input.conditionIds);
      // client はトランザクションの接続で渡ってくることがある。1本の接続に
      // 同時に問い合わせられないので、順に読む。
      const agreement = agreementId ? await this.agreement(client, agreementId) : null;
      // 文書に出す「基本契約」。基本契約そのものか、補助文書・解除合意の親の基本契約だけ。
      // 単体契約・文書だけは基本契約として出さない（その取引だけの契約で、準拠契約ではない）。
      const agreementParent = agreement?.parentId && (agreement.kind === "supplement" || agreement.kind === "termination")
        ? await this.agreement(client, agreement.parentId) : null;
      const masterAgreement = masterAgreementOf(agreement, agreementParent);
      const matter = matterId ? await this.matter(client, matterId) : null;
      // 条件の無い文書（基本契約書・NDA を案件や契約から作る）は、相手先を契約か案件から
      // 引く。以前は条件を 1 本選ばないと相手先（Licensor・受託者）の欄が全部空だった。
      // 期間は契約の記録（有効期間・終了日・自動更新）から。
      if (!conditions.length) {
        const partyIdFallback = agreement?.counterpartyId ?? matter?.counterpartyId ?? input.partyId ?? null;
        if (partyIdFallback) {
          const party = await this.partyOnly(client, partyIdFallback);
          if (party) {
            conditions.push({
              ...party,
              id: 0, conditionNo: null, name: matter?.title ?? agreement?.title ?? "", direction: "in", kind: "license",
              currency: "JPY", pricingModel: "none", ratePct: null, unitAmount: null, quantity: null, flatAmount: null,
              mgAmount: null, agAmount: null, flatAmountMinor: 0,
              termStart: agreement?.effectiveOn ?? agreement?.executedOn ?? null,
              termEnd: agreement?.expiresOn ?? null,
              deliveryDue: null, taxCategory: "taxable", paymentTerms: null, contractForm: null, cycle: null,
              exclusivity: null, exclusivityLabel: null, sublicensable: null, statementTiming: null, royaltyBase: null,
              sublicenseConsent: null, autoRenew: agreement ? agreement.autoRenewal : null,
              renewMonths: agreement?.renewalMonths ?? null, renewStoppedOn: null,
              notes: null, spec: null, deliverableOwnership: null, orderNo: null, usageType: null,
              agreementId: agreement?.id ?? null, counterpartyId: partyIdFallback, workId: matter?.workId ?? null, workPartId: null,
              work: { title: null, code: null, part: null, kind: null, copyrightNotice: null, thirdPartyRights: null, publishedOn: null, sourceTitle: null, partType: null },
              scopes: { region: [] as string[], language: [] as string[], media: [] as string[] },
              shares: [] as ContextShare[], distribution: "direct" as "direct" | "representative",
              index: 1, total: 1,
              /** 契約・案件から引いた相手先だけの仮の条件。条件の表には無い。 */
              partyOnly: true
            } as (typeof conditions)[number] & { partyOnly: boolean });
          }
        }
      }
      const company = await this.company(client);
      const events = input.eventIds?.length ? await this.events(client, input.eventIds) : [];
      // 予定明細。発注書の明細表はここから組む（これから何回いくら払うか）。
      const schedules = conditions.length && !input.skipSchedules ? await this.schedules(client, conditions.map((c) => c.id)) : [];
      // 取引先の担当者（署名者・請求先）と、案件の担当スタッフ。
      // 書類の宛名や検収者はここから引ける。
      const partyId = conditions[0]?.counterpartyId ?? null;
      const contacts = partyId ? await this.contacts(client, partyId) : [];
      const bank = partyId ? await this.bank(client, partyId) : null;
      // 担当者：人が選んだもの → 案件の担当 → （案件が無ければ）デイリータスクの作業の担当。
      const owner = input.ownerStaffId ? await this.staffById(client, input.ownerStaffId)
        : matterId ? await this.owner(client, matterId)
        : input.requestId ? await this.ownerOfRequest(client, input.requestId) : null;
      // 同じ条件から出ている他の書類。検収書は親の発注番号を見出しに出す。
      const related = input.conditionIds.length
        ? await this.relatedDocuments(client, input.conditionIds) : [];
      // 過去の発注を整理して取り込んだ台帳の条件なら、もとの発注書の番号（旧発注番号）。検収書・通知書の発注番号に添える。
      const legacyByCondition = input.conditionIds.length ? await this.legacyOrderNos(client, input.conditionIds) : [];
      const legacyOrderNos = [...new Set(legacyByCondition.map((x) => x.no))].sort();
      // 条件ごとの旧発注番号。台帳をまたぐ検収書で、選んだ旧番号をその台帳の行だけに出すため。
      const legacyOrderNosByCondition: Record<string, string[]> = {};
      for (const x of legacyByCondition) (legacyOrderNosByCondition[String(x.conditionId)] ??= []).push(x.no);
      const backlogKey = matterId ? await this.backlogKey(client, matterId) : null;
      // 作品の取得条件。条件書の「構成要素」はここから並ぶ（許諾できる上限を
      // 決めているのは作品の取得条件なので、書類に並ぶのもそれ）。
      const workIds = [...new Set(conditions.map((c) => c.workId).filter((id): id is number => Boolean(id)))];
      const acquisitions = workIds.length ? await this.acquisitions(client, workIds) : [];
      // 成果物を受注者に留保する条件の 作品 × 受注者 に付いている利用許諾条件。
      // 発注書の「利用許諾条件」の表はここから組む（A-048）。作品が条件に無ければ
      // 案件の作品で引く。
      const licenseTerms = await this.licenseTermsFor(client, conditions, matter?.workId ?? null,
                                                      input.issuedOn ?? dateStr(new Date()) ?? "");

      const currency = conditions[0]?.currency ?? "JPY";
      /**
       * 合計。**実績を選んでいればその金額が対象**で、条件の総額ではない。
       * ここが条件の総額だけを見ていたので、実績から出した検収書の消費税が
       * つねに 0 円になっていた（税抜は実績、消費税は条件、という取り合わせ）。
       *
       * 税率は条件の税区分ごと（課税10% / 軽減8% / 非課税0%）。区分をまとめて
       * 10% で掛けると、軽減や非課税の混じった書類が合わなくなる。
       */
      const bases = events.length
        ? events.map((e) => ({
            minor: e.amountMinor,
            taxCategory: (conditions.find((c) => c.id === e.conditionId)
              ?? conditions.find((c) => c.seriesId === e.seriesId))?.taxCategory ?? "taxable"
          }))
        : conditions.map((c) => ({ minor: c.flatAmountMinor ?? 0, taxCategory: c.taxCategory }));
      const exTax = bases.reduce((sum, b) => sum + b.minor, 0);
      // 端数は税区分ごとに丸める（既定は切り上げ。書類で選んだ丸め方があればそれ）。
      // 区分をまたいで足してから丸めると 1円ずれる（V1 の inspectionTaxBreakdown と同じ扱い）。
      const rounding = input.taxRounding ?? DEFAULT_TAX_ROUNDING;
      const byCategory = new Map<string, number>();
      for (const b of bases) {
        byCategory.set(b.taxCategory, (byCategory.get(b.taxCategory) ?? 0) + b.minor);
      }
      let tax = 0;
      for (const [category, minor] of byCategory) {
        tax += taxWithRounding(minor, taxRatePercentFor(category), rounding);
      }
      const taxRate = bases.length
        ? Math.max(...bases.map((b) => taxRatePercentFor(b.taxCategory)))
        : 10;

      return {
        document: {
          number: input.documentNumber ?? null,
          issuedOn: input.issuedOn ?? dateStr(new Date())
        },
        company,
        matter,
        agreement,
        /** 文書に出す基本契約（masterAgreementOf）。無ければ null＝基本契約なし。 */
        masterAgreement,
        conditions,
        /** 単一条件のテンプレートはこちらを使う。 */
        condition: conditions[0] ?? null,
        /** 受取人（共著の取り分）。計算書・条件書をその人宛てに出すとき。 */
        payee,
        events,
        /** 予定明細。発注書・支払通知書の明細はここから組む。 */
        schedules,
        /** 取引先の担当者。role ごとに引ける（primary / signer / billing）。 */
        contacts,
        /** 振込先。支払通知書・請求書はこれが無いと成立しない。 */
        bank,
        /** 案件の担当スタッフ。検収者の既定になりうる。 */
        owner,
        /**
         * 同じ条件から出ている書類。検収書の見出しに出る「発注番号」は
         * この中の発注書から来る。人に打たせるものではない。
         */
        related,
        /** 旧発注番号（過去の発注を取り込んだ台帳が引用している、もとの発注書の番号）。 */
        legacyOrderNos,
        /** 条件（id）ごとの旧発注番号。 */
        legacyOrderNosByCondition,
        /** 案件に繋がっている Backlog 課題のキー。 */
        backlogKey,
        /**
         * この文書の条件が指している作品の取得条件（IN）。
         * 個別利用許諾条件書の「構成要素」の表はここから組む。
         */
        acquisitions,
        /**
         * 受注者帰属の成果物に付く利用許諾条件（作品 × 受注者、決定日時点の版）。
         * 発注書の「利用許諾条件」の表。無ければ空（本文は「別途定める」と出す）。
         */
        licenseTerms,
        /** 実績が1件のときはこちら。検収書はこの日付と金額を使う。 */
        event: events[0] ?? null,
        /** その実績の予定明細。支払期日はここから来る。 */
        schedule: events[0]?.schedule ?? null,
        /** 計算書の金額。試算の結果をそのまま渡す。無ければ null。 */
        royalty: input.royalty ?? null,
        totals: {
          exTax: toMajor(exTax, currency),
          tax: toMajor(tax, currency),
          incTax: toMajor(exTax + tax, currency),
          /** 本文の「消費税(x%)」に差す率。 */
          taxRate,
          currency
        }
      };
    } catch (error) { throw translate(error); }
  }

  /**
   * 実績。検収書の「実納品日」「納品額」はここから来る。
   * これまでコンテキストに入っておらず、実績から検収書を作っても
   * 日付も金額も人が打ち直すことになっていた。
   */
  /**
   * 予定明細。発注書は「これから何回いくら払うか」を書く書類なので、
   * 明細行の出どころはここ以外にない。
   */
  private async schedules(client: Queryable, conditionIds: number[]) {
    const r = await client.query(
      `SELECT s.id, s.condition_id, s.seq, s.trigger_kind, s.planned_amount,
              s.due_on, s.pay_on, s.label, s.contract_form, s.service_from, s.service_to,
              c.currency
         FROM condition_schedules s JOIN conditions c ON c.id = s.condition_id
        WHERE s.condition_id = ANY($1::bigint[])
        ORDER BY s.condition_id, s.seq`, [conditionIds]);
    return (r.rows as Array<Record<string, any>>).map((row) => {
      const currency = String(row.currency ?? "JPY");
      return {
        id: Number(row.id),
        conditionId: Number(row.condition_id),
        seq: Number(row.seq),
        triggerKind: String(row.trigger_kind),
        plannedAmount: toMajor(int(row.planned_amount), currency),
        dueOn: dateStr(row.due_on),
        payOn: dateStr(row.pay_on),
        label: str(row.label),
        contractForm: str(row.contract_form),
        serviceFrom: dateStr(row.service_from),
        serviceTo: dateStr(row.service_to),
        currency
      };
    });
  }

  /**
   * 取引先の担当者。1 行 = 1 人で役割は印（A-032）。本文は役割で引くので、
   * 役割ごとに 1 件に開いて返す（同じ人が 2 つの役割なら 2 件）。
   * 個人は本人が窓口：役割の人がいなければ本人の氏名・メール・電話に落とす。
   */
  private async contacts(client: Queryable, partyId: number) {
    const r = await client.query(
      `SELECT roles, role, name, email, phone, department FROM party_contacts
        WHERE party_id = $1 ORDER BY id`, [partyId]);
    const out: Array<{ role: string; name: string | null; email: string | null; phone: string | null; department: string | null }> = [];
    for (const row of r.rows as Array<Record<string, any>>) {
      const roles: string[] = Array.isArray(row.roles) && row.roles.length ? row.roles.map(String)
        : row.role ? [String(row.role)] : [];
      for (const role of roles) {
        if (out.some((x) => x.role === role)) continue;
        out.push({ role, name: str(row.name), email: str(row.email), phone: str(row.phone), department: str(row.department) });
      }
    }
    const p = await client.query(
      `SELECT kind, name, email, phone, to_jsonb(p)->>'representative_name' AS rep_name,
              to_jsonb(p)->>'representative_title' AS rep_title FROM parties p WHERE id = $1`, [partyId]);
    const party = p.rows[0] as Record<string, any> | undefined;
    if (party && String(party.kind) === "individual") {
      for (const role of ["primary", "signer", "billing"]) {
        if (out.some((x) => x.role === role)) continue;
        out.push({ role, name: str(party.name), email: str(party.email), phone: str(party.phone), department: null });
      }
    } else if (party && !out.some((x) => x.role === "primary") && str(party.rep_name)) {
      // 主担当のいない法人は代表者が窓口（条件書の甲の通知先）。部署の位置に肩書を置く。
      out.push({ role: "primary", name: str(party.rep_name), email: str(party.email), phone: str(party.phone),
                 department: str(party.rep_title) });
    } else if (party && !out.length && (str(party.email) || str(party.phone))) {
      // 代表者も連絡先も無い法人（や種別の無い取引先）は、取引先のメール・電話を窓口にする。
      // 氏名は入れない（代表者名に会社名が落ちるので）。
      out.push({ role: "primary", name: null, email: str(party.email), phone: str(party.phone), department: null });
    }
    return out;
  }

  /**
   * 振込先。読み取りだけ許可してある（003_grants）。
   * 権限が無い環境でも書類の作成そのものは止めないよう、失敗は握って null を返す。
   */
  private async bank(client: Queryable, partyId: number) {
    let row: Record<string, any> | undefined;
    try {
      // 行を jsonb で読む。海外の列（A-051）がまだ無いデータベースでも失敗せず、
      // 無い列は空として扱える（トランザクションの接続で渡ってくることがあり、
      // 失敗して読み直す形にはできない）。
      const r = await client.query(
        "SELECT to_jsonb(b) AS row FROM party_bank_accounts b WHERE b.party_id = $1", [partyId]);
      row = (r.rows[0] as { row?: Record<string, any> } | undefined)?.row;
    } catch {
      // 口座表への権限が無い環境（閉じたまま運用する場合）。書類は作れる。
      return null;
    }
    if (!row) return null;
    const bank = {
      bankName: str(row.bank_name), branchName: str(row.branch_name),
      accountType: str(row.account_type), accountNumber: str(row.account_number),
      holderKana: str(row.account_holder_kana),
      scope: str(row.account_scope) ?? "domestic",
      holderName: str(row.account_holder_name),
      swiftBic: str(row.swift_bic), iban: str(row.iban), routingNumber: str(row.routing_number),
      country: str(row.bank_country), address: str(row.bank_address), currency: str(row.currency),
      intermediarySwift: str(row.intermediary_bank_swift),
      intermediaryName: str(row.intermediary_bank_name)
    };
    // 口座種別しか入っていない行は口座ではない（V1 のフォームの初期値
    // 「普通」だけが保存されたもの。移行時点で98件あった）。
    // 種別だけを書類に出すと、振込先があるように見えてしまう。
    const payable = bank.bankName ?? bank.accountNumber ?? bank.holderKana ?? bank.branchName
      ?? bank.iban ?? bank.swiftBic ?? bank.holderName;
    return payable === null || payable === undefined ? null : bank;
  }

  /**
   * 条件から案件を辿る。参照は案件 → 条件の向きしか無いので反転して読む。
   * 複数に繋がっているときはいちばん古い案件（元の取引）を使う。
   */
  private async matterIdForConditions(client: Queryable, conditionIds: number[]) {
    if (!conditionIds.length) return null;
    const r = await client.query(
      `SELECT ml.matter_id
         FROM matter_links ml
        WHERE ml.target_type = 'condition'
          AND ml.target_ref = ANY($1::text[])
        ORDER BY ml.matter_id
        LIMIT 1`, [conditionIds.map((id) => String(id))]);
    const row = r.rows[0] as { matter_id: number } | undefined;
    return row ? Number(row.matter_id) : null;
  }

  /**
   * 同じ条件から出ている書類。種別ごとに新しいものを1件。
   * 検収書が「どの発注に対する検収か」を書けるのは、これが読めるときだけ。
   */
  /**
   * 同じ条件から出ている書類。条件ごと・ひな形ごとに最新の1件。
   * 検収書は条件をまたいで1枚にできるので、行ごとにその条件の発注番号を
   * 出せるよう、どの条件の書類かを持たせる。
   */
  /**
   * その条件から出した文書（発注書など）。検収書の行の発注番号はここから引く。
   *
   * 条件を改訂すると新しい id になるが、発注書は旧版の id に繋がったまま残る。
   * 今の版の id だけで探すと、改訂した条件の検収書で発注番号が空になる
   * （実績と同じ壊れ方）。系列（改訂の全版）で探し、結果は頼まれた id に付ける。
   */
  private async relatedDocuments(client: Queryable, conditionIds: number[]) {
    const r = await client.query(
      `WITH wanted AS (
         SELECT y.id, COALESCE(y.series_id, y.id) AS series
           FROM conditions y WHERE y.id = ANY($1::bigint[])
       )
       SELECT DISTINCT ON (w.id, k.template_key)
              d.id, d.document_no, d.issued_at, k.template_key, w.id AS condition_id
         FROM wanted w
         JOIN conditions x ON COALESCE(x.series_id, x.id) = w.series
         JOIN document_conditions dc ON dc.condition_id = x.id
         JOIN documents d ON d.id = dc.document_id
         LEFT JOIN document_template_versions tv ON tv.id = d.template_version_id
         LEFT JOIN document_templates t ON t.id = tv.template_id
         -- 取り込んだ文書はひな形を持たない。種類が発注書なら発注書として扱う
         -- （検収書の発注番号が、取り込んだ発注書でも埋まるように）。
         CROSS JOIN LATERAL (SELECT COALESCE(t.template_key,
                               CASE WHEN d.manual_inputs->>'documentKind' LIKE '%発注%'
                                    THEN 'purchase_order' END) AS template_key) k
        WHERE d.status = 'issued' AND k.template_key IS NOT NULL
        ORDER BY w.id, k.template_key, d.id DESC`, [conditionIds]);
    return (r.rows as Array<Record<string, any>>).map((row) => ({
      id: Number(row.id),
      conditionId: Number(row.condition_id),
      documentNo: str(row.document_no),
      templateKey: str(row.template_key),
      issuedAt: row.issued_at ? new Date(String(row.issued_at)).toISOString() : null
    }));
  }

  /**
   * 旧発注番号。条件（系列のどの版でも）が載っている発注台帳が、もとの発注書を引用していればその番号
   * （orders.supersedes_document_no。過去の発注を整理して取り込んだ台帳・既存の発注書から起こした台帳）。
   * 台帳に旧文書を結んでいなくても、条件がもとの単体契約（以前の発注書を契約として登録したもの）に載っていて、
   * その番号が台帳の発注番号と違えば、その番号を旧番号として扱う（台帳から発注書を出し直しても、もとの番号が紙から消えない）。
   */
  private async legacyOrderNos(client: Queryable, conditionIds: number[]): Promise<Array<{ conditionId: number; no: string }>> {
    const r = await client.query(
      `SELECT DISTINCT w.id AS condition_id, COALESCE(o.supersedes_document_no, pd.document_no) AS legacy_no
         FROM conditions w
         JOIN conditions x ON COALESCE(x.series_id, x.id) = COALESCE(w.series_id, w.id)
         JOIN order_lines ol ON ol.condition_id = x.id
         JOIN orders o ON o.id = ol.order_id AND o.state <> 'void'
         LEFT JOIN documents pd ON pd.id = o.supersedes_document_id
        WHERE w.id = ANY($1::bigint[]) AND COALESCE(o.supersedes_document_no, pd.document_no) IS NOT NULL
       UNION
       SELECT DISTINCT w.id AS condition_id, a.agreement_no AS legacy_no
         FROM conditions w
         JOIN conditions x ON COALESCE(x.series_id, x.id) = COALESCE(w.series_id, w.id)
         JOIN order_lines ol ON ol.condition_id = x.id
         JOIN orders o ON o.id = ol.order_id AND o.state <> 'void'
         JOIN agreements a ON a.id = w.agreement_id
        WHERE w.id = ANY($1::bigint[])
          AND o.supersedes_document_no IS NULL AND o.supersedes_document_id IS NULL
          AND COALESCE(a.kind, 'master') IN ('standalone', 'document') AND a.agreement_no IS NOT NULL
          AND COALESCE(a.status, '') NOT IN ('void', 'superseded')
          AND a.agreement_no <> o.order_no AND a.agreement_no NOT LIKE o.order_no || '-%'
        ORDER BY 2`, [conditionIds]);
    return (r.rows as Array<Record<string, any>>).map((x) => ({ conditionId: Number(x.condition_id), no: String(x.legacy_no ?? "").trim() }))
      .filter((x) => x.no);
  }

  /** 案件に繋がっている Backlog 課題。書類の見出しに出るものがある。 */
  private async backlogKey(client: Queryable, matterId: number) {
    const r = await client.query(
      `SELECT target_ref FROM matter_links
        WHERE matter_id = $1 AND target_type = 'backlog_issue'
        ORDER BY id LIMIT 1`, [matterId]);
    return str((r.rows[0] as { target_ref?: string } | undefined)?.target_ref);
  }

  /** 案件の担当者。検収書の「検収者」はたいていこの人。 */
  private async owner(client: Queryable, matterId: number) {
    const r = await client.query(
      `SELECT s.name, s.email, s.department, s.staff_code, to_jsonb(s) AS staff_row
         FROM matters m JOIN staff s ON s.id = m.owner_staff_id
        WHERE m.id = $1`, [matterId]);
    return staffOf(r.rows[0] as Record<string, any> | undefined);
  }

  /** 人が選んだ担当者。案件の担当と同じ形で返す。 */
  private async staffById(client: Queryable, staffId: number) {
    const r = await client.query(
      `SELECT s.name, s.email, s.department, s.staff_code, to_jsonb(s) AS staff_row
         FROM staff s WHERE s.id = $1`, [staffId]);
    return staffOf(r.rows[0] as Record<string, any> | undefined);
  }

  /** デイリータスクの担当者（依頼から起こした作業の担当）。案件の担当と同じ形で返す。 */
  private async ownerOfRequest(client: Queryable, requestId: number) {
    const r = await client.query(
      `SELECT s.name, s.email, s.department, s.staff_code, to_jsonb(s) AS staff_row
         FROM matters m
         JOIN tasks t ON t.matter_id = m.id AND t.task_type = 'request'
         JOIN staff s ON s.id = t.assignee_staff_id
        WHERE m.origin_request_id = $1
        ORDER BY t.id LIMIT 1`, [requestId]);
    return staffOf(r.rows[0] as Record<string, any> | undefined);
  }

  private async events(client: Queryable, ids: number[]) {
    // 行の並び（247 の periodic_line_settings）は、表がまだ無い環境では使わない（文書が作れなくならないように）。
    const sorted = await hasPeriodicSettings(client);
    const r = await client.query(
      `SELECT e.id, e.condition_id, COALESCE(c.series_id, c.id) AS series_id, e.schedule_id, e.event_type, e.occurred_on, e.period, e.quantity,
              e.gross_amount, e.deductions, e.amount, e.note,
              e.unit_amount AS event_unit_amount, e.rate_ppm AS event_rate_ppm,
              e.deliverable, e.inspected_on, e.inspector_dept, e.inspector_name,
              e.contract_form, e.service_from, e.service_to, e.hours, e.report_received_on,
              e.expected_amount, e.variance_note,
              e.usage_type, e.out_condition_id, e.scope_languages, e.scope_regions, to_jsonb(e) ->> 'edition_label' AS edition_label,
              to_jsonb(e) ->> 'pay_due_on' AS pay_due_on,
              oc.condition_no AS out_condition_no, oc.name AS out_condition_name,
              oa.agreement_no AS out_agreement_no,
              op.name AS out_party_name, ow.title AS out_work_title,
              w.title AS in_work_title, w.kind AS in_work_kind, c.usage_type AS in_usage_type,
              ${CHILD_TITLES_SQL("c.work_id")} AS child_titles,
              e.work_id AS event_work_id, ew.title AS event_work_title,
              s.contract_form AS schedule_contract_form,
              s.trigger_kind AS schedule_trigger_kind,
              s.service_from AS schedule_service_from, s.service_to AS schedule_service_to,
              c.currency, s.label AS schedule_label, s.seq AS schedule_seq,
              s.due_on AS schedule_due_on, s.pay_on AS schedule_pay_on,
              s.planned_amount AS schedule_planned,
              -- この実績に立っている支払の期日（取り消したものは除く）。検収書の支払期日はこれを先に採る。
              (SELECT y.due_on FROM payment_allocations al JOIN payments y ON y.id = al.payment_id
                WHERE al.event_id = e.id AND y.status <> 'canceled'
                ORDER BY (y.status = 'paid') DESC, y.id DESC LIMIT 1) AS payment_due_on
         FROM condition_events e
         JOIN conditions c ON c.id = e.condition_id
         LEFT JOIN condition_schedules s ON s.id = e.schedule_id
         LEFT JOIN conditions oc ON oc.id = e.out_condition_id
         LEFT JOIN agreements oa ON oa.id = oc.agreement_id
         LEFT JOIN parties    op ON op.id = oc.counterparty_id
         LEFT JOIN works      ow ON ow.id = oc.work_id
         LEFT JOIN works      w  ON w.id = c.work_id
         LEFT JOIN works      ew ON ew.id = e.work_id
         -- 定期払い（月次）で条件に持たせた行の並び（247）。同じ日の実績は、この順で紙に並べる。
         LEFT JOIN LATERAL (
           ${sorted ? `SELECT pls.sort_order FROM periodic_line_settings pls WHERE pls.series_id = COALESCE(c.series_id, c.id)`
                    : "SELECT NULL::int AS sort_order"}
         ) pls ON true
        WHERE e.id = ANY($1::bigint[]) AND e.status = 'active'
        ORDER BY e.occurred_on, pls.sort_order NULLS LAST, e.id`, [ids]);
    return (r.rows as Array<Record<string, any>>).map((row) => {
      const currency = String(row.currency ?? "JPY");
      return {
        id: Number(row.id),
        conditionId: Number(row.condition_id),
        // 条件の系列（改訂の版をまたいだ同じ条件）。改訂すると、実績の付いた回は旧版に残る。文書の条件は新しい版なので、
        // 実績の条件を id で探すと見つからない。系列で当てる（template-context.ts の conditionOfEvent）。
        seriesId: Number(row.series_id ?? row.condition_id),
        eventType: String(row.event_type),
        occurredOn: dateStr(row.occurred_on),
        period: str(row.period) ?? str(row.schedule_label),
        seq: int(row.schedule_seq),
        // 数量は小数を持てる（原稿の頁数 2.5 など。列は numeric(14,4)）。ここで
        // 整数に切っていたので、検収書の「今回数量」だけ小数が落ちていた。
        quantity: num(row.quantity),
        grossAmount: toMajor(int(row.gross_amount), currency),
        deductions: toMajor(int(row.deductions), currency),
        // その回の基準価格と料率（ロイヤリティ型の根拠の行に出す。料率は回に無ければ条件のもの）。
        unitAmount: toMajor(int(row.event_unit_amount), currency),
        ratePct: row.event_rate_ppm === null || row.event_rate_ppm === undefined ? null : Number(row.event_rate_ppm) / 10000,
        amount: toMajor(int(row.amount), currency),
        amountMinor: int(row.amount) ?? 0,
        /** その回の予定額。実績と違えば「金額変更」として本文の変更履歴に出る。 */
        plannedAmount: toMajor(int(row.schedule_planned), currency),
        /**
         * 記録のときに確かめた条件どおりの額（A-030）。予定明細が無い業務委託でも
         * ここと実額が違えば「金額変更」として変更履歴と署名欄が出る。
         */
        expectedAmount: toMajor(int(row.expected_amount), currency),
        /** 差分の記録（不足納品など）。変更履歴の「理由」に出す。 */
        varianceNote: str(row.variance_note),
        // 契約形式と役務提供期間は、実績が持っていなければ予定の回から継ぐ。
        usageType: str(row.usage_type),
        /** 計算書の行の製品名。利用形態で決まる（product-name.ts）。 */
        productName: statementProductName({
          usageType: str(row.usage_type), outConditionName: str(row.out_condition_name),
          outWorkTitle: str(row.out_work_title), inWorkTitle: str(row.in_work_title),
          inWorkKind: str(row.in_work_kind),
          childTitles: Array.isArray(row.child_titles) ? row.child_titles : null,
          eventWorkTitle: str(row.event_work_title),
          eventScope: eventScopeLabel(row.scope_languages, row.scope_regions),
          inUsageType: str(row.in_usage_type), period: str(row.period),
          eventLanguages: row.scope_languages, eventRegions: row.scope_regions, eventEdition: str(row.edition_label)
        }) || null,
        /** 実績の言語・地域（A-061）。 */
        scope: eventScopeLabel(row.scope_languages, row.scope_regions),
        /** 実績が指す当社作品（A-027）。 */
        workId: int(row.event_work_id),
        workTitle: str(row.event_work_title),
        // 許諾先。紙の「対象契約」と製品名の既定値になる。
        outCondition: row.out_condition_id ? {
          id: Number(row.out_condition_id),
          conditionNo: str(row.out_condition_no),
          // 紙の「契約番号」。合意があれば合意番号、無ければ条件番号。
          agreementNo: str(row.out_agreement_no),
          name: str(row.out_condition_name),
          partyName: str(row.out_party_name),
          workTitle: str(row.out_work_title)
        } : null,
        contractForm: str(row.contract_form) ?? str(row.schedule_contract_form),
        /** 元の予定の起点。定期の回（periodic）なら、紙では同じ内容の回を 1 行に畳む。 */
        triggerKind: str(row.schedule_trigger_kind),
        serviceFrom: dateStr(row.service_from) ?? dateStr(row.schedule_service_from),
        serviceTo: dateStr(row.service_to) ?? dateStr(row.schedule_service_to),
        /** 時間精算の回（A-073）。実績時間と月次業務報告書の受領日。 */
        hours: num(row.hours),
        reportReceivedOn: dateStr(row.report_received_on),
        note: str(row.note),
        currency,
        /** 検収書がそのまま使う項目。実績に入っていれば文書側で人が入れずに済む。 */
        deliverable: str(row.deliverable),
        inspectedOn: dateStr(row.inspected_on),
        /** この実績に立っている支払の期日。支払 → 検収書 の順で作るとき、検収書の支払期日はこれ。 */
        paymentDueOn: dateStr(row.payment_due_on),
        /** 実績に入れた支払期日（実績マップ。235）。計算書の支払予定日の既定。 */
        payDueOn: dateStr(row.pay_due_on),
        inspectorDept: str(row.inspector_dept),
        inspectorName: str(row.inspector_name),
        /** その回の予定。支払期日は支払通知書に要る。 */
        schedule: row.schedule_seq === null ? null : {
          // 予定の行の id。文書で直した支払日を予定へ書き戻すときに使う（documents/write-back.ts）。
          id: int(row.schedule_id),
          seq: int(row.schedule_seq), label: str(row.schedule_label),
          dueOn: dateStr(row.schedule_due_on), payOn: dateStr(row.schedule_pay_on)
        }
      };
    });
  }

  /** 相手先だけ（条件の無い文書の基本契約書・NDA 用）。条件と同じ形の counterparty を返す。 */
  private async partyOnly(client: Queryable, partyId: number) {
    const r = await client.query(
      `SELECT p.name AS party_name, p.name_kana AS party_kana, p.kind AS party_kind,
              p.invoice_no AS party_invoice_no, p.corporate_no AS party_corporate_no,
              p.withholding AS party_withholding, to_jsonb(p) AS party_row
         FROM parties p WHERE p.id = $1`, [partyId]);
    const row = r.rows[0] as Record<string, any> | undefined;
    if (!row) return null;
    return { counterparty: counterpartyOf(row) };
  }

  private async conditions(client: Queryable, ids: number[], asOf: string | null = null) {
    if (!ids.length) return [];
    const result = await client.query(
      `SELECT c.id, c.condition_no, c.name, c.direction, c.kind, c.currency, c.pricing_model,
              c.rate_ppm, c.unit_amount, c.quantity, c.flat_amount, c.mg_amount, c.ag_amount,
              to_jsonb(c) ->> 'period_unit' AS period_unit, to_jsonb(c) ->> 'period_unit_label' AS period_unit_label,
              to_jsonb(c) ->> 'unit_label' AS unit_label,
              c.term_start, c.term_end, c.delivery_due, c.tax_category, c.payment_terms, c.contract_form,
              COALESCE(c.series_id, c.id) AS series_id,
              c.time_settlement, c.hours_included, c.overage_unit_amount, c.shortfall_unit_amount,
              c.cycle,
              c.agreement_id, c.exclusivity, c.sublicensable, c.sublicense_consent,
              to_jsonb(c) ->> 'sublicense_kind' AS sublicense_kind,
              c.auto_renew, c.renew_months, c.renew_stopped_on,
              c.notes, c.spec, c.deliverable_ownership, c.reward_label,
              c.order_no, c.usage_type,
              c.license_fee_basis, c.first_edition_price, c.first_edition_copies, c.first_edition_rate_ppm,
              c.royalty_exempt_first_copies, c.royalty_exempt_later_pct, c.confirm_within_days, c.price_basis,
              (SELECT tp.name FROM parties tp WHERE tp.id = c.target_party_id) AS target_party_name,
              -- 版元からの再許諾（241）。列の無い DB でも落ちないように JSON で読む。
              (to_jsonb(c) ->> 'publisher_sublicense') AS publisher_sublicense, to_jsonb(c) ->> 'publisher_sublicensee' AS publisher_sublicensee,
              -- 出版の許諾料の払い方（244）。同じ系列でいちばん新しい版に入っている値。列の無い DB でも落ちない。
              (SELECT to_jsonb(px) ->> 'pub_fee_mode' FROM conditions px
                WHERE COALESCE(px.series_id, px.id) = COALESCE(c.series_id, c.id) AND to_jsonb(px) ->> 'pub_fee_mode' IS NOT NULL
                ORDER BY (px.id = c.id) DESC, px.id DESC LIMIT 1) AS pub_fee_mode,
              -- 条件が載っている単体契約の番号（取り込んだ発注書を契約として登録したもの）。
              -- 検収書の行の発注番号が、発注書の文書も控えも無いときにこれを使う。
              (SELECT a.agreement_no FROM agreements a
                WHERE a.id = c.agreement_id AND COALESCE(a.kind, 'master') IN ('standalone', 'document')) AS standalone_no,
              -- 条件が載っている個別契約（条件書の個別契約。発注書の器は除く）の番号。
              -- 作品ごとに番号を持つ条件書（pub_license_terms_multi）の一覧の「条件書番号」に出る。
              (SELECT a.agreement_no FROM agreements a
                WHERE a.id = c.agreement_id AND a.kind = 'supplement' AND a.order_document_id IS NULL) AS terms_agreement_no,
              -- 相手先は名寄せを辿る（統合した相手先を指している条件は、統合先の名前・住所・連絡先・口座で書類を作る）。
              COALESCE(pr.resolved_id, c.counterparty_id) AS counterparty_id, c.work_id, c.work_part_id,
              p.name AS party_name, p.name_kana AS party_kana, p.kind AS party_kind,
              p.invoice_no AS party_invoice_no, p.corporate_no AS party_corporate_no,
              p.withholding AS party_withholding,
              -- 住所・電話・メールは A-008 で足した列。当てる前のデータベースでも
              -- 落ちないよう、列を名指しせず行ごと受けて読む。
              to_jsonb(p) AS party_row,
              w.title AS work_title, w.work_code, w.kind AS work_kind,
              to_jsonb(w) ->> 'source_title' AS work_source_title,
              -- クレジット表記は決定日時点の行（A-031）。無ければ作品の列。
              COALESCE(wc.copyright_notice, w.copyright_notice) AS work_copyright,
              COALESCE(wc.third_party_rights, w.third_party_rights) AS work_third_party,
              -- 発行日（出版条件書の一覧を発行日順に並べる種）。生きた刊行物の刊行日のうち、自社刊行を先に、無ければいちばん早いもの。
              (SELECT e.published_on FROM work_editions e
                WHERE e.work_id = c.work_id AND e.status = 'active' AND e.published_on IS NOT NULL
                ORDER BY (e.relation = 'own') DESC, e.published_on LIMIT 1) AS work_published_on,
              wp.name AS part_name,
              wp.part_type AS part_type,
              ${SOURCE_TITLES_SQL("c.work_id")} AS source_titles
         FROM conditions c
         LEFT JOIN v_party_resolved pr ON pr.party_id = c.counterparty_id
         LEFT JOIN parties p    ON p.id = COALESCE(pr.resolved_id, c.counterparty_id)
         LEFT JOIN works w      ON w.id = c.work_id
         LEFT JOIN LATERAL (
           SELECT x.copyright_notice, x.third_party_rights FROM work_credits x
            WHERE x.work_id = w.id AND x.effective_from <= COALESCE($2::date, current_date)
            ORDER BY x.effective_from DESC, x.id DESC LIMIT 1
         ) wc ON true
         LEFT JOIN work_parts wp ON wp.id = c.work_part_id
        WHERE c.id = ANY($1::bigint[])
        ORDER BY array_position($1::bigint[], c.id)`,
      [ids, asOf]
    );
    const sharesById = await this.sharesOf(client, ids);
    const distributionById = await this.distributionOf(client, ids);
    return result.rows.map((row: Record<string, any>) => {
      const currency = String(row.currency ?? "JPY");
      return {
        id: Number(row.id),
        seriesId: Number(row.series_id ?? row.id),
        conditionNo: str(row.condition_no),
        name: String(row.name ?? ""),
        direction: String(row.direction),
        /** 共著の取り分（A-068）。改訂の系列でいちばん新しい版に付いた組。 */
        shares: sharesById.get(Number(row.id)) ?? ([] as ContextShare[]),
        /** 分配を誰がするか（A-070）。 */
        distribution: distributionById.get(Number(row.id)) ?? ("direct" as "direct" | "representative"),
        kind: String(row.kind),
        currency,
        pricingModel: String(row.pricing_model),
        /** 定期払いの単位（month／half_year／day／range。237 の前や未設定は null＝月）。 */
        periodUnit: str(row.period_unit),
        /** 定期払いの単位の呼び名（週・四半期・1開催 など。自由な言葉。238）。 */
        periodUnitLabel: str(row.period_unit_label),
        ratePct: row.rate_ppm === null || row.rate_ppm === undefined
          ? null : Number(row.rate_ppm) / 10000,
        unitAmount: toMajor(int(row.unit_amount), currency),
        quantity: num(row.quantity),
        /** 数量の単位（式・P・個）。A-066 */
        unitLabel: str(row.unit_label),
        flatAmount: toMajor(int(row.flat_amount), currency),
        mgAmount: toMajor(int(row.mg_amount), currency),
        agAmount: toMajor(int(row.ag_amount), currency),
        flatAmountMinor: int(row.flat_amount) ?? 0,
        termStart: dateStr(row.term_start),
        termEnd: dateStr(row.term_end),
        /** 納期。予定明細の無い条件の発注書の行はこれを納期にする。 */
        deliveryDue: dateStr(row.delivery_due),
        taxCategory: String(row.tax_category ?? "taxable"),
        paymentTerms: str(row.payment_terms),
        contractForm: str(row.contract_form),
        /** 準委任の時間精算（A-073）。役務提供完了通知書の明細はここから組む。単価は最小通貨単位。 */
        timeSettlement: row.time_settlement === true,
        hoursIncluded: num(row.hours_included),
        overageUnitAmount: int(row.overage_unit_amount),
        shortfallUnitAmount: int(row.shortfall_unit_amount),
        cycle: str(row.cycle),
        exclusivity: str(row.exclusivity),
        /** 書類に印字する言い方。列は enum なので、そのまま出すと英語が出る。 */
        exclusivityLabel: row.exclusivity === "exclusive" ? "独占"
          : row.exclusivity === "non_exclusive" ? "非独占" : null,
        /** 許諾料の扱い（A-075/A-077）。条件書の備考が「初版分は支払済み」と書くのに使う。 */
        licenseFeeBasis: str(row.license_fee_basis) ?? "separate",
        firstEditionPrice: toMajor(int(row.first_edition_price), currency),
        firstEditionCopies: int(row.first_edition_copies),
        firstEditionRatePct: row.first_edition_rate_ppm === null || row.first_edition_rate_ppm === undefined
          ? null : Number(row.first_edition_rate_ppm) / 10000,
        royaltyExemptFirstCopies: int(row.royalty_exempt_first_copies),
        royaltyExemptLaterPct: num(row.royalty_exempt_later_pct),
        confirmWithinDays: int(row.confirm_within_days),
        /** 価格の基準（A-091）と、卸価格の相手（対象の許諾先）の名前。 */
        priceBasis: str(row.price_basis),
        targetPartyName: str(row.target_party_name),
        /** 版元からさらに再許諾している（241）と、その再許諾先（手入力）。条件書の作品の行の備考に出る。 */
        publisherSublicense: row.publisher_sublicense === "true" || row.publisher_sublicense === true,
        publisherSublicensee: str(row.publisher_sublicensee),
        /** 出版の許諾料の払い方（244）。一括の回は issue-service が付ける（lumpInstallments）。 */
        pubFeeMode: readPubFeeMode(row.pub_fee_mode),
        sublicensable: row.sublicensable,
        /** 計算書の出し方（periodic=締めごと / event=製造ごと）。条件書の文に入る。 */
        statementTiming: str(row.statement_timing),
        /** 料率の基準（売上・卸価格・上代など）。条件書の算定基準に入る。 */
        royaltyBase: str(row.royalty_base),
        // 再許諾の別途合意（A-033）。条件書の条文と一覧の印が出し分かれる。
        sublicenseConsent: str(row.sublicense_consent),
        // 再許諾の種類（翻訳版／その他）。条件書の一覧の呼び名になる。
        sublicenseKind: str(row.sublicense_kind),
        // 自動更新（A-039）。更新した回数は条件書を組むときに数える。
        autoRenew: row.auto_renew === null || row.auto_renew === undefined ? null : Boolean(row.auto_renew),
        renewMonths: int(row.renew_months),
        renewStoppedOn: dateStr(row.renew_stopped_on),
        notes: str(row.notes),
        spec: str(row.spec),
        deliverableOwnership: str(row.deliverable_ownership),
        /** 報酬名の上書き（保証利用許諾料 など。A-075）。空なら計算方式と帰属先から導く。 */
        rewardLabel: str(row.reward_label),
        /** 外部で出した発注番号。V3 の発注書が無いときの控え。 */
        orderNo: str(row.order_no),
        /** 条件が載っている単体契約の番号。発注書の文書も控えも無いときの発注番号。 */
        standaloneNo: str(row.standalone_no),
        /** 条件が載っている個別契約（条件書）の番号。作品ごとに番号を持つ条件書の一覧に出る。 */
        termsAgreementNo: str(row.terms_agreement_no),
        /** 利用形態（A-027）。条件書の行・取引形態の当てはめはこれが先。 */
        usageType: str(row.usage_type),
        agreementId: int(row.agreement_id),
        counterpartyId: int(row.counterparty_id),
        /** 作品。条件書の構成要素は、この作品の取得条件から並ぶ。 */
        workId: int(row.work_id),
        /**
         * この条件が指している素材（パート）。条件書の構成要素の行はこれで
         * まとまる。同じ素材に取引形態のぶんだけ条件明細が並ぶのが移行後の形。
         */
        workPartId: int(row.work_part_id),
        counterparty: counterpartyOf(row),
        work: { title: str(row.work_title), code: str(row.work_code), part: str(row.part_name),
                kind: str(row.work_kind),
                /** 著作権表示・第三者権利（A-027）。出版条件書の一覧の種。 */
                copyrightNotice: str(row.work_copyright),
                thirdPartyRights: str(row.work_third_party),
                /** 発行日（刊行物の刊行日。自社刊行を先に）。出版条件書の一覧の並べ替えに使う。 */
                publishedOn: dateStr(row.work_published_on),
                /**
                 * 原作名。作品が原作ならその名前、当社作品なら系譜の親の原作名。
                 * 計算書の件名「◯◯ 利用許諾料のご報告」はこれを差す。
                 */
                sourceTitle: originalWorkTitle({
                  inWorkTitle: str(row.work_title), inWorkKind: str(row.work_kind),
                  sourceTitles: Array.isArray(row.source_titles) ? row.source_titles : null,
                  ownSourceTitle: str(row.work_source_title)
                }) || null,
                /** 素材の種別（game_design / illustration …）。構成上の役割を決めるのに使う。 */
                partType: str(row.part_type) },
        scopes: { region: [] as string[], language: [] as string[], media: [] as string[] }
      };
    }).map((condition, index, all) => ({ ...condition, index: index + 1, total: all.length }));
  }

  /** 条件の取り分。改訂の系列で 1 組（いちばん新しい版に付いたもの）。royalty/shares.ts の loadShares と同じ決まりをまとめて引く。 */
  private async sharesOf(client: Queryable, ids: number[]): Promise<Map<number, ContextShare[]>> {
    const out = new Map<number, ContextShare[]>();
    if (!ids.length) return out;
    const r = await client.query(
      `WITH wanted AS (
         SELECT y.id, COALESCE(y.series_id, y.id) AS series FROM conditions y WHERE y.id = ANY($1::bigint[])
       ), latest AS (
         SELECT w.id AS wanted_id, max(s.condition_id) AS condition_id
           FROM wanted w
           JOIN conditions x ON COALESCE(x.series_id, x.id) = w.series
           JOIN condition_shares s ON s.condition_id = x.id
          GROUP BY w.id
       )
       SELECT l.wanted_id, s.party_id, p.name, to_jsonb(p) ->> 'party_code' AS party_code, s.share_ppm,
              COALESCE((to_jsonb(s) ->> 'via_counterparty')::boolean, false) AS via
         FROM latest l
         JOIN condition_shares s ON s.condition_id = l.condition_id
         JOIN parties p ON p.id = s.party_id
        ORDER BY l.wanted_id, s.sort_order, s.id`, [ids]);
    for (const row of r.rows as Array<Record<string, any>>) {
      const id = Number(row.wanted_id);
      out.set(id, [...(out.get(id) ?? []), {
        partyId: Number(row.party_id), name: String(row.name ?? ""), partyCode: str(row.party_code), sharePpm: Number(row.share_ppm),
        ...(row.via === true ? { viaCounterparty: true } : {})
      }]);
    }
    return out;
  }

  /** 分配を誰がするか（A-070）。列が無いデータベースでも落ちないよう JSON で読む。 */
  private async distributionOf(client: Queryable, ids: number[]): Promise<Map<number, "direct" | "representative">> {
    const out = new Map<number, "direct" | "representative">();
    if (!ids.length) return out;
    const r = await client.query(
      "SELECT c.id, to_jsonb(c) ->> 'distribution' AS distribution FROM conditions c WHERE c.id = ANY($1::bigint[])", [ids]);
    for (const row of r.rows as Array<Record<string, any>>) {
      out.set(Number(row.id), row.distribution === "representative" ? "representative" : "direct");
    }
    return out;
  }

  private async agreement(client: Queryable, id: number) {
    const r = await client.query(
      `SELECT a.id, a.agreement_no, a.title, a.direction, a.status, a.kind, a.parent_id,
              a.executed_on, a.effective_on, a.expires_on,
              a.auto_renewal, a.renewal_notice_months, a.renewal_months, a.counterparty_id,
              p.name AS party_name, p.name_kana AS party_kana, p.kind AS party_kind,
              p.invoice_no, p.corporate_no,
              -- 基本契約の文書が著作物利用許諾基本契約書V5 か。条件書の版（V5／旧）の警告に使う。
              EXISTS (SELECT 1 FROM documents md
                        JOIN document_template_versions mv ON mv.id = md.template_version_id
                        JOIN document_templates mt ON mt.id = mv.template_id
                       WHERE md.agreement_id = a.id AND md.status <> 'void'
                         AND mt.template_key = 'license_master_v5') AS is_v5_master,
              -- 基本契約V5 の有効期間（契約期間「5年」「3年」）。条件書（出版）の更新の単位の既定に使う。
              (SELECT md.manual_inputs->>'契約期間' FROM documents md
                 JOIN document_template_versions mv ON mv.id = md.template_version_id
                 JOIN document_templates mt ON mt.id = mv.template_id
                WHERE md.agreement_id = a.id AND md.status <> 'void' AND mt.template_key = 'license_master_v5'
                ORDER BY md.id DESC LIMIT 1) AS v5_term
         FROM agreements a LEFT JOIN parties p ON p.id = a.counterparty_id
        WHERE a.id = $1`, [id]);
    const row = r.rows[0] as Record<string, any> | undefined;
    if (!row) return null;
    return {
      id: Number(row.id),
      no: str(row.agreement_no),
      title: String(row.title ?? ""),
      /** 種類。移行した行は空のことがあり、他の画面と同じく基本契約とみなす。 */
      kind: str(row.kind) ?? "master",
      parentId: int(row.parent_id),
      /** 文書に出す呼び方「2024年4月1日付◯◯基本契約」。締結日が無ければ名前だけ。 */
      datedTitle: agreementDatedTitle(row.title, dateStr(row.executed_on)) ?? "",
      direction: String(row.direction),
      status: String(row.status),
      executedOn: dateStr(row.executed_on),
      effectiveOn: dateStr(row.effective_on),
      expiresOn: dateStr(row.expires_on),
      autoRenewal: row.auto_renewal === true,
      renewalNoticeMonths: int(row.renewal_notice_months),
      /** 更新の単位（月）。基本契約書の更新条項に出す。 */
      renewalMonths: int(row.renewal_months),
      /** 契約の相手先。条件の無い文書（基本契約書）の相手先はここから。 */
      counterpartyId: int(row.counterparty_id),
      /** 基本契約の文書が著作物利用許諾基本契約書V5（license_master_v5）か。 */
      isV5Master: row.is_v5_master === true,
      /** 基本契約V5 の有効期間（年）。V5 でなければ null。 */
      v5TermYears: row.is_v5_master === true ? licenseMasterTermYears(row.v5_term) : null,
      counterparty: {
        name: str(row.party_name) ?? "",
        kana: str(row.party_kana),
        kind: str(row.party_kind),
        honorific: honorificFor(str(row.party_kind)),
        invoiceNo: str(row.invoice_no),
        corporateNo: str(row.corporate_no)
      }
    };
  }

  private async matter(client: Queryable, id: number) {
    const r = await client.query(
      `SELECT m.id, m.matter_no, m.title, m.kind, m.work_id, m.counterparty_id, m.business_line, s.name AS owner_name
         FROM matters m LEFT JOIN staff s ON s.id = m.owner_staff_id
        WHERE m.id = $1`, [id]);
    const row = r.rows[0] as Record<string, any> | undefined;
    if (!row) return null;
    return {
      id: Number(row.id), no: str(row.matter_no), title: String(row.title ?? ""),
      kind: String(row.kind), ownerName: str(row.owner_name),
      /** 作品案件の軸（A-044）。条件に作品が無いときの許諾条件の引き先。 */
      workId: int(row.work_id),
      /** 案件の相手先。条件の無い文書（基本契約書）の相手先はここから。 */
      counterpartyId: int(row.counterparty_id),
      /** 事業区分（A-050）。担当者が決まらない文書の「担当」に事業名を出すのに使う。 */
      businessLine: str(row.business_line)
    };
  }

  /** 自社情報は settings から（V2 の会社プロファイルに相当）。 */
  private async company(client: Queryable) {
    const r = await client.query("SELECT value FROM settings WHERE key = 'company_profile'");
    const value = (r.rows[0] as { value?: Record<string, unknown> } | undefined)?.value;
    return (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  }

  /**
   * 作品の取得条件（IN）。個別利用許諾条件書の「構成要素」の表になる。
   *
   * 許諾できる上限を決めているのは作品の取得条件なので、条件書に並べる
   * 構成要素もそれ。範囲（地域・言語）は取得条件に付いた範囲をそのまま出す。
   */
  /**
   * 受注者帰属の条件に付く利用許諾条件（A-048）。
   *
   * 成果物の帰属先が受注者の発注では、発注者は成果物を許諾で使う。その条件は
   * 台帳の利用許諾条件（kind=license・direction=in）に、同じ作品 × 同じ受注者で
   * 立っている。決定日時点で効いている版（active、または適用開始日が来ている
   * scheduled）を引く。発注書はこれを表にする。無ければ空を返す（本文は
   * 「利用許諾の条件は別途定める」と 1 行で出す）。
   */
  private async licenseTermsFor(
    client: Queryable,
    conditions: Array<{ workId: number | null; counterpartyId: number | null; deliverableOwnership: string | null }>,
    matterWorkId: number | null, asOf: string
  ) {
    const pairs = conditions
      .filter((c) => c.deliverableOwnership === "contractor")
      .map((c) => ({ workId: c.workId ?? matterWorkId, partyId: c.counterpartyId }))
      .filter((p): p is { workId: number; partyId: number } => Boolean(p.workId && p.partyId));
    if (!pairs.length) return [];
    const workIds = [...new Set(pairs.map((p) => p.workId))];
    const partyIds = [...new Set(pairs.map((p) => p.partyId))];
    const r = await client.query(
      `SELECT c.id, c.condition_no, c.name, c.work_id, c.counterparty_id, c.usage_type,
              c.pricing_model, c.rate_ppm, c.flat_amount, c.unit_amount, c.mg_amount, c.ag_amount,
              c.currency, c.term_start, c.term_end, c.exclusivity, c.license_fee_basis,
              c.royalty_exempt_first_copies, c.royalty_exempt_later_pct,
              c.price_basis, (SELECT tp.name FROM parties tp WHERE tp.id = c.target_party_id) AS target_party_name,
              w.title AS work_title,
              (SELECT array_agg(s.label ORDER BY s.sort_order, s.label)
                 FROM condition_scopes s WHERE s.condition_id = c.id AND s.scope_type = 'region')   AS regions,
              (SELECT array_agg(s.label ORDER BY s.sort_order, s.label)
                 FROM condition_scopes s WHERE s.condition_id = c.id AND s.scope_type = 'language') AS languages,
              -- この利用許諾料が制作対価を兼ねる委託料の条件（A-075）。発注書の表が対象の行番号を出す。
              (SELECT array_agg(f.service_condition_id ORDER BY f.service_condition_id)
                 FROM condition_fee_covers f WHERE f.license_condition_id = c.id) AS covers,
              (SELECT array_agg(sc.name ORDER BY f.service_condition_id)
                 FROM condition_fee_covers f JOIN conditions sc ON sc.id = f.service_condition_id
                WHERE f.license_condition_id = c.id) AS cover_names,
              -- 利用許諾条件を載せる契約（出版基本契約）。発注書の表と特約が「その個別契約」と書く。
              la.agreement_no AS agreement_no, la.title AS agreement_title,
              -- 構成要素（パート。A-078）。利用許諾条件の表の利用形態に「原稿（コアロジック）」と添える。
              wp.name AS part_name, wp.part_type AS part_type, wp.part_role AS part_role,
              -- クレジット表記（A-076）。作品を引用するなら、文書の日付時点の作品の表記（A-031 の履歴。
              -- 無ければ works の写し）。
              c.credit_notice, c.credit_from_work,
              -- 再許諾の可否（A-079）。表の注記と特約に出る。
              c.sublicensable, c.sublicense_consent,
              -- 利用許諾料の計算の契機（A-059・A-071）。発注書 r7 の利用許諾条件のカードが イベント式／時限式 で書く。
              c.statement_timing, c.settlement_mode, c.settlement_cycle, c.payment_terms,
              -- 併せて出す条件書（A-080）。この許諾条件を載せた条件書（下書き・決定済み）があれば、そのひな形。
              (SELECT t.template_key
                 FROM document_conditions dc
                 JOIN documents d ON d.id = dc.document_id
                 JOIN document_template_versions v ON v.id = d.template_version_id
                 JOIN document_templates t ON t.id = v.template_id
                WHERE dc.condition_id = c.id AND d.status IN ('draft', 'issued')
                  AND t.template_key IN ('pub_license_terms_v3', 'pub_license_terms_v3_annex', 'pub_license_terms_multi',
                                         'individual_license_terms_v3', 'individual_license_terms_v4',
                                         'individual_license_terms_v5', 'pub_license_terms_v5', 'pub_license_terms_v5_annex', 'pub_collected_terms_v5', 'pub_collected_license', 'pub_coauthor_license')
                ORDER BY d.id DESC LIMIT 1) AS companion_template_key,
              -- 初版の算定の基礎（A-077）。特約の第 2 項と明細の注記が使う。
              c.first_edition_price, c.first_edition_copies, c.first_edition_rate_ppm, c.confirm_within_days,
              COALESCE((SELECT wc.copyright_notice FROM work_credits wc
                         WHERE wc.work_id = c.work_id AND wc.effective_from <= $3::date
                         ORDER BY wc.effective_from DESC, wc.id DESC LIMIT 1), w.copyright_notice) AS work_copyright_notice,
              COALESCE((SELECT wc.third_party_rights FROM work_credits wc
                         WHERE wc.work_id = c.work_id AND wc.effective_from <= $3::date
                         ORDER BY wc.effective_from DESC, wc.id DESC LIMIT 1), w.third_party_rights) AS work_third_party_rights
         FROM conditions c
         LEFT JOIN works w ON w.id = c.work_id
         ${rootAgreementJoin("c", "la")}
         LEFT JOIN work_parts wp ON wp.id = c.work_part_id
        WHERE c.kind = 'license' AND c.direction = 'in'
          AND c.work_id = ANY($1::bigint[]) AND c.counterparty_id = ANY($2::bigint[])
          AND (c.status = 'active'
               OR (c.status = 'scheduled' AND c.effective_from IS NOT NULL AND c.effective_from <= $3::date))
        ORDER BY c.work_id, c.usage_type NULLS LAST, c.id`, [workIds, partyIds, asOf]);
    return (r.rows as Array<Record<string, any>>)
      .filter((row) => pairs.some((p) => p.workId === Number(row.work_id) && p.partyId === Number(row.counterparty_id)))
      .map((row) => {
        const currency = String(row.currency ?? "JPY");
        return {
          id: Number(row.id),
          conditionNo: str(row.condition_no),
          name: String(row.name ?? ""),
          workId: Number(row.work_id),
          counterpartyId: Number(row.counterparty_id),
          workTitle: str(row.work_title),
          usageType: str(row.usage_type),
          pricingModel: String(row.pricing_model ?? "none"),
          ratePct: row.rate_ppm === null || row.rate_ppm === undefined ? null : Number(row.rate_ppm) / 10000,
          flatAmount: toMajor(int(row.flat_amount), currency),
          unitAmount: toMajor(int(row.unit_amount), currency),
          mgAmount: toMajor(int(row.mg_amount), currency),
          agAmount: toMajor(int(row.ag_amount), currency),
          currency,
          termStart: dateStr(row.term_start),
          termEnd: dateStr(row.term_end),
          exclusivity: str(row.exclusivity),
          /** 許諾料の扱い（A-048）。separate / included / free / in_lieu（A-075）。 */
          licenseFeeBasis: String(row.license_fee_basis ?? "separate"),
          regions: (row.regions ?? []) as string[],
          languages: (row.languages ?? []) as string[],
          /** 印税対象外（献本等。A-075）。 */
          royaltyExemptFirstCopies: int(row.royalty_exempt_first_copies),
          royaltyExemptLaterPct: num(row.royalty_exempt_later_pct),
          /** 計算の契機（A-059・A-071）。発注書 r7 の利用許諾条件のカードに出す。 */
          statementTiming: str(row.statement_timing),
          settlementMode: str(row.settlement_mode),
          settlementCycle: str(row.settlement_cycle),
          paymentTerms: str(row.payment_terms),
          /** この利用許諾料が制作対価を兼ねる委託料の条件（A-075）。id と名前。 */
          covers: ((row.covers ?? []) as unknown[]).map(Number),
          coverNames: ((row.cover_names ?? []) as unknown[]).map(String),
          /** 利用許諾条件を載せる契約（出版基本契約）。無ければ空。 */
          agreementNo: str(row.agreement_no),
          agreementTitle: str(row.agreement_title),
          /**
           * クレジット表記（A-076）。作品を引用する条件は文書の日付時点の作品の表記
           * （著作権表示／第三者権利）。作品に無ければ条件の控え。引用しない条件は条件の文言。
           */
          creditNotice: row.credit_from_work === true
            ? ([str(row.work_copyright_notice), str(row.work_third_party_rights)].filter(Boolean).join("／") || str(row.credit_notice))
            : str(row.credit_notice),
          creditFromWork: row.credit_from_work === true,
          /** 価格の基準（A-091）と卸価格の相手（対象の許諾先）。 */
          priceBasis: str(row.price_basis),
          targetPartyName: str(row.target_party_name),
          /** 初版の算定の基礎（A-077）。本体価格は通貨の単位に戻す。料率は %。 */
          firstEditionPrice: toMajor(int(row.first_edition_price), currency),
          firstEditionCopies: int(row.first_edition_copies),
          firstEditionRatePct: row.first_edition_rate_ppm === null || row.first_edition_rate_ppm === undefined
            ? null : Number(row.first_edition_rate_ppm) / 10000,
          confirmWithinDays: int(row.confirm_within_days),
          /** 構成要素（パート。A-078）。無ければ作品全体。 */
          partName: str(row.part_name),
          partRole: row.part_name ? partRoleOf(row.part_type, row.part_role) : null,
          /** 再許諾の可否（A-079）。 */
          sublicensable: row.sublicensable === null || row.sublicensable === undefined ? null : Boolean(row.sublicensable),
          sublicenseConsent: str(row.sublicense_consent),
          /** 併せて出す条件書のひな形（A-080）。無ければ空。 */
          companionTemplateKey: str(row.companion_template_key)
        };
      });
  }

  private async acquisitions(client: Queryable, workIds: number[]) {
    const r = await client.query(
      `SELECT c.id, c.condition_no, c.name, c.rate_ppm, c.currency,
              c.mg_amount, c.ag_amount,
              p.name AS party_name, wp.name AS part_name, w.title AS work_title,
              a.agreement_no,
              (SELECT array_agg(s.label ORDER BY s.sort_order, s.label)
                 FROM condition_scopes s
                WHERE s.condition_id = c.id AND s.scope_type = 'region')   AS regions,
              (SELECT array_agg(s.label ORDER BY s.sort_order, s.label)
                 FROM condition_scopes s
                WHERE s.condition_id = c.id AND s.scope_type = 'language') AS languages
         FROM conditions c
         LEFT JOIN parties p     ON p.id = c.counterparty_id
         LEFT JOIN works w       ON w.id = c.work_id
         LEFT JOIN work_parts wp ON wp.id = c.work_part_id
         ${rootAgreementJoin("c", "a")}
        WHERE c.work_id = ANY($1::bigint[])
          AND c.direction = 'in' AND c.status = 'active'
        ORDER BY wp.part_no NULLS LAST, c.id`, [workIds]);
    return (r.rows as Array<Record<string, any>>).map((row) => ({
      id: Number(row.id),
      conditionNo: str(row.condition_no),
      name: String(row.name ?? ""),
      partName: str(row.part_name),
      workTitle: str(row.work_title),
      counterparty: str(row.party_name),
      agreementNo: str(row.agreement_no),
      ratePct: row.rate_ppm === null || row.rate_ppm === undefined
        ? null : Number(row.rate_ppm) / 10000,
      currency: String(row.currency ?? "JPY"),
      regions: (row.regions ?? []) as string[],
      languages: (row.languages ?? []) as string[]
    }));
  }

  /** 範囲は行数が多いので条件をまとめて1回で引く。 */
  async attachScopes(client: Queryable, conditions: Array<{ id: number; scopes: Record<string, string[]> }>) {
    if (!conditions.length) return;
    const r = await client.query(
      `SELECT condition_id, scope_type, label FROM condition_scopes
        WHERE condition_id = ANY($1::bigint[]) ORDER BY sort_order, label`,
      [conditions.map((c) => c.id)]
    );
    for (const row of r.rows as Array<Record<string, any>>) {
      const target = conditions.find((c) => c.id === Number(row.condition_id));
      const bucket = target?.scopes[String(row.scope_type)];
      if (bucket) bucket.push(String(row.label));
    }
  }
}

/** 定期払いの行の設定の表（247）があるか。環境ごとに 1 回だけ調べる。 */
let periodicSettingsKnown: boolean | null = null;
async function hasPeriodicSettings(client: Queryable): Promise<boolean> {
  if (periodicSettingsKnown !== null) return periodicSettingsKnown;
  try {
    const r = await client.query("SELECT to_regclass('periodic_line_settings') IS NOT NULL AS ok", []);
    const ok = (r.rows[0] as { ok?: boolean } | undefined)?.ok === true;
    if (ok) periodicSettingsKnown = true;   // 無いときは覚えない（あとで流せば次から使う）
    return ok;
  } catch { return false; }
}
