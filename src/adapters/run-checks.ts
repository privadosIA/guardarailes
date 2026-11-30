import { execFile } from 'node:child_process';
import { maskSecrets, type Finding, type PlannedCheck } from '../core/index.js';

const MAX_BUFFER = 10 * 1024 * 1024;
/** How much of the output of a failed command goes into the finding: its end, where tools put the cause. */
const MAX_OUTPUT_CHARS = 4000;

/** What happened when a program ran. */
export type ProcessOutcome = {
  stdout: string;
  stderr: string;
  /** Exit code; null if the program did not exit by itself. */
  exitCode: number | null;
  /** Signal that ended the program, if any. */
  signal: string | null;
  timedOut: boolean;
  /** The program does not exist. */
  notFound: boolean;
  /** More output than the buffer allows. */
  outputTooLarge: boolean;
  /** Any other reason the program could not run (for example, no permission). */
  spawnError?: string;
};

export type ProcessOptions = { cwd: string; timeoutMs: number; env: NodeJS.ProcessEnv };

/** Runs a program. Replaceable, so that tests of the command do not start processes. */
export type RunProcess = (program: string, args: readonly string[], options: ProcessOptions) => Promise<ProcessOutcome>;

/** `execFile`: the program and its arguments, never a shell. */
export const runProcess: RunProcess = (program, args, { cwd, timeoutMs, env }) =>
  new Promise((resolve) => {
    execFile(
      program,
      [...args],
      { cwd, env, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: MAX_BUFFER, encoding: 'utf8' },
      (error, stdout, stderr) => {
        const outcome: ProcessOutcome = {
          stdout,
          stderr,
          exitCode: 0,
          signal: null,
          timedOut: false,
          notFound: false,
          outputTooLarge: false,
        };
        if (error !== null) {
          const failure = error as NodeJS.ErrnoException & { killed?: boolean; signal?: string | null };
          const code: unknown = failure.code;
          outcome.exitCode = typeof code === 'number' ? code : null;
          outcome.signal = failure.signal ?? null;
          if (code === 'ENOENT') outcome.notFound = true;
          else if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') outcome.outputTooLarge = true;
          else if (failure.killed === true) outcome.timedOut = true;
          else if (typeof code === 'string') outcome.spawnError = code;
        }
        resolve(outcome);
      },
    );
  });

/** The end of the combined output, with secrets masked first so that none is left half visible by the cut. */
function tail(outcome: ProcessOutcome): string {
  const parts = [outcome.stdout, outcome.stderr].filter((part) => part.trim() !== '').map((part) => part.trimEnd());
  const combined = parts.join('\n').trim();
  return maskSecrets(combined).slice(-MAX_OUTPUT_CHARS);
}

/** The finding for a command that failed, or undefined if it passed. */
function toFinding(check: PlannedCheck, outcome: ProcessOutcome, timeoutSeconds: number): Finding | undefined {
  let reason: string | undefined;
  if (outcome.notFound) reason = 'not found';
  else if (outcome.timedOut) reason = `timed out after ${timeoutSeconds}s`;
  else if (outcome.outputTooLarge) reason = 'produced too much output';
  else if (outcome.spawnError !== undefined) reason = `could not be run (${outcome.spawnError})`;
  else if (outcome.exitCode === null) reason = `was stopped by ${outcome.signal ?? 'a signal'}`;
  else if (outcome.exitCode !== 0) reason = `failed (exit ${outcome.exitCode})`;
  else if (check.failOnOutput && outcome.stdout.trim() !== '') reason = 'produced output';
  if (reason === undefined) return undefined;

  const output = outcome.notFound ? '' : tail(outcome);
  return {
    rule: 'checks/failed',
    severity: 'error',
    message: `${check.command} ${reason}${output === '' ? '' : `\n${output}`}`,
    ...(check.file === undefined ? {} : { file: check.file }),
  };
}

export type RunChecksOptions = {
  cwd: string;
  timeoutSeconds: number;
  env?: NodeJS.ProcessEnv;
  runProcess?: RunProcess;
};

/**
 * Runs the planned commands one after another, from `cwd`, and returns a `checks/failed` finding for
 * each one that fails. All of them run even if one fails, so the agent gets the complete list.
 */
export async function runChecks(plan: readonly PlannedCheck[], options: RunChecksOptions): Promise<Finding[]> {
  const run = options.runProcess ?? runProcess;
  const findings: Finding[] = [];
  for (const check of plan) {
    const outcome = await run(check.program, check.args, {
      cwd: options.cwd,
      timeoutMs: options.timeoutSeconds * 1000,
      env: options.env ?? process.env,
    });
    const finding = toFinding(check, outcome, options.timeoutSeconds);
    if (finding !== undefined) findings.push(finding);
  }
  return findings;
}
