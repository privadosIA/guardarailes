import path from 'node:path';
import { loadConfigFile } from '../adapters/config-file.js';
import { createGit, toRepoPath, type Git } from '../adapters/git.js';
import type { RunProcess } from '../adapters/run-checks.js';
import { pathPolicy, type Config } from '../core/index.js';
import { collectReport, escapeControl, failureResult, renderReport } from './check.js';

export type HookDeps = {
  /** Where to look for the repository when the event does not say. */
  cwd: string;
  env: NodeJS.ProcessEnv;
  git?: Git;
  runProcess?: RunProcess;
};

export type HookResult = { exitCode: 0 | 1 | 2; stdout: string; stderr: string };

/** The only decisions the hook can give. There is no `allow`: it can restrict, never grant. */
type Decision = 'deny' | 'ask';

const READ_TOOLS = new Set(['Read']);
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const CONFIG_FILE = '.ai-guard.yml';

const silent = (): HookResult => ({ exitCode: 0, stdout: '', stderr: '' });

function decide(decision: Decision, reason: string): HookResult {
  const output = {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: decision,
      permissionDecisionReason: escapeControl(reason),
    },
  };
  return { exitCode: 0, stdout: `${JSON.stringify(output)}\n`, stderr: '' };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type ConfigOrErrors = { config: Config } | { errors: string[] };

/** The configuration, or what is wrong with it, from what `loadConfigFile` found (which is not `missing`). */
function resolveConfig(loaded: Exclude<Awaited<ReturnType<typeof loadConfigFile>>, { kind: 'missing' }>): ConfigOrErrors {
  if (loaded.kind === 'unreadable') return { errors: [`could not read ${CONFIG_FILE}: ${loaded.message}`] };
  if (loaded.result.ok) return { config: loaded.result.config };
  return {
    errors: loaded.result.errors.map((error) => (error.path === '' ? `config: ${error.message}` : `config: ${error.path}: ${error.message}`)),
  };
}

/**
 * `ai-guard hook claude`: answers a hook event of Claude Code, which arrives as JSON.
 *
 * - `PreToolUse` on a read or an edit: `deny` for a `never_read` path, `ask` for an edit of a
 *   protected path, nothing otherwise.
 * - `PostToolUse` on an edit: checks the whole working tree and runs the edit checks of the edited
 *   file only; exit code 2 with the errors on stderr, which Claude Code gives to the model.
 *
 * It says nothing (exit 0) for anything it has no opinion on: other tools, paths outside the
 * repository, repositories without `.ai-guard.yml`.
 */
export async function runHook(input: string, deps: HookDeps): Promise<HookResult> {
  let event: unknown;
  try {
    event = JSON.parse(input);
  } catch {
    event = undefined;
  }
  if (!isObject(event)) return { exitCode: 1, stdout: '', stderr: 'ai-guard: the hook input is not a JSON object\n' };

  const eventName = event['hook_event_name'];
  const tool = typeof event['tool_name'] === 'string' ? event['tool_name'] : '';
  const isEdit = EDIT_TOOLS.has(tool);
  if (eventName !== 'PreToolUse' && eventName !== 'PostToolUse') return silent();
  if (!isEdit && !(eventName === 'PreToolUse' && READ_TOOLS.has(tool))) return silent();

  const toolInput = event['tool_input'];
  const target = isObject(toolInput) ? (toolInput['file_path'] ?? toolInput['notebook_path']) : undefined;
  if (typeof target !== 'string' || target === '') return silent();

  const eventCwd = typeof event['cwd'] === 'string' && event['cwd'] !== '' ? event['cwd'] : deps.cwd;
  const git = deps.git ?? createGit(deps.env);
  let root: string;
  try {
    root = await git.toplevel(eventCwd);
  } catch {
    return silent(); // not in a repository: nothing to guard
  }

  const relative = await toRepoPath(root, path.resolve(eventCwd, target));
  if (relative === undefined) return silent(); // outside the repository

  const loaded = await loadConfigFile(path.join(root, CONFIG_FILE));
  if (loaded.kind === 'missing') return silent(); // this repository does not use ai-guard

  const resolved = resolveConfig(loaded);
  if ('errors' in resolved) {
    const { errors } = resolved;
    if (eventName === 'PostToolUse') return { exitCode: 2, stdout: '', stderr: `${errors.map(escapeControl).join('\n')}\n` };
    return isEdit ? decide('ask', `ai-guard: ${CONFIG_FILE} is not valid (${errors.join('; ')})`) : silent();
  }
  const { config } = resolved;

  if (eventName === 'PreToolUse') {
    const policy = pathPolicy(config, relative);
    if (policy.access === 'never-read') {
      return decide('deny', `ai-guard: ${relative} matches "${policy.pattern}" in ${CONFIG_FILE} (never_read)`);
    }
    if (policy.access === 'protected' && isEdit) {
      return decide('ask', `ai-guard: ${relative} matches "${policy.pattern}" in ${CONFIG_FILE} (protected): changing it needs the approval of a person`);
    }
    return silent();
  }

  // PostToolUse on an edit.
  try {
    const { report, stats } = await collectReport(
      { staged: false, approved: false, format: 'text', checksFile: relative },
      { cwd: root, env: deps.env, git, ...(deps.runProcess === undefined ? {} : { runProcess: deps.runProcess }) },
    );
    // The person already decided on the protected file when Claude Code asked; the CI asks again.
    const findings = report.findings.filter((finding) => finding.rule !== 'paths/protected');
    if (!findings.some((finding) => finding.severity === 'error')) return silent();
    return { exitCode: 2, stdout: '', stderr: renderReport({ ok: false, findings }, stats, 'text') };
  } catch (error) {
    const failed = failureResult(error, 'text');
    return { exitCode: 2, stdout: '', stderr: failed.stderr };
  }
}
