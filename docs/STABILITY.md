# Open Scaffold Stability & Migration Guide

This page defines what is supported in `open-scaffold@0.40.0`, what was retired from `v0.37.0`, and the honest limits of the tool.

## Short version

Open Scaffold is **pre-1.0** (`v0.40.x`). Starting in `v0.40.0`, Open Scaffold is intentionally small and focused on four proven primitives:

1. **Clean 3-file setup:** `osc init`
2. **Branch-aware shift notes & handoff:** `osc handover` / `osc note`, `osc handoff` / `osc resume`, `osc status`
3. **Dual-fingerprint local test receipts:** `osc check -- <command>`
4. **Optional audit & no-shell extras:** `osc capture` (`verify`, `setup`), `osc mcp serve` (3 read-only tools), and `osc scan`

Everything else — formal plans, amendments, evidence chains, AI review/gate loops, chat webhooks, benchmarks, and runtime-packet generators — was **retired in `v0.40.0`** based on our 22-session enterprise trial ([`PROOF_HARNESS.md`](PROOF_HARNESS.md)).

## Supported CLI surface (`v0.40.x`)

| Command | Role | Stability |
| --- | --- | --- |
| `osc init` | 2-question setup creating `.osc/.gitignore`, `.osc/context.md`, `.osc/handover.md` + optional `AGENTS.md`/`CLAUDE.md` block and `SKILL.md` | Core (pre-1.0) |
| `osc handover` / `osc note` | Non-destructively patch this branch's shift note (`.osc/handover.md` on main, `.osc/shifts/<branch>.md` on feature branches) | Core (pre-1.0) |
| `osc check -- <cmd>` | Run a local check and write a redacted dual-fingerprint receipt under `.osc/state/checks/` | Core (pre-1.0) |
| `osc handoff` / `osc resume` | Read-only packet compiling `.osc/context.md`, branch shift note, live Git state, and local check receipts with honest rerun guidance (JSON schema: `open-scaffold.handoff.v2`, replacing `open-scaffold.resume.v1`) | Core (pre-1.0) |
| `osc status` | Summary of `.osc/` notebook, branch shift note, live Git state, check freshness, and captured sessions (`--json`) | Core (pre-1.0) |
| `osc capture` (`verify`, `setup`) | Passive offline session-history receipts for Claude Code and Codex (audit/history scope only) | Optional (pre-1.0) |
| `osc mcp serve` / `osc-mcp` | Strictly read-only 3-tool bridge (`get_handoff`, `get_shift`, `get_status`) for locked-down / no-shell hosts | Optional (pre-1.0) |
| `osc scan` | Local text scan for accidental tokens, webhooks, and personal paths | Optional (pre-1.0) |

## Retired in `v0.40.0` (and how to stay on `0.37.0`)

Because Open Scaffold is pre-1.0, `^0.37.0` ranges in `package.json` do **not** auto-upgrade to `0.40.0`. If your repo relies on any retired command below, keep using `open-scaffold@0.37.0`:

```bash
npm install --global open-scaffold@0.37.0
# or per command:
npx open-scaffold@0.37.0 <command>
```

| Retired Command / Surface | What Happened in `v0.40.0` | Replacement / Fallback |
| --- | --- | --- |
| `osc plan`, `osc amend`, `osc close`, `osc evidence`, `osc verify` | Retired (Gear 2 added +69% time with zero extra review defects caught vs plain Git + Markdown) | Use plain Git + Markdown + `osc handover` / `osc check`, or pin `open-scaffold@0.37.0` |
| `osc first-run`, `osc init --tier min\|standard\|max` | Retired | Use clean `osc init`, or pin `open-scaffold@0.37.0` |
| `osc trace`, `osc pr check`, `osc pr-summary`, `osc schemas`, `osc compare` | Retired | Use `osc status` / `osc handoff`, or pin `open-scaffold@0.37.0` |
| `osc review`, `osc analyze`, `osc gate`, `osc evolve` | Retired | Humans own review and gating; pin `open-scaffold@0.37.0` if needed |
| `osc run`, `osc delegate`, `osc start`, `osc runtimes` | Retired | Native agent subagents or external tools; pin `open-scaffold@0.37.0` if needed |
| `osc cockpit`, `osc bench`, `osc prove`, `osc feedback`, `osc audit`, `osc eval` | Retired | Pin `open-scaffold@0.37.0` if needed |
| MCP write tools (`--allow-write`), plan/evidence/evolution MCP tools, `resources/*` | Retired | Read-only `get_handoff`, `get_shift`, `get_status`; or pin `open-scaffold@0.37.0` |
| Shell scripts (`verify.sh`, `amend.sh`, `close.sh`, `bootstrap.sh`, `delegate.sh`), `python/` parser, `.devcontainer/` | Retired | Clean CLI (`osc init`), or git tag `v0.37.0` |
| `packages/runtime-omx` | Retired | Pinned source checkout: `git checkout v0.37.0 && npm ci && npm run build:runtime-omx` |

## Honest limits

- **Does not make AI models smarter in-session.** Open Scaffold prevents forgotten context, repeated dead ends, and stale "tests passed" assumptions across handoffs.
- **Check receipts are local and Git-visible only.** `osc check` observes the current checkout via Git commands; gitignored files and unwrapped test runs are invisible to it, and before/after hashing cannot prove files did not change mid-run.
- **Session capture records operational history, not rationale.** `osc capture` cannot tell you why a decision was made.
- **No self-approval, no agent spawning, no compliance certification.** Humans own review, merge, publish, and release.

## Versioning & release truth

- Pre-1.0 line (`v0.40.x`). Historical `v1.0.x` packages remain immutable npm history from an early launch; a real `1.0.0` (or `2.0.0`) will wait until this lean core proves long-term stability.
- Check live package truth via `npm view open-scaffold version dist-tags --json` and GitHub Releases. Humans approve and run npm publishing and GitHub releases.
