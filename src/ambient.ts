import { createHash } from 'node:crypto';

export const AMBIENT_WORK_RECORD_SCHEMA = 'osc.ambient-work-record.v1';

function nowIso(): string {
  return new Date().toISOString();
}

/** sha256 over a canonical JSON encoding; shared by transcript-extraction records. */
export function ambientDigest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex');
}

/** Token measurements shared by transcript parsers; null means a complete valid measurement is unavailable. */
export interface AmbientUsage {
  input_tokens: number | null;
  output_tokens: number | null;
  cache_creation_input_tokens: number | null;
  cache_read_input_tokens: number | null;
  total_tokens?: number | null;
}

export interface AmbientPatchOutcomes {
  attempted: number;
  confirmed: number;
  failed: number;
  unknown: number;
}

/** Observed facts a transcript parser extracts; mirrors the osc.ambient-work-record.v1 observed block. */
export interface AmbientObserved {
  assistant_turns: number;
  user_events: number;
  started_at: string | null;
  ended_at: string | null;
  usage: AmbientUsage;
  tool_calls: Record<string, number>;
  tool_count_fidelity?: 'direct' | 'inferred_from_exec_source' | 'unavailable';
  files_touched: string[];
  patch_outcomes?: AmbientPatchOutcomes;
  final_message_digest: string | null;
  final_message_claim_words: string[];
  notes: string[];
}

function transcriptTokenTotal(usage: AmbientUsage): number | null {
  // Explicit unavailable/invalid totals block fallback to a disjoint split sum.
  if (Object.prototype.hasOwnProperty.call(usage, 'total_tokens')) return ambientTokenCount(usage.total_tokens);
  const splits = [usage.input_tokens, usage.output_tokens, usage.cache_creation_input_tokens, usage.cache_read_input_tokens].map(ambientTokenCount);
  if (!splits.every((value) => value !== null)) return null;
  return ambientTokenCount(splits.reduce((sum, value) => sum + value, 0));
}

export function ambientTokenCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * Build an osc.ambient-work-record.v1 record from facts a transcript parser observed,
 * with source "transcript-extraction".
 */
export function buildTranscriptWorkRecord(input: {
  runId: string;
  adapter: string;
  command: string;
  intent: unknown;
  observed: AmbientObserved;
  createdAt?: string;
}): Record<string, unknown> {
  const { usage } = input.observed;
  const tokenTotal = transcriptTokenTotal(usage);
  return {
    schema: AMBIENT_WORK_RECORD_SCHEMA,
    runId: input.runId,
    createdAt: input.createdAt ?? nowIso(),
    source: 'transcript-extraction',
    intentDigest: ambientDigest(input.intent ?? null),
    command: input.command,
    state: 'observed',
    runtime: {
      adapter: input.adapter,
      spawned: false,
      status: 'observed',
      failureCode: null,
      markerState: null,
      tokenTotal,
    },
    observed: input.observed,
    artifacts: [],
    evidencePaths: [],
    boundary: {
      worker_authored: false,
      approval: false,
      note: 'Extracted from an observed session transcript; operational history only, not rationale, approval, or correctness.',
    },
  };
}
