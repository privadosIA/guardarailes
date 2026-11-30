import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseConfig, planChecks, type ChangedFile, type CheckMode, type Config } from '../../src/core/index.js';

function config(yaml: string): Config {
  const result = parseConfig(yaml);
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.config;
}

function file(path: string, extra: Partial<ChangedFile> = {}): ChangedFile {
  return {
    oldPath: path,
    newPath: path,
    path,
    status: 'modified',
    binary: false,
    additions: 1,
    deletions: 0,
    addedLines: [],
    ...extra,
  };
}

const GO = 'checks:\n  on_edit:\n    "*.go":\n      - gofmt -l {file}\n      - go vet ./{dir}\n';

const plan = (yaml: string, files: ChangedFile[], mode: CheckMode = 'edit') => planChecks(config(yaml), files, mode);
const programAndArgs = (yaml: string, files: ChangedFile[], mode: CheckMode = 'edit') =>
  plan(yaml, files, mode).map((check) => [check.program, ...check.args]);

describe('planChecks: checks per file type', () => {
  it('plans the commands of a Go file, in order', () => {
    expect(programAndArgs(GO, [file('internal/app/main.go')])).toEqual([
      ['gofmt', '-l', 'internal/app/main.go'],
      ['go', 'vet', './internal/app'],
    ]);
  });

  it('uses ./. for a file in the repository root', () => {
    expect(programAndArgs(GO, [file('main.go')])[1]).toEqual(['go', 'vet', './.']);
  });

  it('plans nothing for a deleted file', () => {
    expect(plan(GO, [file('old.go', { status: 'deleted', newPath: null })])).toEqual([]);
  });

  it('plans nothing for a binary file', () => {
    expect(plan(GO, [file('weird.go', { binary: true })])).toEqual([]);
  });

  it('plans nothing for a file that matches no pattern', () => {
    expect(plan(GO, [file('README.md')])).toEqual([]);
  });

  it('uses the new path of a renamed file', () => {
    const renamed = file('b.go', { status: 'renamed', oldPath: 'a.go' });
    expect(programAndArgs(GO, [renamed])[0]).toEqual(['gofmt', '-l', 'b.go']);
  });

  it('carries the file, the display text and fail_on_output', () => {
    const yaml = 'checks:\n  on_edit:\n    "*.go":\n      - run: gofmt -l {file}\n        fail_on_output: true\n      - go vet ./{dir}\n';
    expect(plan(yaml, [file('pkg/a.go')])).toEqual([
      { command: 'gofmt -l pkg/a.go', program: 'gofmt', args: ['-l', 'pkg/a.go'], failOnOutput: true, file: 'pkg/a.go' },
      { command: 'go vet ./pkg', program: 'go', args: ['vet', './pkg'], failOnOutput: false, file: 'pkg/a.go' },
    ]);
  });

  it('applies every pattern that matches a file, in the order of the configuration', () => {
    const yaml = 'checks:\n  on_edit:\n    "*.go":\n      - one {file}\n    "internal/**":\n      - two {file}\n';
    expect(programAndArgs(yaml, [file('internal/a.go')]).map((c) => c[0])).toEqual(['one', 'two']);
  });

  it('plans files in path order, whatever the order they come in', () => {
    const yaml = 'checks:\n  on_edit:\n    "*.go":\n      - gofmt -l {file}\n';
    const files = [file('z.go'), file('a.go'), file('M.go')];
    expect(programAndArgs(yaml, files).map((c) => c[2])).toEqual(['M.go', 'a.go', 'z.go']);
  });

  it('plans no on_edit command when the configuration has none', () => {
    expect(plan('', [file('a.go')])).toEqual([]);
  });
});

describe('planChecks: CI mode', () => {
  it('plans the file commands and then the CI commands', () => {
    const veritmo = readFileSync(new URL('../fixtures/veritmo.ai-guard.yml', import.meta.url), 'utf8');
    expect(programAndArgs(veritmo, [file('a.go')], 'ci')).toEqual([
      ['gofmt', '-l', 'a.go'],
      ['go', 'vet', './.'],
      ['go', 'vet', './...'],
      ['go', 'test', './internal/architecture'],
    ]);
  });

  it('plans the CI commands without a file', () => {
    const [check] = plan('checks:\n  ci:\n    - go test ./...\n', [], 'ci');
    expect(check).toEqual({ command: 'go test ./...', program: 'go', args: ['test', './...'], failOnOutput: false });
    expect(check).not.toHaveProperty('file');
  });

  it('does not plan the CI commands in edit mode', () => {
    expect(plan('checks:\n  ci:\n    - go test ./...\n', [file('a.go')], 'edit')).toEqual([]);
  });
});

