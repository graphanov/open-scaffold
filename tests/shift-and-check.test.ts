import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { initializeCleanScaffold } from '../src/init.js';
import { callMcpTool } from '../src/mcp-tools.js';
import { compileResume } from '../src/resume.js';
import { evaluateCheckReceipts, sanitizeBranchSlug, writeShiftHandover } from '../src/shift.js';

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
      stale_reason: null,
    });
    expect(freshHandoff.packet).toContain('[PASS | FRESH]');

    // Single-character edit in tracked file immediately marks receipt STALE
    writeFileSync(join(dir, 'app.txt'), 'v2\n', 'utf8');
    const staleHandoff = compileResume(dir);
    expect(staleHandoff.summary.observed_checks?.[0]).toMatchObject({
      status: 'pass',
      freshness: 'stale',
      stale_reason: 'working tree modified after check',
    });
    expect(staleHandoff.packet).toContain('[PASS | STALE');
    expect(staleHandoff.summary.next_bounded_action).toContain('Re-run stale verification check');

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
    expect(afterEdit[0]?.stale_reason).toBe('working tree modified after check');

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
    expect(resumed.packet).toContain('in packages/pkg-a');
    expect(resumed.packet).toContain('in packages/pkg-b');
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
  });

  it('marks checks STALE when source files mutate mid-run and prioritizes shift handovers over backlog-only plans', () => {
    const dir = gitRepoFixture();
    // Create a backlog plan while no active plan exists.
    execFileSync(tsx, [cli, 'plan', 'new', '010-future-backlog', '--stage', 'backlog'], { cwd: dir, encoding: 'utf8' });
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

    // Stale check rerun must also take precedence over backlog-only promotion.
    const afterMutate = compileResume(dir);
    expect(afterMutate.summary.next_bounded_action).toContain('Re-run stale verification check');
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
});
