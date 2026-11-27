import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { initializeScaffold } from '../src/init.js';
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
// `@0.35.x`, `@^0.35.0`, `@latest`, or no spec at all (`npx --yes open-scaffold`)
// — is a mutable remote selection, not a reviewed release.
function unpinnedOpenScaffoldRefs(content: string): string[] {
  const offenders: string[] = [];
  for (const match of content.matchAll(/open-scaffold@([^\s`"')]+)/gi)) {
    const spec = match[1].replace(/[.,;:]+$/, '');
    if (spec !== PINNED_VERSION && !INDIRECT_PIN.test(spec)) offenders.push(match[0]);
  }
  const bare =
    /\b(?:npx(?:\s+-{1,2}[^\s]*)*\s+open-scaffold(?!@)|npm\s+(?:i|install)\s+(?:-g|--global)\s+open-scaffold(?!@))/gi;
  for (const match of content.matchAll(bare)) offenders.push(match[0]);
  return offenders;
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
    expect(unpinnedOpenScaffoldRefs(`npx open-scaffold@${PINNED_VERSION} handoff`)).toEqual([]);
    expect(unpinnedOpenScaffoldRefs('npm install -g "open-scaffold@${OPEN_SCAFFOLD_VERSION}"')).toEqual([]);
    expect(
      unpinnedOpenScaffoldRefs(
        [
          'npx open-scaffold@0',
          'npx open-scaffold@0.35.x',
          'npx open-scaffold@^0.35.0',
          'npx open-scaffold@latest',
          'npx --yes open-scaffold',
          'npm install -g open-scaffold',
        ].join('\n'),
      ),
    ).toEqual([
      'open-scaffold@0',
      'open-scaffold@0.35.x',
      'open-scaffold@^0.35.0',
      'open-scaffold@latest',
      'npx --yes open-scaffold',
      'npm install -g open-scaffold',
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
});
