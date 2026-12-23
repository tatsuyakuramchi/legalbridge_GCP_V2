import { DomainError } from "../core/errors.js";
import { resolveLegacyDbField, resolveLegacyVariable, templateAliasOf } from "./legacy-variables.js";
import { isFieldRequested, isRepLeftBlankForIndividual, isRepOfIndividual, type LegacyFieldMeta, type ShowWhenCondition } from "./legacy-fields.js";

/**
 * テンプレート変数の束縛。
 *
 * V2 は form_data の自由なキーが業務データの参照元だったため、相手先ひとつに
 * 10 種類のキー名が並立していた。V3 では **テンプレートが供給元を宣言する**。
 *   { "name": "VENDOR_NAME", "from": "agreement.counterparty.name" }
 * 条件・合意・当事者・作品から解決できないものだけを manual として手入力に回す。
 */
export interface TemplateVariable extends LegacyFieldMeta {
  name: string;
  label?: string;
  /** ドット記法のパス。"manual" は手入力。省略時は manual 扱い。 */
  from?: string;
  required?: boolean;
  /** 手入力の既定値。 */
  default?: unknown;
  /**
   * V1 の field_schema が持っていた供給元の宣言（"vendor.bank_name"）。
   * 移行でそのまま残っているので、from が無くてもこれで引ける。
   */
  dbField?: string;
  /** 項目の型。V1 の field_schema 由来。array は明細で、手入力には回さない。 */
  type?: string;
  /** 画面の区分（"I. 基本情報" など）。V1 の field_schema 由来。無ければ末尾の区分に入る。 */
  group?: string;
  helpText?: string;
  placeholder?: string;
  /** select の選択肢。 */
  options?: string[];
  /**
   * 名前による推測を使わない。
   *
   * 移行したひな形は供給元の宣言を持たないので、V1・V2 と同じ名前なら同じ値を
   * 入れる対応表で補っている。ところが名前が近いだけの項目まで当たってしまう
   * （条件書の「許諾者種別」に相手先の名前が入る、「監修者」に自社の担当者が
   * 入る）。供給元をこちらで決めている項目は、推測を切って空のままにする。
   */
  noGuess?: boolean;
  /**
   * 供給元（from）のある欄で、人の上書きを認める。
   *
   * 供給元のある欄は、手入力があっても記録の値が先（古い手入力で記録を隠さない）。ただ、紙の言い方を
   * その文書だけ変えたい欄がある（基本契約名の「◯年◯月◯日付」を、締結版の契約書の日付に合わせる）。
   * そういう欄だけ、画面で上書きした値を紙に出す。画面は、認めていない欄には「上書きする」を出さない。
   */
  overridable?: boolean;
}

/**
 * 画面に出す項目1つ。ひな形が要求する項目を、出どころ付きで並べる。
 *   computed  … 明細・合計・消費税。計算で決まる。手入力で上書きしない
 *   auto      … 条件・合意・相手先・案件から引いた。空なら手で補える
 *   suggested … 条件から組み立てた文案。そのまま出してもよいし、直してもよい
 *   manual    … ここから決まらない。人が入れる
 */
export interface FormField {
  name: string;
  label: string;
  group: string | null;
  type: string;
  required: boolean;
  source: "computed" | "auto" | "suggested" | "manual";
  /** いま入る値（自動・計算なら引いた値、手入力なら渡された値）。 */
  value: unknown;
  helpText: string | null;
  placeholder: string | null;
  options: string[] | null;
  readonly: boolean;
  /**
   * 自動の値を画面で上書きできるか。false は、記録（契約・条件明細・取引先）から引く欄で、
   * 上書きしても紙には記録の値が出る欄。画面は「上書きする」を出さない（「空にする」は使える）。
   */
  canOverride?: boolean;
}

export interface BindingResult {
  values: Record<string, unknown>;
  /** 必須なのに埋まらなかった変数。発行前の検査で使う。 */
  missing: Array<{ name: string; label: string }>;
  /** 供給元から解決した変数（手入力と区別して画面に出す）。 */
  derived: string[];
  /** 記録から引く欄（from）のうち、人が上書きしたもの。紙には上書きした値が出る。 */
  overridden?: string[];
  /** 画面に出す項目の一覧。区分と出どころ付き。人に見せない項目は入らない。 */
  fields: FormField[];
}

