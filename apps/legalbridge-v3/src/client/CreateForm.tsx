import { useEffect, useState, type ReactNode } from "react";
import { api, ApiError } from "./api.js";
import { SearchSelect, type SearchOption } from "./SearchSelect.js";
import { RightsScopePicker } from "./RightsScopePicker.js";

/**
 * 新規登録のフォーム。
 *
 * 5画面で同じ形にするために1つにまとめてある。検証はサーバ側が持っていて、
 * ここは「サーバが返した理由をそのまま見せる」だけにする。二重に書くと
 * 片方だけ直したときに食い違うため。
 */

export type FieldType = "text" | "number" | "money" | "date" | "select" | "search"
  | "textarea" | "checkbox" | "regions" | "languages"
  /** 区切り（見出し）。欄ではない。label が見出し、hint が説明。visibleWhen で出し入れできる。 */
  | "section";

export interface Field {
  name: string;
  /** 見出し。計算方式で意味が変わる欄（定額／1回あたり）は関数で渡す。 */
  label: string | ((values: Record<string, string>) => string);
  type?: FieldType;
  /** 必須か。他の項目で変わるとき（出版の独占性など）は関数で渡す。 */
  required?: boolean | ((values: Record<string, string>) => boolean);
  placeholder?: string;
  /** 補足。他の項目に応じて変えたいときは関数で渡す（通貨で単位が変わる欄など）。 */
  hint?: string | ((values: Record<string, string>) => string);
  options?: Array<{ value: string; label: string; hint?: string | null }>;
  /**
   * type "search" のとき、サーバに聞く検索。無ければ options をここで絞る。
   * 一覧が長いもの（取引先・担当者・作品）はプルダウンではなくこちらを使う。
   */
  search?: (q: string) => Promise<SearchOption[]>;
  /** 他の項目の値によって出し入れする。 */
  visibleWhen?: (values: Record<string, string>) => boolean;
  /** type "search" で、初期値の表示名（案件から相手先を引き継いだときなど。無いと「#2」と出る）。 */
  valueLabel?: string | null;
  /** 文字の欄の候補（datalist）。選べるが打てる。支払条件・契約形式の定型文に使う。 */
  suggestions?: string[];
  /** 質問の形の見出し（layout="questions" のとき）。無ければ欄の名前から決める（questionOf）。 */
  question?: string | ((values: Record<string, string>) => string);
  /** 部品を差し替える（版元の選択など）。null を返したら type どおりの部品。 */
  render?: (values: Record<string, string>, set: (name: string, value: string) => void) => ReactNode | null;
  /**
   * 欄を label で包まない（ラジオ・表・ボタンを並べた部品）。label で包むと、欄のどこを押しても
   * 中の最初の入力（ラジオなど）が選ばれてしまう。
   */
  block?: boolean;
}

/**
 * 欄の名前ごとの質問（layout="questions"）。どのフォームでも同じ欄は同じ聞き方にする。
 * label を受け取るものは、フォームごとの呼び名（許諾者・再許諾先・販売先 …）をそのまま使う。
 */
const QUESTIONS: Record<string, string | ((label: string) => string)> = {
  title: "作品名は何ですか？",
  sourceTitle: "原作の名前は作品名と違いますか？",
  titleKana: "読み（カナ）は？",
  status: "いまの状態はどれですか？",
  businessLine: "どの事業の作品ですか？",
  parentWorkId: "元になる作品はどれですか？",
  remarks: "備考はありますか？",
  notes: "備考はありますか？",
  counterpartyId: (label) => `${label}はどなたですか？`,
  workId: "どの作品ですか？",
  workPartId: "作品のどの部分ですか？",
  agreementId: "どの契約に載せますか？",
  usageType: "どの取引形態ですか？",
  direction: "権利を取る側ですか、出す側ですか？",
  termStart: "いつからですか？",
  termEnd: "いつまでですか？",
  autoRenew: "自動で更新しますか？",
  renewMonths: "更新は何か月ごとですか？",
  currency: "通貨は何ですか？",
  taxCategory: "税区分はどれですか？",
  regions: "どの地域ですか？",
  languages: "どの言語ですか？",
  paymentTerms: "支払条件はどうしますか？",
  ratePct: "料率は何 % ですか？",
  exclusivity: "独占ですか？",
  targetPartyId: (label) => label.includes("版元") ? "特定の版元だけの条件ですか？"
    : label.includes("再許諾先") ? "再許諾先は決まっていますか？" : "特定の許諾先だけの条件ですか？",
  printTargetPartyId: "紙は、特定の版元だけの条件ですか？",
  digitalTargetPartyId: "電子は、特定の版元だけの条件ですか？",
  transTargetPartyId: "再許諾先は決まっていますか？",
  sublicensable: "第三者への再許諾はできますか？",
  settlementMode: "計算書・支払はどう進めますか？",
  settlementCycle: "どの周期ですか？",
  pricingModel: "どう計算しますか？",
  kind: "どの種類ですか？",
  purpose: "再許諾の目的は？",
  renewStoppedOn: "更新を止めた日はありますか？",
  mgAmount: "最低保証（MG）はありますか？",
  agAmount: "前払保証（AG）はありますか？"
};
/** 欄の質問（純粋関数）。question → 名前ごとの質問 → 欄の名前そのまま。 */
export function questionOf(f: Pick<Field, "name" | "label" | "question">, values: Record<string, string>): { q: string; sub: string | null } {
  const label = typeof f.label === "function" ? f.label(values) : f.label;
  const own = typeof f.question === "function" ? f.question(values) : f.question;
  const known = QUESTIONS[f.name];
  const q = own ?? (typeof known === "function" ? known(label) : known) ?? label;
  // 質問に言い換えたときは、もとの欄の名前を小さく添える（条件書・一覧の呼び名と照らせるように）。
  return { q, sub: q !== label && !q.startsWith(label) ? label : null };
}

