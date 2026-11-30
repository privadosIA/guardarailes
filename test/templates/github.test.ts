import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { main } from '../../src/cli/main.js';

type Step = { name?: string; uses?: string; run?: string; env?: Record<string, string>; with?: Record<string, unknown>; 'continue-on-error'?: boolean };
type Workflow = {
  name?: string;
  on?: Record<string, { types?: string[] }>;
  permissions?: Record<string, string>;
  concurrency?: { group?: string; 'cancel-in-progress'?: boolean };
  jobs?: Record<string, { 'runs-on'?: string; steps?: Step[]; 'continue-on-error'?: boolean }>;
};

const file = new URL('../../templates/github/ai-guard.yml', import.meta.url);
const text = readFileSync(file, 'utf8');
const workflow = parse(text) as Workflow;
const job = (workflow.jobs ?? {})['ai-guard'];
const steps = job?.steps ?? [];
const checkStep = steps.find((step) => step.name === 'Check the change') as Step;
const registryStep = steps.find((step) => step.name === 'Point npm at the registry') as Step;

describe('GitHub and Gitea workflow template: when it runs', () => {
  it('is valid YAML with an ai-guard job', () => {
    expect(job).toBeDefined();
    expect(Object.keys(workflow.jobs ?? {})).toEqual(['ai-guard']);
    expect(steps.length).toBeGreaterThan(0);
  });

  it('runs on pull requests, and on nothing else', () => {
    expect(Object.keys(workflow.on ?? {})).toEqual(['pull_request']);
  });

  it('never uses the event that runs with write permissions on code from the author of the pull request', () => {
    expect(text).not.toContain('pull_request_target');
  });

  it('runs again when a label is added or removed, as well as when the pull request changes', () => {
    expect(workflow.on?.['pull_request']?.types).toEqual(['opened', 'synchronize', 'reopened', 'labeled', 'unlabeled']);
  });

  it('cancels the run of the same pull request that is still going', () => {
    expect(workflow.concurrency?.group).toContain('github.event.pull_request.number');
    expect(workflow.concurrency?.['cancel-in-progress']).toBe(true);
  });

  it('fetches the whole history', () => {
    const checkout = steps.find((step) => step.uses?.startsWith('actions/checkout@'));
    expect(checkout?.with?.['fetch-depth']).toBe(0);
  });

  it('checks the changes since the base of the pull request, taken from the event', () => {
    expect(checkStep.run).toContain('check --base "$BASE_SHA"');
    expect(checkStep.env?.['BASE_SHA']).toBe('${{ github.event.pull_request.base.sha }}');
  });
});

describe('GitHub and Gitea workflow template: approval and what runs', () => {
  it('passes the labels of the pull request, all of them, as one JSON array from the event', () => {
    expect(checkStep.env?.['PR_LABELS']).toBe('${{ toJSON(github.event.pull_request.labels.*.name) }}');
    expect(checkStep.run).toContain('--approval-labels-json "$PR_LABELS"');
  });

  it('does not use the list separated by commas, which cannot tell a label with a comma from two', () => {
    expect(checkStep.run).not.toMatch(/--approval-labels\s/);
  });

  it('writes no expression of the event or of the secrets inside the text of a run step', () => {
    const runs = steps.filter((step) => step.run !== undefined);
    expect(runs.length).toBeGreaterThan(0);
    for (const step of runs) expect(step.run).not.toContain('${{');
  });

  it('keeps the values of the event and the secrets in env, which only a script that quotes them can read', () => {
    for (const step of steps) {
      for (const [name, value] of Object.entries(step.env ?? {})) {
        if (/\$\{\{.*(github\.event|secrets\.)/.test(value)) expect(name).toMatch(/^[A-Z_]+$/);
      }
    }
    expect(checkStep.run).toContain('"$AI_GUARD_PACKAGE"');
    expect(checkStep.run).toContain('"$BASE_SHA"');
    expect(checkStep.run).toContain('"$PR_LABELS"');
  });

  it('mentions a secret only as the value of an env variable', () => {
    for (const line of text.split('\n').filter((l) => /secrets\./.test(l) && !l.trimStart().startsWith('#'))) {
      expect(line).toMatch(/^\s+AI_GUARD_NPM_TOKEN: \$\{\{ secrets\.AI_GUARD_NPM_TOKEN \}\}$/);
    }
  });

  it('only reads the repository', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' });
  });

  it('shows the findings as annotations of the pull request', () => {
    expect(checkStep.run).toContain('--format github');
  });

  it('fails the job when ai-guard fails: nothing in it is allowed to fail in silence', () => {
    expect(job?.['continue-on-error']).toBeUndefined();
    for (const step of steps) expect(step['continue-on-error']).toBeUndefined();
    expect(text).not.toContain('continue-on-error');
  });

  it('pins every third-party action to the full hash of a commit', () => {
    const uses = steps.map((step) => step.uses).filter((value): value is string => value !== undefined);
    expect(uses.length).toBeGreaterThan(0);
    for (const value of uses) expect(value).toMatch(/@[0-9a-f]{40}$/);
    for (const line of text.split('\n').filter((l) => l.includes('uses:'))) expect(line).toMatch(/# v\d+/);
  });

  it('installs @core/ai-guard by default and lets the repository choose the package', () => {
    expect(checkStep.env?.['AI_GUARD_PACKAGE']).toBe("${{ vars.AI_GUARD_PACKAGE || '@core/ai-guard' }}");
    expect(registryStep.env?.['AI_GUARD_PACKAGE']).toBe(checkStep.env?.['AI_GUARD_PACKAGE']);
  });

  it('puts the extra options last, so that a project adds options but cannot drop the base', () => {
    expect((checkStep.run ?? '').trimEnd().endsWith('$AI_GUARD_ARGS')).toBe(true);
  });

  it('is a template to copy: it is not where this repository would run it', () => {
    expect(file.pathname).not.toContain('.github/workflows');
    expect(existsSync(new URL('../../.github/workflows/ai-guard.yml', import.meta.url))).toBe(false);
  });

  it('only uses options that the CLI accepts', async () => {
    const afterCheck = (checkStep.run ?? '').slice((checkStep.run ?? '').indexOf(' check ') + ' check '.length);
    const args = afterCheck
      .replace('"$BASE_SHA"', 'main')
      .replace('"$PR_LABELS"', '["bug","guard-approved"]')
      .replace('$AI_GUARD_ARGS', '--no-checks')
      .split(/\s+/)
      .filter((arg) => arg !== '');
    let stderr = '';
    const code = await main(['check', ...args, '--help'], { stderr: (t) => (stderr += t), stdout: () => undefined });
    expect(stderr).toBe('');
    expect(code).toBe(0);
  });
});

/** Runs the script of the registry step the way a runner does (`bash -eo pipefail`), in a folder of its own. */
function runRegistryStep(env: Record<string, string>): { code: number | null; output: string; npmrc: string | undefined; githubEnv: string; dir: string } {
  const dir = mkdtempSync(path.join(tmpdir(), 'ai-guard-wf-'));
  const script = path.join(dir, 'step.sh');
  const githubEnv = path.join(dir, 'github_env');
  writeFileSync(script, registryStep.run ?? '');
  writeFileSync(githubEnv, '');
  const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', script], {
    env: { PATH: process.env['PATH'] ?? '', RUNNER_TEMP: dir, GITHUB_ENV: githubEnv, ...env },
    encoding: 'utf8',
  });
  const npmrc = path.join(dir, 'ai-guard.npmrc');
  return {
    code: result.status,
    output: `${result.stdout}${result.stderr}`,
    npmrc: existsSync(npmrc) ? readFileSync(npmrc, 'utf8') : undefined,
    githubEnv: readFileSync(githubEnv, 'utf8'),
    dir,
  };
}

