import { describe, expect, it } from 'vitest';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import {
  CAPTURE_FORMATS,
  CaptureUsageError,
  buildAmbientTrustReport,
  captureRecord,
  defaultOutPath,
  detectFormat,
  isCaptureFormat,
  renderAmbientTrustReport,
  sanitizeReportString,
  verifyAmbientRecordText,
  writeCaptureRecord,
} from '../src/capture.js';
import { AmbientObserved, AmbientUsage, ambientDigest, buildTranscriptWorkRecord } from '../src/ambient.js';
import { redactSecrets } from '../src/redaction.js';

const fixtures = resolve(import.meta.dirname, 'fixtures/capture');
const claudeFixture = join(fixtures, 'claude-code.jsonl');
const codexFixture = join(fixtures, 'codex.jsonl');
const genericFixture = join(fixtures, 'generic.jsonl');
const malformedFixture = join(fixtures, 'malformed.jsonl');
const recordFixtures = resolve(fixtures, 'records');

function observed(path: string, format?: 'claude-code' | 'codex' | 'jsonl-generic') {
  const result = captureRecord({ transcriptPath: path, format });
  return { result, observed: result.record.observed as Record<string, any>, runtime: result.record.runtime as Record<string, any> };
}

describe('capture format registry', () => {
  it('exposes exactly the v1 formats', () => {
    expect([...CAPTURE_FORMATS]).toEqual(['claude-code', 'codex', 'jsonl-generic']);
    expect(isCaptureFormat('codex')).toBe(true);
    expect(isCaptureFormat('aider')).toBe(false);
  });
});

describe('claude-code parser', () => {
  it('extracts turns, summed usage, tool census, and files from the contract shape', () => {
    const { result, observed: o, runtime } = observed(claudeFixture, 'claude-code');

    expect(result.record.schema).toBe('osc.ambient-work-record.v1');
    expect(result.record.source).toBe('transcript-extraction');
    expect(runtime.adapter).toBe('claude-code-transcript');
    expect(runtime.spawned).toBe(false);
    expect(o.assistant_turns).toBe(3);
    expect(o.user_events).toBe(2);
    // usage is per-turn in claude-code, so the parser sums across turns.
    expect(o.usage).toEqual({
      input_tokens: 2800,
      output_tokens: 870,
      cache_creation_input_tokens: 4000,
      cache_read_input_tokens: 10400,
    });
    expect(runtime.tokenTotal).toBe(2800 + 870 + 4000 + 10400);
    expect(o.tool_calls).toEqual({ Read: 1, Edit: 1, Bash: 1 });
    expect(o.files_touched).toEqual(['src/fetch.ts']);
    expect(o.started_at).toBe('2026-06-13T10:00:00.000Z');
    expect(o.ended_at).toBe('2026-06-13T10:00:20.000Z');
    expect(o.final_message_claim_words).toEqual(['complete']);
  });
  it('accumulates split final-message text before digesting and claim sniffing', () => {
    const finalText = 'Blocked first half; complete second half.';
    const rawText = [
      JSON.stringify({ type: 'assistant', timestamp: '2026-06-13T10:00:00.000Z', message: { role: 'assistant', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: 'Earlier turn.' }] } }),
      JSON.stringify({ type: 'assistant', timestamp: '2026-06-13T10:00:01.000Z', message: { role: 'assistant', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: 'Blocked first half; ' }, { type: 'text', text: 'complete second half.' }] } }),
    ].join('\n');

    const record = captureRecord({ transcriptPath: 'inline-claude', format: 'claude-code', rawText });
    const observedRecord = record.record.observed as Record<string, any>;

    expect(observedRecord.assistant_turns).toBe(2);
    expect(observedRecord.final_message_digest).toBe(ambientDigest(redactSecrets(finalText)));
    expect(observedRecord.final_message_claim_words).toEqual(['blocked', 'complete']);
  });
});

