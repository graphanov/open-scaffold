import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { redactLocalText, redactPacketText } from './handoff.js';
import { assertScaffoldWriteDestination } from './init.js';
import { assertNoSymlinkComponents, isInside } from './path-safety.js';
import { redactSecrets } from './redaction.js';
import { parseMarkdownSections } from './scaffold.js';

export const SHIFT_HANDOVER_SCHEMA = 'open-scaffold.shift-handover.v1';
export const CHECK_RECEIPT_SCHEMA = 'open-scaffold.check-receipt.v1';

const DEFAULT_BRANCHES = new Set(['main', 'master']);
const DEFAULT_CHECK_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_CHECK_TAIL_CHARS = 1000;
const MAX_CHECK_TAIL_LINES = 12;
const MAX_UNTRACKED_HASH_BYTES = 16 * 1024 * 1024;
const MAX_REPLAY_ARGV_CHARS = 1024;
const MAX_SUBMODULE_DEPTH = 4;

export interface ObservedGitState {
  is_git_repo: boolean;
  branch: string | null;
  is_default_branch: boolean;
  head_sha: string | null;
  head_short: string | null;
  head_subject: string | null;
  dirty_count: number;
  dirty_files: string[];
  diff_stat: string | null;
  working_tree_fingerprint: string | null;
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
  working_tree_fingerprint: string | null;
  output_tail: string;
}

export interface EvaluatedCheckReceipt extends CheckReceipt {
  freshness: 'fresh' | 'stale' | 'unknown';
  stale_reason: string | null;
}

function runGit(root: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 16 * 1024 * 1024,
      timeout: 5000,
    });
  } catch {
    return null;
  }
}

function slugifySegment(value: string, maxLen: number): string {
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '');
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
    const path = token.slice(3);
    let origPath: string | undefined;
    if (xy[0] === 'R' || xy[0] === 'C' || xy[1] === 'R' || xy[1] === 'C') {
      origPath = tokens[i + 1] || undefined;
      i += 1;
    }
    entries.push({ xy, path, origPath });
  }
  return entries;
}

function hashUntrackedPath(root: string, relPath: string): string | null {
  const absPath = join(root, relPath);
  try {
    const st = lstatSync(absPath);
    if (st.isSymbolicLink()) {
      const linkHash = createHash('sha256').update(readlinkSync(absPath), 'utf8').digest('hex').slice(0, 16);
      return `${relPath}:symlink:${linkHash}`;
    }
    if (st.isFile()) {
      if (st.size <= MAX_UNTRACKED_HASH_BYTES) {
        const contentHash = createHash('sha256').update(readFileSync(absPath)).digest('hex').slice(0, 16);
        return `${relPath}:file:${st.mode & 0o777}:${st.size}:${contentHash}`;
      }
      return null;
    }
    return null;
  } catch {
    return null;
  }
}

function isNestedGitWorktree(absPath: string): boolean {
  try {
    return lstatSync(absPath).isDirectory() && existsSync(join(absPath, '.git'));
  } catch {
    return false;
  }
}

