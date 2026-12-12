import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync, execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function loadDotEnv() {
  const envPath = path.resolve(process.cwd(), '.env');
  const out = { ...process.env };
  if (!fs.existsSync(envPath)) return out;
  for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const idx = line.indexOf('=');
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
    if (!(key in out) || !out[key]) out[key] = val;
  }
  return out;
}

function findPostgresContainer() {
  const out = execSync('docker ps --format "{{.Names}}"', { encoding: 'utf8' });
  const name = out.split(/\r?\n/).map((s) => s.trim()).find((s) => s.includes('postgres'));
  if (!name) throw new Error('No running postgres docker container found');
  return name;
}

function execSQL(container, sql) {
  execFileSync('docker', [
    'exec', '-i', container,
    'sh', '-c', 'psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-inklore}"',
  ], {
    input: sql,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function killProcessTree(child) {
  if (!child || !child.pid) return;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      child.kill('SIGTERM');
    }
  } catch {}
}

async function waitForHttp(url, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${url}: ${lastErr?.message || 'not reachable'}`);
}

async function reqJSON(baseUrl, method, reqPath, { token, idempotencyKey, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  return { status: res.status, text, json };
}

function bootstrapIsolatedTenant() {
  const rand = crypto.randomBytes(4).toString('hex');
  const email = `pw-admin-${rand}@inklore.local`;
  const password = `PwAdmin#${rand}99`;
  const tenantName = `Playwright E2E Tenant ${rand}`;
  const raw = execFileSync('go', [
    'run', './cmd/admin', 'bootstrap',
    '-tenant-name', tenantName,
    '-email', email,
    '-display-name', `PW Admin ${rand}`,
  ], {
    encoding: 'utf8',
    env: { ...process.env, INKLORE_BOOTSTRAP_PASSWORD: password },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const jsonLine = raw.trim().split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{'));
  if (!jsonLine) {
    throw new Error(`Failed to parse cmd/admin bootstrap output:\n${raw}`);
  }
  const parsed = JSON.parse(jsonLine);
  return {
    tenantId: parsed.tenant_id || parsed.TenantID,
    userId: parsed.user_id || parsed.UserID,
    email,
    password,
    rand,
  };
}

async function main() {
  const env = loadDotEnv();
  const pgContainer = findPostgresContainer();
  const apiPort = '29088';
  const creatorPort = '29100';
  const adminPort = '29101';
  const apiUrl = `http://127.0.0.1:${apiPort}`;
  const creatorUrl = `http://127.0.0.1:${creatorPort}`;
  const adminUrl = `http://127.0.0.1:${adminPort}`;
  const serverBin = path.resolve(process.cwd(), 'tmp', process.platform === 'win32' ? 'server-test.exe' : 'server-test');

  const children = [];
  let op = null;
  let creatorUserId = '';
  let adminToken = '';
  let creatorToken = '';
  let novelId = '';

  try {
    console.log('[Frontend E2E] Building isolated backend server binary...');
    execFileSync('go', ['build', '-o', serverBin, './cmd/server'], { stdio: 'inherit', env });

    op = bootstrapIsolatedTenant();

    console.log('[Frontend E2E] Starting Go API server on 127.0.0.1:29088...');
    const backendProc = spawn(serverBin, [], {
      env: {
        ...env,
        APP_PORT: apiPort,
        HTTP_ADDR: `127.0.0.1:${apiPort}`,
        CREATOR_ORIGIN: creatorUrl,
        ADMIN_ORIGIN: adminUrl,
      },
      stdio: 'ignore',
    });
    children.push(backendProc);
    await waitForHttp(`${apiUrl}/healthz`, 45000);

    // Login Admin & provision isolated Creator member + starter novel/chapter + sample LLM provider
    const adminLogin = await reqJSON(apiUrl, 'POST', '/v1/auth/login', {
      body: { email: op.email, password: op.password, tenant_id: op.tenantId, audience: 'admin' },
    });
    assert.equal(adminLogin.status, 200, `admin login failed: ${adminLogin.text}`);
    adminToken = adminLogin.json.data.access_token;

    const creatorEmail = `pw-creator-${op.rand}@inklore.local`;
    const creatorPassword = `PwCreator#${op.rand}99`;
    const memRes = await reqJSON(apiUrl, 'POST', '/v1/platform/members', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: { email: creatorEmail, display_name: `PW Creator ${op.rand}`, roles: ['creator'], password: creatorPassword },
    });
    assert.equal(memRes.status, 201, `create creator failed: ${memRes.text}`);
    creatorUserId = memRes.json.data.id || memRes.json.data.user_id || '';

    await reqJSON(apiUrl, 'POST', '/v1/llm/providers', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: { code: `pw_prov_${op.rand}`, title: 'Playwright Stub Provider', protocol: 'openai', enabled: true },
    });

    const creatorLogin = await reqJSON(apiUrl, 'POST', '/v1/auth/login', {
      body: { email: creatorEmail, password: creatorPassword, tenant_id: op.tenantId, audience: 'creator' },
    });
    assert.equal(creatorLogin.status, 200, `creator login failed: ${creatorLogin.text}`);
    creatorToken = creatorLogin.json.data.access_token;

    const novelTitle = `Playwright E2E Novel ${op.rand}`;
    const novelRes = await reqJSON(apiUrl, 'POST', '/v1/content/novels', {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { title: novelTitle, category: 'fantasy', summary: 'Playwright browser E2E test book.' },
    });
    assert.equal(novelRes.status, 201, `create novel failed: ${novelRes.text}`);
    novelId = novelRes.json.data.id;

    const volRes = await reqJSON(apiUrl, 'POST', `/v1/content/novels/${novelId}/volumes`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { title: 'Volume 1' },
    });
    assert.equal(volRes.status, 201, `create volume failed: ${volRes.text}`);

    const chRes = await reqJSON(apiUrl, 'POST', `/v1/content/novels/${novelId}/chapters`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { title: 'Chapter 1', volume_id: volRes.json.data.id },
    });
    assert.equal(chRes.status, 201, `create chapter failed: ${chRes.text}`);
    const chapter = chRes.json.data;

    const bodyRes = await reqJSON(apiUrl, 'PUT', `/v1/content/chapters/${chapter.id}/body`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { expected_revision: chapter.revision, body: 'E2E Initial Chapter Text' },
    });
    assert.equal(bodyRes.status, 200, `init chapter body failed: ${bodyRes.text}`);

    const outlineTitle = `Playwright Master Outline ${op.rand}`;
    const outlineRes = await reqJSON(apiUrl, 'POST', `/v1/outline/novels/${novelId}/nodes`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        level: 'master',
        title: outlineTitle,
        summary: 'E2E outline summary',
        target_id: novelId,
      },
    });
    assert.equal(outlineRes.status, 201, `create outline node failed: ${outlineRes.text}`);

    const entityName = `PW Hero ${op.rand}`;
    const entityRes = await reqJSON(apiUrl, 'POST', `/v1/worldview/novels/${novelId}/characters`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        name: entityName,
        description: 'E2E protagonist summary',
        aliases: [],
        role_type: 'protagonist',
      },
    });
    assert.equal(entityRes.status, 201, `create worldview character failed: ${entityRes.text}`);

    // Start Creator & Admin Vite dev servers on isolated ports 29100 & 29101
    const pnpmCmd = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
    console.log('[Frontend E2E] Starting Creator Vite (29100) and Admin Vite (29101)...');
    const creatorProc = spawn(pnpmCmd, [
      '--dir', 'frontend', 'exec', 'vite',
      '--config', 'vite.config.ts',
      '--host', '127.0.0.1',
      '--port', creatorPort,
      '--strictPort',
    ], {
      env: { ...env, VITE_CREATOR_PORT: creatorPort, VITE_BACKEND_URL: apiUrl },
      shell: process.platform === 'win32',
      stdio: 'ignore',
    });
    children.push(creatorProc);

    const adminProc = spawn(pnpmCmd, [
      '--dir', 'frontend', 'exec', 'vite',
      '--config', 'vite.admin.config.ts',
      '--host', '127.0.0.1',
      '--port', adminPort,
      '--strictPort',
      '--no-open',
    ], {
      env: { ...env, VITE_ADMIN_PORT: adminPort, VITE_BACKEND_URL: apiUrl },
      shell: process.platform === 'win32',
      stdio: 'ignore',
    });
    children.push(adminProc);

    await Promise.all([
      waitForHttp(creatorUrl, 45000),
      waitForHttp(adminUrl, 45000),
    ]);

    console.log('[Frontend E2E] Running Playwright suite...');
    execFileSync(pnpmCmd, ['--dir', 'frontend', 'run', 'test:e2e'], {
      stdio: 'inherit',
      shell: process.platform === 'win32',
      env: {
        ...env,
        E2E_CREATOR_URL: creatorUrl,
        E2E_ADMIN_URL: adminUrl,
        E2E_API_URL: apiUrl,
        E2E_TENANT_ID: op.tenantId,
        E2E_ADMIN_EMAIL: op.email,
        E2E_ADMIN_PASSWORD: op.password,
        E2E_CREATOR_EMAIL: creatorEmail,
        E2E_CREATOR_PASSWORD: creatorPassword,
        E2E_NOVEL_ID: novelId,
        E2E_CHAPTER_ID: chapter.id,
        E2E_NOVEL_TITLE: novelTitle,
        E2E_OUTLINE_TITLE: outlineTitle,
        E2E_ENTITY_NAME: entityName,
      },
    });
    console.log('[Frontend E2E] ALL Playwright tests PASSED');
  } finally {
    if (novelId && creatorToken) {
      try {
        const g = await reqJSON(apiUrl, 'GET', `/v1/content/novels/${novelId}`, { token: creatorToken });
        if (g.status === 200 && g.json?.data?.revision) {
          await reqJSON(apiUrl, 'DELETE', `/v1/content/novels/${novelId}?expected_revision=${g.json.data.revision}`, {
            token: creatorToken,
            idempotencyKey: crypto.randomUUID(),
          });
        }
      } catch {}
    }

    for (const c of children) {
      killProcessTree(c);
    }

    if (op?.tenantId) {
      const uids = [op.userId, creatorUserId].filter(Boolean).map((id) => `'${id}'`).join(',') || `'00000000-0000-4000-8000-000000000000'`;
      try {
        execSQL(pgContainer, `
          DELETE FROM platform_refresh_tokens WHERE session_id IN (SELECT id FROM platform_sessions WHERE tenant_id = '${op.tenantId}');
          DELETE FROM platform_sessions WHERE tenant_id = '${op.tenantId}';
          UPDATE platform_memberships SET status = 'disabled', revision = revision + 1 WHERE tenant_id = '${op.tenantId}';
          UPDATE platform_users SET status = 'disabled', revision = revision + 1 WHERE id IN (${uids});
          UPDATE platform_tenants SET status = 'suspended' WHERE id = '${op.tenantId}';
        `);
      } catch (e) {
        console.warn('[Frontend E2E] cleanup warning:', e.message);
      }
    }
  }
}

main().catch((err) => {
  console.error('[Frontend E2E] FAILED:', err);
  process.exit(1);
});
