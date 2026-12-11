import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const repoRoot = resolve(process.cwd());

function read(path: string): string {
  return readFileSync(join(repoRoot, path), 'utf8');
}

describe('public positioning and honesty boundaries (v0.40.0)', () => {
  it('leads README with plain-English shift notes and verified test receipts', () => {
    const readme = read('README.md');
    expect(readme).toContain('Honest shift notes and verified test receipts for developers who code with AI.');
    expect(readme).toContain('Switching between AI tools');
    expect(readme).toContain('Slow test suites');
    expect(readme).toContain('Parallel branches');
    expect(readme).toContain('osc check -- npm test');
    expect(readme).toContain('Why we cut over 11,000 lines in `v0.40.0`');
    expect(readme).toContain('open-scaffold@0.37.0');
    expect(readme).not.toMatch(/agent OS|control plane|compliance-grade|tamper-proof|4\.330033x fewer tokens/i);
  });

  it('keeps AGENTS.md and CLAUDE.md mirrored and free of retired Gear 2 instructions', () => {
    const agents = read('AGENTS.md');
    const claude = read('CLAUDE.md');
    for (const [path, text] of [['AGENTS.md', agents], ['CLAUDE.md', claude]] as const) {
      expect(text, path).toContain('npm run osc -- handoff');
      expect(text, path).toContain('npm run osc -- check');
      expect(text, path).toContain('npm run osc -- handover');
      expect(text, path).not.toContain('osc plan new');
      expect(text, path).not.toContain('./verify.sh');
    }
  });

  it('documents honest limits, 22-session trial results, and 0.37.0 migration path across docs', () => {
    const stability = read('docs/STABILITY.md');
    const proof = read('docs/PROOF_HARNESS.md');
    const faq = read('docs/FAQ.md');
    const capture = read('docs/CAPTURE.md');
    const index = read('docs/index.html');

    expect(stability).toContain('open-scaffold@0.37.0');
    expect(stability).toContain('git checkout v0.37.0');
    expect(stability).toContain('Does not make AI models smarter');
    expect(proof).toContain('22-session');
    expect(proof).toContain('1.69×');
    expect(proof).toContain('5/6');
    expect(proof).toContain('Codex 0.146');
    expect(faq).toContain('open-scaffold@0.37.0');
    expect(capture).toContain('Codex 0.146');
    expect(capture).toContain('cannot tell you *why*');
    expect(index).toContain('START_HERE.md');
    expect(index).toContain('PROOF_HARNESS.md');
    expect(index).toContain('STABILITY.md');
    expect(index).toContain('pre-1.0');
  });

  it('keeps package.json metadata accurate and zero-dependency', () => {
    const pkg = JSON.parse(read('package.json')) as {
      version: string;
      description: string;
      dependencies?: Record<string, string>;
      bin?: Record<string, string>;
    };
    expect(pkg.version).toBe('0.41.0');
    expect(pkg.dependencies).toBeUndefined();
    expect(pkg.bin).toEqual({
      osc: 'dist/cli.js',
      'osc-mcp': 'dist/mcp-cli.js',
      'open-scaffold': 'dist/cli.js',
    });
  });
});
