<div align="center">

# open-scaffold

**Your AI agent's work belongs in your repo, not its chat history.**

A git-native **shift handover notebook** and **observed proof envelope** for AI-assisted work — clean plain-text files inside `.osc/`, branch-aware handovers, stale-aware check receipts, and a read-only MCP server. Zero lock-in to any single model, agent, or git host.

[![License: MIT](https://img.shields.io/badge/License-MIT-black.svg)](LICENSE)
[![npm](https://img.shields.io/npm/v/open-scaffold.svg)](https://www.npmjs.com/package/open-scaffold)
[![Works with](https://img.shields.io/badge/Works%20with-Any%20agent-green.svg)](#it-is-just-files)
[![Runtime deps](https://img.shields.io/badge/Runtime%20deps-Zero-blue.svg)](package.json)

</div>

## The problem

When an AI coding session ends — or when a teammate picks up your branch in another tool (Claude Code, Codex, Antigravity, Cursor) — chat memory vanishes. The next session re-reads half the repo, repeats dead ends you already hit, or trusts an outdated "all tests pass" summary after someone made one last edit.

## What it does

Open Scaffold keeps a tiny, repo-native work record inside `.osc/` and turns it into three practical primitives:

- **Shift handovers (Gear 1 — zero plan ceremony).** `osc handover` (or `osc note`) writes a concise 5-part shift note — **State**, **Decisions**, **Dead Ends**, **Verified**, **Next Step**. On `main` it writes `.osc/handover.md`; on feature branches it writes `.osc/shifts/<branch>.md` so parallel teammates and PRs never merge-conflict.
- **Observed proof (0 frontier tokens).** `osc check -- <command>` runs your real test/build command locally and saves a redacted receipt (exit code, commit SHA, working-tree fingerprint, and handover-excluded fingerprint) under gitignored `.osc/state/checks/`. `osc handoff` reports `Last local run: PASS|FAIL` plus whether the `Git-visible snapshot` is `unchanged`, `differs only at handover path`, or `changed` (excluding gitignored files and unwrapped runs; before/after hashes cannot prove inputs stayed constant mid-run).
- **Handoff & MCP reader.** `osc handoff` (Markdown or `--json`) and `osc mcp serve` (`get_handoff` with opt-in `include_history: false`, `get_shift`) give any fresh session, tool, or teammate the exact current state, live git diff summary, and local check history in one read.
- **Opt-in plans (Gear 2 — only when work spans shifts).** Small fixes never need a formal plan. When a task spans multiple sessions or people and a human opts in, `osc plan new <slug> --stage active`, `osc amend`, `osc evidence new`, and `osc close` keep intent, evidence, and lessons durable.

| Command | Meaning |
| --- | --- |
| `osc init` | 2-question setup: creates only 3 clean files inside `.osc/`, lets you pick ONE instruction file (or none) and optional skill install. |
| `osc handoff` | Compile context, branch shift handover, live git state, and observed checks into a resume packet (`--json` supported). |
| `osc handover` / `osc note` | Non-destructively update the current branch's shift handover (`.osc/handover.md` or `.osc/shifts/<branch>.md`). |
| `osc check -- <cmd>` | Run a local test/build command and save a dual-fingerprint observed receipt. |
| `osc capture` | Passively extract observed metadata from finished Claude Code or Codex transcripts. |
| `osc mcp serve` | Expose repo handover, shift, plan, and check state to any MCP-capable coding agent. |

## Start in 60 seconds

Install the CLI once, pinned to a reviewed release:

```bash
npm install --global open-scaffold@0.37.0
```

Then run `osc init` inside your project folder:

```bash
cd ./my-project
osc init
```

`osc init` asks two questions — which single instruction file your team uses (`AGENTS.md`, `CLAUDE.md`, or neither; safely appending a delimited block if the file already exists) and whether to install the reusable `SKILL.md` (`~/.agents/skills` or repo-local). By default it creates only **3 files inside `.osc/`** (no forced devcontainers, no root shell scripts, no `docs/` collisions, no `github.com` assumptions).

Everyday workflow:

```bash
# Run verification so Open Scaffold records an observed, stale-aware receipt
osc check -- npm test

# Leave a crisp shift note for the next session or teammate (branch-scoped automatically)
osc handover --state "Auth refresh middleware fixed" --dead-end "Sync token lock deadlocked under retries" --next "Add timeout test"

# Start the next session (any agent, any teammate)
osc handoff
```

Need a formal multi-shift plan? Opt in only when useful: `osc plan new <slug> --stage active` → `osc evidence new <slug>` → `osc verify` → `osc close <slug> --message "verified"`.

If you cannot install globally, run the pinned release instead: `npx open-scaffold@0.37.0 <command>` (for example `npx open-scaffold@0.37.0 init`). Pin the same version across sessions; never use an unpinned npx fetch or the mutable `latest` tag.

Want the discipline without the CLI? [`SKILL.md`](SKILL.md) — the convention works with plain files.

## It is just files

```text
.osc/
  .gitignore                   ignores ephemeral .osc/state/ receipts
  context.md                   short project context & constraints (5-15 lines)
  handover.md                  Gear 1 shift handover on the default branch
  shifts/<branch>.md           branch-scoped shift handovers (zero PR merge conflicts)
  plans/                       Gear 2 opt-in plans (created only if you use plans)
```

Existing `0.35.x` repos with root `MISSION.md`, `.osc/plans/`, and `.osc/releases/` continue to work with zero forced migration. No daemon, no database, no SaaS — works on GitHub, GitLab, Bitbucket, Azure DevOps, or air-gapped local git.

## What Open Scaffold is NOT

- **Not an AI judge or reviewer persona** — humans own review, merge, publish, and release. (Legacy `review`/`gate`/`evolve` commands remain functional in `0.37.x` under `osc help --all` as deprecated.)
- **Not an agent launcher or orchestrator** — modern coding agents have native subagents; Open Scaffold never spawns runtimes. (Legacy `run`/`start`/`delegate` are deprecated.)
- **Not a chat cockpit** — Slack/Discord notification glue (`cockpit`) is deprecated.
- **Not a magic intelligence boost** — measured in our bounded experiments, it does not make a frontier model smarter in-session; its value is preventing amnesia, dead-end repetition, and unverified claims across handoffs.

## Measured evidence & honest limits

Pre-1.0 (`v0.37.x`). This is not a production-readiness claim; evidence is pilot-grade proof boundaries recorded in [`docs/PROOF_HARNESS.md`](docs/PROOF_HARNESS.md) and [`REPRODUCE.md`](REPRODUCE.md):

- In preregistered trials, a fresh reviewer answering factual questions about finished work scored **94% accuracy with the record vs 30% without** (and 96–97% vs 36% in the `review-2` replication).
- **Retired token-efficiency claim:** Earlier READMEs cited a `4.33x` token reduction from `examples/proof/codex-token-efficient-resume`. In `v0.37.0`, that figure is retired as a marketing claim because the fixture generator injects 1,400 synthetic filler events, embeds the expected answer shape in instructions, and bypasses `compileResume`. Its committed receipts remain archived for transparent audit via `osc prove compare` (see [`docs/PROOF_HARNESS.md`](docs/PROOF_HARNESS.md)).
- Full maturity contract, backward-compatibility rules, and deprecated/frozen command manifest: [`docs/STABILITY.md`](docs/STABILITY.md).

## Key docs

- [`docs/START_HERE.md`](docs/START_HERE.md) — entry guide and walkthroughs.
- [`docs/MCP.md`](docs/MCP.md) — connect MCP-capable coding agents to repo truth.
- [`docs/PROOF_HARNESS.md`](docs/PROOF_HARNESS.md) — measured claims, negative results, and proof boundaries.
- [`docs/STABILITY.md`](docs/STABILITY.md) — command maturity, `0.37.0` deprecations & freeze manifest, version truth, honest limits.
- [`REPRODUCE.md`](REPRODUCE.md) — audit committed receipts with zero spend.
- [`SKILL.md`](SKILL.md) — portable agent skill for Two-Gear handovers.
- [`docs/FAQ.md`](docs/FAQ.md) — deeper questions.

## Dogfooded

Open Scaffold is built with Open Scaffold. This repo carries its own mission, plans, evidence notes, decisions, and releases — inspect the method instead of taking it on faith.
