-- =====================================================================
-- 作品の題名を直し、その題名で始まる条件名も合わせて直す（お試しが既定）
--
--   例：WRK-2026-90001「新クトゥルフ神話TRPG カルト・オブ・ク トゥルフ」（途中に空白）を
--       「新クトゥルフ神話TRPG カルト・オブ・クトゥルフ」に直す。条件名「…ク トゥルフ｜紙出版」も直る。
--   画面で作品名だけ直すと、条件名（作品名｜取引モデル）は古い題名のまま残る。計算書・条件書には両方が出る。
--
--   すること：
--     1. 作品（work で指定。作品コード）の題名を title にする
--     2. その作品の条件明細（有効・予定・下書き）のうち、名前が古い題名で始まるものを、新しい題名で始まる名前にする
--     3. 監査記録（work.update・condition.update）を残す
--   しないこと：原作名・著作権表示・差し替え済み／無効の条件・決定済みの文書（紙は変わらない）。
--   注意：新しい題名と同じ題名の作品がほかにあれば知らせる（重複の候補。止めはしない）。
--
--   ★ 使い方（ファイルは書き換えない）
--     本番（Cloud Shell の psql。リポジトリの最上位で）：
--       お試し： psql -f infra/v3/diag/fix-work-title.sql
--       書き込む：psql -v write=1 -f infra/v3/diag/fix-work-title.sql
--     ローカル（infra\local）：docker compose run --rm ops sql /v3/diag/fix-work-title.sql [write=1]
--     別の作品なら work=作品コード title=新しい題名（既定は上の例）。
--     何度流しても同じ（2 回目以降は 0 件）。
-- =====================================================================

\pset pager off
\if :{?work}
\else
  \set work 'WRK-2026-90001'
\endif
\if :{?title}
\else
  \set title '新クトゥルフ神話TRPG カルト・オブ・クトゥルフ'
\endif
\if :{?write}
\else
  \set write 0
\endif
SELECT set_config('fix.work', :'work', false) AS 作品コード, set_config('fix.title', :'title', false) AS 新しい題名,
       set_config('fix.write', :'write', false) AS 書き込む;

DO $fix$
DECLARE
  dry     boolean := current_setting('fix.write') NOT IN ('1', 'true', 'yes');
  v_code  text := btrim(current_setting('fix.work'));
  v_new   text := btrim(current_setting('fix.title'));
  v_id    bigint;
  v_old   text;
  n       int;
  n_cond  int := 0;
  c       record;
  plan    text := '';
  v_name  text;
BEGIN
  IF v_code = '' OR v_new = '' THEN RAISE EXCEPTION 'work と title は空にできません'; END IF;
  SELECT count(*), min(id), min(title) INTO n, v_id, v_old FROM v3.works WHERE work_code = v_code;
  IF n <> 1 THEN RAISE EXCEPTION '作品コード「%」の作品が 1 件に決まりません（% 件）', v_code, n; END IF;

  IF v_old = v_new THEN
    plan := E'\n  （直すものはありません。題名はもう「' || v_new || '」です）';
  ELSE
    plan := format(E'\n■ %s　題名：「%s」→「%s」', v_code, v_old, v_new);
    UPDATE v3.works SET title = v_new, updated_at = now() WHERE id = v_id;
    INSERT INTO v3.audit_events (actor, action, target_type, target_id, detail)
    VALUES ('sql:fix-work-title', 'work.update', 'work', v_id,
            jsonb_build_object('mode', 'sql_fix', 'patch', jsonb_build_object('title', v_new), 'from', jsonb_build_object('title', v_old)));
    FOR c IN
      SELECT x.id, x.condition_no, x.name FROM v3.conditions x
       WHERE x.work_id = v_id AND x.status IN ('active', 'scheduled', 'draft')
         AND left(x.name, length(v_old)) = v_old
       ORDER BY x.condition_no NULLS LAST, x.id
    LOOP
      v_name := v_new || substr(c.name, length(v_old) + 1);
      UPDATE v3.conditions SET name = v_name, updated_at = now() WHERE id = c.id;
      INSERT INTO v3.audit_events (actor, action, target_type, target_id, detail)
      VALUES ('sql:fix-work-title', 'condition.update', 'condition', c.id,
              jsonb_build_object('mode', 'sql_fix', 'patch', jsonb_build_object('name', v_name), 'from', jsonb_build_object('name', c.name),
                                 'reason', '作品の題名の修正に合わせる'));
      n_cond := n_cond + 1;
      plan := plan || format(E'\n    条件名 %s：「%s」→「%s」', COALESCE(c.condition_no, '#' || c.id::text), c.name, v_name);
    END LOOP;
    SELECT string_agg(COALESCE(w.work_code, '#' || w.id::text), '・') INTO v_name
      FROM v3.works w WHERE w.id <> v_id AND w.title = v_new AND w.merged_into_id IS NULL;
    IF v_name IS NOT NULL THEN
      plan := plan || format(E'\n    注意：同じ題名の作品がほかにあります（%s）。重複なら「まとめて直す」の「重複した作品をまとめる」で統合してください', v_name);
    END IF;
  END IF;

  plan := format('作品の題名の修正：条件名 %s 本%s', n_cond, plan);
  IF dry THEN
    RAISE EXCEPTION USING MESSAGE = E'お試し：書き込みは取り消しました（write=1 を付けると書き込みます）。\n' || plan;
  END IF;
  RAISE WARNING E'書き込みました。\n%', plan;
END
$fix$;

SELECT w.work_code AS 作品コード, w.title AS 題名, c.condition_no AS 条件, c.name AS 条件名, c.status AS 状態
  FROM v3.works w LEFT JOIN v3.conditions c ON c.work_id = w.id AND c.status IN ('active', 'scheduled', 'draft')
 WHERE w.work_code = current_setting('fix.work') ORDER BY c.condition_no;
