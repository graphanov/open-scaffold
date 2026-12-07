# Proof Harness

Status: lab/experimental, source-labeled, bounded comparison surface.

Readiness boundary: The reviewability numbers are evidence for the record layer, not a production-readiness claim. They do not prove broad third-party adoption,
deployment safety, compliance readiness, a durable 1.0 contract, or universal
superiority over naked agents.

## The benchmark program (2026-06): the claim ledger

Plan 163's historical benchmark evidence belongs to the independent
[harness-bench](https://github.com/graphanov/harness-bench) repository, pinned to
commit [`7caa1e4`](https://github.com/graphanov/harness-bench/commit/7caa1e4044af642938ef391c06c43b3db09cf494).
On 2026-10-30 the public repository URL returned 404. The owner's local checkout
retains that commit and the saved results, but external readers cannot currently
audit the June figures through these links. Restoring public evidence access is
unfinished; the figures below describe historical experiments, not a fresh test
of today's product or models.
Method: preregistration with amendments-only changes, hidden seed/input pairs
with pre-committed hashes, a clean-room blind second implementation proving the
task spec unambiguous, submission-mode central scoring, per-invocation usage
receipts, and pre-committed kill rules. Every number below is pilot-grade (n=1
per cell unless stated; one worker model, claude-sonnet-4-6) and traces to the
pinned [`results/`](https://github.com/graphanov/harness-bench/tree/7caa1e4044af642938ef391c06c43b3db09cf494/results) tree; the headline reviewability claim uses
[`results/review-1`](https://github.com/graphanov/harness-bench/tree/7caa1e4044af642938ef391c06c43b3db09cf494/results/review-1), including `answers.jsonl`, `grades.json`, and `receipts.jsonl`.

**Measured dead (kept at equal prominence — the credibility asset):**

- In-session task improvement for a strong model: naked matched or beat every
  scaffolded arm across the retry-trap, cold-resume, and multi-slice campaigns.
- Retry discipline as a strong-model benefit: the self-administered protocol arm
  failed both decision cells (a five-attempt false-claim plateau and a
  regression chase); the naked arm stopped correctly.
- Unconditional "cheaper resumes": with near-zero recoverable state at
  interruption, every gram of harness overhead was pure cost.
- Cross-session memory carry at five slices: all four arms produced identical
  perfect conformance; the record added 7-10% cost and no quality.

**Measured alive:**

- **Reviewability (review-1; the core claim):** six real finished workspaces,
  each judged by a fresh reviewer with and without the record, graded
  mechanically against pre-committed keys — accuracy **94% vs 30%**, confident
  wrong history answers **0 vs 8** (sensitivity analysis included), judge output
  tokens **24.9k vs 46.5k**. Seven of the eight wrong-history counts came from
  one unparseable bare-arm answer. Excluding that cell pair gives 93% vs 36%
  accuracy and zero vs one wrong-history answer. All three preregistered hypotheses
  confirmed; the pre-committed kill rule passed in the record's favor.
- **Conditional resume value:** with substantial recoverable state, the
  runner-carried record packet re-established a fresh session's context ~3x
  cheaper than naked rediscovery (8.5k vs 25.2k tokens); with no state it paid
  nothing. Resume value is a function of recoverable state, not a constant.
- **Enforcement as self-repair:** the judgment checkpoint plus a clean-context
  judge converted the protocol's own worst failure (the false-claim plateau)
  into a correct stop carrying a 100,000-seed impossibility proof — at 67% of
  the failed arm's cost, still above naked.

### Completed replication: review-2

The pinned commit also contains the completed
[`results/review-2`](https://github.com/graphanov/harness-bench/tree/7caa1e4044af642938ef391c06c43b3db09cf494/results/review-2)
campaign. The earlier ledger incorrectly left this work labeled in flight.
Review-2 added nine workspaces to the original six and tested an ambient digest
and a second judge model. Sonnet judged the nine new cells; Haiku judged all
fifteen. Each cell used its preregistered bare/record or bare/digest pair.

| Sonnet condition | Reviews | Correct fields | Accuracy |
| --- | ---: | ---: | ---: |
| R0: bare workspace | 9 | 29/81 | 36% |
| R1: full record and digest | 5 | 43/45 | 96% |
| R2: ambient digest only | 4 | 35/36 | 97% |

R1 and R2 cover different designated cells. Their similar scores do not establish
equivalence on a matched three-condition trial. The R2 workers had no scaffold
instructions; the digest was assembled afterward, adding no record-writing
context to those workers. Digest extraction and review still require work.

Across both judges, 26 of 48 reviews failed to produce the required JSON within
the 15-turn budget. The committed rubric counts each parse failure as wrong on
every field. Under that rule Haiku scored 3% bare, 32% with the full record, and
25% with the digest. It completed 1/15 bare reviews and 5/15 record/digest
reviews. Among those five completed record/digest reviews, accuracy was 89-100%;
that completion-segmented result is exploratory and excludes most Haiku runs.
Reliable weak-model review remains unresolved.

These results support a limited reviewability finding on saved work. They use
agent judges, one task family, a fixed budget, and small samples. They do not
establish human-reviewer performance, reliable cheap-model routing, or successful
completion of new coding work after a session change. Review-3's proposed local
judge ladder has no recorded results.

**Still untested:** the D-light minimal-gate overhead floor, human-reviewer
replication, multi-agent coordination, and the proposed judge ladder. Plan 163's
larger original acceptance criteria remain incomplete and the plan is blocked.

The sections below describe the checked-in `osc prove` fixture surface. The
archived synthetic Codex 2x cold-resume fixture (`codex-token-efficient-resume`,
retired as a marketing claim in `v0.37.0` because its generator injects 1,400
synthetic filler events and bypasses `compileResume`) is kept for historical
auditability. The older `scaffold-vs-naked-codex` evolution-controller fixture
is retained later as a legacy example and should not be read as the current result.

`osc prove` is Open Scaffold's answer to a hard question: *is the scaffold actually better than a naked agent run, or are we just telling ourselves a nice story?* Bounded fixture proof only: every result is tied to the supplied receipts and caveats.

The command does not run Codex, call an LLM, rank models, approve work, or certify correctness. It reads a committed manifest plus source-labeled receipts and renders the comparison honestly, including ties and regressions.

For Open Scaffold-owned reproduction runs, use `osc bench suite` and `osc bench handoff-lab` instead. `osc prove` compares checked-in proof receipts; `osc bench` creates local reproduction evidence and must still report `reproduced`, `partially_reproduced`, or `not_reproduced` without promoting source-prototype evidence into Open Scaffold proof. The current Open Scaffold-run harness migration verdict is `partially_reproduced`, with broad dominance still `mixed_not_proven`.

## Current Codex 2x cold-resume fixture

The strongest checked-in Codex token-efficiency fixture is now separate from the
older evolution-controller fixture:

```bash
osc prove check examples/proof/codex-token-efficient-resume/manifest.json
osc prove compare examples/proof/codex-token-efficient-resume/manifest.json --format markdown
```

It compares one bounded paused-work resume decision:

- **Control arm:** naked Codex receives 419,233 bytes of raw paused-session
  transcript/work-record artifacts.
- **Scaffolded arm:** Codex receives a 1,557-byte Open Scaffold resume capsule
  compiled from the same facts.
- **Task:** decide whether the next controller action is another attempt or
  closeout without running tools.
- **Replicates:** three read-only `codex exec` runs per arm, `gpt-5.5`.
- **Quality rubric:** six deterministic human-facing reader-usability checks:
  plain closeout/stop action, explanatory reasons, unambiguous attempt-f resume
  pointer, clear 5/5 acceptance and remaining-work status, complete next fields
  plus at least one traceable evidence ref, and a plain no-approval/no-release
  boundary.

From `examples/proof/codex-token-efficient-resume/receipts/aggregate.json`:

| Metric | Naked Codex/raw artifacts | Open Scaffold resume capsule | Result |
|---|---:|---:|---|
| Prompt payload | 419,233 bytes | 1,557 bytes | scaffolded is 269.256904x smaller |
| Median Codex-reported total tokens | 137,327 | 31,715 | scaffolded is 4.330033x lighter |
| Median wall-clock time | 33.533 s | 26.894 s | scaffolded is 1.246858x faster |
| Median decision quality | 6/6 | 6/6 | tied; no quality regression on the human-facing rubric |
| Decision quality per 1k Codex tokens | 0.043691 | 0.189185 | scaffolded is 4.330034x better |

The manifest sets `minimum_ratio: 2` on the Codex-reported total-token metric.
`osc prove compare` fails the bounded proof if that threshold is not met. The
Codex CLI build used here emitted `input_tokens` and `output_tokens`, not a
direct `total_tokens` field; receipts therefore record both splits and derive
total tokens as `input_tokens + output_tokens`. The per-run committed receipts
also record measurement provenance: usage originated from original live
`codex exec --json` `turn.completed` events, while wall time came from per-run
meta receipts captured during those live invocations. The raw event logs are
left uncommitted as local runtime residue.

Boundary (retired as a marketing claim in `v0.37.0`): `generate-fixture.mjs` constructs this comparison by inserting 1,400 synthetic filler events, hardcoding the expected answer shape in instructions, and bypassing `compileResume`. In `v0.37.0`, Open Scaffold retired the `4.330033x` ratio as a marketing efficiency claim while keeping the original committed receipts and `osc prove compare` reproduction intact for transparent historical audit. It does not prove universal cost savings, broad workload dominance, model improvement, or production readiness.

The quality score is still deterministic. The improvement is that the criteria
now target what a human reader needs from the answer: readability, comprehension,
clarity, enough decision detail, unambiguous resume routing, and explicit
authority boundaries. It is not a blind human-reader study.

The fixture now carries a fail-closed evidence battery in `manifest.json`:

| Evidence item | Status | Required for PASS | Boundary |
|---|---|---:|---|
| `codex-2x-cold-resume-replicates` | `demonstrated` | yes | three read-only Codex replicates per arm for one paused-work decision |
| `cold-resume-packet-contract` | `demonstrated` | yes | packet-field contract for this fixture only, not a universal resume schema |
| `human-reviewer-replication` | `not_demonstrated` | no | no blind human-reader replication is claimed for this fixture |
| `controlled-ablations` | `mixed_not_proven` | no | no minimal-checklist, packet-only, or alternate-packet ablation is claimed here |

`osc prove compare` blocks the bounded PASS if any required evidence-battery item
is not `demonstrated` or `reproduced`. Disclosure-only rows keep adjacent claims
visible but cannot support the pass gate. A manifest with no `evidence_battery`
rows reports `evidenceBatteryStatus: not_evaluated` (and `evidenceBatteryPass:
null`) rather than `pass`, so the report never claims "passes required
evidence-battery items" for a fixture that supplied no battery; it still does
not block `boundedProof` on its own. The human-reviewer and ablation rows point at committed boundary files under
`examples/proof/codex-token-efficient-resume/evidence/`; they are not substitutes
for real receipts.

## Legacy evolution-controller fixture

Before the Codex 2x cold-resume fixture, the first checked-in `osc prove`
fixture compared a compact evolution-controller signal against raw artifacts. It
remains useful as an example fixture, but it is not the current headline result.

To reproduce this legacy fixture:

```bash
osc prove check examples/proof/scaffold-vs-naked-codex/manifest.json
osc prove compare examples/proof/scaffold-vs-naked-codex/manifest.json --format markdown
```

The legacy fixture is deliberately narrow:

- **Control arm:** naked Codex receives raw evolution-loop artifacts as prompt payload.
- **Scaffolded arm:** Codex receives the Open Scaffold compact evolution controller signal generated from the same loop.
- **Task:** decide the next action for a cold-resume evolution loop without running tools.
- **Replicates:** three read-only Codex CLI runs per arm, `gpt-5.5`, low reasoning effort.
- **Quality rubric:** five machine-checked fields in the final answer: action/closeout route, all ACs pass, resume at `attempt-c`, required closeout fields, and boundary note.

This fixture asks whether the scaffold can preserve decision quality while making the handoff lighter and faster. It is not a universal benchmark for all AI work.

## Legacy result

From `examples/proof/scaffold-vs-naked-codex/receipts/aggregate.json`:

| Metric | Naked Codex/raw artifacts | Open Scaffold compact signal | Result |
|---|---:|---:|---|
| Prompt payload | 15,225 bytes | 1,308 bytes | scaffolded is 11.639908× smaller |
| Median Codex-reported total tokens | 35,380 | 31,635 | scaffolded is 1.118382× lighter |
| Median wall-clock time | 11.087 s | 10.469 s | scaffolded is 1.059031× faster |
| Median decision quality | 5/5 | 5/5 | tied; no quality regression |
| Decision quality per 1k Codex tokens | 0.141323 | 0.158053 | scaffolded is 1.118381× better |
| Evolution-loop frontier delta | 0 | +1 accepted criterion | scaffolded records improvement over repeated attempts |

The legacy proof report therefore passes for this bounded fixture because Open Scaffold preserved decision quality, reduced prompt payload, reduced median Codex token receipt, reduced median wall time, and showed an evolution-loop improvement record.

## Honesty rules

1. **Source-label every number.** Each metric must point at committed files under `source_refs`.
2. **Do not infer hidden token or cost data.** If Codex/provider usage is unavailable, record prompt payload bytes separately and mark token receipts unavailable.
3. **Report ties and regressions.** A quality tie stays a tie. A token regression stays a regression.
4. **Keep raw private logs out of public artifacts.** Commit sanitized summaries, prompts, final answers, and aggregate receipts; keep local/private stdout/stderr under ignored research paths.
5. **Do not promote one fixture into a universal claim.** The command can support a bounded result: "this scaffolded handoff beat this naked control under these receipts." It cannot prove Open Scaffold is better for all tasks, all models, all operators, or all runtimes.

## Manifest shape

A manifest declares the two arms and a set of metrics:

```json
{
  "schema": "open-scaffold.proof-comparison.v1",
  "comparison_id": "scaffold-vs-naked-codex-2026-06-08",
  "title": "Scaffolded Codex vs naked Codex: compact evolution handoff",
  "question": "...",
  "arms": {
    "control": { "id": "naked-codex-raw-artifacts", "label": "Naked Codex over raw loop artifacts" },
    "scaffolded": { "id": "open-scaffold-compact-controller-signal", "label": "Open Scaffold compact evolution controller signal + Codex" }
  },
  "metrics": [
    {
      "id": "usage.codex_reported_total_tokens_median",
      "category": "tokens",
      "direction": "lower",
      "control": 35380,
      "scaffolded": 31635,
      "source_refs": ["receipts/aggregate.json"]
    }
  ]
}
```

Required metric categories are `quality`, `tokens`, `speed`, and `evolution`. `osc prove check` fails when a category is missing or a source ref is missing/private. Optional `evidence_battery` rows make fixture/replication/ablation claims explicit:

```json
{
  "evidence_battery": [
    {
      "id": "human-reviewer-replication",
      "kind": "human_reviewer_replication",
      "status": "not_demonstrated",
      "required_for_pass": false,
      "claim": "No blind human-reader replication is claimed for this fixture.",
      "boundary": "Deterministic reader-usability scoring only until real human receipts exist.",
      "source_refs": ["evidence/human-reviewer-replication-boundary.md"]
    }
  ]
}
```

Evidence-battery `source_refs` follow the same fail-closed rules as metric sources: committed fixture-local files only, no URLs, no absolute paths, no parent escapes, and no private/runtime directories.

A manifest-level `required_evidence` array (of evidence-battery IDs) protects against accidental omission: every listed ID must be *present* in `evidence_battery` and `demonstrated`/`reproduced`, or the gate blocks. This composes with per-row `required_for_pass` (which catches a present row being downgraded to `not_demonstrated`) so deletion and status-downgrade are both fail-closed.

```json
{
  "required_evidence": ["codex-2x-cold-resume-replicates", "cold-resume-packet-contract"],
  "evidence_battery": [ "..." ]
}
```

## Boundary

`osc prove` is a receipt comparator. It does not:

- spawn Codex or any other runtime;
- choose a model winner;
- prove model intelligence improved;
- prove a task is correct;
- approve merge, release, publish, deploy, or compliance decisions;
- replace a controlled A/B study for broader causal claims.

## Reproducing the fixture

Run the bench commands in order. Each writes results under `.osc/bench/<suite-id>/`:

```bash
# 1. Simulated smoke — verifies schema, aggregate, report, feedback, and proof gate
osc bench suite --mode simulated --out .osc/bench/simulated-runtime-smoke

# 2. Handoff lab — tests 15 deterministic handoff candidates, keeps the best under budget
osc bench handoff-lab --out .osc/bench/handoff-lab-15

# 3. Live adapter runs — external harness only
# Open Scaffold core retired live mode for `osc bench suite` in plan 168.
# Run live adapter benchmarks in a runtime-specific/external harness, then
# record compact source-labeled receipts or an evidence note back in this repo.
```

Core bench suites write `.osc/bench/<suite-id>/aggregate.json` and `.osc/bench/<suite-id>/REPORT.md`; the handoff lab also writes per-method `resume.md` and `score.json` under `.osc/bench/<suite-id>/methods/<method>/`. Raw live logs and local runtime residue stay gitignored; commit a short evidence note when an external live run needs a durable readout.

## Current evidence status

| Claim | Status | Notes |
|---|---|---|
| Codex cold-resume 2x token-efficiency fixture passes `osc prove compare` | retired_as_claim (archived) | `examples/proof/codex-token-efficient-resume/`; original committed receipts report 137,327 vs 31,715 tokens (4.330033x) and 6/6 on a deterministic human-facing reader-usability rubric, but `generate-fixture.mjs` inserts 1,400 synthetic filler events, hardcodes the answer shape, and bypasses `compileResume` — retired from marketing claims in `v0.37.0` while preserved for audit |
| Codex cold-resume evidence-battery required rows | demonstrated | required rows are `codex-2x-cold-resume-replicates` and `cold-resume-packet-contract`; either missing/not-demonstrated row makes `boundedProof=false` |
| Codex fixture human-reviewer replication | not_demonstrated | explicitly disclosure-only; see `examples/proof/codex-token-efficient-resume/evidence/human-reviewer-replication-boundary.md` |
| Codex fixture controlled ablations | mixed_not_proven | explicitly disclosure-only; no minimal-checklist/packet-only/alternate-packet ablation is claimed by the current fixture |
| Legacy evolution-controller fixture passes `osc prove check` | demonstrated | `examples/proof/scaffold-vs-naked-codex/`; retained as a legacy example fixture, not the current headline result |
| Legacy decision quality preserved (5/5 both arms) | demonstrated | committed receipts for `examples/proof/scaffold-vs-naked-codex/` |
| Legacy prompt payload reduction (~11.6×) | demonstrated | committed receipts for `examples/proof/scaffold-vs-naked-codex/` |
| Legacy token and wall-clock reduction | demonstrated | committed receipts for `examples/proof/scaffold-vs-naked-codex/` |
| Live-lane reproduction of efficiency win | partially_reproduced | Compact handoff did not reproduce the source efficiency win in the rerun; runtime token receipts unavailable from live Codex adapter output |
| Broad dominance over naked Codex | mixed_not_proven | Ablations did not isolate a harness-specific causal effect; fixture count below broad proof gate |
| Third-party or production adoption | not_demonstrated | No entries beyond placeholder in the adoption index |

Broad live-lane reproduction has not yet fully succeeded; raw attempts are in
`.osc/bench/`. The Codex cold-resume fixture above is narrower and demonstrated.
Do not claim Open Scaffold broadly beats naked Codex from the current evidence.

## Adoption proof entries

When recording adoption proof, keep it factual and reproducible:

- Project, date, reporter, labels, and Open Scaffold version or commit.
- Scenario: what work was recorded and which part of the loop was exercised.
- Reproduction commands for clone/install, scaffold inspection, tests/verifier, and trace/PR/evidence-chain checks.
- Expected result and actual result.
- Evidence refs: plan, run packet, evidence note, PR/check link, logs/artifacts.
- Friction and caveats: manual, slow, flaky, private, environment-specific, or not reproducible parts.
- Boundary statement: what the proof demonstrates, and what broader claim would need separate evidence.
