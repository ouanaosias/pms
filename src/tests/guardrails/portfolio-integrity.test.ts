import assert from "node:assert/strict";
import pg from "pg";
import "dotenv/config";

const databaseUrl = process.env.DATABASE_URL;
assert.ok(databaseUrl, "DATABASE_URL não definida");

const OWNER_ID = "00000000-0000-4000-8000-000000000002";
const PORTFOLIO_ID = "00000000-0000-4000-8000-000000000101";

const client = new pg.Client({ connectionString: databaseUrl });

try {
  await client.connect();

  // 1. Validar portfólios e itens semeados
  const portfolios = await client.query<{ count: string }>("SELECT count(*) FROM portfolios");
  assert.ok(Number(portfolios.rows[0].count) >= 2, "Esperados pelo menos 2 portfólios");

  // 2. Rejeitar orçamento negativo
  await client.query("BEGIN");
  try {
    await assert.rejects(
      () =>
        client.query(
          `INSERT INTO portfolios (code, name, country_code, base_currency_code, default_locale, owner_id, budget_amount, org_unit_id) SELECT 'PF-NEG-01', 'Inválido', 'MZ', 'MZN', 'pt-MZ', $1, -100.00, id FROM org_units WHERE code = 'ORG_MZ'`,
          [OWNER_ID],
        ),
      /check/i,
      "Não deve permitir budget_amount negativo",
    );
  } finally {
    await client.query("ROLLBACK");
  }

  // 3. Rejeitar status inválido de portfólio
  await client.query("BEGIN");
  try {
    await assert.rejects(
      () =>
        client.query(
          `INSERT INTO portfolios (code, name, country_code, base_currency_code, default_locale, owner_id, status, org_unit_id) SELECT 'PF-BAD-01', 'Inválido', 'MZ', 'MZN', 'pt-MZ', $1, 'deleted', id FROM org_units WHERE code = 'ORG_MZ'`,
          [OWNER_ID],
        ),
      /check/i,
      "Não deve permitir status inválido em portfolios",
    );
  } finally {
    await client.query("ROLLBACK");
  }

  // 4. Rejeitar código duplicado de item no mesmo portfólio
  await client.query("BEGIN");
  try {
    await assert.rejects(
      () =>
        client.query(
          `INSERT INTO portfolio_items (portfolio_id, code, title, currency_code, planned_amount)
           VALUES ($1, 'IT-MZ-001', 'Duplicado', 'MZN', 10.00)`,
          [PORTFOLIO_ID],
        ),
      /unique/i,
      "Não deve permitir código de item duplicado no mesmo portfólio",
    );
  } finally {
    await client.query("ROLLBACK");
  }

  console.log("[test:portfolio-integrity] OK — todas as asserções passaram.");
} finally {
  await client.end().catch(() => undefined);
}
