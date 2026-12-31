BEGIN;

-- 1. Registar o papel external_explorer de forma idempotente
INSERT INTO public.roles (role_code, name, description, is_system)
VALUES (
  'external_explorer',
  'Explorador Externo',
  'Leitura de portfolios e referencias publicas',
  false
)
ON CONFLICT (role_code) DO UPDATE
SET
  name = EXCLUDED.name,
  description = EXCLUDED.description;

-- 2. Associar permissoes de leitura (portfolio:read e reference:read)
INSERT INTO public.role_permissions (role_code, permission_code)
SELECT 'external_explorer', perm.permission_code
FROM public.permissions perm
WHERE perm.permission_code IN ('portfolio:read', 'reference:read')
ON CONFLICT (role_code, permission_code) DO NOTHING;

COMMIT;