#!/usr/bin/env python3
"""Wave 5 LLM Gateway & Billing E2E Verification Driver & HTTP Acceptance.

Can run in two modes:
1. `--with-stack`: Creates disposable `inklore_e2e` PostgreSQL DB, runs migrations,
   builds & starts `cmd/server` + Vite preview (Creator 3000 & Admin 3001), executes
   HTTP/API + Chromium browser E2E, then cleans up processes and drops `inklore_e2e`.
2. Default (external stack): Runs against already-started server/frontends using
   `E2E_API_URL`, `E2E_ADMIN_EMAIL`, `E2E_ADMIN_PASSWORD`, etc.
"""
import argparse
import json
import os
import secrets
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
CREATOR_ORIGIN = os.getenv("E2E_CREATOR_ORIGIN", "http://127.0.0.1:3000").rstrip("/")
ADMIN_ORIGIN = os.getenv("E2E_ADMIN_ORIGIN", "http://127.0.0.1:3001").rstrip("/")


def check(condition, message):
    if not condition:
        raise AssertionError(message)


def call(base, path, method="GET", body=None, token=None, origin=None, key=None):
    headers = {"Accept": "application/json"}
    data = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body, separators=(",", ":")).encode("utf-8")
    if token:
        headers["Authorization"] = "Bearer " + token
    if origin:
        headers["Origin"] = origin
    if key:
        headers["Idempotency-Key"] = key
    req = urllib.request.Request(base + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=15) as res:
            raw = res.read(2 * 1024 * 1024)
            return res.status, json.loads(raw)
    except urllib.error.HTTPError as err:
        raw = err.read(2 * 1024 * 1024)
        try:
            return err.code, json.loads(raw)
        except (ValueError, UnicodeError):
            return err.code, {}


def require(base, path, status, *, method="GET", body=None, token=None, origin=None, key=None):
    got, result = call(base, path, method, body, token, origin, key)
    check(
        got == status,
        f"{method} {path}: expected HTTP {status}, got {got}, code={result.get('code', 'unknown')}",
    )
    if status < 300:
        check(result.get("code") == "ok", f"{path}: invalid success envelope")
        return result["data"]
    return result


def wait_http_ok(url, proc_to_watch=None, timeout_sec=60):
    deadline = time.time() + timeout_sec
    while time.time() < deadline:
        if proc_to_watch is not None and proc_to_watch.poll() is not None:
            raise RuntimeError(f"Process exited prematurely with code {proc_to_watch.returncode} while waiting for {url}")
        try:
            with urllib.request.urlopen(url, timeout=2) as res:
                if 200 <= res.status < 400:
                    return
        except Exception:
            pass
        time.sleep(1)
    raise TimeoutError(f"Timed out waiting for {url}")


def docker_psql(pg_container, pg_user, db_name, sql):
    cmd = [
        "docker", "exec", "-i", pg_container,
        "psql", "-U", pg_user, "-d", db_name, "-v", "ON_ERROR_STOP=1", "-c", sql,
    ]
    subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)


def docker_redis_flush(redis_container, redis_db):
    cmd = ["docker", "exec", redis_container, "redis-cli", "-n", str(redis_db), "FLUSHDB"]
    subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)


