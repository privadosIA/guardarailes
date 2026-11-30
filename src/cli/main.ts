#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const HELP = `ai-guard - guardrails for AI agents that generate code

Usage:
  ai-guard [options]

Options:
  --version   Print the version and exit
  --help      Show this help and exit
`;

function readVersion(): string {
  const url = new URL('../../package.json', import.meta.url);
  const pkg = JSON.parse(readFileSync(url, 'utf8')) as { version: string };
  return pkg.version;
}

export function main(argv: string[], out: (text: string) => void = (t) => process.stdout.write(t)): number {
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
    process.stderr.write(`${(error as Error).message}\n\n${HELP}`);
    return 2;
  }

  if (values.version) {
    out(`${readVersion()}\n`);
    return 0;
  }

  out(HELP);
  return values.help ? 0 : 2;
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  return import.meta.url === pathToFileURL(realpathSync(entry)).href;
}

if (isEntryPoint()) {
  process.exitCode = main(process.argv.slice(2));
}
