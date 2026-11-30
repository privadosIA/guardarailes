import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { main } from '../../src/cli/main.js';

const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

async function run(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const code = await main(args, {
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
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
});
