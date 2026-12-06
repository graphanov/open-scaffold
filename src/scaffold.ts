import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';

export const OSC_NAMESPACE = '.osc';
export const PLAN_STAGES = ['active', 'backlog', 'blocked', 'done'] as const;
export type PlanStage = typeof PLAN_STAGES[number];
export const PLAN_CREATION_STAGES = ['active', 'backlog', 'blocked'] as const;
export type PlanCreationStage = typeof PLAN_CREATION_STAGES[number];
export const REQUIRED_PLAN_SECTIONS = [
  'Status',
  'Context',
  'Goal',
  'Constraints / Out of scope',
  'Files to touch',
  'Acceptance criteria',
  'Verification steps',
  'Open questions',
] as const;

export interface MissionState {
  path: string;
  defined: boolean;
  reason?: string;
}

export interface PlanSummary {
  slug: string;
  path: string;
  stage: PlanStage;
}

export interface ScaffoldState {
  root: string;
  namespace: '.osc';
  mission: MissionState;
  plans: Record<PlanStage, PlanSummary[]>;
}

export interface CreatedScaffoldFile {
  root: string;
  path: string;
  relativePath: string;
  slug: string;
}

export interface CreatedPlanSkeleton extends CreatedScaffoldFile {
  stage: PlanCreationStage;
  templateName?: string;
}

export interface PlanTemplateSummary {
  name: string;
  path: string;
}

export interface CreatedPlanAmendment extends CreatedScaffoldFile {
  parentPath: string;
  amendmentNumber: number;
  changelogStamped: boolean;
}

export interface ClosedPlanResult {
  root: string;
  slug: string;
  fromStage: PlanStage | 'root';
  movedFiles: string[];
  changelogStamped: boolean;
  alreadyDone: boolean;
  missionClosureMissing?: boolean;
  recoveredMission?: boolean;
}

export interface MovedPlanResult {
  root: string;
  slug: string;
  fromStage: PlanStage | 'root';
  toStage: PlanCreationStage;
  movedFiles: string[];
  alreadyInStage: boolean;
}

export interface ExecutionGroup {
  name: string;
  rationale: string;
  tasks: string;
  dependsOnPrevious: boolean;
}

export interface ExecutionStrategy {
  groups: ExecutionGroup[];
  dependencies: string[];
  delegationNotes: string[];
}

export interface ParsedPlan {
  path: string;
  slug: string;
  status: string;
  goal: string;
  sections: Map<string, string>;
  filesToTouch: string[];
  acceptanceCriteria: string[];
  verificationSteps: string[];
  openQuestions: string[];
  executionStrategy?: ExecutionStrategy;
}

function readText(path: string): string {
  return readFileSync(path, 'utf8');
}

