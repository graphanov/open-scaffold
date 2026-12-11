import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, posix, relative, resolve, sep } from 'node:path';
import { buildAmbientTrustReport, type AmbientTrustReport } from './capture.js';
import { isInside } from './path-safety.js';
import { redactPacketText } from './redaction.js';
import {
  evaluateCheckReceipts,
  observeGitState,
  parseMarkdownSections,
  readShiftHandover,
  type EvaluatedCheckReceipt,
  type ObservedGitState,
  type ShiftHandoverState,
  type ShiftNoteSource,
  type SnapshotStatus,
} from './shift.js';

export const RESUME_SCHEMA = 'open-scaffold.handoff.v2';
export const STATUS_SCHEMA = 'open-scaffold.status.v1';
export const DEFAULT_RESUME_MAX_CHARS = 4000;
export const MIN_RESUME_MAX_CHARS = 600;
export const MAX_RESUME_MAX_CHARS = 20000;

export interface ResumeOptions {
  maxChars?: number;
  ambientSession?: string;
  /** Invocation supplied by the caller; programmatic/MCP callers default to osc. */
  commandPrefix?: string;
  /** Caller working directory (defaults to scaffold root) for relative rerun suggestions. */
  callerCwd?: string;
}

export interface ResumeAmbientCapture {
  status: 'none' | 'included' | 'requested-unavailable' | 'unavailable';
  records: AmbientTrustReport[];
  warnings: string[];
  boundary: {
    observed_transcript_evidence_only: true;
    not_approval: true;
    not_correctness_certification: true;
    not_retry_authorization: true;
    not_execution_authority: true;
    not_spawn_authority: true;
  };
}

export interface ResumeSummary {
  schema: typeof RESUME_SCHEMA;
  initialized: boolean;
  context: { present: boolean; path: string | null };
  status: string;
  shift_handover: ShiftHandoverState;
  observed_git: ObservedGitState;
  observed_checks: EvaluatedCheckReceipt[];
  ambient_capture: ResumeAmbientCapture;
  next_bounded_action: string;
  next_commands: string[];
  boundary: {
    read_only: true;
    resume_packet_is_not_approval: true;
    human_owns_merge_publish_release: true;
  };
}

export interface ResumeResult {
  summary: ResumeSummary;
  packet: string;
}

export interface WorkspaceStatus {
  schema: typeof STATUS_SCHEMA;
  root: string;
  initialized: boolean;
  context: { present: boolean; path: string | null };
  shift_handover: {
    present: boolean;
    path: string;
    branch: string | null;
    is_branch_scoped: boolean;
    note_source: ShiftNoteSource;
    has_next_step: boolean;
  };
  observed_git: {
    is_git_repo: boolean;
    branch: string | null;
    head_short: string | null;
    dirty_count: number | null;
    status_ok: boolean;
    diff_stat: string | null;
  };
  checks: {
    total: number;
    passing: number;
    failing: number;
    unchanged: number;
    handover_only_changed: number;
    changed: number;
    unknown: number;
    damaged_skipped?: number;
    tracked_skipped?: number;
    latest: Array<{
      command: string;
      cwd: string;
      status: 'pass' | 'fail';
      recorded_at: string;
      snapshot_status: SnapshotStatus;
      stale_reason: string | null;
    }>;
  };
  ambient_captures: {
    count: number;
  };
}

const DEFAULT_AMBIENT_RECORD_LIMIT = 2;
const SAFE_AMBIENT_SESSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/;

const AMBIENT_BOUNDARY: ResumeAmbientCapture['boundary'] = {
  observed_transcript_evidence_only: true,
  not_approval: true,
  not_correctness_certification: true,
  not_retry_authorization: true,
  not_execution_authority: true,
  not_spawn_authority: true,
};

const isRegularEntry = (path: string, kind: 'file' | 'dir'): boolean => {
  try {
    const st = lstatSync(path);
    return kind === 'file' ? st.isFile() : st.isDirectory();
  } catch {
    return false;
  }
};

