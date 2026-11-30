import { describe, expect, it } from 'vitest';
import { escapeData, escapeProperty, toAnnotations } from '../../src/cli/github-annotations.js';
import type { Finding } from '../../src/core/index.js';

const finding = (extra: Partial<Finding> = {}): Finding => ({
  rule: 'secrets/github-token',
  severity: 'error',
  message: 'GitHub token detected (ghp_****)',
  ...extra,
});

describe('toAnnotations', () => {
  it('writes an error with its file, line and rule', () => {
    expect(toAnnotations([finding({ file: 'src/a.ts', line: 3 })])).toEqual([
      '::error file=src/a.ts,line=3,title=secrets/github-token::GitHub token detected (ghp_****)',
    ]);
  });

  it('leaves out the file and the line for a finding that has no file', () => {
    expect(toAnnotations([finding({ rule: 'limits/max-files', message: '16 files changed, max 15' })])).toEqual([
      '::error title=limits/max-files::16 files changed, max 15',
    ]);
  });

  it('leaves out the line when there is a file but no line', () => {
    expect(toAnnotations([finding({ file: 'go.mod', rule: 'paths/protected', message: 'modified (protected: go.mod)' })])).toEqual([
      '::error file=go.mod,title=paths/protected::modified (protected: go.mod)',
    ]);
  });

  it('writes a warning for a finding of severity warning', () => {
    const [line] = toAnnotations([finding({ severity: 'warning', rule: 'checks/skipped', message: 'checks not run' })]);
    expect(line).toBe('::warning title=checks/skipped::checks not run');
  });

  it('writes one annotation per finding, in order, and nothing for no findings', () => {
    const lines = toAnnotations([finding({ file: 'b.ts', line: 1 }), finding({ file: 'a.ts', line: 2 })]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('file=b.ts');
    expect(lines[1]).toContain('file=a.ts');
    expect(toAnnotations([])).toEqual([]);
  });

  it('cannot be made to start another command by a file name', () => {
    const name = 'a,title=x::b\n::set-output name=ok::true.ts';
    const lines = toAnnotations([finding({ file: name, line: 1 })]);
    expect(lines).toHaveLength(1);
    const [line] = lines as [string];
    expect(line).not.toContain('\n');
    expect(line).toContain('file=a%2Ctitle=x%3A%3Ab%0A%3A%3Aset-output name=ok%3A%3Atrue.ts,line=1');
    // Whatever the log does with the output, no line of it starts with another command.
    expect(lines.join('\n').split('\n').filter((l) => l.startsWith('::set-output'))).toEqual([]);
  });

  it('cannot be made to start another command by the message', () => {
    const [line] = toAnnotations([finding({ message: 'boom\n::add-mask::secret\r\n::error::fake' })]) as [string];
    expect(line).not.toMatch(/[\r\n]/);
    expect(line.endsWith('::boom%0A::add-mask::secret%0D%0A::error::fake')).toBe(true);
    expect(line.split('\n').filter((l) => l.startsWith('::add-mask'))).toEqual([]);
  });

  it('writes a message of several lines on one line, as the output of a check has', () => {
    const [line] = toAnnotations([finding({ rule: 'checks/failed', message: 'go vet ./pkg failed (exit 1)\nvet: unreachable code\nsecond' })]) as [string];
    expect(line).toBe('::error title=checks/failed::go vet ./pkg failed (exit 1)%0Avet: unreachable code%0Asecond');
  });

  it('escapes a percent sign first, so a message cannot write an escape of its own', () => {
    const [line] = toAnnotations([finding({ message: '100% done %0A not a break' })]) as [string];
    expect(line.endsWith('::100%25 done %250A not a break')).toBe(true);
  });

  it('writes the remaining control characters as text', () => {
    const [line] = toAnnotations([finding({ message: 'red \u001b[31mtext\u001b[0m' })]) as [string];
    expect(line).not.toContain('\u001b');
    expect(line).toContain('\\x1b[31m');
  });
});

describe('escapeData and escapeProperty', () => {
  it('escape percent, carriage return and line feed in data, and leave : and , alone', () => {
    expect(escapeData('a%b\rc\nd:e,f')).toBe('a%25b%0Dc%0Ad:e,f');
  });

  it('escape colon and comma in a property as well', () => {
    expect(escapeProperty('a:b,c%d\ne')).toBe('a%3Ab%2Cc%25d%0Ae');
  });

  it('leave plain text as it is', () => {
    expect(escapeData('src/app.ts line 3')).toBe('src/app.ts line 3');
    expect(escapeProperty('src/app.ts')).toBe('src/app.ts');
  });
});
