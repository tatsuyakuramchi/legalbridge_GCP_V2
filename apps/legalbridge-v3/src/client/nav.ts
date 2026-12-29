/**
 * 左のメニュー（docs/v4-ui-structure.md）。4 つの台帳（取引先・契約と文書・作品・発注）を真ん中に置く。
 *
 *   今日     … ホーム／受付箱／進行中の案件（依頼から完了まで追う。中身は台帳で進める）
 *   台帳     … 取引先／契約・文書／作品／発注（中身の正本。条件を直すのは作品と発注）
 *   横断     … 支払・締め（月ごとに台帳をまたぐ）／点検・監視
 *   （下）   … 設定・連携
 *
 * 項目は「どの台帳か」で分ける。1 件か何件もかでは分けない（何件もまとめるやり方は、その台帳の項目のタブ）。
 * メニューの 1 項目（hub）は、今ある画面（view。運用の画面はタブ sub まで）を 1 つ以上タブで束ねる。
 * 画面と URL はそのまま使うので、ほかの画面からの飛び先（setView）も古いブックマークも変わらない。
 * どの項目を光らせるかは、いま開いている画面から決める（同じ画面が 2 つの項目にあれば、sub まで当たる方、
 * 次に最後に押した方）。
 */

export type NavView = "home" | "desk" | "intake" | "matters" | "workbench" | "paydocs" | "deals" | "agreements"
  | "agreement-map" | "conditions" | "works" | "rights-overview" | "parties" | "documents" | "ringi" | "rpt" | "closing" | "money" | "drift"
  | "flows" | "ops" | "condition-check" | "orders";

/**
 * 開く先。運用（ops）はタブ（sub）まで指す。取引開始作業（workbench）の sub は一括のモード
 * （orders＝発注書を CSV で／settled＝検収済みを遡って）で、作業テーブルを一括で開く。
 */
export interface NavTarget { view: NavView; sub?: string }
export interface NavTab {
  label: string; to: NavTarget; adminOnly?: boolean;
  /** タブの並びの小見出し。前のタブと違うときだけ出す。 */
  group?: string;
  /** 運用の画面の見出しの下に出す一言（運用の見出しの代わり）。 */
  hint?: string;
}
export interface NavHub {
  key: string; label: string;
  /** 押したときに開くのは先頭のタブ。 */
  tabs: NavTab[];
  /** 画面の上に出す一言（タブに hint が無いときの既定）。 */
  hint?: string;
}
export interface NavSection { section: string | null; hubs: NavHub[] }

const ops = (sub: string) => ({ view: "ops" as const, sub });

