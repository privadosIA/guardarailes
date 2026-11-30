import type { Finding } from '../core/index.js';
import { escapeControl } from './escape.js';

/**
 * Workflow commands are lines of the log that start with `::`. What follows the command is data, and in
 * it a line break would end the command and let the rest start another one, so `%`, `\r` and `\n` are
 * written as `%25`, `%0D` and `%0A`. Any other control character is written as text.
 */
export function escapeData(text: string): string {
  return escapeControl(text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A'));
}

/** The same for a property (`file=...`, `title=...`), where `:` and `,` also have a meaning. */
export function escapeProperty(text: string): string {
  return escapeData(text).replace(/:/g, '%3A').replace(/,/g, '%2C');
}

/**
 * One annotation per finding, as a single line each: `::error` for an error and `::warning` for a warning,
 * with the file and the line when the finding has them and the rule as title. GitHub shows them on the pull
 * request; where they are not understood (Gitea) they are just lines of the log.
 */
export function toAnnotations(findings: readonly Finding[]): string[] {
  return findings.map((finding) => {
    const properties = [
      ...(finding.file === undefined ? [] : [`file=${escapeProperty(finding.file)}`]),
      ...(finding.file === undefined || finding.line === undefined ? [] : [`line=${finding.line}`]),
      `title=${escapeProperty(finding.rule)}`,
    ];
    return `::${finding.severity === 'error' ? 'error' : 'warning'} ${properties.join(',')}::${escapeData(finding.message)}`;
  });
}
