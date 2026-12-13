#!/usr/bin/env node
/**
 * Deterministically generates the complete Postman Collection v2.1 JSON
 * at `postman/collections/InkLore Backend API.postman_collection.json`
 * from `docs/system-design/api/openapi.json` plus mounted Go runtime routes.
 *
 * Zero external dependencies. Re-run safely whenever backend contracts change:
 *   node scripts/generate-postman-collection.mjs
 */

import fs from 'node:fs';
import path from 'node:path';

const REPO_ROOT = process.cwd();
const API_DIR = path.join(REPO_ROOT, 'docs', 'system-design', 'api');
const OPENAPI_PATH = path.join(API_DIR, 'openapi.json');
const OUTPUT_FILE = path.join(REPO_ROOT, 'postman', 'collections', 'InkLore Backend API.postman_collection.json');

const jsonCache = new Map();
function readJson(filePath) {
  const abs = path.resolve(filePath);
  if (!jsonCache.has(abs)) {
    jsonCache.set(abs, JSON.parse(fs.readFileSync(abs, 'utf8')));
  }
  return jsonCache.get(abs);
}

function resolveRef(baseFile, ref) {
  const hashIdx = ref.indexOf('#');
  const filePart = hashIdx >= 0 ? ref.slice(0, hashIdx) : ref;
  const pointer = hashIdx >= 0 ? ref.slice(hashIdx + 1) : '';
  const targetFile = filePart ? path.resolve(path.dirname(baseFile), filePart) : baseFile;
  const doc = readJson(targetFile);
  if (!pointer) return { doc, file: targetFile };
  const parts = pointer
    .replace(/^\//, '')
    .split('/')
    .map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
  let cur = doc;
  for (const part of parts) {
    cur = cur && cur[part];
  }
  return { doc: cur, file: targetFile };
}

function deref(node, file, seen = new Set()) {
  if (!node || typeof node !== 'object') return node;
  if (node.$ref) {
    const key = `${file}::${node.$ref}`;
    if (seen.has(key)) return {};
    const nextSeen = new Set(seen);
    nextSeen.add(key);
    const resolved = resolveRef(file, node.$ref);
    const merged = { ...deref(resolved.doc, resolved.file, nextSeen) };
    for (const [k, v] of Object.entries(node)) {
      if (k !== '$ref') merged[k] = deref(v, resolved.file, nextSeen);
    }
    return merged;
  }
  if (Array.isArray(node)) {
    return node.map((item) => deref(item, file, seen));
  }
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    out[k] = deref(v, file, seen);
  }
  return out;
}

function sampleFromSchema(schema, nameHint = '', depth = 0) {
  if (!schema || typeof schema !== 'object' || depth > 5) return {};
  if (schema.const !== undefined) return schema.const;
  if (schema.default !== undefined) return schema.default;
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0];
  if (Array.isArray(schema.allOf) && schema.allOf.length > 0) {
    const combined = {};
    for (const sub of schema.allOf) {
      const val = sampleFromSchema(sub, nameHint, depth + 1);
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        Object.assign(combined, val);
      }
    }
    return combined;
  }
  const branch = schema.oneOf || schema.anyOf;
  if (Array.isArray(branch) && branch.length > 0) {
    const nonNull = branch.find((b) => b && b.type !== 'null') || branch[0];
    return sampleFromSchema(nonNull, nameHint, depth + 1);
  }

  const primaryType = Array.isArray(schema.type)
    ? schema.type.find((t) => t !== 'null') || 'string'
    : schema.type;

  switch (primaryType) {
    case 'boolean':
      return true;
    case 'integer':
    case 'number':
      return typeof schema.minimum === 'number' ? schema.minimum : 1;
    case 'array': {
      const minItems = typeof schema.minItems === 'number' ? schema.minItems : 0;
      if (minItems === 0) return [];
      const items = [];
      for (let i = 0; i < minItems; i++) {
        items.push(sampleFromSchema(schema.items || {}, nameHint, depth + 1));
      }
      return items;
    }
    case 'object': {
      const out = {};
      const props = schema.properties || {};
      const required = new Set(schema.required || []);
      for (const [propName, propSchema] of Object.entries(props)) {
        if (required.has(propName) || Object.keys(props).length <= 6) {
          out[propName] = sampleFromSchema(propSchema, propName, depth + 1);
        }
      }
      return out;
    }
    case 'string':
    default: {
      if (schema.format === 'uuid') return '00000000-0000-4000-8000-000000000001';
      if (schema.format === 'date-time') return '2026-12-01T00:00:00Z';
      if (schema.format === 'date') return '2026-12-31';
      if (schema.format === 'email') return 'author@inklore.local';
      if (schema.format === 'uri' || nameHint.includes('url')) return 'https://example.com';
      if (nameHint.includes('sha256') || nameHint.includes('hash')) return '0'.repeat(64);
      if (nameHint.includes('novel_id')) return '{{novel_id}}';
      if (nameHint.includes('volume_id')) return '{{volume_id}}';
      if (nameHint.includes('chapter_id')) return '{{chapter_id}}';
      if (nameHint.includes('node_id')) return '{{outline_node_id}}';
      if (nameHint.includes('email')) return 'author@inklore.local';
      if (nameHint.includes('password')) return 'ExamplePass!123';
      const minLen = typeof schema.minLength === 'number' ? schema.minLength : 0;
      if (minLen <= 0 && !schema.minLength) return 'example';
      const base = `sample_${nameHint || 'value'}`;
      return base.length >= minLen ? base : base.padEnd(minLen, '_');
    }
  }
}

