import { sortFindings, type EvaluateInput, type Report, type Rule } from './findings.js';
import { limitsRule } from './rules/limits.js';
import { neverReadRule, protectedRule } from './rules/paths.js';
import { secretsRule } from './rules/secrets.js';

/** The rules, in the order their findings appear in a report: the most serious first. */
export const RULES: readonly Rule[] = [neverReadRule, protectedRule, secretsRule, limitsRule];

/** Runs `rules` and builds the report. Findings are ordered by rule, then file, then line. */
export function runRules(input: EvaluateInput, rules: readonly Rule[]): Report {
  const findings = rules.flatMap((rule) => sortFindings(rule(input)));
  return { ok: !findings.some((finding) => finding.severity === 'error'), findings };
}

/** Applies every rule to a change and returns the report. Pure: same input, same report. */
export function evaluate(input: EvaluateInput): Report {
  return runRules(input, RULES);
}
