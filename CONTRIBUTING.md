# Contributing to ai-guard

## Maintenance

This repository is maintained by one person in their free time. Issues and pull requests are welcome and are read, but there is no promised response time, and some will not be answered. A repository that has not changed for a long time is not abandoned: it is finished or waiting.

## Issues

- Search the existing issues first, and open one issue per problem.
- Say the version (`ai-guard --version`, or the commit), the Node.js and git versions, the operating system, and how you use it: the CLI, the Claude Code hook, the GitHub or Gitea workflow, the GitLab template or the MCP server.
- Include the relevant part of your `.ai-guard.yml` (without secrets) and the output.
- A problem that cannot be repeated is closed after a reasonable wait.

## Pull requests

- Keep them small and about one thing. For anything big (a new rule, a new entry point, a rewrite) open an issue first, so the work is not lost.
- Every rule comes with tests, including one that shows it blocks the workaround it exists to block.
- The tests, the lint and the build must pass: `npm test && npm run lint && npm run build`.
- `src/core/` does no I/O: it imports no Node module and nothing from outside `src/core/`. A test checks it.
- Commands are run with `execFile` and separate arguments, never through a shell and never built by concatenating text.
- No new runtime dependencies without asking first. Today they are `yaml`, `zod`, `picomatch` and `@modelcontextprotocol/sdk`.
- No formatting-only changes in files you are not touching.
- By sending a pull request you agree that your work is under the licence of this repository (Apache-2.0). There is no CLA.

## What is probably not accepted

- Dependencies on paid services.
- Anything that sends the user's data out without being asked for.
- A way for an agent to approve its own change, or a comment in the code that switches a rule off. Approval comes from a person (a label, a flag or an environment variable of the CI), and exclusions live in `.ai-guard.yml`, which is always protected.
- Running a command that is built from the content of the repository or from the output of a model.

## Security

A way around a rule (a change that should be blocked and is not, or a way to run a command or write outside the repository) is a security problem. Do not report it in a public issue: see [SECURITY.md](SECURITY.md).

## Conduct

Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