export function observeGitState(root: string, depth = 0): ObservedGitState {
  const inside = runGit(root, ['rev-parse', '--is-inside-work-tree']);
  if (!inside || inside.trim() !== 'true') {
    return {
      is_git_repo: false,
      branch: null,
      is_default_branch: true,
      head_sha: null,
      head_short: null,
      head_subject: null,
      dirty_count: 0,
      dirty_files: [],
      diff_stat: null,
      working_tree_fingerprint: null,
    };
  }
  const gitTopLevel = runGit(root, ['rev-parse', '--show-toplevel'])?.trim() || root;
  const realGitRoot = (() => { try { return realpathSync(gitTopLevel); } catch { return resolve(gitTopLevel); } })();
  const realOscState = (() => {
    const absRoot = resolve(root);
    const realRoot = (() => { try { return realpathSync(absRoot); } catch { return absRoot; } })();
    return relative(realGitRoot, join(realRoot, '.osc', 'state')).replace(/\\/g, '/').replace(/\/+$/, '');
  })();
  const branchRaw = runGit(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])?.trim() ?? null;
  const branch = branchRaw || null;
  const headSha = runGit(root, ['rev-parse', '--verify', 'HEAD'])?.trim() || null;
  const headShort = headSha ? headSha.slice(0, 7) : null;
  const headSubjectRaw = headSha ? runGit(root, ['log', '-1', '--pretty=%s'])?.trim() ?? null : null;
  const headSubject = headSubjectRaw ? redactPacketText(headSubjectRaw, 120) : null;
  const statusPorcelain = runGit(root, ['status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=none', '-z']);
  const diffWorking = runGit(root, ['diff', '--no-color', '--binary']);
  const diffCached = runGit(root, ['diff', '--cached', '--no-color', '--binary']);
  const trackedEntries = statusPorcelain === null
    ? []
    : parsePorcelainZ(statusPorcelain).filter(
      (entry) =>
        entry.path !== '.osc/state' &&
        !entry.path.startsWith('.osc/state/') &&
        (!realOscState || realOscState.startsWith('..') || (entry.path !== realOscState && !entry.path.startsWith(`${realOscState}/`))),
    );
  const dirtyFiles = trackedEntries
    .slice(0, 20)
    .map((entry) => redactPacketText(entry.path, 120))
    .filter(Boolean);
  const diffStatRaw = runGit(root, ['diff', '--stat']) ?? '';
  const diffStatSummary = diffStatRaw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).at(-1) ?? null;

  let fingerprintValid = statusPorcelain !== null && diffWorking !== null && diffCached !== null;
  const statusFingerprintLines = trackedEntries.map((entry) =>
    entry.origPath ? `${entry.xy} ${entry.origPath} -> ${entry.path}` : `${entry.xy} ${entry.path}`,
  );
  const untrackedFingerprints: string[] = [];
  const nestedFingerprints: string[] = [];
  if (fingerprintValid) {
    for (const entry of trackedEntries) {
      const normalizedRel = entry.path.replace(/\/+$/, '');
      const absEntry = join(realGitRoot, normalizedRel);
      if (isNestedGitWorktree(absEntry)) {
        if (depth >= MAX_SUBMODULE_DEPTH) {
          fingerprintValid = false;
          break;
        }
        const subState = observeGitState(absEntry, depth + 1);
        if (!subState.is_git_repo || !subState.working_tree_fingerprint) {
          fingerprintValid = false;
          break;
        }
        nestedFingerprints.push(`sub:${normalizedRel}:${subState.head_sha ?? 'none'}:${subState.working_tree_fingerprint}`);
      } else if (entry.xy === '??') {
        const hashed = hashUntrackedPath(realGitRoot, entry.path);
        if (hashed === null) {
          fingerprintValid = false;
          break;
        }
        untrackedFingerprints.push(hashed);
      }
    }
  }
  const workingTreeFingerprint = fingerprintValid
    ? createHash('sha256').update([
      headSha ?? 'no-head',
      ...statusFingerprintLines,
      '---untracked---',
      ...untrackedFingerprints,
      '---nested---',
      ...nestedFingerprints,
      '---diff---',
      diffWorking!,
      '---cached---',
      diffCached!,
    ].join('\n'), 'utf8').digest('hex').slice(0, 16)
    : null;

  return {
    is_git_repo: true,
    branch,
    is_default_branch: branch === null || DEFAULT_BRANCHES.has(branch),
    head_sha: headSha,
    head_short: headShort,
    head_subject: headSubject,
    dirty_count: trackedEntries.length,
    dirty_files: dirtyFiles,
    diff_stat: diffStatSummary ? redactPacketText(diffStatSummary, 120) : null,
    working_tree_fingerprint: workingTreeFingerprint,
  };
}

