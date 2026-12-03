-- =====================================================================
-- 出版（紙・電子）の作者の条件に、版元（対象の許諾先）を入れる（お試しが既定）
--
--   例：CL-2026-01128「新クトゥルフ神話TRPG カルト・オブ・クトゥルフ｜紙出版」に版元 KADOKAWA を入れる。
--       条件名は「…｜紙出版（株式会社KADOKAWA）」、出版の計算書の作品欄は「…（株式会社KADOKAWA 版）」になる。
--   画面なら、条件明細の「編集」→「許諾の内容」→「版元（対象の許諾先）」と同じ。
--
--   対象：cond で指定した条件（条件番号）。取得（IN）の利用許諾・出版（紙／電子）または出版の再許諾・有効／予定の版。
--   すること：
--     1. 条件の対象の許諾先を、publisher（名前の一部）で見つけた取引先にする
--        （全角・半角・大文字小文字・空白の違いは見ない。別名も見る。名寄せ済みなら名寄せ先。
--          1 件に決まらなければ候補を出して止める。publisher_id= で id を直接渡せる）
--     2. 条件名が規則どおり（作品名｜紙出版 など。うしろに（相手）が無い、または前の版元の名前）なら、（版元）を付ける
--     3. 監査記録（condition.update）を残す
--   止めるもの：同じ作品・同じ作者・同じ利用区分で、その版元向けの生きた条件がもうあるとき。
--   しないこと：料率・期間・実績・計算書・支払・決定済みの文書。
--   注意：版元を入れた条件は、その版元の分だけに効く（入金・売上の取込・実績マップの相手が絞られる）。
--         同じ作品をほかの版元も出すなら、その版元向けの条件（または一律の条件）も要る。
--
--   ★ 使い方（ファイルは書き換えない。cond と publisher は必ず渡す）
--     本番（Cloud Shell の psql。リポジトリの最上位で）：
--       お試し： psql -v cond=CL-2026-01128 -v publisher=KADOKAWA -f infra/v3/diag/set-pub-publisher.sql
--       書き込む：psql -v cond=CL-2026-01128 -v publisher=KADOKAWA -v write=1 -f infra/v3/diag/set-pub-publisher.sql
--     ローカル（infra\local）：docker compose run --rm ops sql /v3/diag/set-pub-publisher.sql cond=… publisher=… [write=1]
--     何度流しても同じ（2 回目以降は 0 件）。
-- =====================================================================

\pset pager off
\if :{?cond}
\else
  \echo '条件番号を cond=CL-… で渡してください（例: -v cond=CL-2026-01128 -v publisher=KADOKAWA）'
  \quit
\endif
\if :{?publisher}
\else
  \set publisher ''
\endif
\if :{?publisher_id}
\else
  \set publisher_id ''
\endif
\if :{?write}
\else
  \set write 0
\endif
SELECT set_config('fix.cond', :'cond', false) AS 条件, set_config('fix.publisher', :'publisher', false) AS 版元,
       set_config('fix.publisher_id', :'publisher_id', false) AS 版元の_id, set_config('fix.write', :'write', false) AS 書き込む;

DO $fix$
DECLARE
  dry      boolean := current_setting('fix.write') NOT IN ('1', 'true', 'yes');
  v_cond   text := btrim(current_setting('fix.cond'));
  v_pub    text := btrim(current_setting('fix.publisher'));
  v_given  text := btrim(current_setting('fix.publisher_id'));
  v_norm   text;
  v_tid    bigint;
  v_tname  text;
  v_old    text;
  v_cands  text;
  v_dup    text;
  v_label  text;
  v_name   text;
  n        int;
  o        v3.conditions%ROWTYPE;
  plan     text;
