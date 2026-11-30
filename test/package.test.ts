import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as {
  name: string;
  license?: string;
  repository?: { type: string; url: string };
  homepage?: string;
  bin: Record<string, string>;
  files: string[];
  scripts: Record<string, string>;
};

/** The files `npm publish` would put in the package, listed without publishing and without running scripts. */
function packedFiles(cwd: string): string[] {
  const output = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const [result] = JSON.parse(output) as { files: { path: string }[] }[];
  return (result?.files ?? []).map((file) => file.path);
}

describe('package: name and executable', () => {
  it('is @core/ai-guard, like the other packages of the private registry', () => {
    expect(pkg.name).toBe('@core/ai-guard');
  });

  it('still gives the executable ai-guard, whatever the name of the package', () => {
    expect(pkg.bin).toEqual({ 'ai-guard': 'dist/cli/main.js' });
  });

  it('keeps the command of the hooks and of the MCP server, which use the executable', async () => {
    const { HOOK_COMMAND } = await import('../src/core/index.js');
    expect(HOOK_COMMAND).toBe('npx --no-install ai-guard hook claude');
  });

  it('compiles before it is published', () => {
    expect(pkg.scripts['prepublishOnly']).toBe('npm run build');
  });
});

describe('package: contents', () => {
  it('has the templates of the configuration, GitLab and GitHub', () => {
    const files = packedFiles(root);
    for (const template of ['templates/ai-guard.yml', 'templates/gitlab/ai-guard.gitlab-ci.yml', 'templates/github/ai-guard.yml']) {
      expect(files).toContain(template);
    }
  });

  it.skipIf(!existsSync(path.join(root, 'dist/cli/main.js')))('has the compiled program, once it is built', () => {
    const files = packedFiles(root);
    expect(files).toContain('dist/cli/main.js');
    expect(files).toContain('package.json');
  });

  it('only has the compiled program, the templates and what npm always adds', () => {
    for (const file of packedFiles(root)) {
      expect(file).toMatch(/^(dist\/|templates\/|package\.json$|README\.md$|LICENSE|NOTICE$)/i);
    }
  });

  describe('with the files of the development process around it', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ai-guard-pack-'));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    // A copy of the package where every kind of file that must not be published is present.
    writeFileSync(path.join(dir, 'package.json'), readFileSync(path.join(root, 'package.json')));
    cpSync(path.join(root, 'templates'), path.join(dir, 'templates'), { recursive: true });
    mkdirSync(path.join(dir, 'dist/cli'), { recursive: true });
    writeFileSync(path.join(dir, 'dist/cli/main.js'), '#!/usr/bin/env node\n');
    for (const folder of ['src', 'test', 'docs', 'openspec/changes', '.claude/skills', '.opencode/commands', '.github/workflows', 'node_modules/x']) {
      mkdirSync(path.join(dir, folder), { recursive: true });
      writeFileSync(path.join(dir, folder, 'file.txt'), 'x\n');
    }
    for (const file of ['CLAUDE.md', '.npmrc', '.env', 'tsconfig.json', 'eslint.config.js', '.gitignore']) writeFileSync(path.join(dir, file), 'x\n');
    const files = packedFiles(dir);

    it('does not publish the source, the tests or the documentation', () => {
      expect(files.filter((f) => /^(src|test|docs)\//.test(f))).toEqual([]);
    });

    it('does not publish the files of the development process, even though they are there', () => {
      expect(files.filter((f) => /^(openspec|\.claude|\.opencode|\.github)\//.test(f) || f === 'CLAUDE.md')).toEqual([]);
    });

    it('does not publish any npm configuration, which can hold a token', () => {
      expect(files.filter((f) => f.endsWith('.npmrc'))).toEqual([]);
      expect(files).not.toContain('.env');
    });

    it('publishes what it should', () => {
      expect(files).toContain('dist/cli/main.js');
      expect(files).toContain('templates/github/ai-guard.yml');
    });
  });
});

describe('the repository', () => {
  it('does not version an npm configuration file', () => {
    expect(existsSync(path.join(root, '.npmrc'))).toBe(false);
  });
});

describe('the documentation of publishing', () => {
  const names = [
    'README.md',
    'CONTRIBUTING.md',
    'SECURITY.md',
    'CODE_OF_CONDUCT.md',
    ...readdirSync(path.join(root, 'docs'))
      .filter((name) => name.endsWith('.md'))
      .map((name) => `docs/${name}`),
  ];
  const docs = names.map((name) => ({ name, text: readFileSync(path.join(root, name), 'utf8') }));

  it('writes the token as a placeholder or as an environment variable, never as a value', () => {
    let found = 0;
    for (const { name, text } of docs) {
      for (const line of text.split('\n').filter((l) => l.includes('_authToken='))) {
        found++;
        // The value is what follows `_authToken=` up to the first quote or space.
        const value = /_authToken=([^"'`\s]*)/.exec(line)?.[1] ?? '';
        expect(value, `${name}: ${line}`).toMatch(/^(<[a-z-]+>|\$\{?[A-Za-z_]+\}?)$/);
      }
    }
    expect(found).toBeGreaterThan(0);
  });

  it('does not name any internal server: the hosts are placeholders', () => {
    for (const { name, text } of docs) {
      expect(text, name).not.toMatch(/\.lan\b|casa\.lan|localhost|127\.0\.0\.1|\b192\.168\./);
    }
    const publishing = docs.find((doc) => doc.name === 'docs/publishing.md')?.text ?? '';
    expect(publishing).toContain('<gitea-host>');
    expect(publishing).toContain('<owner>');
  });

  it('explains how to publish to the registry of Gitea as @core/ai-guard, and how to install it', () => {
    const publishing = docs.find((doc) => doc.name === 'docs/publishing.md')?.text ?? '';
    expect(publishing).toContain('@core/ai-guard');
    expect(publishing).toContain('npm publish');
    expect(publishing).toContain('npm install --save-dev @core/ai-guard');
    expect(publishing).toContain('write:package');
  });

  it('does not mention the files of the development process, which the public repository does not have', () => {
    for (const { name, text } of docs) {
      expect(text, name).not.toMatch(/openspec|opsx|CLAUDE\.md|\.opencode/i);
    }
  });
});

describe('the check of the token in the documentation', () => {
  it('would catch a real value', () => {
    const value = (line: string) => /_authToken=([^"'`\s]*)/.exec(line)?.[1] ?? '';
    expect(value('//h/npm/:_authToken=abc123def')).toBe('abc123def');
    expect(value('//h/npm/:_authToken=abc123def')).not.toMatch(/^(<[a-z-]+>|\$\{?[A-Za-z_]+\}?)$/);
    expect(value('//h/npm/:_authToken=<token>')).toMatch(/^<[a-z-]+>$/);
    expect(value('echo "//h/:_authToken=${CI_JOB_TOKEN}" >> .npmrc')).toBe('${CI_JOB_TOKEN}');
  });
});

describe('the licence', () => {
  const read = (name: string): string => readFileSync(path.join(root, name), 'utf8');

  it('is Apache-2.0, in package.json and in the LICENSE file', () => {
    expect(pkg.license).toBe('Apache-2.0');
    expect(read('LICENSE')).toContain('Apache License');
    expect(read('LICENSE')).toContain('Version 2.0, January 2004');
  });

  it('has a NOTICE with the name of the project and the copyright', () => {
    expect(read('NOTICE')).toMatch(/^ai-guard\nCopyright 2026 .+\n$/);
  });

  it('is the same text as in the other repositories: the standard Apache 2.0, not edited', () => {
    const text = read('LICENSE');
    expect(text.split('\n').length).toBeGreaterThan(190);
    expect(text).toContain('END OF TERMS AND CONDITIONS');
    expect(text).toContain('APPENDIX: How to apply the Apache License to your work.');
  });

  it('says where the repository is', () => {
    expect(pkg.repository?.url).toBe('git+https://github.com/privadosIA/guardarailes.git');
    expect(pkg.homepage).toBe('https://github.com/privadosIA/guardarailes#readme');
  });

  it('ships the licence and the notice in the package', () => {
    const files = packedFiles(root);
    expect(files).toContain('LICENSE');
    expect(files).toContain('NOTICE');
  });

  it('is mentioned in the README, with the contribution files', () => {
    const readme = read('README.md');
    expect(readme).toMatch(/Apache License 2\.0/);
    for (const name of ['LICENSE', 'NOTICE', 'CONTRIBUTING.md', 'CODE_OF_CONDUCT.md', 'SECURITY.md']) expect(readme).toContain(`(${name})`);
  });
});

describe('the files for the community', () => {
  for (const name of ['CONTRIBUTING.md', 'CODE_OF_CONDUCT.md', 'SECURITY.md', '.github/pull_request_template.md', '.github/ISSUE_TEMPLATE/bug.md', '.github/ISSUE_TEMPLATE/idea.md']) {
    it(`${name} exists`, () => {
      expect(existsSync(path.join(root, name))).toBe(true);
    });
  }

  it('CONTRIBUTING links the code of conduct and the security policy, and says the licence', () => {
    const text = readFileSync(path.join(root, 'CONTRIBUTING.md'), 'utf8');
    expect(text).toContain('(CODE_OF_CONDUCT.md)');
    expect(text).toContain('(SECURITY.md)');
    expect(text).toContain('Apache-2.0');
  });

  it('the pull request template names the same licence', () => {
    expect(readFileSync(path.join(root, '.github/pull_request_template.md'), 'utf8')).toContain('Apache-2.0');
  });
});
