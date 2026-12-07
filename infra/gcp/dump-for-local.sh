#!/usr/bin/env bash
# Cloud SQL の中身を丸ごと取り出して、手元（infra/local の予備系）へ持ち帰る（Cloud Shell 用）。
#
# Cloud Run（アプリ）が止まっていて「アプリからバックアップを落とす」が使えず、
# Cloud SQL にはまだ届くときの経路。本番には読むだけでつなぐ（default_transaction_read_only）。
#
# 作るもの（~/legalbridge-export/<時点>/ と、その tar 1 つ）:
#   v3_YYYYmmdd_HHMM.dump              v3 スキーマ（PDF の作り置きも含む）。手元で `ops restore` に渡す
#   legalbridge_full_YYYYmmdd_HHMM.dump データベース丸ごと（V1・V2 の public も含む）。保管用
#   rowcounts_v3.tsv                    v3 の表ごとの行数。手元で `ops check-counts` に渡して突き合わせる
#   rowcounts_all.tsv                   全スキーマの表ごとの行数（保管用の照合に）
#   server.txt                          本番の版・取った時刻・インスタンス
#   SHA256SUMS                          上の全部のハッシュ
#
# 使い方（Cloud Shell で、リポジトリの直下）:
#   infra/gcp/dump-for-local.sh
#   PGUSER=legalbridge_v3_backup infra/gcp/dump-for-local.sh   # 読み取り専用ロールで取るとき（v3 だけ。丸ごとは取れない）
#   SKIP_FULL=1 infra/gcp/dump-for-local.sh                     # v3 だけ取る
#   USE_DOCKER=1 infra/gcp/dump-for-local.sh                    # Cloud Shell の pg_dump ではなく docker の 17 で取る
#
# パスワードは画面で聞く（引数や履歴に残さない）。PGPASSWORD が設定済みならそれを使う。
# 終わると Cloud Shell のダウンロードを開く。PC では infra/local/dumps/ に置いて取り込む
# （手順は infra/local/README.md「Cloud Run が止まり、Cloud SQL だけ届くとき」）。

set -euo pipefail

PROJECT="${PROJECT:-legalbridge-488506}"
INSTANCE="${INSTANCE:-${PROJECT}:asia-northeast1:legalbridge-db}"
PORT="${PORT:-5432}"
PROXY="${PROXY:-$HOME/cloud-sql-proxy}"
PROXY_VERSION="${PROXY_VERSION:-v2.15.0}"
export PGHOST=127.0.0.1 PGPORT="$PORT"
export PGDATABASE="${PGDATABASE:-legalbridge}"
export PGUSER="${PGUSER:-postgres}"
# 本番には読むだけでつなぐ。万一ここから書く文が流れても本番は変わらない。
export PGOPTIONS="-c default_transaction_read_only=on"
PG_IMAGE="${PG_IMAGE:-mirror.gcr.io/library/postgres:17-alpine}"
SKIP_FULL="${SKIP_FULL:-}"

STAMP="$(TZ=Asia/Tokyo date '+%Y%m%d_%H%M')"
OUT_ROOT="${OUT_ROOT:-$HOME/legalbridge-export}"
OUT="$OUT_ROOT/$STAMP"

die() { echo "ERROR: $*" >&2; exit 1; }
log() { echo "[$(date '+%H:%M:%S')] $*"; }

HERE="$(cd "$(dirname "$0")" && pwd)"

# 1. Proxy を用意して貼る（start-sql-proxy.sh と同じやり方。トークンは 1 時間で切れる）。
if [ ! -x "$PROXY" ]; then
  log "Cloud SQL Auth Proxy を落とします → $PROXY"
  curl -fsSL -o "$PROXY" \
    "https://storage.googleapis.com/cloud-sql-connectors/cloud-sql-proxy/${PROXY_VERSION}/cloud-sql-proxy.linux.amd64"
  chmod +x "$PROXY"
fi
PROJECT="$PROJECT" INSTANCE="$INSTANCE" PORT="$PORT" PROXY="$PROXY" "$HERE/start-sql-proxy.sh"

