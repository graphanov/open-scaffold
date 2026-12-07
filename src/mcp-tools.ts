import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path';
import {
  analyzeEvolutionLoop,
  buildEvolutionJudgmentCheckpoint,
  type EvolutionAnalysisResult,
  type EvolutionJudgeAction,
} from './evolution.js';
import { compileResume, MAX_RESUME_MAX_CHARS, MIN_RESUME_MAX_CHARS } from './resume.js';
import { evaluateCheckReceipts, observeGitState, readShiftHandover } from './shift.js';
import {
  closePlan,
  createEvidenceNoteSkeleton,
  createPlanAmendment,
  createPlanSkeleton,
  inspectScaffold,
  parsePlanFile,
  PLAN_CREATION_STAGES,
  PLAN_STAGES,
  splitSections,
  type PlanCreationStage,
  type PlanStage,
} from './scaffold.js';
import { validateScaffold } from './validation.js';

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
  allowWrite: boolean;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
}

type JsonRecord = Record<string, unknown>;

interface PlanLocation {
  slug: string;
  stage: PlanStage;
  absolutePath: string;
  relativePath: string;
}

const WRITE_TOOLS = new Set(['create_plan', 'amend_plan', 'close_plan', 'create_evidence']);

// 167 front door: the judge reads the record and rules on it; it cannot modify it.
const EVOLUTION_JUDGE_ACTIONS: readonly EvolutionJudgeAction[] = ['continue', 'stop_impossible', 'stop_blocked'];

