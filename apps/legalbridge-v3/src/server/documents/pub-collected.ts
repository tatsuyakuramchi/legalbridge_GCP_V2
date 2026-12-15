/**
 * 出版・対象著作物明細方式（画集・アンソロジー）の契約。法務部の引継ぎ資料（pub-collected-works）の 2 本。
 *
 *   pub_collected_terms_v5 … 個別利用許諾条件書V5（基本契約V5 の下。条 01〜12）
 *   pub_collected_license  … 著作物利用許諾契約書（独立版。基本契約なし。第1条〜第30条を本文に持つ）
 *
 * 対象出版物（書目）は出版の条件書V5 と同じく条件明細から組む（pubTermsPatch の titles。料率・独占・許諾期間は
 * 条件明細の写し）。ここが足すのは次のもの：
 *   ・欄：第三者権利の処理（甲／乙）、監修の対象、改訂リストの送信時期、特約事項（1 行 1 項）
 *   ・別紙「対象著作物明細」：作品の行（cw_works）。決定すると Rev.0 として台帳（pub-collected-store.ts）に残る
 *   ・改訂のきまり（第02条／第4条）：最終の合意は受領済みの版のうち、日付が最も新しいもの（同じ日付なら改訂番号が大きいもの）
 *
 * 条文は固定（法務部の指示でしか変えない）。値は要目・一覧・別紙にだけ差す。
 */

import type { TemplateVariable } from "./binding.js";
import type { Warning } from "./preflight.js";
import { PUB_COLLECTED_LICENSE_KEY, PUB_COLLECTED_TERMS_KEY, isPubCollectedTemplate } from "./pub-terms.js";

export { PUB_COLLECTED_LICENSE_KEY, PUB_COLLECTED_TERMS_KEY, isPubCollectedTemplate };

type Data = Record<string, any>;

/** 別紙の作品の行（画面の行編集と本文が同じ名前を読む）。 */
export const CW_WORKS_FIELD = "cw_works";

/** 欄の名前。 */
export const CW = {
  thirdParty: "第三者権利の処理",
  supervision: "監修の対象",
  timing: "改訂リストの送信時期",
  listMode: "収録作品の確定",
  special: "特記事項"
} as const;

export const THIRD_PARTY_LICENSOR = "甲が処理する";
/** 収録作品の確定のしかた。「別途協議」なら対象著作物が空でも決定でき、別紙は改訂明細で定める旨の文になる。 */
export const LIST_FIXED = "この契約で定める";
export const LIST_PENDING = "別途協議（改訂明細で定める）";
/** 以前の選択肢の値。保存済みの下書きに残っているので、同じ意味として読む。 */
export const LIST_PENDING_OLD = "別途協議（改訂リストで定める）";
/** 独立版だけ：別紙（対象著作物明細）を付けず、要目の一覧で対象著作物を特定する（小説・一般書など 1 冊＝1 著作物）。 */
export const LIST_NONE = "別紙なし（要目の一覧で特定）";
export const listNoneMode = (key: string, manual: Data): boolean =>
  key === PUB_COLLECTED_LICENSE_KEY && text(manual[CW.listMode]) === LIST_NONE;
/** 対象著作物を別途協議にしているか。 */
export const listPendingMode = (manual: Data): boolean => [LIST_PENDING, LIST_PENDING_OLD].includes(text(manual[CW.listMode]));
export const THIRD_PARTY_LICENSEE = "乙が処理する";
export const SUPERVISION_DEFAULT = "色校正、トリミング、表紙および帯";
/** 改訂案の送信時期の既定。条の番号は版で違うので書かない（独立版 r2 は第8条・r3 は第9条、条件書版は第09条）。 */
export const timingDefault = (_key: string): string => "校正・承認のための最終の校正刷りの提示と併せて";
/** 特約事項の末尾に必ず付く一文（本文が出す。欄に書いてあれば重ねない）。 */
export const ESIGN_RE = /電子署名により締結し/;
export const FORM_OPTIONS = ["全体", "部分（トリミング）", "部分（抜粋）", "加工（色調・合成等）"];

