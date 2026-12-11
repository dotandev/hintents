# Erstt documentation site

Source for the Erstt docs. `docs.json` holds the site configuration and
navigation; each page is an `.mdx` file.

The site is rendered by [`erst-docs/`](../erst-docs), a self-hosted Next.js app
that reads this folder at build time and exports static HTML. See its README to
run, build and deploy it:

```bash
cd erst-docs
npm install
npm run dev        # http://localhost:3004
```

The content stays in Mintlify format, so a Mintlify project can still point at
this folder if you want one. That is optional.

## Connect Mintlify to this folder (optional)

The live docs at https://docs.erstt.xyz are built by `erst-docs` on Vercel, so
Mintlify is not needed. To also publish through a Mintlify project, point it at
this folder:

1. Open the [Mintlify dashboard](https://dashboard.mintlify.com) and select the project.
2. Go to **Settings > Git settings** (deployment / GitHub app settings).
3. Make sure the GitHub app is installed on `dotandev/hintents`, and choose
   `dotandev/hintents` with branch `main`.
4. Turn on **Set up as monorepo** and set the path to `/docs-site`.
5. Save. Mintlify rebuilds on every push to `main` that touches `docs-site/`.

After switching, the old source repository can be archived.

## Preview with the Mintlify CLI (optional)

The Mintlify CLI needs a Node.js LTS release (it refuses Node 25):

```bash
cd docs-site
npx mint@latest dev          # http://localhost:3000
npx mint@latest validate     # strict build
npx mint@latest broken-links
```

## Regenerate the CLI reference

Everything under `reference/cli/` is generated from the CLI itself. Do not edit
those files by hand. After changing a command or flag in `internal/cmd/`:

```bash
node docs-site/scripts/gen-cli-reference.mjs
```

The script runs `go build ./cmd/erst` into a temporary directory, walks every
command and subcommand with `--help`, writes one page per top-level command plus
`reference/cli/overview.mdx`, and rewrites the "CLI reference" group in
`docs.json`. To use an existing binary instead of building, set `ERST_BIN`:

```bash
ERST_BIN=./erst node docs-site/scripts/gen-cli-reference.mjs
```

## Validate without the Mintlify CLI

```bash
node docs-site/scripts/validate.mjs
```

This checks that every page in `docs.json` exists, every `.mdx` file is in the
navigation, internal links and `#anchors` resolve, Mintlify components are
balanced, and no raw `<placeholder>` or `{...}` leaks into prose.

When you use a component that `erst-docs` does not implement yet, add it to
`erst-docs/src/components/mdx/` first; otherwise the build fails on that page.

## Writing guidelines

- Sentence case for titles and headings; plain, direct English; no emojis.
- Verify every command and flag against `internal/cmd/*.go` or `erst <cmd> --help`.
  If the docs and the code disagree, the code wins.
- Say plainly when a feature is incomplete in the current release.
- No invented numbers, benchmarks or example output that the CLI does not produce.
