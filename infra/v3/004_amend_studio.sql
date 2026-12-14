-- =====================================================================
-- LegalBridge V3 スキーマの後追い変更（Cloud SQL Studio 用）
--
--   このファイルは自動生成。直さないこと。
--   直すのは infra/v3/004_amend.sql のほうで、そのあと
--     node infra/v3/tools/make-studio-sql.mjs
--   で作り直す。
--
--   使い方: Cloud SQL Studio のエディタに全部貼って実行する。
--           何度流しても同じ結果になる。
--   psql が使えるなら 004_amend.sql のほうを流すこと（確認の出力が読みやすい）。
-- =====================================================================

-- =====================================================================
-- LegalBridge V3 スキーマの後追い変更
--
--   001_schema.sql は CREATE TABLE IF NOT EXISTS で書いてあるので、
--   既に作られた表には流し直しても効かない。制約や列の変更はここに積む。
--   何度流しても同じ結果になるように書くこと。
--
--   実行: psql "$ADMIN_DSN" -f infra/v3/004_amend.sql
--   順番: 003_grants.sql の後、005_preflight.sql の前。
--   新しい表を足したときは 003_grants.sql も流し直すこと。
-- =====================================================================

BEGIN;

SET LOCAL search_path = v3, public;

-- ---------------------------------------------------------------------
-- A-001 メールのスレッドを案件に紐づけられるようにする
--
--   受信したメールから案件を起こしたとき、同じスレッドの続きが届いても
--   案件を二重に立てないために、スレッドIDを控える先が要る。
--   制約名は自動採番なので、名前を決め打ちにせず pg_constraint から引く。
-- ---------------------------------------------------------------------
DO $amend_matter_links$
DECLARE
  con   text;
  -- 'work' は案件の 2 つ目以降の作品（matters/write-service.ts。Studio 用は 156）。
  -- 156 だけにあって 004 に無かったので、本番から取り出した行が手元の定義で落ちていた。
  wanted constant text[] := ARRAY[
    'backlog_issue', 'document', 'agreement', 'condition', 'payment',
    'slack_thread', 'email_thread', 'work'];
BEGIN
  -- 既に email_thread と work を通す制約なら何もしない。
  IF EXISTS (
    SELECT 1 FROM pg_constraint c
     WHERE c.conrelid = 'v3.matter_links'::regclass
       AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) LIKE '%email_thread%'
       AND pg_get_constraintdef(c.oid) ~ '\mwork\M'
  ) THEN
    RAISE NOTICE 'A-001: 適用済み';
  ELSE
    SELECT c.conname INTO con
      FROM pg_constraint c
     WHERE c.conrelid = 'v3.matter_links'::regclass
       AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) LIKE '%target_type%'
     LIMIT 1;
    IF con IS NOT NULL THEN
      EXECUTE format('ALTER TABLE v3.matter_links DROP CONSTRAINT %I', con);
    END IF;
    EXECUTE format(
      'ALTER TABLE v3.matter_links ADD CONSTRAINT matter_links_target_type_check
         CHECK (target_type = ANY (%L::text[]))', wanted);
    RAISE NOTICE 'A-001: matter_links.target_type に email_thread と work を足した';
  END IF;
END
$amend_matter_links$;

-- ---------------------------------------------------------------------
-- A-002 予定明細に名前を持たせる
--
--   毎月28万円の1年契約は12行並ぶ。どの行が何月分かを人が読めるように
--   名前を持たせる（「2026年4月分」「第1回 着手金」）。期日から機械的に
--   導ける場合もあるが、着手金・中間金のような区切りは導けない。
-- ---------------------------------------------------------------------
ALTER TABLE v3.condition_schedules ADD COLUMN IF NOT EXISTS label text;

COMMENT ON COLUMN v3.condition_schedules.label IS
  '明細行の名前。「2026年4月分」「第1回 着手金」など。空なら期日から表示を作る。';

-- ---------------------------------------------------------------------
-- A-003 案件に「進め方」を持たせる
--
--   取引モデル（ライセンス／業務委託／文書作成）だけでは、実際に何をする
--   のかが決まらない。相手方の文書をレビューするのか、自社で一から書くの
--   か、ひな形から起こすのかで、最初にやることも要る材料も違う。
--
--     counterparty_review … 他社文書レビュー型（相手方の文書を受け取る）
--     own_draft           … 自社ドラフト型（一から書く）
--     own_template        … 自社テンプレートドラフト型（ひな形から起こす）
--
--   既存の案件は空のまま。決まっていないものを勝手に決めない。
-- ---------------------------------------------------------------------
ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS document_style text;

DO $amend_doc_style$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'v3.matters'::regclass
       AND conname = 'matters_document_style_check'
  ) THEN
    ALTER TABLE v3.matters ADD CONSTRAINT matters_document_style_check
      CHECK (document_style IS NULL OR document_style IN
             ('counterparty_review', 'own_draft', 'own_template'));
    RAISE NOTICE 'A-003: matters.document_style を足した';
  ELSE
    RAISE NOTICE 'A-003: 適用済み';
  END IF;
END
$amend_doc_style$;

COMMENT ON COLUMN v3.matters.document_style IS
  '進め方。counterparty_review=他社文書レビュー / own_draft=自社ドラフト / own_template=自社テンプレート。';

-- ---------------------------------------------------------------------
-- A-004: 契約変更の「いつから適用か」
--
-- 改訂すると旧版がその瞬間に死んで新版が生きる作りだったので、
-- 「2027-04-01 から料率が変わる」を記録できなかった。回避策は
-- 「その日まで改訂しないで覚えておく」しか無く、記録システムとして敗けている。
--
-- 契約期間（term_start / term_end）とは別の列にする。旧版の term_end を
-- 切ると、契約は 2029 年まで続くのに満了アラートが 2027 年に鳴り、
-- 権利包絡チェックも「許諾は 2027 年まで」と誤認する。
--
-- 未来の改訂は status='scheduled' で置く。active のまま2行あると、
-- conditions を status='active' で絞っている8箇所が同じ条件を二重に数える。
-- scheduled ならその8箇所を1行も触らずに済む。
-- ---------------------------------------------------------------------

ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS effective_from date;
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS series_id bigint;

COMMENT ON COLUMN v3.conditions.effective_from IS
  'この版が適用され始める日。契約期間（term_start）とは別。適用終了日は持たない（系列の次版の前日として導ける）。';
COMMENT ON COLUMN v3.conditions.series_id IS
  '改訂の系列。初版の id を全版が持つ。AGの消化累計も予定明細もこの単位で数える。';

-- status に 'scheduled' を足す。列内 CHECK は自動命名なので、名前を引いて張り替える。
DO $amend_cond_status$
DECLARE
  old_name text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint
              WHERE conrelid = 'v3.conditions'::regclass
                AND conname = 'conditions_status_chk') THEN
    RAISE NOTICE 'A-004: status の CHECK は適用済み';
  ELSE
    -- 先に新しい制約を張ってから古いものを外す。順番を逆にすると、
    -- その一瞬だけ status が無防備になる。
    ALTER TABLE v3.conditions ADD CONSTRAINT conditions_status_chk
      CHECK (status IN ('draft', 'active', 'scheduled', 'superseded', 'void'));

    SELECT c.conname INTO old_name
      FROM pg_constraint c
     WHERE c.conrelid = 'v3.conditions'::regclass
       AND c.contype = 'c'
       AND c.conname <> 'conditions_status_chk'
       AND pg_get_constraintdef(c.oid) LIKE '%status%'
       AND pg_get_constraintdef(c.oid) LIKE '%superseded%'
       AND pg_get_constraintdef(c.oid) NOT LIKE '%superseded_by_id%'
     LIMIT 1;
    IF old_name IS NOT NULL THEN
      EXECUTE format('ALTER TABLE v3.conditions DROP CONSTRAINT %I', old_name);
      RAISE NOTICE 'A-004: status の CHECK を張り替えた（旧 %）', old_name;
    ELSE
      RAISE NOTICE 'A-004: status の新しい CHECK を足した（旧制約は見つからず）';
    END IF;
  END IF;
END
$amend_cond_status$;

-- 予定の版は適用日が無いと意味を成さない。
DO $amend_cond_sched$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.conditions'::regclass
                    AND conname = 'conditions_scheduled_needs_date_chk') THEN
    ALTER TABLE v3.conditions ADD CONSTRAINT conditions_scheduled_needs_date_chk
      CHECK (status <> 'scheduled' OR effective_from IS NOT NULL);
    RAISE NOTICE 'A-004: 予定の版に適用日を必須にした';
  END IF;
END
$amend_cond_sched$;

-- 既存行の埋め戻し。適用開始日は契約の開始日と同じとみなす。
UPDATE v3.conditions SET effective_from = term_start
 WHERE effective_from IS NULL AND term_start IS NOT NULL;

-- 系列。誰からも superseded_by_id で指されていない行が初版で、そこから前へ辿る。
WITH RECURSIVE chain(id, series_id) AS (
  SELECT c.id, c.id
    FROM v3.conditions c
   WHERE NOT EXISTS (SELECT 1 FROM v3.conditions p WHERE p.superseded_by_id = c.id)
  UNION ALL
  SELECT c.superseded_by_id, ch.series_id
    FROM v3.conditions c
    JOIN chain ch ON c.id = ch.id
   WHERE c.superseded_by_id IS NOT NULL
)
UPDATE v3.conditions t SET series_id = ch.series_id
  FROM chain ch
 WHERE t.id = ch.id AND t.series_id IS DISTINCT FROM ch.series_id;

-- 以後に入る行にも必ず系列を持たせる。アプリだけでなく移行スクリプトや
-- 手で入れた行にも効かせたいので、書き手ごとの取りこぼしが無いトリガにする。
CREATE OR REPLACE FUNCTION v3.set_condition_series() RETURNS trigger
LANGUAGE plpgsql AS $set_series$
BEGIN
  IF NEW.series_id IS NULL THEN NEW.series_id := NEW.id; END IF;
  RETURN NEW;
END
$set_series$;

DROP TRIGGER IF EXISTS conditions_series_bi ON v3.conditions;
CREATE TRIGGER conditions_series_bi BEFORE INSERT ON v3.conditions
  FOR EACH ROW EXECUTE FUNCTION v3.set_condition_series();

CREATE INDEX IF NOT EXISTS conditions_series_idx
  ON v3.conditions (series_id, effective_from);

-- ---------------------------------------------------------------------
-- A-005: 文書の採番プレフィックスを埋め戻す
--
-- V1/V2 はプレフィックスをコード側の表（DOCUMENT_PREFIXES）に持ち、
-- document_templates.document_prefix は「上書きしたいときだけ入れる列」
-- として使っていた。040 の移行はその列だけを写したので、実際に値が
-- 入っていた5件を除く21件がプレフィックス無しで入った。
--
-- V3 の発行はプレフィックスをDBから引き、無ければ
-- 「採番プレフィックスが設定されていません」で止まる。つまり
-- 発注書も検収書も利用許諾料計算書も、本番では1枚も出せない状態だった。
--
-- V3 はこれをDBの側の事実として持つ（テンプレートを足すのにコード変更が
-- 要る状態にしない）。値は V1/V2 が実際に使っていたものと同じにする。
-- 本番には ARC-PO-2026-0115 や ARC-INS-2026-0031 が実在するので、
-- 違う記号を振ると同じ書類の番号が途中で変わる。
-- ---------------------------------------------------------------------

UPDATE v3.document_templates t SET number_prefix = m.prefix
  FROM (VALUES
    ('purchase_order',                        'PO'),
    ('intl_purchase_order',                   'IPO'),
    ('inspection_certificate',                'INS'),
    ('license_master',                        'LIC'),
    ('individual_license_terms',              'ILT'),
    ('individual_license_terms_v3',           'ILT'),
    ('royalty_statement',                     'ROY'),
    ('service_master',                        'SVC'),
    ('pub_master_individual',                 'PUB'),
    ('pub_master_corporate',                  'PUB'),
    ('pub_license_terms',                     'PUBT'),
    ('pub_additional_terms',                  'PUBA'),
    ('sales_master_buyer',                    'SAL'),
    ('sales_master_credit',                   'SAL'),
    ('sales_master_standard',                 'SAL'),
    ('maintenance_spec',                      'MNT'),
    ('legal_response',                        'LG'),
    -- 汎用法務文書。V1 でも採番記号が無く、一度も発行できなかった。
    -- 法務回答書と同じ連番に載せる。
    ('legal_freeform',                        'LG'),
    ('notice_consent_personal_info_freelance','PR'),
    ('nda',                                   'NDA'),
    ('payment_notice',                        'PAY'),
    ('invoice',                               'INV')
  ) AS m(template_key, prefix)
 WHERE t.template_key = m.template_key
   AND COALESCE(btrim(t.number_prefix), '') = '';

-- ---------------------------------------------------------------------
-- A-006: 予定明細に支払期日を足す
--
-- due_on は「その回が発生する予定日」として作ってあり（実績にするときの
-- 発生日の既定値になる）、支払う日ではなかった。ところが列名も画面の見出しも
-- 「期日」で、期限一覧にも「期日」として並ぶ。並ぶ他のもの（支払・契約満了・
-- タスク）は全部「その日までにやること」なので、支払期日と読めてしまう。
--
-- 意味の違う2つを1列に載せていたのが原因なので、列を分ける。
-- 支払期日は payment_terms（「検収月の翌月末払い」など）から導く。
-- ---------------------------------------------------------------------

ALTER TABLE v3.condition_schedules ADD COLUMN IF NOT EXISTS pay_on date;

COMMENT ON COLUMN v3.condition_schedules.due_on IS
  'その回が発生する予定日。実績にするときの発生日の既定値になる。支払期日は pay_on。';
COMMENT ON COLUMN v3.condition_schedules.pay_on IS
  '支払期日。期限一覧にはこちらを出す（無ければ due_on）。';

-- 期限一覧は支払期日のほうを出す。
CREATE OR REPLACE VIEW v3.v_deadlines AS
SELECT 'matter'::text AS source, m.id AS ref_id, m.matter_no AS ref_no,
       m.title, m.due_on AS due_on, m.status
  FROM v3.matters m
 WHERE m.due_on IS NOT NULL AND m.status NOT IN ('done', 'canceled')
UNION ALL
SELECT 'agreement', a.id, a.agreement_no, a.title,
       CASE WHEN a.auto_renewal AND a.renewal_notice_months IS NOT NULL
            THEN a.expires_on - (a.renewal_notice_months || ' months')::interval
            ELSE a.expires_on END::date,
       a.status
  FROM v3.agreements a
 WHERE a.expires_on IS NOT NULL AND a.status = 'executed'
UNION ALL
SELECT 'payment', p.id, p.payment_no,
       COALESCE(pt.name, '') || ' への支払', p.due_on, p.status
  FROM v3.payments p
  LEFT JOIN v3.parties pt ON pt.id = p.party_id
 WHERE p.due_on IS NOT NULL AND p.status IN ('planned', 'approved')
UNION ALL
SELECT 'schedule', s.id, c.condition_no, c.name, COALESCE(s.pay_on, s.due_on), c.status
  FROM v3.condition_schedules s
  JOIN v3.conditions c ON c.id = s.condition_id
 WHERE COALESCE(s.pay_on, s.due_on) IS NOT NULL AND c.status = 'active'
UNION ALL
SELECT 'task', t.id, m.matter_no, t.title,
       (t.due_at AT TIME ZONE 'Asia/Tokyo')::date, t.status
  FROM v3.tasks t
  JOIN v3.matters m ON m.id = t.matter_id
 WHERE t.due_at IS NOT NULL AND t.status <> 'done';

-- ---------------------------------------------------------------------
-- A-007: 口座情報を読めるようにする
--
-- 支払通知書・請求書は振込先が無いと書類として成立しない。読み取りだけ
-- 開ける。書き込みは閉じたまま（口座の改ざんを防ぐ）。
--
-- 返す経路は requireRole("admin","legal") の下にだけ置いてある。ただし
-- AUTH_MODE=disabled のあいだは入れた人が全員 admin になるので、
-- 「アプリに入れる人＝口座を見られる人」であることを承知して運用する。
-- 閉じ直すときは REVOKE SELECT ON v3.party_bank_accounts。
-- ---------------------------------------------------------------------

GRANT SELECT ON v3.party_bank_accounts TO legalbridge_v3_runtime;

-- ---------------------------------------------------------------------
-- A-008: 書類に載る連絡先を持たせる（住所・電話）
--
-- V1 の vendors は住所と電話を持っていて、契約書・発注書・検収書の本文が
-- それを差していた（field_schema の dbField: vendor.address ほか）。V3 の
-- parties にその列が無かったので、住所欄のある書類は必ず手入力になっていた。
-- staff.phone も同じ理由で足す（担当者連絡先を出す本文がある）。
--
-- 値は移行元から埋め戻す。public は読むだけ。
-- ---------------------------------------------------------------------

ALTER TABLE v3.parties ADD COLUMN IF NOT EXISTS address text;
ALTER TABLE v3.parties ADD COLUMN IF NOT EXISTS phone   text;
ALTER TABLE v3.parties ADD COLUMN IF NOT EXISTS email   text;
ALTER TABLE v3.staff   ADD COLUMN IF NOT EXISTS phone   text;

DO $a008$
BEGIN
  IF to_regclass('public.vendors') IS NOT NULL THEN
    UPDATE v3.parties p
       SET address = COALESCE(p.address, NULLIF(v.address, '')),
           phone   = COALESCE(p.phone,   NULLIF(v.phone, '')),
           email   = COALESCE(p.email,   NULLIF(v.email, ''))
      FROM public.vendors v
     WHERE v.id = p.legacy_id
       AND (p.address IS NULL OR p.phone IS NULL OR p.email IS NULL);
  END IF;
  IF to_regclass('public.staff') IS NOT NULL THEN
    UPDATE v3.staff s
       SET phone = NULLIF(ps.phone, '')
      FROM public.staff ps
     WHERE ps.id = s.legacy_id AND s.phone IS NULL;
  END IF;
END
$a008$;

-- ---------------------------------------------------------------------
-- A-009: 自社プロファイルを移す
--
-- 発注書は PARTY_A_NAME / PARTY_A_ADDRESS / PARTY_A_REP を必須にしていて、
-- 計算書は licensee / COMPANY_ADDRESS / COMPANY_TEL / COMPANY_INVOICE_NO を
-- 差している。どれも V1 の app_settings（COMPANY_* キー）から来ていたが、
-- V3 へは移していなかったので全部空欄だった。
--
-- V3 は settings.value に1件のJSONで持つ（アプリはこの形で読む）。
-- キー名は V1 の CompanyProfile と同じにする。
-- ---------------------------------------------------------------------

DO $a009$
DECLARE
  v jsonb := '{}'::jsonb;
  pair record;
