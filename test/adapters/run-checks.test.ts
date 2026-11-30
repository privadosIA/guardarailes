import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runChecks } from '../../src/adapters/run-checks.js';
import type { PlannedCheck } from '../../src/core/index.js';

const GITHUB_TOKEN = 'ghp_' + 'a'.repeat(36);

const cwd = realpathSync(mkdtempSync(path.join(tmpdir(), 'ai-guard-run-')));

/** A command that runs the given JavaScript with the node that runs the tests. */
function node(code: string, extra: Partial<PlannedCheck> = {}, ...args: string[]): PlannedCheck {
  return {
    command: `node -e ${code.slice(0, 20)}`,
    program: process.execPath,
    args: ['-e', code, ...args],
    failOnOutput: false,
    ...extra,
  };
}

const run = (plan: PlannedCheck[], timeoutSeconds = 20) => runChecks(plan, { cwd, timeoutSeconds });

describe('runChecks', () => {
  it('reports nothing for a command that succeeds without output', async () => {
    expect(await run([node('process.exit(0)')])).toEqual([]);
  });

  it('reports nothing for an empty plan', async () => {
    expect(await run([])).toEqual([]);
  });

  it('reports a command that exits with a code other than 0', async () => {
    const [finding, ...rest] = await run([node('process.exit(3)', { command: 'go vet ./pkg' })]);
    expect(rest).toHaveLength(0);
    expect(finding).toEqual({ rule: 'checks/failed', severity: 'error', message: 'go vet ./pkg failed (exit 3)' });
  });

  it('includes what the command wrote, stdout and stderr, in the message', async () => {
    const [finding] = await run([
      node('console.log("on stdout"); console.error("on stderr"); process.exit(1)', { command: 'tool' }),
    ]);
    expect(finding?.message).toBe('tool failed (exit 1)\non stdout\non stderr');
  });

  it('reports output of a command with failOnOutput, with its file', async () => {
    const check = node('console.log("a.go")', { command: 'gofmt -l a.go', failOnOutput: true, file: 'a.go' });
    expect(await run([check])).toEqual([
      { rule: 'checks/failed', severity: 'error', file: 'a.go', message: 'gofmt -l a.go produced output\na.go' },
    ]);
  });

  it('does not report output when failOnOutput is not set', async () => {
    expect(await run([node('console.log("hello")')])).toEqual([]);
  });

  it('does not report an empty or whitespace-only output with failOnOutput', async () => {
    expect(await run([node('process.stdout.write(" \\n ")', { failOnOutput: true })])).toEqual([]);
  });

  it('stops a command that takes longer than the timeout', async () => {
    const started = Date.now();
    const [finding] = await runChecks([node('setTimeout(() => {}, 30000)', { command: 'slow' })], { cwd, timeoutSeconds: 0.4 });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(finding).toMatchObject({ rule: 'checks/failed', severity: 'error' });
    expect(finding?.message).toContain('slow timed out after 0.4s');
  });

  it('reports a program that is not installed', async () => {
    const missing: PlannedCheck = { command: 'nope-tool x', program: 'ai-guard-no-such-program', args: ['x'], failOnOutput: false };
    const [finding] = await run([missing]);
    expect(finding?.message).toBe('nope-tool x not found');
  });

  it('keeps running the rest after a failure, in order', async () => {
    const findings = await run([
      node('process.exit(1)', { command: 'first' }),
      node('process.exit(0)', { command: 'second' }),
      node('process.exit(2)', { command: 'third' }),
      { command: 'fourth', program: 'ai-guard-no-such-program', args: [], failOnOutput: false },
    ]);
    expect(findings.map((f) => f.message.split('\n')[0])).toEqual([
      'first failed (exit 1)',
      'third failed (exit 2)',
      'fourth not found',
    ]);
  });

  it('keeps only the last 4000 characters of a long output', async () => {
    const [finding] = await run([node('process.stdout.write("x".repeat(46000) + "THE END"); process.exit(1)', { command: 'big' })]);
    const output = (finding?.message ?? '').split('\n').slice(1).join('\n');
    expect(output).toHaveLength(4000);
    expect(output.endsWith('THE END')).toBe(true);
  });

  it('masks a token that the tool prints', async () => {
    const [finding] = await run([node(`console.log("using token ${GITHUB_TOKEN}"); process.exit(1)`, { command: 'tool' })]);
    expect(finding?.message).toContain('ghp_****');
    expect(finding?.message).not.toContain(GITHUB_TOKEN);
  });

  it('masks a token that straddles the point where the output is cut', async () => {
    // 4032 characters in all: keeping the last 4000 would cut the token (which starts at 11) in half.
    const code = `process.stdout.write("y".repeat(10) + " ${GITHUB_TOKEN} " + "z".repeat(3980)); process.exit(1)`;
    const [finding] = await run([node(code, { command: 'tool' })]);
    const output = (finding?.message ?? '').split('\n').slice(1).join('\n');
    expect(output.length).toBeLessThanOrEqual(4000);
    // Masking after the cut would leave the second half of the token (19 characters) visible.
    expect(output).not.toMatch(/a{10}/);
    expect(output).toContain('ghp_****');
  });

  it('runs the program from the given folder', async () => {
    const check = node(`if (process.cwd() !== ${JSON.stringify(cwd)}) process.exit(7)`);
    expect(await run([check])).toEqual([]);
  });

  it('passes every argument as it is, with no shell involved', async () => {
    const dangerous = 'x; echo hacked $(id) | tee /tmp/ai-guard-hacked && `id` > y';
    const check = node(`if (process.argv[1] !== ${JSON.stringify(dangerous)}) process.exit(9)`, {}, dangerous);
    expect(await run([check])).toEqual([]);
  });

  it('reports a command that is stopped by a signal', async () => {
    const [finding] = await run([node('process.kill(process.pid, "SIGKILL")', { command: 'killed' })]);
    expect(finding?.message).toContain('killed was stopped by SIGKILL');
  });
});
