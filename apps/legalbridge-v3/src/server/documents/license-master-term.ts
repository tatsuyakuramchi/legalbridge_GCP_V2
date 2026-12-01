/**
 * ライセンス利用許諾基本契約書（license_master。ボードゲームの基本契約）の契約期間（第8条）。
 *
 * 入れるのは 契約開始日・終了期日（日付）・予告期間（月数）・更新後の期間。
 *   頭書き   契約期間     2026年12月1日から2031年11月30日まで
 *            更新予告     期間満了の1か月前まで
 *            更新後の期間 5年間（「当初と同じ期間」なら開始日〜終了期日の長さ）
 *   第8条    1. 本契約の有効期間は、2026年12月1日から2031年11月30日までとする。
 *            2. 期間満了の1か月前までに、…同一条件にて5年間自動更新されるものとし、以後も同様とする。
 *
 * 既定値は契約の記録（合意）の開始日・満了日・予告の月数・更新の単位。記録に無ければ、開始日は契約締結日、
 * 終了期日は開始日から 5 年（「期間」を選べばその年数）。決定すると同じ値を契約の記録に書き戻す（write-back.ts）。
 * 通知期限の日付は画面の確認欄（TERM_SUMMARY）にだけ出す。契約書には「期間満了の◯か月前」と書く
 * （自動更新したあとの期間でも文言が正しいままになるように）。
 */

type Ctx = Record<string, any>;

export const LICENSE_MASTER_KEY = "license_master";
export const isLicenseMasterTemplate = (templateKey: string): boolean => templateKey === LICENSE_MASTER_KEY;

/** 「当初と同じ期間」。更新の単位を記録に持たない（agreements.renewal_months が空）。 */
export const SAME_AS_INITIAL = "当初と同じ期間";
export const TERM_LENGTH_OPTIONS = ["1年", "2年", "3年", "5年", "10年"];
export const NOTICE_OPTIONS = ["1か月", "2か月", "3か月", "4か月", "5か月", "6か月", "12か月"];
export const RENEWAL_OPTIONS = [SAME_AS_INITIAL, "1年間", "2年間", "3年間", "5年間"];
const DEFAULT_YEARS = 5;
const DEFAULT_NOTICE_MONTHS = 1;

const text = (v: unknown) => String(v ?? "").trim();
/** "2026-12-01"（日付の欄の値）。それ以外は null。 */
export const isoDay = (v: unknown): string | null => {
  const m = text(v).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCMonth() === Number(m[2]) - 1 ? `${m[1]}-${m[2]}-${m[3]}` : null;
};

const parts = (day: string) => day.split("-").map(Number) as [number, number, number];
const fmt = (d: Date) => d.toISOString().slice(0, 10);
const lastDay = (y: number, m0: number) => new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();

/** 月を足す（引く）。月末は丸める（1月31日の1か月後は2月28日）。 */
export function addMonths(day: string, months: number): string {
  const [y, m, d] = parts(day);
  const total = y * 12 + (m - 1) + months;
  const ty = Math.floor(total / 12), tm = total - ty * 12;
  return fmt(new Date(Date.UTC(ty, tm, Math.min(d, lastDay(ty, tm)))));
}
export const addDays = (day: string, days: number): string => {
  const [y, m, d] = parts(day);
  return fmt(new Date(Date.UTC(y, m - 1, d + days)));
};
/** 開始日から months か月の期間の終わり（その前日）。2026-12-01 から 60 か月 → 2031-11-30。 */
export const periodEnd = (start: string, months: number): string => addDays(addMonths(start, months), -1);

