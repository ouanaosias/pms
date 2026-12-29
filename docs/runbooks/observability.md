# Runbook de Observabilidade — PMS MVP

## #5xx-burn
1. Consultar `GET /metrics` com `Authorization: Bearer $OBS_METRICS_TOKEN` (ou cabeçalho `x-metrics-token`).
2. Filtrar logs JSON por `request_id` e verificar se o pico coincide com o último *deploy* em `main`.
3. Confirmar `guardrail_denials_total` e falhas recentes em `POST /auth/login` ou rotas de domínio.

## #latency-p95
1. Validar `http_request_duration_ms_bucket` em `GET /portfolios`.
2. Inspeccionar *spans* lentos (`>= OBS_SLOW_DEP_MS`), paginação, filtros (`country_code`) e contenção de conexões no PostgreSQL.

## #deps
- **postgres:** conexões ativas, *locks* e falhas de migração/consulta.
- **redis:** latência, memória e impacto em cache/revogação.
- **s3:** acessibilidade do *endpoint*, credenciais do bucket `p2027-pms-dev` e estado das imagens Chainguard.
