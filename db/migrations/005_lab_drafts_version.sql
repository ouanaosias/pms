-- =============================================================================
-- MVP Programa 2027 - Concorrência otimista e vínculo MinIO em lab_drafts
-- =============================================================================

ALTER TABLE lab_drafts
    ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1);

ALTER TABLE lab_drafts
    ADD COLUMN IF NOT EXISTS storage_key TEXT;
