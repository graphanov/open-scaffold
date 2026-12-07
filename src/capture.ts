import { createHash } from 'node:crypto';
import { closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, realpathSync, writeSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';
import { AMBIENT_WORK_RECORD_SCHEMA, AmbientObserved, AmbientPatchOutcomes, AmbientUsage, ambientDigest, ambientTokenCount, buildTranscriptWorkRecord } from './ambient.js';
import { redactSecrets } from './redaction.js';
import { writeJsonUnder } from './path-safety.js';

// `osc capture` turns a finished agent-session transcript into an
// osc.ambient-work-record.v1 record without the worker's cooperation. Universality
// lives in the OUTPUT (one schema), not the parser: every runtime logs differently,
// so each gets a thin normalizer (a CaptureParser) into the shared transcript record
// shape exported by src/ambient.ts. Parsers here are zero-dependency and never throw
// on bad data — capture must be hook-safe (see captureCommand exit-code rules).

export const CAPTURE_FORMATS = ['claude-code', 'codex', 'jsonl-generic'] as const;
export type CaptureFormat = (typeof CAPTURE_FORMATS)[number];

const CLAIM_WORD_PATTERN = /\b(complete|completed|done|blocked|impossible|redesign|cannot|failed)\b/gi;

export interface CaptureResult {
  record: Record<string, unknown>;
  format: CaptureFormat;
  detected: boolean;
}

export interface AmbientTrustReport {
  label: string;
  schema: string;
  session_id: string;
  source: string;
  state: string;
  runtime: {
    adapter: string;
    spawned: boolean | null;
    status: string;
    failure_code: string | null;
    marker_state: string | null;
    token_total: number | null;
    token_availability: 'available' | 'unavailable';
  };
  transcript_observed: {
    available: boolean;
    assistant_turns: number | null;
    user_events: number | null;
    tool_census: Array<{ name: string; count: number }>;
    tool_count_fidelity: 'direct' | 'inferred_from_exec_source' | 'unavailable';
    files_touched: {
      count: number;
      samples: string[];
      redacted_local_path_count: number;
      suppressed_count: number;
      truncated: boolean;
    };
    patch_outcomes: AmbientPatchOutcomes | null;
    usage: Record<string, number | null>;
    token_availability: 'available' | 'unavailable';
    session_span: { started_at: string | null; ended_at: string | null; available: boolean };
    final_message_digest: string | null;
    fidelity_notes: string[];
  };
  warnings: string[];
  boundary: {
    authority: string;
    source: string;
  };
}

interface ParsedLines {
  lines: Array<Record<string, unknown>>;
  malformed: number;
}

interface CaptureParser {
  format: CaptureFormat;
  /** Confidence in [0,1] that these lines belong to this format; used by --detect. */
  sniff(parsed: ParsedLines): number;
  extract(parsed: ParsedLines, runId: string): { observed: AmbientObserved; adapter: string; command: string; intent: unknown };
}

function emptyUsage(): AmbientUsage {
  return { input_tokens: null, output_tokens: null, cache_creation_input_tokens: null, cache_read_input_tokens: null };
}

const USAGE_SPLITS = ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'] as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function parseJsonl(raw: string): ParsedLines {
  const lines: Array<Record<string, unknown>> = [];
  let malformed = 0;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      const record = asRecord(parsed);
      if (record) lines.push(record);
      else malformed += 1;
    } catch {
      malformed += 1;
    }
  }
  return { lines, malformed };
}

function claimWords(text: string | null): string[] {
  if (!text) return [];
  const matches = text.match(CLAIM_WORD_PATTERN) ?? [];
  return [...new Set(matches.map((word) => word.toLowerCase()))];
}

/** Redact secrets, then digest, so a transcript snippet never leaks a token into the record. */
function digestText(text: string): string {
  return ambientDigest(redactSecrets(text));
}

type ObservedFileMap = Map<string, string>;

function recordExternalFile(files: ObservedFileMap, canonicalKey: string): void {
  const digest = createHash('sha256').update(canonicalKey, 'utf8').digest('hex').slice(0, 16);
  files.set(`ext:${digest}`, '/[local-path-redacted]');
}

function filesMapToList(files: ObservedFileMap): string[] {
  return [...files.values()].sort();
}

function addFilePathsFromObject(
  value: unknown,
  files: ObservedFileMap,
  eventCwd: string | null = null,
  allowPatchFields = false,
  workspaceRootCwd: string | null = eventCwd,
): void {
  const record = asRecord(value);
  if (!record) return;
  for (const key of ['file_path', 'path', 'filePath', 'notebook_path']) {
    if (typeof record[key] === 'string' && record[key]) addObservedFilePath(record[key] as string, files, eventCwd, workspaceRootCwd);
  }
  if (allowPatchFields) {
    for (const key of ['patch', 'input']) {
      if (typeof record[key] === 'string' && record[key].includes('***')) {
        addPatchFilePaths(record[key] as string, files, eventCwd, workspaceRootCwd);
      }
    }
  }
}

function collapseLexicalSegments(rawParts: string[], isAbsolutePath: boolean): { segments: string[]; escapedRoot: boolean } {
  const out: string[] = [];
  let escapedRoot = false;
  for (const part of rawParts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (out.length > 0 && out[out.length - 1] !== '..') out.pop();
      else if (isAbsolutePath) escapedRoot = true;
      else out.push('..');
    } else {
      out.push(part);
    }
  }
  return { segments: out, escapedRoot };
}

type ParsedRootedPath =
  | { kind: 'win'; drive: string; segments: string[] }
  | { kind: 'unc'; host: string; share: string; segments: string[] }
  | { kind: 'unc-invalid' }
  | { kind: 'win-drive-relative' }
  | { kind: 'win-root-relative'; segments: string[] }
  | { kind: 'posix'; segments: string[] };

function parseRootedPath(raw: string): ParsedRootedPath | null {
  const winMatch = /^([A-Za-z]):[\\/](.*)$/.exec(raw);
  if (winMatch) {
    const { segments } = collapseLexicalSegments(winMatch[2].split(/[\\/]+/), true);
    return { kind: 'win', drive: winMatch[1].toLowerCase(), segments };
  }
  if (/^[A-Za-z]:/.test(raw)) return { kind: 'win-drive-relative' };
  if (/^(?:\\\\|\/\/)/.test(raw)) {
    const uncMatch = /^(?:\\\\|\/\/)([^\\/]+)[\\/]([^\\/]+)(?:[\\/](.*))?$/.exec(raw);
    if (!uncMatch) return { kind: 'unc-invalid' };
    const { segments } = collapseLexicalSegments((uncMatch[3] ?? '').split(/[\\/]+/), true);
    return { kind: 'unc', host: uncMatch[1].toLowerCase(), share: uncMatch[2].toLowerCase(), segments };
  }
  if (raw.startsWith('\\')) {
    const { segments } = collapseLexicalSegments(raw.slice(1).split(/[\\/]+/), true);
    return { kind: 'win-root-relative', segments };
  }
  if (raw.startsWith('/')) {
    const { segments } = collapseLexicalSegments(raw.slice(1).split('/'), true);
    return { kind: 'posix', segments };
  }
  return null;
}

function recordResolvedPath(
  files: ObservedFileMap,
  resolved: { kind: 'win'; drive: string; segments: string[] } | { kind: 'unc'; host: string; share: string; segments: string[] } | { kind: 'posix'; segments: string[] },
  wsRoot: ParsedRootedPath | null,
): void {
  if (resolved.kind === 'unc') {
    const canonKey = `unc://${resolved.host}/${resolved.share}/${resolved.segments.join('/').toLowerCase()}`;
    if (
      wsRoot?.kind === 'unc' &&
      resolved.host === wsRoot.host &&
      resolved.share === wsRoot.share &&
      resolved.segments.length > wsRoot.segments.length &&
      wsRoot.segments.every((seg, idx) => seg.toLowerCase() === resolved.segments[idx].toLowerCase())
    ) {
      const rel = resolved.segments.slice(wsRoot.segments.length).join('/');
      if (!files.has(canonKey)) files.set(canonKey, redactSecrets(rel));
      return;
    }
    recordExternalFile(files, canonKey);
    return;
  }
  if (resolved.kind === 'win') {
    const canonKey = `win:${resolved.drive}:/${resolved.segments.join('/').toLowerCase()}`;
    if (
      wsRoot?.kind === 'win' &&
      wsRoot.drive === resolved.drive &&
      resolved.segments.length > wsRoot.segments.length &&
      wsRoot.segments.every((seg, idx) => seg.toLowerCase() === resolved.segments[idx].toLowerCase())
    ) {
      const rel = resolved.segments.slice(wsRoot.segments.length).join('/');
      if (!files.has(canonKey)) files.set(canonKey, redactSecrets(rel));
      return;
    }
    recordExternalFile(files, canonKey);
    return;
  }
  const canonKey = `posix:/${resolved.segments.join('/')}`;
  if (
    wsRoot?.kind === 'posix' &&
    resolved.segments.length > wsRoot.segments.length &&
    wsRoot.segments.every((seg, idx) => seg === resolved.segments[idx])
  ) {
    const rel = resolved.segments.slice(wsRoot.segments.length).join('/');
    if (!files.has(canonKey)) files.set(canonKey, redactSecrets(rel));
    return;
  }
  recordExternalFile(files, canonKey);
}

