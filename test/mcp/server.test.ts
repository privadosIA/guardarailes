import { afterEach, describe, expect, it } from 'vitest';
import { call, connect, contextFor } from '../helpers/mcp.js';
import { createTempRepo, removeTempRepos } from '../helpers/git-repo.js';

afterEach(removeTempRepos);

function repo(config = 'protected: [go.mod]\n') {
  const r = createTempRepo();
  r.write('.ai-guard.yml', config);
  r.write('go.mod', 'module x\n');
  r.commit('base');
  return r;
}

describe('MCP server', () => {
  it('lists get_policy, check_change and apply_patch with their input schemas', async () => {
    const client = await connect(contextFor(repo()));
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(['apply_patch', 'check_change', 'get_policy']);

    const schema = (name: string) => tools.find((tool) => tool.name === name)?.inputSchema as { properties: Record<string, unknown>; required?: string[] };
    expect(Object.keys(schema('get_policy').properties)).toEqual(['path']);
    expect(Object.keys(schema('check_change').properties).sort()).toEqual(['base', 'file', 'run_checks', 'source']);
    expect(Object.keys(schema('apply_patch').properties)).toEqual(['patch']);
    expect(schema('apply_patch').required).toEqual(['patch']);
    for (const tool of tools) expect(tool.description?.length).toBeGreaterThan(40);
  });

  it('is called ai-guard and carries the version of the package', async () => {
    const client = await connect(contextFor(repo()));
    expect(client.getServerVersion()?.name).toBe('ai-guard');
    expect(client.getServerVersion()?.version).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('answers with one JSON text block', async () => {
    const client = await connect(contextFor(repo()));
    const { text, isError } = await call(client, 'get_policy');
    expect(isError).toBe(false);
    expect(() => JSON.parse(text)).not.toThrow();
  });

  it('reads the configuration again on every call', async () => {
    const r = repo('limits:\n  max_files: 5\n');
    const client = await connect(contextFor(r));
    expect((await call(client, 'get_policy')).body.limits.max_files).toBe(5);
    r.write('.ai-guard.yml', 'limits:\n  max_files: 9\n');
    expect((await call(client, 'get_policy')).body.limits.max_files).toBe(9);
  });

  it('rejects an argument of the wrong type before running the tool', async () => {
    const client = await connect(contextFor(repo()));
    const result = await client.callTool({ name: 'get_policy', arguments: { path: 42 } });
    expect(result.isError).toBe(true);
  });

  it('answers with a tool error, not a crash, when the tool throws', async () => {
    const r = repo();
    const broken = contextFor(r, {
      git: {
        ...contextFor(r).git,
        diff: async () => {
          throw new Error('boom');
        },
      },
    });
    const client = await connect(broken);
    const result = await call(client, 'check_change');
    expect(result.isError).toBe(true);
    expect(result.body.error).toContain('boom');
    // The server is still alive.
    expect((await call(client, 'get_policy')).isError).toBe(false);
  });
});
