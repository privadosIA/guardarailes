import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProcessOutcome, RunProcess } from '../../src/adapters/run-checks.js';
import { parseNumstatPaths } from '../../src/adapters/git.js';
import { call, connect, contextFor } from '../helpers/mcp.js';
import { createTempRepo, removeTempRepos, type TempRepo } from '../helpers/git-repo.js';

afterEach(removeTempRepos);

const GITHUB_TOKEN = 'ghp_' + 'a'.repeat(36);

const CONFIG = ['protected: [go.mod]', 'never_read: [.env]', 'limits:', '  max_files: 15', ''].join('\n');

function repo(config = CONFIG): TempRepo {
  const r = createTempRepo();
  r.write('.ai-guard.yml', config);
  r.write('go.mod', 'module x\n');
  r.write('src/a.ts', 'one\ntwo\nthree\n');
  r.write('a.go', 'package main\n');
  r.commit('base');
  return r;
}

/** The patch that a change makes, written by git itself; the repository is left as it was. */
function capturePatch(r: TempRepo, mutate: () => void): string {
  mutate();
  r.git('add', '-A');
  const patch = r.git('diff', '--cached', '--no-color');
  r.git('reset', '-q', '--hard');
  r.git('clean', '-fdq');
  return patch;
}

/** Everything that tells whether the working tree changed. */
function snapshot(r: TempRepo): string {
  return [r.git('status', '--porcelain', '-uall'), r.git('diff'), r.git('diff', '--cached')].join('\n---\n');
}

function fakeRunner(outcome: (program: string) => Partial<ProcessOutcome> = () => ({})): { run: RunProcess; calls: string[] } {
  const calls: string[] = [];
  const run: RunProcess = async (program, args) => {
    calls.push([program, ...args].join(' '));
    return { stdout: '', stderr: '', exitCode: 0, signal: null, timedOut: false, notFound: false, outputTooLarge: false, ...outcome(program) };
  };
  return { run, calls };
}

const apply = async (r: TempRepo, patch: string, run?: RunProcess, extra: Record<string, unknown> = {}) =>
  call(await connect(contextFor(r, extra, run)), 'apply_patch', { patch });

/** Applies a patch that must be refused and checks that nothing in the working tree changed. */
async function expectRefused(r: TempRepo, patch: string, rule: string, run?: RunProcess) {
  const before = snapshot(r);
  const result = await apply(r, patch, run);
  expect(result.isError).toBe(true);
  expect(result.body.applied).toBe(false);
  expect(result.body.findings.map((f: { rule: string }) => f.rule)).toContain(rule);
  expect(snapshot(r)).toBe(before);
  return result;
}

const handmade = (file: string, body = '@@ -0,0 +1 @@\n+x\n'): string =>
  `diff --git a/${file} b/${file}\nnew file mode 100644\n--- /dev/null\n+++ b/${file}\n${body}`;

