import type http from "node:http";
import { getAuthUser, resolveRequestOrgUnitId } from "../auth.js";

function sendScopeError(
  res: http.ServerResponse,
  err: unknown,
  requestId?: string,
): boolean {
  const scopeErr = err as { statusCode?: unknown; code?: unknown; message?: unknown };
  if (scopeErr && scopeErr.code === "FORBIDDEN_ORG_UNIT") {
    const statusCode = typeof scopeErr.statusCode === "number" ? scopeErr.statusCode : 403;
    const message =
      typeof scopeErr.message === "string"
        ? scopeErr.message
        : "Acesso negado fora da unidade organizacional ativa.";
    if (requestId) {
      res.setHeader("x-request-id", requestId);
    }
    sendJson(res, statusCode, {
      error: "FORBIDDEN_ORG_UNIT",
      detail: message,
      ...(requestId ? { request_id: requestId } : {}),
    });
    return true;
  }
  return false;
}
import { pgPool } from "../clients.js";
import { traceDependency } from "../observability/deps.js";
import {
  formatZodError,
  parseQueryParams,
  portfolioListQuerySchema,
  portfoliosPaginationQuerySchema,
} from "../validation.js";

function encodeCursor(code: string, id: string): string {
  return Buffer.from(JSON.stringify({ code, id }), "utf8").toString("base64url");
}

function decodeCursor(cursor: string): { code: string; id: string } | null {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as {
      code?: unknown;
      id?: unknown;
    };
    if (typeof parsed.code === "string" && typeof parsed.id === "string") {
      return { code: parsed.code, id: parsed.id };
    }
    return null;
  } catch {
    return null;
  }
}

