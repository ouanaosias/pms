# Runbook de Observabilidade — PMS (MVP Programa 2027)

## 5xx burn

### Sintoma
Alerta `PmsHighErrorRateBurnFast` ativo quando a taxa de respostas `5xx` ultrapassa 5% em 5 minutos.

### Triagem
1. Filtrar logs estruturados JSON por `event="http_request_completed"` e `status_code>=500`.
2. Correlacionar via `request_id` (`x-request-id`) e `tenant_id`.
3. Verificar disponibilidade de PostgreSQL, Redis e MinIO/S3 via `GET /health`.

## Latency p95

### Sintoma
Alerta `PmsHighLatencyP95` ativo quando o p95 de `http_request_duration_ms_bucket` excede 500ms em 10 minutos.

### Triagem
1. Filtrar logs JSON por `event="dependency_slow"` para identificar o gargalo (`postgres`, `redis`, `s3`).
2. Analisar spans OpenTelemetry (quando `OTEL_EXPORTER_OTLP_ENDPOINT` estiver ativo).

## Deps

### Sintoma
Alerta `PmsDependencyErrorsHigh` ativo quando `dependency_calls_total{status="error"}` excede 0.1/s.

### Triagem
1. Filtrar logs JSON por `event="dependency_error"` e verificar `dependency` e `operation`.
2. Confirmar saúde dos containers/serviços externos e credenciais (`DATABASE_URL`, `REDIS_URL`, `S3_*`).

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
