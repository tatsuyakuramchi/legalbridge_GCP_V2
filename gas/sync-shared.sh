#!/usr/bin/env bash
# 共通の部品（gas/shared/）を、各ツールのフォルダへ写す。clasp push の前に流す。
#   license … Directory.gs・WebApp.gs    sale … Directory.gs    po … Directory.gs
# 直すのは gas/shared/ の側だけ（各ツールの写しは上書きされる）。
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cp "$here/shared/Directory.gs" "$here/shared/WebApp.gs" "$here/license/"
cp "$here/shared/Directory.gs" "$here/sale/"
cp "$here/shared/Directory.gs" "$here/po/"
echo "写しました：license（Directory.gs・WebApp.gs）、sale（Directory.gs）、po（Directory.gs）"
