import path from 'node:path';
import { runChecks, runProcess } from '../../adapters/run-checks.js';
import { evaluate, maskSecrets, parseDiff, planChecks, type ChangedFile, type Finding } from '../../core/index.js';
import { loadConfig, type ToolContext, type ToolResponse } from './common.js';

/** The largest patch accepted, in bytes. */
export const MAX_PATCH_BYTES = 1024 * 1024;
const MAX_ERROR_CHARS = 2000;

function patchFinding(rule: string, message: string, file?: string): Finding {
  return { rule, severity: 'error', message, ...(file === undefined ? {} : { file }) };
}

/** A refusal: nothing was written. */
function reject(findings: Finding[]): ToolResponse {
  return { isError: true, body: { applied: false, findings } };
}

function hasControlCharacter(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) as number;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Why a path of a patch is not acceptable, or undefined if it is. Only a path that stays inside the
 * repository, is written in its normal form (so the patterns of the rules see the same name that git
 * writes to) and is not part of `.git` can be touched.
 */
function pathProblem(file: string): string | undefined {
  if (file === '') return 'empty path';
  if (file.startsWith('/')) return 'absolute path';
  if (file.includes('\\')) return 'backslash in the path';
  if (hasControlCharacter(file)) return 'control character in the path';
  const segments = file.split('/');
  if (segments.includes('..')) return 'path that leaves the repository';
  if (segments.some((segment) => segment.toLowerCase() === '.git')) return 'path inside .git';
  if (path.posix.normalize(file) !== file) return 'path that is not in its normal form';
  return undefined;
}

/** The files of the working tree that already changed, plus those of the patch; a file in both counts once. */
function combine(current: readonly ChangedFile[], patch: readonly ChangedFile[]): ChangedFile[] {
  const byPath = new Map<string, ChangedFile>();
  for (const file of current) byPath.set(file.path, file);
  for (const file of patch) {
    const existing = byPath.get(file.path);
    byPath.set(
      file.path,
      existing === undefined ? file : { ...existing, additions: existing.additions + file.additions, deletions: existing.deletions + file.deletions },
    );
  }
  return [...byPath.values()];
}

const trim = (text: string): string => maskSecrets(text).slice(-MAX_ERROR_CHARS);

/**
 * `apply_patch`: applies a unified diff only if it follows every rule, and then reports the edit checks
 * of the files it touched. It is closed by default: whatever it cannot vouch for, it does not write.
 *
 * Before writing anything it refuses a patch that is empty, too large, has paths outside the
 * repository, in `.git` or in an unusual form, touches a path that git would read differently than
 * ai-guard did, differs only in case from a tracked file, breaks a rule about paths or secrets
 * (never approved: a person makes those changes), pushes the limits over the edge together with the
 * changes already in the working tree, or does not apply. It never reverts a patch whose checks fail:
 * the agent fixes it with another one.
 */
export async function applyPatch(args: { patch: string }, ctx: ToolContext): Promise<ToolResponse> {
  const { patch } = args;
  if (Buffer.byteLength(patch) > MAX_PATCH_BYTES) {
    return reject([patchFinding('patch/too-large', `the patch is larger than ${MAX_PATCH_BYTES} bytes`)]);
  }

  const loaded = await loadConfig(ctx);
  if ('response' in loaded) return loaded.response;
  const { config } = loaded;

  const files = parseDiff(patch);
  if (files.length === 0) {
    return reject([patchFinding('patch/empty', patch.trim() === '' ? 'the patch is empty' : 'no file was found in it: it is not a git unified diff')]);
  }

  // 1. Every path that ai-guard sees in the patch must be acceptable.
  const seen = new Set(files.flatMap((file) => [file.oldPath, file.newPath]).filter((entry): entry is string => entry !== null));
  const invalid: Finding[] = [];
  for (const entry of seen) {
    const problem = pathProblem(entry);
    if (problem !== undefined) invalid.push(patchFinding('patch/invalid-path', `${problem}: ${JSON.stringify(entry)}`, entry));
  }
  if (invalid.length > 0) return reject(invalid);

  // 2. The files git says it would touch must be the files ai-guard saw: otherwise a patch could show
  // one thing to the rules and do another.
  let gitPaths: string[];
  try {
    gitPaths = await ctx.git.patchPaths(ctx.root, patch);
  } catch (error) {
    return reject([patchFinding('patch/apply-failed', trim(error instanceof Error ? error.message : String(error)))]);
  }
  for (const entry of gitPaths) {
    if (seen.has(entry)) continue;
    const problem = pathProblem(entry);
    invalid.push(
      patchFinding('patch/invalid-path', `git would touch ${JSON.stringify(entry)}, which the patch does not show${problem === undefined ? '' : ` (${problem})`}`, entry),
    );
  }
  if (invalid.length > 0) return reject(invalid);

  // A filesystem that ignores case (macOS, Windows) would write `GO.MOD` into `go.mod`, past the patterns.
  const tracked = new Map<string, string>();
  for (const entry of await ctx.git.trackedPaths(ctx.root)) tracked.set(entry.toLowerCase(), entry);
  const sameFileOtherCase = [...seen].filter((entry) => {
    const existing = tracked.get(entry.toLowerCase());
    return existing !== undefined && existing !== entry;
  });
  if (sameFileOtherCase.length > 0) {
    return reject(
      sameFileOtherCase.map((entry) =>
        patchFinding('patch/invalid-path', `${JSON.stringify(entry)} differs only in case from the tracked file ${JSON.stringify(tracked.get(entry.toLowerCase()))}`, entry),
      ),
    );
  }

  // Rules about paths and secrets look at what the patch changes; the limits at the whole change.
  const patchReport = evaluate({ config, files, approved: false });
  const current = parseDiff(await ctx.git.diff(ctx.root, { kind: 'worktree' }));
  const limitsReport = evaluate({ config, files: combine(current, files), approved: false });
  const findings: Finding[] = [
    ...patchReport.findings
      .filter((finding) => !finding.rule.startsWith('limits/'))
      .map((finding) => (finding.rule === 'paths/protected' ? { ...finding, message: `${finding.message}; ask a person to make this change` } : finding)),
    ...limitsReport.findings.filter((finding) => finding.rule.startsWith('limits/')),
  ];
  if (findings.some((finding) => finding.severity === 'error')) return reject(findings);

  const check = await ctx.git.applyPatch(ctx.root, patch, 'check');
  if (!check.ok) return reject([patchFinding('patch/apply-failed', trim(check.error))]);
  const applied = await ctx.git.applyPatch(ctx.root, patch, 'apply');
  if (!applied.ok) return reject([patchFinding('patch/apply-failed', trim(applied.error))]);

  const checks = await runChecks(planChecks(config, files, 'edit'), {
    cwd: ctx.root,
    timeoutSeconds: config.checks.timeout_seconds,
    env: ctx.env,
    runProcess: ctx.runProcess ?? runProcess,
  });
  return { isError: false, body: { applied: true, report: { ok: !checks.some((finding) => finding.severity === 'error'), findings: checks } } };
}

