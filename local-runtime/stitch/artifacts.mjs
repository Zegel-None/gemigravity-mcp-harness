import fs from 'node:fs';
import path from 'node:path';
import { StitchCliError } from './rpc.mjs';

const MIME_EXT = {
  'text/html': '.html',
  'text/css': '.css',
  'text/markdown': '.md',
  'text/plain': '.txt',
  'application/json': '.json',
  'image/svg+xml': '.svg',
  'image/png': '.png',
  png: '.png',
  'image/webp': '.webp',
  webp: '.webp',
  'image/jpeg': '.jpg',
  jpeg: '.jpg',
};

export function extForMime(mimeType, fallback = '.bin') {
  const key = String(mimeType || '').split(';')[0].trim().toLowerCase();
  return MIME_EXT[key] || fallback;
}

export function stripVfsPrefix(rawPath) {
  let clean = String(rawPath || '').trim().replace(/\\/g, '/');
  clean = clean.replace(/^file:\/\/\/(?:workspace\/)?/i, '');
  clean = clean.replace(/^stitch:\/\/projects\/[^/]+\/files\//i, '');
  clean = clean.replace(/^\/+/, '');
  return clean;
}

export function safeOutputPath(outDir, relPath) {
  const root = path.resolve(outDir);
  const cleaned = stripVfsPrefix(relPath);
  if (!cleaned) {
    throw new StitchCliError('STITCH_BAD_PATH', 'Refusing to write empty relative path.');
  }
  const full = path.resolve(root, cleaned);
  const rel = path.relative(root, full);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new StitchCliError('STITCH_BAD_PATH', `Refusing path outside --out-dir: ${relPath}`);
  }
  return { root, full, relPosix: rel.replace(/\\/g, '/') };
}

export function writeUtf8NoBom(filePath, text) {
  const cleanText = String(text ?? '').replace(/^\uFEFF/, '');
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const buf = Buffer.from(cleanText, 'utf8');
  fs.writeFileSync(filePath, buf);
  return buf.byteLength;
}

export function writeBinaryFile(filePath, buffer) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, buffer);
  return buffer.byteLength;
}

export function slugifyName(input, fallback = 'artifact') {
  const slug = String(input || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return slug || fallback;
}

export function saveToolResultToDir({ outDir, toolResult, defaultBaseName = 'artifact' }) {
  const saved = [];
  const parsed = toolResult?.parsed;
  const images = Array.isArray(toolResult?.imageBlocks) ? toolResult.imageBlocks : [];

  if (parsed && typeof parsed === 'object' && Array.isArray(parsed.files)) {
    for (const f of parsed.files) {
      if (!f || (!f.path && !f.name)) continue;
      const targetRel = stripVfsPrefix(f.path || f.name);
      if (typeof f.content === 'string') {
        const { full, relPosix } = safeOutputPath(outDir, targetRel);
        const bytes = writeUtf8NoBom(full, f.content);
        saved.push({ relPath: relPosix, bytes, mimeType: f.mimeType || 'text/plain' });
      } else if (typeof f.data === 'string') {
        const { full, relPosix } = safeOutputPath(outDir, targetRel);
        const bytes = writeBinaryFile(full, Buffer.from(f.data, 'base64'));
        saved.push({ relPath: relPosix, bytes, mimeType: f.mimeType || 'application/octet-stream' });
      }
    }
  }

  if (images.length > 0) {
    images.forEach((img, idx) => {
      const ext = extForMime(img.mimeType, '.png');
      const suffix = images.length > 1 ? `-${idx + 1}` : '';
      const hasExt = path.extname(defaultBaseName).toLowerCase() === ext;
      const fileName = hasExt ? defaultBaseName : `${defaultBaseName}${suffix}${ext}`;
      const { full, relPosix } = safeOutputPath(outDir, fileName);
      const bytes = writeBinaryFile(full, Buffer.from(img.data, 'base64'));
      saved.push({ relPath: relPosix, bytes, mimeType: img.mimeType || 'image/png' });
    });
  }

  if (saved.length === 0 && parsed && typeof parsed === 'object') {
    if (typeof parsed.html === 'string') {
      const name = defaultBaseName.endsWith('.html') ? defaultBaseName : `${defaultBaseName}.html`;
      const { full, relPosix } = safeOutputPath(outDir, name);
      const bytes = writeUtf8NoBom(full, parsed.html);
      saved.push({ relPath: relPosix, bytes, mimeType: 'text/html' });
    } else if (typeof parsed.image === 'string') {
      const ext = extForMime(parsed.imageMetadata?.mimeType, '.png');
      const name = path.extname(defaultBaseName) ? defaultBaseName : `${defaultBaseName}${ext}`;
      const { full, relPosix } = safeOutputPath(outDir, name);
      const bytes = writeBinaryFile(full, Buffer.from(parsed.image, 'base64'));
      saved.push({ relPath: relPosix, bytes, mimeType: parsed.imageMetadata?.mimeType || 'image/png' });
    }
  }

  if (saved.length === 0) {
    const isText = typeof parsed === 'string';
    const name = isText ? `${defaultBaseName}.txt` : `${defaultBaseName}.json`;
    const { full, relPosix } = safeOutputPath(outDir, name);
    const text = isText ? parsed : JSON.stringify(parsed ?? {}, null, 2) + '\n';
    const bytes = writeUtf8NoBom(full, text);
    saved.push({ relPath: relPosix, bytes, mimeType: isText ? 'text/plain' : 'application/json' });
  }

  const totalBytes = saved.reduce((acc, item) => acc + item.bytes, 0);
  return { outDir: path.resolve(outDir), count: saved.length, totalBytes, files: saved };
}

export function compactPayload(value, maxStrLen = 1200) {
  if (typeof value === 'string') {
    return value.length > maxStrLen
      ? `${value.slice(0, 160)}... [${value.length} chars truncated; use --out-dir <dir> to save full file]`
      : value;
  }
  if (Array.isArray(value)) return value.map((v) => compactPayload(v, maxStrLen));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = compactPayload(v, maxStrLen);
    return out;
  }
  return value;
}
