import { describe, expect, it } from 'vitest';
import { parseConfig, type ChangedFile, type Config } from '../../../src/core/index.js';
import { limitsRule } from '../../../src/core/rules/limits.js';

function config(yaml = ''): Config {
  const result = parseConfig(yaml);
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.config;
}

function file(path: string, additions = 1, deletions = 0, extra: Partial<ChangedFile> = {}): ChangedFile {
  return {
    oldPath: path,
    newPath: path,
    path,
    status: 'modified',
    binary: false,
    additions,
    deletions,
    addedLines: [],
    ...extra,
  };
}

const many = (count: number, additions = 1): ChangedFile[] =>
  Array.from({ length: count }, (_, i) => file(`src/f${i}.ts`, additions));

const run = (files: ChangedFile[], yaml = '') => limitsRule({ config: config(yaml), files, approved: false });

describe('limits/max-files', () => {
  it('does not flag a change exactly at the limit', () => {
    expect(run(many(15))).toEqual([]);
  });

  it('flags a change above the limit with the count and the maximum', () => {
    expect(run(many(16))).toEqual([
      { rule: 'limits/max-files', severity: 'error', message: '16 files changed, max 15' },
    ]);
  });

  it('uses the configured maximum', () => {
    expect(run(many(3), 'limits:\n  max_files: 2\n').map((f) => f.message)).toEqual(['3 files changed, max 2']);
  });
});

describe('limits/max-lines', () => {
  it('counts deleted lines as well as added ones', () => {
    expect(run([file('a.ts', 300, 101)])).toEqual([
      { rule: 'limits/max-lines', severity: 'error', message: '401 lines changed, max 400' },
    ]);
  });

  it('does not flag a change exactly at the limit', () => {
    expect(run([file('a.ts', 300, 100)])).toEqual([]);
  });

  it('adds up the lines of all the files', () => {
    expect(run([file('a.ts', 200), file('b.ts', 201)]).map((f) => f.rule)).toEqual(['limits/max-lines']);
  });

  it('does not count lines for a binary file', () => {
    const image = file('logo.png', 0, 0, { binary: true, status: 'added', oldPath: null });
    expect(run([image])).toEqual([]);
  });
});

describe('limits.ignore', () => {
  it('leaves an ignored lockfile out of both counts', () => {
    const files = [file('package-lock.json', 5000), file('src/a.ts', 10)];
    expect(run(files, 'limits:\n  ignore: [package-lock.json]\n')).toEqual([]);
  });

  it('counts the lockfile when it is not ignored', () => {
    const files = [file('package-lock.json', 5000), file('src/a.ts', 10)];
    expect(run(files).map((f) => f.rule)).toEqual(['limits/max-lines']);
  });

  it('matches ignore patterns in any folder when they have no slash', () => {
    const files = [file('web/package-lock.json', 5000)];
    expect(run(files, 'limits:\n  ignore: [package-lock.json]\n')).toEqual([]);
  });

  it('does not let a file be renamed to an ignored name to leave the count', () => {
    const renamed = file('package-lock.json', 500, 0, { oldPath: 'src/big.ts', status: 'renamed' });
    expect(run([renamed], 'limits:\n  ignore: [package-lock.json]\n').map((f) => f.rule)).toEqual([
      'limits/max-lines',
    ]);
  });
});

describe('a change split into many small files', () => {
  it('is still flagged by the file limit although the line limit is respected', () => {
    const findings = run(many(30, 13));
    expect(findings.map((f) => f.rule)).toEqual(['limits/max-files']);
    expect(findings[0]?.message).toBe('30 files changed, max 15');
  });

  it('reports both limits at once, files first', () => {
    expect(run(many(16, 30)).map((f) => f.rule)).toEqual(['limits/max-files', 'limits/max-lines']);
  });
});
