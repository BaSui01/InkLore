# InkLore Backend Postman Collections & API Automation

This directory holds Postman Collection v2.1 JSON artifacts and environment templates for exploring and verifying the InkLore Go API.

## Directory Contents

- `collections/InkLore Backend API.postman_collection.json` — Full endpoint reference catalog (`304` requests across `10` domain folders) synthesized from `docs/system-design/api/openapi.json` plus mounted Go runtime routes.
- `collections/InkLore API Automation Suite.postman_collection.json` — Stateful end-to-end automated regression suite (`407` requests across `13` folders) with OpenAPI Ajv JSON Schema assertions covering:
  - Health, readiness, 404/405 contract errors, SLA latency thresholds, and envelope checks
  - Auth lifecycle (register, profile CAS, WS ticket, cross-audience RBAC, admin login, CSRF, password change & token revocation, refresh token rotation & reuse replay family revocation, logout)
  - Platform observability & operations (resumable upload/download/abort/delete, read-only MCP Key permissions & revocation, tenant member provisioning, NDJSON log export)
  - Content, Outline, Worldview, Inspiration, Compliance, Agent, and LLM governance flows (novel archive/restore, org reorder, atomic novel copy, chapter diff/rollback, outline scene & clue transitions, worldview relations/graph/real fact commit/supersede/retract, inspiration styles, same-tenant compliance rule-set/rule/publish/scan/issue decisions/review receipt & gated export, LLM billing-group CRUD & route simulate)
  - Security & strict boundary checks (cross-owner IDOR isolation, idempotency replay/conflict, oversized/invalid input rejection, tampered JWT, missing CSRF, unsupported upload MIME/purpose)
  - W3C `traceparent` + `X-Request-ID` propagation, malformed trace sanitization, unified log trace correlation & secret redaction, and Prometheus DB/runtime telemetry
  - Teardown & cleanup of ephemeral test resources
- `environments/Local Dev.postman_environment.json` — Local environment template with zero hardcoded secrets (`admin_*` and runtime tokens remain empty on disk).

## Companion Verification Scripts

- `scripts/check-postman-coverage.mjs` — Computes unique route coverage across all `302` mounted runtime routes (`302 / 302 = 100%` zero-spend across Postman + companion scripts) and all `304` OpenAPI reference declarations (`304 / 304 = 100%`, explicitly including the 2 unmounted OpenAPI-only routes `POST /v1/agents/diagnostics` and `GET /v1/agents/diagnostics/:run_id` covered via `404` drift probes), checks for phantom routes, and enforces `--min-coverage` (default `100%`).
- `scripts/verify-api-concurrency.mjs` — Parallel CAS conflict (`1x 200 + 1x 409`), parallel `Idempotency-Key` race, and Prometheus DB pool health.
- `scripts/verify-api-protocols-and-perf.mjs` — Real WebSocket `/v1/platform/events` handshake + single-use ticket/Origin checks + live Outbox notification delivery, N+1 SQL query bound assertions, 20-way concurrent burst P95 check, and `429 auth.rate_limited` login rate-limit check.
- `scripts/verify-llm-stub-flow.mjs` — Zero-cost local OpenAI-compatible HTTP Stub on `127.0.0.1:0` verifying `/v1/llm/upstream-models` SSRF guard (`422`), `/v1/llm/channels/test` (healthy & 503), and catalog CRUD + `routes/simulate` with strict cleanup.
- `scripts/verify-core-business-e2e.mjs` — Zero-spend 7-flow deep core business E2E driven by a programmable local OpenAI/Image/Embedding stub in an isolated tenant: LLM fault failover (`503 -> 200`) + circuit breakers + wallet settlement + zero-balance `429` guard; image generation -> `platform_files` -> PNG download/delete; knowledge chunking + 1536-dim `pgvector` embedding + hybrid RAG search; Agent `ask_user` human-in-the-loop + artifact + SSE `Last-Event-ID` replay; Agent `novel_chapter_delete` high-risk approval (reject & approve); AI Novel Guide multi-turn interview (`start -> GET -> answers -> proposed`); and Inspiration async worker full consumption -> report `200 OK`.
- `scripts/verify-domain-workflows-e2e.mjs` — Zero-spend 6-flow deep domain workflow & security boundary E2E: Inspiration deconstruction + exact evidence offset validation + nil-evidence card + adoption/revoke; Compliance scan -> report -> rewrite -> ignore/reopen -> review -> gated export; Content diff/rollback/confirm + Worldview entity (`aliases: []`) + fact commit/supersede/retract; Outline clue state transitions (`planted -> revealed`) + events + pacing + cross-volume `422` guard + same-volume rebind/reorder; Agent approval security boundaries (`arguments_hash` mismatch, `source_changed 409` committed run/node failure, run cancel); and optional server-log assertion verifying zero `agent receipt recovery failed` or `inspiration analysis worker cycle failed` lines.
- `scripts/verify-mcp-and-auth-e2e.mjs` — Zero-spend verification of real `/v1/mcp` Streamable HTTP (`initialize`, `notifications/initialized`, `tools/list`, `tools/call` `ops_health`, MCP API key create/revoke -> `401`) and real multi-tenant `POST /v1/auth/switch-tenant` (`200 OK` + CSRF + `/v1/auth/me`) across isolated tenants, preserving original `platform_mcp_settings`.
- `scripts/run-pg-integration-tests.mjs` — Spins up ephemeral PostgreSQL database `inklore_ci`, runs full `cmd/migrate`, executes OpsMCP, `MAIL_AUTH_PG_TEST=1` real PostgreSQL + Redis + TLS SMTP mail-auth (`TestEmailPostgresSMTPAndResendAuthentication`), `AGENT_QUESTION_PG_TEST=1`, Compliance Rewrite / Agent Usage / LLM Secrets PG tests, and `INKLORE_GATEWAY_INTEGRATION=1` Postgres + Redis integration suites with zero skipped PG suites, and drops `inklore_ci` cleanly in `finally`.
- `scripts/run-frontend-e2e.mjs` — Isolated Playwright real-browser E2E (`frontend/e2e/creator.spec.ts` and `frontend/e2e/admin.spec.ts`, 10 tests: 5 Creator + 5 Admin, covering unauth gates, cross-audience isolation, Create Novel dialog persistence, seeded Outline & Worldview domain data rendering, chapter save across reload, and Admin `/users` + `/logs` real data verification) spinning up ephemeral Go API (`29088`) + Creator Vite (`29100`) + Admin Vite (`29101`) using local Chromium (`0` runtime UI dependencies added).
- `scripts/verify-live-llm-e2e.mjs` — Opt-in real-gateway LLM E2E (`gpt-6-luna` `responses` + `decision` probes, Agent preferences/learn, real SSE Agent Run -> `succeeded` + artifacts + audit detail, cancel/force-cancel, inspiration analyses & report guard, compliance rewrites/reports guard, LLM usage verification) with full cleanup; excluded from CI `--all` so default automated runs remain zero-spend.

