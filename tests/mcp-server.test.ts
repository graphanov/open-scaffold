import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { initializeCleanScaffold } from '../src/init.js';
import { handleMcpJsonRpcLine, renderMcpValidationStatus, runMcpStdioServer } from '../src/mcp-server.js';
import { callMcpTool, listMcpTools } from '../src/mcp-tools.js';
import { runObservedCheck, writeShiftHandover } from '../src/shift.js';
import { packageVersion } from '../src/version.js';

const repoRoot = resolve(import.meta.dirname, '..');
const tsx = join(repoRoot, 'node_modules/.bin/tsx');
const cli = join(repoRoot, 'src/cli.ts');

const tempDirs: string[] = [];

function createGitFixture(branch = 'main'): string {
  const dir = mkdtempSync(join(tmpdir(), 'osc-mcp-v040-'));
  tempDirs.push(dir);
  execFileSync('git', ['init', '-b', branch], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.test'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'ignore' });
  writeFileSync(join(dir, 'index.js'), 'export const value = 1;\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
  initializeCleanScaffold({ target: dir, instructions: 'none', skill: 'none' });
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('MCP server (v0.40.0 strictly 3-tool read-only bridge)', () => {
  it('exposes strictly get_handoff, get_shift, and get_status with no resources or write tools', () => {
    const dir = createGitFixture();
    const tools = listMcpTools();
    expect(tools.map((t) => t.name)).toEqual(['get_handoff', 'get_shift', 'get_status']);

    const initResp = handleMcpJsonRpcLine(
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }),
      { root: dir },
    ) as { result: { capabilities: Record<string, unknown>; serverInfo: { version: string } } };
    expect(initResp.result.capabilities).toEqual({ tools: {} });
    expect(initResp.result.serverInfo.version).toBe(packageVersion());

    for (const retiredMethod of ['resources/list', 'resources/read']) {
      const resp = handleMcpJsonRpcLine(
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: retiredMethod, params: {} }),
        { root: dir },
      ) as { error: { code: number } };
      expect(resp.error.code, retiredMethod).toBe(-32601);
    }

    for (const retiredTool of [
      'list_plans',
      'get_plan',
      'get_mission',
      'list_evidence',
      'get_evidence',
      'search_plans',
      'list_amendments',
      'analyze_loop',
      'gate_loop',
      'create_plan',
      'amend_plan',
      'close_plan',
      'create_evidence',
    ]) {
      const resp = handleMcpJsonRpcLine(
        JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: retiredTool, arguments: {} } }),
        { root: dir },
      ) as { error: { code: number; message: string } };
      expect(resp.error.code, retiredTool).toBe(-32601);
      expect(resp.error.message, retiredTool).toContain('Unknown MCP tool');
    }

    const allowWriteCli = spawnSync(tsx, [cli, 'mcp', 'serve', '--repo', dir, '--allow-write'], { encoding: 'utf8' });
    expect(allowWriteCli.status).toBe(2);
    expect(allowWriteCli.stderr).toContain('--allow-write was retired in v0.40.0');
  });

  it('defaults get_handoff to compact <= 6,000 byte wire output and supports opt-in include_history: true', () => {
    const dir = createGitFixture('feat/compact-wire');
    writeFileSync(join(dir, '.osc', 'context.md'), '# Project Context\n\n## Constraints\n\n- Keep latency under 50ms.\n', 'utf8');
    writeShiftHandover(dir, {
      state: 'Implemented streaming retry parser across 4 modules. '.repeat(6),
      decisions: ['D1', 'D2', 'D3', 'D4', 'D5', 'D6'].map((d) => `${d}: ${'rationale '.repeat(25)}`),
      deadEnds: ['E1', 'E2', 'E3', 'E4', 'E5'].map((e) => `${e}: ${'dead end '.repeat(25)}`),
      nextStep: 'Verify timeout handling under load.',
    });
    // Create noisy dirty files and verbose check output to stress compact wire cap
    for (let i = 0; i < 20; i += 1) writeFileSync(join(dir, `dirty-${i}.txt`), `content-${i}\n`, 'utf8');
    runObservedCheck(dir, [process.execPath, '-e', 'console.log("line\\n".repeat(40))']);

    const defaultResp = handleMcpJsonRpcLine(
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_handoff', arguments: {} } }),
      { root: dir },
    ) as { result: { content: Array<{ text: string }>; structuredContent: { packet: string; summary: Record<string, any> } } };
    const defaultBytes = Buffer.byteLength(JSON.stringify(defaultResp), 'utf8');
    expect(defaultBytes).toBeLessThanOrEqual(6000);
    expect(JSON.parse(defaultResp.result.content[0].text)).toEqual(defaultResp.result.structuredContent);
    expect(defaultResp.result.structuredContent.summary.observed_checks?.[0]?.output_tail).toBeUndefined();

    // Default compact handoff preserves .osc/context.md constraints for fileless hosts when they fit under 6 KB
    const cleanDir = createGitFixture('feat/keep-constraints');
    writeFileSync(join(cleanDir, '.osc', 'context.md'), '# Project Context\n\n## Constraints\n\n- Never break PCI masking.\n', 'utf8');
    writeShiftHandover(cleanDir, { state: 'Ready', nextStep: 'Ship' });
    const withConstraints = handleMcpJsonRpcLine(
      JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'get_handoff', arguments: {} } }),
      { root: cleanDir },
    ) as { result: { structuredContent: { packet: string } } };
    expect(Buffer.byteLength(JSON.stringify(withConstraints), 'utf8')).toBeLessThanOrEqual(6000);
    expect(withConstraints.result.structuredContent.packet).toContain('Never break PCI masking.');

    // Budget accounts for the actual request ID (3,500-char string ID still stays <= 6,000 bytes; impossible 5,950-char ID fails closed)
    const longId = 'r'.repeat(3500);
    const longIdResp = handleMcpJsonRpcLine(
      JSON.stringify({ jsonrpc: '2.0', id: longId, method: 'tools/call', params: { name: 'get_handoff', arguments: {} } }),
      { root: cleanDir },
    ) as { id: string; result?: unknown; error?: unknown };
    expect(longIdResp.id).toBe(longId);
    expect(longIdResp.result).toBeDefined();
    expect(Buffer.byteLength(JSON.stringify(longIdResp), 'utf8')).toBeLessThanOrEqual(6000);

    const hugeIdResp = handleMcpJsonRpcLine(
      JSON.stringify({ jsonrpc: '2.0', id: 'x'.repeat(5950), method: 'tools/call', params: { name: 'get_handoff', arguments: {} } }),
      { root: cleanDir },
    ) as { id: null; error: { code: number; message: string } };
    expect(hugeIdResp.id).toBeNull();
    expect(hugeIdResp.error.code).toBe(-32600);
    expect(hugeIdResp.error.message).toContain('wire limit');
    expect(Buffer.byteLength(JSON.stringify(hugeIdResp), 'utf8')).toBeLessThanOrEqual(6000);

    // Default compact handoff preserves project constraints even with six detailed decisions
    const sixDecisionDir = createGitFixture('feat/six-decisions');
    writeFileSync(join(sixDecisionDir, '.osc', 'context.md'), '# Project Context\n\n## Constraints\n\n- Never weaken dual-control signing.\n', 'utf8');
    writeShiftHandover(sixDecisionDir, {
      state: 'Completed ledger reversal implementation across core handlers.',
      decisions: ['D1', 'D2', 'D3', 'D4', 'D5', 'D6'].map((d) => `${d}: Chose append-only audit event entry for compliance reconciliation.`),
      nextStep: 'Run integration tests and open PR.',
    });
    const sixDecResp = handleMcpJsonRpcLine(
      JSON.stringify({ jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'get_handoff', arguments: {} } }),
      { root: sixDecisionDir },
    ) as { result: { structuredContent: { packet: string } } };
    expect(sixDecResp.result.structuredContent.packet).toContain('Never weaken dual-control signing.');
    expect(Buffer.byteLength(JSON.stringify(sixDecResp), 'utf8')).toBeLessThanOrEqual(5976);

    // Explicit null arguments are rejected with -32602 (never silently treated as omitted)
    for (const [tool, badArgs] of [
      ['get_shift', { branch: null }],
      ['get_handoff', { max_chars: null }],
      ['get_handoff', { ambient_session: null }],
      ['get_handoff', { include_history: null }],
      ['get_shift', null],
    ] as const) {
      const nullResp = handleMcpJsonRpcLine(
        JSON.stringify({ jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: tool, arguments: badArgs } }),
        { root: cleanDir },
      ) as { error: { code: number } };
      expect(nullResp.error.code, `${tool} ${JSON.stringify(badArgs)}`).toBe(-32602);
    }

    // Closed input schema enforcement rejects undeclared arguments (such as retired `plan`)
    const retiredArg = handleMcpJsonRpcLine(
      JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'get_handoff', arguments: { plan: '001-old' } } }),
      { root: cleanDir },
    ) as { error: { code: number; message: string } };
    expect(retiredArg.error.code).toBe(-32602);
    expect(retiredArg.error.message).toContain('Unknown argument for get_handoff: plan');

    const fullResp = handleMcpJsonRpcLine(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'get_handoff', arguments: { include_history: true } },
      }),
      { root: dir },
    ) as { result: { content: Array<{ text: string }>; structuredContent: { summary: Record<string, any> } } };
    expect(fullResp.result.content[0].text).toContain('\n  ');
    expect(fullResp.result.structuredContent.summary.observed_checks?.[0]?.output_tail).toContain('line');

    const badType = handleMcpJsonRpcLine(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'get_handoff', arguments: { include_history: 'false' } },
      }),
      { root: dir },
    ) as { error: { code: number } };
    expect(badType.error.code).toBe(-32602);
  });

  it('preserves closed 3-key get_shift schema and strict off-branch, detached-HEAD, and non-Git check isolation', () => {
    const dir = createGitFixture('feat/active-work');
    runObservedCheck(dir, [process.execPath, '-e', 'process.exit(0)']);
    writeShiftHandover(dir, { state: 'Active work state', nextStep: 'Continue active work' });
    writeShiftHandover(dir, { branch: 'feat/other-shift', state: 'Other branch state', nextStep: 'Resume other branch' });

    const shiftDef = listMcpTools().find((t) => t.name === 'get_shift');
    expect(shiftDef?.outputSchema).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: ['shift', 'observed_git', 'observed_checks'],
    });

    // On-branch call sees checkout-local receipt
    const onBranch = callMcpTool('get_shift', {}, { root: dir }) as Record<string, any>;
    expect(Object.keys(onBranch).sort()).toEqual(['observed_checks', 'observed_git', 'shift']);
    expect(onBranch.shift.checks_scope).toBe('checked_out_branch');
    expect(onBranch.shift.note_source).toBe('branch_file');
    expect(onBranch.observed_checks).toHaveLength(1);

    // Off-branch call reads other branch note and omits checkout-local checks
    const offBranch = callMcpTool('get_shift', { branch: 'feat/other-shift' }, { root: dir }) as Record<string, any>;
    expect(offBranch.shift.requested_branch).toBe('feat/other-shift');
    expect(offBranch.shift.observed_branch).toBe('feat/active-work');
    expect(offBranch.shift.note_source).toBe('branch_file');
    expect(offBranch.shift.checks_scope).toBe('unavailable_off_branch');
    expect(offBranch.shift.sections.state).toBe('Other branch state');
    expect(offBranch.observed_checks).toEqual([]);

    // Detached HEAD omits named-branch receipts
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
    execFileSync('git', ['checkout', '--detach', sha], { cwd: dir, stdio: 'ignore' });
    const detached = callMcpTool('get_shift', {}, { root: dir }) as Record<string, any>;
    expect(detached.shift.checks_scope).toBe('detached_head');
    expect(detached.observed_checks).toEqual([]);

    // Non-Git directory reports no_git
    const nonGit = mkdtempSync(join(tmpdir(), 'osc-mcp-nongit-'));
    tempDirs.push(nonGit);
    initializeCleanScaffold({ target: nonGit, instructions: 'none', skill: 'none' });
    const noGit = callMcpTool('get_shift', {}, { root: nonGit }) as Record<string, any>;
    expect(noGit.shift.checks_scope).toBe('no_git');
    expect(noGit.observed_checks).toEqual([]);
  });

  it('returns accurate Gear 1 workspace status via get_status and --validate over stdio framed/line transports', async () => {
    const dir = createGitFixture('feat/status-check');
    writeShiftHandover(dir, { state: 'Initial shift', nextStep: 'Run checks' });
    runObservedCheck(dir, [process.execPath, '-e', 'process.exit(0)']);
    writeShiftHandover(dir, { state: 'Ready', nextStep: 'Ship' });
    mkdirSync(join(dir, '.osc/state/ambient'), { recursive: true });
    writeFileSync(join(dir, '.osc/state/ambient/s1.json'), '{}', 'utf8');

    const status = JSON.parse(renderMcpValidationStatus(dir)) as Record<string, any>;
    expect(status.schema).toBe('open-scaffold.status.v1');
    expect(status.initialized).toBe(true);
    expect(status.context.present).toBe(true);
    expect(status.shift_handover.present).toBe(true);
    expect(status.observed_git.branch).toBe('feat/status-check');
    expect(status.checks.total).toBe(1);
    expect(status.checks.handover_only_changed).toBe(1);
    expect(status.ambient_captures.count).toBe(1);

    // Content-Length framed transport round-trip
    const input = new PassThrough();
    const output = new PassThrough();
    let rawOut = '';
    output.on('data', (chunk) => {
      rawOut += chunk.toString('utf8');
    });
    const req = JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'get_status', arguments: {} } });
    input.end(`Content-Length: ${Buffer.byteLength(req, 'utf8')}\r\n\r\n${req}`);
    await runMcpStdioServer({ root: dir }, input, output);
    expect(rawOut).toContain('Content-Length:');
    const body = rawOut.split('\r\n\r\n')[1];
    const parsed = JSON.parse(body) as { id: number; result: { structuredContent: { checks: { total: number } } } };
    expect(parsed.id).toBe(7);
    expect(parsed.result.structuredContent.checks.total).toBe(1);

    // Streaming UTF-8 line transport preserves multi-byte characters split across chunk boundaries
    const lineIn = new PassThrough();
    const lineOut = new PassThrough();
    let lineRaw = '';
    lineOut.on('data', (chunk) => {
      lineRaw += chunk.toString('utf8');
    });
    const utf8Line = Buffer.from(
      `${JSON.stringify({ jsonrpc: '2.0', id: 'req-é-1', method: 'tools/call', params: { name: 'get_status', arguments: {} } })}\n`,
      'utf8',
    );
    const splitAt = utf8Line.indexOf(0xc3) + 1;
    lineIn.write(utf8Line.subarray(0, splitAt));
    lineIn.end(utf8Line.subarray(splitAt));
    await runMcpStdioServer({ root: dir }, lineIn, lineOut);
    const decoded = JSON.parse(lineRaw.trim()) as { id: string };
    expect(decoded.id).toBe('req-é-1');

    // Verify ACTUAL wire bytes written to stdio stream <= 6,000 bytes in BOTH framed and newline modes
    const sendStream = async (reqObj: Record<string, unknown>, framed: boolean): Promise<Buffer> => {
      const streamIn = new PassThrough();
      const streamOut = new PassThrough();
      const chunks: Buffer[] = [];
      streamOut.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')));
      const rawReq = JSON.stringify(reqObj);
      streamIn.end(framed ? `Content-Length: ${Buffer.byteLength(rawReq, 'utf8')}\r\n\r\n${rawReq}` : `${rawReq}\n`);
      await runMcpStdioServer({ root: dir }, streamIn, streamOut);
      return Buffer.concat(chunks);
    };

    for (const framed of [true, false]) {
      const compactWire = await sendStream({ jsonrpc: '2.0', id: 'w'.repeat(3500), method: 'tools/call', params: { name: 'get_handoff', arguments: {} } }, framed);
      expect(compactWire.length, `compact framed=${framed}`).toBeLessThanOrEqual(6000);
      const errWire = await sendStream({ jsonrpc: '2.0', id: 'x'.repeat(5950), method: 'tools/call', params: { name: 'get_handoff', arguments: {} } }, framed);
      expect(errWire.length, `oversized-id error framed=${framed}`).toBeLessThanOrEqual(6000);
      const bodyStr = framed ? errWire.toString('utf8').split('\r\n\r\n')[1] : errWire.toString('utf8').trim();
      const errParsed = JSON.parse(bodyStr) as { id: null; error: { code: number } };
      expect(errParsed.id).toBeNull();
      expect(errParsed.error.code).toBe(-32600);

      // Accepted 3,598-char ID + huge 2,500-char unknown argument name MUST still stay <= 6,000 actual wire bytes while preserving ID
      const maxId = 'z'.repeat(3598);
      const hugeArgKey = 'k'.repeat(2500);
      const valErrWire = await sendStream(
        { jsonrpc: '2.0', id: maxId, method: 'tools/call', params: { name: 'get_handoff', arguments: { [hugeArgKey]: true } } },
        framed,
      );
      expect(valErrWire.length, `validation error framed=${framed}`).toBeLessThanOrEqual(6000);
      const valBody = framed ? valErrWire.toString('utf8').split('\r\n\r\n')[1] : valErrWire.toString('utf8').trim();
      const valParsed = JSON.parse(valBody) as { id: string; error: { code: number; message: string } };
      expect(valParsed.id).toBe(maxId);
      expect(valParsed.error.code).toBe(-32602);

      // Control-character-heavy error message (6x JSON escape expansion) + accepted 3,598-char ID stays <= 6,000 actual wire bytes
      const ctrlKey = '\u0007'.repeat(600);
      const ctrlErrWire = await sendStream(
        { jsonrpc: '2.0', id: maxId, method: ctrlKey, params: {} },
        framed,
      );
      expect(ctrlErrWire.length, `control-char error framed=${framed}`).toBeLessThanOrEqual(6000);
      const ctrlBody = framed ? ctrlErrWire.toString('utf8').split('\r\n\r\n')[1] : ctrlErrWire.toString('utf8').trim();
      const ctrlParsed = JSON.parse(ctrlBody) as { id: string; error: { code: number } };
      expect(ctrlParsed.id).toBe(maxId);
      expect(ctrlParsed.error.code).toBe(-32601);
    }
  });
});
