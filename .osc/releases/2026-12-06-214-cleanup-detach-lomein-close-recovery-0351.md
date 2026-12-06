# Release / Evidence Note: 214-cleanup-detach-lomein-close-recovery-0351

## Summary

Detached John Lomein permanently from live Open Scaffold surfaces (and retired plan `184`), implemented a backward-compatible partial-close diagnostic and idempotent `--recover-mission` recovery route for issue #312 across both `osc close` and `./close.sh`, salvaged the `REPRODUCE.md` / `docs/PROOF_HARNESS.md` honesty updates and `tests/bench-harness.test.ts` coverage (parking plan `211` in `blocked/`), and prepared the `0.35.1` security release candidate pending owner merge and publication gates.

## Traceability

- Roadmap / issue / task: Fixes https://github.com/graphanov/open-scaffold/issues/312; advances https://github.com/graphanov/open-scaffold/issues/324 toward owner-gated `0.35.1` publication; follows merged PRs #326, #327, #328, #329, #330 and closed PRs #323, #331 plus closed issues #280, #311, #313, #314, #315, #316, #317, #318.
- Plan: `.osc/plans/done/214-cleanup-detach-lomein-close-recovery-0351.md`
- Run ID / run packet: N/A — direct owner-guided maintenance session; no core runtime spawn.
- Branch / PR: `chore/detach-lomein-close-recovery-0351` (PR opened for owner review and merge).

## Verification

- `npm run build` — PASS (core and `packages/runtime-omx` TypeScript builds succeeded, exit 0).
- `npm test` — PASS (58 test files / 1,337 tests passed, 0 failed, including new `#312` CLI and Bash `--recover-mission` recovery tests, `tests/bench-harness.test.ts`, `tests/generated-scaffold-offline.test.ts` pinned to `0.35.1`, and `tests/framework-cleanup-metric.test.ts` at 17,113 physical TypeScript lines).
- `./verify.sh --strict` — PASS (9 pass, 0 fail, 18 historical pre-existing plan warnings).
- `npm run osc -- verify` — PASS (`Scaffold verification passed.`).
- `git diff --check` — PASS (clean).
- Live `john-lomein` audit — PASS (zero live hits across `ROADMAP.md`, `README.md`, `src/`, `docs/`, `.github/`, and `.osc/plans/{active,backlog,blocked}/`; local LaunchAgent, Codex automation, and `~/.john-lomein/instances/open-scaffold` removed).

## Outcome

Code, tests, documentation, plan retirement, and `0.35.1` candidate preparation are complete on branch `chore/detach-lomein-close-recovery-0351` and verified locally. Owner review, merge to `main`, npm publication of `open-scaffold@0.35.1`, GitHub Release `v0.35.1`, and closure of #324 remain explicitly owner-gated.

## Follow-up

- Owner reviews and merges the PR to `main` (closing #312).
- Owner triggers `.github/workflows/publish-npm.yml` for `0.35.1` (`latest`), creates GitHub Release `v0.35.1`, updates `docs/STABILITY.md` observed publication facts, and closes #324.
- Next product milestone (`0.36.0`): address #325 (zero-clutter interactive/idempotent `osc init`, Two-Gear `.osc/` handover workflow, provider-neutral git support) and begin deprecating retired subsystems per the Co-Founder Strategy & Reset Blueprint.
