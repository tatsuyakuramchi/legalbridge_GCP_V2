-- =====================================================================
-- 発注台帳まわりの一体型 SQL（ローカル・psql 用）：225・223・224・226・227・228 ＋ 003 の権限の付け直し
--
--   このファイルは自動生成。直さないこと。直すのは元のファイルのほうで、そのあと
--     node infra/v3/tools/make-ledger-bundle-sql.mjs
--   で作り直す。元のファイルを \ir で順に読むだけなので、中身は元のファイルと同じ。
--
--   読む順（どれも何度流しても同じ結果）：
--     225 約款第2版の部品（terms_spot_2026_r2）… 223 より先
--     223 発注書 r7（本文が現行版と違えば新しい版として入れ直す）
--     224 計算書の充当／226 発注台帳／227 アプリの通知／228 メールの提出の候補（226 より後）／230 差し替え元
--     003 アプリのロールの権限の付け直し（新しい表に書込、台帳から削除を外す）
--   最後に確認の表が 1 つ出る（Cloud SQL Studio 版と同じ。11・12 はひな形）。
--
--   実行（003 の確認の値を付ける。付けないと何も当てずに止まる）：
--     docker compose run --rm ops sql /v3/229_order_ledger_bundle.sql confirm_v3_grants=GRANT_V3_RUNTIME
--     psql -v ON_ERROR_STOP=1 -v confirm_v3_grants=GRANT_V3_RUNTIME -f infra/v3/229_order_ledger_bundle.sql
--   Cloud SQL Studio では \ir が使えないので、229_order_ledger_bundle_studio.sql を使う。
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

-- 003 の確認の値が無ければ、何も当てる前に止める（途中まで当たって権限だけ古いまま、にしない）。
\if :{?confirm_v3_grants}
\else
  -- \quit は終了コードを返さないので、エラーで止める（ops・CI から止まったことが分かるように）。
  DO $stop$ BEGIN RAISE EXCEPTION '確認の値がありません。confirm_v3_grants=GRANT_V3_RUNTIME を付けて流してください（何も変えていません）'; END $stop$;
\endif

\echo '== 225_terms_spot_2026_r2.sql'
\ir 225_terms_spot_2026_r2.sql

\echo '== 223_po_layout_v3_r7.sql'
\ir 223_po_layout_v3_r7.sql

\echo '== 224_statement_fee_credit.sql'
\ir 224_statement_fee_credit.sql

\echo '== 226_order_ledger.sql'
\ir 226_order_ledger.sql

\echo '== 227_notifications.sql'
\ir 227_notifications.sql

\echo '== 228_order_mail_candidates.sql'
\ir 228_order_mail_candidates.sql

\echo '== 230_order_supersedes.sql'
\ir 230_order_supersedes.sql

\echo '== 003_grants.sql'
\ir 003_grants.sql

\echo '== 確認'
-- =====================================================================
-- 確認（1 本の表に全部出る）。「結果」がすべて OK なら揃っている
-- =====================================================================
SELECT * FROM (
  SELECT 1 AS n, '224 statements.fee_credit' AS 項目,
         CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'v3'
                            AND table_name = 'statements' AND column_name = 'fee_credit') THEN 'OK' ELSE '無い' END AS 結果
  UNION ALL
  SELECT 2, '226 documents の版の列（order_id・revision_no・revision_kind・order_snapshot）',
         CASE WHEN (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'v3' AND table_name = 'documents'
                     AND column_name IN ('order_id', 'revision_no', 'revision_kind', 'order_snapshot')) = 4 THEN 'OK' ELSE '足りない' END
  UNION ALL
  SELECT 3, '227 notifications のメールの下書きの列（mail・mail_sent_at・mail_sent_by）',
         CASE WHEN (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'v3' AND table_name = 'notifications'
                     AND column_name IN ('mail', 'mail_sent_at', 'mail_sent_by')) = 3 THEN 'OK' ELSE '足りない' END
  UNION ALL
  SELECT 3 + row_number() OVER (ORDER BY t.name), '表 ' || t.name || '（書込' || CASE WHEN t.del THEN '・削除' ELSE '、削除なし' END || '）',
         CASE WHEN to_regclass('v3.' || t.name) IS NULL THEN '表が無い'
              WHEN NOT has_table_privilege('legalbridge_v3_runtime', 'v3.' || t.name, 'INSERT') THEN '書込の権限が無い（003 が当たっていない）'
              WHEN has_table_privilege('legalbridge_v3_runtime', 'v3.' || t.name, 'DELETE') <> t.del
                THEN CASE WHEN t.del THEN '削除の権限が無い' ELSE '削除の権限が付いている（003 が当たっていない）' END
              ELSE 'OK' END
    FROM (VALUES ('orders', false), ('order_lines', true), ('order_fields', false), ('order_events', false),
                 ('notifications', true), ('notification_reads', true), ('order_mail_candidates', false)) AS t(name, del)
  UNION ALL
  SELECT 10.5, '230 orders.supersedes_document_id・kind（差し替え元・外部ディレクター）',
         CASE WHEN (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'v3'
                     AND table_name = 'orders' AND column_name IN ('supersedes_document_id', 'kind')) = 2 THEN 'OK' ELSE '足りない' END
  UNION ALL
  SELECT 11, '225 約款第2版の部品（terms_spot_2026_r2）',
         CASE WHEN EXISTS (SELECT 1 FROM v3.document_templates WHERE template_key = 'terms_spot_2026_r2' AND current_version_id IS NOT NULL)
              THEN 'OK' ELSE '無い（225 を流す）' END
  UNION ALL
  SELECT 12, '223 発注書 r7（発注全体の事項・連絡の方法まで）',
         CASE WHEN EXISTS (SELECT 1 FROM v3.document_templates t JOIN v3.document_template_versions v ON v.id = t.current_version_id
                            WHERE t.template_key = 'purchase_order' AND strpos(v.html_source, 'data-layout="po-v3-2026-12r7"') > 0
                              AND strpos(v.html_source, 'po7.overall') > 0 AND strpos(v.html_source, 'po7.mail_rule') > 0)
              THEN 'OK' ELSE '古い（223 を流し直す）' END
  UNION ALL
  SELECT 20, '想定外の権限（v3 以外・TRUNCATE・ひな形の書込・監査の書換）',
         CASE WHEN EXISTS (SELECT 1 FROM information_schema.role_table_grants
                            WHERE grantee = 'legalbridge_v3_runtime'
                              AND (table_schema <> 'v3' OR privilege_type = 'TRUNCATE'
                                   OR (table_name IN ('document_templates', 'document_template_versions') AND privilege_type <> 'SELECT')
                                   OR (table_name = 'audit_events' AND privilege_type IN ('UPDATE', 'DELETE'))))
              THEN '有る（003 の確認の表で中身を見る）' ELSE 'OK（無い）' END
) AS checks
ORDER BY n;
