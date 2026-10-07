# preach

Starlight docs site + `slopkit/preach/publish` CI component. See README.md.

## Layout

- `flake.nix` / `nix/site.nix` — `lib.<system>.site { manifest }`, hermetic `buildNpmPackage`.
- `scripts/generate.mjs` — manifest to Starlight content; adapters `markdown`, `nix`, `cli`.
- `scripts/finalize.mjs` — `.preach` marker, `llms.txt`, `llms-full.txt`, `raw/`.
- `scripts/publish.sh` — guard + `rclone sync` (local rclone, else rclone pod).
- `scripts/ci-build.sh` — CI build step, kept out of the component YAML.
- `templates/publish/template.yml` — CI component (`preach:build`, `preach:publish`).
- `test/fixture/` — fixture manifest and sources for `.#site`.

## Conventions

- The committed manifest is Nix (`preach.nix`); `nix/site.nix` copies each
  source into the store with `builtins.path` and hands the generator JSON.
- Publish must stay additive within the prefix and guarded by `.preach`.
- Keep CI YAML thin; put logic in `scripts/`.
