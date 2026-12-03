-- =====================================================================
-- 神我狩（18 作品）の版元・発売日・著作権表示を直し、条件書の一覧の並びをそろえる（お試しが既定）
--
--   対象：下の表（作品ごとの個別契約の番号 ARC-PUBT-…）。番号の個別契約に載っている作者の条件から作品を引く。
--   すること（作品ごと）：
--     1. 版元：作者の出版（紙・電子）の条件（有効・予定の版）の「版元」（対象の許諾先）を表の版元にする。
--        規則どおりの条件名（…｜紙出版・…｜紙出版（前の版元））なら（版元）も付け替える。
--     2. 発売日：作品の紙の刊行物（刊行物の画面の 1 行）の刊行日・版元を表の値にする（ISBN が空なら表の ISBN も入れる）。
--        紙の刊行物が無ければ 1 行足す。2 行以上あれば ISBN で選び、決まらなければ止める。
--     3. 著作権表示：作品のいまの著作権表示（クレジットの履歴の今日時点の行。無ければ作品の欄）を表の文言に直す
--        （訂正なので行を足さずに直す。履歴が無い作品は発売日から効く行を 1 行足す）。
--     4. 並び：下書きの条件書（この作品の条件が載っているもの）の条件の並びを、発売日順・同じ日なら表の順にする
--        （ほかの作品の条件の位置は動かさない）。手入力の一覧（pub_titles）があれば、それも同じ順に並べ直す。
--        決定済みの条件書は変えない（紙と番号が焼き付いている）。
--   止めるもの：番号の個別契約が無い・作品が 1 つに決まらない・版元の取引先が 1 社に決まらない・
--               同じ作者でその版元向けの別の条件がもうある・ISBN がほかの作品の刊行物に付いている。
--   しないこと：料率・期間・実績・計算書・支払・決定済みの文書。監査記録は sql:fix-kamigari。
--
--   ★ 使い方（ファイルは書き換えない）
--     本番（Cloud Shell の psql。リポジトリの最上位で）：
--       お試し： psql -f infra/v3/diag/fix-kamigari.sql
--       書き込む：psql -v write=1 -f infra/v3/diag/fix-kamigari.sql
--     ローカル（infra\local）：docker compose run --rm ops sql /v3/diag/fix-kamigari.sql [write=1]
--     何度流しても同じ（2 回目以降は「直すものはありません」）。
-- =====================================================================

\pset pager off
\if :{?write}
\else
  \set write 0
\endif
SELECT set_config('fix.write', :'write', false) AS 書き込む;

DO $fix$
DECLARE
  dry      boolean := current_setting('fix.write') NOT IN ('1', 'true', 'yes');
  r        record;
  c        record;
  d        record;
  v_ag     bigint;
  v_work   bigint;
  v_wtitle text;
  v_n      int;
  v_list   text;
  v_tid    bigint;
  v_tname  text;
  v_old    text;
  v_label  text;
  v_name   text;
  v_dup    text;
  v_ed     bigint;
  v_cur    text;
  v_cid    bigint;
  v_norm   text;
  changed  int := 0;
  v_before int := 0;
  plan     text := '';
  line     text;
