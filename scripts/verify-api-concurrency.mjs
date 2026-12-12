#!/usr/bin/env node
/**
 * Real concurrency race & DB telemetry verification script (zero external deps).
 *
 * Verifies:
 *   1. Parallel CAS updates with identical expected_revision yield strictly 1x 200 + 1x 409 (content.version_conflict).
 *   2. Parallel POST requests with identical Idempotency-Key create at most 1 resource (201 replay or 409 operation_in_progress).
 *   3. Admin Prometheus /v1/platform/metrics?format=prometheus exposes healthy DB telemetry and low connection pool in_use.
 *   4. Ephemeral test novels created during verification are soft-deleted on exit.
 */

import crypto from 'node:crypto';
import assert from 'node:assert/strict';

function parseArgs(argv) {
  const out = { baseUrl: process.env.BASE_URL || 'http://127.0.0.1:29080' };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--base-url' && argv[i + 1]) {
      out.baseUrl = argv[i + 1];
      i += 1;
    }
  }
  return { baseUrl: out.baseUrl.replace(/\/+$/, '') };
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
  return { status: res.status, headers: res.headers, json, text };
}

function parsePromGauge(promText, metricName) {
  const re = new RegExp(`^${metricName}(?:\\{[^}]*\\})?\\s+([0-9eE.+-]+)$`, 'm');
  const m = promText.match(re);
  return m ? Number(m[1]) : null;
}

