import crypto from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

export interface BillingDeps {
  pgPool: {
    query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  };
  redis?: {
    get: (key: string) => Promise<string | null>;
    set: (key: string, value: string, mode?: string, ttlSeconds?: number) => Promise<unknown>;
    del: (...keys: string[]) => Promise<unknown>;
  };
  verifyJwt: (req: IncomingMessage) => Promise<{ userId: string; orgUnitCode: string } | null>;
  webhookSecret: string;
  graceDays?: number;
}

function sendJson(res: ServerResponse, status: number, body: unknown, requestId: string): void {
  res.setHeader("x-request-id", requestId);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

function readRawBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function verifyHmacSignature(rawBody: Buffer, signatureHeader: string | undefined, secret: string): boolean {
  if (!signatureHeader || !secret) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  const clean = signatureHeader.replace(/^sha256=/i, "").trim();
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(clean, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function createBillingHandler(deps: BillingDeps) {
  return async function handleBillingRoute(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL
  ): Promise<boolean> {
    if (!url.pathname.startsWith("/billing/")) return false;
    const requestId = String(req.headers["x-request-id"] ?? crypto.randomUUID());

    if (req.method === "GET" && url.pathname === "/billing/entitlements") {
      const auth = await deps.verifyJwt(req);
      if (!auth) {
        sendJson(res, 401, { error: "Unauthorized" }, requestId);
        return true;
      }

      const orgUnit = (url.searchParams.get("org_unit") ?? auth.orgUnitCode).toUpperCase();
      if (!["ORG_MZ", "ORG_US"].includes(orgUnit)) {
        sendJson(res, 400, { error: "Invalid org_unit" }, requestId);
        return true;
      }

      const slug = (url.searchParams.get("slug") ?? "").trim();
      const parentSlug = slug.includes("--") ? slug.split("--")[0] : null;
      const cacheKey = `billing:entitlements:${orgUnit}:${auth.userId}:${slug || "*"}`;

      if (deps.redis) {
        const cached = await deps.redis.get(cacheKey).catch(() => null);
        if (cached) {
          sendJson(res, 200, JSON.parse(cached), requestId);
          return true;
        }
      }

      if (slug) {
        const lic = await deps.pgPool.query(
          `SELECT item_slug, granted_at FROM billing.item_licenses
           WHERE org_unit_code = $1 AND user_id = $2 AND item_slug = $3 AND status = 'active' LIMIT 1`,
          [orgUnit, auth.userId, slug]
        );
        if (lic.rows.length > 0) {
          const payload = { allowed: true, source: "item_license", org_unit_code: orgUnit, slug };
          await deps.redis?.set(cacheKey, JSON.stringify(payload), "EX", 120).catch(() => undefined);
          sendJson(res, 200, payload, requestId);
          return true;
        }
      }

      const sub = await deps.pgPool.query(
        `SELECT s.id, s.status, s.target_slug, p.quota_limit
         FROM billing.subscriptions s
         JOIN billing.plans p ON p.id = s.plan_id
         WHERE s.org_unit_code = $1
           AND (s.user_id = $2 OR s.user_id IS NULL)
           AND (
             s.status = 'active'
             OR (s.status = 'past_due' AND s.grace_period_until IS NOT NULL AND s.grace_period_until > now())
           )
           AND (
             s.target_slug IS NULL
             OR ($3 <> '' AND s.target_slug = $3)
             OR ($4::text IS NOT NULL AND s.target_slug = $4::text)
           )
         ORDER BY CASE WHEN s.user_id = $2 THEN 0 ELSE 1 END, s.updated_at DESC
         LIMIT 1`,
        [orgUnit, auth.userId, slug, parentSlug]
      );

      if (sub.rows.length > 0) {
        const payload = {
          allowed: true,
          source: "subscription",
          subscription_status: sub.rows[0].status,
          org_unit_code: orgUnit,
          slug: slug || null,
        };
        await deps.redis?.set(cacheKey, JSON.stringify(payload), "EX", 120).catch(() => undefined);
        sendJson(res, 200, payload, requestId);
        return true;
      }

      const periodKey = new Date().toISOString().slice(0, 7);
      const quotaRes = await deps.pgPool.query(
        `INSERT INTO billing.quota_usage (org_unit_code, user_id, period_key, consumed)
         VALUES ($1, $2, $3, 1)
         ON CONFLICT (org_unit_code, user_id, period_key)
         DO UPDATE SET consumed = billing.quota_usage.consumed + 1, updated_at = now()
         WHERE billing.quota_usage.consumed < 10
         RETURNING consumed`,
        [orgUnit, auth.userId, periodKey]
      );

      if (quotaRes.rows.length > 0) {
        const payload = {
          allowed: true,
          source: "freemium_quota",
          org_unit_code: orgUnit,
          period_key: periodKey,
          consumed: quotaRes.rows[0].consumed,
        };
        sendJson(res, 200, payload, requestId);
        return true;
      }

      sendJson(res, 402, { error: "Payment Required", detail: "Quota esgotada ou sem plano ativo." }, requestId);
      return true;
    }

    if (req.method === "POST" && url.pathname === "/billing/webhooks") {
      const rawBody = await readRawBody(req);
      const sig = String(req.headers["x-billing-signature"] ?? "");
      if (!verifyHmacSignature(rawBody, sig, deps.webhookSecret)) {
        sendJson(res, 401, { error: "Invalid signature" }, requestId);
        return true;
      }

      let event: {
        provider?: string;
        event_id?: string;
        type?: string;
        org_unit_code?: string;
        user_id?: string;
        slug?: string;
        tx_id?: string;
        subscription_id?: string;
      };
      try {
        event = JSON.parse(rawBody.toString("utf8"));
      } catch {
        sendJson(res, 400, { error: "Invalid JSON" }, requestId);
        return true;
      }

      const provider = (event.provider ?? "default").trim();
      const eventId = (event.event_id ?? "").trim();
      const eventType = (event.type ?? "").trim();
      if (!eventId || !eventType) {
        sendJson(res, 400, { error: "Missing event_id or type" }, requestId);
        return true;
      }

      const inserted = await deps.pgPool.query(
        `INSERT INTO billing.webhook_events (provider, event_id, event_type, payload)
         VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (provider, event_id) DO NOTHING
         RETURNING id`,
        [provider, eventId, eventType, JSON.stringify(event)]
      );

      if (inserted.rows.length === 0) {
        sendJson(res, 409, { status: "duplicate", event_id: eventId }, requestId);
        return true;
      }

      const orgUnit = (event.org_unit_code ?? "ORG_MZ").toUpperCase();
      const graceDays = deps.graceDays ?? 7;

      if (eventType === "invoice.past_due" && event.subscription_id) {
        await deps.pgPool.query(
          `UPDATE billing.subscriptions
           SET status = 'past_due',
               grace_period_until = now() + ($1::text || ' days')::interval,
               updated_at = now()
           WHERE id = $2 AND org_unit_code = $3`,
          [graceDays, event.subscription_id, orgUnit]
        );
      } else if (eventType === "charge.refunded" || eventType === "charge.dispute.created") {
        if (event.tx_id) {
          await deps.pgPool.query(
            `UPDATE billing.item_licenses
             SET status = 'refunded', revoked_at = now()
             WHERE tx_id = $1 AND org_unit_code = $2`,
            [event.tx_id, orgUnit]
          );
        }
        if (event.subscription_id) {
          await deps.pgPool.query(
            `UPDATE billing.subscriptions
             SET status = 'refunded', updated_at = now()
             WHERE id = $1 AND org_unit_code = $2`,
            [event.subscription_id, orgUnit]
          );
        }
      }

      if (deps.redis && event.user_id) {
        const key = `billing:entitlements:${orgUnit}:${event.user_id}:${event.slug || "*"}`;
        await deps.redis.del(key).catch(() => undefined);
      }

      sendJson(res, 200, { status: "processed", event_id: eventId }, requestId);
      return true;
    }

    return false;
  };
}