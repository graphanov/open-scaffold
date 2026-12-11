#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import {
  CAPTURE_FORMATS,
  CaptureUsageError,
  captureRecord,
  defaultOutPath,
  isCaptureFormat,
  renderAmbientTrustReport,
  sanitizeReportString,
  verifyAmbientRecordText,
  writeCaptureRecord,
  type CaptureFormat,
} from './capture.js';
import {
  CAPTURE_SETUP_TARGETS,
  isCaptureSetupTarget,
  renderCaptureSetupText,
  runCaptureSetup,
  type CaptureSetupTarget,
} from './capture-setup.js';
import {
  askInteractiveCleanInit,
  CLEAN_INSTRUCTION_CHOICES,
  CLEAN_SKILL_CHOICES,
  initializeCleanScaffold,
  type CleanInstructionChoice,
  type CleanSkillChoice,
} from './init.js';
import { runMcpCommand } from './mcp-server.js';
import { scanPublicFilesForSecrets } from './redaction.js';
import { compileResume, getWorkspaceStatus, MAX_RESUME_MAX_CHARS, MIN_RESUME_MAX_CHARS } from './resume.js';
import {
  findScaffoldRoot,
  readShiftHandover,
  renderShiftHandoverMarkdown,
  runObservedCheck,
  writeShiftHandover,
} from './shift.js';
import { packageVersion } from './version.js';

function helpText(): string {
  return `osc — Open Scaffold CLI (${packageVersion()})

Honest shift notes and verified test receipts for developers who code with AI.

Setup:
  osc init [--target <dir>] [--instructions agents|claude|none] [--skill user|repo|none] [--dry-run] [--non-interactive]

Everyday workflow:
  osc handoff [--json] [--ambient-session <id>] [--max-chars <n>]
  osc handover [--state <text>] [--decision <text>]... [--dead-end <text>]... [--verified <text>]... [--next <text>] [--branch <name>] [--reset] [--archive] [--json]
  osc note     [alias of osc handover]
  osc check [--json] -- <command> [args...]    run a local check and save a dual-fingerprint receipt
  osc status [--json]                          show .osc/ notebook, branch note, Git, and check freshness
  osc resume   [alias of osc handoff]

Optional audit & locked-down bridge:
  osc capture --from <claude-code|codex|jsonl-generic> --transcript <path> [--out <path>] [--detect] [--session-id <id>] [--repo <root>] [--json] [--hook-safe]
  osc capture verify <record> [--json]
  osc capture setup <claude-code|codex|all> [--write] [--dry-run] [--json]
  osc mcp serve [--repo <path>] [--validate]   3-tool read-only bridge for locked-down / no-shell AI hosts
  osc scan                                     scan staged and non-ignored text files for leaked tokens or local paths

Legacy note:
  Formal plans, amendments, evidence chains, and legacy commands (plan, amend, close, evidence, verify, trace, compare, evolve, cockpit, bench, first-run) were retired in v0.40.0.
  If you still need them, pin open-scaffold@0.37.0 (e.g. npx open-scaffold@0.37.0 <command>).
`;
}

function die(message: string, code = 2): never {
  console.error(message);
  process.exit(code);
}

function isHelpArg(arg: string | undefined): boolean {
  return arg === '-h' || arg === '--help' || arg === 'help';
}

function isHelp(args: string[]): boolean {
  return isHelpArg(args[0]);
}

function value(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  if (i >= 0) return args[i + 1];
  const prefix = `${flag}=`;
  return args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

function values(args: string[], flag: string): string[] {
  const out: string[] = [];
  const prefix = `${flag}=`;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === flag && args[i + 1] !== undefined) out.push(args[++i]);
    else if (arg.startsWith(prefix)) out.push(arg.slice(prefix.length));
  }
  return out;
}

function has(args: string[], flag: string): boolean {
  return args.includes(flag);
}

function choice<T extends readonly string[]>(raw: string, allowed: T, label: string): T[number] {
  if ((allowed as readonly string[]).includes(raw)) return raw as T[number];
  die(`Invalid value for ${label}: ${raw}. Expected one of: ${allowed.join(', ')}`);
}