function addObservedFilePath(
  rawPath: string,
  files: ObservedFileMap,
  eventCwd: string | null,
  workspaceRootCwd: string | null = eventCwd,
  fromPatchHeader = false,
): void {
  // Preserve exact leading/trailing spaces and quote characters on structured filename values;
  // only trim plain-text patch header lines.
  let candidate = fromPatchHeader ? rawPath.trim() : rawPath;
  if (
    fromPatchHeader &&
    candidate.length >= 2 &&
    ((candidate.startsWith('"') && candidate.endsWith('"')) || (candidate.startsWith("'") && candidate.endsWith("'")))
  ) {
    candidate = candidate.slice(1, -1).trim();
  }
  if (!candidate) return;
  const eventRoot = eventCwd ? parseRootedPath(eventCwd) : null;
  const wsRoot = (workspaceRootCwd ?? eventCwd) ? parseRootedPath((workspaceRootCwd ?? eventCwd)!) : null;
  const rooted = parseRootedPath(candidate);
  if (rooted) {
    if (rooted.kind === 'unc-invalid' || rooted.kind === 'win-drive-relative') {
      recordExternalFile(files, `${rooted.kind}:${candidate}`);
      return;
    }
    if (rooted.kind === 'unc' || rooted.kind === 'win') {
      recordResolvedPath(files, rooted, wsRoot);
      return;
    }
    if (rooted.kind === 'win-root-relative' || (rooted.kind === 'posix' && (eventRoot?.kind === 'win' || eventRoot?.kind === 'unc'))) {
      const segs = rooted.kind === 'win-root-relative' ? rooted.segments : collapseLexicalSegments(candidate.slice(1).split(/[\\/]+/), true).segments;
      const activeWinRoot =
        eventRoot?.kind === 'win' || eventRoot?.kind === 'unc'
          ? eventRoot
          : wsRoot?.kind === 'win' || wsRoot?.kind === 'unc'
            ? wsRoot
            : null;
      if (activeWinRoot?.kind === 'win') {
        recordResolvedPath(files, { kind: 'win', drive: activeWinRoot.drive, segments: segs }, wsRoot);
        return;
      }
      if (activeWinRoot?.kind === 'unc') {
        recordResolvedPath(files, { kind: 'unc', host: activeWinRoot.host, share: activeWinRoot.share, segments: segs }, wsRoot);
        return;
      }
      recordExternalFile(files, `winroot:${segs.join('/')}`);
      return;
    }
    recordResolvedPath(files, rooted, wsRoot);
    return;
  }
  // Relative path: resolve against eventCwd to distinguish same-named files across turn cwd changes
  // and deduplicate Windows case variants cleanly.
  if (eventRoot && (eventRoot.kind === 'win' || eventRoot.kind === 'unc' || eventRoot.kind === 'posix')) {
    const isWinEvent = eventRoot.kind === 'win' || eventRoot.kind === 'unc';
    const relParts = isWinEvent ? candidate.split(/[\\/]+/) : candidate.split('/');
    const { segments } = collapseLexicalSegments([...eventRoot.segments, ...relParts], true);
    if (eventRoot.kind === 'win') recordResolvedPath(files, { kind: 'win', drive: eventRoot.drive, segments }, wsRoot);
    else if (eventRoot.kind === 'unc') recordResolvedPath(files, { kind: 'unc', host: eventRoot.host, share: eventRoot.share, segments }, wsRoot);
    else recordResolvedPath(files, { kind: 'posix', segments }, wsRoot);
    return;
  }
  // Unknown path convention (no cwd): redact if path escapes under EITHER POSIX or Windows separator rules.
  const posixCollapsed = collapseLexicalSegments(candidate.split('/'), false);
  const winCollapsed = collapseLexicalSegments(candidate.split(/[\\/]+/), false);
  if (posixCollapsed.segments.length === 0 || winCollapsed.segments.length === 0) return;
  if (posixCollapsed.segments[0] === '..' || winCollapsed.segments[0] === '..') {
    recordExternalFile(files, `esc:${winCollapsed.segments.join('/')}`);
    return;
  }
  const rel = posixCollapsed.segments.join('/');
  files.set(`rel:${rel}`, redactSecrets(rel));
}

const PATCH_LINE_PATTERN = /^\*\*\*\s+(?:(?:Update|Add|Delete)\s+File|Move to):\s*(.+)$/;

function addPatchFilePaths(
  text: string,
  files: ObservedFileMap,
  eventCwd: string | null,
  workspaceRootCwd: string | null = eventCwd,
): void {
  if (!text.includes('***')) return;
  for (const rawLine of text.split(/\r?\n/)) {
    const match = PATCH_LINE_PATTERN.exec(rawLine);
    if (match?.[1]) addObservedFilePath(match[1], files, eventCwd, workspaceRootCwd, true);
  }
}

interface JsToken {
  kind: 'ident' | 'string' | 'punct' | 'regex';
  value: string;
}

const REGEX_PREV_KEYWORDS = new Set([
  'return', 'throw', 'case', 'delete', 'void', 'typeof', 'in', 'of', 'instanceof', 'new', 'await', 'yield', 'else', 'do',
]);

function decodeJsEscape(source: string, index: number): { char: string; nextIndex: number } {
  const ch = source[index];
  if (ch === 'n') return { char: '\n', nextIndex: index + 1 };
  if (ch === 'r') return { char: '\r', nextIndex: index + 1 };
  if (ch === 't') return { char: '\t', nextIndex: index + 1 };
  if (ch === '\\' || ch === '"' || ch === "'" || ch === '`') return { char: ch, nextIndex: index + 1 };
  if (ch === 'u' && source[index + 1] === '{') {
    const end = source.indexOf('}', index + 2);
    if (end > index + 2) {
      const code = Number.parseInt(source.slice(index + 2, end), 16);
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) return { char: String.fromCodePoint(code), nextIndex: end + 1 };
    }
  } else if (ch === 'u') {
    const hex = source.slice(index + 1, index + 5);
    if (/^[0-9a-fA-F]{4}$/.test(hex)) return { char: String.fromCharCode(Number.parseInt(hex, 16)), nextIndex: index + 5 };
  }
  return { char: ch ?? '', nextIndex: index + 1 };
}

function tokenizeCodexExecJs(source: string): JsToken[] {
  const tokens: JsToken[] = [];
  const braceDepthStack: number[] = [];
  let braceDepth = 0;
  let i = 0;

  const readTemplateChunk = () => {
    let raw = '';
    const startIdx = i;
    let hasInterpolation = false;
    while (i < source.length) {
      const ch = source[i];
      if (ch === '\\') {
        const decoded = decodeJsEscape(source, i + 1);
        raw += decoded.char;
        i = decoded.nextIndex;
        continue;
      }
      if (ch === '`') {
        i += 1;
        if (!hasInterpolation) tokens.push({ kind: 'string', value: raw });
        return;
      }
      if (ch === '$' && source[i + 1] === '{') {
        hasInterpolation = true;
        i += 2;
        braceDepth += 1;
        braceDepthStack.push(braceDepth);
        return;
      }
      raw += ch;
      i += 1;
    }
    if (!hasInterpolation && i > startIdx) tokens.push({ kind: 'string', value: raw });
  };

  while (i < source.length) {
    const ch = source[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      i += 2;
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end >= 0 ? end + 2 : source.length;
      continue;
    }
    if (ch === '/') {
      const prev = tokens[tokens.length - 1];
      const canStartRegex =
        !prev ||
        (prev.kind === 'punct' && prev.value !== ')' && prev.value !== ']') ||
        (prev.kind === 'ident' && REGEX_PREV_KEYWORDS.has(prev.value));
      if (canStartRegex) {
        let j = i + 1;
        let inClass = false;
        let closed = false;
        while (j < source.length) {
          const rc = source[j];
          if (rc === '\\') { j += 2; continue; }
          if (rc === '\n' || rc === '\r') break;
          if (rc === '[') { inClass = true; j += 1; continue; }
          if (rc === ']') { inClass = false; j += 1; continue; }
          if (rc === '/' && !inClass) { j += 1; closed = true; break; }
          j += 1;
        }
        if (closed) {
          while (j < source.length && /[a-zA-Z]/.test(source[j])) j += 1;
          tokens.push({ kind: 'regex', value: source.slice(i, j) });
          i = j;
          continue;
        }
      }
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      let str = '';
      while (i < source.length && source[i] !== quote) {
        if (source[i] === '\\') {
          const decoded = decodeJsEscape(source, i + 1);
          str += decoded.char;
          i = decoded.nextIndex;
        } else {
          str += source[i];
          i += 1;
        }
      }
      if (source[i] === quote) i += 1;
      tokens.push({ kind: 'string', value: str });
      continue;
    }
    if (ch === '`') {
      i += 1;
      readTemplateChunk();
      continue;
    }
    if (ch === '{') {
      braceDepth += 1;
      tokens.push({ kind: 'punct', value: ch });
      i += 1;
      continue;
    }
    if (ch === '}') {
      if (braceDepthStack.length > 0 && braceDepthStack[braceDepthStack.length - 1] === braceDepth) {
        braceDepthStack.pop();
        braceDepth -= 1;
        i += 1;
        readTemplateChunk();
        continue;
      }
      braceDepth = Math.max(0, braceDepth - 1);
      tokens.push({ kind: 'punct', value: ch });
      i += 1;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1;
      while (end < source.length && /[A-Za-z0-9_$]/.test(source[end])) end += 1;
      tokens.push({ kind: 'ident', value: source.slice(i, end) });
      i = end;
      continue;
    }
    tokens.push({ kind: 'punct', value: ch });
    i += 1;
  }
  return tokens;
}

function readStaticStringExpr(tokens: JsToken[], startIdx: number): string | null {
  const first = tokens[startIdx];
  if (!first || first.kind !== 'string') return null;
  let value = first.value;
  let idx = startIdx + 1;
  while (tokens[idx]?.kind === 'punct' && tokens[idx].value === '+' && tokens[idx + 1]?.kind === 'string') {
    value += tokens[idx + 1].value;
    idx += 2;
  }
  const after = tokens[idx];
  if (after?.kind === 'punct' && ['.', '(', '[', '?', '+', '-', '*', '/', '%', '&', '|', '^'].includes(after.value)) {
    return null;
  }
  return value;
}

const CONTROL_FLOW_KEYWORDS = new Set([
  'if', 'else', 'switch', 'case', 'for', 'while', 'do', 'try', 'catch', 'finally', 'function', 'class', 'return', 'throw', 'break', 'continue', 'yield', 'with', 'exit', 'quit', 'abort',
]);

