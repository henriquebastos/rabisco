#!/usr/bin/env node

// Spoken requests: the server names what the pointer circled, the selection,
// or the shape under the pointer, for the window of one dictation.

import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import assert from 'node:assert/strict';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');
const port = 33457;
const base = `http://127.0.0.1:${port}`;

const server = spawn(process.execPath, [join(repoRoot, 'dist', 'server.js')], {
  cwd: repoRoot,
  env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', LOG_LEVEL: 'error', EXCALIDRAW_DATA_DIR: '' },
  stdio: ['ignore', 'pipe', 'pipe']
});
process.on('exit', () => { try { server.kill(); } catch {} });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const deadline = Date.now() + 5000;
let healthy = false;
while (Date.now() < deadline && !healthy) {
  try { healthy = (await fetch(`${base}/health`)).ok; } catch { await sleep(100); }
}
assert(healthy, 'Server failed to start in time');

const post = async (path, body) => {
  const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json() };
};

try {
  // Two shapes side by side: A at (0..100, 0..60), B at (300..400, 0..60).
  await post('/api/elements/batch', { elements: [
    { id: 'A', type: 'rectangle', x: 0, y: 0, width: 100, height: 60, text: 'escuta' },
    { id: 'B', type: 'rectangle', x: 300, y: 0, width: 100, height: 60, text: 'anchor' }
  ] });

  const tab = new WebSocket(`ws://127.0.0.1:${port}`);
  await new Promise((r) => tab.on('open', r));
  const send = (msg) => tab.send(JSON.stringify(msg));
  const pointer = (x, y, at) => send({ type: 'pointer_updated', x, y, at, button: 'up' });

  // Focus: unknown until the tab reports it.
  assert.equal((await (await fetch(`${base}/api/focus`)).json()).focused, false);
  send({ type: 'focus_updated', focused: true, visible: true });
  await sleep(50);
  assert.equal((await (await fetch(`${base}/api/focus`)).json()).focused, true, 'focused tab');

  // 1. Hover: the pointer rests on B for the whole window.
  let t = Date.now();
  pointer(350, 30, t - 5000);
  await sleep(50);
  let r = await post('/api/requests', { text: 'pinta esse de verde', since: t - 1000, until: t });
  assert.equal(r.status, 201);
  assert.equal(r.json.request.pointing.via, 'hover', 'a pointer at rest names the shape under it');
  assert.deepEqual(r.json.request.pointing.target.map((e) => e.id), ['B']);
  assert.equal(r.json.request.pointing.target[0].label, 'anchor');

  // 2. Selection beats hover.
  send({ type: 'selection_updated', selectedElementIds: ['A'] });
  await sleep(50);
  r = await post('/api/requests', { text: 'alinha esse', since: t - 1000, until: t });
  assert.equal(r.json.request.pointing.via, 'selection');
  assert.deepEqual(r.json.request.pointing.target.map((e) => e.id), ['A']);
  assert.deepEqual(r.json.request.pointing.hovered.map((e) => e.id), ['B'], 'hover stays a candidate');

  // 3. A mouse loop around A beats the selection of B.
  // The pointer rests left of A first, so the jump to the loop start
  // crosses A's centre; the loop must still count.
  send({ type: 'selection_updated', selectedElementIds: ['B'] });
  t = Date.now() + 10_000;
  pointer(-200, 30, t - 100);
  for (let i = 0; i <= 24; i++) {
    const a = (i / 24) * 2 * Math.PI;
    pointer(50 + 90 * Math.cos(a), 30 + 60 * Math.sin(a), t + i * 50);
  }
  await sleep(100);
  r = await post('/api/requests', { text: 'o que é isso aqui?', since: t, until: t + 24 * 50 });
  assert.equal(r.json.request.pointing.via, 'circle', 'a loop names the shape it goes around');
  assert.deepEqual(r.json.request.pointing.target.map((e) => e.id), ['A']);
  assert.ok(!r.json.request.pointing.circled.some((e) => e.id === 'B'), 'B is outside the loop');

  // 4. A pass beside A is not a circle.
  t += 5000;
  for (let i = 0; i <= 10; i++) pointer(-50 + i * 20, 100, t + i * 50);
  await sleep(100);
  r = await post('/api/requests', { text: 'e isto', since: t, until: t + 500 });
  assert.notEqual(r.json.request.pointing.via, 'circle', 'a straight pass is not a circle');

  // 4b. A pencil stroke around B beats a mouse loop around A of the same size,
  // which the window can catch from a gesture just before the dictation.
  const now = Date.now();
  for (let i = 0; i <= 24; i++) {
    const a = (i / 24) * 2 * Math.PI;
    pointer(50 + 90 * Math.cos(a), 30 + 60 * Math.sin(a), now + i * 20);
  }
  const ring = Array.from({ length: 25 }, (_, i) => {
    const a = (i / 24) * 2 * Math.PI;
    return [90 * Math.cos(a), 60 * Math.sin(a)];
  });
  await post('/api/elements', { id: 'ring', type: 'freedraw', x: 350, y: 30, points: ring });
  await sleep(100);
  r = await post('/api/requests', { text: 'apaga esse', since: now - 100, until: Date.now() + 1000 });
  assert.ok(r.json.request.pointing.circled.some((e) => e.id === 'A'), 'the mouse loop around A counts too');
  assert.equal(r.json.request.pointing.via, 'circle');
  assert.deepEqual(r.json.request.pointing.target.map((e) => e.id), ['B'], 'a pencil circle wins over a mouse loop');
  await fetch(`${base}/api/elements/ring`, { method: 'DELETE' });

  // 5. The request list and the focus image.
  const list = await (await fetch(`${base}/api/requests?after=2`)).json();
  assert.deepEqual(list.requests.map((q) => q.id), [3, 4, 5]);
  const img = await fetch(`${base}/api/requests/3/image`);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  const png = Buffer.from(await img.arrayBuffer());
  assert.equal(png.subarray(1, 4).toString(), 'PNG');

  // 6. Bad input.
  assert.equal((await post('/api/requests', { text: '', since: t })).status, 400);
  assert.equal((await post('/api/requests', { text: 'x', since: t + 10, until: t })).status, 400);

  tab.close();
  console.log('pointing checks passed');
} finally {
  server.kill();
}
