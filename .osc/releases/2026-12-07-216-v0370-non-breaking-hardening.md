# Release / Evidence Note: 216-v0370-non-breaking-hardening

## Summary

Implemented the strictly non-breaking `0.37.0` hardening release candidate addressing all 7 defects uncovered by the adversarial value audit and scoping review ahead of the preregistered 22-session Enterprise Simulation Protocol: single-pass dual-fingerprint `osc check` with exact `v0.36.0` v1 compatibility and additive v2 `non_handover_fingerprint`, non-destructive span-patching `osc handover` / `osc note` preserving front matter, comments, inline code spans, and fenced blocks byte-for-byte, lossless `.osc/context.md` `## Constraints` and recency rendering with a 600-char compact omission policy, opt-in compact MCP `get_handoff({ include_history: false })` guaranteed `≤ 6,000` UTF-8 bytes and schema-safe off-branch `get_shift`, offline-clean `SKILL.md` aligned with clean-init `AGENTS.md`, honest retirement of the synthetic `4.330033x` token claim while preserving `osc prove`, and the pinned 24-file (`9,221` gross LOC) legacy freeze manifest in `docs/STABILITY.md` (keeping observed publication at `0.36.0`).

## Traceability

- Roadmap / issue / task: Option 2 Step 1 (`v0.37.0` non-breaking hardening ahead of the preregistered 22-session Enterprise Simulation Protocol and post-simulation `v0.40.0` cleanup).
- Plan: `.osc/plans/done/216-v0370-non-breaking-hardening.md`
- Run ID / run packet: N/A — owner-approved co-founder implementation with 7-turn read-only adversarial Codex review (`open-scaffold-v0370-review`, Turn 7 verdict: `SIGN_OFF`, 0 findings); no core runtime spawn.
- Branch / PR: `feat/0370-non-breaking-hardening` (PR opened for owner review and merge).

## Verification

- `npm run osc -- plan validate 216-v0370-non-breaking-hardening --strict` — PASS (0 issues).
- `npm run build` — PASS (core and `packages/runtime-omx` TypeScript builds succeeded, exit 0).
- `npm test` — PASS (60 test files / 1,366 tests passed, 0 failed, including pinned `2b0f8e5` v0.36.0 fingerprint oracle compatibility with isolated Git config, `diff.relative=true` + `diff.noprefix=true` coverage, `status.renames=false` staged rename reconciliation, SHA-256 repo + detached/orphan/unborn branch + fatal config / invalid `GIT_DIR` / broken worktree / initial `rev-parse` timeout guards, bounded untracked reads, POSIX literal backslash replay cwd, CommonMark inline/wrapped code-span + HTML comment + YAML front matter + CRLF/LF fence preservation in `tests/shift-and-check.test.ts`, populated 186/159 + 5 UTF-8 dirty paths + >600-byte UTF-8 branch compact MCP `≤ 6,000` B wire checks and closed 3-key `get_shift` schema matrix in `tests/mcp-server.test.ts`, no-shift golden hash preservation in `tests/resume.test.ts`, offline packaged `SKILL.md` checks in `tests/package-payload.test.ts` and `tests/generated-scaffold-offline.test.ts`, retired synthetic proof checks in `tests/public-positioning.test.ts`, and `tests/framework-cleanup-metric.test.ts` at 18,744 physical TypeScript LOC across 43 files `≤ 18,750`).
- GitHub Codex review follow-up: retained failed check receipts as actionable in `src/resume.ts` after `handover_only_changed` edits (both with and without recorded `Next Step`) while keeping passing checks suppressed; regression tested in `tests/shift-and-check.test.ts`.
- `npm run test:runtime-omx` — PASS (5 test files / 47 tests passed, 0 failed).
- `./verify.sh --strict` — PASS (9 pass, 0 fail, 18 pre-existing historical plan warnings).
- `npm run osc -- verify` — PASS (`Scaffold verification passed.`).
- `npm run osc -- verify --evidence-chain --plan 216-v0370-non-breaking-hardening --strict` — PASS (evidence chain valid after closeout).
- `git diff --check` — PASS (clean).
- Independent read-only Codex adversarial review (`open-scaffold-v0370-review`, 7 turns) — `SIGN_OFF` with 0 findings on Turn 7 after verifying live LF/CRLF handover fixtures, compact MCP wire sizes (`4,998` B live Plan 216 tree; `3,230` B on 804-byte UTF-8 branch fixture), Git failure isolation, pinned v0.36.0 parity, and readable 18,743-LOC ceiling compliance.

## Outcome

All 7 `0.37.0` non-breaking hardening deliverables and version candidate pins are implemented, verified locally, and signed off by adversarial review on `feat/0370-non-breaking-hardening`. Zero breaking removals were introduced; `0.35.x`/`0.36.x` CLI commands, receipts, no-shift golden hashes, default `get_handoff` responses, and the closed 3-key `get_shift` top-level schema remain intact. `docs/STABILITY.md` keeps observed publication at `0.36.0` until owner release gates complete. Owner review, PR merge, npm publication of `open-scaffold@0.37.0`, and GitHub Release `v0.37.0` remain explicitly held for the human owner.

approval.status: weak_approved
approval.rationale: Local implementation, full verification (`npm run build`, 60-suite 1,366-test core run, 5-suite 47-test runtime-omx run, `./verify.sh --strict`, `osc verify`, `git diff --check`, and strict evidence-chain check), and 7-turn read-only adversarial Codex review (`open-scaffold-v0370-review`, Turn 7 `SIGN_OFF`, 0 findings) pass for this `0.37.0` PR candidate. Human owner review, PR merge, npm publication of `open-scaffold@0.37.0`, and GitHub Release `v0.37.0` remain explicitly held owner gates.

## Follow-up

- Owner reviews and merges the `0.37.0` PR after GitHub CI passes.
- Owner triggers `.github/workflows/publish-npm.yml` for `0.37.0` (`latest`), creates GitHub Release `v0.37.0`, and updates observed publication facts in `docs/STABILITY.md` / `docs/CHANGELOG.md`.
- Step 2 (after `v0.37.0` ships): run the preregistered 22-session Enterprise Simulation Protocol against shipped `open-scaffold@0.37.0`, then execute the empirical `v0.40.0` cleanup release strictly from simulation verdicts.
