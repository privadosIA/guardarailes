import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createGit, type Git } from '../../src/adapters/git.js';
import { runCheck, type CheckOptions, type CheckResult } from '../../src/cli/check.js';
import { createTempRepo, removeTempRepos, type TempRepo } from '../helpers/git-repo.js';

afterEach(removeTempRepos);

const GITHUB_TOKEN = 'ghp_' + 'a'.repeat(36);

const DEFAULTS: CheckOptions = { staged: false, approved: false, format: 'text' };

/** A repository whose first commit holds the configuration and two files. */
function repo(config = 'protected: [go.mod]\n'): TempRepo {
  const r = createTempRepo();
  r.write('.ai-guard.yml', config);
  r.write('src/a.ts', 'one\ntwo\n');
  r.write('src/b.ts', 'one\n');
  r.write('go.mod', 'module x\n');
  r.commit('base');
  return r;
}

function check(r: TempRepo, options: Partial<CheckOptions> = {}, env: NodeJS.ProcessEnv = {}, cwd = r.dir): Promise<CheckResult> {
  return runCheck({ ...DEFAULTS, ...options }, { cwd, env: { ...r.env, ...env } });
}

const json = (result: CheckResult) =>
  JSON.parse(result.stdout) as {
    ok: boolean;
    findings: { rule: string; file?: string; line?: number }[];
    stats: { files: number; lines: number };
  };

describe('check: working tree by default', () => {
  it('flags an untracked file that contains a token', async () => {
    const r = repo();
    r.write('src/new.ts', `export const token = "${GITHUB_TOKEN}";\n`);
    const result = await check(r);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain('error secrets/github-token src/new.ts:1');
    expect(result.stdout).not.toContain(GITHUB_TOKEN);
  });

  it('exits 0 when the only new file is ignored by git', async () => {
    const r = repo();
    r.write('.gitignore', 'build/\n');
    r.commit('ignore');
    r.write('build/out.js', `${GITHUB_TOKEN}\n`);
    const result = await check(r);
    expect(result.exitCode).toBe(0);
  });

  it('sees tracked changes whether they are staged or not', async () => {
    const r = repo();
    r.write('go.mod', 'module y\n');
    r.git('add', 'go.mod');
    r.write('src/a.ts', 'changed\n');
    const result = json(await check(r, { format: 'json' }));
    expect(result.stats.files).toBe(2);
    expect(result.findings.map((f) => f.rule)).toEqual(['paths/protected']);
  });

  it('works in a repository without commits and does not exit 2', async () => {
    const r = createTempRepo();
    r.write('.ai-guard.yml', '');
    r.write('src/a.ts', 'one\n');
    const result = await check(r, { format: 'json' }, { AI_GUARD_APPROVED: 'true' });
    expect(result.exitCode).toBe(0);
    expect(json(result).stats.files).toBe(2);
  });

  it('works from a subfolder of the repository', async () => {
    const r = repo();
    r.write('src/new.ts', `${GITHUB_TOKEN}\n`);
    const result = await check(r, {}, {}, path.join(r.dir, 'src'));
    expect(result.exitCode).toBe(1);
  });

  it('flags the agent editing its own configuration', async () => {
    const r = repo();
    r.write('.ai-guard.yml', 'limits:\n  max_files: 1000\n');
    const result = await check(r);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain('error paths/protected .ai-guard.yml');
  });
});

describe('check: --staged', () => {
  it('shows the staged protected file and does not count the unstaged one', async () => {
    const r = repo();
    r.write('go.mod', 'module y\n');
    r.git('add', 'go.mod');
    r.write('src/a.ts', 'changed\nbut not staged\n');
    const result = await check(r, { staged: true, format: 'json' });
    expect(result.exitCode).toBe(1);
    const report = json(result);
    expect(report.stats.files).toBe(1);
    expect(report.findings).toMatchObject([{ rule: 'paths/protected', file: 'go.mod' }]);
  });

  it('ignores untracked files', async () => {
    const r = repo();
    r.write('src/new.ts', `${GITHUB_TOKEN}\n`);
    expect((await check(r, { staged: true })).exitCode).toBe(0);
  });
});