export function resolveShiftTarget(
  root: string,
  explicitBranch?: string,
  gitState?: ObservedGitState,
): { relativePath: string; absolutePath: string; branch: string | null; isBranchScoped: boolean } {
  const observed = gitState ?? observeGitState(root);
  const branch = explicitBranch?.trim() || observed.branch;
  const isDefault = branch === null || DEFAULT_BRANCHES.has(branch);
  const relativePath = isDefault
    ? '.osc/handover.md'
    : `.osc/shifts/${sanitizeBranchSlug(branch)}.md`;
  return {
    relativePath,
    absolutePath: join(root, relativePath),
    branch,
    isBranchScoped: !isDefault,
  };
}

function parseBulletSection(body: string): string[] {
  const items: string[] = [];
  for (const rawLine of body.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('<!--')) continue;
    const bullet = trimmed.match(/^[-*]\s+(.+)$/);
    const text = bullet ? bullet[1].trim() : trimmed;
    if (!text || /^none\.?$/i.test(text) || /^not recorded\.?$/i.test(text) || /^todo:/i.test(text)) continue;
    items.push(redactPacketText(text, 220));
  }
  return items;
}

function parseTextSection(body: string): string {
  const lines = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('<!--'));
  const joined = lines.join(' ').trim();
  if (!joined || /^none\.?$/i.test(joined) || /^not recorded\.?$/i.test(joined) || /^todo:/i.test(joined)) return '';
  return redactPacketText(joined, 320);
}

export function parseShiftHandoverMarkdown(markdown: string): ParsedShiftHandover {
  const sections = new Map<string, string>();
  for (const section of parseMarkdownSections(markdown)) {
    sections.set(section.heading.toLowerCase(), section.body);
  }
  return {
    state: parseTextSection(sections.get('state') ?? ''),
    decisions: parseBulletSection(sections.get('decisions') ?? ''),
    dead_ends: parseBulletSection(sections.get('dead ends') ?? sections.get('dead-ends') ?? ''),
    verified: parseBulletSection(sections.get('verified') ?? ''),
    next_step: parseTextSection(sections.get('next step') ?? sections.get('next steps') ?? sections.get('next') ?? ''),
  };
}

function isContainedPath(root: string, targetPath: string): boolean {
  try {
    const absRoot = resolve(root);
    const absTarget = resolve(targetPath);
    assertNoSymlinkComponents(absRoot, absTarget, 'shift path');
    return isInside(realpathSync(absRoot), realpathSync(absTarget));
  } catch {
    return false;
  }
}

function isContainedRegularFile(root: string, targetPath: string): boolean {
  try {
    if (!lstatSync(targetPath).isFile()) return false;
    return isContainedPath(root, targetPath);
  } catch {
    return false;
  }
}

function isContainedDirectory(root: string, targetPath: string): boolean {
  try {
    if (!lstatSync(targetPath).isDirectory()) return false;
    return isContainedPath(root, targetPath);
  } catch {
    return false;
  }
}

export function readShiftHandover(
  root: string,
  explicitBranch?: string,
  gitState?: ObservedGitState,
): ShiftHandoverState {
  const target = resolveShiftTarget(root, explicitBranch, gitState);
  if (isContainedRegularFile(root, target.absolutePath)) {
    const content = readFileSync(target.absolutePath, 'utf8');
    return {
      present: true,
      path: target.relativePath,
      branch: target.branch,
      is_branch_scoped: target.isBranchScoped,
      sections: parseShiftHandoverMarkdown(content),
    };
  }
  // On a feature branch without a branch shift yet, fall back read-only to .osc/handover.md if present.
  const fallbackPath = join(root, '.osc', 'handover.md');
  if (target.isBranchScoped && isContainedRegularFile(root, fallbackPath)) {
    const content = readFileSync(fallbackPath, 'utf8');
    return {
      present: true,
      path: '.osc/handover.md',
      branch: target.branch,
      is_branch_scoped: false,
      sections: parseShiftHandoverMarkdown(content),
    };
  }
  return {
    present: false,
    path: target.relativePath,
    branch: target.branch,
    is_branch_scoped: target.isBranchScoped,
    sections: { state: '', decisions: [], dead_ends: [], verified: [], next_step: '' },
  };
}