export function parseVariables(raw: unknown): TemplateVariable[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const record = entry as Record<string, unknown>;
    const name = String(record.name ?? "").trim();
    if (!name) return [];
    return [{
      name,
      label: record.label ? String(record.label) : undefined,
      from: record.from ? String(record.from) : undefined,
      // V1 の field_schema から来る宣言。読まないと全項目が手入力になる。
      dbField: record.dbField ? String(record.dbField) : undefined,
      type: record.type ? String(record.type) : undefined,
      group: record.group ? String(record.group) : undefined,
      helpText: record.helpText ? String(record.helpText) : undefined,
      placeholder: record.placeholder ? String(record.placeholder) : undefined,
      options: Array.isArray(record.options) ? record.options.map((o) => String(o)) : undefined,
      hidden: record.hidden === true,
      readonly: record.readonly === true,
      overridable: record.overridable === true,
      // 名前の対応表で当てずっぽうに埋めない欄（ひな形の項目の定義に書く）。
      noGuess: record.noGuess === true,
      showWhen: record.showWhen as ShowWhenCondition | ShowWhenCondition[] | undefined,
      required: record.required === true,
      default: record.default
    }];
  });
}

/** ドット記法の取り出し。配列は "conditions.0.name" のように添字で辿る。 */
export function pick(context: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((current, segment) => {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      const index = Number(segment);
      return Number.isInteger(index) ? current[index] : undefined;
    }
    if (typeof current === "object") return (current as Record<string, unknown>)[segment];
    return undefined;
  }, context);
}

const isEmpty = (value: unknown) =>
  value === null || value === undefined || (typeof value === "string" && value.trim() === "");

/**
 * 真偽の欄の値を真偽値にそろえる。
 *
 * V2 のひな形は真偽の欄の既定値を文字列の "false" で持っていた。文字列の
 * "false" は本文の {{#if}} で「あり」扱いになるので、発注書に発注者の署名欄
 * （SHOW_ORDER_SIGN_SECTION）まで刷られ、基本契約なし（HAS_BASE_CONTRACT）の
 * 約款が付かなかった。CSV や画面からは真偽値が来るが、既定値や手入力の文字列
 * が混ざっても紙が変わらないよう、焼き付ける前にここでそろえる。
 * 読めない文字列はそのまま返す（黙って落とさない）。
 */
export function coerceBoolean(value: unknown): unknown {
  if (typeof value === "boolean") return value;
  if (typeof value !== "string") return value;
  const text = value.trim();
  if (/^(true|yes|y|on|1|はい|あり|有|要|○|◯|◎)$/i.test(text)) return true;
  if (/^(false|no|n|off|0|いいえ|なし|無|不要|×|✕)$/i.test(text)) return false;
  return value;
}

export interface BindOptions {
  /** ひな形のキー。どの項目を人に入力させるかの判定に使う。 */
  templateKey?: string;
  /**
   * ひな形ごとの計算ブロック（明細・合計・消費税）。本文の表と合計は
   * 同じ計算から出さないとずれるので、これは手入力より優先する。
   */
  computed?: Record<string, unknown>;
  /**
   * 条件から組み立てた文案（許諾範囲など）。計算と違って手入力が勝つ。
   *
   * 長文の欄は、中身のほとんどが条件明細に既にある（独占性・地域・言語・
   * 対象製品）。それを人が打ち直すと、条件を直したときに文だけ古いまま残る。
   * 既定の文として先に入れておき、変わったことを書くときだけ人が直す。
   */
  suggested?: Record<string, unknown>;
}

/**
 * ひな形の宣言に無くても画面で直せるようにする項目（A-118）。検収書の件名は本文が {{PROJECT_TITLE}} を
 * 読んでいるのに宣言が無く、案件の件名が出るだけで上書きできなかった。宣言に同名があれば足さない。
 */
