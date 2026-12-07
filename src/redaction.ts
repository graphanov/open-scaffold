import { spawnSync } from 'node:child_process';
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdtempSync, openSync, readdirSync, readSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { isInside } from './path-safety.js';

export const REDACTION_TOKEN = '[redacted]';

export interface SecretFinding {
  path: string;
  kind: 'token' | 'webhook' | 'private_path';
  line: number;
  detail: string;
  source?: 'staged' | 'working-tree';
}

const SECRET_PATTERNS: Array<{ kind: SecretFinding['kind']; pattern: RegExp; replacement: string; detail: string }> = [
  { kind: 'webhook', pattern: /https:\/\/discord(?:app)?\.com\/api\/webhooks\/(?!0{6,}\/replace-with-secret)[^\s)>'"]+/gi, replacement: 'https://discord.com/api/webhooks/[redacted]', detail: 'Discord webhook URL' },
  { kind: 'webhook', pattern: /https:\/\/hooks\.slack\.com\/services\/(?!T0+\/B0+\/replace-with-secret)[^\s)>'"]+/gi, replacement: 'https://hooks.slack.com/services/[redacted]', detail: 'Slack webhook URL' },
  { kind: 'token', pattern: /(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{20,}/g, replacement: 'github_pat_[redacted]', detail: 'GitHub fine-grained token' },
  { kind: 'token', pattern: /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9_]{20,}/g, replacement: 'gh*_[redacted]', detail: 'GitHub token' },
  { kind: 'token', pattern: /(?<![A-Za-z0-9])xox[baprs]-[A-Za-z0-9-]{20,}/g, replacement: 'xox*-[redacted]', detail: 'Slack token' },
  { kind: 'token', pattern: /(?<![A-Za-z0-9])sk-(?:proj-)?[A-Za-z0-9_-]{24,}/g, replacement: 'sk-[redacted]', detail: 'API token' },
  { kind: 'token', pattern: /\bBearer\s+[A-Za-z0-9._-]{30,}/gi, replacement: 'Bearer [redacted]', detail: 'Bearer token' },
  { kind: 'token', pattern: /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{20,}/g, replacement: 'AIza[redacted]', detail: 'Google API key' },
  { kind: 'private_path', pattern: /(?:\/Users\/|\/home\/(?!node\b))[^\s`'"),;<>]+/g, replacement: '/[local-path-redacted]', detail: 'local private path' },
  { kind: 'private_path', pattern: /[A-Za-z]:\\Users\\[^\s`'"),;<>]+/g, replacement: 'C:\\[local-path-redacted]', detail: 'Windows local private path' },
];

const PUBLIC_SCAN_EXTENSIONS = new Set(['.md', '.txt', '.json', '.yml', '.yaml', '.ts', '.tsx', '.js', '.mjs', '.cjs', '.sh', '.html', '.css']);
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'coverage', '.osc-dev', '.clawhip', '.omc', '.omx']);
const SKIP_PREFIXES = ['.osc/state/', 'tests/'];

function isExemptMatch(matchedText: string): boolean {
  if (/replace-with-secret|\[redacted\]|\[local-path-redacted\]|YOUR_|0000000000|T00000000|B00000000/i.test(matchedText)) return true;
  if (/^\/(?:Users|home)\/<[^>]+>(?:\/|$)|^[A-Za-z]:\\Users\\<[^>]+>(?:\\|$)/i.test(matchedText)) return true;
  return false;
}

export function redactSecrets(text: string): string {
  let output = text;
  for (const item of SECRET_PATTERNS) output = output.replace(item.pattern, item.replacement);
  return output;
}

export function redactLocalText(value: string): string {
  return redactSecrets(String(value ?? ''))
    .replace(/\/(?:Users|home|tmp|private|var|Volumes)\/[^\s`'"),;]+/g, '[local-path omitted]')
    .replace(/(^|[\s`'"(,;])\/(?:workspace|workspaces|workdir|repo)(?=$|[\s`'"),;])/g, '$1[local-path omitted]')
    .replace(/(^|[\s`'"(,;])\/(?!\/)(?:[A-Za-z0-9._-]+\/)+[^\s`'"),;]+/g, '$1[local-path omitted]')
    .replace(/[A-Za-z]:\\Users\\[^\s`'"),;]+/g, '[local-path omitted]');
}

export function redactPacketText(value: string, max = 220, fallback = ''): string {
  const text = redactLocalText(String(value ?? '')).replace(/\s+/g, ' ').trim();
  if (!text) return fallback;
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1)).trim()}…`;
}

export function findSecretsInText(text: string): Array<Omit<SecretFinding, 'path'>> {
  const findings: Array<Omit<SecretFinding, 'path'>> = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    for (const item of SECRET_PATTERNS) {
      const flags = item.pattern.flags.includes('g') ? item.pattern.flags : `${item.pattern.flags}g`;
      const regex = new RegExp(item.pattern.source, flags);
      let reported = false;
      for (const match of line.matchAll(regex)) {
        if (isExemptMatch(match[0])) continue;
        if (!reported) {
          findings.push({ kind: item.kind, line: index + 1, detail: item.detail });
          reported = true;
        }
      }
    }
  }
  return findings;
}

const MAX_SCAN_FILE_BYTES = 1_000_000;
const MAX_CAT_BATCH_BYTES = 8 * 1024 * 1024;
const MAX_CAT_BATCH_OBJECTS = 4_096;
const MAX_CAT_CHECK_OBJECTS = 16_384;
const CAT_OBJECT_FRAMING_BYTES = 96;

function extensionOf(name: string): string {
  const match = /\.[^.\/]+$/.exec(name);
  return match?.[0] ?? '';
}

function shouldSkipRelative(gitRelPath: string): boolean {
  if (SKIP_PREFIXES.some((prefix) => gitRelPath.startsWith(prefix))) return true;
  const parts = gitRelPath.split('/');
  return parts.some((segment) => SKIP_DIRS.has(segment));
}

function toGitRelPath(root: string, full: string): string {
  const rel = relative(root, full);
  return sep === '\\' ? rel.replace(/\\/g, '/') : rel;
}

function readContainedRegularFile(realRoot: string, segments: string[]): string | null {
  if (segments.length === 0) return null;
  let cursor = realRoot;
  let expectedStat: ReturnType<typeof lstatSync> | null = null;
  for (let i = 0; i < segments.length; i += 1) {
    const part = segments[i];
    if (!part || part === '.' || part === '..') return null;
    if (process.platform === 'win32' && (part.includes('\\') || part.includes(':'))) return null;
    cursor = join(cursor, part);
    try {
      const st = lstatSync(cursor);
      if (st.isSymbolicLink()) return null;
      if (i < segments.length - 1) {
        if (!st.isDirectory()) return null;
      } else {
        if (!st.isFile() || st.size > MAX_SCAN_FILE_BYTES) return null;
        expectedStat = st;
      }
    } catch {
      return null;
    }
  }
  if (!expectedStat) return null;
  try {
    if (!isInside(realRoot, realpathSync.native(cursor))) return null;
  } catch {
    return null;
  }

  let fd: number | null = null;
  try {
    fd = openSync(cursor, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const fdStat = fstatSync(fd);
    if (!fdStat.isFile() || fdStat.size > MAX_SCAN_FILE_BYTES) return null;
    if (fdStat.dev !== expectedStat.dev || fdStat.ino !== expectedStat.ino) return null;
    // Re-verify realpath containment and inode binding after opening so an ancestor swap cannot escape.
    const postReal = realpathSync.native(cursor);
    if (!isInside(realRoot, postReal)) return null;
    const postStat = lstatSync(postReal);
    if (postStat.dev !== fdStat.dev || postStat.ino !== fdStat.ino) return null;

    const chunks: Buffer[] = [];
    const buf = Buffer.allocUnsafe(Math.min(65536, MAX_SCAN_FILE_BYTES + 1));
    let total = 0;
    for (;;) {
      const toRead = Math.min(buf.length, MAX_SCAN_FILE_BYTES - total + 1);
      const n = readSync(fd, buf, 0, toRead, null);
      if (n <= 0) break;
      total += n;
      if (total > MAX_SCAN_FILE_BYTES) return null;
      chunks.push(Buffer.from(buf.subarray(0, n)));
    }
    return Buffer.concat(chunks, total).toString('utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT' || code === 'ELOOP' || code === 'EISDIR') return null;
    throw error;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

function scanNonGitWalk(realRoot: string, dir: string, findings: SecretFinding[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const full = join(dir, entry.name);
    const rel = toGitRelPath(realRoot, full);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name) || shouldSkipRelative(`${rel}/`)) continue;
      scanNonGitWalk(realRoot, full, findings);
      continue;
    }
    if (!entry.isFile()) continue;
    if (shouldSkipRelative(rel)) continue;
    if (!PUBLIC_SCAN_EXTENSIONS.has(extensionOf(entry.name))) continue;
    const text = readContainedRegularFile(realRoot, rel.split('/'));
    if (text === null) continue;
    for (const finding of findSecretsInText(text)) {
      findings.push({ ...finding, path: rel, source: 'working-tree' });
    }
  }
}

export interface SecretScanOptions {
  maxCatCheckObjects?: number;
  maxCatBatchObjects?: number;
  maxCatBatchBytes?: number;
}

interface ResolvedScanLimits {
  maxCatCheckObjects: number;
  maxCatBatchObjects: number;
  maxCatBatchBytes: number;
}

function streamGitNulRecords(
  cwd: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  errorLabel: string,
  onRecord: (record: string) => void,
): void {
  let tmpDir: string | null = null;
  let fd: number | null = null;
  try {
    tmpDir = mkdtempSync(join(tmpdir(), 'osc-git-ls-'));
    const outPath = join(tmpDir, 'stdout.bin');
    fd = openSync(outPath, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR, 0o600);
  } catch {
    if (fd !== null) closeSync(fd);
    if (tmpDir !== null) rmSync(tmpDir, { recursive: true, force: true });
    // Fallback if tmpdir is unwritable in a strictly read-only environment.
    const res = spawnSync('git', args, { cwd, encoding: 'utf8', env, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    if (res.error || res.status !== 0) {
      throw new Error(`Secret scan failed: ${errorLabel} failed (${res.error?.message || res.stderr?.trim() || `exit ${res.status}`})`);
    }
    for (const rec of res.stdout.split('\0')) {
      if (rec) onRecord(rec);
    }
    return;
  }

  try {
    const res = spawnSync('git', args, { cwd, env, stdio: ['ignore', fd, 'pipe'], maxBuffer: 4 * 1024 * 1024 });
    if (res.error || res.status !== 0) {
      const stderrText = res.stderr ? res.stderr.toString('utf8').trim() : '';
      throw new Error(`Secret scan failed: ${errorLabel} failed (${res.error?.message || stderrText || `exit ${res.status}`})`);
    }
    const buf = Buffer.allocUnsafe(65536);
    let pos = 0;
    let carry: Buffer = Buffer.alloc(0);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, pos);
      if (n <= 0) break;
      pos += n;
      const slice = buf.subarray(0, n);
      let start = 0;
      for (;;) {
        const nul = slice.indexOf(0x00, start);
        if (nul < 0) break;
        const part = slice.subarray(start, nul);
        const recBuf = carry.length > 0 ? Buffer.concat([carry, part]) : part;
        carry = Buffer.alloc(0);
        if (recBuf.length > 0) onRecord(recBuf.toString('utf8'));
        start = nul + 1;
      }
      if (start < n) {
        const tail = slice.subarray(start, n);
        carry = carry.length > 0 ? Buffer.concat([carry, tail]) : Buffer.from(tail);
      }
    }
    if (carry.length > 0) onRecord(carry.toString('utf8'));
  } finally {
    if (fd !== null) closeSync(fd);
    if (tmpDir !== null) rmSync(tmpDir, { recursive: true, force: true });
  }
}

function scanStagedBlobMap(
  scanRoot: string,
  pathsByOid: Map<string, string[]>,
  env: NodeJS.ProcessEnv,
  findings: SecretFinding[],
  limits: ResolvedScanLimits,
): void {
  if (pathsByOid.size === 0) return;
  const uniqueOids = [...pathsByOid.keys()];
  const eligibleOidSize = new Map<string, number>();
  for (let start = 0; start < uniqueOids.length; start += limits.maxCatCheckObjects) {
    const slice = uniqueOids.slice(start, start + limits.maxCatCheckObjects);
    const check = spawnSync('git', ['cat-file', '--batch-check'], {
      cwd: scanRoot,
      input: `${slice.join('\n')}\n`,
      encoding: 'utf8',
      env,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    if (check.error || check.status !== 0) {
      throw new Error(`Secret scan failed: git cat-file --batch-check failed (${check.error?.message || check.stderr?.trim() || `exit ${check.status}`})`);
    }
    let checkedCount = 0;
    for (const line of check.stdout.split(/\r?\n/)) {
      if (!line) continue;
      checkedCount += 1;
      const parts = line.split(' ');
      if (parts.length !== 3 || parts[1] !== 'blob') {
        throw new Error(`Secret scan failed: staged Git object ${parts[0] ?? 'unknown'} is ${parts[1] ?? 'unreadable'}.`);
      }
      const size = Number(parts[2]);
      if (!Number.isInteger(size) || size < 0) {
        throw new Error(`Secret scan failed: invalid staged Git blob size for ${parts[0]}.`);
      }
      if (size <= MAX_SCAN_FILE_BYTES) eligibleOidSize.set(parts[0], size);
    }
    if (checkedCount !== slice.length) {
      throw new Error(`Secret scan failed: git cat-file --batch-check returned ${checkedCount} of ${slice.length} staged object(s).`);
    }
  }

  let chunk: string[] = [];
  let chunkBytes = 0;
  const scanChunk = () => {
    if (chunk.length === 0) return;
    const batch = spawnSync('git', ['cat-file', '--batch'], {
      cwd: scanRoot,
      input: `${chunk.join('\n')}\n`,
      env,
      maxBuffer: Math.max(limits.maxCatBatchBytes, MAX_SCAN_FILE_BYTES) + 2 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    if (batch.error || batch.status !== 0) {
      const stderrText = batch.stderr ? batch.stderr.toString('utf8').trim() : '';
      throw new Error(`Secret scan failed: git cat-file --batch failed (${batch.error?.message || stderrText || `exit ${batch.status}`})`);
    }
    const buf = batch.stdout as Buffer;
    let offset = 0;
    for (const oid of chunk) {
      const nl = buf.indexOf(0x0a, offset);
      if (nl < 0) throw new Error('Secret scan failed: truncated git cat-file --batch header.');
      const header = buf.subarray(offset, nl).toString('utf8').split(' ');
      offset = nl + 1;
      if (header.length !== 3 || header[1] !== 'blob') {
        throw new Error(`Secret scan failed: staged Git object ${oid} is ${header[1] ?? 'missing'}.`);
      }
      const size = Number(header[2]);
      if (!Number.isInteger(size) || size < 0 || offset + size > buf.length) {
        throw new Error('Secret scan failed: invalid git cat-file --batch payload size.');
      }
      // Stream-scan each blob immediately and discard its bytes before moving to the next batch.
      const blobText = buf.subarray(offset, offset + size).toString('utf8');
      offset += size + 1; // trailing LF
      const blobFindings = findSecretsInText(blobText);
      if (blobFindings.length > 0) {
        for (const path of pathsByOid.get(oid) ?? []) {
          for (const finding of blobFindings) findings.push({ ...finding, path, source: 'staged' });
        }
      }
    }
    chunk = [];
    chunkBytes = 0;
  };

  for (const [oid, sz] of eligibleOidSize.entries()) {
    const framedSize = sz + CAT_OBJECT_FRAMING_BYTES;
    if (chunk.length > 0 && (chunk.length >= limits.maxCatBatchObjects || chunkBytes + framedSize > limits.maxCatBatchBytes)) {
      scanChunk();
    }
    chunk.push(oid);
    chunkBytes += framedSize;
  }
  scanChunk();
}

export function scanPublicFilesForSecrets(root: string, options: SecretScanOptions = {}): SecretFinding[] {
  if (!existsSync(root)) return [];
  const limits: ResolvedScanLimits = {
    maxCatCheckObjects: Math.max(1, options.maxCatCheckObjects ?? MAX_CAT_CHECK_OBJECTS),
    maxCatBatchObjects: Math.max(1, options.maxCatBatchObjects ?? MAX_CAT_BATCH_OBJECTS),
    maxCatBatchBytes: Math.max(1, options.maxCatBatchBytes ?? MAX_CAT_BATCH_BYTES),
  };
  const findings: SecretFinding[] = [];
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', LANG: 'C' };
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
  const topOut = (top.stdout ?? '').replace(/\r?\n$/, '');
  if (top.error || top.status !== 0 || !topOut) {
    const confirmedNotGit = !top.error && top.status === 128 && /^fatal:\s+not a git repository/im.test(top.stderr) && !process.env.GIT_DIR && !existsSync(join(root, '.git'));
    if (!confirmedNotGit) {
      throw new Error(`Secret scan failed: unable to inspect Git worktree (${top.error?.message || top.stderr.trim() || `exit ${top.status}`})`);
    }
    const realRoot = realpathSync.native(resolve(root));
    scanNonGitWalk(realRoot, realRoot, findings);
    return findings;
  }

  const realScanRoot = realpathSync.native(resolve(topOut));
  let pathsByOid = new Map<string, string[]>();
  let bufferedStagedPaths = 0;
  const flushStaged = () => {
    if (pathsByOid.size === 0) return;
    scanStagedBlobMap(realScanRoot, pathsByOid, env, findings, limits);
    pathsByOid = new Map<string, string[]>();
    bufferedStagedPaths = 0;
  };
  streamGitNulRecords(realScanRoot, ['ls-files', '-z', '--stage'], env, 'git ls-files --stage', (rawEntry) => {
    const tabIdx = rawEntry.indexOf('\t');
    if (tabIdx < 0) return;
    const meta = rawEntry.slice(0, tabIdx).split(' ');
    const gitRel = rawEntry.slice(tabIdx + 1);
    const mode = meta[0];
    const oid = meta[1];
    // Scan only regular staged file blobs (skip 120000 symlinks and 160000 submodules).
    if ((mode !== '100644' && mode !== '100755') || !oid || !gitRel) return;
    if (shouldSkipRelative(gitRel)) return;
    const leaf = gitRel.split('/').at(-1) ?? '';
    if (!PUBLIC_SCAN_EXTENSIONS.has(extensionOf(leaf))) return;
    const list = pathsByOid.get(oid) ?? [];
    list.push(gitRel);
    pathsByOid.set(oid, list);
    bufferedStagedPaths += 1;
    if (pathsByOid.size >= limits.maxCatCheckObjects || bufferedStagedPaths >= Math.max(limits.maxCatCheckObjects * 4, 65_536)) {
      flushStaged();
    }
  });
  flushStaged();

  let lastGitRel = '';
  streamGitNulRecords(realScanRoot, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], env, 'git ls-files', (gitRel) => {
    if (!gitRel || gitRel === lastGitRel) return;
    lastGitRel = gitRel;
    if (shouldSkipRelative(gitRel)) return;
    const segments = gitRel.split('/');
    if (!PUBLIC_SCAN_EXTENSIONS.has(extensionOf(segments[segments.length - 1]))) return;
    const text = readContainedRegularFile(realScanRoot, segments);
    if (text === null) return;
    for (const finding of findSecretsInText(text)) {
      findings.push({ ...finding, path: gitRel, source: 'working-tree' });
    }
  });
  return findings;
}
