import { runCheck } from '../../cli/check.js';
import { failure, type ToolContext, type ToolResponse } from './common.js';

export type CheckChangeArgs = {
  source?: 'worktree' | 'staged' | undefined;
  base?: string | undefined;
  file?: string | undefined;
  run_checks?: boolean | undefined;
};

/**
 * `check_change`: the same report as `ai-guard check --format json`. The change is never approved
 * here, whatever the environment says: an agent must not be able to approve its own change.
 * A report that does not pass is a normal answer; only a check that could not run is a tool error.
 */
export async function checkChange(args: CheckChangeArgs, ctx: ToolContext): Promise<ToolResponse> {
  if (args.source !== undefined && args.base !== undefined) {
    return failure('"source" and "base" cannot be used together');
  }

  const result = await runCheck(
    {
      staged: args.source === 'staged',
      ...(args.base === undefined ? {} : { base: args.base }),
      ...(args.file === undefined ? {} : { file: args.file }),
      approved: false,
      format: 'json',
      noChecks: args.run_checks === false,
    },
    {
      cwd: ctx.root,
      env: { ...ctx.env, AI_GUARD_APPROVED: '' },
      git: ctx.git,
      ...(ctx.runProcess === undefined ? {} : { runProcess: ctx.runProcess }),
    },
  );
  return { isError: result.exitCode === 2, body: JSON.parse(result.stdout) as unknown };
}