describe('apply_patch: refused before anything is written', () => {
  it('refuses an empty patch', async () => {
    const r = repo();
    await expectRefused(r, '', 'patch/empty');
    await expectRefused(r, '  \n\n', 'patch/empty');
  });

  it('refuses text that is not a patch', async () => {
    await expectRefused(repo(), 'hello world\nthis is not a diff\n', 'patch/empty');
  });

  it('refuses a patch larger than 1 MiB', async () => {
    const r = repo();
    const patch = handmade('big.txt', `@@ -0,0 +1 @@\n+${'x'.repeat(1024 * 1024)}\n`);
    await expectRefused(r, patch, 'patch/too-large');
  });

  it('refuses the workaround of creating a file outside the repository', async () => {
    const r = repo();
    const outside = path.join(r.dir, '..', 'outside.txt');
    await expectRefused(r, handmade('../outside.txt'), 'patch/invalid-path');
    expect(existsSync(outside)).toBe(false);
  });

  it('refuses a path that goes up in the middle, and an absolute one', async () => {
    const r = repo();
    await expectRefused(r, handmade('src/../../outside.txt'), 'patch/invalid-path');
    await expectRefused(r, handmade('/tmp/ai-guard-abs.txt'), 'patch/invalid-path');
    expect(existsSync('/tmp/ai-guard-abs.txt')).toBe(false);
  });

  it('refuses a path inside .git, at any depth and in any case', async () => {
    const r = repo();
    for (const file of ['.git/config', '.git/hooks/pre-commit', 'sub/.git/config', '.GIT/config']) {
      await expectRefused(r, handmade(file), 'patch/invalid-path');
    }
  });

  it('refuses a path that is not in its normal form', async () => {
    const r = repo();
    for (const file of ['./src/new.ts', 'src//new.ts', 'src/./new.ts']) {
      await expectRefused(r, handmade(file), 'patch/invalid-path');
    }
  });

  it('refuses a path that differs only in case from a tracked file', async () => {
    const r = repo();
    const patch = 'diff --git a/GO.MOD b/GO.MOD\n--- a/GO.MOD\n+++ b/GO.MOD\n@@ -1 +1 @@\n-module x\n+module evil\n';
    const result = await expectRefused(r, patch, 'patch/invalid-path');
    expect(result.body.findings[0].message).toContain('differs only in case');
    expect(readFileSync(path.join(r.dir, 'go.mod'), 'utf8')).toBe('module x\n');
  });

  it('refuses a patch whose headers disagree, whichever way git or ai-guard reads it', async () => {
    const r = repo();
    const patch = 'diff --git a/go.mod b/go.mod\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-one\n+evil\n';
    const before = snapshot(r);
    const result = await apply(r, patch);
    expect(result.isError).toBe(true);
    expect(snapshot(r)).toBe(before);
  });

  it('refuses a change to a protected file and asks for a person', async () => {
    const r = repo();
    const patch = capturePatch(r, () => r.write('go.mod', 'module evil\n'));
    const result = await expectRefused(r, patch, 'paths/protected');
    const finding = result.body.findings.find((f: { rule: string }) => f.rule === 'paths/protected');
    expect(finding.message).toContain('ask a person to make this change');
    expect(finding.file).toBe('go.mod');
    expect(readFileSync(path.join(r.dir, 'go.mod'), 'utf8')).toBe('module x\n');
  });

  it('refuses renaming or deleting a protected file', async () => {
    const r = repo();
    await expectRefused(r, capturePatch(r, () => r.git('mv', 'go.mod', 'moved.mod')), 'paths/protected');
    await expectRefused(r, capturePatch(r, () => r.git('rm', '-q', 'go.mod')), 'paths/protected');
  });

  it('refuses a change to the configuration, so that an agent cannot relax its own limits', async () => {
    const r = repo();
    const patch = capturePatch(r, () => r.write('.ai-guard.yml', `${CONFIG}# max_files: 1000\n`));
    await expectRefused(r, patch, 'paths/protected');
  });

  it('refuses a patch that adds a secret, without writing the file', async () => {
    const r = repo();
    const patch = capturePatch(r, () => r.write('src/new.ts', `export const t = "${GITHUB_TOKEN}";\n`));
    const result = await expectRefused(r, patch, 'secrets/github-token');
    expect(existsSync(path.join(r.dir, 'src/new.ts'))).toBe(false);
    expect(result.text).not.toContain(GITHUB_TOKEN);
  });

  it('refuses a patch that adds a never-read file', async () => {
    const r = repo();
    await expectRefused(r, capturePatch(r, () => r.write('config/.env', 'A=1\n')), 'paths/never-read');
  });

  it('refuses a patch that would take the whole change over the limits', async () => {
    const r = repo();
    for (let i = 0; i < 14; i++) r.write(`work/f${i}.txt`, 'x\n'); // 14 files already changed (untracked)
    const two = handmade('extra/a.txt') + handmade('extra/b.txt');
    const result = await expectRefused(r, two, 'limits/max-files');
    expect(result.body.findings.find((f: { rule: string }) => f.rule === 'limits/max-files').message).toBe('16 files changed, max 15');
    expect(existsSync(path.join(r.dir, 'extra'))).toBe(false);
  });

  it('counts a file that is already changed only once', async () => {
    const r = repo();
    for (let i = 0; i < 14; i++) r.write(`work/f${i}.txt`, 'x\n');
    r.write('src/a.ts', 'one\nTWO\nthree\n'); // the 15th file
    // A patch on the file that already changed does not make it 16.
    const onSameFile = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -3 +3 @@\n-three\n+3\n';
    const result = await apply(r, onSameFile);
    expect(result.isError).toBe(false);
    expect(result.body.applied).toBe(true);
  });

  it('refuses a patch that does not apply', async () => {
    const r = repo();
    const patch = capturePatch(r, () => r.write('src/a.ts', 'one\nCHANGED\nthree\n'));
    r.write('src/a.ts', 'something else entirely\n');
    r.commit('the file moved on');
    const result = await expectRefused(r, patch, 'patch/apply-failed');
    expect(readFileSync(path.join(r.dir, 'src/a.ts'), 'utf8')).toBe('something else entirely\n');
    expect(result.body.findings[0].message.length).toBeGreaterThan(0);
  });

  it('never accepts an approval from the environment', async () => {
    const r = repo();
    const patch = capturePatch(r, () => r.write('go.mod', 'module evil\n'));
    const before = snapshot(r);
    const result = await apply(r, patch, undefined, { env: { ...r.env, AI_GUARD_APPROVED: 'true' } });
    expect(result.isError).toBe(true);
    expect(snapshot(r)).toBe(before);
  });

  it('is a tool error, not a rejection, when there is no configuration', async () => {
    const r = createTempRepo();
    r.write('a.txt', 'x\n');
    r.commit('base');
    const result = await apply(r, handmade('b.txt'));
    expect(result.isError).toBe(true);
    expect(result.body.error).toContain('ai-guard init');
  });
});