/** 開始日〜終了期日がちょうど何か月か（ちょうどでなければ null）。 */
export function lengthMonths(start: string, end: string): number | null {
  if (end < start) return null;
  const [sy, sm] = parts(start); const [ey, em] = parts(end);
  const guess = (ey - sy) * 12 + (em - sm);
  for (const m of [guess, guess + 1]) if (m > 0 && periodEnd(start, m) === end) return m;
  return null;
}
/** 月数を「5年間」「18か月間」に。 */
export const monthsText = (months: number): string => months % 12 === 0 ? `${months / 12}年間` : `${months}か月間`;
/** 2026年12月1日。 */
export const jaDate = (day: string): string => {
  const [y, m, d] = parts(day);
  return `${y}年${m}月${d}日`;
};

/** 「5年」→ 5。選んでいなければ null。 */
export const termYearsOf = (v: unknown): number | null => {
  const m = text(v).match(/^(\d+)\s*年/);
  return m ? Number(m[1]) : null;
};
/** 「3か月」「3」→ 3。 */
export const noticeMonthsOf = (v: unknown): number | null => {
  const m = text(v).match(/^(\d+)/);
  return m && Number(m[1]) > 0 ? Number(m[1]) : null;
};
/** 更新後の期間の月数。「当初と同じ期間」・空は null（記録の renewal_months も空＝当初と同じ長さ）。 */
export const renewalMonthsOf = (v: unknown): number | null => {
  const s = text(v);
  const y = s.match(/^(\d+)\s*年/); if (y) return Number(y[1]) * 12;
  const m = s.match(/^(\d+)\s*か月/); if (m) return Number(m[1]);
  return null;
};
const optionOf = (options: string[], value: string): string | undefined => options.includes(value) ? value : undefined;

const governingAgreement = (c: Ctx): Ctx | null => {
  const m = "masterAgreement" in c ? c.masterAgreement : null;
  return (m ?? c.agreement ?? null) as Ctx | null;
};

/** 今日（東京）。 */
const tokyoToday = () => new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);

/**
 * 既定値（文案）。bound は 1 回目の束縛（手入力と、記録・対応表から入った値）。
 *   契約開始日 … 契約の記録の開始日 → 契約締結日 → 今日
 *   終了期日   … 「期間」を選んでいればそこから計算 → 記録の満了日（開始日が記録と同じとき）→ 開始日から 5 年
 *   期間       … 開始日〜終了期日がちょうど選べる年数ならそれ
 *   予告期間   … 記録の予告の月数 → 1か月
 *   更新後の期間 … 記録の更新の単位 → 「当初と同じ期間」（記録の単位が空＝当初と同じ長さ）
 */
export function licenseMasterTermSuggestions(context: Ctx, bound: Ctx = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const a = governingAgreement(context);
  const recordStart = isoDay(a?.effectiveOn);
  const recordEnd = isoDay(a?.expiresOn);
  const start = isoDay(bound.CONTRACT_START) ?? recordStart ?? isoDay(bound.CONTRACT_DATE)
    ?? isoDay(a?.executedOn) ?? isoDay(context.document?.issuedOn) ?? tokyoToday();
  out.CONTRACT_START = start;
  const years = termYearsOf(bound.TERM_LENGTH);
  const end = isoDay(bound.CONTRACT_END)
    ?? (years ? periodEnd(start, years * 12)
      : recordEnd && (!recordStart || recordStart === start) && recordEnd >= start ? recordEnd
      : periodEnd(start, DEFAULT_YEARS * 12));
  out.CONTRACT_END = end;
  const len = lengthMonths(start, end);
  const lenOption = len && len % 12 === 0 ? optionOf(TERM_LENGTH_OPTIONS, `${len / 12}年`) : undefined;
  if (lenOption) out.TERM_LENGTH = lenOption;
  // 予告期間・更新後の期間は項目に既定値を持たせず、ここで必ず入れる（項目の既定値は 1 回目の束縛で
  // 手入力と同じ重みで残り、記録の値を押しのけるため）。
  const notice = Number(a?.renewalNoticeMonths);
  out.NOTICE_MONTHS = Number.isInteger(notice) && notice > 0 ? `${notice}か月` : `${DEFAULT_NOTICE_MONTHS}か月`;
  const rm = Number(a?.renewalMonths);
  out.RENEWAL_TERM = a?.renewalMonths != null && Number.isInteger(rm) && rm > 0 ? monthsText(rm) : SAME_AS_INITIAL;
  return out;
}

