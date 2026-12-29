import type http from "node:http";
import { pgPool } from "./clients.js";

export type AuthUser = {
  id: string;
  email: string;
  country_code: string;
};

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function getAuthUser(req: http.IncomingMessage): Promise<AuthUser | null> {
  const raw = req.headers["x-user-id"];
  const userId = Array.isArray(raw) ? raw[0] : raw;
  if (!userId || !UUID_REGEX.test(userId)) {
    return null;
  }

  const result = await pgPool.query<AuthUser>(
    `SELECT id, email, country_code
     FROM users
     WHERE id = $1 AND is_active = TRUE`,
    [userId],
  );
  return result.rows[0] ?? null;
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
