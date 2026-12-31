BEGIN;

DO $$
BEGIN
  IF to_regclass('public.portfolio_items') IS NOT NULL THEN
    ALTER TABLE public.portfolio_items
      ADD COLUMN IF NOT EXISTS slug text,
      ADD COLUMN IF NOT EXISTS item_type text NOT NULL DEFAULT 'document',
      ADD COLUMN IF NOT EXISTS delivery_mode text NOT NULL DEFAULT 'read_only',
      ADD COLUMN IF NOT EXISTS module_code text NULL,
      ADD COLUMN IF NOT EXISTS version text NOT NULL DEFAULT '1.0.0',
      ADD COLUMN IF NOT EXISTS is_catalog_eligible boolean NOT NULL DEFAULT false;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('public.portfolios') IS NOT NULL
     AND to_regclass('public_catalog.publication_items') IS NOT NULL THEN

    -- Aplicacoes (1 registo por slug normalizado)
    WITH app_rows AS (
      SELECT DISTINCT ON (lower(regexp_replace(p.code, '[^a-z0-9-]+', '-', 'g')))
        lower(regexp_replace(p.code, '[^a-z0-9-]+', '-', 'g')) AS slug,
        p.id AS portfolio_id,
        p.name AS title,
        p.name AS summary,
        'application'::text AS category,
        'application'::text AS item_type,
        'subscription'::text AS delivery_mode,
        NULL::uuid AS parent_id,
        NULL::text AS module_code,
        '1.0.0'::text AS version,
        TRUE AS is_public,
        COALESCE(p.updated_at, p.created_at, now()) AS published_at
      FROM public.portfolios p
      JOIN public.org_units ou ON ou.id = p.org_unit_id AND ou.is_active = TRUE
      WHERE p.status = 'active'
      ORDER BY lower(regexp_replace(p.code, '[^a-z0-9-]+', '-', 'g')), p.updated_at DESC NULLS LAST, p.id
    )
    INSERT INTO public_catalog.publication_items (
      slug, portfolio_id, portfolio_item_id, title, summary, category,
      item_type, delivery_mode, parent_id, module_code, version, is_public, published_at
    )
    SELECT
      slug, portfolio_id, NULL, title, summary, category,
      item_type, delivery_mode, parent_id, module_code, version, is_public, published_at
    FROM app_rows
    ON CONFLICT (slug) DO UPDATE
    SET
      title         = EXCLUDED.title,
      item_type     = 'application',
      delivery_mode = COALESCE(public_catalog.publication_items.delivery_mode, 'subscription'),
      parent_id     = NULL,
      is_public     = TRUE,
      published_at  = COALESCE(public_catalog.publication_items.published_at, EXCLUDED.published_at);

    -- Modulos (ligar exclusivamente ao registo pai do tipo application)
    IF to_regclass('public.portfolio_items') IS NOT NULL THEN
      WITH mod_rows AS (
        SELECT DISTINCT ON (lower(regexp_replace(p.code || '--' || pi.code, '[^a-z0-9-]+', '-', 'g')))
          lower(regexp_replace(p.code || '--' || pi.code, '[^a-z0-9-]+', '-', 'g')) AS slug,
          p.id AS portfolio_id,
          pi.id AS portfolio_item_id,
          pi.title AS title,
          pi.title AS summary,
          'module'::text AS category,
          'app_module'::text AS item_type,
          CASE
            WHEN pi.delivery_mode IN ('read_only', 'downloadable', 'subscription', 'bundle')
              THEN pi.delivery_mode
            ELSE 'subscription'
          END AS delivery_mode,
          parent_pub.id AS parent_id,
          COALESCE(NULLIF(pi.module_code, ''), lower(regexp_replace(pi.code, '[^a-z0-9-]+', '-', 'g'))) AS module_code,
          COALESCE(NULLIF(pi.version, ''), '1.0.0') AS version,
          TRUE AS is_public,
          now() AS published_at
        FROM public.portfolio_items pi
        JOIN public.portfolios p ON p.id = pi.portfolio_id AND p.status = 'active'
        JOIN public.org_units ou ON ou.id = p.org_unit_id AND ou.is_active = TRUE
        JOIN public_catalog.publication_items parent_pub
          ON parent_pub.portfolio_id = p.id
         AND parent_pub.item_type = 'application'
         AND parent_pub.parent_id IS NULL
        ORDER BY lower(regexp_replace(p.code || '--' || pi.code, '[^a-z0-9-]+', '-', 'g')), pi.id
      )
      INSERT INTO public_catalog.publication_items (
        slug, portfolio_id, portfolio_item_id, title, summary, category,
        item_type, delivery_mode, parent_id, module_code, version, is_public, published_at
      )
      SELECT
        slug, portfolio_id, portfolio_item_id, title, summary, category,
        item_type, delivery_mode, parent_id, module_code, version, is_public, published_at
      FROM mod_rows
      ON CONFLICT (slug) DO UPDATE
      SET
        portfolio_item_id = EXCLUDED.portfolio_item_id,
        title             = EXCLUDED.title,
        item_type         = 'app_module',
        delivery_mode     = EXCLUDED.delivery_mode,
        parent_id         = EXCLUDED.parent_id,
        module_code       = EXCLUDED.module_code,
        version           = EXCLUDED.version,
        is_public         = TRUE,
        published_at      = COALESCE(public_catalog.publication_items.published_at, EXCLUDED.published_at);

      UPDATE public.portfolio_items
      SET is_catalog_eligible = TRUE
      WHERE portfolio_id IN (SELECT id FROM public.portfolios WHERE status = 'active');
    END IF;
  END IF;
END $$;

COMMIT;