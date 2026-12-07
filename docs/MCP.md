# Open Scaffold MCP Server (Read-Only Bridge)

Open Scaffold ships a tiny, zero-dependency, **strictly read-only** MCP (Model Context Protocol) stdio server exposing just **3 tools**:

1. `get_handoff` — compiles the read-only shift handoff packet (compact `≤ 6 KB` JSON-RPC wire output by default; pass `{"include_history": true}` for full unclipped check output tails and dirty file lists).
2. `get_shift` — reads the current or requested branch's shift handover note, live Git state, and local check receipts (strictly omitting checkout-local check receipts whenever a different branch is requested so check results never leak across branches).
3. `get_status` — returns workspace health (`.osc/` initialization, context file, active branch shift note, live Git summary, local check counts, and captured session count).

## When to use MCP (and when NOT to)

In our 22-session `v0.37.0` trial ([`PROOF_HARNESS.md`](PROOF_HARNESS.md)):

- **Use MCP for locked-down / no-shell AI hosts:** When an AI client has **zero terminal or filesystem access**, the 3-tool read-only MCP bridge gave fresh sessions clean, compact (`≤ 6 KB`) shift notes and check status with zero cross-branch mix-ups (`2/2` pass).
- **Skip MCP for normal shell-capable coding agents:** When an agent already has terminal access (Claude Code, Codex CLI, Cursor terminal), MCP did not beat plain CLI speed by enough to justify setup overhead. Just run `osc handoff`, `osc handover`, `osc check`, and `osc status` directly.

## Strictly read-only

Starting in `v0.40.0`:
- All write tools (`create_plan`, `amend_plan`, `close_plan`, `create_evidence`) and `--allow-write` are **retired**.
- All formal-plan / evolution tools (`list_plans`, `get_plan`, `get_mission`, `list_evidence`, `get_evidence`, `search_plans`, `list_amendments`, `analyze_loop`, `gate_loop`) are **retired**.
- MCP `resources/*` endpoints are **retired**.

The server runs strictly over local `stdio`, makes zero network calls, never writes files, and never spawns runtimes.

## Start the server

Install once pinned to a reviewed release:

```bash
npm install --global open-scaffold@0.40.0
```

Run over `stdio`:

```bash
osc mcp serve --repo /absolute/path/to/repo
# equivalent binary:
osc-mcp --repo /absolute/path/to/repo
```

Run a quick status check without starting `stdio`:

```bash
osc mcp serve --repo /absolute/path/to/repo --validate
```

## Client configuration example

Replace `/absolute/path/to/repo` with your repository path:

```json
{
  "mcpServers": {
    "open_scaffold": {
      "command": "osc-mcp",
      "args": [
        "--repo",
        "/absolute/path/to/repo"
      ]
    }
  }
}
```

*(For Codex CLI, name the server with underscores: `codex mcp add open_scaffold -- osc-mcp --repo /absolute/path/to/repo`.)*

## Smoke-testing over JSON-RPC

List the 3 tools:

```bash
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' \
  | osc-mcp --repo /absolute/path/to/repo
```

Fetch compact handoff (`≤ 6 KB` by default):

```bash
printf '%s\n' '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_handoff","arguments":{}}}' \
  | osc-mcp --repo /absolute/path/to/repo
```

Inspect another branch's shift note safely (checkout-local checks omitted automatically):

```bash
printf '%s\n' '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_shift","arguments":{"branch":"feat/other-branch"}}}' \
  | osc-mcp --repo /absolute/path/to/repo
```

## Need the older 16-tool Gear 2 MCP server?

Pin `open-scaffold@0.37.0` (`npm install --global open-scaffold@0.37.0`). See [`STABILITY.md`](STABILITY.md).
