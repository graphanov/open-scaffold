import { describe, expect, it } from 'vitest';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { buildAndPackIsolated } from '../helpers/isolated-pack.js';

const repoRoot = resolve(import.meta.dirname, '../..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

async function localPackageRegistry(tarball: string, manifestPath: string): Promise<{ process: ChildProcess; url: string }> {
  const registry = spawn(process.execPath, ['--input-type=module', '-e', `
    import { createServer } from 'node:http';
    import { readFileSync } from 'node:fs';
    import { createHash } from 'node:crypto';
    const tarball = readFileSync(process.argv[1]);
    const pkg = JSON.parse(readFileSync(process.argv[2], 'utf8'));
    const server = createServer((request, response) => {
      if (request.url === '/open-scaffold') {
        const tarballUrl = 'http://127.0.0.1:' + server.address().port + '/package.tgz';
        const version = { ...pkg, dist: { tarball: tarballUrl, integrity: 'sha512-' + createHash('sha512').update(tarball).digest('base64') } };
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ name: pkg.name, 'dist-tags': { latest: pkg.version }, versions: { [pkg.version]: version } }));
      } else if (request.url === '/package.tgz') response.end(tarball);
      else { response.statusCode = 404; response.end(); }
    });
    server.listen(0, '127.0.0.1', () => process.send({ port: server.address().port }));
    process.on('disconnect', () => server.close());
  `, tarball, manifestPath], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  const port = await new Promise<number>((resolvePort, reject) => {
    registry.once('message', (message) => resolvePort((message as { port: number }).port));
    registry.once('error', reject);
    registry.once('exit', (code) => reject(new Error(`Test package registry exited before startup: ${code}`)));
  });
  return { process: registry, url: `http://127.0.0.1:${port}` };
}

describe('npm-only newcomer handoff (v0.40.0)', () => {
  it('runs packed CLI and 3-tool MCP bridge end-to-end across two sessions offline', async () => {
    const version = (JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { version: string }).version;
    const work = mkdtempSync(join(tmpdir(), 'osc-newcomer-v040-'));
    const cache = join(work, 'npm-cache');
    const packDir = join(work, 'pack');
    const installDir = join(work, 'installed');
    const project = join(work, 'project');
    mkdirSync(packDir, { recursive: true });
    mkdirSync(installDir, { recursive: true });
    mkdirSync(project, { recursive: true });

    const env = { ...process.env, npm_config_cache: cache, NPM_CONFIG_CACHE: cache };
    let registry: ChildProcess | undefined;
    const packed = buildAndPackIsolated();
    const runNpm = (args: string[], cwd: string) =>
      execFileSync(npm, args, {
        cwd,
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        ...(process.platform === 'win32' ? { shell: true } : {}),
      });

    try {
      const started = await localPackageRegistry(packed.tarballPath, join(repoRoot, 'package.json'));
      registry = started.process;
      runNpm(['install', '--prefix', installDir, '--registry', started.url, '--no-audit', '--no-fund', `open-scaffold@${version}`], installDir);
      // Shut down registry before running any commands to prove 100% offline execution.
      registry.kill();
      registry = undefined;

      const oscBin = join(installDir, 'node_modules', '.bin', process.platform === 'win32' ? 'osc.cmd' : 'osc');
      const mcpBin = join(installDir, 'node_modules', '.bin', process.platform === 'win32' ? 'osc-mcp.cmd' : 'osc-mcp');
      const osc = (args: string[], input?: string) =>
        execFileSync(oscBin, args, {
          cwd: project,
          input,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
          ...(process.platform === 'win32' ? { shell: true } : {}),
        });

      execFileSync('git', ['init', '-b', 'feat/payments-auth'], { cwd: project, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'newcomer@example.test'], { cwd: project, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Newcomer'], { cwd: project, stdio: 'ignore' });
      writeFileSync(join(project, 'ledger.mjs'), 'export const add = (a, b) => a + b;\n', 'utf8');
      execFileSync('git', ['add', '.'], { cwd: project, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'init'], { cwd: project, stdio: 'ignore' });

      // Session 1: init, start branch shift note, run check, then update shift note
      osc(['init', '--non-interactive', '--instructions', 'agents', '--skill', 'repo']);
      expect(existsSync(join(project, '.osc/context.md'))).toBe(true);
      expect(existsSync(join(project, '.osc/handover.md'))).toBe(true);
      expect(readFileSync(join(project, 'AGENTS.md'), 'utf8')).toContain(`open-scaffold@${version}`);

      osc(['handover', '--state', 'Starting auth middleware', '--next', 'Run checks']);
      osc(['check', '--', process.execPath, '-e', 'process.exit(0)']);
      osc([
        'handover',
        '--state',
        'Implemented auth middleware',
        '--decision',
        'Use short-lived bearer tokens',
        '--dead-end',
        'Shared mutable cache caused race',
        '--next',
        'Add concurrent refresh test',
      ]);

      // Session 2: fresh handoff sees branch shift note and handover-only check receipt
      const handoff = osc(['handoff']);
      expect(handoff).toContain('Implemented auth middleware');
      expect(handoff).toContain('Shared mutable cache caused race');
      expect(handoff).toContain('Add concurrent refresh test');
      expect(handoff).toContain('differs only at handover path');
      expect(handoff).toContain('Rerun guidance:');

      const status = JSON.parse(osc(['status', '--json'])) as { initialized: boolean; checks: { handover_only_changed: number } };
      expect(status.initialized).toBe(true);
      expect(status.checks.handover_only_changed).toBe(1);

      // Locked-down MCP bridge returns strictly the 3 Gear 1 tools and compact <= 6 KB handoff
      const mcpList = JSON.parse(
        execFileSync(mcpBin, ['--repo', project], {
          cwd: project,
          input: '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}\n',
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
          ...(process.platform === 'win32' ? { shell: true } : {}),
        }).trim(),
      ) as { result: { tools: Array<{ name: string }> } };
      expect(mcpList.result.tools.map((t) => t.name)).toEqual(['get_handoff', 'get_shift', 'get_status']);

      const mcpHandoffRaw = execFileSync(mcpBin, ['--repo', project], {
        cwd: project,
        input: '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_handoff","arguments":{}}}\n',
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
        ...(process.platform === 'win32' ? { shell: true } : {}),
      }).trim();
      expect(Buffer.byteLength(mcpHandoffRaw, 'utf8')).toBeLessThanOrEqual(6000);
    } finally {
      registry?.kill();
      packed.cleanup();
      rmSync(work, { recursive: true, force: true });
    }
  }, 120_000);
});
