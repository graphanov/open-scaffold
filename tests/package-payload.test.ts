import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildAndPackIsolated, stageGitVisibleFiles } from './helpers/isolated-pack.js';

describe('npm package payload (v0.40.0)', () => {
  it('ships only the lean v0.40.0 CLI, MCP bridge, capture hooks, and current docs', () => {
    const packed = buildAndPackIsolated({ dryRun: true });
    try {
      const paths = packed.packJson.files.map((file) => file.path).sort();

    // Required lean package assets
    expect(paths).toContain('dist/cli.js');
    expect(paths).toContain('dist/mcp-cli.js');
    expect(paths).toContain('examples/hooks/ambient-hook.mjs');
    expect(paths).toContain('examples/hooks/codex-notify.mjs');
    expect(paths).toContain('README.md');
    expect(paths).toContain('SKILL.md');
    expect(paths).toContain('SECURITY.md');
    expect(paths).toContain('LICENSE');
    expect(paths).toContain('docs/STABILITY.md');
    expect(paths).toContain('docs/PROOF_HARNESS.md');
    expect(paths).toContain('docs/MCP.md');
    expect(paths).toContain('docs/CAPTURE.md');

    // Zero retired legacy or Gear 2 files in tarball
    const forbidden = paths.filter((path) =>
      path.startsWith('.osc/') ||
      path.startsWith('packages/') ||
      path.startsWith('python/') ||
      path.startsWith('.devcontainer/') ||
      path.startsWith('examples/proof/') ||
      path.startsWith('examples/attempt-compare/') ||
      /^(verify|amend|close|bootstrap|delegate)\.sh$/.test(path) ||
      /^dist\/(evolution|bench|audit|first-run|compare|cockpit|trace|artifacts|scaffold|evidence|validation|plan-validate|pr-check|pr-summary|feedback|mcp-resources|reviewer|start|schema-registry|usage)\./.test(path),
    );
      expect(forbidden).toEqual([]);
    } finally {
      packed.cleanup();
    }
  }, 90_000);

  it('refuses to stage tracked children whose parent directory was replaced by a symlink', () => {
    const work = mkdtempSync(join(tmpdir(), 'osc-pack-ancestor-'));
    const repo = join(work, 'repo');
    const outside = join(work, 'outside');
    const stageDir = join(work, 'stage');
    try {
      mkdirSync(join(repo, 'nested'), { recursive: true });
      mkdirSync(outside, { recursive: true });
      execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' });
      writeFileSync(join(repo, 'keep.txt'), 'safe tracked file\n', 'utf8');
      writeFileSync(join(repo, 'nested/secret.txt'), 'tracked child\n', 'utf8');
      execFileSync('git', ['add', 'keep.txt', 'nested/secret.txt'], { cwd: repo, stdio: 'ignore' });

      // Replace the tracked parent directory with a symlink pointing outside the repo.
      writeFileSync(join(outside, 'secret.txt'), 'outside secret payload\n', 'utf8');
      rmSync(join(repo, 'nested'), { recursive: true, force: true });
      symlinkSync(outside, join(repo, 'nested'), 'dir');

      const staged = stageGitVisibleFiles(repo, stageDir);
      expect(staged).toContain('keep.txt');
      expect(staged).not.toContain('nested/secret.txt');
      expect(existsSync(join(stageDir, 'keep.txt'))).toBe(true);
      expect(existsSync(join(stageDir, 'nested/secret.txt'))).toBe(false);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
