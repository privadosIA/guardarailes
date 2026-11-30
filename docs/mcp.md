# MCP server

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

## `get_policy`

`{ path? }` returns `{ limits, protected, never_read, approval_label }`, with `.ai-guard.yml` always in
`protected`. With `path` it returns `{ path, access, pattern? }`, where `access` is `never-read`,
`protected` or `free`. A path outside the repository is `free` and comes with
`inside_repository: false`.

## `check_change`

`{ source?, base?, file?, run_checks? }` returns the same report as `ai-guard check --format json`:
`{ ok, findings, stats }`. `source` is `worktree` (default) or `staged`; `base` is a ref; they cannot be
combined. `run_checks: false` skips the commands of `checks`. **The change is never approved here**,
whatever the environment says.

## `apply_patch`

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

## What it does not do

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
