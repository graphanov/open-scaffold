#!/usr/bin/env node
// Claude Code SessionEnd (or Stop) hook: turn a finished session into an
// osc.ambient-work-record.v1 record by calling `osc capture --from claude-code`.
// Promoted from examples/spikes/ambient-hook.mjs (plan 170) to drive the product
// command instead of the spike extractor.
//
// Claude Code feeds hook JSON on stdin including transcript_path, session_id, and cwd.
// Records land under .osc/state/ambient/<session-id>.json, which .osc/.gitignore
// ignores via state/.
// Owner-scoped registration (.claude/settings.local.json, gitignored):
//   { "hooks": { "SessionEnd": [ { "hooks": [ { "type": "command",
//     "command": "node examples/hooks/ambient-hook.mjs" } ] } ] } }
//
// The hook never blocks or fails the session: every exit is 0, and capture is invoked
// with --hook-safe so even a malformed transcript records nothing rather than erroring.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// examples/hooks -> repo root -> dist/cli.js (built) with a src fallback via tsx.
const repoRoot = join(here, '..', '..');
const distCli = join(repoRoot, 'dist', 'cli.js');
const tsxLoader = join(repoRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs');

let payload = {};
try {
  const stdin = await new Promise((resolvePromise) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', () => resolvePromise(data));
    process.stdin.on('error', () => resolvePromise(data));
  });
  payload = JSON.parse(stdin);
} catch {
  // Malformed or missing hook payload: nothing to record, never break the session.
  process.exit(0);
}

if (!payload || typeof payload !== 'object' || Array.isArray(payload)) process.exit(0);

const transcript = typeof payload.transcript_path === 'string' ? payload.transcript_path : '';
const sessionId = typeof payload.session_id === 'string' && payload.session_id.trim() ? payload.session_id.trim() : 'unknown-session';

function nearestScaffoldRoot(start) {
  let current = resolve(typeof start === 'string' && start.trim() ? start : process.cwd());
  while (true) {
    if (existsSync(join(current, '.osc'))) return current;
    if (existsSync(join(current, '.git'))) return null;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function isDestinationIgnored(oscRoot, targetRelPath) {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', LANG: 'C' };
  const inside = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: oscRoot, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
  if (!inside.error && inside.status === 0 && inside.stdout.trim() === 'true') {
    // Omit --no-index so already-tracked files matching an ignore rule are NOT treated as safely ignorable.
    const ignored = spawnSync('git', ['check-ignore', '-q', '--', targetRelPath], { cwd: oscRoot, env, stdio: 'ignore' });
    return !ignored.error && ignored.status === 0;
  }
  const confirmedNotGit = !inside.error && inside.status === 128 && /not a git repository/i.test(inside.stderr ?? '');
  if (!confirmedNotGit) return false;
  try {
    const ignoreFile = join(oscRoot, '.osc', '.gitignore');
    return existsSync(ignoreFile) && /^\s*state\/\s*$/m.test(readFileSync(ignoreFile, 'utf8'));
  } catch {
    return false;
  }
}

const cwd = nearestScaffoldRoot(payload.cwd || process.cwd());
// Never drop an unignored ambient-record.json into an unrelated project or an .osc/ without state/ ignored.
if (!cwd) process.exit(0);
const safeSessionId = sessionId.replace(/[^A-Za-z0-9._-]/g, '_') || 'session';
if (!isDestinationIgnored(cwd, `.osc/state/ambient/${safeSessionId}.json`)) process.exit(0);

if (!transcript || !existsSync(transcript)) process.exit(0);

const cliArgs = existsSync(distCli)
  ? [distCli]
  : existsSync(tsxLoader)
    ? ['--import', tsxLoader, join(repoRoot, 'src', 'cli.ts')]
    : null;
if (!cliArgs) process.exit(0);

spawnSync(process.execPath, [
  ...cliArgs,
  'capture',
  '--from', 'claude-code',
  '--transcript', transcript,
  '--session-id', sessionId,
  '--repo', cwd,
  '--hook-safe',
], { stdio: 'ignore', timeout: 30_000, cwd });

process.exit(0);
