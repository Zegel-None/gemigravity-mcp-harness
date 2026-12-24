import path from 'node:path';
import { normalizeProjectId } from './config.mjs';
import { StitchCliError, callStitchTool } from './rpc.mjs';
import { saveToolResultToDir, slugifyName, stripVfsPrefix } from './artifacts.mjs';

function splitCsv(val) {
  if (!val) return [];
  if (Array.isArray(val)) return val.flatMap((v) => splitCsv(v));
  return String(val).split(',').map((s) => s.trim()).filter(Boolean);
}

export async function runRenderCommand(ctx, opts) {
  if (ctx.api !== 'v2') {
    throw new StitchCliError('STITCH_BAD_ARGS', 'The "render" command requires Stitch V2 (default --api v2).');
  }
  const projectId = normalizeProjectId(opts.project);
  const vfsPath = String(opts.path || opts.positionals[0] || '').trim();
  if (!vfsPath || !opts.outDir) {
    throw new StitchCliError('STITCH_BAD_ARGS', 'Usage: stitch-cli render --project <id> --path <vfsPath> --out-dir <dir> [--width 1280]');
  }
  const widthPx = Number(opts.width || opts.renderWidth || 1280);
  const heightPx = opts.height ? Number(opts.height) : undefined;
  const res = await callStitchTool({
    url: ctx.url,
    apiKey: ctx.apiKey,
    name: 'file_render',
    args: { projectId, path: vfsPath, widthPx, ...(heightPx ? { heightPx } : {}) },
    timeoutMs: opts.timeoutMs,
    fetchImpl: ctx.fetchImpl,
  });
  const base = stripVfsPrefix(vfsPath).replace(/\.html?$/i, '') || 'render';
  const saved = saveToolResultToDir({ outDir: opts.outDir, toolResult: res, defaultBaseName: base });
  return { ok: true, api: 'v2', projectId, path: vfsPath, widthPx, metadata: res.parsed, ...saved };
}