function normalizePath(openApiPath) {
  return openApiPath.replace(/\{([^}]+)\}/g, ':$1');
}

function domainFolderFor(routePath, tags = []) {
  if (routePath === '/healthz' || routePath === '/readyz') return '00-Health';
  if (routePath.startsWith('/v1/auth/')) return '01-Auth';
  if (routePath.startsWith('/v1/platform/')) return '02-Platform';
  if (routePath.startsWith('/v1/content/')) return '03-Content';
  if (routePath.startsWith('/v1/outline/')) return '04-Outline';
  if (routePath.startsWith('/v1/worldview/')) return '05-Worldview';
  if (routePath.startsWith('/v1/inspiration/')) return '06-Inspiration';
  if (routePath.startsWith('/v1/compliance/')) return '07-Compliance';
  if (routePath.startsWith('/v1/agents/')) return '08-Agent';
  if (routePath.startsWith('/v1/llm/')) return '09-LLM';
  const tag = (tags[0] || '').toLowerCase();
  const tagMap = {
    auth: '01-Auth',
    platform: '02-Platform',
    content: '03-Content',
    outline: '04-Outline',
    worldview: '05-Worldview',
    inspiration: '06-Inspiration',
    compliance: '07-Compliance',
    agents: '08-Agent',
    llm: '09-LLM',
  };
  return tagMap[tag] || '02-Platform';
}

const FOLDER_DESC = {
  '00-Health': 'Liveness and readiness probes',
  '01-Auth': 'Identity, captcha, login, registration, profile, and tokens',
  '02-Platform': 'Tenants, members, files, logs, mail, MCP settings & keys',
  '03-Content': 'Novels, volumes, chapters, versions, imports/exports, knowledge & media',
  '04-Outline': 'Outline nodes, beats, scenes, clues, and pacing',
  '05-Worldview': 'Characters, lore, relations, graph, and facts',
  '06-Inspiration': 'Assets, analyses, inspiration cards, adoptions, and styles',
  '07-Compliance': 'Rule sets, scans, compliance reports, reviews, and rewrites',
  '08-Agent': 'Novel guide, agent definitions, workflows, tools, MCP servers, search providers, runs, and approvals',
  '09-LLM': 'Providers, models, channels, keys, task policies, pricing, billing, wallets, routes, and images',
};

function defaultPathVarValue(key) {
  const map = {
    novel_id: '{{novel_id}}',
    volume_id: '{{volume_id}}',
    chapter_id: '{{chapter_id}}',
    node_id: '{{outline_node_id}}',
    beat_id: '{{beat_id}}',
    clue_id: '{{clue_id}}',
    character_id: '{{character_id}}',
    lore_id: '{{lore_id}}',
    fact_id: '{{fact_id}}',
    card_id: '{{card_id}}',
    doc_id: '{{knowledge_doc_id}}',
    part_number: '1',
  };
  return map[key] || '00000000-0000-4000-8000-000000000001';
}

