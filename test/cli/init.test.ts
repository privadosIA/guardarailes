import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runInit, type InitOptions, type InitResult } from '../../src/cli/init.js';
import { HOOK_COMMAND, parseConfig } from '../../src/core/index.js';
import { createTempRepo, removeTempRepos, type TempRepo } from '../helpers/git-repo.js';

afterEach(removeTempRepos);

const SETTINGS = '.claude/settings.json';

function init(r: TempRepo, options: Partial<InitOptions> = {}, cwd = r.dir): Promise<InitResult> {
  return runInit({ dryRun: false, ...options }, { cwd, env: r.env });
}

const read = (r: TempRepo, file: string): string => readFileSync(path.join(r.dir, file), 'utf8');
// Parsed JSON that the assertions walk through: its exact shape is what each test checks.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const readJson = (r: TempRepo, file = SETTINGS) => JSON.parse(read(r, file)) as Record<string, any>;
const exists = (r: TempRepo, file: string): boolean => existsSync(path.join(r.dir, file));

describe('init: the configuration', () => {
  it('creates a valid .ai-guard.yml in a repository that has none', async () => {
    const r = createTempRepo();
    const result = await init(r);
    expect(result.exitCode).toBe(0);
    expect(exists(r, '.ai-guard.yml')).toBe(true);
    expect(parseConfig(read(r, '.ai-guard.yml')).ok).toBe(true);
    expect(result.stdout).toContain('created .ai-guard.yml');
    expect(result.stdout).toContain('commit it');
  });

  it('never changes a configuration that exists', async () => {
    const r = createTempRepo();
    const original = '# mine\nlimits:\n  max_files: 5\n';
    r.write('.ai-guard.yml', original);
    const result = await init(r);
    expect(result.exitCode).toBe(0);
    expect(read(r, '.ai-guard.yml')).toBe(original);
    expect(result.stdout).toContain('left as it is');
  });

  it('exits 2 without writing anything when the configuration is invalid', async () => {
    const r = createTempRepo();
    r.write('.ai-guard.yml', 'limits:\n  max_line: 1\n');
    const result = await init(r);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('config: limits.max_line');
    expect(exists(r, SETTINGS)).toBe(false);
  });

  it('works from a subfolder, writing at the repository root', async () => {
    const r = createTempRepo();
    r.write('src/a.ts', 'x\n');
    const result = await init(r, {}, path.join(r.dir, 'src'));
    expect(result.exitCode).toBe(0);
    expect(exists(r, '.ai-guard.yml')).toBe(true);
    expect(exists(r, SETTINGS)).toBe(true);
    expect(exists(r, 'src/.ai-guard.yml')).toBe(false);
  });

  it('exits 2 outside a git repository', async () => {
    const outside = mkdtempSync(path.join(tmpdir(), 'ai-guard-init-norepo-'));
    const r = createTempRepo();
    const result = await runInit({ dryRun: false }, { cwd: outside, env: { ...r.env, GIT_CEILING_DIRECTORIES: tmpdir() } });
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('Not a git repository');
  });
});

describe('init: permissions', () => {
  it('denies reading and editing a pattern without a slash anywhere', async () => {
    const r = createTempRepo();
    r.write('.ai-guard.yml', 'never_read: [.env]\n');
    await init(r);
    expect(readJson(r)['permissions'].deny).toEqual(expect.arrayContaining(['Read(**/.env)', 'Edit(**/.env)']));
  });

  it('anchors a pattern with a slash', async () => {
    const r = createTempRepo();
    r.write('.ai-guard.yml', 'never_read: ["compose-data/**"]\n');
    await init(r);
    expect(readJson(r)['permissions'].deny).toContain('Read(./compose-data/**)');
  });
});

describe('init: hooks', () => {
  it('creates settings with a PreToolUse and a PostToolUse hook', async () => {
    const r = createTempRepo();
    await init(r);
    const settings = readJson(r);
    expect(settings['hooks'].PreToolUse).toHaveLength(1);
    expect(settings['hooks'].PostToolUse).toHaveLength(1);
    expect(settings['hooks'].PreToolUse[0].hooks[0]).toEqual({ type: 'command', command: HOOK_COMMAND });
    expect(settings['hooks'].PostToolUse[0].hooks[0].command).toBe('npx --no-install ai-guard hook claude');
  });

  it('writes the file with two spaces and a final line break', async () => {
    const r = createTempRepo();
    await init(r);
    const text = read(r, SETTINGS);
    expect(text.endsWith('}\n')).toBe(true);
    expect(text).toContain('\n  "hooks": {');
  });
});

