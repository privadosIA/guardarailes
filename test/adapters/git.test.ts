import { symlinkSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createGit, GitError, toRepoPath } from '../../src/adapters/git.js';
import { parseDiff } from '../../src/core/index.js';
import { createTempRepo, removeTempRepos, type TempRepo } from '../helpers/git-repo.js';

afterEach(removeTempRepos);

function repoWithCommit(): TempRepo {
  const repo = createTempRepo();
  repo.write('src/a.ts', 'one\ntwo\nthree\n');
  repo.write('go.mod', 'module x\n');
  repo.commit('base');
  return repo;
}

const paths = (text: string): string[] => parseDiff(text).map((file) => file.path);

describe('toplevel', () => {
  it('finds the root from a subfolder', async () => {
    const repo = repoWithCommit();
    const git = createGit(repo.env);
    expect(await git.toplevel(path.join(repo.dir, 'src'))).toBe(repo.dir);
  });

  it('fails outside a repository', async () => {
    const outside = createTempRepo();
    outside.git('init', '-q'); // keep the helper happy, then ask from its parent
    const git = createGit({ ...outside.env, GIT_CEILING_DIRECTORIES: path.dirname(outside.dir) });
    await expect(git.toplevel(path.dirname(outside.dir))).rejects.toThrow(GitError);
    await expect(git.toplevel(path.dirname(outside.dir))).rejects.toThrow('Not a git repository');
  });
});

describe('verifyRef', () => {
  it('accepts a branch and a commit', async () => {
    const repo = repoWithCommit();
    const git = createGit(repo.env);
    expect(await git.verifyRef(repo.dir, 'main')).toBe(true);
    expect(await git.verifyRef(repo.dir, repo.git('rev-parse', 'HEAD').trim())).toBe(true);
  });

  it('rejects an unknown ref', async () => {
    const repo = repoWithCommit();
    expect(await createGit(repo.env).verifyRef(repo.dir, 'nope')).toBe(false);
  });

  it('rejects a ref that starts with a dash without asking git', async () => {
    const repo = repoWithCommit();
    expect(await createGit(repo.env).verifyRef(repo.dir, '--output=/tmp/x')).toBe(false);
    expect(await createGit(repo.env).verifyRef(repo.dir, '')).toBe(false);
  });
});

