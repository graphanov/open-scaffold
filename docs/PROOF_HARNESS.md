# Evidence & Honest Limits (`v0.37.0` Trial → `v0.40.0` Cleanup)

Everything kept or cut in `open-scaffold@0.40.0` was decided by a preregistered **22-session live enterprise trial** run against the exact published `open-scaffold@0.37.0` tarball before cutting code.

## Summary of results

All 22 primary reader sessions (plus 4 controlled author pairs and 2 real coding sessions) ran offline on a realistic payments-ledger codebase (`enterprise-ledger-svc`) using the same model (`codex-cli 0.146.0`, locked randomization seed `20261207`) with pre-committed keep-or-cut thresholds.

| Area Tested | What Happened | `v0.40.0` Outcome |
| --- | --- | --- |
| **1. Formal Plans, Amendments & Evidence Chain (Gear 2)** *(8 reviews + 4 author pairs)* | Plain Git + Markdown caught the exact same planted defects (`3/4` vs `3/4`) and was dramatically faster. Formal Gear 2 records took **`1.69×` total time** (`2.11×` slower to author, `1.34×` slower to review), failing the `≤ 1.20×` limit with `0` accuracy advantage. | **CUT** — deleted all 5 Gear 2 modules (`2,094` lines) alongside 24 frozen legacy files (`9,221` lines). |
| **2. Read-Only MCP Server** *(6 reviews: 2 no-shell + 4 shell-capable)* | On a **locked-down host with zero shell/file access**, MCP passed **`2/2`** with `5,571`-byte compact responses (`≤ 6,000 B` cap) and zero cross-branch receipt leaks. On a **shell-capable host**, MCP tied plain CLI on accuracy (`1/2` vs `1/2`) and was only `11.3%` faster (missing the `≥ 15%` bar). | **KEEP (Bridge-Only)** — shrunk to strictly 3 read-only tools (`get_handoff`, `get_shift`, `get_status`) for locked-down / no-shell hosts only. |
| **3. Dual-Fingerprint `osc check`** *(4 live continuation sessions on a 12s suite)* | Classified unchanged trees, handover-only edits, broken handover docs, and a 1-line code regression **`4/4`** accurately. Fresh sessions skipped the slow 12s test suite when only the handover note changed (`0` wasted runs) while still catching a broken heading and the 1-line code bug (`4/4`). | **KEEP** — with honest skip-rerun guidance and clear same-checkout / Git-visible boundaries. |
| **4. Passive Session Capture (`osc capture`)** *(4 audit reviews on 2 real sessions, including an abrupt crash)* | Recovered **`5/6`** factual session-history questions (start/end UTC time, turn counts, tool counts, files) vs **`1/6`** for Git + PR notes alone, with **`0` confident wrong claims** (Control had `3`) and only `+4.2%` total time (`1.04×`, under the `1.10×` cap). | **KEEP (Audit/History Only)** — plus fixed the Codex 0.146 `custom_tool_call` bug uncovered during this trial so real inner tool names and touched files are extracted cleanly. |

## Earlier retired claim (kept transparent)

Earlier pre-`0.37.0` READMEs cited a `4.33×` token reduction from a synthetic fixture (`codex-token-efficient-resume`). That figure was permanently retired in `v0.37.0` because the fixture injected 1,400 synthetic filler events, embedded the expected answer shape in instructions, and bypassed the real handoff compiler. We do not claim token-compression miracles.

## Honest limits of this evidence

- **Small sample size per pillar:** Each pillar had 4 to 8 primary sessions on one codebase (`enterprise-ledger-svc`). In a 4-case test, one case is 25 percentage points. These numbers are solid enough for an honest engineering call on what to keep vs. cut in `v0.40.0`, not a universal scientific benchmark across every team or model.
- **Simulated slow suite:** Pillar 3 tested a simulated 12-second test suite on the same local checkout; real savings scale with how slow your own suite is and apply only when code inputs have not changed.
- **Not a model-intelligence claim:** Open Scaffold does not make an AI model smarter inside a single session. Its value is preventing lost context, repeated dead ends, and stale test assumptions between sessions.
