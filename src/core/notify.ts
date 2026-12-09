// Tell the agent session that owns the drawing that a spoken request arrived.
//
// The canvas server keeps the request. The message only wakes the owner and
// gives it enough to start; `rabisco next` gives the full request and image.
// The message goes through the pi-intercom CLI, which talks to the local
// broker. RABISCO_INTERCOM_CLI names the CLI file; Node runs it.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const NOTIFY_TIMEOUT_MS = 10_000;

export type NotifyResult =
  | { status: 'sent'; to: string }
  | { status: 'skipped'; reason: string }
  | { status: 'failed'; to: string; error: string };

export function intercomCli(): string {
  return process.env.RABISCO_INTERCOM_CLI?.trim()
    || join(homedir(), '.pi', 'agent', 'npm', 'node_modules', 'pi-intercom', 'cli.mjs');
}

export function notifyOwner(owner: string | null, text: string): Promise<NotifyResult> {
  if (!owner) return Promise.resolve({ status: 'skipped', reason: 'the drawing has no owner session' });
  const cli = intercomCli();
  if (!existsSync(cli)) return Promise.resolve({ status: 'skipped', reason: `no intercom CLI at ${cli}` });
  const args = [cli, 'send', '--to', owner, '--text', text, '--name', 'rabisco'];
  return new Promise((resolve) => {
    execFile(process.execPath, args, { timeout: NOTIFY_TIMEOUT_MS }, (error, _stdout, stderr) => {
      if (error) {
        const detail = String(stderr).trim().split('\n').pop() || error.message;
        resolve({ status: 'failed', to: owner, error: detail });
      } else {
        resolve({ status: 'sent', to: owner });
      }
    });
  });
}
