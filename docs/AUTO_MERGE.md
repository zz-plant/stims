# Pull requests that merge themselves

Three kinds of pull request merge without anyone pressing the button: small fixes, docs-only changes, and routine library updates. Everything else waits for the owner. The "Auto-merge" line among a pull request's checks says which it is and why, from the moment it opens.

The rules are in [`scripts/auto-merge.ts`](../scripts/auto-merge.ts), run by [`.github/workflows/auto-merge.yml`](../.github/workflows/auto-merge.yml).

## Holding one back

- Add the `hold` label, or open the pull request as a draft. Either works until the moment it merges, which is when its last check passes, about three minutes after it opens.
- To stop them all, open **Auto-merge** in the repository's Actions tab and choose **Disable workflow**.

Marking a draft ready merges the pull request if its checks have already passed. Removing `hold` afterwards does not start a merge, so press **Merge** yourself.

## Small fixes

A fix merges when every one of these is true:

- It comes from a branch of this repository and was opened by the owner's account, which is also the account agents use. A pull request from a fork or anyone else never merges itself.
- Its title starts with `fix:` or `fix(scope):`.
- It changes at most 150 lines in at most 8 files, not counting tests and Markdown.
- It touches only the app (`src/`), its public files, the docs and tests.
- If it changes app code, it also changes a test, and it deletes none.

These wait even when they are small:

| Waits | Because |
| --- | --- |
| Anything about flashing, in a file name or the title | A mistake can hurt someone |
| Drawing code: shaders, the renderers, the MilkDrop engine | The checks do not look at the picture |
| A title naming a phone, tablet, TV, touch or MIDI | It needs trying on one |
| `functions/`, response headers, the service worker | An undone release does not undo their effects |
| `packages/`, the preset catalog, measured parity data | They are published, or have their own promotion steps |
| `scripts/`, `.github/`, `package.json`, Wrangler and agent files | They decide what gets tested, merged and released |

GitHub cannot tell whether the owner asked for a fix, or whether a fix is right. The title is the author's word for it, so a small redesign titled `fix` would merge.

## Docs-only changes

A docs-only change merges when it comes from this repository, was opened by the owner's account, and:

- its title starts with `docs:` or `docs(scope):`;
- every changed file is Markdown (`.md`) or under `docs/`;
- it touches no code, tests, scripts, packages, workflows or config files.

It follows the same `hold` label, draft and checks rules as a small fix. A docs PR that also changes a script or source file waits for the owner.

## Library updates

Dependabot's monthly pull requests merge when they hold only minor and patch updates, only Dependabot has committed to them, and they change only `package.json` files and `bun.lock`. Dependabot proposes a version once it has been public for seven days.

These wait:

- **A major update**, or one whose size Dependabot does not state.
- **three.js**, which has a pull request of its own because it draws every preset.
- **Code checkers** (Biome, Knip, dependency-cruiser and the React Compiler check) come in a pull request of their own, because a new version often finds something new in old code. It merges if nothing turns up and waits if something does.
- **GitHub Actions updates**, which change the workflows that hold the merge token.

## What "checks pass" means

Every check on the pull request's newest commit has finished, none failed or was cancelled, and "CI Status" is green. An unresolved review comment also holds it back. The merge names that exact commit, so a later push starts again.

After the merge, Cloudflare tests and releases `main` as for any other ([Deployment](./DEPLOYMENT.md)). GitHub does not start this repository's own push workflows for a merge made this way, so when a library update touches `packages/`, the package mirrors and sites catch up with the next change merged by hand.
