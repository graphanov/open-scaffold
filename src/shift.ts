import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { assertScaffoldWriteDestination } from './init.js';
import { assertNoSymlinkComponents, isInside, writeFileUnder } from './path-safety.js';
import { redactLocalText, redactPacketText, redactSecrets } from './redaction.js';

export const SHIFT_HANDOVER_SCHEMA = 'open-scaffold.shift-handover.v1';
export const CHECK_RECEIPT_SCHEMA = 'open-scaffold.check-receipt.v1';
export const FINGERPRINT_SCOPE_VERSION = 2;

const DEFAULT_BRANCHES = new Set(['main', 'master']);
const DEFAULT_CHECK_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_CHECK_TAIL_CHARS = 1000;
const MAX_CHECK_TAIL_LINES = 12;
const MAX_UNTRACKED_HASH_BYTES = 16 * 1024 * 1024;
const MAX_REPLAY_ARGV_CHARS = 1024;
const MAX_SUBMODULE_DEPTH = 4;
const OBSERVE_DEADLINE_MS = 8_000;
const OBSERVE_MAX_BYTES = 32 * 1024 * 1024;
const GIT_OID_PATTERN = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;

export type ShiftNoteSource = 'branch_file' | 'default_direct' | 'default_fallback' | 'none';
export type SnapshotStatus =
  | 'unchanged'
  | 'handover_only_changed'
  | 'changed'
  | 'head_moved'
  | 'mutated_during_run'
  | 'branch_mismatch'
  | 'unknown';

export interface ObservedGitState {
  is_git_repo: boolean;
  branch: string | null;
  is_default_branch: boolean;
  head_sha: string | null;
  head_short: string | null;
  head_subject: string | null;
  dirty_count: number | null;
  dirty_files: string[];
  status_ok?: boolean;
  diff_stat: string | null;
  working_tree_fingerprint: string | null;
  handover_scope_path?: string | null;
  non_handover_fingerprint?: string | null;
  identity_ok?: boolean;
  observation_ok?: boolean;
}

export interface ParsedShiftHandover {
  state: string;
  decisions: string[];
  dead_ends: string[];
  verified: string[];
  next_step: string;
}

export interface ShiftHandoverState {
  present: boolean;
  path: string;
  branch: string | null;
  is_branch_scoped: boolean;
  note_source?: ShiftNoteSource;
  sections: ParsedShiftHandover;
}

export interface WriteShiftHandoverOptions {
  state?: string;
  decisions?: string[];
  deadEnds?: string[];
  verified?: string[];
  nextStep?: string;
  branch?: string;
  reset?: boolean;
  archive?: boolean;
  now?: Date;
}

export interface WriteShiftHandoverResult {
  path: string;
  relativePath: string;
  archivedPath?: string;
  branch: string | null;
  isBranchScoped: boolean;
  sections: ParsedShiftHandover;
}

export interface CheckReceipt {
  schema: typeof CHECK_RECEIPT_SCHEMA;
  id: string;
  recorded_at: string;
  branch: string | null;
  cwd: string;
  command: string;
  argv: string[];
  replay_argv: string[] | null;
  exit_code: number;
  status: 'pass' | 'fail';
  duration_ms: number;
  head_sha: string | null;
  head_short: string | null;
  dirty_at_run: boolean;
  mutated_during_run?: boolean;
  branch_conflict?: boolean;
  branch_identity?: 'named' | 'detached' | 'non_git' | 'unavailable';
  working_tree_fingerprint: string | null;
  fingerprint_scope_version?: number;
  handover_scope_path?: string | null;
  handover_scope_branch?: string | null;
  non_handover_fingerprint?: string | null;
  output_tail: string;
}

export interface EvaluatedCheckReceipt extends CheckReceipt {
  freshness: 'fresh' | 'stale' | 'unknown';
  snapshot_status: SnapshotStatus;
  stale_reason: string | null;
}

export interface ObserveGitOptions {
  maxBytes?: number;
  deadlineMs?: number;
}

interface ObserveBudget {
  deadlineAt: number;
  remainingBytes: number;
  exceeded: boolean;
}

interface GitCmdResult {
  ok: boolean;
  status: number | null;
  stdout: string;
  stderr: string;
  error: boolean;
}

const PLACEHOLDER_RE = /^(?:none\.?$|not recorded\.?$|todo:)/i;
const toGitPath = (p: string): string => (sep === '\\' ? p.replace(/\\/g, '/') : p);
const realPathSafe = (p: string): string => { try { return realpathSync.native(p); } catch { return resolve(p); } };

function runGitCmd(root: string, args: string[], budget: ObserveBudget, forceCLocale = false): GitCmdResult {
  const remainingMs = budget.deadlineAt - Date.now();
  if (budget.exceeded || remainingMs <= 0 || budget.remainingBytes < 0) {
    budget.exceeded = true;
    return { ok: false, status: null, stdout: '', stderr: '', error: true };
  }
  const res = spawnSync('git', args, {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      GIT_OPTIONAL_LOCKS: '0',
      ...(forceCLocale ? { LC_ALL: 'C', LANG: 'C' } : {}),
    },
    maxBuffer: Math.max(1, Math.min(16 * 1024 * 1024, budget.remainingBytes + 1)),
    timeout: Math.min(5000, remainingMs),
  });
  const stdout = res.stdout ?? '';
  const stderr = res.stderr ?? '';
  const usedBytes = Buffer.byteLength(stdout, 'utf8') + Buffer.byteLength(stderr, 'utf8');
  if (res.error || res.signal || Date.now() >= budget.deadlineAt || (budget.remainingBytes -= usedBytes) < 0) {
    budget.exceeded = true;
    return { ok: false, status: res.status, stdout: '', stderr: '', error: true };
  }
  return { ok: res.status === 0, status: res.status, stdout, stderr, error: false };
}

function slugifySegment(value: string, maxLen: number): string {
  const cleaned = value.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^[.-]+|[.-]+$/g, '');
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'shift';
  return cleaned.slice(0, maxLen).replace(/[.-]+$/g, '') || 'shift';
}

export function sanitizeBranchSlug(branch: string): string {
  const raw = branch.trim();
  const prefix = slugifySegment(raw, 64);
  const hash = createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 8);
  return `${prefix}-${hash}`;
}

interface PorcelainEntry {
  xy: string;
  path: string;
  origPath?: string;
}

function parsePorcelainZ(raw: string): PorcelainEntry[] {
  const tokens = raw.split('\0');
  const entries: PorcelainEntry[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token || token.length < 4) continue;
    const xy = token.slice(0, 2);
    const origPath = /[RC]/.test(xy) ? tokens[(i += 1)] || undefined : undefined;
    entries.push({ xy, path: token.slice(3), origPath });
  }
  return entries;
}

