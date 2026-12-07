# Shift Handover

## State

Shipped `open-scaffold` v0.40.0 ("small, sharp, and honest") from `main` @ `06a2059`. Maintained TypeScript trimmed by 60.6% from 18,744 lines across 43 files to 7,383 lines across 13 files.

## Decisions

- Cut all 24 frozen legacy files (9,221 lines) and all 5 Gear 2 plan/amendment/evidence modules (2,094 lines), plus superseded `src/handoff.ts`, 5 retired GitHub workflows, root shell scripts, `python/`, and `.devcontainer/`.
- Kept and hardened Gear 1 branch-aware shift handovers (`osc init`, `osc handover`/`osc note`, `osc handoff`/`osc resume`, `osc status`), dual-fingerprint `osc check` receipts, and `osc scan` (renamed from `osc doctor --check secret-scan`).
- Shrunk MCP strictly to the 3 read-only Gear 1 tools (`get_handoff` compact <= 6,000 wire bytes by default, `get_shift` with off-branch/detached/non-Git check isolation, and `get_status`) for locked-down / no-shell AI hosts.
- Kept passive `osc capture` strictly for offline session-history/audit review and fixed Codex 0.146 `custom_tool_call` parsing in `src/capture.ts`.
- Rewrote `README.md`, `SKILL.md`, mirrored `AGENTS.md`/`CLAUDE.md`, and the 8 surviving `docs/` files in plain English with a clear migration pointer to `open-scaffold@0.37.0`.

## Dead Ends

- Formal plans, amendments, and evidence chains added +69% total author+review time with zero extra review defects caught versus plain Git + Markdown in the 22-session v0.37.0 enterprise trial.

## Verified

- `npm run build` passed.
- `npm test` (16 test files, 222 tests, including packed npm newcomer E2E, Codex 0.146 regressions, and multi-batch secret-scan regressions) passed.
- `node tests/native-windows-smoke.mjs` passed.
- `npm run osc -- scan` passed.

## Next Step

Await owner review, CI green on PR, human merge, npm publish, and GitHub Release for `v0.40.0`.
