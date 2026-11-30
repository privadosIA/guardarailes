# ai-guard

Generic guardrails for AI agents that generate code.

AI agents can change too much, touch files they should not, copy secrets into commits or break the
build without noticing. ai-guard applies one set of rules to what an agent changed, and it applies
them from every place the agent (or a person in a hurry) could bypass:

| Entry point | When it runs | Status |
| --- | --- | --- |
| CLI `ai-guard check` | On demand, or from a pre-commit hook | planned |
| Claude Code hook | Before and after each tool call of the agent | planned |
| GitLab CI template | In the merge request pipeline | planned |
| MCP server | When any MCP-capable agent calls its tools | planned |

> **Status: bootstrap.** The package builds, lints and tests, and the CLI answers `--version` and
> `--help`. No rules exist yet; they are being added one OpenSpec change at a time
> (see [Roadmap](#roadmap)).

## How it works

- **A pure core.** `src/core/` takes the text of a git diff plus a configuration and returns
  findings. It performs no I/O, so the CLI, the hook, the CI job and the MCP server all apply
  exactly the same rules.
- **One config file per repository**, `.ai-guard.yml`. It is the only thing that changes between
  projects. It is parsed strictly: an unknown key or a wrong type is an error, so a typo such as
  `max_line` can never silently disable a guardrail.
- **Thin adapters.** Everything that touches the outside world (git, files, running commands) lives
  in `src/adapters/`, `src/cli/` and `src/mcp/`.
- **Untrusted input.** Model output and repository contents are treated as untrusted data. Commands
  are run with `execFile` and separate arguments, never through a shell and never built by
  concatenating text.

## Planned rules

- **Change limits:** maximum number of files and changed lines, with an ignore list for generated
  files such as `package-lock.json`.
- **Protected paths:** files that need human approval to change (`go.mod`, an OpenAPI contract, CI
  files). `.ai-guard.yml` itself is always protected, so an agent cannot switch the guardrails off.
- **Never-read paths:** files that must neither be read nor committed (`.env`, local data). Approval
  does not lift this rule.
- **Secret detection:** looks only at added lines, and masks the value in its own output.
- **Project checks:** per-language commands (`gofmt`, `eslint`, `tsc`, ...) run on the changed
  files, without a shell and with a timeout.

Each rule ships with a test showing that it blocks the workaround it exists to block.

## Configuration (planned)

A sketch of `.ai-guard.yml`. The schema is defined by change `02-add-config-schema` and may still
change until that change is implemented.

```yaml
version: 1
limits:
  max_files: 15
  max_lines: 400
  ignore: ["package-lock.json"]
protected: ["go.mod", "api/openapi.yaml", ".gitlab-ci.yml"]
never_read: [".env", ".env.*"]
secrets: true
checks:
  on_edit:
    "*.go": ["gofmt -l {file}"]
  ci: ["go test ./..."]
  timeout_seconds: 120
approval:
  label: guard-approved
```

An empty file is a valid configuration: every key has a default.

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

The project is built by applying the changes in `openspec/changes/` in numeric order, archiving
each one before starting the next.

| # | Change | Adds |
| --- | --- | --- |
| 01 | bootstrap-project | Tooling, CLI skeleton, architecture test (done) |
| 02 | add-config-schema | Strict `.ai-guard.yml` parser |
| 03 | add-diff-parser | Unified git diff parser |
| 04 | add-change-limits | Finding/report model, `evaluate`, size limits |
| 05 | add-path-policy | Protected and never-read paths |
| 06 | add-secret-detection | Secret detection on added lines |
| 07 | add-check-planning | Which command runs for which file |
| 08 | add-cli-check | `ai-guard check` |
| 09 | add-check-runner | Running the project checks safely |
| 10 | add-claude-code-integration | `ai-guard hook claude` and `ai-guard init` |
| 11 | add-gitlab-ci-template | GitLab CI template, approval labels, Code Quality report |
| 12 | add-mcp-server | `get_policy`, `check_change`, `apply_patch` |

## Documentation

User documentation (installation, configuration reference, setting up each entry point) will be
written in English under `docs/` as the rules and entry points land.
