import { logJson } from "./context.js";
import { startSpan } from "./otel.js";

export type DependencyKind = "postgres" | "redis" | "s3";

const dependencyCallsTotal = new Map<string, number>();

const SLOW_THRESHOLD_MS = Number(process.env.OBS_SLOW_DEP_MS ?? 250);

function incCounter(dep: DependencyKind, operation: string, status: "ok" | "error") {
  const key = `${dep}|${operation}|${status}`;
  dependencyCallsTotal.set(key, (dependencyCallsTotal.get(key) ?? 0) + 1);
}

export async function traceDependency<T>(
  dependency: DependencyKind,
  operation: string,
  fn: () => Promise<T>,
): Promise<T> {
  const start = performance.now();
  const spanName = dependency === "postgres" ? "pg" : dependency;
  const span = startSpan(spanName, {
    "db.system": dependency,
    "db.operation": operation,
  });
  try {
    const result = await fn();
    const durationMs = Math.round((performance.now() - start) * 100) / 100;
    incCounter(dependency, operation, "ok");
    span.end({ durationMs });

    if (durationMs >= SLOW_THRESHOLD_MS) {
      logJson("warn", "dependency_slow", {
        dependency,
        operation,
        duration_ms: durationMs,
      });
    }
    return result;
  } catch (err) {
    const durationMs = Math.round((performance.now() - start) * 100) / 100;
    const message = err instanceof Error ? err.message : String(err);
    incCounter(dependency, operation, "error");
    span.end({ durationMs, error: message });
    logJson("error", "dependency_error", {
      dependency,
      operation,
      duration_ms: durationMs,
      error: message,
    });
    throw err;
  }
}

export function getDependencyMetricsLines(): string[] {
  const lines: string[] = [
    "# HELP dependency_calls_total Total de chamadas a dependências externas.",
    "# TYPE dependency_calls_total counter",
  ];
  for (const [key, value] of dependencyCallsTotal.entries()) {
    const [dependency, operation, status] = key.split("|");
    lines.push(
      `dependency_calls_total{dependency="${dependency}",operation="${operation}",status="${status}"} ${value}`,
    );
  }
  return lines;
}
