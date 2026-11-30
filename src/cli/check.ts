import path from 'node:path';
import { loadConfigFile } from '../adapters/config-file.js';
import { createGit, toRepoPath, type DiffSource, type Git } from '../adapters/git.js';
import { runChecks, runProcess, type RunProcess } from '../adapters/run-checks.js';
import { evaluate, parseDiff, planChecks, type Config, type Finding, type Report } from '../core/index.js';
import { writeCodeQuality } from './codequality.js';
import { escapeControl } from './escape.js';
import { toAnnotations } from './github-annotations.js';

export type OutputFormat = 'text' | 'json' | 'github';

export type CheckOptions = {
  /** Only what is in the index, compared with HEAD. */
  staged: boolean;
  /** Commits since the merge base of this ref and HEAD. */
  base?: string;
  /** Limit the check to this file (relative to the repository root, or absolute inside it). */
  file?: string;
  /** Path of the configuration; by default `.ai-guard.yml` in the repository root. */
  config?: string;
  approved: boolean;
  /**
   * Comma-separated labels of the merge request (GitLab's `CI_MERGE_REQUEST_LABELS`): the change is
   * approved if one of them is exactly `approval.label` of the configuration.
   */
  approvalLabels?: string;
  /**
   * The labels of the merge or pull request as a JSON array of strings (GitHub and Gitea allow commas in a
   * label name, so a comma-separated list could not tell `a,b` from `a` and `b`). Anything else is a usage error.
   */
  approvalLabelsJson?: string;
  format: OutputFormat;
  /**
   * Also write a GitLab Code Quality report to this path (relative to the current folder): always,
   * even when the check fails, and an empty one if the command cannot run (exit code 2).
   */
  codequality?: string;
  /** Do not run the project checks, only the rules on the diff. */
  noChecks?: boolean;
  /**
   * Internal, for the Claude Code hook: run the `checks.on_edit` commands only for this changed file
   * (path relative to the repository root). The rules on the diff still see the whole change.
   */
  checksFile?: string;
};

/** The structured result of a check: what `runCheck` prints, and what the hook filters. */
export type CheckOutcome = {
  report: Report;
  stats: { files: number; lines: number };
};

export type CheckDeps = {
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Defaults to the real git; tests replace it. */
  git?: Git;
  /** Defaults to `execFile`; tests replace it so that no process is started. */
  runProcess?: RunProcess;
};

export type CheckResult = {
  /** 0: passed. 1: there are errors. 2: usage, configuration or git error. */
  exitCode: 0 | 1 | 2;
  stdout: string;
  stderr: string;
};

/** An error the person can fix: it ends the command with exit code 2 and these lines. */
export class CheckFailure extends Error {
  constructor(readonly lines: string[]) {
    super(lines.join('\n'));
  }
}

const CONFIG_FILE = '.ai-guard.yml';

export { escapeControl } from './escape.js';

/** Whether `labels` (comma-separated) contains exactly `label`. Case matters: `Guard-Approved` is another label. */
function hasLabel(labels: string | undefined, label: string): boolean {
  return labels !== undefined && labels.split(',').some((candidate) => candidate.trim() === label);
}

/**
 * The labels given as a JSON array. An empty value means no labels (a variable that was not defined arrives
 * empty); anything that is not an array of strings is refused, since the doubt is never resolved by approving.
 */
function parseLabelsJson(value: string | undefined): string[] {
  if (value === undefined || value.trim() === '') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    parsed = undefined;
  }
  if (!Array.isArray(parsed) || !parsed.every((label): label is string => typeof label === 'string')) {
    throw new CheckFailure(['ai-guard: --approval-labels-json expects a JSON array of strings, such as \'["bug","guard-approved"]\'']);
  }
  return parsed;
}

/** A person approved if they said so with the flag or the variable, or labelled the merge request. */
function isApproved(options: CheckOptions, env: NodeJS.ProcessEnv, config: Config, jsonLabels: readonly string[]): boolean {
  return (
    options.approved ||
    /^true$/i.test(env['AI_GUARD_APPROVED'] ?? '') ||
    hasLabel(options.approvalLabels, config.approval.label) ||
    jsonLabels.includes(config.approval.label)
  );
}

function describeFinding(finding: Finding): string {
  const [first = '', ...details] = finding.message.split('\n');
  const location = finding.file === undefined ? '' : finding.line === undefined ? finding.file : `${finding.file}:${finding.line}`;
  const head = escapeControl([finding.severity, finding.rule, location, first].filter((part) => part !== '').join(' '));
  // What a tool printed goes below, indented: it can never look like a line of the report itself.
  return [head, ...details.map((line) => `    ${escapeControl(line)}`)].join('\n');
}

/**
 * The report as text lines, as one JSON object, or (`github`) as the text lines preceded by one workflow
 * annotation per finding. The summary line is always the last one.
 */
export function renderReport(report: Report, stats: CheckOutcome['stats'], format: OutputFormat): string {
  if (format === 'json') return `${JSON.stringify({ ok: report.ok, findings: report.findings, stats })}\n`;

  const lines = report.findings.map(describeFinding);
  const errors = report.findings.filter((finding) => finding.severity === 'error').length;
  lines.push(report.ok ? `ai-guard: passed (${stats.files} files, ${stats.lines} lines)` : `ai-guard: failed with ${errors} errors`);
  const annotations = format === 'github' ? toAnnotations(report.findings) : [];
  return `${[...annotations, ...lines].join('\n')}\n`;
}