export const NAV: NavSection[] = [
  { section: "今日", hubs: [
    // 業務マップと今日やること。
    { key: "home", label: "ホーム", tabs: [
      { label: "業務マップ", to: { view: "home" } }
    ] },
    // 法務への依頼の振り分け。
    { key: "intake", label: "受付箱", tabs: [
      { label: "受付箱", to: { view: "intake" } }
    ] },
    // 依頼から完了まで追う一覧（docs/v3-matter-task-unification.md）。台帳ではなく流れ。中身は台帳で進める。
    { key: "matters", label: "進行中の案件", hint: "依頼から完了まで追う一覧。中身は台帳で進める", tabs: [
      // 軽微な案件（旧デイリータスク）の作業も、案件の詳細の「作業」タブで進める。
      { label: "案件", to: { view: "matters" } },
      { label: "フロー監視", to: { view: "flows" } }
    ] }
  ] },
  { section: "台帳", hubs: [
    { key: "parties", label: "取引先", hint: "相手先と、その相手との契約・発注", tabs: [
      { label: "取引先", to: { view: "parties" } },
      // 取引先のツリー（基本契約・単体契約と工程表）。
      { label: "取引先ごと", to: { view: "desk" } },
      // 取引先ごとの基本契約の木。画面によって基本契約の見え方が違う原因（ずれ）を直す。
      { label: "取引先⇔基本契約", to: { view: "agreement-map" } }
    ] },
    // 契約と、その下の書面。文書を作る・送るのもここ。
    { key: "agreements", label: "契約・文書", hint: "契約と、その下の書面（作る・送る・締結）", tabs: [
      { label: "契約", to: { view: "agreements" } },
      { label: "文書の一覧", to: { view: "documents" } },
      // 文書を作る・登録する・繋ぐのはこの 1 枚だけ（作業テーブル）。
      { label: "文書を作る", to: { view: "workbench" } },
      { label: "まとめて作る", to: ops("contracts"), hint: "契約の無い相手先の契約書を何通もまとめて起こす" },
      // 作品 × 契約書を結ぶ人（相手先・共著者）ごとに、条件書・契約書が締結まで進んだかを見る（client/WorkContractCheck.tsx）。
      { label: "作品ごとの契約", to: ops("work-contracts"), hint: "作品ごとに、相手先と共著者 1 人ずつの 契約書 → 計算書・検収書 → 支払 を確かめ、無ければ作る" },
      { label: "まとめて送る", to: ops("sending"), hint: "文書を何通もまとめて送る" },
      // 稟議（R-）と取締役会決議（B-）。文書・契約に繋いで /法務検索 で引ける。
      { label: "稟議", to: { view: "ringi" } }
    ] },
    { key: "works", label: "作品", hint: "作品ごとの権利・条件・許諾料", tabs: [
      { label: "作品台帳", to: { view: "works" } },
      { label: "権利処理マッピング", to: { view: "rights-overview" } }
    ] },
    // 仕様を固めながら進める業務委託の発注（docs/v3-outsourcing-orders.md）。欄と未定事項を積み、いつでも発行する。
    { key: "orders", label: "発注", hint: "業務委託の発注と発注書の版", tabs: [
      { label: "発注台帳", to: { view: "orders" } },
      { label: "発注書を CSV で", to: { view: "workbench", sub: "orders" } }
    ] }
  ] },
  { section: "横断", hubs: [
    { key: "money", label: "支払・締め", hint: "締め・支払文書・入金・残高", tabs: [
      // 入金・報告・製造から、計算書・検収書を出して払うまで（A-074 の支払文書を中心に）。
      { label: "今月の締め", to: { view: "closing" } },
      { label: "支払文書", to: { view: "paydocs" } },
      { label: "入金", to: { view: "deals" } },
      { label: "支払・残高", to: { view: "money" } },
      { label: "過去分を入れる", to: { view: "workbench", sub: "settled" } },
      { label: "書き出す", to: ops("exports"), hint: "会計へ渡す・一覧を CSV で書き出す（取り込みはしない）" }
    ] },
    { key: "audit", label: "点検・監視", tabs: [
      { label: "横断点検", to: ops("overview"), hint: "期限・権利・金額・データ品質・監査記録を横断確認" },
      { label: "期限", to: ops("deadlines"), hint: "取適法・債権・契約チェック・作品運用と、近づく期限" },
      { label: "データ品質", to: ops("quality"),
        hint: "データの不整合と、条件を直したあとに取り残された金額・日付" },
      // 条件を台帳をまたいで探す。直すのは作品と発注（docs/v4-conditions-and-triggers.md §2）。
      { label: "条件を探す", to: { view: "conditions" } },
      // 重複・決済の型が空・根拠の文書なし・作者に届かない許諾（server/conditions/check-service.ts）。
      { label: "条件の点検", to: { view: "condition-check" } },
      { label: "金額の取り残し", to: { view: "drift" } },
      // 取引が会社法の利益相反・会計の関連当事者に当たるかの判定と、取締役会の議案。
      { label: "関連当事者", to: { view: "rpt" } },
      { label: "監査レポート", to: ops("audit-report"), hint: "監査記録は追記専用の 1 本。送付も無効化も同じ形で残る" },
      { label: "監査記録", to: ops("audit"), hint: "監査記録は追記専用の 1 本。送付も無効化も同じ形で残る" },
      { label: "送信照合", to: ops("outbox"), hint: "送信中・結果不明の外部送信を照合し、二重送信を防ぐ" }
    ] }
  ] },
  { section: null, hubs: [
    { key: "settings", label: "設定・連携", tabs: [
      // 出せる文書のひな形の一覧とサンプル PDF（client/TemplateCatalog.tsx）。
      { label: "ひな形", to: ops("templates"), hint: "このシステムから出せる文書のひな形の一覧と、ひな形ごとのサンプル PDF" },
      { label: "まとめて登録・更新", to: ops("imports"),
        hint: "取引先・作品・契約・条件明細を CSV で入れる・直す。取り込む前に試して、結果を確かめてから反映します" },
      { label: "一括修正", to: ops("fixes"),
        hint: "契約期間の既定・通知先・計算書の統合・支払日などをまとめて直す。過去の取引をさかのぼって入れる" },
      { label: "片づけ", to: ops("leftovers"), hint: "会社情報・メール文面・定型文・計算書の表示・外部連携・片づけ" },
      { label: "定型文", to: ops("snippets"), hint: "会社情報・メール文面・定型文・計算書の表示・外部連携・片づけ" },
      { label: "計算書の表示", to: ops("statement-models"), hint: "会社情報・メール文面・定型文・計算書の表示・外部連携・片づけ" },
      { label: "外部連携", to: ops("integrations"), hint: "会社情報・メール文面・定型文・計算書の表示・外部連携・片づけ" },
      { label: "設定", to: ops("settings"), adminOnly: true, hint: "会社情報・メール文面・定型文・計算書の表示・外部連携・片づけ" }
    ] }
  ] }
];

