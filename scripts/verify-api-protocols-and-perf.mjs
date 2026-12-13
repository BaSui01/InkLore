#!/usr/bin/env node
/**
 * Protocol, performance & rate-limit E2E verification script (zero external deps).
 *
 * Verifies:
 *   1. WebSocket `/v1/platform/events?ticket=...`:
 *      - Invalid ticket rejected (401)
 *      - Disallowed Origin rejected (401)
 *      - Valid single-use ticket + Creator Origin upgrades to 101 and pushes live Outbox notification on novel creation
 *      - Replaying the consumed ticket is rejected (401)
 *   2. N+1 SQL query bound on core list/org/graph reads via Prometheus `inklore_db_queries_total` delta (when admin env vars set)
 *   3. 20-way concurrent read burst: 100% 200 OK, P95 < 400ms, connection pool `in_use < 15`
 *   4. Login rate limit (`429 auth.rate_limited` + `Retry-After`) against isolated nonexistent address
 */

import http from 'node:http';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';

function parseArgs(argv) {
  let baseUrl = process.env.BASE_URL || 'http://127.0.0.1:29080';
  let creatorOrigin = process.env.CREATOR_ORIGIN || 'http://127.0.0.1:29000';
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--base-url' && argv[i + 1]) {
      baseUrl = argv[i + 1];
      i += 1;
    } else if (argv[i] === '--creator-origin' && argv[i + 1]) {
      creatorOrigin = argv[i + 1];
      i += 1;
    }
  }
  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    creatorOrigin: creatorOrigin.replace(/\/+$/, ''),
  };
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

function connectRawWebSocket(baseUrl, pathAndQuery, origin) {
  const target = new URL(`${baseUrl}${pathAndQuery}`);
  const key = crypto.randomBytes(16).toString('base64');

  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: target.hostname,
      port: Number(target.port || 80),
      path: `${target.pathname}${target.search}`,
      method: 'GET',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': key,
        Origin: origin,
      },
    });

    req.on('upgrade', (res, socket, head) => {
      const frames = [];
      let buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
      const waiters = [];

      const sendControl = (opcode, payload = Buffer.alloc(0)) => {
        const mask = crypto.randomBytes(4);
        const hdr = Buffer.alloc(2 + 4 + payload.length);
        hdr[0] = 0x80 | opcode;
        hdr[1] = 0x80 | payload.length;
        mask.copy(hdr, 2);
        for (let i = 0; i < payload.length; i += 1) {
          hdr[6 + i] = payload[i] ^ mask[i % 4];
        }
        if (!socket.destroyed) socket.write(hdr);
      };

      const drain = () => {
        while (buf.length >= 2) {
          const opcode = buf[0] & 0x0f;
          const masked = (buf[1] & 0x80) !== 0;
          let len = buf[1] & 0x7f;
          let offset = 2;
          if (len === 126) {
            if (buf.length < 4) return;
            len = buf.readUInt16BE(2);
            offset = 4;
          } else if (len === 127) {
            if (buf.length < 10) return;
            len = Number(buf.readBigUInt64BE(2));
            offset = 10;
          }
          const maskLen = masked ? 4 : 0;
          if (buf.length < offset + maskLen + len) return;
          const payload = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + len));
          if (masked) {
            const m = buf.subarray(offset, offset + 4);
            for (let i = 0; i < payload.length; i += 1) payload[i] ^= m[i % 4];
          }
          buf = buf.subarray(offset + maskLen + len);
          if (opcode === 0x9) {
            sendControl(0x0a, payload);
          } else if (opcode === 0x8) {
            socket.end();
          } else if (opcode === 0x1) {
            const msg = payload.toString('utf8');
            if (waiters.length > 0) {
              const idx = waiters.findIndex((w) => w.predicate(msg));
              if (idx >= 0) {
                const [w] = waiters.splice(idx, 1);
                w.resolve(msg);
                continue;
              }
            }
            frames.push(msg);
          }
        }
      };

      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        drain();
      });
      drain();

      resolve({
        upgraded: true,
        statusCode: res.statusCode,
        waitForMessage(predicate, timeoutMs = 6000) {
          const existingIdx = frames.findIndex(predicate);
          if (existingIdx >= 0) {
            return Promise.resolve(frames.splice(existingIdx, 1)[0]);
          }
          return new Promise((resMsg, rejMsg) => {
            const timer = setTimeout(() => {
              const i = waiters.findIndex((w) => w.timer === timer);
              if (i >= 0) waiters.splice(i, 1);
              rejMsg(new Error(`Timed out after ${timeoutMs}ms waiting for matching WS notification frame`));
            }, timeoutMs);
            waiters.push({
              predicate,
              timer,
              resolve: (m) => {
                clearTimeout(timer);
                resMsg(m);
              },
            });
          });
        },
        close() {
          sendControl(0x08);
          socket.destroy();
        },
      });
    });

    req.on('response', (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        resolve({ upgraded: false, statusCode: res.statusCode, body });
      });
    });

    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('WS request timeout')));
    req.end();
  });
}

