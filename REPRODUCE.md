# Reproduce

The Codex fixture below has committed receipts in this repository. Historical
reviewability results belong to the separate harness-bench repository, whose
public URL returned 404 on 2026-10-30. That external audit path needs repair.
Auditing saved receipts does not call a model; generating new answers uses model
access and quota.

## 1. Audit the archived synthetic token-efficiency fixture (zero spend, ~10 seconds)

Archived synthetic-fixture measurement (retired as a marketing claim in `v0.37.0`): this historical fixture compared a 1.5 KB resume capsule against a 419 KB paused-session payload containing 1,400 synthetic filler events (hardcoding the answer shape in instructions and bypassing `compileResume`), recording 4.33× fewer reported tokens at tied 6/6 quality on a deterministic rubric.

The original receipts are preserved in this repo so anyone can inspect and validate them without calling any model:

```bash
git clone --branch v0.37.0 --depth 1 https://github.com/graphanov/open-scaffold
cd open-scaffold

# Provide the CLI at the same pinned release (global install, or prefix each
# command below with `npx open-scaffold@0.37.0`)
npm install --global open-scaffold@0.37.0

# Validate the manifest against its committed receipts (no model, no network)
osc prove check examples/proof/codex-token-efficient-resume/manifest.json

# Print the full comparison table from those same receipts
osc prove compare examples/proof/codex-token-efficient-resume/manifest.json --format markdown
```

You will see the exact numbers — 419,233 bytes vs 1,557 bytes, 137,327 vs 31,715 median tokens, 6/6 decision quality tied — printed from JSON files you can open and read yourself:

```bash
cat examples/proof/codex-token-efficient-resume/receipts/aggregate.json
```

The tool prints its own caveats inline, including the one that matters most: the quality score is a deterministic rubric over committed answers, not a blind human-reader study, on one cold-resume decision. It does not prove universal savings. We lead with the honest boundary because that is the price of being believed.

## 2. Audit the saved reviewability result (no model calls)

The historical result: a mid-tier reviewer answering factual questions about
finished work got 94% right with the record and 30% without. The completed
review-2 follow-up reported Sonnet accuracy of 96% with the full record and 97%
with an ambient digest, versus 36% bare, across its designated cell groups.
See [the claim ledger](docs/PROOF_HARNESS.md#completed-replication-review-2) for
parse-failure rules, the weaker-model failures, and sample limits.

The receipts live in the independent
[harness-bench](https://github.com/graphanov/harness-bench) repository. Its current
404 response prevents a new reader from following the clone-and-audit path.
The local recovery confirms that the pinned commit and both review campaigns
survive; it does not restore public access. Keeping the repositories separate
also does not make an owner-built benchmark independent validation.

Once a reviewed public copy is available, audit exactly this historical revision:

```bash
git clone https://github.com/graphanov/harness-bench
cd harness-bench
git checkout --detach 7caa1e4044af642938ef391c06c43b3db09cf494

# The preregistration: hypotheses, answer keys, kill rules — committed before any model ran
cat PREREGISTRATION.md

# The mechanical scorer validates against committed golden answers
node scorer/scorer-v2.mjs --selftest

# The completed review campaigns
ls results/review-1/ results/review-2/

# Regrade saved answers; these commands rewrite the local grades.json files
node runner/grade-reviews.mjs --campaign review-1
node runner/grade-reviews.mjs --campaign review-2
```

Use a disposable checkout for regrading. Review-2's grades reproduce byte for
byte; the current grader adds model labels to review-1's older JSON structure,
while retaining its per-cell grades and aggregate values. These are checks on
saved evidence, not new model experiments.

## 3. The honest spend boundary

Auditing the available receipts makes no model calls. New experiments require
model access and consume quota; direct API runs may also incur charges:

- Re-running the token-efficiency fixture requires Codex CLI access and paid `codex exec` / model calls (3 replicates per arm).
- Re-judging existing review bundles requires reviewer access only. Regenerating the underlying work also requires worker access.
- The receipts above are the proof. Re-running is for someone who does not trust committed receipts and wants to see them regenerated live.

If you re-run and get a different number, that is the single most useful thing you can do for this project. Open an issue with your receipts.

## 4. The challenge

The one thing no amount of self-authored benchmarks can prove is adoption. The credibility lever that actually matters is a stranger reproducing a result on their own repo.

So: take the discipline (see [`SKILL.md`](SKILL.md)) into a real multi-session slice of your own work where context loss actually hurt. Run `osc handoff` after an interruption. Have a cheap model review the record with `osc review`. Publish your number — tokens saved, recovery time, or review accuracy — with your own receipts.

If the record did not help, publish that too. The negative results are part of the product. We measured where the scaffold does not help (near-zero recoverable state, in-session task quality for a strong model) and published those at equal weight with the wins. Do the same.

## What this does not prove

- Not a production-readiness claim.
- Not broad third-party adoption (yet).
- Not universal superiority over naked agents.
- Not that the scaffold makes your model smarter (measured: it does not).
- Not compliance certification of any kind.

It proves: the work record turns a cheap model into a trustworthy auditor of finished work, and a compact record preserves a resume decision at a fraction of the token cost. Those are the two claims. Everything else is honestly bounded.
