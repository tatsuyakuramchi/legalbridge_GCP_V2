// 約款（部品テンプレート）を登録する SQL を、templates/ の本文から組み立てる。
//   node infra/v3/tools/make-terms-sql.mjs
// 本文を直したら流し直す（SQL を手で直さない）。
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const TARGETS = [
  {
    no: "225", key: "terms_spot_2026_r2", label: "業務委託約款（スポット契約用・第2版）",
    body: "templates/terms_spot_2026_r2.html", out: "225_terms_spot_2026_r2.sql",
    versionComment: "約款第2版（取適法・フリーランス法対応、署名で成立、全15条）",
    title: "業務委託約款（スポット契約用）第2版を部品 terms_spot_2026_r2 として登録する",
    intro: `--   本文：infra/v3/templates/terms_spot_2026_r2.html（第1版からの変更点と理由は docs/terms-spot-2026-r2.md）。
--   第1版（terms_spot_2026）は書き換えない。部品は描画のときの現行版が差し込まれるので、
--   同じキーの新しい版にすると、r6 までの発注書と、決定済みの発注書を描き直したときにも第2版が付いてしまう
--   （第2版は「署名で成立」「着手による承諾なし」を前提にしていて、r6 の本文と合わない）。
--   そこでキーを分け、発注書 r7（223）だけが {{> terms_spot_2026_r2}} を差し込む。
--
--   順番：この 225 → 223（発注書 r7）。223 は部品が無ければ止まる。`
  }
];

const build = (t) => {
  const html = readFileSync(join(root, t.body), "utf8").replace(/\s+$/, "");
  if (html.includes("$terms$")) throw new Error(`${t.body} に $terms$ が含まれています`);
  return `-- =====================================================================
-- ${t.no} ${t.title}
--
${t.intro}
--
--   何度流しても同じ（本文が同じなら何もしない）。
--   実行: psql -v ON_ERROR_STOP=1 -f infra/v3/${t.out}
--         docker compose run --rm ops sql /v3/${t.out}
--   戻すとき: UPDATE v3.document_templates SET current_version_id = <前の版id>
--            WHERE template_key = '${t.key}';（前の版id は NOTICE に出る）
--   （このファイルは infra/v3/tools/make-terms-sql.mjs が組み立てる）
-- =====================================================================

BEGIN;

DO $do$
DECLARE
  terms_html constant text := $terms$${html}
$terms$;
  partial_id bigint;
  partial_cur text;
  partial_from bigint;
  next_no int;
  new_id bigint;
BEGIN
  SELECT t.id, t.current_version_id, v.html_source INTO partial_id, partial_from, partial_cur
    FROM v3.document_templates t
    LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
   WHERE t.template_key = '${t.key}';
  IF partial_id IS NULL THEN
    INSERT INTO v3.document_templates (template_key, label, category, is_active)
    VALUES ('${t.key}', '${t.label}', 'partial', true)
    RETURNING id INTO partial_id;
  END IF;
  IF partial_cur IS DISTINCT FROM terms_html THEN
    SELECT COALESCE(max(version_no), 0) + 1 INTO next_no
      FROM v3.document_template_versions WHERE template_id = partial_id;
    INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
    VALUES (partial_id, next_no, terms_html, '[]'::jsonb, '${t.no}: ${t.versionComment}', 'sql:${t.no}')
    RETURNING id INTO new_id;
    UPDATE v3.document_templates SET current_version_id = new_id, category = 'partial', is_active = true
     WHERE id = partial_id;
    RAISE NOTICE '${t.no}: 約款 ${t.key} 前の版 id=% → 新しい版 id=%（版 %）', partial_from, new_id, next_no;
  ELSE
    RAISE NOTICE '${t.no}: 約款 ${t.key} は登録済み（本文も同じ）。何もしません';
  END IF;
END
$do$;

COMMIT;

-- 確かめ
SELECT t.template_key AS 部品, t.category AS 区分, v.version_no AS 版, length(v.html_source) AS 文字数,
       (strpos(v.html_source, '第15条') > 0) AS 全15条,
       (strpos(v.html_source, '生成AI') > 0) AS 生成AI条項
  FROM v3.document_templates t
  JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key IN ('terms_spot_2026', '${t.key}')
 ORDER BY 1;
`;
};

for (const t of TARGETS) {
  const sql = build(t);
  writeFileSync(join(root, t.out), sql);
  console.log(`infra/v3/${t.out} を書き出しました（${sql.split("\n").length} 行）`);
}
