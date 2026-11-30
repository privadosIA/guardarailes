import { afterEach, describe, expect, it } from 'vitest';
import type { ProcessOutcome, RunProcess } from '../../src/adapters/run-checks.js';
import { call, connect, contextFor } from '../helpers/mcp.js';
import { createTempRepo, removeTempRepos, type TempRepo } from '../helpers/git-repo.js';

afterEach(removeTempRepos);

const GITHUB_TOKEN = 'ghp_' + 'a'.repeat(36);

function repo(config = 'protected: [go.mod]\n'): TempRepo {
  const r = createTempRepo();
  r.write('.ai-guard.yml', config);
  r.write('go.mod', 'module x\n');
  r.write('src/a.ts', 'one\n');
  r.commit('base');
  return r;
}

function fakeRunner(outcome: Partial<ProcessOutcome> = {}): { run: RunProcess; calls: string[] } {
  const calls: string[] = [];
  const run: RunProcess = async (program, args) => {
    calls.push([program, ...args].join(' '));
    return { stdout: '', stderr: '', exitCode: 0, signal: null, timedOut: false, notFound: false, outputTooLarge: false, ...outcome };
  };
  return { run, calls };
}

describe('check_change', () => {
  it('reports a protected file as a finding, not as a tool error', async () => {
    const r = repo();
    r.write('go.mod', 'module y\n');
    const { isError, body } = await call(await connect(contextFor(r)), 'check_change');
    expect(isError).toBe(false);
    expect(body.ok).toBe(false);
    expect(body.findings).toMatchObject([{ rule: 'paths/protected', severity: 'error', file: 'go.mod' }]);
    expect(body.stats).toEqual({ files: 1, lines: 2 });
  });

  it('gives the same report as ai-guard check --format json', async () => {
    const r = repo();
    r.write('go.mod', 'module y\n');
    r.write('src/new.ts', `${GITHUB_TOKEN}\n`);
    const viaTool = (await call(await connect(contextFor(r)), 'check_change')).body;
    const { runCheck } = await import('../../src/cli/check.js');
    const viaCli = JSON.parse((await runCheck({ staged: false, approved: false, format: 'json' }, { cwd: r.dir, env: r.env })).stdout);
    expect(viaTool).toEqual(viaCli);
  });

  it('reports a change that passes', async () => {
    const r = repo();
    r.write('src/a.ts', 'two\n');
    const { isError, body } = await call(await connect(contextFor(r)), 'check_change');
    expect(isError).toBe(false);
    expect(body).toEqual({ ok: true, findings: [], stats: { files: 1, lines: 2 } });
  });

  it('is a tool error for source staged together with base', async () => {
    const { isError, body } = await call(await connect(contextFor(repo())), 'check_change', { source: 'staged', base: 'main' });
    expect(isError).toBe(true);
    expect(body.error).toContain('cannot be used together');
  });

  it('is also a tool error for source worktree together with base', async () => {
    expect((await call(await connect(contextFor(repo())), 'check_change', { source: 'worktree', base: 'main' })).isError).toBe(true);
  });

  it('checks only what is staged with source staged', async () => {
    const r = repo();
    r.write('go.mod', 'module y\n');
    r.git('add', 'go.mod');
    r.write('src/a.ts', 'unstaged\n');
    expect((await call(await connect(contextFor(r)), 'check_change', { source: 'staged' })).body.stats.files).toBe(1);
  });

  it('checks the commits since the base', async () => {
    const r = repo();
    r.git('checkout', '-q', '-b', 'feature');
    r.write('go.mod', 'module y\n');
    r.commit('change');
    const { body } = await call(await connect(contextFor(r)), 'check_change', { base: 'main' });
    expect(body.findings.map((f: { rule: string }) => f.rule)).toEqual(['paths/protected']);
  });

  it('limits the check to one file', async () => {
    const r = repo();
    r.write('go.mod', 'module y\n');
    r.write('src/a.ts', 'two\n');
    const { body } = await call(await connect(contextFor(r)), 'check_change', { file: 'src/a.ts' });
    expect(body.ok).toBe(true);
    expect(body.stats.files).toBe(1);
  });

  it('is a tool error for a base that does not exist, and for one that looks like an option', async () => {
    const client = await connect(contextFor(repo()));
    expect((await call(client, 'check_change', { base: 'nope' })).isError).toBe(true);
    const option = await call(client, 'check_change', { base: '--output=/tmp/x' });
    expect(option.isError).toBe(true);
    expect(option.body.ok).toBe(false);
  });

  it('is a tool error when there is no configuration', async () => {
    const r = createTempRepo();
    r.write('a.txt', 'x\n');
    r.commit('base');
    const { isError, body } = await call(await connect(contextFor(r)), 'check_change');
    expect(isError).toBe(true);
    expect(body.ok).toBe(false);
  });

  it('never counts the change as approved, whatever the environment says', async () => {
    const r = repo();
    r.write('go.mod', 'module y\n');
    const ctx = contextFor(r, { env: { ...r.env, AI_GUARD_APPROVED: 'true' } });
    const { body } = await call(await connect(ctx), 'check_change');
    expect(body.ok).toBe(false);
    expect(body.findings[0].rule).toBe('paths/protected');
  });

  it('runs the checks of the configuration by default and skips them with run_checks false', async () => {
    const config = 'checks:\n  on_edit:\n    "*.ts":\n      - tool {file}\n';
    const r = repo(config);
    r.write('src/a.ts', 'two\n');
    const { run, calls } = fakeRunner({ exitCode: 1 });
    const client = await connect(contextFor(r, {}, run));
    const failing = await call(client, 'check_change');
    expect(calls).toEqual(['tool src/a.ts']);
    expect(failing.body.findings[0].rule).toBe('checks/failed');
    const skipped = await call(client, 'check_change', { run_checks: false });
    expect(calls).toHaveLength(1);
    expect(skipped.body.ok).toBe(true);
  });
});