function objectSchema(properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> {
  return {
    type: 'object',
    additionalProperties: false,
    properties,
    required,
  };
}

function stringEnum(values: readonly string[]): Record<string, unknown> {
  return { type: 'string', enum: values };
}

export function listMcpTools(): McpToolDefinition[] {
  const stage = stringEnum(PLAN_STAGES);
  const stageCreation = stringEnum(PLAN_CREATION_STAGES);
  return [
    {
      name: 'list_plans',
      description: 'List Open Scaffold plan slugs by stage. Optional stage filter: active, backlog, blocked, or done.',
      inputSchema: objectSchema({ stage }),
      outputSchema: objectSchema({ plans: { type: 'array' } }, ['plans']),
    },
    {
      name: 'get_plan',
      description: 'Read a plan by slug and return parsed sections plus raw markdown.',
      inputSchema: objectSchema({ slug: { type: 'string' } }, ['slug']),
      outputSchema: objectSchema({
        slug: { type: 'string' },
        sections: { type: 'object' },
        raw_markdown: { type: 'string' },
        stage: { type: 'string' },
        path: { type: 'string' },
        status: { type: 'string' },
        goal: { type: 'string' },
        files_to_touch: { type: 'array' },
        acceptance_criteria: { type: 'array' },
        verification_steps: { type: 'array' },
        open_questions: { type: 'array' },
      }, ['slug', 'sections', 'raw_markdown']),
    },
    {
      name: 'get_mission',
      description: 'Return mission status, goals, non-goals, and recent changelog entries from MISSION.md.',
      inputSchema: objectSchema({}),
      outputSchema: objectSchema({
        defined: { type: 'boolean' },
        goals: { type: 'array' },
        non_goals: { type: 'array' },
        changelog: { type: 'array' },
        path: { type: 'string' },
        reason: { type: 'string' },
      }, ['defined', 'goals', 'non_goals', 'changelog']),
    },
    {
      name: 'list_evidence',
      description: 'List scaffold-native evidence/release notes, optionally filtered by plan slug.',
      inputSchema: objectSchema({ slug: { type: 'string' } }),
      outputSchema: objectSchema({ evidence: { type: 'array' } }, ['evidence']),
    },
    {
      name: 'get_evidence',
      description: 'Read an evidence/release note by repo-relative path, file name, or latest note matching a slug.',
      inputSchema: objectSchema({ path: { type: 'string' }, slug: { type: 'string' } }),
      outputSchema: objectSchema({
        content: { type: 'string' },
        slug: { type: 'string' },
        file: { type: 'string' },
        path: { type: 'string' },
      }, ['content']),
    },
    {
      name: 'get_status',
      description: 'Return scaffold health, mission state, plan counts, and local verify result when available.',
      inputSchema: objectSchema({}),
      outputSchema: objectSchema({
        mission: { type: 'object' },
        plan_counts: { type: 'object' },
        verify: { type: 'object' },
        namespace: { type: 'string' },
        root: { type: 'string' },
      }, ['mission', 'plan_counts', 'verify']),
    },
    {
      name: 'search_plans',
      description: 'Full-text search across plan markdown, goals, and acceptance criteria. Optional stage filter.',
      inputSchema: objectSchema({ query: { type: 'string' }, stage }, ['query']),
      outputSchema: objectSchema({
        results: { type: 'array' },
        query: { type: 'string' },
      }, ['results']),
    },
    {
      name: 'list_amendments',
      description: 'List amendment files for a plan slug.',
      inputSchema: objectSchema({ slug: { type: 'string' } }, ['slug']),
      outputSchema: objectSchema({
        amendments: { type: 'array' },
        slug: { type: 'string' },
        stage: { type: 'string' },
      }, ['amendments']),
    },
    {
      name: 'get_handoff',
      description: 'Compile the bounded read-only handoff/resume packet from repo truth: project context, branch-aware shift handover, observed Git state and local check history, active plan if any, and next action. Pass include_history: false for compact wire output.',
      inputSchema: objectSchema({
        plan: { type: 'string' },
        ambient_session: { type: 'string' },
        max_chars: { type: 'integer', minimum: MIN_RESUME_MAX_CHARS, maximum: MAX_RESUME_MAX_CHARS },
        include_history: { type: 'boolean' },
      }),
      outputSchema: objectSchema({ packet: { type: 'string' }, summary: { type: 'object' } }, ['packet', 'summary']),
    },
    {
      name: 'get_shift',
      description: 'Read the branch-aware Gear 1 shift handover, live observed Git state, and local observed check receipts (omitting checkout-local checks on off-branch requests). Read-only.',
      inputSchema: objectSchema({ branch: { type: 'string' } }),
      outputSchema: objectSchema({
        shift: { type: 'object' },
        observed_git: { type: 'object' },
        observed_checks: { type: 'array' },
      }, ['shift', 'observed_git', 'observed_checks']),
    },
    {
      name: 'analyze_loop',
      description: 'Analyze a recorded evolution loop: plateau state, per-criterion deltas, recommendation, and next-action packet. Read-only; equivalent to `osc analyze`.',
      inputSchema: objectSchema({ loop_dir: { type: 'string' }, plateau_threshold: { type: 'number' } }, ['loop_dir']),
      outputSchema: objectSchema({
        recommendation: { type: 'object' },
        plateau: { type: 'object' },
        nextActionPacket: { type: 'object' },
        kind: { type: 'string' },
        loop: { type: 'object' },
        currentAttempt: { type: 'object' },
        previousAttempt: { type: 'object' },
        frontierAttempt: { type: 'object' },
        acceptanceSummary: { type: 'object' },
        criteria: { type: 'array' },
        currentVsPrevious: { type: 'object' },
        currentVsFrontier: { type: 'object' },
        notes: { type: 'array' },
      }, ['recommendation']),
    },
    {
      name: 'gate_loop',
      description: 'Compute the judgment checkpoint for an evolution loop and return the retry authorization, optionally folding in an independent judge ruling. Read-only: the gate rules on the record but cannot modify it. Equivalent to `osc gate`.',
      inputSchema: objectSchema({
        loop_dir: { type: 'string' },
        plateau_threshold: { type: 'number' },
        judge_action: stringEnum(EVOLUTION_JUDGE_ACTIONS),
        judge_impossible_acs: { type: 'array', items: { type: 'string' } },
        judge_rationale: { type: 'string' },
      }, ['loop_dir']),
      outputSchema: objectSchema({
        retryAuthorized: { type: 'object' },
        action: { type: 'string' },
        packet: { type: 'object' },
        schema: { type: 'string' },
        judge: { type: 'object' },
        requiredBeforeRetry: { type: 'array' },
        boundary: { type: 'object' },
      }, ['retryAuthorized', 'action']),
    },
    {
      name: 'create_plan',
      description: 'Create a plan skeleton. Requires server --allow-write.',
      inputSchema: objectSchema({ slug: { type: 'string' }, stage: stageCreation }, ['slug', 'stage']),
    },
    {
      name: 'amend_plan',
      description: 'Create an amendment for an existing plan. Requires server --allow-write.',
      inputSchema: objectSchema({ slug: { type: 'string' }, message: { type: 'string' } }, ['slug']),
    },
    {
      name: 'close_plan',
      description: 'Close a plan by moving it to done and stamping the changelog. Requires server --allow-write.',
      inputSchema: objectSchema({ slug: { type: 'string' }, message: { type: 'string' } }, ['slug']),
    },
    {
      name: 'create_evidence',
      description: 'Create an evidence note skeleton for a plan slug. Requires server --allow-write.',
      inputSchema: objectSchema({ slug: { type: 'string' } }, ['slug']),
    },
  ];
}

export function callMcpTool(name: string, args: unknown, context: McpToolContext): unknown {
  const input = asRecord(args);
  if (WRITE_TOOLS.has(name) && !context.allowWrite) {
    throw new McpJsonRpcError(-32000, 'Write operations require --allow-write flag');
  }

  switch (name) {
    case 'list_plans':
      return { plans: listPlans(context.root, optionalStage(input, 'stage')) };
    case 'get_plan':
      return getPlan(context.root, requiredString(input, 'slug'));
    case 'get_mission':
      return readMissionSummary(context.root);
    case 'list_evidence':
      return { evidence: listEvidence(context.root, optionalString(input, 'slug')) };
    case 'get_evidence':
      return getEvidence(context.root, optionalString(input, 'path'), optionalString(input, 'slug'));
    case 'get_status':
      return getStatus(context.root);
    case 'search_plans':
      return searchPlans(context.root, requiredString(input, 'query'), optionalStage(input, 'stage'));
    case 'list_amendments':
      return listAmendments(context.root, requiredString(input, 'slug'));
    case 'get_handoff':
      return getHandoff(context.root, input);
    case 'get_shift':
      return getShift(context.root, optionalString(input, 'branch') ?? null);
    case 'analyze_loop':
      return analyzeLoop(context.root, input);
    case 'gate_loop':
      return gateLoop(context.root, input);
    case 'create_plan': {
      const result = createPlanSkeleton(requiredString(input, 'slug'), requiredCreationStage(input, 'stage'), context.root);
      return { slug: result.slug, path: result.relativePath, stage: result.stage };
    }
    case 'amend_plan': {
      const result = createPlanAmendment(requiredString(input, 'slug'), context.root, optionalString(input, 'message') ?? '');
      return { slug: result.slug, path: result.relativePath, amendment_number: result.amendmentNumber, changelog_stamped: result.changelogStamped };
    }
    case 'close_plan': {
      const result = closePlan(requiredString(input, 'slug'), context.root, optionalString(input, 'message') ?? '');
      return { slug: result.slug, moved_files: result.movedFiles, changelog_stamped: result.changelogStamped, already_done: result.alreadyDone };
    }
    case 'create_evidence': {
      const result = createEvidenceNoteSkeleton(requiredString(input, 'slug'), context.root);
      return { slug: result.slug, path: result.relativePath };
    }
    default:
      throw new McpJsonRpcError(-32601, `Unknown MCP tool: ${name}`);
  }
}

function asRecord(value: unknown): JsonRecord {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new McpJsonRpcError(-32602, 'Tool arguments must be an object');
  return value as JsonRecord;
}

function requiredString(args: JsonRecord, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || !value.trim()) throw new McpJsonRpcError(-32602, `Missing required string argument: ${key}`);
  return value.trim();
}

