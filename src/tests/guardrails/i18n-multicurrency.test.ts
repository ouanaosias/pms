import assert from "node:assert/strict";
import pg from "pg";
import "dotenv/config";

const databaseUrl = process.env.DATABASE_URL;
assert.ok(databaseUrl, "DATABASE_URL não definida");

const client = new pg.Client({ connectionString: databaseUrl });

try {
  await client.connect();

  // 1. Mínimo de 2 moedas, 2 países e 2 locales
  const currencies = await client.query<{ count: string }>("SELECT count(*) FROM currencies");
  assert.ok(Number(currencies.rows[0].count) >= 2, "Esperadas pelo menos 2 moedas ISO 4217");

  const countries = await client.query<{ count: string }>("SELECT count(*) FROM countries");
  assert.ok(Number(countries.rows[0].count) >= 2, "Esperados pelo menos 2 países");

  const locales = await client.query<{ count: string }>("SELECT count(*) FROM locales");
  assert.ok(Number(locales.rows[0].count) >= 2, "Esperados pelo menos 2 locales");

  // 2. Rejeitar moeda fora do padrão ISO 4217 (minúsculas)
  await client.query("BEGIN");
  try {
    await assert.rejects(
      () =>
        client.query(
          `INSERT INTO currencies (currency_code, numeric_code, name, minor_unit)
           VALUES ('usd', '999', 'Inválida', 2)`,
        ),
      /check/i,
      "Deve rejeitar currency_code minúsculo",
    );
  } finally {
    await client.query("ROLLBACK");
  }

  // 3. Rejeitar taxa de câmbio <= 0
  await client.query("BEGIN");
  try {
    await assert.rejects(
      () =>
        client.query(
          `INSERT INTO fx_rates (base_currency, quote_currency, rate, source, effective_at)
           VALUES ('USD', 'MZN', 0, 'test_guardrail', NOW())`,
        ),
      /check/i,
      "Deve rejeitar fx_rates com rate <= 0",
    );
  } finally {
    await client.query("ROLLBACK");
  }

  console.log("[test:i18n-multicurrency] OK — todas as asserções passaram.");
} finally {
  await client.end().catch(() => undefined);
}
