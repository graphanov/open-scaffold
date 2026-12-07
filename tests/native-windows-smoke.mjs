import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const requireWindows = process.argv.includes('--require-windows');
if (requireWindows && process.platform !== 'win32') {
  console.error(`--require-windows specified on ${process.platform}`);
  process.exit(1);
}

const repoRoot = resolve(import.meta.dirname, '..');
const cli = join(repoRoot, 'dist', 'cli.js');
const mcpCli = join(repoRoot, 'dist', 'mcp-cli.js');

function run(cmd, args, cwd, input) {
  return execFileSync(cmd, args, {
    cwd,
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

const dir = mkdtempSync(join(tmpdir(), 'osc-win-smoke-'));
try {
  run('git', ['init', '-b', 'main'], dir);
  run('git', ['config', 'user.email', 'smoke@example.test'], dir);
  run('git', ['config', 'user.name', 'Smoke Test'], dir);
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'win-smoke-app', version: '1.0.0', scripts: { test: 'node -e "console.log(\'win-npm-ok\')"' } }, null, 2) + '\n',
    'utf8',
  );
  writeFileSync(join(dir, 'app.txt'), 'hello\n', 'utf8');
  run('git', ['add', '.'], dir);
  run('git', ['commit', '-m', 'init'], dir);

  run(process.execPath, [cli, 'init', '--non-interactive', '--instructions', 'agents', '--skill', 'repo'], dir);
  if (!existsSync(join(dir, '.osc', 'context.md')) || !existsSync(join(dir, '.osc', 'handover.md'))) {
    throw new Error('osc init did not create .osc notebook files');
  }

  if (process.platform === 'win32') {
    // Verify literal batch metacharacters (A&B), spaces, and %OS% env-var syntax round-trip unmodified through a .cmd shim.
    const shimDir = mkdtempSync(join(tmpdir(), 'osc-win-cmd-'));
    try {
      writeFileSync(join(shimDir, 'echo-args.mjs'), 'console.log(JSON.stringify(process.argv.slice(2)));\n', 'utf8');
      writeFileSync(join(shimDir, 'echo-args.cmd'), `@"${process.execPath}" "%~dp0\\echo-args.mjs" %*\r\n`, 'utf8');
      const shimOut = run(process.execPath, [cli, 'check', '--', join(shimDir, 'echo-args.cmd'), 'A&B', 'two words', '%OS%', '--filter=fast'], shimDir);
      if (!shimOut.includes('["A&B","two words","%OS%","--filter=fast"]')) {
        throw new Error(`Expected unmodified .cmd argument round-trip:\n${shimOut}`);
      }
      // Verify positional batch parameters (%~1 / %~2) do not split --filter=fast at `=` (use a plain 2nd arg so unquoted echo is safe).
      writeFileSync(join(shimDir, 'pos-args.cmd'), '@echo [%~1][%~2]\r\n', 'utf8');
      const posOut = run(process.execPath, [cli, 'check', '--', join(shimDir, 'pos-args.cmd'), '--filter=fast', 'plain-arg'], shimDir);
      if (!posOut.includes('[--filter=fast][plain-arg]')) {
        throw new Error(`Expected positional .cmd parameters without = splitting:\n${posOut}`);
      }
      // Verify stock npm.cmd respects a global-prefix-upgraded npm-cli.js instead of bypassing npm.cmd.
      const prefixRoot = join(shimDir, 'prefix-npm');
      const prefixBin = join(prefixRoot, 'node_modules', 'npm', 'bin');
      mkdirSync(prefixBin, { recursive: true });
      writeFileSync(join(prefixBin, 'npm-cli.js'), 'console.log("PREFIX_UPGRADED_NPM_OK");\n', 'utf8');
      const prefixOut = execFileSync(process.execPath, [cli, 'check', '--', 'npm', '--version'], {
        cwd: shimDir,
        env: { ...process.env, npm_config_prefix: prefixRoot, APPDATA: shimDir },
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      if (!prefixOut.includes('PREFIX_UPGRADED_NPM_OK')) {
        throw new Error(`Expected stock npm.cmd global-prefix lookup to run upgraded npm-cli.js:\n${prefixOut}`);
      }
    } finally {
      rmSync(shimDir, { recursive: true, force: true });
    }
  }
  // Exercise real `npm test` launch through osc check (validates Windows npm.cmd shim resolution).
  const checkOut = run(process.execPath, [cli, 'check', '--', 'npm', 'test'], dir);
  if (!checkOut.includes('win-npm-ok')) {
    throw new Error(`Expected npm test output from osc check:\n${checkOut}`);
  }
  run(process.execPath, [cli, 'handover', '--state', 'Windows smoke ready', '--next', 'Ship v0.40.0'], dir);

  const handoff = run(process.execPath, [cli, 'handoff'], dir);
  if (!handoff.includes('Windows smoke ready') || !handoff.includes('differs only at handover path')) {
    throw new Error(`Unexpected handoff output:\n${handoff}`);
  }

  const status = JSON.parse(run(process.execPath, [cli, 'status', '--json'], dir));
  if (!status.initialized || status.checks.handover_only_changed !== 1) {
    throw new Error(`Unexpected status JSON: ${JSON.stringify(status)}`);
  }

  const rpc = JSON.parse(
    run(
      process.execPath,
      [mcpCli, '--repo', dir],
      dir,
      '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}\n',
    ).trim(),
  );
  const names = rpc.result.tools.map((t) => t.name).sort();
  if (JSON.stringify(names) !== JSON.stringify(['get_handoff', 'get_shift', 'get_status'])) {
    throw new Error(`Unexpected MCP tools: ${JSON.stringify(names)}`);
  }

  console.log('PASS native Gear 1 smoke');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
