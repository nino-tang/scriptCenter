#!/usr/bin/env node
// tools/build-index.mjs —— 扫描 scripts/*.user.js 与 rules/*.source.json，生成 sources.index.json
//
// 用法：
//   node tools/build-index.mjs          生成并覆盖 sources.index.json
//   node tools/build-index.mjs --check  只校验索引是否为最新（过期则退出码 1，不写文件）
//
// 校验口径与 mediaStudio「导入向导」一致（桌面端 parse_external / RuleDoc::parse / descriptor_for）：
//   三类源  kind = script（*.user.js 爬虫脚本）| html | api（*.source.json 规则，type 字段）
//   id      is_valid_source_id：小写字母或数字开头，只含小写字母、数字和 . _ -，最长 64
//   version validate_component：字母或数字开头，最长 80，只含字母、数字和 . _ - +，不能以点结尾，
//           不能是 Windows 保留名（CON/PRN/AUX/NUL/COM0-9/LPT0-9）
//   脚本    ==UserScript== 头；@name、@version、@id 必填；@sourceType scraper、@apiVersion 1、@entry 缺一不可；
//           @permission 只能是 http/log/cache；@mode ∈ primary|fill|image|fallback|manual；
//           @priority 为 i32、@interval 为无符号整数
//   规则    JSON 对象；schemaVersion = 1；type ∈ html|api；id / name / version 必填
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const CHECK = args.includes('--check');
// 默认仓库根 = 本脚本所在目录的上一级（从任意工作目录调用都指向 scriptCenter 本身）
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(args.find((a) => !a.startsWith('--')) ?? path.join(HERE, '..'));
const OUT = path.join(ROOT, 'sources.index.json');
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const RESERVED_NAME_RE = /^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(\.|$)/i;
const PERMISSIONS = new Set(['http', 'log', 'cache']);
const MODES = new Set(['primary', 'fill', 'image', 'fallback', 'manual']);
const RULE_KINDS = new Set(['html', 'api']);

function checkId(id, file) {
  if (typeof id !== 'string' || !ID_RE.test(id)) {
    throw new Error(`${file}: id "${id}" 不合法（小写字母或数字开头，只许小写字母、数字和 . _ -，最长 64）`);
  }
}

function checkVersion(version, file) {
  const ok =
    typeof version === 'string' &&
    version.length > 0 &&
    version.length <= 80 &&
    !version.endsWith('.') &&
    !RESERVED_NAME_RE.test(version) &&
    /^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(version);
  if (!ok) {
    throw new Error(`${file}: version "${version}" 不合法`);
  }
}

async function walk(dir, out = []) {
  let entries = [];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, out);
    else out.push(full);
  }
  return out;
}

// 与 media_scripts::registry::parse_manifest 同一套取键规则：块内 // @key value，同名键只认第一个
function headerMeta(text, file) {
  const lines = text.split(/\r?\n/);
  let inBlock = false;
  let sawHeader = false;
  const values = new Map();
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith('//')) continue;
    const comment = line.slice(2).trim();
    if (comment === '==UserScript==') {
      inBlock = true;
      sawHeader = true;
      continue;
    }
    if (comment === '==/UserScript==') {
      inBlock = false;
      continue;
    }
    if (!inBlock || comment[0] !== '@') continue;
    const rest = comment.slice(1);
    const m = rest.match(/^(\S+)(?:\s+([\s\S]*))?$/);
    if (!m) continue;
    const key = m[1];
    const value = (m[2] ?? '').trim();
    if (!values.has(key)) values.set(key, []);
    values.get(key).push(value);
  }
  if (!sawHeader) throw new Error(`${file}: 缺少 ==UserScript== / ==/UserScript== 头`);
  return {
    first: (key) => {
      const list = values.get(key) ?? [];
      return list.find((v) => v !== '');
    },
    all: (key) => values.get(key) ?? [],
  };
}

