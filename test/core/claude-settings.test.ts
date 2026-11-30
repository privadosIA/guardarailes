import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { denyRules, HOOK_COMMAND, mergeClaudeSettings, parseConfig, type Config } from '../../src/core/index.js';

function config(yaml = ''): Config {
  const result = parseConfig(yaml);
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.config;
}

// The merged settings are walked through by the assertions: their exact shape is what each test checks.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function merged(existing: unknown, yaml = ''): Record<string, any> {
  const result = mergeClaudeSettings(existing, config(yaml));
  if (!result.ok) throw new Error(result.error);
  return result.settings;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

describe('the configuration template', () => {
  const template = readFileSync(new URL('../../templates/ai-guard.yml', import.meta.url), 'utf8');

  it('is a valid configuration', () => {
    expect(parseConfig(template).ok).toBe(true);
  });

  it('holds exactly the default values', () => {
    expect(parseConfig(template)).toEqual(parseConfig(''));
  });
});

describe('denyRules', () => {
  it('uses **/ for a pattern without a slash', () => {
    expect(denyRules(config('never_read: [.env]\n'))).toEqual(['Read(**/.env)', 'Edit(**/.env)']);
  });

  it('uses ./ for a pattern with a slash', () => {
    expect(denyRules(config('never_read: ["compose-data/**"]\n'))).toEqual([
      'Read(./compose-data/**)',
      'Edit(./compose-data/**)',
    ]);
  });

  it('turns a trailing slash into everything under the folder', () => {
    expect(denyRules(config('never_read: ["data/"]\n'))).toEqual(['Read(./data/**)', 'Edit(./data/**)']);
  });

  it('gives one read and one edit rule for each pattern, in order', () => {
    expect(denyRules(config('never_read: [.env, ".env.*"]\n'))).toEqual([
      'Read(**/.env)',
      'Edit(**/.env)',
      'Read(**/.env.*)',
      'Edit(**/.env.*)',
    ]);
  });

  it('gives nothing when never_read is empty', () => {
    expect(denyRules(config())).toEqual([]);
  });
});

describe('mergeClaudeSettings', () => {
  it('adds the deny rules and both hooks to empty settings', () => {
    const settings = merged({}, 'never_read: [.env]\n');
    expect(settings.permissions.deny).toEqual(['Read(**/.env)', 'Edit(**/.env)']);
    expect(settings.hooks.PreToolUse).toEqual([
      { matcher: 'Read|Edit|Write|MultiEdit|NotebookEdit', hooks: [{ type: 'command', command: HOOK_COMMAND }] },
    ]);
    expect(settings.hooks.PostToolUse).toEqual([
      { matcher: 'Edit|Write|MultiEdit|NotebookEdit', hooks: [{ type: 'command', command: HOOK_COMMAND }] },
    ]);
  });

  it('runs ai-guard without ever downloading it', () => {
    expect(HOOK_COMMAND).toBe('npx --no-install ai-guard hook claude');
  });

  it('does not create permissions when there is nothing to deny', () => {
    const settings = merged({}, '');
    expect(settings).not.toHaveProperty('permissions');
    expect(settings).toHaveProperty('hooks');
  });

  it('keeps every other key, entry and the order of the keys', () => {
    const existing = {
      model: 'opus',
      permissions: { allow: ['Bash(go test:*)'], deny: ['Read(./secrets/**)'], defaultMode: 'acceptEdits' },
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'my-own-hook' }] }],
        Stop: [{ hooks: [{ type: 'command', command: 'notify' }] }],
      },
      env: { A: '1' },
    };
    const settings = merged(existing, 'never_read: [.env]\n');
    expect(Object.keys(settings)).toEqual(['model', 'permissions', 'hooks', 'env']);
    expect(Object.keys(settings.permissions)).toEqual(['allow', 'deny', 'defaultMode']);
    expect(settings.permissions.allow).toEqual(['Bash(go test:*)']);
    expect(settings.permissions.deny).toEqual(['Read(./secrets/**)', 'Read(**/.env)', 'Edit(**/.env)']);
    expect(settings.hooks.Stop).toEqual(existing.hooks.Stop);
    expect(settings.hooks.PreToolUse[0]).toEqual(existing.hooks.PreToolUse[0]);
    expect(settings.hooks.PreToolUse).toHaveLength(2);
    expect(settings.env).toEqual({ A: '1' });
  });

  it('adds its hook next to a hook of the user with the same matcher', () => {
    const existing = {
      hooks: { PostToolUse: [{ matcher: 'Edit|Write|MultiEdit|NotebookEdit', hooks: [{ type: 'command', command: 'prettier' }] }] },
    };
    const settings = merged(existing);
    expect(settings.hooks.PostToolUse).toHaveLength(2);
    expect(settings.hooks.PostToolUse[0].hooks[0].command).toBe('prettier');
  });

  it('is idempotent: merging twice gives the same settings', () => {
    const once = merged({ model: 'opus' }, 'never_read: [.env, "data/**"]\n');
    const twice = merged(once, 'never_read: [.env, "data/**"]\n');
    expect(twice).toEqual(once);
    expect(JSON.stringify(twice)).toBe(JSON.stringify(once));
  });

  it('does not repeat a deny rule that is already there', () => {
    const settings = merged({ permissions: { deny: ['Read(**/.env)'] } }, 'never_read: [.env]\n');
    expect(settings.permissions.deny).toEqual(['Read(**/.env)', 'Edit(**/.env)']);
  });

  it('does not repeat a hook that is already there, wherever it sits', () => {
    const existing = {
      hooks: {
        PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'other' }, { type: 'command', command: HOOK_COMMAND }] }],
      },
    };
    expect(merged(existing).hooks.PreToolUse).toHaveLength(1);
  });

  it('adds the rules for a pattern that is new, and never removes old ones', () => {
    const first = merged({}, 'never_read: [.env]\n');
    const second = merged(first, 'never_read: [".env.*"]\n');
    expect(second.permissions.deny).toEqual(['Read(**/.env)', 'Edit(**/.env)', 'Read(**/.env.*)', 'Edit(**/.env.*)']);
  });

  it('does not modify the object it is given', () => {
    const existing = deepFreeze({
      permissions: { deny: ['x'] },
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [] }] },
    });
    expect(() => mergeClaudeSettings(existing, config('never_read: [.env]\n'))).not.toThrow();
  });

  it('refuses settings that are not an object', () => {
    for (const value of [null, [], 'x', 3]) expect(mergeClaudeSettings(value, config()).ok).toBe(false);
  });

  it('refuses a part with the wrong shape instead of overwriting it', () => {
    const bad = [
      { permissions: 'all' },
      { permissions: { deny: 'Read(x)' } },
      { hooks: [] },
      { hooks: { PreToolUse: {} } },
      { hooks: { PostToolUse: 'x' } },
    ];
    for (const existing of bad) {
      const result = mergeClaudeSettings(existing, config('never_read: [.env]\n'));
      expect(result.ok).toBe(false);
    }
  });

  it('never grants permissions: it adds no allow rule', () => {
    const settings = merged({}, 'never_read: [.env]\n');
    expect(JSON.stringify(settings)).not.toContain('allow');
  });
});
