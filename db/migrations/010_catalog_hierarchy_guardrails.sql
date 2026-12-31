-- db/migrations/010_catalog_hierarchy_guardrails.sql
-- Garante que futuras aplicacoes e modulos obedecam a hierarquia,
-- pertencam ao mesmo portfolio e sejam elegiveis/rastreaveis no catalogo.

BEGIN;

CREATE OR REPLACE FUNCTION public_catalog.enforce_publication_hierarchy()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  parent_rec RECORD;
BEGIN
  IF NEW.item_type = 'app_module' THEN
    IF NEW.parent_id IS NULL THEN
      RAISE EXCEPTION 'app_module (%) exige parent_id apontando para uma application', NEW.slug
        USING ERRCODE = '23514';
    END IF;

    IF NEW.module_code IS NULL OR btrim(NEW.module_code) = '' THEN
      RAISE EXCEPTION 'app_module (%) exige module_code preenchido', NEW.slug
        USING ERRCODE = '23514';
    END IF;

    SELECT id, item_type, portfolio_id
      INTO parent_rec
      FROM public_catalog.publication_items
     WHERE id = NEW.parent_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'parent_id (%) inexistente em public_catalog.publication_items', NEW.parent_id
        USING ERRCODE = '23503';
    END IF;

    IF parent_rec.item_type <> 'application' THEN
      RAISE EXCEPTION 'parent_id (%) deve ser do tipo application, recebido %', NEW.parent_id, parent_rec.item_type
        USING ERRCODE = '23514';
    END IF;

    IF parent_rec.portfolio_id <> NEW.portfolio_id THEN
      RAISE EXCEPTION 'app_module (%) deve partilhar o portfolio_id da application pai', NEW.slug
        USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW.parent_id IS NOT NULL THEN
      RAISE EXCEPTION 'item_type (%) nao pode ter parent_id definido', NEW.item_type
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW.item_type = 'application' AND NEW.delivery_mode = 'read_only' THEN
    NEW.delivery_mode := 'subscription';
  END IF;

  IF NEW.is_public = TRUE AND NEW.published_at IS NULL THEN
    NEW.published_at := now();
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_publication_hierarchy ON public_catalog.publication_items;
CREATE TRIGGER trg_enforce_publication_hierarchy
  BEFORE INSERT OR UPDATE ON public_catalog.publication_items
  FOR EACH ROW
  EXECUTE FUNCTION public_catalog.enforce_publication_hierarchy();

-- Marcar portfolio_items elegiveis quando houver projecao publica ativa
DO $$
BEGIN
  IF to_regclass('public.portfolio_items') IS NOT NULL THEN
    ALTER TABLE public.portfolio_items
      ADD COLUMN IF NOT EXISTS is_catalog_eligible boolean NOT NULL DEFAULT false;

    UPDATE public.portfolio_items pi
       SET is_catalog_eligible = TRUE
     WHERE EXISTS (
       SELECT 1
         FROM public_catalog.publication_items pub
        WHERE pub.portfolio_item_id = pi.id
          AND pub.is_public = TRUE
          AND pub.published_at IS NOT NULL
     );
  END IF;
END $$;

COMMIT;