import type { Config } from '../config.js';
import type { ChangedFile } from '../diff.js';
import type { EvaluateInput, Finding } from '../findings.js';
import { firstMatch } from '../paths.js';

/**
 * Always protected, even if `protected` does not list them. Without this an agent could switch off
 * every guardrail by editing the configuration. The pattern has no slash, so it also covers a
 * configuration file in a subfolder.
 */
export const ALWAYS_PROTECTED: readonly string[] = ['.ai-guard.yml'];

export type PathPolicy = {
  access: 'never-read' | 'protected' | 'free';
  /** The pattern that matched; absent when the path is free. */
  pattern?: string;
};

/**
 * What a path is subject to: `never-read` (must not be read or committed), `protected` (changes
 * need approval) or `free`. `never-read` wins over `protected`. A path outside the repository is
 * `free`: it is up to the caller to decide what to do with it.
 */
export function pathPolicy(config: Config, path: string): PathPolicy {
  const neverRead = firstMatch(path, config.never_read);
  if (neverRead !== undefined) return { access: 'never-read', pattern: neverRead };

  const protectedPattern = firstMatch(path, [...config.protected, ...ALWAYS_PROTECTED]);
  if (protectedPattern !== undefined) return { access: 'protected', pattern: protectedPattern };

  return { access: 'free' };
}

/** `paths/never-read`: a file that must not be read or committed is part of the change. */
export function neverReadRule({ config, files }: EvaluateInput): Finding[] {
  const findings: Finding[] = [];
  for (const file of files) {
    // Only a file that exists after the change counts: deleting one that was committed by mistake
    // must stay possible, and it would otherwise never get past this rule (approval does not lift it).
    if (file.newPath === null) continue;
    const pattern = firstMatch(file.newPath, config.never_read);
    if (pattern === undefined) continue;
    findings.push({
      rule: 'paths/never-read',
      severity: 'error',
      file: file.path,
      message: `${describeChange(file, file.newPath)} (never_read: ${pattern})`,
    });
  }
  return findings;
}

/** `paths/protected`: a protected file changed and nobody approved the change. */
export function protectedRule({ config, files, approved }: EvaluateInput): Finding[] {
  if (approved) return [];
  const patterns = [...config.protected, ...ALWAYS_PROTECTED];

  const findings: Finding[] = [];
  for (const file of files) {
    // Both paths count: a rename or a deletion is a change to the protected file too.
    const matched = [file.oldPath, file.newPath]
      .filter((path): path is string => path !== null)
      .map((path) => ({ path, pattern: firstMatch(path, patterns) }))
      .find((candidate) => candidate.pattern !== undefined);
    if (matched === undefined) continue;
    findings.push({
      rule: 'paths/protected',
      severity: 'error',
      file: file.path,
      message: `${describeChange(file, matched.path)} (protected: ${matched.pattern})`,
    });
  }
  return findings;
}

/** Short description of what happened to the file, from the point of view of the path that matched. */
function describeChange(file: ChangedFile, matchedPath: string): string {
  switch (file.status) {
    case 'added':
      return 'added';
    case 'deleted':
      return 'deleted';
    case 'renamed':
      return matchedPath === file.oldPath ? `renamed from ${matchedPath}` : `renamed to ${matchedPath}`;
    default:
      return 'modified';
  }
}
