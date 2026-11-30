#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { runCheck, type OutputFormat } from './check.js';

const HELP = `ai-guard - guardrails for AI agents that generate code

Usage:
  ai-guard check [options]   Check a change against .ai-guard.yml
  ai-guard --version         Print the version and exit
  ai-guard --help            Show this help and exit

Run "ai-guard check --help" for the options of check.
`;

const CHECK_HELP = `Usage: ai-guard check [options]

Checks the changes of the current repository against its .ai-guard.yml.
By default it checks the working tree and the index against HEAD, including
new files that git does not ignore, and runs the "checks.on_edit" commands of
the changed files. With --base it runs the "checks.ci" commands as well.

Options:
  --staged           Check only what is staged
  --base <ref>       Check the commits since the merge base of <ref> and HEAD
  --file <path>      Limit the check to one file (relative to the repository root, or absolute)
  --config <path>    Use this configuration instead of <root>/.ai-guard.yml
  --approved         The change was approved by a person (same as AI_GUARD_APPROVED=true)
  --no-checks        Do not run the commands of "checks" in .ai-guard.yml, only the rules on the diff
  --format <format>  "text" (default) or "json"
  --help             Show this help

Exit codes: 0 passed, 1 findings with severity error, 2 usage, configuration or git error.
`;

export type Io = {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  cwd: string;
  env: NodeJS.ProcessEnv;
};

function readVersion(): string {
  const url = new URL('../../package.json', import.meta.url);
  const pkg = JSON.parse(readFileSync(url, 'utf8')) as { version: string };
  return pkg.version;
}

async function check(args: string[], io: Io): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: {
        staged: { type: 'boolean' },
        base: { type: 'string' },
        file: { type: 'string' },
        config: { type: 'string' },
        approved: { type: 'boolean' },
        'no-checks': { type: 'boolean' },
        format: { type: 'string' },
        help: { type: 'boolean' },
      },
      strict: true,
      allowPositionals: false,
    });
  } catch (error) {
    io.stderr(`${(error as Error).message}\n\n${CHECK_HELP}`);
    return 2;
  }

  const { values } = parsed;
  if (values.help) {
    io.stdout(CHECK_HELP);
    return 0;
  }

  const format = values.format ?? 'text';
  if (format !== 'text' && format !== 'json') {
    io.stderr(`Invalid --format "${format}": use "text" or "json"\n`);
    return 2;
  }

  const result = await runCheck(
    {
      staged: values.staged === true,
      ...(values.base === undefined ? {} : { base: values.base }),
      ...(values.file === undefined ? {} : { file: values.file }),
      ...(values.config === undefined ? {} : { config: values.config }),
      approved: values.approved === true,
      noChecks: values['no-checks'] === true,
      format: format as OutputFormat,
    },
    { cwd: io.cwd, env: io.env },
  );
  if (result.stdout !== '') io.stdout(result.stdout);
  if (result.stderr !== '') io.stderr(result.stderr);
  return result.exitCode;
}

export async function main(argv: string[], overrides: Partial<Io> = {}): Promise<number> {
  const io: Io = {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    cwd: process.cwd(),
    env: process.env,
    ...overrides,
  };

  if (argv[0] === 'check') return check(argv.slice(1), io);

  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        version: { type: 'boolean' },
        help: { type: 'boolean' },
      },
      strict: true,
    }));
  } catch (error) {
    io.stderr(`${(error as Error).message}\n\n${HELP}`);
    return 2;
  }

  if (values.version) {
    io.stdout(`${readVersion()}\n`);
    return 0;
  }

  io.stdout(HELP);
  return values.help ? 0 : 2;
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  return import.meta.url === pathToFileURL(realpathSync(entry)).href;
}

if (isEntryPoint()) {
  process.exitCode = await main(process.argv.slice(2));
}
