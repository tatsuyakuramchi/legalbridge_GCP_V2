import type { ConditionSettlement } from "../conditions/settlement.js";
import type { ConditionUsageType } from "./condition-usage.js";
// V3 のドメインモデル。物理の軸は条件、運用の軸は案件。
// 画面もAPIもこの型だけを扱い、テーブルの列名は外へ出さない。

export type Direction = "in" | "out";
export type ConditionKind = "license" | "product" | "service" | "expense" | "fee" | "late_interest";
export type PricingModel = "fixed" | "unit_rate" | "revenue_rate" | "subscription" | "none";
// scheduled は「まだ効いていない予約の版」。契約変更を締結した日に記録し、
// 適用開始日が来たら日次ジョブが active に切り替える。
export type ConditionStatus = "draft" | "active" | "scheduled" | "superseded" | "void";
export type MatterKind = "work" | "outsourcing" | "single";
export type MatterStatus = "todo" | "open" | "waiting" | "blocked" | "done" | "canceled";
export type ScopeType = "region" | "language" | "media" | "channel";
/**
 * 許諾料の扱い（A-048）。in_lieu は制作対価を利用許諾料で払う発注（A-075）：
 * 委託料の行の確定額が保証利用許諾料（＝MG）で、料率型の許諾料はその超過分だけ計算書で払う。
 */
export type LicenseFeeBasis = "separate" | "included" | "free" | "in_lieu";
export const LICENSE_FEE_BASIS_VALUES: readonly LicenseFeeBasis[] = ["separate", "included", "free", "in_lieu"];
export const LICENSE_FEE_BASIS_LABEL: Record<LicenseFeeBasis, string> = {
  separate: "別途", included: "業務委託報酬に含む", free: "無償", in_lieu: "保証利用許諾料が制作対価を兼ねる"
};

export interface PartyRef { id: number; name: string; kind: "corporate" | "individual" }
export interface WorkRef { id: number; workCode: string | null; title: string }

/** 金額は最小通貨単位の整数で持ち、表示のときだけ通貨に戻す。 */
export interface Money { amount: number; currency: string }

export interface ConditionSummary {
  id: number;
  conditionNo: string | null;
  direction: Direction;
  kind: ConditionKind;
  name: string;
  counterparty: PartyRef | null;
  /** 対象の許諾先（A-063）。この許諾先だけに効く料率のとき。空なら一律。 */
  targetParty?: { id: number; name: string } | null;
  work: WorkRef | null;
  /** 載っている契約。条件は契約の明細であって、それ自体が契約書ではない。 */
  agreement: { id: number; agreementNo: string | null; title: string } | null;
  /** 基本契約（agreement が個別契約のとき、その親）。基本契約・単体契約を直接指していれば null。 */
  master?: { id: number; agreementNo: string | null; title: string } | null;
  currency: string;
  pricingModel: PricingModel;
  /** 百万分率。表示は ratePpm / 10000 で % になる。 */
  ratePpm: number | null;
  flatAmount: number | null;
  /** 単価×数量のときの単価。読めないと画面から直せない。 */
  unitAmount: number | null;
  /** 個数。単価と組。単価×個数が定額の既定値になる。 */
  quantity: number | null;
  mgAmount: number | null;
  agAmount: number | null;
  termStart: string | null;
  termEnd: string | null;
  /** 納期。いつまでに納めるか。契約期間の終了日とは別。 */
  deliveryDue: string | null;
  status: ConditionStatus;
  /** この版が適用され始める日。契約期間（termStart）とは別。 */
  effectiveFrom: string | null;
  /** 利用形態（A-027）。自社製造・自社販売／再許諾／自社製造・他社販売／出版（紙）／出版（電子）。 */
  usageType: ConditionUsageType | null;
  /** 共著の取り分（A-068）の一覧用の見出し「A 60%・B 40%」。無ければ空。 */
  sharesLabel?: string | null;
  /** 決着。実績・割当・支払済み・完了扱いから導く。一覧で「支払済み」を畳む。 */
  settlement: ConditionSettlement;
}

export interface ConditionScope { scopeType: ScopeType; label: string; code: string | null }

/**
 * 共著の取り分（A-068。docs/royalty-shares.md）。条件の全体率を、当社から直接払う
 * 権利者ごとに何 % に分けるか。百万分率で、合計 100%。1 者だけ（代表受取）なら持たない。
 */
export type ShareDistribution = "direct" | "representative";

export interface ConditionShare {
  partyId: number;
  partyName: string;
  partyKind: "corporate" | "individual" | null;
  /** 百万分率。600000 = 60%。 */
  sharePpm: number;
  sortOrder: number;
  note: string | null;
  /** 許諾者経由で払う（221）。当社から各人に払う条件で、この人の分だけ相手先が預かって分配する。 */
  viaCounterparty?: boolean;
}

