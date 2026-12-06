import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { initializeCleanScaffold } from '../src/init.js';
import { callMcpTool } from '../src/mcp-tools.js';
import { compileResume } from '../src/resume.js';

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
    const branchOut = execFileSync(tsx, [
      cli, 'note',
      '--state', 'Implemented token rotation',
      '--dead-end', 'In-memory mutex deadlocked on retry',
      '--next', 'Add expiry edge-case test',
    ], { cwd: dir, encoding: 'utf8' });
    expect(branchOut).toContain('Updated shift handover: .osc/shifts/feat-auth-refresh.md');
    expect(existsSync(join(dir, '.osc/shifts/feat-auth-refresh.md'))).toBe(true);
    // Main's handover.md stayed completely untouched — zero PR merge conflict!
    expect(readFileSync(join(dir, '.osc/handover.md'), 'utf8')).toContain('Main baseline ready');

    const resumed = compileResume(dir);
    expect(resumed.summary.shift_handover?.path).toBe('.osc/shifts/feat-auth-refresh.md');
    expect(resumed.summary.shift_handover?.is_branch_scoped).toBe(true);
    expect(resumed.summary.shift_handover?.sections.state).toBe('Implemented token rotation');
    expect(resumed.summary.shift_handover?.sections.dead_ends).toContain('In-memory mutex deadlocked on retry');
    expect(resumed.packet).toContain('## Shift handover (.osc/shifts/feat-auth-refresh.md)');
    expect(resumed.packet).toContain('Add expiry edge-case test');
    expect(resumed.summary.next_bounded_action).toBe('Add expiry edge-case test');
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
  });
});
