# Development

## Requirements

- Node.js 22 or later

## Build and test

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

## How it was built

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
