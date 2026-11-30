import type { Config } from './config.js';
import type { ChangedFile } from './diff.js';

export type Severity = 'error' | 'warning';

export type Finding = {
  /** Stable identifier of the rule, such as `limits/max-files`. */
  rule: string;
  severity: Severity;
  /** Explanation for a person (or an agent). Must never repeat a secret. */
  message: string;
  file?: string;
  line?: number;
};

export type Report = {
  /** True if and only if there is no finding with severity `error`. */
  ok: boolean;
  findings: Finding[];
};

export type EvaluateInput = {
  config: Config;
  files: ChangedFile[];
  /** Whether a person approved the change. An agent must never be able to set this for itself. */
  approved: boolean;
};

export type Rule = (input: EvaluateInput) => Finding[];

// Plain comparison by UTF-16 code units: unlike localeCompare it does not depend on the machine's locale.
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Sorts the findings of one rule: findings without a file first, then by file, line, rule id and
 * message. Does not modify its argument.
 */
export function sortFindings(findings: readonly Finding[]): Finding[] {
  return [...findings].sort((a, b) => {
    if (a.file === undefined && b.file !== undefined) return -1;
    if (a.file !== undefined && b.file === undefined) return 1;
    return (
      compare(a.file ?? '', b.file ?? '') ||
      (a.line ?? 0) - (b.line ?? 0) ||
      compare(a.rule, b.rule) ||
      compare(a.message, b.message)
    );
  });
}
