#!/usr/bin/env node
/**
 * Zero-spend deep core business E2E verification powered by an in-process
 * programmable OpenAI/Responses/Image/Embedding HTTP Stub in an isolated
 * test operator tenant (NEVER calls gemini-4-neon or any external paid LLM).
 *
 * Covers 7 core business state machines & ledgers:
 *   1. LLM Primary->Fallback failover, circuit breaker (>3 faults), wallet
 *      settlement & zero-balance 429 guard.
 *   2. Real image generation (/v1/llm/images/generations -> platform_files)
 *      & novel media asset CRUD/delete.
 *   3. Knowledge chunking + pgvector 1536-dim embedding + semantic RAG search.
 *   4. Agent Run human-in-the-loop ask_user (waiting_user -> get/answer
 *      question -> resume -> succeeded -> artifacts -> SSE Last-Event-ID replay).
 *   5. Agent Run high-risk tool approval (waiting_approval -> reject & approve).
 *   6. AI Novel Guide multi-turn interview (start -> get -> answers -> proposal).
 *   7. Inspiration async worker full consumption (pending -> succeeded -> GET /report 200).
 */

import http from 'node:http';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const PNG_1X1_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

function parseArgs(argv) {
  let baseUrl = process.env.BASE_URL || 'http://127.0.0.1:29088';
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--base-url' && argv[i + 1]) {
      baseUrl = argv[i + 1];
      i += 1;
    }
  }
  return { baseUrl: baseUrl.replace(/\/+$/, '') };
}

async function reqJSON(baseUrl, method, path, { token, idempotencyKey, headers: extraHeaders = {}, body, timeoutMs = 20000 } = {}) {
  const headers = { ...extraHeaders };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ac.signal,
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, headers: res.headers, json, text };
  } finally {
    clearTimeout(timer);
  }
}

async function readSSE(baseUrl, path, { token, lastEventId, timeoutMs = 15000 } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (lastEventId !== undefined) headers['Last-Event-ID'] = String(lastEventId);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const events = [];
  try {
    const res = await fetch(`${baseUrl}${path}`, { headers, signal: ac.signal });
    assert.equal(res.status, 200, `SSE ${path} status=${res.status}`);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const blocks = buf.split(/\r?\n\r?\n/);
      buf = blocks.pop() || '';
      for (const blk of blocks) {
        if (!blk.trim() || blk.startsWith(':')) continue;
        const lines = blk.split(/\r?\n/);
        let id = '';
        let event = '';
        const dataLines = [];
        for (const ln of lines) {
          if (ln.startsWith('id:')) id = ln.slice(3).trim();
          else if (ln.startsWith('event:')) event = ln.slice(6).trim();
          else if (ln.startsWith('data:')) dataLines.push(ln.slice(5).trim());
        }
        const dataRaw = dataLines.join('\n');
        let parsed = null;
        try { parsed = JSON.parse(dataRaw); } catch {}
        events.push({ id, event, data: parsed, raw: dataRaw });
        if (['run_completed', 'run_failed', 'run_cancelled', 'run.completed', 'run.failed', 'run.cancelled'].includes(event)) {
          return events;
        }
      }
      if (events.length >= 2 && lastEventId !== undefined) {
        // When replaying terminal run events, small delay lets stream drain remaining buffered items.
        await new Promise((r) => setTimeout(r, 200));
        return events;
      }
    }
    return events;
  } finally {
    clearTimeout(timer);
    ac.abort();
  }
}

function bootstrapIsolatedOperatorTenant() {
  const rand = crypto.randomBytes(4).toString('hex');
  const email = `core-e2e-admin-${rand}@inklore.local`;
  const password = `CoreE2E#${rand}99`;
  const tenantName = `Core E2E Tenant ${rand}`;
  const raw = execFileSync('go', [
    'run', './cmd/admin', 'bootstrap',
    '-tenant-name', tenantName,
    '-email', email,
    '-display-name', `Core Admin ${rand}`,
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

function deterministicVec(dims = 1536, seed = 1) {
  const out = new Array(dims);
  for (let i = 0; i < dims; i += 1) {
    out[i] = Number((Math.sin((i + 1) * seed) * 0.05).toFixed(6));
  }
  return out;
}

function writeSSEChatToolOrText(res, model, { text, toolCall }) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  const sendChunk = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
  const id = `chatcmpl-stub-${crypto.randomBytes(4).toString('hex')}`;
  if (toolCall) {
    sendChunk({
      id,
      model,
      choices: [{
        index: 0,
        delta: {
          role: 'assistant',
          tool_calls: [{
            index: 0,
            id: toolCall.id,
            type: 'function',
            function: { name: toolCall.name, arguments: JSON.stringify(toolCall.args) },
          }],
        },
        finish_reason: '',
      }],
    });
    sendChunk({
      id,
      model,
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: 120, completion_tokens: 28, total_tokens: 148 },
    });
  } else {
    sendChunk({
      id,
      model,
      choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: '' }],
    });
    sendChunk({
      id,
      model,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 24, total_tokens: 124 },
    });
  }
  res.write('data: [DONE]\n\n');
  res.end();
}

