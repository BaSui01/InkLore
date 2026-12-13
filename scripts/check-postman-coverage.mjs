#!/usr/bin/env node
/**
 * Computes endpoint coverage of the automated Postman suite (and optional extra routes)
 * against the full 303-route reference collection, prints a per-domain report,
 * checks for phantom routes, and enforces an optional `--min-coverage <pct>` gate.
 */

import fs from 'node:fs';
import path from 'node:path';

const REPO_ROOT = process.cwd();
const REF_PATH = path.join(REPO_ROOT, 'postman', 'collections', 'InkLore Backend API.postman_collection.json');
const AUTO_PATH = path.join(REPO_ROOT, 'postman', 'collections', 'InkLore API Automation Suite.postman_collection.json');

// Endpoints exercised outside Postman CLI by scripts/verify-llm-stub-flow.mjs and scripts/verify-api-protocols-and-perf.mjs
const COMPANION_SCRIPT_ROUTES = [
  'GET /v1/platform/events',
  'POST /v1/llm/upstream-models',
  'POST /v1/llm/channels/test',
  'POST /v1/llm/providers',
  'DELETE /v1/llm/providers/:id',
  'POST /v1/llm/models',
  'DELETE /v1/llm/models/:id',
  'POST /v1/llm/channels',
  'DELETE /v1/llm/channels/:id',
];

// Additional live-LLM endpoints exercised by opt-in scripts/verify-live-llm-e2e.mjs
const LIVE_LLM_SCRIPT_ROUTES = [
  'POST /v1/agents/runs',
  'GET /v1/agents/runs/:id',
  'POST /v1/agents/runs/:id/cancel',
  'GET /v1/agents/runs/:id/events',
  'GET /v1/agents/runs/:id/artifacts',
  'GET /v1/agents/artifacts/:id',
  'GET /v1/agents/audit/runs/:id',
  'GET /v1/agents/audit/runs/:id/detail',
  'POST /v1/agents/audit/runs/:id/force-cancel',
  'POST /v1/inspiration/analyses',
  'GET /v1/inspiration/analyses/:id',
  'GET /v1/inspiration/analyses/:id/report',
  'POST /v1/compliance/reports',
];

// Declarations present in OpenAPI spec/generated stubs but intentionally not mounted in runtime router.
const UNMOUNTED_OPENAPI_ROUTES = new Set([
  'POST /v1/agents/diagnostics',
  'GET /v1/agents/diagnostics/:id',
]);

function parseArgs(argv) {
  let minCoverage = 100;
  let includeCompanion = true;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--min-coverage' && argv[i + 1]) {
      minCoverage = Number(argv[i + 1]);
      i += 1;
    } else if (argv[i] === '--postman-only') {
      includeCompanion = false;
    }
  }
  return { minCoverage, includeCompanion };
}

function normalizePath(rawPath) {
  return rawPath
    .replace(/^\{\{base_url\}\}/, '')
    .split('?')[0]
    .replace(/\{\{[^}]+\}\}/g, ':id')
    .replace(/\/:[a-zA-Z0-9_]+/g, '/:id')
    .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '/:id')
    .replace(/\/parts\/\d+/g, '/parts/:id');
}

function flatten(items, out = []) {
  for (const it of items || []) {
    if (it.item) {
      flatten(it.item, out);
    } else if (it.request) {
      const method = it.request.method.toUpperCase();
      const raw = (it.request.url?.raw || '').replace(/^\{\{base_url\}\}/, '').split('?')[0];
      out.push({ method, raw, norm: normalizePath(raw), name: it.name });
    }
  }
  return out;
}

