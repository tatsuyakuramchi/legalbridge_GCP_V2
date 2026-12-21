# V3 の外向きの口（legalbridge-v3-gateway）と資料アップロードの設定

## なぜ別のサービスにするか

V3 本体（`legalbridge-v3`）は `--no-allow-unauthenticated`・`AUTH_MODE=disabled` で動いている。
社内の人は `gcloud run services proxy` で開き、守りは Cloud Run の呼び出し権限だけ。
V3 本体を外に開くと、画面も API も全部開いてしまう。

一方で、次の 2 つは外から届く必要がある。

- Slack（`/法務依頼`・`/法務検索` とモーダルの送信）
- 依頼者の資料アップロード（依頼者は V3 に入れない）

そこで、**決まった 4 つのパスだけを V3 本体へ中継する小さな公開サービス**を別に置く
（`infra/v3/gateway/server.mjs`。依存パッケージなし）。

| 通すもの | 守り |
|---|---|
| `POST /internal/slack/commands` | Slack の署名（V3 本体で検証。署名シークレットが無ければ常に 401） |
| `POST /internal/slack/interactions` | 同上 |
| `GET /internal/upload` | 署名付きリンク（HMAC・30 日） |
| `POST /internal/upload/file` | 同上。1 ファイル 30MB まで |
| `GET /internal/orders`・`POST /internal/orders/action` | 署名付きリンク（HMAC・30 日）。事業部の入力ページ（発注台帳） |
| `POST /internal/jobs/{delivery-alert,daily,mail-intake,backlog-pull,flow-notice,order-alert,sale-ledger-sync,gas-directory-export,license-ledger-sync,po-ledger-sync}` | 共有シークレット（`x-lb-webhook-token`）。定期実行用 |
| `GET /internal/exports/accounting`・`GET /internal/exports/accounting/bundle`・`POST /internal/documents/{番号}/account-owner` | 共有シークレット（`x-lb-webhook-token`）。searchAPI の「支払Excel発行」用（V3 本体の IAP は searchAPI の ID トークンを受け付けないので口を通す） |

これ以外のパスは 404（`..` を使った抜け道も含む）。V3 本体へは口のサービスアカウントの
ID トークンを付けて呼ぶので、V3 本体は非公開のまま。社内の人の使い方は変わらない。

## 手順（Cloud Shell）

```bash
cd ~/lb_v2_main && git fetch origin main && git checkout -q origin/main -- infra/v3 docs
PROJECT=legalbridge-488506; REGION=asia-northeast1
gcloud config set project $PROJECT
V3_URL=$(gcloud run services describe legalbridge-v3 --region=$REGION --format='value(status.url)'); echo $V3_URL
```

### 1. 口のサービスアカウント（V3 本体を呼べる権限だけ）

```bash
gcloud iam service-accounts create legalbridge-v3-gateway --display-name="LegalBridge V3 gateway"
GW_SA=legalbridge-v3-gateway@${PROJECT}.iam.gserviceaccount.com
sleep 30   # 作った直後は "does not exist" で断られる。反映を待つ
gcloud run services add-iam-policy-binding legalbridge-v3 --region=$REGION \
  --member="serviceAccount:${GW_SA}" --role=roles/run.invoker
```

### 2. 口をデプロイする

```bash
gcloud run deploy legalbridge-v3-gateway \
  --source=infra/v3/gateway --region=$REGION \
  --allow-unauthenticated --service-account="${GW_SA}" \
  --set-env-vars="UPSTREAM=${V3_URL}" \
  --memory=256Mi --max-instances=3
GW_URL=$(gcloud run services describe legalbridge-v3-gateway --region=$REGION --format='value(status.url)'); echo $GW_URL
```

初回は「Artifact Registry のリポジトリを作るか」を聞かれるので `Y`。

確かめる（`ok` と `404` が出ればよい）:

```bash
curl -s ${GW_URL}/health; echo   # /healthz は Cloud Run が予約していて届かない
curl -s -o /dev/null -w "%{http_code}\n" ${GW_URL}/api/v3/ringi
```

