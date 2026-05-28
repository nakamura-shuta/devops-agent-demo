import * as cdk from "aws-cdk-lib";
import { Construct } from "constructs";
import * as lambdaNode from "aws-cdk-lib/aws-lambda-nodejs";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as iam from "aws-cdk-lib/aws-iam";
import * as events from "aws-cdk-lib/aws-events";
import * as targets from "aws-cdk-lib/aws-events-targets";
import * as path from "node:path";

export interface DemoStackProps extends cdk.StackProps {
  clusterArn: string;
  clusterEndpoint: string;
  /** EventBridge ルールで絞り込む対象の Agent Space ID（他人の調査で誤発火しないため必須）。 */
  agentSpaceId: string;
}

export class DemoStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: DemoStackProps) {
    super(scope, id, props);

    // ① 被験 Lambda（DSQL に 1tx で N 行 INSERT。3001 行で「transaction row limit exceeded」）
    const insertFn = new lambdaNode.NodejsFunction(this, "InsertFn", {
      functionName: "devops-agent-demo-insert",
      entry: path.join(__dirname, "..", "lambda", "insert", "index.ts"),
      handler: "handler",
      runtime: lambda.Runtime.NODEJS_20_X,
      timeout: cdk.Duration.seconds(60),
      memorySize: 256,
      environment: { CLUSTER_ENDPOINT: props.clusterEndpoint },
      bundling: { nodeModules: ["pg", "@aws-sdk/dsql-signer"] },
    });
    insertFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["dsql:DbConnectAdmin"],
        resources: [props.clusterArn],
      })
    );

    // ② 2段目エージェント（Strands + Bedrock）。
    //    DevOps Agent の調査完了イベントで自動起動し、調査結果を API 取得 → トリアージ。
    const triageFn = new lambda.Function(this, "TriageAgentFn", {
      functionName: "devops-agent-demo-triage",
      runtime: lambda.Runtime.PYTHON_3_12,
      // ARM_64 固定。bundling.platform も合わせてビルドホスト非依存に
      architecture: lambda.Architecture.ARM_64,
      handler: "index.handler",
      timeout: cdk.Duration.minutes(3),
      memorySize: 1024,
      environment: {
        MODEL_ID: "jp.anthropic.claude-haiku-4-5-20251001-v1:0",
        // 二重防御: Lambda 側でも agent_space_id を照合してミスマッチを弾く
        EXPECTED_AGENT_SPACE_ID: props.agentSpaceId,
      },
      code: lambda.Code.fromAsset(path.join(__dirname, "..", "lambda", "triage"), {
        bundling: {
          image: lambda.Runtime.PYTHON_3_12.bundlingImage,
          // arm64 wheel を強制取得（x86_64 ホストでも arm64 イメージで実行）
          platform: "linux/arm64",
          command: [
            "bash",
            "-c",
            "pip install -r requirements.txt -t /asset-output && cp -au . /asset-output",
          ],
        },
      }),
    });
    // DevOps Agent の調査結果取得（read-only）
    triageFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          "aidevops:ListJournalRecords",
          "aidevops:GetBacklogTask",
          "aidevops:ListBacklogTasks",
        ],
        resources: ["*"],
      })
    );
    // Bedrock 推論
    triageFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          "bedrock:InvokeModel",
          "bedrock:InvokeModelWithResponseStream",
          "bedrock:Converse",
          "bedrock:ConverseStream",
        ],
        resources: ["*"],
      })
    );

    // ③ EventBridge: DevOps Agent の調査完了 → 自動で triage Lambda 起動
    //    detail.metadata.agent_space_id で自分の Agent Space に限定し、
    //    同アカウント・同リージョンの無関係な調査では起動しないようにする。
    const rule = new events.Rule(this, "InvestigationCompletedRule", {
      ruleName: "devops-agent-demo-investigation-completed",
      eventPattern: {
        source: ["aws.aidevops"],
        detailType: ["Investigation Completed"],
        detail: {
          metadata: { agent_space_id: [props.agentSpaceId] },
        },
      },
    });
    rule.addTarget(new targets.LambdaFunction(triageFn));

    new cdk.CfnOutput(this, "InsertFunctionName", { value: insertFn.functionName });
    new cdk.CfnOutput(this, "TriageFunctionName", { value: triageFn.functionName });
    new cdk.CfnOutput(this, "TriageLogGroup", { value: triageFn.logGroup.logGroupName });
    new cdk.CfnOutput(this, "RuleName", { value: rule.ruleName });
  }
}
