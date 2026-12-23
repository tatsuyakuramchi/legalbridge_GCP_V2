import { type Queryable, type Transactable, inTransaction, dateStr, int, str } from "../core/db.js";
import { PUB_TERMS_USAGES } from "./party-terms.js";
import { DomainError, translate } from "../core/errors.js";
import { recordAudit } from "../core/audit.js";
import { DOMAIN_LABELS, KIND_LABEL, checkDirection, directionOf, type AgreementDirection, type AgreementDomain, type AgreementKind } from "./service.js";
import { TERMS_IMPORT_KINDS, TERMS_TEMPLATES } from "../conditions/contracts.js";
import { agreementDatedTitle } from "../documents/legacy-variables.js";
import type { AgreementCsvRow } from "./csv.js";
import { noteAgreementChange } from "./versions.js";
import { baseDocumentNumber } from "../documents/numbering.js";
import { rootAgreementJoin } from "../conditions/contracts.js";
import { ensureAgreementForOrder } from "./order-agreement.js";
import { SETTLEMENT_TEMPLATE_PATTERN } from "../documents/settlement-docs.js";

/**
 * 取引先 ⇔ 基本契約のマップ。
 *
 * 取引先と基本契約を結ぶ専用の表は無い。どの画面も agreements.counterparty_id から
 * その場で導いていて、導き方が画面ごとに違う（統合を辿る／辿らない、補助文書を
 * 親に寄せる／寄せない、種類・状態で絞る／絞らない）。同じ取引先の基本契約が
 * 画面によって違って見えるのはそのため。
 *
 * ここでは取引先ひとつぶんの契約を、統合元も含めて全部引き、
 *   基本契約・単体契約 → その下の補助文書・解除合意
 * の木にして見せる。木にならないもの（親の無い補助文書、相手先の違う親、
 * 種別の無い基本契約、同じ種別の基本契約が並んでいる …）は「ずれ」として出し、
 * その場で種類・親・種別・方向・相手先を付け替えられるようにする。
 *
 * 表は増やさない。直すのは agreements の列だけ（番号は振り直さない）。
 */

export type MapIssueCode =
  | "orphan" | "parent_party_mismatch" | "parent_not_master" | "master_with_parent"
  | "no_domain" | "duplicate_master" | "standalone_with_master" | "order_as_agreement"
  | "master_holds_conditions";

export interface MapIssue {
  code: MapIssueCode;
  agreementId: number;
  message: string;
}

export interface MapAgreement {
  id: number;
  agreementNo: string | null;
  title: string;
  kind: AgreementKind;
  domain: AgreementDomain | null;
  /** null は向きなし（文書だけの契約）。基本契約・単体契約・補助文書・解除合意は必ず IN／OUT。 */
  direction: AgreementDirection;
  status: string;
  parentId: number | null;
  executedOn: string | null;
  terminatedOn: string | null;
  /** 契約が指している取引先（統合元のこともある）。 */
  counterparty: { id: number; name: string; merged: boolean };
  /** 親の契約の取引先を統合で辿った先。親が無ければ null。 */
  parentResolvedPartyId: number | null;
  parentKind: AgreementKind | null;
  conditionCount: number;
  documentCount: number;
  /** 文書はあるが、どれも無効・差し替え済み（生きた文書が 1 通も無い）。表で「終了・無効の契約」として隠せる。 */
  documentsRetired?: boolean;
  /** 発注書の個別契約（order-agreement.ts）なら、その発注書。図では発注書の行として出す。 */
  orderDocumentId: number | null;
  /** いま有効な文書（決定済み。契約と同じ番号の版を優先）。「見る」で開く。 */
  currentDocument?: MapDocRef | null;
}

/** 「見る」で開く文書。作った文書は本文、取り込んだ文書は保存先のファイル。 */
export interface MapDocRef { id: number; documentNo: string | null; imported: boolean; storageUrl: string | null }

export interface MapNode extends MapAgreement {
  children: MapAgreement[];
  /** 他の画面が「この取引先の基本契約」として選ぶ1本か（domain × direction ごと）。 */
  primary: boolean;
}

export interface PartyMap {
  party: { id: number; name: string };
  /** 基本契約・単体契約と、その下に正しくぶら下がっているもの。 */
  roots: MapNode[];
  /** 木に入らない補助文書・解除合意（親が無い・親が別の取引先・親が基本契約でない）。 */
  loose: MapAgreement[];
  /** 文書だけ（NDA など）。 */
  documents: MapAgreement[];
  issues: MapIssue[];
  /**
   * 契約に繋がっていない文書（契約書・覚書・NDA など、契約にあたるもの）。
   * 取り込んだだけで契約（合意）に載っていない紙を、ここから契約に繋ぐ。
   */
  unlinked: UnlinkedDocument[];
  /**
   * 契約に載っていない条件明細（取り消し・差し替え済みは除く）。契約を登録したあと、
   * ここから契約に載せる（条件のつながり「契約（合意）」と同じ）。
   */
  looseConditions: LooseCondition[];
  /** この取引先の発注書（作ったもの・取り込んだもの）。基本契約の下か、基本契約なしで並べる。 */
  orders?: MapOrder[];
  /** この取引先の生きている条件明細ぜんぶ（マッピング：条件明細 ⇔ 個別契約）。 */
  conditions?: MapCondition[];
  /** 条件明細の実績を決済する文書（検収書・納品書・役務提供完了通知書・利用許諾料計算書）。 */
  settlements?: MapSettlement[];
  /** 条件明細に割り当てた支払（取り消しを除く）。 */
  payments?: MapPayment[];
}

/**
 * 条件明細の分類（マッピングの列分け）。
 *   license … 許諾料
 *   service … 委託料・実費・手数料・製品（OEM は実態が製造委託なので業務委託）
 *   unset   … 種類未設定（名前の無い「無題の条件」。中身を入れると上のどちらかに入る）
 */
export type ConditionCategory = "license" | "service" | "unset";
export function conditionCategory(kind: string | null | undefined, name: string | null | undefined): ConditionCategory {
  if (!String(name ?? "").trim()) return "unset";
  if (kind === "license") return "license";
  if (kind === "service" || kind === "product" || kind === "expense" || kind === "fee" || kind === "late_interest") return "service";
  return "unset";
}

export interface MapSettlement {
  id: number; documentNo: string | null; label: string; templateKey: string;
  /** 計算書（ライセンス）か、検収書など（業務委託）か。 */
  category: "license" | "service";
  status: string; issuedOn: string | null;
  conditionIds: number[];
  /** 文書に載せた（document_conditions）条件。ここから外せる。残りは実績で結びついている。 */
  linkedConditionIds: number[];
}

export interface MapPayment {
  id: number; paymentNo: string | null; status: string;
  amount: number; currency: string; dueOn: string | null; paidOn: string | null;
  conditionIds: number[];
  /** 割り当てた実績を決済した文書（支払文書）。実績を指定しない割り当てだけなら空。 */
  documentIds: number[];
  /** この支払の割り当てぜんぶ（ほかの取引先の条件も含む）。追加・解除は全体を置き換えるので要る。 */
  allocations: Array<{ conditionId: number; eventId: number | null; amount: number }>;
}

/** マッピングのポップアップで探すもの。 */
export type MapSearchType = "condition" | "contract" | "master" | "settlement" | "payment";
export interface MapSearchItem {
  /** condition・settlement・payment はその id。contract・master は agreements.id（発注書は器の id）。 */
  id: number;
  /** 発注書なら文書の id（基本契約の下へ入れるときに使う）。 */
  orderDocumentId: number | null;
  code: string | null;
  label: string;
  /** 種類（条件書・発注書・検収書・計算書・支払 など）。 */
  kind: string;
  category: "license" | "service" | "hybrid" | "unset" | null;
  party: string | null;
  work: string | null;
  /** いまの持ち主・親・状態など、選ぶときの手がかり。 */
  note: string | null;
  amount: number | null; currency: string | null;
  /** 選べないときの理由（取引先が違う など）。 */
  blocked: string | null;
  /** 支払：割り当てぜんぶと、まだ割り当てていない額。 */
  allocations?: Array<{ conditionId: number; eventId: number | null; amount: number }>;
  unallocated?: number;
}

/** マッピング用の条件明細。どの契約（個別契約・単体契約・発注書の器）に載っているか。 */
export interface MapCondition {
  id: number; conditionNo: string | null; name: string;
  kind: string; direction: "in" | "out"; status: string; workTitle: string | null;
  category: ConditionCategory;
  pricingModel: string; ratePpm: number | null; flatAmount: number | null; currency: string;
  agreementId: number | null;
  /** 載っている決定済み・下書きの文書（条件書・発注書など）。 */
  documents: Array<{ id: number; documentNo: string | null; status: string }>;
  /**
   * 共著の取り分の行（表示だけ）。条件の相手先は代表（ownerName）で、この取引先は受取人。
   * agreementId はこの人宛ての契約書・条件書の合意（無ければ null）。条件明細そのものの持ち主は代表の契約のまま。
   * 文書・支払文書・支払は、この人宛ての分だけを出す。ここからは付け替えない。
   */
  share?: { ppm: number; ownerName: string | null;
            /** 受取人（この取引先。名寄せした先の取引先のこともある）。この人宛ての計算書を作るのに使う。 */
            partyId?: number | null };
}

export interface LooseCondition {
  id: number; conditionNo: string | null; name: string;
  kind: string; direction: "in" | "out"; status: string;
  workTitle: string | null; termStart: string | null;
  /**
   * 基本契約に直接載っている（発注書・条件書に載っていない）ときの基本契約の番号。
   * 基本契約は条件を持たず、発注書（個別契約）が持つので、ここに並べて発注書に紐づける。
   */
  masterNo?: string | null;
}

/**
 * 発注書（文書）。基本契約の下の個別の取引で、条件明細を持つ。基本契約が無ければ
 * 発注書の約款で取引する（masterId が null）。
 */
export interface MapOrder {
  id: number; documentNo: string | null; title: string | null; status: string;
  issuedOn: string | null; imported: boolean;
  /** 取り込んだ発注書の保存先（Drive）。 */
  storageUrl?: string | null;
  /** 載っている条件明細がそろって載っている基本契約。無ければ null（基本契約なし）。 */
  masterId: number | null;
  /** 発注書の個別契約の器（order-agreement.ts）。決定前・移行前の発注書は null。 */
  agreementId: number | null;
  conditions: Array<{ id: number; conditionNo: string | null; name: string }>;
}

export interface UnlinkedDocument {
  id: number; documentNo: string | null; label: string; title: string | null;
  status: string; issuedOn: string | null;
  /**
   * この文書から立てられる契約。master＝基本契約書（基本契約を立てる）、
   * terms＝条件書（基本契約があればその下の個別契約、無ければ単体契約を立てる）。
   * どちらでもない文書（NDA・覚書など）は null で、既にある契約に繋ぐだけ。
   */
  role: "master" | "terms" | null;
  /** この文書に載っている条件明細の数（契約を立てると一緒に載る）。 */
  conditionCount: number;
}

/**
 * 契約にあたる文書。発注書・検収書・納品書・計算書は契約の下の個別の取引で、
 * もともと契約（合意）に繋がない（agreements/service.ts の③）ので数えない。
 */
const CONTRACT_DOCUMENT_SQL = `(
  (t.template_key IS NULL
     AND COALESCE(d.manual_inputs->>'documentKind', '') NOT IN ('発注書', '発注請書', '検収書', '通知書'))
  OR t.template_key NOT IN ('purchase_order', 'intl_purchase_order', 'inspection_certificate',
                            'intl_inspection_certificate', 'delivery_note', 'acceptance_certificate',
                            'service_completion_notice',
                            'royalty_statement', 'royalty_statement_pub'))`;

/** 契約に繋がっていない契約文書の共通の条件（d・t・v を使う）。 */
const UNLINKED_WHERE = `d.agreement_id IS NULL
  AND d.status NOT IN ('void', 'superseded', 'draft')
  AND ${CONTRACT_DOCUMENT_SQL}`;

/**
 * 基本契約の文書。作った基本契約書（ひな形）か、取り込んだ文書で種類が基本契約のもの。
 * 出版許諾契約書は基本契約を兼ねる（出版 IN の取引）。
 */
const MASTER_DOCUMENT_SQL = `t.template_key IN ('license_master', 'service_master', 'pub_master_individual', 'pub_master_corporate',
                                                  'license_master_v5', 'intl_license_master')
  OR COALESCE(d.manual_inputs->>'documentKind', t.label, '') LIKE '%基本契約%'
  -- 取り込んだ業務委託契約書（種別＝業務委託契約書）。基本契約か単体契約かは立てるときに選ぶ。
  OR d.manual_inputs->>'documentKind' = '業務委託契約書'`;

/** 条件書（相手と結ぶ個別の契約そのもの）。取り込んだ利用許諾契約書も同じ扱い。 */
const TERMS_DOCUMENT_SQL = `t.template_key IN ('individual_license_terms_v3', 'individual_license_terms_v4',
                                                 'pub_license_terms_v3', 'pub_license_terms_v3_annex', 'pub_license_terms_multi',
                                                 'individual_license_terms_v5', 'pub_license_terms_v5', 'pub_license_terms_v5_annex', 'pub_collected_terms_v5', 'pub_collected_license', 'pub_coauthor_license',
                                                 'intl_license_addendum')
  OR d.manual_inputs->>'documentKind' = '利用許諾契約書'`;

/** 文書から立てられる契約の役割（d・t を使う）。 */
const DOCUMENT_ROLE_SQL = `CASE WHEN (${MASTER_DOCUMENT_SQL}) THEN 'master'
                                WHEN (${TERMS_DOCUMENT_SQL}) THEN 'terms' END`;

/** 契約として登録された発注書か（単体契約・文書だけのうち、番号か件名が発注書のもの）。 */
export function isOrderAgreement(a: Pick<MapAgreement, "kind" | "agreementNo" | "title"> & { orderDocumentId?: number | null }): boolean {
  if (a.orderDocumentId) return false;   // 発注書の個別契約の器。発注書の行として出す
  if (a.kind !== "standalone" && a.kind !== "document") return false;
  return /-E?PO-|発注書|purchase_order/i.test(`${a.agreementNo ?? ""} ${a.title ?? ""}`);
}

/** 発注書の文書（d・t）。作ったもの（ひな形）と、取り込んだもの（種類＝発注書）。 */
export const ORDER_DOCUMENT_SQL = `(t.template_key IN ('purchase_order', 'intl_purchase_order')
  OR (t.template_key IS NULL AND d.manual_inputs->>'documentKind' = '発注書'))`;

/**
 * 条件明細が、発注書か条件書（個別契約）に載っているか（別名 co）。載っていれば、その文書が
 * 条件を持っている（基本契約の下の個別の取引）。
 */
const HELD_BY_DOCUMENT_SQL = `EXISTS (
  SELECT 1 FROM document_conditions hdc
    JOIN documents d ON d.id = hdc.document_id AND d.status NOT IN ('void', 'superseded')
    LEFT JOIN document_template_versions tv ON tv.id = d.template_version_id
    LEFT JOIN document_templates t ON t.id = tv.template_id
   WHERE hdc.condition_id = co.id AND (${ORDER_DOCUMENT_SQL} OR ${TERMS_DOCUMENT_SQL}))`;

const isRootKind = (kind: AgreementKind) => kind === "master" || kind === "standalone";
const isChildKind = (kind: AgreementKind) => kind === "supplement" || kind === "termination";

export const DOMAIN_LABEL: Record<AgreementDomain, string> = DOMAIN_LABELS;
const DIRECTION_LABEL = { in: "IN", out: "OUT" } as const;

const tag = (a: Pick<MapAgreement, "agreementNo" | "id">) => a.agreementNo ?? `#${a.id}`;

/** 生きている基本契約か。締結済みで、解除されていない。 */
const isLive = (a: MapAgreement) => a.status === "executed" && !a.terminatedOn;

/**
 * 取引先ひとつぶんの契約を木にする。DB を読まない（テストできるように）。
 *
 * 取引先は種別（業務委託／ライセンス）× 方向ごとに基本契約を何本も持つのがふつう。
 * primary は、その中で締結日の新しい 1 本。基本契約をまだ選んでいない画面の初期値に
 * 使うだけで、「正しい 1 本」ではない（並んでいてもずれではない）。単体契約は初期値に
 * しない（その作品・その取引だけの契約で、取引先全体の準拠契約ではない）。
 */