const tryRealpath = (path: string): string => {
  try {
    return realpathSync.native(resolve(path));
  } catch {
    return resolve(path);
  }
};

function hasOscNotebook(root: string): boolean {
  if (!isRegularEntry(join(root, '.osc'), 'dir')) return false;
  return (
    isRegularEntry(join(root, '.osc', 'context.md'), 'file') ||
    isRegularEntry(join(root, '.osc', 'handover.md'), 'file') ||
    isRegularEntry(join(root, '.osc', 'shifts'), 'dir')
  );
}

function readContextDigest(root: string): { present: boolean; text: string; sourcePath: string | null } {
  const candidates = [
    { path: join(root, '.osc', 'context.md'), relPath: '.osc/context.md', isContext: true },
    { path: join(root, 'MISSION.md'), relPath: 'MISSION.md', isContext: false },
  ];
  const source = candidates.find((c) => {
    if (!isRegularEntry(c.path, 'file')) return false;
    if (c.isContext && !isRegularEntry(join(root, '.osc'), 'dir')) return false;
    try {
      return isInside(realpathSync.native(resolve(root)), realpathSync.native(c.path));
    } catch {
      return false;
    }
  });
  if (!source) return { present: false, text: '', sourcePath: null };

  const raw = readFileSync(source.path, 'utf8');
  if (!source.isContext) {
    if (raw.includes('mission:unset') || raw.includes('TODO: define mission')) {
      return { present: false, text: '', sourcePath: null };
    }
    const paragraph =
      raw
        .split(/\r?\n/)
        .filter((l) => !/^#/.test(l.trim()))
        .join('\n')
        .split(/\n\s*\n/)
        .map((p) => p.trim())
        .find(Boolean) ?? '';
    return { present: true, text: redactPacketText(paragraph, 320), sourcePath: source.relPath };
  }

  if (raw.includes('context:unset') || raw.includes('TODO: define context')) {
    return { present: false, text: '', sourcePath: source.relPath };
  }
  const parts: string[] = [];
  const sections = parseMarkdownSections(raw);
  const firstHeadingLine = sections[0]?.line;
  const preambleLines = (firstHeadingLine ? raw.split(/\r?\n/).slice(0, firstHeadingLine - 1) : raw.split(/\r?\n/))
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !l.startsWith('<!--'));
  if (preambleLines.length) parts.push(redactPacketText(preambleLines.join(' '), 220));
  for (const section of sections) {
    const cleaned = section.body
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('<!--') && !/^todo:/i.test(l.replace(/^[-*]\s+/, '')))
      .map((l) => redactPacketText(l, MAX_RESUME_MAX_CHARS))
      .filter(Boolean);
    if (!cleaned.length) continue;
    if (/^constraints\b/i.test(section.heading)) {
      parts.push(`Constraints:\n${cleaned.map((l) => (l.startsWith('-') || l.startsWith('*') ? l : `- ${l}`)).join('\n')}`);
    } else if (!parts.length) {
      parts.push(redactPacketText(cleaned.join(' '), 220));
    }
  }
  return { present: true, text: parts.join('\n\n'), sourcePath: source.relPath };
}

function ambientCapture(
  status: ResumeAmbientCapture['status'],
  records: AmbientTrustReport[],
  warnings: string[] = [],
): ResumeAmbientCapture {
  return { status, records, warnings, boundary: { ...AMBIENT_BOUNDARY } };
}

function ambientDirectory(root: string): string | null {
  const dirs = [join(root, '.osc'), join(root, '.osc', 'state'), join(root, '.osc', 'state', 'ambient')];
  return dirs.every((d) => isRegularEntry(d, 'dir')) ? dirs[2] : null;
}

