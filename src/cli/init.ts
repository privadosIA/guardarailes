import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadConfigFile } from '../adapters/config-file.js';
import { createGit, type Git } from '../adapters/git.js';
import { denyRules, mergeClaudeSettings, parseConfig, type Config } from '../core/index.js';
import { escapeControl } from './check.js';

export type InitOptions = {
  /** Show what would be written, and write nothing. */
  dryRun: boolean;
  /** Settings file of Claude Code; by default `.claude/settings.json` in the repository root. */
  settings?: string;
};

export type InitDeps = {
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Defaults to the real git; tests replace it. */
  git?: Git;
};

export type InitResult = { exitCode: 0 | 2; stdout: string; stderr: string };

const CONFIG_FILE = '.ai-guard.yml';
const TEMPLATE = new URL('../../templates/ai-guard.yml', import.meta.url);

class InitFailure extends Error {}

function failure(...lines: string[]): InitResult {
  return { exitCode: 2, stdout: '', stderr: `${lines.map(escapeControl).join('\n')}\n` };
}

async function readIfExists(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new InitFailure(`ai-guard: Could not read ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * `ai-guard init`: creates `.ai-guard.yml` if it is missing and adds to the settings of Claude Code
 * the deny rules for `never_read` and the two hooks, keeping what was already there. Everything is
 * read and checked before anything is written, so a problem leaves the repository as it was.
 */
export async function runInit(options: InitOptions, deps: InitDeps): Promise<InitResult> {
  try {
    return await init(options, deps);
  } catch (error) {
    return failure(error instanceof InitFailure ? error.message : `ai-guard: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function init(options: InitOptions, deps: InitDeps): Promise<InitResult> {
  const root = await (deps.git ?? createGit(deps.env)).toplevel(deps.cwd);
  const configPath = path.join(root, CONFIG_FILE);
  const settingsPath = options.settings === undefined ? path.join(root, '.claude', 'settings.json') : path.resolve(deps.cwd, options.settings);
  const shown = (file: string): string => (file.startsWith(root + path.sep) ? path.relative(root, file) : file);

  // 1. The configuration: an existing one must be valid; a missing one is made from the template.
  const loaded = await loadConfigFile(configPath);
  let config: Config;
  let createConfig = false;
  let template = '';
  if (loaded.kind === 'unreadable') return failure(`ai-guard: Could not read ${configPath}: ${loaded.message}`);
  if (loaded.kind === 'missing') {
    template = await readFile(TEMPLATE, 'utf8');
    const parsed = parseConfig(template);
    if (!parsed.ok) throw new Error('the configuration template is not valid');
    config = parsed.config;
    createConfig = true;
  } else if (loaded.result.ok) {
    config = loaded.result.config;
  } else {
    return failure(...loaded.result.errors.map((e) => (e.path === '' ? `config: ${e.message}` : `config: ${e.path}: ${e.message}`)));
  }

  // 2. The settings of Claude Code: if there is a file it must be a JSON object that can take the merge.
  const currentText = await readIfExists(settingsPath);
  let existing: unknown = {};
  if (currentText !== undefined) {
    try {
      existing = JSON.parse(currentText);
    } catch (error) {
      return failure(`ai-guard: ${shown(settingsPath)} is not valid JSON, nothing was changed: ${(error as Error).message}`);
    }
  }
  const merge = mergeClaudeSettings(existing, config);
  if (!merge.ok) return failure(`ai-guard: ${shown(settingsPath)}: ${merge.error}, nothing was changed`);
  const settingsText = `${JSON.stringify(merge.settings, null, 2)}\n`;
  const settingsChanged = settingsText !== currentText;

  // 3. Nothing has been written so far.
  if (options.dryRun) {
    const notes = [
      createConfig ? `ai-guard: would create ${CONFIG_FILE} with the default values` : `ai-guard: ${CONFIG_FILE} exists, it would be left as it is`,
      `ai-guard: would ${settingsChanged ? 'write' : 'leave as it is'} ${shown(settingsPath)}:`,
    ];
    return { exitCode: 0, stdout: settingsText, stderr: `${notes.join('\n')}\n` };
  }

  const done: string[] = [];
  if (createConfig) {
    try {
      await writeFile(configPath, template, { flag: 'wx' }); // never overwrite
      done.push(`ai-guard: created ${CONFIG_FILE} (commit it: it is always protected, so a new one counts as a change to a protected file)`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      done.push(`ai-guard: ${CONFIG_FILE} already exists, left as it is`);
    }
  } else {
    done.push(`ai-guard: ${CONFIG_FILE} already exists, left as it is`);
  }

  if (settingsChanged) {
    await mkdir(path.dirname(settingsPath), { recursive: true });
    await writeFile(settingsPath, settingsText);
    done.push(`ai-guard: updated ${shown(settingsPath)} (${denyRules(config).length} deny rules, 2 hooks)`);
  } else {
    done.push(`ai-guard: ${shown(settingsPath)} is already up to date`);
  }
  return { exitCode: 0, stdout: `${done.join('\n')}\n`, stderr: '' };
}
