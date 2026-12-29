import assert from "node:assert/strict";

const BASE_URL = process.env.API_BASE_URL ?? "http://127.0.0.1:3000";
const SANDBOX_PASSWORD = process.env.SANDBOX_PASSWORD ?? "changeme_sandbox_only";

async function login(email: string, password: string): Promise<string> {
  const res = await fetch(`${BASE_URL}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200, `Login falhou para ${email}`);
  const body = (await res.json()) as {
    token: string;
    user: { sub: string; email: string; country_code: string; preferred_locale: string };
  };
  assert.ok(body.token, "Token JWT deve estar presente na resposta de login");
  assert.equal(body.user.email, email.toLowerCase());
  return body.token;
}

// 1. Healthcheck + eco de x-request-id
{
  const reqId = "e2e-req-id-001";
  const res = await fetch(`${BASE_URL}/health`, {
    headers: { "x-request-id": reqId },
  });
  assert.equal(res.status, 200, "/health deve responder 200");
  assert.equal(res.headers.get("x-request-id"), reqId, "x-request-id deve ser ecoado na resposta");
  const body = (await res.json()) as { status: string };
  assert.equal(body.status, "ok");
}

// 2. Autenticação JWT: 401 sem token e com token inválido
{
  const noAuth = await fetch(`${BASE_URL}/api/v1/lab-drafts`);
  assert.equal(noAuth.status, 401, "Rota protegida deve responder 401 sem token");

  const badAuth = await fetch(`${BASE_URL}/api/v1/lab-drafts`, {
    headers: { Authorization: "Bearer token_invalido" },
  });
  assert.equal(badAuth.status, 401, "Rota protegida deve responder 401 com token inválido");
}

const adminToken = await login("ADMIN@P2027.LOCAL", SANDBOX_PASSWORD);
const analystToken = await login("analyst@p2027.local", SANDBOX_PASSWORD);

const hAdmin = {
  Authorization: `Bearer ${adminToken}`,
  "Content-Type": "application/json",
};
const hAnalyst = {
  Authorization: `Bearer ${analystToken}`,
  "Content-Type": "application/json",
};

// 3. Filtro country_code, paginação e validação Zod em GET /api/v1/portfolios
{
  const res = await fetch(`${BASE_URL}/api/v1/portfolios?country_code=MZ&page=1&limit=1`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    data: Array<{ country_code: string }>;
    meta: { page: number; limit: number; total: number; totalPages: number };
  };
  assert.ok(body.data.length >= 1, "Esperado pelo menos 1 portfólio em MZ");
  assert.ok(body.data.every((p) => p.country_code === "MZ"), "Todos os resultados devem ser de MZ");
  assert.equal(body.meta.page, 1);
  assert.equal(body.meta.limit, 1);
  assert.ok(body.meta.total >= 1);
  assert.ok(body.meta.totalPages >= 1);

  const invalidLimit = await fetch(`${BASE_URL}/api/v1/portfolios?limit=0`);
  assert.equal(invalidLimit.status, 400, "limit=0 deve responder 400");

  const invalidCountry = await fetch(`${BASE_URL}/api/v1/portfolios?country_code=MZN`);
  assert.equal(invalidCountry.status, 400, "country_code inválido deve responder 400");

  const invalidStatus = await fetch(`${BASE_URL}/api/v1/portfolios?status=invalid`);
  assert.equal(invalidStatus.status, 400, "status inválido deve responder 400");
}

// 4. RBAC + CRUD completo de portfolios (POST -> GET -> PATCH -> DELETE)
{
  const code = `PF-TEST-${Date.now()}`;
  const payload = {
    code,
    name: "Portfólio Teste E2E",
    country_code: "MZ",
    base_currency_code: "MZN",
    default_locale: "pt-MZ",
    status: "draft",
    budget_amount: 1234.56,
  };

  // Analyst não tem portfolio:write -> 403
  const forbidden = await fetch(`${BASE_URL}/api/v1/portfolios`, {
    method: "POST",
    headers: hAnalyst,
    body: JSON.stringify(payload),
  });
  assert.equal(forbidden.status, 403, "Analyst deve receber 403 ao criar portfólio");

  // Admin cria -> 201
  const createdRes = await fetch(`${BASE_URL}/api/v1/portfolios`, {
    method: "POST",
    headers: hAdmin,
    body: JSON.stringify(payload),
  });
  assert.equal(createdRes.status, 201, "Admin deve criar portfólio com 201");
  const created = (await createdRes.json()) as { data: { id: string; code: string } };
  const id = created.data.id;
  assert.equal(created.data.code, code);

  // GET por ID -> 200
  const getRes = await fetch(`${BASE_URL}/api/v1/portfolios/${id}`, { headers: hAdmin });
  assert.equal(getRes.status, 200);

  // PATCH -> 200
  const patchRes = await fetch(`${BASE_URL}/api/v1/portfolios/${id}`, {
    method: "PATCH",
    headers: hAdmin,
    body: JSON.stringify({ name: "Portfólio Teste E2E Atualizado", budget_amount: 2000 }),
  });
  assert.equal(patchRes.status, 200);
  const patched = (await patchRes.json()) as { data: { name: string } };
  assert.equal(patched.data.name, "Portfólio Teste E2E Atualizado");

  // DELETE -> 200
  const delRes = await fetch(`${BASE_URL}/api/v1/portfolios/${id}`, {
    method: "DELETE",
    headers: hAdmin,
  });
  assert.equal(delRes.status, 200);
}

// 5. Lab drafts RBAC
{
  const approveForbidden = await fetch(
    `${BASE_URL}/api/v1/lab-drafts/00000000-0000-4000-8000-000000000301/approve`,
    { method: "POST", headers: hAnalyst },
  );
  assert.equal(approveForbidden.status, 403, "Analyst deve receber 403 ao aprovar draft");
}

// 6. MinIO upload & download
{
  const key = "teste/e2e-check.txt";
  const content = "E2E MinIO OK";
  const upRes = await fetch(`${BASE_URL}/api/v1/files`, {
    method: "POST",
    headers: hAnalyst,
    body: JSON.stringify({ key, content, contentType: "text/plain" }),
  });
  assert.equal(upRes.status, 201);

  const downRes = await fetch(`${BASE_URL}/api/v1/files/${encodeURIComponent(key)}`, {
    headers: hAdmin,
  });
  assert.equal(downRes.status, 200);
  assert.equal(await downRes.text(), content);
}

// 7. GET /portfolios — paginação determinística (offset e cursor), isolamento multi-tenant e x-request-id
{
  // Sem auth -> 401 com x-request-id
  const reqId401 = "e2e-portfolios-401";
  const unauth = await fetch(`${BASE_URL}/portfolios`, {
    headers: { "x-request-id": reqId401 },
  });
  assert.equal(unauth.status, 401);
  assert.equal(unauth.headers.get("x-request-id"), reqId401);

  // Isolamento: Admin (MZ) tentando aceder a US via query param -> 403
  const reqId403 = "e2e-portfolios-403";
  const crossTenant = await fetch(`${BASE_URL}/portfolios?country_code=US`, {
    headers: { ...hAdmin, "x-request-id": reqId403 },
  });
  assert.equal(crossTenant.status, 403);
  assert.equal(crossTenant.headers.get("x-request-id"), reqId403);

  // Validação Zod: limit=0, offset=-1, ambos offset+cursor, cursor malformado -> 400 com x-request-id
  for (const [idx, qs] of [
    "limit=0",
    "offset=-1",
    "offset=0&cursor=abc",
    "cursor=!!!not-json!!!",
  ].entries()) {
    const rid = `e2e-portfolios-400-${idx}`;
    const bad = await fetch(`${BASE_URL}/portfolios?${qs}`, {
      headers: { ...hAdmin, "x-request-id": rid },
    });
    assert.equal(bad.status, 400, `Query inválida '${qs}' deve retornar 400`);
    assert.equal(bad.headers.get("x-request-id"), rid);
  }

  // Offset além do fim -> items: [], has_more: false
  const pastEnd = await fetch(`${BASE_URL}/portfolios?limit=10&offset=9999`, { headers: hAdmin });
  assert.equal(pastEnd.status, 200);
  const pastEndBody = (await pastEnd.json()) as {
    items: unknown[];
    has_more: boolean;
    limit: number;
    offset: number;
    total: number;
  };
  assert.deepEqual(pastEndBody.items, []);
  assert.equal(pastEndBody.has_more, false);
  assert.equal(pastEndBody.limit, 10);
  assert.equal(pastEndBody.offset, 9999);

  // Criar 2 portfólios temporários em MZ para validar páginas consecutivas sem interseção
  const tempIds: string[] = [];
  try {
    for (const suffix of ["A", "B"]) {
      const res = await fetch(`${BASE_URL}/api/v1/portfolios`, {
        method: "POST",
        headers: hAdmin,
        body: JSON.stringify({
          code: `PF-PAG-${suffix}-${Date.now()}`,
          name: `Paginação ${suffix}`,
          country_code: "MZ",
          base_currency_code: "MZN",
          default_locale: "pt-MZ",
          status: "draft",
          budget_amount: 100,
        }),
      });
      assert.equal(res.status, 201);
      const body = (await res.json()) as { data: { id: string } };
      tempIds.push(body.data.id);
    }

    // Offset mode: 2 páginas consecutivas sem duplicados
    const p1 = (await (await fetch(`${BASE_URL}/portfolios?limit=1&offset=0`, { headers: hAdmin })).json()) as {
      items: Array<{ id: string; country_code: string }>;
      has_more: boolean;
    };
    const p2 = (await (await fetch(`${BASE_URL}/portfolios?limit=1&offset=1`, { headers: hAdmin })).json()) as {
      items: Array<{ id: string; country_code: string }>;
      has_more: boolean;
    };
    assert.equal(p1.items.length, 1);
    assert.equal(p2.items.length, 1);
    assert.equal(p1.has_more, true);
    assert.notEqual(p1.items[0].id, p2.items[0].id, "Páginas offset não devem ter interseção");
    assert.equal(p1.items[0].country_code, "MZ");
    assert.equal(p2.items[0].country_code, "MZ");

    // Cursor mode: 2 páginas consecutivas sem duplicados
    const c1 = (await (await fetch(`${BASE_URL}/portfolios?limit=1&cursor=${encodeURIComponent(Buffer.from(JSON.stringify({ code: "", id: "00000000-0000-0000-0000-000000000000" })).toString("base64url"))}`, { headers: hAdmin })).json()) as {
      items: Array<{ id: string }>;
      has_more: boolean;
      next_cursor: string | null;
    };
    assert.equal(c1.items.length, 1);
    assert.equal(c1.has_more, true);
    assert.ok(c1.next_cursor, "next_cursor deve estar presente quando has_more=true");

    const c2 = (await (await fetch(`${BASE_URL}/portfolios?limit=1&cursor=${encodeURIComponent(c1.next_cursor)}`, { headers: hAdmin })).json()) as {
      items: Array<{ id: string }>;
      has_more: boolean;
    };
    assert.equal(c2.items.length, 1);
    assert.notEqual(c1.items[0].id, c2.items[0].id, "Páginas cursor não devem ter interseção");
  } finally {
    for (const id of tempIds) {
      await fetch(`${BASE_URL}/api/v1/portfolios/${id}`, { method: "DELETE", headers: hAdmin });
    }
  }
}

// 8. POST /api/v1/lab-drafts/:id/transition — máquina de estados, RBAC, 409 e x-request-id
{
  const createRes = await fetch(`${BASE_URL}/api/v1/lab-drafts`, {
    method: "POST",
    headers: hAnalyst,
    body: JSON.stringify({
      title: "Draft E2E Machine",
      currency_code: "MZN",
      locale_code: "pt-MZ",
      payload: { e2e: true },
    }),
  });
  assert.equal(createRes.status, 201);
  const created = (await createRes.json()) as { data: { id: string; version: number; status: string } };
  const draftId = created.data.id;
  assert.equal(created.data.status, "draft");

  // Transição inválida: draft -> promoted (admin tem permissão, mas máquina bloqueia -> 422)
  const rid422 = "e2e-draft-422";
  const invalidRes = await fetch(`${BASE_URL}/api/v1/lab-drafts/${draftId}/transition`, {
    method: "POST",
    headers: { ...hAdmin, "x-request-id": rid422 },
    body: JSON.stringify({ status: "promoted", expectedVersion: created.data.version }),
  });
  assert.equal(invalidRes.status, 422);
  assert.equal(invalidRes.headers.get("x-request-id"), rid422);

  // RBAC: analyst tenta aprovar -> 403
  const rid403 = "e2e-draft-403";
  const forbiddenRes = await fetch(`${BASE_URL}/api/v1/lab-drafts/${draftId}/transition`, {
    method: "POST",
    headers: { ...hAnalyst, "x-request-id": rid403 },
    body: JSON.stringify({ status: "approved", expectedVersion: created.data.version }),
  });
  assert.equal(forbiddenRes.status, 403);
  assert.equal(forbiddenRes.headers.get("x-request-id"), rid403);

  // Conflito de versão: expectedVersion desatualizada -> 409
  const rid409 = "e2e-draft-409";
  const conflictRes = await fetch(`${BASE_URL}/api/v1/lab-drafts/${draftId}/transition`, {
    method: "POST",
    headers: { ...hAnalyst, "x-request-id": rid409 },
    body: JSON.stringify({ status: "in_review", expectedVersion: created.data.version + 99 }),
  });
  assert.equal(conflictRes.status, 409);
  assert.equal(conflictRes.headers.get("x-request-id"), rid409);

  // Transição válida: draft -> in_review -> approved (com artefacto no MinIO)
  const t1 = await fetch(`${BASE_URL}/api/v1/lab-drafts/${draftId}/transition`, {
    method: "POST",
    headers: hAnalyst,
    body: JSON.stringify({ status: "in_review", expectedVersion: created.data.version }),
  });
  assert.equal(t1.status, 200);
  const t1Body = (await t1.json()) as { data: { status: string; version: number } };
  assert.equal(t1Body.data.status, "in_review");
  assert.equal(t1Body.data.version, created.data.version + 1);

  const t2 = await fetch(`${BASE_URL}/api/v1/lab-drafts/${draftId}/transition`, {
    method: "POST",
    headers: hAdmin,
    body: JSON.stringify({
      status: "approved",
      expectedVersion: t1Body.data.version,
      artifact: {
        key: `drafts/${draftId}.json`,
        content: JSON.stringify({ draftId, status: "approved" }),
        contentType: "application/json",
      },
    }),
  });
  assert.equal(t2.status, 200);
  const t2Body = (await t2.json()) as { data: { status: string; version: number; storage_key: string } };
  assert.equal(t2Body.data.status, "approved");
  assert.equal(t2Body.data.storage_key, `drafts/${draftId}.json`);
}

// 9. Auth login failures, POST /auth/logout e revogação JTI no Redis
{
  // missing_fields -> 400 + x-request-id
  const ridMissing = "e2e-login-missing";
  const missingRes = await fetch(`${BASE_URL}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-request-id": ridMissing },
    body: JSON.stringify({ email: "admin@p2027.local" }),
  });
  assert.equal(missingRes.status, 400);
  assert.equal(missingRes.headers.get("x-request-id"), ridMissing);

  // inactive_or_missing -> 401 + x-request-id
  const ridUnknown = "e2e-login-unknown";
  const unknownRes = await fetch(`${BASE_URL}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-request-id": ridUnknown },
    body: JSON.stringify({ email: "naoexiste@p2027.local", password: SANDBOX_PASSWORD }),
  });
  assert.equal(unknownRes.status, 401);
  assert.equal(unknownRes.headers.get("x-request-id"), ridUnknown);

  // invalid_credentials -> 401 + x-request-id
  const ridBadPwd = "e2e-login-badpwd";
  const badPwdRes = await fetch(`${BASE_URL}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-request-id": ridBadPwd },
    body: JSON.stringify({ email: "admin@p2027.local", password: "wrong_password" }),
  });
  assert.equal(badPwdRes.status, 401);
  assert.equal(badPwdRes.headers.get("x-request-id"), ridBadPwd);

  // Logout + rejeição imediata do token revogado + repetição sem 5xx
  const freshToken = await login("admin@p2027.local", SANDBOX_PASSWORD);
  const ridLogout = "e2e-logout-1";
  const logoutRes = await fetch(`${BASE_URL}/auth/logout`, {
    method: "POST",
    headers: { Authorization: `Bearer ${freshToken}`, "x-request-id": ridLogout },
  });
  assert.equal(logoutRes.status, 200);
  assert.equal(logoutRes.headers.get("x-request-id"), ridLogout);

  // Reutilização imediata do token revogado em GET /portfolios -> 401
  const ridRevoked = "e2e-portfolios-revoked";
  const reuseRes = await fetch(`${BASE_URL}/portfolios`, {
    headers: { Authorization: `Bearer ${freshToken}`, "x-request-id": ridRevoked },
  });
  assert.equal(reuseRes.status, 401);
  assert.equal(reuseRes.headers.get("x-request-id"), ridRevoked);

  // Logout repetido não deve causar 5xx
  const repeatLogout = await fetch(`${BASE_URL}/auth/logout`, {
    method: "POST",
    headers: { Authorization: `Bearer ${freshToken}` },
  });
  assert.equal(repeatLogout.status, 401);
}

console.log("[test:api] OK — todos os fluxos HTTP (JWT + RBAC + CRUD + MinIO) passaram.");
