export { parseConfig } from './config.js';
export type { CheckCommand, Config, ConfigError, ParseConfigResult } from './config.js';
export { parseDiff, unquoteGitPath } from './diff.js';
export type { ChangedFile } from './diff.js';
export { evaluate } from './evaluate.js';
export type { EvaluateInput, Finding, Report, Rule, Severity } from './findings.js';
export { firstMatch, matchesAny } from './paths.js';
export { ALWAYS_PROTECTED, pathPolicy } from './rules/paths.js';
export type { PathPolicy } from './rules/paths.js';
