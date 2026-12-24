import { documentReviewKey, isCurrentReview, mayDecideDocument } from "./DocumentReview.js";
import { ReadOnlyContext, useReadOnly } from "./read-only.js";
import { DocPeek } from "./DocPeek.js";
import { useKept } from "./kept.js";
import { FALLBACK_ROLES, RoleBadges } from "./DocumentRoles.js";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { ListCount, ListLimit, ListSearch, useDebounced } from "./ListTools.js";
import { StatusTag, SettlementTag } from "./labels.js";
import type { ConditionSummary } from "../server/core/model.js";
import type { TitleNumbering } from "../server/documents/pub-terms.js";
import { PubWorksPanel } from "./PubWorksPanel.js";
import { PartyTermsCompose } from "./PartyTermsCompose.js";
import type { PartyTermsCondition } from "../server/agreements/party-terms.js";
import { api, ApiError, money } from "./api.js";
import type { EntityKind } from "./Relations.js";
import { DocumentDetail, type DocumentRow } from "./DocumentDetail.js";
import { DetailBack } from "./DetailBack.js";
import type { DocPopupHandle } from "./DocPopup.js";
import type { RemakePaymentResult as PaymentRemake } from "../server/royalty/remake-payment.js";
import { FlowBar, type DocFlow, type FlowPhase } from "./FlowBar.js";
import { DocumentFields, kindFor, type Candidate, type FormField } from "./DocumentFields.js";
import { LineItemsEditor, type Row } from "./LineItems.js";
import { remapRowIds, type LedgerPending } from "./PubTitlesTable.js";
import { BulkOrders } from "./BulkOrders.js";
import { SettledImport } from "./SettledImport.js";
import { DocumentImport } from "./DocumentImport.js";
import { SendMany } from "./SendMany.js";
import { SearchSelect, searchParties, staffOptions, type SearchOption } from "./SearchSelect.js";
import { StatementBreakdown, type StatementLine, type StatementTotals } from "./StatementLines.js";
import { LicenseTermsMatrix } from "./LicenseTermsMatrix.js";
import { ConditionLabel } from "./ConditionLabel.js";
import { Working } from "./Working.js";
import { BLANK_INPUT_KEY, blankedNames } from "../server/documents/binding.js";
import { PUB_TERMS_TEMPLATE_HINT } from "../server/documents/pub-terms.js";
import { SUT_USES_FIELD, secondaryUseFieldShown } from "../server/documents/secondary-use.js";
import { intlLicenseFieldShown, isIntlLicenseTemplate } from "../server/documents/intl-license.js";
import { STATEMENT_DETAIL_LINES, statementDetailOn } from "../server/documents/statement-detail.js";
import type { DocumentRefs } from "../server/agreements/party-map.js";
import { REF_NO_MODES, refNoModeOf } from "../server/documents/cite-no.js";
import { FeeAmendmentDialog } from "./FeeAmendmentDialog.js";
import { CollectedWorksEditor } from "./CollectedWorks.js";
import { LateFeesEditor } from "./LateFeesEditor.js";

/** 海外翻訳出版のライセンス契約（基本契約・作品追加覚書・請求書）・画集の契約：何をどの順に入れるか。 */
const INTL_GUIDES: Record<string, { title: string; steps: string[] }> = {
  intl_license_master: { title: "ライセンス契約書（海外翻訳出版）", steps: [
    "「III. ライセンシー」で種別と所在国を選ぶ。所在国を選ぶと、算定通貨・源泉税率・個人情報保護法令・仲裁機関の既定が入る",
    "「IV. 許諾の範囲」で許諾言語・独占・電子版・許諾地域を選ぶ。作品はここでは入れない（作品追加覚書で 1 点ずつ足す）",
    "「VI. 許諾料・報告・支払」で印税率・最低保証部数・支払通貨・受取口座を入れる。印税率と最低保証部数は覚書で作品ごとに変えられる",
    "「VIII. オプション条項」は要るものだけ「含める」。右の「決定前の点検」に何も出なければ決定する。決定すると許諾（OUT）の基本契約ができる"
  ] },
  intl_license_addendum: { title: "作品追加覚書（海外翻訳出版）", steps: [
    "すぐ下の「許諾作品」で「行を足す」を押し、作品ごとに 1 行入れる：台帳の作品・原題・著者・販売定価",
    "印税率・最低保証部数が空なら基本契約の値。電子版を許諾しない作品は「電子版」を「含めない」にする",
    "署名は電子契約が原則。署名済み PDF の交換にするのは、当社が認めたときだけ",
    "決定すると、作品ごとに紙版・電子版の条件明細ができる。初刷定額は請求書（初刷定額）の品目の種になる"
  ] },
  pub_collected_terms_v5: { title: "個別利用許諾条件書V5（出版・対象著作物明細方式）", steps: [
    "① で画集（対象出版物）の条件明細を選ぶ。書目ごとの紙・電子の料率と独占、許諾期間は条件明細から入る",
    "「対象著作物」の行で、対象出版物名（画集の書名）・原著作物（収録の範囲）・著作権表示・第三者権利を入れる",
    "「対象著作物」に作品を 1 行ずつ入れる。Excel の範囲をコピーして「表から貼り付け」か、CSV を読む",
    "「第三者の権利の処理」は既定で「乙が処理する」（当社が版元・商標権者の許諾を取る）。甲に取らせるなら「甲が処理する」を選ぶ。甲の通知先にはメールアドレスが要る",
    "決定すると別紙が Rev.0 になる。以後の追加・削除は、文書の「対象著作物明細」で改訂案を作って甲に送り、合意日（承認の日。10 営業日以内に異議が無ければその満了日）を記録する"
  ] },
  pub_collected_license: { title: "著作物利用許諾契約書（出版用・独立版）", steps: [
    "基本契約を結ばない単発の取引用（画集・アンソロジーに限らず、小説・一般書・漫画などにも使える）。① で対象出版物の条件明細を選ぶ",
    "「対象著作物」の行で、対象出版物名・対象著作物（利用範囲）・著作権表示・第三者権利を入れる",
    "画集など著作物が複数なら「対象著作物」に 1 行ずつ入れる（表から貼り付け・CSV も可）。1 冊＝1 著作物なら「対象著作物の確定」を「別紙なし」にする",
    "出版権の設定、刊行期限、算定方式の特則（実売部数・固定額など）、従前の合意の扱い（新規・切替・併存）は、備考か特約事項に書く",
    "「第三者の権利の処理」「校正・承認の対象」「改訂案の送信時期」を確かめる。甲の通知先にはメールアドレスが要る",
    "決定すると別紙が Rev.0 になる。以後の追加・削除は、文書の「対象著作物明細」で改訂案を作って甲に送り、合意日（承認の日。10 営業日以内に異議が無ければその満了日）を記録する"
  ] },
  pub_coauthor_license: { title: "出版許諾契約書（共著用）", steps: [
    "基本契約を結ばない共著の作品用。共著者 1 人に 1 通。① の頭の「誰宛てに作るか（作者）」でその共著者を選び、共著の取り分の条件明細を載せる",
    "条件明細の「許諾料の分配」は「当社が各人に払う」にしておく。料率は甲（その共著者）の取り分で「2%（全体 10%）」の形で出る",
    "一覧は 1 作品 1 行。許諾期間・著作権表示が全作品で同じなら、一覧の外に 1 回だけ出る。作品が 12 点を超えるなら基本契約V5＋条件書（別紙形式）で作る",
    "「監修の対象」「第三者の権利の処理」を確かめる。ほかの共著者にも同じ作品で 1 通ずつ作る"
  ] },
  intl_license_invoice: { title: "請求書（海外翻訳出版・初刷定額）", steps: [
    "「請求の品目」には作品追加覚書の作品から初刷定額が入る。覚書の番号を選び直せる。手でも直せる",
    "覚書の締結完了日を入れる。支払期限は、追加日と締結完了日の遅いほうから基本契約の日数",
    "支払通貨が算定通貨と違うときは、請求日の換算レートを入れる（公表元は基本契約のとおり）",
    "右の「決定前の点検」に何も出なければ決定する"
  ] }
};

interface TemplateRow {
  id: number; templateKey: string; label: string; category: string | null; numberPrefix: string | null;
}

