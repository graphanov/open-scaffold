import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { callMcpTool, isSafeEvidenceRelativePath, listMcpTools, McpJsonRpcError } from '../src/mcp-tools.js';
import { listMcpResources, readMcpResource } from '../src/mcp-resources.js';
import { handleMcpJsonRpcLine, runMcpStdioServer } from '../src/mcp-server.js';
import { recordEvolutionAttempt, writeEvolutionLoop } from '../src/evolution.js';

const repoRoot = resolve(import.meta.dirname, '..');
const tsx = join(repoRoot, 'node_modules/.bin/tsx');
const cli = join(repoRoot, 'src/cli.ts');
const mcpCli = join(repoRoot, 'src/mcp-cli.ts');
const ambientRecordFixtures = join(repoRoot, 'tests', 'fixtures', 'capture', 'records');

function scaffoldFixture() {
  const root = mkdtempSync(join(tmpdir(), 'osc-mcp-'));
  mkdirSync(join(root, '.osc/plans/active'), { recursive: true });
  mkdirSync(join(root, '.osc/plans/backlog'), { recursive: true });
  mkdirSync(join(root, '.osc/plans/blocked'), { recursive: true });
  mkdirSync(join(root, '.osc/plans/done'), { recursive: true });
  mkdirSync(join(root, '.osc/releases'), { recursive: true });
  writeFileSync(join(root, '.osc/RULES.md'), '# Rules\n\n- Mission first.\n');
  writeFileSync(join(root, 'ROADMAP.md'), '# Roadmap\n\n- Build MCP visibility.\n');
  writeFileSync(join(root, 'MISSION.md'), [
    '# Mission',
    '',
    'Expose repo truth to tools.',
    '',
    '## Goals',
    '',
    '- Make plan state queryable.',
    '- Keep data local.',
    '',
    '## Non-Goals',
    '',
    '- Do not spawn agents.',
    '',
    '## Changelog',
    '',
    '<!-- append YYYY-MM-DD entries below this line -->',
    '- 2026-05-22: created fixture mission',
    '',
  ].join('\n'));
  writeFileSync(join(root, '.osc/plans/active/001-sample.md'), samplePlan('001-sample', 'active', 'Ship MCP sample support.'));
  writeFileSync(join(root, '.osc/plans/active/001-sample-amendment-1.md'), '# Amendment 1: 001-sample\n\n## Parent\n\n001-sample\n');
  writeFileSync(join(root, '.osc/plans/backlog/002-next.md'), samplePlan('002-next', 'backlog', 'Backlog follow-up.'));
  writeFileSync(join(root, '.osc/releases/2026-05-22-001-sample.md'), '# Evidence: 001-sample\n\nVerified sample behavior.\n');
  return root;
}

function writeAmbientRecord(root: string, name: string, fixture: string, mtime: Date): void {
  const dir = join(root, '.osc', 'state', 'ambient');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, readFileSync(join(ambientRecordFixtures, fixture), 'utf8'), 'utf8');
  utimesSync(path, mtime, mtime);
}

function samplePlan(slug: string, status: string, goal: string) {
  return [
    `# Plan: ${slug}`,
    '',
    '## Status',
    '',
    status,
    '',
    '## Context',
    '',
    `Context for ${slug}.`,
    '',
    '## Goal',
    '',
    goal,
    '',
    '## Constraints / Out of scope',
    '',
    '- Do not execute runtimes.',
    '',
    '## Files to touch',
    '',
    '- `src/mcp-server.ts` — expose MCP surface.',
    '',
    '## Acceptance criteria',
    '',
    '- [ ] Agent can read the plan.',
    '- [ ] Missing plans return structured errors.',
    '',
    '## Verification steps',
    '',
    '1. Run `npm test`.',
    '',
    '## Open questions',
    '',
    '- None.',
    '',
  ].join('\n');
}

// 167 front door: one recorded attempt (AC1 pass, AC2 fail, decision retry) so
// get_handoff, analyze_loop, and gate_loop are exercised against real loop files.
function loopFixture() {
  const root = scaffoldFixture();
  mkdirSync(join(root, 'docs/evidence'), { recursive: true });
  const planPath = join(root, '.osc/plans/active/001-sample.md');
  const loopDirRelative = '.osc/evolution/001-sample-loop';
  const loopDir = join(root, loopDirRelative);
  writeEvolutionLoop(planPath, loopDir, root, { now: new Date('2026-06-12T08:00:00.000Z'), strategy: 'greedy' });

  const runId = 'attempt-a';
  mkdirSync(join(root, `.osc/runs/${runId}`), { recursive: true });
  const runPath = join(root, `.osc/runs/${runId}/run.json`);
  writeFileSync(runPath, JSON.stringify({
    schemaVersion: 'open-scaffold.run.v1',
    runId,
    taskId: 'task-001',
    plan: {
      slug: '001-sample',
      path: '.osc/plans/active/001-sample.md',
      acceptanceCriteria: ['Agent can read the plan.', 'Missing plans return structured errors.'],
    },
    artifacts: { evidence: [`docs/evidence/${runId}-proof.md`] },
  }, null, 2));
  writeFileSync(join(root, `docs/evidence/${runId}-proof.md`), `${runId} proof`);

  const evaluationPath = join(root, `docs/evidence/${runId}-evaluation.json`);
  writeFileSync(evaluationPath, JSON.stringify({
    schema: 'open-scaffold.evaluation.v1',
    evaluation_id: `eval-${runId}`,
    subject: { source: 'run', plan: '.osc/plans/active/001-sample.md', plan_slug: '001-sample', task_id: 'task-001', run_id: runId, run_packet: `.osc/runs/${runId}/run.json` },
    acceptance_criteria: [
      { id: 'AC1', text: 'Agent can read the plan.', status: 'pass', evaluator: { kind: 'human', name: 'reviewer', ref: null }, evidence: [{ kind: 'path', ref: `docs/evidence/${runId}-proof.md`, summary: 'Synthetic test evidence.' }], rationale: 'AC1 pass' },
      { id: 'AC2', text: 'Missing plans return structured errors.', status: 'fail', evaluator: { kind: 'human', name: 'reviewer', ref: null }, evidence: [{ kind: 'path', ref: `docs/evidence/${runId}-proof.md`, summary: 'Synthetic test evidence.' }], rationale: 'AC2 fail' },
    ],
    decision: { status: 'rejected', approver: 'human', rationale: 'Evidence reviewed.' },
    improvement: { route: 'retry_run', target: null, carried_forward: [], do_not_assume: ['No model benchmark claim.'] },
  }, null, 2));

  recordEvolutionAttempt(loopDir, {
    runPath,
    evaluationPath,
    decision: 'retry',
    score: 0.5,
    rationale: 'First attempt; AC2 still failing.',
    repairHypothesis: { hypothesis: 'Return a structured error for missing plans to satisfy AC2.', targetMetric: 'accepted_ac_count', expectedGain: 1 },
    now: new Date('2026-06-12T08:10:00.000Z'),
  }, root);

  return { root, loopDirRelative };
}

function framedMessage(payload: unknown): string {
  const json = JSON.stringify(payload);
  return `Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n${json}`;
}

