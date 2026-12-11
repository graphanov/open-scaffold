# Shift Handover

## State

Shipped `open-scaffold` v0.41.0 (local receipt and file-write hardening) from `main` @ `e970ce0`. Maintained TypeScript is 7,433 lines across 13 files.

## Decisions

- Hardened `evaluateCheckReceipts` (`src/shift.ts`) to ignore any Git-tracked receipt under `.osc/state/checks/` (root and monorepo subdirectories, failing closed on nested Git links or lookup errors), surfaced explicit warnings in `osc handoff` and `tracked_skipped` in `osc status`, and preserved the same boundary across MCP `get_handoff`, `get_shift`, and `get_status`.
- Added shared `writeFileNoFollow` (`O_NOFOLLOW` on POSIX) in `src/path-safety.ts` and switched `src/init.ts` and `src/shift.ts` writes (scaffold files, instruction files, skill files, shift handovers, and `.osc/.gitignore`) to non-following file writes with dangling-symlink checks in `osc init --dry-run`.
- Bumped package version and pinned CLI install references across `README.md`, `SKILL.md`, `docs/`, and `docs/CHANGELOG.md` to `0.41.0`.

## Dead Ends

- None.

## Verified

- `npm run build` passed.
- `npm test` (16 test files, 224 tests) passed.
- `node tests/native-windows-smoke.mjs` passed.
- `npm run osc -- scan` passed.

## Next Step

Ready for routine `v0.41.0` release verification and follow-on maintenance.
