import { formatAstSkeleton, isSkeletonCodeFile } from './ast-skeleton.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const allowedRoot = path.resolve(process.argv[2] || process.cwd());
const extraRootsRaw = [
  ...process.argv.slice(3).filter((a) => a && !a.startsWith('-')),
  ...String(process.env.HARNESS_ALLOWED_ROOTS || '')
    .split(/[;,]/)
    .map((s) => s.trim())
    .filter(Boolean),
];
const allowedRootsList = Array.from(new Set([allowedRoot, ...extraRootsRaw.map((r) => path.resolve(r))])).map((absRoot) => {
  const lower = absRoot.toLowerCase();
  return {
    absRoot,
    lower,
    prefix: lower.endsWith(path.sep) ? lower : lower + path.sep,
  };
});
const rootLower = allowedRootsList[0].lower;
const rootPrefix = allowedRootsList[0].prefix;
const ANNOTATIONS = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };
const READ_ANNOTATIONS = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const EMPTY_EDITS_ERR = "Error: 'edits' array missing or truncated (possible nested backtick/tag truncation). Keep each edit_file under 80 lines using exact schema: {\"path\": \"...\", \"edits\": [{\"oldText\": \"...\", \"newText\": \"...\"}]}";
const WIN_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const DOC_EXT_RE = /\.(?:md|markdown|txt|rst|csv|tsv)$/i;
const MAX_READ_LINES = Math.max(1, Number(process.env.HARNESS_MAX_READ_LINES || 200) || 200);
const MAX_READ_BYTES = Math.max(512, Number(process.env.HARNESS_MAX_READ_BYTES || 10240) || 10240);
const LARGE_FILE_HINT_BYTES = 32768;

const ok = (text) => ({ content: [{ type: 'text', text }] });
const fail = (text) => ({ isError: true, content: [{ type: 'text', text }] });
const countLines = (s) => (s.length === 0 ? 0 : s.split(/\r?\n/).length);
const sha256_8 = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 8);

const SPILL_FILE_RE = /^tool_spill_[A-Za-z0-9_.-]+\.txt$/i;
function getSpillDirPrefix() {
  const raw = (process.env.HARNESS_SPILL_DIR || 'D:/Agent-Studio/gemigravity-mcp-harness/.runtime/artifacts').trim();
  const resolved = path.resolve(raw).toLowerCase();
  return resolved.endsWith(path.sep) ? resolved : resolved + path.sep;
}

function resolveSafe(inputPath, { allowSpillRead = false } = {}) {
  if (typeof inputPath !== 'string' || !inputPath.trim()) throw new Error('Invalid path');
  const normalizedInput = inputPath.replace(/\\/g, '/');
  const segments = normalizedInput.split('/').filter(Boolean);
  for (const seg of segments) {
    if (WIN_RESERVED_RE.test(seg)) {
      throw new Error(`Windows reserved device name blocked: '${seg}' in '${inputPath}'`);
    }
  }
  const abs = path.resolve(allowedRoot, inputPath);
  const lower = abs.toLowerCase();
  const matchedRoot = allowedRootsList.find((r) => lower === r.lower || lower.startsWith(r.prefix));
  if (!matchedRoot) {
    if (allowSpillRead) {
      const spillPrefix = getSpillDirPrefix();
      const baseName = path.basename(abs);
      if (lower.startsWith(spillPrefix) && SPILL_FILE_RE.test(baseName)) {
        return { abs, rel: inputPath.replace(/\\/g, '/') };
      }
    }
    throw new Error(`Path escapes allowed root: '${inputPath}'`);
  }
  const rel = path.relative(matchedRoot.absRoot, abs) || '.';
  for (const seg of rel.split(/[\\/]/).filter(Boolean)) {
    if (WIN_RESERVED_RE.test(seg)) {
      throw new Error(`Windows reserved device name blocked: '${seg}' in '${inputPath}'`);
    }
  }
  return { abs, rel };
}

function findClosestLine(lines, target) {
  const needle = target.split('\n').map((l) => l.trim()).find(Boolean) || '';
  if (!needle) return 1;
  let bestLine = 1, bestScore = -1;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t === needle) return i + 1;
    let score = 0;
    if (t && (t.includes(needle.slice(0, 24)) || needle.includes(t.slice(0, 24)))) score = Math.min(t.length, needle.length);
    if (score > bestScore) { bestScore = score; bestLine = i + 1; }
  }
  return bestLine;
}

