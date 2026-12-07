import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(import.meta.dirname, '..');
const maintainedRoots = ['src', 'packages/runtime-omx/src'] as const;
const cleanupBaselineLoc = 20_890;
// Harness command-surface integration deliberately adds maintained backend/router code.
// Controlled runtime parity deliberately adds one bounded adapter launcher and Codex review hardening; keep the cap explicit so future growth must update this test with intent.
// Feedback/handoff parity adds the real retry, repair-hypothesis, handoff, and team feedback wiring instead of leaving those as standalone lab primitives.
// Reproduction proof parity adds live benchmark lane packaging, clean-completion/proof-gate logic, benchmark feedback wiring, lane-specific live prompts, collision-safe run ids, and adapter token-usage capture.
// Team/control-room parity adds shared worker-lane status, adapter metadata, worker gates, and transport-neutral event projections.
// Harness release readiness adds top-level feedback/bench help so public command maturity docs match real CLI behavior.
// Surface collapse and resume (plan 162) adds the read-only resume packet compiler, the core/full help split, and the shared packet redaction helper.
// Codex hardening for plan 162 redacts JSON/run/plan identifiers, missing-plan errors, workspace paths, .osc/run/evidence/lesson symlinks and unsafe lesson roots/stores, mission/plan-file/stage/root symlinks, and fixes final evidence-before-verify resume guidance.
// Docs-tranche downstream template hardening adds a standard-tier task/run template so generated scaffolds avoid broken links to max-tier docs.
// 163: +src/usage.ts usage-receipt ledger (+277 LOC, +1 file)
// 165: evolution enforced-loop auto-fill + fingerprint plateau (+170 LOC)
// 165 follow-up: question-the-requirement fires with scores present; reachability-reason filter (+4 LOC)
// 165 completion: product-side judgment checkpoint + ambient postflight record (+298 LOC, +1 file)
// 167: handoff/analyze/gate front-door aliases + core-help re-centering (+7 LOC)
// 167 MCP front door: read-only get_handoff/analyze_loop/gate_loop tools (+133 LOC)
// 167 AC6: OpenAI-compatible reviewer profile — src/reviewer.ts + gate --judge-endpoint wiring (+166 LOC, +1 file)
// 168: retired $-verb harness/dispatch/adapter layers and kept only runtime-profile metadata (-2,726 LOC, -3 files net)
// 168 Codex review: adapter validator accepts core-generated ralplan packets, dispatch receipt schema stays registered, and review alias help is explicit (+17 LOC)
// 170: osc capture — pluggable ambient extraction, claude-code + codex parsers (+651 LOC, +1 file: src/capture.ts plus shared transcript-record helpers in src/ambient.ts and cli wiring)
// 170 review hardening: prevent transcript overwrite, honor hook-safe malformed option values, redact transcript intent digests, and register capture in schema list (+44 LOC)
// 170 Codex review: preserve reported Codex total_tokens without double-counting cache reads (+4 LOC)
// 170 review hardening: unknown token totals stay null, transcript captures stay not-spawned, and split final text is concatenated (+5 LOC)
// 170 review hardening: default captures move to gitignored .osc/state/ambient and help text follows (+1 LOC)
// Public readiness hardening adds first-run proof-boundary guidance (+6 LOC).
// 173 evidence-battery hardening: fail-closed manifest rows for fixture/replication/ablation status and packet-contract gating (+31 LOC).
// 173 Codex review fix: empty evidence battery reports not_evaluated (nullable pass) instead of overstated pass (+1 LOC).
// 173 Codex review fix: required_evidence manifest list rejects omitted required rows (+10 LOC).
// 173 Codex review fix: render required_evidence rows as required in the proof-battery table (+1 LOC).
// 234: ambient capture trust-report verifier adds fail-closed record validation, sanitized report rendering, and CLI routing without a new maintained source file (+318 LOC).
// 233: ambient capture setup helper for Claude Code/Codex config planning, idempotent writes, and symlink/TOML/setup-all safety (+520 LOC, +1 file).
// 233 Codex review fix: default Claude gitignore guard, root/glob/basename negation handling, TOML notify-table/array-row handling, and quoted Codex notify conflict detection (+138 LOC).
// 235: ambient capture handoff/resume consumption adds normalized untrusted-record summaries, CLI/MCP selection, and budget-aware rendering (+320 LOC).
// 241: first-run conflict metadata and beginner-safe recovery guidance (+45 LOC).
// 244: first-run onboarding preview, brownfield context rendering, and output-mode tests (+212 LOC).
// 180: task-bound handoff, invocation-aware commands, self-contained onboarding, and coherent close Status (+119 LOC), with no new maintained source file.
// 197: preserve lexical capture output safety with an intentional eleven-line increase.
// 198: safe exact-plan evidence selection and completed handoff review guidance intentionally add 16 readable lines.
// 199: pending-gate guidance reuses safely selected evidence without duplicate creation; six readable lines preserve gate precedence and no-note trace/create ordering.
// 200: reject contradictory run-plan identities and diagnose unverified conflicts (+26 readable lines; separator normalization preserves portable legacy identities).
// 201: eight closed MCP read output schemas declare existing optional response metadata (+59 readable lines; no handler or nested-contract changes).
// 203: complete first-run record preflight and reuse the existing init guard/writer (+43 readable lines; no new maintained module).
// 205: allow evidence-chain stdout to drain before natural exit (+1 readable maintained line).
// 324: supply-chain hardening — bare-osc generated instructions, a pinned-npx fallback (generated templates, human docs, and first-run guidance), https/loopback enforcement for reviewer and cockpit endpoints, untrusted marking for remote text, refusal of npx-cache hook paths, and a shared packageVersion helper replacing three duplicates (+27 readable maintained lines, +1 file).
// 312: partial-close diagnostic error, missing-stamp detection notice on ordinary retry, and idempotent --recover-mission recovery route (+58 readable maintained lines, no new file).
// 215: v0.36.0 clean 3-file .osc/ init (interactive/idempotent), branch-aware Gear 1 shift handovers, deterministic osc check -- <cmd> stale-aware proof receipts, and MCP get_shift while retaining deprecated legacy surfaces for backward compatibility (+966 readable maintained lines, +1 file: src/shift.ts; legacy removal scheduled for 0.37/0.40).
// 215 Codex review hardening: recursive untracked file content+mode fingerprinting against git worktree root (--untracked-files=all --ignore-submodules=none -z), fail-closed oversized/errored git observation + binary-aware diffs + recursive dirty submodule fingerprinting + mid-run mutation detection, Gear 1 shift precedence over backlog-only plans, clean-notebook validateScaffold support, strict symlink containment across shift/context/check reads, collision-safe branch shift slug hashing & exclusive non-overwriting shift archives, pre-fingerprint .osc/.gitignore creation, dry-run instruction path checks, caller-subdirectory cwd preservation & caller-relative stale-check reruns, lossless safe replay_argv, and legacy init --dry-run / mixed-flag validation (+282 readable maintained lines, no new file).
// 216: v0.37.0 non-breaking hardening — single-pass dual-fingerprint osc check (exact v1 compat + in-memory v2 non-handover digest, SHA-1/SHA-256 HEAD, show-ref --exists unborn/orphan detection, aggregate 8s/32 MiB budget, strict branch identity, failed-read mid-run guard), non-destructive span-patching osc handover with reader heading precedence, lossless .osc/context.md constraints + recency + 600-char compact policy, opt-in compact MCP get_handoff, and schema-safe off-branch get_shift (+389 founder-approved temporary ceiling ahead of v0.40.0 cleanup; no new file).
const cleanupTargetLoc = 18_750;
const cleanupTargetFiles = 43;

