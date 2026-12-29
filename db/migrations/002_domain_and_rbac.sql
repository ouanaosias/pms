-- =============================================================================
-- MVP Programa 2027 - Domínio Central, RBAC, Portfólio e Drafts (sandbox_lab)
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- -----------------------------------------------------------------------------
-- 1. RBAC (test:rbac)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS roles (
    role_code   VARCHAR(32) PRIMARY KEY CHECK (role_code ~ '^[a-z0-9_]+$'),
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    is_system   BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS permissions (
    permission_code VARCHAR(64) PRIMARY KEY CHECK (permission_code ~ '^[a-z0-9_]+:[a-z0-9_]+$'),
    description     TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS role_permissions (
    role_code       VARCHAR(32) NOT NULL REFERENCES roles(role_code) ON DELETE CASCADE,
    permission_code VARCHAR(64) NOT NULL REFERENCES permissions(permission_code) ON DELETE CASCADE,
    PRIMARY KEY (role_code, permission_code)
);

CREATE TABLE IF NOT EXISTS users (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email            TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
    full_name        TEXT NOT NULL,
    country_code     CHAR(2) NOT NULL REFERENCES countries(country_code),
    preferred_locale VARCHAR(16) NOT NULL REFERENCES locales(locale_code),
    is_active        BOOLEAN NOT NULL DEFAULT TRUE,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_roles (
    user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role_code    VARCHAR(32) NOT NULL REFERENCES roles(role_code) ON DELETE CASCADE,
    country_code CHAR(2) NOT NULL REFERENCES countries(country_code),
    assigned_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, role_code, country_code)
);

CREATE INDEX IF NOT EXISTS idx_user_roles_country
    ON user_roles (country_code, role_code);

-- -----------------------------------------------------------------------------
-- 2. Portfólio (test:portfolio-integrity & test:i18n-multicurrency)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS portfolios (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code               VARCHAR(32) NOT NULL UNIQUE,
    name               TEXT NOT NULL,
    country_code       CHAR(2) NOT NULL REFERENCES countries(country_code),
    base_currency_code CHAR(3) NOT NULL REFERENCES currencies(currency_code),
    default_locale     VARCHAR(16) NOT NULL REFERENCES locales(locale_code),
    owner_id           UUID NOT NULL REFERENCES users(id),
    status             VARCHAR(16) NOT NULL DEFAULT 'draft'
                       CHECK (status IN ('draft', 'active', 'archived')),
    budget_amount      NUMERIC(18, 2) NOT NULL DEFAULT 0 CHECK (budget_amount >= 0),
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_portfolios_country_status
    ON portfolios (country_code, status);

CREATE TABLE IF NOT EXISTS portfolio_items (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    portfolio_id   UUID NOT NULL REFERENCES portfolios(id) ON DELETE CASCADE,
    code           VARCHAR(32) NOT NULL,
    title          TEXT NOT NULL,
    currency_code  CHAR(3) NOT NULL REFERENCES currencies(currency_code),
    planned_amount NUMERIC(18, 2) NOT NULL DEFAULT 0 CHECK (planned_amount >= 0),
    status         VARCHAR(16) NOT NULL DEFAULT 'planned'
                   CHECK (status IN ('planned', 'in_progress', 'completed', 'cancelled')),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (portfolio_id, code)
);

CREATE INDEX IF NOT EXISTS idx_portfolio_items_portfolio
    ON portfolio_items (portfolio_id, status);

-- -----------------------------------------------------------------------------
-- 3. Drafts do sandbox_lab (test:lab-draft-guard)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lab_drafts (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    portfolio_id  UUID REFERENCES portfolios(id) ON DELETE SET NULL,
    author_id     UUID NOT NULL REFERENCES users(id),
    data_boundary VARCHAR(32) NOT NULL DEFAULT 'sandbox_lab'
                  CHECK (data_boundary IN ('sandbox_lab', 'production')),
    title         TEXT NOT NULL,
    payload       JSONB NOT NULL DEFAULT '{}'::jsonb,
    currency_code CHAR(3) NOT NULL REFERENCES currencies(currency_code),
    locale_code   VARCHAR(16) NOT NULL REFERENCES locales(locale_code),
    status        VARCHAR(16) NOT NULL DEFAULT 'draft'
                  CHECK (status IN ('draft', 'in_review', 'approved', 'rejected', 'promoted')),
    approved_by   UUID REFERENCES users(id),
    approved_at   TIMESTAMPTZ,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- Guardrails:
    CHECK (status <> 'promoted' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)),
    CHECK (data_boundary <> 'production' OR status = 'promoted'),
    CHECK (approved_by IS NULL OR approved_by <> author_id)
);

CREATE INDEX IF NOT EXISTS idx_lab_drafts_boundary_status
    ON lab_drafts (data_boundary, status);
