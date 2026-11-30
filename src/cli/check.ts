import path from 'node:path';
import { loadConfigFile } from '../adapters/config-file.js';
import { createGit, toRepoPath, type DiffSource, type Git } from '../adapters/git.js';
import { evaluate, parseDiff, type Finding, type Report } from '../core/index.js';

export type OutputFormat = 'text' | 'json';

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
  format: OutputFormat;
};

export type CheckDeps = {
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Defaults to the real git; tests replace it. */
  git?: Git;
};

export type CheckResult = {
  /** 0: passed. 1: there are errors. 2: usage, configuration or git error. */
  exitCode: 0 | 1 | 2;
  stdout: string;
  stderr: string;
};

/** An error the person can fix: it ends the command with exit code 2 and these lines. */
class CheckFailure extends Error {
  constructor(readonly lines: string[]) {
    super(lines.join('\n'));
  }
}

const CONFIG_FILE = '.ai-guard.yml';

/**
 * Paths and messages come from the repository, which is untrusted, and the output is read by an
 * agent: a file name with a line break must not be able to fake an `ai-guard: passed` line.
 */
function escapeControl(text: string): string {
  let escaped = '';
  for (const char of text) {
    const code = char.codePointAt(0) as number;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
      escaped += `\\x${code.toString(16).padStart(2, '0')}`;
    } else if (code === 0x2028 || code === 0x2029 || (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)) {
      // Line and paragraph separators and text-direction controls: they also change what a reader sees.
      escaped += `\\u${code.toString(16).padStart(4, '0')}`;
    } else {
      escaped += char;
    }
  }
  return escaped;
}

function isApproved(options: CheckOptions, env: NodeJS.ProcessEnv): boolean {
  return options.approved || /^true$/i.test(env['AI_GUARD_APPROVED'] ?? '');
}

function describeFinding(finding: Finding): string {
  const location = finding.file === undefined ? '' : finding.line === undefined ? finding.file : `${finding.file}:${finding.line}`;
  return escapeControl([finding.severity, finding.rule, location, finding.message].filter((part) => part !== '').join(' '));
}

function render(report: Report, stats: { files: number; lines: number }, format: OutputFormat): string {
  if (format === 'json') return `${JSON.stringify({ ok: report.ok, findings: report.findings, stats })}\n`;

  const lines = report.findings.map(describeFinding);
  const errors = report.findings.filter((finding) => finding.severity === 'error').length;
  lines.push(report.ok ? `ai-guard: passed (${stats.files} files, ${stats.lines} lines)` : `ai-guard: failed with ${errors} errors`);
  return `${lines.join('\n')}\n`;
}

function failure(lines: string[], format: OutputFormat): CheckResult {
  const stderr = `${lines.map(escapeControl).join('\n')}\n`;
  const stdout = format === 'json' ? `${JSON.stringify({ ok: false, error: lines.join('; ') })}\n` : '';
  return { exitCode: 2, stdout, stderr };
}

async function check(options: CheckOptions, deps: CheckDeps): Promise<CheckResult> {
  if (options.staged && options.base !== undefined) {
    throw new CheckFailure(['ai-guard: --staged and --base cannot be used together']);
  }
  if (options.base !== undefined && (options.base === '' || options.base.startsWith('-'))) {
    throw new CheckFailure([`ai-guard: invalid base ref "${options.base}"`]);
  }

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

  const report = evaluate({ config, files, approved: isApproved(options, deps.env) });
  const stats = { files: files.length, lines: files.reduce((total, f) => total + f.additions + f.deletions, 0) };
  return { exitCode: report.ok ? 0 : 1, stdout: render(report, stats, options.format), stderr: '' };
}

/**
 * `ai-guard check`: gets the diff with git, applies `.ai-guard.yml` and reports. It fails closed:
 * anything that prevents it from getting the diff or the configuration is exit code 2, never "passed".
 */
export async function runCheck(options: CheckOptions, deps: CheckDeps): Promise<CheckResult> {
  try {
    return await check(options, deps);
  } catch (error) {
    if (error instanceof CheckFailure) return failure(error.lines, options.format);
    return failure([`ai-guard: ${error instanceof Error ? error.message : String(error)}`], options.format);
  }
}
