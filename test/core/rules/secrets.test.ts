import { describe, expect, it } from 'vitest';
import { parseConfig, type ChangedFile, type Config } from '../../../src/core/index.js';
import { maskSecrets, secretsRule } from '../../../src/core/rules/secrets.js';

// Fake tokens are built from parts so that this repository never contains a string that looks like
// a real secret to an external scanner.
const GITHUB_TOKEN = 'ghp_' + 'a'.repeat(36);
const GITLAB_TOKEN = 'glpat-' + 'x'.repeat(20);
const AWS_KEY = 'AKIA' + 'ABCDEFGHIJKLMNOP';
const SLACK_TOKEN = 'xoxb-' + '1234567890' + '-abcdef';
const LLM_KEY = 'sk-' + 'ant-' + 'a'.repeat(30);
const PRIVATE_KEY_HEADER = '-----BEGIN OPENSSH ' + 'PRIVATE KEY-----';

function config(yaml = ''): Config {
  const result = parseConfig(yaml);
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.config;
}

function file(path: string, lines: string[], extra: Partial<ChangedFile> = {}, firstLine = 1): ChangedFile {
  return {
    oldPath: path,
    newPath: path,
    path,
    status: 'modified',
    binary: false,
    additions: lines.length,
    deletions: 0,
    addedLines: lines.map((text, i) => ({ line: firstLine + i, text })),
    ...extra,
  };
}

const scan = (files: ChangedFile[], yaml = '') => secretsRule({ config: config(yaml), files, approved: false });
const scanLine = (text: string, yaml = '') => scan([file('src/a.ts', [text])], yaml);

describe('secrets: detection in added lines', () => {
  it('finds a GitHub token and reports file and line', () => {
    const findings = scan([file('src/client.ts', ['const x = 1;', `const t = "${GITHUB_TOKEN}";`], {}, 6)]);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      rule: 'secrets/github-token',
      severity: 'error',
      file: 'src/client.ts',
      line: 7,
    });
  });

  it('finds a fine-grained GitHub token', () => {
    expect(scanLine('github_pat_' + 'A1b2C3d4E5f6G7h8I9j0K1_').map((f) => f.rule)).toEqual(['secrets/github-token']);
  });

  it('finds a private key block', () => {
    expect(scanLine(PRIVATE_KEY_HEADER).map((f) => f.rule)).toEqual(['secrets/private-key']);
  });

  it('finds a generic assignment', () => {
    expect(scanLine('API_KEY = "abcd1234efgh5678ijkl"').map((f) => f.rule)).toEqual(['secrets/generic-assignment']);
  });

  it('finds an AWS access key', () => {
    expect(scanLine(`aws_id: ${AWS_KEY}`).map((f) => f.rule)).toEqual(['secrets/aws-access-key']);
  });

  it('finds a GitLab token, a Slack token and an LLM API key', () => {
    expect(scanLine(GITLAB_TOKEN).map((f) => f.rule)).toEqual(['secrets/gitlab-token']);
    expect(scanLine(SLACK_TOKEN).map((f) => f.rule)).toEqual(['secrets/slack-token']);
    expect(scanLine(LLM_KEY).map((f) => f.rule)).toEqual(['secrets/llm-api-key']);
  });

  it('does not scan deleted lines', () => {
    const deletedOnly = file('src/a.ts', [], { additions: 0, deletions: 1 });
    expect(scan([deletedOnly])).toEqual([]);
  });

  it('does not scan binary files', () => {
    expect(scan([file('logo.png', [GITHUB_TOKEN], { binary: true })])).toEqual([]);
  });

  it('does not flag text that only looks similar', () => {
    for (const text of [
      'const tokenLength = 16;',
      'token: "{{ .Values.token }}"',
      'password = process.env.DB',
      'const skill = "sk-short"',
      'ghp_tooshort',
    ]) {
      expect(scanLine(text)).toEqual([]);
    }
  });

  it('reports each line with a secret', () => {
    const findings = scan([file('a.ts', [GITHUB_TOKEN, 'ok', AWS_KEY])]);
    expect(findings.map((f) => [f.rule, f.line])).toEqual([
      ['secrets/github-token', 1],
      ['secrets/aws-access-key', 3],
    ]);
  });
});

describe('secrets: one finding per line', () => {
  it('gives only the first detector when a line matches two', () => {
    const findings = scanLine(`token = "${GITHUB_TOKEN}"`);
    expect(findings.map((f) => f.rule)).toEqual(['secrets/github-token']);
  });
});