describe('planChecks: safe arguments', () => {
  it('keeps a path with spaces as one argument', () => {
    expect(programAndArgs(GO, [file('docs/a b.go')])[0]).toEqual(['gofmt', '-l', 'docs/a b.go']);
  });

  it('cannot be tricked into a shell command by a file name', () => {
    expect(plan(GO, [file('x;rm -rf ~.go')])[0]).toMatchObject({ program: 'gofmt', args: ['-l', 'x;rm -rf ~.go'] });
  });

  it('keeps every shell metacharacter inside one argument', () => {
    for (const name of ['a$(id).go', 'a`id`.go', 'a|b.go', 'a&&b.go', 'a>b.go', 'a"b.go', "a'b.go", 'a\nb.go']) {
      expect(programAndArgs(GO, [file(name)])[0]).toEqual(['gofmt', '-l', name]);
    }
  });

  it('cannot be tricked into an option by a file name that starts with a dash', () => {
    expect(programAndArgs(GO, [file('--exec=evil.go')])[0]).toEqual(['gofmt', '-l', './--exec=evil.go']);
  });

  it('also protects a directory that starts with a dash', () => {
    expect(programAndArgs('checks:\n  on_edit:\n    "*.go":\n      - tool {dir}\n', [file('-x/a.go')])[0]).toEqual([
      'tool',
      './-x',
    ]);
  });

  it('does not add ./ when the marker is inside a longer argument', () => {
    const yaml = 'checks:\n  on_edit:\n    "*.go":\n      - tool --path={file}\n';
    expect(programAndArgs(yaml, [file('-x.go')])[0]).toEqual(['tool', '--path=-x.go']);
  });

  it('does not plan a command whose program is a marker', () => {
    expect(plan('checks:\n  on_edit:\n    "*.go":\n      - "{file} --check"\n', [file('evil.go')])).toEqual([]);
    expect(plan('checks:\n  on_edit:\n    "*.go":\n      - "{dir}/run"\n', [file('evil.go')])).toEqual([]);
  });

  it('does not plan a command with a marker in the program but keeps the others', () => {
    const yaml = 'checks:\n  on_edit:\n    "*.go":\n      - "{file}"\n      - gofmt -l {file}\n';
    expect(programAndArgs(yaml, [file('a.go')])).toEqual([['gofmt', '-l', 'a.go']]);
  });

  it('never lets the file choose the program, even when the name looks like a command', () => {
    const [check] = plan(GO, [file('rm.go')]);
    expect(check?.program).toBe('gofmt');
  });

  it('plans nothing for a path outside the repository', () => {
    expect(plan(GO, [file('../evil.go')])).toEqual([]);
    expect(plan(GO, [file('/etc/evil.go')])).toEqual([]);
  });

  it('splits the configured command on any whitespace', () => {
    const yaml = 'checks:\n  ci:\n    - "go   test\\t./..."\n';
    expect(programAndArgs(yaml, [], 'ci')).toEqual([['go', 'test', './...']]);
  });
});

describe('planChecks: no duplicates', () => {
  it('plans a command shared by two files of the same folder once', () => {
    const yaml = 'checks:\n  on_edit:\n    "*.go":\n      - go vet ./{dir}\n';
    const planned = plan(yaml, [file('pkg/a.go'), file('pkg/b.go')]);
    expect(planned.map((c) => c.command)).toEqual(['go vet ./pkg']);
  });

  it('keeps the first occurrence, with its file', () => {
    const yaml = 'checks:\n  on_edit:\n    "*.go":\n      - go vet ./{dir}\n';
    expect(plan(yaml, [file('pkg/b.go'), file('pkg/a.go')])[0]?.file).toBe('pkg/a.go');
  });

  it('plans a different directory separately', () => {
    const yaml = 'checks:\n  on_edit:\n    "*.go":\n      - go vet ./{dir}\n';
    expect(plan(yaml, [file('a/x.go'), file('b/x.go')])).toHaveLength(2);
  });

  it('does not repeat a CI command already planned for a file', () => {
    const yaml = 'checks:\n  on_edit:\n    "*.go":\n      - go vet ./...\n  ci:\n    - go vet ./...\n    - go test ./...\n';
    expect(programAndArgs(yaml, [file('a.go')], 'ci')).toEqual([
      ['go', 'vet', './...'],
      ['go', 'test', './...'],
    ]);
  });
});
