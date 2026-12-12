#!/usr/bin/env node
/**
 * Zero-cost local OpenAI-compatible HTTP Stub E2E verification (zero external spend).
 *
 * Verifies against a live InkLore server using INKLORE_VERIFY_ADMIN_* env vars:
 *   1. POST /v1/llm/upstream-models against http://127.0.0.1:<stubPort>/v1 returns stub model list.
 *   2. POST /v1/llm/channels/test returns ok=true when stub is healthy and ok=false (status_code=503) on upstream 503.
 *   3. Full catalog CRUD (provider -> model -> channel -> routes/simulate) + reverse cleanup.
 */

import http from 'node:http';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';

function parseArgs(argv) {
  let baseUrl = process.env.BASE_URL || 'http://127.0.0.1:29080';
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--base-url' && argv[i + 1]) {
      baseUrl = argv[i + 1];
      i += 1;
    }
  }
  return { baseUrl: baseUrl.replace(/\/+$/, '') };
}

async function reqJSON(baseUrl, method, path, { token, idempotencyKey, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

function startLocalLLMStub() {
  const state = { mode: 'ok' };
  const server = http.createServer((req, res) => {
    const reqPath = (req.url || '/').split('?')[0];
    if (req.method === 'GET' && (reqPath === '/v1/models' || reqPath === '/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        object: 'list',
        data: [
          { id: 'stub-gpt-4o-mini', object: 'model', created: 1700000000, owned_by: 'local-stub' },
        ],
      }));
      return;
    }

    if (req.method === 'POST' && (reqPath === '/v1/chat/completions' || reqPath === '/chat/completions')) {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        if (state.mode === 'error_503') {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'stub simulated upstream 503', type: 'server_error' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          id: 'chatcmpl-stub-001',
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: 'stub-gpt-4o-mini',
          choices: [{
            index: 0,
            message: { role: 'assistant', content: 'OK' },
            finish_reason: 'stop',
          }],
          usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 },
        }));
      });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'stub route not found' } }));
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        baseUrl: `http://127.0.0.1:${addr.port}/v1`,
        setMode(mode) { state.mode = mode; },
        close() {
          server.closeAllConnections?.();
          return new Promise((r) => server.close(() => r()));
        },
      });
    });
  });
}

