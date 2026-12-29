-- =============================================================================
-- MVP Programa 2027 - Tabelas de Referência (Multi-país, i18n, Multi-moeda)
-- =============================================================================

-- 1. Moedas (ISO 4217)
CREATE TABLE IF NOT EXISTS currencies (
    currency_code   CHAR(3) PRIMARY KEY CHECK (currency_code ~ '^[A-Z]{3}$'),
    numeric_code    CHAR(3) NOT NULL UNIQUE CHECK (numeric_code ~ '^[0-9]{3}$'),
    name            TEXT NOT NULL,
    minor_unit      SMALLINT NOT NULL CHECK (minor_unit BETWEEN 0 AND 4),
    is_active       BOOLEAN NOT NULL DEFAULT TRUE
);

-- 2. Idiomas / Locales (BCP 47)
CREATE TABLE IF NOT EXISTS locales (
    locale_code     VARCHAR(16) PRIMARY KEY,
    language_tag    VARCHAR(8) NOT NULL,
    fallback_locale VARCHAR(16) REFERENCES locales(locale_code),
    is_active       BOOLEAN NOT NULL DEFAULT TRUE
);

-- 3. Países / Jurisdições (ISO 3166-1 alpha-2)
CREATE TABLE IF NOT EXISTS countries (
    country_code          CHAR(2) PRIMARY KEY CHECK (country_code ~ '^[A-Z]{2}$'),
    name                  TEXT NOT NULL,
    default_locale        VARCHAR(16) NOT NULL REFERENCES locales(locale_code),
    default_currency_code CHAR(3) NOT NULL REFERENCES currencies(currency_code),
    default_timezone      VARCHAR(64) NOT NULL, -- IANA, ex: Africa/Maputo
    data_residency_region VARCHAR(32) NOT NULL,
    log_retention_days    INTEGER NOT NULL CHECK (log_retention_days >= 30),
    is_active             BOOLEAN NOT NULL DEFAULT TRUE
);

-- 4. Taxas de câmbio com snapshot temporal (precisão fixa, sem float)
CREATE TABLE IF NOT EXISTS fx_rates (
    id              BIGSERIAL PRIMARY KEY,
    base_currency   CHAR(3) NOT NULL REFERENCES currencies(currency_code),
    quote_currency  CHAR(3) NOT NULL REFERENCES currencies(currency_code),
    rate            NUMERIC(18, 8) NOT NULL CHECK (rate > 0),
    source          VARCHAR(64) NOT NULL,
    effective_at    TIMESTAMPTZ NOT NULL, -- armazenado em UTC
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (base_currency <> quote_currency),
    UNIQUE (base_currency, quote_currency, effective_at, source)
);

CREATE INDEX IF NOT EXISTS idx_fx_rates_lookup
    ON fx_rates (base_currency, quote_currency, effective_at DESC);
