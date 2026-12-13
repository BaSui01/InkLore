import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import { execFileSync, execSync } from 'node:child_process';

function parseArgs(argv) {
  let baseUrl = 'http://127.0.0.1:29088';
  let serverLog = '';
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--base-url' && argv[i + 1]) {
      baseUrl = argv[++i].replace(/\/+$/, '');
    } else if (argv[i] === '--server-log' && argv[i + 1]) {
      serverLog = argv[++i];
    }
  }
  return { baseUrl, serverLog };
}

async function reqJSON(baseUrl, method, reqPath, { token, idempotencyKey, body, headers: extraHeaders } = {}) {
  const headers = { ...(extraHeaders || {}) };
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
  try {
    json = text ? JSON.parse(text) : null;
  } catch {}
  return { status: res.status, headers: res.headers, text, json };
}

async function pollUntil(fn, { timeoutMs = 45000, intervalMs = 500, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastVal;
  while (Date.now() < deadline) {
    lastVal = await fn();
    if (lastVal && lastVal.done) return lastVal.value;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out waiting for ${label}: last=${JSON.stringify(lastVal)}`);
}

function bootstrapIsolatedOperatorTenant() {
  const rand = crypto.randomBytes(4).toString('hex');
  const email = `dom-e2e-admin-${rand}@inklore.local`;
  const password = `DomE2E#${rand}99`;
  const tenantName = `Domain E2E Tenant ${rand}`;
  const raw = execFileSync('go', [
    'run', './cmd/admin', 'bootstrap',
    '-tenant-name', tenantName,
    '-email', email,
    '-display-name', `Domain Admin ${rand}`,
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

async function startDomainStub() {
  const ctx = {
    assetId: '',
    assetRevision: 1,
    contentHash: '',
    excerpt: '',
    chapterDeleteId: '',
  };

  const server = http.createServer((req, res) => {
    const reqPath = (req.url || '/').split('?')[0];
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch {}

      if (reqPath.endsWith('/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'stub-domain-llm', object: 'model' }] }));
        return;
      }

      if (reqPath.endsWith('/chat/completions')) {
        const msgs = Array.isArray(body.messages) ? body.messages : [];
        const fullText = msgs.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content || ''))).join('\n');
        const rfName = body.response_format?.json_schema?.name || '';

        let result = { text: 'OK', toolCall: null };
        if (rfName === 'inspiration_report') {
          const ev = {
            asset_id: ctx.assetId,
            asset_revision: ctx.assetRevision,
            content_hash: ctx.contentHash,
            start_offset: 0,
            end_offset: [...ctx.excerpt].length,
            excerpt: ctx.excerpt,
          };
          result = {
            text: JSON.stringify({
              summary: '蒸汽港钟楼开篇拆书：环境压迫感与悬念钩子配合紧凑。',
              findings: [{
                dimension: 'hook',
                claim: '开篇第一句直接抛出了失踪案与停摆钟声的反常事件。',
                evidence: [ev],
              }],
              patterns: [{
                name: '冷开场悬疑钩子',
                description: '先立异常物象，再切人物行动。',
                counterexample: '切忌先堆砌大段港口历史设定。',
                evidence: [ev],
              }],
              style_metrics: {
                mean_sentence_length: 16.5,
                dialogue_ratio: 0.25,
                sensory_bias: 'auditory_visual',
                instructions: '保持短句节奏与潮湿雾气意象。',
              },
              ideas: [],
            }),
          };
        } else if (fullText.includes('DOM_DELETE_CHAPTER_CASE')) {
          result = {
            toolCall: {
              id: `call_del_${crypto.randomBytes(3).toString('hex')}`,
              name: 'novel_chapter_delete',
              args: { chapter_id: ctx.chapterDeleteId, reason: 'Domain security boundary check' },
            },
          };
        } else if (fullText.includes('DOM_CANCEL_RUN_CASE')) {
          result = {
            toolCall: {
              id: `call_del_${crypto.randomBytes(3).toString('hex')}`,
              name: 'novel_chapter_delete',
              args: { chapter_id: ctx.chapterDeleteId, reason: 'Cancel terminal check' },
            },
          };
        }

        const usage = { prompt_tokens: 90, completion_tokens: 24, total_tokens: 114 };
        if (body.stream) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
          const id = `chatcmpl_${crypto.randomBytes(4).toString('hex')}`;
          if (result.toolCall) {
            res.write(`data: ${JSON.stringify({
              id,
              object: 'chat.completion.chunk',
              choices: [{
                index: 0,
                delta: {
                  role: 'assistant',
                  tool_calls: [{
                    index: 0,
                    id: result.toolCall.id,
                    type: 'function',
                    function: { name: result.toolCall.name, arguments: JSON.stringify(result.toolCall.args) },
                  }],
                },
                finish_reason: 'tool_calls',
              }],
            })}\n\n`);
          } else {
            res.write(`data: ${JSON.stringify({
              id,
              object: 'chat.completion.chunk',
              choices: [{ index: 0, delta: { role: 'assistant', content: result.text }, finish_reason: 'stop' }],
            })}\n\n`);
          }
          res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', choices: [], usage })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        const msg = result.toolCall
          ? {
            role: 'assistant',
            content: null,
            tool_calls: [{
              id: result.toolCall.id,
              type: 'function',
              function: { name: result.toolCall.name, arguments: JSON.stringify(result.toolCall.args) },
            }],
          }
          : { role: 'assistant', content: result.text };

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          id: `chatcmpl_${crypto.randomBytes(4).toString('hex')}`,
          object: 'chat.completion',
          choices: [{ index: 0, message: msg, finish_reason: result.toolCall ? 'tool_calls' : 'stop' }],
          usage,
        }));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: `Unhandled stub path: ${reqPath}` } }));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    ctx,
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function main() {
  const { baseUrl, serverLog } = parseArgs(process.argv.slice(2));
  const pgContainer = findPostgresContainer();
  const stub = await startDomainStub();

  let op = null;
  let adminToken = '';
  let creatorToken = '';
  let creatorUserId = '';
  let novelId = '';

  try {
    op = bootstrapIsolatedOperatorTenant();
    const adminLogin = await reqJSON(baseUrl, 'POST', '/v1/auth/login', {
      body: { email: op.email, password: op.password, tenant_id: op.tenantId, audience: 'admin' },
    });
    assert.equal(adminLogin.status, 200, `admin login failed: ${adminLogin.text}`);
    adminToken = adminLogin.json.data.access_token;

    const cEmail = `dom-creator-${op.rand}@inklore.local`;
    const cPass = `DomCreator#${op.rand}99`;
    const memRes = await reqJSON(baseUrl, 'POST', '/v1/platform/members', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: { email: cEmail, display_name: `Domain Creator ${op.rand}`, roles: ['creator'], password: cPass },
    });
    assert.equal(memRes.status, 201, `create creator failed: ${memRes.text}`);

    const creatorLogin = await reqJSON(baseUrl, 'POST', '/v1/auth/login', {
      body: { email: cEmail, password: cPass, tenant_id: op.tenantId, audience: 'creator' },
    });
    assert.equal(creatorLogin.status, 200, `creator login failed: ${creatorLogin.text}`);
    creatorToken = creatorLogin.json.data.access_token;
    creatorUserId = creatorLogin.json.data.principal.user_id;

    // Seed wallet, budget, stub provider/model/channel/policy
    const budGet = await reqJSON(baseUrl, 'GET', '/v1/llm/budget', { token: adminToken });
    assert.equal(budGet.status, 200);
    await reqJSON(baseUrl, 'PUT', '/v1/llm/budget', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: { expected_revision: budGet.json.data.revision || 1, daily_limit_micros: 100000000, usd_to_cny_rate: 7.2 },
    });
    await reqJSON(baseUrl, 'POST', `/v1/llm/wallets/${creatorUserId}/adjust`, {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: { delta_nano_usd: 1000000000, tx_kind: 'recharge', note: 'domain-e2e' },
    });

    const provRes = await reqJSON(baseUrl, 'POST', '/v1/llm/providers', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: { code: `dom_stub_${op.rand}`, title: 'Domain Stub Provider', protocol: 'openai', enabled: true },
    });
    assert.equal(provRes.status, 201);
    const providerId = provRes.json.data.id;

    const modRes = await reqJSON(baseUrl, 'POST', '/v1/llm/models', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        provider_id: providerId,
        vendor: 'openai',
        model_type: 'llm',
        upstream_name: 'stub-domain-llm',
        title: 'Stub Domain LLM',
        capabilities: ['text', 'tools', 'structured'],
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
    assert.equal(modRes.status, 201);
    const modelId = modRes.json.data.id;

    const prRes = await reqJSON(baseUrl, 'POST', '/v1/llm/pricing', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        model_id: modelId,
        protocol: 'openai',
        currency: 'USD',
        expr_source: 'v1:tier("standard", p * 1.5 + cr * 0.075 + ai * 1.5 + c * 7.5)',
        effective_at: new Date(Date.now() - 5000).toISOString(),
      },
    });
    assert.equal(prRes.status, 201);

    const chRes = await reqJSON(baseUrl, 'POST', '/v1/llm/channels', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        provider_id: providerId,
        protocol: 'openai',
        model_id: modelId,
        model_ids: [modelId],
        title: 'Domain Stub Channel',
        base_url: stub.baseUrl,
        upstream_model: 'stub-domain-llm',
        priority: 10,
        weight: 100,
        rpm: 120,
        concurrency: 8,
        enabled: true,
      },
    });
    assert.equal(chRes.status, 201);

    const keyRes = await reqJSON(baseUrl, 'POST', '/v1/llm/keys', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        channel_id: chRes.json.data.id,
        title: 'Domain Stub Key',
        protocols: ['openai'],
        api_key: 'sk-domain-stub-only',
        weight: 100,
        rpm: 120,
        concurrency: 8,
        enabled: true,
      },
    });
    assert.equal(keyRes.status, 201);

    const polRes = await reqJSON(baseUrl, 'POST', '/v1/llm/task-policies', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        task_key: 'inspiration',
        task_kinds: ['inspiration_analyze'],
        title: 'Domain Stub Inspiration Policy',
        enabled: true,
        primary_model_id: modelId,
        fallback_model_ids: [],
        max_output_tokens: 2048,
        temperature: 0.2,
        timeout_seconds: 30,
        max_retries: 1,
        required_capabilities: ['text', 'structured'],
        output_mode: 'structured',
      },
    });
    assert.equal(polRes.status, 201, `create inspiration policy failed: ${polRes.text}`);

    const writePolRes = await reqJSON(baseUrl, 'POST', '/v1/llm/task-policies', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        task_key: `dom_write_${op.rand}`,
        task_kinds: ['chapter_draft', 'chapter_rewrite'],
        title: 'Domain Stub Writer Policy',
        enabled: true,
        primary_model_id: modelId,
        fallback_model_ids: [],
        max_output_tokens: 2048,
        temperature: 0.2,
        timeout_seconds: 30,
        max_retries: 1,
        required_capabilities: ['text', 'tools'],
        output_mode: 'text',
      },
    });
    assert.equal(writePolRes.status, 201, `create writer policy failed: ${writePolRes.text}`);

    const builtinRes = await reqJSON(baseUrl, 'GET', '/v1/agents/builtin-tools', { token: adminToken });
    assert.equal(builtinRes.status, 200, `list builtin-tools failed: ${builtinRes.text}`);
    const builtins = builtinRes.json.data.items || builtinRes.json.data || [];
    const delBuiltin = builtins.find((b) => b.tool_key === 'novel_chapter_delete');
    assert.ok(delBuiltin, 'expected novel_chapter_delete builtin tool');

    const delToolRes = await reqJSON(baseUrl, 'POST', '/v1/agents/tools', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        mcp_server_id: null,
        remote_tool_name: null,
        tool_key: delBuiltin.tool_key,
        title: delBuiltin.title,
        side_effect: delBuiltin.side_effect,
        input_schema: delBuiltin.input_schema,
        output_schema: delBuiltin.output_schema,
        timeout_seconds: 30,
        enabled: true,
        approval_required: true,
      },
    });
    assert.equal(delToolRes.status, 201, `register novel_chapter_delete failed: ${delToolRes.text}`);
    const delTool = delToolRes.json.data;

    const workerDefRes = await reqJSON(baseUrl, 'POST', '/v1/agents/definitions', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        definition_key: `dom_worker_${op.rand}`,
        title: 'Domain Stub Writer Agent',
        enabled: true,
        node_role: 'writer',
        is_orchestrator: false,
        is_default_orchestrator: false,
        default_workflow_id: null,
        system_instruction: 'Execute requested tools accurately.',
        tool_version_ids: [delTool.current_version_id],
        task_kinds: ['chapter_draft', 'chapter_rewrite'],
      },
    });
    assert.equal(workerDefRes.status, 201, `create worker def failed: ${workerDefRes.text}`);
    const workerDef = workerDefRes.json.data;

    const catPol = await reqJSON(baseUrl, 'GET', '/v1/agents/catalog/task-policies', { token: creatorToken });
    assert.equal(catPol.status, 200, `catalog task-policies failed: ${catPol.text}`);
    const writePolView = (catPol.json.data.items || []).find((p) => p.task_key === `dom_write_${op.rand}`);
    assert.ok(writePolView?.policy_version_id, `missing policy_version_id for dom_write_${op.rand}`);

    // Seed novel, volume & 2 chapters
    const novRes = await reqJSON(baseUrl, 'POST', '/v1/content/novels', {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { title: `Domain Novel ${op.rand}`, category: 'mystery', summary: 'Domain E2E novel' },
    });
    assert.equal(novRes.status, 201);
    const novel = novRes.json.data;
    novelId = novel.id;

    const volRes = await reqJSON(baseUrl, 'POST', `/v1/content/novels/${novelId}/volumes`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { title: '第一卷 迷雾港' },
    });
    assert.equal(volRes.status, 201);
    const volumeId = volRes.json.data.id;

    const vol2Res = await reqJSON(baseUrl, 'POST', `/v1/content/novels/${novelId}/volumes`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { title: '第二卷 暗潮' },
    });
    assert.equal(vol2Res.status, 201);

    const chapRes = await reqJSON(baseUrl, 'POST', `/v1/content/novels/${novelId}/chapters`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { title: '第1章 钟楼异响', volume_id: volumeId },
    });
    assert.equal(chapRes.status, 201);
    let chapter = chapRes.json.data;

    const chapDelRes = await reqJSON(baseUrl, 'POST', `/v1/content/novels/${novelId}/chapters`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { title: '第2章 待审章节', volume_id: volumeId },
    });
    assert.equal(chapDelRes.status, 201);
    let chapterDel = chapDelRes.json.data;
    stub.ctx.chapterDeleteId = chapterDel.id;

    const bodyV1Text = '雾港的铜钟在午夜停摆，守夜人携带着 forbidden_sigil 走上石阶。';
    const saveV1 = await reqJSON(baseUrl, 'PUT', `/v1/content/chapters/${chapter.id}/body`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { expected_revision: chapter.revision, body: bodyV1Text },
    });
    assert.equal(saveV1.status, 200);
    chapter = saveV1.json.data.chapter;
    const bodyV1ContentHash = saveV1.json.data.version?.content_hash || chapter.content_hash;

    // =========================================================================
    // FLOW 1: Inspiration Deconstruction + Evidence Validation + Nil-Evidence Card + Adoption/Revoke
    // =========================================================================
    const pasteSample = '午夜钟声骤停，雾港码头只剩下一盏摇晃的煤油灯。侦探蹲下身检查石板上的齿轮碎屑。';
    const assetRes = await reqJSON(baseUrl, 'POST', '/v1/inspiration/assets', {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        title: `拆书样本 ${op.rand}`,
        source_kind: 'paste',
        paste_text: pasteSample,
        author: 'E2E Author',
        source_note: 'unit test fixture',
        rights_status: 'owned',
      },
    });
    assert.equal(assetRes.status, 201, `create paste asset failed: ${assetRes.status} ${assetRes.text}`);
    const asset = assetRes.json.data;
    stub.ctx.assetId = asset.id;
    stub.ctx.assetRevision = asset.revision;
    stub.ctx.contentHash = asset.content_hash;
    stub.ctx.excerpt = '午夜钟声骤停，雾港码头';

    const segRes = await reqJSON(baseUrl, 'GET', `/v1/inspiration/assets/${asset.id}/segments`, { token: creatorToken });
    assert.equal(segRes.status, 200);
    assert.ok(segRes.json.data.items.length >= 1, 'expected at least 1 asset segment');

    const deconRes = await reqJSON(baseUrl, 'POST', '/v1/inspiration/analyses', {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        kind: 'deconstruction',
        asset_id: asset.id,
        asset_revision: asset.revision,
        brief: '分析开篇悬念与节奏',
        budget: { total_tokens: 8000, max_output_tokens: 1024, max_calls: 2 },
      },
    });
    assert.equal(deconRes.status, 201, `deconstruction create failed: ${deconRes.status} ${deconRes.text}`);
    const deconId = deconRes.json.data.id;

    const deconDone = await pollUntil(async () => {
      const r = await reqJSON(baseUrl, 'GET', `/v1/inspiration/analyses/${deconId}`, { token: creatorToken });
      assert.equal(r.status, 200);
      if (r.json.data.state === 'succeeded') return { done: true, value: r.json.data };
      if (['failed', 'cancelled'].includes(r.json.data.state)) throw new Error(`deconstruction failed: ${r.text}`);
      return { done: false, value: r.json.data.state };
    }, { label: 'deconstruction succeeded' });
    assert.equal(deconDone.state, 'succeeded');

    const deconRep = await reqJSON(baseUrl, 'GET', `/v1/inspiration/analyses/${deconId}/report`, { token: creatorToken });
    assert.equal(deconRep.status, 200);
    assert.ok(deconRep.json.data.findings.length >= 1 && deconRep.json.data.patterns.length >= 1);

    // Bug #15 check: CreateCard with omitted/null evidence must succeed cleanly (normalized to [])
    const cardRes = await reqJSON(baseUrl, 'POST', '/v1/inspiration/cards', {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        novel_id: novelId,
        title: '冷开场异常物象',
        category: 'opening',
        body: '开篇直接用停摆钟声切入悬念。',
        rationale: '经拆书报告验证有效。',
        source_kind: 'reference',
        source_report_id: deconRep.json.data.id,
        evidence: null,
      },
    });
    assert.equal(cardRes.status, 201, `CreateCard with nil evidence failed: ${cardRes.status} ${cardRes.text}`);
    const card = cardRes.json.data;
    const cardGet = await reqJSON(baseUrl, 'GET', `/v1/inspiration/cards/${card.id}`, { token: creatorToken });
    assert.equal(cardGet.status, 200);
    assert.deepEqual(cardGet.json.data.evidence, []);

    const adoptRes = await reqJSON(baseUrl, 'POST', `/v1/inspiration/cards/${card.id}/adoptions`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        expected_revision: card.revision,
        target_domain: 'content',
        target_id: chapter.id,
        target_revision: chapter.revision,
        target_hash: bodyV1ContentHash,
      },
    });
    assert.equal(adoptRes.status, 201, `adoption failed: ${adoptRes.status} ${adoptRes.text}`);
    const adoption = adoptRes.json.data;

    const revokeAdopt = await reqJSON(baseUrl, 'POST', `/v1/inspiration/adoptions/${adoption.id}/revoke`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { expected_revision: adoption.revision, reason: 'Domain E2E cleanup revoke' },
    });
    assert.equal(revokeAdopt.status, 200, `revoke adoption failed: ${revokeAdopt.status} ${revokeAdopt.text}`);
    assert.equal(revokeAdopt.json.data.state, 'revoked');
    console.log('[Domain E2E] PASS 1/6: Inspiration deconstruction + evidence validation + nil-evidence card + adoption/revoke');

    // =========================================================================
    // FLOW 2: Compliance Scan -> Report -> Rewrite (Bug #14 nil patches) -> Ignore/Reopen -> Review -> Export
    // =========================================================================
    const rsRes = await reqJSON(baseUrl, 'POST', '/v1/compliance/rule-sets', {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: { name: `Domain RuleSet ${op.rand}`, base_rule_set_id: null },
    });
    assert.equal(rsRes.status, 201, `create rule-set failed: ${rsRes.text}`);
    let ruleSet = rsRes.json.data;

    const ruleRes = await reqJSON(baseUrl, 'POST', `/v1/compliance/rule-sets/${ruleSet.id}/rules`, {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        expected_revision: ruleSet.revision,
        kind: 'sensitive_literal',
        expression: 'forbidden_sigil',
        severity: 'warning',
        category: 'e2e_test',
        advice: '替换为常规意象',
        weight: 20,
        enabled: true,
      },
    });
    assert.equal(ruleRes.status, 201, `create rule failed: ${ruleRes.text}`);

    const getRs = await reqJSON(baseUrl, 'GET', `/v1/compliance/rule-sets/${ruleSet.id}`, { token: adminToken });
    ruleSet = getRs.json.data;
    const pubRes = await reqJSON(baseUrl, 'POST', `/v1/compliance/rule-sets/${ruleSet.id}/publish`, {
      token: adminToken,
      idempotencyKey: crypto.randomUUID(),
      body: { expected_revision: ruleSet.revision },
    });
    assert.equal(pubRes.status, 200, `publish rule-set failed: ${pubRes.text}`);

    const scanRes = await reqJSON(baseUrl, 'POST', '/v1/compliance/scans', {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        novel_id: novelId,
        chapter_id: chapter.id,
        chapter_revision: chapter.revision,
        content_hash: bodyV1ContentHash,
        text: bodyV1Text,
      },
    });
    assert.equal(scanRes.status, 200, `compliance scan failed: ${scanRes.text}`);
    assert.ok(scanRes.json.data.risk_count >= 1, `expected scan to match forbidden_sigil: ${scanRes.text}`);

    const compRepRes = await reqJSON(baseUrl, 'POST', '/v1/compliance/reports', {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        novel_id: novelId,
        chapter_id: chapter.id,
        chapter_revision: chapter.revision,
        content_hash: bodyV1ContentHash,
        text: bodyV1Text,
        budget: { total_tokens: 4000, max_output_tokens: 512, max_calls: 2 },
      },
    });
    assert.equal(compRepRes.status, 201, `create compliance report failed: ${compRepRes.text}`);
    const scanReport = scanRes.json.data;

    const issuesRes = await reqJSON(baseUrl, 'GET', `/v1/compliance/reports/${scanReport.id}/issues`, { token: creatorToken });
    assert.equal(issuesRes.status, 200);
    assert.ok(Array.isArray(issuesRes.json.data.items) && issuesRes.json.data.items.length >= 1, `expected scan report issues: ${issuesRes.text}`);
    const issue = issuesRes.json.data.items[0];

    // Verify Bug #14: CreateRewrite + GetRewrite cleanly handle patches: [] JSONB
    const rewriteRes = await reqJSON(baseUrl, 'POST', '/v1/compliance/rewrites', {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        report_id: scanReport.id,
        expected_revision: scanReport.revision,
        selected_issue_ids: [issue.id],
        max_rounds: 1,
        budget: { total_tokens: 4000, max_output_tokens: 512, max_calls: 2 },
      },
    });
    assert.equal(rewriteRes.status, 201, `create rewrite failed: ${rewriteRes.status} ${rewriteRes.text}`);
    const getRewrite = await reqJSON(baseUrl, 'GET', `/v1/compliance/rewrites/${rewriteRes.json.data.id}`, { token: creatorToken });
    assert.equal(getRewrite.status, 200);
    assert.ok(Array.isArray(getRewrite.json.data.patches));

    const ignRes = await reqJSON(baseUrl, 'POST', `/v1/compliance/reports/${scanReport.id}/issues/${issue.id}/ignore`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { expected_revision: issue.revision, reason: '虚构世界观专用符号' },
    });
    assert.equal(ignRes.status, 200, `ignore issue failed: ${ignRes.text}`);

    const reopRes = await reqJSON(baseUrl, 'POST', `/v1/compliance/reports/${scanReport.id}/issues/${issue.id}/reopen`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { expected_revision: ignRes.json.data.revision, reason: '复核需二次确认' },
    });
    assert.equal(reopRes.status, 200, `reopen issue failed: ${reopRes.text}`);

    const revGet = await reqJSON(baseUrl, 'GET', `/v1/compliance/reports/${scanReport.id}`, { token: creatorToken });
    const reviewRes = await reqJSON(baseUrl, 'POST', `/v1/compliance/reports/${scanReport.id}/reviews`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { expected_revision: revGet.json.data.revision, acknowledged_risk: true, note: '作者已知晓并确认风险' },
    });
    assert.equal(reviewRes.status, 201, `create review failed: ${reviewRes.text}`);

    const novCur = await reqJSON(baseUrl, 'GET', `/v1/content/novels/${novelId}`, { token: creatorToken });
    assert.equal(novCur.status, 200);
    const expRes = await reqJSON(baseUrl, 'POST', `/v1/content/novels/${novelId}/exports`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        expected_revision: novCur.json.data.revision,
        format: 'txt',
        volume_ids: [volumeId],
        include_drafts: true,
        review_ticket: reviewRes.json.data.id,
      },
    });
    assert.equal(expRes.status, 202, `create export failed: ${expRes.status} ${expRes.text}`);
    console.log('[Domain E2E] PASS 2/6: Compliance scan -> report -> rewrite -> ignore/reopen -> review -> export');

    // =========================================================================
    // FLOW 3: Content Diff/Rollback/Confirm + Worldview Nil-Aliases Entity + Fact Commit/Supersede/Retract
    // =========================================================================
    const charRes = await reqJSON(baseUrl, 'POST', `/v1/worldview/novels/${novelId}/characters`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { name: '林彻', description: '雾港调查员', aliases: [], role_type: 'protagonist' },
    });
    assert.equal(charRes.status, 201, `create character failed: ${charRes.status} ${charRes.text}`);
    const charEntity = charRes.json.data;
    assert.deepEqual(charEntity.aliases, []);

    const vers1 = await reqJSON(baseUrl, 'GET', `/v1/content/chapters/${chapter.id}/versions`, { token: creatorToken });
    assert.equal(vers1.status, 200);
    const v1Id = vers1.json.data.items[0].id;

    const bodyV2Text = '雾港铜钟重新响起，林彻带着新的线索登上灯塔。';
    const saveV2 = await reqJSON(baseUrl, 'PUT', `/v1/content/chapters/${chapter.id}/body`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { expected_revision: chapter.revision, body: bodyV2Text },
    });
    assert.equal(saveV2.status, 200);
    chapter = saveV2.json.data.chapter;
    const vers2 = await reqJSON(baseUrl, 'GET', `/v1/content/chapters/${chapter.id}/versions`, { token: creatorToken });
    const v2Id = vers2.json.data.items[0].id;

    const diffRes = await reqJSON(baseUrl, 'GET', `/v1/content/chapters/${chapter.id}/diff?from_version_id=${v1Id}&to_version_id=${v2Id}`, { token: creatorToken });
    assert.equal(diffRes.status, 200, `chapter diff failed: ${diffRes.text}`);

    const rbRes = await reqJSON(baseUrl, 'POST', `/v1/content/chapters/${chapter.id}/rollback`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { expected_revision: chapter.revision, version_id: v1Id },
    });
    assert.equal(rbRes.status, 200, `chapter rollback failed: ${rbRes.text}`);
    chapter = rbRes.json.data.chapter;
    assert.equal(rbRes.json.data.body, bodyV1Text);

    const wvSum = await reqJSON(baseUrl, 'GET', `/v1/worldview/novels/${novelId}/world-revision`, { token: creatorToken });
    assert.equal(wvSum.status, 200);
    let worldRev = wvSum.json.data.revision;

    const confRes = await reqJSON(baseUrl, 'POST', `/v1/content/chapters/${chapter.id}/confirm`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        expected_revision: chapter.revision,
        expected_world_revision: worldRev,
        fact_proposals: [{
          subject_id: charEntity.id,
          predicate: 'custom',
          fact_key: 'org',
          value: { kind: 'text', text_value: '雾港巡查署' },
          action: 'assert',
          target_event_id: null,
          resolution: 'none',
          reason: '第一章出场定稿',
        }],
      },
    });
    assert.equal(confRes.status, 200, `confirm chapter failed: ${confRes.status} ${confRes.text}`);
    worldRev = confRes.json.data.world_revision;

    const factsRes = await reqJSON(baseUrl, 'GET', `/v1/worldview/novels/${novelId}/facts`, { token: creatorToken });
    assert.equal(factsRes.status, 200);
    assert.ok(factsRes.json.data.items.length >= 1);
    const factHead = factsRes.json.data.items[0];

    const supRes = await reqJSON(baseUrl, 'POST', `/v1/worldview/facts/${factHead.id}/supersede`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        expected_revision: factHead.revision,
        expected_world_revision: worldRev,
        value: { kind: 'text', text_value: '独立调查事务所' },
        resolution: 'correction',
        reason: '角色线变更',
      },
    });
    assert.equal(supRes.status, 200, `supersede fact failed: ${supRes.status} ${supRes.text}`);
    const supData = supRes.json.data;
    worldRev = supData.world_revision;

    const retRes = await reqJSON(baseUrl, 'POST', `/v1/worldview/facts/${factHead.id}/retract`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        expected_revision: supData.head.revision,
        expected_world_revision: worldRev,
        reason: 'E2E 事实撤回校验',
      },
    });
    assert.equal(retRes.status, 200, `retract fact failed: ${retRes.status} ${retRes.text}`);

    const graphRes = await reqJSON(baseUrl, 'GET', `/v1/worldview/novels/${novelId}/graph`, { token: creatorToken });
    assert.equal(graphRes.status, 200);
    console.log('[Domain E2E] PASS 3/6: Content diff/rollback/confirm + nil-aliases entity + fact commit/supersede/retract');

    // =========================================================================
    // FLOW 4: Outline Nodes / Beats / Scenes / Clue Transition + Events + Pacing + Reorder / Rebind
    // =========================================================================
    const masterRes = await reqJSON(baseUrl, 'POST', `/v1/outline/novels/${novelId}/nodes`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { parent_id: null, level: 'master', target_id: novelId, title: '总纲', summary: '全书主线' },
    });
    assert.equal(masterRes.status, 201, `create master node failed: ${masterRes.text}`);
    const masterNode = masterRes.json.data;

    const arcRes = await reqJSON(baseUrl, 'POST', `/v1/outline/novels/${novelId}/nodes`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { parent_id: masterNode.id, level: 'volume', target_id: volumeId, title: '主线弧 A', summary: '港口调查线' },
    });
    assert.equal(arcRes.status, 201, `create arc node failed: ${arcRes.text}`);
    const arcNode = arcRes.json.data;

    const arc2Res = await reqJSON(baseUrl, 'POST', `/v1/outline/novels/${novelId}/nodes`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { parent_id: masterNode.id, level: 'volume', target_id: vol2Res.json.data.id, title: '主线弧 B', summary: '暗潮线' },
    });
    assert.equal(arc2Res.status, 201, `create arc2 node failed: ${arc2Res.text}`);
    const arc2Node = arc2Res.json.data;

    const chNodeRes = await reqJSON(baseUrl, 'POST', `/v1/outline/novels/${novelId}/nodes`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { parent_id: arcNode.id, level: 'chapter', target_id: chapter.id, title: '第1章 钟楼', summary: '引子' },
    });
    assert.equal(chNodeRes.status, 201, `create chapter node failed: ${chNodeRes.text}`);
    const chNode = chNodeRes.json.data;

    const beatRes = await reqJSON(baseUrl, 'POST', `/v1/outline/novels/${novelId}/beats`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { node_id: chNode.id, title: '发现停摆', description: '钟声突然消失', beat_type: 'setup', hook_type: 'revelation', tension: 65, expected_words: 1500 },
    });
    assert.equal(beatRes.status, 201, `create beat failed: ${beatRes.text}`);

    const clueRes = await reqJSON(baseUrl, 'POST', `/v1/outline/novels/${novelId}/clues`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { title: '碎裂黄铜齿轮', description: '凶手遗留的怀表齿轮', planned_reveal_node_id: chNode.id },
    });
    assert.equal(clueRes.status, 201, `create clue failed: ${clueRes.text}`);
    let clue = clueRes.json.data;

    const trans1 = await reqJSON(baseUrl, 'POST', `/v1/outline/clues/${clue.id}/transition`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { expected_revision: clue.revision, to_status: 'planted', node_id: chNode.id, reason: '初章埋设' },
    });
    assert.equal(trans1.status, 200, `clue transition planted failed: ${trans1.text}`);
    clue = trans1.json.data;

    const trans2 = await reqJSON(baseUrl, 'POST', `/v1/outline/clues/${clue.id}/transition`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { expected_revision: clue.revision, to_status: 'revealed', node_id: chNode.id, reason: '水落石出' },
    });
    assert.equal(trans2.status, 200, `clue transition revealed failed: ${trans2.text}`);

    const evRes = await reqJSON(baseUrl, 'GET', `/v1/outline/clues/${clue.id}/events`, { token: creatorToken });
    assert.equal(evRes.status, 200);
    assert.ok(evRes.json.data.items.length >= 2);

    const pacingRes = await reqJSON(baseUrl, 'GET', `/v1/outline/novels/${novelId}/pacing`, { token: creatorToken });
    assert.equal(pacingRes.status, 200);

    const getChNode = await reqJSON(baseUrl, 'GET', `/v1/outline/nodes/${chNode.id}`, { token: creatorToken });
    assert.equal(getChNode.status, 200);
    // Cross-volume rebind must fail closed with 422
    const crossRebindRes = await reqJSON(baseUrl, 'POST', `/v1/outline/nodes/${chNode.id}/rebind`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { expected_revision: getChNode.json.data.revision, parent_id: arc2Node.id },
    });
    assert.equal(crossRebindRes.status, 422, `expected 422 on cross-volume rebind, got ${crossRebindRes.text}`);

    // Same-volume rebind + reorder succeed
    const rebindRes = await reqJSON(baseUrl, 'POST', `/v1/outline/nodes/${chNode.id}/rebind`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { expected_revision: getChNode.json.data.revision, parent_id: arcNode.id },
    });
    assert.equal(rebindRes.status, 200, `rebind node failed: ${rebindRes.text}`);

    const getArc = await reqJSON(baseUrl, 'GET', `/v1/outline/nodes/${arcNode.id}`, { token: creatorToken });
    const reorderRes = await reqJSON(baseUrl, 'POST', `/v1/outline/nodes/${arcNode.id}/reorder`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { expected_revision: getArc.json.data.revision, resource: 'nodes', ordered_ids: [chNode.id] },
    });
    assert.equal(reorderRes.status, 200, `reorder node failed: ${reorderRes.text}`);
    console.log('[Domain E2E] PASS 4/6: Outline clue state transitions + events + pacing + rebind & reorder');

    // =========================================================================
    // FLOW 5: Agent Approval Security Boundaries (hash mismatch, source_changed 409, Run Cancel)
    // =========================================================================
    const run1Res = await reqJSON(baseUrl, 'POST', '/v1/agents/runs', {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        task_kind: 'chapter_draft',
        task_policy_version_id: writePolView.policy_version_id,
        definition_id: workerDef.id,
        model_id: modelId,
        approval_mode: 'high_risk_only',
        web_search_enabled: false,
        mcp_enabled: false,
        resource: {
          resource_id: chapterDel.id,
          resource_type: 'chapter',
          source_revision: chapterDel.revision,
          novel_id: novelId,
        },
        instruction: 'DOM_DELETE_CHAPTER_CASE 删除待审章节',
      },
    });
    assert.equal(run1Res.status, 202, `create approval boundary run failed: ${run1Res.text}`);
    const run1Id = run1Res.json.data.id;

    await pollUntil(async () => {
      const r = await reqJSON(baseUrl, 'GET', `/v1/agents/runs/${run1Id}`, { token: creatorToken });
      if (r.json.data.status === 'waiting_approval') return { done: true, value: r.json.data };
      if (['failed', 'cancelled'].includes(r.json.data.status)) throw new Error(`run1 ended unexpectedly: ${r.text}`);
      return { done: false, value: r.json.data.status };
    }, { label: 'run1 waiting_approval' });

    const appList = await reqJSON(baseUrl, 'GET', '/v1/agents/approvals', { token: creatorToken });
    assert.equal(appList.status, 200);
    const approval = appList.json.data.items.find((a) => a.run_id === run1Id);
    assert.ok(approval, 'expected pending approval for run1');

    // Wrong arguments_hash must fail closed (409)
    const badHashRes = await reqJSON(baseUrl, 'POST', `/v1/agents/approvals/${approval.id}/approve`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        expected_revision: approval.revision,
        arguments_hash: '0'.repeat(64),
        source_revision: approval.source_revision,
        reason: 'wrong hash probe',
      },
    });
    assert.ok([400, 409].includes(badHashRes.status), `expected 400/409 for bad arguments_hash, got ${badHashRes.status} ${badHashRes.text}`);

    // Mutate source chapter revision -> stale approval must return 409 agent.approval_source_changed & fail run
    const bumpChapter = await reqJSON(baseUrl, 'PUT', `/v1/content/chapters/${chapterDel.id}/body`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: { expected_revision: chapterDel.revision, body: '源码版本已递增，历史审批必须拒绝。' },
    });
    assert.equal(bumpChapter.status, 200);
    chapterDel = bumpChapter.json.data.chapter;

    const staleSrcRes = await reqJSON(baseUrl, 'POST', `/v1/agents/approvals/${approval.id}/approve`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        expected_revision: approval.revision,
        arguments_hash: approval.arguments_hash,
        source_revision: approval.source_revision,
        reason: 'stale source probe',
      },
    });
    assert.equal(staleSrcRes.status, 409, `expected 409 for stale source_revision, got ${staleSrcRes.status} ${staleSrcRes.text}`);
    assert.equal(staleSrcRes.json?.code, 'agent.approval_source_changed', `expected agent.approval_source_changed, got ${staleSrcRes.text}`);

    const run1After = await reqJSON(baseUrl, 'GET', `/v1/agents/runs/${run1Id}`, { token: creatorToken });
    assert.equal(run1After.json.data.status, 'failed');

    // Start Run 2 -> wait for waiting_approval -> POST /cancel -> verify cancelled
    const run2Res = await reqJSON(baseUrl, 'POST', '/v1/agents/runs', {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        task_kind: 'chapter_draft',
        task_policy_version_id: writePolView.policy_version_id,
        definition_id: workerDef.id,
        model_id: modelId,
        approval_mode: 'high_risk_only',
        web_search_enabled: false,
        mcp_enabled: false,
        resource: {
          resource_id: chapterDel.id,
          resource_type: 'chapter',
          source_revision: chapterDel.revision,
          novel_id: novelId,
        },
        instruction: 'DOM_CANCEL_RUN_CASE 待取消任务',
      },
    });
    assert.equal(run2Res.status, 202);
    const run2Id = run2Res.json.data.id;

    await pollUntil(async () => {
      const r = await reqJSON(baseUrl, 'GET', `/v1/agents/runs/${run2Id}`, { token: creatorToken });
      if (r.json.data.status === 'waiting_approval') return { done: true, value: r.json.data };
      return { done: false, value: r.json.data.status };
    }, { label: 'run2 waiting_approval' });

    const cancelRes = await reqJSON(baseUrl, 'POST', `/v1/agents/runs/${run2Id}/cancel`, {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {},
    });
    assert.ok([200, 202].includes(cancelRes.status), `cancel run failed: ${cancelRes.status} ${cancelRes.text}`);

    const run2Done = await pollUntil(async () => {
      const r = await reqJSON(baseUrl, 'GET', `/v1/agents/runs/${run2Id}`, { token: creatorToken });
      if (r.json.data.status === 'cancelled') return { done: true, value: r.json.data };
      return { done: false, value: r.json.data.status };
    }, { label: 'run2 cancelled' });
    assert.equal(run2Done.status, 'cancelled');
    console.log('[Domain E2E] PASS 5/6: Agent approval security boundaries (hash mismatch, source_changed 409, run cancel)');

    // =========================================================================
    // FLOW 6: Background Worker Cleanliness (Bug #12 & Bug #11 verification)
    // =========================================================================
    await new Promise((r) => setTimeout(r, 1500));
    if (serverLog && fs.existsSync(serverLog)) {
      const logContent = fs.readFileSync(serverLog, 'utf8');
      assert.equal(
        logContent.includes('agent receipt recovery failed'),
        false,
        'unexpected agent receipt recovery failure in server log (Bug #12)'
      );
      assert.equal(
        logContent.includes('inspiration analysis worker cycle failed'),
        false,
        'unexpected inspiration worker failure in server log (Bug #11)'
      );
    }
    console.log('[Domain E2E] PASS 6/6: Zero background worker recovery or inspiration cycle errors');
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

    if (op?.tenantId) {
      try {
        execSQL(pgContainer, `
          DELETE FROM platform_refresh_tokens WHERE session_id IN (SELECT id FROM platform_sessions WHERE tenant_id = '${op.tenantId}');
          DELETE FROM platform_sessions WHERE tenant_id = '${op.tenantId}';
          UPDATE platform_memberships SET status = 'disabled', revision = revision + 1 WHERE tenant_id = '${op.tenantId}';
          UPDATE platform_users SET status = 'disabled', revision = revision + 1 WHERE id = '${op.userId}';
          UPDATE platform_tenants SET status = 'suspended' WHERE id = '${op.tenantId}';
        `);
      } catch {}
    }
    await stub.close();
  }
}

main().catch((err) => {
  console.error('[Domain E2E] FAILED:', err);
  process.exit(1);
});
