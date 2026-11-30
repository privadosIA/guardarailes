import type { CheckCommand, Config } from './config.js';
import type { ChangedFile } from './diff.js';
import { matchesAny } from './paths.js';

/** A command ready to run: a program and its arguments, already separated. There is no shell. */
export type PlannedCheck = {
  /** The command with its markers replaced, for display only. Never run this text. */
  command: string;
  program: string;
  args: string[];
  /** Any output of the command counts as a failure, whatever its exit code. */
  failOnOutput: boolean;
  /** The changed file the command was planned for; absent for `checks.ci` commands. */
  file?: string;
};

export type CheckMode = 'edit' | 'ci';

const MARKER = /\{(?:file|dir)\}/;
const MARKERS = /\{(file|dir)\}/g;

function directoryOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '.' : path.slice(0, slash);
}

/**
 * Splits the command on whitespace and only then replaces the markers inside each token. A path is
 * therefore always a single argument (spaces, `;`, quotes and `$` have no meaning) and can never
 * become the program. A path that starts with `-` would be read as an option, so it gets a `./`.
 * Returns undefined if the program itself contains a marker: a file must never choose what runs.
 */
function build(command: CheckCommand, file: string | undefined): PlannedCheck | undefined {
  const tokens = command.run.split(/\s+/).filter((token) => token !== '');
  const [program, ...rest] = tokens;
  if (program === undefined || MARKER.test(program)) return undefined;

  const substitute = (token: string): string =>
    file === undefined
      ? token
      : token.replace(MARKERS, (_match, name: string, offset: number) => {
          const value = name === 'file' ? file : directoryOf(file);
          return offset === 0 && value.startsWith('-') ? `./${value}` : value;
        });

  const args = rest.map(substitute);
  return {
    command: [program, ...args].join(' '),
    program,
    args,
    failOnOutput: command.fail_on_output,
    ...(file === undefined ? {} : { file }),
  };
}

// Plain comparison by UTF-16 code units, so the order does not depend on the machine's locale.
const byPath = (a: ChangedFile, b: ChangedFile): number => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/**
 * Decides which commands of `checks` to run for a change.
 *
 * - `edit`: the `checks.on_edit` commands of each changed file (not deleted, not binary) whose path
 *   matches the pattern, files in path order and, for each, patterns and commands in config order.
 * - `ci`: the same for every changed file, followed by the `checks.ci` commands.
 *
 * Commands that end up with the same program and arguments are planned once (the first one stays).
 */
export function planChecks(config: Config, files: readonly ChangedFile[], mode: CheckMode): PlannedCheck[] {
  const planned: PlannedCheck[] = [];
  const seen = new Set<string>();
  const add = (check: PlannedCheck | undefined): void => {
    if (check === undefined) return;
    const key = JSON.stringify([check.program, ...check.args]);
    if (seen.has(key)) return;
    seen.add(key);
    planned.push(check);
  };

  const checkable = files.filter((file) => file.status !== 'deleted' && !file.binary).sort(byPath);
  for (const file of checkable) {
    for (const [pattern, commands] of Object.entries(config.checks.on_edit)) {
      if (!matchesAny(file.path, [pattern])) continue;
      for (const command of commands) add(build(command, file.path));
    }
  }

  if (mode === 'ci') {
    for (const command of config.checks.ci) add(build(command, undefined));
  }
  return planned;
}
