# preach

Astro Starlight documentation sites, published into a SlopKit Push website
under a path prefix.

Preach adds a CI job to a docs project. On a push to the default branch it
builds the docs and uploads them to a target website's S3 bucket at a key
prefix, so they are served on that website's existing domain:

```
rig.slopkit.dev/docs/
```

It reuses the website's Ingress, bucket, and TLS certificate. Push static
deploys use `rclone copy`, never `sync --delete`, so the docs survive every
redeploy of the website.

## How it works

```
docs project                        website project
  metadata.json + markdown            static S3 bucket (Garage)
        │                                     ▲
  preach:build (nix) ── dist/ ──> preach:publish (nix,k8s) ── rclone copy docs/
        │
  Starlight site (base=/docs)
```

- `scripts/generate.mjs` turns the docs directory into Starlight content. If
  `metadata.json` is present, it generates a typed reference (contracts,
  modules, kernel) and a sidebar; otherwise it copies a markdown tree.
- `astro build` writes `dist/`.
- `scripts/publish.sh` reads the target app's S3 secret and uploads `dist/`
  under the prefix.

## Use it

Add the component to the docs project's `.gitlab-ci.yml`:

```yaml
include:
  - component: $CI_SERVER_FQDN/slopkit/preach/publish@main
    inputs:
      docs_command: nix build .#docs
      docs_path: result
      title: podule
      site: https://podule.dev
      target_app: podule-website
      prefix: docs

stages:
  - docs
```

`target_app` is the Push app name of the website. Its namespace defaults to the
same name, and its S3 secret is `<target_app>-s3`.

The `base` (URL) and `prefix` (bucket key) must match: the site is built to be
served from `/<prefix>/`.

## Docs input

Give `PREACH_DOCS` a directory:

- With `metadata.json`: the file schema is in
  [`metadata.md`](https://gitlab.techtailors.net/podule/packages/-/blob/main/docs/metadata.md).
  Preach generates `contracts/*`, `modules/*`, and `kernel` pages, and copies
  `getting-started.md`, `metadata.md`, and any other markdown at the root.
- Without `metadata.json`: every `.md`/`.mdx` under the directory is copied,
  and the sidebar follows the tree.

## Local development

```bash
bun install
PREACH_DOCS=/path/to/docs PREACH_BASE=/docs PREACH_TITLE=podule \
  bun run preach
bun run preview
```

`PREACH_DOCS` is required. `bun run build` skips generation; use `bun run preach`.