def kill_proc_tree(proc):
    if proc is None or proc.poll() is not None:
        return
    if os.name == "nt":
        subprocess.run(
            ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    else:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


def run_http_pre_browser(base, admin_email, admin_password, creator_email, creator_password, fixture_path):
    run_suffix = secrets.token_hex(6)

    # 1. Fail-closed unauthenticated checks
    require(base, "/v1/llm/providers", 401)
    require(base, "/v1/llm/creator/wallet", 401)
    require(base, "/v1/llm/billing-groups", 401)
    require(base, "/v1/llm/wallets", 401)

    # 2. Register Creator & login Admin on Creator's tenant
    creator = require(
        base, "/v1/auth/register", 200, method="POST", origin=CREATOR_ORIGIN,
        body={"email": creator_email, "password": creator_password, "pen_name": "E2ECreator"},
    )
    creator_token = creator["access_token"]
    creator_user_id = creator["principal"]["user_id"]
    tenant_id = creator["principal"]["tenant_id"]

    admin = require(
        base, "/v1/auth/login", 200, method="POST", origin=ADMIN_ORIGIN,
        body={"email": admin_email, "password": admin_password, "audience": "admin", "tenant_id": tenant_id},
    )
    admin_token = admin["access_token"]
    check(admin["principal"]["tenant_id"] == tenant_id, "Admin root tenant projection mismatch")

    # 3. Create Novel & Agent Definition so Creator Workbench can open /editor & enable Send once models exist
    novel = require(
        base, "/v1/content/novels", 201, method="POST", token=creator_token,
        key=str(uuid.uuid4()), origin=CREATOR_ORIGIN,
        body={
            "title": "Wave5 E2E Novel",
            "summary": "Disposable Wave5 verification novel",
            "category": "fantasy",
            "target_words": 50000,
        },
    )
    novel_id = novel["id"]

    definition_title = "Wave5 Architect " + run_suffix
    definition = require(
        base, "/v1/agents/definitions", 201, method="POST", token=admin_token,
        origin=ADMIN_ORIGIN, key=str(uuid.uuid4()),
        body={
            "definition_key": "wave5_arch_" + run_suffix,
            "title": definition_title,
            "enabled": True,
            "system_instruction": "Assist with outline safely in Wave 5 E2E.",
            "tool_version_ids": [],
            "task_kinds": ["outline_suggest"],
        },
    )

    # 4. Creator initial models & wallet (no fake "default" model!)
    initial_models = require(base, "/v1/llm/models", 200, token=creator_token)
    check(initial_models.get("items") == [], f"Expected empty models list initially, got {initial_models}")

    # Before Admin configures tenant budget & billing group, creator wallet fails closed (429 llm.budget_not_configured)
    wallet_err = require(base, "/v1/llm/creator/wallet", 429, token=creator_token)
    check(wallet_err.get("code") == "llm.budget_not_configured", f"Unexpected pre-budget wallet error code: {wallet_err}")
    budget_err = require(base, "/v1/llm/budget", 429, token=admin_token)
    check(budget_err.get("code") == "llm.budget_not_configured", f"Unexpected pre-budget error code: {budget_err}")
    put_budget_code, put_budget_body = call(
        base, "/v1/llm/budget", method="PUT", token=admin_token, origin=ADMIN_ORIGIN,
        key=str(uuid.uuid4()),
        body={"expected_revision": 1, "daily_limit_micros": 100000000, "usd_to_cny_rate": 7.2},
    )
    check(
        put_budget_code == 429 and put_budget_body.get("code") == "llm.budget_not_configured",
        f"Expected HTTP 429 llm.budget_not_configured before provisioning, got {put_budget_code} ({put_budget_body})",
    )
    print("HTTP Pre-Check: unauthenticated gates, empty models (no fake default), and fail-closed pre-budget wallet passed.")

    # 5. Negative single-standard & ternary & upstream-models & billingexpr checks
    for legacy_proto in ("deepseek", "ollama", "gemini_openai"):
        code, _ = call(
            base, "/v1/llm/providers", method="POST", token=admin_token, origin=ADMIN_ORIGIN,
            key=str(uuid.uuid4()),
            body={"code": f"bad_{legacy_proto}", "title": "Bad", "protocol": legacy_proto, "enabled": True},
        )
        check(code in (400, 422), f"Legacy protocol {legacy_proto} was not rejected: HTTP {code}")

    code, _ = call(
        base, "/v1/llm/upstream-models", method="POST", token=admin_token, origin=ADMIN_ORIGIN,
        body={"protocol": "openai", "base_url": "http://127.0.0.1:19999", "api_key": "sk-test-probe"},
    )
    check(code in (400, 422, 502), f"Local HTTP upstream-models probe did not fail closed: HTTP {code}")

    preview_ok = require(
        base, "/v1/llm/pricing/preview", 200, method="POST", token=admin_token, origin=ADMIN_ORIGIN,
        body={
            "expr_source": 'v1:tier("base", p*3 + cr*0.3 + c*15)',
            "protocol": "anthropic",
            "input_tokens": 100000,
            "output_tokens": 2000,
            "cached_input_tokens": 20000,
            "group_ratio": 0.8,
            "usd_to_cny_rate": 7.2,
        },
    )
    check(preview_ok["valid"] is True and preview_ok["matched_tier"] == "base", "Pricing preview response invalid")
    check(preview_ok["base_nano_usd"] > 0 and preview_ok["final_nano_usd"] > 0, "Pricing preview cost must be > 0")

    bad_expr_code, _ = call(
        base, "/v1/llm/pricing/preview", method="POST", token=admin_token, origin=ADMIN_ORIGIN,
        body={"expr_source": "v1:((invalid_syntax", "protocol": "openai", "input_tokens": 100, "output_tokens": 10},
    )
    check(bad_expr_code in (400, 422), f"Invalid billingexpr syntax did not fail closed: HTTP {bad_expr_code}")
    print("HTTP Negative/Dry-Run Checks: legacy protocol rejection, SSRF/HTTP upstream block, and billingexpr preview passed.")

    fd = os.open(str(fixture_path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(
            {
                "creator_email": creator_email,
                "creator_password": creator_password,
                "creator_user_id": creator_user_id,
                "admin_email": admin_email,
                "admin_password": admin_password,
                "tenant_id": tenant_id,
                "novel_id": novel_id,
                "definition_id": definition["id"],
                "definition_title": definition_title,
            },
            fh,
        )
    return {
        "admin_token": admin_token,
        "creator_token": creator_token,
        "creator_user_id": creator_user_id,
    }


def run_http_post_browser(base, state):
    admin_token = state["admin_token"]
    creator_token = state["creator_token"]

    # Confirm ternary & batch models created via browser are persisted in PostgreSQL
    models_data = require(base, "/v1/llm/models", 200, token=creator_token)
    by_name = {m["upstream_name"]: m for m in models_data.get("items", [])}
    for expected_name in ("e2e-text-only", "e2e-vision-pro", "e2e-batch-alpha", "e2e-batch-beta"):
        check(expected_name in by_name, f"Model {expected_name} missing from /v1/llm/models after browser flow")

    check(by_name["e2e-text-only"]["max_input_tokens"] == 111616, "e2e-text-only max_input_tokens mismatch")
    check(
        bool(by_name["e2e-text-only"].get("supports_vision") or "vision" in (by_name["e2e-text-only"].get("capabilities") or [])) is False,
        "e2e-text-only must not support vision",
    )
    check(by_name["e2e-vision-pro"]["max_input_tokens"] == 168000, "e2e-vision-pro max_input_tokens mismatch")
    check(
        bool(by_name["e2e-vision-pro"].get("supports_vision") or "vision" in (by_name["e2e-vision-pro"].get("capabilities") or [])) is True,
        "e2e-vision-pro must support vision",
    )

    # Confirm invalid ternary fails on POST /v1/llm/models/batch
    bad_batch_code, _ = call(
        base, "/v1/llm/models/batch", method="POST", token=admin_token, origin=ADMIN_ORIGIN,
        key=str(uuid.uuid4()),
        body={
            "items": [{
                "provider_id": by_name["e2e-text-only"]["provider_id"],
                "vendor": "openai",
                "upstream_name": "bad-ternary-e2e",
                "title": "Bad Ternary",
                "model_type": "llm",
                "capabilities": ["text"],
                "context_window": 8192,
                "max_output_tokens": 8192,
                "enabled": True,
            }]
        },
    )
    check(bad_batch_code in (400, 422), f"Invalid ternary batch model was not rejected: HTTP {bad_batch_code}")

    # Confirm Creator wallet summary reflects Admin top-up & vip_e2e billing group
    wallet = require(base, "/v1/llm/creator/wallet", 200, token=creator_token)
    check(wallet["wallet"]["balance_nano_usd"] == 25500000000, f"Unexpected wallet balance: {wallet['wallet']['balance_nano_usd']}")
    check(wallet["wallet"]["group_code"] == "vip_e2e", f"Unexpected wallet group_code: {wallet['wallet']['group_code']}")
    check(abs(float(wallet["group_ratio"]) - 0.8) < 1e-6, f"Unexpected group_ratio: {wallet['group_ratio']}")
    print("HTTP Post-Browser Persistence Verification PASSED.")


def run_with_managed_stack(args):
    pg_container = args.pg_container
    pg_user = args.pg_user
    pg_password = args.pg_password
    db_name = args.db_name
    redis_container = args.redis_container
    redis_db = args.redis_db

    tmp_dir = Path(tempfile.mkdtemp(prefix="inklore-wave5-e2e-"))
    fixture_path = tmp_dir / "fixture.json"
    server_log = tmp_dir / "server.log"
    creator_log = tmp_dir / "creator.log"
    admin_log = tmp_dir / "admin.log"

    procs = []
    db_created = False
    try:
        print(f"Preparing disposable database `{db_name}` on `{pg_container}`...")
        docker_psql(pg_container, pg_user, "postgres", f'DROP DATABASE IF EXISTS "{db_name}" WITH (FORCE);')
        docker_psql(pg_container, pg_user, "postgres", f'CREATE DATABASE "{db_name}";')
        db_created = True
        docker_redis_flush(redis_container, redis_db)

        dsn = f"postgres://{pg_user}:{pg_password}@127.0.0.1:5432/{db_name}?sslmode=disable"
        env = os.environ.copy()
        env.update({
            "APP_ENV": "test",
            "DATABASE_DRIVER": "postgres",
            "DATABASE_DSN": dsn,
            "REDIS_ADDR": "127.0.0.1:6379",
            "REDIS_ENABLED": "true",
            "REDIS_DB": str(redis_db),
            "MIGRATE_ON_START": "false",
            "HTTP_ADDR": "127.0.0.1:18080",
            "CREATOR_ORIGIN": CREATOR_ORIGIN,
            "ADMIN_ORIGIN": ADMIN_ORIGIN,
            "VITE_BACKEND_URL": "http://127.0.0.1:18080",
            "VITE_CREATOR_PORT": "3000",
            "VITE_ADMIN_PORT": "3001",
            "E2E_API_URL": "http://127.0.0.1:18080",
            "E2E_FIXTURE_PATH": str(fixture_path),
            "JWT_SIGNING_KEY": secrets.token_hex(32),
            "CSRF_KEY": secrets.token_hex(32),
            "IDEMPOTENCY_HASH_KEY": secrets.token_hex(32),
            "CURSOR_SIGNING_KEY": secrets.token_hex(32),
            "ENCRYPTION_KEY": secrets.token_hex(32),
            "LLM_SECRET_PEPPER": secrets.token_hex(32),
        })

        print("Running migrations...")
        subprocess.run(
            ["go", "run", "./cmd/migrate", "-cmd", "up", "-timeout", "180s"],
            cwd=str(REPO_ROOT), env=env, check=True,
        )

        ext = ".exe" if os.name == "nt" else ""
        admin_bin = tmp_dir / ("inklore-e2e-admin" + ext)
        server_bin = tmp_dir / ("inklore-e2e-server" + ext)
        print("Building cmd/admin and cmd/server...")
        subprocess.run(["go", "build", "-o", str(admin_bin), "./cmd/admin"], cwd=str(REPO_ROOT), env=env, check=True)
        subprocess.run(["go", "build", "-o", str(server_bin), "./cmd/server"], cwd=str(REPO_ROOT), env=env, check=True)

        admin_email = f"e2e-admin-{secrets.token_hex(4)}@example.invalid"
        admin_password = secrets.token_hex(16)
        creator_email = f"e2e-creator-{secrets.token_hex(4)}@example.invalid"
        creator_password = secrets.token_hex(16)

        boot_env = env.copy()
        boot_env["INKLORE_BOOTSTRAP_PASSWORD"] = admin_password
        subprocess.run(
            [
                str(admin_bin), "bootstrap",
                "-tenant-name", "Wave5 E2E Governance",
                "-email", admin_email,
                "-display-name", "Wave5 Operator",
                "-username", "root",
            ],
            cwd=str(REPO_ROOT), env=boot_env, check=True, stdout=subprocess.DEVNULL,
        )

        print("Starting cmd/server and Vite preview servers (Creator :3000, Admin :3001)...")
        s_fh = open(server_log, "w", encoding="utf-8")
        c_fh = open(creator_log, "w", encoding="utf-8")
        a_fh = open(admin_log, "w", encoding="utf-8")

        server_proc = subprocess.Popen([str(server_bin)], cwd=str(REPO_ROOT), env=env, stdout=s_fh, stderr=subprocess.STDOUT)
        procs.append(server_proc)

        pnpm_cmd = "pnpm.cmd" if os.name == "nt" else "pnpm"
        creator_proc = subprocess.Popen(
            [pnpm_cmd, "exec", "vite", "preview", "--host", "127.0.0.1", "--port", "3000", "--strictPort"],
            cwd=str(REPO_ROOT / "frontend"), env=env, stdout=c_fh, stderr=subprocess.STDOUT,
        )
        procs.append(creator_proc)

        admin_proc = subprocess.Popen(
            [pnpm_cmd, "exec", "vite", "preview", "--config", "vite.admin.config.ts", "--host", "127.0.0.1", "--port", "3001", "--strictPort"],
            cwd=str(REPO_ROOT / "frontend"), env=env, stdout=a_fh, stderr=subprocess.STDOUT,
        )
        procs.append(admin_proc)

        wait_http_ok("http://127.0.0.1:18080/readyz", server_proc, timeout_sec=60)
        wait_http_ok(f"{CREATOR_ORIGIN}/", creator_proc, timeout_sec=45)
        wait_http_ok(f"{ADMIN_ORIGIN}/login", admin_proc, timeout_sec=45)
        print("All servers ready.")

        state = run_http_pre_browser(
            "http://127.0.0.1:18080", admin_email, admin_password, creator_email, creator_password, fixture_path
        )

        # Provision llm_budgets row for the newly registered tenant (since Budget.Provision is not yet wired into /v1/auth/register)
        fixture_data = json.loads(fixture_path.read_text(encoding="utf-8"))
        tenant_id = fixture_data["tenant_id"]
        creator_user_id = fixture_data["creator_user_id"]
        docker_psql(
            pg_container,
            pg_user,
            db_name,
            f"INSERT INTO llm_budgets(tenant_id, daily_limit_micros, usd_to_cny_rate, created_at, updated_at) "
            f"VALUES ('{tenant_id}', 100000000, 7.2, now(), now()) ON CONFLICT (tenant_id) DO NOTHING;",
        )

        if not args.http_only:
            browser_script = REPO_ROOT / "scripts" / "ci" / "llm_gateway_billing_browser.cjs"
            subprocess.run(["node", str(browser_script)], cwd=str(REPO_ROOT), env=env, check=True)
            run_http_post_browser("http://127.0.0.1:18080", state)
        else:
            print("Browser E2E skipped (--http-only).")
    finally:
        for p in procs:
            kill_proc_tree(p)
        if db_created:
            try:
                docker_psql(pg_container, pg_user, "postgres", f'DROP DATABASE IF EXISTS "{db_name}" WITH (FORCE);')
                print(f"Dropped disposable database `{db_name}`.")
            except Exception as exc:
                print(f"Warning: failed to drop `{db_name}`: {exc}", file=sys.stderr)
            try:
                docker_redis_flush(redis_container, redis_db)
            except Exception:
                pass
        shutil.rmtree(tmp_dir, ignore_errors=True)


def main():
    parser = argparse.ArgumentParser(description="Wave 5 LLM Gateway & Billing E2E Runner")
    parser.add_argument("--with-stack", action="store_true", help="Provision disposable DB, server & Vite preview servers automatically")
    parser.add_argument("--http-only", action="store_true", help="Run HTTP/API E2E checks without browser")
    parser.add_argument("--pg-container", default=os.getenv("E2E_PG_CONTAINER", "inklore-postgres-1"))
    parser.add_argument("--pg-user", default=os.getenv("E2E_PG_USER", "ai_novel"))
    parser.add_argument("--pg-password", default=os.getenv("E2E_PG_PASSWORD", "change-me"))
    parser.add_argument("--db-name", default=os.getenv("E2E_DB_NAME", "inklore_e2e"))
    parser.add_argument("--redis-container", default=os.getenv("E2E_REDIS_CONTAINER", "inklore-redis-1"))
    parser.add_argument("--redis-db", type=int, default=int(os.getenv("E2E_REDIS_DB", "2")))
    args = parser.parse_args()

    if args.with_stack:
        run_with_managed_stack(args)
        return

    base = os.getenv("E2E_API_URL", "http://127.0.0.1:18080").rstrip("/")
    fixture_path = Path(os.getenv("E2E_FIXTURE_PATH", "/tmp/inklore-e2e-fixture.json"))
    state = run_http_pre_browser(
        base,
        os.environ["E2E_ADMIN_EMAIL"],
        os.environ["E2E_ADMIN_PASSWORD"],
        os.environ["E2E_CREATOR_EMAIL"],
        os.environ["E2E_CREATOR_PASSWORD"],
        fixture_path,
    )
    if not args.http_only:
        browser_script = REPO_ROOT / "scripts" / "ci" / "llm_gateway_billing_browser.cjs"
        subprocess.run(["node", str(browser_script)], cwd=str(REPO_ROOT), env=os.environ.copy(), check=True)
        run_http_post_browser(base, state)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print("Wave 5 E2E failed:", str(exc)[:400], file=sys.stderr)
        sys.exit(1)
