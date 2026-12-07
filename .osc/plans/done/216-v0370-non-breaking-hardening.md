# Plan: 216-v0370-non-breaking-hardening

## Status

done

## Context

`open-scaffold@0.36.0` is live on npm (`latest`) and GitHub Releases (`v0.36.0`). A live 3-round adversarial value audit and 5-turn scoping review with Astra exposed 7 concrete defects in `v0.36.0` (self-invalidating `osc check → osc handover → osc handoff` flow, lossy `osc handoff` context/list truncation, destructive full-file `osc handover` rewrites, 39 KB MCP `get_handoff` payload + off-branch `get_shift` check leakage, bundled `SKILL.md` contradicting clean-init instructions and linking to `github.com`, an outdated `4.330033x` synthetic token claim, and an unpinned legacy freeze manifest). The founder approved Option 2: ship strictly non-breaking hardening in `v0.37.0` first before executing the preregistered 22-session Enterprise Simulation Protocol on shipped `v0.37.0`.

## Goal

Ship `0.37.0` with all 7 strictly non-breaking defect fixes, honest docs/positioning, a pinned 24-file (`9,221` gross LOC) freeze manifest ahead of the post-simulation cleanup release, and full RC verification coverage — preserving 100% backward compatibility with `0.35.x`/`0.36.x` CLI commands, receipts, no-shift golden hashes, and default MCP schemas.

## Constraints / Out of scope

- Zero breaking removals or default contract breaks in `0.37.0`: keep all existing CLI commands, `tests/resume.test.ts:429` no-shift golden hashes, default/omitted/`true` `get_handoff` full payloads, and closed 3-key top-level `get_shift` `outputSchema` intact.
- Maintain readable code within the founder-approved temporary ceiling of `≤ 18,750` physical TS LOC across `43` files (`tests/framework-cleanup-metric.test.ts`) — zero new files, zero premature `v0.40.0` deletions, zero code compression.
- Defer `src/cli.ts` lazy-loading refactors and live Enterprise Simulation sessions until after `v0.37.0` ships.
- Do not publish to npm or create a GitHub Release in this slice; keep `docs/STABILITY.md` observed publication at `0.36.0` until owner release gates run.

## Files to touch

- `src/shift.ts` — single-pass dual-fingerprint observation (exact v1 `working_tree_fingerprint` + in-memory path-delimited v2 `non_handover_fingerprint`, aggregate `8,000 ms` / `32 MiB` budget, SHA-1/SHA-256 `HEAD^{commit}` + `git show-ref --exists` unborn/orphan detection, failed-read exclusion from `mutated_during_run`, exact nullable branch matching, strict 8-rule precedence), plus non-destructive span-patching `writeShiftHandover` (reader spelling precedence + last occurrence) without auto-copying local receipts into `## Verified`.
- `src/resume.ts` — honest `Last local run` / `Git-visible snapshot` wording, Gear 1 primary `Next Step` preservation with secondary command-specific rerun advice (preserving Gear 2 gate/plan precedence), section-aware `.osc/context.md` parsing preserving `## Constraints`, last-4 decisions/dead-ends with `(+N older in <path>)` counts, and explicit 600-char compact omission policy.
- `src/mcp-tools.ts` and `src/mcp-server.ts` — opt-in `get_handoff({ include_history: false })` capping `done_slices`/`evidence` to last 5 lexically sorted entries + totals + `history_truncated` + omitting `output_tail` + scoped compact `content[0].text` (`≤ 6,000` UTF-8 bytes on `2b0f8e5`-scale fixture) while preserving exact default/`true` payloads; `get_shift` provenance fields (`requested_branch`, `observed_branch`, `note_source`, `checks_scope`, `checks_note`) inside open `shift` object preserving closed 3-key top-level schema and returning `observed_checks: []` off-branch.
- `SKILL.md` — align with clean-init `AGENTS.md` Two-Gear contract, preserve `name: oscd`, remove `github.com` URLs, and pin `0.37.0`.
- `README.md`, `docs/STABILITY.md`, `docs/PROOF_HARNESS.md`, `docs/FAQ.md`, `docs/CHANGELOG.md`, `examples/proof/README.md`, `REPRODUCE.md`, `LLM_QUICKSTART.md`, `docs/START_HERE.md`, `docs/RESUME_WALKTHROUGH.md`, `docs/examples/README.md`, `.devcontainer/Dockerfile`, `package.json`, `package-lock.json` — retire `4.330033x` token claim honestly, document dual-fingerprint limits, publish pinned 24-file (`9,221` gross LOC) freeze manifest + stage-aware live caller map + deprecation of the 5 retired-candidate commands (`first-run`, `pr check`, `schemas`, `compare`, `trace`), and align `0.37.0` candidate pins.
- `tests/shift-and-check.test.ts`, `tests/resume.test.ts`, `tests/mcp-server.test.ts`, `tests/generated-scaffold-offline.test.ts`, `tests/package-payload.test.ts`, `tests/public-positioning.test.ts`, `tests/framework-cleanup-metric.test.ts`, `tests/first-run-docs.test.ts`, `tests/devcontainer.test.ts` — full RC test coverage for all 7 deliverables and compatibility contracts.
- `.osc/releases/` — evidence note for this plan.

