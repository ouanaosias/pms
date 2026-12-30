BEGIN;

CREATE TABLE IF NOT EXISTS org_units (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code               VARCHAR(32) NOT NULL UNIQUE,
    name               TEXT NOT NULL,
    country_code       CHAR(2) NOT NULL REFERENCES countries(country_code),
    default_locale     VARCHAR(16) NOT NULL REFERENCES locales(locale_code),
    base_currency_code CHAR(3) NOT NULL REFERENCES currencies(currency_code),
    is_active          BOOLEAN NOT NULL DEFAULT TRUE,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_org_units_country_active
    ON org_units (country_code, is_active);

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

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS org_unit_id UUID REFERENCES org_units(id);

ALTER TABLE user_roles
    ADD COLUMN IF NOT EXISTS org_unit_id UUID REFERENCES org_units(id);

ALTER TABLE portfolios
    ADD COLUMN IF NOT EXISTS org_unit_id UUID REFERENCES org_units(id);

UPDATE users u
SET org_unit_id = ou.id
FROM org_units ou
WHERE ou.code = 'ORG_' || u.country_code
  AND u.org_unit_id IS NULL;

UPDATE user_roles ur
SET org_unit_id = ou.id
FROM org_units ou
WHERE ou.code = 'ORG_' || ur.country_code
  AND ur.org_unit_id IS NULL;

UPDATE portfolios p
SET org_unit_id = ou.id
FROM org_units ou
WHERE ou.code = 'ORG_' || p.country_code
  AND p.org_unit_id IS NULL;

ALTER TABLE users
    ALTER COLUMN org_unit_id SET NOT NULL;

ALTER TABLE user_roles
    ALTER COLUMN org_unit_id SET NOT NULL;

ALTER TABLE portfolios
    ALTER COLUMN org_unit_id SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_users_org_unit
    ON users (org_unit_id, is_active);

CREATE INDEX IF NOT EXISTS idx_user_roles_org_unit_role
    ON user_roles (org_unit_id, role_code);

CREATE INDEX IF NOT EXISTS idx_portfolios_org_unit_order
    ON portfolios (org_unit_id, code, id);

COMMIT;
