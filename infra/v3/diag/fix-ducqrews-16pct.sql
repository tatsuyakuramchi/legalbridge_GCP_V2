-- =====================================================================
-- DucQrews 宛ての計算書（ARC-ROY-2026-1042-R3）を 16% で出し直すための、条件明細の直し（お試しが既定）
--
--   起きていたこと
--     電子出版 18 作品の料率は、契約では最初から 16%（DucQrews 15% ＋ ハーベストバレー 1%）。台帳は 15% の版
--     （2025-10-01 から）で計算書を出し、2026-11-12 に「まとめて直す」で 16% の版を足した。計算書は売上の日付で
--     版を選ぶので、出し直しても 15% の版で計算される。
--
--   この SQL がすること（計算書の文書 doc に載っている条件の系列ごと）
--     1. いちばん新しい版（16%）の取り分：ハーベストバレーの行に「許諾者経由」（221）を付ける。
--        分配方法は「当社から直接分配」にそろえる（ハーベストバレー分だけ許諾者から、ほかの著者は当社から）。
--        取り分が 15% のときの比率のまま残っている版（ハーベストバレー 9.0909%）は、16% の比率（6.25%）に直す。
--     2. 計算書が載っている版（15% の版）の料率と分配方法を、新しい版と同じにする（最初から 16% だった扱い）。
--        取り分は系列でいちばん新しい版のものを使う（royalty/shares.ts loadShares）ので、古い版の取り分は触らない。
--   しないこと：計算書・支払・実績（出し直しと支払の取り消しは画面で。下の「流したあと」）。
--
--   前提：221_share_via_counterparty.sql が当たっていること（無ければ止まる）。
--
--   ★ 使い方（ファイルは書き換えない）
--     ローカル（infra\local）：
--       お試し： docker compose run --rm ops sql /v3/diag/fix-ducqrews-16pct.sql
--       書き込む：docker compose run --rm ops sql /v3/diag/fix-ducqrews-16pct.sql write=1
--     本番（Cloud Shell の psql。リポジトリの最上位で）：
--       お試し： psql -f infra/v3/diag/fix-ducqrews-16pct.sql
--       書き込む：psql -v write=1 -f infra/v3/diag/fix-ducqrews-16pct.sql
--     別の計算書なら doc=文書番号（既定 ARC-ROY-2026-1042-R3）。何度流しても同じ（2 回目以降は直すもの 0 件）。
--
--   流したあと（画面で）
--     1. 支払 PAY-2026-01092 を取り消す（理由：16% で計算し直すため）
--     2. 計算書 ARC-ROY-2026-1042-R3 を開き「訂正版を作る」→ 受取人に DucQrews を選ぶ → 16% で試算されるのを見て決定（-R4）
--     3. 高沢・夏本・八木・國場の各氏に、同じ実績で受取人ごとの計算書を出す（受取人を選んで決定）
--     4. それぞれの計算書から支払を立てる
-- =====================================================================

\pset pager off
\if :{?doc}
\else
  \set doc 'ARC-ROY-2026-1042-R3'
\endif
\if :{?write}
\else
  \set write 0
\endif
SELECT set_config('fix.doc', :'doc', false) AS 計算書, set_config('fix.write', :'write', false) AS 書き込む;

