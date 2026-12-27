# preach

[![AI:X, written by AI](https://img.shields.io/badge/AI-EXECUTE-grey?style=flat&logoSize=auto&labelColor=13171f)](https://wito.dev/blog/my-ai-philosophy)

Astro Starlight documentation sites, published into a SlopKit Push website
under a path prefix. A project lists its docs as sources; each stack has an
adapter; the built site lands on the target website's existing domain.

```
rig.slopkit.dev/docs/
```

Preach reuses the website's Ingress, bucket, and TLS certificate. Push static
deploys use `rclone copy`, and preach uses `rclone sync` on its own prefix, so
the docs survive and prune independently of the website.

## Manifest

A project commits a `preach.nix`:

```nix
{
  title = "podule";
  description = "podule reference";
  site = "https://podule.dev";
  base = "/docs";
  sources = [
    { format = "markdown"; label = "Guides"; path = ./docs; exclude = [ "research" ]; }
    { format = "nix";      label = "Reference"; path = ./result; }
    { format = "cli";      label = "CLI"; path = ./cli.json; }
  ];
}
```

Sources are rendered in order, one sidebar group each. `base` and the component
`prefix` must match.

Formats:

- `markdown` — a directory of `.md`/`.mdx`, minus a blacklist. Default blacklist
  (any path segment): `superpowers`, `.superpowers`, `node_modules`, `.git`.
  Add `exclude` for project-specific internal docs.
- `nix` — a podule `metadata.json` directory. Renders contracts, modules, and
  the kernel as styled pages with `nix` fences (Shiki highlights them).
- `cli` — a structured `clap` JSON (see `scripts/generate.mjs` for the shape).
  One page per command, options table, subcommand tree, examples.

The site also writes `llms.txt`, `llms-full.txt`, and `raw/<slug>.md` under the
base, for agents.

## Use it

Add the component to the docs project:

```yaml
include:
  - component: $CI_SERVER_FQDN/slopkit/preach/publish@main
    inputs:
      docs_command: nix build .#docs
      target_app: podule-website
      prefix: docs

stages:
  - docs
```

`target_app` is the Push app name of the website; its namespace defaults to the
same name and its S3 secret is `<target_app>-s3`. The commit manifest defaults
to `preach.nix`.

## Guard

The `docs` prefix must be empty or already contain the `.preach` marker that
preach writes into every build. Otherwise publish refuses: the prefix belongs to
someone else. Publish uses `rclone sync`, so it prunes removed pages but never
touches anything outside the prefix.

To migrate an existing `/docs/` to preach, clear the prefix or delete its keys
once, then publish.

## Design

- `flake.nix` — `lib.<system>.site { manifest }` builds the site with
  `buildNpmPackage` (hermetic, pinned).
- `nix/site.nix` — copies each source into the store and runs the generator.
- `scripts/generate.mjs` — adapters (`markdown`, `nix`, `cli`).
- `scripts/finalize.mjs` — `.preach`, `llms.txt`, `llms-full.txt`, raw markdown.
- `scripts/publish.sh` — guard + `rclone sync` (local rclone, else rclone pod).
- `templates/publish/template.yml` — the CI component.

## Local development

Build the fixture site hermetically:

```bash
nix build .#site
```

To work on the site itself, `npm install` then `npx astro dev` after generating
content. The generator reads a compiled JSON manifest from `PREACH_MANIFEST`;
`nix/site.nix` produces it from `preach.nix`.
