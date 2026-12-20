#!/usr/bin/env node
/**
 * Open-Source MADR v4.0.0 Plain-Language ADR CLI (list | verify | new)
 * Zero external dependencies, UTF-8 without BOM.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ADR_DIR = path.resolve(__dirname, '..', 'docs', 'adr');

const ALLOWED_STATUS = new Set(['proposed', 'accepted', 'deprecated', 'superseded', 'rejected']);
const REQUIRED_SECTIONS = [
  '## 一句话结论',
  '## 背景与痛点',
  '## 最终决策',
  '## 为什么这么选',
  '## 舍弃了什么',
  '## 防回退红线',
];

export function parseAdrFile(filePath) {
  const rawBytes = fs.readFileSync(filePath);
  const hasBom = rawBytes.length >= 3 && rawBytes[0] === 0xef && rawBytes[1] === 0xbb && rawBytes[2] === 0xbf;
  const text = rawBytes.toString('utf8');
  const fmMatch = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  const meta = {};
  if (fmMatch) {
    for (const line of fmMatch[1].split(/\r?\n/)) {
      const idx = line.indexOf(':');
      if (idx > 0) {
        const k = line.slice(0, idx).trim();
        const v = line.slice(idx + 1).trim();
        meta[k] = v;
      }
    }
  }
  const titleMatch = text.match(/^#\s+(.+)$/m);
  return {
    fileName: path.basename(filePath),
    filePath,
    hasBom,
    hasFrontmatter: Boolean(fmMatch),
    status: meta.status || '',
    date: meta.date || '',
    decisionMakers: meta['decision-makers'] || '',
    title: titleMatch ? titleMatch[1].trim() : '',
    text,
  };
}

export function listAdrs(adrDir = DEFAULT_ADR_DIR) {
  if (!fs.existsSync(adrDir)) return [];
  return fs
    .readdirSync(adrDir)
    .filter((f) => /^\d{4}-[a-z0-9-]+\.md$/.test(f) && !f.startsWith('0000-'))
    .sort()
    .map((f) => parseAdrFile(path.join(adrDir, f)));
}

export function verifyAdrs(adrDir = DEFAULT_ADR_DIR) {
  const errors = [];
  const tplPath = path.join(adrDir, '0000-template.md');
  const readmePath = path.join(adrDir, 'README.md');
  if (!fs.existsSync(tplPath)) errors.push('Missing 0000-template.md');
  if (!fs.existsSync(readmePath)) errors.push('Missing docs/adr/README.md');
  const readmeText = fs.existsSync(readmePath) ? fs.readFileSync(readmePath, 'utf8') : '';

  const records = listAdrs(adrDir);
  if (records.length === 0) {
    errors.push('No numbered ADRs (0001-*.md) found in ' + adrDir);
  }

  records.forEach((rec, idx) => {
    const expectedPrefix = String(idx + 1).padStart(4, '0') + '-';
    if (!rec.fileName.startsWith(expectedPrefix)) {
      errors.push(`${rec.fileName}: expected sequential prefix ${expectedPrefix}`);
    }
    if (rec.hasBom) {
      errors.push(`${rec.fileName}: contains UTF-8 BOM (must be UTF-8 no-BOM)`);
    }
    if (!rec.hasFrontmatter) {
      errors.push(`${rec.fileName}: missing MADR YAML frontmatter`);
    }
    if (!ALLOWED_STATUS.has(rec.status)) {
      errors.push(`${rec.fileName}: invalid status '${rec.status}'`);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rec.date)) {
      errors.push(`${rec.fileName}: invalid YYYY-MM-DD date '${rec.date}'`);
    }
    if (!rec.decisionMakers) {
      errors.push(`${rec.fileName}: missing decision-makers in frontmatter`);
    }
    const num = rec.fileName.slice(0, 4);
    if (!rec.title.startsWith(`ADR-${num}:`)) {
      errors.push(`${rec.fileName}: H1 title must start with 'ADR-${num}:' (got '${rec.title}')`);
    }
    for (const sec of REQUIRED_SECTIONS) {
      if (!rec.text.includes(sec)) {
        errors.push(`${rec.fileName}: missing plain-language section '${sec}'`);
      }
    }
    if (readmeText && !readmeText.includes(rec.fileName)) {
      errors.push(`README.md does not index ${rec.fileName}`);
    }
  });

  return { ok: errors.length === 0, count: records.length, errors, records };
}

export function createNewAdr({ slug, title = '', adrDir = DEFAULT_ADR_DIR, date = '' }) {
  const cleanSlug = String(slug || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!cleanSlug) throw new Error('ADR slug is required (e.g. node scripts/adr.mjs new my-topic)');
  const existing = listAdrs(adrDir);
  const nextNum = String(existing.length + 1).padStart(4, '0');
  const fileName = `${nextNum}-${cleanSlug}.md`;
  const targetPath = path.join(adrDir, fileName);
  const today = date || new Date().toISOString().slice(0, 10);
  const tplPath = path.join(adrDir, '0000-template.md');
  const base = fs.existsSync(tplPath)
    ? fs.readFileSync(tplPath, 'utf8')
    : '---\nstatus: proposed\ndate: YYYY-MM-DD\ndecision-makers: [Harness Maintainers]\n---\n\n# ADR-0000: Title\n';
  const h1 = title ? `ADR-${nextNum}: ${title}` : `ADR-${nextNum}: ${cleanSlug}`;
  const rendered = base
    .replace('date: YYYY-MM-DD', `date: ${today}`)
    .replace(/^#\s+ADR-0000:.*$/m, `# ${h1}`);
  fs.writeFileSync(targetPath, rendered, { encoding: 'utf8' });
  return { fileName, filePath: targetPath, number: nextNum, date: today, title: h1 };
}

function main(argv) {
  const cmd = String(argv[0] || 'list').toLowerCase();
  if (cmd === 'list') {
    const items = listAdrs();
    for (const it of items) {
      console.log(`${it.fileName.slice(0, 4)} | ${it.status.padEnd(10)} | ${it.date} | ${it.title}`);
    }
    return;
  }
  if (cmd === 'verify') {
    const res = verifyAdrs();
    if (!res.ok) {
      console.error(JSON.stringify({ ok: false, count: res.count, errors: res.errors }, null, 2));
      process.exit(1);
    }
    console.log(JSON.stringify({ ok: true, verifiedAdrs: res.count, format: 'MADR-4.0.0-plain-zh' }, null, 2));
    return;
  }
  if (cmd === 'new') {
    const slug = argv[1];
    let title = '';
    const tIdx = argv.indexOf('--title');
    if (tIdx >= 0 && argv[tIdx + 1]) title = argv[tIdx + 1];
    const created = createNewAdr({ slug, title });
    console.log(JSON.stringify({ ok: true, ...created }, null, 2));
    return;
  }
  console.error(`Unknown command '${cmd}'. Usage: node scripts/adr.mjs <list|verify|new>`);
  process.exit(2);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main(process.argv.slice(2));
}
