import { homedir } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { dirname, join, relative as relativePath, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileNoFollow } from './path-safety.js';
import { packageVersion } from './version.js';

export interface ExistingProjectDetection {
  label: string;
  marker: string | null;
  packageManager?: string;
}

export const CLEAN_INSTRUCTION_CHOICES = ['agents', 'claude', 'none'] as const;
export type CleanInstructionChoice = (typeof CLEAN_INSTRUCTION_CHOICES)[number];
export const CLEAN_SKILL_CHOICES = ['user', 'repo', 'none'] as const;
export type CleanSkillChoice = (typeof CLEAN_SKILL_CHOICES)[number];

export interface CleanInitOptions {
  target: string;
  instructions?: CleanInstructionChoice;
  skill?: CleanSkillChoice;
  skillDir?: string;
  dryRun?: boolean;
}

export interface CleanInitAction {
  path: string;
  action: 'create' | 'append-block' | 'update-block' | 'overwrite' | 'keep-existing';
  note: string;
}

export interface CleanInitResult {
  target: string;
  instructions: CleanInstructionChoice;
  skill: CleanSkillChoice;
  dryRun: boolean;
  actions: CleanInitAction[];
  summary: string;
}

const MANAGED_BLOCK_START = '<!-- open-scaffold:start -->';
const MANAGED_BLOCK_END = '<!-- open-scaffold:end -->';

function packageRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..');
}

function detectPackageManager(target: string): string | undefined {
  if (existsSync(join(target, 'pnpm-lock.yaml')) || existsSync(join(target, 'pnpm-workspace.yaml'))) return 'pnpm';
  if (existsSync(join(target, 'yarn.lock'))) return 'Yarn';
  if (existsSync(join(target, 'package-lock.json'))) return 'npm';
  if (existsSync(join(target, 'bun.lockb')) || existsSync(join(target, 'bun.lock'))) return 'Bun';
  return undefined;
}

function packageJsonDeclaresWorkspaces(target: string): boolean {
  try {
    const parsed = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8')) as { workspaces?: unknown };
    return Array.isArray(parsed.workspaces) || (typeof parsed.workspaces === 'object' && parsed.workspaces !== null);
  } catch {
    return false;
  }
}

function detectExistingProject(target: string): ExistingProjectDetection {
  if (existsSync(join(target, 'package.json'))) {
    return {
      label: packageJsonDeclaresWorkspaces(target) || existsSync(join(target, 'pnpm-workspace.yaml')) || existsSync(join(target, 'lerna.json')) || existsSync(join(target, 'nx.json')) ? 'Node.js monorepo' : 'Node.js project',
      marker: 'package.json',
      packageManager: detectPackageManager(target),
    };
  }
  if (existsSync(join(target, 'pyproject.toml')) || existsSync(join(target, 'setup.py')) || existsSync(join(target, 'requirements.txt'))) {
    return { label: 'Python project', marker: existsSync(join(target, 'pyproject.toml')) ? 'pyproject.toml' : existsSync(join(target, 'setup.py')) ? 'setup.py' : 'requirements.txt' };
  }
  if (existsSync(join(target, 'go.mod'))) return { label: 'Go project', marker: 'go.mod' };
  if (existsSync(join(target, 'Cargo.toml'))) return { label: 'Rust project', marker: 'Cargo.toml' };
  if (existsSync(join(target, 'pnpm-workspace.yaml')) || existsSync(join(target, 'lerna.json')) || existsSync(join(target, 'nx.json'))) {
    return { label: 'monorepo', marker: existsSync(join(target, 'pnpm-workspace.yaml')) ? 'pnpm-workspace.yaml' : existsSync(join(target, 'lerna.json')) ? 'lerna.json' : 'nx.json' };
  }
  return { label: 'existing project', marker: null };
}

function lstatIfPresent(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}