export function withImpliedVariables(templateKey: string, variables: TemplateVariable[],
                                     manual?: Record<string, unknown> | null): TemplateVariable[] {
  const implied: TemplateVariable[] = [];
  // 発注台帳から出す発注書：国内（purchase_order は台帳からしか作らない）と、台帳から出す海外向け（orders.intl。
  // 手入力に _orderLedger を持つ）。一括作成・文書作成の画面から作る海外発注書は、これまでどおり宣言のままにする。
  const ledgerOrder = templateKey === "purchase_order" || (templateKey === "intl_purchase_order" && manual?._orderLedger === true);
  if (/inspection_certificate|acceptance_certificate|delivery_note|service_completion/.test(templateKey)) {
    implied.push({ name: "PROJECT_TITLE", label: "件名", group: "I. 検収概要",
                   helpText: "空なら案件の件名（この文書に載っている作品に絞る）。検収書だけ別の件名にするならここで上書き" });
    // 頭書きの納品日・検収日（A-119）。明細の行から自動で入る。別の日にするならここで上書き。
    implied.push({ name: "DELIVERY_DATE", label: "納品日（頭書き）", type: "date", group: "I. 検収概要",
                   helpText: "自動は今回検収する行のいちばん遅い納品日。別の日を書くならここで上書き" });
    implied.push({ name: "INSPECTION_DATE", label: "検収日（頭書き）", type: "date", group: "I. 検収概要",
                   helpText: "自動は今回検収する行のいちばん遅い検収日（実績の検収日。無ければ納品日）。別の日を書くならここで上書き" });
  }
  // 発注書の件名・特約・備考。発注台帳（orders/service.ts）は台帳の件名と欄をこの名前の手入力で渡す。
  // 宣言の無い版だと手入力が束縛されず、件名が明細の品目名で出ていた（空なら今までどおり案件・条件から）。
  if (ledgerOrder) {
    implied.push({ name: "PROJECT_TITLE", label: "件名", group: "I. 発注概要",
                   helpText: "空なら案件の件名。発注台帳から出すときは台帳の件名が入る" });
    implied.push({ name: "SPECIAL_TERMS", label: "本件業務の特約", type: "textarea", group: "I. 発注概要" });
    implied.push({ name: "REMARKS", label: "備考", type: "textarea", group: "I. 発注概要" });
    // 受注者の担当（紙の受注者欄）。担当者マスタからは自動で入れない（legacy-variables）。台帳から手入力で渡す。
    implied.push({ name: "VENDOR_CONTACT_NAME", label: "受注者の担当者", group: "I. 発注概要" });
    implied.push({ name: "VENDOR_EMAIL", label: "受注者の担当者のメール", group: "I. 発注概要" });
    implied.push({ name: "VENDOR_CONTACT_PHONE", label: "受注者の担当者の電話", group: "I. 発注概要" });
  }
  // 計算書の支払予定日。自動は 実績に立つ支払の期日 → 納品日からの既定。入金から計算書は
  // 作者の支払条件から出した日をここに入れる（下書きにも入り、決定の支払はこの日になる）。
  if (/^royalty_statement/.test(templateKey)) {
    implied.push({ name: "PAYMENT_DATE", label: "支払予定日", type: "date", group: "支払",
                   helpText: "自動は実績に立っている支払の期日（無ければ納品日からの既定）。別の日にするならここで上書き" });
  }
  const names = new Set(variables.map((v) => v.name));
  // 発注書の受注者の担当者は、ひな形の宣言（from・dbField・既定）があっても手入力（台帳の値）だけにする。
  // 本番のひな形が記録から引く宣言を持っていると、受注者欄の「担当:」に当社の担当者が出ていた（2026-12-06、
  // ハーベストバレー宛ての発注書）。記録から引く欄は手入力より記録が勝つので、台帳に書いても直らなかった。
  const declared = ledgerOrder
    ? variables.map((v) => (PO_VENDOR_CONTACT.has(v.name)
      ? { ...v, from: undefined, dbField: undefined, default: undefined, noGuess: true } : v))
    : variables;
  return [...declared, ...implied.filter((v) => !names.has(v.name))];
}

