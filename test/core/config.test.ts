import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseConfig, type Config, type ConfigError } from '../../src/core/index.js';

function valid(text: string): Config {
  const result = parseConfig(text);
  if (!result.ok) throw new Error(`expected a valid config, got: ${JSON.stringify(result.errors)}`);
  return result.config;
}

function invalid(text: string): ConfigError[] {
  const result = parseConfig(text);
  if (result.ok) throw new Error('expected an invalid config');
  return result.errors;
}

const paths = (errors: ConfigError[]): string[] => errors.map((error) => error.path);

describe('parseConfig: valid configuration', () => {
  it('fills every default for an empty file', () => {
    const config = valid('');
    expect(config).toEqual({
      version: 1,
      limits: { max_files: 15, max_lines: 400, ignore: [] },
      protected: [],
      never_read: [],
      secrets: { enabled: true, ignore: [] },
      checks: { on_edit: {}, ci: [], timeout_seconds: 120 },
      approval: { label: 'guard-approved' },
    });
  });

  it('treats a file with only comments as empty', () => {
    expect(valid('# nothing here\n')).toEqual(valid(''));
  });

  it('parses the veritmo example', () => {
    const text = readFileSync(new URL('../fixtures/veritmo.ai-guard.yml', import.meta.url), 'utf8');
    const config = valid(text);
    expect(config.protected).toContain('go.mod');
    expect(config.protected).toContain('.github/**');
    expect(config.checks.on_edit['*.go']).toHaveLength(2);
  });

  it('keeps values that are set and defaults the rest of the same section', () => {
    const config = valid('limits:\n  max_files: 3\n');
    expect(config.limits).toEqual({ max_files: 3, max_lines: 400, ignore: [] });
  });
});

describe('parseConfig: short forms', () => {
  it('normalizes secrets: false', () => {
    expect(valid('secrets: false').secrets).toEqual({ enabled: false, ignore: [] });
  });

  it('normalizes secrets: true', () => {
    expect(valid('secrets: true').secrets).toEqual({ enabled: true, ignore: [] });
  });

  it('normalizes a command written as text', () => {
    expect(valid('checks:\n  ci:\n    - go vet ./...\n').checks.ci).toEqual([
      { run: 'go vet ./...', fail_on_output: false },
    ]);
  });

  it('keeps fail_on_output on a command written as an object', () => {
    const config = valid('checks:\n  on_edit:\n    "*.go":\n      - run: gofmt -l {file}\n        fail_on_output: true\n');
    expect(config.checks.on_edit['*.go']).toEqual([{ run: 'gofmt -l {file}', fail_on_output: true }]);
  });
});

describe('parseConfig: unknown keys', () => {
  it('rejects a typo in a limit and reports its path', () => {
    const errors = invalid('limits:\n  max_line: 400\n');
    expect(paths(errors)).toEqual(['limits.max_line']);
  });

  it('rejects an unknown section', () => {
    expect(paths(invalid('skip_all: true\n'))).toEqual(['skip_all']);
  });

  it('rejects an unknown key inside a command object', () => {
    const errors = invalid('checks:\n  ci:\n    - run: x\n      fail_on_outputs: true\n');
    expect(paths(errors)).toEqual(['checks.ci[0].fail_on_outputs']);
  });

  it('accepts any glob as a key of checks.on_edit', () => {
    expect(valid('checks:\n  on_edit:\n    "src/**/*.ts":\n      - tsc\n').checks.on_edit).toHaveProperty(
      'src/**/*.ts',
    );
  });
});

describe('parseConfig: types and values', () => {
  it('does not coerce a numeric string', () => {
    expect(paths(invalid('limits:\n  max_files: "15"\n'))).toEqual(['limits.max_files']);
  });

  it('rejects a limit that is not positive', () => {
    expect(paths(invalid('limits:\n  max_lines: 0\n'))).toEqual(['limits.max_lines']);
  });

  it('rejects a limit that is not an integer', () => {
    expect(paths(invalid('limits:\n  max_files: 1.5\n'))).toEqual(['limits.max_files']);
  });

  it('rejects a timeout above one hour', () => {
    expect(paths(invalid('checks:\n  timeout_seconds: 3601\n'))).toEqual(['checks.timeout_seconds']);
  });

  it('reports every error at once', () => {
    expect(paths(invalid('version: 2\nprotected: go.mod\n')).sort()).toEqual(['protected', 'version']);
  });

  it('rejects {file} in a CI command, with the path of the command', () => {
    expect(paths(invalid('checks:\n  ci:\n    - "gofmt -l {file}"\n'))).toEqual(['checks.ci[0]']);
  });

  it('rejects {dir} in a CI command written as an object', () => {
    expect(paths(invalid('checks:\n  ci:\n    - run: go vet ./{dir}\n'))).toEqual(['checks.ci[0]']);
  });

  it('rejects an empty command', () => {
    expect(paths(invalid('checks:\n  ci:\n    - ""\n'))).toEqual(['checks.ci[0].run']);
  });

  it('rejects an empty glob', () => {
    expect(paths(invalid('protected:\n  - ""\n'))).toEqual(['protected[0]']);
  });

  it('rejects an approval label with a comma', () => {
    expect(paths(invalid('approval:\n  label: "a,b"\n'))).toEqual(['approval.label']);
  });

  it('uses brackets for keys that are not identifiers', () => {
    const errors = invalid('checks:\n  on_edit:\n    "*.go":\n      - 5\n');
    expect(paths(errors)).toEqual(['checks.on_edit["*.go"][0]']);
  });
});

describe('parseConfig: malformed YAML', () => {
  it('returns an error with an empty path for broken syntax', () => {
    const errors = invalid('limits: [max_files: 1');
    expect(errors.length).toBeGreaterThan(0);
    expect(paths(errors).every((path) => path === '')).toBe(true);
    expect(errors[0]?.message).toContain('YAML');
  });

  it('rejects a repeated key', () => {
    const errors = invalid('protected: [a]\nprotected: [b]\n');
    expect(paths(errors)).toEqual(['']);
  });

  it('rejects a root that is not a mapping', () => {
    expect(paths(invalid('- go.mod\n'))).toEqual(['']);
    expect(paths(invalid('just text\n'))).toEqual(['']);
  });

  it('never throws', () => {
    for (const text of ['\u0000', '{{{', '&a [*a]', 'a: *missing', '!!binary 1']) {
      expect(() => parseConfig(text)).not.toThrow();
    }
  });
});