function sendJson(res: http.ServerResponse, statusCode: number, data: unknown) {
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

export async function handleApiRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
): Promise<boolean> {
  if (req.method !== "GET") {
    return false;
  }

  try {
    switch (url.pathname) {
      case "/api/v1/reference/countries": {
        const result = await pgPool.query(
          `SELECT country_code, name, default_locale, default_currency_code,
                  default_timezone, data_residency_region, log_retention_days, is_active
           FROM countries
           WHERE is_active = TRUE
           ORDER BY country_code`,
        );
        sendJson(res, 200, { data: result.rows });
        return true;
      }

      case "/api/v1/reference/currencies": {
        const result = await pgPool.query(
          `SELECT currency_code, numeric_code, name, minor_unit, is_active
           FROM currencies
           WHERE is_active = TRUE
           ORDER BY currency_code`,
        );
        sendJson(res, 200, { data: result.rows });
        return true;
      }

      case "/api/v1/reference/locales": {
        const result = await pgPool.query(
          `SELECT locale_code, language_tag, fallback_locale, is_active
           FROM locales
           WHERE is_active = TRUE
           ORDER BY locale_code`,
        );
        sendJson(res, 200, { data: result.rows });
        return true;
      }

      case "/api/v1/reference/fx-rates": {
        const base = url.searchParams.get("base")?.toUpperCase();
        const quote = url.searchParams.get("quote")?.toUpperCase();
        const conditions: string[] = [];
        const params: string[] = [];

        if (base) {
          params.push(base);
          conditions.push(`base_currency = $${params.length}`);
        }
        if (quote) {
          params.push(quote);
          conditions.push(`quote_currency = $${params.length}`);
        }

        const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
        const result = await pgPool.query(
          `SELECT id, base_currency, quote_currency, rate, source, effective_at, created_at
           FROM fx_rates
           ${where}
           ORDER BY effective_at DESC, base_currency, quote_currency`,
          params,
        );
        sendJson(res, 200, { data: result.rows });
        return true;
      }

      case "/portfolios": {
        const user = await getAuthUser(req);
        if (!user) {
          sendJson(res, 401, { error: "Unauthorized" });
          return true;
        }

        const parsed = parseQueryParams(url.searchParams, portfoliosPaginationQuerySchema);
        if (!parsed.success) {
          sendJson(res, 400, {
            error: "Validation Error",
            details: formatZodError(parsed.error),
          });
          return true;
        }

        const { limit, offset, cursor, status, search, country_code } = parsed.data;
        const headerReqId = req.headers["x-request-id"];
        const requestId = Array.isArray(headerReqId) ? headerReqId[0] : headerReqId;
        const requestedOrgUnitId =
          typeof (parsed.data as { org_unit_id?: unknown }).org_unit_id === "string"
            ? (parsed.data as unknown as { org_unit_id?: string }).org_unit_id
            : undefined;

        let scopedOrgUnitId: string;
        try {
          scopedOrgUnitId = resolveRequestOrgUnitId(user, requestedOrgUnitId);
        } catch (err) {
          const scopeErr = err as { statusCode?: unknown; code?: unknown; message?: unknown };
          if (scopeErr && scopeErr.code === "FORBIDDEN_ORG_UNIT") {
            const statusCode = typeof scopeErr.statusCode === "number" ? scopeErr.statusCode : 403;
            const detail =
              typeof scopeErr.message === "string"
                ? scopeErr.message
                : "Acesso negado fora da unidade organizacional ativa.";
            if (requestId) {
              res.setHeader("x-request-id", requestId);
            }
            sendJson(res, statusCode, {
              error: "FORBIDDEN_ORG_UNIT",
              detail,
              ...(requestId ? { request_id: requestId } : {}),
            });
            return true;
          }
          throw err;
        }
        if (requestedOrgUnitId && country_code && country_code !== user.country_code) {
          sendJson(res, 403, { error: "FORBIDDEN_ORG_UNIT", detail: "Acesso negado fora da unidade organizacional ativa." });
          return true;
        }
        if (country_code && country_code !== user.country_code) {
          sendJson(res, 403, {
            error: "Forbidden",
            detail: "Acesso cruzado entre tenants não permitido.",
          });
          return true;
        }

        const conditions: string[] = ["org_unit_id = $1"];
        const params: unknown[] = [scopedOrgUnitId];

        if (status) {
          params.push(status);
          conditions.push(`status = $${params.length}`);
        }
        if (search) {
          params.push(`%${search}%`);
          conditions.push(`(name ILIKE $${params.length} OR code ILIKE $${params.length})`);
        }

        if (cursor !== undefined) {
          const decoded = decodeCursor(cursor);
          if (!decoded) {
            sendJson(res, 400, {
              error: "Validation Error",
              details: [{ path: "cursor", message: "Cursor malformado." }],
            });
            return true;
          }
          params.push(decoded.code, decoded.id);
          conditions.push(`(code, id) > ($${params.length - 1}, $${params.length})`);

          const where = `WHERE ${conditions.join(" AND ")}`;
          const dataParams = [...params, limit + 1];
          const result = await traceDependency("postgres", "list_portfolios_cursor", () =>
            pgPool.query<{ id: string; code: string }>(
              `SELECT id, code, name, org_unit_id, country_code, base_currency_code,
                      default_locale, owner_id, status, budget_amount, created_at, updated_at
               FROM portfolios
               ${where}
               ORDER BY code ASC, id ASC
               LIMIT $${dataParams.length}`,
              dataParams,
            ),
          );

          const has_more = result.rows.length > limit;
          const items = has_more ? result.rows.slice(0, limit) : result.rows;
          const last = items[items.length - 1];
          const next_cursor = has_more && last ? encodeCursor(last.code, last.id) : null;

          sendJson(res, 200, { items, limit, has_more, next_cursor });
          return true;
        }

        const effOffset = offset ?? 0;
        const where = `WHERE ${conditions.join(" AND ")}`;
        const countResult = await traceDependency("postgres", "count_portfolios_offset", () =>
          pgPool.query<{ total: string }>(
            `SELECT count(*)::text AS total FROM portfolios ${where}`,
            params,
          ),
        );
        const total = Number(countResult.rows[0]?.total ?? 0);

        const dataParams = [...params, limit + 1, effOffset];
        const result = await traceDependency("postgres", "list_portfolios_offset", () =>
          pgPool.query(
            `SELECT id, code, name, org_unit_id, country_code, base_currency_code,
                    default_locale, owner_id, status, budget_amount, created_at, updated_at
             FROM portfolios
             ${where}
             ORDER BY code ASC, id ASC
             LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`,
            dataParams,
          ),
        );

        const has_more = result.rows.length > limit;
        const items = has_more ? result.rows.slice(0, limit) : result.rows;
        sendJson(res, 200, { items, limit, offset: effOffset, total, has_more });
        return true;
      }

      case "/api/v1/portfolios": {
        const parsed = parseQueryParams(url.searchParams, portfolioListQuerySchema);
        if (!parsed.success) {
          sendJson(res, 400, {
            error: "Validation Error",
            details: formatZodError(parsed.error),
          });
          return true;
        }

        const { page, limit, country_code, status, search } = parsed.data;
        const offset = (page - 1) * limit;
        const conditions: string[] = [];
        const params: unknown[] = [];

        if (country_code) {
          params.push(country_code);
          conditions.push(`country_code = $${params.length}`);
        }
        if (status) {
          params.push(status);
          conditions.push(`status = $${params.length}`);
        }
        if (search) {
          params.push(`%${search}%`);
          conditions.push(`(name ILIKE $${params.length} OR code ILIKE $${params.length})`);
        }

        const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

        const countResult = await pgPool.query<{ total: string }>(
          `SELECT count(*)::text AS total FROM portfolios ${where}`,
          params,
        );
        const total = Number(countResult.rows[0]?.total ?? 0);
        const totalPages = total === 0 ? 0 : Math.ceil(total / limit);

        const dataParams = [...params, limit, offset];
        const result = await pgPool.query(
          `SELECT id, code, name, org_unit_id, country_code, base_currency_code,
                  default_locale, owner_id, status, budget_amount, created_at, updated_at
           FROM portfolios
           ${where}
           ORDER BY code
           LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`,
          dataParams,
        );

        sendJson(res, 200, {
          data: result.rows,
          meta: { page, limit, total, totalPages },
        });
        return true;
      }

      default:
        return false;
    }
  } catch (err) {
    console.error("[api] error:", err);
    sendJson(res, 500, {
      error: "Internal Server Error",
      detail: err instanceof Error ? err.message : String(err),
    });
    return true;
  }
}
