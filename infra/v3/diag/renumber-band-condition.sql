-- =====================================================================
-- 本番で予備系の番号帯（CL-年-9xxxx）が付いた条件の番号を、本番の番号に振り直す（お試しが既定）
--
--   なぜ：swap-sublicense-to-pub.sql の最初の版は、採番表に予備系の行があると本番でも予備系の番号帯で振った。
--         本番で流して足した条件（例：CL-2026-90068 ゲームシナリオのためのミリタリー事典｜電子出版（SBクリエイティブ株式会社））
--         が予備系の番号になった。予備系（ローカル）が同じ番号を振ると、持ち帰るときにぶつかる。
--
--   対象：その SQL が足した条件（監査記録 condition.create・actor「sql:swap-sublicense-to-pub」）のうち、
--         番号が予備系の帯（CL-年-9xxxx）のもの。no=CL-2026-90068 のように 1 本に絞れる。
--   すること：
--     1. 本番の採番表（CL）の次の番号を採って、条件の番号を書き換える
--     2. その番号を書いた備考（無効にした元の条件の「新しい条件 CL-…」）と、案件との繋がりの控えを書き換える
--     3. 予備系の採番表（CL@backup）がその番号で止まっていれば、1 つ戻す（その番号を予備系に返す）
--     4. 監査記録（condition.renumber）を残す
--   止めるもの：その条件が文書（下書きを含む）に載っているとき（紙に番号が出ているかもしれないので、確かめてから force=1）。
--   しないこと：条件の中身・実績・支払・文書。
--
--   ★ 本番だけで流す（ローカルの予備系で band=1 を付けて足した条件は、予備系の番号で正しい）
--     本番（Cloud Shell の psql。リポジトリの最上位で）：
--       お試し： psql -f infra/v3/diag/renumber-band-condition.sql
--       書き込む：psql -v write=1 -f infra/v3/diag/renumber-band-condition.sql
--     何度流しても同じ（2 回目以降は 0 件）。
-- =====================================================================

\pset pager off
\if :{?no}
\else
  \set no ''
\endif
\if :{?force}
\else
  \set force 0
\endif
\if :{?write}
\else
  \set write 0
\endif
SELECT set_config('fix.no', :'no', false) AS 条件番号, set_config('fix.force', :'force', false) AS 文書に載っていても,
       set_config('fix.write', :'write', false) AS 書き込む;

DO $fix$
DECLARE
  dry     boolean := current_setting('fix.write') NOT IN ('1', 'true', 'yes');
  v_force boolean := current_setting('fix.force') IN ('1', 'true', 'yes');
  v_only  text := btrim(current_setting('fix.no'));
  v_year  int;
  v_old   int;
  v_seq   int;
  v_no    text;
  n_doc   int;
  n_done  int := 0;
  n_stop  int := 0;
  c       record;
  plan    text := '';