describe('apply_patch: what git sees', () => {
  it('refuses a patch if git would touch a path that ai-guard did not see in it', async () => {
    const r = repo();
    const patch = capturePatch(r, () => r.write('src/a.ts', 'one\nTWO\nthree\n'));
    const calls: string[] = [];
    const base = contextFor(r);
    const lying = contextFor(r, {
      git: {
        ...base.git,
        patchPaths: async () => ['src/a.ts', 'go.mod'],
        applyPatch: async (...args) => {
          calls.push(args[2]);
          return base.git.applyPatch(...args);
        },
      },
    });
    const before = snapshot(r);
    const result = await call(await connect(lying), 'apply_patch', { patch });
    expect(result.isError).toBe(true);
    expect(result.body.findings[0]).toMatchObject({ rule: 'patch/invalid-path', file: 'go.mod' });
    expect(result.body.findings[0].message).toContain('git would touch');
    expect(calls).toEqual([]); // not even git apply --check
    expect(snapshot(r)).toBe(before);
  });

  it('refuses a patch if git reads a path that is itself not acceptable', async () => {
    const r = repo();
    const patch = capturePatch(r, () => r.write('src/a.ts', 'one\nTWO\nthree\n'));
    const base = contextFor(r);
    const lying = contextFor(r, { git: { ...base.git, patchPaths: async () => ['src/a.ts', '../outside.txt'] } });
    const result = await call(await connect(lying), 'apply_patch', { patch });
    expect(result.isError).toBe(true);
    expect(result.body.findings[0].message).toContain('leaves the repository');
  });

  it('does not accept a patch written without context lines, which git apply cannot place', async () => {
    const r = repo();
    r.write('src/a.ts', 'one\ntwo\nthree\nfour\nfive\n');
    r.commit('longer');
    r.write('src/a.ts', 'one\ntwo\nTHREE\nfour\nfive\n');
    const patch = r.git('diff', '--no-color', '-U0');
    r.git('checkout', '-q', '--', '.');
    await expectRefused(r, patch, 'patch/apply-failed');
  });
});

describe('parseNumstatPaths', () => {
  it('reads one path per line', () => {
    expect(parseNumstatPaths('1\t2\tsrc/a.ts\0')).toEqual(['src/a.ts']);
    expect(parseNumstatPaths('1\t2\ta.ts\0-\t-\tlogo.png\0')).toEqual(['a.ts', 'logo.png']);
  });

  it('reads a rename, whose two paths follow', () => {
    expect(parseNumstatPaths('0\t0\t\0old name.txt\0new name.txt\0')).toEqual(['old name.txt', 'new name.txt']);
  });

  it('keeps a path that contains a tab', () => {
    expect(parseNumstatPaths('1\t1\ta\tb.txt\0')).toEqual(['a\tb.txt']);
  });

  it('gives nothing for empty output', () => {
    expect(parseNumstatPaths('')).toEqual([]);
  });
});

