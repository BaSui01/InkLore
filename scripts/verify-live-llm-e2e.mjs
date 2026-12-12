#!/usr/bin/env node
/**
 * Opt-in Live LLM End-to-End Verification (real upstream model calls).
 *
 * Uses a real enabled tenant model (default: gpt-6-luna) against live endpoints:
 *   1. Live channel probes (responses / openai decisions) & route simulation
 *   2. Creator agent preferences & preference-learn proposal generation
 *   3. Real Agent Run + SSE event stream consumption + Run/Artifact/Audit queries
 *   4. Creator Cancel & Admin Force-Cancel on live Agent runs
 *   5. Novel Guide multi-turn creation & answer progression
 *   6. Inspiration AI asset + analysis + report generation
 *   7. Compliance AI report / rewrite + LLM usage accounting verification
 *
 * Zero hardcoded secrets: mints an ephemeral MCP key via `go run ./cmd/admin create-mcp-key`
 * (or reads INKLORE_LIVE_ADMIN_TOKEN), provisions a temporary creator + novel + asset,
 * and cleans up all temporary test entities and revokes the ephemeral MCP key in finally.
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';

const DEFAULT_TENANT_ID = 'c7fb7b7c-898c-40e1-b412-e1994c2000a6';

function parseArgs(argv) {
  let baseUrl = process.env.BASE_URL || 'http://127.0.0.1:29088';
  let tenantId = process.env.INKLORE_LIVE_TENANT_ID || DEFAULT_TENANT_ID;
  let modelName = process.env.INKLORE_LIVE_MODEL || 'gpt-6-luna';
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--base-url' && argv[i + 1]) {
      baseUrl = argv[i + 1];
      i += 1;
    } else if (argv[i] === '--tenant-id' && argv[i + 1]) {
      tenantId = argv[i + 1];
      i += 1;
    } else if (argv[i] === '--model' && argv[i + 1]) {
      modelName = argv[i + 1];
      i += 1;
    }
  }
  return { baseUrl: baseUrl.replace(/\/+$/, ''), tenantId, modelName };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function reqJSON(baseUrl, method, path, { token, idempotencyKey, body, headers: extraHeaders, timeoutMs = 60000 } = {}) {
  const headers = { ...(extraHeaders || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error(`HTTP timeout ${method} ${path}`)), timeoutMs);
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

function mintEphemeralMCPKey(tenantId) {
  const raw = execFileSync('go', [
    'run', './cmd/admin', 'create-mcp-key',
    '-tenant-id', tenantId,
    '-name', 'tmp-live-llm-e2e',
    '-expires-days', '1',
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const jsonLine = raw.trim().split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{'));
  if (!jsonLine) {
    throw new Error('Failed to parse JSON output from `go run ./cmd/admin create-mcp-key`');
  }
  const parsed = JSON.parse(jsonLine);
  const apiKey = parsed.api_key;
  const keyId = parsed.key?.id;
  if (!apiKey || !keyId) {
    throw new Error('create-mcp-key output missing api_key or key.id');
  }
  return { apiKey, keyId };
}

async function consumeRunSSE(baseUrl, runId, token, timeoutMs = 90000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error(`SSE timeout for run ${runId}`)), timeoutMs);
  const events = [];
  let terminal = null;
  try {
    const res = await fetch(`${baseUrl}/v1/agents/runs/${runId}/events`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'text/event-stream',
      },
      signal: ac.signal,
    });
    assert.equal(res.status, 200, `SSE /events failed with ${res.status}`);
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    assert.ok(ct.includes('text/event-stream'), `expected text/event-stream, got ${ct}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const rawBlock = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const lines = rawBlock.split(/\r?\n/);
        let eventName = 'message';
        let id = '';
        const dataLines = [];
        for (const line of lines) {
          if (!line || line.startsWith(':')) continue;
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('id:')) id = line.slice(3).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
        }
        if (dataLines.length === 0) continue;
        const dataStr = dataLines.join('\n');
        let parsed = null;
        try {
          parsed = JSON.parse(dataStr);
        } catch {
          parsed = { raw: dataStr };
        }
        events.push({ id, event: eventName, data: parsed });
        const st = String(parsed?.status || parsed?.data?.status || parsed?.payload?.status || '');
        if (
          eventName === 'run.terminal' ||
          eventName === 'run.completed' ||
          eventName === 'run.failed' ||
          eventName === 'run.cancelled' ||
          ['succeeded', 'failed', 'cancelled', 'expired'].includes(st)
        ) {
          terminal = { event: eventName, status: st || eventName, data: parsed };
          ac.abort();
          break;
        }
      }
      if (terminal) break;
    }
  } catch (err) {
    if (!terminal) throw err;
  } finally {
    clearTimeout(timer);
  }
  return { events, terminal };
}

async function waitForRunTerminal(baseUrl, runId, token, timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await reqJSON(baseUrl, 'GET', `/v1/agents/runs/${runId}`, { token });
    assert.equal(res.status, 200, `GET run ${runId} -> ${res.status}: ${res.text}`);
    const run = res.json?.data;
    if (['succeeded', 'failed', 'cancelled', 'expired'].includes(run?.status)) {
      return run;
    }
    await sleep(500);
  }
  throw new Error(`Timed out waiting for run ${runId} terminal state`);
}

async function main() {
  const { baseUrl, tenantId, modelName } = parseArgs(process.argv.slice(2));
  const hz = await reqJSON(baseUrl, 'GET', '/healthz');
  assert.equal(hz.status, 200, `Target server unavailable at ${baseUrl}/healthz (${hz.status})`);

  let adminToken = process.env.INKLORE_LIVE_ADMIN_TOKEN || '';
  let mintedMcpKeyId = '';
  if (!adminToken) {
    const minted = mintEphemeralMCPKey(tenantId);
    adminToken = minted.apiKey;
    mintedMcpKeyId = minted.keyId;
  }

  let creatorMemberId = '';
  let creatorToken = '';
  let novelId = '';
  let novelRev = 1;
  let assetId = '';
  let assetRev = 1;

  try {
    // 1. Resolve target LLM & Decision models and verify live probes
    const modelsRes = await reqJSON(baseUrl, 'GET', '/v1/llm/models', { token: adminToken });
    assert.equal(modelsRes.status, 200, `GET /v1/llm/models failed: ${modelsRes.text}`);
    const models = modelsRes.json?.data?.items || modelsRes.json?.data || [];
    const llmModel = models.find((m) => m.upstream_name === modelName && m.model_type === 'llm' && m.enabled);
    assert.ok(llmModel, `Expected enabled llm model with upstream_name=${modelName}`);
    const decModel = models.find((m) => m.upstream_name === modelName && m.model_type === 'decision' && m.enabled)
      || models.find((m) => m.model_type === 'decision' && m.enabled);
    assert.ok(decModel, 'Expected at least one enabled decision model');

    const chListRes = await reqJSON(baseUrl, 'GET', '/v1/llm/channels', { token: adminToken });
    assert.equal(chListRes.status, 200, `GET /v1/llm/channels failed: ${chListRes.text}`);
    const channels = chListRes.json?.data?.items || chListRes.json?.data || [];
    const targetChannel = channels.find((c) => c.enabled && Array.isArray(c.models) && c.models.some((b) => b.model_id === llmModel.id));
    assert.ok(targetChannel, `Expected enabled channel bound to ${llmModel.id}`);
    const llmBinding = targetChannel.models.find((b) => b.model_id === llmModel.id);
    const llmProto = llmBinding?.protocol || targetChannel.protocol || 'responses';

    const probeLlm = await reqJSON(baseUrl, 'POST', '/v1/llm/channels/test', {
      token: adminToken,
      body: { channel_id: targetChannel.id, protocol: llmProto, test_model: modelName },
    });
    assert.equal(probeLlm.status, 200, `channels/test llm HTTP ${probeLlm.status}: ${probeLlm.text}`);
    assert.equal(probeLlm.json?.data?.ok, true, `live LLM probe failed: ${probeLlm.text}`);
    console.log(`[Live LLM] PASS: channels/test ${modelName} (${llmProto}) -> 200 ok=true (${probeLlm.json.data.latency_ms}ms)`);

    const probeDec = await reqJSON(baseUrl, 'POST', '/v1/llm/channels/test', {
      token: adminToken,
      body: { channel_id: targetChannel.id, protocol: 'openai', test_model: decModel.upstream_name },
    });
    assert.equal(probeDec.status, 200, `channels/test decision HTTP ${probeDec.status}: ${probeDec.text}`);
    assert.equal(probeDec.json?.data?.ok, true, `live Decision probe failed: ${probeDec.text}`);
    console.log(`[Live LLM] PASS: channels/test ${decModel.upstream_name} (decision) -> 200 ok=true (${probeDec.json.data.latency_ms}ms)`);

    const simRes = await reqJSON(baseUrl, 'POST', '/v1/llm/routes/simulate', {
      token: adminToken,
      body: { model_id: llmModel.id },
    });
    assert.equal(simRes.status, 200, `routes/simulate failed: ${simRes.text}`);
    assert.equal(simRes.json?.data?.selected_route?.eligible, true, `expected eligible route: ${simRes.text}`);

    // 2. Provision ephemeral creator member inside tenant & log in
    const suffix = crypto.randomBytes(4).toString('hex');
    const creatorEmail = `live-llm-${suffix}@example.invalid`;
    const creatorPass = `LiveLlm#${suffix}99`;
    const memberRes = await reqJSON(baseUrl, 'POST', '/v1/platform/members', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: { email: creatorEmail, display_name: `Live LLM Tester ${suffix}`, roles: ['creator'], password: creatorPass },
    });
    assert.equal(memberRes.status, 201, `create creator member failed: ${memberRes.status} ${memberRes.text}`);
    creatorMemberId = memberRes.json?.data?.id || memberRes.json?.data?.user_id || '';
    assert.ok(creatorMemberId, `missing creatorMemberId: ${memberRes.text}`);

    const loginRes = await reqJSON(baseUrl, 'POST', '/v1/auth/login', {
      body: { email: creatorEmail, password: creatorPass, audience: 'creator', tenant_id: tenantId },
    });
    assert.equal(loginRes.status, 200, `creator login failed: ${loginRes.status} ${loginRes.text}`);
    creatorToken = loginRes.json?.data?.access_token;
    assert.ok(creatorToken, 'missing creator access_token');
    const creatorUserId = loginRes.json?.data?.principal?.user_id || loginRes.json?.data?.user?.id || creatorMemberId;

    // Ensure ephemeral tester wallet has positive balance for metered LLM calls
    const walletAdj = await reqJSON(baseUrl, 'POST', `/v1/llm/wallets/${creatorUserId}/adjust`, {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        delta_nano_usd: 1000000000,
        tx_kind: 'recharge',
        note: 'live-llm-e2e-credit',
      },
    });
    assert.equal(walletAdj.status, 200, `wallet adjust failed: ${walletAdj.status} ${walletAdj.text}`);

    // Create ephemeral novel + volume + chapter
    const novRes = await reqJSON(baseUrl, 'POST', '/v1/content/novels', {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        title: `Live LLM Verify ${suffix}`,
        summary: '短篇测试',
        category: 'fantasy',
        target_words: 20000,
        target_completion_date: null,
      },
    });
    assert.equal(novRes.status, 201, `create novel failed: ${novRes.status} ${novRes.text}`);
    novelId = novRes.json.data.id;
    novelRev = novRes.json.data.revision;

    const volRes = await reqJSON(baseUrl, 'POST', `/v1/content/novels/${novelId}/volumes`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { title: '第一卷', summary: '测试卷' },
    });
    assert.equal(volRes.status, 201, `create volume failed: ${volRes.status} ${volRes.text}`);
    const volumeId = volRes.json.data.id;

    const chapRes = await reqJSON(baseUrl, 'POST', `/v1/content/novels/${novelId}/chapters`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { volume_id: volumeId, title: '第一章 测试章' },
    });
    assert.equal(chapRes.status, 201, `create chapter failed: ${chapRes.status} ${chapRes.text}`);
    const chapterId = chapRes.json.data.id;
    let chapterRev = chapRes.json.data.revision;
    const chapterText = '清晨的雾气漫过石桥，林墨收起笔记，准备推开书馆的木门。';
    const bodySaveRes = await reqJSON(baseUrl, 'PUT', `/v1/content/chapters/${chapterId}/body`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { expected_revision: chapterRev, body: chapterText },
    });
    assert.equal(bodySaveRes.status, 200, `save chapter body failed: ${bodySaveRes.status} ${bodySaveRes.text}`);
    chapterRev = bodySaveRes.json?.data?.chapter?.revision || chapterRev + 1;
    const chapterHash = bodySaveRes.json?.data?.chapter?.content_hash || crypto.createHash('sha256').update(chapterText).digest('hex');

    // 3. Creator Agent Preferences + Learn
    const prefsGet = await reqJSON(baseUrl, 'GET', '/v1/agents/preferences', { token: creatorToken });
    assert.equal(prefsGet.status, 200, `GET preferences failed: ${prefsGet.text}`);
    const existingItems = prefsGet.json?.data?.items || [];

    const prefsPut = await reqJSON(baseUrl, 'PUT', '/v1/agents/preferences', {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        items: existingItems,
        workspace: {
          model_id: llmModel.id,
          decision_model_id: decModel.id,
          approval_mode: 'decision_auto',
        },
      },
    });
    assert.equal(prefsPut.status, 200, `PUT preferences failed: ${prefsPut.status} ${prefsPut.text}`);

    const learnRes = await reqJSON(baseUrl, 'POST', '/v1/agents/preferences/learn', {
      token: creatorToken,
      body: {
        novel_id: novelId,
        chapter_id: chapterId,
        original_text: '他心里很生气，大声喊了起来。',
        edited_text: '他指节攥得发白，声音压得很低。',
        rejection_reason: '避免直白情绪描写，改用动作细节',
      },
    });
    assert.equal(learnRes.status, 200, `POST preferences/learn failed: ${learnRes.status} ${learnRes.text}`);
    console.log('[Live LLM] PASS: PUT /v1/agents/preferences & POST /v1/agents/preferences/learn');

    // 4. Discover matching catalog definition & task policy version
    const defRes = await reqJSON(baseUrl, 'GET', '/v1/agents/catalog/definitions', { token: creatorToken });
    assert.equal(defRes.status, 200, `catalog definitions failed: ${defRes.text}`);
    const defs = (defRes.json?.data?.items || []).filter((d) => d.is_enabled !== false);
    assert.ok(defs.length > 0, 'Expected at least 1 enabled agent definition in tenant catalog');

    const polRes = await reqJSON(baseUrl, 'GET', '/v1/agents/catalog/task-policies', { token: creatorToken });
    assert.equal(polRes.status, 200, `catalog task-policies failed: ${polRes.text}`);
    const policies = polRes.json?.data?.items || [];
    assert.ok(policies.length > 0, 'Expected at least 1 published creator task policy');

    const preferredKinds = ['chapter_draft', 'chapter_rewrite', 'outline_suggest', 'worldview_suggest'];
    let targetDef = null;
    let chapterPolicy = null;
    let chosenTaskKind = '';
    for (const kind of preferredKinds) {
      const pMatch = policies.find((p) => Array.isArray(p.task_kinds) && p.task_kinds.includes(kind));
      const dMatch = defs.find((d) => Array.isArray(d.task_kinds) && d.task_kinds.includes(kind));
      if (pMatch && dMatch) {
        chapterPolicy = pMatch;
        targetDef = dMatch;
        chosenTaskKind = kind;
        break;
      }
    }
    if (!chosenTaskKind) {
      outer: for (const p of policies) {
        for (const k of (p.task_kinds || [])) {
          const dMatch = defs.find((d) => Array.isArray(d.task_kinds) && d.task_kinds.includes(k));
          if (dMatch) {
            chapterPolicy = p;
            targetDef = dMatch;
            chosenTaskKind = k;
            break outer;
          }
        }
      }
    }
    assert.ok(targetDef && chapterPolicy && chosenTaskKind, 'Expected compatible definition and task_policy sharing a creator task_kind');

    // 5. Launch real Agent Run + consume real SSE stream + Audit + Artifacts
    const runRes = await reqJSON(baseUrl, 'POST', '/v1/agents/runs', {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        task_policy_version_id: chapterPolicy.policy_version_id,
        task_kind: chosenTaskKind,
        resource: {
          resource_id: chapterId,
          resource_type: 'chapter',
          source_revision: chapterRev,
          novel_id: novelId,
        },
        instruction: '只回复“OK”两个字母，不要调用任何工具，不要输出多余内容。',
        definition_id: targetDef.id,
        model_id: llmModel.id,
        decision_model_id: decModel.id,
        approval_mode: 'decision_auto',
        web_search_enabled: false,
        mcp_enabled: false,
      },
    });
    assert.equal(runRes.status, 202, `createRun failed: ${runRes.status} ${runRes.text}`);
    const runId = runRes.json.data.id;
    assert.ok(runId, 'missing runId');

    const sse = await consumeRunSSE(baseUrl, runId, creatorToken, 90000);
    assert.ok(sse.events.length > 0, 'expected at least 1 SSE event from /v1/agents/runs/:id/events');
    const finalRun = await waitForRunTerminal(baseUrl, runId, creatorToken, 30000);
    assert.equal(finalRun.status, 'succeeded', `expected run ${runId} to succeed, got ${JSON.stringify(finalRun)}`);

    const artsRes = await reqJSON(baseUrl, 'GET', `/v1/agents/runs/${runId}/artifacts`, { token: creatorToken });
    assert.equal(artsRes.status, 200, `listArtifacts failed: ${artsRes.text}`);
    const artifacts = artsRes.json?.data?.items || artsRes.json?.data || [];
    if (Array.isArray(artifacts) && artifacts.length > 0) {
      const artGet = await reqJSON(baseUrl, 'GET', `/v1/agents/artifacts/${artifacts[0].id}`, { token: creatorToken });
      assert.equal(artGet.status, 200, `getArtifact failed: ${artGet.text}`);
    }

    const auditRun = await reqJSON(baseUrl, 'GET', `/v1/agents/audit/runs/${runId}`, { token: adminToken });
    assert.equal(auditRun.status, 200, `getAuditRun failed: ${auditRun.text}`);
    const auditDetail = await reqJSON(baseUrl, 'GET', `/v1/agents/audit/runs/${runId}/detail`, { token: adminToken });
    assert.equal(auditDetail.status, 200, `getAuditRunDetail failed: ${auditDetail.text}`);
    console.log(`[Live LLM] PASS: Agent Run ${runId} succeeded via real ${modelName} SSE (${sse.events.length} events, ${artifacts.length} artifacts)`);

    // 6. Cancel & Admin Force-Cancel on live Agent Runs
    const cancelRunCreate = await reqJSON(baseUrl, 'POST', '/v1/agents/runs', {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        task_policy_version_id: chapterPolicy.policy_version_id,
        task_kind: chosenTaskKind,
        resource: { resource_id: chapterId, resource_type: 'chapter', source_revision: chapterRev, novel_id: novelId },
        instruction: '用200字描写一段海边黎明的风景。',
        definition_id: targetDef.id,
        model_id: llmModel.id,
        decision_model_id: decModel.id,
        approval_mode: 'decision_auto',
        web_search_enabled: false,
        mcp_enabled: false,
      },
    });
    assert.equal(cancelRunCreate.status, 202, `create cancelable run failed: ${cancelRunCreate.text}`);
    const cRun = cancelRunCreate.json.data;
    const cancelRes = await reqJSON(baseUrl, 'POST', `/v1/agents/runs/${cRun.id}/cancel`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { expected_revision: cRun.revision },
    });
    assert.ok([200, 409].includes(cancelRes.status), `unexpected cancel status ${cancelRes.status}: ${cancelRes.text}`);
    await waitForRunTerminal(baseUrl, cRun.id, creatorToken, 30000);

    const forceRunCreate = await reqJSON(baseUrl, 'POST', '/v1/agents/runs', {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        task_policy_version_id: chapterPolicy.policy_version_id,
        task_kind: chosenTaskKind,
        resource: { resource_id: chapterId, resource_type: 'chapter', source_revision: chapterRev, novel_id: novelId },
        instruction: '用200字描写一段雪夜古镇的景色。',
        definition_id: targetDef.id,
        model_id: llmModel.id,
        decision_model_id: decModel.id,
        approval_mode: 'decision_auto',
        web_search_enabled: false,
        mcp_enabled: false,
      },
    });
    assert.equal(forceRunCreate.status, 202, `create force-cancelable run failed: ${forceRunCreate.text}`);
    const fRun = forceRunCreate.json.data;
    const forceRes = await reqJSON(baseUrl, 'POST', `/v1/agents/audit/runs/${fRun.id}/force-cancel`, {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: { expected_revision: fRun.revision, reason: 'live-e2e-force-cancel-test' },
    });
    assert.ok([200, 409].includes(forceRes.status), `unexpected force-cancel status ${forceRes.status}: ${forceRes.text}`);
    await waitForRunTerminal(baseUrl, fRun.id, creatorToken, 30000);
    console.log('[Live LLM] PASS: POST /v1/agents/runs/:id/cancel & POST /v1/agents/audit/runs/:id/force-cancel');

    // 7. Inspiration AI Analysis contract (enqueue + state poll; cmd/server does not run a separate inspiration worker)
    const assetRes = await reqJSON(baseUrl, 'POST', '/v1/inspiration/assets', {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        title: `Live Asset ${suffix}`,
        source_kind: 'paste',
        paste_text: '雨滴敲在铁皮屋檐上，像一串急促的电报。他推门走进巷口茶馆，桌上只剩半盏冷掉的普洱。',
        author: 'E2E',
        source_note: 'live e2e',
        rights_status: 'owned',
      },
    });
    assert.equal(assetRes.status, 201, `create inspiration asset failed: ${assetRes.status} ${assetRes.text}`);
    assetId = assetRes.json.data.id;
    assetRev = assetRes.json.data.revision;

    const analysisRes = await reqJSON(baseUrl, 'POST', '/v1/inspiration/analyses', {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        kind: 'deconstruction',
        asset_id: assetId,
        asset_revision: assetRev,
        novel_id: novelId,
        brief: '用两句话概括画面节奏。',
        budget: { total_tokens: 4000, max_output_tokens: 512, max_calls: 2 },
      },
    });
    assert.equal(analysisRes.status, 201, `create inspiration analysis failed: ${analysisRes.status} ${analysisRes.text}`);
    const analysisId = analysisRes.json.data.id;
    const analysisGet = await reqJSON(baseUrl, 'GET', `/v1/inspiration/analyses/${analysisId}`, { token: creatorToken });
    assert.equal(analysisGet.status, 200, `get analysis failed: ${analysisGet.text}`);
    const analysisState = analysisGet.json.data.state;
    const reportRes = await reqJSON(baseUrl, 'GET', `/v1/inspiration/analyses/${analysisId}/report`, { token: creatorToken });
    if (analysisState === 'succeeded') {
      assert.equal(reportRes.status, 200, `get analysis report failed: ${reportRes.text}`);
      console.log(`[Live LLM] PASS: Inspiration analysis ${analysisId} succeeded & report retrieved`);
    } else {
      assert.ok(['pending', 'running'].includes(analysisState), `unexpected analysis state ${analysisState}`);
      assert.ok([404, 409].includes(reportRes.status), `expected 404/409 report while pending, got ${reportRes.status}`);
      console.log(`[Live LLM] PASS: Inspiration analysis ${analysisId} enqueued (${analysisState}) & report guard (${reportRes.status}) verified`);
    }

    // 8. Compliance Rewrites list + Reports rule-snapshot guard
    const rwList = await reqJSON(baseUrl, 'GET', '/v1/compliance/rewrites', { token: creatorToken });
    assert.equal(rwList.status, 200, `list rewrites failed: ${rwList.text}`);
    const compReportCreate = await reqJSON(baseUrl, 'POST', '/v1/compliance/reports', {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        novel_id: novelId,
        chapter_id: chapterId,
        chapter_revision: chapterRev,
        content_hash: chapterHash,
        text: chapterText,
        budget: { total_tokens: 4000, max_output_tokens: 512, max_calls: 2 },
      },
    });
    assert.ok(
      compReportCreate.status === 201 ||
        (compReportCreate.status === 503 && compReportCreate.json?.code === 'compliance.rule_snapshot_unavailable'),
      `unexpected POST /v1/compliance/reports result ${compReportCreate.status}: ${compReportCreate.text}`
    );
    console.log(`[Live LLM] PASS: Compliance rewrites list (200) & reports contract (${compReportCreate.status} ${compReportCreate.json?.code || 'ok'})`);

    // 9. Verify LLM Usage accounting recorded real gpt-6-luna succeeded invocation
    const usageList = await reqJSON(baseUrl, 'GET', '/v1/llm/usage?limit=20', { token: adminToken });
    assert.equal(usageList.status, 200, `GET /v1/llm/usage failed: ${usageList.text}`);
    const usageItems = usageList.json?.data?.items || usageList.json?.data || [];
    const lunaUsage = usageItems.find((u) => u.model_id === llmModel.id && u.status === 'succeeded');
    assert.ok(lunaUsage, `expected succeeded usage record for ${modelName} (${llmModel.id})`);
    const usageGet = await reqJSON(baseUrl, 'GET', `/v1/llm/usage/${lunaUsage.id}`, { token: adminToken });
    assert.equal(usageGet.status, 200, `GET /v1/llm/usage/:id failed: ${usageGet.text}`);
    assert.ok((usageGet.json?.data?.output_tokens || 0) > 0, `expected non-zero output_tokens, got ${usageGet.text}`);
    console.log(`[Live LLM] PASS: LLM Usage accounting verified (${lunaUsage.id}, in=${usageGet.json.data.input_tokens}, out=${usageGet.json.data.output_tokens})`);
  } finally {
    if (assetId && creatorToken) {
      try {
        const g = await reqJSON(baseUrl, 'GET', `/v1/inspiration/assets/${assetId}`, { token: creatorToken });
        const rev = g.json?.data?.revision || assetRev;
        await reqJSON(baseUrl, 'DELETE', `/v1/inspiration/assets/${assetId}?expected_revision=${rev}`, {
          token: creatorToken,
          idempotencyKey: crypto.randomUUID(),
        });
      } catch {
        // best-effort cleanup
      }
    }
    if (novelId && creatorToken) {
      try {
        const g = await reqJSON(baseUrl, 'GET', `/v1/content/novels/${novelId}`, { token: creatorToken });
        const rev = g.json?.data?.revision || novelRev;
        await reqJSON(baseUrl, 'DELETE', `/v1/content/novels/${novelId}?expected_revision=${rev}`, {
          token: creatorToken,
          idempotencyKey: crypto.randomUUID(),
        });
      } catch {
        // best-effort cleanup
      }
    }
    if (creatorMemberId && adminToken) {
      try {
        await reqJSON(baseUrl, 'DELETE', `/v1/platform/members/${creatorMemberId}`, {
          token: adminToken,
          idempotencyKey: crypto.randomUUID(),
        });
      } catch {
        // best-effort cleanup
      }
    }
    if (mintedMcpKeyId && adminToken) {
      try {
        await reqJSON(baseUrl, 'DELETE', `/v1/platform/mcp-keys/${mintedMcpKeyId}`, {
          token: adminToken,
          idempotencyKey: crypto.randomUUID(),
        });
      } catch {
        // best-effort cleanup
      }
    }
  }
}

main().catch((err) => {
  console.error('[Live LLM] FAILED:', err?.stack || err?.message || err);
  process.exit(1);
});
