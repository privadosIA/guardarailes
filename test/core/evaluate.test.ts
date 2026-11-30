import { describe, expect, it } from 'vitest';
import {
  evaluate,
  parseConfig,
  type ChangedFile,
  type Config,
  type EvaluateInput,
  type Finding,
  type Rule,
} from '../../src/core/index.js';
import { runRules } from '../../src/core/evaluate.js';

function config(yaml = ''): Config {
  const result = parseConfig(yaml);
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.config;
}

function file(path: string, additions = 1): ChangedFile {
  return {
    oldPath: path,
    newPath: path,
    path,
    status: 'modified',
    binary: false,
    additions,
    deletions: 0,
    addedLines: [],
  };
}

const input = (files: ChangedFile[], yaml = ''): EvaluateInput => ({ config: config(yaml), files, approved: false });

describe('evaluate', () => {
  it('passes a small change with the default configuration', () => {
    expect(evaluate(input([file('src/a.ts', 10)]))).toEqual({ ok: true, findings: [] });
  });

  it('passes when nothing changed', () => {
    expect(evaluate(input([]))).toEqual({ ok: true, findings: [] });
  });

  it('fails when a rule produces an error', () => {
    const report = evaluate(input([file('a.ts'), file('b.ts')], 'limits:\n  max_files: 1\n'));
    expect(report.ok).toBe(false);
  });

  it('reports a limit finding with the rule, severity, no file and the numbers in the message', () => {
    const files = Array.from({ length: 16 }, (_, i) => file(`f${i}.ts`));
    const [finding, ...rest] = evaluate(input(files)).findings;
    expect(rest).toHaveLength(0);
    expect(finding).toEqual({
      rule: 'limits/max-files',
      severity: 'error',
      message: '16 files changed, max 15',
    });
    expect(finding).not.toHaveProperty('file');
    expect(finding).not.toHaveProperty('line');
  });

  it('produces the same report whatever the order of the files', () => {
    const files = Array.from({ length: 20 }, (_, i) => file(`f${i}.ts`, 30));
    const reversed = [...files].reverse();
    expect(evaluate(input(reversed))).toEqual(evaluate(input(files)));
  });
});

describe('evaluate: rule order', () => {
  it('reports never-read first, then protected, then limits', () => {
    const files = [file('go.mod'), file('.env'), ...Array.from({ length: 16 }, (_, i) => file(`f${i}.ts`))];
    const report = evaluate(input(files, 'protected: [go.mod]\nnever_read: [.env]\n'));
    expect(report.findings.map((f) => f.rule)).toEqual(['paths/never-read', 'paths/protected', 'limits/max-files']);
    expect(report.ok).toBe(false);
  });

  it('puts secrets between the path rules and the limits', () => {
    const token = 'ghp_' + 'a'.repeat(36);
    const leaky: ChangedFile = { ...file('src/a.ts'), addedLines: [{ line: 3, text: token }] };
    const files = [leaky, file('go.mod'), ...Array.from({ length: 16 }, (_, i) => file(`f${i}.ts`))];
    const report = evaluate(input(files, 'protected: [go.mod]\n'));
    expect(report.findings.map((f) => f.rule)).toEqual(['paths/protected', 'secrets/github-token', 'limits/max-files']);
  });

  it('keeps failing for a secret when the change is approved', () => {
    const leaky: ChangedFile = { ...file('src/a.ts'), addedLines: [{ line: 1, text: 'ghp_' + 'a'.repeat(36) }] };
    const report = evaluate({ ...input([leaky]), approved: true });
    expect(report.ok).toBe(false);
  });

  it('keeps failing for a never-read file when the change is approved', () => {
    const report = evaluate({ ...input([file('go.mod'), file('.env')], 'protected: [go.mod]\nnever_read: [.env]\n'), approved: true });
    expect(report.findings.map((f) => f.rule)).toEqual(['paths/never-read']);
    expect(report.ok).toBe(false);
  });

  it('passes an approved change to a protected file', () => {
    const report = evaluate({ ...input([file('go.mod')], 'protected: [go.mod]\n'), approved: true });
    expect(report).toEqual({ ok: true, findings: [] });
  });
});

describe('runRules', () => {
  const finding = (extra: Partial<Finding>): Finding => ({ rule: 'x/y', severity: 'error', message: 'm', ...extra });

  it('passes when the only findings are warnings', () => {
    const rule: Rule = () => [finding({ severity: 'warning' })];
    expect(runRules(input([]), [rule]).ok).toBe(true);
  });

  it('fails if any finding is an error among warnings', () => {
    const rule: Rule = () => [finding({ severity: 'warning' }), finding({ severity: 'error' })];
    expect(runRules(input([]), [rule]).ok).toBe(false);
  });

  it('orders findings by rule position, then file, then line', () => {
    const first: Rule = () => [
      finding({ rule: 'a/one', file: 'z.ts', line: 1 }),
      finding({ rule: 'a/one', file: 'b.ts', line: 20 }),
      finding({ rule: 'a/one', file: 'b.ts', line: 3 }),
      finding({ rule: 'a/one' }),
    ];
    const second: Rule = () => [finding({ rule: 'b/two', file: 'a.ts', line: 1 })];

    const report = runRules(input([]), [first, second]);
    expect(report.findings.map((f) => `${f.rule}|${f.file ?? '-'}|${f.line ?? '-'}`)).toEqual([
      'a/one|-|-',
      'a/one|b.ts|3',
      'a/one|b.ts|20',
      'a/one|z.ts|1',
      'b/two|a.ts|1',
    ]);
  });
});