describe('check: --base', () => {
  it('counts the files of the commits of the branch', async () => {
    const r = repo();
    r.git('checkout', '-q', '-b', 'feature');
    r.write('f1.ts', '1\n');
    r.commit('one');
    r.write('f2.ts', '2\n');
    r.write('f3.ts', '3\n');
    r.commit('two');
    const result = await check(r, { base: 'main', format: 'json' });
    expect(result.exitCode).toBe(0);
    expect(json(result).stats.files).toBe(3);
  });

  it('ignores what is not committed', async () => {
    const r = repo();
    r.git('checkout', '-q', '-b', 'feature');
    r.write('src/new.ts', `${GITHUB_TOKEN}\n`);
    expect(json(await check(r, { base: 'main', format: 'json' })).stats.files).toBe(0);
  });

  it('exits 2 for a ref that does not exist', async () => {
    const result = await check(repo(), { base: 'nope' });
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('Unknown base ref');
  });

  it('exits 2 for a ref that looks like an option, without running git diff', async () => {
    const r = repo();
    const calls: string[] = [];
    const real = createGit(r.env);
    const spy: Git = {
      toplevel: (cwd) => (calls.push('toplevel'), real.toplevel(cwd)),
      verifyRef: (root, ref) => (calls.push('verifyRef'), real.verifyRef(root, ref)),
      diff: (root, source, file) => (calls.push('diff'), real.diff(root, source, file)),
    };
    const result = await runCheck({ ...DEFAULTS, base: '--output=/tmp/x' }, { cwd: r.dir, env: r.env, git: spy });
    expect(result.exitCode).toBe(2);
    expect(calls).toEqual([]);
  });
});

describe('check: --file', () => {
  it('accepts an absolute path inside the repository', async () => {
    const r = repo();
    r.write('src/a.ts', 'changed\n');
    r.write('src/b.ts', 'changed\n');
    const result = await check(r, { file: path.join(r.dir, 'src', 'a.ts'), format: 'json' });
    const report = json(result);
    expect(report.stats.files).toBe(1);
  });

  it('accepts a path relative to the root', async () => {
    const r = repo();
    r.write('src/a.ts', 'changed\n');
    r.write('go.mod', 'module y\n');
    const result = json(await check(r, { file: 'src/a.ts', format: 'json' }));
    expect(result.stats.files).toBe(1);
    expect(result.findings).toEqual([]);
  });

  it('checks an untracked file when it is the one asked for', async () => {
    const r = repo();
    r.write('src/new.ts', `${GITHUB_TOKEN}\n`);
    r.write('src/other.ts', 'fine\n');
    const result = await check(r, { file: 'src/new.ts' });
    expect(result.exitCode).toBe(1);
  });

  it('exits 2 for a file outside the repository', async () => {
    const r = repo();
    const outside = mkdtempSync(path.join(tmpdir(), 'ai-guard-outside-'));
    for (const file of ['../outside.ts', path.join(outside, 'x.ts'), '/etc/passwd']) {
      const result = await check(r, { file });
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain('outside the repository');
    }
  });
});

describe('check: configuration', () => {
  it('exits 2 and suggests init when there is no configuration', async () => {
    const r = createTempRepo();
    r.write('a.txt', 'a\n');
    r.commit('base');
    const result = await check(r);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('ai-guard init');
  });

  it('exits 2 and shows the path of each configuration error', async () => {
    const r = repo('limits:\n  max_line: 1\nskip_all: true\n');
    const result = await check(r);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('config: limits.max_line');
    expect(result.stderr).toContain('config: skip_all');
  });

  it('exits 2 outside a git repository', async () => {
    const outside = mkdtempSync(path.join(tmpdir(), 'ai-guard-norepo-'));
    const result = await runCheck(DEFAULTS, { cwd: outside, env: { ...createTempRepo().env, GIT_CEILING_DIRECTORIES: tmpdir() } });
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('Not a git repository');
  });

  it('uses --config relative to the current folder', async () => {
    const r = repo('');
    r.write('other.yml', 'limits:\n  max_files: 1\n');
    r.write('src/a.ts', 'changed\n');
    r.write('src/b.ts', 'changed\n');
    expect((await check(r)).exitCode).toBe(0);
    expect((await check(r, { config: 'other.yml' })).exitCode).toBe(1);
  });

  it('exits 2 when the file given with --config does not exist', async () => {
    const result = await check(repo(), { config: 'missing.yml' });
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('missing.yml');
  });
});

describe('check: approval', () => {
  const change = (r: TempRepo): void => r.write('go.mod', 'module y\n');

  it('does not approve with a value other than true', async () => {
    const r = repo();
    change(r);
    expect((await check(r, {}, { AI_GUARD_APPROVED: 'yes' })).exitCode).toBe(1);
    expect((await check(r, {}, { AI_GUARD_APPROVED: '1' })).exitCode).toBe(1);
    expect((await check(r, {}, { AI_GUARD_APPROVED: '' })).exitCode).toBe(1);
  });

  it('approves with TRUE in any case', async () => {
    const r = repo();
    change(r);
    expect((await check(r, {}, { AI_GUARD_APPROVED: 'TRUE' })).exitCode).toBe(0);
    expect((await check(r, {}, { AI_GUARD_APPROVED: 'true' })).exitCode).toBe(0);
  });

  it('approves with the --approved option', async () => {
    const r = repo();
    change(r);
    expect((await check(r, { approved: true })).exitCode).toBe(0);
  });

  it('does not lift a secret', async () => {
    const r = repo();
    r.write('src/new.ts', `${GITHUB_TOKEN}\n`);
    expect((await check(r, { approved: true })).exitCode).toBe(1);
  });
});