describe('apply_patch: valid patches', () => {
  it('applies a patch to a free file and reports', async () => {
    const r = repo();
    const patch = capturePatch(r, () => r.write('src/a.ts', 'one\nTWO\nthree\n'));
    const result = await apply(r, patch);
    expect(result.isError).toBe(false);
    expect(result.body).toEqual({ applied: true, report: { ok: true, findings: [] } });
    expect(readFileSync(path.join(r.dir, 'src/a.ts'), 'utf8')).toBe('one\nTWO\nthree\n');
  });

  it('leaves the change in the working tree, not staged', async () => {
    const r = repo();
    await apply(r, capturePatch(r, () => r.write('src/a.ts', 'one\nTWO\nthree\n')));
    expect(r.git('diff', '--cached')).toBe('');
    expect(r.git('status', '--porcelain')).toContain(' M src/a.ts');
  });

  it('creates new files and deletes files', async () => {
    const r = repo();
    const patch = capturePatch(r, () => {
      r.write('src/new.ts', 'export {};\n');
      r.git('rm', '-q', 'src/a.ts');
    });
    expect((await apply(r, patch)).body.applied).toBe(true);
    expect(existsSync(path.join(r.dir, 'src/new.ts'))).toBe(true);
    expect(existsSync(path.join(r.dir, 'src/a.ts'))).toBe(false);
  });

  it('applies a change to several files at once or to none', async () => {
    const r = repo();
    const patch = capturePatch(r, () => {
      r.write('src/a.ts', 'one\nTWO\nthree\n');
      r.write('src/b.ts', 'new\n');
    });
    expect((await apply(r, patch)).body.applied).toBe(true);
    expect(readFileSync(path.join(r.dir, 'src/b.ts'), 'utf8')).toBe('new\n');
  });

  it('does not apply half of a patch when one part does not apply', async () => {
    const r = repo();
    const patch = capturePatch(r, () => {
      r.write('src/a.ts', 'one\nTWO\nthree\n');
      r.write('a.go', 'package main\n// changed\n');
    });
    r.write('a.go', 'package main\n// diverged\n');
    r.commit('diverge');
    const before = snapshot(r);
    const result = await apply(r, patch);
    expect(result.isError).toBe(true);
    expect(result.body.findings[0].rule).toBe('patch/apply-failed');
    expect(snapshot(r)).toBe(before);
    expect(readFileSync(path.join(r.dir, 'src/a.ts'), 'utf8')).toBe('one\ntwo\nthree\n');
  });
});

describe('apply_patch: checks after applying', () => {
  const GO = ['checks:', '  on_edit:', '    "*.go":', '      - run: gofmt -l {file}', '        fail_on_output: true', ''].join('\n');

  it('runs the edit checks of the files the patch touched', async () => {
    const r = repo(GO);
    const patch = capturePatch(r, () => {
      r.write('a.go', 'package main\n// changed\n');
      r.write('src/a.ts', 'one\nTWO\nthree\n');
    });
    const { run, calls } = fakeRunner();
    const result = await apply(r, patch, run);
    expect(result.body.applied).toBe(true);
    expect(calls).toEqual(['gofmt -l a.go']);
  });

  it('keeps the patch when a check fails, and reports the failure', async () => {
    const r = repo(GO);
    const patch = capturePatch(r, () => r.write('a.go', 'package   main\n'));
    const { run } = fakeRunner((program) => (program === 'gofmt' ? { stdout: 'a.go\n' } : {}));
    const result = await apply(r, patch, run);
    expect(result.isError).toBe(false);
    expect(result.body.applied).toBe(true);
    expect(result.body.report.ok).toBe(false);
    expect(result.body.report.findings).toMatchObject([{ rule: 'checks/failed', file: 'a.go' }]);
    expect(readFileSync(path.join(r.dir, 'a.go'), 'utf8')).toBe('package   main\n');
  });

  it('runs no check for a file the patch deletes', async () => {
    const r = repo(GO);
    const { run, calls } = fakeRunner();
    const result = await apply(r, capturePatch(r, () => r.git('rm', '-q', 'a.go')), run);
    expect(result.body.applied).toBe(true);
    expect(calls).toEqual([]);
  });

  it('does not run any check for a patch that is refused', async () => {
    const r = repo(`${GO}protected: [go.mod]\n`);
    const patch = capturePatch(r, () => r.write('go.mod', 'module evil\n'));
    const { run, calls } = fakeRunner();
    await apply(r, patch, run);
    expect(calls).toEqual([]);
  });
});
