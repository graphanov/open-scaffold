# Open Scaffold changelog

This is a curated human-readable changelog. For live package truth, check npm (`npm view open-scaffold version dist-tags --json`). For live release truth, check GitHub Releases.

## v0.41.0 — Local receipt and file-write hardening

Status: prepared on branch `chore/v041-hardening` from `main` @ `e970ce0`.

Highlights:

- **Reject Git-tracked check receipts (`src/shift.ts`, `src/resume.ts`, `src/cli.ts`):** `evaluateCheckReceipts` now verifies `.osc/state/checks/` entries against `git ls-files --cached` (at repo root and in monorepo subdirectories) and skips any receipt tracked in Git, failing closed on nested Git links or Git lookup errors. `osc handoff` surfaces an explicit warning and `osc status` reports `tracked_skipped` when tracked receipts are ignored; MCP `get_handoff`, `get_shift`, and `get_status` enforce the same boundary automatically.
- **Non-following file writes across `osc init` and `osc handover` (`src/path-safety.ts`, `src/init.ts`, `src/shift.ts`):** adds shared `writeFileNoFollow` (`O_NOFOLLOW` on POSIX) and applies it across scaffold, instruction-file, skill-file, shift-handover, and `.osc/.gitignore` writes, with pre- and post-write symlink checks including dangling-symlink detection during `osc init --dry-run`.
- **Version sync (`0.41.0`):** updates pinned CLI install references in `README.md`, `SKILL.md`, `docs/START_HERE.md`, `docs/MCP.md`, `docs/STABILITY.md`, and `docs/index.html` to `0.41.0`.

## v0.40.0 — Small, sharp, and honest (evidence-driven breaking cleanup)