BEGIN
  -- 表：順（相手方の並び）・個別契約の番号・題名（確かめ用）・版元・発売日・ISBN・著作権表示。
  DROP TABLE IF EXISTS pg_temp.kmg;
  CREATE TEMP TABLE kmg (ord int, pubt text, title text, publisher text, published_on date, isbn text, notice text,
                         work_id bigint) ON COMMIT DROP;
  INSERT INTO kmg (ord, pubt, title, publisher, published_on, isbn, notice) VALUES
    (1, 'ARC-PUBT-2026-0026', '武装伝奇RPG 神我狩', '新紀元社', '2013-08-26', '978-4-7753-1162-2', '力造'),
    (2, 'ARC-PUBT-2026-0012', '神我狩 リプレイ 黒剣のスレイヤー', '新紀元社', '2013-10-31', '978-4-7753-1183-7', '力造'),
    (3, 'ARC-PUBT-2026-0027', '神我狩 拡張ルールブック 神魂のレクイエム', '新紀元社', '2013-12-25', '978-4-7753-1208-7', '力造'),
    (4, 'ARC-PUBT-2026-0028', '神我狩 リプレイ 邪神グリード', '新紀元社', '2014-03-25', '978-4-7753-1223-0', '番棚葵（一次著作権利者「力造」の表記は権利者間同意により省略）'),
    (5, 'ARC-PUBT-2026-0013', '神我狩 拡張ルールブック ダモクレスの機神', '新紀元社', '2014-07-14', '978-4-7753-1270-4', '力造'),
    (6, 'ARC-PUBT-2026-0016', '神我狩 リプレイ 邪神グリード2 デストロイヤー・ガール', '新紀元社', '2014-11-12', '978-4-7753-1299-5', '番棚葵（一次著作権利者「力造」の表記は権利者間同意により省略）'),
    (7, 'ARC-PUBT-2026-0014', '神我狩 拡張ルールブック クロノスの原初神器', '新紀元社', '2014-12-25', '978-4-7753-1314-5', '力造'),
    (8, 'ARC-PUBT-2026-0015', '神我狩 リプレイ 邪神グリード3 ドラゴン・メイデン', '新紀元社', '2015-03-26', '978-4-7753-1332-9', '番棚葵（一次著作権利者「力造」の表記は権利者間同意により省略）'),
    (9, 'ARC-PUBT-2026-0024', '神我狩 ストーリー＆データ集 少女を焦がす熾火', '新紀元社', '2015-08-11', '978-4-7753-1367-1', '力造'),
    (10, 'ARC-PUBT-2026-0017', '神我狩 拡張ルールブック 四神ガーディアンズ', '新紀元社', '2016-01-29', '978-4-7753-1390-9', '力造'),
    (11, 'ARC-PUBT-2026-0018', '神我狩 リプレイ 四神凶歌譚', '新紀元社', '2016-01-29', '978-4-7753-1397-8', '力造／佐々宮智志／綺月鏡水'),
    (12, 'ARC-PUBT-2026-0019', '神我狩 ストーリー＆データ集 混沌神話との接触', '新紀元社', '2016-09-05', '978-4-7753-1455-5', '力造／久実修司'),
    (13, 'ARC-PUBT-2026-0020', '神我狩 ストーリー＆データ集 時空のオルタード', '新紀元社', '2017-05-01', '978-4-7753-1510-1', '力造／番棚葵'),
    (14, 'ARC-PUBT-2026-0021', '神我狩 ストーリー＆データ集 神魔ストラグル', '新紀元社', '2018-11-14', '978-4-7753-1658-0', '力造'),
    (15, 'ARC-PUBT-2026-0022', '神我狩 GMブック 神怪夜行', '新紀元社', '2019-05-23', '978-4-7753-1736-5', '力造／N.G.P.'),
    (16, 'ARC-PUBT-2026-0023', '神我狩 拡張ルールブック 神機エクソダス', '新紀元社', '2020-12-24', '978-4-7753-1890-4', '力造／N.G.P.'),
    (17, 'ARC-PUBT-2026-0025', '神我狩 拡張ルールブック 超神イヴォルヴ', '新紀元社', '2022-07-30', '978-4-7753-2038-9', '力造／N.G.P.'),
    (18, 'ARC-PUBT-2026-0029', '神我狩 ストーリー＆データ集 神化の誓約', '新紀元社', '2025-10-20', '978-4-7753-2244-4', '力造／N.G.P.／DucQrews')
  ;

  FOR r IN SELECT * FROM kmg ORDER BY ord LOOP
    line := format(E'\n■ %s. %s　%s', r.ord, r.pubt, r.title);
    v_before := changed;
    -- 作品：番号の個別契約に載っている作者の条件の作品。
    SELECT id INTO v_ag FROM v3.agreements WHERE agreement_no = r.pubt;
    IF v_ag IS NULL THEN RAISE EXCEPTION '%：個別契約が見つかりません', r.pubt; END IF;
    SELECT count(DISTINCT x.work_id), min(x.work_id), string_agg(DISTINCT w.title, '／') INTO v_n, v_work, v_list
      FROM v3.conditions x JOIN v3.works w ON w.id = x.work_id
     WHERE x.agreement_id = v_ag AND x.direction = 'in' AND x.status IN ('active', 'scheduled', 'draft');
    IF v_n <> 1 THEN
      RAISE EXCEPTION '%：個別契約に載っている作品が % 件です（%）。1 件に決まらないので止めます', r.pubt, v_n, COALESCE(v_list, 'なし');
    END IF;
    UPDATE kmg SET work_id = v_work WHERE ord = r.ord;
    SELECT title INTO v_wtitle FROM v3.works WHERE id = v_work;
    IF regexp_replace(normalize(v_wtitle, NFKC), '[\s　]', '', 'g') <> regexp_replace(normalize(r.title, NFKC), '[\s　]', '', 'g') THEN
      line := line || format(E'\n    （確かめ）作品名は「%s」（表は「%s」。作品はそのまま）', v_wtitle, r.title);
    END IF;

    -- 版元の取引先（全角・半角・空白・大文字小文字の違いは見ない。別名・名寄せ先も見る）。
    v_norm := regexp_replace(lower(normalize(r.publisher, NFKC)), '\s', '', 'g');
    WITH RECURSIVE hit AS (
      SELECT p.id, p.merged_into_id, 0 AS depth FROM v3.parties p
       WHERE regexp_replace(lower(normalize(p.name, NFKC)), '\s', '', 'g') LIKE '%' || v_norm || '%'
          OR EXISTS (SELECT 1 FROM unnest(p.aliases) a WHERE regexp_replace(lower(normalize(a, NFKC)), '\s', '', 'g') LIKE '%' || v_norm || '%')
      UNION ALL
      SELECT p.id, p.merged_into_id, h.depth + 1 FROM hit h JOIN v3.parties p ON p.id = h.merged_into_id WHERE h.depth < 10
    ), root AS (SELECT DISTINCT h.id FROM hit h WHERE h.merged_into_id IS NULL)
    SELECT count(*), min(p.id), string_agg(format('id %s %s', p.id, p.name), '／' ORDER BY p.id) INTO v_n, v_tid, v_list
      FROM root rt JOIN v3.parties p ON p.id = rt.id;
    IF v_n <> 1 THEN
      RAISE EXCEPTION '版元「%」の取引先が % 件です（%）。1 件に決まらないので止めます', r.publisher, v_n, COALESCE(v_list, 'なし');
    END IF;
    SELECT name INTO v_tname FROM v3.parties WHERE id = v_tid;

    -- 1. 版元（作者の出版の条件）。
    FOR c IN
      SELECT x.*, COALESCE(x.series_id, x.id) AS series FROM v3.conditions x
       WHERE x.work_id = v_work AND x.direction = 'in' AND x.kind = 'license' AND x.usage_type IN ('pub_print', 'pub_digital')
         AND x.status IN ('active', 'scheduled') AND x.target_party_id IS DISTINCT FROM v_tid
       ORDER BY x.usage_type DESC, x.id
    LOOP
      SELECT string_agg(COALESCE(y.condition_no, '#' || y.id::text), '・') INTO v_dup
        FROM v3.conditions y
       WHERE COALESCE(y.series_id, y.id) <> c.series AND y.work_id = v_work AND y.counterparty_id = c.counterparty_id
         AND y.direction = 'in' AND y.kind = 'license' AND y.usage_type = c.usage_type
         AND y.work_part_id IS NOT DISTINCT FROM c.work_part_id AND y.target_party_id = v_tid
         AND y.status IN ('active', 'scheduled', 'draft');
      IF v_dup IS NOT NULL THEN
        RAISE EXCEPTION '%：同じ作者で % 向けの別の条件がもうあります（%）。どちらかを無効にしてから流してください', c.condition_no, v_tname, v_dup;
      END IF;
      SELECT name INTO v_old FROM v3.parties WHERE id = c.target_party_id;
      v_label := CASE c.usage_type WHEN 'pub_print' THEN '紙出版' ELSE '電子出版' END;
      v_name := CASE
        WHEN right(c.name, length(v_label)) = v_label THEN c.name || '（' || v_tname || '）'
        WHEN v_old IS NOT NULL AND right(c.name, length(v_label || '（' || v_old || '）')) = v_label || '（' || v_old || '）'
          THEN left(c.name, length(c.name) - length('（' || v_old || '）')) || '（' || v_tname || '）'
        ELSE c.name END;
      UPDATE v3.conditions SET target_party_id = v_tid, name = v_name, updated_at = now() WHERE id = c.id;
      INSERT INTO v3.audit_events (actor, action, target_type, target_id, detail)
      VALUES ('sql:fix-kamigari', 'condition.update', 'condition', c.id,
              jsonb_build_object('mode', 'sql_fix', 'patch', jsonb_build_object('targetPartyId', v_tid, 'name', v_name),
                                 'from', jsonb_build_object('targetPartyId', c.target_party_id, 'name', c.name), 'reason', '版元を直す'));
      line := line || format(E'\n    版元 %s：%s → %s', COALESCE(c.condition_no, '#' || c.id::text), COALESCE(v_old, '一律'), v_tname);
      changed := changed + 1;
    END LOOP;

    -- 2. 発売日（紙の刊行物）。
    IF r.isbn IS NOT NULL THEN
      SELECT string_agg(w.title, '／') INTO v_list FROM v3.work_editions e JOIN v3.works w ON w.id = e.work_id
       WHERE replace(e.isbn, '-', '') = replace(r.isbn, '-', '') AND e.status = 'active' AND e.work_id <> v_work;
      IF v_list IS NOT NULL THEN RAISE EXCEPTION 'ISBN % はほかの作品の刊行物に付いています（%）', r.isbn, v_list; END IF;
    END IF;
    SELECT count(*), min(id) INTO v_n, v_ed FROM v3.work_editions
     WHERE work_id = v_work AND status = 'active' AND COALESCE(media, 'print') = 'print';
    IF v_n > 1 THEN
      SELECT min(id) INTO v_ed FROM v3.work_editions
       WHERE work_id = v_work AND status = 'active' AND COALESCE(media, 'print') = 'print' AND replace(isbn, '-', '') = replace(r.isbn, '-', '');
      IF v_ed IS NULL THEN
        RAISE EXCEPTION '%：紙の刊行物が % 行あり、ISBN % の行がありません。刊行物の画面で 1 行にしてから流してください', r.pubt, v_n, COALESCE(r.isbn, '（表に無し）');
      END IF;
    END IF;
    IF v_ed IS NULL THEN
      INSERT INTO v3.work_editions (work_id, publisher_party_id, relation, isbn, published_on, media, notes, created_by)
      VALUES (v_work, v_tid, 'sublicense', r.isbn, r.published_on, 'print', '神我狩の版元・発売日を直す（fix-kamigari）', 'sql:fix-kamigari')
      RETURNING id INTO v_ed;
      INSERT INTO v3.audit_events (actor, action, target_type, target_id, detail)
      VALUES ('sql:fix-kamigari', 'edition.create', 'work_edition', v_ed,
              jsonb_build_object('mode', 'sql_fix', 'workId', v_work, 'publisherPartyId', v_tid, 'publishedOn', r.published_on, 'isbn', r.isbn));
      line := line || format(E'\n    刊行物を足す：%s・%s%s', v_tname, r.published_on, CASE WHEN r.isbn IS NOT NULL THEN '・ISBN ' || r.isbn ELSE '' END);
      changed := changed + 1;
    ELSE
      SELECT e.*, p.name AS pub_name INTO d FROM v3.work_editions e LEFT JOIN v3.parties p ON p.id = e.publisher_party_id WHERE e.id = v_ed;
      IF d.published_on IS DISTINCT FROM r.published_on OR d.publisher_party_id IS DISTINCT FROM v_tid
         OR (d.isbn IS NULL AND r.isbn IS NOT NULL) THEN
        UPDATE v3.work_editions SET published_on = r.published_on, publisher_party_id = v_tid,
                                    isbn = COALESCE(isbn, r.isbn), updated_at = now() WHERE id = v_ed;
        INSERT INTO v3.audit_events (actor, action, target_type, target_id, detail)
        VALUES ('sql:fix-kamigari', 'edition.update', 'work_edition', v_ed,
                jsonb_build_object('mode', 'sql_fix',
                  'patch', jsonb_build_object('publishedOn', r.published_on, 'publisherPartyId', v_tid, 'isbn', COALESCE(d.isbn, r.isbn)),
                  'from', jsonb_build_object('publishedOn', d.published_on, 'publisherPartyId', d.publisher_party_id, 'isbn', d.isbn)));
        line := line || format(E'\n    刊行物：%s・%s → %s・%s', COALESCE(d.pub_name, '版元なし'), COALESCE(d.published_on::text, '日付なし'),
                               v_tname, r.published_on)
                     || CASE WHEN d.isbn IS NULL AND r.isbn IS NOT NULL THEN '（ISBN ' || r.isbn || ' を入れる）' ELSE '' END;
        changed := changed + 1;
      END IF;
      IF d.isbn IS NOT NULL AND r.isbn IS NOT NULL AND replace(d.isbn, '-', '') <> replace(r.isbn, '-', '') THEN
        line := line || format(E'\n    （確かめ）刊行物の ISBN は %s（表は %s。ISBN はそのまま）', d.isbn, r.isbn);
      END IF;
    END IF;

    -- 3. 著作権表示（今日時点の行を直す。履歴が無ければ発売日から効く行を足す）。
    SELECT id, copyright_notice INTO v_cid, v_cur FROM v3.work_credits
     WHERE work_id = v_work AND effective_from <= current_date ORDER BY effective_from DESC, id DESC LIMIT 1;
    IF v_cid IS NULL THEN
      SELECT copyright_notice INTO v_cur FROM v3.works WHERE id = v_work;
      IF v_cur IS DISTINCT FROM r.notice OR NOT EXISTS (SELECT 1 FROM v3.work_credits WHERE work_id = v_work) THEN
        INSERT INTO v3.work_credits (work_id, effective_from, edition, copyright_notice, third_party_rights, note, created_by)
        SELECT v_work, COALESCE(r.published_on, current_date), '初版', r.notice, w.third_party_rights, '著作権表示を直す（fix-kamigari）', 'sql:fix-kamigari'
          FROM v3.works w WHERE w.id = v_work
        ON CONFLICT (work_id, effective_from) DO UPDATE SET copyright_notice = EXCLUDED.copyright_notice;
        UPDATE v3.works SET copyright_notice = r.notice, updated_at = now() WHERE id = v_work;
        INSERT INTO v3.audit_events (actor, action, target_type, target_id, detail)
        VALUES ('sql:fix-kamigari', 'work.update', 'work', v_work,
                jsonb_build_object('mode', 'sql_fix', 'patch', jsonb_build_object('copyrightNotice', r.notice), 'from', jsonb_build_object('copyrightNotice', v_cur)));
        line := line || format(E'\n    著作権表示：%s → %s', COALESCE(v_cur, '空'), r.notice);
        changed := changed + 1;
      END IF;
    ELSIF v_cur IS DISTINCT FROM r.notice THEN
      UPDATE v3.work_credits SET copyright_notice = r.notice WHERE id = v_cid;
      UPDATE v3.works SET copyright_notice = r.notice, updated_at = now() WHERE id = v_work;
      INSERT INTO v3.audit_events (actor, action, target_type, target_id, detail)
      VALUES ('sql:fix-kamigari', 'work.update', 'work', v_work,
              jsonb_build_object('mode', 'sql_fix', 'patch', jsonb_build_object('copyrightNotice', r.notice), 'from', jsonb_build_object('copyrightNotice', v_cur), 'creditId', v_cid));
      line := line || format(E'\n    著作権表示：%s → %s', v_cur, r.notice);
      changed := changed + 1;
    END IF;

    IF changed > v_before THEN plan := plan || line; END IF;
  END LOOP;

  -- 4. 下書きの条件書の並び（発売日順・同じ日なら表の順）。ほかの作品の条件の位置は動かさない。
  FOR d IN
    SELECT DISTINCT doc.id, doc.document_no, doc.status FROM v3.documents doc
      JOIN v3.document_conditions dc ON dc.document_id = doc.id
      JOIN v3.conditions x ON x.id = dc.condition_id
     WHERE x.work_id IN (SELECT work_id FROM kmg) AND doc.status = 'draft'
  LOOP
    WITH mine AS (
      SELECT dc.condition_id, dc.line_no,
             row_number() OVER (ORDER BY k.published_on NULLS LAST, k.ord, dc.line_no) AS rk
        FROM v3.document_conditions dc JOIN v3.conditions x ON x.id = dc.condition_id JOIN kmg k ON k.work_id = x.work_id
       WHERE dc.document_id = d.id
    ), slots AS (SELECT line_no, row_number() OVER (ORDER BY line_no) AS rk FROM mine)
    SELECT count(*) FILTER (WHERE m.line_no <> s.line_no) INTO v_n FROM mine m JOIN slots s ON s.rk = m.rk;
    IF v_n > 0 THEN
      WITH mine AS (
        SELECT dc.condition_id, dc.line_no,
               row_number() OVER (ORDER BY k.published_on NULLS LAST, k.ord, dc.line_no) AS rk
          FROM v3.document_conditions dc JOIN v3.conditions x ON x.id = dc.condition_id JOIN kmg k ON k.work_id = x.work_id
         WHERE dc.document_id = d.id
      ), slots AS (SELECT line_no, row_number() OVER (ORDER BY line_no) AS rk FROM mine)
      UPDATE v3.document_conditions t SET line_no = s.line_no
        FROM mine m JOIN slots s ON s.rk = m.rk
       WHERE t.document_id = d.id AND t.condition_id = m.condition_id;
      plan := plan || format(E'\n□ 下書きの条件書 #%s：条件 %s 本の並びを発売日順（同じ日は表の順）にする', d.id, v_n);
      changed := changed + 1;
    END IF;
    -- 手入力の一覧（pub_titles）があれば、神我狩の行を同じ順に並べ直す（ほかの行の位置は動かさない）。
    IF EXISTS (SELECT 1 FROM v3.documents WHERE id = d.id AND jsonb_typeof(manual_inputs -> 'pub_titles') = 'array'
                                             AND jsonb_array_length(manual_inputs -> 'pub_titles') > 0) THEN
      WITH rows AS (
        SELECT t.v, t.i, k.ord, k.published_on
          FROM v3.documents doc, jsonb_array_elements(doc.manual_inputs -> 'pub_titles') WITH ORDINALITY AS t(v, i)
          LEFT JOIN kmg k ON regexp_replace(normalize(COALESCE(t.v ->> 'title', t.v ->> 'item_name', ''), NFKC), '[\s　]', '', 'g')
                           = regexp_replace(normalize((SELECT title FROM v3.works WHERE id = k.work_id), NFKC), '[\s　]', '', 'g')
         WHERE doc.id = d.id
      ), mine AS (
        SELECT v, i, row_number() OVER (ORDER BY published_on NULLS LAST, ord, i) AS rk FROM rows WHERE ord IS NOT NULL
      ), slots AS (SELECT i, row_number() OVER (ORDER BY i) AS rk FROM mine),
      placed AS (
        SELECT s.i, m.v FROM mine m JOIN slots s ON s.rk = m.rk
        UNION ALL SELECT i, v FROM rows WHERE ord IS NULL
      )
      SELECT count(*) FILTER (WHERE m.i <> s.i) INTO v_n FROM mine m JOIN slots s ON s.rk = m.rk;
      IF v_n > 0 THEN
        UPDATE v3.documents doc SET manual_inputs = jsonb_set(doc.manual_inputs, '{pub_titles}', (
          WITH rows AS (
            SELECT t.v, t.i, k.ord, k.published_on
              FROM jsonb_array_elements(doc.manual_inputs -> 'pub_titles') WITH ORDINALITY AS t(v, i)
              LEFT JOIN kmg k ON regexp_replace(normalize(COALESCE(t.v ->> 'title', t.v ->> 'item_name', ''), NFKC), '[\s　]', '', 'g')
                               = regexp_replace(normalize((SELECT title FROM v3.works WHERE id = k.work_id), NFKC), '[\s　]', '', 'g')
          ), mine AS (
            SELECT v, i, row_number() OVER (ORDER BY published_on NULLS LAST, ord, i) AS rk FROM rows WHERE ord IS NOT NULL
          ), slots AS (SELECT i, row_number() OVER (ORDER BY i) AS rk FROM mine),
          placed AS (
            SELECT s.i, m.v FROM mine m JOIN slots s ON s.rk = m.rk
            UNION ALL SELECT i, v FROM rows WHERE ord IS NULL
          )
          SELECT jsonb_agg(v ORDER BY i) FROM placed))
         WHERE doc.id = d.id;
        plan := plan || format(E'\n□ 下書きの条件書 #%s：手入力の一覧の神我狩の行 %s 行を同じ順に並べ直す', d.id, v_n);
        changed := changed + 1;
      END IF;
    END IF;
  END LOOP;
  FOR d IN
    SELECT DISTINCT doc.document_no FROM v3.documents doc
      JOIN v3.document_conditions dc ON dc.document_id = doc.id JOIN v3.conditions x ON x.id = dc.condition_id
     WHERE x.work_id IN (SELECT work_id FROM kmg) AND doc.status = 'issued' AND doc.document_no IS NOT NULL
  LOOP
    plan := plan || format(E'\n（決定済みの条件書 %s は変えません。直した値は、訂正版を作ると入ります）', d.document_no);
  END LOOP;

  plan := format('神我狩：直すところ %s か所', changed) || CASE WHEN plan = '' THEN E'\n  （直すものはありません）' ELSE plan END;
  IF dry THEN
    RAISE EXCEPTION USING MESSAGE = E'お試し：書き込みは取り消しました（write=1 を付けると書き込みます）。\n' || plan;
  END IF;
  RAISE WARNING E'書き込みました。\n%', plan;
END
$fix$;