export interface LicenseMasterTerm {
  start: string | null; end: string | null;
  noticeMonths: number; renewalMonths: number | null;
  /** 開始日〜終了期日がちょうど何か月か。 */
  lengthMonths: number | null;
}

/** 束縛した値（文案込み）から期間を読む。 */
export function licenseMasterTermOf(values: Ctx): LicenseMasterTerm {
  const start = isoDay(values.CONTRACT_START);
  const end = isoDay(values.CONTRACT_END);
  return {
    start, end,
    noticeMonths: noticeMonthsOf(values.NOTICE_MONTHS) ?? DEFAULT_NOTICE_MONTHS,
    renewalMonths: renewalMonthsOf(values.RENEWAL_TERM),
    lengthMonths: start && end ? lengthMonths(start, end) : null
  };
}

/** 期間のおかしなところ（決定前の警告）。 */
export function licenseMasterTermProblems(t: LicenseMasterTerm): string[] {
  const out: string[] = [];
  if (t.start && t.end && t.end < t.start) out.push(`終了期日（${t.end}）が契約開始日（${t.start}）より前です`);
  if (t.start && t.end && t.end >= t.start && addMonths(t.end, -t.noticeMonths) < t.start) {
    out.push(`予告期間（${t.noticeMonths}か月）が契約期間より長く、更新拒絶の通知期限が契約開始日より前になります`);
  }
  return out;
}

/**
 * 本文に渡す値。頭書きと第8条はこの 3 つを差す。TERM_SUMMARY は画面の確認欄（計算。人は直さない）。
 */
export function licenseMasterTermPatch(values: Ctx): Record<string, unknown> {
  const t = licenseMasterTermOf(values);
  const term = t.start && t.end ? `${jaDate(t.start)}から${jaDate(t.end)}まで` : "";
  const renewal = t.renewalMonths ? monthsText(t.renewalMonths)
    : t.lengthMonths ? monthsText(t.lengthMonths) : "当初の有効期間と同一の期間";
  const out: Record<string, unknown> = {
    CONTRACT_TERM_TEXT: term,
    RENEWAL_NOTICE_TEXT: `期間満了の${t.noticeMonths}か月前`,
    RENEWAL_TERM_TEXT: renewal
  };
  const problems = licenseMasterTermProblems(t);
  if (t.start && t.end) {
    if (problems.length) {
      out.TERM_SUMMARY = `要確認：${problems.join("。")}`;
    } else {
      const nextStart = addDays(t.end, 1);
      const months = t.renewalMonths ?? t.lengthMonths;
      const nextEnd = months ? periodEnd(nextStart, months)
        : addDays(nextStart, Math.round((Date.parse(t.end) - Date.parse(t.start)) / 86400000));
      out.TERM_SUMMARY = [
        `契約期間 ${jaDate(t.start)}〜${jaDate(t.end)}${t.lengthMonths ? `（${monthsText(t.lengthMonths)}）` : ""}`,
        `更新拒絶の通知期限 ${jaDate(addMonths(t.end, -t.noticeMonths))}まで（${t.noticeMonths}か月前）`,
        `更新すると ${jaDate(nextStart)}〜${jaDate(nextEnd)}`
      ].join("／");
    }
  }
  return out;
}

/** 決定のとき契約の記録へ書く値（write-back.ts）。開始日・終了期日が揃わなければ null。 */
export function licenseMasterTermRecord(values: Ctx): {
  effectiveOn: string; expiresOn: string; noticeMonths: number; renewalMonths: number | null;
} | null {
  const t = licenseMasterTermOf(values);
  if (!t.start || !t.end || t.end < t.start) return null;
  return { effectiveOn: t.start, expiresOn: t.end, noticeMonths: t.noticeMonths, renewalMonths: t.renewalMonths };
}