Status: published to [npm as `open-scaffold@0.40.0`](https://www.npmjs.com/package/open-scaffold/v/0.40.0) and [GitHub Release `v0.40.0`](https://github.com/graphanov/open-scaffold/releases/tag/v0.40.0) from merged commit `e970ce044c7547b302b1f42d51b247dc7661384b` (PR #338; [trusted publishing run 47906728345](https://github.com/graphanov/open-scaffold/actions/runs/47906728345), transparency log `4288553496`).

Breaking removals (based on the 22-session `v0.37.0` enterprise trial in `docs/PROOF_HARNESS.md`):

- **Retired all 24 previously frozen legacy files (`9,221` gross LOC):** removed `evolution`, `evolution-efficiency`, `reviewer`, `bench`, `audit`, `first-run`, `compare`, `cockpit`, `trace`, `artifacts`, `runtime-profiles`, `usage`, `pr-summary`, `pr-check`, `feedback`, `mcp-resources`, `start`, `schema-registry`, and `packages/runtime-omx/`.
- **Retired all 5 Gear 2 formal plan / amendment / evidence-chain modules (`2,094` gross LOC):** removed `scaffold`, `evidence`, `evidence-chain`, `plan-validate`, and `validation`, along with legacy `--tier` init flags, Gear 2 CLI commands (`plan`, `amend`, `close`, `evidence`, `verify`), root shell scripts (`verify.sh`, `amend.sh`, `close.sh`, `bootstrap.sh`, `delegate.sh`), `python/` plan parser, `.devcontainer/`, and the 5 retired Gear 2 GitHub Actions workflows.
- **Migration path:** users who still need formal plans or retired commands can pin `open-scaffold@0.37.0` (`npm install --global open-scaffold@0.37.0` or `npx open-scaffold@0.37.0 <command>`, and `git checkout v0.37.0` for `packages/runtime-omx`). Pre-1.0 `^0.37.0` ranges will not auto-upgrade to `0.40.0`.

Kept & sharpened:

- **Core shift handovers & dual-fingerprint checks (`osc init`, `osc handover`/`osc note`, `osc handoff`/`osc resume`, `osc check`, `osc status`):** clean 3-file `.osc/` setup, branch-scoped shift notes, non-destructive section patching, dual-fingerprint check receipts with honest skip-rerun guidance, bumped handoff JSON schema (`open-scaffold.handoff.v2`), and a Gear 1 `osc status` (`open-scaffold.status.v1`) reporting notebook, branch note, Git, check freshness, and captured session counts.
- **3-tool read-only MCP bridge (`osc mcp serve` / `osc-mcp`):** shrunk strictly to `get_handoff` (now compact `≤ 6 KB` by default; pass `include_history: true` for full output), `get_shift` (with strict off-branch check isolation), and `get_status`; removed `--allow-write`, all 13 retired tools, and `resources/*`; positioned honestly for locked-down / no-shell AI hosts only.
- **Codex 0.146 `osc capture` parser fix (`src/capture.ts`):** extracts real inner tool names (`exec_command`, `apply_patch`, `update_plan`) from Codex 0.146 `custom_tool_call` `exec` payloads (and standalone `payload.name`) plus workspace-relative patched file paths from `*** Update/Add/Delete/Move to File:` headers instead of collapsing calls to `custom_tool_call` and `files_touched: 0`.
- **Plain-English docs & lean package:** rewrote `README.md`, `SKILL.md`, and the 8 surviving `docs/` pages in plain English; simplified `osc doctor --check secret-scan` to `osc scan`; trimmed maintained TypeScript source by `60.6%` (from `18,744` LOC across `43` files to `7,383` LOC across `13` files).

## v0.37.0 — Non-breaking hardening, dual-fingerprint checks, and legacy freeze manifest

Status: published to [npm as `open-scaffold@0.37.0`](https://www.npmjs.com/package/open-scaffold/v/0.37.0), with `latest` pointing to `0.37.0`, and [GitHub Release `v0.37.0`](https://github.com/graphanov/open-scaffold/releases/tag/v0.37.0) from merged commit `e40dab05c1dded8edd4fdc86a4cf200d7366044b` (PR #336; [trusted publishing run 47842495524](https://github.com/graphanov/open-scaffold/actions/runs/47842495524), transparency log `4287203054`).

Highlights:

- **Dual-fingerprint `osc check` & honest routing (`src/shift.ts`, `src/resume.ts`):** preserves exact `v0.36.0` `working_tree_fingerprint` compatibility while computing a single-pass in-memory `non_handover_fingerprint` (`fingerprint_scope_version: 2`, `8,000 ms` / `32 MiB` aggregate budget, SHA-1 & SHA-256 `HEAD^{commit}`, `git show-ref --exists` unborn/orphan detection, strict nullable branch matching, and failed-read mid-run guards); `osc handoff` now reports `Last local run: PASS|FAIL` + `Git-visible snapshot` honestly and keeps Gear 1 `Next Step` primary without auto-rerunning on handover-only edits.
- **Lossless `osc handoff` context & 600-char compact budget (`src/resume.ts`):** preserves `.osc/context.md` `## Constraints` by section, keeps legacy `MISSION.md` precedence and no-shift golden hashes intact, renders the last 4 decisions and dead ends with `(+N older in <path>)` omission counts, and reserves readable `Next Step` + file paths at `max_chars: 600`.
- **Non-destructive span-patching `osc handover` / `osc note` (`src/shift.ts`):** patches only requested standard sections using exact reader heading-spelling precedence and last-occurrence selection, preserves custom headings, comments, fences, CRLF, and untouched sections byte-for-byte, stops auto-copying local check receipts into `## Verified`, and labels existing `## Verified` prose as recorded history with unverified authorship.
- **Opt-in compact MCP `get_handoff` & schema-safe off-branch `get_shift` (`src/mcp-tools.ts`, `src/mcp-server.ts`):** keeps default/`include_history: true` responses 100% unchanged while adding `include_history: false` (`≤ 6,000` UTF-8 bytes JSON-RPC body on `2b0f8e5`-scale repos with `history_truncated` and totals); preserves `get_shift`'s closed 3-key `v0.36.0` top-level `outputSchema`, places branch/note/check provenance inside `shift`, and returns `observed_checks: []` on off-branch requests.
- **Unified offline-safe `SKILL.md`:** aligns bundled `SKILL.md` with clean-init `AGENTS.md`, keeps `name: oscd`, removes `github.com` URLs, and pins `0.37.0`.
- **Honest positioning & pinned legacy freeze manifest:** retires the synthetic `4.330033x` token-efficiency claim across `README.md`, `docs/FAQ.md`, `docs/PROOF_HARNESS.md`, and `examples/proof/codex-token-efficient-resume/README.md` (preserving original receipts for audit), and publishes the pinned 24-file (`9,221` gross LOC) freeze manifest and stage-aware caller replacement map in `docs/STABILITY.md` ahead of `v0.40.0`.

## v0.36.0 — Clean `.osc/` Two-Gear shift handover and observed proof

Status: published to [npm as `open-scaffold@0.36.0`](https://www.npmjs.com/package/open-scaffold/v/0.36.0), with `latest` pointing to `0.36.0`, and [GitHub Release `v0.36.0`](https://github.com/graphanov/open-scaffold/releases/tag/v0.36.0) from merged commit `3eb9e3fd5aadf4330f43be696811052f585c8971` (PR #334; [trusted publishing run 47720635971](https://github.com/graphanov/open-scaffold/actions/runs/47720635971), transparency log `4285126405`).

Highlights:

- **Ultra-clean 3-file `.osc/` default setup (#325):** running `osc init` without legacy `--tier` creates only `.osc/.gitignore`, `.osc/context.md`, and `.osc/handover.md` with zero root-repo pollution, no forced devcontainers, no colliding `docs/`, and no forced dual `AGENTS.md` + `CLAUDE.md`.
- **Interactive, idempotent, scriptable `osc init` (#325):** asks two questions (pick ONE instruction file or none, safely appending/updating a delimited managed block without touching existing team rules; optionally install `SKILL.md` into `~/.agents/skills` or `.agents/skills`), with `--dry-run` and full scriptable flags (`--non-interactive`, `--instructions`, `--skill`).
- **Branch-aware Gear 1 shift handovers (`osc handover` / `osc note`):** writes `.osc/handover.md` on `main`/`master`/non-git and `.osc/shifts/<branch-slug>.md` on feature branches so parallel teammates and PRs never merge-conflict; Gear 2 plans (`osc plan new`) remain strictly opt-in for multi-shift work and store changelogs in `.osc/CHANGELOG.md` when root `MISSION.md` is absent.
- **Deterministic observed proof (`osc check -- <command>`):** runs local test/build commands and saves redacted receipts (exit code, commit SHA, working-tree fingerprint) under gitignored `.osc/state/checks/`; `osc handoff` and MCP (`get_handoff`, `get_shift`) automatically mark receipts **`FRESH`** or **`STALE`** if code changes afterward.
- **Full `0.35.x` backward compatibility + clean deprecations:** existing `MISSION.md` + `.osc/plans/` + `.osc/releases/` repos and `--tier min|standard|max` invocations keep working unchanged; retired legacy surfaces (`review`, `analyze`, `gate`, `evolve`, `run`, `delegate`, `start`, `cockpit`, `bench`, `prove`, `feedback`) move off default help into a clearly labeled deprecated section of `osc help --all` and `docs/STABILITY.md`.
- **Plain-English positioning:** rewrites `README.md` and `SKILL.md` around the shift-handover notebook and observed-proof mental model.

## v0.35.1 — Security hardening and close-recovery release

Status: published to [npm as `open-scaffold@0.35.1`](https://www.npmjs.com/package/open-scaffold/v/0.35.1), with `latest` pointing to `0.35.1`, and [GitHub Release `v0.35.1`](https://github.com/graphanov/open-scaffold/releases/tag/v0.35.1) from merged commit `aeb3572f60b669d9db5da8dcd6a24751d63baab7` ([trusted publishing run 47703828892](https://github.com/graphanov/open-scaffold/actions/runs/47703828892), transparency log `4284140975`).

Highlights:

- Removes unpinned `npx open-scaffold@latest` guidance from generated downstream scaffolds, templates, docs, MCP config examples, and handoff next-actions, switching to bare `osc` with an explicit pinned `0.35.1` fallback (#324, PR #327).
- Hardens generated surfaces: enforces `https` (or loopback `http`) for reviewer/cockpit endpoints, stops echoing rejected webhook URLs in errors, marks imported remote GitHub/judge text untrusted, refuses `npx`-cache hook paths in capture setup, and pins the devcontainer base image digest and CLI version (#324, PR #327).
- Adds a regression test suite verifying generated scaffolds across all tiers contain no unpinned `npx`/`npm exec`/`npm install` specs or live external URLs (#324, PR #327).
- Adds partial-close diagnostic errors, missing-closure detection notices, and an idempotent `--recover-mission` recovery route across both `osc close` and `./close.sh` when `MISSION.md` cannot be stamped after plan files move to `done/` (#312).
- Preserves complete evidence-chain JSON through CLI pipes (#322), aligns first-run `Verification` headings (#321), refuses linked record destinations before writes (#319), fixes MCP read-tool output schemas (#306), and hardens trace plan identity and handoff evidence reuse (#302–#307).
- Keeps Node 20.19+ compatibility across refreshed devDependencies (`vitest` 4.1.12, `@types/node` 26.6.11) and splits major Dependabot updates (#326, #329, #330).
- Permanently detaches the expired John Lomein maintenance experiment from live surfaces and updates `REPRODUCE.md` / `docs/PROOF_HARNESS.md` to record the external `harness-bench` 404 and completed `review-2` figures honestly.

## v0.35.0 — Reliable setup and task handoffs

Status: published to [npm as `open-scaffold@0.35.0`](https://www.npmjs.com/package/open-scaffold/v/0.35.0), with `latest` pointing to `0.35.0`, after owner-approved merge of [PR #283](https://github.com/graphanov/open-scaffold/pull/283). [Trusted publishing](https://github.com/graphanov/open-scaffold/actions/runs/37537279815) and [GitHub Release `v0.35.0`](https://github.com/graphanov/open-scaffold/releases/tag/v0.35.0) use the approved merged commit `678d6cf36b6876889b43adbbc50af34fe142fa7a`. [Publication evidence](https://github.com/graphanov/open-scaffold/blob/v0.37.0/.osc/releases/2026-10-06-182-0350-publication-follow-through.md) records the package provenance and fresh npm-only first-session-to-session smoke.

Highlights:

- October maintenance adds task-bound handoff selection, consistent record-authoring instructions, self-contained first-run guidance, and an npm-only two-session newcomer regression.
- Repeated first-run setup preserves an existing plan's lifecycle instead of recreating a closed plan as active.
- Closure synchronizes the plan's Status with its done folder, preserves other text, and avoids duplicate mission stamps on retry. Historical Status mismatches are repaired without rewriting intent or evidence.
- Compatible development dependencies and CI action references are refreshed; Vitest 4 remains supported to preserve the declared Node 20 runtime contract.
- Stale-plan monitoring maintains one owned reminder and stays quiet while the stale work is unchanged.
- Historical preparation and portfolio intake are reconciled; the next experimental direction is the small orchestrator/report-handoff pilot in plan 181, without a claim of hundred-agent scalability.
- Maintenance and publication proof remain separate records in plans 180 and 182; both are verified after their respective owner-approved follow-through.

- Publishes the post-`0.34.0` mainline work through the public npm package surface from the approved merged commit.
- Improves first-run conflict recovery guidance so brownfield setup failures give operators clearer repair paths instead of silent ambiguity.
- Polishes first-run onboarding preview behavior for existing repositories before any scaffold writes are made.
- Carries the `@types/node` development-dependency refresh into the package without changing runtime authority.
- Includes the macOS brownfield preview target test repair from PR #247 in the release delta.
- Keeps Open Scaffold core repo-native and authority-limited: it records and verifies work artifacts, but does not grant runtime, merge, publish, release, tag, workflow-dispatch, or settings authority by itself.

Evidence:

- Issue: https://github.com/graphanov/open-scaffold/issues/246
- Source PRs: https://github.com/graphanov/open-scaffold/pull/242, https://github.com/graphanov/open-scaffold/pull/243, https://github.com/graphanov/open-scaffold/pull/245, and https://github.com/graphanov/open-scaffold/pull/247
- Release-sync plan: `.osc/plans/done/176-prepare-open-scaffold-0350-release-sync.md`
- Release-sync evidence note: `.osc/releases/2026-07-02-176-prepare-open-scaffold-0350-release-sync.md`
- Release-preparation PR: https://github.com/graphanov/open-scaffold/pull/248 (merged).
- Maintenance PR: https://github.com/graphanov/open-scaffold/pull/283 (merged).
- Maintenance evidence: [plan 180](https://github.com/graphanov/open-scaffold/blob/v0.37.0/.osc/releases/2026-10-06-180-repository-revival.md).
- Publication plan / evidence: [182-0350-publication-follow-through](https://github.com/graphanov/open-scaffold/blob/v0.37.0/.osc/releases/2026-10-06-182-0350-publication-follow-through.md).
- Trusted publishing run: https://github.com/graphanov/open-scaffold/actions/runs/37537279815
- GitHub Release: https://github.com/graphanov/open-scaffold/releases/tag/v0.35.0
- npm: https://www.npmjs.com/package/open-scaffold/v/0.35.0
- Previous package line: `open-scaffold@0.34.0`

## v0.34.0 — Ambient capture trust and setup package sync

Status: published to npm as `open-scaffold@0.34.0`; GitHub Release `0.34.0` exists after owner-approved trusted publishing and release follow-through.

Highlights:

- Prepares the post-`v0.33.0` mainline work for the public npm package surface, cut from current `origin/main`.
- Adds the ambient capture setup helper for Codex and Claude Code, including dry-run/setup-all behavior and guarded config writes.
- Adds ambient record verification and trust-report behavior for validating captured records without exposing raw transcript contents.
- Feeds ambient capture records into `osc resume` / handoff summaries so resumed work can cite observed ambient records without treating transcripts as semantic truth.
- Adds MCP coding-agent quickstart documentation.
- Carries the `@types/node` development-dependency refresh and the `0.33.0` publication proof closeout into the release delta.
- Keeps Open Scaffold core repo-native and authority-limited: it records and verifies work artifacts, but does not grant runtime, merge, publish, release, tag, workflow-dispatch, or settings authority by itself.
- Keeps ambient capture observational. Trust reports check record shape and captured trust signals; they are not semantic correctness, compliance certification, or transcript truth beyond the captured evidence boundary.

Evidence:

- Issue: https://github.com/graphanov/open-scaffold/issues/239
- Source PRs: https://github.com/graphanov/open-scaffold/pull/229, https://github.com/graphanov/open-scaffold/pull/230, https://github.com/graphanov/open-scaffold/pull/232, https://github.com/graphanov/open-scaffold/pull/236, https://github.com/graphanov/open-scaffold/pull/237, and https://github.com/graphanov/open-scaffold/pull/238
- Release-sync plan: `.osc/plans/done/175-ambient-capture-trust-package-sync.md`
- Release-sync evidence note: `.osc/releases/2026-06-28-175-ambient-capture-trust-package-sync.md`
- Previous release: https://github.com/graphanov/open-scaffold/releases/tag/v0.33.0
- npm current latest before owner publishing: https://www.npmjs.com/package/open-scaffold/v/0.33.0

## v0.33.0 — Evidence battery package sync

Status: published to npm as `open-scaffold@0.33.0`; GitHub Release `v0.33.0` is Latest after owner-approved trusted publishing and release follow-through, superseding `v0.32.1`.

Highlights:

- Publishes the fail-closed evidence battery from PR #226 to the public `npx open-scaffold@latest` package surface.
- Adds `evidence_battery` support to proof manifests: validates evidence-battery source refs with the same local/public-safe rules as metric refs; blocks `boundedProof` when any `required_for_pass` item is not `demonstrated`/`reproduced`; reports empty batteries as `not_evaluated` (not `pass`); enforces a manifest-level `required_evidence` list (omission is a structural failure, membership implies required-for-pass, IDs are trimmed in both paths); and renders a proof-battery table in `osc prove compare`.
- Keeps the proof boundary explicit: the Codex 2x cold-resume claim remains bounded to its single fixture; human-reviewer replication and controlled ablations remain disclosure-only (`not_demonstrated` / `mixed_not_proven`), not universal claims.
- Forward-line references in `docs/STABILITY.md`, `README.md`, and `ROADMAP.md` updated to `v0.33.x`.
- Pre-1.0 minor release for a new proof-harness feature; this is not production-readiness, compliance certification, broad adoption proof, mature 1.0 status, or universal benchmark superiority.

Evidence:

- Source PR: https://github.com/graphanov/open-scaffold/pull/226
- Source plan: `.osc/plans/done/173-codex-token-efficiency-proof.md`
- Release-sync PR: https://github.com/graphanov/open-scaffold/pull/228
- Release-sync plan: `.osc/plans/done/174-evidence-battery-package-sync.md`
- Release-sync evidence note: `.osc/releases/2026-06-20-174-evidence-battery-package-sync.md`
- Trusted publishing run: https://github.com/graphanov/open-scaffold/actions/runs/27875553205
- GitHub Release: https://github.com/graphanov/open-scaffold/releases/tag/v0.33.0
- npm: https://www.npmjs.com/package/open-scaffold/v/0.33.0

## v0.32.1 — Public-readiness package sync

Status: published to npm as `open-scaffold@0.32.1`; GitHub Release `v0.32.1` was Latest after owner-approved trusted publishing and release follow-through, then was superseded by `v0.33.0`.

Highlights:

- Publishes the PR #219 public-readiness hardening to the public `npx open-scaffold@latest` package surface.
- Updates npm package metadata to describe Open Scaffold as a pre-1.0 repo-native work-record CLI for AI-agent handoff, evidence, and review.
- Keeps the proof boundary explicit: this is not production-readiness, compliance certification, broad adoption proof, mature 1.0 status, or universal benchmark superiority.
- Includes the PR #218 development-dependency lockfile refresh before publication.

Evidence:

- Source PRs: https://github.com/graphanov/open-scaffold/pull/219 and https://github.com/graphanov/open-scaffold/pull/218
- Release-sync plan: `.osc/plans/done/172-public-readiness-package-sync.md`
- Release-sync PR: https://github.com/graphanov/open-scaffold/pull/220
- Release-sync evidence note: `.osc/releases/2026-06-15-172-public-readiness-package-sync.md`
- Trusted publishing run: https://github.com/graphanov/open-scaffold/actions/runs/27569365137
- GitHub Release: https://github.com/graphanov/open-scaffold/releases/tag/v0.32.1

## v0.32.0 — Ambient capture package sync

Status: published to npm as `open-scaffold@0.32.0`; GitHub Release `v0.32.0` was Latest after owner-approved trusted publishing and release follow-through, then was superseded by `v0.32.1`.

Highlights:

- Publishes merged `osc capture` work from PR #215 to the public `npx open-scaffold@latest` package surface.
- Adds read-only transcript capture for Claude Code, Codex, and generic JSONL into the existing `osc.ambient-work-record.v1` schema.
- Ships capture docs plus Claude Code/Codex hook examples, with default records written under ignored `.osc/state/ambient/` and Codex notify capture scoped by event `thread-id` / `CODEX_HOME`.
- Keeps capture explicitly observational: no runtime spawning, no approval, no correctness certification, no compliance claim, and no 1.0 maturity claim.

Evidence:

- Source plan: `.osc/plans/done/170-ambient-capture.md`
- Source PR: https://github.com/graphanov/open-scaffold/pull/215
- Release-sync plan: `.osc/plans/done/171-capture-package-sync.md`
- Release-sync PR: https://github.com/graphanov/open-scaffold/pull/216
- Release-sync evidence note: `.osc/releases/2026-06-13-171-capture-package-sync.md`

## v0.31.1 — Harness release readiness package sync

Status: published to npm as `open-scaffold@0.31.1`; GitHub Release `v0.31.1` was Latest after owner-approved trusted publishing and release follow-through, then was superseded by `v0.32.0`.

Highlights:

- Publishes the final harness migration docs/readiness work from PR #199 plus plan closeout from PR #200 to the public `npx open-scaffold@latest` package surface.
- Makes top-level help for `osc feedback --help` and `osc bench --help` available in the package so the command maturity docs match real CLI behavior.
- Keeps the harness release honest: current reproduction remains `partially_reproduced`, broad dominance remains `mixed_not_proven`, and live runtime spawning stays experimental/owner-gated.
- Keeps Open Scaffold pre-1.0: this is a patch release for package-visible readiness/docs/help, not a 1.0 maturity claim.

Evidence:

- Source plan: `.osc/plans/done/159-harness-release-readiness.md`
- Source PR: https://github.com/graphanov/open-scaffold/pull/199
- Source closeout PR: https://github.com/graphanov/open-scaffold/pull/200
- Release-sync plan: `.osc/plans/done/160-harness-release-readiness-package-sync.md`
- Release-sync PR: https://github.com/graphanov/open-scaffold/pull/201
- Release-sync evidence note: `.osc/releases/2026-06-10-160-harness-release-readiness-package-sync.md`

## v0.31.0 — Framework cleanup shrink release

Status: published to npm as `open-scaffold@0.31.0`; GitHub Release `v0.31.0` was Latest after owner-approved trusted publishing and release follow-through, then was superseded by `v0.31.1`.

Highlights:

- Publishes the framework cleanup shrink from PR #183 plus closeout PR #184 to the public `npx open-scaffold@latest` package surface.
- Reduces the maintained TypeScript source surface from the 20,890 LOC baseline to 12,520 LOC while preserving the protected repo-native work-record loop and runtime-neutral boundaries.
- Repositions removed or contracted commands behind shipped migration/help docs such as `STABILITY.md#command-maturity` instead of ignored local evidence paths.
- Keeps Open Scaffold pre-1.0: this release tightens and reduces package-visible surfaces, and users depending on experimental/lab command shapes should pin exact versions and read the migration notes.

Evidence:

- Source plan: `.osc/plans/done/151-framework-cleanup-shrink.md`
- Source PR: https://github.com/graphanov/open-scaffold/pull/183
- Closeout PR: https://github.com/graphanov/open-scaffold/pull/184
- Release-sync plan: `.osc/plans/done/152-framework-cleanup-package-sync.md`
- Release-sync PR: https://github.com/graphanov/open-scaffold/pull/185
- Release-sync evidence note: `.osc/releases/2026-06-06-152-framework-cleanup-package-sync.md`

## v0.30.1 — Evolution handoff packet release

Status: published to npm as `open-scaffold@0.30.1`; GitHub Release `v0.30.1` was Latest after owner-approved trusted publishing and release follow-through, then was superseded by `v0.31.0`.

Highlights:

- Publishes the `osc evolve analyze` next-action packet work from PR #175 plus plan closeout from PR #176 to the public `npx open-scaffold@latest` package surface.
- Adds workflow-neutral handoff guidance for repeated-attempt/evolution loops: recommended action, reasons, resume/frontier context, remaining criteria, required next fields, safe evidence refs, and boundary notes.
- Keeps the packet as decision support only: no runtime spawning, no model selection, no benchmark-support claim, no score-improvement claim, and no approval authority.

Evidence:

- Source plan: `.osc/plans/done/143-framework-value-next-action-packet.md`
- Source PR: https://github.com/graphanov/open-scaffold/pull/175
- Closeout PR: https://github.com/graphanov/open-scaffold/pull/176
- Release-sync plan: `.osc/plans/done/144-next-action-packet-npx-release-sync.md`
- Release-sync evidence note: `.osc/releases/2026-06-03-144-next-action-packet-npx-release-sync.md`

## v0.30.0 — Blueprint security and adoption release

Status: published to npm as `open-scaffold@0.30.0`; GitHub Release `v0.30.0` was Latest after owner-approved trusted publishing and release follow-through, then was superseded by `v0.30.1`.

Highlights:

- Publishes the OSB blueprint security/adoption work from PR #168 to the public `npx open-scaffold@latest` package surface.
- Makes guided first-run onboarding, PR-native structural checks, adapter trust commands, command/schema registries, redaction/secret-scan support, and optional GitHub-online verification labels available in the package.
- Documents the trust boundary more explicitly: Open Scaffold remains repo-native and no-spawn by default; it supports reviewability and traceability, not semantic correctness, compliance certification, production readiness, or runtime correctness.
- Includes the maintenance tail from PRs #169 and #170 before the release-sync cut.

Evidence:

- Release-sync plan: `.osc/plans/done/141-0300-npx-release-sync.md`
- Source PR: https://github.com/graphanov/open-scaffold/pull/168
- Release-sync PR: https://github.com/graphanov/open-scaffold/pull/171
- Release-sync evidence note: `.osc/releases/2026-06-03-141-0300-npx-release-sync.md`

## v0.20.4 — Fresh npx compare demo repair

Status: published to npm as `open-scaffold@0.20.4`; GitHub Release `v0.20.4` was Latest after owner-approved trusted publishing and release follow-through, then was superseded by `v0.30.0`.

Highlights:

- Repairs the advertised first-read command so `npx open-scaffold@latest compare examples/attempt-compare/attempt-a examples/attempt-compare/attempt-b` can run from a fresh external directory after publication.
- Keeps `osc compare` local and read-only: no runtime spawning, no model scoring, no frontier promotion, and no approval automation.
- Adds extracted-package regression coverage proving the packaged demo resolves from outside the package directory.
- Closes plan `129-zero-context-resume-proof` after merge, npm publication, fresh `npx`, GitHub Release Latest, and final closeout evidence are complete.

Evidence:

- Source plan: `.osc/plans/done/129-zero-context-resume-proof.md`
- Source PR: https://github.com/graphanov/open-scaffold/pull/155
- Release-sync evidence note: `.osc/releases/2026-05-30-129-npx-compare-demo-repair.md`

## v0.20.3 — Canonical section parser package sync

Status: published to npm as `open-scaffold@0.20.3`; GitHub Release `v0.20.3` was Latest after owner-preapproved trusted publishing and release follow-through, then was superseded by `v0.20.4`.

Highlights:

- Publishes the PR #150 canonical Markdown H2 section parser across plan parsing, plan validation, release-note validation, strict shell verification, Python reference parsing, and template status updates.
- Ignores fenced `## ...` lines inside column-0 backtick/tilde code fences, tolerates CRLF, and normalizes optional trailing ATX closing hashes such as `## Status ##`.
- Tightens strict verifier section checks to exact, fence-aware plan and release-note headings while preserving the no-new-runtime-dependency boundary.
- Keeps Open Scaffold core non-spawning: no runtime execution, no MCP surface expansion, and no new dynamic-runtime claim.

Evidence:

- Source plan: `.osc/plans/done/130-section-parser-canonical-contract.md`
- Source PR: https://github.com/graphanov/open-scaffold/pull/150
- Package-sync PR: https://github.com/graphanov/open-scaffold/pull/151
- Release-sync evidence note: `.osc/releases/2026-05-29-130-section-parser-canonical-contract.md`

## v0.20.2 — Methodology and reviewer evidence package sync

Status: published to npm as `open-scaffold@0.20.2`; GitHub Release `v0.20.2` was Latest after owner-approved trusted publishing and release follow-through, then was superseded by `v0.20.3`.

Highlights:

- Prepares the PR #145 package-visible methodology evidence command: `osc study [--json] [--since <date>] [--out <path>]`.
- Prepares the PR #146 reviewer evidence mirror: `osc pr-summary <plan-slug> [--format <markdown|json>]`.
- Prepares the PR #146 A/B pilot packet validator: `osc ab check <path>`.
- Keeps A/B validation structural only: it checks packet shape and honesty guardrails, not experiment outcomes, scoring, causation, or improvement claims.
- Keeps the PR-summary workflow optional and non-canonical: PR comments mirror repository artifacts and skip fork/Dependabot comment writes when the token is read-only.

Evidence:

- Methodology source plan: `.osc/plans/done/125-methodology-evidence-harness.md`
- Methodology source PR: https://github.com/graphanov/open-scaffold/pull/145
- PR-summary source plan: `.osc/plans/done/126-pr-native-evidence-surface.md`
- A/B pilot source plan: `.osc/plans/done/127-ab-comparison-pilot-harness.md`
- PR-summary / A/B source PR: https://github.com/graphanov/open-scaffold/pull/146
- Release-sync plan: `.osc/plans/done/128-methodology-pr-summary-ab-package-sync.md`
- Release-sync evidence note: `.osc/releases/2026-05-29-128-methodology-pr-summary-ab-package-sync.md`

## v0.20.1 — Trace work-record replay package sync

Status: published to npm as `open-scaffold@0.20.1`; GitHub Release `v0.20.1` was Latest after owner-approved trusted publishing and release follow-through, then was superseded by `v0.20.2`.

Highlights:

- Publishes the PR #142 package-visible trace command: `osc trace <plan-slug>`, a read-only command for replaying one plan's local work-record chain.
- Complements `osc verify --evidence-chain`: trace explains the known chain, verify checks structural integrity.
- Labels links as `local`, `external`, `missing`, or `unverified` without judging correctness, evidence quality, PR state, or compliance.
- Recognizes full GitHub PR/issue URLs plus common local shorthand such as `PR #123`, `Pull Request: owner/repo#123`, and `Issue: #456` from local files only.
- Requires no GitHub API, network access, runtime launch, hosted dashboard, or provider credentials.

Evidence:

- Source plan: `.osc/plans/done/117-osc-trace-work-record-replay.md`
- Source evidence note: `.osc/releases/2026-05-28-117-osc-trace-work-record-replay.md`
- Source PR: https://github.com/graphanov/open-scaffold/pull/142
- Release-sync plan: `.osc/plans/done/124-trace-package-release-sync.md`
- Release-sync evidence note: `.osc/releases/2026-05-28-124-trace-package-release-sync.md`

## v0.20.0 — Evidence-chain package sync and cadence correction

Status: published to npm as `open-scaffold@0.20.0`; GitHub Release `v0.20.0` was marked Latest after owner-approved trusted publishing and release follow-through, then superseded by `v0.20.1`.

Highlights:

- Publishes the PR #137 package-visible evidence-chain verifier: `osc verify --evidence-chain` and scoped checks such as `osc verify --evidence-chain --plan <slug> --strict`.
- Publishes the latest first-read help grouping so fresh installs see `osc compare` as the prerequisite-free work-record demo.
- Corrects the forward-moving release cadence from the historical `v1.0.x` line back to pre-1.0 hardening as `v0.20.x`. The `1.0.x` packages remain published history; `0.20.x` is the honest current maturity signal.
- Keeps the verifier structural only: it checks links among plans, evidence notes, run packets, PR references, and close-decision fields without judging evidence quality or calling external services.

Evidence:

- Source plan: `.osc/plans/done/071-evidence-chain-verifier.md`
- Release-sync plan: `.osc/plans/done/123-evidence-chain-package-release-sync.md`
- Source PR: https://github.com/graphanov/open-scaffold/pull/137
- Related first-read help PR: https://github.com/graphanov/open-scaffold/pull/138
- Runtime-control-loop ADR PR: https://github.com/graphanov/open-scaffold/pull/139
- Source evidence note: `.osc/releases/2026-05-27-071-evidence-chain-verifier.md`
- Release-sync evidence note: `.osc/releases/2026-05-28-123-evidence-chain-package-release-sync.md`

## v1.0.5 — Compare command package sync

Status: published to npm as `open-scaffold@1.0.5`; historical release line before the cadence reset to `v0.20.x`.

Highlights:

- Prepares the PR #134 package-visible attempt-diff surface: `osc compare <attempt-a-dir> <attempt-b-dir>` for comparing two local attempt folders without a full evolution-loop ledger.
- Keeps comparison local and deterministic: no model scoring, no frontier promotion, no runtime spawning, no network requirement, and no provider calls.
- Supports both human-readable Markdown output and JSON output for downstream automation.

Evidence:

- Source plan: `.osc/plans/done/109-bare-attempt-compare.md`
- Release-sync plan: `.osc/plans/active/122-compare-package-release-sync.md`
- Source PR: https://github.com/graphanov/open-scaffold/pull/134
- Source evidence note: `.osc/releases/2026-05-27-109-bare-attempt-compare.md`
- Release-sync evidence note: `.osc/releases/2026-05-27-122-compare-package-release-sync.md`

## v1.0.4 — Work dry-run preview package sync

Status: published to npm as `open-scaffold@1.0.4`; GitHub Release `v1.0.4` was marked Latest at publication time and later superseded.

Highlights:

- Prepares the PR #129 package-visible runtime surface: `osc work "TASK" --runtime codex --dry-run` as the first natural-language composition layer.
- Previews a candidate plan, run packet, and dispatch command without writing `.osc/plans` or `.osc/runs` artifacts, spawning runtimes, or calling provider APIs.
- Keeps non-dry-run `osc work` refused until a separate safety design exists.
- Preserves workflow overrides in suggested `osc run` commands and renders subdirectory-invocation paths relative to the caller cwd.

Evidence:

- Source plan: `.osc/plans/done/104-osc-work-dry-run-target.md`
- Release-sync plan: `.osc/plans/active/107-work-dry-run-package-sync.md`
- Source PR: https://github.com/graphanov/open-scaffold/pull/129
- Source evidence note: `.osc/releases/2026-05-26-104-osc-work-dry-run-target.md`
- Release-sync evidence note: `.osc/releases/2026-05-27-107-work-dry-run-package-sync.md`

## v1.0.3 — Dispatch adapter glue package sync

Status: published to npm as `open-scaffold@1.0.3`; GitHub Release `v1.0.3` was marked Latest at publication time and later superseded.

Highlights:

- Publishes the PR #125 package-visible runtime surface: `osc dispatch <run-json> --adapter <adapter-id>` for explicit local adapter invocation from existing run packets.
- Keeps dispatch constrained to reviewed project-local adapter configs; core refuses unsafe adapters, auto-install/network/shell/platform-shim executables, symlinked outputs, stale inferred outputs, and out-of-run-directory receipt/evidence paths.
- Keeps Open Scaffold core non-spawning: dispatch invokes a selected adapter command, captures reported outputs, and does not grant commit/push/PR/merge/publish/credential/provider-runtime authority.
- Hardens GitHub Actions workflows to try authenticated fetches for private-repo compatibility while falling back to public unauthenticated refs when repository-token Git fetches are unavailable.

Evidence:

- Plan: `.osc/plans/done/106-dispatch-adapter-glue-package-sync.md`
- Source PR: https://github.com/graphanov/open-scaffold/pull/125
- Release-sync PR: https://github.com/graphanov/open-scaffold/pull/126
- Workflow checkout hardening PR: https://github.com/graphanov/open-scaffold/pull/127
- Evidence note: `.osc/releases/2026-05-26-106-dispatch-adapter-glue-package-sync.md`
- GitHub Release: https://github.com/graphanov/open-scaffold/releases/tag/v1.0.3
- npm: `open-scaffold@1.0.3` / `latest`

## v1.0.2 — Codex runtime preset package sync

Status: published to npm as `open-scaffold@1.0.2`; GitHub Release `v1.0.2` was marked Latest at publication time and later superseded.

Highlights:

- Publishes the PR #121 package-visible runtime surface: built-in `codex` runtime preset, mapped to `omx-codex` and the current `runtime-omx` adapter path.
- Keeps `--runtime omx` as the explicit harness-name preset while docs/examples prefer `--runtime codex` for broad users.
- Preserves the no-spawn boundary: core records run packets, while runtime launch remains adapter-owned and explicitly gated.

Evidence:

- Plan: `.osc/plans/done/105-codex-runtime-adapter-package-release-sync.md`
- Source PR: https://github.com/graphanov/open-scaffold/pull/121
- Release-sync PR: https://github.com/graphanov/open-scaffold/pull/122
- Evidence note: `.osc/releases/2026-05-26-105-codex-runtime-adapter-package-release-sync.md`
- GitHub Release: https://github.com/graphanov/open-scaffold/releases/tag/v1.0.2
- npm: `open-scaffold@1.0.2` / `latest`

## v1.0.1 — No-spawn Codex handoff entry

Status: published to npm as `open-scaffold@1.0.1`; GitHub Release `v1.0.1` was marked Latest at publication time and later superseded.

Highlights:

- Adds `osc start <plan> --runtime codex` as a no-spawn prompt renderer for Codex/OMX workers.
- Keeps runtime execution outside Open Scaffold core: no process spawn, no `.osc/runs` write, no commit/push/PR/publish side effects.
- Documents the first shipped step in the post-v1 Codex-first runtime adoption chain.

Evidence:

- Plan: `.osc/plans/done/101-osc-start-codex-agent-entry.md`
- Evidence note: `.osc/releases/2026-05-26-101-osc-start-codex-agent-entry.md`
- PR: https://github.com/graphanov/open-scaffold/pull/119
- GitHub Release: https://github.com/graphanov/open-scaffold/releases/tag/v1.0.1
- npm: `open-scaffold@1.0.1` / `latest`

## v1.0.0 — Stable protocol release candidate

Status: published to npm as `open-scaffold@1.0.0`; GitHub Release `v1.0.0` was the initial stable Latest release before `v1.0.1`.

Highlights:

- Defines the v1.0.0 stability contract in `docs/STABILITY.md`.
- Adds a landing page at `docs/index.html` for the 30-second explanation: problem, audience, first command.
- Promotes the stable surface: scaffold state folders, 7-section plans, mission/roadmap/evidence files, `verify.sh`, and day-two CLI commands.
- Separates experimental surfaces: runtime profiles, MCP, cockpit webhooks, task database helpers, dashboards, runtime packages, and future native spawning.
- Keeps npm publication, GitHub Release latest movement, and any launch announcement as owner gates.

Evidence:

- Plan: `.osc/plans/done/069-v1-launch.md`
- Evidence note: `.osc/releases/2026-05-25-v1-launch.md`
- PR: https://github.com/graphanov/open-scaffold/pull/113

## v0.4.x — Adoption, package, and operating-surface hardening

The v0.4 line turned the initial protocol into something users can install, test, and operate.

Notable releases:

- v0.4.18 — security posture and dependency maintenance.
- v0.4.17 — glass cockpit webhooks for push-only Discord and Slack status surfaces.
- v0.4.16 — local task database CLI.
- v0.4.14 — optional read-only MCP server interface.
- v0.4.13 — visible evolution-loop comparison.
- v0.4.12 — README framing around work records and evolution ledgers.
- v0.4.11 — local adoption metrics CLI.
- v0.4.10 — runtime OMX evolution-ledger bridge.
- v0.4.9 — closed evolution-loop contract.
- v0.4.7 — automated evidence collection and CLI help hardening.
- v0.4.6 — `osc run --dry-run` preview.
- v0.4.5 — plan templates and plan validation.
- v0.4.4 — interactive plan wizard package sync.
- v0.4.3 — brownfield init package sync.
- v0.4.2 — public package surface sync.
- v0.4.1 — first-run adoption hardening.

Themes:

- The npm path became real and repeatedly verified with `npx` smokes.
- Existing-repo adoption improved through brownfield init.
- Plan authoring improved through templates, validation, and a wizard.
- Evidence and lifecycle helpers became practical CLI surfaces.
- Evolution-ledger mechanics made repeated attempts visible instead of hidden in chat.
- Optional operating surfaces grew around the repo protocol without becoming source-of-truth layers.

## v0.3.0 — Runtime-neutral semi-autonomous protocol baseline

v0.3.0 established the first public baseline for Open Scaffold as a runtime-neutral repo-native protocol.

Highlights:

- Formalized `.osc/releases/` as release/evidence notes.
- Closed the stale foundational generic core plan into durable done-state evidence.
- Added stricter local checks for stale active state and release-evidence quality.
- Published the runtime-neutral self-dogfood baseline as a GitHub Release.

Evidence:

- Release: `v0.3.0 — Runtime-neutral semi-autonomous protocol baseline`
- Evidence: `.osc/releases/2026-05-12-v0.3.0-runtime-neutral-baseline.md`

## v0.2.x — Self-dogfood proof and protocol documentation

The v0.2 phase was primarily a public proof phase before the first durable package baseline.

Highlights:

- Proved the roadmap → issue/task → plan → run packet → PR → Codex review → verification → evidence chain.
- Added the slice close protocol, glass cockpit protocol, task/run model, GitHub workflow, and runtime binding contract.
- Clarified that chat surfaces and runtime transcripts are operating surfaces, not canonical truth.
- Preserved Open Scaffold core as non-spawning while making adapter handoff boundaries explicit.

Representative artifacts:

- `docs/SLICE_CLOSE_PROTOCOL.md`
- `docs/GLASS_COCKPIT_PROTOCOL.md`
- `docs/TASK_RUN_MODEL.md`
- `docs/GITHUB_WORKFLOW.md`
- `docs/RUNTIME_BINDING_CONTRACT.md`
- `.osc/releases/2026-05-12-self-dogfood-release-loop.md`

## v0.1.x — Mission, ontology, and scaffold foundation

The v0.1 phase established the shape of the project.

Highlights:

- Defined Open Scaffold as a runtime-neutral, repo-native operating system for agent-orchestrated development.
- Established mission, roadmap, plan folders, amendments, close protocol, and verification scripts.
- Clarified the ontology between Open Scaffold core, orchestrators/agents, runtime harnesses, task/state bridges, operator surfaces, and GitHub.
- Set the rule that durable truth lives in repository files and GitHub artifacts, not vanished chat context.

Representative artifacts:

- `MISSION.md`
- `ROADMAP.md`
- `.osc/RULES.md`
- `.osc/plans/WORKFLOW.md`
- `AGENTS.md`
- `CLAUDE.md`
