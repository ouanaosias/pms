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

function loadJwtKeys(): { activeKid: string; keys: Record<string, string> } {
  const rawKeys = process.env.JWT_KEYS?.trim();
  if (rawKeys) {
    const parsed = JSON.parse(rawKeys) as Record<string, string>;
    const entries = Object.entries(parsed).filter(([, v]) => typeof v === "string" && v.length > 0);
    if (entries.length === 0) {
      throw new Error("JWT_KEYS está definido mas não contém chaves válidas.");
    }
    const keys = Object.fromEntries(entries);
    const activeKid = process.env.JWT_ACTIVE_KID?.trim() || entries[0][0];
    if (!keys[activeKid]) {
      throw new Error(`JWT_ACTIVE_KID='${activeKid}' não existe em JWT_KEYS.`);
    }
    return { activeKid, keys };
  }

  const secret = required(
    "JWT_SECRET",
    isDevOrTest ? "dev_only_jwt_secret_change_me_in_prod" : undefined,
  );
  if (!isDevOrTest && secret.length < 32) {
    throw new Error("JWT_SECRET deve ter pelo menos 32 caracteres fora de dev/test.");
  }
  const activeKid = process.env.JWT_ACTIVE_KID?.trim() || "default";
  return { activeKid, keys: { [activeKid]: secret } };
}

const jwtConfig = loadJwtKeys();

export const config = {
  appEnv,
  port: Number(process.env.PORT ?? 3000),
  host: process.env.HOST ?? "127.0.0.1",
  databaseUrl: required("DATABASE_URL"),
  redisUrl: required("REDIS_URL"),
  jwt: {
    secret: jwtConfig.keys[jwtConfig.activeKid],
    activeKid: jwtConfig.activeKid,
    keys: jwtConfig.keys,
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
