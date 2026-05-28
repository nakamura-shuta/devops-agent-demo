# 対応エージェント（Strands + Bedrock）。
# DevOps Agent の Investigation Completed イベントで自動起動し、
# 調査サマリを取得 → 日本語トリアージを出力する。
import os
import boto3
from strands import Agent, tool
from strands.models import BedrockModel

REGION = os.environ.get("AWS_REGION", "ap-northeast-1")
MODEL_ID = os.environ.get("MODEL_ID", "jp.anthropic.claude-haiku-4-5-20251001-v1:0")
EXPECTED_AGENT_SPACE_ID = os.environ.get("EXPECTED_AGENT_SPACE_ID")

_devops = boto3.client("devops-agent", region_name=REGION)


@tool
def get_investigation_summary(agent_space_id: str, execution_id: str) -> str:
    """DevOps Agent の調査サマリ(investigation_summary_md)を取得して返す。"""
    resp = _devops.list_journal_records(
        agentSpaceId=agent_space_id,
        executionId=execution_id,
        recordType="investigation_summary_md",
    )
    records = resp.get("records", [])
    if not records:
        return "（調査サマリが見つかりません）"
    return "\n\n".join(r.get("content", "") for r in records)


SYSTEM = """あなたは運用 SRE エージェントです。
get_investigation_summary で調査結果を取得し、日本語で次を簡潔に出力してください。
1. 重大度(CRITICAL/HIGH/MEDIUM/LOW)と判定理由
2. 想定担当チーム
3. 次に取るべきアクション（3点以内）
4. GitHub Issue ドラフト（タイトル＋本文）"""


def handler(event, context):
    meta = event.get("detail", {}).get("metadata", {})
    asid, eid = meta.get("agent_space_id"), meta.get("execution_id")
    print(f"[triage] agent_space={asid} exec={eid}")

    # EventBridge ルールでも絞り込んでいるが Lambda 側でも照合（二重防御）
    if EXPECTED_AGENT_SPACE_ID and asid != EXPECTED_AGENT_SPACE_ID:
        print("[triage] skip: unexpected agent_space_id")
        return {"ok": True, "skipped": True}

    agent = Agent(
        model=BedrockModel(model_id=MODEL_ID, region_name=REGION),
        system_prompt=SYSTEM,
        tools=[get_investigation_summary],
    )
    result = agent(f"agent_space_id={asid}, execution_id={eid} の調査結果をトリアージして")
    print(str(result))
    return {"ok": True}
