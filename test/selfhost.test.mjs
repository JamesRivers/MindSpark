// The self-hosted cloud server is deliberately tiny, but three of its choices
// are load-bearing and easy to "fix" into breakage:
//   - /healthz must be 404, or the client switches to SQLite mode and hides
//     GitHub sign-in;
//   - /config.js must carry the deployment's OAuth origin and repo;
//   - index.html must load config.js before app.js.
// This boots the real server (no mocks) and pins those contracts.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 18100 + Math.floor(Math.random() * 700);
const BASE = `http://127.0.0.1:${PORT}`;
const SHARE_DIR = mkdtempSync(join(tmpdir(), 'mindspark-share-'));
let child;

async function waitFor(url, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url);
      if (r.status) return r;
    } catch { /* not listening yet */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('server did not start');
}

before(async () => {
  child = spawn(process.execPath, [join(ROOT, 'selfhost', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      APP_ORIGIN: 'https://maps.example.com',
      GITHUB_CLIENT_ID: 'client-id',
      GITHUB_CLIENT_SECRET: 'client-secret',
      DEFAULT_REPO: 'acme/mindspark-maps',
      ALLOWED_GITHUB_LOGINS: 'alice,bob',
      SHARE_DIR
    },
    stdio: 'ignore'
  });
  await waitFor(`${BASE}/status`);
});

after(() => { try { child.kill('SIGTERM'); } catch {} try { rmSync(SHARE_DIR, { recursive: true, force: true }); } catch {} });

describe('selfhost server', () => {
  test('/healthz is 404 so the client selects GitHub-backed storage', async () => {
    const r = await fetch(`${BASE}/healthz`);
    assert.equal(r.status, 404);
  });

  test('/status reports cloud mode and never leaks the secret', async () => {
    const r = await fetch(`${BASE}/status`);
    const j = await r.json();
    assert.equal(j.ok, true);
    assert.equal(j.mode, 'selfhost-cloud');
    assert.equal(j.storage, 'github-repo');
    assert.equal(j.oauth, true);
    assert.equal(j.repo, 'acme/mindspark-maps');
    assert.equal(j.allowlist, true);
    assert.equal(j.share, 'file');
    assert.equal(JSON.stringify(j).includes('client-secret'), false);
  });

  test('/config.js points OAuth and maps at this deployment', async () => {
    const text = await (await fetch(`${BASE}/config.js`)).text();
    const json = JSON.parse(text.replace(/^window\.MINDSPARK_CONFIG=/, '').replace(/;\s*$/, ''));
    assert.equal(json.defaultRepo, 'acme/mindspark-maps');
    assert.equal(json.collab, false);
    assert.equal(json.llmProxy, 'https://maps.example.com/api/llm/opencode');
    assert.deepEqual(json.oauth, {
      clientId: 'client-id',
      workerUrl: 'https://maps.example.com',
      appOrigin: 'https://maps.example.com'
    });
  });

  test('index.html loads config.js before app.js, with cache-busting versions', async () => {
    const html = await (await fetch(`${BASE}/`)).text();
    const cfg = html.indexOf('<script src="./config.js"></script>');
    const app = html.indexOf('<script src="./app.js?v=');
    assert.ok(cfg !== -1, 'config script tag injected');
    assert.ok(app !== -1, 'app script tag is versioned');
    assert.ok(cfg < app, 'config runs before the app');
    assert.match(html, /href="\.\/styles\.css\?v=/);
    assert.match(html, /src="\.\/templates\.js\?v=/);
  });

  test('a callback without a code renders the failure page, not a token', async () => {
    const r = await fetch(`${BASE}/callback`);
    assert.equal(r.status, 400);
    const html = await r.text();
    assert.match(html, /missing_code/);
    assert.equal(html.includes('access_token'), false);
  });

  test('path traversal cannot escape public/', async () => {
    const r = await fetch(`${BASE}/..%2fselfhost%2fserver.js`);
    assert.ok(r.status === 403 || r.status === 404);
    const body = await r.text();
    assert.equal(body.includes('GITHUB_CLIENT_SECRET'), false);
  });

  test('OpenCode proxy refuses unknown paths and missing keys without contacting upstream', async () => {
    const unknown = await fetch(`${BASE}/api/llm/opencode/anything`);
    assert.equal(unknown.status, 404);

    const noKey = await fetch(`${BASE}/api/llm/opencode/openai/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    });
    assert.equal(noKey.status, 401);
    const body = await noKey.text();
    assert.equal(body.includes('client-secret'), false);
  });

  test('OpenCode proxy refuses another origin and non-POST methods', async () => {
    const cross = await fetch(`${BASE}/api/llm/opencode/openai/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'origin': 'https://evil.example', 'authorization': 'Bearer oc_sk_x' },
      body: '{}'
    });
    assert.equal(cross.status, 403);

    const get = await fetch(`${BASE}/api/llm/opencode/openai/v1/chat/completions`);
    assert.equal(get.status, 405);
  });
});

describe('short share links', () => {
  const payload = () => ({ v: 1, title: 'Short share', color: '#e0613a', rootId: 'r',
    nodes: { r: { id: 'r', text: 'Root', parent: null } },
    stickies: { s1: { id: 's1', text: 'note', x: 0, y: 0, w: 240, h: 160, z: 1, color: '#fff7b0' } },
    groups: [{ id: 'g1', x: 0, y: 0, w: 360, h: 240, label: 'Group' }] });

  test('a map can be stored and fetched by an 8-character id', async () => {
    const body = payload();
    const r = await fetch(`${BASE}/api/share`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
    });
    assert.equal(r.status, 201);
    const { id } = await r.json();
    assert.match(id, /^[A-Za-z0-9_-]{6,32}$/);
    const g = await fetch(`${BASE}/api/share/${id}`);
    assert.equal(g.status, 200);
    assert.deepEqual(await g.json(), body);
  });

  test('rejects non-map JSON and unknown ids', async () => {
    const bad = await fetch(`${BASE}/api/share`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hello: 'world' })
    });
    assert.equal(bad.status, 400);
    const missing = await fetch(`${BASE}/api/share/doesnotexist`);
    assert.equal(missing.status, 404);
  });
});
