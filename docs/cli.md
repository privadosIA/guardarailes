# CLI

```sh
ai-guard check [--staged | --base <ref>] [--file <path>] [--config <path>]
               [--approved | --approval-labels <list> | --approval-labels-json <json>]
               [--codequality <path>] [--no-checks] [--format text|json|github]
```

`ai-guard check` gets the diff with git, applies the `.ai-guard.yml` of the repository and reports.
It is the one command behind every entry point: only the origin of the diff changes.

| Origin | Option | What is checked |
| --- | --- | --- |
| Agent, while it works | (none) | The working tree and the index against `HEAD`, including new files that git does not ignore |
| Pre-commit | `--staged` | Only what is staged |
| CI, merge request | `--base <ref>` | The commits since the merge base of `<ref>` and `HEAD` |

- `--file <path>` limits the check to one file inside the chosen origin. The path is relative to the
  repository root, or absolute inside the repository.
- `--config <path>` uses another configuration (relative to the current folder). By default it is
  `.ai-guard.yml` in the repository root, and it is required.
- `--approval-labels <list>` takes the labels of a merge request, separated by commas (GitLab's
  `CI_MERGE_REQUEST_LABELS`), and approves the change if one of them is **exactly** `approval.label`
  of the configuration. It combines with `--approved` and `AI_GUARD_APPROVED` (any of them approves).
- `--approval-labels-json <json>` is the same with the labels as a **JSON array of strings**, such as
  `'["bug","guard-approved"]'`. It is the form the GitHub and Gitea workflow uses. With a list separated by
  commas, a label whose name contains a comma would be read as two labels, one of them the approval label;
  with an array it is always one label, and it does not approve. (GitHub does not allow a comma in a label
  name; Gitea does, checked on 1.24.5, so there it is a real attack.)
  An empty value means no labels; anything that is not an array of strings is exit code `2`, because a
  doubt is never resolved by approving.
- `--codequality <path>` also writes a [GitLab Code Quality](gitlab.md) report to `<path>`: one
  entry per finding, written even when the check fails, and an empty list when the command cannot run
  (exit code `2`). If the report cannot be written, that is an error too.
- `--no-checks` does not run the commands of `checks`, only the rules on the diff (see
  [Running the project checks](rules.md#running-the-project-checks)).
- `--approved`, or the environment variable `AI_GUARD_APPROVED=true` (any case, nothing else counts),
  says a person approved the change. It lifts `paths/protected` but never `paths/never-read` or a
  secret. `--staged` and `--base` cannot be combined.
- `--format json` prints one JSON object, `{"ok", "findings", "stats": {"files", "lines"}}`, instead of
  one line per finding.
- `--format github` prints the usual text lines **and**, before them, one workflow annotation per finding:
  `::error file=src/a.ts,line=3,title=secrets/github-token::GitHub token detected (ghp_****)`, or
  `::warning` for a warning. GitHub shows them on the pull request; Gitea leaves them as lines of the log.
  The data is escaped as the format asks (`%`, line breaks, and in the file and title also `:` and `,`),
  so a file name or a message cannot end the command and start another one.

Text output is one line per finding, `<severity> <rule> <file>:<line> <message>`, followed by
`ai-guard: passed (N files, M lines)` or `ai-guard: failed with K errors`.

| Exit code | Meaning |
| --- | --- |
| `0` | The change passed |
| `1` | There are findings with severity `error` |
| `2` | Usage, configuration or git error |

It **fails closed**: if git cannot be run, the base ref does not exist (or starts with `-`), the
configuration is missing or invalid, or git prints something that is not a diff, the exit code is `2`.
It never reports "passed" because it could not look. Errors of the configuration are listed one per
line as `config: <path>: <message>`.

Things worth knowing:

- **Commit your `.ai-guard.yml`.** It is always protected, so a new, uncommitted one is itself a
  `paths/protected` finding until a person approves it.
- File names and messages come from the repository, so control characters in them (line breaks,
  escape sequences) are printed escaped (`\x0a`). A file name cannot fake a `passed` line.
- git is run with fixed options (`--no-ext-diff`, `--no-textconv`, explicit `a/` and `b/` prefixes),
  so a user's or a repository's git configuration does not change what is checked or run a program.
- The check never reads the agent's claim of approval from anywhere but the flag and the variable.
  An agent can pass `--approved` to its own run, but that only changes its own output: the hard
  gate is the CI job, where approval comes from a merge request label.

## Pre-commit

With ai-guard installed and in your `PATH`, a plain git hook is enough:

```sh
#!/bin/sh
# .git/hooks/pre-commit (make it executable)
exec ai-guard check --staged
```

or, with the [pre-commit](https://pre-commit.com) framework:

```yaml
repos:
  - repo: local
    hooks:
      - id: ai-guard
        name: ai-guard
        entry: ai-guard check --staged
        language: system
        pass_filenames: false
        always_run: true
```
