import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { runCli } from './stitch-cli.mjs';

const SAMPLE_PNG_B64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64');
const HUGE_HTML = '\uFEFF<!DOCTYPE html><html><body>' + '<section>Stitch Card</section>'.repeat(1800) + '</body></html>';

function startWorkflowMockServer() {
  const callCounts = new Map();
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    const tool = body?.params?.name;
    const args = body?.params?.arguments || {};
    callCounts.set(tool, (callCounts.get(tool) || 0) + 1);

    const reply = (parsed, imageBlocks = []) => {
      const content = [];
      if (parsed !== null) content.push({ type: 'text', text: JSON.stringify(parsed) });
      for (const img of imageBlocks) content.push(img);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content } }));
    };

    if (tool === 'conversation_send_message' || tool === 'generate_screen_from_text') {
      await new Promise((r) => setTimeout(r, 260));
      reply({ status: 'COMPLETED' });
      return;
    }
    if (tool === 'file_list') {
      reply({ files: [
        { path: 'DESIGN.md', isDirectory: false, mimeType: 'text/markdown' },
        { path: 'screens/home/index.html', isDirectory: false, mimeType: 'text/html' },
        { path: 'assets', isDirectory: true },
      ] });
      return;
    }
    if (tool === 'file_get') {
      if (args.paths?.includes('evil')) {
        reply({ files: [{ path: '../../outside-escape.html', content: 'bad', mimeType: 'text/html' }] });
        return;
      }
      reply({ files: [
        { path: 'DESIGN.md', content: '\uFEFF# Design Tokens\n', mimeType: 'text/markdown' },
        { path: 'file:///workspace/screens/home/index.html', content: HUGE_HTML, mimeType: 'text/html' },
      ] });
      return;
    }
    if (tool === 'file_render') {
      reply({ mimeType: 'image/webp', widthPx: args.widthPx, heightPx: 900 }, [{ type: 'image', mimeType: 'image/webp', data: SAMPLE_PNG_B64 }]);
      return;
    }
    if (tool === 'list_screens') {
      reply({ screens: [{
        name: `projects/${args.projectId}/screens/s1`,
        title: 'Hero Dashboard',
        htmlCode: { name: `projects/${args.projectId}/files/f_html`, mimeType: 'text/html' },
        screenshot: { name: `projects/${args.projectId}/files/f_img`, mimeType: 'png' },
      }] });
      return;
    }
    if (tool === 'download_file') {
      if (String(args.name).endsWith('f_html')) reply({ html: HUGE_HTML });
      else reply({ image: SAMPLE_PNG_B64, imageMetadata: { mimeType: 'image/png' } });
      return;
    }
    res.writeHead(404).end();
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ baseUrl: `http://127.0.0.1:${port}`, callCounts, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

async function execCli(argv, env) {
  let out = '';
  let err = '';
  const code = await runCli(argv, { env, stdout: (s) => { out += s; }, stderr: (s) => { err += s; } });
  return { code, out, err };
}

test('V2/V1 pull & call --out-dir write zero-BOM UTF-8 + binary images without stdout bloat, blocking path traversal', async () => {
  const srv = await startWorkflowMockServer();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stitch-pull-'));
  try {
    const env = { STITCH_API_KEY: 'mock-wf-key', STITCH_BASE_URL: srv.baseUrl };
    const v2Out = path.join(tmp, 'v2');
    const pullV2 = await execCli(['pull', '--project', 'projects/101', '--out-dir', v2Out, '--render-width', '1280', '--json'], env);
    assert.equal(pullV2.code, 0);
    assert.ok(pullV2.out.length < 1500, `Expected compact stdout, got ${pullV2.out.length} bytes`);

    const htmlBuf = fs.readFileSync(path.join(v2Out, 'screens/home/index.html'));
    assert.notDeepEqual([...htmlBuf.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'Must write UTF-8 without BOM');
    assert.ok(htmlBuf.toString('utf8').startsWith('<!DOCTYPE html>'));
    assert.equal(fs.readFileSync(path.join(v2Out, 'screens/home/index.webp')).byteLength, 8);

    const compactCall = await execCli(['call', 'file_get', '--json', '{"projectId":"101","paths":["screens/home/index.html"]}', '--format', 'json'], env);
    assert.equal(compactCall.code, 0);
    assert.ok(compactCall.out.length < 1500, 'Inline huge HTML without --out-dir must be truncated against bloat');

    const v1Out = path.join(tmp, 'v1');
    const pullV1 = await execCli(['--api', 'v1', 'pull', '--project', '202', '--out-dir', v1Out, '--json'], env);
    assert.equal(pullV1.code, 0);
    assert.ok(fs.existsSync(path.join(v1Out, 'hero-dashboard.html')));
    assert.equal(fs.readFileSync(path.join(v1Out, 'hero-dashboard.png')).byteLength, 8);

    const escapeRes = await execCli(['download', '--project', '101', '--path', 'evil', '--out-dir', path.join(tmp, 'safe')], env);
    assert.equal(escapeRes.code, 1);
    assert.match(escapeRes.err, /STITCH_BAD_PATH/);
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Generation timeout does NOT auto-retry mutating V2 or V1 generation calls', async () => {
  const srv = await startWorkflowMockServer();
  try {
    const env = { STITCH_API_KEY: 'mock-timeout-key', STITCH_BASE_URL: srv.baseUrl };
    const v2Send = await execCli(['send', '--project', '101', '--prompt', 'Create fintech dashboard', '--timeout-ms', '70', '--json'], env);
    assert.equal(v2Send.code, 1);
    assert.equal(srv.callCounts.get('conversation_send_message'), 1, 'Must NOT retry conversation_send_message');
    const errV2 = JSON.parse(v2Send.err);
    assert.equal(errV2.code, 'STITCH_TIMEOUT');
    assert.equal(errV2.mutatingGeneration, true);
    assert.equal(errV2.retried, false);
    assert.match(errV2.recoveryHint, /messages.*canvas/);

    const v1Send = await execCli(['--api', 'v1', 'send', '--project', '202', '--prompt', 'Create login page', '--timeout-ms', '70', '--json'], env);
    assert.equal(v1Send.code, 1);
    assert.equal(srv.callCounts.get('generate_screen_from_text'), 1, 'Must NOT retry generate_screen_from_text');
  } finally {
    await srv.close();
  }
});