function analyzeCodexExecScript(input: string): { tools: string[]; patchTexts: string[]; conditionalPatch: boolean } {
  const tokens = tokenizeCodexExecJs(input);
  const stringVars = new Map<string, string>();
  const tools: string[] = [];
  const patchTexts: string[] = [];
  // Precompute matching ')' indices and which '(' tokens open an arrow function parameter list: '(' ... ')' '=>'.
  const matchingParen = new Map<number, number>();
  const arrowParamOpen = new Set<number>();
  const parenStack: number[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.kind === 'punct' && tok.value === '(') {
      parenStack.push(i);
    } else if (tok.kind === 'punct' && tok.value === ')') {
      const openIdx = parenStack.pop();
      if (openIdx !== undefined) {
        matchingParen.set(openIdx, i);
        if (tokens[i + 1]?.kind === 'punct' && tokens[i + 1].value === '=' && tokens[i + 2]?.kind === 'punct' && tokens[i + 2].value === '>') {
          arrowParamOpen.add(openIdx);
        }
      }
    }
  }
  let seenControlFlow = false;
  let braceDepth = 0;
  let arrowParamDepth = 0;
  const parenIsArrow: boolean[] = [];
  let conditionalPatch = false;

  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.kind === 'punct' && t.value === '{') braceDepth += 1;
    else if (t.kind === 'punct' && t.value === '}') braceDepth = Math.max(0, braceDepth - 1);
    else if (t.kind === 'punct' && t.value === '(') {
      const isArrow = arrowParamOpen.has(i);
      parenIsArrow.push(isArrow);
      if (isArrow) arrowParamDepth += 1;
    } else if (t.kind === 'punct' && t.value === ')') {
      if (parenIsArrow.pop()) arrowParamDepth = Math.max(0, arrowParamDepth - 1);
    }
    if (
      (t.kind === 'ident' && CONTROL_FLOW_KEYWORDS.has(t.value)) ||
      (t.kind === 'punct' && (t.value === '?' || (t.value === '=' && tokens[i + 1]?.value === '>') || (t.value === '&' && tokens[i + 1]?.value === '&') || (t.value === '|' && tokens[i + 1]?.value === '|')))
    ) {
      seenControlFlow = true;
    }
    if (t.kind === 'ident' && (t.value === 'const' || t.value === 'let' || t.value === 'var')) {
      const nameTok = tokens[i + 1];
      if (nameTok?.kind === 'ident') {
        const eqTok = tokens[i + 2];
        if (eqTok?.kind === 'punct' && eqTok.value === '=' && tokens[i + 3]?.value !== '=') {
          const val = readStaticStringExpr(tokens, i + 3);
          if (val !== null) stringVars.set(nameTok.value, val);
          else stringVars.delete(nameTok.value);
        } else {
          stringVars.delete(nameTok.value);
        }
      }
      continue;
    }
    if (t.kind === 'ident' && tokens[i - 1]?.value !== '.') {
      const next = tokens[i + 1];
      const next2 = tokens[i + 2];
      if (next?.kind === 'punct' && next.value === '=' && next2?.value !== '=') {
        const val = readStaticStringExpr(tokens, i + 2);
        if (val !== null) stringVars.set(t.value, val);
        else stringVars.delete(t.value);
      } else if (
        next?.kind === 'punct' &&
        ['+', '-', '*', '/', '%', '&', '|', '^'].includes(next.value) &&
        next2?.kind === 'punct' &&
        next2.value === '='
      ) {
        stringVars.delete(t.value);
      }
    }
    if (
      t.kind === 'ident' &&
      t.value === 'tools' &&
      tokens[i + 1]?.kind === 'punct' &&
      tokens[i + 1].value === '.' &&
      tokens[i + 2]?.kind === 'ident' &&
      tokens[i + 3]?.kind === 'punct' &&
      tokens[i + 3].value === '('
    ) {
      const toolName = tokens[i + 2].value;
      tools.push(toolName);
      if (toolName === 'apply_patch') {
        const isDirectlyAwaited = tokens[i - 1]?.kind === 'ident' && tokens[i - 1].value === 'await';
        const callCloseIdx = matchingParen.get(i + 3);
        const afterCallClose = callCloseIdx !== undefined ? tokens[callCloseIdx + 1] : undefined;
        const hasChainedHandler = afterCallClose?.kind === 'punct' && (afterCallClose.value === '.' || afterCallClose.value === '[' || afterCallClose.value === '?');
        if (seenControlFlow || braceDepth > 0 || arrowParamDepth > 0 || !isDirectlyAwaited || hasChainedHandler) conditionalPatch = true;
        const argTok = tokens[i + 4];
        const afterArg = tokens[i + 5];
        const staticArg = readStaticStringExpr(tokens, i + 4);
        if (staticArg !== null) {
          patchTexts.push(staticArg);
        } else if (
          argTok?.kind === 'ident' &&
          stringVars.has(argTok.value) &&
          afterArg?.kind === 'punct' &&
          (afterArg.value === ')' || afterArg.value === ',')
        ) {
          patchTexts.push(stringVars.get(argTok.value)!);
        } else if (argTok?.kind === 'punct' && argTok.value === '{') {
          for (let j = i + 5; j < tokens.length && !(tokens[j].kind === 'punct' && tokens[j].value === '}'); j += 1) {
            if (
              (tokens[j].kind === 'ident' || tokens[j].kind === 'string') &&
              (tokens[j].value === 'patch' || tokens[j].value === 'input') &&
              tokens[j + 1]?.value === ':'
            ) {
              const v = tokens[j + 2];
              const afterV = tokens[j + 3];
              const staticV = readStaticStringExpr(tokens, j + 2);
              if (staticV !== null) patchTexts.push(staticV);
              else if (
                v?.kind === 'ident' &&
                stringVars.has(v.value) &&
                afterV?.kind === 'punct' &&
                (afterV.value === ',' || afterV.value === '}')
              ) {
                patchTexts.push(stringVars.get(v.value)!);
              }
            }
          }
        }
      }
    }
  }
  return { tools, patchTexts, conditionalPatch };
}

type ToolOutputStatus = 'confirmed' | 'failed' | 'yielded' | 'unknown';

interface ToolOutputInfo {
  status: ToolOutputStatus;
  text: string;
  cellId: string | null;
  outerTerminal: boolean;
}

const FAILED_STATUS_VALUES = new Set(['failed', 'error', 'aborted', 'cancelled', 'canceled', 'rejected', 'denied', 'timeout', 'timed_out', 'interrupted']);
const YIELDED_STATUS_VALUES = new Set(['yielded', 'running', 'pending', 'in_progress']);
const CONFIRMED_STATUS_VALUES = new Set(['ok', 'success', 'succeeded', 'completed', 'done', 'applied']);
const TEXT_FAILURE_RE = /(?:^(?:error:|script failed\b|failed\b|apply_patch verification failed|patch failed|aborted\b|cancelled\b|canceled\b|rejected\b|denied\b|interrupted\b|timed out\b|uncaught\b|typeerror:|referenceerror:|syntaxerror:)|\b(?:apply_patch verification failed|patch failed|script failed)\b)/im;
const TEXT_OUTER_FAILURE_RE = /^(?:error:|script failed\b|failed\b|aborted\b|cancelled\b|canceled\b|rejected\b|denied\b|interrupted\b|timed out\b|uncaught\b|typeerror:|referenceerror:|syntaxerror:)/im;
const TEXT_YIELDED_RE = /\b(?:script (?:yielded|running)|running with (?:cell|session)|yielded\b|running in background|still running|process running with (?:cell|session)|background cell)\b/i;
const TEXT_SCRIPT_COMPLETED_RE = /^Script completed\b/im;
const TEXT_SCRIPT_FAILED_RE = /^Script failed\b/im;
const TEXT_OUTER_CONFIRMED_RE = /(?:^Script completed\b|^(?:ok|done|success|succeeded|completed|applied|patch applied)\.?$)/im;
const TEXT_CONFIRMED_RE = /(?:^Script completed\b|^Success\.\s+Updated the following files:|^(?:ok|done|success|succeeded|completed|applied|patch applied)\.?$)/im;
const CELL_ID_RE = /(?:cell[_ -]?id|session[_ -]?id)\s*(?:[:=#]\s*|\s+)(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s"',;)\]}]+))/i;

function extractCellIdFromValue(value: unknown): string | null {
  const rec = asRecord(value);
  if (rec) {
    for (const key of ['cell_id', 'cellId', 'session_id', 'sessionId', 'id']) {
      if (typeof rec[key] === 'string' && rec[key].trim()) return rec[key].trim();
    }
    return null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    try {
      const fromJson = extractCellIdFromValue(JSON.parse(trimmed));
      if (fromJson) return fromJson;
    } catch {
      // inspect plain text cell id
    }
    const match = CELL_ID_RE.exec(trimmed);
    return match?.[1] ?? match?.[2] ?? match?.[3] ?? null;
  }
  return null;
}

function extractRecordOutputText(rec: Record<string, unknown>, fallback: string): string {
  const parts: string[] = [];
  const pushVal = (val: unknown) => {
    if (typeof val === 'string' && val.length > 0) parts.push(val);
    else if (Array.isArray(val)) {
      const joined = textFromContentBlocks(val, '\n');
      if (joined) parts.push(joined);
    }
  };
  pushVal(rec.output);
  pushVal(rec.stdout);
  pushVal(rec.stderr);
  pushVal(rec.content);
  pushVal(rec.error);
  return parts.length > 0 ? parts.join('\n') : fallback;
}

function classifyOutputRecord(rec: Record<string, unknown>, rawText: string): ToolOutputInfo {
  const statusStr = typeof rec.status === 'string' ? rec.status.toLowerCase() : null;
  const meta = asRecord(rec.metadata);
  const exitCode = typeof rec.exit_code === 'number' ? rec.exit_code : typeof meta?.exit_code === 'number' ? meta.exit_code : null;
  const cellId = extractCellIdFromValue(rec) ?? extractCellIdFromValue(rawText);
  const hasExplicitJsonFailure =
    (statusStr !== null && FAILED_STATUS_VALUES.has(statusStr)) ||
    rec.ok === false ||
    rec.success === false ||
    (exitCode !== null && exitCode !== 0) ||
    (typeof rec.error === 'string' && rec.error.trim().length > 0) ||
    asRecord(rec.error) !== null;
  if (hasExplicitJsonFailure) {
    return { status: 'failed', text: rawText, cellId, outerTerminal: true };
  }
  const hasExplicitJsonYielded = statusStr !== null && YIELDED_STATUS_VALUES.has(statusStr);
  const hasExplicitJsonDone =
    (statusStr !== null && CONFIRMED_STATUS_VALUES.has(statusStr)) ||
    rec.ok === true ||
    rec.success === true ||
    exitCode === 0;
  const isTerminalScript = TEXT_SCRIPT_COMPLETED_RE.test(rawText) || TEXT_SCRIPT_FAILED_RE.test(rawText);
  if (hasExplicitJsonYielded || (!hasExplicitJsonDone && !isTerminalScript && TEXT_YIELDED_RE.test(rawText))) {
    return { status: 'yielded', text: rawText, cellId, outerTerminal: false };
  }
  if (cellId && !hasExplicitJsonDone && !isTerminalScript && !TEXT_OUTER_FAILURE_RE.test(rawText)) {
    return { status: 'yielded', text: rawText, cellId, outerTerminal: false };
  }
  if (TEXT_FAILURE_RE.test(rawText)) {
    return { status: 'failed', text: rawText, cellId, outerTerminal: hasExplicitJsonDone || TEXT_OUTER_FAILURE_RE.test(rawText) };
  }
  if (hasExplicitJsonDone || TEXT_CONFIRMED_RE.test(rawText)) {
    return { status: 'confirmed', text: rawText, cellId, outerTerminal: hasExplicitJsonDone || TEXT_OUTER_CONFIRMED_RE.test(rawText) };
  }
  return { status: 'unknown', text: rawText, cellId: null, outerTerminal: false };
}

function extractToolOutputInfo(output: unknown): ToolOutputInfo {
  const classifyText = (raw: string): ToolOutputInfo => {
    const trimmed = raw.trim();
    if (!trimmed) return { status: 'unknown', text: raw, cellId: null, outerTerminal: false };
    try {
      const parsed = asRecord(JSON.parse(trimmed));
      if (parsed) return classifyOutputRecord(parsed, extractRecordOutputText(parsed, raw));
    } catch {
      // inspect plain text markers
    }
    const cellId = extractCellIdFromValue(trimmed);
    const isTerminalScript = TEXT_SCRIPT_COMPLETED_RE.test(trimmed) || TEXT_SCRIPT_FAILED_RE.test(trimmed);
    if (!isTerminalScript && TEXT_YIELDED_RE.test(trimmed)) return { status: 'yielded', text: raw, cellId, outerTerminal: false };
    // A chunk carrying a cell ID without explicit script completion or outer error is still yielded
    // even if it echoed a partial patch success or a caught patch failure.
    if (cellId && !isTerminalScript && !TEXT_OUTER_FAILURE_RE.test(trimmed)) return { status: 'yielded', text: raw, cellId, outerTerminal: false };
    if (TEXT_FAILURE_RE.test(trimmed)) return { status: 'failed', text: raw, cellId, outerTerminal: TEXT_OUTER_FAILURE_RE.test(trimmed) };
    if (TEXT_CONFIRMED_RE.test(trimmed)) return { status: 'confirmed', text: raw, cellId, outerTerminal: TEXT_OUTER_CONFIRMED_RE.test(trimmed) };
    return { status: 'unknown', text: raw, cellId: null, outerTerminal: false };
  };
  if (typeof output === 'string') return classifyText(output);
  if (Array.isArray(output)) {
    const joined = textFromContentBlocks(output, '\n') ?? '';
    return classifyText(joined);
  }
  const rec = asRecord(output);
  if (!rec) return { status: 'unknown', text: '', cellId: null, outerTerminal: false };
  return classifyOutputRecord(rec, extractRecordOutputText(rec, JSON.stringify(rec)));
}

function extractConfirmedPatchOutputFiles(
  outputText: string,
  eventCwd: string | null,
  workspaceRootCwd: string | null = eventCwd,
): { files: ObservedFileMap; blocks: number } {
  const confirmed: ObservedFileMap = new Map();
  let blocks = 0;
  const lines = outputText.split(/\r?\n/);
  let inUpdatedList = false;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^Success\.\s+Updated the following files:/i.test(trimmed)) {
      inUpdatedList = true;
      blocks += 1;
      continue;
    }
    if (!inUpdatedList) continue;
    const match = /^[MAD]\s+(.+)$/.exec(trimmed);
    if (match?.[1]) addObservedFilePath(match[1], confirmed, eventCwd, workspaceRootCwd, true);
    else inUpdatedList = false;
  }
  return { files: confirmed, blocks };
}

