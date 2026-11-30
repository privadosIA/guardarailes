import { toRepoPath } from '../../adapters/git.js';
import { ALWAYS_PROTECTED, pathPolicy } from '../../core/index.js';
import { loadConfig, type ToolContext, type ToolResponse } from './common.js';

/**
 * `get_policy`: what the agent may and may not do in this repository, so it can plan before acting.
 * Without arguments: the limits, the protected paths (always including `.ai-guard.yml`), the paths it
 * must not read and the label that approves a change. With `path`: the policy of that path.
 */
export async function getPolicy(args: { path?: string | undefined }, ctx: ToolContext): Promise<ToolResponse> {
  const loaded = await loadConfig(ctx);
  if ('response' in loaded) return loaded.response;
  const { config } = loaded;

  if (args.path === undefined) {
    const protectedPaths = [...config.protected, ...ALWAYS_PROTECTED.filter((pattern) => !config.protected.includes(pattern))];
    return {
      isError: false,
      body: { limits: config.limits, protected: protectedPaths, never_read: config.never_read, approval_label: config.approval.label },
    };
  }

  const relative = await toRepoPath(ctx.root, args.path);
  if (relative === undefined) {
    return { isError: false, body: { path: args.path, access: 'free', inside_repository: false } };
  }
  const policy = pathPolicy(config, relative);
  return { isError: false, body: { path: relative, access: policy.access, ...(policy.pattern === undefined ? {} : { pattern: policy.pattern }) } };
}
