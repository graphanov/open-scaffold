# Project Context

open-scaffold is a zero-dependency Node/TypeScript CLI for branch-aware AI shift notes, dual-fingerprint local test receipts, passive session-history capture, and a 3-tool read-only MCP bridge for locked-down / no-shell AI hosts.

## Constraints

- Zero runtime npm dependencies (`package.json` ships only devDependencies for TypeScript and Vitest).
- Keep all generated downstream files (`osc init`, `SKILL.md`) offline-safe and pinned to exact `packageVersion()`.
- Preserve strict honesty boundaries: never claim model-intelligence gains, correctness certification, or automatic merge/publish authority.
- Keep maintained TypeScript code within the ratchet in `tests/framework-cleanup-metric.test.ts`.
