-- db/migrations/006_public_catalog_projection.sql
CREATE SCHEMA IF NOT EXISTS public_catalog;

CREATE TABLE IF NOT EXISTS public_catalog.publication_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  portfolio_id uuid NOT NULL REFERENCES public.portfolios(id) ON DELETE CASCADE,
  portfolio_item_id uuid REFERENCES public.portfolio_items(id) ON DELETE SET NULL,
  summary text,
  category text,
  item_type text NOT NULL CHECK (item_type IN ('document', 'template', 'ui_navigation', 'application', 'app_module')),
  mime_type text,
  file_size_bytes bigint CHECK (file_size_bytes IS NULL OR file_size_bytes >= 0),
  storage_key text CHECK (storage_key IS NULL OR storage_key LIKE 'catalog/%'),
  is_public boolean NOT NULL DEFAULT FALSE,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DROP VIEW IF EXISTS public_catalog.v_public_catalog_items;

CREATE VIEW public_catalog.v_public_catalog_items AS
SELECT
  pub.id,
  pub.slug,
  p.code AS portfolio_code,
  ou.code AS org_unit_code,
  ou.country_code,
  p.name AS title,
  COALESCE(pub.summary, pi.title) AS summary,
  pub.category,
  pub.item_type,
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
END $$;