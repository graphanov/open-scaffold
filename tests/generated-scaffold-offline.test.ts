import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { initializeCleanScaffold } from '../src/init.js';
import { packageVersion } from '../src/version.js';

const RESERVED_HOSTNAME =
  /^(?:localhost|127\.0\.0\.1|example\.(?:com|org|net)|(?:[a-z0-9-]+\.)+(?:invalid|example|test))$/i;

function unexpectedUrlAuthorities(content: string): string[] {
  const authorities = content.match(/https?:\/\/[^\s/?#<>"'`]*/gi) ?? [];
  return authorities.filter((authority) => {
    try {
      const { hostname } = new URL(authority.replace(/\)+$/, ''));
      return !RESERVED_HOSTNAME.test(hostname);
    } catch {
      return true;
    }
  });
}

const PINNED_VERSION = packageVersion();

function unpinnedOpenScaffoldRefs(content: string): string[] {
  const found: Array<{ index: number; text: string }> = [];
  const pinned = (spec: string) => spec === PINNED_VERSION;
  const trim = (spec: string) => spec.replace(/[.,;:]+$/, '');
  const add = (match: RegExpMatchArray) => found.push({ index: match.index ?? 0, text: match[0] });

  for (const match of content.matchAll(/(--package=)?open-scaffold@([^\s`"')]+)/gi)) {
    if (match[1] || pinned(trim(match[2]))) continue;
    add(match);
  }
  for (const match of content.matchAll(/--package=(["']?)open-scaffold(?:@([^\s"'`)]+))?\1/gi)) {
    if (match[2] !== undefined && pinned(trim(match[2]))) continue;
    add(match);
  }
  const bare =
    /\b(?:npx(?:\s+-{1,2}[^\s]*)*\s+open-scaffold(?!@)|npm\s+(?:i|install)(?:\s+-{1,2}[^\s]*)*\s+open-scaffold(?!@)|npm\s+exec(?:\s+-{1,2}[^\s]*)*\s+open-scaffold(?!@))/gi;
  for (const match of content.matchAll(bare)) add(match);

  return found.sort((a, b) => a.index - b.index).map((entry) => entry.text);
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

describe('generated scaffold is offline-clean', () => {
  it('checks whole hostnames and flags incomplete URLs', () => {
    const examples = [
      '[guide](https://EXAMPLE.org)',
      'http://localhost:8080/status',
      'https://hooks.invalid/path',
      'http://localhost-backup/status',
      'http://',
    ];
    expect(unexpectedUrlAuthorities(examples.join('\n'))).toEqual(['http://localhost-backup', 'http://']);
  });

  it('accepts exact pinned version and rejects ranges, tags, or unpinned fetches', () => {
    const allowed = [
      `npx open-scaffold@${PINNED_VERSION} handoff`,
      `npx --package=open-scaffold@${PINNED_VERSION} -- osc`,
      `npm exec -- open-scaffold@${PINNED_VERSION} handoff`,
    ];
    for (const line of allowed) expect(unpinnedOpenScaffoldRefs(line), line).toEqual([]);
    expect(
      unpinnedOpenScaffoldRefs(
        [
          'npx open-scaffold@0',
          'npx open-scaffold@0.40.x',
          'npx open-scaffold@^0.40.0',
          'npx open-scaffold@latest',
          'npx --yes open-scaffold',
          'npm install -g open-scaffold',
          'npx --package=open-scaffold -- osc',
          'npm exec -- open-scaffold',
        ].join('\n'),
      ),
    ).toHaveLength(8);
  });

  it.each(['agents', 'claude', 'none'] as const)(
    'clean v0.40.0 init (%s) emits offline-clean files with --skill repo and --skill user',
    (instructions) => {
      const target = mkdtempSync(join(tmpdir(), `osc-clean-offline-${instructions}-`));
      const userSkillDir = mkdtempSync(join(tmpdir(), `osc-clean-offline-skill-${instructions}-`));
      try {
        initializeCleanScaffold({ target, instructions, skill: 'repo' });
        initializeCleanScaffold({ target, instructions: 'none', skill: 'user', skillDir: userSkillDir });
        const files = [...walk(target), ...walk(userSkillDir)];
        expect(files.length).toBeGreaterThanOrEqual(5);
        for (const file of files) {
          const content = readFileSync(file, 'utf8');
          const where = `clean(${instructions}):${relative(target, file)}`;
          expect(unpinnedOpenScaffoldRefs(content), where).toEqual([]);
          expect(content, where).not.toMatch(/github\.com/i);
          expect(unexpectedUrlAuthorities(content), where).toEqual([]);
        }
        const repoSkill = readFileSync(join(target, '.agents/skills/open-scaffold/SKILL.md'), 'utf8');
        expect(repoSkill).toContain('name: oscd');
        expect(repoSkill).toContain(`open-scaffold@${packageVersion()}`);
        expect(repoSkill).not.toContain('osc plan');
        expect(repoSkill).not.toContain('osc review');
        expect(repoSkill).not.toContain('osc gate');
      } finally {
        rmSync(target, { recursive: true, force: true });
        rmSync(userSkillDir, { recursive: true, force: true });
      }
    },
  );
});
