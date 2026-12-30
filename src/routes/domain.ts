import type http from "node:http";
import { getAuthUser, hasPermission } from "../auth.js";
import { pgPool } from "../clients.js";
import {
  canTransition,
  checkOptimisticVersion,
  isTerminalStatus,
  persistDraftArtifactWithRollback,
  requiredPermissionForTransition,
  type LabDraftStatus,
} from "../domain/lab-drafts.js";
import { recordLabDraftBlock } from "../observability/http.js";
import {
  createLabDraftSchema,
  createPortfolioSchema,
  formatZodError,
  labDraftListQuerySchema,
  parseQueryParams,
  updatePortfolioSchema,
} from "../validation.js";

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
      const rawBody = await readJsonBody(req);
      const parsed = createPortfolioSchema.safeParse(rawBody);
      if (!parsed.success) {
        sendJson(res, 400, {
          error: "Validation Error",
          details: formatZodError(parsed.error),
        });
        return true;
      }

      const body = parsed.data;
      const countryCode = body.country_code ?? user.country_code;
      if (!(await hasPermission(user.id, "portfolio:write", countryCode))) {
        sendJson(res, 403, { error: "Forbidden", detail: `Sem permissão portfolio:write em ${countryCode}` });
        return true;
      }

      const requestedOrgUnitId =
        typeof (body as { org_unit_id?: unknown }).org_unit_id === "string"
          ? (body as { org_unit_id?: string }).org_unit_id
          : undefined;

      const orgUnitRes = requestedOrgUnitId
        ? await pgPool.query<{ id: string }>("SELECT id FROM org_units WHERE id = $1", [requestedOrgUnitId])
        : await pgPool.query<{ id: string }>(
            "SELECT id FROM org_units WHERE code = $1 LIMIT 1",
            [`ORG_${countryCode}`],
          );

      const orgUnitId = orgUnitRes.rows[0]?.id ?? (user as { org_unit_id?: string }).org_unit_id;
      if (!orgUnitId) {
        sendJson(res, 400, { error: "Validation Error", detail: "org_unit_id inválido ou não encontrado." });
        return true;
      }

      const result = await pgPool.query(
        `INSERT INTO portfolios (
           code, name, country_code, base_currency_code, default_locale,
           owner_id, org_unit_id, status, budget_amount
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING *`,
        [
          body.code,
          body.name,
          countryCode,
          body.base_currency_code,
          body.default_locale,
          user.id,
          orgUnitId,
          body.status,
          body.budget_amount,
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
        const portfolio = result.rows[0];
        if (!portfolio) {
          sendJson(res, 404, { error: "Not Found", detail: "Portfolio nao encontrado." });
          return true;
        }

        const userMeta = user as unknown as { id?: string; roles?: string[]; org_unit_id?: string | null };
        let roles = Array.isArray(userMeta.roles) ? userMeta.roles : [];
        if (roles.length === 0 && userMeta.id) {
          const roleRes = await pgPool.query<{ role_code: string }>(
            `SELECT role_code
             FROM public.user_roles
             WHERE user_id = $1
               AND ($2::uuid IS NULL OR org_unit_id IS NULL OR org_unit_id = $2::uuid)`,
            [userMeta.id, userMeta.org_unit_id ?? null]
          );
          roles = roleRes.rows.map((r) => r.role_code);
        }
        const isAdmin = roles.includes("admin");
        const actorOrgUnitId = userMeta.org_unit_id ?? null;
        const sameOrg = Boolean(actorOrgUnitId && portfolio.org_unit_id === actorOrgUnitId);

        if (!isAdmin && !sameOrg) {
          sendJson(res, 403, {
            error: "Forbidden",
            detail: "Acesso cruzado entre tenants nao permitido.",
          });
          return true;
        }
        if (result.rowCount === 0) {
          sendJson(res, 404, { error: "Not Found" });
          return true;
        }
        sendJson(res, 200, { data: result.rows[0] });
        return true;
      }

      if (req.method === "PATCH") {
        const rawBody = await readJsonBody(req);
        const parsed = updatePortfolioSchema.safeParse(rawBody);
        if (!parsed.success) {
          sendJson(res, 400, {
            error: "Validation Error",
            details: formatZodError(parsed.error),
          });
          return true;
        }
        const body = parsed.data;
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

      const parsed = parseQueryParams(url.searchParams, labDraftListQuerySchema);
      if (!parsed.success) {
        sendJson(res, 400, {
          error: "Validation Error",
          details: formatZodError(parsed.error),
        });
        return true;
      }

      const { page, limit, status, search } = parsed.data;
      const offset = (page - 1) * limit;
      const conditions: string[] = [];
      const params: unknown[] = [];

      if (status) {
        params.push(status);
        conditions.push(`status = $${params.length}`);
      }
      if (search) {
        params.push(`%${search}%`);
        conditions.push(`title ILIKE $${params.length}`);
      }

      const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

      const countResult = await pgPool.query<{ total: string }>(
        `SELECT count(*)::text AS total FROM lab_drafts ${where}`,
        params,
      );
      const total = Number(countResult.rows[0]?.total ?? 0);
      const totalPages = total === 0 ? 0 : Math.ceil(total / limit);

      const dataParams = [...params, limit, offset];
      const result = await pgPool.query(
        `SELECT * FROM lab_drafts
         ${where}
         ORDER BY created_at DESC
         LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`,
        dataParams,
      );
      sendJson(res, 200, {
        data: result.rows,
        meta: { page, limit, total, totalPages },
      });
      return true;
    }

    if (req.method === "POST" && pathname === "/api/v1/lab-drafts") {
      if (!(await hasPermission(user.id, "lab_draft:write"))) {
        sendJson(res, 403, { error: "Forbidden", detail: "Sem permissão lab_draft:write" });
        return true;
      }
      const rawBody = await readJsonBody(req);
      const parsed = createLabDraftSchema.safeParse(rawBody);
      if (!parsed.success) {
        sendJson(res, 400, {
          error: "Validation Error",
          details: formatZodError(parsed.error),
        });
        return true;
      }
      const body = parsed.data;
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
          JSON.stringify(body.payload),
          body.currency_code,
          body.locale_code,
        ],
      );
      sendJson(res, 201, { data: result.rows[0] });
      return true;
    }

    const transitionMatch = pathname.match(/^\/api\/v1\/lab-drafts\/([^/]+)\/transition$/);
    if (req.method === "POST" && transitionMatch) {
      const draftId = transitionMatch[1];
      const body = await readJsonBody(req);
      const targetStatus = String(body.status ?? "") as LabDraftStatus;
      const validStatuses: LabDraftStatus[] = ["draft", "in_review", "approved", "rejected", "promoted"];

      if (!validStatuses.includes(targetStatus)) {
        sendJson(res, 400, {
          error: "Validation Error",
          detail: `status inválido. Permitidos: ${validStatuses.join(", ")}`,
        });
        return true;
      }

      const requiredPerm = requiredPermissionForTransition(targetStatus);
      if (!(await hasPermission(user.id, requiredPerm))) {
        recordLabDraftBlock("forbidden");
        sendJson(res, 403, { error: "Forbidden", detail: `Sem permissão ${requiredPerm}` });
        return true;
      }

      const currentRes = await pgPool.query<{
        id: string;
        status: LabDraftStatus;
        version: number;
      }>("SELECT id, status, version FROM lab_drafts WHERE id = $1", [draftId]);
      const current = currentRes.rows[0];
      if (!current) {
        sendJson(res, 404, { error: "Not Found" });
        return true;
      }

      if (body.expectedVersion !== undefined) {
        const expected = Number(body.expectedVersion);
        if (!Number.isInteger(expected) || expected < 1) {
          sendJson(res, 400, { error: "Validation Error", detail: "expectedVersion deve ser inteiro >= 1." });
          return true;
        }
        if (!checkOptimisticVersion(expected, current.version)) {
          sendJson(res, 409, {
            error: "Conflict",
            detail: `Versão desatualizada: esperada=${expected}, atual=${current.version}`,
            current_version: current.version,
          });
          return true;
        }
      }

      if (isTerminalStatus(current.status) || !canTransition(current.status, targetStatus)) {
        recordLabDraftBlock("constraint_violation");
        sendJson(res, 422, {
          error: "Unprocessable Entity",
          detail: `Transição inválida: ${current.status} -> ${targetStatus}`,
        });
        return true;
      }

      const artifact = body.artifact as
        | { key?: unknown; content?: unknown; contentType?: unknown }
        | undefined;
      const runUpdate = async (storageKey: string | null) => {
        const isApprove = targetStatus === "approved";
        const updated = await pgPool.query(
          `UPDATE lab_drafts
           SET status = $2,
               version = version + 1,
               storage_key = COALESCE($3, storage_key),
               approved_by = CASE WHEN $4 THEN $5 ELSE approved_by END,
               approved_at = CASE WHEN $4 THEN NOW() ELSE approved_at END,
               updated_at = NOW()
           WHERE id = $1 AND version = $6
           RETURNING *`,
          [draftId, targetStatus, storageKey, isApprove, user.id, current.version],
        );
        if (updated.rowCount === 0) {
          return null;
        }
        return updated.rows[0];
      };

      const row =
        artifact && typeof artifact.key === "string" && artifact.key.trim().length > 0
          ? await persistDraftArtifactWithRollback(
              artifact.key.trim(),
              String(artifact.content ?? ""),
              String(artifact.contentType ?? "application/json"),
              () => runUpdate(artifact.key as string),
            )
          : await runUpdate(null);

      if (!row) {
        sendJson(res, 409, { error: "Conflict", detail: "Conflito concorrente ao atualizar draft." });
        return true;
      }
      sendJson(res, 200, { data: row });
      return true;
    }

    const approveMatch = pathname.match(/^\/api\/v1\/lab-drafts\/([^/]+)\/approve$/);
    if (req.method === "POST" && approveMatch) {
      if (!(await hasPermission(user.id, "lab_draft:approve"))) {
        recordLabDraftBlock("forbidden");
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