function positional(args: string[], valueFlags: string[]): string[] {
  const skip = new Set(valueFlags);
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (skip.has(arg)) {
      i += 1;
      continue;
    }
    if (arg.startsWith('--')) continue;
    out.push(arg);
  }
  return out;
}

function validateOptions(args: string[], valueFlags: string[], booleanFlags: string[], context: string, usageText?: string): void {
  const valueSet = new Set(valueFlags);
  const booleanSet = new Set(booleanFlags);
  const fail = (message: string): never => die(usageText ? `${message}\n${usageText}` : message, 2);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('--')) continue;
    const [flag, inlineValue] = arg.split('=', 2);
    if (valueSet.has(flag)) {
      if (arg.includes('=')) {
        if (!inlineValue) fail(`Missing value for ${flag}`);
        continue;
      }
      const next = args[i + 1];
      if (!next || next.startsWith('--')) fail(`Missing value for ${flag}`);
      i += 1;
      continue;
    }
    if (booleanSet.has(flag) && !arg.includes('=')) continue;
    fail(`Unknown option for ${context}: ${flag}`);
  }
}

function relativeToCwd(path: string): string {
  const rel = relative(process.cwd(), path);
  return rel && !rel.startsWith('..') ? rel : path;
}

function retired(command: string): never {
  die(
    `osc ${command} was retired in v0.40.0. If you still need it, pin open-scaffold@0.37.0 (for example: npx open-scaffold@0.37.0 ${command}). See docs/STABILITY.md.`,
    2,
  );
}

async function initCommand(args: string[]): Promise<void> {
  const initUsage =
    'Usage: osc init [--target <dir>] [--instructions agents|claude|none] [--skill user|repo|none] [--skill-dir <dir>] [--dry-run] [--non-interactive]';
  if (isHelp(args)) {
    console.log(initUsage);
    return;
  }
  const legacyFlag = args.find((arg) =>
    ['--tier', '--min', '--standard', '--max', '--from-existing', '--force'].includes(arg.split('=', 1)[0]),
  );
  if (legacyFlag) {
    die(
      `Legacy tier option (${legacyFlag}) was retired in v0.40.0. Use clean \`osc init\` (3 files in .osc/), or pin open-scaffold@0.37.0 if you need legacy tiers.`,
      2,
    );
  }
  validateOptions(
    args,
    ['--target', '--instructions', '--skill', '--skill-dir'],
    ['--dry-run', '--non-interactive', '--yes'],
    'init',
    initUsage,
  );
  const instructionsArg = value(args, '--instructions');
  const skillArg = value(args, '--skill');
  const skillDir = value(args, '--skill-dir');
  const target = value(args, '--target') ?? process.cwd();
  const nonInteractive = has(args, '--non-interactive') || has(args, '--yes') || !process.stdin.isTTY || !process.stdout.isTTY;
  let instructions: CleanInstructionChoice = instructionsArg ? choice(instructionsArg, CLEAN_INSTRUCTION_CHOICES, '--instructions') : 'none';
  let skill: CleanSkillChoice = skillArg ? choice(skillArg, CLEAN_SKILL_CHOICES, '--skill') : 'none';
  if (!nonInteractive && !instructionsArg && !skillArg) {
    const answers = await askInteractiveCleanInit(target);
    instructions = answers.instructions;
    skill = answers.skill;
  }
  const result = initializeCleanScaffold({ target, instructions, skill, skillDir, dryRun: has(args, '--dry-run') });
  console.log(result.summary);
}