function optionalString(args: JsonRecord, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw new McpJsonRpcError(-32602, `Argument ${key} must be a string`);
  return value.trim();
}

function validateEnum<T extends string>(value: string, allowed: readonly T[], label: string): T {
  if (!(allowed as readonly string[]).includes(value)) {
    throw new McpJsonRpcError(-32602, `Invalid ${label}: ${value}. Expected one of: ${allowed.join(', ')}`);
  }
  return value as T;
}

function optionalStage(args: JsonRecord, key: string): PlanStage | undefined {
  const value = optionalString(args, key);
  return value ? validateEnum(value, PLAN_STAGES, 'stage') : undefined;
}

function requiredCreationStage(args: JsonRecord, key: string): PlanCreationStage {
  return validateEnum(requiredString(args, key), PLAN_CREATION_STAGES, 'stage');
}

function safeSlug(slug: string): string {
  const value = slug.endsWith('.md') ? slug.slice(0, -3) : slug;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value) || value.includes('..')) {
    throw new McpJsonRpcError(-32602, `Unsafe slug: ${slug}`);
  }
  return value;
}

function listPlans(root: string, stage?: PlanStage): Array<{ slug: string; stage: PlanStage; path: string }> {
  const state = inspectScaffold(root);
  const stages = stage ? [stage] : PLAN_STAGES;
  return stages.flatMap((currentStage) =>
    state.plans[currentStage]
      .filter((plan) => !/-amendment-\d+$/.test(plan.slug) && isContainedEntry(join(root, plan.path), root, 'file'))
      .map((plan) => ({ slug: plan.slug, stage: currentStage, path: plan.path })),
  );
}