export const ALL_HUBS: NavHub[] = NAV.flatMap((s) => s.hubs);

/** メニューから開ける画面すべて（URL から来た画面を受けるかどうか）。 */
export const NAV_VIEWS: Set<string> = new Set(ALL_HUBS.flatMap((h) => h.tabs.map((t) => t.to.view)));

/**
 * その画面がこのタブか。運用はタブまで見る（タブ未指定の運用はデータ品質）。ほかの画面は、
 * タブが sub を指していれば sub まで、指していなければ画面だけで当てる。
 * 返す値：0＝当たらない、1＝画面だけ当たる、2＝sub まで当たる（光らせる項目はこちらを先に選ぶ）。
 */
export function tabMatches(tab: NavTab, view: string, sub?: string | null): 0 | 1 | 2 {
  if (tab.to.view !== view) return 0;
  if (view === "ops") return (tab.to.sub ?? "quality") === (sub || "quality") ? 2 : 0;
  if (tab.to.sub) return tab.to.sub === sub ? 2 : 0;
  return 1;
}

/** 管理者だけのタブを除いたタブ。 */
export const visibleTabs = (hub: NavHub, admin: boolean): NavTab[] => hub.tabs.filter((t) => admin || !t.adminOnly);

/**
 * いま光らせるメニュー項目。最後に押した項目がこの画面を持っていればそれ、無ければ先に並ぶ項目。
 * どこにも無い画面（メニューの外）は null。
 */
export function activeHub(view: string, sub: string | null | undefined, lastHubKey: string | null): NavHub | null {
  const score = (h: NavHub) => Math.max(0, ...h.tabs.map((t) => tabMatches(t, view, sub)));
  const last = lastHubKey ? ALL_HUBS.find((h) => h.key === lastHubKey) : undefined;
  // sub まで当たる項目が先（「発注書を CSV で」を開いたら、文書ではなく発注台帳を光らせる）。
  if (last && score(last) === 2) return last;
  const exact = ALL_HUBS.find((h) => score(h) === 2);
  if (exact) return exact;
  if (last && score(last) === 1) return last;
  return ALL_HUBS.find((h) => score(h) === 1) ?? null;
}

/** 光らせる項目の中で、いま開いているタブ。 */
export function activeTab(hub: NavHub, view: string, sub?: string | null): NavTab | null {
  return hub.tabs.find((t) => tabMatches(t, view, sub) === 2) ?? hub.tabs.find((t) => tabMatches(t, view, sub) === 1) ?? null;
}
