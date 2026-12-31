ALTER TABLE IF EXISTS public_catalog.publication_items
  DROP CONSTRAINT IF EXISTS publication_items_item_type_check;

ALTER TABLE IF EXISTS public_catalog.publication_items
  ADD COLUMN IF NOT EXISTS delivery_mode text NOT NULL DEFAULT 'read_only'
    CHECK (delivery_mode IN ('read_only', 'downloadable', 'subscription', 'bundle')),
  ADD COLUMN IF NOT EXISTS parent_id uuid NULL
    REFERENCES public_catalog.publication_items(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS module_code text NULL,
  ADD COLUMN IF NOT EXISTS version text NOT NULL DEFAULT '1.0.0',
  ADD COLUMN IF NOT EXISTS title text NULL;

ALTER TABLE IF EXISTS public_catalog.publication_items
  ADD CONSTRAINT publication_items_item_type_check
    CHECK (item_type IN ('document', 'template', 'ui_navigation', 'application', 'app_module'));

CREATE INDEX IF NOT EXISTS idx_pub_catalog_parent
  ON public_catalog.publication_items (parent_id)
  WHERE parent_id IS NOT NULL;

DROP VIEW IF EXISTS public_catalog.v_public_catalog_items;

CREATE VIEW public_catalog.v_public_catalog_items AS
SELECT
  pub.id,
  pub.slug,
  pub.parent_id,
  pub.module_code,
  pub.version,
  p.code AS portfolio_code,
  ou.code AS org_unit_code,
  ou.country_code,
  COALESCE(pub.title, p.name) AS title,
  COALESCE(pub.summary, pi.title) AS summary,
  pub.category,
  pub.item_type,
  pub.delivery_mode,
  pub.mime_type,
  pub.file_size_bytes,
  pub.storage_key,
  COALESCE(p.base_currency_code, ou.base_currency_code) AS currency_code,
  p.default_locale,
  pub.published_at
FROM public_catalog.publication_items pub
JOIN public.portfolios p ON p.id = pub.portfolio_id
JOIN public.org_units ou ON ou.id = p.org_unit_id AND ou.is_active = TRUE
LEFT JOIN public.portfolio_items pi ON pi.id = pub.portfolio_item_id
WHERE pub.is_public = TRUE
  AND pub.published_at IS NOT NULL
  AND p.status = 'active';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pms_public_reader') THEN
    GRANT SELECT ON public_catalog.v_public_catalog_items TO pms_public_reader;
  END IF;
END
$$;