function parseFramedMessages(output: string): unknown[] {
  const messages: unknown[] = [];
  let remaining = output;
  while (remaining.trim()) {
    const headerEnd = remaining.indexOf('\r\n\r\n');
    expect(headerEnd).toBeGreaterThanOrEqual(0);
    const header = remaining.slice(0, headerEnd);
    const lengthMatch = /^Content-Length:\s*(\d+)$/im.exec(header);
    expect(lengthMatch).not.toBeNull();
    const length = Number(lengthMatch?.[1] ?? 0);
    const bodyStart = headerEnd + 4;
    const body = remaining.slice(bodyStart, bodyStart + length);
    messages.push(JSON.parse(body));
    remaining = remaining.slice(bodyStart + length);
  }
  return messages;
}

async function runStdioChunks(root: string, chunks: string[]): Promise<string> {
  let output = '';
  const writable = new Writable({
    write(chunk, _encoding, callback) {
      output += chunk.toString();
      callback();
    },
  });
  await runMcpStdioServer({ root, allowWrite: false }, Readable.from(chunks), writable);
  return output;
}

describe('Open Scaffold MCP tool handlers', () => {
  it('lists core tools and returns structured local scaffold state', () => {
    const root = scaffoldFixture();
    const toolNames = listMcpTools().map((tool) => tool.name);

    expect(toolNames).toEqual(expect.arrayContaining([
      'list_plans',
      'get_plan',
      'get_mission',
      'list_evidence',
      'get_evidence',
      'get_status',
      'search_plans',
      'list_amendments',
      'get_handoff',
      'analyze_loop',
      'gate_loop',
      'create_plan',
      'amend_plan',
      'close_plan',
      'create_evidence',
    ]));

    const plans = callMcpTool('list_plans', { stage: 'active' }, { root, allowWrite: false });
    expect(plans).toMatchObject({ plans: [{ slug: '001-sample', stage: 'active' }] });

    const plan = callMcpTool('get_plan', { slug: '001-sample' }, { root, allowWrite: false });
    expect(plan).toMatchObject({
      slug: '001-sample',
      stage: 'active',
      status: 'active',
      goal: 'Ship MCP sample support.',
      sections: { Goal: 'Ship MCP sample support.' },
    });
    expect(String((plan as { raw_markdown: string }).raw_markdown)).toContain('# Plan: 001-sample');

    const mission = callMcpTool('get_mission', {}, { root, allowWrite: false });
    expect(mission).toMatchObject({ defined: true, goals: ['Make plan state queryable.', 'Keep data local.'] });

    const evidence = callMcpTool('list_evidence', { slug: '001-sample' }, { root, allowWrite: false });
    expect(evidence).toMatchObject({ evidence: [{ slug: '001-sample', file: '2026-05-22-001-sample.md' }] });

    const evidenceFile = callMcpTool('get_evidence', { path: '.osc/releases/2026-05-22-001-sample.md' }, { root, allowWrite: false });
    expect(evidenceFile).toMatchObject({ slug: '001-sample', file: '2026-05-22-001-sample.md' });
    expect(isSafeEvidenceRelativePath('2026-05-22-001-sample.md')).toBe(true);
    expect(isSafeEvidenceRelativePath('../secret.md')).toBe(false);
    expect(isSafeEvidenceRelativePath('..\\secret.md')).toBe(false);
    expect(isSafeEvidenceRelativePath('/tmp/secret.md')).toBe(false);
    expect(isSafeEvidenceRelativePath('D:\\secret.md')).toBe(false);
    expect(isSafeEvidenceRelativePath('\\\\server\\share\\secret.md')).toBe(false);

    const outside = join(root, '..', 'outside-secret.md');
    const symlinkedEvidence = join(root, '.osc/releases/2999-evil.md');
    const symlinkedSlugEvidence = join(root, '.osc/releases/2999-001-sample.md');
    const symlinkedPlan = join(root, '.osc/plans/done/999-evil.md');
    writeFileSync(outside, 'do not expose this file');
    let symlinkCreated = false;
    try {
      symlinkSync(outside, symlinkedEvidence);
      symlinkSync(outside, symlinkedSlugEvidence);
      symlinkSync(outside, symlinkedPlan);
      symlinkCreated = true;
    } catch {
      // Some platforms disable file symlink creation. The path-shape guard above still covers
      // cross-root strings; symlink-specific assertions run when the fixture can create one.
    }
    if (symlinkCreated) {
      expect(() => callMcpTool('get_evidence', { path: '.osc/releases/2999-evil.md' }, { root, allowWrite: false })).toThrow(McpJsonRpcError);
      expect(callMcpTool('list_evidence', { slug: 'evil' }, { root, allowWrite: false })).toMatchObject({ evidence: [] });
      expect(() => callMcpTool('get_evidence', { slug: 'evil' }, { root, allowWrite: false })).toThrow(McpJsonRpcError);
      const evidenceBySlug = callMcpTool('get_evidence', { slug: '001-sample' }, { root, allowWrite: false });
      expect((evidenceBySlug as { content: string }).content).toContain('Verified sample behavior.');
      expect((evidenceBySlug as { content: string }).content).not.toContain('do not expose this file');
      expect(() => callMcpTool('get_plan', { slug: '999-evil' }, { root, allowWrite: false })).toThrow(McpJsonRpcError);
      expect(callMcpTool('list_plans', { stage: 'done' }, { root, allowWrite: false })).toMatchObject({ plans: [] });
      expect(callMcpTool('search_plans', { query: 'do not expose' }, { root, allowWrite: false })).toMatchObject({ results: [] });
      const latestEvidence = readMcpResource('osc://releases/latest', { root });
      expect(latestEvidence.text).toContain('Verified sample behavior.');
      expect(latestEvidence.text).not.toContain('do not expose this file');
    }

    const search = callMcpTool('search_plans', { query: 'sample support' }, { root, allowWrite: false });
    expect(search).toMatchObject({ results: [{ slug: '001-sample', stage: 'active' }] });

    const amendments = callMcpTool('list_amendments', { slug: '001-sample' }, { root, allowWrite: false });
    expect(amendments).toMatchObject({ amendments: [{ file: '001-sample-amendment-1.md' }] });

    const status = callMcpTool('get_status', {}, { root, allowWrite: false });
    expect(status).toMatchObject({ mission: { defined: true }, plan_counts: { active: 1, backlog: 1, blocked: 0, done: 0 } });
  });

  it('enforces read-only mode for write tools with the MCP JSON-RPC application error code', () => {
    const root = scaffoldFixture();

    try {
      callMcpTool('create_plan', { slug: '003-write', stage: 'backlog' }, { root, allowWrite: false });
      throw new Error('expected read-only gate to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(McpJsonRpcError);
      expect((error as McpJsonRpcError).code).toBe(-32000);
      expect((error as Error).message).toBe('Write operations require --allow-write flag');
    }
  });

  it('lists and resolves osc:// resources without network access', () => {
    const root = scaffoldFixture();
    const resources = listMcpResources(root).map((resource) => resource.uri);

    expect(resources).toEqual(expect.arrayContaining([
      'osc://plans/active',
      'osc://plans/backlog',
      'osc://plans/done',
      'osc://plans/blocked',
      'osc://releases/latest',
      'osc://mission/goals',
      'osc://mission/changelog',
      'osc://rules',
      'osc://roadmap',
    ]));

    const activePlans = readMcpResource('osc://plans/active', { root });
    expect(JSON.parse(activePlans.text)).toMatchObject({ plans: [{ slug: '001-sample' }] });

    const latestEvidence = readMcpResource('osc://releases/latest', { root });
    expect(latestEvidence.text).toContain('Verified sample behavior.');

    const rules = readMcpResource('osc://rules', { root });
    expect(rules.text).toContain('Mission first');
  });

  it('refuses symlinked fixed markdown resources', () => {
    const root = scaffoldFixture();
    const outside = join(root, '..', 'resource-secret.md');
    writeFileSync(outside, 'do not expose this resource');

    let symlinkCreated = false;
    try {
      rmSync(join(root, 'ROADMAP.md'));
      rmSync(join(root, '.osc/RULES.md'));
      rmSync(join(root, 'MISSION.md'));
      symlinkSync(outside, join(root, 'ROADMAP.md'));
      symlinkSync(outside, join(root, '.osc/RULES.md'));
      symlinkSync(outside, join(root, 'MISSION.md'));
      symlinkCreated = true;
    } catch {
      // Some platforms disable file symlink creation.
    }

    if (symlinkCreated) {
      expect(() => readMcpResource('osc://roadmap', { root })).toThrow(McpJsonRpcError);
      expect(() => readMcpResource('osc://rules', { root })).toThrow(McpJsonRpcError);
      const mission = callMcpTool('get_mission', {}, { root, allowWrite: false });
      expect(mission).toMatchObject({ defined: false, goals: [], changelog: [] });
      expect(JSON.stringify(mission)).not.toContain('do not expose this resource');
    }
  });

  it('refuses evidence reads through a symlinked releases directory', () => {
    const root = scaffoldFixture();
    const outsideReleases = join(root, '..', 'outside-releases');
    mkdirSync(outsideReleases, { recursive: true });
    writeFileSync(join(outsideReleases, '2999-evil.md'), 'do not expose this release');

    let symlinkCreated = false;
    try {
      rmSync(join(root, '.osc/releases'), { recursive: true, force: true });
      symlinkSync(outsideReleases, join(root, '.osc/releases'));
      symlinkCreated = true;
    } catch {
      // Some platforms disable directory symlink creation.
    }

    if (symlinkCreated) {
      expect(callMcpTool('list_evidence', { slug: 'evil' }, { root, allowWrite: false })).toMatchObject({ evidence: [] });
      expect(() => callMcpTool('get_evidence', { path: '.osc/releases/2999-evil.md' }, { root, allowWrite: false })).toThrow(McpJsonRpcError);
      expect(() => readMcpResource('osc://releases/latest', { root })).toThrow(McpJsonRpcError);
    }
  });
});

describe('167 front-door MCP tools: get_handoff, analyze_loop, gate_loop', () => {
  it('compiles the handoff packet read-only and bounds max_chars', () => {
    const root = scaffoldFixture();

    const handoff = callMcpTool('get_handoff', {}, { root, allowWrite: false }) as { packet: string; summary: Record<string, unknown> };
    expect(handoff.packet).toContain('001-sample');
    expect(handoff.summary).toMatchObject({ schema: 'open-scaffold.resume.v1' });

    try {
      callMcpTool('get_handoff', { max_chars: 5 }, { root, allowWrite: false });
      throw new Error('expected max_chars bound to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(McpJsonRpcError);
      expect((error as McpJsonRpcError).code).toBe(-32602);
    }
  });

  it('includes compact ambient summaries in get_handoff and supports explicit session selection', () => {
    const root = scaffoldFixture();
    writeAmbientRecord(root, 'older.json', 'valid-claude-code.json', new Date('2026-06-13T10:00:00.000Z'));
    writeAmbientRecord(root, 'target-session.json', 'valid-codex.json', new Date('2026-06-13T11:00:00.000Z'));

    const handoff = callMcpTool('get_handoff', { ambient_session: 'target-session' }, { root, allowWrite: false }) as { packet: string; summary: Record<string, any> };
    const serialized = JSON.stringify(handoff);

    expect(handoff.packet).toContain('## Ambient capture');
    expect(handoff.packet).toContain('codex-session-1');
    expect(handoff.packet).not.toContain('claude-session-1');
    expect(handoff.summary.ambient_capture.records[0].session_id).toBe('codex-session-1');
    expect(serialized).not.toContain('codex cache-creation split unavailable');
  });

  it('analyzes a recorded loop without write access and reports the failing criterion', () => {
    const { root, loopDirRelative } = loopFixture();

    const analysis = callMcpTool('analyze_loop', { loop_dir: loopDirRelative }, { root, allowWrite: false }) as {
      loop: { attemptCount: number };
      acceptanceSummary: { currentPass: number; currentTotal: number; remainingFailures: string[] };
      recommendation: { action: string };
    };
    expect(analysis.loop.attemptCount).toBe(1);
    expect(analysis.acceptanceSummary).toMatchObject({ currentPass: 1, currentTotal: 2 });
    expect(analysis.acceptanceSummary.remainingFailures).toContain('AC2');
    expect(typeof analysis.recommendation.action).toBe('string');
  });

  it('rejects loop_dir escapes and missing loop directories with structured errors', () => {
    const { root } = loopFixture();

    try {
      callMcpTool('analyze_loop', { loop_dir: '../outside-loop' }, { root, allowWrite: false });
      throw new Error('expected loop_dir escape to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(McpJsonRpcError);
      expect((error as McpJsonRpcError).code).toBe(-32602);
    }

    try {
      callMcpTool('analyze_loop', { loop_dir: '.osc/evolution/missing-loop' }, { root, allowWrite: false });
      throw new Error('expected missing loop to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(McpJsonRpcError);
      expect((error as McpJsonRpcError).code).toBe(-32004);
    }
  });

  it('computes the gate checkpoint and honors an independent judge stop ruling', () => {
    const { root, loopDirRelative } = loopFixture();

    const checkpoint = callMcpTool('gate_loop', { loop_dir: loopDirRelative }, { root, allowWrite: false }) as {
      schema: string;
      retryAuthorized: { allow: boolean; mode: string; reason: string };
      judge: { present: boolean };
    };
    expect(checkpoint.schema).toBe('open-scaffold.evolution-judgment-checkpoint.v1');
    expect(checkpoint.judge.present).toBe(false);
    expect(typeof checkpoint.retryAuthorized.allow).toBe('boolean');

    const stopped = callMcpTool('gate_loop', {
      loop_dir: loopDirRelative,
      judge_action: 'stop_impossible',
      judge_impossible_acs: ['AC2'],
      judge_rationale: 'AC2 cannot pass against the recorded artifacts.',
    }, { root, allowWrite: false }) as {
      retryAuthorized: { allow: boolean; mode: string };
      judge: { present: boolean; action: string; impossibleAcs: string[] };
    };
    expect(stopped.judge).toMatchObject({ present: true, action: 'stop_impossible', impossibleAcs: ['AC2'] });
    expect(stopped.retryAuthorized.allow).toBe(false);
  });

  it('rejects judge details without a judge_action', () => {
    const { root, loopDirRelative } = loopFixture();

    try {
      callMcpTool('gate_loop', { loop_dir: loopDirRelative, judge_rationale: 'orphan rationale' }, { root, allowWrite: false });
      throw new Error('expected orphan judge_rationale to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(McpJsonRpcError);
      expect((error as McpJsonRpcError).code).toBe(-32602);
    }
  });
});

describe('Open Scaffold MCP JSON-RPC server', () => {
  it('handles initialize, tools/list, tools/call, resources/list, and malformed JSON', () => {
    const root = scaffoldFixture();
    const context = { root, allowWrite: false };

    const initialized = handleMcpJsonRpcLine('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{}}}', context);
    expect(initialized).toMatchObject({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2024-11-05', serverInfo: { name: 'open-scaffold-mcp' } } });
    expect((initialized as { result: { serverInfo: { version: string } } }).result.serverInfo.version).toMatch(/^\d+\.\d+\.\d+/);

    const unsupportedProtocol = handleMcpJsonRpcLine('{"jsonrpc":"2.0","id":5,"method":"initialize","params":{"protocolVersion":"2099-01-01","capabilities":{}}}', context);
    expect(unsupportedProtocol).toMatchObject({ jsonrpc: '2.0', id: 5, result: { protocolVersion: '2024-11-05' } });

    const tools = handleMcpJsonRpcLine('{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}', context);
    expect((tools as { result: { tools: Array<{ name: string }> } }).result.tools.map((tool) => tool.name)).toContain('get_plan');

    const writeDenied = handleMcpJsonRpcLine('{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"create_plan","arguments":{"slug":"003-write","stage":"backlog"}}}', context);
    expect(writeDenied).toMatchObject({ jsonrpc: '2.0', id: 3, error: { code: -32000, message: 'Write operations require --allow-write flag' } });

    const resources = handleMcpJsonRpcLine('{"jsonrpc":"2.0","id":4,"method":"resources/list","params":{}}', context);
    expect((resources as { result: { resources: Array<{ uri: string }> } }).result.resources.map((resource) => resource.uri)).toContain('osc://roadmap');

    const malformed = handleMcpJsonRpcLine('{not json', context);
    expect(malformed).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: -32700 } });

    const invalidId = handleMcpJsonRpcLine('{"jsonrpc":"2.0","id":{},"method":"tools/list","params":{}}', context);
    expect(invalidId).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: -32600 } });

    const nullId = handleMcpJsonRpcLine('{"jsonrpc":"2.0","id":null,"method":"tools/list","params":{}}', context);
    expect(nullId).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: -32600 } });
  });

  it('suppresses responses for notifications and handles JSON-RPC batches', () => {
    const root = scaffoldFixture();
    const context = { root, allowWrite: false };

    const notification = handleMcpJsonRpcLine('{"jsonrpc":"2.0","method":"notifications/initialized","params":{}}', context);
    expect(notification).toBeNull();

    const batch = handleMcpJsonRpcLine('[{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}},{"jsonrpc":"2.0","method":"notifications/initialized","params":{}},{"jsonrpc":"2.0","id":2,"method":"resources/list","params":{}}]', context);

    expect(Array.isArray(batch)).toBe(true);
    expect(batch).toHaveLength(2);
    expect((batch as Array<{ id: number; result: unknown }>)[0].id).toBe(1);
    expect((batch as Array<{ id: number; result: unknown }>)[1].id).toBe(2);
  });

  it('wires osc mcp serve --validate and osc-mcp --validate to local scaffold status output', () => {
    const root = scaffoldFixture();

    const validate = spawnSync(tsx, [cli, 'mcp', 'serve', '--validate'], { cwd: root, encoding: 'utf8' });
    expect(validate.status).toBe(0);
    expect(JSON.parse(validate.stdout)).toMatchObject({ plan_counts: { active: 1, backlog: 1 }, mission: { defined: true } });

    const aliasValidate = spawnSync(tsx, [mcpCli, '--validate'], { cwd: root, encoding: 'utf8' });
    expect(aliasValidate.status).toBe(0);
    expect(JSON.parse(aliasValidate.stdout)).toMatchObject({ plan_counts: { active: 1, backlog: 1 }, mission: { defined: true } });
  }, 20_000);

  it('responds over stdio with JSON-RPC envelopes', () => {
    const root = scaffoldFixture();
    const input = [
      '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{}}}',
      '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}',
      '',
    ].join('\n');

    const run = execFileSync(tsx, [cli, 'mcp', 'serve'], { cwd: root, input, encoding: 'utf8' });
    const lines = run.trim().split(/\r?\n/).map((line) => JSON.parse(line));

    expect(lines[0]).toMatchObject({ id: 1, result: { serverInfo: { name: 'open-scaffold-mcp' } } });
    expect(lines[1].result.tools.map((tool: { name: string }) => tool.name)).toContain('list_plans');
  }, 20_000);

  it('serves the documented first solo-agent calls over the osc-mcp stdio path', () => {
    const root = scaffoldFixture();
    const input = [
      '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{}}}',
      '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_status","arguments":{}}}',
      '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_handoff","arguments":{}}}',
      '',
    ].join('\n');

    const run = execFileSync(tsx, [mcpCli, '--repo', root], { cwd: repoRoot, input, encoding: 'utf8' });
    const lines = run.trim().split(/\r?\n/).map((line) => JSON.parse(line)) as Array<{
      id: number;
      result: {
        structuredContent?: unknown;
      };
    }>;

    expect(lines[0]).toMatchObject({ id: 1, result: {} });
    expect(lines[1].result.structuredContent).toMatchObject({
      mission: { defined: true },
      plan_counts: { active: 1, backlog: 1 },
    });
    expect(lines[2].result.structuredContent).toMatchObject({
      summary: { schema: 'open-scaffold.resume.v1' },
    });
    expect((lines[2].result.structuredContent as { packet: string }).packet).toContain('001-sample');
  }, 20_000);

  it('responds over stdio with MCP content-length frames', () => {
    const root = scaffoldFixture();
    const input = [
      framedMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {} } }),
      framedMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    ].join('');

    const run = execFileSync(tsx, [cli, 'mcp', 'serve'], { cwd: root, input, encoding: 'utf8' });
    const messages = parseFramedMessages(run) as Array<{ id: number; result: { serverInfo?: { name: string }; tools?: Array<{ name: string }> } }>;

    expect(messages[0]).toMatchObject({ id: 1, result: { serverInfo: { name: 'open-scaffold-mcp' } } });
    expect(messages[1].result.tools?.map((tool) => tool.name)).toContain('list_plans');
  }, 20_000);

  it('keeps MCP frame detection pending across split content-length headers', async () => {
    const root = scaffoldFixture();
    const frame = framedMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {} } });
    const output = await runStdioChunks(root, [frame.slice(0, 4), frame.slice(4, 17), frame.slice(17)]);
    const messages = parseFramedMessages(output) as Array<{ id: number; result: { serverInfo?: { name: string } } }>;

    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ id: 1, result: { serverInfo: { name: 'open-scaffold-mcp' } } });
  });
});