function main() {
  const { minCoverage, includeCompanion } = parseArgs(process.argv.slice(2));
  const ref = JSON.parse(fs.readFileSync(REF_PATH, 'utf8'));
  const auto = JSON.parse(fs.readFileSync(AUTO_PATH, 'utf8'));

  const refOps = flatten(ref.item);
  const autoOps = flatten(auto.item);

  const refSet = new Set(refOps.map((x) => `${x.method} ${x.norm}`));
  const coveredSet = new Set(autoOps.map((x) => `${x.method} ${x.norm}`));
  if (includeCompanion) {
    for (const r of COMPANION_SCRIPT_ROUTES) {
      coveredSet.add(r);
    }
  }

  // Known intentional negative probes (404/405) not expected in mounted reference routes
  const intentionalNegativeRoutes = new Set([
    'GET /v1/nonexistent-postman-probe',
    'DELETE /healthz',
    'GET /v1/content/novels/not-a-valid-uuid',
  ]);

  const phantom = [];
  for (const op of autoOps) {
    const key = `${op.method} ${op.norm}`;
    if (!refSet.has(key) && !intentionalNegativeRoutes.has(key)) {
      phantom.push(`${op.name}: ${op.method} ${op.raw}`);
    }
  }

  const byDomain = new Map();
  let mountedTotal = 0;
  let mountedCovered = 0;
  let totalRefCovered = 0;
  for (const op of refOps) {
    const key = `${op.method} ${op.norm}`;
    const parts = op.raw.split('/').filter(Boolean);
    const domain = parts[0] === 'v1' ? (parts[1] || 'root') : 'health';
    if (!byDomain.has(domain)) byDomain.set(domain, { total: 0, covered: 0, refTotal: 0, refCovered: 0 });
    const entry = byDomain.get(domain);
    const isCovered = coveredSet.has(key);
    entry.refTotal += 1;
    if (isCovered) {
      entry.refCovered += 1;
      totalRefCovered += 1;
    }
    if (!UNMOUNTED_OPENAPI_ROUTES.has(key)) {
      mountedTotal += 1;
      entry.total += 1;
      if (isCovered) {
        entry.covered += 1;
        mountedCovered += 1;
      }
    }
  }

  const pct = Number(((mountedCovered / mountedTotal) * 100).toFixed(1));
  const refPct = Number(((totalRefCovered / refOps.length) * 100).toFixed(1));
  console.log(`[Coverage] Mounted runtime route coverage: ${mountedCovered} / ${mountedTotal} (${pct}%)${includeCompanion ? ' [Postman + companion scripts]' : ' [Postman only]'}`);
  for (const [domain, stats] of [...byDomain.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const dPct = stats.total > 0 ? ((stats.covered / stats.total) * 100).toFixed(1) : '100.0';
    const note = stats.refTotal > stats.total ? ` (+${stats.refTotal - stats.total} unmounted OpenAPI drift probes: ${stats.refCovered}/${stats.refTotal})` : '';
    console.log(`  - ${domain.padEnd(13)} ${String(stats.covered).padStart(3)} / ${String(stats.total).padEnd(3)} (${dPct}%)${note}`);
  }
  console.log(`[Coverage] Full OpenAPI reference coverage (incl. ${UNMOUNTED_OPENAPI_ROUTES.size} unmounted diagnostics drift probes): ${totalRefCovered} / ${refOps.length} (${refPct}%)`);
  console.log(`[Coverage] Unmounted OpenAPI-only routes covered via 404 drift probes: ${[...UNMOUNTED_OPENAPI_ROUTES].join(', ')}`);

  if (includeCompanion) {
    const withLiveSet = new Set([...coveredSet, ...LIVE_LLM_SCRIPT_ROUTES]);
    let liveTotal = 0;
    for (const op of refOps) {
      if (withLiveSet.has(`${op.method} ${op.norm}`)) liveTotal += 1;
    }
    const livePct = Number(((liveTotal / refOps.length) * 100).toFixed(1));
    console.log(`[Coverage] Total unique route coverage (+ opt-in live-LLM E2E): ${liveTotal} / ${refOps.length} (${livePct}%)`);
  }

  if (phantom.length > 0) {
    console.error('[Coverage] ERROR: Phantom routes found in automation suite:', phantom);
    process.exit(1);
  }

  if (pct < minCoverage) {
    console.error(`[Coverage] FAILED: coverage ${pct}% is below minimum gate ${minCoverage}%`);
    process.exit(1);
  }
  console.log(`[Coverage] PASS: coverage ${pct}% >= gate ${minCoverage}%, zero phantom routes.`);
}

main();
