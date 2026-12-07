# Open Scaffold stability

This page is the single home for Open Scaffold's maturity boundary: what is stable, what is experimental, what is future, and what the project does not claim. Other surfaces state their promise once and link here.

The short version: Open Scaffold is on a pre-1.0 line (`v0.37.x`). The stable core is the Two-Gear `.osc/` shift handover notebook and observed proof loop — `osc init` → `osc handover`/`osc note` → `osc check -- <cmd>` → `osc handoff` (plus opt-in Gear 2 plans: `osc plan new` → `osc amend` → `osc evidence new` → `osc verify` → `osc close`, and `osc mcp serve` with opt-in compact `include_history: false`). Existing `0.35.x`/`0.36.x` repos remain fully supported with zero forced migration. Legacy AI-judge/evolution, runtime-packet, benchmark, chat-cockpit, and five retired-candidate commands (`first-run`, `pr check`, `schemas`, `compare`, `trace`) are marked **deprecated** in `0.37.x` (still functional, scheduled for breaking removal in `v0.40.0`).

## Honest limits

Everything Open Scaffold does not claim, in one place:

- **It does not make your model smarter — now measured, not just stated.** The 2026-06 preregistered benchmark program found naked strong-model runs matched or beat scaffolded arms on in-session task performance across three benchmark families; that is an explicit non-goal. The measured value lives elsewhere: a fresh reviewer reconstructs the work from the record at 94% vs 30% accuracy at half the review cost (pilot-grade). Full claim ledger with boundaries: [`PROOF_HARNESS.md`](PROOF_HARNESS.md).
- **Receipts prove handoff and execution facts, not correctness.** `osc check -- <cmd>` records `Last local run: PASS|FAIL` plus a before/after `Git-visible snapshot` (`unchanged`, `differs only at handover path`, `changed`, or `unknown`). Gitignored files and unwrapped runs are outside Git observation, sequential Git CLI calls are not kernel-atomic filesystem snapshots, and before/after hashing cannot prove inputs stayed constant throughout execution. Verification against acceptance criteria is a separate, recorded step — and a human still owns the judgment call.
- **The benchmark program is pilot-grade and partly self-run.** One worker model, n=1 cells, owner-built instrument (preregistration, hidden inputs, blind double-implementation, and kill rules as mitigations); replication with humans and larger n is open work. The older bounded `examples/proof/` fixture remains a separate, narrower surface.
- **It is not a compliance certification, sandbox, or security guarantee.** It produces structural evidence a process can build on; it does not replace the process.
- **Humans own merge, publish, release, and deployment.** Nothing in Open Scaffold self-approves.
- **Historical `v1.0.x` packages exist** as immutable publication history; the forward line is `v0.36.x` and the next 1.0 will be cut when the contract has earned it.

## Release status

