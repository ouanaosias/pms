import type http from "node:http";
import bcrypt from "bcryptjs";
import jwt, { type SignOptions } from "jsonwebtoken";
import { pgPool } from "../clients.js";
import { config } from "../config.js";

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

type DbUserRow = {
  id: string;
  email: string;
  full_name: string;
  country_code: string;
  preferred_locale: string;
  is_active: boolean;
  password_hash: string | null;
};

export async function handleAuthRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
): Promise<boolean> {
  if (req.method !== "POST" || url.pathname !== "/auth/login") {
    return false;
  }

  try {
    const body = await readJsonBody(req);
    const email = String(body.email ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");

    if (!email || !password) {
      sendJson(res, 400, { error: "Bad Request", detail: "email e password são obrigatórios." });
      return true;
    }

    const result = await pgPool.query<DbUserRow>(
      `SELECT id, email, full_name, country_code, preferred_locale, is_active, password_hash
       FROM users
       WHERE email = $1`,
      [email],
    );

    const user = result.rows[0];
    if (!user || !user.is_active || !user.password_hash) {
      sendJson(res, 401, { error: "Unauthorized", detail: "Credenciais inválidas." });
      return true;
    }

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      sendJson(res, 401, { error: "Unauthorized", detail: "Credenciais inválidas." });
      return true;
    }

    const payload = {
      sub: user.id,
      email: user.email,
      country_code: user.country_code,
      preferred_locale: user.preferred_locale,
    };

    const signOptions: SignOptions = {
      expiresIn: config.jwt.expiresIn as SignOptions["expiresIn"],
    };
    const token = jwt.sign(payload, config.jwt.secret, signOptions);

    sendJson(res, 200, {
      token,
      user: {
        sub: user.id,
        email: user.email,
        country_code: user.country_code,
        preferred_locale: user.preferred_locale,
      },
    });
    return true;
  } catch (err) {
    console.error("[auth] error:", err);
    sendJson(res, 400, {
      error: "Bad Request",
      detail: err instanceof Error ? err.message : String(err),
    });
    return true;
  }
}
