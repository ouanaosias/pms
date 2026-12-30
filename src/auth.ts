import crypto from "node:crypto";
import type http from "node:http";
import jwt, { type SignOptions } from "jsonwebtoken";
import { pgPool, redisClient } from "./clients.js";
import { config } from "./config.js";
import { setContextActor } from "./observability/context.js";
import { traceDependency } from "./observability/deps.js";

export type AuthUser = {
  id: string;
  email: string;
  org_unit_id: string;
  country_code: string;
  preferred_locale: string;
};

export type JwtPayload = {
  sub: string;
  jti?: string;
  exp?: number;
  email: string;
  org_unit_id?: string;
  country_code: string;
  preferred_locale: string;
};

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function signAccessToken(
  payload: Omit<JwtPayload, "jti" | "exp">,
  override?: { kid?: string; expiresIn?: SignOptions["expiresIn"] },
): string {
  const kid = override?.kid ?? config.jwt.activeKid;
  const secret = config.jwt.keys[kid];
  if (!secret) {
    throw new Error(`Chave JWT não encontrada para kid='${kid}'`);
  }
  const jti = crypto.randomUUID();
  const signOptions: SignOptions = {
    expiresIn: override?.expiresIn ?? (config.jwt.expiresIn as SignOptions["expiresIn"]),
    keyid: kid,
    jwtid: jti,
  };
  return jwt.sign(payload, secret, signOptions);
}

async function isTokenRevoked(jti: string | undefined): Promise<boolean> {
  if (!jti) return false;
  try {
    const exists = await traceDependency("redis", "jwt_check_revoked", async () => {
      if (!redisClient.isOpen) {
        await redisClient.connect();
      }
      return redisClient.exists(`revoked:jti:${jti}`);
    });
    return exists === 1;
  } catch {
    return false;
  }
}

export async function revokeToken(token: string): Promise<boolean> {
  const payload = await verifyAccessToken(token);
  if (!payload?.jti) return false;
  const nowSec = Math.floor(Date.now() / 1000);
  const ttl = Math.max(1, (payload.exp ?? nowSec + 3600) - nowSec);
  await traceDependency("redis", "jwt_revoke", async () => {
    if (!redisClient.isOpen) {
      await redisClient.connect();
    }
    await redisClient.set(`revoked:jti:${payload.jti}`, "1", { EX: ttl });
  });
  return true;
}

export async function verifyAccessToken(token: string): Promise<JwtPayload | null> {
  try {
    const decoded = jwt.decode(token, { complete: true });
    if (!decoded || typeof decoded === "string") return null;
    const kid = decoded.header.kid ?? config.jwt.activeKid;
    const secret = config.jwt.keys[kid];
    if (!secret) return null;

    const payload = jwt.verify(token, secret) as JwtPayload;
    if (!payload.sub || !UUID_REGEX.test(payload.sub)) return null;
    if (await isTokenRevoked(payload.jti)) return null;
    return payload;
  } catch {
    return null;
  }
}

export async function getAuthUser(req: http.IncomingMessage): Promise<AuthUser | null> {
  const authHeader = req.headers.authorization;
  const bearer = Array.isArray(authHeader) ? authHeader[0] : authHeader;

  if (bearer && bearer.toLowerCase().startsWith("bearer ")) {
    const token = bearer.slice(7).trim();
    if (!token) return null;

    const payload = await verifyAccessToken(token);
    if (!payload) return null;

    const result = await traceDependency("postgres", "auth_find_user", () =>
      pgPool.query<AuthUser>(
        `SELECT id, email, org_unit_id, country_code, preferred_locale
         FROM users
         WHERE id = $1 AND is_active = TRUE`,
        [payload.sub],
      ),
    );
    const user = result.rows[0] ?? null;
    if (user) {
      setContextActor({ user_id: user.id, tenant_id: user.org_unit_id });
    }
    return user;
  }

  // Fallback estritamente para APP_ENV === "test"
  if (config.appEnv === "test") {
    const raw = req.headers["x-user-id"];
    const userId = Array.isArray(raw) ? raw[0] : raw;
    if (!userId || !UUID_REGEX.test(userId)) {
      return null;
    }

    const result = await pgPool.query<AuthUser>(
      `SELECT id, email, org_unit_id, country_code, preferred_locale
       FROM users
       WHERE id = $1 AND is_active = TRUE`,
      [userId],
    );
    return result.rows[0] ?? null;
  }

  return null;
}

export async function hasPermission(
  userId: string,
  permissionCode: string,
  countryCode?: string,
): Promise<boolean> {
  const params: string[] = [userId, permissionCode];
  let countryClause = "";
  if (countryCode) {
    params.push(countryCode.toUpperCase());
    countryClause = `AND ur.country_code = $${params.length}`;
  }

  const result = await pgPool.query(
    `SELECT 1
     FROM user_roles ur
     JOIN role_permissions rp ON rp.role_code = ur.role_code
     WHERE ur.user_id = $1
       AND rp.permission_code = $2
       ${countryClause}
     LIMIT 1`,
    params,
  );
  return (result.rowCount ?? 0) > 0;
}


export class OrgUnitScopeError extends Error {
  readonly statusCode = 403;
  readonly code = "FORBIDDEN_ORG_UNIT";

  constructor(message = "Acesso negado fora da unidade organizacional ativa.") {
    super(message);
    this.name = "OrgUnitScopeError";
  }
}

export function resolveRequestOrgUnitId(
  user: { org_unit_id?: string | null },
  requestedOrgUnitId?: string,
): string {
  if (!user.org_unit_id) {
    throw new OrgUnitScopeError("Utilizador sem unidade organizacional ativa.");
  }
  if (requestedOrgUnitId && requestedOrgUnitId !== user.org_unit_id) {
    throw new OrgUnitScopeError();
  }
  return requestedOrgUnitId ?? user.org_unit_id;
}