# Security Policy

Open Scaffold is a zero-dependency local CLI for honest branch shift notes, dual-fingerprint local test receipts, passive session-history capture, and a strictly read-only 3-tool MCP bridge for locked-down / no-shell AI hosts. It is not a security scanner, sandbox, or compliance certification tool. See [`docs/STABILITY.md`](docs/STABILITY.md) for maturity and honest limits.

## Reporting a vulnerability

Please report security issues through GitHub Security Advisories for this repository when available, or open a minimal public issue asking for a private contact path without disclosing exploit details.

Include:

- affected version or commit;
- affected command, workflow, or MCP tool;
- reproduction steps using non-sensitive test data;
- expected impact and required attacker capability.

Do not include real API keys, tokens, webhook URLs, private repo content, or customer data in public issues.

## Release and publishing posture

The npm publishing workflow (`.github/workflows/publish-npm.yml`) uses GitHub Actions trusted publishing with least-privilege permissions (`contents: read`, `id-token: write`), pins the npm CLI version, validates inputs via environment variables, and requires explicit owner dispatch. Humans own merge, npm publication, and GitHub Releases.

## Dependency maintenance

Open Scaffold ships with **zero runtime npm dependencies** (`package.json` contains only `devDependencies` for TypeScript and Vitest). Dependabot monitors GitHub Actions workflows and root `package.json` devDependencies; automated update PRs still require local verification and owner review.

## Local safety boundaries

- **Read-only MCP bridge (`osc mcp serve` / `osc-mcp`):** exposes only `get_handoff`, `get_shift`, and `get_status` over local `stdio`. It has no write tools, no `resources/*` endpoints, makes zero network calls, disables optional Git index locks, and never spawns runtimes.
- **No agent spawning or external execution authority:** Open Scaffold never launches AI agents, commits, pushes, merges, or publishes.
- **Symlink & path containment:** `.osc/` writes, shift notes, check receipts, and captured transcript paths enforce symlink and workspace-containment checks and redact common secret patterns and private paths.
- **Local secret scanning (`osc scan`):** convenience check for obvious tokens, webhooks, and personal local paths in staged and non-ignored text files — helpful hygiene, not a substitute for dedicated secret-scanning controls.
