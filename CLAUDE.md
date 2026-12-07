<!-- PAIRED VIEW: CLAUDE.md and AGENTS.md mirror the same project rules. Keep edits synced between both files. -->

# Claude Instructions

This is the `open-scaffold` repository: a small, zero-dependency CLI for honest branch shift notes, dual-fingerprint local test receipts, optional offline session-history capture, and a 3-tool read-only MCP bridge for locked-down / no-shell AI hosts.

## Everyday workflow in this repo

1. **Start with handoff:** Run `npm run osc -- handoff` to read `.osc/context.md`, this branch's shift note (`.osc/handover.md` on `main` or `.osc/shifts/<branch>.md` on feature branches), live Git state, and local check receipts.
2. **Run checks with `osc check`:** Wrap verification commands (`npm run osc -- check -- npm run build`, `npm run osc -- check -- npm test`) so the next session sees real exit codes and whether code actually changed since the last pass.
3. **Honest skip-rerun rule:** If a passing receipt reports `unchanged` or `differs only at handover path`, you may skip rerunning checks whose inputs did not change (same local checkout only; gitignored files and unwrapped runs are outside Git observation). Always rerun after code changes.
4. **Update your shift note before pausing or switching tools:** Run `npm run osc -- handover --state "..." --decision "..." --dead-end "..." --next "..."` (alias: `note`).
5. **Keep secrets and private paths out of git:** Run `npm run osc -- scan` before committing.

## Repo rules & verification floor

- Keep the codebase small, sharp, and honest. `tests/framework-cleanup-metric.test.ts` enforces the maintained TypeScript file and line budget.
- Keep `AGENTS.md` and `CLAUDE.md` synced.
- Keep all generated downstream files (`osc init`, `SKILL.md`) 100% offline-safe (no live `github.com` URLs, exact pinned version `packageVersion()`, never `@latest` or semver ranges).
- Before opening or updating a PR, run `npm run build`, `npm test`, and `npm run osc -- scan`.
- Humans own merge, npm publish, and GitHub releases. Nothing in Open Scaffold self-approves or spawns agents.