// This checker covers every keyword currently advertised in read output schemas.
// New keywords must gain checker support; silently ignoring them would hide regressions.
type ContractSchema = Record<string, unknown>;
type ContractRecord = Record<string, unknown>;

function isContractRecord(value: unknown): value is ContractRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertSupportedOutputSchema(schema: ContractSchema): void {
  const keywords = new Set(['type', 'properties', 'required', 'additionalProperties']);
  for (const keyword of Object.keys(schema)) {
    if (!keywords.has(keyword)) throw new Error(`Unsupported output-schema keyword: ${keyword}`);
  }
  if (!['object', 'array', 'string', 'boolean'].includes(String(schema.type))) {
    throw new Error(`Unsupported output-schema type: ${String(schema.type)}`);
  }
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean') {
    throw new Error('Unsupported additionalProperties schema');
  }
  if (schema.required !== undefined && (!Array.isArray(schema.required) || schema.required.some((key) => typeof key !== 'string'))) {
    throw new Error('Unsupported required schema');
  }
  if (schema.properties !== undefined) {
    if (!isContractRecord(schema.properties)) throw new Error('Unsupported properties schema');
    for (const property of Object.values(schema.properties)) {
      if (!isContractRecord(property)) throw new Error('Unsupported property schema');
      assertSupportedOutputSchema(property);
    }
  }
}