describe('diff: working tree', () => {
  it('shows tracked changes against HEAD, staged or not', async () => {
    const repo = repoWithCommit();
    repo.write('src/a.ts', 'one\nTWO\nthree\n');
    repo.write('go.mod', 'module y\n');
    repo.git('add', 'go.mod');
    expect(paths(await createGit(repo.env).diff(repo.dir, { kind: 'worktree' }))).toEqual(['go.mod', 'src/a.ts']);
  });

  it('shows an untracked file as an added file with its lines', async () => {
    const repo = repoWithCommit();
    repo.write('src/new.ts', 'const a = 1;\nconst b = 2;\n');
    const [file, ...rest] = parseDiff(await createGit(repo.env).diff(repo.dir, { kind: 'worktree' }));
    expect(rest).toHaveLength(0);
    expect(file).toMatchObject({ path: 'src/new.ts', status: 'added', oldPath: null, additions: 2 });
    expect(file?.addedLines.map((line) => line.text)).toEqual(['const a = 1;', 'const b = 2;']);
  });

  it('does not show files that .gitignore ignores', async () => {
    const repo = repoWithCommit();
    repo.write('.gitignore', 'build/\n');
    repo.commit('ignore');
    repo.write('build/out.js', 'x\n');
    expect(await createGit(repo.env).diff(repo.dir, { kind: 'worktree' })).toBe('');
  });

  it('shows an untracked binary file as binary', async () => {
    const repo = repoWithCommit();
    repo.write('logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1]));
    const [file] = parseDiff(await createGit(repo.env).diff(repo.dir, { kind: 'worktree' }));
    expect(file).toMatchObject({ path: 'logo.png', status: 'added', binary: true, additions: 0 });
  });

  it('reads untracked files whose names have spaces, accents, dashes and shell characters', async () => {
    const repo = repoWithCommit();
    const names = ['docs/guía de uso.md', '-dash.txt', 'x;rm -rf ~.go', "it's.txt", '$(id).txt'];
    for (const name of names) repo.write(name, 'hi\n');
    expect(paths(await createGit(repo.env).diff(repo.dir, { kind: 'worktree' })).sort()).toEqual([...names].sort());
  });

  it('works in a repository without commits, treating everything as added', async () => {
    const repo = createTempRepo();
    repo.write('a.txt', 'a\n');
    repo.write('staged.txt', 'b\n');
    repo.git('add', 'staged.txt');
    const files = parseDiff(await createGit(repo.env).diff(repo.dir, { kind: 'worktree' }));
    expect(files.map((file) => [file.path, file.status])).toEqual([
      ['staged.txt', 'added'],
      ['a.txt', 'added'],
    ]);
  });

  it('detects a rename', async () => {
    const repo = repoWithCommit();
    repo.git('mv', 'go.mod', 'tmp-go.mod');
    const [file] = parseDiff(await createGit(repo.env).diff(repo.dir, { kind: 'worktree' }));
    expect(file).toMatchObject({ status: 'renamed', oldPath: 'go.mod', newPath: 'tmp-go.mod' });
  });

  it('still produces a:/b: paths when the user configured other prefixes', async () => {
    const repo = repoWithCommit();
    repo.git('config', 'diff.noprefix', 'true');
    repo.git('config', 'diff.mnemonicPrefix', 'true');
    repo.write('src/a.ts', 'one\nTWO\nthree\n');
    expect(paths(await createGit(repo.env).diff(repo.dir, { kind: 'worktree' }))).toEqual(['src/a.ts']);
  });

  it('does not run an external diff program or a textconv filter from the configuration', async () => {
    const repo = repoWithCommit();
    repo.git('config', 'diff.external', 'false');
    repo.write('.gitattributes', '*.ts diff=custom\n');
    repo.git('config', 'diff.custom.textconv', 'false');
    repo.commit('attrs');
    repo.write('src/a.ts', 'one\nTWO\nthree\n');
    const [file] = parseDiff(await createGit(repo.env).diff(repo.dir, { kind: 'worktree' }));
    expect(file?.addedLines).toEqual([{ line: 2, text: 'TWO' }]);
  });
});

describe('diff: staged and base', () => {
  it('shows only what is in the index with staged', async () => {
    const repo = repoWithCommit();
    repo.write('go.mod', 'module y\n');
    repo.git('add', 'go.mod');
    repo.write('src/a.ts', 'changed\n');
    repo.write('src/untracked.ts', 'x\n');
    expect(paths(await createGit(repo.env).diff(repo.dir, { kind: 'staged' }))).toEqual(['go.mod']);
  });

  it('shows the staged files of a repository without commits', async () => {
    const repo = createTempRepo();
    repo.write('a.txt', 'a\n');
    repo.git('add', 'a.txt');
    expect(paths(await createGit(repo.env).diff(repo.dir, { kind: 'staged' }))).toEqual(['a.txt']);
  });

  it('shows the commits of a branch since its merge base', async () => {
    const repo = repoWithCommit();
    repo.git('checkout', '-q', '-b', 'feature');
    repo.write('f1.ts', '1\n');
    repo.commit('one');
    repo.write('f2.ts', '2\n');
    repo.write('f3.ts', '3\n');
    repo.commit('two');
    repo.git('checkout', '-q', 'main');
    repo.write('later.ts', 'main moved on\n');
    repo.commit('main moves');
    repo.git('checkout', '-q', 'feature');
    expect(paths(await createGit(repo.env).diff(repo.dir, { kind: 'base', ref: 'main' }))).toEqual(['f1.ts', 'f2.ts', 'f3.ts']);
  });

  it('refuses a base that starts with a dash', async () => {
    const repo = repoWithCommit();
    await expect(createGit(repo.env).diff(repo.dir, { kind: 'base', ref: '--output=/tmp/x' })).rejects.toThrow(GitError);
  });
});

describe('diff: one file', () => {
  it('limits a tracked diff to the file', async () => {
    const repo = repoWithCommit();
    repo.write('src/a.ts', 'changed\n');
    repo.write('go.mod', 'module y\n');
    expect(paths(await createGit(repo.env).diff(repo.dir, { kind: 'worktree' }, 'src/a.ts'))).toEqual(['src/a.ts']);
  });

  it('limits the untracked files to the file', async () => {
    const repo = repoWithCommit();
    repo.write('one.ts', '1\n');
    repo.write('two.ts', '2\n');
    expect(paths(await createGit(repo.env).diff(repo.dir, { kind: 'worktree' }, 'two.ts'))).toEqual(['two.ts']);
  });

  it('treats the file as a literal path, not as pathspec magic', async () => {
    const repo = repoWithCommit();
    repo.write('src/a.ts', 'changed\n');
    expect(await createGit(repo.env).diff(repo.dir, { kind: 'worktree' }, ':(glob)**')).toBe('');
    expect(await createGit(repo.env).diff(repo.dir, { kind: 'worktree' }, '*')).toBe('');
  });
});

describe('toRepoPath', () => {
  it('keeps a relative path and normalizes it', async () => {
    const repo = repoWithCommit();
    expect(await toRepoPath(repo.dir, 'src/a.ts')).toBe('src/a.ts');
    expect(await toRepoPath(repo.dir, './src//a.ts')).toBe('src/a.ts');
  });

  it('converts an absolute path inside the repository', async () => {
    const repo = repoWithCommit();
    expect(await toRepoPath(repo.dir, path.join(repo.dir, 'src', 'a.ts'))).toBe('src/a.ts');
  });

  it('accepts the path of a file that was deleted', async () => {
    const repo = repoWithCommit();
    expect(await toRepoPath(repo.dir, path.join(repo.dir, 'src', 'gone', 'x.ts'))).toBe('src/gone/x.ts');
  });

  it('resolves symlinks in an absolute path', async () => {
    const repo = repoWithCommit();
    const other = createTempRepo();
    const link = path.join(other.dir, 'link');
    symlinkSync(repo.dir, link);
    expect(await toRepoPath(repo.dir, path.join(link, 'src', 'a.ts'))).toBe('src/a.ts');
  });

  it('rejects paths outside the repository', async () => {
    const repo = repoWithCommit();
    expect(await toRepoPath(repo.dir, '../other.ts')).toBeUndefined();
    expect(await toRepoPath(repo.dir, 'src/../../other.ts')).toBeUndefined();
    expect(await toRepoPath(repo.dir, '/etc/passwd')).toBeUndefined();
    expect(await toRepoPath(repo.dir, path.dirname(repo.dir))).toBeUndefined();
  });

  it('rejects the root itself', async () => {
    const repo = repoWithCommit();
    expect(await toRepoPath(repo.dir, '.')).toBeUndefined();
    expect(await toRepoPath(repo.dir, repo.dir)).toBeUndefined();
  });
});