export interface CreateFormProps {
  title: string;
  fields: Field[];
  submitLabel?: string;
  /** 初期値。select の既定値もここで決める。 */
  initial?: Record<string, string>;
  /** 入力値を API に渡す形へ。空文字は落とすなど、画面の都合をここで吸収する。 */
  toPayload: (values: Record<string, string>) => Record<string, unknown>;
  path: string;
  onDone: (result: any) => void;
  onCancel: () => void;
  /** 409 のときに出す「それでも作る」の再送。渡さなければ再送しない。 */
  retryOnConflict?: { label: string; extra: Record<string, unknown> };
  children?: ReactNode;
  /**
   * 値が変わるたびに呼ぶ。他の項目を引いて埋めたいとき（相手先を選んだら
   * その相手の契約を当てる、など）に使う。set で他の項目を書き換えられる。
   */
  onValues?: (values: Record<string, string>, set: (name: string, value: string) => void) => void;
  /**
   * 送り先を差し替える（A-120）。渡すと path へ送らず、これの結果を onDone に渡す。
   * 条件の登録で受注者帰属を選んだとき、委託料と利用許諾条件をまとめて作る口へ送るのに使う。
   */
  submitOverride?: (values: Record<string, string>) => Promise<unknown> | null;
  /** 欄の外で決まる「まだ足りないもの」。あれば登録ボタンを押せない（理由を横に出す）。 */
  blockers?: string[];
  /**
   * 並べ方。grid（既定）＝欄を格子に並べる／questions＝左に質問・右に答えの縦並び（作品・条件の登録。
   * 許諾料の計算書のフォームと同じ形。styles.css の .rq-*）。
   */
  layout?: "grid" | "questions";
}

