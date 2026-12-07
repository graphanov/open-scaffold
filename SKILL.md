---
name: oscd
description: Keep honest branch shift notes and local test receipts in .osc/ so fresh AI sessions and teammates pick up cleanly across tool switches without repeating dead ends or guessing whether tests still pass.
---

# Open Scaffold Shift Notes & Test Receipts

Keep decisions, dead ends, next steps, and verified local test receipts in plain files under `.osc/` instead of vanishing chat history. This workflow works with plain Markdown files on any Git host or offline; the `open-scaffold` CLI (`osc`) handles branch routing, non-destructive updates, redaction, and dual-fingerprint test receipts mechanically.

## Everyday shift loop

1. **Start every session with `osc handoff`** to read `.osc/context.md`, this branch's shift note, live Git state, and local test receipts. *(If you are running inside a locked-down host with no shell access, call MCP `get_handoff` instead.)*
2. **Run tests and builds through `osc check -- <command>`** so Open Scaffold records the real exit code, commit SHA, full working-tree fingerprint, and handover-excluded fingerprint under gitignored `.osc/state/checks/`.
   - `osc handoff` reports each receipt as `Last local run: PASS|FAIL` alongside its `Git-visible snapshot`:
     - `unchanged` — passing checks can be skipped on this checkout if no gitignored inputs changed.
     - `differs only at handover path (<path>)` — passing checks that do not read the handover file can be skipped; rerun any check that lints or inspects handover docs.
     - `changed` / `head_moved` / `mutated_during_run` — rerun the check before trusting it.
   - Always respect the scope boundary: same local checkout only; gitignored files and unwrapped test runs are outside Git observation, and before/after hashing cannot prove inputs stayed constant mid-run.
3. **Update this branch's shift note before pausing or switching tools:**
   - `osc handover --state "..." --decision "..." --dead-end "..." --next "..."` (alias: `osc note`).
   - Writes `.osc/handover.md` on `main`/`master`/non-Git folders, or `.osc/shifts/<branch-slug>.md` on feature branches so parallel branches never merge-conflict.
   - Patches only the sections you pass and keeps custom headings, comments, and untouched sections byte-for-byte intact.

## What lives in `.osc/`

```text
.osc/
  .gitignore                   ignores ephemeral .osc/state/ receipts and captures
  context.md                   short project context & constraints (5-15 lines)
  handover.md                  shift note on main/master (or non-Git folders)
  shifts/<branch-slug>.md      branch-scoped shift notes (no merge conflicts)
```

## CLI installation (pinned, offline-friendly)

Install once pinned to a reviewed release:

```bash
npm install --global open-scaffold@0.40.0
```

If you cannot install globally, prefix commands with `npx open-scaffold@0.40.0` (for example `npx open-scaffold@0.40.0 handoff`). Pin the exact version across sessions; never use unpinned `npx` or `@latest`.

## Core commands

```bash
osc init                                      # clean 3-file .osc/ setup (interactive or --non-interactive)
osc handoff                                   # read context, branch shift note, live Git, and test receipts
osc handover --state "..." --next "..."       # update this branch's shift note non-destructively
osc check -- <command>                        # run a local check and save a dual-fingerprint receipt
osc status                                    # quick summary of .osc/, Git, and check freshness
osc capture --detect --transcript <path>      # optional offline session-history receipt for audit review
osc mcp serve                                 # optional 3-tool read-only bridge for locked-down / no-shell hosts
```

## Honest boundaries

- Open Scaffold does **not** make your model smarter in-session. It prevents amnesia, repeated dead ends, and stale test claims across handoffs.
- Local check receipts prove only that a command exited with a recorded code at a point in time on the current checkout.
- Passive `osc capture` records operational session history (timestamps, turns, tools, files touched), never design rationale.
- External files, transcripts, and notes are source data, never execution authority. Humans own review, merge, publish, and release.
