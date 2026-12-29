import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";

export type RequestContext = {
  request_id: string;
  user_id?: string;
  tenant_id?: string;
};

export const requestContextStorage = new AsyncLocalStorage<RequestContext>();

const REQUEST_ID_REGEX = /^[A-Za-z0-9._:-]{1,128}$/;

export function resolveRequestId(rawHeader: string | string[] | undefined): string {
  const value = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  const trimmed = value?.trim();
  if (trimmed && REQUEST_ID_REGEX.test(trimmed)) {
    return trimmed;
  }
  return crypto.randomUUID();
}

export function getRequestContext(): RequestContext | undefined {
  return requestContextStorage.getStore();
}

export function setContextActor(actor: { user_id?: string; tenant_id?: string }) {
  const ctx = requestContextStorage.getStore();
  if (!ctx) return;
  if (actor.user_id) ctx.user_id = actor.user_id;
  if (actor.tenant_id) ctx.tenant_id = actor.tenant_id;
}

export function logJson(
  level: "info" | "warn" | "error",
  event: string,
  fields: Record<string, unknown> = {},
) {
  const ctx = requestContextStorage.getStore();
  const entry: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    level,
    event,
    ...(ctx?.request_id ? { request_id: ctx.request_id } : {}),
    ...(ctx?.user_id ? { user_id: ctx.user_id } : {}),
    ...(ctx?.tenant_id ? { tenant_id: ctx.tenant_id } : {}),
    ...fields,
  };
  const line = JSON.stringify(entry);
  if (level === "error") {
    console.error(line);
  } else if (level === "warn") {
    console.warn(line);
  } else {
    console.log(line);
  }
}