function findPlan(root: string, slug: string): PlanLocation {
  const normalized = safeSlug(slug);
  for (const stage of PLAN_STAGES) {
    const absolutePath = join(root, '.osc', 'plans', stage, `${normalized}.md`);
    if (existsSync(absolutePath) && isContainedEntry(absolutePath, root, 'file')) {
      return { slug: normalized, stage, absolutePath, relativePath: relative(root, absolutePath) };
    }
  }
  throw new McpJsonRpcError(-32004, `Plan not found: ${normalized}`);
}

function isContainedEntry(target: string, root: string, kind: 'file' | 'dir'): boolean {
  try {
    const st = lstatSync(target);
    if (kind === 'file' ? !st.isFile() : !st.isDirectory()) return false;
    return isSafeEvidenceRelativePath(relative(realpathSync(root), realpathSync(target)));
  } catch {
    return false;
  }
}

function getPlan(root: string, slug: string): Record<string, unknown> {
  const found = findPlan(root, slug);
  const plan = parsePlanFile(found.absolutePath);
  const raw = readFileSync(found.absolutePath, 'utf8');
  return {
    slug: plan.slug,
    stage: found.stage,
    path: found.relativePath,
    status: plan.status,
    goal: plan.goal,
    files_to_touch: plan.filesToTouch,
    acceptance_criteria: plan.acceptanceCriteria,
    verification_steps: plan.verificationSteps,
    open_questions: plan.openQuestions,
    sections: Object.fromEntries(plan.sections.entries()),
    raw_markdown: raw,
  };
}

function bulletItems(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter((line) => /^[-*]\s+/.test(line)).map((line) => line.replace(/^[-*]\s+/, '').trim()).filter(Boolean);
}

export function readMissionSummary(root: string): Record<string, unknown> {
  const missionPath = join(root, 'MISSION.md');
  if (!existsSync(missionPath) || !isContainedEntry(missionPath, root, 'file')) return { defined: false, reason: 'MISSION.md not found or not a regular file under repository', goals: [], non_goals: [], changelog: [] };
  const raw = readFileSync(missionPath, 'utf8');
  const defined = !raw.includes('mission:unset') && !raw.includes('TODO: define mission');
  const sections = splitSections(raw);
  return {
    defined,
    reason: defined ? undefined : 'mission unset marker present',
    path: 'MISSION.md',
    goals: bulletItems(sections.get('Goals') ?? ''),
    non_goals: bulletItems(sections.get('Non-Goals') ?? ''),
    changelog: bulletItems(sections.get('Changelog') ?? '').slice(0, 10),
  };
}

function evidenceSlug(file: string): string {
  return file.replace(/^\d{4}-\d{2}-\d{2}-/, '').replace(/\.md$/, '');
}

