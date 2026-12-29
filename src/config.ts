import "dotenv/config";

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (!value) {
    throw new Error(`Variável de ambiente obrigatória em falta: ${name}`);
  }
  return value;
}

const appEnv = process.env.APP_ENV ?? "dev";
const isDevOrTest = appEnv === "dev" || appEnv === "test";

export const config = {
  appEnv,
  port: Number(process.env.PORT ?? 3000),
  host: process.env.HOST ?? "127.0.0.1",
  databaseUrl: required("DATABASE_URL"),
  redisUrl: required("REDIS_URL"),
  jwt: {
    secret: required(
      "JWT_SECRET",
      isDevOrTest ? "dev_only_jwt_secret_change_me_in_prod" : undefined,
    ),
    expiresIn: process.env.JWT_EXPIRES_IN ?? "1h",
  },
  s3: {
    endpoint: required("S3_ENDPOINT", process.env.MINIO_ENDPOINT),
    accessKeyId: required("S3_ACCESS_KEY", process.env.MINIO_ROOT_USER),
    secretAccessKey: required("S3_SECRET_KEY", process.env.MINIO_ROOT_PASSWORD),
    bucket: required("S3_BUCKET", process.env.MINIO_BUCKET ?? "p2027-pms-dev"),
    region: process.env.S3_REGION ?? "us-east-1",
    forcePathStyle: (process.env.S3_FORCE_PATH_STYLE ?? "true").toLowerCase() === "true",
  },
};