function listAmbientFiles(root: string): Array<{ name: string; path: string; mtimeMs: number }> {
  const dir = ambientDirectory(root);
  if (!dir) return [];
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith('.json'))
      .flatMap((name) => {
        const path = join(dir, name);
        try {
          const stat = lstatSync(path);
          if (!stat.isFile()) return [];
          return [{ name, path, mtimeMs: stat.mtimeMs }];
        } catch {
          return [];
        }
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
  } catch {
    return [];
  }
}

function compileAmbientCapture(root: string, requestedSession?: string): ResumeAmbientCapture {
  const requested = requestedSession !== undefined;
  const selector = requestedSession?.trim();
  if (requested && (!selector || !SAFE_AMBIENT_SESSION_PATTERN.test(selector) || selector.includes('/') || selector.includes('\\'))) {
    return ambientCapture('requested-unavailable', [], ['requested ambient session unavailable.']);
  }

  const dir = ambientDirectory(root);
  if (!dir) return ambientCapture(requested ? 'requested-unavailable' : 'none', [], requested ? ['requested ambient session unavailable.'] : []);

  const entries = listAmbientFiles(root);
  const selected = requested
    ? entries.filter((entry) => entry.name === `${selector}.json` || entry.name.replace(/\.json$/, '') === selector)
    : entries.slice(0, DEFAULT_AMBIENT_RECORD_LIMIT);
  if (selected.length === 0) return ambientCapture(requested ? 'requested-unavailable' : 'none', [], requested ? ['requested ambient session unavailable.'] : []);

  const records: AmbientTrustReport[] = [];
  const warnings: string[] = [];
  for (const entry of selected) {
    try {
      const parsed = JSON.parse(readFileSync(entry.path, 'utf8')) as unknown;
      records.push(buildAmbientTrustReport(parsed, entry.name));
    } catch {
      warnings.push('ambient capture record skipped: invalid or unreadable.');
    }
  }
  if (records.length === 0) {
    return ambientCapture(requested ? 'requested-unavailable' : 'unavailable', [], requested ? ['requested ambient session unavailable.'] : warnings);
  }
  return ambientCapture('included', records, warnings);
}

interface NextAction {
  action: string;
  commands: string[];
}
const nextAction = (action: string, ...commands: string[]): NextAction => ({ action, commands });