function listEvidence(root: string, slug?: string): Array<{ slug: string; file: string; path: string }> {
  const dir = join(root, '.osc', 'releases');
  if (!existsSync(dir) || !isContainedEntry(dir, root, 'dir')) return [];
  const normalizedSlug = slug ? safeSlug(slug) : undefined;
  return readdirSync(dir)
    .filter((file) => file.endsWith('.md') && file !== 'README.md' && isContainedEntry(join(dir, file), dir, 'file'))
    .sort()
    .filter((file) => !normalizedSlug || evidenceSlug(file) === normalizedSlug)
    .map((file) => ({ slug: evidenceSlug(file), file, path: relative(root, join(dir, file)) }));
}

function safeEvidencePath(root: string, value: string): string {
  const releasesDir = resolve(root, '.osc', 'releases');
  if (!existsSync(releasesDir)) throw new McpJsonRpcError(-32004, '.osc/releases not found');
  if (!isContainedEntry(releasesDir, root, 'dir')) throw new McpJsonRpcError(-32602, '.osc/releases must be a regular directory under the repository');
  const candidate = value.includes('/') || value.includes(sep) ? resolve(root, value) : resolve(releasesDir, value);
  if (!isSafeEvidenceRelativePath(relative(releasesDir, candidate))) {
    throw new McpJsonRpcError(-32602, `Evidence path must stay under .osc/releases: ${value}`);
  }
  if (!existsSync(candidate)) throw new McpJsonRpcError(-32004, `Evidence not found: ${value}`);
  if (!lstatSync(candidate).isFile()) throw new McpJsonRpcError(-32602, `Evidence path must be a regular file under .osc/releases: ${value}`);
  if (!isSafeEvidenceRelativePath(relative(realpathSync(releasesDir), realpathSync(candidate)))) {
    throw new McpJsonRpcError(-32602, `Evidence path must stay under .osc/releases: ${value}`);
  }
  return candidate;
}

export function isSafeEvidenceRelativePath(relativePath: string): boolean {
  return (
    relativePath !== '' &&
    relativePath !== '..' &&
    !relativePath.startsWith(`..${sep}`) &&
    !relativePath.startsWith(`..${win32.sep}`) &&
    !isAbsolute(relativePath) &&
    !win32.isAbsolute(relativePath)
  );
}

function getEvidence(root: string, pathArg?: string, slug?: string): Record<string, unknown> {
  let evidencePath: string | null = null;
  if (pathArg) evidencePath = safeEvidencePath(root, pathArg);
  else if (slug) {
    const latest = listEvidence(root, slug).at(-1);
    if (!latest) throw new McpJsonRpcError(-32004, `Evidence not found: ${slug}`);
    evidencePath = safeEvidencePath(root, latest.path);
  }
  if (!evidencePath) throw new McpJsonRpcError(-32602, 'Provide either path or slug for get_evidence');
  const file = basename(evidencePath);
  return {
    slug: evidenceSlug(file),
    file,
    path: relative(root, evidencePath),
    content: readFileSync(evidencePath, 'utf8'),
  };
}

function getStatus(root: string): Record<string, unknown> {
  const state = inspectScaffold(root);
  const planCounts = Object.fromEntries(PLAN_STAGES.map((stage) => [stage, listPlans(root, stage).length]));
  const validation = validateScaffold(root);
  return {
    namespace: state.namespace,
    root: state.root,
    mission: state.mission,
    plan_counts: planCounts,
    verify: {
      available: true,
      ok: validation.ok,
      failure_count: validation.failures.length,
      warning_count: validation.warnings.length,
      failures: validation.failures,
      warnings: validation.warnings,
      note: 'Equivalent to osc verify validation; no runtime or subprocess is launched.',
    },
  };
}

function snippetFor(text: string, query: string): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  const index = compact.toLowerCase().indexOf(query.toLowerCase());
  return index < 0 ? compact.slice(0, 180) : compact.slice(Math.max(0, index - 60), Math.min(compact.length, index + query.length + 120));
}

