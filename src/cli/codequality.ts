import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Finding } from '../core/index.js';

/** An entry of a GitLab Code Quality report (the subset of the format that GitLab shows in a merge request). */
export type CodeQualityIssue = {
  description: string;
  check_name: string;
  fingerprint: string;
  severity: 'major' | 'minor';
  location: { path: string; lines: { begin: number } };
};

/** Where a finding without a file is shown: the configuration is what defines the rules. */
const FALLBACK_PATH = '.ai-guard.yml';

/**
 * One entry per finding. The fingerprint is a hash of what identifies the finding (rule, place and
 * message), so the same finding has the same fingerprint in every pipeline and GitLab can tell what
 * is new in a merge request.
 */
export function toCodeQuality(findings: readonly Finding[]): CodeQualityIssue[] {
  return findings.map((finding) => {
    const file = finding.file ?? FALLBACK_PATH;
    const begin = finding.line ?? 1;
    const fingerprint = createHash('sha256').update([finding.rule, file, String(begin), finding.message].join('\0')).digest('hex');
    return {
      description: finding.message,
      check_name: finding.rule,
      fingerprint,
      severity: finding.severity === 'error' ? 'major' : 'minor',
      location: { path: file, lines: { begin } },
    };
  });
}

/** Writes the report, creating the folder if needed. */
export async function writeCodeQuality(file: string, findings: readonly Finding[]): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(toCodeQuality(findings), null, 2)}\n`);
}