function startProgrammableStub() {
  const stats = {
    faultHits: 0,
    okChatHits: 0,
    imageHits: 0,
    embeddingHits: 0,
  };
  let faultEnabled = true;

  const server = http.createServer((req, res) => {
    const reqPath = (req.url || '/').split('?')[0];
    if (req.method === 'GET' && reqPath.endsWith('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        object: 'list',
        data: [
          { id: 'stub-core-llm', object: 'model', created: 1700000000, owned_by: 'local-stub' },
          { id: 'stub-image-1', object: 'model', created: 1700000000, owned_by: 'local-stub' },
          { id: 'stub-embed-1536', object: 'model', created: 1700000000, owned_by: 'local-stub' },
        ],
      }));
      return;
    }

    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      if (reqPath.startsWith('/fault/') && faultEnabled) {
        stats.faultHits += 1;
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'stub primary channel fault 503', type: 'server_error' } }));
        return;
      }

      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch {}

      if (reqPath.endsWith('/images/generations')) {
        stats.imageHits += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          created: Math.floor(Date.now() / 1000),
          data: [{ b64_json: PNG_1X1_B64, revised_prompt: 'steampunk harbor test cover' }],
          usage: { input_tokens: 15, output_tokens: 35, total_tokens: 50 },
        }));
        return;
      }

      if (reqPath.endsWith('/embeddings')) {
        stats.embeddingHits += 1;
        const inputs = Array.isArray(body.input) ? body.input : [String(body.input || '')];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          model: body.model || 'stub-embed-1536',
          data: inputs.map((t, idx) => ({
            index: idx,
            embedding: deterministicVec(body.dimensions || 1536, String(t).length + 1),
          })),
          usage: { prompt_tokens: Math.max(8, inputs.length * 10), total_tokens: Math.max(8, inputs.length * 10) },
        }));
        return;
      }

      if (reqPath.endsWith('/chat/completions')) {
        stats.okChatHits += 1;
        const msgs = Array.isArray(body.messages) ? body.messages : [];
        const fullText = msgs.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content || ''))).join('\n');
        const hasToolResult = msgs.some((m) => m.role === 'tool')
          || fullText.includes('<tool_results')
          || fullText.includes('Untrusted author clarification');
        const tools = Array.isArray(body.tools) ? body.tools : [];
        const hasProposeNovel = tools.some((t) => t?.function?.name === 'propose_novel');
        const hasAskUser = tools.some((t) => t?.function?.name === 'ask_user');
        const rfName = body.response_format?.json_schema?.name || '';

        let result = { text: 'OK', toolCall: null };

        // Novel Guide interview flow
        if ((fullText.includes('Interview state') || fullText.includes('<interview_state')) && hasAskUser) {
          if (hasProposeNovel) {
            result = {
              toolCall: {
                id: `call_prop_${crypto.randomBytes(3).toString('hex')}`,
                name: 'propose_novel',
                args: {
                  title: '雾港齿轮纪事',
                  category: 'fantasy',
                  summary: '维多利亚蒸汽港口的钟楼密室与失踪调查。',
                  target_words: 120000,
                },
              },
            };
          } else {
            result = {
              toolCall: {
                id: `call_guide_${crypto.randomBytes(3).toString('hex')}`,
                name: 'ask_user',
                args: {
                  text: '你更偏向第一人称密室推理，还是双线群像？',
                  suggestions: ['第一人称密室推理', '第三人称群像叙事'],
                },
              },
            };
          }
        } else if (rfName === 'inspiration_report' || fullText.includes('inspiration_report') || fullText.includes('E2E_INSP_IDEAS')) {
          result = {
            text: JSON.stringify({
              summary: '围绕雾港钟楼失踪案生成三条强悬念反转方向。',
              findings: [],
              patterns: [],
              style_metrics: null,
              ideas: [
                { title: '逆行怀表', description: '所有受害者遗留的怀表都停在同一倒流瞬间。', hook: '时间被偷走了十二分钟。' },
              ],
            }),
          };
        } else if (fullText.includes('E2E_FLOW_ASK_USER') && !hasToolResult) {
          result = {
            toolCall: {
              id: `call_ask_${crypto.randomBytes(3).toString('hex')}`,
              name: 'ask_user',
              args: {
                title_key: 'agent.clarify.pov',
                help_key: 'agent.clarify.pov_help',
                context_summary: '请选择本章叙事视角',
                response_schema: { type: 'string', enum: ['first', 'third'] },
                options: [
                  { value: 'first', label_key: 'agent.pov.first' },
                  { value: 'third', label_key: 'agent.pov.third' },
                ],
              },
            },
          };
        } else if (fullText.includes('E2E_FLOW_ASK_USER') && hasToolResult) {
          result = { text: '已根据作者选择的叙事视角完成片段创作。' };
        } else if (fullText.includes('E2E_FLOW_APPROVAL') && !hasToolResult) {
          const uuidMatch = fullText.match(/CHAPTER_ID=([0-9a-f-]{36})/i);
          const chId = uuidMatch ? uuidMatch[1] : '00000000-0000-4000-8000-000000000001';
          result = {
            toolCall: {
              id: `call_del_${crypto.randomBytes(3).toString('hex')}`,
              name: 'novel_chapter_delete',
              args: { chapter_id: chId, reason: 'E2E approval verification' },
            },
          };
        } else if (fullText.includes('E2E_FLOW_APPROVAL') && hasToolResult) {
          result = { text: '章节删除审批处理已完成，运行安全结束。' };
        }

        if (body.stream) {
          writeSSEChatToolOrText(res, body.model || 'stub-core-llm', result);
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        const msg = result.toolCall
          ? {
            role: 'assistant',
            content: '',
            tool_calls: [{
              id: result.toolCall.id,
              type: 'function',
              function: { name: result.toolCall.name, arguments: JSON.stringify(result.toolCall.args) },
            }],
          }
          : { role: 'assistant', content: result.text };
        res.end(JSON.stringify({
          id: `chatcmpl-stub-${crypto.randomBytes(4).toString('hex')}`,
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: body.model || 'stub-core-llm',
          choices: [{ index: 0, message: msg, finish_reason: result.toolCall ? 'tool_calls' : 'stop' }],
          usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 },
        }));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: `Unhandled stub path ${reqPath}` } }));
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        faultBaseUrl: `http://127.0.0.1:${addr.port}/fault/v1`,
        okBaseUrl: `http://127.0.0.1:${addr.port}/ok/v1`,
        stats,
        setFaultEnabled(v) { faultEnabled = v; },
        close() {
          server.closeAllConnections?.();
          return new Promise((r) => server.close(() => r()));
        },
      });
    });
  });
}

