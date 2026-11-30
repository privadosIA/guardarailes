import { parseDocument } from 'yaml';
import { z } from 'zod';

export type CheckCommand = { run: string; fail_on_output: boolean };

export type Config = {
  version: 1;
  limits: { max_files: number; max_lines: number; ignore: string[] };
  protected: string[];
  never_read: string[];
  secrets: { enabled: boolean; ignore: string[] };
  checks: {
    on_edit: Record<string, CheckCommand[]>;
    ci: CheckCommand[];
    timeout_seconds: number;
  };
  approval: { label: string };
};

export type ConfigError = { path: string; message: string };

export type ParseConfigResult = { ok: true; config: Config } | { ok: false; errors: ConfigError[] };

const MAX_TIMEOUT_SECONDS = 3600;

const nonEmpty = z.string().refine((value) => value.trim() !== '', 'must not be empty');
const globList = z.array(nonEmpty).default([]);
const positiveInt = z.number().int().positive();

// A command may be written as a plain string; normalize it to the object form before validating.
const commandSchema = z.preprocess(
  (value) => (typeof value === 'string' ? { run: value } : value),
  z.strictObject({
    run: nonEmpty,
    fail_on_output: z.boolean().default(false),
  }),
);

// `secrets: true|false` is shorthand for `{ enabled: true|false }`.
const secretsSchema = z.preprocess(
  (value) => (typeof value === 'boolean' ? { enabled: value } : value),
  z.strictObject({
    enabled: z.boolean().default(true),
    ignore: globList,
  }),
);

// In CI there is no single changed file, so the per-file placeholders make no sense.
const ciCommandSchema = commandSchema.refine(
  (command) => !/\{(?:file|dir)\}/.test((command as CheckCommand).run),
  '{file} and {dir} are not available in checks.ci',
);

const configSchema = z.strictObject({
  version: z.literal(1).default(1),
  limits: z
    .strictObject({
      max_files: positiveInt.default(15),
      max_lines: positiveInt.default(400),
      ignore: globList,
    })
    .prefault({}),
  protected: globList,
  never_read: globList,
  secrets: secretsSchema.prefault({}),
  checks: z
    .strictObject({
      on_edit: z.record(nonEmpty, z.array(commandSchema)).default({}),
      ci: z.array(ciCommandSchema).default([]),
      timeout_seconds: positiveInt.max(MAX_TIMEOUT_SECONDS).default(120),
    })
    .prefault({}),
  approval: z
    .strictObject({
      // GitLab separates labels with commas, so a comma in the label could never match.
      label: nonEmpty.refine((label) => !label.includes(','), 'must not contain commas').default('guard-approved'),
    })
    .prefault({}),
});

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Formats a path as `checks.on_edit["*.go"][0]`. */
function formatPath(path: readonly PropertyKey[]): string {
  let result = '';
  for (const segment of path) {
    if (typeof segment === 'number') {
      result += `[${segment}]`;
    } else {
      const key = String(segment);
      result += IDENTIFIER.test(key) ? `${result === '' ? '' : '.'}${key}` : `[${JSON.stringify(key)}]`;
    }
  }
  return result;
}

function fromZodIssues(issues: readonly z.core.$ZodIssue[]): ConfigError[] {
  const errors: ConfigError[] = [];
  for (const issue of issues) {
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) {
        errors.push({ path: formatPath([...issue.path, key]), message: `unknown key "${key}"` });
      }
    } else {
      errors.push({ path: formatPath(issue.path), message: issue.message });
    }
  }
  return errors;
}

function fail(message: string): { ok: false; errors: ConfigError[] } {
  return { ok: false, errors: [{ path: '', message }] };
}

/**
 * Turns the text of an `.ai-guard.yml` into a complete configuration, or into the list of
 * everything that is wrong with it. Never throws.
 */
export function parseConfig(text: string): ParseConfigResult {
  try {
    const document = parseDocument(text, { uniqueKeys: true });
    if (document.errors.length > 0) {
      return {
        ok: false,
        errors: document.errors.map((error) => ({
          path: '',
          message: `invalid YAML: ${(error.message.split('\n')[0] ?? error.message).replace(/:$/, '')}`,
        })),
      };
    }

    const value: unknown = document.toJS();
    // An empty file, or one with only comments, parses to null: all defaults apply.
    const root = value ?? {};
    if (typeof root !== 'object' || Array.isArray(root)) {
      return fail('the configuration must be a mapping of keys to values');
    }

    const result = configSchema.safeParse(root);
    if (!result.success) {
      return { ok: false, errors: fromZodIssues(result.error.issues) };
    }
    return { ok: true, config: result.data as Config };
  } catch (error) {
    return fail(`could not parse the configuration: ${error instanceof Error ? error.message : String(error)}`);
  }
}