function normalizeKnownSystemAlias(path: string): string {
  const target = resolve(path);
  if (process.platform !== 'darwin') return target;

  for (const [aliasRoot, expectedReal] of [
    ['/tmp', '/private/tmp'],
    ['/var', '/private/var'],
  ] as const) {
    const alias = resolve(aliasRoot);
    if (target !== alias && !target.startsWith(`${alias}${sep}`)) continue;
    const aliasStats = lstatIfPresent(alias);
    if (!aliasStats?.isSymbolicLink()) return target;
    const realAlias = realpathSync.native(alias);
    if (realAlias !== expectedReal) return target;
    const suffix = relativePath(alias, target);
    return suffix ? join(realAlias, suffix) : realAlias;
  }
  return target;
}

function rejectSymlinkedExistingPath(path: string): void {
  let current = normalizeKnownSystemAlias(path);

  while (true) {
    const stats = lstatIfPresent(current);
    if (stats !== null && stats.isSymbolicLink()) {
      throw new Error(`Refusing to write through symlinked path: ${current}`);
    }
    const parent = dirname(current);
    if (parent === current) return;
    current = parent;
  }
}

export function assertScaffoldWriteDestination(target: string, destination: string, kind?: 'file' | 'directory'): void {
  const relative = relativePath(target, destination);
  const parts = relative.split(sep).filter(Boolean);
  let current = target;

  const rootStats = lstatIfPresent(current);
  if (rootStats?.isSymbolicLink()) {
    throw new Error('Refusing to write through symlinked path: .');
  }
  if (kind && rootStats && !rootStats.isDirectory()) {
    throw new Error('Refusing wrong-type record path: . (expected directory).');
  }

  for (const part of parts) {
    current = join(current, part);
    const stats = lstatIfPresent(current);
    const destinationRelative = current.slice(target.length + 1) || '.';
    if (stats?.isSymbolicLink()) {
      const recovery = kind ? ' Review and replace the linked path with a regular local file or directory, then rerun osc init.' : '';
      throw new Error(`Refusing to write through symlinked path: ${destinationRelative}${recovery}`);
    }
    const expected = current === destination ? kind : 'directory';
    if (kind && stats && (expected === 'file' ? !stats.isFile() : !stats.isDirectory())) {
      throw new Error(`Refusing wrong-type record path: ${destinationRelative} (expected ${expected}). Review the local path before rerunning osc init.`);
    }
  }
}

function cleanContextTemplate(project?: ExistingProjectDetection): string {
  const detected = project ? `Detected project type: ${project.label}.` : 'Keep this file short (5-15 lines): goals, hard constraints, and repo rules.';
  return `# Project Context

${detected}

## Constraints

- Keep work grounded in observed files, commits, and test results.
- Record decisions, dead ends, and the next step in this branch's shift note (\`.osc/handover.md\` or \`.osc/shifts/<branch>.md\`) before pausing or switching tools.
`;
}

function cleanHandoverTemplate(): string {
  return `# Shift Handover

## State

Ready for first shift.

## Decisions

- None.

## Dead Ends

- None.

## Verified

- None.

## Next Step

Run \`osc check -- <test-command>\` after changes and update this handover with \`osc handover\`.
`;
}

function cleanGitignoreTemplate(): string {
  return `# Ephemeral local state, check receipts, and captured session logs (never committed)
state/
`;
}

function managedInstructionBlock(): string {
  const version = packageVersion();
  return `${MANAGED_BLOCK_START}
## Open Scaffold (Shift Notes & Test Receipts)

- Start a session with \`osc handoff\` to read project context, this branch's shift note, live Git state, and local test receipts.
- Run verification through \`osc check -- <command>\` so \`osc handoff\` records the real exit code and whether anything besides the shift note changed.
- If a passing receipt reports \`unchanged\` or \`differs only at handover path\`, you can skip rerunning checks whose inputs did not change (same local checkout only; gitignored files and unwrapped runs are outside Git observation).
- Before pausing or switching tools, update this branch's shift note with \`osc handover --state "..." --decision "..." --dead-end "..." --next "..."\`.
- If \`osc\` is not installed globally, prefix commands with \`npx open-scaffold@${version}\`.
${MANAGED_BLOCK_END}`;
}

function standaloneInstructionFile(fileName: 'AGENTS.md' | 'CLAUDE.md'): string {
  return `# ${fileName === 'CLAUDE.md' ? 'Claude' : 'Agent'} Instructions\n\n${managedInstructionBlock()}\n`;
}