function parseUserScript(text, file, rel, hash) {
  const meta = headerMeta(text, file);

  const name = meta.first('name');
  if (!name) throw new Error(`${file}: 缺少 @name`);
  const version = meta.first('version');
  if (!version) throw new Error(`${file}: 缺少 @version（索引需要显式版本号）`);
  const id = meta.first('id');
  if (!id) throw new Error(`${file}: 缺少 @id（必须显式声明，发布后不要再改）`);
  checkId(id, file);
  checkVersion(version, file);

  const sourceType = meta.first('sourceType') ?? meta.first('source_type');
  if ((sourceType ?? '').toLowerCase() !== 'scraper') {
    throw new Error(`${file}: @sourceType 必须为 scraper（否则不能注册为刮削源）`);
  }
  const apiVersion = meta.first('apiVersion') ?? meta.first('api_version');
  if (apiVersion !== '1') {
    throw new Error(`${file}: @apiVersion 必须为 1（当前只支持协议版本 1）`);
  }
  const entry = meta.first('entry');
  if (!entry) throw new Error(`${file}: 缺少 @entry（例如 fetchMovie）`);

  for (const raw of meta.all('permission')) {
    if (raw === '') throw new Error(`${file}: @permission 含空值`);
    for (const part of raw.split(',')) {
      const permission = part.trim();
      if (!permission) throw new Error(`${file}: @permission 含空项`);
      if (!PERMISSIONS.has(permission)) {
        throw new Error(`${file}: 不认识的 @permission "${permission}"（仅允许 http / log / cache）`);
      }
    }
  }
  const mode = meta.first('mode');
  if (mode !== undefined && !MODES.has(mode.toLowerCase())) {
    throw new Error(`${file}: 不认识的 @mode "${mode}"（仅允许 primary / fill / image / fallback / manual）`);
  }
  const priority = meta.first('priority');
  if (priority !== undefined) {
    const n = Number(priority);
    if (!/^-?\d+$/.test(priority) || !Number.isInteger(n) || n < -2147483648 || n > 2147483647) {
      throw new Error(`${file}: @priority 必须是 32 位整数，当前 "${priority}"`);
    }
  }
  const interval = meta.first('interval');
  if (interval !== undefined && !/^\d+$/.test(interval)) {
    throw new Error(`${file}: @interval 必须是非负整数（毫秒），当前 "${interval}"`);
  }

  const out = { id, kind: 'script', version, name };
  const description = meta.first('description');
  if (description) out.description = description;
  out.path = rel;
  out.sha256 = hash;
  return out;
}

function parseRule(text, file, rel, hash) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (error) {
    throw new Error(`${file}: JSON 解析失败：${error.message}`);
  }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error(`${file}: 规则文件顶层必须是 JSON 对象`);
  }
  if (doc.schemaVersion !== 1) throw new Error(`${file}: schemaVersion 必须为 1`);
  if (!RULE_KINDS.has(doc.type)) {
    throw new Error(`${file}: type 必须是 "html" 或 "api"（规则源只有这两种形态）`);
  }
  for (const key of ['id', 'name', 'version']) {
    if (typeof doc[key] !== 'string' || doc[key].trim() === '') {
      throw new Error(`${file}: 缺少字段 ${key}`);
    }
  }
  checkId(doc.id, file);
  checkVersion(doc.version, file);

  const out = { id: doc.id, kind: doc.type, version: doc.version, name: doc.name };
  if (typeof doc.description === 'string' && doc.description.trim() !== '') {
    out.description = doc.description.trim();
  }
  out.path = rel;
  out.sha256 = hash;
  return out;
}

const targets = [
  { dir: path.join(ROOT, 'scripts'), match: (rel) => rel.endsWith('.user.js'), parse: parseUserScript },
  { dir: path.join(ROOT, 'rules'), match: (rel) => rel.endsWith('.source.json'), parse: parseRule },
];

const entries = [];
for (const target of targets) {
  const files = (await walk(target.dir)).sort();
  for (const full of files) {
    const rel = path.relative(ROOT, full).split(path.sep).join('/');
    if (!target.match(rel)) continue;
    const buf = await readFile(full);
    entries.push(target.parse(buf.toString('utf8'), rel, rel, sha256(buf)));
  }
}

const seen = new Set();
for (const entry of entries) {
  if (seen.has(entry.id)) throw new Error(`id 重复：${entry.id}`);
  seen.add(entry.id);
}
entries.sort((a, b) => a.id.localeCompare(b.id));

const doc = { schemaVersion: 1, generatedAt: new Date().toISOString(), sources: entries };
const text = JSON.stringify(doc, null, 2) + '\n';

if (CHECK) {
  let current = '';
  try {
    current = await readFile(OUT, 'utf8');
  } catch {
    // 索引不存在按过期处理
  }
  const normalize = (s) => {
    try {
      const parsed = JSON.parse(s);
      parsed.generatedAt = '';
      return JSON.stringify(parsed);
    } catch {
      return s;
    }
  };
  if (normalize(current) !== normalize(text)) {
    console.error(`${OUT} 不是最新：请运行 node tools/build-index.mjs 后提交`);
    process.exit(1);
  }
  console.log(`${OUT} 已是最新（${entries.length} 个源）`);
} else {
  await writeFile(OUT, text, 'utf8');
  console.log(`wrote ${OUT}: ${entries.length} 个源`);
}