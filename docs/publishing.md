# Publishing ai-guard to a Gitea npm registry

ai-guard is published as `@core/ai-guard`, in the npm package registry of Gitea, the same way as the other
`@core` packages. The executable it installs is called `ai-guard`.

In what follows, `<gitea-host>` is the address of your Gitea and `<owner>` the user or organization that
owns the registry.

## 1. A token that can publish

Create a Gitea token with the `write:package` scope (Settings → Applications). Keep it in your own
`~/.npmrc`, **never in a repository**:

```ini
@core:registry=https://<gitea-host>/api/packages/<owner>/npm/
//<gitea-host>/api/packages/<owner>/npm/:_authToken=<token>
```

Replace `<token>` with the token. The first line says where the `@core` scope lives; the second one is
the credential for that registry. If you use another scope, change it here and in the name of the package
(`npm pkg set name=@<scope>/ai-guard` before publishing).

## 2. Publish

The registry never overwrites a version that exists, so bump the version first:

```sh
npm version patch        # or minor, or major
npm pack --dry-run       # optional: lists what goes into the package
npm publish
```

`npm publish` compiles the code first (`prepublishOnly`), and only the compiled program and the
templates go into the package: not the source, the tests, the documentation or any `.npmrc`. Run the tests
before publishing (`npm test && npm run lint && npm run build`); the CI of the repository does it on every
push.

The registry can be `http://` on a trusted network, but the token then travels in clear: use `https://`
whenever you can.

To check that it arrived:

```sh
npm view @core/ai-guard version --registry https://<gitea-host>/api/packages/<owner>/npm/
```

## 3. Install it in a project

In the project, say where the scope lives. This file has no token, so it can be committed:

```ini
# .npmrc of the project
@core:registry=https://<gitea-host>/api/packages/<owner>/npm/
```

The token that can **read** the package goes in your `~/.npmrc` (as above) or in the environment of your CI.
Then:

```sh
npm install --save-dev @core/ai-guard
npx ai-guard --version
npx ai-guard init
```

The hooks that `ai-guard init` writes and the MCP server run `npx --no-install ai-guard ...`: they use the
executable that this install puts in `node_modules/.bin`, and never download anything on their own.

## 4. Use it in a workflow

The workflow for GitHub and Gitea Actions installs `@core/ai-guard` with `npx`. Give it the registry and a
token that can read the package with the variables `AI_GUARD_REGISTRY` and the secret
`AI_GUARD_NPM_TOKEN`; see [docs/actions.md](actions.md).

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| `E401` or `E403` on publish | The token is wrong, has expired or does not have `write:package`. |
| `E409` or "already exists" on publish | That version was already published. Bump it and publish again. |
| `E404` on install | The scope is not mapped to the registry in the `.npmrc`, or the package is in another owner. |
| `npx --no-install ai-guard` says it is not found | ai-guard is not installed in this project: run `npm install --save-dev @core/ai-guard`. |
