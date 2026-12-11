# InkLore Backend Postman Collections & API Automation

This directory holds Postman Collection v2.1 JSON artifacts and environment templates for exploring and verifying the InkLore Go API.

## Directory Contents

- `collections/InkLore Backend API.postman_collection.json` — Full endpoint reference catalog (`303` requests across `10` domain folders) synthesized from `docs/system-design/api/openapi.json` plus mounted Go runtime routes.
- `collections/InkLore API Automation Suite.postman_collection.json` — Stateful end-to-end automated regression suite (`154` requests across `13` folders) covering:
  - Health, readiness, 404/405 contract errors, SLA latency thresholds, and envelope checks
  - Auth lifecycle (register, profile CAS, WS ticket, cross-audience RBAC, admin login, CSRF, refresh token rotation, logout, revoked token rejection)
  - Platform observability & resumable file upload lifecycle (initiate -> session -> part upload -> complete -> metadata -> download -> soft-delete)
  - Content, Outline, Worldview, Inspiration, Compliance, Agent, and LLM governance flows (novel archive/restore state guard, chapter diff/rollback, clue transition state machine, worldview relations & fact checks)
  - Security & strict boundary checks (cross-owner IDOR isolation, idempotency replay/conflict, oversized/invalid input rejection, tampered JWT, missing CSRF, unsupported upload MIME/purpose)
  - W3C `traceparent` + `X-Request-ID` propagation, malformed trace sanitization, unified log trace correlation & secret redaction, and Prometheus DB/runtime telemetry
  - Teardown & cleanup of ephemeral resources
- `environments/Local Dev.postman_environment.json` — Local environment template with zero hardcoded secrets (`admin_*` and runtime tokens remain empty on disk).

## Importing into Postman Desktop / Web

1. Import `postman/collections/InkLore Backend API.postman_collection.json` (or the automation suite).
2. Import `postman/environments/Local Dev.postman_environment.json` and select **Local Dev** as the active environment.
3. Never save real admin passwords or tokens back into `Local Dev.postman_environment.json`.

## Running Automated Tests Locally or in CI

Start PostgreSQL, Redis, and the Go backend first (default `http://127.0.0.1:29080` or an isolated test port), then run:

```powershell
# Run full Postman automation suite + real concurrency CAS/idempotency race verification
pwsh -NoProfile -File scripts/run-postman-tests.ps1 -BaseUrl "http://127.0.0.1:29080" -WithConcurrency

# Export sanitized JUnit & JSON reports for CI (strips all request/response headers and bodies)
pwsh -NoProfile -File scripts/run-postman-tests.ps1 -BaseUrl "http://127.0.0.1:29080" -WithConcurrency -ReportDir "tmp/postman-reports"
```

Or via `Makefile`:

```sh
make postman-test
```

## Regenerating Collections After Route / Schema Changes

```sh
make postman-generate
```

## Credential Handling & Intentional Exclusions

- `scripts/run-postman-tests.ps1` reads `.env` credentials strictly in process memory (`DEV_ADMIN_*` / `CREATOR_ORIGIN`) without printing them. If `.env` admin credentials do not authenticate against the running DB, it provisions an isolated non-root test operator tenant via `go run ./cmd/admin bootstrap` instead of touching any existing `root` account.
- **No paid LLM calls**: Automated runs do not trigger paid upstream model generation, embedding, or web-search provider spend.
- **Privileged `super_admin` endpoints**: `GET /v1/platform/tenants` and `GET /v1/platform/mail-settings` assert `200` when authenticated as `super_admin`, or `403 auth.forbidden` for non-super test operators.
- **Offline Postman CLI**: Built and verified for Postman CLI (`v1.26.0+`) using v2.1 JSON collections with zero cloud login required.
