import { compileResume, getWorkspaceStatus, MAX_RESUME_MAX_CHARS, MIN_RESUME_MAX_CHARS } from './resume.js';
import { evaluateCheckReceipts, observeGitState, readShiftHandover } from './shift.js';

export class McpJsonRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = 'McpJsonRpcError';
    this.code = code;
    this.data = data;
  }
}

export interface McpToolContext {
  root: string;
  requestId?: string | number | null;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
}

type JsonRecord = Record<string, unknown>;

const TOOL_ALLOWED_ARGS: Record<string, ReadonlySet<string>> = {
  get_handoff: new Set(['ambient_session', 'max_chars', 'include_history']),
  get_shift: new Set(['branch']),
  get_status: new Set([]),
};

const MAX_COMPACT_WIRE_BYTES = 6000;

function objectSchema(properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> {
  return {
    type: 'object',
    additionalProperties: false,
    properties,
    required,
  };
}

export function listMcpTools(): McpToolDefinition[] {
  return [
    {
      name: 'get_handoff',
      description:
        'Compile the bounded read-only shift handoff packet from .osc/context.md, this branch shift handover, live Git state, and local check receipts. Compact wire output (<= 6 KB) is the default; pass include_history: true for full unclipped fields.',
      inputSchema: objectSchema({
        ambient_session: { type: 'string' },
        max_chars: { type: 'integer', minimum: MIN_RESUME_MAX_CHARS, maximum: MAX_RESUME_MAX_CHARS },
        include_history: { type: 'boolean' },
      }),
      outputSchema: objectSchema({ packet: { type: 'string' }, summary: { type: 'object' } }, ['packet', 'summary']),
    },
    {
      name: 'get_shift',
      description:
        'Read the branch-aware shift handover, live observed Git state, and local observed check receipts (omitting checkout-local checks on off-branch requests). Read-only.',
      inputSchema: objectSchema({ branch: { type: 'string' } }),
      outputSchema: objectSchema(
        {
          shift: { type: 'object' },
          observed_git: { type: 'object' },
          observed_checks: { type: 'array' },
        },
        ['shift', 'observed_git', 'observed_checks'],
      ),
    },
    {
      name: 'get_status',
      description:
        'Return read-only Open Scaffold workspace status: .osc/ notebook initialization, context file, active branch shift note, live Git summary, local check freshness counts, and captured session count.',
      inputSchema: objectSchema({}),
      outputSchema: objectSchema(
        {
          schema: { type: 'string' },
          root: { type: 'string' },
          initialized: { type: 'boolean' },
          context: { type: 'object' },
          shift_handover: { type: 'object' },
          observed_git: { type: 'object' },
          checks: { type: 'object' },
          ambient_captures: { type: 'object' },
        },
        ['schema', 'initialized', 'context', 'shift_handover', 'observed_git', 'checks', 'ambient_captures'],
      ),
    },
  ];
}

function assertAllowedArgs(name: string, input: JsonRecord): void {
  const allowed = TOOL_ALLOWED_ARGS[name];
  if (!allowed) return;
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) {
      const safeKey = key.length <= 64 ? key : `${key.slice(0, 63)}…`;
      throw new McpJsonRpcError(-32602, `Unknown argument for ${name}: ${safeKey}`);
    }
  }
}

export function callMcpTool(name: string, args: unknown, context: McpToolContext): unknown {
  const input = asRecord(args);
  assertAllowedArgs(name, input);
  switch (name) {
    case 'get_handoff':
      return getHandoff(context.root, input, context.requestId ?? 1);
    case 'get_shift':
      return getShift(context.root, optionalString(input, 'branch') ?? null);
    case 'get_status':
      return getWorkspaceStatus(context.root);
    default:
      throw new McpJsonRpcError(-32601, `Unknown MCP tool: ${name}`);
  }
}

function asRecord(value: unknown): JsonRecord {
  if (value === undefined) return {};
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new McpJsonRpcError(-32602, 'Tool arguments must be an object');
  return value as JsonRecord;
}

function optionalString(args: JsonRecord, key: string): string | undefined {
  if (!Object.prototype.hasOwnProperty.call(args, key) || args[key] === undefined) return undefined;
  const value = args[key];
  if (typeof value !== 'string') throw new McpJsonRpcError(-32602, `Argument ${key} must be a string`);
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function optionalInteger(args: JsonRecord, key: string): number | undefined {
  if (!Object.prototype.hasOwnProperty.call(args, key) || args[key] === undefined) return undefined;
  const value = args[key];
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    throw new McpJsonRpcError(-32602, `Argument ${key} must be an integer`);
  }
  return value;
}

function optionalBoolean(args: JsonRecord, key: string): boolean | undefined {
  if (!Object.prototype.hasOwnProperty.call(args, key) || args[key] === undefined) return undefined;
  const value = args[key];
  if (typeof value !== 'boolean') throw new McpJsonRpcError(-32602, `Argument ${key} must be a boolean`);
  return value;
}

function asMcpError(error: unknown, prefix: string): McpJsonRpcError {
  if (error instanceof McpJsonRpcError) return error;
  return new McpJsonRpcError(-32000, `${prefix}: ${error instanceof Error ? error.message : String(error)}`);
}