DO $fix$
DECLARE
  dry       boolean := current_setting('fix.write') NOT IN ('1', 'true', 'yes');
  v_doc     text := btrim(current_setting('fix.doc'));
  v_doc_id  bigint;
  v_hv      bigint;
  v_hv_n    int;
  n_series  int;
  n_via     int := 0;
  n_ratio   int := 0;
  n_old     int := 0;
  n_dist    int := 0;
  r         record;
  report    text := '';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'v3' AND table_name = 'condition_shares' AND column_name = 'via_counterparty') THEN
    RAISE EXCEPTION '先に infra/v3/221_share_via_counterparty.sql を流してください（取り分の「許諾者経由」の列がありません）';
  END IF;

  SELECT id INTO v_doc_id FROM v3.documents WHERE document_no = v_doc AND status = 'issued';
  IF v_doc_id IS NULL THEN RAISE EXCEPTION '決定済みの計算書 % が見つかりません', v_doc; END IF;

  SELECT count(*), min(id) INTO v_hv_n, v_hv FROM v3.parties WHERE name LIKE '%ハーベストバレー%';
  IF v_hv_n <> 1 THEN RAISE EXCEPTION 'ハーベストバレーの取引先が 1 件に決まりません（% 件）', v_hv_n; END IF;

  -- 計算書に載っている版（old）と、その系列のいちばん新しい生きている版（cur）。
  CREATE TEMP TABLE fix_ducq ON COMMIT DROP AS
  SELECT DISTINCT ON (o.id) o.id AS old_id, o.condition_no AS old_no, o.rate_ppm AS old_rate, o.distribution AS old_dist,
         c.id AS cur_id, c.condition_no AS cur_no, c.rate_ppm AS cur_rate, c.counterparty_id
    FROM v3.statements s
    JOIN v3.conditions o ON o.id = s.condition_id
    JOIN v3.conditions c ON COALESCE(c.series_id, c.id) = COALESCE(o.series_id, o.id) AND c.status IN ('active', 'scheduled')
   WHERE s.document_id = v_doc_id
   ORDER BY o.id, c.effective_from DESC NULLS LAST, c.id DESC;
  SELECT count(*) INTO n_series FROM fix_ducq;
  IF n_series = 0 THEN RAISE EXCEPTION '計算書 % に条件がありません', v_doc; END IF;
  IF EXISTS (SELECT 1 FROM fix_ducq WHERE cur_rate IS NULL) THEN
    RAISE EXCEPTION '料率の入っていない新しい版があります。先に料率を入れてください';
  END IF;
  IF EXISTS (SELECT 1 FROM fix_ducq f WHERE NOT EXISTS (
               SELECT 1 FROM v3.condition_shares sh WHERE sh.condition_id = f.cur_id AND sh.party_id = v_hv)) THEN
    RAISE WARNING 'ハーベストバレーが取り分に入っていない版があります（その版は許諾者経由を付けません）：%',
      (SELECT string_agg(f.cur_no, '・') FROM fix_ducq f WHERE NOT EXISTS (
         SELECT 1 FROM v3.condition_shares sh WHERE sh.condition_id = f.cur_id AND sh.party_id = v_hv));
  END IF;

  -- 1-a. 取り分が 15% のときの比率のまま（ハーベストバレーが 1% にならない）版を、16% の比率に直す。
  --      いまの料率 × ハーベストバレーの取り分 ≠ 1% で、取り分が 2 行（本人＋ハーベストバレー）の版だけ。
  FOR r IN
    SELECT f.cur_id, f.cur_no, f.cur_rate, hv.share_ppm AS hv_ppm
      FROM fix_ducq f
      JOIN v3.condition_shares hv ON hv.condition_id = f.cur_id AND hv.party_id = v_hv
     WHERE round(f.cur_rate::numeric * hv.share_ppm / 1000000) <> 10000
       AND (SELECT count(*) FROM v3.condition_shares x WHERE x.condition_id = f.cur_id) = 2
  LOOP
    UPDATE v3.condition_shares SET share_ppm = round(10000::numeric * 1000000 / r.cur_rate)
     WHERE condition_id = r.cur_id AND party_id = v_hv;
    UPDATE v3.condition_shares SET share_ppm = 1000000 - round(10000::numeric * 1000000 / r.cur_rate)
     WHERE condition_id = r.cur_id AND party_id <> v_hv;
    n_ratio := n_ratio + 1;
    report := report || format(E'  取り分の比率を直す　%s：ハーベストバレー %s%% → %s%%\n', r.cur_no,
                               trim(trailing '.' FROM trim(trailing '0' FROM (r.hv_ppm / 10000.0)::numeric(9,4)::text)),
                               trim(trailing '.' FROM trim(trailing '0' FROM (round(10000::numeric * 1000000 / r.cur_rate) / 10000.0)::numeric(9,4)::text)));
    IF NOT dry THEN
      INSERT INTO v3.audit_events (actor, action, target_type, target_id, detail)
      VALUES ('sql:fix-ducqrews-16pct', 'condition.replace_shares', 'condition', r.cur_id,
              jsonb_build_object('mode', 'sql_fix', 'reason', 'ハーベストバレーの取り分を 16% の比率（1%）に', 'from', r.hv_ppm));
    END IF;
  END LOOP;

  -- 1-b. ハーベストバレーの行に許諾者経由。分配方法は当社から直接分配（ハーベストバレー分だけ許諾者から）。
  UPDATE v3.condition_shares sh SET via_counterparty = true
    FROM fix_ducq f
   WHERE sh.condition_id = f.cur_id AND sh.party_id = v_hv AND sh.party_id <> f.counterparty_id AND NOT sh.via_counterparty;
  GET DIAGNOSTICS n_via = ROW_COUNT;
  UPDATE v3.conditions c SET distribution = 'direct', updated_at = now()
    FROM fix_ducq f
   WHERE c.id = f.cur_id AND c.distribution IS DISTINCT FROM 'direct';
  GET DIAGNOSTICS n_dist = ROW_COUNT;

  -- 2. 計算書が載っている版の料率・分配方法を、新しい版と同じに（最初から 16%）。
  FOR r IN
    SELECT f.*, c.distribution AS cur_dist FROM fix_ducq f JOIN v3.conditions c ON c.id = f.cur_id
     WHERE f.old_id <> f.cur_id AND (f.old_rate IS DISTINCT FROM f.cur_rate OR f.old_dist IS DISTINCT FROM 'direct')
  LOOP
    UPDATE v3.conditions SET rate_ppm = r.cur_rate, distribution = r.cur_dist, updated_at = now() WHERE id = r.old_id;
    n_old := n_old + 1;
    report := report || format(E'  計算書の版を直す　%s：料率 %s%% → %s%%\n', r.old_no,
                               trim(trailing '.' FROM trim(trailing '0' FROM (r.old_rate / 10000.0)::numeric(9,4)::text)),
                               trim(trailing '.' FROM trim(trailing '0' FROM (r.cur_rate / 10000.0)::numeric(9,4)::text)));
    IF NOT dry THEN
      INSERT INTO v3.audit_events (actor, action, target_type, target_id, detail)
      VALUES ('sql:fix-ducqrews-16pct', 'condition.update', 'condition', r.old_id,
              jsonb_build_object('mode', 'sql_fix', 'reason', '最初から 16%（' || v_doc || ' を出し直すため）',
                                 'patch', jsonb_build_object('ratePpm', r.cur_rate, 'distribution', r.cur_dist),
                                 'from', jsonb_build_object('ratePpm', r.old_rate, 'distribution', r.old_dist)));
    END IF;
  END LOOP;

  IF NOT dry AND n_via > 0 THEN
    INSERT INTO v3.audit_events (actor, action, target_type, target_id, detail)
    SELECT 'sql:fix-ducqrews-16pct', 'condition.replace_shares', 'condition', f.cur_id,
           jsonb_build_object('mode', 'sql_fix', 'reason', 'ハーベストバレー分は許諾者（DucQrews）経由で払う', 'viaCounterparty', v_hv)
      FROM fix_ducq f;
  END IF;

  report := format(E'計算書 %s の条件 %s 系列\n%s  許諾者経由を付けたハーベストバレーの行：%s\n  分配方法を当社から直接分配にした版：%s\n  料率・分配方法をそろえた計算書の版：%s\n  取り分の比率を直した版：%s',
                   v_doc, n_series, report, n_via, n_dist, n_old, n_ratio);
  IF dry THEN
    RAISE EXCEPTION USING MESSAGE = E'お試し：書き込みは取り消しました（write=1 を付けると書き込みます）。\n' || report;
  END IF;
  RAISE WARNING E'書き込みました。\n%', report;
