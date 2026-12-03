-- =====================================================================
-- 電子の条件明細の集計期間・支払時期を年 4 回にそろえる（お試しが既定）
--
--   対象：下の表の電子の条件明細（25 本）。
--   見本：CL-2026-01043（年 4 回）。見本の「支払条件」「決済の型」「周期」を、違う条件にそのまま写す。
--         年 1 回の既定（毎年7月1日〜翌年6月30日・10月末日）で作られた条件を、見本と同じ年 4 回にする。
--   止めるもの：見本が無い・電子でない・年 4 回でない／対象の番号が見つからない・電子でない。
--   しないこと：料率・期間・実績・計算書・支払・決定済みの文書。作った計算書は作り直さない（一覧に出すだけ）。
--   監査記録は sql:align-digital-quarter。
--
--   ★ 使い方（リポジトリの最上位で）
--     お試し： psql -f infra/v3/diag/align-digital-quarter.sql
--     書き込む：psql -v write=1 -f infra/v3/diag/align-digital-quarter.sql
--     見本を変えるとき：-v ref=CL-2026-01046 を足す
--     何度流しても同じ（2 回目以降は「直すところ 0 本」）。
-- =====================================================================

\pset pager off
\if :{?write}
\else
  \set write 0
\endif
\if :{?ref}
\else
  \set ref CL-2026-01043
\endif
SELECT set_config('fix.write', :'write', false) AS 書き込む, set_config('fix.ref', :'ref', false) AS 見本;

DO $fix$
DECLARE
  dry     boolean := current_setting('fix.write') NOT IN ('1', 'true', 'yes');
  v_ref   text := current_setting('fix.ref');
  ref     record;
  c       record;
  v_no    text;
  v_lines int;
  changed int := 0;
  plan    text := '';
  targets text[] := ARRAY[
    'CL-2026-01043','CL-2026-01046','CL-2026-01050','CL-2026-01054','CL-2026-01057','CL-2026-01061',
    'CL-2026-01065','CL-2026-01068','CL-2026-01071','CL-2026-01074','CL-2026-01077','CL-2026-01080',
    'CL-2026-01083','CL-2026-01086','CL-2026-01089','CL-2026-01092','CL-2026-01096','CL-2026-01098',
    'CL-2026-01101','CL-2026-01104','CL-2026-01146','CL-2026-01169','CL-2026-01170','CL-2026-01171',
    'CL-2026-01172'];
BEGIN
  -- 見本。
  SELECT id, condition_no, usage_type, payment_terms, settlement_mode, settlement_cycle INTO ref
    FROM v3.conditions WHERE condition_no = v_ref;
  IF NOT FOUND THEN RAISE EXCEPTION '見本 % が見つかりません', v_ref; END IF;
  IF ref.usage_type IS DISTINCT FROM 'pub_digital' THEN
    RAISE EXCEPTION '見本 % は電子の条件ではありません（%）', v_ref, ref.usage_type;
  END IF;
  IF ref.settlement_cycle IS DISTINCT FROM 'quarter' OR ref.payment_terms NOT LIKE '%を集計期間とし%' THEN
    RAISE EXCEPTION '見本 % は年 4 回ではありません（周期 %／支払条件 %）', v_ref, ref.settlement_cycle, ref.payment_terms;
  END IF;

  -- 対象がそろっているか。
  FOREACH v_no IN ARRAY targets LOOP
    IF NOT EXISTS (SELECT 1 FROM v3.conditions WHERE condition_no = v_no) THEN
      RAISE EXCEPTION '条件 % が見つかりません。止めます', v_no;
    END IF;
    IF EXISTS (SELECT 1 FROM v3.conditions WHERE condition_no = v_no AND usage_type IS DISTINCT FROM 'pub_digital') THEN
      RAISE EXCEPTION '条件 % は電子の条件ではありません。止めます', v_no;
    END IF;
  END LOOP;

  FOR c IN
    SELECT cd.id, cd.condition_no, cd.status, cd.payment_terms, cd.settlement_mode, cd.settlement_cycle, w.title
      FROM v3.conditions cd LEFT JOIN v3.works w ON w.id = cd.work_id
     WHERE cd.condition_no = ANY (targets)
       AND (cd.payment_terms IS DISTINCT FROM ref.payment_terms
            OR cd.settlement_mode IS DISTINCT FROM ref.settlement_mode
            OR cd.settlement_cycle IS DISTINCT FROM ref.settlement_cycle)
     ORDER BY cd.condition_no
  LOOP
    UPDATE v3.conditions
       SET payment_terms = ref.payment_terms, settlement_mode = ref.settlement_mode,
           settlement_cycle = ref.settlement_cycle, updated_at = now()
     WHERE id = c.id;
    INSERT INTO v3.audit_events (actor, action, target_type, target_id, detail)
    VALUES ('sql:align-digital-quarter', 'condition.update', 'condition', c.id,
            jsonb_build_object('mode', 'sql_fix', 'ref', ref.condition_no,
              'patch', jsonb_build_object('paymentTerms', ref.payment_terms, 'settlementMode', ref.settlement_mode, 'settlementCycle', ref.settlement_cycle),
              'from', jsonb_build_object('paymentTerms', c.payment_terms, 'settlementMode', c.settlement_mode, 'settlementCycle', c.settlement_cycle)));
    changed := changed + 1;
    SELECT count(*) INTO v_lines FROM v3.statement_lines WHERE condition_id = c.id;
    plan := plan || format(E'\n■ %s（%s・%s）', c.condition_no, COALESCE(c.title, '作品なし'), c.status)
                 || format(E'\n    周期：%s → %s　決済の型：%s → %s', COALESCE(c.settlement_cycle, '空'), ref.settlement_cycle,
                           COALESCE(c.settlement_mode, '空'), ref.settlement_mode)
                 || format(E'\n    支払条件：%s\n          → %s', COALESCE(c.payment_terms, '空'), ref.payment_terms)
                 || CASE WHEN v_lines > 0
                         THEN format(E'\n    （確かめ）この条件の計算書の行が %s 行あります。作った計算書はそのまま（次の回から年 4 回）', v_lines)
                         ELSE '' END;
  END LOOP;

  plan := format('電子の集計期間・支払時期を年 4 回に（見本 %s）：直すところ %s 本', ref.condition_no, changed) || plan;
  IF dry THEN
    RAISE EXCEPTION E'お試し：書き込みは取り消しました（write=1 を付けると書き込みます）。\n%', plan;
  END IF;
  RAISE WARNING E'書き込みました。\n%', plan;
END
$fix$;
