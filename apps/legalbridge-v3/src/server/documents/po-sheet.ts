/**
 * 発注書 r7 の紙の組み立て（docs/v3-outsourcing-orders.md §6.1）。
 *
 * 明細は「品目 × 欄」をそのまま描く。欄の並びは固定し、どの品目にも同じ欄を出す。
 * 値が無い欄は、理由と予定日があれば「未定」として出す（暫定版）。
 *
 *   ・全品目で同じ値の欄（契約形態・受領の場所）は、明細の上の「共通の条件」に 1 回だけ出す。権利の帰属は品目のカードに出す。
 *   ・受領・検査・支払期日は、1 ページ目の帯の原則どおりなら明細に出さない。行に別の定めがあるときだけ出す。
 *   ・未定の欄は、理由と予定日が同じものごとに 1 行へ集めた要約を明細の下に出す（正本は明細）。
 *   ・対価は 3 つの型で書く（単価×数量・定額定期・業績連動）。業績連動のうち、初版の利用許諾料を兼ねる制作報酬は
 *     受領日から 60 日以内に払う額として出す。前払保証も制作報酬も無い業績連動だけの品目は発行を止める（blocks）。
 *   ・権利を受注者に留保する品目は、利用許諾条件のカード（L-1, L-2 …）を番号で指す。
 *
 * 台帳（v3.orders）ができるまでは、明細の行（manual.items / 条件から組んだ行）が持つ値から組む。
 * 行に `open`（欄名 → { reason, due, hint }）と `marks`（欄名 → { mark, old }）があればそれを使う。
 * テンプレートは計算しない。ここで作った po7 をそのまま差す。
 */

type Row = Record<string, any>;

export type SheetMark = "conf" | "ext" | "chg";

export interface SheetOpen { reason: string; due: string; hint?: string }

export interface SheetField {
  key: FieldKey;
  label: string;
  value: string;
  /** 対価の型の札（単価×数量・定額定期・業績連動）。対価の計算の欄だけ。 */
  tag: string;
  open: SheetOpen | null;
  mark: SheetMark | null;
  mark_label: string;
  old: string;
}

export interface SheetLine {
  no: string;
  name: string;
  amount: string;
  amount_open: boolean;
  /** 明細の 1 行に 2 欄ずつ並べる（表で組むため）。仕様は含めない。 */
  rows: Array<{ left: SheetField; right: SheetField | null }>;
  /** 仕様（複数行）。明細の幅いっぱいの 1 行で出す。出すものが無ければ null。 */
  spec: SheetField | null;
}

/** 利用許諾条件のカード 1 枚。 */
export interface SheetLicense {
  no: string;
  usage: string;
  covers: string;
  contract: string;
  scope: string;
  term: string;
  fee: string;
  guarantee: string;
  note: string;
  credit: string;
  /** 計算の契機の札（イベント式・時限式）。 */
  trigger_label: string;
  calc: string;
}

export interface PoSheet {
  lines: SheetLine[];
  common: Array<{ label: string; value: string }>;
  open_summary: Array<{ items: string; reason: string; due: string }>;
  /** 発注全体の欄（全体の校了予定・別紙仕様書）。値か未定のあるものだけ。 */
  overall: Array<{ label: string; value: string; open: { reason: string; due: string } | null }>;
  /** 連絡の方法の文（発注台帳から出す紙だけ。無ければ空）。 */
  mail_rule: string;
  /** 差し替えの文（既存の発注書から起こした台帳の第 1 版だけ。無ければ空）。 */
  supersedes_text: string;
  compact: boolean;
  /** 外部ディレクターへの発注なら、業務の範囲と固定の文言。そうでなければ null。 */
  director: { scope: string; terms: string[] } | null;
  has_open: boolean;
  /** 数量・単価が未定の品目がある（報酬に「＋ 未定分」を出す）。発注全体の未定だけなら false。 */
  has_amount_open: boolean;
  open_count: number;
  kind_label: string;
  pay_day: string;
  /** 共通の条件の帯の「支払方法」。発注に含まれる対価の型の行だけ。型が 1 つなら札なし。 */
  pay_lines: Array<{ tag: string; text: string }>;
  inspection_rule: string;
  ai_policy: string;
  applicable_law: string;
  /** 1 ページ目の報酬の注記（業績連動の対価がある品目）。無ければ空。 */
  reward_note: string;
  licenses: SheetLicense[];
  has_licenses: boolean;
  /** 権利を受注者に留保する品目があるのに利用許諾条件が無い。 */
  license_missing: boolean;
  /** 発行を止める理由（r7 の発行で検める）。 */
  blocks: string[];
  /** 通知特約（明細ページの「定まっていない欄」の下のカード）。 */
  notice_note: string;
  notice_contacts: Array<{ label: string; name: string; contact: string }>;
  has_notice_terms: boolean;
  subtotal: string;
  subtotal_label: string;
  /** 補充・変更の書面の中身（無ければ null＝第 1 版）。 */
  revision: Row | null;
  is_supplement: boolean;
  is_change: boolean;
}

