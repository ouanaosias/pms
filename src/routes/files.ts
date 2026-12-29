import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import type http from "node:http";
import { getAuthUser, hasPermission } from "../auth.js";
import { s3Client } from "../clients.js";
import { config } from "../config.js";
import { getRequestContext } from "../observability/context.js";
import { traceDependency } from "../observability/deps.js";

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

export async function handleFilesRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
): Promise<boolean> {
  if (!url.pathname.startsWith("/api/v1/files")) {
    return false;
  }

  const user = await getAuthUser(req);
  if (!user) {
    sendJson(res, 401, { error: "Unauthorized", detail: "Header x-user-id válido é obrigatório." });
    return true;
  }

  try {
    if (req.method === "POST" && url.pathname === "/api/v1/files") {
      const canWrite =
        (await hasPermission(user.id, "lab_draft:write")) ||
        (await hasPermission(user.id, "portfolio:write"));
      if (!canWrite) {
        sendJson(res, 403, { error: "Forbidden" });
        return true;
      }

      const body = await readJsonBody(req);
      const key = String(body.key ?? "").trim();
      const content = String(body.content ?? "");
      const contentType = String(body.contentType ?? "text/plain; charset=utf-8");

      if (!key) {
        sendJson(res, 400, { error: "Bad Request", detail: "Campo 'key' é obrigatório." });
        return true;
      }

      const requestId = getRequestContext()?.request_id;
      await traceDependency("s3", "put_object", () =>
        s3Client.send(
          new PutObjectCommand({
            Bucket: config.s3.bucket,
            Key: key,
            Body: Buffer.from(content, "utf8"),
            ContentType: contentType,
            ...(requestId ? { Metadata: { "x-request-id": requestId } } : {}),
          }),
        ),
      );

      sendJson(res, 201, {
        bucket: config.s3.bucket,
        key,
        uploadedBy: user.id,
      });
      return true;
    }

    const fileMatch = url.pathname.match(/^\/api\/v1\/files\/(.+)$/);
    if (req.method === "GET" && fileMatch) {
      if (!(await hasPermission(user.id, "portfolio:read"))) {
        sendJson(res, 403, { error: "Forbidden" });
        return true;
      }

      const key = decodeURIComponent(fileMatch[1]);
      const obj = await traceDependency("s3", "get_object", () =>
        s3Client.send(
          new GetObjectCommand({
            Bucket: config.s3.bucket,
            Key: key,
          }),
        ),
      );

      const content = await obj.Body?.transformToString("utf8");
      res.writeHead(200, {
        "Content-Type": obj.ContentType ?? "application/octet-stream",
      });
      res.end(content ?? "");
      return true;
    }

    return false;
  } catch (err) {
    console.error("[files] error:", err);
    sendJson(res, 400, {
      error: "Storage Error",
      detail: err instanceof Error ? err.message : String(err),
    });
    return true;
  }
}