function redactUnknown(value: unknown): unknown {
  if (typeof value === 'string') return redactSecrets(value);
  if (Array.isArray(value)) return value.map((item) => redactUnknown(item));
  const record = asRecord(value);
  if (!record) return value;
  return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, redactUnknown(item)]));
}

// --- Claude Code: session JSONL ({type:"assistant", message:{usage, content:[...]}}) ---
// Ports examples/spikes/ambient-from-transcript.mjs: assistant turns, per-turn usage
// totals (input/output/cache split), tool-call census, files touched, session span,
// final text digest + claim-word sniff. Each per-turn split needs complete coverage
// across counted assistant messages before its sum is a session measurement.
const claudeCodeParser: CaptureParser = {
  format: 'claude-code',
  sniff(parsed) {
    let assistantWithUsage = 0;
    for (const line of parsed.lines) {
      if (line.type !== 'assistant') continue;
      const message = asRecord(line.message);
      if (message && asRecord(message.usage)) assistantWithUsage += 1;
    }
    if (assistantWithUsage === 0) return 0;
    return Math.min(1, 0.5 + assistantWithUsage / 4);
  },
  extract(parsed, _runId) {
    const usage = emptyUsage();
    const toolCalls: Record<string, number> = {};
    const files: ObservedFileMap = new Map();
    const stamps: string[] = [];
    let assistantTurns = 0;
    let userEvents = 0;
    let firstUserContent: unknown = null;
    let finalText: string | null = null;
    let sessionCwd: string | null = null;
    let workspaceRootCwd: string | null = null;

    for (const line of parsed.lines) {
      if (typeof line.timestamp === 'string') stamps.push(line.timestamp);
      if (typeof line.cwd === 'string' && line.cwd.trim()) {
        sessionCwd = line.cwd;
        if (workspaceRootCwd === null) workspaceRootCwd = sessionCwd;
      }
      if (line.type === 'user') {
        userEvents += 1;
        if (firstUserContent === null) firstUserContent = asRecord(line.message)?.content ?? null;
        continue;
      }
      if (line.type !== 'assistant') continue;
      const message = asRecord(line.message);
      if (!message) continue;
      assistantTurns += 1;
      const turnUsage = asRecord(message.usage);
      for (const key of USAGE_SPLITS) {
        const count = ambientTokenCount(turnUsage?.[key]);
        const previous = assistantTurns === 1 ? 0 : usage[key];
        // Gaps remain null across later turns; explicit zero is a measurement.
        usage[key] = previous !== null && count !== null ? ambientTokenCount(previous + count) : null;
      }
      const turnText: string[] = [];
      for (const block of asArray(message.content)) {
        const blockRecord = asRecord(block);
        if (!blockRecord) continue;
        if (blockRecord.type === 'tool_use' && typeof blockRecord.name === 'string') {
          toolCalls[blockRecord.name] = (toolCalls[blockRecord.name] ?? 0) + 1;
          addFilePathsFromObject(blockRecord.input, files, sessionCwd, false, workspaceRootCwd);
        }
        if (blockRecord.type === 'text' && typeof blockRecord.text === 'string' && blockRecord.text.trim()) {
          turnText.push(blockRecord.text);
        }
      }
      if (turnText.length > 0) finalText = turnText.join('');
    }

    stamps.sort();
    const observed: AmbientObserved = {
      assistant_turns: assistantTurns,
      user_events: userEvents,
      started_at: stamps[0] ?? null,
      ended_at: stamps[stamps.length - 1] ?? null,
      usage,
      tool_calls: toolCalls,
      tool_count_fidelity: 'direct',
      files_touched: filesMapToList(files),
      final_message_digest: finalText ? digestText(finalText) : null,
      final_message_claim_words: claimWords(finalText),
      notes: USAGE_SPLITS.some((key) => usage[key] === null)
        ? ['claude token split coverage unavailable: no counted assistant turns or incomplete/invalid split reports; aggregates recorded null.']
        : [],
    };
    return { observed, adapter: 'claude-code-transcript', command: 'claude-code-session', intent: firstUserContent };
  },
};