## Importing into Postman Desktop / Web

1. Import `postman/collections/InkLore Backend API.postman_collection.json` (or the automation suite).
2. Import `postman/environments/Local Dev.postman_environment.json` and select **Local Dev** as the active environment.
3. Never save real admin passwords or tokens back into `Local Dev.postman_environment.json`.

## Running Automated Tests Locally or in CI

Start PostgreSQL, Redis, and the Go backend first (default `http://127.0.0.1:29080` or an isolated test port), then run:

```bash
# Run full zero-spend suite (100% coverage gate + 407 Postman requests + concurrency + WS/N+1/rate-limit + local LLM stub)
node scripts/run-postman-tests.mjs --base-url http://127.0.0.1:29080 --all

# Export scrubbed JUnit & JSON reports for CI (strips all auth/cookies/headers/bodies & asserts zero secret leaks)
node scripts/run-postman-tests.mjs --base-url http://127.0.0.1:29080 --all --report-dir tmp/postman-reports

# Opt-in live LLM gateway E2E (requires configured gpt-6-luna / provider key in target tenant)
node scripts/run-postman-tests.mjs --base-url http://127.0.0.1:29080 --all --with-live-llm
```

PowerShell wrapper (backwards-compatible):

```powershell
pwsh -NoProfile -File scripts/run-postman-tests.ps1 -BaseUrl "http://127.0.0.1:29080" -All -ReportDir "tmp/postman-reports"
pwsh -NoProfile -File scripts/run-postman-tests.ps1 -BaseUrl "http://127.0.0.1:29080" -All -WithLiveLLM
```

Or via `Makefile`:

```sh
make test-guardrails
make postman-coverage
make postman-test
make core-business-e2e
make domain-workflows-e2e
make mcp-auth-e2e
make pg-integration-test
make frontend-e2e
make postman-test-live-llm
```

You can also chain deep E2E checks directly onto `run-postman-tests.mjs`:

```bash
node scripts/run-postman-tests.mjs --base-url http://127.0.0.1:29080 --all --with-deep-e2e
```

## Regenerating Collections After Route / Schema Changes

```sh
make postman-generate
make postman-coverage
```

## Credential Handling & CI Integration

- `scripts/run-postman-tests.mjs` reads `.env` credentials strictly in process memory and writes transient run variables to a `0600` temp file in `os.tmpdir()` (never via CLI args, removed in `finally`). If `.env` admin credentials do not authenticate against the running DB, it provisions an isolated non-root test operator tenant via `go run ./cmd/admin bootstrap`.
- **Zero-spend default runs**: Standard `--all` / CI runs never hit external paid APIs; LLM probing and catalog tests talk exclusively to the ephemeral `127.0.0.1` stub unless `--with-live-llm` / `-WithLiveLLM` is explicitly passed.
- **Static & Unit Guardrails**: `make test-guardrails` (and `pwsh scripts/check.ps1 -IncludeGuardrails`) enforces `cmd/archguard` (`G1`/`G2`/`G3`/`G5` architecture + `G6` LLM env prohibition + `G7` legacy LLM protocol ban + `G8` `errors.Is` call-target check), core platform security/transactional unit tests (`identity`, `idempotency`, `cursor`, `strictjson`, `timeutil`, `uow`, `files`), domain & OpsMCP route/read-only parity tests (`compliance`, `outline`, `worldview`, `inspiration`, `agent`, `opsmcp`), and the `100%` Postman coverage gate.
- **GitHub Actions CI**: Integrated into `.github/workflows/isolated-integration.yml` (`postgres-redis` runs `archguard` + `-race` guardrail suites; `api-postman-e2e` runs `--all --with-deep-e2e` with sanitized JUnit & JSON report artifact uploads).