function hashUntrackedPath(root: string, relPath: string, budget?: ObserveBudget): string | null {
  const absPath = join(root, relPath);
  try {
    const st = lstatSync(absPath);
    if (st.isSymbolicLink()) {
      const target = readlinkSync(absPath);
      if (budget && (budget.remainingBytes -= Buffer.byteLength(target, 'utf8')) < 0) { budget.exceeded = true; return null; }
      return `${relPath}:symlink:${createHash('sha256').update(target, 'utf8').digest('hex').slice(0, 16)}`;
    }
    if (!st.isFile()) return null;
    const maxRead = Math.min(MAX_UNTRACKED_HASH_BYTES, budget ? budget.remainingBytes : MAX_UNTRACKED_HASH_BYTES);
    if (maxRead < 0 || st.size > maxRead) {
      if (budget && st.size > budget.remainingBytes) budget.exceeded = true;
      return null;
    }
    const fd = openSync(absPath, 'r');
    try {
      const hash = createHash('sha256');
      const buf = Buffer.allocUnsafe(Math.min(65536, maxRead + 1));
      let total = 0;
      for (;;) {
        const n = readSync(fd, buf, 0, Math.min(buf.length, maxRead - total + 1), null);
        if (n <= 0) break;
        total += n;
        if (total > maxRead) { if (budget) budget.exceeded = true; return null; }
        hash.update(buf.subarray(0, n));
      }
      if (budget) budget.remainingBytes -= total;
      return `${relPath}:file:${st.mode & 0o777}:${total}:${hash.digest('hex').slice(0, 16)}`;
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

const isNestedGitWorktree = (absPath: string): boolean => { try { return lstatSync(absPath).isDirectory() && existsSync(join(absPath, '.git')); } catch { return false; } };

function decodeGitCQuoted(raw: string, start: number): { value: string; next: number } | null {
  if (raw[start] !== '"') return null;
  const escMap: Record<string, number> = { '"': 34, '\\': 92, a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11 };
  const bytes: number[] = [];
  let litStart = start + 1;
  const flush = (end: number) => { if (end > litStart) bytes.push(...Buffer.from(raw.slice(litStart, end), 'utf8')); };
  for (let i = start + 1; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '"') { flush(i); return { value: Buffer.from(bytes).toString('utf8'), next: i + 1 }; }
    if (ch !== '\\') continue;
    flush(i);
    const esc = raw[i + 1];
    if (esc === undefined) return null;
    if (/^[0-7]{3}/.test(raw.slice(i + 1, i + 4))) { bytes.push(Number.parseInt(raw.slice(i + 1, i + 4), 8)); i += 3; }
    else if (escMap[esc] !== undefined) { bytes.push(escMap[esc]); i += 1; }
    else return null;
    litStart = i + 1;
  }
  return null;
}

function parseDiffHeaderSamePath(headerLine: string, hasRenameOrCopy: boolean): { ok: boolean; samePath: string | null } {
  const rest = headerLine.slice('diff --git '.length);
  if (!rest) return { ok: false, samePath: null };
  if (rest.startsWith('"')) {
    const first = decodeGitCQuoted(rest, 0);
    if (!first || rest[first.next] !== ' ') return { ok: false, samePath: null };
    const rhsStart = first.next + 1;
    const second = rest[rhsStart] === '"' ? decodeGitCQuoted(rest, rhsStart) : { value: rest.slice(rhsStart), next: rest.length };
    if (!second || second.next !== rest.length || !first.value.startsWith('a/') || !second.value.startsWith('b/')) return { ok: false, samePath: null };
    if (hasRenameOrCopy) return { ok: true, samePath: null };
    const p1 = first.value.slice(2);
    return p1 === second.value.slice(2) ? { ok: true, samePath: p1 } : { ok: false, samePath: null };
  }
  if (hasRenameOrCopy) return { ok: true, samePath: null };
  const len = (rest.length - 5) / 2;
  if (Number.isInteger(len) && len > 0 && rest.startsWith('a/') && rest[2 + len] === ' ' && rest.slice(3 + len, 5 + len) === 'b/') {
    const p1 = rest.slice(2, 2 + len);
    if (p1 === rest.slice(5 + len)) return { ok: true, samePath: p1 };
  }
  return { ok: false, samePath: null };
}

function filterCapturedDiff(rawDiff: string, excludePath: string | null, shouldExclude: boolean, pathPrefix = ''): { ok: boolean; filtered: string; matchedExclude: boolean; paths: Set<string> } {
  const paths = new Set<string>();
  if (!rawDiff) return { ok: true, filtered: '', matchedExclude: false, paths };
  if (!rawDiff.startsWith('diff --git ')) return { ok: false, filtered: '', matchedExclude: false, paths };
  const starts: number[] = [0];
  for (let idx = 0; (idx = rawDiff.indexOf('\ndiff --git ', idx)) !== -1; idx += 1) starts.push(idx + 1);
  const kept: string[] = [];
  let matchedExclude = false;
  for (let i = 0; i < starts.length; i += 1) {
    const chunk = rawDiff.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : rawDiff.length);
    const nl = chunk.indexOf('\n');
    const firstLine = (nl === -1 ? chunk : chunk.slice(0, nl)).replace(/\r$/, '');
    const bodyMarker = chunk.search(/\r?\n(?:@@ |GIT binary patch\r?\n|Binary files )/);
    const headerPart = bodyMarker === -1 ? chunk : chunk.slice(0, bodyMarker);
    const hasRenameOrCopy = /^(?:rename|copy) (?:from|to) /m.test(headerPart);
    const parsed = parseDiffHeaderSamePath(firstLine, hasRenameOrCopy);
    if (!parsed.ok) return { ok: false, filtered: '', matchedExclude: false, paths };
    if (hasRenameOrCopy) {
      for (const hLine of headerPart.split(/\r?\n/)) {
        const m = hLine.match(/^(?:rename (?:from|to)|copy to) (.+)$/);
        if (!m) continue;
        const decoded = m[1].startsWith('"') ? decodeGitCQuoted(m[1], 0) : { value: m[1], next: m[1].length };
        if (!decoded || decoded.next !== m[1].length) return { ok: false, filtered: '', matchedExclude: false, paths };
        paths.add(`${pathPrefix}${decoded.value}`);
      }
    }
    const normalizedPath = parsed.samePath !== null ? `${pathPrefix}${parsed.samePath}` : null;
    if (normalizedPath !== null) paths.add(normalizedPath);
    const isTarget = Boolean(excludePath && normalizedPath === excludePath);
    if (isTarget) matchedExclude = true;
    if (!(isTarget && shouldExclude)) kept.push(chunk);
  }
  return { ok: true, filtered: kept.join(''), matchedExclude, paths };
}

export function computeNonHandoverFromCaptured(input: {
  headSha: string | null;
  handoverScopePath: string | null;
  trackedEntries: PorcelainEntry[];
  untrackedByPath: Array<{ path: string; hash: string }>;
  nestedByPath: Array<{ path: string; hash: string }>;
  diffWorking: string;
  diffCached: string;
  diffPathPrefix?: string;
}): { fingerprint: string | null; inconsistent: boolean } {
  const fail = (inconsistent = false) => ({ fingerprint: null, inconsistent });
  const scopePath = input.handoverScopePath;
  const prefix = input.diffPathPrefix ?? '';
  const nestedPaths = new Set(input.nestedByPath.map((n) => n.path));
  if (prefix && input.trackedEntries.some((e) => e.xy !== '??' && !nestedPaths.has(e.path.replace(/\/+$/, '')) && (!e.path.startsWith(prefix) || Boolean(e.origPath && !e.origPath.startsWith(prefix))))) {
    return fail(true);
  }
  const handoverEntry = scopePath ? input.trackedEntries.find((e) => e.path === scopePath || e.origPath === scopePath) : undefined;
  const canExclude = Boolean(
    scopePath && !scopePath.startsWith('..') && handoverEntry && !handoverEntry.origPath &&
    handoverEntry.path === scopePath && !/[URC]/.test(handoverEntry.xy) && !nestedPaths.has(scopePath),
  );
  const working = filterCapturedDiff(input.diffWorking, scopePath, canExclude, prefix);
  const cached = filterCapturedDiff(input.diffCached, scopePath, canExclude, prefix);
  if (!working.ok || !cached.ok) return fail();
  const workPaths = new Set<string>();
  const cachePaths = new Set<string>();
  for (const e of input.trackedEntries) {
    if (e.xy === '??') continue;
    const norm = e.path.replace(/\/+$/, '');
    const add = (set: Set<string>) => { set.add(e.path); set.add(norm); if (e.origPath) set.add(e.origPath); };
    if (e.xy[1] !== ' ') add(workPaths);
    if (e.xy[0] !== ' ') add(cachePaths);
    if (!e.origPath && !/[URC]/.test(e.xy) && !nestedPaths.has(norm)) {
      if ((e.xy[1] !== ' ' && !working.paths.has(e.path)) || (e.xy[0] !== ' ' && !cached.paths.has(e.path))) return fail(true);
    }
  }
  for (const p of working.paths) if (!workPaths.has(p)) return fail(true);
  for (const p of cached.paths) if (!cachePaths.has(p)) return fail(true);
  const inPrefix = Boolean(handoverEntry && handoverEntry.xy !== '??' && (!prefix || handoverEntry.path.startsWith(prefix)));
  if ((working.matchedExclude && !(inPrefix && handoverEntry!.xy[1] !== ' ')) || (cached.matchedExclude && !(inPrefix && handoverEntry!.xy[0] !== ' '))) {
    return fail(true);
  }
  if (!scopePath || scopePath.startsWith('..')) return fail();
  const h = createHash('sha256');
  const put = (tag: string, value: string) => h.update(`${tag}:${Buffer.byteLength(value, 'utf8')}:${value}\0`);
  put('head', input.headSha ?? 'no-head');
  put('scope', scopePath);
  for (const e of input.trackedEntries) if (!(canExclude && e === handoverEntry)) put('st', e.origPath ? `${e.xy}\t${e.origPath}\t${e.path}` : `${e.xy}\t${e.path}`);
  for (const u of input.untrackedByPath) if (!(canExclude && u.path === scopePath)) put('untr', u.hash);
  for (const n of input.nestedByPath) put('sub', n.hash);
  put('diff', working.filtered);
  put('cached', cached.filtered);
  return { fingerprint: h.digest('hex').slice(0, 16), inconsistent: false };
}

function branchRelativePath(branch: string | null): { relativePath: string; isBranchScoped: boolean } {
  const isDefault = branch === null || DEFAULT_BRANCHES.has(branch);
  return {
    relativePath: isDefault ? '.osc/handover.md' : `.osc/shifts/${sanitizeBranchSlug(branch)}.md`,
    isBranchScoped: !isDefault,
  };
}

function resolveActiveHandoverScopePath(root: string, realGitRoot: string, branch: string | null): string | null {
  const absRoot = resolve(root);
  const { relativePath, isBranchScoped } = branchRelativePath(branch);
  const activeRel = isBranchScoped && !isContained(absRoot, join(absRoot, relativePath), 'file') && isContained(absRoot, join(absRoot, '.osc/handover.md'), 'file')
    ? '.osc/handover.md'
    : relativePath;
  const gitRel = toGitPath(relative(realGitRoot, join(realPathSafe(absRoot), activeRel))).replace(/\/+$/, '');
  return !gitRel || gitRel === '..' || gitRel.startsWith('../') ? null : gitRel;
}

export function observeGitState(root: string, depth = 0, options?: ObserveGitOptions, sharedBudget?: ObserveBudget): ObservedGitState {
  const budget: ObserveBudget = sharedBudget ?? {
    deadlineAt: Date.now() + (options?.deadlineMs ?? OBSERVE_DEADLINE_MS),
    remainingBytes: options?.maxBytes ?? OBSERVE_MAX_BYTES,
    exceeded: false,
  };
  const git = (args: string[], forceCLocale = false) => runGitCmd(root, args, budget, forceCLocale);
  const inside = git(['rev-parse', '--is-inside-work-tree'], true);
  if (!inside.ok || inside.stdout.trim() !== 'true') {
    const confirmedNotGit = !inside.error && !process.env.GIT_DIR && !existsSync(join(root, '.git')) && (
      (inside.ok && inside.stdout.trim() === 'false') ||
      (inside.status === 128 && /^fatal:\s+not a git repository \(or any /im.test(inside.stderr))
    );
    return {
      is_git_repo: false, branch: null, is_default_branch: true, head_sha: null, head_short: null, head_subject: null,
      dirty_count: confirmedNotGit ? 0 : null, dirty_files: [], status_ok: confirmedNotGit, diff_stat: null, working_tree_fingerprint: null,
      handover_scope_path: null, non_handover_fingerprint: null, identity_ok: confirmedNotGit, observation_ok: confirmedNotGit,
    };
  }
  const topRes = git(['rev-parse', '--show-toplevel']);
  const topOut = topRes.ok ? topRes.stdout.replace(/\r?\n$/, '') : '';
  const realGitRoot = realPathSafe(topOut || root);
  const realRoot = realPathSafe(root);
  const cwdRelFromGit = toGitPath(relative(realGitRoot, realRoot)).replace(/\/+$/, '');
  const realOscState = toGitPath(relative(realGitRoot, join(realRoot, '.osc', 'state'))).replace(/\/+$/, '');

  let branch: string | null = null;
  let headSha: string | null = null;
  let headLookupOk = topRes.ok;
  const revHead = git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  const revTrim = revHead.stdout.trim();
  if (revHead.ok && GIT_OID_PATTERN.test(revTrim)) {
    headSha = revTrim;
    const symShort = git(['symbolic-ref', '--quiet', '--short', 'HEAD']);
    if (symShort.ok && symShort.stdout.trim()) branch = symShort.stdout.trim();
    else if (!symShort.error && symShort.status === 1) branch = null;
    else headLookupOk = false;
  } else if (!revHead.error) {
    const symFull = git(['symbolic-ref', '--quiet', 'HEAD']);
    const fullRef = symFull.stdout.trim();
    if (symFull.ok && fullRef) {
      branch = fullRef.startsWith('refs/heads/') ? fullRef.slice('refs/heads/'.length) : fullRef;
      const existsRef = git(['show-ref', '--exists', fullRef]);
      if (existsRef.error || existsRef.status !== 2) headLookupOk = false;
    } else headLookupOk = false;
  } else headLookupOk = false;

  const headShort = headSha ? headSha.slice(0, 7) : null;
  const headSubjectRes = headSha ? git(['log', '-1', '--pretty=%s']) : null;
  const headSubject = headSubjectRes?.ok && headSubjectRes.stdout.trim() ? redactPacketText(headSubjectRes.stdout.trim(), 120) : null;
  const statusRes = git(['status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=none', '-z']);
  const diffFlags = ['--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', '--no-color', '--binary'];
  const diffWorkRes = git(['diff', ...diffFlags]);
  const diffCachedRes = git(['diff', '--cached', ...diffFlags]);
  const trackedEntries = !statusRes.ok ? [] : parsePorcelainZ(statusRes.stdout).filter((entry) =>
    entry.path !== '.osc/state' && !entry.path.startsWith('.osc/state/') &&
    (!realOscState || realOscState === '..' || realOscState.startsWith('../') || (entry.path !== realOscState && !entry.path.startsWith(`${realOscState}/`))),
  );
  const dirtyFiles = trackedEntries.slice(0, 20).map((entry) => redactPacketText(entry.path, 120)).filter(Boolean);
  const diffStatRes = git(['diff', '--no-ext-diff', '--no-textconv', '--stat']);
  const diffStatSummary = (diffStatRes.ok ? diffStatRes.stdout : '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean).at(-1) ?? null;

  const expired = () => budget.exceeded || Date.now() >= budget.deadlineAt;
  let fingerprintValid = headLookupOk && statusRes.ok && diffWorkRes.ok && diffCachedRes.ok && !expired();
  const statusFingerprintLines = trackedEntries.map((e) => (e.origPath ? `${e.xy} ${e.origPath} -> ${e.path}` : `${e.xy} ${e.path}`));
  const untrackedByPath: Array<{ path: string; hash: string }> = [];
  const nestedByPath: Array<{ path: string; hash: string }> = [];
  if (fingerprintValid) {
    for (const entry of trackedEntries) {
      if (expired()) { fingerprintValid = false; break; }
      const normalizedRel = entry.path.replace(/\/+$/, '');
      const absEntry = join(realGitRoot, normalizedRel);
      if (isNestedGitWorktree(absEntry)) {
        if (depth >= MAX_SUBMODULE_DEPTH) { fingerprintValid = false; break; }
        const subState = observeGitState(absEntry, depth + 1, options, budget);
        if (!subState.is_git_repo || !subState.working_tree_fingerprint) { fingerprintValid = false; break; }
        nestedByPath.push({ path: normalizedRel, hash: `sub:${normalizedRel}:${subState.head_sha ?? 'none'}:${subState.working_tree_fingerprint}` });
      } else if (entry.xy === '??') {
        const hashed = hashUntrackedPath(realGitRoot, entry.path, budget);
        if (hashed === null) { fingerprintValid = false; break; }
        untrackedByPath.push({ path: entry.path, hash: hashed });
      }
    }
    if (expired()) fingerprintValid = false;
  }

  const diffRelCfg = cwdRelFromGit && cwdRelFromGit !== '..' && !cwdRelFromGit.startsWith('../') && depth === 0
    ? git(['config', '--bool', '--get', 'diff.relative'])
    : null;
  const diffPathPrefix = diffRelCfg?.ok && diffRelCfg.stdout.trim() === 'true' ? `${cwdRelFromGit}/` : '';
  const handoverScopePath = headLookupOk && depth === 0 ? resolveActiveHandoverScopePath(root, realGitRoot, branch) : null;
  const subset = fingerprintValid && depth === 0
    ? computeNonHandoverFromCaptured({
      headSha, handoverScopePath, trackedEntries, untrackedByPath, nestedByPath,
      diffWorking: diffWorkRes.stdout, diffCached: diffCachedRes.stdout, diffPathPrefix,
    })
    : { fingerprint: null, inconsistent: false };
  if (subset.inconsistent || expired()) fingerprintValid = false;

  const workingTreeFingerprint = fingerprintValid
    ? createHash('sha256').update([
      headSha ?? 'no-head', ...statusFingerprintLines, '---untracked---', ...untrackedByPath.map((u) => u.hash),
      '---nested---', ...nestedByPath.map((n) => n.hash), '---diff---', diffWorkRes.stdout, '---cached---', diffCachedRes.stdout,
    ].join('\n'), 'utf8').digest('hex').slice(0, 16)
    : null;
  const finalValid = fingerprintValid && !expired();

  return {
    is_git_repo: true, branch, is_default_branch: branch === null || DEFAULT_BRANCHES.has(branch),
    head_sha: headSha, head_short: headShort, head_subject: headSubject,
    dirty_count: statusRes.ok ? trackedEntries.length : null, dirty_files: dirtyFiles, status_ok: statusRes.ok,
    diff_stat: diffStatSummary ? redactPacketText(diffStatSummary, 120) : null,
    working_tree_fingerprint: finalValid ? workingTreeFingerprint : null,
    handover_scope_path: handoverScopePath, non_handover_fingerprint: finalValid ? subset.fingerprint : null,
    identity_ok: headLookupOk, observation_ok: finalValid,
  };
}

export function resolveShiftTarget(
  root: string,
  explicitBranch?: string,
  gitState?: ObservedGitState,
): { relativePath: string; absolutePath: string; branch: string | null; isBranchScoped: boolean } {
  const observed = gitState ?? observeGitState(root);
  const branch = explicitBranch?.trim() || observed.branch;
  const { relativePath, isBranchScoped } = branchRelativePath(branch);
  return { relativePath, absolutePath: join(root, relativePath), branch, isBranchScoped };
}

interface MdSpan {
  isProtected: boolean;
  text: string;
}

interface MdLineInfo {
  raw: string;
  line: string;
  start: number;
  end: number;
  inFence: boolean;
  skipHeading: boolean;
  endedInComment: boolean;
  visible: string;
  spans: MdSpan[];
}

function frontMatterEndOffset(text: string): number {
  const first = text.match(/^\uFEFF?---[ \t]*\r?\n/);
  if (!first) return 0;
  let pos = first[0].length;
  for (const raw of text.slice(pos).match(/[^\n]*\n|[^\n]+/g) ?? []) {
    pos += raw.length;
    if (/^(?:---|\.\.\.)[ \t]*\r?\n?$/.test(raw)) return pos;
  }
  return 0;
}

const SETEXT_UNDERLINE_RE = /^[ ]{0,3}(=+|-+)[ \t]*$/;
const THEMATIC_BREAK_RE = /^[ ]{0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const NON_PARAGRAPH_START_RE = /^[ ]{0,3}(?:#{1,6}(?:[ \t]|$)|>|(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)|(?:\*[ \t]*){3,}$|(?:-[ \t]*){3,}$|(?:_[ \t]*){3,}$)/;

function leadingIndentCols(line: string): number {
  let col = 0;
  for (const ch of line) {
    if (ch === ' ') col += 1;
    else if (ch === '\t') col += 4 - (col % 4);
    else break;
  }
  return col;
}

function stripLeadingCols(line: string, cols: number): string {
  let col = 0;
  let idx = 0;
  while (idx < line.length && col < cols) {
    if (line[idx] === ' ') { col += 1; idx += 1; }
    else if (line[idx] === '\t') { col += 4 - (col % 4); idx += 1; }
    else break;
  }
  return line.slice(idx);
}

function matchOpenFence(text: string): { ch: string; len: number } | null {
  const m = text.match(/^[ ]{0,3}(`{3,}|~{3,})(.*)$/);
  if (!m) return null;
  if (m[1][0] === '`' && m[2].includes('`')) return null;
  return { ch: m[1][0], len: m[1].length };
}

function computeListMarker(line: string): { listIndent: number; rest: string; isIndentedCode: boolean } | null {
  const m = line.match(/^([ ]{0,3}(?:[-*+]|\d{1,9}[.)]))([ \t]+|$)(.*)$/);
  if (!m) return null;
  const markerCol = leadingIndentCols(m[1].replace(/[^\t]/g, ' '));
  const ws = m[2];
  const rest = m[3];
  if (!ws || !rest.trim()) return { listIndent: markerCol + 1, rest: '', isIndentedCode: false };
  let col = markerCol;
  for (const ch of ws) col += ch === '\t' ? 4 - (col % 4) : 1;
  // CommonMark §5.2: 5+ spaces after bullet starts an indented code block; only the first space sets list indent.
  if (col - markerCol >= 5) return { listIndent: markerCol + 1, rest, isIndentedCode: true };
  return { listIndent: col, rest, isIndentedCode: false };
}

function isListParagraphContent(rest: string, isIndentedCode: boolean): boolean {
  if (isIndentedCode || !rest.trim()) return false;
  return !/^[ ]{0,3}(?:#{1,6}(?:[ \t]|$)|>)/.test(rest) && !THEMATIC_BREAK_RE.test(rest) && !matchOpenFence(rest);
}

function walkMarkdownLines(text: string, skipFrontMatter = false, initialInComment = false): MdLineInfo[] {
  const out: MdLineInfo[] = [];
  let fence: { ch: string; len: number; containerListIndent: number; inBlockquote: boolean } | null = null;
  let listIndent = 0;
  let inListPara = false;
  let topPara = false;
  let inComment = initialInComment;
  let codeCloseAt = 0;
  let offset = 0;
  const fmEnd = skipFrontMatter ? frontMatterEndOffset(text) : 0;
  for (const raw of text.match(/[^\n]*\n|[^\n]+/g) ?? []) {
    const start = offset;
    offset += raw.length;
    const line = raw.replace(/\r?\n$/, '');
    const isBlank = !line.trim();
    const indent = leadingIndentCols(line);
    const push = (inFence: boolean, skipHeading: boolean, visible: string, spans: MdSpan[], endedInComment = inComment) =>
      out.push({ raw, line, start, end: offset, inFence, skipHeading, endedInComment, visible, spans });
    if (start < fmEnd) { push(false, true, '', [{ isProtected: true, text: raw }], false); continue; }
    if (codeCloseAt >= offset) {
      push(false, true, line, [{ isProtected: false, text: raw }], false);
      if (codeCloseAt === offset) codeCloseAt = 0;
      continue;
    }
    if (fence) {
      let exitedContainer = false;
      if (fence.containerListIndent > 0 && !isBlank && indent < fence.containerListIndent) {
        exitedContainer = true;
        listIndent = 0;
        inListPara = false;
      } else if (fence.inBlockquote) {
        const afterList = fence.containerListIndent > 0 ? stripLeadingCols(line, fence.containerListIndent) : line;
        if (!/^[ ]{0,3}>/.test(afterList)) exitedContainer = true;
      }
      if (exitedContainer) {
        fence = null;
      } else {
        push(true, true, line, [{ isProtected: true, text: raw }], false);
        let inner = fence.containerListIndent > 0 ? stripLeadingCols(line, fence.containerListIndent) : line;
        if (fence.inBlockquote) inner = inner.replace(/^[ ]{0,3}>[ ]?/, '');
        const close = inner.match(/^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/);
        if (close && close[1][0] === fence.ch && close[1].length >= fence.len) fence = null;
        continue;
      }
    }
    const startedInCode = codeCloseAt > start;
    if (!inComment && !startedInCode) {
      if (isBlank) {
        inListPara = false;
        topPara = false;
      } else {
        let handledInList = false;
        if (listIndent > 0) {
          if (indent >= listIndent) {
            handledInList = true;
            topPara = false;
            const inner = stripLeadingCols(line, listIndent);
            const innerBq = inner.match(/^[ ]{0,3}>[ ]?(.*)$/);
            if (innerBq) {
              inListPara = false;
              const bqFence = matchOpenFence(innerBq[1]);
              if (bqFence) {
                fence = { ...bqFence, containerListIndent: listIndent, inBlockquote: true };
                push(true, true, line, [{ isProtected: true, text: raw }], false);
                continue;
              }
            } else if (THEMATIC_BREAK_RE.test(inner)) {
              inListPara = false;
            } else {
              const nestedLm = computeListMarker(inner);
              if (nestedLm) {
                const inlineBq = !nestedLm.isIndentedCode ? nestedLm.rest.match(/^[ ]{0,3}>[ ]?(.*)$/) : null;
                if (inlineBq) {
                  inListPara = false;
                  const bqFence = matchOpenFence(inlineBq[1]);
                  if (bqFence) {
                    fence = { ...bqFence, containerListIndent: listIndent, inBlockquote: true };
                    push(true, true, line, [{ isProtected: true, text: raw }], false);
                    continue;
                  }
                } else {
                  const inlineFence = !nestedLm.isIndentedCode ? matchOpenFence(nestedLm.rest) : null;
                  if (inlineFence) {
                    inListPara = false;
                    fence = { ...inlineFence, containerListIndent: listIndent, inBlockquote: false };
                    push(true, true, line, [{ isProtected: true, text: raw }], false);
                    continue;
                  }
                  inListPara = isListParagraphContent(nestedLm.rest, nestedLm.isIndentedCode);
                }
              } else {
                const innerFence = matchOpenFence(inner);
                if (innerFence) {
                  inListPara = false;
                  fence = { ...innerFence, containerListIndent: listIndent, inBlockquote: false };
                  push(true, true, line, [{ isProtected: true, text: raw }], false);
                  continue;
                }
                inListPara = !/^[ ]{0,3}#{1,6}(?:[ \t]|$)/.test(inner);
              }
            }
          } else {
            const interrupts =
              THEMATIC_BREAK_RE.test(line) ||
              /^[ ]{0,3}(?:<!--|#{1,6}(?:[ \t]|$)|>|`{3,}|~{3,}|(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$))/.test(line);
            if (inListPara && !interrupts) {
              handledInList = true;
              topPara = false;
            } else {
              listIndent = 0;
              inListPara = false;
            }
          }
        }
        if (!handledInList) {
          if (topPara && SETEXT_UNDERLINE_RE.test(line)) {
            topPara = false;
          } else if (THEMATIC_BREAK_RE.test(line)) {
            topPara = false;
          } else {
            const bq = line.match(/^[ ]{0,3}>[ ]?(.*)$/);
            if (bq) {
              topPara = false;
              const bqFence = matchOpenFence(bq[1]);
              if (bqFence) {
                fence = { ...bqFence, containerListIndent: 0, inBlockquote: true };
                push(true, true, line, [{ isProtected: true, text: raw }], false);
                continue;
              }
            } else {
              const lm = computeListMarker(line);
              if (lm) {
                topPara = false;
                listIndent = lm.listIndent;
                const inlineBq = !lm.isIndentedCode ? lm.rest.match(/^[ ]{0,3}>[ ]?(.*)$/) : null;
                if (inlineBq) {
                  inListPara = false;
                  const bqFence = matchOpenFence(inlineBq[1]);
                  if (bqFence) {
                    fence = { ...bqFence, containerListIndent: listIndent, inBlockquote: true };
                    push(true, true, line, [{ isProtected: true, text: raw }], false);
                    continue;
                  }
                } else {
                  const inlineFence = !lm.isIndentedCode ? matchOpenFence(lm.rest) : null;
                  if (inlineFence) {
                    inListPara = false;
                    fence = { ...inlineFence, containerListIndent: listIndent, inBlockquote: false };
                    push(true, true, line, [{ isProtected: true, text: raw }], false);
                    continue;
                  }
                  inListPara = isListParagraphContent(lm.rest, lm.isIndentedCode);
                }
              } else {
                const openFence = matchOpenFence(line);
                if (openFence) {
                  topPara = false;
                  fence = { ...openFence, containerListIndent: 0, inBlockquote: false };
                  push(true, true, line, [{ isProtected: true, text: raw }], false);
                  continue;
                }
                topPara = !NON_PARAGRAPH_START_RE.test(line) && !/^(?:[ ]{4}|\t)/.test(line) && !/^[ ]{0,3}<!--/.test(line);
              }
            }
          }
        }
      }
    }
    const startedInComment = inComment;
    const spans: MdSpan[] = [];
    let pos = startedInCode ? codeCloseAt - start : 0;
    if (startedInCode) codeCloseAt = 0;
    if (inComment) {
      const end = raw.indexOf('-->');
      if (end < 0) { push(false, true, '', [{ isProtected: true, text: raw }], true); continue; }
      spans.push({ isProtected: true, text: raw.slice(0, end + 3) });
      inComment = false;
      pos = end + 3;
    }
    let visStart = startedInCode ? 0 : pos;
    const flushVis = (end: number) => { if (end > visStart) spans.push({ isProtected: false, text: raw.slice(visStart, end) }); };
    const isHeadingLine = !startedInCode && /^[ \t]{0,3}#{1,6}(?:[ \t]|$)/.test(line);
    while (pos < raw.length) {
      if (raw[pos] === '\\' && pos + 1 < raw.length) { pos += 2; continue; }
      if (raw[pos] === '`') {
        const ticks = raw.slice(pos).match(/^`+/)![0];
        const afterOpen = start + pos + ticks.length;
        const tail = isHeadingLine ? raw.slice(pos + ticks.length) : text.slice(afterOpen);
        const paraBreak = isHeadingLine ? -1 : tail.search(/\r?\n(?:[ \t]*\r?\n|[ \t]{0,3}(?:<!--|#{1,6}(?:[ \t]|(?=\r?\n|$))|`{3,}|~{3,}|>))/);
        const m = new RegExp(`(?<!\`)${ticks}(?!\`)`).exec(paraBreak < 0 ? tail : tail.slice(0, paraBreak));
        if (!m) { pos += ticks.length; continue; }
        const closeGlobal = afterOpen + m.index + ticks.length;
        if (closeGlobal > offset) { codeCloseAt = closeGlobal; pos = raw.length; break; }
        pos = closeGlobal - start;
        continue;
      }
      if (raw.startsWith('<!--', pos)) {
        flushVis(pos);
        const close = raw.indexOf('-->', pos + 4);
        if (close < 0) { spans.push({ isProtected: true, text: raw.slice(pos) }); inComment = true; visStart = raw.length; break; }
        spans.push({ isProtected: true, text: raw.slice(pos, close + 3) });
        pos = close + 3;
        visStart = pos;
        continue;
      }
      pos += 1;
    }
    flushVis(raw.length);
    const visible = spans.filter((s) => !s.isProtected).map((s) => s.text).join('').replace(/\r?\n$/, '');
    push(false, startedInComment || startedInCode || Boolean(spans[0]?.isProtected), visible, spans, inComment);
  }
  return out;
}

