-- =============================================================================
-- Seed Determinístico (sandbox_lab) - RBAC, Portfólio e Drafts
-- =============================================================================

-- 1. Papéis
INSERT INTO roles (role_code, name, description, is_system) VALUES
    ('admin',    'Administrador', 'Acesso completo à plataforma', TRUE),
    ('manager',  'Gestor',        'Gestão de portfólios e aprovação de drafts', TRUE),
    ('analyst',  'Analista',      'Criação e edição de rascunhos em sandbox_lab', TRUE),
    ('viewer',   'Leitor',        'Consulta de portfólios e referências', TRUE)
ON CONFLICT (role_code) DO NOTHING;

-- 2. Permissões
INSERT INTO permissions (permission_code, description) VALUES
    ('reference:read',    'Ler tabelas de referência (países, moedas, câmbio, idiomas)'),
    ('portfolio:read',    'Ler portfólios e itens'),
    ('portfolio:write',   'Criar e editar portfólios e itens'),
    ('lab_draft:read',    'Ler drafts do sandbox_lab'),
    ('lab_draft:write',   'Criar e editar drafts do sandbox_lab'),
    ('lab_draft:approve', 'Aprovar drafts do sandbox_lab'),
    ('lab_draft:publish', 'Promover drafts aprovados para produção')
ON CONFLICT (permission_code) DO NOTHING;

-- 3. Associação papel -> permissão
INSERT INTO role_permissions (role_code, permission_code) VALUES
    ('admin',   'reference:read'),
    ('admin',   'portfolio:read'),
    ('admin',   'portfolio:write'),
    ('admin',   'lab_draft:read'),
    ('admin',   'lab_draft:write'),
    ('admin',   'lab_draft:approve'),
    ('admin',   'lab_draft:publish'),
    ('manager', 'reference:read'),
    ('manager', 'portfolio:read'),
    ('manager', 'portfolio:write'),
    ('manager', 'lab_draft:read'),
    ('manager', 'lab_draft:approve'),
    ('analyst', 'reference:read'),
    ('analyst', 'portfolio:read'),
    ('analyst', 'lab_draft:read'),
    ('analyst', 'lab_draft:write'),
    ('viewer',  'reference:read'),
    ('viewer',  'portfolio:read')
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- 4. Utilizadores determinísticos (sandbox_lab)
WITH seed_users (id, email, full_name, country_code, preferred_locale) AS (
  VALUES
    ('00000000-0000-4000-8000-000000000001', 'admin@p2027.local',   'Admin Sandbox',   'MZ', 'pt-MZ'),
    ('00000000-0000-4000-8000-000000000002', 'manager@p2027.local', 'Gestor MZ',       'MZ', 'pt-MZ'),
    ('00000000-0000-4000-8000-000000000003', 'analyst@p2027.local', 'Analista US',     'US', 'en-US')
)
INSERT INTO users (id, email, full_name, country_code, preferred_locale, org_unit_id)
SELECT su.id::uuid, su.email, su.full_name, su.country_code, su.preferred_locale, ou.id
FROM seed_users su
JOIN org_units ou ON ou.code = 'ORG_' || su.country_code
ON CONFLICT (id) DO NOTHING;

-- 5. Atribuição de papéis por país
WITH seed_user_roles (user_id, role_code, country_code) AS (
  VALUES
    ('00000000-0000-4000-8000-000000000001', 'admin',   'MZ'),
    ('00000000-0000-4000-8000-000000000001', 'admin',   'US'),
    ('00000000-0000-4000-8000-000000000002', 'manager', 'MZ'),
    ('00000000-0000-4000-8000-000000000003', 'analyst', 'US')
)
INSERT INTO user_roles (user_id, role_code, country_code, org_unit_id)
SELECT sur.user_id::uuid, sur.role_code, sur.country_code, ou.id
FROM seed_user_roles sur
JOIN org_units ou ON ou.code = 'ORG_' || sur.country_code
ON CONFLICT (user_id, role_code, country_code) DO NOTHING;

-- 6. Portfólios iniciais
WITH seed_portfolios (id, code, name, country_code, base_currency_code, default_locale, owner_id, status, budget_amount) AS (
  VALUES
    (
        '00000000-0000-4000-8000-000000000101',
        'PF-MZ-2027',
        'Portfólio Moçambique 2027',
        'MZ', 'MZN', 'pt-MZ',
        '00000000-0000-4000-8000-000000000002',
        'active', 1500000.00
    ),
    (
        '00000000-0000-4000-8000-000000000102',
        'PF-US-2027',
        'US Sandbox Portfolio 2027',
        'US', 'USD', 'en-US',
        '00000000-0000-4000-8000-000000000001',
        'draft', 25000.00
    )
)
INSERT INTO portfolios (
  id, code, name, country_code, base_currency_code,
  default_locale, owner_id, status, budget_amount, org_unit_id
)
SELECT
  sp.id::uuid, sp.code, sp.name, sp.country_code, sp.base_currency_code,
  sp.default_locale, sp.owner_id::uuid, sp.status, sp.budget_amount::numeric, ou.id
FROM seed_portfolios sp
JOIN org_units ou ON ou.code = 'ORG_' || sp.country_code
ON CONFLICT (id) DO NOTHING;

-- 7. Itens de portfólio
INSERT INTO portfolio_items (
    id, portfolio_id, code, title, currency_code, planned_amount, status
) VALUES
    (
        '00000000-0000-4000-8000-000000000201',
        '00000000-0000-4000-8000-000000000101',
        'IT-MZ-001',
        'Iniciativa Piloto Maputo',
        'MZN', 500000.00, 'in_progress'
    ),
    (
        '00000000-0000-4000-8000-000000000202',
        '00000000-0000-4000-8000-000000000102',
        'IT-US-001',
        'Initial USD Benchmark',
        'USD', 10000.00, 'planned'
    )
ON CONFLICT (id) DO NOTHING;

-- 8. Drafts do sandbox_lab
INSERT INTO lab_drafts (
    id, portfolio_id, author_id, data_boundary, title,
    payload, currency_code, locale_code, status
) VALUES
    (
        '00000000-0000-4000-8000-000000000301',
        '00000000-0000-4000-8000-000000000101',
        '00000000-0000-4000-8000-000000000003',
        'sandbox_lab',
        'Proposta de novo item (sandbox)',
        '{"source":"sandbox_seed","note":"Draft inicial para validação do guardrail"}'::jsonb,
        'MZN', 'pt-MZ', 'draft'
    )
ON CONFLICT (id) DO NOTHING;
