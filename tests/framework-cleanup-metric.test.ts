import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(import.meta.dirname, '..');
const maintainedRoots = ['src'] as const;
const cleanupBaselineLoc = 18_744; // main @ 06a2059 (v0.37.0) across 43 TS files
// v0.40.0 ("small, sharp, and honest"): cut all 24 frozen legacy files (9,221 LOC),
// all 5 Gear 2 plan/amendment/evidence modules (2,094 LOC), superseded src/handoff.ts,
// and dead CLI/init/resume/MCP branches — leaving 13 focused Gear 1 + audit/bridge TS files.
const cleanupTargetLoc = 7_500;
const cleanupTargetFiles = 13;

interface MaintainedSourceFile {
  path: string;
  loc: number;
}

function walkTypeScriptFiles(root: string): string[] {
  const absoluteRoot = join(repoRoot, root);
  const files: string[] = [];
  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const entryPath = join(directory, entry.name);
      if (entry.isDirectory()) visit(entryPath);
      else if (entry.isFile() && entry.name.endsWith('.ts')) files.push(entryPath);
    }
  };
  visit(absoluteRoot);
  return files;
}

function physicalLoc(file: string): number {
  const source = readFileSync(file, 'utf8');
  if (source.length === 0) return 0;
  return source.split(/\r?\n/).length - (source.endsWith('\n') ? 1 : 0);
}

function maintainedSourceFiles(): MaintainedSourceFile[] {
  return maintainedRoots
    .flatMap((root) => walkTypeScriptFiles(root))
    .sort()
    .map((file) => ({ path: relative(repoRoot, file).replace(/\\/g, '/'), loc: physicalLoc(file) }));
}

describe('framework cleanup maintained-source metric', () => {
  it('stays within the v0.40.0 lean TypeScript budget', () => {
    const files = maintainedSourceFiles();
    const totalLoc = files.reduce((sum, file) => sum + file.loc, 0);

    expect(files.map((file) => file.path)).toContain('src/cli.ts');
    expect(files.map((file) => file.path)).toContain('src/shift.ts');
    expect(files.every((file) => maintainedRoots.some((root) => file.path === root || file.path.startsWith(`${root}/`)))).toBe(true);
    expect(cleanupTargetLoc).toBe(7_500);
    expect(totalLoc).toBeLessThanOrEqual(cleanupTargetLoc);
    expect(totalLoc).toBeLessThan(cleanupBaselineLoc);
    expect(files.length).toBeLessThanOrEqual(cleanupTargetFiles);
  });

  it('matches the shell measurement command on POSIX systems', () => {
    if (process.platform === 'win32') return;

    const files = maintainedSourceFiles();
    const nodeLoc = files.reduce((sum, file) => sum + file.loc, 0);
    const shellOutput = execFileSync('sh', [
      '-c',
      "find src -type f -name '*.ts' -print0 | xargs -0 wc -l | tail -1",
    ], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const shellLoc = Number(shellOutput.trim().split(/\s+/)[0]);

    expect(shellLoc).toBe(nodeLoc);
  });
});
