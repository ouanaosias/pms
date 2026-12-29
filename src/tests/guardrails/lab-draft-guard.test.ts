import assert from "node:assert/strict";
import pg from "pg";
import "dotenv/config";

const databaseUrl = process.env.DATABASE_URL;
assert.ok(databaseUrl, "DATABASE_URL não definida");

const AUTHOR_ID = "00000000-0000-4000-8000-000000000003";
const APPROVER_ID = "00000000-0000-4000-8000-000000000002";

const client = new pg.Client({ connectionString: databaseUrl });

try {
  await client.connect();

  // 1. Impedir promoção sem approved_by / approved_at
  await client.query("BEGIN");
  try {
    await assert.rejects(
      () =>
        client.query(
          `INSERT INTO lab_drafts (author_id, data_boundary, title, currency_code, locale_code, status)
           VALUES ($1, 'sandbox_lab', 'Promoção sem aprovação', 'MZN', 'pt-MZ', 'promoted')`,
          [AUTHOR_ID],
        ),
      /check/i,
      "Não deve permitir promoted sem approved_by e approved_at",
    );
  } finally {
    await client.query("ROLLBACK");
  }

  // 2. Impedir rascunho não promovido em production
  await client.query("BEGIN");
  try {
    await assert.rejects(
      () =>
        client.query(
          `INSERT INTO lab_drafts (author_id, data_boundary, title, currency_code, locale_code, status)
           VALUES ($1, 'production', 'Draft em produção', 'USD', 'en-US', 'draft')`,
          [AUTHOR_ID],
        ),
      /check/i,
      "Não deve permitir data_boundary='production' com status <> 'promoted'",
    );
  } finally {
    await client.query("ROLLBACK");
  }

  // 3. Impedir auto-aprovação pelo próprio autor
  await client.query("BEGIN");
  try {
    await assert.rejects(
      () =>
        client.query(
          `INSERT INTO lab_drafts (
             author_id, data_boundary, title, currency_code, locale_code,
             status, approved_by, approved_at
           ) VALUES ($1, 'sandbox_lab', 'Auto-aprovação', 'MZN', 'pt-MZ', 'promoted', $1, NOW())`,
          [AUTHOR_ID],
        ),
      /check/i,
      "Não deve permitir que o autor aprove o próprio draft",
    );
  } finally {
    await client.query("ROLLBACK");
  }

  // 4. Permitir draft promovido corretamente (com rollback)
  await client.query("BEGIN");
  try {
    const inserted = await client.query(
      `INSERT INTO lab_drafts (
         author_id, data_boundary, title, currency_code, locale_code,
         status, approved_by, approved_at
       ) VALUES ($1, 'production', 'Draft válido', 'MZN', 'pt-MZ', 'promoted', $2, NOW())
       RETURNING id`,
      [AUTHOR_ID, APPROVER_ID],
    );
    assert.equal(inserted.rowCount, 1, "Deve permitir promoção válida com aprovador distinto");
  } finally {
    await client.query("ROLLBACK");
  }

  console.log("[test:lab-draft-guard] OK — todas as asserções passaram.");
} finally {
  await client.end().catch(() => undefined);
}
