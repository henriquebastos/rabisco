#!/usr/bin/env node

// Spoken requests end to end through the CLI: `ask` records a dictation,
// the server wakes the owner session through the intercom CLI, and `next`
// hands the oldest pending request and its image to the agent.

import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import assert from 'node:assert/strict';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');
const bin = join(repoRoot, 'dist', 'bin.js');
const port = 33458;
const url = `http://127.0.0.1:${port}`;
const work = mkdtempSync(join(tmpdir(), 'rabisco-requests-'));

// A stand-in for the pi-intercom CLI: it records each call, and it fails for
// the session "gone", as the real CLI does for an unknown session.
const calls = join(work, 'intercom-calls.jsonl');
const fakeIntercom = join(work, 'intercom.mjs');
writeFileSync(fakeIntercom, `
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n');
if (args[args.indexOf('--to') + 1] === 'gone') { console.error('no session named gone'); process.exit(1); }
`);

const server = spawn(process.execPath, [join(repoRoot, 'dist', 'server.js')], {
  cwd: repoRoot,
  env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', LOG_LEVEL: 'error', EXCALIDRAW_DATA_DIR: '', RABISCO_INTERCOM_CLI: fakeIntercom, RABISCO_OWNER: '' },
  stdio: ['ignore', 'pipe', 'pipe']
});
process.on('exit', () => { try { server.kill(); } catch {} });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const deadline = Date.now() + 5000;
let healthy = false;
while (Date.now() < deadline && !healthy) {
  try { healthy = (await fetch(`${url}/health`)).ok; } catch { await sleep(100); }
}
assert(healthy, 'Server failed to start in time');

const cli = (args, input, target = url) => {
  const run = spawnSync(process.execPath, [bin, '--url', target, ...args], {
    input: input ?? '', encoding: 'utf8', env: { ...process.env, EXCALIDRAW_NO_AUTOSTART: '1' }, timeout: 15000
  });
  let json = null;
  try { json = JSON.parse(run.stdout); } catch {}
  return { code: run.status, json, stdout: run.stdout, stderr: run.stderr };
};
const intercomCalls = () => existsSync(calls)
  ? readFileSync(calls, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
const until = async (check, what) => {
  const end = Date.now() + 5000;
  while (Date.now() < end) { if (await check()) return; await sleep(50); }
  assert.fail(`timed out waiting for ${what}`);
};
const request = async (id) => (await (await fetch(`${url}/api/requests/${id}`)).json()).request;

try {
  await fetch(`${url}/api/elements/batch`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ elements: [
      { id: 'A', type: 'rectangle', x: 0, y: 0, width: 100, height: 60, text: 'escuta' },
      { id: 'B', type: 'rectangle', x: 300, y: 0, width: 100, height: 60, text: 'anchor' }
    ] })
  });
  const tab = new WebSocket(`ws://127.0.0.1:${port}`);
  await new Promise((r) => tab.on('open', r));
  tab.send(JSON.stringify({ type: 'pointer_updated', x: 350, y: 30, at: Date.now() - 500, button: 'up' }));
  await sleep(50);

  // 1. Owner: none at start, then a session name.
  assert.equal(cli(['owner']).json.owner, null);
  assert.equal(cli(['owner', 'drawing-session']).json.owner, 'drawing-session');

  // 2. ask: the text on stdin, the target from the pointer, the owner woken.
  const since = Date.now() - 200;
  let r = cli(['ask', '--since', String(since)], 'pinta esse de verde');
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.id, 1);
  assert.equal(r.json.via, 'hover');
  assert.deepEqual(r.json.target.map((e) => e.label), ['anchor']);
  assert.equal(r.json.owner, 'drawing-session');
  await until(() => intercomCalls().length === 1, 'the wake message');
  const [wake] = intercomCalls();
  assert.equal(wake[0], 'send');
  assert.equal(wake[wake.indexOf('--to') + 1], 'drawing-session');
  const message = wake[wake.indexOf('--text') + 1];
  assert.match(message, /request 1: "pinta esse de verde"/);
  assert.match(message, /"anchor" rectangle B \(hover\)/);
  assert.match(message, /rabisco next/);
  await until(async () => (await request(1)).notify?.status === 'sent', 'notify status sent');
  const stored = await request(1);
  assert.equal(stored.since, since - 2000, 'the default lead moves the window back 2 s');

  // 3. A second request, with the text as arguments and no lead.
  r = cli(['ask', '--lead', '0', 'e', 'esse', 'aqui?']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal((await request(2)).text, 'e esse aqui?');

  // 4. next: oldest first, marked taken, with an image; then nothing left.
  const image = join(work, 'req.png');
  r = cli(['next', '--image', image]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.request.id, 1);
  assert.equal(r.json.request.status, 'taken');
  assert.equal(r.json.pending, 1);
  assert.equal(r.json.image, image);
  assert.equal(readFileSync(image).subarray(1, 4).toString(), 'PNG');
  assert.equal(r.json.request.pointing.trail, undefined, 'the trail stays out of the output');
  r = cli(['next', '--no-image']);
  assert.equal(r.json.request.id, 2);
  assert.equal(r.json.image, null);
  r = cli(['next']);
  assert.equal(r.json.request, null);

  // 5. A failed wake and no owner: the request is still kept.
  cli(['owner', 'gone']);
  assert.equal(cli(['ask', 'x']).code, 0);
  await until(async () => (await request(3)).notify?.status === 'failed', 'notify status failed');
  assert.match((await request(3)).notify.error, /no session named gone/);
  assert.equal(cli(['owner', '--clear']).json.owner, null);
  assert.equal(cli(['ask', 'y']).code, 0);
  await until(async () => (await request(4)).notify?.status === 'skipped', 'notify status skipped');

  // 6. Errors: no text is a usage error; no server fails fast with exit 3.
  assert.equal(cli(['ask'], '  ').code, 2);
  const started = Date.now();
  assert.equal(cli(['ask', 'z'], '', 'http://127.0.0.1:9').code, 3);
  assert.ok(Date.now() - started < 3000, 'an unreachable canvas fails fast');

  tab.close();
  console.log('request checks passed');
} finally {
  server.kill();
  rmSync(work, { recursive: true, force: true });
}
