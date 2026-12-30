import crypto from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

export interface AuthRegisterDeps {
  findUserByEmail: (email: string) => Promise<{ id: string } | null>;
  createExternalUser: (input: {
    email: string;
    name: string;
    orgUnitCode: "ORG_MZ" | "ORG_US";
    passwordHash: string;
    role: "external_explorer";
  }) => Promise<{ id: string; orgUnitCode: string; role: string }>;
  hashPassword: (password: string) => Promise<string>;
}

const VALID_ORG_UNITS = new Set(["ORG_MZ", "ORG_US"]);
const ALLOWED_RETURN_PREFIXES = ["/public/catalog", "/catalog"];

export function isSafeReturnTo(returnTo: unknown): string | undefined {
  if (typeof returnTo !== "string") return undefined;
  if (!returnTo.startsWith("/") || returnTo.startsWith("//")) return undefined;
  return ALLOWED_RETURN_PREFIXES.some((p) => returnTo.startsWith(p)) ? returnTo : undefined;
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

export function createAuthRegisterHandler(deps: AuthRegisterDeps) {
  return async function handleAuthRegisterRoute(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL
  ): Promise<boolean> {
    if (req.method !== "POST" || url.pathname !== "/auth/register") return false;

    const rawId = req.headers["x-request-id"];
    const incoming = Array.isArray(rawId) ? rawId[0] : rawId;
    const reqId = incoming && /^[A-Za-z0-9._-]{1,128}$/.test(incoming) ? incoming : crypto.randomUUID();
    res.setHeader("x-request-id", reqId);
    res.setHeader("Content-Type", "application/json; charset=utf-8");

    let body: Record<string, unknown>;
    try {
      body = await readJsonBody(req);
    } catch {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: "invalid_json", request_id: reqId }));
      return true;
    }

    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";
    const orgUnitRaw = typeof body.org_unit === "string" ? body.org_unit.toUpperCase() : "";

    if (!email || !password || password.length < 10 || !VALID_ORG_UNITS.has(orgUnitRaw)) {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: "invalid_registration_payload", request_id: reqId }));
      return true;
    }

    if (await deps.findUserByEmail(email)) {
      res.statusCode = 409;
      res.end(JSON.stringify({ error: "registration_conflict", request_id: reqId }));
      return true;
    }

    const passwordHash = await deps.hashPassword(password);
    const created = await deps.createExternalUser({
      email,
      name: name || email.split("@")[0],
      orgUnitCode: orgUnitRaw as "ORG_MZ" | "ORG_US",
      passwordHash,
      role: "external_explorer",
    });

    res.statusCode = 201;
    res.end(
      JSON.stringify({
        id: created.id,
        org_unit: created.orgUnitCode,
        role: created.role,
        return_to: isSafeReturnTo(body.return_to),
        request_id: reqId,
      })
    );
    return true;
  };
}