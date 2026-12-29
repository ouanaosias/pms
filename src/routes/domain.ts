import type http from "node:http";
import { getAuthUser, hasPermission } from "../auth.js";
import { pgPool } from "../clients.js";

function sendJson(res: http.ServerResponse, statusCode: number, data: unknown) {
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

export async function handleDomainRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
): Promise<boolean> {
  const { pathname } = url;
  if (!pathname.startsWith("/api/v1/portfolios") && !pathname.startsWith("/api/v1/lab-drafts")) {
    return false;
  }

  // GET /api/v1/portfolios (sem auth) já é tratado em src/routes/api.ts
  if (req.method === "GET" && pathname === "/api/v1/portfolios") {
    return false;
  }

  const user = await getAuthUser(req);
  if (!user) {
    sendJson(res, 401, { error: "Unauthorized", detail: "Header x-user-id válido é obrigatório." });
    return true;
  }

  try {
    // --- Portfolios CRUD ---
    if (req.method === "POST" && pathname === "/api/v1/portfolios") {
      const body = await readJsonBody(req);
      const countryCode = String(body.country_code ?? user.country_code).toUpperCase();
      if (!(await hasPermission(user.id, "portfolio:write", countryCode))) {
        sendJson(res, 403, { error: "Forbidden", detail: `Sem permissão portfolio:write em ${countryCode}` });
        return true;
      }

      const result = await pgPool.query(
        `INSERT INTO portfolios (
           code, name, country_code, base_currency_code, default_locale,
           owner_id, status, budget_amount
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING *`,
        [
          body.code,
          body.name,
          countryCode,
          String(body.base_currency_code ?? "MZN").toUpperCase(),
          body.default_locale ?? "pt-MZ",
          user.id,
          body.status ?? "draft",
          body.budget_amount ?? 0,
        ],
      );
      sendJson(res, 201, { data: result.rows[0] });
      return true;
    }

    const portfolioMatch = pathname.match(/^\/api\/v1\/portfolios\/([^/]+)$/);
    if (portfolioMatch) {
      const portfolioId = portfolioMatch[1];

      if (req.method === "GET") {
        if (!(await hasPermission(user.id, "portfolio:read"))) {
          sendJson(res, 403, { error: "Forbidden" });
          return true;
        }
        const result = await pgPool.query("SELECT * FROM portfolios WHERE id = $1", [portfolioId]);
        if (result.rowCount === 0) {
          sendJson(res, 404, { error: "Not Found" });
          return true;
        }
        sendJson(res, 200, { data: result.rows[0] });
        return true;
      }

      if (req.method === "PATCH") {
        const body = await readJsonBody(req);
        if (!(await hasPermission(user.id, "portfolio:write"))) {
          sendJson(res, 403, { error: "Forbidden" });
          return true;
        }
        const result = await pgPool.query(
          `UPDATE portfolios
           SET name = COALESCE($2, name),
               status = COALESCE($3, status),
               budget_amount = COALESCE($4, budget_amount),
               updated_at = NOW()
           WHERE id = $1
           RETURNING *`,
          [portfolioId, body.name ?? null, body.status ?? null, body.budget_amount ?? null],
        );
        if (result.rowCount === 0) {
          sendJson(res, 404, { error: "Not Found" });
          return true;
        }
        sendJson(res, 200, { data: result.rows[0] });
        return true;
      }

      if (req.method === "DELETE") {
        if (!(await hasPermission(user.id, "portfolio:write"))) {
          sendJson(res, 403, { error: "Forbidden" });
          return true;
        }
        const result = await pgPool.query("DELETE FROM portfolios WHERE id = $1 RETURNING id", [portfolioId]);
        if (result.rowCount === 0) {
          sendJson(res, 404, { error: "Not Found" });
          return true;
        }
        sendJson(res, 200, { deleted: portfolioId });
        return true;
      }
    }

    // --- Lab Drafts ---
    if (req.method === "GET" && pathname === "/api/v1/lab-drafts") {
      if (!(await hasPermission(user.id, "lab_draft:read"))) {
        sendJson(res, 403, { error: "Forbidden" });
        return true;
      }
      const result = await pgPool.query("SELECT * FROM lab_drafts ORDER BY created_at DESC");
      sendJson(res, 200, { data: result.rows });
      return true;
    }

    if (req.method === "POST" && pathname === "/api/v1/lab-drafts") {
      if (!(await hasPermission(user.id, "lab_draft:write"))) {
        sendJson(res, 403, { error: "Forbidden", detail: "Sem permissão lab_draft:write" });
        return true;
      }
      const body = await readJsonBody(req);
      const result = await pgPool.query(
        `INSERT INTO lab_drafts (
           portfolio_id, author_id, data_boundary, title, payload,
           currency_code, locale_code, status
         ) VALUES ($1, $2, 'sandbox_lab', $3, $4::jsonb, $5, $6, 'draft')
         RETURNING *`,
        [
          body.portfolio_id ?? null,
          user.id,
          body.title,
          JSON.stringify(body.payload ?? {}),
          String(body.currency_code ?? "MZN").toUpperCase(),
          body.locale_code ?? "pt-MZ",
        ],
      );
      sendJson(res, 201, { data: result.rows[0] });
      return true;
    }

    const approveMatch = pathname.match(/^\/api\/v1\/lab-drafts\/([^/]+)\/approve$/);
    if (req.method === "POST" && approveMatch) {
      if (!(await hasPermission(user.id, "lab_draft:approve"))) {
        sendJson(res, 403, { error: "Forbidden", detail: "Sem permissão lab_draft:approve" });
        return true;
      }
      const draftId = approveMatch[1];
      const result = await pgPool.query(
        `UPDATE lab_drafts
         SET status = 'approved',
             approved_by = $2,
             approved_at = NOW(),
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [draftId, user.id],
      );
      if (result.rowCount === 0) {
        sendJson(res, 404, { error: "Not Found" });
        return true;
      }
      sendJson(res, 200, { data: result.rows[0] });
      return true;
    }

    return false;
  } catch (err) {
    console.error("[domain] error:", err);
    sendJson(res, 400, {
      error: "Bad Request",
      detail: err instanceof Error ? err.message : String(err),
    });
    return true;
  }
}
