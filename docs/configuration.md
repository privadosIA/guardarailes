# Configuration

Each repository has one `.ai-guard.yml`. The parser (`parseConfig` in `src/core/`) is strict:
unknown keys, wrong types and out-of-range values are errors, never silently ignored or coerced, and
all errors are reported at once with the path of each (for example `limits.max_line` or
`checks.on_edit["*.go"][0]`). An empty file, or one with only comments, is valid: every key has a
default. The rules that read it are described in [Rules](rules.md).

| Key | Default | Meaning |
| --- | --- | --- |
| `version` | `1` | Schema version. Only `1` is accepted. |
| `limits.max_files` | `15` | Maximum number of changed files (positive integer). |
| `limits.max_lines` | `400` | Maximum number of changed lines (positive integer). |
| `limits.ignore` | `[]` | Globs excluded from the limits, such as generated files. |
| `protected` | `[]` | Globs of files that need human approval to change. |
| `never_read` | `[]` | Globs of files that must not be read or committed. |
| `secrets.enabled` | `true` | Turns secret detection on or off. |
| `secrets.ignore` | `[]` | Globs excluded from secret detection, such as test fixtures. |
| `checks.on_edit` | `{}` | Map of glob to commands run after a matching file is edited. |
| `checks.ci` | `[]` | Commands run in CI. They cannot use `{file}` or `{dir}`. |
| `checks.timeout_seconds` | `120` | Time limit per command (1 to 3600). |
| `approval.label` | `guard-approved` | Merge request label that counts as human approval. No commas. |

Short forms:

- `secrets: false` is the same as `secrets: { enabled: false }`.
- A command can be a string, `"go vet ./..."`, or an object, `{ run: "...", fail_on_output: true }`.
  `fail_on_output` (default `false`) makes any output from the command count as a failure.
- In `checks.on_edit` commands, `{file}` is the edited file and `{dir}` is its directory.

## Check commands

The commands in `checks` are planned by `planChecks` and are never run through a shell:

- **No shell.** A command is split on whitespace into a program and its arguments, and run directly.
  Quotes, pipes, `&&`, `$VAR` and redirections have no special meaning. If you need a pipeline, write
  a script in your repository and call it: `scripts/check.sh {file}`.
- **A path is always one argument.** The command is split first and `{file}` and `{dir}` are replaced
  afterwards, so a file named `a b.go` or `x;rm -rf ~.go` is a single argument of the program you
  configured and can never become a second command.
- **A path never looks like an option.** If a value of `{file}` or `{dir}` that starts a word would
  begin with `-`, it gets a `./` in front (`--exec=evil.go` becomes `./--exec=evil.go`).
- **A file never chooses the program.** A command whose first word contains `{file}` or `{dir}` is
  not run.
- **`{dir}` is `.` for a file in the root**, so `go vet ./{dir}` becomes `go vet ./.`, which Go
  accepts.
- **No duplicates.** Commands that end up identical are run once: `go vet ./{dir}` for two files in
  the same folder runs a single time.
- **`on_edit`** runs for each changed file that is not deleted or binary and matches the glob, in path
  order. **`ci`** commands run after the per-file commands, once, and cannot use `{file}` or `{dir}`.
- **`fail_on_output: true`** makes any output of the command a failure even if it exits with 0. It
  suits tools such as `gofmt -l` that print the files they would change.

Example, for a Go project (also used as a test fixture in `test/fixtures/`):

```yaml
version: 1

limits:
  max_files: 15
  max_lines: 400
  ignore:
    - go.sum

protected:
  - go.mod
  - go.sum
  - .github/**
  - .gitlab-ci.yml
  - api/openapi.yaml

never_read:
  - .env
  - .env.*
  - data/**

secrets:
  enabled: true
  ignore:
    - test/fixtures/**

checks:
  on_edit:
    "*.go":
      - run: gofmt -l {file}
        fail_on_output: true
      - go vet ./{dir}
  ci:
    - go vet ./...
    - go test ./internal/architecture
  timeout_seconds: 120

approval:
  label: guard-approved
```

Nothing in ai-guard depends on the language of the project: the commands in `checks` are plain
text and can be anything your repository runs.
