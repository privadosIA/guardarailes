# ai-guard

Generic guardrails for AI agents that generate code.

AI agents can change too much, touch files they should not, copy secrets into commits or break the
build without noticing. ai-guard applies one set of rules to what an agent changed, and it applies
them from every place the agent (or a person in a hurry) could bypass:

| Entry point | When it runs | Status |
| --- | --- | --- |
| CLI `ai-guard check` | On demand, or from a pre-commit hook | available |
| Claude Code hook | Before and after each tool call of the agent | available |
| GitHub and Gitea Actions workflow | In the pull request, from the same file | available, see [docs/actions.md](docs/actions.md) |
| GitLab CI template | In the merge request pipeline (secondary route) | available, see [docs/gitlab.md](docs/gitlab.md) |
| MCP server | When any MCP-capable agent calls its tools | available |

> **Status: in development.** The rules and the four entry points work: the CLI, the Claude Code
> hook, the GitHub and Gitea Actions workflow (and a GitLab CI template) and the MCP server. The package
> is published as `@core/ai-guard` in a private Gitea npm registry (see
> [docs/publishing.md](docs/publishing.md) to publish it in yours).

## How it works

- **A pure core.** `src/core/` takes the text of a git diff plus a configuration and returns
  findings. It performs no I/O, so the CLI, the hook, the CI job and the MCP server all apply
  exactly the same rules.
- **A diff as input.** The rules work on what changed, not on the whole repository. The core
  understands the output of this git command (and only this one):

  ```sh
  git diff --no-color --no-ext-diff -U0 -M
  ```

  `-U0` leaves out context lines (only added and deleted lines matter) and `-M` detects renames, so
  moving `go.mod` to another folder is seen as a change to `go.mod` and not hidden. `parseDiff`
  returns, for each file: old and new path, status (added, modified, deleted or renamed), whether it
  is binary, the added and deleted line counts, and the added lines with their line numbers. Paths
  that git quotes (spaces, accents) are decoded. Lines are counted using the sizes in each `@@` hunk
  header, so a line of file content can never be mistaken for a diff header. Combined merge diffs
  (`diff --cc`) are not supported.
- **One config file per repository**, `.ai-guard.yml`. It is the only thing that changes between
  projects. It is parsed strictly: an unknown key or a wrong type is an error, so a typo such as
  `max_line` can never silently disable a guardrail.
- **Thin adapters.** Everything that touches the outside world (git, files, running commands) lives
  in `src/adapters/`, `src/cli/` and `src/mcp/`.
- **Untrusted input.** Model output and repository contents are treated as untrusted data. Commands
  are run with `execFile` and separate arguments, never through a shell and never built by
  concatenating text.

## Rules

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

### Path patterns

Every rule that takes globs (`limits.ignore`, `protected`, `never_read`, `secrets.ignore`,
`checks.on_edit`) compares them to the path relative to the repository root, with `/` separators:

- Hidden files are matched: `*` matches `.env`.
- A pattern without a slash also matches the file name in any folder: `*.go` matches
  `internal/app/main.go` and `.env` matches `config/.env`.
- A pattern with a slash is anchored at the root: `internal/server/openapi.yaml` does not match
  `vendor/internal/server/openapi.yaml`.
- A trailing slash means everything under the folder: `data/` is the same as `data/**`.
- A path that leaves the repository (absolute, or containing `..`) never matches anything.

### Protected and never-read paths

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

### Secret detection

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

### Running the project checks

