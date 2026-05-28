// DSQL に 1 トランザクションで N 行 INSERT する被験 Lambda。
// N が 3,000 を超えると DSQL の「transaction row limit exceeded」(code 54000) で失敗し、
// Lambda が関数エラーで終了 → CloudWatch Logs にエラーが記録される。
// （DevOps Agent 側の調査はこのログを参照して根本原因を特定する）
//
// 接続: 実行ロールの一時クレデンシャルから @aws-sdk/dsql-signer で IAM トークンを生成し、
//       pg で TLS 接続（DSQL は TLS 必須）。
import { DsqlSigner } from "@aws-sdk/dsql-signer";
import { Client } from "pg";
import { randomUUID } from "node:crypto";

const ENDPOINT = process.env.CLUSTER_ENDPOINT!;
const REGION = process.env.AWS_REGION || "ap-northeast-1";

async function connect(): Promise<Client> {
  const signer = new DsqlSigner({ hostname: ENDPOINT, region: REGION });
  const token = await signer.getDbConnectAdminAuthToken();
  const client = new Client({
    host: ENDPOINT,
    port: 5432,
    user: "admin",
    database: "postgres",
    password: token,
    // デモ簡略化のため証明書検証を無効化（暗号化は有効、sslmode=require 相当）。
    // 本番では rejectUnauthorized: true ＋ ca の指定など、適切に証明書検証を行うこと。
    ssl: { rejectUnauthorized: false },
  });
  await client.connect();
  return client;
}

export const handler = async (event: any) => {
  const rowCount = Number(event?.rowCount ?? 3001);
  console.log(`[demo] insert request: rowCount=${rowCount} endpoint=${ENDPOINT}`);

  const client = await connect();
  try {
    // テーブルは無ければ作る（DDL 単体＝1tx。DML とは別 tx にする）
    await client.query(
      "CREATE TABLE IF NOT EXISTS demo_orders (id uuid PRIMARY KEY, item text NOT NULL)"
    );

    // 1 トランザクションで rowCount 行をまとめて INSERT
    const placeholders: string[] = [];
    const params: any[] = [];
    for (let i = 0; i < rowCount; i++) {
      placeholders.push(`($${2 * i + 1}, $${2 * i + 2})`);
      params.push(randomUUID(), `item-${i}`);
    }
    const sql = `INSERT INTO demo_orders (id, item) VALUES ${placeholders.join(",")}`;

    await client.query("BEGIN");
    await client.query(sql, params);
    await client.query("COMMIT");

    console.log(`[demo] OK: inserted ${rowCount} rows in a single transaction`);
    return { ok: true, inserted: rowCount };
  } catch (err: any) {
    // DSQL のエラーコード/メッセージをログに残す（Agent がここを読む）
    console.error(
      `[demo] INSERT FAILED: code=${err?.code ?? "-"} message=${err?.message ?? err}`
    );
    try {
      await client.query("ROLLBACK");
    } catch {
      /* noop */
    }
    throw err; // 関数エラーにして Errors メトリクスを立てる
  } finally {
    await client.end();
  }
};
