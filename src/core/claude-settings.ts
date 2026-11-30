import type { Config } from './config.js';

export type ClaudeSettings = Record<string, unknown>;

export type MergeResult = { ok: true; settings: ClaudeSettings } | { ok: false; error: string };

/** The command Claude Code runs for the hooks. `--no-install`: never download anything on the fly. */
export const HOOK_COMMAND = 'npx --no-install ai-guard hook claude';

const READ_AND_EDIT_TOOLS = 'Read|Edit|Write|MultiEdit|NotebookEdit';
const EDIT_TOOLS = 'Edit|Write|MultiEdit|NotebookEdit';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The path of a Claude Code permission rule for a `never_read` pattern: `./<pattern>` if it has a
 * slash (anchored), `**` + `/<pattern>` if it has none (any folder). A trailing slash means "everything
 * under it".
 */
function ruleTarget(pattern: string): string {
  const glob = pattern.endsWith('/') ? `${pattern}**` : pattern;
  return pattern.includes('/') ? `./${glob}` : `**/${glob}`;
}

/** The `permissions.deny` rules for the `never_read` patterns: one to read and one to edit each. */
export function denyRules(config: Config): string[] {
  return config.never_read.flatMap((pattern) => [`Read(${ruleTarget(pattern)})`, `Edit(${ruleTarget(pattern)})`]);
}

function hasHook(entries: readonly unknown[]): boolean {
  return entries.some(
    (entry) => isObject(entry) && Array.isArray(entry['hooks']) && entry['hooks'].some((hook) => isObject(hook) && hook['command'] === HOOK_COMMAND),
  );
}

function withHook(entries: readonly unknown[], matcher: string): unknown[] {
  if (hasHook(entries)) return [...entries];
  return [...entries, { matcher, hooks: [{ type: 'command', command: HOOK_COMMAND }] }];
}

/**
 * Adds to the settings of Claude Code the `deny` rules for the `never_read` patterns and the two
 * ai-guard hooks, keeping everything else (keys, entries and their order) and adding nothing twice,
 * so that running it again gives the same result. It never removes anything: a pattern taken out of
 * `never_read` stays in the settings until a person deletes it. Does not modify `existing`.
 */
export function mergeClaudeSettings(existing: unknown, config: Config): MergeResult {
  if (!isObject(existing)) return { ok: false, error: 'the settings must be a JSON object' };

  const permissions = existing['permissions'];
  if (permissions !== undefined && !isObject(permissions)) return { ok: false, error: '"permissions" must be an object' };
  const deny = isObject(permissions) ? permissions['deny'] : undefined;
  if (deny !== undefined && !Array.isArray(deny)) return { ok: false, error: '"permissions.deny" must be an array' };

  const hooks = existing['hooks'];
  if (hooks !== undefined && !isObject(hooks)) return { ok: false, error: '"hooks" must be an object' };
  for (const event of ['PreToolUse', 'PostToolUse']) {
    const entries = isObject(hooks) ? hooks[event] : undefined;
    if (entries !== undefined && !Array.isArray(entries)) return { ok: false, error: `"hooks.${event}" must be an array` };
  }

  const settings: ClaudeSettings = { ...existing };

  const rules = denyRules(config);
  if (rules.length > 0) {
    const merged: unknown[] = Array.isArray(deny) ? [...deny] : [];
    for (const rule of rules) if (!merged.includes(rule)) merged.push(rule);
    settings['permissions'] = { ...(isObject(permissions) ? permissions : {}), deny: merged };
  }

  const current = isObject(hooks) ? hooks : {};
  settings['hooks'] = {
    ...current,
    PreToolUse: withHook(Array.isArray(current['PreToolUse']) ? current['PreToolUse'] : [], READ_AND_EDIT_TOOLS),
    PostToolUse: withHook(Array.isArray(current['PostToolUse']) ? current['PostToolUse'] : [], EDIT_TOOLS),
  };

  return { ok: true, settings };
}
