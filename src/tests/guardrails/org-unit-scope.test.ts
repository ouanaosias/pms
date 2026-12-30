import assert from "node:assert/strict";

class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export interface AuthUser {
  id: string;
  email: string;
  org_unit_id: string;
  country_code: string;
  roles: string[];
}

export function resolveRequestOrgUnitId(
  user: AuthUser,
  requestedOrgUnitId?: string,
): string {
  if (requestedOrgUnitId && requestedOrgUnitId !== user.org_unit_id) {
    throw new HttpError(
      403,
      "FORBIDDEN_ORG_UNIT",
      "Acesso negado fora da unidade organizacional ativa.",
    );
  }
  return requestedOrgUnitId ?? user.org_unit_id;
}

const user: AuthUser = {
  id: "u-1",
  email: "ops@example.mz",
  org_unit_id: "org-mz-1",
  country_code: "MZ",
  roles: ["analyst"],
};

// 1. Sem org_unit_id pedido -> usa a unidade ativa
assert.equal(resolveRequestOrgUnitId(user), "org-mz-1");

// 2. Igual à unidade ativa -> permitido
assert.equal(resolveRequestOrgUnitId(user, "org-mz-1"), "org-mz-1");

// 3. Outra unidade (mesmo país MZ) -> 403 FORBIDDEN_ORG_UNIT
assert.throws(
  () => resolveRequestOrgUnitId(user, "org-mz-2"),
  (err: unknown) => err instanceof HttpError && err.statusCode === 403 && err.code === "FORBIDDEN_ORG_UNIT",
);

console.log("[test:org-unit-scope] OK");