## Acceptance criteria

- [x] `osc check` preserves exact v1 `working_tree_fingerprint` compatibility (`v0.36.0` ↔ `v0.37.0`) while computing additive single-pass v2 `non_handover_fingerprint` with `8,000 ms` / `32 MiB` aggregate budgets, SHA-1/SHA-256 `HEAD^{commit}`, `git show-ref --exists` unborn/orphan detection, strict branch-identity filtering, failed-read mid-run guard, and 8-rule precedence; `osc handoff` uses honest `Last local run` / `Git-visible snapshot` wording and keeps Gear 1 `Next Step` primary while preserving Gear 2 gate routing. | Evidence: src/shift.ts, src/resume.ts, tests/shift-and-check.test.ts, .osc/releases/2026-12-07-216-v0370-non-breaking-hardening.md
- [x] `osc handoff` preserves `.osc/context.md` `## Constraints` by section, keeps legacy `MISSION.md` precedence and `tests/resume.test.ts:429` no-shift golden hashes intact, renders the last 4 decisions and dead ends with `(+N older in <path>)` counts, and enforces an explicit 600-char compact omission policy reserving readable `Next Step` and file paths. | Evidence: src/resume.ts, tests/resume.test.ts, tests/shift-and-check.test.ts, .osc/releases/2026-12-07-216-v0370-non-breaking-hardening.md
- [x] `osc handover` / `osc note` patches only requested standard section spans using the reader's exact heading spelling precedence and last-occurrence target, preserves all untouched spans byte-for-byte, stops auto-copying local receipts into `## Verified`, and labels existing `## Verified` prose as recorded history with unverified authorship. | Evidence: src/shift.ts, src/resume.ts, tests/shift-and-check.test.ts, .osc/releases/2026-12-07-216-v0370-non-breaking-hardening.md
- [x] MCP `get_handoff` preserves full history, output tails, and pretty-printed text when `include_history` is omitted or `true`, while opt-in `include_history: false` returns `≤ 6,000` UTF-8 bytes JSON-RPC body on a `2b0f8e5`-scale fixture (`186` done / `159` evidence) with `history_truncated` and totals; `get_shift` preserves the pinned closed 3-key `v0.36.0` top-level `outputSchema`, places `requested_branch`/`observed_branch`/`note_source`/`checks_scope`/`checks_note` inside `shift`, and never leaks off-branch checks. | Evidence: src/mcp-tools.ts, src/mcp-server.ts, tests/mcp-server.test.ts, .osc/releases/2026-12-07-216-v0370-non-breaking-hardening.md
- [x] Bundled `SKILL.md` aligns with clean-init `AGENTS.md`, preserves `name: oscd`, removes `github.com` URLs, and passes packaged offline `--skill repo` and `--skill user` checks with exact `0.37.0` pins. | Evidence: SKILL.md, tests/generated-scaffold-offline.test.ts, tests/package-payload.test.ts, .osc/releases/2026-12-07-216-v0370-non-breaking-hardening.md
- [x] `README.md`, `docs/FAQ.md`, `docs/PROOF_HARNESS.md`, `examples/proof/README.md`, and `tests/public-positioning.test.ts` retire the synthetic `4.330033x` token claim honestly while preserving legacy `osc prove` receipts; `docs/STABILITY.md` publishes the exact 24-file (`9,221` gross LOC) freeze manifest, stage-aware caller replacement map, and deprecation notice ahead of `v0.40.0` while keeping observed publication at `0.36.0`. | Evidence: README.md, REPRODUCE.md, docs/FAQ.md, docs/PROOF_HARNESS.md, docs/STABILITY.md, tests/public-positioning.test.ts, .osc/releases/2026-12-07-216-v0370-non-breaking-hardening.md
- [x] Maintained TypeScript source stays `≤ 18,750` physical LOC across `43` files, and `npm run build`, `npm test`, `./verify.sh --strict`, `npm run osc -- verify`, and `git diff --check` all pass with zero failures. | Evidence: tests/framework-cleanup-metric.test.ts, .osc/releases/2026-12-07-216-v0370-non-breaking-hardening.md

## Verification steps

1. Run `npm run osc -- plan validate 216-v0370-non-breaking-hardening --strict` — exits 0 with zero issues.
2. Run `npm run build` — both core and `runtime-omx` TypeScript builds pass cleanly.
3. Run `npm test` — all Vitest suites (including new dual-fingerprint, span-patching, MCP compact/schema, offline skill, positioning, and LOC budget tests) pass with 0 failures.
4. Run `./verify.sh --strict`, `npm run osc -- verify`, and `git diff --check` — 0 failures and clean diffs.

## Open questions

- Owner gates remain held for PR merge, npm publish of `open-scaffold@0.37.0`, and GitHub Release `v0.37.0` (after which the preregistered 22-session Enterprise Simulation runs against shipped `v0.37.0`).
