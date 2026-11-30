import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfigFile } from '../../src/adapters/config-file.js';
import { createTempRepo, removeTempRepos } from '../helpers/git-repo.js';

afterEach(removeTempRepos);

describe('loadConfigFile', () => {
  it('reports a file that does not exist', async () => {
    const repo = createTempRepo();
    expect(await loadConfigFile(path.join(repo.dir, '.ai-guard.yml'))).toEqual({ kind: 'missing' });
  });

  it('parses a valid configuration', async () => {
    const repo = createTempRepo();
    repo.write('.ai-guard.yml', 'limits:\n  max_files: 3\n');
    const loaded = await loadConfigFile(path.join(repo.dir, '.ai-guard.yml'));
    expect(loaded.kind).toBe('read');
    if (loaded.kind === 'read' && loaded.result.ok) expect(loaded.result.config.limits.max_files).toBe(3);
    else throw new Error('expected a valid configuration');
  });

  it('returns the errors of an invalid configuration', async () => {
    const repo = createTempRepo();
    repo.write('.ai-guard.yml', 'limits:\n  max_line: 1\n');
    const loaded = await loadConfigFile(path.join(repo.dir, '.ai-guard.yml'));
    expect(loaded).toMatchObject({ kind: 'read', result: { ok: false, errors: [{ path: 'limits.max_line' }] } });
  });

  it('treats an empty file as a valid configuration with defaults', async () => {
    const repo = createTempRepo();
    repo.write('.ai-guard.yml', '');
    expect(await loadConfigFile(path.join(repo.dir, '.ai-guard.yml'))).toMatchObject({ kind: 'read', result: { ok: true } });
  });

  it('reports a path that cannot be read as a file', async () => {
    const repo = createTempRepo();
    mkdirSync(path.join(repo.dir, '.ai-guard.yml'));
    const loaded = await loadConfigFile(path.join(repo.dir, '.ai-guard.yml'));
    expect(loaded.kind).toBe('unreadable');
  });
});