describe('codex parser', () => {
  it('extracts turns, last cumulative token total, tool census, and files', () => {
    const { result, observed: o, runtime } = observed(codexFixture, 'codex');

    expect(runtime.adapter).toBe('codex-rollout');
    expect(runtime.spawned).toBe(false);
    expect(o.assistant_turns).toBe(1);
    expect(o.user_events).toBe(1);
    // codex token_count is cumulative: the parser takes the LAST event, not a sum.
    expect(o.usage.input_tokens).toBe(5200);
    expect(o.usage.output_tokens).toBe(340);
    expect(o.usage.cache_read_input_tokens).toBe(1500);
    // codex has no cache-creation split: recorded null with a note, never invented.
    expect(o.usage.cache_creation_input_tokens).toBeNull();
    expect(o.usage.total_tokens).toBe(5750);
    expect(o.notes.some((note: string) => note.includes('total_tokens is authoritative'))).toBe(true);
    expect(runtime.tokenTotal).toBe(5750);
    expect(o.tool_calls.shell).toBe(1);
    expect(o.tool_calls['mcp:open_scaffold.get_handoff']).toBe(1);
    expect(o.files_touched).toEqual(['src/helper.ts']);
    expect(o.final_message_claim_words).toEqual(['done']);
    expect(o.started_at).toBe('2026-06-13T11:00:00.000Z');
    expect(o.ended_at).toBe('2026-06-13T11:00:12.000Z');
  });

  it('records null token usage with a note when no token_count event exists', () => {
    const record = captureRecord({
      transcriptPath: 'inline-codex',
      format: 'codex',
      rawText: '{"timestamp":"2026-06-13T11:00:00.000Z","type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"hi"}]}}',
    });
    const o = record.record.observed as Record<string, any>;
    expect(o.usage.input_tokens).toBeNull();
    expect((record.record.runtime as Record<string, any>).tokenTotal).toBeNull();
    expect(o.notes.some((note: string) => note.includes('no codex token_count event found'))).toBe(true);
  });

  it('extracts real inner tool names and workspace-relative patched files from Codex 0.146 custom_tool_call exec scripts', () => {
    const rawText = [
      JSON.stringify({ timestamp: '2026-12-07T16:35:29.399Z', type: 'session_meta', payload: { id: 'codex-0146', cwd: '/tmp/work/ledger-svc', cli_version: '0.146.0' } }),
      JSON.stringify({
        timestamp: '2026-12-07T16:35:30.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          name: 'exec',
          input: 'const p = await tools.update_plan({plan:[]});\nconst r = await tools.exec_command({cmd:"git status"});\ntext(r.output);',
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-07T16:36:10.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'call_exec_patch_1',
          name: 'exec',
          input:
            'const patch = "*** Begin Patch\\n*** Update File: /tmp/work/ledger-svc/src/ledger.mjs\\n@@\\n+const fake = tools.not_a_real_call();\\n*** Update File: /tmp/work/ledger-svc/test/ledger.test.mjs\\n@@\\n+ok();\\n*** Add File: /tmp/work/ledger-svc/MR_DESCRIPTION.md\\n+# Notes\\n*** End Patch";\ntext(await tools.apply_patch(patch));',
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-07T16:36:11.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call_output',
          call_id: 'call_exec_patch_1',
          output: [{ type: 'input_text', text: 'Script completed\nWall time 0.1 seconds\nOutput:\n' }, { type: 'input_text', text: '{}' }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-07T16:36:40.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'call_direct_patch_2',
          name: 'apply_patch',
          input: '*** Begin Patch\n*** Delete File: /tmp/work/ledger-svc/old.mjs\n*** Move to: /tmp/work/ledger-svc/src/moved.mjs\n*** End Patch',
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-07T16:36:41.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call_output',
          call_id: 'call_direct_patch_2',
          output: '{"status":"ok"}',
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-07T16:36:50.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          name: 'custom_reader',
          input: JSON.stringify({ file_path: '/Users/alice/private/secret.txt' }),
        },
      }),
    ].join('\n');

    const result = captureRecord({ transcriptPath: 'codex-0146.jsonl', detect: true, rawText });
    expect(result.format).toBe('codex');
    const o = result.record.observed as Record<string, any>;
    expect(o.tool_calls).toEqual({
      update_plan: 1,
      exec_command: 1,
      apply_patch: 2,
      custom_reader: 1,
    });
    expect(o.tool_calls.custom_tool_call).toBeUndefined();
    expect(o.tool_calls.not_a_real_call).toBeUndefined();
    expect(o.files_touched).toEqual([
      '/[local-path-redacted]',
      'MR_DESCRIPTION.md',
      'old.mjs',
      'src/ledger.mjs',
      'src/moved.mjs',
      'test/ledger.test.mjs',
    ]);

    const trust = buildAmbientTrustReport(result.record, 'codex-0146.json');
    expect(trust.transcript_observed.tool_census).toEqual([
      { name: 'apply_patch', count: 2 },
      { name: 'custom_reader', count: 1 },
      { name: 'exec_command', count: 1 },
      { name: 'update_plan', count: 1 },
    ]);
    expect(trust.transcript_observed.files_touched.samples).toEqual([
      'MR_DESCRIPTION.md',
      'old.mjs',
      'src/ledger.mjs',
      'src/moved.mjs',
      'test/ledger.test.mjs',
    ]);
    expect(trust.transcript_observed.files_touched.redacted_local_path_count).toBe(1);
    expect(o.notes).toContain('codex exec custom_tool_call inner tool counts inferred from exec source text.');
  });

  it('enforces Windows/POSIX workspace containment, preserves apostrophe/backslash filenames, parses comments/templates, and omits printed or failed patches', () => {
    const rawText = [
      JSON.stringify({ timestamp: '2026-12-07T16:40:00.000Z', type: 'session_meta', payload: { id: 'codex-hardening', cwd: 'D:\\work\\ledger', cli_version: '0.146.0' } }),
      // Commented tool call ignored; template-literal interpolation counted; printed patch example NOT treated as touched file
      JSON.stringify({
        timestamp: '2026-12-07T16:40:05.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'call-1',
          name: 'exec',
          input:
            '// tools.update_plan({plan:[]});\n' +
            '/* tools.ignored_block(); */\n' +
            'console.log("*** Begin Patch\\n*** Add File: D:\\\\work\\\\ledger\\\\printed-example.md\\n*** End Patch");\n' +
            'const msg = `out=${await tools.exec_command({cmd:"npm test"})}`;\n',
        },
      }),
      // Successful apply_patch with apostrophe filename, \new path segment, external C: drive path, and parent traversal
      JSON.stringify({
        timestamp: '2026-12-07T16:40:10.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'call-2',
          name: 'exec',
          input:
            'const p = "*** Begin Patch\\n*** Update File: D:\\\\work\\\\ledger\\\\docs\\\\O\'Brien.md\\n*** Add File: D:\\\\work\\\\ledger\\\\src\\\\new\\\\file.ts\\n*** Update File: C:\\\\corp\\\\secret.pem\\n*** Update File: ..\\\\..\\\\outside.txt\\n*** End Patch";\n' +
            'text(await tools.apply_patch(p));',
        },
      }),
      JSON.stringify({ timestamp: '2026-12-07T16:40:11.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'call-2', output: '{"status":"ok"}' } }),
      // Direct apply_patch that FAILS -> must be omitted from confirmed files_touched
      JSON.stringify({
        timestamp: '2026-12-07T16:40:15.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'call-3',
          name: 'apply_patch',
          input: '*** Begin Patch\n*** Update File: D:\\work\\ledger\\missing-file.ts\n*** End Patch',
        },
      }),
      JSON.stringify({ timestamp: '2026-12-07T16:40:16.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'call-3', output: 'apply_patch verification failed: No such file' } }),
    ].join('\n');

    const result = captureRecord({ transcriptPath: 'codex-win.jsonl', detect: true, rawText });
    const o = result.record.observed as Record<string, any>;
    expect(o.tool_calls).toEqual({ exec_command: 1, apply_patch: 2 });
    expect(o.tool_calls.update_plan).toBeUndefined();
    expect(o.tool_calls.ignored_block).toBeUndefined();
    expect(o.files_touched).toEqual(['/[local-path-redacted]', '/[local-path-redacted]', "docs/O'Brien.md", 'src/new/file.ts']);
    expect(o.notes).toContain('omitted failed apply_patch target(s) from files_touched.');

    // Verifier independently suppresses drive-qualified Windows paths if fed directly
    const directTrust = buildAmbientTrustReport(
      {
        ...result.record,
        observed: { ...o, files_touched: ["docs/O'Brien.md", 'C:/corp/keys.pem', 'D:\\work\\outside.txt'] },
      },
      'direct-win.json',
    );
    expect(directTrust.transcript_observed.files_touched.samples).toEqual(["docs/O'Brien.md"]);
    expect(directTrust.transcript_observed.files_touched.suppressed_count).toBe(2);
  });

  it('redacts drive-rooted and absent-cwd absolute paths, preserves UNC workspace & distinct counts, distinguishes interrupted/nested patches, and handles regexes & variable reassignment', () => {
    // 1. Drive-rooted \team\outside.md and drive-relative D:outside.md under D:/work/sample are redacted;
    //    drive-rooted \work\sample\src\inside.ts resolves inside workspace
    const winDriveRaw = [
      JSON.stringify({ timestamp: '2026-12-07T17:00:00.000Z', type: 'session_meta', payload: { id: 'win-root', cwd: 'D:/work/sample' } }),
      JSON.stringify({
        timestamp: '2026-12-07T17:00:01.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'c-win-1',
          name: 'apply_patch',
          input: '*** Begin Patch\n*** Update File: \\team\\outside.md\n*** Update File: D:relative-other.md\n*** Update File: \\work\\sample\\src\\inside.ts\n*** End Patch',
        },
      }),
      JSON.stringify({ timestamp: '2026-12-07T17:00:02.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'c-win-1', output: 'ok' } }),
    ].join('\n');
    const winRes = captureRecord({ transcriptPath: 'win-root.jsonl', format: 'codex', rawText: winDriveRaw });
    const winObs = winRes.record.observed as Record<string, any>;
    expect(winObs.files_touched).toEqual(['/[local-path-redacted]', '/[local-path-redacted]', 'src/inside.ts']);
    const winTrust = buildAmbientTrustReport(winRes.record, 'win-root.json');
    expect(winTrust.transcript_observed.files_touched.samples).toEqual(['src/inside.ts']);
    expect(winTrust.transcript_observed.files_touched.redacted_local_path_count).toBe(2);

    // 2. Absent cwd redacts absolute paths (like /mnt/project-fixture/item.md) instead of storing verbatim
    const noCwdRaw = [
      JSON.stringify({ timestamp: '2026-12-07T17:01:00.000Z', type: 'response_item', payload: { type: 'function_call', name: 'read_file', call_id: 'c-nc-1', arguments: JSON.stringify({ file_path: '/mnt/project-fixture/item.md' }) } }),
      JSON.stringify({ timestamp: '2026-12-07T17:01:01.000Z', type: 'response_item', payload: { type: 'function_call', name: 'read_file', call_id: 'c-nc-2', arguments: JSON.stringify({ file_path: '/mnt/project-fixture/second.md' }) } }),
    ].join('\n');
    const noCwdRes = captureRecord({ transcriptPath: 'no-cwd.jsonl', format: 'codex', rawText: noCwdRaw });
    const noCwdObs = noCwdRes.record.observed as Record<string, any>;
    expect(noCwdObs.files_touched).toEqual(['/[local-path-redacted]', '/[local-path-redacted]']);
    expect(JSON.stringify(noCwdRes.record)).not.toContain('project-fixture');

    // 3. Same-workspace UNC files stay distinct & relative; external UNC files keep distinct counts; POSIX backslashes stay literal
    const uncRaw = [
      JSON.stringify({ timestamp: '2026-12-07T17:02:00.000Z', type: 'session_meta', payload: { id: 'unc-ws', cwd: '\\\\fileserver\\eng\\repo' } }),
      JSON.stringify({ timestamp: '2026-12-07T17:02:01.000Z', type: 'response_item', payload: { type: 'function_call', name: 'read_file', call_id: 'u1', arguments: JSON.stringify({ file_path: '\\\\fileserver\\eng\\repo\\src\\a.ts' }) } }),
      JSON.stringify({ timestamp: '2026-12-07T17:02:02.000Z', type: 'response_item', payload: { type: 'function_call', name: 'read_file', call_id: 'u2', arguments: JSON.stringify({ file_path: '\\\\fileserver\\eng\\repo\\src\\b.ts' }) } }),
      JSON.stringify({ timestamp: '2026-12-07T17:02:03.000Z', type: 'response_item', payload: { type: 'function_call', name: 'read_file', call_id: 'u3', arguments: JSON.stringify({ file_path: '\\\\other\\share\\x.txt' }) } }),
      JSON.stringify({ timestamp: '2026-12-07T17:02:04.000Z', type: 'response_item', payload: { type: 'function_call', name: 'read_file', call_id: 'u4', arguments: JSON.stringify({ file_path: '\\\\other\\share\\y.txt' }) } }),
    ].join('\n');
    const uncObs = captureRecord({ transcriptPath: 'unc.jsonl', format: 'codex', rawText: uncRaw }).record.observed as Record<string, any>;
    expect(uncObs.files_touched).toEqual(['/[local-path-redacted]', '/[local-path-redacted]', 'src/a.ts', 'src/b.ts']);

    const posixBsRaw = [
      JSON.stringify({ timestamp: '2026-12-07T17:02:10.000Z', type: 'session_meta', payload: { id: 'posix-bs', cwd: '/work/repo' } }),
      JSON.stringify({ timestamp: '2026-12-07T17:02:11.000Z', type: 'response_item', payload: { type: 'function_call', name: 'read_file', call_id: 'p1', arguments: JSON.stringify({ file_path: 'dir/file\\literal.md' }) } }),
    ].join('\n');
    const posixBsObs = captureRecord({ transcriptPath: 'posix-bs.jsonl', format: 'codex', rawText: posixBsRaw }).record.observed as Record<string, any>;
    expect(posixBsObs.files_touched).toEqual(['dir/file\\literal.md']);

    // 4. Interrupted patch (no output) is NOT reported as confirmed; multi-step failed exec preserves explicit confirmed output and marks ambiguous patch unknown
    const patchStatesRaw = [
      JSON.stringify({ timestamp: '2026-12-07T17:03:00.000Z', type: 'session_meta', payload: { id: 'patch-states', cwd: '/repo' } }),
      JSON.stringify({
        timestamp: '2026-12-07T17:03:01.000Z',
        type: 'response_item',
        payload: { type: 'custom_tool_call', call_id: 'call-interrupted', name: 'apply_patch', input: '*** Begin Patch\n*** Add File: /repo/never-confirmed.md\n+x\n*** End Patch' },
      }),
      JSON.stringify({
        timestamp: '2026-12-07T17:03:02.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'call-multi-confirm',
          name: 'exec',
          input: 'text(await tools.apply_patch("*** Begin Patch\\n*** Update File: /repo/confirmed-first.md\\n*** End Patch"));\nawait tools.exec_command({cmd:"false"});',
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-07T17:03:03.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call_output',
          call_id: 'call-multi-confirm',
          output: [{ type: 'input_text', text: 'Script failed\nSuccess. Updated the following files:\nM /repo/confirmed-first.md\nError: command exited 1' }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-07T17:03:04.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'call-multi-ambig',
          name: 'exec',
          input: 'await tools.apply_patch("*** Begin Patch\\n*** Update File: /repo/ambiguous.md\\n*** End Patch");\nawait tools.exec_command({cmd:"false"});',
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-07T17:03:05.000Z',
        type: 'response_item',
        payload: { type: 'custom_tool_call_output', call_id: 'call-multi-ambig', output: [{ type: 'input_text', text: 'Error: command exited 1' }] },
      }),
    ].join('\n');
    const patchRes = captureRecord({ transcriptPath: 'patch-states.jsonl', format: 'codex', rawText: patchStatesRaw });
    const patchObs = patchRes.record.observed as Record<string, any>;
    expect(patchObs.files_touched).toEqual(['confirmed-first.md']);
    expect(patchObs.patch_outcomes).toEqual({ attempted: 3, confirmed: 1, failed: 0, unknown: 2 });
    const patchTrust = buildAmbientTrustReport(patchRes.record, 'patch-states.json');
    expect(patchTrust.transcript_observed.tool_count_fidelity).toBe('inferred_from_exec_source');
    expect(patchTrust.transcript_observed.fidelity_notes).toContain('tool-counts-inferred-from-exec-source');
    expect(patchTrust.transcript_observed.fidelity_notes).toContain('patch-edits-unconfirmed=2');
    expect(patchTrust.transcript_observed.patch_outcomes).toEqual({ attempted: 3, confirmed: 1, failed: 0, unknown: 2 });

    // 5. JS regex literals do not emit phantom calls; reassigned/dynamic patch variables never keep stale targets
    const jsEdgeRaw = [
      JSON.stringify({ timestamp: '2026-12-07T17:04:00.000Z', type: 'session_meta', payload: { id: 'js-edge', cwd: '/repo' } }),
      JSON.stringify({
        timestamp: '2026-12-07T17:04:01.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'call-js-1',
          name: 'exec',
          input:
            'const re = /tools\\.apply_patch\\(/g;\n' +
            'let p = "*** Begin Patch\\n*** Update File: /repo/old.md\\n*** End Patch";\n' +
            'p = "*** Begin Patch\\n*** Update File: /repo/new.md\\n*** End Patch";\n' +
            'await tools.apply_patch(p);\n' +
            'let dyn = "*** Begin Patch\\n*** Update File: /repo/stale.md\\n*** End Patch";\n' +
            'dyn = computePatch();\n' +
            'await tools.apply_patch(dyn);\n',
        },
      }),
      JSON.stringify({ timestamp: '2026-12-07T17:04:02.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'call-js-1', output: 'ok' } }),
    ].join('\n');
    const jsObs = captureRecord({ transcriptPath: 'js-edge.jsonl', format: 'codex', rawText: jsEdgeRaw }).record.observed as Record<string, any>;
    expect(jsObs.tool_calls).toEqual({ apply_patch: 2 });
    expect(jsObs.files_touched).toEqual(['new.md']);

    // 6. Yielded exec + wait failure, direct aborted/ambiguous responses, absent-cwd Windows traversal,
    //    turn cwd changes, Windows case deduplication, and verifier fidelity/totals enforcement
    const yieldAbortRaw = [
      JSON.stringify({ timestamp: '2026-12-07T17:05:00.000Z', type: 'session_meta', payload: { id: 'yield-abort', cwd: '/repo' } }),
      // Exec yields cell-fail, later wait reports apply_patch verification failed
      JSON.stringify({
        timestamp: '2026-12-07T17:05:01.000Z',
        type: 'response_item',
        payload: { type: 'custom_tool_call', call_id: 'cy-1', name: 'exec', input: 'await tools.apply_patch("*** Begin Patch\\n*** Update File: /repo/yielded-fail.md\\n*** End Patch");' },
      }),
      JSON.stringify({ timestamp: '2026-12-07T17:05:02.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'cy-1', output: 'Script yielded (cell_id: cell-fail)' } }),
      JSON.stringify({ timestamp: '2026-12-07T17:05:03.000Z', type: 'response_item', payload: { type: 'custom_tool_call', call_id: 'cw-1', name: 'wait', input: JSON.stringify({ cell_id: 'cell-fail' }) } }),
      JSON.stringify({ timestamp: '2026-12-07T17:05:04.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'cw-1', output: 'apply_patch verification failed: mismatch' } }),
      // Exec yields cell-ok, later wait confirms Script completed
      JSON.stringify({
        timestamp: '2026-12-07T17:05:05.000Z',
        type: 'response_item',
        payload: { type: 'custom_tool_call', call_id: 'cy-2', name: 'exec', input: 'await tools.apply_patch("*** Begin Patch\\n*** Update File: /repo/yielded-ok.md\\n*** End Patch");' },
      }),
      JSON.stringify({ timestamp: '2026-12-07T17:05:06.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'cy-2', output: '{"status":"yielded","cell_id":"cell-ok"}' } }),
      JSON.stringify({ timestamp: '2026-12-07T17:05:07.000Z', type: 'response_item', payload: { type: 'custom_tool_call', call_id: 'cw-2', name: 'wait', input: '{"cell_id":"cell-ok"}' } }),
      JSON.stringify({
        timestamp: '2026-12-07T17:05:08.000Z',
        type: 'response_item',
        payload: { type: 'custom_tool_call_output', call_id: 'cw-2', output: [{ type: 'input_text', text: 'Script completed\nWall time 0.1s\nOutput:\n' }, { type: 'input_text', text: '{}' }] },
      }),
      // Direct apply_patch aborted -> failed; ambiguous prose -> unknown
      JSON.stringify({
        timestamp: '2026-12-07T17:05:09.000Z',
        type: 'response_item',
        payload: { type: 'custom_tool_call', call_id: 'ca-1', name: 'apply_patch', input: '*** Begin Patch\n*** Update File: /repo/aborted.md\n*** End Patch' },
      }),
      JSON.stringify({ timestamp: '2026-12-07T17:05:10.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'ca-1', output: 'aborted' } }),
      JSON.stringify({
        timestamp: '2026-12-07T17:05:11.000Z',
        type: 'response_item',
        payload: { type: 'custom_tool_call', call_id: 'cu-1', name: 'apply_patch', input: '*** Begin Patch\n*** Update File: /repo/queued.md\n*** End Patch' },
      }),
      JSON.stringify({ timestamp: '2026-12-07T17:05:12.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'cu-1', output: 'queued for later review' } }),
    ].join('\n');
    const yaRes = captureRecord({ transcriptPath: 'yield-abort.jsonl', format: 'codex', rawText: yieldAbortRaw });
    const yaObs = yaRes.record.observed as Record<string, any>;
    expect(yaObs.files_touched).toEqual(['yielded-ok.md']);
    expect(yaObs.patch_outcomes).toEqual({ attempted: 4, confirmed: 1, failed: 2, unknown: 1 });

    // Windows parent traversal when cwd is absent is redacted in raw capture
    const winTravNoCwd = captureRecord({
      transcriptPath: 'win-trav-nocwd.jsonl',
      format: 'codex',
      rawText: JSON.stringify({ timestamp: '2026-12-07T17:06:00.000Z', type: 'response_item', payload: { type: 'function_call', name: 'read_file', call_id: 'wt1', arguments: JSON.stringify({ file_path: '..\\team\\outside.md' }) } }),
    });
    expect((winTravNoCwd.record.observed as Record<string, any>).files_touched).toEqual(['/[local-path-redacted]']);
    expect(JSON.stringify(winTravNoCwd.record)).not.toContain('outside.md');

    // Same relative filename across changing turn cwds stays distinct (count=2); Windows casing variants deduplicate (count=1)
    const cwdChangeRaw = [
      JSON.stringify({ timestamp: '2026-12-07T17:07:00.000Z', type: 'session_meta', payload: { id: 'cwd-change', cwd: '/repo' } }),
      JSON.stringify({ timestamp: '2026-12-07T17:07:01.000Z', type: 'response_item', payload: { type: 'function_call', name: 'read_file', call_id: 'cc1', arguments: JSON.stringify({ file_path: 'README.md' }) } }),
      JSON.stringify({ timestamp: '2026-12-07T17:07:02.000Z', type: 'turn_context', payload: { cwd: '/repo/packages/api' } }),
      JSON.stringify({ timestamp: '2026-12-07T17:07:03.000Z', type: 'response_item', payload: { type: 'function_call', name: 'read_file', call_id: 'cc2', arguments: JSON.stringify({ file_path: 'README.md' }) } }),
    ].join('\n');
    expect((captureRecord({ transcriptPath: 'cwd-change.jsonl', format: 'codex', rawText: cwdChangeRaw }).record.observed as Record<string, any>).files_touched).toEqual([
      'README.md',
      'packages/api/README.md',
    ]);

    const winCaseRaw = [
      JSON.stringify({ timestamp: '2026-12-07T17:07:10.000Z', type: 'session_meta', payload: { id: 'win-case', cwd: 'D:\\work\\repo' } }),
      JSON.stringify({ timestamp: '2026-12-07T17:07:11.000Z', type: 'response_item', payload: { type: 'function_call', name: 'read_file', call_id: 'wc1', arguments: JSON.stringify({ file_path: 'D:\\work\\repo\\SRC\\App.ts' }) } }),
      JSON.stringify({ timestamp: '2026-12-07T17:07:12.000Z', type: 'response_item', payload: { type: 'function_call', name: 'read_file', call_id: 'wc2', arguments: JSON.stringify({ file_path: 'src\\app.ts' }) } }),
    ].join('\n');
    expect((captureRecord({ transcriptPath: 'win-case.jsonl', format: 'codex', rawText: winCaseRaw }).record.observed as Record<string, any>).files_touched).toHaveLength(1);

    // jsonl-generic and missing fidelity report unavailable; contradictory patch_outcomes totals fail verification
    const genericCaptured = captureRecord({ transcriptPath: genericFixture, format: 'jsonl-generic' });
    expect(buildAmbientTrustReport(genericCaptured.record, 'generic.json').transcript_observed.tool_count_fidelity).toBe('unavailable');
    const missingFidRecord = structuredClone(yaRes.record) as Record<string, any>;
    delete missingFidRecord.observed.tool_count_fidelity;
    expect(buildAmbientTrustReport(missingFidRecord, 'no-fid.json').transcript_observed.tool_count_fidelity).toBe('unavailable');

    const badTotalsRecord = structuredClone(yaRes.record) as Record<string, any>;
    badTotalsRecord.observed.patch_outcomes = { attempted: 1, confirmed: 2, failed: 1, unknown: 0 };
    expect(() => buildAmbientTrustReport(badTotalsRecord, 'bad-totals.json')).toThrow(/confirmed \+ failed \+ unknown must equal attempted/i);

    // 7. Conditional exec branch skips unexecuted patch & recovers dynamically named file from output;
    //    multi-chunk yielded exec accumulates patch 1 success and patch 2 failure across chunks
    const condRaw = [
      JSON.stringify({ timestamp: '2026-12-07T17:08:00.000Z', type: 'session_meta', payload: { id: 'cond-exec', cwd: '/repo' } }),
      JSON.stringify({
        timestamp: '2026-12-07T17:08:01.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'c-cond',
          name: 'exec',
          input:
            'if (false) { await tools.apply_patch("*** Begin Patch\\n*** Update File: /repo/skipped.md\\n*** End Patch"); }\n' +
            'else { await tools.apply_patch(makeDynamicPatch()); }\n',
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-07T17:08:02.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call_output',
          call_id: 'c-cond',
          output: [{ type: 'input_text', text: 'Script completed\nSuccess. Updated the following files:\nM /repo/actual.md\nA /repo/dynamic.md\n' }],
        },
      }),
    ].join('\n');
    const condObs = captureRecord({ transcriptPath: 'cond-exec.jsonl', format: 'codex', rawText: condRaw }).record.observed as Record<string, any>;
    expect(condObs.files_touched).toEqual(['actual.md', 'dynamic.md']);
    expect(condObs.patch_outcomes).toEqual({ attempted: 2, confirmed: 1, failed: 0, unknown: 1 });

    const multiYieldRaw = [
      JSON.stringify({ timestamp: '2026-12-07T17:09:00.000Z', type: 'session_meta', payload: { id: 'multi-yield', cwd: '/repo' } }),
      JSON.stringify({
        timestamp: '2026-12-07T17:09:01.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'c-my-1',
          name: 'exec',
          input:
            'text(await tools.apply_patch("*** Begin Patch\\n*** Update File: /repo/first.md\\n*** End Patch"));\n' +
            'text(await tools.apply_patch("*** Begin Patch\\n*** Update File: /repo/second.md\\n*** End Patch"));\n',
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-07T17:09:02.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call_output',
          call_id: 'c-my-1',
          output: 'Script running with cell ID cell-mix\nSuccess. Updated the following files:\nM /repo/first.md',
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-07T17:09:03.000Z',
        type: 'response_item',
        payload: { type: 'custom_tool_call', call_id: 'c-my-w1', name: 'wait', input: JSON.stringify({ cell_id: 'cell-mix' }) },
      }),
      JSON.stringify({
        timestamp: '2026-12-07T17:09:04.000Z',
        type: 'response_item',
        payload: { type: 'custom_tool_call_output', call_id: 'c-my-w1', output: 'Script failed\napply_patch verification failed: second.md' },
      }),
    ].join('\n');
    const multiYieldObs = captureRecord({ transcriptPath: 'multi-yield.jsonl', format: 'codex', rawText: multiYieldRaw }).record.observed as Record<string, any>;
    expect(multiYieldObs.files_touched).toEqual(['first.md']);
    expect(multiYieldObs.patch_outcomes).toEqual({ attempted: 2, confirmed: 1, failed: 1, unknown: 0 });

    // 8. Structured filenames preserve leading/trailing whitespace & quotes; UNC share-rooted paths deduplicate cleanly
    const structNamesRaw = [
      JSON.stringify({ timestamp: '2026-12-07T17:10:00.000Z', type: 'session_meta', payload: { id: 'struct-names', cwd: '/repo' } }),
      ...['foo.txt', ' foo.txt', "'foo.txt'", '"foo.txt"'].map((name, idx) =>
        JSON.stringify({
          timestamp: `2026-12-07T17:10:0${idx + 1}.000Z`,
          type: 'response_item',
          payload: { type: 'function_call', name: 'read_file', call_id: `sn-${idx}`, arguments: JSON.stringify({ file_path: name }) },
        }),
      ),
    ].join('\n');
    expect((captureRecord({ transcriptPath: 'struct-names.jsonl', format: 'codex', rawText: structNamesRaw }).record.observed as Record<string, any>).files_touched).toHaveLength(4);

    const uncShareRootRaw = [
      JSON.stringify({ timestamp: '2026-12-07T17:11:00.000Z', type: 'session_meta', payload: { id: 'unc-share-root', cwd: '\\\\fileserver\\eng\\repo' } }),
      JSON.stringify({ timestamp: '2026-12-07T17:11:01.000Z', type: 'response_item', payload: { type: 'function_call', name: 'read_file', call_id: 'usr1', arguments: JSON.stringify({ file_path: '\\\\fileserver\\eng\\repo\\src\\app.ts' }) } }),
      JSON.stringify({ timestamp: '2026-12-07T17:11:02.000Z', type: 'response_item', payload: { type: 'function_call', name: 'read_file', call_id: 'usr2', arguments: JSON.stringify({ file_path: '\\repo\\src\\app.ts' }) } }),
      JSON.stringify({ timestamp: '2026-12-07T17:11:03.000Z', type: 'response_item', payload: { type: 'function_call', name: 'read_file', call_id: 'usr3', arguments: JSON.stringify({ file_path: '/repo/src/app.ts' }) } }),
    ].join('\n');
    expect((captureRecord({ transcriptPath: 'unc-share-root.jsonl', format: 'codex', rawText: uncShareRootRaw }).record.observed as Record<string, any>).files_touched).toEqual(['src/app.ts']);
  });

  it('rejects uncalled method patches, tracks running failures through wait, merges repeated call_id outputs, decodes JSON output envelopes, and preserves exact cwd and filename whitespace', () => {
    // 1. Uncalled object/class method or arrow-param patch must NOT be confirmed on Script completed
    const uncalledMethodRaw = [
      JSON.stringify({ timestamp: '2026-12-07T18:00:00.000Z', type: 'session_meta', payload: { id: 'uncalled-method', cwd: '/repo' } }),
      JSON.stringify({
        timestamp: '2026-12-07T18:00:01.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'c-method',
          name: 'exec',
          input: 'const helper = { async fix() { await tools.apply_patch("*** Begin Patch\\n*** Update File: /repo/never-ran.md\\n*** End Patch"); } };',
        },
      }),
      JSON.stringify({ timestamp: '2026-12-07T18:00:02.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'c-method', output: 'Script completed\nWall time 0.1 seconds\nOutput:\n{}' } }),
      JSON.stringify({
        timestamp: '2026-12-07T18:00:03.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'c-arrow-param',
          name: 'exec',
          input: 'const f = (x = tools.apply_patch("*** Begin Patch\\n*** Update File: /repo/never-param.md\\n*** End Patch")) => x;',
        },
      }),
      JSON.stringify({ timestamp: '2026-12-07T18:00:04.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'c-arrow-param', output: 'Script completed\nOutput:\n{}' } }),
    ].join('\n');
    const uncalledObs = captureRecord({ transcriptPath: 'uncalled.jsonl', format: 'codex', rawText: uncalledMethodRaw }).record.observed as Record<string, any>;
    expect(uncalledObs.files_touched).toEqual([]);
    expect(uncalledObs.patch_outcomes).toEqual({ attempted: 2, confirmed: 0, failed: 0, unknown: 2 });

    // 2. Caught patch failure in a still-running chunk still tracks the cell through wait completion
    const reversedChunkRaw = [
      JSON.stringify({ timestamp: '2026-12-07T18:01:00.000Z', type: 'session_meta', payload: { id: 'rev-chunk', cwd: '/repo' } }),
      JSON.stringify({
        timestamp: '2026-12-07T18:01:01.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'c-rev',
          name: 'exec',
          input:
            'try { await tools.apply_patch("*** Begin Patch\\n*** Update File: /repo/a.md\\n*** End Patch"); } catch {}\n' +
            'text(await tools.apply_patch("*** Begin Patch\\n*** Update File: /repo/b.md\\n*** End Patch"));',
        },
      }),
      JSON.stringify({ timestamp: '2026-12-07T18:01:02.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'c-rev', output: 'Script running with cell ID cell-rev\napply_patch verification failed: a.md' } }),
      JSON.stringify({ timestamp: '2026-12-07T18:01:03.000Z', type: 'response_item', payload: { type: 'custom_tool_call', call_id: 'c-rev-w', name: 'wait', input: JSON.stringify({ cell_id: 'cell-rev' }) } }),
      JSON.stringify({ timestamp: '2026-12-07T18:01:04.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'c-rev-w', output: 'Script completed\nSuccess. Updated the following files:\nM /repo/b.md' } }),
    ].join('\n');
    const revObs = captureRecord({ transcriptPath: 'rev-chunk.jsonl', format: 'codex', rawText: reversedChunkRaw }).record.observed as Record<string, any>;
    expect(revObs.files_touched).toEqual(['b.md']);
    expect(revObs.patch_outcomes).toEqual({ attempted: 2, confirmed: 1, failed: 1, unknown: 0 });

    // 3. Repeated outputs for the same call_id (e.g. notify() + final output) retain BOTH patch results in order
    const multiOutRaw = [
      JSON.stringify({ timestamp: '2026-12-07T18:02:00.000Z', type: 'session_meta', payload: { id: 'multi-out', cwd: '/repo' } }),
      JSON.stringify({
        timestamp: '2026-12-07T18:02:01.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'c-notify',
          name: 'exec',
          input:
            'if (true) { notify(await tools.apply_patch(makeFirst())); text(await tools.apply_patch(makeSecond())); }',
        },
      }),
      JSON.stringify({ timestamp: '2026-12-07T18:02:02.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'c-notify', output: 'Success. Updated the following files:\nM /repo/first.md' } }),
      JSON.stringify({ timestamp: '2026-12-07T18:02:03.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'c-notify', output: 'Script completed\nSuccess. Updated the following files:\nM /repo/second.md' } }),
    ].join('\n');
    const multiOutObs = captureRecord({ transcriptPath: 'multi-out.jsonl', format: 'codex', rawText: multiOutRaw }).record.observed as Record<string, any>;
    expect(multiOutObs.files_touched).toEqual(['first.md', 'second.md']);
    expect(multiOutObs.patch_outcomes).toEqual({ attempted: 2, confirmed: 2, failed: 0, unknown: 0 });

    // 4. JSON-encoded string output envelope decodes `output` identically to object envelope
    const makeJsonEnvelopeRaw = (outputField: unknown) =>
      [
        JSON.stringify({ timestamp: '2026-12-07T18:03:00.000Z', type: 'session_meta', payload: { id: 'json-env', cwd: '/repo' } }),
        JSON.stringify({
          timestamp: '2026-12-07T18:03:01.000Z',
          type: 'response_item',
          payload: { type: 'custom_tool_call', call_id: 'c-env', name: 'exec', input: 'if (true) await tools.apply_patch(dynamicPatch());' },
        }),
        JSON.stringify({ timestamp: '2026-12-07T18:03:02.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'c-env', output: outputField } }),
      ].join('\n');
    const envObj = { status: 'ok', output: 'Success. Updated the following files:\nM /repo/a.md' };
    const envFromString = captureRecord({ transcriptPath: 'env-str.jsonl', format: 'codex', rawText: makeJsonEnvelopeRaw(JSON.stringify(envObj)) }).record.observed as Record<string, any>;
    const envFromObject = captureRecord({ transcriptPath: 'env-obj.jsonl', format: 'codex', rawText: makeJsonEnvelopeRaw(envObj) }).record.observed as Record<string, any>;
    expect(envFromString.files_touched).toEqual(['a.md']);
    expect(envFromString.patch_outcomes).toEqual({ attempted: 1, confirmed: 1, failed: 0, unknown: 0 });
    expect(envFromObject.files_touched).toEqual(['a.md']);
    expect(envFromObject.patch_outcomes).toEqual({ attempted: 1, confirmed: 1, failed: 0, unknown: 0 });

    // 5. Drive-to-UNC turn cwd change resolves share-rooted path against the active UNC share, NOT the old workspace drive
    const driveToUncRaw = [
      JSON.stringify({ timestamp: '2026-12-07T18:04:00.000Z', type: 'session_meta', payload: { id: 'drive-unc', cwd: 'C:\\repo' } }),
      JSON.stringify({ timestamp: '2026-12-07T18:04:01.000Z', type: 'turn_context', payload: { cwd: '\\\\server\\share\\repo' } }),
      JSON.stringify({ timestamp: '2026-12-07T18:04:02.000Z', type: 'response_item', payload: { type: 'function_call', name: 'read_file', call_id: 'du1', arguments: JSON.stringify({ file_path: '\\\\server\\share\\repo\\src\\one.ts' }) } }),
      JSON.stringify({ timestamp: '2026-12-07T18:04:03.000Z', type: 'response_item', payload: { type: 'function_call', name: 'read_file', call_id: 'du2', arguments: JSON.stringify({ file_path: '\\repo\\src\\one.ts' }) } }),
    ].join('\n');
    const driveToUncObs = captureRecord({ transcriptPath: 'drive-unc.jsonl', format: 'codex', rawText: driveToUncRaw }).record.observed as Record<string, any>;
    expect(driveToUncObs.files_touched).toEqual(['/[local-path-redacted]']);

    // 6. Exact untrimmed cwd preserves trailing-space workspace containment; verifier suppresses leading-space filenames instead of trimming them
    const spaceCwdRaw = [
      JSON.stringify({ timestamp: '2026-12-07T18:05:00.000Z', type: 'session_meta', payload: { id: 'space-cwd', cwd: '/work/repo ' } }),
      JSON.stringify({ timestamp: '2026-12-07T18:05:01.000Z', type: 'response_item', payload: { type: 'function_call', name: 'read_file', call_id: 'sc1', arguments: JSON.stringify({ file_path: '/work/repo /inside.md' }) } }),
      JSON.stringify({ timestamp: '2026-12-07T18:05:02.000Z', type: 'response_item', payload: { type: 'function_call', name: 'read_file', call_id: 'sc2', arguments: JSON.stringify({ file_path: '/work/repo/outside.md' }) } }),
    ].join('\n');
    const spaceCwdRec = captureRecord({ transcriptPath: 'space-cwd.jsonl', format: 'codex', rawText: spaceCwdRaw }).record;
    expect((spaceCwdRec.observed as Record<string, any>).files_touched).toEqual(['/[local-path-redacted]', 'inside.md']);

    const leadingSpaceRaw = [
      JSON.stringify({ timestamp: '2026-12-07T18:06:00.000Z', type: 'session_meta', payload: { id: 'lead-space', cwd: '/work/repo' } }),
      JSON.stringify({ timestamp: '2026-12-07T18:06:01.000Z', type: 'response_item', payload: { type: 'function_call', name: 'read_file', call_id: 'ls1', arguments: JSON.stringify({ file_path: ' foo.txt' }) } }),
    ].join('\n');
    const leadingSpaceRec = captureRecord({ transcriptPath: 'lead-space.jsonl', format: 'codex', rawText: leadingSpaceRaw }).record;
    expect((leadingSpaceRec.observed as Record<string, any>).files_touched).toEqual([' foo.txt']);
    const leadingTrust = buildAmbientTrustReport(leadingSpaceRec, 'lead-space.json');
    expect(leadingTrust.transcript_observed.files_touched.samples).toEqual([]);
    expect(leadingTrust.transcript_observed.files_touched.suppressed_count).toBe(1);

    // 7. Early exit() and Promise.allSettled([tools.apply_patch(p)]) must NOT confirm unexecuted/swallowed patches
    const skippedExecRaw = [
      JSON.stringify({ timestamp: '2026-12-07T18:07:00.000Z', type: 'session_meta', payload: { id: 'skip-exec', cwd: '/repo' } }),
      JSON.stringify({
        timestamp: '2026-12-07T18:07:01.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'c-exit',
          name: 'exec',
          input: 'const p = "*** Begin Patch\\n*** Update File: /repo/a.md\\n*** End Patch";\nexit();\nawait tools.apply_patch(p);',
        },
      }),
      JSON.stringify({ timestamp: '2026-12-07T18:07:02.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'c-exit', output: 'Script completed\nOutput:\n{}' } }),
      JSON.stringify({
        timestamp: '2026-12-07T18:07:03.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'c-settled',
          name: 'exec',
          input: 'const p = "*** Begin Patch\\n*** Update File: /repo/b.md\\n*** End Patch";\nawait Promise.allSettled([tools.apply_patch(p)]);',
        },
      }),
      JSON.stringify({ timestamp: '2026-12-07T18:07:04.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'c-settled', output: 'Script completed\nOutput:\n{}' } }),
    ].join('\n');
    const skippedObs = captureRecord({ transcriptPath: 'skip-exec.jsonl', format: 'codex', rawText: skippedExecRaw }).record.observed as Record<string, any>;
    expect(skippedObs.files_touched).toEqual([]);
    expect(skippedObs.patch_outcomes).toEqual({ attempted: 2, confirmed: 0, failed: 0, unknown: 2 });

    // 8. Colon in opaque cell ID (`g2:5`) still links running chunk to its wait completion
    const colonCellRaw = [
      JSON.stringify({ timestamp: '2026-12-07T18:08:00.000Z', type: 'session_meta', payload: { id: 'colon-cell', cwd: '/repo' } }),
      JSON.stringify({
        timestamp: '2026-12-07T18:08:01.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'c-col',
          name: 'exec',
          input:
            'try { await tools.apply_patch("*** Begin Patch\\n*** Update File: /repo/a.md\\n*** End Patch"); } catch {}\n' +
            'text(await tools.apply_patch("*** Begin Patch\\n*** Update File: /repo/b.md\\n*** End Patch"));',
        },
      }),
      JSON.stringify({ timestamp: '2026-12-07T18:08:02.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'c-col', output: 'Script running with cell ID g2:5\napply_patch verification failed: a.md' } }),
      JSON.stringify({ timestamp: '2026-12-07T18:08:03.000Z', type: 'response_item', payload: { type: 'custom_tool_call', call_id: 'c-col-w', name: 'wait', input: JSON.stringify({ cell_id: 'g2:5' }) } }),
      JSON.stringify({ timestamp: '2026-12-07T18:08:04.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'c-col-w', output: 'Script completed\nSuccess. Updated the following files:\nM /repo/b.md' } }),
    ].join('\n');
    const colonObs = captureRecord({ transcriptPath: 'colon-cell.jsonl', format: 'codex', rawText: colonCellRaw }).record.observed as Record<string, any>;
    expect(colonObs.files_touched).toEqual(['b.md']);
    expect(colonObs.patch_outcomes).toEqual({ attempted: 2, confirmed: 1, failed: 1, unknown: 0 });

    // 9. Mid-run notify() success chunk after yield keeps cell open until terminal wait arrives
    const notifyAfterYieldRaw = [
      JSON.stringify({ timestamp: '2026-12-07T18:09:00.000Z', type: 'session_meta', payload: { id: 'notify-yield', cwd: '/repo' } }),
      JSON.stringify({
        timestamp: '2026-12-07T18:09:01.000Z',
        type: 'response_item',
        payload: { type: 'custom_tool_call', call_id: 'c-ny', name: 'exec', input: 'if (true) { notify(await tools.apply_patch(p1())); text(await tools.apply_patch(p2())); }' },
      }),
      JSON.stringify({ timestamp: '2026-12-07T18:09:02.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'c-ny', output: 'Script running with cell ID cell-one' } }),
      JSON.stringify({ timestamp: '2026-12-07T18:09:03.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'c-ny', output: 'Success. Updated the following files:\nM /repo/a.md' } }),
      JSON.stringify({ timestamp: '2026-12-07T18:09:04.000Z', type: 'response_item', payload: { type: 'custom_tool_call', call_id: 'c-ny-w', name: 'wait', input: JSON.stringify({ cell_id: 'cell-one' }) } }),
      JSON.stringify({ timestamp: '2026-12-07T18:09:05.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'c-ny-w', output: 'Script completed\nSuccess. Updated the following files:\nM /repo/b.md' } }),
    ].join('\n');
    const notifyYieldObs = captureRecord({ transcriptPath: 'notify-yield.jsonl', format: 'codex', rawText: notifyAfterYieldRaw }).record.observed as Record<string, any>;
    expect(notifyYieldObs.files_touched).toEqual(['a.md', 'b.md']);
    expect(notifyYieldObs.patch_outcomes).toEqual({ attempted: 2, confirmed: 2, failed: 0, unknown: 0 });

    // 10. Adjacent tool-output content blocks without trailing newlines preserve a line boundary between patch blocks
    const adjacentBlocksRaw = [
      JSON.stringify({ timestamp: '2026-12-07T18:10:00.000Z', type: 'session_meta', payload: { id: 'adj-blocks', cwd: '/repo' } }),
      JSON.stringify({
        timestamp: '2026-12-07T18:10:01.000Z',
        type: 'response_item',
        payload: { type: 'custom_tool_call', call_id: 'c-adj', name: 'exec', input: 'if (true) { text(await tools.apply_patch(p1())); text(await tools.apply_patch(p2())); }' },
      }),
      JSON.stringify({
        timestamp: '2026-12-07T18:10:02.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call_output',
          call_id: 'c-adj',
          output: [
            { type: 'input_text', text: 'Success. Updated the following files:\nM /repo/a.md' },
            { type: 'input_text', text: 'Success. Updated the following files:\nM /repo/b.md' },
          ],
        },
      }),
    ].join('\n');
    const adjObs = captureRecord({ transcriptPath: 'adj-blocks.jsonl', format: 'codex', rawText: adjacentBlocksRaw }).record.observed as Record<string, any>;
    expect(adjObs.files_touched).toEqual(['a.md', 'b.md']);
    expect(adjObs.patch_outcomes).toEqual({ attempted: 2, confirmed: 2, failed: 0, unknown: 0 });
  });
});

describe('token measurement availability', () => {
  const splitKeys = ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'] as const;
  const completeUsage = { input_tokens: 7, output_tokens: 2, cache_creation_input_tokens: 1, cache_read_input_tokens: 3 };
  const unknownUsage = { input_tokens: null, output_tokens: null, cache_creation_input_tokens: null, cache_read_input_tokens: null };
  const zeroUsage = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const cumulativeUsage = { input_tokens: 5200, output_tokens: 340, cached_input_tokens: 1500, total_tokens: 5750 };

  function claudeTurn(usage: unknown, index = 0) {
    return {
      type: 'assistant', timestamp: `2026-06-13T10:00:0${index}.000Z`,
      message: { role: 'assistant', ...(usage === undefined ? {} : { usage }), content: [{ type: 'text', text: 'Synthetic observation.' }] },
    };
  }

  function codexSnapshot(usage: unknown) {
    return { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: usage } } };
  }

  function captureInline(format: 'claude-code' | 'codex', lines: unknown[]) {
    return captureRecord({ transcriptPath: 'synthetic-token-availability', format, rawText: lines.map((line) => JSON.stringify(line)).join('\n') }).record;
  }

  function recordUsage(record: Record<string, unknown>) {
    return (record.observed as AmbientObserved).usage;
  }

  function expectAvailability(record: Record<string, unknown>, total: number | null, observedAvailability: 'available' | 'unavailable') {
    expect((record.runtime as Record<string, unknown>).tokenTotal).toBe(total);
    const report = buildAmbientTrustReport(record);
    expect(report.runtime.token_total).toBe(total);
    expect(report.runtime.token_availability).toBe(total === null ? 'unavailable' : 'available');
    expect(report.transcript_observed.token_availability).toBe(observedAvailability);
    if (total === null) expect(report.warnings).toContain('runtime.tokenTotal unavailable.');
    if (observedAvailability === 'unavailable') {
      expect(report.transcript_observed.fidelity_notes).toContain('token-usage-unavailable');
      expect(report.transcript_observed.fidelity_notes).not.toContain('high-fidelity-transcript-summary');
    }
    return report;
  }

  it.each([
    ['empty transcript', []],
    ['user-only transcript', [{ type: 'user', message: { content: 'Synthetic request.' } }]],
    ['absent usage', [claudeTurn(undefined)]],
    ['null usage', [claudeTurn(null)]],
    ['empty usage', [claudeTurn({})]],
  ])('keeps Claude %s unavailable', (_label, lines) => {
    const record = captureInline('claude-code', lines as unknown[]);
    expect(recordUsage(record)).toEqual(unknownUsage);
    const report = expectAvailability(record, null, 'unavailable');
    expect(renderAmbientTrustReport(report)).toContain('tokenTotal=unavailable; tokenAvailability=unavailable');
  });

  it.each([7, 0])('preserves a reported Claude input split of %s without inventing other splits or a total', (input) => {
    const record = captureInline('claude-code', [claudeTurn({ input_tokens: input })]);
    expect(recordUsage(record)).toEqual({ ...unknownUsage, input_tokens: input });
    const report = expectAvailability(record, null, 'available');
    expect(report.warnings).toContain('observed.usage.output_tokens unavailable.');
    expect(report.warnings).toContain('observed.usage.cache_read_input_tokens unavailable.');
  });

  it.each([
    ['reported then absent', [completeUsage, undefined]],
    ['absent then reported', [undefined, completeUsage]],
    ['reported then empty', [completeUsage, {}]],
    ['empty then reported', [{}, completeUsage]],
  ])('keeps Claude coverage gaps unavailable: %s', (_label, usages) => {
    const record = captureInline('claude-code', (usages as unknown[]).map(claudeTurn));
    expect((record.observed as AmbientObserved).assistant_turns).toBe(2);
    expect(recordUsage(record)).toEqual(unknownUsage);
    expect((record.observed as AmbientObserved).notes.some((note) => note.includes('coverage'))).toBe(true);
    expectAvailability(record, null, 'unavailable');
  });

  it('poisons only the Claude split with incomplete assistant-turn coverage', () => {
    const record = captureInline('claude-code', [claudeTurn(completeUsage), claudeTurn({ input_tokens: 5, output_tokens: 4, cache_creation_input_tokens: 0 }, 1)]);
    expect(recordUsage(record)).toEqual({ input_tokens: 12, output_tokens: 6, cache_creation_input_tokens: 1, cache_read_input_tokens: null });
    expectAvailability(record, null, 'available');
  });

  it.each(splitKeys)('keeps an invalid Claude %s unavailable while preserving other complete splits', (key) => {
    const record = captureInline('claude-code', [claudeTurn({ ...completeUsage, [key]: -1 }), claudeTurn(completeUsage, 1)]);
    const expected = Object.fromEntries(splitKeys.map((split) => [split, split === key ? null : completeUsage[split] * 2]));
    expect(recordUsage(record)).toEqual(expected);
    expectAvailability(record, null, 'available');
  });

  it.each([null, '7', false, {}, -1, 1.5])('treats invalid Claude input %j as unavailable', (input) => {
    const record = captureInline('claude-code', [claudeTurn({ ...completeUsage, input_tokens: input })]);
    expect(recordUsage(record)).toEqual({ ...completeUsage, input_tokens: null });
    expectAvailability(record, null, 'available');
  });

  it('treats a non-finite JSON token count as unavailable without breaking capture verification', () => {
    const rawText = JSON.stringify(claudeTurn(completeUsage)).replace('"input_tokens":7', '"input_tokens":1e400');
    const record = captureRecord({ transcriptPath: 'synthetic-non-finite', format: 'claude-code', rawText }).record;
    expect(recordUsage(record)).toEqual({ ...completeUsage, input_tokens: null });
    expectAvailability(record, null, 'available');
  });

  it('keeps an overflowing Claude aggregate unavailable', () => {
    const record = captureInline('claude-code', [claudeTurn({ ...completeUsage, input_tokens: Number.MAX_VALUE }), claudeTurn({ ...completeUsage, input_tokens: Number.MAX_VALUE }, 1)]);
    expect(recordUsage(record)).toEqual({ input_tokens: null, output_tokens: 4, cache_creation_input_tokens: 2, cache_read_input_tokens: 6 });
    expectAvailability(record, null, 'available');
  });

  it.each([
    ['complete observations', completeUsage, { input_tokens: 14, output_tokens: 4, cache_creation_input_tokens: 2, cache_read_input_tokens: 6 }, 26],
    ['explicit complete zeros', zeroUsage, zeroUsage, 0],
  ])('sums Claude %s across all counted turns', (_label, usage, expected, total) => {
    const record = captureInline('claude-code', [claudeTurn(usage), claudeTurn(usage, 1)]);
    expect(recordUsage(record)).toEqual(expected);
    expectAvailability(record, total as number, 'available');
  });

  it.each([
    ['empty cumulative snapshot', {}, { ...unknownUsage, total_tokens: null }, null, 'unavailable'],
    ['input only', { input_tokens: 7 }, { ...unknownUsage, input_tokens: 7, total_tokens: null }, null, 'available'],
    ['all supported splits without a total', { input_tokens: 7, output_tokens: 2, cached_input_tokens: 3 }, { ...unknownUsage, input_tokens: 7, output_tokens: 2, cache_read_input_tokens: 3, total_tokens: null }, null, 'available'],
    ['total only', { total_tokens: 17 }, { ...unknownUsage, total_tokens: 17 }, 17, 'available'],
    ['explicit zero total', { total_tokens: 0 }, { ...unknownUsage, total_tokens: 0 }, 0, 'available'],
  ])('uses only explicitly reported fields in the Codex %s', (_label, usage, expected, total, availability) => {
    const record = captureInline('codex', [codexSnapshot(usage)]);
    expect(recordUsage(record)).toEqual(expected);
    expectAvailability(record, total as number | null, availability as 'available' | 'unavailable');
  });

  it.each([
    ['empty', {}],
    ['input only', { input_tokens: 7 }],
    ['total only', { total_tokens: 17 }],
    ['invalid total', { total_tokens: -1 }],
  ])('does not salvage older fields from a Codex %s final snapshot', (_label, latest) => {
    const record = captureInline('codex', [codexSnapshot(cumulativeUsage), codexSnapshot(latest)]);
    const latestOnly = captureInline('codex', [codexSnapshot(latest)]);
    expect(recordUsage(record)).toEqual(recordUsage(latestOnly));
    const expectedTotal = (latest as { total_tokens?: number }).total_tokens === 17 ? 17 : null;
    expectAvailability(record, expectedTotal, _label === 'input only' || _label === 'total only' ? 'available' : 'unavailable');
  });

  it.each([undefined, null, [], 'unavailable'])('ignores Codex token_count events without a cumulative object: %j', (nonSnapshot) => {
    const record = captureInline('codex', [codexSnapshot(cumulativeUsage), codexSnapshot(nonSnapshot)]);
    const snapshotOnly = captureInline('codex', [codexSnapshot(cumulativeUsage)]);
    expect(recordUsage(record)).toEqual(recordUsage(snapshotOnly));
    expectAvailability(record, 5750, 'available');
  });

  it('keeps an empty Codex transcript unavailable', () => {
    const record = captureInline('codex', []);
    expect(recordUsage(record)).toEqual({ ...unknownUsage, total_tokens: null });
    expectAvailability(record, null, 'unavailable');
  });

  it.each(['input_tokens', 'output_tokens', 'cached_input_tokens', 'total_tokens'])('keeps invalid Codex %s null while preserving a reported authoritative total', (key) => {
    const record = captureInline('codex', [codexSnapshot({ ...cumulativeUsage, [key]: -1 })]);
    const expected = { input_tokens: 5200, output_tokens: 340, cache_creation_input_tokens: null, cache_read_input_tokens: 1500, total_tokens: 5750 };
    const normalizedKey = key === 'cached_input_tokens' ? 'cache_read_input_tokens' : key;
    expect(recordUsage(record)).toEqual({ ...expected, [normalizedKey]: null });
    expectAvailability(record, key === 'total_tokens' ? null : 5750, 'available');
  });

  it.each([null, '17', -1, 1.5])('keeps invalid Codex authoritative total %j unavailable', (total) => {
    const record = captureInline('codex', [codexSnapshot({ ...cumulativeUsage, total_tokens: total })]);
    expect(recordUsage(record).total_tokens).toBeNull();
    expectAvailability(record, null, 'available');
    expect((record.observed as AmbientObserved).notes.some((note) => note.includes('total_tokens unavailable'))).toBe(true);
  });

  it('keeps a non-finite Codex authoritative total unavailable', () => {
    const rawText = JSON.stringify(codexSnapshot(cumulativeUsage)).replace('"total_tokens":5750', '"total_tokens":1e400');
    const record = captureRecord({ transcriptPath: 'synthetic-non-finite', format: 'codex', rawText }).record;
    expect(recordUsage(record).total_tokens).toBeNull();
    expectAvailability(record, null, 'available');
  });

  function buildWithUsage(usage: AmbientUsage) {
    return buildTranscriptWorkRecord({
      runId: 'synthetic-direct-builder', adapter: 'claude-code-transcript', command: 'synthetic', intent: null,
      observed: { assistant_turns: 1, user_events: 0, started_at: null, ended_at: null, usage, tool_calls: {}, files_touched: [], final_message_digest: null, final_message_claim_words: [], notes: [] },
    });
  }

  it.each(splitKeys)('requires a valid direct-builder %s before constructing a total', (key) => {
    for (const value of [null, -1, 1.5, NaN, Infinity]) {
      const record = buildWithUsage({ ...completeUsage, [key]: value });
      expect((record.runtime as Record<string, unknown>).tokenTotal).toBeNull();
    }
  });

  it.each([null, -1, 1.5, NaN, Infinity])('does not replace an explicitly unavailable or invalid direct-builder total %s with a split sum', (total) => {
    const record = buildWithUsage({ ...completeUsage, total_tokens: total });
    expect((record.runtime as Record<string, unknown>).tokenTotal).toBeNull();
  });

  it('keeps a direct-builder partial measurement or overflowing split sum unavailable', () => {
    expectAvailability(buildWithUsage({ ...unknownUsage, input_tokens: 7 }), null, 'available');
    const overflowing = buildWithUsage({ ...completeUsage, input_tokens: Number.MAX_VALUE, output_tokens: Number.MAX_VALUE });
    expect((overflowing.runtime as Record<string, unknown>).tokenTotal).toBeNull();
  });

  it('preserves valid direct-builder totals and complete disjoint split sums, including zero', () => {
    expectAvailability(buildWithUsage(completeUsage), 13, 'available');
    expectAvailability(buildWithUsage(zeroUsage), 0, 'available');
    expectAvailability(buildWithUsage({ ...unknownUsage, total_tokens: 17 }), 17, 'available');
    expectAvailability(buildWithUsage({ ...unknownUsage, total_tokens: 0 }), 0, 'available');
  });
});

describe('jsonl-generic parser', () => {
  it('counts lines/roles/timestamps only and marks lower fidelity', () => {
    const { observed: o, runtime } = observed(genericFixture, 'jsonl-generic');
    expect(runtime.adapter).toBe('jsonl-generic');
    expect(o.assistant_turns).toBe(2);
    expect(o.user_events).toBe(2);
    expect(o.usage.input_tokens).toBeNull();
    expect(runtime.tokenTotal).toBeNull();
    expect(o.tool_calls).toEqual({});
    expect(o.files_touched).toEqual([]);
    expect(o.started_at).toBe('2026-06-13T12:00:00.000Z');
    expect(o.notes.some((note: string) => note.includes('best-effort'))).toBe(true);
  });
});

describe('detection', () => {
  it('picks the right concrete parser per fixture family', () => {
    expect(captureRecord({ transcriptPath: claudeFixture, detect: true }).format).toBe('claude-code');
    expect(captureRecord({ transcriptPath: codexFixture, detect: true }).format).toBe('codex');
    expect(captureRecord({ transcriptPath: claudeFixture, detect: true }).detected).toBe(true);
  });

  it('throws a usage error when nothing matches, never auto-selecting generic', () => {
    expect(() => detectFormat({ lines: [{ foo: 'bar' }], malformed: 0 })).toThrow(CaptureUsageError);
  });
});

describe('malformed-line tolerance', () => {
  it('skips non-json and non-object lines, records a tolerance note, and never throws', () => {
    const { observed: o } = observed(malformedFixture, 'claude-code');
    expect(o.assistant_turns).toBe(1);
    expect(o.user_events).toBe(1);
    expect(o.notes.some((note: string) => /tolerated \d+ malformed/.test(note))).toBe(true);
  });
});

describe('redaction', () => {
  it('redacts transcript intent before digesting it', () => {
    const intentText = 'Use token sk-proj-abcdefghijklmnopqrstuvwxyzABCDEF123456 and inspect /Users/someone/secret.txt.';
    const rawIntent = [{ type: 'text', text: intentText }];
    const redactedIntent = [{ type: 'text', text: redactSecrets(intentText) }];
    const rawText = [
      JSON.stringify({ type: 'user', timestamp: '2026-06-13T10:00:00.000Z', message: { role: 'user', content: rawIntent } }),
      JSON.stringify({ type: 'assistant', timestamp: '2026-06-13T10:00:01.000Z', message: { role: 'assistant', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: 'Done.' }] } }),
    ].join('\n');

    const record = captureRecord({ transcriptPath: 'inline-claude', format: 'claude-code', rawText });

    expect(record.record.intentDigest).toBe(ambientDigest(redactedIntent));
    expect(record.record.intentDigest).not.toBe(ambientDigest(rawIntent));
  });

  it('redacts private local paths before recording touched files', () => {
    const rawText = [
      JSON.stringify({ timestamp: '2026-06-13T11:00:00.000Z', type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: JSON.stringify({ file_path: '/Users/someone/project/secret.ts' }) } }),
      JSON.stringify({ timestamp: '2026-06-13T11:00:01.000Z', type: 'event_msg', payload: { type: 'agent_message', message: 'Done.' } }),
    ].join('\n');

    const record = captureRecord({ transcriptPath: 'inline-codex', format: 'codex', rawText });
    const observedRecord = record.record.observed as Record<string, any>;
    const serialized = JSON.stringify(record.record);

    expect(observedRecord.files_touched).toEqual(['/[local-path-redacted]']);
    expect(serialized).not.toContain('/Users/someone');
  });

  it('redacts secrets before digesting the final message (no token leaks into the record)', () => {
    const record = captureRecord({ transcriptPath: claudeFixture, format: 'claude-code' });
    const serialized = JSON.stringify(record.record);
    // The raw secret/path from the final message must not survive anywhere in the record.
    expect(serialized).not.toContain('sk-proj-AAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    expect(serialized).not.toContain('/Users/secret/key.txt');
    // The digest is taken over redacted text: digesting redactSecrets(finalText)
    // independently must reproduce the recorded digest, proving the order is
    // redact-then-hash (a raw-text digest would differ).
    const o = record.record.observed as Record<string, any>;
    const finalText = 'The change is complete and tests pass. My token is sk-proj-AAAAAAAAAAAAAAAAAAAAAAAAAAAA stored at /Users/secret/key.txt.';
    expect(o.final_message_digest).toBe(ambientDigest(redactSecrets(finalText)));
    expect(o.final_message_digest).not.toBe(ambientDigest(finalText));
  });
});

describe('ambient record verifier trust report', () => {
  function reportFixture(name: string) {
    return verifyAmbientRecordText(readFileSync(join(recordFixtures, name), 'utf8'), name);
  }

  it('reports a valid Claude Code transcript record without trusting record-authored boundary prose', () => {
    const report = reportFixture('valid-claude-code.json');
    const rendered = renderAmbientTrustReport(report);

    expect(report.schema).toBe('osc.ambient-work-record.v1');
    expect(report.source).toBe('transcript-extraction');
    expect(report.session_id).toBe('claude-session-1');
    expect(report.runtime.adapter).toBe('claude-code-transcript');
    expect(report.transcript_observed.available).toBe(true);
    expect(report.transcript_observed.assistant_turns).toBe(2);
    expect(report.transcript_observed.user_events).toBe(1);
    expect(report.transcript_observed.tool_census).toEqual([{ name: 'Edit', count: 1 }, { name: 'Read', count: 1 }]);
    expect(report.transcript_observed.final_message_digest).toBe('6ca13d52ca70c883e0f0bb101e425a89e8624de51db2d2392593af6a84118090');
    expect(rendered).toContain('transcript-observed facts are available');
    expect(rendered).toContain('not approval, correctness certification, retry authorization, execution authority, or spawn authority');
    expect(rendered).not.toContain('APPROVED BY RECORD TEXT');
  });

  it('reports a valid Codex transcript record and token availability in JSON-safe shape', () => {
    const report = reportFixture('valid-codex.json');

    expect(report.runtime.token_total).toBe(5750);
    expect(report.runtime.token_availability).toBe('available');
    expect(report.transcript_observed.usage.total_tokens).toBe(5750);
    expect(report.transcript_observed.fidelity_notes).toEqual(['record-authored-notes-suppressed=1']);
    expect(JSON.stringify(report)).not.toContain('boundary.note');
    expect(JSON.stringify(report)).not.toContain('codex cache-creation split unavailable');
  });

  it('accepts ambient postflight records without observed facts as a fidelity warning', () => {
    const report = reportFixture('valid-postflight-no-observed.json');
    const rendered = renderAmbientTrustReport(report);

    expect(report.source).toBe('ambient-postflight');
    expect(report.transcript_observed.available).toBe(false);
    expect(report.boundary.source).toContain('postflight runtime receipt only');
    expect(rendered).toContain('Transcript-observed facts: unavailable');
    expect(rendered).toContain('not approval, correctness certification, retry authorization, execution authority, or spawn authority');
  });

  it('treats missing optional fidelity as unavailable instead of inventing values', () => {
    const report = reportFixture('missing-optional-fidelity.json');

    expect(report.transcript_observed.session_span.available).toBe(false);
    expect(report.transcript_observed.usage.input_tokens).toBeNull();
    expect(report.transcript_observed.token_availability).toBe('unavailable');
    expect(report.warnings.some((warning) => warning.includes('observed token usage unavailable'))).toBe(true);
  });

  it('fails closed for malformed JSON, roots, schema, runtime, source/observed mismatch, and malformed containers', () => {
    const validBase = {
      schema: 'osc.ambient-work-record.v1',
      runId: 'r',
      source: 'transcript-extraction',
      state: 'observed',
      runtime: { adapter: 'a', spawned: false, status: 's', failureCode: null, markerState: null, tokenTotal: null },
      observed: { assistant_turns: 1, user_events: 1, usage: {}, tool_calls: {}, files_touched: [], notes: [] },
    };
    const controlSuffixedSchema = {
      ...validBase,
      schema: 'osc.ambient-work-record.v1\u001b[31m',
    };

    expect(() => verifyAmbientRecordText('{', 'bad.json')).toThrow(/Malformed ambient record JSON/);
    expect(() => buildAmbientTrustReport([], 'array.json')).toThrow(/record must be an object/);
    expect(() => reportFixture('malformed-schema.json')).toThrow(/record.schema/);
    expect(() => buildAmbientTrustReport(controlSuffixedSchema)).toThrow(/record.schema/);
    expect(() => buildAmbientTrustReport({ schema: 'osc.ambient-work-record.v1', runId: 'r', source: 'transcript-extraction', state: 'observed', observed: {} })).toThrow(/runtime/);
    expect(() => buildAmbientTrustReport({ schema: 'osc.ambient-work-record.v1', runId: 1, source: 'transcript-extraction', state: 'observed', runtime: {} })).toThrow(/runId/);
    expect(() => buildAmbientTrustReport({ schema: 'osc.ambient-work-record.v1', runId: 'r', source: 'transcript-extraction', state: 'observed', runtime: { adapter: 'a', spawned: false, status: 's', failureCode: null, markerState: null, tokenTotal: null } })).toThrow(/requires observed object/);
    expect(() => buildAmbientTrustReport({ schema: 'osc.ambient-work-record.v1', runId: 'r', source: 'transcript-extraction ', state: 'observed', runtime: { adapter: 'a', spawned: false, status: 's', failureCode: null, markerState: null, tokenTotal: null } })).toThrow(/requires observed object/);
    expect(() => buildAmbientTrustReport({ schema: 'osc.ambient-work-record.v1', runId: 'r', source: 'transcript-extraction', state: 'observed', runtime: { adapter: 'a', spawned: false, status: 's', failureCode: null, markerState: null, tokenTotal: null }, observed: [] })).toThrow(/observed must be an object/);
    expect(() => buildAmbientTrustReport({ ...validBase, observed: {} })).toThrow(/complete observed transcript facts/);
    expect(() => buildAmbientTrustReport({ ...validBase, runtime: { ...validBase.runtime, tokenTotal: -1 } })).toThrow(/non-negative integer/);
    expect(() => buildAmbientTrustReport({ ...validBase, observed: { ...validBase.observed, usage: [] } })).toThrow(/observed.usage/);
    expect(() => buildAmbientTrustReport({ ...validBase, observed: { ...validBase.observed, usage: { input_tokens: 1.5 } } })).toThrow(/non-negative integer/);
    expect(() => buildAmbientTrustReport({ ...validBase, observed: { ...validBase.observed, tool_calls: { shell: '1' } } })).toThrow(/tool_calls/);
    expect(() => buildAmbientTrustReport({ ...validBase, observed: { ...validBase.observed, files_touched: [1] } })).toThrow(/files_touched/);
    expect(() => buildAmbientTrustReport({ ...validBase, observed: { ...validBase.observed, usage: { input_tokens: '1' } } })).toThrow(/input_tokens/);
  });

  it('sanitizes hostile record strings, path labels, and terminal controls in reports and errors', () => {
    const report = reportFixture('redaction-sensitive.json');
    const rendered = renderAmbientTrustReport(report);
    const serialized = JSON.stringify(report);
    const pathLabel = sanitizeReportString('/Users/ali\u001b[31mce/sk-proj-AAAAAAAAAAAABBBBBBBBBBBBBBBB.json');

    for (const output of [rendered, serialized, pathLabel]) {
      expect(output).not.toContain('/Users/');
      expect(output).not.toContain('sk-proj-AAAAAAAA');
      expect(output).not.toContain('ghp_AAAAAAAAAAAA');
      expect(output).not.toContain('\u001b');
      expect(output).not.toContain('\r');
      expect(output).not.toContain('\u0000');
    }
    for (const output of [serialized, pathLabel]) expect(output).not.toContain('\n');
    expect(serialized).not.toContain('/[local-path-redacted]');
    expect(serialized).not.toContain('sk-[redacted]');
    expect(serialized).not.toContain('gh*_[redacted]');
    expect(serialized).not.toContain('APPROVED');
    expect(serialized).not.toContain('correctness certified');
    expect(serialized).not.toContain('retry authorized');
    expect(report.session_id).toMatch(/^unsafe-session-[a-f0-9]{12}$/);
    expect(report.source).toBe('unrecognized-source');
    expect(report.state).toBe('unrecognized-state');
    expect(report.runtime.adapter).toBe('unrecognized-adapter');
    expect(report.runtime.status).toBe('unrecognized-status');
    expect(report.runtime.failure_code).toBe('failure-recorded');
    expect(report.runtime.marker_state).toBe('unrecognized-marker-state');
    expect(report.transcript_observed.tool_census).toEqual([]);
    expect(report.transcript_observed.files_touched).toMatchObject({ count: 2, redacted_local_path_count: 2 });
    expect(report.transcript_observed.final_message_digest).toBeNull();
    expect(report.transcript_observed.fidelity_notes).toContain('tool-names-suppressed');
  });
});

describe('output writer', () => {
  it('chooses a gitignored .osc/state/ambient path inside an .osc repo and a cwd path otherwise', () => {
    const repo = mkdtempSync(join(tmpdir(), 'osc-cap-repo-'));
    const noRepo = mkdtempSync(join(tmpdir(), 'osc-cap-norepo-'));
    mkdirSync(join(repo, '.osc'), { recursive: true });
    expect(defaultOutPath(repo, 'sess-1')).toBe('.osc/state/ambient/sess-1.json');
    expect(defaultOutPath(noRepo, 'sess-1')).toBe('sess-1.ambient-record.json');
    // unsafe run-id characters are sanitized for the filename
    expect(defaultOutPath(noRepo, '../evil')).toBe('.._evil.ambient-record.json');
  });

  it('writes a valid record under the repo root', () => {
    const repo = mkdtempSync(join(tmpdir(), 'osc-cap-write-'));
    const record = captureRecord({ transcriptPath: codexFixture, format: 'codex' }).record;
    const written = writeCaptureRecord(repo, 'out/record.json', record);
    const parsed = JSON.parse(readFileSync(written, 'utf8'));
    expect(parsed.schema).toBe('osc.ambient-work-record.v1');
    expect(parsed.observed.assistant_turns).toBe(1);
  });
});

describe('usage errors', () => {
  it('reports a missing transcript as a usage error, not a thrown read crash', () => {
    expect(() => captureRecord({ transcriptPath: '/no/such/transcript.jsonl', format: 'codex' })).toThrow(CaptureUsageError);
  });
  it('requires a format or detection', () => {
    expect(() => captureRecord({ transcriptPath: codexFixture })).not.toThrow();
  });
});


describe.skipIf(process.platform === 'win32')('capture output path safety', () => {
  const record = captureRecord({ transcriptPath: codexFixture, format: 'codex' }).record;

  it.each(['relative', 'absolute'] as const)('refuses %s in-repository final links, including dangling links', (style) => {
    for (const targetKind of ['inside', 'outside', 'dangling'] as const) {
      const repo = mkdtempSync(join(tmpdir(), 'osc-cap-final-'));
      const outside = mkdtempSync(join(tmpdir(), 'osc-cap-outside-'));
      const transcript = join(repo, 'input.jsonl');
      const original = readFileSync(codexFixture, 'utf8');
      writeFileSync(transcript, original);
      const output = join(repo, 'out', 'record.json');
      const target = join(targetKind === 'outside' ? outside : repo, 'kept.md');
      mkdirSync(dirname(output), { recursive: true });
      if (targetKind !== 'dangling') writeFileSync(target, 'keep evidence\n');
      const link = targetKind === 'inside' ? relative(dirname(output), target) : target;
      symlinkSync(link, output);

      expect(() => writeCaptureRecord(repo, style === 'absolute' ? output : 'out/record.json', record, true, [transcript])).toThrow(/symlink/);
      expect(lstatSync(output).isSymbolicLink()).toBe(true);
      expect(readlinkSync(output)).toBe(link);
      if (targetKind === 'dangling') expect(existsSync(target)).toBe(false);
      else expect(readFileSync(target, 'utf8')).toBe('keep evidence\n');
      expect(readFileSync(transcript, 'utf8')).toBe(original);
    }
  });

  it.each(['relative', 'absolute'] as const)('refuses %s in-repository parent links before creating a missing child', (style) => {
    const repo = mkdtempSync(join(tmpdir(), 'osc-cap-parent-'));
    const target = join(repo, 'kept');
    mkdirSync(target);
    const parent = join(repo, 'linked');
    symlinkSync('kept', parent, 'dir');
    const output = join(parent, 'record.json');

    expect(() => writeCaptureRecord(repo, style === 'absolute' ? output : 'linked/record.json', record, true)).toThrow(/symlink/);
    expect(readlinkSync(parent)).toBe('kept');
    expect(readdirSync(target)).toEqual([]);
    expect(existsSync(join(target, 'record.json'))).toBe(false);
  });

  it('refuses a dangling in-repository parent without creating its target', () => {
    const repo = mkdtempSync(join(tmpdir(), 'osc-cap-dangling-parent-'));
    const parent = join(repo, 'linked');
    symlinkSync('missing', parent, 'dir');
    expect(() => writeCaptureRecord(repo, 'linked/record.json', record)).toThrow();
    expect(readlinkSync(parent)).toBe('missing');
    expect(existsSync(join(repo, 'missing'))).toBe(false);
  });

  it('refuses explicit external final links, including dangling links', () => {
    const repo = mkdtempSync(join(tmpdir(), 'osc-cap-external-root-'));
    for (const dangling of [false, true]) {
      const outside = mkdtempSync(join(tmpdir(), 'osc-cap-external-final-'));
      const target = join(outside, 'kept.md');
      if (!dangling) writeFileSync(target, 'keep external evidence\n');
      const output = join(outside, 'record.json');
      symlinkSync(target, output);
      expect(() => writeCaptureRecord(repo, output, record, true)).toThrow(/symlink/);
      expect(readlinkSync(output)).toBe(target);
      if (dangling) expect(existsSync(target)).toBe(false);
      else expect(readFileSync(target, 'utf8')).toBe('keep external evidence\n');
    }
  });

  it('supports regular relative, absolute, and explicit external outputs', () => {
    const repo = mkdtempSync(join(tmpdir(), 'osc-cap-regular-'));
    const outside = mkdtempSync(join(tmpdir(), 'osc-cap-external-regular-'));
    for (const [output, explicit] of [['relative/record.json', false], [join(repo, 'absolute.json'), false], [join(outside, 'new/record.json'), true], [join(outside, 'existing.json'), true]] as const) {
      if (output.endsWith('existing.json')) writeFileSync(output, 'old record');
      const written = writeCaptureRecord(repo, output, record, explicit);
      expect(JSON.parse(readFileSync(written, 'utf8')).schema).toBe('osc.ambient-work-record.v1');
    }
    expect(() => writeCaptureRecord(repo, join(outside, 'not-explicit.json'), record)).toThrow(/inside the repository/);
    expect(existsSync(join(outside, 'not-explicit.json'))).toBe(false);
  });

  it('supports repository-root aliases with physical and aliased absolute output prefixes', () => {
    const holder = mkdtempSync(join(tmpdir(), 'osc-cap-root-alias-'));
    const repo = join(holder, 'physical');
    const alias = join(holder, 'alias');
    mkdirSync(repo);
    symlinkSync(repo, alias, 'dir');
    for (const [root, output] of [[alias, 'relative.json'], [alias, join(repo, 'physical.json')], [repo, join(alias, 'alias.json')]] as const) {
      const written = writeCaptureRecord(root, output, record);
      expect(written).toBe(join(realpathSync(repo), basename(output)));
      expect(JSON.parse(readFileSync(written, 'utf8')).schema).toBe('osc.ambient-work-record.v1');
    }
    // A root alias does not authorize a second link below the root, even one that re-enters it.
    symlinkSync(repo, join(repo, 'reentry'), 'dir');
    expect(() => writeCaptureRecord(alias, join(alias, 'reentry', 'blocked.json'), record, true)).toThrow(/symlink/);
    expect(readlinkSync(join(repo, 'reentry'))).toBe(repo);
    expect(existsSync(join(repo, 'blocked.json'))).toBe(false);
  });

  it('preserves transcript protection through input and output aliases', () => {
    const holder = mkdtempSync(join(tmpdir(), 'osc-cap-input-alias-'));
    const repo = join(holder, 'physical');
    const rootAlias = join(holder, 'alias');
    mkdirSync(repo);
    symlinkSync(repo, rootAlias, 'dir');
    const transcript = join(repo, 'input.jsonl');
    const original = readFileSync(codexFixture, 'utf8');
    writeFileSync(transcript, original);
    const inputAlias = join(repo, 'input-alias.jsonl');
    const outputAlias = join(repo, 'output-alias.json');
    symlinkSync('input.jsonl', inputAlias);
    symlinkSync('input.jsonl', outputAlias);
    for (const [output, input] of [[transcript, inputAlias], [outputAlias, transcript], [join(rootAlias, 'input.jsonl'), inputAlias], [transcript, join(rootAlias, 'input.jsonl')]] as const) {
      expect(() => writeCaptureRecord(rootAlias, output, record, true, [input])).toThrow(/must not overwrite --transcript/);
    }
    expect(readFileSync(transcript, 'utf8')).toBe(original);
    expect(readlinkSync(inputAlias)).toBe('input.jsonl');
    expect(readlinkSync(outputAlias)).toBe('input.jsonl');
  });
});