describe('init: merging with what is there', () => {
  it('keeps the other keys, rules and hooks', async () => {
    const r = createTempRepo();
    r.write('.ai-guard.yml', 'never_read: [.env]\n');
    r.write(
      SETTINGS,
      JSON.stringify({
        permissions: { allow: ['Bash(go test:*)'] },
        hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'my-hook' }] }] },
        model: 'opus',
      }),
    );
    await init(r);
    const settings = readJson(r);
    expect(settings['permissions'].allow).toEqual(['Bash(go test:*)']);
    expect(settings['permissions'].deny).toContain('Read(**/.env)');
    expect(settings['hooks'].PreToolUse[0].hooks[0].command).toBe('my-hook');
    expect(settings['hooks'].PreToolUse).toHaveLength(2);
    expect(settings['model']).toBe('opus');
  });

  it('leaves the file exactly the same when run again', async () => {
    const r = createTempRepo();
    r.write('.ai-guard.yml', 'never_read: [.env, "data/**"]\n');
    await init(r);
    const first = read(r, SETTINGS);
    const second = await init(r);
    expect(read(r, SETTINGS)).toBe(first);
    expect(second.exitCode).toBe(0);
    expect(second.stdout).toContain('already up to date');
  });

  it('exits 2 and changes nothing when settings.json is not valid JSON', async () => {
    const r = createTempRepo();
    r.write(SETTINGS, '{ "permissions": ');
    const result = await init(r);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('not valid JSON');
    expect(read(r, SETTINGS)).toBe('{ "permissions": ');
    // Nothing else was written either: the configuration is not created half way.
    expect(exists(r, '.ai-guard.yml')).toBe(false);
  });

  it('exits 2 and changes nothing when settings.json holds something that cannot take the merge', async () => {
    for (const content of ['[]', '"text"', '{"permissions":"all"}', '{"hooks":{"PreToolUse":{}}}']) {
      const r = createTempRepo();
      r.write(SETTINGS, content);
      const result = await init(r);
      expect(result.exitCode).toBe(2);
      expect(read(r, SETTINGS)).toBe(content);
      expect(exists(r, '.ai-guard.yml')).toBe(false);
    }
  });

  it('writes to the file given with --settings', async () => {
    const r = createTempRepo();
    const result = await init(r, { settings: 'other/claude.json' });
    expect(result.exitCode).toBe(0);
    expect(exists(r, 'other/claude.json')).toBe(true);
    expect(exists(r, SETTINGS)).toBe(false);
  });
});

describe('init: --dry-run', () => {
  it('prints the resulting settings and writes nothing', async () => {
    const r = createTempRepo();
    const result = await init(r, { dryRun: true });
    expect(result.exitCode).toBe(0);
    const printed = JSON.parse(result.stdout) as { hooks: { PreToolUse: unknown[] } };
    expect(printed.hooks.PreToolUse).toHaveLength(1);
    expect(result.stderr).toContain('would create .ai-guard.yml');
    expect(exists(r, '.ai-guard.yml')).toBe(false);
    expect(exists(r, '.claude')).toBe(false);
  });

  it('shows the merge with an existing file without touching it', async () => {
    const r = createTempRepo();
    r.write('.ai-guard.yml', 'never_read: [.env]\n');
    r.write(SETTINGS, '{"model":"opus"}');
    const result = await init(r, { dryRun: true });
    expect(JSON.parse(result.stdout)).toMatchObject({ model: 'opus', permissions: { deny: ['Read(**/.env)', 'Edit(**/.env)'] } });
    expect(read(r, SETTINGS)).toBe('{"model":"opus"}');
    expect(result.stderr).toContain('exists');
  });

  it('still reports an invalid configuration', async () => {
    const r = createTempRepo();
    writeFileSync(path.join(r.dir, '.ai-guard.yml'), 'nonsense: 1\n');
    expect((await init(r, { dryRun: true })).exitCode).toBe(2);
  });
});
