import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { main } from '../../src/cli/main.js';

type Job = {
  stage?: string;
  image?: string;
  rules?: { if?: string }[];
  variables?: Record<string, string>;
  script?: string[];
  artifacts?: { when?: string; reports?: { codequality?: string } };
};
type Template = { variables?: Record<string, string>; 'ai-guard'?: Job };

const text = readFileSync(new URL('../../templates/gitlab/ai-guard.gitlab-ci.yml', import.meta.url), 'utf8');
const template = parse(text) as Template;
const job = template['ai-guard'] as Job;
const script = (job.script ?? []).join('\n');

describe('GitLab CI template', () => {
  it('is valid YAML with an ai-guard job', () => {
    expect(job).toBeDefined();
    expect(Array.isArray(job.script)).toBe(true);
  });

  it('runs only in merge request pipelines', () => {
    expect(job.rules).toEqual([{ if: '$CI_PIPELINE_SOURCE == "merge_request_event"' }]);
  });

  it('fetches the whole history', () => {
    expect(job.variables?.['GIT_DEPTH']).toBe('0');
  });

  it('checks the changes since the merge base of the merge request', () => {
    expect(script).toContain('check --base "$CI_MERGE_REQUEST_DIFF_BASE_SHA"');
  });

  it('reads the approval from the labels of the merge request', () => {
    expect(script).toContain('--approval-labels "$CI_MERGE_REQUEST_LABELS"');
  });

  it('defines the three variables to configure it, with defaults', () => {
    expect(Object.keys(template.variables ?? {}).sort()).toEqual(['AI_GUARD_ARGS', 'AI_GUARD_IMAGE', 'AI_GUARD_PACKAGE']);
    expect(template.variables?.['AI_GUARD_IMAGE']).toBe('node:22');
    expect(template.variables?.['AI_GUARD_PACKAGE']).toBe('ai-guard');
    expect(template.variables?.['AI_GUARD_ARGS']).toBe('');
  });

  it('uses the three variables in the job', () => {
    expect(job.image).toBe('$AI_GUARD_IMAGE');
    expect(script).toContain('"$AI_GUARD_PACKAGE"');
    expect(script).toContain('$AI_GUARD_ARGS');
  });

  it('puts the extra arguments last, so a project can add options but cannot lose the base', () => {
    expect(script.trimEnd().endsWith('$AI_GUARD_ARGS')).toBe(true);
  });

  it('quotes the values that come from GitLab', () => {
    expect(script).toContain('"$CI_MERGE_REQUEST_DIFF_BASE_SHA"');
    expect(script).toContain('"$CI_MERGE_REQUEST_LABELS"');
  });

  it('publishes the Code Quality report that the script writes, even when the job fails', () => {
    const written = /--codequality (\S+)/.exec(script)?.[1];
    expect(written).toBeDefined();
    expect(job.artifacts?.reports?.codequality).toBe(written);
    expect(job.artifacts?.when).toBe('always');
  });

  it('runs in a stage that exists by default', () => {
    expect(['.pre', 'build', 'test', 'deploy', '.post']).toContain(job.stage);
  });

  it('only uses options that the CLI accepts', async () => {
    // The arguments of the script, with the GitLab variables replaced by sample values.
    const afterCheck = script.slice(script.indexOf(' check ') + ' check '.length);
    const args = afterCheck
      .replace('"$CI_MERGE_REQUEST_DIFF_BASE_SHA"', 'main')
      .replace('"$CI_MERGE_REQUEST_LABELS"', 'bug,guard-approved')
      .replace('$AI_GUARD_ARGS', '--no-checks')
      .split(/\s+/)
      .filter((arg) => arg !== '');
    let stderr = '';
    // Outside a git repository the command stops with exit code 2, but only after reading its options.
    const code = await main(['check', ...args, '--help'], { stderr: (text) => (stderr += text), stdout: () => undefined });
    expect(stderr).toBe('');
    expect(code).toBe(0); // --help: every option before it was understood
  });
});
