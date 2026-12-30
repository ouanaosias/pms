import crypto from "node:crypto";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";

export interface PublicCatalogDeps {
  queryPublic: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>;
  cacheGet?: (key: string) => Promise<string | null>;
  cacheSet?: (key: string, value: string, ttlSeconds: number) => Promise<void>;
  getObjectStream?: (bucket: string, key: string) => Promise<{
    stream: NodeJS.ReadableStream;
    contentType?: string;
    contentLength?: number;
  }>;
  publicBucket?: string;
  maxDownloadBytes?: number;
  listRateLimitPerMin?: number;
  downloadRateLimitPerMin?: number;
}

const VALID_ORG_UNITS = new Set(["ORG_MZ", "ORG_US"]);
const ALLOWED_MIME = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/zip",
]);

function sendJson(res: ServerResponse, status: number, body: unknown, extraHeaders?: Record<string, string>) {
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
  }
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

function getRequestId(req: IncomingMessage, res: ServerResponse): string {
  const raw = req.headers["x-request-id"];
  const incoming = Array.isArray(raw) ? raw[0] : raw;
  const reqId = incoming && /^[A-Za-z0-9._-]{1,128}$/.test(incoming) ? incoming : crypto.randomUUID();
  res.setHeader("x-request-id", reqId);
  return reqId;
}

function createMemoryLimiter(limitPerMin: number) {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return (ip: string): boolean => {
    const now = Date.now();
    const entry = buckets.get(ip);
    if (!entry || now >= entry.resetAt) {
      buckets.set(ip, { count: 1, resetAt: now + 60_000 });
      return true;
    }
    if (entry.count >= limitPerMin) return false;
    entry.count += 1;
    return true;
  };
}

function sanitizeFilename(raw: string): string {
  return path.basename(raw).replace(/[^A-Za-z0-9._-]/g, "_") || "download.bin";
}

