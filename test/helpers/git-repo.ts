import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** Git without the user's own configuration, so the tests do not depend on the machine. */
export const ISOLATED_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
};
delete ISOLATED_ENV['GIT_DIR'];
delete ISOLATED_ENV['GIT_WORK_TREE'];
delete ISOLATED_ENV['GIT_INDEX_FILE'];
delete ISOLATED_ENV['AI_GUARD_APPROVED'];

export type TempRepo = {
  /** Real path of the repository (symlinks resolved, as git reports it). */
  dir: string;
  env: NodeJS.ProcessEnv;
  write(relativePath: string, content: string | Buffer): void;
  git(...args: string[]): string;
  /** Stages everything and commits it. */
  commit(message: string): void;
};

const created: string[] = [];

/** Creates a throwaway git repository. Call `removeTempRepos` (e.g. in `afterEach`) to delete them. */
export function createTempRepo(): TempRepo {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'ai-guard-test-')));
  created.push(dir);

  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: dir, env: ISOLATED_ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

  git('init', '-q');
  git('symbolic-ref', 'HEAD', 'refs/heads/main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  git('config', 'commit.gpgsign', 'false');

  return {
    dir,
    env: ISOLATED_ENV,
    write(relativePath, content) {
      const target = path.join(dir, relativePath);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, content);
    },
    git,
    commit(message) {
      git('add', '-A');
      git('commit', '-q', '-m', message);
    },
  };
}

export function removeTempRepos(): void {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
}
