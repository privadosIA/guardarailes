# ai-guard

Generic guardrails for AI agents that generate code. A single core of pure rules and one
`.ai-guard.yml` per repository, used from a CLI (Claude Code hook and pre-commit), a GitLab CI
template and an MCP server.

> Status: bootstrap. The package builds, lints and tests, but no rules exist yet.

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

## Layout

- `src/core/`: pure rules. No I/O, no Node built-in modules, no imports from outside `src/core/`
  (enforced by `test/architecture.test.ts`).
- `src/adapters/`: I/O (git, files, process execution).
- `src/cli/`: the `ai-guard` command.
- `src/mcp/`: the MCP server.
- `test/`: tests, mirroring `src/`.
