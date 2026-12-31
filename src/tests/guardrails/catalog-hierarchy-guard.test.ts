import assert from "node:assert/strict";
import crypto from "node:crypto";
import pg from "pg";
import "dotenv/config";

const databaseUrl = process.env.DATABASE_URL;
assert.ok(databaseUrl, "DATABASE_URL deve estar definida para o teste de guarda.");

interface PgErrorLike {
  code?: string;
  message?: string;
}

async function expectPgError(
  client: pg.Client,
  sql: string,
  params: unknown[],
  expectedCode: string,
  description: string
): Promise<void> {
  await client.query("SAVEPOINT sp_guard");
  try {
    await client.query(sql, params);
    assert.fail(`Esperava erro ${expectedCode} (${description}), mas o comando foi aceite.`);
  } catch (err) {
    const pgErr = err as PgErrorLike;
    assert.equal(
      pgErr.code,
      expectedCode,
      `Falha em "${description}": esperado code=${expectedCode}, recebido=${pgErr.code ?? "undefined"} (${pgErr.message ?? ""})`
    );
  } finally {
    await client.query("ROLLBACK TO SAVEPOINT sp_guard");
    await client.query("RELEASE SAVEPOINT sp_guard");
  }
}

async function ensureTwoActivePortfolios(client: pg.Client, suffix: string): Promise<[string, string]> {
  const existing = await client.query<{ id: string }>(
    `SELECT id FROM public.portfolios WHERE status = 'active' ORDER BY id LIMIT 2`
  );
  if (existing.rows.length >= 2) {
    return [existing.rows[0].id, existing.rows[1].id];
  }

  const orgRes = await client.query<{ id: string; code: string; country_code: string; base_currency_code: string }>(
    `SELECT id, code, country_code, base_currency_code
       FROM public.org_units
      WHERE is_active = true
      ORDER BY code
      LIMIT 1`
  );
  assert.ok(orgRes.rows.length > 0, "Nenhuma org_unit ativa encontrada para criar portfólios temporários.");

  const userRes = await client.query<{ id: string }>(`SELECT id FROM public.users ORDER BY id LIMIT 1`);
  assert.ok(userRes.rows.length > 0, "Nenhum utilizador encontrado para owner_id.");

  const org = orgRes.rows[0];
  const ownerId = userRes.rows[0].id;
  const ids: string[] = existing.rows.map((r) => r.id);

  while (ids.length < 2) {
    const idx = ids.length + 1;
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO public.portfolios (
         code, name, country_code, base_currency_code, default_locale, owner_id, budget_amount, status, org_unit_id
       ) VALUES ($1, $2, $3, $4, 'pt-MZ', $5, 1000.00, 'active', $6)
       RETURNING id`,
      [`PF-GUARD-${idx}-${suffix}`, `Portfolio Guarda ${idx}`, org.country_code, org.base_currency_code, ownerId, org.id]
    );
    ids.push(inserted.rows[0].id);
  }

  return [ids[0], ids[1]];
}

async function main(): Promise<void> {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();

  try {
    await client.query("BEGIN");

    const suffix = crypto.randomUUID().slice(0, 8);
    const [portfolioA, portfolioB] = await ensureTwoActivePortfolios(client, suffix);

    // 1. Rejeitar app_module sem parent_id
    await expectPgError(
      client,
      `INSERT INTO public_catalog.publication_items
         (slug, portfolio_id, title, item_type, delivery_mode, parent_id, module_code, is_public, published_at)
       VALUES ($1, $2, 'Módulo Órfão', 'app_module', 'subscription', NULL, 'mod-orphan', false, NULL)`,
      [`guard-orphan-${suffix}`, portfolioA],
      "23514",
      "app_module sem parent_id"
    );

    // 2. Rejeitar app_module sem module_code
    const appRes = await client.query<{ id: string }>(
      `INSERT INTO public_catalog.publication_items
         (slug, portfolio_id, title, item_type, delivery_mode, parent_id, module_code, is_public, published_at)
       VALUES ($1, $2, 'App Guarda', 'application', 'subscription', NULL, NULL, true, now())
       RETURNING id`,
      [`guard-app-${suffix}`, portfolioA]
    );
    const appId = appRes.rows[0].id;

    await expectPgError(
      client,
      `INSERT INTO public_catalog.publication_items
         (slug, portfolio_id, title, item_type, delivery_mode, parent_id, module_code, is_public, published_at)
       VALUES ($1, $2, 'Módulo Sem Código', 'app_module', 'subscription', $3, '   ', false, NULL)`,
      [`guard-nocode-${suffix}`, portfolioA, appId],
      "23514",
      "app_module com module_code vazio"
    );

    // 3. Rejeitar app_module com parent_id inexistente
    await expectPgError(
      client,
      `INSERT INTO public_catalog.publication_items
         (slug, portfolio_id, title, item_type, delivery_mode, parent_id, module_code, is_public, published_at)
       VALUES ($1, $2, 'Módulo Pai Inexistente', 'app_module', 'subscription', $3, 'mod-missing', false, NULL)`,
      [`guard-missing-parent-${suffix}`, portfolioA, "00000000-0000-4000-8000-999999999999"],
      "23503",
      "app_module com parent_id inexistente"
    );

    // 4. Rejeitar app_module apontando para item que não é application (ex.: document)
    const docRes = await client.query<{ id: string }>(
      `INSERT INTO public_catalog.publication_items
         (slug, portfolio_id, title, item_type, delivery_mode, parent_id, module_code, is_public, published_at)
       VALUES ($1, $2, 'Doc Guarda', 'document', 'read_only', NULL, NULL, true, now())
       RETURNING id`,
      [`guard-doc-${suffix}`, portfolioA]
    );
    const docId = docRes.rows[0].id;

    await expectPgError(
      client,
      `INSERT INTO public_catalog.publication_items
         (slug, portfolio_id, title, item_type, delivery_mode, parent_id, module_code, is_public, published_at)
       VALUES ($1, $2, 'Módulo Sob Doc', 'app_module', 'subscription', $3, 'mod-doc', false, NULL)`,
      [`guard-under-doc-${suffix}`, portfolioA, docId],
      "23514",
      "app_module com parent_id do tipo document"
    );

    // 5. Rejeitar app_module com portfolio_id divergente da application pai
    await expectPgError(
      client,
      `INSERT INTO public_catalog.publication_items
         (slug, portfolio_id, title, item_type, delivery_mode, parent_id, module_code, is_public, published_at)
       VALUES ($1, $2, 'Módulo Cross-Portfolio', 'app_module', 'subscription', $3, 'mod-cross', false, NULL)`,
      [`guard-cross-portfolio-${suffix}`, portfolioB, appId],
      "23514",
      "app_module com portfolio_id divergente do pai"
    );

    // 6. Rejeitar item não-module com parent_id preenchido
    await expectPgError(
      client,
      `INSERT INTO public_catalog.publication_items
         (slug, portfolio_id, title, item_type, delivery_mode, parent_id, module_code, is_public, published_at)
       VALUES ($1, $2, 'Doc Filho Inválido', 'document', 'read_only', $3, NULL, false, NULL)`,
      [`guard-doc-with-parent-${suffix}`, portfolioA, appId],
      "23514",
      "document com parent_id definido"
    );

    // 7. Caso válido: app_module vinculado à application do mesmo portfolio_id
    const validMod = await client.query<{ id: string; parent_id: string }>(
      `INSERT INTO public_catalog.publication_items
         (slug, portfolio_id, title, item_type, delivery_mode, parent_id, module_code, is_public, published_at)
       VALUES ($1, $2, 'Módulo Válido', 'app_module', 'subscription', $3, 'core-billing', true, now())
       RETURNING id, parent_id`,
      [`guard-valid-mod-${suffix}`, portfolioA, appId]
    );
    assert.equal(validMod.rows[0].parent_id, appId);

    await client.query("ROLLBACK");
    console.log("[test:catalog-hierarchy-guard] OK — todas as restrições hierárquicas validadas.");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    await client.end().catch(() => undefined);
  }
}

void main();