function isRealDirectory(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isRealFile(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

function hasCleanOscDir(root: string): boolean {
  return isRealDirectory(join(root, OSC_NAMESPACE))
    && (isRealFile(join(root, OSC_NAMESPACE, 'context.md')) || isRealFile(join(root, OSC_NAMESPACE, 'handover.md')));
}

export function inspectMission(root: string): MissionState {
  const path = join(root, 'MISSION.md');
  if (isRealFile(path)) {
    const text = readText(path);
    if (text.includes('mission:unset') || text.includes('TODO: define mission')) {
      return { path, defined: false, reason: 'mission unset marker present' };
    }
    return { path, defined: true };
  }
  const contextPath = join(root, OSC_NAMESPACE, 'context.md');
  if (isRealDirectory(join(root, OSC_NAMESPACE)) && isRealFile(contextPath)) {
    const text = readText(contextPath);
    if (text.includes('context:unset') || text.includes('TODO: define context')) {
      return { path: contextPath, defined: false, reason: 'context unset marker present' };
    }
    return { path: contextPath, defined: true };
  }
  return { path, defined: false, reason: 'MISSION.md not found or not a regular file' };
}

function isPlanAmendmentFile(file: string): boolean {
  return /-amendment-\d+\.md$/.test(file);
}

export function inspectScaffold(root = process.cwd()): ScaffoldState {
  const plans: Record<PlanStage, PlanSummary[]> = {
    active: [],
    backlog: [],
    blocked: [],
    done: [],
  };
  const plansRoot = join(root, OSC_NAMESPACE, 'plans');
  if (!isRealDirectory(join(root, OSC_NAMESPACE))) return { root, namespace: OSC_NAMESPACE, mission: inspectMission(root), plans };
  if (!isRealDirectory(plansRoot)) return { root, namespace: OSC_NAMESPACE, mission: inspectMission(root), plans };
  for (const stage of PLAN_STAGES) {
    const dir = join(plansRoot, stage);
    if (!isRealDirectory(dir)) continue;
    for (const file of readdirSync(dir).sort()) {
      if (!file.endsWith('.md')) continue;
      if (file === 'README.md' || file === 'WORKFLOW.md' || file === 'handoff-template.md') continue;
      if (isPlanAmendmentFile(file)) continue;
      const full = join(dir, file);
      if (!isRealFile(full)) continue;
      plans[stage].push({ slug: basename(file, '.md'), path: relative(root, full), stage });
    }
  }
  return { root, namespace: OSC_NAMESPACE, mission: inspectMission(root), plans };
}

export function findScaffoldRoot(start = process.cwd()): string | null {
  let current = resolve(start);
  while (true) {
    const hasLegacy = existsSync(join(current, OSC_NAMESPACE, 'plans')) && existsSync(join(current, OSC_NAMESPACE, 'releases'));
    const hasCleanOsc = hasCleanOscDir(current);
    if (hasLegacy || hasCleanOsc) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function assertSafeSlug(slug: string): string {
  const trimmed = slug.trim();
  if (!trimmed || trimmed.endsWith('.md') || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(trimmed) || trimmed.includes('..')) {
    throw new Error(`Unsafe slug: ${slug}. Use letters, numbers, dots, underscores, and hyphens only; omit .md and path separators.`);
  }
  return trimmed;
}

function normalizeLifecyclePlanSlug(slug: string): string {
  const trimmed = slug.trim();
  if (!trimmed || trimmed.includes('/') || trimmed.includes('\\')) {
    throw new Error(`Unsafe slug: ${slug}. Use a plan slug such as 001-my-task, not a path.`);
  }
  const withoutExtension = trimmed.endsWith('.md') ? trimmed.slice(0, -3) : trimmed;
  const withoutAmendmentSuffix = withoutExtension.replace(/-amendment-\d+$/, '');
  return assertSafeSlug(withoutAmendmentSuffix);
}

function requireScaffoldRoot(start = process.cwd()): string {
  const root = findScaffoldRoot(start);
  if (!root) throw new Error(`No Open Scaffold root found from ${resolve(start)}. Run this inside a repo with .osc/plans and .osc/releases.`);
  return root;
}

function renderPlanSkeleton(slug: string, stage: PlanCreationStage): string {
  return `# Plan: ${slug}

## Status

${stage}

## Context

TODO: explain why this plan exists now.

## Goal

TODO: state one observable outcome that defines done.

## Constraints / Out of scope

- TODO: list what this plan will not do.

## Files to touch

- TODO: \`path/to/file.ext\` — why this file changes.

## Acceptance criteria

- [ ] TODO: replace with a testable acceptance criterion before implementation.

## Verification steps

1. TODO: command or check — expected pass signal.

## Open questions

- TODO: unresolved decision or assumption, or write \`None.\` after review.
`;
}

function templatesDir(root: string): string {
  return join(root, OSC_NAMESPACE, 'plans', 'templates');
}

function assertSafeTemplateName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed || trimmed.endsWith('.md') || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(trimmed) || trimmed.includes('..')) {
    throw new Error(`Unsafe template name: ${name}. Use a template id such as bug-fix or custom-team.`);
  }
  return trimmed;
}

export function listPlanTemplates(start = process.cwd()): PlanTemplateSummary[] {
  const root = requireScaffoldRoot(start);
  const dir = templatesDir(root);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((file) => file.endsWith('.md') && file !== 'README.md')
    .sort()
    .map((file) => ({ name: basename(file, '.md'), path: relative(root, join(dir, file)) }));
}

function assertTemplateHasRequiredSections(templateText: string, templateName: string): void {
  const sections = splitSections(templateText);
  const missing = REQUIRED_PLAN_SECTIONS.filter((section) => !sections.has(section));
  if (missing.length > 0) {
    throw new Error(`Template ${templateName} is missing required sections: ${missing.map((section) => `## ${section}`).join(', ')}`);
  }
}

function renderPlanFromTemplate(slug: string, stage: PlanCreationStage, templateName: string, root: string): string {
  const safeTemplateName = assertSafeTemplateName(templateName);
  const path = join(templatesDir(root), `${safeTemplateName}.md`);
  if (!existsSync(path)) {
    throw new Error(`Template not found: ${safeTemplateName}. Expected .osc/plans/templates/${safeTemplateName}.md`);
  }
  let text = readText(path);
  assertTemplateHasRequiredSections(text, safeTemplateName);
  text = text.replace(/^# Plan:.+$/m, `# Plan: ${slug}`);
  text = updatePlanStatus(text, stage);
  text = text.replace(/\bREPLACE_ME:\s*/g, '');
  return text.endsWith('\n') ? text : `${text}\n`;
}

function renderEvidenceSkeleton(slug: string): string {
  return `# Release / Evidence Note: ${slug}

## Summary

TODO: summarize what changed in 1-3 sentences. Do not claim approval, merge, publication, or runtime execution until verified.

## Traceability

- Roadmap / issue / task: TODO: link or identifier, or \`N/A\` with reason.
- Plan: TODO: .osc/plans/done/<slug>.md
- Run ID / run packet: TODO: path or \`N/A\`.
- Branch / PR: TODO: branch and PR URL, or pending owner review.

## Verification

- TODO: command — result

## Outcome

TODO: state what shipped, what remains out of scope, and the approval/review state.

## Follow-up

- TODO: remaining work, owner gate, or \`N/A\`.
`;
}

function renderAmendmentSkeleton(slug: string, amendmentNumber: number, date: Date): string {
  return `# Amendment ${amendmentNumber}: ${slug}

## Parent

${slug}

## Date

${formatLocalDate(date)}

## Learning

TODO: what changed and why (the "I got smarter" moment)

## New direction

TODO: the revised goal or criteria, stated verbatim

## Impact on acceptance criteria

TODO: which acceptance criterion numbers change, and how
`;
}

function formatLocalDate(date: Date): string {
  const year = String(date.getFullYear());
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

type FoundPlan = {
  path: string;
  dir: string;
  stage: PlanStage | 'root';
};

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function planStageSearchDirs(root: string, stages: readonly (PlanStage | 'root')[]): Array<{ stage: PlanStage | 'root'; dir: string }> {
  const plansDir = join(root, OSC_NAMESPACE, 'plans');
  return stages.map((stage) => ({ stage, dir: stage === 'root' ? plansDir : join(plansDir, stage) }));
}

function findPlanBySlug(root: string, slug: string, stages: readonly (PlanStage | 'root')[]): FoundPlan | null {
  if (!isRealDirectory(join(root, OSC_NAMESPACE))) return null;
  for (const { stage, dir } of planStageSearchDirs(root, stages)) {
    if (!isRealDirectory(dir)) continue;
    const path = join(dir, `${slug}.md`);
    if (isRealFile(path)) return { path, dir, stage };
  }
  return null;
}

function assertMissionReady(root: string): { missionPath: string; mission: string; isOscChangelog?: boolean } {
  const missionPath = join(root, 'MISSION.md');
  if (existsSync(missionPath)) {
    const mission = readFileSync(missionPath, 'utf8');
    if (mission.includes('mission:unset') || mission.includes('TODO: define mission')) {
      throw new Error('Mission is not yet defined. Run ./bootstrap.sh or edit MISSION.md first.');
    }
    return { missionPath, mission };
  }
  const contextPath = join(root, OSC_NAMESPACE, 'context.md');
  if (isRealDirectory(join(root, OSC_NAMESPACE)) && isRealFile(contextPath)) {
    const changelogPath = join(root, OSC_NAMESPACE, 'CHANGELOG.md');
    if (existsSync(changelogPath) && !isRealFile(changelogPath)) {
      throw new Error(`Refusing to read/write non-regular file: ${relative(root, changelogPath)}`);
    }
    const changelog = existsSync(changelogPath)
      ? readFileSync(changelogPath, 'utf8')
      : '# Changelog\n\n## Changelog\n\n<!-- append YYYY-MM-DD entries below this line -->\n';
    return { missionPath: changelogPath, mission: changelog, isOscChangelog: true };
  }
  throw new Error(`MISSION.md not found at ${missionPath}`);
}

function stampMissionChangelog(root: string, line: string, idempotencyToken?: string, movedRegularDoneFiles: readonly string[] = []): boolean {
  const { missionPath, mission } = assertMissionReady(root);
  if (idempotencyToken && mission.includes(idempotencyToken)) return false;

  const sections = parseMarkdownSections(mission);
  const changelogIndex = sections.findIndex((section) => section.heading === 'Changelog');
  const bodyStart = sections[changelogIndex]?.line ?? Number.POSITIVE_INFINITY;
  const bodyEnd = (sections[changelogIndex + 1]?.line ?? Number.POSITIVE_INFINITY) - 1;
  let fence: FenceState | null = null;
  const retargetedMission = mission.split(/(?<=\n)/).map((rawLine, index) => {
    const existingLine = rawLine.replace(/\r?\n$/, '');
    const wasFenced = fence;
    if (fence && fenceClose(existingLine, fence)) fence = null;
    else if (!fence) fence = fenceOpen(existingLine);
    if (wasFenced || fence || index < bodyStart || index >= bodyEnd) return rawLine;
    return rawLine.replace(
      /^(- \d{4}-\d{2}-\d{2}: .* — see )(\.osc([/\\])plans\3(?:(?:active|backlog|blocked)\3)?([^/\\\s]+\.md))([ \t]*(?:\r?\n)?$)/,
      (original, prefix: string, oldPath: string, _separator: string, filename: string, suffix: string) => {
        if (!movedRegularDoneFiles.includes(filename)) return original;
        const oldEntrySurvives = [oldPath, oldPath.replace(/\\/g, '/')].some((path) =>
          lstatSync(join(root, path), { throwIfNoEntry: false }));
        return oldEntrySurvives ? original : `${prefix}${OSC_NAMESPACE}/plans/done/${filename}${suffix}`;
      },
    );
  }).join('');

  const anchor = '<!-- append YYYY-MM-DD entries below this line -->';
  const entry = `- ${line}`;
  const anchorPattern = new RegExp(`(^[^\\r\\n]*${escapeRegex(anchor)}[^\\r\\n]*)(\\r?\\n|$)`, 'gm');
  const nextMission = retargetedMission.includes(anchor)
    ? retargetedMission.replace(anchorPattern, (_original, existingLine: string, ending: string) =>
      `${existingLine}${ending || '\n'}${entry}${ending}`)
    : `${retargetedMission.replace(/\s*$/, '')}\n\n${entry}\n`;
  writeFileSync(missionPath, nextMission, 'utf8');
  return true;
}

export function createPlanSkeleton(slug: string, stage: PlanCreationStage, start = process.cwd(), options: { templateName?: string } = {}): CreatedPlanSkeleton {
  if (!PLAN_CREATION_STAGES.includes(stage)) {
    throw new Error(`Invalid plan stage: ${stage}. Expected one of: ${PLAN_CREATION_STAGES.join(', ')}`);
  }
  const safeSlug = assertSafeSlug(slug);
  const root = requireScaffoldRoot(start);
  const stageDir = join(root, OSC_NAMESPACE, 'plans', stage);
  const isCleanOsc = hasCleanOscDir(root);
  if (!existsSync(stageDir)) {
    if (isCleanOsc) mkdirSync(stageDir, { recursive: true });
    else throw new Error(`Open Scaffold stage folder missing: ${relative(root, stageDir)}`);
  }
  const path = join(stageDir, `${safeSlug}.md`);
  const relativePath = relative(root, path);
  if (existsSync(path)) {
    throw new Error(`Refusing to overwrite existing plan: ${relativePath}`);
  }
  mkdirSync(stageDir, { recursive: true });
  const content = options.templateName ? renderPlanFromTemplate(safeSlug, stage, options.templateName, root) : renderPlanSkeleton(safeSlug, stage);
  writeFileSync(path, content, 'utf8');
  return { root, path, relativePath, slug: safeSlug, stage, templateName: options.templateName };
}

export function createEvidenceNoteSkeleton(slug: string, start = process.cwd(), date = new Date()): CreatedScaffoldFile {
  const safeSlug = assertSafeSlug(slug);
  const root = requireScaffoldRoot(start);
  if (!findPlanBySlug(root, safeSlug, PLAN_STAGES)) {
    throw new Error(`Plan not found: ${safeSlug}.md in .osc/plans/{active,backlog,blocked,done}. Create or move the plan before creating evidence.`);
  }
  const releasesDir = join(root, OSC_NAMESPACE, 'releases');
  const isCleanOsc = hasCleanOscDir(root);
  if (!existsSync(releasesDir)) {
    if (isCleanOsc) mkdirSync(releasesDir, { recursive: true });
    else throw new Error(`Open Scaffold releases folder missing: ${relative(root, releasesDir)}`);
  }
  const isoDate = formatLocalDate(date);
  const path = join(releasesDir, `${isoDate}-${safeSlug}.md`);
  const relativePath = relative(root, path);
  if (existsSync(path)) {
    throw new Error(`Refusing to overwrite existing evidence note: ${relativePath}`);
  }
  mkdirSync(releasesDir, { recursive: true });
  writeFileSync(path, renderEvidenceSkeleton(safeSlug), 'utf8');
  return { root, path, relativePath, slug: safeSlug };
}

function updatePlanStatus(markdown: string, stage: PlanCreationStage): string {
  const sections = parseMarkdownSections(markdown);
  const statusIndex = sections.findIndex((section) => section.heading === 'Status');
  if (statusIndex === -1) {
    throw new Error('Plan is missing a ## Status section. Refusing to move without a status to update.');
  }

  const lines = markdown.split(/\r?\n/);
  const statusLineIndex = sections[statusIndex].line - 1;
  const nextSectionLine = sections[statusIndex + 1]?.line ?? lines.length + 1;
  const updated = [
    ...lines.slice(0, statusLineIndex + 1),
    '',
    stage,
    '',
    ...lines.slice(nextSectionLine - 1),
  ].join('\n');
  return markdown.endsWith('\n') && !updated.endsWith('\n') ? `${updated}\n` : updated;
}

function closedPlanStatus(markdown: string): string {
  const sections = parseMarkdownSections(markdown);
  const statuses = sections.filter((section) => section.heading === 'Status');
  // Older scaffolds omitted Status; closing must remain compatible with them.
  if (statuses.length === 0) return markdown;
  if (statuses.length !== 1) throw new Error('Plan has duplicate ## Status sections. Refusing to close ambiguous status.');

  const statusIndex = sections.indexOf(statuses[0]);
  const lines = markdown.split(/(?<=\n)/);
  const bodyStart = statuses[0].line;
  const bodyEnd = sections[statusIndex + 1]?.line ? sections[statusIndex + 1].line - 1 : lines.length;
  for (let index = bodyStart; index < bodyEnd; index += 1) {
    if (!lines[index].trim()) continue;
    const stage = lines[index].match(/^([ \t]*)(active|backlog|blocked|done)(?=$|[\s:—–-])/i);
    if (!stage) throw new Error('Plan has an invalid ## Status. Refusing to close without a lifecycle stage.');
    // Preserve status notes, example fences, and original line endings.
    if (stage[2].toLowerCase() === 'done') return markdown;
    lines[index] = `${stage[1]}done${lines[index].slice(stage[0].length)}`;
    return lines.join('');
  }
  throw new Error('Plan has an empty ## Status. Refusing to close without a lifecycle stage.');
}

function filesForPlanMove(root: string, slug: string, parentDir: string, targetDir: string, fileKind: 'plan' | 'done plan' = 'plan'): string[] {
  const amendmentPattern = new RegExp(`^${escapeRegex(slug)}-amendment-\\d+\\.md$`);
  const files = [
    `${slug}.md`,
    ...readdirSync(parentDir).filter((file) => amendmentPattern.test(file)).sort(),
  ];
  const collision = files.map((file) => join(targetDir, file)).find((destination) => existsSync(destination));
  if (collision) {
    throw new Error(`Refusing to overwrite existing ${fileKind} file: ${relative(root, collision)}`);
  }
  return files;
}

export function movePlan(slug: string, toStage: PlanCreationStage, start = process.cwd()): MovedPlanResult {
  if (!PLAN_CREATION_STAGES.includes(toStage)) {
    throw new Error(`Invalid plan stage: ${toStage}. Expected one of: ${PLAN_CREATION_STAGES.join(', ')}`);
  }
  const safeSlug = normalizeLifecyclePlanSlug(slug);
  const root = requireScaffoldRoot(start);
  const parent = findPlanBySlug(root, safeSlug, ['active', 'backlog', 'blocked', 'root']);
  if (!parent) {
    const donePlan = findPlanBySlug(root, safeSlug, ['done']);
    if (donePlan) {
      throw new Error(`Plan is already done: ${safeSlug}.md. Done plans are immutable; create a follow-up plan instead.`);
    }
    throw new Error(`Plan not found: ${safeSlug}.md in .osc/plans/{active,backlog,blocked}.`);
  }

  const parentPath = join(parent.dir, `${safeSlug}.md`);
  const updatedParentText = updatePlanStatus(readText(parentPath), toStage);
  if (parent.stage === toStage) {
    writeFileSync(parentPath, updatedParentText, 'utf8');
    return { root, slug: safeSlug, fromStage: parent.stage, toStage, movedFiles: [], alreadyInStage: true };
  }

  const targetDir = join(root, OSC_NAMESPACE, 'plans', toStage);
  mkdirSync(targetDir, { recursive: true });
  const filesToMove = filesForPlanMove(root, safeSlug, parent.dir, targetDir);
  for (const file of filesToMove) {
    renameSync(join(parent.dir, file), join(targetDir, file));
  }
  writeFileSync(join(targetDir, `${safeSlug}.md`), updatedParentText, 'utf8');
  return { root, slug: safeSlug, fromStage: parent.stage, toStage, movedFiles: filesToMove, alreadyInStage: false };
}

export function createPlanAmendment(slug: string, start = process.cwd(), message = '', date = new Date()): CreatedPlanAmendment {
  const safeSlug = normalizeLifecyclePlanSlug(slug);
  const root = requireScaffoldRoot(start);
  const parent = findPlanBySlug(root, safeSlug, ['active', 'backlog', 'blocked', 'done', 'root']);
  if (!parent) {
    throw new Error(`Parent plan not found: ${safeSlug}.md in .osc/plans/{active,backlog,blocked,done}.`);
  }

  let max = 0;
  const amendmentPattern = new RegExp(`^${escapeRegex(safeSlug)}-amendment-(\\d+)\\.md$`);
  for (const file of readdirSync(parent.dir)) {
    const match = file.match(amendmentPattern);
    if (match) max = Math.max(max, Number.parseInt(match[1], 10));
  }
  const amendmentNumber = max + 1;
  const filename = `${safeSlug}-amendment-${amendmentNumber}.md`;
  const path = join(parent.dir, filename);
  const relativePath = relative(root, path);
  if (existsSync(path)) {
    throw new Error(`Refusing to overwrite existing amendment: ${relativePath}`);
  }
  assertMissionReady(root);
  writeFileSync(path, renderAmendmentSkeleton(safeSlug, amendmentNumber, date), 'utf8');

  const description = message.trim() || `amendment ${amendmentNumber} to ${safeSlug}`;
  const changelogLine = `${formatLocalDate(date)}: ${description} — see ${relativePath.replace(/\\/g, '/')}`;
  const changelogStamped = stampMissionChangelog(root, changelogLine, filename);
  return { root, path, relativePath, slug: safeSlug, parentPath: parent.path, amendmentNumber, changelogStamped };
}

function missionHasClosureEntry(mission: string, slug: string): boolean {
  const pattern = new RegExp(`^- \\d{4}-\\d{2}-\\d{2}: closed ${escapeRegex(slug)}(?=$|[\\s—–])`);
  let fence: FenceState | null = null;
  for (const rawLine of mission.split(/\r?\n/)) {
    const wasFenced = fence;
    if (fence && fenceClose(rawLine, fence)) fence = null;
    else if (!fence) fence = fenceOpen(rawLine);
    if (!wasFenced && !fence && pattern.test(rawLine)) return true;
  }
  return false;
}

function donePlanRegularFiles(doneDir: string, slug: string): string[] {
  const amendmentPattern = new RegExp(`^${escapeRegex(slug)}-amendment-\\d+\\.md$`);
  return [`${slug}.md`, ...readdirSync(doneDir).filter((file) => amendmentPattern.test(file)).sort()]
    .filter((file) => isRealFile(join(doneDir, file)));
}

export function closePlan(
  slug: string,
  start = process.cwd(),
  message = '',
  date = new Date(),
  options: { recoverMission?: boolean } = {},
): ClosedPlanResult {
  const safeSlug = normalizeLifecyclePlanSlug(slug);
  const root = requireScaffoldRoot(start);
  const parent = findPlanBySlug(root, safeSlug, ['active', 'backlog', 'blocked', 'root', 'done']);
  if (!parent) {
    throw new Error(`Plan not found: ${safeSlug}.md in .osc/plans/{active,backlog,blocked}.`);
  }
  const originalParentText = readText(parent.path);
  const updatedParentText = closedPlanStatus(originalParentText);
  const details = message.trim() ? ` — ${message.trim()}` : '';
  const changelogLine = `${formatLocalDate(date)}: closed ${safeSlug}${details}`;
  if (parent.stage === 'done') {
    if (updatedParentText !== originalParentText) writeFileSync(parent.path, updatedParentText, 'utf8');
    if (options.recoverMission) {
      const { mission } = assertMissionReady(root);
      if (missionHasClosureEntry(mission, safeSlug)) {
        return { root, slug: safeSlug, fromStage: 'done', movedFiles: [], changelogStamped: false, alreadyDone: true, recoveredMission: false };
      }
      const changelogStamped = stampMissionChangelog(root, changelogLine, undefined, donePlanRegularFiles(parent.dir, safeSlug));
      return { root, slug: safeSlug, fromStage: 'done', movedFiles: [], changelogStamped, alreadyDone: true, recoveredMission: changelogStamped };
    }
    let missionClosureMissing = false;
    try {
      const { mission } = assertMissionReady(root);
      missionClosureMissing = !missionHasClosureEntry(mission, safeSlug);
    } catch {
      missionClosureMissing = false;
    }
    return { root, slug: safeSlug, fromStage: 'done', movedFiles: [], changelogStamped: false, alreadyDone: true, missionClosureMissing };
  }

  const doneDir = join(root, OSC_NAMESPACE, 'plans', 'done');
  mkdirSync(doneDir, { recursive: true });
  const filesToMove = filesForPlanMove(root, safeSlug, parent.dir, doneDir, 'done plan');
  assertMissionReady(root);
  for (const file of filesToMove) {
    renameSync(join(parent.dir, file), join(doneDir, file));
  }
  if (updatedParentText !== originalParentText) writeFileSync(join(doneDir, `${safeSlug}.md`), updatedParentText, 'utf8');
  try {
    const changelogStamped = stampMissionChangelog(root, changelogLine, undefined, filesToMove.filter((file) => isRealFile(join(doneDir, file))));
    return { root, slug: safeSlug, fromStage: parent.stage, movedFiles: filesToMove, changelogStamped, alreadyDone: false };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Partial close for ${safeSlug}: moved ${filesToMove.join(', ')} to .osc/plans/done/ but failed to stamp MISSION.md (${detail}). `
      + `Inspect .osc/plans/done/${safeSlug}.md and MISSION.md, restore write access, and run \`osc close ${safeSlug} --recover-mission\` to finish the changelog stamp.`,
    );
  }
}

export interface ParsedMarkdownSection {
  heading: string;
  body: string;
  line: number;
}

interface FenceState {
  marker: '`' | '~';
  count: number;
}

export function normalizeSectionHeading(raw: string): string {
  return raw
    .trim()
    .replace(/[ \t]+#+[ \t]*$/, '')
    .trim()
    .replace(/\s+/g, ' ');
}

function normalizeHeading(raw: string): string {
  return normalizeSectionHeading(raw);
}

function fenceOpen(line: string): FenceState | null {
  // Deliberately track only column-0 fenced code blocks. Four-space indented
  // code blocks are a named non-goal of this small dependency-free parser.
  const match = line.match(/^(`{3,}|~{3,})/);
  if (!match) return null;
  const marker = match[1][0] as '`' | '~';
  return { marker, count: match[1].length };
}

function fenceClose(line: string, fence: FenceState): boolean {
  const match = line.match(/^(`{3,}|~{3,})[ \t]*$/);
  if (!match) return false;
  return match[1][0] === fence.marker && match[1].length >= fence.count;
}

function sectionHeading(line: string): string | null {
  const match = line.match(/^##[ \t]+(.+)$/);
  if (!match) return null;
  const heading = normalizeSectionHeading(match[1]);
  return heading.length > 0 ? heading : null;
}

export function parseMarkdownSections(markdown: string): ParsedMarkdownSection[] {
  const sections: ParsedMarkdownSection[] = [];
  const lines = markdown.split(/\r?\n/);
  let current: { heading: string; line: number } | null = null;
  let buffer: string[] = [];
  let fence: FenceState | null = null;
  const flush = () => {
    if (current) sections.push({ heading: current.heading, line: current.line, body: buffer.join('\n').trim() });
    buffer = [];
  };

  for (const [index, line] of lines.entries()) {
    if (fence) {
      if (current) buffer.push(line);
      if (fenceClose(line, fence)) fence = null;
      continue;
    }

    const openingFence = fenceOpen(line);
    if (openingFence) {
      if (current) buffer.push(line);
      fence = openingFence;
      continue;
    }

    const heading = sectionHeading(line);
    if (heading) {
      flush();
      current = { heading, line: index + 1 };
    } else if (current) {
      buffer.push(line);
    }
  }
  flush();
  return sections;
}

export function splitSections(markdown: string): Map<string, string> {
  const sections = new Map<string, string>();
  for (const section of parseMarkdownSections(markdown)) {
    sections.set(section.heading, section.body);
  }
  return sections;
}

function firstParagraph(text: string): string {
  return text.split(/\n\s*\n/).map((s) => s.trim()).find(Boolean) ?? '';
}

function bulletItems(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^[-*]\s+/.test(line))
    .map((line) => line.replace(/^[-*]\s+/, '').replace(/^\[[ xX]\]\s*/, '').trim())
    .filter(Boolean);
}

export interface ChecklistItem {
  text: string;
  checked: boolean;
}

export function parseChecklist(text: string): ChecklistItem[] {
  const items: ChecklistItem[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const match = raw.trim().match(/^[-*]\s+\[([ xX])\]\s*(.*)$/);
    if (!match) continue;
    const body = match[2].trim();
    if (!body) continue;
    items.push({ text: body, checked: match[1].toLowerCase() === 'x' });
  }
  return items;
}

function numberedItems(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^\d+\.\s+/.test(line))
    .map((line) => line.replace(/^\d+\.\s+/, '').trim())
    .filter(Boolean);
}

function orderedOrBulletItems(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^(?:\d+\.|[-*])\s+/.test(line))
    .map((line) => line.replace(/^(?:\d+\.|[-*])\s+/, '').trim())
    .filter(Boolean);
}

function firstSection(sections: Map<string, string>, names: string[]): string {
  for (const name of names) {
    const body = sections.get(name);
    if (body !== undefined) return body;
  }
  return '';
}

function parseExecutionStrategy(text: string): ExecutionStrategy | undefined {
  if (!text.trim()) return undefined;
  const groups: ExecutionGroup[] = [];
  const dependencies: string[] = [];
  const delegationNotes: string[] = [];
  let subsection = '';
  for (const line of text.split(/\r?\n/)) {
    const sub = line.match(/^###\s+(.+)$/);
    if (sub) {
      subsection = normalizeHeading(sub[1]).toLowerCase();
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (subsection === 'parallel groups' && trimmed.startsWith('- **Group')) {
      const match = trimmed.match(/^- \*\*(.+?)\*\*\s*(?:\((.*?)\))?:\s*(.+)$/);
      if (match) {
        const rationale = match[2] ?? '';
        groups.push({
          name: match[1].trim(),
          rationale: rationale.trim(),
          tasks: match[3].trim(),
          dependsOnPrevious: /depends on/i.test(trimmed),
        });
      }
    } else if (subsection === 'dependencies' && /^[-*]\s+/.test(trimmed)) {
      dependencies.push(trimmed.replace(/^[-*]\s+/, '').trim());
    } else if (subsection === 'delegation notes' && /^[-*]\s+/.test(trimmed)) {
      delegationNotes.push(trimmed.replace(/^[-*]\s+/, '').trim());
    }
  }
  return { groups, dependencies, delegationNotes };
}

export function parsePlanFile(path: string): ParsedPlan {
  const text = readText(path);
  const sections = splitSections(text);
  return {
    path,
    slug: basename(path, '.md'),
    status: firstParagraph(sections.get('Status') ?? ''),
    goal: firstParagraph(sections.get('Goal') ?? ''),
    sections,
    filesToTouch: bulletItems(sections.get('Files to touch') ?? ''),
    acceptanceCriteria: bulletItems(sections.get('Acceptance criteria') ?? ''),
    verificationSteps: orderedOrBulletItems(firstSection(sections, ['Verification steps', 'Verification'])),
    openQuestions: bulletItems(sections.get('Open questions') ?? ''),
    executionStrategy: parseExecutionStrategy(sections.get('Execution strategy') ?? ''),
  };
}

export function planToJson(plan: ParsedPlan): unknown {
  return {
    ...plan,
    sections: Object.fromEntries(plan.sections.entries()),
  };
}
