import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { createPublicCatalogHandler } from "./routes/public-catalog.js";
import { createAuthRegisterHandler } from "./routes/auth-register.js";

const EXTERNAL_EXPLORER_ROLE = "external_explorer" as const;

function loadDotEnvIfNeeded(): void {
  if (process.env.DATABASE_URL) return;
  const envPath = path.resolve(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = val;
  }
}

function createPgPool(connectionString: string | undefined, name: string, options?: string): Pool {
  const isLocal = connectionString ? /@(localhost|127\.0\.0\.1)(:|\/|$)/i.test(connectionString) : false;
  const disableSsl =
    process.env.PGSSLMODE === "disable" ||
    isLocal ||
    (connectionString ? /sslmode=disable/i.test(connectionString) : false);

  const pool = new Pool({
    connectionString,
    ssl: disableSsl ? false : undefined,
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    ...(options ? { options } : {}),
  });

  pool.on("error", (err) => {
    console.error(`[${name}] idle client error:`, err.message);
  });

  return pool;
}

function hashPasswordScrypt(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const keyLen = 64;
  const derived = crypto.scryptSync(password, salt, keyLen, { N: 16384, r: 8, p: 1 }).toString("hex");
  return `scrypt$16384$8$1$${salt}$${derived}`;
}

export function verifyPasswordScrypt(password: string, storedHash: string): boolean {
  const parts = storedHash.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = parts[4];
  const expectedHex = parts[5];
  if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p) || !salt || !expectedHex) {
    return false;
  }
  const derived = crypto.scryptSync(password, salt, Buffer.byteLength(expectedHex, "hex"), { N, r, p });
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

interface PgErrorLike {
  code?: string;
  cause?: { code?: string };
}

function extractPgCode(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const e = err as PgErrorLike;
  return e.code ?? e.cause?.code;
}

export function createCatalogAndRegisterHandlers() {
  loadDotEnvIfNeeded();

  const publicPool = createPgPool(
    process.env.DATABASE_URL,
    "pms-public-pool",
    "-c search_path=public_catalog,public",
  );

  const authPool = createPgPool(
    process.env.AUTH_DATABASE_URL ?? process.env.DATABASE_URL,
    "pms-auth-pool",
  );

  const handlePublicCatalogRoute = createPublicCatalogHandler({
    queryPublic: async (sql, params) => {
      const client = await publicPool.connect();
      try {
        await client.query("BEGIN READ ONLY");
        await client.query("SET LOCAL ROLE pms_public_reader");
        const res = await client.query(sql, (params ?? []) as unknown[]);
        await client.query("COMMIT");
        return { rows: res.rows };
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },
    publicBucket: process.env.MINIO_PUBLIC_BUCKET ?? "p2027-pms-public",
  });

  const handleAuthRegisterRoute = createAuthRegisterHandler({
    findUserByEmail: async (email: string) => {
      const normalizedEmail = email.trim().toLowerCase();
      const res = await authPool.query<{ id: string }>(
        `SELECT id
         FROM public.users
         WHERE lower(email) = $1
         LIMIT 1`,
        [normalizedEmail],
      );
      return res.rows[0] ?? null;
    },
    createExternalUser: async ({ email, name, orgUnitCode, passwordHash }) => {
      const normalizedEmail = email.trim().toLowerCase();
      const countryCode = orgUnitCode === "ORG_US" ? "US" : "MZ";
      const preferredLocale = orgUnitCode === "ORG_US" ? "en-US" : "pt-MZ";
      const client = await authPool.connect();
      try {
        await client.query("BEGIN");

        const orgRes = await client.query<{
          id: string;
          country_code: string;
          default_locale: string | null;
        }>(
          `SELECT id, country_code, default_locale
           FROM public.org_units
           WHERE upper(code) = $1
             AND is_active = TRUE
           LIMIT 1`,
          [orgUnitCode],
        );
        const orgRow = orgRes.rows[0];
        if (!orgRow) {
          throw new Error(`ORG_UNIT_NOT_FOUND:${orgUnitCode}`);
        }

        const resolvedCountryCode = orgRow.country_code || countryCode;
        const resolvedLocale = orgRow.default_locale || preferredLocale;

        const userRes = await client.query<{ id: string }>(
          `INSERT INTO public.users (
             email, password_hash, full_name, country_code, preferred_locale, is_active, org_unit_id
           )
           VALUES ($1, $2, $3, $4, $5, TRUE, $6)
           RETURNING id`,
          [normalizedEmail, passwordHash, name, resolvedCountryCode, resolvedLocale, orgRow.id],
        );
        const userId = userRes.rows[0].id;

        await client.query(
          `INSERT INTO public.user_roles (user_id, role_code, country_code, org_unit_id)
           VALUES ($1, $2, $3, $4)`,
          [userId, EXTERNAL_EXPLORER_ROLE, resolvedCountryCode, orgRow.id],
        );

        await client.query("COMMIT");
        return {
          id: userId,
          orgUnitCode,
          role: EXTERNAL_EXPLORER_ROLE,
        };
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        if (extractPgCode(err) === "23505") {
          const conflict = new Error("EMAIL_ALREADY_EXISTS") as Error & { code?: string; statusCode?: number };
          conflict.code = "23505";
          conflict.statusCode = 409;
          throw conflict;
        }
        throw err;
      } finally {
        client.release();
      }
    },
    hashPassword: async (password: string) => hashPasswordScrypt(password),
  });

  const closePools = async () => {
    await Promise.allSettled([publicPool.end(), authPool.end()]);
  };

  return {
    handlePublicCatalogRoute,
    handleAuthRegisterRoute,
    publicPool,
    authPool,
    closePools,
  };
}