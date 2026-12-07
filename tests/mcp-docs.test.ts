import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const repoRoot = resolve(process.cwd());

function read(path: string): string {
  return readFileSync(join(repoRoot, path), 'utf8');
}

describe('MCP documentation (v0.40.0 3-tool read-only bridge)', () => {
  it('documents strictly the 3 Gear 1 read-only tools and locked-down host scope', () => {
    const docs = read('docs/MCP.md');

    for (const toolName of ['get_handoff', 'get_shift', 'get_status']) {
      expect(docs, toolName).toContain(`\`${toolName}\``);
    }
    expect(docs).toContain('locked-down / no-shell');
    expect(docs).toContain('strictly read-only');
    expect(docs).toContain('osc-mcp --repo /absolute/path/to/repo');
    expect(docs).toContain('"open_scaffold"');
    expect(docs).toContain('open-scaffold@0.37.0');
  });

  it('links docs/MCP.md from README and START_HERE and matches package bin truth', () => {
    expect(read('README.md')).toContain('docs/MCP.md');
    expect(read('docs/START_HERE.md')).toContain('MCP.md');

    const packageJson = JSON.parse(read('package.json')) as { bin?: Record<string, string> };
    expect(packageJson.bin?.['osc-mcp']).toBe('dist/mcp-cli.js');
  });
});