interface MaintainedSourceFile {
  path: string;
  loc: number;
}

function walkTypeScriptFiles(root: string): string[] {
  const absoluteRoot = join(repoRoot, root);
  const files: string[] = [];
  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const entryPath = join(directory, entry.name);
      if (entry.isDirectory()) visit(entryPath);
      else if (entry.isFile() && entry.name.endsWith('.ts')) files.push(entryPath);
    }
  };
  visit(absoluteRoot);
  return files;
}

function physicalLoc(file: string): number {
  const source = readFileSync(file, 'utf8');
  if (source.length === 0) return 0;
  return source.split(/\r?\n/).length - (source.endsWith('\n') ? 1 : 0);
}

function maintainedSourceFiles(): MaintainedSourceFile[] {
  return maintainedRoots
    .flatMap((root) => walkTypeScriptFiles(root))
    .sort()
    .map((file) => ({ path: relative(repoRoot, file).replace(/\\/g, '/'), loc: physicalLoc(file) }));
}

describe('framework cleanup maintained-source metric', () => {
  it('measures the maintained TypeScript surface with the agreed roots', () => {
    const files = maintainedSourceFiles();
    const totalLoc = files.reduce((sum, file) => sum + file.loc, 0);

    expect(files.map((file) => file.path)).toContain('src/cli.ts');
    expect(files.map((file) => file.path)).toContain('packages/runtime-omx/src/index.ts');
    expect(files.every((file) => maintainedRoots.some((root) => file.path === root || file.path.startsWith(`${root}/`)))).toBe(true);
    expect(cleanupTargetLoc).toBe(18_750);
    expect(totalLoc).toBeLessThanOrEqual(cleanupTargetLoc);
    expect(totalLoc).toBeLessThanOrEqual(cleanupBaselineLoc);
    expect(files.length).toBeLessThanOrEqual(cleanupTargetFiles);
  });

  it('matches the shell measurement command used by the cleanup baseline on POSIX systems', () => {
    if (process.platform === 'win32') return;

    const files = maintainedSourceFiles();
    const nodeLoc = files.reduce((sum, file) => sum + file.loc, 0);
    const shellOutput = execFileSync('sh', [
      '-c',
      "find src packages/runtime-omx/src -type f -name '*.ts' -print0 | xargs -0 wc -l | tail -1",
    ], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const shellLoc = Number(shellOutput.trim().split(/\s+/)[0]);

    expect(shellLoc).toBe(nodeLoc);
  });
});
