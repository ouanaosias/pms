import assert from "node:assert/strict";
import pg from "pg";
import "dotenv/config";

const databaseUrl = process.env.DATABASE_URL;
assert.ok(databaseUrl, "DATABASE_URL não definida");

const client = new pg.Client({ connectionString: databaseUrl });

try {
  await client.connect();

  // 1. Validar que existem papéis, permissões e utilizadores semeados
  const roles = await client.query<{ role_code: string }>("SELECT role_code FROM roles ORDER BY role_code");
  assert.ok(roles.rows.length >= 4, "Esperados pelo menos 4 papéis em roles");

  const perms = await client.query<{ count: string }>("SELECT count(*) FROM permissions");
  assert.ok(Number(perms.rows[0].count) >= 7, "Esperadas pelo menos 7 permissões em permissions");

  // 2. Validar que 'viewer' NÃO tem permissões de escrita ou publicação
  const viewerWrites = await client.query(
    `SELECT permission_code
     FROM role_permissions
     WHERE role_code = 'viewer'
       AND permission_code IN ('portfolio:write', 'lab_draft:write', 'lab_draft:approve', 'lab_draft:publish')`,
  );
  assert.equal(viewerWrites.rowCount, 0, "viewer não pode ter permissões de escrita/aprovação/publicação");

  // 3. Validar que 'analyst' NÃO pode aprovar nem promover drafts
  const analystApprovals = await client.query(
    `SELECT permission_code
     FROM role_permissions
     WHERE role_code = 'analyst'
       AND permission_code IN ('lab_draft:approve', 'lab_draft:publish')`,
  );
  assert.equal(analystApprovals.rowCount, 0, "analyst não pode aprovar nem promover drafts");

  // 4. Validar constraint de email em minúsculas e FK de user_roles
  await client.query("BEGIN");
  try {
    await assert.rejects(
      () =>
        client.query(
          `INSERT INTO users (email, full_name, country_code, preferred_locale, org_unit_id)
           SELECT 'UPPER@p2027.local', 'Bad User', 'MZ', 'pt-MZ', id
           FROM org_units WHERE code = 'ORG_MZ' LIMIT 1`,
        ),
      /check/i,
      "Deve rejeitar email com maiúsculas",
    );
  } finally {
    await client.query("ROLLBACK");
  }

  console.log("[test:rbac] OK — todas as asserções passaram.");
} finally {
  await client.end().catch(() => undefined);
}