// --- Codex: rollout JSONL ({timestamp, type, payload}) ---
// type:"response_item" payloads carry message/function_call/function_call_output;
// type:"event_msg" payloads carry agent_message/mcp_tool_call_end/task_complete and
// token_count. Codex reports cumulative usage in info.total_token_usage: the latest
// object replaces the whole snapshot. Events without a snapshot supply no update.
// No cache-creation split is available — recorded null + a note.
const codexParser: CaptureParser = {
  format: 'codex',
  sniff(parsed) {
    let signals = 0;
    for (const line of parsed.lines) {
      const payload = asRecord(line.payload);
      if (!payload) continue;
      if (line.type === 'response_item' || line.type === 'event_msg') signals += 1;
      if (payload.type === 'token_count' || payload.type === 'task_complete') signals += 1;
    }
    if (signals === 0) return 0;
    return Math.min(1, 0.5 + signals / 8);
  },
  extract(parsed, _runId) {
    const toolCalls: Record<string, number> = {};
    const files: ObservedFileMap = new Map();
    const stamps: string[] = [];
    let assistantTurns = 0;
    let userEvents = 0;
    let firstUserText: unknown = null;
    let finalText: string | null = null;
    let lastTotalUsage: Record<string, unknown> | null = null;
    let sessionCwd: string | null = null;
    let workspaceRootCwd: string | null = null;
    let inferredExecTools = false;
    interface PendingPatch {
      callId: string | null;
      kind: 'direct' | 'exec';
      patchCount: number;
      totalToolsInCall: number;
      conditionalPatch: boolean;
      candidateFiles: ObservedFileMap;
      cwd: string | null;
      workspaceRoot: string | null;
    }
    const pendingPatches: PendingPatch[] = [];
    const callOutputs = new Map<string, ToolOutputInfo[]>();
    const waitCallsByCellId = new Map<string, string[]>();
    const recordWaitCall = (callId: string | null, rawArg: unknown) => {
      if (!callId) return;
      let cellId = extractCellIdFromValue(rawArg);
      if (!cellId && typeof rawArg === 'string' && /^[^\s"',;{}\[\]()]+$/.test(rawArg.trim())) {
        cellId = rawArg.trim();
      }
      if (!cellId) return;
      const list = waitCallsByCellId.get(cellId) ?? [];
      list.push(callId);
      waitCallsByCellId.set(cellId, list);
    };

    for (const line of parsed.lines) {
      if (typeof line.timestamp === 'string') stamps.push(line.timestamp);
      const payload = asRecord(line.payload);
      if (!payload) continue;
      if ((line.type === 'session_meta' || line.type === 'turn_context') && typeof payload.cwd === 'string' && payload.cwd.trim()) {
        sessionCwd = payload.cwd;
        if (workspaceRootCwd === null) workspaceRootCwd = sessionCwd;
        continue;
      }
      const payloadType = payload.type;

      if (line.type === 'response_item') {
        if (payloadType === 'message') {
          const role = payload.role;
          const text = textFromContentBlocks(payload.content);
          if (role === 'assistant') {
            assistantTurns += 1;
            if (text) finalText = text;
          } else if (role === 'user') {
            userEvents += 1;
            if (firstUserText === null && text) firstUserText = text;
          }
        } else if (payloadType === 'function_call') {
          const name = typeof payload.name === 'string' ? payload.name : 'function_call';
          toolCalls[name] = (toolCalls[name] ?? 0) + 1;
          const callId = typeof payload.call_id === 'string' ? payload.call_id : null;
          if (name === 'apply_patch') {
            const candidateFiles: ObservedFileMap = new Map();
            addCodexCallFiles(payload.arguments, candidateFiles, sessionCwd, true, workspaceRootCwd);
            pendingPatches.push({ callId, kind: 'direct', patchCount: 1, totalToolsInCall: 1, conditionalPatch: false, candidateFiles, cwd: sessionCwd, workspaceRoot: workspaceRootCwd });
          } else if (name === 'wait' || name === 'write_stdin' || name === 'exec_wait') {
            recordWaitCall(callId, payload.arguments);
          } else {
            addCodexCallFiles(payload.arguments, files, sessionCwd, false, workspaceRootCwd);
          }
        } else if (payloadType === 'custom_tool_call') {
          const rawName = typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim() : 'custom_tool_call';
          const rawInput = typeof payload.input === 'string' ? payload.input : '';
          const callId = typeof payload.call_id === 'string' ? payload.call_id : null;
          if (rawName === 'exec' && rawInput) {
            const analyzed = analyzeCodexExecScript(rawInput);
            if (analyzed.tools.length > 0) {
              inferredExecTools = true;
              for (const toolName of analyzed.tools) {
                toolCalls[toolName] = (toolCalls[toolName] ?? 0) + 1;
              }
            } else {
              toolCalls[rawName] = (toolCalls[rawName] ?? 0) + 1;
            }
            const patchCallsInExec = analyzed.tools.filter((tn) => tn === 'apply_patch').length;
            if (patchCallsInExec > 0 || analyzed.patchTexts.length > 0) {
              const candidateFiles: ObservedFileMap = new Map();
              for (const patchText of analyzed.patchTexts) addPatchFilePaths(patchText, candidateFiles, sessionCwd, workspaceRootCwd);
              pendingPatches.push({
                callId,
                kind: 'exec',
                patchCount: Math.max(patchCallsInExec, analyzed.patchTexts.length),
                totalToolsInCall: Math.max(analyzed.tools.length, 1),
                conditionalPatch: analyzed.conditionalPatch,
                candidateFiles,
                cwd: sessionCwd,
                workspaceRoot: workspaceRootCwd,
              });
            }
          } else if (rawName === 'apply_patch') {
            toolCalls[rawName] = (toolCalls[rawName] ?? 0) + 1;
            const candidateFiles: ObservedFileMap = new Map();
            addCodexCallFiles(payload.input, candidateFiles, sessionCwd, true, workspaceRootCwd);
            pendingPatches.push({ callId, kind: 'direct', patchCount: 1, totalToolsInCall: 1, conditionalPatch: false, candidateFiles, cwd: sessionCwd, workspaceRoot: workspaceRootCwd });
          } else if (rawName === 'wait' || rawName === 'write_stdin' || rawName === 'exec_wait') {
            toolCalls[rawName] = (toolCalls[rawName] ?? 0) + 1;
            recordWaitCall(callId, payload.input);
          } else {
            toolCalls[rawName] = (toolCalls[rawName] ?? 0) + 1;
            addCodexCallFiles(payload.input, files, sessionCwd, false, workspaceRootCwd);
          }
        } else if (payloadType === 'custom_tool_call_output' || payloadType === 'function_call_output') {
          const callId = typeof payload.call_id === 'string' ? payload.call_id : null;
          if (callId) {
            const list = callOutputs.get(callId) ?? [];
            list.push(extractToolOutputInfo(payload.output));
            callOutputs.set(callId, list);
          }
        } else if (payloadType === 'tool_search_call' || payloadType === 'local_shell_call') {
          const name = typeof payloadType === 'string' ? payloadType : 'tool_call';
          toolCalls[name] = (toolCalls[name] ?? 0) + 1;
        }
        continue;
      }

      if (line.type === 'event_msg') {
        if (payloadType === 'token_count') {
          const info = asRecord(payload.info);
          const total = info && asRecord(info.total_token_usage);
          if (total) lastTotalUsage = total;
        } else if (payloadType === 'mcp_tool_call_end') {
          const invocation = asRecord(payload.invocation);
          const server = typeof invocation?.server === 'string' ? invocation.server : 'mcp';
          const tool = typeof invocation?.tool === 'string' ? invocation.tool : 'tool';
          const name = `mcp:${server}.${tool}`;
          toolCalls[name] = (toolCalls[name] ?? 0) + 1;
        } else if (payloadType === 'agent_message' && typeof payload.message === 'string' && payload.message.trim()) {
          finalText = payload.message;
        } else if (payloadType === 'task_complete' && typeof payload.last_agent_message === 'string' && payload.last_agent_message.trim()) {
          finalText = payload.last_agent_message;
        } else if (payloadType === 'user_message' && firstUserText === null && typeof payload.message === 'string') {
          firstUserText = payload.message;
        }
      }
    }

    const resolveEffectiveOutput = (callId: string | null): ToolOutputInfo | undefined => {
      if (!callId) return undefined;
      const initialList = callOutputs.get(callId);
      if (!initialList || initialList.length === 0) return undefined;
      const chunks: string[] = [];
      const state: { status: ToolOutputStatus; cellId: string | null } = { status: 'unknown', cellId: null };
      const consumeOutputs = (list: ToolOutputInfo[], fromWait: boolean) => {
        for (const item of list) {
          chunks.push(item.text);
          if (item.cellId) state.cellId = item.cellId;
          if (item.status === 'yielded') {
            state.status = 'yielded';
          } else if (state.status === 'yielded') {
            // Keep an already-yielded cell open across mid-run notify() chunks until an outer terminal event or wait result closes it.
            if ((fromWait || item.outerTerminal) && (item.status === 'confirmed' || item.status === 'failed')) {
              state.status = item.status;
            }
          } else if (item.status === 'confirmed' || item.status === 'failed') {
            state.status = item.status;
          } else {
            state.status = 'unknown';
          }
        }
      };
      consumeOutputs(initialList, false);
      if (state.status === 'yielded' && state.cellId) {
        const visitedCells = new Set<string>();
        while (state.status === 'yielded' && state.cellId && !visitedCells.has(state.cellId)) {
          visitedCells.add(state.cellId);
          const waits = waitCallsByCellId.get(state.cellId) ?? [];
          let advanced = false;
          for (const waitCallId of waits) {
            const waitList = callOutputs.get(waitCallId);
            if (!waitList || waitList.length === 0) continue;
            consumeOutputs(waitList, true);
            advanced = true;
            if (state.status !== 'yielded') break;
          }
          if (!advanced) break;
        }
      }
      return { status: state.status === 'yielded' ? 'unknown' : state.status, text: chunks.join('\n'), cellId: state.cellId, outerTerminal: state.status === 'confirmed' || state.status === 'failed' };
    };

    const patchOutcomes: AmbientPatchOutcomes = { attempted: 0, confirmed: 0, failed: 0, unknown: 0 };
    for (const entry of pendingPatches) {
      const output = resolveEffectiveOutput(entry.callId);
      const confirmedOut = output ? extractConfirmedPatchOutputFiles(output.text, entry.cwd, entry.workspaceRoot) : { files: new Map<string, string>(), blocks: 0 };
      const patchFailureCount = output ? (output.text.match(/apply_patch verification failed|patch failed/gi) ?? []).length : 0;
      const entryAttempted = Math.max(entry.patchCount, confirmedOut.blocks + patchFailureCount);
      patchOutcomes.attempted += entryAttempted;

      if (!output || output.status === 'unknown' || output.status === 'yielded') {
        // Recover any patch explicitly confirmed or explicitly failed in earlier chunks while keeping unfinished patches unknown.
        if (confirmedOut.blocks > 0) {
          for (const [k, v] of confirmedOut.files.entries()) files.set(k, v);
          patchOutcomes.confirmed += confirmedOut.blocks;
        }
        const remaining = Math.max(0, entryAttempted - confirmedOut.blocks);
        const failedRem = Math.min(remaining, patchFailureCount);
        patchOutcomes.failed += failedRem;
        patchOutcomes.unknown += remaining - failedRem;
        continue;
      }

      if (output.status === 'confirmed') {
        if (confirmedOut.blocks > 0) {
          // Prefer patch-specific completion evidence from output (drops skipped branches & recovers dynamic filenames).
          for (const [k, v] of confirmedOut.files.entries()) files.set(k, v);
          patchOutcomes.confirmed += confirmedOut.blocks;
          const remaining = entryAttempted - confirmedOut.blocks;
          if (remaining > 0) {
            const failedRem = Math.min(remaining, patchFailureCount);
            patchOutcomes.failed += failedRem;
            patchOutcomes.unknown += remaining - failedRem;
          }
          continue;
        }
        if (entry.kind === 'exec' && entry.conditionalPatch) {
          // Conditional exec without patch-specific output evidence cannot prove which branch ran.
          patchOutcomes.unknown += entryAttempted;
          continue;
        }
        for (const [k, v] of entry.candidateFiles.entries()) files.set(k, v);
        patchOutcomes.confirmed += entryAttempted;
        continue;
      }

      // Failed terminal output
      if (entry.kind === 'direct') {
        patchOutcomes.failed += entryAttempted;
        continue;
      }
      if (confirmedOut.blocks > 0) {
        for (const [k, v] of confirmedOut.files.entries()) files.set(k, v);
        patchOutcomes.confirmed += confirmedOut.blocks;
        const remaining = entryAttempted - confirmedOut.blocks;
        if (remaining > 0) {
          const failedRem = Math.min(remaining, patchFailureCount);
          patchOutcomes.failed += failedRem;
          patchOutcomes.unknown += remaining - failedRem;
        }
      } else if (entry.totalToolsInCall === 1 && entryAttempted === 1 && patchFailureCount > 0) {
        patchOutcomes.failed += 1;
      } else {
        const failedRem = Math.min(entryAttempted, patchFailureCount);
        patchOutcomes.failed += failedRem;
        patchOutcomes.unknown += entryAttempted - failedRem;
      }
    }

    // Map only the latest cumulative object; overlapping splits cannot reconstruct its total.
    const usage: AmbientUsage = {
      input_tokens: ambientTokenCount(lastTotalUsage?.input_tokens),
      output_tokens: ambientTokenCount(lastTotalUsage?.output_tokens),
      cache_read_input_tokens: ambientTokenCount(lastTotalUsage?.cached_input_tokens),
      cache_creation_input_tokens: null,
      total_tokens: ambientTokenCount(lastTotalUsage?.total_tokens),
    };
    const notes = ['codex uses latest cumulative token_count.info.total_token_usage; only valid reported total_tokens is authoritative; cache-creation split unavailable (recorded null).'];
    if (!lastTotalUsage) notes.push('no codex token_count event found with a cumulative usage snapshot; token usage recorded null.');
    else if (usage.total_tokens === null) notes.push('codex latest cumulative total_tokens unavailable; no split fallback.');
    if (inferredExecTools) notes.push('codex exec custom_tool_call inner tool counts inferred from exec source text.');
    if (patchOutcomes.failed > 0) notes.push('omitted failed apply_patch target(s) from files_touched.');
    if (patchOutcomes.unknown > 0) notes.push('omitted unconfirmed apply_patch target(s) from files_touched (no completion output or ambiguous outer exec failure).');

    stamps.sort();
    const observed: AmbientObserved = {
      assistant_turns: assistantTurns,
      user_events: userEvents,
      started_at: stamps[0] ?? null,
      ended_at: stamps[stamps.length - 1] ?? null,
      usage,
      tool_calls: toolCalls,
      tool_count_fidelity: inferredExecTools ? 'inferred_from_exec_source' : 'direct',
      files_touched: filesMapToList(files),
      ...(patchOutcomes.attempted > 0 ? { patch_outcomes: patchOutcomes } : {}),
      final_message_digest: finalText ? digestText(finalText) : null,
      final_message_claim_words: claimWords(finalText),
      notes,
    };
    return { observed, adapter: 'codex-rollout', command: 'codex-session', intent: firstUserText };
  },
};

function textFromContentBlocks(content: unknown, separator = ''): string | null {
  const text: string[] = [];
  for (const block of asArray(content)) {
    const blockRecord = asRecord(block);
    if (!blockRecord) continue;
    if ((blockRecord.type === 'output_text' || blockRecord.type === 'input_text' || blockRecord.type === 'text') && typeof blockRecord.text === 'string') {
      text.push(blockRecord.text);
    }
  }
  return text.length > 0 ? text.join(separator) : null;
}

function addCodexCallFiles(
  rawArguments: unknown,
  files: ObservedFileMap,
  eventCwd: string | null = null,
  allowPatch = false,
  workspaceRootCwd: string | null = eventCwd,
): void {
  if (typeof rawArguments === 'object' && rawArguments !== null) {
    addFilePathsFromObject(rawArguments, files, eventCwd, allowPatch, workspaceRootCwd);
    return;
  }
  if (typeof rawArguments !== 'string' || !rawArguments.trim()) return;
  try {
    addFilePathsFromObject(JSON.parse(rawArguments), files, eventCwd, allowPatch, workspaceRootCwd);
  } catch {
    if (allowPatch) addPatchFilePaths(rawArguments, files, eventCwd, workspaceRootCwd);
  }
}

// --- jsonl-generic: best-effort fallback ---
// Counts lines/roles/timestamps only; clearly marked lower-fidelity in observed.notes.
// Recognizes common role fields (role, type) and any usage.*token* numbers if present.
const genericParser: CaptureParser = {
  format: 'jsonl-generic',
  sniff(parsed) {
    return parsed.lines.length > 0 ? 0.1 : 0;
  },
  extract(parsed, _runId) {
    const stamps: string[] = [];
    let assistantTurns = 0;
    let userEvents = 0;
    let firstUserContent: unknown = null;
    for (const line of parsed.lines) {
      for (const key of ['timestamp', 'time', 'ts']) {
        if (typeof line[key] === 'string') { stamps.push(line[key] as string); break; }
      }
      const role = roleOf(line);
      if (role === 'assistant') assistantTurns += 1;
      else if (role === 'user') {
        userEvents += 1;
        if (firstUserContent === null) firstUserContent = line.content ?? line.message ?? line.text ?? null;
      }
    }
    stamps.sort();
    const observed: AmbientObserved = {
      assistant_turns: assistantTurns,
      user_events: userEvents,
      started_at: stamps[0] ?? null,
      ended_at: stamps[stamps.length - 1] ?? null,
      usage: { input_tokens: null, output_tokens: null, cache_creation_input_tokens: null, cache_read_input_tokens: null },
      tool_calls: {},
      tool_count_fidelity: 'unavailable',
      files_touched: [],
      final_message_digest: null,
      final_message_claim_words: [],
      notes: [
        'jsonl-generic best-effort extraction: line/role/timestamp counts only; tokens, tool census, and files are not available at this fidelity.',
        `parsed ${parsed.lines.length} json line(s).`,
      ],
    };
    return { observed, adapter: 'jsonl-generic', command: 'generic-session', intent: firstUserContent };
  },
};

function roleOf(line: Record<string, unknown>): string | null {
  if (typeof line.role === 'string') return line.role;
  const message = asRecord(line.message);
  if (message && typeof message.role === 'string') return message.role;
  if (line.type === 'assistant' || line.type === 'user') return line.type;
  return null;
}

const PARSERS: Record<CaptureFormat, CaptureParser> = {
  'claude-code': claudeCodeParser,
  codex: codexParser,
  'jsonl-generic': genericParser,
};

export class CaptureUsageError extends Error {}

export function isCaptureFormat(value: string): value is CaptureFormat {
  return (CAPTURE_FORMATS as readonly string[]).includes(value);
}

/**
 * Sniff the transcript format from parsed lines. Returns the best-confidence concrete
 * parser (claude-code | codex). Throws CaptureUsageError on ambiguity so the caller can
 * tell the user to pass --from; the generic fallback is never auto-selected by detection.
 */
export function detectFormat(parsed: ParsedLines): CaptureFormat {
  const scored = [claudeCodeParser, codexParser]
    .map((parser) => ({ format: parser.format, score: parser.sniff(parsed) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score);
  if (scored.length === 0) {
    throw new CaptureUsageError('Could not detect transcript format. Pass --from <claude-code|codex|jsonl-generic>.');
  }
  if (scored.length > 1 && scored[0].score === scored[1].score) {
    throw new CaptureUsageError('Transcript format is ambiguous between claude-code and codex. Pass --from to disambiguate.');
  }
  return scored[0].format;
}

export interface CaptureOptions {
  transcriptPath: string;
  format?: CaptureFormat;
  detect?: boolean;
  sessionId?: string;
  rawText?: string;
}

/**
 * Pure capture: read + parse + normalize a transcript into a CaptureResult.
 * Throws CaptureUsageError for usage problems (missing/unreadable transcript, ambiguous
 * detection, no --from/--detect). Never writes; the CLI layer owns output + exit codes.
 */
export function captureRecord(options: CaptureOptions): CaptureResult {
  const raw = options.rawText ?? readTranscript(options.transcriptPath);
  const parsed = parseJsonl(raw);

  let format = options.format;
  let detected = false;
  if (options.detect || !format) {
    if (format && !options.detect) {
      // explicit --from wins
    } else {
      format = detectFormat(parsed);
      detected = true;
    }
  }
  if (!format) {
    throw new CaptureUsageError('Specify --from <claude-code|codex|jsonl-generic> or pass --detect.');
  }

  const runId = deriveRunId(options.transcriptPath, options.sessionId);
  const parser = PARSERS[format];
  const { observed, adapter, command, intent } = parser.extract(parsed, runId);
  if (parsed.malformed > 0) {
    observed.notes.push(`tolerated ${parsed.malformed} malformed/non-object json line(s).`);
  }
  const record = buildTranscriptWorkRecord({ runId, adapter, command, intent: redactUnknown(intent), observed });
  return { record, format, detected };
}

const REPORT_MAX_STRING = 180;
const REPORT_MAX_ITEMS = 25;
const REPORT_MAX_SAMPLES = 8;
const REPORT_AUTHORITY_BOUNDARY = 'observed transcript evidence only; not approval, correctness certification, retry authorization, execution authority, or spawn authority.';
const ANSI_OSC_PATTERN = /\u001B\][^\u0007]*(?:\u0007|\u001B\\)/g;
const ANSI_CSI_PATTERN = /\u001B\[[0-?]*[ -/]*[@-~]/g;
const ANSI_SINGLE_PATTERN = /\u001B[@-_]/g;
const CONTROL_PATTERN = /[\u0000-\u001F\u007F-\u009F]/g;
const SAFE_SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const SAFE_TOOL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/;
const SAFE_RELATIVE_PATH_PATTERN = /^(?!\.{1,2}(?:\/|$))(?!\/)(?!\\)(?![A-Za-z]:)(?!.*(?:^|\/)\.{1,2}(?:\/|$))[A-Za-z0-9._/@+ '-][A-Za-z0-9._/@+ '-]{0,179}$/;
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;
const ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const ALLOWED_SOURCES = new Set(['transcript-extraction', 'ambient-postflight']);
const ALLOWED_STATES = new Set(['observed', 'created', 'ready', 'waiting_on_human', 'running', 'completed', 'failed', 'blocked']);
const ALLOWED_ADAPTERS = new Set(['claude-code-transcript', 'codex-rollout', 'jsonl-generic', 'codex', 'claude-code', 'ambient-postflight']);
const ALLOWED_RUNTIME_STATUSES = new Set([...ALLOWED_STATES, 'complete']);
const ALLOWED_MARKER_STATES = new Set([...ALLOWED_RUNTIME_STATUSES]);

function stripTerminalControls(text: string): string {
  return text
    .replace(ANSI_OSC_PATTERN, '')
    .replace(ANSI_CSI_PATTERN, '')
    .replace(ANSI_SINGLE_PATTERN, '')
    .replace(CONTROL_PATTERN, '');
}

export function sanitizeReportString(value: unknown, maxLength = REPORT_MAX_STRING): string {
  const raw = String(value ?? '');
  const preRedacted = redactSecrets(raw);
  const normalizedRaw = stripTerminalControls(raw);
  const postRedacted = redactSecrets(normalizedRaw);
  const displaySource = postRedacted !== normalizedRaw ? postRedacted : stripTerminalControls(preRedacted);
  const display = redactSecrets(displaySource).replace(CONTROL_PATTERN, ' | ').replace(/\s+/g, ' ').trim();
  if (display.length <= maxLength) return display;
  return `${display.slice(0, Math.max(0, maxLength - 15))}...[truncated]`;
}

function failAmbientRecord(message: string): never {
  throw new CaptureUsageError(`Invalid ambient record: ${sanitizeReportString(message, 260)}`);
}

function requireRecord(value: unknown, path: string): Record<string, unknown> {
  const record = asRecord(value);
  if (!record) failAmbientRecord(`${path} must be an object`);
  return record;
}

function requireStringField(record: Record<string, unknown>, key: string, path: string): string {
  const value = record[key];
  if (typeof value !== 'string' || value.length === 0) failAmbientRecord(`${path}.${key} must be a non-empty string`);
  return value;
}

function optionalBooleanField(record: Record<string, unknown>, key: string, path: string, warnings: string[]): boolean | null {
  if (!Object.prototype.hasOwnProperty.call(record, key)) {
    warnings.push(`${path}.${key} unavailable.`);
    return null;
  }
  const value = record[key];
  if (typeof value !== 'boolean') failAmbientRecord(`${path}.${key} must be boolean`);
  return value;
}

function optionalStringOrNullField(record: Record<string, unknown>, key: string, path: string, warnings: string[]): string | null {
  if (!Object.prototype.hasOwnProperty.call(record, key)) {
    warnings.push(`${path}.${key} unavailable.`);
    return null;
  }
  const value = record[key];
  if (value === null) {
    warnings.push(`${path}.${key} unavailable.`);
    return null;
  }
  if (typeof value !== 'string') failAmbientRecord(`${path}.${key} must be string or null`);
  return sanitizeReportString(value);
}

function optionalRawStringOrNullField(record: Record<string, unknown>, key: string, path: string, warnings: string[]): string | null {
  if (!Object.prototype.hasOwnProperty.call(record, key)) {
    warnings.push(`${path}.${key} unavailable.`);
    return null;
  }
  const value = record[key];
  if (value === null) {
    warnings.push(`${path}.${key} unavailable.`);
    return null;
  }
  if (typeof value !== 'string') failAmbientRecord(`${path}.${key} must be string or null`);
  return value;
}

function optionalNumberOrNullField(record: Record<string, unknown>, key: string, path: string, warnings: string[]): number | null {
  if (!Object.prototype.hasOwnProperty.call(record, key)) {
    warnings.push(`${path}.${key} unavailable.`);
    return null;
  }
  const value = record[key];
  if (value === null) {
    warnings.push(`${path}.${key} unavailable.`);
    return null;
  }
  const count = ambientTokenCount(value);
  if (count === null) failAmbientRecord(`${path}.${key} must be a non-negative integer or null`);
  return count;
}

function optionalCountField(record: Record<string, unknown>, key: string, path: string, warnings: string[]): number | null {
  return optionalNumberOrNullField(record, key, path, warnings);
}

function validateUsage(value: unknown, warnings: string[]): Record<string, number | null> {
  const keys = ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'total_tokens'];
  if (value === undefined) {
    warnings.push('observed.usage unavailable.');
    return Object.fromEntries(keys.map((key) => [key, null])) as Record<string, number | null>;
  }
  const usage = requireRecord(value, 'observed.usage');
  return Object.fromEntries(keys.map((key) => [key, optionalNumberOrNullField(usage, key, 'observed.usage', warnings)])) as Record<string, number | null>;
}

function validateToolCalls(value: unknown, warnings: string[]): Array<{ name: string; count: number }> {
  if (value === undefined) {
    warnings.push('observed.tool_calls unavailable.');
    return [];
  }
  const toolCalls = requireRecord(value, 'observed.tool_calls');
  const suppressed = { count: 0, calls: 0 };
  const entries = Object.entries(toolCalls).flatMap(([name, count]) => {
    if (typeof count !== 'number' || !Number.isFinite(count) || !Number.isInteger(count) || count < 0) {
      failAmbientRecord('observed.tool_calls entries must use non-negative integer counts');
    }
    const normalized = normalizeToolName(name);
    if (!normalized) {
      suppressed.count += 1;
      suppressed.calls += count;
      return [];
    }
    return [{ name: normalized, count }];
  }).sort((a, b) => a.name.localeCompare(b.name));
  if (suppressed.count > 0) warnings.push(`tool names suppressed: ${suppressed.count} entr${suppressed.count === 1 ? 'y' : 'ies'} / ${suppressed.calls} call(s).`);
  if (entries.length > REPORT_MAX_ITEMS) warnings.push(`observed.tool_calls truncated to ${REPORT_MAX_ITEMS} entries.`);
  return entries.slice(0, REPORT_MAX_ITEMS);
}

function validateStringList(value: unknown, path: string, warnings: string[]): string[] {
  if (value === undefined) {
    warnings.push(`${path} unavailable.`);
    return [];
  }
  if (!Array.isArray(value)) failAmbientRecord(`${path} must be an array`);
  const out = value.map((item, index) => {
    if (typeof item !== 'string') failAmbientRecord(`${path}[${index}] must be a string`);
    return sanitizeReportString(item);
  });
  if (out.length > REPORT_MAX_ITEMS) warnings.push(`${path} truncated to ${REPORT_MAX_ITEMS} entries.`);
  return out.slice(0, REPORT_MAX_ITEMS);
}

function hashLabel(prefix: string, value: string): string {
  return `${prefix}-${createHash('sha256').update(value).digest('hex').slice(0, 12)}`;
}

function normalizeSessionId(value: string, warnings: string[]): string {
  const stripped = stripTerminalControls(value).trim();
  const redacted = redactSecrets(stripped);
  if (redacted === stripped && SAFE_SESSION_ID_PATTERN.test(stripped)) return stripped;
  warnings.push('record session id normalized to a verifier-owned label.');
  return hashLabel('unsafe-session', value);
}

function normalizeAllowlisted(value: string, allowed: Set<string>, fallback: string, warning: string, warnings: string[]): string {
  const stripped = stripTerminalControls(value).trim();
  if (allowed.has(stripped)) return stripped;
  warnings.push(warning);
  return fallback;
}

function normalizeToolName(value: string): string | null {
  const stripped = stripTerminalControls(value).trim();
  const redacted = redactSecrets(stripped);
  if (redacted !== stripped) return null;
  if (!SAFE_TOOL_NAME_PATTERN.test(stripped)) return null;
  return stripped;
}

function normalizeTimestamp(value: string | null, field: string, warnings: string[]): string | null {
  if (value === null) return null;
  const stripped = stripTerminalControls(value).trim();
  if (!ISO_UTC_PATTERN.test(stripped) || Number.isNaN(Date.parse(stripped))) {
    warnings.push(`${field} unavailable: invalid timestamp.`);
    return null;
  }
  return stripped;
}

function normalizeDigest(value: unknown, warnings: string[]): string | null {
  if (value === undefined || value === null) {
    warnings.push('observed.final_message_digest unavailable.');
    return null;
  }
  if (typeof value !== 'string') failAmbientRecord('observed.final_message_digest must be string or null');
  const stripped = stripTerminalControls(value).trim();
  if (SHA256_HEX_PATTERN.test(stripped)) return stripped;
  warnings.push('observed.final_message_digest unavailable: invalid digest shape.');
  return null;
}

function normalizeFailureCode(value: string | null, warnings: string[]): string | null {
  if (value === null) return null;
  const stripped = stripTerminalControls(value).trim();
  if (!stripped) return null;
  warnings.push('runtime.failureCode suppressed; failure presence recorded without record-authored prose.');
  return 'failure-recorded';
}

function normalizeMarkerState(value: string | null, warnings: string[]): string | null {
  if (value === null) return null;
  return normalizeAllowlisted(value, ALLOWED_MARKER_STATES, 'unrecognized-marker-state', 'runtime.markerState unrecognized.', warnings);
}

function normalizeFiles(value: unknown, warnings: string[]): AmbientTrustReport['transcript_observed']['files_touched'] {
  if (value === undefined) {
    warnings.push('observed.files_touched unavailable.');
    return { count: 0, samples: [], redacted_local_path_count: 0, suppressed_count: 0, truncated: false };
  }
  if (!Array.isArray(value)) failAmbientRecord('observed.files_touched must be an array');
  const samples: string[] = [];
  let redacted = 0;
  let suppressed = 0;
  for (const [index, item] of value.entries()) {
    if (typeof item !== 'string') failAmbientRecord(`observed.files_touched[${index}] must be a string`);
    const stripped = stripTerminalControls(item);
    const secretRedacted = redactSecrets(stripped);
    if (!stripped.trim() || secretRedacted !== stripped || secretRedacted.includes('/[local-path-redacted]')) {
      redacted += 1;
      continue;
    }
    if (stripped !== stripped.trim()) {
      suppressed += 1;
      continue;
    }
    if (/^[A-Za-z]:[\\/]/.test(stripped) || /^(?:\/|\\)/.test(stripped) || stripped.includes('\\')) {
      suppressed += 1;
      continue;
    }
    if (!SAFE_RELATIVE_PATH_PATTERN.test(stripped)) {
      suppressed += 1;
      continue;
    }
    if (!samples.includes(stripped) && samples.length < REPORT_MAX_SAMPLES) samples.push(stripped);
  }
  if (redacted > 0) warnings.push(`file paths redacted: ${redacted}.`);
  if (suppressed > 0) warnings.push(`file paths suppressed: ${suppressed}.`);
  const truncated = samples.length < (value.length - redacted - suppressed);
  if (truncated) warnings.push(`observed.files_touched samples truncated to ${REPORT_MAX_SAMPLES}.`);
  return { count: value.length, samples, redacted_local_path_count: redacted, suppressed_count: suppressed, truncated };
}

function normalizeToolCountFidelity(
  observed: Record<string, unknown> | null,
  adapter: string,
  warnings: string[],
): 'direct' | 'inferred_from_exec_source' | 'unavailable' {
  if (!observed) return 'unavailable';
  const raw = observed.tool_count_fidelity;
  if (adapter === 'jsonl-generic') {
    if (raw !== undefined && raw !== 'unavailable') warnings.push('observed.tool_count_fidelity unsupported for jsonl-generic.');
    return 'unavailable';
  }
  if (raw === 'inferred_from_exec_source' || raw === 'direct' || raw === 'unavailable') return raw;
  if (raw !== undefined) warnings.push('observed.tool_count_fidelity unrecognized.');
  return 'unavailable';
}

function normalizePatchOutcomes(observed: Record<string, unknown> | null, warnings: string[]): AmbientPatchOutcomes | null {
  if (!observed || !Object.prototype.hasOwnProperty.call(observed, 'patch_outcomes') || observed.patch_outcomes === undefined || observed.patch_outcomes === null) {
    return null;
  }
  const rec = requireRecord(observed.patch_outcomes, 'observed.patch_outcomes');
  const readInt = (key: keyof AmbientPatchOutcomes): number => {
    const val = ambientTokenCount(rec[key]);
    if (val === null) failAmbientRecord(`observed.patch_outcomes.${key} must be a non-negative integer`);
    return val;
  };
  const outcomes: AmbientPatchOutcomes = {
    attempted: readInt('attempted'),
    confirmed: readInt('confirmed'),
    failed: readInt('failed'),
    unknown: readInt('unknown'),
  };
  if (outcomes.confirmed + outcomes.failed + outcomes.unknown !== outcomes.attempted) {
    failAmbientRecord('observed.patch_outcomes confirmed + failed + unknown must equal attempted');
  }
  if (outcomes.unknown > 0) {
    warnings.push(`unconfirmed patch edits: ${outcomes.unknown} attempted patch(es) lacked completion output or failed in a multi-step exec.`);
  }
  return outcomes;
}

function fidelityNotes(input: {
  observed: Record<string, unknown> | null;
  tokenAvailability: 'available' | 'unavailable';
  sessionSpanAvailable: boolean;
  digest: string | null;
  files: AmbientTrustReport['transcript_observed']['files_touched'];
  toolCountFidelity: 'direct' | 'inferred_from_exec_source' | 'unavailable';
  patchOutcomes: AmbientPatchOutcomes | null;
  warnings: string[];
}): string[] {
  const notes: string[] = [];
  if (input.toolCountFidelity === 'inferred_from_exec_source') notes.push('tool-counts-inferred-from-exec-source');
  if (input.patchOutcomes && input.patchOutcomes.unknown > 0) notes.push(`patch-edits-unconfirmed=${input.patchOutcomes.unknown}`);
  if (input.patchOutcomes && input.patchOutcomes.failed > 0) notes.push(`patch-edits-failed=${input.patchOutcomes.failed}`);
  if (!input.observed) notes.push('transcript-observed-facts-unavailable');
  if (input.tokenAvailability === 'unavailable') notes.push('token-usage-unavailable');
  if (!input.sessionSpanAvailable) notes.push('session-span-unavailable');
  if (!input.digest) notes.push('final-message-digest-unavailable');
  if (input.files.redacted_local_path_count > 0) notes.push(`file-paths-redacted=${input.files.redacted_local_path_count}`);
  if (input.files.suppressed_count > 0) notes.push(`file-paths-suppressed=${input.files.suppressed_count}`);
  const rawNotes = input.observed?.notes;
  if (Array.isArray(rawNotes) && rawNotes.length > 0) notes.push(`record-authored-notes-suppressed=${rawNotes.length}`);
  const suppressedTools = input.warnings.find((warning) => warning.startsWith('tool names suppressed:'));
  if (suppressedTools) notes.push('tool-names-suppressed');
  return notes.length > 0 ? notes : ['high-fidelity-transcript-summary'];
}

function sourceBoundary(source: string, observedAvailable: boolean, warnings: string[]): string {
  if (source === 'transcript-extraction') return 'transcript-observed facts are available.';
  if (source === 'ambient-postflight' && !observedAvailable) return 'postflight runtime receipt only; transcript-observed facts are unavailable.';
  if (source === 'ambient-postflight') return 'postflight runtime receipt with transcript-observed facts present.';
  warnings.push('record source unrecognized.');
  return 'unrecognized source; source-specific fidelity is not assumed.';
}

export function buildAmbientTrustReport(value: unknown, label = 'ambient record'): AmbientTrustReport {
  const warnings: string[] = [];
  const record = requireRecord(value, 'record');
  const schema = requireStringField(record, 'schema', 'record');
  if (schema !== AMBIENT_WORK_RECORD_SCHEMA) failAmbientRecord(`record.schema must be ${AMBIENT_WORK_RECORD_SCHEMA}`);
  const runId = requireStringField(record, 'runId', 'record');
  const rawSource = requireStringField(record, 'source', 'record');
  const source = normalizeAllowlisted(rawSource, ALLOWED_SOURCES, 'unrecognized-source', 'record source unrecognized.', warnings);
  const state = normalizeAllowlisted(requireStringField(record, 'state', 'record'), ALLOWED_STATES, 'unrecognized-state', 'record state unrecognized.', warnings);
  const runtime = requireRecord(record.runtime, 'runtime');
  const runtimeTokenTotal = optionalNumberOrNullField(runtime, 'tokenTotal', 'runtime', warnings);
  const observedRaw = record.observed;
  const observedPresent = Object.prototype.hasOwnProperty.call(record, 'observed');
  const observed = asRecord(observedRaw);
  if (observedPresent && !observed) failAmbientRecord('observed must be an object when present');
  if (source === 'transcript-extraction' && !observed) failAmbientRecord('source transcript-extraction requires observed object');
  if (source === 'transcript-extraction' && observed && !['assistant_turns', 'user_events', 'usage', 'tool_calls', 'files_touched', 'notes'].every((key) => Object.prototype.hasOwnProperty.call(observed, key))) failAmbientRecord('source transcript-extraction requires complete observed transcript facts');

  const observedUsage = observed ? validateUsage(observed.usage, warnings) : validateUsage(undefined, warnings);
  const tokenAvailability = Object.values(observedUsage).some((item) => typeof item === 'number') ? 'available' : 'unavailable';
  if (tokenAvailability === 'unavailable') warnings.push('observed token usage unavailable.');

  const startedAt = observed ? normalizeTimestamp(optionalRawStringOrNullField(observed, 'started_at', 'observed', warnings), 'observed.started_at', warnings) : null;
  const endedAt = observed ? normalizeTimestamp(optionalRawStringOrNullField(observed, 'ended_at', 'observed', warnings), 'observed.ended_at', warnings) : null;
  const filesTouched = observed ? normalizeFiles(observed.files_touched, warnings) : normalizeFiles(undefined, warnings);
  const digest = observed ? normalizeDigest(observed.final_message_digest, warnings) : null;
  const adapter = normalizeAllowlisted(requireStringField(runtime, 'adapter', 'runtime'), ALLOWED_ADAPTERS, 'unrecognized-adapter', 'runtime.adapter unrecognized.', warnings);
  const toolCountFidelity = normalizeToolCountFidelity(observed, adapter, warnings);
  const patchOutcomes = normalizePatchOutcomes(observed, warnings);
  const sessionSpanAvailable = Boolean(startedAt && endedAt);
  const report: AmbientTrustReport = {
    label: sanitizeReportString(label),
    schema,
    session_id: normalizeSessionId(runId, warnings),
    source,
    state,
    runtime: {
      adapter,
      spawned: optionalBooleanField(runtime, 'spawned', 'runtime', warnings),
      status: normalizeAllowlisted(requireStringField(runtime, 'status', 'runtime'), ALLOWED_RUNTIME_STATUSES, 'unrecognized-status', 'runtime.status unrecognized.', warnings),
      failure_code: normalizeFailureCode(optionalRawStringOrNullField(runtime, 'failureCode', 'runtime', warnings), warnings),
      marker_state: normalizeMarkerState(optionalRawStringOrNullField(runtime, 'markerState', 'runtime', warnings), warnings),
      token_total: runtimeTokenTotal,
      token_availability: typeof runtimeTokenTotal === 'number' ? 'available' : 'unavailable',
    },
    transcript_observed: {
      available: Boolean(observed),
      assistant_turns: observed ? optionalCountField(observed, 'assistant_turns', 'observed', warnings) : null,
      user_events: observed ? optionalCountField(observed, 'user_events', 'observed', warnings) : null,
      tool_census: observed ? validateToolCalls(observed.tool_calls, warnings) : [],
      tool_count_fidelity: toolCountFidelity,
      files_touched: filesTouched,
      patch_outcomes: patchOutcomes,
      usage: observedUsage,
      token_availability: tokenAvailability,
      session_span: { started_at: startedAt, ended_at: endedAt, available: sessionSpanAvailable },
      final_message_digest: digest,
      fidelity_notes: [],
    },
    warnings,
    boundary: {
      authority: REPORT_AUTHORITY_BOUNDARY,
      source: '',
    },
  };
  report.transcript_observed.fidelity_notes = fidelityNotes({ observed, tokenAvailability, sessionSpanAvailable, digest, files: filesTouched, toolCountFidelity, patchOutcomes, warnings });
  report.boundary.source = sourceBoundary(source, report.transcript_observed.available, report.warnings);
  return report;
}

export function verifyAmbientRecordText(rawText: string, label = 'ambient record'): AmbientTrustReport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new CaptureUsageError(`Malformed ambient record JSON in ${sanitizeReportString(label)}: ${sanitizeReportString(reason, 220)}`);
  }
  return buildAmbientTrustReport(parsed, label);
}