describe('check: output', () => {
  it('prints a line per finding and a failed summary in text mode', async () => {
    const r = repo('limits:\n  max_files: 1\n');
    r.write('src/a.ts', 'changed\n');
    r.write('src/b.ts', 'changed\n');
    const result = await check(r);
    expect(result.exitCode).toBe(1);
    const lines = result.stdout.trimEnd().split('\n');
    expect(lines[0]).toMatch(/^error limits\/max-files /);
    expect(lines.at(-1)).toBe('ai-guard: failed with 1 errors');
  });

  it('prints a passed summary with the counts', async () => {
    const r = repo();
    r.write('src/a.ts', 'one\ntwo\nthree\n');
    const result = await check(r);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('ai-guard: passed (1 files, 1 lines)\n');
    expect(result.stderr).toBe('');
  });

  it('prints one JSON object for a change that passes', async () => {
    const r = repo();
    r.write('src/a.ts', 'changed\n');
    r.write('src/b.ts', 'changed too\n');
    const result = await check(r, { format: 'json' });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trimEnd().split('\n')).toHaveLength(1);
    // src/a.ts: 2 deleted + 1 added; src/b.ts: 1 deleted + 1 added.
    expect(json(result)).toEqual({ ok: true, findings: [], stats: { files: 2, lines: 5 } });
  });

  it('prints the findings in JSON when the check fails, with exit code 1', async () => {
    const r = repo();
    r.write('go.mod', 'module y\n');
    const result = await check(r, { format: 'json' });
    expect(result.exitCode).toBe(1);
    expect(json(result).ok).toBe(false);
    expect(json(result).findings[0]).toMatchObject({ rule: 'paths/protected', severity: 'error', file: 'go.mod' });
  });

  it('prints an error object in JSON mode for exit code 2', async () => {
    const result = await check(repo('nonsense: 1\n'), { format: 'json' });
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: false });
    expect(result.stderr).toContain('config: nonsense');
  });

  it('exits 2 for --staged together with --base', async () => {
    const result = await check(repo(), { staged: true, base: 'main' });
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('cannot be used together');
  });

  it('escapes Unicode line separators and text-direction controls in file names', async () => {
    const r = repo('never_read: ["evil*"]\n');
    r.write('evil ai-guard: passed‮.txt', 'x\n');
    const result = await check(r);
    expect(result.stdout).not.toContain(' ');
    expect(result.stdout).not.toContain('‮');
    expect(result.stdout).toContain('\\u2028');
    expect(result.stdout).toContain('\\u202e');
  });

  it('cannot be made to print a fake line by a file name with a line break', async () => {
    const r = repo('never_read: ["evil*"]\n');
    const fake = 'ai-guard: passed (0 files, 0 lines)';
    r.write(`evil\n${fake}\n\u001b[2J.txt`, 'x\n');
    const result = await check(r);
    expect(result.exitCode).toBe(1);
    const lines = result.stdout.trimEnd().split('\n');
    expect(lines).not.toContain(fake);
    expect(lines.at(-1)).toBe('ai-guard: failed with 1 errors');
    expect(result.stdout).not.toContain('\u001b');
    expect(result.stdout).toContain('\\x0a');
  });
});

describe('check: fails closed', () => {
  it('exits 2 when git prints something that is not a diff', async () => {
    const r = repo();
    const garbage: Git = {
      toplevel: async () => r.dir,
      verifyRef: async () => true,
      diff: async () => 'this is not a diff\n',
    };
    const result = await runCheck(DEFAULTS, { cwd: r.dir, env: r.env, git: garbage });
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('Could not understand');
  });

  it('exits 2 when git fails', async () => {
    const r = repo();
    const broken: Git = {
      toplevel: async () => r.dir,
      verifyRef: async () => true,
      diff: async () => {
        throw new Error('git diff failed: boom');
      },
    };
    const result = await runCheck(DEFAULTS, { cwd: r.dir, env: r.env, git: broken });
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('boom');
  });

  it('treats an empty diff as a change that passes', async () => {
    expect((await check(repo())).exitCode).toBe(0);
  });
});

describe('check: the same command serves every entry point', () => {
  it('gives the same verdict for the working tree, the index and a branch', async () => {
    const r = repo();
    r.git('checkout', '-q', '-b', 'feature');
    r.write('go.mod', 'module y\n');
    expect((await check(r)).exitCode).toBe(1);
    r.git('add', 'go.mod');
    expect((await check(r, { staged: true })).exitCode).toBe(1);
    r.commit('change go.mod');
    expect((await check(r, { base: 'main' })).exitCode).toBe(1);
    expect((await check(r, { base: 'main' }, { AI_GUARD_APPROVED: 'true' })).exitCode).toBe(0);
  });
});
