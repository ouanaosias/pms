-- =============================================================================
-- MVP Programa 2027 - Autenticação JWT (password_hash em users)
-- =============================================================================

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS password_hash TEXT;