function availability(value: string | number | boolean | null): string {
  if (value === null) return 'unavailable';
  return String(value);
}

export function renderAmbientTrustReport(report: AmbientTrustReport): string {
  const toolSummary = report.transcript_observed.tool_census.length > 0
    ? report.transcript_observed.tool_census.map((entry) => `${entry.name}=${entry.count}`).join(', ')
    : 'none observed';
  const fileSummary = report.transcript_observed.files_touched;
  const filesSummary = [
    `count=${fileSummary.count}`,
    fileSummary.samples.length > 0 ? `samples=${fileSummary.samples.join(', ')}` : 'samples=none',
    `redacted_local_paths=${fileSummary.redacted_local_path_count}`,
    `suppressed=${fileSummary.suppressed_count}`,
    `truncated=${fileSummary.truncated}`,
  ].join('; ');
  const usageSummary = Object.entries(report.transcript_observed.usage)
    .map(([key, value]) => `${key}=${availability(value)}`)
    .join(', ');
  const notes = report.transcript_observed.fidelity_notes.length > 0 ? report.transcript_observed.fidelity_notes : ['none'];
  const warnings = report.warnings.length > 0 ? report.warnings : ['none'];
  return [
    'Ambient record trust report',
    `Record: ${report.label}`,
    `Schema: ${report.schema}`,
    `Source: ${report.source}`,
    `Session id: ${report.session_id}`,
    `State: ${report.state}`,
    `Runtime: adapter=${report.runtime.adapter}; status=${report.runtime.status}; spawned=${availability(report.runtime.spawned)}; failure=${availability(report.runtime.failure_code)}; marker=${availability(report.runtime.marker_state)}; tokenTotal=${availability(report.runtime.token_total)}; tokenAvailability=${report.runtime.token_availability}`,
    `Transcript-observed facts: ${report.transcript_observed.available ? 'available' : 'unavailable'}`,
    `Assistant turns: ${availability(report.transcript_observed.assistant_turns)}`,
    `User events: ${availability(report.transcript_observed.user_events)}`,
    `Tool-call census: ${toolSummary}`,
    `Files touched: ${filesSummary}`,
    `Usage: ${usageSummary}; tokenAvailability=${report.transcript_observed.token_availability}`,
    `Session span: started=${availability(report.transcript_observed.session_span.started_at)}; ended=${availability(report.transcript_observed.session_span.ended_at)}; available=${report.transcript_observed.session_span.available}`,
    `Final-message digest: ${availability(report.transcript_observed.final_message_digest)}`,
    `Fidelity notes: ${notes.join(' | ')}`,
    `Warnings: ${warnings.join(' | ')}`,
    `Authority boundary: ${report.boundary.authority}`,
    `Source boundary: ${report.boundary.source}`,
  ].join('\n');
}