function countLeadingSpaces(line: string): number {
  let col = 0;
  for (const ch of line) {
    if (ch === ' ') col += 1;
    else if (ch === '\t') col += 4 - (col % 4);
    else break;
  }
  return col;
}

const THEMATIC_BREAK_RE = /^[ ]{0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;

function stripLeadingCols(line: string, cols: number): string {
  let col = 0;
  let idx = 0;
  while (idx < line.length && col < cols) {
    if (line[idx] === ' ') { col += 1; idx += 1; }
    else if (line[idx] === '\t') { col += 4 - (col % 4); idx += 1; }
    else break;
  }
  return line.slice(idx);
}

function matchOpenFence(text: string): { ch: string; len: number } | null {
  const m = text.match(/^[ ]{0,3}(`{3,}|~{3,})(.*)$/);
  if (!m) return null;
  if (m[1][0] === '`' && m[2].includes('`')) return null;
  return { ch: m[1][0], len: m[1].length };
}

function computeListMarker(line: string): { listIndent: number; rest: string; isIndentedCode: boolean } | null {
  const m = line.match(/^([ ]{0,3}(?:[-*+]|\d{1,9}[.)]))([ \t]+|$)(.*)$/);
  if (!m) return null;
  const markerCol = countLeadingSpaces(m[1].replace(/[^\t]/g, ' '));
  const ws = m[2];
  const rest = m[3];
  if (!ws || !rest.trim()) return { listIndent: markerCol + 1, rest: '', isIndentedCode: false };
  let col = markerCol;
  for (const ch of ws) col += ch === '\t' ? 4 - (col % 4) : 1;
  // CommonMark §5.2: 5+ spaces after bullet starts an indented code block; only the first space sets list indent.
  if (col - markerCol >= 5) return { listIndent: markerCol + 1, rest, isIndentedCode: true };
  return { listIndent: col, rest, isIndentedCode: false };
}

function scanStandaloneManagedMarkers(existing: string): { starts: Array<{ start: number; end: number }>; ends: Array<{ start: number; end: number }> } {
  const starts: Array<{ start: number; end: number }> = [];
  const ends: Array<{ start: number; end: number }> = [];
  let fence: { ch: string; len: number; containerListIndent: number; inBlockquote: boolean } | null = null;
  let listIndent = 0;
  let inListPara = false;
  let offset = 0;
  for (const raw of existing.match(/[^\n]*\n|[^\n]+/g) ?? []) {
    const start = offset;
    offset += raw.length;
    const line = raw.replace(/\r?\n$/, '');
    const end = start + line.length;
    const isBlank = !line.trim();
    const indent = countLeadingSpaces(line);

    // Check whether an open fence is terminated by exiting its enclosing list or blockquote container.
    if (fence) {
      let exitedContainer = false;
      if (fence.containerListIndent > 0 && !isBlank && indent < fence.containerListIndent) {
        exitedContainer = true;
        listIndent = 0;
        inListPara = false;
      } else if (fence.inBlockquote) {
        const afterList = fence.containerListIndent > 0 ? stripLeadingCols(line, fence.containerListIndent) : line;
        if (!/^[ ]{0,3}>/.test(afterList)) exitedContainer = true;
      }
      if (exitedContainer) {
        fence = null;
      } else {
        let inner = fence.containerListIndent > 0 ? stripLeadingCols(line, fence.containerListIndent) : line;
        if (fence.inBlockquote) inner = inner.replace(/^[ ]{0,3}>[ ]?/, '');
        // CommonMark closing fence allows ONLY 0-3 spaces within its containing block.
        const close = inner.match(/^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/);
        if (close && close[1][0] === fence.ch && close[1].length >= fence.len) fence = null;
        continue;
      }
    }

    if (isBlank) { inListPara = false; continue; }

    if (listIndent > 0) {
      if (indent >= listIndent) {
        const inner = stripLeadingCols(line, listIndent);
        const innerBq = inner.match(/^[ ]{0,3}>[ ]?(.*)$/);
        if (innerBq) {
          inListPara = false;
          const bqFence = matchOpenFence(innerBq[1]);
          if (bqFence) fence = { ...bqFence, containerListIndent: listIndent, inBlockquote: true };
          continue;
        }
        if (THEMATIC_BREAK_RE.test(inner)) { inListPara = false; continue; }
        const nestedList = computeListMarker(inner);
        if (nestedList) {
          const rest = nestedList.rest;
          const inlineBq = !nestedList.isIndentedCode ? rest.match(/^[ ]{0,3}>[ ]?(.*)$/) : null;
          if (inlineBq) {
            inListPara = false;
            const bqFence = matchOpenFence(inlineBq[1]);
            if (bqFence) fence = { ...bqFence, containerListIndent: listIndent, inBlockquote: true };
            continue;
          }
          const inlineFence = !nestedList.isIndentedCode ? matchOpenFence(rest) : null;
          if (inlineFence) {
            inListPara = false;
            fence = { ...inlineFence, containerListIndent: listIndent, inBlockquote: false };
            continue;
          }
          inListPara = !nestedList.isIndentedCode && Boolean(rest.trim()) && !/^[ ]{0,3}#{1,6}(?:[ \t]|$)/.test(rest) && !THEMATIC_BREAK_RE.test(rest);
          continue;
        }
        const innerFence = matchOpenFence(inner);
        if (innerFence) {
          inListPara = false;
          fence = { ...innerFence, containerListIndent: listIndent, inBlockquote: false };
          continue;
        }
        inListPara = !/^[ ]{0,3}#{1,6}(?:[ \t]|$)/.test(inner);
        continue;
      }
      // Line dedented below listIndent: keep list alive only for non-interrupting lazy paragraph continuations.
      // CommonMark HTML comment blocks (`<!--`) interrupt paragraphs and terminate list items at top level.
      const interrupts =
        THEMATIC_BREAK_RE.test(line) ||
        /^[ ]{0,3}(?:<!--|#{1,6}(?:[ \t]|$)|>|`{3,}|~{3,}|(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$))/.test(line);
      if (inListPara && !interrupts) continue;
      listIndent = 0;
      inListPara = false;
    }

    if (THEMATIC_BREAK_RE.test(line)) continue;

    const bq = line.match(/^[ ]{0,3}>[ ]?(.*)$/);
    if (bq) {
      const bqFence = matchOpenFence(bq[1]);
      if (bqFence) fence = { ...bqFence, containerListIndent: 0, inBlockquote: true };
      continue;
    }

    const listMatch = computeListMarker(line);
    if (listMatch) {
      listIndent = listMatch.listIndent;
      const rest = listMatch.rest;
      const inlineBq = !listMatch.isIndentedCode ? rest.match(/^[ ]{0,3}>[ ]?(.*)$/) : null;
      if (inlineBq) {
        inListPara = false;
        const bqFence = matchOpenFence(inlineBq[1]);
        if (bqFence) fence = { ...bqFence, containerListIndent: listIndent, inBlockquote: true };
        continue;
      }
      const inlineFence = !listMatch.isIndentedCode ? matchOpenFence(rest) : null;
      if (inlineFence) {
        inListPara = false;
        fence = { ...inlineFence, containerListIndent: listIndent, inBlockquote: false };
        continue;
      }
      inListPara = !listMatch.isIndentedCode && Boolean(rest.trim()) && !/^[ ]{0,3}#{1,6}(?:[ \t]|$)/.test(rest) && !THEMATIC_BREAK_RE.test(rest);
      continue;
    }

    const open = matchOpenFence(line);
    if (open) {
      fence = { ...open, containerListIndent: 0, inBlockquote: false };
      continue;
    }
    // Only recognize top-level standalone marker comment lines (0-3 leading spaces), never inside code or lists.
    if (/^[ ]{0,3}<!-- open-scaffold:start -->[ \t]*$/.test(line)) starts.push({ start, end });
    else if (/^[ ]{0,3}<!-- open-scaffold:end -->[ \t]*$/.test(line)) ends.push({ start, end });
  }
  return { starts, ends };
}

