import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { initializeCleanScaffold, previewCleanInit } from '../src/init.js';
import { callMcpTool } from '../src/mcp-tools.js';
import { writeFileNoFollow } from '../src/path-safety.js';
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

describe('clean v0.40.0 osc init', () => {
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
    expect(existsSync(join(target, 'MISSION.md'))).toBe(false);
    expect(existsSync(join(target, 'docs'))).toBe(false);

    // osc status and MCP get_status must report healthy immediately on a clean 3-file .osc/ notebook.
    const statusRes = spawnSync(tsx, [cli, 'status', '--json'], { cwd: target, encoding: 'utf8' });
    expect(statusRes.status, statusRes.stderr).toBe(0);
    const cliStatus = JSON.parse(statusRes.stdout) as { initialized: boolean; context: { present: boolean }; shift_handover: { present: boolean } };
    expect(cliStatus.initialized).toBe(true);
    expect(cliStatus.context.present).toBe(true);
    expect(cliStatus.shift_handover.present).toBe(true);

    const mcpStatus = callMcpTool('get_status', {}, { root: target }) as {
      initialized: boolean;
      context: { present: boolean };
      shift_handover: { present: boolean };
    };
    expect(mcpStatus.initialized).toBe(true);
    expect(mcpStatus.context.present).toBe(true);
    expect(mcpStatus.shift_handover.present).toBe(true);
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
    expect(afterFirst).not.toContain('osc plan');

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
    expect(repoSkill.actions.some((a) => a.path === '.agents/skills/open-scaffold/SKILL.md' && a.action === 'create')).toBe(true);
    expect(readFileSync(join(target, '.agents/skills/open-scaffold/SKILL.md'), 'utf8')).toBe(bundledSkill);

    // Re-running preview on an existing skill accurately reports `overwrite` (not `update-block`)
    const secondPreview = previewCleanInit({ target, instructions: 'none', skill: 'repo', dryRun: true });
    expect(secondPreview.actions.find((a) => a.path === '.agents/skills/open-scaffold/SKILL.md')?.action).toBe('overwrite');

    // Symlinked ancestor directory above custom --skill-dir is refused before writing
    const symlinkHost = tempDir('osc-skill-symlink-host-');
    const realTargetDir = join(symlinkHost, 'real-dir');
    mkdirSync(realTargetDir, { recursive: true });
    const linkDir = join(symlinkHost, 'linked-ancestor');
    symlinkSync(realTargetDir, linkDir, 'dir');
    const nestedUnderLink = join(linkDir, 'existing-child');
    mkdirSync(nestedUnderLink, { recursive: true });
    expect(() => initializeCleanScaffold({ target, instructions: 'none', skill: 'user', skillDir: nestedUnderLink })).toThrow(/symlinked path/i);
  });

  it('retires legacy --tier flags and retired Gear 2 commands with a clear open-scaffold@0.37.0 migration note', () => {
    const target = tempDir();
    const tierRes = spawnSync(tsx, [cli, 'init', '--tier', 'min', '--target', target], { encoding: 'utf8' });
    expect(tierRes.status).toBe(2);
    expect(tierRes.stderr).toContain('retired in v0.40.0');
    expect(tierRes.stderr).toContain('open-scaffold@0.37.0');
    expect(listFiles(target)).toEqual([]);

    for (const cmd of ['plan', 'amend', 'close', 'evidence', 'verify', 'first-run', 'trace', 'compare', 'evolve', 'cockpit']) {
      const retiredRes = spawnSync(tsx, [cli, cmd], { cwd: target, encoding: 'utf8' });
      expect(retiredRes.status, cmd).toBe(2);
      expect(retiredRes.stderr, cmd).toContain(`osc ${cmd} was retired in v0.40.0`);
      expect(retiredRes.stderr, cmd).toContain('open-scaffold@0.37.0');
    }
  });

  it('refuses to modify instruction files with orphan, reversed, or duplicate Open Scaffold markers', () => {
    const cases: Array<[string, string]> = [
      ['orphan-start', '# Team Rules\n\n<!-- open-scaffold:start -->\n\n- Keep this critical rule.\n'],
      ['orphan-end', '# Team Rules\n\n- Keep this critical rule.\n<!-- open-scaffold:end -->\n'],
      ['reversed', '# Team Rules\n\n<!-- open-scaffold:end -->\n- Keep rule.\n<!-- open-scaffold:start -->\n'],
      ['duplicate-start', '<!-- open-scaffold:start -->\nA\n<!-- open-scaffold:start -->\nB\n<!-- open-scaffold:end -->\n'],
    ];
    for (const [label, initial] of cases) {
      const target = tempDir(`osc-init-markers-${label}-`);
      writeFileSync(join(target, 'AGENTS.md'), initial, 'utf8');
      const dryRes = spawnSync(tsx, [cli, 'init', '--target', target, '--instructions', 'agents', '--non-interactive', '--dry-run'], { encoding: 'utf8' });
      expect(dryRes.status, `${label} dry-run`).toBe(1);
      expect(dryRes.stderr, `${label} dry-run`).toMatch(/malformed or ambiguous Open Scaffold markers/i);

      const writeRes = spawnSync(tsx, [cli, 'init', '--target', target, '--instructions', 'agents', '--non-interactive'], { encoding: 'utf8' });
      expect(writeRes.status, `${label} write`).toBe(1);
      expect(writeRes.stderr, `${label} write`).toMatch(/malformed or ambiguous Open Scaffold markers/i);
      expect(readFileSync(join(target, 'AGENTS.md'), 'utf8'), `${label} preserved`).toBe(initial);
    }

    // Documenting markers inside inline code, fenced code blocks, or 4-space indented code does NOT trigger update-block or delete team rules
    const docTarget = tempDir('osc-init-doc-markers-');
    const docAgents = [
      '# Team Rules',
      '',
      '- Documented inline: `<!-- open-scaffold:start -->` and `<!-- open-scaffold:end -->`.',
      '- Critical team rule: never drop production tables.',
      '',
      '```html',
      '<!-- open-scaffold:start -->',
      'example only',
      '<!-- open-scaffold:end -->',
      '```',
      '',
      '    <!-- open-scaffold:start -->',
      '    <!-- open-scaffold:end -->',
      '',
      '- ```html',
      '  <!-- open-scaffold:start -->',
      '  list-marker-line fence example',
      '  <!-- open-scaffold:end -->',
      '  ```',
      '',
      '- Indented list fence:',
      '  ```html',
      '  <!-- open-scaffold:start -->',
      '  nested list fence example',
      '  <!-- open-scaffold:end -->',
      '  ```',
      '',
    ].join('\n');
    writeFileSync(join(docTarget, 'AGENTS.md'), docAgents, 'utf8');
    const docPreview = previewCleanInit({ target: docTarget, instructions: 'agents', skill: 'none', dryRun: true });
    expect(docPreview.actions.find((a) => a.path === 'AGENTS.md')?.action).toBe('append-block');
    const docInit = initializeCleanScaffold({ target: docTarget, instructions: 'agents', skill: 'none' });
    expect(docInit.actions.find((a) => a.path === 'AGENTS.md')?.action).toBe('append-block');
    const afterDocInit = readFileSync(join(docTarget, 'AGENTS.md'), 'utf8');
    expect(afterDocInit).toContain(docAgents);
    expect(afterDocInit).toContain('Critical team rule: never drop production tables.');
    // Second init updates only the appended standalone managed block while keeping all documentation intact
    const secondDocInit = initializeCleanScaffold({ target: docTarget, instructions: 'agents', skill: 'none' });
    expect(secondDocInit.actions.find((a) => a.path === 'AGENTS.md')?.action).toBe('update-block');
    expect(readFileSync(join(docTarget, 'AGENTS.md'), 'utf8')).toContain(docAgents);

    // CommonMark container edge cases:
    // (a) 4-space-indented backticks do NOT close a top-level fence
    // (b) indented blockquote inside a list does NOT clear list context before later list paragraphs
    // (c) unclosed fence inside a list item terminates on dedent so reruns update (not duplicate) the real managed block
    const edgeTarget = tempDir('osc-init-cm-edge-');
    const edgeAgents = [
      '# Team Rules',
      '',
      '```markdown',
      '    ```',
      '<!-- open-scaffold:start -->',
      'still inside top-level fence',
      '<!-- open-scaffold:end -->',
      '```',
      '',
      '- List item with blockquote:',
      '  > Quoted note inside list.',
      '',
      '  <!-- open-scaffold:start -->',
      '  example inside list paragraph',
      '  <!-- open-scaffold:end -->',
      '',
      '- List item with unclosed fence:',
      '  ```html',
      '  unclosed inside list item',
      '',
      'Back at top level.',
      '',
    ].join('\n');
    writeFileSync(join(edgeTarget, 'AGENTS.md'), edgeAgents, 'utf8');
    const r1 = initializeCleanScaffold({ target: edgeTarget, instructions: 'agents', skill: 'none' });
    expect(r1.actions.find((a) => a.path === 'AGENTS.md')?.action).toBe('append-block');
    const r2 = initializeCleanScaffold({ target: edgeTarget, instructions: 'agents', skill: 'none' });
    expect(r2.actions.find((a) => a.path === 'AGENTS.md')?.action).toBe('update-block');
    const r3 = initializeCleanScaffold({ target: edgeTarget, instructions: 'agents', skill: 'none' });
    expect(r3.actions.find((a) => a.path === 'AGENTS.md')?.action).toBe('update-block');
    const finalEdge = readFileSync(join(edgeTarget, 'AGENTS.md'), 'utf8');
    expect(finalEdge).toContain(edgeAgents);
    // Exactly 1 real managed start marker at column 0 outside the two example blocks
    const topLevelStarts = finalEdge.split('\n').filter((l) => l === '<!-- open-scaffold:start -->');
    expect(topLevelStarts).toHaveLength(2); // 1 inside top-level fence + 1 real managed block (never duplicated)

    // (d) 5+ spaces after bullet starts an indented code block inside list (list indent = 2, NOT 6),
    //     so 2-space-indented example markers in the next paragraph remain inside the list and are preserved
    const fiveSpaceTarget = tempDir('osc-init-five-space-');
    const fiveSpaceAgents = [
      '# Team Rules',
      '',
      '-     run-check',
      '',
      '  <!-- open-scaffold:start -->',
      '  KEEP',
      '  <!-- open-scaffold:end -->',
      '',
    ].join('\n');
    writeFileSync(join(fiveSpaceTarget, 'AGENTS.md'), fiveSpaceAgents, 'utf8');
    const fiveRes = initializeCleanScaffold({ target: fiveSpaceTarget, instructions: 'agents', skill: 'none' });
    expect(fiveRes.actions.find((a) => a.path === 'AGENTS.md')?.action).toBe('append-block');
    expect(readFileSync(join(fiveSpaceTarget, 'AGENTS.md'), 'utf8')).toContain(fiveSpaceAgents);
  });

  it('refuses symlinked destinations during dry-run, init writes, and direct O_NOFOLLOW writes', () => {
    const outside = tempDir('osc-init-outside-');
    const danglingTarget = join(outside, 'never-created.md');
    const existingTarget = join(outside, 'keep-me.md');
    writeFileSync(existingTarget, 'original outside content\n', 'utf8');

    // Dangling symlink at AGENTS.md is refused in both dry-run and write modes
    const target = tempDir('osc-init-dangling-');
    symlinkSync(danglingTarget, join(target, 'AGENTS.md'));
    expect(() => previewCleanInit({ target, instructions: 'agents', skill: 'none', dryRun: true })).toThrow(/symlinked path/i);
    expect(() => initializeCleanScaffold({ target, instructions: 'agents', skill: 'none' })).toThrow(/symlinked path/i);
    expect(existsSync(danglingTarget)).toBe(false);

    // Symlinked SKILL.md under custom --skill-dir is refused without modifying outside target
    const cleanTarget = tempDir('osc-init-skill-leaf-');
    const skillRoot = tempDir('osc-init-skill-root-');
    mkdirSync(join(skillRoot, 'open-scaffold'), { recursive: true });
    symlinkSync(existingTarget, join(skillRoot, 'open-scaffold', 'SKILL.md'));
    expect(() => initializeCleanScaffold({ target: cleanTarget, instructions: 'none', skill: 'user', skillDir: skillRoot })).toThrow(/symlinked path/i);
    expect(readFileSync(existingTarget, 'utf8')).toBe('original outside content\n');

    // Direct O_NOFOLLOW helper refuses writing through an existing symlink on POSIX
    if (process.platform !== 'win32') {
      const linkPath = join(cleanTarget, 'direct-link.md');
      symlinkSync(existingTarget, linkPath);
      expect(() => writeFileNoFollow(linkPath, 'overwritten', 'test file', 'direct-link.md')).toThrow(/must not be a symlink/i);
      expect(readFileSync(existingTarget, 'utf8')).toBe('original outside content\n');
    }
  });
});