export function renderShiftHandoverMarkdown(branch: string | null, sections: ParsedShiftHandover): string {
  const title = branch ? `# Shift Handover: ${branch}` : '# Shift Handover';
  const formatBullets = (items: string[]) => (items.length ? items.map((item) => `- ${item}`) : ['- None.']);
  return [
    title,
    '',
    '## State',
    '',
    sections.state || 'Not recorded.',
    '',
    '## Decisions',
    '',
    ...formatBullets(sections.decisions),
    '',
    '## Dead Ends',
    '',
    ...formatBullets(sections.dead_ends),
    '',
    '## Verified',
    '',
    ...formatBullets(sections.verified),
    '',
    '## Next Step',
    '',
    sections.next_step || 'Not recorded.',
    '',
  ].join('\n');
}

function dedupeStrings(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const cleaned = redactPacketText(raw, 220);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

export function writeShiftHandover(root: string, options: WriteShiftHandoverOptions = {}): WriteShiftHandoverResult {
  const absRoot = resolve(root);
  const gitState = observeGitState(absRoot);
  const target = resolveShiftTarget(absRoot, options.branch, gitState);
  assertScaffoldWriteDestination(absRoot, target.absolutePath, 'file');

  let archivedPath: string | undefined;
  const existing = !options.reset && isContainedRegularFile(absRoot, target.absolutePath)
    ? parseShiftHandoverMarkdown(readFileSync(target.absolutePath, 'utf8'))
    : { state: '', decisions: [], dead_ends: [], verified: [], next_step: '' };

  if (options.archive && isContainedRegularFile(absRoot, target.absolutePath)) {
    const now = options.now ?? new Date();
    const stamp = now.toISOString().replace(/[-:.]/g, '');
    const slug = target.branch ? sanitizeBranchSlug(target.branch) : 'handover';
    const priorContent = readFileSync(target.absolutePath, 'utf8');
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

  const attachBranchChecks = !options.branch || options.branch.trim() === gitState.branch;
  const freshChecks = attachBranchChecks
    ? evaluateCheckReceipts(absRoot, gitState)
      .filter((receipt) => receipt.freshness === 'fresh')
      .map((receipt) => {
        const cwdPart = receipt.cwd && receipt.cwd !== '.' ? ` (in ${receipt.cwd})` : '';
        return `${receipt.command}${cwdPart} -> ${receipt.status.toUpperCase()} (${receipt.head_short ?? 'local'}, ${receipt.duration_ms}ms)`;
      })
    : [];

  const verifiedInput = options.verified?.length
    ? [...existing.verified, ...options.verified]
    : existing.verified.length > 0
      ? [...existing.verified, ...freshChecks]
      : freshChecks;

  const sections: ParsedShiftHandover = {
    state: options.state !== undefined ? redactPacketText(options.state, 320) : existing.state,
    decisions: dedupeStrings([...existing.decisions, ...(options.decisions ?? [])]),
    dead_ends: dedupeStrings([...existing.dead_ends, ...(options.deadEnds ?? [])]),
    verified: dedupeStrings(verifiedInput),
    next_step: options.nextStep !== undefined ? redactPacketText(options.nextStep, 320) : existing.next_step,
  };

  mkdirSync(dirname(target.absolutePath), { recursive: true });
  writeFileSync(target.absolutePath, renderShiftHandoverMarkdown(target.branch, sections), 'utf8');

  return {
    path: target.absolutePath,
    relativePath: target.relativePath,
    archivedPath,
    branch: target.branch,
    isBranchScoped: target.isBranchScoped,
    sections,
  };
}

function summarizeOutputTail(stdout: string, stderr: string): string {
  const combined = [stdout, stderr].filter(Boolean).join('\n').trim();
  if (!combined) return '';
  const lines = combined.split(/\r?\n/).slice(-MAX_CHECK_TAIL_LINES);
  const redacted = redactSecrets(lines.join('\n')).trim();
  if (redacted.length <= MAX_CHECK_TAIL_CHARS) return redacted;
  return `…${redacted.slice(-(MAX_CHECK_TAIL_CHARS - 1)).trimStart()}`;
}

function checkSlug(command: string, argv: string[], branch: string | null, relCwd: string): string {
  const branchPart = branch ? sanitizeBranchSlug(branch) : 'main';
  const cwdPart = relCwd !== '.' ? `${slugifySegment(relCwd, 24)}-` : '';
  const cmdPart = slugifySegment(command, 40);
  const hash = createHash('sha256').update(`${relCwd}\0${argv.join('\0')}`, 'utf8').digest('hex').slice(0, 8);
  return `${branchPart}--${cwdPart}${cmdPart}-${hash}`;
}

function safeReplayArgv(commandArgs: string[]): string[] | null {
  if (!commandArgs.length) return null;
  let totalChars = 0;
  for (const arg of commandArgs) {
    if (/[\r\n\0]/.test(arg)) return null;
    if (redactLocalText(arg) !== arg) return null;
    totalChars += arg.length;
    if (totalChars > MAX_REPLAY_ARGV_CHARS) return null;
  }
  return [...commandArgs];
}

function relativeCheckCwd(absRoot: string, execCwd: string): { cwd: string; lossless: boolean } {
  const realRoot = (() => { try { return realpathSync(absRoot); } catch { return absRoot; } })();
  const realExec = (() => { try { return realpathSync(execCwd); } catch { return execCwd; } })();
  const rel = relative(realRoot, realExec).replace(/\\/g, '/');
  if (!rel || rel === '.') return { cwd: '.', lossless: true };
  if (rel.startsWith('..') || /^[A-Za-z]:/.test(rel)) return { cwd: '.', lossless: false };
  const display = redactPacketText(rel, 120);
  return { cwd: display, lossless: display === rel && !/[\r\n\0]/.test(rel) };
}

function ensureOscStateIgnored(root: string): void {
  const oscDir = join(root, '.osc');
  if (!isContainedDirectory(root, oscDir)) return;
  const ignorePath = join(oscDir, '.gitignore');
  if (!existsSync(ignorePath)) {
    assertScaffoldWriteDestination(root, ignorePath, 'file');
    writeFileSync(ignorePath, 'state/\n', 'utf8');
    return;
  }
  if (!isContainedRegularFile(root, ignorePath)) return;
  const current = readFileSync(ignorePath, 'utf8');
  if (!/^\s*state\/\s*$/m.test(current)) {
    writeFileSync(ignorePath, `${current.replace(/\s*$/, '')}\nstate/\n`, 'utf8');
  }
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
  const { cwd: relCwd, lossless: cwdLossless } = relativeCheckCwd(absRoot, execCwd);
  const checksDir = join(absRoot, '.osc', 'state', 'checks');
  assertScaffoldWriteDestination(absRoot, join(checksDir, 'latest.json'), 'file');
  mkdirSync(checksDir, { recursive: true });
  ensureOscStateIgnored(absRoot);

  const gitBefore = observeGitState(absRoot);
  const [cmd, ...args] = commandArgs;
  const started = Date.now();
  const result = spawnSync(cmd, args, {
    cwd: execCwd,
    encoding: 'utf8',
    shell: false,
    maxBuffer: 8 * 1024 * 1024,
    timeout: options.timeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS,
  });
  const durationMs = Math.max(0, Date.now() - started);
  const exitCode = typeof result.status === 'number' ? result.status : 1;
  const stdout = result.stdout ?? '';
  const stderr = [result.stderr ?? '', result.error ? result.error.message : ''].filter(Boolean).join('\n');

  const gitAfter = observeGitState(absRoot);
  const bothObserved = Boolean(gitBefore.working_tree_fingerprint && gitAfter.working_tree_fingerprint);
  const mutatedDuringRun = Boolean(
    gitBefore.is_git_repo &&
    gitAfter.is_git_repo &&
    (gitBefore.branch !== gitAfter.branch ||
      gitBefore.head_sha !== gitAfter.head_sha ||
      (bothObserved && gitBefore.working_tree_fingerprint !== gitAfter.working_tree_fingerprint)),
  );
  const fingerprint = bothObserved ? gitBefore.working_tree_fingerprint : null;
  const commandDisplay = redactPacketText(commandArgs.join(' '), 180);
  const recordedAt = (options.now ?? new Date()).toISOString();
  const id = checkSlug(commandDisplay, commandArgs, gitAfter.branch, relCwd);

  const receipt: CheckReceipt = {
    schema: CHECK_RECEIPT_SCHEMA,
    id,
    recorded_at: recordedAt,
    branch: gitAfter.branch,
    cwd: relCwd,
    command: commandDisplay,
    argv: commandArgs.map((part) => redactPacketText(part, 120)),
    replay_argv: cwdLossless ? safeReplayArgv(commandArgs) : null,
    exit_code: exitCode,
    status: exitCode === 0 ? 'pass' : 'fail',
    duration_ms: durationMs,
    head_sha: gitBefore.head_sha,
    head_short: gitBefore.head_short,
    dirty_at_run: gitBefore.dirty_count > 0 || gitAfter.dirty_count > 0,
    mutated_during_run: mutatedDuringRun,
    working_tree_fingerprint: fingerprint,
    output_tail: summarizeOutputTail(stdout, stderr),
  };

  const receiptFile = join(checksDir, `${id}.json`);
  assertScaffoldWriteDestination(absRoot, receiptFile, 'file');
  writeFileSync(receiptFile, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
  writeFileSync(join(checksDir, 'latest.json'), `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');

  return {
    receipt,
    receiptPath: relative(absRoot, receiptFile).replace(/\\/g, '/'),
    stdout,
    stderr,
  };
}

export function evaluateCheckReceipts(root: string, gitState?: ObservedGitState): EvaluatedCheckReceipt[] {
  const absRoot = resolve(root);
  const checksDir = join(absRoot, '.osc', 'state', 'checks');
  if (!isContainedDirectory(absRoot, checksDir)) return [];

  const currentGit = gitState ?? observeGitState(absRoot);
  const receipts: CheckReceipt[] = [];
  for (const name of readdirSync(checksDir).sort()) {
    if (!name.endsWith('.json') || name === 'latest.json') continue;
    const full = join(checksDir, name);
    if (!isContainedRegularFile(absRoot, full)) continue;
    try {
      const parsed = JSON.parse(readFileSync(full, 'utf8')) as Partial<CheckReceipt>;
      if (parsed.schema !== CHECK_RECEIPT_SCHEMA || typeof parsed.command !== 'string') continue;
      if (currentGit.is_git_repo && currentGit.branch && parsed.branch && parsed.branch !== currentGit.branch) continue;
      receipts.push({
        ...(parsed as CheckReceipt),
        cwd: typeof parsed.cwd === 'string' && parsed.cwd ? parsed.cwd : '.',
        replay_argv: Array.isArray(parsed.replay_argv) && parsed.replay_argv.every((v) => typeof v === 'string')
          ? parsed.replay_argv
          : null,
      });
    } catch {
      continue;
    }
  }

  receipts.sort((a, b) => b.recorded_at.localeCompare(a.recorded_at));
  return receipts.slice(0, 6).map((receipt) => {
    if (!currentGit.is_git_repo) {
      return { ...receipt, freshness: 'unknown', stale_reason: null };
    }
    if (receipt.mutated_during_run) {
      return {
        ...receipt,
        freshness: 'stale',
        stale_reason: 'working tree changed while check was running',
      };
    }
    if (receipt.head_sha !== currentGit.head_sha) {
      return {
        ...receipt,
        freshness: 'stale',
        stale_reason: `HEAD moved from ${receipt.head_short ?? 'none'} to ${currentGit.head_short ?? 'none'}`,
      };
    }
    if (!receipt.working_tree_fingerprint || !currentGit.working_tree_fingerprint) {
      return { ...receipt, freshness: 'unknown', stale_reason: null };
    }
    if (receipt.working_tree_fingerprint !== currentGit.working_tree_fingerprint) {
      return {
        ...receipt,
        freshness: 'stale',
        stale_reason: 'working tree modified after check',
      };
    }
    return { ...receipt, freshness: 'fresh', stale_reason: null };
  });
}