function handoverCommand(args: string[], alias: 'handover' | 'note' = 'handover'): void {
  const usageText = `Usage: osc ${alias} [--state <text>] [--decision <text>]... [--dead-end <text>]... [--verified <text>]... [--next <text>] [--branch <name>] [--reset] [--archive] [--json]`;
  if (isHelp(args)) {
    console.log(usageText);
    return;
  }
  const valueFlags = ['--state', '--decision', '--dead-end', '--verified', '--next', '--branch'];
  const boolFlags = ['--reset', '--archive', '--json'];
  validateOptions(args, valueFlags, boolFlags, alias, usageText);
  const state = value(args, '--state');
  const decisions = values(args, '--decision');
  const deadEnds = values(args, '--dead-end');
  const verified = values(args, '--verified');
  const nextStep = value(args, '--next');
  const branch = value(args, '--branch');
  const reset = has(args, '--reset');
  const archive = has(args, '--archive');
  const wantsJson = has(args, '--json');
  const hasWrites = state !== undefined || decisions.length > 0 || deadEnds.length > 0 || verified.length > 0 || nextStep !== undefined || reset || archive;
  const root = findScaffoldRoot(process.cwd()) ?? process.cwd();
  if (!hasWrites) {
    const current = readShiftHandover(root, branch);
    if (wantsJson) console.log(JSON.stringify(current, null, 2));
    else if (current.present) console.log(renderShiftHandoverMarkdown(current.branch, current.sections).trimEnd());
    else console.log(`No shift handover recorded yet (would write ${current.path}).\nRun: osc ${alias} --state "<current state>" --next "<next step>"`);
    return;
  }
  const written = writeShiftHandover(root, { state, decisions, deadEnds, verified, nextStep, branch, reset, archive });
  if (wantsJson) {
    console.log(JSON.stringify(written, null, 2));
    return;
  }
  console.log(`Updated shift handover: ${written.relativePath}${written.branch ? ` (branch: ${written.branch})` : ''}`);
  if (written.archivedPath) console.log(`Archived previous handover: ${written.archivedPath}`);
}

function checkCommand(args: string[]): void {
  const usageText = 'Usage: osc check [--json] -- <command> [args...]';
  if (args.length === 0 || isHelpArg(args[0])) {
    console.log(usageText);
    return;
  }
  const sepIndex = args.indexOf('--');
  const flagArgs = sepIndex >= 0 ? args.slice(0, sepIndex) : args.filter((arg) => arg === '--json');
  const cmdArgs = sepIndex >= 0 ? args.slice(sepIndex + 1) : args.filter((arg) => arg !== '--json');
  for (const flag of flagArgs) {
    if (flag !== '--json') die(`Unknown option for check: ${flag}\n${usageText}`, 2);
  }
  if (!cmdArgs.length) die(usageText, 2);
  const wantsJson = flagArgs.includes('--json');
  const callerCwd = process.cwd();
  const root = findScaffoldRoot(callerCwd) ?? callerCwd;
  const { receipt, receiptPath, stdout, stderr } = runObservedCheck(root, cmdArgs, { cwd: callerCwd });
  if (wantsJson) {
    console.log(JSON.stringify({ receipt, receipt_path: receiptPath }, null, 2));
  } else {
    if (stdout) process.stdout.write(stdout);
    if (stderr) process.stderr.write(stderr);
    const cwdSuffix = receipt.cwd && receipt.cwd !== '.' ? ` in ${receipt.cwd}` : '';
    console.error(`[osc check ${receipt.status.toUpperCase()}] ${receipt.command}${cwdSuffix} (${receipt.duration_ms}ms @ ${receipt.head_short ?? 'local'}) -> ${receiptPath}`);
  }
  process.exitCode = receipt.exit_code;
}

