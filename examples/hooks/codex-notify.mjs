#!/usr/bin/env node
// Codex notify hook: capture the rollout for the Codex thread that emitted the
// notify event as an osc.ambient-work-record.v1 record without blocking Codex.
// Register from ~/.codex/config.toml with:
//   notify = ["node", "/absolute/path/to/open-scaffold/examples/hooks/codex-notify.mjs"]

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..', '..');
const distCli = join(repoRoot, 'dist', 'cli.js');
const tsxLoader = join(repoRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs');

let event = {};
try {
  event = JSON.parse(process.argv[2] ?? '{}');
} catch {
  process.exit(0);
}

if (!event || typeof event !== 'object' || Array.isArray(event)) process.exit(0);

// Only act on turn-complete / end-style events; ignore the rest.
if (typeof event.type === 'string' && event.type && !/turn-complete|complete|end/.test(event.type)) process.exit(0);

function nestedString(source, keys) {
  if (!source || typeof source !== 'object') return null;
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return nestedString(source.payload, keys);
}

function isDirectory(path) {
  try {
    return existsSync(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function findRolloutByThreadId(dir, threadId) {
  if (!existsSync(dir)) return null;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const candidate = findRolloutByThreadId(full, threadId);
      if (candidate) return candidate;
    } else if (
      entry.isFile() &&
      entry.name.startsWith('rollout-') &&
      entry.name.endsWith('.jsonl') &&
      entry.name.includes(threadId)
    ) {
      return full;
    }
  }
  return null;
}

const threadId = nestedString(event, ['thread-id', 'thread_id', 'threadId', 'session_id', 'sessionId']);
if (!threadId) process.exit(0);

const configuredCodexHome = process.env.CODEX_HOME?.trim();
const codexHome = configuredCodexHome || join(homedir(), '.codex');
const rollout = findRolloutByThreadId(join(codexHome, 'sessions'), threadId);
if (!rollout) process.exit(0);

function findOscRoot(start) {
  let current = resolve(start);
  while (true) {
    if (isDirectory(join(current, '.osc'))) return current;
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

const eventCwd = nestedString(event, ['cwd', 'workdir', 'working_directory', 'workingDirectory']);
const captureStart = eventCwd && isDirectory(eventCwd) ? eventCwd : process.cwd();
const oscRoot = findOscRoot(captureStart);
// Never drop an unignored ambient-record.json into an unrelated project or an .osc/ without state/ ignored.
if (!oscRoot) process.exit(0);
const derivedRunId = basename(rollout || 'session').replace(/\.jsonl$/i, '') || 'session';
const safeRunId = derivedRunId.replace(/[^A-Za-z0-9._-]/g, '_') || 'session';
if (!isDestinationIgnored(oscRoot, `.osc/state/ambient/${safeRunId}.json`)) process.exit(0);

const cliArgs = existsSync(distCli)
  ? [distCli]
  : existsSync(tsxLoader)
    ? ['--import', tsxLoader, join(repoRoot, 'src', 'cli.ts')]
    : null;
if (!cliArgs) process.exit(0);

spawnSync(process.execPath, [
  ...cliArgs,
  'capture',
  '--from', 'codex',
  '--transcript', rollout,
  '--repo', oscRoot,
  '--hook-safe',
], { stdio: 'ignore', timeout: 30_000, cwd: oscRoot });

process.exit(0);
