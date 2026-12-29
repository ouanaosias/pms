## PMS MVP (`v0.1.0-mvp.1`) — Programa 2027

Release de referência da API e domínio do PMS sobre o *commit* `f809711` (`f80971108f7b4ad60f842869094baadd1c13805a`) em `main` (`origin/main` sincronizado), com a *tag* anotada `v0.1.0-mvp.1` (`a901b4dc84857ed3e683348f044f95f17d33ef77`) e integração validada contra **PostgreSQL**, **Redis** e **MinIO** (`p2027-postgres-dev`, `p2027-redis-dev`, `p2027-minio-dev`).

### Resumo de mudanças
- **Portfolios (`425ef66`):** paginação determinística (`offset` e `cursor`), ordenação estável, isolamento multi-tenant por `country_code` e índice composto em `db/migrations/004_portfolios_pagination_index.sql`.
- **Lab Drafts (`03b8a5b` e `f809711`):** migração `db/migrations/005_lab_drafts_version.sql` (`version`, `storage_key`), máquina de estados (`ALLOWED_TRANSITIONS`), permissões granulares (`TRANSITION_PERMISSION`), bloqueio otimista (`409` via `checkOptimisticVersion`), ligação às rotas HTTP (`src/routes/domain.ts`) e *rollback* controlado de artefactos no MinIO (`p2027-pms-dev` via `DeleteObjectCommand`).
- **Autenticação e segurança (`f809711`):** rotação JWT baseada em `kid` com janela de sobreposição, revogação de `jti` no Redis e `POST /auth/logout` com bloqueio imediato de reuso.
- **Observabilidade (`5a6eedf`):** propagação e eco de `x-request-id` em respostas de sucesso e erro, logs estruturados sem PII/tokens e grupos de alerta `pms-mvp-slo` e `pms-security-guardrails` em `monitoring/pms-slo-alerts.yml` (sem regressões neste ciclo).

### Validação E2E e guardrails
- `npm run build` — OK (`tsc` sem erros).
- `npm run test:jwt-rotation` — OK (chave `N+1`, `N` transitório, expirado e revogado).
- Guardrails de domínio (`test:rbac`, `test:lab-draft-guard`, `test:lab-draft-machine`, `test:portfolio-integrity`, `test:i18n-multicurrency`) — OK.
- `npm run test:api` (`src/tests/e2e/api.test.ts`) — OK:
  - `GET /portfolios` sem token em `401` com eco exato de `x-request-id`; bloqueio `403` cross-tenant; paginação `200` e validação `400`.
  - `lab_drafts` com respostas `422` (transição inválida), `403` (RBAC), `409` (conflito de versão) e `200`.
  - `POST /auth/login` (`400`/`401`/`200`), `POST /auth/logout` (`200`), reuso bloqueado em `401` e repetição de logout em `401`.
  - Upload/leitura no MinIO (`POST /api/v1/files` `201`, `GET /api/v1/files/:key` `200`).

### Nota de rollback
- **Alvo de reversão:** regressar o *deploy* da aplicação para `03b8a5b` (ou tag anterior aprovada), mantendo `p2027-postgres-dev`, `p2027-redis-dev` e `p2027-minio-dev` ativos.
- **Base de dados (004 / 005):** não executar *drop* imediato de índices/colunas durante o incidente; aplicar reversão de schema apenas após *snapshot* confirmado.
- **Auth e Redis:** não limpar em massa o prefixo de revogação JTI salvo comprometimento de chaves; em falha de rotação `kid`, repor o *keyring* anterior e reiniciar a instância.
- **Storage (MinIO):** não remover objetos em lote; auditar órfãos apenas após travar escritas concorrentes de `lab_drafts`.
- **Pós-rollback:** confirmar `GET /health` (`200`), eco de `x-request-id` em `GET /portfolios` (`401`), `npm run test:jwt-rotation`, `npm run test:api` e regras ativas sem `lastError` no Prometheus.

### Pendências operacionais fora do código
- Confirmar o *run* verde do GitHub Actions em `f809711`.
- Risco conhecido para revisão pós-MVP: `isTokenRevoked` em `src/auth.ts` faz *fail-open* (`return false`) em erro de ligação ao Redis.
- No ambiente de monitorização ativo, concluir o *scrape* autenticado de `/metrics` (`credentials_file` / `OBS_METRICS_TOKEN`) e a revisão da política de amostragem de `5xx` no coletor OTel.