/** 一覧を案件で絞るときの選択肢。 */
const searchMattersForList = async (q: string): Promise<SearchOption[]> => {
  const r = await api.get<{ matters: Array<{ id: number; matterNo: string | null; title: string }> }>(
    `/matters?q=${encodeURIComponent(q)}`);
  return r.matters.map((m) => ({ value: String(m.id), label: `${m.matterNo ?? `#${m.id}`} ${m.title}` }));
};

/** 一覧の絞り込み。人が見る段階（下書き → 決定 → 送信）に、繋ぎ直し用の1つを足す。 */
const SCOPES = [
  ["all", "すべて"], ["draft", "下書き"], ["decided", "決定済み"], ["sent", "送信済み"],
  ["unlinked", "条件明細なし"], ["role_pending", "役割の反映待ち"]
] as const;
type Scope = (typeof SCOPES)[number][0];
interface Integrations {
  drive: { documents: boolean; matterFolders: boolean };
  channels: Array<{ channel: string; mode: "off" | "dry_run" | "live"; configured: boolean }>;
}
interface PreviewResponse {
  html: string; templateLabel: string;
  /** 本文に差す当社担当者と出どころ（人が選んだ／案件の担当／作業の担当）。 */
  owner?: { name: string; source: "manual" | "matter" | "task" } | null;
  missing: Array<{ name: string; label: string }>; derived: string[];
  values: Record<string, unknown>;
  /** 画面に出す項目。区分と出どころ（計算／自動／手入力）付き。 */
  fields: FormField[];
  /** 入力欄の横に出す候補。押すとその値が入る。 */
  candidates: Candidate[];
  /** 本文が差しているのに空で出る項目。止めはしないが、出す前に見せる。 */
  warnings: Array<{ kind: "bank" | "company" | "staff" | "other"; message: string }>;
  /** 発注書（r7）の 1 ページ目の高さ。収まらないと署名欄が押し出される。r7 でなければ null。 */
  pageFit?: { overflow: boolean; heightMm: number; limitMm: number; message: string } | null;
  /** 明細の欄と、条件・予定・実績から組んだ種の行。 */
  lines: Array<{ name: string; rows: Row[] }>;
  /** 計算書か。金額の枠（対象期間・実績・試算）を出すかどうか。 */
  statement?: boolean;
  /** 出版の条件書：一覧の番号（訂正版は訂正元の番号を引き継ぐ）と欠番。 */
  pubTitles?: TitleNumbering | null;
}
interface EventRow {
  id: number; eventType: string; occurredOn: string | null; period: string | null;
  amount: number; status: string; documentId?: number | null;
  /** 結び付いている文書の番号・状態（別の文書に載っている実績は、その文書を訂正版に含めないと選べない）。 */
  documentNo?: string | null; documentStatus?: string | null;
  /** 載っている文書の受取人（共著の取り分の計算書）。 */
  documentPayeePartyId?: number | null;
  /** どの条件の実績か。条件をまたいで1枚にするので、行に持たせる。 */
  conditionId: number; conditionNo: string | null; conditionName: string;
}

/** 共著の取り分（A-068）。試算が返す、取り分のある条件と受取人ごとの額。 */
interface StatementShares {
  conditionId: number; conditionNo: string | null;
  payee: { partyId: number; name: string; sharePpm: number } | null;
  shares: Array<{ partyId: number; name: string; sharePpm: number; netMinor: number;
                  /** 許諾者経由で預かって分配する分（許諾者の行だけ）。 */
                  via?: Array<{ partyId: number; partyName: string; sharePpm: number }> }>;
}

/**
 * 受取人を選ぶ。取り分のある条件の計算書は、受取人ごとに 1 枚ずつ出す
 * （全体額を取り分で割り、宛名・口座・源泉がその人になる）。
 */
function PayeePicker(
  { shares, value, onChange }: { shares: StatementShares[]; value: number | null; onChange: (id: number | null) => void }
) {
  const people = new Map<number, { name: string; pct: string[]; net: number; via: Set<string> }>();
  for (const c of shares) {
    for (const x of c.shares) {
      const cur = people.get(x.partyId) ?? { name: x.name, pct: [], net: 0, via: new Set<string>() };
      cur.pct.push(`${x.sharePpm / 10000}%`); cur.net += x.netMinor;
      for (const v of x.via ?? []) cur.via.add(v.partyName);
      people.set(x.partyId, cur);
    }
  }
  return (
    <div className="field">
      <span>受取人（共著の取り分）</span>
      <select value={value ?? ""} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
        <option value="">— 受取人を選ぶ —</option>
        {[...people.entries()].map(([id, p]) => (
          <option key={id} value={id}>{p.name}（{p.pct.join("・")}{p.via.size ? `。${[...p.via].join("・")}分を含む` : ""}） {money(p.net)}</option>
        ))}
      </select>
      <small className="faint">
        {value
          ? "この受取人の分だけを 1 枚にします。ほかの受取人は、同じ実績を選んでもう 1 枚出してください"
          : "取り分のある条件が入っています。受取人を選ぶと、その人の額で試算し直します（合計は全体を超えません）"}
      </small>
    </div>
  );
}

/** 条件の取り分（共著）。条件書の「受取人」を選ぶ材料。 */
interface TermsShares { id: number; shares: Array<{ partyId: number; partyName: string; sharePpm: number; viaCounterparty?: boolean }>; distribution: "direct" | "representative";
                        /** 条件の相手先（代表）。受取人の欄には出さない（代表宛ては「相手先宛て」）。 */
                        counterpartyId?: number | null }

/**
 * 受取人（共著者宛て）にできる取り分。代表が分配する条件と、許諾者経由（221）の人の分は相手先（代表・許諾者）の
 * 条件書・計算書に入るので、その人宛ての条件書は作らない。
 */
const payeeShares = (c: TermsShares) => (c.distribution === "representative" ? [] : c.shares.filter((s) => !s.viaCounterparty));

/** 載せた条件すべての相手先（代表）その人か。受取人には選ばせない（選ぶと料率の欄が取り分になり、備考の取り分が出ない）。 */
const isTermsCounterparty = (conditions: TermsShares[], partyId: number | null) =>
  partyId != null && conditions.length > 0 && conditions.every((c) => c.counterpartyId != null && c.counterpartyId === partyId);

/**
 * 条件書の受取人を選ぶ。共著の取り分のある作品の条件書は、相手先（代表）宛てのほかに
 * 共著者ごとにも出せる（甲＝その人。全体の料率とその人の取り分を併記）。
 */
function TermsPayeePicker(
  { conditions, value, onChange }: { conditions: TermsShares[]; value: number | null; onChange: (id: number | null) => void }
) {
  const people = new Map<number, { name: string; count: number }>();
  const viaNames = new Set<string>();
  for (const c of conditions) {
    if (c.distribution !== "representative") for (const s of c.shares) if (s.viaCounterparty) viaNames.add(s.partyName);
    for (const s of payeeShares(c)) {
      const cur = people.get(s.partyId) ?? { name: s.partyName, count: 0 };
      cur.count += 1; people.set(s.partyId, cur);
    }
  }
  // 代表（条件の相手先）その人は並べない。代表宛ては「相手先（代表）宛て」で出す。
  for (const id of [...people.keys()]) { if (isTermsCounterparty(conditions, id)) people.delete(id); }
  if (!people.size) return null;
  for (const p of people.values()) viaNames.delete(p.name);
  const all = conditions.filter((c) => payeeShares(c).length).length;
  return (
    <div className="field">
      <span>受取人（共著の取り分）</span>
      <select value={value ?? ""} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
        <option value="">— 相手先（代表）宛て —</option>
        {[...people.entries()].map(([id, p]) => (
          <option key={id} value={id}>{p.name}{p.count < all ? `（${p.count}/${all} 本の取り分に入っている）` : ""}</option>
        ))}
      </select>
      <small className="faint">
        {value
          ? "甲がこの人になり、一覧の料率（全体）とこの人の取り分を併記します。基本契約はこの人のものを選んでください（選ばなければ単体契約として起こします）"
          : "取り分のある条件が入っています。相手先（代表）宛てなら、このままで備考に取り分が出ます。共著者ごとに出すなら受取人を選んでください（選んだ条件すべての取り分に入っている人だけ通ります）"}
        {viaNames.size > 0 && `。${[...viaNames].join("・")} は許諾者経由の取り分なので、許諾者の条件書に入ります（ここには出しません）`}
      </small>
    </div>
  );
}

/** 一覧の中の紐づけ。件数ではなく番号を出して、そのまま辿れるようにする。 */
function Refs(
  { doc, onOpen }: { doc: DocumentRow; onOpen?: (kind: EntityKind, id: number) => void }
) {
  const shown = doc.conditions.slice(0, 2);
  const rest = doc.conditions.length - shown.length;
  return (
    <span className="reflist" onClick={(e) => e.stopPropagation()}>
      {shown.length
        ? shown.map((c) => (
            <button key={c.id} className="linky"
                    onClick={() => onOpen?.("condition", c.id)}>
              {c.conditionNo ?? `#${c.id}`}
            </button>
          ))
        : <span className="none">条件明細なし</span>}
      {rest > 0 && <span className="none">ほか {rest} 件</span>}
      {doc.matterId
        ? <button className="linky" onClick={() => onOpen?.("matter", doc.matterId!)}>
            {doc.matterNo ?? `#${doc.matterId}`}
          </button>
        : <span className="none">案件なし</span>}
    </span>
  );
}

/** 次の文書の既定値として覚えない欄。取引（契約）ごとに決まるもの。 */
const NO_DEFAULT_FIELDS = new Set(["基本契約名", "基本契約番号"]);

/**
 * 出版の条件書・契約書のひな形か（純粋関数）。受取人（共著の取り分。_payeePartyId）を手入力に添えるかをこれで決める。
 * 共著用の出版許諾契約書（pub_coauthor_license）も入れる。外れていると、プレビュー・保存・決定で受取人が落ち、
 * 甲が条件の相手先（代表）・料率が代表の取り分で出ていた。
 */
export const isPubTermsKey = (templateKey: string): boolean => /^pub_(license_terms|collected|coauthor_license)/.test(templateKey);

export function DocumentsWorkspace(
  { start, openDocumentId, openNonce, openAsDraft, openStep, onSelectDocument, onOpen, onBack, flow, popup, onOpenWorkbench, onOpenWorkbenchFor, onSettleFromOrder, onOpenOrderLedger }: {
    start?: { conditionIds: number[]; eventIds: number[]; matterId?: number | null;
              /** デイリータスクから来たとき、その元の依頼。作った文書を依頼に繋ぐ。 */
              requestId?: number | null;
              /**
               * 呼んだ側が決めているひな形。計算書のように「何を作るか」が
               * 移る前から決まっている経路で渡す。渡さないと既定（先頭）の
               * ひな形で開き、人がもう一度選び直すことになる。
               */
              templateKey?: string | null;
              /**
               * 相手先。条件の無い文書（まだ契約の記録が無い基本契約書）は、条件から相手先を引けない。
               * 作業テーブルが決めている相手先を渡し、相手先の欄（名称・住所・代表者・法人／個人）を引く。
               */
              partyId?: number | null;
              /** この文書を載せる契約（巻き直した新契約の契約書を作るとき）。相手先・期間は契約から引く。 */
              agreementId?: number | null;
              /** 案件から「発注書をまとめて作る」で来た。一括作成を開いた状態にする。 */
              bulk?: boolean;
              /** 案件から「検収済みをまとめて入れる」で来た。 */
              settled?: boolean;
              /** 計算書の訂正版。退かせる元の文書と理由。 */
              supersedesId?: number | null; supersedesExtraIds?: number[]; reason?: string | null;
              /** 計算書の受取人（共著の取り分）。作り直すとき、元の計算書の受取人を選んだ状態で開く。 */
              payeePartyId?: number | null };
    /** 他の画面から「編集」で来たときの文書。下書きならそのままフォームに載せる。 */
    openDocumentId?: number;
    /** 送る流れで開く段（URL から）。 */
    openStep?: string | null;
    /** 一覧で文書を選んだ（URL に写す）。 */
    onSelectDocument?: (id: number) => void;
    /** 押すたびに増える番号。同じ文書をもう一度開く合図。 */
    openNonce?: number;
    onOpen?: (kind: EntityKind, id: number) => void;
    /** 台帳から来たとき、その回へ戻る。 */
    onBack?: { label: string; go: () => void };
    /**
     * 契約 → 条件明細 → 文書 → 送信 と順に進めている途中か。あれば上に流れの帯を出し、
     * 一覧は出さない（この 1 枚を作って送る画面にする）。左の「文書」から開いたときは無い。
     */
    flow?: DocFlow | null;
    /**
     * ほかの画面の上にポップアップで開いている（DocPopup.tsx）。一覧は出さず、この 1 枚だけの画面にする。
     * 閉じれば元の画面の続き。保存していない変更の確かめは guard に入れておく。
     */
    popup?: DocPopupHandle | null;
    /** 「新しく文書を作る」の行き先。文書を作るのは作業テーブル（一括も作業テーブルの一括モード）。 */
    onOpenWorkbench?: (bulk?: "orders" | "judge" | "settled", reviseDocumentId?: number) => void;
    /** 訂正版・下敷きは作業テーブルの①で決める。文書と入り方を渡す。 */
    onOpenWorkbenchFor?: (documentId: number, mode: "revise" | "derive") => void;
    /** 決定した発注書から検収書を作る（支払文書の「発注書から検収書」へ）。 */
    onSettleFromOrder?: (documentId: number) => void;
    /** 国内発注書は発注台帳で作る。テンプレートを後から選ぶ入口も同じ導線にする。 */
    onOpenOrderLedger?: (conditionIds: number[], matterId: number | null) => Promise<void>;
    /** 開く文書を、詳細ではなく「直す」状態（フォーム）で開く（作業テーブルで作った訂正版・下敷きの下書き）。 */
    openAsDraft?: boolean;
  } = {}
) {
  const systemReadOnly = useReadOnly();
  const [templates, setTemplates] = useState<TemplateRow[]>([]);
  const [documents, setDocuments] = useState<DocumentRow[]>([]);
  // ポップアップは一覧を出さないので、一覧の検索の言葉は使わない・覚えない。
  const [keyword, setKeyword] = useKept(popup ? null : "documents.keyword", "");
  const search = useDebounced(keyword);
  const [conditions, setConditions] = useState<ConditionSummary[]>([]);
  /** 支払済み・完了扱いの条件も候補に出すか。既定は出さない。 */
  const [showSettled, setShowSettled] = useState(false);
  const [templateKey, setTemplateKey] = useState(start?.templateKey ?? "");
  // 条件の画面から来たときは、その条件と実績を選んだ状態で開く。
  const [picked, setPicked] = useState<number[]>(start?.conditionIds ?? []);
  // 対象著作物を表で直したときの、台帳（条件明細・作品のクレジット）の保留中の変更。下書き保存・決定で当てる。
  const [ledgerPending, setLedgerPending] = useState<LedgerPending | null>(null);
  // 台帳を当てたら、自動の行とプレビューを読み直す。
  const [ledgerTick, setLedgerTick] = useState(0);
  const [manual, setManual] = useState<Record<string, string>>({});
  /**
   * 人が直した明細の行（items / other_fees / expenses / delivery_line_items）。
   * 無い名前は種のまま（サーバが組んだ行が本文になる）。手入力の文字とは
   * 別に持つ。混ぜると「前回の値」に配列まで覚えてしまう。
   */
  const [lines, setLines] = useState<Record<string, Row[]>>({});
  /**
   * ひな形が要求する項目の一覧と候補。**必ず手入力を空にして取る。**
   *
   * 手入力を送ると、埋まった項目は missing から消える。それを入力欄の元に
   * すると、打ち終わった欄が画面から消える。残数は画面の値で数えれば足りる。
   */
  const [specResult, setSpec] = useState<PreviewResponse | null>(null);
  /** spec がどのひな形のものか。ひな形を変えた直後は前のひな形の項目が残る。 */
  const [specKey, setSpecKey] = useState("");
  const spec = specKey===templateKey ? specResult : null;
  const [specContext, setSpecContext] = useState("");
  const [specFailure,setSpecFailure] = useState<{key:string;message:string}|null>(null);
  const [previewFailure,setPreviewFailure] = useState<{key:string;message:string}|null>(null);
  const [previewAttempt,setPreviewAttempt] = useState(0);
  const [renderKeyResult,setRenderKeyResult] = useState("");
  /** プレビューの本文。入力欄とは別に持つ。打つたびに作り直しても打鍵を邪魔しない。 */
  // warnings：打った値で取り直した注意。行を足した・欄を直したあとの状態で出す（spec の注意は、ひな形と条件を選んだ時点のもの）。
  const [renderedResult, setRendered] = useState<PreviewResponse | null>(null);
  /** 直している下書き。作り直した文書はここに載せて、直してから発行する。 */
  const [draft, setDraft] = useState<{ id: number; no: string | null } | null>(null);
  /** 開いている下書きの案件。条件の候補をこの案件のぶんに絞る。 */
  const [draftMatterId, setDraftMatterId] = useState<number | null>(null);
  /**
   * 訂正版の文脈（退かせる元の版と理由）。台帳・案件から来たときは start に、
   * 文書の画面の「訂正版を作る」や、訂正版の下書きを開き直したときはここに持つ。
   * 計算書の試算（/statement-documents/preview）と決定は、元の版が結んでいる
   * 実績を「空いている」として扱うのにこれが要る。無いと
   * 「実績 #… はすでに別の文書に結ばれています」で止まる。
   */
  const [revise, setRevise] = useState<{ ids: number[]; reason: string | null } | null>(null);
  /**
   * 訂正版の改訂の印「（改訂 n）」を紙とメールに出すか。訂正版は社内の番号に枝番（-R2）が
   * 付くが、紙には元と同じ本体の番号を印字する。印を出さないと相手の手元で新旧が
   * 見分けられないので既定は出す。相手に差し替えを意識させたくないときだけ外す。
   * manual_inputs._showRevision（"1"／"0"）として文書に残る。
   */
  const [showRevision, setShowRevision] = useState(true);
  // 画面で足した元の文書（別の文書に載った実績を引き継ぐとき）があれば、そちらが新しい。
  const reviseCtx = revise ?? (start?.supersedesId
    ? { ids: [start.supersedesId, ...(start.supersedesExtraIds ?? [])], reason: start.reason ?? null }
    : null);
  /**
   * 基本契約（発注書の準拠契約・条件書の基本契約）。null は「選んだ条件に
   * 付いている契約に従う」。条件に契約が無いときや、別の契約に基づくときに選ぶ。
   */
  const [agreementId, setAgreementId] = useState<number | null>(start?.agreementId ?? null);
  /** 文書フォームで選ぶ値（基本契約・発注書番号・個別契約番号）。取引先⇔基本契約のマップと同じ引き方。 */
  const [refs, setRefs] = useState<DocumentRefs | null>(null);
  /** 相手方番号の控えがある引用先（番号の出し方を選ばせるかの判断と、説明に出す）。 */
  const theirNos = useMemo(() => {
    const out: Array<{ ours: string; theirs: string }> = [];
    const seen = new Set<string>();
    const add = (ours: string | null | undefined, theirs: string | null | undefined) => {
      if (!ours || !theirs || seen.has(ours)) return;
      seen.add(ours); out.push({ ours, theirs });
    };
    for (const a of refs?.masters ?? []) add(a.agreementNo, a.counterpartyRefNo);
    for (const d of [...(refs?.linkedOrders ?? []), ...(refs?.purchaseOrders ?? []), ...(refs?.terms ?? [])]) add(d.documentNo, d.counterpartyNo);
    return out;
  }, [refs]);
  /** 検収書の「発注番号」。空なら同じ条件から出ている発注書を自動で辿る。manual_inputs._parentPoNo。 */
  const [parentPoNo, setParentPoNo] = useState("");
  /**
   * 発注書の「対象」（初版の利用許諾料が対価を兼ねる明細）の選び直し（A-085）。
   * null は台帳どおり。配列なら、その条件 id の行だけが対象。manual_inputs._inLieuCovers に保存。
   */
  const [inLieuCovers, setInLieuCovers] = useState<number[] | null>(null);
  /** 選んだ条件のうち「初版…支払済み」の利用許諾条件と、台帳上の対象。 */
  const [feeCovers, setFeeCovers] = useState<Array<{ id: number; conditionNo: string | null; name: string; covers: number[] }>>([]);
  /** 計算書の「契約番号」の個別契約。空なら決定済みの条件書を自動で使う。manual_inputs._termsNo。 */
  const [termsNo, setTermsNo] = useState("");
  /** 引用する番号の出し方（当社／相手方／両方）。manual_inputs._refNoMode。A-072 */
  const [refNoMode, setRefNoMode] = useState<"ours" | "theirs" | "both">("ours");
  /** 案件が決まっているとき、その案件の条件だけを候補に出す（既定）。 */
  const [scopeToMatter, setScopeToMatter] = useState(true);
  /** 差し替え済み（改訂前）の版も候補に出すか。既定は出さない。 */
  const [showSuperseded, setShowSuperseded] = useState(false);
  const [matterConditions, setMatterConditions] = useState<ConditionSummary[] | null>(null);
  /** 一覧で選んでいる文書。右にその文書の詳細を出す。 */
  const [selected, setSelected] = useState<number | null>(null);
  /**
   * 作成中に文書の一覧を開いているか。
   *
   * 作成のフォームは長い（条件書は 24 項目＋2つの表）。その下に全文書の一覧が
   * そのまま続いていて、いま作っているものと関係のない行を延々とスクロール
   * させられていた。作成中は畳んで、必要なら開く。
   */
  const [listWhileComposing, setListWhileComposing] = useState(false);
  /** 旧版を開いている文書。既定は畳む（いまの版だけを読めるようにする）。 */
  const [unfolded, setUnfolded] = useState<Set<number>>(new Set());
  /** 一覧で選んで 1 通で送る文書（同じ相手先の決定済みのもの）。 */
  const [pickedDocs, setPickedDocs] = useState<Set<number>>(new Set());
  const [sendingPicked, setSendingPicked] = useState(false);
  // 決定した結果。番号だけでなく id も持つ（そのまま開けるように）。
  /** 決定した文書。again は「作成のフォームから決定した」（続けてもう1枚作れる）。 */
  const [issued, setIssued] = useState<{ id: number; documentNo: string; again?: boolean; writeBack?: WriteBack | null;
                                         paymentRemake?: PaymentRemake | null } | null>(null);
  /** 下書きを開き直したときに外した無効の条件（番号）。 */
  const [droppedVoid, setDroppedVoid] = useState<string[] | null>(null);
  // 決定したことに気づかず同じ画面を見続けないよう、結果まで運ぶ。
  const issuedRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /**
   * いま走っている操作（保存・決定・プレビュー）。busy はボタンを止めるだけで、何を
   * しているかが見えない。押したボタンの文言と、ボタンの下の「作業中」の帯に使う。
   */
  const [working, setWorking] = useState<{ action: "save" | "issue" | "preview"; what: string; hint?: string } | null>(null);
  /** プレビューを作り直した時刻。押しても見た目が変わらないと効いたか分からない。 */
  const [previewedAt, setPreviewedAt] = useState<string | null>(null);
  const [integrations, setIntegrations] = useState<Integrations | null>(null);
  const [me, setMe] = useState<{ user?: { email: string; role: string } } | null>(null);
  useEffect(() => { api.get<{ user?: { email: string; role: string } }>("/me").then(setMe).catch(() => setMe(null)); }, []);
  const writable = !systemReadOnly && (me?.user?.role === "admin" || me?.user?.role === "legal");
  const [stored, setStored] = useState<string | null>(null);
  // 呼び出した条件の実績。検収書はここの日付と金額を候補に出す。
  const [events, setEvents] = useState<EventRow[]>([]);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [eventsFor,setEventsFor] = useState("");
  const eventsSelection = picked.join(",");
  const eventsReady = !picked.length || (eventsFor === eventsSelection && !eventsError);
  const [pickedEvents, setPickedEvents] = useState<number[]>(start?.eventIds ?? []);
  const [condSearch, setCondSearch] = useState("");
  // 候補から選んだ欄。手で打った欄だけを「前回の値」として覚える。
  const [pickedFields, setPickedFields] = useState<Set<string>>(new Set());
  const form = useRef<HTMLDivElement>(null);

  /**
   * 一覧の絞り込み。
   *
   * 「条件明細なし」は移行文書の繋ぎ直し用。移行してきた文書はほとんど条件が
   * 付いていない（V1 が持っていなかった）ので、残りを上から目で追うのではなく、
   * まだ繋がっていないものだけを出して片づけられるようにする。
   */
  const [scope, setScope] = useState<Scope>("all");
  // 「つながり」の条件明細の欄を開いた状態で出すか。上の案内から押されたとき。
  const [linkConditions, setLinkConditions] = useState(false);
  /**
   * 作成フォームを出しているか。
   *
   * 以前はページの上半分がいつも作成フォームだった。既にある文書を見に来ても、
   * 案件から「編集」で来ても、最初に目に入るのはテンプレートの選択欄で、
   * いま何を開いているのか分からなかった。作るのは押してから。
   *
   * ただし start があるときは別。条件や実績の画面から「文書を作る」で来た人は、
   * もう作ると決めている。ここで閉じておくと、飛んだ先で何も起きていないように
   * 見える（条件と実績は選ばれているのに、それが隠れたフォームの中にある）。
   */
  // 一括作成・検収済みの取込で来たときは、作成フォームではなくその画面を開く。
  const [composing, setComposing] = useState(Boolean(start) && !start?.bulk && !start?.settled);
  /** 一括作成（CSV）を開いているか。束を作ったら一覧をその束で絞る。 */
  const [bulk, setBulk] = useState(Boolean(start?.bulk));
  /** 検収済みの遡及取込。発注書の一括作成とは別の口（作るものが違う）。 */
  const [settled, setSettled] = useState(Boolean(start?.settled));
  const [batchId, setBatchId] = useState<number | null>(null);
  /**
   * 一覧を案件で絞る。取り込みも作成もこの画面からやるので、上げ直した紙が
   * どれかを見るのに、毎回 200 件の一覧から目で探していた。
   */
  const [listMatter, setListMatter] = useState("");
  /** 役割で絞る（終了・清算…。docs/document-roles.md）。空は絞らない。 */
  const [listRole, setListRole] = useState("");
  const [listMatterLabel, setListMatterLabel] = useState<string | null>(null);

  useEffect(() => { void reload(); }, [search, scope, batchId, listMatter, listRole]);

  /**
   * 他の画面から文書を指定して来たとき。
   *
   * 以前は下書きなら作成フォームに載せていた。そのせいで、案件から「編集」を
   * 押しただけでテンプレート選択の画面に飛び、いま何を開いたのか分からなく
   * なっていた。取込文書のようにひな形を持たない文書では、そもそも載らない。
   *
   * 開いたら、まずその文書が何で何に繋がっているかを出す。フォームに載せるのは
   * 「中身を直す」を押したときだけにする。
   */
  useEffect(() => {
    if (!openDocumentId) return;
    setSelected(openDocumentId);
    if (openAsDraft && writable) void openDraft(openDocumentId);
    // openNonce も見る。一覧へ戻ってから同じ文書を開き直すと ID が変わらず、
    // ここが走らないので一覧のままになっていた。
  }, [openDocumentId, openNonce, writable]);

  // 別の文書に移ったら、前の文書で開いた欄は閉じる。
  useEffect(() => { setLinkConditions(false); }, [selected]);

  /** 一覧を一度でも読んだか（下の「消えたら次へ」を、読む前には効かせない）。 */
  const listLoaded = useRef(false);

  /**
   * 選んでいた文書が一覧から消えたら、次の1件へ送る。
   *
   * 「条件明細なし」で絞って上から繋いでいくと、繋いだ瞬間にその行は条件が
   * 付いたので一覧から外れる。詳細が黙って空になると、片づけの手が止まる。
   */
  useEffect(() => {
    if (selected === null) return;
    // 一覧をまだ一度も読んでいない間は送らない。他の画面から文書を指定して来たとき、
    // 一覧より先に届いた空の一覧で「消えた」と見て、選んだ文書を外していた。
    if (!listLoaded.current) return;
    if (documents.some((d) => d.id === selected)) return;
    setSelected(documents[0]?.id ?? null);
  }, [documents]);
  async function reload() {
    try {
      const [t, d, c, i] = await Promise.all([
        api.get<{ templates: TemplateRow[] }>("/document-templates"),
        api.get<{ documents: DocumentRow[] }>(`/documents?${new URLSearchParams({
          ...(search.trim() ? { q: search.trim() } : {}),
          ...(scope === "unlinked" ? { unlinked: "1" } : {}),
          ...(scope === "role_pending" ? { rolePending: "1" } : {}),
          ...(scope === "draft" || scope === "decided" || scope === "sent" ? { phase: scope } : {}),
          ...(batchId ? { batchId: String(batchId) } : {}),
          ...(listMatter ? { matterId: listMatter } : {}),
          ...(listRole ? { role: listRole } : {})
        })}`),
        // 出版の条件書は条件 170 本で1通になる。既定の 200 では台帳の新しい順に
        // 切られて、載せたい条件が候補に出てこない。
        api.get<{ conditions: ConditionSummary[] }>("/conditions?limit=500"),
        api.get<Integrations>("/integrations")
      ]);
      setTemplates(t.templates);
      // 開くよう指定された文書が一覧の 200 件に入っていなければ、単独で引いて先頭に足す。
      // 一覧は下書き・発行日なしが先に並ぶので、決定済みの文書は 200 件から溢れることが
      // あり、溢れると「選んでいた文書が消えたら次へ」で先頭の下書きに飛んでいた。
      let list = d.documents;
      if (openDocumentId && !list.some((x) => x.id === openDocumentId)) {
        const one = await api.get<DocumentRow>(`/documents/${openDocumentId}`).catch(() => null);
        if (one) list = [one, ...list];
      }
      listLoaded.current = true;
      setDocuments(list);
      setConditions(c.conditions);
      setIntegrations(i);
      // ひな形の既定。開き直した下書き（openDraft）が先にひな形を入れていることがあるので、
      // この関数が持つ古い templateKey ではなく、いまの値を見て空のときだけ入れる。
      // 以前は訂正版の下書きを開いた直後にここが走り、発注書の下書きなのにひな形が
      // 一覧の先頭（支払通知書）に替わっていた（下書きはひな形を変えられないので直せない）。
      const wanted = start?.templateKey ?? null;
      if (wanted && !t.templates.some(x=>x.templateKey===wanted)) setError("指定されたひな形が見つかりません。作成対象を選び直してください。");
      if (wanted) setTemplateKey(cur=>cur||wanted);
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
  }

  /**
   * 選んだ条件の実績を全部呼び出す。条件をまたいで選べる（委託料と実費の
   * 検収を1枚に）。条件を外したら、その条件の実績の選択も外す。
   * 条件の画面から実績を指定して来たときは、その選択を消さない。
   */
  useEffect(() => {
    if (!picked.length) { setEvents([]); setPickedEvents([]); setEventsError(null); setEventsFor(""); return; }
    setEventsFor(""); setEventsError(null);
    let live = true;
    const failed: string[] = [];
    Promise.all(picked.map((id) =>
      api.get<{ events: Array<Omit<EventRow, "conditionId" | "conditionNo" | "conditionName">> }>(`/conditions/${id}/events`)
        .then((r) => {
          const c = conditions.find((x) => x.id === id);
          return r.events.filter((e) => e.status === "active").map((e) => ({
            ...e, conditionId: id, conditionNo: c?.conditionNo ?? null, conditionName: c?.name ?? `#${id}`
          }));
        })
        .catch((e: unknown) => {
          // 読めなかったのを「実績が無い」に見せない。
          failed.push(`${conditions.find((x) => x.id === id)?.conditionNo ?? `#${id}`}：${e instanceof ApiError ? e.message : String(e)}`);
          return [] as EventRow[];
        })))
      .then((lists) => {
        if (!live) return;
        const all = lists.flat();
        setEventsError(failed.length ? `実績を読めませんでした（${failed.join("／")}）` : null);
        setEvents(all);
        setEventsFor(eventsSelection);
        // 取得失敗を「選択された実績が消えた」と誤認しない。
        if (!failed.length) setPickedEvents((prev) => prev.filter((id) => all.some((e) => e.id === id)));
      });
    return () => { live = false; };
  }, [picked.join(","), conditions.length, previewAttempt]);

  /**
   * 版の連鎖。参照は新→旧（supersedes_id）の一方向しか無いので、
   * 一覧の中で辿って組み立てる。
   */
  const byId = useMemo(
    () => new Map(documents.map((d) => [d.id, d])), [documents]);

  /**
   * いまの版だけ。退いた版（訂正版に差し替えられたもの）だけを下に畳む。
   *
   * 「後継がいるか」で畳むと、訂正版の下書きを作った瞬間に、まだ有効な発行済み
   * 文書が一覧から消える。退くのは訂正版を発行したときなので、状態で判断する。
   */
  const heads = useMemo(
    () => documents.filter((d) =>
      // 退いた版でも、畳む先（後継）が一覧に居ないなら独立した行として出す。
      // 絞り込むと後継だけ外れることがあり、件数と行数が合わなくなっていた。
      d.status !== "superseded"
      || !documents.some((x) => x.id === d.supersededById)),
    [documents]);

  /** その版が差し替えた、退いた古い版たち（新しい順）。 */
  const ancestorsOf = (d: DocumentRow): DocumentRow[] => {
    const out: DocumentRow[] = [];
    let id = d.supersedesId;
    while (id !== null && byId.has(id) && out.length < 30) {
      const prev = byId.get(id)!;
      // まだ退いていない版はそれ自体が現行。畳まず、独立した行として見せる。
      if (prev.status !== "superseded") break;
      out.push(prev);
      id = prev.supersedesId;
    }
    return out;
  };

  /** 初版から現行までの並び。履歴に出す。 */
  const chainOf = (d: DocumentRow): DocumentRow[] => {
    const newer: DocumentRow[] = [];
    let id = d.supersededById;
    while (id !== null && byId.has(id) && newer.length < 30) {
      const next = byId.get(id)!;
      newer.push(next);
      id = next.supersededById;
    }
    return [...ancestorsOf(d).reverse(), d, ...newer];
  };

  const current = selected === null ? null : byId.get(selected) ?? null;

  /**
   * 選んだ文書だけ、詳細を引き直して一覧の行に混ぜる。
   *
   * 一覧の行は詳細だけの欄（立っている支払など）を持たない。持たないまま
   * 画面に渡すと「支払は立っていない」と読めてしまい、すでに立っている
   * 支払があってもボタンが出て、押してから断られる。
   *
   * 詳細は一覧の上位互換なので、そのまま上書きしてよい。
   */
  useEffect(() => {
    if (selected === null) return;
    let alive = true;
    api.get<DocumentRow>(`/documents/${selected}`)
      .then((one) => {
        if (!alive || !one) return;
        // 一覧にまだ無ければ触らない（一覧を読み終えたときに入る）。空の一覧を map すると
        // 中身の同じ別の配列ができ、「一覧が変わった」として選択が外れていた。
        setDocuments((prev) => prev.some((d) => d.id === one.id)
          ? prev.map((d) => (d.id === one.id ? { ...d, ...one } : d)) : prev);
      })
      .catch(() => { /* 一覧の行のままでも読むぶんには困らない */ });
    return () => { alive = false; };
  }, [selected]);

  /** サーバへ渡す手入力。文字の欄と、直した明細の行を合わせたもの。 */
  /**
   * 当社担当者を人が選ぶ（救済）。空なら自動（案件の担当 → デイリータスクの作業の担当）。
   * 決定済みの計算書の担当が替わったときなど、訂正版でここを選び直せる。
   * manual_inputs の _ownerStaffId として文書に残り、プレビュー・保存・決定で同じ人が差される。
   */
  const [ownerStaffId, setOwnerStaffId] = useState<number | "">("");
  const [staff, setStaff] = useState<Array<{ id: number; name: string; department?: string | null; status?: string }>>([]);
  useEffect(() => {
    api.get<{ staff: typeof staff }>("/staff")
      .then((r) => setStaff(r.staff.filter((x) => (x.status ?? "active") === "active"))).catch(() => setStaff([]));
  }, []);
  /**
   * 海外翻訳出版（請求書の品目など）：表を触っていないときは、画面に出ている種の行をそのまま入力に入れる。
   * 入れないと、表には品目が見えているのに、プレビュー・決定前の点検・決定では品目なし（合計 0）になる。
   */
  const intlSeeded = useMemo(() => (isIntlLicenseTemplate(templateKey)
    ? Object.fromEntries((spec?.lines ?? []).filter((l) => !(l.name in lines) && l.rows.length > 0).map((l) => [l.name, l.rows]))
    : {}), [templateKey, spec, lines]);
  const inputs = useMemo(() => ({ ...manual, ...intlSeeded, ...lines, ...(ownerStaffId ? { _ownerStaffId: ownerStaffId } : {}),
                                  ...(parentPoNo ? { _parentPoNo: parentPoNo } : {}),
                                  ...(inLieuCovers ? { _inLieuCovers: inLieuCovers } : {}),
                                  ...(termsNo ? { _termsNo: termsNo } : {}),
                                  ...(refNoMode !== "ours" ? { _refNoMode: refNoMode } : {}),
                                  // 訂正版だけ。新規の文書に印は無い。
                                  ...(reviseCtx ? { _showRevision: showRevision ? "1" : "0" } : {}) }),
                         [manual, intlSeeded, lines, ownerStaffId, parentPoNo, inLieuCovers, termsNo, refNoMode, reviseCtx, showRevision]);
  const isPurchaseOrder = templateKey === "purchase_order" || templateKey === "intl_purchase_order";
  useEffect(() => {
    if (!isPurchaseOrder || !picked.length) { setFeeCovers([]); return; }
    let live = true;
    api.get<{ licenses: typeof feeCovers }>(`/conditions/fee-covers?ids=${[...picked].sort((a, b) => a - b).join(",")}`)
      .then((r) => { if (live) setFeeCovers(r.licenses); })
      .catch(() => { if (live) setFeeCovers([]); });
    return () => { live = false; };
  }, [isPurchaseOrder, [...picked].sort((a, b) => a - b).join(",")]);
  /** いま対象になっている明細（手で選び直していなければ台帳の対応）。 */
  const effectiveCovers = inLieuCovers ?? [...new Set(feeCovers.flatMap((l) => l.covers))];
  const toggleCover = (id: number, on: boolean) =>
    setInLieuCovers(on ? [...new Set([...effectiveCovers, id])] : effectiveCovers.filter((x) => x !== id));

  // 検収書・納品書は実績1件が明細1行。実績を選ぶ枠を出すかどうかの判断に使う。
  const usesDeliveryLines = (spec?.lines ?? []).some((l) => l.name === "delivery_line_items");
  /**
   * 計算書。ほかのひな形と違って、本文の金額は手入力ではなく実績からの試算で決まる。
   *
   * ここに枠が無かったので、ひな形に「利用許諾料計算書」を選ぶと、条件を選んでも
   * 入力欄が1つも出ないまま「決定する」だけが残っていた（本文が差す金額は
   * 手入力の宣言に無いので、項目一覧にも出てこない）。押せば金額の入っていない
   * 紙が1枚できる。実績を選んで試算し、その試算のまま出す道をここに置く。
   */
  // 判断はサーバが持つ（template-context の isStatementTemplate）。ここで
  // ひな形の名前を並べ直すと、増えたときに片方だけ直して食い違う。
  // ひな形を変えた直後は前のひな形の spec が残っているので、それは使わない。
  const specFresh = specKey === templateKey;
  const isStatement = specFresh && spec?.statement === true;
  // 条件書は明細ではなく2つの表を持つ。名前で見分ける（サーバの seedLines と対）。
  const isLicenseTerms = specFresh
    && (spec?.lines ?? []).some((l) => l.name === "v3_conds");
  const [stmtPeriod, setStmtPeriod] = useState("");
  const [stmtResult, setStmt] = useState<{ lines: StatementLine[]; totals: StatementTotals; stageNotes?: string; settledWarnings?: string[];
                                     shares?: StatementShares[] } | null>(null);
  /**
   * 共著の取り分（A-068）。選んだ条件に取り分があるとき、この計算書の受取人。
   * 1 枚の紙は 1 人宛てなので、受取人ごとに 1 枚ずつ出す。
   */
  const [payeePartyId, setPayeePartyId] = useState<number | null>(start?.payeePartyId ?? null);
  /**
   * 出版の条件書：誰宛てに作るか（作者。① の頭で先に決める）。決めると、作品名で足すときの基準がこの人になり、
   * 単独の作品も共著の取り分も足す順に関係なく載る（決めないと最初に足した作品の相手先＝共著なら代表が基準になり、
   * その後の本人の単独作品が「別の許諾者」で載らなかった）。共著の取り分が載れば受取人（この人）宛て。
   */
  const [addressee, setAddressee] = useState<{ id: number; name: string } | null>(null);
  /** 出版条件書：選んだ条件の取り分（受取人を選ぶ材料）。 */
  const isPubTerms = isPubTermsKey(templateKey);
  /** 表（明細の行）を入力欄より先に出すひな形。二次利用追加条件書は表が本体（作品・料率は表で入れる）。 */
  // 海外翻訳出版のライセンス契約（基本契約・作品追加覚書・請求書）も条件を選ばない（作品・品目は表で入れる）。
  const linesFirst = templateKey === "secondary_use_terms" || isIntlLicenseTemplate(templateKey);
  const [termsShares, setTermsShares] = useState<TermsShares[]>([]);
  useEffect(() => {
    if (!isPubTerms || !picked.length) { setTermsShares([]); return; }
    let live = true;
    api.get<{ conditions: TermsShares[] }>(`/conditions/shares?ids=${[...picked].sort((a, b) => a - b).join(",")}`)
      .then((r) => {
        if (!live) return;
        setTermsShares(r.conditions);
        // 前に受取人として代表その人を選んでいた下書きは、相手先宛てに戻す。
        // 宛先（作者）を決めていて、その人が取り分に入っている共著の条件（相手先は代表）を載せたら、受取人をその人にする。
        setPayeePartyId((cur) => {
          if (isTermsCounterparty(r.conditions, cur)) return null;
          if (cur === null && addressee && r.conditions.some((c) => c.counterpartyId !== addressee.id
            && payeeShares(c).some((x) => x.partyId === addressee.id))) return addressee.id;
          return cur;
        });
      })
      .catch(() => { if (live) setTermsShares([]); });
    return () => { live = false; };
  }, [isPubTerms, [...picked].sort((a, b) => a - b).join(","), addressee?.id]);
  /**
   * 条件の無い文書（基本契約書）の相手先。呼んだ側が決めたもの。開き直した下書きは start が無いので、
   * 下書きに控えた相手先（_partyId）を使う。使わないと、開き直した下書きで相手先の欄が「未入力」になる。
   */
  const startPartyId = start?.partyId ?? (Number(manual._partyId) > 0 ? Number(manual._partyId) : null);
  /**
   * 手入力に受取人を添える（条件書と計算書）。計算書の下書きを保存するときもこれを送る。
   * 添えないと、保存した下書きから受取人が落ち、開き直すと相手先（代表）宛てになって決定できなかった。
   */
  const inputsWithPayee = useMemo(
    () => {
      const withPayee = (isPubTerms || isStatement) && payeePartyId ? { ...inputs, _payeePartyId: payeePartyId } : inputs;
      // 条件の無い文書（基本契約書）は、呼んだ側が決めた相手先を添える（サーバは _partyId から相手先の欄を引く）。
      return !picked.length && startPartyId && !("_partyId" in withPayee) ? { ...withPayee, _partyId: startPartyId } : withPayee;
    },
    [isPubTerms, isStatement, payeePartyId, inputs, picked.length, startPartyId]);
  const [stmtError, setStmtError] = useState<string | null>(null);
  // 条件ごとに実績をまとめる。計算は条件ごと（料率も MG・AG も条件ごとに違う）で、
  // 1枚にまとめるのは印字と支払のまとめ方だけ。
  const stmtEntries = picked
    .map((cid) => ({
      conditionId: cid,
      eventIds: pickedEvents.filter((id) => events.some((e) => e.id === id && e.conditionId === cid))
    }))
    .filter((e) => e.eventIds.length > 0);
  const stmtKey = stmtEntries.map((e) => `${e.conditionId}:${e.eventIds.join("-")}`).join(",");
  // 選んだのに実績が無い条件。ここが空だと、その条件は1行も出ない。
  const withoutEvents = picked.filter((cid) => !events.some((e) => e.conditionId === cid));
  /** 案件。案件や条件の画面から来たとき、または開いた下書きのもの。無ければサーバが条件から引く。 */
  const matterId = start?.matterId ?? draftMatterId ?? null;
  const requestId = start?.requestId ?? null;

  // 案件が決まっていれば、その案件に紐づく条件だけを候補にする。全社の条件が
  // 並ぶと、同じ名前の別案件の条件や改訂前の版を取り違える。
  useEffect(() => {
    if (!matterId) { setMatterConditions(null); return; }
    let live = true;
    api.get<{ conditions: ConditionSummary[] }>(`/conditions?matterId=${matterId}&limit=500`)
      .then((r) => { if (live) setMatterConditions(r.conditions); })
      .catch(() => { if (live) setMatterConditions(null); });
    return () => { live = false; };
  }, [matterId]);
  /**
   * 選んである条件が候補の一覧（新しい順に 500 本まで）に入っていなければ、id で引いて足す。
   * 計算書の作り直しや旧い条件の訂正版では、選んだ条件が 500 本から溢れていることがあり、
   * 溢れると候補に出ず、相手先も決まらず、選び直すこともできなかった。
   */
  const fetchedPicked = useRef<Set<number>>(new Set());
  useEffect(() => {
    if (!listLoaded.current) return;
    const lack = picked.filter((id) => !conditions.some((c) => c.id === id) && !fetchedPicked.current.has(id));
    if (!lack.length) return;
    lack.forEach((id) => fetchedPicked.current.add(id));
    api.get<{ conditions: ConditionSummary[] }>(`/conditions?ids=${lack.join(",")}`)
      .then((r) => setConditions((prev) => [...prev, ...r.conditions.filter((c) => !prev.some((x) => x.id === c.id))]))
      .catch(() => undefined);
  }, [picked, conditions]);
  /** その実績をこの文書に載せられるか（ほかの文書に載っていない。訂正版の元の文書に載っているものは引き継げる）。 */
  /**
   * 共著の取り分の計算書で、ほかの受取人の計算書に載っている実績か。同じ実績から受取人ごとに 1 枚ずつ出すので、
   * その実績は選べる（サーバーも空きとして扱う）。その計算書を訂正版に含めて退かせてはいけない（別の人の計算書が消える）。
   */
  const heldByOtherPayee = (e: EventRow) => Boolean(e.documentId) && payeePartyId != null
    && e.documentPayeePartyId != null && Number(e.documentPayeePartyId) !== Number(payeePartyId);
  const eventPickable = (e: EventRow) => !e.documentId || heldByOtherPayee(e) || (reviseCtx?.ids ?? []).includes(Number(e.documentId));
  const scoped = Boolean(matterId) && scopeToMatter && matterConditions !== null;
  const candidateConditions = (scoped ? matterConditions! : conditions)
    .filter((c) => showSuperseded || picked.includes(c.id) || c.status !== "superseded");
  /** 候補を何行まで描くか。80点の作品を1通に載せるので、押して伸ばせるようにする。 */
  const [shownLimit, setShownLimit] = useState(40);
  /**
   * 絞り込みに当たっている候補。選んだものは、絞り込みに当たらなくても必ず出す
   * （画面から消えると、何を選んだのか分からないまま紙に載る）。
   */
  const matchedConditions = candidateConditions
    .filter((c) => showSettled || picked.includes(c.id) || !c.settlement?.done)
    .filter((c) => {
      const q = condSearch.trim().toLowerCase();
      if (!q) return true;
      return [c.conditionNo, c.name, c.counterparty?.name,
              c.agreement?.title, c.agreement?.agreementNo]
        .some((v) => String(v ?? "").toLowerCase().includes(q));
    });
  const shownConditions = [
    ...matchedConditions.filter((c) => picked.includes(c.id)),
    ...matchedConditions.filter((c) => !picked.includes(c.id)).slice(0, Math.max(0, shownLimit - picked.length))
  ];
  const hiddenConditions = matchedConditions.length - shownConditions.length;
  const supersededCount = (scoped ? matterConditions! : conditions).filter((c) => c.status === "superseded").length;
  const settledCount = (scoped ? matterConditions! : conditions).filter((c) => c.settlement?.done).length;
  /**
   * この文書の相手先。選んだ条件が1社に決まるときだけ。
   * 「探して入れる」でこの取引先の契約・文書を引くのに使う。
   * 混ざっているときは絞らない（どちらの契約かを決められない）。
   */
  /** 選んだ条件の相手先（許諾者）。1 社に決まるときだけ。出版の条件書の「作品名で足す」はこの相手先の条件だけ載せる。 */
  const licensorId = (() => {
    const ids = [...new Set(picked.map((id) => conditions.find((c) => c.id === id)?.counterparty?.id)
      .filter((v): v is number => typeof v === "number"))];
    return ids.length === 1 ? ids[0]! : null;
  })();
  /**
   * 出版の条件書の相手（作品名で足すときの基準）。受取人を選んでいればその人（共著の取り分で出す紙）、
   * 無ければ載せている条件明細の相手先。受取人宛ての紙は条件の相手先（代表）が混ざるので、相手先からは決まらない。
   */
  const pubDocParty = payeePartyId ?? addressee?.id ?? licensorId;
  const pubDocPartyName = pubDocParty === null ? null
    : conditions.find((c) => c.counterparty?.id === pubDocParty)?.counterparty?.name
      ?? termsShares.flatMap((c) => c.shares).find((s) => s.partyId === pubDocParty)?.partyName
      ?? (addressee?.id === pubDocParty ? addressee.name : null);
  /** ① の「この人の条件を全部出す」（作者の出版の条件の一覧。単独と共著の取り分）。 */
  const [showPartyTerms, setShowPartyTerms] = useState(false);
  const [addNote, setAddNote] = useState<string | null>(null);
  /** 宛先（作者）を替える。載せている条件は宛先ごとに違うので外す（確かめてから）。 */
  const changeAddressee = (value: string, option: SearchOption | null) => {
    const id = value ? Number(value) : null;
    if (id === pubDocParty) return;
    if (picked.length && !window.confirm(`宛先を替えると、載せている条件明細 ${picked.length} 本を外します。よいですか？`)) return;
    if (picked.length) setPicked([]);
    setPayeePartyId(null); setAgreementId(null); setAddNote(null);
    setAddressee(id ? { id, name: option?.label ?? "" } : null);
  };
  /** 作者の条件の一覧で選んだ条件を、この文書に載せる。共著の取り分が入れば受取人（その人）宛て。 */
  async function addPartyTerms(chosen: PartyTermsCondition[]) {
    if (!chosen.length || pubDocParty === null) return;
    const party = pubDocParty;
    setAddNote(null);
    try {
      const r = await api.get<{ conditions: ConditionSummary[] }>(`/conditions?ids=${chosen.map((c) => c.id).join(",")}`);
      setConditions((prev) => [...prev, ...r.conditions.filter((c) => !prev.some((p) => p.id === c.id))]);
      setPicked((prev) => [...new Set([...prev, ...r.conditions.map((c) => c.id)])]);
      if (chosen.some((c) => c.role === "share")) setPayeePartyId((cur) => cur ?? party);
      const works = new Set(chosen.map((c) => c.workId ?? `c${c.id}`)).size;
      setAddNote(`${works} 作品（条件明細 ${r.conditions.length} 本）を載せました`);
    } catch (e) { setAddNote(e instanceof ApiError ? e.message : String(e)); }
  }
  // 出版の条件書で一覧を手で直している（訂正版で引き継いだ）とき、足した条件明細の作品の行を一覧の後ろに足す。
  // 足さないと、条件明細を選んでも紙の一覧に出ない（「自動に戻す」で手で直した行ごと作り直すしかなかった）。
  useEffect(() => {
    if (!isPubTerms || !lines.pub_titles || !spec) return;
    const seeds = spec.lines.find((l) => l.name === "pub_titles")?.rows ?? [];
    // 条件を削除・外した作品の行（訂正元から引き継いだ行）は外す。紙にも出ない（サーバの isStalePubRow と同じ見方）。
    const kept = lines.pub_titles.filter((r) => !isStalePubTitleRow(r, seeds));
    const add = missingPubRows(kept, seeds);
    if (add.length || kept.length !== lines.pub_titles.length) {
      setLines((prev) => (prev.pub_titles ? { ...prev, pub_titles: [...prev.pub_titles.filter((r) => !isStalePubTitleRow(r, seeds)), ...add] } : prev));
    }
  }, [spec]);
  const partyId = (() => {
    // 受取人宛ての条件書・計算書は、契約・文書の引き先も受取人（基本契約・個別契約番号の候補が代表のものにならない）。
    if ((isPubTerms || isStatement) && payeePartyId) return payeePartyId;
    const ids = [...new Set(picked
      .map((id) => conditions.find((c) => c.id === id)?.counterparty?.id)
      .filter((v): v is number => typeof v === "number"))];
    // 条件の無い文書（基本契約書）は、呼んだ側が決めた相手先（担当者の候補もここから出る）。
    if (!picked.length && startPartyId) return startPartyId;
    return ids.length === 1 ? ids[0] : null;
  })();
  /** 受取人が条件の相手先（代表）そのものか。そのときは代表宛ての計算書と同じに読む。 */
  const payeeIsCounterparty = Boolean(payeePartyId) && picked.length > 0
    && picked.every((id) => conditions.find((c) => c.id === id)?.counterparty?.id === payeePartyId);
  // 基本契約の選択肢は、この相手先の契約だけ。他社の契約が並ぶと選び間違える。
  useEffect(() => {
    setRefs(null);
    if (!partyId) return;
    let live = true;
    // 選んだ条件も渡す。検収書の発注番号に、条件につながっている発注書（取り込んだものも）を出す。
    const ids = [...picked].sort((a, b) => a - b).join(",");
    api.get<DocumentRefs>(`/agreement-map/parties/${partyId}/document-refs${ids ? `?conditionIds=${ids}` : ""}`)
      .then((r) => { if (live) setRefs(r); })
      .catch(() => { if (live) setRefs(null); });
    return () => { live = false; };
  }, [partyId, [...picked].sort((a, b) => a - b).join(",")]);
  /** 選んだ条件に付いている契約（人が選ばなければこれに従う）。 */
  const conditionAgreement = (() => {
    const found = picked.map((id) => conditions.find((c) => c.id === id)?.agreement).filter(Boolean);
    return found[0] ?? null;
  })();
  const statementRequest = {
    entries: stmtEntries.map((e) => ({...e, period: stmtPeriod.trim() || null, payeePartyId})),
    supersedesId: reviseCtx?.ids[0] ?? null, supersedesExtraIds: reviseCtx?.ids.slice(1) ?? [], manualInputs: inputs
  };
  const statementKey = documentReviewKey(statementRequest, ledgerTick);
  const [stmtResultKey,setStmtResultKey] = useState("");
  const stmt = stmtResultKey === statementKey && eventsReady ? stmtResult : null;
  /**
   * 本文に渡す値。計算書だけ、手入力に試算の行を足す。
   *
   * 決定するときは /statement-documents が試算の行を本文へ焼き付けるのに、
   * プレビューには渡していなかった。右側だけが明細の無い紙を映し、
   * 「当期利用許諾料（グロス）／固定額／金額なし」という、実際には出ない
   * 見た目になっていた。決定で焼き付けるのと同じ行をここでも渡す。
   */
  const previewInputs = useMemo(() => (
    isStatement && stmt
      ? { ...inputs, statementMode: "bundle",
          rs_bundle_lines: stmt.lines, rs_bundle_tax: stmt.totals.tax,
          // 前払いの差し引き後の対価・源泉・振込額も、決定のときと同じ試算の値を映す。渡さないと、前払いの差し引きが
          // プレビューに出ず、訂正版では元の文書の古い値が残って消費税と合わない紙が映っていた。
          rs_bundle_net_ex_tax: stmt.totals.netExTax, rs_bundle_withholding: stmt.totals.withholdingTax,
          rs_bundle_net_transfer: stmt.totals.netTransfer,
          // 前金・後金の説明。決定のときと同じく備考に足して映す。
          rs_stage_notes: stmt.stageNotes ?? "",
          // 受取人（共著の取り分）。宛名・口座がこの人で映る。
          ...(payeePartyId ? { _payeePartyId: payeePartyId } : {}) }
      : inputsWithPayee
  ), [isStatement, stmt, inputsWithPayee, payeePartyId]);
  const body = useMemo(() => ({
    templateKey, conditionIds: picked, eventIds: pickedEvents,
    manualInputs: previewInputs, matterId, agreementId, requestId,
    // 訂正版なら、プレビューの番号も紙に出る形（本体＋改訂の印）で出す。
    supersedesId: reviseCtx?.ids[0] ?? null
  }), [templateKey, picked, pickedEvents, previewInputs, matterId, agreementId, requestId, reviseCtx]);

  // 打つたびに問い合わせない。少し待ってからプレビューを取り直す。


  const [defaultsFor,setDefaultsFor] = useState("");
  const [defaultsError,setDefaultsError] = useState<string|null>(null);
  const defaultsKey=JSON.stringify([templateKey,start?.supersedesId??null]);
  const defaultsReady=Boolean(draft)||defaultsFor===defaultsKey;
  // ひな形を変えたら、前回そのひな形で入れた値を読み込む。
  // 検収者部署・氏名のように毎回同じものを打ち直さずに済む。
  useEffect(() => {
    if (!templateKey) return;
    // 下書きを開いたときは、その下書きの手入力が正。既定で上書きしない。
    if (draft) return;
    let live = true;
    setDefaultsFor("");setDefaultsError(null);
    setManual({}); setLines({}); setPickedFields(new Set());
    const defaults = api.get<{ defaults: Record<string, string> }>(`/document-defaults/${templateKey}`)
      .then((r) => r.defaults ?? {}).catch(() => ({} as Record<string, string>));
    if (!reviseCtx) { void defaults.then(values=>{if(live){setManual(cur=>({...values,...cur}));setDefaultsFor(defaultsKey);}}); return ()=>{live=false;}; }
    // 訂正版は元の文書で人が入れた値を引き継ぐ（支払期日・備考・行の見出し・担当者など）。
    // 引き継がないと、元の紙に入れた支払期日が消え、訂正版の支払が「発生日＋60日」で
    // 立っていた（元 10/20 → 訂正版 12/01）。計算で作る値は決定のときに作り直すので持ってこない。
    void Promise.all([
      defaults,
      api.get<{ templateKey: string | null; manualInputs: Record<string, unknown> }>(`/documents/${reviseCtx.ids[0]}`)
        .catch(() => null)
    ]).then(([base, prev]) => {
      if(!live) return;
      if(!prev){setDefaultsError("訂正元の入力情報を取得できません。元の文書へ戻り、再度開いてください。");return;}
      const carried = prev && prev.templateKey === templateKey ? carryOverInputs(prev.manualInputs ?? {}) : null;
      setManual(cur=>({ ...base, ...(carried?.values ?? {}), ...cur }));
      if (carried) {
        setLines(cur=>({...carried.arrays,...cur}));
        if (carried.ownerStaffId) setOwnerStaffId(carried.ownerStaffId);
        if (carried.parentPoNo) setParentPoNo(carried.parentPoNo);
        setRefNoMode(carried.refNoMode);
        if (carried.termsNo) setTermsNo(carried.termsNo);
      }
      setDefaultsFor(defaultsKey);
    });
    return ()=>{live=false;};
  }, [templateKey, draft?.id, defaultsKey]);

  // ひな形か条件を変えたら、何が要るかを取り直す。押してから足りないと
  // 言われるのでは遅い。
  //
  // **手入力では取り直さない。** 取り直すと入力欄が作り直されて、日本語の
  // 変換中に確定させられる（一文字打つたびに勝手に確定する）。項目の一覧は
  // ひな形と条件と実績だけで決まるので、打っている間は動かさなくてよい。
  //
  // ただし、選び直しで自動の値が変わるもの（当社担当者・発注書番号・個別契約番号・番号の出し方・
  // 受取人）は渡す。渡さないと、当社担当者を替えても「発注元（自社）」の担当者名・部署・電話・
  // メールが前の人のままに見えた（紙は替わっているのに、項目の一覧が古い）。
  const chosenJson = JSON.stringify({
    ...(ownerStaffId ? { _ownerStaffId: ownerStaffId } : {}),
    ...(parentPoNo ? { _parentPoNo: parentPoNo } : {}),
    ...(termsNo ? { _termsNo: termsNo } : {}),
    ...(refNoMode !== "ours" ? { _refNoMode: refNoMode } : {}),
    ...(payeePartyId ? { _payeePartyId: payeePartyId } : {}),
    // 条件の無い文書（基本契約書）は、呼んだ側が決めた相手先を添える。添えないと、入力欄と決定前の点検が
    // 相手先なしで組まれ、プレビューには出ている受注者・許諾者の名称が「未入力」になっていた。
    ...(!picked.length && startPartyId ? { _partyId: startPartyId } : {})
  });
  const specRequest = {templateKey,conditionIds:picked,eventIds:pickedEvents,manualInputs:JSON.parse(chosenJson),
    agreementId,matterId,requestId,documentId:draft?.id??null,supersedesId:reviseCtx?.ids[0]??null};
  const specRequestKey = documentReviewKey(specRequest,ledgerTick);
  const previewRequest = {...body,documentId:draft?.id??null};
  const previewRequestKey = documentReviewKey(previewRequest,ledgerTick);
  const rendered = renderedResult && renderKeyResult===previewRequestKey ? renderedResult : null;
  const specCurrent = specFresh && specContext===specRequestKey && spec !== null;
  const specError = isCurrentReview(specFailure,specRequestKey) ? specFailure.message : null;
  const previewError = isCurrentReview(previewFailure,previewRequestKey) ? previewFailure.message : null;
  useEffect(() => {
    if (!templateKey) { setSpec(null); setSpecKey(""); setSpecContext(""); return; }
    if (!writable || !(composing||draft)) return;
    let live=true;
    setSpecFailure(null);
    api.post<PreviewResponse>("/documents/preview",{...specRequest, manualInputs: JSON.parse(chosenJson)})
      .then(r=>{if(live){setSpec(r);setSpecKey(templateKey);setSpecContext(specRequestKey);}})
      .catch(e=>{if(live){setSpecContext("");setSpecFailure({key:specRequestKey,message:e.message??String(e)});}});
    return ()=>{live=false;};
  },[writable,composing,Boolean(draft),specRequestKey,previewAttempt]);

  // 入力が変わった瞬間に前の本文を非表示。成功した同じ要求の本文だけを点検・決定に使う。
  useEffect(()=>{
    if(!writable || !(composing||draft) || !templateKey) return;
    let live=true;
    setRenderKeyResult(""); setPreviewFailure(null); setPreviewedAt(null);
    const timer=window.setTimeout(()=>{
      api.post<PreviewResponse>("/documents/preview",previewRequest)
        .then(r=>{if(live){setRendered(r);setRenderKeyResult(previewRequestKey);setPreviewedAt(new Date().toLocaleTimeString("ja-JP"));}})
        .catch(e=>{if(live){setRendered(null);setPreviewFailure({key:previewRequestKey,message:e.message??String(e)});}});
    },500);
    return ()=>{live=false;window.clearTimeout(timer);};
  },[writable,composing,Boolean(draft),previewRequestKey,previewAttempt]);

  function runPreview() {
    // 同じ要求の再取得でも、それまでの成功結果を決定に使わせない。
    setError(null);setRenderKeyResult("");setSpecContext("");setStmtResultKey("");setPreviewedAt(null);
    setPreviewAttempt(n=>n+1);
  }

  // 計算書の試算も同じ入力・実績で返ったものだけを本文に重ねる。
  useEffect(()=>{
    if(!writable || !(composing||draft) || !isStatement || !stmtEntries.length || !eventsReady){setStmt(null);setStmtError(null);setStmtResultKey("");return;}
    let live=true;
    setStmtResultKey("");setStmtError(null);
    const timer=window.setTimeout(()=>{
      api.post<{ lines: StatementLine[]; totals: StatementTotals; stageNotes?: string; shares?: StatementShares[]; settledWarnings?: string[] }>("/statement-documents/preview",statementRequest)
        .then(r=>{if(live){setStmt(r);setStmtResultKey(statementKey);setStmtError(null);}})
        .catch(e=>{if(live){setStmt(null);setStmtError(e.message??String(e));}});
    },350);
    return ()=>{live=false;window.clearTimeout(timer);};
  },[writable,composing,Boolean(draft),isStatement,statementKey,eventsReady,previewAttempt]);

  /**
   * 最後に保存した中身。これと違えば「保存していない変更がある」。
   * 「やめる」で黙って捨てないための目印。
   */
  const [savedAt, setSavedAt] = useState<string>("");
  /**
   * 人がフォームを触ったか。新しく作るときは保存の基準（savedAt）が無いので、初期値のまま
   * でも「保存していない変更があります」と出て、やめるときに確認まで出ていた。触るまでは出さない。
   * 下書きを開いているときは保存した中身との比較で見る。
   */
  const [touched, setTouched] = useState(false);
  const snapshot = () => JSON.stringify({ templateKey, picked, pickedEvents, inputs:inputsWithPayee, agreementId, ledgerPending });
  const dirty = (composing || draft) && Boolean(templateKey)
    && (draft || savedAt ? snapshot() !== savedAt : touched);

  /**
   * 下書きとして保存する。番号は振らない。あとで開き直して続きができる。
   *
   * 以前は「決定する」まで何も保存されず、「やめる」で直した中身が消えていた。
   * 実績の選択は下書きの列に無いので、手入力の中に _eventIds として持たせて
   * 開き直したときに戻す。
   */
  /**
   * 保留中の台帳の変更（対象著作物を表で直したもの）を当てる。下書き保存・決定の最初に呼ぶ。
   * 改訂で新しい版ができたら、載せる条件と対象著作物の行の条件 id を新しい版に付け替えた値を返す
   * （state の更新を待たずに、そのまま保存・決定に使う）。当てられなければ例外（保存も決定もしない）。
   */
  async function commitLedger(): Promise<{ conditionIds: number[]; inputs: Record<string, unknown> }> {
    const base = { conditionIds: picked, inputs: inputsWithPayee as Record<string, unknown> };
    if (!ledgerPending) return base;
    setWorking({ action: "save", what: "台帳（条件明細）の変更を確定しています" });
    const { summary: _s, edits: _e, ...payload } = ledgerPending;
    const r = await api.post<{ applied: boolean; items: Array<{ ok: boolean; message: string | null; label: string; target: string; id: number; revisedTo: { id: number } | null }> }>(
      "/work-matrix/apply", { ...payload, creditFrom: null });
    if (!r.applied) {
      const bad = r.items.filter((i) => !i.ok).map((i) => `${i.label}：${i.message}`).join("／");
      throw new ApiError(409, `台帳の変更を当てられませんでした。保存も決定もしていません（${bad}）。「表で直す」で直してください`, "CONFLICT");
    }
    const map: Record<number, number> = {};
    for (const i of r.items) if (i.target === "condition" && i.revisedTo) map[i.id] = i.revisedTo.id;
    const conditionIds = [...new Set(picked.map((id) => map[id] ?? id))];
    const titles = lines.pub_titles;
    const nextTitles = Object.keys(map).length && Array.isArray(titles) ? titles.map((row) => remapRowIds(row, map)) : titles;
    setLedgerPending(null);
    setPicked(conditionIds);
    if (nextTitles !== titles) setLines((prev) => ({ ...prev, pub_titles: nextTitles as Row[] }));
    setLedgerTick((t) => t + 1);
    return { conditionIds, inputs: nextTitles !== titles ? { ...base.inputs, pub_titles: nextTitles } : base.inputs };
  }

  async function saveDraft(): Promise<number | null> {
    if (!writable || busy || (!draft && templateKey==="purchase_order") || !templateKey || !specCurrent || !defaultsReady || !eventsReady || isStatement) return null;
    setError(null); setIssued(null); setStored(null); setBusy(true); setPreviewedAt(null);
    setWorking({ action: "save", what: "下書きを保存しています" });
    try {
      const committed = await commitLedger();
      setWorking({ action: "save", what: "下書きを保存しています" });
      const manualInputs = { ...committed.inputs, _eventIds: pickedEvents };
      let id: number;
      if (draft) {
        await api.patch(`/documents/${draft.id}/draft`, { manualInputs, conditionIds: committed.conditionIds, agreementId });
        id = draft.id;
      } else {
        const r = await api.post<{ id: number }>("/documents",
          { templateKey, conditionIds: committed.conditionIds, manualInputs, matterId, agreementId, requestId });
        id = r.id;
        setDraft({ id, no: null });
      }
      setSavedAt(JSON.stringify({ templateKey, picked: committed.conditionIds, pickedEvents, inputs: committed.inputs, agreementId, ledgerPending: null }));
      setStored(`下書き #${id} を保存しました。一覧の「下書き」から開き直せます`);
      await reload();
      setSelected(id);
      return id;
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); return null; }
    finally { setBusy(false); setWorking(null); }
  }

  /** 保存していない変更があれば、捨ててよいか聞く。 */
  function confirmDiscard(): boolean {
    if (!dirty) return true;
    return window.confirm("保存していない変更があります。捨ててよいですか？\n（残すなら「やめる」を押して「下書きを保存」を押してください）");
  }

  // ポップアップの「閉じる」・Esc が、保存していない変更を確かめられるようにする。
  if (popup) popup.guard.current = confirmDiscard;
  /** この 1 枚だけの画面か（流れの途中・ポップアップ）。一覧と「新しく作る」の口は出さない。 */
  const solo = Boolean(flow || popup);

  // 下書きを作ってから発行する。採番は発行時にだけ進む。
  async function issue() {
    if (!ready) return;
    setError(null); setStored(null); setBusy(true); setPreviewedAt(null);
    setWorking({ action: "issue", what: draft ? "直して決定しています" : "決定しています",
                 hint: "番号を振り、文書を作って保存しています" });
    try {
      let done: { id: number; documentNo: string; writeBack?: WriteBack | null; paymentRemake?: PaymentRemake | null };
      if (isStatement && (reviseCtx || !draft)) {
        // 計算書は 試算 → 発行 → 確定 を1本にしてある。金額は確定時にもう一度
        // 計算し直すので、画面に出ている試算の値は送らない。
        // 訂正版の下書きを開き直したときもこちら（下書きの決定では計算書を結び直せない）。
        // 元の版に付いた理由が無ければ聞く（訂正版は理由が要る）。
        let reason = reviseCtx?.reason ?? null;
        if (reviseCtx && !String(reason ?? "").trim()) {
          reason = window.prompt("訂正版を出す理由を書いてください");
          if (reason === null) { setBusy(false); return; }
        }
        const result = await api.post<{ document: { id: number; documentNo: string; writeBack?: WriteBack }; paymentRemake?: PaymentRemake }>(
          "/statement-documents", {
            // 選んだ基本契約も渡す。渡さないとプレビューと決定で「契約番号」が食い違う。
            templateKey, matterId, requestId, agreementId,
            manualInputs: inputs,
            entries: stmtEntries.map((e) => ({ ...e, period: stmtPeriod.trim() || null, payeePartyId })),
            // 訂正版：決定の瞬間に元の計算書が退き、実績がこちらへ移る。
            supersedesId: reviseCtx?.ids[0] ?? null, supersedesExtraIds: reviseCtx?.ids.slice(1) ?? [], reason
          });
        done = { id: result.document.id, documentNo: result.document.documentNo, writeBack: result.document.writeBack ?? null,
                 paymentRemake: result.paymentRemake ?? null };
        // 開いていた訂正版の下書きは役目を終えたので無効にする（残すと「訂正版の下書きがあります」と出続ける）。
        if (draft) {
          await api.post(`/documents/${draft.id}/void`, { reason: `訂正版 ${done.documentNo} を出し直したため` }).catch(() => undefined);
        }
      } else if (draft) {
        // 開いている下書きを直してから発行する。発行は下書きに保存された
        // 手入力しか見ないので、先に書き戻す。保留中の台帳の変更があれば、その前に当てる。
        const committed = await commitLedger();
        setWorking({ action: "issue", what: "直して決定しています", hint: "番号を振り、文書を作って保存しています" });
        await api.patch(`/documents/${draft.id}/draft`,
          { manualInputs: { ...committed.inputs, _eventIds: pickedEvents }, conditionIds: committed.conditionIds, agreementId });
        const r = await api.post<{ id: number; documentNo: string; writeBack?: WriteBack }>(
          `/documents/${draft.id}/issue`, { eventIds: pickedEvents });
        done = { id: r.id, documentNo: r.documentNo, writeBack: r.writeBack ?? null };
      } else {
        // 下書き→発行→実績への紐づけをサーバ側で1本にしてある。
        // 途中で落ちたときは下書きごと捨てられる。
        // 保留中の台帳の変更があれば先に当てる（改訂で新しい版ができたら、載せる条件をそちらに付け替える）。
        const committed = await commitLedger();
        setWorking({ action: "issue", what: "決定しています", hint: "番号を振り、文書を作って保存しています" });
        const result = await api.post<{ document: { id: number; documentNo: string; writeBack?: WriteBack } }>(
          "/documents/compose", ledgerPending
            ? { ...body, conditionIds: committed.conditionIds,
                manualInputs: committed.inputs.pub_titles ? { ...body.manualInputs, pub_titles: committed.inputs.pub_titles } : body.manualInputs }
            : body);
        done = { id: result.document.id, documentNo: result.document.documentNo, writeBack: result.document.writeBack ?? null };
      }
      setIssued({ ...done, again: true });
      // 手で打った項目だけ覚える。日付と金額は毎回変わるので覚えない
      // （前回の日付が入ったまま気づかず発行してしまう）。
      const keep: Record<string, string> = {};
      for (const f of spec?.fields ?? []) {
        if (f.source !== "manual") continue;   // 自動の欄の上書きは今回だけ
        // 基本契約の名前・番号は選んだ契約から出るもの。単体契約（基本契約なし）の
        // 回に手で入れた名前を覚えると、次の文書で選んだ基本契約と違う名前が出る。
        if (NO_DEFAULT_FIELDS.has(f.name)) continue;
        const kind = kindFor(f.name, f.label, f.type);
        const value = String(manual[f.name] ?? "").trim();
        if (value && !pickedFields.has(f.name) && kind !== "date" && kind !== "amount") {
          keep[f.name] = value;
        }
      }
      if (Object.keys(keep).length) {
        await api.put(`/document-defaults/${templateKey}`, { values: keep }).catch(() => undefined);
      }
      // 項目の一覧は消さない。消すと、続けてもう1枚作るときに空の画面が残る。
      // 日付と金額だけ落として、手で打った文字は次にも使う。
      setManual(keep); setLines({}); setPickedFields(new Set());
      setDraft(null); setPickedEvents([]); setStmt(null); setStmtPeriod(""); setRevise(null); setPayeePartyId(null);
      setAddressee(null); setShowPartyTerms(false);
      setTouched(false);
      await reload();
      // 決定した文書は直せない。作成のフォームを開いたままにすると、決定した
      // ものを直せるように見える（直すと失敗する）。フォームを閉じ、決定した
      // 文書のページを開く。
      setComposing(false); setBulk(false); setRendered(null); setSavedAt("");
      setSelected(done.id);
      // 流れの途中なら、元の画面の段階を「送信」へ進めておく（戻ったときに続きから）。
      flow?.onIssued?.(done.id);
      // 長いフォームの下で押すと、上に出た結果が見えない。結果まで運ぶ。
      issuedRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    } catch (e) {
      const message = e instanceof ApiError ? e.message : String(e);
      // フォームに載せている下書きが、もう決定済みだった（前の決定は通っていたが画面が残っていた、
      // 別の窓・文書のページで決定した、など）。フォームを閉じ、その文書のページを開く。
      if (draft && /下書きだけ直せます（この文書は issued）/.test(message)) {
        const id = draft.id;
        setDraft(null); setRevise(null); setComposing(false); setRendered(null); setTouched(false);
        await reload().catch(() => undefined);
        setSelected(id);
        setStored(`${draft.no ?? `文書 #${id}`} はもう決定済みです（番号が振られています）。いま画面で直した内容は入っていません。直すときは、下の「訂正版を作る」から`);
      } else setError(message);
    }
    finally { setBusy(false); setWorking(null); }
  }

  /**
   * 一覧で選んだ下書きをそのまま発行する。フォームに載せ直す手間を省くため。
   *
   * 訂正版ならこの1回で前の版が退き、実績もこちらへ移る。以前は
   * 「新版を発行」「旧版を無効化」の2手が要り、間の一瞬だけ両方が有効に見えていた。
   *
   * すでにフォームに載せている下書きなら、画面で直した内容を先に書き戻したいので
   * いつもの発行を通す。
   */
  async function issueDraft(id: number) {
    if (!writable || busy) return;
    if (draft?.id === id) { await issue(); return; }
    // 一覧からの決定も同じプレビュー・点検を通す。
    await openDraft(id);
  }

  async function createPayment(id: number) {
    if (!writable || busy) return;
    setError(null); setStored(null); setBusy(true);
    try {
      const r = await api.post<{ paymentId: number; amount: number; dueOn: string | null }>(
        `/documents/${id}/payment`, {});
      setStored(`支払 #${r.paymentId} を立てました`
        + `（${money(r.amount)}${r.dueOn ? `　支払期日 ${r.dueOn}` : ""}）。`
        + "経理提出用は「運用」の出力タブから出せます");
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  // Drive へ保存する。既存ファイルがあれば中身だけ差し替わり、リンクは変わらない。
  /**
   * 無効化。理由を必ず聞く。行は消えず、発行した記録は残る。
   * 外に出したファイルは取り消せないので、そこも伝える。
   */
  async function voidDocument(id: number, no: string | null) {
    if (!writable || busy) return;
    const reason = window.prompt(
      `${no ?? "この文書"} を無効にします。理由を書いてください。\n` +
      "記録は残ります。すでに送付・保存したファイルは取り消せません。");
    if (reason === null) return;
    setBusy(true); setError(null);
    try {
      await api.post(`/documents/${id}/void`, { reason });
      // 決定の結果とは別。無効化に「この文書を開く」を出しても仕方がない。
      setStored(`${no ?? id} を無効にしました`);
      await reload();
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  /**
   * 訂正版を作る。条件・実績・手入力を引き継いだ下書きができるだけで、
   * ここでは前の版はまだ有効なまま。入れ替わるのは訂正版を発行した瞬間。
   * 下書きのまま捨てても、前の版が生きているので穴が開かない。
   */
  async function reissue(id: number, no: string | null) {
    if (!writable || busy) return;
    const reason = window.prompt(
      `${no ?? "この文書"} の訂正版を作ります。訂正の理由を書いてください。\n` +
      "条件も実績も引き継いだ下書きができます。" +
      "決定した瞬間にこの版と入れ替わるので、先に無効にする必要はありません。");
    if (reason === null) return;
    setBusy(true); setError(null);
    try {
      const r = await api.post<{ id: number }>(`/documents/${id}/reissue`, { reason });
      await reload();
      // 作っただけでは直せない。そのまま上のフォームに載せる。
      await openDraft(r.id);
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  /** 変更合意書の明細を直すフォームを開いている下書き。 */
  const [amendEdit, setAmendEdit] = useState<number | null>(null);
  async function openDraft(id: number) {
    if (!writable) return;
    setError(null); setIssued(null); setBusy(true);
    try {
      const d = await api.get<{
        id: number; documentNo: string | null; templateKey: string | null; status?: string;
        matterId: number | null; agreementId: number | null;
        manualInputs: Record<string, unknown>;
        conditions: Array<{ id: number; currentId?: number; conditionNo?: string | null; status?: string; successorId?: number | null }>;
        eventIds: number[];
        supersedesId: number | null; supersedeReason: string | null;
      }>(`/documents/${id}`);
      // 決定済み・無効の文書はフォームに載せない。載せると「直して決定する」が出るが、押しても
      // 「下書きだけ直せます」で止まる（作業テーブルや一覧に残っていた下書きの入口から、決定したあとに開いたとき）。
      // その文書のページを開き、直すなら訂正版を作ってもらう。
      if (d.status && d.status !== "draft") {
        setComposing(false); setDraft(null); setRevise(null); setRendered(null);
        setSelected(d.id);
        setStored(d.status === "issued"
          ? `${d.documentNo ?? `文書 #${d.id}`} はもう決定済みです。中身を直すときは、下の「訂正版を作る」から`
          : `${d.documentNo ?? `文書 #${d.id}`} は下書きではないので直せません（${d.status}）`);
        return;
      }
      // 無効にした条件は外す（載せたままだと決定で「無効または旧版の条件は文書にできません」と止まり、
      // 一覧に無効の条件は出ないので外しようがなかった）。旧版は currentId で今の版に選び直す。
      // 無効の条件に「新しい方」（同じ作品と相手先の生きている条件）があればそれに置き換え、無ければ外す。
      const voided = d.conditions.filter((c) => c.status === "void");
      setDroppedVoid(voided.length
        ? voided.map((c) => `${c.conditionNo ?? `#${c.id}`}${c.successorId ? `（新しい条件 #${c.successorId} に置き換え）` : "（外しました）"}`)
        : null);
      setDraftMatterId(d.matterId ?? null);
      // 訂正版の下書きなら、退かせる元の版を持ち直す（試算と決定で元の版の実績を空きとして扱う）。
      const extra = Array.isArray(d.manualInputs?._supersedesExtra)
        ? (d.manualInputs._supersedesExtra as unknown[]).map(Number).filter((n) => n > 0) : [];
      setRevise(d.supersedesId ? { ids: [d.supersedesId, ...extra], reason: d.supersedeReason ?? null } : null);
      setAgreementId(d.agreementId ?? null);
      if (!d.templateKey) {
        throw new ApiError(400, "ひな形を持たない文書は直せません");
      }
      const values: Record<string, string> = {};
      const arrays: Record<string, Row[]> = {};
      const savedEvents = Array.isArray(d.manualInputs?._eventIds)
        ? (d.manualInputs._eventIds as unknown[]).map(Number).filter((n) => Number.isFinite(n)) : [];
      setOwnerStaffId(Number(d.manualInputs?._ownerStaffId) > 0 ? Number(d.manualInputs._ownerStaffId) : "");
      setParentPoNo(String(d.manualInputs?._parentPoNo ?? ""));
      setInLieuCovers(Array.isArray(d.manualInputs?._inLieuCovers)
        ? (d.manualInputs._inLieuCovers as unknown[]).map(Number).filter((n) => Number.isFinite(n)) : null);
      setTermsNo(String(d.manualInputs?._termsNo ?? ""));
      setRefNoMode(refNoModeOf(d.manualInputs?._refNoMode));
      setShowRevision(String(d.manualInputs?._showRevision ?? "1") !== "0");
      // 受取人（共著の取り分）宛ての下書き。戻さないと、開き直したプレビュー・保存・決定が相手先（代表）宛てになっていた。
      setPayeePartyId(Number(d.manualInputs?._payeePartyId) > 0 ? Number(d.manualInputs._payeePartyId) : null);
      setAddressee(null); setShowPartyTerms(false);
      for (const [k, v] of Object.entries(d.manualInputs ?? {})) {
        if (k === "_eventIds" || k === "_ownerStaffId" || k === "_parentPoNo" || k === "_inLieuCovers" || k === "_termsNo" || k === "_refNoMode" || k === "_showRevision"
            || k === "_payeePartyId") continue;
        if (Array.isArray(v)) arrays[k] = v as Row[];
        else if (v !== null && v !== undefined && typeof v !== "object") values[k] = String(v);
      }
      // draft を先に立てる。ひな形を変えたときの既定読み込みに上書きさせない。
      setComposing(true);
      // 下書きは載せるものが決まっている。② から（① へは見出しで戻れる）。
      setStep("fill");
      setDraft({ id: d.id, no: d.documentNo });
      setTemplateKey(d.templateKey);
      // 改訂で旧版になった条件は、いまの版を選び直す（実績は系列で突き合わせるので残る）。
      setPicked([...new Set(d.conditions
        .map((c) => (c.status === "void" ? c.successorId ?? null : c.currentId ?? c.id))
        .filter((id): id is number => id !== null))]);
      // 実績も戻す。訂正版の下書きなら、前の版が結んでいた実績が返ってくる。
      // ここを空にすると、直して発行するたびに実績を選び直す羽目になる。
      // 実績は 前の版のもの（訂正版）→ 下書きに控えたもの の順で戻す。
      const events = d.eventIds?.length ? d.eventIds : savedEvents;
      setPickedEvents(events);
      setManual(values);
      setLines(arrays);
      setPickedFields(new Set());
      setSavedAt(JSON.stringify({ templateKey: d.templateKey, picked: d.conditions.map((c) => c.id),
                                  pickedEvents: events, inputs: { ...values, ...arrays,
        ...(Number(d.manualInputs?._ownerStaffId) > 0 ? { _ownerStaffId: Number(d.manualInputs._ownerStaffId) } : {}),
        ...(d.manualInputs?._parentPoNo ? { _parentPoNo: String(d.manualInputs._parentPoNo) } : {}),
        ...(Array.isArray(d.manualInputs?._inLieuCovers) ? { _inLieuCovers: d.manualInputs._inLieuCovers.map(Number).filter(Number.isFinite) } : {}),
        ...(d.manualInputs?._termsNo ? { _termsNo: String(d.manualInputs._termsNo) } : {}),
        ...(refNoModeOf(d.manualInputs?._refNoMode) !== "ours" ? { _refNoMode: refNoModeOf(d.manualInputs?._refNoMode) } : {}),
        ...(d.supersedesId ? { _showRevision: String(d.manualInputs?._showRevision ?? "1") === "0" ? "0" : "1" } : {}),
        ...(Number(d.manualInputs?._payeePartyId) > 0 ? { _payeePartyId: Number(d.manualInputs._payeePartyId) } : {})
      }, agreementId: d.agreementId ?? null, ledgerPending: null }));
      form.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  /** 下書きから降りる。作りかけの下書きは残るので、あとで開き直せる。 */
  function closeDraft() {
    setDraft(null); setComposing(false); setRendered(null); setSavedAt(""); setRevise(null); setTouched(false);
    setManual({}); setLines({}); setPickedFields(new Set()); setPickedEvents([]);
    // ひな形は変わらないので既定の読み込みは走らない。ここで戻しておかないと、
    // 下書きを閉じたあとだけ前回の値が出ない画面になる。
    if (templateKey) {
      api.get<{ defaults: Record<string, string> }>(`/document-defaults/${templateKey}`)
        .then((r) => setManual(r.defaults ?? {}))
        .catch(() => undefined);
    }
  }

  async function store(id: number) {
    if (!writable || busy) return;
    setError(null); setStored(null); setBusy(true);
    try {
      const result = await api.post<{ storageUrl: string; mode: string }>(`/documents/${id}/store`);
      setStored(result.mode === "unchanged" ? "すでに保存済みです"
        : result.mode === "replaced" ? "Drive のファイルを差し替えました（リンクは変わりません）"
        : "Drive に保存しました");
      await reload();
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  // 未入力は画面の入力値で数える。項目の一覧は手入力を空にして取っているので、
  // spec.missing はひな形が要求する項目の一覧であって、残数ではない。
  const missingLabels = rendered?.missing?.map(f=>f.label) ?? [];
  const remaining = rendered ? missingLabels.length : null;
  // 作成中（新規・下書きを直している）か。作成中は下の一覧を畳む。
  const composeMode = composing || Boolean(draft);
  /**
   * 作成中に出す面（狭い画面のとき）。ウィンドウを半分にすると入力と
   * プレビューは並ばず、プレビューが入力欄の全長より下に落ちる。
   * 並べられない幅では、見る面を切り替える。
   */
  const [composePane, setComposePane] = useState<"form" | "preview">("form");
  /**
   * 作る手順の段（2026-12）。① 載せるものを選ぶ（ひな形・条件明細・出版の作品一覧・実績。画面いっぱい、プレビューなし）
   * → ② 中身を入れて決定（契約・受取人などの設定、入力欄、プレビューと点検）。条件を選ぶ欄と入力欄が 1 枚に縦に並び、
   * 作るたびに長い条件の一覧を越えて入力欄へ降りていた。条件が決まって来たとき（下書き・訂正版・条件から作る）は ② から。
   */
  const stepsRef = useRef<HTMLDivElement | null>(null);
  const [step, setStep] = useState<"pick" | "fill">(() =>
    start?.templateKey && (start.conditionIds?.length || start.supersedesId || start.partyId || start.agreementId) ? "fill" : "pick");
  const listShown = !composeMode || listWhileComposing;
  /** 流れの帯に出す進み具合。開いている文書が決定済みなら「送る」、送付済みなら「済」。 */
  const flowPhase: FlowPhase = current?.phase === "sent" ? "sent" : current?.status === "issued" ? "issued" : "compose";
  // 計算書は試算が返って初めて出せる。金額の無い紙を出させない。
  const newDomesticOrder = templateKey === "purchase_order" && !draft;
  const canAdvance = Boolean(templateKey) && !busy && (!newDomesticOrder || (Boolean(onOpenOrderLedger) && picked.length > 0));
  const ready = mayDecideDocument({writable,busy,templateAvailable:!newDomesticOrder && Boolean(templateKey)&&(Boolean(draft)||templates.some(t=>t.templateKey===templateKey)),
    specCurrent:specCurrent&&defaultsReady,previewCurrent:rendered!==null,missing:remaining??1,statement:isStatement,calculationCurrent:stmt!==null,eventsReady});


  /** 明細の行の編集欄（ひな形が持つ表の分だけ）。二次利用追加条件書は入力欄より先、それ以外は後に出す。 */
  // 二次利用追加条件書は、表の行に無い利用の欄（再許諾・自社・定額の支払時期）を出さない。表と同じことを二度聞かない。
  const sutRows = templateKey === "secondary_use_terms"
    ? (lines[SUT_USES_FIELD] ?? spec?.lines?.find((l) => l.name === SUT_USES_FIELD)?.rows ?? [])
    : null;
  const formFields = withLiveValues(spec?.fields ?? [], rendered?.fields)
    .filter((f) => sutRows === null || secondaryUseFieldShown(f.name, sutRows))
    // 海外翻訳出版：オフにした条項・「その他」でない手入力の欄などを隠す（紙も同じ条件で出し分ける）。
    .filter((f) => !isIntlLicenseTemplate(templateKey) || intlLicenseFieldShown(templateKey, f.name, manual));
  // 詳細書類の明細は「詳細書類」を「付ける」にしたときだけ出す。
  const lineEditors = !isLicenseTerms && (spec?.lines ?? [])
    .filter((l) => l.name !== STATEMENT_DETAIL_LINES || statementDetailOn(manual))
    // 海外翻訳出版：オフにした条項の表は出さない。
    .filter((l) => !isIntlLicenseTemplate(templateKey) || intlLicenseFieldShown(templateKey, l.name, manual))
    .map((l) => l.name === "late_fees" ? (
    // 遅延損害金：遅れた支払を選んで足す（額は自動で計算）。
    <LateFeesEditor key={l.name} rows={lines[l.name] ?? null} seed={l.rows as Row[]} partyId={partyId}
      documentId={draft?.id ?? null}
      asOf={manual.PAYMENT_DATE || String(formFields.find((f) => f.name === "PAYMENT_DATE")?.value ?? "") || null}
      onChange={(rows) => setLines((prev) => {
        const next = { ...prev };
        if (rows === null) delete next[l.name]; else next[l.name] = rows;
        return next;
      })} />
  ) : l.name === "cw_works" ? (
    // 画集の対象著作物は点数が多いので、詰めた表（貼り付け・CSV の取り込みつき）で入れる。
    <CollectedWorksEditor key={l.name} rows={(lines[l.name] ?? l.rows) as Row[]}
      onChange={(rows) => setLines((prev) => ({ ...prev, [l.name]: rows }))} />
  ) : (
    <LineItemsEditor key={l.name} name={l.name} seed={l.rows}
      ledger={l.name === "pub_titles" ? { pending: ledgerPending, set: (p) => { setLedgerPending(p); setTouched(true); } } : undefined}
      rows={lines[l.name] ?? null} intl={templateKey === "intl_purchase_order"}
      covers={isPurchaseOrder && feeCovers.length > 0 ? { selected: effectiveCovers, toggle: toggleCover } : null}
      onChange={(rows) => setLines((prev) => {
        const next = { ...prev };
        if (rows === null) delete next[l.name]; else next[l.name] = rows;
        return next;
      })} />
  ));
  /** いまの段。条件を選ばないひな形（二次利用追加条件書）は ② だけ。 */
  const composeStep: "pick" | "fill" = linesFirst ? "fill" : step;
  const pickedWorks = new Set(picked.map((id) => {
    const w = conditions.find((x) => x.id === id)?.work?.id;
    return w ? `w${w}` : `c${id}`;
  })).size;
  const templateLabel = templates.find((t) => t.templateKey === templateKey)?.label ?? templateKey;
  const addresseeName = (isPubTerms ? pubDocPartyName : null)
    ?? (partyId ? conditions.find((c) => c.counterparty?.id === partyId)?.counterparty?.name ?? null : null);
  const [contextParty,setContextParty] = useState<{id:number;name:string}|null>(null);
  const [contextAgreement,setContextAgreement] = useState<{id:number;agreementNo:string|null;title:string}|null>(null);
  useEffect(()=>{
    let live=true;
    setContextParty(null);
    if(partyId)api.get<{id:number;name:string}>(`/parties/${partyId}`).then(r=>{if(live)setContextParty(r);}).catch(()=>undefined);
    return ()=>{live=false;};
  },[partyId]);
  useEffect(()=>{
    let live=true;
    setContextAgreement(null);
    if(agreementId)api.get<{agreement:{id:number;agreementNo:string|null;title:string}}>(`/agreements/${agreementId}`).then(r=>{if(live)setContextAgreement(r.agreement);}).catch(()=>undefined);
    return ()=>{live=false;};
  },[agreementId]);
  const sourcePartyName=addresseeName ?? (contextParty?.id===partyId?contextParty?.name:null);
  const sourceAgreement=agreementId ? (contextAgreement?.id===agreementId ? [contextAgreement.agreementNo,contextAgreement.title].filter(Boolean).join(" ") : `#${agreementId}`) : conditionAgreement?.agreementNo??null;
  // 段を移ったら段の見出しへ戻す（① の長い一覧の下で押しても、② の頭から見える）。
  const toSteps = () => requestAnimationFrame(() => stepsRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }));
  const goFill = () => {
    if(!canAdvance || !writable)return;
    if(newDomesticOrder && onOpenOrderLedger) {
      setBusy(true);
      void onOpenOrderLedger(picked,matterId).finally(()=>setBusy(false));
      return;
    }
    setStep("fill"); setComposePane("form"); toSteps();
  };
  const goPick = () => { setStep("pick"); toSteps(); };
  /** 段の見出し（押して行き来できる）。 */
  const composeSteps = linesFirst ? null : (
    <div className="compose-steps" role="tablist" aria-label="作る手順" ref={stepsRef}>
      <button type="button" role="tab" className="chip" aria-selected={composeStep === "pick"} aria-pressed={composeStep === "pick"}
              onClick={goPick}>① 載せるものを選ぶ{picked.length ? `（条件 ${picked.length} 本）` : ""}</button>
      <span className="faint" aria-hidden="true">→</span>
      <button type="button" role="tab" className="chip" aria-selected={composeStep === "fill"} aria-pressed={composeStep === "fill"}
              disabled={!canAdvance} onClick={goFill}>{newDomesticOrder ? "② 発注台帳へ" : "② 中身を入れて決定"}</button>
    </div>
  );
  /** ② の頭：① で選んだもののまとめと、戻る口。 */
  const pickSummary = (
    <div className="pick-summary">
      <div className="stack" style={{ gap: 2 }}>
        <b>{templateLabel}</b>
        <span className="faint">
          {sourcePartyName ? `宛先：${sourcePartyName}${isPubTerms && payeePartyId ? "（受取人宛て）" : ""}　` : partyId ? `宛先：#${partyId}　` : ""}
          {sourceAgreement && `契約：${sourceAgreement}　`}
          {picked.length ? `条件 ${picked.length} 本（作品 ${pickedWorks}）` : "条件明細なし"}
          {pickedEvents.length ? `・実績 ${pickedEvents.length} 件` : ""}
        </span>
        {picked.length>0 && <details><summary className="faint">引き継いだ条件を確認</summary>{picked.map(id=>{const c=conditions.find(x=>x.id===id);return <div key={id} className="faint">{c ? `${c.conditionNo??"#"+id}　${c.name}${c.work?"／"+c.work.title:""}` : `条件 #${id}（情報未取得）`}</div>;})}</details>}
      </div>
      <button type="button" className="btn btn-sm" style={{ marginLeft: "auto" }} onClick={goPick}>載せるものを選び直す</button>
    </div>
  );
  /** ① の下：次へ。 */
  const pickFooter = (
    <div className="compose-actions">
      <button type="button" className="btn primary" disabled={!canAdvance} onClick={goFill}>
        {newDomesticOrder ? "次へ：発注台帳で作成" : picked.length
          ? `次へ：中身を入れる（条件 ${picked.length} 本${pickedEvents.length ? `・実績 ${pickedEvents.length} 件` : ""}）`
          : "次へ：条件明細なしで中身を入れる"}
      </button>
      {!picked.length && <span className="faint">{newDomesticOrder ? "発注に載せる条件明細を選んでください" : "基本契約書など、条件明細を載せない文書はこのまま進めます"}</span>}
    </div>
  );
  return (
    <ReadOnlyContext.Provider value={!writable}><section className={`workspace${selected === null ? "" : " picked"}${solo ? " fullwidth" : ""}`}>
      <header className="workspace-head">
        {flow && <FlowBar flow={flow} phase={flowPhase} onBack={() => { if (confirmDiscard()) flow.back.go(); }} />}
        {onBack && (
          <div className="row" style={{ marginBottom: 4 }}>
            <button className="linky" onClick={() => { if (confirmDiscard()) onBack.go(); }}>← {onBack.label} の台帳へ戻る</button>
          </div>
        )}
        {!popup && <h1>文書</h1>}
        {reviseCtx && (
          <div className="note warn stack" style={{ gap: 6 }}>
            <div>
              <b>訂正版</b>　元の文書 {reviseCtx.ids.map((id) => `#${id}`).join("・")} を退かせて出し直します（理由：{reviseCtx.reason ?? "—"}）。
              決定するまで元の版は有効なままです。元の版が結んでいる実績はこの訂正版に移ります。
            </div>
            {/* 番号は元のまま（社内では枝番 -R2 で区別）。相手に改訂の印を見せるかはここで選ぶ。 */}
            <div className="row" style={{ gap: 10, flexWrap: "wrap", alignItems: "center" }}>
              <span>文書番号は元と同じ番号を印字します（社内の番号には枝番 -R2 が付きます）。</span>
              <label className="row" style={{ gap: 6, alignItems: "center", cursor: "pointer" }}>
                <input type="checkbox" checked={showRevision} onChange={(e) => setShowRevision(e.target.checked)} />
                改訂の印「（改訂 n）」を紙とメールに出して、相手に差し替えだと分かるようにする
              </label>
            </div>
            <span className="faint">
              {showRevision
                ? "番号の後ろに「（改訂 n）」が付きます。相手の手元で新旧の紙を見分けられます"
                : "番号だけを印字します。相手の手元では元の紙と同じ番号になるので、差し替えの連絡を添えてください"}
            </span>
          </div>
        )}
        {requestId && (
          <div className="note">
            <b>デイリータスクの文書</b>　作った文書は依頼 #{requestId} の作業に自動で繋がり、進み具合とメールの下書き（依頼者・担当・件名）に使われます。
          </div>
        )}
        {!solo && <p>文書は条件の出力物。相手先も件名も条件と合意から解決するので、入力するのはそこから決まらないものだけ。</p>}
      </header>

      {/* フォームを開いていないとき（一覧から下書きを決定したとき）の作業中の印。
          フォームを開いているときはボタンの下に出す。 */}
      {working && !(composing || draft) && <Working what={working.what} hint={working.hint} />}
      {error && <div className="alert">{error}</div>}
      {droppedVoid && (
        <div className="note warn">
          無効にした条件：{droppedVoid.join("、")}。同じ作品と相手先の生きている条件があればそれに置き換え、無ければ外しています。このまま決定できます。
          <button className="linky" style={{ marginLeft: 8 }} onClick={() => setDroppedVoid(null)}>閉じる</button>
        </div>
      )}
      {issued && (
        <div ref={issuedRef} className="note ok done-note">
          <div className="row">
            <b>決定しました</b>
            <span className="code">{issued.documentNo}</span>
            <span className="faint">番号が振られ、中身は直せなくなりました。下に決定した文書を開いています（送付・支払・無効化はそこから）</span>
          </div>
          {issued.writeBack && <WriteBackNote w={issued.writeBack} />}
          {/* 計算書の作り直し：元の計算書から立っていた未払の支払を、新しい版の金額で立て直した結果。 */}
          {issued.paymentRemake && (
            <div className={issued.paymentRemake.error ? "note warn" : "faint"} style={{ marginTop: 4 }}>
              元の計算書の未払の支払 {issued.paymentRemake.canceled.map((p) => `${p.paymentNo ?? "（番号なし）"}（${money(p.amount)}${p.status === "approved" ? "・承認済み" : ""}）`).join("・")} を取り消し、
              {issued.paymentRemake.created
                ? <>新しい金額で支払 <span className="code">{issued.paymentRemake.created.paymentNo ?? ""}</span>（{money(issued.paymentRemake.created.amount)}
                    {issued.paymentRemake.created.dueOn ? `　支払期日 ${issued.paymentRemake.created.dueOn}` : ""}）を立て直しました。
                    {issued.paymentRemake.canceled.some((p) => p.status === "approved") ? "承認は取り直してください。" : ""}</>
                : <>立て直しはできませんでした（{issued.paymentRemake.error}）。この計算書の「支払を立てる」から立ててください。</>}
            </div>
          )}
          <div className="row">
            {/* 流れの途中では、決定した文書がこのすぐ下に開いている。押す意味の無いボタンは出さない。 */}
            {!solo && (
              <button className="btn primary btn-sm" onClick={() => {
                // 一覧と詳細は作成中は出ないので、閉じてから開く。
                setComposing(false); setDraft(null); setBulk(false);
                setSelected(issued.id); setIssued(null);
              }}>決定した文書のページへ</button>
            )}
            {onBack && <button className="btn btn-sm" onClick={onBack.go}>← {onBack.label} の台帳へ戻る</button>}
            {issued.again && (
              <button className="btn btn-sm" onClick={() => { setIssued(null); setStep("pick"); setComposing(true); }}>
                続けてもう1枚作る
              </button>
            )}
            {flow ? (
              <button className="btn btn-sm" onClick={flow.back.go}>← {flow.back.label}に戻る</button>
            ) : popup ? (
              <button className="btn btn-sm" onClick={popup.close}>← 閉じて元の画面へ</button>
            ) : (
              <button className="btn btn-sm" onClick={() => {
                setComposing(false); setDraft(null); setBulk(false);
                setRendered(null); setSavedAt(""); setIssued(null);
              }}>閉じて一覧へ</button>
            )}
          </div>
        </div>
      )}
      {stored && <div className="note ok">{stored}</div>}
      {integrations && !integrations.drive.documents && (
        <div className="note">Drive 保存は未設定です（<span className="code">GOOGLE_DRIVE_FOLDER_ID</span>）。文書の作成と決定はそのまま使えます。</div>
      )}

      <div className="stack">
        {writable && !solo && !composing && !draft && !bulk && (
          <div className="row">
            <button className="btn primary" onClick={() => (onOpenWorkbench ? onOpenWorkbench() : (setStep("pick"), setComposing(true)))}
                    title="文書を作る・登録する・繋ぐのは作業テーブルで">
              新しく文書を作る（作業テーブルへ）
            </button>
            {/* 何がまとまるのか分からない名前だった。CSV から作れるのは
                発注書だけなので、そう書く。 */}
            <button className="btn" onClick={() => (onOpenWorkbench ? onOpenWorkbench("orders") : (setBulk(true), setSettled(false)))}>
              ↑ 発注書をまとめて作る
            </button>
            {/* 店舗イベント審判業務は 店舗 → 担当 → 開催日 で決まるので CSV を要らない専用の口。 */}
            {onOpenWorkbench && (
              <button className="btn" onClick={() => onOpenWorkbench("judge")}>店舗イベント審判の発注書</button>
            )}
            {/* 上は「これから出す紙」、こちらは「もう終わった取引」。
                同じ CSV の口でも作るものが違うので、入口から分ける。 */}
            <button className="btn" onClick={() => (onOpenWorkbench ? onOpenWorkbench("settled") : (setSettled(true), setBulk(false)))}>
              ↑ 検収済みをまとめて入れる
            </button>
            <span className="faint">
              ひな形から起こします。すでにある文書を見るだけなら、下の一覧から選んでください
            </span>
          </div>
        )}
        {writable && !solo && !composing && !draft && !bulk && !settled && (
          <DocumentImport matterId={start?.matterId ?? undefined}
                          onDone={() => void reload()} onOpenDocument={(id) => setSelected(id)} />
        )}

        {bulk && !composing && !draft && (
          <BulkOrders templates={templates} initialMatterId={start?.matterId ?? null}
            onOpenDocument={(id) => { setSelected(id); }}
            onClose={() => setBulk(false)}
            onCreated={(id) => { setBatchId(id); void reload(); }} />
        )}

        {settled && !composing && !draft && (
          <SettledImport initialMatterId={start?.matterId ?? null}
            onOpenDocument={(id) => { setSelected(id); }}
            onClose={() => setSettled(false)}
            onCreated={() => { void reload(); }} />
        )}

        {!writable && (composing||draft) && <div className="note">閲覧専用、または文書作成権限を確認中です。保存・決定はできません。</div>}
        {writable && (composing || draft) && (
        <>
        {/* 並べられない幅のときだけ出る切り替え。広い画面では CSS で消える。 */}
        {composeStep === "fill" && <div className="compose-switch">
          <button className="chip" aria-pressed={composePane === "form"}
                  onClick={() => setComposePane("form")}>入力</button>
          <button className="chip" aria-pressed={composePane === "preview"}
                  onClick={() => setComposePane("preview")}>プレビューと点検</button>
        </div>}
        {composeSteps}
        <div className={`compose pane-${composeStep === "pick" ? "form" : composePane} step-${composeStep}`} ref={form} onChangeCapture={() => setTouched(true)}>
          {/* 左：何から作るか → 区分ごとの入力。右：プレビューと点検（付いてくる）。 */}
          <div className="stack compose-main">
          <div className="panel">
            <div className="panel-hd">
              <h2>{draft ? "下書きを直して決定する" : "新しく文書を作る"}</h2>
              {!draft && (
                <button className="btn btn-sm" style={{ marginLeft: "auto" }}
                        onClick={() => {
                          if (!confirmDiscard()) return;
                          // 流れの途中なら、やめた先は元の画面（一覧ではない）。
                          if (flow) { flow.back.go(); return; }
                          if (popup) { popup.close(); return; }
                          setComposing(false); setRendered(null); setSavedAt("");
                        }}>
                  やめる
                </button>
              )}
              {draft && (
                <span className="row" style={{ marginLeft: "auto" }}>
                  <span className="faint">下書き #{draft.id}</span>
                  <button className="btn btn-sm" disabled={busy}
                          onClick={() => { if (confirmDiscard()) closeDraft(); }}>
                    閉じる
                  </button>
                </span>
              )}
            </div>
            <div className="panel-bd stack">
              {draft && (
                <div className="note">
                  下書きを直しています。ひな形は元の版のまま変えられません。
                  直して決定すると、この下書きが決定済みになります。
                </div>
              )}
              {(composeStep === "pick" || linesFirst) && (
              <label className="field">
                <span>テンプレート</span>
                {/* 下書きはひな形の版を持っている。ここで変えても発行はその版で走るので、
                    選ばせない。ひな形を変えたいなら作り直しではなく新規で作る。 */}
                <select value={templateKey} disabled={Boolean(draft)}
                        onChange={(e) => setTemplateKey(e.target.value)}>
                  <option value="">ひな形を選択してください</option>
                  {templates.filter(t=>t.templateKey!=="purchase_order"||Boolean(onOpenOrderLedger)||Boolean(draft)).map((t) => (
                    <option key={t.templateKey} value={t.templateKey}>{t.label}</option>
                  ))}
                </select>
                {/* ひな形の名前は文書の一覧の「種別」にも出るので短くしてある。
                    どちらを選ぶかの手がかりは名前ではなく、ここに出す。 */}
                {PUB_TERMS_TEMPLATE_HINT[templateKey] && (
                  <small className="faint">{PUB_TERMS_TEMPLATE_HINT[templateKey]}</small>
                )}
              </label>
              )}
              {composeStep === "fill" && (linesFirst ? <div className="pick-summary"><b>{templateLabel}</b><span className="faint">{sourcePartyName? `宛先：${sourcePartyName}` : partyId ? `宛先：#${partyId}` : "宛先を本文で確認"}{sourceAgreement ? `　契約：${sourceAgreement}` : ""}</span></div> : pickSummary)}

              {/* 本文の当社担当者（【ご連絡先】・検収者）。ふつうは案件か作業の担当が自動で入る。
                  担当が替わった計算書の訂正版など、自動で決まらないときはここで選ぶ。 */}
              {composeStep === "fill" && (
              <label className="field">
                <span>当社担当者</span>
                {(() => {
                  const auto = spec?.owner && spec.owner.source !== "manual"
                    ? `自動：${spec.owner.name}（${spec.owner.source === "task" ? "デイリータスクの担当" : "案件の担当"}）`
                    : "自動（案件か作業に繋がっていないので空欄になります。選んでください）";
                  return (
                    <SearchSelect value={ownerStaffId === "" ? "" : String(ownerStaffId)} options={staffOptions(staff)}
                                  emptyLabel={auto} valueLabel={auto} placeholder="氏名・部署で探す"
                                  onChange={(v) => setOwnerStaffId(v ? Number(v) : "")} />
                  );
                })()}
                <small className="faint">本文の担当者・連絡先・検収者に差されます。空なら案件（無ければデイリータスクの作業）の担当</small>
              </label>
              )}

              {/* 二次利用追加条件書は条件明細を選ばない（利用の行から決定のときに作る）。選ぶ欄は出さない。 */}
              {!linesFirst && composeStep === "pick" && (
              <div className="stack" style={{ gap: 6 }}>
                {/* 出版の条件書：作品で見る・作品名で足す。条件明細の一覧だけでは数十タイトルの中身が分からない。 */}
                {isPubTerms && (
                  <div className="field">
                    <span>誰宛てに作るか（作者）</span>
                    <div className="stack" style={{ gap: 6, minWidth: 0 }}>
                    <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      <div style={{ flex: 1, minWidth: 220 }}>
                        <SearchSelect value={pubDocParty === null ? "" : String(pubDocParty)} search={searchParties}
                                      valueLabel={pubDocPartyName ?? ""} emptyLabel="決めない（最初に載せた条件の相手先）"
                                      placeholder="作者名・取引先コードで探す" onChange={changeAddressee} />
                      </div>
                      {pubDocParty !== null && (
                        <button type="button" className="chip" aria-pressed={showPartyTerms}
                                onClick={() => setShowPartyTerms((v) => !v)}>
                          この人の条件を全部出す
                        </button>
                      )}
                    </div>
                    <small className="faint">
                      先に決めると、作品名で足すときに単独の作品も共著の取り分も順番に関係なく載ります。
                      共著の取り分が入れば受取人（この人）宛ての条件書になります
                      {isPubTerms && payeePartyId ? "（いまは受取人宛て）" : ""}
                    </small>
                    {showPartyTerms && pubDocParty !== null && (
                      <div className="panel" style={{ padding: 10 }}>
                        <PartyTermsCompose partyId={pubDocParty} onDoc={picked} onChoose={(c) => void addPartyTerms(c)} />
                      </div>
                    )}
                    {addNote && <small className="faint">{addNote}</small>}
                    </div>
                  </div>
                )}
                {isPubTerms && (
                  <PubWorksPanel numbering={spec?.pubTitles ?? null} picked={picked} known={conditions}
                    partyId={pubDocParty} partyName={pubDocPartyName}
                    onPayee={(id) => setPayeePartyId((cur) => cur ?? id)}
                    onAdd={(add) => {
                      setConditions((prev) => [...prev, ...add.filter((c) => !prev.some((p) => p.id === c.id))]);
                      setPicked((prev) => [...new Set([...prev, ...add.map((c) => c.id)])]);
                    }}
                    onRemove={(ids) => {
                      const drop = new Set(ids);
                      setPicked((prev) => prev.filter((id) => !drop.has(id)));
                      // 手入力の一覧（訂正版で引き継いだ行など）からも、その作品の行を外す。
                      setLines((prev) => prev.pub_titles
                        ? { ...prev, pub_titles: prev.pub_titles.filter((r) => !(Array.isArray(r.condition_ids) && r.condition_ids.length
                            && (r.condition_ids as unknown[]).every((id) => drop.has(Number(id))))) }
                        : prev);
                    }} />
                )}
                <div className="row">
                  <span className="faint">
                    この文書に載せる条件明細（契約の中の行）を選ぶ
                  </span>
                  <span className="faint" style={{ marginLeft: "auto" }}>
                    {picked.length ? `${picked.length} 件を選択中` : "選ばなくても作れます"}
                  </span>
                </div>
                <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <input value={condSearch} placeholder="条件番号・名称・相手先・契約で絞る"
                         style={{ flex: 1, minWidth: 200 }} onChange={(e) => setCondSearch(e.target.value)} />
                  {matterId && (
                    <button type="button" className="chip" aria-pressed={scopeToMatter}
                            title="この案件に紐づく条件だけを候補に出す。外すと全社の条件から選べる"
                            onClick={() => setScopeToMatter((v) => !v)}>
                      この案件の条件だけ{matterConditions ? `（${matterConditions.length}）` : ""}
                    </button>
                  )}
                  {supersededCount > 0 && (
                    <button type="button" className="chip" aria-pressed={showSuperseded}
                            title="改訂前の版（差し替え済み）も候補に出す。ふつうは今の版に載せる"
                            onClick={() => setShowSuperseded((v) => !v)}>
                      旧版も表示（{supersededCount}）
                    </button>
                  )}
                  {/* 支払済み・完了扱いの条件は既定で出さない。検収書を作るときに
                      払い終えた条件が何十本も並ぶと、載せる条件が探せない。 */}
                  <button type="button" className="chip" aria-pressed={showSettled}
                          title="支払済み・完了扱いの条件も候補に出す"
                          onClick={() => setShowSettled((v) => !v)}>
                    完了も表示{settledCount ? `（${settledCount}）` : ""}
                  </button>
                </div>
                <div className="picker">
                  {shownConditions
                    .map((c) => (
                    <label key={c.id} className="pick">
                      <input type="checkbox" checked={picked.includes(c.id)}
                             onChange={(e) => {
                               setPicked((prev) => e.target.checked
                                 ? [...prev, c.id] : prev.filter((id) => id !== c.id));
                             }} />
                      <span className={`tag ${c.direction}`}>{c.direction === "in" ? "IN" : "OUT"}</span>
                      {/* 出すものは型で変える。ライセンスは作品と取引モデル、
                          業務委託は件名と金額で見分ける。 */}
                      <ConditionLabel c={c} />
                      {c.settlement && c.settlement.state !== "open" && <SettlementTag settlement={c.settlement} compact />}
                      {/* 発注書で「初版…支払済み」の利用許諾条件を載せるとき、委託料の行ごとに対象かどうかを切り替える（A-085）。 */}
                      {isPurchaseOrder && feeCovers.length > 0 && c.kind === "service" && picked.includes(c.id) && (
                        <label className="row" style={{ gap: 4, marginLeft: 8 }}
                               title="初版の利用許諾料がこの行の対価を兼ねる（発注書の利用許諾条件の「対象」と仮計算の印、特約の対象に出る）"
                               onClick={(e) => e.stopPropagation()}>
                          <input type="checkbox" checked={effectiveCovers.includes(c.id)}
                                 onChange={(e) => toggleCover(c.id, e.target.checked)} />
                          <span className="faint">初版利用許諾料の対象</span>
                        </label>
                      )}
                      {/* どの契約の明細かが分かると、選び間違いが減る。 */}
                      <span className="faint" style={{ marginLeft: "auto" }}>
                        {c.agreement ? c.agreement.title : "契約なし"}
                      </span>
                    </label>
                  ))}
                </div>
                {/* 80点の作品（条件 170 本）を1通に載せることがある。1件ずつ押して
                    いられないので、絞り込んだぶんをまとめて選べるようにする。
                    選んだ数と、出していない件数もここで分かるようにする。 */}
                <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                  <span className="faint">
                    選択 {picked.length} 件／候補 {matchedConditions.length} 件
                    {hiddenConditions > 0 && `（うち ${hiddenConditions} 件は未表示）`}
                  </span>
                  {matchedConditions.length > 0 && (
                    <button type="button" className="btn btn-sm"
                            onClick={() => setPicked((prev) => [...new Set([...prev, ...matchedConditions.map((c) => c.id)])])}>
                      この {matchedConditions.length} 件をまとめて選ぶ
                    </button>
                  )}
                  {hiddenConditions > 0 && (
                    <button type="button" className="btn btn-sm"
                            onClick={() => setShownLimit((n) => n + 100)}>
                      もっと出す（+100）
                    </button>
                  )}
                  {picked.length > 0 && (
                    <button type="button" className="btn btn-sm" onClick={() => setPicked([])}>
                      選択をすべて外す
                    </button>
                  )}
                </div>
              </div>
              )}
              {!linesFirst && composeStep === "fill" && (
              <div className="stack" style={{ gap: 6 }}>
                {/* 引用する番号の出し方（A-072）。基本契約・発注書・個別契約のどれかに相手方番号の控えが
                    あるときだけ出す。控えが無ければ当社番号しか出せないので、選ばせない。 */}
                {picked.length > 0 && partyId && theirNos.length > 0 && (
                  <label className="field" style={{ marginTop: 6 }}>
                    <span>番号の出し方</span>
                    <span className="stack" style={{ gap: 2 }}>
                      <div className="chips" role="radiogroup" aria-label="番号の出し方">
                        {REF_NO_MODES.map((m) => (
                          <button key={m.value} type="button" className="chip" role="radio" aria-checked={refNoMode === m.value}
                                  aria-pressed={refNoMode === m.value} title={m.hint} onClick={() => setRefNoMode(m.value)}>{m.label}</button>
                        ))}
                      </div>
                      <small className="faint">
                        引用する番号（基本契約番号・発注書番号・個別契約番号）を、当社の番号で出すか、相手方が付けた番号で出すか、両方並べるか。
                        控えがあるもの：{theirNos.map((t) => `${t.ours} → ${t.theirs}`).join("、")}。控えの無い番号は当社番号のまま
                      </small>
                    </span>
                  </label>
                )}
                {/* 基本契約。発注書の準拠条項と「基本契約名 / 番号」はここから出る。
                    条件に契約が付いていれば黙ってそれを使うが、付いていない条件や
                    別の契約に基づく発注では人が選ぶ。 */}
                {picked.length > 0 && partyId && (
                  <label className="field" style={{ marginTop: 6 }}>
                    <span>基本契約</span>
                    <span className="stack" style={{ gap: 2 }}>
                      <select value={agreementId ?? ""} onChange={(e) => setAgreementId(e.target.value ? Number(e.target.value) : null)}>
                        <option value="">
                          {isPubTerms && payeePartyId
                            ? "受取人の基本契約を選ばない（受取人との単体契約として起こす）"
                            : isStatement && payeePartyId && !payeeIsCounterparty
                            ? "自動（受取人宛ての契約書・条件書が載っている契約）"
                            : conditionAgreement
                            ? `条件の契約に従う（${conditionAgreement.title}${conditionAgreement.agreementNo ? ` ${conditionAgreement.agreementNo}` : ""}。単体契約なら基本契約なしで出す）`
                            : "条件に契約が付いていない（基本契約なしで出す）"}
                        </option>
                        {(refs?.masters ?? []).map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.primary ? "★ " : ""}{a.datedTitle}{a.agreementNo ? `（${a.agreementNo}）` : ""}
                            {a.status !== "executed" ? `［${a.status === "terminated" ? "解除済み" : "未締結"}］` : ""}
                            {a.terminatedOn && a.status !== "terminated" ? "［解除済み］" : ""}
                          </option>
                        ))}
                      </select>
                      <small className="faint">
                        文書には「YYYY年M月D日付＋基本契約名」で出ます。★は取引先⇔基本契約で既定になっている契約。
                        単体契約は基本契約として出しません（単体契約に載った条件は「基本契約なし」で出ます）。
                        締結日や種類の直しは「取引先⇔基本契約」の画面でします。基本契約に基づかない発注にするなら、
                        項目の「基本契約あり」を外してください
                      </small>
                    </span>
                  </label>
                )}
                {/* 変更合意書：明細（変更後の額・理由）は専用のフォームで直す（項目の欄には出ない）。 */}
                {templateKey === "fee_amendment" && draft?.id && (
                  <div className="notice" style={{ marginTop: 6 }}>
                    変更の内容（変更後の金額・理由・日付）は専用のフォームで直します。
                    <button className="btn btn-sm" style={{ marginLeft: 8 }} disabled={busy} onClick={() => setAmendEdit(draft.id)}>変更の内容を直す</button>
                    {amendEdit !== null && (
                      <FeeAmendmentDialog documentId={amendEdit} onClose={() => setAmendEdit(null)}
                                          onOpenDocument={(id) => void openDraft(id)} />
                    )}
                  </div>
                )}
                {/* 検収書・役務提供完了通知書の見出しの発注番号。自動では同じ条件から出ている発注書を辿る。
                    別の発注書に対する検収なら、ここで選ぶ。旧文書の番号（発注台帳が引き継いでいる過去の文書）も選べる。
                    通知書（service_completion_notice）ではこの欄が出ておらず、番号を選べなかった（2026-12-02）。 */}
                {picked.length > 0 && partyId && /inspection|service_completion|acceptance_certificate/.test(templateKey) && (
                  <label className="field" style={{ marginTop: 6 }}>
                    <span>発注書番号</span>
                    <span className="stack" style={{ gap: 2 }}>
                      <select value={parentPoNo} onChange={(e) => setParentPoNo(e.target.value)}>
                        <option value="">{(refs?.legacyOrders ?? []).length ? "自動（新しい発注書の番号に、旧番号を併記）" : "自動（条件につながっている発注書）"}</option>
                        {(refs?.legacyOrders ?? []).length > 0 && (
                          <optgroup label="旧文書の番号だけを出す（発注台帳が引き継いでいる過去の文書）">
                            {(refs?.legacyOrders ?? []).map((d) => (
                              <option key={`g-${d.documentNo}`} value={d.documentNo}>
                                {d.documentNo}{d.issuedOn ? `（${d.issuedOn}）` : ""}　旧番号（台帳 {d.orderNo}）
                              </option>
                            ))}
                          </optgroup>
                        )}
                        {parentPoNo && ![...(refs?.linkedOrders ?? []), ...(refs?.purchaseOrders ?? []), ...(refs?.legacyOrders ?? [])].some((d) => d.documentNo === parentPoNo) && (
                          <option value={parentPoNo}>{parentPoNo}</option>
                        )}
                        {(refs?.linkedOrders ?? []).length > 0 && (
                          <optgroup label="選んだ条件につながっている発注書">
                            {(refs?.linkedOrders ?? []).map((d) => (
                              <option key={`l-${d.source}-${d.id}`} value={d.documentNo}>
                                {d.documentNo}　{d.title}{d.issuedOn ? `（${d.issuedOn}）` : ""}
                                {d.source === "agreement" ? "［単体契約］" : ""}{d.conditionNos.length ? `　${d.conditionNos.join("・")}` : ""}
                              </option>
                            ))}
                          </optgroup>
                        )}
                        {(() => {
                          const linked = new Set((refs?.linkedOrders ?? []).map((d) => d.documentNo));
                          const rest = (refs?.purchaseOrders ?? []).filter((d) => !linked.has(d.documentNo));
                          return rest.length > 0 && (
                            <optgroup label="この取引先のほかの発注書">
                              {rest.map((d) => (
                                <option key={d.id} value={d.documentNo}>
                                  {d.documentNo}　{d.title}{d.issuedOn ? `（${d.issuedOn}）` : ""}
                                </option>
                              ))}
                            </optgroup>
                          );
                        })()}
                      </select>
                      <input value={parentPoNo} placeholder="外部の発注番号を直接打つ（相手の発注書の番号など）"
                             onChange={(e) => setParentPoNo(e.target.value)} />
                      <small className="faint">選んだ条件につながっている発注書（取り込んで単体契約として登録したものを含む）と、この取引先の決定済みの発注書から選べます。相手の発注書の番号なら直接打てます（打った番号が最優先。次に条件に控えた外部の番号、その次に作った発注書）。検収書の「発注番号」に「基本契約番号 / 発注書番号」で出ます（基本契約が無ければ発注書番号だけ）</small>
                    </span>
                  </label>
                )}
                {picked.length > 0 && isPubTerms && termsShares.some((c) => c.shares.length) && (
                  <TermsPayeePicker conditions={termsShares} value={payeePartyId}
                    onChange={(id) => { setPayeePartyId(id); setAgreementId(null); }} />
                )}
                {/* 計算書の「契約番号」は 基本契約 / 個別契約 の番号を並べる。個別契約はここで選ぶ。 */}
                {picked.length > 0 && partyId && isStatement && (
                  <label className="field" style={{ marginTop: 6 }}>
                    <span>個別契約番号</span>
                    <span className="stack" style={{ gap: 2 }}>
                      <select value={termsNo} onChange={(e) => setTermsNo(e.target.value)}>
                        <option value="">{payeePartyId && !payeeIsCounterparty
                          ? "自動（この受取人宛ての決定済みの契約書・条件書）" : "自動（条件に繋がった決定済みの条件書）"}</option>
                        {termsNo && !(refs?.terms ?? []).some((d) => d.documentNo === termsNo) && (
                          <option value={termsNo}>{termsNo}</option>
                        )}
                        {(refs?.terms ?? []).map((d) => (
                          <option key={d.id} value={d.documentNo}>
                            {d.documentNo}　{d.label}{d.title ? `：${d.title}` : ""}{d.issuedOn ? `（${d.issuedOn}）` : ""}
                          </option>
                        ))}
                      </select>
                      <small className="faint">計算書の「契約番号」に「基本契約番号 / 個別条件書番号」で出ます（基本契約が無ければ個別条件書番号だけ）</small>
                    </span>
                  </label>
                )}
              </div>
              )}

              {composeStep === "pick" && (events.length > 0 || ((usesDeliveryLines || isStatement) && picked.length > 0)) && (
                <div className="stack" style={{ gap: 6 }}>
                  <div className="row">
                    <span className="faint">
                      {isStatement
                        ? "どの実績を載せるか（選んだ実績の根拠を条件ごとに合算して計算します）"
                        : "どの実績についてか（検収書・納品書はここの1件が明細の1行になります）"}
                    </span>
                    <span className="faint" style={{ marginLeft: "auto" }}>
                      {picked.length > 1 ? "条件をまたいで選べます。委託料と実費を1枚の検収書に" : ""}
                      {pickedEvents.length ? `　${pickedEvents.length} 件を選択中` : ""}
                    </span>
                  </div>
                  {/* 実績が何十件もあると 1 件ずつ押していられない。選べるもの（ほかの文書に載っていないもの）をまとめて選ぶ・外す。 */}
                  {(() => {
                    const can = events.filter((e) => picked.includes(e.conditionId) && eventPickable(e)).map((e) => e.id);
                    if (can.length < 2) return null;
                    const rest = can.filter((id) => !pickedEvents.includes(id)).length;
                    return (
                      <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap", margin: "4px 0" }}>
                        <button type="button" className="btn btn-sm" disabled={!rest}
                                title="選べる実績（ほかの文書に載っていないもの）をすべて選ぶ"
                                onClick={() => setPickedEvents((prev) => [...new Set([...prev, ...can])])}>
                          実績をすべて選ぶ（{can.length} 件）
                        </button>
                        <button type="button" className="btn btn-sm" disabled={!pickedEvents.length}
                                onClick={() => setPickedEvents([])}>すべて外す</button>
                        {rest > 0 && <span className="faint">まだ選んでいない実績が {rest} 件あります</span>}
                      </div>
                    );
                  })()}
                  {eventsError && <div className="alert">{eventsError}</div>}
                  {/* 実績の無い条件は明細に出ない。黙って消すと「選んだのに反映されない」に見える。 */}
                  {withoutEvents.length > 0 && !eventsError && (
                    <div className="note warn row" style={{ alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <span>
                        選んだ条件のうち {withoutEvents.length} 件は実績が無いので明細に出ません
                        {isStatement ? "（今回の期間に実績の無い媒体はこのまま外してよい）" : ""}。
                      </span>
                      <button type="button" className="btn btn-sm"
                              onClick={() => setPicked((prev) => prev.filter((cid) => !withoutEvents.includes(cid)))}>
                        実績の無い {withoutEvents.length} 件を外す
                      </button>
                      <span className="faint">載せたいなら、条件の画面で実績を登録してから作り直す</span>
                    </div>
                  )}
                  <div className="picker">
                    {picked.map((cid) => {
                      const mine = events.filter((e) => e.conditionId === cid);
                      const c = conditions.find((x) => x.id === cid);
                      const no = mine[0]?.conditionNo ?? c?.conditionNo ?? `#${cid}`;
                      const nm = mine[0]?.conditionName ?? c?.name ?? "";
                      return (
                        <Fragment key={cid}>
                          {picked.length > 1 && (
                            <div className="faint row" style={{ marginTop: 4, gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                              <span><span className="code">{no}</span> {nm}</span>
                              {mine.filter(eventPickable).length > 1 && (
                                <>
                                  <button type="button" className="linky"
                                          onClick={() => setPickedEvents((prev) => [...new Set([...prev, ...mine.filter(eventPickable).map((e) => e.id)])])}>
                                    この条件の実績をすべて選ぶ
                                  </button>
                                  <button type="button" className="linky"
                                          onClick={() => setPickedEvents((prev) => prev.filter((id) => !mine.some((e) => e.id === id)))}>
                                    外す
                                  </button>
                                </>
                              )}
                            </div>
                          )}
                          {mine.length === 0 && (
                            <div className="faint row" style={{ padding: "4px 8px", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                              <span>実績がありません（取り消した実績は出ません）。この条件は明細に出ません。</span>
                              <button type="button" className="linky"
                                      onClick={() => setPicked((prev) => prev.filter((id) => id !== cid))}>この条件を外す</button>
                              {onOpen && <button type="button" className="linky" onClick={() => onOpen("condition", cid)}>実績を登録しに行く</button>}
                            </div>
                          )}
                          {mine.map((e) => {
                            // 別の文書に載っている実績は選べない。ただし、この訂正版の元の文書（まとめて訂正する文書を含む）
                            // に載っているものは引き継げる。元でない決定済みの文書なら、その文書も訂正版に含めれば選べる。
                            const otherPayee = heldByOtherPayee(e);
                            const heldByOther = Boolean(e.documentId) && !otherPayee && !(reviseCtx?.ids ?? []).includes(Number(e.documentId));
                            const canAbsorb = heldByOther && Boolean(reviseCtx) && e.documentStatus === "issued" && e.documentId != null;
                            return (
                              <label key={e.id} className="pick" style={heldByOther ? { opacity: 0.6 } : undefined}>
                                <input type="checkbox" checked={pickedEvents.includes(e.id)}
                                       disabled={heldByOther && !pickedEvents.includes(e.id)}
                                       onChange={(ev) => setPickedEvents((prev) => ev.target.checked
                                         ? [...prev, e.id] : prev.filter((id) => id !== e.id))} />
                                <span className="code">{e.occurredOn ?? "—"}</span>
                                <span>{e.period ?? ""}</span>
                                <span className="num">{money(e.amount)}</span>
                                {e.documentId && (
                                  <span className="faint">
                                    {otherPayee ? `ほかの受取人の計算書（${e.documentNo ?? `文書 #${e.documentId}`}）にも載っています`
                                      : heldByOther ? `${e.documentNo ?? `文書 #${e.documentId}`} に載っています` : "この訂正版の元の文書に載っています"}
                                  </span>
                                )}
                                {canAbsorb && (
                                  <button type="button" className="linky" onClick={(ev) => {
                                    ev.preventDefault();
                                    const docId = Number(e.documentId);
                                    setRevise((prev) => ({ ids: [...new Set([...(reviseCtx?.ids ?? prev?.ids ?? []), docId])], reason: prev?.reason ?? reviseCtx?.reason ?? null }));
                                    setPickedEvents((prev) => (prev.includes(e.id) ? prev : [...prev, e.id]));
                                    setTouched(true);
                                  }} title="その文書もこの訂正版で置き換える（決定すると、その文書は差し替え済みになる）">
                                    その文書もこの訂正版に含める
                                  </button>
                                )}
                              </label>
                            );
                          })}
                        </Fragment>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 計算書の枠。ほかのひな形は本文の項目を人が埋めるが、計算書の金額は
                  条件と実績から計算して決まる。ここが無いと、条件を選んでも
                  入力欄が1つも出ないまま「決定する」だけが残る。 */}
              {composeStep === "pick" && pickFooter}

              {composeStep === "fill" && isStatement && (
                <div className="stack" style={{ gap: 6 }}>
                  <label className="field">
                    <span>対象期間</span>
                    <input value={stmtPeriod} onChange={(e) => setStmtPeriod(e.target.value)}
                           placeholder="2026上期（空なら選んだ実績の期間から決めます）" />
                  </label>
                  {/* 「■ 取引モデル」の取引モデル概要。空なら取引モデルから自動（自社版／◯◯再許諾分／◯◯版）。
                      出版は自動の値が無いので、ここで書く。対象契約・製品名は下の「計算書の行の見出し」で直す。 */}
                  <label className="field">
                    <span>取引モデル概要</span>
                    <input value={String(manual.rs_model_summary ?? "")}
                           onChange={(e) => {
                             const value = e.target.value;
                             setManual((prev) => {
                               const next = { ...prev };
                               if (value.trim() === "") delete next.rs_model_summary; else next.rs_model_summary = value;
                               return next;
                             });
                           }}
                           placeholder="例：アークライト版（空なら取引モデルから自動。出版は空欄のまま）" />
                  </label>
                  {/* 共著の取り分（A-068）。取り分のある条件は受取人ごとに 1 枚。 */}
                  {(stmt?.shares?.length ?? 0) > 0 && (
                    <PayeePicker shares={stmt!.shares!} value={payeePartyId}
                      // 受取人を替えたら、前の人の契約・個別契約番号の選択は外す（別の人の契約を計算書に出さない）。
                      onChange={(id) => { if (id !== payeePartyId) { setAgreementId(null); setTermsNo(""); } setPayeePartyId(id); }} />
                  )}
                  {stmtError && <div className="alert">{stmtError}</div>}
                  {stmt
                    ? <StatementBreakdown lines={stmt.lines} totals={stmt.totals} warnings={stmt.settledWarnings} />
                    : !stmtError && (
                      <div className="note">
                        条件明細と、その条件の実績を選ぶと、取引モデルごとの内訳と合計が出ます。
                        計算は条件ごと（料率も MG・AG も条件ごとに違う）で、1枚にまとめるのは
                        印字と支払のまとめ方だけです。
                      </div>
                    )}
                </div>
              )}

            </div>
          </div>

          {composeStep === "fill" && (<>
          {/* 二次利用追加条件書：何をどの順に入れるか。表（利用の行）が本体で、入力欄は表の補足。 */}
          {templateKey && INTL_GUIDES[templateKey] && (
            <div className="guide">
              <div className="guide-hd"><b>入れる順</b><span className="faint">{INTL_GUIDES[templateKey]!.title}</span></div>
              <ol>
                {INTL_GUIDES[templateKey]!.steps.map((step, i) => (
                  <li key={i}><span className="mark">{i + 1}</span><span>{step}</span></li>
                ))}
              </ol>
            </div>
          )}
          {templateKey === "secondary_use_terms" && (
            <div className="guide">
              <div className="guide-hd"><b>入れる順</b><span className="faint">二次利用追加条件書</span></div>
              <ol>
                <li><span className="mark">1</span><span>すぐ下の「許諾する二次利用」で「行を足す」を押し、利用ごとに 1 行入れる：
                  利用区分・<b>対象著作物</b>（シリーズ全体なら、作品の画面で作った二次利用の作品を選ぶ）・実施する者・利用の内容・料率</span></li>
                <li><span className="mark">2</span><span>再許諾先は表の行に入れる（下には欄が無い）。再許諾の行があると、下に「V. 再許諾」の主要条件
                  （映像化・ゲーム化は制作会社・配信先など）が出る。グッズだけなら空でよい</span></li>
                <li><span className="mark">3</span><span>支払時期は表にある利用の分だけ出る。監修・終了時と合わせて初期値のままでよい。グッズだけの紙なら「監修の対象」から映像化の文を消す</span></li>
                <li><span className="mark">4</span><span>右の「決定前の点検」に足りない行が出なければ決定する。決定すると、行ごとに条件明細ができる</span></li>
              </ol>
            </div>
          )}
          {linesFirst && lineEditors}

          <DocumentFields fields={formFields} manual={manual}
            candidates={spec?.candidates ?? []} partyId={partyId}
            blanked={blankedNames(manual)}
            onBlank={(name, on) => setManual((prev) => {
              const next = { ...prev };
              const set = blankedNames(prev);
              if (on) { set.add(name); delete next[name]; } else set.delete(name);
              if (set.size) next[BLANK_INPUT_KEY] = JSON.stringify([...set]); else delete next[BLANK_INPUT_KEY];
              return next;
            })}
            onChange={(name, value) => {
              setManual((prev) => {
                const next = { ...prev };
                // 空にしたら「入れていない」に戻す。空文字を送ると自動の値を消してしまう。
                if (value === "") delete next[name]; else next[name] = value;
                return next;
              });
              setPickedFields((prev) => { const next = new Set(prev); next.delete(name); return next; });
            }}
            onPick={(name, value) => {
              setManual((prev) => ({ ...prev, [name]: value }));
              setPickedFields((prev) => new Set(prev).add(name));
            }} />

          {/* 条件書は明細ではなく2つの表（取引形態・構成要素）。列も編集の仕方も
              違うので、専用の欄で出す。 */}
          {isLicenseTerms && (
            <LicenseTermsMatrix
              deals={lines.v3_conds ?? null} materials={lines.v3_lcs ?? null}
              sublicensees={lines.v3_sublicensees ?? null}
              calcBase={lines.v3_calc_base_rows ?? null}
              extras={lines.v3_special_extras ?? null}
              seedDeals={spec?.lines.find((l) => l.name === "v3_conds")?.rows ?? []}
              seedMaterials={spec?.lines.find((l) => l.name === "v3_lcs")?.rows ?? []}
              onChange={(name, rows) => setLines((prev) => {
                const next = { ...prev };
                if (rows === null) delete next[name]; else next[name] = rows;
                return next;
              })} />
          )}

          {/* 明細の行。条件明細には無いが書類には要る項目（帰属先・支払方法・
              納期・支払日）は、ここで行ごとに入れる。二次利用追加条件書は表が本体なので、入力欄より先に出す（上）。 */}
          {!linesFirst && lineEditors}
          </>)}
          </div>

          {composeStep === "fill" && (
          <aside className="compose-side stack">
            <div className="panel">
              <div className="panel-hd">
                <h2>決定前の点検</h2>
                <span className="faint">{spec ? `${spec.fields.length} 項目` : "ひな形を選ぶと出ます"}</span>
              </div>
              <div className="panel-bd stack">
                {spec && isStatement && (
                  <div className="check-list">
                    <div className={stmt ? "ok" : "ng"}>
                      {stmt
                        ? `✓ ${stmt.lines.length} 件の取引モデルで試算できています`
                        : "✕ 条件明細と実績を選ぶと試算します"}
                    </div>
                    <div className="faint">
                      金額は決定するときにもう一度計算し直します。下書きにはできません
                    </div>
                  </div>
                )}
                {(!specCurrent || !rendered || !eventsReady || !defaultsReady) && <div className="note" role="status">最新の情報で点検・プレビューを取得しています。取得が完了するまで決定できません。</div>}
                {defaultsError && <div className="alert">{defaultsError}</div>}
                {specError && <div className="alert">入力項目を取得できません：{specError}</div>}
                {previewError && <div className="alert">プレビューを取得できません：{previewError}</div>}
                {eventsError && <div className="alert">{eventsError}</div>}
                {rendered && (
                  <div className="check-list">
                    <div className={remaining===0?"ok":"ng"}>{remaining===0?"✓ 必須の入力は揃っています":`✕ 未入力・不足 ${remaining} 件`}</div>
                    {missingLabels.length>0&&<ul>{missingLabels.map((label,i)=><li key={i}>{label}</li>)}</ul>}
                    <div className="faint">条件明細 {picked.length} 件・実績 {pickedEvents.length} 件。現在の入力をサーバで点検した結果です。</div>
                  </div>
                )}
              {/* 宣言されていない差し込みの空欄。振込先の欠けはここにしか出ない
                  （必須項目の未入力は上の一覧に出る）。発行は止めない。 */}
              {(rendered?.warnings ?? []).map((w, i) => (
                <div key={`${w.kind}:${i}`} className="note warn">{w.message}</div>
              ))}
              {/* 発注書（r7）の 1 ページ目に収まるか。収まらなければ署名欄が押し出される（発注台帳では発行を止める）。 */}
              {rendered?.pageFit?.overflow && (
                <div className="note warn">{rendered.pageFit.message}。発注書は発注台帳から出すと、収まらないときは発行を止めます</div>
              )}

                <div className="compose-actions">
                  {/* 計算書は 試算 → 発行 → 確定 が1本。下書きで止めると、金額の
                      決まっていない紙が残り、あとから発行しても計算書が結ばれない。 */}
                  <button className="btn" onClick={() => void saveDraft()}
                          disabled={busy || newDomesticOrder || !templateKey || !specCurrent || !defaultsReady || !eventsReady || (Boolean(draft) && !dirty) || isStatement}
                          title={isStatement ? "計算書は下書きにできません（試算した金額のまま出します）" : undefined}>
                    {working?.action === "save" ? "保存しています…" : draft ? "下書きを保存" : "下書きとして保存"}
                  </button>
                  <button className="btn primary" onClick={issue} disabled={!ready} aria-busy={working?.action === "issue"}>
                    {working?.action === "issue" ? "決定しています…" : draft ? "直して決定する" : "決定する"}
                  </button>
                  <button className="btn" onClick={runPreview} disabled={busy || !templateKey}>
                    {working?.action === "preview" ? "作り直しています…" : "プレビューを更新"}
                  </button>
                  <span className="faint">
                    {dirty ? "保存していない変更があります。" : draft ? "保存済みです。" : ""}
                    決定すると番号が振られ、中身は直せなくなります
                  </span>
                </div>
                {/* 押したボタンのすぐ下に、作業中の印と結果を出す。ページの上の知らせは、
                    長いフォームの下で押すと見えない。 */}
                {working && <Working what={working.what} hint={working.hint} />}
                {!working && error && <div className="alert" role="alert">{error}</div>}
                {!working && stored && <div className="note ok">{stored}</div>}
                {!working && !error && previewedAt && (
                  <div className="faint">プレビューを更新しました（{previewedAt}）。右のプレビューと点検を確かめてください</div>
                )}
              </div>
            </div>

            {rendered ? (
              <div className="panel">
                <div className="panel-hd"><h2>プレビュー</h2><span className="faint">{rendered.templateLabel}</span></div>
                <iframe className="preview" title="文書プレビュー" srcDoc={rendered.html} />
              </div>
            ) : <div className="panel panel-bd faint" role="status">{previewError ? "プレビューを再取得してください。" : "最新の文書プレビューを準備中です。"}</div>}
          </aside>
          )}
        </div>
        </>
        )}

        <div className="split">
          {/* 流れの途中では一覧を出さない。作る 1 枚（決定したらその文書）だけの画面にする。 */}
          {!solo && <div className="panel md-list">
            <div className="panel-hd">
              <h2>文書</h2>
              {listShown ? (
                <>
                  <span className="faint">いまの版だけを並べています</span>
                  <ListSearch value={keyword} onChange={setKeyword}
                    placeholder="文書番号・相手先" label="文書を絞り込む" />
                </>
              ) : (
                <span className="faint">作成中は畳んでいます</span>
              )}
              {composeMode && (
                <button className="btn btn-sm" style={{ marginLeft: "auto" }}
                        onClick={() => setListWhileComposing(!listWhileComposing)}>
                  {listShown ? "一覧を畳む" : `一覧を開く（${documents.length} 件）`}
                </button>
              )}
            </div>
            {listShown && (
            <>
            <div className="panel-bd" style={{ paddingBottom: 0 }}>
              <div className="filters">
                {SCOPES.map(([value, label]) => (
                  <button key={value} className="chip" aria-pressed={scope === value}
                          onClick={() => setScope(value)}>{label}</button>
                ))}
                {batchId && (
                  <button className="chip" aria-pressed onClick={() => setBatchId(null)}
                          title="この束の絞り込みを外す">一括 #{batchId} ×</button>
                )}
                {/* 案件で絞る。選ぶと札になり、押すと外れる（束の絞りと同じ形）。 */}
                {listMatter ? (
                  <button className="chip" aria-pressed
                          onClick={() => { setListMatter(""); setListMatterLabel(null); }}
                          title="案件の絞り込みを外す">
                    {listMatterLabel ?? `案件 #${listMatter}`} ×
                  </button>
                ) : (
                  <span style={{ minWidth: 230 }}>
                    <SearchSelect value={listMatter}
                      onChange={(value, option) => {
                        setListMatter(value); setListMatterLabel(option?.label ?? null);
                      }}
                      search={searchMattersForList} placeholder="案件で絞る" />
                  </span>
                )}
                <select value={listRole} aria-label="役割で絞る" onChange={(e) => setListRole(e.target.value)}>
                  <option value="">役割で絞る</option>
                  {FALLBACK_ROLES.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
                </select>
              </div>
              {scope === "role_pending" && (
                <div className="faint" style={{ marginTop: 7 }}>
                  終了・不更新・期間変更・清算の役割を付けたが、まだ台帳に当てていない文書。
                  1件ずつ開いて「反映する」で当ててください（清算の反映は第3段階で足します）。
                </div>
              )}
              {scope === "unlinked" && (
                <div className="faint" style={{ marginTop: 7 }}>
                  条件明細が繋がっていない文書。取り込んだ書類は、どの取引から出たものか
                  が分からないままになっています。1件ずつ開いて繋いでください。
                </div>
              )}
            </div>
            <ListCount shown={documents.length} keyword={search} onClear={() => setKeyword("")} />
            {writable && (() => {
              // 選んだ文書を 1 通で送る。相手先が揃っていないと送れない（A社への便りに B社の書類が付く）。
              const chosen = documents.filter((d) => pickedDocs.has(d.id));
              const partiesOf = [...new Set(chosen.map((d) => d.counterparty ?? "（相手先なし）"))];
              return (
                <div className={`panel-bd stack${sendingPicked ? " md-list-send" : ""}`} style={{ paddingTop: 0, gap: 6 }}>
                  <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <button className="btn btn-sm" disabled={!chosen.length || partiesOf.length > 1 || sendingPicked}
                            onClick={() => setSendingPicked(true)}>
                      選んだ {chosen.length} 件を 1 通で送る
                    </button>
                    {!!chosen.length && <button className="btn btn-sm ghost" onClick={() => setPickedDocs(new Set())}>選択を外す</button>}
                    <span className="faint">決定済みの文書に印を付けて、同じ相手先のものを 1 通に。文面は送る画面で選べます</span>
                    {partiesOf.length > 1 && <span className="warn">相手先が混ざっています（{partiesOf.join("・")}）。1 つの相手先に揃えてください</span>}
                  </div>
                  {sendingPicked && chosen.length > 0 && (
                    <SendMany title={`${partiesOf[0]} へ ${chosen.length} 件を 1 通で送る`}
                      documents={chosen.map((d) => ({ id: d.id, documentNo: d.documentNo, counterparty: d.counterparty, imported: d.imported, storageUrl: d.storageUrl }))}
                      channels={integrations?.channels ?? []} isAdmin={me?.user?.role === "admin"}
                      onDone={() => { setSendingPicked(false); setPickedDocs(new Set()); void reload(); }}
                      onClose={() => setSendingPicked(false)} />
                  )}
                </div>
              );
            })()}
            <div className="tablewrap">
              <table>
                <thead><tr>
                  <th></th><th>文書番号</th><th>種別</th><th>条件明細 ／ 案件</th><th>状態</th>
                </tr></thead>
                <tbody>
                  {heads.map((d) => {
                    const older = ancestorsOf(d);
                    const open = unfolded.has(d.id);
                    return (
                      <Fragment key={d.id}>
                        <tr className={d.id === selected ? "sel" : ""} tabIndex={0}
                            aria-selected={d.id === selected}
                            onClick={() => setSelected(d.id)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault(); setSelected(d.id);
                              }
                            }}>
                          <td onClick={(e) => e.stopPropagation()}>
                            {writable && d.status === "issued" && (
                              <input type="checkbox" checked={pickedDocs.has(d.id)} aria-label={`${d.documentNo ?? d.id} を選ぶ`}
                                onChange={() => setPickedDocs((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(d.id)) next.delete(d.id); else next.add(d.id);
                                  return next;
                                })} />
                            )}
                            {d.status === "issued" && <> <DocPeek id={d.id} imported={d.imported} storageUrl={d.storageUrl} documentNo={d.documentNo} /></>}
                          </td>
                          <td className="code">
                            {d.documentNo ?? "（未決定）"}
                            {/* 訂正版の下書きは、どの版を直しているのかが分からないと
                                「（未発行）」の行が2つ並ぶだけになる。 */}
                            {d.supersedesId !== null && (
                              <div className="faint">
                                {byId.get(d.supersedesId)?.documentNo ?? `#${d.supersedesId}`} の訂正版
                              </div>
                            )}
                          </td>
                          <td>
                            {d.templateLabel ?? "—"} <RoleBadges roles={d.roles} />
                            <div className="faint">{d.counterparty ?? "相手先なし"}</div>
                          </td>
                          <td><Refs doc={d} onOpen={onOpen} /></td>
                          <td>
                            <StatusTag kind="document" value={d.phase} />
                            {/* まだ有効な版に訂正版の下書きが付いている状態。
                                これを出さないと、似た行が2つある理由が読めない。 */}
                            {d.status === "issued" && d.supersededById !== null && (
                              <div className="faint">訂正版の下書きあり</div>
                            )}
                          </td>
                        </tr>
                        {older.length > 0 && (
                          <tr>
                            <td colSpan={5} style={{ paddingTop: 2, paddingBottom: 6 }}>
                              <button className="fold" onClick={(e) => {
                                e.stopPropagation();
                                setUnfolded((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(d.id)) next.delete(d.id); else next.add(d.id);
                                  return next;
                                });
                              }}>
                                <span className="caret">{open ? "▾" : "▸"}</span>
                                この文書の旧版 {older.length} 件
                              </button>
                            </td>
                          </tr>
                        )}
                        {open && older.map((o) => (
                          <tr key={o.id} className={`older${o.id === selected ? " sel" : ""}`}
                              tabIndex={0} onClick={() => setSelected(o.id)}>
                            <td></td>
                            <td className="code faint">{o.documentNo ?? "（未決定）"}</td>
                            <td className="faint">{o.templateLabel ?? "—"}</td>
                            <td className="faint">同上</td>
                            <td><StatusTag kind="document" value={o.phase} /></td>
                          </tr>
                        ))}
                      </Fragment>
                    );
                  })}
                  {!documents.length && (
                    <tr><td colSpan={5} className="faint">
                      {search.trim() ? `「${search}」に一致する文書はありません` : "文書がありません"}
                    </td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="panel-bd" style={{ borderTop: "1px solid var(--line)" }}>
              <div className="row" style={{ gap: 16, fontSize: 11.5, color: "var(--muted)" }}>
                <span><b>下書き</b> まだ決めていない。中身を直せる</span>
                <span><b>決定済み</b> 番号が振られた。中身は直せない。次は送る</span>
                <span><b>送信済み</b> 相手に送った</span>
                <span><b>訂正版あり</b> 新しい版に差し替わった</span>
              </div>
            </div>
            </>
            )}
          </div>}

          <div className="stack md-detail">
          {!solo && <DetailBack label="文書" count={documents.length} onBack={() => setSelected(null)} />}
          {current && (
            <DocumentDetail
              onPayment={createPayment}
              onSettleFromOrder={onSettleFromOrder}
              doc={current} versions={chainOf(current)} templates={templates} readOnly={!writable}
              integrations={integrations} busy={busy}
              onOpen={onOpen} onChanged={() => void reload()}
              onEditDraft={(id) => void openDraft(id)}
              onIssueDraft={(id) => void issueDraft(id)}
              onReissue={(id, no) => (onOpenWorkbenchFor ? onOpenWorkbenchFor(id, "revise") : void reissue(id, no))}
              onReissueJudge={onOpenWorkbench ? (id) => onOpenWorkbench("judge", id) : undefined}
              onDerive={(id) => (onOpenWorkbenchFor ? onOpenWorkbenchFor(id, "derive") : setError("下敷きにして次を作るのは作業テーブルからです"))}
              onVoid={(id, no) => void voidDocument(id, no)}
              onStore={(id) => void store(id)}
              isAdmin={me?.user?.role === "admin"}
              onLinkCondition={() => setLinkConditions(true)}
              openConditions={linkConditions}
              openStep={current.id === openDocumentId ? openStep ?? null : null}
              onSelect={setSelected} />
          )}
          </div>
        </div>

      </div>
    </section></ReadOnlyContext.Provider>
  );
}

/**
 * 手入力の一覧（出版の条件書）に無い作品の種の行（純粋関数）。足した条件明細の作品を一覧の後ろに足すのに使う。
 * 載っている条件明細が重なる行があれば足さない。条件を改訂して id が替わった作品もあるので、
 * 題名と版元が同じ行（版元を持たない古い行は、その題名の種が 1 つだけなら題名）でも足さない。
 */
/**
 * 一覧の行が、いまの条件明細（種の行）のどれにも当たらないか。条件 id を持たない行（手で足した行）は false。
 * 当たる＝行の媒体ごとの id が種の行の id にある、または同じ題名（版元があれば版元も）の種の行がある（改訂で id が変わった）。
 */
export function isStalePubTitleRow(row: Row, seeds: Row[]): boolean {
  const keys = ["print_condition_id", "digital_condition_id", "trans_print_condition_id", "trans_digital_condition_id"];
  const ids = keys.map((k) => row[k]).filter((v) => v != null && String(v).trim() !== "").map(Number);
  if (!ids.length) return false;
  const seedIds = new Set(seeds.flatMap((s) => [...keys.map((k) => s[k]), ...(Array.isArray(s.condition_ids) ? s.condition_ids as unknown[] : [])])
    .filter((v) => v != null).map(Number));
  if (ids.some((id) => seedIds.has(id))) return false;
  const key = (v: unknown) => String(v ?? "").normalize("NFKC").replace(/[\s　]/g, "");
  const same = seeds.filter((s) => key(s.title || s.item_name) === key(row.title || row.item_name));
  // サーバの seedOf と同じ：題名 × 版元の種、無ければその題名の種が 1 つならそれ。
  return !(same.some((s) => key(s.publisher) === key(row.publisher)) || same.length === 1);
}

export function missingPubRows(rows: Row[], seeds: Row[]): Row[] {
  const ids = (r: Row) => (Array.isArray(r.condition_ids) ? (r.condition_ids as unknown[]).map(Number) : []);
  const key = (v: unknown) => String(v ?? "").normalize("NFKC").replace(/[\s　]/g, "");
  const covered = new Set(rows.flatMap(ids));
  return seeds.filter((s) => {
    const sid = ids(s);
    if (!sid.length || sid.some((id) => covered.has(id))) return false;
    const sameTitle = (r: Row) => key(r.title || r.item_name) === key(s.title || s.item_name);
    const seedsOfTitle = seeds.filter(sameTitle).length;
    return !rows.some((r) => sameTitle(r)
      && (r.publisher !== undefined ? key(r.publisher) === key(s.publisher) : seedsOfTitle === 1));
  });
}

/**
 * 訂正版に引き継ぐ手入力。元の文書の manual_inputs から、人が入れた値だけを取り出す。
 * 計算で作る値（計算書の行・税・前金後金の注記・束ねの印）と、退かせる版・実績の控えは
 * 決定のときに作り直すので持ってこない。
 */
export function carryOverInputs(manual: Record<string, unknown>): {
  values: Record<string, string>; arrays: Record<string, Row[]>;
  ownerStaffId: number | null; parentPoNo: string; termsNo: string; refNoMode: "ours" | "theirs" | "both";
} {
  // items（発注明細）は引き継がない（A-104）。引き継ぐと手入力の明細として固定され、条件を直しても金額が変わらない。
  const computed = new Set(["statementMode", "rs_bundle_lines", "rs_bundle_tax", "rs_stage_notes", "items",
                            "rs_bundle_net_ex_tax", "rs_bundle_withholding", "rs_bundle_net_transfer",
                            "_supersedesExtra", "_eventIds", "_ownerStaffId", "_parentPoNo", "_inLieuCovers", "_termsNo", "_refNoMode", "_showRevision"]);
  const values: Record<string, string> = {};
  const arrays: Record<string, Row[]> = {};
  for (const [k, v] of Object.entries(manual)) {
    if (computed.has(k)) continue;
    // 自動で組んだ特約は引き継がない（条件から組み直す）。人が書いた特約は引き継ぐ。A-105
    if (k === "SPECIAL_TERMS" && String(v ?? "").trimStart().startsWith("特約（初版の利用許諾料を報酬として支払う旨の特則）")) continue;
    if (Array.isArray(v)) arrays[k] = v as Row[];
    else if (v !== null && v !== undefined && typeof v !== "object") values[k] = String(v);
  }
  return {
    values, arrays,
    ownerStaffId: Number(manual._ownerStaffId) > 0 ? Number(manual._ownerStaffId) : null,
    parentPoNo: String(manual._parentPoNo ?? ""), termsNo: String(manual._termsNo ?? ""),
    refNoMode: refNoModeOf(manual._refNoMode)
  };
}

/**
 * 項目の一覧は入力を渡さずに引く（打つたびに入力欄を作り直さない）ので、計算の欄・文案の欄の値は
 * 打った値で作り直した本文（rendered）の側から重ねる。終了期日（契約期間の月数から計算）や確認欄のように、
 * ほかの欄から決まる値が、打っても古いまま見えないように。手入力の欄・自動の欄には触らない。
 */
export function withLiveValues(fields: FormField[], live: FormField[] | undefined): FormField[] {
  if (!live?.length) return fields;
  const soft = (f: FormField) => f.source === "computed" || f.source === "suggested";
  const byName = new Map(live.filter(soft).map((f) => [f.name, f]));
  return fields.map((f) => {
    const l = soft(f) ? byName.get(f.name) : undefined;
    return l && l.source === f.source ? { ...f, value: l.value } : f;
  });
}

/** 決定のときに台帳へ書き戻したもの（server/documents/write-back.ts）。 */
interface WriteBack {
  fields?: Array<{ conditionId: number; label: string; from: string | number | null; to: string | number }>;
  skipped?: Array<{ conditionId: number; label: string; reason: string }>;
  schedules: Array<{ scheduleId: number; conditionId: number | null; from: string | null; to: string }>;
  payments: Array<{ paymentId: number; paymentNo: string | null; from: string | null; to: string }>;
  paidKept: Array<{ paymentId: number; paymentNo: string | null; dueOn: string | null }>;
  contact: { partyId: number; action: "updated" | "added"; name: string | null } | null;
  agreement?: { agreementId: number; agreementNo: string | null; changes: Array<{ label: string; from: string | null; to: string | null }> } | null;
  /** 発注台帳の版の訂正版で直した値を、台帳（と条件明細）に反映したもの。 */
  ledger?: { orderId: number; changes: Array<{ conditionId: number | null; label: string; from: string; to: string }> } | null;
}

/** 文書で直した支払日・通知先を、条件明細・支払・取引先に反映した結果。何も無ければ出さない。 */
function WriteBackNote({ w }: { w: WriteBack }) {
  const lines: string[] = [];
  const v = (x: string | number | null) => x === null ? "（空）" : typeof x === "number" ? x.toLocaleString("ja-JP") : x;
  for (const f of w.fields ?? []) lines.push(`条件明細の${f.label} ${v(f.from)} → ${v(f.to)}`);
  for (const s of w.schedules) lines.push(`条件明細の支払日 ${s.from ?? "（空）"} → ${s.to}`);
  for (const p of w.payments) lines.push(`支払 ${p.paymentNo ?? `#${p.paymentId}`} の予定日 ${p.from ?? "（空）"} → ${p.to}`);
  if (w.contact) lines.push(`取引先の主担当を${w.contact.action === "added" ? "登録" : "更新"}：${w.contact.name ?? "（氏名なし）"}`);
  for (const c of w.agreement?.changes ?? []) {
    lines.push(`契約 ${w.agreement!.agreementNo ?? `#${w.agreement!.agreementId}`} の${c.label} ${c.from ?? "（空）"} → ${c.to ?? "（空）"}`);
  }
  for (const c of w.ledger?.changes ?? []) lines.push(`発注台帳${c.conditionId === null ? "" : "・条件明細"}の${c.label} ${c.from || "（空）"} → ${c.to || "（空）"}`);
  if (!lines.length && !w.paidKept.length && !(w.skipped ?? []).length) return null;
  return (
    <div className="stack" style={{ gap: 2 }}>
      <b>文書で直した値を台帳にも反映しました</b>
      {lines.map((l) => <span key={l}>・{l}</span>)}
      {(w.skipped ?? []).map((x, i) => (
        <span key={`s${i}`} className="warn">・{x.label}は反映していません：{x.reason}</span>
      ))}
      {w.paidKept.map((p) => (
        <span key={p.paymentId} className="warn">・支払 {p.paymentNo ?? `#${p.paymentId}`} は支払済みのため予定日（{p.dueOn ?? "—"}）を動かしていません</span>
      ))}
    </div>
  );
}