export type FieldKey =
  | "form" | "rights" | "price" | "qty" | "term" | "due" | "recv" | "place" | "insp" | "pay" | "hand" | "spec";

/**
 * 欄の並び。契約形態 → 権利の帰属 → 対価の計算 → 数量 →（定額定期の回数・期間）→ 納期（または役務提供期間）→
 * （原則と違う受領・検査・支払期日、受領の場所、発注者が渡すもの）→ 仕様。
 * 仕様は複数行になるので最後に置き、明細の幅いっぱいの 1 行で出す。
 */
export const SHEET_FIELDS: Array<{ key: FieldKey; label: string }> = [
  { key: "form", label: "契約形態" },
  { key: "rights", label: "権利の帰属" },
  { key: "price", label: "対価の計算" },
  { key: "qty", label: "数量" },
  { key: "term", label: "回数・期間" },
  { key: "due", label: "納期" },
  { key: "recv", label: "受領" },
  { key: "place", label: "受領の場所" },
  { key: "insp", label: "検査" },
  { key: "pay", label: "支払期日" },
  { key: "hand", label: "発注者が渡すもの" },
  { key: "spec", label: "仕様" }
];

/**
 * 共通の条件に寄せてよい欄。品目そのものを表す欄（仕様・数量・対価・納期・渡すもの）と、品目によって変わる
 * 権利の帰属は寄せない（全品目で同じでも品目のカードに出す）。
 */
const COMMONABLE: FieldKey[] = ["form", "place"];
/** 1 ページ目の帯の原則に従う欄。行に別の定めがあるときだけ明細に出す。 */
const PRINCIPLE: FieldKey[] = ["recv", "insp", "pay"];

export const DEFAULT_RECEIPT_PLACE = "発注者が指定する場所（電子データは発注者が指定する共有フォルダへの格納）";
export const DEFAULT_INSPECTION_RULE = "受領日から10営業日以内に検査し、結果を通知（約款第4条）";
export const DEFAULT_AI_POLICY = "成果物に生成AIの出力を含めるときは、事前に発注者の承諾が必要（約款第9条）";
export const LAW_TORITEKI = "中小受託取引適正化法";
export const LAW_FREELANCE = "特定受託事業者に係る取引の適正化等に関する法律（フリーランス法）";
/**
 * 初版の利用許諾料を兼ねる制作報酬の支払期日。制作報酬なので、ほかの制作報酬と同じく受領日（合意した納期に
 * 発注者の管理下にあるものは納期）から 60 日以内。利用許諾料の支払日には結び付けない（売れ行きで支払が遅れない）。
 */
export const IN_LIEU_PAYMENT_RULE = "受領日（合意した納期に発注者の管理下にあるものは納期）から60日以内。共通の条件の支払方法による";
/**
 * レベニューシェア（イニシャル＝固定額 ＋ 業績連動）の支払期日の定め（2026-12-01 の決定）。
 * 取適法があるので、業績連動だけにはしない：納入日から 60 日以内に払うイニシャル（固定額）を必ず立てる。
 *   イニシャル … 納入日から 60 日以内の日と、別に定めた支払期日の、いずれか早い日まで
 *   業績連動   … 算定日ごと。初回は算定した報酬からイニシャルを引いた残額、2 回目以降は算定した報酬
 * 文言を直すのはここ 1 か所。
 */
export const REVENUE_SHARE_PAYMENT_RULE = "イニシャル（固定額）は、納入日から60日以内の日、または別に定めた支払期日の、いずれか早い日までに支払う。"
  + "業績連動の報酬は算定日ごとに算定し、初回の算定では算定した報酬の額からイニシャルを差し引いた残額を、2回目以降は算定日に算定した報酬の額を支払う";

/** イニシャルを差し引かない約束の条件（系列の選択。251）の支払期日の定め。 */
export const REVENUE_SHARE_PAYMENT_RULE_NO_OFFSET = "イニシャル（固定額）は、納入日から60日以内の日、または別に定めた支払期日の、いずれか早い日までに支払う。"
  + "業績連動の報酬は算定日ごとに算定し、算定日に算定した報酬の額を支払う（イニシャルは差し引かない）";

const MARK_LABEL: Record<SheetMark, string> = { conf: "確定", ext: "延長", chg: "変更" };

export type PriceType = "unit" | "periodic" | "royalty";
export const PRICE_TAG: Record<PriceType, string> = { unit: "単価×数量", periodic: "定額定期", royalty: "業績連動" };

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v)).trim();

const yen = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? `¥ ${new Intl.NumberFormat("ja-JP").format(Math.floor(n))}` : "";
};

