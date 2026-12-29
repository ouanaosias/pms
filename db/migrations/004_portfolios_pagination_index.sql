-- =============================================================================
-- MVP Programa 2027 - Índice composto para paginação determinística em portfolios
-- =============================================================================

CREATE INDEX IF NOT EXISTS idx_portfolios_tenant_order
    ON portfolios (country_code, code, id);
