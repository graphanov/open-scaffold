# Release / Evidence Note: 215-v0360-clean-osc-two-gear-handover

## Summary

Implemented the `0.36.0` Two-Gear shift handover notebook and observed proof release candidate addressing enterprise feedback in #325: ultra-clean 3-file `.osc/` default setup with interactive/scriptable 2-question `osc init` (safe delimited instruction-block appending + optional `~/.agents/skills` / `.agents/skills` install), branch-aware Gear 1 shift handovers (`osc handover` / `osc note` writing `.osc/handover.md` on default branches and `.osc/shifts/<branch>.md` on feature branches), deterministic `osc check -- <cmd>` receipts with automatic `FRESH`/`STALE` detection, unified `osc handoff` / MCP (`get_handoff`, `get_shift`) with full `0.35.x` backward compatibility, legacy command deprecation labels, and plain-English README/SKILL positioning.

## Traceability

- Roadmap / issue / task: Addresses https://github.com/graphanov/open-scaffold/issues/325.
- Plan: `.osc/plans/done/215-v0360-clean-osc-two-gear-handover.md`
- Run ID / run packet: N/A — owner-guided co-founder design and implementation; no core runtime spawn.
- Branch / PR: `feat/0360-two-gear-handover` (PR opened for owner review and merge).

## Verification

- `npm run build` — PASS (core and `packages/runtime-omx` TypeScript builds succeeded, exit 0).
- `npm test` — PASS (60 test files / 1,359 tests passed, 0 failed, including new `tests/clean-init.test.ts` with legacy `--dry-run` and mixed-flag validation, `tests/shift-and-check.test.ts` with git-worktree-root untracked-directory content hashing, fail-closed oversized-diff observation, recursive dirty submodule fingerprinting, mid-run working-tree mutation detection, Gear 1 shift precedence over backlog-only plans, symlink-escape containment for `.osc` and `.osc/shifts`, branch-slug collision safety, monorepo subdirectory `osc check` `cwd` preservation, and lossless safe `replay_argv` shell-quoted stale rerun commands, packed npm tarball `SKILL.md` installation verification in `tests/package-payload.test.ts`, clean-init offline-clean checks in `tests/generated-scaffold-offline.test.ts`, serialized JSON-RPC contract checks for all 12 MCP read tools including `get_shift` in `tests/mcp-server.test.ts`, byte-identical legacy JSON compatibility in `tests/resume.test.ts`, and `tests/framework-cleanup-metric.test.ts` at 18,321 physical TypeScript lines across 43 files).
- `./verify.sh --strict` — PASS (9 pass, 0 fail, 18 pre-existing historical plan warnings).
- `npm run osc -- verify` — PASS (`Scaffold verification passed.`).
- `git diff --check` — PASS (clean).

## Outcome

All `0.36.0` candidate changes are implemented and verified locally on `feat/0360-two-gear-handover`. Existing `0.35.x` root `MISSION.md` repositories, legacy `--tier` flags, and deprecated legacy commands remain functional with zero forced migration. External local bridges remain untouched. Owner review, PR merge, npm publication of `open-scaffold@0.36.0`, and GitHub Release `v0.36.0` remain explicitly owner-gated.

## Follow-up

- Owner reviews and merges the `0.36.0` PR after CI and Codex Code Review pass.
- Owner triggers `.github/workflows/publish-npm.yml` for `0.36.0` (`latest`), creates GitHub Release `v0.36.0`, updates `docs/STABILITY.md` / `docs/CHANGELOG.md` publication facts, and follows up with `@ntherrien` on #325.
- Future release (`0.37.0` / `0.40.0`): remove deprecated legacy subsystems after existing users have a smooth upgrade window.
