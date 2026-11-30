import path from 'node:path';
import { loadConfigFile } from '../../adapters/config-file.js';
import type { Git, GitPatch } from '../../adapters/git.js';
import type { RunProcess } from '../../adapters/run-checks.js';
import type { Config } from '../../core/index.js';

/** What every tool needs: the repository root, and the pieces that tests replace. */
export type ToolContext = {
  root: string;
  env: NodeJS.ProcessEnv;
  git: Git & GitPatch;
  runProcess?: RunProcess;
};

/** What a tool answers: `body` is sent as JSON, and `isError` marks it as a failure of the tool. */
export type ToolResponse = { isError: boolean; body: unknown };

export const failure = (message: string): ToolResponse => ({ isError: true, body: { error: message } });

/** The configuration of the repository, read on every call so that it is never stale. */
export async function loadConfig(ctx: ToolContext): Promise<{ config: Config } | { response: ToolResponse }> {
  const loaded = await loadConfigFile(path.join(ctx.root, '.ai-guard.yml'));
  if (loaded.kind === 'missing') return { response: failure('No .ai-guard.yml found in the repository (run "ai-guard init")') };
  if (loaded.kind === 'unreadable') return { response: failure(`Could not read .ai-guard.yml: ${loaded.message}`) };
  if (!loaded.result.ok) {
    const lines = loaded.result.errors.map((error) => (error.path === '' ? `config: ${error.message}` : `config: ${error.path}: ${error.message}`));
    return { response: failure(lines.join('; ')) };
  }
  return { config: loaded.result.config };
}
