// 错误目录与实现须一致，数据库演进由真实迁移验收证明。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const read=name=>fs.readFileSync(path.join(root,name),'utf8');
const catalog=JSON.parse(read('docs/system-design/api/error-catalog.json'));
const source=new Map();
for(const files of Object.values(catalog.domains))for(const file of files)for(const error of JSON.parse(read('docs/system-design/api/'+file)).errors)source.set(error.code,error.http_status);
const generated=new Map([...read('internal/platform/errors/catalog.go').matchAll(/"([a-z_]+\.[a-z0-9_]+)":\s*(\d+),/g)].map(match=>[match[1],Number(match[2])]));
if(source.size!==generated.size||[...source].some(([code,status])=>generated.get(code)!==status))throw Error('Error catalog implementation drift');

const extractI18nErrorKeys = (relPath) => {
  const text = read(relPath);
  return [...text.matchAll(/"(errors\.[a-z0-9_.]+)"\s*:/g)].map((m) => m[1]);
};
const splitZhEnFile = (relPath, zhExportName, enExportName) => {
  const text = read(relPath);
  const zhIdx = text.indexOf(zhExportName);
  const enIdx = text.indexOf(enExportName);
  if (zhIdx < 0 || enIdx < 0) throw Error(`Missing expected exports in ${relPath}`);
  const zhSlice = zhIdx < enIdx ? text.slice(zhIdx, enIdx) : text.slice(zhIdx);
  const enSlice = enIdx < zhIdx ? text.slice(enIdx, zhIdx) : text.slice(enIdx);
  return {
    zh: [...zhSlice.matchAll(/"(errors\.[a-z0-9_.]+)"\s*:/g)].map((m) => m[1]),
    en: [...enSlice.matchAll(/"(errors\.[a-z0-9_.]+)"\s*:/g)].map((m) => m[1]),
  };
};

const authI18n = splitZhEnFile('frontend/packages/i18n/src/locales/auth.ts', 'export const authZhCN', 'export const authEnUS');
const errorsI18n = splitZhEnFile('frontend/packages/i18n/src/locales/errors.ts', 'export const errorsZhCN', 'export const errorsEnUS');
const zhErrorKeys = new Set([
  ...extractI18nErrorKeys('frontend/packages/i18n/src/locales/core-zh-CN.ts'),
  ...extractI18nErrorKeys('frontend/packages/i18n/src/locales/zh-CN.ts'),
  ...authI18n.zh,
  ...errorsI18n.zh,
]);
const enErrorKeys = new Set([
  ...extractI18nErrorKeys('frontend/packages/i18n/src/locales/core-en-US.ts'),
  ...extractI18nErrorKeys('frontend/packages/i18n/src/locales/en-US.ts'),
  ...authI18n.en,
  ...errorsI18n.en,
]);
const missingZh = [...source.keys()].filter((code) => !zhErrorKeys.has(`errors.${code}`));
const missingEn = [...source.keys()].filter((code) => !enErrorKeys.has(`errors.${code}`));
if (missingZh.length > 0 || missingEn.length > 0) {
  throw Error(`Missing error i18n keys — zh-CN: [${missingZh.join(', ')}], en-US: [${missingEn.join(', ')}]`);
}
console.log('Platform contract check passed: '+source.size+' registered error mappings and i18n keys.');
