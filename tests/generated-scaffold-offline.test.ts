import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { initializeCleanScaffold, initializeScaffold } from '../src/init.js';
import { packageVersion } from '../src/version.js';

// #324: nothing the CLI writes into a downstream repo may point an agent at a
// remote, unpinned, or otherwise live resource. Commands must be bare `osc`.
const TIERS = ['min', 'standard', 'max'] as const;

const RESERVED_HOSTNAME =
  /^(?:localhost|127\.0\.0\.1|example\.(?:com|org|net)|(?:[a-z0-9-]+\.)+(?:invalid|example|test))$/i;

function unexpectedUrlAuthorities(content: string): string[] {
  const authorities = content.match(/https?:\/\/[^\s/?#<>"'`]*/gi) ?? [];
  return authorities.filter((authority) => {
    try {
      // A Markdown link can end immediately after the hostname.
      const { hostname } = new URL(authority.replace(/\)+$/, ''));
      return !RESERVED_HOSTNAME.test(hostname);
    } catch {
      return true;
    }
  });
}

const PINNED_VERSION = packageVersion();
// An indirect pin is only valid when it resolves through a fixed build ARG; the
// default value of that ARG is asserted in tests/devcontainer.test.ts.
const INDIRECT_PIN = /^\$\{[A-Z_]+\}$/;

// A registry fetch must name exactly the pinned version. Anything else — `@0`,
// `@0.35.x`, `@^0.35.0`, `@latest`, or no spec at all (`npx --yes open-scaffold`,
// `npx --package=open-scaffold`) — is a mutable remote selection, not a reviewed
// release.
function unpinnedOpenScaffoldRefs(content: string): string[] {
  const found: Array<{ index: number; text: string }> = [];
  const pinned = (spec: string) => spec === PINNED_VERSION || INDIRECT_PIN.test(spec);
  const trim = (spec: string) => spec.replace(/[.,;:]+$/, '');
  const add = (match: RegExpMatchArray) => found.push({ index: match.index ?? 0, text: match[0] });

  // `open-scaffold@<spec>` in a command position. The `--package=` prefix is
  // checked below, so skip it here to avoid reporting the same fetch twice.
  for (const match of content.matchAll(/(--package=)?open-scaffold@([^\s`"')]+)/gi)) {
    if (match[1] || pinned(trim(match[2]))) continue;
    add(match);
  }
  // `--package=open-scaffold[@<spec>]` embeds the package in an option value
  // (npm exec / npx); a bare name there is another unpinned fetch.
  for (const match of content.matchAll(/--package=(["']?)open-scaffold(?:@([^\s"'`)]+))?\1/gi)) {
    if (match[2] !== undefined && pinned(trim(match[2]))) continue;
    add(match);
  }
  // Bare `npx`/`npm` invocations with no version spec at all (including flags and `--` separators).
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

describe('generated scaffold is offline-clean (#324)', () => {
  it('checks whole hostnames and flags an incomplete URL', () => {
    const examples = [
      '[guide](https://EXAMPLE.org)',
      'http://localhost:8080/status',
      'https://hooks.invalid/path',
      'http://localhost-backup/status',
      'http://',
    ];
    expect(unexpectedUrlAuthorities(examples.join('\n'))).toEqual(['http://localhost-backup', 'http://']);
  });

  it('accepts an exact version and rejects ranges, tags, or unpinned fetches', () => {
    const allowed = [
      `npx open-scaffold@${PINNED_VERSION} handoff`,
      'npm install -g "open-scaffold@${OPEN_SCAFFOLD_VERSION}"',
      `npx --package=open-scaffold@${PINNED_VERSION} -- osc`,
      `npm exec -- open-scaffold@${PINNED_VERSION} handoff`,
    ];
    for (const line of allowed) expect(unpinnedOpenScaffoldRefs(line), line).toEqual([]);
    expect(
      unpinnedOpenScaffoldRefs(
        [
          'npx open-scaffold@0',
          'npx open-scaffold@0.35.x',
          'npx open-scaffold@^0.35.0',
          'npx open-scaffold@latest',
          'npx --yes open-scaffold',
          'npm install -g open-scaffold',
          'npx --package=open-scaffold -- osc',
          'npx --package=open-scaffold@0.35.x -- osc',
          'npm exec open-scaffold',
          'npm exec -- open-scaffold',
          'npm exec --yes -- open-scaffold',
        ].join('\n'),
      ),
    ).toEqual([
      'open-scaffold@0',
      'open-scaffold@0.35.x',
      'open-scaffold@^0.35.0',
      'open-scaffold@latest',
      'npx --yes open-scaffold',
      'npm install -g open-scaffold',
      '--package=open-scaffold',
      '--package=open-scaffold@0.35.x',
      'npm exec open-scaffold',
      'npm exec -- open-scaffold',
      'npm exec --yes -- open-scaffold',
    ]);
  });

  for (const tier of TIERS) {
    it(`${tier} tier: no unpinned npx, registry install, github, or live URL in generated files`, () => {
      const target = mkdtempSync(join(tmpdir(), `osc-offline-${tier}-`));
      try {
        initializeScaffold({ tier, target });
        const files = walk(target);
        expect(files.length).toBeGreaterThan(0);
        for (const file of files) {
          const content = readFileSync(file, 'utf8');
          const where = `${tier}:${relative(target, file)}`;
          // Only an exact pinned version (directly or through the devcontainer
          // build ARG) is allowed; ranges, tags, and unpinned fetches are not.
          expect(unpinnedOpenScaffoldRefs(content), where).toEqual([]);
          expect(content, where).not.toMatch(/github\.com/i);
          expect(unexpectedUrlAuthorities(content), where).toEqual([]);
        }
      } finally {
        rmSync(target, { recursive: true, force: true });
      }
    });
  }

  it('generated agent instructions use bare osc with no remote references', () => {
    const target = mkdtempSync(join(tmpdir(), 'osc-offline-agents-'));
    try {
      initializeScaffold({ tier: 'standard', target });
      const agents = readFileSync(join(target, 'AGENTS.md'), 'utf8');
      expect(agents).toContain('osc handoff');
      expect(agents).toContain(`npx open-scaffold@${packageVersion()} `);
      expect(agents).not.toContain('npx open-scaffold@latest');
      expect(agents).not.toContain('github.com');
    } finally {
      rmSync(target, { recursive: true, force: true });
    }
  });

  it.each(['agents', 'claude', 'none'] as const)('clean 0.37.0 init (%s) emits offline-clean files with --skill repo and --skill user', (instructions) => {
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
      expect(repoSkill).not.toContain('osc review');
      expect(repoSkill).not.toContain('osc gate');
    } finally {
      rmSync(target, { recursive: true, force: true });
      rmSync(userSkillDir, { recursive: true, force: true });
    }
  });
});
