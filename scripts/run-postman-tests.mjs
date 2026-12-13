#!/usr/bin/env node
/**
 * Cross-platform (Windows & Linux CI) unified runner for InkLore Postman API E2E + companion verifications.
 *
 * Flags:
 *   --base-url <url>             Target server URL (default: http://127.0.0.1:29080)
 *   --collection <path>          Postman collection JSON path
 *   --environment <path>         Postman environment JSON template path
 *   --report-dir <dir>           Export sanitized junit.xml and report.json into <dir>
 *   --with-coverage              Run scripts/check-postman-coverage.mjs
 *   --with-concurrency           Run scripts/verify-api-concurrency.mjs
 *   --with-protocols             Run scripts/verify-api-protocols-and-perf.mjs
 *   --with-llm-stub              Run scripts/verify-llm-stub-flow.mjs
 *   --with-deep-e2e              Run zero-spend core business & MCP/auth deep E2E suites
 *   --with-live-llm              Run opt-in scripts/verify-live-llm-e2e.mjs (real paid model calls; excluded from --all)
 *   --live-tenant-id <uuid>      Target tenant UUID for --with-live-llm
 *   --live-model <name>          Target model upstream_name for --with-live-llm (default: gpt-6-luna)
 *   --all                        Enable all zero-spend companion checks (coverage, concurrency, protocols, llm-stub)
 *   --skip-bootstrap-fallback    Fail instead of provisioning an isolated test operator when .env admin fails
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const REPO_ROOT = process.cwd();

function parseArgs(argv) {
  const opts = {
    baseUrl: process.env.BASE_URL || 'http://127.0.0.1:29080',
    collection: 'postman/collections/InkLore API Automation Suite.postman_collection.json',
    environment: 'postman/environments/Local Dev.postman_environment.json',
    reportDir: '',
    withCoverage: false,
    withConcurrency: false,
    withProtocols: false,
    withLLMStub: false,
    withDeepE2E: false,
    withLiveLLM: false,
    liveTenantId: '',
    liveModel: '',
    skipBootstrapFallback: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--base-url' && argv[i + 1]) { opts.baseUrl = argv[++i]; }
    else if (a === '--collection' && argv[i + 1]) { opts.collection = argv[++i]; }
    else if (a === '--environment' && argv[i + 1]) { opts.environment = argv[++i]; }
    else if (a === '--report-dir' && argv[i + 1]) { opts.reportDir = argv[++i]; }
    else if (a === '--with-coverage') { opts.withCoverage = true; }
    else if (a === '--with-concurrency') { opts.withConcurrency = true; }
    else if (a === '--with-protocols') { opts.withProtocols = true; }
    else if (a === '--with-llm-stub') { opts.withLLMStub = true; }
    else if (a === '--with-deep-e2e') { opts.withDeepE2E = true; }
    else if (a === '--with-live-llm') { opts.withLiveLLM = true; }
    else if (a === '--live-tenant-id' && argv[i + 1]) { opts.liveTenantId = argv[++i]; }
    else if (a === '--live-model' && argv[i + 1]) { opts.liveModel = argv[++i]; }
    else if (a === '--all') {
      opts.withCoverage = true;
      opts.withConcurrency = true;
      opts.withProtocols = true;
      opts.withLLMStub = true;
    } else if (a === '--skip-bootstrap-fallback') {
      opts.skipBootstrapFallback = true;
    }
  }
  opts.baseUrl = opts.baseUrl.replace(/\/+$/, '');
  return opts;
}

function readDotEnv(filePath) {
  const map = {};
  if (!fs.existsSync(filePath)) return map;
  for (const rawLine of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const idx = line.indexOf('=');
    const k = line.slice(0, idx).trim();
    let v = line.slice(idx + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    map[k] = v;
  }
  return map;
}

async function testAdminLogin(baseUrl, { email, username, password, tenantId }) {
  if (!password || (!username && !email)) return false;
  const payload = { password, audience: 'admin' };
  if (username) payload.username = username;
  else payload.email = email;
  if (tenantId) payload.tenant_id = tenantId;
  try {
    const res = await fetch(`${baseUrl}/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return res.status === 200;
  } catch {
    return false;
  }
}

function scrubReports(jsonPath, junitPath, extraSecrets = []) {
  const stripKeys = new Set(['auth', 'cookies', 'cookie', 'header', 'headers', 'body']);
  const scrub = (v) => {
    if (Array.isArray(v)) return v.map(scrub);
    if (v && typeof v === 'object') {
      const out = {};
      for (const [k, val] of Object.entries(v)) {
        if (stripKeys.has(k.toLowerCase())) continue;
        out[k] = scrub(val);
      }
      return out;
    }
    return v;
  };
  if (jsonPath && fs.existsSync(jsonPath)) {
    const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    fs.writeFileSync(jsonPath, JSON.stringify(scrub(parsed), null, 2) + '\n', 'utf8');
  }
  for (const p of [jsonPath, junitPath]) {
    if (!p || !fs.existsSync(p)) continue;
    const txt = fs.readFileSync(p, 'utf8');
    let leaked =
      /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/.test(txt) ||
      txt.includes('inklore_creator_refresh') ||
      txt.includes('inklore_admin_refresh');
    for (const s of extraSecrets) {
      if (s && s.length >= 6 && txt.includes(s)) leaked = true;
    }
    if (leaked) {
      fs.rmSync(p, { force: true });
      throw new Error(`Sensitive token/credential detected in ${p}; removed report file.`);
    }
  }
}

function runNodeScript(relScript, args, envExtra = {}) {
  const res = spawnSync(process.execPath, [path.join(REPO_ROOT, relScript), ...args], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    env: { ...process.env, ...envExtra },
  });
  if (res.status !== 0) {
    throw new Error(`${relScript} exited with code ${res.status ?? 1}`);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  process.chdir(REPO_ROOT);

  // 1. Check healthz
  try {
    const h = await fetch(`${opts.baseUrl}/healthz`);
    if (h.status !== 200) throw new Error(`healthz returned ${h.status}`);
  } catch (err) {
    throw new Error(`InkLore backend is not reachable at ${opts.baseUrl}/healthz: ${err.message}`);
  }

  // 2. Optional route coverage gate
  if (opts.withCoverage) {
    runNodeScript('scripts/check-postman-coverage.mjs', []);
  }

  // 3. Load origins & admin credentials into memory without echoing
  const dotEnv = readDotEnv(path.join(REPO_ROOT, '.env'));
  const creatorOrigin = process.env.CREATOR_ORIGIN || dotEnv.CREATOR_ORIGIN || 'http://127.0.0.1:29000';
  const adminOrigin = process.env.ADMIN_ORIGIN || dotEnv.ADMIN_ORIGIN || 'http://127.0.0.1:29001';
  let adminEmail = process.env.DEV_ADMIN_EMAIL || dotEnv.DEV_ADMIN_EMAIL || '';
  let adminUser = process.env.DEV_ADMIN_USERNAME || dotEnv.DEV_ADMIN_USERNAME || '';
  let adminPass = process.env.DEV_ADMIN_PASSWORD || dotEnv.DEV_ADMIN_PASSWORD || '';
  let adminTenant = process.env.DEV_ADMIN_TENANT_ID || dotEnv.DEV_ADMIN_TENANT_ID || '';

  const adminOk = await testAdminLogin(opts.baseUrl, {
    email: adminEmail,
    username: adminUser,
    password: adminPass,
    tenantId: adminTenant,
  });

  if (!adminOk && !opts.skipBootstrapFallback) {
    console.log('[InkLore] Admin credentials did not authenticate; provisioning isolated non-root test operator tenant...');
    const rand = crypto.randomBytes(4).toString('hex');
    const ephEmail = `postman.ops.${Date.now()}.${rand}@inklore.local`;
    const ephPass = `PostmanOps!${crypto.randomBytes(6).toString('hex')}aA`;
    const bootRes = spawnSync(
      'go',
      ['run', './cmd/admin', 'bootstrap', '-tenant-name', 'Postman E2E Tenant', '-email', ephEmail, '-display-name', 'Postman E2E Operator'],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        env: { ...dotEnv, ...process.env, INKLORE_BOOTSTRAP_PASSWORD: ephPass },
      }
    );
    if (bootRes.status !== 0) {
      throw new Error(`Isolated operator bootstrap failed (${bootRes.status}): ${bootRes.stderr || bootRes.stdout}`);
    }
    const jsonLine = (bootRes.stdout || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^\{.*\}$/.test(l))
      .pop();
    if (!jsonLine) {
      throw new Error(`Isolated operator bootstrap did not emit JSON output`);
    }
    const bootJson = JSON.parse(jsonLine);
    adminEmail = ephEmail;
    adminUser = '';
    adminPass = ephPass;
    adminTenant = bootJson.tenant_id;
    console.log(`[InkLore] Provisioned isolated operator tenant ${adminTenant}`);
  }

  // 4. Write ephemeral environment file in OS temp dir so secrets never enter CLI argv
  const envTemplate = JSON.parse(fs.readFileSync(path.resolve(REPO_ROOT, opts.environment), 'utf8'));
  const overrides = {
    base_url: opts.baseUrl,
    creator_origin: creatorOrigin,
    admin_origin: adminOrigin,
    admin_email: adminEmail,
    admin_username: adminUser,
    admin_password: adminPass,
    admin_tenant_id: adminTenant,
  };
  for (const item of envTemplate.values || []) {
    if (Object.hasOwn(overrides, item.key)) {
      item.value = overrides[item.key];
    }
  }
  const tmpEnvPath = path.join(os.tmpdir(), `inklore-postman-env-${crypto.randomUUID()}.json`);
  fs.writeFileSync(tmpEnvPath, JSON.stringify(envTemplate, null, 2), { encoding: 'utf8', mode: 0o600 });

  let junitPath = '';
  let jsonPath = '';
  const cliArgs = [
    'collection', 'run', path.resolve(REPO_ROOT, opts.collection),
    '-e', tmpEnvPath,
    '--color', 'off',
    '--disable-unicode',
  ];
  if (opts.reportDir) {
    const absReport = path.resolve(REPO_ROOT, opts.reportDir);
    fs.mkdirSync(absReport, { recursive: true });
    junitPath = path.join(absReport, 'junit.xml');
    jsonPath = path.join(absReport, 'report.json');
    cliArgs.push(
      '-r', 'cli,junit,json',
      '--reporter-junit-export', junitPath,
      '--reporter-json-export', jsonPath,
      '--reporter-json-omitAllHeadersAndBody',
    );
    console.log(`[InkLore] Exporting sanitized JUnit/JSON reports to ${opts.reportDir}`);
  }

  let postmanStatus = 1;
  try {
    console.log(`[InkLore] Running Postman API Automation Suite against ${opts.baseUrl} ...`);
    const isWin = process.platform === 'win32';
    const spawnArgs = isWin
      ? cliArgs.map((a) => (/[\s"]/g.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a))
      : cliArgs;
    const run = spawnSync('postman', spawnArgs, {
      cwd: REPO_ROOT,
      stdio: 'inherit',
      shell: isWin,
    });
    if (run.error) {
      throw new Error(`Failed to invoke postman CLI: ${run.error.message}`);
    }
    postmanStatus = run.status ?? 1;
  } finally {
    fs.rmSync(tmpEnvPath, { force: true });
    if (opts.reportDir) {
      scrubReports(jsonPath, junitPath, [adminPass]);
    }
  }

  const failures = [];
  if (postmanStatus !== 0) {
    failures.push(`postman collection (exit ${postmanStatus})`);
  }

  const runSuite = (label, scriptPath, args, extraEnv) => {
    try {
      runNodeScript(scriptPath, args, extraEnv);
    } catch (err) {
      console.error(`[InkLore Runner] Suite failed (${label}):`, err?.message || err);
      failures.push(`${label} (${scriptPath})`);
    }
  };

  const verifyEnv = {
    INKLORE_VERIFY_ADMIN_EMAIL: adminEmail,
    INKLORE_VERIFY_ADMIN_USERNAME: adminUser,
    INKLORE_VERIFY_ADMIN_PASSWORD: adminPass,
    INKLORE_VERIFY_ADMIN_TENANT: adminTenant,
  };

  if (opts.withConcurrency) {
    console.log(`[InkLore] Running concurrency race & DB health verification against ${opts.baseUrl} ...`);
    runSuite('concurrency', 'scripts/verify-api-concurrency.mjs', ['--base-url', opts.baseUrl], verifyEnv);
  }

  if (opts.withProtocols) {
    console.log(`[InkLore] Running WebSocket, N+1 SQL, burst perf & rate-limit checks against ${opts.baseUrl} ...`);
    runSuite('protocols-and-perf', 'scripts/verify-api-protocols-and-perf.mjs', ['--base-url', opts.baseUrl, '--creator-origin', creatorOrigin], verifyEnv);
  }

  if (opts.withLLMStub) {
    console.log(`[InkLore] Running zero-cost local LLM HTTP Stub E2E against ${opts.baseUrl} ...`);
    runSuite('llm-stub', 'scripts/verify-llm-stub-flow.mjs', ['--base-url', opts.baseUrl], verifyEnv);
  }

  if (opts.withDeepE2E) {
    console.log(`[InkLore] Running deep core business E2E (7 flows) against ${opts.baseUrl} ...`);
    runSuite('core-business-e2e', 'scripts/verify-core-business-e2e.mjs', ['--base-url', opts.baseUrl], dotEnv);
    console.log(`[InkLore] Running deep domain workflows E2E (6 flows) against ${opts.baseUrl} ...`);
    runSuite('domain-workflows-e2e', 'scripts/verify-domain-workflows-e2e.mjs', ['--base-url', opts.baseUrl], dotEnv);
    console.log(`[InkLore] Running MCP Streamable HTTP & multi-tenant switch E2E against ${opts.baseUrl} ...`);
    runSuite('mcp-and-auth-e2e', 'scripts/verify-mcp-and-auth-e2e.mjs', ['--base-url', opts.baseUrl], dotEnv);
  }

  if (opts.withLiveLLM) {
    console.log(`[InkLore] Running opt-in live LLM E2E against ${opts.baseUrl} ...`);
    const liveArgs = ['--base-url', opts.baseUrl];
    if (opts.liveTenantId) liveArgs.push('--tenant-id', opts.liveTenantId);
    if (opts.liveModel) liveArgs.push('--model', opts.liveModel);
    runSuite('live-llm-e2e', 'scripts/verify-live-llm-e2e.mjs', liveArgs, { ...dotEnv, ...verifyEnv });
  }

  if (failures.length > 0) {
    console.error(`\n[InkLore Runner] ${failures.length} suite(s) failed:\n - ${failures.join('\n - ')}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[InkLore Runner] FAILED:', err?.stack || err?.message || err);
  process.exit(1);
});
