# site

`openworksai.app` serves the homepage and docs as static Astro files. A
Cloudflare Pages Function handles only `/api/track`.

The site gives both halves of Openworks equal weight: the content loop from input to output, and the open process people and agents work while it moves. Keep the homepage, metadata and docs aligned on both. Links between published guides use `/docs/<slug>/`; repository-relative `.md` links do not resolve on the static site.

```bash
pnpm --filter openworks-site dev        # localhost:6002
pnpm --filter openworks-site typecheck  # Astro and site backend
pnpm --filter openworks-site test
pnpm site:build                         # into site/dist
```

| path               | what                                                                   |
| ------------------ | ---------------------------------------------------------------------- |
| `src/pages`        | `index.astro` is the homepage; `docs/[slug].astro` renders one doc     |
| `src/layouts`      | `Base.astro` is head, JSON-LD and theme; `Docs.astro` adds the sidebar |
| `src/data/docs.ts` | the sidebar, which is also the allow-list of what gets a page          |
| `src/styles`       | one stylesheet, inlined into every page by `build.inlineStylesheets`   |
| `public`           | images, favicon, `robots.txt`, copied through untouched                |

The docs pages are the markdown in the repo's `docs/`, read as a content
collection, so a feature and its page change in the same commit. `docs/` also
holds runbooks that are notes to ourselves; a page is published only once it is
listed in `src/data/docs.ts`. Listing one whose file does not exist fails the
build rather than shipping a link to a 404.

## Visit analytics

The homepage, published docs and 404 page send first-party events to
`/api/track`. Each tab and page pair counts as one visit. Records include the
page path and title, timestamps, referrer, UTM tags, language, device class,
viewport, scroll depth, sections reached, active time, control labels and
selectors, outbound links and copy lengths. Cloudflare supplies the IP address,
country, region, city, time zone, network and edge location. Sessions and events
expire after 90 days. The tracker skips the demo, collects no form values or
copied text, and does no download tracking.

Analytics sets no cookies. A random `openworks.visitor` ID persists in
`localStorage` until cleared. A random `openworks.session` ID lives in
`sessionStorage` for the tab. If storage is unavailable, IDs last for the page.
Set `openworks.owner` to `1` in `localStorage` before visiting to opt out on
that browser. The tracker respects Global Privacy Control and skips detected
bots. Reports exclude known crawler networks and short, empty visits by default.
The owner can also exclude IP rules or visitor IDs retroactively.

Use a separate site Convex project from `site/`. The repository root backend
belongs to the self-hosted app. Configure these variables outside source control.

- **Site Convex deployment** — `INGEST_KEY`, `REPORT_SECRET`, `CLERK_ISSUER_URL`
  and at least one of `SEONGLAND_OWNER_EMAIL` or `SEONGLAND_OWNER_USER_ID`.
- **Cloudflare Pages** — `CONVEX_URL` and the matching `INGEST_KEY`.

From `site/`, a deployment administrator can run
`pnpm exec convex run stats:summary '{"days":7}'` against the site deployment.
The Clerk owner can query `stats:overview` and `stats:articleDetail` and manage
exclusions with `stats:setExclusions`. The digest can call `stats:periodReport`
with `secret`, `since` (inclusive) and `until` (exclusive) in Unix milliseconds.
Only this aggregate query accepts the report secret in place of Clerk ownership.

## The screenshots

`product.png` and `product-dark.png` come from the demo build, never from a
deployment:

```bash
pnpm --filter openworks-browser demo    # http://localhost:6009/demo/index.html
```

That build swaps `convex/react` for a fixture stub, so the real app runs with
invented data in it and a screenshot publishes nobody's reading list. The whole
dataset is `browser/demo/fixtures.ts`. Shoot at 1360x880 at 2x, downscale to
1720 wide, and keep both names: light is the intake queue, dark is the research
board.

Keep the names even if the images change. Cloudflare's edge serves a cached
asset by its own URL, so an image withdrawn from the deployment keeps being
answered from cache rather than 404ing. Publishing over the name is what
replaces it; deleting the file hands the URL back to the cache.

## Deploying

`openworksai.app` is a Cloudflare Pages project named `openworks`, with no git
provider attached, so a push does not publish by itself. CI keeps the site it
built from each push to `main` as the artifact `site` for 14 days. To publish
that build, from `site/` in a checkout of the same commit:

```bash
gh run download <run id> -n site -D dist
wrangler pages deploy dist --project-name=openworks --branch=main --commit-hash=<commit>
```

Wrangler compiles `functions/` on the way. It takes up to half a minute until
readers get the new version, and `https://openworksai.app/version.txt` says which
commit they get.

`pnpm site:deploy` at the root builds and publishes in one step, for a change
that cannot wait for CI.

The repo's `vercel.json` builds the app, not this. Running `vercel deploy site`
does not deploy the homepage; it creates a stray Vercel project, fails for want
of an output directory, and leaves `openworksai.app` untouched.

## Changing the domain

Two places, because search engines and link unfurlers both reject relative
URLs and a static file cannot read the config:

| file                | field                                                    |
| ------------------- | -------------------------------------------------------- |
| `astro.config.mjs`  | `site`, which canonical, og, JSON-LD and sitemap all use |
| `public/robots.txt` | the `Sitemap:` line                                      |

Everything else is relative or derived from `Astro.site`.

## Regenerating og.png and the icons

`og.png` is a 1200x630 screenshot of [`og-card.html`](og-card.html), which sits
outside `src/pages` and `public/` so nothing builds or serves it. Open it at
exactly that viewport and save over the png. Both dimensions are declared in
the meta tags too, so a different size means updating `og:image:width` and
`og:image:height`.

`icon-180.png` is `favicon.svg` rendered on white at 180. The app's copies
(`browser/public/`) are the same mark at 180, 192 and 512, and the four move
together: a product with two colourways of its own mark reads as two products.

## Theme

Light is the default even when the OS prefers dark, and the choice persists in
`localStorage` under `ow-theme`. The inline script in `<head>` applies a saved
dark preference before first paint, because reading the value after paint makes
the page flash light and then flip.
