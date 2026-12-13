import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync, execSync } from 'node:child_process';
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

function parseArgs(argv) {
  let baseUrl = 'http://127.0.0.1:29088';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--base-url' && argv[i + 1]) {
      baseUrl = argv[++i].replace(/\/+$/, '');
    }
  }
  return { baseUrl };
}

function findPostgresContainer() {
  if (process.env.DATABASE_DSN) return '__dsn__';
  const out = execSync('docker ps --format "{{.Names}}"', { encoding: 'utf8' });
  const name = out.split(/\r?\n/).map((s) => s.trim()).find((s) => s.includes('postgres'));
  if (!name) throw new Error('No running postgres docker container found');
  return name;
}

function execSQL(container, sql) {
  if (container === '__dsn__' || process.env.DATABASE_DSN) {
    execFileSync('psql', [process.env.DATABASE_DSN, '-v', 'ON_ERROR_STOP=1'], {
      input: sql,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return;
  }
  execFileSync('docker', [
    'exec', '-i', container,
    'sh', '-c', 'psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-inklore}"',
  ], {
    input: sql,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function bootstrapIsolatedOperatorTenant(label) {
  const rand = crypto.randomBytes(4).toString('hex');
  const email = `mcp-auth-${label}-${rand}@inklore.local`;
  const password = `McpAuth#${rand}99`;
  const tenantName = `MCP Auth E2E ${label} ${rand}`;
  const raw = execFileSync('go', [
    'run', './cmd/admin', 'bootstrap',
    '-tenant-name', tenantName,
    '-email', email,
    '-display-name', `MCP Auth ${label} ${rand}`,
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
  };
}

function extractCookies(res) {
  const setCookies = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
  return setCookies
    .map((c) => c.split(';')[0].trim())
    .filter(Boolean)
    .join('; ');
}

async function reqJSON(baseUrl, method, reqPath, { token, origin, cookie, csrfToken, idempotencyKey, body, headers: extraHeaders } = {}) {
  const headers = { ...(extraHeaders || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (origin) headers.Origin = origin;
  if (cookie) headers.Cookie = cookie;
  if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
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
  return { status: res.status, headers: res.headers, text, json, setCookieHeader: extractCookies(res) };
}

async function mcpRPC(baseUrl, token, rpcBody, { sessionId, protocolVersion = '2025-11-25' } = {}) {
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    'MCP-Protocol-Version': protocolVersion,
  };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  const res = await fetch(`${baseUrl}/v1/mcp`, {
    method: 'POST',
    headers,
    body: JSON.stringify(rpcBody),
  });
  const text = await res.text();
  let json = null;
  const ctype = res.headers.get('content-type') || '';
  if (ctype.includes('text/event-stream')) {
    const dataLine = text.split(/\r?\n/).find((l) => l.startsWith('data:'));
    if (dataLine) {
      try { json = JSON.parse(dataLine.slice(5).trim()); } catch {}
    }
  } else {
    try { json = text ? JSON.parse(text) : null; } catch {}
  }
  return {
    status: res.status,
    sessionId: res.headers.get('mcp-session-id') || res.headers.get('Mcp-Session-Id') || sessionId || '',
    text,
    json,
  };
}

async function main() {
  const env = loadDotEnv();
  const { baseUrl } = parseArgs(process.argv.slice(2));
  const adminOrigin = (env.ADMIN_ORIGIN || 'http://localhost:3001').replace(/\/+$/, '');
  const pgContainer = findPostgresContainer();

  let tenantA = null;
  let tenantB = null;
  let mcpPrevSettings = null;
  let mcpModified = false;
  let superAdminToken = '';
  let superAdminCookie = '';
  let superAdminCSRF = '';

  try {
    // 1. Bootstrap two isolated tenants; elevate tenantA user to super_admin + grant operator membership in tenantB
    tenantA = bootstrapIsolatedOperatorTenant('tA');
    tenantB = bootstrapIsolatedOperatorTenant('tB');

    execSQL(pgContainer, `
      UPDATE platform_users
      SET global_roles = ARRAY['super_admin']::text[], revision = revision + 1
      WHERE id = '${tenantA.userId}';
      INSERT INTO platform_memberships (tenant_id, user_id, roles, revision, status)
      VALUES ('${tenantB.tenantId}', '${tenantA.userId}', ARRAY['operator'], 1, 'active')
      ON CONFLICT (tenant_id, user_id) DO UPDATE SET roles = ARRAY['operator'], status = 'active';
    `);

    // 2. Login on Tenant A with Origin -> verify CSRF -> POST /v1/auth/switch-tenant -> Tenant B -> GET /v1/auth/me
    const loginA = await reqJSON(baseUrl, 'POST', '/v1/auth/login', {
      origin: adminOrigin,
      body: { email: tenantA.email, password: tenantA.password, tenant_id: tenantA.tenantId, audience: 'admin' },
    });
    assert.equal(loginA.status, 200, `admin login Tenant A failed: ${loginA.status} ${loginA.text}`);
    assert.ok(loginA.setCookieHeader.includes('refresh'), 'expected refresh cookie on admin login');

    const csrfRes = await reqJSON(baseUrl, 'GET', '/v1/auth/session-csrf?audience=admin', {
      origin: adminOrigin,
      cookie: loginA.setCookieHeader,
    });
    assert.equal(csrfRes.status, 200, `GET session-csrf failed: ${csrfRes.status} ${csrfRes.text}`);
    const csrfTokenA = csrfRes.json.data.csrf_token;
    assert.ok(csrfTokenA, 'expected csrf_token');

    const switchRes = await reqJSON(baseUrl, 'POST', '/v1/auth/switch-tenant', {
      token: loginA.json.data.access_token,
      origin: adminOrigin,
      cookie: loginA.setCookieHeader,
      csrfToken: csrfTokenA,
      body: { tenant_id: tenantB.tenantId },
    });
    assert.equal(switchRes.status, 200, `POST /v1/auth/switch-tenant failed: ${switchRes.status} ${switchRes.text}`);
    assert.equal(switchRes.json.data.principal.tenant_id, tenantB.tenantId);

    const switchedToken = switchRes.json.data.access_token;
    superAdminToken = switchedToken;
    superAdminCookie = switchRes.setCookieHeader || loginA.setCookieHeader;
    superAdminCSRF = switchRes.json.data.csrf_token;

    const meRes = await reqJSON(baseUrl, 'GET', '/v1/auth/me', { token: switchedToken });
    assert.equal(meRes.status, 200, `GET /v1/auth/me after switch failed: ${meRes.status} ${meRes.text}`);
    assert.equal(meRes.json.data.tenant_id, tenantB.tenantId);
    assert.ok(meRes.json.data.global_roles.includes('super_admin'));
    console.log('[MCP & Auth E2E] PASS 1/2: Multi-tenant switch (Tenant A -> Tenant B via POST /v1/auth/switch-tenant + CSRF + /v1/auth/me)');

    // 3. Save platform_mcp_settings, enable MCP runtime if needed, create API key, drive real /v1/mcp JSON-RPC, revoke -> 401
    const getSettings = await reqJSON(baseUrl, 'GET', '/v1/platform/mcp-settings', { token: superAdminToken });
    assert.equal(getSettings.status, 200, `GET /v1/platform/mcp-settings failed: ${getSettings.status} ${getSettings.text}`);
    mcpPrevSettings = getSettings.json.data;

    if (!mcpPrevSettings.enabled || !mcpPrevSettings.runtime_enabled) {
      const putSettings = await reqJSON(baseUrl, 'PUT', '/v1/platform/mcp-settings', {
        token: superAdminToken,
        origin: adminOrigin,
        cookie: superAdminCookie,
        csrfToken: superAdminCSRF,
        idempotencyKey: crypto.randomUUID(),
        body: {
          enabled: true,
          read_only: Boolean(mcpPrevSettings.read_only),
          routing_headers: Boolean(mcpPrevSettings.routing_headers),
          allowed_origins: Array.isArray(mcpPrevSettings.allowed_origins) ? mcpPrevSettings.allowed_origins : [],
          expected_revision: mcpPrevSettings.revision,
        },
      });
      assert.equal(putSettings.status, 200, `PUT /v1/platform/mcp-settings failed: ${putSettings.status} ${putSettings.text}`);
      mcpModified = true;
    }

    const createKeyRes = await reqJSON(baseUrl, 'POST', '/v1/platform/mcp-keys', {
      token: superAdminToken,
      origin: adminOrigin,
      cookie: superAdminCookie,
      csrfToken: superAdminCSRF,
      body: { name: 'E2E Verification Key', read_only: true, expires_in_days: 7 },
    });
    assert.equal(createKeyRes.status, 201, `POST /v1/platform/mcp-keys failed: ${createKeyRes.status} ${createKeyRes.text}`);
    const keyId = createKeyRes.json.data.key.id;
    const rawKey = createKeyRes.json.data.api_key;
    assert.ok(rawKey.startsWith('ink_mcp_'), `unexpected MCP raw key prefix: ${rawKey}`);

    const listKeysRes = await reqJSON(baseUrl, 'GET', '/v1/platform/mcp-keys', { token: superAdminToken });
    assert.equal(listKeysRes.status, 200);
    assert.ok(listKeysRes.json.data.items.some((k) => k.id === keyId), 'created MCP key missing from list');

    // MCP JSON-RPC: initialize -> notifications/initialized -> tools/list -> tools/call (ops_health)
    const initRpc = await mcpRPC(baseUrl, rawKey, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'inklore-e2e-verifier', version: '1.0.0' },
      },
    });
    assert.equal(initRpc.status, 200, `MCP initialize failed: ${initRpc.status} ${initRpc.text}`);
    assert.ok(initRpc.json?.result?.serverInfo?.name, `unexpected initialize result: ${initRpc.text}`);
    const mcpSessionId = initRpc.sessionId;

    const notifRpc = await mcpRPC(baseUrl, rawKey, {
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    }, { sessionId: mcpSessionId });
    assert.ok([200, 202, 204].includes(notifRpc.status), `MCP initialized notif failed: ${notifRpc.status} ${notifRpc.text}`);

    const listToolsRpc = await mcpRPC(baseUrl, rawKey, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
      params: {},
    }, { sessionId: mcpSessionId });
    assert.equal(listToolsRpc.status, 200, `MCP tools/list failed: ${listToolsRpc.status} ${listToolsRpc.text}`);
    const toolNames = (listToolsRpc.json?.result?.tools || []).map((t) => t.name);
    for (const requiredTool of ['ops_health', 'admin_crud', 'admin_action', 'ops_logs']) {
      assert.ok(toolNames.includes(requiredTool), `missing expected MCP tool ${requiredTool} in ${JSON.stringify(toolNames)}`);
    }

    const callHealthRpc = await mcpRPC(baseUrl, rawKey, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'ops_health', arguments: { scope: 'healthz' } },
    }, { sessionId: mcpSessionId });
    assert.equal(callHealthRpc.status, 200, `MCP ops_health failed: ${callHealthRpc.status} ${callHealthRpc.text}`);
    assert.equal(Boolean(callHealthRpc.json?.result?.isError), false, `MCP ops_health returned error: ${callHealthRpc.text}`);

    // Revoke key -> verify 401 on subsequent /v1/mcp call
    const revokeRes = await reqJSON(baseUrl, 'DELETE', `/v1/platform/mcp-keys/${keyId}`, {
      token: superAdminToken,
      origin: adminOrigin,
      cookie: superAdminCookie,
      csrfToken: superAdminCSRF,
      idempotencyKey: crypto.randomUUID(),
    });
    assert.equal(revokeRes.status, 200, `DELETE /v1/platform/mcp-keys failed: ${revokeRes.status} ${revokeRes.text}`);
    assert.equal(revokeRes.json.data.revoked, true);

    const revokedRpc = await mcpRPC(baseUrl, rawKey, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/list',
      params: {},
    });
    assert.equal(revokedRpc.status, 401, `expected 401 after MCP key revocation, got ${revokedRpc.status} ${revokedRpc.text}`);
    console.log(`[MCP & Auth E2E] PASS 2/2: /v1/mcp Streamable HTTP (initialize -> tools/list [${toolNames.length}] -> ops_health -> key revoke -> 401)`);
  } finally {
    if (mcpModified && mcpPrevSettings && superAdminToken) {
      try {
        const latest = await reqJSON(baseUrl, 'GET', '/v1/platform/mcp-settings', { token: superAdminToken });
        const rev = latest.json?.data?.revision || (mcpPrevSettings.revision + 1);
        await reqJSON(baseUrl, 'PUT', '/v1/platform/mcp-settings', {
          token: superAdminToken,
          origin: adminOrigin,
          cookie: superAdminCookie,
          csrfToken: superAdminCSRF,
          idempotencyKey: crypto.randomUUID(),
          body: {
            enabled: Boolean(mcpPrevSettings.enabled),
            read_only: Boolean(mcpPrevSettings.read_only),
            routing_headers: Boolean(mcpPrevSettings.routing_headers),
            allowed_origins: Array.isArray(mcpPrevSettings.allowed_origins) ? mcpPrevSettings.allowed_origins : [],
            expected_revision: rev,
          },
        });
      } catch (e) {
        console.warn('[MCP & Auth E2E] warning restoring mcp-settings:', e.message);
      }
    }

    const tids = [tenantA?.tenantId, tenantB?.tenantId].filter(Boolean);
    const uids = [tenantA?.userId, tenantB?.userId].filter(Boolean);
    if (tids.length > 0 || uids.length > 0) {
      const tidList = tids.map((id) => `'${id}'`).join(',') || `'00000000-0000-4000-8000-000000000000'`;
      const uidList = uids.map((id) => `'${id}'`).join(',') || `'00000000-0000-4000-8000-000000000000'`;
      try {
        execSQL(pgContainer, `
          DELETE FROM platform_mcp_api_keys WHERE tenant_id IN (${tidList}) OR user_id IN (${uidList});
          DELETE FROM platform_idempotency WHERE tenant_id IN (${tidList});
          DELETE FROM platform_refresh_tokens WHERE session_id IN (SELECT id FROM platform_sessions WHERE tenant_id IN (${tidList}) OR user_id IN (${uidList}));
          DELETE FROM platform_sessions WHERE tenant_id IN (${tidList}) OR user_id IN (${uidList});
          UPDATE platform_memberships SET status = 'disabled', revision = revision + 1 WHERE tenant_id IN (${tidList}) OR user_id IN (${uidList});
          UPDATE platform_users SET status = 'disabled', global_roles = ARRAY[]::text[], revision = revision + 1 WHERE id IN (${uidList});
          UPDATE platform_tenants SET status = 'suspended' WHERE id IN (${tidList});
        `);
      } catch (e) {
        console.warn('[MCP & Auth E2E] cleanup warning:', e.message);
      }
    }
  }
}

main().catch((err) => {
  console.error('[MCP & Auth E2E] FAILED:', err);
  process.exit(1);
});