function inspectManagedMarkers(existing: string, fileName: string): { status: 'none' } | { status: 'valid'; startIdx: number; endIdx: number } {
  const { starts, ends } = scanStandaloneManagedMarkers(existing);
  if (starts.length === 0 && ends.length === 0) return { status: 'none' };
  if (starts.length === 1 && ends.length === 1 && ends[0].start > starts[0].start) {
    return { status: 'valid', startIdx: starts[0].start, endIdx: ends[0].end };
  }
  throw new Error(
    `Refusing to modify ${fileName}: malformed or ambiguous Open Scaffold markers (${starts.length} start, ${ends.length} end). Repair or remove stray ${MANAGED_BLOCK_START} / ${MANAGED_BLOCK_END} markers before rerunning osc init.`,
  );
}

function upsertManagedBlock(existing: string, fileName: string): { content: string; action: 'append-block' | 'update-block' } {
  const block = managedInstructionBlock();
  const markers = inspectManagedMarkers(existing, fileName);
  if (markers.status === 'valid') {
    const before = existing.slice(0, markers.startIdx);
    const after = existing.slice(markers.endIdx);
    return { content: `${before}${block}${after}`, action: 'update-block' };
  }
  const sepPrefix = existing.endsWith('\n\n') ? '' : existing.endsWith('\n') ? '\n' : '\n\n';
  return { content: `${existing}${sepPrefix}${block}\n`, action: 'append-block' };
}

