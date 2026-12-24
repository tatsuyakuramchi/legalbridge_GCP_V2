-- =====================================================================
-- 発注台帳の版：訂正版（文書だけの訂正）が元の版と同じ版の番号を持てるようにする
--
--   発注書も文書だけの訂正版を作れるように戻した（2026-12-24。docs/v3-outsourcing-orders.md §4）。
--   台帳から出した版の訂正版は、決定のときに元の版の台帳・版の番号・写しを引き継ぐ（元の版は superseded）。
--   「同じ台帳に同じ版の番号は 1 つ」の索引（226）は無効の版だけを除いていたので、差し替え済みの元の版と
--   ぶつかって決定できなかった。差し替え済みの版も除く（生きている版は今までどおり 1 つだけ）。
--
--   何度流しても同じ結果（索引の定義が古いときだけ作り直す）。
-- =====================================================================
DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_indexes
              WHERE schemaname = 'v3' AND indexname = 'documents_order_revision_uq'
                AND indexdef NOT LIKE '%superseded%') THEN
    DROP INDEX v3.documents_order_revision_uq;
  END IF;
END
$do$;
CREATE UNIQUE INDEX IF NOT EXISTS documents_order_revision_uq
  ON v3.documents (order_id, revision_no)
  WHERE order_id IS NOT NULL AND status <> 'void' AND status <> 'superseded';