# 2. パスワード。
if [ -z "${PGPASSWORD:-}" ]; then
  read -rsp "${PGUSER} のパスワード: " PGPASSWORD; echo
  export PGPASSWORD
fi

psql -Atq -c "SELECT 1" >/dev/null || die "本番 DB に接続できません（上のメッセージを見る）"
SERVER_VERSION="$(psql -Atq -c "SHOW server_version")"
SERVER_MAJOR="${SERVER_VERSION%%.*}"
log "接続しました: ${PGUSER}@${PGDATABASE}（PostgreSQL ${SERVER_VERSION}）"

# 3. pg_dump の選び方。
#    Cloud Shell に入っている pg_dump が本番と同じ版以上ならそれを使う（docker のイメージを落とさずに済む）。
#    古ければ docker のイメージを使う。Docker Hub は Cloud Shell から詰まることがあるので、既定は Google のミラー。
#    USE_DOCKER=1 で docker を使わせる、USE_DOCKER=0 で使わせない。
USE_DOCKER="${USE_DOCKER:-auto}"
LOCAL_MAJOR=""
if command -v pg_dump >/dev/null 2>&1; then
  LOCAL_MAJOR="$(pg_dump --version | sed -E 's/[^0-9]*([0-9]+).*/\1/')"
fi
if [ "$USE_DOCKER" = auto ]; then
  if [ -n "$LOCAL_MAJOR" ] && [ "$LOCAL_MAJOR" -ge "$SERVER_MAJOR" ]; then USE_DOCKER=0; else USE_DOCKER=1; fi
fi

if [ "$USE_DOCKER" = 1 ]; then
  command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1 \
    || die "docker が使えません。pg_dump ${SERVER_MAJOR} 以上を入れるか、docker を使えるようにしてください"
  if ! docker image inspect "$PG_IMAGE" >/dev/null 2>&1; then
    log "${PG_IMAGE} を落とします（最大 5 分）"
    timeout 300 docker pull "$PG_IMAGE" \
      || die "${PG_IMAGE} を落とせませんでした。PG_IMAGE=<別のイメージ> で指定し直してください"
  fi
  log "pg_dump は docker の ${PG_IMAGE} を使います"
  pgtool() {
    local tool="$1"; shift
    docker run --rm --network host \
      -e PGHOST -e PGPORT -e PGDATABASE -e PGUSER -e PGPASSWORD -e PGOPTIONS \
      -v "$OUT:/out" -u "$(id -u):$(id -g)" \
      "$PG_IMAGE" "$tool" "$@"
  }
  IN_OUT=/out
else
  [ -n "$LOCAL_MAJOR" ] || die "pg_dump がありません（USE_DOCKER=1 で docker を使えます）"
  [ "$LOCAL_MAJOR" -ge "$SERVER_MAJOR" ] \
    || die "pg_dump ${LOCAL_MAJOR} は本番 ${SERVER_MAJOR} より古いので取れません（USE_DOCKER=1 で docker を使えます）"
  log "pg_dump は Cloud Shell の $(pg_dump --version) を使います"
  pgtool() { local tool="$1"; shift; "$tool" "$@"; }
  IN_OUT="$OUT"
fi

mkdir -p "$OUT"
chmod 700 "$OUT_ROOT" "$OUT"