function statusCommand(args: string[]): void {
  if (isHelp(args)) {
    console.log('Usage: osc status [--json]');
    return;
  }
  if (has(args, '--dashboard')) retired('status --dashboard');
  const unknown = args.find((arg) => arg !== '--json');
  if (unknown) die(`Unknown option for status: ${unknown}`, 2);
  const root = findScaffoldRoot(process.cwd()) ?? process.cwd();
  const status = getWorkspaceStatus(root);
  if (has(args, '--json')) {
    console.log(JSON.stringify(status, null, 2));
    return;
  }
  const dirtyLabel =
    status.observed_git.status_ok === false || status.observed_git.dirty_count === null
      ? 'status unknown'
      : `${status.observed_git.dirty_count} dirty`;
  const gitLine = status.observed_git.is_git_repo
    ? `${status.observed_git.branch ?? 'detached'} @ ${status.observed_git.head_short ?? 'no-commits'} (${dirtyLabel})`
    : 'not a Git repo';
  const shiftLine = status.shift_handover.present
    ? `${status.shift_handover.path} (${status.shift_handover.has_next_step ? 'has Next Step' : 'no Next Step'})`
    : `none yet (would write ${status.shift_handover.path})`;
  const damagedSuffix = status.checks.damaged_skipped ? `; ${status.checks.damaged_skipped} damaged skipped` : '';
  const trackedSuffix = status.checks.tracked_skipped ? `; ${status.checks.tracked_skipped} tracked ignored` : '';
  const checksLine =
    status.checks.total === 0
      ? `none recorded on this branch${damagedSuffix}${trackedSuffix}`
      : `${status.checks.total} total (${status.checks.passing} pass, ${status.checks.failing} fail; ${status.checks.unchanged} unchanged, ${status.checks.handover_only_changed} handover-only, ${status.checks.changed} changed${damagedSuffix}${trackedSuffix})`;
  console.log(
    [
      `Notebook: ${status.initialized ? 'initialized (.osc/)' : 'not initialized (run `osc init`)'}`,
      `Context: ${status.context.present ? status.context.path : 'missing'}`,
      `Shift note: ${shiftLine}`,
      `Git: ${gitLine}`,
      `Checks: ${checksLine}`,
      `Captured sessions: ${status.ambient_captures.count}`,
    ].join('\n'),
  );
}

function resumeCommand(args: string[], commandName = 'handoff'): void {
  if (isHelpArg(args[0])) {
    const aliasLine =
      commandName === 'handoff'
        ? '\n\n`osc resume` is an alias for the same read-only packet.'
        : '\n\n`osc handoff` is the primary name for the same read-only packet.';
    console.log(
      `Usage: osc ${commandName} [--json] [--ambient-session <id>] [--max-chars <n>]\n\nCompiles a read-only handoff packet from .osc/context.md, this branch's shift note, live Git state, local check receipts (with honest rerun guidance), and optional passive capture summaries.${aliasLine}`,
    );
    return;
  }
  if (args.some((arg) => arg === '--plan' || arg.startsWith('--plan='))) {
    die('The --plan option (Gear 2 formal plans) was retired in v0.40.0. Pin open-scaffold@0.37.0 if you still need formal plans.', 2);
  }
  validateOptions(args, ['--ambient-session', '--max-chars'], ['--json'], commandName);
  const extra = positional(args, ['--ambient-session', '--max-chars']);
  if (extra.length) die(`Unknown argument for ${commandName}: ${extra[0]}`, 2);
  const maxCharsRaw = value(args, '--max-chars');
  let maxChars: number | undefined;
  if (maxCharsRaw !== undefined) {
    maxChars = Number(maxCharsRaw);
    if (!Number.isInteger(maxChars) || maxChars < MIN_RESUME_MAX_CHARS || maxChars > MAX_RESUME_MAX_CHARS) {
      die(`--max-chars must be an integer between ${MIN_RESUME_MAX_CHARS} and ${MAX_RESUME_MAX_CHARS}`, 2);
    }
  }
  try {
    const callerCwd = process.cwd();
    const root = findScaffoldRoot(callerCwd) ?? callerCwd;
    const commandPrefix =
      ['run', 'run-script'].includes(process.env.npm_command ?? '') && process.env.npm_lifecycle_event === 'osc'
        ? 'npm run osc --'
        : undefined;
    const result = compileResume(root, {
      ambientSession: value(args, '--ambient-session'),
      maxChars,
      commandPrefix,
      callerCwd,
    });
    if (has(args, '--json')) console.log(JSON.stringify(result.summary, null, 2));
    else process.stdout.write(result.packet);
  } catch (error) {
    if (error instanceof Error) die(error.message, 2);
    throw error;
  }
}