BEGIN
  FOR c IN
    SELECT x.id, x.condition_no, x.name
      FROM v3.conditions x
     WHERE x.condition_no ~ '^CL-[0-9]{4}-9[0-9]{4}$'
       AND (v_only = '' OR x.condition_no = v_only)
       AND EXISTS (SELECT 1 FROM v3.audit_events a
                    WHERE a.target_type = 'condition' AND a.target_id = x.id
                      AND a.action = 'condition.create' AND a.actor = 'sql:swap-sublicense-to-pub')
     ORDER BY x.condition_no
  LOOP
    plan := plan || format(E'\n■ %s　%s', c.condition_no, c.name);
    SELECT count(*) INTO n_doc FROM v3.document_conditions dc WHERE dc.condition_id = c.id;
    IF n_doc > 0 AND NOT v_force THEN
      plan := plan || format(E'\n    止めました：文書 %s 件に載っています（紙に番号が出ているかもしれません）。確かめてから force=1 を付けてください', n_doc);
      n_stop := n_stop + 1; CONTINUE;
    END IF;
    v_year := (regexp_match(c.condition_no, '^CL-([0-9]{4})-'))[1]::int;
    v_old  := (regexp_match(c.condition_no, '-([0-9]+)$'))[1]::int;

    -- 本番の採番表（CL）の次。行が無ければ、本番の帯で使われている最大の番号から（core/numbering.ts と同じ）。
    IF NOT EXISTS (SELECT 1 FROM v3.document_sequences WHERE prefix = 'CL' AND year = v_year) THEN
      INSERT INTO v3.document_sequences (prefix, year, current_value)
      VALUES ('CL', v_year, COALESCE((
        SELECT max(((regexp_match(x.condition_no, '^CL-' || v_year || '-([0-9]+)$'))[1])::bigint)
          FROM v3.conditions x
         WHERE x.condition_no ~ ('^CL-' || v_year || '-[0-9]+$')
           AND ((regexp_match(x.condition_no, '^CL-' || v_year || '-([0-9]+)$'))[1])::bigint < 90000), 0))
      ON CONFLICT (prefix, year) DO NOTHING;
    END IF;
    LOOP
      UPDATE v3.document_sequences SET current_value = current_value + 1
       WHERE prefix = 'CL' AND year = v_year RETURNING current_value INTO v_seq;
      v_no := format('CL-%s-%s', v_year, lpad(v_seq::text, 5, '0'));
      EXIT WHEN NOT EXISTS (SELECT 1 FROM v3.conditions x WHERE x.condition_no = v_no);
    END LOOP;

    UPDATE v3.conditions SET condition_no = v_no, updated_at = now() WHERE id = c.id;
    -- その番号を書いた備考（無効にした元の条件）。
    UPDATE v3.conditions SET notes = replace(notes, c.condition_no, v_no), updated_at = now()
     WHERE notes LIKE '%' || c.condition_no || '%';
    UPDATE v3.matter_links SET snapshot = jsonb_set(snapshot, '{conditionNo}', to_jsonb(v_no))
     WHERE target_type = 'condition' AND target_ref = c.id::text AND snapshot ->> 'conditionNo' = c.condition_no;
    -- 予備系の採番表がこの番号で止まっていれば、1 つ戻す。
    UPDATE v3.document_sequences SET current_value = current_value - 1
     WHERE prefix = 'CL@backup' AND year = v_year AND current_value = v_old
       AND NOT EXISTS (SELECT 1 FROM v3.conditions x WHERE x.condition_no = c.condition_no);
    INSERT INTO v3.audit_events (actor, action, target_type, target_id, detail)
    VALUES ('sql:renumber-band-condition', 'condition.renumber', 'condition', c.id,
            jsonb_build_object('mode', 'sql_fix', 'from', c.condition_no, 'to', v_no,
                               'reason', '本番で予備系の番号帯が付いたので、本番の番号に振り直し'));
    n_done := n_done + 1;
    plan := plan || format(E'\n    番号を振り直す：%s → %s', c.condition_no, v_no);
  END LOOP;

  plan := format('予備系の番号帯が付いた条件（付け替え SQL が足したもの）：振り直す %s 本・止めた %s 本%s',
                 n_done, n_stop, CASE WHEN plan = '' THEN E'\n  （直すものはありません）' ELSE plan END);
  IF dry THEN
    RAISE EXCEPTION USING MESSAGE = E'お試し：書き込みは取り消しました（write=1 を付けると書き込みます）。\n' || plan;
  END IF;
  RAISE WARNING E'書き込みました。\n%', plan;
END
$fix$;

-- 流したあとの姿。
SELECT c.condition_no AS 条件, left(c.name, 50) AS 条件名, c.status AS 状態, left(c.notes, 80) AS 備考
  FROM v3.conditions c
 WHERE EXISTS (SELECT 1 FROM v3.audit_events a WHERE a.target_type = 'condition' AND a.target_id = c.id
                  AND a.actor IN ('sql:swap-sublicense-to-pub', 'sql:renumber-band-condition'))
 ORDER BY c.updated_at DESC LIMIT 10;
SELECT prefix AS 採番表, year AS 年, current_value AS 現在値 FROM v3.document_sequences WHERE prefix LIKE 'CL%' ORDER BY 1, 2;
