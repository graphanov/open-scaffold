import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { initializeCleanScaffold } from '../src/init.js';
import { callMcpTool } from '../src/mcp-tools.js';
import { compileResume } from '../src/resume.js';
import {
  CHECK_RECEIPT_SCHEMA,
  computeNonHandoverFromCaptured,
  evaluateCheckReceipt,
  evaluateCheckReceipts,
  findScaffoldRoot,
  observeGitState,
  readShiftHandover,
  resolveCheckCommand,
  resolveShiftTarget,
  runObservedCheck,
  sanitizeBranchSlug,
  writeShiftHandover,
  type CheckReceipt,
} from '../src/shift.js';

const repoRoot = resolve(import.meta.dirname, '..');
const tsx = join(repoRoot, 'node_modules/.bin/tsx');
const cli = join(repoRoot, 'src/cli.ts');

const tempRoots: string[] = [];
function gitRepoFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), 'osc-shift-'));
  tempRoots.push(dir);
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'ignore' });
  writeFileSync(join(dir, 'app.txt'), 'v1\n', 'utf8');
  initializeCleanScaffold({ target: dir, instructions: 'none', skill: 'none' });
  execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'initial commit'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('branch-aware Gear 1 shift handovers and observed osc check receipts', () => {
  it('writes .osc/handover.md on main and .osc/shifts/<branch>.md on feature branches without collisions', () => {
    const dir = gitRepoFixture();

    const mainOut = execFileSync(tsx, [
      cli, 'handover',
      '--state', 'Main baseline ready',
      '--decision', 'Keep API stateless',
      '--next', 'Branch for auth work',
    ], { cwd: dir, encoding: 'utf8' });
    expect(mainOut).toContain('Updated shift handover: .osc/handover.md');
    expect(readFileSync(join(dir, '.osc/handover.md'), 'utf8')).toContain('Main baseline ready');

    execFileSync('git', ['checkout', '-b', 'feat/auth-refresh'], { cwd: dir, stdio: 'ignore' });
    const expectedShiftPath = `.osc/shifts/${sanitizeBranchSlug('feat/auth-refresh')}.md`;
    const branchOut = execFileSync(tsx, [
      cli, 'note',
      '--state', 'Implemented token rotation',
      '--dead-end', 'In-memory mutex deadlocked on retry',
      '--next', 'Add expiry edge-case test',
    ], { cwd: dir, encoding: 'utf8' });
    expect(branchOut).toContain(`Updated shift handover: ${expectedShiftPath}`);
    expect(existsSync(join(dir, expectedShiftPath))).toBe(true);
    // Main's handover.md stayed completely untouched — zero PR merge conflict!
    expect(readFileSync(join(dir, '.osc/handover.md'), 'utf8')).toContain('Main baseline ready');

    const resumed = compileResume(dir);
    expect(resumed.summary.shift_handover?.path).toBe(expectedShiftPath);
    expect(resumed.summary.shift_handover?.is_branch_scoped).toBe(true);
    expect(resumed.summary.shift_handover?.sections.state).toBe('Implemented token rotation');
    expect(resumed.summary.shift_handover?.sections.dead_ends).toContain('In-memory mutex deadlocked on retry');
    expect(resumed.packet).toContain(`## Shift handover (${expectedShiftPath})`);
    expect(resumed.packet).toContain('Add expiry edge-case test');
    expect(resumed.summary.next_bounded_action).toBe('Add expiry edge-case test');
  });

  it('preserves distinct branch identities when slugs normalize similarly or truncate long names', () => {
    const dir = gitRepoFixture();
    const slashSlug = sanitizeBranchSlug('feat/auth');
    const dashSlug = sanitizeBranchSlug('feat-auth');
    expect(slashSlug).not.toBe(dashSlug);

    const longPrefix = `feat/${'segment-'.repeat(12)}`;
    expect(sanitizeBranchSlug(`${longPrefix}alpha`)).not.toBe(sanitizeBranchSlug(`${longPrefix}beta`));

    execFileSync('git', ['checkout', '-b', 'feat/auth'], { cwd: dir, stdio: 'ignore' });
    execFileSync(tsx, [cli, 'handover', '--state', 'Slash branch state', '--decision', 'Use OAuth'], { cwd: dir, encoding: 'utf8' });

    execFileSync('git', ['checkout', 'main'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['checkout', '-b', 'feat-auth'], { cwd: dir, stdio: 'ignore' });
    execFileSync(tsx, [cli, 'handover', '--state', 'Dash branch state', '--decision', 'Use API keys'], { cwd: dir, encoding: 'utf8' });

    const dashResume = compileResume(dir);
    expect(dashResume.summary.shift_handover?.path).toBe(`.osc/shifts/${dashSlug}.md`);
    expect(dashResume.summary.shift_handover?.sections.state).toBe('Dash branch state');
    expect(dashResume.summary.shift_handover?.sections.decisions).toEqual(['Use API keys']);

    execFileSync('git', ['checkout', 'feat/auth'], { cwd: dir, stdio: 'ignore' });
    const slashResume = compileResume(dir);
    expect(slashResume.summary.shift_handover?.path).toBe(`.osc/shifts/${slashSlug}.md`);
    expect(slashResume.summary.shift_handover?.sections.state).toBe('Slash branch state');
    expect(slashResume.summary.shift_handover?.sections.decisions).toEqual(['Use OAuth']);
  });

  it('records observed check receipts via osc check and automatically flips them to STALE when files change', () => {
    const dir = gitRepoFixture();
    execFileSync('git', ['checkout', '-b', 'fix/stale-check'], { cwd: dir, stdio: 'ignore' });

    const passRun = spawnSync(tsx, [cli, 'check', '--', process.execPath, '-e', 'console.log("all 12 tests passed")'], {
      cwd: dir,
      encoding: 'utf8',
    });
    expect(passRun.status).toBe(0);
    expect(passRun.stdout).toContain('all 12 tests passed');
    expect(passRun.stderr).toContain('[osc check PASS]');

    // Fresh immediately after running check
    const freshHandoff = compileResume(dir);
    expect(freshHandoff.summary.observed_checks).toHaveLength(1);
    expect(freshHandoff.summary.observed_checks?.[0]).toMatchObject({
      status: 'pass',
      exit_code: 0,
      freshness: 'fresh',
      snapshot_status: 'unchanged',
      stale_reason: null,
    });
    expect(freshHandoff.packet).toContain('Last local run: PASS');
    expect(freshHandoff.packet).toContain('Git-visible snapshot: unchanged');

    // Single-character edit in tracked file immediately marks receipt STALE
    writeFileSync(join(dir, 'app.txt'), 'v2\n', 'utf8');
    const staleHandoff = compileResume(dir);
    expect(staleHandoff.summary.observed_checks?.[0]).toMatchObject({
      status: 'pass',
      freshness: 'stale',
      snapshot_status: 'changed',
      stale_reason: 'Git-visible snapshot changed since run',
    });
    expect(staleHandoff.packet).toContain('Git-visible snapshot: changed');
    // Author's Next Step stays primary in Gear 1, while command-specific rerun is surfaced first in next_commands.
    expect(staleHandoff.summary.next_bounded_action).toContain('Run `osc check -- <test-command>`');
    expect(staleHandoff.summary.next_commands[0]).toContain('osc check --');

    // MCP get_shift exposes the exact same live git + stale check truth
    const mcpShift = callMcpTool('get_shift', {}, { root: dir, allowWrite: false }) as {
      observed_git: { branch: string; dirty_count: number };
      observed_checks: Array<{ freshness: string; stale_reason: string }>;
    };
    expect(mcpShift.observed_git.branch).toBe('fix/stale-check');
    expect(mcpShift.observed_git.dirty_count).toBeGreaterThan(0);
    expect(mcpShift.observed_checks[0].freshness).toBe('stale');

    // Failing check preserves non-zero exit code and saves fail receipt
    const failRun = spawnSync(tsx, [cli, 'check', '--', process.execPath, '-e', 'console.error("assertion failed"); process.exit(3)'], {
      cwd: dir,
      encoding: 'utf8',
    });
    expect(failRun.status).toBe(3);
    expect(failRun.stderr).toContain('[osc check FAIL]');
    const afterFail = compileResume(dir);
    expect(afterFail.summary.observed_checks?.some((c) => c.status === 'fail' && c.exit_code === 3 && c.freshness === 'fresh')).toBe(true);
  });

  it('supports archiving previous shift handovers and redacts secrets on write', () => {
    const dir = gitRepoFixture();
    execFileSync(tsx, [cli, 'handover', '--state', 'Shift 1 state'], { cwd: dir, encoding: 'utf8' });
    const archivedOut = execFileSync(tsx, [
      cli, 'handover', '--archive', '--reset', '--state', 'Shift 2 with secret ghp_123456789012345678901234567890123456',
    ], { cwd: dir, encoding: 'utf8' });
    expect(archivedOut).toContain('Archived previous handover: .osc/shifts/archive/');
    const handoverText = readFileSync(join(dir, '.osc/handover.md'), 'utf8');
    expect(handoverText).not.toContain('ghp_123456789012345678901234567890123456');
    expect(handoverText).toContain('Shift 2');

    // Rapid same-timestamp archives (A -> B -> C) must never overwrite earlier archive snapshots.
    const fixedNow = new Date('2026-12-06T23:50:00.123Z');
    writeShiftHandover(dir, { reset: true, state: 'State A', now: fixedNow });
    const arch1 = writeShiftHandover(dir, { archive: true, reset: true, state: 'State B', now: fixedNow });
    const arch2 = writeShiftHandover(dir, { archive: true, reset: true, state: 'State C', now: fixedNow });
    expect(arch1.archivedPath).toBeTruthy();
    expect(arch2.archivedPath).toBeTruthy();
    expect(arch1.archivedPath).not.toBe(arch2.archivedPath);
    expect(readFileSync(join(dir, arch1.archivedPath!), 'utf8')).toContain('State A');
    expect(readFileSync(join(dir, arch2.archivedPath!), 'utf8')).toContain('State B');
  });

  it('invalidates check receipts when an existing file inside a new untracked directory changes', () => {
    const dir = gitRepoFixture();
    const untrackedDir = join(dir, 'new-src');
    mkdirSync(untrackedDir, { recursive: true });
    const untrackedFile = join(untrackedDir, 'app.ts');
    writeFileSync(untrackedFile, 'export const version = 1;\n', 'utf8');

    const run = spawnSync(tsx, [cli, 'check', '--', process.execPath, '-e', 'console.log("ok")'], {
      cwd: dir,
      encoding: 'utf8',
    });
    expect(run.status).toBe(0);
    expect(evaluateCheckReceipts(dir)[0]?.freshness).toBe('fresh');

    // Same byte-length edit inside an untracked directory must invalidate the receipt immediately.
    writeFileSync(untrackedFile, 'export const version = 2;\n', 'utf8');
    const afterEdit = evaluateCheckReceipts(dir);
    expect(afterEdit[0]?.freshness).toBe('stale');
    expect(afterEdit[0]?.snapshot_status).toBe('changed');
    expect(afterEdit[0]?.stale_reason).toBe('Git-visible snapshot changed since run');

    // On POSIX, changing executable permissions on an untracked script must also invalidate the receipt.
    if (process.platform !== 'win32') {
      const scriptPath = join(untrackedDir, 'run.sh');
      writeFileSync(scriptPath, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const execRun = spawnSync(tsx, [cli, 'check', '--', 'node', '-e', 'console.log("chmod-ok")'], { cwd: dir, encoding: 'utf8' });
      expect(execRun.status, execRun.stderr).toBe(0);
      expect(evaluateCheckReceipts(dir)[0]?.freshness).toBe('fresh');
      chmodSync(scriptPath, 0o644);
      expect(evaluateCheckReceipts(dir)[0]?.freshness).toBe('stale');
    }
  });

  it('keeps initial check receipt FRESH in a repo that did not yet have .osc/.gitignore', () => {
    const dir = mkdtempSync(join(tmpdir(), 'osc-no-init-check-'));
    tempRoots.push(dir);
    execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'ignore' });
    writeFileSync(join(dir, 'index.ts'), 'export const ok = true;\n', 'utf8');
    execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });

    const run = spawnSync(tsx, [cli, 'check', '--', process.execPath, '-e', 'console.log("ok")'], {
      cwd: dir,
      encoding: 'utf8',
    });
    expect(run.status).toBe(0);
    expect(evaluateCheckReceipts(dir)[0]?.freshness).toBe('fresh');
  });

  it('executes osc check in the caller subdirectory while storing distinct receipts at scaffold root', () => {
    const dir = gitRepoFixture();
    const pkgA = join(dir, 'packages', 'pkg-a');
    const pkgB = join(dir, 'packages', 'pkg-b');
    mkdirSync(pkgA, { recursive: true });
    mkdirSync(pkgB, { recursive: true });

    const runA = spawnSync(tsx, [cli, 'check', '--', process.execPath, '-p', 'process.cwd()'], {
      cwd: pkgA,
      encoding: 'utf8',
    });
    expect(runA.status, runA.stderr).toBe(0);
    expect(realpathSync(runA.stdout.trim())).toBe(realpathSync(pkgA));
    expect(runA.stderr).toContain('in packages/pkg-a');
    expect(existsSync(join(pkgA, '.osc'))).toBe(false);

    const runB = spawnSync(tsx, [cli, 'check', '--', process.execPath, '-p', 'process.cwd()'], {
      cwd: pkgB,
      encoding: 'utf8',
    });
    expect(runB.status, runB.stderr).toBe(0);
    expect(realpathSync(runB.stdout.trim())).toBe(realpathSync(pkgB));
    expect(runB.stderr).toContain('in packages/pkg-b');

    const receipts = evaluateCheckReceipts(dir);
    expect(receipts).toHaveLength(2);
    expect(receipts.map((r) => r.cwd).sort()).toEqual(['packages/pkg-a', 'packages/pkg-b']);
    expect(receipts.every((r) => r.freshness === 'fresh')).toBe(true);

    const resumed = compileResume(dir);
    expect(resumed.packet).toContain('cwd=packages/pkg-a');
    expect(resumed.packet).toContain('cwd=packages/pkg-b');
  });

  it('resolves untracked files against git worktree root when scaffold lives in a subdirectory and shell-quotes stale rerun commands', () => {
    const repo = mkdtempSync(join(tmpdir(), 'osc-nested-scaffold-'));
    tempRoots.push(repo);
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repo, stdio: 'ignore' });
    const pkgDir = join(repo, 'pkg');
    const spacedSubdir = join(pkgDir, 'sub dir');
    mkdirSync(spacedSubdir, { recursive: true });
    initializeCleanScaffold({ target: pkgDir, instructions: 'none', skill: 'none' });
    writeFileSync(join(pkgDir, 'base.ts'), 'export const base = 1;\n', 'utf8');
    execFileSync('git', ['add', '-A'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init nested scaffold'], { cwd: repo, stdio: 'ignore' });

    const untrackedInPkg = join(pkgDir, 'new.ts');
    writeFileSync(untrackedInPkg, 'export const v = 1;\n', 'utf8');

    // Long (>120 chars) argument with significant double spaces must be preserved losslessly in replay_argv.
    const longScript = `const label = "spacing   kept   ${'x'.repeat(120)}"; console.log(label.length);`;
    const run = spawnSync(tsx, [cli, 'check', '--', 'node', '-e', longScript], {
      cwd: spacedSubdir,
      encoding: 'utf8',
    });
    expect(run.status, run.stderr).toBe(0);
    expect(evaluateCheckReceipts(pkgDir)[0]?.freshness).toBe('fresh');
    expect(evaluateCheckReceipts(pkgDir)[0]?.replay_argv).toEqual(['node', '-e', longScript]);

    // Editing the untracked file inside the nested scaffold must flip the receipt STALE.
    writeFileSync(untrackedInPkg, 'export const v = 2;\n', 'utf8');
    const resumed = compileResume(pkgDir);
    expect(resumed.summary.observed_checks?.[0]?.freshness).toBe('stale');
    // Stale rerun command must shell-quote both the spaced working directory and exact lossless long argument.
    expect(resumed.summary.next_commands[0]).toBe(`(cd 'sub dir' && osc check -- node -e '${longScript}')`);
    expect(resumed.summary.next_commands[0]).not.toContain('…');

    // Invoking handoff from the same subdirectory must omit redundant `cd 'sub dir'`, and root checks from subdir must `cd ..`.
    const fromSubdir = compileResume(pkgDir, { callerCwd: spacedSubdir });
    expect(fromSubdir.summary.next_commands[0]).toBe(`osc check -- node -e '${longScript}'`);

    const rootCheck = spawnSync(tsx, [cli, 'check', '--', 'node', '-e', 'console.log("root-check")'], {
      cwd: pkgDir,
      encoding: 'utf8',
    });
    expect(rootCheck.status, rootCheck.stderr).toBe(0);
    writeFileSync(untrackedInPkg, 'export const v = 25;\n', 'utf8');
    const rootFromSubdir = compileResume(pkgDir, { callerCwd: spacedSubdir });
    expect(rootFromSubdir.summary.next_commands[0]).toBe(`(cd .. && osc check -- node -e 'console.log("root-check")')`);

    // Absolute executable path (redacted for packet safety) must not produce a corrupted "[local-path omitted]" rerun.
    const absRun = spawnSync(tsx, [cli, 'check', '--', process.execPath, '-e', 'console.log(2)'], {
      cwd: pkgDir,
      encoding: 'utf8',
    });
    expect(absRun.status, absRun.stderr).toBe(0);
    writeFileSync(untrackedInPkg, 'export const v = 3;\n', 'utf8');
    const afterAbsEdit = compileResume(pkgDir);
    const absReceipt = afterAbsEdit.summary.observed_checks?.find((c) => c.command.includes('console.log(2)'));
    expect(absReceipt?.replay_argv).toBeNull();
    expect(afterAbsEdit.summary.next_commands[0]).toBe('osc check -- <test-command>');
    expect(afterAbsEdit.summary.next_commands[0]).not.toContain('[local-path omitted]');
  });

  it('fingerprints dirty submodules recursively and fails closed to unknown on oversized diffs', () => {
    const subRepo = mkdtempSync(join(tmpdir(), 'osc-sub-src-'));
    tempRoots.push(subRepo);
    execFileSync('git', ['init', '-b', 'main'], { cwd: subRepo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: subRepo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: subRepo, stdio: 'ignore' });
    writeFileSync(join(subRepo, 'mod.ts'), 'export const mod = 1;\n', 'utf8');
    execFileSync('git', ['add', '-A'], { cwd: subRepo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init submodule'], { cwd: subRepo, stdio: 'ignore' });

    const parent = gitRepoFixture();
    execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', subRepo, 'deps/sub'], { cwd: parent, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'add submodule'], { cwd: parent, stdio: 'ignore' });

    // Start with an already-dirty submodule, run check, then edit the submodule again.
    const subFile = join(parent, 'deps', 'sub', 'mod.ts');
    writeFileSync(subFile, 'export const mod = 2;\n', 'utf8');
    const subCheck = spawnSync(tsx, [cli, 'check', '--', 'node', '-e', 'console.log("sub-ok")'], { cwd: parent, encoding: 'utf8' });
    expect(subCheck.status, subCheck.stderr).toBe(0);
    expect(evaluateCheckReceipts(parent)[0]?.freshness).toBe('fresh');

    writeFileSync(subFile, 'export const mod = 3;\n', 'utf8');
    expect(evaluateCheckReceipts(parent)[0]?.freshness).toBe('stale');

    // Re-run check, then add/edit an untracked file inside the dirty submodule -> must also flip STALE.
    const subCheck2 = spawnSync(tsx, [cli, 'check', '--', 'node', '-e', 'console.log("sub-ok")'], { cwd: parent, encoding: 'utf8' });
    expect(subCheck2.status, subCheck2.stderr).toBe(0);
    expect(evaluateCheckReceipts(parent)[0]?.freshness).toBe('fresh');
    writeFileSync(join(parent, 'deps', 'sub', 'extra.ts'), 'export const extra = 1;\n', 'utf8');
    expect(evaluateCheckReceipts(parent)[0]?.freshness).toBe('stale');

    // Oversized (>16 MiB) tracked diff must fail closed to freshness: "unknown", never falsely "fresh".
    const bigRepo = gitRepoFixture();
    const bigFile = join(bigRepo, 'big.txt');
    writeFileSync(bigFile, Buffer.alloc(17 * 1024 * 1024, 'a'));
    execFileSync('git', ['add', 'big.txt'], { cwd: bigRepo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'add big fixture'], { cwd: bigRepo, stdio: 'ignore' });
    writeFileSync(bigFile, Buffer.alloc(17 * 1024 * 1024, 'b'));
    const bigCheck = spawnSync(tsx, [cli, 'check', '--', 'node', '-e', 'console.log("big")'], { cwd: bigRepo, encoding: 'utf8' });
    expect(bigCheck.status, bigCheck.stderr).toBe(0);
    const bigReceipts = evaluateCheckReceipts(bigRepo);
    expect(bigReceipts[0]?.working_tree_fingerprint).toBeNull();
    expect(bigReceipts[0]?.freshness).toBe('unknown');
  }, 20_000);

  it('marks checks STALE when source files mutate mid-run and keeps shift handover Next Step primary', () => {
    const dir = gitRepoFixture();
    execFileSync(tsx, [cli, 'handover', '--state', 'Working Gear 1 shift', '--next', 'Finish cache invalidation'], { cwd: dir, encoding: 'utf8' });

    const beforeCheck = compileResume(dir);
    expect(beforeCheck.summary.next_bounded_action).toBe('Finish cache invalidation');

    // Command mutates app.txt before exiting 0 -> must NEVER report fresh.
    const mutateRun = spawnSync(
      tsx,
      [cli, 'check', '--', 'node', '-e', 'require("node:fs").writeFileSync("app.txt", "mutated\\n")'],
      { cwd: dir, encoding: 'utf8' },
    );
    expect(mutateRun.status, mutateRun.stderr).toBe(0);
    const receipts = evaluateCheckReceipts(dir);
    expect(receipts[0]?.mutated_during_run).toBe(true);
    expect(receipts[0]?.freshness).toBe('stale');
    expect(receipts[0]?.stale_reason).toContain('while check was running');

    // Gear 1 shift handover keeps author Next Step primary over backlog-only plans, with rerun command first in next_commands.
    const afterMutate = compileResume(dir);
    expect(afterMutate.summary.next_bounded_action).toBe('Finish cache invalidation');
    expect(afterMutate.summary.next_commands[0]).toContain('osc check -- node -e');
  });

  it('refuses to read shift handovers, context, or check receipts through symlinked .osc or .osc/shifts directories', () => {
    const parent = mkdtempSync(join(tmpdir(), 'osc-symlink-escape-'));
    tempRoots.push(parent);
    const externalSecret = join(parent, 'external-secret');
    mkdirSync(join(externalSecret, 'state', 'checks'), { recursive: true });
    writeFileSync(join(externalSecret, 'handover.md'), '# Shift Handover\n\n## State\n\nTOP SECRET EXTERNAL STATE\n', 'utf8');
    writeFileSync(join(externalSecret, 'context.md'), '# Context\n\nTOP SECRET EXTERNAL CONTEXT\n', 'utf8');
    const branchFile = `${sanitizeBranchSlug('feat/escape')}.md`;
    writeFileSync(join(externalSecret, branchFile), '# Shift Handover\n\n## State\n\nTOP SECRET BRANCH STATE\n', 'utf8');

    // Case 1: .osc itself is a directory symlink outside the repo
    const repo1 = join(parent, 'repo1');
    mkdirSync(repo1, { recursive: true });
    symlinkSync(externalSecret, join(repo1, '.osc'), 'dir');
    const mcpShift1 = callMcpTool('get_shift', {}, { root: repo1, allowWrite: false }) as { shift: { present: boolean; sections: { state: string } } };
    expect(mcpShift1.shift.present).toBe(false);
    expect(mcpShift1.shift.sections.state).toBe('');
    const resumed1 = compileResume(repo1);
    expect(resumed1.packet).not.toContain('TOP SECRET');

    // Case 2: .osc/shifts is a directory symlink outside the repo while on a feature branch
    const repo2 = gitRepoFixture();
    execFileSync('git', ['checkout', '-b', 'feat/escape'], { cwd: repo2, stdio: 'ignore' });
    symlinkSync(externalSecret, join(repo2, '.osc', 'shifts'), 'dir');
    const mcpShift2 = callMcpTool('get_shift', {}, { root: repo2, allowWrite: false }) as { shift: { present: boolean; path: string; sections: { state: string } } };
    // Must ignore the symlinked branch shift and fall back safely to contained .osc/handover.md (never external secret).
    expect(mcpShift2.shift.path).toBe('.osc/handover.md');
    expect(mcpShift2.shift.sections.state).not.toContain('TOP SECRET');
  });

  it('distinguishes handover-only edits from real code edits, cross-boundary renames, staged handovers, and fallback transitions', () => {
    const dir = gitRepoFixture();
    // 1. Default branch check -> handover edit -> handover_only_changed, author Next Step preserved with zero forced rerun
    runObservedCheck(dir, ['node', '-e', 'console.log("suite-ok")']);
    writeShiftHandover(dir, { state: 'Ready for review', nextStep: 'Open PR after peer review' });
    const afterHandover = compileResume(dir);
    expect(afterHandover.summary.observed_checks?.[0]).toMatchObject({
      freshness: 'stale',
      snapshot_status: 'handover_only_changed',
      stale_reason: 'differs only at handover path (.osc/handover.md)',
    });
    expect(afterHandover.packet).toContain('differs only at handover path (.osc/handover.md)');
    expect(afterHandover.summary.next_bounded_action).toBe('Open PR after peer review');
    expect(afterHandover.summary.next_commands[0]).toBe('osc check -- <test-command>');

    // 2. Staged handover-only change remains handover_only_changed
    execFileSync('git', ['add', '.osc/handover.md'], { cwd: dir, stdio: 'ignore' });
    expect(evaluateCheckReceipts(dir)[0]?.snapshot_status).toBe('handover_only_changed');

    // 3. Handover-only commit moves HEAD -> head_moved (not handover_only_changed)
    execFileSync('git', ['commit', '-m', 'handover note'], { cwd: dir, stdio: 'ignore' });
    expect(evaluateCheckReceipts(dir)[0]?.snapshot_status).toBe('head_moved');

    // 4. Handover + code edit -> changed (never handover_only_changed)
    runObservedCheck(dir, ['node', '-e', 'console.log("suite-ok-2")']);
    writeShiftHandover(dir, { state: 'Touched code too' });
    writeFileSync(join(dir, 'app.txt'), 'v2-changed\n', 'utf8');
    expect(evaluateCheckReceipts(dir)[0]?.snapshot_status).toBe('changed');
    execFileSync('git', ['checkout', '--', 'app.txt', '.osc/handover.md'], { cwd: dir, stdio: 'ignore' });

    // 5. Cross-boundary rename into/out of handover path -> changed
    writeFileSync(join(dir, 'other.md'), 'move me\n', 'utf8');
    execFileSync('git', ['add', 'other.md'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'add other'], { cwd: dir, stdio: 'ignore' });
    runObservedCheck(dir, ['node', '-e', 'console.log("rename-check")']);
    execFileSync('git', ['mv', '-f', 'other.md', '.osc/handover.md'], { cwd: dir, stdio: 'ignore' });
    expect(evaluateCheckReceipts(dir)[0]?.snapshot_status).toBe('changed');
    execFileSync('git', ['reset', '--hard', 'HEAD'], { cwd: dir, stdio: 'ignore' });

    // 6. Another branch's shift note edited -> changed
    const otherShift = resolveShiftTarget(dir, 'feat/other-branch').relativePath;
    mkdirSync(join(dir, '.osc/shifts'), { recursive: true });
    runObservedCheck(dir, ['node', '-e', 'console.log("other-note-check")']);
    writeFileSync(join(dir, otherShift), '# Shift Handover\n\n## State\n\nOther branch\n', 'utf8');
    expect(evaluateCheckReceipts(dir)[0]?.snapshot_status).toBe('changed');
    rmSync(join(dir, otherShift));

    // 7. Feature branch fallback (.osc/handover.md) -> creating .osc/shifts/<branch>.md -> changed (scope path switched)
    execFileSync('git', ['checkout', '-b', 'feat/fallback-transition'], { cwd: dir, stdio: 'ignore' });
    const fbCheck = runObservedCheck(dir, ['node', '-e', 'console.log("fb-check")']);
    expect(fbCheck.receipt.handover_scope_path).toBe('.osc/handover.md');
    writeShiftHandover(dir, { state: 'Created branch shift note' });
    expect(evaluateCheckReceipts(dir)[0]?.snapshot_status).toBe('changed');

    // 8. Binary & mode-only tracked edits -> changed
    runObservedCheck(dir, ['node', '-e', 'console.log("bin-mode")']);
    writeFileSync(join(dir, 'app.txt'), Buffer.from([0x00, 0xff, 0x01, 0x02]));
    expect(evaluateCheckReceipts(dir)[0]?.snapshot_status).toBe('changed');
    execFileSync('git', ['checkout', '--', 'app.txt'], { cwd: dir, stdio: 'ignore' });
    if (process.platform !== 'win32') {
      runObservedCheck(dir, ['node', '-e', 'console.log("mode-only")']);
      chmodSync(join(dir, 'app.txt'), 0o755);
      expect(evaluateCheckReceipts(dir)[0]?.snapshot_status).toBe('changed');
      execFileSync('git', ['checkout', '--', 'app.txt'], { cwd: dir, stdio: 'ignore' });
    }
  }, 20_000);

  it('preserves v0.36.0 receipt compatibility against pinned 2b0f8e5 oracle, diff.relative/diff.noprefix coverage, and status.renames=false renames', () => {
    // 1. Pinned 2b0f8e5 v0.36.0 deterministic oracle (NOT candidate-generated!):
    // Any unintended change to v1 working_tree_fingerprint framing breaks this exact pinned digest.
    const oracleDir = mkdtempSync(join(tmpdir(), 'osc-v036-oracle-'));
    tempRoots.push(oracleDir);
    const gitNullConfig = process.platform === 'win32' ? 'NUL' : '/dev/null';
    const detEnv = {
      ...process.env,
      GIT_CONFIG_GLOBAL: gitNullConfig,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Oracle', GIT_AUTHOR_EMAIL: 'oracle@example.invalid', GIT_AUTHOR_DATE: '2026-12-07T00:00:00Z',
      GIT_COMMITTER_NAME: 'Oracle', GIT_COMMITTER_EMAIL: 'oracle@example.invalid', GIT_COMMITTER_DATE: '2026-12-07T00:00:00Z',
    };
    const origGitGlobal = process.env.GIT_CONFIG_GLOBAL;
    const origGitNoSystem = process.env.GIT_CONFIG_NOSYSTEM;
    const restoreGitEnv = () => {
      if (origGitGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = origGitGlobal;
      if (origGitNoSystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM; else process.env.GIT_CONFIG_NOSYSTEM = origGitNoSystem;
    };
    process.env.GIT_CONFIG_GLOBAL = gitNullConfig;
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    try {
      execFileSync('git', ['init', '-b', 'main'], { cwd: oracleDir, env: detEnv, stdio: 'ignore' });
      execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: oracleDir, env: detEnv, stdio: 'ignore' });
      mkdirSync(join(oracleDir, '.osc'), { recursive: true });
      writeFileSync(join(oracleDir, '.osc/.gitignore'), 'state/\n', 'utf8');
      writeFileSync(join(oracleDir, '.osc/handover.md'), '# Shift Handover\n\n## State\n\nBaseline\n', 'utf8');
      writeFileSync(join(oracleDir, 'app.txt'), 'v1\n', 'utf8');
      execFileSync('git', ['add', '-A'], { cwd: oracleDir, env: detEnv, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'deterministic baseline'], { cwd: oracleDir, env: detEnv, stdio: 'ignore' });
      writeFileSync(join(oracleDir, 'app.txt'), 'v1-dirty\n', 'utf8');
      const PINNED_V036_HEAD = '2685969a8d478efcde8ab0a9e8dfad8d14927695';
      const PINNED_V036_TRACKED_DIGEST = '8ed293d40b69609e';
      const oracleObs = observeGitState(oracleDir);
      expect(oracleObs.head_sha).toBe(PINNED_V036_HEAD);
      expect(oracleObs.working_tree_fingerprint).toBe(PINNED_V036_TRACKED_DIGEST);
      const v1OracleReceipt: CheckReceipt = {
        schema: CHECK_RECEIPT_SCHEMA, id: 'pinned-v036-receipt', recorded_at: '2026-12-07T00:00:00.000Z',
        branch: 'main', cwd: '.', command: 'npm test', argv: ['npm', 'test'], replay_argv: ['npm', 'test'],
        exit_code: 0, status: 'pass', duration_ms: 42, head_sha: PINNED_V036_HEAD, head_short: '2685969',
        dirty_at_run: true, mutated_during_run: false, working_tree_fingerprint: PINNED_V036_TRACKED_DIGEST, output_tail: 'ok',
      };
      expect(evaluateCheckReceipt(v1OracleReceipt, oracleObs)).toMatchObject({ freshness: 'fresh', snapshot_status: 'unchanged' });
      if (process.platform !== 'win32') {
        writeFileSync(join(oracleDir, 'extra.txt'), 'untracked-body\n', { mode: 0o644 });
        chmodSync(join(oracleDir, 'extra.txt'), 0o644);
        expect(observeGitState(oracleDir).working_tree_fingerprint).toBe('042f51938521c751');
        rmSync(join(oracleDir, 'extra.txt'));
      }
      writeShiftHandover(oracleDir, { state: 'Handover edited after v0.36 receipt' });
      expect(evaluateCheckReceipt(v1OracleReceipt, observeGitState(oracleDir))).toMatchObject({ freshness: 'stale', snapshot_status: 'changed' });
      expect(evaluateCheckReceipt({ ...v1OracleReceipt, fingerprint_scope_version: 99 }, oracleObs)).toMatchObject({ freshness: 'unknown', snapshot_status: 'unknown' });
      // Reverse compat: v0.37.0 receipt matches pinned 2b0f8e5 digest on identical dirty tree
      execFileSync('git', ['checkout', '--', '.osc/handover.md'], { cwd: oracleDir, env: detEnv, stdio: 'ignore' });
      const v2OnOracle = runObservedCheck(oracleDir, ['node', '-e', 'console.log("v2")']);
      expect(v2OnOracle.receipt.schema).toBe('open-scaffold.check-receipt.v1');
      expect(v2OnOracle.receipt.working_tree_fingerprint).toBe(PINNED_V036_TRACKED_DIGEST);

      // Subdirectory with diff.relative=true preserves valid v1 & v2 digests when all dirty tracked files are inside prefix,
      // and fails closed to unknown when an out-of-prefix tracked file (root app.txt) is dirty (never false unchanged/handover_only_changed)
      mkdirSync(join(oracleDir, 'docs'), { recursive: true });
      initializeCleanScaffold({ target: join(oracleDir, 'docs'), instructions: 'none', skill: 'none' });
      writeFileSync(join(oracleDir, 'docs/guide.md'), 'guide-v1\n', 'utf8');
      execFileSync('git', ['add', '-A'], { cwd: oracleDir, env: detEnv, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'add docs subdir'], { cwd: oracleDir, env: detEnv, stdio: 'ignore' });
      execFileSync('git', ['config', 'diff.relative', 'true'], { cwd: oracleDir, env: detEnv, stdio: 'ignore' });
      writeFileSync(join(oracleDir, 'docs/guide.md'), 'guide-v2\n', 'utf8');
      const relObs = observeGitState(join(oracleDir, 'docs'));
      expect(relObs.working_tree_fingerprint).toMatch(/^[0-9a-f]{16}$/);
      expect(relObs.non_handover_fingerprint).toMatch(/^[0-9a-f]{16}$/);
      expect(relObs.observation_ok).toBe(true);
      runObservedCheck(join(oracleDir, 'docs'), ['node', '-e', 'console.log("rel-ok")']);
      writeShiftHandover(join(oracleDir, 'docs'), { state: 'Docs handover updated under diff.relative' });
      expect(evaluateCheckReceipts(join(oracleDir, 'docs'))[0]?.snapshot_status).toBe('handover_only_changed');
      // Now dirty root app.txt (outside docs/) -> must fail closed to unknown so a follow-up root edit can NEVER look handover-only
      writeFileSync(join(oracleDir, 'app.txt'), 'root-dirty-1\n', 'utf8');
      const uncoveredObs = observeGitState(join(oracleDir, 'docs'));
      expect(uncoveredObs.working_tree_fingerprint).toBeNull();
      expect(uncoveredObs.non_handover_fingerprint).toBeNull();
      expect(uncoveredObs.observation_ok).toBe(false);
      runObservedCheck(join(oracleDir, 'docs'), ['node', '-e', 'console.log("rel-out-of-prefix")']);
      writeFileSync(join(oracleDir, 'app.txt'), 'root-dirty-2\n', 'utf8');
      writeShiftHandover(join(oracleDir, 'docs'), { state: 'Docs handover updated while root edited' });
      expect(evaluateCheckReceipts(join(oracleDir, 'docs'))[0]).toMatchObject({ freshness: 'unknown', snapshot_status: 'unknown' });
      // Adding diff.noprefix=true alongside diff.relative=true must NOT bypass out-of-prefix coverage failure
      execFileSync('git', ['config', 'diff.noprefix', 'true'], { cwd: oracleDir, env: detEnv, stdio: 'ignore' });
      const noPrefixUncovered = observeGitState(join(oracleDir, 'docs'));
      expect(noPrefixUncovered.working_tree_fingerprint).toBeNull();
      expect(noPrefixUncovered.non_handover_fingerprint).toBeNull();
      expect(noPrefixUncovered.observation_ok).toBe(false);
      execFileSync('git', ['config', '--unset', 'diff.noprefix'], { cwd: oracleDir, env: detEnv, stdio: 'ignore' });
      execFileSync('git', ['config', '--unset', 'diff.relative'], { cwd: oracleDir, env: detEnv, stdio: 'ignore' });
      execFileSync('git', ['checkout', '--', 'app.txt', 'docs/guide.md', 'docs/.osc/handover.md'], { cwd: oracleDir, env: detEnv, stdio: 'ignore' });

      // Staged rename with status.renames=false (D + A in status, rename from/to in diff --cached) keeps valid v1 & v2 digests
      execFileSync('git', ['config', 'status.renames', 'false'], { cwd: oracleDir, env: detEnv, stdio: 'ignore' });
      execFileSync('git', ['mv', 'app.txt', 'app-renamed.txt'], { cwd: oracleDir, env: detEnv, stdio: 'ignore' });
      const renameObs = observeGitState(oracleDir);
      expect(renameObs.working_tree_fingerprint).toMatch(/^[0-9a-f]{16}$/);
      expect(renameObs.non_handover_fingerprint).toMatch(/^[0-9a-f]{16}$/);
      expect(renameObs.observation_ok).toBe(true);
      const renameCaptured = computeNonHandoverFromCaptured({
        headSha: 'a'.repeat(40),
        handoverScopePath: '.osc/handover.md',
        trackedEntries: [{ xy: 'D ', path: 'old/file.ts' }, { xy: 'A ', path: 'new/file.ts' }],
        untrackedByPath: [],
        nestedByPath: [],
        diffWorking: '',
        diffCached: 'diff --git a/old/file.ts b/new/file.ts\nsimilarity index 100%\nrename from old/file.ts\nrename to new/file.ts\n',
      });
      expect(renameCaptured.inconsistent).toBe(false);
      expect(renameCaptured.fingerprint).toMatch(/^[0-9a-f]{16}$/);
    } finally {
      restoreGitEnv();
    }
  }, 15_000);

  it('handles SHA-256 repos, detached HEAD, main/master, orphan/unborn branches, and nested/glob paths', () => {
    const dir = gitRepoFixture();
    const v2Run = runObservedCheck(dir, ['node', '-e', 'console.log("v2")']);

    // 3. Branch identity: main <-> master sharing .osc/handover.md & named <-> detached at SAME commit SHA
    execFileSync('git', ['branch', 'master'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['checkout', 'master'], { cwd: dir, stdio: 'ignore' });
    expect(evaluateCheckReceipts(dir)).toHaveLength(0);
    expect(evaluateCheckReceipt(v2Run.receipt, observeGitState(dir)).snapshot_status).toBe('branch_mismatch');

    execFileSync('git', ['checkout', '--detach', 'main'], { cwd: dir, stdio: 'ignore' });
    expect(evaluateCheckReceipts(dir)).toHaveLength(0);
    const detRun = runObservedCheck(dir, ['node', '-e', 'console.log("detached-ok")']);
    expect(detRun.receipt.branch).toBeNull();
    expect(evaluateCheckReceipts(dir)[0]).toMatchObject({ freshness: 'fresh', snapshot_status: 'unchanged' });
    // Switching back to main at same SHA must NOT show detached receipt
    execFileSync('git', ['checkout', 'main'], { cwd: dir, stdio: 'ignore' });
    expect(evaluateCheckReceipts(dir).some((r) => r.command.includes('detached-ok'))).toBe(false);

    // 4. Unborn orphan branch in repo WITH existing main history: unchanged -> handover edit -> first commit
    execFileSync('git', ['checkout', '--orphan', 'fresh-orphan'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['rm', '-rf', '.'], { cwd: dir, stdio: 'ignore' });
    initializeCleanScaffold({ target: dir, instructions: 'none', skill: 'none' });
    writeShiftHandover(dir, { state: 'Initial orphan note' });
    const orphanRun = runObservedCheck(dir, ['node', '-e', 'console.log("orphan-ok")']);
    expect(orphanRun.receipt.branch).toBe('fresh-orphan');
    expect(orphanRun.receipt.head_sha).toBeNull();
    expect(evaluateCheckReceipts(dir)[0]).toMatchObject({ freshness: 'fresh', snapshot_status: 'unchanged' });
    writeShiftHandover(dir, { state: 'Orphan handover edit' });
    expect(evaluateCheckReceipts(dir)[0]?.snapshot_status).toBe('handover_only_changed');
    execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'first orphan commit'], { cwd: dir, stdio: 'ignore' });
    expect(evaluateCheckReceipts(dir)[0]?.snapshot_status).toBe('changed');

    // 5. Unborn brand-new 0-commit repo
    const unborn = mkdtempSync(join(tmpdir(), 'osc-unborn-'));
    tempRoots.push(unborn);
    execFileSync('git', ['init', '-b', 'main'], { cwd: unborn, stdio: 'ignore' });
    initializeCleanScaffold({ target: unborn, instructions: 'none', skill: 'none' });
    runObservedCheck(unborn, ['node', '-e', 'console.log("empty-unborn")']);
    expect(evaluateCheckReceipts(unborn)[0]).toMatchObject({ freshness: 'fresh', snapshot_status: 'unchanged' });

    // 6. SHA-256 object-format repository (64-hex OID)
    const sha256Repo = mkdtempSync(join(tmpdir(), 'osc-sha256-'));
    tempRoots.push(sha256Repo);
    execFileSync('git', ['init', '--object-format=sha256', '-b', 'main'], { cwd: sha256Repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: sha256Repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: sha256Repo, stdio: 'ignore' });
    initializeCleanScaffold({ target: sha256Repo, instructions: 'none', skill: 'none' });
    writeFileSync(join(sha256Repo, 'a.txt'), 'sha256\n', 'utf8');
    execFileSync('git', ['add', '-A'], { cwd: sha256Repo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'sha256 init'], { cwd: sha256Repo, stdio: 'ignore' });
    const sha256Obs = observeGitState(sha256Repo);
    expect(sha256Obs.head_sha).toMatch(/^[0-9a-f]{64}$/);
    runObservedCheck(sha256Repo, ['node', '-e', 'console.log("sha256-ok")']);
    expect(evaluateCheckReceipts(sha256Repo)[0]).toMatchObject({ freshness: 'fresh', snapshot_status: 'unchanged' });

    // 7. Tracked edit outside nested scaffold + filename with glob metacharacters
    const nested = mkdtempSync(join(tmpdir(), 'osc-nested-glob-'));
    tempRoots.push(nested);
    execFileSync('git', ['init', '-b', 'main'], { cwd: nested, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: nested, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: nested, stdio: 'ignore' });
    const subApp = join(nested, 'app');
    mkdirSync(subApp, { recursive: true });
    initializeCleanScaffold({ target: subApp, instructions: 'none', skill: 'none' });
    writeFileSync(join(nested, 'root-outside.ts'), 'export const x = 1;\n', 'utf8');
    writeFileSync(join(nested, 'feat[1]*.txt'), 'glob-literal-1\n', 'utf8');
    execFileSync('git', ['add', '-A'], { cwd: nested, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init nested'], { cwd: nested, stdio: 'ignore' });
    runObservedCheck(subApp, ['node', '-e', 'console.log("nested-ok")']);
    writeShiftHandover(subApp, { state: 'Nested handover edit only' });
    expect(evaluateCheckReceipts(subApp)[0]?.snapshot_status).toBe('handover_only_changed');
    writeFileSync(join(nested, 'root-outside.ts'), 'export const x = 2;\n', 'utf8');
    expect(evaluateCheckReceipts(subApp)[0]?.snapshot_status).toBe('changed');
    execFileSync('git', ['checkout', '--', 'root-outside.ts'], { cwd: nested, stdio: 'ignore' });
    writeFileSync(join(nested, 'feat[1]*.txt'), 'glob-literal-2\n', 'utf8');
    expect(evaluateCheckReceipts(subApp)[0]?.snapshot_status).toBe('changed');
  }, 15_000);

  it('enforces aggregate budget, partial subset null vs inconsistent observations, and Gear 1/Gear 2 routing boundaries', () => {
    const dir = gitRepoFixture();
    // 1. Aggregate byte budget exceeded on many small diffs -> both digests null -> unknown
    for (let i = 0; i < 10; i += 1) writeFileSync(join(dir, `small-${i}.txt`), `${'x'.repeat(200)}\n`, 'utf8');
    const overBudget = observeGitState(dir, 0, { maxBytes: 256 });
    expect(overBudget.working_tree_fingerprint).toBeNull();
    expect(overBudget.non_handover_fingerprint).toBeNull();

    // 2. Pure single-capture derivation assertions:
    // (a) Unrelated change present in captured diff can NEVER be discarded as handover-only
    const cleanNonHandover = computeNonHandoverFromCaptured({
      headSha: 'a'.repeat(40),
      handoverScopePath: '.osc/handover.md',
      trackedEntries: [],
      untrackedByPath: [],
      nestedByPath: [],
      diffWorking: '',
      diffCached: '',
    });
    const withUnrelatedDiff = computeNonHandoverFromCaptured({
      headSha: 'a'.repeat(40),
      handoverScopePath: '.osc/handover.md',
      trackedEntries: [{ xy: ' M', path: '.osc/handover.md' }, { xy: ' M', path: 'app.txt' }],
      untrackedByPath: [],
      nestedByPath: [],
      diffWorking: 'diff --git a/.osc/handover.md b/.osc/handover.md\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/app.txt b/app.txt\n@@ -1 +1 @@\n-1\n+2\n',
      diffCached: '',
    });
    expect(withUnrelatedDiff.inconsistent).toBe(false);
    expect(withUnrelatedDiff.fingerprint).not.toBe(cleanNonHandover.fingerprint);

    // (b) Ambiguous diff header -> non_handover_fingerprint null, inconsistent=false; Rules 6/8 preserve unchanged vs changed
    const ambiguous = computeNonHandoverFromCaptured({
      headSha: 'a'.repeat(40),
      handoverScopePath: '.osc/handover.md',
      trackedEntries: [{ xy: ' M', path: '.osc/handover.md' }],
      untrackedByPath: [],
      nestedByPath: [],
      diffWorking: 'not-a-git-diff-header\n',
      diffCached: '',
    });
    expect(ambiguous).toEqual({ fingerprint: null, inconsistent: false });
    const baseGit = observeGitState(dir);
    const partialReceipt: CheckReceipt = {
      schema: CHECK_RECEIPT_SCHEMA, id: 'p', recorded_at: '2026-12-07T00:00:00.000Z', branch: 'main', cwd: '.',
      command: 'npm test', argv: ['npm', 'test'], replay_argv: ['npm', 'test'], exit_code: 0, status: 'pass',
      duration_ms: 10, head_sha: baseGit.head_sha, head_short: baseGit.head_short, dirty_at_run: false,
      working_tree_fingerprint: '1111111111111111', fingerprint_scope_version: 2,
      handover_scope_path: '.osc/handover.md', handover_scope_branch: 'main', non_handover_fingerprint: '2222222222222222', output_tail: '',
    };
    expect(evaluateCheckReceipt(partialReceipt, { ...baseGit, working_tree_fingerprint: '1111111111111111', non_handover_fingerprint: null, observation_ok: true }))
      .toMatchObject({ freshness: 'fresh', snapshot_status: 'unchanged' });
    expect(evaluateCheckReceipt(partialReceipt, { ...baseGit, working_tree_fingerprint: '9999999999999999', non_handover_fingerprint: null, observation_ok: true }))
      .toMatchObject({ freshness: 'stale', snapshot_status: 'changed' });

    // (c) Detectably inconsistent status vs diff -> inconsistent=true -> unknown
    const inconsistent = computeNonHandoverFromCaptured({
      headSha: 'a'.repeat(40),
      handoverScopePath: '.osc/handover.md',
      trackedEntries: [],
      untrackedByPath: [],
      nestedByPath: [],
      diffWorking: 'diff --git a/.osc/handover.md b/.osc/handover.md\n@@ -1 +1 @@\n-a\n+b\n',
      diffCached: '',
    });
    expect(inconsistent).toEqual({ fingerprint: null, inconsistent: true });
    // Status/diff disagreement OUTSIDE handover path in BOTH directions -> inconsistent: true
    expect(computeNonHandoverFromCaptured({
      headSha: 'a'.repeat(40),
      handoverScopePath: '.osc/handover.md',
      trackedEntries: [],
      untrackedByPath: [],
      nestedByPath: [],
      diffWorking: 'diff --git a/app.ts b/app.ts\n@@ -1 +1 @@\n-1\n+2\n',
      diffCached: '',
    })).toEqual({ fingerprint: null, inconsistent: true });
    expect(computeNonHandoverFromCaptured({
      headSha: 'a'.repeat(40),
      handoverScopePath: '.osc/handover.md',
      trackedEntries: [{ xy: ' M', path: 'app.ts' }],
      untrackedByPath: [],
      nestedByPath: [],
      diffWorking: '',
      diffCached: '',
    })).toEqual({ fingerprint: null, inconsistent: true });
    expect(computeNonHandoverFromCaptured({
      headSha: 'a'.repeat(40),
      handoverScopePath: '.osc/handover.md',
      trackedEntries: [{ xy: 'M ', path: 'app.ts' }],
      untrackedByPath: [],
      nestedByPath: [],
      diffWorking: '',
      diffCached: '',
    })).toEqual({ fingerprint: null, inconsistent: true });

    // Supplementary Unicode (emoji) + tab in C-quoted diff header decodes losslessly
    const emojiScope = 'dir\t🚀/.osc/handover.md';
    const emojiDerived = computeNonHandoverFromCaptured({
      headSha: 'a'.repeat(40),
      handoverScopePath: emojiScope,
      trackedEntries: [{ xy: ' M', path: emojiScope }],
      untrackedByPath: [],
      nestedByPath: [],
      diffWorking: 'diff --git "a/dir\\t🚀/.osc/handover.md" "b/dir\\t🚀/.osc/handover.md"\n@@ -1 +1 @@\n-a\n+b\n',
      diffCached: '',
    });
    expect(emojiDerived.inconsistent).toBe(false);
    expect(emojiDerived.fingerprint).toBeTruthy();

    expect(evaluateCheckReceipt(partialReceipt, { ...baseGit, working_tree_fingerprint: null, non_handover_fingerprint: null, identity_ok: false, observation_ok: false }))
      .toMatchObject({ freshness: 'unknown', snapshot_status: 'unknown' });

    // Cross-branch receipt isolation when observation_ok is false vs identity_ok is false
    const isoRepo = gitRepoFixture();
    execFileSync('git', ['checkout', '-b', 'another-branch'], { cwd: isoRepo, stdio: 'ignore' });
    runObservedCheck(isoRepo, ['node', '-e', 'console.log("secret-other-branch")']);
    execFileSync('git', ['checkout', '-b', 'feat/mr-review'], { cwd: isoRepo, stdio: 'ignore' });
    runObservedCheck(isoRepo, ['node', '-e', 'console.log("current-branch-ok")']);
    const mrGit = observeGitState(isoRepo);
    // Known identity + failed snapshot observation -> ONLY current branch receipt (unknown), NEVER another-branch!
    const failedSnapReceipts = evaluateCheckReceipts(isoRepo, { ...mrGit, identity_ok: true, observation_ok: false, working_tree_fingerprint: null, non_handover_fingerprint: null });
    expect(failedSnapReceipts).toHaveLength(1);
    expect(failedSnapReceipts[0].branch).toBe('feat/mr-review');
    expect(failedSnapReceipts[0].freshness).toBe('unknown');
    expect(failedSnapReceipts.some((r) => r.branch === 'another-branch')).toBe(false);
    // Unresolved Git identity -> omit checkout-scoped receipts completely
    expect(evaluateCheckReceipts(isoRepo, { ...mrGit, identity_ok: false, observation_ok: false, working_tree_fingerprint: null })).toEqual([]);

    // POSIX literal backslash directory must NOT collide with slash-separated sibling directory
    if (process.platform !== 'win32') {
      const bsRepo = mkdtempSync(join(tmpdir(), 'osc-backslash-'));
      tempRoots.push(bsRepo);
      execFileSync('git', ['init', '-b', 'main'], { cwd: bsRepo, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: bsRepo, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: bsRepo, stdio: 'ignore' });
      const literalBs = join(bsRepo, 'team\\api');
      const nestedSlash = join(bsRepo, 'team', 'api');
      mkdirSync(literalBs, { recursive: true });
      mkdirSync(nestedSlash, { recursive: true });
      initializeCleanScaffold({ target: literalBs, instructions: 'none', skill: 'none' });
      initializeCleanScaffold({ target: nestedSlash, instructions: 'none', skill: 'none' });
      execFileSync('git', ['add', '-A'], { cwd: bsRepo, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'init backslash'], { cwd: bsRepo, stdio: 'ignore' });
      runObservedCheck(literalBs, ['node', '-e', 'console.log("bs-ok")']);
      writeShiftHandover(nestedSlash, { state: 'Edited unrelated slash directory' });
      expect(evaluateCheckReceipts(literalBs)[0]?.snapshot_status).toBe('changed');
      // Replay command when callerCwd AND receipt cwd are the same POSIX backslash directory must NOT emit a broken cd
      initializeCleanScaffold({ target: bsRepo, instructions: 'none', skill: 'none' });
      runObservedCheck(bsRepo, ['node', '-e', 'process.exit(1)'], { cwd: literalBs });
      const bsResume = compileResume(bsRepo, { callerCwd: literalBs });
      expect(bsResume.summary.next_commands[0]).toBe("osc check -- node -e 'process.exit(1)'");
    }

    // Deadline expiry during final read must discard both digests (never return partial stale pass)
    const origNow = Date.now;
    try {
      const dlRepo = gitRepoFixture();
      writeFileSync(join(dlRepo, 'late.txt'), 'late-read\n', 'utf8');
      let ticks = 0;
      Date.now = () => { ticks += 1; return ticks >= 10 ? 100_000 : 1_000; };
      const timedOut = observeGitState(dlRepo, 0, { deadlineMs: 5_000 });
      expect(timedOut.working_tree_fingerprint).toBeNull();
      expect(timedOut.non_handover_fingerprint).toBeNull();
      expect(timedOut.observation_ok).toBe(false);
    } finally {
      Date.now = origNow;
    }

    // Mocked git failures: (a) unsupported show-ref --exists (exit 129) preserves symbolic branch on unborn checkout;
    // (b) failed post-run git status (exit 128) alongside HEAD change does NOT falsely record mutated_during_run: true;
    // (c) unresolved symbolic-ref refuses implicit writeShiftHandover to shared .osc/handover.md.
    if (process.platform !== 'win32') {
      const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
      const mockBin = mkdtempSync(join(tmpdir(), 'osc-mock-git-'));
      tempRoots.push(mockBin);
      const modeFile = join(mockBin, 'mode.txt');
      const shim = join(mockBin, 'git');
      writeFileSync(shim, [
        '#!/bin/sh',
        `MODE=$(cat "${modeFile}" 2>/dev/null || echo normal)`,
        'if [ "$MODE" = "no-exists" ] && [ "$1" = "show-ref" ]; then exit 129; fi',
        'if [ "$MODE" = "fail-sym" ] && [ "$1" = "symbolic-ref" ]; then exit 128; fi',
        'if [ "$MODE" = "fail-status" ] && [ "$1" = "status" ]; then exit 128; fi',
        'if [ "$MODE" = "timeout-inside" ] && [ "$1" = "rev-parse" ] && [ "$2" = "--is-inside-work-tree" ]; then kill -KILL $$; fi',
        'if [ "$MODE" = "fatal-config" ] && [ "$1" = "rev-parse" ] && [ "$2" = "--is-inside-work-tree" ]; then echo "fatal: bad config line 1 in file .git/config" >&2; exit 128; fi',
        `exec "${realGit}" "$@"`,
      ].join('\n'), { mode: 0o755 });
      const origPath = process.env.PATH ?? '';
      try {
        process.env.PATH = `${mockBin}:${origPath}`;
        const mockRepo = mkdtempSync(join(tmpdir(), 'osc-mock-repo-'));
        tempRoots.push(mockRepo);
        writeFileSync(modeFile, 'normal', 'utf8');
        execFileSync(realGit, ['init', '-b', 'feat/old-git-unborn'], { cwd: mockRepo, stdio: 'ignore' });
        initializeCleanScaffold({ target: mockRepo, instructions: 'none', skill: 'none' });
        writeFileSync(modeFile, 'no-exists', 'utf8');
        const unbornOldGit = observeGitState(mockRepo);
        expect(unbornOldGit.branch).toBe('feat/old-git-unborn');
        expect(unbornOldGit.identity_ok).toBe(false);
        expect(unbornOldGit.working_tree_fingerprint).toBeNull();
        expect(resolveShiftTarget(mockRepo, undefined, unbornOldGit).relativePath).toContain('.osc/shifts/feat-old-git-unborn-');

        // Unresolved symbolic-ref refuses implicit writeShiftHandover
        writeFileSync(modeFile, 'fail-sym', 'utf8');
        expect(() => writeShiftHandover(mockRepo, { state: 'Should refuse' })).toThrow(/Cannot resolve current Git branch/);

        // Initial rev-parse --is-inside-work-tree timeout/signal blocks BOTH implicit writes AND named-branch receipt leakage
        writeFileSync(modeFile, 'normal', 'utf8');
        execFileSync(realGit, ['config', 'user.email', 'test@example.invalid'], { cwd: mockRepo, stdio: 'ignore' });
        execFileSync(realGit, ['config', 'user.name', 'Test User'], { cwd: mockRepo, stdio: 'ignore' });
        execFileSync(realGit, ['add', '-A'], { cwd: mockRepo, stdio: 'ignore' });
        execFileSync(realGit, ['commit', '-m', 'c1'], { cwd: mockRepo, stdio: 'ignore' });
        runObservedCheck(mockRepo, ['node', '-e', 'console.log("named-branch-secret-tail")']);
        writeFileSync(modeFile, 'timeout-inside', 'utf8');
        const timedOutInside = observeGitState(mockRepo);
        expect(timedOutInside).toMatchObject({ is_git_repo: false, identity_ok: false, observation_ok: false });
        expect(evaluateCheckReceipts(mockRepo)).toEqual([]);
        expect(() => writeShiftHandover(mockRepo, { state: 'Must refuse on initial rev-parse timeout' })).toThrow(/Cannot resolve current Git branch/);
        const mcpTimeoutShift = callMcpTool('get_shift', {}, { root: mockRepo, allowWrite: false }) as { shift: Record<string, unknown>; observed_checks: unknown[] };
        expect(mcpTimeoutShift.observed_checks).toEqual([]);
        expect(mcpTimeoutShift.shift.checks_scope).toBe('unavailable_off_branch');

        // Fatal Git config error (exit 128 without "not a git repository") also triggers BOTH guards (never treated as non-Git)
        writeFileSync(modeFile, 'fatal-config', 'utf8');
        const fatalCfg = observeGitState(mockRepo);
        expect(fatalCfg).toMatchObject({ is_git_repo: false, identity_ok: false, observation_ok: false });
        expect(evaluateCheckReceipts(mockRepo)).toEqual([]);
        expect(() => writeShiftHandover(mockRepo, { state: 'Must refuse on fatal config exit 128' })).toThrow(/Cannot resolve current Git branch/);
        const mcpFatalShift = callMcpTool('get_shift', {}, { root: mockRepo, allowWrite: false }) as { shift: Record<string, unknown>; observed_checks: unknown[] };
        expect(mcpFatalShift.observed_checks).toEqual([]);
        expect(mcpFatalShift.shift.checks_scope).toBe('unavailable_off_branch');

        // Explicit invalid GIT_DIR pointing to an absent path (Git emits "fatal: not a git repository: '...'") must ALSO fail closed
        writeFileSync(modeFile, 'normal', 'utf8');
        const origGitDir = process.env.GIT_DIR;
        try {
          process.env.GIT_DIR = '.round4-absent-dir';
          const badGitDir = observeGitState(mockRepo);
          expect(badGitDir).toMatchObject({ is_git_repo: false, identity_ok: false, observation_ok: false });
          expect(evaluateCheckReceipts(mockRepo)).toEqual([]);
          expect(() => writeShiftHandover(mockRepo, { state: 'Must refuse with bad GIT_DIR' })).toThrow(/Cannot resolve current Git branch/);
          const mcpBadDir = callMcpTool('get_shift', {}, { root: mockRepo, allowWrite: false }) as { shift: Record<string, unknown>; observed_checks: unknown[] };
          expect(mcpBadDir.observed_checks).toEqual([]);
          expect(mcpBadDir.shift.checks_scope).toBe('unavailable_off_branch');
        } finally {
          if (origGitDir === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = origGitDir;
        }

        // Broken worktree .git pointer file must ALSO fail closed (never confirmed non-Git)
        const brokenWt = mkdtempSync(join(tmpdir(), 'osc-broken-wt-'));
        tempRoots.push(brokenWt);
        writeFileSync(join(brokenWt, '.git'), 'gitdir: /nonexistent/broken-worktree-path\n', 'utf8');
        expect(observeGitState(brokenWt)).toMatchObject({ is_git_repo: false, identity_ok: false, observation_ok: false });

        // Confirmed non-Git directory still sets identity_ok: true and writes .osc/handover.md cleanly
        const confirmedNonGit = mkdtempSync(join(tmpdir(), 'osc-confirmed-nongit-'));
        tempRoots.push(confirmedNonGit);
        writeFileSync(modeFile, 'normal', 'utf8');
        expect(observeGitState(confirmedNonGit)).toMatchObject({ is_git_repo: false, identity_ok: true, observation_ok: true });

        // Failed post-run git status (exit 128) alongside HEAD change must NOT record mutated_during_run: true
        writeFileSync(modeFile, 'normal', 'utf8');
        const script = `const cp=require('node:child_process'),fs=require('node:fs');fs.writeFileSync('x.txt','1');cp.execFileSync('${realGit}',['add','x.txt']);cp.execFileSync('${realGit}',['commit','-m','c2']);fs.writeFileSync('${modeFile}','fail-status');`;
        const failPostRun = runObservedCheck(mockRepo, ['node', '-e', script]);
        expect(failPostRun.receipt.mutated_during_run).toBe(false);
        expect(failPostRun.receipt.working_tree_fingerprint).toBeNull();
      } finally {
        process.env.PATH = origPath;
      }
    }

    // 3. Failed check on unchanged tree, missing Next Step, and Gear 2 pending gate precedence alongside shift
    const repo2 = gitRepoFixture();
    writeShiftHandover(repo2, { reset: true, state: 'Investigating failure' }); // missing Next Step
    const failRes = runObservedCheck(repo2, ['node', '-e', 'process.exit(2)']);
    expect(failRes.receipt.status).toBe('fail');
    const afterFail = compileResume(repo2);
    expect(afterFail.summary.next_bounded_action).toContain('Fix and re-run failed check');
    expect(afterFail.summary.next_commands[0]).toContain('osc check -- node -e');
    // Updating only the handover note does NOT resolve a failing check: keep failed replay actionable with and without Next Step
    writeShiftHandover(repo2, { state: 'Documented failing check in handover' });
    expect(evaluateCheckReceipts(repo2)[0]?.snapshot_status).toBe('handover_only_changed');
    const afterFailHandoverOnly = compileResume(repo2);
    expect(afterFailHandoverOnly.summary.next_bounded_action).toContain('Fix and re-run failed check');
    expect(afterFailHandoverOnly.summary.next_commands[0]).toContain('osc check -- node -e');
    writeShiftHandover(repo2, { nextStep: 'Patch failing assertion before merge' });
    const afterFailWithNext = compileResume(repo2);
    expect(afterFailWithNext.summary.next_bounded_action).toBe('Patch failing assertion before merge');
    expect(afterFailWithNext.summary.next_commands[0]).toContain('osc check -- node -e');
  }, 20_000);

  it('patches shift handovers non-destructively with reader heading precedence and keeps lossless context, recency, and 600-char compact budgets', () => {
    const dir = gitRepoFixture();
    // 1. Non-destructive patching preserving front matter, comments, fenced headings, CRLF, custom headings, multiline, and untouched Verified
    const customHandover = [
      '---',
      'owner: team-alpha',
      '---',
      '<!-- keep-top-comment -->',
      '# Shift Handover',
      '',
      '## State',
      '',
      'Initial state',
      '',
      '```markdown',
      '## Next Step',
      'Fenced heading must stay untouched',
      '```',
      '',
      '## Rollback Plan',
      '',
      'Revert migration 042 if latency spikes.',
      '',
      '## Decisions',
      '',
      '- Decision 1',
      '- Decision 2',
      '- Decision 3',
      '- Decision 4',
      '- Decision 5',
      '',
      '## Dead-Ends',
      '',
      '- Alias dead end older',
      '',
      '## Dead Ends',
      '',
      '- Canonical dead end 1',
      '- Canonical dead end 2',
      '- Canonical dead end 3',
      '- Canonical dead end 4',
      '- Canonical dead end 5',
      '',
      '## Verified',
      '',
      '- Existing prose from v0.36.0',
      '',
      '## Next Step',
      '',
      'First Next Step duplicate',
      '',
      '## Next Step',
      '',
      'Second Next Step canonical target',
      '',
      '## Next',
      '',
      'Trailing alias must stay untouched',
      '',
    ].join('\r\n');
    writeFileSync(join(dir, '.osc/handover.md'), customHandover, 'utf8');
    // Run a check first and ensure osc handover does NOT auto-copy it into ## Verified
    runObservedCheck(dir, ['node', '-e', 'console.log("no-auto-copy")']);
    execFileSync(tsx, [cli, 'note', '--decision', 'Decision 6', '--dead-end', 'Canonical dead end 6', '--next', 'Updated canonical next'], { cwd: dir, encoding: 'utf8' });

    const patched = readFileSync(join(dir, '.osc/handover.md'), 'utf8');
    expect(patched).toContain('---\r\nowner: team-alpha\r\n---\r\n<!-- keep-top-comment -->');
    expect(patched).toContain('```markdown\r\n## Next Step\r\nFenced heading must stay untouched\r\n```');
    expect(patched).toContain('## Rollback Plan\r\n\r\nRevert migration 042 if latency spikes.');
    expect(patched).toContain('First Next Step duplicate');
    expect(patched).toContain('Trailing alias must stay untouched');
    expect(patched).toContain('- Alias dead end older');
    expect(patched).toContain('- Existing prose from v0.36.0');
    expect(patched).not.toContain('no-auto-copy');

    const resumed = compileResume(dir);
    expect(resumed.summary.shift_handover?.sections.next_step).toBe('Updated canonical next');
    expect(resumed.packet).toContain('Verified (recorded history; authorship unverified):');
    // Recency ordering: last 4 decisions & dead ends + (+2 older in .osc/handover.md)
    expect(resumed.packet).toContain('- Decision 6');
    expect(resumed.packet).toContain('- (+2 older in .osc/handover.md)');
    expect(resumed.packet).not.toContain('- Decision 1');
    expect(resumed.packet).toContain('- Canonical dead end 6');
    expect(resumed.packet).not.toContain('- Canonical dead end 1');

    const mcpShift = callMcpTool('get_shift', {}, { root: dir, allowWrite: false }) as { shift: { sections: { next_step: string } } };
    expect(mcpShift.shift.sections.next_step).toBe('Updated canonical next');

    // Reverse heading order: ## Next before ## Next Step (canonical still wins!) and ## Dead-Ends only (alias patched!)
    writeFileSync(join(dir, '.osc/handover.md'), '# Shift\n\n## Next\n\nAlias first\n\n## Next Step\n\nCanonical second\n\n## Dead-Ends\n\n- Old alias dead end\n', 'utf8');
    writeShiftHandover(dir, { nextStep: 'Patched canonical second', deadEnds: ['Added to alias dead-ends'] });
    const revText = readFileSync(join(dir, '.osc/handover.md'), 'utf8');
    expect(revText).toContain('Alias first');
    expect(revText).toContain('Patched canonical second');
    expect(compileResume(dir).summary.shift_handover?.sections.next_step).toBe('Patched canonical second');
    expect(compileResume(dir).summary.shift_handover?.sections.dead_ends).toContain('Added to alias dead-ends');

    // Comment-aware heading scan & fenced TODO preservation:
    // (a) Heading inside multiline HTML comment must NOT hijack Next Step, and comment + following custom section survive byte-for-byte
    const commentedHandover = [
      '# Shift Handover',
      '',
      '## Decisions',
      '',
      '- Real decision 1',
      '```markdown',
      'TODO: preserve this example',
      '```',
      '',
      '## Next Step',
      '',
      'Real visible action',
      '',
      '<!--',
      '## Next Step',
      'Commented example that must survive',
      '-->',
      '',
      '## Custom',
      '',
      'Keep custom section visible.',
      '',
    ].join('\n');
    writeFileSync(join(dir, '.osc/handover.md'), commentedHandover, 'utf8');
    writeShiftHandover(dir, { decisions: ['Real decision 2'], nextStep: 'Updated visible action' });
    const afterCommentPatch = readFileSync(join(dir, '.osc/handover.md'), 'utf8');
    expect(afterCommentPatch).toContain('TODO: preserve this example');
    expect(afterCommentPatch).toContain('- Real decision 2');
    expect(afterCommentPatch).toContain('Updated visible action');
    expect(afterCommentPatch).toContain('<!--\n## Next Step\nCommented example that must survive\n-->');
    expect(afterCommentPatch).toContain('## Custom\n\nKeep custom section visible.');
    expect(compileResume(dir).summary.shift_handover?.sections.next_step).toBe('Updated visible action');

    // (b) Inline HTML comment and mixed multiline comment survive byte-for-byte while replacing ALL old visible text
    writeFileSync(join(dir, '.osc/handover.md'), '# Shift\n\n## Next Step\n\nOld <!-- keep-owner -->\n', 'utf8');
    writeShiftHandover(dir, { nextStep: 'Replacement' });
    expect(readFileSync(join(dir, '.osc/handover.md'), 'utf8')).toContain('Replacement <!-- keep-owner -->');
    expect(readShiftHandover(dir).sections.next_step).toBe('Replacement');

    writeFileSync(join(dir, '.osc/handover.md'), '# Shift\n\n## Next Step\n\nOld <!--\ncommented\n--> suffix\n', 'utf8');
    writeShiftHandover(dir, { nextStep: 'Replacement' });
    const mixedCommentPatched = readFileSync(join(dir, '.osc/handover.md'), 'utf8');
    expect(mixedCommentPatched).toContain('<!--\ncommented\n-->');
    expect(mixedCommentPatched).not.toContain('suffix');
    expect(readShiftHandover(dir).sections.next_step).toBe('Replacement');

    // (c) YAML front matter comment `## Next Step` must NOT hijack edit target
    const yamlFmNote = '---\n## Next Step\nowner: release-team\n---\n# Shift Handover\n\n## State\n\nReady.\n';
    writeFileSync(join(dir, '.osc/handover.md'), yamlFmNote, 'utf8');
    writeShiftHandover(dir, { nextStep: 'Ship candidate' });
    const afterYaml = readFileSync(join(dir, '.osc/handover.md'), 'utf8');
    expect(afterYaml.startsWith('---\n## Next Step\nowner: release-team\n---\n# Shift Handover\n')).toBe(true);
    expect(readShiftHandover(dir).sections.next_step).toBe('Ship candidate');

    // (d) Long fenced example before visible text inside ## Next Step stays intact AND does not hide new action from get_shift/handoff
    const longFence = `\`\`\`sh\n# ${'example-command '.repeat(25)}\n\`\`\``;
    writeFileSync(join(dir, '.osc/handover.md'), `# Shift\n\n## Next Step\n\n${longFence}\n\nOld action\n`, 'utf8');
    writeShiftHandover(dir, { nextStep: 'Review invoices' });
    const afterFenceNext = readFileSync(join(dir, '.osc/handover.md'), 'utf8');
    expect(afterFenceNext).toContain(longFence);
    expect(readShiftHandover(dir).sections.next_step).toBe('Review invoices');
    expect(compileResume(dir).summary.shift_handover?.sections.next_step).toBe('Review invoices');

    // (e) Appending a bullet to a CRLF note preserves LF-only bytes inside a fenced block verbatim
    const mixedEolNote = '# Shift\r\n\r\n## Decisions\r\n\r\n- Existing\r\n```sh\necho keep-lf\n```\r\n';
    writeFileSync(join(dir, '.osc/handover.md'), mixedEolNote, 'utf8');
    writeShiftHandover(dir, { decisions: ['Added CRLF decision'] });
    const afterMixedEol = readFileSync(join(dir, '.osc/handover.md'), 'utf8');
    expect(afterMixedEol).toContain('```sh\necho keep-lf\n```');
    expect(afterMixedEol).toContain('- Added CRLF decision\r\n');

    // (f) Decisions starting with "None..." / "Not recorded..." prose are NEVER mistaken for placeholders and deleted
    writeFileSync(
      join(dir, '.osc/handover.md'),
      '# Shift\n\n## Decisions\n\n- None of the invoices may be deleted.\n- Nonetheless, keep the audit log.\n- Not recorded in staging yet.\n- None.\n',
      'utf8',
    );
    writeShiftHandover(dir, { decisions: ['Use idempotent keys'] });
    const afterNoneProse = readFileSync(join(dir, '.osc/handover.md'), 'utf8');
    expect(afterNoneProse).toContain('- None of the invoices may be deleted.');
    expect(afterNoneProse).toContain('- Nonetheless, keep the audit log.');
    expect(afterNoneProse).toContain('- Not recorded in staging yet.');
    expect(afterNoneProse).toContain('- Use idempotent keys');
    expect(afterNoneProse).not.toContain('- None.\n');

    // (g) Custom heading opening a multiline HTML comment terminates the preceding Next Step span without losing the custom section
    writeFileSync(
      join(dir, '.osc/handover.md'),
      '# Shift\n\n## Next Step\n\nOld next step\n\n## Rollback <!-- review\nkeep note\n-->\nRestore original schema.\n',
      'utf8',
    );
    writeShiftHandover(dir, { nextStep: 'Run migration' });
    const afterHeadingComment = readFileSync(join(dir, '.osc/handover.md'), 'utf8');
    expect(afterHeadingComment).toContain('Run migration');
    expect(afterHeadingComment).toContain('## Rollback <!-- review\nkeep note\n-->\nRestore original schema.');
    expect(readShiftHandover(dir).sections.next_step).toBe('Run migration');

    // Also when the edited section's own heading opens a multiline HTML comment
    writeFileSync(
      join(dir, '.osc/handover.md'),
      '# Shift\n\n## Next Step <!-- review\nstill comment\n-->\nOld action\n',
      'utf8',
    );
    writeShiftHandover(dir, { nextStep: 'Fresh action' });
    const afterSelfHeadingComment = readFileSync(join(dir, '.osc/handover.md'), 'utf8');
    expect(afterSelfHeadingComment).toContain('## Next Step <!-- review\nstill comment\n-->\nFresh action');
    expect(readShiftHandover(dir).sections.next_step).toBe('Fresh action');

    // (h) Inline code spans (single-line AND soft-wrapped across lines in a paragraph) containing `<!--` or `-->` are NOT comment delimiters
    const rollbackSection = '## Rollback\n\nHandle the `-->` closer carefully.\nRestore original schema.\n';
    writeFileSync(
      join(dir, '.osc/handover.md'),
      `# Shift\n\n## Next Step\n\nDocument the \`<!--\` opener and \`\` \`<!--\` \`\` double-tick form.\n\n${rollbackSection}`,
      'utf8',
    );
    writeShiftHandover(dir, { nextStep: 'Ship inline-code fix' });
    const afterInlineCode = readFileSync(join(dir, '.osc/handover.md'), 'utf8');
    expect(afterInlineCode).toContain('Ship inline-code fix');
    expect(afterInlineCode.endsWith(rollbackSection)).toBe(true);
    expect(readShiftHandover(dir).sections.next_step).toBe('Ship inline-code fix');

    // Line-wrapped inline code span (`<!-- review\nmarker`) must also preserve following Rollback section byte-for-byte
    writeFileSync(
      join(dir, '.osc/handover.md'),
      `# Shift\n\n## Next Step\n\nCheck \`<!-- review\nmarker\` before merging.\n\n${rollbackSection}`,
      'utf8',
    );
    writeShiftHandover(dir, { nextStep: 'Ship wrapped code-span fix' });
    const afterWrappedCode = readFileSync(join(dir, '.osc/handover.md'), 'utf8');
    expect(afterWrappedCode).toContain('Ship wrapped code-span fix');
    expect(afterWrappedCode.endsWith(rollbackSection)).toBe(true);
    expect(readShiftHandover(dir).sections.next_step).toBe('Ship wrapped code-span fix');

    // Literal unmatched backtick immediately before a multiline HTML comment (no blank line) must NOT cross into the comment
    const hiddenComment = '<!--\nRun `osc verify` before shipping\n## Next Step\nHidden example\n-->\n';
    writeFileSync(
      join(dir, '.osc/handover.md'),
      `# Shift\n\n## Next Step\n\nLiteral \` unmatched backtick\n${hiddenComment}`,
      'utf8',
    );
    writeShiftHandover(dir, { nextStep: 'Clean visible replacement' });
    const afterCommentInterrupt = readFileSync(join(dir, '.osc/handover.md'), 'utf8');
    expect(afterCommentInterrupt).toContain('Clean visible replacement');
    expect(afterCommentInterrupt).toContain(hiddenComment);
    expect(afterCommentInterrupt).not.toContain('unmatched backtick');
    expect(readShiftHandover(dir).sections.next_step).toBe('Clean visible replacement');

    // 2. Context constraints preservation (7+ constraints AND long >180-char constraints stay unclipped in full packet) + 600 & 601-char compact budget
    const longConstraint = `- Constraint 8: ${'Verify every settlement transaction across every ledger partition without altering schema ordering or dropping audit metadata. '.repeat(2)}Keep original signatures.`;
    writeFileSync(
      join(dir, '.osc/context.md'),
      `# Project Context\n\nBilling API service.\n\n## Constraints\n\n- Constraint 1: Never mutate committed invoices.\n- Constraint 2: Keep latency under 50ms p99.\n- Constraint 3: Zero unpinned external fetches.\n- Constraint 4: Audit every refund.\n- Constraint 5: Idempotent webhook handlers.\n- Constraint 6: Preserve UTC timestamps.\n- Constraint 7: Keep seventh constraint visible.\n${longConstraint}\n`,
      'utf8',
    );
    const fullWithConstraints = compileResume(dir);
    expect(fullWithConstraints.packet).toContain('Billing API service.');
    expect(fullWithConstraints.packet).toContain('Never mutate committed invoices.');
    expect(fullWithConstraints.packet).toContain('Keep seventh constraint visible.');
    expect(fullWithConstraints.packet).toContain('Keep original signatures.');

    const longBranch = `feat/${'enterprise-migration-segment-'.repeat(4)}end`;
    execFileSync('git', ['checkout', '-b', longBranch], { cwd: dir, stdio: 'ignore' });
    writeShiftHandover(dir, {
      branch: 'main',
      nextStep: `Verify end-to-end payment settlement rollback across shards ${'detail '.repeat(35)}`,
    });
    for (const budget of [600, 601]) {
      const compact = compileResume(dir, { maxChars: budget });
      expect(compact.packet.length).toBeLessThanOrEqual(budget);
      expect(compact.packet).toContain('.osc/handover.md');
      expect(compact.packet).toContain('.osc/context.md');
      expect(compact.packet).toContain(`Omitted under ${budget}-char budget: read`);
      expect(compact.packet).toContain('Verify end-to-end payment settlement');
    }
  }, 20_000);

  it('preserves indented sibling H2 and following H1 sections on patch, stops root discovery at nested .git boundaries, reports unknown dirty state on git status failure, and accepts inline --decision=value flags', () => {
    // 1. Indented H2 and following H1 survive ## State updates byte-for-byte
    const dir = gitRepoFixture();
    const trickyNote = [
      '# Shift Handover',
      '',
      '## State',
      '',
      'Old state',
      '',
      '  ## Rollback',
      '',
      'Keep indented rollback procedure.',
      '',
      '# Appendix',
      '',
      'Keep top-level appendix intact.',
      '',
    ].join('\n');
    writeFileSync(join(dir, '.osc/handover.md'), trickyNote, 'utf8');
    writeShiftHandover(dir, { state: 'New state' });
    const patched = readFileSync(join(dir, '.osc/handover.md'), 'utf8');
    expect(patched).toContain('New state');
    expect(patched).toContain('  ## Rollback\n\nKeep indented rollback procedure.');
    expect(patched).toContain('# Appendix\n\nKeep top-level appendix intact.');

    // 2. Inline repeatable CLI flags (`--decision=...`, `--dead-end=...`) persist instead of being silently dropped
    const inlineRes = spawnSync(tsx, [cli, 'note', '--state=Inline state', '--decision=Keep inline 1', '--decision=Keep inline 2', '--dead-end=Avoid drop'], {
      cwd: dir,
      encoding: 'utf8',
    });
    expect(inlineRes.status, inlineRes.stderr).toBe(0);
    const afterInline = readShiftHandover(dir);
    expect(afterInline.sections.state).toBe('Inline state');
    expect(afterInline.sections.decisions).toContain('Keep inline 1');
    expect(afterInline.sections.decisions).toContain('Keep inline 2');
    expect(afterInline.sections.dead_ends).toContain('Avoid drop');

    // 3. Nested independent Git checkout (directory .git AND worktree file .git) must NOT inherit parent .osc/
    const childRepo = join(dir, 'nested-child');
    mkdirSync(childRepo, { recursive: true });
    execFileSync('git', ['init', '-b', 'main'], { cwd: childRepo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'child@example.test'], { cwd: childRepo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Child'], { cwd: childRepo, stdio: 'ignore' });
    writeFileSync(join(childRepo, 'child.txt'), 'child\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: childRepo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'child init'], { cwd: childRepo, stdio: 'ignore' });
    const nestedSub = join(childRepo, 'sub');
    mkdirSync(nestedSub, { recursive: true });
    expect(findScaffoldRoot(childRepo)).toBeNull();
    expect(findScaffoldRoot(nestedSub)).toBeNull();

    const wtDir = join(dir, 'nested-wt');
    mkdirSync(wtDir, { recursive: true });
    writeFileSync(join(wtDir, '.git'), 'gitdir: ../fake-gitdir\n', 'utf8');
    expect(findScaffoldRoot(wtDir)).toBeNull();

    // 4. Failed `git status` while HEAD works must report dirty_count: null / status_ok: false and "working tree status unknown"
    if (process.platform !== 'win32') {
      const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
      const shimDir = mkdtempSync(join(tmpdir(), 'osc-git-status-fail-'));
      tempRoots.push(shimDir);
      const shimGit = join(shimDir, 'git');
      writeFileSync(
        shimGit,
        `#!/bin/sh\nif [ "$1" = "status" ]; then echo "fatal: index corrupt" >&2; exit 128; fi\nexec "${realGit}" "$@"\n`,
        'utf8',
      );
      chmodSync(shimGit, 0o755);
      const origPath = process.env.PATH ?? '';
      try {
        process.env.PATH = `${shimDir}:${origPath}`;
        const obs = observeGitState(dir);
        expect(obs.is_git_repo).toBe(true);
        expect(obs.status_ok).toBe(false);
        expect(obs.dirty_count).toBeNull();
        const packet = compileResume(dir).packet;
        expect(packet).toContain('working tree status unknown');
        expect(packet).not.toContain('clean working tree');
      } finally {
        process.env.PATH = origPath;
      }
    }
  });

  it('hardens timeouts, Setext headings, cross-branch runs, diff drivers, damaged receipts, latest.json symlink swaps, and Windows command resolution', () => {
    // 1. Timed-out child that traps SIGTERM and exits 0 MUST record FAIL (exit 124), never PASS
    if (process.platform !== 'win32') {
      const timeoutDir = gitRepoFixture();
      const timed = runObservedCheck(
        timeoutDir,
        [process.execPath, '-e', 'process.on("SIGTERM", () => process.exit(0)); setTimeout(() => {}, 10000);'],
        { timeoutMs: 250 },
      );
      expect(timed.receipt.status).toBe('fail');
      expect(timed.receipt.exit_code).toBe(124);
      expect(timed.receipt.output_tail).toMatch(/timed out/i);
      const timeoutHandoff = execFileSync(tsx, [cli, 'handoff'], { cwd: timeoutDir, encoding: 'utf8' });
      expect(timeoutHandoff).toContain('FAIL');
      expect(timeoutHandoff).not.toContain('can be skipped on this checkout');
    }

    // 2. Setext underlined headings (--- and ===) remain byte-for-byte intact when updating ## State
    const setextDir = gitRepoFixture();
    writeFileSync(
      join(setextDir, '.osc/handover.md'),
      [
        '# Shift Handover',
        '',
        '## State',
        '',
        'Initial state.',
        '',
        'Rollback',
        '---',
        'Revert migration 042.',
        '',
        'Appendix',
        '===',
        'Extra reference.',
        '',
      ].join('\n'),
      'utf8',
    );
    const setextCli = spawnSync(tsx, [cli, 'handover', '--state', 'Updated state'], { cwd: setextDir, encoding: 'utf8' });
    expect(setextCli.status, setextCli.stderr).toBe(0);
    const setextContent = readFileSync(join(setextDir, '.osc/handover.md'), 'utf8');
    expect(setextContent).toContain('Updated state');
    expect(setextContent).toContain('\n\nRollback\n---\nRevert migration 042.\n');
    expect(setextContent).toContain('\n\nAppendix\n===\nExtra reference.\n');
    expect(readShiftHandover(setextDir).sections.state).toBe('Updated state');

    // Setext H1 directly after ## State preserves separating blank line so state text does not merge into heading
    writeFileSync(
      join(setextDir, '.osc/handover.md'),
      '## State\n\nOld\n\nAppendix\n===\nKeep me.\n',
      'utf8',
    );
    writeShiftHandover(setextDir, { state: 'Fresh state' });
    const afterH1 = readFileSync(join(setextDir, '.osc/handover.md'), 'utf8');
    expect(afterH1).toBe('## State\n\nFresh state\n\nAppendix\n===\nKeep me.\n');

    // 3. Branch switch during check (A -> B) excludes conflicting receipt from branch B (and A) in get_shift, handoff, and status
    const switchDir = gitRepoFixture();
    execFileSync('git', ['checkout', '-b', 'feat/branch-a'], { cwd: switchDir, stdio: 'ignore' });
    const switchRes = spawnSync(
      tsx,
      [cli, 'check', '--', process.execPath, '-e', 'const { execFileSync } = require("node:child_process"); console.log("SECRET_OUTPUT_FROM_A"); execFileSync("git", ["checkout", "-b", "feat/branch-b"], { stdio: "ignore" });'],
      { cwd: switchDir, encoding: 'utf8' },
    );
    expect(switchRes.status, switchRes.stderr).toBe(0);
    const shiftOnB = callMcpTool('get_shift', {}, { root: switchDir }) as { observed_checks: unknown[] };
    expect(shiftOnB.observed_checks).toEqual([]);
    const handoffOnB = execFileSync(tsx, [cli, 'handoff'], { cwd: switchDir, encoding: 'utf8' });
    expect(handoffOnB).not.toContain('SECRET_OUTPUT_FROM_A');
    const statusOnB = JSON.parse(execFileSync(tsx, [cli, 'status', '--json'], { cwd: switchDir, encoding: 'utf8' })) as { checks: { total: number } };
    expect(statusOnB.checks.total).toBe(0);

    // 4. Configured Git diff driver & textconv cannot make changed inputs appear unchanged
    if (process.platform !== 'win32') {
      const diffDir = gitRepoFixture();
      writeFileSync(join(diffDir, '.gitattributes'), '*.txt diff=constdrv\n', 'utf8');
      writeFileSync(join(diffDir, 'const-diff.sh'), '#!/bin/sh\necho "CONSTANT_DRIVER_OUTPUT"\n', 'utf8');
      chmodSync(join(diffDir, 'const-diff.sh'), 0o755);
      execFileSync('git', ['config', 'diff.constdrv.command', join(diffDir, 'const-diff.sh')], { cwd: diffDir, stdio: 'ignore' });
      execFileSync('git', ['config', 'diff.constdrv.textconv', join(diffDir, 'const-diff.sh')], { cwd: diffDir, stdio: 'ignore' });
      execFileSync('git', ['add', '.gitattributes', 'const-diff.sh'], { cwd: diffDir, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'add const diff driver'], { cwd: diffDir, stdio: 'ignore' });

      writeFileSync(join(diffDir, 'app.txt'), 'dirty-revision-1\n', 'utf8');
      execFileSync(tsx, [cli, 'check', '--', process.execPath, '-e', 'process.exit(0)'], { cwd: diffDir, stdio: 'ignore' });
      writeFileSync(join(diffDir, 'app.txt'), 'dirty-revision-2-completely-different\n', 'utf8');
      const afterEdit = compileResume(diffDir);
      expect(afterEdit.summary.observed_checks[0]?.snapshot_status).toBe('changed');
    }

    // 5. Malformed check receipt missing recorded_at does not crash handoff/status and reports diagnostic
    const damagedDir = gitRepoFixture();
    runObservedCheck(damagedDir, [process.execPath, '-e', 'process.exit(0)']);
    writeFileSync(
      join(damagedDir, '.osc/state/checks/aaa-damaged.json'),
      JSON.stringify({ schema: CHECK_RECEIPT_SCHEMA, command: 'broken-check', branch: 'main' }),
      'utf8',
    );
    const damagedHandoff = execFileSync(tsx, [cli, 'handoff'], { cwd: damagedDir, encoding: 'utf8' });
    expect(damagedHandoff).toContain('skipped 1 damaged check receipt');
    const damagedStatus = JSON.parse(execFileSync(tsx, [cli, 'status', '--json'], { cwd: damagedDir, encoding: 'utf8' })) as {
      checks: { total: number; damaged_skipped?: number };
    };
    expect(damagedStatus.checks.total).toBe(1);
    expect(damagedStatus.checks.damaged_skipped).toBe(1);

    // 6. Post-run symlink swap on latest.json is refused and external target stays untouched
    const symDir = gitRepoFixture();
    const outsideTarget = join(mkdtempSync(join(tmpdir(), 'osc-latest-outside-')), 'victim.txt');
    tempRoots.push(resolve(outsideTarget, '..'));
    writeFileSync(outsideTarget, 'UNTOUCHED', 'utf8');
    expect(() =>
      runObservedCheck(symDir, [
        process.execPath,
        '-e',
        `const fs = require("node:fs"); const p = ${JSON.stringify(join(symDir, '.osc/state/checks/latest.json'))}; try { fs.unlinkSync(p); } catch {} fs.symlinkSync(${JSON.stringify(outsideTarget)}, p);`,
      ]),
    ).toThrow(/symlink/i);
    expect(readFileSync(outsideTarget, 'utf8')).toBe('UNTOUCHED');

    // 7. Windows command resolution respects PATH order, preserves stock npm.cmd prefix lookup, and escapes %ENV% without carets inside quotes
    const fakeFiles = new Set([
      'C:\\custom-npm\\npm.cmd',
      'C:\\Program Files\\nodejs\\node.exe',
      'C:\\Program Files\\nodejs\\npm.cmd',
      'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js',
      'C:\\tools\\my-check.cmd',
    ]);
    const customNpm = resolveCheckCommand('npm', ['test'], {
      platform: 'win32',
      pathEnv: 'C:\\custom-npm;C:\\Program Files\\nodejs',
      execPath: 'C:\\Program Files\\nodejs\\node.exe',
      comSpec: 'C:\\Windows\\System32\\cmd.exe',
      exists: (p) => fakeFiles.has(p),
    });
    expect(customNpm.command).toBe('C:\\Windows\\System32\\cmd.exe');
    expect(customNpm.argv[3]).toContain('C:\\custom-npm\\npm.cmd');

    const stockNpm = resolveCheckCommand('npm', ['test'], {
      platform: 'win32',
      pathEnv: 'C:\\Program Files\\nodejs;C:\\custom-npm',
      execPath: 'C:\\Program Files\\nodejs\\node.exe',
      comSpec: 'C:\\Windows\\System32\\cmd.exe',
      exists: (p) => fakeFiles.has(p),
    });
    expect(stockNpm.command).toBe('C:\\Windows\\System32\\cmd.exe');
    expect(stockNpm.argv[3]).toContain('"C:\\Program Files\\nodejs\\npm.cmd"');

    const cmdArgs = resolveCheckCommand('my-check', ['A&B', 'two words', '%OS%', '--filter=fast'], {
      platform: 'win32',
      pathEnv: 'C:\\tools',
      comSpec: 'C:\\Windows\\System32\\cmd.exe',
      exists: (p) => fakeFiles.has(p),
    });
    expect(cmdArgs.windowsVerbatim).toBe(true);
    expect(cmdArgs.argv[3]).toContain('"A&B"');
    expect(cmdArgs.argv[3]).not.toContain('A^&B');
    expect(cmdArgs.argv[3]).toContain('"two words"');
    expect(cmdArgs.argv[3]).toContain('^%"OS"^%');
    expect(cmdArgs.argv[3]).not.toContain('"%OS%"');
    expect(cmdArgs.argv[3]).toContain('"--filter=fast"');

    // 8. Branch-conflicted check stores separately and NEVER overwrites destination branch's existing failure receipt
    const preserveDir = gitRepoFixture();
    execFileSync('git', ['checkout', '-b', 'feat/branch-b'], { cwd: preserveDir, stdio: 'ignore' });
    const sharedCmd = [process.execPath, '-e', 'if (process.env.SWITCH_TO_B) { require("node:child_process").execFileSync("git", ["checkout", "feat/branch-b"], { stdio: "ignore" }); process.exit(0); } process.exit(1);'];
    const failOnB = runObservedCheck(preserveDir, sharedCmd);
    expect(failOnB.receipt.status).toBe('fail');
    execFileSync('git', ['checkout', '-b', 'feat/branch-a'], { cwd: preserveDir, stdio: 'ignore' });
    process.env.SWITCH_TO_B = '1';
    try {
      const conflicted = runObservedCheck(preserveDir, sharedCmd);
      expect(conflicted.receipt.branch_conflict).toBe(true);
      expect(conflicted.receiptPath).toContain('conflict--');
    } finally {
      delete process.env.SWITCH_TO_B;
    }
    const statusAfterConflict = JSON.parse(execFileSync(tsx, [cli, 'status', '--json'], { cwd: preserveDir, encoding: 'utf8' })) as {
      checks: { total: number; failing: number };
    };
    expect(statusAfterConflict.checks.total).toBe(1);
    expect(statusAfterConflict.checks.failing).toBe(1);

    // 9. Damaged receipts with inconsistent status/exit_code or numeric head_sha are rejected with diagnostic and never crash
    const corruptDir = gitRepoFixture();
    runObservedCheck(corruptDir, [process.execPath, '-e', 'process.exit(0)']);
    const headNow = observeGitState(corruptDir);
    writeFileSync(
      join(corruptDir, '.osc/state/checks/bad-status-code.json'),
      JSON.stringify({
        schema: CHECK_RECEIPT_SCHEMA,
        command: 'lying-pass',
        recorded_at: '2026-12-07T18:00:00.000Z',
        branch: 'main',
        handover_scope_branch: 'main',
        status: 'pass',
        exit_code: 3,
        working_tree_fingerprint: headNow.working_tree_fingerprint,
      }),
      'utf8',
    );
    writeFileSync(
      join(corruptDir, '.osc/state/checks/bad-head-sha.json'),
      JSON.stringify({
        schema: CHECK_RECEIPT_SCHEMA,
        command: 'bad-sha',
        recorded_at: '2026-12-07T18:00:01.000Z',
        branch: 'main',
        handover_scope_branch: 'main',
        status: 'pass',
        exit_code: 0,
        head_sha: 12345,
        working_tree_fingerprint: headNow.working_tree_fingerprint,
      }),
      'utf8',
    );
    const corruptStatus = JSON.parse(execFileSync(tsx, [cli, 'status', '--json'], { cwd: corruptDir, encoding: 'utf8' })) as {
      checks: { total: number; damaged_skipped?: number };
    };
    expect(corruptStatus.checks.total).toBe(1);
    expect(corruptStatus.checks.damaged_skipped).toBe(2);
    const corruptHandoff = execFileSync(tsx, [cli, 'handoff'], { cwd: corruptDir, encoding: 'utf8' });
    expect(corruptHandoff).not.toContain('lying-pass');
    expect(corruptHandoff).toContain('skipped 2 damaged check receipt');

    // 10. Indented 4-space code example before `---` does NOT become an editable Setext section
    const indentCodeDir = gitRepoFixture();
    writeFileSync(
      join(indentCodeDir, '.osc/handover.md'),
      [
        '# Shift Handover',
        '',
        '## State',
        '',
        'Working.',
        '',
        '# Appendix',
        '',
        '    Next Step',
        '---',
        'Keep these appendix instructions untouched.',
        '',
      ].join('\n'),
      'utf8',
    );
    expect(readShiftHandover(indentCodeDir).sections.next_step).toBe('');
    execFileSync(tsx, [cli, 'handover', '--next', 'Run real next step'], { cwd: indentCodeDir, stdio: 'ignore' });
    const afterIndentPatch = readFileSync(join(indentCodeDir, '.osc/handover.md'), 'utf8');
    expect(afterIndentPatch).toContain('    Next Step\n---\nKeep these appendix instructions untouched.\n');
    expect(readShiftHandover(indentCodeDir).sections.next_step).toBe('Run real next step');

    // 11. Unidentified check (both Git probes fail) never leaks into detached-HEAD history after Git recovers
    if (process.platform !== 'win32') {
      const unidDir = gitRepoFixture();
      const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: unidDir, encoding: 'utf8' }).trim();
      const failGitDir = mkdtempSync(join(tmpdir(), 'osc-git-allfail-'));
      tempRoots.push(failGitDir);
      const failGit = join(failGitDir, 'git');
      writeFileSync(failGit, '#!/bin/sh\necho "fatal: git unavailable" >&2\nexit 128\n', 'utf8');
      chmodSync(failGit, 0o755);
      const origPath = process.env.PATH ?? '';
      try {
        process.env.PATH = `${failGitDir}:${origPath}`;
        const unid = runObservedCheck(unidDir, [process.execPath, '-e', 'console.log("UNIDENTIFIED_CHECK")']);
        expect(unid.receipt.branch_identity).toBe('unavailable');
        expect(unid.receipt.branch_conflict).toBe(true);
      } finally {
        process.env.PATH = origPath;
      }
      execFileSync('git', ['checkout', '--detach', sha], { cwd: unidDir, stdio: 'ignore' });
      const detachedShift = callMcpTool('get_shift', {}, { root: unidDir }) as { observed_checks: unknown[] };
      expect(detachedShift.observed_checks).toEqual([]);
    }
  }, 15_000);

  it('ignores list-contained Setext headings, hashes lossless long cwds, and isolates legacy detached vs non-Git receipts', () => {
    // 12. Setext heading inside a Markdown list item must NOT capture following top-level appendix text
    const listHeadingDir = gitRepoFixture();
    writeFileSync(
      join(listHeadingDir, '.osc/handover.md'),
      [
        '# Shift Handover',
        '',
        '## State',
        '',
        'In progress.',
        '',
        '# Appendix',
        '',
        '- Example list item:',
        '  Next Step',
        '  ---',
        '',
        'Top-level appendix paragraph that must survive byte-for-byte.',
        '',
      ].join('\n'),
      'utf8',
    );
    expect(readShiftHandover(listHeadingDir).sections.next_step).toBe('');
    execFileSync(tsx, [cli, 'handover', '--next', 'Ship real next step'], { cwd: listHeadingDir, stdio: 'ignore' });
    const afterListPatch = readFileSync(join(listHeadingDir, '.osc/handover.md'), 'utf8');
    expect(afterListPatch).toContain('- Example list item:\n  Next Step\n  ---\n\nTop-level appendix paragraph that must survive byte-for-byte.\n');
    expect(readShiftHandover(listHeadingDir).sections.next_step).toBe('Ship real next step');

    // 13. Long sibling subdirectories sharing a >120-char prefix must produce distinct check receipt files
    const longCwdDir = gitRepoFixture();
    const sharedPrefix = join('packages', 'a'.repeat(50), 'b'.repeat(50), 'c'.repeat(35));
    const pkgA = join(longCwdDir, sharedPrefix, 'pkg-a');
    const pkgB = join(longCwdDir, sharedPrefix, 'pkg-b');
    mkdirSync(pkgA, { recursive: true });
    mkdirSync(pkgB, { recursive: true });
    const resA = runObservedCheck(longCwdDir, [process.execPath, '-e', 'process.exit(process.cwd().endsWith("pkg-a") ? 1 : 0)'], { cwd: pkgA });
    const resB = runObservedCheck(longCwdDir, [process.execPath, '-e', 'process.exit(process.cwd().endsWith("pkg-a") ? 1 : 0)'], { cwd: pkgB });
    expect(resA.receiptPath).not.toBe(resB.receiptPath);
    const longCwdStatus = JSON.parse(execFileSync(tsx, [cli, 'status', '--json'], { cwd: longCwdDir, encoding: 'utf8' })) as {
      checks: { total: number; passing: number; failing: number };
    };
    expect(longCwdStatus.checks.total).toBe(2);
    expect(longCwdStatus.checks.passing).toBe(1);
    expect(longCwdStatus.checks.failing).toBe(1);

    // 14. Legacy v0.37 non-Git receipt (branch: null, head_sha: null, no branch_identity) is excluded on detached HEAD,
    //     and named-branch receipts are excluded when a notebook is evaluated outside Git
    const legacyDetachedDir = gitRepoFixture();
    const detSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: legacyDetachedDir, encoding: 'utf8' }).trim();
    mkdirSync(join(legacyDetachedDir, '.osc/state/checks'), { recursive: true });
    writeFileSync(
      join(legacyDetachedDir, '.osc/state/checks/legacy-nongit.json'),
      JSON.stringify({
        schema: CHECK_RECEIPT_SCHEMA,
        command: 'legacy-nongit-cmd',
        recorded_at: '2026-12-07T18:00:00.000Z',
        branch: null,
        head_sha: null,
        status: 'pass',
        exit_code: 0,
        working_tree_fingerprint: null,
      }),
      'utf8',
    );
    execFileSync('git', ['checkout', '--detach', detSha], { cwd: legacyDetachedDir, stdio: 'ignore' });
    expect(evaluateCheckReceipts(legacyDetachedDir)).toEqual([]);

    const copiedNonGit = mkdtempSync(join(tmpdir(), 'osc-copied-nongit-'));
    tempRoots.push(copiedNonGit);
    initializeCleanScaffold({ target: copiedNonGit, instructions: 'none', skill: 'none' });
    mkdirSync(join(copiedNonGit, '.osc/state/checks'), { recursive: true });
    writeFileSync(
      join(copiedNonGit, '.osc/state/checks/copied-branch.json'),
      JSON.stringify({
        schema: CHECK_RECEIPT_SCHEMA,
        command: 'from-git-branch',
        recorded_at: '2026-12-07T18:00:00.000Z',
        branch: 'feat/copied',
        head_sha: detSha,
        status: 'pass',
        exit_code: 0,
        working_tree_fingerprint: 'abcdef0123456789',
      }),
      'utf8',
    );
    expect(evaluateCheckReceipts(copiedNonGit)).toEqual([]);
  });

  it('preserves lazy list continuations, single-dash Setext headings, thematic breaks, dot-prefixed dirs, and redacted receipt filenames', () => {
    // 1. Wrapped lazy list paragraph followed by blank line and indented Next Step Setext must NOT overwrite trailing appendix
    const lazyListDir = gitRepoFixture();
    writeFileSync(
      join(lazyListDir, '.osc/handover.md'),
      [
        '# Shift Handover — main',
        '',
        '## State',
        '',
        'In progress.',
        '',
        '# Notes',
        '',
        '- First line of list paragraph',
        'wrapped lazy continuation line',
        '',
        '  Next Step',
        '  ---',
        '',
        'Trailing appendix paragraph that must survive byte-for-byte.',
        '',
      ].join('\n'),
      'utf8',
    );
    expect(readShiftHandover(lazyListDir).sections.next_step).toBe('');
    execFileSync(tsx, [cli, 'handover', '--next', 'Real top-level next step'], { cwd: lazyListDir, stdio: 'ignore' });
    const afterLazy = readFileSync(join(lazyListDir, '.osc/handover.md'), 'utf8');
    expect(afterLazy).toContain('- First line of list paragraph\nwrapped lazy continuation line\n\n  Next Step\n  ---\n\nTrailing appendix paragraph that must survive byte-for-byte.\n');
    expect(readShiftHandover(lazyListDir).sections.next_step).toBe('Real top-level next step');

    // 2. Single-dash Setext underline (`Appendix\n-`) and `- - -` thematic break before `Appendix\n---` preserve Appendix on --state update
    const singleDashDir = gitRepoFixture();
    writeFileSync(
      join(singleDashDir, '.osc/handover.md'),
      [
        '# Shift Handover — main',
        '',
        '## State',
        '',
        'Old state.',
        '',
        'Appendix',
        '-',
        'Keep single-dash appendix body.',
        '',
      ].join('\n'),
      'utf8',
    );
    execFileSync(tsx, [cli, 'handover', '--state', 'Updated state'], { cwd: singleDashDir, stdio: 'ignore' });
    const afterSingleDash = readFileSync(join(singleDashDir, '.osc/handover.md'), 'utf8');
    expect(afterSingleDash).toContain('Appendix\n-\nKeep single-dash appendix body.\n');
    expect(readShiftHandover(singleDashDir).sections.state).toBe('Updated state');

    const thematicDir = gitRepoFixture();
    writeFileSync(
      join(thematicDir, '.osc/handover.md'),
      [
        '# Shift Handover — main',
        '',
        '## State',
        '',
        'Old state.',
        '',
        '- - -',
        'Appendix',
        '---',
        'Keep post-thematic appendix body.',
        '',
      ].join('\n'),
      'utf8',
    );
    execFileSync(tsx, [cli, 'handover', '--state', 'Updated thematic state'], { cwd: thematicDir, stdio: 'ignore' });
    const afterThematic = readFileSync(join(thematicDir, '.osc/handover.md'), 'utf8');
    expect(afterThematic).toContain('Appendix\n---\nKeep post-thematic appendix body.\n');
    expect(readShiftHandover(thematicDir).sections.state).toBe('Updated thematic state');

    // 3. Valid in-repo directories starting with `..` (..fixtures/a, ..fixtures/b) produce distinct receipts from `.` root
    const dotDir = gitRepoFixture();
    const fixA = join(dotDir, '..fixtures', 'a');
    const fixB = join(dotDir, '..fixtures', 'b');
    mkdirSync(fixA, { recursive: true });
    mkdirSync(fixB, { recursive: true });
    const rRoot = runObservedCheck(dotDir, [process.execPath, '-e', 'process.exit(0)'], { cwd: dotDir });
    const rA = runObservedCheck(dotDir, [process.execPath, '-e', 'process.exit(1)'], { cwd: fixA });
    const rB = runObservedCheck(dotDir, [process.execPath, '-e', 'process.exit(0)'], { cwd: fixB });
    expect(new Set([rRoot.receiptPath, rA.receiptPath, rB.receiptPath]).size).toBe(3);

    // 4. Receipt filename uses the redacted display cwd prefix so sensitive segments (e.g. /home/mock-user/) never leak in filename
    const redactedCwdDir = join(dotDir, 'examples', 'home', 'mock-user', 'notes');
    mkdirSync(redactedCwdDir, { recursive: true });
    const rRedacted = runObservedCheck(dotDir, [process.execPath, '-e', 'process.exit(0)'], { cwd: redactedCwdDir });
    expect(rRedacted.receipt.cwd).not.toContain('mock-user');
    expect(rRedacted.receiptPath).not.toContain('mock-user');

    // 5. List-marker fence (`- ~~~`), list-marker heading (`- # Checkpoint`), and 5-space bullet code block (`-     run-check`)
    //    must preserve following top-level Appendix sections byte-for-byte
    const listFenceAppendixDir = gitRepoFixture();
    writeFileSync(
      join(listFenceAppendixDir, '.osc/handover.md'),
      [
        '## State',
        '',
        'Old.',
        '',
        '- ~~~',
        '  first example',
        '  ~~~',
        '',
        '## Appendix',
        '',
        '~~~',
        'keep this example',
        '~~~',
        '',
      ].join('\n'),
      'utf8',
    );
    execFileSync(tsx, [cli, 'handover', '--state', 'Updated'], { cwd: listFenceAppendixDir, stdio: 'ignore' });
    const afterListFence = readFileSync(join(listFenceAppendixDir, '.osc/handover.md'), 'utf8');
    expect(afterListFence).toContain('## Appendix\n\n~~~\nkeep this example\n~~~\n');
    expect(readShiftHandover(listFenceAppendixDir).sections.state).toBe('Updated');

    const listHeadingAppendixDir = gitRepoFixture();
    writeFileSync(
      join(listHeadingAppendixDir, '.osc/handover.md'),
      ['## State', '', '- # Checkpoint', 'Appendix', '---', 'Keep this appendix.', ''].join('\n'),
      'utf8',
    );
    execFileSync(tsx, [cli, 'handover', '--state', 'Updated.'], { cwd: listHeadingAppendixDir, stdio: 'ignore' });
    const afterListHeading = readFileSync(join(listHeadingAppendixDir, '.osc/handover.md'), 'utf8');
    expect(afterListHeading).toContain('Appendix\n---\nKeep this appendix.\n');

    const fiveSpaceBulletDir = gitRepoFixture();
    writeFileSync(
      join(fiveSpaceBulletDir, '.osc/handover.md'),
      ['## State', '', 'Active.', '', '-     run-check', '', '  Next Step', '  ---', '', 'Keep this appendix.', ''].join('\n'),
      'utf8',
    );
    expect(readShiftHandover(fiveSpaceBulletDir).sections.next_step).toBe('');
    execFileSync(tsx, [cli, 'handover', '--next', 'Real next'], { cwd: fiveSpaceBulletDir, stdio: 'ignore' });
    const afterFiveSpace = readFileSync(join(fiveSpaceBulletDir, '.osc/handover.md'), 'utf8');
    expect(afterFiveSpace).toContain('-     run-check\n\n  Next Step\n  ---\n\nKeep this appendix.\n');

    // 6. On POSIX, valid relative directories beginning with `C:` (C:fixtures/a, C:fixtures/b) get distinct receipts from `.`
    if (process.platform !== 'win32') {
      const colonA = join(dotDir, 'C:fixtures', 'a');
      const colonB = join(dotDir, 'C:fixtures', 'b');
      mkdirSync(colonA, { recursive: true });
      mkdirSync(colonB, { recursive: true });
      const rcRoot = runObservedCheck(dotDir, [process.execPath, '-e', 'process.exit(0)'], { cwd: dotDir });
      const rcA = runObservedCheck(dotDir, [process.execPath, '-e', 'process.exit(1)'], { cwd: colonA });
      const rcB = runObservedCheck(dotDir, [process.execPath, '-e', 'process.exit(0)'], { cwd: colonB });
      expect(new Set([rcRoot.receiptPath, rcA.receiptPath, rcB.receiptPath]).size).toBe(3);
    }
  }, 20_000);

  it('ignores Git-tracked check receipts across handoff, status, and MCP (root and subdirectory scaffolds)', () => {
    const dir = gitRepoFixture();
    const headSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
    mkdirSync(join(dir, '.osc/state/checks'), { recursive: true });
    writeFileSync(
      join(dir, '.osc/state/checks/committed-receipt.json'),
      JSON.stringify({
        schema: CHECK_RECEIPT_SCHEMA,
        id: 'committed-receipt',
        recorded_at: '2026-12-10T12:00:00.000Z',
        branch: 'main',
        cwd: '.',
        command: 'echo TRACKED_CMD',
        argv: ['echo', 'TRACKED_CMD'],
        replay_argv: ['echo', 'TRACKED_CMD'],
        exit_code: 1,
        status: 'fail',
        duration_ms: 5,
        head_sha: headSha,
        head_short: headSha.slice(0, 7),
        dirty_at_run: false,
        branch_identity: 'named',
        working_tree_fingerprint: '0000000000000000',
        output_tail: 'tracked output',
      }),
      'utf8',
    );
    execFileSync('git', ['add', '-f', '.osc/state/checks/committed-receipt.json'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'add tracked check receipt fixture'], { cwd: dir, stdio: 'ignore' });

    // Run one genuine untracked local check alongside the Git-tracked receipt
    runObservedCheck(dir, [process.execPath, '-e', 'console.log("LOCAL_OK")']);

    const trackedDiagnostics: string[] = [];
    const evaluated = evaluateCheckReceipts(dir, undefined, { trackedDiagnostics });
    expect(evaluated).toHaveLength(1);
    expect(evaluated[0].command).toContain('LOCAL_OK');
    expect(trackedDiagnostics).toHaveLength(1);
    expect(trackedDiagnostics[0]).toContain('committed-receipt.json');

    const handoff = compileResume(dir);
    expect(handoff.packet).not.toContain('TRACKED_CMD');
    expect(handoff.packet).toContain('ignored 1 Git-tracked check receipt(s)');
    expect(handoff.summary.next_commands.join('\n')).not.toContain('TRACKED_CMD');

    const statusJson = JSON.parse(execFileSync(tsx, [cli, 'status', '--json'], { cwd: dir, encoding: 'utf8' })) as {
      checks: { total: number; passing: number; failing: number; tracked_skipped?: number };
    };
    expect(statusJson.checks.total).toBe(1);
    expect(statusJson.checks.passing).toBe(1);
    expect(statusJson.checks.failing).toBe(0);
    expect(statusJson.checks.tracked_skipped).toBe(1);

    const statusText = execFileSync(tsx, [cli, 'status'], { cwd: dir, encoding: 'utf8' });
    expect(statusText).toContain('1 tracked ignored');

    const mcpHandoff = callMcpTool('get_handoff', {}, { root: dir }) as { packet: string };
    expect(mcpHandoff.packet).not.toContain('TRACKED_CMD');
    const mcpShift = callMcpTool('get_shift', {}, { root: dir }) as { observed_checks: Array<{ command: string }> };
    expect(mcpShift.observed_checks).toHaveLength(1);
    expect(mcpShift.observed_checks[0].command).not.toContain('TRACKED_CMD');
    const mcpStatus = callMcpTool('get_status', {}, { root: dir }) as { checks: { total: number; tracked_skipped?: number } };
    expect(mcpStatus.checks.total).toBe(1);
    expect(mcpStatus.checks.tracked_skipped).toBe(1);

    // Subdirectory scaffold inside a Git repo also ignores Git-tracked receipts
    const subDir = join(dir, 'packages', 'sub');
    mkdirSync(subDir, { recursive: true });
    initializeCleanScaffold({ target: subDir, instructions: 'none', skill: 'none' });
    mkdirSync(join(subDir, '.osc/state/checks'), { recursive: true });
    writeFileSync(
      join(subDir, '.osc/state/checks/sub-tracked.json'),
      JSON.stringify({
        schema: CHECK_RECEIPT_SCHEMA,
        id: 'sub-tracked',
        recorded_at: '2026-12-10T12:05:00.000Z',
        branch: 'main',
        cwd: '.',
        command: 'echo SUB_TRACKED',
        argv: ['echo', 'SUB_TRACKED'],
        replay_argv: ['echo', 'SUB_TRACKED'],
        exit_code: 0,
        status: 'pass',
        duration_ms: 5,
        head_sha: headSha,
        head_short: headSha.slice(0, 7),
        dirty_at_run: false,
        branch_identity: 'named',
        working_tree_fingerprint: '0000000000000000',
        output_tail: '',
      }),
      'utf8',
    );
    execFileSync('git', ['add', '-f', 'packages/sub/.osc/state/checks/sub-tracked.json'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'add tracked subdir check receipt'], { cwd: dir, stdio: 'ignore' });

    const subTracked: string[] = [];
    expect(evaluateCheckReceipts(subDir, undefined, { trackedDiagnostics: subTracked })).toEqual([]);
    expect(subTracked).toHaveLength(1);
  }, 20_000);
});