function resolveCleanSkillPath(target: string, skill: CleanSkillChoice, skillDir?: string): string | null {
  if (skill === 'none') return null;
  if (skillDir) return join(resolve(skillDir), 'open-scaffold', 'SKILL.md');
  if (skill === 'user') return join(homedir(), '.agents', 'skills', 'open-scaffold', 'SKILL.md');
  return join(target, '.agents', 'skills', 'open-scaffold', 'SKILL.md');
}

function cleanSkillContent(): string {
  const bundled = join(packageRoot(), 'SKILL.md');
  if (existsSync(bundled)) return readFileSync(bundled, 'utf8');
  return `# Open Scaffold Skill\n\n${managedInstructionBlock()}\n`;
}

export function previewCleanInit(options: CleanInitOptions): CleanInitResult {
  const target = normalizeKnownSystemAlias(options.target);
  const instructions = options.instructions ?? 'none';
  const skill = options.skill ?? 'none';
  const actions: CleanInitAction[] = [];

  for (const rel of ['.osc/.gitignore', '.osc/context.md', '.osc/handover.md'] as const) {
    const full = join(target, rel);
    assertScaffoldWriteDestination(target, full, 'file');
    actions.push({
      path: rel,
      action: existsSync(full) ? 'keep-existing' : 'create',
      note: existsSync(full) ? 'already exists (preserved)' : 'clean .osc/ notebook file',
    });
  }

  if (instructions !== 'none') {
    const fileName = instructions === 'claude' ? 'CLAUDE.md' : 'AGENTS.md';
    const full = join(target, fileName);
    assertScaffoldWriteDestination(target, full, 'file');
    if (!existsSync(full)) {
      actions.push({ path: fileName, action: 'create', note: 'agent instructions file' });
    } else {
      const text = readFileSync(full, 'utf8');
      const hasBlock = inspectManagedMarkers(text, fileName).status === 'valid';
      actions.push({
        path: fileName,
        action: hasBlock ? 'update-block' : 'append-block',
        note: hasBlock ? 'refresh Open Scaffold block (user rules preserved)' : 'append Open Scaffold block at bottom (user rules preserved)',
      });
    }
  }

  const skillPath = resolveCleanSkillPath(target, skill, options.skillDir);
  if (skillPath) {
    const normalizedSkillPath = normalizeKnownSystemAlias(skillPath);
    if (skill === 'repo' && !options.skillDir) {
      assertScaffoldWriteDestination(target, normalizedSkillPath, 'file');
    } else {
      rejectSymlinkedExistingPath(normalizedSkillPath);
    }
    const displayPath = skill === 'repo' && !options.skillDir ? '.agents/skills/open-scaffold/SKILL.md' : normalizedSkillPath;
    const exists = existsSync(normalizedSkillPath);
    actions.push({
      path: displayPath,
      action: exists ? 'overwrite' : 'create',
      note: exists ? 'replace Open Scaffold agent skill' : 'Open Scaffold agent skill',
    });
  }

  const lines = [
    `${options.dryRun ? 'Dry-run: ' : ''}Open Scaffold init in ${target}`,
    ...actions.map((item) => `  [${item.action}] ${item.path} — ${item.note}`),
  ];
  return { target, instructions, skill, dryRun: Boolean(options.dryRun), actions, summary: lines.join('\n') };
}

