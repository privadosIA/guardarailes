import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createGit } from '../adapters/git.js';
import { createServer } from './server.js';

/**
 * `ai-guard mcp`: serves MCP over stdio for the repository that contains `cwd` until the client
 * disconnects. Outside a repository it exits with code 2 before connecting. Nothing but protocol may
 * go to stdout.
 */
export async function runMcp(options: { cwd: string; env: NodeJS.ProcessEnv; stderr: (text: string) => void }): Promise<number> {
  const git = createGit(options.env);
  let root: string;
  try {
    root = await git.toplevel(options.cwd);
  } catch {
    options.stderr('ai-guard: Not a git repository\n');
    return 2;
  }

  const server = createServer({ root, env: options.env, git });
  const closed = new Promise<void>((resolve) => {
    server.server.onclose = resolve;
    // The stdio transport does not notice that the client went away (its stdin ended): without this
    // the process would run out of work with this promise still pending and exit with an error.
    process.stdin.once('end', () => {
      void server.close().then(resolve, resolve);
    });
  });
  await server.connect(new StdioServerTransport());
  await closed;
  return 0;
}
