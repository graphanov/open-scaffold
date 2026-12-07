import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { initializeCleanScaffold } from '../src/init.js';
import { compileResume, getWorkspaceStatus } from '../src/resume.js';
import { runObservedCheck, writeShiftHandover } from '../src/shift.js';

const repoRoot = resolve(import.meta.dirname, '..');
const tsx = join(repoRoot, 'node_modules/.bin/tsx');
const cli = join(repoRoot, 'src/cli.ts');

const tempDirs: string[] = [];

function createTempDir(prefix = 'osc-resume-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createGitNotebook(branch = 'main'): string {
  const dir = createTempDir('osc-resume-git-');
  execFileSync('git', ['init', '-b', branch], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'dev@example.test'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Dev User'], { cwd: dir, stdio: 'ignore' });
  writeFileSync(join(dir, 'src.js'), 'export const ok = true;\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'initial'], { cwd: dir, stdio: 'ignore' });
  initializeCleanScaffold({ target: dir, instructions: 'none', skill: 'none' });
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('Gear 1 osc handoff / osc resume packet compiler (v0.40.0)', () => {
  it('guides uninitialized directories to run osc init', () => {
    const dir = createTempDir();
    const result = compileResume(dir);
    expect(result.summary.initialized).toBe(false);
    expect(result.summary.status).toBe('not initialized');
    expect(result.summary.next_commands).toEqual(['osc init']);
    expect(result.packet).toContain('Run osc init');
  });

  it('compiles .osc/context.md constraints, branch shift recency, and honest skip-rerun check guidance', () => {
    const dir = createGitNotebook('feat/payments-retry');
    writeFileSync(
      join(dir, '.osc', 'context.md'),
      '# Project Context\n\nPayments ledger service.\n\n## Constraints\n\n- Never log raw card numbers.\n- Dual-control required above $25k.\n',
      'utf8',
    );
    writeShiftHandover(dir, { state: 'Starting retry middleware work', nextStep: 'Run tests' });
    runObservedCheck(dir, [process.execPath, '-e', 'process.exit(0)']);
    writeShiftHandover(dir, {
      state: 'Added retry jitter middleware.',
      decisions: ['D1', 'D2', 'D3', 'D4', 'D5', 'D6'],
      deadEnds: ['E1', 'E2', 'E3', 'E4', 'E5'],
      verified: ['Manual smoke check passed'],
      nextStep: 'Add timeout edge-case test',
    });

    const result = compileResume(dir);
    expect(result.summary.schema).toBe('open-scaffold.handoff.v2');
    expect(result.summary.initialized).toBe(true);
    expect(result.summary.context).toEqual({ present: true, path: '.osc/context.md' });
    expect(result.summary.next_bounded_action).toBe('Add timeout edge-case test');
    expect(result.packet).toContain('Never log raw card numbers.');
    expect(result.packet).toContain('Dual-control required above $25k.');
    // Last 4 decisions and dead ends with older-entry counts
    expect(result.packet).toContain('- D6');
    expect(result.packet).toContain('(+2 older in .osc/shifts/');
    expect(result.packet).toContain('- E5');
    expect(result.packet).toContain('(+1 older in .osc/shifts/');
    expect(result.packet).toContain('Verified (recorded history; authorship unverified):');
    // Honest skip-rerun guidance for handover-only edits
    expect(result.packet).toContain('differs only at handover path');
    expect(result.packet).toContain('Rerun guidance: passing checks marked "differs only at handover path" can be skipped');
    expect(result.packet).toContain('Scope: same local checkout only; Git-visible hashing excludes gitignored files');

    // Code edit immediately flips receipt to changed and puts replay check first in next_commands
    writeFileSync(join(dir, 'src.js'), 'export const ok = false;\n', 'utf8');
    const afterCodeEdit = compileResume(dir);
    expect(afterCodeEdit.summary.observed_checks[0]?.snapshot_status).toBe('changed');
    expect(afterCodeEdit.summary.next_commands[0]).toContain('osc check --');
  });

  it('falls back read-only to root MISSION.md when .osc/context.md is absent', () => {
    const dir = createTempDir();
    mkdirSync(join(dir, '.osc'), { recursive: true });
    writeFileSync(join(dir, 'MISSION.md'), '# Mission\n\nKeep payment ledgers immutable.\n', 'utf8');
    writeShiftHandover(dir, { state: 'Migrating from 0.37.0', nextStep: 'Review handover' });

    const result = compileResume(dir);
    expect(result.summary.context).toEqual({ present: true, path: 'MISSION.md' });
    expect(result.packet).toContain('Keep payment ledgers immutable.');
  });

  it('enforces 600-char compact budget while preserving readable Next Step and file paths', () => {
    const dir = createGitNotebook('feat/long-branch-name-for-compact-budget');
    writeFileSync(
      join(dir, '.osc', 'context.md'),
      `# Project Context\n\n## Constraints\n\n${'- Constraint line with important details.\n'.repeat(30)}`,
      'utf8',
    );
    writeShiftHandover(dir, {
      state: 'Very long state '.repeat(25),
      decisions: ['Long decision '.repeat(15), 'Second decision '.repeat(15)],
      nextStep: 'Finish the retry timeout test in test/retry.test.mjs before opening the PR.',
    });

    for (const budget of [600, 601]) {
      const result = compileResume(dir, { maxChars: budget });
      expect(result.packet.length, `budget ${budget}`).toBeLessThanOrEqual(budget);
      expect(result.packet).toContain('.osc/shifts/');
      expect(result.packet).toContain('.osc/context.md');
      expect(result.packet).toContain(`Omitted under ${budget}-char budget:`);
    }
  });

  it('includes passive ambient capture session history when present and flags unavailable requests cleanly', () => {
    const dir = createGitNotebook();
    mkdirSync(join(dir, '.osc', 'state', 'ambient'), { recursive: true });
    writeFileSync(
      join(dir, '.osc', 'state', 'ambient', 'sess-audit-1.json'),
      JSON.stringify({
        schema: 'osc.ambient-work-record.v1',
        runId: 'sess-audit-1',
        source: 'transcript-extraction',
        state: 'observed',
        runtime: { adapter: 'codex-rollout', spawned: false, status: 'observed', failureCode: null, markerState: null, tokenTotal: 12000 },
        observed: {
          assistant_turns: 3,
          user_events: 1,
          started_at: '2026-12-07T16:00:00.000Z',
          ended_at: '2026-12-07T16:02:00.000Z',
          usage: { input_tokens: 10000, output_tokens: 2000, cache_creation_input_tokens: null, cache_read_input_tokens: 0, total_tokens: 12000 },
          tool_calls: { apply_patch: 1, exec_command: 2 },
          files_touched: ['src/ledger.mjs'],
          final_message_digest: 'a'.repeat(64),
          final_message_claim_words: [],
          notes: [],
        },
      }),
      'utf8',
    );

    const included = compileResume(dir, { ambientSession: 'sess-audit-1' });
    expect(included.summary.ambient_capture.status).toBe('included');
    expect(included.packet).toContain('## Session history (ambient capture)');
    expect(included.packet).toContain('apply_patch=1, exec_command=2');
    expect(included.packet).toContain('does not record rationale or grant approval');

    const missing = compileResume(dir, { ambientSession: 'nonexistent-session' });
    expect(missing.summary.ambient_capture.status).toBe('requested-unavailable');
    expect(missing.packet).toContain('Requested ambient session unavailable.');

    const status = getWorkspaceStatus(dir);
    expect(status.ambient_captures.count).toBe(1);
  });

  it('computes osc status check totals across all same-branch receipts even when more than 6 exist', () => {
    const dir = createGitNotebook('feat/many-checks');
    writeShiftHandover(dir, { state: 'Running checks', nextStep: 'Review status' });
    // Oldest check fails; 6 newer distinct checks pass -> status must report total=7, failing=1, latest.length=4
    runObservedCheck(dir, [process.execPath, '-e', 'process.exit(1)'], { now: new Date('2026-12-07T10:00:00.000Z') });
    for (let i = 1; i <= 6; i += 1) {
      runObservedCheck(dir, [process.execPath, '-e', `console.log("ok-${i}")`], {
        now: new Date(`2026-12-07T10:0${i}:00.000Z`),
      });
    }
    const status = getWorkspaceStatus(dir);
    expect(status.checks.total).toBe(7);
    expect(status.checks.passing).toBe(6);
    expect(status.checks.failing).toBe(1);
    expect(status.checks.latest).toHaveLength(4);
  });

  it('rejects retired --plan flag on CLI osc handoff and osc resume with migration note', () => {
    const dir = createGitNotebook();
    for (const cmd of ['handoff', 'resume']) {
      const res = spawnSync(tsx, [cli, cmd, '--plan', '001-old'], { cwd: dir, encoding: 'utf8' });
      expect(res.status, cmd).toBe(2);
      expect(res.stderr, cmd).toContain('retired in v0.40.0');
      expect(res.stderr, cmd).toContain('open-scaffold@0.37.0');
    }
  });
});
