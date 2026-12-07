import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const repoRoot = resolve(process.cwd());

function read(path: string): string {
  return readFileSync(join(repoRoot, path), 'utf8');
}

describe('GitHub Actions workflows (v0.40.0)', () => {
  it('retires Gear 2 and legacy workflows while keeping ci.yml and publish-npm.yml', () => {
    for (const retired of [
      '.github/workflows/open-scaffold-pr-check.yml',
      '.github/workflows/pr-summary.yml',
      '.github/workflows/plan-validate.yml',
      '.github/workflows/evidence-validate.yml',
      '.github/workflows/stale-plans.yml',
    ]) {
      expect(existsSync(join(repoRoot, retired)), retired).toBe(false);
    }
    expect(existsSync(join(repoRoot, '.github/workflows/ci.yml'))).toBe(true);
    expect(existsSync(join(repoRoot, '.github/workflows/publish-npm.yml'))).toBe(true);
  });

  it('runs build, tests, secret scan, and Windows Gear 1 smoke without retired verify.sh', () => {
    const ci = read('.github/workflows/ci.yml');
    const publish = read('.github/workflows/publish-npm.yml');

    expect(ci).toContain('npm run build');
    expect(ci).toContain('npm test');
    expect(ci).toContain('npm run osc -- scan');
    expect(ci).toContain('tests/native-windows-smoke.mjs --require-windows');
    expect(ci).not.toContain('./verify.sh');
    expect(publish).not.toContain('./verify.sh');
    expect(publish).toContain('EXPECTED_VERSION: ${{ inputs.expected-version }}');
    expect(publish).toContain('NPM_TAG: ${{ inputs.npm-tag }}');
    expect(publish).toContain('npm publish --tag "$NPM_TAG" --provenance');
    expect(publish).not.toContain('npm publish --tag "${{ inputs.npm-tag }}"');
  });

  it('checks out workflows with authenticated fetch and public fallback', () => {
    for (const workflowPath of ['.github/workflows/ci.yml', '.github/workflows/publish-npm.yml']) {
      const workflow = read(workflowPath);
      expect(workflow).not.toContain('actions/checkout');
      expect(workflow).toContain('server_url="${GITHUB_SERVER_URL:-https://github.com}"');
      expect(workflow).toContain('GITHUB_TOKEN: ${{ github.token }}');
      expect(workflow).toContain('falling back to public unauthenticated fetch');
    }
  });
});
