# Amendment 1: 324-unpinned-npx-supply-chain

## Parent

324-unpinned-npx-supply-chain

## Date

2026-11-27

## Learning

Upstream review on PR #327 found the new regression guard weaker than it claimed. The Codex P2 comment ("Reject non-exact specs in the generated-scaffold guard") and the maintainer's comment of 2026-11-09 both pointed at the same two lookaheads, `npx\s+open-scaffold(?!@\d)` and the matching global-install pattern. Because `(?!@\d)` only checks that the character after `@` is a digit, mutable npm selections passed the guard: `npx open-scaffold@0` and ranges such as `npx open-scaffold@0.35.x` were treated as pinned. The `npx --yes open-scaffold` form bypassed the adjacent-token regex entirely. The guard therefore did not enforce the exact-version pin its name promised, leaving the supply-chain regression it was meant to catch undetected.

The maintainer had already fixed the other half of the same guard directly (commit `4b7e278`, "Check complete hostnames in generated scaffold URLs"): the reserved-host URL check now parses whole hostnames instead of matching substrings, so `http://localhost-backup` no longer passes as loopback. This amendment covers the remaining version-spec half.

## New direction

The generated-scaffold guard accepts only an exact pinned version: the current `packageVersion()`, or a `${VAR}` build-arg indirection whose ARG default is asserted elsewhere (`${OPEN_SCAFFOLD_VERSION}`, checked in `tests/devcontainer.test.ts`). Every other form is rejected — `@0`, `@0.35.x`, `@^0.35.0`, `@latest`, `--yes`-prefixed or bare `npx open-scaffold`, and bare global installs. A focused self-test pins the behaviour: `0.35.0` passes; the six rejected forms fail.

## Impact on acceptance criteria

No acceptance-criterion wording changes. This is a stronger, correct implementation of the existing final criterion ("A regression test fails if a generated scaffold template contains an unpinned `npx open-scaffold`, `open-scaffold@latest`, an `open-scaffold` registry install, or a `github.com` URL"). The guard now actually rejects non-exact specs rather than accepting any digit-led spec.

## Verification

- `npm run build` — pass (core + runtime-omx TypeScript builds).
- `npm test` — 1331 passed / 0 failed (the previously reported locale-dependent `tests/close-shell.test.ts` failure is resolved by `d60c8a1` on this branch; +1 new guard self-test).
- `./verify.sh --strict` — 8 pass / 0 fail.
- Guard self-test: `unpinnedOpenScaffoldRefs` returns `[]` for `npx open-scaffold@0.35.0` and `open-scaffold@${OPEN_SCAFFOLD_VERSION}`, and returns the offending strings for `@0`, `@0.35.x`, `@^0.35.0`, `@latest`, `npx --yes open-scaffold`, and `npm install -g open-scaffold`.
