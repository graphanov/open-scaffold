# Passive Session Capture (`osc capture`)

`osc capture` reads a finished Claude Code or Codex session transcript and writes a compact, redacted **session-history receipt** (`osc.ambient-work-record.v1`) under gitignored `.osc/state/ambient/`.

## What it is for (and what it is NOT for)

`osc capture` is strictly for **session-history and offline audit review**:

- **Good at operational history:** UTC timestamps of the first and last observed transcript events, assistant turn count, user event count, token totals, tool-call counts (with inferred `exec` source counts flagged), confirmed touched file paths (kept separate from failed or unconfirmed/interrupted patches), and a redacted hash of the final message — even when a session stopped or crashed mid-task before committing anything.
- **Not a replacement for shift notes:** It cannot tell you *why* an engineer chose approach A over approach B or what dead ends were rejected. Use `osc handover` for human/agent rationale.
- **Not approval or proof of correctness:** A captured transcript receipt records what happened during a session, never whether the code is right or approved.

In our 22-session `v0.37.0` trial ([`PROOF_HARNESS.md`](PROOF_HARNESS.md)), adding passive `osc capture` let auditors recover **`5/6`** factual session-history questions compared to **`1/6`** from Git + PR notes alone, with zero confident wrong claims and only `+4.2%` review time.

## Supported transcript formats

- **`claude-code`** — Claude Code JSONL transcripts (assistant turns, per-turn token splits, `tool_use` counts, touched file paths).
- **`codex`** — Codex rollout JSONL transcripts, including **Codex 0.146+ `custom_tool_call` logs** (`v0.40.0` infers real inner tool names like `exec_command`, `apply_patch`, and `update_plan` from `exec` source text, extracts workspace-relative patched file paths from identifiable `apply_patch` arguments, omits targets from failed `apply_patch` calls, and redacts external/traversal paths).
- **`jsonl-generic`** — Best-effort fallback counting lines, roles, and timestamps only (explicitly flagged as lower fidelity).

## Commands

Extract a session receipt (auto-detecting Claude Code vs. Codex):

```bash
osc capture --detect --transcript /path/to/session.jsonl
```

Or specify the format and output path explicitly:

```bash
osc capture --from codex --transcript /path/to/rollout.jsonl --out .osc/state/ambient/my-session.json
```

Verify a receipt and print a sanitized audit summary (no raw transcript content):

```bash
osc capture verify .osc/state/ambient/my-session.json
```

Preview or install local post-session hooks (dry-run by default):

```bash
osc capture setup claude-code --dry-run
osc capture setup codex --dry-run
osc capture setup all --write
```

Include a specific captured session in a handoff packet when reviewing history:

```bash
osc handoff --ambient-session my-session
```

## Privacy and safety boundaries

- Secrets (API tokens, Bearer headers, webhook URLs) and personal local paths outside the session workspace are redacted automatically.
- Hook execution supports `--hook-safe`, which exits `0` on bad or missing input so a broken hook never interrupts a coding session.
- Captured receipts stay in gitignored `.osc/state/ambient/` by default inside initialized `.osc/` repos. Automatic hooks (`examples/hooks/ambient-hook.mjs` and `examples/hooks/codex-notify.mjs`) silently skip repos that do not have `.osc/` (stopping at `.git` boundaries) so they never drop an untracked receipt into an unrelated project. Manual `osc capture --out ...` still works anywhere.