/** 2026-10-25 → 2026年10月25日。日付でなければそのまま。 */
export function dateJa(v: unknown): string {
  const s = str(v);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${Number(m[1])}年${Number(m[2])}月${Number(m[3])}日` : s;
}

/** 契約形態。行に無ければ約款第2条第1項の既定（成果物の納品が目的なら請負、それ以外は準委任）。 */
export function contractFormLabel(row: Row): string {
  const text = str(row.payment_terms);
  if (text) return text;
  return str(row.delivery_kind) === "SERVICE" ? "準委任" : "請負";
}

const isUkeoi = (form: string) => /請負|売買/.test(form);
const isContractorOwned = (row: Row) => {
  const o = str(row.deliverable_ownership);
  return o === "受注者" || o === "contractor";
};

/** 対価の型。定期払い（SUBSCRIPTION）→ 定額定期、料率（ROYALTY）→ 業績連動、ほかは単価×数量。 */
export function priceTypeOf(row: Row): PriceType {
  const m = str(row.calc_method);
  // 日額の定期払いは 単価 × 数量（1日 ¥30,000 × 20日）で書く。月額 × 回 ではない（template-context.ts の orderCalcExtras）。
  if (str(row.period_unit) === "day" && str(row.unit) === "日") return "unit";
  if (m === "SUBSCRIPTION") return "periodic";
  if (m === "ROYALTY") return "royalty";
  return "unit";
}

const amountNum = (row: Row) => {
  const n = Number(row.amount_ex_tax ?? row.amount);
  return Number.isFinite(n) ? n : 0;
};

/** 周期の呼び方（月額・年額 …）。分からなければ「1回」。 */
function perLabel(row: Row): string {
  // 単位の呼び名を自由に付けた定期払い（週・四半期・1開催 など）。
  if (str(row.period_unit_label)) return `1${str(row.period_unit_label)}あたり`;
  const c = str(row.cycle).toLowerCase();
  if (!c || /month|月/.test(c)) return "月額";
  if (/quarter|四半期/.test(c)) return "四半期ごと";
  if (/year|annual|年/.test(c)) return "年額";
  return "1回";
}

function periodicCount(row: Row): number {
  const per = Number(row.unit_price ?? row.unitPrice);
  const total = amountNum(row);
  return per > 0 && total > 0 ? Math.round(total / per) : 0;
}

function dueOf(row: Row): { label: string; value: string } {
  if (str(row.period_text)) return { label: str(row.period_label) || "役務提供期間", value: str(row.period_text) };
  const form = contractFormLabel(row);
  return { label: isUkeoi(form) ? "納期" : "役務提供日", value: dateJa(row.delivery_date) };
}

function qtyOf(row: Row): string {
  if (priceTypeOf(row) === "periodic") return "";
  const q = str(row.quantity ?? row.qty);
  if (!q) return "";
  return `${q}${str(row.unit) ? ` ${str(row.unit)}` : ""}`;
}

/**
 * 受注者帰属の品目の「権利の帰属」に添える、利用許諾の対価の扱い（2026-12-05）。
 * 業務委託料と利用許諾の対価が一体（報酬に含む）なら、そのことを品目の側にも書く。
 * 値は利用許諾条件の「許諾料の扱い」から引く（人が備考に書かない）。指す条件が全部同じ扱いのときだけ添える。
 */
export function licenseFeeNote(linked: Array<{ fee_basis?: string }>): string {
  const bases = [...new Set(linked.map((l) => str(l.fee_basis)))];
  if (linked.length === 0 || bases.length !== 1) return "";
  if (bases[0] === "included") return "。報酬に利用許諾の対価を含む";
  if (bases[0] === "free") return "。利用許諾は無償";
  return "";
}

/** 利用許諾条件の番号（L-1 …）。この品目を対象に持つ条件。無ければ、受注者帰属の品目は全部の条件を指す。 */
function licenseRefOf(row: Row, licenses: Array<{ no: string; coverIds: number[] }>): string {
  const id = Number(row.condition_id);
  const mine = licenses.filter((l) => Number.isFinite(id) && l.coverIds.includes(id));
  const target = mine.length ? mine : (isContractorOwned(row) ? licenses : []);
  if (!target.length) return "利用許諾条件（別途定める）";
  return `利用許諾条件 ${target.map((l) => l.no).join("・")}`;
}

/** 対価の計算の欄（札と文）、見出しの金額、行に固有の支払期日、発行を止める理由。 */
function priceOf(row: Row, licenseRef: string, hasUpfront: boolean): {
  tag: string; text: string; amount: string; pay: string; block: string;
} {
  const type = priceTypeOf(row);
  const amount = amountNum(row);
  if (type === "periodic") {
    const per = Number(row.unit_price ?? row.unitPrice);
    const n = periodicCount(row);
    const label = perLabel(row);
    return { tag: PRICE_TAG.periodic, text: `${label} ${yen(per)}${n ? ` × ${n}回` : ""}`,
             amount: `${label} ${yen(per)}`, pay: "", block: "" };
  }
  if (type === "royalty") {
    const name = str(row.item_name ?? row.name);
    if (row.provisional) {
      // 初版の利用許諾料を兼ねる制作報酬（A-077）。計算方法は料率だが、実質は制作報酬として受領日から 60 日以内に払う。
      return {
        tag: PRICE_TAG.royalty,
        text: `制作報酬 ${yen(amount)}：初版の利用許諾料の算定方法（${licenseRef}）で見込んだ額で確定（減額しない）\n`
          + `初版の利用許諾料はこの制作報酬に充当し、上回った差額は利用許諾料として初版の計算書で支払う。2版目以降は${licenseRef}に従い利用許諾料を支払う`,
        amount: yen(amount), pay: IN_LIEU_PAYMENT_RULE, block: ""
      };
    }
    if (isContractorOwned(row)) {
      if (amount > 0) {
        return { tag: PRICE_TAG.royalty, text: `制作報酬 ${yen(amount)} ＋ 利用許諾料（${licenseRef}）`,
                 amount: `${yen(amount)} ＋ 利用許諾料`, pay: "", block: "" };
      }
      return { tag: PRICE_TAG.royalty, text: `利用許諾料（${licenseRef}）`, amount: "利用許諾料による", pay: "",
               block: hasUpfront ? "" : `${name}：業績連動だけで、前払保証（AG）も制作報酬もありません。受領日から60日以内に払う額を立ててください` };
    }
    const calc = str(row.incentive_text) || (row.rate_pct !== undefined && row.rate_pct !== null && str(row.rate_pct) !== ""
      ? `料率 ${str(row.rate_pct)}%` : "計算方法は本件業務の特約のとおり");
    const label = str(row.reward_label) || "インセンティブ報酬";
    if (amount > 0) {
      // イニシャル（固定額）＋ 業績連動。支払期日の定めをこの品目の行に書く（REVENUE_SHARE_PAYMENT_RULE）。
      return { tag: PRICE_TAG.royalty, text: `イニシャル（固定額） ${yen(amount)} ＋ ${label}（${calc}）`,
               amount: `${yen(amount)} ＋ ${label}`,
               pay: row.initial_offset === false ? REVENUE_SHARE_PAYMENT_RULE_NO_OFFSET : REVENUE_SHARE_PAYMENT_RULE, block: "" };
    }
    // 業績連動だけ（固定額なし）は発行を止める。取適法があるので、納入日から 60 日以内に払うイニシャルを必ず立てる。
    return { tag: PRICE_TAG.royalty, text: `${label}（${calc}）`, amount: `${label}による`, pay: "",
             block: `${name}：業績連動だけで、イニシャル（固定額）がありません。納入日から60日以内に払う固定額を立ててください` };
  }
  const price = row.unit_price ?? row.unitPrice;
  const unit = str(row.unit);
  const q = str(row.quantity ?? row.qty);
  const base = price === null || price === undefined || price === ""
    ? "" : `${unit ? `1${unit} ` : ""}${yen(price)}${q ? ` × ${q}${unit}` : ""}`;
  // 時間精算：月間包括枠までは上の額（基本委託料）。超過・未消化は実績時間で精算する（検収書・通知書で行を分けて出す）。
  const included = row.time_hours_included;
  const time = included === null || included === undefined || included === "" ? "" : [
    `月間包括枠 ${str(included)} 時間まで（上の額が月額の基本委託料）`,
    row.time_overage_unit === null || row.time_overage_unit === undefined ? "" : `超過は 1時間 ${yen(row.time_overage_unit)}`,
    row.time_shortfall_unit === null || row.time_shortfall_unit === undefined ? "未消化でも減額しない" : `未消化は 1時間 ${yen(row.time_shortfall_unit)} を控除`
  ].filter(Boolean).join("、") + "。実績時間で精算する";
  const text = [base, time].filter(Boolean).join("\n");
  return { tag: time ? "時間精算" : PRICE_TAG.unit, text, amount: yen(amount), pay: "", block: "" };
}

function openOf(row: Row, key: FieldKey): SheetOpen | null {
  const o = row.open?.[key];
  if (!o) return null;
  const reason = str(o.reason);
  const due = str(o.due);
  if (!reason || !due) return null;
  return { reason, due: dateJa(due), ...(str(o.hint) ? { hint: str(o.hint) } : {}) };
}

function markOf(row: Row, key: FieldKey): { mark: SheetMark | null; old: string } {
  // 単価の印（旧い呼び方 unit）は対価の計算に付ける。
  const m = row.marks?.[key] ?? (key === "price" ? row.marks?.unit : undefined);
  const mark = m?.mark === "conf" || m?.mark === "ext" || m?.mark === "chg" ? m.mark as SheetMark : null;
  return { mark, old: str(m?.old) };
}

export interface PoSheetLicenseInput {
  usage?: string; covers?: string; contract?: string; scope?: string; term?: string;
  fee?: string; guarantee?: string; note?: string; credit?: string;
  /** この条件が対象とする明細の条件 id（covers の元）。 */
  cover_ids?: number[];
  /** 計算の契機。event＝イベント式、periodic＝時限式（計算書の台帳と同じ判定）。 */
  trigger?: string;
  /** 時限式の周期（month / quarter / half_year / year）。 */
  cycle?: string;
  /** 利用形態（イベント式の出来事の言い方に使う）。 */
  usage_type?: string;
  /** 条件の支払条件の文（あればそれで支払を書く）。 */
  payment_terms?: string;
  /** 許諾料の扱い（separate / included / free / in_lieu）。 */
  fee_basis?: string;
  /** 別途のときの計算方法（lump＝一括、lump_royalty＝一括＋ロイヤリティ、royalty＝ロイヤリティ）。 */
  fee_kind?: string;
}

export interface PoSheetOptions {
  payDay: string;
  receiptPlace?: string;
  inspectionRule?: string;
  aiPolicy?: string;
  applicableLaw?: string;
  /** 通知特約の文（外部ディレクターの扱い、連絡の CC など）。 */
  noticeNote?: string;
  /** 通知先の追加（役割・氏名・連絡先）。 */
  noticeContacts?: Row[];
  /** 明示の種別（補充・変更）。空なら未定の欄の有無で 暫定版／通常 を決める。 */
  kind?: string;
  /** 利用許諾条件（licenseTermRows の行）。 */
  licenses?: PoSheetLicenseInput[];
  /**
   * 補充・変更の書面（発注台帳。orders/ledger.ts の revisionPaper）。1 ページ目の中身になる。
   * 変更の書面では、明細は変わる品目（affected）だけを出す。
   */
  revision?: Row | null;
  /**
   * 発注全体の欄（全体の校了予定・別紙仕様書。発注台帳の ORDER_FIELDS の未定にできる欄）。
   * 値か未定（理由・予定日）があるものだけ、1 ページ目の「発注の内容」に出す。未定は未定の一覧にも入れる。
   */
  overall?: Array<{ label: string; value?: string; open?: { reason: string; due: string } | null }>;
  /**
   * 連絡の方法（発注台帳から出す紙だけ）。提出・確定・校了の連絡に発注番号を件名に入れ、cc を CC に入れてもらう。
   * null なら書かない（台帳を使わない発注書）。cc が空なら件名のお願いだけ。
   */
  mailRule?: { cc: string } | null;
  /** 外部ディレクターへの発注（発注台帳の orders.kind = director）。scope は台帳の DIRECTOR_SCOPE。 */
  director?: { scope: string } | null;
  /** 差し替え元の発注書（既存の発注書から起こした台帳の第 1 版）。1 ページ目の頭に「これに代わる」旨を書く。 */
  supersedes?: { documentNo: string | null; issuedOn: string | null } | null;
  /** 1 ページ目を詰めて組む（中身が多くて収まらないとき。orders/service.ts が立てる）。 */
  compact?: boolean;
}

/**
 * 外部ディレクターへの発注の固定の文言（2026-12-01 の決定で r7 を流用。文言は法務が確かめる案）。
 * フリーランス法の明示事項は r7 と同じ作り（給付の内容＝明細・報酬・支払期日・受領）で満たし、ここではディレクター特有の取り決めを書く。
 */
export const DIRECTOR_TERMS = [
  "受注者は、発注者が指定する案件について、制作の進行の管理、制作者（発注者が別に発注する受注者をいう。以下同じ。）との連絡の取次ぎ、提出物の確認の補助その他上記の業務の範囲に定める業務を行います。",
  "受注者は、発注者の代理人ではありません。発注者に代わって、契約の締結・変更、仕様の確定、校了の通知、検収その他の意思表示をする権限を有しません。これらは発注者が行います。",
  "受注者が制作者に伝える指示は、発注者が確定したものに限ります。発注者が確定していない事項を伝えるときは、その旨を明らかにします。",
  "受注者は、本件業務で知った制作者の情報及び成果物を、本件業務のためにのみ用います（秘密の保持は約款によります）。"
];

export function buildPoSheet(allItems: Row[], opts: PoSheetOptions): PoSheet {
  const revision = opts.revision && typeof opts.revision === "object" ? opts.revision : null;
  // 変更の書面と、分けて出す補充の書面（only_affected）は、明細を affected の品目だけにする。
  const affected = (revision?.kind === "change" || revision?.only_affected) && Array.isArray(revision.affected)
    ? (revision.affected as unknown[]).map(Number) : null;
  const items = affected ? allItems.filter((r) => affected.includes(Number(r.condition_id))) : allItems;
  const place = str(opts.receiptPlace) || DEFAULT_RECEIPT_PLACE;
  const payDay = str(opts.payDay) || "末日";
  const licenseIn = (opts.licenses ?? []).map((l, i) => ({
    no: `L-${i + 1}`, coverIds: (l.cover_ids ?? []).map(Number).filter(Number.isFinite), src: l
  }));

  // 品目ごとに、欄の並びどおりの値・未定・印を組む。
  const built = items.map((row, i) => {
    const ref = licenseRefOf(row, licenseIn);
    const linked = licenseIn.filter((l) => ref.includes(l.no));
    const hasUpfront = linked.some((l) => /AG|MG/.test(str(l.src.guarantee)));
    const price = priceOf(row, ref, hasUpfront);
    const value = (key: FieldKey): string => {
      switch (key) {
        case "form": return contractFormLabel(row);
        case "rights": return isContractorOwned(row)
          ? `受注者に留保（利用許諾型。条件は${ref}${licenseFeeNote(linked.map((l) => l.src))}）` : "発注者に移転（譲渡型。対価は報酬に含む）";
        case "price": return price.text;
        case "qty": return qtyOf(row);
        case "term": {
          if (priceTypeOf(row) !== "periodic") return "";
          const n = periodicCount(row);
          const span = [dateJa(row.term_start), dateJa(row.term_end)].filter(Boolean).join("〜");
          return [span, n ? `${n}回` : ""].filter(Boolean).join("（") + (span && n ? "）" : "");
        }
        case "due": return dueOf(row).value;
        case "recv": return str(row.receipt_rule);
        case "place": return str(row.receipt_place) || place;
        case "insp": return str(row.inspection_rule);
        case "pay": return str(row.payment_rule) || price.pay;
        case "hand": return str(row.handoff);
        case "spec": return str(row.spec);
      }
    };
    const fields = SHEET_FIELDS.map(({ key, label }) => {
      const open = openOf(row, key) ?? (key === "price" ? openOf(row, "unit" as FieldKey) : null);
      const { mark, old } = markOf(row, key);
      const lab = key === "due" ? dueOf(row).label : label;
      return {
        key, label: lab, value: open ? "" : value(key), tag: key === "price" && !open ? price.tag : "",
        open, mark, mark_label: mark ? MARK_LABEL[mark] : "", old
      } as SheetField;
    });
    return { row, i, fields, price };
  });

  // 共通の条件：全品目で同じ値・未定でない・印が無い欄。品目が 2 つ以上のときだけ寄せる。
  const common = items.length > 1 ? COMMONABLE.filter((key) => {
    const vals = built.map((b) => b.fields.find((f) => f.key === key)!);
    return vals.every((f) => f.value && !f.open && !f.mark) && new Set(vals.map((f) => f.value)).size === 1;
  }) : [];

  const lines: SheetLine[] = built.map(({ row, i, fields, price }) => {
    const shown = fields.filter((f) => {
      if (common.includes(f.key)) return false;
      if (f.open || f.mark) return true;
      if (PRINCIPLE.includes(f.key)) return f.value !== "";
      return f.value !== "";
    });
    const spec = shown.find((f) => f.key === "spec") ?? null;
    const paired = shown.filter((f) => f.key !== "spec");
    const pairs: SheetLine["rows"] = [];
    for (let k = 0; k < paired.length; k += 2) pairs.push({ left: paired[k], right: paired[k + 1] ?? null });
    const qtyOpen = fields.some((f) => (f.key === "qty" || f.key === "price") && f.open);
    return {
      no: `No.${str(row.line_no) || i + 1}`,
      name: str(row.item_name ?? row.name),
      amount: qtyOpen ? "単価で算定" : price.amount,
      amount_open: qtyOpen,
      rows: pairs,
      spec
    };
  });

  // 未定の欄の要約（理由と予定日が同じものを 1 行に）。
  const groups = new Map<string, { items: string[]; reason: string; due: string }>();
  // 発注全体の未定の欄を先に（明細の品目より前に読む）。
  const overall = (opts.overall ?? [])
    .map((o) => ({ label: str(o.label), value: str(o.value), open: o.open && (str(o.open.reason) || str(o.open.due)) ? { reason: str(o.open.reason), due: str(o.open.due) } : null }))
    .filter((o) => o.label && (o.value || o.open));
  for (const o of overall) {
    if (!o.open) continue;
    const k = `${o.open.reason}|${o.open.due}`;
    if (!groups.has(k)) groups.set(k, { items: [], reason: o.open.reason, due: o.open.due });
    groups.get(k)!.items.push(`発注全体の${o.label}`);
  }
  built.forEach(({ row, i, fields }) => {
    for (const f of fields) {
      if (!f.open) continue;
      const k = `${f.open.reason}|${f.open.due}`;
      if (!groups.has(k)) groups.set(k, { items: [], reason: f.open.reason, due: f.open.due });
      groups.get(k)!.items.push(`No.${str(row.line_no) || i + 1} の${f.label}`);
    }
  });
  const openSummary = [...groups.values()].map((g) => ({ items: g.items.join("、"), reason: g.reason, due: g.due }));
  const openCount = built.reduce((n, b) => n + b.fields.filter((f) => f.open).length, 0) + overall.filter((o) => o.open).length;

  const fixedTotal = items.reduce((sum, row, i) => {
    if (built[i].fields.some((f) => (f.key === "qty" || f.key === "price") && f.open)) return sum;
    return sum + amountNum(row);
  }, 0);

  // 支払方法の帯：発注に含まれる型の行だけ。
  const types = new Set(items.map(priceTypeOf));
  // 制作報酬（単価×数量、業績連動の品目の制作報酬、初版の利用許諾料を兼ねる制作報酬）はどれも、
  // 完成の条件により受領した日（合意した納期が上限）を起点に払う。
  const hasInLieu = items.some((r) => priceTypeOf(r) === "royalty" && r.provisional);
  const hasFee = hasInLieu || items.some((r) => priceTypeOf(r) === "unit" || (priceTypeOf(r) === "royalty" && amountNum(r) > 0));
  const lines4pay: Array<{ tag: string; text: string }> = [];
  if (hasFee || !items.length) {
    lines4pay.push({ tag: hasInLieu || items.some((r) => priceTypeOf(r) === "royalty") ? "制作報酬" : PRICE_TAG.unit,
                     text: `上記の完成の条件により受領した日の属する月の翌月${payDay}` });
  }
  if (types.has("periodic")) lines4pay.push({ tag: PRICE_TAG.periodic, text: `各回の役務提供月の翌月${payDay}` });
  // 業績連動は 2 つ。成果物が受注者に帰属する利用許諾料（計算書で払う）と、発注者に帰属するレベニューシェア
  // （イニシャル＋算定日ごとの報酬。定めは品目の支払期日：REVENUE_SHARE_PAYMENT_RULE）。
  const shareItems = items.filter((r) => priceTypeOf(r) === "royalty" && !r.provisional && !isContractorOwned(r));
  const licenseRoyalty = licenseIn.length > 0 || items.some((r) => priceTypeOf(r) === "royalty" && !r.provisional && isContractorOwned(r));
  if (types.has("royalty") && licenseRoyalty) {
    lines4pay.push({ tag: PRICE_TAG.royalty, text: `利用許諾条件の計算の契機（イベント式・時限式）ごとに計算書を発行し、発行した月の翌月${payDay}` });
  }
  if (shareItems.length) {
    lines4pay.push({ tag: "レベニューシェア", text: "イニシャル（固定額）と、算定日ごとの業績連動の報酬。支払期日は明細の品目の定めによる" });
  }
  const payLines = lines4pay.length === 1 ? [{ tag: "", text: lines4pay[0].text }] : lines4pay;

  const inLieuNos = (ids: number[]) => built
    .filter((b) => b.row.provisional && ids.includes(Number(b.row.condition_id)))
    .map((b) => `No.${str(b.row.line_no) || b.i + 1}`);
  const royaltyNos = built.filter((b) => priceTypeOf(b.row) === "royalty").map((b) => `No.${str(b.row.line_no) || b.i + 1}`);
  const licenses: SheetLicense[] = licenseIn.map((l) => ({
    no: l.no,
    usage: str(l.src.usage),
    covers: str(l.src.covers),
    contract: str(l.src.contract),
    scope: str(l.src.scope),
    term: str(l.src.term),
    fee: str(l.src.fee) + (inLieuNos(l.coverIds).length
      ? `\n初版分は ${inLieuNos(l.coverIds).join("・")} の制作報酬に充当し、上回った差額を初版の計算書で支払う` : ""),
    guarantee: str(l.src.guarantee) || "—",
    note: str(l.src.note),
    credit: str(l.src.credit),
    ...licenseCalc(l.src, payDay, built
      .filter((b) => licenseRefOf(b.row, licenseIn).replace(/^利用許諾条件 /, "").split("・").includes(l.no))
      .map((b) => `No.${str(b.row.line_no) || b.i + 1}`))
  }));

  const kind = str(opts.kind);
  const noticeContacts = (opts.noticeContacts ?? [])
    .map((r) => ({ label: str(r.label ?? r.role) || "通知先", name: str(r.name), contact: str(r.contact ?? r.email) }))
    .filter((r) => r.name || r.contact);
  return {
    lines,
    common: common.map((key) => ({
      label: SHEET_FIELDS.find((f) => f.key === key)!.label,
      value: built[0].fields.find((f) => f.key === key)!.value
    })),
    open_summary: openSummary,
    overall,
    director: opts.director ? { scope: str(opts.director.scope), terms: DIRECTOR_TERMS } : null,
    compact: Boolean(opts.compact),
    supersedes_text: opts.supersedes && str(opts.supersedes.documentNo)
      ? `本発注書は、${opts.supersedes.issuedOn ? `${dateJa(opts.supersedes.issuedOn)}付け` : ""}発注書（発注番号 ${str(opts.supersedes.documentNo)}）の内容を改めて明示し、これに代わるものです。`
      : "",
    mail_rule: opts.mailRule
      ? `提出・仕様の確定・校了の連絡は、メールの件名に発注番号を入れ${str(opts.mailRule.cc) ? `、${str(opts.mailRule.cc)} を CC に入れて` : ""}ください。発注者が記録を確かめるために使います。`
      : "",
    has_open: openCount > 0,
    has_amount_open: lines.some((l) => l.amount_open),
    open_count: openCount,
    kind_label: kind || (openCount > 0 ? "暫定版" : ""),
    revision,
    is_supplement: revision?.kind === "supplement",
    is_change: revision?.kind === "change",
    pay_day: payDay,
    pay_lines: payLines,
    inspection_rule: str(opts.inspectionRule) || DEFAULT_INSPECTION_RULE,
    ai_policy: str(opts.aiPolicy) || DEFAULT_AI_POLICY,
    applicable_law: str(opts.applicableLaw),
    reward_note: royaltyNos.length ? `業績連動の対価（${royaltyNos.join("・")}）は、明細と利用許諾条件の計算方法による` : "",
    licenses,
    has_licenses: licenses.length > 0,
    license_missing: items.some(isContractorOwned) && !licenses.length,
    blocks: built.map((b) => b.price.block).filter(Boolean),
    notice_note: str(opts.noticeNote),
    notice_contacts: noticeContacts,
    has_notice_terms: Boolean(str(opts.noticeNote) || noticeContacts.length),
    subtotal: yen(fixedTotal),
    subtotal_label: lines.some((l) => l.amount_open) ? "確定額 小計（税抜）" : "小計（税抜）"
  };
}

const CYCLE_LABEL: Record<string, string> = { month: "1か月ごと", quarter: "3か月ごと（四半期）", half_year: "6か月ごと（半期）", year: "12か月ごと（年1回）" };

/** イベント式の「何ごとに」。利用形態で言い分ける。 */
function eventWhat(usageType: string): string {
  if (usageType === "pub_print") return "刷（製造）";
  if (usageType === "in_house" || usageType === "oem") return "製造";
  if (usageType === "sublicense" || usageType === "pub_sublicense") return "再許諾先からの入金";
  if (usageType === "pub_digital") return "配信の集計";
  return "利用の実績";
}

/**
 * 利用許諾料の計算の契機と支払（通常の利用許諾料の計算と同じ 2 つの型）。
 *   イベント式：出来事（製造・刷・入金）ごとに計算書を発行する。
 *   時限式　　：周期（四半期など）で締めて計算書を発行する。
 * 契機が分からない行は時限式（四半期ごと）として書く（計算書の台帳の既定と同じ）。
 */
export function licenseCalc(src: PoSheetLicenseInput, payDay: string, coverNos: string[] = []): { trigger_label: string; calc: string } {
  // 許諾料の扱いで書き分ける（2026-12-06）。業務委託報酬に含む・無償の条件に「計算書を発行し…支払う」と書くと、
  // 報酬と一緒に払う取り決めと食い違う。一括は受領を起点に 1 回で払い、計算書は発行しない。
  const basis = str(src.fee_basis);
  const kind = str(src.fee_kind);
  if (basis === "included") {
    return { trigger_label: "報酬に含む",
             calc: `利用許諾料は${coverNos.length ? ` ${coverNos.join("・")} の` : ""}業務委託報酬に含めて支払う（別途の利用許諾料の計算書の発行・支払はない）` };
  }
  if (basis === "free") return { trigger_label: "無償", calc: "利用許諾料は無償とする（利用許諾料の計算書の発行・支払はない）" };
  const lumpPay = `一括の利用許諾料は、成果物を受領した日の属する月の翌月${payDay}に支払う`;
  if (basis === "separate" && kind === "lump") {
    return { trigger_label: "一括", calc: str(src.payment_terms) ? `一括の利用許諾料は、${str(src.payment_terms)}` : `${lumpPay}（利用許諾料の計算書は発行しない）` };
  }
  const pay = str(src.payment_terms) || `発行した月の翌月${payDay}に支払う`;
  const royalty = str(src.trigger) === "event"
    ? { trigger_label: "イベント式", calc: `${eventWhat(str(src.usage_type))}ごとに計算書を発行し、${pay}` }
    : { trigger_label: "時限式", calc: `${CYCLE_LABEL[str(src.cycle)] ?? CYCLE_LABEL.quarter}に締めて計算書を発行し、${pay}` };
  if (basis === "separate" && kind === "lump_royalty") {
    return { trigger_label: `一括＋${royalty.trigger_label}`, calc: `${lumpPay}。ロイヤリティは、${royalty.calc}` };
  }
  return royalty;
}

/**
 * 支払日の既定（docs/v3-outsourcing-orders.md §3）。個人は翌月20日、法人は翌月末日。
 * 発注ごとに PAYMENT_DAY で上書きできる。規則は設定（payment_day_rule）で変えられる。
 */
export function defaultPayDay(
  counterpartyKind: unknown, rule: { individual?: string; corporation?: string } = {}
): string {
  return str(counterpartyKind) === "individual" ? (str(rule.individual) || "20日") : (str(rule.corporation) || "末日");
}