function outputContractErrors(schema: ContractSchema, value: unknown, path = '$'): string[] {
  assertSupportedOutputSchema(schema);
  const matchesType = schema.type === 'object' ? isContractRecord(value)
    : schema.type === 'array' ? Array.isArray(value)
      : typeof value === schema.type;
  if (!matchesType) return [`${path}: type ${String(schema.type)}`];
  if (!isContractRecord(value)) return [];
  const properties = (schema.properties ?? {}) as Record<string, ContractSchema>;
  const errors: string[] = [];
  for (const key of (schema.required ?? []) as string[]) {
    if (!Object.hasOwn(value, key)) errors.push(`${path}.${key}: required`);
  }
  for (const [key, entry] of Object.entries(value)) {
    if (Object.hasOwn(properties, key)) errors.push(...outputContractErrors(properties[key], entry, `${path}.${key}`));
    else if (schema.additionalProperties === false) errors.push(`${path}.${key}: additionalProperties`);
  }
  return errors;
}

function treeSnapshot(root: string): Record<string, string> {
  const entries: Record<string, string> = {};
  const walk = (directory: string, prefix: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(directory, entry.name);
      const key = `${prefix}${entry.name}`;
      if (entry.isDirectory()) {
        entries[`${key}/`] = 'directory';
        walk(path, `${key}/`);
      } else if (entry.isFile()) entries[key] = createHash('sha256').update(readFileSync(path)).digest('hex');
      else throw new Error(`Unexpected non-regular fixture entry: ${key}`);
    }
  };
  walk(root, '');
  return entries;
}

