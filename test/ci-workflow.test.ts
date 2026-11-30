import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

type Step = { name?: string; uses?: string; run?: string; with?: Record<string, unknown>; 'continue-on-error'?: boolean };
type Workflow = {
  on?: Record<string, unknown>;
  permissions?: Record<string, string>;
  concurrency?: { group?: string; 'cancel-in-progress'?: boolean };
  jobs?: Record<string, { steps?: Step[]; 'continue-on-error'?: boolean }>;
};

const text = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
const workflow = parse(text) as Workflow;
const jobs = Object.values(workflow.jobs ?? {});
const steps = jobs.flatMap((job) => job.steps ?? []);

describe('CI workflow of the repository', () => {
  it('runs on every push and on every pull request', () => {
    expect(Object.keys(workflow.on ?? {}).sort()).toEqual(['pull_request', 'push']);
  });

  it('uses Node 22, with the cache of npm', () => {
    const setup = steps.find((step) => step.uses?.startsWith('actions/setup-node@'));
    expect(String(setup?.with?.['node-version'])).toBe('22');
    expect(setup?.with?.['cache']).toBe('npm');
  });

  it('installs, lints, builds and tests, in that order', () => {
    expect(steps.filter((step) => step.run !== undefined).map((step) => step.run)).toEqual(['npm ci', 'npm run lint', 'npm run build', 'npm test']);
  });

  it('builds before the tests, so that the test of the compiled program runs and is not skipped', () => {
    const runs = steps.map((step) => step.run);
    expect(runs.indexOf('npm run build')).toBeGreaterThan(-1);
    expect(runs.indexOf('npm run build')).toBeLessThan(runs.indexOf('npm test'));
  });

  it('has no way for a failing step to go unnoticed', () => {
    expect(text).not.toContain('continue-on-error');
    for (const job of jobs) expect(job['continue-on-error']).toBeUndefined();
    for (const step of steps) expect(step['continue-on-error']).toBeUndefined();
  });

  it('only reads the repository', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' });
  });

  it('cancels the previous run of the same reference', () => {
    expect(workflow.concurrency?.group).toContain('github.ref');
    expect(workflow.concurrency?.['cancel-in-progress']).toBe(true);
  });

  it('pins every third-party action to the full hash of a commit, with the version as a comment', () => {
    const uses = steps.map((step) => step.uses).filter((value): value is string => value !== undefined);
    expect(uses.length).toBeGreaterThan(0);
    for (const value of uses) expect(value).toMatch(/@[0-9a-f]{40}$/);
    for (const line of text.split('\n').filter((l) => l.includes('uses:'))) expect(line).toMatch(/# v\d+/);
  });

  it('does not depend on the files of the development process, which the public repository does not have', () => {
    expect(text).not.toMatch(/openspec|\.claude|\.opencode|CLAUDE\.md/i);
  });
});