BEGIN
  IF to_regclass('public.app_settings') IS NOT NULL THEN
    FOR pair IN
      SELECT k.field, s.value
        FROM (VALUES
          ('name',       'COMPANY_NAME'),
          ('nameKana',   'COMPANY_NAME_KANA'),
          ('postalCode', 'COMPANY_POSTAL_CODE'),
          ('address',    'COMPANY_ADDRESS'),
          ('tel',        'COMPANY_TEL'),
          ('fax',        'COMPANY_FAX'),
          ('rep',        'COMPANY_REPRESENTATIVE'),
          ('invoiceNo',  'COMPANY_INVOICE_NO'),
          ('bankInfo',   'COMPANY_BANK_INFO'),
          ('sealNote',   'COMPANY_SEAL_NOTE')
        ) AS k(field, key)
        JOIN public.app_settings s ON s.key = k.key
    LOOP
      IF NULLIF(btrim(pair.value #>> '{}'), '') IS NOT NULL THEN
        v := v || jsonb_build_object(pair.field, btrim(pair.value #>> '{}'));
      END IF;
    END LOOP;
  END IF;

  -- V1 のハードコード既定（master-data/repository.ts 旧 companyProfile()）。
  -- 設定が未整備でも自社名と住所と代表者は書類に載る。
  v := jsonb_build_object(
         'name', '株式会社アークライト',
         'address', '東京都千代田区神田小川町1-2 風雲堂ビル2階',
         'rep', '代表取締役　青柳 昌行'
       ) || v;

  INSERT INTO v3.settings (key, value, updated_by)
  VALUES ('company_profile', v, 'A-009')
  ON CONFLICT (key) DO UPDATE
    -- すでに入っているものが正。足りないキーだけ埋める。
    SET value = EXCLUDED.value || v3.settings.value, updated_at = now();
END
$a009$;

-- ---------------------------------------------------------------------
-- A-010: 中身の無い口座の行を片づける
--
-- V1 のフォームは口座種別に「普通」を初期値で入れていた。銀行名も口座番号も
-- 名義も入れずに保存された取引先が、口座種別だけを持つ行として移ってきた
-- （移行直後で98件）。支払える情報が1つも無いので口座ではない。
--
-- 残しておくと、その取引先の検収書・支払通知書に「振込先: 普通」とだけ
-- 出る。空欄より悪い（振込先があるように見える）。
--
-- 消すのは「銀行名・支店名・口座番号・名義がすべて空」の行だけ。
-- 1つでも入っていれば残す（海外の銀行名だけ、のような行は情報として有効）。
-- ---------------------------------------------------------------------

DO $a010$
DECLARE
  removed int;
BEGIN
  WITH gone AS (
    DELETE FROM v3.party_bank_accounts
     WHERE bank_name IS NULL AND branch_name IS NULL
       AND account_number IS NULL AND account_holder_kana IS NULL
    RETURNING 1
  )
  SELECT count(*) INTO removed FROM gone;
  IF removed > 0 THEN
    RAISE NOTICE 'A-010: 中身の無い口座を % 件消した', removed;
  ELSE
    RAISE NOTICE 'A-010: 消すものは無い';
  END IF;
END
$a010$;

-- ---------------------------------------------------------------------
-- A-011: 訂正の理由を文書に持たせる
--
-- 差し替えは「元を無効にする」→「新しく作る」の2手でやるものではなく、
-- 訂正版を発行した瞬間に元が退く1手であるべき。その理由は版と版の関係に
-- 属するので、supersedes_id を持つ側（新しい版）に置く。
--
-- これまで理由は audit_events にしか残らず、版の履歴に出せなかった。
-- ---------------------------------------------------------------------

ALTER TABLE v3.documents ADD COLUMN IF NOT EXISTS supersede_reason text;
COMMENT ON COLUMN v3.documents.supersede_reason IS
  'なぜ前の版を差し替えたか。supersedes_id と対で持つ。';

-- ---------------------------------------------------------------------
-- A-012: 欠けた振込先を不整合として上げる
--
-- A-010 で「中身が1つも無い口座」は消したが、一部だけ入っている口座は
-- 残した（海外の銀行名だけ、のような行は情報として有効なので）。
-- ところが検収書・支払通知書は BANK_NAME / BRANCH_NAME / ACCOUNT_NUMBER /
-- ACCOUNT_HOLDER_KANA をそのまま差し込むので、欠けたぶんは空欄で出る。
-- 実際「口座番号と名義だけ」の振込先が載った書類が発行された。
--
-- 気づく先が無いのが問題なので、運用＞データ品質に出す。V1 の vendors から
-- そのまま移ったもので、V1 でも同じ欠け方をしていた（移行での欠落ではない）。
--
-- 口座種別は「普通」を書かない運用もあるので必須にしない。
-- 銀行名・支店名・口座番号・名義の4つが揃って初めて振り込める。
-- ---------------------------------------------------------------------

INSERT INTO v3.data_quality_issues (rule_code, target_type, target_id, severity, detail)
SELECT 'PARTY_BANK_INCOMPLETE', 'party', b.party_id,
       -- 口座番号か名義が無いものは振り込めない。銀行名だけの欠けより重い。
       CASE WHEN b.account_number IS NULL OR b.account_holder_kana IS NULL
            THEN 'high' ELSE 'medium' END,
       jsonb_build_object(
         'partyName', p.name,
         'missing', (SELECT jsonb_agg(x) FROM unnest(ARRAY[
            CASE WHEN b.bank_name           IS NULL THEN '銀行名'   END,
            CASE WHEN b.branch_name         IS NULL THEN '支店名'   END,
            CASE WHEN b.account_number      IS NULL THEN '口座番号' END,
            CASE WHEN b.account_holder_kana IS NULL THEN '名義'     END
         ]) AS x WHERE x IS NOT NULL))
  FROM v3.party_bank_accounts b
  JOIN v3.parties p ON p.id = b.party_id
 WHERE b.bank_name IS NULL OR b.branch_name IS NULL
    OR b.account_number IS NULL OR b.account_holder_kana IS NULL
ON CONFLICT (rule_code, target_type, target_id) DO UPDATE SET
  severity = EXCLUDED.severity, detail = EXCLUDED.detail, detected_at = now();

-- 埋まったものは閉じる。人が直したあとも開いたままだと、一覧が信用されなくなる。
UPDATE v3.data_quality_issues q
   SET status = 'resolved', resolved_at = now()
 WHERE q.rule_code = 'PARTY_BANK_INCOMPLETE' AND q.status = 'open'
   AND NOT EXISTS (
     SELECT 1 FROM v3.party_bank_accounts b
      WHERE b.party_id = q.target_id
        AND (b.bank_name IS NULL OR b.branch_name IS NULL
             OR b.account_number IS NULL OR b.account_holder_kana IS NULL));

-- ---------------------------------------------------------------------
-- A-013: 取引先の口座を V3 から直せるようにする
--
-- 移行してきた 2498 件の口座のうち 460 件が口座番号か名義を欠いていて、
-- そのままでは振り込めない。うち 383 件は名義（カナ）だけが無い。
-- 突き合わせた結果、V1 の元データが同じ形で（欠けの数が V1 と完全に一致）、
-- 移行の取りこぼしではなかった。直す先がどこかに要る。
--
-- 開けるのは INSERT と UPDATE だけ。DELETE は与えない（行ごと消す操作は
-- 用意していない。使わない口座は各欄を空にする）。
-- 触れる経路は取引先の画面1つだけで、requireRole("admin","legal") の下に置く。
-- 変更は audit_events に残す。
--
-- 003_grants.sql も同じ内容に直してある。新規に立てるときはそちらが効く。
-- ここは既に立っているデータベース用。
-- ---------------------------------------------------------------------

GRANT INSERT, UPDATE ON v3.party_bank_accounts TO legalbridge_v3_runtime;

-- ---------------------------------------------------------------------
-- A-014: 空白だけの値を NULL に揃える
--
-- 検収書の【ご連絡先】が空欄になる件を追ったとき、staff.email が
-- 空白だけの文字列だった。アプリは str() が btrim して判定するので
-- 「空」として扱い、書類には何も出ない。ところが SQL で
-- `email IS NULL` を探しても引っかからないので、DB を見た人は
-- 「入っているのに出ない」と読んでしまう。
--
-- 移行は NULLIF(x, '') で入れたが、これは空文字だけを NULL にする。
-- V1 側に ' ' のような空白入りが残っていると素通りする。
--
-- 揃えるのは、書類に差し込む項目だけ。意味は変わらない
-- （アプリはどちらも「空」として扱う）。
-- ---------------------------------------------------------------------

UPDATE v3.staff SET email = NULL       WHERE email IS NOT NULL      AND btrim(email) = '';
UPDATE v3.staff SET department = NULL  WHERE department IS NOT NULL AND btrim(department) = '';
UPDATE v3.staff SET phone = NULL       WHERE phone IS NOT NULL      AND btrim(phone) = '';

UPDATE v3.parties SET address = NULL WHERE address IS NOT NULL AND btrim(address) = '';
UPDATE v3.parties SET phone   = NULL WHERE phone   IS NOT NULL AND btrim(phone) = '';
UPDATE v3.parties SET email   = NULL WHERE email   IS NOT NULL AND btrim(email) = '';

UPDATE v3.party_contacts SET name = NULL  WHERE name IS NOT NULL  AND btrim(name) = '';
UPDATE v3.party_contacts SET email = NULL WHERE email IS NOT NULL AND btrim(email) = '';
UPDATE v3.party_contacts SET phone = NULL WHERE phone IS NOT NULL AND btrim(phone) = '';

UPDATE v3.party_bank_accounts SET bank_name = NULL
 WHERE bank_name IS NOT NULL AND btrim(bank_name) = '';
UPDATE v3.party_bank_accounts SET branch_name = NULL
 WHERE branch_name IS NOT NULL AND btrim(branch_name) = '';
UPDATE v3.party_bank_accounts SET account_type = NULL
 WHERE account_type IS NOT NULL AND btrim(account_type) = '';
UPDATE v3.party_bank_accounts SET account_number = NULL
 WHERE account_number IS NOT NULL AND btrim(account_number) = '';
UPDATE v3.party_bank_accounts SET account_holder_kana = NULL
 WHERE account_holder_kana IS NOT NULL AND btrim(account_holder_kana) = '';

-- ---------------------------------------------------------------------
-- A-015: 案件のやり取りを証憑として残す
--
-- 案件では担当者との Slack のやり取り、メールの送受信、ファイルの受け渡しを
-- 記録したい。これまで送信は audit_events に、受信メールは matter_links の
-- snapshot に、Slack の受信はどこにも残っていなかった。
--
-- 1本の表にまとめる。本文と生の payload（evidence）をそのまま持ち、
-- 追記だけ（UPDATE / DELETE は与えない）。外部側の ID（Slack の ts、
-- Gmail の message id、Drive の file id）で重複を弾く。
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS v3.matter_communications (
  id           bigserial PRIMARY KEY,
  matter_id    bigint NOT NULL REFERENCES v3.matters(id) ON DELETE CASCADE,
  channel      text NOT NULL CHECK (channel IN ('slack', 'email', 'cloudsign', 'drive', 'note')),
  -- in=受け取った / out=送った / note=記録だけ
  direction    text NOT NULL CHECK (direction IN ('in', 'out', 'note')),
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  -- 送った人（out）／差出人（in）／書いた人（note）
  actor        text NOT NULL,
  -- 相手。Slack のチャンネル・ユーザー、メールの宛先や差出人
  counterpart  text,
  subject      text,
  body         text,
  -- 外部側の ID。Slack の ts、Gmail の message id、Drive の file id
  external_ref text,
  external_url text,
  document_id  bigint REFERENCES v3.documents(id),
  -- 証憑。webhook の生の payload、送信のレシート、添付の一覧
  evidence     jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE v3.matter_communications IS
  '案件のやり取り（Slack・メール・CloudSign・Drive・メモ）。追記専用。evidence に生の記録を持つ。';
CREATE INDEX IF NOT EXISTS matter_communications_matter_idx
  ON v3.matter_communications (matter_id, occurred_at DESC);
-- 同じ Slack メッセージ・同じメールを二度記録しない。
CREATE UNIQUE INDEX IF NOT EXISTS matter_communications_ref_uq
  ON v3.matter_communications (channel, external_ref) WHERE external_ref IS NOT NULL;

-- 追記だけ。003_grants.sql も同じ内容にしてある。
-- 本番は既定の権限（ALTER DEFAULT PRIVILEGES）で新しい表に INSERT/UPDATE/DELETE が
-- 付く設定になっていて、CREATE TABLE の時点で UPDATE と DELETE も付いてしまった
-- （2026-09-09 の確認で判明）。GRANT だけでは足りないので、明示的に剥がす。
REVOKE ALL ON v3.matter_communications FROM legalbridge_v3_runtime;
GRANT SELECT, INSERT ON v3.matter_communications TO legalbridge_v3_runtime;
GRANT USAGE, SELECT ON SEQUENCE v3.matter_communications_id_seq TO legalbridge_v3_runtime;

-- ---------------------------------------------------------------------
-- A-016: 発注書の一括作成（束）
--
-- 1つの案件に関わる発注先すべてに、CSV から発注書の下書きをまとめて起こす。
-- 行ごとに条件明細を作ってから文書を起こすので、一括で作った発注書も
-- 普通の発注書と同じ扱い。ここでは「束」を持つ表と、文書に束の ID を足す。
-- 束の結果（どの取引先を飛ばしたか・何を作ったか）は result に残す。
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS v3.document_batches (
  id              bigserial PRIMARY KEY,
  template_key    text NOT NULL,
  matter_id       bigint REFERENCES v3.matters(id),
  source_filename text,
  row_count       int NOT NULL DEFAULT 0,
  created_by      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  -- 束ごとの結果。取引先・条件明細・文書・飛ばした理由
  result          jsonb NOT NULL DEFAULT '[]'::jsonb
);
COMMENT ON TABLE v3.document_batches IS
  '文書の一括作成の束。CSV 1ファイル = 1束。文書は documents.batch_id で束に属する。';
ALTER TABLE v3.documents ADD COLUMN IF NOT EXISTS batch_id bigint REFERENCES v3.document_batches(id);
CREATE INDEX IF NOT EXISTS documents_batch_idx ON v3.documents (batch_id) WHERE batch_id IS NOT NULL;

REVOKE ALL ON v3.document_batches FROM legalbridge_v3_runtime;
GRANT SELECT, INSERT, UPDATE ON v3.document_batches TO legalbridge_v3_runtime;
GRANT USAGE, SELECT ON SEQUENCE v3.document_batches_id_seq TO legalbridge_v3_runtime;

-- ---------------------------------------------------------------------
-- A-017: 条件明細に「仕様・成果物」と「成果物の帰属先」を持たせる
--
-- 発注書・検収書の明細は行ごとに 仕様・成果物 と 成果物の帰属先 を印字するが、
-- 条件明細にその欄が無く、備考を仕様の代わりに使い、帰属先は文書側で毎回
-- 入れていた。条件で持てば、そこから出る書類の行が自動で埋まる。
-- ---------------------------------------------------------------------

ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS spec text;
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS deliverable_ownership text;
DO $amend_ownership$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.conditions'::regclass
                    AND conname = 'conditions_deliverable_ownership_chk') THEN
    ALTER TABLE v3.conditions ADD CONSTRAINT conditions_deliverable_ownership_chk
      CHECK (deliverable_ownership IS NULL OR deliverable_ownership IN ('orderer', 'contractor'));
  END IF;
END
$amend_ownership$;
COMMENT ON COLUMN v3.conditions.spec IS
  '仕様・成果物。発注書・検収書の明細の「仕様・成果物」に出る。';
COMMENT ON COLUMN v3.conditions.deliverable_ownership IS
  '成果物の帰属先。orderer=発注者（譲渡型）/ contractor=受注者（利用許諾型）。';

-- ---------------------------------------------------------------------
-- A-018: 実績に、検収書がそのまま使う項目を持たせる
--
-- 検収書は実績1件が明細1行になる。ところが行に出る「成果物・業務内容」は
-- 条件の名前しか使えず、分納の回ごとに違う成果物を書けなかった。検収日・
-- 検収者も文書を作るたびに人が入れていた。実績は「いつ・何を・誰が検収したか」
-- の記録なので、そこに置けば書類は写すだけで済む。
-- ---------------------------------------------------------------------

ALTER TABLE v3.condition_events ADD COLUMN IF NOT EXISTS deliverable    text;
ALTER TABLE v3.condition_events ADD COLUMN IF NOT EXISTS inspected_on   date;
ALTER TABLE v3.condition_events ADD COLUMN IF NOT EXISTS inspector_dept text;
ALTER TABLE v3.condition_events ADD COLUMN IF NOT EXISTS inspector_name text;

COMMENT ON COLUMN v3.condition_events.deliverable IS
  'この回の成果物・業務内容。空なら条件の名前を使う。検収書の明細の1列目。';
COMMENT ON COLUMN v3.condition_events.inspected_on IS
  '検収日。空なら発生日（納品日）を使う。';
COMMENT ON COLUMN v3.condition_events.inspector_dept IS
  '検収者の部署。空なら案件の担当者から引く。';
COMMENT ON COLUMN v3.condition_events.inspector_name IS
  '検収者の氏名。空なら案件の担当者から引く。';

-- ---------------------------------------------------------------------
-- A-019: 条件に「外部の発注番号」を持たせる
--
-- 検収書の発注番号は、その条件から V3 で出した発注書の番号を使う。ところが
-- V1・V2 で出した発注書や紙で交わした発注書は V3 に文書として無いので、
-- 引ける元が無く空欄になる。V3 で出した発注書があればそちらが正しいので、
-- ここは「無いときに使う番号」。移行した条件はほとんどがこちら。
-- ---------------------------------------------------------------------

ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS order_no text;

COMMENT ON COLUMN v3.conditions.order_no IS
  '外部で出した発注書の番号。V3 で出した発注書が紐づいていればそちらを優先する。';

-- ---------------------------------------------------------------------
-- A-020: 1枚の計算書に、条件ごとの計算書行を持てるようにする
--
-- 作品ひとつに取引モデルが何本もある（自社製造・自社販売、再許諾…）とき、
-- 相手先に出す計算書は1枚で、中は取引モデルごとの内訳になる。V1・V2 も
-- そうしていた。ところが statements.document_id が UNIQUE だったため、
-- 1枚の文書に結べる計算書は1本だけで、条件ごとに紙を出すしかなかった。
--
-- 計算は条件ごとに行う（料率も MG・AG も条件ごとに違う）ので、計算書も
-- 条件ごとに1本のまま。1枚に束ねるのは印字と支払のまとめ方だけ。
-- 同じ条件を同じ文書に二重に結ぶのは引き続き禁じる（支払が倍になる）。
-- ---------------------------------------------------------------------

ALTER TABLE v3.statements DROP CONSTRAINT IF EXISTS statements_document_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS statements_document_condition_uq
  ON v3.statements (document_id, condition_id);
CREATE INDEX IF NOT EXISTS statements_document_idx ON v3.statements (document_id);

COMMENT ON COLUMN v3.statements.document_id IS
  'この計算書を載せた文書。1枚の文書に条件のぶんだけ行が並ぶ（条件ごとに1本）。';

-- ---------------------------------------------------------------------
-- A-021: 定型文（V2 の text_snippets を V3 へ）
--
-- 許諾範囲・特約・業務明細のような長文は、毎回ゼロから書くものではなく、
-- 全社で決めた言い回しを選んで貼るもの。V2 は V1 の text_snippets を
-- 共有の定型文集として持ち、文書作成の長文欄から別タブで開いてコピペして
-- いた（Phase 16-1・grant 045）。V3 はこれを移していなかったので、
-- 許諾範囲が各人の記憶頼みの自由記載になっていた。
--
-- V3 の runtime は public に一切の権限が無い（V1 を触らない前提）ので、
-- V1 の表をそのまま読むことはできない。v3 に同じ形の表を作って中身を写す。
-- 以後の追加・修正は V3 側で行う（V1 へは戻らない）。
--
-- 消すのは is_active=false の論理削除。書類に貼った文面の出どころが
-- 消えると、あとから「どの版を貼ったのか」を辿れなくなる。
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS v3.text_snippets (
  id         bigserial PRIMARY KEY,
  -- scope=許諾範囲 は V3 で足した区分。V1 に無い区分の行は other に寄せる。
  category   text NOT NULL DEFAULT 'special_terms'
             CHECK (category IN ('special_terms', 'work_item', 'scope', 'other')),
  title      text NOT NULL CHECK (btrim(title) <> ''),
  body       text NOT NULL DEFAULT '',
  sort_order int NOT NULL DEFAULT 0,
  is_active  boolean NOT NULL DEFAULT true,
  legacy_id  bigint UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE v3.text_snippets IS
  '定型文。文書の長文欄（許諾範囲・特約・仕様）へ貼るための全社共有の文面。論理削除のみ。';

CREATE INDEX IF NOT EXISTS text_snippets_active_idx
  ON v3.text_snippets (category, sort_order, id) WHERE is_active;

-- V1（public.text_snippets・V1 移行 0151）から写す。legacy_id で冪等。
-- V1 側で直したものを拾い直せるように、上書きで合わせる。V3 で足した行は
-- legacy_id が NULL なので、この文では触らない。
DO $a021$
BEGIN
  IF to_regclass('public.text_snippets') IS NOT NULL THEN
    INSERT INTO v3.text_snippets (category, title, body, sort_order, is_active, legacy_id)
    SELECT CASE WHEN t.category IN ('special_terms', 'work_item', 'scope', 'other')
                THEN t.category ELSE 'other' END,
           btrim(t.title),
           COALESCE(t.body, ''),
           COALESCE(t.sort_order, 0),
           COALESCE(t.is_active, true),
           t.id
      FROM public.text_snippets t
     WHERE COALESCE(btrim(t.title), '') <> ''
    ON CONFLICT (legacy_id) DO UPDATE SET
      category   = EXCLUDED.category,
      title      = EXCLUDED.title,
      body       = EXCLUDED.body,
      sort_order = EXCLUDED.sort_order,
      is_active  = EXCLUDED.is_active,
      updated_at = now();
  END IF;
END
$a021$;

-- 読みは全員、書きは admin/legal（アプリ側で絞る）。消す操作は持たせない。
-- 本番は既定の権限で新しい表に DELETE まで付いてしまうので、明示的に剥がす
-- （A-015 と同じ事情）。003_grants.sql も同じ内容にしてある。
REVOKE ALL ON v3.text_snippets FROM legalbridge_v3_runtime;
GRANT SELECT, INSERT, UPDATE ON v3.text_snippets TO legalbridge_v3_runtime;
GRANT USAGE, SELECT ON SEQUENCE v3.text_snippets_id_seq TO legalbridge_v3_runtime;

-- ---------------------------------------------------------------------
-- A-022: 単価・個数・契約形式・役務提供期間を、条件と予定と実績に持たせる
--
-- どれも「文書を作るときのフォームにだけ」あった。つまり紙を作る直前に
-- 人が入れ直すしかなく、条件にも予定にも実績にも残らない。同じ相手に
-- 毎月出す書類でも毎回入れ直しになり、入れ忘れれば黙って空欄で出る。
-- 経理提出用の単価の列が全部空だったのも、元をたどるとこれ。
--
-- 契約形式（請負・委任）は payment_terms とは別の列にする。payment_terms は
-- 「月末締め翌月末払い」を読んで支払期日を出すのに使っている。同じ列に
-- 「請負」と書くと読めず、支払期日の自動計算が黙って効かなくなる。
-- V1・V2 から引き継いだ「契約種別・支払条件」という1つの欄が、
-- 実際には2つの別のことを指していた。
--
-- 役務提供期間は定期払いの回に持たせる。毎月の顧問料は「何月分か」が
-- 金額と同じくらい大事で、これまでは名前（2026年4月分）の文字列しか
-- 無かったので、締めのずれを機械では確かめられなかった。
-- ---------------------------------------------------------------------

ALTER TABLE v3.conditions          ADD COLUMN IF NOT EXISTS quantity      numeric(14,4);
ALTER TABLE v3.conditions          ADD COLUMN IF NOT EXISTS contract_form text;
ALTER TABLE v3.condition_schedules ADD COLUMN IF NOT EXISTS contract_form text;
ALTER TABLE v3.condition_schedules ADD COLUMN IF NOT EXISTS service_from  date;
ALTER TABLE v3.condition_schedules ADD COLUMN IF NOT EXISTS service_to    date;
ALTER TABLE v3.condition_events    ADD COLUMN IF NOT EXISTS contract_form text;
ALTER TABLE v3.condition_events    ADD COLUMN IF NOT EXISTS service_from  date;
ALTER TABLE v3.condition_events    ADD COLUMN IF NOT EXISTS service_to    date;

COMMENT ON COLUMN v3.conditions.quantity IS
  '個数。単価と組で持つ。単価×個数を定額の既定値にする（人が上書きできる）。';
COMMENT ON COLUMN v3.conditions.contract_form IS
  '契約形式（請負・委任・準委任など）。支払条件（payment_terms）とは別。';
COMMENT ON COLUMN v3.condition_schedules.contract_form IS
  'その回の契約形式。空なら条件のものを使う。';
COMMENT ON COLUMN v3.condition_schedules.service_from IS
  '役務提供期間の開始。定期払いの回で使う。';
COMMENT ON COLUMN v3.condition_schedules.service_to IS
  '役務提供期間の終了。定期払いの締め日の既定値になる。';
COMMENT ON COLUMN v3.condition_events.contract_form IS
  'その実績の契約形式。空なら予定・条件のものを使う。';

-- 期間の前後が逆の行を作らせない。定期の締めを機械で確かめられるようにする。
DO $a022$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.condition_schedules'::regclass
                    AND conname = 'condition_schedules_service_span_chk') THEN
    ALTER TABLE v3.condition_schedules ADD CONSTRAINT condition_schedules_service_span_chk
      CHECK (service_to IS NULL OR service_from IS NULL OR service_to >= service_from);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.condition_events'::regclass
                    AND conname = 'condition_events_service_span_chk') THEN
    ALTER TABLE v3.condition_events ADD CONSTRAINT condition_events_service_span_chk
      CHECK (service_to IS NULL OR service_from IS NULL OR service_to >= service_from);
  END IF;
END
$a022$;

-- ---------------------------------------------------------------------
-- A-023: 実績に「利用形態」と、その形に要る数値を持たせる
--
-- 利用許諾料計算書は、作者から取った権利（イン条件）に対して払うもの。
-- 料率はイン条件が決めており、実績はその権利をどう使ったかの記録になる。
-- 使い方は3つあり、要る数字が違う。
--
--   自社製造・自社販売 … アウト条件なし。基準価格 × 個数 × 料率
--   再許諾            … アウト条件あり。受領価格 × 料率
--   自社製造・他社販売 … アウト条件あり。受領価格 × 製造個数 × 料率
--
-- これまで実績は「数量」と「金額」しか持たず、どの使い方なのかも、
-- どのアウト条件に対する実績なのかも残らなかった。そのため計算書は
-- 「実績を載せた条件そのものの計算方式」で分岐するしかなく、
-- イン条件の料率とアウト条件の実績を組み合わせられなかった。
--
-- 料率は実績が持つ。イン条件の値を初期値に入れ、その回だけ違う料率
-- （特約・期中改定）があれば直せる。直した値が実績に残るので、あとから
-- 「なぜこの料率なのか」を紙と突き合わせられる。
-- ---------------------------------------------------------------------

ALTER TABLE v3.condition_events ADD COLUMN IF NOT EXISTS usage_type       text;
ALTER TABLE v3.condition_events ADD COLUMN IF NOT EXISTS out_condition_id bigint;
ALTER TABLE v3.condition_events ADD COLUMN IF NOT EXISTS unit_amount      bigint;
ALTER TABLE v3.condition_events ADD COLUMN IF NOT EXISTS rate_ppm         integer;

COMMENT ON COLUMN v3.condition_events.usage_type IS
  '利用形態。in_house=自社製造・自社販売 / sublicense=再許諾 / oem=自社製造・他社販売。';
COMMENT ON COLUMN v3.condition_events.out_condition_id IS
  '相手に許諾したアウト条件。再許諾・他社販売のときに指す。許諾地域などを紙に出す。';
COMMENT ON COLUMN v3.condition_events.unit_amount IS
  '自社製造・自社販売なら基準価格、自社製造・他社販売なら受領価格（1個あたり）。';
COMMENT ON COLUMN v3.condition_events.rate_ppm IS
  'その回に効く料率（百万分率）。既定はイン条件の料率。特約の回だけ直せる。';

DO $a023$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.condition_events'::regclass
                    AND conname = 'condition_events_usage_type_chk') THEN
    ALTER TABLE v3.condition_events ADD CONSTRAINT condition_events_usage_type_chk
      CHECK (usage_type IS NULL
             OR usage_type = ANY (ARRAY['in_house', 'sublicense', 'oem']));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.condition_events'::regclass
                    AND conname = 'condition_events_out_condition_fk') THEN
    ALTER TABLE v3.condition_events ADD CONSTRAINT condition_events_out_condition_fk
      FOREIGN KEY (out_condition_id) REFERENCES v3.conditions(id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.condition_events'::regclass
                    AND conname = 'condition_events_rate_ppm_chk') THEN
    ALTER TABLE v3.condition_events ADD CONSTRAINT condition_events_rate_ppm_chk
      CHECK (rate_ppm IS NULL OR (rate_ppm >= 0 AND rate_ppm <= 1000000));
  END IF;
END
$a023$;

CREATE INDEX IF NOT EXISTS condition_events_out_idx
  ON v3.condition_events (out_condition_id) WHERE out_condition_id IS NOT NULL;

-- ---------------------------------------------------------------------
-- A-024: 実績に「入金区分」（前金・後金）を持たせる
--
-- 自社製造・他社販売も再許諾も、契約金と残金に分かれることがある。
-- 同じ許諾・同じ製造ぶんに対して入金が2回あり、計算書には2明細で出る。
--
-- 区分を持たないと、紙に同じ行が2本並ぶ。「5000個 × 受領価格」が2回出ると、
-- 受け取った側は10,000個作ったと読む。数量は同じ製造ぶんを指しているので、
-- どちらの入金かが行に出ていないと足し算が狂う。
--
-- 前金の形は契約による。個数に応じて単価を前金分・後金分に割る契約もあれば、
-- 前金だけ定額で後金が実績払い、という契約もある。どちらで入れたかは
-- 「単価と個数が入っているか、受領額が入っているか」で読み分ける。
-- 両方入っている行は止める（どちらで計算したのか決められない）。
-- ---------------------------------------------------------------------

ALTER TABLE v3.condition_events ADD COLUMN IF NOT EXISTS payment_stage text;

COMMENT ON COLUMN v3.condition_events.payment_stage IS
  '入金区分。advance=前金 / balance=後金。分けない入金は NULL。';

DO $a024$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.condition_events'::regclass
                    AND conname = 'condition_events_payment_stage_chk') THEN
    ALTER TABLE v3.condition_events ADD CONSTRAINT condition_events_payment_stage_chk
      CHECK (payment_stage IS NULL OR payment_stage = ANY (ARRAY['advance', 'balance']));
  END IF;