`ai-guard check` also runs the commands you configure in `checks` (see [Check commands](#check-commands)),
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

## Configuration

Each repository has one `.ai-guard.yml`. The parser (`parseConfig` in `src/core/`) is strict:
unknown keys, wrong types and out-of-range values are errors, never silently ignored or coerced, and
all errors are reported at once with the path of each (for example `limits.max_line` or
`checks.on_edit["*.go"][0]`). An empty file, or one with only comments, is valid: every key has a
default. The rules that read this configuration are still being added (see the [Roadmap](#roadmap)).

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

### Check commands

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

## CLI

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
- `--codequality <path>` also writes a [GitLab Code Quality](docs/gitlab.md) report to `<path>`: one
  entry per finding, written even when the check fails, and an empty list when the command cannot run
  (exit code `2`). If the report cannot be written, that is an error too.
- `--no-checks` does not run the commands of `checks`, only the rules on the diff (see
  [Running the project checks](#running-the-project-checks)).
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

### Pre-commit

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

## Claude Code

Inside Claude Code the problems can be avoided before they happen: ask a person before a protected
file is edited, refuse to read `.env`, and hand the errors of the checks back to the agent right
after each edit, while it can still fix them. Setting that up by hand in each repository is tedious
and drifts away from `.ai-guard.yml`, so `ai-guard init` does it.

### `ai-guard init`

```sh
ai-guard init [--dry-run] [--settings <path>]
```

- Creates `.ai-guard.yml` from a commented template with the default values if it does not exist. It
  **never changes** one that exists. Commit it: it is always protected, so a new one counts as a
  change to a protected file until a person approves it.
- Adds to `.claude/settings.json` (or `--settings <path>`):
  - `permissions.deny` rules to read and to edit each `never_read` pattern: `Read(**/.env)` and
    `Edit(**/.env)` for a pattern without a slash, `Read(./compose-data/**)` for one with a slash;
  - a `PreToolUse` hook for `Read`, `Edit`, `Write`, `MultiEdit` and `NotebookEdit`, and a
    `PostToolUse` hook for the edit tools, both running `npx --no-install ai-guard hook claude`.
    `--no-install` means Claude Code never downloads anything: ai-guard has to be installed in the
    project (or on the `PATH` through a local install).
- **Keeps everything else** in the settings (keys, rules, your own hooks and their order) and adds
  nothing twice, so running it again changes nothing. The file is written with two spaces and a final
  line break.
- **Writes nothing if something is wrong.** It reads and checks the configuration and the settings
  first: an invalid `.ai-guard.yml`, or a `settings.json` that is not valid JSON (or has the wrong
  shape, such as `permissions` being a string), is exit code `2` and the repository is left as it was.
- `--dry-run` prints the resulting settings on stdout, says on stderr what it would do with
  `.ai-guard.yml`, and writes nothing.
- `init` only **adds**. If you remove a pattern from `never_read`, its `deny` rules stay in
  `settings.json` until you delete them.

### `ai-guard hook claude`

Claude Code runs it for every hook event and gives it the event as JSON on stdin. You do not call it
yourself.

| Event | What it answers |
| --- | --- |
| `PreToolUse` on `Read`, `Edit`, `Write`, `MultiEdit`, `NotebookEdit` | **`deny`** if the path matches `never_read` (reading or editing), naming the pattern. **`ask`** if it is an edit of a protected path. Nothing otherwise. |
| `PostToolUse` on an edit tool | Checks the whole working tree (so the limits count the entire change) and runs the `checks.on_edit` commands of the **edited file only**. If there are errors, exit code `2` with them on stderr, which Claude Code gives to the model. |

- **It never answers `allow`.** It can restrict, never grant: the only decisions it can produce are
  `deny` and `ask`. For everything it has no opinion on it prints nothing and exits `0`, and Claude
  Code's own permissions apply as usual. That covers other tools, paths outside the repository, free
  paths, and repositories without `.ai-guard.yml` (it never breaks a repository that does not use
  ai-guard).
- After an edit, `paths/protected` findings are left out: the person already decided when Claude Code
  asked, and the CI asks for approval again.
- An **invalid `.ai-guard.yml`** makes `PreToolUse` on an edit answer `ask` with the error, and
  `PostToolUse` exit `2` with it.
- Input that is not a JSON object exits `1` with a message, which Claude Code shows to the person
  without blocking anything.
- **`Bash` is out of reach.** A `cat .env` in a shell command is not a `Read`, so these hooks do not
  see it. Add `Bash(...)` deny rules of your own to `permissions.deny` for the commands that matter
  in your project. The hard gate is still the CI job.

## MCP server

The hooks exist only in Claude Code and the CI arrives late. An MCP server gives the same rules to any
agent that speaks MCP, and lets it do two things the others cannot: ask for the policy **before**
acting, and apply changes through a tool that **validates the patch before writing it**, so the agent
cannot go beyond what is allowed.

```sh
ai-guard mcp        # serves MCP over stdio for the repository of the current folder
```

It exits with code `2` outside a git repository. The repository root is fixed when it starts, and the
configuration is read again on every call. To register it in Claude Code (ai-guard has to be installed
in the project):

```sh
claude mcp add ai-guard -- npx --no-install ai-guard mcp
```

or in the `.mcp.json` of the project:

```json
{ "mcpServers": { "ai-guard": { "command": "npx", "args": ["--no-install", "ai-guard", "mcp"] } } }
```

Every answer is a single text block with JSON. A failure of the tool (bad arguments, no configuration,
git error) is marked as an error and carries `{"error": "..."}`. A report that does not pass is **not**
an error.

### `get_policy`

`{ path? }` returns `{ limits, protected, never_read, approval_label }`, with `.ai-guard.yml` always in
`protected`. With `path` it returns `{ path, access, pattern? }`, where `access` is `never-read`,
`protected` or `free`. A path outside the repository is `free` and comes with
`inside_repository: false`.

### `check_change`

`{ source?, base?, file?, run_checks? }` returns the same report as `ai-guard check --format json`:
`{ ok, findings, stats }`. `source` is `worktree` (default) or `staged`; `base` is a ref; they cannot be
combined. `run_checks: false` skips the commands of `checks`. **The change is never approved here**,
whatever the environment says.

### `apply_patch`

`{ patch }` applies a unified diff to the working tree, but only if it follows every rule. It is
**closed by default**: whatever it cannot vouch for, it does not write. A patch is refused, with
nothing written, if it:

- is empty, is not a diff, or is larger than 1 MiB (`patch/empty`, `patch/too-large`);
- touches a path outside the repository (absolute, or with `..`) or inside `.git` (`patch/invalid-path`);
- changes a protected path or `.ai-guard.yml` (`paths/protected`, with the message *ask a person to make
  this change*), touches a never-read path, or adds a secret;
- would take the **whole** change over the limits, counting what is already changed in the working tree
  plus the patch, where a file that is in both counts once;
- does not apply (`patch/apply-failed`). `git apply` is all or nothing.

A refusal is `{ applied: false, findings }`. If the patch passes, it is applied with
`git apply --check` followed by `git apply` (no shell), and the answer is `{ applied: true, report }`:
the result of the `checks.on_edit` commands of the files it touched. If they fail, **the patch stays
applied**, and the agent fixes it with another one. The change is left in the working tree, not staged.

Send the patch as `git diff` writes it, with its context lines: `git apply` cannot place a patch written
with `-U0`.

### What it does not do

- **The agent can never approve its own change.** Protected paths cannot be approved from here: the
  agent has to ask a person, who makes the change or approves it in the merge request.
- **It does not replace the edit tools of the agent.** `apply_patch` is an extra path. To make a project
  use it, deny the edit tools in the settings of Claude Code, for example `"deny": ["Edit", "Write",
  "MultiEdit", "NotebookEdit"]`. The hooks and the CI keep working either way.
- **Paths are compared case-sensitively.** On a filesystem that ignores case (macOS and Windows by
  default), a patch for `GO.MOD` writes into `go.mod` without matching a pattern for `go.mod`. The change
  is still caught afterwards, since `check_change`, the hooks and the CI see the name git tracks, but
  `apply_patch` does not stop it beforehand.
- **Shell commands are out of reach**, as with the hooks: `sed -i` or `cat > file` in a `Bash` command
  does not go through it.
- Stdio only, one client per server, and no authentication: it is a local process that the agent
  starts.

## Requirements

- Node.js 22 or later

## Development

```sh
npm install
npm test          # vitest
npm run lint      # eslint
npm run build     # tsc into dist/
```

Run a single test file:

```sh
npx vitest run test/architecture.test.ts
```

Try the CLI after building:

```sh
node dist/cli/main.js --version
node dist/cli/main.js --help
```

### Layout

- `src/core/`: pure rules. No I/O, no Node built-in modules, no imports from outside `src/core/`
  (enforced by `test/architecture.test.ts`).
- `src/adapters/`: I/O (git, files, process execution).
- `src/cli/`: the `ai-guard` command.
- `src/mcp/`: the MCP server.
- `test/`: tests, mirroring `src/`.

Runtime dependencies are limited to `yaml`, `zod`, `picomatch` and `@modelcontextprotocol/sdk`.

## Roadmap

The project was built in twelve steps, one after another. Each one added a piece and its tests.

| # | Step | Adds |
| --- | --- | --- |
| 01 | bootstrap-project | Tooling, CLI skeleton, architecture test (done) |
| 02 | add-config-schema | Strict `.ai-guard.yml` parser (done) |
| 03 | add-diff-parser | Unified git diff parser (done) |
| 04 | add-change-limits | Finding/report model, `evaluate`, size limits (done) |
| 05 | add-path-policy | Protected and never-read paths (done) |
| 06 | add-secret-detection | Secret detection on added lines (done) |
| 07 | add-check-planning | Which command runs for which file (done) |
| 08 | add-cli-check | `ai-guard check` (done) |
| 09 | add-check-runner | Running the project checks safely (done) |
| 10 | add-claude-code-integration | `ai-guard hook claude` and `ai-guard init` (done) |
| 11 | add-gitlab-ci-template | GitLab CI template, approval labels, Code Quality report (done) |
| 12 | add-mcp-server | `get_policy`, `check_change`, `apply_patch` (done) |

## Documentation

User documentation is written in English under `docs/` as each entry point lands:

- [GitHub and Gitea Actions](docs/actions.md): the workflow for pull requests, approving with a label,
  making the check required. This is the main route for a hard gate.
- [GitLab CI](docs/gitlab.md): the same for GitLab, as a secondary route.
- [Publishing](docs/publishing.md): publish `@core/ai-guard` to the npm registry of Gitea and install it
  in a project.

The configuration reference, the rules and the CLI are described above in this README.