function scanCommand(args: string[]): void {
  if (isHelpArg(args[0])) {
    console.log('Usage: osc scan\n\nScan staged and non-ignored text files for accidental API tokens, webhooks, or personal local paths before committing.');
    return;
  }
  validateOptions(args, [], [], 'scan');
  const extra = positional(args, []);
  if (extra.length) die(`Unknown argument for scan: ${extra[0]}`, 2);
  const findings = scanPublicFilesForSecrets(process.cwd());
  if (findings.length === 0) {
    console.log('PASS scan: no obvious token/webhook strings or personal local paths found.');
    return;
  }
  console.log(`FAIL scan: ${findings.length} potential secret(s) found.`);
  for (const finding of findings) {
    const scope = finding.source ? ` [${finding.source}]` : '';
    console.log(`- ${finding.path}:${finding.line}${scope}: ${finding.detail}`);
  }
  process.exit(1);
}

function captureHelp(): string {
  return [
    `Usage: osc capture --from <${CAPTURE_FORMATS.join('|')}> --transcript <path> [--out <path>] [--detect] [--session-id <id>] [--repo <root>] [--json] [--hook-safe]`,
    '       osc capture verify <record> [--json]',
    `       osc capture setup <${CAPTURE_SETUP_TARGETS.join('|')}> [--write] [--dry-run] [--json] [--claude-settings <path>] [--codex-config <path>]`,
    '',
    'Passively extract a session-history receipt (osc.ambient-work-record.v1) for offline audit review:',
    'UTC start/end timestamps, turn counts, token usage, tool-call census, files touched, and a redacted final-message digest.',
    '',
    'Scope: answers operational history questions (even after an interrupted session). Does not capture design rationale or approve work.',
    '',
    '  setup claude-code   plan/install .claude/settings.local.json SessionEnd hook',
    '  setup codex         plan/install ${CODEX_HOME:-$HOME/.codex}/config.toml notify hook',
    '  setup all           plan/install both runtimes; --write is all-or-nothing',
    '',
    '  --from <format>     transcript format: claude-code | codex | jsonl-generic',
    '  --transcript <path> path to the session JSONL to read',
    '  --detect            sniff the format from the first parseable lines (exit 2 on ambiguity)',
    '  --out <path>        record output path (default: .osc/state/ambient/<session-id>.json in an .osc repo)',
    '  --hook-safe         never exit non-zero on bad/missing input (for SessionEnd-style hook wrappers)',
    '  --json              emit JSON output',
    '  --write             install setup changes; default setup mode is dry-run',
  ].join('\n');
}

function captureVerifyHelp(): string {
  return [
    'Usage: osc capture verify <record> [--json]',
    '',
    'Validate an osc.ambient-work-record.v1 file and print a sanitized audit summary without raw transcript content.',
    'Malformed JSON, wrong schema, missing runtime, or malformed observed containers exit 2.',
  ].join('\n');
}

function validateCaptureSetupOptions(args: string[]): string | null {
  const valueFlags = new Set(['--claude-settings', '--codex-config']);
  const booleanFlags = new Set(['--write', '--dry-run', '--json']);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('--')) return `Unexpected argument for capture setup: ${arg}`;
    const [flag, inlineValue] = arg.split('=', 2);
    if (valueFlags.has(flag)) {
      if (arg.includes('=')) {
        if (!inlineValue) return `Missing value for ${flag}`;
      } else {
        const next = args[i + 1];
        if (!next || next.startsWith('--')) return `Missing value for ${flag}`;
        i += 1;
      }
      continue;
    }
    if (booleanFlags.has(flag) && !arg.includes('=')) continue;
    return `Unknown option for capture setup: ${flag}`;
  }
  if (has(args, '--write') && has(args, '--dry-run')) return 'Use either --write or --dry-run, not both.';
  return null;
}