/** 本文が「本条件書」か「本契約」か。 */
const selfName = (key: string): string => (key === PUB_COLLECTED_LICENSE_KEY ? "本契約" : "本条件書");

const text = (v: unknown): string => (v == null ? "" : String(v).trim());
const rowsOf = (v: unknown): Data[] =>
  Array.isArray(v) ? v.filter((x): x is Data => Boolean(x) && typeof x === "object") : [];

// ------------------------------------------------------------------ 欄

/**
 * 欄。出版の条件書V5 の欄（基本契約・当事者・地域・言語・更新の単位・特約事項・署名欄）から、本文に無いもの
 * （許諾期間の外包み・自動更新の有無・通知期限・翻訳・V3 の支払の語）を外し、この方式の欄を足す。
 * 許諾期間は書目ごと（一覧の行）、自動更新と通知期限（3か月）は本文の固定文言。
 */
const DROP = new Set(["許諾開始日", "許諾終了日", "自動更新", "終了通知期限", "翻訳の扱い", "翻訳物の在庫販売期間",
  "翻訳版取り分", "紙の支払時期", "電子の集計期間", "電子の支払時期", "翻訳版の支払時期"]);
/** 独立版は基本契約が無く、署名欄はいつも出す。 */
const DROP_STANDALONE = new Set(["基本契約番号", "基本契約名", "署名欄"]);

export function collectedVariables(key: string, base: TemplateVariable[]): TemplateVariable[] {
  const kept = base
    .filter((v) => !DROP.has(v.name) && !(key === PUB_COLLECTED_LICENSE_KEY && DROP_STANDALONE.has(v.name)))
    .map((v): TemplateVariable => {
      if (v.name === CW.special) {
        return { ...v, label: "特約事項（1 行に 1 項）", default: "",
                 helpText: `末尾に「${selfName(key)}は電子署名により締結し、電磁的記録をもって原本とする。」が自動で付きます。出版権を設定する、従前の合意を終了させる、などを 1 行ずつ` };
      }
      if (v.name === "許諾者連絡先") {
        return { ...v, helpText: "取引先の主担当（個人は本人）が入ります。メールアドレスは必須（対象著作物明細の改訂案はこのアドレスに送り、届いてから 10 営業日で承認とみなす）" };
      }
      if (v.name === "更新期間") return { ...v, helpText: "書目ごとの許諾期間の満了の 3 か月前までに終了の通知が無ければ、この単位で自動更新（空なら条件の更新の単位、無ければ基本契約の期間／1年）" };
      return v;
    });
  const group = "VI. 対象著作物明細・権利処理";
  return [
    ...kept,
    { name: CW.thirdParty, label: "第三者の権利の処理", type: "select", options: [THIRD_PARTY_LICENSOR, THIRD_PARTY_LICENSEE],
      group, noGuess: true, default: THIRD_PARTY_LICENSEE,
      helpText: "一覧の「第三者権利」・別紙の「権利者」に甲以外の者がいるとき、その許諾を誰が取るか（著作物ごとに違うときは別紙の備考に書く）。"
        + "「乙が処理する」＝当社が他の権利者（原作の版元・商標権者など）の許諾を取り、甲の表明保証は当社が処理する権利には及ばない（甲の知る権利の開示は保証）。"
        + "「甲が処理する」＝甲が取り、対価について当社に責任が及ばないことを保証（従来の条件書と同じ）。画集は当社が処理することが多いので、既定は「乙が処理する」" },
    { name: CW.supervision, label: "校正・承認の対象", group, noGuess: true, default: SUPERVISION_DEFAULT,
      helpText: key === PUB_COLLECTED_LICENSE_KEY ? "第9条（校正および承認）で甲に提示するもの（例：本文、表紙および帯）。内容の監修を頼むなら別に発注書"
        : "基本契約第9条第3項の監修（校正・承認）の対象（09）" },
    { name: CW.timing, label: "改訂案の送信時期", group, noGuess: true, default: timingDefault(key),
      helpText: "当社が対象著作物明細の改訂案を送る時期（例：最終の校正刷りの提示と併せて）" },
    { name: CW.listMode, label: "対象著作物の確定", type: "select",
      options: key === PUB_COLLECTED_LICENSE_KEY ? [LIST_FIXED, LIST_PENDING, LIST_NONE] : [LIST_FIXED, LIST_PENDING],
      group: "VII. 対象著作物明細", noGuess: true, default: LIST_FIXED,
      helpText: "「別途協議」にすると、対象著作物が空でも決定できます。別紙には「甲乙別途協議のうえ、改訂明細により定める」と出ます。"
        + "決まったら文書の「対象著作物明細」から改訂案（Rev.1）を作って送り、合意日（承認の日。10 営業日以内に異議が無ければその満了日）を記録します。"
        + (key === PUB_COLLECTED_LICENSE_KEY ? "「別紙なし」は小説・一般書など 1 冊＝1 著作物のとき。別紙を付けず、要目の一覧の「対象著作物・利用範囲」で特定します" : "") },
    { name: CW_WORKS_FIELD, label: "対象著作物", type: "array", group: "VII. 対象著作物明細" }
  ];
}