function scanHandoverSections(markdown: string): Array<{ heading: string; headingLower: string; headingLine: number; headingStart: number; bodyStart: number; bodyEnd: number; body: string; bodyStartsInComment: boolean }> {
  const lines = walkMarkdownLines(markdown, true);
  const boundaries: Array<{ level: 1 | 2; heading: string; headingLower: string; headingLine: number; headingStart: number; bodyStart: number; bodyStartsInComment: boolean }> = [];
  let paraStartIdx = -1;
  let listIndent = 0;
  let inListPara = false;
  for (let i = 0; i < lines.length; i += 1) {
    const info = lines[i];
    const indent = leadingIndentCols(info.line);
    if (info.inFence || info.skipHeading) {
      if (info.inFence && listIndent > 0 && info.line.trim() && indent < listIndent) listIndent = 0;
      paraStartIdx = -1;
      inListPara = false;
      continue;
    }
    const trimmed = info.visible.trim();
    if (!trimmed) { paraStartIdx = -1; inListPara = false; continue; }

    // Maintain CommonMark list container context across indented blocks AND wrapped lazy paragraph continuations.
    if (listIndent > 0) {
      if (indent >= listIndent) {
        paraStartIdx = -1;
        const stripped = stripLeadingCols(info.line, listIndent);
        const nestedLm = computeListMarker(stripped);
        if (nestedLm) inListPara = isListParagraphContent(nestedLm.rest, nestedLm.isIndentedCode);
        else inListPara = !/^[ ]{0,3}(?:#{1,6}(?:[ \t]|$)|>)/.test(stripped) && !THEMATIC_BREAK_RE.test(stripped);
        continue;
      }
      const interrupts =
        THEMATIC_BREAK_RE.test(info.line) ||
        /^[ ]{0,3}(?:<!--|#{1,6}(?:[ \t]|$)|>|(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$))/.test(info.line);
      if (inListPara && !interrupts) {
        paraStartIdx = -1;
        continue;
      }
      listIndent = 0;
      inListPara = false;
    }

    // CommonMark precedence: Setext underline (including single `-`) beats list marker when following a paragraph.
    const setext = paraStartIdx >= 0 ? info.visible.match(SETEXT_UNDERLINE_RE) : null;
    if (setext) {
      const level = (setext[1][0] === '=' ? 1 : 2) as 1 | 2;
      const heading = lines.slice(paraStartIdx, i).map((l) => l.visible.trim()).join(' ').replace(/\s+/g, ' ').trim();
      if (heading) {
        boundaries.push({
          level, heading, headingLower: heading.toLowerCase(), headingLine: paraStartIdx + 1,
          headingStart: lines[paraStartIdx].start, bodyStart: info.end, bodyStartsInComment: info.endedInComment,
        });
      }
      paraStartIdx = -1;
      continue;
    }

    // Thematic break (e.g. `- - -`, `---`, `***`) takes precedence over starting a list.
    if (THEMATIC_BREAK_RE.test(info.visible)) {
      paraStartIdx = -1;
      continue;
    }

    const lm = computeListMarker(info.line);
    if (lm) {
      listIndent = lm.listIndent;
      inListPara = isListParagraphContent(lm.rest, lm.isIndentedCode);
      paraStartIdx = -1;
      continue;
    }

    const heading = info.visible.match(/^[ ]{0,3}(#{1,2})[ \t]+(.+)$/);
    if (heading) {
      paraStartIdx = -1;
      const level = heading[1].length as 1 | 2;
      const cleaned = heading[2].replace(/[ \t]+#+[ \t]*$/, '').trim().replace(/\s+/g, ' ');
      if (cleaned) {
        boundaries.push({
          level, heading: cleaned, headingLower: cleaned.toLowerCase(), headingLine: i + 1,
          headingStart: info.start, bodyStart: info.end, bodyStartsInComment: info.endedInComment,
        });
      }
      continue;
    }
    if (NON_PARAGRAPH_START_RE.test(info.visible)) { paraStartIdx = -1; continue; }
    if (paraStartIdx < 0) {
      if (/^(?:[ ]{4}|\t)/.test(info.line)) continue;
      paraStartIdx = i;
    }
  }
  const sections: Array<{ heading: string; headingLower: string; headingLine: number; headingStart: number; bodyStart: number; bodyEnd: number; body: string; bodyStartsInComment: boolean }> = [];
  for (let i = 0; i < boundaries.length; i += 1) {
    const entry = boundaries[i];
    if (entry.level !== 2) continue;
    const bodyEnd = i + 1 < boundaries.length ? boundaries[i + 1].headingStart : markdown.length;
    sections.push({
      heading: entry.heading,
      headingLower: entry.headingLower,
      headingLine: entry.headingLine,
      headingStart: entry.headingStart,
      bodyStart: entry.bodyStart,
      bodyEnd,
      body: markdown.slice(entry.bodyStart, bodyEnd),
      bodyStartsInComment: entry.bodyStartsInComment,
    });
  }
  return sections;
}

function parseBulletSection(body: string, startInComment = false): string[] {
  const items: string[] = [];
  for (const info of walkMarkdownLines(body, false, startInComment)) {
    if (info.inFence) continue;
    const trimmed = info.visible.trim();
    if (!trimmed) continue;
    const bullet = trimmed.match(/^[-*]\s+(.+)$/);
    const text = bullet ? bullet[1].trim() : trimmed;
    if (!text || PLACEHOLDER_RE.test(text)) continue;
    items.push(redactPacketText(text, 220));
  }
  return items;
}

function parseTextSection(body: string, startInComment = false): string {
  const joined = walkMarkdownLines(body, false, startInComment).filter((i) => !i.inFence).map((i) => i.visible.trim()).filter(Boolean).join(' ').trim();
  if (!joined || PLACEHOLDER_RE.test(joined)) return '';
  return redactPacketText(joined, 320);
}

export function parseShiftHandoverMarkdown(markdown: string): ParsedShiftHandover {
  const sections = new Map<string, { body: string; bodyStartsInComment: boolean }>();
  for (const section of scanHandoverSections(markdown)) sections.set(section.headingLower, section);
  const pick = (...keys: string[]) => keys.map((k) => sections.get(k)).find(Boolean) ?? { body: '', bodyStartsInComment: false };
  const text = (...keys: string[]) => { const s = pick(...keys); return parseTextSection(s.body, s.bodyStartsInComment); };
  const bullets = (...keys: string[]) => { const s = pick(...keys); return parseBulletSection(s.body, s.bodyStartsInComment); };
  return {
    state: text('state'),
    decisions: bullets('decisions'),
    dead_ends: bullets('dead ends', 'dead-ends'),
    verified: bullets('verified'),
    next_step: text('next step', 'next steps', 'next'),
  };
}

function isContained(root: string, targetPath: string, kind: 'file' | 'dir'): boolean {
  try {
    const st = lstatSync(targetPath);
    if (kind === 'file' ? !st.isFile() : !st.isDirectory()) return false;
    assertNoSymlinkComponents(resolve(root), resolve(targetPath), 'shift path');
    return isInside(realpathSync.native(resolve(root)), realpathSync.native(resolve(targetPath)));
  } catch {
    return false;
  }
}

export function readShiftHandover(root: string, explicitBranch?: string, gitState?: ObservedGitState): ShiftHandoverState {
  const target = resolveShiftTarget(root, explicitBranch, gitState);
  const fallbackPath = join(root, '.osc', 'handover.md');
  const build = (present: boolean, path: string, is_branch_scoped: boolean, note_source: ShiftNoteSource, filePath?: string): ShiftHandoverState => ({
    present, path, branch: target.branch, is_branch_scoped, note_source,
    sections: filePath ? parseShiftHandoverMarkdown(readFileSync(filePath, 'utf8')) : { state: '', decisions: [], dead_ends: [], verified: [], next_step: '' },
  });
  if (isContained(root, target.absolutePath, 'file')) {
    return build(true, target.relativePath, target.isBranchScoped, target.isBranchScoped ? 'branch_file' : 'default_direct', target.absolutePath);
  }
  if (target.isBranchScoped && isContained(root, fallbackPath, 'file')) {
    return build(true, '.osc/handover.md', false, 'default_fallback', fallbackPath);
  }
  return build(false, target.relativePath, target.isBranchScoped, 'none');
}

export function renderShiftHandoverMarkdown(branch: string | null, sections: ParsedShiftHandover): string {
  const title = branch ? `# Shift Handover: ${branch}` : '# Shift Handover';
  const bullets = (items: string[]) => (items.length ? items.map((item) => `- ${item}`) : ['- None.']);
  return [
    title, '', '## State', '', sections.state || 'Not recorded.', '',
    '## Decisions', '', ...bullets(sections.decisions), '',
    '## Dead Ends', '', ...bullets(sections.dead_ends), '',
    '## Verified', '', ...bullets(sections.verified), '',
    '## Next Step', '', sections.next_step || 'Not recorded.', '',
  ].join('\n');
}

function dedupeStrings(items: string[]): string[] {
  return [...new Set(items.map((raw) => redactPacketText(raw, 220)).filter(Boolean))];
}

function findWinningSectionSpan(content: string, aliases: readonly string[]): { bodyStart: number; bodyEnd: number; isLast: boolean; needsLeadingEol: boolean; bodyStartsInComment: boolean } | null {
  const sections = scanHandoverSections(content);
  for (const alias of aliases) {
    const idx = sections.map((s) => s.headingLower).lastIndexOf(alias);
    if (idx >= 0) {
      const s = sections[idx];
      return { bodyStart: s.bodyStart, bodyEnd: s.bodyEnd, isLast: s.bodyEnd >= content.length, needsLeadingEol: !content.slice(s.headingStart, s.bodyStart).endsWith('\n'), bodyStartsInComment: s.bodyStartsInComment };
    }
  }
  return null;
}

function appendSection(content: string, canonical: string, body: string, eol: string): string {
  const prefix = !content ? '' : content.endsWith(`${eol}${eol}`) ? '' : content.endsWith(eol) ? eol : `${eol}${eol}`;
  return `${content}${prefix}## ${canonical}${eol}${eol}${body}${eol}`;
}

function patchTextSpan(content: string, aliases: readonly string[], canonical: string, value: string, eol: string): string {
  const cleaned = redactPacketText(value, 320) || 'Not recorded.';
  const span = findWinningSectionSpan(content, aliases);
  if (!span) return appendSection(content, canonical, cleaned, eol);
  const parts: MdSpan[] = [];
  for (const piece of walkMarkdownLines(content.slice(span.bodyStart, span.bodyEnd), false, span.bodyStartsInComment).flatMap((info) => info.spans)) {
    const last = parts[parts.length - 1];
    if (last && last.isProtected === piece.isProtected) last.text += piece.text;
    else parts.push({ ...piece });
  }
  if (!parts.some((p) => p.isProtected)) {
    return `${content.slice(0, span.bodyStart)}${span.needsLeadingEol ? eol : ''}${eol}${cleaned}${eol}${span.isLast ? '' : eol}${content.slice(span.bodyEnd)}`;
  }
  let replaced = false;
  const rebuilt = parts.map((p) => {
    if (p.isProtected || !p.text.trim()) return p.text;
    if (!replaced) {
      replaced = true;
      return `${p.text.match(/^[\t \r\n]*/)?.[0] ?? ''}${cleaned}${p.text.match(/[\t \r\n]*$/)?.[0] ?? ''}`;
    }
    return p.text.replace(/[^\r\n]/g, '');
  }).join('');
  const patchedBody = replaced ? rebuilt : span.bodyStartsInComment ? `${rebuilt}${rebuilt.endsWith('\n') ? '' : eol}${cleaned}${eol}` : `${eol}${cleaned}${eol}${rebuilt}`;
  return `${content.slice(0, span.bodyStart)}${span.needsLeadingEol ? eol : ''}${patchedBody}${content.slice(span.bodyEnd)}`;
}

function patchBulletSpan(content: string, aliases: readonly string[], canonical: string, incoming: string[], eol: string): string {
  const cleaned = dedupeStrings(incoming);
  if (!cleaned.length) return content;
  const span = findWinningSectionSpan(content, aliases);
  if (!span) return appendSection(content, canonical, cleaned.map((item) => `- ${item}`).join(eol), eol);
  const existingBody = content.slice(span.bodyStart, span.bodyEnd);
  const existingSet = new Set(parseBulletSection(existingBody, span.bodyStartsInComment));
  const additions = cleaned.filter((item) => !existingSet.has(item));
  if (!additions.length) return content;
  const kept: string[] = [];
  for (const info of walkMarkdownLines(existingBody, false, span.bodyStartsInComment)) {
    if (info.spans.some((s) => s.isProtected)) { kept.push(info.raw); continue; }
    const stripped = info.line.trim().replace(/^[-*]\s+/, '').trim();
    if (stripped && PLACEHOLDER_RE.test(stripped)) continue;
    kept.push(info.raw);
  }
  while (kept.length && !kept[0].trim()) kept.shift();
  while (kept.length && !kept[kept.length - 1].trim()) kept.pop();
  let prefix = kept.join('');
  if (prefix && !prefix.endsWith('\n')) prefix += eol;
  const body = `${span.needsLeadingEol ? eol : ''}${span.bodyStartsInComment ? '' : eol}${prefix}${additions.map((item) => `- ${item}`).join(eol)}${eol}${span.isLast ? '' : eol}`;
  return `${content.slice(0, span.bodyStart)}${body}${content.slice(span.bodyEnd)}`;
}

export function writeShiftHandover(root: string, options: WriteShiftHandoverOptions = {}): WriteShiftHandoverResult {
  const absRoot = resolve(root);
  const gitState = observeGitState(absRoot);
  if (!options.branch?.trim() && gitState.identity_ok === false && gitState.branch === null) {
    throw new Error('Cannot resolve current Git branch for implicit shift handover write; pass --branch <name> explicitly.');
  }
  const target = resolveShiftTarget(absRoot, options.branch, gitState);
  assertScaffoldWriteDestination(absRoot, target.absolutePath, 'file');

  let archivedPath: string | undefined;
  const hasExisting = isContained(absRoot, target.absolutePath, 'file');
  const priorContent = hasExisting ? readFileSync(target.absolutePath, 'utf8') : '';

  if (options.archive && hasExisting) {
    const stamp = (options.now ?? new Date()).toISOString().replace(/[-:.]/g, '');
    const slug = target.branch ? sanitizeBranchSlug(target.branch) : 'handover';
    for (let suffix = 0; ; suffix += 1) {
      const relArchive = `.osc/shifts/archive/${stamp}-${slug}${suffix === 0 ? '' : `-${suffix + 1}`}.md`;
      const absArchive = join(absRoot, relArchive);
      assertScaffoldWriteDestination(absRoot, absArchive, 'file');
      mkdirSync(dirname(absArchive), { recursive: true });
      try {
        writeFileSync(absArchive, priorContent, { encoding: 'utf8', flag: 'wx' });
        archivedPath = relArchive;
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'EEXIST' && suffix < 1000) continue;
        throw error;
      }
    }
  }

  let output: string;
  if (options.reset || !hasExisting) {
    const freshSections: ParsedShiftHandover = {
      state: options.state !== undefined ? redactPacketText(options.state, 320) : '',
      decisions: dedupeStrings(options.decisions ?? []),
      dead_ends: dedupeStrings(options.deadEnds ?? []),
      verified: dedupeStrings(options.verified ?? []),
      next_step: options.nextStep !== undefined ? redactPacketText(options.nextStep, 320) : '',
    };
    output = renderShiftHandoverMarkdown(target.branch, freshSections);
  } else {
    const eol = priorContent.includes('\r\n') ? '\r\n' : '\n';
    output = priorContent;
    if (options.state !== undefined) output = patchTextSpan(output, ['state'], 'State', options.state, eol);
    if (options.decisions?.length) output = patchBulletSpan(output, ['decisions'], 'Decisions', options.decisions, eol);
    if (options.deadEnds?.length) output = patchBulletSpan(output, ['dead ends', 'dead-ends'], 'Dead Ends', options.deadEnds, eol);
    if (options.verified?.length) output = patchBulletSpan(output, ['verified'], 'Verified', options.verified, eol);
    if (options.nextStep !== undefined) output = patchTextSpan(output, ['next step', 'next steps', 'next'], 'Next Step', options.nextStep, eol);
  }

  writeFileUnder(absRoot, target.relativePath, output, 'shift handover');

  return {
    path: target.absolutePath,
    relativePath: target.relativePath,
    archivedPath,
    branch: target.branch,
    isBranchScoped: target.isBranchScoped,
    sections: parseShiftHandoverMarkdown(output),
  };
}

function summarizeOutputTail(stdout: string, stderr: string): string {
  const combined = [stdout, stderr].filter(Boolean).join('\n').trim();
  if (!combined) return '';
  const redacted = redactSecrets(combined.split(/\r?\n/).slice(-MAX_CHECK_TAIL_LINES).join('\n')).trim();
  return redacted.length <= MAX_CHECK_TAIL_CHARS ? redacted : `…${redacted.slice(-(MAX_CHECK_TAIL_CHARS - 1)).trimStart()}`;
}

function checkSlug(command: string, argv: string[], branch: string | null, displayRelCwd: string, rawRelCwd: string, prefixOverride?: string): string {
  const branchPart = prefixOverride ?? (branch ? sanitizeBranchSlug(branch) : 'main');
  // Build readable filename prefix from the redacted display cwd; digest the full lossless relative cwd.
  const cwdPart = displayRelCwd !== '.' ? `${slugifySegment(displayRelCwd, 24)}-` : '';
  const cmdPart = slugifySegment(command, 40);
  const hashInput = prefixOverride ? `${prefixOverride}\0${rawRelCwd}\0${argv.join('\0')}` : `${rawRelCwd}\0${argv.join('\0')}`;
  const hash = createHash('sha256').update(hashInput, 'utf8').digest('hex').slice(0, 8);
  return `${branchPart}--${cwdPart}${cmdPart}-${hash}`;
}

function safeReplayArgv(commandArgs: string[]): string[] | null {
  if (!commandArgs.length) return null;
  const total = commandArgs.reduce((sum, arg) => (/[\r\n\0]/.test(arg) || redactLocalText(arg) !== arg ? Infinity : sum + arg.length), 0);
  return total <= MAX_REPLAY_ARGV_CHARS ? [...commandArgs] : null;
}

function relativeCheckCwd(absRoot: string, execCwd: string): { cwd: string; rawRel: string; lossless: boolean } {
  const rawRelative = relative(realPathSafe(absRoot), realPathSafe(execCwd));
  const rel = toGitPath(rawRelative);
  if (!rel || rel === '.') return { cwd: '.', rawRel: '.', lossless: true };
  // Reject only true parent escapes (`..` or `../...`) or host-platform absolute paths (e.g. cross-drive on Windows).
  if (rel === '..' || rel.startsWith('../') || isAbsolute(rawRelative) || (process.platform === 'win32' && /^[A-Za-z]:/.test(rel))) {
    return { cwd: '.', rawRel: '.', lossless: false };
  }
  const display = redactPacketText(rel, 120);
  return { cwd: display, rawRel: rel, lossless: display === rel && !/[\r\n\0]/.test(rel) };
}

function ensureOscStateIgnored(root: string): void {
  const oscDir = join(root, '.osc');
  if (!isContained(root, oscDir, 'dir')) return;
  const ignorePath = join(oscDir, '.gitignore');
  const current = existsSync(ignorePath) ? (isContained(root, ignorePath, 'file') ? readFileSync(ignorePath, 'utf8') : null) : '';
  if (current === null || /^\s*state\/\s*$/m.test(current)) return;
  assertScaffoldWriteDestination(root, ignorePath, 'file');
  writeFileUnder(root, '.osc/.gitignore', current ? `${current.replace(/\s*$/, '')}\nstate/\n` : 'state/\n', 'osc gitignore');
}

function quoteWindowsCmdChunk(chunk: string): string {
  if (!chunk) return '';
  if (!chunk.includes('"')) return `"${chunk.replace(/(\\+)$/, '$1$1')}"`;
  const quoted = `"${chunk.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
  let out = '';
  let inQuotes = false;
  for (const ch of quoted) {
    if (ch === '"') { inQuotes = !inQuotes; out += ch; continue; }
    out += !inQuotes && /[()!^<>&|]/.test(ch) ? `^${ch}` : ch;
  }
  return out;
}

function escapeWindowsCmdArg(arg: string): string {
  if (/[\r\n\0]/.test(arg)) throw new Error('Windows batch arguments cannot contain CR, LF, or NUL bytes.');
  if (arg.length === 0) return '""';
  // Exclude `=`, `,`, `;`, and whitespace from the unquoted set because cmd.exe splits batch %1/%2 on them.
  if (/^[A-Za-z0-9_./:@+-]+$/.test(arg)) return arg;
  // Split around `%` and join with unquoted `^%` so cmd.exe never expands `%ENV%` while preserving
  // &, |, <, >, (, ), ^ literally inside double quotes (zero empty `""` pairs).
  if (arg.includes('%')) return arg.split('%').map(quoteWindowsCmdChunk).join('^%');
  return quoteWindowsCmdChunk(arg);
}

export function resolveCheckCommand(
  cmd: string,
  args: string[],
  env: { platform?: NodeJS.Platform; pathEnv?: string; pathExt?: string; comSpec?: string; execPath?: string; exists?: (p: string) => boolean } = {},
): { command: string; argv: string[]; windowsVerbatim?: boolean } {
  const platform = env.platform ?? process.platform;
  if (platform !== 'win32') return { command: cmd, argv: args };
  const exists = env.exists ?? existsSync;
  const pathEnv = env.pathEnv ?? (process.env.PATH ?? process.env.Path ?? '');
  const rawExts = (env.pathExt ?? process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
    .split(';').map((e) => e.trim().toLowerCase()).filter(Boolean);
  const pathExts = rawExts.length ? rawExts : ['.com', '.exe', '.bat', '.cmd'];
  const joinWin = (dir: string, leaf: string) => `${dir.replace(/[\\/]+$/, '')}\\${leaf}`;
  const hasSep = cmd.includes('\\') || cmd.includes('/');
  const hasExt = /\.[a-z0-9]+$/i.test(cmd);

  const findResolved = (): string | null => {
    if (hasSep) {
      if (hasExt) return exists(cmd) ? cmd : null;
      for (const ext of pathExts) if (exists(`${cmd}${ext}`)) return `${cmd}${ext}`;
      return null;
    }
    for (const dir of pathEnv.split(';').map((d) => d.trim()).filter(Boolean)) {
      if (hasExt) {
        const direct = joinWin(dir, cmd);
        if (exists(direct)) return direct;
      } else {
        for (const ext of pathExts) {
          const candidate = joinWin(dir, `${cmd}${ext}`);
          if (exists(candidate)) return candidate;
        }
      }
    }
    return null;
  };

  const resolved = findResolved();
  const target = resolved ?? cmd;
  if (!/\.(?:cmd|bat)$/i.test(target)) return { command: resolved ?? cmd, argv: args };

  const line = `"${[escapeWindowsCmdArg(target), ...args.map(escapeWindowsCmdArg)].join(' ')}"`;
  return { command: env.comSpec || process.env.ComSpec || 'cmd.exe', argv: ['/d', '/s', '/c', line], windowsVerbatim: true };
}

export function runObservedCheck(
  root: string,
  commandArgs: string[],
  options: { cwd?: string; timeoutMs?: number; now?: Date } = {},
): { receipt: CheckReceipt; receiptPath: string; stdout: string; stderr: string } {
  if (!commandArgs.length || !commandArgs[0].trim()) {
    throw new Error('Missing command to run. Usage: osc check -- <command> [args...]');
  }
  const absRoot = resolve(root);
  const execCwd = options.cwd ? resolve(options.cwd) : absRoot;
  const { cwd: relCwd, rawRel: rawRelCwd, lossless: cwdLossless } = relativeCheckCwd(absRoot, execCwd);
  const checksDir = join(absRoot, '.osc', 'state', 'checks');
  assertScaffoldWriteDestination(absRoot, join(checksDir, 'latest.json'), 'file');
  mkdirSync(checksDir, { recursive: true });
  ensureOscStateIgnored(absRoot);

  const gitBefore = observeGitState(absRoot);
  const [cmd, ...args] = commandArgs;
  const launched = resolveCheckCommand(cmd, args);
  const started = Date.now();
  const result = spawnSync(launched.command, launched.argv, {
    cwd: execCwd,
    encoding: 'utf8',
    shell: false,
    windowsVerbatimArguments: launched.windowsVerbatim,
    maxBuffer: 8 * 1024 * 1024,
    timeout: options.timeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS,
  });
  const durationMs = Math.max(0, Date.now() - started);
  const errCode = (result.error as NodeJS.ErrnoException | undefined)?.code;
  const timedOut = errCode === 'ETIMEDOUT';
  const failedByExec = Boolean(result.error || result.signal);
  const exitCode = failedByExec
    ? (timedOut ? 124 : (typeof result.status === 'number' && result.status !== 0 ? result.status : 1))
    : (typeof result.status === 'number' ? result.status : 1);
  const passed = !failedByExec && exitCode === 0;
  const stdout = result.stdout ?? '';
  const execDiag = timedOut
    ? `Command timed out (${errCode})`
    : result.signal
      ? `Command terminated by signal ${result.signal}`
      : result.error
        ? result.error.message
        : '';
  const stderr = [result.stderr ?? '', execDiag].filter(Boolean).join('\n');

  const gitAfter = observeGitState(absRoot);
  const isReady = (g: ObservedGitState) => g.is_git_repo && g.identity_ok !== false && g.observation_ok !== false;
  const bothReady = isReady(gitBefore) && isReady(gitAfter);
  const bothObserved = Boolean(bothReady && gitBefore.working_tree_fingerprint && gitAfter.working_tree_fingerprint);
  const branchConflict = Boolean(
    gitBefore.identity_ok === false ||
    gitAfter.identity_ok === false ||
    gitBefore.is_git_repo !== gitAfter.is_git_repo ||
    (gitBefore.is_git_repo && normalizeBranch(gitBefore.branch) !== normalizeBranch(gitAfter.branch)),
  );
  const branchIdentity: CheckReceipt['branch_identity'] = branchConflict
    ? 'unavailable'
    : !gitBefore.is_git_repo
      ? 'non_git'
      : gitBefore.branch === null
        ? 'detached'
        : 'named';
  const mutatedDuringRun = Boolean(
    branchConflict ||
    (bothReady &&
      (gitBefore.head_sha !== gitAfter.head_sha ||
        (bothObserved && gitBefore.working_tree_fingerprint !== gitAfter.working_tree_fingerprint))),
  );
  const fingerprint = bothObserved ? gitBefore.working_tree_fingerprint : null;
  const nonHandoverFp = bothObserved && !mutatedDuringRun &&
    gitBefore.non_handover_fingerprint && gitAfter.non_handover_fingerprint &&
    gitBefore.non_handover_fingerprint === gitAfter.non_handover_fingerprint &&
    gitBefore.handover_scope_path === gitAfter.handover_scope_path
    ? gitBefore.non_handover_fingerprint
    : null;
  const recordedBranch = branchConflict ? null : gitAfter.branch;
  const commandDisplay = redactPacketText(commandArgs.join(' '), 180);
  const recordedAt = (options.now ?? new Date()).toISOString();
  const slugPrefix = branchConflict ? 'conflict' : branchIdentity === 'non_git' ? 'non-git' : undefined;
  const id = checkSlug(commandDisplay, commandArgs, recordedBranch, relCwd, rawRelCwd, slugPrefix);

  const receipt: CheckReceipt = {
    schema: CHECK_RECEIPT_SCHEMA, id, recorded_at: recordedAt, branch: recordedBranch, cwd: relCwd,
    command: commandDisplay, argv: commandArgs.map((part) => redactPacketText(part, 120)),
    replay_argv: cwdLossless ? safeReplayArgv(commandArgs) : null,
    exit_code: exitCode, status: passed ? 'pass' : 'fail', duration_ms: durationMs,
    head_sha: gitBefore.head_sha, head_short: gitBefore.head_short,
    dirty_at_run: (gitBefore.dirty_count ?? 0) > 0 || (gitAfter.dirty_count ?? 0) > 0,
    mutated_during_run: mutatedDuringRun,
    ...(branchConflict ? { branch_conflict: true } : {}),
    branch_identity: branchIdentity,
    working_tree_fingerprint: fingerprint,
    fingerprint_scope_version: FINGERPRINT_SCOPE_VERSION,
    handover_scope_path: gitBefore.handover_scope_path ?? null, handover_scope_branch: gitBefore.branch,
    non_handover_fingerprint: nonHandoverFp, output_tail: summarizeOutputTail(stdout, stderr),
  };

  const receiptRel = `.osc/state/checks/${id}.json`;
  const latestRel = '.osc/state/checks/latest.json';
  const receiptFile = join(checksDir, `${id}.json`);
  const serialized = `${JSON.stringify(receipt, null, 2)}\n`;
  assertScaffoldWriteDestination(absRoot, receiptFile, 'file');
  writeFileUnder(absRoot, receiptRel, serialized, 'check receipt');
  assertScaffoldWriteDestination(absRoot, join(checksDir, 'latest.json'), 'file');
  writeFileUnder(absRoot, latestRel, serialized, 'latest check receipt');

  return { receipt, receiptPath: toGitPath(relative(absRoot, receiptFile)), stdout, stderr };
}

const normalizeBranch = (branch: unknown): string | null => (typeof branch === 'string' && branch.trim() ? branch.trim() : null);

export function evaluateCheckReceipt(receipt: CheckReceipt, currentGit: ObservedGitState): EvaluatedCheckReceipt {
  const out = (freshness: EvaluatedCheckReceipt['freshness'], snapshot_status: SnapshotStatus, stale_reason: string | null): EvaluatedCheckReceipt =>
    ({ ...receipt, freshness, snapshot_status, stale_reason });
  if (!currentGit.is_git_repo || currentGit.identity_ok === false) return out('unknown', 'unknown', null);
  const currentBranch = normalizeBranch(currentGit.branch);
  const receiptBranch = normalizeBranch(receipt.branch);
  const scopeBranch = receipt.handover_scope_branch === undefined ? receiptBranch : normalizeBranch(receipt.handover_scope_branch);
  if (receiptBranch !== currentBranch || (receipt.fingerprint_scope_version === FINGERPRINT_SCOPE_VERSION && scopeBranch !== currentBranch)) {
    return out('stale', 'branch_mismatch', `recorded on ${receiptBranch ?? 'detached HEAD'} while checkout is ${currentBranch ?? 'detached HEAD'}`);
  }
  if (receipt.mutated_during_run) return out('stale', 'mutated_during_run', 'working tree changed while check was running');
  if (typeof receipt.head_sha === 'string' && receipt.head_sha && currentGit.head_sha && receipt.head_sha !== currentGit.head_sha) {
    const fromShort = typeof receipt.head_short === 'string' && receipt.head_short ? receipt.head_short : receipt.head_sha.slice(0, 7);
    return out('stale', 'head_moved', `HEAD moved from ${fromShort} to ${currentGit.head_short ?? currentGit.head_sha.slice(0, 7)}`);
  }
  if (
    currentGit.observation_ok === false ||
    (receipt.fingerprint_scope_version !== undefined && receipt.fingerprint_scope_version !== FINGERPRINT_SCOPE_VERSION) ||
    !receipt.working_tree_fingerprint || !currentGit.working_tree_fingerprint
  ) return out('unknown', 'unknown', null);
  if (receipt.working_tree_fingerprint === currentGit.working_tree_fingerprint) return out('fresh', 'unchanged', null);
  if (
    receipt.fingerprint_scope_version === FINGERPRINT_SCOPE_VERSION &&
    receipt.non_handover_fingerprint && currentGit.non_handover_fingerprint &&
    receipt.handover_scope_path && currentGit.handover_scope_path &&
    receipt.handover_scope_path === currentGit.handover_scope_path && scopeBranch === currentBranch &&
    receipt.non_handover_fingerprint === currentGit.non_handover_fingerprint
  ) {
    return out('stale', 'handover_only_changed', `differs only at handover path (${currentGit.handover_scope_path})`);
  }
  return out('stale', 'changed', 'Git-visible snapshot changed since run');
}

function isValidCheckReceipt(value: unknown): value is CheckReceipt {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Partial<CheckReceipt>;
  const optStrOrNull = (v: unknown) => v === undefined || v === null || typeof v === 'string';
  const statusConsistent =
    (r.status === 'pass' && r.exit_code === 0) ||
    (r.status === 'fail' && typeof r.exit_code === 'number' && Number.isFinite(r.exit_code) && r.exit_code !== 0);
  const validIdentity =
    r.branch_identity === undefined ||
    r.branch_identity === 'named' ||
    r.branch_identity === 'detached' ||
    r.branch_identity === 'non_git' ||
    r.branch_identity === 'unavailable';
  return (
    r.schema === CHECK_RECEIPT_SCHEMA &&
    typeof r.command === 'string' && r.command.length > 0 &&
    typeof r.recorded_at === 'string' && r.recorded_at.length > 0 &&
    statusConsistent &&
    validIdentity &&
    (r.duration_ms === undefined || (typeof r.duration_ms === 'number' && Number.isFinite(r.duration_ms) && r.duration_ms >= 0)) &&
    (r.cwd === undefined || typeof r.cwd === 'string') &&
    (r.output_tail === undefined || typeof r.output_tail === 'string') &&
    (r.mutated_during_run === undefined || typeof r.mutated_during_run === 'boolean') &&
    (r.branch_conflict === undefined || typeof r.branch_conflict === 'boolean') &&
    (r.fingerprint_scope_version === undefined || (typeof r.fingerprint_scope_version === 'number' && Number.isInteger(r.fingerprint_scope_version))) &&
    optStrOrNull(r.branch) &&
    optStrOrNull(r.handover_scope_branch) &&
    optStrOrNull(r.handover_scope_path) &&
    optStrOrNull(r.head_sha) &&
    optStrOrNull(r.head_short) &&
    optStrOrNull(r.working_tree_fingerprint) &&
    optStrOrNull(r.non_handover_fingerprint)
  );
}

function listTrackedCheckReceiptNames(root: string): Set<string> | null {
  const budget: ObserveBudget = { deadlineAt: Date.now() + OBSERVE_DEADLINE_MS, remainingBytes: OBSERVE_MAX_BYTES, exceeded: false };
  const res = runGitCmd(realPathSafe(root), ['ls-files', '-z', '--cached', '--', '.osc/state', '.osc/state/checks'], budget, true);
  if (!res.ok) return null;
  const tracked = new Set<string>();
  const prefix = '.osc/state/checks/';
  for (const raw of res.stdout.split('\0')) {
    if (!raw) continue;
    if (raw === '.osc/state' || raw === '.osc/state/checks') return null;
    if (!raw.startsWith(prefix)) continue;
    const leaf = raw.slice(prefix.length);
    if (!leaf || leaf.includes('/')) continue;
    tracked.add(leaf);
    if (process.platform === 'win32' || process.platform === 'darwin') tracked.add(leaf.toLowerCase());
  }
  return tracked;
}

export function evaluateCheckReceipts(
  root: string,
  gitState?: ObservedGitState,
  options?: { limit?: number; diagnostics?: string[]; trackedDiagnostics?: string[] },
): EvaluatedCheckReceipt[] {
  const absRoot = resolve(root);
  const checksDir = join(absRoot, '.osc', 'state', 'checks');
  if (!isContained(absRoot, checksDir, 'dir')) return [];

  const currentGit = gitState ?? observeGitState(absRoot);
  if (currentGit.identity_ok === false) return [];
  const currentBranch = normalizeBranch(currentGit.branch);
  const entries = readdirSync(checksDir).sort().filter((name) => name.endsWith('.json') && name !== 'latest.json');
  if (entries.length === 0) return [];
  const trackedNames = currentGit.is_git_repo ? listTrackedCheckReceiptNames(absRoot) : null;
  if (currentGit.is_git_repo && trackedNames === null) return [];
  const receipts: CheckReceipt[] = [];
  for (const name of entries) {
    if (trackedNames && (trackedNames.has(name) || ((process.platform === 'win32' || process.platform === 'darwin') && trackedNames.has(name.toLowerCase())))) {
      options?.trackedDiagnostics?.push(`Skipped Git-tracked check receipt: ${name}`);
      continue;
    }
    const full = join(checksDir, name);
    if (!isContained(absRoot, full, 'file')) continue;
    try {
      const parsed = JSON.parse(readFileSync(full, 'utf8')) as unknown;
      if (!isValidCheckReceipt(parsed)) {
        options?.diagnostics?.push(`Skipped damaged check receipt: ${name}`);
        continue;
      }
      if (parsed.branch_conflict || parsed.branch_identity === 'unavailable') continue;
      const receiptBranch = normalizeBranch(parsed.branch);
      const scopeBranch = parsed.handover_scope_branch === undefined ? receiptBranch : normalizeBranch(parsed.handover_scope_branch);
      const hasRecordedCommit = typeof parsed.head_sha === 'string' && GIT_OID_PATTERN.test(parsed.head_sha);
      if (currentGit.is_git_repo) {
        if (parsed.branch_identity === 'non_git') continue;
        // Legacy v0.37 null-branch receipts without branch_identity require a recorded commit OID to qualify for detached HEAD.
        if (currentBranch === null && parsed.branch_identity === undefined && !hasRecordedCommit) continue;
        if (receiptBranch !== currentBranch || scopeBranch !== currentBranch) continue;
      } else {
        // Outside Git, exclude named-branch and detached-HEAD receipts copied from a Git checkout.
        if (parsed.branch_identity === 'named' || parsed.branch_identity === 'detached' || receiptBranch !== null || scopeBranch !== null || hasRecordedCommit) continue;
      }
      receipts.push({
        ...parsed,
        branch: receiptBranch,
        cwd: typeof parsed.cwd === 'string' && parsed.cwd ? parsed.cwd : '.',
        duration_ms: typeof parsed.duration_ms === 'number' ? parsed.duration_ms : 0,
        output_tail: typeof parsed.output_tail === 'string' ? parsed.output_tail : '',
        replay_argv: Array.isArray(parsed.replay_argv) && parsed.replay_argv.every((v) => typeof v === 'string') ? parsed.replay_argv : null,
      });
    } catch {
      options?.diagnostics?.push(`Skipped unreadable check receipt: ${name}`);
      continue;
    }
  }

  receipts.sort((a, b) => b.recorded_at.localeCompare(a.recorded_at));
  const limit = options?.limit ?? 6;
  const selected = Number.isFinite(limit) ? receipts.slice(0, limit) : receipts;
  return selected.map((receipt) => evaluateCheckReceipt(receipt, currentGit));
}

function isRegularFsEntry(path: string, kind: 'file' | 'dir'): boolean {
  try {
    const st = lstatSync(path);
    return kind === 'file' ? st.isFile() : st.isDirectory();
  } catch {
    return false;
  }
}

export function findScaffoldRoot(start = process.cwd()): string | null {
  let current = resolve(start);
  while (true) {
    const oscDir = join(current, '.osc');
    if (isRegularFsEntry(oscDir, 'dir')) {
      if (
        isRegularFsEntry(join(oscDir, 'context.md'), 'file') ||
        isRegularFsEntry(join(oscDir, 'handover.md'), 'file') ||
        isRegularFsEntry(join(oscDir, 'shifts'), 'dir') ||
        isRegularFsEntry(join(oscDir, 'plans'), 'dir')
      ) {
        return current;
      }
    }
    // Never walk across an independent Git checkout or worktree boundary.
    if (existsSync(join(current, '.git'))) return null;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

export interface ParsedMarkdownSection {
  heading: string;
  body: string;
  line: number;
}

export function parseMarkdownSections(markdown: string): ParsedMarkdownSection[] {
  return scanHandoverSections(markdown).map((section) => ({
    heading: section.heading,
    line: section.headingLine,
    body: section.body.trim(),
  }));
}
