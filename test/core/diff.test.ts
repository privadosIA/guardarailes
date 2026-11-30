import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseDiff, unquoteGitPath, type ChangedFile } from '../../src/core/index.js';

function fixture(name: string): string {
  return readFileSync(new URL(`../fixtures/diffs/${name}`, import.meta.url), 'utf8');
}

function only(files: ChangedFile[]): ChangedFile {
  expect(files).toHaveLength(1);
  return files[0] as ChangedFile;
}

describe('parseDiff: files and statuses', () => {
  it('reads a modified file', () => {
    const file = only(parseDiff(fixture('modified.diff')));
    expect(file.status).toBe('modified');
    expect(file.oldPath).toBe('src/app.ts');
    expect(file.newPath).toBe('src/app.ts');
    expect(file.path).toBe('src/app.ts');
    expect(file.binary).toBe(false);
  });

  it('reads a new file and a deleted file from the same diff', () => {
    const [added, deleted, ...rest] = parseDiff(fixture('added-deleted.diff'));
    expect(rest).toHaveLength(0);
    expect(added).toMatchObject({ status: 'added', oldPath: null, newPath: 'new.txt', path: 'new.txt' });
    expect(deleted).toMatchObject({ status: 'deleted', oldPath: 'old.txt', newPath: null, path: 'old.txt' });
  });

  it('reads a pure rename without hunks', () => {
    const file = only(parseDiff(fixture('rename.diff')));
    expect(file).toMatchObject({
      status: 'renamed',
      oldPath: 'go.mod',
      newPath: 'tmp/go.mod',
      path: 'tmp/go.mod',
      additions: 0,
      deletions: 0,
    });
  });

  it('reads a rename that also changes content', () => {
    const diff = [
      'diff --git a/a.txt b/b.txt',
      'similarity index 80%',
      'rename from a.txt',
      'rename to b.txt',
      'index 1..2 100644',
      '--- a/a.txt',
      '+++ b/b.txt',
      '@@ -1 +1 @@',
      '-x',
      '+y',
    ].join('\n');
    expect(only(parseDiff(diff))).toMatchObject({
      status: 'renamed',
      oldPath: 'a.txt',
      newPath: 'b.txt',
      additions: 1,
      deletions: 1,
    });
  });

  it('reads an empty new file, which has no --- or +++ lines', () => {
    const diff = ['diff --git a/empty.txt b/empty.txt', 'new file mode 100644', 'index 0000000..e69de29'].join('\n');
    expect(only(parseDiff(diff))).toMatchObject({ status: 'added', oldPath: null, newPath: 'empty.txt' });
  });

  it('reads a mode-only change as modified', () => {
    const diff = ['diff --git a/run.sh b/run.sh', 'old mode 100644', 'new mode 100755'].join('\n');
    expect(only(parseDiff(diff))).toMatchObject({ status: 'modified', path: 'run.sh', additions: 0 });
  });

  it('keeps a path with spaces that git does not quote', () => {
    const diff = ['diff --git a/my notes.txt b/my notes.txt', 'old mode 100644', 'new mode 100755'].join('\n');
    expect(only(parseDiff(diff)).path).toBe('my notes.txt');
  });

  it('returns every file of a multi-file diff, in order', () => {
    const text = fixture('modified.diff') + fixture('rename.diff') + fixture('binary.diff');
    expect(parseDiff(text).map((file) => file.path)).toEqual(['src/app.ts', 'tmp/go.mod', 'logo.png']);
  });

  it('returns an empty list for an empty diff', () => {
    expect(parseDiff('')).toEqual([]);
  });
});

describe('parseDiff: added lines', () => {
  it('numbers added lines and counts additions and deletions', () => {
    const file = only(parseDiff(fixture('modified.diff')));
    expect(file.additions).toBe(3);
    expect(file.deletions).toBe(2);
    expect(file.addedLines).toEqual([
      { line: 10, text: 'changed A' },
      { line: 11, text: 'changed B' },
      { line: 12, text: 'changed C' },
    ]);
  });

  it('numbers lines across several hunks', () => {
    const diff = [
      'diff --git a/f b/f',
      '--- a/f',
      '+++ b/f',
      '@@ -3,0 +4,2 @@',
      '+one',
      '+two',
      '@@ -20 +22 @@ section',
      '-old',
      '+new',
    ].join('\n');
    expect(only(parseDiff(diff)).addedLines).toEqual([
      { line: 4, text: 'one' },
      { line: 5, text: 'two' },
      { line: 22, text: 'new' },
    ]);
  });

  it('treats an omitted hunk size as 1', () => {
    expect(only(parseDiff(fixture('added-deleted.diff').split('diff --git a/old.txt')[0] as string))).toMatchObject({
      additions: 1,
      addedLines: [{ line: 1, text: 'new' }],
    });
  });

  it('keeps an added line that looks like a header', () => {
    const diff = [
      'diff --git a/f b/f',
      '--- a/f',
      '+++ b/f',
      '@@ -0,0 +1,2 @@',
      '+++ not a header',
      '+++ b/.ai-guard.yml',
    ].join('\n');
    const file = only(parseDiff(diff));
    expect(file.path).toBe('f');
    expect(file.addedLines).toEqual([
      { line: 1, text: '++ not a header' },
      { line: 2, text: '++ b/.ai-guard.yml' },
    ]);
  });

  it('cannot be tricked into a new file by an added line that imitates a diff header', () => {
    const diff = [
      'diff --git a/f b/f',
      '--- a/f',
      '+++ b/f',
      '@@ -0,0 +1,3 @@',
      '+diff --git a/go.mod b/go.mod',
      '+--- a/go.mod',
      '++++ b/go.mod',
    ].join('\n');
    const files = parseDiff(diff);
    expect(files.map((file) => file.path)).toEqual(['f']);
    expect(only(files).additions).toBe(3);
  });

  it('does not count the no-newline marker', () => {
    const file = only(parseDiff(fixture('no-newline.diff')));
    expect(file.additions).toBe(1);
    expect(file.deletions).toBe(1);
    expect(file.addedLines).toEqual([{ line: 1, text: 'no newline changed' }]);
  });

  it('keeps the file that follows a hunk', () => {
    const text = fixture('no-newline.diff') + fixture('modified.diff');
    expect(parseDiff(text).map((file) => file.path)).toEqual(['nonl.txt', 'src/app.ts']);
  });

  it('keeps carriage returns that belong to the content of a line', () => {
    const diff = ['diff --git a/f b/f', '--- a/f', '+++ b/f', '@@ -0,0 +1 @@', '+windows\r'].join('\n');
    expect(only(parseDiff(diff)).addedLines).toEqual([{ line: 1, text: 'windows\r' }]);
  });
});

