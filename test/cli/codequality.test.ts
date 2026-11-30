import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { toCodeQuality } from '../../src/cli/codequality.js';
import { runCheck, type CheckOptions } from '../../src/cli/check.js';
import type { Finding } from '../../src/core/index.js';
import { createTempRepo, removeTempRepos, type TempRepo } from '../helpers/git-repo.js';

afterEach(removeTempRepos);

const GITHUB_TOKEN = 'ghp_' + 'a'.repeat(36);

const finding = (extra: Partial<Finding> = {}): Finding => ({ rule: 'secrets/github-token', severity: 'error', message: 'GitHub token detected (ghp_****)', ...extra });

describe('toCodeQuality', () => {
  it('maps a finding with a file and a line', () => {
    const [issue, ...rest] = toCodeQuality([finding({ file: 'src/a.ts', line: 3 })]);
    expect(rest).toHaveLength(0);
    expect(issue).toMatchObject({
      description: 'GitHub token detected (ghp_****)',
      check_name: 'secrets/github-token',
      severity: 'major',
      location: { path: 'src/a.ts', lines: { begin: 3 } },
    });
  });

  it('puts a finding without a file on the configuration, at line 1', () => {
    const [issue] = toCodeQuality([finding({ rule: 'limits/max-files', message: '16 files changed, max 15' })]);
    expect(issue?.location).toEqual({ path: '.ai-guard.yml', lines: { begin: 1 } });
  });

  it('uses line 1 for a finding that has a file but no line', () => {
    expect(toCodeQuality([finding({ file: 'go.mod' })])[0]?.location).toEqual({ path: 'go.mod', lines: { begin: 1 } });
  });

  it('maps error to major and warning to minor', () => {
    const issues = toCodeQuality([finding(), finding({ severity: 'warning', rule: 'checks/skipped' })]);
    expect(issues.map((issue) => issue.severity)).toEqual(['major', 'minor']);
  });

  it('gives one entry per finding, in the same order', () => {
    const issues = toCodeQuality([finding({ file: 'b.ts', line: 1 }), finding({ file: 'a.ts', line: 1 })]);
    expect(issues.map((issue) => issue.location.path)).toEqual(['b.ts', 'a.ts']);
  });

  it('gives an empty list for no findings', () => {
    expect(toCodeQuality([])).toEqual([]);
  });

  it('gives the same fingerprint for the same finding', () => {
    const one = toCodeQuality([finding({ file: 'src/a.ts', line: 3 })]);
    const two = toCodeQuality([finding({ file: 'src/a.ts', line: 3 })]);
    expect(two[0]?.fingerprint).toBe(one[0]?.fingerprint);
    expect(one[0]?.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it('gives another fingerprint when the rule, place or message changes', () => {
    const base = toCodeQuality([finding({ file: 'src/a.ts', line: 3 })])[0]?.fingerprint;
    const others = [
      finding({ file: 'src/a.ts', line: 4 }),
      finding({ file: 'src/b.ts', line: 3 }),
      finding({ file: 'src/a.ts', line: 3, rule: 'secrets/gitlab-token' }),
      finding({ file: 'src/a.ts', line: 3, message: 'other' }),
    ];
    for (const other of others) expect(toCodeQuality([other])[0]?.fingerprint).not.toBe(base);
  });

  it('does not mix up fields that run into each other', () => {
    // A NUL separates the parts, so moving a character from one part to the next changes the hash.
    const a = toCodeQuality([finding({ rule: 'x/y', file: 'ab', line: 1, message: 'c' })])[0]?.fingerprint;
    const b = toCodeQuality([finding({ rule: 'x/y', file: 'a', line: 1, message: 'bc' })])[0]?.fingerprint;
    expect(a).not.toBe(b);
  });
});

describe('check --codequality', () => {
  const DEFAULTS: CheckOptions = { staged: false, approved: false, format: 'text' };

  function repo(config = 'protected: [go.mod]\n'): TempRepo {
    const r = createTempRepo();
    r.write('.ai-guard.yml', config);
    r.write('go.mod', 'module x\n');
    r.write('src/a.ts', 'one\n');
    r.commit('base');
    return r;
  }

  const run = (r: TempRepo, options: Partial<CheckOptions>, cwd = r.dir) =>
    runCheck({ ...DEFAULTS, ...options }, { cwd, env: r.env });
  const report = (r: TempRepo, file = 'gl-code-quality-report.json') =>
    JSON.parse(readFileSync(path.join(r.dir, file), 'utf8')) as { check_name: string; severity: string; location: { path: string; lines: { begin: number } }; fingerprint: string }[];

  it('writes an entry for a finding with its file and line, and keeps the normal output', async () => {
    const r = repo();
    r.write('src/new.ts', `one\ntwo\nconst t = "${GITHUB_TOKEN}";\n`);
    const result = await run(r, { codequality: 'gl-code-quality-report.json' });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain('error secrets/github-token src/new.ts:3');
    expect(report(r)).toMatchObject([{ check_name: 'secrets/github-token', severity: 'major', location: { path: 'src/new.ts', lines: { begin: 3 } } }]);
  });

  it('puts a finding without a file on .ai-guard.yml', async () => {
    const r = repo('limits:\n  max_files: 1\n');
    r.write('src/a.ts', 'changed\n');
    r.write('src/b.ts', 'new\n');
    await run(r, { codequality: 'gl-code-quality-report.json' });
    expect(report(r)).toMatchObject([{ check_name: 'limits/max-files', location: { path: '.ai-guard.yml', lines: { begin: 1 } } }]);
  });

  it('writes the same fingerprints every time for the same change', async () => {
    const r = repo();
    r.write('go.mod', 'module y\n');
    await run(r, { codequality: 'first.json' });
    await run(r, { codequality: 'second.json' });
    expect(report(r, 'second.json').map((i) => i.fingerprint)).toEqual(report(r, 'first.json').map((i) => i.fingerprint));
    expect(report(r, 'first.json')).toHaveLength(1);
  });

  it('writes an empty list when the change passes', async () => {
    const r = repo();
    r.write('src/a.ts', 'changed\n');
    const result = await run(r, { codequality: 'gl-code-quality-report.json' });
    expect(result.exitCode).toBe(0);
    expect(report(r)).toEqual([]);
  });

  it('writes an empty list when the command cannot run (exit code 2)', async () => {
    const r = repo('limits:\n  max_line: 1\n');
    const result = await run(r, { codequality: 'gl-code-quality-report.json' });
    expect(result.exitCode).toBe(2);
    expect(report(r)).toEqual([]);
  });

  it('writes an empty list for a base that does not exist', async () => {
    const r = repo();
    const result = await run(r, { base: 'nope', codequality: 'gl-code-quality-report.json' });
    expect(result.exitCode).toBe(2);
    expect(report(r)).toEqual([]);
  });

  it('creates the folder of the report and resolves the path from the current folder', async () => {
    const r = repo();
    r.write('src/a.ts', 'changed\n');
    await run(r, { codequality: 'out/reports/cq.json' });
    expect(existsSync(path.join(r.dir, 'out/reports/cq.json'))).toBe(true);
  });

  it('writes nothing when the option is not given', async () => {
    const r = repo();
    r.write('go.mod', 'module y\n');
    await run(r, {});
    expect(existsSync(path.join(r.dir, 'gl-code-quality-report.json'))).toBe(false);
  });

  it('is an error, not a quiet success, if the report cannot be written', async () => {
    const r = repo();
    r.write('src/a.ts', 'changed\n');
    // `src/a.ts` is a file, so a folder cannot be created under it.
    const result = await run(r, { codequality: 'src/a.ts/report.json' });
    expect(result.exitCode).toBe(2);
  });
});
