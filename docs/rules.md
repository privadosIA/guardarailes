# Rules

`evaluate` applies every rule to a change and returns a report: a list of findings and `ok`, which
is true only if no finding has severity `error`. A finding has a stable rule id, a severity, a
message for a person and, when it refers to one, a file and a line. Findings are always in the same
order (rule, then file, then line), so the same change gives the same report.

| Rule id | Severity | Blocks when | Status |
| --- | --- | --- | --- |
| `limits/max-files` | error | More files changed than `limits.max_files` | available |
| `limits/max-lines` | error | Added plus deleted lines exceed `limits.max_lines` | available |
| `paths/never-read` | error | A never-read file is added, modified or renamed onto (approval does not lift it) | available |
| `paths/protected` | error | A protected file is changed, renamed or deleted without approval | available |
| `secrets/private-key` | error | An added line starts a private key block | available |
| `secrets/aws-access-key` | error | An added line contains an AWS access key id | available |
| `secrets/github-token` | error | An added line contains a GitHub token | available |
| `secrets/gitlab-token` | error | An added line contains a GitLab token | available |
| `secrets/slack-token` | error | An added line contains a Slack token | available |
| `secrets/llm-api-key` | error | An added line contains an OpenAI- or Anthropic-style API key | available |
| `secrets/generic-assignment` | error | An added line assigns a 16+ character value to `api_key`, `secret`, `token` or `password` | available |
| `checks/failed` | error | A command of `checks` fails: exit code other than 0, output with `fail_on_output`, timeout, or program not found | available |
| `checks/skipped` | warning | The checks were not run because the change has blocking findings | available |

Binary files add no lines. Files matching `limits.ignore` (such as `package-lock.json`) are left out
of both counts, but only if every path of the file matches: renaming a file to an ignored name does
not hide it. Splitting a big change into many small files does not help either, because the file
limit counts them.

## Path patterns

Every rule that takes globs (`limits.ignore`, `protected`, `never_read`, `secrets.ignore`,
`checks.on_edit`) compares them to the path relative to the repository root, with `/` separators:

- Hidden files are matched: `*` matches `.env`.
- A pattern without a slash also matches the file name in any folder: `*.go` matches
  `internal/app/main.go` and `.env` matches `config/.env`.
- A pattern with a slash is anchored at the root: `internal/server/openapi.yaml` does not match
  `vendor/internal/server/openapi.yaml`.
- A trailing slash means everything under the folder: `data/` is the same as `data/**`.
- A path that leaves the repository (absolute, or containing `..`) never matches anything.

## Protected and never-read paths

- **`protected`** lists files that need human approval to change (`go.mod`, an OpenAPI contract, CI
  files). Both the old and the new path of a file are checked, so renaming `go.mod` to `tmp/go.mod`,
  or deleting it, is caught. With approval the findings go away.
- **`.ai-guard.yml` is always protected**, even if it is not in `protected` (in any folder).
  Otherwise an agent could switch the guardrails off by editing its own configuration.
- **`never_read`** lists files that must be neither read nor committed (`.env`, local data). A file
  that is added, modified or renamed onto such a path is always an error: approval does not lift
  it. Deleting one is allowed, so a secret committed by mistake can be removed.
- If a path is in both lists, `never_read` wins.
- Be careful with broad patterns: `.env.*` also covers `.env.example`. List the exact names you want.

`pathPolicy(config, path)` answers, for any path, whether it is `never-read`, `protected` or
`free`, and which pattern matched. The Claude Code hook and the MCP server use it to decide before
the agent touches a file.

## Secret detection

Agents copy keys from examples, command output or a `.env` into code and tests, and a secret that
reaches a commit has to be rotated even if it is deleted later.

- Only **added lines** are scanned. Deleted lines and binary files are not.
- There is **one finding per line**: the first detector that matches, in the order of the table above.
- The report **never repeats the secret or the line**, because reports end up in CI logs and in the
  agent's context. The message shows the first four characters of what matched followed by `****`
  (`ghp_****`); for a private key it only says `private key block`.
- Approval does **not** lift these findings.
- `secrets.enabled: false` (or `secrets: false`) turns the rule off, and `secrets.ignore` lists
  globs to skip, such as `test/fixtures/**`.
- **There is no inline comment to skip a line.** An agent could write it itself, so the only
  exclusions are in `.ai-guard.yml`, which is always protected and needs human approval to change.
- The generic detector ignores template values such as `token: "{{ .Values.token }}"`, and a secret
  split across two lines is not detected. There is no entropy-based detection.

Tip for your own tests: build fake tokens from parts (`'ghp_' + 'a'.repeat(36)`) so your repository
does not contain strings that look like real secrets to other scanners.

## Running the project checks

`ai-guard check` also runs the commands you configure in `checks` (see [Check commands](configuration.md#check-commands)),
and reports each failure as one more finding, `checks/failed`, so the agent gets everything in one list.

- **Which ones.** By default and with `--staged`, the `checks.on_edit` commands of the changed files.
  With `--base`, those plus `checks.ci`. `--no-checks` runs none of them and adds no findings about
  checks, only the rules on the diff.
- **How.** One after another, in the order they were planned, from the repository root, with no shell.
  All of them run even if one fails, so you see the complete list.
- **A command fails** if it exits with a code other than 0; if it has `fail_on_output` and writes
  something to stdout; if it takes longer than `checks.timeout_seconds` (it is killed); or if the
  program is not installed (`gofmt -l a.go not found`).
- **The message** names the command and ends with what it printed (stdout, then stderr) below it,
  indented. Only the **last 4000 characters** are kept, since that is where tools put the cause, and
  any **secret** in it is masked before the text is cut, so a token cannot be left half visible at the
  edge. File and line are not extracted from the output of each tool.
- **Not run on a blocked change.** If the diff has an error from `paths/never-read` or `secrets/*`,
  nothing is run and a `checks/skipped` warning is added: a tool run on a file with a secret could
  leak it in its own logs.
- **Not run on a configuration the agent edited.** The commands come from `.ai-guard.yml`. If the
  change edits it and nobody has approved that (`paths/protected` on `.ai-guard.yml`), the commands
  would be the agent's own words, so they are skipped too. Once a person approves, they run.
- **`--staged` runs the checks on the working tree**, not on the index. That is what simple
  pre-commit hooks do as well.
- Only the program that was started is killed on a timeout. A tool that starts other processes may
  leave them running for a moment.

Each rule ships with a test showing that it blocks the workaround it exists to block.
