#!/usr/bin/env node
// tools/build-index.mjs —— 扫描 scripts/*.user.js 与 rules/*.source.json，生成 sources.index.json
//
// 用法：
//   node tools/build-index.mjs          生成并覆盖 sources.index.json
//   node tools/build-index.mjs --check  只校验索引是否为最新（过期则退出码 1，不写文件）
//
// 校验口径与桌面端一致：
//   - id：小写字母或数字开头，只含小写字母、数字和 . _ -，最长 64（is_valid_source_id）
//   - version：字母或数字开头，最长 80，只含字母、数字和 . _ - +，不能以点结尾，不能是 Windows 保留名
//   - 脚本必须有 @sourceType scraper、@apiVersion 1、@entry
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const args = process.argv.slice(2);
const CHECK = args.includes('--check');
const ROOT = path.resolve(args.find((a) => !a.startsWith('--')) ?? '.');
const OUT = path.join(ROOT, 'sources.index.json');
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const RESERVED_NAME_RE = /^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(\.|$)/i;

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

function headerMeta(text, file) {
  const block = text.match(/\/\/\s*==UserScript==([\s\S]*?)\/\/\s*==\/UserScript==/);
  if (!block) throw new Error(`${file}: 缺少 ==UserScript== 头`);
  const meta = {};
  for (const line of block[1].split(/\r?\n/)) {
    const m = line.match(/^\s*\/\/\s*@(\S+)\s*(.*)$/);
    if (m && m[2].trim() !== '') (meta[m[1]] ??= []).push(m[2].trim());
  }
  return (key) => meta[key]?.[0];
}

function parseUserScript(text, file, rel, hash) {
  const pick = headerMeta(text, file);
  const id = pick('id');
  const name = pick('name');
  const version = pick('version');
  if (!id) throw new Error(`${file}: 缺少 @id（必须显式声明，发布后不要再改）`);
  if (!name) throw new Error(`${file}: 缺少 @name`);
  if (!version) throw new Error(`${file}: 缺少 @version`);
  checkId(id, file);
  checkVersion(version, file);
  if (pick('sourceType') !== 'scraper') throw new Error(`${file}: @sourceType 必须为 scraper`);
  if (pick('apiVersion') !== '1') throw new Error(`${file}: @apiVersion 必须为 1`);
  if (!pick('entry')) throw new Error(`${file}: 缺少 @entry`);
  const entry = { id, kind: 'script', version, name };
  const description = pick('description');
  if (description) entry.description = description;
  entry.path = rel;
  entry.sha256 = hash;
  return entry;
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
  for (const key of ['id', 'name', 'version']) {
    if (!doc[key]) throw new Error(`${file}: 缺少字段 ${key}`);
  }
  checkId(doc.id, file);
  checkVersion(doc.version, file);
  const entry = { id: doc.id, kind: 'rule', version: doc.version, name: String(doc.name) };
  if (typeof doc.description === 'string' && doc.description.trim() !== '') {
    entry.description = doc.description.trim();
  }
  entry.path = rel;
  entry.sha256 = hash;
  return entry;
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