END
$a024$;

-- ---------------------------------------------------------------------
-- A-025: 受領額が税込か税別かを実績に持たせる
--
-- 受領元が海外なら税込、国内なら税別で報告が来る。作者に払う許諾料は
-- 税別の額に料率を掛けて出すので、税込のまま掛けると 10% 多く払う。
--
-- 入っている額はそのまま残し、算定のときに割り戻す。記録を先に割ってしまうと、
-- 実績の額と実際の入金額が合わなくなり、あとで突き合わせられない。
-- 紙にも「税込 1,100,000 ÷ 1.1」と出して、相手が検算できるようにする。
-- ---------------------------------------------------------------------

ALTER TABLE v3.condition_events ADD COLUMN IF NOT EXISTS tax_included boolean;

COMMENT ON COLUMN v3.condition_events.tax_included IS
  '受領額・受領価格が税込で入っているか。true なら算定のとき税別へ割り戻す。';

-- ---------------------------------------------------------------------
-- A-026: 作品の統合先
--
-- 移行データには同じ作品が表記違いで何本も入っている。1つにまとめるとき、
-- 条件・パート・系譜は残す側へ付け替え、まとめられた側は終了にする。
-- どこへまとめたかを残しておかないと、古い番号で探した人が行き止まりになる。
-- 取引先の統合（merged_into_id）と同じ持ち方。
-- ---------------------------------------------------------------------

ALTER TABLE v3.works ADD COLUMN IF NOT EXISTS merged_into_id bigint REFERENCES v3.works(id);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'works_merged_into_self_chk') THEN
    ALTER TABLE v3.works ADD CONSTRAINT works_merged_into_self_chk
      CHECK (merged_into_id IS NULL OR merged_into_id <> id);
  END IF;
END $$;

COMMENT ON COLUMN v3.works.merged_into_id IS
  'この作品をまとめた先。統合すると条件・パート・系譜は先へ付け替え、こちらは終了になる。';

-- ---------------------------------------------------------------------
-- A-027: 条件の利用形態、実績の作品、作品の著作権表示・第三者権利
--
-- 「権利をどう使うか」が3か所に散っていた。ゲームの取引形態は条件の備考の
-- 文字列（取引形態: 自社製造・自社販売）、出版の紙・電子は許諾範囲の媒体、
-- 実績には usage_type。条件書も計算書もそれを推測で組んでいた。
-- 条件に利用形態の列を1つ持ち、備考の解析と媒体の判定をやめる。
--
--   in_house    自社製造・自社販売
--   sublicense  再許諾（権利許諾）
--   oem         自社製造・他社販売
--   pub_print   出版（紙）
--   pub_digital 出版（電子）
--
-- 実績には「どの当社作品の売上か」を持つ。自社製造・自社販売の計算書の
-- 製品名はこれ。空なら原作の子作品が1つのときだけ推定する。
--
-- 作品には著作権表示と第三者権利を持つ。出版条件書の一覧が毎回手入力に
-- なっていたもの。
-- ---------------------------------------------------------------------

ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS usage_type text;
COMMENT ON COLUMN v3.conditions.usage_type IS
  '利用形態。in_house=自社製造・自社販売 / sublicense=再許諾 / oem=自社製造・他社販売 / pub_print=出版（紙） / pub_digital=出版（電子）。';

DO $a027$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.conditions'::regclass
                    AND conname = 'conditions_usage_type_chk') THEN
    ALTER TABLE v3.conditions ADD CONSTRAINT conditions_usage_type_chk
      CHECK (usage_type IS NULL
             OR usage_type = ANY (ARRAY['in_house', 'sublicense', 'oem', 'pub_print', 'pub_digital']));
  END IF;
END $a027$;

-- 埋め戻し（1）備考の「取引形態: …」から。入っているものは触らない。
UPDATE v3.conditions
   SET usage_type = CASE
         WHEN notes ~ '取引形態[:：]\s*自社製造・自社販売' THEN 'in_house'
         WHEN notes ~ '取引形態[:：]\s*権利許諾'           THEN 'sublicense'
         WHEN notes ~ '取引形態[:：]\s*自社製造・他社販売' THEN 'oem'
       END
 WHERE usage_type IS NULL
   AND notes ~ '取引形態[:：]\s*(自社製造・自社販売|権利許諾|自社製造・他社販売)';

-- 埋め戻し（2）許諾範囲の媒体から。紙と電子の両方が付いた条件は決められないので触らない。
WITH media AS (
  SELECT s.condition_id,
         bool_or(lower(coalesce(s.code, '')) IN ('print', 'paper', 'book')
                 OR s.label IN ('紙', '紙媒体', '紙書籍', '書籍', '印刷', '出版物')) AS has_print,
         bool_or(lower(coalesce(s.code, '')) IN ('digital', 'ebook', 'e-book', 'electronic')
                 OR s.label IN ('電子', '電子書籍', '電子版', '配信', '電子配信', 'デジタル')) AS has_digital
    FROM v3.condition_scopes s
   WHERE s.scope_type = 'media'
   GROUP BY s.condition_id
)
UPDATE v3.conditions c
   SET usage_type = CASE WHEN m.has_print THEN 'pub_print' ELSE 'pub_digital' END
  FROM media m
 WHERE m.condition_id = c.id AND c.usage_type IS NULL
   AND (m.has_print <> m.has_digital);

CREATE INDEX IF NOT EXISTS conditions_usage_idx
  ON v3.conditions (work_id, usage_type) WHERE usage_type IS NOT NULL;

ALTER TABLE v3.condition_events ADD COLUMN IF NOT EXISTS work_id bigint;
COMMENT ON COLUMN v3.condition_events.work_id IS
  'どの当社作品の売上か。自社製造・自社販売の計算書の製品名。空なら原作の子作品が1つのときだけ推定する。';
DO $a027b$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.condition_events'::regclass
                    AND conname = 'condition_events_work_fk') THEN
    ALTER TABLE v3.condition_events ADD CONSTRAINT condition_events_work_fk
      FOREIGN KEY (work_id) REFERENCES v3.works(id);
  END IF;
END $a027b$;

ALTER TABLE v3.works ADD COLUMN IF NOT EXISTS copyright_notice   text;
ALTER TABLE v3.works ADD COLUMN IF NOT EXISTS third_party_rights text;
COMMENT ON COLUMN v3.works.copyright_notice IS
  '著作権表示（© 2026 著作者名）。出版条件書の一覧に出る。';
COMMENT ON COLUMN v3.works.third_party_rights IS
  '共同著作・第三者の権利。出版条件書の一覧に出る。無ければ空（紙には「なし」）。';

-- ---------------------------------------------------------------------
-- A-028: 条件の完了扱い
--
-- 定額の業務委託の条件は、実績 → 検収書 → 支払（割当）と進めば「支払済み」が
-- 事実から導出できる。ただし V1・V2 の時代に払い終えた条件は V3 に支払の記録が
-- 無く、導出だけだと永遠に「未払」に見える。そこで、人が理由つきで閉じる列を
-- 1組持つ。閉じた条件は一覧・案件・文書作成の候補で「完了」として畳まれる。
-- 事実から支払済みになるものは閉じなくてよい（閉じても同じ扱い）。
-- ---------------------------------------------------------------------

ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS closed_at timestamptz;
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS closed_reason text;
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS closed_by text;
COMMENT ON COLUMN v3.conditions.closed_at IS
  '人が完了扱いにした日時。支払の記録が V3 に無い移行データなどを閉じるため。事実から支払済みになるものは閉じなくてよい。';
COMMENT ON COLUMN v3.conditions.closed_reason IS '完了扱いにした理由（V2 で支払済み など）。';
COMMENT ON COLUMN v3.conditions.closed_by IS '完了扱いにした人。';

-- ---------------------------------------------------------------------
-- A-029: 案件の統合
--
-- 同じ仕事の案件が2つできたとき（先に相手方から届いた契約書で1つ、発注の段で
-- もう1つ）、片方にまとめる。統合元の条件・文書・タスク・やり取り・外部リンクは
-- 統合先へ付け替え、統合元は消さずに merged_into_id を持って「統合済み」になる
-- （一覧から消え、開けば統合先へ飛ぶ）。取り消しは監査の記録から付け戻す。
-- 取引先の名寄せ（merged_into_id）と同じ作法。
-- ---------------------------------------------------------------------

ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS merged_into_id bigint REFERENCES v3.matters(id);
ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS merged_at timestamptz;
COMMENT ON COLUMN v3.matters.merged_into_id IS
  '統合先の案件。入っていればこの案件は統合済みで、一覧には出ない。中身は統合先へ付け替えてある。';
COMMENT ON COLUMN v3.matters.merged_at IS '統合した日時。';
CREATE INDEX IF NOT EXISTS matters_merged_into_idx ON v3.matters (merged_into_id) WHERE merged_into_id IS NOT NULL;

-- ---------------------------------------------------------------------
-- A-030: 実績の「予定との差分」と「次のアクション」
--
-- 業務委託の実績は、条件（または予定の回）の数量・金額と突き合わせて記録する。
-- 納品数が足りない・金額が違う・納期に遅れた、を見つけたら理由を残し、
-- 「不足分を待つ（期日つきのタスク）」か「不足のまま終了（減額）」を決める。
-- 予定の値は記録時点の条件から写して持つ（あとで条件を直しても差分の記録が
-- 変わらないように）。
-- ---------------------------------------------------------------------

ALTER TABLE v3.condition_events ADD COLUMN IF NOT EXISTS expected_quantity numeric;
ALTER TABLE v3.condition_events ADD COLUMN IF NOT EXISTS expected_amount   bigint;
ALTER TABLE v3.condition_events ADD COLUMN IF NOT EXISTS variance_note     text;
ALTER TABLE v3.condition_events ADD COLUMN IF NOT EXISTS follow_up         text;
ALTER TABLE v3.condition_events ADD COLUMN IF NOT EXISTS follow_up_due_on  date;
COMMENT ON COLUMN v3.condition_events.expected_quantity IS '記録時点の予定数量（条件または予定の回から写す）。';
COMMENT ON COLUMN v3.condition_events.expected_amount   IS '記録時点の予定額（税抜、最小通貨単位）。';
COMMENT ON COLUMN v3.condition_events.variance_note     IS '予定との差分の理由（納品数が足りない、単価の見直し など）。';
COMMENT ON COLUMN v3.condition_events.follow_up         IS '差分への次のアクション。wait=不足分を待つ / settle_short=不足のまま終了（減額） / as_is=差分は意図どおり。';
COMMENT ON COLUMN v3.condition_events.follow_up_due_on  IS '不足分を待つ期日。タスクにも同じ期日を立てる。';
DO $a030$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.condition_events'::regclass
                    AND conname = 'condition_events_follow_up_chk') THEN
    ALTER TABLE v3.condition_events ADD CONSTRAINT condition_events_follow_up_chk
      CHECK (follow_up IS NULL OR follow_up IN ('wait', 'settle_short', 'as_is'));
  END IF;
END
$a030$;

-- ---------------------------------------------------------------------
-- A-031: クレジット表記（著作権表示・第三者権利）の履歴
--
-- 重版で著作権表示が変わる。作品を重複登録すると条件・実績・系譜が割れ、
-- 表記のロジックだけでは権利者との取り決めで決まる文言と「いつから」が残らない。
-- 作品 1 点に「適用開始日つきの表記」を行で持つ。今の表記は適用開始日が今日以前で
-- 最新の行。works.copyright_notice / third_party_rights はその写し（アプリが同期）。
-- 文書は決定日時点の表記を使う（決定済みの文書は値が焼き付いているので変わらない）。
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS v3.work_credits (
  id                 bigserial PRIMARY KEY,
  work_id            bigint NOT NULL REFERENCES v3.works(id) ON DELETE CASCADE,
  effective_from     date   NOT NULL,
  edition            text,
  copyright_notice   text   NOT NULL,
  third_party_rights text,
  note               text,
  created_by         text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (work_id, effective_from)
);
COMMENT ON TABLE  v3.work_credits IS 'クレジット表記の履歴（A-031）。作品 1 点に適用開始日つきの表記を行で持つ。今の表記は適用開始日が今日以前で最新の行。';
COMMENT ON COLUMN v3.work_credits.effective_from     IS 'この表記を使い始める日（重版の刷り日など）。';
COMMENT ON COLUMN v3.work_credits.edition            IS '版（初版・第2刷 など）。表示用。';
COMMENT ON COLUMN v3.work_credits.copyright_notice   IS '著作権表示（© 2026 著作者名 など）。';
COMMENT ON COLUMN v3.work_credits.third_party_rights IS '共同著作・第三者権利（挿絵：◯◯ など）。';
CREATE INDEX IF NOT EXISTS work_credits_work_idx ON v3.work_credits (work_id, effective_from DESC);
GRANT SELECT, INSERT, UPDATE, DELETE ON v3.work_credits TO legalbridge_v3_runtime;
GRANT USAGE, SELECT ON SEQUENCE v3.work_credits_id_seq TO legalbridge_v3_runtime;

-- 既存の著作権表示を初版の行として写す（空でないものだけ。二重には入れない）。
INSERT INTO v3.work_credits (work_id, effective_from, edition, copyright_notice, third_party_rights, created_by)
SELECT w.id, w.created_at::date, '初版', w.copyright_notice, w.third_party_rights, 'migration'
  FROM v3.works w
 WHERE btrim(COALESCE(w.copyright_notice, '')) <> ''
   AND NOT EXISTS (SELECT 1 FROM v3.work_credits c WHERE c.work_id = w.id);

-- ---------------------------------------------------------------------
-- A-032: 取引先の代表者と、連絡先の「人＋役割の印」
--
-- 法人は代表者（肩書・氏名）と担当者が別の人で、発注書の宛名や署名欄に代表者を
-- 出す・出さないがある。代表者は取引先そのものの属性として列で持つ。
-- 連絡先は「役割ごとに 1 人」の表だったので、同じ人を役割の数だけ打ち直していた。
-- 1 行 = 1 人にして、役割（主担当・署名者・請求先）は印（配列）で複数付ける。
-- 個人は本人が窓口（連絡先が無ければ本人の氏名・メール・電話に落ちる）。
-- role の列は互換のために残す（roles の先頭を写す）。
-- ---------------------------------------------------------------------

ALTER TABLE v3.parties ADD COLUMN IF NOT EXISTS representative_title text;
ALTER TABLE v3.parties ADD COLUMN IF NOT EXISTS representative_name  text;
COMMENT ON COLUMN v3.parties.representative_title IS '代表者の肩書（代表取締役 など）。法人だけ。';
COMMENT ON COLUMN v3.parties.representative_name  IS '代表者の氏名。発注書の宛名・署名欄に出す（出す・出さないは文書側）。';

ALTER TABLE v3.party_contacts ADD COLUMN IF NOT EXISTS roles text[] NOT NULL DEFAULT '{}';
COMMENT ON COLUMN v3.party_contacts.roles IS '役割の印（primary=主担当 / signer=署名者 / billing=請求先）。1 人に複数付く。';
UPDATE v3.party_contacts SET roles = ARRAY[role]
 WHERE roles = '{}' AND role IS NOT NULL AND btrim(role) <> '';
DO $a032$
DECLARE r record;
BEGIN
  -- 「役割ごとに 1 人」の UNIQUE と role の CHECK を外す（名前は環境で違いうるので中身で探す）。
  FOR r IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'v3.party_contacts'::regclass
       AND ((contype = 'u' AND pg_get_constraintdef(oid) LIKE '%role%')
         OR (contype = 'c' AND pg_get_constraintdef(oid) LIKE '%role%' AND conname <> 'party_contacts_roles_chk'))
  LOOP
    EXECUTE format('ALTER TABLE v3.party_contacts DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE v3.party_contacts ALTER COLUMN role DROP NOT NULL;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.party_contacts'::regclass AND conname = 'party_contacts_roles_chk') THEN
    ALTER TABLE v3.party_contacts ADD CONSTRAINT party_contacts_roles_chk
      CHECK (roles <@ ARRAY['primary', 'signer', 'billing']::text[]);
  END IF;
END
$a032$;
CREATE INDEX IF NOT EXISTS party_contacts_party_idx ON v3.party_contacts (party_id);

-- ---------------------------------------------------------------------
-- A-033: 出版の翻訳版再許諾（利用形態を 2 つ足す）と、再許諾の別途合意の要否
--
-- 翻訳版の再許諾は、これまで条件明細に置き場所が無く、出版条件書の
-- 「翻訳版取り分」という手入力の % だけで扱っていた。作品ごとに率が違い、
-- 紙と電子で別々に決まるのに、1 枚に 1 つの数字しか持てなかった（台帳にも
-- 残らず、実績も支払も繋がらない）。利用形態に翻訳版の紙・電子を足して、
-- ほかの条件と同じ 1 本の条件明細にする。
--
-- 再許諾に甲の個別合意が要るかどうかも条件ごとに違う（包括で許諾済みか、
-- 都度の書面合意か）。条文の書き分けに使うので列で持つ。
--   covered  … 本条件書で許諾済み。再許諾ごとの個別合意は不要
--   required … 再許諾ごとに甲の書面による事前合意が必要（未設定はこちら扱い）
-- ---------------------------------------------------------------------

ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS sublicense_consent text;
COMMENT ON COLUMN v3.conditions.sublicense_consent IS
  '再許諾の別途合意（covered=不要 / required=要）。空は「要」として扱う。条件書の条文が出し分ける。';

DO $a033$
BEGIN
  -- 利用形態：翻訳版の紙・電子を足す。
  IF EXISTS (SELECT 1 FROM pg_constraint
              WHERE conrelid = 'v3.conditions'::regclass AND conname = 'conditions_usage_type_chk') THEN
    ALTER TABLE v3.conditions DROP CONSTRAINT conditions_usage_type_chk;
  END IF;
  ALTER TABLE v3.conditions ADD CONSTRAINT conditions_usage_type_chk
    CHECK (usage_type IS NULL
           OR usage_type = ANY (ARRAY['in_house', 'sublicense', 'oem',
                                      'pub_print', 'pub_digital',
                                      'pub_sub_print', 'pub_sub_digital']));

  -- 実績の利用形態も同じ値を取る（条件から写す）。
  IF EXISTS (SELECT 1 FROM pg_constraint
              WHERE conrelid = 'v3.condition_events'::regclass AND conname = 'condition_events_usage_type_chk') THEN
    ALTER TABLE v3.condition_events DROP CONSTRAINT condition_events_usage_type_chk;
  END IF;
  ALTER TABLE v3.condition_events ADD CONSTRAINT condition_events_usage_type_chk
    CHECK (usage_type IS NULL
           OR usage_type = ANY (ARRAY['in_house', 'sublicense', 'oem',
                                      'pub_print', 'pub_digital',
                                      'pub_sub_print', 'pub_sub_digital']));

  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.conditions'::regclass AND conname = 'conditions_sublicense_consent_chk') THEN
    ALTER TABLE v3.conditions ADD CONSTRAINT conditions_sublicense_consent_chk
      CHECK (sublicense_consent IS NULL OR sublicense_consent IN ('covered', 'required'));
  END IF;
END
$a033$;

-- ---------------------------------------------------------------------
-- A-039: 条件ごとの自動更新（更新の単位・止めた日）
--
-- 許諾期間は条件がすでに持っている（term_start / term_end）。足りないのは
-- 「そのあと自動で更新するか」で、これまで契約（合意）にしか無かった。
-- 出版は作品ごとに期間も更新も違うので、条件の列にする。
--
-- 更新した回数は列に持たない。終了日・単位・今日から数えれば出るものを
-- 列で持つと、数える人と数えない人が出て食い違う（毎年の書き換えも要る）。
-- 止めたい日が来たら renew_stopped_on を入れる。そこで数が止まる。
--   auto_renew        … 自動更新するか。null・false は「更新なし」
--   renew_months      … 更新の単位（月）。12 = 1年。null は 12 として扱う
--   renew_stopped_on  … 更新を止めた日。以後は更新しない（その期間は満了まで）
-- ---------------------------------------------------------------------

ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS auto_renew boolean;
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS renew_months integer;
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS renew_stopped_on date;
COMMENT ON COLUMN v3.conditions.auto_renew IS
  '自動更新するか（null・false は更新なし）。更新した回数は終了日・単位・基準日から導く。';
COMMENT ON COLUMN v3.conditions.renew_months IS '更新の単位（月）。12 = 1年。null は 12 として扱う。';
COMMENT ON COLUMN v3.conditions.renew_stopped_on IS '更新を止めた日。以後は更新しない（その期間は満了まで有効）。';

DO $a039$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.conditions'::regclass AND conname = 'conditions_renew_months_chk') THEN
    ALTER TABLE v3.conditions ADD CONSTRAINT conditions_renew_months_chk
      CHECK (renew_months IS NULL OR (renew_months > 0 AND renew_months <= 120));
  END IF;
END
$a039$;

-- ---------------------------------------------------------------------
-- A-041 条件明細の納期
--
--   いつまでに納めてもらうか。契約期間の終了日とは別のもの。
--
--   これまで納期の置き場が無く、発注書の「納期」は
--     実績の発生日 → 契約期間の終了日 → 予定明細の締め日
--   に落ちていた。一括作成にいたっては、CSV の納期を term_end に書き込んで
--   いた（batch-service）。業務委託では両方が同じ日になることが多いので
--   気づかれなかったが、
--     契約期間の終了日 … その契約がいつまで有効か
--     納期            … その成果物をいつまでに納めるか
--   は別物で、許諾の条件では term_end は許諾期間の終わりであって納期ではない。
--
--   回ごとに納期が違う分納は、これまでどおり予定明細の締め日（due_on）で
--   持つ。ここは条件1本に1つの納期。
-- ---------------------------------------------------------------------
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS delivery_due date;
COMMENT ON COLUMN v3.conditions.delivery_due IS
  '納期。いつまでに納めるか。契約期間の終了日（term_end）とは別。回ごとに違うなら予定明細の due_on。';

-- ---------------------------------------------------------------------
-- A-043 契約（合意）の種類・親・解除・更新の記録
--
--   契約はこれまで V2 から移した器しか無く、画面からは作れなかった。
--   作れるようにするにあたり、何を作るかを列で持つ。
--
--     kind      … master（基本契約）／standalone（単体契約）／supplement（補助文書。
--                 基本契約の下で条件を定める・一部を直す覚書）／termination（解除合意）
--                 ／document（文書だけ。NDA など条件明細を持たないもの）
--     domain    … service（業務委託）／license（ライセンス）。番号の頭が決まる
--                 （SVC／LIC、単体は ISA／ILT）
--     parent_id … 補助文書・解除合意がぶら下がる親（基本契約か単体契約）
--     counterparty_ref_no … 相手方が付けた契約番号
--     terminated_on       … 解除日。ここで契約が終わる（消さない）
--     renewal_months      … 自動更新の単位（月）。空なら当初の期間と同じ長さ
--     renewal_stopped_on  … 不更新を決めた日。以後は更新しない（その期間は満了まで）
--
--   更新の履歴は行で持たない。開始日・当初の終了日・更新の単位・今日から
--   計算で出す（条件の A-039 と同じ理屈）。計算で出ないものだけ term_events に
--   記録する：合意による更新（覚書で期間を変えた）・不更新・解除。
--   条件明細も同じ表を使う（target_type = 'condition'）。
-- ---------------------------------------------------------------------
ALTER TABLE v3.agreements ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'master';
ALTER TABLE v3.agreements ADD COLUMN IF NOT EXISTS domain text;
ALTER TABLE v3.agreements ADD COLUMN IF NOT EXISTS parent_id bigint REFERENCES v3.agreements(id);
ALTER TABLE v3.agreements ADD COLUMN IF NOT EXISTS counterparty_ref_no text;
ALTER TABLE v3.agreements ADD COLUMN IF NOT EXISTS terminated_on date;
ALTER TABLE v3.agreements ADD COLUMN IF NOT EXISTS renewal_months integer;
ALTER TABLE v3.agreements ADD COLUMN IF NOT EXISTS renewal_stopped_on date;
COMMENT ON COLUMN v3.agreements.kind IS
  'master 基本契約／standalone 単体契約／supplement 補助文書／termination 解除合意／document 文書だけ';
