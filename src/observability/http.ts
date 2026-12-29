import type http from "node:http";
import { logJson, requestContextStorage, resolveRequestId } from "./context.js";
import { getDependencyMetricsLines } from "./deps.js";
import { startSpan } from "./otel.js";

const DURATION_BUCKETS_MS = [10, 25, 50, 100, 250, 500, 1000, 2500];

const httpRequestsTotal = new Map<string, number>();
const guardrailDenialsTotal = new Map<string, number>();
const authLoginFailuresTotal = new Map<string, number>();
const labDraftBlocksTotal = new Map<string, number>();
const durationBuckets = new Map<number, number>(DURATION_BUCKETS_MS.map((b) => [b, 0]));
let durationInf = 0;
let durationSum = 0;
let durationCount = 0;

export function recordAuthLoginFailure(
  reason: "missing_fields" | "invalid_credentials" | "inactive_or_missing",
) {
  authLoginFailuresTotal.set(reason, (authLoginFailuresTotal.get(reason) ?? 0) + 1);
}

export function recordLabDraftBlock(reason: "forbidden" | "constraint_violation") {
  labDraftBlocksTotal.set(reason, (labDraftBlocksTotal.get(reason) ?? 0) + 1);
}

function normalizeRoute(pathname: string): string {
  return pathname
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ":id")
    .replace(/^(\/api\/v1\/files\/).+$/, "$1:key");
}

function recordHttpMetrics(method: string, route: string, statusCode: number, durationMs: number) {
  const key = `${method}|${route}|${statusCode}`;
  httpRequestsTotal.set(key, (httpRequestsTotal.get(key) ?? 0) + 1);

  if (statusCode === 401 || statusCode === 403) {
    const gKey = `${route}|${statusCode}`;
    guardrailDenialsTotal.set(gKey, (guardrailDenialsTotal.get(gKey) ?? 0) + 1);
  }

  for (const bound of DURATION_BUCKETS_MS) {
    if (durationMs <= bound) {
      durationBuckets.set(bound, (durationBuckets.get(bound) ?? 0) + 1);
    }
  }
  durationInf += 1;
  durationSum += durationMs;
  durationCount += 1;
}

export function renderPrometheusMetrics(): string {
  const lines: string[] = [
    "# HELP http_requests_total Total de requisições HTTP.",
    "# TYPE http_requests_total counter",
  ];

  for (const [key, value] of httpRequestsTotal.entries()) {
    const [method, route, status] = key.split("|");
    lines.push(
      `http_requests_total{method="${method}",route="${route}",status_code="${status}"} ${value}`,
    );
  }

  lines.push(
    "# HELP http_request_duration_ms Duração das requisições HTTP em milissegundos.",
    "# TYPE http_request_duration_ms histogram",
  );
  for (const bound of DURATION_BUCKETS_MS) {
    lines.push(`http_request_duration_ms_bucket{le="${bound}"} ${durationBuckets.get(bound) ?? 0}`);
  }
  lines.push(`http_request_duration_ms_bucket{le="+Inf"} ${durationInf}`);
  lines.push(`http_request_duration_ms_sum ${Math.round(durationSum * 100) / 100}`);
  lines.push(`http_request_duration_ms_count ${durationCount}`);

  lines.push(
    "# HELP guardrail_denials_total Total de negações de autenticação/autorização (401/403).",
    "# TYPE guardrail_denials_total counter",
  );
  for (const [key, value] of guardrailDenialsTotal.entries()) {
    const [route, status] = key.split("|");
    lines.push(`guardrail_denials_total{route="${route}",status_code="${status}"} ${value}`);
  }

  lines.push(
    "# HELP auth_login_failures_total Total de falhas em POST /auth/login.",
    "# TYPE auth_login_failures_total counter",
  );
  for (const [reason, value] of authLoginFailuresTotal.entries()) {
    lines.push(`auth_login_failures_total{reason="${reason}"} ${value}`);
  }

  lines.push(
    "# HELP lab_draft_blocks_total Total de bloqueios em operações de lab_draft.",
    "# TYPE lab_draft_blocks_total counter",
  );
  for (const [reason, value] of labDraftBlocksTotal.entries()) {
    lines.push(`lab_draft_blocks_total{reason="${reason}"} ${value}`);
  }

  lines.push(...getDependencyMetricsLines());
  return `${lines.join("\n")}\n`;
}

export function withObservability(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>,
) {
  return (req: http.IncomingMessage, res: http.ServerResponse) => {
    const requestId = resolveRequestId(req.headers["x-request-id"]);
    res.setHeader("x-request-id", requestId);

    const start = performance.now();
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const route = normalizeRoute(url.pathname);
    const method = req.method ?? "UNKNOWN";

    requestContextStorage.run({ request_id: requestId }, () => {
      const span = startSpan("http.server", {
        "http.method": method,
        "http.route": route,
      });
      res.once("finish", () => {
        const durationMs = Math.round((performance.now() - start) * 100) / 100;
        const statusCode = res.statusCode;
        recordHttpMetrics(method, route, statusCode, durationMs);
        span.end({ statusCode, durationMs });
        logJson(statusCode >= 500 ? "error" : statusCode === 401 || statusCode === 403 ? "warn" : "info", "http_request_completed", {
          method,
          route,
          status_code: statusCode,
          duration_ms: durationMs,
        });
      });

      void handler(req, res).catch((err) => {
        logJson("error", "unhandled_http_error", {
          method,
          route,
          error: err instanceof Error ? err.message : String(err),
        });
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        }
        res.end(JSON.stringify({ error: "Internal Server Error" }));
      });
    });
  };
}
