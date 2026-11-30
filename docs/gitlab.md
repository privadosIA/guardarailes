# ai-guard in GitLab CI

> This is a **secondary route**. The main one is the workflow for GitHub and Gitea Actions, see
> [docs/actions.md](actions.md). Use this page if your pull requests live in GitLab.

The hooks inside an agent help, but the agent (or a person in a hurry) can skip them. The gate that
does not depend on anyone is the pipeline of the merge request: if `ai-guard check` fails, the merge
request cannot be merged.

ai-guard ships a CI template, `templates/gitlab/ai-guard.gitlab-ci.yml`, with one job, `ai-guard`.

## What the job does

- Runs **only in merge request pipelines** (`$CI_PIPELINE_SOURCE == "merge_request_event"`).
- Fetches the **whole history** (`GIT_DEPTH: "0"`), because the merge base of a merge request is
  usually far behind its tip.
- Runs `ai-guard check --base "$CI_MERGE_REQUEST_DIFF_BASE_SHA"`: it checks the commits of the merge
  request since its merge base against the `.ai-guard.yml` of the branch, and runs the `checks.ci`
  commands and the `checks.on_edit` commands of the changed files.
- Reads the approval from the **labels of the merge request** (`--approval-labels`).
- Writes a **Code Quality report** (`--codequality`) and publishes it as an artifact, even when the
  job fails, so the findings show in the merge request widget. A finding that is not about one file
  (such as `limits/max-files`) is shown on `.ai-guard.yml`, line 1.

The merge request pipelines must be enabled in your project. If your `.gitlab-ci.yml` has
`workflow:rules`, one of them has to let merge request pipelines run:

```yaml
workflow:
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
```

## 1. Publish ai-guard

If your code lives in a private GitLab, the natural place to publish ai-guard is that GitLab's npm
package registry. (To publish it in a Gitea registry instead, see [docs/publishing.md](publishing.md).)

- The name of a package in the GitLab registry must be **scoped** with the root namespace of the
  project that publishes it: `@<group>/ai-guard`. The `package.json` of this repository says
  `@core/ai-guard`, so set the name of your group when you publish.
- A version can only be published once. Bump it for each release (`npm version patch`).

A job that publishes when you push a tag:

```yaml
publish:
  stage: deploy
  image: node:22
  rules:
    - if: $CI_COMMIT_TAG
  script:
    - npm ci
    - npm test
    - npm run build
    - npm pkg set name="@${CI_PROJECT_ROOT_NAMESPACE}/ai-guard"
    - echo "@${CI_PROJECT_ROOT_NAMESPACE}:registry=https://${CI_SERVER_HOST}/api/v4/projects/${CI_PROJECT_ID}/packages/npm/" >> .npmrc
    - echo "//${CI_SERVER_HOST}/api/v4/projects/${CI_PROJECT_ID}/packages/npm/:_authToken=${CI_JOB_TOKEN}" >> .npmrc
    - npm publish
```

Check the documentation of your GitLab version for the details of its package registry.

## 2. Use it in a project

Include the template and **pin `ref` to a tag**, so that a change to ai-guard reaches your projects
only when you decide it:

```yaml
include:
  - project: "<group>/ai-guard"
    ref: "v0.1.0"
    file: "templates/gitlab/ai-guard.gitlab-ci.yml"

variables:
  AI_GUARD_PACKAGE: "@<group>/ai-guard@0.1.0"
```

The job installs the package with `npx`, so the job has to be able to read it from your registry.
Give it the registry and a token (the job token works) before the script runs. Write the file in the
home folder, not in the repository:

```yaml
ai-guard:
  before_script:
    - echo "@<group>:registry=https://${CI_SERVER_HOST}/api/v4/projects/<ai-guard-project-id>/packages/npm/" > ~/.npmrc
    - echo "//${CI_SERVER_HOST}/api/v4/projects/<ai-guard-project-id>/packages/npm/:_authToken=${CI_JOB_TOKEN}" >> ~/.npmrc
```

The ai-guard project has to allow that: add the project that uses it to the job token allowlist in
its CI/CD settings.

The job is a normal job: you can extend or override it by name in your project (`ai-guard: { stage:
lint }`).

### Variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `AI_GUARD_IMAGE` | `node:22` | Image that runs the job. It needs Node.js 22 or later, and whatever the commands of your `checks` use. |
| `AI_GUARD_PACKAGE` | `ai-guard` | What `npx` installs. For the scoped package of your registry, `@<group>/ai-guard@<version>`. |
| `AI_GUARD_ARGS` | empty | Extra options for `ai-guard check`, for example `--no-checks`. They are **split on spaces without any quoting**: this is project configuration, so it is trusted. |

### A project with its own toolchain

`checks.on_edit` and `checks.ci` run commands such as `gofmt` or `go test`, so the image of the job
needs those tools as well as Node.js. Pick one way:

- **An image with both.** Build an image that has Node.js and your toolchain (and, if you want, ai-guard
  installed) and set `AI_GUARD_IMAGE` to it.
- **Leave the commands to other jobs.** Set `AI_GUARD_ARGS: "--no-checks"`. The job then only applies
  the rules on the diff (limits, protected and never-read paths, secrets), and your normal jobs run the
  tests.

```yaml
variables:
  AI_GUARD_IMAGE: "registry.example.com/ci/node-and-go:22-1.23"
  AI_GUARD_PACKAGE: "@<group>/ai-guard@0.1.0"
```

## 3. Make it mandatory

In the project, go to **Settings → Merge requests** and turn on **Pipelines must succeed**. Without
it the job reports a failure but does not stop the merge.

## Approval

A rule such as `paths/protected` can be lifted by a person. In GitLab that person adds a **label** to
the merge request: the one named in `approval.label` of `.ai-guard.yml` (by default `guard-approved`).
`ai-guard check --approval-labels "$CI_MERGE_REQUEST_LABELS"` compares the labels of the merge request
with it. The comparison is exact: `guard-approved-later` and `Guard-Approved` do not count.

- **Adding a label does not start a new pipeline.** Re-run the pipeline after labelling.
- The label lifts `paths/protected` only. It never lifts `paths/never-read` or a secret.
- The label also covers a change to `.ai-guard.yml` itself. Without it, a merge request that edits the
  configuration fails, and the commands of `checks` are not run, since they would be the ones the
  change just wrote.
- The label is configured in `.ai-guard.yml`, which is always protected, not in the CI file of the
  project. Changing the label name needs approval too.

### Who can approve

In GitLab, adding a label to a merge request needs the **Reporter** role or higher. Anyone who can
label can approve. Do not give an agent a token with that role: an agent that can label its own merge
request can approve its own change. Give agents a token that cannot edit labels.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| The job does not appear in the pipeline | It is not a merge request pipeline. Enable merge request pipelines, see `workflow:rules` above. |
| `Unknown base ref` | The clone is shallow. The template sets `GIT_DEPTH: "0"`; check that your project does not override it. |
| `No .ai-guard.yml found` | Commit the configuration to the branch. `ai-guard init` creates it. |
| Exit code 2 and `config: ...` lines | `.ai-guard.yml` is invalid. Each line names the key that is wrong. |
| The label is on the merge request but the job still fails | The pipeline has not been re-run since the label was added. |
| A finding about a secret does not go away with the label | By design: a secret that reaches a commit has to be rotated. Remove it from the change. |
