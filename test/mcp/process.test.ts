import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createTempRepo, removeTempRepos } from '../helpers/git-repo.js';

afterEach(removeTempRepos);

const MAIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist/cli/main.js');

type Run = { code: number | null; stdout: string; stderr: string };

/** Starts `ai-guard mcp` as a real process, writes `input` to its stdin and closes it, as a client that goes away would. */
function runServer(cwd: string, env: NodeJS.ProcessEnv, input: string): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MAIN, 'mcp'], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

const INITIALIZE =
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}\n';

// Needs `npm run build` first: it tests the compiled program, the one that gets installed.
describe.skipIf(!existsSync(MAIN))('ai-guard mcp as a process', () => {
  it('answers on stdout with protocol only and exits 0 when the client goes away', async () => {
    const r = createTempRepo();
    r.write('.ai-guard.yml', '');
    r.commit('base');
    const result = await runServer(r.dir, r.env, INITIALIZE);
    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    const lines = result.stdout.trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] as string).result.serverInfo.name).toBe('ai-guard');
  });

  it('exits 2 outside a git repository, before speaking MCP', async () => {
    const outside = mkdtempSync(path.join(tmpdir(), 'ai-guard-mcp-norepo-'));
    const r = createTempRepo();
    const result = await runServer(outside, { ...r.env, GIT_CEILING_DIRECTORIES: tmpdir() }, INITIALIZE);
    expect(result.code).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Not a git repository');
  });
});
