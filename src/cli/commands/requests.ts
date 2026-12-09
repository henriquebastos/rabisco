// Spoken requests: a dictation sink records them with `ask`; the agent that
// owns the drawing takes them with `next`; `owner` names that agent.

import fs from 'fs';
import os from 'os';
import path from 'path';
import { parseArgs, readStdin, CliUsageError } from '../args.js';
import { printJson } from '../util.js';
import { EXPRESS_SERVER_URL } from '../../core/config.js';
import { ensureCanvasRunning } from '../../core/spawn.js';

// A circle or a selection often comes just before the hotkey, so the window
// of a request starts this long before the dictation.
const DEFAULT_LEAD_MS = 2000;

async function call(route: string, init?: RequestInit): Promise<any> {
  let response: Response;
  try {
    response = await fetch(`${EXPRESS_SERVER_URL}${route}`, init);
  } catch (error) {
    const unreachable = new Error(`Canvas server is not reachable at ${EXPRESS_SERVER_URL}: ${(error as Error).message}`);
    (unreachable as any).code = 'CANVAS_UNREACHABLE';
    throw unreachable;
  }
  const data = await response.json().catch(() => null) as any;
  if (!response.ok) throw new Error(data?.error || `HTTP ${response.status} ${response.statusText}`);
  return data;
}

function epochMs(value: string | boolean | string[] | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new CliUsageError(`--${flag} must be epoch milliseconds`);
  return n;
}

// ask: record the text of one dictation. No auto-start: a dictation sink must
// fail fast when the canvas is not running.
export async function ask(argv: string[]): Promise<void> {
  const { positionals, flags } = parseArgs(argv, {
    since: { takesValue: true },
    until: { takesValue: true },
    lead: { takesValue: true }
  });
  const text = (positionals.length > 0 ? positionals.join(' ') : await readStdin()).trim();
  if (!text) throw new CliUsageError('No text (pass it as arguments or on stdin)');
  const until = epochMs(flags.until, 'until') ?? Date.now();
  const lead = flags.lead === undefined ? DEFAULT_LEAD_MS : Number(flags.lead);
  if (!Number.isFinite(lead) || lead < 0) throw new CliUsageError('--lead must be milliseconds');
  const since = (epochMs(flags.since, 'since') ?? until) - lead;
  const data = await call('/api/requests', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, since: Math.max(1, since), until })
  });
  const { id, pointing } = data.request;
  printJson({ success: true, id, via: pointing.via, target: pointing.target, owner: data.owner });
}

// next: take the oldest pending request and save the image of its area.
export async function next(argv: string[]): Promise<void> {
  const { flags } = parseArgs(argv, { image: { takesValue: true }, 'no-image': { takesValue: false } });
  await ensureCanvasRunning();
  const data = await call('/api/requests/next', { method: 'POST' });
  const request = data.request;
  if (!request) {
    printJson({ success: true, request: null, pending: 0 });
    return;
  }
  let image: string | null = null;
  if (!flags['no-image']) {
    image = typeof flags.image === 'string'
      ? path.resolve(flags.image)
      : path.join(os.tmpdir(), 'rabisco', `request-${request.id}.png`);
    const response = await fetch(`${EXPRESS_SERVER_URL}/api/requests/${request.id}/image`);
    if (response.ok) {
      fs.mkdirSync(path.dirname(image), { recursive: true });
      fs.writeFileSync(image, Buffer.from(await response.arrayBuffer()));
    } else {
      process.stderr.write(`No image for request ${request.id}: HTTP ${response.status}\n`);
      image = null;
    }
  }
  const { trail, ...pointing } = request.pointing;
  printJson({
    success: true,
    request: { ...request, pointing: { ...pointing, trailSamples: trail.length } },
    image,
    pending: data.pending
  });
}

// owner: show or set the agent session that gets the requests.
export async function owner(argv: string[]): Promise<void> {
  const { positionals, flags } = parseArgs(argv, { clear: { takesValue: false } });
  await ensureCanvasRunning();
  if (flags.clear || positionals.length > 0) {
    const value = flags.clear ? null : positionals.join(' ');
    printJson(await call('/api/owner', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ owner: value })
    }));
    return;
  }
  printJson(await call('/api/owner'));
}
