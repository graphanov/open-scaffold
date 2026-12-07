import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join, posix, relative, resolve } from 'node:path';
import { buildAmbientTrustReport, type AmbientTrustReport } from './capture.js';
import { redactPacketText } from './handoff.js';
import { loadAcceptedImprovements, readFeedback } from './feedback.js';
import { isInside } from './path-safety.js';
import { inspectScaffold, parseChecklist, parsePlanFile, type ChecklistItem, type PlanSummary } from './scaffold.js';
import { evaluateCheckReceipts, observeGitState, readShiftHandover, type EvaluatedCheckReceipt, type ObservedGitState, type ShiftHandoverState } from './shift.js';

export const RESUME_SCHEMA = 'open-scaffold.resume.v1';
export const DEFAULT_RESUME_MAX_CHARS = 4000;
export const MIN_RESUME_MAX_CHARS = 600;
export const MAX_RESUME_MAX_CHARS = 20000;

export interface ResumeOptions {
  planSlug?: string;
  maxChars?: number;
  ambientSession?: string;
  /** Invocation supplied by the caller; programmatic/MCP callers default to osc. */
  commandPrefix?: string;
  /** Caller working directory (defaults to scaffold root) for relative rerun suggestions. */
  callerCwd?: string;
}

export interface ResumeAcceptanceCriterion {
  text: string;
  checked: boolean;
}

export interface ResumeActivePlan {
  slug: string;
  stage: string;
  status: string;
  goal: string;
  acceptance_criteria: ResumeAcceptanceCriterion[];
}

export interface ResumeLatestRun {
  run_id: string;
  command: string | null;
  state: string;
  pending_gates: number;
  pending_gate_ids: string[];
  updated_at: string | null;
}

