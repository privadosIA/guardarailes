# Claude Code

Inside Claude Code the problems can be avoided before they happen: ask a person before a protected
file is edited, refuse to read `.env`, and hand the errors of the checks back to the agent right
after each edit, while it can still fix them. Setting that up by hand in each repository is tedious
and drifts away from `.ai-guard.yml`, so `ai-guard init` does it.

## `ai-guard init`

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

## `ai-guard hook claude`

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
