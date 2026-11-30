import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { call, connect, contextFor } from '../helpers/mcp.js';
import { createTempRepo, removeTempRepos, type TempRepo } from '../helpers/git-repo.js';

afterEach(removeTempRepos);

const fixture = readFileSync(new URL('../fixtures/veritmo.ai-guard.yml', import.meta.url), 'utf8');

function repo(config: string | null = fixture): TempRepo {
  const r = createTempRepo();
  if (config !== null) r.write('.ai-guard.yml', config);
  r.write('README.md', 'x\n');
  r.commit('base');
  return r;
}

describe('get_policy', () => {
  it('returns the limits, the protected paths with the configuration, the never-read paths and the label', async () => {
    const client = await connect(contextFor(repo()));
    const { isError, body } = await call(client, 'get_policy');
    expect(isError).toBe(false);
    expect(body.limits.max_files).toBe(15);
    expect(body.limits.max_lines).toBe(400);
    expect(body.protected).toContain('go.mod');
    expect(body.protected).toContain('.ai-guard.yml');
    expect(body.never_read).toContain('.env');
    expect(body.approval_label).toBe('guard-approved');
  });

  it('lists .ai-guard.yml as protected even when the configuration says nothing', async () => {
    const client = await connect(contextFor(repo('')));
    expect((await call(client, 'get_policy')).body.protected).toEqual(['.ai-guard.yml']);
  });

  it('does not list .ai-guard.yml twice when the configuration already has it', async () => {
    const client = await connect(contextFor(repo('protected: [".ai-guard.yml", go.mod]\n')));
    expect((await call(client, 'get_policy')).body.protected).toEqual(['.ai-guard.yml', 'go.mod']);
  });

  it('uses the approval label of the configuration', async () => {
    const client = await connect(contextFor(repo('approval:\n  label: ia-ok\n')));
    expect((await call(client, 'get_policy')).body.approval_label).toBe('ia-ok');
  });

  it('says that .env must not be read', async () => {
    const client = await connect(contextFor(repo()));
    const { body } = await call(client, 'get_policy', { path: '.env' });
    expect(body).toEqual({ path: '.env', access: 'never-read', pattern: '.env' });
  });

  it('says that go.mod is protected, and src/a.ts is free', async () => {
    const client = await connect(contextFor(repo()));
    expect((await call(client, 'get_policy', { path: 'go.mod' })).body).toEqual({ path: 'go.mod', access: 'protected', pattern: 'go.mod' });
    expect((await call(client, 'get_policy', { path: 'src/a.ts' })).body).toEqual({ path: 'src/a.ts', access: 'free' });
  });

  it('knows that the configuration is protected without being told', async () => {
    const client = await connect(contextFor(repo('')));
    expect((await call(client, 'get_policy', { path: '.ai-guard.yml' })).body).toEqual({
      path: '.ai-guard.yml',
      access: 'protected',
      pattern: '.ai-guard.yml',
    });
  });

  it('accepts an absolute path inside the repository and answers with the relative one', async () => {
    const r = repo();
    const client = await connect(contextFor(r));
    expect((await call(client, 'get_policy', { path: path.join(r.dir, 'config', '.env') })).body).toMatchObject({
      path: 'config/.env',
      access: 'never-read',
    });
  });

  it('says that a path outside the repository is free, and that it is outside', async () => {
    const client = await connect(contextFor(repo()));
    expect((await call(client, 'get_policy', { path: '/etc/hosts' })).body).toEqual({ path: '/etc/hosts', access: 'free', inside_repository: false });
    expect((await call(client, 'get_policy', { path: '../x' })).body.inside_repository).toBe(false);
  });

  it('is a tool error when there is no configuration, and tells to run init', async () => {
    const client = await connect(contextFor(repo(null)));
    const { isError, body } = await call(client, 'get_policy');
    expect(isError).toBe(true);
    expect(body.error).toContain('ai-guard init');
  });

  it('is a tool error when the configuration is invalid, naming the key', async () => {
    const client = await connect(contextFor(repo('limits:\n  max_line: 1\n')));
    const { isError, body } = await call(client, 'get_policy');
    expect(isError).toBe(true);
    expect(body.error).toContain('limits.max_line');
  });
});