describe('parseDiff: quoted paths', () => {
  it('decodes a path with a space and an accent', () => {
    const file = only(parseDiff(fixture('quoted-path.diff')));
    expect(file.status).toBe('added');
    expect(file.newPath).toBe('docs/guía de uso.md');
    expect(file.path).toBe('docs/guía de uso.md');
  });

  it('decodes the path of a quoted rename', () => {
    const diff = [
      'diff --git "a/caf\\303\\251.txt" "b/t\\303\\251.txt"',
      'similarity index 100%',
      'rename from "caf\\303\\251.txt"',
      'rename to "t\\303\\251.txt"',
    ].join('\n');
    expect(only(parseDiff(diff))).toMatchObject({ oldPath: 'café.txt', newPath: 'té.txt', status: 'renamed' });
  });

  it('decodes a quoted path in the diff --git line when there are no --- or +++ lines', () => {
    const diff = ['diff --git "a/x y/é.bin" "b/x y/é.bin"', 'new file mode 100644'].join('\n').replace(/é/g, '\\303\\251');
    expect(only(parseDiff(diff)).path).toBe('x y/é.bin');
  });
});

describe('parseDiff: binary files', () => {
  it('marks an added image as binary without lines', () => {
    const file = only(parseDiff(fixture('binary.diff')));
    expect(file).toMatchObject({
      path: 'logo.png',
      status: 'added',
      oldPath: null,
      binary: true,
      additions: 0,
      deletions: 0,
      addedLines: [],
    });
  });

  it('marks a modified binary file', () => {
    const diff = ['diff --git a/a.bin b/a.bin', 'index 1..2 100644', 'Binary files a/a.bin and b/a.bin differ'].join('\n');
    expect(only(parseDiff(diff))).toMatchObject({ status: 'modified', binary: true });
  });

  it('marks a git binary patch', () => {
    const diff = ['diff --git a/a.bin b/a.bin', 'index 1..2 100644', 'GIT binary patch', 'literal 3', 'LcmZQz00'].join('\n');
    expect(only(parseDiff(diff)).binary).toBe(true);
  });
});

describe('parseDiff: unexpected input', () => {
  it('returns an empty list for text that is not a diff', () => {
    expect(parseDiff('hello world')).toEqual([]);
  });

  it('ignores text before the first file', () => {
    expect(parseDiff('warning: something\n' + fixture('modified.diff')).map((file) => file.path)).toEqual(['src/app.ts']);
  });

  it('does not throw on truncated or garbled diffs', () => {
    const samples = [
      'diff --git ',
      'diff --git a/x',
      'diff --git "a/x',
      'diff --git a/f b/f\n@@ -1 +1',
      'diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1,5 +1,5 @@\n+only one line',
      'diff --git a/f b/f\n@@ -9999999999999999999999,1 +1 @@\n+x',
      '\u0000\u0001\n\n\n',
    ];
    for (const sample of samples) {
      expect(() => parseDiff(sample)).not.toThrow();
    }
  });

  it('recovers when a hunk is shorter than its header says', () => {
    const diff = [
      'diff --git a/f b/f',
      '--- a/f',
      '+++ b/f',
      '@@ -1,5 +1,5 @@',
      '+only one line',
      'diff --git a/g b/g',
      'new file mode 100644',
    ].join('\n');
    expect(parseDiff(diff).map((file) => file.path)).toEqual(['f', 'g']);
  });
});

describe('unquoteGitPath', () => {
  it('returns an unquoted path unchanged', () => {
    expect(unquoteGitPath('src/app.ts')).toBe('src/app.ts');
  });

  it('decodes C escapes', () => {
    expect(unquoteGitPath('"a\\"b"')).toBe('a"b');
    expect(unquoteGitPath('"a\\\\b"')).toBe('a\\b');
    expect(unquoteGitPath('"a\\tb\\nc"')).toBe('a\tb\nc');
  });

  it('decodes octal escapes as UTF-8 bytes', () => {
    expect(unquoteGitPath('"gu\\303\\255a"')).toBe('guía');
    expect(unquoteGitPath('"\\342\\202\\254"')).toBe('€');
    expect(unquoteGitPath('"\\360\\237\\230\\200"')).toBe('😀');
  });

  it('keeps ASCII and plain non-ASCII characters between escapes', () => {
    expect(unquoteGitPath('"docs/gu\\303\\255a de uso.md"')).toBe('docs/guía de uso.md');
    expect(unquoteGitPath('"ñ\\303\\261"')).toBe('ññ');
  });

  it('keeps a backslash that does not start a known escape', () => {
    expect(unquoteGitPath('"a\\qb"')).toBe('a\\qb');
  });
});
