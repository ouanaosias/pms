-- =============================================================================
-- Seed Determinístico (sandbox_lab) - 2 países, 2+ locales, 2 moedas ISO 4217
-- =============================================================================

INSERT INTO currencies (currency_code, numeric_code, name, minor_unit) VALUES
    ('MZN', '943', 'Metical Moçambicano', 2),
    ('USD', '840', 'Dólar Americano', 2)
ON CONFLICT (currency_code) DO NOTHING;

INSERT INTO locales (locale_code, language_tag, fallback_locale) VALUES
    ('en-US', 'en', NULL),
    ('pt',    'pt', 'en-US'),
    ('pt-MZ', 'pt', 'pt')
ON CONFLICT (locale_code) DO NOTHING;

INSERT INTO countries (
    country_code, name, default_locale, default_currency_code,
    default_timezone, data_residency_region, log_retention_days
) VALUES
    ('MZ', 'Moçambique',     'pt-MZ', 'MZN', 'Africa/Maputo',    'mz-onprem-01', 365),
    ('US', 'Estados Unidos', 'en-US', 'USD', 'America/New_York', 'us-onprem-01', 365)
ON CONFLICT (country_code) DO NOTHING;

INSERT INTO fx_rates (base_currency, quote_currency, rate, source, effective_at) VALUES
    ('USD', 'MZN', 63.85000000, 'seed_sandbox', '2026-01-01T00:00:00Z'),
    ('MZN', 'USD',  0.01566171, 'seed_sandbox', '2026-01-01T00:00:00Z')
ON CONFLICT (base_currency, quote_currency, effective_at, source) DO NOTHING;

INSERT INTO org_units (
    code,
    name,
    country_code,
    default_locale,
    base_currency_code,
    is_active
)
SELECT
    'ORG_' || c.country_code,
    'Unidade Padrão — ' || c.name,
    c.country_code,
    c.default_locale,
    c.default_currency_code,
    TRUE
FROM countries c
ON CONFLICT (code) DO NOTHING;