export function createPublicCatalogHandler(deps: PublicCatalogDeps) {
  const maxBytes = deps.maxDownloadBytes ?? 25 * 1024 * 1024;
  const publicBucket = deps.publicBucket ?? process.env.MINIO_PUBLIC_BUCKET ?? "p2027-pms-public";
  const allowList = createMemoryLimiter(deps.listRateLimitPerMin ?? 120);
  const allowDownload = createMemoryLimiter(deps.downloadRateLimitPerMin ?? 20);

  return async function handlePublicCatalogRoute(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL
  ): Promise<boolean> {
    if (req.method !== "GET") return false;
    if (!url.pathname.startsWith("/public/catalog")) return false;

    const reqId = getRequestId(req, res);
    const ip = req.socket.remoteAddress || "unknown";
    const orgRaw = url.searchParams.get("org_unit");
    const orgUnitParam = orgRaw ? orgRaw.toUpperCase() : undefined;

    if (orgUnitParam && !VALID_ORG_UNITS.has(orgUnitParam)) {
      sendJson(res, 400, { error: "invalid_org_unit", request_id: reqId });
      return true;
    }

    if (url.pathname === "/public/catalog") {
      if (!allowList(ip)) {
        sendJson(res, 429, { error: "rate_limit_exceeded", request_id: reqId });
        return true;
      }
      const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 20) || 20, 1), 100);
      const offset = Math.max(Number(url.searchParams.get("offset") ?? 0) || 0, 0);
      const category = (url.searchParams.get("category") ?? "").trim();
      const itemType = (url.searchParams.get("item_type") ?? "").trim();
      const q = (url.searchParams.get("q") ?? "").trim();

      const cacheKey = `pubcat:${orgUnitParam ?? "ALL"}:${category}:${itemType}:${q}:${limit}:${offset}`;
      if (deps.cacheGet) {
        const cached = await deps.cacheGet(cacheKey).catch(() => null);
        if (cached) {
          res.statusCode = 200;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.setHeader("Cache-Control", "public, max-age=60");
          res.end(cached);
          return true;
        }
      }

      const where: string[] = ["1=1"];
      const params: unknown[] = [];
      if (orgUnitParam) {
        params.push(orgUnitParam);
        where.push(`org_unit_code = $${params.length}`);
      }
      if (category) {
        params.push(category);
        where.push(`category = $${params.length}`);
      }
      if (itemType) {
        params.push(itemType);
        where.push(`item_type = $${params.length}`);
      }
      if (q) {
        params.push(`%${q}%`);
        where.push(`(title ILIKE $${params.length} OR summary ILIKE $${params.length})`);
      }
      params.push(limit, offset);

      const sql = `
        SELECT id, slug, org_unit_code, title, summary, category, portfolio_code, country_code, currency_code, item_type, mime_type, file_size_bytes, published_at
        FROM public_catalog.v_public_catalog_items
        WHERE ${where.join(" AND ")}
        ORDER BY published_at DESC, slug ASC
        LIMIT $${params.length - 1} OFFSET $${params.length}
      `;

      const result = await deps.queryPublic(sql, params);
      const payload = JSON.stringify({ items: result.rows, limit, offset, request_id: reqId });
      if (deps.cacheSet) {
        await deps.cacheSet(cacheKey, payload, 120).catch(() => undefined);
      }
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "public, max-age=60");
      res.end(payload);
      return true;
    }

    const parts = url.pathname.replace(/^\/public\/catalog\/?/, "").split("/").filter(Boolean);
    if (parts.length === 1) {
      const slug = parts[0];
      const params: unknown[] = [slug];
      const orgFilter = orgUnitParam ? (params.push(orgUnitParam), " AND org_unit_code = $2") : "";
      const result = await deps.queryPublic(
        `SELECT id, slug, org_unit_code, title, summary, category, portfolio_code, country_code, currency_code, item_type, mime_type, file_size_bytes, published_at
         FROM public_catalog.v_public_catalog_items WHERE slug = $1${orgFilter} LIMIT 1`,
        params
      );
      if (!result.rows.length) {
        sendJson(res, 404, { error: "not_found", request_id: reqId });
        return true;
      }
      sendJson(res, 200, { item: result.rows[0], request_id: reqId }, { "Cache-Control": "public, max-age=60" });
      return true;
    }

    if (parts.length === 2 && parts[1] === "download") {
      if (!allowDownload(ip)) {
        sendJson(res, 429, { error: "download_rate_limit_exceeded", request_id: reqId });
        return true;
      }
      const slug = parts[0];
      const params: unknown[] = [slug];
      const orgFilter = orgUnitParam ? (params.push(orgUnitParam), " AND org_unit_code = $2") : "";
      const result = await deps.queryPublic(
        `SELECT slug, item_type, mime_type, file_size_bytes, storage_key
         FROM public_catalog.v_public_catalog_items WHERE slug = $1${orgFilter} LIMIT 1`,
        params
      );
      const item = result.rows[0];
      if (!item || !["document", "template"].includes(item.item_type) || !item.storage_key) {
        sendJson(res, 404, { error: "not_found", request_id: reqId });
        return true;
      }
      if (!String(item.storage_key).startsWith("catalog/") || !ALLOWED_MIME.has(item.mime_type)) {
        sendJson(res, 404, { error: "not_found", request_id: reqId });
        return true;
      }
      if (Number(item.file_size_bytes ?? 0) > maxBytes) {
        sendJson(res, 413, { error: "payload_too_large", request_id: reqId });
        return true;
      }
      if (req.headers["x-quota-exhausted"] === "1") {
        sendJson(res, 402, { error: "quota_exceeded", request_id: reqId });
        return true;
      }
      if (!deps.getObjectStream) {
        sendJson(res, 501, { error: "storage_proxy_not_configured", request_id: reqId });
        return true;
      }
      const obj = await deps.getObjectStream(publicBucket, item.storage_key);
      const filename = sanitizeFilename(`${item.slug}-${path.basename(item.storage_key)}`);
      res.statusCode = 200;
      res.setHeader("Content-Type", item.mime_type);
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, max-age=60");
      obj.stream.pipe(res);
      return true;
    }

    sendJson(res, 404, { error: "not_found", request_id: reqId });
    return true;
  };
}