function captureSetupCommand(args: string[]): void {
  if (isHelpArg(args[0])) {
    console.log(captureHelp());
    return;
  }
  const targetRaw = args[0] ?? die(captureHelp(), 2);
  if (!isCaptureSetupTarget(targetRaw)) {
    die(`Invalid capture setup target: ${targetRaw}. Expected one of: ${CAPTURE_SETUP_TARGETS.join(', ')}`, 2);
  }
  const optionArgs = args.slice(1);
  const optionError = validateCaptureSetupOptions(optionArgs);
  if (optionError) die(optionError, 2);
  const write = has(optionArgs, '--write');
  const repoRoot = findScaffoldRoot(process.cwd()) ?? process.cwd();
  try {
    const results = runCaptureSetup(targetRaw as CaptureSetupTarget, {
      write,
      repoRoot,
      claudeSettingsPath: value(optionArgs, '--claude-settings'),
      codexConfigPath: value(optionArgs, '--codex-config'),
    });
    const mode = write ? 'write' : 'dry-run';
    const blocked = results.some((result) => result.status === 'blocked');
    if (has(optionArgs, '--json')) console.log(JSON.stringify({ mode, results }, null, 2));
    else console.log(renderCaptureSetupText(results, mode));
    if (blocked) process.exitCode = 2;
  } catch (error) {
    die(error instanceof Error ? error.message : String(error), 2);
  }
}

function validateCaptureOptions(args: string[]): string | null {
  const valueFlags = new Set(['--from', '--transcript', '--out', '--output', '--session-id', '--repo']);
  const booleanFlags = new Set(['--detect', '--json', '--hook-safe']);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('--')) continue;
    const [flag, inlineValue] = arg.split('=', 2);
    if (valueFlags.has(flag)) {
      if (arg.includes('=')) {
        if (!inlineValue) return `Missing value for ${flag}`;
      } else {
        const next = args[i + 1];
        if (!next || next.startsWith('--')) return `Missing value for ${flag}`;
        i += 1;
      }
      continue;
    }
    if (booleanFlags.has(flag) && !arg.includes('=')) continue;
    return `Unknown option for capture: ${flag}`;
  }
  return null;
}

function captureCommand(args: string[]): void {
  if (isHelpArg(args[0])) {
    console.log(captureHelp());
    return;
  }
  if (args[0] === 'verify') {
    captureVerifyCommand(args.slice(1));
    return;
  }
  if (args[0] === 'setup') {
    captureSetupCommand(args.slice(1));
    return;
  }
  const hookSafe = has(args, '--hook-safe');
  const fail = (message: string): void => {
    if (hookSafe) return;
    die(message, 2);
  };
  const optionError = validateCaptureOptions(args);
  if (optionError) {
    fail(optionError);
    return;
  }
  const fromRaw = value(args, '--from');
  let format: CaptureFormat | undefined;
  if (fromRaw !== undefined) {
    if (!isCaptureFormat(fromRaw)) {
      fail(`Invalid --from value: ${fromRaw}. Expected one of: ${CAPTURE_FORMATS.join(', ')}`);
      return;
    }
    format = fromRaw;
  }
  const detect = has(args, '--detect');
  if (!format && !detect) {
    fail('Specify --from <claude-code|codex|jsonl-generic> or pass --detect.');
    return;
  }
  const transcriptPath = value(args, '--transcript');
  if (!transcriptPath) {
    fail('Missing --transcript <path>.');
    return;
  }
  const repoRoot = value(args, '--repo') ?? findScaffoldRoot(process.cwd()) ?? process.cwd();
  try {
    const result = captureRecord({ transcriptPath, format, detect, sessionId: value(args, '--session-id') });
    const runId = String(result.record.runId);
    const explicitOut = value(args, '--out') ?? value(args, '--output');
    const outPath = explicitOut ?? defaultOutPath(repoRoot, runId);
    const writtenPath = writeCaptureRecord(repoRoot, outPath, result.record, explicitOut !== undefined, [transcriptPath]);
    if (has(args, '--json')) {
      console.log(JSON.stringify({ path: relativeToCwd(writtenPath), format: result.format, detected: result.detected, record: result.record }, null, 2));
    } else {
      const observed = result.record.observed as { assistant_turns?: number };
      const runtime = result.record.runtime as { tokenTotal?: number | null };
      const tokenTotal = typeof runtime.tokenTotal === 'number' ? String(runtime.tokenTotal) : 'unknown';
      console.log(`Wrote ambient record (${result.format}${result.detected ? ', detected' : ''}): ${relativeToCwd(writtenPath)}`);
      console.log(`runId=${runId} turns=${observed.assistant_turns ?? 0} tokenTotal=${tokenTotal} schema=${result.record.schema}`);
    }
  } catch (error) {
    if (error instanceof CaptureUsageError) {
      fail(error.message);
      return;
    }
    fail(error instanceof Error ? error.message : String(error));
  }
}

