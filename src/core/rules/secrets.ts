import type { EvaluateInput, Finding } from '../findings.js';
import { matchesAny } from '../paths.js';

type Detector = {
  /** Rule id of the finding. */
  rule: string;
  /** What was found, for the message. */
  label: string;
  pattern: RegExp;
  /** Show only a description, never any part of the match (a private key header says nothing useful). */
  hideMatch?: boolean;
};

/**
 * In order: on a line that matches several detectors the first one wins, so there is one finding
 * per line. The patterns have no `g` flag on purpose, so `exec` keeps no state between lines.
 */
const DETECTORS: readonly Detector[] = [
  {
    rule: 'secrets/private-key',
    label: 'private key block',
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    hideMatch: true,
  },
  { rule: 'secrets/aws-access-key', label: 'AWS access key', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  {
    rule: 'secrets/github-token',
    label: 'GitHub token',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{22,}\b/,
  },
  { rule: 'secrets/gitlab-token', label: 'GitLab token', pattern: /\bglpat-[A-Za-z0-9_-]{20,}\b/ },
  { rule: 'secrets/slack-token', label: 'Slack token', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
  { rule: 'secrets/llm-api-key', label: 'LLM API key', pattern: /\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}\b/ },
  {
    rule: 'secrets/generic-assignment',
    label: 'hardcoded credential',
    // A 16+ character value without spaces or braces: template values such as `{{ .Values.token }}` do not match.
    pattern: /(?:api[_-]?key|secret|token|passw(?:or)?d)["' ]*[:=]["' ]*[A-Za-z0-9_\-+/]{16,}/i,
  },
];

const VISIBLE_CHARS = 4;

/** The first characters of what matched followed by `****`: enough to recognise it, not to use it. */
function mask(match: string): string {
  return `${match.slice(0, VISIBLE_CHARS)}****`;
}

/** A whole PEM block, or everything from its header to the end of the text if the block is cut off. */
const PRIVATE_KEY_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;

/**
 * Replaces every secret the detectors recognize in `text` with its masked form (`ghp_****`), and a
 * private key block, body included, with `[private key block]`. For text that is not a diff, such as
 * the output of a tool: it is masked as a whole, before any cutting, so a secret cannot be left half
 * visible at the edge of a truncated text.
 */
export function maskSecrets(text: string): string {
  let masked = text.replace(PRIVATE_KEY_BLOCK, '[private key block]');
  for (const detector of DETECTORS) {
    if (detector.hideMatch === true) continue;
    const global = new RegExp(detector.pattern.source, `${detector.pattern.flags}g`);
    masked = masked.replace(global, mask);
  }
  return masked;
}

function detect(text: string): { detector: Detector; match: string } | undefined {
  for (const detector of DETECTORS) {
    const match = detector.pattern.exec(text);
    if (match) return { detector, match: match[0] };
  }
  return undefined;
}

/**
 * `secrets/<type>`: looks for secrets in the lines a change adds. Deleted lines and binary files are
 * not scanned. The finding never repeats the line or the whole secret, since reports end up in CI
 * logs and in the agent's context. There is no inline marker to skip a line, because the agent
 * could write it itself: exclusions live in `secrets.ignore`, which is part of the protected config.
 */
export function secretsRule({ config, files }: EvaluateInput): Finding[] {
  if (!config.secrets.enabled) return [];

  const findings: Finding[] = [];
  for (const file of files) {
    if (file.binary || matchesAny(file.path, config.secrets.ignore)) continue;
    for (const { line, text } of file.addedLines) {
      const found = detect(text);
      if (found === undefined) continue;
      const { detector, match } = found;
      findings.push({
        rule: detector.rule,
        severity: 'error',
        file: file.path,
        line,
        message: detector.hideMatch === true ? `${detector.label} detected` : `${detector.label} detected (${mask(match)})`,
      });
    }
  }
  return findings;
}
