import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { applyPatch } from './tools/apply-patch.js';
import { checkChange } from './tools/check-change.js';
import { failure, type ToolContext, type ToolResponse } from './tools/common.js';
import { getPolicy } from './tools/get-policy.js';

function readVersion(): string {
  const url = new URL('../../package.json', import.meta.url);
  return (JSON.parse(readFileSync(url, 'utf8')) as { version: string }).version;
}

/** One block of text with the JSON of the answer. A tool that throws answers with an error, it does not stop the server. */
async function answer(run: () => Promise<ToolResponse>): Promise<{ content: { type: 'text'; text: string }[]; isError: boolean }> {
  let response: ToolResponse;
  try {
    response = await run();
  } catch (error) {
    response = failure(error instanceof Error ? error.message : String(error));
  }
  return { content: [{ type: 'text', text: JSON.stringify(response.body) }], isError: response.isError };
}

/**
 * The MCP server of ai-guard. It gives any agent that speaks MCP the same rules as the CLI: look up the
 * policy, check the current change, and apply a patch only if it follows every rule. The repository
 * root is fixed when it is created; the configuration is read again on every call.
 */
export function createServer(ctx: ToolContext): McpServer {
  const server = new McpServer({ name: 'ai-guard', version: readVersion() });

  server.registerTool(
    'get_policy',
    {
      title: 'Get the policy of the repository',
      description:
        'Returns what you may do in this repository: the limits on the size of a change, the protected paths (changing them needs the approval of a person, and .ai-guard.yml is always one), the paths you must not read or commit, and the label that approves a change. With "path", returns whether that path is "never-read", "protected" or "free", and the pattern that matched. Call it before you plan a change.',
      inputSchema: { path: z.string().max(4096).optional().describe('A path, relative to the repository root or absolute inside it') },
      annotations: { readOnlyHint: true },
    },
    (args) => answer(() => getPolicy(args, ctx)),
  );

  server.registerTool(
    'check_change',
    {
      title: 'Check the current change against the rules',
      description:
        'Checks the changes of the repository against its .ai-guard.yml and returns the report: { ok, findings, stats }. A report that does not pass is a normal answer, not an error. The change is never counted as approved here: only a person can approve. By default it checks the working tree (new files included); "staged" checks only the index; "base" checks the commits since the merge base with that ref. Do not combine "source" and "base".',
      inputSchema: {
        source: z.enum(['worktree', 'staged']).optional().describe('Where the change is: the working tree (default) or the index'),
        base: z.string().max(256).optional().describe('A ref: check the commits since the merge base of it and HEAD'),
        file: z.string().max(4096).optional().describe('Limit the check to one file'),
        run_checks: z.boolean().optional().describe('Run the commands of "checks" of the configuration (default true)'),
      },
      annotations: { readOnlyHint: true },
    },
    (args) => answer(() => checkChange(args, ctx)),
  );

  server.registerTool(
    'apply_patch',
    {
      title: 'Apply a patch if it follows every rule',
      description:
        'Applies a unified diff (as `git diff` writes it, with its context lines; at most 1 MiB) to the working tree, but only if it follows every rule: it is refused, and nothing is written, if it is empty, touches a path outside the repository or inside .git, changes a protected path (including .ai-guard.yml) or a never-read path, adds a secret, would make the whole change exceed the limits, or does not apply. Protected paths cannot be approved from here: ask a person to make that change. On success it returns { applied: true, report } with the result of the edit checks of the files touched; if they fail the patch stays applied, so fix it with another patch. A refusal returns { applied: false, findings }.',
      inputSchema: { patch: z.string().describe('The patch, in unified diff format with a/ and b/ prefixes and the usual 3 lines of context (not -U0)') },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    (args) => answer(() => applyPatch(args, ctx)),
  );

  return server;
}
