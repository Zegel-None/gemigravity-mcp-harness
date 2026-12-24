import fs from 'node:fs';
import path from 'node:path';
import { OUTPUT_CAPS } from './harness-policy.mjs';

export const SKELETON_SUPPORTED_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py']);
export const DEFAULT_SKELETON_BUDGET_BYTES = OUTPUT_CAPS.fileSkeletonDefaultBudgetBytes;
export const HARD_MAX_SKELETON_BYTES = OUTPUT_CAPS.fileSkeletonHardMaxBytes;

const JS_SKIP_KEYWORDS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'delete',
  'await', 'new', 'throw', 'case', 'else', 'try', 'finally', 'do', 'with',
]);

export function isSkeletonCodeFile(filePath) {
  return SKELETON_SUPPORTED_EXTS.has(path.extname(String(filePath || '')).toLowerCase());
}

function normRel(p) {
  return String(p || '').replace(/\\/g, '/').replace(/^\/+/, '');
}

export function neutralizeJsTsSourceLines(srcLines) {
  const out = [];
  let state = 'code';
  let prevNonSpaceCh = '';
  const canStartRegex = (ch) => !ch || '(=:[!,;&|?+-*%^~<>/{'.includes(ch);

  for (let i = 0; i < srcLines.length; i++) {
    const ln = srcLines[i];
    let buf = '';
    let c = 0;
    while (c < ln.length) {
      const ch = ln[c];
      const next = c + 1 < ln.length ? ln[c + 1] : '';
      if (state === 'block_comment') {
        if (ch === '*' && next === '/') { state = 'code'; buf += '  '; c += 2; }
        else { buf += ' '; c++; }
        continue;
      }
      if (state === 'single_str') {
        if (ch === '\\') { buf += '  '; c += 2; continue; }
        if (ch === "'") { state = 'code'; prevNonSpaceCh = "'"; }
        buf += ' '; c++; continue;
      }
      if (state === 'double_str') {
        if (ch === '\\') { buf += '  '; c += 2; continue; }
        if (ch === '"') { state = 'code'; prevNonSpaceCh = '"'; }
        buf += ' '; c++; continue;
      }
      if (state === 'template_str') {
        if (ch === '\\') { buf += '  '; c += 2; continue; }
        if (ch === '`') { state = 'code'; prevNonSpaceCh = '`'; }
        buf += ' '; c++; continue;
      }
      if (ch === '/' && next === '/') { buf += ' '.repeat(ln.length - c); break; }
      if (ch === '/' && next === '*') { state = 'block_comment'; buf += '  '; c += 2; continue; }
      if (ch === "'") { state = 'single_str'; buf += ' '; c++; continue; }
      if (ch === '"') { state = 'double_str'; buf += ' '; c++; continue; }
      if (ch === '`') { state = 'template_str'; buf += ' '; c++; continue; }
      if (ch === '/' && next !== '/' && next !== '*' && canStartRegex(prevNonSpaceCh)) {
        let rc = c + 1;
        let inCharClass = false;
        let closed = false;
        while (rc < ln.length) {
          const rch = ln[rc];
          if (rch === '\\') { rc += 2; continue; }
          if (rch === '[') inCharClass = true;
          else if (rch === ']') inCharClass = false;
          else if (rch === '/' && !inCharClass) { closed = true; rc++; break; }
          rc++;
        }
        if (closed) {
          while (rc < ln.length && /[dgimsuvy]/.test(ln[rc])) rc++;
          buf += ' '.repeat(rc - c);
          prevNonSpaceCh = '/';
          c = rc;
          continue;
        }
      }
      buf += ch;
      if (ch !== ' ' && ch !== '\t' && ch !== '\r') prevNonSpaceCh = ch;
      c++;
    }
    if (state === 'single_str' || state === 'double_str') state = 'code';
    out.push(buf);
  }
  return out;
}

export function neutralizePythonSourceLines(srcLines) {
  const out = [];
  const DBL3 = '"""';
  const SGL3 = "'''";
  let tripleDelim = '';
  for (let i = 0; i < srcLines.length; i++) {
    const ln = srcLines[i];
    let buf = '';
    let c = 0;
    while (c < ln.length) {
      if (tripleDelim) {
        if (ln.startsWith(tripleDelim, c)) { tripleDelim = ''; buf += '   '; c += 3; }
        else { buf += ' '; c++; }
        continue;
      }
      const ch = ln[c];
      if (ch === '#') break;
      if (ln.startsWith(DBL3, c) || ln.startsWith(SGL3, c)) {
        tripleDelim = ln.slice(c, c + 3);
        buf += '   '; c += 3; continue;
      }
      if (ch === '"' || ch === "'") {
        const q = ch; buf += ' '; c++;
        while (c < ln.length) {
          if (ln[c] === '\\') { buf += '  '; c += 2; continue; }
          buf += ' ';
          if (ln[c] === q) { c++; break; }
          c++;
        }
        continue;
      }
      buf += ch; c++;
    }
    out.push(buf);
  }
  return out;
}