// ------------------------------------------------------------------ 対象著作物の行

export interface CollectedWork {
  bookNo: string;
  title: string;
  firstPub: string;
  holder: string;
  form: string;
  note: string;
}

/** 行（画面の cw_works・台帳の items）を作品にする。作品名の無い行は捨てる。 */
export function collectedWorks(rows: unknown): CollectedWork[] {
  return rowsOf(rows)
    .map((r) => ({
      bookNo: text(r.book_no ?? r.bookNo),
      title: text(r.title),
      firstPub: text(r.first_pub ?? r.firstPub),
      holder: text(r.holder),
      form: text(r.form),
      note: text(r.note)
    }))
    .filter((w) => w.title !== "");
}

/** 台帳・画面の行の形（snake_case）。 */
export const workRow = (w: CollectedWork): Data =>
  ({ book_no: w.bookNo, title: w.title, first_pub: w.firstPub, holder: w.holder, form: w.form, note: w.note });

/** 紙の行。No. は 1 から振り直す（改訂のたびに詰める。作品の同一性は作品名・初出で見る）。書目が空なら 1。 */
export function printedWorks(works: CollectedWork[]): Data[] {
  return works.map((w, i) => ({ no: String(i + 1), bookNo: w.bookNo || "1", title: w.title, firstPub: w.firstPub,
                                holder: w.holder, form: w.form || "全体", note: w.note }));
}

// ------------------------------------------------------------------ CSV・表の貼り付け

const HEADER_ALIASES: Record<keyof CollectedWork, string[]> = {
  bookNo: ["書目", "書目no", "書目no.", "書目番号", "book", "book_no"],
  title: ["著作物名", "対象著作物", "著作物", "作品名", "作品", "タイトル", "カード名", "title"],
  firstPub: ["初出", "初出（媒体・番号・発行年）", "媒体", "first_pub"],
  holder: ["権利者", "著作権者", "holder"],
  form: ["利用範囲", "収録形態", "形態", "form"],
  note: ["備考", "メモ", "note"]
};
const POSITIONAL: Array<keyof CollectedWork> = ["bookNo", "title", "firstPub", "holder", "form", "note"];
const norm = (s: string) => s.normalize("NFKC").replace(/\s/g, "").toLowerCase();

