-- =====================================================================
-- 契約の番号を付け直す（前の番号は旧番号として残し、検索に当たるようにする）
--
--   すること：old の契約の番号を new にする。前の番号は former_nos（旧番号）へ移す。
--             その下の個別契約・解除合意で「old-Snn／old-Tnn」の形のものは、頭を new に替える（前の番号は同じく旧番号へ）。
--   しないこと：発行済みの紙（PDF）の中の番号・文書に控えた番号・条件・期間・支払。
--   先に 288_agreement_former_nos.sql を流しておく。
--
--   ★ 使い方（ファイルは書き換えない。既定はお試しで、何も書き込まない）
--     お試し： docker compose run --rm ops sql /v3/diag/renumber-agreement.sql old=いまの番号 new=新しい番号
--     書き込む：上に write=1 を足す
--     本番（Cloud Shell）：psql -v old=… -v new=… [-v write=1] -f infra/v3/diag/renumber-agreement.sql
--   何を new にするかは diag/agreement-number-check.sql の「直す案」。
-- =====================================================================
\set ON_ERROR_STOP on
\pset pager off
\if :{?write}
\else
\set write 0
\endif
SET search_path = v3, public;
SELECT set_config('fix.old', :'old', false) AS いまの番号, set_config('fix.new', :'new', false) AS 新しい番号;

BEGIN;
DO $fix$
DECLARE
  v_old text := btrim(current_setting('fix.old'));
  v_new text := btrim(current_setting('fix.new'));
  v_id  bigint;
BEGIN
  IF v_old = '' OR v_new = '' OR v_old = v_new THEN RAISE EXCEPTION 'old と new を渡してください（違う番号で）'; END IF;
  SELECT id INTO v_id FROM agreements WHERE agreement_no = v_old;
  IF v_id IS NULL THEN RAISE EXCEPTION '契約 % が見つかりません', v_old; END IF;
  IF EXISTS (SELECT 1 FROM agreements WHERE agreement_no = v_new OR agreement_no LIKE replace(replace(v_new, '\', '\\'), '_', '\_') || '-_%') THEN
    RAISE EXCEPTION '番号 % は、もう使われています（その下の番号を含む）', v_new;
  END IF;
  CREATE TEMP TABLE renumbered ON COMMIT DROP AS
    SELECT a.id, a.agreement_no AS old_no,
           CASE WHEN a.id = v_id THEN v_new ELSE v_new || substr(a.agreement_no, length(v_old) + 1) END AS new_no
      FROM agreements a
     WHERE a.id = v_id
        OR (a.parent_id = v_id AND left(a.agreement_no, length(v_old) + 1) = v_old || '-'
            AND substr(a.agreement_no, length(v_old) + 2) ~ '^[ST][0-9]+$');
  UPDATE agreements a
     SET agreement_no = r.new_no,
         former_nos = CASE WHEN r.old_no = ANY(a.former_nos) THEN a.former_nos ELSE a.former_nos || r.old_no END,
         updated_at = now()
    FROM renumbered r WHERE a.id = r.id;
  INSERT INTO audit_events (actor, action, target_type, target_id, detail)
  SELECT 'sql:renumber-agreement', 'agreement.renumber', 'agreement', r.id,
         jsonb_build_object('mode', 'sql_fix', 'from', r.old_no, 'to', r.new_no, 'reason', '番号を、いまの決まりに合わせて付け直す')
    FROM renumbered r;
END
$fix$;

SELECT a.id, r.old_no AS 前の番号, a.agreement_no AS 新しい番号, a.former_nos AS 旧番号, left(a.title, 34) AS 件名
  FROM renumbered r JOIN agreements a ON a.id = r.id ORDER BY a.agreement_no;

\if :write
COMMIT;
\echo '書き込みました。'
\else
ROLLBACK;
\echo 'お試しです。何も書き込んでいません。書き込むには write=1 を足してください。'
\endif
