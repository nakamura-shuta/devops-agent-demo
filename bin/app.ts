#!/usr/bin/env node
import * as cdk from "aws-cdk-lib";
import { DemoStack } from "../lib/demo-stack";

const app = new cdk.App();

function need(k: string): string {
  const v = app.node.tryGetContext(k);
  if (!v) throw new Error(`Missing context: ${k}. Pass with -c ${k}=<value>.`);
  return v;
}

new DemoStack(app, "DevopsAgentDemoStack", {
  clusterArn: need("clusterArn"),
  clusterEndpoint: need("clusterEndpoint"),
  agentSpaceId: need("agentSpaceId"),
  env: {
    region: "ap-northeast-1",
    account: app.node.tryGetContext("account") || process.env.CDK_DEFAULT_ACCOUNT,
  },
});