function deriveNextAction(input: {
  initialized: boolean;
  commandPrefix: string;
  callerRelCwd: string;
  shiftHandover: ShiftHandoverState;
  observedChecks: EvaluatedCheckReceipt[];
}): NextAction {
  const command = input.commandPrefix;
  if (!input.initialized && !input.shiftHandover.present && input.observedChecks.length === 0) {
    return nextAction(`Run ${command} init to set up .osc/ shift notes and local check receipts.`, `${command} init`);
  }

  const quoteArg = (value: string) => (/^[A-Za-z0-9_./:@=+-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`);
  const replayCheck = (check: EvaluatedCheckReceipt): string => {
    const cwdReplayable =
      !check.cwd ||
      check.cwd === '.' ||
      (!/[\r\n\0]/.test(check.cwd) && !check.cwd.includes('…') && !check.cwd.includes('[local-path omitted]') && !check.cwd.includes('[REDACTED]'));
    if (!check.replay_argv || !check.replay_argv.length || !cwdReplayable) return `${command} check -- <test-command>`;
    const checkCmd = `${command} check -- ${check.replay_argv.map(quoteArg).join(' ')}`;
    const cdRel = posix.relative(posix.resolve('/', input.callerRelCwd || '.'), posix.resolve('/', check.cwd || '.'));
    return cdRel && cdRel !== '.' ? `(cd ${quoteArg(cdRel)} && ${checkCmd})` : checkCmd;
  };

  const isActiveFailure = (item: EvaluatedCheckReceipt) =>
    item.status === 'fail' && ['unchanged', 'handover_only_changed'].includes(item.snapshot_status);
  const attentionChecks = input.observedChecks.filter(
    (item) => ['changed', 'head_moved', 'mutated_during_run'].includes(item.snapshot_status) || isActiveFailure(item),
  );
  const rerunCommands = [...new Set(attentionChecks.slice(0, 2).map(replayCheck))];

  if (input.shiftHandover.sections.next_step) {
    return nextAction(
      input.shiftHandover.sections.next_step,
      ...(rerunCommands.length ? rerunCommands : [`${command} check -- <test-command>`]),
      `${command} handover`,
    );
  }
  if (attentionChecks.length > 0) {
    const first = attentionChecks[0];
    const cwdHint = first.cwd && first.cwd !== '.' ? ` (in ${first.cwd})` : '';
    const msg = isActiveFailure(first)
      ? `Fix and re-run failed check (${first.command}${cwdHint}: exit ${first.exit_code}) before handing off.`
      : `Re-run check (${first.command}${cwdHint}: ${first.stale_reason ?? 'Git-visible snapshot changed'}) if its inputs changed.`;
    return nextAction(msg, ...rerunCommands, `${command} handover`);
  }
  if (input.shiftHandover.present) {
    return nextAction(
      `Update ${input.shiftHandover.path} with current progress or run a check with ${command} check.`,
      `${command} handover --state "<status>" --next "<next step>"`,
      `${command} check -- <test-command>`,
    );
  }
  return nextAction(
    `Leave a shift handover note or run a verified check before switching sessions.`,
    `${command} handover --state "<status>" --next "<next step>"`,
    `${command} check -- <test-command>`,
  );
}

function statusLine(input: { initialized: boolean; shiftHandover: ShiftHandoverState }): string {
  if (!input.initialized && !input.shiftHandover.present) return 'not initialized';
  if (input.shiftHandover.present) {
    const branchLabel = input.shiftHandover.branch ? `branch ${input.shiftHandover.branch}` : 'default branch';
    return `shift handover (${branchLabel}; ${input.shiftHandover.path})`;
  }
  return 'initialized (no shift handover recorded yet)';
}

function renderAmbientSummary(record: AmbientTrustReport, includeSamples: boolean): string {
  const span = record.transcript_observed.session_span.available
    ? `${record.transcript_observed.session_span.started_at} to ${record.transcript_observed.session_span.ended_at}`
    : 'unavailable';
  const tools =
    record.transcript_observed.tool_census.length > 0
      ? record.transcript_observed.tool_census
          .slice(0, includeSamples ? 5 : 3)
          .map((entry) => `${entry.name}=${entry.count}`)
          .join(', ')
      : 'none observed';
  const files = record.transcript_observed.files_touched;
  const fileParts = [
    `count=${files.count}`,
    includeSamples && files.samples.length > 0 ? `samples=${files.samples.slice(0, 3).join(', ')}` : null,
    files.redacted_local_path_count > 0 ? `redacted=${files.redacted_local_path_count}` : null,
    files.suppressed_count > 0 ? `suppressed=${files.suppressed_count}` : null,
  ]
    .filter(Boolean)
    .join('; ');
  const digest = record.transcript_observed.final_message_digest ?? 'unavailable';
  const fidelity = record.transcript_observed.fidelity_notes.slice(0, includeSamples ? 4 : 2).join(', ');
  return [
    `${record.session_id} — source=${record.source}; adapter=${record.runtime.adapter}; state=${record.state}`,
    `span=${span}`,
    `tools=${tools}`,
    `files=${fileParts || 'count=0'}`,
    `final_digest=${digest}`,
    `fidelity=${fidelity}`,
  ].join('; ');
}

function renderAmbientCapture(summary: ResumeSummary, mode: 'full' | 'brief' | 'none'): string[] {
  const ambient = summary.ambient_capture;
  if ((mode === 'none' && ambient.status !== 'requested-unavailable') || ambient.status === 'none') return [];
  const lines = ['## Session history (ambient capture)', ''];
  if (ambient.status === 'requested-unavailable') {
    lines.push('Requested ambient session unavailable.');
  } else if (ambient.records.length > 0) {
    lines.push(
      ...ambient.records
        .slice(0, mode === 'full' ? DEFAULT_AMBIENT_RECORD_LIMIT : 1)
        .map((record) => `- ${renderAmbientSummary(record, mode === 'full')}`),
    );
    if (ambient.warnings.length > 0 && mode === 'full') lines.push(`- Warnings: ${ambient.warnings.slice(0, 3).join(' | ')}`);
  } else if (ambient.status === 'unavailable') {
    lines.push('Ambient capture records unavailable.');
  }
  lines.push(
    '',
    'Boundary: ambient capture is passive session-history evidence only (timing, tool counts, files touched); it does not record rationale or grant approval.',
    '',
  );
  return lines;
}

function renderRecentList(heading: string, items: string[], path: string): string[] {
  if (!items.length) return [];
  const omitted = Math.max(0, items.length - 4);
  const tail = items.slice(-4).map((entry) => `- ${entry}`);
  if (omitted > 0) tail.push(`- (+${omitted} older in ${path})`);
  return [heading, ...tail];
}

function formatSnapshotLabel(check: EvaluatedCheckReceipt): string {
  if (check.snapshot_status === 'unchanged') return 'unchanged';
  if (check.snapshot_status === 'handover_only_changed') return check.stale_reason ?? 'differs only at handover path';
  if (check.snapshot_status === 'unknown') return 'unknown';
  return `changed (${check.stale_reason ?? check.snapshot_status})`;
}

function renderShiftAndProof(summary: ResumeSummary, checkDiagnostics: string[] = [], trackedDiagnostics: string[] = []): string[] {
  const lines: string[] = [];
  const shift = summary.shift_handover;
  if (shift.present) {
    lines.push(`## Shift handover (${shift.path})`, '');
    if (shift.sections.state) lines.push(`State: ${shift.sections.state}`);
    lines.push(...renderRecentList('Decisions:', shift.sections.decisions, shift.path));
    lines.push(...renderRecentList('Dead ends:', shift.sections.dead_ends, shift.path));
    lines.push(...renderRecentList('Verified (recorded history; authorship unverified):', shift.sections.verified, shift.path));
    if (shift.sections.next_step) lines.push(`Next step: ${shift.sections.next_step}`);
    lines.push('');
  }
  const checks = summary.observed_checks;
  const git = summary.observed_git;
  if (checks.length > 0 || git.is_git_repo) {
    lines.push('## Observed checks & Git', '');
    if (git.is_git_repo) {
      const dirty =
        git.status_ok === false || git.dirty_count === null
          ? 'working tree status unknown'
          : git.dirty_count > 0
            ? `${git.dirty_count} dirty file(s)`
            : 'clean working tree';
      lines.push(`Git: branch=${git.branch ?? 'detached'} @ ${git.head_short ?? 'no-commits'} (${dirty})${git.diff_stat ? `; ${git.diff_stat}` : ''}`);
    }
    for (const check of checks.slice(0, 4)) {
      const cwdPart = check.cwd && check.cwd !== '.' ? check.cwd : '.';
      lines.push(`- Last local run: ${check.status.toUpperCase()} (\`${check.command}\`, cwd=${cwdPart}, ${check.recorded_at}) | Git-visible snapshot: ${formatSnapshotLabel(check)}`);
    }
    if (checks.length > 0) {
      const hasHandoverOnlyPass = checks.some((c) => c.status === 'pass' && c.snapshot_status === 'handover_only_changed');
      const hasUnchangedPass = checks.some((c) => c.status === 'pass' && c.snapshot_status === 'unchanged');
      if (hasHandoverOnlyPass) {
        lines.push('Rerun guidance: passing checks marked "differs only at handover path" can be skipped on this checkout if they do not read the handover note; rerun any check that reads handover docs or gitignored inputs.');
      } else if (hasUnchangedPass) {
        lines.push('Rerun guidance: passing checks marked "unchanged" can be skipped on this checkout if no gitignored inputs changed.');
      }
      lines.push('Scope: same local checkout only; Git-visible hashing excludes gitignored files and unwrapped runs, and cannot prove inputs stayed constant during execution.');
    }
    if (checkDiagnostics.length > 0) {
      lines.push(`Warning: skipped ${checkDiagnostics.length} damaged check receipt(s) under .osc/state/checks/.`);
    }
    if (trackedDiagnostics.length > 0) {
      lines.push(`Warning: ignored ${trackedDiagnostics.length} Git-tracked check receipt(s) under .osc/state/checks/ (receipts must be untracked local files).`);
    }
    lines.push('');
  }
  return lines;
}

function nextActionLines(action: string, commands: string[]): string[] {
  return ['## Next actions', '', `1. ${action}`, ...commands.map((command, index) => `${index + 2}. \`${command}\``), ''];
}

function finishPacket(lines: string[]): string {
  return [
    ...lines,
    'Boundary: read-only packet compiled from local repo files and check receipts. It is not approval and grants no merge, publish, release, or spawn authority.',
    '',
  ].join('\n');
}

function renderPacket(
  summary: ResumeSummary,
  extras: { contextText: string; ambientMode: 'full' | 'brief' | 'none'; checkDiagnostics?: string[]; trackedDiagnostics?: string[] },
): string {
  const lines = ['# Handoff Packet', '', `Status: ${summary.status}`, ''];
  if (extras.contextText) {
    lines.push(`## Project context (${summary.context.path ?? '.osc/context.md'})`, '', extras.contextText, '');
  }
  lines.push(...renderShiftAndProof(summary, extras.checkDiagnostics, extras.trackedDiagnostics));
  lines.push(...renderAmbientCapture(summary, extras.ambientMode));
  return finishPacket([...lines, ...nextActionLines(summary.next_bounded_action, summary.next_commands.slice(0, 4))]);
}

function trimSummaryForPacket(summary: ResumeSummary, itemCap: number, proseCap: number): ResumeSummary {
  const s = summary.shift_handover.sections;
  const clip = (value: string, max: number) => (value.length <= max ? value : `${value.slice(0, Math.max(1, max - 1)).trimEnd()}…`);
  return {
    ...summary,
    shift_handover: {
      ...summary.shift_handover,
      sections: {
        state: clip(s.state, proseCap),
        decisions: s.decisions.slice(-2).map((d) => clip(d, itemCap)),
        dead_ends: s.dead_ends.slice(-2).map((d) => clip(d, itemCap)),
        verified: s.verified.slice(-2).map((d) => clip(d, itemCap)),
        next_step: clip(s.next_step, proseCap),
      },
    },
  };
}

function appendFittingCommands(commands: string[], extras: string[], render: () => string, maxChars: number): void {
  if (!commands.length) return;
  for (const command of extras) {
    commands.push(command);
    if (render().length > maxChars) {
      commands.pop();
      break;
    }
  }
}

function renderCompactPacket(summary: ResumeSummary, maxChars: number, contextText = '', checkDiagnostics: string[] = [], trackedDiagnostics: string[] = []): string {
  const shift = summary.shift_handover;
  const contextPath = summary.context.path;
  const readPaths = [
    ...(shift.present ? [shift.path] : []),
    ...(contextPath ? [contextPath] : []),
  ].join(', ');
  const omissionNote = readPaths
    ? `Omitted under ${maxChars}-char budget: read ${readPaths}.`
    : `Omitted under ${maxChars}-char budget; see --json.`;
  const header = shift.present
    ? ['# Handoff Packet', '', `Shift: ${shift.path}${contextPath ? ` | Context: ${contextPath}` : ''}`, '']
    : ['# Handoff Packet', '', `Status: ${summary.status}`, ''];
  if (summary.ambient_capture.status === 'requested-unavailable') {
    header.push('Requested ambient session unavailable.', '');
  }
  if (checkDiagnostics.length > 0) {
    header.push(`Warning: skipped ${checkDiagnostics.length} damaged check receipt(s) under .osc/state/checks/.`, '');
  }
  if (trackedDiagnostics.length > 0) {
    header.push(`Warning: ignored ${trackedDiagnostics.length} Git-tracked check receipt(s) under .osc/state/checks/ (receipts must be untracked local files).`, '');
  }
  const commands = summary.next_commands.slice(0, 1);
  let action = summary.next_bounded_action;
  let contextLines: string[] = [];
  const render = () => finishPacket([...header, ...contextLines, ...nextActionLines(action, commands), omissionNote, '']);
  if (contextText.trim()) {
    const compactContext = contextText.replace(/\s+/g, ' ').trim();
    const baseLen = render().length;
    const room = maxChars - baseLen - 16; // `Context: ` + trailing blank line
    if (room >= 24) {
      const excerpt = compactContext.length <= room ? compactContext : `${compactContext.slice(0, room - 1).trimEnd()}…`;
      contextLines = [`Context: ${excerpt}`, ''];
      if (render().length > maxChars) contextLines = [];
    }
  }
  if (render().length > maxChars && commands.length && maxChars - finishPacket([...header, ...nextActionLines('…', commands), omissionNote, '']).length < 32) {
    commands.pop();
  }
  if (render().length > maxChars) {
    const avail = Math.max(0, maxChars - finishPacket([...header, ...nextActionLines('', commands), omissionNote, '']).length);
    action = avail >= 8 ? `${summary.next_bounded_action.slice(0, avail - 1).trimEnd()}…` : 'See handover.';
  }
  appendFittingCommands(commands, summary.next_commands.slice(1, 3), render, maxChars);
  const out = render();
  return out.length <= maxChars ? out : `${out.slice(0, Math.max(1, maxChars - 1))}…`;
}

export function compileResume(root = process.cwd(), options: ResumeOptions = {}): ResumeResult {
  const maxChars = options.maxChars ?? DEFAULT_RESUME_MAX_CHARS;
  if (!Number.isInteger(maxChars) || maxChars < MIN_RESUME_MAX_CHARS || maxChars > MAX_RESUME_MAX_CHARS) {
    throw new Error(`maxChars must be an integer between ${MIN_RESUME_MAX_CHARS} and ${MAX_RESUME_MAX_CHARS}`);
  }
  const initialized = hasOscNotebook(root);
  const context = readContextDigest(root);
  const observedGit = observeGitState(root);
  const shiftHandover = readShiftHandover(root, undefined, observedGit);
  const checkDiagnostics: string[] = [];
  const trackedDiagnostics: string[] = [];
  const observedChecks = initialized || shiftHandover.present
    ? evaluateCheckReceipts(root, observedGit, { diagnostics: checkDiagnostics, trackedDiagnostics })
    : [];
  const ambient = compileAmbientCapture(root, options.ambientSession);

  const rawRelCaller = options.callerCwd ? relative(tryRealpath(root), tryRealpath(options.callerCwd)) : '.';
  const relCaller = sep === '\\' ? rawRelCaller.replace(/\\/g, '/') : rawRelCaller;
  const callerRelCwd = !relCaller || relCaller === '.' || relCaller.startsWith('..') || /^[A-Za-z]:/.test(relCaller) ? '.' : relCaller;

  const next = deriveNextAction({
    initialized,
    commandPrefix: options.commandPrefix ?? 'osc',
    callerRelCwd,
    shiftHandover,
    observedChecks,
  });

  const summary: ResumeSummary = {
    schema: RESUME_SCHEMA,
    initialized,
    context: { present: context.present, path: context.sourcePath },
    status: statusLine({ initialized, shiftHandover }),
    shift_handover: shiftHandover,
    observed_git: observedGit,
    observed_checks: observedChecks,
    ambient_capture: ambient,
    next_bounded_action: next.action,
    next_commands: next.commands,
    boundary: {
      read_only: true,
      resume_packet_is_not_approval: true,
      human_owns_merge_publish_release: true,
    },
  };

  let packet = renderPacket(summary, { contextText: context.text, ambientMode: 'full', checkDiagnostics, trackedDiagnostics });
  if (packet.length > maxChars) packet = renderPacket(summary, { contextText: context.text, ambientMode: 'brief', checkDiagnostics, trackedDiagnostics });
  if (packet.length > maxChars) packet = renderPacket(summary, { contextText: context.text, ambientMode: 'none', checkDiagnostics, trackedDiagnostics });
  if (packet.length > maxChars) {
    const boundedContext = context.text.length <= 360 ? context.text : `${context.text.slice(0, 359).trimEnd()}…`;
    packet = renderPacket(trimSummaryForPacket(summary, 110, 160), { contextText: boundedContext, ambientMode: 'none', checkDiagnostics, trackedDiagnostics });
  }
  if (packet.length > maxChars) packet = renderCompactPacket(summary, maxChars, context.text, checkDiagnostics, trackedDiagnostics);

  return { summary, packet };
}

export function getWorkspaceStatus(root = process.cwd()): WorkspaceStatus {
  const absRoot = resolve(root);
  const initialized = hasOscNotebook(absRoot);
  const context = readContextDigest(absRoot);
  const observedGit = observeGitState(absRoot);
  const shift = readShiftHandover(absRoot, undefined, observedGit);
  const checkDiagnostics: string[] = [];
  const trackedDiagnostics: string[] = [];
  const checks = initialized || shift.present
    ? evaluateCheckReceipts(absRoot, observedGit, { limit: Infinity, diagnostics: checkDiagnostics, trackedDiagnostics })
    : [];
  const ambientCount = listAmbientFiles(absRoot).length;

  let passing = 0;
  let failing = 0;
  let unchanged = 0;
  let handoverOnly = 0;
  let changed = 0;
  let unknown = 0;
  for (const c of checks) {
    if (c.status === 'pass') passing += 1;
    else failing += 1;
    if (c.snapshot_status === 'unchanged') unchanged += 1;
    else if (c.snapshot_status === 'handover_only_changed') handoverOnly += 1;
    else if (c.snapshot_status === 'unknown') unknown += 1;
    else changed += 1;
  }

  return {
    schema: STATUS_SCHEMA,
    root: absRoot,
    initialized,
    context: { present: context.present, path: context.sourcePath },
    shift_handover: {
      present: shift.present,
      path: shift.path,
      branch: shift.branch,
      is_branch_scoped: shift.is_branch_scoped,
      note_source: shift.note_source ?? 'none',
      has_next_step: Boolean(shift.sections.next_step),
    },
    observed_git: {
      is_git_repo: observedGit.is_git_repo,
      branch: observedGit.branch,
      head_short: observedGit.head_short,
      dirty_count: observedGit.dirty_count,
      status_ok: observedGit.status_ok ?? true,
      diff_stat: observedGit.diff_stat,
    },
    checks: {
      total: checks.length,
      passing,
      failing,
      unchanged,
      handover_only_changed: handoverOnly,
      changed,
      unknown,
      ...(checkDiagnostics.length > 0 ? { damaged_skipped: checkDiagnostics.length } : {}),
      ...(trackedDiagnostics.length > 0 ? { tracked_skipped: trackedDiagnostics.length } : {}),
      latest: checks.slice(0, 4).map((c) => ({
        command: c.command,
        cwd: c.cwd,
        status: c.status,
        recorded_at: c.recorded_at,
        snapshot_status: c.snapshot_status,
        stale_reason: c.stale_reason,
      })),
    },
    ambient_captures: {
      count: ambientCount,
    },
  };
}
