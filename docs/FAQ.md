# Frequently Asked Questions

### Why did you delete formal plans, amendments, and `verify.sh` in `v0.40.0`?
Because we actually tested them against plain Git + Markdown in a 22-session trial ([`PROOF_HARNESS.md`](PROOF_HARNESS.md)). Plain Git history plus a clear Markdown checklist caught the exact same bugs (`3/4` vs `3/4`) while formal Open Scaffold plans took **69% more total time** (more than twice as long to write, and 34% slower even to review). Cutting what doesn't pay for itself makes the tool smaller, faster, and easier to trust.

### What if I still want formal plans or older commands?
Pin **`open-scaffold@0.37.0`**:

```bash
npm install --global open-scaffold@0.37.0
# or:
npx open-scaffold@0.37.0 <command>
```

Because Open Scaffold is pre-1.0, `^0.37.0` ranges will not auto-upgrade to `0.40.0`. Full list of retired commands is in [`STABILITY.md`](STABILITY.md).

### Why not just keep a single `HANDOVER.md` file myself?
You totally can — `SKILL.md` works with plain Markdown. The CLI exists for three mechanical annoyances that bite you by week two:
1. **Branch routing:** `.osc/handover.md` on main vs. `.osc/shifts/<branch>.md` on feature branches so parallel PRs never merge-conflict.
2. **Non-destructive updates & redaction:** `osc handover` patches only the sections you pass (leaving your custom headings and comments byte-for-byte intact) and strips accidental secrets or personal home-directory paths.
3. **Dual-fingerprint test receipts:** `osc check -- npm test` tells the next session honestly whether code changed or *only* the handover note changed since tests last passed.

### Does `osc check` guarantee my tests still pass?
No — and `osc handoff` tells you why right in the output. `osc check` hashes Git-visible files on the **same local checkout** before and after the command runs. It cannot see gitignored files (like `.env` or local caches), cannot see commands you ran outside `osc check`, and cannot prove nothing changed mid-run. Use it to skip obviously redundant reruns of slow suites when only your shift note changed, and always rerun when code or external inputs changed.

### Should I connect the MCP server to Claude Code or Codex?
Usually **no**. If your AI tool already has a terminal, just let it run `osc handoff`, `osc check`, and `osc handover` — it's simpler and faster to set up. Use `osc mcp serve` only when your AI host is locked down with **no shell or filesystem access** and needs read-only access to `get_handoff`, `get_shift`, and `get_status`.

### Can `osc capture` replace writing shift notes?
No. `osc capture` reads raw Claude Code or Codex transcripts to answer factual operational history questions (*when did the session run? how many turns and tools? which files were patched? did it crash mid-task?*). It cannot capture *why* you chose a design or rejected an alternative — that still belongs in `osc handover`.

### Is Open Scaffold production-ready?
It is a pre-1.0 (`v0.40.x`) developer CLI with zero runtime dependencies. Use it for everyday local shift handoffs and test receipts, pin exact versions in scripts, and always keep humans in charge of code review, merges, and releases.
