# Plan: 214-cleanup-detach-lomein-close-recovery-0351

## Status

done

## Context

Open PRs #326, #327, #328, #329, and #330 have been merged and #323/#331/#280 closed. The owner has decided to permanently detach John Lomein from Open Scaffold, fix the real close-recovery defect recorded in issue #312, salvage the `REPRODUCE.md` / `docs/PROOF_HARNESS.md` honesty updates and `tests/bench-harness.test.ts` coverage from local work, park unfinished plan `211-expanded-coding-continuity`, and prepare the `0.35.1` security release candidate carrying PR #327's supply-chain hardening and #312's close-recovery fix.

## Goal

Detach John Lomein completely from live repo surfaces, ship an idempotent close-recovery route for issue #312 with CLI and Bash parity, integrate salvaged honesty/benchmark-test updates, and prepare a verified `0.35.1` security release candidate ready for owner publication gates.

## Constraints / Out of scope

- Do not rewrite append-only historical records (`MISSION.md` changelog history, `.osc/plans/done/`, `.osc/releases/`, or `tests/fixtures/section-parser-corpus/`).
- Preserve 100% backward compatibility for ordinary `osc close` and `./close.sh` behavior (including existing repeat-close and partial-staging fault tests); recovery mutation requires explicit `--recover-mission`.
- Do not publish to npm, push git tags, or create a GitHub Release in this slice; `docs/STABILITY.md` must keep `0.35.0` as the observed published release until owner publication runs.
- Preserve Node 20.19+ compatibility and PR #327's pinned-version offline-clean guarantees (no unpinned `npx` or `@latest` references).

## Files to touch

- `ROADMAP.md` — remove live John Lomein integration reference.
- `.osc/plans/blocked/184-john-six-day-maintainer-amendment-1.md` and retirement to `.osc/plans/done/` — record permanent detachment.
- `.osc/plans/blocked/211-expanded-coding-continuity.md` — park unfinished expanded study out of `active/`.
- `src/scaffold.ts`, `src/cli.ts`, `close.sh` — issue #312 partial-close diagnostic error, missing-stamp detection notice on ordinary retry, and idempotent `--recover-mission` recovery route.
- `tests/cli-lifecycle-parity.test.ts`, `tests/close-shell.test.ts`, `tests/cli-lifecycle-help.test.ts`, `tests/framework-cleanup-metric.test.ts` — regression coverage for #312 and updated maintained LOC budget.
- `REPRODUCE.md`, `docs/PROOF_HARNESS.md`, `tests/bench-harness.test.ts` — salvaged `harness-bench` 404 / `review-2` honesty updates (preserving pinned CLI commands) and benchmark test coverage.
- `package.json`, `package-lock.json`, `.devcontainer/Dockerfile`, `README.md`, `docs/START_HERE.md`, `LLM_QUICKSTART.md`, `SKILL.md`, `docs/RESUME_WALKTHROUGH.md`, `docs/examples/README.md`, `docs/CHANGELOG.md`, `tests/first-run-docs.test.ts`, `tests/devcontainer.test.ts` — `0.35.1` security release candidate bump and pinned version references.
- `.osc/releases/` — evidence note for this plan.

## Acceptance criteria

- [x] Zero live John Lomein references remain in `ROADMAP.md`, `README.md`, `src/`, `docs/`, `.github/`, or `.osc/plans/{active,backlog,blocked}/`; plan `184` is retired with an amendment recording detachment. | Evidence: ROADMAP.md, .osc/plans/done/184-john-six-day-maintainer-amendment-1.md, .osc/releases/2026-12-06-214-cleanup-detach-lomein-close-recovery-0351.md
- [x] On a post-move `MISSION.md` write failure, both `osc close` and `./close.sh` exit non-zero and clearly report the partial close plus the `--recover-mission` recovery command. | Evidence: src/scaffold.ts, close.sh, tests/cli-lifecycle-parity.test.ts, tests/close-shell.test.ts
- [x] Ordinary retry (`osc close <slug>` / `./close.sh <slug>`) on an already-done plan preserves backward compatibility without silently mutating `MISSION.md`, while noting if `MISSION.md` lacks a closure entry. | Evidence: src/scaffold.ts, src/cli.ts, close.sh, tests/cli-lifecycle-parity.test.ts, tests/close-shell.test.ts
- [x] Explicit `osc close <slug> --recover-mission` and `./close.sh <slug> --recover-mission` detect missing closure bookkeeping, stamp `MISSION.md` (and retarget moved regular amendment links) once, and act as an idempotent no-op on subsequent runs. | Evidence: src/scaffold.ts, src/cli.ts, close.sh, tests/cli-lifecycle-parity.test.ts, tests/close-shell.test.ts
- [x] `REPRODUCE.md`, `docs/PROOF_HARNESS.md`, `tests/bench-harness.test.ts`, and parked `.osc/plans/blocked/211-expanded-coding-continuity.md` are integrated without reintroducing unpinned `npx` or `@latest` commands. | Evidence: REPRODUCE.md, docs/PROOF_HARNESS.md, tests/bench-harness.test.ts, .osc/plans/blocked/211-expanded-coding-continuity.md
- [x] Package version and pinned install/devcontainer references are aligned to `0.35.1` as a prepared release candidate in `docs/CHANGELOG.md`, while `docs/STABILITY.md` keeps `0.35.0` as the observed published release. | Evidence: package.json, package-lock.json, docs/CHANGELOG.md, docs/STABILITY.md, .devcontainer/Dockerfile
- [x] `npm run build`, `npm test`, `./verify.sh --strict`, `npm run osc -- verify`, and `git diff --check` all pass. | Evidence: .osc/releases/2026-12-06-214-cleanup-detach-lomein-close-recovery-0351.md

## Verification steps

1. Run `npm run build` — core and `runtime-omx` TypeScript builds succeed with exit 0.
2. Run `npm test` — full Vitest suite (including new #312 CLI/Bash recovery tests, `tests/bench-harness.test.ts`, `tests/generated-scaffold-offline.test.ts`, and `tests/framework-cleanup-metric.test.ts`) passes with 0 failures.
3. Run `./verify.sh --strict`, `npm run osc -- verify`, and `git diff --check` — 0 failures and clean diffs.
4. Grep live non-historical paths for `lomein` / `john-lomein` — zero live hits.

## Open questions

- Owner publication gates (npm publish of `open-scaffold@0.35.1` and GitHub Release `v0.35.1`) remain explicitly held for owner sign-off after merge.