/** CSV／タブ区切り（Excel から貼り付け）の 1 行を欄に分ける。引用符（"..."、"" はエスケープ）を扱う。 */
function splitLine(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = ""; let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"' && cur === "") quoted = true;
    else if (ch === sep) { out.push(cur); cur = ""; }
    else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/** 改行を含む引用（"...\n..."）を 1 行にまとめてから分ける。 */
function logicalLines(src: string): string[] {
  const lines = src.replace(/^﻿/, "").replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let buf = "";
  for (const l of lines) {
    buf = buf ? `${buf}\n${l}` : l;
    if (((buf.match(/"/g) ?? []).length % 2) === 0) { out.push(buf); buf = ""; }
  }
  if (buf) out.push(buf);
  return out.filter((l) => l.trim() !== "");
}

/**
 * 対象著作物の表を読む。1 行目が見出し（作品名・初出・権利者 …）ならその並び、無ければ
 * 書目・著作物名・初出・権利者・利用範囲・備考 の順（旧い見出し「作品名」「収録形態」も読む）。No. の列は読み捨てる（紙で振り直す）。
 */
export function parseCollectedTable(src: string): { works: CollectedWork[]; problems: string[] } {
  const lines = logicalLines(src);
  if (!lines.length) return { works: [], problems: [] };
  const sep = lines[0].includes("\t") ? "\t" : ",";
  const first = splitLine(lines[0], sep).map(norm);
  const lookup = new Map<string, keyof CollectedWork>();
  for (const [k, names] of Object.entries(HEADER_ALIASES) as Array<[keyof CollectedWork, string[]]>) {
    for (const n of names) lookup.set(norm(n), k);
  }
  const headerHits = first.filter((h) => lookup.has(h)).length;
  const header = headerHits >= 2 || (headerHits === 1 && first.some((h) => h === "no" || h === "no."));
  const cols: Array<keyof CollectedWork | null> = header ? first.map((h) => lookup.get(h) ?? null) : POSITIONAL;
  const problems: string[] = [];
  const works: CollectedWork[] = [];
  (header ? lines.slice(1) : lines).forEach((line, i) => {
    const cells = splitLine(line, sep);
    const w: CollectedWork = { bookNo: "", title: "", firstPub: "", holder: "", form: "", note: "" };
    cols.forEach((k, j) => { if (k && cells[j] != null) w[k] = cells[j]; });
    if (!w.title) { problems.push(`${i + (header ? 2 : 1)} 行目：著作物名が空なので読み飛ばしました`); return; }
    works.push(w);
  });
  if (header && !cols.includes("title")) problems.unshift("見出しに「著作物名」がありません");
  return { works, problems };
}

// ------------------------------------------------------------------ 版と改訂履歴

/** 対象著作物明細の版（台帳 v3.pub_collected_list_versions の 1 行）。 */
export interface ListVersion {
  rev: number;
  /** リストの日付（紙に刷る）。Rev.0 は決定の日。 */
  docDate: string | null;
  works: CollectedWork[];
  note: string;
  sentBy: "licensor" | "licensee" | null;
  /** 受領日。null は未合意（送信待ち・受領待ち）。Rev.0 は締結による合意なので決定の日。 */
  receivedAt: string | null;
  method: string;
  initial: boolean;
}

const iso = (v: string | null | undefined): string => text(v).slice(0, 10);
export const dotDate = (v: string | null | undefined): string => {
  const m = iso(v).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[1]}.${m[2]}.${m[3]}` : text(v);
};

/** 合意済みか（締結時の別紙、または受領日のある改訂明細）。 */
export const isAgreed = (v: ListVersion): boolean => v.initial || Boolean(v.receivedAt);

/**
 * 最終の合意（第02条／第4条）。合意済みの版のうち、日付が最も新しいもの。日付が同じなら改訂番号が大きいもの。
 * 締結時の別紙（Rev.0）も比べる。合意済みの版が無ければ null。
 */
export function latestAgreed(versions: ListVersion[]): ListVersion | null {
  const agreed = versions.filter(isAgreed);
  agreed.sort((a, b) => (iso(b.docDate) || "").localeCompare(iso(a.docDate) || "") || b.rev - a.rev);
  return agreed[0] ?? null;
}

/** 版の状態の表示。 */
export function versionState(v: ListVersion, latest: ListVersion | null): string {
  if (v.initial) return latest && latest.rev === v.rev ? "合意（締結時）・最新" : "合意（締結時）";
  if (v.receivedAt) return latest && latest.rev === v.rev ? "合意・最新" : "合意（以前の版）";
  return v.sentBy ? "未合意（受領待ち）" : "未合意（送信待ち）";
}

const PARTY = { licensor: "甲", licensee: "乙" } as const;

/** 改訂履歴の「送受信」の欄。乙→甲（電子メール・PDF添付）／受領 2027.01.15 */
export function exchangeText(key: string, v: ListVersion): string {
  if (v.initial) return `${selfName(key)}の締結による`;
  if (!v.sentBy) return "送信待ち";
  const to = v.sentBy === "licensor" ? PARTY.licensee : PARTY.licensor;
  const how = v.method ? `（${v.method}）` : "";
  // 合意日：改訂案の承認の日（みなし承認はその満了日）。受領で合意となる以前の版の契約では受領日。
  return `${PARTY[v.sentBy]}→${to}${how}／${v.receivedAt ? `合意 ${dotDate(v.receivedAt)}` : "承認待ち"}`;
}

/** 紙の日付。Rev.0 は「本条件書の締結日」（締結の日は署名で決まるので、紙には決めた日を刷らない）。 */
const versionDate = (key: string, v: ListVersion): string => (v.initial ? `${selfName(key)}の締結日` : dotDate(v.docDate));

/**
 * 別紙の値。shown は紙に出す版（その版までの改訂履歴を出す）。版が無い（作成中・プレビュー）なら、
 * 画面の作品で Rev.0 を組む。
 */
export function listValues(key: string, shown: ListVersion, versions: ListVersion[] = [shown]): Data {
  const history = versions
    .filter((v) => v.rev <= shown.rev)
    .sort((a, b) => a.rev - b.rev)
    .map((v) => ({ rev: String(v.rev), date: versionDate(key, v), note: v.note || (v.initial ? "当初明細" : ""),
                   exchange: exchangeText(key, v) }));
  const works = printedWorks(shown.works);
  return { listRev: String(shown.rev), listDate: versionDate(key, shown), listCount: String(works.length),
           listWorks: works, listHistory: history,
           // 作品の無い版（対象著作物を別途協議にして決定した Rev.0）。別紙は表の代わりに別途協議の文を出す。
           listPending: works.length === 0 };
}

/** 作成中の文書の Rev.0（画面の作品から）。 */
export const initialVersion = (manual: Data, issuedOn: string | null = null): ListVersion => ({
  rev: 0, docDate: issuedOn, works: collectedWorks(manual[CW_WORKS_FIELD]),
  note: listPendingMode(manual) && !collectedWorks(manual[CW_WORKS_FIELD]).length ? "当初明細（対象著作物は別途協議）" : "当初明細",
  sentBy: null, receivedAt: issuedOn, method: "", initial: true
});

// ------------------------------------------------------------------ 差し込み

/** 特約事項の箇条。欄の 1 行が 1 項。末尾の電子署名の一文は本文が出すので、欄に書いてあれば外す。 */
export function specialItems(value: unknown): string[] {
  return text(value).split(/\n+/).map((l) => l.replace(/^\s*(?:\d+[.．、)]|[・●\-]|[（(]\d+[）)])\s*/, "").trim())
    .filter((l) => l !== "" && l !== "なし" && !ESIGN_RE.test(l));
}

/**
 * 対象著作物明細方式の値（pubTermsPatch の値に足す）。base は pubTermsPatch の値。
 * listOnly（別紙だけ）は改訂明細の紙を描くときに pub-collected-store が入れる。
 */
export function collectedPatch(key: string, manual: Data, base: Data = {}): Data {
  const pick = (name: string): string => text(manual[name]);
  return {
    // 既定は乙（当社）が処理する。「甲が処理する」を選んだときだけ甲。
    thirdPartyByLicensee: pick(CW.thirdParty) !== THIRD_PARTY_LICENSOR,
    supervision: pick(CW.supervision) || SUPERVISION_DEFAULT,
    listTiming: pick(CW.timing) || timingDefault(key),
    specialItems: specialItems(manual[CW.special]),
    // 独立版は基本契約と一括で署名することが無い。
    showSignature: key === PUB_COLLECTED_LICENSE_KEY ? true : base.showSignature !== false,
    listOnly: false,
    // 別紙なし（独立版）：別紙のページを付けず、要目の一覧で特定する。作品の行があれば別紙を付ける。
    noAnnex: listNoneMode(key, manual) && !collectedWorks(manual[CW_WORKS_FIELD]).length,
    hideAnnex: listNoneMode(key, manual) && !collectedWorks(manual[CW_WORKS_FIELD]).length,
    ...listValues(key, initialVersion(manual)),
    // 別途協議の文は「別途協議」を選んだときだけ（作成中に空なだけなら表のまま。未入力で止まる）。
    listPending: listPendingMode(manual) && !collectedWorks(manual[CW_WORKS_FIELD]).length
  };
}

// ------------------------------------------------------------------ 警告

const hasEmail = (s: string): boolean => /[^\s@／/]+@[^\s@／/]+\.[^\s@／/]+/.test(s);

/** 作成画面の注意。values は差し込みの値（titles・licensorContact）。 */
/**
 * 対象著作物が 1 行も無ければ未入力に足す（束縛の missing。空の配列は束縛では未入力にならない）。
 * 別紙が空のまま決定させない。作業テーブルの一括決定（/document-sets）もここで止まる。
 * 「収録作品の確定」を別途協議にしていれば止めない（別紙は改訂明細で定める旨の文になる）。
 */
export function requireCollectedWorks(key: string, manual: Data, missing: Array<{ name: string; label: string }>): void {
  if (!isPubCollectedTemplate(key)) return;
  if (collectedWorks(manual[CW_WORKS_FIELD]).length || listPendingMode(manual) || listNoneMode(key, manual)) return;
  if (missing.some((m) => m.name === CW_WORKS_FIELD)) return;
  missing.push({ name: CW_WORKS_FIELD, label: "対象著作物（別紙「対象著作物明細」に 1 行以上）" });
}

export function collectedWarnings(key: string, manual: Data, values: Data = {}): Warning[] {
  const out: Warning[] = [];
  const works = collectedWorks(manual[CW_WORKS_FIELD]);
  const titles = rowsOf(values.titles);
  if (!works.length && listNoneMode(key, manual)) {
    out.push({ kind: "other", message: "別紙なしです。対象著作物は要目の一覧の「対象著作物・利用範囲」で特定します（空の行は「同左（全部）」と出ます）。"
      + "画集・アンソロジーなど著作物が複数あるときは「この契約で定める」にして別紙に並べてください" });
  } else if (!works.length && listPendingMode(manual)) {
    out.push({ kind: "other", message: "対象著作物は別途協議です。別紙には「甲乙別途協議のうえ、改訂明細により定める」と出ます。"
      + "決まったら文書の「対象著作物明細」から改訂案（Rev.1）を作って送り、合意日を記録してください" });
  } else if (!works.length) {
    out.push({ kind: "other", message: "対象著作物がありません。1 行以上入れないと決定できません。"
      + "「対象著作物」の表に行を足すか、Excel・CSV から貼り付けてください。"
      + "決まっていなければ「対象著作物の確定」を「別途協議（改訂明細で定める）」にすると決定できます" });
  }
  if (titles.length) {
    const nos = new Set(titles.map((t) => text(t.no)));
    const stray = [...new Set(works.map((w) => w.bookNo || "1").filter((n) => !nos.has(n)))];
    if (stray.length) {
      out.push({ kind: "other", message: `対象著作物の書目 ${stray.join("・")} が対象出版物の一覧（No. ${[...nos].join("・")}）にありません。`
        + "書目の欄には、作品を収録する対象出版物の No. を入れます" });
    }
  }
  const contact = text(values.licensorContact ?? manual["許諾者連絡先"]);
  if (!hasEmail(contact)) {
    out.push({ kind: "other", message: "甲の通知先にメールアドレスがありません。対象著作物明細の改訂案は甲の通知先のメールアドレスに送り、届いてから 10 営業日で承認とみなすので、"
      + "「許諾者（甲）通知先」にメールアドレスを入れてください" });
  }
  if (text(manual[CW.thirdParty]) === THIRD_PARTY_LICENSOR && works.some((w) => w.holder && titles.length
      && !w.holder.split(/[／/、,・]/).map((s) => s.trim()).every((h) => h === "" || h === text(values.licensorName)))) {
    out.push({ kind: "other", message: "甲以外の権利者がいる作品があります。第三者の権利は「甲が処理する」になっています。"
      + "当社が版元・商標権者などの許諾を取るなら「乙が処理する」にしてください" });
  }
  return out;
}
