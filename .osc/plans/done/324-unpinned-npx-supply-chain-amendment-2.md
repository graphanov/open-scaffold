# Amendment 2: 324-unpinned-npx-supply-chain

## Parent

324-unpinned-npx-supply-chain

## Date

2026-11-27

## Learning

A second Codex P2 review on PR #327 ("Reject package-option npx fetches in the guard") found that the guard added in amendment 1 still missed one fetch form. It looks for `open-scaffold` as a token that follows `npx`/`npm`, but when the package is named through an option value — `npx --package=open-scaffold -- osc` or `npm exec --package=open-scaffold -- osc` — there is no trailing token and no `@<spec>` for the spec loop to match, so an unpinned remote fetch was reported as clean. `npx --help` documents the `--package=<pkg>[@<version>]` form, so this is a real, documented way to fetch the package unpinned. The versioned form (`--package=open-scaffold@0.35.x`) was already caught by the spec loop; only the bare package name slipped through.

## New direction

`unpinnedOpenScaffoldRefs` also inspects `--package=` option values: `--package=open-scaffold` (no version) is an offender, and `--package=open-scaffold@<spec>` is accepted only for the exact pinned version. The bare pattern additionally covers `npm exec open-scaffold`. Offenders are returned in content order (sorted by match index) so the guard's output is stable and readable. The self-test adds the package-option and `npm exec` cases; generated scaffolds do not use `--package=`, so the generated-file assertions are unchanged.

## Impact on acceptance criteria

No acceptance-criterion wording changes. This closes a gap in the same final guard criterion — the regression test now rejects the documented package-option fetch form, in addition to the range/tag/bare forms covered by amendment 1.

## Verification

- `npm run build` — pass (core + runtime-omx TypeScript builds).
- `npm test` — 1331 passed / 0 failed.
- `./verify.sh --strict` — 8 pass / 0 fail.
- Guard self-test: `unpinnedOpenScaffoldRefs` returns `[]` for `npx open-scaffold@0.35.0`, `open-scaffold@${OPEN_SCAFFOLD_VERSION}`, and `npx --package=open-scaffold@0.35.0 -- osc`; and returns offenders for `@0`, `@0.35.x`, `@^0.35.0`, `@latest`, `npx --yes open-scaffold`, `npm install -g open-scaffold`, `npx --package=open-scaffold`, `npx --package=open-scaffold@0.35.x`, and `npm exec open-scaffold`.
