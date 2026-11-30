# ai-guard

Generic guardrails for AI agents that generate code.

AI agents can change too much, touch files they should not, copy secrets into commits or break the
build without noticing. ai-guard applies one set of rules to what an agent changed, and it applies
them from every place the agent (or a person in a hurry) could bypass:

| Entry point | When it runs | Details |
| --- | --- | --- |
| CLI `ai-guard check` | On demand, or from a pre-commit hook | [CLI](docs/cli.md) |
| Claude Code hook | Before and after each tool call of the agent | [Claude Code](docs/claude-code.md) |
| GitHub and Gitea Actions workflow | In the pull request | [Actions](docs/actions.md) |
| GitLab CI template | In the merge request pipeline (secondary route) | [GitLab](docs/gitlab.md) |
| MCP server | When any MCP-capable agent calls its tools | [MCP server](docs/mcp.md) |

> **Status: in development.** The rules and the five entry points work. The package is published as
> `@core/ai-guard` in a private npm registry (see [Publishing](docs/publishing.md) to publish it in yours).

## Quick start

```sh
npm install --save-dev @core/ai-guard   # from your npm registry, see docs/publishing.md
npx ai-guard init                       # creates .ai-guard.yml and sets up Claude Code
npx ai-guard check                      # checks the current change
```

Commit `.ai-guard.yml`: it is always protected, so a new one that is not committed is itself a finding.
Every key is optional; an empty file is a valid configuration:

```yaml
limits:
  max_files: 15
  max_lines: 400
protected: ["go.mod", ".github/**"]
never_read: [".env", ".env.*"]
```

## What it checks

| Rule | Blocks when |
| --- | --- |
| `limits/max-files`, `limits/max-lines` | The change is bigger than the limits |
| `paths/protected` | A protected file is changed, renamed or deleted without approval (`.ai-guard.yml` always is one) |
| `paths/never-read` | A never-read file is added, modified or renamed onto; approval does not lift it |
| `secrets/*` | An added line contains a secret: a private key, or an AWS, GitHub, GitLab, Slack or LLM key, or a credential assignment |
| `checks/failed` | A command of your `checks` fails, times out or is not found |

A person approves a change (a label, a flag or a variable of the CI) and that lifts `paths/protected`
only: never a secret or a never-read file. Each rule ships with a test that shows it blocks the
workaround it exists to block. Details: [Rules](docs/rules.md) and [Configuration](docs/configuration.md).

## How it works

- **A pure core** that takes a git diff and a configuration and returns findings, so every entry point
  applies exactly the same rules.
- **One `.ai-guard.yml` per repository**, parsed strictly: a typo can never silently disable a guardrail.
- **Untrusted input.** Model output and repository contents are data: commands run with `execFile`,
  never through a shell, and a file name cannot become a command or fake the output.

More in [How it works](docs/how-it-works.md).

## Documentation

- [Rules](docs/rules.md): limits, protected and never-read paths, secrets, project checks, path patterns.
- [Configuration](docs/configuration.md): every key of `.ai-guard.yml`, its default and an example.
- [CLI](docs/cli.md): `ai-guard check`, its options and exit codes, and a pre-commit hook.
- [Claude Code](docs/claude-code.md): `ai-guard init` and the hook.
- [MCP server](docs/mcp.md): `get_policy`, `check_change` and `apply_patch`.
- [GitHub and Gitea Actions](docs/actions.md): the workflow for pull requests. This is the main route
  for a hard gate.
- [GitLab CI](docs/gitlab.md): the same for GitLab, as a secondary route.
- [Publishing](docs/publishing.md): publish `@core/ai-guard` to an npm registry and install it.
- [How it works](docs/how-it-works.md) and [Development](docs/development.md): the design, and how to
  build and test it.

## License

Apache License 2.0: see [LICENSE](LICENSE) and [NOTICE](NOTICE). To contribute, see
[CONTRIBUTING.md](CONTRIBUTING.md), the [Code of Conduct](CODE_OF_CONDUCT.md) and the
[security policy](SECURITY.md).