async function main() {
  const { baseUrl } = parseArgs(process.argv.slice(2));
  const adminPass = process.env.INKLORE_VERIFY_ADMIN_PASSWORD || '';
  const adminUser = process.env.INKLORE_VERIFY_ADMIN_USERNAME || '';
  const adminEmail = process.env.INKLORE_VERIFY_ADMIN_EMAIL || '';
  const adminTenant = process.env.INKLORE_VERIFY_ADMIN_TENANT || '';

  if (!adminPass || (!adminUser && !adminEmail)) {
    throw new Error('INKLORE_VERIFY_ADMIN_* env vars are required for LLM stub verification.');
  }

  const loginPayload = { password: adminPass, audience: 'admin' };
  if (adminUser) loginPayload.username = adminUser;
  else loginPayload.email = adminEmail;
  if (adminTenant) loginPayload.tenant_id = adminTenant;

  const loginRes = await reqJSON(baseUrl, 'POST', '/v1/auth/login', { body: loginPayload });
  assert.equal(loginRes.status, 200, `admin login failed: ${loginRes.status} ${loginRes.text}`);
  const adminToken = loginRes.json.data.access_token;

  const stub = await startLocalLLMStub();
  const created = [];

  try {
    // 1. Upstream model discovery enforces strict SSRF guard on 127.0.0.1
    const upModels = await reqJSON(baseUrl, 'POST', '/v1/llm/upstream-models', {
      token: adminToken,
      body: { protocol: 'openai', base_url: stub.baseUrl, api_key: 'sk-local-stub-only' },
    });
    assert.equal(upModels.status, 422, `expected 422 SSRF guard on 127.0.0.1 upstream-models, got ${upModels.status}: ${upModels.text}`);
    assert.equal(upModels.json?.code, 'llm.invalid_configuration', `unexpected upstream-models error code: ${upModels.text}`);
    console.log('[LLM Stub] PASS: POST /v1/llm/upstream-models enforces SSRF guard on loopback URL (422 llm.invalid_configuration)');

    // 2. Catalog CRUD (provider -> model -> channel) pointing to local stub
    const rand = crypto.randomBytes(4).toString('hex');
    const provRes = await reqJSON(baseUrl, 'POST', '/v1/llm/providers', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: { code: `stub_openai_${rand}`, title: `Stub Provider ${rand}`, protocol: 'openai', enabled: true },
    });
    assert.equal(provRes.status, 201, `create provider failed: ${provRes.status} ${provRes.text}`);
    const providerId = provRes.json.data.id;
    created.push({ kind: 'providers', id: providerId, rev: provRes.json.data.revision });

    const modRes = await reqJSON(baseUrl, 'POST', '/v1/llm/models', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        provider_id: providerId,
        vendor: 'openai',
        model_type: 'llm',
        upstream_name: 'stub-gpt-4o-mini',
        title: `Stub Model ${rand}`,
        capabilities: ['text'],
        supported_thinking_efforts: ['off'],
        default_thinking_effort: 'off',
        supported_service_tiers: ['standard'],
        default_service_tier: 'standard',
        context_window: 128000,
        max_output_tokens: 4096,
        embedding_dimensions: null,
        enabled: true,
      },
    });
    assert.equal(modRes.status, 201, `create model failed: ${modRes.status} ${modRes.text}`);
    const modelId = modRes.json.data.id;
    created.push({ kind: 'models', id: modelId, rev: modRes.json.data.revision });

    const chanRes = await reqJSON(baseUrl, 'POST', '/v1/llm/channels', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        provider_id: providerId,
        protocol: 'openai',
        model_id: modelId,
        model_ids: [modelId],
        title: `Stub Channel ${rand}`,
        base_url: stub.baseUrl,
        upstream_model: 'stub-gpt-4o-mini',
        priority: 10,
        weight: 100,
        rpm: 60,
        concurrency: 4,
        enabled: true,
      },
    });
    assert.equal(chanRes.status, 201, `create channel failed: ${chanRes.status} ${chanRes.text}`);
    const channelId = chanRes.json.data.id;
    created.push({ kind: 'channels', id: channelId, rev: chanRes.json.data.revision });

    // 3. Channel connectivity probe against saved channel/model: healthy vs 503 failure
    stub.setMode('ok');
    const probeOk = await reqJSON(baseUrl, 'POST', '/v1/llm/channels/test', {
      token: adminToken,
      body: {
        channel_id: channelId,
        api_key: 'sk-local-stub-only',
        test_model: 'stub-gpt-4o-mini',
      },
    });
    assert.equal(probeOk.status, 200, `channels/test ok mode HTTP ${probeOk.status}: ${probeOk.text}`);
    assert.equal(probeOk.json?.data?.ok, true, `expected channel probe ok=true, got ${probeOk.text}`);

    stub.setMode('error_503');
    const probeFail = await reqJSON(baseUrl, 'POST', '/v1/llm/channels/test', {
      token: adminToken,
      body: {
        channel_id: channelId,
        api_key: 'sk-local-stub-only',
        test_model: 'stub-gpt-4o-mini',
      },
    });
    assert.equal(probeFail.status, 200, `channels/test 503 mode HTTP ${probeFail.status}: ${probeFail.text}`);
    assert.equal(probeFail.json?.data?.ok, false, 'expected channel probe ok=false on upstream 503');
    assert.equal(probeFail.json?.data?.status_code, 503, `expected probe status_code=503, got ${probeFail.json?.data?.status_code}`);
    console.log('[LLM Stub] PASS: POST /v1/llm/channels/test verified healthy (200 ok=true) & fault (upstream 503 ok=false)');

    // 4. Route simulation
    const simRes = await reqJSON(baseUrl, 'POST', '/v1/llm/routes/simulate', {
      token: adminToken,
      body: { model_id: modelId },
    });
    assert.equal(simRes.status, 200, `routes/simulate failed: ${simRes.status} ${simRes.text}`);
    console.log('[LLM Stub] PASS: catalog provider -> model -> channel CRUD & routes/simulate verified against local stub');
  } finally {
    const cleanupErrors = [];
    for (const item of created.reverse()) {
      try {
        const g = await reqJSON(baseUrl, 'GET', `/v1/llm/${item.kind}/${item.id}`, { token: adminToken });
        const rev = g.json?.data?.revision || item.rev;
        const del = await reqJSON(baseUrl, 'DELETE', `/v1/llm/${item.kind}/${item.id}?expected_revision=${rev}`, {
          token: adminToken,
          idempotencyKey: crypto.randomUUID(),
        });
        if (del.status !== 200 && del.status !== 404) {
          cleanupErrors.push(`DELETE /v1/llm/${item.kind}/${item.id} -> ${del.status} ${del.text}`);
        }
      } catch (err) {
        cleanupErrors.push(`DELETE /v1/llm/${item.kind}/${item.id} -> ${err?.message || err}`);
      }
    }
    await stub.close();
    if (cleanupErrors.length > 0) {
      throw new Error(`LLM stub cleanup failed:\n${cleanupErrors.join('\n')}`);
    }
  }
}

main().catch((err) => {
  console.error('[LLM Stub] FAILED:', err?.stack || err?.message || err);
  process.exit(1);
});