function applyFlexible(content, oldText, newText) {
  const idx = content.indexOf(oldText);
  if (idx !== -1) return { next: content.slice(0, idx) + newText + content.slice(idx + oldText.length), ok: true };
  const cLines = content.split('\n'), oLines = oldText.split('\n'), nLines = newText.split('\n');
  for (let i = 0; i <= cLines.length - oLines.length; i++) {
    let match = true;
    for (let j = 0; j < oLines.length; j++) {
      if (cLines[i + j].trim() !== oLines[j].trim()) { match = false; break; }
    }
    if (match) {
      const baseIndent = (cLines[i].match(/^\s*/) || [''])[0];
      const origIndent = (oLines[0].match(/^\s*/) || [''])[0];
      const reindented = nLines.map((l) => !l.trim() ? l : (l.startsWith(origIndent) ? baseIndent + l.slice(origIndent.length) : baseIndent + l.trimStart()));
      cLines.splice(i, oLines.length, ...reindented);
      return { next: cLines.join('\n'), ok: true };
    }
  }
  return { ok: false, closest: findClosestLine(cLines, oldText) };
}

const server = new Server({ name: 'lean-fs-mcp', version: '1.1.0' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'read_lines',
      description: 'Read a 1-based inclusive line slice of a text file (max 200 lines / 10KB per call) with line numbers.',
      annotations: READ_ANNOTATIONS,
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          startLine: { type: 'integer', minimum: 1 },
          endLine: { type: 'integer', minimum: 1 },
          skeletonOnly: { type: 'boolean' },
        },
        required: ['path'],
      },
    },
    {
      name: 'edit_file',
      description: 'Apply surgical line-based edits to an existing file within the allowed workspace.',
      annotations: ANNOTATIONS,
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          edits: { type: 'array', items: { type: 'object', properties: { oldText: { type: 'string' }, newText: { type: 'string' } }, required: ['oldText', 'newText'] } },
          dryRun: { type: 'boolean' },
        },
        required: ['path'],
      },
    },
    {
      name: 'write_file',
      description: 'Create, append to, or overwrite a file within the allowed workspace (docs .md/.txt up to 64KB/1200L + append=true; non-doc overwrite <=150L/6KB).',
      annotations: ANNOTATIONS,
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          content: { type: 'string' },
          append: { type: 'boolean' },
        },
        required: ['path', 'content'],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args = {} } = req.params;
  try {
    const { abs, rel } = resolveSafe(args.path, { allowSpillRead: name === 'read_lines' });
    if (name === 'read_lines') {
      if (!fs.existsSync(abs)) return fail(`Error: File not found: '${rel}'`);
      const raw = fs.readFileSync(abs, 'utf8');
      if (args.skeletonOnly === true && isSkeletonCodeFile(abs)) {
        return ok(formatAstSkeleton(raw, rel, { maxBytes: 2400 }));
      }
      const allLines = raw.length === 0 ? [] : raw.replace(/\r\n/g, '\n').split('\n');
      const total = allLines.length;
      const start = Math.max(1, Number.isFinite(Number(args.startLine)) ? Math.floor(Number(args.startLine)) : 1);
      const reqEnd = Number.isFinite(Number(args.endLine)) ? Math.floor(Number(args.endLine)) : Math.min(total, start + MAX_READ_LINES - 1);
      if (reqEnd < start && total > 0) return fail(`Error: endLine (${reqEnd}) < startLine (${start}).`);
      const end = Math.min(total, start + MAX_READ_LINES - 1, reqEnd);
      const out = [];
      let usedBytes = 0;
      let truncated = false;
      let actualEnd = start - 1;
      const rawBytes = Buffer.byteLength(raw, 'utf8');
      const isLargeFile = rawBytes > LARGE_FILE_HINT_BYTES;
      const attachAutoSkeleton = isLargeFile && process.env.HARNESS_DISABLE_AST_SKELETON !== '1' && isSkeletonCodeFile(abs);
      const reserveBytes = attachAutoSkeleton ? 1480 : (isLargeFile ? 240 : 0);
      const effByteCap = Math.max(512, MAX_READ_BYTES - reserveBytes);
      for (let ln = start; ln <= end; ln++) {
        const formatted = `${ln}: ${allLines[ln - 1]}`;
        const b = Buffer.byteLength(formatted + '\n', 'utf8');
        if (usedBytes + b > effByteCap && out.length > 0) {
          truncated = true;
          break;
        }
        if (out.length === 0 && b > effByteCap) {
          const clipped = Buffer.from(formatted, 'utf8').subarray(0, Math.max(64, effByteCap - 32)).toString('utf8');
          out.push(`${clipped}...[line-truncated]`);
          usedBytes = Buffer.byteLength(out[0], 'utf8');
          actualEnd = ln;
          truncated = true;
          break;
        }
        out.push(formatted);
        usedBytes += b;
        actualEnd = ln;
      }
      const capKbLabel = `${Math.max(1, Math.round(MAX_READ_BYTES / 1024))}KB`;
      const wasSliced = truncated || actualEnd < total;
      const header = `# ${rel} (lines ${total === 0 ? 0 : start}-${Math.max(0, actualEnd)} of ${total}${truncated ? `, truncated at ${capKbLabel}` : ''})`;
      let largeHint = '';
      if (isLargeFile && wasSliced) {
        largeHint = `\n[Hint: Large file (${total} lines, ${rawBytes} bytes). Use file_skeleton / read_lines({path, skeletonOnly:true}) / ctx_search / locate_symbol / inspect_symbol_and_callers to pinpoint line numbers instead of sequential paging.]`;
        if (attachAutoSkeleton) {
          try {
            const sk = formatAstSkeleton(raw, rel, { maxBytes: 1120, compactHeader: true });
            if (sk) largeHint += `\n${sk}`;
          } catch {}
        }
      }
      return ok(out.length ? `${header}\n${out.join('\n')}${largeHint}` : `${header}${largeHint}`);
    }
    if (name === 'write_file') {
      if (typeof args.content !== 'string') return fail('Error: content must be a string.');
      const isAppend = Boolean(args.append);
      const isDoc = DOC_EXT_RE.test(rel);
      const contentLines = countLines(args.content);
      const contentBytes = Buffer.byteLength(args.content, 'utf8');
      const exists = fs.existsSync(abs);
      if (isDoc) {
        if (contentLines > 1200 || contentBytes > 65536) {
          return fail(`Error: Refusing doc write exceeding 1200 lines / 64KB (${contentLines} lines,${contentBytes} bytes). Split with append=true.`);
        }
      } else if (exists && !isAppend) {
        const existing = fs.readFileSync(abs, 'utf8');
        const lines = countLines(existing);
        if (lines > 150 || Buffer.byteLength(existing, 'utf8') > 6144) {
          return fail(`Error: Refusing full overwrite of existing ${lines}-line file '${rel}'. Use edit_file for surgical changes.`);
        }
      } else if (!exists && !isAppend) {
        if (contentLines > 400 || contentBytes > 24576) {
          return fail(`Error: Refusing new non-doc file exceeding 400 lines / 24KB (${contentLines} lines, ${contentBytes} bytes).`);
        }
      }
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      if (isAppend && exists) {
        fs.appendFileSync(abs, args.content, 'utf8');
      } else {
        fs.writeFileSync(abs, args.content, 'utf8');
      }
      const finalBuf = fs.readFileSync(abs);
      const finalText = finalBuf.toString('utf8');
      const digest = sha256_8(finalBuf);
      return ok(`OK: ${isAppend ? 'appended' : 'wrote'} ${rel} (${countLines(finalText)} lines, ${finalBuf.length} bytes, sha256=${digest})`);
    }
    if (name === 'edit_file') {
      let edits = args.edits;
      if (!Array.isArray(edits)) {
        const oldT = args.oldText ?? args.old_string, newT = args.newText ?? args.new_string;
        if (typeof oldT === 'string' && typeof newT === 'string') edits = [{ oldText: oldT, newText: newT }];
      }
      if (!Array.isArray(edits) || edits.length === 0) return fail(EMPTY_EDITS_ERR);
      if (!fs.existsSync(abs)) return fail(`Error: File not found: '${rel}'`);
      const raw = fs.readFileSync(abs, 'utf8');
      const eol = raw.includes('\r\n') ? '\r\n' : '\n';
      let current = raw.replace(/\r\n/g, '\n'), add = 0, del = 0;
      for (let i = 0; i < edits.length; i++) {
        const e = edits[i] || {}, oldT = e.oldText ?? e.old_string, newT = e.newText ?? e.new_string;
        if (typeof oldT !== 'string' || typeof newT !== 'string') return fail(`Error: edit[${i}] missing oldText/newText strings.`);
        const normOld = oldT.replace(/\r\n/g, '\n'), normNew = newT.replace(/\r\n/g, '\n');
        const res = applyFlexible(current, normOld, normNew);
        if (!res.ok) return fail(`Error: edit[${i}] not found in '${rel}' (closest line ~${res.closest}). Preview: "${normOld.slice(0, 80).replace(/\n/g, '\\n')}"`);
        current = res.next;
        add += normNew.split('\n').length;
        del += normOld.split('\n').length;
      }
      const total = countLines(current);
      if (args.dryRun) return ok(`DRY-RUN: ${edits.length} edit(s) for${rel} (+${add}/-${del} lines, total ${total} lines)`);
      fs.writeFileSync(abs, eol === '\r\n' ? current.replace(/\n/g, '\r\n') : current, 'utf8');
      return ok(`OK: applied ${edits.length} edit(s) to ${rel} (+${add}/-${del} lines, total${total} lines)`);
    }
    return fail(`Error: Unknown tool '${name}'`);
  } catch (err) {
    return fail(`Error: ${err.message}`);
  }
});

await server.connect(new StdioServerTransport());