function collapseSignature(srcLines, startIdx, maxJoinLines = 4, maxLen = 108) {
  const parts = [];
  let parenDepth = 0;
  for (let i = startIdx; i < Math.min(srcLines.length, startIdx + maxJoinLines); i++) {
    const raw = srcLines[i].trim();
    if (!raw) break;
    parts.push(raw);
    for (const ch of raw) {
      if (ch === '(') parenDepth++;
      else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
    }
    if (parenDepth === 0 && (raw.endsWith(':') || raw.includes('{') || raw.includes('=>') || raw.endsWith(';'))) break;
  }
  const joined = parts.join(' ').replace(/\s+/g, ' ').replace(/\s*\{\s*$/, '').trim();
  return joined.length > maxLen ? joined.slice(0, maxLen - 1) + '…' : joined;
}

export function extractAstSymbols(content, relPath = 'file.js') {
  const ext = path.extname(String(relPath || '')).toLowerCase();
  const rawText = String(content || '');
  const srcLines = rawText.split(/\r?\n/);
  const fileNorm = normRel(relPath);
  const symbols = [];
  let importsCount = 0;
  let exportsCount = 0;

  if (ext === '.py') {
    const cleanLines = neutralizePythonSourceLines(srcLines);
    const pySymRe = /^(\s*)(?:(async)\s+)?(def|class)\s+([A-Za-z_][A-Za-z0-9_]*)\b/;
    const pyConstRe = /^([A-Z][A-Z0-9_]{2,})\s*(?::[^=]+)?=/;
    const pyImportRe = /^\s*(?:import\s+|from\s+[A-Za-z0-9_.]+\s+import\s+)/;
    const classStack = [];
    for (let i = 0; i < cleanLines.length; i++) {
      const clean = cleanLines[i];
      if (!clean.trim()) continue;
      if (pyImportRe.test(clean)) { importsCount++; continue; }
      const constMatch = clean.match(pyConstRe);
      if (constMatch) {
        symbols.push({
          name: constMatch[1], qualified_name: constMatch[1], kind: 'constant',
          exported: !constMatch[1].startsWith('_'), indent: 0, file_path: fileNorm,
          start_line: i + 1, end_line: i + 1, signature: collapseSignature(srcLines, i, 1, 92),
        });
        continue;
      }
      const m = clean.match(pySymRe);
      if (!m) continue;
      const baseIndent = m[1].length;
      const rawKind = m[3];
      const name = m[4];
      while (classStack.length > 0 && classStack[classStack.length - 1].indent >= baseIndent) classStack.pop();
      const parentClass = classStack.length > 0 ? classStack[classStack.length - 1].name : '';
      const kind = rawKind === 'class' ? 'class' : (parentClass && baseIndent > 0 ? 'method' : 'function');
      if (rawKind === 'class') classStack.push({ indent: baseIndent, name });

      let parenBalance = 0;
      for (const ch of clean) {
        if (ch === '(' || ch === '[' || ch === '{') parenBalance++;
        else if (ch === ')' || ch === ']' || ch === '}') parenBalance = Math.max(0, parenBalance - 1);
      }
      let end = i;
      for (let j = i + 1; j < cleanLines.length; j++) {
        const cj = cleanLines[j];
        const trimmed = cj.trim();
        if (!trimmed) continue;
        if (parenBalance > 0) {
          for (const ch of cj) {
            if (ch === '(' || ch === '[' || ch === '{') parenBalance++;
            else if (ch === ')' || ch === ']' || ch === '}') parenBalance = Math.max(0, parenBalance - 1);
          }
          end = j; continue;
        }
        const ind = cj.match(/^\s*/)[0].length;
        if (ind <= baseIndent && !/^[)\]}]/.test(trimmed)) break;
        end = j;
      }
      const exported = baseIndent === 0 && !name.startsWith('_');
      if (exported) exportsCount++;
      symbols.push({
        name, qualified_name: parentClass ? `${parentClass}.${name}` : name, kind, exported,
        indent: baseIndent, file_path: fileNorm, start_line: i + 1, end_line: end + 1,
        signature: collapseSignature(srcLines, i, 4, 108),
      });
    }
    return { symbols, totalLines: srcLines.length, totalBytes: Buffer.byteLength(rawText, 'utf8'), importsCount, exportsCount };
  }

  const cleanLines = neutralizeJsTsSourceLines(srcLines);
  const jsImportRe = /^\s*import\s+/;
  const jsPatterns = [
    { re: /^(\s*)(export\s+(?:default\s+)?)?(?:async\s+)?function\*?\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*[<(]/, kind: 'function', expIdx: 2, nameIdx: 3 },
    { re: /^(\s*)(export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)/, kind: 'class', expIdx: 2, nameIdx: 3 },
    { re: /^(\s*)(export\s+)?interface\s+([A-Za-z_$][A-Za-z0-9_$]*)/, kind: 'interface', expIdx: 2, nameIdx: 3 },
    { re: /^(\s*)(export\s+)?type\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]*>)?\s*=/, kind: 'type', expIdx: 2, nameIdx: 3 },
    { re: /^(\s*)(export\s+)?(?:const\s+)?enum\s+([A-Za-z_$][A-Za-z0-9_$]*)/, kind: 'enum', expIdx: 2, nameIdx: 3 },
    { re: /^(\s*)(export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][A-Za-z0-9_$]*\s*=>)/, kind: 'function', expIdx: 2, nameIdx: 3 },
    { re: /^(\s*)(export\s+)(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]+)?=/, kind: 'constant', expIdx: 2, nameIdx: 3 },
    { re: /^()(export\s+)?const\s+([A-Z][A-Z0-9_]{2,})\s*(?::[^=]+)?=/, kind: 'constant', expIdx: 2, nameIdx: 3 },
    { re: /^(\s*)(?:public\s+|private\s+|protected\s+|static\s+|readonly\s+|override\s+|async\s+|get\s+|set\s+)*([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]*>)?\([^;]*\)\s*(?::\s*[^{;=]+)?\{/, kind: 'method', expIdx: -1, nameIdx: 2 },
  ];
  const activeClasses = [];
  for (let i = 0; i < cleanLines.length; i++) {
    const clean = cleanLines[i];
    if (!clean.trim()) continue;
    if (jsImportRe.test(clean)) { importsCount++; continue; }
    while (activeClasses.length > 0 && i + 1 > activeClasses[activeClasses.length - 1].endLine) activeClasses.pop();
    let matched = null;
    for (const pat of jsPatterns) {
      const m = clean.match(pat.re);
      if (!m) continue;
      const name = m[pat.nameIdx];
      if (!name || JS_SKIP_KEYWORDS.has(name)) continue;
      const indent = (m[1] || '').length;
      if (pat.kind === 'method' && activeClasses.length === 0 && indent > 4) continue;
      matched = {
        name,
        kind: pat.kind === 'method' && activeClasses.length === 0 ? 'function' : pat.kind,
        exported: pat.expIdx > 0 && Boolean(m[pat.expIdx]),
        indent,
      };
      break;
    }
    if (!matched) continue;
    let braceDepth = 0, parenDepth = 0, openedBrace = false, end = i;
    const isTypeAlias = matched.kind === 'type' || matched.kind === 'constant';
    for (let j = i; j < cleanLines.length; j++) {
      const cj = cleanLines[j];
      for (let c = 0; c < cj.length; c++) {
        const ch = cj[c];
        if (ch === '{') { braceDepth++; openedBrace = true; }
        else if (ch === '}') braceDepth--;
        else if (ch === '(') parenDepth++;
        else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
      }
      end = j;
      if (openedBrace && braceDepth <= 0 && parenDepth === 0) break;
      if (!openedBrace && isTypeAlias && cj.trim().endsWith(';') && parenDepth === 0) break;
      if (!openedBrace && !isTypeAlias && j > i + 5 && parenDepth === 0) break;
    }
    if (matched.exported) exportsCount++;
    const parentClass = activeClasses.length > 0 && matched.kind === 'method' ? activeClasses[activeClasses.length - 1].name : '';
    if (matched.kind === 'class') activeClasses.push({ endLine: end + 1, name: matched.name });
    symbols.push({
      name: matched.name, qualified_name: parentClass ? `${parentClass}.${matched.name}` : matched.name,
      kind: matched.kind, exported: matched.exported, indent: matched.indent, file_path: fileNorm,
      start_line: i + 1, end_line: end + 1, signature: collapseSignature(srcLines, i, 3, 108),
    });
  }
  return { symbols, totalLines: srcLines.length, totalBytes: Buffer.byteLength(rawText, 'utf8'), importsCount, exportsCount };
}

