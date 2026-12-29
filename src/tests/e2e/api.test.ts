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

console.log("[test:api] OK — todos os fluxos HTTP (JWT + RBAC + CRUD + MinIO) passaram.");
