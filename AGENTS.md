# preach

Starlight docs site + `slopkit/preach/publish` CI component. See README.md.

## Layout

- `scripts/generate.mjs` — docs directory to Starlight content and `generated/sidebar.json`.
- `scripts/publish.sh` — upload `dist/` to a Push app's S3 bucket under a prefix.
- `templates/publish/template.yml` — CI component (`preach:build`, `preach:publish`).
- `src/` — Starlight site. `src/content/docs` and `generated/` are build output.

## Conventions

- Bun for the site. Build with `bun run preach`, never `astro build` alone.
- `PREACH_DOCS` is required at build time.
- Do not add a `flake.nix`; CI uses `nix run nixpkgs#bun`.
- Publish must stay additive (`rclone copy`). Never delete the target bucket.