export interface ConditionDetail extends ConditionSummary {
  agreementId: number | null;
  agreementTitle: string | null;
  parentId: number | null;
  parentConditionNo: string | null;
  workPartId: number | null;
  workPartName: string | null;
  exclusivity: "exclusive" | "non_exclusive" | null;
  sublicensable: boolean | null;
  /**
   * 再許諾ごとの別途合意（A-033）。翻訳版再許諾の条件だけが持つ。
   * covered=不要（この条件書で許諾済み）／required=要（相手ごとに別途合意）。
   */
  sublicenseConsent: "covered" | "required" | null;
  /** 再許諾の種類（翻訳版／その他）。出版の再許諾の条件だけが持つ。空は未設定。 */
  sublicenseKind: "translation" | "other" | null;
  /** 版元（対象の許諾先）がさらに第三者へ再許諾している（241）。出版（紙・電子）の作者の条件だけ。 */
  publisherSublicense?: boolean;
  /** 版元からの再許諾先（手入力。241）。 */
  publisherSublicensee?: string | null;
  /** 出版の許諾料の払い方（244）。royalty／lump／lump_advance／lump_separate。 */
  pubFeeMode?: "royalty" | "lump" | "lump_advance" | "lump_separate";
  /**
   * 許諾料の扱い（A-048）。受注者帰属の成果物を使う許諾の対価。
   * separate=別途（率・額）／included=業務委託報酬に含む／free=無償。許諾条件だけが意味を持つ。
   */
  licenseFeeBasis: LicenseFeeBasis;
  /** 報酬名の上書き（保証利用許諾料 など。A-075）。空なら計算方式と帰属先から導く。 */
  rewardLabel: string | null;
  /** 印税対象外（献本等。A-075）。初版の部数と 2 版目以降の割合（%）。許諾条件だけが持つ。 */
  royaltyExemptFirstCopies: number | null;
  royaltyExemptLaterPct: number | null;
  /** クレジット表記（A-076）。許諾条件だけが持つ。creditFromWork なら文書は作品の今の表記を差す。 */
  creditNotice: string | null;
  creditFromWork: boolean;
  /** 初版の算定の基礎（A-077）。本体価格（最小通貨単位）・部数・料率（ppm）・確定の期限（日）。in_lieu の許諾条件が持つ。 */
  firstEditionPrice: number | null;
  firstEditionCopies: number | null;
  firstEditionRatePpm: number | null;
  confirmWithinDays: number | null;
  /** 利用許諾料の価格の基準（A-091）。list=本体価格 / supply=卸価格（再許諾先への供給価格）/ receipts=受領額。空なら従来どおり。 */
  priceBasis: "list" | "supply" | "receipts" | null;
  /**
   * 自動更新（A-039）。許諾期間（termStart / termEnd）を条件ごとに更新する。
   * 更新した回数は持たない。終了日・単位・基準日から数える（renewal.ts）。
   */
  autoRenew: boolean | null;
  /** 更新の単位（月）。12 = 1年。空は 12 として扱う。 */
  renewMonths: number | null;
  /** 更新を止めた日。以後は更新しない（その期間は満了まで有効）。 */
  renewStoppedOn: string | null;
  taxCategory: "taxable" | "reduced" | "exempt" | "included";
  /** 支払条件。「月末締め翌月末払い」。読んで支払期日を出す。 */
  paymentTerms: string | null;
  /** 契約形式（請負・委任など）。紙に書く語。支払条件とは別。 */
  contractForm: string | null;
  /**
   * 準委任の時間精算（A-073）。月間包括枠（時間）までは定額、超過は超過単価 × 時間、
   * 未消化は控除単価 × 時間（空なら減額なし）。時間精算の回は役務提供完了通知書で確認する。
   */
  timeSettlement: boolean;
  hoursIncluded: number | null;
  overageUnitAmount: number | null;
  shortfallUnitAmount: number | null;
  cycle: string | null;
  /**
   * 決済の型（A-071）。この取引は何回払うものか。
   * once=一回きり / fixed_count=回数固定（settlementCount 回）/ term_bound=期間で決まる（settlementCycle ごと）/
   * open=回数無制限（終了後 settlementGraceDays、空は 60 日まで）。空は未設定（移行前）。
   */
  settlementMode: "once" | "fixed_count" | "term_bound" | "open" | null;
  settlementCount: number | null;
  settlementCycle: "month" | "quarter" | "half_year" | "year" | null;
  settlementGraceDays: number | null;
  /** 締めから報告（売上報告・月次報告）の期限までの日数。空なら 30 日（A-074）。 */
  reportDueDays: number | null;
  notes: string | null;
  /** 仕様・成果物。書類の明細の「仕様・成果物」に出る。 */
  spec: string | null;
  /** 成果物の帰属先。orderer=発注者 / contractor=受注者。 */
  deliverableOwnership: "orderer" | "contractor" | null;
  /**
   * 外部で出した発注書の番号。V1・V2 や紙で出した発注書は V3 に文書として無く、
   * 検収書の発注番号を引ける元が無いので、ここに控える。
   * V3 で出した発注書が紐づいていればそちらを優先する。
   */
  orderNo: string | null;
  scopes: ConditionScope[];
  /** 共著の取り分。空なら相手先 1 者に 100%。 */
  shares: ConditionShare[];
  /**
   * 共著の分配を誰がするか（A-070）。direct=当社が受取人ごとに払う（既定）/
   * representative=代表（相手先）が受け取って分配する（取り分は記録だけ。計算書は相手先 1 枚）。
   */
  distribution: ShareDistribution | null;
  balance: ConditionBalance | null;
  /** この条件を出力した文書。参照方向を反転した結果、条件から辿れる。 */
  documents: Array<{ id: number; documentNo: string | null; status: string;
                     issuedAt: string | null; matterId: number | null }>;
  /**
   * この条件を扱っている案件。matter_links の参照方向を反転して読む。
   * 案件が全体の入口なので、条件の側からも付いているかどうかが見えないと困る。
   */
  matters: Array<{ id: number; matterNo: string | null; title: string;
                   kind: string; status: string }>;
  events: Array<{ id: number; eventType: string; occurredOn: string; period: string | null; amount: number }>;
}