export async function runPullCommand(ctx, opts) {
  if (!opts.outDir) {
    throw new StitchCliError('STITCH_BAD_ARGS', 'Missing required --out-dir <dir> for pull.');
  }
  const projectId = normalizeProjectId(opts.project);
  const allSaved = [];

  if (ctx.api === 'v1') {
    const listRes = await callStitchTool({
      url: ctx.url,
      apiKey: ctx.apiKey,
      name: 'list_screens',
      args: { projectId },
      timeoutMs: opts.timeoutMs,
      fetchImpl: ctx.fetchImpl,
    });
    let screens = Array.isArray(listRes.parsed?.screens) ? listRes.parsed.screens : [];
    if (opts.screen) {
      const target = String(opts.screen).trim();
      screens = screens.filter((s) => s?.name === target || String(s?.name || '').endsWith(`/${target}`));
    }
    const usedSlugs = new Set();
    for (let i = 0; i < screens.length; i++) {
      const sc = screens[i];
      const rawId = String(sc?.name || '').split('/').pop() || `${i + 1}`;
      let slug = slugifyName(sc?.title || rawId, `screen-${i + 1}`);
      if (usedSlugs.has(slug)) slug = `${slug}-${rawId.slice(0, 8)}`;
      usedSlugs.add(slug);
      const htmlRef = sc?.htmlCode?.name || sc?.html_code?.name;
      if (htmlRef) {
        const dl = await callStitchTool({ url: ctx.url, apiKey: ctx.apiKey, name: 'download_file', args: { name: htmlRef }, timeoutMs: opts.timeoutMs, fetchImpl: ctx.fetchImpl });
        allSaved.push(...saveToolResultToDir({ outDir: opts.outDir, toolResult: dl, defaultBaseName: `${slug}.html` }).files);
      }
      if (!opts.noScreenshots && sc?.screenshot?.name) {
        const dlImg = await callStitchTool({ url: ctx.url, apiKey: ctx.apiKey, name: 'download_file', args: { name: sc.screenshot.name }, timeoutMs: opts.timeoutMs, fetchImpl: ctx.fetchImpl });
        allSaved.push(...saveToolResultToDir({ outDir: opts.outDir, toolResult: dlImg, defaultBaseName: slug }).files);
      }
    }
    const totalBytes = allSaved.reduce((s, f) => s + f.bytes, 0);
    return { ok: true, api: 'v1', projectId, outDir: path.resolve(opts.outDir), screenCount: screens.length, count: allSaved.length, totalBytes, files: allSaved };
  }

  let targetPaths = splitCsv(opts.paths || opts.path);
  if (targetPaths.length === 0) {
    let pageToken;
    for (let page = 0; page < 10; page++) {
      const fl = await callStitchTool({
        url: ctx.url,
        apiKey: ctx.apiKey,
        name: 'file_list',
        args: { projectId, ...(opts.dir ? { directoryPath: opts.dir } : {}), pageSize: 100, ...(pageToken ? { pageToken } : {}) },
        timeoutMs: opts.timeoutMs,
        fetchImpl: ctx.fetchImpl,
      });
      const entries = fl.parsed?.files || fl.parsed?.entries || [];
      for (const e of entries) {
        if (e && !e.isDirectory && e.type !== 'DIRECTORY' && (e.path || e.name)) {
          targetPaths.push(e.path || e.name);
        }
      }
      pageToken = fl.parsed?.nextPageToken || fl.parsed?.next_page_token;
      if (!pageToken) break;
    }
  }

  targetPaths = [...new Set(targetPaths)];
  for (let i = 0; i < targetPaths.length; i += 50) {
    const batch = targetPaths.slice(i, i + 50);
    const fg = await callStitchTool({
      url: ctx.url,
      apiKey: ctx.apiKey,
      name: 'file_get',
      args: { projectId, paths: batch, allowMissing: true },
      timeoutMs: opts.timeoutMs,
      fetchImpl: ctx.fetchImpl,
    });
    allSaved.push(...saveToolResultToDir({ outDir: opts.outDir, toolResult: fg, defaultBaseName: 'files' }).files);
  }

  if (opts.renderWidth) {
    const widthPx = Number(opts.renderWidth);
    for (const p of targetPaths.filter((x) => /\.html?$/i.test(x))) {
      const rendered = await runRenderCommand(ctx, { ...opts, path: p, width: widthPx });
      allSaved.push(...rendered.files);
    }
  }

  const totalBytes = allSaved.reduce((s, f) => s + f.bytes, 0);
  return { ok: true, api: 'v2', projectId, outDir: path.resolve(opts.outDir), requestedPaths: targetPaths.length, count: allSaved.length, totalBytes, files: allSaved };
}

export async function runDownloadCommand(ctx, opts) {
  if (!opts.outDir) {
    throw new StitchCliError('STITCH_BAD_ARGS', 'Missing required --out-dir <dir> for download.');
  }
  const resourceName = opts.name || (ctx.api === 'v1' ? opts.positionals[0] : null);
  if (ctx.api === 'v1' || (resourceName && resourceName.includes('/files/'))) {
    if (!resourceName) {
      throw new StitchCliError('STITCH_BAD_ARGS', 'Usage (V1): stitch-cli --api v1 download --name projects/<id>/files/<fid> --out-dir <dir>');
    }
    const dl = await callStitchTool({ url: ctx.url, apiKey: ctx.apiKey, name: 'download_file', args: { name: resourceName }, timeoutMs: opts.timeoutMs, fetchImpl: ctx.fetchImpl });
    const base = opts.outFile || slugifyName(resourceName.split('/').pop(), 'download');
    return { ok: true, api: ctx.api, name: resourceName, ...saveToolResultToDir({ outDir: opts.outDir, toolResult: dl, defaultBaseName: base }) };
  }
  const paths = opts.paths || opts.path || opts.positionals[0];
  if (!paths) {
    throw new StitchCliError('STITCH_BAD_ARGS', 'Usage (V2): stitch-cli download --project <id> --path <vfsPath> --out-dir <dir>');
  }
  return runPullCommand(ctx, { ...opts, paths });
}