function maintainedSourceSnapshot(): Record<string, Record<string, string>> {
  return Object.fromEntries(['src', 'packages/runtime-omx/src'].map((root) => [root, treeSnapshot(join(repoRoot, root))]));
}

function withReadContractFixture(check: (context: { root: string; allowWrite: boolean }, loopDir: string) => void): void {
  const { root, loopDirRelative } = loopFixture();
  const fixtureBefore = treeSnapshot(root);
  const sourceBefore = maintainedSourceSnapshot();
  try {
    check({ root, allowWrite: false }, loopDirRelative);
  } finally {
    try {
      expect(treeSnapshot(root)).toEqual(fixtureBefore);
      expect(maintainedSourceSnapshot()).toEqual(sourceBefore);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
}

function serializedRpc(context: { root: string; allowWrite: boolean }, method: string, params: ContractRecord): ContractRecord {
  const response = JSON.parse(JSON.stringify(handleMcpJsonRpcLine(JSON.stringify({ jsonrpc: '2.0', id: 201, method, params }), context))) as ContractRecord;
  expect(response).toMatchObject({ jsonrpc: '2.0', id: 201 });
  return response;
}

function advertisedReadSchemas(context: { root: string; allowWrite: boolean }): Map<string, ContractSchema> {
  const response = serializedRpc(context, 'tools/list', {});
  expect(response).not.toHaveProperty('error');
  const result = response.result as { tools: Array<{ name: string; outputSchema?: ContractSchema }> };
  return new Map(result.tools.filter((tool) => tool.outputSchema !== undefined).map((tool) => [tool.name, tool.outputSchema as ContractSchema]));
}

function serializedToolReply(context: { root: string; allowWrite: boolean }, name: string, args: ContractRecord): ContractRecord {
  const response = serializedRpc(context, 'tools/call', { name, arguments: args });
  expect(response, JSON.stringify(response)).not.toHaveProperty('error');
  const result = response.result as { content: Array<{ type: string; text: string }>; structuredContent: ContractRecord };
  expect(result.content).toHaveLength(1);
  expect(result.content[0].type).toBe('text');
  expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
  return result.structuredContent;
}

const readContractCalls: Array<{ name: string; args: ContractRecord }> = [
  { name: 'list_plans', args: {} },
  { name: 'get_plan', args: { slug: '001-sample' } },
  { name: 'get_mission', args: {} },
  { name: 'list_evidence', args: { slug: '001-sample' } },
  { name: 'get_evidence', args: { slug: '001-sample' } },
  { name: 'get_status', args: {} },
  { name: 'search_plans', args: { query: 'MCP' } },
  { name: 'list_amendments', args: { slug: '001-sample' } },
  { name: 'get_handoff', args: {} },
  { name: 'get_shift', args: {} },
  { name: 'analyze_loop', args: { loop_dir: '.osc/evolution/001-sample-loop' } },
  { name: 'gate_loop', args: { loop_dir: '.osc/evolution/001-sample-loop' } },
];

describe('MCP read output contracts at the serialized JSON-RPC boundary', () => {
  it.each(readContractCalls)('validates the actual $name reply', ({ name, args }) => {
    withReadContractFixture((context) => {
      const schemas = advertisedReadSchemas(context);
      expect([...schemas.keys()].sort()).toEqual(readContractCalls.map((call) => call.name).sort());
      const reply = serializedToolReply(context, name, args);
      expect(outputContractErrors(schemas.get(name) as ContractSchema, reply), JSON.stringify({ name, reply })).toEqual([]);
    });
  });

  it.each(readContractCalls)('preserves required-only $name compatibility and rejects boundary mutations', ({ name, args }) => {
    withReadContractFixture((context) => {
      const schema = advertisedReadSchemas(context).get(name) as ContractSchema;
      const reply = serializedToolReply(context, name, args);
      const required = schema.required as string[];
      const legacy = Object.fromEntries(required.map((key) => [key, reply[key]]));
      expect(outputContractErrors(schema, legacy)).toEqual([]);
      expect(outputContractErrors(schema, { ...legacy, __unexpected_output: true })).toContain('$.__unexpected_output: additionalProperties');
      for (const key of required) {
        const missing = { ...legacy };
        delete missing[key];
        expect(outputContractErrors(schema, missing)).toContain(`$.${key}: required`);
      }
      for (const [key, property] of Object.entries(schema.properties as Record<string, ContractSchema>)) {
        expect(outputContractErrors(schema, { ...legacy, [key]: null })).toContain(`$.${key}: type ${String(property.type)}`);
      }
    });
  });

  it.each(['missing', 'unset'])('validates the serialized mission %s state', (state) => {
    withReadContractFixture((context) => {
      const missionPath = join(context.root, 'MISSION.md');
      const original = readFileSync(missionPath);
      try {
        if (state === 'missing') rmSync(missionPath);
        else writeFileSync(missionPath, '# Mission\n\n<!-- mission:unset -->\n');
        const reply = serializedToolReply(context, 'get_mission', {});
        expect(reply.defined).toBe(false);
        expect(typeof reply.reason).toBe('string');
        if (state === 'unset') expect(reply.path).toBe('MISSION.md');
        else expect(reply).not.toHaveProperty('path');
        expect(outputContractErrors(advertisedReadSchemas(context).get('get_mission') as ContractSchema, reply), JSON.stringify({ state, reply })).toEqual([]);
      } finally {
        writeFileSync(missionPath, original);
      }
    });
  });

  it('validates a serialized judge-present checkpoint', () => {
    withReadContractFixture((context, loopDir) => {
      const reply = serializedToolReply(context, 'gate_loop', {
        loop_dir: loopDir,
        judge_action: 'stop_impossible',
        judge_impossible_acs: ['AC2'],
        judge_rationale: 'The recorded AC2 cannot pass.',
      });
      expect(reply.judge).toMatchObject({ present: true, action: 'stop_impossible', impossibleAcs: ['AC2'] });
      expect(reply.retryAuthorized).toMatchObject({ allow: false });
      expect(outputContractErrors(advertisedReadSchemas(context).get('gate_loop') as ContractSchema, reply), JSON.stringify(reply)).toEqual([]);
    });
  });

  it('fails fast for unsupported schema keywords, including absent optional properties', () => {
    expect(() => outputContractErrors({ type: 'string', minLength: 1 }, 'x')).toThrow('Unsupported output-schema keyword: minLength');
    expect(() => outputContractErrors({ type: 'object', properties: { absent: { type: 'array', items: { type: 'string' } } } }, {})).toThrow('Unsupported output-schema keyword: items');
    expect(outputContractErrors({ type: 'object' }, [])).toEqual(['$: type object']);
    expect(outputContractErrors({ type: 'array' }, {})).toEqual(['$: type array']);
  });

  it('rejects sibling-prefix escapes through JSON-RPC and preserves the fixture and sibling', () => {
    withReadContractFixture((context) => {
      const sibling = `${context.root}-outside`;
      mkdirSync(sibling);
      writeFileSync(join(sibling, 'sentinel.txt'), 'unchanged sibling');
      const before = treeSnapshot(sibling);
      try {
        for (const name of ['analyze_loop', 'gate_loop']) {
          expect(serializedRpc(context, 'tools/call', { name, arguments: { loop_dir: sibling } })).toMatchObject({ error: { code: -32602 } });
        }
        expect(serializedRpc(context, 'tools/call', { name: 'get_evidence', arguments: { path: join(sibling, 'sentinel.txt') } })).toMatchObject({ error: { code: -32602 } });
        expect(treeSnapshot(sibling)).toEqual(before);
      } finally {
        rmSync(sibling, { recursive: true, force: true });
      }
    });
  });

  it('supports opt-in compact get_handoff (<= 6000 UTF-8 bytes) while preserving full default/true responses and rejecting invalid types', () => {
    const dir = mkdtempSync(join(tmpdir(), 'osc-mcp-compact-'));
    try {
      execFileSync('git', ['init', '-b', 'feat/mr-review'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'ignore' });
      writeFileSync(join(dir, 'MISSION.md'), '# Mission\n\nEnterprise repo mission.\n', 'utf8');
      mkdirSync(join(dir, '.osc/plans/done'), { recursive: true });
      mkdirSync(join(dir, '.osc/releases'), { recursive: true });
      for (let i = 1; i <= 186; i += 1) {
        const slug = `${String(i).padStart(3, '0')}-slice-record`;
        writeFileSync(join(dir, `.osc/plans/done/${slug}.md`), `# Plan: ${slug}\n\n## Status\n\ndone\n`, 'utf8');
      }
      for (let i = 1; i <= 159; i += 1) {
        writeFileSync(join(dir, `.osc/releases/2026-12-07-${String(i).padStart(3, '0')}-slice.md`), '# Evidence\n', 'utf8');
      }
      execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'seed 186/159'], { cwd: dir, stdio: 'ignore' });

      const ctx = { root: dir, allowWrite: false };
      // Invalid include_history types -> -32602
      for (const bad of ['false', 1, null, []]) {
        expect(serializedRpc(ctx, 'tools/call', { name: 'get_handoff', arguments: { include_history: bad } })).toMatchObject({ error: { code: -32602 } });
      }

      // Default (omitted) and explicit true preserve full >5 history and pretty-printed content[0].text
      for (const args of [{ max_chars: 600 }, { max_chars: 600, include_history: true }]) {
        const raw = handleMcpJsonRpcLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_handoff', arguments: args } }), ctx) as { result: { content: Array<{ text: string }>; structuredContent: { summary: { work_done: { done_slices: string[]; evidence: string[] } } } } };
        expect(raw.result.content[0].text).toContain('\n  ');
        expect(JSON.parse(raw.result.content[0].text)).toEqual(raw.result.structuredContent);
        expect(raw.result.structuredContent.summary.work_done.done_slices).toHaveLength(186);
        expect(raw.result.structuredContent.summary.work_done.evidence).toHaveLength(159);
      }

      // Compact include_history:false on 186/159 scale fixture -> <= 6000 UTF-8 bytes
      const compactBare = handleMcpJsonRpcLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_handoff', arguments: { max_chars: 600, include_history: false } } }), ctx) as { result: { content: Array<{ text: string }>; structuredContent: { summary: { work_done: { done_slices: string[]; evidence: string[]; done_slices_total: number; evidence_total: number; history_truncated: boolean } } } } };
      expect(Buffer.byteLength(JSON.stringify(compactBare), 'utf8')).toBeLessThanOrEqual(6000);
      expect(compactBare.result.content[0].text).not.toContain('\n  ');
      expect(JSON.parse(compactBare.result.content[0].text)).toEqual(compactBare.result.structuredContent);
      expect(compactBare.result.structuredContent.summary.work_done).toMatchObject({
        done_slices: ['182-slice-record', '183-slice-record', '184-slice-record', '185-slice-record', '186-slice-record'],
        done_slices_total: 186,
        evidence_total: 159,
        history_truncated: true,
      });

      // Populated 2A-style fixture (shift + active check receipt with verbose output_tail) -> STILL <= 6000 UTF-8 bytes, omits output_tail only on compact call
      mkdirSync(join(dir, '.osc/shifts'), { recursive: true });
      writeFileSync(join(dir, '.osc/handover.md'), '# Shift\n\n## State\n\nSlice ready for MR review\n\n## Next Step\n\nAwait MR approval\n', 'utf8');
      execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'add handover'], { cwd: dir, stdio: 'ignore' });
      execFileSync(join(repoRoot, 'node_modules/.bin/tsx'), [join(repoRoot, 'src/cli.ts'), 'check', '--', 'node', '-e', 'console.log("verbose-tail-".repeat(40))'], { cwd: dir, stdio: 'ignore' });

      const fullPop = handleMcpJsonRpcLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_handoff', arguments: { max_chars: 600, include_history: true } } }), ctx) as { result: { structuredContent: { summary: { observed_checks: Array<{ output_tail?: string }> } } } };
      expect(fullPop.result.structuredContent.summary.observed_checks[0]?.output_tail).toContain('verbose-tail-');

      const compactPop = handleMcpJsonRpcLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_handoff', arguments: { max_chars: 600, include_history: false } } }), ctx) as { result: { content: Array<{ text: string }>; structuredContent: { summary: { observed_checks: Array<Record<string, unknown>> } } } };
      expect(Buffer.byteLength(JSON.stringify(compactPop), 'utf8')).toBeLessThanOrEqual(6000);
      expect(compactPop.result.structuredContent.summary.observed_checks[0]).not.toHaveProperty('output_tail');
      expect(JSON.parse(compactPop.result.content[0].text)).toEqual(compactPop.result.structuredContent);

      // Flag by itself ({ include_history: false } WITHOUT max_chars) must ALSO stay <= 6000 UTF-8 bytes
      const compactFlagOnly = handleMcpJsonRpcLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_handoff', arguments: { include_history: false } } }), ctx) as { result: { content: Array<{ text: string }>; structuredContent: Record<string, unknown> } };
      expect(Buffer.byteLength(JSON.stringify(compactFlagOnly), 'utf8')).toBeLessThanOrEqual(6000);
      expect(JSON.parse(compactFlagOnly.result.content[0].text)).toEqual(compactFlagOnly.result.structuredContent);

      // Populated overflow fixture (186 done + 159 evidence + 1 check + 2x197-char decisions + 2x197-char dead ends) -> STILL <= 6000 UTF-8 bytes while preserving totals and shift path
      const longItem = (label: string) => `${label}: ${'x'.repeat(197 - label.length - 2)}`;
      writeFileSync(
        join(dir, '.osc/handover.md'),
        [
          '# Shift', '', '## State', '', 'Slice ready for MR review with detailed state notes', '',
          '## Decisions', '', `- ${longItem('decision-1')}`, `- ${longItem('decision-2')}`, '',
          '## Dead Ends', '', `- ${longItem('deadend-1')}`, `- ${longItem('deadend-2')}`, '',
          '## Next Step', '', 'Await MR approval and merge candidate release', '',
        ].join('\n'),
        'utf8',
      );
      const compactHeavy = handleMcpJsonRpcLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_handoff', arguments: { include_history: false } } }), ctx) as {
        result: {
          content: Array<{ text: string }>;
          structuredContent: { summary: { work_done: { done_slices_total: number; evidence_total: number; history_truncated: boolean }; shift_handover?: { path: string } } };
        };
      };
      expect(Buffer.byteLength(JSON.stringify(compactHeavy), 'utf8')).toBeLessThanOrEqual(6000);
      expect(JSON.parse(compactHeavy.result.content[0].text)).toEqual(compactHeavy.result.structuredContent);
      expect(compactHeavy.result.structuredContent.summary.work_done).toMatchObject({
        done_slices_total: 186,
        evidence_total: 159,
        history_truncated: true,
      });
      expect(compactHeavy.result.structuredContent.summary.shift_handover?.path).toBe('.osc/handover.md');

      // Adding 5 long multi-byte UTF-8 modified dirty paths to the populated 186/159 fixture must STILL stay <= 6000 UTF-8 bytes
      for (let i = 1; i <= 5; i += 1) {
        const utf8File = `src-utf8-${i}-${'日本語ファイル名テストデータ確認用'.repeat(2)}.txt`;
        writeFileSync(join(dir, utf8File), `v1-${i}\n`, 'utf8');
      }
      execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'add utf8 files'], { cwd: dir, stdio: 'ignore' });
      for (let i = 1; i <= 5; i += 1) {
        const utf8File = `src-utf8-${i}-${'日本語ファイル名テストデータ確認用'.repeat(2)}.txt`;
        writeFileSync(join(dir, utf8File), `v2-modified-${i}\n`, 'utf8');
      }
      const compactUtf8Dirty = handleMcpJsonRpcLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_handoff', arguments: { include_history: false } } }), ctx) as {
        result: {
          content: Array<{ text: string }>;
          structuredContent: { summary: { work_done: { done_slices_total: number; evidence_total: number; history_truncated: boolean }; shift_handover?: { path: string } } };
        };
      };
      expect(Buffer.byteLength(JSON.stringify(compactUtf8Dirty), 'utf8')).toBeLessThanOrEqual(6000);
      expect(JSON.parse(compactUtf8Dirty.result.content[0].text)).toEqual(compactUtf8Dirty.result.structuredContent);
      expect(compactUtf8Dirty.result.structuredContent.summary.work_done).toMatchObject({
        done_slices_total: 186,
        evidence_total: 159,
        history_truncated: true,
      });
      expect(compactUtf8Dirty.result.structuredContent.summary.shift_handover?.path).toBe('.osc/handover.md');

      // Adding a valid ~804-byte, 4-component UTF-8 branch name on top of the 186/159 + 5 UTF-8 dirty paths fixture STILL stays <= 6000 UTF-8 bytes
      const seg = '日本語ブランチ名テスト確認用データ処理検証計画進行中'.repeat(2); // 150 UTF-8 bytes
      const hugeUtf8Branch = `feat/${seg}/${seg}/${seg}/${seg}`;
      expect(Buffer.byteLength(hugeUtf8Branch, 'utf8')).toBeGreaterThan(600);
      execFileSync('git', ['checkout', '-b', hugeUtf8Branch], { cwd: dir, stdio: 'ignore' });
      const compactHugeBranch = handleMcpJsonRpcLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_handoff', arguments: { include_history: false } } }), ctx) as {
        result: {
          content: Array<{ text: string }>;
          structuredContent: { summary: { work_done: { done_slices_total: number; evidence_total: number; history_truncated: boolean }; shift_handover?: { path: string } } };
        };
      };
      expect(Buffer.byteLength(JSON.stringify(compactHugeBranch), 'utf8')).toBeLessThanOrEqual(6000);
      expect(JSON.parse(compactHugeBranch.result.content[0].text)).toEqual(compactHugeBranch.result.structuredContent);
      expect(compactHugeBranch.result.structuredContent.summary.work_done).toMatchObject({
        done_slices_total: 186,
        evidence_total: 159,
        history_truncated: true,
      });
      expect(compactHugeBranch.result.structuredContent.summary.shift_handover?.path).toBe('.osc/handover.md');

      // Real repository tree (with full real-length 186+ done slugs, 159+ evidence paths, and active plan) stays <= 6000 UTF-8 bytes
      for (const realArgs of [{ include_history: false }, { max_chars: 600, include_history: false }]) {
        const realCompact = handleMcpJsonRpcLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_handoff', arguments: realArgs } }), { root: repoRoot, allowWrite: false }) as { result: { content: Array<{ text: string }>; structuredContent: Record<string, unknown> } };
        expect(Buffer.byteLength(JSON.stringify(realCompact), 'utf8')).toBeLessThanOrEqual(6000);
        expect(JSON.parse(realCompact.result.content[0].text)).toEqual(realCompact.result.structuredContent);
      }

      // Unrelated tools keep pretty-printed content[0].text
      const statusRaw = handleMcpJsonRpcLine(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_status', arguments: {} } }), ctx) as { result: { content: Array<{ text: string }> } };
      expect(statusRaw.result.content[0].text).toContain('\n  ');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('preserves v0.36.0 closed 3-key get_shift schema and isolates off-branch, detached, and non-git check receipts', () => {
    const pinnedV036Schema: ContractSchema = {
      type: 'object',
      additionalProperties: false,
      required: ['shift', 'observed_git', 'observed_checks'],
      properties: {
        shift: { type: 'object' },
        observed_git: { type: 'object' },
        observed_checks: { type: 'array' },
      },
    };
    const dir = mkdtempSync(join(tmpdir(), 'osc-mcp-shift-matrix-'));
    const nonGit = mkdtempSync(join(tmpdir(), 'osc-mcp-nongit-'));
    try {
      execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'ignore' });
      mkdirSync(join(dir, '.osc/shifts'), { recursive: true });
      writeFileSync(join(dir, '.osc/handover.md'), '# Shift\n\n## State\n\nMain default note\n', 'utf8');
      writeFileSync(join(dir, '.osc/.gitignore'), 'state/\n', 'utf8');
      execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });

      // Seed distinct branch B note via CLI so slug hash matches resolveShiftTarget exactly
      execFileSync(join(repoRoot, 'node_modules/.bin/tsx'), [join(repoRoot, 'src/cli.ts'), 'handover', '--branch', 'feat/other-shift', '--state', 'Branch B distinct state'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['checkout', '-b', 'feat/mr-review'], { cwd: dir, stdio: 'ignore' });
      execFileSync(join(repoRoot, 'node_modules/.bin/tsx'), [join(repoRoot, 'src/cli.ts'), 'check', '--', 'node', '-e', 'console.log("branch-a-check")'], { cwd: dir, stdio: 'ignore' });

      const ctx = { root: dir, allowWrite: false };
      // 1. Omitted branch on feat/mr-review (fallback note + on-branch checks)
      const onBranch = serializedToolReply(ctx, 'get_shift', {}) as { shift: Record<string, unknown>; observed_checks: unknown[] };
      expect(outputContractErrors(pinnedV036Schema, onBranch)).toEqual([]);
      expect(onBranch.shift).toMatchObject({ requested_branch: null, observed_branch: 'feat/mr-review', note_source: 'default_fallback', checks_scope: 'checked_out_branch', checks_note: null });
      expect(onBranch.observed_checks).toHaveLength(1);

      // 2. Off-branch request for feat/other-shift (distinct branch_file + ZERO leaked checks)
      const offBranchDistinct = serializedToolReply(ctx, 'get_shift', { branch: 'feat/other-shift' }) as { shift: Record<string, unknown>; observed_checks: unknown[] };
      expect(outputContractErrors(pinnedV036Schema, offBranchDistinct)).toEqual([]);
      expect(offBranchDistinct.shift).toMatchObject({ requested_branch: 'feat/other-shift', observed_branch: 'feat/mr-review', note_source: 'branch_file', checks_scope: 'unavailable_off_branch' });
      expect(offBranchDistinct.observed_checks).toEqual([]);

      // 3. Off-branch request for missing branch note -> default_fallback + ZERO leaked checks
      const offBranchMissing = serializedToolReply(ctx, 'get_shift', { branch: 'feat/no-note' }) as { shift: Record<string, unknown>; observed_checks: unknown[] };
      expect(outputContractErrors(pinnedV036Schema, offBranchMissing)).toEqual([]);
      expect(offBranchMissing.shift).toMatchObject({ requested_branch: 'feat/no-note', observed_branch: 'feat/mr-review', note_source: 'default_fallback', checks_scope: 'unavailable_off_branch' });
      expect(offBranchMissing.observed_checks).toEqual([]);

      // 4. Default branch (main) direct read
      execFileSync('git', ['checkout', 'main'], { cwd: dir, stdio: 'ignore' });
      const onMain = serializedToolReply(ctx, 'get_shift', {}) as { shift: Record<string, unknown>; observed_checks: unknown[] };
      expect(outputContractErrors(pinnedV036Schema, onMain)).toEqual([]);
      expect(onMain.shift).toMatchObject({ requested_branch: null, observed_branch: 'main', note_source: 'default_direct', checks_scope: 'checked_out_branch' });
      expect(onMain.observed_checks).toEqual([]);

      // 5. Detached HEAD with omitted branch (no named-branch leak!) and explicit branch (unavailable_off_branch)
      execFileSync('git', ['checkout', '--detach', 'feat/mr-review'], { cwd: dir, stdio: 'ignore' });
      const detachedOmitted = serializedToolReply(ctx, 'get_shift', {}) as { shift: Record<string, unknown>; observed_checks: unknown[] };
      expect(outputContractErrors(pinnedV036Schema, detachedOmitted)).toEqual([]);
      expect(detachedOmitted.shift).toMatchObject({ requested_branch: null, observed_branch: null, note_source: 'default_direct', checks_scope: 'detached_head' });
      expect(detachedOmitted.observed_checks).toEqual([]);
      const detachedExplicit = serializedToolReply(ctx, 'get_shift', { branch: 'feat/mr-review' }) as { shift: Record<string, unknown>; observed_checks: unknown[] };
      expect(detachedExplicit.shift).toMatchObject({ requested_branch: 'feat/mr-review', observed_branch: null, checks_scope: 'unavailable_off_branch' });
      expect(detachedExplicit.observed_checks).toEqual([]);

      // 6. Non-git directory -> no_git, empty checks
      mkdirSync(join(nonGit, '.osc'), { recursive: true });
      writeFileSync(join(nonGit, '.osc/handover.md'), '# Shift\n\n## State\n\nOffline note\n', 'utf8');
      const nonGitRes = serializedToolReply({ root: nonGit, allowWrite: false }, 'get_shift', {}) as { shift: Record<string, unknown>; observed_checks: unknown[] };
      expect(outputContractErrors(pinnedV036Schema, nonGitRes)).toEqual([]);
      expect(nonGitRes.shift).toMatchObject({ requested_branch: null, observed_branch: null, note_source: 'default_direct', checks_scope: 'no_git' });
      expect(nonGitRes.observed_checks).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(nonGit, { recursive: true, force: true });
    }
  });
});