> `--allow-unauthenticated` が組織のポリシー（許可するドメインの制限）で断られたら、
> エラーをそのまま法務システム担当へ。口だけを例外にするか、ロードバランサ経由に切り替える。

### 2.5 V3 本体に IAP が付いているとき（本番はこれ）

V3 本体は Cloud Run の IAP（`run.googleapis.com/iap-enabled: 'true'`、Google 管理の OAuth クライアント）で守っている。
この形の IAP は、サービスアカウントの ID トークン（OIDC）を受け付けない
（`Invalid IAP credentials: Invalid bearer token. Invalid JWT audience.` で 401。宛先をどちらの URL にしても同じ）。
代わりに、**口のサービスアカウントが自分で署名した JWT**（`aud` = `<V3 の URL>/*`）を送る（`GATEWAY_AUTH=iap-jwt`）。

要るもの：IAP を通る許可、自分の JWT に署名する許可（自分自身への Token Creator）。

```bash
gcloud iap web add-iam-policy-binding --region=$REGION --resource-type=cloud-run --service=legalbridge-v3 \
  --member="serviceAccount:${GW_SA}" --role=roles/iap.httpsResourceAccessor
gcloud iam service-accounts add-iam-policy-binding "${GW_SA}" \
  --member="serviceAccount:${GW_SA}" --role=roles/iam.serviceAccountTokenCreator
gcloud services enable iamcredentials.googleapis.com
gcloud run deploy legalbridge-v3-gateway --source=infra/v3/gateway --region=$REGION \
  --allow-unauthenticated --service-account="${GW_SA}" --memory=256Mi --max-instances=3 \
  --set-env-vars="^|^UPSTREAM=${V3_URL}|GATEWAY_AUTH=iap-jwt"
```

### 3. 資料アップロードの鍵と URL を V3 本体に入れる

```bash
create_secret() {  # $1=名前 $2=値
  printf '%s' "$2" | gcloud secrets create "$1" --data-file=- --replication-policy=automatic 2>/dev/null \
  || printf '%s' "$2" | gcloud secrets versions add "$1" --data-file=-
}
create_secret legalbridge-v3-upload-signing-secret "$(openssl rand -hex 32)"
gcloud secrets add-iam-policy-binding legalbridge-v3-upload-signing-secret \
  --member="serviceAccount:legalbridge-v3@${PROJECT}.iam.gserviceaccount.com" \
  --role=roles/secretmanager.secretAccessor
```

デプロイは main への push で自動（Cloud Build のトリガー）なので、トリガーの置換変数に足す。
`cloudbuild.yaml` は `--set-env-vars` で毎回入れ直すので、`gcloud run services update` で
直接入れても次のデプロイで消える。必ずトリガーに入れる。

```bash
gcloud builds triggers list --format="table(name,filename,triggerTemplate.branchName,github.push.branch)"
TRIGGER=<上の一覧で filename が infra/v3/cloudbuild.yaml のもの>
gcloud builds triggers update github "$TRIGGER" \
  --update-substitutions="_PUBLIC_BASE_URL=${GW_URL},_UPLOAD_SECRET=legalbridge-v3-upload-signing-secret"
gcloud builds triggers run "$TRIGGER" --branch=main     # すぐ反映させる
```

> トリガーが GitHub 連携の第 2 世代（リポジトリ接続）なら `update github` が通らないことがある。
> そのときはコンソールの Cloud Build → トリガー → 編集 → 置換変数に同じ 2 つを足す。

反映を確かめる（ビルドが終わってから）:

```bash
gcloud run services describe legalbridge-v3 --region=$REGION \
  --format='value(spec.template.spec.containers[0].env)' | tr ';' '\n' | grep -E "PUBLIC_BASE_URL|UPLOAD_SIGNING_SECRET"
```

画面の受付箱で依頼を1つ開き、「依頼者の資料」→「アップロード用リンクを作る」。
`https://legalbridge-v3-gateway-…/internal/upload?t=…` のリンクが出れば完了。
スマートフォン（社外の回線）でそのリンクを開き、小さなファイルを上げて、受付箱に出ることを確かめる。

### 3.5 定期実行（Cloud Scheduler）は口を通す

