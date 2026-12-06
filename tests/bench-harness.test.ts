import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runBenchSuite, runHandoffLab } from '../src/bench.js';

const roots: string[] = [];
function tempRoot() {
  const root = mkdtempSync(join(tmpdir(), 'osc-bench-'));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('supported benchmark and handoff evidence', () => {
  it('persists simulated evidence and keeps it from supporting a live proof claim', () => {
    const root = tempRoot();
    const fixtures = ['debugging-protocol-improvement', 'blocker-handling-missing-context', 'token-efficient-handoff-resume', 'toy-code-repair'];
    const result = runBenchSuite({ repoRoot: root, fixtureIds: fixtures, includeAblations: true, ablationFixtureIds: fixtures });
    const saved = JSON.parse(readFileSync(join(root, result.aggregatePath), 'utf8'));

    expect(saved.schema).toBe('osc.bench-suite-aggregate.v1');
    expect(saved.mode).toBe('simulated');
    expect(saved.fixtures.map((fixture: { fixtureId: string }) => fixture.fixtureId)).toEqual(fixtures);
    expect(saved.totals).toEqual({ fixtures: 4, laneRuns: 8, ablationFixtures: 4, ablationRuns: 20 });
    expect(saved.cleanCompletion.allLanesClean).toBe(true);
    expect(saved.proofGate).toMatchObject({ status: 'not_proven', broadDominanceClaimAllowed: false });
    expect(saved.proofGate.reasons.map((reason: { id: string }) => reason.id)).toContain('not_live_codex');
    expect(saved.reproductionVerdict.status).toBe('not_reproduced');
    expect(saved.feedback.record).toMatchObject({ source: 'benchmark', verdict: 'retry', scope: 'benchmark' });
    expect(existsSync(join(root, saved.feedback.path))).toBe(true);
    expect(readFileSync(join(root, result.reportPath), 'utf8')).toContain('Reproduction verdict: not_reproduced');
    for (const fixture of fixtures) {
      const report = JSON.parse(readFileSync(join(root, result.outDir, 'fixtures', fixture, 'report.json'), 'utf8'));
      expect(report).toMatchObject({ schema: 'osc.bench-fixture-report.v1', mode: 'simulated', fixtureId: fixture });
    }
  });

  it('runs every explicitly selected ablation fixture beyond the three-fixture default', () => {
    const root = tempRoot();
    const fixtures = ['debugging-protocol-improvement', 'blocker-handling-missing-context', 'token-efficient-handoff-resume', 'reviewer-skill-improvement', 'test-author-skill-improvement'];
    const result = runBenchSuite({ repoRoot: root, fixtureIds: fixtures, includeAblations: true, ablationFixtureIds: fixtures });

    expect(result.totals.ablationFixtures).toBe(5);
    expect(result.totals.ablationRuns).toBe(25);
    expect(new Set(result.ablations.map((item) => item.fixtureId))).toEqual(new Set(fixtures));
    for (const item of result.ablations) {
      const report = JSON.parse(readFileSync(join(root, result.outDir, 'ablations', item.fixtureId, item.ablationId, 'report.json'), 'utf8'));
      expect(report).toMatchObject({ fixtureId: item.fixtureId, ablationId: item.ablationId });
    }
  });

  it('scores and saves all 15 handoff candidates, including the over-budget candidate', () => {
    const root = tempRoot();
    const result = runHandoffLab({ repoRoot: root });
    const saved = JSON.parse(readFileSync(join(root, result.outDir, 'aggregate.json'), 'utf8'));

    expect(saved.schema).toBe('osc.handoff-lab-aggregate.v1');
    expect(saved.methodsTested).toBe(15);
    expect(saved.results).toHaveLength(15);
    expect(saved.best.score).toBe(6);
    expect(saved.best.length).toBeLessThanOrEqual(saved.budget.maxChars);
    expect(saved.best.failedCriteria).toEqual([]);
    expect(saved.results.find((item: { id: string }) => item.id === 'fallback-summary')).toMatchObject({ score: 5, failedCriteria: ['budget'] });
    expect(saved.narrowClaim.status).toBe('candidate_only_not_broad_proof');
    const bestDirectory = readdirSync(join(root, result.outDir, 'methods')).find((name) => name.endsWith(`-${saved.best.id}`));
    expect(bestDirectory).toBeDefined();
    expect(readFileSync(join(root, result.outDir, 'methods', bestDirectory!, 'resume.md'), 'utf8')).toBe(saved.best.content);
    expect(readFileSync(join(root, result.outDir, 'REPORT.md'), 'utf8')).toContain('candidate-only evidence');
  });

  it('refuses retired live execution before creating benchmark evidence', () => {
    const root = tempRoot();
    expect(() => runBenchSuite({ repoRoot: root, mode: 'live', allowSpawn: true })).toThrow('live mode was retired from core');
    expect(existsSync(join(root, '.osc'))).toBe(false);
  });
});
