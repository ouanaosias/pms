import crypto from "node:crypto";
import { getRequestContext, logJson } from "./context.js";

const otlpEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim() || "";
const sampleRate = Math.min(1, Math.max(0, Number(process.env.OTEL_SAMPLE_RATE ?? 0.1)));
const slowThresholdMs = Number(process.env.OBS_SLOW_DEP_MS ?? 250);
const serviceName = process.env.OTEL_SERVICE_NAME ?? "p2027-pms";

let initialized = false;

export function initOtel(): { enabled: boolean; sampleRate: number } {
  if (!initialized) {
    initialized = true;
    if (otlpEndpoint) {
      logJson("info", "otel_initialized", {
        service_name: serviceName,
        endpoint: otlpEndpoint,
        sample_rate: sampleRate,
        slow_threshold_ms: slowThresholdMs,
      });
    }
  }
  return { enabled: Boolean(otlpEndpoint), sampleRate };
}

export type SpanFinishOptions = {
  statusCode?: number;
  error?: string;
  durationMs: number;
  attributes?: Record<string, string | number | boolean | undefined>;
};

export type LightweightSpan = {
  traceId: string;
  spanId: string;
  end: (opts: SpanFinishOptions) => void;
};

function shouldExport(opts: SpanFinishOptions, headSampled: boolean): boolean {
  if (!otlpEndpoint) return false;
  if (opts.error) return true;
  if (typeof opts.statusCode === "number" && opts.statusCode >= 500) return true;
  if (opts.durationMs >= slowThresholdMs) return true;
  return headSampled;
}

export function startSpan(
  name: string,
  baseAttributes: Record<string, string | number | boolean | undefined> = {},
): LightweightSpan {
  const ctx = getRequestContext();
  const traceId = crypto.randomBytes(16).toString("hex");
  const spanId = crypto.randomBytes(8).toString("hex");
  const startTimeUnixNano = String(BigInt(Date.now()) * 1_000_000n);
  const headSampled = otlpEndpoint ? Math.random() < sampleRate : false;

  return {
    traceId,
    spanId,
    end(opts: SpanFinishOptions) {
      if (!shouldExport(opts, headSampled)) {
        return;
      }
      const attrs = {
        "service.name": serviceName,
        ...(ctx?.request_id ? { "request.id": ctx.request_id } : {}),
        ...(ctx?.user_id ? { "user.id": ctx.user_id } : {}),
        ...baseAttributes,
        ...(opts.attributes ?? {}),
        ...(opts.statusCode !== undefined ? { "http.status_code": opts.statusCode } : {}),
        ...(opts.error ? { "error.message": opts.error } : {}),
        "span.duration_ms": opts.durationMs,
      };

      const endTimeUnixNano = String(BigInt(Date.now()) * 1_000_000n);
      void fetch(`${otlpEndpoint.replace(/\/$/, "")}/v1/traces`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          resourceSpans: [
            {
              resource: {
                attributes: [{ key: "service.name", value: { stringValue: serviceName } }],
              },
              scopeSpans: [
                {
                  scope: { name: "p2027-pms.otel-lite" },
                  spans: [
                    {
                      traceId,
                      spanId,
                      name,
                      startTimeUnixNano,
                      endTimeUnixNano,
                      attributes: Object.entries(attrs)
                        .filter(([, v]) => v !== undefined)
                        .map(([key, v]) => ({
                          key,
                          value: { stringValue: String(v) },
                        })),
                    },
                  ],
                },
              ],
            },
          ],
        }),
      }).catch(() => undefined);
    },
  };
}
