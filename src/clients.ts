import { HeadBucketCommand, S3Client } from "@aws-sdk/client-s3";
import pg from "pg";
import { createClient } from "redis";
import { config } from "./config.js";
import { traceDependency } from "./observability/deps.js";

export const pgPool = new pg.Pool({
  connectionString: config.databaseUrl,
  connectionTimeoutMillis: 3000,
});

export const redisClient = createClient({
  url: config.redisUrl,
  socket: {
    connectTimeout: 3000,
  },
});

redisClient.on("error", (err) => {
  console.error("[redis] error:", err.message);
});

export const s3Client = new S3Client({
  endpoint: config.s3.endpoint,
  region: config.s3.region,
  forcePathStyle: config.s3.forcePathStyle,
  credentials: {
    accessKeyId: config.s3.accessKeyId,
    secretAccessKey: config.s3.secretAccessKey,
  },
});

export type ServiceCheck = {
  status: "ok" | "error";
  detail?: string;
};

export async function checkHealth(): Promise<{
  ok: boolean;
  services: {
    postgres: ServiceCheck;
    redis: ServiceCheck;
    minio: ServiceCheck;
  };
}> {
  const [postgres, redis, minio] = await Promise.all([
    checkPostgres(),
    checkRedis(),
    checkMinio(),
  ]);

  const ok = postgres.status === "ok" && redis.status === "ok" && minio.status === "ok";
  return { ok, services: { postgres, redis, minio } };
}

async function checkPostgres(): Promise<ServiceCheck> {
  try {
    await traceDependency("postgres", "health_select_1", () => pgPool.query("SELECT 1"));
    return { status: "ok" };
  } catch (err) {
    return { status: "error", detail: err instanceof Error ? err.message : String(err) };
  }
}

async function checkRedis(): Promise<ServiceCheck> {
  try {
    const pong = await traceDependency("redis", "health_ping", async () => {
      if (!redisClient.isOpen) {
        await redisClient.connect();
      }
      return redisClient.ping();
    });
    return pong === "PONG"
      ? { status: "ok" }
      : { status: "error", detail: `Unexpected PING response: ${pong}` };
  } catch (err) {
    return { status: "error", detail: err instanceof Error ? err.message : String(err) };
  }
}

async function checkMinio(): Promise<ServiceCheck> {
  try {
    await traceDependency("s3", "health_head_bucket", () =>
      s3Client.send(new HeadBucketCommand({ Bucket: config.s3.bucket })),
    );
    return { status: "ok", detail: config.s3.bucket };
  } catch (err) {
    return { status: "error", detail: err instanceof Error ? err.message : String(err) };
  }
}
