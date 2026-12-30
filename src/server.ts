import http from "node:http";
import { checkHealth, pgPool, redisClient } from "./clients.js";
import { config } from "./config.js";
import { renderPrometheusMetrics, withObservability } from "./observability/http.js";
import { initOtel } from "./observability/otel.js";
import { handleApiRoute } from "./routes/api.js";
import { handleAuthRoute } from "./routes/auth.js";
import { handleDomainRoute } from "./routes/domain.js";
import { handleFilesRoute } from "./routes/files.js";
import { createCatalogAndRegisterHandlers } from "./catalog-wiring.js";

const metricsToken = process.env.OBS_METRICS_TOKEN ?? "";
initOtel();

const { handlePublicCatalogRoute, handleAuthRegisterRoute } = createCatalogAndRegisterHandlers();

const server = http.createServer(
  withObservability(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

    if (req.method === "GET" && url.pathname === "/metrics") {
      if (!metricsToken) {
        res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Forbidden", detail: "OBS_METRICS_TOKEN nÃƒÂ£o configurado." }));
        return;
      }
      const authHeader = req.headers.authorization;
      const bearer = Array.isArray(authHeader) ? authHeader[0] : authHeader;
      const tokenHeader = req.headers["x-metrics-token"];
      const provided =
        (Array.isArray(tokenHeader) ? tokenHeader[0] : tokenHeader) ??
        (bearer?.toLowerCase().startsWith("bearer ") ? bearer.slice(7).trim() : undefined);

      if (provided !== metricsToken) {
        res.writeHead(401, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }

      res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" });
      res.end(renderPrometheusMetrics());
      return;
    }

    if (req.method === "GET" && url.pathname === "/health") {
    const result = await checkHealth();
    const statusCode = result.ok ? 200 : 503;

    res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
    res.end(
      JSON.stringify({
        status: result.ok ? "ok" : "error",
        timestamp: new Date().toISOString(),
        services: result.services,
      }),
    );
    return;
  }

  if (await handlePublicCatalogRoute(req, res, url)) {
    return;
  }
  if (await handleAuthRegisterRoute(req, res, url)) {
    return;
  }

  if (await handleAuthRoute(req, res, url)) {
    return;
  }

  if (await handleApiRoute(req, res, url)) {
    return;
  }

  if (await handleDomainRoute(req, res, url)) {
    return;
  }

  if (await handleFilesRoute(req, res, url)) {
    return;
  }

    res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Not Found" }));
  }),
);

server.listen(config.port, config.host, () => {
  console.log(`[p2027-pms] Listening on http://${config.host}:${config.port}`);
  console.log(`[p2027-pms] Healthcheck: http://${config.host}:${config.port}/health`);
});

async function shutdown(signal: string) {
  console.log(`[p2027-pms] Received ${signal}, shutting down...`);
  server.close();
  if (redisClient.isOpen) {
    await redisClient.quit().catch(() => undefined);
  }
  await pgPool.end().catch(() => undefined);
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