export function initializeCleanScaffold(options: CleanInitOptions): CleanInitResult {
  const preview = previewCleanInit(options);
  if (options.dryRun) return preview;

  const { target, instructions, skill } = preview;
  const project = detectExistingProject(target);
  rejectSymlinkedExistingPath(target);
  mkdirSync(target, { recursive: true });

  const oscFiles: Array<[string, string]> = [
    ['.osc/.gitignore', cleanGitignoreTemplate()],
    ['.osc/context.md', cleanContextTemplate(project)],
    ['.osc/handover.md', cleanHandoverTemplate()],
  ];

  for (const [rel, content] of oscFiles) {
    const dest = join(target, rel);
    assertScaffoldWriteDestination(target, dest, 'file');
    if (!existsSync(dest)) {
      mkdirSync(dirname(dest), { recursive: true });
      assertScaffoldWriteDestination(target, dest, 'file');
      writeFileNoFollow(dest, content, 'scaffold file', rel);
      assertScaffoldWriteDestination(target, dest, 'file');
    }
  }

  if (instructions !== 'none') {
    const fileName = instructions === 'claude' ? 'CLAUDE.md' : 'AGENTS.md';
    const dest = join(target, fileName);
    assertScaffoldWriteDestination(target, dest, 'file');
    const content = !existsSync(dest)
      ? standaloneInstructionFile(fileName)
      : upsertManagedBlock(readFileSync(dest, 'utf8'), fileName).content;
    writeFileNoFollow(dest, content, 'instruction file', fileName);
    assertScaffoldWriteDestination(target, dest, 'file');
  }

  const skillPath = resolveCleanSkillPath(target, skill, options.skillDir);
  if (skillPath) {
    const normalizedSkillPath = normalizeKnownSystemAlias(skillPath);
    const verifySkillPath = () => {
      if (skill === 'repo' && !options.skillDir) assertScaffoldWriteDestination(target, normalizedSkillPath, 'file');
      else rejectSymlinkedExistingPath(normalizedSkillPath);
    };
    verifySkillPath();
    mkdirSync(dirname(normalizedSkillPath), { recursive: true });
    verifySkillPath();
    writeFileNoFollow(normalizedSkillPath, cleanSkillContent(), 'skill file', normalizedSkillPath);
    verifySkillPath();
  }

  return {
    ...preview,
    summary: [
      `Initialized Open Scaffold in ${target}`,
      ...preview.actions.map((item) => `  [${item.action}] ${item.path} — ${item.note}`),
      'Next: run `osc handoff` to inspect your workspace, `osc check -- <cmd>` to record test receipts, or `osc handover` to leave a shift note.',
    ].join('\n'),
  };
}

export async function askInteractiveCleanInit(target: string): Promise<{ instructions: CleanInstructionChoice; skill: CleanSkillChoice }> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    process.stdout.write(`Open Scaffold setup for ${resolve(target)} (creates only 3 files inside .osc/)\n\n`);
    const instAnswer = (await rl.question('1. Which AI instruction file does your team use? [1] AGENTS.md  [2] CLAUDE.md  [3] Neither (default: 1): ')).trim().toLowerCase();
    const instructions: CleanInstructionChoice =
      instAnswer === '2' || instAnswer === 'claude' ? 'claude'
        : instAnswer === '3' || instAnswer === 'none' || instAnswer === 'neither' ? 'none'
          : 'agents';
    const skillAnswer = (await rl.question('2. Install the Open Scaffold skill (SKILL.md)? [1] Per-user (~/.agents/skills)  [2] This repo (.agents/skills)  [3] Skip (default: 3): ')).trim().toLowerCase();
    const skill: CleanSkillChoice =
      skillAnswer === '1' || skillAnswer === 'user' ? 'user'
        : skillAnswer === '2' || skillAnswer === 'repo' ? 'repo'
          : 'none';
    return { instructions, skill };
  } finally {
    rl.close();
  }
}