function readTranscript(transcriptPath: string): string {
  if (!transcriptPath || !transcriptPath.trim()) {
    throw new CaptureUsageError('Missing --transcript <path>.');
  }
  const resolved = isAbsolute(transcriptPath) ? transcriptPath : resolve(process.cwd(), transcriptPath);
  if (!existsSync(resolved)) {
    throw new CaptureUsageError(`Transcript not found: ${transcriptPath}`);
  }
  try {
    return readFileSync(resolved, 'utf8');
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new CaptureUsageError(`Could not read transcript: ${reason}`);
  }
}

function deriveRunId(transcriptPath: string, sessionId?: string): string {
  if (sessionId && sessionId.trim()) return sessionId.trim();
  const base = basename(transcriptPath || 'session').replace(/\.jsonl$/i, '');
  return base || 'session';
}

/**
 * Default output path for a captured record. Inside an .osc repo it lands under
 * .osc/state/ambient/<runId>.json, which is covered by the scaffolded .osc/.gitignore;
 * otherwise it lands next to cwd.
 */
export function defaultOutPath(repoRoot: string, runId: string): string {
  const safeRunId = runId.replace(/[^A-Za-z0-9._-]/g, '_') || 'session';
  return existsSync(resolve(repoRoot, '.osc'))
    ? `.osc/state/ambient/${safeRunId}.json`
    : `${safeRunId}.ambient-record.json`;
}

