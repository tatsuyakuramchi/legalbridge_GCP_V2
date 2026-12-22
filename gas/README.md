# 作成ツール（GAS）を clasp で置く

| フォルダ | ツール | Apps Script |
|---|---|---|
| `gas/sale/` | 商品売買基本契約書 作成ツール | 既にある（`.clasp.json` に ID） |
| `gas/po/` | 業務委託 発注書 作成ツール（企画） | 既にある（`.clasp.json` に ID） |
| `gas/license/` | ライセンス契約の起票 | 新しく作る |
| `gas/shared/` | 共通の部品（一覧を読む `Directory.gs`、ウェブアプリの `WebApp.gs`） | 各ツールへ写して使う |

LegalBridge 側の説明は `docs/v3-sale-ledger.md`・`docs/v3-po-ledger.md`・`docs/v3-license-ledger.md`。

## 用意

```bash
npm install -g @google/clasp
clasp login                    # ツールを持っている Google アカウントで
```

Apps Script の設定（https://script.google.com/home/usersettings）で「Google Apps Script API」をオンにする。

**clasp push は、手元に無いファイルを Apps Script から消す。** 押す前に必ず `clasp status` で、送るファイルの一覧を確かめる。

## 共通の部品を写す（push の前に毎回）

```bash
gas/sync-shared.sh
```

## 売買（gas/sale）

雛形を埋め込んだ `Templates.gs`（115KB）はリポジトリに置いていない。**そのまま push すると Apps Script から消える**ので、先に取ってくる。

```bash
cd gas/sale
clasp pull                     # Apps Script の今のファイルを全部取る（Templates.gs が来る）
git checkout -- .              # リポジトリの版（直した版）に戻す。Templates.gs は git の管理外なので残る
ls Templates.gs                # あることを確かめる
clasp status                   # Templates.gs を含む 10 ファイルが出る
clasp push
```

そのあと：スクリプトのプロパティに `LB_DIRECTORY_ID`（LegalBridge が書き出す一覧のスプレッドシートの ID）を入れ、
一覧のスプレッドシートを導入した人に閲覧者で共有し、「導入を管理」から新しい版にする。

## 企画の発注書（gas/po）

リポジトリにすべてある（`Directory.gs` は `gas/shared/` の写し）。取引先は LegalBridge の一覧から取り込む（`Vendors.gs`。設定タブに一覧の URL を入れ、「いま取り込む」・「毎朝の取り込みを入れる」）。

```bash
cd gas/po
clasp status
clasp push
```

設定の画面を変えているので、「デプロイを管理」から新しい版にする（種類はウェブアプリのまま）。

## ライセンス（gas/license）

```bash
cd gas/license
clasp create --type sheets --title "ライセンス契約の台帳"   # 台帳のスプレッドシートと Apps Script ができ、.clasp.json ができる
git checkout -- appsscript.json                              # clasp create が書き換えた設定を、リポジトリの版に戻す
clasp status                                                 # .gs 8・Form.html・templates/ の 6・appsscript.json
clasp push
```

（`.clasp.json` は人ごとなので git に入れない。形は `.clasp.json.example`）

そのあとは `docs/v3-license-ledger.md` の「3. GAS の置き方」の 2 以降：スクリプトのプロパティ、メニューの「シートを用意する」、
ウェブアプリとして導入（自分として実行・組織内の全員）、`WEBAPP_URL`。

## 順番

1. LegalBridge を出す（`285_order_source.sql` を含む migrate → アプリ → 口）
2. 設定画面で「作成ツール（GAS）用の一覧」を書き出す（一覧のスプレッドシートができる）
3. 各ツールを push し、`LB_DIRECTORY_ID` を入れる
4. 設定画面で各台帳の URL を入れ、「試しに見る（書かない）」で確かめてから、毎朝の取り込みをオンにする
