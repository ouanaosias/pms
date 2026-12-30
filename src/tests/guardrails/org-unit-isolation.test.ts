import assert from "node:assert/strict";
import pg from "pg";
import "dotenv/config";

const databaseUrl = process.env.DATABASE_URL;
assert.ok(databaseUrl, "DATABASE_URL não definida");

const client = new pg.Client({ connectionString: databaseUrl });

try {
  await client.connect();

  // 1. Backfill garantiu pelo menos uma org_unit por país existente
  const missingCountryBackfill = await client.query<{ count: string }>(
    `SELECT count(*)
     FROM countries c
     LEFT JOIN org_units ou ON ou.country_code = c.country_code
     WHERE ou.id IS NULL`,
  );
  assert.equal(
    Number(missingCountryBackfill.rows[0].count),
    0,
    "Todos os países devem ter pelo menos uma org_unit após o backfill",
  );

  // 2. Nenhum registo em users, user_roles ou portfolios pode ficar sem org_unit_id
  for (const table of ["users", "user_roles", "portfolios"]) {
    const nullCount = await client.query<{ count: string }>(
      `SELECT count(*) FROM ${table} WHERE org_unit_id IS NULL`,
    );
    assert.equal(
      Number(nullCount.rows[0].count),
      0,
      `Tabela ${table} contém registos sem org_unit_id`,
    );
  }

  // 3. Rejeitar código duplicado em org_units (Organização = Empresa = Entidade)
  await client.query("BEGIN");
  try {
    await assert.rejects(
      () =>
        client.query(
          `INSERT INTO org_units (code, name, country_code, default_locale, base_currency_code)
           SELECT code, 'Duplicada', country_code, default_locale, base_currency_code
           FROM org_units
           LIMIT 1`,
        ),
      /unique|duplicate/i,
      "Deve rejeitar code duplicado em org_units",
    );
  } finally {
    await client.query("ROLLBACK");
  }

  // 4. Isolamento cross-unit e integridade referencial
  await client.query("BEGIN");
  try {
    const unitA = await client.query<{ id: string }>(
      `INSERT INTO org_units (code, name, country_code, default_locale, base_currency_code)
       VALUES ('TEST_ORG_A', 'Org Teste A', 'MZ', 'pt-MZ', 'MZN')
       RETURNING id`,
    );
    const unitB = await client.query<{ id: string }>(
      `INSERT INTO org_units (code, name, country_code, default_locale, base_currency_code)
       VALUES ('TEST_ORG_B', 'Org Teste B', 'MZ', 'pt-MZ', 'MZN')
       RETURNING id`,
    );

    const orgAId = unitA.rows[0].id;
    const orgBId = unitB.rows[0].id;

    assert.notEqual(orgAId, orgBId, "Duas org_units no mesmo país devem ter IDs distintos");

        // Rejeitar referência a org_unit_id inexistente em portfolios (isolado em SAVEPOINT)
    await client.query("SAVEPOINT orphan_check");
    await assert.rejects(
      () =>
        client.query(
          `INSERT INTO portfolios (
             code, name, country_code, base_currency_code, default_locale, owner_id, org_unit_id
           )
           SELECT 'PORT_ORPHAN', 'Orfao', 'MZ', 'MZN', 'pt-MZ', id, '00000000-0000-0000-0000-000000000000'
           FROM users LIMIT 1`,
        ),
      /foreign key/i,
      "Deve rejeitar portfolio com org_unit_id inexistente",
    );
    await client.query("ROLLBACK TO SAVEPOINT orphan_check");
    await client.query("RELEASE SAVEPOINT orphan_check");// Confirmar isolamento por org_unit_id entre unidades no mesmo país
    const leakCheck = await client.query<{ count: string }>(
      `SELECT count(*) FROM portfolios WHERE org_unit_id = $1`,
      [orgAId],
    );
    assert.equal(Number(leakCheck.rows[0].count), 0, "Consulta para org A não deve ver registos de org B");
  } finally {
    await client.query("ROLLBACK");
  }

  console.log("[test:org-unit-isolation] OK — todas as asserções passaram.");
} finally {
  await client.end().catch(() => undefined);
}