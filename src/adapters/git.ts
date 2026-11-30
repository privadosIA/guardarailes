import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import path from 'node:path';

const MAX_BUFFER = 64 * 1024 * 1024;

/** The empty tree: what `HEAD` is compared against in a repository that has no commits yet. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/**
 * Flags for every git call. `core.quotePath=false`: non-ASCII paths are printed as they are instead
 * of as octal escapes.
 */
const GLOBAL_FLAGS = ['-c', 'core.quotePath=false'];

/**
 * The diff format ai-guard understands. Prefixes are explicit because the user's configuration
 * (`diff.noprefix`, `diff.mnemonicPrefix`) would otherwise change them; `--no-ext-diff` and
 * `--no-textconv` keep configured programs out of it.
 */
const DIFF_OPTIONS = [
  'diff',
  '--no-color',
  '--no-ext-diff',
  '--no-textconv',
  '--src-prefix=a/',
  '--dst-prefix=b/',
  '-U0',
  '-M',
];

const UNTRACKED_BATCH = 16;

export class GitError extends Error {
  override name = 'GitError';
}

export type DiffSource =
  | { kind: 'worktree' }
  | { kind: 'staged' }
  | { kind: 'base'; ref: string };

export type Git = {
  /** The root of the repository that contains `cwd`. Throws `GitError` outside a repository. */
  toplevel(cwd: string): Promise<string>;
  /** Whether `ref` names a commit. A ref that starts with `-` is never passed to git. */
  verifyRef(root: string, ref: string): Promise<boolean>;
  /** Text of the diff for `source`, optionally limited to `file` (relative to `root`). */
  diff(root: string, source: DiffSource, file?: string): Promise<string>;
};

/** What the MCP server needs to apply a patch. */
export type GitPatch = {
  /** `git apply --check` (writes nothing) or `git apply`, with the patch on stdin. */
  applyPatch(root: string, patch: string, mode: 'check' | 'apply'): Promise<{ ok: true } | { ok: false; error: string }>;
};

type Result = { stdout: string; stderr: string; exitCode: number };

/** `execFile`, never a shell. Resolves with the exit code of git; rejects if git could not run. */
function exec(args: string[], cwd: string, env: NodeJS.ProcessEnv, input?: string): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = execFile('git', [...GLOBAL_FLAGS, ...args], { cwd, env, maxBuffer: MAX_BUFFER, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error === null) {
        resolve({ stdout, stderr, exitCode: 0 });
        return;
      }
      const code: unknown = (error as { code?: unknown }).code;
      if (typeof code === 'number') {
        resolve({ stdout, stderr, exitCode: code });
      } else if (code === 'ENOENT') {
        reject(new GitError('git is not installed or not in the PATH'));
      } else {
        reject(new GitError(`git could not be run: ${error.message}`));
      }
    });
    if (input !== undefined) {
      // If git stops reading early (a patch it rejects at once) writing the rest fails: that is not an error here.
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(input);
    }
  });
}

function fail(what: string, result: Result): GitError {
  return new GitError(`${what} failed: ${result.stderr.trim() || `exit code ${result.exitCode}`}`);
}

export function createGit(env: NodeJS.ProcessEnv = process.env): Git & GitPatch {
  const run = (args: string[], cwd: string, input?: string): Promise<Result> => exec(args, cwd, env, input);

  async function head(root: string): Promise<string> {
    const result = await run(['rev-parse', '--verify', '--quiet', 'HEAD'], root);
    if (result.exitCode === 0) return 'HEAD';
    if (result.exitCode === 1) return EMPTY_TREE; // quiet failure: no commits yet
    throw fail('git rev-parse HEAD', result);
  }

  async function trackedDiff(root: string, args: string[], file: string | undefined): Promise<string> {
    const result = await run([...DIFF_OPTIONS, ...args, ...(file === undefined ? [] : ['--', file])], root);
    if (result.exitCode !== 0) throw fail('git diff', result);
    return result.stdout;
  }

  /** New files that git does not track yet and does not ignore, each shown as an added file. */
  async function untrackedDiff(root: string, file: string | undefined): Promise<string> {
    const listed = await run(['ls-files', '--others', '--exclude-standard', '-z', ...(file === undefined ? [] : ['--', file])], root);
    if (listed.exitCode !== 0) throw fail('git ls-files', listed);
    const paths = listed.stdout.split('\0').filter((entry) => entry !== '');

    const parts: string[] = [];
    for (let start = 0; start < paths.length; start += UNTRACKED_BATCH) {
      const batch = paths.slice(start, start + UNTRACKED_BATCH);
      const results = await Promise.all(batch.map((entry) => run([...DIFF_OPTIONS, '--no-index', '--', '/dev/null', entry], root)));
      for (const result of results) {
        // With --no-index, exit code 1 only means "the files differ".
        if (result.exitCode > 1) throw fail('git diff --no-index', result);
        parts.push(result.stdout);
      }
    }
    return parts.join('');
  }

  return {
    async applyPatch(root, patch, mode) {
      const result = await run(mode === 'check' ? ['apply', '--check'] : ['apply'], root, patch);
      if (result.exitCode === 0) return { ok: true };
      return { ok: false, error: result.stderr.trim() || `git apply exited with code ${result.exitCode}` };
    },

    async toplevel(cwd) {
      const result = await run(['rev-parse', '--show-toplevel'], cwd);
      if (result.exitCode !== 0) throw new GitError('Not a git repository');
      return result.stdout.trim();
    },

    async verifyRef(root, ref) {
      if (ref === '' || ref.startsWith('-')) return false;
      const result = await run(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], root);
      return result.exitCode === 0;
    },

    async diff(root, source, file) {
      switch (source.kind) {
        case 'worktree':
          return (await trackedDiff(root, [await head(root)], file)) + (await untrackedDiff(root, file));
        case 'staged':
          return trackedDiff(root, ['--cached', await head(root)], file);
        case 'base':
          if (source.ref.startsWith('-')) throw new GitError(`Invalid base ref "${source.ref}"`);
          return trackedDiff(root, [`${source.ref}...HEAD`], file);
      }
    },
  };
}

/**
 * Turns `file` (relative to the repository root, or absolute inside it) into a path relative to
 * `root` with `/` separators, or undefined if it is outside the repository. Symlinks are resolved,
 * since git reports the real path of the root (on macOS `/var` is really `/private/var`).
 */
export async function toRepoPath(root: string, file: string): Promise<string | undefined> {
  let relative: string;
  if (path.isAbsolute(file)) {
    relative = path.relative(await realpath(root), await realpathAllowingMissing(file));
  } else {
    relative = path.normalize(file);
  }
  const normalized = relative.split(path.sep).join('/');
  if (normalized === '' || normalized === '.' || normalized === '..' || normalized.startsWith('../') || path.isAbsolute(normalized)) {
    return undefined;
  }
  return normalized;
}

/** `realpath` that also works for a file that no longer exists (a deleted file). */
async function realpathAllowingMissing(file: string): Promise<string> {
  try {
    return await realpath(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return path.join(await realpathAllowingMissing(path.dirname(file)), path.basename(file));
  }
}
