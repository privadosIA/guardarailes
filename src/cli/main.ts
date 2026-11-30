#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { runCheck, type OutputFormat } from './check.js';
import { runHook } from './hook-claude.js';
import { runInit } from './init.js';

const HELP = `ai-guard - guardrails for AI agents that generate code

Usage:
  ai-guard check [options]   Check a change against .ai-guard.yml
  ai-guard init [options]    Create .ai-guard.yml and set up Claude Code (permissions and hooks)
  ai-guard hook claude       Answer a Claude Code hook event (JSON on stdin)
  ai-guard mcp               Serve the rules to any agent over MCP (stdio)
  ai-guard --version         Print the version and exit
  ai-guard --help            Show this help and exit

Run "ai-guard check --help" or "ai-guard init --help" for the options of each command.
`;

const INIT_HELP = `Usage: ai-guard init [options]

Creates .ai-guard.yml with the default values if it does not exist (it never changes an
existing one), and adds to the settings of Claude Code:
  - a deny rule to read and another to edit each "never_read" pattern, and
  - the PreToolUse and PostToolUse hooks that run "ai-guard hook claude".
Nothing that is already in the settings is removed or repeated, so it is safe to run again.

Options:
  --dry-run          Print the resulting settings and write nothing
  --settings <path>  Settings file of Claude Code (default: <root>/.claude/settings.json)
  --help             Show this help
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
  --approval-labels <list>
                     Comma-separated labels of the merge request: approved if one is exactly
                     the "approval.label" of .ai-guard.yml (GitLab: "$CI_MERGE_REQUEST_LABELS")
  --approval-labels-json <json>
                     The same as a JSON array of strings (GitHub and Gitea: label names may contain commas)
  --codequality <path>
                     Also write a GitLab Code Quality report to <path>, even if the check fails
  --no-checks        Do not run the commands of "checks" in .ai-guard.yml, only the rules on the diff
  --format <format>  "text" (default), "json", or "github" (the text plus workflow annotations)
  --help             Show this help

Exit codes: 0 passed, 1 findings with severity error, 2 usage, configuration or git error.
`;

export type Io = {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** All of stdin, for `hook claude`. */
  readStdin: () => Promise<string>;
  cwd: string;
  env: NodeJS.ProcessEnv;
};

async function readAll(stream: NodeJS.ReadableStream): Promise<string> {
  stream.setEncoding('utf8');
  let text = '';
  for await (const chunk of stream) text += chunk;
  return text;
}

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
        'approval-labels': { type: 'string' },
        'approval-labels-json': { type: 'string' },
        codequality: { type: 'string' },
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
  if (format !== 'text' && format !== 'json' && format !== 'github') {
    io.stderr(`Invalid --format "${format}": use "text", "json" or "github"\n`);
    return 2;
  }

  const result = await runCheck(
    {
      staged: values.staged === true,
      ...(values.base === undefined ? {} : { base: values.base }),
      ...(values.file === undefined ? {} : { file: values.file }),
      ...(values.config === undefined ? {} : { config: values.config }),
      approved: values.approved === true,
      ...(values['approval-labels'] === undefined ? {} : { approvalLabels: values['approval-labels'] }),
      ...(values['approval-labels-json'] === undefined ? {} : { approvalLabelsJson: values['approval-labels-json'] }),
      ...(values.codequality === undefined ? {} : { codequality: values.codequality }),
      noChecks: values['no-checks'] === true,
      format: format as OutputFormat,
    },
    { cwd: io.cwd, env: io.env },
  );
  if (result.stdout !== '') io.stdout(result.stdout);
  if (result.stderr !== '') io.stderr(result.stderr);
  return result.exitCode;
}

async function init(args: string[], io: Io): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: { 'dry-run': { type: 'boolean' }, settings: { type: 'string' }, help: { type: 'boolean' } },
      strict: true,
      allowPositionals: false,
    });
  } catch (error) {
    io.stderr(`${(error as Error).message}\n\n${INIT_HELP}`);
    return 2;
  }
  const { values } = parsed;
  if (values.help) {
    io.stdout(INIT_HELP);
    return 0;
  }

  const result = await runInit(
    { dryRun: values['dry-run'] === true, ...(values.settings === undefined ? {} : { settings: values.settings }) },
    { cwd: io.cwd, env: io.env },
  );
  if (result.stdout !== '') io.stdout(result.stdout);
  if (result.stderr !== '') io.stderr(result.stderr);
  return result.exitCode;
}

async function mcp(args: string[], io: Io): Promise<number> {
  const usage = 'Usage: ai-guard mcp (serves MCP on stdio for the repository of the current folder)\n';
  if (args.length === 1 && args[0] === '--help') {
    io.stdout(usage);
    return 0;
  }
  if (args.length > 0) {
    io.stderr(usage);
    return 2;
  }
  // Loaded only here: the other commands do not need the SDK.
  const { runMcp } = await import('../mcp/start.js');
  return runMcp({ cwd: io.cwd, env: io.env, stderr: io.stderr });
}

async function hook(args: string[], io: Io): Promise<number> {
  if (args.length !== 1 || args[0] !== 'claude') {
    io.stderr('Usage: ai-guard hook claude (reads the hook event as JSON on stdin)\n');
    return 2;
  }
  const result = await runHook(await io.readStdin(), { cwd: io.cwd, env: io.env });
  if (result.stdout !== '') io.stdout(result.stdout);
  if (result.stderr !== '') io.stderr(result.stderr);
  return result.exitCode;
}

export async function main(argv: string[], overrides: Partial<Io> = {}): Promise<number> {
  const io: Io = {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    readStdin: () => readAll(process.stdin),
    cwd: process.cwd(),
    env: process.env,
    ...overrides,
  };

  if (argv[0] === 'check') return check(argv.slice(1), io);
  if (argv[0] === 'init') return init(argv.slice(1), io);
  if (argv[0] === 'hook') return hook(argv.slice(1), io);
  if (argv[0] === 'mcp') return mcp(argv.slice(1), io);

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