/** What a command that could not run (exit code 2) prints, for an error thrown while checking. */
export function failureResult(error: unknown, format: OutputFormat): CheckResult {
  const lines = error instanceof CheckFailure ? error.lines : [`ai-guard: ${error instanceof Error ? error.message : String(error)}`];
  const stderr = `${lines.map(escapeControl).join('\n')}\n`;
  const stdout = format === 'json' ? `${JSON.stringify({ ok: false, error: lines.join('; ') })}\n` : '';
  return { exitCode: 2, stdout, stderr };
}

/**
 * Gets the diff, applies the configuration and runs the checks. Throws `CheckFailure` (or the error
 * of git) when it cannot do so: callers turn that into exit code 2, never into "passed".
 */
export async function collectReport(options: CheckOptions, deps: CheckDeps): Promise<CheckOutcome> {
  if (options.staged && options.base !== undefined) {
    throw new CheckFailure(['ai-guard: --staged and --base cannot be used together']);
  }
  if (options.base !== undefined && (options.base === '' || options.base.startsWith('-'))) {
    throw new CheckFailure([`ai-guard: invalid base ref "${options.base}"`]);
  }

  const jsonLabels = parseLabelsJson(options.approvalLabelsJson);

  const git = deps.git ?? createGit(deps.env);
  const root = await git.toplevel(deps.cwd);

  const configPath = options.config === undefined ? path.join(root, CONFIG_FILE) : path.resolve(deps.cwd, options.config);
  const loaded = await loadConfigFile(configPath);
  if (loaded.kind === 'missing') {
    throw new CheckFailure([
      options.config === undefined ? `ai-guard: No ${CONFIG_FILE} found (run "ai-guard init")` : `ai-guard: Config file not found: ${configPath}`,
    ]);
  }
  if (loaded.kind === 'unreadable') throw new CheckFailure([`ai-guard: Could not read ${configPath}: ${loaded.message}`]);
  if (!loaded.result.ok) {
    throw new CheckFailure(loaded.result.errors.map((error) => (error.path === '' ? `config: ${error.message}` : `config: ${error.path}: ${error.message}`)));
  }
  const config = loaded.result.config;

  let file: string | undefined;
  if (options.file !== undefined) {
    file = await toRepoPath(root, options.file);
    if (file === undefined) throw new CheckFailure([`ai-guard: File is outside the repository: ${options.file}`]);
  }

  let source: DiffSource = { kind: 'worktree' };
  if (options.staged) source = { kind: 'staged' };
  if (options.base !== undefined) {
    if (!(await git.verifyRef(root, options.base))) throw new CheckFailure([`ai-guard: Unknown base ref "${options.base}"`]);
    source = { kind: 'base', ref: options.base };
  }

  const diffText = await git.diff(root, source, file);
  const files = parseDiff(diffText);
  // Fail closed: output that is not empty but contains no file is not something to call "passed".
  if (files.length === 0 && diffText.trim() !== '') {
    throw new CheckFailure(['ai-guard: Could not understand the output of git diff']);
  }

  const diffReport = evaluate({ config, files, approved: isApproved(options, deps.env, config, jsonLabels) });
  const findings = [...diffReport.findings];

  if (options.noChecks !== true) {
    // Against a base the checks are the ones of CI; otherwise the ones for each edited file.
    const checkable = options.checksFile === undefined ? files : files.filter((file) => file.path === options.checksFile);
    const plan = planChecks(config, checkable, options.base === undefined ? 'edit' : 'ci');
    if (plan.length > 0) {
      if (blocksChecks(diffReport)) {
        findings.push({ rule: 'checks/skipped', severity: 'warning', message: 'checks not run because the change has blocking findings' });
      } else {
        findings.push(
          ...(await runChecks(plan, {
            cwd: root,
            timeoutSeconds: config.checks.timeout_seconds,
            env: deps.env,
            runProcess: deps.runProcess ?? runProcess,
          })),
        );
      }
    }
  }

  const report: Report = { ok: !findings.some((finding) => finding.severity === 'error'), findings };
  const stats = { files: files.length, lines: files.reduce((total, f) => total + f.additions + f.deletions, 0) };
  return { report, stats };
}

/**
 * Whether the report of the diff forbids running the project's commands. A tool run on a file with
 * a secret or on a never-read file could leak it into its logs. And a command comes from
 * `.ai-guard.yml`: if the change edits it and nobody approved that, the commands are the agent's own
 * words, so they are not run either.
 */
function blocksChecks(report: Report): boolean {
  return report.findings.some(
    (finding) =>
      finding.severity === 'error' &&
      (finding.rule === 'paths/never-read' ||
        finding.rule.startsWith('secrets/') ||
        (finding.rule === 'paths/protected' && finding.file !== undefined && path.posix.basename(finding.file) === CONFIG_FILE)),
  );
}

/**
 * `ai-guard check`: gets the diff with git, applies `.ai-guard.yml` and reports. It fails closed:
 * anything that prevents it from getting the diff or the configuration is exit code 2, never "passed".
 */
export async function runCheck(options: CheckOptions, deps: CheckDeps): Promise<CheckResult> {
  const reportFile = options.codequality === undefined ? undefined : path.resolve(deps.cwd, options.codequality);
  try {
    const { report, stats } = await collectReport(options, deps);
    // A report that cannot be written is an error: a pipeline must not look fine without its report.
    if (reportFile !== undefined) await writeCodeQuality(reportFile, report.findings);
    return { exitCode: report.ok ? 0 : 1, stdout: renderReport(report, stats, options.format), stderr: '' };
  } catch (error) {
    if (reportFile !== undefined) await writeCodeQuality(reportFile, []).catch(() => undefined);
    return failureResult(error, options.format);
  }
}
