import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findSecretsInText, scanPublicFilesForSecrets } from '../src/redaction.js';

const repoRoot = resolve(import.meta.dirname, '..');
const tsx = join(repoRoot, 'node_modules/.bin/tsx');
const cli = join(repoRoot, 'src/cli.ts');

describe('secret redaction scanner', () => {
  it('skips ignored local runtime state while catching real leaks in tracked/non-ignored files even from subdirectories', () => {
    const root = mkdtempSync(join(tmpdir(), 'osc-redaction-'));
    try {
      execFileSync('git', ['init', '-b', 'main'], { cwd: root, stdio: 'ignore' });
      writeFileSync(join(root, '.gitignore'), 'ignored-local/\n', 'utf8');
      mkdirSync(join(root, '.clawhip/state'), { recursive: true });
      writeFileSync(join(root, '.clawhip/state/prompt-submit.json'), JSON.stringify({ cwd: '/Users/alice/private/repo' }));
      mkdirSync(join(root, 'ignored-local'), { recursive: true });
      writeFileSync(join(root, 'ignored-local/notes.md'), 'token ghp_zzzzzzzzzzzzzzzzzzzzzzzzzzzzzz');
      expect(scanPublicFilesForSecrets(root)).toEqual([]);

      mkdirSync(join(root, 'packages/sub'), { recursive: true });
      writeFileSync(join(root, 'leak.md'), 'token ghp_abcdefghijklmnopqrstuvwxyz123456\n');
      // Calling from a nested subdirectory must still scan the Git worktree root and find sibling files.
      expect(scanPublicFilesForSecrets(join(root, 'packages/sub'))).toEqual([
        { path: 'leak.md', kind: 'token', line: 1, detail: 'GitHub token', source: 'working-tree' },
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('applies exemptions per match so HTML markup or unrelated regex properties never mask real leaks', () => {
    const findings = findSecretsInText(
      [
        '<p>This example paragraph leaks /Users/alice/private/key.pem</p>',
        'Safe placeholder: /Users/<you>/project and https://hooks.slack.com/services/T00000000/B00000000/replace-with-secret',
        'Example line with real token sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456',
        'const rule = { pattern: /foo/, path: "/Users/bob/private/secrets.env" };',
      ].join('\n'),
    );
    expect(findings).toEqual([
      { kind: 'private_path', line: 1, detail: 'local private path' },
      { kind: 'token', line: 3, detail: 'API token' },
      { kind: 'private_path', line: 4, detail: 'local private path' },
    ]);
  });

  it('scans staged Git blobs separately from working tree, rejects symlink escapes, preserves POSIX backslash names, and fails on Git enumeration errors', () => {
    const root = mkdtempSync(join(tmpdir(), 'osc-redaction-git-'));
    const outside = mkdtempSync(join(tmpdir(), 'osc-redaction-outside-'));
    try {
      execFileSync('git', ['init', '-b', 'main'], { cwd: root, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'test@example.test'], { cwd: root, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: root, stdio: 'ignore' });

      // 1. Tracked symlink pointing outside checkout must NOT be followed
      const externalSecret = join(outside, 'external-secret.md');
      writeFileSync(externalSecret, 'token ghp_external123456789012345678901234\n', 'utf8');
      symlinkSync(externalSecret, join(root, 'linked-doc.md'));
      execFileSync('git', ['add', 'linked-doc.md'], { cwd: root, stdio: 'ignore' });
      const symScan = spawnSync(tsx, [cli, 'scan'], { cwd: root, encoding: 'utf8' });
      expect(symScan.status, symScan.stdout + symScan.stderr).toBe(0);
      expect(symScan.stdout).toContain('PASS scan');

      // Legacy `osc doctor` exits 2 with clear pointer to `osc scan`
      const oldDoctor = spawnSync(tsx, [cli, 'doctor', '--check', 'secret-scan'], { cwd: root, encoding: 'utf8' });
      expect(oldDoctor.status).toBe(2);
      expect(oldDoctor.stderr).toContain('renamed to `osc scan`');

      // 2. Staged secret remains caught even after working-tree file is cleaned or deleted
      writeFileSync(join(root, 'staged-leak.md'), 'token ghp_stagedsecret123456789012345678\n', 'utf8');
      execFileSync('git', ['add', 'staged-leak.md'], { cwd: root, stdio: 'ignore' });
      writeFileSync(join(root, 'staged-leak.md'), 'completely clean working tree\n', 'utf8');
      const cleanedWorkScan = spawnSync(tsx, [cli, 'scan'], { cwd: root, encoding: 'utf8' });
      expect(cleanedWorkScan.status).toBe(1);
      expect(cleanedWorkScan.stdout).toContain('staged-leak.md:1 [staged]');

      unlinkSync(join(root, 'staged-leak.md'));
      const deletedWorkScan = spawnSync(tsx, [cli, 'scan'], { cwd: root, encoding: 'utf8' });
      expect(deletedWorkScan.status).toBe(1);
      expect(deletedWorkScan.stdout).toContain('staged-leak.md:1 [staged]');

      // Clean staged leak before next check
      execFileSync('git', ['rm', '-f', '--cached', 'staged-leak.md'], { cwd: root, stdio: 'ignore' });

      // 3. POSIX filename with literal backslash is preserved and scanned without path mangling
      if (process.platform !== 'win32') {
        const backslashName = 'notes\\secret.md';
        writeFileSync(join(root, backslashName), 'token ghp_backslash123456789012345678901\n', 'utf8');
        const bsFindings = scanPublicFilesForSecrets(root);
        expect(bsFindings).toEqual([
          { path: backslashName, kind: 'token', line: 1, detail: 'GitHub token', source: 'working-tree' },
        ]);
        unlinkSync(join(root, backslashName));
      }

      // 4. Git enumeration failure inside a Git repo fails loudly instead of silently falling back to a narrow walk
      if (process.platform !== 'win32') {
        const subDir = join(root, 'packages/clean-sub');
        mkdirSync(subDir, { recursive: true });
        writeFileSync(join(root, 'root-leak.md'), 'token ghp_rootleak1234567890123456789012\n', 'utf8');
        const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
        const shimDir = mkdtempSync(join(tmpdir(), 'osc-git-lsfail-'));
        try {
          const shimGit = join(shimDir, 'git');
          writeFileSync(
            shimGit,
            `#!/bin/sh\nif [ "$1" = "ls-files" ]; then echo "fatal: simulated ls-files error" >&2; exit 128; fi\nexec "${realGit}" "$@"\n`,
            'utf8',
          );
          chmodSync(shimGit, 0o755);
          const failScan = spawnSync(tsx, [cli, 'scan'], {
            cwd: subDir,
            env: { ...process.env, PATH: `${shimDir}:${process.env.PATH ?? ''}` },
            encoding: 'utf8',
          });
          expect(failScan.status).toBe(1);
          expect(failScan.stderr).toMatch(/git ls-files(?: --stage)? failed/i);
          expect(failScan.stdout).not.toContain('PASS scan');
        } finally {
          rmSync(shimDir, { recursive: true, force: true });
        }
      }

      // 5. Missing staged Git blob fails the secret scan loudly instead of printing PASS
      const missingRepo = mkdtempSync(join(tmpdir(), 'osc-redaction-missing-blob-'));
      try {
        execFileSync('git', ['init', '-b', 'main'], { cwd: missingRepo, stdio: 'ignore' });
        writeFileSync(join(missingRepo, 'ok.md'), 'staged content\n', 'utf8');
        execFileSync('git', ['add', 'ok.md'], { cwd: missingRepo, stdio: 'ignore' });
        const oid = execFileSync('git', ['ls-files', '--stage', 'ok.md'], { cwd: missingRepo, encoding: 'utf8' }).trim().split(/\s+/)[1];
        unlinkSync(join(missingRepo, '.git', 'objects', oid.slice(0, 2), oid.slice(2)));
        const missingScan = spawnSync(tsx, [cli, 'scan'], { cwd: missingRepo, encoding: 'utf8' });
        expect(missingScan.status).toBe(1);
        expect(missingScan.stderr).toMatch(/staged Git object .* missing/i);
        expect(missingScan.stdout).not.toContain('PASS scan');
      } finally {
        rmSync(missingRepo, { recursive: true, force: true });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('streams multi-chunk git ls-files listings and scans staged blobs across batch-check, batch-object, and batch-byte boundaries', () => {
    const repo = mkdtempSync(join(tmpdir(), 'osc-redaction-batches-'));
    try {
      execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' });
      // Create 20 distinct clean blobs + 1 secret blob and 600 index entries with ~140-byte paths
      // (>100 KiB of `git ls-files -z --stage` output, exceeding the 64 KiB stream chunk buffer).
      const cleanOids: string[] = [];
      for (let i = 0; i < 20; i += 1) {
        // First 10 tiny blobs exercise maxCatBatchObjects; next 10 medium blobs exercise maxCatBatchBytes.
        const body = i < 10 ? `tiny ${i}\n` : `clean document ${i}: ${'x'.repeat(220)}\n`;
        const oid = execFileSync('git', ['hash-object', '-w', '--stdin'], {
          cwd: repo,
          input: body,
          encoding: 'utf8',
        }).trim();
        cleanOids.push(oid);
      }
      const secretOid = execFileSync('git', ['hash-object', '-w', '--stdin'], {
        cwd: repo,
        input: `final batch secret: ghp_batchboundary12345678901234567890\n`,
        encoding: 'utf8',
      }).trim();

      const seg = 'segment-long-directory-name-0123456789';
      const indexLines: string[] = [];
      for (let i = 0; i < 600; i += 1) {
        const path = `${seg}/${seg}/${seg}/entry-${String(i).padStart(4, '0')}.md`;
        indexLines.push(`100644 ${cleanOids[i % cleanOids.length]}\t${path}`);
      }
      const lastSecretPath = `${seg}/${seg}/${seg}/zzz-final-secret.md`;
      indexLines.push(`100644 ${secretOid}\t${lastSecretPath}`);

      execFileSync('git', ['update-index', '--index-info'], {
        cwd: repo,
        input: `${indexLines.join('\n')}\n`,
        encoding: 'utf8',
      });

      const findings = scanPublicFilesForSecrets(repo, {
        maxCatCheckObjects: 7,
        maxCatBatchObjects: 4,
        maxCatBatchBytes: 600,
      });
      expect(findings).toEqual([
        { path: lastSecretPath, kind: 'token', line: 1, detail: 'GitHub token', source: 'staged' },
      ]);

      // Git checkout whose directory name ends with a literal trailing space must NOT fall back to sibling `repo`
      if (process.platform !== 'win32') {
        const pairRoot = mkdtempSync(join(tmpdir(), 'osc-redaction-space-'));
        try {
          const cleanSibling = join(pairRoot, 'repo');
          const spaceCheckout = join(pairRoot, 'repo ');
          mkdirSync(cleanSibling, { recursive: true });
          mkdirSync(spaceCheckout, { recursive: true });
          execFileSync('git', ['init', '-b', 'main'], { cwd: cleanSibling, stdio: 'ignore' });
          execFileSync('git', ['init', '-b', 'main'], { cwd: spaceCheckout, stdio: 'ignore' });
          writeFileSync(join(spaceCheckout, 'note.md'), 'private /Users/alice/secret.key\n', 'utf8');
          execFileSync('git', ['add', 'note.md'], { cwd: spaceCheckout, stdio: 'ignore' });
          unlinkSync(join(spaceCheckout, 'note.md'));
          expect(scanPublicFilesForSecrets(cleanSibling)).toEqual([]);
          expect(scanPublicFilesForSecrets(spaceCheckout)).toEqual([
            { path: 'note.md', kind: 'private_path', line: 1, detail: 'local private path', source: 'staged' },
          ]);
        } finally {
          rmSync(pairRoot, { recursive: true, force: true });
        }
      }
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 15_000);
});
