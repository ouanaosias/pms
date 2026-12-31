CREATE SCHEMA IF NOT EXISTS billing;

CREATE TABLE IF NOT EXISTS billing.plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL,
  org_unit_code text NOT NULL,
  name text NOT NULL,
  currency text NOT NULL,
  price_cents integer NOT NULL CHECK (price_cents >= 0),
  interval_unit text NOT NULL CHECK (interval_unit IN ('month', 'year', 'lifetime', 'free')),
  quota_limit integer NULL CHECK (quota_limit IS NULL OR quota_limit >= 0),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_unit_code, code)
);

CREATE TABLE IF NOT EXISTS billing.subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_unit_code text NOT NULL,
  user_id uuid NULL,
  plan_id uuid NOT NULL REFERENCES billing.plans(id),
  target_slug text NULL,
  status text NOT NULL CHECK (status IN ('active', 'past_due', 'canceled', 'refunded', 'chargeback')),
  current_period_end timestamptz NULL,
  grace_period_until timestamptz NULL,
  external_ref text NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_billing_subs_lookup
  ON billing.subscriptions (org_unit_code, user_id, status);

CREATE TABLE IF NOT EXISTS billing.item_licenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_unit_code text NOT NULL,
  user_id uuid NOT NULL,
  item_slug text NOT NULL,
  status text NOT NULL CHECK (status IN ('active', 'revoked', 'refunded', 'chargeback')),
  tx_id text NOT NULL UNIQUE,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz NULL
);

CREATE INDEX IF NOT EXISTS idx_billing_licenses_lookup
  ON billing.item_licenses (org_unit_code, user_id, item_slug, status);

CREATE TABLE IF NOT EXISTS billing.quota_usage (
  org_unit_code text NOT NULL,
  user_id uuid NOT NULL,
  period_key text NOT NULL,
  consumed integer NOT NULL DEFAULT 0 CHECK (consumed >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_unit_code, user_id, period_key)
);

CREATE TABLE IF NOT EXISTS billing.webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL,
  event_id text NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, event_id)
);