function parsePromGauge(promText, metricName) {
  const re = new RegExp(`^${metricName}(?:\\{[^}]*\\})?\\s+([0-9eE.+-]+)$`, 'm');
  const m = promText.match(re);
  return m ? Number(m[1]) : null;
}

async function fetchMetrics(baseUrl, adminToken) {
  const res = await fetch(`${baseUrl}/v1/platform/metrics?format=prometheus`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(res.status, 200, `metrics returned ${res.status}`);
  return res.text();
}

async function main() {
  const { baseUrl, creatorOrigin } = parseArgs(process.argv.slice(2));
  const createdNovels = [];
  let creatorToken = '';

  try {
    // 0. Register isolated creator
    const rand = crypto.randomBytes(4).toString('hex');
    const reg = await reqJSON(baseUrl, 'POST', '/v1/auth/register', {
      body: {
        email: `proto.${Date.now()}.${rand}@inklore.local`,
        password: `ProtoVerify!${rand}aA`,
        pen_name: 'Protocol Verifier',
      },
    });
    assert.equal(reg.status, 200, `register failed: ${reg.status} ${reg.text}`);
    creatorToken = reg.json.data.access_token;

    // 1. WebSocket verification
    const wsBadTicket = await connectRawWebSocket(baseUrl, '/v1/platform/events?ticket=invalid_ticket_value', creatorOrigin);
    assert.equal(wsBadTicket.upgraded, false, 'invalid WS ticket must not upgrade');
    assert.equal(wsBadTicket.statusCode, 401, `expected 401 for invalid WS ticket, got ${wsBadTicket.statusCode}`);

    const ticket1Res = await reqJSON(baseUrl, 'POST', '/v1/auth/ws-ticket', {
      token: creatorToken,
      body: { audience: 'creator' },
    });
    assert.equal(ticket1Res.status, 200);
    const ticket1 = ticket1Res.json.data.ticket;

    const wsEvilOrigin = await connectRawWebSocket(baseUrl, `/v1/platform/events?ticket=${encodeURIComponent(ticket1)}`, 'https://evil.example');
    assert.equal(wsEvilOrigin.upgraded, false, 'disallowed Origin must not upgrade');
    assert.ok([401, 403].includes(wsEvilOrigin.statusCode), `expected 401/403 for disallowed Origin, got ${wsEvilOrigin.statusCode}`);

    const wsConn = await connectRawWebSocket(baseUrl, `/v1/platform/events?ticket=${encodeURIComponent(ticket1)}`, creatorOrigin);
    assert.equal(wsConn.upgraded, true, `expected WS 101 upgrade, got ${wsConn.statusCode} ${wsConn.body || ''}`);

    // Trigger a live Outbox event by creating a novel while connected
    const wsNovelRes = await reqJSON(baseUrl, 'POST', '/v1/content/novels', {
      token: creatorToken,
      idempotencyKey: crypto.randomUUID(),
      body: {
        title: `WS Event Novel ${rand}`,
        summary: 'Verify real-time Outbox WebSocket notification delivery.',
        category: 'fantasy',
        target_words: 50000,
        target_completion_date: null,
      },
    });
    assert.equal(wsNovelRes.status, 201);
    const wsNovelId = wsNovelRes.json.data.id;
    createdNovels.push({ id: wsNovelId, rev: wsNovelRes.json.data.revision });

    const frame = await wsConn.waitForMessage((msg) => msg.includes(wsNovelId), 6000);
    const parsedFrame = JSON.parse(frame);
    assert.equal(parsedFrame.topic, 'resource.changed');
    assert.equal(parsedFrame.novel_id, wsNovelId);
    wsConn.close();

    // Replay same consumed ticket -> must be rejected with 401
    const wsReplay = await connectRawWebSocket(baseUrl, `/v1/platform/events?ticket=${encodeURIComponent(ticket1)}`, creatorOrigin);
    assert.equal(wsReplay.upgraded, false, 'replayed WS ticket must not upgrade');
    assert.equal(wsReplay.statusCode, 401, `expected 401 on replayed ticket, got ${wsReplay.statusCode}`);
    console.log('[Protocols] PASS: WebSocket /v1/platform/events (bad ticket 401, evil origin 401, 101 + live outbox push, single-use replay 401)');

    // 2. N+1 SQL query bound + 20-way concurrent read burst
    const adminPass = process.env.INKLORE_VERIFY_ADMIN_PASSWORD || '';
    const adminUser = process.env.INKLORE_VERIFY_ADMIN_USERNAME || '';
    const adminEmail = process.env.INKLORE_VERIFY_ADMIN_EMAIL || '';
    const adminTenant = process.env.INKLORE_VERIFY_ADMIN_TENANT || '';
    let adminToken = '';
    if (adminPass && (adminUser || adminEmail)) {
      const loginPayload = { password: adminPass, audience: 'admin' };
      if (adminUser) loginPayload.username = adminUser;
      else loginPayload.email = adminEmail;
      if (adminTenant) loginPayload.tenant_id = adminTenant;
      const adminLogin = await reqJSON(baseUrl, 'POST', '/v1/auth/login', { body: loginPayload });
      assert.equal(adminLogin.status, 200, `admin login failed: ${adminLogin.status}`);
      adminToken = adminLogin.json.data.access_token;

      // Measure baseline query cost of calling /v1/platform/metrics itself, then subtract
      const m0 = parsePromGauge(await fetchMetrics(baseUrl, adminToken), 'inklore_db_queries_total');
      const m1 = parsePromGauge(await fetchMetrics(baseUrl, adminToken), 'inklore_db_queries_total');
      const metricsOverhead = Math.max(0, m1 - m0);

      for (const ep of [
        { label: 'GET /v1/content/novels', path: '/v1/content/novels' },
        { label: 'GET /v1/content/novels/:id/organization', path: `/v1/content/novels/${wsNovelId}/organization` },
        { label: 'GET /v1/worldview/novels/:id/graph', path: `/v1/worldview/novels/${wsNovelId}/graph` },
      ]) {
        const before = parsePromGauge(await fetchMetrics(baseUrl, adminToken), 'inklore_db_queries_total');
        const r = await reqJSON(baseUrl, 'GET', ep.path, { token: creatorToken });
        assert.equal(r.status, 200, `${ep.label} returned ${r.status}`);
        const after = parsePromGauge(await fetchMetrics(baseUrl, adminToken), 'inklore_db_queries_total');
        const delta = Math.max(0, after - before - metricsOverhead);
        assert.ok(delta <= 30, `N+1 guard failed for ${ep.label}: delta=${delta} SQL queries (> 30)`);
        console.log(`[Perf] PASS: ${ep.label} SQL query delta=${delta} (<= 30 N+1 bound)`);
      }
    }

    // 20-way concurrent burst read
    const latencies = [];
    const burst = await Promise.all(Array.from({ length: 20 }, async () => {
      const t0 = performance.now();
      const r = await reqJSON(baseUrl, 'GET', '/v1/content/novels', { token: creatorToken });
      latencies.push(performance.now() - t0);
      return r;
    }));
    assert.ok(burst.every((r) => r.status === 200), 'expected 20/20 burst GETs to return 200 OK');
    latencies.sort((a, b) => a - b);
    const p95 = latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))];
    assert.ok(p95 < 400, `expected 20-way burst P95 < 400ms, got ${p95.toFixed(1)}ms`);
    console.log(`[Perf] PASS: 20-way concurrent burst GET -> 20/20 200 OK, P95=${p95.toFixed(1)}ms (< 400ms)`);

    if (adminToken) {
      const promAfterBurst = await fetchMetrics(baseUrl, adminToken);
      const inUse = parsePromGauge(promAfterBurst, 'inklore_db_pool_in_use');
      assert.ok(inUse !== null && inUse < 15, `expected pool in_use < 15 after burst, got ${inUse}`);
      console.log(`[Perf] PASS: DB pool healthy after burst (in_use=${inUse})`);
    }

    // 3. Login rate limit check (429 auth.rate_limited + Retry-After) against ephemeral nonexistent email
    const rateEmail = `ratelimit.${Date.now()}.${rand}@inklore.local`;
    let got429 = false;
    for (let i = 0; i < 8; i += 1) {
      const res = await reqJSON(baseUrl, 'POST', '/v1/auth/login', {
        body: { email: rateEmail, password: `WrongRatePass!${i}aA`, audience: 'creator' },
      });
      if (res.status === 429) {
        assert.equal(res.json?.code, 'auth.rate_limited', `expected auth.rate_limited, got ${res.json?.code}`);
        assert.ok(res.headers.get('retry-after'), 'expected Retry-After header on 429');
        got429 = true;
        console.log(`[RateLimit] PASS: triggered 429 auth.rate_limited with Retry-After=${res.headers.get('retry-after')} after ${i + 1} attempts`);
        break;
      }
      assert.equal(res.status, 401, `expected 401 before rate limit, got ${res.status}`);
    }
    assert.ok(got429, 'expected login rate limit (429 auth.rate_limited) within 8 rapid attempts');
  } finally {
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
  console.error('[Protocols/Perf] FAILED:', err?.stack || err?.message || err);
  process.exit(1);
});