function scoreSymbolForKnapsack(sym, centralityWeight = 0) {
  const span = Math.max(1, (sym.end_line || sym.start_line) - sym.start_line + 1);
  let score = 0;
  if (sym.exported) score += 55;
  if ((sym.indent || 0) === 0) score += 35;
  if (sym.kind === 'class' || sym.kind === 'interface' || sym.kind === 'enum') score += 45;
  else if (sym.kind === 'function') score += 30;
  else if (sym.kind === 'method') score += 20;
  else if (sym.kind === 'type') score += 18;
  else score += 8;
  score += Math.min(35, Math.floor(Math.log2(span + 1) * 5));
  score += Math.min(40, centralityWeight * 4);
  return score;
}

export function formatAstSkeleton(content, relPath, { maxBytes = DEFAULT_SKELETON_BUDGET_BYTES, centralityBySymbol = null, compactHeader = false } = {}) {
  const budget = Math.max(420, Math.min(HARD_MAX_SKELETON_BYTES, Number(maxBytes) || DEFAULT_SKELETON_BUDGET_BYTES));
  const { symbols, totalLines, totalBytes, importsCount, exportsCount } = extractAstSymbols(content, relPath);
  const fileLabel = normRel(relPath);
  const header = compactHeader
    ? `[AST_SKELETON_MAP] ${fileLabel} (${totalLines}L, ${totalBytes}B | symbols=${symbols.length}, imports=${importsCount}, exports=${exportsCount})`
    : `# AST Structural Skeleton: ${fileLabel}\n> ${totalLines} lines · ${totalBytes} bytes · ${symbols.length} symbols (imports=${importsCount}, exported=${exportsCount}) · Budget <= ${budget}B`;
  if (symbols.length === 0) return `${header}\n(No top-level AST classes/functions/interfaces detected; use ctx_search for text patterns.)`;
  const footerReserve = 130;
  const bodyBudget = Math.max(240, budget - Buffer.byteLength(header, 'utf8') - footerReserve);
  const candidates = symbols.map((sym, idx) => {
    const cWeight = centralityBySymbol && typeof centralityBySymbol.get === 'function' ? (centralityBySymbol.get(sym.name) || centralityBySymbol.get(sym.qualified_name) || 0) : 0;
    const prefix = sym.indent > 0 && sym.qualified_name.includes('.') ? '  ' : '';
    const expTag = sym.exported ? 'export ' : '';
    const lineText = `${prefix}L${sym.start_line}-${sym.end_line} [${sym.kind}] ${expTag}${sym.qualified_name} :: ${sym.signature}`;
    const compactText = `${prefix}L${sym.start_line}-${sym.end_line} [${sym.kind}] ${sym.qualified_name}`;
    return { idx, sym, score: scoreSymbolForKnapsack(sym, cWeight), lineText, compactText, bytesFull: Buffer.byteLength(lineText + '\n', 'utf8'), bytesCompact: Buffer.byteLength(compactText + '\n', 'utf8') };
  });
  const ranked = [...candidates].sort((a, b) => b.score - a.score || a.sym.start_line - b.sym.start_line);
  const selectedFull = new Set(), selectedCompact = new Set();
  let used = 0;
  for (const item of ranked) {
    if (used + item.bytesFull <= bodyBudget) { selectedFull.add(item.idx); used += item.bytesFull; }
    else if (used + item.bytesCompact <= bodyBudget) { selectedCompact.add(item.idx); used += item.bytesCompact; }
  }
  const linesOut = [header];
  let omittedCount = 0;
  for (const item of candidates) {
    if (selectedFull.has(item.idx)) linesOut.push(item.lineText);
    else if (selectedCompact.has(item.idx)) linesOut.push(item.compactText);
    else omittedCount++;
  }
  if (omittedCount > 0) linesOut.push(`... [+${omittedCount} lower-priority inner/helper symbols omitted to fit ${budget}B budget; use locate_symbol or inspect_symbol_and_callers]`);
  return linesOut.join('\n');
}

export function buildFileSkeletonFromDisk(absPath, relPath = '', options = {}) {
  const content = fs.readFileSync(absPath, 'utf8');
  return formatAstSkeleton(content, relPath || path.basename(absPath), options);
}
