import React from "react";
import type { NavTarget } from "./nav.js";

export type HomeRole = "admin" | "legal" | "requester" | undefined;
export interface HomeLink {
  label: string;
  description: string;
  to: NavTarget;
}

export const PRIMARY_LINKS: HomeLink[] = [
  // 4 つの台帳（docs/v4-ui-structure.md）。並びは左のメニューと同じ。
  { label: "取引先", description: "相手先・担当者・その相手との契約と発注", to: { view: "parties" } },
  { label: "契約・文書", description: "契約と、その下の書面（作る・送る・締結）", to: { view: "agreements" } },
  { label: "作品", description: "作品・権利・許諾の条件と払い方", to: { view: "works" } },
  { label: "発注", description: "業務委託・明細と払い方・納品・検収", to: { view: "orders" } },
];

export const WORKFLOW_LINKS: HomeLink[] = [
  { label: "権利処理マッピング", description: "作品横断の許諾地域・言語", to: { view: "rights-overview" } },
  { label: "支払・締め", description: "締め・精算・支払文書・残高", to: { view: "closing" } },
  { label: "文書作成", description: "作業テーブル・文書の作成と発行", to: { view: "workbench" } },
  { label: "期限・点検", description: "期日・データ品質・監査", to: { view: "ops", sub: "deadlines" } },
];

export function dataLinks(role: HomeRole): HomeLink[] {
  // Existing import/export endpoints remain authoritative; settings is admin-only.
  if (role !== "admin" && role !== "legal") return [];
  const links: HomeLink[] = [
    { label: "一括登録・更新", description: "CSV の取込・試算・反映", to: { view: "ops", sub: "imports" } },
    { label: "エクスポート", description: "経理提出・台帳の書出し", to: { view: "ops", sub: "exports" } },
    { label: "外部連携", description: "送信・Drive の接続状況", to: { view: "ops", sub: "integrations" } },
  ];
  if (role === "admin") links.push({ label: "GAS 連携設定", description: "GAS 台帳の取込・マスタの書出し", to: { view: "ops", sub: "settings" } });
  return links;
}

/** Only navigation; do not load additional data, change a record, or send a document from home. */
export function HomeLaunchpad({ onNavigate, role, children }: {
  onNavigate: (to: NavTarget) => void; role: HomeRole; children?: React.ReactNode;
}) {
  const data = dataLinks(role);
  const cards = (links: HomeLink[]) => links.map((link) => (
    <button type="button" key={link.label} className="home-link" onClick={() => onNavigate(link.to)}>
      <span className="home-link-body">
        <strong>{link.label}</strong>
        <span>{link.description}</span>
      </span>
      <span className="home-link-arrow" aria-hidden="true">→</span>
    </button>
  ));
  return (
    <div className="home-launchpad">
      <section aria-labelledby="home-primary-title">
        <h2 id="home-primary-title">台帳</h2>
        <div className="home-primary-grid">{cards(PRIMARY_LINKS)}</div>
      </section>
      {children}
      <section aria-labelledby="home-workflow-title">
        <h2 id="home-workflow-title">横断業務</h2>
        <div className="home-workflow-grid">{cards(WORKFLOW_LINKS)}</div>
      </section>
      {data.length > 0 && (
        <section aria-labelledby="home-data-title">
          <h2 id="home-data-title">データ連携</h2>
          <div className="home-data-grid">{cards(data)}</div>
        </section>
      )}
    </div>
  );
}
