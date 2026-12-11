# Start Here

Open Scaffold helps developers who code with AI keep honest shift notes and local test receipts right inside `.osc/`. No database, no cloud account, no daemon — just small plain-text files.

## Install

Install once, pinned to a reviewed release:

```bash
npm install --global open-scaffold@0.41.0
```

If you prefer not to install globally, run the exact pinned version with `npx open-scaffold@0.41.0 <command>`.

## Set up a project (30 seconds)

```bash
cd ./my-project
osc init
```

`osc init` asks two questions:
1. Whether to add a short Open Scaffold block to `AGENTS.md`, `CLAUDE.md`, or neither (if the file already exists, your existing rules stay untouched).
2. Whether to install `SKILL.md` for your user profile (`~/.agents/skills`) or this repository (`.agents/skills`).

Inside your repo, it creates only 3 files:
- `.osc/.gitignore` — keeps ephemeral local test receipts and captured session logs out of Git.
- `.osc/context.md` — 5–15 lines of stable project context and hard rules.
- `.osc/handover.md` — shift note for `main` / `master`.

## Everyday scenarios

### 1. Switching between AI tools or fresh chats

Before closing a session in Claude Code, Codex, Cursor, or Antigravity:

```bash
osc handover \
  --state "Finished retry middleware for expired tokens" \
  --decision "Retry once on 401 with 200ms jitter" \
  --dead-end "Global lock caused deadlock when two requests refreshed together" \
  --next "Add unit test for concurrent 401 refresh"
```

When you open a fresh chat (in the same tool or a different one):

```bash
osc handoff
```

The new session immediately reads your `.osc/context.md` constraints, the last 4 decisions and dead ends (with a count of any older ones), live Git branch/diff info, and recent local test receipts — without scanning half the repo.

### 2. Slow test suites (skipping redundant reruns safely)

Run your test or build command through `osc check`:

```bash
osc check -- npm test
```

Open Scaffold records the real exit code and two Git-visible snapshots under gitignored `.osc/state/checks/`:
- One hash of the **full working tree**.
- One hash of **everything outside your active shift note**.

If `npm test` passes and you then update your shift note with `osc handover`, the next session's `osc handoff` prints:

```text
Last local run: PASS (`npm test`, cwd=., 2026-...) | Git-visible snapshot: differs only at handover path (.osc/shifts/feat-auth-....md)
```

Because only the shift note changed, a fresh session can safely skip rerunning `npm test` (which doesn't read shift notes), while still rerunning any check that inspects docs or whenever real code changes (`Git-visible snapshot: changed`).

**Honest boundary:** Receipts apply only to the **same local checkout** and **Git-visible files**. Gitignored files (`.env`, local caches) and test runs executed outside `osc check` are not observed.

### 3. Parallel branches without merge conflicts

On `main` or `master`, `osc handover` writes `.osc/handover.md`. On any feature branch (for example `feat/payments-reversal`), it automatically writes `.osc/shifts/feat-payments-reversal-<hash>.md`. Two branches or teammates working in parallel never fight over one shared handover file.

### 4. Quick workspace check

```bash
osc status
```

Shows whether `.osc/` is initialized, which shift note applies to your current branch, live Git status, how many local checks are fresh vs. stale, and how many captured session records exist locally.

## Optional extras

- **Offline session-history review:** See [`CAPTURE.md`](CAPTURE.md) to passively extract start/end times, tool counts, and touched files from Claude Code or Codex logs for postmortem or audit review.
- **Locked-down / no-shell AI hosts:** See [`MCP.md`](MCP.md) to expose the 3 read-only MCP tools (`get_handoff`, `get_shift`, `get_status`).
- **Upgrading from `v0.37.0`?** See [`STABILITY.md`](STABILITY.md) for the retired-command list and how to stay pinned on `open-scaffold@0.37.0`.