function captureVerifyCommand(args: string[]): void {
  if (isHelpArg(args[0])) {
    console.log(captureVerifyHelp());
    return;
  }
  validateOptions(args, [], ['--json'], 'capture verify');
  const positions = positional(args, []);
  if (positions.length === 0) die('Missing required argument: record', 2);
  if (positions.length > 1) die(`Unexpected argument for capture verify: ${sanitizeReportString(positions[1])}`, 2);
  const recordPath = positions[0];
  const label = sanitizeReportString(recordPath);
  try {
    const resolved = resolve(recordPath);
    if (!existsSync(resolved)) die(`Ambient record not found: ${label}`, 2);
    const raw = readFileSync(resolved, 'utf8');
    const report = verifyAmbientRecordText(raw, label);
    if (has(args, '--json')) console.log(JSON.stringify(report, null, 2));
    else console.log(renderAmbientTrustReport(report));
  } catch (error) {
    if (error instanceof CaptureUsageError) die(error.message, 2);
    const reason = error instanceof Error ? error.message : String(error);
    die(`Could not verify ambient record ${label}: ${sanitizeReportString(reason, 260)}`, 2);
  }
}

const RETIRED_COMMANDS = new Set([
  'plan',
  'amend',
  'close',
  'evidence',
  'verify',
  'first-run',
  'trace',
  'compare',
  'pr',
  'pr-summary',
  'schemas',
  'run',
  'delegate',
  'start',
  'runtimes',
  'review',
  'analyze',
  'gate',
  'evolve',
  'cockpit',
  'bench',
  'prove',
  'feedback',
  'audit',
  'eval',
  'task',
  'metrics',
  'study',
  'ab',
  'dashboard',
  'work',
  'harness',
  'adapter',
  'dispatch',
  'ultrareview',
]);

async function main(): Promise<void> {
  const [command = 'help', ...args] = process.argv.slice(2);
  try {
    switch (command) {
      case '-h':
      case '--help':
      case 'help':
        console.log(helpText());
        return;
      case '-v':
      case '--version':
      case 'version':
        console.log(packageVersion());
        return;
      case 'init':
        await initCommand(args);
        return;
      case 'handoff':
        resumeCommand(args, 'handoff');
        return;
      case 'resume':
        resumeCommand(args, 'resume');
        return;
      case 'handover':
        handoverCommand(args, 'handover');
        return;
      case 'note':
        handoverCommand(args, 'note');
        return;
      case 'check':
        checkCommand(args);
        return;
      case 'status':
        statusCommand(args);
        return;
      case 'capture':
        captureCommand(args);
        return;
      case 'mcp':
        process.exitCode = await runMcpCommand(args);
        return;
      case 'scan':
        scanCommand(args);
        return;
      case 'doctor':
        die('osc doctor was renamed to `osc scan` in v0.40.0. Run `osc scan` to check for leaked tokens or local paths (or pin open-scaffold@0.37.0 for legacy doctor checks).', 2);
      default:
        if (RETIRED_COMMANDS.has(command)) retired(command);
        die(`Unknown command: ${command}\n\n${helpText()}`, 2);
    }
  } catch (error) {
    if (error instanceof Error) die(error.message, 1);
    throw error;
  }
}

main();
