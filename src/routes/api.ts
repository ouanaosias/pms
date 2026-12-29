import type http from "node:http";
import { pgPool } from "../clients.js";
import {
  formatZodError,
  parseQueryParams,
  portfolioListQuerySchema,
} from "../validation.js";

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
          `SELECT id, code, name, country_code, base_currency_code,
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
