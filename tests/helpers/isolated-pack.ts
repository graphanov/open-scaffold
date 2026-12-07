import { execFileSync } from 'node:child_process';
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

const repoRoot = resolve(import.meta.dirname, '../..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const tscBin = join(repoRoot, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');

function isInsideRoot(realRoot: string, candidate: string): boolean {
  const rel = relative(realRoot, candidate);
  return rel === '' || rel === '.' || (rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\') && !isAbsolute(rel));
}

function resolveContainedFile(realRoot: string, segments: string[]): string | null {
  if (segments.length === 0) return null;
  let cursor = realRoot;
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (!seg || seg === '.' || seg === '..') return null;
    cursor = join(cursor, seg);
    let st;
    try {
      st = lstatSync(cursor);
    } catch {
      return null;
    }
    if (st.isSymbolicLink()) return null;
    if (i < segments.length - 1 ? !st.isDirectory() : !st.isFile()) return null;
  }
  try {
    return isInsideRoot(realRoot, realpathSync(cursor)) ? cursor : null;
  } catch {
    return null;
  }
}

export interface IsolatedPackResult {
  stageDir: string;
  packDir: string;
  tarballPath: string;
  packJson: { filename: string; files: Array<{ path: string }> };
  cleanup: () => void;
}

/**
 * Stage Git-visible regular files from `sourceRoot` into `stageDir`, refusing
 * any symlinked leaf, symlinked ancestor directory, or non-regular file (FIFO/socket).
 */
export function stageGitVisibleFiles(sourceRoot: string, stageDir: string, env: NodeJS.ProcessEnv = process.env): string[] {
  mkdirSync(stageDir, { recursive: true });
  const realSourceRoot = realpathSync(sourceRoot);
  const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: realSourceRoot,
    env: { ...env, GIT_OPTIONAL_LOCKS: '0' },
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const staged: string[] = [];
  for (const rel of listed.split('\0')) {
    if (!rel || rel === 'dist' || rel.startsWith('dist/')) continue;
    const segments = rel.split('/');
    const src = resolveContainedFile(realSourceRoot, segments);
    if (!src) continue;
    const dest = join(stageDir, ...segments);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(src, dest);
    staged.push(rel);
  }
  return staged;
}

/**
 * Stage an isolated mirror of Git-visible repository files (never copying ignored
 * developer state such as `.osc/state`, `.osc-dev`, symlinks/linked ancestors, or
 * sockets/FIFOs), compile TypeScript directly into `<stageDir>/dist`, and run
 * `npm pack --ignore-scripts` inside `<stageDir>`. Every operation after creating
 * the temp root is covered by error cleanup.
 */
export function buildAndPackIsolated(options: { dryRun?: boolean } = {}): IsolatedPackResult {
  const work = mkdtempSync(join(tmpdir(), 'osc-isolated-pack-'));
  const stageDir = join(work, 'pkg');
  const packDir = join(work, 'pack');
  const cacheDir = join(work, 'npm-cache');
  const commandOptions = process.platform === 'win32' ? { shell: true } : {};
  const env = { ...process.env, npm_config_cache: cacheDir, NPM_CONFIG_CACHE: cacheDir, GIT_OPTIONAL_LOCKS: '0' };

  try {
    mkdirSync(packDir, { recursive: true });
    stageGitVisibleFiles(repoRoot, stageDir, env);

    // Compile directly from repo tsconfig into the isolated staging dist/ (never touches shared repo dist/).
    execFileSync(tscBin, ['-p', join(repoRoot, 'tsconfig.json'), '--outDir', join(stageDir, 'dist')], {
      cwd: repoRoot,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      ...commandOptions,
    });

    const packArgs = options.dryRun
      ? ['pack', '--ignore-scripts', '--cache', cacheDir, '--dry-run', '--json']
      : ['pack', '--ignore-scripts', '--cache', cacheDir, '--pack-destination', packDir, '--json'];
    const output = execFileSync(npm, packArgs, {
      cwd: stageDir,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      ...commandOptions,
    });
    const [packJson] = JSON.parse(output) as Array<{ filename: string; files: Array<{ path: string }> }>;
    return {
      stageDir,
      packDir,
      tarballPath: join(packDir, packJson.filename),
      packJson,
      cleanup: () => rmSync(work, { recursive: true, force: true }),
    };
  } catch (error) {
    rmSync(work, { recursive: true, force: true });
    throw error;
  }
}

export function packageManifestVersion(): string {
  return (JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { version: string }).version;
}