function searchPlans(root: string, query: string, stage?: PlanStage): Record<string, unknown> {
  const needle = query.trim().toLowerCase();
  if (!needle) throw new McpJsonRpcError(-32602, 'query must not be empty');
  const results = listPlans(root, stage).flatMap((plan) => {
    const location = findPlan(root, plan.slug);
    const raw = readFileSync(location.absolutePath, 'utf8');
    if (!raw.toLowerCase().includes(needle)) return [];
    return [{ slug: plan.slug, stage: plan.stage, path: plan.path, goal: parsePlanFile(location.absolutePath).goal, snippet: snippetFor(raw, query) }];
  });
  return { query, results };
}

function listAmendments(root: string, slug: string): Record<string, unknown> {
  const found = findPlan(root, slug);
  const dir = join(root, '.osc', 'plans', found.stage);
  const prefix = `${found.slug}-amendment-`;
  const amendments = readdirSync(dir)
    .filter((file) => file.startsWith(prefix) && file.endsWith('.md'))
    .sort()
    .map((file) => ({ file, path: relative(root, join(dir, file)) }));
  return { slug: found.slug, stage: found.stage, amendments };
}

function asMcpError(error: unknown, prefix: string): McpJsonRpcError {
  if (error instanceof McpJsonRpcError) return error;
  return new McpJsonRpcError(-32000, `${prefix}: ${error instanceof Error ? error.message : String(error)}`);
}

function optionalNumber(args: JsonRecord, key: string): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new McpJsonRpcError(-32602, `Argument ${key} must be a finite number`);
  return value;
}

function optionalInteger(args: JsonRecord, key: string): number | undefined {
  const value = optionalNumber(args, key);
  if (value !== undefined && !Number.isInteger(value)) throw new McpJsonRpcError(-32602, `Argument ${key} must be an integer`);
  return value;
}

function optionalStringArray(args: JsonRecord, key: string): string[] | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new McpJsonRpcError(-32602, `Argument ${key} must be an array of strings`);
  }
  return (value as string[]).map((entry) => entry.trim()).filter(Boolean);
}

function safeLoopDir(root: string, value: string): string {
  const candidate = resolve(root, value);
  if (!isSafeEvidenceRelativePath(relative(root, candidate))) {
    throw new McpJsonRpcError(-32602, `loop_dir must stay under the repository root: ${value}`);
  }
  if (!existsSync(candidate) || !isContainedEntry(candidate, root, 'dir')) {
    throw new McpJsonRpcError(-32004, `Evolution loop directory not found: ${value}`);
  }
  return candidate;
}

function optionalBoolean(args: JsonRecord, key: string): boolean | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw new McpJsonRpcError(-32602, `Argument ${key} must be a boolean`);
  return value;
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
    [checksScope, checksNote] = ['unavailable_off_branch', `Requested branch "${requestedBranch}" differs from checked-out ${observedGit.branch ? `branch "${observedGit.branch}"` : 'detached HEAD'}; checkout-local check receipts are omitted.`];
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

function compactRpcBytes(payload: Record<string, unknown>): number {
  const rpc = { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload } };
  return Buffer.byteLength(JSON.stringify(rpc), 'utf8');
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

