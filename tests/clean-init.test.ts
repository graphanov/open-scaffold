import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { initializeCleanScaffold, previewCleanInit } from '../src/init.js';
import { callMcpTool } from '../src/mcp-tools.js';
import { packageVersion } from '../src/version.js';

const repoRoot = resolve(import.meta.dirname, '..');
const tsx = join(repoRoot, 'node_modules/.bin/tsx');
const cli = join(repoRoot, 'src/cli.ts');

const tempRoots: string[] = [];
function tempDir(prefix = 'osc-clean-init-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function listFiles(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) visit(full);
      else out.push(relative(root, full).replace(/\\/g, '/'));
    }
  };
  visit(root);
  return out.sort();
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('clean 0.36.0 osc init (#325)', () => {
  it('creates only 3 files inside .osc/ by default with zero root clutter', () => {
    const target = tempDir();
    const res = spawnSync(tsx, [cli, 'init', '--target', target, '--non-interactive'], { encoding: 'utf8' });

    expect(res.status, res.stderr).toBe(0);
    expect(listFiles(target)).toEqual([
      '.osc/.gitignore',
      '.osc/context.md',
      '.osc/handover.md',
    ]);
    expect(existsSync(join(target, '.devcontainer'))).toBe(false);
    expect(existsSync(join(target, 'AGENTS.md'))).toBe(false);
    expect(existsSync(join(target, 'CLAUDE.md'))).toBe(false);
    expect(existsSync(join(target, 'verify.sh'))).toBe(false);
    expect(existsSync(join(target, 'docs'))).toBe(false);

    // osc verify and MCP get_status must report healthy immediately on a clean 3-file .osc/ notebook.
    const verifyRes = spawnSync(tsx, [cli, 'verify'], { cwd: target, encoding: 'utf8' });
    expect(verifyRes.status, verifyRes.stderr).toBe(0);
    const mcpStatus = callMcpTool('get_status', {}, { root: target, allowWrite: false }) as {
      verify: { ok: boolean; failures: unknown[] };
    };
    expect(mcpStatus.verify.ok).toBe(true);
    expect(mcpStatus.verify.failures).toEqual([]);
  });

  it('appends a delimited managed block without clobbering existing rules and is idempotent', () => {
    const target = tempDir();
    const existingAgents = '# Team Rules\n\n- Never merge without review.\n';
    writeFileSync(join(target, 'AGENTS.md'), existingAgents, 'utf8');

    const first = initializeCleanScaffold({ target, instructions: 'agents', skill: 'none' });
    expect(first.actions.find((a) => a.path === 'AGENTS.md')?.action).toBe('append-block');
    const afterFirst = readFileSync(join(target, 'AGENTS.md'), 'utf8');
    expect(afterFirst).toContain('# Team Rules');
    expect(afterFirst).toContain('- Never merge without review.');
    expect(afterFirst).toContain('<!-- open-scaffold:start -->');
    expect(afterFirst).toContain(`npx open-scaffold@${packageVersion()}`);
    expect(afterFirst).not.toContain('@latest');
    expect(afterFirst).not.toContain('github.com');

    // User edits .osc/context.md and AGENTS.md outside the managed block.
    writeFileSync(join(target, '.osc/context.md'), '# Project Context\n\nCustom enterprise notes.\n', 'utf8');
    writeFileSync(join(target, 'AGENTS.md'), `${afterFirst}\n## Footer\n\nKeep me.\n`, 'utf8');

    const second = initializeCleanScaffold({ target, instructions: 'agents', skill: 'none' });
    expect(second.actions.find((a) => a.path === '.osc/context.md')?.action).toBe('keep-existing');
    expect(second.actions.find((a) => a.path === 'AGENTS.md')?.action).toBe('update-block');
    const afterSecond = readFileSync(join(target, 'AGENTS.md'), 'utf8');
    expect(readFileSync(join(target, '.osc/context.md'), 'utf8')).toContain('Custom enterprise notes.');
    expect(afterSecond).toContain('## Footer\n\nKeep me.');
    expect(afterSecond.match(/<!-- open-scaffold:start -->/g)).toHaveLength(1);
    expect(existsSync(join(target, 'CLAUDE.md'))).toBe(false);
  });

  it('supports dry-run preview without touching disk and installs skill to repo or custom user dir', () => {
    const target = tempDir();
    const customSkillDir = tempDir('osc-skill-dir-');

    const dry = previewCleanInit({ target, instructions: 'claude', skill: 'user', skillDir: customSkillDir, dryRun: true });
    expect(dry.summary).toContain('Dry-run:');
    expect(listFiles(target)).toEqual([]);
    expect(listFiles(customSkillDir)).toEqual([]);

    const res = spawnSync(tsx, [
      cli, 'init', '--target', target, '--instructions', 'claude', '--skill', 'user', '--skill-dir', customSkillDir, '--non-interactive',
    ], { encoding: 'utf8' });
    expect(res.status, res.stderr).toBe(0);
    expect(existsSync(join(target, 'CLAUDE.md'))).toBe(true);
    expect(existsSync(join(target, 'AGENTS.md'))).toBe(false);
    expect(existsSync(join(customSkillDir, 'open-scaffold', 'SKILL.md'))).toBe(true);
    const bundledSkill = readFileSync(join(repoRoot, 'SKILL.md'), 'utf8');
    expect(readFileSync(join(customSkillDir, 'open-scaffold', 'SKILL.md'), 'utf8')).toBe(bundledSkill);
    expect(readFileSync(join(customSkillDir, 'open-scaffold', 'SKILL.md'), 'utf8')).toContain('name: oscd');

    const repoSkill = initializeCleanScaffold({ target, instructions: 'none', skill: 'repo' });
    expect(repoSkill.actions.some((a) => a.path === '.agents/skills/open-scaffold/SKILL.md')).toBe(true);
    expect(readFileSync(join(target, '.agents/skills/open-scaffold/SKILL.md'), 'utf8')).toBe(bundledSkill);
  });

  it('supports opt-in Gear 2 plans and close on a clean 3-file .osc/ repo without root MISSION.md', () => {
    const target = tempDir();
    initializeCleanScaffold({ target, instructions: 'none', skill: 'none' });

    const created = execFileSync(tsx, [cli, 'plan', 'new', '001-multi-shift', '--stage', 'active'], { cwd: target, encoding: 'utf8' });
    expect(created).toContain('.osc/plans/active/001-multi-shift.md');
    expect(existsSync(join(target, '.osc/plans/active/001-multi-shift.md'))).toBe(true);

    const closed = execFileSync(tsx, [cli, 'close', '001-multi-shift', '--message', 'shipped cleanly'], { cwd: target, encoding: 'utf8' });
    expect(closed).toContain('Closed: 001-multi-shift');
    expect(existsSync(join(target, '.osc/plans/done/001-multi-shift.md'))).toBe(true);
    expect(existsSync(join(target, 'MISSION.md'))).toBe(false);
    expect(readFileSync(join(target, '.osc/CHANGELOG.md'), 'utf8')).toContain('closed 001-multi-shift — shipped cleanly');
  });

  it('honors --dry-run on legacy --tier init without writing or overwriting files and rejects mixed clean/legacy flags', () => {
    const emptyTarget = tempDir('osc-legacy-dry-empty-');
    const dryRes = spawnSync(tsx, [cli, 'init', '--tier', 'min', '--target', emptyTarget, '--dry-run'], { encoding: 'utf8' });
    expect(dryRes.status, dryRes.stderr).toBe(0);
    expect(dryRes.stdout).toContain('Dry-run: legacy min Open Scaffold init');
    expect(listFiles(emptyTarget)).toEqual([]);

    const existingTarget = tempDir('osc-legacy-dry-existing-');
    writeFileSync(join(existingTarget, 'MISSION.md'), '# Original Mission\n', 'utf8');
    const forceDry = spawnSync(tsx, [cli, 'init', '--tier=min', '--target', existingTarget, '--force', '--dry-run'], { encoding: 'utf8' });
    expect(forceDry.status, forceDry.stderr).toBe(0);
    expect(forceDry.stdout).toContain('[overwrite] MISSION.md');
    expect(readFileSync(join(existingTarget, 'MISSION.md'), 'utf8')).toBe('# Original Mission\n');
    expect(existsSync(join(existingTarget, '.osc'))).toBe(false);

    const mixed = spawnSync(tsx, [cli, 'init', '--tier', 'min', '--target', emptyTarget, '--instructions', 'agents'], { encoding: 'utf8' });
    expect(mixed.status).toBe(2);
    expect(mixed.stderr).toContain('cannot be combined');
  });
});
