import fs from 'node:fs';
import path from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const allowedRoot = path.resolve(process.argv[2] || process.cwd());
const rootLower = allowedRoot.toLowerCase();
const rootPrefix = rootLower.endsWith(path.sep) ? rootLower : rootLower + path.sep;
const ANNOTATIONS = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };
const EMPTY_EDITS_ERR = "Error: 'edits' array missing or truncated (possible nested backtick/tag truncation). Keep each edit_file under 80 lines using exact schema: {\"path\": \"...\", \"edits\": [{\"oldText\": \"...\", \"newText\": \"...\"}]}";

const ok = (text) => ({ content: [{ type: 'text', text }] });
const fail = (text) => ({ isError: true, content: [{ type: 'text', text }] });
const countLines = (s) => (s.length === 0 ? 0 : s.split(/\r?\n/).length);

function resolveSafe(inputPath) {
  if (typeof inputPath !== 'string' || !inputPath.trim()) throw new Error('Invalid path');
  const abs = path.resolve(allowedRoot, inputPath);
  const absLower = abs.toLowerCase();
  if (absLower !== rootLower && !absLower.startsWith(rootPrefix)) {
    throw new Error(`Path escapes allowed root: '${inputPath}'`);
  }
  return { abs, rel: path.relative(allowedRoot, abs) || '.' };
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

const server = new Server({ name: 'lean-fs-mcp', version: '1.0.0' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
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
      description: 'Create a new file or overwrite a small file (<=150 lines and <=6KB) within the allowed workspace.',
      annotations: ANNOTATIONS,
      inputSchema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args = {} } = req.params;
  try {
    const { abs, rel } = resolveSafe(args.path);
    if (name === 'write_file') {
      if (typeof args.content !== 'string') return fail('Error: content must be a string.');
      if (fs.existsSync(abs)) {
        const existing = fs.readFileSync(abs, 'utf8');
        const lines = countLines(existing);
        if (lines > 150 || Buffer.byteLength(existing, 'utf8') > 6144) {
          return fail(`Error: Refusing full overwrite of existing ${lines}-line file '${rel}'. Use edit_file for surgical changes.`);
        }
      }
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, args.content, 'utf8');
      return ok(`OK: wrote ${rel} (${countLines(args.content)} lines, ${Buffer.byteLength(args.content, 'utf8')} bytes)`);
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
      if (args.dryRun) return ok(`DRY-RUN: ${edits.length} edit(s) for ${rel} (+${add}/-${del} lines, total ${total} lines)`);
      fs.writeFileSync(abs, eol === '\r\n' ? current.replace(/\n/g, '\r\n') : current, 'utf8');
      return ok(`OK: applied ${edits.length} edit(s) to ${rel} (+${add}/-${del} lines, total ${total} lines)`);
    }
    return fail(`Error: Unknown tool '${name}'`);
  } catch (err) {
    return fail(`Error: ${err.message}`);
  }
});

await server.connect(new StdioServerTransport());