/**
 * 改訂の1版。契約変更で金額を直すと版が増える。
 * live が「いま効いている版」。それ以外は役目を終えた記録。
 */
export interface ConditionRevision {
  id: number;
  conditionNo: string | null;
  name: string;
  status: ConditionStatus;
  live: boolean;
  supersededById: number | null;
  /** この版が適用され始める日。予約の版はここが未来になる。 */
  effectiveFrom: string | null;
  /** 古い順の通し番号。画面で「第N版」と呼ぶためのもの。 */
  revision: number;
  currency: string;
  pricingModel: string;
  ratePpm: number | null;
  flatAmount: number | null;
  unitAmount: number | null;
  quantity: number | null;
  mgAmount: number | null;
  agAmount: number | null;
  termStart: string | null;
  termEnd: string | null;
  /** 納期。いつまでに納めるか。契約期間の終了日とは別。 */
  deliveryDue: string | null;
  taxCategory: string;
  paymentTerms: string | null;
  /** 契約形式（請負・委任など）。支払条件とは別。 */
  contractForm: string | null;
  notes: string | null;
  counterparty: { id: number; name: string } | null;
  /** この版に付いている実績と文書の数。消してよいかの判断に使う。 */
  eventCount: number;
  documentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ConditionBalance {
  mgAmount: number;
  agAmount: number;
  plannedTotal: number;
  /** 実績の合計（相殺後の実額）。AG の消化量とは別物。 */
  consumedTotal: number;
  /** AG の消化累計（相殺額）。 */
  agConsumed: number;
  agRemaining: number;
  agConsumptionRate: number | null;
}

export interface MatterSummary {
  id: number;
  matterNo: string | null;
  title: string;
  kind: MatterKind;
  status: MatterStatus;
  ownerName: string | null;
  counterparty: PartyRef | null;
  dueOn: string | null;
  blockedReason: string | null;
  /** 進め方。他社レビュー／自社ドラフト／自社テンプレート。未設定は null。 */
  documentStyle: "counterparty_review" | "own_draft" | "own_template" | null;
  /** 定額の条件の本数と、払い切れた（完了扱い含む）本数。全部済なら「支払済み」の札。 */
  settled: { fixed: number; done: number };
  /** 統合先（A-029）。入っていればこの案件は統合済みで、中身は統合先にある。 */
  mergedIntoId: number | null;
  mergedIntoNo: string | null;
  /** 作品案件の軸（A-044）。 */
  work: WorkRef | null;
  /** 業務案件の事業区分と業務名。 */
  /** 事業区分（A-050）。作品案件にも付く。 */
  businessLine: "store" | "publishing" | "boardgame" | "planning" | "admin" | null;
  businessName: string | null;
  /** 作品案件に制作委託があるか。null は未決定。 */
  production: boolean | null;
  /** 親案件（プロジェクト）。孫まで許す。 */
  parentId: number | null;
  parentNo: string | null;
  parentTitle: string | null;
  childCount: number;
  /** 件名を人が上書きしたか。false なら軸から自動で組む。 */
  titleManual: boolean;
  /** 旧 3 種類から規則で移した印（元の kind）。 */
  remappedFrom: string | null;
}

/** 案件の見出しだけ（親・子・関連の一覧に使う）。 */
export interface MatterRef {
  id: number; matterNo: string | null; title: string; kind: MatterKind; status: MatterStatus;
  counterparty: string | null;
}

/** 案件に付帯する契約と、いまの終了日。完了の判定に使う。 */
export interface MatterAgreementRef {
  id: number; agreementNo: string | null; title: string; kind: string; status: string;
  currentEnd: string | null;
  /** 生きているか（締結済みで、終了日が来ていない・解除されていない）。 */
  live: boolean;
}

/**
 * 取引を進める画面が読む、案件か「案件なし」の文脈。案件の詳細と同じ名前で持つ。
 * 案件なしのときは id・番号・担当が null（取引先と作品から組む）。
 */
export interface TradeContext {
  id: number | null;
  matterNo: string | null;
  title: string;
  ownerName: string | null;
  counterparty: MatterSummary["counterparty"];
  work: MatterSummary["work"];
  works: MatterDetail["works"];
  conditions: MatterDetail["conditions"];
  documents: MatterDetail["documents"];
  agreements: MatterDetail["agreements"];
}

export interface MatterDetail extends MatterSummary {
  /**
   * 案件が扱う作品すべて。先頭が軸の作品（work と同じ）、続けて matter_links の作品。
   * ライセンスで数作品をまとめて扱う案件のため（infra/v3/156）。
   */
  works: Array<{ id: number; workCode: string | null; title: string }>;
  remarks: string | null;
  driveFolderUrl: string | null;
  parent: MatterRef | null;
  children: MatterRef[];
  related: MatterRef[];
  /** 付帯する契約（条件と文書から辿る）。 */
  agreements: MatterAgreementRef[];
  /** 案件は所有せず参照するだけ。ここに並ぶのは全部リンク。 */
  conditions: ConditionSummary[];
  documents: Array<{ id: number; documentNo: string | null; status: string;
                     templateLabel: string | null; templateKey: string | null;
                     counterparty: string | null;
                     /** 相手先ごとに絞って見るための id。 */
                     counterpartyId: number | null;
                     issuedAt: string | null;
                     /** 最後に送った日時と口（gmail / cloudsign）。 */
                     sentAt: string | null; sentVia: string | null;
                     /** 繋がっている合意の状態。executed なら締結済み。 */
                     agreementStatus: string | null;
                     /** 文書が付いている案件。この案件と違えば「参照」（別の案件の文書・契約の記録から辿った基本契約書）。 */
                     matterId: number | null;
                     agreementNo: string | null;
                     /** 参照の文書。link＝別の案件の文書を参照として繋いだ／agreement＝条件の基本契約の文書。この案件の文書なら null。 */
                     reference?: "link" | "agreement" | null }>;
  payments: Array<{ id: number; paymentNo: string | null; direction: Direction; amount: number;
                    currency: string; dueOn: string | null; status: string;
                    /** 管理者が直せる欄（A-041）。 */
                    basisReceivedOn: string | null; paidOn: string | null; note: string | null;
                    /** 源泉税額（保存と同じ単位）。管理者が直せる（A-057）。 */
                    withholdingAmount?: number;
                    /** 払い先。支払は持たないので割当先の条件から引いている。 */
                    counterpartyId: number | null; counterparty: string | null }>;
  communications: Array<{ occurredAt: string; action: string; actor: string; detail: Record<string, unknown> }>;
  links: Array<{ targetType: string; targetRef: string; relation: string;
                 snapshot: Record<string, unknown> }>;
  tasks: Array<{ id: number; title: string; status: string; dueAt: string | null; assigneeName: string | null }>;
}

/** 作品の権利包絡。OUT条件はこれと照合する（個々のIN条件とではない）。 */
export interface RightsEnvelope {
  workId: number;
  workCode: string | null;
  title: string;
  acquiredCount: number;
  termLimit: string | null;
  termLimitedBy: string | null;
  exclusivityLimit: "exclusive" | "non_exclusive" | null;
  exclusivityLimitedBy: string | null;
  sublicensable: boolean;
  sublicenseLimitedBy: string | null;
  /**
   * 許諾できる上限。コードで照合する（名前で比べると「日本」「日本国内」が
   * 別物になる）。移行してきた行はコードを持たないので null が入る。
   */
  scopes: Array<{ scopeType: ScopeType; values: Array<{ code: string | null; label: string }> }>;
}

export type ScopeVerdict = "inside" | "outside" | "unknown";
export interface EnvelopeCheck {
  verdict: ScopeVerdict;
  violations: Array<{ dimension: string; expected: string; actual: string; limitedBy: string | null }>;
}
