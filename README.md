<div align="center">

# open-scaffold

**Honest shift notes and verified test receipts for developers who code with AI.**

Tiny plain-text files inside `.osc/` so fresh AI sessions, teammates, and different coding tools pick up cleanly without repeating dead ends or guessing whether tests still pass. Zero runtime dependencies. Works with any model, agent, or Git host.

[![License: MIT](https://img.shields.io/badge/License-MIT-black.svg)](LICENSE)
[![npm](https://img.shields.io/npm/v/open-scaffold.svg)](https://www.npmjs.com/package/open-scaffold)
[![Works with](https://img.shields.io/badge/Works%20with-Any%20agent-green.svg)](#just-plain-files)
[![Runtime deps](https://img.shields.io/badge/Runtime%20deps-Zero-blue.svg)](package.json)

</div>

## What it solves

If you work with AI coding tools every day, you have probably hit these four headaches:

1. **Switching between AI tools or fresh chats.** You finish half a feature in Claude Code, switch to Codex or Cursor tomorrow (or hand the branch to a teammate), and the new session has no idea what you already tried, what failed, or what to do next.
2. **Slow test suites.** You run a slow test suite, it passes, then you write down a quick handover note. A naive hash says "the repo changed, rerun everything," even though only your note changed. Conversely, if someone sneaks in a one-line code edit after tests ran, an old "tests pass!" comment silently lies.
3. **Parallel branches fighting over one note.** Putting handover notes in one shared `HANDOVER.md` creates annoying merge conflicts every time two branches touch it.
4. **Needing offline session history for audits or postmortems.** Git shows final commits, not when an AI session started and ended, how many tool calls or tokens it burned, or what happened in a session that crashed before editing a file.

## How Open Scaffold handles them

- **Branch-aware shift notes (`osc handover` / `osc note`).** Writes a short 5-section note — **State**, **Decisions**, **Dead Ends**, **Verified**, **Next Step** — patching only the sections you update and leaving your custom headings and comments untouched. On `main`/`master` it writes `.osc/handover.md`; on feature branches it writes `.osc/shifts/<branch>.md` so parallel branches never conflict.
- **Dual-fingerprint test receipts (`osc check -- <cmd>`).** Runs your real test or build command locally and saves a redacted receipt under gitignored `.osc/state/checks/`. Each receipt stores two Git-visible snapshots: the full working tree and everything *outside* your active shift note. When the next session runs `osc handoff`, it sees `Last local run: PASS|FAIL` plus whether the tree is **`unchanged`**, **`differs only at handover path`**, **`changed`**, or **`unknown`** — so it can skip rerunning a slow suite when only the note changed, and immediately rerun when code changed.
- **One-command pickup (`osc handoff` / `osc status`).** Compiles `.osc/context.md`, this branch's shift note (most recent 4 decisions and dead ends, with a count of older entries), live Git state, and local test receipts into one bounded read-only packet (`--json` and `--max-chars 600` supported).
- **Optional offline audit receipts (`osc capture`).** Passively extracts factual operational metadata (UTC start/end timestamps, turn counts, tool calls, files touched, token totals) from finished Claude Code or Codex transcripts — strictly for session-history review. It cannot explain *why* decisions were made, and never invents rationales.
- **Optional 3-tool read-only MCP bridge (`osc mcp serve`).** Exposes strictly `get_handoff` (compact `≤ 6 KB` by default), `get_shift` (with off-branch check isolation), and `get_status`. Intended **only for locked-down / no-shell AI hosts**; normal coding agents with terminal access should run `osc handoff` directly.

## Start in 60 seconds

Install the CLI once, pinned to a reviewed release:

```bash
npm install --global open-scaffold@0.41.0
```

Set up your repo:

```bash
cd ./my-project
osc init
```

`osc init` asks two quick questions — which instruction file your team uses (`AGENTS.md`, `CLAUDE.md`, or neither; safely appending a delimited block if the file exists) and whether to install the reusable `SKILL.md`. It creates only **3 files inside `.osc/`**.

Everyday loop:

```bash
# Run your test or build command so Open Scaffold saves an honest receipt
osc check -- npm test

# Update this branch's shift note before pausing or switching tools
osc handover \
  --state "Auth refresh middleware fixed" \
  --decision "Retry once on 401 with jitter before failing" \
  --dead-end "Sync mutex deadlocked on parallel token refresh" \
  --next "Add timeout test for slow upstream"

# Pick up cleanly in a fresh chat, another AI tool, or as a teammate
osc handoff

# Quick overview of notebook, branch note, Git, and check freshness
osc status
```

If you cannot install globally, run the pinned version directly: `npx open-scaffold@0.41.0 <command>`. Pin the exact version across sessions; avoid unpinned `npx` or `@latest`.

Want the habit without installing the CLI? Read [`SKILL.md`](SKILL.md) — it works with plain Markdown files too.

## Just plain files

```text
.osc/
  .gitignore                   ignores ephemeral .osc/state/ receipts and captures
  context.md                   short project context & constraints (5-15 lines)
  handover.md                  shift note on main/master (or non-Git folders)
  shifts/<branch>.md           branch-scoped shift notes (no merge conflicts)
```

No daemon, no database, no SaaS account. Works on GitHub, GitLab, Bitbucket, Azure DevOps, or air-gapped local Git.

## Why we cut over 11,000 lines in `v0.40.0`

Before `v0.40.0`, Open Scaffold carried formal plans, amendments, evidence chains, AI review/gate loops, chat webhooks, benchmark runners, and runtime-packet generators (nearly 19,000 lines of TypeScript).

We tested `open-scaffold@0.37.0` in a preregistered **22-session enterprise trial** (full results and limits in [`docs/PROOF_HARNESS.md`](docs/PROOF_HARNESS.md)):

- **Formal plans, amendments & evidence chains (Gear 2):** Plain Git + Markdown caught the exact same review problems (`3/4` vs `3/4`) while formal Open Scaffold plans added **+69% more total time** (`2.11×` slower to write, `1.34×` slower to review). **Result: cut.**
- **Dual-fingerprint `osc check`:** Correctly classified unchanged trees, handover-only edits, and 1-line code regressions `4/4` times, letting fresh sessions skip a slow test suite when only the note changed while catching real bugs every time. **Result: kept and sharpened.**
- **Read-only MCP server:** Worked cleanly (`2/2`, compact `≤ 6 KB` responses, zero cross-branch receipt leaks) when an AI host had **zero shell or file access**, but did not beat plain CLI by enough when the agent already had a terminal. **Result: kept strictly as a 3-tool read-only bridge for locked-down / no-shell setups.**
- **Passive `osc capture`:** Recovered `5/6` operational session-history facts (vs `1/6` from Git + PR notes alone) with zero false claims and `+4.2%` review time — and exposed a Codex 0.146 `custom_tool_call` parser bug we fixed in `v0.40.0`. **Result: kept strictly for audit/history review.**

Based on those numbers, `v0.40.0` deletes all 24 previously frozen legacy files (`9,221` lines) plus all 5 formal-plan/evidence modules (`2,094` lines) and trims the surviving TypeScript codebase by `60.6%` (from `18,744` lines across `43` files to `7,383` lines across `13` files) — keeping only what actually proved its worth.

## Upgrading from `0.37.0` or earlier

If your workflow still depends on formal plans (`osc plan`, `osc amend`, `osc close`, `osc evidence`, `osc verify`), legacy helpers (`osc first-run`, `osc trace`, `osc compare`, `osc pr check`, `osc schemas`, `osc evolve`, `osc review`, `osc gate`, `osc cockpit`, `osc bench`, `osc run`), or `packages/runtime-omx`:

- Pin **`open-scaffold@0.37.0`** (`npm install --global open-scaffold@0.37.0` or `npx open-scaffold@0.37.0 <command>`).
- For `packages/runtime-omx`, check out git tag **`v0.37.0`** (`git checkout v0.37.0 && npm ci && npm run build:runtime-omx`).
- Because Open Scaffold is pre-1.0, `^0.37.0` ranges in `package.json` will **not** auto-upgrade to `0.40.0`.

Full command table and migration notes live in [`docs/STABILITY.md`](docs/STABILITY.md).

## Honest limits

- **It does not make your AI model smarter in-session.** Its value is keeping handoffs, dead ends, and local test state accurate across sessions and tools.
- **Test receipts cover the same local checkout and Git-visible files only.** `osc check` cannot see gitignored files (like `.env` or build caches), cannot see tests run outside `osc check`, and before/after hashing cannot prove files stayed untouched mid-run.
- **Passive capture records operational history, not intent.** `osc capture` tells you when a session ran, which tools it called, and which files it patched — never *why* a choice was made.
- **Humans own code review, merges, publishes, and releases.** Open Scaffold never spawns agents, approves PRs, or runs external side effects.

## Docs

- [`docs/START_HERE.md`](docs/START_HERE.md) — plain-English walkthrough for everyday coding.
- [`docs/MCP.md`](docs/MCP.md) — 3-tool read-only MCP bridge for locked-down / no-shell hosts.
- [`docs/CAPTURE.md`](docs/CAPTURE.md) — passive offline session-history receipts for Claude Code and Codex.
- [`docs/PROOF_HARNESS.md`](docs/PROOF_HARNESS.md) — the 22-session `v0.37.0` test results and honest limits.
- [`docs/STABILITY.md`](docs/STABILITY.md) — what is stable, what was retired, and how to stay on `0.37.0`.
- [`docs/FAQ.md`](docs/FAQ.md) — common questions answered plainly.
- [`docs/CHANGELOG.md`](docs/CHANGELOG.md) — release history.
- [`SKILL.md`](SKILL.md) — portable agent skill (no CLI required).