BEGIN
  IF v_pub = '' AND v_given = '' THEN RAISE EXCEPTION '版元を publisher=名前の一部（または publisher_id=取引先の id）で渡してください'; END IF;
  IF v_given <> '' AND v_given !~ '^[0-9]+$' THEN RAISE EXCEPTION 'publisher_id は取引先の id（数字）です：%', v_given; END IF;
  SELECT count(*) INTO n FROM v3.conditions WHERE condition_no = v_cond;
  IF n <> 1 THEN RAISE EXCEPTION '条件番号「%」の条件が見つかりません', v_cond; END IF;
  SELECT * INTO o FROM v3.conditions WHERE condition_no = v_cond;
  IF NOT (o.direction = 'in' AND o.kind = 'license' AND o.usage_type IN ('pub_print', 'pub_digital', 'pub_sub_print', 'pub_sub_digital')) THEN
    RAISE EXCEPTION '% は、取得（IN）の出版（紙／電子）・出版の再許諾の条件ではありません（向き %・種類 %・利用区分 %）',
      v_cond, o.direction, o.kind, COALESCE(o.usage_type, '空');
  END IF;
  IF o.status NOT IN ('active', 'scheduled') THEN
    RAISE EXCEPTION '% は今の版ではありません（状態 %）。有効な版の番号を渡してください', v_cond, o.status;
  END IF;

  -- 版元の取引先。
  IF v_given <> '' THEN
    SELECT id, name INTO v_tid, v_tname FROM v3.parties WHERE id = v_given::bigint AND merged_into_id IS NULL;
    IF v_tid IS NULL THEN RAISE EXCEPTION 'publisher_id=% の取引先がありません（名寄せ済みの取引先は選べません）', v_given; END IF;
  ELSE
    v_norm := regexp_replace(lower(normalize(v_pub, NFKC)), '\s', '', 'g');
    WITH RECURSIVE hit AS (
      SELECT p.id, p.merged_into_id, 0 AS depth FROM v3.parties p
       WHERE regexp_replace(lower(normalize(p.name, NFKC)), '\s', '', 'g') LIKE '%' || v_norm || '%'
          OR EXISTS (SELECT 1 FROM unnest(p.aliases) a
                      WHERE regexp_replace(lower(normalize(a, NFKC)), '\s', '', 'g') LIKE '%' || v_norm || '%')
      UNION ALL
      SELECT p.id, p.merged_into_id, h.depth + 1 FROM hit h JOIN v3.parties p ON p.id = h.merged_into_id WHERE h.depth < 10
    ), root AS (SELECT DISTINCT h.id FROM hit h WHERE h.merged_into_id IS NULL)
    SELECT count(*), min(p.id), string_agg(format('id %s %s', p.id, p.name), '／' ORDER BY p.id)
      INTO n, v_tid, v_cands
      FROM root rt JOIN v3.parties p ON p.id = rt.id;
    IF n = 0 THEN
      RAISE EXCEPTION '「%」の取引先が見つかりません（全角・半角、別名、名寄せ先も見ました）。取引先の画面で登録するか、publisher_id= で id を渡してください', v_pub;
    ELSIF n > 1 THEN
      RAISE EXCEPTION '「%」の取引先が % 件あります（%）。publisher_id= で選んでください', v_pub, n, v_cands;
    END IF;
    SELECT name INTO v_tname FROM v3.parties WHERE id = v_tid;
  END IF;
  IF v_tid = o.counterparty_id THEN RAISE EXCEPTION '版元（%）が条件の相手先（作者）と同じです', v_tname; END IF;

  SELECT name INTO v_old FROM v3.parties WHERE id = o.target_party_id;
  plan := format(E'■ %s　%s', v_cond, o.name);
  IF o.target_party_id = v_tid THEN
    plan := plan || format(E'\n  （直すものはありません。版元はもう %s です）', v_tname);
  ELSE
    SELECT string_agg(COALESCE(x.condition_no, '#' || x.id::text), '・') INTO v_dup
      FROM v3.conditions x
     WHERE x.id <> o.id AND x.work_id IS NOT DISTINCT FROM o.work_id AND x.counterparty_id = o.counterparty_id
       AND x.direction = 'in' AND x.kind = 'license' AND x.usage_type = o.usage_type
       AND x.work_part_id IS NOT DISTINCT FROM o.work_part_id AND x.target_party_id = v_tid
       AND x.status IN ('active', 'scheduled', 'draft');
    IF v_dup IS NOT NULL THEN
      RAISE EXCEPTION '同じ作品・同じ作者で、% 向けの条件がもうあります（%）。そちらを使うか、どちらかを無効にしてください', v_tname, v_dup;
    END IF;
    -- 条件名：規則どおり（…｜紙出版 で終わる、または（前の版元）が付いている）なら（版元）を付ける。
    v_label := CASE o.usage_type WHEN 'pub_print' THEN '紙出版' WHEN 'pub_digital' THEN '電子出版'
                                 WHEN 'pub_sub_print' THEN '再許諾（紙）' ELSE '再許諾（電子）' END;
    v_name := CASE
      WHEN right(o.name, length(v_label)) = v_label THEN o.name || '（' || v_tname || '）'
      WHEN v_old IS NOT NULL AND right(o.name, length(v_label || '（' || v_old || '）')) = v_label || '（' || v_old || '）'
        THEN left(o.name, length(o.name) - length('（' || v_old || '）')) || '（' || v_tname || '）'
      ELSE o.name END;
    UPDATE v3.conditions SET target_party_id = v_tid, name = v_name, updated_at = now() WHERE id = o.id;
    INSERT INTO v3.audit_events (actor, action, target_type, target_id, detail)
    VALUES ('sql:set-pub-publisher', 'condition.update', 'condition', o.id,
            jsonb_build_object('mode', 'sql_fix', 'patch', jsonb_build_object('targetPartyId', v_tid, 'name', v_name),
                               'from', jsonb_build_object('targetPartyId', o.target_party_id, 'name', o.name),
                               'reason', '版元（対象の許諾先）を入れる'));
    plan := plan || format(E'\n    版元（対象の許諾先）：%s → %s', COALESCE(v_old, '（空・一律）'), v_tname)
                 || CASE WHEN v_name <> o.name THEN format(E'\n    条件名：「%s」', v_name)
                         ELSE E'\n    条件名は変えません（規則どおりの名前ではないので。名前にも版元を入れるなら画面で直してください）' END
                 || format(E'\n    注意：この条件は %s の分だけに効くようになります。ほかの版元も出す作品なら、その版元向けの条件も登録してください', v_tname);
  END IF;

  IF dry THEN
    RAISE EXCEPTION USING MESSAGE = E'お試し：書き込みは取り消しました（write=1 を付けると書き込みます）。\n' || plan;
  END IF;
  RAISE WARNING E'書き込みました。\n%', plan;
END
$fix$;

SELECT c.condition_no AS 条件, c.name AS 条件名, c.usage_type AS 利用区分,
       (SELECT tp.name FROM v3.parties tp WHERE tp.id = c.target_party_id) AS 対象の許諾先,
       CASE WHEN c.rate_ppm IS NULL THEN NULL ELSE (c.rate_ppm / 10000.0)::numeric(7,3) END AS "料率%", c.status AS 状態
  FROM v3.conditions c WHERE c.condition_no = current_setting('fix.cond');