const PO_VENDOR_CONTACT = new Set(["VENDOR_CONTACT_NAME", "VENDOR_EMAIL", "VENDOR_CONTACT_PHONE"]);

export function bindVariables(
  variables: TemplateVariable[],
  context: Record<string, unknown>,
  manualInputs: Record<string, unknown> = {},
  options: BindOptions = {}
): BindingResult {
  const values: Record<string, unknown> = {};
  const missing: BindingResult["missing"] = [];
  const derived: string[] = [];
  /** 記録から引く欄のうち、人が上書きしたもの（紙には上書きした値が出る）。 */
  const overridden: string[] = [];
  const fields: FormField[] = [];
  const blanked = blankedNames(manualInputs);
  const computed = options.computed ?? {};
  const suggested = options.suggested ?? {};
  const templateKey = options.templateKey ?? "";

  // 項目の出し分けはお互いの値を見る（showWhen・明細の有無）。
  // 判定用の一式をここで作る。__ 付きは判定にだけ使う内部の値。
  const decisionValues: Record<string, unknown> = {
    ...computed, ...manualInputs,
    __hasRoyalty: Boolean((context as Record<string, unknown>).royalty),
    __counterpartyKind:
      ((context as any).condition?.counterparty?.kind as string | undefined) ?? null,
    // 個人でも代理人などを代表者として登録してあるか（あれば代表者の欄を出す）。
    __counterpartyHasRep:
      String((context as any).condition?.counterparty?.representativeName ?? "").trim() !== ""
  };
  // 相手先が個人のときの代表者の欄。登録が無ければ本人の名前で埋めない（当事者欄に
  // 「氏名」と「代表者 氏名」が並ぶ）。宣言（dbField）で引く欄も同じ。必須にもしない。
  const repOfIndividual = (name: string) => isRepOfIndividual(name, decisionValues);

  // 画面に出す項目。明細（array）と隠し項目は出さない。
  const shown = (variable: TemplateVariable) =>
    variable.type !== "array" && variable.type !== "hidden"
    && isFieldRequested(templateKey, variable, decisionValues);
  const field = (
    variable: TemplateVariable, source: FormField["source"], value: unknown
  ): FormField => ({
    name: variable.name,
    label: variable.label ?? variable.name,
    group: variable.group ?? null,
    type: variable.type ?? "text",
    required: variable.required === true && !repOfIndividual(variable.name),
    source,
    value: value ?? null,
    helpText: variable.helpText ?? null,
    placeholder: variable.placeholder ?? null,
    options: variable.options ?? null,
    readonly: variable.readonly === true,
    // 記録から引いた値を、画面で上書きできるか。供給元（from）のある欄は、認めた欄だけ。
    // 供給元の無い欄（名前の対応表・dbField で引いた欄）は、これまでどおり手入力が先なので上書きできる。
    canOverride: !(source === "auto" && Boolean(variable.from) && variable.from !== "manual" && variable.overridable !== true)
  });

  for (const variable of variables) {
    const manual = manualInputs[variable.name];
    let value: unknown;
    let source: FormField["source"] = "manual";

    // 計算で決まる値が先。明細から出した合計を手入力で上書きさせない
    // （本文の表と合計がずれる）。
    const calculated = computed[variable.name];
    if (!isEmpty(calculated)) {
      values[variable.name] = calculated;
      derived.push(variable.name);
      if (shown(variable)) fields.push(field(variable, "computed", calculated));
      continue;
    }

    if (blanked.has(variable.name)) {
      // 人が「空にする」と決めた欄。自動の値があっても入れない（承諾日のように
      // 相手が手で書く欄）。空でも必須の未入力には数えない：空にすると決めたのは人。
      values[variable.name] = "";
      if (shown(variable)) fields.push(field(variable, "manual", ""));
      continue;
    }

    if (!variable.from || variable.from === "manual") {
      // 供給元の宣言が無い変数は、V1/V2 と同じ名前なら同じ値を入れる。
      // 移行したひな形には宣言が無いので、これが無いと全項目が手入力になる。
      // 手入力が先。人が直したものをデータで上書きしない。
      if (!isEmpty(manual)) {
        value = manual;
      } else {
        // dbField（V1 の宣言）→ 名前の対応表、の順に見る。宣言のほうが確か。
        const skipRep = isRepLeftBlankForIndividual(variable.name, decisionValues);
        const declared = variable.dbField && !skipRep
          ? resolveLegacyDbField(variable.dbField, context)
          : undefined;
        const legacy = skipRep ? undefined : isEmpty(declared)
          ? (variable.noGuess && !templateAliasOf(templateKey, variable.name)
              ? undefined : resolveLegacyVariable(variable.name, context, variable.label, templateKey))
          : declared;
        if (!isEmpty(legacy)) {
          value = legacy;
          source = "auto";
          derived.push(variable.name);
        } else if (!isEmpty(suggested[variable.name])) {
          value = suggested[variable.name];
          source = "suggested";
        } else {
          value = variable.default;
        }
      }
    } else {
      // 供給元（契約・条件明細・取引先の記録）から解決する。手入力があっても記録の値を先にする
      // （前の文書・前回の入力から運ばれた古い値で、記録を隠さないため）。記録が空のときだけ手入力で補える
      // （移行期の欠測を埋めるため）。
      // 例外：上書きを認めた欄（overridable。基本契約名など）は、人が画面で「上書きする」と入れた値を紙に出す。
      // 画面の欄は「自動」のまま返す（自動の値と「自動に戻す」を出し続けるため）。
      const resolved = pick(context, variable.from);
      if (variable.overridable && !isEmpty(resolved) && !isEmpty(manual) && String(manual).trim() !== String(resolved).trim()) {
        if (shown(variable)) fields.push(field(variable, "auto", resolved));
        values[variable.name] = variable.type === "boolean" ? coerceBoolean(manual) : manual;
        overridden.push(variable.name);
        continue;
      }
      if (!isEmpty(resolved)) {
        value = resolved;
        source = "auto";
        derived.push(variable.name);
      } else if (!isEmpty(manual)) {
        value = manual;
      } else if (!isEmpty(suggested[variable.name])) {
        value = suggested[variable.name];
        source = "suggested";
      } else {
        value = variable.default;
      }
    }

    if (shown(variable)) fields.push(field(variable, source, value));

    if (isEmpty(value)) {
      // 人に入力させない項目（計算で埋まる欄・使わない分岐の欄・隠し項目）は
      // 未入力として数えない。ここを見ていなかったので、検収書は入力しようの
      // ない項目まで必須として要求していた。
      if (variable.required && !repOfIndividual(variable.name) && isFieldRequested(templateKey, variable, decisionValues)) {
        missing.push({ name: variable.name, label: variable.label ?? variable.name });
      }
      continue;
    }
    values[variable.name] = variable.type === "boolean" ? coerceBoolean(value) : value;
  }

  return { values, missing, derived, fields, overridden };
}

/**
 * 手入力の中の「空にする」欄の名前。自動で埋まる欄を空のまま紙に出したいとき
 * （受注者が記入する承諾日など）に、画面がここへ名前を入れる。
 * 配列でも JSON 文字列でも受ける（手入力は文字列で運ばれることがある）。
 */
export const BLANK_INPUT_KEY = "__blank";
export function blankedNames(manualInputs: Record<string, unknown> | null | undefined): Set<string> {
  const raw = manualInputs?.[BLANK_INPUT_KEY];
  let list: unknown = raw;
  if (typeof raw === "string") {
    try { list = JSON.parse(raw); } catch { list = raw.split(/[,\n]/); }
  }
  return new Set(Array.isArray(list) ? list.map((x) => String(x ?? "").trim()).filter(Boolean) : []);
}

export function assertComplete(result: BindingResult): void {
  if (!result.missing.length) return;
  throw new DomainError(
    "VALIDATION",
    `必須項目が埋まっていません: ${result.missing.map((m) => m.label).join("、")}`,
    { missing: result.missing }
  );
}
