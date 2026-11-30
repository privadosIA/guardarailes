import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createGit } from '../../src/adapters/git.js';
import type { RunProcess } from '../../src/adapters/run-checks.js';
import type { ToolContext } from '../../src/mcp/tools/common.js';
import { createServer } from '../../src/mcp/server.js';
import type { TempRepo } from './git-repo.js';

export function contextFor(repo: TempRepo, extra: Partial<ToolContext> = {}, runProcess?: RunProcess): ToolContext {
  return { root: repo.dir, env: repo.env, git: createGit(repo.env), ...(runProcess === undefined ? {} : { runProcess }), ...extra };
}

/** A client connected to a server of ai-guard for this repository, in the same process. */
export async function connect(ctx: ToolContext): Promise<Client> {
  const server = createServer(ctx);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await client.connect(clientTransport);
  return client;
}

// `body` is the parsed JSON of an answer, which each test walks through and checks in its own way.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ToolCall = { isError: boolean; body: any; text: string };

/** Calls a tool and parses the single JSON block that it answers with. */
export async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<ToolCall> {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as { type: string; text: string }[];
  const block = content[0];
  if (content.length !== 1 || block === undefined || block.type !== 'text') throw new Error('expected exactly one text block');
  return { isError: result.isError === true, body: JSON.parse(block.text), text: block.text };
}