function buildPostmanUrl(routePath, queryParams, pathVariables) {
  const enabledQueries = queryParams.filter((q) => !q.disabled);
  const qs = enabledQueries.length > 0
    ? '?' + enabledQueries.map((q) => `${q.key}=${q.value}`).join('&')
    : '';
  const urlObj = {
    raw: `{{base_url}}${routePath}${qs}`,
    host: ['{{base_url}}'],
    path: routePath.replace(/^\//, '').split('/').filter(Boolean),
  };
  if (queryParams.length > 0) {
    urlObj.query = queryParams.map((q) => ({
      key: q.key,
      value: q.value,
      ...(q.disabled ? { disabled: true } : {}),
      ...(q.description ? { description: q.description } : {}),
    }));
  }
  if (pathVariables.length > 0) {
    urlObj.variable = pathVariables.map((pv) => ({
      key: pv.key,
      value: pv.value,
    }));
  }
  return urlObj;
}

function buildPostmanItem(op) {
  const req = {
    method: op.method,
    header: op.headers.map((h) => ({ key: h.key, value: h.value, type: 'text' })),
    url: buildPostmanUrl(op.path, op.queryParams, op.pathVariables),
  };

  if (op.description) req.description = op.description;

  if (op.auth === 'noauth') {
    req.auth = { type: 'noauth' };
  } else if (op.auth === 'admin') {
    req.auth = {
      type: 'bearer',
      bearer: [{ key: 'token', value: '{{admin_token}}', type: 'string' }],
    };
  }

  if (op.body) {
    if (op.body.type === 'formdata') {
      req.body = {
        mode: 'formdata',
        formdata: op.body.content.map((entry) => ({
          key: entry.key,
          type: entry.type,
          ...(entry.type === 'file' ? { src: entry.src || '' } : { value: entry.value || '' }),
        })),
      };
    } else {
      req.body = {
        mode: 'raw',
        raw: op.body.content,
        options: { raw: { language: 'json' } },
      };
    }
  }

  return {
    name: op.displayName,
    request: req,
    response: [],
  };
}

function collectOperations() {
  const openapi = readJson(OPENAPI_PATH);
  const ops = [];
  const seenKeys = new Set();

  for (const [rawPath, pathEntry] of Object.entries(openapi.paths || {})) {
    const resolvedPath = pathEntry.$ref
      ? resolveRef(OPENAPI_PATH, pathEntry.$ref)
      : { doc: pathEntry, file: OPENAPI_PATH };
    const pathObj = resolvedPath.doc || {};
    const baseFile = resolvedPath.file;

    for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
      const op = pathObj[method];
      if (!op) continue;

      const normPath = normalizePath(rawPath);
      const upperMethod = method.toUpperCase();
      seenKeys.add(`${upperMethod} ${normPath}`);

      const folder = domainFolderFor(normPath, op.tags);
      const aud = op['x-permission']?.audience;
      const isPublic = aud === 'public' || (Array.isArray(op.security) && op.security.length === 0);
      const auth = isPublic ? 'noauth' : aud === 'admin' ? 'admin' : 'inherit';

      const headers = [];
      const queryParams = [];
      const pathVariables = [];
      const seenPV = new Set();

      for (const paramRaw of op.parameters || []) {
        const param = deref(paramRaw, baseFile);
        if (!param || !param.name) continue;
        if (param.in === 'header') {
          if (param.name.toLowerCase() === 'idempotency-key') {
            headers.push({ key: 'Idempotency-Key', value: '{{$guid}}' });
          } else {
            headers.push({ key: param.name, value: String(sampleFromSchema(param.schema, param.name)) });
          }
        } else if (param.in === 'query') {
          const val = param.name === 'expected_revision'
            ? '1'
            : String(sampleFromSchema(param.schema, param.name));
          queryParams.push({ key: param.name, value: val, disabled: !param.required });
        } else if (param.in === 'path') {
          if (!seenPV.has(param.name)) {
            seenPV.add(param.name);
            pathVariables.push({ key: param.name, value: defaultPathVarValue(param.name) });
          }
        }
      }

      for (const match of normPath.matchAll(/:([a-zA-Z0-9_]+)/g)) {
        if (!seenPV.has(match[1])) {
          seenPV.add(match[1]);
          pathVariables.push({ key: match[1], value: defaultPathVarValue(match[1]) });
        }
      }

      let body = null;
      const rb = op.requestBody ? deref(op.requestBody, baseFile) : null;
      if (rb && rb.content) {
        if (rb.content['application/json']?.schema) {
          headers.push({ key: 'Content-Type', value: 'application/json' });
          const bodySchema = deref(rb.content['application/json'].schema, baseFile);
          body = { type: 'json', content: JSON.stringify(sampleFromSchema(bodySchema), null, 2) };
        } else if (rb.content['multipart/form-data']) {
          body = { type: 'formdata', content: [{ key: 'file', type: 'file', src: '' }] };
        }
      }

      const displayName = op.operationId
        ? `${op.operationId} (${upperMethod} ${normPath})`
        : `${upperMethod} ${normPath}`;

      ops.push({
        folder,
        displayName,
        description: op.summary || '',
        method: upperMethod,
        path: normPath,
        auth,
        headers,
        queryParams,
        pathVariables,
        body,
      });
    }
  }

  const extraRoutes = [
    { folder: '00-Health', method: 'GET', path: '/healthz', name: 'healthz', auth: 'noauth' },
    { folder: '00-Health', method: 'GET', path: '/readyz', name: 'readyz', auth: 'noauth' },
    { folder: '01-Auth', method: 'GET', path: '/v1/auth/profile', name: 'authGetProfile', auth: 'inherit' },
    {
      folder: '01-Auth',
      method: 'PUT',
      path: '/v1/auth/profile',
      name: 'authUpdateProfile',
      auth: 'inherit',
      body: { display_name: 'Author', avatar_url: '', expected_revision: 1 },
    },
    { folder: '02-Platform', method: 'GET', path: '/v1/platform/logs/settings', name: 'platformGetLogSettings', auth: 'admin' },
    {
      folder: '02-Platform',
      method: 'PUT',
      path: '/v1/platform/logs/settings',
      name: 'platformUpdateLogSettings',
      auth: 'admin',
      body: { retention_days: 30, expected_revision: 1 },
    },
    {
      folder: '02-Platform',
      method: 'POST',
      path: '/v1/platform/logs/purge',
      name: 'platformPurgeLogs',
      auth: 'admin',
      body: { before_days: 90 },
    },
    { folder: '02-Platform', method: 'GET', path: '/v1/platform/mcp-settings', name: 'platformGetMCPSettings', auth: 'admin' },
    {
      folder: '02-Platform',
      method: 'PUT',
      path: '/v1/platform/mcp-settings',
      name: 'platformUpdateMCPSettings',
      auth: 'admin',
      body: { enabled: true, read_only: true, routing_headers: false, allowed_origins: [], expected_revision: 1 },
    },
    { folder: '02-Platform', method: 'GET', path: '/v1/platform/mcp-keys', name: 'platformListMCPKeys', auth: 'admin' },
    {
      folder: '02-Platform',
      method: 'POST',
      path: '/v1/platform/mcp-keys',
      name: 'platformCreateMCPKey',
      auth: 'admin',
      body: { name: 'ops-key', read_only: true, expires_in_days: 30 },
    },
    { folder: '02-Platform', method: 'DELETE', path: '/v1/platform/mcp-keys/:id', name: 'platformDeleteMCPKey', auth: 'admin', idempotent: true },
    {
      folder: '02-Platform',
      method: 'POST',
      path: '/v1/platform/files/uploads',
      name: 'platformInitiateMultipartUpload',
      auth: 'inherit',
      body: { filename: 'draft.txt', content_type: 'text/plain', size_bytes: 1024 },
    },
    { folder: '02-Platform', method: 'GET', path: '/v1/platform/files/uploads/:upload_id', name: 'platformGetMultipartUpload', auth: 'inherit' },
    { folder: '02-Platform', method: 'PUT', path: '/v1/platform/files/uploads/:upload_id/parts/:part_number', name: 'platformUploadPart', auth: 'inherit' },
    {
      folder: '02-Platform',
      method: 'POST',
      path: '/v1/platform/files/uploads/:upload_id/complete',
      name: 'platformCompleteMultipartUpload',
      auth: 'inherit',
      body: { sha256: '' },
    },
    { folder: '02-Platform', method: 'DELETE', path: '/v1/platform/files/uploads/:upload_id', name: 'platformAbortMultipartUpload', auth: 'inherit' },
    { folder: '02-Platform', method: 'DELETE', path: '/v1/platform/members/:member_id', name: 'platformDeleteMember', auth: 'admin' },
    { folder: '03-Content', method: 'GET', path: '/v1/content/novels/:novel_id/media', name: 'content_listNovelMedia', auth: 'inherit' },
    { folder: '03-Content', method: 'DELETE', path: '/v1/content/novels/:novel_id/media/:asset_id', name: 'content_deleteNovelMedia', auth: 'inherit' },
    { folder: '03-Content', method: 'GET', path: '/v1/content/novels/:novel_id/knowledge', name: 'content_listNovelKnowledge', auth: 'inherit' },
    {
      folder: '03-Content',
      method: 'POST',
      path: '/v1/content/novels/:novel_id/knowledge',
      name: 'content_createNovelKnowledge',
      auth: 'inherit',
      body: { category: 'world_doc', title: 'Setting Note', content: 'Lore details', source_url: '', tags: ['setting'], pinned: false },
    },
    { folder: '03-Content', method: 'GET', path: '/v1/content/knowledge', name: 'content_listGlobalKnowledge', auth: 'inherit' },
    {
      folder: '03-Content',
      method: 'POST',
      path: '/v1/content/knowledge',
      name: 'content_createGlobalKnowledge',
      auth: 'inherit',
      body: { category: 'research', title: 'Writing Guide', content: 'Notes', source_url: '', tags: [], pinned: false },
    },
    { folder: '03-Content', method: 'GET', path: '/v1/content/knowledge/:doc_id', name: 'content_getKnowledgeDoc', auth: 'inherit' },
    {
      folder: '03-Content',
      method: 'PUT',
      path: '/v1/content/knowledge/:doc_id',
      name: 'content_updateKnowledgeDoc',
      auth: 'inherit',
      body: { expected_revision: 1, category: 'world_doc', title: 'Updated Note', content: 'Updated details', source_url: '', tags: ['setting'], pinned: true },
    },
    {
      folder: '03-Content',
      method: 'DELETE',
      path: '/v1/content/knowledge/:doc_id',
      name: 'content_deleteKnowledgeDoc',
      auth: 'inherit',
      queryParams: [{ key: 'expected_revision', value: '1', disabled: false }],
    },
    {
      folder: '03-Content',
      method: 'POST',
      path: '/v1/content/knowledge/search',
      name: 'content_searchKnowledge',
      auth: 'inherit',
      body: { novel_id: null, query: 'Setting', category: '', pinned_only: false, limit: 10 },
    },
    { folder: '08-Agent', method: 'GET', path: '/v1/agents/search-providers', name: 'agents_listSearchProviders', auth: 'admin' },
    {
      folder: '08-Agent',
      method: 'POST',
      path: '/v1/agents/search-providers',
      name: 'agents_createSearchProvider',
      auth: 'admin',
      idempotent: true,
      body: { name: 'tavily-default', engine: 'tavily', enabled: true },
    },
    {
      folder: '08-Agent',
      method: 'PUT',
      path: '/v1/agents/search-providers/:provider_id',
      name: 'agents_updateSearchProvider',
      auth: 'admin',
      idempotent: true,
      body: { enabled: true, expected_revision: 1 },
    },
    { folder: '08-Agent', method: 'DELETE', path: '/v1/agents/search-providers/:provider_id', name: 'agents_deleteSearchProvider', auth: 'admin', idempotent: true },
    {
      folder: '08-Agent',
      method: 'POST',
      path: '/v1/agents/search-providers/test',
      name: 'agents_testSearchProvider',
      auth: 'admin',
      body: { engine: 'tavily', query: 'inklore test' },
    },
    { folder: '08-Agent', method: 'GET', path: '/v1/agents/preferences', name: 'agents_getPreferences', auth: 'inherit' },
    { folder: '08-Agent', method: 'PUT', path: '/v1/agents/preferences', name: 'agents_savePreferences', auth: 'inherit', body: {} },
    { folder: '08-Agent', method: 'POST', path: '/v1/agents/preferences/learn', name: 'agents_learnPreferences', auth: 'inherit', body: {} },
    { folder: '08-Agent', method: 'GET', path: '/v1/agents/audit/runs/:run_id/detail', name: 'agents_getAuditRunDetail', auth: 'admin' },
    { folder: '08-Agent', method: 'POST', path: '/v1/agents/audit/runs/:run_id/force-cancel', name: 'agents_forceCancelAuditRun', auth: 'admin', body: { reason: 'operator intervention' } },
    { folder: '09-LLM', method: 'GET', path: '/v1/llm/protocols', name: 'llm_listProtocols', auth: 'admin' },
    { folder: '09-LLM', method: 'POST', path: '/v1/llm/channels/test', name: 'llm_testChannel', auth: 'admin', body: { channel_id: '00000000-0000-4000-8000-000000000001' } },
    { folder: '09-LLM', method: 'POST', path: '/v1/llm/routes/simulate', name: 'llm_simulateRoute', auth: 'admin', body: { task_type: 'writing' } },
    { folder: '09-LLM', method: 'GET', path: '/v1/llm/routes/breakers', name: 'llm_listRouteBreakers', auth: 'admin' },
    { folder: '09-LLM', method: 'POST', path: '/v1/llm/images/generations', name: 'llm_generateImage', auth: 'inherit', idempotent: true, body: { prompt: 'Book cover concept' } },
  ];

  for (const extra of extraRoutes) {
    const key = `${extra.method} ${extra.path}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const headers = [];
    if (extra.idempotent) headers.push({ key: 'Idempotency-Key', value: '{{$guid}}' });
    let body = null;
    if (extra.body) {
      headers.push({ key: 'Content-Type', value: 'application/json' });
      body = { type: 'json', content: JSON.stringify(extra.body, null, 2) };
    }
    const queryParams = extra.queryParams || [];
    const pathVariables = [];
    const seenPV = new Set();
    for (const match of extra.path.matchAll(/:([a-zA-Z0-9_]+)/g)) {
      if (!seenPV.has(match[1])) {
        seenPV.add(match[1]);
        pathVariables.push({ key: match[1], value: defaultPathVarValue(match[1]) });
      }
    }

    ops.push({
      folder: extra.folder,
      displayName: `${extra.name} (${extra.method} ${extra.path})`,
      description: '',
      method: extra.method,
      path: extra.path,
      auth: extra.auth,
      headers,
      queryParams,
      pathVariables,
      body,
    });
  }

  return ops;
}

function buildCollection(ops) {
  const grouped = new Map();
  for (const op of ops) {
    if (!grouped.has(op.folder)) grouped.set(op.folder, []);
    grouped.get(op.folder).push(op);
  }

  const folders = [];
  let totalRequests = 0;
  for (const [folderName, folderOps] of [...grouped.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    folderOps.sort((a, b) => a.displayName.localeCompare(b.displayName));
    totalRequests += folderOps.length;
    folders.push({
      name: folderName,
      description: FOLDER_DESC[folderName] || '',
      item: folderOps.map(buildPostmanItem),
    });
  }

  const collection = {
    info: {
      _postman_id: 'b2c4e6f8-1a2b-4c3d-9e8f-112233445566',
      name: 'InkLore Backend API',
      description: 'Complete InkLore backend API reference collection generated from docs/system-design/api/openapi.json and mounted Go runtime routes.',
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    auth: {
      type: 'bearer',
      bearer: [{ key: 'token', value: '{{creator_token}}', type: 'string' }],
    },
    variable: [
      { key: 'base_url', value: 'http://127.0.0.1:29080', type: 'string' },
    ],
    item: folders,
  };

  fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true });
  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(collection, null, 2) + '\n', 'utf8');
  return { totalRequests, folderCount: folders.length };
}

const ops = collectOperations();
const stats = buildCollection(ops);
console.log(`Generated ${stats.totalRequests} requests across ${stats.folderCount} folders at ${path.relative(REPO_ROOT, OUTPUT_FILE)}`);