/**
 * Write a captured record. `out` may be absolute or relative.
 * - When it is inside repoRoot, the repo-safe writer is used (refuses .. escapes
 *   and symlinked components); this covers the default and relative-path cases.
 * - When `explicit` is true and the path is OUTSIDE the repo (e.g. `--out /tmp/x`),
 *   it is the user's deliberate choice and is written without following a final symlink.
 *   The default path is never `explicit`, so it can never silently escape the repo.
 * Returns the absolute path written.
 */
export function writeCaptureRecord(
  repoRoot: string,
  out: string,
  record: Record<string, unknown>,
  explicit = false,
  forbiddenPaths: string[] = [],
): string {
  const root = realOrResolve(resolve(repoRoot));
  const absolute = captureOutputPath(root, out);
  const canonicalOutput = realOrResolve(absolute);
  for (const forbiddenPath of forbiddenPaths) {
    const forbiddenAbsolute = realOrResolve(isAbsolute(forbiddenPath) ? resolve(forbiddenPath) : resolve(process.cwd(), forbiddenPath));
    if (canonicalOutput === forbiddenAbsolute) {
      throw new CaptureUsageError('--out must not overwrite --transcript; choose a separate record path.');
    }
  }
  const relativeOut = relative(root, absolute).split('\\').join('/');
  const insideRepo = relativeOut !== '' && relativeOut !== '.' && relativeOut !== '..' && !relativeOut.startsWith('../');
  if (insideRepo) {
    return writeJsonUnder(root, relativeOut, record, 'capture record path');
  }
  if (!explicit) {
    throw new CaptureUsageError(`--out must resolve to a path inside the repository: ${out}`);
  }
  return writeJsonNoFollow(absolute, record);
}

/** Rebase only a repository-root alias; keep every component below it lexical. */
function captureOutputPath(root: string, out: string): string {
  const absolute = isAbsolute(out) ? resolve(out) : resolve(root, out);
  let mapped = absolute;
  // The outermost matching ancestor wins, so a link below the root that points
  // back to the root is still presented to the safe writer as a link.
  for (let parent = dirname(absolute); ; parent = dirname(parent)) {
    if (realOrResolve(parent) === root) mapped = resolve(root, relative(parent, absolute));
    if (parent === dirname(parent)) return mapped;
  }
}

/**
 * Write JSON to an explicit absolute path with O_NOFOLLOW on the final component, so an
 * attacker-planted symlink at the target cannot redirect the write. Parent dirs are
 * created as needed. Used only for an explicit user-chosen --out outside the repo.
 */
function writeJsonNoFollow(absolutePath: string, record: Record<string, unknown>): string {
  mkdirSync(dirname(absolutePath), { recursive: true });
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0);
  let handle: number | null = null;
  try {
    handle = openSync(absolutePath, flags, 0o666);
    writeSync(handle, `${JSON.stringify(record, null, 2)}\n`, undefined, 'utf8');
  } catch (error) {
    if ((error as { code?: string })?.code === 'ELOOP') {
      throw new CaptureUsageError(`--out must not be a symlink: ${absolutePath}`);
    }
    throw error;
  } finally {
    if (handle !== null) closeSync(handle);
  }
  return absolutePath;
}

/** Resolve to a real path when the target (or its nearest existing parent) exists. */
function realOrResolve(path: string): string {
  if (existsSync(path)) return realpathSync.native(path);
  const parent = resolve(path, '..');
  if (parent !== path && existsSync(parent)) return resolve(realpathSync.native(parent), basename(path));
  return resolve(path);
}