V3 本体は IAP 付きなので、Scheduler の OIDC トークンで直接呼ぶと IAP に 401 で断られる。
定期実行は口の `/internal/jobs/<名前>` を呼ぶ（口はジョブの 5 つだけ通す）。
守りは V3 本体の共有シークレット（`x-lb-webhook-token`）。

```bash
GW_URL=$(gcloud run services describe legalbridge-v3-gateway --region=$REGION --format='value(status.url)')
TOKEN="$(gcloud secrets versions access latest --secret=legalbridge-v3-webhook-token)"

# 納期アラート（毎朝 9 時・東京。超過は平日だけかは設定画面で決める）
gcloud scheduler jobs create http legalbridge-v3-delivery-alert \
  --location=$REGION --schedule="0 9 * * *" --time-zone="Asia/Tokyo" \
  --uri="${GW_URL}/internal/jobs/delivery-alert" --http-method=POST \
  --headers="Content-Type=application/json,x-lb-webhook-token=${TOKEN}" --message-body='{}'

# 発注台帳のアラート（毎朝 8 時 50 分・東京。みなし受領を確かめてから知らせる。超過を平日だけにするかは設定画面）
gcloud scheduler jobs create http legalbridge-v3-order-alert \
  --location=$REGION --schedule="50 8 * * *" --time-zone="Asia/Tokyo" \
  --uri="${GW_URL}/internal/jobs/order-alert" --http-method=POST \
  --headers="Content-Type=application/json,x-lb-webhook-token=${TOKEN}" --message-body='{}'

# 売買基本契約の台帳（GAS のスプレッドシート）を契約の台帳に取り込む（毎朝 8 時 10 分・東京。GAS が 7 時台にクラウドサインの状態を取り込んだあと）
gcloud scheduler jobs create http legalbridge-v3-sale-ledger-sync \
  --location=$REGION --schedule="10 8 * * *" --time-zone="Asia/Tokyo" \
  --uri="${GW_URL}/internal/jobs/sale-ledger-sync" --http-method=POST \
  --headers="Content-Type=application/json,x-lb-webhook-token=${TOKEN}" --message-body='{}'

# 作成ツール（GAS）用の一覧を書き出す（毎朝 6 時 30 分。GAS が起票で選ぶ取引先・契約・条件・作品）
# ライセンス契約の台帳・企画の発注書の台帳を取り込む（毎朝 8 時 20 分・8 時 30 分）
for job in "gas-directory-export|30 6 * * *" "license-ledger-sync|20 8 * * *" "po-ledger-sync|30 8 * * *"; do
  gcloud scheduler jobs create http "legalbridge-v3-${job%%|*}" \
    --location=$REGION --schedule="${job##*|}" --time-zone="Asia/Tokyo" \
    --uri="${GW_URL}/internal/jobs/${job%%|*}" --http-method=POST \
    --headers="Content-Type=application/json,x-lb-webhook-token=${TOKEN}" --message-body='{}'
done
```

既に V3 本体を直接呼ぶジョブ（`legalbridge-v3-daily`・`-mail` など）を作ってあるなら、
`gcloud scheduler jobs update http <名前> --location=$REGION --uri="${GW_URL}/internal/jobs/<名前>"` で
宛先を口に替え、OIDC を外す（`--clear-auth-token`）。

### 4. Slack を V3 に向けるとき（あとで）

Slack の切り替えは V1 の停止手順（`docs/v1-shutdown-plan.md` §2）の順番で行う。
そのときの Request URL は口の URL を使う:

| 設定 | 値 |
|---|---|
| Slash Command `/法務依頼`・`/法務検索` | `${GW_URL}/internal/slack/commands` |
| Interactivity の Request URL | `${GW_URL}/internal/slack/interactions` |

## 口を止める・戻す

- 止める：`gcloud run services delete legalbridge-v3-gateway --region=$REGION`
  （V3 本体には影響しない。Slack とアップロードのリンクだけが届かなくなる）
- 口の権限を外す：`gcloud run services remove-iam-policy-binding legalbridge-v3 --region=$REGION --member="serviceAccount:${GW_SA}" --role=roles/run.invoker`