export function buildPartyMap(party: { id: number; name: string }, rows: MapAgreement[]): PartyMap {
  const issues: MapIssue[] = [];
  const roots: MapNode[] = [];
  const loose: MapAgreement[] = [];
  const documents: MapAgreement[] = [];

  for (const a of rows) {
    if (isRootKind(a.kind)) {
      if (a.parentId) {
        issues.push({ code: "master_with_parent", agreementId: a.id,
          message: `${tag(a)} は${KIND_LABEL[a.kind]}なのに親の契約を持っています（親を外すか、補助文書にしてください）` });
      }
      if (!a.domain) {
        issues.push({ code: "no_domain", agreementId: a.id,
          message: `${tag(a)} は種別（業務委託／ライセンス／売買／その他）が未設定です。画面によって拾われたり拾われなかったりします` });
      }
      roots.push({ ...a, children: [], primary: false });
    } else if (a.kind === "document") {
      documents.push(a);
    }
  }
  const rootIds = new Set(roots.map((r) => r.id));

  for (const a of rows) {
    if (!isChildKind(a.kind)) continue;
    if (!a.parentId) {
      issues.push({ code: "orphan", agreementId: a.id,
        message: `${tag(a)}（${KIND_LABEL[a.kind]}）に親の契約がありません` });
      loose.push(a);
      continue;
    }
    if (a.parentResolvedPartyId !== null && a.parentResolvedPartyId !== party.id) {
      issues.push({ code: "parent_party_mismatch", agreementId: a.id,
        message: `${tag(a)} の親の契約は別の取引先のものです` });
      loose.push(a);
      continue;
    }
    if (a.parentKind && !isRootKind(a.parentKind)) {
      issues.push({ code: "parent_not_master", agreementId: a.id,
        message: `${tag(a)} の親が${KIND_LABEL[a.parentKind]}です（親にできるのは基本契約か単体契約だけ）` });
      loose.push(a);
      continue;
    }
    const root = rootIds.has(a.parentId) ? roots.find((r) => r.id === a.parentId)! : null;
    if (root) root.children.push(a);
    else loose.push(a);
  }

  // domain × direction ごとに、締結日の新しい基本契約を初期値（primary）にする。
  // 同じ種別・方向に基本契約が何本もあるのはふつうの形で、ずれにはしない。
  const groups = new Map<string, MapNode[]>();
  for (const r of roots) {
    const key = `${r.domain ?? "-"}:${r.direction}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  for (const list of groups.values()) {
    const masters = list.filter(isLive).filter((r) => r.kind === "master");
    const pick = [...masters].sort((x, y) =>
      String(y.executedOn ?? "").localeCompare(String(x.executedOn ?? "")) || y.id - x.id)[0];
    if (pick) pick.primary = true;
  }

  // 発注書が契約（単体契約・文書だけ）として登録されている。発注書は文書として持つ
  // （基本契約の下の個別の取引か、基本契約なしなら発注書の約款で取引する）。契約のままだと
  // 束の発注書の欄に出ず「未作成」に見え、「契約なし」とも食い違う。
  for (const a of [...roots, ...documents]) {
    if (isOrderAgreement(a)) {
      issues.push({ code: "order_as_agreement", agreementId: a.id,
        message: `${tag(a)} は発注書ですが、契約として登録されています。「発注書（文書）に寄せる」で文書にします` });
    }
  }

  // 条件明細の載った単体契約があり、同じ向きの基本契約もある。取引は
  // （1）基本契約＋個別契約 か（2）単体契約 のどちらかなので、基本契約があるなら
  // その下の個別契約にできる（「個別契約にする」）。単体契約のままだと、文書は
  // 「基本契約なし」で出て、基本契約の条項に拠らない。
  for (const r of roots) {
    if (r.kind !== "standalone" || r.conditionCount === 0 || r.orderDocumentId) continue;
    const masters = roots.filter((m) => m.kind === "master" && m.direction === r.direction && !m.terminatedOn);
    if (!masters.length) continue;
    const which = masters.length === 1 ? `${tag(masters[0])}（基本契約）` : `基本契約が ${masters.length} 本`;
    issues.push({ code: "standalone_with_master", agreementId: r.id,
      message: `${tag(r)} は単体契約ですが、${which}があります。基本契約の下の個別契約にするなら「個別契約にする」` });
  }

  roots.sort((x, y) =>
    Number(y.primary) - Number(x.primary) ||
    String(x.domain ?? "~").localeCompare(String(y.domain ?? "~")) ||
    String(x.direction ?? "").localeCompare(String(y.direction ?? "")) || x.id - y.id);
  for (const r of roots) r.children.sort((x, y) => x.id - y.id);

  return { party, roots, loose, documents, issues, unlinked: [], looseConditions: [] };
}

// ---------------------------------------------------------------------------
// 付け替えの検査（DB を読まない）
// ---------------------------------------------------------------------------

export interface RemapInput {
  /** 変更の理由（まき直し・更新・訂正など）。契約の版（agreement_versions）に残る。 */
  reason?: string | null;
  kind?: AgreementKind;
  domain?: AgreementDomain | null;
  /** null は向きなし（文書だけの契約のときだけ）。 */
  direction?: AgreementDirection;
  parentId?: number | null;
  counterpartyId?: number;
  /**
   * 契約締結日（YYYY-MM-DD）。null で消す。
   * 未締結（下書き・交渉中）の契約に入れたら締結済みにする（日付だけ入って
   * 「交渉中」のままだと、締結済みだけを拾う画面に出てこない）。
   */
  executedOn?: string | null;
  /** 以下は CSV の一括修正から。画面の編集は使わない。 */
  title?: string;
  effectiveOn?: string | null;
  expiresOn?: string | null;
  autoRenewal?: boolean;
  counterpartyRefNo?: string | null;
}

/** 試算（書き込まずに検証だけ）のとき、トランザクションを巻き戻すための合図。 */
class DryRunRollback extends Error {
  constructor(readonly changed: string[]) { super("dry-run"); }
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface RemapCurrent {
  id: number; kind: AgreementKind; domain: AgreementDomain | null; direction: AgreementDirection;
  parentId: number | null; counterpartyId: number; resolvedPartyId: number; childCount: number;
  /** 載っている条件明細の数。向きなしにするときに見る（向きなしの契約は条件明細を持たない）。 */
  conditionCount?: number;
}

export interface RemapParent {
  id: number; kind: AgreementKind; resolvedPartyId: number;
}

/**
 * 付け替えたあとの形を決め、通らなければ理由を投げる。
 * 基本契約・単体契約・文書だけに変えたら、親は自動で外す（親を持てない種類なので）。
 */
export function planRemap(
  current: RemapCurrent, input: RemapInput,
  parent: RemapParent | null, targetResolvedPartyId: number
): { kind: AgreementKind; domain: AgreementDomain | null; direction: AgreementDirection;
     parentId: number | null; counterpartyId: number } {
  const kind = input.kind ?? current.kind;
  const domain = input.domain !== undefined ? input.domain : current.domain;
  const direction = input.direction !== undefined ? input.direction : current.direction;
  const counterpartyId = input.counterpartyId ?? current.counterpartyId;
  let parentId = input.parentId !== undefined ? input.parentId : current.parentId;
  if (!isChildKind(kind)) parentId = null;

  if (current.childCount > 0 && !isRootKind(kind)) {
    throw new DomainError("VALIDATION",
      `補助文書・解除合意が ${current.childCount} 件ぶら下がっています。先にそちらの親を付け替えてください`);
  }
  if (current.childCount > 0 && targetResolvedPartyId !== current.resolvedPartyId) {
    throw new DomainError("VALIDATION",
      "ぶら下がる補助文書・解除合意があるので、相手先は変えられません（子の相手先とずれます）");
  }
  if (isRootKind(kind) && !domain) {
    throw new DomainError("VALIDATION", "基本契約・単体契約には種別（業務委託／ライセンス／売買／その他）を選んでください");
  }
  checkDirection(kind, direction);
  if (direction === null && (current.conditionCount ?? 0) > 0) {
    throw new DomainError("VALIDATION",
      `条件明細が ${current.conditionCount} 件載っているので、向きなしにはできません（条件明細は IN／OUT のどちらかに載ります）`);
  }
  if (isChildKind(kind)) {
    if (!parentId) throw new DomainError("VALIDATION", "補助文書・解除合意は親の契約を選んでください");
    if (parentId === current.id) throw new DomainError("VALIDATION", "自分自身は親にできません");
    if (!parent) throw new DomainError("NOT_FOUND", `親の契約 ${parentId} が見つかりません`);
    if (!isRootKind(parent.kind)) {
      throw new DomainError("VALIDATION", "親にできるのは基本契約か単体契約だけです");
    }
    if (parent.resolvedPartyId !== targetResolvedPartyId) {
      throw new DomainError("VALIDATION", "親の契約と相手先が違います");
    }
  }
  return { kind, domain, direction, parentId, counterpartyId };
}

/** 締結日を入れたときの状態。未締結なら締結済みに進める。解除済み・締結済みはそのまま。 */
export function executedChange(status: string, executedOn: string | null)
  : { executedOn: string | null; status: string } {
  if (executedOn !== null && !/^\d{4}-\d{2}-\d{2}$/.test(executedOn)) {
    throw new DomainError("VALIDATION", "締結日は YYYY-MM-DD で入れてください");
  }
  const pending = status === "draft" || status === "negotiating";
  return { executedOn, status: executedOn && pending ? "executed" : status };
}

// ---------------------------------------------------------------------------
// DB
// ---------------------------------------------------------------------------

export interface RefDocument {
  id: number; documentNo: string; title: string; label: string; issuedOn: string | null;
  /** 相手方が付けた番号の控え（文書は documents.counterparty_doc_no、単体契約は agreements.counterparty_ref_no）。 */
  counterpartyNo: string | null;
}

export interface DocumentRefs {
  party: { id: number; name: string };
  /** 基本契約（単体契約は含めない）。primary は他の画面が既定で拾う1本。 */
  masters: Array<{
    id: number; agreementNo: string | null; title: string; kind: AgreementKind;
    domain: AgreementDomain | null; direction: AgreementDirection; status: string;
    executedOn: string | null; terminatedOn: string | null; primary: boolean;
    /** 文書に出る呼び方「2024年4月1日付◯◯」。 */
    datedTitle: string;
    /** 相手方が付けた契約番号の控え。 */
    counterpartyRefNo: string | null;
  }>;
  /** 決定済みの発注書。検収書の「発注番号」に選ぶ。 */
  purchaseOrders: RefDocument[];
  /**
   * 選んだ条件につながっている発注書（conditionIds を渡したときだけ）。
   * 条件が載っている単体契約（取り込んだ発注書を契約として登録したもの）と、
   * 条件に結びついた発注書の文書。purchaseOrders は作った発注書しか拾わないので、
   * 取り込んだ発注書に対する検収で番号が選べなかった。
   */
  linkedOrders: Array<RefDocument & { source: "agreement" | "document"; conditionNos: string[] }>;
  /**
   * 旧文書（選んだ条件が載っている発注台帳が引き継いでいる過去の文書。orders.supersedes_document_no）。
   * 検収書・通知書の「発注番号」に、新しい発注書の番号の代わりに選べる（自動なら新しい番号に旧番号を併記）。
   */
  legacyOrders: Array<{ documentNo: string; issuedOn: string | null; orderNo: string }>;
  /** 個別契約（条件書・取り込んだ利用許諾契約書・覚書）。計算書の「契約番号」に選ぶ。 */
  terms: RefDocument[];
}

export interface MapPartyRow {
  id: number; name: string;
  total: number; roots: number; documents: number;
  /** SQL で数えられるずれ（親なし・親の相手先違い・種別なし）。重複は詳細で見る。 */
  issues: number;
  /** 契約に繋がっていない契約文書の数。 */
  unlinked: number;
  /** 契約に載っていない条件明細の数。 */
  looseConditions: number;
  /**
   * 共著の取り分に入っている出版の条件の数（相手先は別の人＝代表。A-068）。取り分の中にいるだけの人は
   * 契約も条件の相手先も無いことがあり、数えないと一覧に出なかった（条件から条件書を作るの入口）。
   */
  shareConditions: number;
}

/**
 * 持ち主の決まっていない条件明細（取り消し・差し替え済みは数えない）。別名 co。
 * 取引の形は（1）基本契約＋個別契約（発注書・条件書が条件を持つ）か（2）単体契約（契約が
 * 条件を持つ）。次のどちらかで、発注書・条件書にも載っていないものを並べる。
 *   ・どの契約にも載っていない
 *   ・基本契約に直接載っている（基本契約は条件を持たない）
 */
const LOOSE_CONDITION_WHERE = `co.status NOT IN ('superseded', 'void')
  AND (co.agreement_id IS NULL
       OR co.agreement_id IN (SELECT id FROM agreements WHERE COALESCE(kind, 'master') = 'master'))
  AND NOT ${HELD_BY_DOCUMENT_SQL}`;

const MAP_SELECT = `
  SELECT a.id, a.agreement_no, a.title, a.kind, a.domain, a.direction, a.status, a.parent_id,
         a.executed_on, a.terminated_on, a.order_document_id,
         a.counterparty_id, p.name AS party_name, (r.party_id <> r.resolved_id) AS party_merged,
         pr.resolved_id AS parent_resolved_id, pa.kind AS parent_kind,
         (SELECT count(*) FROM conditions c WHERE c.agreement_id = a.id)::int AS condition_count,
         (SELECT count(*) FROM documents d WHERE d.agreement_id = a.id)::int AS document_count,
         (EXISTS (SELECT 1 FROM documents d WHERE d.agreement_id = a.id)
          AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.agreement_id = a.id AND d.status IN ('issued', 'draft'))) AS documents_retired,
         (SELECT (array_agg(json_build_object('id', d.id, 'documentNo', d.document_no, 'imported', d.template_version_id IS NULL,
                                              'storageUrl', d.storage_url)
                            ORDER BY (regexp_replace(COALESCE(d.document_no, ''), '-R[0-9]+$', '') = a.agreement_no) DESC,
                                     d.issued_at DESC NULLS LAST, d.id DESC))[1]
            FROM documents d
            LEFT JOIN document_template_versions dtv ON dtv.id = d.template_version_id
            LEFT JOIN document_templates dt ON dt.id = dtv.template_id
           WHERE d.status = 'issued'
             AND (d.agreement_id = a.id
                  -- 作品ごとに番号を持つ条件書は基本契約に付く。作品の個別契約からは、載っている条件で繋がる。
                  OR (dt.template_key = 'pub_license_terms_multi' AND a.kind = 'supplement'
                      AND EXISTS (SELECT 1 FROM document_conditions dc JOIN conditions c ON c.id = dc.condition_id
                                   WHERE dc.document_id = d.id AND c.agreement_id = a.id)))
             -- 基本契約の文書としては出さない（基本契約書そのものではない）。
             AND NOT (COALESCE(a.kind, 'master') = 'master' AND COALESCE(dt.template_key, '') = 'pub_license_terms_multi')
             -- 支払文書（検収書・計算書）は契約の文書ではない（基本契約に付いていても出さない）。
             AND COALESCE(dt.template_key, '') !~ 'inspection|acceptance|delivery|statement|royalty|completion') AS current_doc
    FROM agreements a
    JOIN parties p ON p.id = a.counterparty_id
    JOIN v_party_resolved r ON r.party_id = a.counterparty_id
    LEFT JOIN agreements pa ON pa.id = a.parent_id
    LEFT JOIN v_party_resolved pr ON pr.party_id = pa.counterparty_id`;

export function mapAgreementRow(row: any): MapAgreement {
  return {
    id: Number(row.id), agreementNo: str(row.agreement_no), title: String(row.title ?? ""),
    // 移行した行は kind が空のことがある。他の画面と同じく基本契約とみなす。
    kind: (str(row.kind) ?? "master") as AgreementKind,
    domain: (str(row.domain) as AgreementDomain | null) ?? null,
    direction: directionOf(row.direction),
    status: String(row.status ?? ""),
    parentId: int(row.parent_id),
    executedOn: dateStr(row.executed_on), terminatedOn: dateStr(row.terminated_on),
    counterparty: { id: Number(row.counterparty_id), name: String(row.party_name ?? ""),
                    merged: row.party_merged === true },
    parentResolvedPartyId: int(row.parent_resolved_id),
    parentKind: row.parent_id ? ((str(row.parent_kind) ?? "master") as AgreementKind) : null,
    conditionCount: Number(row.condition_count ?? 0),
    documentCount: Number(row.document_count ?? 0),
    documentsRetired: row.documents_retired === true,
    orderDocumentId: int(row.order_document_id),
    currentDocument: docRefOf(row.current_doc)
  };
}

export function docRefOf(v: unknown): MapDocRef | null {
  if (!v) return null;
  const d = (typeof v === "string" ? JSON.parse(v) : v) as Record<string, any>;
  return { id: Number(d.id), documentNo: str(d.documentNo), imported: d.imported === true, storageUrl: str(d.storageUrl) };
}

export class PartyAgreementMapService {
  constructor(private readonly database: Transactable) {}

  /** 契約を持つ取引先の一覧（統合先でまとめる）。ずれのあるものを上に。 */
  async parties(query: { keyword?: string; issuesOnly?: boolean } = {}): Promise<MapPartyRow[]> {
    const q = String(query.keyword ?? "").trim();
    try {
      // 取引先の検索は取引先の画面と同じ（名称・取引先コード・カナ・別名）。統合元に当たっても
      // 統合先を出す。打たずに開いたときは、契約か契約に繋がっていない文書のある取引先だけ。
      // 打ったときは契約の無い取引先も出す（そこから契約を登録し、文書を繋ぐ）。
      const r = await this.database.query(
        `WITH matched AS (
           SELECT DISTINCT r.resolved_id
             FROM parties p JOIN v_party_resolved r ON r.party_id = p.id
            WHERE $1 = '' OR p.name ILIKE $1 OR COALESCE(p.party_code, '') ILIKE $1
               OR COALESCE(p.name_kana, '') ILIKE $1
               OR EXISTS (SELECT 1 FROM unnest(p.aliases) al WHERE al ILIKE $1)),
         x AS (
           SELECT r.resolved_id AS party_id,
                  count(*)::int AS total,
                  count(*) FILTER (WHERE COALESCE(a.kind, 'master') IN ('master', 'standalone'))::int AS roots,
                  count(*) FILTER (WHERE a.kind = 'document')::int AS documents,
                  count(*) FILTER (
                    WHERE (a.kind IN ('supplement', 'termination') AND a.parent_id IS NULL)
                       OR (a.parent_id IS NOT NULL AND pr.resolved_id IS DISTINCT FROM r.resolved_id)
                       OR (COALESCE(a.kind, 'master') IN ('master', 'standalone') AND a.domain IS NULL)
                       OR (COALESCE(a.kind, 'master') IN ('master', 'standalone') AND a.parent_id IS NOT NULL)
                  )::int AS issues
             FROM agreements a
             JOIN v_party_resolved r ON r.party_id = a.counterparty_id
             LEFT JOIN agreements pa ON pa.id = a.parent_id
             LEFT JOIN v_party_resolved pr ON pr.party_id = pa.counterparty_id
            GROUP BY r.resolved_id),
         u AS (
           SELECT r.resolved_id AS party_id, count(*)::int AS unlinked
             FROM documents d
             JOIN v_document_display v ON v.document_id = d.id
             JOIN v_party_resolved r ON r.party_id = v.counterparty_id
             LEFT JOIN document_template_versions tv ON tv.id = d.template_version_id
             LEFT JOIN document_templates t ON t.id = tv.template_id
            WHERE ${UNLINKED_WHERE}
            GROUP BY r.resolved_id),
         lc AS (
           SELECT r.resolved_id AS party_id, count(*)::int AS loose_conditions
             FROM conditions co
             JOIN v_party_resolved r ON r.party_id = co.counterparty_id
            WHERE ${LOOSE_CONDITION_WHERE}
            GROUP BY r.resolved_id),
         sc AS (
           -- 共著の取り分（系列でいちばん新しい組）に入っている、有効か予約の出版の条件。代表がその人自身の
           -- 条件と、代表が分配する条件（distribution = representative）、許諾者経由の取り分は数えない（party-terms.ts と同じ見方）。
           SELECT r.resolved_id AS party_id, count(DISTINCT c.id)::int AS share_conditions
             FROM conditions c
             JOIN condition_shares s ON s.condition_id = (
                    SELECT max(cs.condition_id) FROM condition_shares cs JOIN conditions x ON x.id = cs.condition_id
                     WHERE COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id))
             JOIN v_party_resolved r ON r.party_id = s.party_id
             JOIN v_party_resolved rc ON rc.party_id = c.counterparty_id
            WHERE c.direction = 'in' AND c.kind = 'license' AND c.status IN ('active', 'scheduled')
              AND c.usage_type = ANY($3::text[])
              AND COALESCE(to_jsonb(c) ->> 'distribution', 'direct') <> 'representative'
              AND rc.resolved_id <> r.resolved_id
              AND NOT COALESCE((to_jsonb(s) ->> 'via_counterparty')::boolean, false)
            GROUP BY r.resolved_id)
         SELECT rp.id AS party_id, rp.name,
                COALESCE(x.total, 0) AS total, COALESCE(x.roots, 0) AS roots,
                COALESCE(x.documents, 0) AS documents, COALESCE(x.issues, 0) AS issues,
                COALESCE(u.unlinked, 0) AS unlinked,
                COALESCE(lc.loose_conditions, 0) AS loose_conditions,
                COALESCE(sc.share_conditions, 0) AS share_conditions
           FROM matched m
           JOIN parties rp ON rp.id = m.resolved_id
           LEFT JOIN x ON x.party_id = m.resolved_id
           LEFT JOIN u ON u.party_id = m.resolved_id
           LEFT JOIN lc ON lc.party_id = m.resolved_id
           LEFT JOIN sc ON sc.party_id = m.resolved_id
          WHERE ($1 <> '' OR COALESCE(x.total, 0) > 0 OR COALESCE(u.unlinked, 0) > 0
                 OR COALESCE(lc.loose_conditions, 0) > 0 OR COALESCE(sc.share_conditions, 0) > 0)
            AND ($2::boolean = false OR COALESCE(x.issues, 0) > 0 OR COALESCE(u.unlinked, 0) > 0
                 OR COALESCE(lc.loose_conditions, 0) > 0)
          ORDER BY (COALESCE(x.issues, 0) > 0 OR COALESCE(u.unlinked, 0) > 0
                    OR COALESCE(lc.loose_conditions, 0) > 0) DESC, rp.name
          LIMIT 500`,
        [q ? `%${q}%` : "", query.issuesOnly === true, [...PUB_TERMS_USAGES]]);
      return (r.rows as any[]).map((row) => ({
        id: Number(row.party_id), name: String(row.name ?? ""),
        total: Number(row.total ?? 0), roots: Number(row.roots ?? 0),
        documents: Number(row.documents ?? 0), issues: Number(row.issues ?? 0),
        unlinked: Number(row.unlinked ?? 0),
        looseConditions: Number(row.loose_conditions ?? 0),
        shareConditions: Number(row.share_conditions ?? 0)
      }));
    } catch (error) { throw translate(error); }
  }

  /** 取引先ひとつぶんのマップ。統合元に付いている契約も含める（件数の上限なし）。 */
  async forParty(partyId: number): Promise<PartyMap | null> {
    try {
      const pr = await this.database.query(
        "SELECT resolved_id, resolved_name FROM v_party_resolved WHERE party_id = $1", [partyId]);
      const head = pr.rows[0] as any;
      if (!head) return null;
      const resolvedId = Number(head.resolved_id);
      const r = await this.database.query(
        `${MAP_SELECT}
          WHERE r.resolved_id = $1
            -- 発注書の個別契約の器は、下の発注書の行として出す（契約の木には並べない）。
            AND a.order_document_id IS NULL
          ORDER BY COALESCE(a.parent_id, a.id), a.parent_id NULLS FIRST, a.id`, [resolvedId]);
      const map = buildPartyMap({ id: resolvedId, name: String(head.resolved_name ?? "") },
                                (r.rows as any[]).map(mapAgreementRow));
      const docs = await this.database.query(
        `SELECT d.id, d.document_no, d.status, d.issued_at, v.title, d.manual_inputs->>'title' AS manual_title,
                COALESCE(t.label, d.manual_inputs->>'documentKind', '文書') AS label,
                ${DOCUMENT_ROLE_SQL} AS role,
                (SELECT count(*)::int FROM document_conditions dc WHERE dc.document_id = d.id) AS condition_count
           FROM documents d
           JOIN v_document_display v ON v.document_id = d.id
           JOIN v_party_resolved r ON r.party_id = v.counterparty_id
           LEFT JOIN document_template_versions tv ON tv.id = d.template_version_id
           LEFT JOIN document_templates t ON t.id = tv.template_id
          WHERE r.resolved_id = $1 AND ${UNLINKED_WHERE}
          ORDER BY d.issued_at DESC NULLS LAST, d.id DESC`, [resolvedId]);
      map.unlinked = (docs.rows as any[]).map((d) => ({
        id: Number(d.id), documentNo: str(d.document_no), label: String(d.label ?? "文書"),
        title: str(d.manual_title) ?? str(d.title), status: String(d.status ?? ""), issuedOn: dateStr(d.issued_at),
        role: d.role === "master" || d.role === "terms" ? d.role : null,
        conditionCount: Number(d.condition_count ?? 0)
      }));
      const conds = await this.database.query(
        `SELECT co.id, co.condition_no, co.name, co.kind, co.direction, co.status, co.term_start,
                w.title AS work_title, ma.agreement_no AS master_no
           FROM conditions co
           JOIN v_party_resolved r ON r.party_id = co.counterparty_id
           LEFT JOIN works w ON w.id = co.work_id
           LEFT JOIN agreements ma ON ma.id = co.agreement_id
          WHERE r.resolved_id = $1 AND ${LOOSE_CONDITION_WHERE}
          ORDER BY co.direction, co.id DESC`, [resolvedId]);
      map.looseConditions = (conds.rows as any[]).map((c) => ({
        id: Number(c.id), conditionNo: str(c.condition_no), name: String(c.name ?? ""),
        kind: String(c.kind ?? ""), direction: c.direction === "out" ? "out" : "in",
        status: String(c.status ?? ""), workTitle: str(c.work_title), termStart: dateStr(c.term_start),
        masterNo: str(c.master_no)
      }));
      const all = await this.database.query(
        `SELECT co.id, co.condition_no, co.name, co.kind, co.direction, co.status, co.agreement_id, w.title AS work_title,
                co.pricing_model, co.rate_ppm, co.flat_amount, co.currency,
                COALESCE((SELECT json_agg(json_build_object('id', d.id, 'documentNo', d.document_no, 'status', d.status) ORDER BY d.id)
                            FROM document_conditions dc JOIN documents d ON d.id = dc.document_id
                           WHERE dc.condition_id = co.id AND d.status IN ('issued', 'draft')), '[]') AS docs
           FROM conditions co
           JOIN v_party_resolved r ON r.party_id = co.counterparty_id
           LEFT JOIN works w ON w.id = co.work_id
          WHERE r.resolved_id = $1 AND co.status NOT IN ('superseded', 'void')
          ORDER BY co.direction, co.condition_no NULLS LAST, co.id`, [resolvedId]);
      map.conditions = (all.rows as any[]).map((c) => ({
        id: Number(c.id), conditionNo: str(c.condition_no), name: String(c.name ?? ""),
        kind: String(c.kind ?? ""), direction: c.direction === "out" ? "out" : "in", status: String(c.status ?? ""),
        workTitle: str(c.work_title), agreementId: int(c.agreement_id),
        category: conditionCategory(str(c.kind), str(c.name)),
        pricingModel: String(c.pricing_model ?? "none"), ratePpm: int(c.rate_ppm), flatAmount: int(c.flat_amount),
        currency: String(c.currency ?? "JPY").trim() || "JPY",
        documents: ((Array.isArray(c.docs) ? c.docs : JSON.parse(String(c.docs ?? "[]"))) as Array<Record<string, any>>)
          .map((d) => ({ id: Number(d.id), documentNo: str(d.documentNo), status: String(d.status ?? "") }))
      }));
      // 共著の取り分：この取引先が受取人の条件（相手先は代表）。条件明細は代表の契約に載っているので、上の一覧には出ない。
      // 出さないと、この人宛ての契約書が「条件なし」になり、この人の計算書・支払がどの条件の分かを辿れない。
      // 代表が分配する条件・許諾者経由の取り分は、この人宛ての紙を作らないので出さない（party-terms.ts と同じ）。
      const PAYEE = "(SELECT x.party_id FROM v_party_resolved x WHERE x.resolved_id = $1)";
      const shared = await this.database.query(
        `SELECT co.id, co.condition_no, co.name, co.kind, co.direction, co.status, w.title AS work_title,
                co.pricing_model, co.rate_ppm, co.flat_amount, co.currency, s.share_ppm, s.party_id AS payee_id, owner.name AS owner_name,
                (SELECT a.id FROM documents d
                   JOIN agreements a ON a.id = d.agreement_id
                   JOIN document_conditions dc ON dc.document_id = d.id
                   JOIN conditions x ON x.id = dc.condition_id
                  WHERE COALESCE(x.series_id, x.id) = COALESCE(co.series_id, co.id)
                    AND d.status = 'issued' AND a.order_document_id IS NULL
                    AND a.counterparty_id IN ${PAYEE}
                  ORDER BY (a.terminated_on IS NULL) DESC, d.issued_at DESC NULLS LAST, d.id DESC LIMIT 1) AS payee_agreement_id,
                COALESCE((SELECT json_agg(json_build_object('id', d.id, 'documentNo', d.document_no, 'status', d.status) ORDER BY d.id)
                            FROM document_conditions dc JOIN documents d ON d.id = dc.document_id
                           WHERE dc.condition_id = co.id AND d.status IN ('issued', 'draft')
                             AND CASE WHEN d.manual_inputs->>'_payeePartyId' ~ '^[0-9]+$'
                                      THEN (d.manual_inputs->>'_payeePartyId')::bigint END IN ${PAYEE}), '[]') AS docs
           FROM condition_shares s
           JOIN conditions h ON h.id = s.condition_id
           JOIN conditions co ON COALESCE(co.series_id, co.id) = COALESCE(h.series_id, h.id)
           LEFT JOIN works w ON w.id = co.work_id
           LEFT JOIN parties owner ON owner.id = co.counterparty_id
          WHERE s.party_id IN ${PAYEE} AND co.counterparty_id NOT IN ${PAYEE}
            AND co.status NOT IN ('superseded', 'void')
            AND COALESCE(to_jsonb(co) ->> 'distribution', 'direct') <> 'representative'
            AND NOT COALESCE((to_jsonb(s) ->> 'via_counterparty')::boolean, false)
          ORDER BY co.condition_no NULLS LAST, co.id`, [resolvedId]);
      const own = new Set(map.conditions.map((c) => c.id));
      for (const c of shared.rows as any[]) {
        if (own.has(Number(c.id))) continue;
        own.add(Number(c.id));
        map.conditions.push({
          id: Number(c.id), conditionNo: str(c.condition_no), name: String(c.name ?? ""),
          kind: String(c.kind ?? ""), direction: c.direction === "out" ? "out" : "in", status: String(c.status ?? ""),
          workTitle: str(c.work_title), agreementId: int(c.payee_agreement_id),
          category: conditionCategory(str(c.kind), str(c.name)),
          pricingModel: String(c.pricing_model ?? "none"), ratePpm: int(c.rate_ppm), flatAmount: int(c.flat_amount),
          currency: String(c.currency ?? "JPY").trim() || "JPY",
          documents: ((Array.isArray(c.docs) ? c.docs : JSON.parse(String(c.docs ?? "[]"))) as Array<Record<string, any>>)
            .map((d) => ({ id: Number(d.id), documentNo: str(d.documentNo), status: String(d.status ?? "") })),
          share: { ppm: Number(c.share_ppm ?? 0), ownerName: str(c.owner_name), partyId: c.payee_id == null ? null : Number(c.payee_id) }
        });
      }
      const shareIds = map.conditions.filter((c) => c.share).map((c) => c.id);
      // 支払文書（実績を決済する文書）：条件明細に載っている（document_conditions）か、実績が結びつく（condition_events）もの。
      // 共著の取り分の行には、この人宛ての計算書だけを出す（代表やほかの共著者の計算書を混ぜない）。
      const ids = map.conditions.map((c) => c.id);
      const settle = ids.length ? await this.database.query(
        // 条件明細は改訂の系列で見る：改訂（-R2）すると条件明細の id が替わるが、計算書・実績は旧い版の id に結ばれたまま。
        // id で突き合わせると、改訂した条件の行から計算書・支払が消える（共著の取り分の行で起きた）。
        `WITH cur AS (SELECT c.id, COALESCE(c.series_id, c.id) AS s FROM conditions c WHERE c.id = ANY($1::bigint[])),
              links AS (
           SELECT dc.document_id, cur.id AS condition_id, true AS direct
             FROM document_conditions dc JOIN conditions x ON x.id = dc.condition_id
             JOIN cur ON cur.s = COALESCE(x.series_id, x.id)
           UNION
           SELECT ce.document_id, cur.id, false
             FROM condition_events ce JOIN conditions x ON x.id = ce.condition_id
             JOIN cur ON cur.s = COALESCE(x.series_id, x.id)
            WHERE ce.document_id IS NOT NULL)
         SELECT d.id, d.document_no, d.status, d.issued_at, t.template_key, t.label,
                array_agg(DISTINCT l.condition_id ORDER BY l.condition_id) AS condition_ids,
                COALESCE(array_agg(DISTINCT l.condition_id ORDER BY l.condition_id) FILTER (WHERE l.direct), '{}') AS linked_ids
           FROM links l
           JOIN documents d ON d.id = l.document_id
           JOIN document_template_versions tv ON tv.id = d.template_version_id
           JOIN document_templates t ON t.id = tv.template_id
          WHERE d.status IN ('issued', 'draft') AND t.template_key ~ $2
            AND (NOT (l.condition_id = ANY($3::bigint[]))
                 OR CASE WHEN d.manual_inputs->>'_payeePartyId' ~ '^[0-9]+$'
                         THEN (d.manual_inputs->>'_payeePartyId')::bigint END IN (SELECT x.party_id FROM v_party_resolved x WHERE x.resolved_id = $4)
                 OR EXISTS (SELECT 1 FROM statements st
                             JOIN conditions sx ON sx.id = st.condition_id
                            WHERE st.document_id = d.id
                              AND COALESCE(sx.series_id, sx.id) = (SELECT cur.s FROM cur WHERE cur.id = l.condition_id)
                               AND st.payee_party_id IN (SELECT x.party_id FROM v_party_resolved x WHERE x.resolved_id = $4)))
          GROUP BY d.id, d.document_no, d.status, d.issued_at, t.template_key, t.label
          ORDER BY d.issued_at NULLS LAST, d.id`, [ids, SETTLEMENT_TEMPLATE_PATTERN.source, shareIds, resolvedId]) : { rows: [] };
      map.settlements = (settle.rows as any[]).map((d) => ({
        id: Number(d.id), documentNo: str(d.document_no), label: String(d.label ?? "文書"), templateKey: String(d.template_key),
        category: /royalty|statement/.test(String(d.template_key)) ? "license" : "service",
        status: String(d.status), issuedOn: dateStr(d.issued_at),
        conditionIds: (d.condition_ids as unknown[] ?? []).map(Number),
        linkedConditionIds: (d.linked_ids as unknown[] ?? []).map(Number)
      }));
      const pays = ids.length ? await this.database.query(
        // 支払の割当ても改訂の系列で見る（割当ては旧い版の条件明細に結ばれたまま）。
        `WITH cur AS (SELECT c.id, COALESCE(c.series_id, c.id) AS s FROM conditions c WHERE c.id = ANY($1::bigint[]))
         SELECT p.id, p.payment_no, p.status, p.amount, p.currency, p.due_on, p.paid_on,
                array_agg(DISTINCT cur.id ORDER BY cur.id) AS condition_ids,
                array_remove(array_agg(DISTINCT ce.document_id), NULL) AS document_ids,
                (SELECT json_agg(json_build_object(
                          'conditionId', COALESCE((SELECT k.id FROM cur k JOIN conditions z ON z.id = x.condition_id
                                                    WHERE k.s = COALESCE(z.series_id, z.id) ORDER BY k.id DESC LIMIT 1), x.condition_id),
                          'eventId', x.event_id, 'amount', x.amount) ORDER BY x.id)
                   FROM payment_allocations x WHERE x.payment_id = p.id) AS allocs
           FROM payments p
           JOIN payment_allocations pa ON pa.payment_id = p.id
           JOIN conditions pc ON pc.id = pa.condition_id
           JOIN cur ON cur.s = COALESCE(pc.series_id, pc.id)
           LEFT JOIN condition_events ce ON ce.id = pa.event_id
          WHERE p.status <> 'canceled'
            -- 共著の取り分の行には、この人への支払だけ。
            AND (NOT (cur.id = ANY($2::bigint[]))
                 OR p.party_id IN (SELECT x.party_id FROM v_party_resolved x WHERE x.resolved_id = $3))
          GROUP BY p.id
          ORDER BY COALESCE(p.paid_on, p.due_on) NULLS LAST, p.id`, [ids, shareIds, resolvedId]) : { rows: [] };
      const settlementIds = new Set(map.settlements.map((d) => d.id));
      map.payments = (pays.rows as any[]).map((p) => ({
        id: Number(p.id), paymentNo: str(p.payment_no), status: String(p.status),
        amount: Number(p.amount ?? 0), currency: String(p.currency ?? "JPY").trim() || "JPY",
        dueOn: dateStr(p.due_on), paidOn: dateStr(p.paid_on),
        conditionIds: (p.condition_ids as unknown[] ?? []).map(Number),
        documentIds: (p.document_ids as unknown[] ?? []).map(Number).filter((id) => settlementIds.has(id)),
        allocations: allocationsOf(p.allocs)
      }));
      // 基本契約に直接載っている条件は「ずれ」。基本契約は条件を持たず、発注書・条件書が持つ。
      const direct = new Map<string, number>();
      for (const c of map.looseConditions) if (c.masterNo) direct.set(c.masterNo, (direct.get(c.masterNo) ?? 0) + 1);
      for (const [no, n] of direct) {
        const root = map.roots.find((x) => x.agreementNo === no);
        if (root) {
          map.issues.push({ code: "master_holds_conditions", agreementId: root.id,
            message: `${no}（基本契約）に直接、条件明細が ${n} 本あります。条件明細を持つのは個別契約（条件書・発注書）か単体契約で、基本契約は個別契約を持ちます。下の「持ち主の決まっていない条件明細」で発注書に紐づけるか、個別契約・単体契約に載せてください` });
        }
      }
      // 発注書。載っている条件がそろって同じ基本契約なら、その基本契約の下に並べる。
      const orders = await this.database.query(
        `SELECT d.id, d.document_no, d.status, d.issued_at, COALESCE(d.manual_inputs->>'title', v.title) AS title,
                (d.template_version_id IS NULL) AS imported, d.storage_url,
                oa.id AS order_agreement_id, oa.parent_id AS order_agreement_parent,
                COALESCE(json_agg(json_build_object('id', co.id, 'conditionNo', co.condition_no, 'name', co.name,
                                                    'agreementId', co.agreement_id,
                                                    'rootId', cm.id) ORDER BY dc.line_no)
                         FILTER (WHERE co.id IS NOT NULL), '[]') AS conds
           FROM documents d
           JOIN v_document_display v ON v.document_id = d.id
           LEFT JOIN document_template_versions tv ON tv.id = d.template_version_id
           LEFT JOIN document_templates t ON t.id = tv.template_id
           LEFT JOIN agreements oa ON oa.order_document_id = d.id
           LEFT JOIN document_conditions dc ON dc.document_id = d.id
           LEFT JOIN conditions co ON co.id = dc.condition_id
           ${rootAgreementJoin("co", "cm")}
          WHERE d.status NOT IN ('void', 'superseded') AND ${ORDER_DOCUMENT_SQL}
            AND (v.counterparty_id IN (SELECT party_id FROM v_party_resolved WHERE resolved_id = $1)
                 OR co.counterparty_id IN (SELECT party_id FROM v_party_resolved WHERE resolved_id = $1))
          GROUP BY d.id, d.document_no, d.status, d.issued_at, d.manual_inputs, v.title, d.template_version_id, d.storage_url, oa.id, oa.parent_id
          ORDER BY d.issued_at DESC NULLS LAST, d.id DESC`, [resolvedId]);
      const masterIds = new Set(map.roots.filter((x) => x.kind === "master").map((x) => x.id));
      map.orders = (orders.rows as any[]).map((o) => {
        const conds = (Array.isArray(o.conds) ? o.conds : JSON.parse(String(o.conds ?? "[]"))) as Array<Record<string, any>>;
        // 発注書の基本契約は、器（個別契約）の親。器がまだ無い発注書（決定前・移行前）は、
        // 載っている条件の契約の根（個別契約ならその親）がそろって 1 本の基本契約のとき。
        const orderAgreementId = int(o.order_agreement_id);
        const orderParent = int(o.order_agreement_parent);
        const agreements = [...new Set(conds.map((c) => c.rootId ?? c.agreementId ?? null))];
        const one = orderAgreementId ? orderParent : agreements.length === 1 ? agreements[0] : null;
        return {
          id: Number(o.id), documentNo: str(o.document_no), title: str(o.title), status: String(o.status),
          issuedOn: dateStr(o.issued_at), imported: o.imported === true, storageUrl: str(o.storage_url),
          masterId: one !== null && masterIds.has(Number(one)) ? Number(one) : null,
          agreementId: orderAgreementId,
          conditions: conds.map((c) => ({ id: Number(c.id), conditionNo: str(c.conditionNo), name: String(c.name ?? "") }))
        };
      });
      return map;
    } catch (error) { throw translate(error); }
  }

  /**
   * CSV の一括修正用に書き出す行。全件（取引先を渡せばその取引先の分）。
   * ずれと既定は画面と同じ判定（buildPartyMap）を取引先ごとに通して付ける。
   */
  async exportRows(query: { partyId?: number | null } = {}): Promise<AgreementCsvRow[]> {
    try {
      const resolvedId = query.partyId
        ? int(((await this.database.query(
            "SELECT resolved_id FROM v_party_resolved WHERE party_id = $1", [query.partyId])).rows[0] as any)?.resolved_id)
        : null;
      if (query.partyId && !resolvedId) throw new DomainError("NOT_FOUND", `取引先 ${query.partyId} が見つかりません`);
      const r = await this.database.query(
        `SELECT a.id, a.agreement_no, a.title, a.kind, a.domain, a.direction, a.status, a.parent_id,
                a.executed_on, a.effective_on, a.expires_on, a.auto_renewal, a.counterparty_ref_no,
                a.terminated_on, a.counterparty_id, p.name AS party_name,
                (r.party_id <> r.resolved_id) AS party_merged,
                r.resolved_id, r.resolved_name, rp.party_code AS resolved_code,
                pa.agreement_no AS parent_no, pr.resolved_id AS parent_resolved_id, pa.kind AS parent_kind
           FROM agreements a
           JOIN parties p ON p.id = a.counterparty_id
           JOIN v_party_resolved r ON r.party_id = a.counterparty_id
           JOIN parties rp ON rp.id = r.resolved_id
           LEFT JOIN agreements pa ON pa.id = a.parent_id
           LEFT JOIN v_party_resolved pr ON pr.party_id = pa.counterparty_id
          WHERE ($1::bigint IS NULL OR r.resolved_id = $1)
          ORDER BY r.resolved_name, COALESCE(a.parent_id, a.id), a.parent_id NULLS FIRST, a.id`,
        [resolvedId]);
      const rows = r.rows as any[];
      // 取引先ごとに画面と同じ判定を通す。
      const byParty = new Map<number, any[]>();
      for (const row of rows) {
        const key = Number(row.resolved_id);
        byParty.set(key, [...(byParty.get(key) ?? []), row]);
      }
      const primary = new Set<number>();
      const issues = new Map<number, string[]>();
      for (const [pid, list] of byParty) {
        const map = buildPartyMap({ id: pid, name: String(list[0].resolved_name ?? "") }, list.map(mapAgreementRow));
        for (const root of map.roots) if (root.primary) primary.add(root.id);
        for (const i of map.issues) issues.set(i.agreementId, [...(issues.get(i.agreementId) ?? []), i.message]);
      }
      return rows.map((row) => {
        const a = mapAgreementRow(row);
        return {
          id: a.id, agreementNo: a.agreementNo,
          partyName: String(row.resolved_name ?? ""), partyCode: str(row.resolved_code),
          title: a.title, kind: a.kind, domain: a.domain, direction: a.direction,
          parentNo: str(row.parent_no) ?? (a.parentId ? `#${a.parentId}` : null),
          executedOn: a.executedOn, effectiveOn: dateStr(row.effective_on), expiresOn: dateStr(row.expires_on),
          autoRenewal: row.auto_renewal === true, counterpartyRefNo: str(row.counterparty_ref_no),
          status: a.status, primary: primary.has(a.id), issues: issues.get(a.id) ?? []
        };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 文書フォームで選ぶ値。基本契約（このマップの木の根）・発注書番号・個別契約番号。
   *
   * 文書フォームはこれまで契約一覧を 300 件取ってから画面で取引先に絞っていた
   * （統合元の契約が落ち、補助文書や文書だけも並んでいた）。マップと同じ引き方にする。
   */
  async documentRefs(partyId: number, conditionIds: number[] = []): Promise<DocumentRefs | null> {
    const map = await this.forParty(partyId);
    if (!map) return null;
    try {
      const docs = await this.database.query(
        `SELECT d.id, d.document_no, d.issued_at, v.title, d.counterparty_doc_no,
                t.template_key, COALESCE(t.label, d.manual_inputs->>'documentKind') AS label
           FROM documents d
           JOIN v_document_display v ON v.document_id = d.id
           LEFT JOIN document_template_versions tv ON tv.id = d.template_version_id
           LEFT JOIN document_templates t ON t.id = tv.template_id
          WHERE v.counterparty_id IN (SELECT party_id FROM v_party_resolved WHERE resolved_id = $1)
            AND d.document_no IS NOT NULL
            AND d.status NOT IN ('void', 'superseded', 'draft')
            AND (t.template_key IN ('purchase_order', 'intl_purchase_order')
                 OR t.template_key = ANY($2::text[])
                 OR d.manual_inputs->>'documentKind' = ANY($3::text[]))
          ORDER BY d.issued_at DESC NULLS LAST, d.id DESC
          LIMIT 300`,
        [map.party.id, TERMS_TEMPLATES, TERMS_IMPORT_KINDS]);
      const rows = (docs.rows as any[]).map((d) => ({
        id: Number(d.id), documentNo: String(d.document_no), title: String(d.title ?? ""),
        label: String(d.label ?? "文書"), issuedOn: dateStr(d.issued_at), counterpartyNo: str(d.counterparty_doc_no),
        isOrder: d.template_key === "purchase_order" || d.template_key === "intl_purchase_order"
      }));
      const linkedOrders = conditionIds.length ? await this.linkedOrders(conditionIds) : [];
      const legacyOrders = conditionIds.length ? await this.legacyOrders(conditionIds) : [];
      // 基本契約の相手方番号の控え（A-072。引用するとき 当社／相手方／両方 を選べる）。
      const theirNos = new Map<number, string>();
      const masterIds = map.roots.filter((r) => r.kind === "master").map((r) => r.id);
      if (masterIds.length) {
        const t = await this.database.query(
          "SELECT id, counterparty_ref_no FROM agreements WHERE id = ANY($1::bigint[]) AND counterparty_ref_no IS NOT NULL", [masterIds]);
        for (const row of t.rows as Array<{ id: number; counterparty_ref_no: string }>) theirNos.set(Number(row.id), String(row.counterparty_ref_no).trim());
      }
      return {
        party: map.party,
        // 文書の「基本契約」に出せるのは基本契約だけ（単体契約は基本契約なし扱い）。
        masters: map.roots.filter((r) => r.kind === "master").map((r) => ({
          id: r.id, agreementNo: r.agreementNo, title: r.title, kind: r.kind, domain: r.domain,
          direction: r.direction, status: r.status, executedOn: r.executedOn, terminatedOn: r.terminatedOn,
          primary: r.primary, datedTitle: agreementDatedTitle(r.title, r.executedOn) ?? r.title,
          counterpartyRefNo: theirNos.get(r.id) ?? null
        })),
        purchaseOrders: rows.filter((d) => d.isOrder).map(({ isOrder: _, ...d }) => d),
        terms: rows.filter((d) => !d.isOrder).map(({ isOrder: _, ...d }) => d),
        linkedOrders,
        legacyOrders
      };
    } catch (error) { throw translate(error); }
  }

  /** 旧文書：条件（どの版でも）が載っている発注台帳が引き継いでいる過去の文書の番号。 */
  private async legacyOrders(conditionIds: number[]): Promise<DocumentRefs["legacyOrders"]> {
    try {
      const r = await this.database.query(
        `SELECT DISTINCT COALESCE(o.supersedes_document_no, pd.document_no) AS no, o.order_no,
                COALESCE(o.supersedes_issued_on, (pd.issued_at AT TIME ZONE 'Asia/Tokyo')::date) AS issued_on
           FROM conditions w
           JOIN conditions x ON COALESCE(x.series_id, x.id) = COALESCE(w.series_id, w.id)
           JOIN order_lines ol ON ol.condition_id = x.id
           JOIN orders o ON o.id = ol.order_id AND o.state <> 'void'
           LEFT JOIN documents pd ON pd.id = o.supersedes_document_id
          WHERE w.id = ANY($1::bigint[]) AND COALESCE(o.supersedes_document_no, pd.document_no) IS NOT NULL
         UNION
         -- 旧文書を結んでいない台帳：条件がもとの単体契約に載っていて、番号が台帳の発注番号と違えば、それが旧番号。
         SELECT DISTINCT a.agreement_no AS no, o.order_no, a.executed_on AS issued_on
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
          ORDER BY 1`, [conditionIds]);
      return (r.rows as any[]).map((x) => ({ documentNo: String(x.no), issuedOn: dateStr(x.issued_on), orderNo: String(x.order_no ?? "") }));
    } catch { return []; }
  }

  /**
   * 条件につながっている発注書。条件が載っている単体契約（基本契約・補助文書は除く）と、
   * 条件（同じ系列の版を含む）に結びついた発注書の文書（作ったもの・取り込んだもの）。
   */
  private async linkedOrders(conditionIds: number[]): Promise<DocumentRefs["linkedOrders"]> {
    const r = await this.database.query(
      `WITH wanted AS (
         SELECT y.id, y.condition_no, COALESCE(y.series_id, y.id) AS series
           FROM conditions y WHERE y.id = ANY($1::bigint[])
       )
       SELECT 'agreement' AS source, a.id, a.agreement_no AS no, a.title, a.counterparty_ref_no AS their_no,
              a.executed_on AS issued_on, array_agg(DISTINCT w.condition_no) AS condition_nos
         FROM wanted w
         JOIN conditions c ON c.id = w.id
         JOIN agreements a ON a.id = c.agreement_id
        WHERE COALESCE(a.kind, 'master') IN ('standalone', 'document')
          AND a.agreement_no IS NOT NULL
          AND COALESCE(a.status, '') NOT IN ('void', 'superseded')
        GROUP BY a.id, a.agreement_no, a.title, a.counterparty_ref_no, a.executed_on
       UNION ALL
       SELECT 'document' AS source, d.id, d.document_no AS no, v.title, d.counterparty_doc_no AS their_no,
              d.issued_at::date AS issued_on, array_agg(DISTINCT w.condition_no) AS condition_nos
         FROM wanted w
         JOIN conditions x ON COALESCE(x.series_id, x.id) = w.series
         JOIN document_conditions dc ON dc.condition_id = x.id
         JOIN documents d ON d.id = dc.document_id
         JOIN v_document_display v ON v.document_id = d.id
         LEFT JOIN document_template_versions tv ON tv.id = d.template_version_id
         LEFT JOIN document_templates t ON t.id = tv.template_id
        WHERE d.document_no IS NOT NULL
          AND d.status NOT IN ('void', 'superseded', 'draft')
          AND (t.template_key IN ('purchase_order', 'intl_purchase_order')
               OR COALESCE(d.manual_inputs->>'documentKind', t.label, '') LIKE '%発注%')
        GROUP BY d.id, d.document_no, v.title, d.counterparty_doc_no, d.issued_at
        ORDER BY issued_on DESC NULLS LAST, id DESC`, [conditionIds]);
    const seen = new Set<string>();
    return (r.rows as any[]).flatMap((row) => {
      const no = String(row.no);
      if (seen.has(no)) return [];
      seen.add(no);
      return [{
        id: Number(row.id), documentNo: no, title: String(row.title ?? ""),
        label: row.source === "agreement" ? "単体契約" : "発注書",
        issuedOn: dateStr(row.issued_on), counterpartyNo: str(row.their_no),
        source: row.source === "agreement" ? "agreement" as const : "document" as const,
        conditionNos: ((row.condition_nos ?? []) as unknown[]).filter(Boolean).map(String)
      }];
    });
  }

  /**
   * 単体契約を、基本契約の下の個別契約にする（順位を落とす）。
   *
   * 取引の形は（1）基本契約＋個別契約 か（2）単体契約。条件書を先に結び、あとから
   * 基本契約を結んだ相手は、条件書が単体契約のまま残る。ここで基本契約の下に入れ、
   * 載っていた条件明細を基本契約の明細に移す（条件書を決定したときに基本契約の下へ
   * 起こすのと同じ形。agreements/auto.ts）。番号は振り直さない（紙に刷ってある）。
   */
  async demoteToIndividual(id: number, target: number | { masterDocumentId: number }, actor: string)
    : Promise<{ conditionsMoved: number; masterId: number; masterNo: string | null; masterCreated: boolean }> {
    try {
      return await inTransaction(this.database, async (client) => {
        // 親は既にある基本契約か、この契約に繋いでいる基本契約の文書（契約にまだなっていない紙）。
        let masterCreated = false;
        const masterId = typeof target === "number"
          ? target
          : await this.masterFromDocument(client, id, target.masterDocumentId, actor).then((r) => {
              masterCreated = r.created; return r.id;
            });
        const r = await client.query(
          `SELECT a.id, a.agreement_no, a.kind, a.direction, a.domain, a.parent_id, r.resolved_id,
                  (SELECT count(*) FROM agreements k WHERE k.parent_id = a.id)::int AS child_count
             FROM agreements a JOIN v_party_resolved r ON r.party_id = a.counterparty_id
            WHERE a.id = $1 FOR UPDATE OF a`, [id]);
        const a = r.rows[0] as any;
        if (!a) throw new DomainError("NOT_FOUND", `契約 ${id} が見つかりません`);
        if ((str(a.kind) ?? "master") !== "standalone") {
          throw new DomainError("VALIDATION", "個別契約にできるのは単体契約だけです");
        }
        if (Number(a.child_count) > 0) {
          throw new DomainError("VALIDATION",
            `この単体契約の下に覚書・解除合意が ${a.child_count} 件あります。先にそちらの親を基本契約に付け替えてください`);
        }
        const mr = await client.query(
          `SELECT a.id, a.agreement_no, a.kind, a.direction, a.domain, a.terminated_on, r.resolved_id
             FROM agreements a JOIN v_party_resolved r ON r.party_id = a.counterparty_id
            WHERE a.id = $1`, [masterId]);
        const m = mr.rows[0] as any;
        if (!m) throw new DomainError("NOT_FOUND", `基本契約 ${masterId} が見つかりません`);
        if ((str(m.kind) ?? "master") !== "master") throw new DomainError("VALIDATION", "親にできるのは基本契約だけです");
        if (Number(m.resolved_id) !== Number(a.resolved_id)) throw new DomainError("VALIDATION", "基本契約と相手先が違います");
        if (m.direction !== a.direction) throw new DomainError("VALIDATION", "基本契約と向き（IN／OUT）が違います");
        if (m.terminated_on) throw new DomainError("VALIDATION", "解除済みの基本契約の下には入れられません");

        await client.query(
          `UPDATE agreements SET kind = 'supplement', parent_id = $2, domain = COALESCE($3, domain), updated_at = now()
            WHERE id = $1`, [id, masterId, str(m.domain)]);
        // 条件明細はこの個別契約のまま（条件明細を持つのは個別契約・単体契約。基本契約は個別契約を持つ）。
        const kept = await client.query("SELECT id FROM conditions WHERE agreement_id = $1", [id]);
        const conditionIds = (kept.rows as Array<{ id: number }>).map((x) => Number(x.id));
        await recordAudit(client, {
          actor, action: "agreement.demote", targetType: "agreement", targetId: id,
          detail: { agreementNo: str(a.agreement_no), masterId, masterNo: str(m.agreement_no), conditionIds,
                    before: { kind: "standalone", domain: str(a.domain) } }
        });
        return { conditionsMoved: conditionIds.length, masterId, masterNo: str(m.agreement_no), masterCreated };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 発注書を条件明細に紐づける（取引先⇔基本契約の画面から）。
   *
   * 発注書が条件を持つ。紐づけた条件で契約に載っていないものは、同じ相手・同じ向きの
   * 基本契約があればその基本契約に載せる（基本契約の下の発注書。文書には「基本契約あり」で
   * 出る）。無ければ契約なしのまま（発注書の約款で取引）。単体契約に載っている条件は動かさない。
   * 取り込んだ文書で種類が発注書でなければ、発注書にする（契約にも繋がない）。
   *
   * 付け替え：removeConditionIds はこの発注書から外す条件明細。detachOtherOrders を立てると、
   * 選んだ条件明細を別の発注書から外してこの発注書に付け替える（1本の条件は1枚の発注書が持つ）。
   */
  async linkOrder(documentId: number, conditionIds: number[], actor: string,
                  options: { masterId?: number | null; removeConditionIds?: number[]; detachOtherOrders?: boolean } = {})
    : Promise<{ linked: number; masterNo: string | null; documentNo: string | null; removed: number; detachedFrom: string[] }> {
    const ids = [...new Set(conditionIds.map(Number))].filter((n) => n > 0);
    if (!ids.length) throw new DomainError("VALIDATION", "紐づける条件明細を選んでください");
    try {
      return await inTransaction(this.database, async (client) => {
        const dr = await client.query(
          `SELECT d.id, d.document_no, d.status, d.template_version_id, t.template_key, d.manual_inputs->>'documentKind' AS kind,
                  COALESCE(d.manual_inputs->>'title', v.title) AS title
             FROM documents d
             LEFT JOIN v_document_display v ON v.document_id = d.id
             LEFT JOIN document_template_versions tv ON tv.id = d.template_version_id
             LEFT JOIN document_templates t ON t.id = tv.template_id
            WHERE d.id = $1 FOR UPDATE OF d`, [documentId]);
        const d = dr.rows[0] as any;
        if (!d) throw new DomainError("NOT_FOUND", `文書 ${documentId} が見つかりません`);
        if (d.status === "void" || d.status === "superseded") throw new DomainError("VALIDATION", "無効・差し替え済みの文書には紐づけられません");
        const key = str(d.template_key);
        if (key && key !== "purchase_order" && key !== "intl_purchase_order") {
          throw new DomainError("VALIDATION", "発注書でない文書です（ひな形で作った発注書か、取り込んだ文書だけ紐づけられます）");
        }
        if (!key && d.kind !== "発注書") {
          // 取り込んだ文書を発注書として扱う。発注書は契約に繋がない。
          await client.query(
            `UPDATE documents SET manual_inputs = COALESCE(manual_inputs, '{}'::jsonb) || '{"documentKind":"発注書"}'::jsonb,
                    agreement_id = NULL WHERE id = $1`, [documentId]);
        }
        const conds = await client.query(
          `SELECT c.id, c.direction, c.agreement_id, r.resolved_id
             FROM conditions c JOIN v_party_resolved r ON r.party_id = c.counterparty_id
            WHERE c.id = ANY($1::bigint[])`, [ids]);
        const rows = conds.rows as any[];
        if (rows.length !== ids.length) throw new DomainError("NOT_FOUND", "見つからない条件明細があります");
        const parties = new Set(rows.map((r) => Number(r.resolved_id)));
        if (parties.size !== 1) throw new DomainError("VALIDATION", "相手先の違う条件明細を1枚の発注書に紐づけることはできません");
        // 発注書に別の相手先の条件が既に載っていれば断る（番号で探すと他社の発注書も当たる）。
        const others = await client.query(
          `SELECT DISTINCT r.resolved_id FROM document_conditions dc
             JOIN conditions c ON c.id = dc.condition_id
             JOIN v_party_resolved r ON r.party_id = c.counterparty_id
            WHERE dc.document_id = $1`, [documentId]);
        if ((others.rows as any[]).some((r) => Number(r.resolved_id) !== [...parties][0])) {
          throw new DomainError("VALIDATION", "この発注書には別の取引先の条件明細が載っています。同じ取引先の発注書を選んでください");
        }
        const last = await client.query(
          "SELECT COALESCE(max(line_no), 0) AS n FROM document_conditions WHERE document_id = $1", [documentId]);
        let lineNo = Number((last.rows[0] as { n: number } | undefined)?.n ?? 0);
        for (const id of ids) {
          lineNo += 1;
          await client.query(
            `INSERT INTO document_conditions (document_id, condition_id, line_no) VALUES ($1, $2, $3)
             ON CONFLICT (document_id, condition_id) DO NOTHING`, [documentId, id, lineNo]);
        }
        // この発注書から外す条件（選び直しで外したもの）。条件の契約はそのまま。
        const remove = [...new Set((options.removeConditionIds ?? []).map(Number))].filter((n) => n > 0 && !ids.includes(n));
        let removed = 0;
        if (remove.length) {
          const rr = await client.query(
            "DELETE FROM document_conditions WHERE document_id = $1 AND condition_id = ANY($2::bigint[]) RETURNING condition_id",
            [documentId, remove]);
          removed = rr.rows.length;
        }
        // 選んだ条件を別の発注書から外す（付け替え）。検収書・計算書などの繋ぎは触らない。
        let detachedFrom: string[] = [];
        if (options.detachOtherOrders) {
          const dr2 = await client.query(
            `DELETE FROM document_conditions dc
               USING documents d
               LEFT JOIN document_template_versions tv ON tv.id = d.template_version_id
               LEFT JOIN document_templates t ON t.id = tv.template_id
              WHERE d.id = dc.document_id AND dc.condition_id = ANY($1::bigint[]) AND dc.document_id <> $2
                AND ${ORDER_DOCUMENT_SQL}
              RETURNING d.id, d.document_no`, [ids, documentId]);
          detachedFrom = [...new Set((dr2.rows as any[]).map((x) => str(x.document_no) ?? `#${x.id}`))];
        }
        // 発注書の器（個別契約）を立て、この発注書に載っている条件明細（前からのものも含む）を器のものにする。
        // 基本契約を人が選べばその下（null は基本契約なし＝単体契約）。選ばなければ条件の契約の根から決める。
        const onDoc = await client.query(
          "SELECT condition_id FROM document_conditions WHERE document_id = $1 ORDER BY line_no", [documentId]);
        const order = await ensureAgreementForOrder(client, {
          documentId, documentNo: str(d.document_no) ?? `#${documentId}`, title: str(d.title),
          conditionIds: (onDoc.rows as Array<{ condition_id: number }>).map((x) => Number(x.condition_id)),
          ...(options.masterId !== undefined ? { masterId: options.masterId } : {})
        }, actor);
        const masterNo = order?.masterNo ?? null;
        await recordAudit(client, {
          actor, action: "document.link_order", targetType: "document", targetId: documentId,
          detail: { conditionIds: ids, masterId: order?.masterId ?? null, masterNo, chosen: options.masterId !== undefined,
                    orderAgreementId: order?.agreementId ?? null, removed: remove, detachedFrom }
        });
        return { linked: ids.length, masterNo, documentNo: str(d.document_no), removed, detachedFrom };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 契約として登録された発注書を、文書に寄せる（発注書は文書として持つ）。
   *
   *   1. 発注書の文書を決める：契約に繋いである文書のうち番号が同じもの・発注書のひな形・
   *      種類が発注書のもの。無ければ契約の番号・件名・ファイルで取り込み文書を作る。
   *   2. その文書を、契約に載っていた条件明細に紐づける（束の発注書の欄に出る）。
   *   3. 条件明細は、同じ相手・同じ向きの基本契約があればそこへ、無ければ契約なし
   *      （発注書の約款で取引）にする。
   *   4. 契約は消す（参照が残っていて消せなければ「文書だけ」にして契約から外す）。
   */
  /**
   * 基本契約なしの発注書を、あとから結んだ基本契約の下に入れる。
   * 発注書に載っている条件明細（契約の無いもの・単体契約に載っていないもの）を基本契約に載せる。
   * 基本契約は同じ取引先（名寄せ後）のものに限る。
   */
  async orderUnderMaster(documentId: number, agreementId: number, actor: string): Promise<{ conditionsLinked: number; agreementNo: string | null }> {
    try {
      return await inTransaction(this.database, async (client) => {
        const ar = await client.query(
          `SELECT a.id, a.agreement_no, COALESCE(a.kind, 'master') AS kind, r.resolved_id
             FROM agreements a JOIN v_party_resolved r ON r.party_id = a.counterparty_id WHERE a.id = $1`, [agreementId]);
        const a = ar.rows[0] as any;
        if (!a) throw new DomainError("NOT_FOUND", `契約 ${agreementId} が見つかりません`);
        if (a.kind !== "master") throw new DomainError("VALIDATION", "入れられるのは基本契約の下だけです");
        const dr = await client.query(
          `SELECT d.id, d.document_no, COALESCE(d.manual_inputs->>'title', v.title) AS title FROM documents d
             JOIN v_document_display v ON v.document_id = d.id
             JOIN v_party_resolved r ON r.party_id = v.counterparty_id
            WHERE d.id = $1 AND r.resolved_id = $2`, [documentId, Number(a.resolved_id)]);
        if (!dr.rows[0]) throw new DomainError("VALIDATION", "発注書と基本契約の取引先が違います");
        // 発注書の器（個別契約）を基本契約の下に付け、載っている条件明細を器のものにする。
        const onDoc = await client.query(
          `SELECT dc.condition_id FROM document_conditions dc JOIN conditions c ON c.id = dc.condition_id
            WHERE dc.document_id = $1 AND c.status NOT IN ('superseded', 'void') ORDER BY dc.line_no`, [documentId]);
        const conditionIds = (onDoc.rows as Array<{ condition_id: number }>).map((x) => Number(x.condition_id));
        if (!conditionIds.length) throw new DomainError("VALIDATION", "この発注書には条件明細が載っていません。先に条件を紐づけてください");
        const order = await ensureAgreementForOrder(client, {
          documentId, documentNo: str((dr.rows[0] as any).document_no) ?? `#${documentId}`, title: str((dr.rows[0] as any).title),
          conditionIds, masterId: agreementId
        }, actor);
        await recordAudit(client, { actor, action: "agreement.order_under_master", targetType: "agreement", targetId: agreementId,
                                    detail: { documentId, conditionIds, orderAgreementId: order?.agreementId ?? null } });
        return { conditionsLinked: conditionIds.length, agreementNo: str(a.agreement_no) };
      });
    } catch (error) { throw translate(error); }
  }

  async orderAgreementToDocument(id: number, actor: string, options: { masterId?: number | null } = {}): Promise<{
    documentId: number; documentNo: string; created: boolean; conditionsLinked: number; masterNo: string | null;
  }> {
    try {
      return await inTransaction(this.database, async (client) => {
        const ar = await client.query(
          `SELECT a.id, a.agreement_no, a.title, a.kind, a.direction, a.status, a.source_url,
                  a.executed_on, a.effective_on, a.created_at, a.counterparty_id, r.resolved_id,
                  (SELECT count(*) FROM agreements k WHERE k.parent_id = a.id)::int AS child_count
             FROM agreements a JOIN v_party_resolved r ON r.party_id = a.counterparty_id
            WHERE a.id = $1 FOR UPDATE OF a`, [id]);
        const a = ar.rows[0] as any;
        if (!a) throw new DomainError("NOT_FOUND", `契約 ${id} が見つかりません`);
        const kind = (str(a.kind) ?? "master") as AgreementKind;
        if (kind !== "standalone" && kind !== "document") {
          throw new DomainError("VALIDATION", "文書に寄せられるのは単体契約・文書だけの契約です（基本契約・個別契約は寄せません）");
        }
        if (Number(a.child_count) > 0) {
          throw new DomainError("VALIDATION", "この契約の下に覚書・解除合意があります。先にそちらの親を付け替えてください");
        }
        const no = str(a.agreement_no) ?? `#${id}`;

        // 1. 発注書の文書。
        const dr = await client.query(
          `SELECT d.id, d.document_no, d.template_version_id, t.template_key, d.manual_inputs->>'documentKind' AS kind
             FROM documents d
             LEFT JOIN document_template_versions tv ON tv.id = d.template_version_id
             LEFT JOIN document_templates t ON t.id = tv.template_id
            WHERE (d.agreement_id = $1 OR d.document_no = $2) AND d.status NOT IN ('void', 'superseded')
            ORDER BY (d.document_no = $2) DESC,
                     (t.template_key IN ('purchase_order', 'intl_purchase_order')) DESC NULLS LAST,
                     (d.manual_inputs->>'documentKind' = '発注書') DESC NULLS LAST, d.id`, [id, no]);
        const docs = dr.rows as any[];
        let doc = docs[0] as any | undefined;
        let created = false;
        if (!doc) {
          const ins = await client.query(
            `INSERT INTO documents (document_no, status, manual_inputs, storage_url, issued_at, issued_by)
             VALUES ($1, 'issued', $2::jsonb, $3, COALESCE($4::date, $5::date, $6::timestamptz::date)::timestamptz, $7)
             RETURNING id, document_no`,
            [no, JSON.stringify({ documentKind: "発注書", title: String(a.title ?? no) }), str(a.source_url),
             dateStr(a.executed_on), dateStr(a.effective_on), a.created_at ?? null, actor]);
          doc = ins.rows[0];
          created = true;
        } else if (!doc.template_version_id && doc.kind !== "発注書") {
          // 取り込んだ文書の種類が発注書でなければ、発注書にする（束の発注書の欄が拾う）。
          await client.query(
            `UPDATE documents SET manual_inputs = COALESCE(manual_inputs, '{}'::jsonb) || '{"documentKind":"発注書"}'::jsonb
              WHERE id = $1`, [doc.id]);
        }
        const documentId = Number(doc.id);

        // 2. 契約に載っていた条件明細に紐づける。
        const cr = await client.query(
          "SELECT id FROM conditions WHERE agreement_id = $1 ORDER BY id", [id]);
        const conditionIds = (cr.rows as Array<{ id: number }>).map((r) => Number(r.id));
        const last = await client.query(
          "SELECT COALESCE(max(line_no), 0) AS n FROM document_conditions WHERE document_id = $1", [documentId]);
        let lineNo = Number((last.rows[0] as { n: number } | undefined)?.n ?? 0);
        for (const cid of conditionIds) {
          lineNo += 1;
          await client.query(
            `INSERT INTO document_conditions (document_id, condition_id, line_no) VALUES ($1, $2, $3)
             ON CONFLICT (document_id, condition_id) DO NOTHING`, [documentId, cid, lineNo]);
        }

        // 3. 条件明細の契約。人が基本契約を選んでいればそれ（null は基本契約なし）。選んでいなければ、
        //    同じ相手・同じ向きの生きた基本契約が 1 本ならそれ、何本もあれば人に選んでもらう、無ければ契約なし。
        const mr = await client.query(
          `SELECT a.id, a.agreement_no FROM agreements a
             JOIN v_party_resolved r ON r.party_id = a.counterparty_id
            WHERE r.resolved_id = $1 AND COALESCE(a.kind, 'master') = 'master' AND a.direction = $2
              AND a.terminated_on IS NULL AND a.id <> $3
            ORDER BY (a.status = 'executed') DESC, a.executed_on DESC NULLS LAST, a.id DESC`,
          [Number(a.resolved_id), a.direction, id]);
        const candidates = mr.rows as any[];
        let master: any | undefined;
        if (options.masterId !== undefined) {
          master = options.masterId === null ? undefined : candidates.find((m) => Number(m.id) === options.masterId);
          if (options.masterId !== null && !master) throw new DomainError("VALIDATION", "同じ取引先・同じ向きの基本契約を選んでください");
        } else if (candidates.length > 1) {
          throw new DomainError("VALIDATION", `この取引先には ${a.direction === "out" ? "OUT" : "IN"} の基本契約が ${candidates.length} 本あります。どの基本契約の下の発注書にするか選んでください`);
        } else {
          master = candidates[0];
        }
        // 4. この契約をそのまま発注書の器（個別契約）にする：基本契約の下なら supplement、無ければ standalone。
        //    条件明細は器に載ったまま。文書は器に繋ぐ。消さないので番号・案件の繋がりも残る。
        const taken = (await client.query("SELECT id FROM agreements WHERE order_document_id = $1 AND id <> $2", [documentId, id])).rows[0];
        if (taken) throw new DomainError("CONFLICT", `文書 ${str(doc.document_no) ?? documentId} には既に別の契約（#${(taken as any).id}）が器として付いています`);
        await client.query(
          `UPDATE agreements SET kind = $2, parent_id = $3, order_document_id = $4, updated_at = now() WHERE id = $1`,
          [id, master ? "supplement" : "standalone", master ? Number(master.id) : null, documentId]);
        await client.query("UPDATE documents SET agreement_id = $2 WHERE id = $1", [documentId, id]);
        await client.query("UPDATE documents SET agreement_id = NULL WHERE agreement_id = $1 AND id <> $2", [id, documentId]);
        await recordAudit(client, {
          actor, action: "agreement.to_order_document", targetType: "document", targetId: documentId,
          detail: { agreementId: id, agreementNo: no, documentNo: str(doc.document_no), created, conditionIds,
                    masterId: master ? Number(master.id) : null }
        });
        return { documentId, documentNo: String(doc.document_no ?? no), created, conditionsLinked: conditionIds.length,
                 masterNo: master ? str(master.agreement_no) : null };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 契約に繋がっていない文書から、契約（合意）を立てる。
   *
   * 取り込んだ・作った基本契約書や条件書が、契約として登録されないまま残っている
   * ことがある。「契約を登録」で一から入れ直すと番号が別に振られ、紙と合わない。
   * 文書の番号・件名をそのまま使って立てる。
   *   基本契約書 → 基本契約
   *   条件書     → 同じ相手・同じ向きの基本契約があればその下の個別契約、無ければ単体契約
   * 文書はその契約に繋ぎ、文書に載っていて契約に載っていない条件明細も載せる
   * （個別契約のときは基本契約の明細にする。条件書を決定したときと同じ形）。
   * 状態は「交渉中」で立てる。締結日は「編集」で入れる（入れると締結済み）。
   */
  async agreementFromDocument(documentId: number, actor: string,
                              options: { as?: "master" | "standalone" | "supplement" | null; parentId?: number | null; partyId?: number | null } = {}): Promise<{
    agreementId: number; agreementNo: string; kind: "master" | "supplement" | "standalone";
    parentNo: string | null; conditionsLinked: number;
  }> {
    try {
      return await inTransaction(this.database, async (client) => {
        const dr = await client.query(
          `SELECT d.id, d.document_no, d.status, d.agreement_id, d.issued_at, v.title, v.counterparty_id,
                  d.manual_inputs->>'title' AS manual_title, t.template_key,
                  d.manual_inputs->>'documentKind' AS document_kind,
                  COALESCE(t.label, d.manual_inputs->>'documentKind', '文書') AS label,
                  ${DOCUMENT_ROLE_SQL} AS role, r.resolved_id
             FROM documents d
             JOIN v_document_display v ON v.document_id = d.id
             LEFT JOIN v_party_resolved r ON r.party_id = v.counterparty_id
             LEFT JOIN document_template_versions tv ON tv.id = d.template_version_id
             LEFT JOIN document_templates t ON t.id = tv.template_id
            WHERE d.id = $1 FOR UPDATE OF d`, [documentId]);
        const d = dr.rows[0] as any;
        if (!d) throw new DomainError("NOT_FOUND", `文書 ${documentId} が見つかりません`);
        if (d.agreement_id) throw new DomainError("CONFLICT", "この文書は既に契約に繋がっています");
        if (!d.document_no || d.status === "draft" || d.status === "void" || d.status === "superseded") {
          throw new DomainError("VALIDATION", "決定済みの文書からだけ契約を立てられます");
        }
        const role = d.role as "master" | "terms" | null;
        // 文書を探して「基本契約／個別契約／単体契約」を押したとき（as）は、種類の分からない取り込み文書でも立てる。
        if (!role && !options.as) throw new DomainError("VALIDATION", "基本契約書・条件書でない文書からは契約を立てられません（既にある契約に繋いでください）");
        // 相手先が文書から引けない（条件も契約も無く、作るときの相手先も残っていない）ときは、
        // 取引先の画面で登録した人が見ている取引先（partyId）を使う。
        if (!d.counterparty_id && options.partyId) {
          const pr = await client.query("SELECT party_id, resolved_id FROM v_party_resolved WHERE party_id = $1", [options.partyId]);
          if (!pr.rows[0]) throw new DomainError("NOT_FOUND", `取引先 ${options.partyId} が見つかりません`);
          d.counterparty_id = pr.rows[0].party_id;
          d.resolved_id = pr.rows[0].resolved_id;
        }
        if (!d.counterparty_id) throw new DomainError("VALIDATION", "この文書は相手先が決まっていません（取引先の画面から登録すると、その取引先で登録します）");
        // 番号は文書番号から訂正版の枝番（-R3 など）を外したもの。それが使われていれば文書番号のまま。
        const taken = async (x: string) => Boolean((await client.query("SELECT id FROM agreements WHERE agreement_no = $1", [x])).rows[0]);
        const base = String(d.document_no).replace(/-R\d+$/i, "");
        const no = !(await taken(base)) ? base : String(d.document_no);
        if (no !== base && await taken(no)) throw new DomainError("CONFLICT", `番号 ${no} の契約が既にあります。その契約に繋いでください`);

        // 向き：文書に載っている条件 → 相手の契約に載っていない条件 → IN。
        const dirOf = async (sql: string, params: unknown[]) => {
          const x = await client.query(sql, params);
          const dirs = [...new Set((x.rows as Array<{ direction: string }>).map((r) => r.direction))];
          return dirs.length === 1 ? (dirs[0] === "out" ? "out" : "in") : null;
        };
        const direction = await dirOf(
          `SELECT DISTINCT c.direction FROM document_conditions dc JOIN conditions c ON c.id = dc.condition_id
            WHERE dc.document_id = $1`, [documentId])
          ?? await dirOf(
          `SELECT DISTINCT co.direction FROM conditions co JOIN v_party_resolved r ON r.party_id = co.counterparty_id
            WHERE r.resolved_id = $1 AND ${LOOSE_CONDITION_WHERE}`, [Number(d.resolved_id)])
          ?? "in";
        // 取り込んだ業務委託契約書も業務委託（ひな形の無い文書は種別で見る）。
        const domain = String(d.template_key ?? "").startsWith("service") || d.document_kind === "業務委託契約書"
          ? "service" : "license";
        const name = str(d.manual_title) ?? str(d.title);
        // ひな形の名前の末尾の注記（「（個人版）」「（V3・一覧形式／…）」）は契約の件名に要らない。
        // 文書には「2026年9月18日付出版等許諾基本契約書」のように件名で出る。
        const rawLabel = String(d.label ?? "文書");
        const label = rawLabel.replace(/[（(][^（）()]*[）)]\s*$/, "").trim() || rawLabel;

        let kind: "master" | "supplement" | "standalone" = "master";
        let parentId: number | null = null;
        let parentNo: string | null = null;
        // 基本契約書の文書でも、その取引だけで完結する契約（単体契約）として立てられる。
        // 業務委託契約書は基本契約のことも単体の契約のこともあるので、立てる人が選ぶ。
        if (options.as === "standalone") kind = "standalone";
        let direction2 = direction;
        if (options.as === "supplement" && options.parentId) {
          // 親の基本契約を人が選んだとき。同じ取引先（名寄せ後）の、解除されていない基本契約に限る。
          const pr = await client.query(
            `SELECT a.id, a.agreement_no, a.direction, COALESCE(a.kind, 'master') AS kind, a.terminated_on, r.resolved_id
               FROM agreements a JOIN v_party_resolved r ON r.party_id = a.counterparty_id WHERE a.id = $1`, [options.parentId]);
          const p = pr.rows[0] as any;
          if (!p || p.kind !== "master") throw new DomainError("VALIDATION", "親には基本契約を選んでください");
          if (p.terminated_on) throw new DomainError("VALIDATION", "解除された基本契約の下には入れられません");
          if (Number(p.resolved_id) !== Number(d.resolved_id)) throw new DomainError("VALIDATION", "文書と基本契約の相手先が違います");
          kind = "supplement"; parentId = Number(p.id); parentNo = str(p.agreement_no);
          direction2 = p.direction === "out" ? "out" : "in";
        } else if (options.as === "supplement" || (role === "terms" && !options.as)) {
          // 同じ相手・同じ向きの、解除されていない基本契約。種別が同じ・締結済み・新しいものを先に。
          const mr = await client.query(
            `SELECT a.id, a.agreement_no FROM agreements a
               JOIN v_party_resolved r ON r.party_id = a.counterparty_id
              WHERE r.resolved_id = $1 AND COALESCE(a.kind, 'master') = 'master' AND a.direction = $2
                AND a.terminated_on IS NULL
              ORDER BY (a.domain = $3) DESC, (a.status = 'executed') DESC, a.executed_on DESC NULLS LAST, a.id DESC
              LIMIT 1`, [Number(d.resolved_id), direction, domain]);
          const m = mr.rows[0] as any;
          if (m) { kind = "supplement"; parentId = Number(m.id); parentNo = str(m.agreement_no); }
          else if (options.as === "supplement") {
            throw new DomainError("VALIDATION", "この取引先に、同じ向きの解除されていない基本契約がありません。先に基本契約を登録してください");
          } else kind = "standalone";
        }
        const title = role === "master" && kind === "master" ? label
          : !role ? (name ?? label) : `${label}${name && name !== label ? `（${name}）` : ""}`;
        const ins = await client.query(
          `INSERT INTO agreements (agreement_no, title, counterparty_id, direction, status, kind, domain, parent_id)
           VALUES ($1, $2, $3, $4, 'negotiating', $5, $6, $7) RETURNING id`,
          [no, title, Number(d.counterparty_id), direction2, kind, domain, parentId]);
        const agreementId = Number((ins.rows[0] as { id: number }).id);
        await client.query("UPDATE documents SET agreement_id = $2 WHERE id = $1", [documentId, agreementId]);
        // 文書に載っていて契約に載っていない条件明細を、この契約（個別契約・単体契約）のものにする。
        // 基本契約は条件明細を持たない（個別契約を持つ）ので載せない。
        const linked = kind === "master" ? { rows: [] as Array<{ id: number }> } : await client.query(
          `UPDATE conditions SET agreement_id = $2
            WHERE (agreement_id IS NULL OR agreement_id = $3) AND status NOT IN ('superseded', 'void')
              AND id IN (SELECT condition_id FROM document_conditions WHERE document_id = $1)
            RETURNING id`, [documentId, agreementId, parentId]);
        const conditionIds = (linked.rows as Array<{ id: number }>).map((x) => Number(x.id));
        await recordAudit(client, {
          actor, action: "agreement.from_document", targetType: "agreement", targetId: agreementId,
          detail: { documentId, documentNo: no, kind, parentId, conditionIds, created: true }
        });
        return { agreementId, agreementNo: no, kind, parentNo, conditionsLinked: conditionIds.length };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * この契約に繋いでいる文書のうち、基本契約の紙。基本契約を結んでも契約（合意）として
   * 登録せず、条件書の単体契約に文書だけ繋いでいることがある。ここから基本契約を起こす。
   */
  /**
   * 契約の文書を、登録済みの別の文書で差し替える（署名済みの PDF を上げ直した・相手方の版を取り込んだなど）。
   *
   *   ・新しい文書をこの契約に繋ぎ（ほかの契約に繋がっていれば付け替え）、元の文書を指す（supersedes_id）
   *   ・元の文書に載っていた条件明細を、新しい文書にも載せる（条件明細・計算書・支払はそのまま）
   *   ・元の文書は「差し替え済み」にする（記録は残る）
   *
   * 契約の番号・締結日・条件明細の持ち主は変えない。元の文書がほかの契約の条件明細も載せている
   * （作品ごとに番号の条件書で、別の作品も載っている）ときは断る。その場合は「巻き直す」で出し直す。
   */
  async replaceDocument(agreementId: number,
                        input: { replacesIds: number[]; documentId: number; reason?: string | null; alignNumber?: boolean }, actor: string)
    : Promise<{ documentNo: string | null; replacedNos: string[]; conditionsLinked: number; fromAgreementNo: string | null;
                renumbered: NumberAlignResult | null }> {
    const { documentId } = input;
    const replacesIds = [...new Set(input.replacesIds.map(Number))].filter((n) => n > 0);
    if (!replacesIds.length) throw new DomainError("VALIDATION", "差し替える（古い）文書を選んでください");
    if (replacesIds.includes(documentId)) throw new DomainError("VALIDATION", "新しい文書を、差し替える側にも選んでいます");
    const reason = str(input.reason);
    if (!reason) throw new DomainError("VALIDATION", "差し替えの理由を入れてください");
    try {
      return await inTransaction(this.database, async (client) => {
        const ar = await client.query(
          `SELECT a.id, a.agreement_no, a.parent_id, r.resolved_id
             FROM agreements a JOIN v_party_resolved r ON r.party_id = a.counterparty_id WHERE a.id = $1`, [agreementId]);
        const a = ar.rows[0] as any;
        if (!a) throw new DomainError("NOT_FOUND", `契約 ${agreementId} が見つかりません`);
        const dr = await client.query(
          `SELECT d.id, d.document_no, d.status, d.agreement_id, oa.agreement_no AS agreement_no, ar.resolved_id
             FROM documents d
             LEFT JOIN agreements oa ON oa.id = d.agreement_id
             LEFT JOIN v_party_resolved ar ON ar.party_id = oa.counterparty_id
            WHERE d.id = ANY($1::bigint[]) FOR UPDATE OF d`, [[...replacesIds, documentId]]);
        const byId = new Map((dr.rows as any[]).map((d) => [Number(d.id), d]));
        const next = byId.get(documentId);
        if (!next) throw new DomainError("NOT_FOUND", `文書 ${documentId} が見つかりません`);
        const nextNo = str(next.document_no) ?? `#${documentId}`;
        if (next.status !== "issued") {
          throw new DomainError("VALIDATION", `${nextNo} は決定済みではありません。取り込んだ文書はファイルを付けてから差し替えてください`);
        }
        if (next.resolved_id != null && Number(next.resolved_id) !== Number(a.resolved_id)) {
          throw new DomainError("VALIDATION", `${nextNo} はほかの取引先の契約に繋がっています`);
        }
        const nextParties = await client.query(
          `SELECT DISTINCT r.resolved_id FROM document_conditions dc
             JOIN conditions c ON c.id = dc.condition_id JOIN v_party_resolved r ON r.party_id = c.counterparty_id
            WHERE dc.document_id = $1`, [documentId]);
        if ((nextParties.rows as any[]).some((x) => Number(x.resolved_id) !== Number(a.resolved_id))) {
          throw new DomainError("VALIDATION", `${nextNo} にはほかの取引先の条件明細が載っています`);
        }
        const olds: any[] = [];
        for (const id of replacesIds) {
          const old = byId.get(id);
          if (!old) throw new DomainError("NOT_FOUND", `差し替える文書 ${id} が見つかりません`);
          const oldNo = str(old.document_no) ?? `#${id}`;
          if (old.status !== "issued") throw new DomainError("VALIDATION", `${oldNo} は決定済みではありません（差し替えられるのは決定済みの文書だけです）`);
          const home = int(old.agreement_id);
          if (home !== agreementId && home !== int(a.parent_id)) {
            throw new DomainError("VALIDATION", `${oldNo} はこの契約（${str(a.agreement_no) ?? `#${agreementId}`}）の文書ではありません`);
          }
          olds.push(old);
        }
        const oc = await client.query(
          `SELECT DISTINCT ON (dc.condition_id) dc.condition_id, dc.line_no, c.condition_no, c.agreement_id
             FROM document_conditions dc JOIN conditions c ON c.id = dc.condition_id
            WHERE dc.document_id = ANY($1::bigint[]) ORDER BY dc.condition_id, dc.line_no`, [replacesIds]);
        const conds = (oc.rows as any[]).sort((x, y) => Number(x.line_no) - Number(y.line_no) || Number(x.condition_id) - Number(y.condition_id));
        const elsewhere = conds.filter((c) => int(c.agreement_id) !== agreementId);
        if (elsewhere.length) {
          throw new DomainError("VALIDATION",
            `差し替える文書に、この契約以外の条件明細も載っています（${elsewhere.slice(0, 5).map((c) => str(c.condition_no) ?? `#${c.condition_id}`).join("・")}${elsewhere.length > 5 ? " ほか" : ""}）。`
            + "1 枚を丸ごと差し替えられないので、「巻き直す」で出し直してください");
        }

        // 新しい文書が指す元の版は 1 つ（いちばん新しい古い文書）。ほかの古い文書も差し替え済みにする。
        const primary = [...replacesIds].sort((x, y) => y - x)[0]!;
        await client.query(
          `UPDATE documents SET agreement_id = $2, supersedes_id = $3, supersede_reason = $4 WHERE id = $1`,
          [documentId, agreementId, primary, reason]);
        const last = await client.query("SELECT COALESCE(max(line_no), 0) AS n FROM document_conditions WHERE document_id = $1", [documentId]);
        let lineNo = Number((last.rows[0] as any)?.n ?? 0);
        let linked = 0;
        for (const c of conds) {
          const r = await client.query(
            `INSERT INTO document_conditions (document_id, condition_id, line_no) VALUES ($1, $2, $3)
             ON CONFLICT (document_id, condition_id) DO NOTHING`, [documentId, Number(c.condition_id), lineNo + 1]);
          if (r.rowCount) { lineNo += 1; linked += 1; }
        }
        await client.query("UPDATE documents SET status = 'superseded' WHERE id = ANY($1::bigint[])", [replacesIds]);
        const fromAgreementNo = int(next.agreement_id) && int(next.agreement_id) !== agreementId ? str(next.agreement_no) : null;
        await recordAudit(client, {
          actor, action: "document.replace_with_existing", targetType: "document", targetId: documentId,
          detail: { agreementId, agreementNo: str(a.agreement_no), replacesIds, replacedNos: olds.map((o) => str(o.document_no)),
                    fromAgreementId: int(next.agreement_id), conditionIds: conds.map((c) => Number(c.condition_id)), reason }
        });
        // 契約の番号を新しい文書の番号にそろえる（表・計算書の「契約番号」が紙と同じ番号になる）。
        const renumbered = input.alignNumber && str(next.document_no)
          ? await alignNumberToDocument(client, agreementId, String(next.document_no), actor, `文書の差し替え（${reason}）`)
          : null;
        return { documentNo: str(next.document_no), replacedNos: olds.map((o) => str(o.document_no) ?? `#${o.id}`), conditionsLinked: linked,
                 fromAgreementNo, renumbered };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 契約の番号を、この契約の文書の番号にそろえる（「文書」の一覧から）。差し替えたあとに番号だけ古いまま、を直す。
   * 文書はこの契約に繋がった決定済みのものだけ。番号は枝番（-R2 など）を外したもの。
   */
  async alignAgreementNumber(agreementId: number, documentId: number, actor: string): Promise<NumberAlignResult> {
    try {
      return await inTransaction(this.database, async (client) => {
        const d = (await client.query("SELECT id, document_no, status, agreement_id FROM documents WHERE id = $1", [documentId])).rows[0] as any;
        if (!d) throw new DomainError("NOT_FOUND", `文書 ${documentId} が見つかりません`);
        if (int(d.agreement_id) !== agreementId) throw new DomainError("VALIDATION", "この契約の文書ではありません");
        if (d.status !== "issued" || !str(d.document_no)) throw new DomainError("VALIDATION", "決定済みの文書の番号だけにそろえられます");
        return await alignNumberToDocument(client, agreementId, String(d.document_no), actor, `文書 ${d.document_no} の番号にそろえる`);
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 契約に繋がっている文書ぜんぶ（無効・差し替え済みも。新しい順）。表の「文書」から開いて、
   * 重複や主旨に合わない文書を無効にする（無効化は documents/issue-service の void。記録は残る）。
   * 基本契約なら、その下の個別契約（条件書・発注書）の文書も出す（どの契約の文書かを添える）。
   */
  async agreementDocuments(id: number): Promise<Array<{
    id: number; documentNo: string | null; label: string; title: string | null; status: string;
    issuedOn: string | null; imported: boolean; storageUrl: string | null; supersedesId: number | null; conditionCount: number;
    agreementId: number | null; agreementNo: string | null;
  }>> {
    try {
      const r = await this.database.query(
        `SELECT d.id, d.document_no, d.status, d.issued_at, d.storage_url, d.supersedes_id, (d.template_version_id IS NULL) AS imported,
                COALESCE(t.label, d.manual_inputs->>'documentKind', '文書') AS label,
                COALESCE(d.manual_inputs->>'title', v.title) AS title,
                (SELECT count(*)::int FROM document_conditions dc WHERE dc.document_id = d.id) AS condition_count,
                COALESCE(oa.id, da.id) AS agreement_id, COALESCE(oa.agreement_no, da.agreement_no) AS agreement_no
           FROM documents d
           LEFT JOIN v_document_display v ON v.document_id = d.id
           LEFT JOIN document_template_versions tv ON tv.id = d.template_version_id
           LEFT JOIN document_templates t ON t.id = tv.template_id
           LEFT JOIN agreements da ON da.id = d.agreement_id
           LEFT JOIN agreements oa ON oa.order_document_id = d.id
          WHERE d.agreement_id = $1 OR d.id = (SELECT order_document_id FROM agreements WHERE id = $1)
             OR d.agreement_id IN (SELECT id FROM agreements WHERE parent_id = $1)
             -- 作品ごとに番号を持つ条件書（基本契約に付く）は、載っている作品の個別契約からも見える。
             OR (t.template_key = 'pub_license_terms_multi'
                 AND EXISTS (SELECT 1 FROM document_conditions dc JOIN conditions c ON c.id = dc.condition_id
                              WHERE dc.document_id = d.id AND c.agreement_id = $1))
             OR d.id IN (SELECT order_document_id FROM agreements WHERE parent_id = $1 AND order_document_id IS NOT NULL)
          ORDER BY (COALESCE(oa.id, da.id) = $1) DESC, (d.status = 'issued') DESC, COALESCE(oa.agreement_no, da.agreement_no),
                   d.issued_at DESC NULLS LAST, d.id DESC`, [id]);
      return (r.rows as any[]).map((d) => ({
        id: Number(d.id), documentNo: str(d.document_no), label: String(d.label), title: str(d.title), status: String(d.status),
        issuedOn: dateStr(d.issued_at), imported: d.imported === true, storageUrl: str(d.storage_url),
        supersedesId: int(d.supersedes_id), conditionCount: Number(d.condition_count ?? 0),
        agreementId: int(d.agreement_id), agreementNo: str(d.agreement_no)
      }));
    } catch (error) { throw translate(error); }
  }

  async masterDocuments(id: number): Promise<Array<{ id: number; documentNo: string; title: string; label: string; issuedOn: string | null }>> {
    const r = await this.database.query(
      `SELECT d.id, d.document_no, v.title, COALESCE(t.label, d.manual_inputs->>'documentKind', '文書') AS label, d.issued_at
         FROM documents d
         JOIN v_document_display v ON v.document_id = d.id
         LEFT JOIN document_template_versions tv ON tv.id = d.template_version_id
         LEFT JOIN document_templates t ON t.id = tv.template_id
        WHERE d.agreement_id = $1 AND d.document_no IS NOT NULL
          AND d.status NOT IN ('void', 'superseded', 'draft')
          AND (${MASTER_DOCUMENT_SQL})
        ORDER BY d.issued_at DESC NULLS LAST, d.id DESC`, [id]);
    return (r.rows as any[]).map((d) => ({
      id: Number(d.id), documentNo: String(d.document_no), title: String(d.title ?? ""),
      label: String(d.label ?? "文書"), issuedOn: dateStr(d.issued_at)
    }));
  }

  /**
   * 基本契約の文書から基本契約（合意）を起こす。番号は文書の番号を使う（紙に刷ってある）。
   * 同じ番号の基本契約が既にあればそれを使う。文書はその基本契約に付け替える。
   */
  private async masterFromDocument(client: Queryable, childId: number, documentId: number, actor: string)
    : Promise<{ id: number; created: boolean }> {
    const dr = await client.query(
      `SELECT d.id, d.document_no, d.agreement_id, d.issued_at, v.title, t.template_key,
              COALESCE(d.manual_inputs->>'title', t.label, d.manual_inputs->>'documentKind') AS label,
              a.counterparty_id, a.direction, a.domain
         FROM documents d
         JOIN v_document_display v ON v.document_id = d.id
         JOIN agreements a ON a.id = $2
         LEFT JOIN document_template_versions tv ON tv.id = d.template_version_id
         LEFT JOIN document_templates t ON t.id = tv.template_id
        WHERE d.id = $1 AND (${MASTER_DOCUMENT_SQL})`, [documentId, childId]);
    const d = dr.rows[0] as any;
    if (!d) throw new DomainError("NOT_FOUND", "基本契約の文書が見つかりません");
    if (int(d.agreement_id) !== childId) throw new DomainError("VALIDATION", "この契約に繋いでいる文書から選んでください");
    const no = String(d.document_no);
    const same = await client.query(
      "SELECT id, kind FROM agreements WHERE agreement_no = $1", [no]);
    const found = same.rows[0] as any;
    let masterId: number;
    let created = false;
    if (found) {
      if ((str(found.kind) ?? "master") !== "master") {
        throw new DomainError("VALIDATION", `番号 ${no} の契約が既にあり、基本契約ではありません。取引先⇔基本契約で直してください`);
      }
      masterId = Number(found.id);
    } else {
      const key = str(d.template_key) ?? "";
      const domain = key.startsWith("service") ? "service" : key ? "license" : (str(d.domain) ?? "license");
      const ins = await client.query(
        `INSERT INTO agreements (agreement_no, title, counterparty_id, direction, status, kind, domain)
         VALUES ($1, $2, $3, $4, 'negotiating', 'master', $5) RETURNING id`,
        [no, String(d.label ?? "基本契約"), Number(d.counterparty_id), d.direction === "out" ? "out" : "in", domain]);
      masterId = Number((ins.rows[0] as { id: number }).id);
      created = true;
    }
    await client.query("UPDATE documents SET agreement_id = $2 WHERE id = $1", [documentId, masterId]);
    await recordAudit(client, {
      actor, action: "agreement.from_document", targetType: "agreement", targetId: masterId,
      detail: { documentId, documentNo: no, created, from: childId }
    });
    return { id: masterId, created };
  }

  /**
   * 個別契約を単体契約に戻す（demoteToIndividual の逆）。基本契約に移した条件明細のうち、
   * この契約の文書（条件書）に載っているものを戻す。
   */
  /**
   * マッピングのポップアップの検索。作品・取引先・条件名・番号・件名で引く（全取引先から）。
   * この取引先（名寄せ後）のものを先に並べ、ほかの取引先のものは選べない理由を付けて出す
   * （契約・条件・支払は同じ取引先どうしでしか繋げない）。
   */
  async search(type: MapSearchType, keyword: string, partyId: number, limit = 60): Promise<MapSearchItem[]> {
    try {
      const head = (await this.database.query("SELECT resolved_id FROM v_party_resolved WHERE party_id = $1", [partyId])).rows[0] as any;
      if (!head) throw new DomainError("NOT_FOUND", `取引先 ${partyId} が見つかりません`);
      const resolved = Number(head.resolved_id);
      const q = String(keyword ?? "").trim();
      const like = q ? `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%` : "";
      const other = (row: any) => (Number(row.resolved_id) === resolved ? null : "取引先が違うので繋げません");
      const n = Math.min(Math.max(limit, 1), 200);
      if (type === "condition") {
        const r = await this.database.query(
          `SELECT co.id, co.condition_no, co.name, co.kind, co.status, co.rate_ppm, co.flat_amount, co.currency,
                  w.title AS work_title, p.name AS party_name, r.resolved_id,
                  a.agreement_no, COALESCE(a.kind, 'master') AS agreement_kind, od.document_no AS order_no
             FROM conditions co
             JOIN parties p ON p.id = co.counterparty_id
             JOIN v_party_resolved r ON r.party_id = co.counterparty_id
             LEFT JOIN works w ON w.id = co.work_id
             LEFT JOIN agreements a ON a.id = co.agreement_id
             LEFT JOIN documents od ON od.id = a.order_document_id
            WHERE co.status NOT IN ('superseded', 'void')
              AND ($1 = '' OR co.condition_no ILIKE $1 OR co.name ILIKE $1 OR w.title ILIKE $1 OR p.name ILIKE $1
                   OR a.agreement_no ILIKE $1 OR to_jsonb(a)->>'former_nos' ILIKE $1 OR od.document_no ILIKE $1)
            ORDER BY (r.resolved_id = $2) DESC, co.condition_no NULLS LAST, co.id
            LIMIT $3`, [like, resolved, n]);
        return (r.rows as any[]).map((c) => {
          const cat = conditionCategory(str(c.kind), str(c.name));
          return {
            id: Number(c.id), orderDocumentId: null, code: str(c.condition_no), label: str(c.name) ?? "（無題の条件）",
            kind: cat === "license" ? "ライセンスの明細" : cat === "service" ? "業務委託の明細" : "種類未設定",
            category: cat, party: str(c.party_name), work: str(c.work_title),
            note: c.agreement_no ? `いま：${str(c.order_no) ?? c.agreement_no}${c.agreement_kind === "master" ? "（基本契約に直付け）" : ""}` : "いま：契約なし",
            amount: c.rate_ppm ? null : int(c.flat_amount), currency: str(c.currency),
            blocked: other(c)
          };
        });
      }
      if (type === "contract" || type === "master") {
        const r = await this.database.query(
          `SELECT a.id, a.agreement_no, a.title, COALESCE(a.kind, 'master') AS kind, a.domain, a.order_document_id,
                  od.document_no AS order_no, pa.agreement_no AS parent_no, p.name AS party_name, r.resolved_id, a.terminated_on,
                  (SELECT string_agg(DISTINCT w.title, '・') FROM conditions c JOIN works w ON w.id = c.work_id WHERE c.agreement_id = a.id) AS works,
                  (SELECT count(*)::int FROM conditions c WHERE c.agreement_id = a.id AND c.status NOT IN ('superseded', 'void')) AS conds
             FROM agreements a
             JOIN parties p ON p.id = a.counterparty_id
             JOIN v_party_resolved r ON r.party_id = a.counterparty_id
             LEFT JOIN agreements pa ON pa.id = a.parent_id
             LEFT JOIN documents od ON od.id = a.order_document_id
            WHERE ${type === "master" ? "COALESCE(a.kind, 'master') = 'master'" : "a.kind IN ('supplement', 'standalone', 'termination')"}
              AND ($1 = '' OR a.agreement_no ILIKE $1 OR to_jsonb(a)->>'former_nos' ILIKE $1 OR a.title ILIKE $1 OR p.name ILIKE $1 OR od.document_no ILIKE $1
                   OR EXISTS (SELECT 1 FROM conditions c JOIN works w ON w.id = c.work_id WHERE c.agreement_id = a.id AND (w.title ILIKE $1 OR c.name ILIKE $1)))
            ORDER BY (r.resolved_id = $2) DESC, a.terminated_on IS NOT NULL, a.agreement_no NULLS LAST, a.id
            LIMIT $3`, [like, resolved, n]);
        return (r.rows as any[]).map((a) => {
          const isOrder = Boolean(a.order_document_id);
          const d = str(a.domain);
          return {
            id: Number(a.id), orderDocumentId: int(a.order_document_id),
            code: isOrder ? str(a.order_no) ?? str(a.agreement_no) : str(a.agreement_no), label: String(a.title ?? ""),
            kind: type === "master" ? `基本契約（${d ? DOMAIN_LABELS[d as AgreementDomain] ?? d : "種別なし"}）`
              : isOrder ? "発注書" : a.kind === "standalone" ? "単体契約" : a.kind === "termination" ? "解除合意" : d === "license" ? "条件書" : "個別契約",
            category: isOrder || d === "service" ? "service" : d === "license" ? "license" : d === "hybrid" ? "hybrid" : null,
            party: str(a.party_name), work: str(a.works),
            note: type === "master" ? (a.terminated_on ? `解除 ${dateStr(a.terminated_on)}` : null)
              : `${a.parent_no ? `親：${a.parent_no}` : "基本契約なし"}・条件 ${a.conds}`,
            amount: null, currency: null,
            blocked: other(a) ?? (type === "master" && a.terminated_on ? "解除済みの基本契約です" : null)
          };
        });
      }
      if (type === "settlement") {
        const r = await this.database.query(
          `SELECT d.id, d.document_no, d.status, d.issued_at, t.label, t.template_key, v.title, v.counterparty, vr.resolved_id,
                  (SELECT string_agg(DISTINCT w.title, '・') FROM document_conditions dc JOIN conditions c ON c.id = dc.condition_id
                     JOIN works w ON w.id = c.work_id WHERE dc.document_id = d.id) AS works
             FROM documents d
             JOIN document_template_versions tv ON tv.id = d.template_version_id
             JOIN document_templates t ON t.id = tv.template_id
             LEFT JOIN v_document_display v ON v.document_id = d.id
             LEFT JOIN v_party_resolved vr ON vr.party_id = v.counterparty_id
            WHERE d.status IN ('issued', 'draft') AND t.template_key ~ $4
              AND ($1 = '' OR d.document_no ILIKE $1 OR v.title ILIKE $1 OR v.counterparty ILIKE $1
                   OR EXISTS (SELECT 1 FROM document_conditions dc JOIN conditions c ON c.id = dc.condition_id
                               LEFT JOIN works w ON w.id = c.work_id
                              WHERE dc.document_id = d.id AND (w.title ILIKE $1 OR c.name ILIKE $1 OR c.condition_no ILIKE $1)))
            ORDER BY (vr.resolved_id = $2) DESC NULLS LAST, d.issued_at DESC NULLS LAST, d.id DESC
            LIMIT $3`, [like, resolved, n, SETTLEMENT_TEMPLATE_PATTERN.source]);
        return (r.rows as any[]).map((d) => ({
          id: Number(d.id), orderDocumentId: null, code: str(d.document_no) ?? "（下書き）", label: str(d.title) ?? String(d.label ?? ""),
          kind: /royalty|statement/.test(String(d.template_key)) ? "計算書" : String(d.label ?? "文書").replace(/（.*$/, ""),
          category: /royalty|statement/.test(String(d.template_key)) ? "license" : "service",
          party: str(d.counterparty), work: str(d.works),
          note: `${d.status === "draft" ? "下書き" : "決定済み"}${d.issued_at ? `・${dateStr(d.issued_at)}` : ""}`,
          amount: null, currency: null,
          blocked: d.resolved_id === null || d.resolved_id === undefined ? null : other(d)
        }));
      }
      const r = await this.database.query(
        `SELECT p.id, p.payment_no, p.status, p.amount, p.currency, p.due_on, p.paid_on, p.note, pt.name AS party_name, r.resolved_id,
                (SELECT json_agg(json_build_object('conditionId', x.condition_id, 'eventId', x.event_id, 'amount', x.amount) ORDER BY x.id)
                   FROM payment_allocations x WHERE x.payment_id = p.id) AS allocs,
                (SELECT string_agg(DISTINCT w.title, '・') FROM payment_allocations x JOIN conditions c ON c.id = x.condition_id
                   JOIN works w ON w.id = c.work_id WHERE x.payment_id = p.id) AS works
           FROM payments p
           JOIN parties pt ON pt.id = p.party_id
           JOIN v_party_resolved r ON r.party_id = p.party_id
          WHERE p.status <> 'canceled'
            AND ($1 = '' OR p.payment_no ILIKE $1 OR pt.name ILIKE $1 OR COALESCE(p.note, '') ILIKE $1 OR p.amount::text ILIKE $1
                 OR EXISTS (SELECT 1 FROM payment_allocations x JOIN conditions c ON c.id = x.condition_id LEFT JOIN works w ON w.id = c.work_id
                             WHERE x.payment_id = p.id AND (w.title ILIKE $1 OR c.name ILIKE $1 OR c.condition_no ILIKE $1)))
          ORDER BY (r.resolved_id = $2) DESC, COALESCE(p.paid_on, p.due_on) DESC NULLS LAST, p.id DESC
          LIMIT $3`, [like, resolved, n]);
      return (r.rows as any[]).map((p) => {
        const allocations = allocationsOf(p.allocs);
        const unallocated = Number(p.amount ?? 0) - allocations.reduce((t, a) => t + a.amount, 0);
        return {
          id: Number(p.id), orderDocumentId: null, code: str(p.payment_no) ?? `#${p.id}`, label: str(p.note) ?? "",
          kind: p.status === "paid" ? "支払済" : p.status === "approved" ? "承認済" : "支払予定",
          category: null, party: str(p.party_name), work: str(p.works),
          note: p.paid_on ? `${dateStr(p.paid_on)} 支払` : p.due_on ? `${dateStr(p.due_on)} 期日` : "期日なし",
          amount: Number(p.amount ?? 0), currency: str(p.currency), blocked: other(p),
          allocations, unallocated
        };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 条件明細をまとめて契約に載せる（マッピング：条件明細 ⇔ 個別契約）。null は契約から外す。
   * 載せられるのは同じ取引先（名寄せ後）・同じ向きの個別契約・単体契約（発注書の器を含む）だけ。
   * 基本契約は条件明細を持たない（個別契約を持つ）ので載せない。
   */
  async assignConditions(conditionIds: number[], agreementId: number | null, actor: string)
    : Promise<{ moved: number; agreementNo: string | null }> {
    try {
      return await inTransaction(this.database, async (client) => {
        const ids = [...new Set(conditionIds.map(Number))].filter((n) => n > 0);
        const cr = await client.query(
          `SELECT co.id, co.condition_no, co.direction, co.agreement_id, r.resolved_id
             FROM conditions co JOIN v_party_resolved r ON r.party_id = co.counterparty_id
            WHERE co.id = ANY($1::bigint[]) FOR UPDATE OF co`, [ids]);
        const conds = cr.rows as any[];
        if (conds.length !== ids.length) throw new DomainError("NOT_FOUND", "条件明細が見つかりません");
        let agreementNo: string | null = null;
        if (agreementId !== null) {
          const ar = await client.query(
            `SELECT a.id, a.agreement_no, COALESCE(a.kind, 'master') AS kind, a.direction, r.resolved_id
               FROM agreements a JOIN v_party_resolved r ON r.party_id = a.counterparty_id WHERE a.id = $1`, [agreementId]);
          const a = ar.rows[0] as any;
          if (!a) throw new DomainError("NOT_FOUND", `契約 ${agreementId} が見つかりません`);
          if (a.kind !== "supplement" && a.kind !== "standalone") {
            throw new DomainError("VALIDATION", "条件明細を載せられるのは個別契約（条件書・発注書）か単体契約です。基本契約には載せられません");
          }
          agreementNo = str(a.agreement_no);
          for (const c of conds) {
            if (Number(c.resolved_id) !== Number(a.resolved_id)) throw new DomainError("VALIDATION", `${c.condition_no ?? `#${c.id}`} は契約と取引先が違います`);
            if (String(c.direction) !== String(a.direction)) throw new DomainError("VALIDATION", `${c.condition_no ?? `#${c.id}`} は契約と向き（IN／OUT）が違います`);
          }
        }
        const moving = conds.filter((c) => int(c.agreement_id) !== agreementId);
        if (moving.length) {
          await client.query("UPDATE conditions SET agreement_id = $2, updated_at = now() WHERE id = ANY($1::bigint[])",
            [moving.map((c) => Number(c.id)), agreementId]);
          await recordAudit(client, {
            actor, action: "agreement.assign_conditions", targetType: "agreement", targetId: agreementId,
            detail: { agreementNo, moves: moving.map((c) => ({ conditionId: Number(c.id), conditionNo: str(c.condition_no), from: int(c.agreement_id) })) }
          });
        }
        return { moved: moving.length, agreementNo };
      });
    } catch (error) { throw translate(error); }
  }

  async promoteToStandalone(id: number, actor: string): Promise<{ conditionsMoved: number }> {
    try {
      return await inTransaction(this.database, async (client) => {
        const r = await client.query(
          `SELECT a.id, a.agreement_no, a.kind, a.parent_id, a.domain, p.domain AS parent_domain
             FROM agreements a LEFT JOIN agreements p ON p.id = a.parent_id
            WHERE a.id = $1 FOR UPDATE OF a`, [id]);
        const a = r.rows[0] as any;
        if (!a) throw new DomainError("NOT_FOUND", `契約 ${id} が見つかりません`);
        if (str(a.kind) !== "supplement") throw new DomainError("VALIDATION", "単体契約に戻せるのは個別契約（補助文書）だけです");
        const parentId = int(a.parent_id);
        await client.query(
          `UPDATE agreements SET kind = 'standalone', parent_id = NULL,
                  domain = COALESCE(domain, $2, 'license'), updated_at = now()
            WHERE id = $1`, [id, str(a.parent_domain)]);
        const moved = parentId
          ? await client.query(
              `UPDATE conditions c SET agreement_id = $1
                WHERE c.agreement_id = $2
                  AND EXISTS (SELECT 1 FROM document_conditions dc JOIN documents d ON d.id = dc.document_id
                               WHERE dc.condition_id = c.id AND d.agreement_id = $1
                                 AND d.status NOT IN ('void', 'superseded'))
                RETURNING c.id`, [id, parentId])
          : { rows: [] };
        const conditionIds = (moved.rows as Array<{ id: number }>).map((x) => Number(x.id));
        await recordAudit(client, {
          actor, action: "agreement.promote", targetType: "agreement", targetId: id,
          detail: { agreementNo: str(a.agreement_no), parentId, conditionIds }
        });
        return { conditionsMoved: conditionIds.length };
      });
    } catch (error) { throw translate(error); }
  }

  /**
   * 種類・親・種別・方向・相手先・締結日（CSV からは件名・期間なども）を直す。番号は振り直さない。
   * 変わった項目の名前を返す。何も変わらなければ書かない（監査にも残さない）。
   * dryRun は同じ検証と書き込みを通してから巻き戻す（CSV の試算）。
   */
  async remap(id: number, input: RemapInput, actor: string, options: { dryRun?: boolean } = {})
    : Promise<string[]> {
    try {
      return await inTransaction(this.database, async (client) => {
        const cr = await client.query(
          `SELECT a.id, a.kind, a.domain, a.direction, a.parent_id, a.counterparty_id,
                  a.status, a.executed_on, a.title, a.effective_on, a.expires_on, a.auto_renewal,
                  a.counterparty_ref_no, r.resolved_id,
                  (SELECT count(*) FROM agreements k WHERE k.parent_id = a.id)::int AS child_count,
                  (SELECT count(*) FROM conditions c WHERE c.agreement_id = a.id)::int AS condition_count
             FROM agreements a JOIN v_party_resolved r ON r.party_id = a.counterparty_id
            WHERE a.id = $1 FOR UPDATE OF a`, [id]);
        const row = cr.rows[0] as any;
        if (!row) throw new DomainError("NOT_FOUND", `契約 ${id} が見つかりません`);
        const current: RemapCurrent = {
          id, kind: (str(row.kind) ?? "master") as AgreementKind,
          domain: (str(row.domain) as AgreementDomain | null) ?? null,
          direction: directionOf(row.direction),
          parentId: int(row.parent_id), counterpartyId: Number(row.counterparty_id),
          resolvedPartyId: Number(row.resolved_id), childCount: Number(row.child_count ?? 0),
          conditionCount: Number(row.condition_count ?? 0)
        };

        let targetResolved = current.resolvedPartyId;
        if (input.counterpartyId !== undefined && input.counterpartyId !== current.counterpartyId) {
          const tr = await client.query(
            "SELECT resolved_id FROM v_party_resolved WHERE party_id = $1", [input.counterpartyId]);
          if (!tr.rows[0]) throw new DomainError("NOT_FOUND", `取引先 ${input.counterpartyId} が見つかりません`);
          targetResolved = Number((tr.rows[0] as any).resolved_id);
        }

        const parentId = input.parentId !== undefined ? input.parentId : current.parentId;
        let parent: RemapParent | null = null;
        if (parentId) {
          const pr = await client.query(
            `SELECT a.id, a.kind, r.resolved_id
               FROM agreements a JOIN v_party_resolved r ON r.party_id = a.counterparty_id
              WHERE a.id = $1`, [parentId]);
          const p = pr.rows[0] as any;
          if (p) parent = { id: Number(p.id), kind: (str(p.kind) ?? "master") as AgreementKind,
                            resolvedPartyId: Number(p.resolved_id) };
        }

        const next = planRemap(current, input, parent, targetResolved);
        const executed = input.executedOn !== undefined
          ? executedChange(String(row.status ?? ""), input.executedOn) : null;
        for (const [name, value] of [["有効開始日", input.effectiveOn], ["終了日", input.expiresOn]] as const) {
          if (value && !DATE.test(value)) throw new DomainError("VALIDATION", `${name}は YYYY-MM-DD で入れてください`);
        }
        if (input.title !== undefined && !String(input.title).trim()) {
          throw new DomainError("VALIDATION", "件名を空にはできません");
        }
        const extra = {
          title: input.title !== undefined ? String(input.title).trim() : String(row.title ?? ""),
          effectiveOn: input.effectiveOn !== undefined ? input.effectiveOn : dateStr(row.effective_on),
          expiresOn: input.expiresOn !== undefined ? input.expiresOn : dateStr(row.expires_on),
          autoRenewal: input.autoRenewal !== undefined ? input.autoRenewal : row.auto_renewal === true,
          counterpartyRefNo: input.counterpartyRefNo !== undefined
            ? str(input.counterpartyRefNo) : str(row.counterparty_ref_no)
        };

        const changed = [
          next.kind !== current.kind && "種類",
          next.domain !== current.domain && "種別",
          next.direction !== current.direction && "方向",
          next.parentId !== current.parentId && "親契約",
          next.counterpartyId !== current.counterpartyId && "相手先",
          executed && executed.executedOn !== dateStr(row.executed_on) && "締結日",
          executed && executed.status !== String(row.status ?? "") && "状態",
          extra.title !== String(row.title ?? "") && "件名",
          extra.effectiveOn !== dateStr(row.effective_on) && "有効開始日",
          extra.expiresOn !== dateStr(row.expires_on) && "終了日",
          extra.autoRenewal !== (row.auto_renewal === true) && "自動更新",
          extra.counterpartyRefNo !== str(row.counterparty_ref_no) && "相手方番号"
        ].filter((x): x is string => Boolean(x));
        if (!changed.length) return [];

        await noteAgreementChange(client, actor, input.reason);
        await client.query(
          `UPDATE agreements
              SET kind = $2, domain = $3, direction = $4, parent_id = $5, counterparty_id = $6,
                  title = $7, effective_on = $8::date, expires_on = $9::date, auto_renewal = $10,
                  counterparty_ref_no = $11, updated_at = now()
            WHERE id = $1`,
          [id, next.kind, next.domain, next.direction, next.parentId, next.counterpartyId,
           extra.title, extra.effectiveOn, extra.expiresOn, extra.autoRenewal, extra.counterpartyRefNo]);
        if (executed) {
          await client.query(
            `UPDATE agreements
                SET executed_on = $2::date, status = $3,
                    effective_on = COALESCE(effective_on, $2::date), updated_at = now()
              WHERE id = $1`, [id, executed.executedOn, executed.status]);
        }
        await recordAudit(client, {
          actor, action: "agreement.remap", targetType: "agreement", targetId: id,
          detail: {
            before: { kind: current.kind, domain: current.domain, direction: current.direction,
                      parentId: current.parentId, counterpartyId: current.counterpartyId,
                      status: String(row.status ?? ""), executedOn: dateStr(row.executed_on) },
            after: { ...next, ...(executed ?? {}), ...extra },
            changed
          }
        });
        if (options.dryRun) throw new DryRunRollback(changed);
        return changed;
      });
    } catch (error) {
      if (error instanceof DryRunRollback) return error.changed;
      throw translate(error);
    }
  }
}

function allocationsOf(v: unknown): Array<{ conditionId: number; eventId: number | null; amount: number }> {
  const list = (Array.isArray(v) ? v : v ? JSON.parse(String(v)) : []) as Array<Record<string, any>>;
  return list.map((a) => ({ conditionId: Number(a.conditionId), eventId: int(a.eventId), amount: Number(a.amount ?? 0) }));
}

export interface NumberAlignResult { from: string | null; to: string; changed: boolean; reason: string | null }

/**
 * 契約の番号を文書の番号（枝番を外したもの）にそろえる。別の契約がその番号を使っていればそろえない（reason に理由）。
 * 版の記録（agreement_versions）に変更前を残す。
 */
async function alignNumberToDocument(client: Queryable, agreementId: number, documentNo: string, actor: string, why: string)
  : Promise<NumberAlignResult> {
  const to = baseDocumentNumber(documentNo);
  const a = (await client.query("SELECT id, agreement_no FROM agreements WHERE id = $1 FOR UPDATE", [agreementId])).rows[0] as any;
  if (!a) throw new DomainError("NOT_FOUND", `契約 ${agreementId} が見つかりません`);
  const from = str(a.agreement_no);
  if (from === to) return { from, to, changed: false, reason: "もう同じ番号です" };
  const used = (await client.query("SELECT agreement_no FROM agreements WHERE agreement_no = $1 AND id <> $2 LIMIT 1", [to, agreementId])).rows[0];
  if (used) return { from, to, changed: false, reason: `番号 ${to} はほかの契約が使っています` };
  await noteAgreementChange(client, actor, `${why}（契約番号 ${from ?? "なし"} → ${to}）`);
  await client.query("UPDATE agreements SET agreement_no = $2, updated_at = now() WHERE id = $1", [agreementId, to]);
  await recordAudit(client, {
    actor, action: "agreement.renumber", targetType: "agreement", targetId: agreementId,
    detail: { from, to, reason: why }
  });
  return { from, to, changed: true, reason: null };
}