function getHandoff(root: string, input: JsonRecord): Record<string, unknown> {
  const maxChars = optionalInteger(input, 'max_chars');
  if (maxChars !== undefined && (maxChars < MIN_RESUME_MAX_CHARS || maxChars > MAX_RESUME_MAX_CHARS)) {
    throw new McpJsonRpcError(-32602, `max_chars must be an integer between ${MIN_RESUME_MAX_CHARS} and ${MAX_RESUME_MAX_CHARS}`);
  }
  const includeHistory = optionalBoolean(input, 'include_history');
  try {
    const effectiveMaxChars = includeHistory === false ? Math.min(maxChars ?? MIN_RESUME_MAX_CHARS, 1200) : maxChars;
    const result = compileResume(root, { planSlug: optionalString(input, 'plan'), ambientSession: optionalString(input, 'ambient_session'), maxChars: effectiveMaxChars });
    if (includeHistory !== false) return { packet: result.packet, summary: result.summary };
    const doneSorted = [...result.summary.work_done.done_slices].sort();
    const evSorted = [...result.summary.work_done.evidence].sort();
    const setWorkDone = (cap: number) => ({
      done_slices: cap > 0 ? doneSorted.slice(-cap) : [],
      evidence: cap > 0 ? evSorted.slice(-cap) : [],
      done_slices_total: doneSorted.length,
      evidence_total: evSorted.length,
      history_truncated: doneSorted.length > cap || evSorted.length > cap,
    });
    const compactChecks = result.summary.observed_checks?.map((c) => ({
      command: c.command, cwd: c.cwd, status: c.status, exit_code: c.exit_code, duration_ms: c.duration_ms,
      recorded_at: c.recorded_at, branch: c.branch, head_short: c.head_short,
      freshness: c.freshness, snapshot_status: c.snapshot_status, stale_reason: c.stale_reason,
    }));
    const compactGit = result.summary.observed_git && {
      is_git_repo: result.summary.observed_git.is_git_repo, branch: result.summary.observed_git.branch,
      head_short: result.summary.observed_git.head_short, dirty_count: result.summary.observed_git.dirty_count,
      dirty_files: result.summary.observed_git.dirty_files.slice(0, 5), diff_stat: result.summary.observed_git.diff_stat,
    };
    const compactSummary: Record<string, unknown> = {
      ...result.summary,
      work_done: setWorkDone(5),
      ...(compactGit ? { observed_git: compactGit } : {}),
      ...(compactChecks ? { observed_checks: compactChecks } : {}),
    };
    let packet = result.packet;
    const WIRE_LIMIT = 5700;
    const payload = () => ({ packet, summary: compactSummary });
    const fitPacket = () => {
      const suffix = '… [Compact cap; use get_plan/get_shift or include_history:true]';
      const emptyBytes = compactRpcBytes({ packet: suffix, summary: compactSummary });
      const avail = Math.max(0, Math.floor((WIRE_LIMIT - emptyBytes) / 2) - 8);
      packet = avail > 0 ? `${packet.slice(0, avail).trimEnd()}${suffix}` : suffix;
      while (compactRpcBytes(payload()) > WIRE_LIMIT && packet.length > 24) {
        packet = `${packet.slice(0, Math.max(12, packet.length - 40)).trimEnd()}…`;
      }
    };
    const trimLevels = [
      { listCap: 3, checkCap: Infinity, shiftList: Infinity, shiftItem: 220, shiftProse: 320, workCap: 5, ambientCap: 2, dirtyCap: 5, actionChars: 160, cmdCap: 2, trimPacket: false, minimal: false },
      { listCap: 3, checkCap: 2, shiftList: 2, shiftItem: 100, shiftProse: 120, workCap: 5, ambientCap: 1, dirtyCap: 3, actionChars: 160, cmdCap: 2, trimPacket: false, minimal: false },
      { listCap: 3, checkCap: 1, shiftList: 1, shiftItem: 70, shiftProse: 90, workCap: 3, ambientCap: 0, dirtyCap: 2, actionChars: 160, cmdCap: 2, trimPacket: false, minimal: false },
      { listCap: 0, checkCap: 1, shiftList: 0, shiftItem: 0, shiftProse: 70, workCap: 1, ambientCap: 0, dirtyCap: 1, actionChars: 100, cmdCap: 1, trimPacket: true, minimal: false },
      { listCap: 0, checkCap: 0, shiftList: 0, shiftItem: 0, shiftProse: 0, workCap: 0, ambientCap: 0, dirtyCap: 0, actionChars: 80, cmdCap: 0, trimPacket: true, minimal: true },
    ];
    let planTrimmed = false;
    for (const lvl of trimLevels) {
      if (compactRpcBytes(payload()) <= WIRE_LIMIT) break;
      if (result.summary.active_plan && (!planTrimmed || lvl.minimal)) {
        const ap = result.summary.active_plan;
        const open = ap.acceptance_criteria.filter((c) => !c.checked);
        compactSummary.active_plan = lvl.minimal
          ? { slug: ap.slug, stage: ap.stage, status: ap.status }
          : {
            slug: ap.slug, stage: ap.stage, status: ap.status, goal: capText(ap.goal, 160),
            acceptance_criteria: open.slice(0, 2).map((c) => ({ checked: c.checked, text: capText(c.text, 120) })),
            criteria_total: ap.acceptance_criteria.length, criteria_complete: ap.acceptance_criteria.length - open.length, criteria_truncated: ap.acceptance_criteria.length > 2,
          };
        planTrimmed = true;
      }
      if (result.summary.shift_handover && Number.isFinite(lvl.shiftList)) {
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
      }
      if (compactGit) {
        compactSummary.observed_git = {
          ...compactGit,
          ...(lvl.minimal && compactGit.branch ? { branch: capText(compactGit.branch, 96) } : {}),
          dirty_files: lvl.dirtyCap > 0 ? compactGit.dirty_files.slice(0, lvl.dirtyCap).map((f) => capText(f, 80)) : [],
          diff_stat: lvl.dirtyCap > 0 && compactGit.diff_stat ? capText(compactGit.diff_stat, 80) : null,
        };
      }
      if (compactChecks && Number.isFinite(lvl.checkCap)) compactSummary.observed_checks = compactChecks.slice(0, lvl.checkCap);
      compactSummary.work_done = setWorkDone(lvl.workCap);
      compactSummary.ambient_capture = { ...result.summary.ambient_capture, records: result.summary.ambient_capture.records.slice(0, lvl.ambientCap), ...(lvl.minimal ? { warnings: [] } : {}) };
      compactSummary.other_active_plans = result.summary.other_active_plans.slice(0, lvl.listCap);
      compactSummary.lessons = { ...result.summary.lessons, slugs: result.summary.lessons.slugs.slice(0, lvl.listCap) };
      compactSummary.amendments = { ...result.summary.amendments, ids: result.summary.amendments.ids.slice(0, lvl.listCap) };
      compactSummary.next_bounded_action = capText(result.summary.next_bounded_action, lvl.actionChars);
      compactSummary.next_commands = result.summary.next_commands.slice(0, lvl.cmdCap);
      if (lvl.minimal) {
        compactSummary.status = capText(result.summary.status, 100);
        compactSummary.latest_run = null;
        compactSummary.repair_hypothesis = null;
      }
      compactSummary.summary_truncated = true;
      if (lvl.trimPacket && compactRpcBytes(payload()) > WIRE_LIMIT) fitPacket();
    }
    if (compactRpcBytes(payload()) > WIRE_LIMIT) {
      delete compactSummary.observed_git;
      if (result.summary.shift_handover) compactSummary.shift_handover = { ...result.summary.shift_handover, branch: null, sections: { state: '', decisions: [], dead_ends: [], verified: [], next_step: '' } };
      fitPacket();
    }
    return payload();
  } catch (error) {
    throw asMcpError(error, 'handoff packet compilation failed');
  }
}

function analyzeLoop(root: string, input: JsonRecord): EvolutionAnalysisResult {
  const loopDir = safeLoopDir(root, requiredString(input, 'loop_dir'));
  const plateauThreshold = optionalNumber(input, 'plateau_threshold');
  try {
    return analyzeEvolutionLoop(loopDir, { plateauThreshold }, root);
  } catch (error) {
    throw asMcpError(error, 'evolution loop analysis failed');
  }
}

function gateLoop(root: string, input: JsonRecord): unknown {
  const rawAction = optionalString(input, 'judge_action');
  const judgeAction = rawAction ? validateEnum(rawAction, EVOLUTION_JUDGE_ACTIONS, 'judge_action') : undefined;
  const impossibleAcs = optionalStringArray(input, 'judge_impossible_acs');
  const rationale = optionalString(input, 'judge_rationale');
  if (!judgeAction && (impossibleAcs !== undefined || rationale !== undefined)) {
    throw new McpJsonRpcError(-32602, 'judge_impossible_acs and judge_rationale require judge_action');
  }
  const analysis = analyzeLoop(root, input);
  return buildEvolutionJudgmentCheckpoint(analysis, judgeAction ? { action: judgeAction, impossibleAcs, rationale } : null);
}
