# ai-guard in GitHub Actions and Gitea Actions

The hooks inside an agent help, but the agent (or a person in a hurry) can skip them. The gate that does
not depend on anyone is the pull request: if `ai-guard check` fails, the pull request cannot be merged.

GitHub and Gitea run the same workflow format, so one file serves both:
`templates/github/ai-guard.yml`. (If you use GitLab, see [docs/gitlab.md](gitlab.md); it is the
secondary route.)

## What the job does

- Runs **only in pull requests**, and **again when a label is added or removed**, so approving does not
  need a manual re-run. Only the last event of a pull request counts: a run that is still going is
  cancelled when a new one starts, because the new one carries the most recent labels.
- Fetches the **whole history** and checks the commits of the pull request since the commit it started
  from (`github.event.pull_request.base.sha`): `ai-guard check --base "$BASE_SHA"`. It applies the
  `.ai-guard.yml` of the branch, and runs the `checks.ci` commands and the `checks.on_edit` commands of the
  changed files.
- Reads the approval from the **labels of the pull request** (see [Approval](#approval)).
- Prints the findings as **annotations** (`--format github`). GitHub shows them on the pull request;
  Gitea does not draw annotations, so there they are lines of the log, next to the usual text report.
- Only **reads** the repository (`permissions: contents: read`).

## 1. Copy the template

Copy `templates/github/ai-guard.yml` to `.github/workflows/ai-guard.yml` in your repository. It is a
file to copy, not something to reference: you can read it whole before you adopt it, and it works the
same on both platforms. The cost is that an improvement to the template does not reach your project on
its own.

## 2. Variables and secret

Nothing in the file needs editing. Set these in the repository settings (Settings → Secrets and
variables → Actions in GitHub; Settings → Actions → Variables and Secrets in Gitea):

| Name | Kind | Default | Meaning |
| --- | --- | --- | --- |
| `AI_GUARD_PACKAGE` | variable | `@core/ai-guard` | What `npx` installs. Add a version to pin it: `@core/ai-guard@0.1.0`. |
| `AI_GUARD_REGISTRY` | variable | empty | The npm registry of that package, such as `https://<gitea-host>/api/packages/<owner>/npm/`. |
| `AI_GUARD_NPM_TOKEN` | secret | empty | A token that can **read** the package. |
| `AI_GUARD_ARGS` | variable | empty | Extra options for `ai-guard check`, such as `--no-checks`. They are **split on spaces without any quoting**: this is project configuration, so it is trusted. |

With no variable and no secret, the job installs `@core/ai-guard` and writes nothing about the registry.
With the registry **and** the token, it writes an npm configuration file outside the workspace, from the
environment, and never prints the token. The token should only be able to read packages.

The package has to be published first, see [docs/publishing.md](publishing.md).

### A project with its own toolchain

`checks.on_edit` and `checks.ci` run commands such as `gofmt` or `go test`, and the runner needs those
tools as well as Node.js. Either install them in a step of the job (`actions/setup-go`, and so on), or
set `AI_GUARD_ARGS` to `--no-checks` so the job only applies the rules on the diff (limits, protected and
never-read paths, secrets) and let your normal jobs run the tests.

## 3. Make the check required

A failing job does not stop a merge by itself. In the protection of the target branch, make the check
required:

- **GitHub:** Settings → Branches → the rule for the branch → *Require status checks to pass* → add
  `ai-guard`.
- **Gitea:** Settings → Branches → the protected branch → enable the status check and add the pattern
  that matches the check. Open a finished pull request and use the name Gitea shows for it, which looks
  like `ai-guard / ai-guard (pull_request)`.

This matters for another reason: a pull request can **edit the workflow itself** and remove the job. If
the check is required, a job that never runs leaves the check pending and the pull request cannot be
merged. As a second line, put the workflows in `protected` in your `.ai-guard.yml`, so that touching them
needs approval:

```yaml
protected:
  - ".github/**"
```

## Approval

A rule such as `paths/protected` can be lifted by a person. In a pull request that person adds a
**label**: the one named in `approval.label` of `.ai-guard.yml` (by default `guard-approved`). The
workflow gives `ai-guard check` all the labels of the pull request as a JSON array
(`--approval-labels-json`), and the comparison is **exact**: `guard-approved-later` and `Guard-Approved`
do not count. The labels travel as a JSON array and not as a list separated by commas so that a label
whose name contains a comma, such as `bug,guard-approved`, is **one** label and does not approve. GitHub
does not allow commas in label names, but **Gitea does** (checked on 1.24.5): with a list separated by
commas, anyone who can create that label could approve a pull request.

- Adding or removing a label runs the job again, in GitHub and in Gitea (checked on 1.24.5: both the
  `labeled` and the `unlabeled` activity types of the `pull_request` event start a new run).
- The label lifts `paths/protected` only. It never lifts `paths/never-read` or a secret.
- The label also covers a change to `.ai-guard.yml` itself. Without it, a pull request that edits the
  configuration fails, and the commands of `checks` are not run, since they would be the ones the change
  just wrote.
- The label is configured in `.ai-guard.yml`, which is always protected, not in the workflow.

### Who can approve

Anyone who can label a pull request can approve it: *Triage* or higher in GitHub, and write access to
issues and pull requests in Gitea. Do not give an agent a token that can edit labels: an agent that can
label its own pull request can approve its own change.

## Why the template is written the way it is

- **`pull_request`, never `pull_request_target`.** The second one runs with the context of the target
  repository, with write permissions, while it works on code that the author of the pull request
  controls. It is the usual cause of injections in workflows.
- **Nothing from the event is written inside a script.** The base commit, the labels and the package go
  through `env` and are used between quotes. A label name is typed by a person: written into a `run`
  script it would become code (`"; curl ... | sh; "`). GitHub accepts quotes and semicolons in a label
  name (this was tested with a label called `"; echo INJECTED; echo "`, and the job treated it as data:
  it did not approve the pull request and ran nothing). A test checks that no `run` step contains
  `${{ ... }}`.
- **Actions are pinned to the hash of a commit,** with the version as a comment: a tag can be moved,
  a hash cannot.
- **`--format github` escapes what it prints.** A file name or a message cannot end an annotation and
  start another workflow command (`::set-output`, `::add-mask`).

## Pull requests from forks

Secrets are not available to pull requests from forks. If your package is in a private registry, the
install fails there and the job fails: it never approves anything it could not run. If you want forks to
work, the package has to be readable without a token.

## Differences between GitHub and Gitea

| | GitHub | Gitea |
| --- | --- | --- |
| Annotations on the pull request | Yes | No: they are lines of the log |
| Re-run on label change | Yes | Yes (1.24.5) |
| Variables and secrets | `vars` and `secrets` | The same |
| Commas, quotes and commands in a label name | Commas not allowed, the rest accepted | **All accepted** |
| Tested with the workflow | Yes, see below | Yes, see below |

## What has been tested

The workflow was run on **GitHub**, in a pull request that changed a protected file, with a variant of the
template that builds ai-guard from the repository instead of installing it from a registry (the package
was not published yet):

- With no label, the job failed, with an annotation on the protected file and `PR_LABELS` equal to `[]`.
- Adding the approval label started the job again **by itself**, and it passed.
- Removing the label started it again, and it failed.
- A label whose name had quotes and a command in it did not approve the pull request and ran nothing.

It was also run on **Gitea 1.24.5**, with the same variant, in a pull request that changed a protected file:

- The workflow was parsed and started by the pull request, and both adding and removing a label started a
  new run (the `labeled` and `unlabeled` activity types work).
- With only a label named `bug,guard-approved` (Gitea accepts commas in a label name), the job failed with
  `::error file=go.mod,title=paths/protected::modified (protected: go.mod)`: the label did **not** approve.
  Gitea prints the annotation command as a line of the log, as expected.
- Adding the label `guard-approved` started the job again by itself, and it **passed**, so Gitea fills the
  labels and the base commit of the event.
- With only a label whose name had quotes and a command in it, the job failed (not approved). The log of
  that run was not inspected; the same label ran nothing on GitHub.

The step that points npm at a registry with a token was also tested against a real Gitea registry: its
script, run as it is in the template, wrote the npm configuration, and `npx --yes @core/ai-guard` then
installed the package from an empty cache and ran it. With that package, the check failed on a protected
file, passed with the approval label, and did not accept a label with a comma.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| Every job fails in about one second on Gitea | The runner failed before running any step. Look at its log: if Docker says `all predefined address pools have been fully subnetted`, it ran out of networks (`docker network prune`, or `container.network: bridge` in the runner configuration). If two runners offer `ubuntu-latest`, check the one that took the job. |
| The job does not appear | The workflow file is not in `.github/workflows/` of the target branch, or Actions are disabled. |
| `Unknown base ref` | The history was not fetched. The template sets `fetch-depth: 0`; check that you did not change it. |
| `No .ai-guard.yml found` | Commit the configuration to the branch. `ai-guard init` creates it. |
| Exit code 2 and `config: ...` lines | `.ai-guard.yml` is invalid. Each line names the key that is wrong. |
| `npm ERR! 404` or `E401` on install | The package or the registry is wrong, or the token cannot read it, or the pull request comes from a fork. |
| The label is on the pull request but the job still fails | The run has not finished, or the label is not exactly `approval.label`. |
| A finding about a secret does not go away with the label | By design: a secret that reaches a commit has to be rotated. Remove it from the change. |
