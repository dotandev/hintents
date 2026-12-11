# Erstt docs

The documentation site for Erstt, built with Next.js and served as static files.
It does not depend on Mintlify or any hosted docs service.

The content is not in this folder. Every page, the navigation and the page
titles come from [`../docs-site/`](../docs-site): `docs.json` defines the
sidebar groups and page order, and each page is an `.mdx` file next to it. This
app reads that folder at build time, so edit content there, not here.

## Run locally

```bash
cd erst-docs
npm install
npm run dev        # http://localhost:3004
```

The dev server reloads when you edit a page in `docs-site/`.

## Build

```bash
npm run build      # writes the static site to out/
npm start          # serves out/ on http://localhost:3004
```

The build pre-renders every page listed in `docs.json` to HTML, plus
`search-index.json`, `sitemap.xml`, `robots.txt` and `404.html`. A page that
fails to compile fails the build with the file name in the error.

Set `NEXT_PUBLIC_SITE_URL` to the public origin (default
`https://docs.erstt.xyz`) so canonical URLs and the sitemap point at the right
host.

## Deploy

### Vercel

1. Import the `dotandev/hintents` repository as a new project.
2. Set **Root Directory** to `erst-docs` and leave **Include files outside the
   root directory** turned on, because the build reads `../docs-site`.
3. Framework preset: Next.js. The defaults (`npm run build`, output `out`) work.
4. Optionally set `NEXT_PUBLIC_SITE_URL`.

`vercel.json` uses the same `ignoreCommand` as `erst-ui`.

### Any static host

Run `npm run build` and upload `out/`. Pages are written as
`<path>/index.html`, so nginx, S3, Cloudflare Pages, Netlify and GitHub Pages
serve clean URLs without rewrites. Configure the host to serve `404.html` for
missing paths.

## How it works

- **Routing.** `src/app/[[...slug]]/page.tsx` maps `/guides/foo/` to
  `docs-site/guides/foo.mdx` (`/` is `index.mdx`). `generateStaticParams` lists
  every page in `docs.json`, and unknown paths 404.
- **MDX.** Pages are compiled at build time with `@mdx-js/mdx` and `remark-gfm`.
  A rehype pass (`src/lib/rehype.ts`) adds heading ids (the same slugs that
  `docs-site/scripts/validate.mjs` checks) and highlights code with Shiki. Both
  light and dark colours are emitted as CSS variables, so no highlighting code
  runs in the browser.
- **Components.** The Mintlify components used in the content (Steps, Tabs,
  CodeGroup, Note, Warning, Tip, Info, Check, Danger, Card, CardGroup,
  Accordion, AccordionGroup, Expandable, ParamField, ResponseField, Frame,
  Icon) are implemented in `src/components/mdx/`. Add a component there before
  using a new one in `docs-site/`.
- **Search.** `src/app/search-index.json/route.ts` writes a JSON index (title,
  headings and plain text per page) at build time. The search dialog
  (Cmd/Ctrl+K or `/`) loads it on first open and ranks results in the browser.

## Regenerate the CLI reference

The pages under `docs-site/reference/cli/` are generated from `erst --help`:

```bash
node docs-site/scripts/gen-cli-reference.mjs        # from the repository root
node docs-site/scripts/validate.mjs                 # check links and navigation
```

The script rewrites the "CLI reference" group in `docs.json`, so new commands
appear in the sidebar on the next build with no change to this app.
