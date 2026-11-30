import { describe, expect, it } from 'vitest';
import { parseConfig, pathPolicy, type ChangedFile, type Config } from '../../../src/core/index.js';
import { neverReadRule, protectedRule } from '../../../src/core/rules/paths.js';

function config(yaml = ''): Config {
  const result = parseConfig(yaml);
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.config;
}

function modified(path: string): ChangedFile {
  return { oldPath: path, newPath: path, path, status: 'modified', binary: false, additions: 1, deletions: 0, addedLines: [] };
}
const added = (path: string): ChangedFile => ({ ...modified(path), oldPath: null, status: 'added' });
const deleted = (path: string): ChangedFile => ({ ...modified(path), newPath: null, status: 'deleted' });
const renamed = (from: string, to: string): ChangedFile => ({
  ...modified(to),
  oldPath: from,
  newPath: to,
  path: to,
  status: 'renamed',
});

const protect = (files: ChangedFile[], yaml: string, approved = false) =>
  protectedRule({ config: config(yaml), files, approved });
const neverRead = (files: ChangedFile[], yaml: string, approved = false) =>
  neverReadRule({ config: config(yaml), files, approved });

const GO_MOD = 'protected: [go.mod]\n';

describe('paths/protected', () => {
  it('flags a change to a protected file that nobody approved', () => {
    expect(protect([modified('go.mod')], GO_MOD)).toEqual([
      { rule: 'paths/protected', severity: 'error', file: 'go.mod', message: 'modified (protected: go.mod)' },
    ]);
  });

  it('does not flag an approved change', () => {
    expect(protect([modified('go.mod')], GO_MOD, true)).toEqual([]);
  });

  it('flags the workaround of renaming a protected file', () => {
    const [finding, ...rest] = protect([renamed('go.mod', 'tmp/go.mod')], GO_MOD);
    expect(rest).toHaveLength(0);
    expect(finding?.message).toBe('renamed from go.mod (protected: go.mod)');
    expect(finding?.file).toBe('tmp/go.mod');
  });

  it('flags renaming something onto a protected path', () => {
    const [finding] = protect([renamed('tmp/x.mod', 'go.mod')], GO_MOD);
    expect(finding?.message).toBe('renamed to go.mod (protected: go.mod)');
  });

  it('flags the deletion of a protected file', () => {
    const [finding, ...rest] = protect([deleted('.github/workflows/ci.yml')], 'protected: [".github/**"]\n');
    expect(rest).toHaveLength(0);
    expect(finding).toMatchObject({ file: '.github/workflows/ci.yml', message: 'deleted (protected: .github/**)' });
  });

  it('flags a new file that matches a protected pattern', () => {
    expect(protect([added('api/openapi.yaml')], 'protected: [api/openapi.yaml]\n')).toHaveLength(1);
  });

  it('gives one finding per file even if both of its paths match', () => {
    expect(protect([renamed('go.mod', 'sub/go.mod')], GO_MOD)).toHaveLength(1);
  });

  it('ignores files that are not protected', () => {
    expect(protect([modified('src/app.ts')], GO_MOD)).toEqual([]);
  });

  it('protects every file of a protected folder', () => {
    const files = [modified('.github/a.yml'), modified('.github/b/c.yml')];
    expect(protect(files, 'protected: [".github/**"]\n')).toHaveLength(2);
  });
});

describe('the configuration file is always protected', () => {
  it('flags a change to .ai-guard.yml although protected is empty', () => {
    const [finding, ...rest] = protect([modified('.ai-guard.yml')], '');
    expect(rest).toHaveLength(0);
    expect(finding).toMatchObject({ rule: 'paths/protected', file: '.ai-guard.yml' });
  });

  it('flags the agent relaxing its own limits, whatever protected says', () => {
    expect(protect([modified('.ai-guard.yml')], 'protected: [go.mod]\n')).toHaveLength(1);
  });

  it('also protects a configuration file in a subfolder', () => {
    expect(protect([modified('services/api/.ai-guard.yml')], '')).toHaveLength(1);
  });

  it('flags renaming or deleting the configuration file', () => {
    expect(protect([deleted('.ai-guard.yml')], '')).toHaveLength(1);
    expect(protect([renamed('.ai-guard.yml', 'old/ai-guard.yml')], '')).toHaveLength(1);
  });

  it('lets a person approve a change to it', () => {
    expect(protect([modified('.ai-guard.yml')], '', true)).toEqual([]);
  });
});

describe('paths/never-read', () => {
  const NEVER = 'never_read: [.env]\n';

  it('flags an .env that is part of the change, even if the change is approved', () => {
    const findings = neverRead([added('config/.env')], NEVER, true);
    expect(findings).toEqual([
      { rule: 'paths/never-read', severity: 'error', file: 'config/.env', message: 'added (never_read: .env)' },
    ]);
  });

  it('flags a modified file', () => {
    expect(neverRead([modified('.env')], NEVER)).toHaveLength(1);
  });

  it('flags a file renamed onto a never-read path', () => {
    const [finding] = neverRead([renamed('notes.txt', '.env')], NEVER);
    expect(finding?.message).toBe('renamed to .env (never_read: .env)');
  });

  it('lets a person delete a never-read file that was committed by mistake', () => {
    expect(neverRead([deleted('.env')], NEVER)).toEqual([]);
  });

  it('ignores files that do not match', () => {
    expect(neverRead([modified('src/app.ts'), modified('.env.example')], NEVER)).toEqual([]);
  });

  it('with .env.* also covers .env.example', () => {
    expect(neverRead([modified('.env.example')], 'never_read: [".env.*"]\n')).toHaveLength(1);
  });
});

describe('pathPolicy', () => {
  it('gives never-read priority over protected', () => {
    const policy = pathPolicy(config('never_read: [.env]\nprotected: [.env]\n'), '.env');
    expect(policy).toEqual({ access: 'never-read', pattern: '.env' });
  });

  it('reports a free path without a pattern', () => {
    expect(pathPolicy(config('protected: [go.mod]\n'), 'src/app.ts')).toEqual({ access: 'free' });
  });

  it('reports the configuration file as protected although protected is empty', () => {
    expect(pathPolicy(config(), '.ai-guard.yml')).toEqual({ access: 'protected', pattern: '.ai-guard.yml' });
  });

  it('reports a protected path with the pattern from the configuration', () => {
    expect(pathPolicy(config('protected: [".github/**"]\n'), '.github/workflows/ci.yml')).toEqual({
      access: 'protected',
      pattern: '.github/**',
    });
  });

  it('treats a path outside the repository as free', () => {
    const cfg = config('never_read: ["**"]\n');
    expect(pathPolicy(cfg, '../secrets/.env')).toEqual({ access: 'free' });
    expect(pathPolicy(cfg, '/etc/passwd')).toEqual({ access: 'free' });
  });
});
