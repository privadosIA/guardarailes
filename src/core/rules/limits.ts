import type { ChangedFile } from '../diff.js';
import type { EvaluateInput, Finding } from '../findings.js';
import { matchesAny } from '../paths.js';

/**
 * A file is left out of the count only if every path it has matches `limits.ignore`. Checking the
 * old path too means a file cannot be renamed to an ignored name (`package-lock.json`) to hide.
 */
function isIgnored(file: ChangedFile, ignore: readonly string[]): boolean {
  return [file.oldPath, file.newPath].every((path) => path === null || matchesAny(path, ignore));
}

/** `limits/max-files` and `limits/max-lines`: keeps a change small enough for a person to review. */
export function limitsRule({ config, files }: EvaluateInput): Finding[] {
  const counted = files.filter((file) => !isIgnored(file, config.limits.ignore));
  const lines = counted.reduce((total, file) => total + file.additions + file.deletions, 0);

  const findings: Finding[] = [];
  if (counted.length > config.limits.max_files) {
    findings.push({
      rule: 'limits/max-files',
      severity: 'error',
      message: `${counted.length} files changed, max ${config.limits.max_files}`,
    });
  }
  if (lines > config.limits.max_lines) {
    findings.push({
      rule: 'limits/max-lines',
      severity: 'error',
      message: `${lines} lines changed, max ${config.limits.max_lines}`,
    });
  }
  return findings;
}
