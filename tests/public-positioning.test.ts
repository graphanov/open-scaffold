import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const repoRoot = resolve(process.cwd());

function read(path: string): string {
  return readFileSync(join(repoRoot, path), 'utf8');
}

function firstLines(text: string, count: number): string {
  return text.split('\n').slice(0, count).join('\n');
}

describe('public work-record positioning', () => {
  it('leads the README with the shift handover notebook and observed proof promise', () => {
    const firstScreen = firstLines(read('README.md'), 80);

    expect(firstScreen).toContain("Your AI agent's work belongs in your repo, not its chat history.");
    expect(firstScreen).toContain('shift handover notebook');
    expect(firstScreen).toContain('observed proof');
    expect(firstScreen).toContain('handoff');
    expect(firstScreen).toContain('repo-native work record');
    expect(firstScreen).toContain('plan');
    expect(firstScreen).toContain('evidence');
    expect(firstScreen).toContain('lessons');
    expect(firstScreen).toContain('resume');
    expect(firstScreen).toContain('osc check');

    expect(firstScreen).not.toMatch(/agent OS|control plane|compliance-grade|operating system|tamper-proof/i);
  });

  it('keeps first-touch identity on one product offering', () => {
    const missionIntro = firstLines(read('MISSION.md'), 50);
    const agentsIntro = firstLines(read('AGENTS.md'), 20);
    const claudeIntro = firstLines(read('CLAUDE.md'), 20);
    const startHereIntro = firstLines(read('docs/START_HERE.md'), 20);

    for (const [path, text] of [
      ['MISSION.md', missionIntro],
      ['AGENTS.md', agentsIntro],
      ['CLAUDE.md', claudeIntro],
      ['docs/START_HERE.md', startHereIntro],
    ] as const) {
      expect(text, path).toMatch(/repo-native work[- ]record|repo record layer/i);
      expect(text, path).not.toMatch(/repo-native operating system|agent-orchestrated development|harness is the product|a harness for AI-assisted work/i);
    }

    expect(agentsIntro).toContain('osc handoff');
    expect(claudeIntro).toContain('osc handoff');
    expect(agentsIntro).toContain('source checkout alias');
    expect(claudeIntro).toContain('source checkout alias');
  });

  it('keeps README key docs deduplicated and linked to the right first-use surfaces', () => {
    const readme = read('README.md');
    const keyDocs = readme.split('## Key docs')[1]?.split('## Dogfooded')[0] ?? '';
    const links = [...keyDocs.matchAll(/\(([^)]+)\)/g)].map((match) => match[1]);

    expect(links).toContain('docs/START_HERE.md');
    expect(links).toContain('docs/PROOF_HARNESS.md');
    expect(links).toContain('docs/STABILITY.md');
    expect(new Set(links).size).toBe(links.length);
  });

  it('keeps the docs landing page pointed at the public first-read path and maturity boundary', () => {
    const index = read('docs/index.html');

    expect(index).toContain('START_HERE.md');
    expect(index).toContain('PROOF_HARNESS.md');
    expect(index).toContain('FAQ.md');
    expect(index).toContain('pre-1.0');
    expect(index).toContain('not as a hosted orchestrator, compliance program, or production-readiness certificate');
    expect(index).not.toContain('Any agent or operator can');
  });

  it('documents auditability as evidence substrate, not a compliance program', () => {
    const auditability = read('docs/TRUST_BOUNDARIES.md');

    expect(auditability).toContain('evidence substrate');
    expect(auditability).toContain('does not prove the work is correct');
    expect(auditability).toContain('human approval');
    expect(auditability).toContain('compliance program');
    expect(auditability).toContain('project materials');
    expect(auditability).toContain('Root `osc adapter` trust commands and root `osc dispatch` execution were retired');
    expect(auditability).toContain('runtime-specific packages consume those packets outside the core CLI');
    expect(auditability).not.toContain('osc adapter check <id>');
    expect(auditability).not.toContain('osc adapter trust <id>');
    expect(auditability).not.toContain('`osc dispatch` invokes only an explicitly selected project-local adapter config');
    expect(auditability).not.toMatch(/compliance-grade|tamper-proof|certif(y|ies|ied)/i);
    expect(auditability).not.toMatch(/close to the code|beside the code it describes/i);
  });

  it('keeps roadmap and system ontology entrypoints off operating-system framing', () => {
    const entrypoints = [
      ['ROADMAP.md', firstLines(read('ROADMAP.md'), 20)],
      ['docs/OPEN_SCAFFOLD_SYSTEM.md', firstLines(read('docs/OPEN_SCAFFOLD_SYSTEM.md'), 20)],
    ] as const;

    for (const [path, text] of entrypoints) {
      expect(text, path).not.toMatch(/repo-native operating system|agent OS|control plane|compliance-grade/i);
      expect(text, path).toMatch(/repo-native work record|repository protocol|repo protocol/i);
    }
  });

  it('keeps public wiki concept pages off legacy OS titles and filenames', () => {
    const conceptFiles = readdirSync(join(repoRoot, 'docs/wiki/concepts'));
    expect(conceptFiles.join('\n')).not.toMatch(/operating-system/i);

    const workRecord = read('docs/wiki/concepts/repo-native-work-record.md');
    expect(workRecord).toContain('title: Repo-Native Work Record');
    expect(workRecord).toContain('# Repo-Native Work Record');
    expect(firstLines(workRecord, 20)).not.toMatch(/Agent Operating System|operating system/i);
  });

  it('keeps the tracked dashboard snapshot mission excerpt aligned with work-record framing', () => {
    const dashboard = read('.osc/dashboard.html');
    const [, rawData] = dashboard.match(/<script id="osc-dashboard-data" type="application\/json">([^<]+)<\/script>/) ?? [];
    expect(rawData).toBeTruthy();

    const data = JSON.parse(rawData) as { mission: { excerpt: string } };
    expect(data.mission.excerpt).toContain('repo-native work record');
    expect(data.mission.excerpt).not.toMatch(/repo-native operating system|agent OS|control plane|compliance-grade/i);
  });

  it('keeps the wiki log append-only while recording the work-record rename', () => {
    const log = read('docs/wiki/log.md');

    expect(log).toContain('repo-native agent operating system');
    expect(log).toContain('## [2026-05-27] rename | Repo-native work record concept');
    expect(log).toContain('`docs/wiki/concepts/repo-native-work-record.md`');
  });

  it('does not define Open Scaffold as software-only in first-touch public docs', () => {
    const firstTouchDocs = [
      'README.md',
      'MISSION.md',
      'AGENTS.md',
      'CLAUDE.md',
      'ROADMAP.md',
      'SECURITY.md',
      'docs/TRUST_BOUNDARIES.md',
      'docs/FAQ.md',
      'docs/wiki/concepts/repo-native-work-record.md',
      'docs/wiki/queries/what-is-open-scaffold-for.md',
    ];

    for (const path of firstTouchDocs) {
      const text = read(path);
      expect(text, path).not.toMatch(/AI-assisted software|software work|software project|software projects|software development|build software|building software/i);
    }
  });

  it('keeps first-touch public docs off broad authority and runtime-product claims', () => {
    const firstTouchDocs = [
      'README.md',
      'MISSION.md',
      'AGENTS.md',
      'CLAUDE.md',
      'LLM_QUICKSTART.md',
      'docs/START_HERE.md',
      'docs/STABILITY.md',
      'docs/FAQ.md',
      'docs/TRUST_BOUNDARIES.md',
      'docs/index.html',
    ];

    for (const path of firstTouchDocs) {
      const raw = read(path);
      const text = path === 'MISSION.md' ? raw.split('## Changelog')[0] : raw;
      expect(text, path).not.toMatch(/is a hosted orchestrator|is the control plane|acts as a control plane|certifies compliance|guarantees compliance|guarantees production readiness|is a production-readiness certificate|offers a production-readiness certificate|proves broad benchmark dominance|ships default runtime spawning|provides native autonomous agent spawning|supports native autonomous agent spawning/i);
    }
  });

  it('keeps the release evidence summary off software-only framing', () => {
    const evidence = read('.osc/releases/2026-05-27-108-public-work-record-positioning.md');
    const summary = evidence.split('## Traceability')[0];

    expect(summary).toContain('AI-assisted work');
    expect(summary).not.toMatch(/AI-assisted software|software work|software project|software projects|software development|build software|building software/i);
  });

  it('documents evidence-chain verification as structural, not certification', () => {
    const closeProtocol = read('docs/SLICE_CLOSE_PROTOCOL.md');
    const section = closeProtocol.split('## Evidence chain verification')[1]?.split('## Slice states')[0] ?? '';

    expect(section).toContain('osc verify --evidence-chain');
    expect(section).toContain('links together structurally');
    expect(section).toContain('does not judge evidence quality');
    expect(section).toContain('retrieve context');
    expect(section).toContain('anchor evidence externally');
    expect(section).toContain('Incremental evidence-chain mode');
    expect(section).not.toMatch(/trusted|compliance-grade|tamper-proof|trust score/i);
  });

  it('documents trace as read-only replay, not verification or certification', () => {
    const trace = read('docs/TRACE.md');

    expect(trace).toContain('osc trace <plan-slug>');
    expect(trace).toContain('read-only work-record replay');
    expect(trace).toContain('osc verify --evidence-chain');
    expect(trace).toContain('does not call GitHub');
    expect(trace).toContain('does not spawn runtimes');
    expect(trace).toContain('does not judge correctness, evidence quality, or readiness');
    expect(trace).not.toMatch(/trust score|compliance-grade|tamper-proof|certif(y|ies|ied)/i);
  });

  it('keeps efficiency limits in one home and exposes bounded proof receipts', () => {
    const readme = read('README.md');
    const stability = read('docs/STABILITY.md');
    const evolution = read('docs/EVOLUTION_LOOP.md');
    const faq = read('docs/FAQ.md');
    const proof = read('docs/PROOF_HARNESS.md');

    expect(stability).toContain('does not make your model smarter');
    expect(stability).toContain('Receipts prove handoff and execution facts, not correctness');
    expect(evolution).toContain('osc evolve analyze .osc/evolution/demo-loop --efficiency');
    expect(proof).toContain('Bounded fixture proof only');
    expect(proof).toContain('not a universal benchmark');
    expect(proof).toContain('codex-token-efficient-resume');
    expect(proof).toContain('4.330033x');
    expect(proof).toContain('minimum_ratio: 2');
    expect(proof).toContain('deterministic human-facing reader-usability rubric');
    expect(proof).toContain('not a blind human-reader study');
    expect(proof).toContain('legacy example and should not be read as the current result');
    expect(proof).toContain('## Legacy result');
    expect(proof).not.toContain('## Current result');
    expect(proof).toContain('1,400 synthetic filler events');
    expect(proof).toContain('retired as a marketing claim in `v0.37.0`');
    expect(readme).toContain('Retired token-efficiency claim');
    expect(readme).toContain('1,400 synthetic filler events');
    expect(readme).not.toContain('4.330033x fewer tokens');
    expect(proof).toContain('15,225 bytes');
    expect(proof).toContain('31,635');
    expect(proof).toContain('Legacy token and wall-clock reduction');
    expect(proof).toContain('Live adapter runs — external harness only');
    expect(proof).toContain('Open Scaffold core retired live mode for `osc bench suite`');
    expect(proof).not.toContain('osc bench suite --mode live');
    expect(readme).toContain('docs/PROOF_HARNESS.md');
    expect(readme).toContain('docs/STABILITY.md');
    expect(faq).toContain('token/cost savings require receipts');
    expect(faq).toContain('examples/proof/codex-token-efficient-resume/manifest.json');
    expect(faq).toContain('1,400 filler events');
    expect(read('examples/proof/codex-token-efficient-resume/README.md')).toContain('retired as a public token-efficiency claim');
    expect(read('REPRODUCE.md')).toContain('Archived synthetic-fixture measurement');
    expect(read('REPRODUCE.md')).not.toContain('headline token-efficiency result');
    expect(proof).not.toContain('current headline fixture');
    expect(stability).toContain('Pinned 24-file legacy freeze manifest');
    expect(stability).toContain('9,221');
  });

  it('keeps public readiness and package metadata bounded to pre-1.0 evidence-backed claims', () => {
    const readme = read('README.md');
    const faq = read('docs/FAQ.md');
    const proof = read('docs/PROOF_HARNESS.md');
    const startHere = read('docs/START_HERE.md');
    const pkg = JSON.parse(read('package.json')) as { description: string; keywords: string[] };

    expect(readme).toContain('pilot-grade proof boundaries');
    expect(readme).toContain('This is not a production-readiness claim');
    expect(faq).toContain('Not as a mature production platform.');
    expect(faq).toContain('pre-1.0');
    expect(faq).not.toContain('Production-ready in the **methodology** sense');
    expect(proof).toContain('The reviewability numbers are evidence for the record layer, not a production-readiness claim.');
    expect(startHere).toContain('pre-1.0 repo record layer');
    expect(pkg.description).toBe('Pre-1.0 git-native shift handover notebook and observed proof CLI for AI-assisted work.');
    expect(pkg.keywords).toEqual(expect.arrayContaining(['work-record', 'handoff', 'proof-boundaries', 'pre-1-0']));
  });

  it('positions comparison tools as adjacent layers rather than enemies', () => {
    const comparison = read('docs/FAQ.md');

    expect(comparison).toContain('adjacent layers');
    expect(comparison).toContain('not enemies');
    expect(comparison).toContain('repo record layer');
    expect(comparison).toContain('durable notebook next to the code');
  });
});