- Current cadence: pre-1.0 hardening on the `v0.37.x` line (`0.37.0` prepared in repository; observed live publication remains `0.36.0` until owner release gates run).
- Observed publication: [npm `open-scaffold@0.36.0`](https://www.npmjs.com/package/open-scaffold/v/0.36.0), with npm `latest` pointing to `0.36.0`, and [GitHub Release `v0.36.0`](https://github.com/graphanov/open-scaffold/releases/tag/v0.36.0) from merged commit `3eb9e3fd5aadf4330f43be696811052f585c8971` (PR #334). [Trusted publishing](https://github.com/graphanov/open-scaffold/actions/runs/47720635971) used that same source (transparency log `4285126405`). Earlier `0.35.1` publication (`aeb3572f`, run `47703828892`) and `0.35.0` publication evidence ([plan 182](../.osc/releases/2026-10-06-182-0350-publication-follow-through.md)) remain preserved in git history.
- Historical note: `v1.0.x` exists as a previously published launch line (most recent tag: `v1.0.5`) and remains immutable package/release history.
- Current repository package version: check `package.json`.
- Live npm package truth: check `npm view open-scaffold version dist-tags --json`.
- Live GitHub release truth: check the GitHub Releases page and the release marked **Latest**.

Do not treat repo version alone as proof that npm publication or GitHub Release latest movement has happened. Verify the registry and release surfaces separately.

## Stable-enough core in the current line

These surfaces are intended to remain usable across the current pre-1.0 hardening line, but the project is not yet making the broad promise implied by a mature 1.0 release.

### Repository protocol

- `MISSION.md` as mission/goals/non-goals/changelog source of truth.
- `ROADMAP.md` as direction and product-history source of truth.
- `.osc/plans/{active,backlog,blocked,done}/` as the folder state machine.
- The Status + seven content-heading plan schema in `.osc/plans/handoff-template.md` (`Status`, then the seven required content headings from `Context` through `Open questions`).
- Mechanical amendments and closures through `osc amend`, `osc close`, `./amend.sh`, and `./close.sh`.
- `.osc/releases/` as curated release/evidence notes.
- `.osc/runs/<run_id>/run.json` as a repo-native handoff package record. Core commands can create the package; external agents or adapters do the work and return receipts/evidence.

### CLI and shell floor

The stable day-two CLI surface is:

- `osc init` (clean 3-file `.osc/` default + 2-question interactive/scriptable setup; legacy `--tier min|standard|max` kept for backward compatibility)
- `osc first-run` *(deprecated in `0.37.0`, scheduled for removal in `v0.40.0`; replacement: `osc init`)*
- `osc handoff` as the public read-only packet compiling context (preserving `.osc/context.md` constraints), branch shift handover (last 4 decisions/dead ends with older-entry counts), live Git state, local observed checks (`Last local run` + `Git-visible snapshot`), and any active plan
- `osc handover` / `osc note` to non-destructively patch branch-aware Gear 1 shift handovers (`.osc/handover.md` on default branch, `.osc/shifts/<branch>.md` on feature branches)
- `osc check -- <cmd>` to execute a local verification command and save a dual-fingerprint observed receipt (v1 `working_tree_fingerprint` + additive v2 `non_handover_fingerprint`)
- `osc resume` as the original/back-compat alias for `osc handoff`
- `osc mcp serve` (`get_handoff` with opt-in `include_history: false` compact wire output — default flip scheduled for `v0.40.0` — `get_shift` with off-branch check isolation, plans, mission, status, evidence)
- `osc status`
- `osc plan new`
- `osc plan validate`
- `osc plan move`
- `osc amend`
- `osc close`
- `osc evidence new`
- `osc evidence collect`
- `osc verify`
- `osc pr check` *(deprecated in `0.37.0`, scheduled for removal in `v0.40.0`; replacement: stage-aware `osc plan validate <slug> --strict` + done-only `osc verify --evidence-chain --plan <slug> --strict`)*
- `osc schemas list` and `osc schemas show` *(deprecated in `0.37.0`, scheduled for removal in `v0.40.0`)*
- `osc compare` *(deprecated in `0.37.0`, scheduled for removal in `v0.40.0`)*
- `osc trace` *(deprecated in `0.37.0`, scheduled for removal in `v0.40.0`; replacement: stage-aware `osc status` / `osc plan validate` / `osc verify --evidence-chain`)*

The zero-dependency shell helpers remain a stable fallback floor:

- `bootstrap.sh`
- `amend.sh`
- `close.sh`
- `delegate.sh`
- `verify.sh`

### Verification expectations

- `./verify.sh --quick`, `--standard`, and `--strict` remain the canonical structural verification tiers.
- `npm test` and `npm run build` remain the package-level local gates for this repository.
- Public PRs should cite the plan, evidence note, verification commands, review state, and owner gates.
- `osc trace <plan-slug>` is a reconstruction aid; `osc verify --evidence-chain` remains the structural integrity check.

## Lab / experimental in the current line

These surfaces are usable but not promised as final API shape. They may change while the project is still below a mature 1.0 contract; pin exact package versions if you depend on their current output shape.

- Runtime profiles and runtime selection beyond run-packet metadata.
- `osc run` and `osc delegate` as no-spawn package-generation helpers.
- Historical/repositioned: `osc harness`, root `osc dispatch`, root `osc adapter`, runtime-package `osc review`/`osc ultrareview`, and `osc work --dry-run` are no longer live maintained commands after plan 168; future work execution remains external-runner/coordinator-owned unless a new plan restores a controller with fresh evidence.
- `osc evolve` ledger helpers for repeated attempts; they record attempt/frontier decisions but do not execute or approve work.
- Evaluation and audit envelope helpers.
- Optional MCP server interface.
- Glass cockpit webhook examples for Discord and Slack.
- Historical/repositioned local task database helpers and TUI/web dashboards; they are not live reduced-CLI commands after the framework cleanup.
- Runtime-specific packages such as `packages/runtime-omx/`.
- Python reference parser packaging until it is promoted through separate packaging evidence.

Experimental does not mean unsupported; it means users should avoid building irreversible external dependencies on exact output shapes without pinning the package version and reading the relevant docs.

## Future / not included in the current line

These are explicitly not current-package guarantees:

- Native autonomous agent spawning in Open Scaffold core.
- Non-dry-run `osc work` execution as a stable guarantee; a future controller may be added only as an explicit, gated, adapter-owned execution path with env allowlists, timeouts, bounded logs, manifests, path containment, isolated worktrees, and human gates.
- Hosted orchestration services.
- Compliance certification or legal audit certification.
- Provider-specific model benchmarking or model-ranking claims.
- Tamper-evident external ledger anchoring.
- Network-backed GitHub/API verification for trace output.
- Marketplace, network registry, or installer behavior for runtimes.

Future work can explore those areas only through explicit plans, evidence, safety analysis, and owner approval.

## Versioning policy

Open Scaffold uses npm package versions as public distribution coordinates. The current `v0.35.x` line is intentionally pre-1.0: it communicates that the core work-record pattern is usable and the framework cleanup has narrowed/reduced the package surface, but the product is still earning its long-term stable contract.

The previously published `v1.0.x` packages remain immutable historical artifacts. They should be treated as an over-eager launch line, not as a reason to force every future change through mature-1.0 pressure. A future real 1.0 should be cut only after the adoption path, public package surfaces, runtime boundaries, and evidence/tracing primitives feel durable enough to sustain that promise.

### Patch releases

Patch releases may fix bugs, documentation drift, packaging defects, validation errors, or security posture without changing the public contract.

Examples:

- Correcting help output.
- Fixing platform-specific path handling.
- Tightening validation for malformed files while preserving valid existing projects.
- Updating dependencies within the supported Node engine range.

### Minor releases

While Open Scaffold remains below 1.0, minor releases may add commands, flags, docs, templates, schemas, or optional integrations. They may also tighten experimental surfaces when needed for product trust, with release notes calling out any migration risk.

Examples:

- Adding a new `osc` subcommand.
- Adding optional fields to run packets or evidence notes.
- Adding new scaffold tiers or templates.
- Adding optional cockpit transports.

### Future major & pre-1.0 breaking releases

A future real 1.0 or later major release should be reserved for a deliberate maturity claim or a breaking change to stable-enough surfaces.

Pre-1.0 versioning amendment (`v0.37.0` → `v0.40.0`): while Open Scaffold remains pre-1.0 (`< 1.0.0`), removing deprecated commands (including the five retired-candidate commands formally moved to `deprecated` in `v0.37.0`: `first-run`, `pr check`, `schemas`, `compare`, `trace`) and flipping MCP `get_handoff` compact mode to default is scheduled for the announced breaking pre-1.0 cleanup release **`v0.40.0`** (which npm `^0.37.0` ranges will not auto-install), keeping `1.0`/`2.0` reserved until the surviving core earns long-term stability.

Examples:

- Changing the Status + seven content-heading plan schema in a way that invalidates existing plans.
- Renaming stable `.osc/` folders or changing folder-as-status semantics.
- Removing stable CLI commands or changing required arguments incompatibly.
- Changing `verify.sh --standard` or `--strict` so a previously valid stable scaffold becomes invalid without a migration path.

## Migration guidance

Future breaking changes must provide:

1. A documented reason for the break.
2. A migration guide or automated migration helper where practical.
3. A verification path that lets users prove the migrated scaffold is valid.
4. Release notes that call out stable, experimental, and removed surfaces.

## Publication gates

The owner must explicitly approve and perform or authorize these external side effects:

- npm publication for any new package version.
- GitHub Release creation or marking a release as **Latest**.
- Any website deployment or public launch announcement.

A version is live only after the registry/package smoke checks and GitHub Release truth are verified.

## Command maturity

The core surface is `osc help`; the full backend/lab surface is `osc help --all`.

Pivot note (v0.37.0 / plan 216): all `0.36.x` commands remain functional with zero removals in `v0.37.0`. Legacy surfaces plus five retired-candidate commands (`first-run`, `pr check`, `schemas`, `compare`, `trace`) are frozen at `main` @ `2b0f8e5` ahead of breaking cleanup in `v0.40.0`, while conditional enterprise surfaces (`capture` 1,749 gross LOC, Gear 2 plans/amendments/evidence 2,094 gross LOC, MCP server 997 gross LOC) are gated by the preregistered 22-session Enterprise Simulation executed against shipped `v0.37.0`.

#### Pinned 24-file legacy freeze manifest (`2b0f8e5` — `9,221` gross source LOC; zero deletions in `v0.37.0`)

| File (`2b0f8e5`) | Gross LOC | CLI / MCP Surface | Outside Importers | Fallback / Replacement After `v0.40.0` |
| --- | ---: | --- | --- | --- |
| `src/evolution.ts` | 2,539 | `evolve`, `review`, `analyze`, `gate`; MCP `analyze_loop`/`gate_loop` | `cli.ts`, `mcp-tools.ts` | `npx open-scaffold@0.37.0` |
| `src/bench.ts` | 753 | `bench` | `cli.ts` | `npx open-scaffold@0.37.0` |
| `src/audit.ts` | 475 | `audit init\|check` *(note: `eval init` is inline in `src/cli.ts:905`; `prove` uses `compare.ts`)* | `cli.ts` | `npx open-scaffold@0.37.0` |
| `src/first-run.ts` | 469 | `first-run` *(deprecated in `0.37.0`)* | `cli.ts` (+ `resume.ts` rec) | Replacement: `osc init`; `npx open-scaffold@0.37.0` |
| `src/compare.ts` | 453 | `compare` *(deprecated in `0.37.0`)*, `prove compare\|check` | `cli.ts` | `examples/attempt-compare`, `examples/proof`; `npx open-scaffold@0.37.0` |
| `src/evolution-efficiency.ts` | 451 | `evolve` efficiency report | `cli.ts` *(imports `evolution.ts`)* | `npx open-scaffold@0.37.0` |
| `src/cockpit.ts` | 442 | `cockpit` | `cli.ts` | `.osc/cockpit.example.json`; `npx open-scaffold@0.37.0` |
| `src/trace.ts` | 440 | `trace` *(deprecated in `0.37.0`)* | `cli.ts` (+ `resume.ts` recs) | Stage-aware `osc status` / `osc plan validate` / `osc verify --evidence-chain`; `npx open-scaffold@0.37.0` |
| `src/artifacts.ts` | 418 | `run`, `delegate` | `cli.ts` (+ `runtime-profiles.ts`) | `delegate.sh`; `npx open-scaffold@0.37.0` |
| `src/runtime-profiles.ts` | 330 | `runtimes` | `cli.ts` *(imports `artifacts.ts`)* | `npx open-scaffold@0.37.0` |
| `src/usage.ts` | 277 | None *(internal/test-only)* | None | Source tag `v0.37.0` |
| `src/pr-summary.ts` | 259 | `pr-summary` (`cli.ts:1322`) | `cli.ts`, `pr-check.ts`, `.github/workflows/pr-summary.yml:96` | Stage-aware workflow summary or retire workflow; `npx open-scaffold@0.37.0` |
| `src/feedback.ts` | 239 | `feedback` | `cli.ts`, `resume.ts`, `bench.ts` | `npx open-scaffold@0.37.0` |
| `src/mcp-resources.ts` | 162 | MCP `resources/*` URIs | `mcp-server.ts` | `npx open-scaffold@0.37.0` |
| `src/reviewer.ts` | 160 | `gate --judge-endpoint` | `cli.ts` *(imports `evolution.ts`)* | `npx open-scaffold@0.37.0` |
| `src/start.ts` | 137 | `start` | `cli.ts` | `npx open-scaffold@0.37.0` |
| `src/pr-check.ts` | 100 | `pr check` (`cli.ts:1323`; *deprecated in `0.37.0`*) | `cli.ts`, `.github/workflows/open-scaffold-pr-check.yml:108` | Stage-aware `osc plan validate --strict` + done-only `osc verify --evidence-chain --plan <slug> --strict`; `npx open-scaffold@0.37.0` |
| `src/schema-registry.ts` | 63 | `schemas list\|show` *(deprecated in `0.37.0`)* | `cli.ts` | `npx open-scaffold@0.37.0` |
| `packages/runtime-omx/src/{index,cli,receipt,types,validation,safe-paths}.ts` (6 files) | 1,054 | Private workspace package | Internal only | Root npm tarball ships only `README.md`; fallback is pinned source checkout (`git checkout v0.37.0 && npm ci && npm run build:runtime-omx`) |

Stage-aware live caller replacement map for `v0.40.0`: `.github/workflows/open-scaffold-pr-check.yml` switches to `osc plan validate "$plan" --strict` across all stages plus `osc verify --evidence-chain --plan "$plan" --strict` for `.osc/plans/done/` plans only (or retires if Gear 2 is cut); `.github/workflows/pr-summary.yml` either preserves exit-0 missing-plan behavior via a stage-aware summary step or retires; `src/resume.ts` switches `first-run` recommendations to `osc init` and `trace`/`run` recommendations to stage-aware `osc status` / `osc plan validate` / `osc verify --evidence-chain`; `src/mcp-tools.ts`, `src/mcp-server.ts`, and `src/cli.ts:905-949` drop `analyze_loop`, `gate_loop`, `mcp-resources`, and inline `eval init`.

Pivot note (v0.36.0 / plan 215): the core surface is now the Two-Gear `.osc/` handover & observed-proof workflow (`init`, `handoff`, `handover`/`note`, `check`, `capture`, `mcp serve`, plus opt-in `plan`/`amend`/`evidence`/`verify`/`close`). Legacy AI-judge/evolution (`review`, `analyze`, `gate`, `evolve`), run-packet/runtime (`run`, `delegate`, `start`, `runtimes`), chat-cockpit (`cockpit`), and benchmark/feedback (`bench`, `prove`, `feedback`, `eval`, `audit`) commands remain functional in `0.36.x`/`0.37.x` for backward compatibility and are marked **deprecated** in `osc help --all` ahead of future removal.

Historical pivot note (plan 168): the old harness grammar, root adapter commands, root dispatch command, and runtime-package `review`/`ultrareview` command names were removed/repositioned.
Migration recipe for external execution now stops at a reviewable run packet:

```bash
osc plan new <slug> --stage active
osc run .osc/plans/active/<slug>.md --runtime codex --workflow plan
# hand .osc/runs/RUN_ID/run.json to the external worker/coordinator, then record evidence
```

Use `osc run ... --dry-run` only to preview the run packet; rerun without
`--dry-run` only when you want the package written under `.osc/runs/`.

Labels:

- `stable` — day-one/day-two workflow path; safe for normal examples.
- `lab` — useful backend surface still proving product shape, runtime behavior, or evidence value.
- `advanced` — specialized maintenance, analysis, or power-user surface.
- `future` — direction only; not a current stable behavior.

Rules:

- Stable commands appear first in top-level help.
- Lab commands say what is experimental or structurally limited.
- Runtime/spawn-capable commands point at the trust boundaries.
- Help wording must not imply semantic correctness, compliance, merge/publish authority, or default runtime spawning.

Retired command migration notes live here: use `osc plan new/validate/move`, `osc run` for no-spawn run packets, `osc evidence collect`, `osc trace`, `osc verify --evidence-chain`, `osc review`, `osc gate`, external task trackers, and external runtime/coordinator routes instead of retired framework-cleanup commands.
