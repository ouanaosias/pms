# Runbook de Observabilidade — PMS (MVP Programa 2027)

## Falhas de login e bloqueios lab_draft

### Métricas e rótulos de baixa cardinalidade

- `auth_login_failures_total{reason}`:
  - `missing_fields` — payload sem `email` ou `password` (`400`).
  - `inactive_or_missing` — utilizador inexistente, inativo ou sem `password_hash` (`401`).
  - `invalid_credentials` — senha inválida (`401`).
- `lab_draft_blocks_total{reason}`:
  - `forbidden` — utilizador autenticado sem permissão RBAC (`403`).

### Passos de triagem

1. Filtrar os logs estruturados JSON pelo evento `http_request_completed` (`status_code` `401`/`403`).
2. Correlacionar as ocorrências pelo `request_id` (ecoado no header `x-request-id` e propagado para S3/OTel).
3. Agrupar por `tenant_id` (jurisdição `country_code`) para identificar se o pico é isolado num país ou global.
4. Verificar se há clientes desatualizados, tentativa de força bruta ou atribuição incorreta de papéis em `user_roles` / `role_permissions`.
5. Caso o token tenha sido comprometido, revogá-lo via `POST /auth/logout` (grava `revoked:jti:<jti>` em Redis com TTL restante).
