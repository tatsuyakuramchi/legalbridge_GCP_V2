-- =====================================================================
-- 許諾先・販売先（OUT）の条件に利用区分を入れる（お試しが既定）
--
--   利用区分が空の OUT 条件は、作品の「権利とお金の流れ」にも、入金から作者への払いの計算にも乗らない。
--   例：CL-2026-00733（のびのびTRPG ソード → Don't Panic Games SAS）。ほかの作品の同じ相手との OUT は「再許諾」。
--
--   対象：条件番号 cond の条件（OUT・利用区分が空・有効／予定）と、その改訂の系列の版（無効を除く）。
--   すること：利用区分を usage にする（既定 sublicense＝再許諾。oem＝自社製造・他社販売）。
--   しないこと：料率・期間・入金・支払・実績。
--
--   ★ 使い方（ファイルは書き換えない）
--     本番（Cloud Shell の psql。リポジトリの最上位で）：
--       お試し： psql -f infra/v3/diag/fix-out-usage.sql
--       書き込む：psql -v write=1 -f infra/v3/diag/fix-out-usage.sql
--     ローカル（infra\local）：docker compose run --rm ops sql /v3/diag/fix-out-usage.sql [write=1]
--     別の条件なら cond=CL-…（既定 CL-2026-00733）、usage=sublicense|oem。何度流しても同じ（2 回目以降は 0 件）。
-- =====================================================================

\pset pager off
\if :{?cond}
\else
  \set cond 'CL-2026-00733'
\endif
\if :{?usage}
\else
  \set usage 'sublicense'
\endif
\if :{?write}
\else
  \set write 0
\endif
SELECT set_config('fix.cond', :'cond', false) AS 条件, set_config('fix.usage', :'usage', false) AS 利用区分,
       set_config('fix.write', :'write', false) AS 書き込む;

DO $fix$
DECLARE
  dry     boolean := current_setting('fix.write') NOT IN ('1', 'true', 'yes');
  v_cond  text := btrim(current_setting('fix.cond'));
  v_usage text := btrim(current_setting('fix.usage'));
  v_id    bigint;
  v_dir   text;
  v_cur   text;
  n       int;
  listing text;
BEGIN
  IF v_usage NOT IN ('sublicense', 'oem') THEN
    RAISE EXCEPTION 'usage は sublicense（再許諾）か oem（自社製造・他社販売）にしてください（%）', v_usage;
  END IF;
  SELECT id, direction, usage_type INTO v_id, v_dir, v_cur FROM v3.conditions WHERE condition_no = v_cond;
  IF v_id IS NULL THEN RAISE EXCEPTION '条件 % が見つかりません', v_cond; END IF;
  IF v_dir <> 'out' THEN RAISE EXCEPTION '条件 % は OUT ではありません（%）', v_cond, v_dir; END IF;

  SELECT string_agg(format('  %s　%s（%s）', COALESCE(c.condition_no, '#' || c.id::text), left(c.name, 40), c.status), E'\n' ORDER BY c.id)
    INTO listing
    FROM v3.conditions c, v3.conditions me
   WHERE me.id = v_id AND COALESCE(c.series_id, c.id) = COALESCE(me.series_id, me.id)
     AND c.status <> 'void' AND c.usage_type IS NULL;

  UPDATE v3.conditions c SET usage_type = v_usage, updated_at = now()
    FROM v3.conditions me
   WHERE me.id = v_id AND COALESCE(c.series_id, c.id) = COALESCE(me.series_id, me.id)
     AND c.status <> 'void' AND c.usage_type IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;

  IF NOT dry AND n > 0 THEN
    INSERT INTO v3.audit_events (actor, action, target_type, target_id, detail)
    VALUES ('sql:fix-out-usage', 'condition.field', 'condition', v_id,
            jsonb_build_object('mode', 'sql_fix', 'field', 'usage_type', 'from', NULL, 'to', v_usage,
                               'reason', '利用区分が空の OUT 条件に利用区分を入れる'));
  END IF;

  listing := format(E'条件 %s の系列で利用区分を %s にした版：%s\n%s', v_cond, v_usage, n, COALESCE(listing, '  （直すものはありません）'));
  IF dry THEN
    RAISE EXCEPTION USING MESSAGE = E'お試し：書き込みは取り消しました（write=1 を付けると書き込みます）。\n' || listing;
  END IF;
  RAISE WARNING E'書き込みました。\n%', listing;
END
$fix$;