async function main() {
  const { baseUrl } = parseArgs(process.argv.slice(2));
  const createdNovels = [];
  let creatorToken = '';

  try {
    // 1. Register isolated creator
    const rand = crypto.randomBytes(4).toString('hex');
    const reg = await reqJSON(baseUrl, 'POST', '/v1/auth/register', {
      body: {
        email: `concurrency.${Date.now()}.${rand}@inklore.local`,
        password: `RaceVerify!${rand}aA`,
        pen_name: 'Concurrency Verifier',
      },
    });
    assert.equal(reg.status, 200, `register failed: ${reg.status} ${reg.text}`);
    creatorToken = reg.json?.data?.access_token;
    assert.ok(creatorToken, 'register must return access_token');

    // 2. Parallel CAS race test
    const createCasNovel = await reqJSON(baseUrl, 'POST', '/v1/content/novels', {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        title: `CAS Race Novel ${rand}`,
        summary: 'Concurrent CAS verification.',
        category: 'fantasy',
        target_words: 50000,
        target_completion_date: null,
      },
    });
    assert.equal(createCasNovel.status, 201, `CAS seed novel failed: ${createCasNovel.status}`);
    const casNovelId = createCasNovel.json.data.id;
    createdNovels.push({ id: casNovelId, rev: createCasNovel.json.data.revision });

    const [casA, casB] = await Promise.all([
      reqJSON(baseUrl, 'PUT', `/v1/content/novels/${casNovelId}`, {
        token: creatorToken,
        idempotencyKey: crypto.randomUUID(),
        body: {
          expected_revision: 1,
          title: `CAS Winner A ${rand}`,
          summary: 'Race branch A',
          category: 'fantasy',
          target_words: 50000,
          target_completion_date: null,
        },
      }),
      reqJSON(baseUrl, 'PUT', `/v1/content/novels/${casNovelId}`, {
        token: creatorToken,
        idempotencyKey: crypto.randomUUID(),
        body: {
          expected_revision: 1,
          title: `CAS Winner B ${rand}`,
          summary: 'Race branch B',
          category: 'fantasy',
          target_words: 50000,
          target_completion_date: null,
        },
      }),
    ]);

    const casResults = [casA, casB];
    const cas200 = casResults.filter((r) => r.status === 200);
    const cas409 = casResults.filter((r) => r.status === 409);
    assert.equal(cas200.length, 1, `expected strictly 1x 200 in CAS race, got statuses [${casA.status}, ${casB.status}]`);
    assert.equal(cas409.length, 1, `expected strictly 1x 409 in CAS race, got statuses [${casA.status}, ${casB.status}]`);
    assert.equal(cas409[0].json?.code, 'content.version_conflict', `unexpected 409 code: ${cas409[0].json?.code}`);

    const getCasNovel = await reqJSON(baseUrl, 'GET', `/v1/content/novels/${casNovelId}`, { token: creatorToken });
    assert.equal(getCasNovel.status, 200);
    assert.equal(getCasNovel.json.data.revision, 2, 'revision after CAS race must be exactly 2');
    createdNovels[0].rev = getCasNovel.json.data.revision;
    console.log('[Concurrency] PASS: parallel CAS race -> strictly 1x 200 + 1x 409 (content.version_conflict), revision=2');

    // 3. Parallel Idempotency-Key race test
    const sharedKey = crypto.randomUUID();
    const idemTitle = `Idempotency Race Novel ${rand}`;
    const idemBody = {
      title: idemTitle,
      summary: 'Concurrent Idempotency-Key verification.',
      category: 'sci-fi',
      target_words: 60000,
      target_completion_date: null,
    };

    const raceResponses = await Promise.all([
      reqJSON(baseUrl, 'POST', '/v1/content/novels', { token: creatorToken, idempotencyKey: sharedKey, body: idemBody }),
      reqJSON(baseUrl, 'POST', '/v1/content/novels', { token: creatorToken, idempotencyKey: sharedKey, body: idemBody }),
      reqJSON(baseUrl, 'POST', '/v1/content/novels', { token: creatorToken, idempotencyKey: sharedKey, body: idemBody }),
    ]);

    const ok201 = raceResponses.filter((r) => r.status === 201);
    const busy409 = raceResponses.filter((r) => r.status === 409);
    assert.ok(ok201.length >= 1, `expected at least 1x 201 in idempotency race, got [${raceResponses.map((r) => r.status).join(', ')}]`);
    assert.equal(ok201.length + busy409.length, 3, `unexpected statuses in idempotency race: [${raceResponses.map((r) => r.status).join(', ')}]`);
    for (const r409 of busy409) {
      assert.equal(r409.json?.code, 'platform.operation_in_progress', `unexpected 409 code during concurrent idempotency: ${r409.json?.code}`);
    }
    const canonicalNovelId = ok201[0].json.data.id;
    createdNovels.push({ id: canonicalNovelId, rev: ok201[0].json.data.revision });
    for (const r201 of ok201) {
      assert.equal(r201.json.data.id, canonicalNovelId, 'replayed 201 must return the exact same novel ID');
    }

    const sequentialReplay = await reqJSON(baseUrl, 'POST', '/v1/content/novels', {
      token: creatorToken,
      idempotencyKey: sharedKey,
      body: idemBody,
    });
    assert.equal(sequentialReplay.status, 201);
    assert.equal(sequentialReplay.json.data.id, canonicalNovelId, 'sequential replay must return same novel ID');

    const listNovels = await reqJSON(baseUrl, 'GET', '/v1/content/novels', { token: creatorToken });
    assert.equal(listNovels.status, 200);
    const matchingTitles = (listNovels.json?.data?.items || []).filter((n) => n.title === idemTitle);
    assert.equal(matchingTitles.length, 1, `expected exactly 1 novel created for parallel Idempotency-Key, found ${matchingTitles.length}`);
    console.log(`[Concurrency] PASS: parallel Idempotency-Key race (${ok201.length}x 201, ${busy409.length}x 409 operation_in_progress) -> zero duplicates`);

    // 4. Verify Prometheus DB metrics & pool health when admin creds are provided via env
    const adminPass = process.env.INKLORE_VERIFY_ADMIN_PASSWORD || '';
    const adminUser = process.env.INKLORE_VERIFY_ADMIN_USERNAME || '';
    const adminEmail = process.env.INKLORE_VERIFY_ADMIN_EMAIL || '';
    const adminTenant = process.env.INKLORE_VERIFY_ADMIN_TENANT || '';
    if (adminPass && (adminUser || adminEmail)) {
      const loginPayload = { password: adminPass, audience: 'admin' };
      if (adminUser) loginPayload.username = adminUser;
      else loginPayload.email = adminEmail;
      if (adminTenant) loginPayload.tenant_id = adminTenant;

      const adminLogin = await reqJSON(baseUrl, 'POST', '/v1/auth/login', { body: loginPayload });
      assert.equal(adminLogin.status, 200, `admin login for metrics check failed: ${adminLogin.status}`);
      const adminToken = adminLogin.json.data.access_token;

      const promRes = await fetch(`${baseUrl}/v1/platform/metrics?format=prometheus`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(promRes.status, 200, `prometheus metrics endpoint returned ${promRes.status}`);
      const promText = await promRes.text();

      const queriesTotal = parsePromGauge(promText, 'inklore_db_queries_total');
      const slowThreshMs = parsePromGauge(promText, 'inklore_db_slow_threshold_ms');
      const poolOpen = parsePromGauge(promText, 'inklore_db_pool_open_connections');
      const poolInUse = parsePromGauge(promText, 'inklore_db_pool_in_use');

      assert.ok(queriesTotal !== null && queriesTotal > 0, `expected inklore_db_queries_total > 0, got ${queriesTotal}`);
      assert.ok(slowThreshMs !== null && slowThreshMs > 0, `expected inklore_db_slow_threshold_ms > 0, got ${slowThreshMs}`);
      assert.ok(poolOpen !== null && poolOpen >= 1, `expected inklore_db_pool_open_connections >= 1, got ${poolOpen}`);
      assert.ok(poolInUse !== null && poolInUse < 10, `expected inklore_db_pool_in_use < 10 (no connection leak), got ${poolInUse}`);
      console.log(`[Concurrency] PASS: Prometheus DB health (queries=${queriesTotal}, slow_thresh=${slowThreshMs}ms, pool_open=${poolOpen}, in_use=${poolInUse})`);
    } else {
      console.log('[Concurrency] INFO: skipping admin Prometheus pool check (no INKLORE_VERIFY_ADMIN_* env vars provided)');
    }
  } finally {
    // 5. Cleanup created novels best-effort
    if (creatorToken) {
      for (const item of createdNovels) {
        try {
          await reqJSON(baseUrl, 'DELETE', `/v1/content/novels/${item.id}?expected_revision=${item.rev}`, {
            token: creatorToken,
            idempotencyKey: crypto.randomUUID(),
          });
        } catch {
          // best-effort cleanup
        }
      }
    }
  }
}

main().catch((err) => {
  console.error('[Concurrency] FAILED:', err?.stack || err?.message || err);
  process.exit(1);
});
