# Plan: 215-v0360-clean-osc-two-gear-handover

## Status

done

## Context

`open-scaffold@0.35.1` is live on npm and GitHub Releases (`v0.35.1`), closing #312 and #324. Enterprise user feedback in issue #325 and our co-founder alignment identified the focused product identity for `0.36.0`: a zero-ceremony, git-native **shift handover notebook + observed proof envelope** inside `.osc/`, with strict backward compatibility for existing `0.35.x` repositories.

## Goal

Ship `0.36.0` with an ultra-clean 3-file `.osc/` default setup, 2-question interactive/scriptable `osc init`, branch-aware Gear 1 shift handovers (`.osc/handover.md` on default branch, `.osc/shifts/<branch-slug>.md` on feature branches), deterministic `osc check -- <cmd>` receipts with automatic `STALE` detection, unified `osc handoff` / MCP reads across both `0.36.0` and `0.35.x` layouts, deprecated legacy surfaces hidden from default help, and a plain-English README/SKILL rewrite.

## Constraints / Out of scope

- Keep 100% backward compatibility for existing `0.35.x` repositories (`MISSION.md` at root, `.osc/plans/`, `.osc/releases/`, `--tier min|standard|max`, and existing CLI/MCP commands).
- Do not delete legacy commands (`review`, `analyze`, `gate`, `evolve`, `run`, `delegate`, `start`, `cockpit`, `bench`, `prove`, `feedback`) in `0.36.0` — hide them from default core help and mark them deprecated in `osc help --all` and `docs/STABILITY.md`.
- Do not couple or modify external local bridges (such as `astra-bridge`); keep Open Scaffold 100% git-host neutral and offline-clean (no `github.com` or unpinned `npx`/`@latest` references in generated files).
- Do not publish to npm or create a GitHub Release in this slice; keep `docs/STABILITY.md` observed publication at `0.35.1` until owner release gates run.

## Files to touch

- `src/shift.ts` — new module for live git observation, branch-aware Gear 1 shift handovers (`osc handover`/`osc note`), and deterministic `osc check -- <cmd>` receipts with automatic `STALE` freshness checks.
- `src/init.ts` — new clean 3-file `.osc/` default init (`initializeCleanScaffold`, preview, interactive 2-question prompt, managed instruction block append/update, optional skill install into `~/.agents/skills` or `.agents/skills`) alongside full legacy `--tier` compatibility.
- `src/scaffold.ts` — recognize clean `0.36.0` `.osc/context.md` / `.osc/handover.md` roots alongside legacy `MISSION.md` roots, lazily create `.osc/plans/` on Gear 2 opt-in, and support `.osc/CHANGELOG.md` when root `MISSION.md` is absent.
- `src/resume.ts` and `src/mcp-tools.ts` — include branch-aware `shift_handover`, `observed_git`, and `observed_checks` (with `FRESH`/`STALE` status) in `osc handoff`, `osc handoff --json`, and MCP `get_handoff` + `get_shift`.
- `src/cli.ts` — wire `osc init` clean mode, `osc handover`/`osc note`, `osc check -- <cmd>`, refocus `coreHelp()` on the clean Two-Gear workflow, and mark legacy commands deprecated under `osc help --all`.
- `README.md`, `SKILL.md`, `docs/START_HERE.md`, `docs/STABILITY.md`, `docs/CHANGELOG.md`, `LLM_QUICKSTART.md`, `REPRODUCE.md`, `docs/RESUME_WALKTHROUGH.md`, `docs/examples/README.md`, `.devcontainer/Dockerfile`, `package.json`, `package-lock.json` — plain-English `0.36.0` rewrite, deprecation docs, and `0.36.0` candidate version pins.
- `tests/shift-and-check.test.ts`, `tests/clean-init.test.ts`, `tests/cli-init.test.ts`, `tests/cli-lifecycle-help.test.ts`, `tests/public-positioning.test.ts`, `tests/generated-scaffold-offline.test.ts`, `tests/first-run-docs.test.ts`, `tests/devcontainer.test.ts`, `tests/framework-cleanup-metric.test.ts`, `tests/mcp-server.test.ts` — full regression and new-feature test coverage.
- `.osc/releases/` — evidence note for this plan.

## Acceptance criteria

- [x] `osc init` defaults to creating only 3 files inside `.osc/` (`.osc/.gitignore`, `.osc/context.md`, `.osc/handover.md`), supports interactive 2-question setup and scriptable flags (`--instructions agents|claude|none`, `--skill user|repo|none`, `--dry-run`, `--non-interactive`), appends a delimited managed block without overwriting existing instruction files, is idempotent on repeat runs, and generates offline-clean files with zero unpinned `npx` or `github.com` refs. | Evidence: src/init.ts, src/cli.ts, tests/clean-init.test.ts, tests/generated-scaffold-offline.test.ts
- [x] `osc handover` / `osc note` writes branch-aware shift handovers (`.osc/handover.md` on `main`/`master`/non-git, `.osc/shifts/<branch-slug>.md` on feature branches) so parallel branches avoid merge conflicts, with secret redaction and optional archiving. | Evidence: src/shift.ts, src/cli.ts, tests/shift-and-check.test.ts
- [x] `osc check -- <cmd>` executes the local verification command, saves a redacted receipt under gitignored `.osc/state/checks/`, and `osc handoff` / MCP `get_handoff` automatically flags receipts as `FRESH` or `STALE` when commits or working-tree files change afterward. | Evidence: src/shift.ts, src/resume.ts, src/mcp-tools.ts, tests/shift-and-check.test.ts
- [x] `osc handoff` (Markdown & `--json`) and MCP (`get_handoff`, `get_shift`) work seamlessly on BOTH clean `0.36.0` 3-file repos AND legacy `0.35.x` `MISSION.md` repos without forcing migration or plans for small fixes. | Evidence: src/scaffold.ts, src/resume.ts, src/mcp-tools.ts, tests/resume.test.ts, tests/mcp-server.test.ts, tests/clean-init.test.ts
- [x] Default `osc --help` leads with the clean Two-Gear handover + observed proof workflow; legacy commands (`review`, `analyze`, `gate`, `evolve`, `run`, `delegate`, `start`, `cockpit`, `bench`, `prove`, `feedback`) remain functional and are labeled deprecated in `osc help --all` and `docs/STABILITY.md`. | Evidence: src/cli.ts, docs/STABILITY.md, tests/cli-lifecycle-help.test.ts
- [x] `README.md` and `SKILL.md` reflect the plain-English shift-handover + observed-proof identity, `0.36.0` candidate version pins are aligned, and `docs/STABILITY.md` keeps `0.35.1` as the observed published release. | Evidence: README.md, SKILL.md, docs/STABILITY.md, docs/CHANGELOG.md, package.json, tests/public-positioning.test.ts, tests/first-run-docs.test.ts
- [x] `npm run build`, `npm test`, `./verify.sh --strict`, `npm run osc -- verify`, and `git diff --check` all pass. | Evidence: .osc/releases/2026-12-06-215-v0360-clean-osc-two-gear-handover.md

## Verification steps

1. Run `npm run build` — core and `runtime-omx` builds pass with exit 0.
2. Run `npm test` — full Vitest suite (including new `tests/shift-and-check.test.ts` and `tests/clean-init.test.ts`, offline-clean checks, MCP tests, and updated LOC metric) passes with 0 failures.
3. Run `./verify.sh --strict`, `npm run osc -- verify`, and `git diff --check` — 0 failures and clean diffs.

## Open questions

- Owner gates remain held for PR merge, npm publish of `open-scaffold@0.36.0`, and GitHub Release `v0.36.0`.