describe('GitHub and Gitea workflow template: the registry step', () => {
  const REGISTRY = 'https://gitea.example.test/api/packages/acme/npm';
  const TOKEN = 'tok-' + 'x'.repeat(12);
  const results: string[] = [];
  const run = (env: Record<string, string>) => {
    const result = runRegistryStep(env);
    results.push(result.dir);
    return result;
  };
  it('writes nothing when no variable and no secret are defined', () => {
    const result = run({ AI_GUARD_PACKAGE: '@core/ai-guard', AI_GUARD_REGISTRY: '', AI_GUARD_NPM_TOKEN: '' });
    expect(result.code).toBe(0);
    expect(result.npmrc).toBeUndefined();
    expect(result.githubEnv).toBe('');
  });

  it('writes nothing with the registry but without the token, or with the token but without the registry', () => {
    expect(run({ AI_GUARD_PACKAGE: '@core/ai-guard', AI_GUARD_REGISTRY: REGISTRY, AI_GUARD_NPM_TOKEN: '' }).npmrc).toBeUndefined();
    expect(run({ AI_GUARD_PACKAGE: '@core/ai-guard', AI_GUARD_REGISTRY: '', AI_GUARD_NPM_TOKEN: TOKEN }).npmrc).toBeUndefined();
  });

  it('writes the registry of the scope and the token to a file outside the workspace, from the environment', () => {
    const result = run({ AI_GUARD_PACKAGE: '@core/ai-guard', AI_GUARD_REGISTRY: REGISTRY, AI_GUARD_NPM_TOKEN: TOKEN });
    expect(result.code).toBe(0);
    expect(result.npmrc).toBe(
      `@core:registry=${REGISTRY}/\n//gitea.example.test/api/packages/acme/npm/:_authToken=${TOKEN}\n`,
    );
    expect(result.githubEnv).toBe(`NPM_CONFIG_USERCONFIG=${path.join(result.dir, 'ai-guard.npmrc')}\n`);
  });

  it('never prints the token', () => {
    const result = run({ AI_GUARD_PACKAGE: '@core/ai-guard', AI_GUARD_REGISTRY: REGISTRY, AI_GUARD_NPM_TOKEN: TOKEN });
    expect(result.output).not.toContain(TOKEN);
  });

  it('points a package without a scope at the registry itself, and keeps a port', () => {
    const result = run({ AI_GUARD_PACKAGE: 'ai-guard', AI_GUARD_REGISTRY: 'https://gitea.example.test:3000/npm/', AI_GUARD_NPM_TOKEN: TOKEN });
    expect(result.npmrc).toBe(`registry=https://gitea.example.test:3000/npm/\n//gitea.example.test:3000/npm/:_authToken=${TOKEN}\n`);
  });

  it('does not run anything that a value of the registry or the token carries', () => {
    const result = run({ AI_GUARD_PACKAGE: '@core/ai-guard', AI_GUARD_REGISTRY: 'https://h.test/$(touch hacked)/`touch hacked2`/', AI_GUARD_NPM_TOKEN: 't;touch hacked3' });
    expect(result.code).toBe(0);
    for (const name of ['hacked', 'hacked2', 'hacked3']) expect(existsSync(path.join(result.dir, name))).toBe(false);
    expect(result.npmrc).toContain('t;touch hacked3');
  });

  afterAll(() => {
    for (const dir of results) rmSync(dir, { recursive: true, force: true });
  });
});
