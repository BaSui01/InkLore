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

function findPostgresContainer() {
  const out = execSync('docker ps --format "{{.Names}}"', { encoding: 'utf8' });
  const name = out.split(/\r?\n/).map((s) => s.trim()).find((s) => s.includes('postgres'));
  if (!name) throw new Error('No running postgres docker container found');
  return name;
}

function execAdminSQL(container, sql) {
  execFileSync('docker', [
    'exec', '-i', container,
    'sh', '-c', 'psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d postgres',
  ], {
    input: sql,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function buildCIDSN(env) {
  const raw = env.DATABASE_DSN || 'postgres://postgres:postgres@127.0.0.1:5432/inklore?sslmode=disable';
  const u = new URL(raw);
  u.hostname = '127.0.0.1';
  u.pathname = '/inklore_ci';
  if (!u.searchParams.has('sslmode')) {
    u.searchParams.set('sslmode', 'disable');
  }
  return u.toString();
}

function runGo(label, args, extraEnv) {
  console.log(`[PG CI] Running ${label}: go ${args.join(' ')}`);
  execFileSync('go', args, {
    stdio: 'inherit',
    env: extraEnv,
  });
  console.log(`[PG CI] PASS: ${label}`);
}

async function main() {
  const env = loadDotEnv();
  const container = findPostgresContainer();
  const ciDSN = buildCIDSN(env);
  const redisAddr = env.REDIS_ADDR || '127.0.0.1:6379';

  const baseTestEnv = {
    ...env,
    DATABASE_DSN: ciDSN,
    REDIS_ADDR: redisAddr,
  };

  try {
    console.log('[PG CI] Recreating ephemeral database inklore_ci...');
    execAdminSQL(container, `
      SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'inklore_ci' AND pid <> pg_backend_pid();
      DROP DATABASE IF EXISTS inklore_ci;
      CREATE DATABASE inklore_ci;
    `);

    runGo('Database migrate', ['run', './cmd/migrate'], baseTestEnv);

    runGo('OpsMCP protocol & router tests', ['test', '-v', './internal/opsmcp/...'], baseTestEnv);

    runGo('Mail package unit & TLS PG+Redis SMTP tests', [
      'test', '-v', './internal/platform/mail/...',
    ], { ...baseTestEnv, MAIL_AUTH_PG_TEST: '1' });

    runGo('Mail & Auth PostgreSQL + TLS SMTP tests', [
      'test', '-v', './internal/app', '-run', 'TestMailAuth',
    ], { ...baseTestEnv, MAIL_AUTH_PG_TEST: '1' });

    runGo('Agent Question PostgreSQL integration tests', [
      'test', '-v', './internal/app', '-run', 'TestAgentQuestion',
    ], { ...baseTestEnv, AGENT_QUESTION_PG_TEST: '1' });

    runGo('Compliance Rewrite, Agent Usage & LLM Secrets PG integration tests', [
      'test', '-v', './internal/app', '-run', 'TestComplianceRewrite|TestAgentUsage|TestLLMSecrets',
    ], { ...baseTestEnv, AGENT_QUESTION_PG_TEST: '1' });

    runGo('LLM Gateway Postgres + Redis integration suite', [
      'test', '-v', './internal/llm/infrastructure/...',
    ], { ...baseTestEnv, INKLORE_GATEWAY_INTEGRATION: '1' });

    console.log('[PG CI] ALL PostgreSQL & Redis integration suites PASSED');
  } finally {
    try {
      execAdminSQL(container, `
        SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'inklore_ci' AND pid <> pg_backend_pid();
        DROP DATABASE IF EXISTS inklore_ci;
      `);
      console.log('[PG CI] Dropped ephemeral database inklore_ci');
    } catch (e) {
      console.warn('[PG CI] Cleanup warning dropping inklore_ci:', e.message);
    }
  }
}

main().catch((err) => {
  console.error('[PG CI] FAILED:', err);
  process.exit(1);
});