describe('secrets: the secret never appears in the output', () => {
  it('shows only the first four characters followed by ****', () => {
    const [finding] = scanLine(`url=https://example.com/?k=${GITLAB_TOKEN}`);
    expect(finding?.message).toContain('glpa****');
    expect(finding?.message).not.toContain(GITLAB_TOKEN);
  });

  it('never repeats the line', () => {
    const line = `const secretValue = "prefix-${GITHUB_TOKEN}-suffix"; // do not log this`;
    const serialized = JSON.stringify(scanLine(line));
    expect(serialized).not.toContain('prefix-');
    expect(serialized).not.toContain('do not log this');
    expect(serialized).not.toContain(GITHUB_TOKEN.slice(8));
  });

  it('masks a generic assignment without leaking the value', () => {
    const [finding] = scanLine('API_KEY = "abcd1234efgh5678ijkl"');
    expect(finding?.message).not.toContain('abcd1234');
  });

  it('says nothing of a private key beyond its kind', () => {
    const [finding] = scanLine(PRIVATE_KEY_HEADER);
    expect(finding?.message).toBe('private key block detected');
  });

  it('shows a masked GitHub token as ghp_****', () => {
    expect(scanLine(GITHUB_TOKEN)[0]?.message).toBe('GitHub token detected (ghp_****)');
  });
});

describe('secrets: exclusions', () => {
  it('skips files matching secrets.ignore', () => {
    const files = [file('test/fixtures/fake.txt', [GITHUB_TOKEN])];
    expect(scan(files, 'secrets:\n  ignore: ["test/fixtures/**"]\n')).toEqual([]);
  });

  it('still scans files outside secrets.ignore', () => {
    const files = [file('src/real.ts', [GITHUB_TOKEN])];
    expect(scan(files, 'secrets:\n  ignore: ["test/fixtures/**"]\n')).toHaveLength(1);
  });

  it('is switched off by secrets: false', () => {
    expect(scanLine(GITHUB_TOKEN, 'secrets: false\n')).toEqual([]);
  });

  it('has no inline marker to skip a line: a comment does not hide the token', () => {
    for (const comment of ['// ai-guard: allow-secret', '# ai-guard:ignore', '/* nosec */', '// gitleaks:allow']) {
      expect(scanLine(`const t = "${GITHUB_TOKEN}"; ${comment}`).map((f) => f.rule)).toEqual(['secrets/github-token']);
    }
  });

  it('is not lifted by approval', () => {
    const findings = secretsRule({ config: config(), files: [file('a.ts', [GITHUB_TOKEN])], approved: true });
    expect(findings).toHaveLength(1);
  });
});

describe('maskSecrets', () => {
  it('masks every kind of secret it knows', () => {
    const text = [GITHUB_TOKEN, GITLAB_TOKEN, AWS_KEY, SLACK_TOKEN, LLM_KEY, 'API_KEY = "abcd1234efgh5678ijkl"'].join('\n');
    const masked = maskSecrets(text);
    for (const secret of [GITHUB_TOKEN, GITLAB_TOKEN, AWS_KEY, SLACK_TOKEN, LLM_KEY, 'abcd1234efgh5678ijkl']) {
      expect(masked).not.toContain(secret);
    }
    expect(masked).toContain('ghp_****');
    expect(masked).toContain('glpa****');
    expect(masked).toContain('AKIA****');
  });

  it('masks every occurrence, not only the first', () => {
    const masked = maskSecrets(`${GITHUB_TOKEN} and again ${GITHUB_TOKEN}`);
    expect(masked).toBe('ghp_**** and again ghp_****');
  });

  it('keeps the text around a secret', () => {
    expect(maskSecrets(`cloning https://x:${GITLAB_TOKEN}@host/repo.git failed`)).toBe(
      'cloning https://x:glpa****@host/repo.git failed',
    );
  });

  it('hides a whole private key block, body included', () => {
    const body = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC'.repeat(3);
    const text = `before\n${PRIVATE_KEY_HEADER}\n${body}\n-----END OPENSSH ${'PRIVATE KEY'}-----\nafter`;
    const masked = maskSecrets(text);
    expect(masked).toBe('before\n[private key block]\nafter');
    expect(masked).not.toContain(body);
  });

  it('hides everything after the header of a private key that is cut off', () => {
    const masked = maskSecrets(`${PRIVATE_KEY_HEADER}\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\nMIIEvQIBADANBgkq`);
    expect(masked).toBe('[private key block]');
  });

  it('leaves text without secrets unchanged', () => {
    const text = 'FAIL src/a.test.ts\n  expected 1 to be 2\n  const tokenLength = 16;\n';
    expect(maskSecrets(text)).toBe(text);
  });

  it('is the same on text that is already masked', () => {
    const once = maskSecrets(`token ${GITHUB_TOKEN}`);
    expect(maskSecrets(once)).toBe(once);
  });

  it('does not stop working after a first call (no state kept between calls)', () => {
    expect(maskSecrets(GITHUB_TOKEN)).toBe('ghp_****');
    expect(maskSecrets(GITHUB_TOKEN)).toBe('ghp_****');
  });
});