export interface ResumeSummary {
  schema: typeof RESUME_SCHEMA;
  mission: { defined: boolean };
  active_plan: ResumeActivePlan | null;
  amendments: { count: number; ids: string[] };
  work_done: { done_slices: string[]; evidence: string[] };
  status: string;
  next_bounded_action: string;
  other_active_plans: string[];
  latest_run: ResumeLatestRun | null;
  ambient_capture: ResumeAmbientCapture;
  repair_hypothesis: string | null;
  lessons: { count: number; slugs: string[] };
  shift_handover?: ShiftHandoverState;
  observed_git?: ObservedGitState;
  observed_checks?: EvaluatedCheckReceipt[];
  next_commands: string[];
  boundary: {
    read_only: true;
    resume_packet_is_not_approval: true;
    human_owns_merge_publish_release: true;
  };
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

export interface ResumeResult {
  summary: ResumeSummary;
  packet: string;
}

interface InternalResumeLatestRun extends ResumeLatestRun {
  raw_run_id: string;
}

interface RunStatusFile {
  runId?: string;
  taskId?: string | null;
  command?: string;
  state?: string;
  updatedAt?: string;
  pendingHumanGates?: Array<{ id?: string }>;
}

const DEFAULT_AMBIENT_RECORD_LIMIT = 2;
const SAFE_AMBIENT_SESSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/;

function planNumber(slug: string): number {
  const match = slug.match(/^(\d+)-/);
  return match ? Number(match[1]) : -1;
}

function pickActivePlan(actives: PlanSummary[], requested?: string): { picked: PlanSummary | null; others: string[] } {
  if (!actives.length) return { picked: null, others: [] };
  if (requested) {
    const found = actives.find((plan) => plan.slug === requested);
    if (!found) {
      const safeActivePlans = actives.map((plan) => redactPacketText(plan.slug, 160)).join(', ');
      throw new Error(`No active plan named ${redactPacketText(requested, 160)}. Active plans: ${safeActivePlans}`);
    }
    return { picked: found, others: actives.filter((plan) => plan.slug !== requested).map((plan) => plan.slug) };
  }
  const sorted = [...actives].sort((a, b) => planNumber(b.slug) - planNumber(a.slug) || a.slug.localeCompare(b.slug));
  return { picked: sorted[0], others: sorted.slice(1).map((plan) => plan.slug) };
}

function missionDigest(root: string): string {
  const candidates = [join(root, 'MISSION.md'), join(root, '.osc', 'context.md')];
  const path = candidates.find((candidate) => {
    if (!existsSync(candidate)) return false;
    try {
      if (candidate.endsWith('context.md') && !lstatSync(join(root, '.osc')).isDirectory()) return false;
      if (!lstatSync(candidate).isFile()) return false;
      return isInside(realpathSync(resolve(root)), realpathSync(candidate));
    } catch {
      return false;
    }
  });
  if (!path) return '';
  const body = readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .filter((line) => !/^#/.test(line.trim()))
    .join('\n');
  const paragraph = body.split(/\n\s*\n/).map((part) => part.trim()).find(Boolean) ?? '';
  return redactPacketText(paragraph, 320);
}

function listAmendments(root: string, plan: PlanSummary | null): string[] {
  if (!plan) return [];
  const dir = join(root, dirname(plan.path));
  if (!existsSync(dir)) return [];
  const pattern = new RegExp(`^${plan.slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-amendment-(\\d+)\\.md$`);
  return readdirSync(dir)
    .map((name) => ({ name, match: name.match(pattern) }))
    .filter((entry): entry is { name: string; match: RegExpMatchArray } => Boolean(entry.match))
    .sort((a, b) => Number(a.match[1]) - Number(b.match[1]))
    .map((entry) => entry.name.replace(/\.md$/, ''));
}

function listEvidence(root: string): string[] {
  if (existsSync(join(root, '.osc')) && !lstatSync(join(root, '.osc')).isDirectory()) return [];
  const dir = join(root, '.osc', 'releases');
  if (!existsSync(dir)) return [];
  try { if (!lstatSync(dir).isDirectory()) return []; } catch { return []; }
  return readdirSync(dir)
    .filter((name) => name.endsWith('.md') && name !== 'README.md')
    .filter((name) => {
      try { return lstatSync(join(dir, name)).isFile(); } catch { return false; }
    })
    .sort()
    .map((name) => `.osc/releases/${name}`);
}

function planAcceptanceCriteria(root: string, plan: PlanSummary): { parsed: ReturnType<typeof parsePlanFile>; criteria: ChecklistItem[] } {
  const parsed = parsePlanFile(join(root, plan.path));
  const section = parsed.sections.get('Acceptance criteria') ?? '';
  const checklist = parseChecklist(section);
  const criteria = checklist.length
    ? checklist
    : parsed.acceptanceCriteria.map((text) => ({ text, checked: false }));
  return { parsed, criteria };
}

type RunPlanBinding =
  | { kind: 'missing' }
  | { kind: 'invalid' }
  | { kind: 'bound'; slug: string; taskId: unknown };

function runPlanBinding(root: string, runDir: string, runId: string): RunPlanBinding {
  const path = join(runDir, 'run.json');
  try {
    if (!lstatSync(path).isFile()) return { kind: 'invalid' };
  } catch (error) {
    return { kind: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'invalid' };
  }
  try {
    const packet = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    if (!packet || typeof packet !== 'object' || Array.isArray(packet)) return { kind: 'invalid' };
    if (packet.runId !== runId) return { kind: 'invalid' };
    if (packet.schemaVersion !== undefined && packet.schemaVersion !== 'open-scaffold.run.v1') return { kind: 'invalid' };
    const plan = packet.plan;
    let slug: unknown = typeof plan === 'string' ? plan : undefined;
    if (plan && typeof plan === 'object' && !Array.isArray(plan)) {
      const identity = plan as Record<string, unknown>;
      slug = identity.slug;
      if (identity.path !== undefined) {
        if (typeof identity.path !== 'string') return { kind: 'invalid' };
        const localPath = relative(root, resolve(root, identity.path.replace(/\\/g, '/'))).replace(/\\/g, '/');
        const pathSlug = localPath.match(/^\.osc\/plans\/(?:active|backlog|blocked|done)\/([A-Za-z0-9][A-Za-z0-9._-]*)\.md$/)?.[1];
        if (!pathSlug || (slug !== undefined && slug !== pathSlug)) return { kind: 'invalid' };
        slug = pathSlug;
      }
    }
    if (typeof slug !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(slug)) return { kind: 'invalid' };
    return { kind: 'bound', slug, taskId: packet.taskId };
  } catch {
    return { kind: 'invalid' };
  }
}

function latestHarnessRun(root: string, plan: PlanSummary | null, allowLegacy: boolean): InternalResumeLatestRun | null {
  if (!plan) return null;
  if (existsSync(join(root, '.osc')) && !lstatSync(join(root, '.osc')).isDirectory()) return null;
  const dir = join(root, '.osc', 'runs');
  if (!existsSync(dir)) return null;
  try { if (!lstatSync(dir).isDirectory()) return null; } catch { return null; }
  let best: InternalResumeLatestRun | null = null;
  let legacy: InternalResumeLatestRun | null = null;
  let hasPacket = false;
  for (const name of readdirSync(dir).sort()) {
    const runDir = join(dir, name);
    try {
      if (!lstatSync(runDir).isDirectory()) continue;
      const binding = runPlanBinding(root, runDir, name);
      if (binding.kind !== 'missing') hasPacket = true;
      if (binding.kind === 'invalid' || (binding.kind === 'bound' && binding.slug !== plan.slug)) continue;
      const statusPath = join(runDir, 'status.json');
      if (!existsSync(statusPath)) continue;
      if (!lstatSync(statusPath).isFile()) continue;
      const parsed = JSON.parse(readFileSync(statusPath, 'utf8')) as RunStatusFile;
      if (parsed.runId !== undefined && parsed.runId !== name) continue;
      if (binding.kind === 'bound' && parsed.taskId !== undefined && parsed.taskId !== null && parsed.taskId !== binding.taskId) continue;
      // Use the verified directory identity for feedback as well as display;
      // status.runId must never redirect a plan's repair lookup to another run.
      const rawRunId = name;
      const gates = Array.isArray(parsed.pendingHumanGates) ? parsed.pendingHumanGates : [];
      const candidate: InternalResumeLatestRun = {
        raw_run_id: rawRunId,
        run_id: redactPacketText(rawRunId, 160),
        command: typeof parsed.command === 'string' ? redactPacketText(parsed.command, 80) : null,
        state: typeof parsed.state === 'string' ? parsed.state : 'unknown',
        pending_gates: gates.length,
        pending_gate_ids: gates.map((gate) => redactPacketText(typeof gate?.id === 'string' ? gate.id : 'unknown', 120)).slice(0, 5),
        updated_at: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
      };
      if (binding.kind === 'bound') {
        if (!best || (candidate.updated_at ?? '') >= (best.updated_at ?? '')) best = candidate;
      } else if (!legacy || (candidate.updated_at ?? '') >= (legacy.updated_at ?? '')) {
        legacy = candidate;
      }
    } catch {
      continue;
    }
  }
  // Status-only records predate plan bindings. Preserve the implicit one-plan
  // case only while there is no packet that makes that inference ambiguous.
  return best ?? (allowLegacy && !hasPacket ? legacy : null);
}

function ambientBoundary(): ResumeAmbientCapture['boundary'] {
  return {
    observed_transcript_evidence_only: true,
    not_approval: true,
    not_correctness_certification: true,
    not_retry_authorization: true,
    not_execution_authority: true,
    not_spawn_authority: true,
  };
}

function ambientCapture(status: ResumeAmbientCapture['status'], records: AmbientTrustReport[], warnings: string[] = []): ResumeAmbientCapture {
  return { status, records, warnings, boundary: ambientBoundary() };
}

function isSafeAmbientSessionSelector(value: string): boolean {
  return SAFE_AMBIENT_SESSION_PATTERN.test(value) && !value.includes('/') && !value.includes('\\');
}

function ambientDirectory(root: string): string | null {
  try {
    const oscDir = join(root, '.osc');
    if (!existsSync(oscDir) || !lstatSync(oscDir).isDirectory()) return null;
    const stateDir = join(oscDir, 'state');
    if (!existsSync(stateDir) || !lstatSync(stateDir).isDirectory()) return null;
    const ambientDir = join(stateDir, 'ambient');
    if (!existsSync(ambientDir) || !lstatSync(ambientDir).isDirectory()) return null;
    return ambientDir;
  } catch {
    return null;
  }
}

function compileAmbientCapture(root: string, requestedSession?: string): ResumeAmbientCapture {
  const requested = requestedSession !== undefined;
  const selector = requestedSession?.trim();
  if (requested && (!selector || !isSafeAmbientSessionSelector(selector))) {
    return ambientCapture('requested-unavailable', [], ['requested ambient session unavailable.']);
  }

  const dir = ambientDirectory(root);
  if (!dir) return ambientCapture(requested ? 'requested-unavailable' : 'none', [], requested ? ['requested ambient session unavailable.'] : []);

  let entries: Array<{ name: string; path: string; mtimeMs: number }> = [];
  try {
    entries = readdirSync(dir)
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
    return ambientCapture(requested ? 'requested-unavailable' : 'unavailable', [], ['ambient capture records unavailable.']);
  }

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
  if (records.length === 0) return ambientCapture(requested ? 'requested-unavailable' : 'unavailable', [], requested ? ['requested ambient session unavailable.'] : warnings);
  return ambientCapture('included', records, warnings);
}

function latestRepairHypothesis(root: string, run: InternalResumeLatestRun | null): string | null {
  if (!run) return null;
  if (!['failed', 'blocked', 'waiting_on_human'].includes(run.state)) return null;
  try {
    const records = readFeedback({ repoRoot: root, runId: run.raw_run_id });
    const newest = [...records].reverse().find((record) => record.repairHypothesis);
    return newest?.repairHypothesis ? redactPacketText(newest.repairHypothesis, 300) : null;
  } catch {
    return null;
  }
}

interface NextAction {
  action: string;
  commands: string[];
}

function nextAction(action: string, ...commands: string[]): NextAction {
  return { action, commands };
}

function deriveNextAction(input: {
  scaffoldPresent: boolean;
  missionDefined: boolean;
  plan: ResumeActivePlan | null;
  backlogCount: number;
  run: ResumeLatestRun | null;
  repairHypothesis: string | null;
  verificationSteps: string[];
  evidencePath: string | null;
  commandPrefix: string;
  callerRelCwd: string;
  shiftHandover: ShiftHandoverState;
  observedChecks: EvaluatedCheckReceipt[];
}): NextAction {
  const command = input.commandPrefix;
  if (!input.scaffoldPresent) {
    return nextAction(`Run ${command} first-run to create the minimum work record.`, `${command} first-run`);
  }
  if (!input.missionDefined) {
    return nextAction(
      `Define the mission before any work: run ${command} first-run (guided) or fill in MISSION.md.`,
      `${command} first-run`,
    );
  }
  if (input.run && input.run.pending_gates > 0) {
    const gateId = input.run.pending_gate_ids[0] ?? '<gate-id>';
    if (input.evidencePath) {
      return nextAction(
        `Pending gate ${gateId} remains unresolved: inspect and update existing evidence ${input.evidencePath} or the external coordinator; existence is not approval.`,
        `${command} trace ${input.plan?.slug ?? '<plan-slug>'}`,
      );
    }
    return nextAction(
      `Record the answer for gate ${gateId} in evidence or the external coordinator, then continue from repo truth.`,
      `${command} trace ${input.plan?.slug ?? '<plan-slug>'}`,
      `${command} evidence new ${input.plan?.slug ?? '<plan-slug>'}`,
    );
  }
  if (input.run && (input.run.state === 'failed' || input.run.state === 'blocked')) {
    return nextAction(
      input.repairHypothesis
        ? `Retry run ${input.run.run_id} with the recorded repair hypothesis: ${input.repairHypothesis}`
        : `Inspect why run ${input.run.run_id} is ${input.run.state}, record feedback with a repair hypothesis, then retry.`,
      `${command} trace ${input.plan?.slug ?? '<plan-slug>'}`,
      `${command} run .osc/plans/active/${input.plan?.slug ?? '<plan-slug>'}.md --dry-run`,
    );
  }
  if (input.plan) {
    const unchecked = input.plan.acceptance_criteria.filter((item) => !item.checked);
    if (unchecked.length) {
      return nextAction(unchecked[0].text, ...[
        `${command} plan validate ${input.plan.slug} --strict`,
        ...input.verificationSteps.slice(0, 2),
      ].filter(Boolean));
    }
    if (input.evidencePath) {
      return nextAction(
        `All acceptance criteria are checked for ${input.plan.slug}: inspect and update existing evidence ${input.evidencePath} before verification and closure; existence is not verification or approval.`,
        `${command} trace ${input.plan.slug}`,
        `${command} verify`,
        `${command} close ${input.plan.slug} --message "<what shipped>"`,
      );
    }
    return nextAction(
      `All acceptance criteria are checked for ${input.plan.slug}: record and fill evidence, verify it, and close the slice.`,
      `${command} evidence new ${input.plan.slug}`,
      `${command} verify`,
      `${command} close ${input.plan.slug} --message "<what shipped>"`,
    );
  }
  if (input.shiftHandover.present || input.observedChecks.some((item) => item.freshness === 'stale')) {
    const staleChecks = input.observedChecks.filter((item) => item.freshness === 'stale');
    if (staleChecks.length > 0) {
      const stale = staleChecks[0];
      const quoteArg = (value: string) => (/^[A-Za-z0-9_./:@=+-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`);
      const cwdHint = stale.cwd && stale.cwd !== '.' ? ` (in ${stale.cwd})` : '';
      const cwdReplayable = !stale.cwd || stale.cwd === '.' || (!/[\r\n\0]/.test(stale.cwd) && !stale.cwd.includes('…') && !stale.cwd.includes('[local-path omitted]') && !stale.cwd.includes('[REDACTED]'));
      const canReplay = Boolean(stale.replay_argv && stale.replay_argv.length > 0 && cwdReplayable);
      const rerun = canReplay
        ? (() => {
          const checkCmd = `${command} check -- ${stale.replay_argv!.map(quoteArg).join(' ')}`;
          const targetRel = stale.cwd || '.';
          const cdRel = posix.relative(posix.resolve('/', input.callerRelCwd || '.'), posix.resolve('/', targetRel));
          return cdRel && cdRel !== '.' ? `(cd ${quoteArg(cdRel)} && ${checkCmd})` : checkCmd;
        })()
        : `${command} check -- <test-command>`;
      return nextAction(
        `Re-run stale verification check (${stale.command}${cwdHint}: ${stale.stale_reason ?? 'code changed'}) before handing off.`,
        rerun,
        `${command} handover`,
      );
    }
    if (input.shiftHandover.sections.next_step) {
      return nextAction(
        input.shiftHandover.sections.next_step,
        `${command} check -- <test-command>`,
        `${command} handover`,
      );
    }
    if (input.shiftHandover.present) {
      return nextAction(
        `Update ${input.shiftHandover.path} with current progress or run a verified check (plans are opt-in for multi-shift work).`,
        `${command} handover --state "<status>" --next "<next step>"`,
        `${command} check -- <test-command>`,
      );
    }
  }
  if (input.backlogCount > 0) {
    return nextAction(
      `No active plan. Promote one of the ${input.backlogCount} backlog plan(s) or create a new one.`,
      `${command} plan move <slug> --to active`, `${command} plan new <slug> --stage active`,
    );
  }
  return nextAction('No active plan. Create the next bounded slice.', `${command} plan new <slug> --stage active`);
}

function statusLine(input: { scaffoldPresent: boolean; missionDefined: boolean; plan: ResumeActivePlan | null; backlogCount: number; shiftHandover: ShiftHandoverState }): string {
  if (!input.scaffoldPresent) return 'no scaffold detected';
  if (!input.missionDefined) return 'mission undefined';
  if (!input.plan) {
    if (input.shiftHandover.present) {
      const branchLabel = input.shiftHandover.branch ? `branch ${input.shiftHandover.branch}` : 'default branch';
      return `shift handover (${branchLabel}; ${input.shiftHandover.path})`;
    }
    return `no active plan; ${input.backlogCount} backlog plan(s)`;
  }
  const total = input.plan.acceptance_criteria.length;
  const checked = input.plan.acceptance_criteria.filter((item) => item.checked).length;
  return `active plan ${input.plan.slug}; ${checked}/${total} acceptance criteria complete`;
}

function renderAmbientSummary(record: AmbientTrustReport, includeSamples: boolean): string {
  const span = record.transcript_observed.session_span.available
    ? `${record.transcript_observed.session_span.started_at} to ${record.transcript_observed.session_span.ended_at}`
    : 'unavailable';
  const tools = record.transcript_observed.tool_census.length > 0
    ? record.transcript_observed.tool_census.slice(0, includeSamples ? 5 : 3).map((entry) => `${entry.name}=${entry.count}`).join(', ')
    : 'none observed';
  const files = record.transcript_observed.files_touched;
  const fileParts = [
    `count=${files.count}`,
    includeSamples && files.samples.length > 0 ? `samples=${files.samples.slice(0, 3).join(', ')}` : null,
    files.redacted_local_path_count > 0 ? `redacted=${files.redacted_local_path_count}` : null,
    files.suppressed_count > 0 ? `suppressed=${files.suppressed_count}` : null,
  ].filter(Boolean).join('; ');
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
  if (mode === 'none' && ambient.status !== 'requested-unavailable') return [];
  if (ambient.status === 'none') return [];
  const lines = ['## Ambient capture', ''];
  if (ambient.status === 'requested-unavailable') {
    lines.push('Requested ambient session unavailable.');
  } else if (ambient.records.length > 0) {
    lines.push(...ambient.records.slice(0, mode === 'full' ? DEFAULT_AMBIENT_RECORD_LIMIT : 1).map((record) => `- ${renderAmbientSummary(record, mode === 'full')}`));
    if (ambient.warnings.length > 0 && mode === 'full') lines.push(`- Warnings: ${ambient.warnings.slice(0, 3).join(' | ')}`);
  } else if (ambient.status === 'unavailable') {
    lines.push('Ambient capture records unavailable.');
  }
  lines.push('', 'Boundary: ambient capture is observed transcript evidence only; not approval, correctness certification, retry authorization, execution authority, or spawn authority.', '');
  return lines;
}

function renderShiftAndProof(summary: ResumeSummary): string[] {
  const lines: string[] = [];
  const shift = summary.shift_handover;
  if (shift?.present) {
    lines.push(`## Shift handover (${shift.path})`, '');
    if (shift.sections.state) lines.push(`State: ${shift.sections.state}`);
    if (shift.sections.decisions.length) lines.push('Decisions:', ...shift.sections.decisions.slice(0, 4).map((d) => `- ${d}`));
    if (shift.sections.dead_ends.length) lines.push('Dead ends:', ...shift.sections.dead_ends.slice(0, 4).map((d) => `- ${d}`));
    if (shift.sections.verified.length) lines.push('Verified:', ...shift.sections.verified.slice(0, 4).map((v) => `- ${v}`));
    if (shift.sections.next_step) lines.push(`Next step: ${shift.sections.next_step}`);
    lines.push('');
  }
  const checks = summary.observed_checks ?? [];
  const git = summary.observed_git;
  if (checks.length > 0 || (shift?.present && git?.is_git_repo)) {
    lines.push('## Observed proof', '');
    if (git?.is_git_repo) {
      const dirty = git.dirty_count > 0 ? `${git.dirty_count} dirty file(s)` : 'clean working tree';
      lines.push(`Git: branch=${git.branch ?? 'detached'} @ ${git.head_short ?? 'no-commits'} (${dirty})${git.diff_stat ? `; ${git.diff_stat}` : ''}`);
    }
    for (const check of checks.slice(0, 4)) {
      const freshness = check.freshness === 'stale' ? `STALE (${check.stale_reason ?? 'changed'})` : check.freshness.toUpperCase();
      const cwdPart = check.cwd && check.cwd !== '.' ? ` in ${check.cwd}` : '';
      lines.push(`- [${check.status.toUpperCase()} | ${freshness}] \`${check.command}\`${cwdPart} (${check.duration_ms}ms @ ${check.head_short ?? 'local'})`);
    }
    lines.push('');
  }
  return lines;
}

function renderPacket(summary: ResumeSummary, extras: { missionText: string; verificationSteps: string[]; acCap: number; includeLessons: boolean; ambientMode: 'full' | 'brief' | 'none' }): string {
  const plan = summary.active_plan;
  const lines = ['# Resume Packet', '', `Status: ${summary.status}`, '', '## Mission', '',
    summary.mission.defined ? (extras.missionText || 'Mission is defined in MISSION.md.') : 'Mission is not defined yet.', '',
    ...renderShiftAndProof(summary),
    ...(plan ? [`## Active plan: ${plan.slug}`, ''] : summary.shift_handover?.present ? [] : ['## Active plan', '', 'None.', ''])];
  if (plan) {
    if (plan.goal) lines.push(`Goal: ${redactPacketText(plan.goal, 280)}`, '');
    const total = plan.acceptance_criteria.length;
    const checked = plan.acceptance_criteria.filter((item) => item.checked).length;
    lines.push(`Acceptance criteria (${checked}/${total} complete):`);
    const ordered = [...plan.acceptance_criteria.filter((item) => !item.checked), ...plan.acceptance_criteria.filter((item) => item.checked)];
    lines.push(...ordered.slice(0, extras.acCap).map((item) => `- [${item.checked ? 'x' : ' '}] ${redactPacketText(item.text, 200)}`));
    if (ordered.length > extras.acCap) lines.push(`- (+${ordered.length - extras.acCap} more in the plan file)`);
    if (summary.amendments.count > 0) lines.push('', `Amendments (read in order after the plan): ${summary.amendments.ids.join(', ')}`);
    if (summary.other_active_plans.length) lines.push('', `Also active: ${summary.other_active_plans.join(', ')}`);
    lines.push('');
  }

  const run = summary.latest_run;
  if (run) lines.push('## Latest run', '', `${run.run_id} — ${run.state}; ${run.pending_gates} pending gate(s)`,
    ...(summary.repair_hypothesis ? [`Repair hypothesis: ${summary.repair_hypothesis}`] : []), '');

  lines.push(...renderAmbientCapture(summary, extras.ambientMode));

  if (extras.includeLessons && summary.lessons.count > 0) lines.push(
    `## Lessons to inherit (${summary.lessons.count})`, '', ...summary.lessons.slugs.slice(0, 5).map((slug) => `- .osc/improvements/applied/${slug}.md`), '');

  return finishPacket([...lines, ...nextActionLines(summary.next_bounded_action, summary.next_commands.slice(0, 4))]);
}

function nextActionLines(action: string, commands: string[]): string[] {
  return ['## Next actions', '', `1. ${action}`, ...commands.map((command, index) => `${index + 2}. \`${command}\``), ''];
}

function finishPacket(lines: string[]): string {
  return [...lines, 'Boundary: read-only packet compiled from repo truth. It is not approval and grants no merge, publish, release, or spawn authority.', ''].join('\n');
}

function renderCompactPacket(summary: ResumeSummary, maxChars: number): string {
  const plan = summary.active_plan;
  const status = summary.status.replace(/^active plan .+; (\d+\/\d+) acceptance criteria complete$/, 'active plan; $1 complete');
  const lines = ['# Resume Packet', '', `Status: ${status}`, '',
    ...(plan ? [`## Active plan: ${plan.slug}`, ''] : ['## Active plan', '', 'None.', ''])];
  if (summary.latest_run) {
    const run = summary.latest_run;
    const state = redactPacketText(run.state.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' '), 24, 'unknown');
    lines.push(`Run: ${state}; ${run.pending_gates} pending gate(s).`, '');
  }
  if (summary.ambient_capture.status === 'requested-unavailable') lines.push('Requested ambient session unavailable.', '');
  const placeholder = 'Action details omitted; see --json.';
  let action = placeholder;
  // Reserve the first whole command before expanding the action prose.
  const commands = summary.next_commands.slice(0, 1);
  const render = () => finishPacket([...lines, ...nextActionLines(action, commands), 'Details/commands omitted; see --json.', '']);
  if (render().length > maxChars) commands.pop();
  action = summary.next_bounded_action;
  if (render().length > maxChars) action = placeholder;
  for (const command of commands.length ? summary.next_commands.slice(1, 4) : []) {
    commands.push(command);
    if (render().length > maxChars) {
      commands.pop();
      break;
    }
  }
  return render();
}

function compileHasRealScaffold(root: string): boolean {
  try {
    if (!lstatSync(join(root, '.osc')).isDirectory()) return false;
    const hasPlans = existsSync(join(root, '.osc', 'plans')) && lstatSync(join(root, '.osc', 'plans')).isDirectory();
    const hasClean = (existsSync(join(root, '.osc', 'context.md')) && lstatSync(join(root, '.osc', 'context.md')).isFile())
      || (existsSync(join(root, '.osc', 'handover.md')) && lstatSync(join(root, '.osc', 'handover.md')).isFile());
    return hasPlans || hasClean;
  } catch {
    return false;
  }
}

function safeAcceptedLessons(root: string): ReturnType<typeof loadAcceptedImprovements> {
  try {
    const improvementsDir = join(root, '.osc', 'improvements');
    if (existsSync(improvementsDir) && !lstatSync(improvementsDir).isDirectory()) return [];
    const appliedDir = join(improvementsDir, 'applied');
    if (existsSync(appliedDir) && !lstatSync(appliedDir).isDirectory()) return [];
    return loadAcceptedImprovements({ repoRoot: root });
  } catch {
    return [];
  }
}

export function compileResume(root = process.cwd(), options: ResumeOptions = {}): ResumeResult {
  const maxChars = options.maxChars ?? DEFAULT_RESUME_MAX_CHARS;
  if (!Number.isInteger(maxChars) || maxChars < MIN_RESUME_MAX_CHARS || maxChars > MAX_RESUME_MAX_CHARS) {
    throw new Error(`maxChars must be an integer between ${MIN_RESUME_MAX_CHARS} and ${MAX_RESUME_MAX_CHARS}`);
  }
  const scaffoldPresent = compileHasRealScaffold(root);
  const scaffold = inspectScaffold(root);
  const { picked, others } = pickActivePlan(scaffold.plans.active ?? [], options.planSlug);
  const publicOtherActivePlans = others.map((slug) => redactPacketText(slug, 160));

  let activePlan: ResumeActivePlan | null = null;
  let verificationSteps: string[] = [];
  if (picked) {
    const { parsed, criteria } = planAcceptanceCriteria(root, picked);
    verificationSteps = parsed.verificationSteps.map((stepText) => redactPacketText(stepText.replace(/`/g, ''), 160));
    activePlan = {
      slug: redactPacketText(picked.slug, 160),
      stage: picked.stage,
      status: parsed.status || picked.stage,
      goal: redactPacketText(parsed.goal, 1000),
      acceptance_criteria: criteria.map((item) => ({ text: redactPacketText(item.text, 1000), checked: item.checked })),
    };
  }

  const run = latestHarnessRun(root, picked, !options.planSlug && (scaffold.plans.active?.length ?? 0) === 1);
  const repairHypothesis = latestRepairHypothesis(root, run);
  const publicRun: ResumeLatestRun | null = run
    ? {
        run_id: run.run_id,
        command: run.command,
        state: run.state,
        pending_gates: run.pending_gates,
        pending_gate_ids: run.pending_gate_ids,
        updated_at: run.updated_at,
      }
    : null;
  const lessonsList = scaffoldPresent ? safeAcceptedLessons(root) : [];
  const observedGit = observeGitState(root);
  const shiftHandover = scaffoldPresent
    ? readShiftHandover(root, undefined, observedGit)
    : { present: false, path: '.osc/handover.md', branch: observedGit.branch, is_branch_scoped: false, sections: { state: '', decisions: [], dead_ends: [], verified: [], next_step: '' } };
  const observedChecks = scaffoldPresent ? evaluateCheckReceipts(root, observedGit) : [];
  const ambient = compileAmbientCapture(root, options.ambientSession);
  const amendments = listAmendments(root, picked).map((id) => redactPacketText(id, 180));
  const evidence = listEvidence(root);
  // Match raw plan identity before redacting the evidence path for display.
  const planEvidence = evidence.filter((path) => {
    const slug = path.match(/^\.osc\/releases\/\d{4}-\d{2}-\d{2}-(.+)\.md$/)?.[1];
    return picked !== null && slug === picked.slug;
  }).at(-1) ?? null;
  const callerRelCwd = (() => {
    if (!options.callerCwd) return '.';
    const realRoot = (() => { try { return realpathSync(resolve(root)); } catch { return resolve(root); } })();
    const realCaller = (() => { try { return realpathSync(resolve(options.callerCwd)); } catch { return resolve(options.callerCwd); } })();
    const rel = relative(realRoot, realCaller).replace(/\\/g, '/');
    return !rel || rel === '.' || rel.startsWith('..') || /^[A-Za-z]:/.test(rel) ? '.' : rel;
  })();
  const next = deriveNextAction({
    scaffoldPresent,
    missionDefined: scaffold.mission.defined,
    plan: activePlan,
    backlogCount: scaffold.plans.backlog?.length ?? 0,
    run,
    repairHypothesis,
    verificationSteps,
    evidencePath: planEvidence ? redactPacketText(planEvidence, 220) : null,
    commandPrefix: options.commandPrefix ?? 'osc',
    callerRelCwd,
    shiftHandover,
    observedChecks,
  });

  const includeShiftFields = shiftHandover.present || observedChecks.length > 0;
  const summary: ResumeSummary = {
    schema: RESUME_SCHEMA,
    mission: { defined: scaffold.mission.defined },
    active_plan: activePlan,
    amendments: { count: amendments.length, ids: amendments },
    work_done: {
      done_slices: (scaffold.plans.done ?? []).map((plan) => redactPacketText(plan.slug, 160)),
      evidence: evidence.map((evidencePath) => redactPacketText(evidencePath, 220)),
    },
    status: statusLine({ scaffoldPresent, missionDefined: scaffold.mission.defined, plan: activePlan, backlogCount: scaffold.plans.backlog?.length ?? 0, shiftHandover }),
    next_bounded_action: next.action,
    other_active_plans: publicOtherActivePlans,
    latest_run: publicRun,
    ambient_capture: ambient,
    repair_hypothesis: repairHypothesis,
    lessons: { count: lessonsList.length, slugs: lessonsList.map((lesson) => redactPacketText(lesson.slug, 160)) },
    ...(includeShiftFields ? { shift_handover: shiftHandover, observed_git: observedGit, observed_checks: observedChecks } : {}),
    next_commands: next.commands,
    boundary: {
      read_only: true,
      resume_packet_is_not_approval: true,
      human_owns_merge_publish_release: true,
    },
  };

  const missionText = scaffold.mission.defined ? missionDigest(root) : '';
  let packet = renderPacket(summary, { missionText, verificationSteps, acCap: 8, includeLessons: true, ambientMode: 'full' });
  if (packet.length > maxChars) packet = renderPacket(summary, { missionText, verificationSteps, acCap: 5, includeLessons: false, ambientMode: 'brief' });
  if (packet.length > maxChars) packet = renderPacket(summary, { missionText, verificationSteps, acCap: 5, includeLessons: false, ambientMode: 'none' });
  if (packet.length > maxChars) packet = renderCompactPacket(summary, maxChars);

  return { summary, packet };
}
