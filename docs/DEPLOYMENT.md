# Deployment Guide

The site is one Cloudflare Worker serving the built app, including the MCP endpoint at `/mcp`. Every command below is a `package.json` script.

## Choose your deployment track

| Track                                                            | Use when                                                                                  | Primary path                                                                                                                                                                                                    |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Track A (default): Site Worker via Cloudflare Workers Builds** | Nearly every release.                                                                     | Cloudflare Workers Builds runs `bun run deploy` on every push to `main` (fast tests, build, deploy, live check) and uploads a preview version for every other branch. GitHub Actions only gates merges; it does not deploy. |

To deploy only the site, follow Track A and skip Track B.

## Track A quick path (default production flow)

The site deploys as the `stims` Worker with static assets, configured in [`wrangler.site.jsonc`](../wrangler.site.jsonc). Cloudflare Workers Builds watches the GitHub repo and builds/deploys on push, so a release is:
1. Run the quality gate, which includes the README claim and generated-artifact checks:

   ```bash
   bun run check
   ```

2. Push the branch and open a pull request. Workers Builds publishes a preview URL for the branch (`wrangler versions upload`); CI runs the test gates in [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) but does not deploy.
3. Check the production build locally and on that preview URL with the [release steps of the QA plan](./QA_PLAN.md#before-a-release).
4. Merge to `main` after the preview is good. Workers Builds tests, builds, deploys and [checks the release](#what-a-release-checks-and-undoes).

To drive steps 2–4 from a clean worktree, `bun run ship -- --title "<conventional title>" --body-file <path>` validates the title and body, pushes, opens or reuses the PR, waits for every check to pass, squash-merges the checked commit, and waits for `/deploy-manifest.json` and the Workers Builds check to name that merge. Pass `--no-merge` to stop after checks pass, or `--dry-run` to validate without pushing.

To validate or ship the same thing from your machine:

```bash
# Build dist/ + compile functions/ into dist/_worker.js, then dry-run the deploy
bun run site:check

# Fast tests, the same build, a real deploy and its live check
# (needs wrangler login or CLOUDFLARE_API_TOKEN)
bun run site:deploy

# Upload a preview version without touching production traffic
bun run site:preview

# Run the Worker + assets locally under workerd
bun run site:dev
```

### How the Worker build works

`bun run site:build` (`site:build:gated` is the same build after the fast tests) runs the Vite app build and the Pages Functions compiler concurrently because neither consumes the other's output. The Worker compiler writes to an isolated temporary directory; after both builds succeed, the script moves that bundle into `dist/_worker.js` and writes `dist/.assetsignore` so the compiled Worker and `.vite/` metadata are not uploaded as public static assets. `wrangler.site.jsonc` points `main` at that bundle, serves `dist/` as assets, and lists the HTML pages under `assets.run_worker_first` so the OG-rewrite middleware sees them. Every other file is served without the Worker, and a path with no file goes on to it.

Last, [`scripts/write-deploy-manifest.ts`](../scripts/write-deploy-manifest.ts) writes `dist/deploy-manifest.json`, `{"commit":"<40-hex sha>"}`: the `WORKERS_CI_COMMIT_SHA` Workers Builds sets, or `git rev-parse HEAD` outside it, and a malformed commit fails the build. To see which commit a deploy serves, read `https://toil.fyi/deploy-manifest.json` (or the preview URL's). The asset layer answers it with `Cache-Control: public, max-age=0, must-revalidate` from `public/_headers`, so a cached copy is revalidated on every read.

Keep the orchestration in `scripts/build-site.mjs`. Running both compilers as a shell chain makes deploy builds unnecessarily serial, while writing both into `dist/` concurrently creates a race because Vite clears that directory at startup.

### What a release checks and undoes

`bun run site:deploy` stops at the first step that fails:

1. **Tests and build.** A failing fast test or a failed build ends the run before anything is deployed, so the site keeps the version it had.
2. **Deploy.** [`scripts/site-release.ts`](../scripts/site-release.ts) notes the version now serving traffic, checks the site as it is, and runs `wrangler deploy`.
3. **Live check.** It waits for `/deploy-manifest.json` to name the new commit, then runs the [`check:production-edge`](../scripts/check-production-edge.ts) checks: one page of each kind, the share card, every script and stylesheet the home page loads, and a hashed file that does not exist. Two clean looks in a row pass the release.
4. **Undo.** If four looks in a row get a wrong answer from something that worked before the deploy, it runs `wrangler rollback` to the version from step 2 and checks again.

The run fails, and the commit's "Workers Builds: stims" check on GitHub goes red, after a stopped or undone release. The commit stays on `main`, so every later release includes it and is stopped or undone too until it is fixed or reverted.

It leaves the release up, and still fails the run, when it cannot tell: no request gets an answer, or the edge keeps serving the old commit. A page that was already failing before the deploy is not held against it, and a release that a newer one has replaced is left to that one's own check.

An undo restores the Worker and its static files. It does not restore data the release wrote to D1, R2 or Vectorize, and Cloudflare refuses one across a Durable Object migration. The check sees HTTP answers, not pictures: a release that draws a preset wrongly, or crashes only in a browser, passes it.

A release takes about 90 seconds longer than an ungated one: the fast tests took 50 seconds in the Workers Builds container (4 CPUs, December 2026), and a clean live check about 25.

### Someone loading the page during a release

A release replaces the files under `/assets/`, so a page loading at that moment can ask for one that has just gone, or is not there yet. Two things keep that from sticking:

- **The 404 is not kept.** `public/_headers` gives every answer under `/assets/` a year of caching, so the Worker answers a missing one itself, with `no-store` (`handleAssetRequest` in [`functions/_middleware.ts`](../functions/_middleware.ts)). `/assets/*` stays out of `run_worker_first`: excluding it there, or `not_found_handling: "404-page"`, hands the missing file back to the asset layer and its year. The live check asks for a file that does not exist and undoes a release that lets browsers keep the answer.
- **The page recovers.** `#stims-boot-watch` in `index.html` hears a file fail, asks for the page's files again past any saved copy, and reloads: after 250 ms, 3 seconds and 10 seconds, at most three times in five minutes, then it says so. This also frees a browser that saved a 404 before December 30, 2026. Once someone is using the app it never reloads by itself; a panel that can't load says so and offers the reload (`PanelLoadBoundary.tsx`).

`tests/e2e/release-swap.test.ts` runs both in a browser.

### One-time Workers Builds setup

Done in the Cloudflare dashboard (Workers & Pages → the `stims` Worker → Settings → Builds, or "Import a repository" if the Worker does not exist yet):
1. Connect the `zz-plant/stims` GitHub repository.
2. Build command: none. Deploy command: `bun run deploy`. Non-production branch commands: `bun run deploy:dry-run` (validate) and `bun run deploy:preview` (preview). Each script runs the build itself: `deploy:dry-run` and `deploy:preview` call `site:check` and `site:preview`, which use the ungated `site:build`, and `deploy` calls `site:deploy`, which runs `test:fast` (unit + compat) first. `cloudflare.config.ts` pins the account for the cf CLI; Wrangler ignores it.

   Workers Builds deploys on push and does not wait for GitHub Actions, so a commit pushed straight to `main` is not held back by CI. That is how the failing `check` run on `ad65ee2d` still shipped, and why the fast tests also run here.
3. Production branch: `main`.
4. Enable **Build cache** under Settings → Build. Workers Builds then preserves Bun's package cache between builds; see [Cloudflare's build-caching guide](https://developers.cloudflare.com/workers/ci-cd/builds/build-caching/).

This setup is complete: the `toil.fyi` custom domain is attached to the `stims` Worker and the old Pages project is retired.

## Build the Site

Run the production build to emit optimized assets:

```bash
bun run build
```

The Vite build writes `dist/`, including `dist/.vite/manifest.json`, which maps sources to their hashed output files. Nothing at runtime reads the manifest, and the site Worker does not upload it (`site:build` lists `.vite` in `dist/.assetsignore`).

To skip the rebuild when `dist/` is already complete (for example, when deploying prebuilt artifacts), use the reuse flag; it treats `dist/index.html` plus the manifest as the sign of a finished build:

```bash
bun run build -- --reuse
```

### Artifact Layout

After `bun run build`, expect the following structure:
- `dist/`: HTML entry points and hashed JS/CSS assets under `dist/assets/`.
- `dist/.vite/manifest.json`: build metadata that `--reuse` checks for.

When deploying to static hosting, serve the contents of `dist/` directly and keep the asset paths as built.

## Verify Locally

Use the same scripts defined in `package.json` to validate the production output:
- Preview the build with Vite’s preview server (binds to all interfaces):

  ```bash
  bun run preview
  ```

- Serve the built assets with the Bun helper if you want a minimal static server:

  ```bash
  bun run serve:dist
  ```

Both commands expect a fresh `bun run build` and read from `dist/`.

## Static Hosting Expectations

Any static host should point its document root to the `dist/` directory and preserve the following:
- `dist/index.html` (and other HTML entry points).
- `dist/assets/**` for hashed JS/CSS.

If your platform supports immutable caching, enable it for `dist/assets/**`; keep HTML un-cached or lightly cached so updates propagate.
Cloudflare Workers static assets read caching rules from `public/_headers`, which Vite copies into `dist/_headers` at build time. The repo ships defaults that set long-term caching for `assets/*` and force revalidation for HTML and `.vite` metadata; adjust those if your host requires a different policy. On another host, send a missing `/assets/` file without that caching.

### Preset previews live in R2, not the bundle

`/milkdrop-presets/previews/*` is served by the site Worker from the `stims-static` R2 bucket (`functions/milkdrop-presets/previews/[[path]].ts`). The PNG files are generated artifacts: they are gitignored, excluded from the deploy bundle via `.assetsignore`, and published with:

```bash
BACKFILL_TOKEN=<token> bun run previews:sync
```

Run that after `scripts/generate-thumbnails.ts` regenerates previews; pass specific filenames to sync only what changed. The token is the `stims-embed-backfill` Worker secret. A preset whose PNG is not in the bucket yet is served the small WebP in `public/milkdrop-presets/thumbs/`, when it has one, so presets added in a pull request have a picture from the first deploy. A non-Cloudflare static host would need the previews directory copied into its document root instead.

### Video link previews

Video publishing stores small GIF flipbooks, JPEG posters and silent MP4s in
the existing `stims-static` R2 bucket. The Worker's `MEDIA` binding converts
each GIF during publication. It stores the MP4 before returning a public
link; crawler requests read the finished file from R2. The binding is configured
per Worker in `wrangler.site.jsonc` and requires no zone settings changes.
`VIDEO_PREVIEWS_ENABLED` enables publishing and metadata; set it to `false`
and deploy to turn them off while retaining ordinary image sharing.

Harvest the frames already rendered during thumbnail selection, then inspect
and prepare a publication without writing to R2:

```bash
bun run generate:previews -- --ids=shifter-curlique --force --flipbooks --workers=1 --port=5277
bun run previews:publish-video -- --ids=shifter-curlique --dry-run
```

The generated files live under ignored `output/flipbooks/`. Checkpoint timing
is approximate: the preview holds a sampled image until the next checkpoint.
The encoder analyzes the quantized frames across the loop boundary and refuses
clips with detected general or red flashes. This result describes the sampled
clip, not the preset at its normal rendering rate.

To publish the reviewed assets with the existing Wrangler login:

```bash
bun run previews:publish-video -- --ids=shifter-curlique --wrangler
```

Alternatively, use the same upload credential as PNG previews:

```bash
BACKFILL_TOKEN=<token> bun run previews:publish-video -- --ids=shifter-curlique
```

The publisher uses `/api/flipbooks/` to convert and store the media, verifies
the MP4 is available, then updates the preset's pointer through authenticated
R2 access. The homepage uses the preset named by `HOMEPAGE_VIDEO_PRESET`.
Preset pages with no published pointer, and legacy records without a completed
MP4, retain their image metadata. `/api/flipbooks/<id>.mp4` supports GET, HEAD
and byte ranges. Confirm its video plays and the page's `og:video` tag points
at it. Test the resulting link in the intended sharing apps; metadata does
not guarantee every app displays video. Pass `--site=https://<preview-host>`
to the publisher to use a particular deployed version of the API.
Batch publications wait and retry HTTP 429 responses, up to three retries per
capture; a persistent limit stops the command without changing that preset's
pointer. Rerunning the same batch reuses its completed videos.

The stage menu's **Publish a video link…** flow explicitly publishes four seconds
of small frames and the current preset code to `/api/flipbooks/`. It sends no
audio. The endpoint requires same-origin JSON and the `VIDEO_UPLOAD_LIMITER`
and `MEDIA` bindings (three attempts per IP per minute); missing configuration fails closed.
Requests are bounded by actual streamed bytes, frame count, dimensions, source
size and duration. The resulting `/s/<id>` page includes an inert source payload
so the recipient opens the published source without fetching or executing code
from another site. It is `noindex,follow` and keeps its own sharing canonical.

Successful browser publications return a deletion token. The dialog offers
**Delete public link** while it retains that token; the HTTP equivalent is
`DELETE /api/flipbooks/<id>` with `Authorization: Bearer <deleteToken>`. Deletion
removes the record, GIF, MP4 and poster. Previously downloaded or CDN-cached copies
cannot be recalled. To remove a curated preview, remove its preset pointer and
the record and three media assets from R2 through authenticated asset management.

### Preset embeddings backfill is on-demand

The same Worker owns the preset embeddings index (D1 + Vectorize) that powers "By look / By sound" matching. It has no scheduled trigger: after catalog content or visual descriptions change (`catalog:generate`, `generate:descriptions`), re-embed with:

```bash
BACKFILL_TOKEN=<token> bun run embed:backfill
```

It POSTs the Worker's authenticated backfill route until a run reports no work left (each run covers up to 100 presets). Redeploy the Worker after changing `scripts/embed-backfill-worker.ts`: `bun run embed:deploy`.


## Legacy Cloudflare Pages path (removed)

The site previously deployed as a Cloudflare Pages project with its own Wrangler TOML config, deploy helper script, and `pages:*` package scripts. That path was removed after the `toil.fyi` custom domain moved to the `stims` Worker; the manual fallback is now `bun run site:deploy` (see the Track A quick path above).

Manual deploy authentication notes:
- Local interactive deploys can use `bun run cf:whoami` plus Wrangler login state.
- Non-interactive deploys require `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.

## MCP endpoint

The hosted MCP endpoint (`/mcp`) is part of the site Worker: [`functions/mcp.ts`](../functions/mcp.ts) mounts [`scripts/mcp-http.ts`](../scripts/mcp-http.ts), so it builds and deploys with Track A and needs no secret of its own. The separate `stims-mcp` Worker config was removed when the endpoint moved onto the site. Limits and client setup are in [MCP_SERVER.md](./MCP_SERVER.md#hosted-endpoint-toilfyimcp).

Its `screen_*` tools reach an open tab through the `stims-sync` Worker, which Track A does not deploy. After a change to `scripts/sync-room-worker.ts` or `scripts/stage-link-room.ts`, or to the limits in `src/js/core/stage-link/protocol.ts`, deploy that Worker first, then the site. A new action or reply field needs only the site, because the relay does not read them:

```bash
bunx wrangler deploy --config wrangler.sync.jsonc
```

The site finds it through the `STAGE_LINK` service binding in `wrangler.site.jsonc`. With the binding missing or `stims-sync` out of date, the screen tools say so and everything else keeps working. To switch the feature off, remove the binding and deploy the site.

## Preview-per-PR workflow

Workers Builds uploads a new version for every push to a non-production branch and publishes a preview URL for it (no production traffic shifts). The link is on the Workers Builds run in the Cloudflare dashboard and in the commit status it posts to GitHub; the Cloudflare bot also comments it on the PR. Step 3 of the quick path runs there; on the preview, also check that no asset returns 404 and the console stays clean.

## Release Checklist

- In the release PR, move the `[Unreleased]` entries of [`CHANGELOG.md`](../CHANGELOG.md) under a new `## [X.Y.Z] - date` heading, update its "Latest release" line and the link references at the bottom, and set `version` in `package.json` to `X.Y.Z`. Add a `## Release vX.Y.Z (date)` section to [`RELEASE_NOTES.md`](./RELEASE_NOTES.md) with `### 🌟 Release Highlights` and, when the release has them, `### ⚡ Engineering & Performance` (each win with its number and what measured it) and `### 🐛 Bug Fixes`. `bun run release:notes -- --check` lists every way the two files disagree (versions, dates, order, headings, link references); `tests/unit/release-notes.test.ts` runs it and also fails the PR if the version has no notes.
- Tag the merge commit after merging: `git tag vX.Y.Z <merge-sha> && git push origin vX.Y.Z`. The [Release workflow](../.github/workflows/release.yml) then publishes a GitHub Release with that version's `RELEASE_NOTES.md` section (`bun run release:notes -- vX.Y.Z` prints the same text locally). It refuses a tag that disagrees with `package.json` or has no notes. A bare tag without the workflow is not a Release; that is why v1.1.0–v1.3.0 never showed on the repo page.
- Can't push tags? Run the Release workflow from the Actions tab on `main` instead, with `commit` set to the merge commit (it defaults to the head of `main`). It tags that commit as `v<its package.json version>` and publishes the same notes. It refuses a commit that is not on `main`, or a tag that already points elsewhere.
- After deploy, run steps 1–5 of the [QA checklist](./QA_PLAN.md#manual-checklist) against [https://toil.fyi](https://toil.fyi) with one real audio input.
