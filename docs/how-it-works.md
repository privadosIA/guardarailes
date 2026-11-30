# How it works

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