function getShift(root: string, requestedBranch: string | null): Record<string, unknown> {
  const observedGit = observeGitState(root);
  const shift = readShiftHandover(root, requestedBranch ?? undefined, observedGit);
  let checksScope: 'checked_out_branch' | 'detached_head' | 'unavailable_off_branch' | 'no_git' = 'checked_out_branch';
  let checksNote: string | null = null;
  let observedChecks: ReturnType<typeof evaluateCheckReceipts> = [];
  if (observedGit.identity_ok === false) {
    [checksScope, checksNote] = ['unavailable_off_branch', 'Git checkout identity could not be verified; checkout-local check receipts are omitted.'];
  } else if (!observedGit.is_git_repo) {
    [checksScope, checksNote] = ['no_git', 'Directory is not a Git repository; checkout-local check receipts are unavailable.'];
  } else if (requestedBranch !== null && (observedGit.branch === null || requestedBranch !== observedGit.branch)) {
    [checksScope, checksNote] = [
      'unavailable_off_branch',
      `Requested branch "${requestedBranch}" differs from checked-out ${observedGit.branch ? `branch "${observedGit.branch}"` : 'detached HEAD'}; checkout-local check receipts are omitted.`,
    ];
  } else {
    if (requestedBranch === null && observedGit.branch === null) {
      [checksScope, checksNote] = ['detached_head', 'Checkout is on detached HEAD; only detached-HEAD check receipts are included.'];
    }
    observedChecks = evaluateCheckReceipts(root, observedGit);
  }
  return {
    shift: {
      ...shift,
      requested_branch: requestedBranch,
      observed_branch: observedGit.is_git_repo ? observedGit.branch : null,
      note_source: shift.note_source ?? 'none',
      checks_scope: checksScope,
      checks_note: checksNote,
    },
    observed_git: observedGit,
    observed_checks: observedChecks,
  };
}

function compactRpcBytes(payload: Record<string, unknown>, requestId: string | number | null): number {
  const rpc = {
    jsonrpc: '2.0',
    id: requestId,
    result: { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload },
  };
  const bodyBytes = Buffer.byteLength(JSON.stringify(rpc), 'utf8');
  // Measure worst-case MCP stdio wire framing (Content-Length header >= newline delimiter).
  return Buffer.byteLength(`Content-Length: ${bodyBytes}\r\n\r\n`, 'utf8') + bodyBytes;
}

function capText(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let out = '';
  for (const ch of text) {
    if (Buffer.byteLength(`${out}${ch}…`, 'utf8') > maxBytes) break;
    out += ch;
  }
  return `${out.trimEnd()}…`;
}

