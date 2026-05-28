# DevOps Agent Auto-Triage Demo

[AWS DevOps Agent](https://aws.amazon.com/devops-agent/) の調査完了イベントを起点に、対応エージェント（[Strands Agents](https://strandsagents.com/) + Amazon Bedrock）を Lambda で**自動起動**し、トリアージ・Issue ドラフトを生成するデモ。

題材は **Aurora DSQL の「1 トランザクションあたり 3,000 行」制限超過** エラー。

> 解説記事: 公開後に追記
>
> このリポジトリは「DevOps Agent の調査完了 → 対応エージェント自動起動」部分にスコープを絞っています。記事中で触れている Webhook 経由の起動（dispatcher Lambda）は本リポジトリには含めていません。

## 動作の流れ

```
DSQL 3001 行 INSERT → transaction row limit exceeded
  → DevOps Agent が調査（root cause + agent-ready spec）
  → EventBridge "Investigation Completed"
  → Triage Lambda 自動起動（Strands + Bedrock）
  → 重大度 / 担当 / 次アクション / Issue ドラフトを CloudWatch Logs に出力
```

## 前提

- AWS アカウント（**ap-northeast-1**）
- Bedrock で Claude Haiku 4.5（`jp.anthropic.claude-haiku-4-5-20251001-v1:0`）アクセス可
- DevOps Agent の Agent Space をオンボード済み（[公式手順](https://docs.aws.amazon.com/devopsagent/latest/userguide/getting-started-with-aws-devops-agent-cli-onboarding-guide.html)）
- Node.js 20 / Docker / AWS CDK v2

## デプロイ

```bash
# 1) DSQL クラスタ作成
aws dsql create-cluster --region ap-northeast-1 --no-deletion-protection-enabled
aws dsql wait cluster-active --identifier <CLUSTER_ID> --region ap-northeast-1

# 2) 依存とブートストラップ
npm install
npx cdk bootstrap aws://<ACCOUNT_ID>/ap-northeast-1

# 3) デプロイ（必須 context: 4 つ）
npx cdk deploy \
  -c clusterEndpoint=<CLUSTER_ID>.dsql.ap-northeast-1.on.aws \
  -c clusterArn=arn:aws:dsql:ap-northeast-1:<ACCOUNT_ID>:cluster/<CLUSTER_ID> \
  -c account=<ACCOUNT_ID> \
  -c agentSpaceId=<ASID>
```

`agentSpaceId` は EventBridge ルールで他人の調査結果を弾くために必須です。

## 動かす

```bash
# エラーを発生させる
aws lambda invoke --region ap-northeast-1 \
  --function-name devops-agent-demo-insert \
  --payload '{"rowCount":3001}' --cli-binary-format raw-in-base64-out /tmp/out.json

# 調査を起動
aws devops-agent create-backlog-task --region ap-northeast-1 \
  --agent-space-id <ASID> --task-type INVESTIGATION --priority HIGH \
  --title "Lambda devops-agent-demo-insert is failing" \
  --description "Investigate transaction row limit exceeded errors"

# 完了後、EventBridge 経由で Triage Lambda が自動起動。ログで結果確認:
aws logs tail /aws/lambda/devops-agent-demo-triage --region ap-northeast-1 --since 10m
```

## クリーンアップ

```bash
npx cdk destroy -c clusterEndpoint=... -c clusterArn=... -c account=... -c agentSpaceId=...
aws dsql delete-cluster --region ap-northeast-1 --identifier <CLUSTER_ID>
# DevOps Agent 側: disassociate-service / delete-agent-space / IAM ロール削除
```

## メモ

- **ARM64 / Docker bundling**: Triage Lambda は ARM64 + `bundling.platform: "linux/arm64"` 指定でホスト非依存にビルド。
- **IAM**: `aidevops:ListJournalRecords` と Bedrock 推論権限が主。
- **証明書検証**: `lambda/insert/index.ts` の `rejectUnauthorized: false` はデモ簡略化のため。本番では有効化を。
