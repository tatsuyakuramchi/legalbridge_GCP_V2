-- =====================================================================
-- 許諾者の条件で、決まった人の取り分を「許諾者経由」にそろえる（紙・電子とも。お試しが既定）
--
--   例：DucQrews の条件で、ハーベストバレーの分だけ DucQrews から払い、ほかの著者は当社から直接払う。
--     条件書の備考は「分配：合同会社ハーベストバレー分は許諾者から、ほかは被許諾者から直接分配」になる。
--   fix-ducqrews-16pct.sql は計算書に載った電子の条件だけを直したので、紙の条件が「被許諾者から直接」のまま残り、
--   条件書の備考が「紙は被許諾者から直接・電子は…」と分かれていた。
--
--   対象：相手先の名前に party を含む、取得（IN）の利用許諾の条件のうち、取り分に via の人が入っている系列
--         （有効・予定の版がある系列。紙・電子・翻訳など媒体を問わない）。
--   すること：
--     1. 系列でいちばん新しい取り分の組（royalty/shares.ts loadShares と同じ）の via の人の行に「許諾者経由」を付ける
--     2. 系列の版（無効を除く）の分配方法を「当社から直接分配」にする（許諾者から分配だった条件も。via の人だけ許諾者から、
--        ほかの著者は当社から）
--   しないこと：料率・取り分の割合・計算書・支払・実績。
--
--   ★ 使い方（ファイルは書き換えない）
--     本番（Cloud Shell の psql。リポジトリの最上位で）：
--       お試し： psql -f infra/v3/diag/set-via-licensor.sql
--       書き込む：psql -v write=1 -f infra/v3/diag/set-via-licensor.sql
--     ローカル（infra\local）：docker compose run --rm ops sql /v3/diag/set-via-licensor.sql [write=1]
--     別の組なら party=許諾者の名前の一部 via=経由の人の名前の一部（既定 DucQrews / ハーベストバレー）。
--     何度流しても同じ（2 回目以降は 0 件）。
--   流したあと：条件書の下書きは「プレビューを更新」で備考が変わる（決定済みの紙は変わらない）。
-- =====================================================================

\pset pager off
\if :{?party}
\else
  \set party 'DucQrews'
\endif
\if :{?via}
\else
  \set via 'ハーベストバレー'
\endif
\if :{?write}
\else
  \set write 0
\endif
SELECT set_config('fix.party', :'party', false) AS 許諾者, set_config('fix.via', :'via', false) AS 許諾者経由にする人,
       set_config('fix.write', :'write', false) AS 書き込む;

DO $fix$
DECLARE
  dry      boolean := current_setting('fix.write') NOT IN ('1', 'true', 'yes');
  v_party  text := btrim(current_setting('fix.party'));
  v_via    text := btrim(current_setting('fix.via'));
  v_via_id bigint;
  n        int;
  n_via    int;
  n_dist   int;
  listing  text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'v3' AND table_name = 'condition_shares' AND column_name = 'via_counterparty') THEN
    RAISE EXCEPTION '先に infra/v3/221_share_via_counterparty.sql を流してください';
  END IF;
  SELECT count(*), min(id) INTO n, v_via_id FROM v3.parties WHERE name LIKE '%' || v_via || '%';
  IF n <> 1 THEN RAISE EXCEPTION '「%」の取引先が 1 件に決まりません（% 件）', v_via, n; END IF;

  -- 系列ごとの、いちばん新しい取り分の組の版（loadShares と同じ）。
  CREATE TEMP TABLE via_fix ON COMMIT DROP AS
  WITH series AS (
    SELECT DISTINCT COALESCE(c.series_id, c.id) AS series
      FROM v3.conditions c JOIN v3.parties p ON p.id = c.counterparty_id
     WHERE p.name LIKE '%' || v_party || '%' AND c.direction = 'in' AND c.kind = 'license'
       AND c.status IN ('active', 'scheduled')
  )
  SELECT s.series, max(sh.condition_id) AS share_cond
    FROM series s
    JOIN v3.conditions x ON COALESCE(x.series_id, x.id) = s.series
    JOIN v3.condition_shares sh ON sh.condition_id = x.id
   GROUP BY s.series;
  DELETE FROM via_fix f WHERE NOT EXISTS (
    SELECT 1 FROM v3.condition_shares sh WHERE sh.condition_id = f.share_cond AND sh.party_id = v_via_id);
  -- 許諾者その人が via の人なら印は付けない（念のため）。
  DELETE FROM via_fix f USING v3.conditions c WHERE c.id = f.share_cond AND c.counterparty_id = v_via_id;

  SELECT string_agg(format('  %s　%s（%s）', COALESCE(c.condition_no, '#' || c.id::text), left(c.name, 36),
                           CASE WHEN c.distribution = 'representative' THEN '許諾者から分配 → 当社から直接分配' ELSE '当社から直接分配' END),
                    E'\n' ORDER BY c.condition_no)
    INTO listing
    FROM via_fix f JOIN v3.conditions c ON c.id = f.share_cond
   WHERE NOT EXISTS (SELECT 1 FROM v3.condition_shares sh WHERE sh.condition_id = f.share_cond AND sh.party_id = v_via_id AND sh.via_counterparty)
      OR EXISTS (SELECT 1 FROM v3.conditions y WHERE COALESCE(y.series_id, y.id) = f.series AND y.status <> 'void'
                   AND y.distribution IS DISTINCT FROM 'direct');

  UPDATE v3.condition_shares sh SET via_counterparty = true
    FROM via_fix f
   WHERE sh.condition_id = f.share_cond AND sh.party_id = v_via_id AND NOT sh.via_counterparty;
  GET DIAGNOSTICS n_via = ROW_COUNT;
  UPDATE v3.conditions y SET distribution = 'direct', updated_at = now()
    FROM via_fix f
   WHERE COALESCE(y.series_id, y.id) = f.series AND y.status <> 'void' AND y.distribution IS DISTINCT FROM 'direct';
  GET DIAGNOSTICS n_dist = ROW_COUNT;

  IF NOT dry AND (n_via > 0 OR n_dist > 0) THEN
    INSERT INTO v3.audit_events (actor, action, target_type, target_id, detail)
    SELECT 'sql:set-via-licensor', 'condition.replace_shares', 'condition', f.share_cond,
           jsonb_build_object('mode', 'sql_fix', 'reason', v_via || ' の分は許諾者経由、ほかは当社から直接（紙・電子とも）',
                              'viaCounterparty', v_via_id, 'distribution', 'direct')
      FROM via_fix f;
  END IF;

  listing := format(E'許諾者「%s」の条件で「%s」が取り分に入っている系列：%s\n  許諾者経由を付けた行：%s\n  分配方法を当社から直接分配にした版：%s\n%s',
                    v_party, v_via, (SELECT count(*) FROM via_fix), n_via, n_dist, COALESCE(listing, '  （直すものはありません）'));
  IF dry THEN
    RAISE EXCEPTION USING MESSAGE = E'お試し：書き込みは取り消しました（write=1 を付けると書き込みます）。\n' || listing;
  END IF;
  RAISE WARNING E'書き込みました。\n%', listing;
END
$fix$;