function getHandoff(root: string, input: JsonRecord, requestId: string | number | null): Record<string, unknown> {
  const maxChars = optionalInteger(input, 'max_chars');
  if (maxChars !== undefined && (maxChars < MIN_RESUME_MAX_CHARS || maxChars > MAX_RESUME_MAX_CHARS)) {
    throw new McpJsonRpcError(-32602, `max_chars must be an integer between ${MIN_RESUME_MAX_CHARS} and ${MAX_RESUME_MAX_CHARS}`);
  }
  const includeHistory = optionalBoolean(input, 'include_history');
  const compactMode = includeHistory !== true;
  try {
    // Default compact mode starts with enough room to preserve .osc/context.md constraints
    // for locked-down / fileless hosts, then trims only if the actual framed wire response exceeds 6 KB.
    const effectiveMaxChars = compactMode ? Math.min(maxChars ?? 2000, 2400) : maxChars;
    const result = compileResume(root, {
      ambientSession: optionalString(input, 'ambient_session'),
      maxChars: effectiveMaxChars,
    });
    if (!compactMode) return { packet: result.packet, summary: result.summary };

    const compactChecks = result.summary.observed_checks.map((c) => ({
      command: c.command,
      cwd: c.cwd,
      status: c.status,
      exit_code: c.exit_code,
      duration_ms: c.duration_ms,
      recorded_at: c.recorded_at,
      branch: c.branch,
      head_short: c.head_short,
      freshness: c.freshness,
      snapshot_status: c.snapshot_status,
      stale_reason: c.stale_reason,
    }));
    const compactGit = {
      is_git_repo: result.summary.observed_git.is_git_repo,
      branch: result.summary.observed_git.branch,
      head_short: result.summary.observed_git.head_short,
      dirty_count: result.summary.observed_git.dirty_count,
      status_ok: result.summary.observed_git.status_ok ?? true,
      dirty_files: result.summary.observed_git.dirty_files.slice(0, 5),
      diff_stat: result.summary.observed_git.diff_stat,
    };
    const compactSummary: Record<string, unknown> = {
      ...result.summary,
      observed_git: compactGit,
      observed_checks: compactChecks,
    };

    let packet = result.packet;
    const payload = () => ({ packet, summary: compactSummary });
    const fitPacket = () => {
      const suffix = '… [Compact cap; use get_shift or include_history:true]';
      const emptyBytes = compactRpcBytes({ packet: suffix, summary: compactSummary }, requestId);
      const avail = Math.max(0, Math.floor((MAX_COMPACT_WIRE_BYTES - emptyBytes) / 2) - 8);
      packet = avail > 0 ? `${packet.slice(0, avail).trimEnd()}${suffix}` : suffix;
      while (compactRpcBytes(payload(), requestId) > MAX_COMPACT_WIRE_BYTES && packet.length > 24) {
        packet = `${packet.slice(0, Math.max(12, packet.length - 40)).trimEnd()}…`;
      }
      if (compactRpcBytes(payload(), requestId) > MAX_COMPACT_WIRE_BYTES) packet = '…';
    };

    const trimLevels = [
      { checkCap: 4, shiftList: 4, shiftItem: 220, shiftProse: 320, ambientCap: 2, dirtyCap: 5, actionChars: 160, cmdCap: 2, trimPacket: false, minimal: false },
      { checkCap: 2, shiftList: 2, shiftItem: 100, shiftProse: 120, ambientCap: 1, dirtyCap: 3, actionChars: 160, cmdCap: 2, trimPacket: false, minimal: false },
      { checkCap: 1, shiftList: 1, shiftItem: 70, shiftProse: 90, ambientCap: 0, dirtyCap: 2, actionChars: 160, cmdCap: 2, trimPacket: false, minimal: false },
      { checkCap: 1, shiftList: 0, shiftItem: 0, shiftProse: 70, ambientCap: 0, dirtyCap: 1, actionChars: 100, cmdCap: 1, trimPacket: true, minimal: false },
      { checkCap: 0, shiftList: 0, shiftItem: 0, shiftProse: 0, ambientCap: 0, dirtyCap: 0, actionChars: 80, cmdCap: 0, trimPacket: true, minimal: true },
    ];
    for (const lvl of trimLevels) {
      if (compactRpcBytes(payload(), requestId) <= MAX_COMPACT_WIRE_BYTES) break;
      const s = result.summary.shift_handover.sections;
      const clip = (items: string[]) => (lvl.shiftList > 0 ? items.slice(-lvl.shiftList).map((x) => capText(x, lvl.shiftItem)) : []);
      compactSummary.shift_handover = {
        ...result.summary.shift_handover,
        ...(lvl.minimal && result.summary.shift_handover.branch ? { branch: capText(result.summary.shift_handover.branch, 96) } : {}),
        sections: {
          state: lvl.shiftProse > 0 ? capText(s.state, lvl.shiftProse) : '',
          decisions: clip(s.decisions),
          dead_ends: clip(s.dead_ends),
          verified: clip(s.verified),
          next_step: lvl.shiftProse > 0 ? capText(s.next_step, lvl.shiftProse) : '',
        },
      };
      compactSummary.observed_git = {
        ...compactGit,
        ...(lvl.minimal && compactGit.branch ? { branch: capText(compactGit.branch, 96) } : {}),
        dirty_files: lvl.dirtyCap > 0 ? compactGit.dirty_files.slice(0, lvl.dirtyCap).map((f) => capText(f, 80)) : [],
        diff_stat: lvl.dirtyCap > 0 && compactGit.diff_stat ? capText(compactGit.diff_stat, 80) : null,
      };
      compactSummary.observed_checks = compactChecks.slice(0, lvl.checkCap);
      compactSummary.ambient_capture = {
        ...result.summary.ambient_capture,
        records: result.summary.ambient_capture.records.slice(0, lvl.ambientCap),
        ...(lvl.minimal ? { warnings: [] } : {}),
      };
      compactSummary.next_bounded_action = capText(result.summary.next_bounded_action, lvl.actionChars);
      compactSummary.next_commands = result.summary.next_commands.slice(0, lvl.cmdCap);
      if (lvl.minimal) compactSummary.status = capText(result.summary.status, 100);
      compactSummary.summary_truncated = true;
      if (lvl.trimPacket && compactRpcBytes(payload(), requestId) > MAX_COMPACT_WIRE_BYTES) fitPacket();
    }
    if (compactRpcBytes(payload(), requestId) > MAX_COMPACT_WIRE_BYTES) {
      compactSummary.observed_git = {
        is_git_repo: compactGit.is_git_repo,
        branch: null,
        head_short: compactGit.head_short,
        dirty_count: compactGit.dirty_count,
        status_ok: compactGit.status_ok,
        dirty_files: [],
        diff_stat: null,
      };
      compactSummary.shift_handover = {
        ...result.summary.shift_handover,
        branch: null,
        sections: { state: '', decisions: [], dead_ends: [], verified: [], next_step: '' },
      };
      fitPacket();
    }
    if (compactRpcBytes(payload(), requestId) > MAX_COMPACT_WIRE_BYTES) {
      throw new McpJsonRpcError(
        -32602,
        `Request id is too large to fit compact get_handoff within the ${MAX_COMPACT_WIRE_BYTES}-byte wire limit; use a shorter id or pass include_history: true`,
      );
    }
    return payload();
  } catch (error) {
    throw asMcpError(error, 'handoff packet compilation failed');
  }
}