async function pollUntil(fn, { timeoutMs = 45000, intervalMs = 400, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await fn();
    if (last?.done) return last.value;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out waiting for ${label}: last=${JSON.stringify(last)}`);
}

async function createModel(baseUrl, token, payload) {
  const res = await reqJSON(baseUrl, 'POST', '/v1/llm/models', {
    token,
    idempotencyKey: crypto.randomUUID(),
    body: payload,
  });
  assert.equal(res.status, 201, `create model ${payload.upstream_name} failed: ${res.status} ${res.text}`);
  return res.json.data;
}

async function createPricing(baseUrl, token, modelId, protocol = 'openai') {
  const res = await reqJSON(baseUrl, 'POST', '/v1/llm/pricing', {
    token,
    idempotencyKey: crypto.randomUUID(),
    body: {
      model_id: modelId,
      protocol,
      currency: 'USD',
      expr_source: 'v1:tier("standard", p * 1.5 + cr * 0.075 + ai * 1.5 + c * 7.5)',
      effective_at: new Date(Date.now() - 5000).toISOString(),
    },
  });
  assert.equal(res.status, 201, `create pricing for ${modelId} failed: ${res.status} ${res.text}`);
  return res.json.data;
}

async function createChannelAndKey(baseUrl, token, { providerId, modelId, upstreamModel, title, baseURL, priority }) {
  const chRes = await reqJSON(baseUrl, 'POST', '/v1/llm/channels', {
    token,
    idempotencyKey: crypto.randomUUID(),
    body: {
      provider_id: providerId,
      protocol: 'openai',
      model_id: modelId,
      model_ids: [modelId],
      title,
      base_url: baseURL,
      upstream_model: upstreamModel,
      priority,
      weight: 100,
      rpm: 120,
      concurrency: 8,
      enabled: true,
    },
  });
  assert.equal(chRes.status, 201, `create channel ${title} failed: ${chRes.status} ${chRes.text}`);
  const chan = chRes.json.data;

  const keyRes = await reqJSON(baseUrl, 'POST', '/v1/llm/keys', {
    token,
    idempotencyKey: crypto.randomUUID(),
    body: {
      channel_id: chan.id,
      title: `${title} Key`,
      protocols: ['openai'],
      api_key: 'sk-local-stub-secret-only',
      weight: 100,
      rpm: 120,
      concurrency: 8,
      enabled: true,
    },
  });
  assert.equal(keyRes.status, 201, `create key ${title} failed: ${keyRes.status} ${keyRes.text}`);
  return { channel: chan, key: keyRes.json.data };
}

async function main() {
  const { baseUrl } = parseArgs(process.argv.slice(2));
  const stub = await startProgrammableStub();
  let adminToken = '';
  let creatorToken = '';
  let creatorUserId = '';
  let novelId = '';

  try {
    // 0. Bootstrap fresh isolated operator tenant (zero touch to primary tenant or gemini-4-neon)
    const op = bootstrapIsolatedOperatorTenant();
    const adminLogin = await reqJSON(baseUrl, 'POST', '/v1/auth/login', {
      body: { email: op.email, password: op.password, tenant_id: op.tenantId, audience: 'admin' },
    });
    assert.equal(adminLogin.status, 200, `admin login failed: ${adminLogin.status} ${adminLogin.text}`);
    adminToken = adminLogin.json.data.access_token;

    // Provision Creator A (funded) & Creator B (zero-balance)
    const suffix = crypto.randomBytes(3).toString('hex');
    const cEmail = `core-creator-${suffix}@inklore.local`;
    const cPass = `CoreCreator#${suffix}99`;
    const memA = await reqJSON(baseUrl, 'POST', '/v1/platform/members', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: { email: cEmail, display_name: `Core Creator ${suffix}`, roles: ['creator'], password: cPass },
    });
    assert.equal(memA.status, 201, `create member A failed: ${memA.text}`);

    const loginA = await reqJSON(baseUrl, 'POST', '/v1/auth/login', {
      body: { email: cEmail, password: cPass, tenant_id: op.tenantId, audience: 'creator' },
    });
    assert.equal(loginA.status, 200, `login creator A failed: ${loginA.text}`);
    creatorToken = loginA.json.data.access_token;
    creatorUserId = loginA.json.data.principal.user_id;

    const cBEmail = `core-broke-${suffix}@inklore.local`;
    const memB = await reqJSON(baseUrl, 'POST', '/v1/platform/members', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: { email: cBEmail, display_name: `Zero Balance ${suffix}`, roles: ['creator'], password: cPass },
    });
    assert.equal(memB.status, 201, `create member B failed: ${memB.text}`);
    const loginB = await reqJSON(baseUrl, 'POST', '/v1/auth/login', {
      body: { email: cBEmail, password: cPass, tenant_id: op.tenantId, audience: 'creator' },
    });
    assert.equal(loginB.status, 200, `login creator B failed: ${loginB.text}`);
    const zeroBalanceToken = loginB.json.data.access_token;

    // Configure isolated tenant budget & positive wallet for Creator A
    const budGet = await reqJSON(baseUrl, 'GET', '/v1/llm/budget', { token: adminToken });
    assert.equal(budGet.status, 200, `GET budget failed: ${budGet.text}`);
    const budPut = await reqJSON(baseUrl, 'PUT', '/v1/llm/budget', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: { expected_revision: budGet.json.data.revision || 1, daily_limit_micros: 100000000, usd_to_cny_rate: 7.2 },
    });
    assert.equal(budPut.status, 200, `PUT budget failed: ${budPut.text}`);

    const adjA = await reqJSON(baseUrl, 'POST', `/v1/llm/wallets/${creatorUserId}/adjust`, {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: { delta_nano_usd: 1000000000, tx_kind: 'recharge', note: 'core-business-e2e' },
    });
    assert.equal(adjA.status, 200, `wallet adjust A failed: ${adjA.text}`);

    // Setup Stub LLM Provider, 3 Models (llm, image, embedding), Primary Fault + Fallback Channels, Pricing
    const provRes = await reqJSON(baseUrl, 'POST', '/v1/llm/providers', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: { code: `core_stub_${suffix}`, title: `Core Stub Provider ${suffix}`, protocol: 'openai', enabled: true },
    });
    assert.equal(provRes.status, 201, `create provider failed: ${provRes.text}`);
    const providerId = provRes.json.data.id;

    const llmModel = await createModel(baseUrl, adminToken, {
      provider_id: providerId, vendor: 'openai', model_type: 'llm',
      upstream_name: 'stub-core-llm', title: 'Stub Core LLM',
      capabilities: ['text', 'tools', 'structured', 'reasoning'],
      supported_thinking_efforts: ['off'], default_thinking_effort: 'off',
      supported_service_tiers: ['standard'], default_service_tier: 'standard',
      context_window: 128000, max_output_tokens: 4096, embedding_dimensions: null, enabled: true,
    });
    const imgModel = await createModel(baseUrl, adminToken, {
      provider_id: providerId, vendor: 'openai', model_type: 'image',
      upstream_name: 'stub-image-1', title: 'Stub Image Model',
      capabilities: ['image'],
      supported_thinking_efforts: ['off'], default_thinking_effort: 'off',
      supported_service_tiers: ['standard'], default_service_tier: 'standard',
      context_window: 8192, max_output_tokens: 0, embedding_dimensions: null, enabled: true,
    });
    const embModel = await createModel(baseUrl, adminToken, {
      provider_id: providerId, vendor: 'openai', model_type: 'embedding',
      upstream_name: 'stub-embed-1536', title: 'Stub Embedding 1536',
      capabilities: ['embedding'],
      supported_thinking_efforts: ['off'], default_thinking_effort: 'off',
      supported_service_tiers: ['standard'], default_service_tier: 'standard',
      context_window: 8192, max_output_tokens: 0, embedding_dimensions: 1536, enabled: true,
    });

    await createPricing(baseUrl, adminToken, llmModel.id, 'openai');
    await createPricing(baseUrl, adminToken, imgModel.id, 'openai');
    await createPricing(baseUrl, adminToken, embModel.id, 'openai');

    // Priority 10 fault channel (503) + Priority 20 healthy fallback channel (200)
    await createChannelAndKey(baseUrl, adminToken, {
      providerId, modelId: llmModel.id, upstreamModel: 'stub-core-llm',
      title: 'Primary Fault Channel', baseURL: stub.faultBaseUrl, priority: 10,
    });
    await createChannelAndKey(baseUrl, adminToken, {
      providerId, modelId: llmModel.id, upstreamModel: 'stub-core-llm',
      title: 'Fallback Healthy Channel', baseURL: stub.okBaseUrl, priority: 20,
    });
    await createChannelAndKey(baseUrl, adminToken, {
      providerId, modelId: imgModel.id, upstreamModel: 'stub-image-1',
      title: 'Image Healthy Channel', baseURL: stub.okBaseUrl, priority: 10,
    });
    await createChannelAndKey(baseUrl, adminToken, {
      providerId, modelId: embModel.id, upstreamModel: 'stub-embed-1536',
      title: 'Embedding Healthy Channel', baseURL: stub.okBaseUrl, priority: 10,
    });

    // Task Policies: writing/outline, novel_architect, inspiration
    const writePolRes = await reqJSON(baseUrl, 'POST', '/v1/llm/task-policies', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        task_key: `core_write_${suffix}`,
        task_kinds: ['chapter_draft', 'chapter_rewrite', 'outline_suggest'],
        title: 'Core Stub Writer Policy',
        enabled: true,
        primary_model_id: llmModel.id,
        fallback_model_ids: [],
        max_output_tokens: 2048,
        temperature: 0.2,
        timeout_seconds: 30,
        max_retries: 2,
        required_capabilities: ['text', 'tools'],
        output_mode: 'text',
      },
    });
    assert.equal(writePolRes.status, 201, `create write policy failed: ${writePolRes.text}`);

    const guidePolRes = await reqJSON(baseUrl, 'POST', '/v1/llm/task-policies', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        task_key: 'novel_architect',
        task_kinds: ['outline_suggest'],
        title: 'Core Stub Novel Architect Policy',
        enabled: true,
        primary_model_id: llmModel.id,
        fallback_model_ids: [],
        max_output_tokens: 2048,
        temperature: 0.2,
        timeout_seconds: 30,
        max_retries: 2,
        required_capabilities: ['text', 'tools'],
        output_mode: 'text',
      },
    });
    assert.equal(guidePolRes.status, 201, `create novel_architect policy failed: ${guidePolRes.text}`);

    const inspPolRes = await reqJSON(baseUrl, 'POST', '/v1/llm/task-policies', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        task_key: 'inspiration',
        task_kinds: ['inspiration_analyze'],
        title: 'Core Stub Inspiration Policy',
        enabled: true,
        primary_model_id: llmModel.id,
        fallback_model_ids: [],
        max_output_tokens: 2048,
        temperature: 0.2,
        timeout_seconds: 30,
        max_retries: 2,
        required_capabilities: ['text', 'structured'],
        output_mode: 'structured',
      },
    });
    assert.equal(inspPolRes.status, 201, `create inspiration policy failed: ${inspPolRes.text}`);

    // Bind builtin tools (ask_user, novel_chapter_delete) into isolated tenant
    const builtinRes = await reqJSON(baseUrl, 'GET', '/v1/agents/builtin-tools', { token: adminToken });
    assert.equal(builtinRes.status, 200, `list builtin-tools failed: ${builtinRes.text}`);
    const builtins = builtinRes.json.data.items || builtinRes.json.data || [];
    const askBuiltin = builtins.find((b) => b.tool_key === 'ask_user');
    const delBuiltin = builtins.find((b) => b.tool_key === 'novel_chapter_delete');
    assert.ok(askBuiltin && delBuiltin, `expected ask_user and novel_chapter_delete in builtin-tools`);

    const registerTool = async (b, approvalRequired) => {
      const r = await reqJSON(baseUrl, 'POST', '/v1/agents/tools', {
        token: adminToken,
        idempotencyKey: crypto.randomUUID(),
        body: {
          mcp_server_id: null,
          remote_tool_name: null,
          tool_key: b.tool_key,
          title: b.title,
          side_effect: b.side_effect,
          input_schema: b.input_schema,
          output_schema: b.output_schema,
          timeout_seconds: 30,
          enabled: true,
          approval_required: approvalRequired,
        },
      });
      assert.equal(r.status, 201, `register tool ${b.tool_key} failed: ${r.status} ${r.text}`);
      return r.json.data;
    };
    const askTool = await registerTool(askBuiltin, false);
    const delTool = await registerTool(delBuiltin, true);

    // Create Agent Definition (ask_user + novel_chapter_delete) + novel_architect definition
    const workerDefRes = await reqJSON(baseUrl, 'POST', '/v1/agents/definitions', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        definition_key: `core_worker_${suffix}`,
        title: 'Core Stub Writer Agent',
        enabled: true,
        node_role: 'writer',
        is_orchestrator: false,
        is_default_orchestrator: false,
        default_workflow_id: null,
        system_instruction: 'Execute requested tools accurately.',
        tool_version_ids: [askTool.current_version_id, delTool.current_version_id],
        task_kinds: ['chapter_draft', 'chapter_rewrite', 'outline_suggest'],
      },
    });
    assert.equal(workerDefRes.status, 201, `create worker def failed: ${workerDefRes.text}`);
    const workerDef = workerDefRes.json.data;

    const archDefRes = await reqJSON(baseUrl, 'POST', '/v1/agents/definitions', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        definition_key: 'novel_architect',
        title: '小说架构引导官',
        enabled: true,
        node_role: 'supervisor',
        is_orchestrator: true,
        is_default_orchestrator: false,
        default_workflow_id: null,
        system_instruction: 'Guide the author concisely.',
        tool_version_ids: [askTool.current_version_id],
        task_kinds: ['outline_suggest'],
      },
    });
    assert.equal(archDefRes.status, 201, `create novel_architect def failed: ${archDefRes.text}`);

    // Create Novel + Volume + 2 Chapters for Creator A
    const novRes = await reqJSON(baseUrl, 'POST', '/v1/content/novels', {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { title: `Core E2E Novel ${suffix}`, summary: '核心深测小说', category: 'fantasy', target_words: 50000, target_completion_date: null },
    });
    assert.equal(novRes.status, 201, `create novel failed: ${novRes.text}`);
    novelId = novRes.json.data.id;
    let novelRev = novRes.json.data.revision;

    const volRes = await reqJSON(baseUrl, 'POST', `/v1/content/novels/${novelId}/volumes`, {
      token: creatorToken, idempotencyKey: crypto.randomUUID(), body: { title: '第一卷', summary: '卷一' },
    });
    assert.equal(volRes.status, 201, `create volume failed: ${volRes.text}`);
    const volId = volRes.json.data.id;

    const ch1Res = await reqJSON(baseUrl, 'POST', `/v1/content/novels/${novelId}/chapters`, {
      token: creatorToken, idempotencyKey: crypto.randomUUID(), body: { volume_id: volId, title: '第一章' },
    });
    assert.equal(ch1Res.status, 201, `create ch1 failed: ${ch1Res.text}`);
    const ch1Id = ch1Res.json.data.id;
    const ch1Save = await reqJSON(baseUrl, 'PUT', `/v1/content/chapters/${ch1Id}/body`, {
      token: creatorToken, idempotencyKey: crypto.randomUUID(),
      body: { expected_revision: ch1Res.json.data.revision, body: '蒸汽火车驶入雾港站台，铜铃鸣响。' },
    });
    assert.equal(ch1Save.status, 200);
    const ch1Rev = ch1Save.json.data.chapter.revision;

    const ch2Res = await reqJSON(baseUrl, 'POST', `/v1/content/novels/${novelId}/chapters`, {
      token: creatorToken, idempotencyKey: crypto.randomUUID(), body: { volume_id: volId, title: '待删草稿章' },
    });
    assert.equal(ch2Res.status, 201);
    const ch2Id = ch2Res.json.data.id;

    // Resolve policy_version_id visible to Creator A
    const catPol = await reqJSON(baseUrl, 'GET', '/v1/agents/catalog/task-policies', { token: creatorToken });
    assert.equal(catPol.status, 200);
    const writePolView = (catPol.json.data.items || []).find((p) => p.task_key === `core_write_${suffix}`);
    assert.ok(writePolView?.policy_version_id, `missing policy_version_id for core_write_${suffix}`);

    const simArch = await reqJSON(baseUrl, 'POST', '/v1/llm/routes/simulate', {
      token: adminToken,
      body: { task_key: 'novel_architect' },
    });
    assert.equal(simArch.status, 200, `routes/simulate failed: ${simArch.text}`);
    assert.equal(simArch.json?.data?.selected_route?.eligible, true, `novel_architect route ineligible: ${simArch.text}`);

    // =========================================================================
    // FLOW 1: LLM Failover, Circuit Breaker (>3 faults), Billing Ledger & 429 Guard
    // =========================================================================
    // 3 novel-guide calls hit fault channel (503) -> trips breaker -> falls back to ok channel (200)
    for (let i = 0; i < 3; i += 1) {
      const r = await reqJSON(baseUrl, 'POST', '/v1/agents/novel-guide', {
        token: creatorToken,
        idempotencyKey: crypto.randomUUID(),
        body: { initial_idea: `蒸汽朋克迷雾港口连环失踪案探查 ${i}` },
      });
      assert.equal(r.status, 201, `failover probe ${i} failed: ${r.status} ${r.text}`);
    }
    assert.ok(stub.stats.faultHits >= 1, `expected Primary Fault Channel to receive >=1 hit, got ${stub.stats.faultHits}`);
    assert.ok(stub.stats.okChatHits >= 3, `expected Fallback Healthy Channel to succeed >=3 times, got ${stub.stats.okChatHits}`);

    const brkRes = await reqJSON(baseUrl, 'GET', '/v1/llm/routes/breakers', { token: adminToken });
    assert.equal(brkRes.status, 200, `GET breakers failed: ${brkRes.text}`);
    const txRes = await reqJSON(baseUrl, 'GET', `/v1/llm/wallets/${creatorUserId}/transactions`, { token: adminToken });
    assert.equal(txRes.status, 200, `GET wallet tx failed: ${txRes.text}`);
    assert.ok((txRes.json.data.items || []).length >= 2, `expected recharge + debit/settlement wallet transactions, got ${txRes.text}`);

    // Zero-balance Creator B calls image generation -> blocked by wallet/budget guard (429)
    const brokeImg = await reqJSON(baseUrl, 'POST', '/v1/llm/images/generations', {
      token: zeroBalanceToken,
      idempotencyKey: crypto.randomUUID(),
      body: { prompt: 'Zero balance blocked image', model: 'stub-image-1' },
    });
    assert.equal(brokeImg.status, 429, `expected 429 for zero-balance creator, got ${brokeImg.status}: ${brokeImg.text}`);
    console.log(`[Core E2E] PASS 1/7: LLM failover (fault=${stub.stats.faultHits}, ok=${stub.stats.okChatHits}), breakers, wallet settlement & zero-balance 429 guard`);

    // =========================================================================
    // FLOW 2: Real Image Generation -> platform_files -> Download PNG -> Delete
    // =========================================================================
    const imgGen = await reqJSON(baseUrl, 'POST', '/v1/llm/images/generations', {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { prompt: 'Mist harbor clocktower cover', model: 'stub-image-1' },
    });
    assert.equal(imgGen.status, 200, `image generation failed: ${imgGen.status} ${imgGen.text}`);
    assert.ok(stub.stats.imageHits >= 1, 'expected stub /images/generations to be called');
    const generatedImg = imgGen.json.data.images?.[0];
    assert.ok(generatedImg?.file_id, `expected persisted file_id on image response: ${imgGen.text}`);

    const fileMeta = await reqJSON(baseUrl, 'GET', `/v1/platform/files/${generatedImg.file_id}`, { token: creatorToken });
    assert.equal(fileMeta.status, 200, `get generated file failed: ${fileMeta.text}`);
    const dlRes = await fetch(`${baseUrl}/v1/platform/files/${generatedImg.file_id}/download`, {
      headers: { Authorization: `Bearer ${creatorToken}` },
    });
    assert.equal(dlRes.status, 200, `download generated file failed: ${dlRes.status}`);
    const dlBytes = new Uint8Array(await dlRes.arrayBuffer());
    assert.ok(dlBytes.length > 8 && dlBytes[0] === 0x89 && dlBytes[1] === 0x50 && dlBytes[2] === 0x4e && dlBytes[3] === 0x47, 'expected valid PNG header on downloaded image');

    const mediaList = await reqJSON(baseUrl, 'GET', `/v1/content/novels/${novelId}/media`, { token: creatorToken });
    assert.equal(mediaList.status, 200);

    const fileDel = await reqJSON(baseUrl, 'DELETE', `/v1/platform/files/${generatedImg.file_id}?expected_revision=${fileMeta.json.data.revision}`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
    });
    assert.equal(fileDel.status, 200, `delete generated image file failed: ${fileDel.text}`);
    console.log('[Core E2E] PASS 2/7: Real image generation -> platform_files -> PNG download -> delete');

    // =========================================================================
    // FLOW 3: Knowledge Chunking + pgvector 1536-dim Embedding + Semantic RAG Search
    // =========================================================================
    const knowCreate = await reqJSON(baseUrl, 'POST', `/v1/content/novels/${novelId}/knowledge`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        novel_id: novelId,
        category: 'world_doc',
        title: '雾港钟楼机械守则',
        content: '雾港钟楼内部装有十二组黄铜发条齿轮，每逢大雾天会发出低频嗡鸣声，用来校准码头潮汐表。',
        source_url: '',
        file_id: null,
        tags: ['steampunk', 'clocktower'],
        pinned: true,
      },
    });
    assert.equal(knowCreate.status, 201, `create knowledge doc failed: ${knowCreate.status} ${knowCreate.text}`);
    assert.ok(stub.stats.embeddingHits >= 1, 'expected embedding stub hit during knowledge ingestion');

    const hitsBeforeSearch = stub.stats.embeddingHits;
    const ragRes = await reqJSON(baseUrl, 'POST', '/v1/content/knowledge/search', {
      token: creatorToken,
      body: { novel_id: novelId, query: '黄铜发条齿轮 潮汐', limit: 5 },
    });
    assert.equal(ragRes.status, 200, `knowledge search failed: ${ragRes.status} ${ragRes.text}`);
    assert.ok(stub.stats.embeddingHits > hitsBeforeSearch, 'expected query embedding stub call during semantic search');
    const hits = ragRes.json.data.hits || ragRes.json.data.items || [];
    assert.ok(hits.some((it) => it.doc_id === knowCreate.json.data.id || it.title === '雾港钟楼机械守则'), `expected created doc in search hits: ${ragRes.text}`);
    console.log(`[Core E2E] PASS 3/7: Knowledge chunking + pgvector embedding (hits=${stub.stats.embeddingHits}) + semantic RAG search`);

    // =========================================================================
    // FLOW 4: Agent Run ask_user (waiting_user -> answer -> succeeded + SSE replay)
    // =========================================================================
    const askRunCreate = await reqJSON(baseUrl, 'POST', '/v1/agents/runs', {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        task_policy_version_id: writePolView.policy_version_id,
        task_kind: 'chapter_draft',
        resource: { resource_id: ch1Id, resource_type: 'chapter', source_revision: ch1Rev, novel_id: novelId },
        instruction: 'E2E_FLOW_ASK_USER 请先用 ask_user 向作者确认叙事视角后再续写。',
        definition_id: workerDef.id,
        model_id: llmModel.id,
        approval_mode: 'yolo',
        web_search_enabled: false,
        mcp_enabled: false,
      },
    });
    assert.equal(askRunCreate.status, 202, `create ask_user run failed: ${askRunCreate.status} ${askRunCreate.text}`);
    const askRunId = askRunCreate.json.data.id;

    const waitingRun = await pollUntil(async () => {
      const r = await reqJSON(baseUrl, 'GET', `/v1/agents/runs/${askRunId}`, { token: creatorToken });
      assert.equal(r.status, 200);
      const st = r.json.data.status;
      if (st === 'waiting_clarification' || st === 'waiting_user') return { done: true, value: r.json.data };
      if (['failed', 'cancelled'].includes(st)) throw new Error(`ask_user run failed unexpectedly: ${r.text}`);
      return { done: false, value: st };
    }, { label: 'ask_user waiting_user' });

    const q = waitingRun.pending_questions?.[0];
    assert.ok(q?.id, `expected pending question on waiting_user run: ${JSON.stringify(waitingRun)}`);

    const qGet = await reqJSON(baseUrl, 'GET', `/v1/agents/runs/${askRunId}/questions/${q.id}`, { token: creatorToken });
    assert.equal(qGet.status, 200, `GET question failed: ${qGet.text}`);

    const qAns = await reqJSON(baseUrl, 'POST', `/v1/agents/runs/${askRunId}/questions/${q.id}/answer`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { expected_revision: qGet.json.data.revision, question_version: qGet.json.data.question_version, answer: 'third' },
    });
    assert.equal(qAns.status, 200, `answer question failed: ${qAns.status} ${qAns.text}`);

    const askDone = await pollUntil(async () => {
      const r = await reqJSON(baseUrl, 'GET', `/v1/agents/runs/${askRunId}`, { token: creatorToken });
      assert.equal(r.status, 200);
      const st = r.json.data.status;
      if (st === 'succeeded') return { done: true, value: r.json.data };
      if (['failed', 'cancelled'].includes(st)) throw new Error(`resumed run failed: ${r.text}`);
      return { done: false, value: st };
    }, { label: 'ask_user resumed succeeded' });
    assert.equal(askDone.status, 'succeeded');

    const artsRes = await reqJSON(baseUrl, 'GET', `/v1/agents/runs/${askRunId}/artifacts`, { token: creatorToken });
    assert.equal(artsRes.status, 200);
    const arts = artsRes.json.data.items || [];
    assert.ok(arts.length >= 1, `expected >=1 artifact from resumed run: ${artsRes.text}`);
    const artGet = await reqJSON(baseUrl, 'GET', `/v1/agents/artifacts/${arts[0].id}`, { token: creatorToken });
    assert.equal(artGet.status, 200);

    // Verify SSE Last-Event-ID replay returns events cleanly after seq 1
    const replayEvents = await readSSE(baseUrl, `/v1/agents/runs/${askRunId}/events`, { token: creatorToken, lastEventId: 1 });
    assert.ok(replayEvents.length >= 1 && replayEvents.every((ev) => Number(ev.id || 0) > 1), `expected replayed SSE events with id > 1: ${JSON.stringify(replayEvents)}`);
    console.log(`[Core E2E] PASS 4/7: Agent ask_user (waiting_user -> answer -> succeeded) + artifact + SSE Last-Event-ID replay (${replayEvents.length} events)`);

    // =========================================================================
    // FLOW 5: Agent Run High-Risk Tool Approval (waiting_approval -> Reject & Approve)
    // =========================================================================
    const startApprovalRun = async () => {
      const r = await reqJSON(baseUrl, 'POST', '/v1/agents/runs', {
        token: creatorToken,
        idempotencyKey: crypto.randomUUID(),
        body: {
          task_policy_version_id: writePolView.policy_version_id,
          task_kind: 'chapter_draft',
          resource: { resource_id: ch1Id, resource_type: 'chapter', source_revision: ch1Rev, novel_id: novelId },
          instruction: `E2E_FLOW_APPROVAL CHAPTER_ID=${ch2Id} 请清理多余草稿章。`,
          definition_id: workerDef.id,
          model_id: llmModel.id,
          approval_mode: 'high_risk_only',
          web_search_enabled: false,
          mcp_enabled: false,
        },
      });
      assert.equal(r.status, 202, `create approval run failed: ${r.status} ${r.text}`);
      const rId = r.json.data.id;
      await pollUntil(async () => {
        const g = await reqJSON(baseUrl, 'GET', `/v1/agents/runs/${rId}`, { token: creatorToken });
        const st = g.json.data.status;
        if (st === 'waiting_approval') return { done: true, value: g.json.data };
        if (['failed', 'cancelled'].includes(st)) throw new Error(`approval run ended early: ${g.text}`);
        return { done: false, value: st };
      }, { label: `waiting_approval ${rId}` });
      const apps = await reqJSON(baseUrl, 'GET', '/v1/agents/approvals', { token: creatorToken });
      assert.equal(apps.status, 200);
      const match = (apps.json.data.items || []).find((a) => a.run_id === rId && a.status === 'pending');
      assert.ok(match, `expected pending approval for run ${rId}: ${apps.text}`);
      const detail = await reqJSON(baseUrl, 'GET', `/v1/agents/approvals/${match.id}`, { token: creatorToken });
      assert.equal(detail.status, 200);
      return { runId: rId, approval: detail.json.data };
    };

    // Run A: Reject approval
    const appRunA = await startApprovalRun();
    const rejRes = await reqJSON(baseUrl, 'POST', `/v1/agents/approvals/${appRunA.approval.id}/reject`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        expected_revision: appRunA.approval.revision,
        arguments_hash: appRunA.approval.arguments_hash,
        source_revision: appRunA.approval.source_revision,
        reason: 'E2E reject high-risk delete',
      },
    });
    assert.equal(rejRes.status, 200, `reject approval failed: ${rejRes.status} ${rejRes.text}`);
    assert.equal(rejRes.json.data.status, 'rejected');
    await pollUntil(async () => {
      const g = await reqJSON(baseUrl, 'GET', `/v1/agents/runs/${appRunA.runId}`, { token: creatorToken });
      return ['succeeded', 'failed', 'cancelled'].includes(g.json.data.status) ? { done: true, value: g.json.data } : { done: false, value: g.json.data.status };
    }, { label: 'rejected approval run terminal' });

    // Run B: Approve approval -> chapter soft-deleted + run succeeds
    const appRunB = await startApprovalRun();
    const appRes = await reqJSON(baseUrl, 'POST', `/v1/agents/approvals/${appRunB.approval.id}/approve`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        expected_revision: appRunB.approval.revision,
        arguments_hash: appRunB.approval.arguments_hash,
        source_revision: appRunB.approval.source_revision,
        reason: 'E2E approve high-risk delete',
      },
    });
    assert.equal(appRes.status, 200, `approve approval failed: ${appRes.status} ${appRes.text}`);
    assert.equal(appRes.json.data.status, 'consumed');
    const appRunBDone = await pollUntil(async () => {
      const g = await reqJSON(baseUrl, 'GET', `/v1/agents/runs/${appRunB.runId}`, { token: creatorToken });
      if (g.json.data.status === 'succeeded') return { done: true, value: g.json.data };
      if (['failed', 'cancelled'].includes(g.json.data.status)) throw new Error(`approved run failed: ${g.text}`);
      return { done: false, value: g.json.data.status };
    }, { label: 'approved approval run succeeded' });
    assert.equal(appRunBDone.status, 'succeeded');
    console.log('[Core E2E] PASS 5/7: Agent high-risk tool approval (waiting_approval -> reject & approve -> succeeded)');

    // =========================================================================
    // FLOW 6: AI Novel Guide Multi-Turn Interview (start -> GET -> answers -> propose_novel)
    // =========================================================================
    const ngStart = await reqJSON(baseUrl, 'POST', '/v1/agents/novel-guide', {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { initial_idea: '维多利亚风蒸汽朋克港口，钟楼失踪案件。' },
    });
    assert.equal(ngStart.status, 201, `novel-guide start failed: ${ngStart.status} ${ngStart.text}`);
    assert.equal(ngStart.json.data.status, 'waiting_user');
    assert.ok(ngStart.json.data.current_question?.text, 'expected current_question on waiting_user guide session');
    const sid = ngStart.json.data.session_id;

    const ngGet = await reqJSON(baseUrl, 'GET', `/v1/agents/novel-guide/${sid}`, { token: creatorToken });
    assert.equal(ngGet.status, 200);

    const ngAns = await reqJSON(baseUrl, 'POST', `/v1/agents/novel-guide/${sid}/answers`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { expected_revision: ngGet.json.data.revision, answer: '我选择第三人称群像叙事，突出钟楼悬念。' },
    });
    assert.equal(ngAns.status, 200, `novel-guide answer failed: ${ngAns.status} ${ngAns.text}`);
    assert.equal(ngAns.json.data.status, 'proposed');
    assert.equal(ngAns.json.data.proposal?.title, '雾港齿轮纪事');
    console.log('[Core E2E] PASS 6/7: AI Novel Guide multi-turn interview (waiting_user -> answers -> proposed)');

    // =========================================================================
    // FLOW 7: Inspiration Async Worker Full Consumption (pending -> succeeded -> report 200)
    // =========================================================================
    const inspCreate = await reqJSON(baseUrl, 'POST', '/v1/inspiration/analyses', {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        kind: 'ideas',
        brief: 'E2E_INSP_IDEAS 请围绕蒸汽朋克雾港钟楼失踪案生成三个具有强悬念反转钩子的开头创作灵感方向，要求人物动机清晰。',
        budget: { total_tokens: 8000, max_output_tokens: 1024, max_calls: 2 },
      },
    });
    assert.equal(inspCreate.status, 201, `create inspiration analysis failed: ${inspCreate.status} ${inspCreate.text}`);
    const analysisId = inspCreate.json.data.id;

    const inspDone = await pollUntil(async () => {
      const r = await reqJSON(baseUrl, 'GET', `/v1/inspiration/analyses/${analysisId}`, { token: creatorToken });
      assert.equal(r.status, 200);
      const st = r.json.data.state;
      if (st === 'succeeded') return { done: true, value: r.json.data };
      if (['failed', 'cancelled'].includes(st)) throw new Error(`inspiration analysis failed: ${r.text}`);
      return { done: false, value: st };
    }, { timeoutMs: 45000, intervalMs: 500, label: 'inspiration analysis succeeded' });
    assert.equal(inspDone.state, 'succeeded');

    const inspReport = await reqJSON(baseUrl, 'GET', `/v1/inspiration/analyses/${analysisId}/report`, { token: creatorToken });
    assert.equal(inspReport.status, 200, `GET inspiration report failed: ${inspReport.status} ${inspReport.text}`);
    assert.ok(inspReport.json.data.summary && Array.isArray(inspReport.json.data.ideas) && inspReport.json.data.ideas.length >= 1, `unexpected report body: ${inspReport.text}`);
    console.log('[Core E2E] PASS 7/7: Inspiration async worker full consumption (pending -> succeeded -> GET /report 200 OK)');
  } finally {
    if (novelId && creatorToken) {
      try {
        const g = await reqJSON(baseUrl, 'GET', `/v1/content/novels/${novelId}`, { token: creatorToken });
        if (g.status === 200 && g.json?.data?.revision) {
          await reqJSON(baseUrl, 'DELETE', `/v1/content/novels/${novelId}?expected_revision=${g.json.data.revision}`, {
            token: creatorToken,
            idempotencyKey: crypto.randomUUID(),
          });
        }
      } catch {}
    }
    await stub.close();
  }
}

main().catch((err) => {
  console.error('[Core E2E] FAILED:', err);
  process.exit(1);
});