# 4. 行数を先に数える（取り出しと同じ時点にはならないが、止まった本番なら動かない）。
#    表ごとに count(*) を正確に数える。推定値（pg_class.reltuples）は使わない。
count_rows() {
  local where="$1"
  psql -Atq -F $'\t' <<SQL
SELECT n.nspname, c.relname,
       (xpath('/row/n/text()',
              query_to_xml(format('SELECT count(*) AS n FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text::bigint
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE c.relkind IN ('r', 'p') AND ${where}
 ORDER BY 1, 2;
SQL
}

log "v3 の行数を数えます"
count_rows "n.nspname = 'v3'" > "$OUT/rowcounts_v3.tsv"
[ -s "$OUT/rowcounts_v3.tsv" ] || die "v3 の表が見えません（ロールの権限を確かめてください）"
log "  v3: $(wc -l < "$OUT/rowcounts_v3.tsv") 表 / 案件 $(awk -F'\t' '$2=="matters"{print $3}' "$OUT/rowcounts_v3.tsv") 件"

# 5. v3 だけの写し。予備系の `ops sync` と同じ取り方（所有者・権限は持ち込まない）。
V3_FILE="v3_${STAMP}.dump"
log "v3 スキーマを写します → $OUT/$V3_FILE"
pgtool pg_dump -n v3 -Fc --no-owner --no-privileges -f "$IN_OUT/$V3_FILE"
pgtool pg_restore --list "$IN_OUT/$V3_FILE" | grep "SCHEMA - v3" >/dev/null \
  || die "写しに v3 スキーマが入っていません"
log "  完了（$(du -h "$OUT/$V3_FILE" | cut -f1)）"

# 6. データベース丸ごと（V1・V2 の public、archive など）。GCP を手放しても残るように。
if [ -z "$SKIP_FULL" ]; then
  log "全スキーマの行数を数えます"
  if count_rows "n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_%'" \
       > "$OUT/rowcounts_all.tsv" 2>"$OUT/rowcounts_all.err"; then
    rm -f "$OUT/rowcounts_all.err"
  else
    log "  一部の表が読めませんでした（rowcounts_all.err）。丸ごとの写しも欠ける可能性があります"
  fi
  FULL_FILE="legalbridge_full_${STAMP}.dump"
  log "データベース丸ごとを写します → $OUT/$FULL_FILE"
  if pgtool pg_dump -Fc --no-owner --no-privileges -f "$IN_OUT/$FULL_FILE"; then
    log "  完了（$(du -h "$OUT/$FULL_FILE" | cut -f1)）"
  else
    rm -f "$OUT/$FULL_FILE"
    log "  丸ごとは取れませんでした（${PGUSER} に全部の表を読む権限が無い）。v3 の写しはできています"
    log "  postgres で取り直すなら: PGUSER=postgres $0"
  fi
fi

# 7. 控えとハッシュ。
{
  echo "taken_at=$(TZ=Asia/Tokyo date '+%Y-%m-%d %H:%M:%S %z')"
  echo "instance=${INSTANCE}"
  echo "database=${PGDATABASE}"
  echo "user=${PGUSER}"
  echo "server_version=${SERVER_VERSION}"
  echo "repo_commit=$(git -C "$HERE" rev-parse HEAD 2>/dev/null || echo unknown)"
  psql -Atq -c "SELECT 'last_audit_event=' || coalesce(max(occurred_at)::text, '') FROM v3.audit_events" 2>/dev/null || true
} > "$OUT/server.txt"
(cd "$OUT" && sha256sum -- *.dump *.tsv server.txt > SHA256SUMS)

TAR="$OUT_ROOT/legalbridge-export-${STAMP}.tar"
tar -C "$OUT_ROOT" -cf "$TAR" "$STAMP"
chmod 600 "$TAR"
log "まとめました → $TAR（$(du -h "$TAR" | cut -f1)）"

cat <<NEXT

次の手順（PC 側。infra/local で）:
  1. 下のダウンロードで落とした legalbridge-export-${STAMP}.tar を infra/local/dumps/ に置いて展開
       tar -xf dumps/legalbridge-export-${STAMP}.tar -C dumps
  2. 手元の v3 を入れ替える
       docker compose run --rm ops restore /dumps/${STAMP}/${V3_FILE}
  3. 行数を突き合わせる
       docker compose run --rm ops check-counts /dumps/${STAMP}/rowcounts_v3.tsv
  詳しくは infra/local/README.md「Cloud Run が止まり、Cloud SQL だけ届くとき」

★ 口座番号・連絡先を含む本番データです。PC に移したら Cloud Shell 側は消してください:
       rm -rf "$OUT_ROOT"
NEXT

if command -v cloudshell >/dev/null 2>&1; then
  cloudshell download "$TAR" || log "ダウンロードを開けませんでした。Cloud Shell の「︙ › ダウンロード」で ${TAR} を指定してください"
else
  log "Cloud Shell の「︙ › ダウンロード」で ${TAR} を指定して落としてください"
fi