COMMENT ON COLUMN v3.agreements.domain IS 'service 業務委託／license ライセンス。番号の頭（SVC・LIC・ISA・ILT）が決まる。';
COMMENT ON COLUMN v3.agreements.parent_id IS '補助文書・解除合意の親（基本契約か単体契約）。';
COMMENT ON COLUMN v3.agreements.terminated_on IS '解除日。契約はここで終わる。行は消さない。';
COMMENT ON COLUMN v3.agreements.renewal_months IS '自動更新の単位（月）。空なら当初の期間と同じ長さ。';
COMMENT ON COLUMN v3.agreements.renewal_stopped_on IS '不更新を決めた日。以後は更新しない（その期間は満了まで有効）。';

DO $a043$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.agreements'::regclass AND conname = 'agreements_kind_chk') THEN
    ALTER TABLE v3.agreements ADD CONSTRAINT agreements_kind_chk
      CHECK (kind IN ('master', 'standalone', 'supplement', 'termination', 'document'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.agreements'::regclass AND conname = 'agreements_domain_chk') THEN
    ALTER TABLE v3.agreements ADD CONSTRAINT agreements_domain_chk
      CHECK (domain IS NULL OR domain IN ('service', 'license'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.agreements'::regclass AND conname = 'agreements_renewal_months_chk') THEN
    ALTER TABLE v3.agreements ADD CONSTRAINT agreements_renewal_months_chk
      CHECK (renewal_months IS NULL OR (renewal_months > 0 AND renewal_months <= 120));
  END IF;
END
$a043$;

CREATE TABLE IF NOT EXISTS v3.term_events (
  id               bigserial PRIMARY KEY,
  target_type      text NOT NULL CHECK (target_type IN ('agreement', 'condition')),
  target_id        bigint NOT NULL,
  -- renewed 合意による更新（終了日を決め直した）／declined 不更新／terminated 解除
  kind             text NOT NULL CHECK (kind IN ('renewed', 'declined', 'terminated')),
  on_date          date NOT NULL,
  -- renewed のときの新しい終了日。declined・terminated は空。
  new_end          date,
  -- 根拠になった補助文書・解除合意。
  ref_agreement_id bigint REFERENCES v3.agreements(id),
  note             text,
  source_url       text,
  created_by       text,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS term_events_target_idx ON v3.term_events (target_type, target_id, on_date);
COMMENT ON TABLE v3.term_events IS
  '更新の記録。計算で出ないもの（合意更新・不更新・解除）だけを置く。履歴の行そのものは計算で出す。';
GRANT SELECT, INSERT, UPDATE ON v3.term_events TO legalbridge_v3_runtime;
GRANT USAGE, SELECT ON SEQUENCE v3.term_events_id_seq TO legalbridge_v3_runtime;

-- ---------------------------------------------------------------------
-- A-044 案件の再定義：作品案件／業務案件／その他案件、親子と関連、継続
--
--   案件は「1 つの依頼を受けてから終わるまで追う単位」。中身（契約・条件・
--   文書・支払）は案件の外に残る（制御であって所有ではない。これまでどおり）。
--
--   kind の値は変えない。意味を読み替える。
--     work        … 作品案件。作品 1 つを追う。制作委託（任意）→ 許諾 → 継続
--     outsourcing … 業務案件。業務 1 つを追う（店舗事業・管理事業の業務委託）
--     single      … その他案件。決まった軸を持たない（新しい契約スキームの
--                   立案、プロジェクト単位の運用）。受付 → 検討 → 決定 → 完了
--
--     work_id        … 作品案件の軸
--     business_line  … 業務案件の事業区分（store 店舗事業／admin 管理事業）
--     business_name  … 業務案件の業務名
--     production     … 作品案件に制作委託があるか。null は人がまだ決めていない。
--                      成果物の帰属先が受注者の条件が付いたら自動で true
--     parent_id      … 親案件。孫まで許す（プロジェクト → 作品案件 → 補助の業務案件）
--     title_manual   … 件名を人が上書きしたか（false なら軸から自動で組む）
--     remapped_from  … 旧 3 種類から規則で移した案件の印（元の kind）
--
--   関連（並列。案件そのものは独立）は matter_relations に置く。
--   完了は、付帯する契約が全部終わり、子の案件が全部完了してから。
-- ---------------------------------------------------------------------
ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS work_id bigint REFERENCES v3.works(id);
ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS business_line text;
ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS business_name text;
ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS production boolean;
ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS parent_id bigint REFERENCES v3.matters(id);
ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS title_manual boolean NOT NULL DEFAULT true;
ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS remapped_from text;
COMMENT ON COLUMN v3.matters.work_id IS '作品案件の軸。';
COMMENT ON COLUMN v3.matters.business_line IS '業務案件の事業区分。store 店舗事業／admin 管理事業。';
COMMENT ON COLUMN v3.matters.production IS '作品案件に制作委託があるか。null は未決定。帰属先が受注者の条件が付けば自動で true。';
COMMENT ON COLUMN v3.matters.parent_id IS '親案件。孫まで許す。';
COMMENT ON COLUMN v3.matters.title_manual IS '件名を人が上書きしたか。false なら軸から自動で組む。';
COMMENT ON COLUMN v3.matters.remapped_from IS '旧 3 種類から規則で移した案件の印（元の kind）。';
DO $a044$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.matters'::regclass AND conname = 'matters_business_line_chk') THEN
    ALTER TABLE v3.matters ADD CONSTRAINT matters_business_line_chk
      CHECK (business_line IS NULL OR business_line IN ('store', 'admin'));
  END IF;
END
$a044$;
CREATE INDEX IF NOT EXISTS matters_parent_idx ON v3.matters (parent_id);

CREATE TABLE IF NOT EXISTS v3.matter_relations (
  id         bigserial PRIMARY KEY,
  a_id       bigint NOT NULL REFERENCES v3.matters(id) ON DELETE CASCADE,
  b_id       bigint NOT NULL REFERENCES v3.matters(id) ON DELETE CASCADE,
  note       text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (a_id < b_id),
  UNIQUE (a_id, b_id)
);
COMMENT ON TABLE v3.matter_relations IS '案件の関連（並列）。上下は無く、案件そのものは独立。a_id < b_id で 1 行。';
GRANT SELECT, INSERT, UPDATE, DELETE ON v3.matter_relations TO legalbridge_v3_runtime;
GRANT USAGE, SELECT ON SEQUENCE v3.matter_relations_id_seq TO legalbridge_v3_runtime;

-- 旧 3 種類からの移し替え（1 回だけ。印の無いものだけ触る）。
--   業務委託で作品の付いた条件が繋がっている → 作品案件（制作あり）
--   ライセンス                               → 作品案件のまま。作品を軸に写す
--   文書作成                                 → その他案件のまま（値は single のまま）
UPDATE v3.matters m
   SET kind = 'work', production = true, remapped_from = 'outsourcing',
       work_id = (SELECT c.work_id FROM v3.matter_links ml
                    JOIN v3.conditions c ON ml.target_type = 'condition' AND c.id::text = ml.target_ref
                   WHERE ml.matter_id = m.id AND c.work_id IS NOT NULL
                   GROUP BY c.work_id ORDER BY count(*) DESC LIMIT 1),
       updated_at = now()
 WHERE m.kind = 'outsourcing' AND m.remapped_from IS NULL
   AND EXISTS (SELECT 1 FROM v3.matter_links ml
                 JOIN v3.conditions c ON ml.target_type = 'condition' AND c.id::text = ml.target_ref
                WHERE ml.matter_id = m.id AND c.work_id IS NOT NULL);
UPDATE v3.matters m
   SET work_id = (SELECT c.work_id FROM v3.matter_links ml
                    JOIN v3.conditions c ON ml.target_type = 'condition' AND c.id::text = ml.target_ref
                   WHERE ml.matter_id = m.id AND c.work_id IS NOT NULL
                   GROUP BY c.work_id ORDER BY count(*) DESC LIMIT 1),
       remapped_from = COALESCE(m.remapped_from, 'work')
 WHERE m.kind = 'work' AND m.work_id IS NULL AND m.remapped_from IS NULL
   AND EXISTS (SELECT 1 FROM v3.matter_links ml
                 JOIN v3.conditions c ON ml.target_type = 'condition' AND c.id::text = ml.target_ref
                WHERE ml.matter_id = m.id AND c.work_id IS NOT NULL);
UPDATE v3.matters SET remapped_from = 'single' WHERE kind = 'single' AND remapped_from IS NULL;

-- ---------------------------------------------------------------------------
-- 文書由来の契約行を「文書のみ」にする（A-045）
--
-- V2 は計算書や発注書を出すたびに contracts に 1 行作っていた（document_number が
-- 文書番号）。020 はそれを全部 agreements に写したので、ARC-ROY-… のような
-- 「契約」が締結済みで並び、案件の束の見出しや契約の確認に基本契約として出ていた。
-- 番号が文書番号と同じものは契約ではなく文書の記録なので kind を document にする。
-- 人が V3 で登録した契約（domain が入っている）は触らない。
-- ---------------------------------------------------------------------------
UPDATE v3.agreements a
   SET kind = 'document'
 WHERE COALESCE(a.kind, 'master') IN ('master', 'standalone')
   AND a.domain IS NULL
   AND EXISTS (SELECT 1 FROM v3.documents d WHERE d.document_no = a.agreement_no);

-- ---------------------------------------------------------------------
-- A-046 支払の採番漏れを埋める
--
--   支払番号（PAY-YYYY-NNNNN）は、支払を立てるときに振る直しを入れる前に
--   立てた支払と、020 が移行で番号の重複を避けて空にした支払には無い。
--   番号の無い支払は画面で「#26」のように内部の id で出ていて、
--   お金の画面の PAY-… と同じものだと分からなかった。
--
--   立てた年（東京）ごとに、既に使われている最大の連番と採番表
--   （document_sequences）の値の大きいほうの続きから、id 順に振る。
--   採番表もその最大まで進めるので、次に立てる支払とはぶつからない。
--   番号のある支払は触らない。何度流しても 2 回目以降は何もしない。
-- ---------------------------------------------------------------------
DO $a046$
DECLARE
  r record;
  yr int;
  seq int;
  no text;
BEGIN
  FOR r IN
    SELECT id, extract(year FROM (created_at AT TIME ZONE 'Asia/Tokyo'))::int AS y
      FROM v3.payments
     WHERE payment_no IS NULL
     ORDER BY id
  LOOP
    yr := r.y;
    SELECT GREATEST(
             COALESCE((SELECT max(substr(p.payment_no, 10)::int) FROM v3.payments p
                        WHERE p.payment_no ~ ('^PAY-' || yr || '-[0-9]+$')), 0),
             COALESCE((SELECT s.current_value FROM v3.document_sequences s
                        WHERE s.prefix = 'PAY' AND s.year = yr), 0))
      INTO seq;
    LOOP
      seq := seq + 1;
      no := 'PAY-' || yr || '-' || lpad(seq::text, 5, '0');
      EXIT WHEN NOT EXISTS (SELECT 1 FROM v3.payments p WHERE p.payment_no = no);
    END LOOP;
    UPDATE v3.payments SET payment_no = no, updated_at = now() WHERE id = r.id;
    INSERT INTO v3.document_sequences (prefix, year, current_value) VALUES ('PAY', yr, seq)
    ON CONFLICT (prefix, year) DO UPDATE
      SET current_value = GREATEST(v3.document_sequences.current_value, EXCLUDED.current_value);
  END LOOP;
END
$a046$;

-- ---------------------------------------------------------------------
-- A-047 焼き付いた真偽の値が文字列だったものを真偽値にそろえる
--
--   V2 のひな形は真偽の欄（発注署名欄・承諾署名欄・基本契約の有無など）の
--   既定値を文字列の "false" / "true" で持っていた。CSV の欄を空にして作った
--   発注書はその既定値のまま決定され、rendered_values に文字列で焼き付いた。
--   本文の {{#if}} は空でない文字列を「あり」と見るので、"false" の発注書に
--   発注者の署名欄まで刷られ、基本契約なしの約款が付かなかった。
--
--   紙の意図（あり／なし）は変えず、型だけをそろえる。対象は値がちょうど
--   'true' か 'false' の文字列である項目だけ。手入力（manual_inputs）も同じ。
--   何度流しても 2 回目以降は何もしない。
-- ---------------------------------------------------------------------
UPDATE v3.documents d
   SET rendered_values = (
         SELECT jsonb_object_agg(x.key,
                  CASE WHEN jsonb_typeof(x.value) = 'string' AND (x.value #>> '{}') IN ('true', 'false')
                       THEN to_jsonb((x.value #>> '{}')::boolean) ELSE x.value END)
           FROM jsonb_each(d.rendered_values) AS x)
 WHERE jsonb_typeof(d.rendered_values) = 'object'
   AND EXISTS (SELECT 1 FROM jsonb_each(d.rendered_values) AS x
                WHERE jsonb_typeof(x.value) = 'string' AND (x.value #>> '{}') IN ('true', 'false'));
UPDATE v3.documents d
   SET manual_inputs = (
         SELECT jsonb_object_agg(x.key,
                  CASE WHEN jsonb_typeof(x.value) = 'string' AND (x.value #>> '{}') IN ('true', 'false')
                       THEN to_jsonb((x.value #>> '{}')::boolean) ELSE x.value END)
           FROM jsonb_each(d.manual_inputs) AS x)
 WHERE jsonb_typeof(d.manual_inputs) = 'object'
   AND EXISTS (SELECT 1 FROM jsonb_each(d.manual_inputs) AS x
                WHERE jsonb_typeof(x.value) = 'string' AND (x.value #>> '{}') IN ('true', 'false'));

-- ---------------------------------------------------------------------
-- A-048 許諾料の扱い（成果物が受注者帰属のときの利用許諾の対価）
--
--   成果物の帰属先が受注者の発注では、発注者は成果物を「利用許諾」で使う。
--   その許諾料は、別途（率や額で定める）のほかに「業務委託報酬に含む」
--   （追加の許諾料は 0 円）と「無償」がある。率も額も空にしただけでは
--   紙に「未定」と出てしまい、含む／無償の区別も付かない。列で持つ。
--     separate … 別途定める（率・額・MG・AG を使う）。既定
--     included … 業務委託報酬に含む（紙は「利用許諾料は業務委託報酬に含む」）
--     free     … 無償
-- ---------------------------------------------------------------------
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS license_fee_basis text NOT NULL DEFAULT 'separate';
COMMENT ON COLUMN v3.conditions.license_fee_basis IS
  '許諾料の扱い（separate=別途 / included=業務委託報酬に含む / free=無償）。許諾条件だけが意味を持つ。';
DO $a048$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.conditions'::regclass AND conname = 'conditions_license_fee_basis_chk') THEN
    ALTER TABLE v3.conditions ADD CONSTRAINT conditions_license_fee_basis_chk
      CHECK (license_fee_basis IN ('separate', 'included', 'free', 'in_lieu'));
  END IF;
END
$a048$;

-- ---------------------------------------------------------------------
-- A-049 担当者の英語表記（氏名・部署）
--
--   海外版の発注書の From（Purchaser）には担当者の部署と氏名も出る。自社情報の
--   英語表記だけでは担当の行が日本語のまま残るので、担当者にも英語の欄を持つ。
--   空なら日本語のまま出る（国内版は使わない）。
-- ---------------------------------------------------------------------
ALTER TABLE v3.staff ADD COLUMN IF NOT EXISTS name_en text;
ALTER TABLE v3.staff ADD COLUMN IF NOT EXISTS department_en text;
COMMENT ON COLUMN v3.staff.name_en IS '氏名の英語表記（海外版の書類）。空なら日本語のまま出る。';
COMMENT ON COLUMN v3.staff.department_en IS '部署の英語表記（海外版の書類）。空なら日本語のまま出る。';

-- ---------------------------------------------------------------------
-- A-050 事業区分を増やし、作品案件にも付けられるようにする
--
--   店舗事業／管理事業の 2 つでは、作品に紐づかない業務委託（出版の編集・
--   ボードゲーム事業の外注・イベントの企画運営など）の置き場所が無かった。
--   案件は 事業 × 作品（あり／なし） × 業務委託 × 条件明細 の軸で見るので、
--   事業区分を最初の軸にして作品案件にも付ける（列は同じ business_line）。
--     store 店舗事業／publishing 出版事業／boardgame ボードゲーム事業／
--     planning 企画事業／admin 管理事業部
--   既存の store / admin はそのまま。
-- ---------------------------------------------------------------------
DO $a050$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint
              WHERE conrelid = 'v3.matters'::regclass AND conname = 'matters_business_line_chk') THEN
    ALTER TABLE v3.matters DROP CONSTRAINT matters_business_line_chk;
  END IF;
  ALTER TABLE v3.matters ADD CONSTRAINT matters_business_line_chk
    CHECK (business_line IS NULL
           OR business_line IN ('store', 'publishing', 'boardgame', 'planning', 'admin'));
END
$a050$;
COMMENT ON COLUMN v3.matters.business_line IS
  '事業区分（作品案件にも付く）。store 店舗事業／publishing 出版事業／boardgame ボードゲーム事業／planning 企画事業／admin 管理事業部。';

-- ---------------------------------------------------------------------
-- A-051 海外の振込先（SWIFT・IBAN・受取人名など）
--
--   口座表は国内の 5 項目（銀行・支店・種別・番号・名義カナ）しか持たず、
--   海外の取引先は銀行名だけが入っていた。海外版の発注書の Bank Account 欄に
--   送金に要る情報を出すため、V2（infra/gcp/sql/082、#130）と同じ名前で列を足す。
--     account_scope domestic／overseas（既定 domestic）
--     account_holder_name 受取人名（英字）。海外は名義カナの代わりにこちらを出す
--     swift_bic・iban・routing_number・bank_country・bank_address・currency・
--     intermediary_bank_swift・intermediary_bank_name
--   V2 側で既に入力された海外口座（public.vendor_bank_accounts の is_primary 行）が
--   あれば、V3 の空いている欄にだけ写す。V2 に列が無い（082 未適用）なら何もしない。
--   値は画面にも監査にも出さない（件数だけ）。
-- ---------------------------------------------------------------------
ALTER TABLE v3.party_bank_accounts ADD COLUMN IF NOT EXISTS account_scope text NOT NULL DEFAULT 'domestic';
ALTER TABLE v3.party_bank_accounts ADD COLUMN IF NOT EXISTS account_holder_name text;
ALTER TABLE v3.party_bank_accounts ADD COLUMN IF NOT EXISTS swift_bic text;
ALTER TABLE v3.party_bank_accounts ADD COLUMN IF NOT EXISTS iban text;
ALTER TABLE v3.party_bank_accounts ADD COLUMN IF NOT EXISTS routing_number text;
ALTER TABLE v3.party_bank_accounts ADD COLUMN IF NOT EXISTS bank_country text;
ALTER TABLE v3.party_bank_accounts ADD COLUMN IF NOT EXISTS bank_address text;
ALTER TABLE v3.party_bank_accounts ADD COLUMN IF NOT EXISTS currency text;
ALTER TABLE v3.party_bank_accounts ADD COLUMN IF NOT EXISTS intermediary_bank_swift text;
ALTER TABLE v3.party_bank_accounts ADD COLUMN IF NOT EXISTS intermediary_bank_name text;
DO $a051$
DECLARE
  copied int;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.party_bank_accounts'::regclass
                    AND conname = 'party_bank_accounts_scope_chk') THEN
    ALTER TABLE v3.party_bank_accounts ADD CONSTRAINT party_bank_accounts_scope_chk
      CHECK (account_scope IN ('domestic', 'overseas'));
  END IF;

  IF to_regclass('public.vendor_bank_accounts') IS NULL
     OR (SELECT count(*) FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'vendor_bank_accounts'
            AND column_name IN ('account_scope', 'swift_bic', 'iban', 'routing_number',
                                'account_holder_name', 'bank_country', 'bank_address',
                                'currency', 'intermediary_bank_swift',
                                'intermediary_bank_name', 'is_primary', 'vendor_id')) < 12 THEN
    RAISE NOTICE 'A-051: V2 の海外口座の列が無い。写すものは無い';
    RETURN;
  END IF;

  EXECUTE $copy$
    WITH src AS (
      SELECT DISTINCT ON (p.id) p.id AS party_id, a.*
        FROM public.vendor_bank_accounts a
        JOIN v3.parties p ON p.legacy_id = a.vendor_id
       WHERE a.is_primary IS TRUE AND a.account_scope = 'overseas'
       ORDER BY p.id, a.id DESC
    ), up AS (
      INSERT INTO v3.party_bank_accounts AS b
        (party_id, account_scope, bank_name, branch_name, account_number,
         account_holder_name, swift_bic, iban, routing_number, bank_country,
         bank_address, currency, intermediary_bank_swift, intermediary_bank_name)
      SELECT party_id, 'overseas', NULLIF(btrim(bank_name), ''), NULLIF(btrim(branch_name), ''),
             NULLIF(btrim(account_number), ''), NULLIF(btrim(account_holder_name), ''),
             NULLIF(btrim(swift_bic), ''), NULLIF(btrim(iban), ''),
             NULLIF(btrim(routing_number), ''), NULLIF(btrim(bank_country), ''),
             NULLIF(btrim(bank_address), ''), NULLIF(btrim(currency), ''),
             NULLIF(btrim(intermediary_bank_swift), ''), NULLIF(btrim(intermediary_bank_name), '')
        FROM src
      ON CONFLICT (party_id) DO UPDATE SET
        account_scope = 'overseas',
        bank_name = COALESCE(b.bank_name, EXCLUDED.bank_name),
        branch_name = COALESCE(b.branch_name, EXCLUDED.branch_name),
        account_number = COALESCE(b.account_number, EXCLUDED.account_number),
        account_holder_name = COALESCE(b.account_holder_name, EXCLUDED.account_holder_name),
        swift_bic = COALESCE(b.swift_bic, EXCLUDED.swift_bic),
        iban = COALESCE(b.iban, EXCLUDED.iban),
        routing_number = COALESCE(b.routing_number, EXCLUDED.routing_number),
        bank_country = COALESCE(b.bank_country, EXCLUDED.bank_country),
        bank_address = COALESCE(b.bank_address, EXCLUDED.bank_address),
        currency = COALESCE(b.currency, EXCLUDED.currency),
        intermediary_bank_swift = COALESCE(b.intermediary_bank_swift, EXCLUDED.intermediary_bank_swift),
        intermediary_bank_name = COALESCE(b.intermediary_bank_name, EXCLUDED.intermediary_bank_name),
        updated_at = now()
      RETURNING 1
    )
    SELECT count(*) FROM up
  $copy$ INTO copied;
  RAISE NOTICE 'A-051: V2 の海外口座を % 件写した（空いている欄だけ）', copied;
END
$a051$;
COMMENT ON COLUMN v3.party_bank_accounts.account_scope IS
  'domestic 国内／overseas 海外。海外は受取人名（account_holder_name）と SWIFT・IBAN などを使う。';

-- 海外の口座は支店名・名義カナが無くて当然。A-012 の「欠けた振込先」から外す
-- （銀行名・受取人名・口座番号か IBAN・SWIFT が揃っていれば送金できる）。
UPDATE v3.data_quality_issues q
   SET status = 'resolved', resolved_at = now()
 WHERE q.rule_code = 'PARTY_BANK_INCOMPLETE' AND q.status = 'open'
   AND EXISTS (
     SELECT 1 FROM v3.party_bank_accounts b
      WHERE b.party_id = q.target_id AND b.account_scope = 'overseas'
        AND b.bank_name IS NOT NULL AND b.account_holder_name IS NOT NULL
        AND COALESCE(b.account_number, b.iban) IS NOT NULL AND b.swift_bic IS NOT NULL);

-- ---------------------------------------------------------------------
-- A-052 依頼の受付箱（docs/v3-request-inbox.md）
--
--   Slack の依頼もメールの依頼も、届いた時点で案件を立てていた。誤起票・重複・
--   情報不足の依頼まで案件になり、法務が「受け付けた」と判断する場所が無い。
--   依頼と案件の間に受付箱を置く。受付箱の1行＝依頼1件。
--     - Slack の送信で入る（同時に Backlog に起案する）
--     - Backlog を読みに行って入る（V1 の Slack 受付・GAS・直接起票の課題）
--     - 受信メールで入る（既存の案件のやり取りに当たらない、新しいメール）
--     - 口頭の依頼を法務が手で入れる
--   受け付けたら案件に繋ぐ（新しく立てるか、既存の案件へ）。工程は保存しない。
--   Backlog の中身は写し（backlog_snapshot）。こちらからは書き換えない。
--   行は消さない（DELETE を与えない）。対象外にしたものは受付箱に戻せる。
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS v3.intake_requests (
  id                 bigserial PRIMARY KEY,
  request_no         text UNIQUE,
  source             text NOT NULL CHECK (source IN ('slack', 'backlog', 'email', 'manual')),
  -- new=未処理 / on_hold=保留 / accepted=受付済 / duplicate=重複 / dismissed=対象外
  state              text NOT NULL DEFAULT 'new'
                     CHECK (state IN ('new', 'on_hold', 'accepted', 'duplicate', 'dismissed')),
  -- 案件の取引モデル。Slack で選んだもの、または Backlog の課題種別からの推定。
  kind               text CHECK (kind IS NULL OR kind IN ('work', 'outsourcing', 'single')),
  title              text NOT NULL,
  detail             text,
  counterparty_name  text,
  -- 相手先の推定（メールの差出人が取引先の連絡先に1件だけ当たったときなど）。受付で確定する。
  counterparty_id    bigint REFERENCES v3.parties(id),
  due_on             date,
  requester_slack_id text,
  requester_name     text,
  requester_email    text,
  -- Backlog の原票。読むだけ。
  backlog_issue_key  text UNIQUE,
  backlog_issue_id   bigint UNIQUE,
  backlog_status     text,
  backlog_updated_at timestamptz,
  backlog_snapshot   jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- メールの原票。受付で案件に繋ぐとき、スレッドとやり取りの記録に写す。
  email_thread_id    text,
  email_message_id   text UNIQUE,
  source_payload     jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- 受け付けたあとに Backlog 側が更新された。既読にすると消える。
  has_unseen_update  boolean NOT NULL DEFAULT false,
  matter_id          bigint REFERENCES v3.matters(id),
  duplicate_of_id    bigint REFERENCES v3.intake_requests(id),
  -- 保留・対象外の理由
  reason             text,
  hold_until         date,
  handled_at         timestamptz,
  handled_by         text,
  created_by         text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (state <> 'accepted'  OR matter_id IS NOT NULL),
  CHECK (state <> 'duplicate' OR duplicate_of_id IS NOT NULL),
  CHECK (state <> 'dismissed' OR reason IS NOT NULL)
);
COMMENT ON TABLE v3.intake_requests IS
  '依頼の受付箱。Slack・Backlog・手動で入り、法務が受け付けて案件に繋ぐ。消さない。';
CREATE INDEX IF NOT EXISTS intake_requests_open_idx
  ON v3.intake_requests (state, created_at DESC)
  WHERE state IN ('new', 'on_hold') OR has_unseen_update;
CREATE INDEX IF NOT EXISTS intake_requests_matter_idx
  ON v3.intake_requests (matter_id) WHERE matter_id IS NOT NULL;

-- 先に流した版（メールの列が無い）にも追いつかせる。
ALTER TABLE v3.intake_requests ADD COLUMN IF NOT EXISTS counterparty_id bigint REFERENCES v3.parties(id);
ALTER TABLE v3.intake_requests ADD COLUMN IF NOT EXISTS email_thread_id text;
ALTER TABLE v3.intake_requests ADD COLUMN IF NOT EXISTS email_message_id text UNIQUE;
ALTER TABLE v3.intake_requests ADD COLUMN IF NOT EXISTS source_payload jsonb NOT NULL DEFAULT '{}'::jsonb;
DO $a052$
DECLARE con text;
BEGIN
  SELECT conname INTO con FROM pg_constraint
   WHERE conrelid = 'v3.intake_requests'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%source%' AND pg_get_constraintdef(oid) NOT LIKE '%email%';
  IF con IS NOT NULL THEN
    EXECUTE format('ALTER TABLE v3.intake_requests DROP CONSTRAINT %I', con);
    ALTER TABLE v3.intake_requests ADD CONSTRAINT intake_requests_source_check
      CHECK (source IN ('slack', 'backlog', 'email', 'manual'));
  END IF;
END $a052$;
CREATE INDEX IF NOT EXISTS intake_requests_thread_idx
  ON v3.intake_requests (email_thread_id) WHERE email_thread_id IS NOT NULL;

-- 行は消さない。003_grants.sql も同じ内容にしてある。
REVOKE ALL ON v3.intake_requests FROM legalbridge_v3_runtime;
GRANT SELECT, INSERT, UPDATE ON v3.intake_requests TO legalbridge_v3_runtime;
GRANT USAGE, SELECT ON SEQUENCE v3.intake_requests_id_seq TO legalbridge_v3_runtime;

-- ---------------------------------------------------------------------
-- A-053 稟議（V1 の ringi_records・ringi_documents などの置き換え）
--   稟議（R-00001）と取締役会決議（B-00001）の台帳。文書・契約・条件・案件・作品と
--   多対多で繋ぐ（V1 は文書・契約・条件・作品ごとに別の表だった）。
--   稟議は消さない（取り下げは status='cancelled'）。繋ぎは外せる（監査に残す）。
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS v3.ringi (
  id               bigserial PRIMARY KEY,
  ringi_no         text NOT NULL UNIQUE CHECK (ringi_no ~ '^(R|B)-[0-9]{5}$'),
  decision_type    text NOT NULL DEFAULT 'ringi'
                   CHECK (decision_type IN ('ringi', 'board_resolution')),
  title            text NOT NULL,
  category         text,
  owner_name       text,
  owner_department text,
  approved_on      date,
  backlog_issue_key text,
  status           text NOT NULL DEFAULT 'open'
                   CHECK (status IN ('open', 'approved', 'rejected', 'closed', 'cancelled')),
  total_budget     numeric(15,2),
  remarks          text,
  legacy_id        integer,
  created_by       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK ((decision_type = 'board_resolution') = (ringi_no LIKE 'B-%'))
);
COMMENT ON TABLE v3.ringi IS '稟議（R-）と取締役会決議（B-）。消さない。取り下げは cancelled。';
CREATE UNIQUE INDEX IF NOT EXISTS ringi_legacy_uq ON v3.ringi (legacy_id) WHERE legacy_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS v3.ringi_links (
  ringi_id    bigint NOT NULL REFERENCES v3.ringi(id),
  target_type text NOT NULL CHECK (target_type IN ('document', 'agreement', 'condition', 'matter', 'work')),
  target_id   bigint NOT NULL,
  linked_at   timestamptz NOT NULL DEFAULT now(),
  linked_by   text,
  PRIMARY KEY (ringi_id, target_type, target_id)
);
CREATE INDEX IF NOT EXISTS ringi_links_target_idx ON v3.ringi_links (target_type, target_id);

REVOKE ALL ON v3.ringi FROM legalbridge_v3_runtime;
GRANT SELECT, INSERT, UPDATE ON v3.ringi TO legalbridge_v3_runtime;
GRANT USAGE, SELECT ON SEQUENCE v3.ringi_id_seq TO legalbridge_v3_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON v3.ringi_links TO legalbridge_v3_runtime;

-- ---------------------------------------------------------------------
-- A-054 関連当事者（V1 の gas/RPT.gs・migrations/0077 の置き換え）
--   会社法の利益相反・競業（356条）と、会計基準の関連当事者（基準第11号）を判定する
--   ための台帳。会社は取引先（parties）に印を付けて持つ。
--   役員の役職・株主構成は「丸ごと差し替え」で直すので、行を消せるようにする
--   （差し替え前の中身は監査に残す）。
-- ---------------------------------------------------------------------
ALTER TABLE v3.parties ADD COLUMN IF NOT EXISTS rpt_entity boolean NOT NULL DEFAULT false;
ALTER TABLE v3.parties ADD COLUMN IF NOT EXISTS has_board boolean NOT NULL DEFAULT false;
ALTER TABLE v3.parties ADD COLUMN IF NOT EXISTS related_party boolean NOT NULL DEFAULT false;
ALTER TABLE v3.parties ADD COLUMN IF NOT EXISTS related_party_type text;
ALTER TABLE v3.parties ADD COLUMN IF NOT EXISTS related_party_note text;
COMMENT ON COLUMN v3.parties.rpt_entity IS '関連当事者の判定に使う会社（グループ会社・役員の関係会社など）。';
COMMENT ON COLUMN v3.parties.has_board IS '取締役会を置いているか。承認機関（取締役会／株主総会）の判定に使う。';
CREATE INDEX IF NOT EXISTS parties_rpt_idx ON v3.parties (id) WHERE rpt_entity;

CREATE TABLE IF NOT EXISTS v3.officers (
  id          bigserial PRIMARY KEY,
  officer_key text NOT NULL UNIQUE,         -- 職員コード、社外役員は氏名
  name        text NOT NULL,
  staff_id    bigint REFERENCES v3.staff(id),
  voided_at   timestamptz,
  legacy_id   integer,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS officers_legacy_uq ON v3.officers (legacy_id) WHERE legacy_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS v3.officer_roles (
  id          bigserial PRIMARY KEY,
  officer_id  bigint NOT NULL REFERENCES v3.officers(id),
  party_id    bigint NOT NULL REFERENCES v3.parties(id),
  title       text NOT NULL CHECK (title IN ('代表取締役', '取締役', '社外取締役', '監査役', '執行役員', '会計参与')),
  is_director boolean NOT NULL DEFAULT true,
  UNIQUE (officer_id, party_id, title)
);

CREATE TABLE IF NOT EXISTS v3.party_shareholdings (
  id                bigserial PRIMARY KEY,
  party_id          bigint NOT NULL REFERENCES v3.parties(id),
  holder_kind       text NOT NULL CHECK (holder_kind IN ('party', 'officer')),
  holder_party_id   bigint REFERENCES v3.parties(id),
  holder_officer_id bigint REFERENCES v3.officers(id),
  voting_pct        numeric(7,4) NOT NULL CHECK (voting_pct > 0 AND voting_pct <= 100),
  CHECK ((holder_kind = 'party') = (holder_party_id IS NOT NULL)),
  CHECK ((holder_kind = 'officer') = (holder_officer_id IS NOT NULL)),
  CHECK (holder_party_id IS NULL OR holder_party_id <> party_id)
);
CREATE INDEX IF NOT EXISTS party_shareholdings_party_idx ON v3.party_shareholdings (party_id);

-- 取締役会の議案（稟議の B- 番号に 1 対 1 で付く）。
CREATE TABLE IF NOT EXISTS v3.ringi_related_party (
  ringi_id          bigint PRIMARY KEY REFERENCES v3.ringi(id),
  party_id          bigint REFERENCES v3.parties(id),
  meeting_on        date,
  txn_type          text NOT NULL,
  party_a           text NOT NULL,
  party_b           text NOT NULL,
  amount_ex_tax     numeric(15,2),
  is_conflict       boolean NOT NULL DEFAULT false,
  is_related_party  boolean NOT NULL DEFAULT false,
  related_category  text,
  conflict_types    jsonb NOT NULL DEFAULT '[]'::jsonb,
  excluded_officers jsonb NOT NULL DEFAULT '[]'::jsonb,
  judgement         jsonb NOT NULL DEFAULT '{}'::jsonb,
  rp_status         text NOT NULL DEFAULT 'pending'
                    CHECK (rp_status IN ('pending', 'approved', 'rejected', 'deferred')),
  note              text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
COMMENT ON COLUMN v3.ringi_related_party.judgement IS '起票したときの判定書（画面の判定結果をそのまま）。';

GRANT SELECT, INSERT, UPDATE, DELETE ON v3.officer_roles, v3.party_shareholdings TO legalbridge_v3_runtime;
GRANT SELECT, INSERT, UPDATE ON v3.officers, v3.ringi_related_party TO legalbridge_v3_runtime;
REVOKE DELETE, TRUNCATE ON v3.officers, v3.ringi_related_party FROM legalbridge_v3_runtime;
GRANT USAGE, SELECT ON SEQUENCE v3.officers_id_seq, v3.officer_roles_id_seq,
                                v3.party_shareholdings_id_seq TO legalbridge_v3_runtime;

-- ---------------------------------------------------------------------
-- A-055 依頼者の資料アップロード（V1 の /attachments/upload の置き換え）
--   依頼者は署名付きのリンクから資料を上げる（V3 に入れない人でも上げられる）。
--   ファイルは Drive、ここにはその記録。依頼（受付箱）か案件に繋ぐ。消さない。
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS v3.requester_uploads (
  id                bigserial PRIMARY KEY,
  upload_no         text NOT NULL UNIQUE,              -- ATT-YYYY-NNNNN
  intake_request_id bigint REFERENCES v3.intake_requests(id),
  matter_id         bigint REFERENCES v3.matters(id),
  kind              text NOT NULL DEFAULT 'reference'
                    CHECK (kind IN ('counterparty_draft', 'own_draft', 'reference')),
  file_name         text NOT NULL,
  mime_type         text,
  size_bytes        bigint,
  drive_file_id     text,
  drive_url         text,
  uploader_email    text,
  note              text,
  uploaded_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (intake_request_id IS NOT NULL OR matter_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS requester_uploads_matter_idx ON v3.requester_uploads (matter_id);
CREATE INDEX IF NOT EXISTS requester_uploads_request_idx ON v3.requester_uploads (intake_request_id);

REVOKE ALL ON v3.requester_uploads FROM legalbridge_v3_runtime;
GRANT SELECT, INSERT, UPDATE ON v3.requester_uploads TO legalbridge_v3_runtime;
GRANT USAGE, SELECT ON SEQUENCE v3.requester_uploads_id_seq TO legalbridge_v3_runtime;

-- ---------------------------------------------------------------------
-- A-056 税区分「税込（海外・内税）」（included）
--   海外（クロスボーダー）の取引は、消費税・VAT 等を金額に含め、上乗せも内訳も出さない
--   （海外発注書の約款 6.5 条）。非課税（exempt）で代用すると、会計の出力で立替金に振られ、
--   源泉の対象からも外れるので、別の区分にする。税率は 0（上乗せしない）、会計では小計に入る。
-- ---------------------------------------------------------------------
DO $a056$
DECLARE con text;
BEGIN
  FOR con IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'v3.conditions'::regclass AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%tax_category%'
       AND pg_get_constraintdef(oid) NOT LIKE '%included%'
  LOOP
    EXECUTE format('ALTER TABLE v3.conditions DROP CONSTRAINT %I', con);
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.conditions'::regclass AND conname = 'conditions_tax_category_chk') THEN
    ALTER TABLE v3.conditions ADD CONSTRAINT conditions_tax_category_chk
      CHECK (tax_category IN ('taxable', 'reduced', 'exempt', 'included'));
  END IF;
END $a056$;
COMMENT ON COLUMN v3.conditions.tax_category IS
  '税区分。taxable=課税10% / reduced=軽減8% / exempt=非課税・不課税（立替金） / included=税込（海外・内税。上乗せしない）';

-- ---------------------------------------------------------------------
-- A-057 非居住者と租税条約（源泉徴収）
--   非居住者への支払の源泉は、国内法では一律 20.42%（所得税法 212 条）で、居住者の
--   10.21%／20.42% の段階とは違う。租税条約の届出書・居住者証明書が支払日までに届いて
--   いれば条約の税率（0% を含む）。海外発注書の約款 6.2・6.4 条と同じ規則。
--   引くかどうか（国内源泉所得か）は、これまでどおり withholding の印で人が決める。
--   非居住者は「個人なら自動で対象」にしない（海外で行う役務は原則として源泉が要らない）。
-- ---------------------------------------------------------------------
ALTER TABLE v3.parties ADD COLUMN IF NOT EXISTS residency text NOT NULL DEFAULT 'resident';
ALTER TABLE v3.parties ADD COLUMN IF NOT EXISTS residence_country text;
ALTER TABLE v3.parties ADD COLUMN IF NOT EXISTS treaty_rate_pct numeric(5,2);
ALTER TABLE v3.parties ADD COLUMN IF NOT EXISTS treaty_docs_received_on date;
ALTER TABLE v3.parties ADD COLUMN IF NOT EXISTS treaty_note text;
DO $a057$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.parties'::regclass AND conname = 'parties_residency_chk') THEN
    ALTER TABLE v3.parties ADD CONSTRAINT parties_residency_chk
      CHECK (residency IN ('resident', 'non_resident'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.parties'::regclass AND conname = 'parties_treaty_rate_chk') THEN
    ALTER TABLE v3.parties ADD CONSTRAINT parties_treaty_rate_chk
      CHECK (treaty_rate_pct IS NULL OR (treaty_rate_pct >= 0 AND treaty_rate_pct <= 20.42));
  END IF;
END $a057$;
COMMENT ON COLUMN v3.parties.residency IS 'resident=居住者（国内）/ non_resident=非居住者（海外）。源泉の税率の出し方が変わる';
COMMENT ON COLUMN v3.parties.treaty_rate_pct IS '租税条約の源泉の税率（%）。届出書・居住者証明書が支払日までにあるときだけ使う。無ければ国内法 20.42%';
COMMENT ON COLUMN v3.parties.treaty_docs_received_on IS '租税条約の届出書・居住者証明書を受け取った日。支払日より後なら条約の税率は使わない';

-- ---------------------------------------------------------------------
-- A-058 支払文書の依頼を案件にせず処理する（docs/v3-request-inbox.md §8）
--   検収書・利用許諾計算書の依頼は、毎期の定型業務で案件にするほどのやり取りが無い。
--   受付箱で「案件にせず処理」を選ぶと、依頼そのものを小さなチケットとして追う。
--     - handling：matter=案件で対応 / direct=案件にせず処理
--     - 担当者・対応完了の日時
--     - 依頼者への Slack の DM を1本のスレッドにまとめる（最初の DM の ts）
--   依頼に繋ぐもの（intake_request_links）：
--     - condition … 対象の番号（契約書番号）から引き当てた条件
--     - document  … 人が手で繋いだ文書（自動の引き当てに当たらないとき）
--   工程（受付→作成→送付→支払予定→支払）は保存しない。文書・送付・支払から導く。
--   発注書が案件に入っている検収書の依頼は、その案件へ接続する（直で処理しない）。
-- ---------------------------------------------------------------------
-- 274（段 5。intake_requests_accepted_matter_chk が印）が当たっていれば handling は作り直さない。
--   扱いは案件の scale から導く（docs/v3-matter-task-unification.md §11.3）。
DO $a058h$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'intake_requests_accepted_matter_chk') THEN
    ALTER TABLE v3.intake_requests ADD COLUMN IF NOT EXISTS handling text;
  END IF;
END $a058h$;
ALTER TABLE v3.intake_requests ADD COLUMN IF NOT EXISTS assignee_staff_id bigint REFERENCES v3.staff(id);
ALTER TABLE v3.intake_requests ADD COLUMN IF NOT EXISTS done_at timestamptz;
ALTER TABLE v3.intake_requests ADD COLUMN IF NOT EXISTS done_by text;
ALTER TABLE v3.intake_requests ADD COLUMN IF NOT EXISTS slack_thread_ts text;
DO $a058$
DECLARE con text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'intake_requests_accepted_matter_chk') THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.intake_requests'::regclass AND conname = 'intake_requests_handling_chk') THEN
    ALTER TABLE v3.intake_requests ADD CONSTRAINT intake_requests_handling_chk
      CHECK (handling IS NULL OR handling IN ('matter', 'direct'));
  END IF;
  -- 受付済は案件が要る、を「案件で対応なら」に緩める。
  SELECT conname INTO con FROM pg_constraint
   WHERE conrelid = 'v3.intake_requests'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%accepted%' AND pg_get_constraintdef(oid) LIKE '%matter_id%'
     AND pg_get_constraintdef(oid) NOT LIKE '%direct%';
  IF con IS NOT NULL THEN
    EXECUTE format('ALTER TABLE v3.intake_requests DROP CONSTRAINT %I', con);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.intake_requests'::regclass AND conname = 'intake_requests_accepted_chk') THEN
    ALTER TABLE v3.intake_requests ADD CONSTRAINT intake_requests_accepted_chk
      CHECK (state <> 'accepted' OR matter_id IS NOT NULL OR handling = 'direct');
  END IF;
END $a058$;
DO $a058u$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'intake_requests_accepted_matter_chk') THEN
    UPDATE v3.intake_requests SET handling = 'matter'
     WHERE state = 'accepted' AND matter_id IS NOT NULL AND handling IS NULL;
    CREATE INDEX IF NOT EXISTS intake_requests_direct_idx
      ON v3.intake_requests (done_at, due_on) WHERE handling = 'direct';
    COMMENT ON COLUMN v3.intake_requests.handling IS 'matter=案件で対応 / direct=案件にせず処理（検収書・計算書の依頼）';
  END IF;
END $a058u$;
CREATE INDEX IF NOT EXISTS intake_requests_slack_thread_idx
  ON v3.intake_requests (slack_thread_ts) WHERE slack_thread_ts IS NOT NULL;
COMMENT ON COLUMN v3.intake_requests.slack_thread_ts IS '依頼者への最初の DM の ts。以後の知らせはこのスレッドに返す';

CREATE TABLE IF NOT EXISTS v3.intake_request_links (
  request_id  bigint NOT NULL REFERENCES v3.intake_requests(id),
  target_type text NOT NULL CHECK (target_type IN ('condition', 'document')),
  target_id   bigint NOT NULL,
  created_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (request_id, target_type, target_id)
);
COMMENT ON TABLE v3.intake_request_links IS
  '案件にせず処理する依頼（A-058）に繋ぐ条件・文書。工程はここから導く。';
CREATE INDEX IF NOT EXISTS intake_request_links_target_idx
  ON v3.intake_request_links (target_type, target_id);
-- 繋ぎは付け外しできる（人が繋いだ文書を外す）。
GRANT SELECT, INSERT, DELETE ON v3.intake_request_links TO legalbridge_v3_runtime;

-- ---------------------------------------------------------------------
-- A-059 許諾料の台帳（作品 › 利用許諾計算。docs/royalty-ledger.md）
--   作家 × 作品（作家 × N 作品）で、条件を毎期くり返し使って計算書を出す。
--     - conditions.statement_timing：計算書の出し方。
--         periodic=時限式（予定明細の締めで回る）/ event=イベント式（製造・刷のたびに回る）
--         空なら利用形態から決める（紙出版はイベント式、それ以外は時限式）。
--     - parties.royalty_bundle：作家の計算書のまとめ方。
--         per_work=作品ごと（既定）/ per_party=作家でまとめる（同じ支払日の回を1枚に）
--     - royalty_round_skips：その回は報告が無かった（今期は無し）。条件 × 予定明細の回。
-- ---------------------------------------------------------------------
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS statement_timing text;
ALTER TABLE v3.parties ADD COLUMN IF NOT EXISTS royalty_bundle text;
DO $a059$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.conditions'::regclass AND conname = 'conditions_statement_timing_chk') THEN
    ALTER TABLE v3.conditions ADD CONSTRAINT conditions_statement_timing_chk
      CHECK (statement_timing IS NULL OR statement_timing IN ('periodic', 'event'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.parties'::regclass AND conname = 'parties_royalty_bundle_chk') THEN
    ALTER TABLE v3.parties ADD CONSTRAINT parties_royalty_bundle_chk
      CHECK (royalty_bundle IS NULL OR royalty_bundle IN ('per_work', 'per_party'));
  END IF;
END $a059$;
COMMENT ON COLUMN v3.conditions.statement_timing IS
  '計算書の出し方。periodic=時限式（締めで回る）/ event=イベント式（製造・刷のたび）。空は利用形態から';
COMMENT ON COLUMN v3.parties.royalty_bundle IS
  '許諾料の計算書のまとめ方。per_work=作品ごと / per_party=作家でまとめる（同じ支払日の回を1枚に）。空は作品ごと';

CREATE TABLE IF NOT EXISTS v3.royalty_round_skips (
  condition_id bigint NOT NULL REFERENCES v3.conditions(id),
  schedule_id  bigint NOT NULL REFERENCES v3.condition_schedules(id) ON DELETE CASCADE,
  reason       text,
  created_by   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (condition_id, schedule_id)
);
COMMENT ON TABLE v3.royalty_round_skips IS
  '許諾料の回で「今期は無し」（報告が来なかった）にしたもの。取り消せる。A-059';
GRANT SELECT, INSERT, DELETE ON v3.royalty_round_skips TO legalbridge_v3_runtime;

-- ---------------------------------------------------------------------
-- A-060 依頼と許諾料の回を、人が選んで紐づける（docs/royalty-ledger.md §5）
--   計算書の依頼を台帳のどの回の分かは、自動では決めない。依頼の画面からも
--   台帳の回からも選んで繋ぐ。繋ぎ先は回を作っているもの：
--     schedule … 時限式の回（予定明細の1行）
--     event    … イベント式の回（製造・刷の実績1件）
-- ---------------------------------------------------------------------
DO $a060$
DECLARE con text;
BEGIN
  SELECT conname INTO con FROM pg_constraint
   WHERE conrelid = 'v3.intake_request_links'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%target_type%' AND pg_get_constraintdef(oid) NOT LIKE '%schedule%';
  IF con IS NOT NULL THEN
    EXECUTE format('ALTER TABLE v3.intake_request_links DROP CONSTRAINT %I', con);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.intake_request_links'::regclass AND conname = 'intake_request_links_type_chk') THEN
    ALTER TABLE v3.intake_request_links ADD CONSTRAINT intake_request_links_type_chk
      CHECK (target_type IN ('condition', 'document', 'schedule', 'event'));
  END IF;
END $a060$;

-- ---------------------------------------------------------------------
-- A-061 実績の言語・地域（docs/royalty-ledger.md §3.1）
--   1本の許諾（OUT 条件）で英語・フランス語を出していても、相手からの報告は
--   英語版・フランス語版で別々に来る。条件は利用形態ごとに1本のまま、言語・地域は
--   実績が持つ。台帳の行（来るはずの行）と計算書の製品名・許諾範囲はこれで分ける。
--   空は「指定なし」（許諾先・条件の範囲全体）。値は表示名（英語・北米 など）。
-- ---------------------------------------------------------------------
ALTER TABLE v3.condition_events ADD COLUMN IF NOT EXISTS scope_languages text[];
ALTER TABLE v3.condition_events ADD COLUMN IF NOT EXISTS scope_regions text[];
COMMENT ON COLUMN v3.condition_events.scope_languages IS
  'この実績（報告）の言語。空は指定なし。1本の許諾で複数言語を出していて報告が言語ごとに来るときに入れる（A-061）';
COMMENT ON COLUMN v3.condition_events.scope_regions IS
  'この実績（報告）の地域。空は指定なし（A-061）';

-- ---------------------------------------------------------------------
-- A-062 許諾料の台帳の「予定」の行（docs/royalty-ledger.md §3.3）
--   数字はまだ無いが、この許諾先・言語・地域から報告が来るはず、という行を
--   人が先に置く。from_on 以降の締めの回で「来るはず」として待つ（前の回に
--   あった行と同じ扱い）。数字が来たら実績になり、来なければ「報告なし」か
--   「予定を外す」（行を消す）。
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS v3.royalty_expected_lines (
  id               bigserial PRIMARY KEY,
  condition_id     bigint NOT NULL REFERENCES v3.conditions(id),
  out_condition_id bigint REFERENCES v3.conditions(id),
  scope_languages  text[],
  scope_regions    text[],
  from_on          date NOT NULL,
  note             text,
  created_by       text,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS royalty_expected_lines_condition_idx
  ON v3.royalty_expected_lines (condition_id);
COMMENT ON TABLE v3.royalty_expected_lines IS
  '許諾料の台帳の「予定」の行。この許諾先・言語・地域から from_on 以降の回に報告が来るはず。A-062';
GRANT SELECT, INSERT, DELETE ON v3.royalty_expected_lines TO legalbridge_v3_runtime;
GRANT USAGE, SELECT ON SEQUENCE v3.royalty_expected_lines_id_seq TO legalbridge_v3_runtime;

-- ---------------------------------------------------------------------
-- A-063 許諾先専用の IN 条件（docs/royalty-ledger.md §3.7）
--   取得（IN）の再許諾・他社販売の条件は、ふつう作家×作品で1本（一律。その作品の
--   許諾先すべてに効く）。契約が特定の許諾先だけ別の料率にしているときは、その
--   許諾先を「対象の許諾先」として持つ（許諾先専用）。台帳はその許諾先の OUT 条件
--   の行だけをこの条件の下に並べ、一律の条件からは外す。
--   相手先（counterparty_id）はどちらも作家のまま。
-- ---------------------------------------------------------------------
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS target_party_id bigint REFERENCES v3.parties(id);
COMMENT ON COLUMN v3.conditions.target_party_id IS
  '対象の許諾先（取引先）。取得（IN）の再許諾・他社販売で、この許諾先だけに効く料率のとき。空なら一律。A-063';

-- ---------------------------------------------------------------------
-- A-064 デイリータスク：tasks を「案件の中の作業」と「案件にしない軽微な作業」の両方の
--       作業テーブルにする（docs/v3-request-inbox.md §10）
--   受付箱は振り分けだけにし、作業は tasks で追う。
--     - 軽微な依頼（検収書・計算書・定型文書など）は受付箱から tasks に 1 行起こす
--       （matter_id が空、request_id が依頼）。画面は「デイリータスク」。
--     - 大きな依頼は案件にし、案件の中の作業も同じ tasks（matter_id あり）。
--     - デイリータスクは「案件に移す」で matter_id を埋めるだけ（行は同じ）。
--   状態は 未着手（todo）／作業中（doing）／待ち（blocked）／完了（done）の 4 つ。
--   進み具合（受付→作成→送付→支払予定→支払）は保存せず、文書・支払から導く
--   （A-058 の工程と同じ）。完了は task.done_at。intake_requests.done_at は使わない。
-- ---------------------------------------------------------------------
-- 272（作業は必ず案件の中。tasks_request_status_idx が印）が当たっていれば、空にできる形に戻さない。
DO $a064n$
BEGIN
  IF to_regclass('v3.tasks_request_status_idx') IS NULL THEN
    ALTER TABLE v3.tasks ALTER COLUMN matter_id DROP NOT NULL;
  END IF;
END $a064n$;
-- 274（段 5）が当たっていれば request_id・purpose は作り直さない（案件の origin_request_id・purpose で持つ）。
DO $a064c$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'intake_requests_accepted_matter_chk') THEN
    ALTER TABLE v3.tasks ADD COLUMN IF NOT EXISTS request_id bigint REFERENCES v3.intake_requests(id);
    -- 依頼の種別。inspection=検収書 / royalty=利用許諾計算書 / template=定型文書 / other=その他
    ALTER TABLE v3.tasks ADD COLUMN IF NOT EXISTS purpose text;
  END IF;
END $a064c$;
ALTER TABLE v3.tasks ADD COLUMN IF NOT EXISTS done_at timestamptz;
ALTER TABLE v3.tasks ADD COLUMN IF NOT EXISTS done_by text;
ALTER TABLE v3.tasks ADD COLUMN IF NOT EXISTS created_by text;
ALTER TABLE v3.tasks ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE v3.tasks ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
DO $a064$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'intake_requests_accepted_matter_chk') THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.tasks'::regclass AND conname = 'tasks_purpose_chk') THEN
    ALTER TABLE v3.tasks ADD CONSTRAINT tasks_purpose_chk
      CHECK (purpose IS NULL OR purpose IN ('inspection', 'royalty', 'template', 'other'));
  END IF;
  -- 作業は案件の中か、依頼から起こしたものか、どちらか。宙に浮いた行を作らない。
  IF to_regclass('v3.tasks_request_status_idx') IS NULL AND NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.tasks'::regclass AND conname = 'tasks_owner_chk') THEN
    ALTER TABLE v3.tasks ADD CONSTRAINT tasks_owner_chk
      CHECK (matter_id IS NOT NULL OR request_id IS NOT NULL);
  END IF;
END $a064$;
DO $a064i$
BEGIN
  IF to_regclass('v3.tasks_request_status_idx') IS NULL THEN
    CREATE INDEX IF NOT EXISTS tasks_daily_idx ON v3.tasks (status, due_at) WHERE matter_id IS NULL;
  END IF;
END $a064i$;
DO $a064u$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'intake_requests_accepted_matter_chk') THEN RETURN; END IF;
  -- 依頼 1 件にタスクは 1 行。案件に移しても同じ行を使う。
  CREATE UNIQUE INDEX IF NOT EXISTS tasks_request_uidx ON v3.tasks (request_id) WHERE request_id IS NOT NULL;
  COMMENT ON COLUMN v3.tasks.request_id IS '受付箱から起こした作業の元の依頼。A-064';
  COMMENT ON COLUMN v3.tasks.purpose IS '依頼の種別（inspection / royalty / template / other）。進み具合の導き方が変わる。A-064';

  -- 受付箱で「案件にせず処理」していた依頼を、そのままデイリータスクにする。
  -- 272（作業は必ず案件の中）のあとは案件の無い行を作れないので流さない（271 が軽微な案件に入れ済み）。
  IF to_regclass('v3.tasks_request_status_idx') IS NULL THEN
    INSERT INTO v3.tasks (matter_id, request_id, title, purpose, assignee_staff_id, due_at, status,
                          done_at, done_by, created_by, created_at)
    SELECT NULL, r.id, r.title,
           CASE WHEN r.source_payload->>'purpose' IN ('inspection', 'royalty') THEN r.source_payload->>'purpose' ELSE 'other' END,
           r.assignee_staff_id,
           CASE WHEN r.due_on IS NULL THEN NULL ELSE (r.due_on::timestamp AT TIME ZONE 'Asia/Tokyo') END,
           CASE WHEN r.done_at IS NOT NULL THEN 'done' ELSE 'todo' END,
           r.done_at, r.done_by, COALESCE(r.handled_by, 'migration:a064'), COALESCE(r.handled_at, r.created_at)
      FROM v3.intake_requests r
     WHERE r.state = 'accepted' AND r.handling = 'direct'
       AND NOT EXISTS (SELECT 1 FROM v3.tasks t WHERE t.request_id = r.id);
  END IF;
END $a064u$;

-- 期限一覧：作業も出す。依頼番号は案件の元の依頼から（273 の列。274 で tasks.request_id を落とすので
-- そちらは見ない。273 の前でも流せるよう、列だけ先に足しておく）。
ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS origin_request_id bigint REFERENCES v3.intake_requests(id);
CREATE OR REPLACE VIEW v3.v_deadlines AS
SELECT 'matter'::text AS source, m.id AS ref_id, m.matter_no AS ref_no,
       m.title, m.due_on AS due_on, m.status
  FROM v3.matters m
 WHERE m.due_on IS NOT NULL AND m.status NOT IN ('done', 'canceled')
UNION ALL
SELECT 'agreement', a.id, a.agreement_no, a.title,
       CASE WHEN a.auto_renewal AND a.renewal_notice_months IS NOT NULL
            THEN a.expires_on - (a.renewal_notice_months || ' months')::interval
            ELSE a.expires_on END::date,
       a.status
  FROM v3.agreements a
 WHERE a.expires_on IS NOT NULL AND a.status = 'executed'
UNION ALL
SELECT 'payment', p.id, p.payment_no,
       COALESCE(pt.name, '') || ' への支払', p.due_on, p.status
  FROM v3.payments p
  LEFT JOIN v3.parties pt ON pt.id = p.party_id
 WHERE p.due_on IS NOT NULL AND p.status IN ('planned', 'approved')
UNION ALL
SELECT 'schedule', s.id, c.condition_no, c.name, COALESCE(s.pay_on, s.due_on), c.status
  FROM v3.condition_schedules s
  JOIN v3.conditions c ON c.id = s.condition_id
 WHERE COALESCE(s.pay_on, s.due_on) IS NOT NULL AND c.status = 'active'
UNION ALL
SELECT 'task', t.id, COALESCE(m.matter_no, r.request_no), t.title,
       (t.due_at AT TIME ZONE 'Asia/Tokyo')::date, t.status
  FROM v3.tasks t
  LEFT JOIN v3.matters m ON m.id = t.matter_id
  LEFT JOIN v3.intake_requests r ON r.id = m.origin_request_id
 WHERE t.due_at IS NOT NULL AND t.status <> 'done';

-- ---------------------------------------------------------------------
-- A-065 決定した文書の PDF の作り置き（documents/pdf-store.ts）
--   送るたび・開くたびに Chromium で描いていたので、メールも CloudSign も押してから
--   10〜20 秒かかっていた。決定した文書の本文は変わらないので、決定した瞬間に 1 度
--   描いてここに置き、以後はそれを返す。取込文書（Drive のファイルが実体）は置かない。
--   文書を消せば一緒に消える。無くても動く（次に使うときに描いて置く）。
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS v3.document_pdfs (
  document_id bigint PRIMARY KEY REFERENCES v3.documents(id) ON DELETE CASCADE,
  data        bytea NOT NULL,
  bytes       integer NOT NULL,
  sha256      text NOT NULL,
  renderer    text,
  rendered_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE v3.document_pdfs IS '決定した文書の PDF の作り置き。本文は rendered_values とひな形の版で固定なので、1 度描けば変わらない。A-065';
GRANT SELECT, INSERT, UPDATE, DELETE ON v3.document_pdfs TO legalbridge_v3_runtime;

-- ---------------------------------------------------------------------
-- A-066 業務委託の明細（1 行＝条件明細 1 本）の「単位」
--   見積書の行（式・P・個）をそのまま条件明細にする。数量・単価は既にあり、
--   単位だけ置き場が無かった。発注書・検収書の数量の後ろに出す。
-- ---------------------------------------------------------------------
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS unit_label text;
COMMENT ON COLUMN v3.conditions.unit_label IS '数量の単位（式・P・個 など）。発注書の明細に出す。A-066';

-- ---------------------------------------------------------------------
-- A-067 許諾料の計算書に取引モデル（利用形態）を混ぜるか
--   既定（空）は取引モデルごとに分ける＝計算書1枚＝取引モデル1つ。計算書の
--   日付見出し（製造完了日／入金日）・取引モデル概要・数量の欄が1つに決まる。
--   true は従来どおり、同じ製造日・同じ支払日なら取引モデルをまたいで1枚にする。
-- ---------------------------------------------------------------------
ALTER TABLE v3.parties ADD COLUMN IF NOT EXISTS royalty_mix_models boolean;
COMMENT ON COLUMN v3.parties.royalty_mix_models IS
  '許諾料の計算書に取引モデルを混ぜるか。空＝取引モデルごとに分ける（既定）/ true＝混ぜる。A-067';

-- ---------------------------------------------------------------------
-- A-068 共著の取り分（docs/royalty-shares.md）
--   作品に対する許諾料率は条件明細 1 本（全体率）が持ち、当社から複数の権利者へ
--   直接払うときだけ「誰に何 % か」を取り分明細で持つ。代表 1 者が受け取って
--   自分で分配する契約は、従来どおり条件の相手先 1 者だけ（取り分は持たない）。
--
--     condition_shares … 条件 × 権利者 × 取り分（百万分率）。合計 100% はアプリが担保する。
--     statements.payee_party_id / share_ppm … その計算書が誰の取り分か。
--       空なら従来どおり条件の相手先（1 本で 100%）。
--     同じ文書に同じ条件の計算書は受取人ごとに 1 本。
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS v3.condition_shares (
  id           bigserial PRIMARY KEY,
  condition_id bigint NOT NULL REFERENCES v3.conditions(id) ON DELETE CASCADE,
  party_id     bigint NOT NULL REFERENCES v3.parties(id),
  share_ppm    integer NOT NULL CHECK (share_ppm > 0 AND share_ppm <= 1000000),
  sort_order   int NOT NULL DEFAULT 0,
  note         text,
  UNIQUE (condition_id, party_id)
);
CREATE INDEX IF NOT EXISTS condition_shares_condition_idx ON v3.condition_shares (condition_id);
COMMENT ON TABLE v3.condition_shares IS
  '共著の取り分。条件（全体率）を権利者ごとに何 % に分けて当社から直接払うか。百万分率、合計 100%。A-068';
GRANT SELECT, INSERT, UPDATE, DELETE ON v3.condition_shares TO legalbridge_v3_runtime;
GRANT USAGE, SELECT ON SEQUENCE v3.condition_shares_id_seq TO legalbridge_v3_runtime;

ALTER TABLE v3.statements ADD COLUMN IF NOT EXISTS payee_party_id bigint REFERENCES v3.parties(id);
ALTER TABLE v3.statements ADD COLUMN IF NOT EXISTS share_ppm integer;
COMMENT ON COLUMN v3.statements.payee_party_id IS
  'この計算書の受取人（取り分のある条件のとき）。空なら条件の相手先。A-068';
COMMENT ON COLUMN v3.statements.share_ppm IS
  'この計算書が全体のうち何 % の取り分か（百万分率）。空なら 100%。A-068';
-- 1 枚の文書に、同じ条件の計算書を受取人ごとに 1 本（A-020 の索引を受取人つきに差し替える）。
DROP INDEX IF EXISTS v3.statements_document_condition_uq;
CREATE UNIQUE INDEX IF NOT EXISTS statements_document_condition_payee_uq
  ON v3.statements (document_id, condition_id, COALESCE(payee_party_id, 0));
CREATE INDEX IF NOT EXISTS statements_payee_idx
  ON v3.statements (payee_party_id) WHERE payee_party_id IS NOT NULL;

-- ---------------------------------------------------------------------
-- A-069 電子書籍売上の取込（docs/royalty-shares.md §5）
--   事業部の月次 Excel（販売月・書店・タイトル・CID・販売価格・DL数）を読んで、
--   作品の電子出版の IN 条件に実績（usage_type='pub_digital'）を立てる。
--   作品は CID（書店の配信コード）で当てる。当て方は一度決めたら覚える。
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS v3.ebook_work_codes (
  cid        text PRIMARY KEY,
  work_id    bigint NOT NULL REFERENCES v3.works(id),
  title      text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ebook_work_codes_work_idx ON v3.ebook_work_codes (work_id);
COMMENT ON TABLE v3.ebook_work_codes IS
  '電子書籍の配信コード（CID）→ 作品。売上の取込で当てた結果を覚える。A-069';
GRANT SELECT, INSERT, UPDATE, DELETE ON v3.ebook_work_codes TO legalbridge_v3_runtime;

-- ---------------------------------------------------------------------
-- A-070 共著の分配を誰がするか（docs/royalty-shares.md §1）
--   取り分（condition_shares）があるとき、
--     direct         … 当社が受取人ごとに直接払う（計算書は受取人ごとに 1 枚）
--     representative … 代表（条件の相手先）が受け取って自分で分配する。取り分は
--                      契約の記録として持つだけで、計算書と支払は相手先 1 件
--   空は direct。
-- ---------------------------------------------------------------------
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS distribution text;
DO $a070$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.conditions'::regclass AND conname = 'conditions_distribution_chk') THEN
    ALTER TABLE v3.conditions ADD CONSTRAINT conditions_distribution_chk
      CHECK (distribution IS NULL OR distribution IN ('direct', 'representative'));
  END IF;
END $a070$;
COMMENT ON COLUMN v3.conditions.distribution IS
  '共著の分配を誰がするか。direct=当社が受取人ごとに払う（既定）/ representative=代表（相手先）が分配。A-070';

-- ---------------------------------------------------------------------
-- A-071 決済の型（conditions/settlement-mode.ts）
--   条件明細が「この取引は何回払うものか」を持つ。予定明細（condition_schedules）は
--   1 行＝1 回の置き場で、何回あってよいかの決まりが無かった。
--     once        … 一回きり（成果物ありの業務委託、買い切り）
--     fixed_count … 回数固定。settlement_count 回（分割払い）
--     term_bound  … 期間で決まる。契約期間 ÷ settlement_cycle（顧問・保守、時限式の許諾料）
--     open        … 回数無制限。出来事のたび（製造・増刷）。終了後 settlement_grace_days（空は 60）まで
--   既存の条件は下の規則で埋める（空のものだけ。人が直した値は触らない）。
-- ---------------------------------------------------------------------
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS settlement_mode       text;
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS settlement_count      integer;
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS settlement_cycle      text;
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS settlement_grace_days integer;
DO $a071$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.conditions'::regclass AND conname = 'conditions_settlement_mode_chk') THEN
    ALTER TABLE v3.conditions ADD CONSTRAINT conditions_settlement_mode_chk
      CHECK (settlement_mode IS NULL OR settlement_mode IN ('once', 'fixed_count', 'term_bound', 'open'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.conditions'::regclass AND conname = 'conditions_settlement_cycle_chk') THEN
    ALTER TABLE v3.conditions ADD CONSTRAINT conditions_settlement_cycle_chk
      CHECK (settlement_cycle IS NULL OR settlement_cycle IN ('month', 'quarter', 'half_year', 'year'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.conditions'::regclass AND conname = 'conditions_settlement_shape_chk') THEN
    ALTER TABLE v3.conditions ADD CONSTRAINT conditions_settlement_shape_chk
      CHECK ((settlement_mode IS DISTINCT FROM 'fixed_count' OR (settlement_count IS NOT NULL AND settlement_count >= 2))
         AND (settlement_mode IS DISTINCT FROM 'term_bound' OR settlement_cycle IS NOT NULL)
         AND (settlement_grace_days IS NULL OR settlement_grace_days BETWEEN 0 AND 3650));
  END IF;
END $a071$;
COMMENT ON COLUMN v3.conditions.settlement_mode IS
  '決済の型。once=一回きり / fixed_count=回数固定 / term_bound=期間で決まる / open=回数無制限。A-071';
COMMENT ON COLUMN v3.conditions.settlement_count IS '回数固定のときの回数。A-071';
COMMENT ON COLUMN v3.conditions.settlement_cycle IS '期間で決まるときの周期。month / quarter / half_year / year。A-071';
COMMENT ON COLUMN v3.conditions.settlement_grace_days IS
  '終了日の後いつまで回を立ててよいか（日）。空は 60。回数無制限と期間で決まる型に効く。A-071';

-- 既存の条件を埋める（settlement_mode が空のものだけ）。
--   1. イベント式か、紙出版・OEM の許諾 → open
--   2. 時限式か、定期の予定明細がある → term_bound（周期は cycle の文字から。読めなければ 許諾=四半期 / 他=毎月）
--   3. 予定明細が 2 行以上 → fixed_count（行数）
--   4. それ以外 → once
WITH s AS (
  SELECT condition_id, count(*) AS n, count(*) FILTER (WHERE trigger_kind = 'periodic') AS periodic_n
    FROM v3.condition_schedules GROUP BY condition_id
), d AS (
  SELECT c.id,
         CASE
           WHEN c.statement_timing = 'event'
             OR (c.kind IN ('license', 'product') AND c.usage_type IN ('pub_print', 'oem')) THEN 'open'
           WHEN c.statement_timing = 'periodic' OR COALESCE(s.periodic_n, 0) > 0 THEN 'term_bound'
           WHEN COALESCE(s.n, 0) >= 2 THEN 'fixed_count'
           ELSE 'once'
         END AS mode,
         COALESCE(s.n, 0)::int AS n,
         CASE
           WHEN c.cycle ~* '四半期|quarter|3[かヶカ]月' THEN 'quarter'
           WHEN c.cycle ~* '半年|半期|6[かヶカ]月|half' THEN 'half_year'
           WHEN c.cycle ~* '年|annual|year' THEN 'year'
           WHEN c.cycle ~* '月|month' THEN 'month'
           WHEN c.kind IN ('license', 'product') THEN 'quarter'
           ELSE 'month'
         END AS cyc
    FROM v3.conditions c LEFT JOIN s ON s.condition_id = c.id
   WHERE c.settlement_mode IS NULL
)
UPDATE v3.conditions c
   SET settlement_mode  = d.mode,
       settlement_count = CASE WHEN d.mode = 'fixed_count' THEN d.n END,
       settlement_cycle = CASE WHEN d.mode = 'term_bound' THEN d.cyc END
  FROM d WHERE d.id = c.id;

-- A-072 相手方の文書番号（documents/cite-no.ts）
--   相手方から届いた文書（取り込んだ契約書・発注書・覚書）や、当社の文書に相手方が
--   付けた番号の控え。当社の番号（document_no）とは別に持つ。
--   個別条件書・発注書・検収書・計算書で番号を引用するとき、文書フォームの
--   「番号の出し方」（manual_inputs._refNoMode：ours / theirs / both）で
--   当社番号・相手方番号・両方 を選べる。契約の相手方番号は agreements.counterparty_ref_no。
-- ---------------------------------------------------------------------
ALTER TABLE v3.documents ADD COLUMN IF NOT EXISTS counterparty_doc_no text;
COMMENT ON COLUMN v3.documents.counterparty_doc_no IS
  '相手方が付けた文書番号の控え。当社番号（document_no）とは別。引用するとき 当社／相手方／両方 を選べる。A-072';

-- ---------------------------------------------------------------------
-- A-073 準委任の時間精算（conditions/time-settlement.ts）
--   準委任（役務提供）の委託料には、成果物や固定額で精算するものと、月間の包括枠
--   （コアタイム）を持ち、実績時間で精算するものがある。時間精算の条件は、
--   役務提供完了通知書（service_completion_notice）を検収書の代わりに出す。
--     time_settlement        … 時間精算か（既定 false＝固定額・成果物で精算）
--     hours_included         … 月間包括枠（時間）。実績がこの枠までは基本委託料（flat_amount）
--     overage_unit_amount    … 超過単価（最小通貨単位／時間）。枠を超えた分の追加委託料
--     shortfall_unit_amount  … 控除単価（最小通貨単位／時間）。空なら未消化でも減額しない
--   実績（condition_events）には 実績時間（hours）と 月次業務報告書の受領日（report_received_on）を持つ。
-- ---------------------------------------------------------------------
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS time_settlement       boolean NOT NULL DEFAULT false;
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS hours_included        numeric(8,2);
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS overage_unit_amount   bigint;
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS shortfall_unit_amount bigint;
DO $a073$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.conditions'::regclass AND conname = 'conditions_time_settlement_chk') THEN
    ALTER TABLE v3.conditions ADD CONSTRAINT conditions_time_settlement_chk
      CHECK ((NOT time_settlement OR (hours_included IS NOT NULL AND hours_included > 0 AND overage_unit_amount IS NOT NULL))
         AND (hours_included IS NULL OR hours_included >= 0)
         AND (overage_unit_amount IS NULL OR overage_unit_amount >= 0)
         AND (shortfall_unit_amount IS NULL OR shortfall_unit_amount >= 0));
  END IF;
END $a073$;
COMMENT ON COLUMN v3.conditions.time_settlement IS
  '準委任の時間精算か。true なら包括枠（hours_included）までは基本委託料、超過は overage_unit_amount × 時間。A-073';
COMMENT ON COLUMN v3.conditions.hours_included IS '月間包括枠（時間）。時間精算のときだけ。A-073';
COMMENT ON COLUMN v3.conditions.overage_unit_amount IS '超過単価（最小通貨単位／時間）。A-073';
COMMENT ON COLUMN v3.conditions.shortfall_unit_amount IS '控除単価（最小通貨単位／時間）。空なら未消化でも減額しない。A-073';
ALTER TABLE v3.condition_events ADD COLUMN IF NOT EXISTS hours              numeric(8,2);
ALTER TABLE v3.condition_events ADD COLUMN IF NOT EXISTS report_received_on date;
COMMENT ON COLUMN v3.condition_events.hours IS '実績時間。時間精算の役務提供の回。A-073';
COMMENT ON COLUMN v3.condition_events.report_received_on IS '月次業務報告書の受領日。役務提供完了通知書に出す。A-073';

-- ---------------------------------------------------------------------
-- A-075 制作対価を利用許諾料で払う発注（conditions/royalty-in-lieu.ts。T17）
--   原稿・イラストなど受注者帰属の成果物の制作を、別途の制作報酬ではなく利用許諾料
--   （印税）で払う。委託料の行の確定額は「保証利用許諾料」（発行の有無にかかわらず
--   受領後 60 日以内に払う最低保証）で、利用許諾条件の MG と同じ額。料率型の利用許諾料
--   はその超過分だけ計算書で払う。取適法・フリーランス法の 60 日以内・買いたたき・
--   一方的決定の受け皿がこの保証額（0 円の委託料にしない）。
--     license_fee_basis            … in_lieu を追加（保証利用許諾料が制作対価を兼ねる）
--     reward_label                 … 委託料の行の報酬名の上書き（紙は「保証利用許諾料（利用許諾料は別途）」）
--     royalty_exempt_first_copies  … 印税対象外（初版の献本等。部数）
--     royalty_exempt_later_pct     … 印税対象外（2 版目以降の献本等。発行部数の %）
--     condition_fee_covers         … 利用許諾条件 × その利用許諾料が対価を兼ねる委託料の条件
-- ---------------------------------------------------------------------
ALTER TABLE v3.conditions DROP CONSTRAINT IF EXISTS conditions_license_fee_basis_chk;
ALTER TABLE v3.conditions ADD CONSTRAINT conditions_license_fee_basis_chk
  CHECK (license_fee_basis IN ('separate', 'included', 'free', 'in_lieu'));
COMMENT ON COLUMN v3.conditions.license_fee_basis IS
  '許諾料の扱い（separate=別途 / included=業務委託報酬に含む / free=無償 / in_lieu=初版の利用許諾料を委託報酬として支払済み）。許諾条件だけが意味を持つ。';
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS reward_label text;
COMMENT ON COLUMN v3.conditions.reward_label IS
  '報酬名の上書き（保証利用許諾料 など）。発注書・検収書の金額欄の小さな行に出る。空なら導く。A-075';
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS royalty_exempt_first_copies integer;
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS royalty_exempt_later_pct numeric(5,2);
DO $a075$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.conditions'::regclass AND conname = 'conditions_royalty_exempt_chk') THEN
    ALTER TABLE v3.conditions ADD CONSTRAINT conditions_royalty_exempt_chk
      CHECK ((royalty_exempt_first_copies IS NULL OR royalty_exempt_first_copies >= 0)
         AND (royalty_exempt_later_pct IS NULL OR (royalty_exempt_later_pct >= 0 AND royalty_exempt_later_pct <= 100)));
  END IF;
END $a075$;
COMMENT ON COLUMN v3.conditions.royalty_exempt_first_copies IS '印税対象外の部数（初版の献本等）。空なら対象外なし。A-075';
COMMENT ON COLUMN v3.conditions.royalty_exempt_later_pct IS '印税対象外の割合（2 版目以降、発行部数の %）。空なら対象外なし。A-075';
CREATE TABLE IF NOT EXISTS v3.condition_fee_covers (
  license_condition_id bigint NOT NULL REFERENCES v3.conditions(id) ON DELETE CASCADE,
  service_condition_id bigint NOT NULL REFERENCES v3.conditions(id) ON DELETE CASCADE,
  PRIMARY KEY (license_condition_id, service_condition_id)
);
CREATE INDEX IF NOT EXISTS condition_fee_covers_service_idx ON v3.condition_fee_covers (service_condition_id);
COMMENT ON TABLE v3.condition_fee_covers IS
  '利用許諾条件（in_lieu）× その利用許諾料が制作対価を兼ねる委託料の条件。A-075';
GRANT SELECT, INSERT, UPDATE, DELETE ON v3.condition_fee_covers TO legalbridge_v3_runtime;

-- ---------------------------------------------------------------------
-- A-076 利用許諾条件のクレジット表記（works/credits.ts と対）
--   受注者帰属の成果物を当社が使うとき（出版・再許諾・自社製造）に表示するクレジット。
--   条件ごとに文言を持つか、作品のクレジット表記（work_credits。A-031）を引用する。
--   引用のときは文書を作る日時点の作品の表記（適用開始日が当日以前で最新の行）を差す。
--     credit_notice     … クレジット表記の文言（引用しないとき、または引用の控え）
--     credit_from_work  … 作品のクレジット表記を引用する（true なら作品の表記が勝つ）
-- ---------------------------------------------------------------------
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS credit_notice text;
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS credit_from_work boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN v3.conditions.credit_notice IS
  'クレジット表記（成果物を利用するときの表示。© 2026 著作者名／イラスト：◯◯ など）。許諾条件だけが意味を持つ。A-076';
COMMENT ON COLUMN v3.conditions.credit_from_work IS
  '作品のクレジット表記（work_credits）を引用するか。true なら文書は作品の今の表記を差す。A-076';

-- ---------------------------------------------------------------------
-- A-077 初版の利用許諾料を委託報酬として払う発注（conditions/royalty-in-lieu.ts。T17）
--   発注時は見込みの本体価格・初版部数・料率（・非加算部数）で仮計算した額を委託料の行の
--   確定額にし、納品後 60 日以内に本体価格と初版部数を確定して検収書で払う（下回れば仮計算額）。
--   2 版目以降は出版基本契約の個別契約による印税で、初版は計算書の対象外。
--     first_edition_price / first_edition_copies / first_edition_rate_ppm / confirm_within_days
--   いずれも利用許諾条件（license_fee_basis = in_lieu）の先頭の 1 本が持つ。AG は使わない。
-- ---------------------------------------------------------------------
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS first_edition_price    bigint;
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS first_edition_copies   integer;
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS first_edition_rate_ppm integer;
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS confirm_within_days    integer;
DO $a077$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.conditions'::regclass AND conname = 'conditions_first_edition_chk') THEN
    ALTER TABLE v3.conditions ADD CONSTRAINT conditions_first_edition_chk
      CHECK ((first_edition_price IS NULL OR first_edition_price >= 0)
         AND (first_edition_copies IS NULL OR first_edition_copies >= 0)
         AND (first_edition_rate_ppm IS NULL OR (first_edition_rate_ppm >= 0 AND first_edition_rate_ppm <= 1000000))
         AND (confirm_within_days IS NULL OR (confirm_within_days >= 1 AND confirm_within_days <= 60)));
  END IF;
END $a077$;
COMMENT ON COLUMN v3.conditions.first_edition_price    IS '初版の本体価格（最小通貨単位）。発注時は見込み、確定後は確定値。A-077';
COMMENT ON COLUMN v3.conditions.first_edition_copies   IS '初版発行部数。発注時は見込み、確定後は確定値。A-077';
COMMENT ON COLUMN v3.conditions.first_edition_rate_ppm IS '初版の料率（百万分率）。2 版目以降の rate_ppm とは別。A-077';
COMMENT ON COLUMN v3.conditions.confirm_within_days    IS '受領から何日以内に本体価格・初版部数を確定するか（60 以内）。A-077';

-- ---------------------------------------------------------------------
-- A-091 利用許諾料の価格の基準（conditions/royalty-in-lieu.ts）
--   再許諾先（KADOKAWA 等）へ卸す形では、基準が定価ではなく卸価格（再許諾先への供給価格）になる。
--   list=本体価格 / supply=卸価格 / receipts=発注者の受領額。空なら紙は本体価格、電子は受領額。
-- ---------------------------------------------------------------------
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS price_basis text;
DO $a091$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.conditions'::regclass AND conname = 'conditions_price_basis_chk') THEN
    ALTER TABLE v3.conditions ADD CONSTRAINT conditions_price_basis_chk
      CHECK (price_basis IS NULL OR price_basis IN ('list', 'supply', 'receipts'));
  END IF;
END $a091$;
COMMENT ON COLUMN v3.conditions.price_basis IS
  '利用許諾料の価格の基準（list=本体価格 / supply=卸価格＝再許諾先への供給価格 / receipts=発注者の受領額）。空なら紙は本体価格、電子は受領額。A-091';

-- ---------------------------------------------------------------------
-- A-078 作品の構成要素の役割：コアロジック／サブコンポーネント（core/part-role.ts）
--   ゲームでは原作のゲームデザインがコア、追加のイラスト等がサブ。出版では原稿がコア、イラスト・
--   装丁等がサブ。役割を種別（part_type）から読むだけでは出版の素材に読める種別が無いので、
--   part_role に明示で持つ（空なら種別から導く）。利用許諾条件は 作品 × パート × 利用形態 で立つ。
-- ---------------------------------------------------------------------
ALTER TABLE v3.work_parts ADD COLUMN IF NOT EXISTS part_role text;
DO $a078$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.work_parts'::regclass AND conname = 'work_parts_part_role_chk') THEN
    ALTER TABLE v3.work_parts ADD CONSTRAINT work_parts_part_role_chk
      CHECK (part_role IS NULL OR part_role IN ('core', 'sub'));
  END IF;
END $a078$;
COMMENT ON COLUMN v3.work_parts.part_role IS
  '役割（core=コアロジック / sub=サブコンポーネント）。空なら種別から導く（game_design・text はコア）。A-078';
UPDATE v3.work_parts SET part_role = 'core' WHERE part_role IS NULL AND part_type = 'game_design';

-- ---------------------------------------------------------------------
-- A-074 支払文書の送付・受領・過去分、製造予定、報告期限（paydocs/）
--   送付済みかどうかは、これまで画面ごとに gmail.send / cloudsign.send だけを見ていた。
--   CloudSign の画面から送ったもの・郵送・手渡し・別のメールで送ったもの・V1 から移した
--   ものが「未送付」に見えていた。送付と受領を 1 つの関数（document_delivery）で導く。
--     送付：gmail.send / cloudsign.send / cloudsign.applied(sent・executed) / document.sent_manual
--           （document.send_cleared・cloudsign.applied(unsent) で取り消し。新しい方が勝つ）
--     受領：document.received / document.confirmed / cloudsign.applied(executed)
--           （document.receipt_cleared で取り消し）
--     過去分：document.sent_manual の detail.via = 'past'（一括で送付済み扱い）
--   documents.inbound … 相手から受け取った文書（取込）。送付・受領を追わない。
--   production_plans … 製造・印刷の予定（能動の回の記録漏れを防ぐ）。手で入れるか、
--                      印刷・製造の発注書から候補を出して入れる（source='order'）。
--   conditions.report_due_days … 締めから報告期限までの日数。空なら 30 日。
-- ---------------------------------------------------------------------
ALTER TABLE v3.documents ADD COLUMN IF NOT EXISTS inbound boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN v3.documents.inbound IS
  '相手から受け取った文書（取込）。送付・受領を追わない（未送付に数えない）。A-074';

ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS report_due_days int;
DO $a074$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.conditions'::regclass AND conname = 'conditions_report_due_days_chk') THEN
    ALTER TABLE v3.conditions ADD CONSTRAINT conditions_report_due_days_chk
      CHECK (report_due_days IS NULL OR (report_due_days >= 0 AND report_due_days <= 366));
  END IF;
END $a074$;
COMMENT ON COLUMN v3.conditions.report_due_days IS
  '締めから報告（売上報告・月次報告）の期限までの日数。空なら 30 日。過ぎたら督促の対象。A-074';

CREATE TABLE IF NOT EXISTS v3.production_plans (
  id                 bigserial PRIMARY KEY,
  condition_id       bigint NOT NULL REFERENCES v3.conditions(id),
  planned_on         date NOT NULL,
  quantity           numeric(14,4),
  label              text,
  note               text,
  source             text NOT NULL DEFAULT 'manual',
  source_document_id bigint REFERENCES v3.documents(id),
  status             text NOT NULL DEFAULT 'open',
  event_id           bigint REFERENCES v3.condition_events(id),
  created_by         text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT production_plans_source_chk CHECK (source IN ('manual', 'order')),
  CONSTRAINT production_plans_status_chk CHECK (status IN ('open', 'done', 'dropped'))
);
CREATE INDEX IF NOT EXISTS production_plans_condition_idx ON v3.production_plans (condition_id, planned_on);
CREATE UNIQUE INDEX IF NOT EXISTS production_plans_order_uq
  ON v3.production_plans (condition_id, source_document_id) WHERE source_document_id IS NOT NULL;
COMMENT ON TABLE v3.production_plans IS
  '製造・印刷の予定。実績（製造）が入ったら done（event_id）。取りやめは dropped。A-074';
GRANT SELECT, INSERT, UPDATE, DELETE ON v3.production_plans TO legalbridge_v3_runtime;
GRANT USAGE, SELECT ON SEQUENCE v3.production_plans_id_seq TO legalbridge_v3_runtime;

CREATE OR REPLACE FUNCTION v3.document_delivery(p_document_id bigint)
RETURNS TABLE (sent_at timestamptz, sent_via text, received_at timestamptz, received_via text, past boolean)
LANGUAGE sql STABLE AS $fn$
  WITH ev AS (
    SELECT a.id, a.occurred_at, a.action, a.detail,
           CASE
             WHEN a.action IN ('gmail.send', 'cloudsign.send', 'document.sent_manual') THEN 'sent'
             WHEN a.action = 'cloudsign.applied' AND a.detail->>'status' IN ('sent', 'executed') THEN 'sent'
             WHEN a.action = 'document.send_cleared' THEN 'unsent'
             WHEN a.action = 'cloudsign.applied' AND a.detail->>'status' = 'unsent' THEN 'unsent'
           END AS send_kind,
           CASE
             WHEN a.action IN ('document.received', 'document.confirmed') THEN 'received'
             WHEN a.action = 'cloudsign.applied' AND a.detail->>'status' = 'executed' THEN 'received'
             WHEN a.action = 'document.receipt_cleared' THEN 'unreceived'
           END AS recv_kind
      FROM v3.audit_events a
     WHERE a.target_type = 'document' AND a.target_id = p_document_id
       AND a.action IN ('gmail.send', 'cloudsign.send', 'cloudsign.applied', 'document.sent_manual',
                        'document.send_cleared', 'document.received', 'document.confirmed', 'document.receipt_cleared')
  ),
  s AS (SELECT * FROM ev WHERE send_kind IS NOT NULL ORDER BY occurred_at DESC, id DESC LIMIT 1),
  r AS (SELECT * FROM ev WHERE recv_kind IS NOT NULL ORDER BY occurred_at DESC, id DESC LIMIT 1)
  SELECT CASE WHEN s.send_kind = 'sent' THEN s.occurred_at END,
         CASE WHEN s.send_kind <> 'sent' OR s.send_kind IS NULL THEN NULL
              WHEN s.action = 'gmail.send' THEN 'gmail'
              WHEN s.action IN ('cloudsign.send', 'cloudsign.applied') THEN 'cloudsign'
              ELSE COALESCE(NULLIF(s.detail->>'via', ''), 'other') END,
         CASE WHEN r.recv_kind = 'received' THEN r.occurred_at END,
         CASE WHEN r.recv_kind IS DISTINCT FROM 'received' THEN NULL
              WHEN r.action = 'cloudsign.applied' THEN 'cloudsign'
              WHEN r.action = 'document.confirmed' THEN 'confirmed'
              ELSE COALESCE(NULLIF(r.detail->>'via', ''), 'other') END,
         COALESCE(s.send_kind = 'sent' AND s.action = 'document.sent_manual' AND s.detail->>'via' = 'past', false)
    FROM (SELECT 1) one
    LEFT JOIN s ON true
    LEFT JOIN r ON true
$fn$;
COMMENT ON FUNCTION v3.document_delivery(bigint) IS
  '文書の送付・受領（監査記録から導く。新しい記録が勝つ）。sent_via: gmail / cloudsign / post / hand / email_other / past / other。A-074';
GRANT EXECUTE ON FUNCTION v3.document_delivery(bigint) TO legalbridge_v3_runtime;

-- ---------------------------------------------------------------------
-- 再許諾の種類（出版の再許諾の条件。pub_sub_print / pub_sub_digital）
--
--   出版の再許諾は「翻訳版（翻訳して出版・配信させる）」と「その他（子会社の版元・配信事業者など、
--   翻訳を伴わない再許諾）」が同じ利用形態に入っている。紙に「再許諾」とだけ出ると、どちらか読めない。
--     translation … 翻訳版の再許諾
--     other       … 翻訳以外の再許諾
--     空          … 決めていない（これまでの条件。紙には「再許諾」と出る）
-- ---------------------------------------------------------------------
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS sublicense_kind text;
DO $sublicense_kind$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.conditions'::regclass AND conname = 'conditions_sublicense_kind_chk') THEN
    ALTER TABLE v3.conditions ADD CONSTRAINT conditions_sublicense_kind_chk
      CHECK (sublicense_kind IS NULL OR sublicense_kind IN ('translation', 'other'));
  END IF;
END $sublicense_kind$;
COMMENT ON COLUMN v3.conditions.sublicense_kind IS
  '再許諾の種類（translation=翻訳版 / other=翻訳以外）。空は未設定。出版の再許諾の条件だけが持つ。条件書の一覧に出る。';

COMMIT;


-- =====================================================================
-- 確認（1本の表に全部出る）
-- =====================================================================
SELECT * FROM (
  SELECT 1 AS n, 'matter_links の種類' AS 項目,
         COALESCE((SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c
                    WHERE c.conrelid = 'v3.matter_links'::regclass AND c.contype = 'c'
                    LIMIT 1), '(制約なし)') AS 結果
  UNION ALL
  SELECT 2, 'condition_schedules.pay_on',
         COALESCE((SELECT data_type FROM information_schema.columns
                    WHERE table_schema='v3' AND table_name='condition_schedules'
                      AND column_name='pay_on'), '無い')
  UNION ALL
  SELECT 3, 'matters.document_style',
         COALESCE((SELECT data_type FROM information_schema.columns
                    WHERE table_schema='v3' AND table_name='matters'
                      AND column_name='document_style'), '無い')
  UNION ALL
  SELECT 4, 'conditions.effective_from / series_id',
         (SELECT count(*)::text || ' 列' FROM information_schema.columns
           WHERE table_schema='v3' AND table_name='conditions'
             AND column_name IN ('effective_from','series_id'))
  UNION ALL
  SELECT 5, 'conditions.status で許す値',
         COALESCE((SELECT pg_get_constraintdef(oid) FROM pg_constraint
                    WHERE conrelid='v3.conditions'::regclass
                      AND conname='conditions_status_chk'), '(制約なし)')
  UNION ALL
  SELECT 6, '系列が埋まっていない条件（0 であること）',
         (SELECT count(*)::text FROM v3.conditions WHERE series_id IS NULL)
  UNION ALL
  SELECT 7, '発行できないひな形（採番プレフィックス無し。0 が望ましい）',
         -- 部分テンプレート（差し込む約款など）は書類ではないので数えない。
         (SELECT count(*)::text FROM v3.document_templates
           WHERE is_active
             AND category IS DISTINCT FROM 'partial'
             AND template_key NOT LIKE '\_%'
             AND COALESCE(btrim(number_prefix), '') = '')
  UNION ALL
  SELECT 8, '自社プロファイル',
         COALESCE((SELECT value::text FROM v3.settings WHERE key='company_profile'), '無い')
  UNION ALL
  SELECT 9, '取引先の連絡先（住所 / 電話 / メール / 全件）',
         (SELECT count(*) FILTER (WHERE address IS NOT NULL)::text || ' / ' ||
                 count(*) FILTER (WHERE phone   IS NOT NULL)::text || ' / ' ||
                 count(*) FILTER (WHERE email   IS NOT NULL)::text || ' / ' ||
                 count(*)::text
            FROM v3.parties)
  UNION ALL
  SELECT 10, '振込先の欠け（銀行名なし / 支店名なし / 種別なし / 全件）',
         (SELECT count(*) FILTER (WHERE bank_name    IS NULL)::text || ' / ' ||
                 count(*) FILTER (WHERE branch_name  IS NULL)::text || ' / ' ||
                 count(*) FILTER (WHERE account_type IS NULL)::text || ' / ' ||
                 count(*)::text
            FROM v3.party_bank_accounts)
  UNION ALL
  SELECT 11, '中身の無い口座（0 であること）',
         (SELECT count(*)::text FROM v3.party_bank_accounts
           WHERE bank_name IS NULL AND branch_name IS NULL
             AND account_number IS NULL AND account_holder_kana IS NULL)
  UNION ALL
  SELECT 12, '口座表の権限（SELECT/INSERT/UPDATE。DELETE が無いこと）',
         COALESCE((SELECT string_agg(DISTINCT privilege_type, ', ' ORDER BY privilege_type)
                     FROM information_schema.role_table_grants
                    WHERE grantee = 'legalbridge_v3_runtime'
                      AND table_name = 'party_bank_accounts'), '権限なし')
  UNION ALL
  SELECT 13, '欠けた振込先（A-012 が上げた不整合。high は振り込めない口座）',
         COALESCE((SELECT string_agg(severity || ' ' || n::text, ' / ' ORDER BY severity)
                     FROM (SELECT severity, count(*) AS n
                             FROM v3.data_quality_issues
                            WHERE rule_code = 'PARTY_BANK_INCOMPLETE' AND status = 'open'
                            GROUP BY severity) AS s), '0')
  UNION ALL
  SELECT 14, '空白だけの値（A-014 のあと 0 であること。担当者 / 取引先 / 口座）',
         (SELECT count(*)::text FROM v3.staff
           WHERE btrim(email) = '' OR btrim(department) = '' OR btrim(phone) = '')
         || ' / ' ||
         (SELECT count(*)::text FROM v3.parties
           WHERE btrim(address) = '' OR btrim(phone) = '' OR btrim(email) = '')
         || ' / ' ||
         (SELECT count(*)::text FROM v3.party_bank_accounts
           WHERE btrim(bank_name) = '' OR btrim(branch_name) = ''
              OR btrim(account_type) = '' OR btrim(account_number) = ''
              OR btrim(account_holder_kana) = '')
  UNION ALL
  SELECT 15, 'やり取りの記録（A-015。SELECT, INSERT だけ）',
         COALESCE((SELECT string_agg(privilege_type, ', ' ORDER BY privilege_type)
                     FROM information_schema.role_table_grants
                    WHERE grantee = 'legalbridge_v3_runtime'
                      AND table_name = 'matter_communications'), '表が無い')
  UNION ALL
  SELECT 16, '一括作成の束（A-016。SELECT, INSERT, UPDATE と documents.batch_id）',
         COALESCE((SELECT string_agg(privilege_type, ', ' ORDER BY privilege_type)
                     FROM information_schema.role_table_grants
                    WHERE grantee = 'legalbridge_v3_runtime'
                      AND table_name = 'document_batches'), '表が無い')
         || ' / batch_id=' || COALESCE((SELECT data_type FROM information_schema.columns
                    WHERE table_schema='v3' AND table_name='documents'
                      AND column_name='batch_id'), '無い')
  UNION ALL
  SELECT 17, '条件明細の仕様と帰属先（A-017。2 列）',
         (SELECT count(*)::text || ' 列' FROM information_schema.columns
           WHERE table_schema='v3' AND table_name='conditions'
             AND column_name IN ('spec','deliverable_ownership'))
  UNION ALL
  SELECT 18, '実績の検収書向けの列（A-018。4 列）',
         (SELECT count(*)::text || ' 列' FROM information_schema.columns
           WHERE table_schema='v3' AND table_name='condition_events'
             AND column_name IN ('deliverable','inspected_on','inspector_dept','inspector_name'))
  UNION ALL
  SELECT 19, '条件の外部の発注番号（A-019。1 列）',
         (SELECT count(*)::text || ' 列' FROM information_schema.columns
           WHERE table_schema='v3' AND table_name='conditions' AND column_name='order_no')
  UNION ALL
  SELECT 20, '計算書の一意制約（A-020。旧 0・新 1）',
         (SELECT count(*)::text FROM pg_constraint
           WHERE conrelid = 'v3.statements'::regclass
             AND conname = 'statements_document_id_key')
         || ' / ' ||
         (SELECT count(*)::text FROM pg_indexes
           WHERE schemaname = 'v3' AND tablename = 'statements'
             AND indexname = 'statements_document_condition_uq')
  UNION ALL
  SELECT 21, '定型文（A-021。SELECT, INSERT, UPDATE と、使える文面の数）',
         COALESCE((SELECT string_agg(privilege_type, ', ' ORDER BY privilege_type)
                     FROM information_schema.role_table_grants
                    WHERE grantee = 'legalbridge_v3_runtime'
                      AND table_name = 'text_snippets'), '表が無い')
         || ' / ' || COALESCE((SELECT count(*)::text FROM v3.text_snippets
                                WHERE is_active), '0') || ' 件'
  UNION ALL
  SELECT 22, '単価・個数・契約形式・役務提供期間（A-022。条件 2 / 予定 3 / 実績 3）',
         (SELECT count(*)::text FROM information_schema.columns
           WHERE table_schema='v3' AND table_name='conditions'
             AND column_name IN ('quantity','contract_form'))
         || ' / ' || (SELECT count(*)::text FROM information_schema.columns
                       WHERE table_schema='v3' AND table_name='condition_schedules'
                         AND column_name IN ('contract_form','service_from','service_to'))
         || ' / ' || (SELECT count(*)::text FROM information_schema.columns
                       WHERE table_schema='v3' AND table_name='condition_events'
                         AND column_name IN ('contract_form','service_from','service_to'))
  UNION ALL
  SELECT 23, '実績の利用形態（A-023。4 列であること）',
         (SELECT count(*)::text FROM information_schema.columns
           WHERE table_schema='v3' AND table_name='condition_events'
             AND column_name IN ('usage_type','out_condition_id','unit_amount','rate_ppm'))
  UNION ALL
  SELECT 24, '実績の入金区分（A-024。1 列であること）',
         (SELECT count(*)::text FROM information_schema.columns
           WHERE table_schema='v3' AND table_name='condition_events'
             AND column_name = 'payment_stage')
  UNION ALL
  SELECT 25, '受領額の税込・税別（A-025。1 列であること）',
         (SELECT count(*)::text FROM information_schema.columns
           WHERE table_schema='v3' AND table_name='condition_events'
             AND column_name = 'tax_included')
  UNION ALL
  SELECT 26, '作品の統合先（A-026。1 列であること）',
         (SELECT count(*)::text FROM information_schema.columns
           WHERE table_schema='v3' AND table_name='works'
             AND column_name = 'merged_into_id')
  UNION ALL
  SELECT 27, '条件の利用形態・実績の作品・作品の著作権表示（A-027。4 列であること）',
         ((SELECT count(*) FROM information_schema.columns
            WHERE table_schema='v3' AND table_name='conditions' AND column_name = 'usage_type')
        + (SELECT count(*) FROM information_schema.columns
            WHERE table_schema='v3' AND table_name='condition_events' AND column_name = 'work_id')
        + (SELECT count(*) FROM information_schema.columns
            WHERE table_schema='v3' AND table_name='works'
              AND column_name IN ('copyright_notice', 'third_party_rights')))::text
  UNION ALL
  SELECT 28, '条件の完了扱い（A-028。3 列であること）',
         (SELECT count(*)::text FROM information_schema.columns
           WHERE table_schema='v3' AND table_name='conditions'
             AND column_name IN ('closed_at', 'closed_reason', 'closed_by'))
  UNION ALL
  SELECT 29, '案件の統合先（A-029。2 列であること）',
         (SELECT count(*)::text FROM information_schema.columns
           WHERE table_schema='v3' AND table_name='matters'
             AND column_name IN ('merged_into_id', 'merged_at'))
  UNION ALL
  SELECT 30, '実績の予定との差分・次のアクション（A-030。5 列であること）',
         (SELECT count(*)::text FROM information_schema.columns
           WHERE table_schema='v3' AND table_name='condition_events'
             AND column_name IN ('expected_quantity', 'expected_amount', 'variance_note', 'follow_up', 'follow_up_due_on'))
  UNION ALL
  SELECT 31, 'クレジット表記の履歴（A-031。表があり 6 列であること）',
         (SELECT count(*)::text FROM information_schema.columns
           WHERE table_schema='v3' AND table_name='work_credits'
             AND column_name IN ('work_id', 'effective_from', 'edition', 'copyright_notice', 'third_party_rights', 'note'))
  UNION ALL
  SELECT 32, '取引先の代表者と連絡先の役割の印（A-032。3 列であること）',
         ((SELECT count(*) FROM information_schema.columns
            WHERE table_schema='v3' AND table_name='parties' AND column_name IN ('representative_title', 'representative_name'))
        + (SELECT count(*) FROM information_schema.columns
            WHERE table_schema='v3' AND table_name='party_contacts' AND column_name = 'roles'))::text
  UNION ALL
  SELECT 34, '条件ごとの自動更新（A-039。列が 3 つあること）',
         (SELECT count(*) FROM information_schema.columns
           WHERE table_schema='v3' AND table_name='conditions'
             AND column_name IN ('auto_renew', 'renew_months', 'renew_stopped_on'))::text
  UNION ALL
  SELECT 41, '条件明細の納期（A-041。列があること）',
         (SELECT count(*) FROM information_schema.columns
           WHERE table_schema='v3' AND table_name='conditions' AND column_name='delivery_due')::text
  UNION ALL
  SELECT 43, '契約の種類・親・解除・更新の記録（A-043。列 7 と表 1 で 8 であること）',
         ((SELECT count(*) FROM information_schema.columns
            WHERE table_schema='v3' AND table_name='agreements'
              AND column_name IN ('kind', 'domain', 'parent_id', 'counterparty_ref_no',
                                  'terminated_on', 'renewal_months', 'renewal_stopped_on'))
        + (SELECT count(*) FROM information_schema.tables
            WHERE table_schema='v3' AND table_name='term_events'))::text
  UNION ALL
  SELECT 44, '案件の再定義（A-044。列 7 と表 1 で 8 であること）',
         ((SELECT count(*) FROM information_schema.columns
            WHERE table_schema='v3' AND table_name='matters'
              AND column_name IN ('work_id', 'business_line', 'business_name', 'production',
                                  'parent_id', 'title_manual', 'remapped_from'))
        + (SELECT count(*) FROM information_schema.tables
            WHERE table_schema='v3' AND table_name='matter_relations'))::text
  UNION ALL
  SELECT 45, '文書由来の契約行（A-045。0 であること）',
         (SELECT count(*) FROM v3.agreements a
           WHERE COALESCE(a.kind, 'master') IN ('master', 'standalone') AND a.domain IS NULL
             AND EXISTS (SELECT 1 FROM v3.documents d WHERE d.document_no = a.agreement_no))::text
  UNION ALL
  SELECT 46, '支払の採番漏れ（A-046。0 であること）',
         (SELECT count(*) FROM v3.payments WHERE payment_no IS NULL)::text
  UNION ALL
  SELECT 47, '文字列のまま焼き付いた真偽の値（A-047。0 であること）',
         (SELECT count(*) FROM v3.documents d
           WHERE jsonb_typeof(d.rendered_values) = 'object'
             AND EXISTS (SELECT 1 FROM jsonb_each(d.rendered_values) AS x
                          WHERE jsonb_typeof(x.value) = 'string' AND (x.value #>> '{}') IN ('true', 'false')))::text
  UNION ALL
  SELECT 48, '許諾料の扱い（A-048。列 1 と CHECK 1 で 2 であること）',
         ((SELECT count(*) FROM information_schema.columns
            WHERE table_schema='v3' AND table_name='conditions' AND column_name='license_fee_basis')
        + (SELECT count(*) FROM pg_constraint
            WHERE conrelid='v3.conditions'::regclass AND conname='conditions_license_fee_basis_chk'))::text
  UNION ALL
  SELECT 49, '担当者の英語表記（A-049。列 2 であること）',
         (SELECT count(*) FROM information_schema.columns
           WHERE table_schema='v3' AND table_name='staff' AND column_name IN ('name_en', 'department_en'))::text
  UNION ALL
  SELECT 50, '事業区分の増設（A-050。CHECK に planning があること＝1）',
         (SELECT count(*) FROM pg_constraint
           WHERE conrelid='v3.matters'::regclass AND conname='matters_business_line_chk'
             AND pg_get_constraintdef(oid) LIKE '%planning%')::text
  UNION ALL
  SELECT 51, '海外の振込先（A-051。列 10 と CHECK 1 で 11 であること）',
         ((SELECT count(*) FROM information_schema.columns
            WHERE table_schema='v3' AND table_name='party_bank_accounts'
              AND column_name IN ('account_scope', 'account_holder_name', 'swift_bic', 'iban',
                                  'routing_number', 'bank_country', 'bank_address', 'currency',
                                  'intermediary_bank_swift', 'intermediary_bank_name'))
        + (SELECT count(*) FROM pg_constraint
            WHERE conrelid='v3.party_bank_accounts'::regclass
              AND conname='party_bank_accounts_scope_chk'))::text
  UNION ALL
  SELECT 53, '稟議・関連当事者・資料アップロード（A-053〜055。表 7 と列 5 で 12 であること）',
         ((SELECT count(*) FROM information_schema.tables
            WHERE table_schema='v3' AND table_name IN ('ringi', 'ringi_links', 'officers', 'officer_roles',
                                                      'party_shareholdings', 'ringi_related_party', 'requester_uploads'))
        + (SELECT count(*) FROM information_schema.columns
            WHERE table_schema='v3' AND table_name='parties'
              AND column_name IN ('rpt_entity', 'has_board', 'related_party', 'related_party_type', 'related_party_note')))::text
  UNION ALL
  SELECT 72, '相手方の文書番号（A-072。列 1 であること）',
         ((SELECT count(*) FROM information_schema.columns
            WHERE table_schema='v3' AND table_name='documents' AND column_name='counterparty_doc_no'))::text
  UNION ALL
  SELECT 78, '作品の構成要素の役割（A-078。列 1・CHECK 1 で 2 であること）',
         ((SELECT count(*) FROM information_schema.columns WHERE table_schema='v3' AND table_name='work_parts' AND column_name='part_role')
        + (SELECT count(*) FROM pg_constraint WHERE conrelid='v3.work_parts'::regclass AND conname='work_parts_part_role_chk'))::text
  UNION ALL
  SELECT 91, '利用許諾料の価格の基準（A-091。列 1・CHECK 1 で 2 であること）',
         ((SELECT count(*) FROM information_schema.columns WHERE table_schema='v3' AND table_name='conditions' AND column_name='price_basis')
        + (SELECT count(*) FROM pg_constraint WHERE conrelid='v3.conditions'::regclass AND conname='conditions_price_basis_chk'))::text
  UNION ALL
  SELECT 77, '初版の利用許諾料を委託報酬として払う発注（A-077。列 4・CHECK 1 で 5 であること）',
         ((SELECT count(*) FROM information_schema.columns WHERE table_schema='v3' AND table_name='conditions'
            AND column_name IN ('first_edition_price', 'first_edition_copies', 'first_edition_rate_ppm', 'confirm_within_days'))
        + (SELECT count(*) FROM pg_constraint WHERE conrelid='v3.conditions'::regclass AND conname='conditions_first_edition_chk'))::text
  UNION ALL
  SELECT 76, '利用許諾条件のクレジット表記（A-076。列 2 であること）',
         ((SELECT count(*) FROM information_schema.columns WHERE table_schema='v3' AND table_name='conditions'
            AND column_name IN ('credit_notice', 'credit_from_work')))::text
  UNION ALL
  SELECT 75, '制作対価を利用許諾料で払う発注（A-075。列 3・表 1・CHECK 1 で 5 であること）',
         ((SELECT count(*) FROM information_schema.columns WHERE table_schema='v3' AND table_name='conditions'
            AND column_name IN ('reward_label', 'royalty_exempt_first_copies', 'royalty_exempt_later_pct'))
        + (SELECT count(*) FROM information_schema.tables WHERE table_schema='v3' AND table_name='condition_fee_covers')
        + (SELECT count(*) FROM pg_constraint WHERE conrelid='v3.conditions'::regclass AND conname='conditions_license_fee_basis_chk'
            AND pg_get_constraintdef(oid) LIKE '%in_lieu%'))::text
  UNION ALL
  SELECT 74, '支払文書の送付・受領・製造予定・報告期限（A-074。列 2・表 1・関数 1・CHECK 1 で 5 であること）',
         ((SELECT count(*) FROM information_schema.columns WHERE table_schema='v3'
            AND ((table_name='documents' AND column_name='inbound') OR (table_name='conditions' AND column_name='report_due_days')))
        + (SELECT count(*) FROM information_schema.tables WHERE table_schema='v3' AND table_name='production_plans')
        + (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname='v3' AND p.proname='document_delivery')
        + (SELECT count(*) FROM pg_constraint WHERE conrelid='v3.conditions'::regclass AND conname='conditions_report_due_days_chk'))::text
  UNION ALL
  SELECT 73, '準委任の時間精算（A-073。列 6・CHECK 1 で 7 であること）',
         ((SELECT count(*) FROM information_schema.columns WHERE table_schema='v3'
            AND ((table_name='conditions' AND column_name IN ('time_settlement', 'hours_included', 'overage_unit_amount', 'shortfall_unit_amount'))
              OR (table_name='condition_events' AND column_name IN ('hours', 'report_received_on'))))
        + (SELECT count(*) FROM pg_constraint WHERE conrelid='v3.conditions'::regclass AND conname='conditions_time_settlement_chk'))::text
  UNION ALL
  SELECT 71, '決済の型（A-071。列 4・CHECK 3 で 7 であること）',
         ((SELECT count(*) FROM information_schema.columns
            WHERE table_schema='v3' AND table_name='conditions'
              AND column_name IN ('settlement_mode', 'settlement_count', 'settlement_cycle', 'settlement_grace_days'))
          + (SELECT count(*) FROM pg_constraint
              WHERE conrelid='v3.conditions'::regclass
                AND conname IN ('conditions_settlement_mode_chk', 'conditions_settlement_cycle_chk', 'conditions_settlement_shape_chk')))::text
  UNION ALL
  SELECT 70, '共著の分配を誰がするか（A-070。列 1・CHECK 1 で 2 であること）',
         ((SELECT count(*) FROM information_schema.columns
            WHERE table_schema='v3' AND table_name='conditions' AND column_name='distribution')
          + (SELECT count(*) FROM pg_constraint
              WHERE conrelid='v3.conditions'::regclass AND conname='conditions_distribution_chk'))::text
  UNION ALL
  SELECT 69, '電子書籍売上の取込（A-069。表 1 であること）',
         (SELECT count(*) FROM information_schema.tables
           WHERE table_schema='v3' AND table_name='ebook_work_codes')::text
  UNION ALL
  SELECT 68, '共著の取り分（A-068。表 1・列 2・索引 1 で 4 であること）',
         ((SELECT count(*) FROM information_schema.tables
            WHERE table_schema='v3' AND table_name='condition_shares')
          + (SELECT count(*) FROM information_schema.columns
              WHERE table_schema='v3' AND table_name='statements' AND column_name IN ('payee_party_id', 'share_ppm'))
          + (SELECT count(*) FROM pg_indexes
              WHERE schemaname='v3' AND indexname='statements_document_condition_payee_uq'))::text
  UNION ALL
  SELECT 67, '計算書に取引モデルを混ぜるか（A-067。列 1 であること）',
         (SELECT count(*) FROM information_schema.columns
           WHERE table_schema='v3' AND table_name='parties' AND column_name='royalty_mix_models')::text
  UNION ALL
  SELECT 66, '明細の単位（A-066。列 1 であること）',
         (SELECT count(*) FROM information_schema.columns
           WHERE table_schema='v3' AND table_name='conditions' AND column_name='unit_label')::text
  UNION ALL
  SELECT 65, 'PDF の作り置き（A-065。表 1 であること）',
         (SELECT count(*) FROM information_schema.tables
           WHERE table_schema='v3' AND table_name='document_pdfs')::text
  UNION ALL
  SELECT 64, 'デイリータスク（A-064。列 5・CHECK 2 で 7 であること）',
         ((SELECT count(*) FROM information_schema.columns
            WHERE table_schema='v3' AND table_name='tasks'
              AND column_name IN ('request_id', 'purpose', 'done_at', 'done_by', 'created_at'))
          + (SELECT count(*) FROM pg_constraint
              WHERE conrelid='v3.tasks'::regclass AND conname IN ('tasks_purpose_chk', 'tasks_owner_chk')))::text
  UNION ALL
  SELECT 63, '許諾先専用の IN 条件（A-063。列 1 であること）',
         (SELECT count(*) FROM information_schema.columns
           WHERE table_schema='v3' AND table_name='conditions' AND column_name='target_party_id')::text
  UNION ALL
  SELECT 62, '台帳の予定の行（A-062。表 1 であること）',
         (SELECT count(*) FROM information_schema.tables
           WHERE table_schema='v3' AND table_name='royalty_expected_lines')::text
  UNION ALL
  SELECT 61, '実績の言語・地域（A-061。列 2 であること）',
         (SELECT count(*) FROM information_schema.columns
           WHERE table_schema='v3' AND table_name='condition_events'
             AND column_name IN ('scope_languages', 'scope_regions'))::text
  UNION ALL
  SELECT 60, '依頼と許諾料の回の紐づけ（A-060。CHECK に schedule があること＝1）',
         (SELECT count(*) FROM pg_constraint
           WHERE conrelid='v3.intake_request_links'::regclass AND conname='intake_request_links_type_chk'
             AND pg_get_constraintdef(oid) LIKE '%schedule%')::text
  UNION ALL
  SELECT 59, '許諾料の台帳（A-059。列 2・CHECK 2・表 1 で 5 であること）',
         ((SELECT count(*) FROM information_schema.columns
            WHERE table_schema='v3' AND ((table_name='conditions' AND column_name='statement_timing')
                                      OR (table_name='parties' AND column_name='royalty_bundle')))
        + (SELECT count(*) FROM pg_constraint
            WHERE conname IN ('conditions_statement_timing_chk', 'parties_royalty_bundle_chk'))
        + (SELECT count(*) FROM information_schema.tables
            WHERE table_schema='v3' AND table_name='royalty_round_skips'))::text
  UNION ALL
  SELECT 58, '支払文書の依頼を案件にせず処理（A-058。列 5・CHECK 2・表 1 で 8 であること）',
         ((SELECT count(*) FROM information_schema.columns
            WHERE table_schema='v3' AND table_name='intake_requests'
              AND column_name IN ('handling', 'assignee_staff_id', 'done_at', 'done_by', 'slack_thread_ts'))
        + (SELECT count(*) FROM pg_constraint
            WHERE conrelid='v3.intake_requests'::regclass
              AND conname IN ('intake_requests_handling_chk', 'intake_requests_accepted_chk'))
        + (SELECT count(*) FROM information_schema.tables
            WHERE table_schema='v3' AND table_name='intake_request_links'))::text
  UNION ALL
  SELECT 57, '非居住者と租税条約（A-057。列 5 と CHECK 2 で 7 であること）',
         ((SELECT count(*) FROM information_schema.columns
            WHERE table_schema='v3' AND table_name='parties'
              AND column_name IN ('residency', 'residence_country', 'treaty_rate_pct',
                                  'treaty_docs_received_on', 'treaty_note'))
        + (SELECT count(*) FROM pg_constraint
            WHERE conrelid='v3.parties'::regclass
              AND conname IN ('parties_residency_chk', 'parties_treaty_rate_chk')))::text
  UNION ALL
  SELECT 56, '税区分「税込（海外・内税）」（A-056。CHECK に included があること＝1）',
         (SELECT count(*) FROM pg_constraint
           WHERE conrelid='v3.conditions'::regclass AND conname='conditions_tax_category_chk'
             AND pg_get_constraintdef(oid) LIKE '%included%')::text
  UNION ALL
  SELECT 52, '依頼の受付箱（A-052。メールの列まであれば 4 であること）',
         (SELECT count(*) FROM information_schema.columns
           WHERE table_schema='v3' AND table_name='intake_requests'
             AND column_name IN ('counterparty_id', 'email_thread_id', 'email_message_id', 'source_payload'))::text
  UNION ALL
  SELECT 33, '翻訳版再許諾と別途合意（A-033。列 1 と CHECK 1 で 2 であること）',
         ((SELECT count(*) FROM information_schema.columns
            WHERE table_schema='v3' AND table_name='conditions' AND column_name = 'sublicense_consent')
        + (SELECT count(*) FROM pg_constraint
            WHERE conrelid='v3.conditions'::regclass AND conname='conditions_usage_type_chk'
              AND pg_get_constraintdef(oid) LIKE '%pub_sub_print%'))::text
  UNION ALL
  SELECT 92, '再許諾の種類（列 1・CHECK 1 で 2 であること）',
         ((SELECT count(*) FROM information_schema.columns
            WHERE table_schema='v3' AND table_name='conditions' AND column_name = 'sublicense_kind')
        + (SELECT count(*) FROM pg_constraint
            WHERE conrelid='v3.conditions'::regclass AND conname='conditions_sublicense_kind_chk'))::text
) AS 確認 ORDER BY n;