export function CreateForm(props: CreateFormProps) {
  const [values, setValues] = useState<Record<string, string>>(props.initial ?? {});
  const [error, setError] = useState<{ message: string; conflict: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const set = (name: string, value: string) => setValues((v) => ({ ...v, [name]: value }));
  useEffect(() => { props.onValues?.(values, set); }, [values]);

  async function submit(extra: Record<string, unknown> = {}) {
    setBusy(true); setError(null);
    try {
      const custom = props.submitOverride?.(values) ?? null;
      const result = custom ? await custom : await api.post<any>(props.path, { ...props.toPayload(values), ...extra });
      props.onDone(result);
    } catch (e) {
      const err = e as ApiError;
      setError({ message: err.message, conflict: err.status === 409 });
    } finally { setBusy(false); }
  }

  const visible = props.fields.filter((f) => !f.visibleWhen || f.visibleWhen(values));
  const req = (f: Field) => typeof f.required === "function" ? f.required(values) : Boolean(f.required);
  const missing = visible.filter((f) => req(f) && !String(values[f.name] ?? "").trim());

  /** 欄の入力部品（並べ方に依らず同じ）。 */
  const control = (f: Field) => (<>
              {f.render?.(values, set) ?? (f.type === "select" ? (
      <select value={values[f.name] ?? ""} onChange={(e) => set(f.name, e.target.value)}>
        <option value="">—</option>
        {(f.options ?? []).map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
    ) : f.type === "search" ? (
      <SearchSelect value={values[f.name] ?? ""} options={f.search ? undefined : (f.options ?? [])}
        search={f.search} emptyLabel={req(f) ? undefined : "—"}
        valueLabel={values[f.name] && values[f.name] === (props.initial?.[f.name] ?? "") ? f.valueLabel : null}
        placeholder={f.placeholder ?? "名前の一部で探す"}
        onChange={(v) => set(f.name, v)} />
    ) : f.type === "regions" || f.type === "languages" ? (
      /* 許諾の範囲。ISO のコードから選ぶ（自由記載だと表記が割れる）。 */
      <RightsScopePicker kind={f.type === "regions" ? "region" : "language"}
        emptyNote="未選択"
        value={values[f.name] ?? ""} onChange={(v) => set(f.name, v)} />
    ) : f.type === "textarea" ? (
      <textarea rows={3} value={values[f.name] ?? ""} placeholder={f.placeholder}
        onChange={(e) => set(f.name, e.target.value)} />
    ) : f.type === "checkbox" ? (
      <input type="checkbox" checked={values[f.name] === "1"}
        onChange={(e) => set(f.name, e.target.checked ? "1" : "")} />
    ) : (
      <>
        <input
          type={f.type === "date" ? "date" : f.type === "number" || f.type === "money" ? "number" : "text"}
          inputMode={f.type === "money" || f.type === "number" ? "numeric" : undefined}
          list={f.suggestions?.length ? `${f.name}-suggestions` : undefined}
          value={values[f.name] ?? ""} placeholder={f.placeholder}
          onChange={(e) => set(f.name, e.target.value)} />
        {f.suggestions?.length ? (
          <datalist id={`${f.name}-suggestions`}>
            {f.suggestions.map((s) => <option key={s} value={s} />)}
          </datalist>
        ) : null}
      </>
    ))}
  </>);
  const hintOf = (f: Field) => typeof f.hint === "function" ? f.hint(values) : f.hint;
  const labelOf = (f: Field) => typeof f.label === "function" ? f.label(values) : f.label;
  const questions = props.layout === "questions";

  return (
    <div className="panel create-form">
      <div className="panel-hd">
        <h2>{props.title}</h2>
        <span className="faint">必須は {visible.filter((f) => req(f)).length} 項目</span>
      </div>
      {questions && (
        <div className="rq-form">
          {visible.map((f) => f.type === "section" ? (
            <div key={f.name} className="rq-section"><b>{labelOf(f)}</b>{hintOf(f) && <small>{hintOf(f)}</small>}</div>
          ) : (() => {
            const { q, sub } = questionOf(f, values);
            const blank = req(f) && !String(values[f.name] ?? "").trim();
            const Row = f.block ? "div" : "label";
            return (
              <Row key={f.name} className={`rq-row${blank ? " rq-miss" : ""}`}>
                <div className="rq-q"><span className="rq-n rq-n-blank" />
                  <span>{q}{req(f) && <em className="req"> 必須</em>}
                    {sub && <small>{sub}</small>}
                    {hintOf(f) && <small>{hintOf(f)}</small>}</span></div>
                <div className={`rq-a rq-ctl${f.type === "textarea" || f.block ? " rq-wide" : ""}`}>{control(f)}</div>
              </Row>
            );
          })())}
        </div>
      )}
      <div className="panel-bd">
        <div className="form-grid" hidden={questions}>
          {!questions && visible.map((f) => f.type === "section" ? (
            // 区切り。どこに何を入れるかが分かるよう、欄のまとまりごとに見出しと線を入れる。
            <div key={f.name} className="form-section">
              <b>{typeof f.label === "function" ? f.label(values) : f.label}</b>
              {(typeof f.hint === "function" ? f.hint(values) : f.hint) && (
                <small>{typeof f.hint === "function" ? f.hint(values) : f.hint}</small>
              )}
            </div>
          ) : (
            (() => { const Row = f.block ? "div" : "label"; return (
            <Row key={f.name} className={f.type === "textarea" || f.block ? "field wide" : "field"}>
              <span>
                {typeof f.label === "function" ? f.label(values) : f.label}
                {req(f) && <em className="req"> 必須</em>}
              </span>
              {control(f)}
              {(typeof f.hint === "function" ? f.hint(values) : f.hint) && (
                <small className="faint">
                  {typeof f.hint === "function" ? f.hint(values) : f.hint}
                </small>
              )}
            </Row>); })()
          ))}
        </div>

        {props.children}

        {error && (
          <div className="alert">
            {error.message}
            {error.conflict && props.retryOnConflict && (
              <button className="btn btn-sm" disabled={busy}
                onClick={() => submit(props.retryOnConflict!.extra)}>
                {props.retryOnConflict.label}
              </button>
            )}
          </div>
        )}

        <div className="row">
          <button className="btn primary" disabled={busy || missing.length > 0 || (props.blockers?.length ?? 0) > 0}
            onClick={() => submit()}>
            {busy ? "登録中…" : props.submitLabel ?? "登録する"}
          </button>
          <button className="btn" onClick={props.onCancel} disabled={busy}>やめる</button>
          {missing.length > 0 && (
            <span className="faint">
              {missing.map((f) => (typeof f.label === "function" ? f.label(values) : f.label)).join("・")}
              {" が未入力です"}
            </span>
          )}
          {missing.length === 0 && (props.blockers?.length ?? 0) > 0 && (
            <span className="tag warn">あと：{props.blockers!.join("・")}</span>
          )}
        </div>
      </div>
    </div>
  );
}

/** 空文字を落として API へ渡す。「未入力」と「空にする」を取り違えないため。 */
export const text = (v: string | undefined) => {
  const s = String(v ?? "").trim();
  return s ? s : undefined;
};
export const int = (v: string | undefined) => {
  const s = String(v ?? "").trim();
  return s ? Number(s) : undefined;
};
export const flag = (v: string | undefined) => (v === "1" ? true : undefined);