END
$fix$;

\echo
\echo 'いまの状態（計算書に載っている系列の、新しい版の取り分）'
SELECT c.condition_no, trim(trailing '.' FROM trim(trailing '0' FROM (c.rate_ppm / 10000.0)::numeric(9,4)::text)) || '%' AS 料率,
       CASE c.distribution WHEN 'representative' THEN '許諾者から分配' ELSE '当社から直接分配' END AS 分配方法,
       string_agg(p.name || ' ' || trim(trailing '.' FROM trim(trailing '0' FROM (sh.share_ppm / 10000.0)::numeric(9,4)::text)) || '%'
                  || CASE WHEN COALESCE((to_jsonb(sh) ->> 'via_counterparty')::boolean, false) THEN '（許諾者経由）' ELSE '' END,
                  '・' ORDER BY sh.sort_order, sh.id) AS 取り分
  FROM v3.documents d
  JOIN v3.statements s ON s.document_id = d.id
  JOIN v3.conditions o ON o.id = s.condition_id
  JOIN v3.conditions c ON COALESCE(c.series_id, c.id) = COALESCE(o.series_id, o.id) AND c.status IN ('active', 'scheduled')
  JOIN v3.condition_shares sh ON sh.condition_id = c.id
  JOIN v3.parties p ON p.id = sh.party_id
 WHERE d.document_no = :'doc'
 GROUP BY c.condition_no, c.rate_ppm, c.distribution
 ORDER BY c.condition_no;
