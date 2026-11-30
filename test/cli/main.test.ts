import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { main } from '../../src/cli/main.js';

const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

function run(args: string[]): { code: number; output: string } {
  let output = '';
  const code = main(args, (text) => {
    output += text;
  });
  return { code, output };
}

describe('main', () => {
  it('prints the package version with --version', () => {
    const { code, output } = run(['--version']);
    expect(code).toBe(0);
    expect(output).toBe(`${pkg.version}\n`);
  });

  it('prints help and exits 0 with --help', () => {
    const { code, output } = run(['--help']);
    expect(code).toBe(0);
    expect(output).toContain('Usage:');
  });
});
