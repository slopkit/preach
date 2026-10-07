#!/usr/bin/env bash
# Build a preach site in CI and stage the output for the publish job.
# Keeps the component YAML thin; this logic is versioned with preach.
#
# usage: ci-build.sh SRC MANIFEST PROJECT_DIR
#   SRC          preach source tree (store path)
#   MANIFEST     absolute path to the committed manifest in the project
#   PROJECT_DIR  CI project dir; outputs preach-dist/ and preach-scripts/
set -euo pipefail

SRC="${1:?preach source required}"
MANIFEST="${2:?manifest required}"
PROJECT_DIR="${3:?project dir required}"

[ -f "$MANIFEST" ] || { echo "preach: manifest not found: $MANIFEST" >&2; exit 1; }

# Self-heal: a previous run may have left read-only Nix store copies behind.
chmod -R u+w "$PROJECT_DIR/preach-dist" "$PROJECT_DIR/preach-scripts" 2>/dev/null || true
rm -rf "$PROJECT_DIR/preach-dist" "$PROJECT_DIR/preach-scripts" "$PROJECT_DIR/preach-result"

nix build --impure --no-link \
  --expr "let f = builtins.getFlake \"path:${SRC}\"; in f.lib.x86_64-linux.site { manifest = /. + \"${MANIFEST}\"; }" \
  -o "$PROJECT_DIR/preach-result"

mkdir -p "$PROJECT_DIR/preach-dist" "$PROJECT_DIR/preach-scripts"
# --no-preserve=mode: Nix store files are read-only, and the runner must be
# able to clean the staged artifact up on the next job.
cp -rL --no-preserve=mode "$PROJECT_DIR/preach-result/." "$PROJECT_DIR/preach-dist/"
cp --no-preserve=mode "$SRC/scripts/publish.sh" "$PROJECT_DIR/preach-scripts/"
chmod -R a+rwX "$PROJECT_DIR/preach-dist" "$PROJECT_DIR/preach-scripts"
echo "preach: staged $(find "$PROJECT_DIR/preach-dist" -type f | wc -l) file(s)"
