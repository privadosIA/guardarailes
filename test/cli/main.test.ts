import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { main } from '../../src/cli/main.js';

const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

async function run(args: string[], stdin = ''): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const code = await main(args, {
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    readStdin: async () => stdin,
  });
  return { code, stdout, stderr };
}

describe('main', () => {
  it('prints the package version with --version', async () => {
    const { code, stdout } = await run(['--version']);
    expect(code).toBe(0);
    expect(stdout).toBe(`${pkg.version}\n`);
  });

  it('prints help and exits 0 with --help', async () => {
    const { code, stdout } = await run(['--help']);
    expect(code).toBe(0);
    expect(stdout).toContain('Usage:');
    expect(stdout).toContain('ai-guard check');
  });

  it('prints help and exits 2 without arguments', async () => {
    const { code, stdout } = await run([]);
    expect(code).toBe(2);
    expect(stdout).toContain('Usage:');
  });

  it('exits 2 for an unknown option', async () => {
    const { code, stderr } = await run(['--nope']);
    expect(code).toBe(2);
    expect(stderr).toContain('--nope');
  });

  it('prints the help of check and exits 0', async () => {
    const { code, stdout } = await run(['check', '--help']);
    expect(code).toBe(0);
    expect(stdout).toContain('--staged');
    expect(stdout).toContain('--base');
  });

  it('exits 2 for an unknown option of check', async () => {
    expect((await run(['check', '--nope'])).code).toBe(2);
  });

  it('exits 2 when --base has no value', async () => {
    const { code } = await run(['check', '--base', '--output=/tmp/x']);
    expect(code).toBe(2);
  });

  it('exits 2 for an invalid format', async () => {
    const { code, stderr } = await run(['check', '--format', 'xml']);
    expect(code).toBe(2);
    expect(stderr).toContain('--format');
  });

  it('lists init and hook in the help', async () => {
    const { stdout } = await run(['--help']);
    expect(stdout).toContain('ai-guard init');
    expect(stdout).toContain('ai-guard hook claude');
  });

  it('prints the help of init and exits 0', async () => {
    const { code, stdout } = await run(['init', '--help']);
    expect(code).toBe(0);
    expect(stdout).toContain('--dry-run');
    expect(stdout).toContain('--settings');
  });

  it('exits 2 for an unknown option of init', async () => {
    expect((await run(['init', '--nope'])).code).toBe(2);
  });

  it('exits 2 for a hook target that does not exist', async () => {
    const { code, stderr } = await run(['hook', 'cursor']);
    expect(code).toBe(2);
    expect(stderr).toContain('hook claude');
    expect((await run(['hook'])).code).toBe(2);
  });

  it('reads the event of hook claude from stdin and exits 1 if it is not JSON', async () => {
    const { code, stderr } = await run(['hook', 'claude'], 'nonsense');
    expect(code).toBe(1);
    expect(stderr).toContain('not a JSON object');
  });

  it('says nothing and exits 0 for an event it has no opinion on', async () => {
    const event = JSON.stringify({ hook_event_name: 'Stop' });
    expect(await run(['hook', 'claude'], event)).toEqual({ code: 0, stdout: '', stderr: '' });
  });

  it('accepts --approval-labels, also with an empty value as GitLab gives it without labels', async () => {
    // Outside a repository both end in exit 2, but the options themselves must be accepted.
    const labelled = await run(['check', '--approval-labels', 'bug,guard-approved', '--base', 'main']);
    expect(labelled.stderr).not.toContain('Unknown option');
    const empty = await run(['check', '--approval-labels', '']);
    expect(empty.stderr).not.toContain('Unknown option');
    expect(empty.stderr).not.toContain('argument missing');
  });

  it('lists the approval label option in the help of check', async () => {
    expect((await run(['check', '--help'])).stdout).toContain('--approval-labels');
  });

  it('prints the usage of mcp with --help and exits 2 for other arguments', async () => {
    const help = await run(['mcp', '--help']);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('ai-guard mcp');
    expect((await run(['mcp', '--nope'])).code).toBe(2);
  });

  it('lists mcp in the help', async () => {
    expect((await run(['--help'])).stdout).toContain('ai-guard mcp');
  });

  it('accepts --approval-labels-json and lists it in the help of check', async () => {
    const accepted = await run(['check', '--approval-labels-json', '["bug"]', '--help']);
    expect(accepted.code).toBe(0);
    expect(accepted.stderr).toBe('');
    expect((await run(['check', '--help'])).stdout).toContain('--approval-labels-json');
  });

  it('accepts an empty --approval-labels-json, as a variable that was not defined arrives', async () => {
    const result = await run(['check', '--approval-labels-json', '', '--help']);
    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
  });

  it('accepts --format github and exits 2 for an unknown format', async () => {
    const ok = await run(['check', '--format', 'github', '--help']);
    expect(ok.code).toBe(0);
    expect(ok.stdout).toContain('github');
    const bad = await run(['check', '--format', 'xml']);
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain('"github"');
  });
});
